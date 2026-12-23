import * as THREE from 'three';

/** Live atmosphere mode: `'night'` = Deep Night Cyberpunk (default), `'dusk'` = Neon Dusk. */
export type AtmosphereMode = 'night' | 'dusk';

export const DEFAULT_ATMOSPHERE_MODE: AtmosphereMode = 'night';

/** Shared uniform block for altitude- & mode-aware aerial perspective. */
export interface AerialPerspectiveUniforms {
  uSunDir: { value: THREE.Vector3 };
  uFogNear: { value: number };
  uFogFar: { value: number };
  uHazeColor: { value: THREE.Color };
  uSunScatterColor: { value: THREE.Color };
  uHeightFalloff: { value: number };
  uNightFactor: { value: number };
}

export interface AerialPerspectiveOptions {
  /** Haze [near, far] in metres (e.g. [1500, 7500] on horizon maps, [180, 1250] on compact maps) */
  haze?: readonly [number, number];
  /** Base aerial haze tint (default 0x050816 deep nocturnal indigo-obsidian) */
  hazeColor?: THREE.ColorRepresentation;
  /** Horizon scatter tint (default 0x181034 subtle nocturnal city scatter; 0xb8346e in Neon Dusk) */
  sunScatterColor?: THREE.ColorRepresentation;
  /** Exponential height attenuation factor (1/m). Higher peaks emerge crisply above low coastal night mist. */
  heightFalloff?: number;
}

export interface RoadShaderOptions {
  /** Overall wetness & rain-puddle coverage multiplier (0..1.5, default 1.0) */
  wetness?: number;
  /** Surface roughness inside mirror-slick rain puddles (default 0.09, range ~0.07–0.16) */
  puddleRoughness?: number;
  /** Surface roughness on damp dark asphalt/stone outside puddles (default 0.62, range ~0.55–0.75) */
  dampRoughness?: number;
  /** Intensity of Fresnel cyan/magenta/amber neon reflections in puddles (default 1.0) */
  neonReflection?: number;
  /** Environment map reflection intensity override (default preserves/raises to >= 1.15) */
  envMapIntensity?: number;
}

export interface WaterShaderOptions {
  /** Steep look-down nocturnal coastal teal-indigo tint (default 0x091d36) */
  shallowColor?: THREE.ColorRepresentation;
  /** Mid-to-far midnight Atlantic indigo tint (default 0x050b1c) */
  deepColor?: THREE.ColorRepresentation;
  /** Strength of moonlight & shoreline neon wave glint (default 1.0) */
  sparkleIntensity?: number;
  /** Strength of procedural world-space wave normal perturbation (default 1.0) */
  waveStrength?: number;
}

export interface TerrainShaderOptions {
  /** Moonlit dark-slate Rio granite cliff color blended on steep slopes (default 0x252c3d) */
  cliffColor?: THREE.ColorRepresentation;
  /** Amplitude of world-space organic luminance detail (default 1.0) */
  detailStrength?: number;
  /** Give sea-level blue horizon water triangles smooth nocturnal ocean specular & Fresnel sheen (default true) */
  waterSheen?: boolean;
}

export interface BackdropShaderOptions {
  /** Normalized key/moonlight direction for directional silhouette contrast */
  sunDirection?: THREE.Vector3;
  /** Intensity of procedural glowing Cyberpunk hillside favela & skyline window clusters (default 1.0) */
  facadeDetail?: number;
}

export interface CarPaintOptions {
  metalness?: number;
  roughness?: number;
  clearcoatRoughness?: number;
  envMapIntensity?: number;
  /** Strength of stealth-cyber metallic flop & iridescent cyan/magenta grazing Fresnel sheen (default 1.0) */
  flopStrength?: number;
}

/**
 * Default Night City neon-twilight key direction: polar 58° (32° elevation), azimuth -25° (SSW).
 * Positioned over the open Atlantic / Arpoador ahead-left of Copacabana's spawn so Avenida Atlântica,
 * beachfront skyscrapers, ocean glints, and the magenta-amber twilight horizon all align cinematically
 * with zero foreground building shadow blockage.
 */
export const DEFAULT_SUN_DIRECTION = new THREE.Vector3().setFromSphericalCoords(
  1,
  THREE.MathUtils.degToRad(58),
  THREE.MathUtils.degToRad(-25),
);

/** Deep nocturnal indigo-obsidian aerial haze color calibrated to the Deep Night sky dome. */
export const DEFAULT_HAZE_COLOR = 0x050816;
/** Subtle nocturnal violet-indigo city horizon scatter tint. */
export const DEFAULT_SUN_SCATTER_COLOR = 0x181034;
/** Crisp night altitude falloff (1/m): Sugarloaf (~396 m), Corcovado (~701 m), Cristo & favelas stay crystal-clear. */
export const DEFAULT_HEIGHT_FALLOFF = 0.0038;

/** Neon Dusk deep violet-indigo aerial haze color (mode === 'dusk'). */
export const DUSK_HAZE_COLOR = 0x171430;
/** Neon Dusk vivid cyberpunk magenta-amber forward horizon glow tint (mode === 'dusk'). */
export const DUSK_SUN_SCATTER_COLOR = 0xb8346e;
/** Neon Dusk altitude falloff (1/m). */
export const DUSK_HEIGHT_FALLOFF = 0.0034;

/**
 * Shared zero-allocation singletons updated in-place by `setupLighting` / `installAerialPerspective` / `setMode`.
 * Materials constructed before `setupLighting` (e.g. inside `openMap` / `cityMaterials`) reference
 * these directly so they automatically stay in sync with zero extra wiring.
 */
export const SHARED_SUN_DIRECTION = DEFAULT_SUN_DIRECTION.clone();
export const SHARED_TIME_UNIFORM: { value: number } = { value: 0 };
/** Live atmosphere mode uniform (`1.0` = Deep Night Cyberpunk, `0.0` = Neon Dusk). */
export const SHARED_NIGHT_UNIFORM: { value: number } = { value: 1.0 };

/** Create a standalone `AerialPerspectiveUniforms` block. */
export function createFogUniforms(
  fogColor: THREE.ColorRepresentation = DEFAULT_HAZE_COLOR,
  sunDirection: THREE.Vector3 = SHARED_SUN_DIRECTION,
  options: AerialPerspectiveOptions = {},
): AerialPerspectiveUniforms {
  const [near, far] = options.haze ?? [1500, 7500];
  return {
    uSunDir: { value: sunDirection.clone().normalize() },
    uFogNear: { value: near },
    uFogFar: { value: far },
    uHazeColor: { value: new THREE.Color(options.hazeColor ?? fogColor) },
    uSunScatterColor: { value: new THREE.Color(options.sunScatterColor ?? DEFAULT_SUN_SCATTER_COLOR) },
    uHeightFalloff: { value: options.heightFalloff ?? DEFAULT_HEIGHT_FALLOFF },
    uNightFactor: SHARED_NIGHT_UNIFORM,
  };
}

export const SHARED_FOG_UNIFORMS: AerialPerspectiveUniforms = createFogUniforms(
  DEFAULT_HAZE_COLOR,
  SHARED_SUN_DIRECTION,
);

/** Update an existing `AerialPerspectiveUniforms` block in-place (zero allocations). */
export function updateFogUniforms(
  uniforms: AerialPerspectiveUniforms,
  haze: readonly [number, number],
  fogColor?: THREE.ColorRepresentation,
  sunDirection?: THREE.Vector3,
  heightFalloff?: number,
  sunScatterColor?: THREE.ColorRepresentation,
  nightFactor?: number,
): void {
  uniforms.uFogNear.value = haze[0];
  uniforms.uFogFar.value = haze[1];
  if (fogColor !== undefined) uniforms.uHazeColor.value.set(fogColor);
  if (sunDirection !== undefined) uniforms.uSunDir.value.copy(sunDirection).normalize();
  if (heightFalloff !== undefined) uniforms.uHeightFalloff.value = heightFalloff;
  if (sunScatterColor !== undefined) uniforms.uSunScatterColor.value.set(sunScatterColor);
  if (nightFactor !== undefined) uniforms.uNightFactor.value = nightFactor;
}

// ---------------------------------------------------------------------------
// Shared Procedural Radial Glow Texture Singleton (0 extra passes fake-bloom)
// ---------------------------------------------------------------------------

let cachedGlowTexture: THREE.CanvasTexture | null = null;
let cachedGlowFallback: THREE.CanvasTexture | null = null;

/**
 * Returns a cached singleton 128×128 procedural soft radial glow `CanvasTexture`
 * (pure white hot core fading smoothly to exact alpha 0 at the borders).
 *
 * Designed for zero-cost additive fake-bloom halos (`AdditiveBlending`, `depthWrite: false`)
 * on street lamps, headlights, tail-light bars, car underglow, and billboards — tint freely
 * via material `color` or vertex colors while sharing ONE GPU texture across the entire app.
 */
export function createGlowTexture(): THREE.CanvasTexture {
  if (cachedGlowTexture) return cachedGlowTexture;

  if (typeof document !== 'undefined') {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const half = size * 0.5;
      const grad = ctx.createRadialGradient(half, half, 0, half, half, half - 1);
      grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
      grad.addColorStop(0.14, 'rgba(255, 255, 255, 0.90)');
      grad.addColorStop(0.32, 'rgba(255, 255, 255, 0.44)');
      grad.addColorStop(0.58, 'rgba(255, 255, 255, 0.13)');
      grad.addColorStop(0.82, 'rgba(255, 255, 255, 0.025)');
      grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.generateMipmaps = true;
      tex.needsUpdate = true;
      cachedGlowTexture = tex;
      return tex;
    }
  }

  // Headless Node/Vitest fallback when DOM canvas is unavailable
  if (!cachedGlowFallback) {
    const stub = { width: 128, height: 128 } as unknown as HTMLCanvasElement;
    const tex = new THREE.CanvasTexture(stub);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    cachedGlowFallback = tex;
  }
  return cachedGlowFallback;
}

// ---------------------------------------------------------------------------
// Composable `onBeforeCompile` chaining (safe alongside Painter's colorByPart)
// ---------------------------------------------------------------------------

type CompileHook = (shader: THREE.WebGLProgramParametersWithUniforms, renderer: THREE.WebGLRenderer) => void;

type PatchableMaterial = Pick<THREE.Material, 'onBeforeCompile' | 'customProgramCacheKey' | 'needsUpdate'>;

const appliedTags = new WeakMap<PatchableMaterial, Set<string>>();

