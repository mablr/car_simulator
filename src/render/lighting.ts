import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import {
  type AerialPerspectiveUniforms,
  type AtmosphereMode,
  DEFAULT_ATMOSPHERE_MODE,
  DEFAULT_HAZE_COLOR,
  DEFAULT_HEIGHT_FALLOFF,
  DEFAULT_SUN_DIRECTION,
  DEFAULT_SUN_SCATTER_COLOR,
  DUSK_HAZE_COLOR,
  DUSK_HEIGHT_FALLOFF,
  DUSK_SUN_SCATTER_COLOR,
  installAerialPerspective,
  SHARED_FOG_UNIFORMS,
  SHARED_NIGHT_UNIFORM,
  SHARED_SUN_DIRECTION,
  SHARED_TIME_UNIFORM,
  updateFogUniforms,
} from './shaders';

export type { AtmosphereMode } from './shaders';

/** Default Night City sky dome scale (m) — fits cleanly inside camera.far = 10000 with zero clipping at 5 km+. */
export const DEFAULT_SKY_SCALE = 9000;

/** Deep Night Cyberpunk (new default) ACES Filmic exposure: makes neon windows, billboards, headlights & flames POP. */
export const DEFAULT_EXPOSURE = 0.94;
/** Deep Night midnight sky hemisphere fill color (#1c3d7c). */
export const DEFAULT_HEMI_SKY = 0x1c3d7c;
/** Deep Night subtle neon-violet city bounce hemisphere ground color (#2c103a) — never crushes shadows to pure #000. */
export const DEFAULT_HEMI_GROUND = 0x2c103a;
/** Deep Night cool silver-blue moonlight directional key color (#8cb8ff). */
export const DEFAULT_SUN_COLOR = 0x8cb8ff;
/** Deep Night moody atmospheric HemisphereLight intensity. */
export const DEFAULT_HEMI_INTENSITY = 0.68;
/** Deep Night cool silver-blue moonlight intensity: crisp silhouette readability without washing out midnight. */
export const DEFAULT_SUN_INTENSITY = 1.35;
/** Deep Night PMREM environment intensity: razor-sharp cyan/magenta/yellow neon gleam on wet streets & car paint. */
export const DEFAULT_ENVIRONMENT_INTENSITY = 0.82;

/** Neon Dusk mode presets (preserved identically for zero-reload `'night' <-> 'dusk'` switching). */
export const DUSK_EXPOSURE = 0.90;
export const DUSK_HEMI_SKY = 0x4678d4;
export const DUSK_HEMI_GROUND = 0x6e2758;
export const DUSK_SUN_COLOR = 0xaecbff;
export const DUSK_HEMI_INTENSITY = 1.12;
export const DUSK_SUN_INTENSITY = 2.25;
export const DUSK_ENVIRONMENT_INTENSITY = 0.85;

export interface AtmospherePreset {
  readonly nightFactor: number;
  readonly exposure: number;
  readonly hemiSky: number;
  readonly hemiGround: number;
  readonly hemiIntensity: number;
  readonly sunColor: number;
  readonly sunIntensity: number;
  readonly shadowIntensity: number;
  readonly environmentIntensity: number;
  readonly fogColor: number;
  readonly sunScatterColor: number;
  readonly heightFalloff: number;
  readonly cloudCoverage: number;
  readonly cloudDensity: number;
}

export const ATMOSPHERE_PRESETS: Readonly<Record<AtmosphereMode, AtmospherePreset>> = {
  night: {
    nightFactor: 1.0,
    exposure: DEFAULT_EXPOSURE,
    hemiSky: DEFAULT_HEMI_SKY,
    hemiGround: DEFAULT_HEMI_GROUND,
    hemiIntensity: DEFAULT_HEMI_INTENSITY,
    sunColor: DEFAULT_SUN_COLOR,
    sunIntensity: DEFAULT_SUN_INTENSITY,
    shadowIntensity: 0.72,
    environmentIntensity: DEFAULT_ENVIRONMENT_INTENSITY,
    fogColor: DEFAULT_HAZE_COLOR,
    sunScatterColor: DEFAULT_SUN_SCATTER_COLOR,
    heightFalloff: DEFAULT_HEIGHT_FALLOFF,
    cloudCoverage: 0.34,
    cloudDensity: 0.34,
  },
  dusk: {
    nightFactor: 0.0,
    exposure: DUSK_EXPOSURE,
    hemiSky: DUSK_HEMI_SKY,
    hemiGround: DUSK_HEMI_GROUND,
    hemiIntensity: DUSK_HEMI_INTENSITY,
    sunColor: DUSK_SUN_COLOR,
    sunIntensity: DUSK_SUN_INTENSITY,
    shadowIntensity: 0.70,
    environmentIntensity: DUSK_ENVIRONMENT_INTENSITY,
    fogColor: DUSK_HAZE_COLOR,
    sunScatterColor: DUSK_SUN_SCATTER_COLOR,
    heightFalloff: DUSK_HEIGHT_FALLOFF,
    cloudCoverage: 0.44,
    cloudDensity: 0.42,
  },
};

