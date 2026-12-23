import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import {
  type AerialPerspectiveUniforms,
  DEFAULT_HAZE_COLOR,
  DEFAULT_HEIGHT_FALLOFF,
  DEFAULT_SUN_DIRECTION,
  DEFAULT_SUN_SCATTER_COLOR,
  installAerialPerspective,
  SHARED_FOG_UNIFORMS,
  SHARED_SUN_DIRECTION,
  SHARED_TIME_UNIFORM,
  updateFogUniforms,
} from './shaders';

/** Default Night City sky dome scale (m) — fits cleanly inside camera.far = 10000 with zero clipping at 5 km+. */
export const DEFAULT_SKY_SCALE = 9000;
/** Calibrated ACES Filmic exposure: keeps Night City deep & readable while neon cyan/yellow/magenta POP vividly. */
export const DEFAULT_EXPOSURE = 0.90;
/** Electric cobalt-cyan night sky hemisphere fill color. */
export const DEFAULT_HEMI_SKY = 0x4678d4;
/** Warm neon magenta-violet Night City bounce fill color. */
export const DEFAULT_HEMI_GROUND = 0x6e2758;
/** Cool-cyan/violet-tinted moonlight / city-key directional light color. */
export const DEFAULT_SUN_COLOR = 0xaecbff;
/** Stylized HemisphereLight intensity: rich cobalt/magenta shadow fill without washing out sidewalks or foliage. */
export const DEFAULT_HEMI_INTENSITY = 1.12;
/** Sculpted directional moonlight / city-key intensity (crisp contrast without frosting trees or concrete). */
export const DEFAULT_SUN_INTENSITY = 2.25;
/** Balanced PMREM environment reflection intensity: vivid neon gleam on glossy surfaces, deep dark rough surfaces. */
export const DEFAULT_ENVIRONMENT_INTENSITY = 0.85;

export interface LightingOptions {
  /** Half-extent of the shadow frustum in metres (from `world.shadowReach`, default 110). */
  shadowReach?: number;
  /** Haze [near, far] in metres (from `world.haze`, default [1500, 7500]). */
  haze?: readonly [number, number];
  /** True on mobile/touch devices (uses 1024² shadow map instead of 2048²). */
  handheld?: boolean;
  /** Override sun/moon key angles in degrees (default: polar 58°, azimuth -25°). */
  sunAngles?: { polarDeg: number; azimuthDeg: number };
  /** Reuse an existing DirectionalLight instead of creating a new one. */
  sun?: THREE.DirectionalLight;
  /** Sky box scale in metres (default 9000). */
  skyScale?: number;
  /** Horizon aerial haze color (default 0x171430 deep violet-indigo). */
  fogColor?: THREE.ColorRepresentation;
  /** Twilight forward-scatter glow color in aerial perspective (default 0xb8346e neon magenta-amber). */
  sunScatterColor?: THREE.ColorRepresentation;
  /** Aerial altitude attenuation factor in 1/m (default 0.0034). */
  heightFalloff?: number;
  /** ACES Filmic toneMappingExposure override (default 0.90). */
  exposure?: number;
  /** PMREM `scene.environmentIntensity` override (default 0.85). */
  environmentIntensity?: number;
  /** HemisphereLight intensity override (default 1.12). */
  hemiIntensity?: number;
  /** Directional key light intensity override (default 2.25). */
  sunIntensity?: number;
}