function chainOnBeforeCompile<T extends PatchableMaterial>(mat: T, tag: string, hook: CompileHook): T {
  let tags = appliedTags.get(mat);
  if (!tags) {
    tags = new Set<string>();
    appliedTags.set(mat, tags);
  }
  if (tags.has(tag)) return mat;
  tags.add(tag);

  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = function (shader, renderer) {
    if (prevCompile) prevCompile.call(this, shader, renderer);
    hook(shader, renderer);
  };

  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|${tag}`;
  mat.needsUpdate = true;
  return mat;
}

function glslVec3(v: THREE.Vector3): string {
  return `vec3(${v.x.toFixed(5)}, ${v.y.toFixed(5)}, ${v.z.toFixed(5)})`;
}

function glslColorLinear(c: THREE.Color): string {
  return `vec3(${c.r.toFixed(5)}, ${c.g.toFixed(5)}, ${c.b.toFixed(5)})`;
}

function glslColorSRGB(c: THREE.Color): string {
  const sr = c.r <= 0.0031308 ? c.r * 12.92 : 1.055 * Math.pow(c.r, 1 / 2.4) - 0.055;
  const sg = c.g <= 0.0031308 ? c.g * 12.92 : 1.055 * Math.pow(c.g, 1 / 2.4) - 0.055;
  const sb = c.b <= 0.0031308 ? c.b * 12.92 : 1.055 * Math.pow(c.b, 1 / 2.4) - 0.055;
  return `vec3(${sr.toFixed(5)}, ${sg.toFixed(5)}, ${sb.toFixed(5)})`;
}

// ---------------------------------------------------------------------------
// 1. Night City Altitude- & Horizon-Aware Atmospheric Aerial Perspective
// ---------------------------------------------------------------------------

const ORIGINAL_FOG_CHUNKS = {
  fog_pars_vertex: THREE.ShaderChunk.fog_pars_vertex,
  fog_vertex: THREE.ShaderChunk.fog_vertex,
  fog_pars_fragment: THREE.ShaderChunk.fog_pars_fragment,
  fog_fragment: THREE.ShaderChunk.fog_fragment,
};

let aerialChunksInstalled = false;

function buildAerialChunks(
  sunDir: THREE.Vector3,
  sunScatterColor: THREE.Color,
  heightFalloff: number,
  duskScatterColor: THREE.Color = new THREE.Color(DUSK_SUN_SCATTER_COLOR),
  duskHeightFalloff: number = DUSK_HEIGHT_FALLOFF,
) {
  const fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
	varying float vFogDepth;
	varying vec3 vAerialOffset;
#endif
`;

  // Uses mvPosition and viewMatrix, which exist in 100% of Three.js vertex shaders
  // (MeshStandard, MeshPhysical, MeshLambert, MeshBasic, InstancedMesh, Sprite, Points).
  // Since viewMatrix rotation is orthonormal, (vec4(mvPosition.xyz, 0.0) * viewMatrix).xyz
  // yields exact (worldPos - cameraPosition) with zero extra matrices or attributes.
  const fog_vertex = /* glsl */ `
#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	vAerialOffset = ( vec4( mvPosition.xyz, 0.0 ) * viewMatrix ).xyz;
#endif
`;

  const fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying vec3 vAerialOffset;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
	#ifdef USE_AERIAL_UNIFORMS
		uniform vec3 uSunDir;
		uniform float uFogNear;
		uniform float uFogFar;
		uniform vec3 uHazeColor;
		uniform vec3 uSunScatterColor;
		uniform float uHeightFalloff;
		uniform float uAerialNight;
	#endif
#endif
`;

  const fog_fragment = /* glsl */ `
#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
		gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
	#else
		#ifdef USE_AERIAL_UNIFORMS
			float apNear = uFogNear;
			float apFar = uFogFar;
			vec3 apSunDir = uSunDir;
			vec3 apHazeBase = linearToOutputTexel( vec4( uHazeColor, 1.0 ) ).rgb;
			vec3 apSunTint = linearToOutputTexel( vec4( uSunScatterColor, 1.0 ) ).rgb;
			float apHeightScale = uHeightFalloff;
			float apNight = clamp( uAerialNight, 0.0, 1.0 );
		#else
			float apNear = fogNear;
			float apFar = fogFar;
			vec3 apSunDir = ${glslVec3(sunDir)};
			vec3 apHazeBase = fogColor;
			// Live zero-recompile mode inference from scene.fog.color (#050816 night -> 1.0, #171430 dusk -> 0.0)
			float apNight = 1.0 - smoothstep( 0.035, 0.078, apHazeBase.r );
			vec3 apSunTint = mix( ${glslColorSRGB(duskScatterColor)}, ${glslColorSRGB(sunScatterColor)}, apNight );
			float apHeightScale = mix( ${duskHeightFalloff.toFixed(6)}, ${heightFalloff.toFixed(6)}, apNight );
		#endif

		float apDist = length( vAerialOffset );
		vec3 apViewDir = vAerialOffset / max( apDist, 1e-4 );

		// Smooth radial distance falloff: crystal-clear foreground/midground, rich atmospheric haze far out,
		// reaching seamless horizon blend past apFar so compact maps also hide far edges cleanly.
		float apSpan = max( apFar - apNear, 1.0 );
		float apNorm = clamp( ( apDist - apNear ) / apSpan, 0.0, 1.35 );
		float apDistFactor = 1.0 - exp( -2.45 * apNorm * apNorm );

		// Crisp altitude falloff: Sugarloaf (396m), Corcovado (701m), Morro do Leme, Morro de Sao Joao,
		// Cristo Redentor, and sparkling hillside favelas emerge dramatically above low coastal night mist.
		float apFragY = cameraPosition.y + vAerialOffset.y;
		float apAvgY = max( 0.0, 0.5 * ( max( 0.0, cameraPosition.y ) + max( 0.0, apFragY ) ) );
		float apHeightFloor = mix( 0.24, 0.17, apNight );
		float apHeightFactor = mix( apHeightFloor, 1.0, exp( -apAvgY * apHeightScale ) );
		// Near the far world rim, low-elevation ocean/city-skirt dissolves seamlessly even from 250 m altitude,
		// while high mountains (Sugarloaf / Corcovado / Cristo) remain unaffected and crystal sharp.
		float apLowMask = 1.0 - smoothstep( 20.0, 120.0, apFragY );
		float apFarRim = smoothstep( 0.72, 1.22, apNorm ) * apLowMask;
		float apHeightAdj = mix( apHeightFactor, 1.0, apFarRim );

		// Let vivid emissive lights (favela constellations, billboards, Cristo uplight) punch crisply through haze
		// while still dissolving cleanly at the extreme far clipping boundary.
		float apLuma = dot( gl_FragColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
		float apEmissivePunch = mix( 0.34, 0.48, apNight );
		float apEmissiveKeep = 1.0 - smoothstep( 0.38, 0.90, apLuma ) * apEmissivePunch * ( 1.0 - smoothstep( 0.85, 1.18, apNorm ) );
		float apFactor = clamp( apDistFactor * apHeightAdj * apEmissiveKeep, 0.0, 0.985 );

		// Mode-responsive atmospheric color (calibrated in sRGB output space to match the sky dome seamlessly):
		// - Deep Night (apNight=1): obsidian-indigo (#050816) with restrained midnight-teal/violet city horizon scatter
		// - Neon Dusk  (apNight=0): deep violet-indigo (#171430) with vibrant magenta-amber twilight forward scatter
		vec2 apViewHz = normalize( apViewDir.xz + vec2( 1e-5, 0.0 ) );
		vec2 apSunHz = normalize( apSunDir.xz + vec2( 1e-5, 0.0 ) );
		float apAzAlign = dot( apViewHz, apSunHz );
		float apSunCos = max( 0.0, dot( apViewDir, apSunDir ) );
		float apSunCos2 = apSunCos * apSunCos;
		float apAzPos = max( 0.0, apAzAlign );
		float apAzPos2 = apAzPos * apAzPos;
		float apHorizonMask = 1.0 - smoothstep( 0.0, 0.11, max( 0.0, apViewDir.y ) );
		float apElevMask = clamp( apViewDir.y * 2.8, 0.0, 1.0 );
		float apSunScatter = apAzPos2 * ( 0.36 + 0.44 * apHorizonMask ) + apSunCos2 * apSunCos2 * 0.28;

		vec3 apDuskSideGlow = mix( vec3( 0.11, 0.20, 0.36 ), vec3( 0.38, 0.12, 0.34 ), apAzAlign * 0.5 + 0.5 );
		vec3 apNightSideGlow = mix( vec3( 0.044, 0.098, 0.215 ), vec3( 0.125, 0.052, 0.205 ), apAzAlign * 0.5 + 0.5 );
		vec3 apSideGlow = mix( apDuskSideGlow, apNightSideGlow, apNight );
		vec3 apColor = mix( apHazeBase, apSideGlow, apHorizonMask * mix( 0.58, 0.52, apNight ) );
		apColor = mix( apColor, apHazeBase * vec3( 0.56, 0.58, 0.88 ), apElevMask * 0.55 );
		apColor = mix( apColor, apSunTint, clamp( apSunScatter, 0.0, mix( 0.72, 0.48, apNight ) ) );
		// Warm neon-amber horizon lip directly toward the twilight azimuth (Neon Dusk only)
		float apAmberRim = apHorizonMask * apAzPos2 * apAzPos * sqrt( apAzPos + 1e-5 );
		apColor = mix( apColor, vec3( 0.86, 0.34, 0.32 ), apAmberRim * 0.34 * ( 1.0 - apNight ) );

		gl_FragColor.rgb = mix( gl_FragColor.rgb, apColor, apFactor );
	#endif
#endif
`;

  return { fog_pars_vertex, fog_vertex, fog_pars_fragment, fog_fragment };
}

/**
 * Globally upgrades Three.js's built-in `fog_*` ShaderChunks with Night City altitude- &
 * twilight-aware aerial perspective so every material in the scene (buildings, hills, favelas,
 * ocean, trees, roads, car) shares one seamless, zero-extra-pass atmospheric model.
 *
 * Call once before `renderer.compile(scene, camera)` (handled automatically by `setupLighting`).
 */
export function installAerialPerspective(
  fogColor: THREE.ColorRepresentation = DEFAULT_HAZE_COLOR,
  sunDirection: THREE.Vector3 = SHARED_SUN_DIRECTION,
  options: AerialPerspectiveOptions = {},
): AerialPerspectiveUniforms {
  const dir = SHARED_SUN_DIRECTION.copy(sunDirection).normalize();
  const hazeCol = new THREE.Color(options.hazeColor ?? fogColor);
  const scatterCol = new THREE.Color(options.sunScatterColor ?? DEFAULT_SUN_SCATTER_COLOR);
  const heightFalloff = options.heightFalloff ?? DEFAULT_HEIGHT_FALLOFF;

  SHARED_FOG_UNIFORMS.uSunDir.value.copy(dir);
  SHARED_FOG_UNIFORMS.uHazeColor.value.copy(hazeCol);
  SHARED_FOG_UNIFORMS.uSunScatterColor.value.copy(scatterCol);
  SHARED_FOG_UNIFORMS.uHeightFalloff.value = heightFalloff;
  if (options.haze) {
    SHARED_FOG_UNIFORMS.uFogNear.value = options.haze[0];
    SHARED_FOG_UNIFORMS.uFogFar.value = options.haze[1];
  }

  // Keep both Deep Night and Neon Dusk baked into global chunks for live zero-recompile mode switching
  const isNightInit = SHARED_NIGHT_UNIFORM.value >= 0.5;
  const nightScatterCol = isNightInit ? scatterCol : new THREE.Color(DEFAULT_SUN_SCATTER_COLOR);
  const duskScatterCol = isNightInit ? new THREE.Color(DUSK_SUN_SCATTER_COLOR) : scatterCol;
  const nightFalloff = isNightInit ? heightFalloff : DEFAULT_HEIGHT_FALLOFF;
  const duskFalloff = isNightInit ? DUSK_HEIGHT_FALLOFF : heightFalloff;

  const chunks = buildAerialChunks(dir, nightScatterCol, nightFalloff, duskScatterCol, duskFalloff);
  THREE.ShaderChunk.fog_pars_vertex = chunks.fog_pars_vertex;
  THREE.ShaderChunk.fog_vertex = chunks.fog_vertex;
  THREE.ShaderChunk.fog_pars_fragment = chunks.fog_pars_fragment;
  THREE.ShaderChunk.fog_fragment = chunks.fog_fragment;
  aerialChunksInstalled = true;

  return SHARED_FOG_UNIFORMS;
}

/** Restore Three.js's original stock fog ShaderChunks (useful for clean test isolation). */
export function resetAerialPerspective(): void {
  THREE.ShaderChunk.fog_pars_vertex = ORIGINAL_FOG_CHUNKS.fog_pars_vertex;
  THREE.ShaderChunk.fog_vertex = ORIGINAL_FOG_CHUNKS.fog_vertex;
  THREE.ShaderChunk.fog_pars_fragment = ORIGINAL_FOG_CHUNKS.fog_pars_fragment;
  THREE.ShaderChunk.fog_fragment = ORIGINAL_FOG_CHUNKS.fog_fragment;
  aerialChunksInstalled = false;
}

/**
 * Per-material aerial perspective hook bound to a live `AerialPerspectiveUniforms` object.
 * Works both standalone (even if `installAerialPerspective` was not called globally) and
 * alongside `installAerialPerspective` when you want live uniform updates per material.
 */
export function applyAerialPerspective<T extends PatchableMaterial>(
  mat: T,
  uniforms: AerialPerspectiveUniforms = SHARED_FOG_UNIFORMS,
): T {
  return chainOnBeforeCompile<T>(mat, 'aerial-perspective-v1', (shader) => {
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uFogNear = uniforms.uFogNear;
    shader.uniforms.uFogFar = uniforms.uFogFar;
    shader.uniforms.uHazeColor = uniforms.uHazeColor;
    shader.uniforms.uSunScatterColor = uniforms.uSunScatterColor;
    shader.uniforms.uHeightFalloff = uniforms.uHeightFalloff;
    shader.uniforms.uAerialNight = uniforms.uNightFactor;

    if (!aerialChunksInstalled) {
      const chunks = buildAerialChunks(
        uniforms.uSunDir.value,
        uniforms.uSunScatterColor.value,
        uniforms.uHeightFalloff.value,
      );
      shader.vertexShader = shader.vertexShader
        .replace('#include <fog_pars_vertex>', chunks.fog_pars_vertex)
        .replace('#include <fog_vertex>', chunks.fog_vertex);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <fog_pars_fragment>', chunks.fog_pars_fragment)
        .replace('#include <fog_fragment>', chunks.fog_fragment);
    }

    if (!shader.fragmentShader.includes('#define USE_AERIAL_UNIFORMS')) {
      shader.fragmentShader = `#define USE_AERIAL_UNIFORMS\n${shader.fragmentShader}`;
    }
  });
}