export interface LightingOptions {
  /** Initial atmosphere mode: `'night'` (Deep Night Cyberpunk, default) or `'dusk'` (Neon Dusk). */
  mode?: AtmosphereMode;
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
  /** Horizon aerial haze color override (defaults to active mode preset). */
  fogColor?: THREE.ColorRepresentation;
  /** Forward-scatter glow color override in aerial perspective (defaults to active mode preset). */
  sunScatterColor?: THREE.ColorRepresentation;
  /** Aerial altitude attenuation factor in 1/m (defaults to active mode preset). */
  heightFalloff?: number;
  /** ACES Filmic toneMappingExposure override (defaults to active mode preset). */
  exposure?: number;
  /** PMREM `scene.environmentIntensity` override (defaults to active mode preset). */
  environmentIntensity?: number;
  /** HemisphereLight intensity override (defaults to active mode preset). */
  hemiIntensity?: number;
  /** Directional key light intensity override (defaults to active mode preset). */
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
  readonly nightUniform: { value: number };
  /** Current live atmosphere mode (`'night'` = Deep Night Cyberpunk, `'dusk'` = Neon Dusk). */
  getMode(): AtmosphereMode;
  /** Switch atmosphere mode live in-place (zero reload, zero shader recompiles, zero allocations). */
  setMode(mode: AtmosphereMode): void;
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
  /** Release GPU resources owned by the rig (both PMREM environment textures & Sky noise target). */
  dispose(): void;
}