export interface LightingRig {
  readonly sun: THREE.DirectionalLight;
  readonly sunDirection: THREE.Vector3;
  readonly hemi: THREE.HemisphereLight;
  readonly sky: Sky;
  readonly envTexture: THREE.Texture;
  readonly fog: THREE.Fog;
  readonly fogUniforms: AerialPerspectiveUniforms;
  readonly timeUniform: { value: number };
  /** Update haze distances and optional fog color on map load (zero allocations). */
  setHaze(haze: readonly [number, number], fogColor?: THREE.ColorRepresentation): void;
  /** Force a shadow map refresh on the next `update()` call (e.g. after restart/repair/teleport). */
  markShadowDirty(): void;
  /**
   * Zero-allocation per-frame update:
   * - Advances shared water/road/sky time
   * - Centers sky dome on camera (or car)
   * - Snaps directional shadow frustum to texel grid ahead of camera
   * - Flags `renderer.shadowMap.needsUpdate = true` only when shadow casters/frustum moved
   */
  update(
    dt: number,
    carPos: THREE.Vector3,
    camera?: THREE.Camera,
    carRot?: THREE.Quaternion,
    dynamicCastersActive?: boolean,
  ): boolean;
  /** Release GPU resources owned by the rig (PMREM environment texture & Sky noise target). */
  dispose(): void;
}

/**
 * Custom Cyberpunk 2077 Night City Neon Twilight fragment shader for Three.js `Sky`.
 * Reuses `Sky`'s one-shot baked tiling `noiseMap` & uniforms (`sunPosition`, `cloudCoverage`,
 * `cloudDensity`, `cloudElevation`, `showSunDisc`, `time`, etc.) while delivering:
 * - Midnight indigo-navy zenith (#070a1c) -> electric purple-violet mid-sky (#1f143b)
 *   -> vivid cyberpunk magenta (#a82468) / warm-amber (#ff5e3a) twilight horizon glow
 * - Moody dark-violet backlit clouds catching magenta/amber rim light & electric cyan city underglow
 * - Crisp high-altitude zenith starfield (occluded by clouds, zero extra textures)
 * - Lower GPU fragment cost than stock Preetham 6-octave cloud raymarching!
 */
