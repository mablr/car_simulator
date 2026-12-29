import * as THREE from 'three';

/**
 * How light becomes picture, close to what a camera does: AgX keeps bright colours from turning
 * into neon and rolls off the sky gently. On top, a touch of contrast and colour as in a print.
 */
export function installGrade(renderer: THREE.WebGLRenderer, exposure: number) {
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  const stock = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
  if (!chunk.includes(stock) && !chunk.includes('printed')) throw new Error('three.js changed its tone mapping');
  THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(stock, /* glsl */ `
vec3 CustomToneMapping( vec3 color ) {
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
}`);
  renderer.toneMapping = THREE.CustomToneMapping;
  renderer.toneMappingExposure = exposure;
}
