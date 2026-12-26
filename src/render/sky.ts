import * as THREE from 'three';
import { CLIMATE, SKY_PARS } from './climate';

/** Side of the drawn field of clouds, px */
const CLOUDS = 1024;

const FULLSCREEN = 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }';

/** Draws once into a texture */
export function paintOnce(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, material: THREE.ShaderMaterial) {
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  quad.frustumCulled = false;
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(quad, new THREE.Camera());
  renderer.setRenderTarget(before);
  quad.geometry.dispose();
}

/**
 * Clouds, drawn once at the start as a field that repeats without a seam. Red is where they stand, green
 * their fine billows, blue the wisps high up. The sky looks this up instead of working clouds out for each
 * pixel of each frame, the ground takes the clouds' shadows from it, and puddles their shapes.
 */
export function drawClouds(renderer: THREE.WebGLRenderer) {
  const target = new THREE.WebGLRenderTarget(CLOUDS, CLOUDS, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
  target.texture.anisotropy = 4;
  const material = new THREE.ShaderMaterial({
    depthTest: false,
    vertexShader: FULLSCREEN,
    fragmentShader: /* glsl */ `
varying vec2 vAt;
float hash( vec2 p, float s ) { vec3 q = fract( vec3( p.xyx ) * 0.1031 + s * 0.137 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
float noise( vec2 p, float n, float s ) {
	vec2 i = floor( p ), f = fract( p );
	f = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
	vec2 j = mod( i + 1.0, n ); i = mod( i, n );
	return mix( mix( hash( i, s ), hash( vec2( j.x, i.y ), s ), f.x ), mix( hash( vec2( i.x, j.y ), s ), hash( j, s ), f.x ), f.y );
}
float cells( vec2 p, float n, float s ) {
	vec2 i = floor( p ), f = fract( p );
	float d = 2.0;
	for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) {
		vec2 o = vec2( x, y ), c = mod( i + o, n );
		vec2 r = o + vec2( hash( c, s ), hash( c, s + 3.0 ) ) - f;
		d = min( d, dot( r, r ) );
	}
	return 1.0 - sqrt( d );
}
float fbm( vec2 p, float n, float s ) {
	float v = 0.0, a = 0.5;
	for ( int o = 0; o < 6; o ++ ) { v += a * noise( p * n, n, s + float( o ) ); n *= 2.0; a *= 0.5; }
	return v;
}
void main() {
	float large = fbm( vAt, 5.0, 1.0 );
	float billow = cells( vAt * 14.0, 14.0, 2.0 ) * 0.6 + cells( vAt * 30.0, 30.0, 5.0 ) * 0.28 + cells( vAt * 62.0, 62.0, 7.0 ) * 0.12;
	float stand = smoothstep( 0.16, 0.84, large * 0.86 + ( billow - 0.5 ) * 0.3 + 0.05 );
	float fine = cells( vAt * 24.0, 24.0, 11.0 ) * 0.5 + cells( vAt * 52.0, 52.0, 12.0 ) * 0.3 + noise( vAt * 128.0, 128.0, 13.0 ) * 0.2;
	vec2 bent = vAt + 0.05 * vec2( fbm( vAt, 3.0, 21.0 ), fbm( vAt, 3.0, 22.0 ) );
	float wisp = fbm( vec2( bent.x * 1.0, bent.y * 4.0 ), 4.0, 31.0 ) * fbm( bent, 3.0, 33.0 ) * 2.2;
	gl_FragColor = vec4( stand, fine, wisp, 1.0 );
}`,
  });
  paintOnce(renderer, target, material);
  material.dispose();
  return target;
}

/** The dome over everything. It is always furthest away, whatever its size. */
export class SkyDome extends THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
  constructor(scale: number) {
    const u = CLIMATE;
    super(new THREE.SphereGeometry(1, 24, 16), new THREE.ShaderMaterial({
      name: 'SkyDome',
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uSkyZenith: u.uSkyZenith, uSkyHorizon: u.uSkyHorizon, uSkyAway: u.uSkyAway, uSkyGlow: u.uSkyGlow, uSkySun: u.uSkySun, uSkyMoon: u.uSkyMoon,
        uCloudLit: u.uCloudLit, uCloudShade: u.uCloudShade, uCloudAt: u.uCloudAt, uCloudCover: u.uCloudCover, uCloudMap: u.uCloudMap, uFlash: u.uFlash,
        uNight: u.uNight, uClock: u.uClock, showSunDisc: { value: 1 },
      },
      vertexShader: /* glsl */ `
varying vec3 vWay;
void main() {
	vWay = position;
	gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
	gl_Position.z = gl_Position.w;
}`,
      fragmentShader: /* glsl */ `
varying vec3 vWay;
uniform vec3 uSkyMoon;
uniform float uNight, uClock, showSunDisc;
${SKY_PARS}
float starHash( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
void main() {
	vec3 d = normalize( vWay );
	vec3 c = skyBare( d );
	if ( uNight > 0.02 && d.y > 0.0 ) {
		vec3 p = d * 190.0, cell = floor( p );
		float luck = starHash( cell );
		if ( luck > 0.991 ) {
			vec3 off = fract( p ) - 0.5;
			float twinkle = 0.7 + 0.3 * sin( uClock * ( 2.0 + luck * 900.0 - 890.0 ) + luck * 4000.0 );
			c += vec3( 0.85, 0.92, 1.1 ) * smoothstep( 0.3, 0.0, length( off ) ) * ( luck - 0.991 ) * 150.0 * twinkle * uNight * uNight * smoothstep( 0.02, 0.3, d.y );
		}
		float moon = dot( d, uSkyMoon );
		vec3 spot = d - uSkyMoon;
		float seas = 0.78 + 0.22 * sin( spot.x * 260.0 + 1.0 ) * sin( spot.y * 310.0 ) ;
		c += uNight * ( vec3( 1.9, 1.95, 2.05 ) * seas * smoothstep( 0.99972, 0.99978, moon ) + vec3( 0.05, 0.065, 0.1 ) * pow( max( moon, 0.0 ), 260.0 ) );
	}
	float toSun = dot( d, uSkySun );
	c += showSunDisc * uSkyGlow * 9.0 * smoothstep( 0.99985, 0.99993, toSun ) * smoothstep( -0.01, 0.01, d.y );
	vec4 k = skyClouds( d );
	c = mix( c, k.rgb, k.a );
	// Even steps between dark blues would show as rings
	c += ( fract( sin( dot( gl_FragCoord.xy, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ) - 0.5 ) * 0.006 * ( 0.15 + c );
	gl_FragColor = vec4( max( c, 0.0 ), 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    }));
    this.scale.setScalar(scale);
    this.frustumCulled = false;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