export const CYBER_SKY_FRAGMENT_SHADER = /* glsl */ `
	varying vec3 vWorldPosition;
	varying vec3 vSunDirection;

	uniform float cloudScale;
	uniform float cloudSpeed;
	uniform float cloudCoverage;
	uniform float cloudDensity;
	uniform float cloudElevation;
	uniform float showSunDisc;
	uniform float time;
	uniform sampler2D noiseMap;
	uniform float pixelAngle;
	uniform vec3 cameraDirection;

	const float NOISE_SIZE = 512.0;
	const float NOISE_CELLS = 32.0;
	const float OCTAVE_LEVEL = 1.0566;

	float skyNoise( vec2 p, float level ) {
		return textureLod( noiseMap, p / NOISE_CELLS, level ).r;
	}

	vec2 nextOctave( vec2 p, float drift ) {
		return vec2( p.x * 0.8 + p.y * 0.6, p.y * 0.8 - p.x * 0.6 ) * 2.08 + drift;
	}

	float starHash( vec3 p ) {
		p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) );
		p += dot( p, p.yxz + 33.33 );
		return fract( ( p.x + p.y ) * p.z );
	}

	void main() {
		vec3 dir = normalize( vWorldPosition - cameraPosition );
		float y = dir.y;
		float posY = max( 0.0, y );

		// Horizontal alignment with the low neon twilight horizon glow
		vec2 sunHz = normalize( vSunDirection.xz + vec2( 1e-5, 0.0 ) );
		vec2 dirHz = normalize( dir.xz + vec2( 1e-5, 0.0 ) );
		float azAlign = dot( dirHz, sunHz );
		float sunSide = clamp( azAlign * 0.5 + 0.5, 1e-4, 1.0 );
		float azPos = max( 1e-4, azAlign );

		// Linear HDR Night City twilight sky gradient (calibrated for ACESFilmic @ exposure ~0.92):
		// Zenith #070a1c -> Mid-sky electric purple-violet #1f143b -> Horizon magenta #a82468 / warm amber #ff5e3a
		vec3 zenithCol = vec3( 0.0055, 0.0095, 0.036 );
		vec3 midVioletCol = vec3( 0.052, 0.022, 0.145 );
		vec3 oppHorizonCol = vec3( 0.045, 0.135, 0.30 );
		vec3 magentaHorizonCol = vec3( 0.58, 0.062, 0.25 );
		vec3 amberHorizonCol = vec3( 1.38, 0.27, 0.085 );

		// Base horizon band around 360 deg: electric cobalt-cyan city haze opposite sun, hot magenta toward sun
		vec3 horizonBase = mix( oppHorizonCol, magentaHorizonCol, pow( sunSide, 1.55 ) );
		float amberFocus = pow( azPos, 3.4 ) * exp( -posY * 11.5 );
		horizonBase = mix( horizonBase, amberHorizonCol, amberFocus * 0.78 );

		// Smooth vertical twilight dome transition
		float horizonHeight = mix( 0.16, 0.30, pow( sunSide, 1.8 ) );
		float horizonBand = exp( -posY / horizonHeight );
		float midBand = exp( -posY * 2.25 );

		vec3 skyCol = mix( zenithCol, midVioletCol, midBand );
		skyCol = mix( skyCol, horizonBase, horizonBand );

		// Wide neon-magenta/amber twilight sun-horizon afterglow bloom (capped safely for half-float PMREM)
		vec3 lowGlowDir = normalize( vec3( sunHz.x, 0.048, sunHz.y ) );
		float lowCos = max( 1e-4, dot( dir, lowGlowDir ) );
		float twilightGlow = pow( lowCos, 10.0 ) * 0.42 + pow( lowCos, 48.0 ) * 0.72;
		skyCol += mix( vec3( 0.88, 0.14, 0.42 ), vec3( 1.55, 0.42, 0.14 ), lowCos * lowCos * lowCos ) * twilightGlow * smoothstep( -0.04, 0.03, y );

		// Subtle crisp twilight moon / key corona along vSunDirection (disabled during PMREM capture via showSunDisc)
		float cosMoon = max( 1e-4, dot( dir, vSunDirection ) );
		float moonCorona = pow( cosMoon, 96.0 ) * 0.24 + pow( cosMoon, 900.0 ) * 1.15;
		float moonDisc = smoothstep( 0.99982, 0.99992, cosMoon ) * 2.6;
		skyCol += vec3( 0.72, 0.88, 1.08 ) * ( moonCorona + moonDisc ) * showSunDisc * smoothstep( -0.01, 0.02, y );

		// Below horizon: smooth dark night-ocean indigo/violet reflection floor for seamless PMREM lower hemisphere
		if ( y < 0.0 ) {
			vec3 nadirCol = vec3( 0.012, 0.011, 0.028 );
			skyCol = mix( horizonBase * 0.55, nadirCol, smoothstep( 0.0, -0.22, y ) );
		}

		// Crisp 1-px pinpoint zenith stars with sub-cell jitter (occluded later by clouds)
		float starAlpha = smoothstep( 0.16, 0.56, y ) * ( 1.0 - horizonBand * 0.85 );
		if ( starAlpha > 0.01 ) {
			vec3 starGrid = dir * 320.0;
			vec3 starCell = floor( starGrid );
			float h = starHash( starCell );
			if ( h > 0.992 ) {
				vec3 starLocal = fract( starGrid ) - 0.5;
				vec3 starJitter = ( fract( vec3( h * 17.31, h * 31.73, h * 47.19 ) ) - 0.5 ) * 0.42;
				float pinpoint = smoothstep( 0.17, 0.025, length( starLocal - starJitter ) );
				float twinkle = 0.74 + 0.26 * sin( time * 1.7 + h * 180.0 );
				float starBright = smoothstep( 0.992, 0.9995, h ) * pinpoint * twinkle * starAlpha;
				vec3 starTint = mix( vec3( 0.72, 0.88, 1.0 ), vec3( 1.0, 0.76, 0.92 ), fract( h * 53.7 ) );
				skyCol += starTint * starBright * 0.95;
			}
		}

		// Moody dark-violet backlit Cyberpunk clouds catching magenta/amber rim light & electric cyan city underglow
		if ( y > 0.004 && cloudCoverage > 0.001 ) {
			float elevation = mix( 1.0, 0.12, cloudElevation );
			float shell = sqrt( y * y + 0.018 );
			float shellBase = 2.0 / ( shell + y );
			vec2 driftUV = vec2( time * cloudSpeed * 1.6, time * cloudSpeed * 0.7 );
			vec2 uvCloud = dir.xz * ( shellBase / elevation ) * cloudScale + driftUV;

			// Mipmap LOD from pixel footprint to eliminate far-horizon shimmer
			float tangentialRate = 0.5 * shellBase;
			float footprint = max( 0.0, pixelAngle ) * max( dot( dir, cameraDirection ), 0.05 ) * tangentialRate;
			float lod = log2( footprint * cloudScale * ( 1100.0 * NOISE_SIZE / NOISE_CELLS ) / elevation + 1e-8 );

			float evolve = time * cloudSpeed * 180.0;
			vec2 p = uvCloud * 560.0;
			float n1 = skyNoise( p, lod );
			p = nextOctave( p, evolve );
			float n2 = skyNoise( p, lod + OCTAVE_LEVEL );
			p = nextOctave( p, evolve );
			float n3 = skyNoise( p, lod + 2.0 * OCTAVE_LEVEL );

			float fbm = ( n1 * 0.56 + n2 * 0.30 + n3 * 0.14 ) * 0.74 + 0.50;
			float threshold = 1.0 - clamp( cloudCoverage, 0.0, 0.95 );
			float cDensity = smoothstep( threshold - 0.06, threshold + 0.28, fbm );

			if ( cDensity > 0.002 ) {
				// Directional backlit rim sample toward the low twilight sun azimuth
				vec2 rimStep = sunHz * ( ( 0.65 / elevation ) * cloudScale );
				float nSun = skyNoise( ( uvCloud + rimStep ) * 560.0, lod + 0.4 ) * 0.74 + 0.50;
				float backlit = clamp( ( fbm - nSun ) * 2.4 + ( 1.0 - cDensity ) * 0.75, 0.0, 1.0 );

				// Deep dark-violet storm body
				vec3 cloudCore = vec3( 0.026, 0.016, 0.060 );
				// Vivid magenta & warm-amber rim light along sunward cloud fringes
				vec3 rimWarm = mix( vec3( 0.92, 0.14, 0.44 ), vec3( 1.42, 0.38, 0.14 ), pow( azPos, 2.2 ) );
				float sunRimMask = pow( sunSide, 1.4 ) * backlit * ( 0.45 + 0.55 * horizonBand );
				// Electric cyan & neon-violet Night City light pollution bouncing off cloud undersides
				float cityBounce = ( 1.0 - smoothstep( 0.05, 0.48, y ) ) * ( 1.0 - cDensity * 0.55 );
				vec3 cityUnder = mix( vec3( 0.04, 0.32, 0.56 ), vec3( 0.42, 0.07, 0.28 ), sunSide );

				vec3 cloudCol = cloudCore + rimWarm * sunRimMask * 0.85 + cityUnder * cityBounce * 0.42;
				// Subtle cool moonlight edge highlight near moon direction
				cloudCol += vec3( 0.16, 0.34, 0.56 ) * pow( cosMoon, 6.0 ) * backlit * 0.55;

				float horizonFade = smoothstep( 0.004, 0.065, y );
				float alpha = clamp( cDensity * ( 0.48 + 0.52 * cloudDensity ), 0.0, 0.92 ) * horizonFade;
				skyCol = mix( skyCol, cloudCol, alpha );
			}
		}

		gl_FragColor = vec4( skyCol, 1.0 );

		#include <tonemapping_fragment>
		#include <colorspace_fragment>
	}
`;

