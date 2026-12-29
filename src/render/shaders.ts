import * as THREE from 'three';
import { CLIMATE } from './climate';

/** Shared uniform block for altitude- & sun-aware aerial perspective. */
export interface AerialPerspectiveUniforms {
  uSunDir: { value: THREE.Vector3 };
  uFogNear: { value: number };
  uFogFar: { value: number };
  uHazeColor: { value: THREE.Color };
  uSunScatterColor: { value: THREE.Color };
  uHeightFalloff: { value: number };
}

export interface AerialPerspectiveOptions {
  /** Haze [near, far] in metres (e.g. [1500, 7500] on horizon maps, [180, 1250] on compact maps) */
  haze?: readonly [number, number];
  /** Base coastal aerial blue tint */
  hazeColor?: THREE.ColorRepresentation;
  /** Warm forward Mie scattering color when looking toward the sun */
  sunScatterColor?: THREE.ColorRepresentation;
  /** Exponential height attenuation factor (1/m). Higher peaks emerge clearer through thinner upper air. */
  heightFalloff?: number;
}

export interface WaterShaderOptions {
  /** Steep look-down coastal turquoise-teal tint */
  shallowColor?: THREE.ColorRepresentation;
  /** Mid-to-far deep Atlantic blue tint */
  deepColor?: THREE.ColorRepresentation;
  /** Strength of sunlit specular wave sparkle (default 1.0) */
  sparkleIntensity?: number;
  /** Strength of procedural world-space wave normal perturbation (default 1.0) */
  waveStrength?: number;
}

export interface TerrainShaderOptions {
  /** Granite cliff color blended on steep slopes (default 0x7d776d) */
  cliffColor?: THREE.ColorRepresentation;
  /** Amplitude of world-space organic luminance detail (default 1.0) */
  detailStrength?: number;
  /** Give sea-level blue horizon water triangles smooth ocean specular & Fresnel sheen (default true) */
  waterSheen?: boolean;
}

export interface BackdropShaderOptions {
  /** Normalized sun direction for rooftop & directional facade lighting */
  sunDirection?: THREE.Vector3;
  /** Intensity of subtle procedural storey/window architectural rhythm (default 1.0) */
  facadeDetail?: number;
}

export interface CarPaintOptions {
  metalness?: number;
  roughness?: number;
  clearcoatRoughness?: number;
  envMapIntensity?: number;
  /** Strength of metallic two-tone flop & grazing Fresnel clearcoat sheen (default 1.0) */
  flopStrength?: number;
}

/** Default coastal late-morning sun direction: polar 50°, azimuth 125° (40° elevation from SW). */
export const DEFAULT_SUN_DIRECTION = new THREE.Vector3().setFromSphericalCoords(
  1,
  THREE.MathUtils.degToRad(50),
  THREE.MathUtils.degToRad(125),
);

/** Crisp coastal azure haze color calibrated to the Preetham coastal sky. */
export const DEFAULT_HAZE_COLOR = 0xa8cae6;
/** Warm golden-peach forward sun scattering tint. */
export const DEFAULT_SUN_SCATTER_COLOR = 0xf7dfc2;
/** Default height falloff (1/m): Sugarloaf (~396 m) & Corcovado (~701 m) emerge cleanly above low sea mist. */
export const DEFAULT_HEIGHT_FALLOFF = 0.0028;

/**
 * Shared zero-allocation singletons updated in-place by `setupLighting` / `installAerialPerspective`.
 * Materials constructed before `setupLighting` (e.g. inside `openMap` / `cityMaterials`) reference
 * these directly so they automatically stay in sync with zero extra wiring.
 */
export const SHARED_SUN_DIRECTION = DEFAULT_SUN_DIRECTION.clone();
export const SHARED_TIME_UNIFORM: { value: number } = { value: 0 };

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
): void {
  uniforms.uFogNear.value = haze[0];
  uniforms.uFogFar.value = haze[1];
  if (fogColor !== undefined) uniforms.uHazeColor.value.set(fogColor);
  if (sunDirection !== undefined) uniforms.uSunDir.value.copy(sunDirection).normalize();
  if (heightFalloff !== undefined) uniforms.uHeightFalloff.value = heightFalloff;
}

