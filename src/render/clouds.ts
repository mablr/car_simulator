import * as THREE from 'three';
import { HASH_GLSL } from '../random';
import { CLIMATE, CLOUD_EDGE, CLOUD_HIGH, CLOUD_TILE } from './climate';
import { before, finished, forget, Pass } from './pass';

const FULL = 'varying vec2 vAt; void main() { vAt = uv; gl_Position = vec4( position.xy * 2.0, 0.0, 1.0 ); }';
/** Side of the field on which clouds stand, dots; and of the block of noise they are carved with */
const FIELD = 1024, BLOCK = 64;
/** Fields of ice cloud between straight up and half way down. Times CLOUD_TILE / CLOUD_HIGH it is 2.5: see uCloudAt. */
const ICE = 0.140625;
const ICE_PACE = ICE * CLOUD_TILE / CLOUD_HIGH;

const once = (fragmentShader: string, uniforms = {}) => new Pass(new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, blending: THREE.NoBlending, uniforms, vertexShader: FULL, fragmentShader }));

/** Noise that repeats after `n` cells, in two and three dimensions */
const NOISE = /* glsl */ `
${HASH_GLSL}
float soft( ivec3 i, vec3 f, ivec3 n, int s ) {
	f = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
	ivec3 a = ( i % n + n ) % n, b = ( a + 1 ) % n;
	a.z += s * 512; b.z += s * 512;
	return mix( mix( mix( luck( a ), luck( ivec3( b.x, a.yz ) ), f.x ), mix( luck( ivec3( a.x, b.y, a.z ) ), luck( ivec3( b.xy, a.z ) ), f.x ), f.y ),
		mix( mix( luck( ivec3( a.xy, b.z ) ), luck( ivec3( b.x, a.y, b.z ) ), f.x ), mix( luck( ivec3( a.x, b.yz ) ), luck( b ), f.x ), f.y ), f.z );
}
/** The bottom layer of the same, which is all that a flat field asks for: half the work, to the last digit */
float softFlat( ivec2 i, vec2 f, ivec2 n, int s ) {
	f = f * f * f * ( f * ( f * 6.0 - 15.0 ) + 10.0 );
	ivec2 a = ( i % n + n ) % n, b = ( a + 1 ) % n;
	s *= 512;
	return mix( mix( luck( ivec3( a, s ) ), luck( ivec3( b.x, a.y, s ) ), f.x ), mix( luck( ivec3( a.x, b.y, s ) ), luck( ivec3( b, s ) ), f.x ), f.y );
}
/** 1 in the middle of a cell, 0 far from all */
float cells( vec3 p, ivec3 n, int s ) {
	ivec3 i = ivec3( floor( p ) );
	vec3 f = fract( p );
	float d = 2.0;
	for ( int z = ( n.z > 1 ? - 1 : 0 ); z <= ( n.z > 1 ? 1 : 0 ); z ++ ) for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		ivec3 o = ivec3( x, y, z ), c = ( ( i + o ) % n + n ) % n + ivec3( 0, 0, s * 512 );
		vec3 r = vec3( o ) + vec3( luck( c ), luck( c + ivec3( 4096, 0, 0 ) ), n.z > 1 ? luck( c + ivec3( 0, 4096, 0 ) ) : 0.0 ) - f;
		d = min( d, dot( r, r ) );
	}
	return 1.0 - sqrt( min( d, 1.0 ) );
}
float fbm( vec2 p, ivec2 n, int s, int octaves ) {
	float v = 0.0, a = 0.5;
	for ( int o = 0; o < octaves; o ++ ) { vec2 q = p * vec2( n ); v += a * softFlat( ivec2( floor( q ) ), fract( q ), n, s + o ); n *= 2; a *= 0.5; }
	return v / ( 1.0 - exp2( - float( octaves ) ) );
}
`;

