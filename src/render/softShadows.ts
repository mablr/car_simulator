import * as THREE from 'three';

/** Number of IGN-rotated Vogel-disk shadow taps used on Desktop. */
export const SOFT_SHADOW_DESKTOP_TAPS = 9;
/** Number of IGN-rotated disk shadow taps used on Handheld/Mobile for 60 FPS fillrate. */
export const SOFT_SHADOW_HANDHELD_TAPS = 4;

type SoftShadowMode = 'desktop' | 'handheld';

const ORIGINAL_SHADOWMAP_PARS_FRAGMENT = THREE.ShaderChunk.shadowmap_pars_fragment;

const MARKER_PREFIX = 'SOFT_SHADOWS_VOGEL_IGN';
const DESKTOP_MARKER = `${MARKER_PREFIX}_DESKTOP_9`;
const HANDHELD_MARKER = `${MARKER_PREFIX}_HANDHELD_4`;

const PCF_BLOCK_START = '#if defined( SHADOWMAP_TYPE_PCF )\n\t\tfloat getShadow(';
const PCF_BLOCK_END = '\n\t#elif defined( SHADOWMAP_TYPE_VSM )';

let installedMode: SoftShadowMode | null = null;

function buildPcfGetShadow(handheld: boolean): string {
  if (handheld) {
    return /* glsl */ `#if defined( SHADOWMAP_TYPE_PCF )
		// ${HANDHELD_MARKER}
		float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
			float shadow = 1.0;
			shadowCoord.xyz /= shadowCoord.w;
			#ifdef USE_REVERSED_DEPTH_BUFFER
				shadowCoord.z -= shadowBias;
			#else
				shadowCoord.z += shadowBias;
			#endif
			bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
			bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
			if ( frustumTest ) {
				vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
				vec2 radius = shadowRadius * texelSize;
				float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
				float c = cos( phi );
				float s = sin( phi );
				mat2 rot = mat2( c, - s, s, c );
				// 4-tap zero-centroid IGN-rotated RGSS disk (fewer fetches & lower variance than stock 5-tap)
				shadow = (
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( 0.250000, 0.750000 ) ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( -0.750000, 0.250000 ) ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( -0.250000, -0.750000 ) ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( 0.750000, -0.250000 ) ) * radius, shadowCoord.z ) )
				) * 0.25;
			}
			return mix( 1.0, shadow, shadowIntensity );
		}`;
  }

  return /* glsl */ `#if defined( SHADOWMAP_TYPE_PCF )
		// ${DESKTOP_MARKER}
		float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
			float shadow = 1.0;
			shadowCoord.xyz /= shadowCoord.w;
			#ifdef USE_REVERSED_DEPTH_BUFFER
				shadowCoord.z -= shadowBias;
			#else
				shadowCoord.z += shadowBias;
			#endif
			bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
			bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
			if ( frustumTest ) {
				vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
				vec2 radius = shadowRadius * texelSize;
				float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
				float c = cos( phi );
				float s = sin( phi );
				mat2 rot = mat2( c, - s, s, c );
				// Subtle contact hardening: probe sunward-shifted depth so close contact points
				// (e.g. tires on road, wall bases) tighten penumbra cleanly while taller occluders stay soft.
				const float contactDepth = 0.0032;
				#ifdef USE_REVERSED_DEPTH_BUFFER
					float probeZ = min( shadowCoord.z + contactDepth, 1.0 );
				#else
					float probeZ = max( shadowCoord.z - contactDepth, 0.0 );
				#endif
				vec2 probeR = radius * 0.65;
				float farVis = (
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( 0.408248, 0.000000 ) ) * probeR, probeZ ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( -0.521399, 0.477644 ) ) * probeR, probeZ ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( 0.079808, -0.909376 ) ) * probeR, probeZ ) )
				) * 0.33333333;
				float penumbraScale = mix( 0.50, 1.0, smoothstep( 0.0, 0.72, 1.0 - farVis ) );
				vec2 softRadius = radius * penumbraScale;
				// 9-tap Gaussian-weighted IGN-rotated Vogel disk (weights sum to 1.000000)
				shadow =
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( 0.235702, 0.000000 ) ) * softRadius, shadowCoord.z ) ) * 0.160360 +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( -0.301030, 0.275768 ) ) * softRadius, shadowCoord.z ) ) * 0.145100 +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( 0.046077, -0.525028 ) ) * softRadius, shadowCoord.z ) ) * 0.131292 +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( 0.379428, 0.494897 ) ) * softRadius, shadowCoord.z ) ) * 0.118798 +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( -0.696298, -0.123165 ) ) * softRadius, shadowCoord.z ) ) * 0.107493 +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( 0.659594, -0.419580 ) ) * softRadius, shadowCoord.z ) ) * 0.097263 +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( -0.220621, 0.820700 ) ) * softRadius, shadowCoord.z ) ) * 0.088008 +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( -0.420749, -0.810126 ) ) * softRadius, shadowCoord.z ) ) * 0.079632 +
					texture( shadowMap, vec3( shadowCoord.xy + ( rot * vec2( 0.912856, 0.333374 ) ) * softRadius, shadowCoord.z ) ) * 0.072054;
			}
			return mix( 1.0, shadow, shadowIntensity );
		}`;
}

/**
 * Patches Three.js's `shadowmap_pars_fragment` so `getShadow(...)` renders smooth,
 * banding-free IGN-rotated soft shadows (9-tap contact-hardening Vogel disk on desktop,
 * 4-tap zero-centroid rotated disk on handheld/mobile).
 *
 * Idempotent: calling multiple times with the same mode is a no-op; calling with a
 * different mode cleanly rebuilds from Three.js's pristine original chunk.
 */
export function installSoftShadows(handheld = false): void {
  const mode: SoftShadowMode = handheld ? 'handheld' : 'desktop';
  const expectedMarker = handheld ? HANDHELD_MARKER : DESKTOP_MARKER;
  if (installedMode === mode && THREE.ShaderChunk.shadowmap_pars_fragment.includes(expectedMarker)) {
    return;
  }

  const start = ORIGINAL_SHADOWMAP_PARS_FRAGMENT.indexOf(PCF_BLOCK_START);
  if (start === -1) {
    throw new Error('three.js changed shadowmap_pars_fragment PCF getShadow header');
  }
  const end = ORIGINAL_SHADOWMAP_PARS_FRAGMENT.indexOf(PCF_BLOCK_END, start);
  if (end === -1) {
    throw new Error('three.js changed shadowmap_pars_fragment PCF getShadow terminator');
  }

  THREE.ShaderChunk.shadowmap_pars_fragment =
    ORIGINAL_SHADOWMAP_PARS_FRAGMENT.slice(0, start) +
    buildPcfGetShadow(handheld) +
    ORIGINAL_SHADOWMAP_PARS_FRAGMENT.slice(end);
  installedMode = mode;
}

/** Restore Three.js's stock `shadowmap_pars_fragment` (useful for clean test isolation). */
export function resetSoftShadows(): void {
  THREE.ShaderChunk.shadowmap_pars_fragment = ORIGINAL_SHADOWMAP_PARS_FRAGMENT;
  installedMode = null;
}
