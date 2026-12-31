import * as THREE from 'three';
import type { Obstacle } from '../physics/obstacles';
import { CAR_SHAPE, CAR_SHAPE_GLSL, type CarShape, Contact } from './carShape';
import { CLIMATE } from './climate';
import { flownAt, flownTo, LANDED, landingOver, put, taken } from './flight';
import { blocked } from './earth';
import { type Movers, OWN_WAY, ownWay } from './movers';
import { chainOnBeforeCompile } from './shaders';
import { slurryTexture } from './slurry';

const FLOATS = 40;
/** Where and how fast its middle started, when, how long it is drawn, air, half its width, how dense, forecast it was good for, s that it left the tyre for, how fast it widens, and the speed of its edge more than that of its middle */
const NOTES = 17;
/** Places across it that are followed: one edge, the middle, the other edge */
const FEELERS = 3;
/** Its middle comes that near to things, m: they start right on the tread */
const THIN = 0.012;
/** Pieces it is drawn in on its way from the first of it that left the tyre to the last, and across */
const BENDS = 4;
const ACROSS = 4;
/** What is drawn keeps this clear of the car, m */
const CLEAR = 0.03;
/** Share of its length by which a stretch reaches into the ones before and after it */
const JOINS = 0.15;
/** Thinner than this nobody sees it, and it need not be drawn */
const THINNEST = 0.04;
/** and with so little left above that it is let go, too: many a large dot of the picture went to ribbons as thin, and together they hid a thousandth of what is behind */
const FAINT = 0.015;
/** Share of its width that is drawn: further out next to none of its fingers reaches */
const REACHES = 0.93;
/** How thick a fan is, seen from its edge, as a share of how far it has opened: no two drops of it leave quite the same way */
const THICK = 0.2;
/** How soon it is spread too thin to be seen, 1/s: it rains out of itself */
const FADES = 0.2;
/** Spread over twice the area it still hides more than half as much: slurry breaks up into ever finer drops, dry clods into crumbs. How far that makes up for it, 0..1, dry and how much more wet */
const BREAKS = [0.42, 0.2] as const;

