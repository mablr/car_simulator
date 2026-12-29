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
 * Clouds, drawn once at the start as a field that repeats without a seam.
 * Red: where cumulus stand (also sampled for ground cloud shadows).
 * Green: crisp multi-scale Worley cauliflower billows.
 * Blue: high-altitude wind-streaked cirrus filaments.
 * Alpha: secondary feathered cross-cirrus veil for dual-layer atmospheric skies.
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
	// Gently domain-warped cumulus coverage so cloud banks flow organically without grid bias
	vec2 warp = vec2( fbm( vAt, 3.0, 41.0 ), fbm( vAt, 3.0, 47.0 ) ) - 0.5;
	vec2 p = vAt + warp * 0.045;
	float large = fbm( p, 5.0, 1.0 );
	float billow = cells( p * 12.0, 12.0, 2.0 ) * 0.56 + cells( p * 26.0, 26.0, 5.0 ) * 0.30 + cells( p * 54.0, 54.0, 7.0 ) * 0.14;
	float stand = smoothstep( 0.15, 0.85, large * 0.84 + ( billow - 0.5 ) * 0.34 + 0.05 );
	// Crisp cauliflower puff relief for 3D sunlit rims & eroded cloud edges
	float fine = cells( vAt * 22.0, 22.0, 11.0 ) * 0.48 + cells( vAt * 48.0, 48.0, 12.0 ) * 0.32 + noise( vAt * 112.0, 112.0, 13.0 ) * 0.20;
	// High-altitude mare's-tail cirrus streaks: strongly sheared along wind with silky curl warp
	vec2 bent = vAt + 0.065 * vec2( fbm( vAt, 3.0, 21.0 ) - 0.5, fbm( vAt, 3.0, 22.0 ) - 0.5 );
	float streak = fbm( vec2( bent.x * 1.0, bent.y * 5.0 ), 4.0, 31.0 );
	float patchMask = smoothstep( 0.28, 0.78, fbm( bent, 3.0, 33.0 ) );
	float wisp = clamp( streak * streak * patchMask * 2.5, 0.0, 1.0 );
	// Secondary fine feathered cross-cirrus streaks (stored in alpha)
	vec2 bent2 = vAt + 0.05 * vec2( fbm( vAt, 4.0, 53.0 ) - 0.5, fbm( vAt, 4.0, 59.0 ) - 0.5 );
	float fineStreak = fbm( vec2( bent2.x * 2.0 + bent2.y * 1.0, bent2.y * 6.0 - bent2.x * 1.0 ), 4.0, 61.0 );
	float wisp2 = clamp( smoothstep( 0.34, 0.82, fineStreak ) * smoothstep( 0.30, 0.80, fbm( bent2, 4.0, 67.0 ) ) * 1.35, 0.0, 1.0 );
	gl_FragColor = vec4( stand, fine, wisp, wisp2 );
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
    super(new THREE.SphereGeometry(1, 32, 20), new THREE.ShaderMaterial({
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
	float moon = 0.0;
	if ( uNight > 0.02 && d.y > 0.0 ) {
		float airFade = smoothstep( 0.02, 0.30, d.y );
		float n2 = uNight * uNight;
		// Primary bright stars with natural color temperature variation (warm amber to blue-white)
		vec3 p1 = d * 190.0;
		float luck1 = starHash( floor( p1 ) );
		if ( luck1 > 0.9905 ) {
			vec3 off = fract( p1 ) - 0.5;
			float mag = ( luck1 - 0.9905 ) * 165.0;
			float twinkle = 0.74 + 0.26 * sin( uClock * ( 1.8 + fract( luck1 * 713.0 ) * 4.5 ) + luck1 * 4000.0 );
			float tint = fract( luck1 * 431.7 );
			vec3 starCol = mix( vec3( 1.08, 0.92, 0.76 ), vec3( 0.78, 0.90, 1.15 ), tint );
			c += starCol * ( 1.0 - smoothstep( 0.0, 0.28, length( off ) ) ) * mag * twinkle * n2 * airFade;
		}
		// Secondary crisp dimmer star layer for deep celestial sky
		vec3 p2 = d * 340.0 + 13.7;
		float luck2 = starHash( floor( p2 ) );
		if ( luck2 > 0.9935 ) {
			vec3 off2 = fract( p2 ) - 0.5;
			c += vec3( 0.82, 0.88, 1.02 ) * ( 1.0 - smoothstep( 0.0, 0.26, length( off2 ) ) ) * ( luck2 - 0.9935 ) * 90.0 * n2 * airFade;
		}
		// Subtle Milky Way / high-altitude night airglow band on clear nights
		float band = abs( dot( d, normalize( vec3( 0.34, 0.62, -0.71 ) ) ) );
		float milky = exp( - band * band * 18.0 ) * airFade * ( 1.0 - smoothstep( 0.55, 0.95, uCloudCover ) );
		c += vec3( 0.012, 0.016, 0.028 ) * milky * n2;
		// Atmospheric moon with lunar maria and soft cool Mie moonlight halo
		moon = dot( d, uSkyMoon );
		vec3 spot = d - uSkyMoon;
		float seas = 0.76 + 0.24 * sin( spot.x * 260.0 + 1.0 ) * sin( spot.y * 310.0 );
		float moonDisc = smoothstep( 0.99972, 0.99978, moon );
		float moonHalo = skyHg( moon, 0.92 ) * 0.11 + skyHg( moon, 0.68 ) * 0.024;
		c += uNight * ( vec3( 2.2, 2.26, 2.38 ) * seas * moonDisc + vec3( 0.42, 0.54, 0.78 ) * moonHalo );
	}
	float toSun = dot( d, uSkySun );
	float sunAbove = smoothstep( -0.008, 0.012, d.y );
	// Main viewport: crisp luminous HDR solar disc with limb darkening & incandescent core
	// PMREM / reflection pass (showSunDisc == 0): smooth alias-free HDR corona lift for gleaming car & water glints
	float discRim = smoothstep( 0.99983, 0.99991, toSun );
	float discCore = smoothstep( 0.99990, 0.99997, toSun );
	float innerGlow = pow( max( toSun, 0.0 ), 1800.0 );
	vec3 sunRimCol = uSkyGlow * vec3( 1.12, 0.90, 0.70 );
	vec3 sunCoreCol = mix( uSkyGlow, vec3( max( uSkyGlow.r, max( uSkyGlow.g, uSkyGlow.b ) ) ), 0.55 );
	vec3 solarDisc = ( sunRimCol * discRim * 6.5 + sunCoreCol * discCore * 11.5 + uSkyGlow * innerGlow * 3.6 ) * sunAbove;
	vec3 envCorona = uSkyGlow * ( smoothstep( 0.9955, 0.9995, toSun ) * 2.2 ) * sunAbove * smoothstep( -0.03, 0.02, uSkySun.y );
	c += mix( envCorona, solarDisc, showSunDisc );

	vec4 k = skyClouds( d );
	if ( uNight > 0.02 && d.y > 0.0 ) {
		// Subtle cool silver moonlight along thin cloud rims near the moon
		float moonRim = pow( max( moon, 0.0 ), 16.0 ) * ( 1.0 - k.a * 0.55 ) * smoothstep( 0.02, 0.40, k.a );
		k.rgb += uNight * vec3( 0.16, 0.20, 0.30 ) * moonRim;
	}
	c = mix( c, k.rgb, k.a );
	// Interleaved gradient noise dither prevents banding rings in deep twilight cobalt gradients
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

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
