import * as THREE from 'three';

/**
 * How light is written down on a sheet that is developed later. As it is up to white; above, only the logarithm grows.
 * So a sun beside a dark branch does not swallow the smoothed edge between them, small sparks do not flicker, and
 * nothing of the brightness is lost.
 */
export const SHEET = /* glsl */ `
#ifndef SHEET_LIGHT
#define SHEET_LIGHT
vec3 toSheet( vec3 light ) {
	light = max( light, vec3( 0.0 ) );
	float most = max( max( light.r, light.g ), light.b );
	return most > 1.0 ? light * ( ( 1.0 + log( min( most, 6e4 ) ) ) / most ) : light;
}
vec3 fromSheet( vec3 dots ) {
	float most = max( max( dots.r, dots.g ), dots.b );
	return most > 1.0 ? dots * ( exp( min( most, 12.0 ) - 1.0 ) / most ) : dots;
}
#endif
`;
const STOCK_CHUNK = THREE.ShaderChunk.tonemapping_pars_fragment;
const { log, max, min } = Math;
/** The same worked out here, for the brightest of three colours */
export const toSheet = (light: number) => (light > 1 ? 1 + log(min(light, 6e4)) : max(light, 0));

/** Tells three.js to finish colours on this target with its tone mapping, as it does for the screen: here that is `toSheet` */
export function asSheet<T extends THREE.WebGLRenderTarget>(target: T): T {
  target.texture.colorSpace = THREE.LinearSRGBColorSpace;
  (target as T & { isXRRenderTarget?: boolean }).isXRRenderTarget = true;
  return target;
}

/**
 * How light becomes picture, close to what a camera does: AgX keeps bright colours from turning
 * into neon and rolls off the sky gently. On top, a touch of contrast and colour as in a print.
 * @param sheet every material only writes down its light, and the lens grades the finished picture, once for each dot.
 * With an exposure below zero it is written down as it is, for a picture that is going to be blurred.
 */
export function installGrade(renderer: THREE.WebGLRenderer, exposure: number, sheet = false) {
  const stock = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
  if (!STOCK_CHUNK.includes(stock)) throw new Error('three.js changed its tone mapping');
  THREE.ShaderChunk.tonemapping_pars_fragment = STOCK_CHUNK.replace(stock, /* glsl */ `
${SHEET}
vec3 graded( vec3 color ) {
	vec3 printed = max( AgXToneMapping( color ), vec3( 0.0 ) );
	// Filmic S-curve: clean deep blacks (never crushed), crisp midtones, creamy highlight roll-off
	vec3 base = max( pow( printed + vec3( 0.002 ), vec3( 1.32 ) ) * 1.22 - vec3( 0.0015 ), vec3( 0.0 ) );
	vec3 over = max( base - vec3( 0.72 ), vec3( 0.0 ) );
	printed = min( base, vec3( 0.72 ) ) + over / ( 1.0 + over * 1.55 );
	// Balanced vibrance: enriches muted tones without pushing saturated reds/blues to neon
	float grey = dot( printed, vec3( 0.2126, 0.7152, 0.0722 ) );
	float maxC = max( printed.r, max( printed.g, printed.b ) );
	float minC = min( printed.r, min( printed.g, printed.b ) );
	float sat = ( maxC - minC ) / max( maxC, 1e-4 );
	float vib = mix( 1.28, 1.12, sat ) * mix( 0.92, 1.0, smoothstep( 0.96, 0.68, grey ) );
	printed = mix( vec3( grey ), printed, vib );
	// Cinema split-toning: subtle cool slate depth in shadows, warm golden kiss in sunlit highlights
	float shadowW = smoothstep( 0.005, 0.06, grey ) * ( 1.0 - smoothstep( 0.08, 0.34, grey ) );
	float highW = smoothstep( 0.26, 0.72, grey ) * ( 1.0 - 0.55 * smoothstep( 0.85, 1.0, grey ) );
	vec3 tint = mix( vec3( 1.0 ), vec3( 0.955, 0.99, 1.055 ), shadowW );
	tint *= mix( vec3( 1.0 ), vec3( 1.045, 1.005, 0.945 ), highW );
	printed *= tint;
	return clamp( printed, 0.0, 1.0 );
}
vec3 CustomToneMapping( vec3 color ) { return ${sheet ? 'toneMappingExposure < 0.0 ? min( max( color, vec3( 0.0 ) ) * - toneMappingExposure, vec3( 6e4 ) ) : toSheet( color * toneMappingExposure )' : 'graded( color )'}; }`);
  renderer.toneMapping = THREE.CustomToneMapping;
  renderer.toneMappingExposure = exposure;
}
