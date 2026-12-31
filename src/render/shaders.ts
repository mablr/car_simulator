import * as THREE from 'three';
import { CLIMATE } from './climate';
import { NOISE_PARS, SURFACE, useNoise } from './noise';

export { SHARED_FOG_UNIFORMS } from './aerial';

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
  /** Strength of the metallic two-tone flop (default 1.0) */
  flopStrength?: number;
}

/** Default coastal late-morning sun direction: polar 50°, azimuth 125° (40° elevation from SW). */
export const DEFAULT_SUN_DIRECTION = new THREE.Vector3().setFromSphericalCoords(
  1,
  THREE.MathUtils.degToRad(50),
  THREE.MathUtils.degToRad(125),
);

/**
 * Shared zero-allocation singletons updated in-place by `setupLighting`.
 * Materials constructed before `setupLighting` (e.g. inside `openMap` / `cityMaterials`) reference
 * these directly so they automatically stay in sync with zero extra wiring.
 */
export const SHARED_SUN_DIRECTION = DEFAULT_SUN_DIRECTION.clone();
export const SHARED_TIME_UNIFORM: { value: number } = { value: 0 };

// ---------------------------------------------------------------------------
// Composable `onBeforeCompile` chaining (safe alongside Painter's colorByPart)
// ---------------------------------------------------------------------------

type CompileHook = (shader: THREE.WebGLProgramParametersWithUniforms, renderer: THREE.WebGLRenderer) => void;

type PatchableMaterial = Pick<THREE.Material, 'onBeforeCompile' | 'customProgramCacheKey' | 'needsUpdate'>;

const appliedTags = new WeakMap<PatchableMaterial, Set<string>>();

/** Whether a patch with a tag that begins like this is in it */
export const isPatched = (mat: PatchableMaterial, tag: string) => [...(appliedTags.get(mat) ?? [])].some((t) => t.startsWith(tag));

/** A copy of its own with all the patches of the first, which know that they are in it already */
export function copyMaterial<T extends THREE.Material>(from: T): T {
  const copy = from.clone() as T;
  copy.onBeforeCompile = from.onBeforeCompile;
  copy.customProgramCacheKey = from.customProgramCacheKey;
  appliedTags.set(copy, new Set(appliedTags.get(from)));
  return copy;
}

/** @param baked whatever the hook writes into the shader as plain numbers: two materials that differ in it need two programs */
export function chainOnBeforeCompile<T extends PatchableMaterial>(mat: T, tag: string, hook: CompileHook, baked = ''): T {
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
  mat.customProgramCacheKey = () => `${prevKey()}|${before.length}|${tag}${baked && `(${baked})`}`;
  mat.needsUpdate = true;
  return mat;
}