// ---------------------------------------------------------------------------
// 2. Signature Cyberpunk 2077 Wet-Street Shader (puddles + Fresnel neon streaks)
// ---------------------------------------------------------------------------

/**
 * Upgrades road, cobblestone, sidewalk, and plaza `MeshStandardMaterial`s (`asphalt`, `sett`,
 * `fan`, `walk`, `plaza`) into rain-slicked Cyberpunk 2077 wet streets using lightweight
 * world-space XZ procedural puddle noise (~12 ALU ops, 0 extra textures, 0 extra passes):
 * - Organic standing rainwater puddles (roughness 0.07–0.16, darkened wet stone, flattened bump)
 *   contrasted against damp dark asphalt (roughness 0.55–0.75).
 * - Parallax-projected Fresnel neon reflections inside puddles (electric cyan `#00f0ff`,
 *   hot magenta `#ff2a78`, warm sodium/amber `#ffae2b`) modulated by world position & view angle.
 */
export function enhanceRoadMaterial<T extends THREE.MeshStandardMaterial>(
  mat: T,
  options: RoadShaderOptions = {},
): T {
  const wetness = THREE.MathUtils.clamp(options.wetness ?? 1.0, 0, 1.5);
  const puddleRough = THREE.MathUtils.clamp(options.puddleRoughness ?? 0.09, 0.05, 0.22);
  const dampRough = THREE.MathUtils.clamp(options.dampRoughness ?? 0.62, 0.45, 0.85);
  const neonStrength = Math.max(0, options.neonReflection ?? 1.0);
  // Lower threshold -> wider puddles; at default wetness=1.0, thresh=0.06 (~38% crisp organic puddles)
  const puddleThresh = THREE.MathUtils.lerp(0.26, -0.04, wetness / 1.5);

  mat.envMapIntensity = options.envMapIntensity ?? Math.max(mat.envMapIntensity ?? 1, 1.15);

  return chainOnBeforeCompile<T>(mat, 'road-wet-cyber-v1', (shader) => {
    shader.uniforms.uRoadTime = SHARED_TIME_UNIFORM;
    shader.uniforms.uRoadNight = SHARED_NIGHT_UNIFORM;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
varying vec3 vRoadWorldPos;
`,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
#include <project_vertex>
vec4 roadWp = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
	roadWp = batchingMatrix * roadWp;
#endif
#ifdef USE_INSTANCING
	roadWp = instanceMatrix * roadWp;
#endif
vRoadWorldPos = ( modelMatrix * roadWp ).xyz;
`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
uniform float uRoadTime;
uniform float uRoadNight;
varying vec3 vRoadWorldPos;
`,
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
#include <map_fragment>
float roadPuddle = 0.0;
{
	// Lightweight world-space XZ cross-warped organic rain puddle noise (~12 ALU ops, 0 textures)
	vec2 rp = vRoadWorldPos.xz;
	float rWarp = sin( rp.x * 0.083 + rp.y * 0.061 ) * 1.35 + cos( rp.x * 0.052 - rp.y * 0.097 ) * 1.15;
	float rP1 = sin( rp.x * 0.145 - rp.y * 0.112 + rWarp ) * cos( rp.x * 0.091 + rp.y * 0.168 - rWarp * 0.70 );
	float rP2 = sin( rp.x * 0.37 + rp.y * 0.29 + rP1 * 1.8 ) * cos( rp.y * 0.41 - rp.x * 0.23 );
	float rMacro = sin( rp.x * 0.031 + rp.y * 0.027 ) * 0.22;
	float rField = rP1 * 0.62 + rP2 * 0.26 + rMacro;
	roadPuddle = smoothstep( ${(puddleThresh - 0.14).toFixed(4)}, ${(puddleThresh + 0.16).toFixed(4)}, rField );
	float roadDampRim = smoothstep( ${(puddleThresh - 0.34).toFixed(4)}, ${(puddleThresh + 0.04).toFixed(4)}, rField );
	// Deep Night: liquid black-mirror obsidian puddles on sleek charcoal asphalt; Dusk: damp twilight stone
	float rNight = clamp( uRoadNight, 0.0, 1.0 );
	float rDampDark = mix( 1.0, 0.74, rNight );
	float rPuddleDark = mix( 0.46, 0.22, rNight );
	diffuseColor.rgb *= mix( rDampDark, rPuddleDark, roadPuddle * 0.84 + roadDampRim * 0.16 );
	vec3 rObsidianTint = mix( vec3( 0.88, 0.94, 1.06 ), vec3( 0.76, 0.88, 1.12 ), rNight );
	diffuseColor.rgb *= mix( vec3( 1.0 ), rObsidianTint, roadPuddle * mix( 0.30, 0.46, rNight ) );
}
`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
#include <roughnessmap_fragment>
{
	float rNight = clamp( uRoadNight, 0.0, 1.0 );
	float rDampCap = mix( ${dampRough.toFixed(3)}, max( 0.38, ${(dampRough * 0.82).toFixed(3)} ), rNight );
	float rDamp = clamp( roughnessFactor * mix( 0.72, 0.64, rNight ), 0.38, rDampCap );
	float rPuddleMirror = mix( ${puddleRough.toFixed(3)}, ${Math.min(puddleRough, 0.055).toFixed(3)}, rNight );
	roughnessFactor = mix( rDamp, rPuddleMirror, roadPuddle );
}
`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
#include <normal_fragment_maps>
// Standing rainwater fills cobblestone/asphalt micro-crevices for glassy mirror puddle reflections
normal = normalize( mix( normal, nonPerturbedNormal, roadPuddle * mix( 0.88, 0.95, clamp( uRoadNight, 0.0, 1.0 ) ) ) );
`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
{
	vec3 rN = normalize( ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz );
	float rUpMask = smoothstep( 0.52, 0.88, rN.y );
	if ( rUpMask > 0.01 ) {
		float rNight = clamp( uRoadNight, 0.0, 1.0 );
		vec3 rV = normalize( cameraPosition - vRoadWorldPos );
		float rNdotV = clamp( dot( rN, rV ), 0.0, 1.0 );
		float rOm = 1.0 - rNdotV;
		float rOm2 = rOm * rOm;
		float rFresnel = 0.04 + 0.96 * ( rOm2 * rOm2 * rOm );
		float rDist = length( vRoadWorldPos - cameraPosition );
		float rDistFade = 1.0 / ( 1.0 + rDist * 0.0042 );

		// Parallax-projected silky organic neon reflections inside liquid black-mirror puddles (zero zebra striping)
		vec3 rR = reflect( -rV, rN );
		vec2 rProj = vRoadWorldPos.xz + rR.xz * ( 18.0 / max( rR.y + 0.16, 0.20 ) );
		vec2 rW = rProj * 0.044;
		rW += vec2( sin( rW.y * 1.3 + 0.7 ), cos( rW.x * 1.1 - 0.5 ) ) * 0.85;
		float rDrift = uRoadTime * 0.12;

		// Localized saturated neon reflection lobes: electric cyan (#00f0ff), hot magenta (#ff2478), sodium amber/gold
		float rEdge = mix( 0.0, 0.07, rNight );
		float sCyan = smoothstep( 0.42 + rEdge, 0.92, sin( rW.x * 1.15 + rW.y * 0.65 + rDrift ) * cos( rW.y * 0.92 - rW.x * 0.54 ) );
		float sMag  = smoothstep( 0.46 + rEdge, 0.94, sin( rW.x * 0.82 - rW.y * 1.24 + 2.1 ) * cos( rW.x * 1.08 + rW.y * 0.47 - rDrift * 0.7 ) );
		float sAmb  = smoothstep( 0.52 + rEdge, 0.96, cos( rW.x * 0.96 + rW.y * 1.05 - 1.4 ) * sin( rW.y * 0.76 - rW.x * 0.88 ) );

		float rNeonBoost = mix( 1.0, 1.48, rNight );
		vec3 rNeonCol =
			vec3( 0.00, 0.88, 1.00 ) * sCyan * 0.86 +
			vec3( 1.00, 0.08, 0.38 ) * sMag  * 0.80 +
			vec3( 1.00, 0.54, 0.06 ) * sAmb  * 0.68;

		// Midnight obsidian-teal/violet sky reflection vs Neon Dusk violet-indigo sheen (confined strictly to puddles)
		vec3 rDuskSheen = mix( vec3( 0.024, 0.042, 0.115 ), vec3( 0.115, 0.028, 0.115 ), clamp( rR.x * 0.5 + 0.5, 0.0, 1.0 ) );
		vec3 rNightSheen = mix( vec3( 0.009, 0.028, 0.076 ), vec3( 0.042, 0.014, 0.072 ), clamp( rR.x * 0.5 + 0.5, 0.0, 1.0 ) );
		vec3 rSkySheen = mix( rDuskSheen, rNightSheen, rNight );
		float rReflMask = ( roadPuddle * 0.96 + 0.03 ) * rFresnel * rDistFade * rUpMask;
		outgoingLight += ( rSkySheen * mix( 0.34, 0.42, rNight ) + rNeonCol * rNeonBoost * ${neonStrength.toFixed(3)} ) * rReflMask;
	}
}
#include <opaque_fragment>
`,
      );
  });
}

// ---------------------------------------------------------------------------
// 3. Zero-Cost Nocturnal Ocean Water Upgrade (deep indigo, neon shoreline glow, moonlight glints)
// ---------------------------------------------------------------------------

/**
 * Upgrades a water `MeshStandardMaterial` (both `water` with normalMap and `stream` without)
 * into a dark nocturnal Atlantic Ocean reflecting deep indigo sky, shimmering cyan/magenta
 * shoreline city glow, animated multi-wave micro-normals, and crisp moonlight wave glints —
 * 0 extra draw calls, 0 extra textures, 0 per-frame allocations.
 */
export function enhanceWaterMaterial<T extends THREE.MeshStandardMaterial>(
  mat: T,
  sunDirection: THREE.Vector3 = SHARED_SUN_DIRECTION,
  timeUniform: { value: number } = SHARED_TIME_UNIFORM,
  options: WaterShaderOptions = {},
): T {
  mat.roughness = Math.min(mat.roughness, 0.09);
  mat.metalness = Math.max(mat.metalness, 0.08);
  mat.envMapIntensity = Math.max(mat.envMapIntensity ?? 1, 2.0);

  const shallowCol = new THREE.Color(options.shallowColor ?? 0x091d36);
  const deepCol = new THREE.Color(options.deepColor ?? 0x050b1c);
  const sparkle = options.sparkleIntensity ?? 1.0;
  const waveAmp = options.waveStrength ?? 1.0;
  const sunUniform = { value: sunDirection };

  return chainOnBeforeCompile<T>(mat, 'water-coastal-v1', (shader) => {
    shader.uniforms.uWaterTime = timeUniform;
    shader.uniforms.uWaterSunDir = sunUniform;
    shader.uniforms.uWaterNight = SHARED_NIGHT_UNIFORM;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
varying vec3 vWaterWorldPos;
`,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
#include <project_vertex>
vec4 waterWp = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
	waterWp = batchingMatrix * waterWp;
#endif
#ifdef USE_INSTANCING
	waterWp = instanceMatrix * waterWp;
#endif
vWaterWorldPos = ( modelMatrix * waterWp ).xyz;
`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
uniform float uWaterTime;
uniform vec3 uWaterSunDir;
uniform float uWaterNight;
varying vec3 vWaterWorldPos;
`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
#include <color_fragment>
{
	// Dark nocturnal Atlantic / Seine absorption applied before lighting so bridge/coast shadows stay intact:
	// Deep Night deepens further into pitch-indigo ocean; Neon Dusk preserves coastal teal-indigo depth.
	float wNight = clamp( uWaterNight, 0.0, 1.0 );
	vec3 wbV = normalize( cameraPosition - vWaterWorldPos );
	float wbNdotV = clamp( wbV.y, 1e-4, 1.0 );
	vec3 wShallow = mix( ${glslColorLinear(shallowCol)}, ${glslColorLinear(shallowCol)} * vec3( 0.48, 0.56, 0.74 ), wNight );
	vec3 wDeep = mix( ${glslColorLinear(deepCol)}, ${glslColorLinear(deepCol)} * vec3( 0.32, 0.38, 0.58 ), wNight );
	vec3 waterBody = mix( wDeep, wShallow, pow( wbNdotV, 0.65 ) );
	diffuseColor.rgb = mix( diffuseColor.rgb, waterBody, 0.90 );
}
`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
#include <normal_fragment_maps>
{
	float wDist = length( vWaterWorldPos - cameraPosition );
	float wNear = 1.0 / ( 1.0 + wDist * 0.0055 );
	float wMid = 1.0 / ( 1.0 + wDist * 0.0014 );
	vec2 wp = vWaterWorldPos.xz;
	float wt = uWaterTime;
	// Three non-axis-aligned animated wave octaves (distance-damped to eliminate far aliasing)
	float a1 = wp.x * 0.24 + wp.y * 0.11 + wt * 0.85;
	float a2 = -wp.x * 0.18 + wp.y * 0.37 - wt * 0.72;
	float a3 = wp.x * 0.92 - wp.y * 0.78 + wt * 1.35;
	float c1 = cos( a1 );
	float c2 = cos( a2 );
	float c3 = cos( a3 );
	float wx = ( c1 * 0.044 + c2 * -0.034 ) * wMid + c3 * 0.028 * wNear;
	float wz = ( c1 * 0.024 + c2 * 0.054 ) * wMid + c3 * -0.024 * wNear;
	vec3 wPerturb = ( viewMatrix * vec4( wx * ${waveAmp.toFixed(3)}, 0.0, wz * ${waveAmp.toFixed(3)}, 0.0 ) ).xyz;
	normal = normalize( normal + wPerturb );
}
`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
{
	float wNight = clamp( uWaterNight, 0.0, 1.0 );
	vec3 wN = normalize( ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz );
	vec3 wV = normalize( cameraPosition - vWaterWorldPos );
	float wNdotV = clamp( dot( wN, wV ), 0.0, 1.0 );
	float wOm = 1.0 - wNdotV;
	float wOm2 = wOm * wOm;
	float wFresnel = 0.03 + 0.97 * ( wOm2 * wOm2 * wOm );

	// Grazing Fresnel sky reflection: pitch-indigo midnight ocean vs neon-twilight dusk
	vec3 wR = reflect( -wV, wN );
	vec2 wSunHz = normalize( uWaterSunDir.xz + vec2( 1e-5, 0.0 ) );
	float wAz = clamp( dot( normalize( wR.xz + vec2( 1e-5, 0.0 ) ), wSunHz ) * 0.5 + 0.5, 1e-4, 1.0 );
	vec3 wDuskHor = mix( vec3( 0.06, 0.18, 0.36 ), vec3( 0.44, 0.10, 0.32 ), pow( wAz, 1.6 ) );
	vec3 wNightHor = mix( vec3( 0.015, 0.048, 0.118 ), vec3( 0.062, 0.022, 0.105 ), pow( wAz, 1.6 ) );
	vec3 wHorizonRefl = mix( wDuskHor, wNightHor, wNight );
	vec3 wZenithRefl = mix( vec3( 0.025, 0.042, 0.14 ), vec3( 0.005, 0.011, 0.038 ), wNight );
	vec3 wSkyRefl = mix( wHorizonRefl, wZenithRefl, sqrt( clamp( wR.y, 0.0, 1.0 ) ) );
	outgoingLight = mix( outgoingLight, max( outgoingLight, wSkyRefl * 0.96 ), wFresnel * 0.78 );

	// Shimmering cyan / magenta / warm-gold shoreline Night City skyline reflection broken across moving waves
	float wWaveRipple = sin( vWaterWorldPos.x * 0.28 - vWaterWorldPos.z * 0.22 + wN.x * 16.0 + uWaterTime * 1.1 );
	float wCityCyanRaw = max( 0.0, sin( vWaterWorldPos.x * 0.042 + vWaterWorldPos.z * 0.031 + wN.z * 11.0 ) * ( 0.5 + 0.5 * wWaveRipple ) );
	float wCityMagRaw  = max( 0.0, cos( vWaterWorldPos.x * 0.035 - vWaterWorldPos.z * 0.048 + wN.x * 11.0 ) * ( 0.5 - 0.5 * wWaveRipple ) );
	float wCityGoldRaw = max( 0.0, sin( vWaterWorldPos.x * 0.029 - vWaterWorldPos.z * 0.037 - wN.z * 9.5 + 1.2 ) * ( 0.5 + 0.5 * cos( wWaveRipple * 1.4 ) ) );
	float wCityCyan = wCityCyanRaw * wCityCyanRaw * wCityCyanRaw;
	float wCityMag  = wCityMagRaw * wCityMagRaw * wCityMagRaw;
	float wCityGold = wCityGoldRaw * wCityGoldRaw * wCityGoldRaw;
	vec3 wCityGlow =
		vec3( 0.00, 0.80, 1.00 ) * wCityCyan * mix( 0.52, 0.78, wNight ) +
		vec3( 0.98, 0.12, 0.46 ) * wCityMag  * mix( 0.44, 0.68, wNight ) +
		vec3( 1.00, 0.66, 0.16 ) * wCityGold * ( 0.54 * wNight );
	outgoingLight += wCityGlow * ( 0.22 + 0.78 * wFresnel );

	// Crisp silver-cyan moonlight wave glints cutting across dark waves
	float wSunVis = clamp( ( reflectedLight.directDiffuse.b + reflectedLight.directSpecular.r ) * 5.0, 0.26, 1.0 );
	vec3 wH = normalize( uWaterSunDir + wV );
	float wNdotH = max( 1e-4, dot( wN, wH ) );
	float wGlintTight = pow( wNdotH, mix( 260.0, 340.0, wNight ) );
	float wGlintBroad = pow( wNdotH, mix( 30.0, 44.0, wNight ) );
	vec3 wMoonTint = mix( vec3( 0.76, 0.90, 1.00 ), vec3( 0.86, 0.95, 1.06 ), wNight );
	float wMoonBoost = mix( 1.0, 1.38, wNight );
	outgoingLight += wMoonTint * wSunVis * wMoonBoost * ( wGlintTight * ${(3.4 * sparkle).toFixed(3)} + wGlintBroad * ${(0.22 * sparkle).toFixed(3)} );
	// Magenta-amber twilight rim glint along the low horizon axis (strong in Neon Dusk, restrained in Deep Night)
	vec3 wLowDir = normalize( vec3( wSunHz.x, 0.12, wSunHz.y ) );
	float wLowH = max( 1e-4, dot( wN, normalize( wLowDir + wV ) ) );
	outgoingLight += vec3( 0.95, 0.24, 0.46 ) * pow( wLowH, 72.0 ) * ${(0.62 * sparkle).toFixed(3)} * ( 1.0 - wNight * 0.88 );
}
#include <opaque_fragment>
`,
      );
  });
}

// ---------------------------------------------------------------------------
// 4. Zero-Cost Nocturnal Terrain & Rio Morros Upgrade (dark lush hills, granite cliffs, cyan rim)
// ---------------------------------------------------------------------------

/**
 * Upgrades the terrain/horizon `field` material for Night City Rio:
 * - Dark lush nocturnal tropical morros (keeping beach sand subtly readable in moonlight),
 * - Dramatic striated dark-slate Rio granite cliff contrast on steep slopes (Sugarloaf,
 *   Morro de São João, Corcovado, Morro do Leme),
 * - Subtle cool-cyan moonlight rim glow on elevated ridges/cliffs so peaks sculpt crisply,
 * - Smooth nocturnal indigo/magenta ocean sheen on sea-level blue horizon water triangles.
 */
export function enhanceTerrainMaterial<T extends THREE.MeshStandardMaterial | THREE.MeshLambertMaterial>(
  mat: T,
  options: TerrainShaderOptions = {},
): T {
  const cliffCol = new THREE.Color(options.cliffColor ?? 0x252c3d);
  const oceanShallowCol = new THREE.Color(0x091d36);
  const oceanDeepCol = new THREE.Color(0x050b1c);
  const detail = options.detailStrength ?? 1.0;
  const waterSheen = options.waterSheen !== false;
  const sunUniform = { value: SHARED_SUN_DIRECTION };

  return chainOnBeforeCompile<T>(mat, 'terrain-relief-v1', (shader) => {
    shader.uniforms.uTerrainSunDir = sunUniform;
    shader.uniforms.uTerrainNight = SHARED_NIGHT_UNIFORM;
    shader.uniforms.uTerrainTime = SHARED_TIME_UNIFORM;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
`,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
#include <project_vertex>
vec4 terrainWp = vec4( transformed, 1.0 );
vec3 terrainWn = objectNormal;
#ifdef USE_BATCHING
	terrainWp = batchingMatrix * terrainWp;
	terrainWn = mat3( batchingMatrix ) * terrainWn;
#endif
#ifdef USE_INSTANCING
	terrainWp = instanceMatrix * terrainWp;
	terrainWn = mat3( instanceMatrix ) * terrainWn;
#endif
vTerrainWorldPos = ( modelMatrix * terrainWp ).xyz;
vTerrainWorldNormal = normalize( mat3( modelMatrix ) * terrainWn );
`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
uniform vec3 uTerrainSunDir;
uniform float uTerrainNight;
uniform float uTerrainTime;
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
#include <color_fragment>
float terrainWaterMask = 0.0;
float terrainCliffMask = 0.0;
float terrainSandMask = 0.0;
{
	float tNight = clamp( uTerrainNight, 0.0, 1.0 );
	vec3 tN = normalize( vTerrainWorldNormal );
	vec2 tp = vTerrainWorldPos.xz;
	${
    waterSheen
      ? /* glsl */ `
	// Sea-level blue-tinted horizon triangles represent Atlantic Ocean / Guanabara Bay / Lagoa
	float tBlueDominance = diffuseColor.b - max( diffuseColor.r, diffuseColor.g * 0.85 );
	terrainWaterMask = smoothstep( 1.6, 0.35, vTerrainWorldPos.y ) * smoothstep( 0.01, 0.055, tBlueDominance );
	`
      : ''
  }
	float tLandMask = 1.0 - terrainWaterMask;

	// Multi-scale world-space organic detail (macro ~60m foliage/ridge clumps, mid ~15m variation)
	float nMacro = sin( tp.x * 0.017 + sin( tp.y * 0.013 ) * 1.4 ) * cos( tp.y * 0.019 - sin( tp.x * 0.011 ) * 1.2 );
	float nMid = sin( tp.x * 0.071 + tp.y * 0.053 ) * cos( tp.y * 0.067 - tp.x * 0.049 );
	float tDist = length( vTerrainWorldPos - cameraPosition );
	float nFineFade = 1.0 / ( 1.0 + tDist * 0.0025 );
	float nFine = sin( tp.x * 0.24 - tp.y * 0.19 ) * cos( tp.y * 0.29 + tp.x * 0.17 ) * nFineFade;

	// Grade terrain vertex colors into rich dark emerald tropical morros & crisp moonlit Copacabana beach sand
	terrainSandMask = smoothstep( 9.0, 2.0, vTerrainWorldPos.y ) * smoothstep( 0.02, 0.10, diffuseColor.r - diffuseColor.b ) * tLandMask;
	vec3 tDuskGrade = mix( vec3( 0.16, 0.30, 0.28 ), vec3( 0.32, 0.35, 0.42 ), terrainSandMask );
	vec3 tDeepNightGrade = mix( vec3( 0.135, 0.285, 0.245 ), vec3( 0.46, 0.52, 0.64 ), terrainSandMask );
	vec3 tNightGrade = mix( tDuskGrade, tDeepNightGrade, tNight );
	diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * tNightGrade, tLandMask );

	float tSlope = 1.0 - clamp( tN.y, 0.0, 1.0 );
	terrainCliffMask = smoothstep( 0.14, 0.40, tSlope + nMacro * 0.05 ) * tLandMask;

	// Striated dark-slate granite cliff contrast for steep Rio morros (Sugarloaf, Corcovado, Morro de Sao Joao)
	float strata = 0.78 + 0.22 * sin( vTerrainWorldPos.y * 0.24 + nMacro * 2.4 + nMid * 0.9 );
	vec3 granite = ${glslColorLinear(cliffCol)} * strata * mix( 1.0, 0.88, tNight );
	diffuseColor.rgb = mix( diffuseColor.rgb, granite, terrainCliffMask * 0.82 );

	// Subtle organic luminance detail across hillside jungle canopy and rock faces
	float lumVar = 1.0 + ( nMacro * 0.14 + nMid * 0.065 + nFine * 0.04 ) * ${detail.toFixed(3)} * tLandMask;
	diffuseColor.rgb *= lumVar;

	// Deepen horizon ocean water into the EXACT nocturnal Atlantic absorption of enhanceWaterMaterial
	// so crossing the fine-relief / horizon border is 100% seamless from 250 m altitude!
	vec3 twV = normalize( cameraPosition - vTerrainWorldPos );
	float twNdotV = clamp( twV.y, 1e-4, 1.0 );
	vec3 twShallow = mix( ${glslColorLinear(oceanShallowCol)}, ${glslColorLinear(oceanShallowCol)} * vec3( 0.48, 0.56, 0.74 ), tNight );
	vec3 twDeep = mix( ${glslColorLinear(oceanDeepCol)}, ${glslColorLinear(oceanDeepCol)} * vec3( 0.32, 0.38, 0.58 ), tNight );
	vec3 twBody = mix( twDeep, twShallow, pow( twNdotV, 0.65 ) );
	diffuseColor.rgb = mix( diffuseColor.rgb, twBody, terrainWaterMask * 0.96 );
}
`,
      );

    if (shader.fragmentShader.includes('#include <roughnessmap_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
#include <roughnessmap_fragment>
roughnessFactor = mix( roughnessFactor, 0.76, terrainCliffMask * 0.65 );
roughnessFactor = mix( roughnessFactor, 0.16, terrainWaterMask );
roughnessFactor = mix( roughnessFactor, 0.095, terrainWaterMask * 0.9 );
`,
      );
    }

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      /* glsl */ `
{
	float tNight = clamp( uTerrainNight, 0.0, 1.0 );
	vec3 tN = normalize( vTerrainWorldNormal );
	vec3 tV = normalize( cameraPosition - vTerrainWorldPos );
	// Subtle cool-silver moonlight sheen on sandy beach crescent so Copacabana Beach reads cleanly at midnight
	if ( terrainSandMask > 0.01 && tNight > 0.01 ) {
		float tMoonFace = 0.45 + 0.55 * max( 0.0, dot( tN, uTerrainSunDir ) );
		float tSandGraz = 0.35 + 0.65 * pow( max( 1.0 - saturate( dot( tN, tV ) ), 1e-4 ), 2.2 );
		outgoingLight += vec3( 0.024, 0.036, 0.058 ) * terrainSandMask * tMoonFace * tSandGraz * tNight;
	}
	// Crisp cool-silver moonlight ridge rim on elevated morros & granite cliffs (Sugarloaf, Corcovado, Leme)
	float tElevRim = smoothstep( 28.0, 220.0, vTerrainWorldPos.y ) * ( 1.0 - terrainWaterMask );
	if ( tElevRim > 0.01 ) {
		float tGrazing = pow( max( 1.0 - saturate( dot( tN, tV ) ), 1e-4 ), 3.2 );
		float tSunRim = 0.30 + 0.70 * max( 0.0, dot( tN, uTerrainSunDir ) );
		float tRidgeBoost = mix( 0.55, 1.38, terrainCliffMask );
		vec3 tRimCol = mix( vec3( 0.045, 0.18, 0.36 ), vec3( 0.20, 0.34, 0.54 ), tNight );
		outgoingLight += tRimCol * tGrazing * tSunRim * tElevRim * tRidgeBoost;
	}
	${
    waterSheen
      ? /* glsl */ `
	if ( terrainWaterMask > 0.01 ) {
		// Seamless match to enhanceWaterMaterial: animated 3-octave wave normal, Fresnel sky, neon reflections & moonlight glints
		float hwDist = length( vTerrainWorldPos - cameraPosition );
		float hwNear = 1.0 / ( 1.0 + hwDist * 0.0055 );
		float hwMid = 1.0 / ( 1.0 + hwDist * 0.0014 );
		vec2 hwp = vTerrainWorldPos.xz;
		float hwt = uTerrainTime;
		float ha1 = hwp.x * 0.24 + hwp.y * 0.11 + hwt * 0.85;
		float ha2 = -hwp.x * 0.18 + hwp.y * 0.37 - hwt * 0.72;
		float ha3 = hwp.x * 0.92 - hwp.y * 0.78 + hwt * 1.35;
		float hwx = ( cos( ha1 ) * 0.044 + cos( ha2 ) * -0.034 ) * hwMid + cos( ha3 ) * 0.028 * hwNear;
		float hwz = ( cos( ha1 ) * 0.024 + cos( ha2 ) * 0.054 ) * hwMid + cos( ha3 ) * -0.024 * hwNear;
		vec3 hwN = normalize( vec3( tN.x + hwx, max( tN.y, 0.5 ), tN.z + hwz ) );

		float hwNdotV = clamp( dot( hwN, tV ), 0.0, 1.0 );
		float hwOm = 1.0 - hwNdotV;
		float hwOm2 = hwOm * hwOm;
		float hwFresnel = 0.03 + 0.97 * ( hwOm2 * hwOm2 * hwOm );

		vec3 hwR = reflect( -tV, hwN );
		vec2 hwSunHz = normalize( uTerrainSunDir.xz + vec2( 1e-5, 0.0 ) );
		float hwAz = clamp( dot( normalize( hwR.xz + vec2( 1e-5, 0.0 ) ), hwSunHz ) * 0.5 + 0.5, 1e-4, 1.0 );
		vec3 hwDuskHor = mix( vec3( 0.06, 0.18, 0.36 ), vec3( 0.44, 0.10, 0.32 ), pow( hwAz, 1.6 ) );
		vec3 hwNightHor = mix( vec3( 0.015, 0.048, 0.118 ), vec3( 0.062, 0.022, 0.105 ), pow( hwAz, 1.6 ) );
		vec3 hwHorizonRefl = mix( hwDuskHor, hwNightHor, tNight );
		vec3 hwZenithRefl = mix( vec3( 0.025, 0.042, 0.14 ), vec3( 0.005, 0.011, 0.038 ), tNight );
		vec3 hwSkyRefl = mix( hwHorizonRefl, hwZenithRefl, sqrt( clamp( hwR.y, 0.0, 1.0 ) ) );
		outgoingLight = mix( outgoingLight, max( outgoingLight, hwSkyRefl * 0.96 ), hwFresnel * 0.78 * terrainWaterMask );

		// Shimmering shoreline cyan/magenta/gold reflections seamlessly crossing the area border (gently fading far offshore)
		float hwCoastalFade = 1.0 - smoothstep( 1600.0, 4400.0, length( hwp ) );
		float hwRipple = sin( hwp.x * 0.28 - hwp.y * 0.22 + hwN.x * 16.0 + hwt * 1.1 );
		float hwCyanRaw = max( 0.0, sin( hwp.x * 0.042 + hwp.y * 0.031 + hwN.z * 11.0 ) * ( 0.5 + 0.5 * hwRipple ) );
		float hwMagRaw  = max( 0.0, cos( hwp.x * 0.035 - hwp.y * 0.048 + hwN.x * 11.0 ) * ( 0.5 - 0.5 * hwRipple ) );
		float hwGoldRaw = max( 0.0, sin( hwp.x * 0.029 - hwp.y * 0.037 - hwN.z * 9.5 + 1.2 ) * ( 0.5 + 0.5 * cos( hwRipple * 1.4 ) ) );
		vec3 hwCityGlow =
			vec3( 0.00, 0.80, 1.00 ) * ( hwCyanRaw * hwCyanRaw * hwCyanRaw ) * mix( 0.52, 0.78, tNight ) +
			vec3( 0.98, 0.12, 0.46 ) * ( hwMagRaw * hwMagRaw * hwMagRaw ) * mix( 0.44, 0.68, tNight ) +
			vec3( 1.00, 0.66, 0.16 ) * ( hwGoldRaw * hwGoldRaw * hwGoldRaw ) * ( 0.54 * tNight );
		outgoingLight += hwCityGlow * ( 0.22 + 0.78 * hwFresnel ) * ( 0.18 + 0.82 * hwCoastalFade ) * terrainWaterMask;

		// Crisp silver-cyan moonlight wave glints matching enhanceWaterMaterial across the border
		vec3 hwH = normalize( uTerrainSunDir + tV );
		float hwNdotH = max( 1e-4, dot( hwN, hwH ) );
		float hwGlintTight = pow( hwNdotH, mix( 260.0, 340.0, tNight ) );
		float hwGlintBroad = pow( hwNdotH, mix( 30.0, 44.0, tNight ) );
		vec3 hwMoonTint = mix( vec3( 0.76, 0.90, 1.00 ), vec3( 0.86, 0.95, 1.06 ), tNight );
		float hwMoonBoost = mix( 1.0, 1.38, tNight );
		outgoingLight += hwMoonTint * hwMoonBoost * ( hwGlintTight * 3.1 + hwGlintBroad * 0.20 ) * terrainWaterMask;

		vec3 hwLowDir = normalize( vec3( hwSunHz.x, 0.12, hwSunHz.y ) );
		float hwLowH = max( 1e-4, dot( hwN, normalize( hwLowDir + tV ) ) );
		outgoingLight += vec3( 0.95, 0.24, 0.46 ) * pow( hwLowH, 72.0 ) * 0.58 * ( 1.0 - tNight * 0.88 ) * terrainWaterMask;
	}
	`
      : ''
  }
}
#include <opaque_fragment>
`,
    );
  });
}

// ---------------------------------------------------------------------------
// 5. Glowing Cyberpunk Hillside Favelas, Skyline & Cristo Redentor Landmark
// ---------------------------------------------------------------------------

/**
 * Transforms the 4,336 distant 3D `backdrop` boxes (`MeshLambertMaterial` or `MeshStandardMaterial`
 * with `vertexColors: true`) into dark architectural silhouettes studded with photorealistic Rio de Janeiro
 * nocturnal window lights (warm sodium-amber & tungsten glow, crisp neutral/office white, and rare subtle
 * pale cool-blue highlights) so Babilônia, Chapéu Mangueira, Pavão-Pavãozinho, Cantagalo, Tabajaras, Leme
 * & Botafogo shimmer like real Rio at night — plus Cristo Redentor's warm-gold uplight (>650 m)!
 * 0 extra draw calls, 0 extra textures, 0 per-frame allocations.
 */
export function enhanceBackdropMaterial<T extends THREE.MeshLambertMaterial | THREE.MeshStandardMaterial>(
  mat: T,
  sunDirection: THREE.Vector3 = SHARED_SUN_DIRECTION,
  options: BackdropShaderOptions = {},
): T {
  const sunUniform = { value: options.sunDirection ?? sunDirection };
  const detail = options.facadeDetail ?? 1.0;

  return chainOnBeforeCompile<T>(mat, 'backdrop-skyline-v1', (shader) => {
    shader.uniforms.uBackdropSunDir = sunUniform;
    shader.uniforms.uBackdropNight = SHARED_NIGHT_UNIFORM;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
varying vec3 vBackdropWorldPos;
varying vec3 vBackdropWorldNormal;
`,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
#include <project_vertex>
vec4 backdropWp = vec4( transformed, 1.0 );
vec3 backdropWn = objectNormal;
#ifdef USE_BATCHING
	backdropWp = batchingMatrix * backdropWp;
	backdropWn = mat3( batchingMatrix ) * backdropWn;
#endif
#ifdef USE_INSTANCING
	backdropWp = instanceMatrix * backdropWp;
	backdropWn = mat3( instanceMatrix ) * backdropWn;
#endif
vBackdropWorldPos = ( modelMatrix * backdropWp ).xyz;
vBackdropWorldNormal = normalize( mat3( modelMatrix ) * backdropWn );
`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
uniform vec3 uBackdropSunDir;
uniform float uBackdropNight;
varying vec3 vBackdropWorldPos;
varying vec3 vBackdropWorldNormal;
`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
#include <color_fragment>
{
	float bNight = clamp( uBackdropNight, 0.0, 1.0 );
	vec3 bN = normalize( vBackdropWorldNormal );
	float bRoof = smoothstep( 0.55, 0.85, bN.y );
	float bSunFace = max( 0.0, dot( bN, uBackdropSunDir ) );
	float bCristo = smoothstep( 648.0, 665.0, vBackdropWorldPos.y );

	// Deep nocturnal architectural silhouettes so glowing hillside constellations & skyline lights burst cleanly
	vec3 roofLift = mix( vec3( 0.24, 0.26, 0.38 ), vec3( 0.12, 0.14, 0.24 ), bNight );
	vec3 wallShadow = mix( vec3( 0.16, 0.17, 0.29 ), vec3( 0.08, 0.09, 0.17 ), bNight );
	vec3 wallLit = mix( vec3( 0.30, 0.34, 0.48 ), vec3( 0.19, 0.23, 0.35 ), bNight );
	vec3 wallTone = mix( wallShadow, wallLit, bSunFace );
	vec3 nightTint = mix( wallTone, roofLift, bRoof );
	// Keep Cristo Redentor's stone crisp to catch its monumental warm-gold architectural uplight
	nightTint = mix( nightTint, mix( vec3( 0.72, 0.76, 0.86 ), vec3( 0.84, 0.86, 0.94 ), bNight ), bCristo );
	diffuseColor.rgb *= nightTint;
}
`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
{
	float bNight = clamp( uBackdropNight, 0.0, 1.0 );
	vec3 bN = normalize( vBackdropWorldNormal );
	float bRoof = smoothstep( 0.55, 0.85, bN.y );
	float bWall = 1.0 - bRoof;
	float bDist = length( vBackdropWorldPos - cameraPosition );
	float bCristo = smoothstep( 648.0, 665.0, vBackdropWorldPos.y );

	// 1. Photorealistic nocturnal Rio constellation on vertical favela & skyline facades
	float bWallActive = bWall * ( 1.0 - bCristo ) * ${detail.toFixed(3)};
	if ( bWallActive > 0.005 ) {
		float bHoriz = vBackdropWorldPos.x * bN.z - vBackdropWorldPos.z * bN.x;
		float bVert = vBackdropWorldPos.y;

		// Architectural window cell grid (~2.7m bays x ~2.7m storeys)
		vec2 bGrid = vec2( bHoriz * 0.37, bVert * 0.37 );
		vec2 bCell = floor( bGrid );
		vec2 bFrac = fract( bGrid );

		// Crisp rectangular window panes, smoothly blended at multi-km distance to prevent sub-pixel shimmer
		float bPaneX = smoothstep( 0.14, 0.26, bFrac.x ) * ( 1.0 - smoothstep( 0.74, 0.86, bFrac.x ) );
		float bPaneY = smoothstep( 0.20, 0.34, bFrac.y ) * ( 1.0 - smoothstep( 0.74, 0.86, bFrac.y ) );
		float bFloorBand = bPaneX * bPaneY;
		float bFarSoft = smoothstep( 1500.0, 4200.0, bDist );
		float bPane = mix( bFloorBand, mix( 0.34, 0.44, bNight ), bFarSoft * 0.65 );

		// Lively irregular cluster masks so Babilonia, Chapeu Mangueira, Pavao-Pavaozinho, Cantagalo & Tabajaras sparkle organically
		vec2 bBlockId = floor( vBackdropWorldPos.xz * 0.055 );
		float bFaceId = floor( bN.x * 3.1 + bN.z * 7.3 );
		float bCluster = fract( sin( dot( bBlockId + vec2( floor( bVert * 0.085 ), bFaceId ), vec2( 269.5, 183.3 ) ) ) * 43758.5453 );
		float bSeed = fract( sin( dot( bCell + bBlockId * 13.7 + vec2( bFaceId * 5.3, 0.0 ), vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
		float bColHash = fract( sin( dot( bCell + bBlockId * 7.1, vec2( 419.2, 371.9 ) ) ) * 43758.5453 );

		// Hillside favelas (y > 20m) glow richly with warm golden-amber sodium & natural white lights in Deep Night
		float bHillside = smoothstep( 18.0, 75.0, bVert );
		float bThreshold = mix( 0.44, 0.84, bCluster ) - bNight * ( 0.05 + 0.06 * bHillside );
		float bLit = step( bThreshold, bSeed );
		float bBright = ( 0.48 + 0.68 * fract( bSeed * 19.7 ) ) * mix( 0.92, 1.24, bNight );

		// Photorealistic Rio de Janeiro night palette (calibrated in linear HDR before ACES tone mapping so gold stays rich & never clips white):
		// ~75% warm golden-amber sodium & tungsten, ~22% crisp neutral/office white, ~3% subtle pale cyan-blue highlight
		vec3 bWinCol = vec3( 1.00, 0.54, 0.14 );
		if ( bColHash < 0.30 ) {
			bWinCol = vec3( 0.95, 0.42, 0.08 );
		} else if ( bColHash < 0.58 ) {
			bWinCol = vec3( 1.00, 0.54, 0.14 );
		} else if ( bColHash < 0.75 ) {
			bWinCol = vec3( 1.00, 0.70, 0.30 );
		} else if ( bColHash < 0.88 ) {
			bWinCol = vec3( 0.84, 0.85, 0.90 ) * 0.78;
		} else if ( bColHash < 0.97 ) {
			bWinCol = vec3( 0.58, 0.72, 0.90 ) * 0.74;
		} else {
			bWinCol = vec3( 0.26, 0.62, 0.88 ) * 0.72;
		}
		// Gently enrich hillside favela sodium warmth & scale cleanly for Deep Night vs Neon Dusk
		bWinCol = mix( bWinCol, bWinCol * vec3( 1.08, 0.92, 0.70 ), bHillside * 0.55 );
		bWinCol *= mix( 1.05, 1.38, bNight );

		outgoingLight += bWinCol * bPane * bLit * bBright * bWallActive;
	}

	// 2. Monumental warm-gold architectural uplight halo on Cristo Redentor (> 650 m atop Corcovado)
	if ( bCristo > 0.005 ) {
		vec3 bV = normalize( cameraPosition - vBackdropWorldPos );
		float bRim = 0.42 + 0.58 * pow( max( 1.0 - saturate( dot( bN, bV ) ), 1e-4 ), 1.8 );
		float bHeightMix = smoothstep( 658.0, 712.0, vBackdropWorldPos.y );
		vec3 bGoldBase = mix( vec3( 1.48, 1.02, 0.52 ), vec3( 2.18, 1.48, 0.66 ), bNight );
		vec3 bWarmCrown = mix( vec3( 1.38, 1.22, 0.94 ), vec3( 1.96, 1.72, 1.26 ), bNight );
		vec3 bUplight = mix( bGoldBase, bWarmCrown, bHeightMix * 0.45 );
		outgoingLight += bUplight * bRim * bCristo;
	}
}
#include <opaque_fragment>
`,
      );
  });
}