/**
 * Where clouds may stand, seen from above. Red: low clouds, where it exceeds one minus their share of the sky. Green:
 * the same without small things, and with its towers: how tall they grow, and how solid. Shadows read both, see cloudOver().
 * Blue and alpha: two kinds of ice cloud, far above.
 */
const FIELD_GLSL = /* glsl */ `
varying vec2 vAt;
${NOISE}
/** Heaps of every size, few large and many small ones. x: 1 in the middle of the greatest, y: the same with steeper sides */
vec2 heaps( vec2 p, int n, int s ) {
	p *= float( n );
	ivec2 i = ivec2( floor( p ) );
	vec2 f = fract( p ), most = vec2( 0.0 );
	for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		ivec2 o = ivec2( x, y );
		ivec3 c = ivec3( ( i + o + n ) % n, s * 512 );
		float size = luck( c + ivec3( 0, 4096, 0 ) );
		size = 0.3 + 0.7 * size * size;
		float near = max( 1.0 - length( vec2( o ) + vec2( luck( c ), luck( c + ivec3( 4096, 0, 0 ) ) ) - f ) / size, 0.0 );
		most = max( most, vec2( near, near * ( 2.0 - near ) ) * size );
	}
	return most;
}
void main() {
	vec2 warp = vec2( fbm( vAt, ivec2( 6 ), 41, 4 ), fbm( vAt, ivec2( 6 ), 47, 4 ) ) - 0.5;
	vec2 p = vAt + warp * 0.045;
	// Whole regions with more and with less, and streets along the wind, some three kilometres apart
	float region = fbm( p, ivec2( 3 ), 1, 3 ), street = fbm( vec2( p.x, 2.0 * p.y - p.x ), ivec2( 2, 5 ), 3, 2 );
	vec2 large = heaps( p, 12, 2 ), some = heaps( p + 0.41, 23, 5 ), small = heaps( p + warp * 0.02, 57, 8 );
	float humps = fbm( p, ivec2( 40 ), 7, 5 );
	float broad = 0.27 + ( region - 0.5 ) * 0.5 + ( street - 0.5 ) * 0.85 + large.y * 0.42 + some.y * 0.2;
	float stand = broad + some.x * 0.2 + small.x * 0.2 + ( humps - 0.5 ) * 0.62;
	float tall = broad + ( some.y - 0.3 ) * 0.2 + ( small.y - 0.25 ) * 0.13 + ( humps - 0.5 ) * 0.12;
	// Mares' tails: threads drawn out along the wind, with curls
	vec2 bent = vAt + 0.07 * ( vec2( fbm( vAt, ivec2( 3 ), 21, 4 ), fbm( vAt, ivec2( 3 ), 22, 4 ) ) - 0.5 );
	float threads = fbm( bent, ivec2( 5, 40 ), 31, 6 );
	float tails = smoothstep( 0.42, 0.85, threads ) * smoothstep( 0.42, 0.72, fbm( bent, ivec2( 4 ), 33, 4 ) );
	// Mackerel sky: rows of small flakes
	vec2 row = vAt + 0.03 * ( vec2( fbm( vAt, ivec2( 5 ), 53, 3 ), fbm( vAt, ivec2( 5 ), 59, 3 ) ) - 0.5 );
	float flakes = smoothstep( 0.35, 0.95, cells( vec3( row * vec2( 118.0, 176.0 ), 0.0 ), ivec3( 118, 176, 1 ), 61 ) ) * smoothstep( 0.52, 0.8, fbm( row, ivec2( 5 ), 67, 4 ) ) * ( 0.4 + 0.6 * smoothstep( 0.35, 0.65, fbm( row, ivec2( 60, 90 ), 71, 3 ) ) );
	gl_FragColor = clamp( vec4( stand, tall, tails, flakes ), 0.0, 1.0 );
}`;