/**
 * Builds a dark wet Night City ground-bounce disc for one-shot PMREM environment capture.
 * Disposed immediately after baking PMREM (0 runtime draw calls, 0 runtime VRAM).
 */
export function createEnvironmentGround(radius = 6500): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
  const geo = new THREE.CircleGeometry(radius, 36).rotateX(-Math.PI / 2).translate(0, -8, 0);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const nadir = new THREE.Color(0x0b0d1b); // dark rain-soaked midnight obsidian asphalt bounce
  const mid = new THREE.Color(0x1f1436); // ambient neon violet city street bounce
  const horizon = new THREE.Color(0x4a1d48); // warm magenta/cyan horizon reflection fringe
  const tmp = new THREE.Color();
  const invR = 1 / radius;

  for (let i = 0; i < pos.count; i++) {
    const r = Math.min(1, Math.hypot(pos.getX(i), pos.getZ(i)) * invR);
    if (r < 0.55) {
      tmp.copy(nadir).lerp(mid, r / 0.55);
    } else {
      tmp.copy(mid).lerp(horizon, (r - 0.55) / 0.45);
    }
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true });
  return new THREE.Mesh(geo, mat);
}

/**
 * Builds a procedural 360° ring of HDR neon cyan, hot magenta, warm amber, and electric violet
 * horizon reflection strips for one-shot PMREM cubemap capture. Every glossy car panel,
 * armored window, wet puddle, and ocean wave automatically reflects Night City neon at
 * ZERO runtime draw calls! Disposed immediately after baking PMREM.
 */
