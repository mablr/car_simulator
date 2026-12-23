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
	vec3 printed = AgXToneMapping( color );
	printed = pow( max( printed, 0.0 ), vec3( 1.38 ) ) * 1.24;
	float grey = dot( printed, vec3( 0.2126, 0.7152, 0.0722 ) );
	printed = mix( vec3( grey ), printed, 1.3 );
	// Light a little warm
	printed *= mix( vec3( 1.0, 1.0, 1.0 ), vec3( 1.02, 1.0, 0.97 ), smoothstep( 0.02, 0.5, grey ) );
	return clamp( printed, 0.0, 1.0 );
}`);
  renderer.toneMapping = THREE.CustomToneMapping;
  renderer.toneMappingExposure = exposure;
}