/** Red: billows, coarse. Green: finer ones. Blue: the finest. All repeat after the block. */
const BLOCK_GLSL = /* glsl */ `
varying vec2 vAt;
uniform float uLayer;
${NOISE}
float puffs( vec3 p, int n, int s ) { return cells( p * float( n ), ivec3( n ), s ) * 0.62 + cells( p * float( n * 2 ), ivec3( n * 2 ), s + 1 ) * 0.26 + cells( p * float( n * 4 ), ivec3( n * 4 ), s + 2 ) * 0.12; }
void main() {
	vec3 p = vec3( vAt, uLayer );
	vec3 q = p * 4.0, r = p * 8.0;
	float smoke = soft( ivec3( floor( q ) ), fract( q ), ivec3( 4 ), 3 ) * 0.65 + soft( ivec3( floor( r ) ), fract( r ), ivec3( 8 ), 4 ) * 0.35;
	float big = puffs( p, 4, 10 );
	// Such sums crowd around their middle: spread out to use every step
	gl_FragColor = clamp( ( vec4( big * 0.75 + smoke * 0.45 - 0.05, puffs( p, 7, 20 ), puffs( p, 13, 30 ), 1.0 ) - vec4( 0.3, 0.25, 0.25, 0.0 ) ) / vec4( 0.44, 0.46, 0.46, 1.0 ), 0.0, 1.0 );
}`;

/**
 * The clouds as a real mass, looked through from the ground: along each line of sight, how much light comes straight from
 * the sun, how much after many turns inside (after M. Wrenninge et al., "Oz: the great and volumetric", 2013), how much
 * from the sky, and what they hide. The colours come later, so that the hour may change without all this.
 */