export function createEnvironmentNeonRing(radius = 2400): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
  // Curated Night City HDR neon colors (kept <= 3.2 so mobile half-float PMREM never overflows)
  const palette: readonly [number, number, number][] = [
    [0.0, 2.55, 3.0], // electric cyan (#00f0ff)
    [2.85, 0.24, 1.05], // hot magenta (#ff2a78)
    [2.65, 1.35, 0.16], // warm sodium/cyber amber (#ffae2b)
    [1.35, 0.35, 2.75], // electric violet (#9b42ff)
    [0.18, 2.15, 2.65], // bright ice-cyan skyscraper strip
    [2.45, 0.18, 0.72], // Arasaka crimson-magenta neon
  ];

  // Deterministic ring of 32 tall neon strips + 16 horizontal holographic skyline bands (upper + wet mirror)
  const stripCount = 48;
  const vertCount = stripCount * 4;
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const indices = new Uint16Array(stripCount * 6);

  let vp = 0;
  let vc = 0;
  let vi = 0;

  for (let i = 0; i < stripCount; i++) {
    const isMirror = i >= 32;
    const idx = isMirror ? (i - 32) * 2 : i;
    const angle = (idx / 32) * Math.PI * 2 + (isMirror ? 0.04 : 0);
    const seed = Math.abs(Math.sin(i * 12.9898 + 78.233) * 43758.5453) % 1;
    const seed2 = Math.abs(Math.sin(i * 39.346 + 11.135) * 24634.6345) % 1;

    const horizontal = !isMirror && i % 3 === 0;
    // Narrow, focused neon strips keep rough-surface IBL irradiance dark while giving razor-sharp glossy reflections
    const halfW = horizontal ? 86 + seed * 105 : 24 + seed * 36;
    const yBot = isMirror ? -(24 + seed2 * 165) : 30 + seed2 * 230;
    const height = horizontal ? 20 + seed * 26 : 150 + seed * 320;
    const yTop = isMirror ? yBot - height * 0.42 : yBot + height;

    const cx = Math.cos(angle) * radius;
    const cz = Math.sin(angle) * radius;
    // Tangent facing inward toward origin
    const tx = -Math.sin(angle) * halfW;
    const tz = Math.cos(angle) * halfW;

    const base = i * 4;
    positions[vp++] = cx - tx; positions[vp++] = yBot; positions[vp++] = cz - tz;
    positions[vp++] = cx + tx; positions[vp++] = yBot; positions[vp++] = cz + tz;
    positions[vp++] = cx + tx; positions[vp++] = yTop; positions[vp++] = cz + tz;
    positions[vp++] = cx - tx; positions[vp++] = yTop; positions[vp++] = cz - tz;

    const col = palette[(i * 5 + (isMirror ? 2 : 0)) % palette.length];
    const scale = isMirror ? 0.42 : 0.78 + seed2 * 0.32;
    for (let k = 0; k < 4; k++) {
      colors[vc++] = col[0] * scale;
      colors[vc++] = col[1] * scale;
      colors[vc++] = col[2] * scale;
    }

    indices[vi++] = base;
    indices[vi++] = base + 1;
    indices[vi++] = base + 2;
    indices[vi++] = base;
    indices[vi++] = base + 2;
    indices[vi++] = base + 3;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  return new THREE.Mesh(geo, mat);
}