/** Where a corner of a ribbon is by now: sets `transformed`, `gritV`, how fast it goes there, and what the fragments need */
const PARS = /* glsl */ `
// Start of the oldest of it, and moment; speed of its middle, and how fast the air takes it, 1/s; s it is drawn for, half its width, how dense, how high the ground is where it lands
attribute vec4 aFrom, aGo, aLook;
// Colour, height of the ground where it starts, s until its middle strikes something, how wet; how fast the tyre went there, and for how many s it left it; along the pattern from where to where, m/s that it widens
attribute vec4 aTint, aRide, aBand;
// How fast the last of it leaves, and whether it is one by itself; how much further on the tyre that is, and place across the pattern
attribute vec4 aLast, aShift;
// How much faster than its middle the edge at 1 is, and the other one slower; s until that edge strikes something; the same for the last of it, and the edge at -1
attribute vec4 aFan, aFanLast;
uniform float uNow;
uniform vec3 uSkySun;
// Across and along the pattern, how dense; across it from -1 to 1, along from 0 to 1, height over the ground, how wet; where the light comes from in it, whether it is one by itself
varying vec3 vGrit;
varying vec4 vSpot;
varying vec3 vLit;
// One corner of it: how long ago the oldest left; where it is, how fast it goes, and the way from there to the lens; how far along; half its thickness, and half its width
float gritAge;
struct Grit { vec3 at, v, eye; float along, size, wide; };
/** @param x across it, from -1 to 1. @param y from the oldest of it to the youngest. @returns how dense it is there, 0 where nothing is left to be seen */
float gritAt( float x, float y, out Grit g ) {
	// This much later than the oldest of it, but not before it leaves. One that others go on from reaches a little into both.
	float more = ${JOINS.toFixed(2)} * ( 1.0 - aLast.w );
	g.along = mix( - more, min( 1.0 + more, gritAge / aRide.w ), y );
	float later = g.along * aRide.w, age = gritAge - later, left = exp( - aGo.w * age ), flows = mix( aBand.x, aBand.y, g.along ), come = ( 1.0 - left ) / aGo.w;
	// It does not leave evenly: here a lump runs ahead, there it hangs back
	float gust = 0.45 * sin( flows * 1.9 + aShift.w * 5.0 + x * 1.3 ) + 0.35 * sin( flows * 4.3 - x * 2.9 + aShift.w * 3.0 ) + 0.2 * sin( flows * 10.7 + x * 4.1 );
	vec3 fan = mix( aFan.xyz, aFanLast.xyz, g.along ), sinks = vec3( 0.0, - 9.81 / aGo.w, 0.0 );
	vec3 go = mix( aGo.xyz, aLast.xyz, g.along ) + fan * ( x + 0.22 * gust * ( 0.4 + 0.6 * x * x ) ) - sinks;
	g.v = sinks + go * left;
	g.at = aFrom.xyz + aRide.xyz * later + aShift.xyz * g.along + sinks * age + go * come;
	g.eye = cameraPosition - g.at;
	float far = length( g.eye ), opens = length( fan ) * come;
	g.eye /= far;
	g.size = aLook.y + aBand.z * age + ${THICK.toFixed(2)} * opens;
	g.wide = g.size + opens;
	// Spread out it is thinner
	float dense = aLook.z * pow( aLook.y / g.wide, ${(1 - BREAKS[0]).toFixed(2)} - ${BREAKS[1].toFixed(2)} * aTint.w ) * exp( - ${FADES.toFixed(2)} * age ) - ${THINNEST.toFixed(3)};
	// None may fill the picture as it flies past the lens: costly, and there is nothing to see but brown
	dense *= smoothstep( 0.9 + 0.6 * g.size, 2.2 + 1.2 * g.size, far );
	// Until it strikes the car or a wall, each part of it by itself
	float hit = x < 0.0 ? mix( aTint.z, aFanLast.w, - x ) : mix( aTint.z, aFan.w, x );
	dense *= 1.0 - smoothstep( hit - 0.03, hit, age );
	return dense * smoothstep( ${FAINT.toFixed(3)}, ${(2 * FAINT).toFixed(3)}, dense );
}
`;
const GRIT = /* glsl */ `
	vec3 transformed = vec3( 0.0, - 1e4, 0.0 ), gritEye = vec3( 0.0, 0.0, 1.0 ), gritV = vec3( 0.0 );
	bool gritGone = false;
	gritAge = uNow - aFrom.w;
	vGrit = vec3( 0.0 );
	vSpot = vec4( position.x * ${REACHES.toFixed(2)}, position.y, 0.0, aTint.w );
	vLit = vec3( 0.0 );
	if ( gritAge >= 0.0 && gritAge < aLook.x ) {
		float x = vSpot.x;
		Grit g;
		float dense = gritAt( x, position.y, g );
		if ( dense == 0.0 ) {
			// So are all corners that it has a triangle with? Then those would only cost: struck, landed or close to the lens, there may be a lot of them
			gritGone = true;
			for ( int i = 0; i < 6 && gritGone; i ++ ) {
				vec2 to = position.xy + ( i < 2 ? vec2( ${(2 / ACROSS).toFixed(3)}, 0.0 ) : i < 4 ? vec2( 0.0, ${(1 / BENDS).toFixed(3)} ) : vec2( ${(2 / ACROSS).toFixed(3)}, - ${(1 / BENDS).toFixed(3)} ) ) * ( ( i & 1 ) == 0 ? 1.0 : - 1.0 );
				Grit other;
				if ( abs( to.x ) < 1.01 && abs( to.y - 0.5 ) < 0.51 && gritAt( to.x * ${REACHES.toFixed(2)}, to.y, other ) > 0.0 ) gritGone = false;
			}
		}
		if ( ! gritGone ) {
		transformed = g.at;
		gritV = g.v;
		gritEye = g.eye;
		// Along the ribbon, seen from here: where it goes as seen from the wheel
		vec3 way = gritV - aRide.xyz;
		way -= gritEye * dot( way, gritEye );
		float pace = length( way );
		vec3 up = pace > 0.2 ? way / pace : normalize( vec3( 0.0, 1.0, 0.0 ) - gritEye * gritEye.y + vec3( 1e-3 ) ), side = cross( up, gritEye );
		// As thick as it is, it is seen from its edge too; the same way round all over it, or it would be twisted
		vec3 wing = cameraPosition - aFrom.xyz;
		float round = dot( cross( aGo.xyz - aRide.xyz, wing ), aFan.xyz ) < 0.0 ? - 1.0 : 1.0;
		// Drawn to a point rather than left out: its other end may still be seen
		if ( dense > 0.0 ) transformed += side * x * g.size * round;
		vec3 away;
		float room = carDistance( transformed, away );
		transformed += away * max( ${CLEAR.toFixed(3)} - room, 0.0 );
		dense *= smoothstep( - 0.3, 0.0, room );
		// Blobs drift apart and break up more than they are drawn out
		vGrit = vec3( x * pow( g.wide, 0.8 ) * 1.6 + aShift.w, mix( aBand.x, aBand.y, g.along ), dense );
		float more = ${JOINS.toFixed(2)} * ( 1.0 - aLast.w );
		vSpot.y = ( g.along + more ) / ( 1.0 + 2.0 * more );
		vec3 sun = vec3( uSkySun.x * 0.6, 1.0, uSkySun.z * 0.6 );
		vLit = vec3( dot( sun, side ) * round * 0.02, - dot( sun, up ) * 0.02, aLast.w );
		vSpot.z = transformed.y - mix( aTint.y, aLook.w, clamp( gritAge / aLook.x, 0.0, 1.0 ) );
		}
	}
`;
/** Its place in the picture: three corners of which one is nowhere have no area */
const PLACED = '\n	if ( gritGone ) gl_Position = vec4( 0.0 );';