// ---------------------------------------------------------------------------
// 6. Zero-Cost Stealth-Cyber Iridescent Car Paint & Armored Cyber-Visor Glass
// ---------------------------------------------------------------------------

/**
 * Enhances automotive paint (`MeshPhysicalMaterial` or `MeshStandardMaterial`) with deep
 * stealth-cyber metallic clearcoat response, two-tone obsidian-indigo flop, and dramatic
 * iridescent cyan/magenta grazing Fresnel sheen — 0 extra draw calls, 0 extra passes, 0 extra varyings.
 */
export function enhanceCarPaint<T extends THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial>(
  mat: T,
  options: CarPaintOptions = {},
): T {
  mat.metalness = options.metalness ?? 0.62;
  mat.roughness = options.roughness ?? 0.20;
  mat.envMapIntensity = options.envMapIntensity ?? 1.85;
  if ('clearcoat' in mat) {
    mat.clearcoat = 1.0;
    mat.clearcoatRoughness = options.clearcoatRoughness ?? 0.025;
    mat.ior = 1.6;
    mat.reflectivity = 0.98;
  }

  const flop = options.flopStrength ?? 1.0;

  return chainOnBeforeCompile<T>(mat, 'car-paint-clearcoat-v1', (shader) => {
    shader.uniforms.uCarPaintNight = SHARED_NIGHT_UNIFORM;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
uniform float uCarPaintNight;
`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
{
	float cpNight = clamp( uCarPaintNight, 0.0, 1.0 );
	float cpNdotV = saturate( dot( geometryNormal, geometryViewDir ) );
	float cpFresnel = pow4( 1.0 - cpNdotV );
	// Stealth-cyber metallic flop: extra-crisp obsidian-indigo flanks & bright metallic crest specular in Deep Night
	vec3 cpFlank = mix( vec3( 0.74, 0.82, 1.08 ), vec3( 0.66, 0.78, 1.16 ), cpNight );
	vec3 cpFace = mix( vec3( 1.06, 1.08, 1.14 ), vec3( 1.18, 1.21, 1.28 ), cpNight );
	vec3 cpFlop = mix( cpFlank, cpFace, cpNdotV );
	outgoingLight = mix( outgoingLight, outgoingLight * cpFlop, ${(0.85 * flop).toFixed(3)} );
	// Dramatic cyan <-> magenta iridescent clearcoat grazing Fresnel sheen (boosted crispness in Deep Night)
	float cpIridesc = saturate( geometryNormal.y * 0.55 + geometryNormal.x * 0.35 + 0.45 );
	vec3 cpMagRim = mix( vec3( 0.56, 0.06, 0.34 ), vec3( 0.78, 0.08, 0.48 ), cpNight );
	vec3 cpCyanRim = mix( vec3( 0.02, 0.52, 0.72 ), vec3( 0.02, 0.74, 1.02 ), cpNight );
	vec3 cpNeonSheen = mix( cpMagRim, cpCyanRim, cpIridesc );
	outgoingLight += cpNeonSheen * cpFresnel * mix( ${(0.68 * flop).toFixed(3)}, ${(0.96 * flop).toFixed(3)}, cpNight );
}
#include <opaque_fragment>
`,
      );
  });
}