const MARCH_GLSL = /* glsl */ `
uniform sampler2D uField;
uniform sampler3D uBlock;
/** Where the eye is on the field, share of the clouds, dots of a side */
uniform vec4 uFrom;
/** Side, foot of the clouds, how high they reach over it, how thick they are to light per m */
uniform vec4 uKind;
uniform vec3 uSun;
uniform float uTime, uClosed;
/** Of low clouds over a spot: how much of one there is, and how far it has grown up: from a wisp to a tower */
vec2 stands( vec2 p, float lod ) {
	vec2 k = textureLod( uField, p * ${(1 / CLOUD_TILE).toExponential(6)} + uFrom.xy, lod ).rg;
	return smoothstep( vec2( 1.0, 0.97 ) - uFrom.z, vec2( ${(1 + CLOUD_EDGE).toFixed(3)}, 1.45 ) - uFrom.z, k );
}
/** Before the carving: flat below, a dome above, as high as there is much of it */
float shape( vec2 s, float h ) {
	float top = mix( 0.1 + 0.9 * s.y * ( 1.5 - 0.5 * s.y ), 0.75 + 0.25 * s.y, uClosed );
	float up = clamp( h / top, 0.0, 1.0 );
	return s.x * mix( 0.62, 1.0, max( s.y, uClosed ) ) * smoothstep( 0.0, 0.05, h ) * ( 1.0 - up * up );
}
/** How deep in a fold between two bulges the last look was: there it is darker */
float fold = 0.0;
/** How much of the finest noise is smaller than a dot of the picture so far away, and would only be speckle */
float blur = 0.0;
float thick( vec3 p, float h, float body, vec2 s, bool fine ) {
	float grown = s.y;
	vec3 q = p * ${(9 / CLOUD_TILE).toExponential(6)} + vec3( uFrom.x, 0.0, uFrom.y ) * 9.0 + vec3( 0.0, - uTime, 0.0 );
	vec3 n = textureLod( uBlock, q, 0.0 ).rgb;
	// Heaps on heaps on heaps
	float d = body - dot( 1.0 - n, mix( vec3( 0.4, 0.44, 0.36 ), vec3( 0.6, 0.28, 0.11 ), uClosed ) ) + mix( 0.17, 0.1, uClosed ) * smoothstep( 0.0, 0.3, body ) + 0.16 * smoothstep( 0.16, 0.03, h );
	// Wisps are mostly clear air, and so are the foot and the outskirts of the rest
	float full = max( uClosed, mix( 0.05, 1.0, smoothstep( 0.05, 0.8, grown ) ) * mix( 0.3, 1.0, smoothstep( 0.02, 0.2, h ) ) * mix( 0.12, 1.0, smoothstep( 0.15, 0.85, s.x ) ) );
	if ( d <= 0.0 || ! fine ) return max( d, 0.0 ) * 1.6 * full;
	// Curled by the coarse heaps, or its cells would show as beads along the edge
	vec2 m = textureLod( uBlock, q * 5.0 + 0.31 + ( n.gbr - 0.5 ) * 0.35 * ( 1.0 - uClosed ), 0.0 ).rg;
	m = mix( m, vec2( 0.5 ), blur );
	// Torn to shreds at the foot and the outskirts, bulging above
	float k = mix( 1.0 - m.x, m.x, smoothstep( 0.02, 0.2, h ) * smoothstep( 0.0, 0.2, grown + uClosed ) );
	fold = ( 1.0 - k ) * 0.65 + ( 1.0 - m.y ) * 0.35;
	d = max( d - ( 1.0 - k ) * mix( 0.75, 0.26, max( uClosed, smoothstep( 0.05, 0.25, h ) * smoothstep( 0.1, 0.8, grown ) * smoothstep( 0.2, 0.9, s.x ) ) ) - ( 1.0 - m.y ) * 0.11 + 0.03, 0.0 );
	// Its skin is thin mist, but on towers that still grow it is sharp
	float crisp = smoothstep( 0.3, 0.8, s.x ) * smoothstep( 0.2, 0.7, grown ) * smoothstep( - 0.05, 0.22, h ) * ( 1.0 - uClosed );
	return mix( d * 1.7 * min( 1.0, 0.25 + d * 4.0 ), min( d * 9.0, 1.3 ), crisp ) * full;
}
void main() {
	vec2 at = ( gl_FragCoord.xy - vec2( uKind.x * uFrom.w, 0.0 ) ) / uFrom.w * 2.0 - 1.0;
	vec2 flat1 = vec2( at.x + at.y, at.x - at.y ) * 0.5;
	vec3 way = normalize( vec3( flat1.x, 1.0 - abs( flat1.x ) - abs( flat1.y ), flat1.y ) );
	gl_FragColor = vec4( 0.0 );
	if ( way.y < 0.004 ) return;
	float grain = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
	float t = uKind.y / way.y, end = ( uKind.y + uKind.z ) / way.y, wide = ( end - t ) / float( STEPS );
	float toSun = dot( way, uSun ), left = 1.0, straight = 0.0, round1 = 0.0, sky = 0.0;
	// Seen from the sun's side thin edges are dark, as light has not yet turned back in them
	float back = 0.5 - 0.5 * toSun, step1 = wide, clear = t;
	t += wide * grain;
	for ( int i = 0; i < STEPS * 2 && t < end; i ++, t += step1 ) {
		float h = ( t * way.y - uKind.y ) / uKind.z;
		vec3 p = way * t;
		vec2 s = stands( p.xz, log2( max( t * 1.5e-4, 1.0 ) ) );
		float body = s.x > 0.0 ? shape( s, h ) : 0.0;
		// Long steps through the clear, short ones where there may be cloud
		step1 = body > 0.02 ? max( 18.0 + t * 0.004, wide * 0.55 ) : wide;
		if ( body <= 0.02 ) { clear = t; continue; }
		blur = ( 1.0 - uClosed ) * smoothstep( 14.0, 75.0, t * 2.6 / uFrom.w );
		float d = thick( p, h, body, s, true );
		if ( d <= 0.0 ) { clear = t; continue; }
		if ( left == 1.0 && t - clear < 2.0 * wide ) {
			// Just inside: find the skin itself, or the steps would show as grain
			float a = clear, b = t;
			for ( int j = 0; j < 4; j ++ ) {
				float m = 0.5 * ( a + b ), hm = ( m * way.y - uKind.y ) / uKind.z;
				vec3 q = way * m;
				vec2 sm = stands( q.xz, 1.0 );
				if ( thick( q, hm, shape( sm, hm ), sm, true ) > 0.0 ) b = m; else a = m;
			}
			t = b + 0.5 * min( step1, 30.0 );
			clear = - 1e9;
			p = way * t;
			h = ( t * way.y - uKind.y ) / uKind.z;
			s = stands( p.xz, 1.0 );
			d = thick( p, h, shape( s, h ), s, true );
		}
		// How much cloud lies towards the sun, in ever longer steps
		float before = 0.0, last = 0.0;
		for ( int j = 0; j < LIGHT; j ++ ) {
			float far = 40.0 * pow( 2.1, float( j ) );
			vec3 q = p + uSun * far;
			float hq = h + uSun.y * far / uKind.z;
			if ( hq > 1.0 || hq < 0.0 ) break;
			vec2 sq = stands( q.xz, 1.0 );
			before += thick( q, hq, shape( sq, hq ), sq, false ) * ( far - last );
			last = far;
		}
		before *= uKind.w;
		float bright = 1.0 - mix( 0.45, 0.75, smoothstep( 0.0, 0.3, h ) ) * fold * ( 1.0 - uClosed );
		float gone = exp( - d * uKind.w * step1 ), share = left * ( 1.0 - gone );
		float powder = mix( 1.0, 1.0 - exp( - before * 2.0 - d * 6.0 ), back * 0.75 );
		straight += share * exp( - before ) * powder * bright;
		round1 += share * ( 0.55 * exp( - before * 0.22 ) + 0.28 * exp( - before * 0.045 ) ) * mix( 1.0, powder, 0.5 ) * bright;
		// Heaps are darkest below. A closed sky lets through more or less, as it is thick or thin above this spot.
		float dim = mix( mix( 0.45, 1.0, smoothstep( 0.0, 0.7, h ) ) * ( 1.0 - 0.35 * min( d, 1.0 ) ), 0.16 + 0.66 * smoothstep( 1.0, 0.3, textureLod( uField, p.xz * ${(1 / CLOUD_TILE).toExponential(6)} + uFrom.xy, 1.0 ).r ) + 0.5 * ( textureLod( uBlock, ( p * ${(9 / CLOUD_TILE).toExponential(6)} + vec3( uFrom.x, 0.0, uFrom.y ) * 9.0 ) * vec3( 1.0, 0.5, 1.0 ), 0.0 ).r - 0.35 ) + 0.25 * h - 0.2 * min( d, 1.0 ), uClosed );
		sky += share * dim * bright;
		left *= gone;
		if ( left < 0.015 ) { left = 0.0; break; }
	}
	// Ice, far up: thin, white, and most brilliant towards the sun. It passes as fast as the low clouds do, since both are
	// shifted together until the next picture; at its own pace it would slide along and jump back each time.
	vec2 far = way.xz / ( way.y + 0.04 ) * ${ICE} + uFrom.xy * ${ICE_PACE};
	vec2 ice = textureLod( uField, far, 0.0 ).ba;
	// Its threads are finer than the field can tell
	vec2 comb = textureLod( uBlock, vec3( far * vec2( 6.0, 26.0 ) + ice * 0.15, 0.3 ), 0.0 ).rg;
	ice *= vec2( 0.35 + 1.1 * comb.x, 0.2 + 1.5 * comb.y * comb.y );
	float veil = clamp( ice.x * 0.36 + ice.y * 0.1, 0.0, 0.5 ) * ( 1.0 - smoothstep( 0.55, 0.9, uFrom.z ) );
	straight += left * veil * 0.55;
	round1 += left * veil * 0.5;
	sky += left * veil * 0.5;
	left *= 1.0 - veil;
	gl_FragColor = sqrt( clamp( vec4( straight, round1, sky, 1.0 - left ), 0.0, 1.0 ) ) + ( grain - 0.5 ) / 255.0 * step( left, 0.999 );
}`;