/** What there is of it at a dot: `gritCovers`, the share of it that is hidden, and `gritHigh`, how high the pattern is there */
const SEEN = /* glsl */ `
uniform sampler2D uSlurry;
varying vec3 vGrit;
varying vec4 vSpot;
varying vec3 vLit;
float gritCovers, gritHigh, gritUneven, gritFades, gritVeil;
vec2 gritAt;
vec4 gritHere;
/** @returns how much of what is behind it hides */
float gritSeen() {
	gritCovers = gritFades = gritVeil = 0.0;
	float dense = vGrit.z * smoothstep( - 0.02, 0.06, vSpot.z );
	if ( dense < 0.003 ) return 0.0;
	gritUneven = texture2D( uSlurry, vGrit.xy * vec2( 0.31, 0.47 ) ).b;
	// It ends in fingers, some long and some short, and nowhere along a line
	float finger = texture2D( uSlurry, vec2( vGrit.x * 0.07 + ( vSpot.x < 0.0 ? 0.4 : 0.0 ), vGrit.y * 0.7 ) ).b, reach = 0.62 + 0.5 * finger;
	// and thins out on the way there: as dense at its tip as at its root, a finger would stand there like a fir tree
	float rim = 1.0 - smoothstep( reach - 0.75, reach + 0.05, abs( vSpot.x ) + 0.35 * ( 0.5 - gritUneven ) );
	// What is by itself is torn at its ends too; the others take over from each other
	float ends = min( vSpot.y, 1.0 - vSpot.y ), torn = 0.6 * ( 1.0 - gritUneven );
	gritFades = mix( min( ends * ${((1 + 2 * JOINS) / (2 * JOINS)).toFixed(3)}, 1.0 ), 1.0, vLit.z );
	rim *= mix( 1.0, smoothstep( 0.0, 0.6, ends * 7.0 - torn * 0.8 ), vLit.z );
	// Between and around all of it hangs what is too fine to be told apart: dust, or a mist of slurry
	float soft = 1.0 - vSpot.x * vSpot.x * ${(REACHES ** -2).toFixed(3)};
	gritVeil = ( 1.0 - exp( - dense * mix( 0.6, 0.9, vSpot.w ) * ( 0.35 + 0.9 * gritUneven ) * 1.5 ) ) * soft * mix( 0.45, 0.85, vSpot.w ) * mix( 1.0, smoothstep( 0.0, 0.3, ends ), vLit.z ) * gritFades;
	gritCovers = ( 1.0 - exp( - dense * ( 0.6 + 2.6 * gritUneven * gritUneven ) ) ) * rim;
	// Its rim lets light through
	gritFades *= smoothstep( 0.0, 0.45, rim );
	gritAt = vGrit.xy * mix( 2.4, 2.5, vSpot.w ) * vec2( 1.0, 0.85 );
	gritHere = texture2D( uSlurry, gritAt );
	gritHigh = mix( gritHere.g, gritHere.r, vSpot.w );
	float edge = clamp( fwidth( gritHigh ) * 0.8, 0.012, 0.5 );
	// So does slurry wherever it gets thin: cut off at one height it would look like torn paper
	float thins = mix( 0.05, 0.2, vSpot.w );
	return smoothstep( 1.0 - gritCovers - edge - thins, 1.0 - gritCovers + edge + 0.5 * thins, gritHigh ) * gritFades;
}
`;

