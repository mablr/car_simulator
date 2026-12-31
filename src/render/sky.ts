import * as THREE from 'three';
import { HASH_GLSL } from '../random';
import { CLIMATE, SKY_PARS, SKY_UNIFORMS } from './climate';
import { Pass } from './pass';

/** Side of the picture of the Milky Way, dots; and of the squares, each with room for one bright star */
const NIGHT = 1024, STARS = 110;

/** From a way up to a place on a square, and back: an octahedron folded open. No turning functions, and nowhere a seam. */
const UNFOLD = /* glsl */ `
vec2 unfold( vec3 d ) { vec2 p = d.xz / ( abs( d.x ) + abs( d.z ) + d.y ); return vec2( p.x + p.y, p.x - p.y ); }
vec3 folded( vec2 at ) { vec2 p = vec2( at.x + at.y, at.x - at.y ) * 0.5; return normalize( vec3( p.x, 1.0 - abs( p.x ) - abs( p.y ), p.y ) ); }
`;

/** The Milky Way: a bright belt with a hub, torn by lanes of dust, and all the stars too faint to be told apart. Written as roots. */
const MILKY = /* glsl */ `
varying vec2 vAt;
${HASH_GLSL}
${UNFOLD}
float soft( vec3 p ) {
	ivec3 i = ivec3( floor( p ) );
	vec3 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	vec4 a = vec4( luck( i ), luck( i + ivec3( 1, 0, 0 ) ), luck( i + ivec3( 0, 1, 0 ) ), luck( i + ivec3( 1, 1, 0 ) ) );
	i.z ++;
	vec4 b = vec4( luck( i ), luck( i + ivec3( 1, 0, 0 ) ), luck( i + ivec3( 0, 1, 0 ) ), luck( i + ivec3( 1, 1, 0 ) ) );
	a = mix( a, b, f.z );
	vec2 c = mix( a.xz, a.yw, f.x );
	return mix( c.x, c.y, f.y );
}
float fbm( vec3 p ) { float v = 0.0, a = 0.5; for ( int o = 0; o < 6; o ++ ) { v += a * soft( p ); p = p * 2.03 + 17.1; a *= 0.5; } return v; }
void main() {
	vec3 d = folded( vAt * 2.0 - 1.0 );
	// Its pole, and the hub, low in the south
	vec3 pole = normalize( vec3( 0.52, 0.36, -0.77 ) ), hub = normalize( cross( pole, normalize( vec3( 0.6, -0.75, -0.2 ) ) ) );
	float off = dot( d, pole ), near = dot( d, hub );
	float bend = ( fbm( d * 3.0 ) - 0.5 ) * 0.16, wide = mix( 0.11, 0.23, smoothstep( 0.2, 1.0, near ) );
	float belt = exp( - pow( ( off + bend * 0.5 ) / wide, 2.0 ) ) * ( 0.45 + 0.75 * smoothstep( -0.6, 1.0, near ) );
	belt *= 0.45 + 1.1 * fbm( d * 7.0 + 3.0 );
	float lanes = smoothstep( 0.43, 0.62, fbm( d * vec3( 5.0 ) + 9.0 ) + 0.1 * fbm( d * 23.0 ) ) * exp( - pow( ( off + bend ) / ( wide * 0.55 ), 2.0 ) );
	belt *= 1.0 - 0.82 * lanes;
	vec3 light = belt * mix( vec3( 0.62, 0.76, 1.0 ), vec3( 1.0, 0.8, 0.6 ), smoothstep( 0.3, 1.0, near ) * exp( - off * off * 40.0 ) );
	// A pink cloud of glowing gas here and there
	light += vec3( 0.5, 0.14, 0.2 ) * belt * smoothstep( 0.66, 0.8, fbm( d * 11.0 + 31.0 ) );
	// One dot in thirty is a star, and more where the belt is
	ivec2 dot1 = ivec2( gl_FragCoord.xy );
	float is = luck( ivec3( dot1, 5 ) ), much = luck( ivec3( dot1, 6 ) );
	if ( is < 0.02 + 0.07 * belt ) light += mix( vec3( 1.0, 0.86, 0.7 ), vec3( 0.75, 0.86, 1.0 ), luck( ivec3( dot1, 7 ) ) ) * 0.3 * pow( much, 5.0 );
	gl_FragColor = vec4( sqrt( clamp( light * 0.6, 0.0, 1.0 ) ), 1.0 );
}`;