/**
 * Configures a Three.js r188 `Sky` dome as a Night City neon-twilight sky with deep midnight
 * indigo zenith, electric purple-violet mid-sky, vivid magenta/amber horizon glow, and moody
 * dark-violet backlit clouds catching magenta & cyan rim light.
 */
export function configureSky(sky: Sky, sunDirection: THREE.Vector3, skyScale = DEFAULT_SKY_SCALE): Sky {
  sky.scale.setScalar(skyScale);
  const u = sky.material.uniforms;
  // Note: Three.js r188 deprecated `turbidity`; tune `rayleigh` and `mieCoefficient` directly.
  if (u.rayleigh) u.rayleigh.value = 0.72;
  if (u.mieCoefficient) u.mieCoefficient.value = 0.0028;
  if (u.mieDirectionalG) u.mieDirectionalG.value = 0.86;
  if (u.absorptionScale) u.absorptionScale.value = 1.0;
  if (u.cloudCoverage) u.cloudCoverage.value = 0.44;
  if (u.cloudDensity) u.cloudDensity.value = 0.42;
  if (u.cloudElevation) u.cloudElevation.value = 0.48;
  if (u.sunPosition) (u.sunPosition.value as THREE.Vector3).copy(sunDirection);

  sky.material.fragmentShader = CYBER_SKY_FRAGMENT_SHADER;
  sky.material.needsUpdate = true;
  return sky;
}

/** Creates the zero-shadow Night City cobalt-cyan sky / neon magenta-violet bounce HemisphereLight. */
export function createHemisphereLight(intensity = DEFAULT_HEMI_INTENSITY): THREE.HemisphereLight {
  const hemi = new THREE.HemisphereLight(DEFAULT_HEMI_SKY, DEFAULT_HEMI_GROUND, intensity);
  hemi.position.set(0, 1, 0);
  return hemi;
}

/** Configures the single shadow-casting cool-cyan/violet moonlight key DirectionalLight with sharp bias settings. */
export function configureSunLight(
  sun: THREE.DirectionalLight,
  shadowReach: number,
  handheld: boolean,
  intensity = DEFAULT_SUN_INTENSITY,
): { shadowRes: number; wide: boolean; sunDistance: number } {
  const wide = shadowReach > 50;
  // 2048² desktop / 1024² handheld keeps 4x lower fillrate than 4096² with sharp ~10 cm texels
  const shadowRes = handheld ? 1024 : 2048;
  const sunDistance = wide ? 240 : 45;

  sun.color.setHex(DEFAULT_SUN_COLOR);
  sun.intensity = intensity;
  sun.castShadow = true;
  // Strong HemisphereLight fills shadow sides with cobalt-cyan & magenta city glow while
  // shadow.intensity = 0.70 delivers dramatic sculpted Cyberpunk contrast without muddy black crushes.
  sun.shadow.intensity = 0.70;
  sun.shadow.mapSize.setScalar(shadowRes);
  sun.shadow.camera.left = -shadowReach;
  sun.shadow.camera.right = shadowReach;
  sun.shadow.camera.top = shadowReach;
  sun.shadow.camera.bottom = -shadowReach;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = wide ? 480 : 90;
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = wide ? 0.065 : 0.022;

  return { shadowRes, wide, sunDistance };
}