/**
 * Polishes automotive window glass (`MeshPhysicalMaterial` or `MeshStandardMaterial`)
 * into dark reflective cyber-visor glass with crisp cyan/magenta grazing sheen and high PMREM
 * neon reflection — without interfering with shatter state changes in `breakParts()`.
 */
export function enhanceCarGlass<T extends THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial>(mat: T): T {
  mat.envMapIntensity = Math.max(mat.envMapIntensity ?? 1, 2.15);
  mat.roughness = Math.min(mat.roughness ?? 0.06, 0.04);
  mat.metalness = Math.max(mat.metalness ?? 0.2, 0.25);
  if ('clearcoat' in mat) {
    mat.clearcoat = 1.0;
    mat.clearcoatRoughness = Math.min(mat.clearcoatRoughness ?? 0.05, 0.018);
    mat.ior = 1.56;
    mat.reflectivity = 0.98;
  }

  return chainOnBeforeCompile<T>(mat, 'car-glass-cyber-v1', (shader) => {
    shader.uniforms.uCarGlassNight = SHARED_NIGHT_UNIFORM;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
uniform float uCarGlassNight;
`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
{
	float cgNight = clamp( uCarGlassNight, 0.0, 1.0 );
	float cgNdotV = saturate( dot( geometryNormal, geometryViewDir ) );
	float cgFresnel = pow4( 1.0 - cgNdotV );
	float cgTop = saturate( geometryNormal.y * 0.65 + 0.45 );
	vec3 cgNightRim = mix( vec3( 0.36, 0.06, 0.28 ), vec3( 0.04, 0.50, 0.78 ), cgTop );
	vec3 cgRim = mix( vec3( 0.03, 0.30, 0.48 ), cgNightRim, cgNight );
	outgoingLight += cgRim * cgFresnel;
}
#include <opaque_fragment>
`,
      );
  });
}