/**
 * Dual-mode Cyberpunk 2077 fragment shader for Three.js `Sky` driven live by `uNightFactor`:
 * - Deep Night (`uNightFactor = 1.0`, default): velvet midnight-obsidian zenith (#02040d) ->
 *   rich dark cyber-indigo mid-sky (#050b20) -> restrained nocturnal midnight-teal (#0d1d3d) &
 *   distant neon-violet (#2a0f3d) city-glow horizon, crisp multi-layer 1-px pinpoint starfield,
 *   iconic glowing pale silver-cyan Cyber Moon (#dceeff) with soft lunar corona, and dark midnight
 *   clouds catching subtle cyan/magenta city underglow & moonlight rims.
 * - Neon Dusk (`uNightFactor = 0.0`): midnight indigo zenith (#070a1c) -> electric purple-violet
 *   mid-sky (#1f143b) -> vivid magenta (#a82468) / warm-amber (#ff5e3a) twilight horizon & clouds.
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
	uniform float uNightFactor;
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
		float night = clamp( uNightFactor, 0.0, 1.0 );
		float dusk = 1.0 - night;
		vec3 dir = normalize( vWorldPosition - cameraPosition );
		float y = dir.y;
		float posY = max( 0.0, y );

		// Horizontal alignment with key/moon azimuth
		vec2 sunHz = normalize( vSunDirection.xz + vec2( 1e-5, 0.0 ) );
		vec2 dirHz = normalize( dir.xz + vec2( 1e-5, 0.0 ) );
		float azAlign = dot( dirHz, sunHz );
		float sunSide = clamp( azAlign * 0.5 + 0.5, 1e-4, 1.0 );
		float azPos = max( 1e-4, azAlign );

		// --- Neon Dusk HDR sky palette (uNightFactor = 0.0, calibrated for ACESFilmic @ 0.90) ---
		vec3 zenithCol = vec3( 0.0055, 0.0095, 0.036 );
		vec3 midVioletCol = vec3( 0.052, 0.022, 0.145 );
		vec3 oppHorizonCol = vec3( 0.045, 0.135, 0.30 );
		vec3 magentaHorizonCol = vec3( 0.58, 0.062, 0.25 );
		vec3 amberHorizonCol = vec3( 1.38, 0.27, 0.085 );

		vec3 duskHorizon = mix( oppHorizonCol, magentaHorizonCol, pow( sunSide, 1.55 ) );
		float amberFocus = pow( azPos, 3.4 ) * exp( -posY * 11.5 );
		duskHorizon = mix( duskHorizon, amberHorizonCol, amberFocus * 0.78 );

		// --- Deep Night Cyberpunk HDR sky palette (uNightFactor = 1.0, calibrated for ACESFilmic @ 0.94) ---
		// Velvet midnight-obsidian zenith (#02040d) -> dark cyber-indigo mid-sky (#050b20) ->
		// restrained nocturnal electric midnight-teal (#0d1d3d) & distant neon-violet (#2a0f3d) city bounce
		vec3 nightZenithCol = vec3( 0.0028, 0.0044, 0.0135 );
		vec3 nightMidCol = vec3( 0.0058, 0.0108, 0.0345 );
		vec3 nightTealHor = vec3( 0.0155, 0.0300, 0.0780 );
		vec3 nightVioletHor = vec3( 0.0470, 0.0155, 0.0780 );
		// Gentle nocturnal urban light-pollution undulation around the low horizon (zero pink sunset band, zero atan)
		float cityWave = 0.5 + 0.5 * ( 1.3934 * dirHz.x * dirHz.y + 0.7174 * ( dirHz.x * dirHz.x - dirHz.y * dirHz.y ) );
		vec3 nightHorizonCol = mix( nightTealHor, nightVioletHor, mix( sunSide, cityWave, 0.45 ) * 0.68 );

		vec3 activeZenith = mix( zenithCol, nightZenithCol, night );
		vec3 activeMid = mix( midVioletCol, nightMidCol, night );
		vec3 horizonBase = mix( duskHorizon, nightHorizonCol, night );

		// Smooth vertical dome transition (tighter city-glow horizon band in Deep Night so upper sky stays dark & starry)
		float duskHorizonHeight = mix( 0.16, 0.30, pow( sunSide, 1.8 ) );
		float nightHorizonHeight = mix( 0.11, 0.16, sunSide );
		float horizonHeight = mix( duskHorizonHeight, nightHorizonHeight, night );
		float horizonBand = exp( -posY / horizonHeight );
		float midBand = exp( -posY * mix( 2.25, 2.75, night ) );

		vec3 skyCol = mix( activeZenith, activeMid, midBand );
		skyCol = mix( skyCol, horizonBase, horizonBand );

		// Neon Dusk twilight sun-horizon afterglow bloom (disabled cleanly in Deep Night!)
		if ( dusk > 0.001 ) {
			vec3 lowGlowDir = normalize( vec3( sunHz.x, 0.048, sunHz.y ) );
			float lowCos = max( 1e-4, dot( dir, lowGlowDir ) );
			float twilightGlow = pow( lowCos, 10.0 ) * 0.42 + pow( lowCos, 48.0 ) * 0.72;
			skyCol += mix( vec3( 0.88, 0.14, 0.42 ), vec3( 1.55, 0.42, 0.14 ), lowCos * lowCos * lowCos ) * twilightGlow * smoothstep( -0.04, 0.03, y ) * dusk;
		}

		// Iconic Glowing Cyber Moon (Deep Night: crisp silver-cyan disc #dceeff + atmospheric lunar corona
		// positioned at ~14.5 deg elevation so it sits majestically in the upper sky during normal driving while
		// vSunDirection stays at 32 deg for crisp directional shadows; Dusk: subtle key corona).
		// Gated by showSunDisc so PMREM capture stays overflow-free.
		float cosSun = max( 1e-4, dot( dir, vSunDirection ) );
		vec3 moonDir = normalize( vec3( sunHz.x, 0.255, sunHz.y ) );
		float cosMoon = max( 1e-4, dot( dir, moonDir ) );
		if ( showSunDisc > 0.5 && y > -0.02 ) {
			float moonVis = smoothstep( -0.01, 0.02, y );
			// Neon Dusk subtle twilight key corona along vSunDirection
			float duskCorona = pow( cosSun, 96.0 ) * 0.24 + pow( cosSun, 900.0 ) * 1.15;
			float duskDisc = smoothstep( 0.99982, 0.99992, cosSun ) * 2.6;
			vec3 duskMoon = vec3( 0.72, 0.88, 1.08 ) * ( duskCorona + duskDisc );

			// Deep Night iconic pale silver-cyan Cyber Moon (#dceeff) + soft atmospheric lunar corona halo
			float nightHalo = pow( cosMoon, 16.0 ) * 0.045 + pow( cosMoon, 100.0 ) * 0.22 + pow( cosMoon, 680.0 ) * 0.92;
			float moonDisc = smoothstep( 0.99925, 0.99945, cosMoon );
			// Subtle procedural lunar mare shading across the moon face (zero extra textures)
			float mareShade = 1.0;
			if ( moonDisc > 0.01 ) {
				vec3 mRef = abs( moonDir.y ) < 0.99 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 );
				vec3 mRight = normalize( cross( mRef, moonDir ) );
				vec3 mUp = cross( moonDir, mRight );
				vec2 mUV = vec2( dot( dir, mRight ), dot( dir, mUp ) ) * 25.8;
				float mPat = sin( mUV.x * 2.8 + sin( mUV.y * 2.2 ) * 0.9 ) * cos( mUV.y * 3.1 - mUV.x * 1.1 );
				float mLimb = clamp( 1.0 - dot( mUV, mUV ) * 0.24, 0.76, 1.0 );
				mareShade = ( 0.88 + 0.12 * mPat ) * mLimb;
			}
			vec3 moonCorona = vec3( 0.44, 0.78, 1.12 ) * nightHalo;
			vec3 nightMoon = moonCorona + vec3( 1.25, 1.82, 2.65 ) * moonDisc * mareShade;
			skyCol += mix( duskMoon, nightMoon, night ) * moonVis;
		}

		// Below horizon: smooth dark night-ocean reflection floor for seamless PMREM lower hemisphere
		if ( y < 0.0 ) {
			vec3 nadirCol = mix( vec3( 0.012, 0.011, 0.028 ), vec3( 0.0024, 0.0038, 0.0105 ), night );
			skyCol = mix( horizonBase * mix( 0.55, 0.46, night ), nadirCol, smoothstep( 0.0, -0.22, y ) );
		}

		// Crisp dense 1-px pinpoint starfield (circular sub-cell jitter, zero blocky squares, occluded later by clouds)
		float starFloor = mix( 0.16, 0.055, night );
		float starCeil = mix( 0.56, 0.26, night );
		float starAlpha = smoothstep( starFloor, starCeil, y ) * ( 1.0 - horizonBand * mix( 0.85, 0.56, night ) );
		// Suppress faint stars directly inside the bright lunar glare
		starAlpha *= 1.0 - smoothstep( 0.9945, 0.9988, cosMoon ) * showSunDisc * night;
		if ( starAlpha > 0.01 ) {
			// Layer 1: Primary crisp hero stars (calibrated to sparkle cleanly at both 720p and 1080p+)
			vec3 starGrid = dir * mix( 320.0, 265.0, night );
			vec3 starCell = floor( starGrid );
			float h = starHash( starCell );
			float starCutoff = mix( 0.992, 0.980, night );
			if ( h > starCutoff ) {
				vec3 starLocal = fract( starGrid ) - 0.5;
				vec3 starJitter = ( fract( vec3( h * 17.31, h * 31.73, h * 47.19 ) ) - 0.5 ) * 0.44;
				float pinpoint = smoothstep( mix( 0.17, 0.162, night ), 0.028, length( starLocal - starJitter ) );
				float twinkle = 0.78 + 0.22 * sin( time * 1.85 + h * 190.0 );
				float starMag = smoothstep( starCutoff, 0.9995, h );
				float starBright = starMag * pinpoint * twinkle * starAlpha;
				vec3 duskStarTint = mix( vec3( 0.72, 0.88, 1.0 ), vec3( 1.0, 0.76, 0.92 ), fract( h * 53.7 ) );
				float cPick = fract( h * 71.3 );
				vec3 nightStarTint = mix( vec3( 0.78, 0.92, 1.08 ), vec3( 1.06, 0.96, 0.86 ), smoothstep( 0.65, 0.95, cPick ) );
				nightStarTint = mix( nightStarTint, vec3( 0.58, 0.94, 1.16 ), smoothstep( 0.15, 0.0, cPick ) );
				skyCol += mix( duskStarTint, nightStarTint, night ) * starBright * mix( 0.95, 2.45, night );
			}

			// Layer 2 (Deep Night): High-resolution dense faint pinpoint star dust across upper hemisphere
			if ( night > 0.01 ) {
				vec3 fineGrid = dir * 460.0;
				vec3 fineCell = floor( fineGrid );
				float h2 = starHash( fineCell + vec3( 19.3, 47.1, 83.7 ) );
				if ( h2 > 0.975 ) {
					vec3 fineLocal = fract( fineGrid ) - 0.5;
					vec3 fineJitter = ( fract( vec3( h2 * 23.17, h2 * 41.89, h2 * 67.31 ) ) - 0.5 ) * 0.42;
					float finePin = smoothstep( 0.15, 0.022, length( fineLocal - fineJitter ) );
					float fineTwinkle = 0.80 + 0.20 * sin( time * 2.3 + h2 * 260.0 );
					float fineBright = smoothstep( 0.975, 0.999, h2 ) * finePin * fineTwinkle * starAlpha * night;
					vec3 fineTint = mix( vec3( 0.66, 0.84, 1.06 ), vec3( 0.96, 0.90, 1.06 ), fract( h2 * 37.9 ) );
					skyCol += fineTint * fineBright * 1.15;
				}
			}
		}

		// Atmospheric Cyberpunk clouds:
		// Deep Night: subtle dark midnight clouds catching faint cyan/magenta city underglow & silver moon rims
		// Neon Dusk: moody dark-violet backlit clouds catching magenta/amber twilight rim light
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
				// Directional backlit rim sample toward the key/moon azimuth
				vec2 rimStep = sunHz * ( ( 0.65 / elevation ) * cloudScale );
				float nSun = skyNoise( ( uvCloud + rimStep ) * 560.0, lod + 0.4 ) * 0.74 + 0.50;
				float backlit = clamp( ( fbm - nSun ) * 2.4 + ( 1.0 - cDensity ) * 0.75, 0.0, 1.0 );

				vec3 cloudCore = mix( vec3( 0.026, 0.016, 0.060 ), vec3( 0.0044, 0.0072, 0.0205 ), night );
				// Dusk magenta/amber twilight rim (zero in Deep Night)
				vec3 rimWarm = mix( vec3( 0.92, 0.14, 0.44 ), vec3( 1.42, 0.38, 0.14 ), pow( azPos, 2.2 ) );
				float sunRimMask = pow( sunSide, 1.4 ) * backlit * ( 0.45 + 0.55 * horizonBand ) * dusk;
				// Electric cyan & neon-magenta Night City underglow kissing cloud undersides
				float cityBounce = ( 1.0 - smoothstep( 0.05, 0.48, y ) ) * ( 1.0 - cDensity * 0.55 );
				vec3 duskCityUnder = mix( vec3( 0.04, 0.32, 0.56 ), vec3( 0.42, 0.07, 0.28 ), sunSide );
				vec3 nightCityUnder = mix( vec3( 0.008, 0.115, 0.215 ), vec3( 0.135, 0.018, 0.112 ), cityWave );
				vec3 cityUnder = mix( duskCityUnder, nightCityUnder, night );

				vec3 cloudCol = cloudCore + rimWarm * sunRimMask * 0.85 + cityUnder * cityBounce * mix( 0.42, 0.36, night );
				// Crisp silver-cyan moonlight rim highlight on clouds passing near the Cyber Moon
				float cloudMoonCos = mix( cosSun, cosMoon, night );
				vec3 moonRimCol = mix( vec3( 0.16, 0.34, 0.56 ), vec3( 0.24, 0.48, 0.76 ), night );
				cloudCol += moonRimCol * pow( cloudMoonCos, mix( 6.0, 5.0, night ) ) * backlit * mix( 0.55, 0.85, night );

				float horizonFade = smoothstep( 0.004, 0.065, y );
				float alpha = clamp( cDensity * ( 0.48 + 0.52 * cloudDensity ), 0.0, mix( 0.92, 0.78, night ) ) * horizonFade;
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
export function createEnvironmentGround(
  radius = 6500,
  mode: AtmosphereMode = DEFAULT_ATMOSPHERE_MODE,
): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
  const geo = new THREE.CircleGeometry(radius, 36).rotateX(-Math.PI / 2).translate(0, -8, 0);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const isNight = mode === 'night';
  const nadir = new THREE.Color(isNight ? 0x03050c : 0x0b0d1b); // dark rain-soaked obsidian asphalt bounce
  const mid = new THREE.Color(isNight ? 0x090c1c : 0x1f1436); // ambient midnight/violet street bounce
  const horizon = new THREE.Color(isNight ? 0x17102f : 0x4a1d48); // subtle horizon bounce fringe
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
 * Builds a procedural 360° ring of HDR neon horizon reflection strips for one-shot PMREM cubemap capture.
 * - `'night'`: razor-sharp, concentrated high-contrast cyan (#00f0ff), hot magenta (#ff2478), and
 *   cyber-yellow (#fcee0a) strips against a dark midnight sky so glossy wet roads, car bodywork,
 *   and dark ocean water gleam unmistakably while rough diffuse surfaces stay deep & moody!
 * - `'dusk'`: wider twilight neon-cyan/magenta/amber/violet reflection bands.
 * Disposed immediately after baking PMREM (0 runtime draw calls).
 */