// ---------------------------------------------------------------------------
// Composable `onBeforeCompile` chaining (safe alongside Painter's colorByPart)
// ---------------------------------------------------------------------------

type CompileHook = (shader: THREE.WebGLProgramParametersWithUniforms, renderer: THREE.WebGLRenderer) => void;

type PatchableMaterial = Pick<THREE.Material, 'onBeforeCompile' | 'customProgramCacheKey' | 'needsUpdate'>;

const appliedTags = new WeakMap<PatchableMaterial, Set<string>>();

export function chainOnBeforeCompile<T extends PatchableMaterial>(mat: T, tag: string, hook: CompileHook): T {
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

  // The default key is the hook's own text, which is the same for every chained hook
  const before = `${prevCompile}`;
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|${before.length}|${tag}`;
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
// 1. Altitude- & Sun-Aware Atmospheric Aerial Perspective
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
		#else
			float apNear = fogNear;
			float apFar = fogFar;
			vec3 apSunDir = ${glslVec3(sunDir)};
			vec3 apHazeBase = fogColor;
			vec3 apSunTint = ${glslColorSRGB(sunScatterColor)};
			float apHeightScale = ${heightFalloff.toFixed(6)};
		#endif

		float apDist = length( vAerialOffset );
		// No veil at all before apNear, which is most of the picture
		if ( apDist > apNear ) {
			vec3 apViewDir = vAerialOffset / max( apDist, 1e-4 );

			// Smooth radial distance falloff: crystal-clear foreground/midground, gradual aerial veil far out,
			// reaching seamless horizon blend past apFar so compact maps also hide far edges cleanly.
			float apSpan = max( apFar - apNear, 1.0 );
			float apNorm = clamp( ( apDist - apNear ) / apSpan, 0.0, 1.35 );
			float apDistFactor = 1.0 - exp( -2.6 * apNorm * apNorm );

			// Altitude attenuation: peaks (Sugarloaf 396m, Corcovado 701m) emerge clearer through thinner upper air,
			// while sea-level valley & ocean horizon carry realistic light coastal mist.
			float apFragY = cameraPosition.y + vAerialOffset.y;
			float apAvgY = max( 0.0, 0.5 * ( max( 0.0, cameraPosition.y ) + max( 0.0, apFragY ) ) );
			float apHeightFactor = mix( 0.34, 1.0, exp( -apAvgY * apHeightScale ) );
			float apFactor = clamp( apDistFactor * apHeightFactor, 0.0, 0.99 );

			// Directional atmosphere color:
			// - Away from sun: crisp coastal azure-blue
			// - Near horizon: gentle airy bright-coastal blend matching the Preetham sky horizon
			// - Toward sun: warm golden-peach Mie forward in-scattering
			float apSunCos = max( 0.0, dot( apViewDir, apSunDir ) );
			float apSunCos2 = apSunCos * apSunCos;
			float apSunScatter = apSunCos2 * apSunCos2 * apSunCos2 * 0.50 + apSunCos2 * 0.16;
			float apHorizonMask = 1.0 - smoothstep( 0.0, 0.08, max( 0.0, apViewDir.y ) );
			float apElevMask = clamp( apViewDir.y * 3.0, 0.0, 1.0 );

			vec3 apColor = mix( apHazeBase, apHazeBase * ( 2.0 - apHazeBase ), apHorizonMask * 0.36 );
			apColor = mix( apColor, apHazeBase * vec3( 0.85, 0.94, 1.08 ), apElevMask * 0.45 );
			apColor = mix( apColor, apSunTint, clamp( apSunScatter, 0.0, 0.65 ) );

			gl_FragColor.rgb = mix( gl_FragColor.rgb, apColor, apFactor );
		}
	#endif
#endif
`;

  return { fog_pars_vertex, fog_vertex, fog_pars_fragment, fog_fragment };
}