function glslColorLinear(c: THREE.Color): string {
  return `vec3(${c.r.toFixed(5)}, ${c.g.toFixed(5)}, ${c.b.toFixed(5)})`;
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
  const baked = [shallowCol.getHex(), deepCol.getHex(), sparkle, waveAmp].join();

  return chainOnBeforeCompile<T>(mat, 'water-coastal-v1', (shader) => {
    shader.uniforms.uWaterTime = timeUniform;
    shader.uniforms.uWaterSunDir = sunUniform;
    shader.uniforms.uWaterSun = CLIMATE.uSunLight;
    shader.uniforms.uWaterHorizon = CLIMATE.uSkyHorizon;
    shader.uniforms.uWaterZenith = CLIMATE.uSkyZenith;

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
uniform vec3 uWaterSunDir, uWaterSun, uWaterHorizon, uWaterZenith;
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
	vec3 wSkyRefl = mix( uWaterHorizon * 0.48, uWaterZenith * 0.7, pow( clamp( wR.y, 0.0, 1.0 ), 0.55 ) );
	outgoingLight = mix( outgoingLight, max( outgoingLight, wSkyRefl * 0.92 ), wFresnel * 0.68 );

	// Crisp sunlit wave sparkle & shimmer path (softened gently inside cast shadows)
	float wSunVis = clamp( ( reflectedLight.directDiffuse.b + reflectedLight.directSpecular.r ) * 5.0, 0.22, 1.0 );
	vec3 wH = normalize( uWaterSunDir + wV );
	float wNdotH = max( 0.0, dot( wN, wH ) );
	float wGlintTight = pow( wNdotH, 240.0 );
	float wGlintBroad = pow( wNdotH, 28.0 );
	outgoingLight += uWaterSun * wSunVis * ( wGlintTight * ${(3.6 * sparkle).toFixed(3)} + wGlintBroad * ${(0.24 * sparkle).toFixed(3)} );
}
#include <opaque_fragment>
`,
      );
  }, baked);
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
  const baked = [cliffCol.getHex(), detail, waterSheen].join();

  return chainOnBeforeCompile<T>(mat, 'terrain-relief-v1', (shader) => {
    useNoise(shader);
    shader.uniforms.uTerrainSky = CLIMATE.uSkyHorizon;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec3 uTerrainSky;\n${NOISE_PARS}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
#include <color_fragment>
${SURFACE}
float terrainWaterMask = 0.0;
float terrainCliffMask = 0.0;
float terrainStrataCrevice = 0.0;
float terrainSoilGrain = 0.5;
{
	${
    waterSheen
      ? /* glsl */ `
	// Sea-level blue-tinted horizon triangles represent Atlantic Ocean / Guanabara Bay / Lagoa
	float tBlueDominance = diffuseColor.b - max( diffuseColor.r, diffuseColor.g * 0.85 );
	terrainWaterMask = smoothstep( 1.6, 0.35, surfAt.y ) * smoothstep( 0.01, 0.055, tBlueDominance );
	`
      : ''
  }
	float tLandMask = 1.0 - terrainWaterMask;
	float nFineFade = 1.0 / ( 1.0 + surfAway * 0.0028 );

	// Patches of 80 m, 25 m and 2 m. The first two come from a look of their own: hills are seen from afar.
	vec4 tFar = texture2D( uNoise, surfAt.xz * 0.0014 + 0.17 );
	float nMacro = tFar.r * 2.0 - 1.0;
	float nMid = surfWide.r * 1.4 - 0.7;
	float nFine = ( surfWide.g * 2.0 - 1.0 ) * nFineFade;
	terrainSoilGrain = clamp( 0.5 + nMid * 0.25 + nFine * 0.25, 0.0, 1.0 );

	float tSlope = 1.0 - clamp( surfN.y, 0.0, 1.0 );
	terrainCliffMask = smoothstep( 0.14, 0.42, tSlope + nMacro * 0.055 ) * tLandMask;
	float screeApron = smoothstep( 0.09, 0.24, tSlope ) * ( 1.0 - smoothstep( 0.28, 0.48, tSlope ) ) * tLandMask;

	// Layered geological rock strata & mineral cleavage on steep hillsides (Sugarloaf, Corcovado, Fafe ridges)
	float strataWave = sin( surfAt.y * 0.32 + nMacro * 2.8 + nMid * 1.1 );
	float fineStrata = sin( surfAt.y * 1.45 + nMid * 2.4 + nFine * 1.2 ) * nFineFade;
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
	float tnFade = ( 1.0 - smoothstep( 45.0, 260.0, surfAway ) ) * ( 1.0 - terrainWaterMask );
	if ( tnFade > 0.005 ) {
		vec2 tilt = ( transpose( SURF_TURN_WIDE ) * noiseSlope( surfWide ) ) * 0.10;
		float strataStep = cos( surfAt.y * 1.45 ) * terrainCliffMask * 0.18;
		vec3 tMicroN = ( viewMatrix * vec4( - surfT * tilt.x - surfB * tilt.y + vec3( 0.0, strataStep, 0.0 ), 0.0 ) ).xyz;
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
	float hwFresnel = pow4( 1.0 - clamp( ( cameraPosition.y - surfAt.y ) / max( surfAway, 1e-3 ), 0.0, 1.0 ) );
	vec3 hwSky = uTerrainSky * 0.42;
	outgoingLight = mix( outgoingLight, max( outgoingLight, hwSky ), hwFresnel * 0.45 * terrainWaterMask );
}
#include <opaque_fragment>
`,
      );
    }
  }, baked);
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
  const detail = { value: options.facadeDetail ?? 1.0 };

  return chainOnBeforeCompile<T>(mat, 'backdrop-skyline-v1', (shader) => {
    shader.uniforms.uBackdropDetail = detail;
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
uniform float uDusk, uBackdropDetail;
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
	float bDetailFade = ( 1.0 - smoothstep( 900.0, 2600.0, bDist ) ) * bWall * uBackdropDetail;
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
	// Too small to tell apart, all of them are as bright as the mean of them: chance for each dot would be static
	nLuck.y = mix( nLuck.y, 0.5, nBlur );
	float nGleam = mix( nPane, 0.03, nBlur ) * ( 1.0 - smoothstep( 0.5, 0.8, abs( nN.y ) ) );
	totalEmissiveRadiance += mix( vec3( 1.0, 0.6, 0.27 ), vec3( 0.85, 0.85, 0.75 ), mix( step( 0.7, nLuck.y ), 0.3, nBlur ) ) * nGleam * uDusk * ( 0.5 + 1.3 * nLuck.y );
}
`,
      );
  });
}

// ---------------------------------------------------------------------------
// 5. Zero-Cost Car Paint & Glass Clearcoat Polish
// ---------------------------------------------------------------------------

/**
 * Car paint: a clear coat over a base full of metal flakes. The flakes lie flat, so the colour is bright when looked at
 * straight and deeper on flanks that curve away. What the coat mirrors, and more so at a glance, three.js works out.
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
    // Not `reflectivity` as well: that is another name for the same thing, and would undo this
    mat.ior = 1.5;
  }
  mat.userData.bodywork = true;
  const flop = { value: 0.85 * (options.flopStrength ?? 1.0) };

  return chainOnBeforeCompile<T>(mat, 'car-paint-clearcoat-v2', (shader) => {
    shader.uniforms.uPaintFlop = flop;
    shader.fragmentShader = `uniform float uPaintFlop;\n${shader.fragmentShader}`.replace(
      '#include <lights_physical_fragment>',
      /* glsl */ `
{
	float cpNdotV = saturate( dot( normal, normalize( vViewPosition ) ) );
	vec3 cpFlop = mix( vec3( 0.84, 0.90, 1.05 ), vec3( 1.04, 1.05, 1.06 ), cpNdotV );
	diffuseColor.rgb *= mix( vec3( 1.0 ), cpFlop, uPaintFlop );
}
#include <lights_physical_fragment>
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