export function createEnvironmentNeonRing(
  radius = 2400,
  mode: AtmosphereMode = DEFAULT_ATMOSPHERE_MODE,
): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> {
  const isNight = mode === 'night';
  // Curated Night City HDR neon colors (kept <= 3.2 so mobile half-float PMREM never overflows)
  const palette: readonly [number, number, number][] = isNight
    ? [
        [0.0, 2.95, 3.20], // electric cyan (#00f0ff)
        [3.10, 0.16, 0.98], // hot magenta (#ff2478)
        [3.05, 2.75, 0.08], // cyber yellow (#fcee0a)
        [0.12, 2.55, 3.10], // bright ice-cyan skyscraper strip
        [1.25, 0.24, 2.85], // electric violet (#8b3dff)
        [2.85, 0.22, 0.88], // Arasaka crimson-magenta neon
      ]
    : [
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
    // Deep Night uses sharper, narrower strips: keeps rough diffuse irradiance deep while making glossy speculars razor-sharp
    const halfW = isNight
      ? (horizontal ? 64 + seed * 78 : 16 + seed * 24)
      : (horizontal ? 86 + seed * 105 : 24 + seed * 36);
    const yBot = isMirror ? -(24 + seed2 * 165) : 30 + seed2 * 230;
    const height = isNight
      ? (horizontal ? 16 + seed * 22 : 165 + seed * 340)
      : (horizontal ? 20 + seed * 26 : 150 + seed * 320);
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
    const scale = isMirror ? (isNight ? 0.48 : 0.42) : (isNight ? 0.84 + seed2 * 0.24 : 0.78 + seed2 * 0.32);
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
 * Configures a Three.js r188 `Sky` dome with our dual-mode Cyberpunk 2077 sky shader
 * (default `'night'` Deep Night starry sky + glowing Cyber Moon; live-switchable to `'dusk'`).
 */
export function configureSky(
  sky: Sky,
  sunDirection: THREE.Vector3,
  skyScale = DEFAULT_SKY_SCALE,
  mode: AtmosphereMode = DEFAULT_ATMOSPHERE_MODE,
): Sky {
  const preset = ATMOSPHERE_PRESETS[mode];
  sky.scale.setScalar(skyScale);
  const u = sky.material.uniforms;
  // Note: Three.js r188 deprecated `turbidity`; tune `rayleigh` and `mieCoefficient` directly.
  if (u.rayleigh) u.rayleigh.value = 0.72;
  if (u.mieCoefficient) u.mieCoefficient.value = 0.0028;
  if (u.mieDirectionalG) u.mieDirectionalG.value = 0.86;
  if (u.absorptionScale) u.absorptionScale.value = 1.0;
  if (u.cloudCoverage) u.cloudCoverage.value = preset.cloudCoverage;
  if (u.cloudDensity) u.cloudDensity.value = preset.cloudDensity;
  if (u.cloudElevation) u.cloudElevation.value = 0.48;
  if (u.sunPosition) (u.sunPosition.value as THREE.Vector3).copy(sunDirection);
  SHARED_NIGHT_UNIFORM.value = preset.nightFactor;
  u.uNightFactor = SHARED_NIGHT_UNIFORM;

  sky.material.fragmentShader = CYBER_SKY_FRAGMENT_SHADER;
  sky.material.needsUpdate = true;
  return sky;
}

/** Creates the zero-shadow atmospheric HemisphereLight for the requested mode (default `'night'`). */
export function createHemisphereLight(
  intensity?: number,
  mode: AtmosphereMode = DEFAULT_ATMOSPHERE_MODE,
): THREE.HemisphereLight {
  const preset = ATMOSPHERE_PRESETS[mode];
  const hemi = new THREE.HemisphereLight(preset.hemiSky, preset.hemiGround, intensity ?? preset.hemiIntensity);
  hemi.position.set(0, 1, 0);
  return hemi;
}

/** Configures the single shadow-casting moonlight / key DirectionalLight with sharp bias settings. */
export function configureSunLight(
  sun: THREE.DirectionalLight,
  shadowReach: number,
  handheld: boolean,
  intensity?: number,
  mode: AtmosphereMode = DEFAULT_ATMOSPHERE_MODE,
): { shadowRes: number; wide: boolean; sunDistance: number } {
  const preset = ATMOSPHERE_PRESETS[mode];
  const wide = shadowReach > 50;
  // 2048² desktop / 1024² handheld keeps 4x lower fillrate than 4096² with sharp ~10 cm texels
  const shadowRes = handheld ? 1024 : 2048;
  const sunDistance = wide ? 240 : 45;

  sun.color.setHex(preset.sunColor);
  sun.intensity = intensity ?? preset.sunIntensity;
  sun.castShadow = true;
  sun.shadow.intensity = preset.shadowIntensity;
  sun.shadow.mapSize.setScalar(shadowRes);
  sun.shadow.camera.left = -shadowReach;
  sun.shadow.camera.right = shadowReach;
  sun.shadow.camera.top = shadowReach;
  sun.shadow.camera.bottom = -shadowReach;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = wide ? 480 : 90;
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = wide ? Math.max(0.042, shadowReach * 0.00058) : 0.022;

  return { shadowRes, wide, sunDistance };
}

function bakeModeEnvironment(
  pmrem: THREE.PMREMGenerator,
  envScene: THREE.Scene,
  sky: Sky,
  skyScale: number,
  mode: AtmosphereMode,
): THREE.Texture {
  const preset = ATMOSPHERE_PRESETS[mode];
  const u = sky.material.uniforms;
  SHARED_NIGHT_UNIFORM.value = preset.nightFactor;
  if (u.cloudCoverage) u.cloudCoverage.value = preset.cloudCoverage;
  if (u.cloudDensity) u.cloudDensity.value = preset.cloudDensity;

  const envGround = createEnvironmentGround(Math.min(skyScale * 0.72, 6500), mode);
  const envNeonRing = createEnvironmentNeonRing(Math.min(skyScale * 0.28, 2500), mode);
  envScene.add(envGround, envNeonRing);
  const tex = pmrem.fromScene(envScene, 0, 0.1, Math.max(10000, skyScale * 1.2)).texture;
  envScene.remove(envGround, envNeonRing);
  envGround.geometry.dispose();
  envGround.material.dispose();
  envNeonRing.geometry.dispose();
  envNeonRing.material.dispose();
  return tex;
}

/**
 * Sets up the complete zero-regression Cyberpunk 2077 lighting rig supporting live zero-reload
 * switching between Deep Night (`'night'`, default) and Neon Dusk (`'dusk'`):
 * dual-mode sky dome, pre-baked mode-specific 360° neon-strip PMREM reflection environments,
 * moody HemisphereLight bounce, single shadow-casting moonlight key, and altitude-aware aerial perspective.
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

  let activeMode: AtmosphereMode = opts.mode ?? DEFAULT_ATMOSPHERE_MODE;
  const initPreset = ATMOSPHERE_PRESETS[activeMode];

  const shadowReach = opts.shadowReach ?? 110;
  const activeHaze: [number, number] = [opts.haze?.[0] ?? 1500, opts.haze?.[1] ?? 7500];
  const handheld = opts.handheld ?? false;
  const skyScale = opts.skyScale ?? DEFAULT_SKY_SCALE;
  const fogColor = opts.fogColor ?? initPreset.fogColor;
  const sunScatterColor = opts.sunScatterColor ?? initPreset.sunScatterColor;
  const heightFalloff = opts.heightFalloff ?? initPreset.heightFalloff;
  const envIntensity = opts.environmentIntensity ?? initPreset.environmentIntensity;
  const hemiIntensity = opts.hemiIntensity ?? initPreset.hemiIntensity;
  const sunIntensity = opts.sunIntensity ?? initPreset.sunIntensity;

  SHARED_NIGHT_UNIFORM.value = initPreset.nightFactor;

  // --- Tone mapping & shadow renderer setup
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = opts.exposure ?? initPreset.exposure;
  renderer.shadowMap.enabled = true;

  // --- Key light / moonlight direction (shared singleton updated in-place for zero-config shader alignment)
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

  // --- Altitude- & mode-aware aerial perspective (global ShaderChunk upgrade + synced Fog)
  const fog = new THREE.Fog(fogColor, activeHaze[0], activeHaze[1]);
  scene.fog = fog;
  const fogUniforms = installAerialPerspective(fogColor, sunDirection, {
    haze: activeHaze,
    hazeColor: fogColor,
    sunScatterColor,
    heightFalloff,
  });

  // --- Sky dome + one-shot PMREM environment baking for BOTH `'night'` and `'dusk'` (zero stutter on live toggle!)
  const sky = configureSky(new Sky(), sunDirection, skyScale, activeMode);
  const envScene = new THREE.Scene();
  envScene.add(sky);

  // Hide the crisp moon disc during PMREM capture so mobile half-float cubemaps never overflow
  const showSunDisc = sky.material.uniforms.showSunDisc;
  if (showSunDisc) showSunDisc.value = 0;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const nightEnvTexture = bakeModeEnvironment(pmrem, envScene, sky, skyScale, 'night');
  const duskEnvTexture = bakeModeEnvironment(pmrem, envScene, sky, skyScale, 'dusk');
  pmrem.dispose();
  envScene.remove(sky);

  // Restore active mode uniforms on the sky dome after PMREM baking
  SHARED_NIGHT_UNIFORM.value = initPreset.nightFactor;
  if (sky.material.uniforms.cloudCoverage) sky.material.uniforms.cloudCoverage.value = initPreset.cloudCoverage;
  if (sky.material.uniforms.cloudDensity) sky.material.uniforms.cloudDensity.value = initPreset.cloudDensity;
  if (showSunDisc) showSunDisc.value = 1;

  let activeEnvTexture = activeMode === 'night' ? nightEnvTexture : duskEnvTexture;
  scene.environment = activeEnvTexture;
  scene.environmentIntensity = envIntensity;
  scene.add(sky);

  // --- Zero-shadow atmospheric HemisphereLight bounce
  const hemi = createHemisphereLight(hemiIntensity, activeMode);
  scene.add(hemi);

  // --- Single shadow-casting directional moonlight / key light
  const sun = opts.sun ?? new THREE.DirectionalLight();
  const { shadowRes, wide, sunDistance } = configureSunLight(sun, shadowReach, handheld, sunIntensity, activeMode);
  scene.add(sun, sun.target);

  // --- Precomputed constant basis & scratch vectors (ZERO per-frame heap allocations!)
  const sunTurn = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().lookAt(sunDirection, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)),
  );
  const sunTurnInv = sunTurn.clone().invert();
  const sunTexel = (2 * shadowReach) / shadowRes;
  const camAhead = new THREE.Vector3();
  const snapTarget = new THREE.Vector3();
  const skyCenter = new THREE.Vector3();
  const prevShadowTarget = new THREE.Vector3(NaN, NaN, NaN);
  const prevShadowCarPos = new THREE.Vector3(NaN, NaN, NaN);
  const prevShadowCarRot = new THREE.Quaternion(0, 0, 0, 1);
  let hasPrevCarRot = false;
  let shadowDirty = true;
  let framesSinceShadow = 0;
  let timeSinceShadow = 0;

  const getMode = (): AtmosphereMode => activeMode;

  const setMode = (nextMode: AtmosphereMode) => {
    activeMode = nextMode;
    const preset = ATMOSPHERE_PRESETS[nextMode];
    SHARED_NIGHT_UNIFORM.value = preset.nightFactor;

    const u = sky.material.uniforms;
    if (u.cloudCoverage) u.cloudCoverage.value = preset.cloudCoverage;
    if (u.cloudDensity) u.cloudDensity.value = preset.cloudDensity;

    sun.color.setHex(preset.sunColor);
    sun.intensity = preset.sunIntensity;
    sun.shadow.intensity = preset.shadowIntensity;

    hemi.color.setHex(preset.hemiSky);
    hemi.groundColor.setHex(preset.hemiGround);
    hemi.intensity = preset.hemiIntensity;

    renderer.toneMappingExposure = preset.exposure;

    activeEnvTexture = nextMode === 'night' ? nightEnvTexture : duskEnvTexture;
    scene.environment = activeEnvTexture;
    scene.environmentIntensity = preset.environmentIntensity;

    fog.color.setHex(preset.fogColor);
    updateFogUniforms(
      SHARED_FOG_UNIFORMS,
      activeHaze,
      preset.fogColor,
      sunDirection,
      preset.heightFalloff,
      preset.sunScatterColor,
      preset.nightFactor,
    );
    // Refresh shadow matrices & map cleanly on mode switch so no stale state lingers
    shadowDirty = true;
  };

  const setHaze = (nextHaze: readonly [number, number], nextColor?: THREE.ColorRepresentation) => {
    activeHaze[0] = nextHaze[0];
    activeHaze[1] = nextHaze[1];
    fog.near = nextHaze[0];
    fog.far = nextHaze[1];
    if (nextColor !== undefined) fog.color.set(nextColor);
    updateFogUniforms(
      SHARED_FOG_UNIFORMS,
      activeHaze,
      nextColor,
      sunDirection,
      ATMOSPHERE_PRESETS[activeMode].heightFalloff,
    );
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

    const middle = snapTarget.copy(carPos);
    if (wide && camera) {
      camera.getWorldDirection(camAhead).setY(0);
      if (camAhead.lengthSq() > 1e-8) {
        camAhead.normalize();
        middle.addScaledVector(camAhead, shadowReach * 0.55);
      }
    }
    // Snap all 3 light-space axes to world-space shadow texels to eliminate edge shimmer on every map
    middle.applyQuaternion(sunTurnInv);
    middle.set(
      Math.round(middle.x / sunTexel) * sunTexel,
      Math.round(middle.y / sunTexel) * sunTexel,
      Math.round(middle.z / sunTexel) * sunTexel,
    ).applyQuaternion(sunTurn);

    if (camera) {
      if (camera.parent && typeof camera.getWorldPosition === 'function') {
        sky.position.copy(camera.getWorldPosition(skyCenter));
      } else {
        sky.position.copy(camera.position);
      }
    } else {
      sky.position.copy(carPos);
    }

    framesSinceShadow++;
    if (dt > 0) timeSinceShadow += dt;

    const carMoveSq = carPos.distanceToSquared(prevShadowCarPos);
    const targetMoveSq = middle.distanceToSquared(prevShadowTarget);
    const rotDot = carRot && hasPrevCarRot ? Math.abs(carRot.dot(prevShadowCarRot)) : 1;

    // Smart shadow-map cadence:
    // - Immediate refresh on explicit dirty flag, dynamic crash/debris casters, >= 0.9 m travel,
    //   sharp yaw rotation (~6.3 deg), or large camera look-ahead sweep.
    // - When driving smoothly above 30 FPS (dt < 1/30), throttle to at most every 2nd moving frame (>= 0.25 m).
    // - Slow-creep fallback (~4.5 Hz) keeps the car shadow smoothly anchored without 60 Hz idle re-renders.
    const significantMove = carMoveSq >= 0.81; // 0.9 m²
    const significantTurn = rotDot < 0.9985;
    const cameraSweep = targetMoveSq >= (shadowReach * 0.12) * (shadowReach * 0.12);
    const slightMotion = carMoveSq > 0.0016 || rotDot < 0.99985;
    const highFpsCadence = dt > 0 && dt < 1 / 30 && framesSinceShadow >= 2 && (carMoveSq >= 0.0625 || rotDot < 0.9995);
    const creepRefresh = slightMotion && timeSinceShadow >= 0.22;

    const moved =
      shadowDirty ||
      dynamicCastersActive ||
      significantMove ||
      significantTurn ||
      cameraSweep ||
      highFpsCadence ||
      creepRefresh;

    if (moved) {
      // Only move sun & shadow target when refreshing the shadow map so sun.shadow.matrix never drifts out of sync
      sun.target.position.copy(middle);
      sun.position.copy(middle).addScaledVector(sunDirection, sunDistance);
      sun.target.updateMatrixWorld();
      sun.updateMatrixWorld();
      if (!renderer.shadowMap.autoUpdate) renderer.shadowMap.needsUpdate = true;
      prevShadowTarget.copy(middle);
      prevShadowCarPos.copy(carPos);
      if (carRot) {
        prevShadowCarRot.copy(carRot);
        hasPrevCarRot = true;
      }
      shadowDirty = false;
      framesSinceShadow = 0;
      timeSinceShadow = 0;
    }
    return moved;
  };

  const dispose = () => {
    nightEnvTexture.dispose();
    duskEnvTexture.dispose();
    sky.dispose();
  };

  return {
    sun,
    sunDirection,
    hemi,
    sky,
    get envTexture() {
      return activeEnvTexture;
    },
    fog,
    fogUniforms,
    timeUniform: SHARED_TIME_UNIFORM,
    nightUniform: SHARED_NIGHT_UNIFORM,
    getMode,
    setMode,
    setHaze,
    markShadowDirty,
    update,
    dispose,
  };
}