/** The dome over everything. It is always furthest away, whatever its size. */
export class SkyDome extends THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
  private milky?: THREE.WebGLRenderTarget;

  constructor(scale: number) {
    const u = CLIMATE;
    super(new THREE.SphereGeometry(1, 32, 20), new THREE.ShaderMaterial({
      name: 'SkyDome',
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { ...SKY_UNIFORMS, uSkyMoon: u.uSkyMoon, uSunDisc: u.uSunDisc, uNight: u.uNight, uClock: u.uClock, uMilky: { value: null }, showSunDisc: { value: 1 } },
      vertexShader: /* glsl */ `
varying vec3 vWay;
void main() {
	vWay = position;
	gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
	gl_Position.z = gl_Position.w;
}`,
      fragmentShader: /* glsl */ `
varying vec3 vWay;
uniform vec3 uSkyMoon, uSunDisc;
uniform float uNight, uClock, showSunDisc;
uniform sampler2D uMilky;
${SKY_PARS}
${HASH_GLSL}
${UNFOLD}
/** Stars, by day unseen: many faint ones and few bright, ten times as many for each two and a half times less light */
vec3 stars( vec3 d, float wide ) {
	vec3 c = textureLod( uMilky, unfold( d ) * 0.5 + 0.5, 0.0 ).rgb;
	c *= c * 0.11;
	vec2 at = ( unfold( d ) * 0.5 + 0.5 ) * ${STARS.toFixed(1)};
	ivec2 cell = ivec2( floor( at ) );
	float is = luck( ivec3( cell, 1 ) );
	if ( is < 0.62 ) {
		// Never nearer to the edge of its square than its own light reaches
		vec2 spot = ( vec2( cell ) + 0.22 + 0.56 * vec2( luck( ivec3( cell, 2 ) ), luck( ivec3( cell, 3 ) ) ) ) / ${STARS.toFixed(1)};
		vec3 off = d - folded( spot * 2.0 - 1.0 );
		float bright = min( pow( is / 0.62 + 2e-4, -0.85 ), 90.0 );
		// As small as a dot of the picture allows, with the same light on however many dots it falls; bright ones dazzle a little
		float size = max( wide * 0.6, 0.0005 ) * ( 1.0 + 0.1 * sqrt( bright ) );
		float shine = exp( - dot( off, off ) / ( size * size ) ) * min( 0.0011 / wide, 1.6 ) * ( 1.0 - smoothstep( 0.0022, 0.0036, length( off ) ) );
		// Blue giants, white, yellow and orange stars
		float warm = luck( ivec3( cell, 4 ) );
		vec3 tint = warm < 0.55 ? mix( vec3( 0.66, 0.8, 1.25 ), vec3( 1.0 ), warm / 0.55 ) : mix( vec3( 1.0 ), vec3( 1.3, 0.82, 0.5 ), ( warm - 0.55 ) / 0.45 );
		// Low ones look through more unquiet air
		float quiver = min( 0.12 / ( d.y + 0.12 ), 0.75 );
		c += tint * shine * bright * bright / ( bright + 2.5 ) * 0.02 * ( 1.0 + quiver * sin( uClock * ( 5.0 + 9.0 * warm ) + is * 900.0 ) * sin( uClock * 3.1 + warm * 700.0 ) );
	}
	return c;
}
/** The moon, some days before it is full, with its seas. Dust on it throws light straight back: it is no darker towards the edge. */
vec4 moon( vec3 d ) {
	const float R = 0.0165;
	vec3 right = normalize( vec3( uSkyMoon.z, 0.0, - uSkyMoon.x ) ), above = cross( uSkyMoon, right );
	vec2 p = vec2( dot( d, right ), dot( d, above ) ) / R;
	float rr = dot( p, p );
	if ( rr > 1.3 || dot( d, uSkyMoon ) < 0.0 ) return vec4( 0.0 );
	vec3 n = vec3( p, sqrt( max( 1.0 - rr, 0.0 ) ) );
	const vec3 sun = vec3( 0.72, 0.3, 0.6262 );
	float mu0 = max( dot( n, sun ), 0.0 );
	float lit = 1.6 * mu0 / ( mu0 + n.z + 1e-3 );
	vec3 q = n * 2.3 + 4.0;
	float seas = 0.0, a = 0.6;
	for ( int o = 0; o < 4; o ++ ) {
		ivec3 i = ivec3( floor( q ) );
		vec3 f = fract( q );
		f = f * f * ( 3.0 - 2.0 * f );
		seas += a * mix( mix( mix( luck( i ), luck( i + ivec3( 1, 0, 0 ) ), f.x ), mix( luck( i + ivec3( 0, 1, 0 ) ), luck( i + ivec3( 1, 1, 0 ) ), f.x ), f.y ),
			mix( mix( luck( i + ivec3( 0, 0, 1 ) ), luck( i + ivec3( 1, 0, 1 ) ), f.x ), mix( luck( i + ivec3( 0, 1, 1 ) ), luck( i + 1 ), f.x ), f.y ), f.z );
		q *= 2.1;
		a *= 0.48;
	}
	float white = mix( 1.0, 0.42, smoothstep( 0.5, 0.68, seas ) );
	float edge = 1.0 - smoothstep( 1.0 - fwidth( sqrt( rr ) ) * 1.5, 1.0, sqrt( rr ) );
	// The dark side is not black: the earth shines on it
	return vec4( ( vec3( 1.0, 0.96, 0.88 ) * lit * 2.6 + vec3( 0.006, 0.008, 0.012 ) ) * white, edge );
}
void main() {
	vec3 d = normalize( vWay );
	float wide = length( fwidth( d ) );
	vec3 c = skyBare( d );
	vec4 k = skyClouds( d );
	c = mix( c, k.rgb, k.a );
	// What shines behind the clouds, where they let anything through
	if ( k.a < 0.995 && d.y > -0.01 ) {
		vec3 beyond = vec3( 0.0 );
		if ( uNight > 0.35 && d.y > 0.0 ) {
			float air = exp( - 0.11 / ( d.y + 0.02 ) );
			vec4 m = moon( d );
			beyond = stars( d, wide ) * ( 1.0 - m.a ) * smoothstep( 0.35, 1.0, uNight ) * showSunDisc + m.rgb * m.a * smoothstep( 0.35, 0.8, uNight );
			float near = dot( d, uSkyMoon );
			beyond += smoothstep( 0.5, 1.0, uNight ) * vec3( 0.52, 0.62, 0.8 ) * ( 0.16 * skyHg( near, 0.96 ) + 0.035 * skyHg( near, 0.8 ) );
			beyond *= air;
		}
		float toSun = dot( d, uSkySun ), above = smoothstep( -0.006, 0.003, d.y );
		if ( toSun > 0.99 ) {
			// Darker and redder towards the edge, where one looks less deep into it. Mirrors get the same light, smeared out.
			float r = sqrt( max( 1.0 - toSun, 0.0 ) * 2.0 ) / 0.0085;
			float in1 = 1.0 - smoothstep( 1.0 - wide / 0.0085, 1.0 + 0.5 * wide / 0.0085, r );
			vec3 disc = uSunDisc * in1 * pow( vec3( sqrt( max( 1.0 - r * r, 0.0 ) ) * 0.98 + 0.02 ), vec3( 0.35, 0.5, 0.65 ) );
			beyond += mix( uSunDisc * 0.05 * smoothstep( 0.9945, 0.9995, toSun ), disc, showSunDisc ) * above;
		}
		// The air before a far cloud makes it pale, but lets no star through
		c += beyond * ( 1.0 - min( k.a * exp( 0.045 / max( d.y, 0.02 ) ), 1.0 ) );
	}
	c = skyVeiled( c, d );
	// Fine grain against steps in the long shades of dusk
	float ign = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
	c += ( ign - 0.5 ) * 0.0055 * ( 0.15 + c );
	gl_FragColor = vec4( max( c, 0.0 ), 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    }));
    this.scale.setScalar(scale);
    this.frustumCulled = false;
  }

  /** The graphics card has lost the stars: draws them anew when they are next wanted */
  forget() {
    this.milky?.dispose();
    this.milky = undefined;
  }

  /** Draws the stars once, when it first gets dark */
  prepare(renderer: THREE.WebGLRenderer) {
    if (this.milky || CLIMATE.uNight.value <= 0.3) return;
    this.milky = new THREE.WebGLRenderTarget(NIGHT, NIGHT, { depthBuffer: false, minFilter: THREE.LinearFilter, generateMipmaps: false });
    const pass = new Pass(new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      vertexShader: 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }', fragmentShader: MILKY,
    }));
    pass.run(renderer, this.milky);
    pass.dispose();
    this.material.uniforms.uMilky.value = this.milky.texture;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    this.milky?.dispose();
  }
}