/** How far a cloud has moved against the eye, by its height: the eye by some metres, the wind by a share of the field */
const shifted = (eye: number, wind: number, high: number) => (eye + (wind - Math.round(wind)) * CLOUD_TILE) / high;

/** Seconds in which one picture of the clouds gives way to the next */
const FADE = 1.4, HURRIED = 0.3;

/**
 * All clouds, looked through from the ground into one picture of the sky, a small square at a time, again and again as
 * they drift and swell. While a new one is made the last is shifted along with the wind, so nothing seems to stand still.
 * Cost: 30 squares a second of 64 dots a side (32 on phones and with Low graphics), some 85 looks a dot under a fair sky,
 * 110 in mist and 400 at most. Where the sky itself is drawn, all clouds are a single look.
 */
export class Clouds {
  readonly field: THREE.WebGLRenderTarget;
  private readonly block: THREE.WebGL3DRenderTarget;
  private readonly dome: THREE.WebGLRenderTarget;
  private readonly march: Pass;
  private readonly tile: number;
  private readonly tiles: number;
  /** Where the eye and the clouds were when each side was taken */
  private readonly taken = [new THREE.Vector4(), new THREE.Vector4()];
  private readonly at = new THREE.Vector4();
  /** How high what one sees of them hung in each: under a closed sky that is their foot */
  private readonly high = [CLOUD_HIGH, CLOUD_HIGH];
  private newer = 0;
  private done = 0;
  private fade = 1;
  private time = 0;
  private hurry = 0;
  /** Seconds since the last square */
  private due = 0;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly side: number, steps: number) {
    this.field = new THREE.WebGLRenderTarget(FIELD, FIELD, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
    this.block = new THREE.WebGL3DRenderTarget(BLOCK, BLOCK, BLOCK, { depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
    this.block.texture.wrapR = THREE.RepeatWrapping;
    this.block.texture.minFilter = this.block.texture.magFilter = THREE.LinearFilter;
    this.dome = new THREE.WebGLRenderTarget(side * 2, side, { depthBuffer: false, minFilter: THREE.LinearFilter, generateMipmaps: false });
    this.paint();
    this.march = once(MARCH_GLSL, {
      uField: { value: this.field.texture }, uBlock: { value: this.block.texture }, uSun: { value: new THREE.Vector3() }, uFrom: { value: new THREE.Vector4() },
      uKind: { value: new THREE.Vector4() }, uTime: { value: 0 }, uClosed: { value: 0 },
    });
    this.march.material.defines = { STEPS: steps, LIGHT: steps > 40 ? 6 : 4 };
    this.tile = side / 16;
    this.tiles = 256;
    this.dome.scissorTest = true;
    CLIMATE.uCloudMap.value = this.field.texture;
    CLIMATE.uCloudDome.value = this.dome.texture;
    CLIMATE.uCloudMix.value.set(0, 1, 1 / side);
  }

  /** What the clouds are made from. Once is enough, unless the graphics card forgets everything. */
  paint() {
    const field = once(FIELD_GLSL), layer = { value: 0 }, block = once(BLOCK_GLSL, { uLayer: layer });
    field.run(this.renderer, this.field);
    field.dispose();
    for (let i = 0; i < BLOCK; i++) { layer.value = (i + 0.5) / BLOCK; block.run(this.renderer, this.block, i); }
    block.dispose();
  }

  /** The light or the weather has changed: the next picture is wanted soon */
  touch() { this.hurry = 2; }

  /** @returns whether a new picture of a changed sky has just come up entirely */
  update(dt: number, eye: THREE.Vector3) {
    this.at.set(eye.x, eye.z, CLIMATE.uCloudAt.value.x, CLIMATE.uCloudAt.value.y);
    this.time += dt;
    let news = false;
    if (this.fade < 1) {
      this.fade = Math.min(1, this.fade + dt / (this.hurry ? HURRIED : FADE));
      if (this.fade >= 1 && this.hurry && --this.hurry === 0) news = true;
    } else {
      if (this.done === 0) this.begin();
      // Calm clouds need no more than 30 squares a second, however fast the pictures come
      this.due += dt;
      if (this.hurry || this.due >= 1 / 30) {
        this.due = 0;
        const { x, y } = CLIMATE.uCloudShift.value, gone = Math.abs(x) + Math.abs(y);
        // Whoever races along sees them from elsewhere before long; and after a jump across the map at once
        if (gone > 1.5) this.hurry ||= 1;
        const from = this.done, to = this.done = Math.min(this.tiles, from + (this.hurry ? 8 : gone > 0.15 ? 3 : 1)), sheet = 1 - this.newer;
        before(this.renderer, this, () => { for (let i = from; i < to; i++) this.tileOf(i, sheet); });
      }
      if (this.done >= this.tiles) this.show(0);
    }
    this.shift();
    return news;
  }

  /** The whole picture at once, for the first frame and for photographs */
  finish(eye: THREE.Vector3) {
    this.at.set(eye.x, eye.z, CLIMATE.uCloudAt.value.x, CLIMATE.uCloudAt.value.y);
    this.begin();
    for (; this.done < this.tiles; this.done++) this.tileOf(this.done, 1 - this.newer);
    this.show(1);
    this.hurry = 0;
    this.shift();
  }

  private begin() {
    finished(this.renderer, this);
    const u = this.march.material.uniforms, c = CLIMATE, { x, y, z, w } = this.at;
    const cover = c.uCloudCover.value, closed = THREE.MathUtils.smoothstep(cover, 0.6, 1.05);
    this.done = 0;
    this.taken[1 - this.newer].copy(this.at);
    this.high[1 - this.newer] = CLOUD_HIGH - 400 * closed;
    u.uFrom.value.set(x / CLOUD_TILE + z, y / CLOUD_TILE + w, cover, this.side);
    // Rain clouds hang low and tower high
    u.uKind.value.set(1 - this.newer, 1150 - 450 * closed, 1000 + 2200 * closed, 0.05 - 0.02 * closed);
    // A sun just below still lights them, along the clouds rather than through the ground
    u.uSun.value.copy(c.uCloudLamp.value);
    u.uSun.value.y = Math.max(u.uSun.value.y, 0.02);
    u.uSun.value.normalize();
    u.uClosed.value = closed;
    u.uTime.value = this.time * 0.0003;
  }

  private tileOf(i: number, sheet: number) {
    // From the middle of the sky outwards or not makes no difference: nobody sees it before it is done
    const row = Math.floor(i / 16), x = (i % 16) * this.tile + sheet * this.side, y = row * this.tile;
    this.dome.viewport.set(sheet * this.side, 0, this.side, this.side);
    this.dome.scissor.set(x, y, this.tile, this.tile);
    this.march.run(this.renderer, this.dome);
  }

  private show(fade: number) {
    this.newer = 1 - this.newer;
    this.done = 0;
    this.fade = fade;
  }

  private shift() {
    const { at, newer, taken, high } = this, a = taken[newer], b = taken[1 - newer], ha = high[newer], hb = high[1 - newer];
    CLIMATE.uCloudShift.value.set(shifted(at.x - a.x, at.z - a.z, ha), shifted(at.y - a.y, at.w - a.w, ha), shifted(at.x - b.x, at.z - b.z, hb), shifted(at.y - b.y, at.w - b.w, hb));
    CLIMATE.uCloudMix.value.set(newer, this.fade * this.fade * (3 - 2 * this.fade), 1 / this.side);
  }

  dispose() {
    forget(this);
    this.field.dispose();
    this.block.dispose();
    this.dome.dispose();
    this.march.dispose();
  }
}
