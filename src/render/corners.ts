import * as THREE from 'three';
import type { Daylight } from './climate';
import { PLAN, SUN_LOOK, WIDE } from './softShadows';
import { EVEN, overwrite, type Pass, type Sight, SIGHT, smallTarget } from './pass';

/** Shade in corners is looked for this far around, m */
const CORNER = 1.15;
/** and what stands around at large, more coarsely: walls, trees, the car seen from the road */
const WALLS = 14;
/** Longest shadow that is looked for in the picture itself, m */
const TOUCH = 0.7;

/**
 * How much of the sky each spot can see, and small shadows, on a picture of half the width.
 *
 * Red: share of the light from all around that arrives. Green: share of the sun that small things take away which the
 * shadow maps are too coarse for. Alpha: distance, so that it can be laid over the large picture without running over edges.
 * Costs 1/4 of the dots, each 5 looks for the surface, 20 for the sky and up to 8 for the sun; then 9 to even it out.
 */
export class Corners {
  readonly soft = smallTarget();
  private readonly raw = smallTarget();
  private readonly look: Pass;
  private readonly even: Pass;

  constructor(sight: Sight, private readonly sun: THREE.DirectionalLight) {
    this.look = overwrite('Corners', {
      ...sight, uShade: { value: null }, uSunPlan: { value: PLAN }, uToShade: { value: new THREE.Matrix4() }, uUnlook: { value: new THREE.Matrix4() }, uSun: { value: new THREE.Vector3() },
      uTouch: { value: 0 }, uCarAt: { value: new THREE.Vector3() },
    }, /* glsl */ `
varying vec2 vAt;
uniform highp sampler2DShadow uShade;
uniform mat4 uToShade, uUnlook;
uniform vec3 uSun, uCarAt;
uniform float uTouch;
uniform vec4 uSunPlan[ 17 ];
${SIGHT}
${SUN_LOOK}
/** 1 close by, 0 at the end of the reach, and 0 for a look that came back to the very same dot */
float counts( float far1, float reach ) { return far1 > 1e-3 ? clamp( 1.6 - 1.6 * far1 / reach, 0.0, 1.0 ) : 0.0; }
void main() {
	ivec2 size = textureSize( uDepth, 0 ), at = ivec2( floor( vAt * vec2( size ) + 0.01 ) );
	vec3 p = spotOf( at, size );
	float deep = - p.z;
	gl_FragColor = vec4( 1.0, 0.0, 0.0, min( deep, 2000.0 ) );
	float fade = 1.0 - smoothstep( 60.0, 120.0, deep );
	if ( fade <= 0.0 ) return;
	vec2 dots = vec2( size );
	vec3 n = facingOf( at, size, p );
	float near = min( ${CORNER.toFixed(2)}, deep * 0.45 ), wide = min( ${WALLS.toFixed(1)}, deep * 0.8 );
	// Dots of the picture for a metre here
	vec2 metre = 0.5 * dots / ( deep * uWide );
	vec3 v = normalize( - p );
	// Jimenez et al., "Practical real-time strategies for accurate indirect occlusion", 2016: how much of the sky above a
	// spot is free, from the highest things to both sides in a few directions
	ivec2 turn4 = ivec2( gl_FragCoord.xy ) & 1;
	float turn = fract( ( float( turn4.x ^ turn4.y ) * 2.0 + float( turn4.y ) ) * 0.25 + uTurn * 0.618034 ), shift = fract( turn * 1.7 + uTurn * 0.754878 );
	float free = 0.0;
	for ( int s = 0; s < 2; s ++ ) {
		float phi = ( float( s ) + turn ) * 1.5707963;
		vec2 way = vec2( cos( phi ), sin( phi ) );
		vec3 along = vec3( way, 0.0 ), ortho = along - dot( along, v ) * v, axis = normalize( cross( along, v ) );
		vec3 inPlane = n - axis * dot( n, axis );
		float len = max( length( inPlane ), 1e-4 );
		float cosN = clamp( dot( inPlane, v ) / len, -1.0, 1.0 );
		float lean = sign( dot( ortho, inPlane ) ) * acos( cosN );
		// Nothing is darker than the surface's own horizon
		float low0 = cos( lean + 1.5707963 ), low1 = cos( lean - 1.5707963 ), top0 = low0, top1 = low1;
		for ( int i = 0; i < 5; i ++ ) {
			// Three looks close by, two far out, where only large things count and only in part
			bool out1 = i > 2;
			float reach = out1 ? wide : near;
			float q = out1 ? ( float( i ) - 2.6 + 0.6 * shift ) / 2.0 : ( float( i ) + 0.35 + 0.65 * shift ) / 3.0;
			vec2 off = way * metre * reach * q * q;
			// At least one dot away, or a flat road shades itself
			off += sign( way ) * abs( way ) * 1.2;
			vec3 e = spotOf( at + ivec2( round( off ) ), size ) - p, f = spotOf( at - ivec2( round( off ) ), size ) - p;
			float le = max( length( e ), 1e-4 ), lf = max( length( f ), 1e-4 ), much = out1 ? 0.8 : 1.0;
			top0 = max( top0, mix( low0, dot( e, v ) / le, much * counts( le, reach ) ) );
			top1 = max( top1, mix( low1, dot( f, v ) / lf, much * counts( lf, reach ) ) );
		}
		float h0 = - acos( clamp( top1, -1.0, 1.0 ) ), h1 = acos( clamp( top0, -1.0, 1.0 ) ), sinN = sin( lean );
		free += len * 0.25 * ( ( cosN + 2.0 * h0 * sinN - cos( 2.0 * h0 - lean ) ) + ( cosN + 2.0 * h1 * sinN - cos( 2.0 * h1 - lean ) ) );
	}
	gl_FragColor.r = mix( 1.0, clamp( free * 0.5, 0.05, 1.0 ), fade );
	// Close to the car a fine shadow map has all of this already
	float face = dot( n, uSun );
	float touch = uTouch * smoothstep( 9.0, 15.0, length( p - uCarAt ) ) * ( 1.0 - smoothstep( 30.0, 60.0, deep ) ) * smoothstep( 0.02, 0.15, face );
	if ( touch <= 0.0 ) return;
	vec3 inShade = ( uToShade * ( uUnlook * vec4( p + n * 0.05, 1.0 ) ) ).xyz;
	if ( sunLook( uShade, inShade, ${WIDE} ) < 0.5 ) return;
	float far1 = min( ${TOUCH.toFixed(1)}, deep * 0.06 ), step1 = far1 / 8.0;
	vec3 o = p + n * ( 0.004 + deep * 0.0012 );
	for ( int i = 0; i < 8; i ++ ) {
		vec3 q = o + uSun * step1 * ( float( i ) + 0.3 + 0.7 * shift );
		vec2 to = ( ( q.xy / - q.z - uLean ) / uWide * 0.5 + 0.5 ) * dots;
		if ( min( to.x, to.y ) < 0.0 || any( greaterThanEqual( to, dots ) ) ) break;
		float behind = - q.z - away( texelFetch( uDepth, ivec2( to ), 0 ).r );
		if ( behind > deep * 0.001 && behind < 0.05 + step1 * 2.0 ) {
			gl_FragColor.g = touch * ( 1.0 - 0.6 * float( i ) / 8.0 );
			break;
		}
	}
}`);
    this.even = overwrite('CornersEven', { uRaw: { value: this.raw.texture } }, EVEN.replaceAll('SLACK', '0.06'));
  }

  setSize(w: number, h: number) {
    this.raw.setSize(w, h);
    this.soft.setSize(w, h);
  }

  run(renderer: THREE.WebGLRenderer, camera: THREE.Camera, light: Daylight, carAt: THREE.Vector3) {
    const u = this.look.material.uniforms, { shadow } = this.sun;
    u.uShade.value = shadow.map?.depthTexture ?? null;
    u.uToShade.value.copy(shadow.matrix);
    u.uUnlook.value.copy(camera.matrixWorld);
    u.uSun.value.copy(light.toLight).transformDirection(camera.matrixWorldInverse);
    u.uCarAt.value.copy(carAt).applyMatrix4(camera.matrixWorldInverse);
    u.uTouch.value = shadow.map ? THREE.MathUtils.smoothstep(light.power, 1, 4) : 0;
    this.look.run(renderer, this.raw);
    this.even.run(renderer, this.soft);
  }

  warm(renderer: THREE.WebGLRenderer) {
    this.look.warm(renderer, this.raw);
    this.even.warm(renderer, this.soft);
  }

  dispose() {
    for (const t of [this.raw, this.soft]) t.dispose();
    for (const p of [this.look, this.even]) p.dispose();
  }
}