// ---------------------------------------------------------------------------
// 7. High-Altitude Night City Gravel Roof Deck & Outer City-Glow Skirt Shaders
// ---------------------------------------------------------------------------

/**
 * Normal-gated rooftop deck upgrade for the shared `render` material (used on both vertical
 * walls and 697+ flat gravel roofs): strictly active ONLY on upward-facing horizontal roof decks
 * (`worldNormal.y > 0.78`), leaving vertical facades 100% untouched!
 * Adds world-space concrete deck expansion grids, dark HVAC/vent silhouettes, wet midnight
 * puddles, and tasteful glowing warm-amber/cyan penthouse skylight squares.
 */
export function enhanceRoofDeckMaterial<T extends THREE.MeshStandardMaterial>(mat: T): T {
  return chainOnBeforeCompile<T>(mat, 'roof-deck-cyber-v1', (shader) => {
    shader.uniforms.uRoofNight = SHARED_NIGHT_UNIFORM;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
varying vec3 vRoofWorldPos;
varying vec3 vRoofWorldNormal;
`,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
#include <project_vertex>
vec4 roofWp = vec4( transformed, 1.0 );
vec3 roofWn = objectNormal;
#ifdef USE_BATCHING
	roofWp = batchingMatrix * roofWp;
	roofWn = mat3( batchingMatrix ) * roofWn;
#endif
#ifdef USE_INSTANCING
	roofWp = instanceMatrix * roofWp;
	roofWn = mat3( instanceMatrix ) * roofWn;
#endif
vRoofWorldPos = ( modelMatrix * roofWp ).xyz;
vRoofWorldNormal = normalize( mat3( modelMatrix ) * roofWn );
`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
uniform float uRoofNight;
varying vec3 vRoofWorldPos;
varying vec3 vRoofWorldNormal;
`,
      )
      .replace(
        '#include <alphamap_fragment>',
        /* glsl */ `
#include <alphamap_fragment>
float roofDeckMask = smoothstep( 0.78, 0.94, vRoofWorldNormal.y );
float roofWetness = 0.0;
float roofSkyLit = 0.0;
vec3 roofSkyCol = vec3( 0.0 );
if ( roofDeckMask > 0.01 ) {
	vec2 rp = vRoofWorldPos.xz;
	// 6 m structural concrete waterproofing deck seams + per-slab tonal variation
	vec2 slabCell = floor( rp * 0.1667 );
	vec2 slabFrac = fract( rp * 0.1667 );
	float seamX = 1.0 - smoothstep( 0.0, 0.032, min( slabFrac.x, 1.0 - slabFrac.x ) );
	float seamZ = 1.0 - smoothstep( 0.0, 0.032, min( slabFrac.y, 1.0 - slabFrac.y ) );
	float seam = max( seamX, seamZ );
	float slabHash = fract( sin( dot( slabCell, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
	float slabHash2 = fract( sin( dot( slabCell + vec2( 19.3, 41.7 ), vec2( 269.5, 183.3 ) ) ) * 43758.5453 );

	// Dark rooftop mechanical HVAC/vent silhouettes on ~32% of deck modules
	float hvacBox =
		step( 0.68, slabHash ) *
		smoothstep( 0.18, 0.22, slabFrac.x ) * ( 1.0 - smoothstep( 0.56, 0.60, slabFrac.x ) ) *
		smoothstep( 0.22, 0.26, slabFrac.y ) * ( 1.0 - smoothstep( 0.58, 0.62, slabFrac.y ) );
	float ventFan =
		step( 0.42, slabHash2 ) * step( slabHash2, 0.68 ) *
		( 1.0 - smoothstep( 0.10, 0.14, length( slabFrac - vec2( 0.72, 0.70 ) ) ) );

	// Subtle rain-wet roof puddles
	float rPud = sin( rp.x * 0.13 + sin( rp.y * 0.11 ) * 1.2 ) * cos( rp.y * 0.15 - rp.x * 0.09 );
	roofWetness = smoothstep( 0.05, 0.48, rPud ) * roofDeckMask;

	// Deep asphalt-slate roof concrete tint with crisp seam lines & mechanical silhouettes
	vec3 deckCol = diffuseColor.rgb * mix( 0.56, 0.74, slabHash ) * vec3( 0.88, 0.93, 1.05 );
	deckCol *= 1.0 - seam * 0.42;
	deckCol = mix( deckCol, vec3( 0.055, 0.070, 0.105 ), max( hvacBox * 0.75, ventFan * 0.80 ) );
	deckCol *= mix( 1.0, 0.68, roofWetness );
	diffuseColor.rgb = mix( diffuseColor.rgb, deckCol, roofDeckMask );

	// Tasteful glowing warm-amber & electric-cyan penthouse skylight squares on ~11% of roof tiles
	if ( slabHash > 0.89 && vRoofWorldPos.y > 8.0 ) {
		float skX = smoothstep( 0.24, 0.28, slabFrac.x ) * ( 1.0 - smoothstep( 0.72, 0.76, slabFrac.x ) );
		float skY = smoothstep( 0.26, 0.30, slabFrac.y ) * ( 1.0 - smoothstep( 0.68, 0.72, slabFrac.y ) );
		// Dark skylight mullion cross
		float mulX = smoothstep( 0.015, 0.032, abs( slabFrac.x - 0.50 ) );
		float mulY = smoothstep( 0.015, 0.032, abs( slabFrac.y - 0.49 ) );
		roofSkyLit = skX * skY * mulX * mulY * roofDeckMask;
		roofSkyCol = slabHash2 > 0.45 ? vec3( 1.15, 0.74, 0.26 ) : vec3( 0.08, 0.92, 1.15 );
	}
}
`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
#include <roughnessmap_fragment>
if ( roofDeckMask > 0.01 ) {
	roughnessFactor = mix( roughnessFactor, mix( 0.56, 0.14, roofWetness ), roofDeckMask );
}
`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
if ( roofDeckMask > 0.01 ) {
	float rNight = clamp( uRoofNight, 0.0, 1.0 );
	vec3 rV = normalize( cameraPosition - vRoofWorldPos );
	float rOm = 1.0 - clamp( rV.y, 0.0, 1.0 );
	float rFres = rOm * rOm * rOm;
	vec3 rSkyGlint = mix( vec3( 0.04, 0.06, 0.15 ), vec3( 0.018, 0.055, 0.125 ), rNight );
	outgoingLight += rSkyGlint * rFres * ( 0.18 + 0.52 * roofWetness ) * roofDeckMask;
	outgoingLight += roofSkyCol * roofSkyLit * mix( 0.52, 0.96, rNight );
}
#include <opaque_fragment>
`,
      );
  });
}

/**
 * Upgrades the flat-map `backdrop` surface & circular distant city-glow skirt ring (e.g. Paris
 * Île de la Cité beyond the 3D buildings) into a seamless nocturnal metropolitan boulevard tapestry
 * with warm sodium-amber avenues and restrained cyan/magenta city light clusters that dissolve
 * cleanly into midnight horizon haze with ZERO square edges from 180–250 m altitude.
 */
export function enhanceCitySkirtMaterial<T extends THREE.MeshStandardMaterial>(mat: T): T {
  return chainOnBeforeCompile<T>(mat, 'city-skirt-cyber-v1', (shader) => {
    shader.uniforms.uSkirtNight = SHARED_NIGHT_UNIFORM;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
varying vec3 vSkirtWorldPos;
`,
      )
      .replace(
        '#include <project_vertex>',
        /* glsl */ `
#include <project_vertex>
vec4 skirtWp = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
	skirtWp = batchingMatrix * skirtWp;
#endif
#ifdef USE_INSTANCING
	skirtWp = instanceMatrix * skirtWp;
#endif
vSkirtWorldPos = ( modelMatrix * skirtWp ).xyz;
`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
#include <common>
uniform float uSkirtNight;
varying vec3 vSkirtWorldPos;
`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
#include <color_fragment>
{
	float skR = length( vSkirtWorldPos.xz );
	float skOuter = smoothstep( 520.0, 1180.0, skR );
	float skNight = clamp( uSkirtNight, 0.0, 1.0 );
	vec3 skDark = mix( vec3( 0.036, 0.040, 0.068 ), vec3( 0.018, 0.024, 0.044 ), skNight );
	diffuseColor.rgb = mix( diffuseColor.rgb * mix( 0.85, 0.58, skNight ), skDark, skOuter * 0.85 );
}
`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
{
	float skR = length( vSkirtWorldPos.xz );
	float skInnerFade = smoothstep( 620.0, 1150.0, skR );
	float skOuterFade = 1.0 - smoothstep( 2600.0, 5200.0, skR );
	float skActive = skInnerFade * skOuterFade;
	if ( skActive > 0.005 ) {
		float skNight = clamp( uSkirtNight, 0.0, 1.0 );
		// Slightly rotated metropolitan Parisian boulevard grid (~85 m major avenues, ~24 m blocks)
		vec2 p = vSkirtWorldPos.xz;
		vec2 rp = vec2( p.x * 0.966 - p.y * 0.259, p.x * 0.259 + p.y * 0.966 );
		vec2 majF = abs( fract( rp / 88.0 + 0.5 ) - 0.5 );
		float avenue = max( 1.0 - smoothstep( 0.0, 0.048, majF.x ), 1.0 - smoothstep( 0.0, 0.048, majF.y ) );
		vec2 blkCell = floor( rp / 26.0 );
		vec2 blkF = fract( rp / 26.0 );
		float blkHash = fract( sin( dot( blkCell, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
		float blkCol = fract( sin( dot( blkCell + vec2( 31.7, 17.3 ), vec2( 269.5, 183.3 ) ) ) * 43758.5453 );
		// Distant boulevard streetlamp beads & warm block glow
		float lampBead = smoothstep( 0.35, 0.0, length( blkF - vec2( 0.5 ) ) ) * step( 0.64, blkHash );
		vec3 aveCol = vec3( 1.05, 0.64, 0.22 ) * avenue * ( 0.22 + 0.26 * blkHash );
		vec3 dotCol = blkCol > 0.82 ? vec3( 0.08, 0.84, 1.10 ) : blkCol > 0.68 ? vec3( 0.98, 0.20, 0.58 ) : vec3( 1.18, 0.76, 0.28 );
		outgoingLight += ( aveCol + dotCol * lampBead * 0.62 ) * skActive * mix( 0.42, 0.88, skNight );
	}
}
#include <opaque_fragment>
`,
      );
  });
}