/**
 * Globally upgrades Three.js's built-in `fog_*` ShaderChunks with altitude- & sun-aware
 * aerial perspective so every material in the scene (buildings, hills, favelas, ocean,
 * trees, roads, car) shares one seamless, zero-extra-pass atmospheric model.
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

  const chunks = buildAerialChunks(dir, scatterCol, heightFalloff);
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
// 2. Zero-Cost Water Material Upgrade (ocean & river: Fresnel, glint, depth tint)
// ---------------------------------------------------------------------------

/**
 * Upgrades a water `MeshStandardMaterial` (both `water` with normalMap and `stream` without)
 * with animated procedural multi-wave micro-normals, Schlick Fresnel coastal sky reflection,
 * view-angle turquoise-to-deep-ocean tint, and crisp sunlit wave sparkle — 0 extra draw calls,
 * 0 extra textures, 0 per-frame allocations.
 */
export function enhanceWaterMaterial<T extends THREE.MeshStandardMaterial>(
  mat: T,
  sunDirection: THREE.Vector3 = SHARED_SUN_DIRECTION,
  timeUniform: { value: number } = SHARED_TIME_UNIFORM,
  options: WaterShaderOptions = {},
): T {
  mat.roughness = Math.min(mat.roughness, 0.11);
  mat.metalness = Math.max(mat.metalness, 0.05);
  mat.envMapIntensity = Math.max(mat.envMapIntensity ?? 1, 1.85);

  const shallowCol = new THREE.Color(options.shallowColor ?? 0x1a7f91);
  const deepCol = new THREE.Color(options.deepColor ?? 0x0d3d66);
  const sparkle = options.sparkleIntensity ?? 1.0;
  const waveAmp = options.waveStrength ?? 1.0;
  const sunUniform = { value: sunDirection };

  return chainOnBeforeCompile<T>(mat, 'water-coastal-v1', (shader) => {
    shader.uniforms.uWaterTime = timeUniform;
    shader.uniforms.uWaterSunDir = sunUniform;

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
varying vec3 vWaterWorldPos;
`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
#include <color_fragment>
{
	// View-angle water body absorption applied before lighting so cast shadows (e.g. bridges) stay intact:
	// translucent coastal turquoise looking down, deep Atlantic sapphire toward the horizon.
	vec3 wbV = normalize( cameraPosition - vWaterWorldPos );
	float wbNdotV = clamp( wbV.y, 0.0, 1.0 );
	vec3 waterBody = mix( ${glslColorLinear(deepCol)}, ${glslColorLinear(shallowCol)}, pow( wbNdotV, 0.65 ) );
	diffuseColor.rgb = mix( diffuseColor.rgb, waterBody, 0.85 );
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
	float wx = ( c1 * 0.042 + c2 * -0.032 ) * wMid + c3 * 0.026 * wNear;
	float wz = ( c1 * 0.022 + c2 * 0.052 ) * wMid + c3 * -0.022 * wNear;
	vec3 wPerturb = ( viewMatrix * vec4( wx * ${waveAmp.toFixed(3)}, 0.0, wz * ${waveAmp.toFixed(3)}, 0.0 ) ).xyz;
	normal = normalize( normal + wPerturb );
}
`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
{
	vec3 wN = normalize( ( vec4( geometryNormal, 0.0 ) * viewMatrix ).xyz );
	vec3 wV = normalize( cameraPosition - vWaterWorldPos );
	float wNdotV = clamp( dot( wN, wV ), 0.0, 1.0 );
	float wOm = 1.0 - wNdotV;
	float wOm2 = wOm * wOm;
	float wFresnel = 0.02 + 0.98 * ( wOm2 * wOm2 * wOm );

	// Grazing Fresnel coastal sky reflection
	vec3 wR = reflect( -wV, wN );
	vec3 wSkyRefl = mix( vec3( 0.42, 0.62, 0.78 ), vec3( 0.10, 0.27, 0.58 ), pow( clamp( wR.y, 0.0, 1.0 ), 0.55 ) );
	outgoingLight = mix( outgoingLight, max( outgoingLight, wSkyRefl * 0.92 ), wFresnel * 0.68 );

	// Crisp sunlit wave sparkle & shimmer path (softened gently inside cast shadows)
	float wSunVis = clamp( ( reflectedLight.directDiffuse.b + reflectedLight.directSpecular.r ) * 5.0, 0.22, 1.0 );
	vec3 wH = normalize( uWaterSunDir + wV );
	float wNdotH = max( 0.0, dot( wN, wH ) );
	float wGlintTight = pow( wNdotH, 240.0 );
	float wGlintBroad = pow( wNdotH, 28.0 );
	outgoingLight += vec3( 1.0, 0.93, 0.78 ) * wSunVis * ( wGlintTight * ${(3.6 * sparkle).toFixed(3)} + wGlintBroad * ${(0.24 * sparkle).toFixed(3)} );
}
#include <opaque_fragment>
`,
      );
  });
}

// ---------------------------------------------------------------------------
// 3. Zero-Cost Terrain & Horizon Hills Upgrade (slope rock, micro-detail, ocean horizon sheen)
// ---------------------------------------------------------------------------

/**
 * Upgrades the terrain/horizon `field` material with lightweight world-space multi-scale
 * organic luminance variation, slope-driven Rio granite cliff contrast (so Sugarloaf,
 * Corcovado, and steep morros look sculpted instead of flat Gouraud triangles), and
 * smooth sunlit ocean sheen on sea-level blue horizon water triangles.
 */
export function enhanceTerrainMaterial<T extends THREE.MeshStandardMaterial | THREE.MeshLambertMaterial>(
  mat: T,
  options: TerrainShaderOptions = {},
): T {
  const cliffCol = new THREE.Color(options.cliffColor ?? 0x7d776d);
  const detail = options.detailStrength ?? 1.0;
  const waterSheen = options.waterSheen !== false;

  return chainOnBeforeCompile<T>(mat, 'terrain-relief-v1', (shader) => {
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
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
float terrainHash( vec2 p ) {
	vec3 q = fract( vec3( p.xyx ) * 0.1031 );
	q += dot( q, q.yzx + 33.33 );
	return fract( ( q.x + q.y ) * q.z );
}
float terrainNoise( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = p - i;
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	float a = terrainHash( i );
	float b = terrainHash( i + vec2( 1.0, 0.0 ) );
	float c = terrainHash( i + vec2( 0.0, 1.0 ) );
	float d = terrainHash( i + vec2( 1.0, 1.0 ) );
	return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}
`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
#include <color_fragment>
float terrainWaterMask = 0.0;
float terrainCliffMask = 0.0;
float terrainStrataCrevice = 0.0;
float terrainSoilGrain = 0.5;
{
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
	float tDist = length( vTerrainWorldPos - cameraPosition );
	float nFineFade = 1.0 / ( 1.0 + tDist * 0.0028 );

	// Multi-scale domain-warped FBM anti-tiling (macro ~55m ridges, mid ~14m patches, close ~3m micro-grain)
	float wWarp = terrainNoise( tp * 0.014 + vec2( 3.1, 7.4 ) );
	float nMacro = terrainNoise( tp * 0.022 + vec2( wWarp * 1.8, -wWarp * 1.4 ) ) * 2.0 - 1.0;
	float nMid = terrainNoise( tp * 0.085 + vec2( nMacro * 0.9, 5.3 ) ) * 2.0 - 1.0;
	float nFine = ( terrainNoise( tp * 0.34 - vec2( 2.1, 8.7 ) ) * 2.0 - 1.0 ) * nFineFade;
	terrainSoilGrain = clamp( 0.5 + nMid * 0.25 + nFine * 0.25, 0.0, 1.0 );

	float tSlope = 1.0 - clamp( tN.y, 0.0, 1.0 );
	terrainCliffMask = smoothstep( 0.14, 0.42, tSlope + nMacro * 0.055 ) * tLandMask;
	float screeApron = smoothstep( 0.09, 0.24, tSlope ) * ( 1.0 - smoothstep( 0.28, 0.48, tSlope ) ) * tLandMask;

	// Layered geological rock strata & mineral cleavage on steep hillsides (Sugarloaf, Corcovado, Fafe ridges)
	float strataWave = sin( vTerrainWorldPos.y * 0.32 + nMacro * 2.8 + nMid * 1.1 );
	float fineStrata = sin( vTerrainWorldPos.y * 1.45 + nMid * 2.4 + nFine * 1.2 ) * nFineFade;
	float strata = 0.84 + 0.12 * strataWave + 0.06 * fineStrata;
	terrainStrataCrevice = clamp( ( 0.5 - 0.5 * strataWave ) * terrainCliffMask * 0.65 + ( 0.5 - 0.5 * fineStrata ) * terrainCliffMask * 0.25, 0.0, 1.0 );
	vec3 granite = ${glslColorLinear(cliffCol)} * mix( vec3( 0.88, 0.87, 0.84 ), vec3( 1.08, 1.03, 0.96 ), 0.5 + 0.5 * nMid ) * strata;
	vec3 scree = mix( diffuseColor.rgb * vec3( 1.06, 0.96, 0.82 ), granite * 0.92, 0.5 );
	diffuseColor.rgb = mix( diffuseColor.rgb, scree, screeApron * 0.42 );
	diffuseColor.rgb = mix( diffuseColor.rgb, granite, terrainCliffMask * 0.74 );

	// Rich organic soil/grass/sand micro-grain on gentle & flat slopes
	vec3 gentleShift = mix( vec3( 0.92, 0.96, 0.89 ), vec3( 1.07, 1.01, 0.90 ), terrainSoilGrain );
	diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * gentleShift, ( 1.0 - terrainCliffMask ) * tLandMask * 0.48 );
	float lumVar = 1.0 + ( nMacro * 0.11 + nMid * 0.06 + nFine * 0.045 ) * ${detail.toFixed(3)} * tLandMask;
	diffuseColor.rgb *= lumVar;

	// Deepen horizon ocean water slightly toward rich Atlantic sapphire
	diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.78, 0.92, 1.06 ), terrainWaterMask * 0.6 );
}
`,
      );

    if (shader.fragmentShader.includes('#include <roughnessmap_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
#include <roughnessmap_fragment>
roughnessFactor = mix( roughnessFactor, clamp( 0.90 + ( 0.5 - terrainSoilGrain ) * 0.08, 0.88, 0.97 ), ( 1.0 - terrainWaterMask ) * ( 1.0 - terrainCliffMask ) * 0.65 );
roughnessFactor = mix( roughnessFactor, 0.82 + terrainStrataCrevice * 0.10, terrainCliffMask * 0.72 );
roughnessFactor = mix( roughnessFactor, 0.18, terrainWaterMask );
`,
      );
    }

    if (shader.fragmentShader.includes('#include <normal_fragment_maps>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
#include <normal_fragment_maps>
{
	float tnDist = length( vTerrainWorldPos - cameraPosition );
	float tnFade = ( 1.0 - smoothstep( 45.0, 260.0, tnDist ) ) * ( 1.0 - terrainWaterMask );
	if ( tnFade > 0.005 ) {
		vec2 tnp = vTerrainWorldPos.xz;
		float eps = 0.25;
		float h0 = terrainNoise( tnp * 0.42 );
		float hx = terrainNoise( ( tnp + vec2( eps, 0.0 ) ) * 0.42 );
		float hz = terrainNoise( ( tnp + vec2( 0.0, eps ) ) * 0.42 );
		float strataStep = cos( vTerrainWorldPos.y * 1.45 ) * terrainCliffMask * 0.18;
		vec3 tMicroN = ( viewMatrix * vec4( ( h0 - hx ) * 0.55, strataStep, ( h0 - hz ) * 0.55, 0.0 ) ).xyz;
		normal = normalize( normal + tMicroN * tnFade );
	}
}
`,
      );
    }

    if (shader.fragmentShader.includes('#include <aomap_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <aomap_fragment>',
        /* glsl */ `
#include <aomap_fragment>
if ( terrainStrataCrevice > 0.01 ) {
	float tCrevAo = 1.0 - terrainStrataCrevice * 0.34;
	reflectedLight.indirectDiffuse *= tCrevAo;
	reflectedLight.indirectSpecular *= mix( 1.0, tCrevAo, 0.6 );
}
`,
      );
    }

    if (waterSheen) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        /* glsl */ `
if ( terrainWaterMask > 0.01 ) {
	vec3 hwV = normalize( cameraPosition - vTerrainWorldPos );
	float hwFresnel = pow4( 1.0 - clamp( hwV.y, 0.0, 1.0 ) );
	vec3 hwSky = vec3( 0.26, 0.48, 0.72 );
	outgoingLight = mix( outgoingLight, max( outgoingLight, hwSky ), hwFresnel * 0.45 * terrainWaterMask );
}
#include <opaque_fragment>
`,
      );
    }
  });
}

// ---------------------------------------------------------------------------
// 4. Zero-Cost Distant Backdrop Upgrade (favelas, hillside houses, skyline towers)
// ---------------------------------------------------------------------------

/**
 * Upgrades the distant 3D `backdrop` material (`MeshLambertMaterial` or `MeshStandardMaterial`
 * with `vertexColors: true`) so rooftops catch warm sunlight, vertical faces separate cleanly
 * with directional contrast, and mid-distance skyline/favela facades gain a subtle distance-faded
 * architectural storey rhythm — 0 extra draw calls, 0 extra textures.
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
    shader.uniforms.uDusk = CLIMATE.uNight;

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
uniform float uDusk;
varying vec3 vBackdropWorldPos;
varying vec3 vBackdropWorldNormal;
`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
#include <color_fragment>
{
	vec3 bN = normalize( vBackdropWorldNormal );
	float bRoof = smoothstep( 0.55, 0.85, bN.y );
	float bWall = 1.0 - bRoof;
	float bSunFace = max( 0.0, dot( bN, uBackdropSunDir ) );

	// Subtle sunlit rooftop warmth + directional contrast between adjacent wall planes
	vec3 roofLift = vec3( 1.07, 1.04, 0.99 );
	vec3 wallTone = mix( vec3( 0.88, 0.92, 1.01 ), vec3( 1.05, 1.02, 0.97 ), bSunFace );
	diffuseColor.rgb *= mix( wallTone, roofLift, bRoof );

	// Distance-faded architectural storey/window micro-rhythm (~3m floors) + grounded base/cornice AO on vertical walls
	float bDist = length( vBackdropWorldPos - cameraPosition );
	float bDetailFade = ( 1.0 - smoothstep( 900.0, 2600.0, bDist ) ) * bWall * ${detail.toFixed(3)};
	if ( bDetailFade > 0.005 ) {
		float bFloorBand = sin( vBackdropWorldPos.y * 2.05 );
		float bBayBand = sin( ( vBackdropWorldPos.x * bN.z - vBackdropWorldPos.z * bN.x ) * 1.45 );
		float bWindow = smoothstep( 0.15, 0.65, bFloorBand ) * smoothstep( -0.1, 0.55, bBayBand );
		float bLedgeAo = smoothstep( 0.72, 0.98, -bFloorBand ) * 0.09;
		diffuseColor.rgb *= 1.0 - ( bWindow * 0.17 + bLedgeAo ) * bDetailFade;
	}
	// Subtle grounded base contact darkening where low skyline/hillside buildings meet street level
	float bStreetAo = ( 1.0 - smoothstep( 0.0, 2.2, max( vBackdropWorldPos.y, 0.0 ) ) ) * bWall * 0.22;
	diffuseColor.rgb *= 1.0 - bStreetAo;
}
`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `
#include <emissivemap_fragment>
if ( uDusk > 0.02 ) {
	// The far shore after dark: a light here and there, melting into a glimmer
	vec3 nN = normalize( vBackdropWorldNormal );
	vec2 nAt = vec2( ( vBackdropWorldPos.x * nN.z - vBackdropWorldPos.z * nN.x ) / 3.4, vBackdropWorldPos.y / 3.0 );
	vec2 nCell = floor( nAt );
	vec3 nQ = fract( vec3( nCell.xyx ) * 0.1031 + dot( nN.xz, vec2( 0.31, 0.17 ) ) );
	nQ += dot( nQ, nQ.yzx + 33.33 );
	vec2 nLuck = fract( ( nQ.xx + nQ.yz ) * nQ.zy );
	vec2 nIn = abs( fract( nAt ) - 0.5 );
	float nPane = step( nIn.x, 0.26 ) * step( nIn.y, 0.27 ) * step( 0.62, nLuck.x );
	float nBlur = smoothstep( 0.25, 0.9, max( fwidth( nAt.x ), fwidth( nAt.y ) ) );
	float nGleam = mix( nPane, 0.11, nBlur ) * ( 1.0 - smoothstep( 0.5, 0.8, abs( nN.y ) ) );
	totalEmissiveRadiance += mix( vec3( 1.0, 0.6, 0.27 ), vec3( 0.85, 0.85, 0.75 ), step( 0.7, nLuck.y ) ) * nGleam * uDusk * ( 0.5 + 1.3 * nLuck.y );
}
`,
      );
  });
}

// ---------------------------------------------------------------------------
// 5. Zero-Cost Car Paint & Glass Clearcoat Polish
// ---------------------------------------------------------------------------

/**
 * Enhances automotive paint (`MeshPhysicalMaterial` or `MeshStandardMaterial`) with refined
 * metallic clearcoat response, subtle two-tone metallic flop, and crisp grazing Fresnel sky
 * sheen — 0 extra draw calls, 0 extra render passes, 0 extra varyings.
 */
export function enhanceCarPaint<T extends THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial>(
  mat: T,
  options: CarPaintOptions = {},
): T {
  mat.metalness = options.metalness ?? 0.46;
  mat.roughness = options.roughness ?? 0.26;
  mat.envMapIntensity = options.envMapIntensity ?? 1.45;
  if ('clearcoat' in mat) {
    mat.clearcoat = 1.0;
    mat.clearcoatRoughness = options.clearcoatRoughness ?? 0.035;
    mat.ior = 1.55;
    mat.reflectivity = 0.92;
  }

  const flop = options.flopStrength ?? 1.0;

  return chainOnBeforeCompile<T>(mat, 'car-paint-clearcoat-v1', (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      /* glsl */ `
{
	float cpNdotV = saturate( dot( geometryNormal, geometryViewDir ) );
	float cpFresnel = pow4( 1.0 - cpNdotV );
	// Automotive metallic flop: deeper saturated tone on curving flanks, luminous clearcoat sky sheen at grazing angles
	vec3 cpFlop = mix( vec3( 0.84, 0.90, 1.05 ), vec3( 1.04, 1.05, 1.06 ), cpNdotV );
	outgoingLight = mix( outgoingLight, outgoingLight * cpFlop, ${(0.85 * flop).toFixed(3)} );
	outgoingLight += vec3( 0.05, 0.07, 0.1 ) * cpFresnel * ${flop.toFixed(3)};
}
#include <opaque_fragment>
`,
    );
  });
}

/** Leaves glow yellow-green when the sun is behind them */
export function translucent<T extends THREE.MeshStandardMaterial>(mat: T): T {
  return chainOnBeforeCompile<T>(mat, 'translucent', (shader) => {
    shader.uniforms.uLeafSun = { value: SHARED_SUN_DIRECTION };
    shader.fragmentShader = `uniform vec3 uLeafSun;\n${shader.fragmentShader}`.replace('#include <lights_fragment_end>', /* glsl */ `
#include <lights_fragment_end>
{
	vec3 sunward = normalize( ( viewMatrix * vec4( uLeafSun, 0.0 ) ).xyz );
	float through = pow4( saturate( dot( - geometryViewDir, sunward ) ) ) * 0.8 + 0.12 * saturate( - dot( geometryNormal, sunward ) );
	reflectedLight.directDiffuse += diffuseColor.rgb * vec3( 1.5, 1.7, 0.5 ) * through;
}`);
  });
}