/**
 * Sets up the complete zero-regression Cyberpunk 2077 Night City lighting rig:
 * neon-twilight sky dome, 360° neon-strip PMREM reflection environment, stylized cobalt/magenta
 * HemisphereLight bounce, single shadow-casting cool-cyan moonlight key, and Night City
 * altitude-aware aerial perspective.
 */
export function setupLighting(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  options?: LightingOptions,
): LightingRig;
export function setupLighting(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  sun: THREE.DirectionalLight,
  options?: LightingOptions,
): LightingRig;
export function setupLighting(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  sunOrOptions?: THREE.DirectionalLight | LightingOptions,
  maybeOptions?: LightingOptions,
): LightingRig {
  const opts: LightingOptions =
    sunOrOptions instanceof THREE.DirectionalLight
      ? { ...maybeOptions, sun: sunOrOptions }
      : (sunOrOptions ?? {});

  const shadowReach = opts.shadowReach ?? 110;
  const haze = opts.haze ?? ([1500, 7500] as const);
  const handheld = opts.handheld ?? false;
  const skyScale = opts.skyScale ?? DEFAULT_SKY_SCALE;
  const fogColor = opts.fogColor ?? DEFAULT_HAZE_COLOR;
  const sunScatterColor = opts.sunScatterColor ?? DEFAULT_SUN_SCATTER_COLOR;
  const heightFalloff = opts.heightFalloff ?? DEFAULT_HEIGHT_FALLOFF;
  const envIntensity = opts.environmentIntensity ?? DEFAULT_ENVIRONMENT_INTENSITY;
  const hemiIntensity = opts.hemiIntensity ?? DEFAULT_HEMI_INTENSITY;
  const sunIntensity = opts.sunIntensity ?? DEFAULT_SUN_INTENSITY;

  // --- Tone mapping & shadow renderer setup
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = opts.exposure ?? DEFAULT_EXPOSURE;
  renderer.shadowMap.enabled = true;

  // --- Key light / twilight direction (shared singleton updated in-place for zero-config shader alignment)
  const sunDirection = SHARED_SUN_DIRECTION;
  if (opts.sunAngles) {
    sunDirection.setFromSphericalCoords(
      1,
      THREE.MathUtils.degToRad(opts.sunAngles.polarDeg),
      THREE.MathUtils.degToRad(opts.sunAngles.azimuthDeg),
    );
  } else {
    sunDirection.copy(DEFAULT_SUN_DIRECTION);
  }

  // --- Night City altitude- & twilight-aware aerial perspective (global ShaderChunk upgrade + synced Fog)
  const fog = new THREE.Fog(fogColor, haze[0], haze[1]);
  scene.fog = fog;
  const fogUniforms = installAerialPerspective(fogColor, sunDirection, {
    haze,
    hazeColor: fogColor,
    sunScatterColor,
    heightFalloff,
  });

  // --- Sky dome + one-shot PMREM environment map (cyber-twilight sky + neon horizon strips + dark wet bounce)
  const sky = configureSky(new Sky(), sunDirection, skyScale);
  const envScene = new THREE.Scene();
  const envGround = createEnvironmentGround(Math.min(skyScale * 0.72, 6500));
  const envNeonRing = createEnvironmentNeonRing(Math.min(skyScale * 0.28, 2500));
  envScene.add(sky, envGround, envNeonRing);

  // Hide the crisp moon disc during PMREM capture so mobile half-float cubemaps never overflow
  const showSunDisc = sky.material.uniforms.showSunDisc;
  if (showSunDisc) showSunDisc.value = 0;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTexture = pmrem.fromScene(envScene, 0, 0.1, Math.max(10000, skyScale * 1.2)).texture;
  pmrem.dispose();
  envGround.geometry.dispose();
  envGround.material.dispose();
  envNeonRing.geometry.dispose();
  envNeonRing.material.dispose();
  if (showSunDisc) showSunDisc.value = 1;

  scene.environment = envTexture;
  scene.environmentIntensity = envIntensity;
  scene.add(sky);

  // --- Zero-shadow Night City cobalt-cyan / neon magenta-violet HemisphereLight bounce
  const hemi = createHemisphereLight(hemiIntensity);
  scene.add(hemi);

  // --- Single shadow-casting directional moonlight / city-key light
  const sun = opts.sun ?? new THREE.DirectionalLight();
  const { shadowRes, wide, sunDistance } = configureSunLight(sun, shadowReach, handheld, sunIntensity);
  scene.add(sun, sun.target);

  // --- Precomputed constant basis & scratch vectors (ZERO per-frame heap allocations!)
  const sunTurn = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().lookAt(sunDirection, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)),
  );
  const sunTurnInv = sunTurn.clone().invert();
  const sunTexel = (2 * shadowReach) / shadowRes;
  const camAhead = new THREE.Vector3();
  const prevShadowTarget = new THREE.Vector3(NaN, NaN, NaN);
  const prevShadowCarPos = new THREE.Vector3(NaN, NaN, NaN);
  const prevShadowCarRot = new THREE.Quaternion(NaN, NaN, NaN, NaN);
  let shadowDirty = true;

  const setHaze = (nextHaze: readonly [number, number], nextColor?: THREE.ColorRepresentation) => {
    fog.near = nextHaze[0];
    fog.far = nextHaze[1];
    if (nextColor !== undefined) fog.color.set(nextColor);
    updateFogUniforms(SHARED_FOG_UNIFORMS, nextHaze, nextColor, sunDirection, heightFalloff);
  };

  const markShadowDirty = () => {
    shadowDirty = true;
  };

  const update = (
    dt: number,
    carPos: THREE.Vector3,
    camera?: THREE.Camera,
    carRot?: THREE.Quaternion,
    dynamicCastersActive = false,
  ): boolean => {
    if (dt > 0) {
      SHARED_TIME_UNIFORM.value += dt;
      const skyTime = sky.material.uniforms.time;
      if (skyTime) skyTime.value = SHARED_TIME_UNIFORM.value;
    }

    const middle = sun.target.position.copy(carPos);
    if (wide) {
      if (camera) {
        camera.getWorldDirection(camAhead).setY(0);
        if (camAhead.lengthSq() > 1e-8) {
          camAhead.normalize();
          middle.addScaledVector(camAhead, shadowReach * 0.55);
        }
      }
      middle.applyQuaternion(sunTurnInv);
      middle.set(
        Math.round(middle.x / sunTexel) * sunTexel,
        Math.round(middle.y / sunTexel) * sunTexel,
        middle.z,
      ).applyQuaternion(sunTurn);
    }
    sun.position.copy(middle).addScaledVector(sunDirection, sunDistance);
    sky.position.copy(camera ? camera.position : carPos);

    const rotChanged = carRot ? Math.abs(carRot.dot(prevShadowCarRot)) < 0.999999 : false;
    const moved =
      shadowDirty ||
      middle.distanceToSquared(prevShadowTarget) > 1e-6 ||
      carPos.distanceToSquared(prevShadowCarPos) > 2.5e-5 ||
      rotChanged ||
      dynamicCastersActive;

    if (moved) {
      if (!renderer.shadowMap.autoUpdate) renderer.shadowMap.needsUpdate = true;
      prevShadowTarget.copy(middle);
      prevShadowCarPos.copy(carPos);
      if (carRot) prevShadowCarRot.copy(carRot);
      shadowDirty = false;
    }
    return moved;
  };

  const dispose = () => {
    envTexture.dispose();
    sky.dispose();
  };

  return {
    sun,
    sunDirection,
    hemi,
    sky,
    envTexture,
    fog,
    fogUniforms,
    timeUniform: SHARED_TIME_UNIFORM,
    setHaze,
    markShadowDirty,
    update,
    dispose,
  };
}