/**
 * Earth too fine or too wet to be thrown one by one. What leaves one place of a tyre within some hundredths of a second is one stretch of a ribbon: it
 * starts where the one before ends, each part of it flies on by itself, and so it hangs on the wheel that throws it and ends where it falls. Slurry
 * tears into strings and drops as it is drawn out, dry earth into crumbs.
 */
function curtainMaterial(uniforms: Record<string, THREE.IUniform>) {
  const material = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
  return chainOnBeforeCompile(material, 'earth-curtain', (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `${CAR_SHAPE_GLSL}${PARS}varying vec3 vTint;
${shader.vertexShader}`
      .replace('#include <beginnormal_vertex>', /* glsl */ `${GRIT}
	vTint = vec3( floor( aTint.x / 65536.0 ), mod( floor( aTint.x / 256.0 ), 256.0 ), mod( aTint.x, 256.0 ) ) / 255.0;
	vTint *= vTint;
	// Lit like a loose heap: from above, and a low sun shines right into it
	vec3 objectNormal = normalize( vec3( 0.0, 0.75, 0.0 ) + gritEye * 0.15 + 0.5 * vec3( uSkySun.x, max( uSkySun.y, 0.0 ), uSkySun.z ) );`)
      .replace('#include <begin_vertex>', '')
      .replace('#include <project_vertex>', `#include <project_vertex>${PLACED}`);
    shader.fragmentShader = `#define SUN_PLAIN
${SEEN}varying vec3 vTint;
${shader.fragmentShader}`
      // It has no back: seen from either side the light falls on it from above
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize( vNormal ), nonPerturbedNormal = normal;')
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
	{
		float seen = gritSeen(), wet = vSpot.w, cut = 1.0 - gritCovers;
		// Between the large ones very many small ones, and between those the finest
		vec4 lit = texture2D( uSlurry, gritAt + vLit.xy ), small = texture2D( uSlurry, gritAt * 2.7 + 0.31 ), least = texture2D( uSlurry, gritAt * 6.1 + 0.57 );
		float relief = gritHigh - mix( lit.g, lit.r, wet ), tiny = mix( small.g, small.r, wet ), dots = mix( least.g, least.r, wet );
		vec2 fine = clamp( fwidth( vec2( tiny, dots ) ) * 0.8, 0.012, 0.5 );
		vec2 more = smoothstep( cut - fine - 0.06, cut + fine + 0.06, vec2( tiny - 0.04, dots - 0.02 ) ) * vec2( 0.9, 0.8 );
		seen = 1.0 - ( 1.0 - seen ) * ( 1.0 - max( more.x, more.y ) * gritFades );
		float all = 1.0 - ( 1.0 - seen ) * ( 1.0 - gritVeil );
		// Lumps are as dark as the ground they come from, and where they are wet and face the sky they shine; the finest of it lets light through and is far paler
		float thick = clamp( ( gritHigh - cut ) / max( gritCovers, 0.05 ), 0.0, 1.0 ) * gritCovers;
		vec3 lump = vTint * ( 1.2 - ( 0.12 + 0.42 * thick ) * wet ) * clamp( 1.0 + relief * 2.2, 0.5, 1.6 ) * ( 0.84 + 0.32 * gritHere.a );
		// Below, and where it is hollow, it lies in its own shade
		lump *= ( 0.72 + 0.38 * smoothstep( 0.0, 1.3, vSpot.z ) ) * ( 0.75 + 0.5 * gritUneven );
		lump = mix( lump, vec3( 0.42 ), wet * 0.2 * smoothstep( 0.1, 0.4, relief ) );
		diffuseColor.rgb = mix( mix( vTint * 1.45, vTint * 2.1 + 0.08, wet ), lump, min( seen / max( all, 0.01 ), 1.0 ) * mix( 1.0, 0.4 + 0.6 * smoothstep( 0.1, 0.7, gritCovers ), wet ) );
		diffuseColor.a = min( all, 0.97 );
		// Too thin to be seen: a chip works on after a discard, but not after this. Nothing below compares a dot with those beside it.
		if ( max( gritCovers, gritVeil ) < 0.006 || diffuseColor.a < 0.01 ) { gl_FragColor = vec4( 0.0 ); return; }
	}`);
  });
}

/** The same once more, to write down how each blob moved: or the shutter would smear it along with the ground behind it */
function curtainWay(uniforms: Record<string, THREE.IUniform>) {
  const way = ownWay('CurtainWay', uniforms, /* glsl */ `${OWN_WAY}${CAR_SHAPE_GLSL}${PARS}
void main() {
${GRIT}
	vIs = uIs * vec4( transformed, 1.0 );
	vWas = uWas * vec4( transformed - gritV * uStep, 1.0 );
	vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
	gl_Position = projectionMatrix * mvPosition;${PLACED}
}`);
  way.fragmentShader = SEEN + way.fragmentShader.replace('void main() {', 'void main() {\n	// Finer drops than those it looks at go the same way: wherever a good part of the ground is hidden\n	if ( gritSeen() < 0.5 && max( gritCovers * gritFades, gritVeil ) < 0.25 ) discard;');
  return way;
}

const _at = new THREE.Vector3();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _w = new THREE.Vector3();

/** One stretch of a ribbon, beyond what a single bunch has. Filled in anew each time. */
export class Ribbon {
  /** How fast goes what it comes off */
  readonly ride = new THREE.Vector3();
  /** How fast the last of it leaves, and how much further on the tyre that is by then */
  readonly last = new THREE.Vector3();
  readonly shift = new THREE.Vector3();
  /** It opens like a fan: how much faster than its middle one edge goes, and the other one slower, for the first and for the last of it */
  readonly fan = new THREE.Vector3();
  readonly fanLast = new THREE.Vector3();
  /** One by itself, that no other goes on from */
  lone = true;
  /** For how long it does, s */
  during = 0.05;
  /** 0: crumbs, 1: slurry */
  wet = 0;
  /** Along the pattern, from where to where: the next one goes on there */
  from = 0;
  to = 0.3;
  /** Place across the pattern */
  across = 0;
}
const LONE = new Ribbon();

export class Curtain {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
  shape?: CarShape;
  /** Told of whatever strikes the car. @param wide m */
  struck?: (at: THREE.Vector3, wide: number, dense: number, wet: number) => void;
  /** What stands near the car: it ends there */
  walls: readonly Obstacle[] = [];
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly notes: Float64Array;
  /** For each place across each of them: s after it left that it ends */
  private readonly ends: Float64Array;
  /** and what of: 0 it is over, 1 it strikes something, 2 it lands. 4 more as long as it may come near the car */
  private readonly how: Uint8Array;
  private readonly uNow = { value: 0 };
  private readonly uniforms: Record<string, THREE.IUniform> = { ...CAR_SHAPE, uNow: this.uNow, uSkySun: CLIMATE.uSkySun, uSlurry: { value: slurryTexture() } };
  /** No place before this one is free */
  private next = 0;
  private until = 0;
  /** What has to be sent to the graphics card */
  private from = Infinity;
  private to = -1;
  private readonly meets = new Contact();
  private readonly bits = new Ribbon();
  private readonly tint = new THREE.Color();

  constructor(readonly max: number, private readonly heightAt: (x: number, z: number) => number, shadows: boolean) {
    const g = new THREE.InstancedBufferGeometry();
    const at: number[] = [], index: number[] = [];
    for (let k = 0; k <= BENDS; k++) for (let j = 0; j <= ACROSS; j++) {
      at.push((2 * j) / ACROSS - 1, k / BENDS, 0);
      const o = k * (ACROSS + 1) + j;
      if (k && j) index.push(o - ACROSS - 2, o - ACROSS - 1, o - 1, o - ACROSS - 1, o, o - 1);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
    // Without one three.js would take the plane itself, flat as it is, for what the light falls on
    g.setAttribute('normal', g.attributes.position);
    g.setIndex(index);
    this.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(max * FLOATS), FLOATS);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    ['aFrom', 'aGo', 'aLook', 'aTint', 'aRide', 'aBand', 'aLast', 'aShift', 'aFan', 'aFanLast'].forEach((name, i) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buffer, 4, i * 4)));
    g.instanceCount = 0;
    this.notes = new Float64Array(max * NOTES);
    this.ends = new Float64Array(max * FEELERS);
    this.how = new Uint8Array(max * FEELERS);
    this.mesh = new THREE.Mesh(g, curtainMaterial(this.uniforms));
    this.mesh.frustumCulled = this.mesh.matrixAutoUpdate = this.mesh.visible = false;
    this.mesh.receiveShadow = shadows;
    this.mesh.renderOrder = 4;
  }

  /** Tell how each of them moves */
  tell(movers: Pick<Movers, 'own'>) { movers.own(this.mesh, curtainWay(this.uniforms)); }

  /** How many are in the air */
  get count() {
    let n = 0;
    for (let i = 0; i < this.max; i++) if (this.notes[i * NOTES + 7] > this.uNow.value) n++;
    return n;
  }

  clear() {
    this.notes.fill(0);
    this.how.fill(0);
    this.next = this.until = this.uNow.value = 0;
    this.from = Infinity;
    this.to = -1;
    this.mesh.geometry.instanceCount = 0;
    this.mesh.visible = false;
    this.buffer.clearUpdateRanges();
  }

  /**
   * @param size half its width at first, m. @param dense how many times over it would cover that, spread out evenly
   * @param after s from now that the first of it leaves, less than 0 since the last picture
   */
  throw(at: THREE.Vector3, v: THREE.Vector3, size: number, dense: number, r: number, g: number, b: number, after = 0, ribbon = LONE) {
    const { notes: n, ends, how, heightAt } = this, now = this.uNow.value;
    // The first place that is free: so all of them are close together, and few have to be drawn that are long gone
    while (this.next < this.max && n[this.next * NOTES + 7] > now) this.next++;
    const i = this.next, o = i * NOTES, f = i * FLOATS, a = this.buffer.array as Float32Array;
    if (i === this.max || !Number.isFinite(at.x + at.y + at.z + v.x + v.y + v.z + ribbon.fan.lengthSq())) return false;
    const { wet, during, ride, fan } = ribbon, fast = v.length();
    // Dust would come to a halt within half a metre and a stone of a centimetre after thirty, but they fly in each other's lee: a fast bunch gets some 7 m far, and slurry twice that
    const air = (0.9 + 0.09 * fast) * (1 - 0.55 * wet);
    put(at, n, o);
    put(v, n, o + 3);
    n[o + 6] = now + after; n[o + 8] = air; n[o + 9] = size; n[o + 10] = dense; n[o + 12] = during;
    // Grains that left together had not quite the same speed
    n[o + 13] = (0.16 + 0.05 * fast) * (1 + 0.6 * wet);
    put(fan, n, o + 14);
    // Where that of it lands that goes in between
    let low = 0;
    const under = heightAt(at.x, at.z);
    for (let k = 0; k < FEELERS; k++) {
      if (k !== 1 && fan.lengthSq() < 1e-6) { how[i * FEELERS + k] = 0; continue; }
      this.foresee(i, k, at, this.goes(i, k, _w), 0, after, under);
      if (k === 1) low = this.low;
    }
    const pack = (c: number) => Math.round(Math.sqrt(Math.min(1, Math.max(0, c))) * 255);
    for (let c = 0; c < 3; c++) { a[f + c] = n[o + c]; a[f + 4 + c] = n[o + 3 + c]; }
    a[f + 3] = n[o + 6]; a[f + 7] = air; a[f + 9] = size; a[f + 10] = dense; a[f + 11] = low;
    a[f + 12] = pack(r) * 65536 + pack(g) * 256 + pack(b); a[f + 13] = under; a[f + 15] = wet;
    ride.toArray(a, f + 16); a[f + 19] = during;
    a[f + 20] = ribbon.from; a[f + 21] = ribbon.to; a[f + 22] = n[o + 13];
    (ribbon === LONE ? v : ribbon.last).toArray(a, f + 24); a[f + 27] = ribbon.lone ? 1 : 0;
    ribbon.shift.toArray(a, f + 28); a[f + 31] = ribbon.across;
    fan.toArray(a, f + 32);
    (ribbon === LONE ? fan : ribbon.fanLast).toArray(a, f + 36);
    // The car may already be where it is by now
    const t = now - n[o + 6];
    if (this.shape) for (let e = i * FEELERS, k = 0; k < FEELERS; k++) if (how[e + k] >= 4 && this.shape.free(this.place(i, k, t, _n), 0.02) > 0.01) { how[e + k] = 1; ends[e + k] = Math.min(ends[e + k], t); }
    this.tell1(i);
    this.mesh.geometry.instanceCount = Math.max(this.mesh.geometry.instanceCount, i + 1);
    return true;
  }

  /** How fast place `k` across it left */
  private goes(i: number, k: number, out: THREE.Vector3) {
    const n = this.notes, o = i * NOTES, x = k - 1;
    return out.set(n[o + 3] + x * n[o + 14], n[o + 4] + x * n[o + 15], n[o + 5] + x * n[o + 16]);
  }

  /** Where place `k` across it is, t after it left */
  private place(i: number, k: number, t: number, out: THREE.Vector3) {
    return flownTo(taken(_at, this.notes, i * NOTES), this.goes(i, k, _v), this.notes[i * NOTES + 8], Math.max(t, 0), out);
  }

  /**
   * How long place `k` across it flies on
   * @param flown s that it has flown so far, to be at `at` with the speed `v` @param after s from now that it is there @param under the ground there, if known
   */
  private foresee(i: number, k: number, at: THREE.Vector3, v: THREE.Vector3, flown: number, after: number, under?: number) {
    const { meets, shape, ends, how, notes: n } = this, air = n[i * NOTES + 8], e = i * FEELERS + k;
    let lasts = landingOver(at, v, air, THIN, this.heightAt, Infinity, true, under), what = 2;
    this.low = LANDED.ground;
    meets.close = false;
    if (shape) {
      shape.fly(at, v, air, THIN, meets, after, 0, undefined, lasts);
      if (meets.t - after < lasts - 1e-4) what = 1;
      lasts = meets.t - after;
      n[i * NOTES + 11] = shape.epoch;
    }
    const free = blocked(this.walls, at, v, air, THIN, lasts);
    if (free < lasts) { what = 1; lasts = free; }
    ends[e] = flown + lasts;
    how[e] = what + (meets.close ? 4 : 0);
  }
  private low = 0;

  /** Writes down for how long all of it is drawn. What of it leaves last lands last: until then it goes on into the ground, which hides it */
  private tell1(i: number) {
    const { ends, how, notes: n } = this, a = this.buffer.array as Float32Array, f = i * FLOATS, o = i * NOTES, e = i * FEELERS;
    let last = 0;
    for (let k = 0; k < FEELERS; k++) {
      // One without a fan is as good as its middle all over
      const j = e + (k !== 1 && n[o + 14] === 0 && n[o + 15] === 0 && n[o + 16] === 0 ? 1 : k), lands = (how[j] & 3) === 2;
      last = Math.max(last, ends[j]);
      a[f + (k === 1 ? 14 : k ? 35 : 39)] = lands ? ends[j] + 0.6 : ends[j];
    }
    // Too thin to be seen before that, it makes room for others
    for (let t = 0.3; t < last; t += 0.15) if (this.thin(i, t)) last = t;
    last += n[o + 12] * (1 + JOINS) + 0.05;
    a[f + 8] = last;
    n[o + 7] = n[o + 6] + last;
    this.until = Math.max(this.until, n[o + 7]);
    this.from = Math.min(this.from, i);
    this.to = Math.max(this.to, i);
  }

  /** Half the width and half the length of one as it is seen, m: for a reckoning of what it costs to draw */
  extent(i: number, out: THREE.Vector3) {
    const n = this.notes, a = this.buffer.array as Float32Array, o = i * NOTES, f = i * FLOATS, t = Math.max(this.uNow.value - n[o + 6], 0);
    flownAt(taken(_v, n, o + 3), n[o + 8], t, _v);
    const pace = Math.hypot(_v.x - a[f + 16], _v.y - a[f + 17], _v.z - a[f + 18]);
    return out.set(this.thin(i, t) ? 0 : this.wide(i, t), (pace * Math.min(n[o + 12], t) * (a[f + 27] ? 1 : 1 + 2 * JOINS)) / 2, 0);
  }

  /** Half its width t after it left, as in the shader */
  private wide(i: number, t: number) {
    const n = this.notes, o = i * NOTES;
    return n[o + 9] + n[o + 13] * t + ((1 + THICK) * Math.sqrt(n[o + 14] ** 2 + n[o + 15] ** 2 + n[o + 16] ** 2) * (1 - Math.exp(-n[o + 8] * t))) / n[o + 8];
  }

  /** and whether there is nothing left to be seen of it by then */
  private thin(i: number, t: number) {
    const n = this.notes, o = i * NOTES, wet = (this.buffer.array as Float32Array)[i * FLOATS + 15];
    return n[o + 10] * (n[o + 9] / this.wide(i, t)) ** (1 - BREAKS[0] - BREAKS[1] * wet) * Math.exp(-FADES * t) <= THINNEST + FAINT;
  }

  /** Where the first of one of them is now. @param k which edge: 0 or 2, or 1 for its middle. @returns nothing if it is not in the air there */
  look(i: number, out: THREE.Vector3, k = 1) {
    const t = this.uNow.value - this.notes[i * NOTES + 6], e = i * FEELERS + k;
    if (t < 0 || this.uNow.value >= this.notes[i * NOTES + 7] || !this.how[e] || t >= this.ends[e]) return undefined;
    return this.place(i, k, t, out);
  }

  update(dt: number) {
    if (!this.until) return;
    const was = this.uNow.value, now = (this.uNow.value += dt), { notes: n, ends, how, shape, max } = this;
    if (now >= this.until) { this.clear(); return; }
    this.next = 0;
    if (!shape) return;
    let many = 0;
    for (let i = 0; i < max; i++) {
      const o = i * NOTES;
      if (n[o + 7] <= was) continue;
      many = i + 1;
      const t = now - n[o + 6], old = n[o + 11] !== shape.epoch;
      if (t < 0) continue;
      let news = false;
      for (let k = 0; k < FEELERS; k++) {
        const e = i * FEELERS + k;
        // The others are nowhere near it
        if (how[e] < 4) continue;
        const over = ends[e] <= t, at = this.place(i, k, Math.min(t, ends[e]), _n), ago = over ? ends[e] - t : 0;
        const deep = shape.free(at, 0.02, ago) > 0.01;
        if (!over && !deep) {
          // It goes on as it did, but may meet the car at another moment
          if (old) { this.foresee(i, k, at, flownAt(this.goes(i, k, _w), n[o + 8], t, _w), t, 0); news = true; }
          continue;
        }
        if (over && (how[e] & 3) === 2 && !deep) { how[e] = 2; continue; }
        how[e] = 0;
        ends[e] = Math.min(ends[e], t);
        news = true;
        if (shape.near(at, this.meets, ago) > 0.06) continue;
        const size = n[o + 9] + t * n[o + 13], dense = (n[o + 10] * n[o + 9]) / size, wet = (this.buffer.array as Float32Array)[i * FLOATS + 15];
        this.struck?.(at, size, dense, wet);
        if (k === 1) this.splash(at, flownAt(this.goes(i, k, _w), n[o + 8], ends[e], _w), size, dense, wet, i);
      }
      if (news) this.tell1(i);
      n[o + 11] = shape.epoch;
    }
    this.mesh.geometry.instanceCount = many;
  }

  /** Against the car it bursts, and what is left runs down in front of it */
  private splash(at: THREE.Vector3, v: THREE.Vector3, size: number, dense: number, wet: number, i: number) {
    if (dense < 0.12 || at.y < this.heightAt(at.x, at.z)) return;
    const { bits, tint } = this, { normal, velocity } = this.meets, packed = (this.buffer.array as Float32Array)[i * FLOATS + 12];
    v.addScaledVector(normal, -v.sub(velocity).dot(normal) * 1.12).multiplyScalar(0.4).add(velocity);
    at.addScaledVector(normal, 0.05);
    this.shape!.free(at, 0.02);
    bits.wet = wet;
    bits.ride.copy(velocity);
    bits.last.copy(v);
    bits.across = Math.random() * 9;
    tint.setRGB(Math.floor(packed / 65536) / 255, (Math.floor(packed / 256) % 256) / 255, (packed % 256) / 255);
    this.throw(at, v, Math.min(size, 0.12), dense * 0.4, tint.r ** 2, tint.g ** 2, tint.b ** 2, 0, bits);
  }

  flush() {
    this.mesh.visible = this.until > this.uNow.value;
    if (this.to < this.from) return;
    // What is out of the picture is not sent before it is seen again, and must not pile up until then
    const [waits] = this.buffer.updateRanges, end = Math.max(waits ? waits.start + waits.count : 0, (this.to + 1) * FLOATS), start = Math.min(waits ? waits.start : Infinity, this.from * FLOATS);
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(start, end - start);
    this.buffer.needsUpdate = true;
    this.from = Infinity;
    this.to = -1;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    (this.uniforms.uSlurry.value as THREE.Texture).dispose();
  }
}
