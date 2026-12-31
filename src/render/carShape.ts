import { Matrix4, Quaternion, Vector3, Vector4 } from 'three';
import type { Vehicle } from '../physics/vehicle';
import { BLOCKS, CAR_ARCHES, CAR_BLOCKS, CAR_GLASS, PLANES } from './carShapeData';
import { CALM, flownAt, flownTo, G, landing, LANDED, put, taken } from './flight';

/**
 * The car as small flying things meet it: solid blocks for the body with the wheel arches cut out, and four turning
 * cylinders. It follows crumpled bodywork, lost panels and wheels, the suspension and the steering.
 *
 * Whoever throws something and then leaves it alone has to know beforehand where the car will be. So the shape carries
 * a forecast: the way it goes on from here with the pedals and the steering held as they are. `epoch` grows whenever the car has
 * left the way that was foretold; whatever is still in the air must then be thrown again from where it is (`Flights`).
 *
 * In every picture: `follow` the car, `publish` for the shaders, then `Flights.update`, then throw new things. For each of
 * those `tread` for where it leaves and how fast, `fly` for what it meets and when, and `Flights.note` to be told if that
 * changes; when it has hit, `rebound` and `fly` again (the shower in tests/carShape.test.ts does all of it).
 */

/** What something has hit */
export const NOTHING = 0;
export const TYRE = 1;
export const ARCH = 2;
export const FLOOR = 3;
export const BODY = 4;
export const GLASS = 5;
export const GROUND = 6;

/** So long after something has left, s, the car has got hardly a finger's breadth off its way */
const PARTS = 0.06;

/** Filled in by every query, and used again by the next one with the same object. All in the world. */
export class Contact {
  part = NOTHING;
  /** Which wheel, or whose arch, or -1 */
  wheel = -1;
  /** When, s from now */
  t = 0;
  /** Distance to the surface, less than 0 inside */
  gap = Infinity;
  /** Middle of the thing as it touches */
  readonly point = new Vector3();
  /** Away from the surface */
  readonly normal = new Vector3(0, 1, 0);
  /** Of the surface itself: driving, turning and, on a tyre, rolling, m/s */
  readonly velocity = new Vector3();
  /** What hit it, just before, m/s; only from `fly` */
  readonly arrives = new Vector3();
  /** Whether it came near enough for a different way of the car to matter; only from `fly` */
  close = false;
  /** and whether it still does after `PARTS` */
  late = false;
}

/** The forecast: this often, s, and this many times */
const KNOT = 1 / 32;
const KNOTS = 49;
export const FORESEEN = KNOT * (KNOTS - 1);
/** For each of them: turn of the car (9), place (3), velocity (3), turning in car axes (3) */
const SLOTS = 18;
/** How far off its forecast the car may be, m, and how long one lasts, s */
const ASTRAY = 0.04;
const LASTS = 0.5;
/** and how much faster or slower than foretold it may be, m/s */
const JOLT = 2;
/** Changes of speed are felt with this delay, s: single jolts say nothing about the next half second */
const FEEL = 0.05;
/** Pitching and rolling on the springs die out this fast, s */
const SWAY = 0.12;

const ROW = PLANES * 4;
/** Edges between two planes are taken to be this round, m: it matters for the way things bounce, not for where */
const ROUND = 0.05;
/** Within this distance the nodes of the bodywork carry a plane along, m */
const HOLDS = 0.14;
/** A plane leaning this far to the side is moved by the left and the right side apart */
const LATERAL = 0.2;
/** What a tyre throws is clear of it after this, s */
const LETS_GO = 0.05;
/** What is further away from the box around the car, m, and goes on away from it, is done with */
const CLEAR = 0.1;
const TINY = 1e-9;

/** Shared by the shaders of everything that must stay out of the player's car. `CarShape.publish` writes them. */
export const CAR_SHAPE = {
  uCarPlanes: { value: new Float32Array(BLOCKS * PLANES * 4) },
  /** Two for each. Middle in x, which side only (0 both), half width; that is -1 without a block; which of its faces lead out, a bit each. Then its middle and half size in y and z */
  uCarBlocks: { value: new Float32Array(BLOCKS * 8).fill(-1) },
  /** Hub and radius, axle and half width of each wheel */
  uCarWheels: { value: new Float32Array(4 * 2 * 4) },
  /** Height, place along the car, radius, and distance of the inner wall, on the side its sign says; radius 0 without one */
  uCarArches: { value: new Float32Array(4 * 4) },
  /** From the world to the car */
  uCarPose: { value: new Matrix4().makeTranslation(0, -1e5, 0) },
  /** Place, and reach beyond which there is nothing; velocity; turning in world axes */
  uCarAt: { value: new Vector4(0, -1e5, 0, 0) },
  uCarGoes: { value: new Vector3() },
  uCarTurns: { value: new Vector3() },
};

/** `#include` it in front of a vertex shader and give that the uniforms of `CAR_SHAPE` */
export const CAR_SHAPE_GLSL = /* glsl */ `
#ifndef CAR_SHAPE_GLSL
#define CAR_SHAPE_GLSL
uniform vec4 uCarPlanes[ ${BLOCKS * PLANES} ], uCarBlocks[ ${BLOCKS * 2} ], uCarWheels[ 8 ], uCarArches[ 4 ], uCarAt;
uniform mat4 uCarPose;
uniform vec3 uCarGoes, uCarTurns;
/** Distance to the car, less than 0 inside it, hardly ever more than the true one. away: the way out, in the world */
float carDistance( vec3 world, out vec3 away ) {
	away = vec3( 0.0, 1.0, 0.0 );
	float far = distance( world, uCarAt.xyz ) - uCarAt.w;
	// Most things are nowhere near it
	if ( far > 0.5 ) return far;
	vec3 p = ( uCarPose * vec4( world, 1.0 ) ).xyz, wall = vec3( 0.0 ), way = vec3( 0.0, 1.0, 0.0 );
	float hollow = - 1e3, best = 1e3;
	for ( int i = 0; i < 4; i ++ ) {
		vec4 a = uCarArches[ i ];
		if ( a.z <= 0.0 ) continue;
		vec2 q = vec2( max( p.y - a.x, 0.0 ), p.z - a.y );
		float l = length( q ), side = sign( a.w ), deep = p.x * side - abs( a.w );
		if ( min( a.z - l, deep ) <= hollow ) continue;
		hollow = min( a.z - l, deep );
		wall = deep < a.z - l ? vec3( side, 0.0, 0.0 ) : vec3( 0.0, - q / max( l, 1e-4 ) );
	}
	for ( int b = 0; b < ${BLOCKS}; b ++ ) {
		vec4 k = uCarBlocks[ b * 2 ], box = uCarBlocks[ b * 2 + 1 ];
		if ( k.z < 0.0 ) continue;
		float x = p.x - k.x, side = k.y != 0.0 ? k.y : x < 0.0 ? - 1.0 : 1.0;
		vec3 q = vec3( x * side, p.yz ), beside = p.yzz - box.xyy;
		beside = vec3( max( q.x - k.z, 0.0 ), sign( beside.xy ) * max( abs( beside.xy ) - box.zw, 0.0 ) );
		float past = length( beside );
		if ( past > best ) continue;
		vec3 n = vec3( 0.0 );
		float d = abs( p.z - box.y ) - box.w, each[ ${PLANES} ];
		for ( int i = 0; i < ${PLANES}; i ++ ) {
			vec4 plane = uCarPlanes[ b * ${PLANES} + i ];
			each[ i ] = dot( plane.xyz, q ) - plane.w;
			d = max( d, each[ i ] );
		}
		// Beyond a sharp edge the planes alone say far too little
		float gap = past > 0.0 ? max( d, past ) : d;
		if ( d < 0.0 && hollow < 0.0 ) {
			// Inside: out through the nearest face that is not covered by another block, or into an arch
			float shut = - 1e3;
			int faces = int( k.w );
			for ( int i = 0; i < ${PLANES}; i ++ ) if ( ( faces >> i & 1 ) == 1 && each[ i ] > shut ) { shut = each[ i ]; n = uCarPlanes[ b * ${PLANES} + i ].xyz; }
			if ( best < 0.0 && max( shut, hollow ) <= best ) continue;
			best = min( max( shut, hollow ), - 1e-5 );
			way = shut > hollow ? vec3( n.x * side, n.yz ) : wall;
			continue;
		}
		if ( max( gap, hollow ) >= best ) continue;
		best = max( gap, hollow );
		if ( hollow > gap ) { way = wall; continue; }
		if ( gap > d ) { way = vec3( beside.x * side, beside.yz ); continue; }
		for ( int i = 0; i < ${PLANES}; i ++ ) {
			float w = max( each[ i ] - d + ${ROUND.toFixed(3)}, 0.0 );
			n += uCarPlanes[ b * ${PLANES} + i ].xyz * w * w;
		}
		way = vec3( n.x * side, n.yz );
	}
	for ( int i = 0; i < 8; i += 2 ) {
		vec4 hub = uCarWheels[ i ], axle = uCarWheels[ i + 1 ];
		if ( hub.w <= 0.0 ) continue;
		vec3 q = p - hub.xyz;
		float along = dot( q, axle.xyz );
		vec3 out1 = q - axle.xyz * along;
		float l = length( out1 ), r = l - hub.w, s = abs( along ) - axle.w;
		if ( max( r, s ) >= best ) continue;
		best = max( r, s );
		way = r > s ? out1 : axle.xyz * sign( along );
	}
	away = normalize( way * mat3( uCarPose ) );
	return best;
}
/** Moves a point out of the car, and room m clear of it: up to three times, as out of one block may be into the next. Returns how far in it was, or less than 0 */
float carClear( inout vec3 world, float room, out vec3 away ) {
	float inside = room - carDistance( world, away ), more = inside;
	for ( int i = 0; i < 3 && more > 0.005; i ++ ) {
		world += away * more;
		vec3 again;
		more = room - carDistance( world, again );
		if ( more > 0.005 ) away = again;
	}
	return inside;
}
/** How fast the car itself goes at a point of it, m/s */
vec3 carGoes( vec3 world ) { return uCarGoes + cross( uCarTurns, world - uCarAt.xyz ); }
#endif
`;

const _p = new Vector3();
const _q = new Vector3();

/** Which nodes of the bodywork move a plane, and how much each has to say: on the left, then on the right */
interface Held {
  nodes: Uint16Array;
  weights: Float32Array;
  /** It is hidden behind other blocks, and only moved once those are pushed in as far as here */
  hidden: boolean;
  /** and that leaves this much of them in front of it, m */
  room: number;
}

export class CarShape {
  /** Which forecast this is: it grows when the last one has proved wrong */
  epoch = 0;
  /** Everything there is lies within this of the centre of gravity, m */
  reach = 0;
  /** It has not got anywhere for a moment. A wreck that is wedged in never stops trembling, and what lies on it shall not mind. */
  stands = false;
  private readonly stood = new Vector3();
  private readonly stoodTurned = new Quaternion();
  private idle = 0;
  /** Planes of all blocks in car axes from the centre of gravity, four numbers each */
  private readonly planes: Float64Array;
  private readonly rest: Float64Array;
  /** For each block: middle in x, which side only, then its box: half width, y and z from and to */
  private readonly blocks: Float64Array;
  /** Another number whenever the car has got another shape: what has hit it before is no guide any more */
  shaped = 0;
  /** How far each wheel was pushed out of its place then, m */
  private readonly shoved = new Float64Array(4);
  private readonly alive: Uint8Array;
  /** Faces of each block that no other one covers, a bit each */
  private readonly exits: Uint8Array;
  private readonly held: Held[] = [];
  private readonly count: number;
  /** Hub (3), radius, axle (3), half width, height of the hub over the road, rolling rad/s, travel m/s, steering rad/s; radius 0 if it is gone */
  private readonly wheels = new Float64Array(4 * 12);
  private readonly steered = new Float64Array(4);
  /** Height, along, radius, inner wall, side */
  private readonly arches = new Float64Array(4 * 5);
  private readonly hasArches: boolean;
  /** Around everything: x, y and z from and to */
  private readonly box = new Float64Array(6);
  private readonly path = new Float64Array(KNOTS * SLOTS);
  /** Where the car is at some moment, as `path` has it */
  private readonly pose = new Float64Array(SLOTS);
  private readonly pose2 = new Float64Array(SLOTS);
  /** Where the car is now: hundreds of things ask for that in each picture */
  private readonly here = new Float64Array(SLOTS);
  /** What it is off its forecast by now */
  private readonly slip = new Float64Array(SLOTS);
  private since = Infinity;
  /** Faster than the car gets as long as this forecast lasts, m/s, and how hard it speeds up or turns, m/s² */
  private pace = 0;
  private jolt = 0;
  /** How far off the forecast its speed is by now, m/s, and how much more it may come to turn than it does, rad/s */
  private jar = 0;
  private swings = 0;
  private seen = -1;
  private lost = -1;
  /** What crushing has left of its length */
  private front = 9;
  private back = -9;
  private fresh = true;
  /** Last pace and how it changes: in car axes, and turning */
  private readonly push = new Vector3();
  private readonly turn = new Vector3();
  private readonly speed = new Vector3();
  private readonly spin = new Vector3();
  private readonly place = new Vector3();
  /** Result of `cast` and `measure`, in car axes */
  private share = 0;
  private nx = 0;
  private ny = 1;
  private nz = 0;
  private part = NOTHING;
  private wheel = -1;
  private deep = 0;

  constructor(readonly car: Vehicle) {
    const profile = car.spec.bodyProfile ?? 'a110';
    const { cgHeight } = car.spec;
    const all = CAR_BLOCKS[profile];
    this.count = all.length;
    this.planes = new Float64Array(this.count * ROW);
    this.blocks = new Float64Array(this.count * 7);
    this.alive = new Uint8Array(this.count);
    this.exits = new Uint8Array(this.count);
    all.forEach(({ planes }, b) => {
      for (let i = 0; i < PLANES; i++) {
        // Where there are fewer the first one is there again
        const [x, y, z, d] = planes[i] ?? planes[0], l = Math.hypot(x, y, z);
        this.planes.set([x / l, y / l, z / l, d / l - (y / l) * cgHeight], b * ROW + i * 4);
      }
    });
    this.rest = this.planes.slice();
    this.hasArches = CAR_ARCHES[profile].length > 0;
    for (let b = 0; b < this.count; b++) this.bound(b);
    this.stand(0);
    this.alive.fill(1);
    for (let b = 0; b < this.count; b++) this.exits[b] = this.open(b);
    for (let b = 0; b < this.count; b++) for (let i = 0; i < PLANES; i++) for (const side of [1, -1]) this.held.push(this.hold(b, i, side, !(this.exits[b] >> i & 1)));
    this.follow(car, 0);
  }

  /** The nodes of the bodywork around one face of a block */
  private hold(b: number, i: number, side: number, hidden: boolean): Held {
    const nodes: number[] = [], weights: number[] = [];
    const at = b * ROW + i * 4, lateral = Math.abs(this.rest[at]) > LATERAL;
    for (const n of this.car.bodywork.shellNodes) {
      if (n.wheel !== undefined || (lateral && n.rest.x * side < -0.05)) continue;
      const x = Math.abs(n.rest.x), ahead = this.rest[at] * x + this.rest[at + 1] * n.rest.y + this.rest[at + 2] * n.rest.z - this.rest[at + 3];
      let beside = 0;
      for (let k = 0; k < PLANES; k++) {
        const o = b * ROW + k * 4;
        if (k !== i) beside = Math.max(beside, this.rest[o] * x + this.rest[o + 1] * n.rest.y + this.rest[o + 2] * n.rest.z - this.rest[o + 3]);
      }
      const w = Math.max(0, 1 - beside / HOLDS) * (hidden ? +(ahead > 0) : Math.max(0, 1 - Math.abs(ahead) / HOLDS));
      if (w < 0.01) continue;
      nodes.push(n.index);
      weights.push(w);
    }
    const sum = weights.reduce((a, w) => a + w, 0);
    const between = nodes.reduce((a, n, k) => { const { rest } = this.car.bodywork.nodes[n]; return a + (weights[k] / sum) * (this.rest[at] * side * rest.x + this.rest[at + 1] * rest.y + this.rest[at + 2] * rest.z); }, 0) - this.rest[at + 3];
    return { nodes: Uint16Array.from(nodes), weights: Float32Array.from(weights, (w) => w / sum), hidden, room: Math.min(0.05, between) };
  }

  /** How far the bodywork has carried a face along its normal, m */
  private carried({ nodes, weights, hidden, room }: Held, x: number, y: number, z: number, d: number) {
    if (!nodes.length) return 0;
    const all = this.car.bodywork.nodes;
    let sum = 0;
    for (let k = 0; k < nodes.length; k++) {
      const { offset, rest } = all[nodes[k]];
      sum += weights[k] * (offset.x * x + offset.y * y + offset.z * z + (hidden ? rest.x * x + rest.y * y + rest.z * z : 0));
    }
    return hidden ? Math.min(0, sum - room - d) : sum;
  }

  /** The blocks as the bodywork is now, and without the panels that have come off */
  private press() {
    const { planes, rest, blocks, car, held } = this;
    const { parts } = car;
    const gone = (name: string) => { const i = parts.panels.findIndex((p) => p.name === name); return i >= 0 && parts.isLoose('panel', i); };
    const all = CAR_BLOCKS[car.spec.bodyProfile ?? 'a110'];
    // Nothing is left ahead of a crushed nose or behind a crushed tail
    let front = 0, back = 0, wasFront = 0, wasBack = 0;
    for (const { rest: { z }, offset } of car.bodywork.shellNodes) {
      front = Math.max(front, z + offset.z); wasFront = Math.max(wasFront, z);
      back = Math.min(back, z + offset.z); wasBack = Math.min(wasBack, z);
    }
    this.front = wasFront - front < 0.03 ? 9 : front + 0.03;
    this.back = back - wasBack < 0.03 ? -9 : back - 0.03;
    for (let b = 0; b < this.count; b++) {
      const { panel, sides, keeps, stump } = all[b];
      let left = 0, right = 0, most = 0, tip = b * ROW;
      for (let i = 0; i < PLANES; i++) {
        const at = b * ROW + i * 4, x = rest[at], y = rest[at + 1], z = rest[at + 2];
        const h = (b * PLANES + i) * 2, d = rest[at + 3];
        const l = this.carried(held[h], x, y, z, d), r = this.carried(held[h + 1], -x, y, z, d);
        planes[at] = x; planes[at + 1] = y; planes[at + 2] = z;
        planes[at + 3] = rest[at + 3] + (l + r) / 2;
        if (z > rest[tip + 2]) tip = at;
        // The plane that faces out to the side says how far each side has come in
        if (x > most) { most = x; left = l / x; right = r / x; }
      }
      const o = b * 7;
      let middle = (left - right) / 2, only = 0;
      const noLeft = sides !== undefined && gone(`left ${sides}`), noRight = sides !== undefined && gone(`right ${sides}`);
      if (noLeft !== noRight && keeps === undefined) only = noLeft ? -1 : 1;
      const off = panel !== undefined && gone(panel);
      if (off && stump !== undefined) {
        // Broken off there
        planes[tip] = planes[tip + 1] = 0;
        planes[tip + 2] = 1;
        planes[tip + 3] = Math.min(planes[tip + 3], stump);
      }
      this.alive[b] = +!((off && stump === undefined) || (noLeft && noRight && keeps === undefined));
      this.bound(b);
      if ((noLeft || noRight) && keeps !== undefined) {
        const wide = blocks[o + 2], l = noLeft ? keeps : wide, r = noRight ? keeps : wide;
        for (let i = 0; i < PLANES; i++) if (rest[b * ROW + i * 4] > LATERAL) planes[b * ROW + i * 4 + 3] -= rest[b * ROW + i * 4] * (wide - (l + r) / 2);
        middle += (l - r) / 2;
        this.bound(b);
      }
      blocks[o] = middle;
      blocks[o + 1] = only;
      if (blocks[o + 2] < 0 || blocks[o + 5] >= blocks[o + 6]) this.alive[b] = 0; // crushed to nothing
    }
    for (let b = 0; b < this.count; b++) if (this.alive[b]) this.exits[b] = this.open(b);
  }

  /** Which faces of a block are for the most part not covered by others */
  private open(b: number) {
    const { planes, blocks, corners } = this;
    const many = this.bound(b), middle = blocks[b * 7], side = blocks[b * 7 + 1] || 1;
    let bits = 0;
    for (let i = 0; i < PLANES; i++) {
      const o = b * ROW + i * 4, nx = planes[o], ny = planes[o + 1], nz = planes[o + 2];
      let n = 0, x = 0, y = 0, z = 0;
      const on = (c: number) => Math.abs(nx * corners[c] + ny * corners[c + 1] + nz * corners[c + 2] - planes[o + 3]) < 1e-4;
      for (let c = 0; c < many; c += 3) if (on(c)) { n++; x += corners[c]; y += corners[c + 1]; z += corners[c + 2]; }
      if (!n) continue;
      x /= n; y /= n; z /= n;
      // From its middle halfway to each of its corners, and a centimetre in front of it
      let free = 0;
      for (let c = 0; c < many; c += 3) if (on(c)) free += +!this.solid(middle + side * ((x + corners[c]) / 2 + nx * 0.01), (y + corners[c + 1]) / 2 + ny * 0.01, (z + corners[c + 2]) / 2 + nz * 0.01, 0);
      if (free * 2 > n) bits |= 1 << i;
    }
    return bits;
  }

  /** The box around a block, from its corners: wherever three planes meet and no other cuts it off. Leaves those in `corners`, and returns how many numbers that is */
  private bound(b: number) {
    const { planes, blocks, corners, sheets: s } = this;
    let many = 0;
    // The middle of the car is one more plane, as each half is looked at by itself
    for (let i = 0; i < ROW; i++) s[i] = planes[b * ROW + i];
    s[ROW] = -1;
    s[ROW + 1] = s[ROW + 2] = s[ROW + 3] = 0;
    let wide = -1, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i <= ROW; i += 4) for (let j = i + 4; j <= ROW; j += 4) for (let k = j + 4; k <= ROW; k += 4) {
      const cx = s[j + 1] * s[k + 2] - s[j + 2] * s[k + 1], cy = s[j + 2] * s[k] - s[j] * s[k + 2], cz = s[j] * s[k + 1] - s[j + 1] * s[k];
      const det = s[i] * cx + s[i + 1] * cy + s[i + 2] * cz;
      if (Math.abs(det) < 1e-5) continue;
      const u = s[i + 3] / det, v = s[j + 3] / det, w = s[k + 3] / det;
      const x = u * cx + v * (s[k + 1] * s[i + 2] - s[k + 2] * s[i + 1]) + w * (s[i + 1] * s[j + 2] - s[i + 2] * s[j + 1]);
      const y = u * cy + v * (s[k + 2] * s[i] - s[k] * s[i + 2]) + w * (s[i + 2] * s[j] - s[i] * s[j + 2]);
      const z = u * cz + v * (s[k] * s[i + 1] - s[k + 1] * s[i]) + w * (s[i] * s[j + 1] - s[i + 1] * s[j]);
      let fits = true;
      for (let q = 0; q <= ROW && fits; q += 4) fits = s[q] * x + s[q + 1] * y + s[q + 2] * z < s[q + 3] + 1e-6;
      if (!fits) continue;
      corners[many++] = x; corners[many++] = y; corners[many++] = z;
      wide = Math.max(wide, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      z0 = Math.min(z0, z); z1 = Math.max(z1, z);
    }
    const o = b * 7;
    blocks[o + 2] = wide; blocks[o + 3] = y0; blocks[o + 4] = y1; blocks[o + 5] = Math.max(z0, this.back); blocks[o + 6] = Math.min(z1, this.front);
    return many;
  }
  private readonly corners = new Float64Array(84 * 3);
  private readonly sheets = new Float64Array(ROW + 4);

  /**
   * Once in every picture, after the car has moved.
   * @param dt s since the last time
   * @param sink how far it stands in soft ground without the physics knowing, m: `CarModel.sink`
   */
  follow(car: Vehicle, dt: number, sink = 0) {
    const { box, wheels, blocks } = this;
    const loose = car.parts.loose.length;
    if (car.bodywork.version !== this.seen || loose !== this.lost) {
      this.seen = car.bodywork.version;
      this.lost = loose;
      this.press();
      this.fresh = true;
      this.shaped++;
    }
    this.stand(dt);
    box[0] = box[2] = box[4] = Infinity;
    box[1] = box[3] = box[5] = -Infinity;
    for (let b = 0; b < this.count; b++) {
      if (!this.alive[b]) continue;
      const o = b * 7, only = blocks[o + 1];
      this.widen(blocks[o] - (only > 0 ? 0 : blocks[o + 2]), blocks[o + 3], blocks[o + 5]);
      this.widen(blocks[o] + (only < 0 ? 0 : blocks[o + 2]), blocks[o + 4], blocks[o + 6]);
    }
    for (let o = 0; o < 48; o += 12) {
      const r = wheels[o + 3];
      if (!r) continue;
      this.widen(wheels[o] - wheels[o + 7] - 0.05, wheels[o + 1] - r, wheels[o + 2] - r);
      this.widen(wheels[o] + wheels[o + 7] + 0.05, wheels[o + 1] + r, wheels[o + 2] + r);
    }
    this.reach = Math.hypot(Math.max(-box[0], box[1]), Math.max(-box[2], box[3]), Math.max(-box[4], box[5]));
    this.feel(car, dt, sink);
    this.at(this.since, this.here);
  }

  private widen(x: number, y: number, z: number) {
    const { box } = this;
    if (x < box[0]) box[0] = x;
    if (x > box[1]) box[1] = x;
    if (y < box[2]) box[2] = y;
    if (y > box[3]) box[3] = y;
    if (z < box[4]) box[4] = z;
    if (z > box[5]) box[5] = z;
  }

  /** The wheels where the suspension and the steering have them */
  private stand(dt: number) {
    const { car, wheels, arches } = this;
    const { cgHeight, bodyProfile } = car.spec;
    const rooms = CAR_ARCHES[bodyProfile ?? 'a110'];
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i], harm = car.damage.wheels[i], o = i * 12;
      car.hubPosition(w, _p);
      const lean = -w.side * w.camber, c = Math.cos(lean);
      wheels[o] = _p.x; wheels[o + 1] = _p.y; wheels[o + 2] = _p.z;
      const wide = harm.lost ? 0 : harm.punctured && harm.carcass === 0 ? w.axle.tire.rimRadius : w.tire.radius, away = harm.offset.x + harm.offset.z;
      if (Math.abs(wide - wheels[o + 3]) > 0.01 || Math.abs(away - this.shoved[i]) > 0.01) {
        // Torn off, down on its rim, pushed back, or whole again
        this.shoved[i] = away;
        this.fresh = true;
        this.shaped++;
      }
      wheels[o + 3] = wide;
      // As CarModel turns the hub
      wheels[o + 4] = c * Math.cos(w.steerAngle);
      wheels[o + 5] = Math.sin(lean);
      wheels[o + 6] = -c * Math.sin(w.steerAngle);
      wheels[o + 7] = w.axle.tire.width / 2 + 0.008;
      wheels[o + 8] = w.onGround ? Math.max(0, _q.copy(_p).applyQuaternion(car.orientation).add(car.position).sub(w.contact).dot(w.normal)) : wheels[o + 3];
      wheels[o + 9] = car.wheelSpeed(i);
      wheels[o + 10] = w.travelRate;
      const steering = dt > 0 ? (w.steerAngle - this.steered[i]) / dt : 0;
      wheels[o + 11] = Math.abs(steering) < 12 ? steering : 0;
      this.steered[i] = w.steerAngle;
      if (!rooms.length) continue;
      // A wheel that is pushed back takes the bodywork behind it along
      const a = rooms[i >> 1], k = i * 5;
      arches[k] = a.y - cgHeight;
      arches[k + 1] = w.axle.z + harm.offset.z;
      arches[k + 2] = a.r;
      arches[k + 3] = a.inner + Math.min(0, w.side * harm.offset.x);
      arches[k + 4] = w.side;
    }
  }

  /** Feel how the car speeds up and turns, and see whether it still goes the way it was going to */
  private feel(car: Vehicle, dt: number, sink: number) {
    const { path, push, turn, speed, spin, place, pose } = this;
    const { x, y, z, w } = car.orientation;
    pose[0] = 1 - 2 * (y * y + z * z); pose[1] = 2 * (x * y + w * z); pose[2] = 2 * (x * z - w * y);
    pose[3] = 2 * (x * y - w * z); pose[4] = 1 - 2 * (x * x + z * z); pose[5] = 2 * (y * z + w * x);
    pose[6] = 2 * (x * z + w * y); pose[7] = 2 * (y * z - w * x); pose[8] = 1 - 2 * (x * x + y * y);
    pose[9] = car.position.x; pose[10] = car.position.y - sink; pose[11] = car.position.z;
    put(car.velocity, pose, 12);
    put(car.angularVelocity, pose, 15);
    const jumped = place.distanceToSquared(car.position) > (car.speed * dt * 1.5 + 0.5) ** 2;
    if (jumped) this.fresh = true;
    if (dt > 0 && !jumped) {
      const k = 1 - Math.exp(-dt / FEEL);
      _p.subVectors(car.velocity, speed).divideScalar(dt);
      const { x: a, y: b, z: c } = _p;
      _p.set(a * pose[0] + b * pose[1] + c * pose[2], a * pose[3] + b * pose[4] + c * pose[5], a * pose[6] + b * pose[7] + c * pose[8]);
      // Nothing but a crash is harder, and that is over at once
      if (_p.lengthSq() < 90 * 90) push.lerp(_p, k);
      _p.subVectors(car.angularVelocity, spin).divideScalar(dt);
      if (_p.lengthSq() < 60 * 60) turn.lerp(_p, k);
    } else if (jumped) {
      push.set(0, 0, 0);
      turn.set(0, 0, 0);
    }
    speed.copy(car.velocity);
    spin.copy(car.angularVelocity);
    // Half a centimetre, or as much at its ends by turning
    if (car.speed > 0.5 || this.stood.distanceToSquared(car.position) > 2.5e-5 || 1 - Math.abs(this.stoodTurned.dot(car.orientation)) > 5e-7) {
      this.stood.copy(car.position);
      this.stoodTurned.copy(car.orientation);
      this.idle = 0;
    } else this.idle += dt;
    this.stands = this.idle > 0.25;
    place.copy(car.position);
    this.since += dt;
    this.slip.fill(0);
    this.jar = 0;
    if (!this.fresh && this.since < LASTS) {
      // How far the ends of the car are from where they should be by now
      const { pose2 } = this;
      this.at(this.since, pose2);
      let off = 0;
      for (const end of [2, -2]) {
        off = Math.max(off, (pose[9] + pose[6] * end - pose2[9] - pose2[6] * end) ** 2 + (pose[10] + pose[7] * end - pose2[10] - pose2[7] * end) ** 2 + (pose[11] + pose[8] * end - pose2[11] - pose2[8] * end) ** 2);
      }
      const wild = (pose[12] - pose2[12]) ** 2 + (pose[13] - pose2[13]) ** 2 + (pose[14] - pose2[14]) ** 2;
      if (off < ASTRAY * ASTRAY && wild < JOLT * JOLT) {
        for (let c = 0; c < SLOTS; c++) this.slip[c] = pose[c] - pose2[c];
        this.jar = Math.sqrt(wild);
        return;
      }
    }
    this.fresh = false;
    this.pace = car.speed + 10;
    this.jolt = push.length();
    this.swings = Math.abs(turn.y) / 8;
    this.since = 0;
    this.epoch++;
    path.set(pose);
    this.foresee(car.wheels.some((wheel) => wheel.onGround));
  }

  /** Go on from the first knot: on the ground it speeds up, brakes and turns as it does now, in the air it falls and tumbles */
  private foresee(rolls: boolean) {
    const { path, push, turn } = this;
    const p = this.pose;
    for (let c = 0; c < SLOTS; c++) p[c] = path[c];
    const STEPS = 4, h = KNOT / STEPS, still = Math.exp(-h / SWAY);
    let halted = false;
    for (let n = 1; n < KNOTS; n++) {
      for (let s = 0; s < STEPS; s++) {
        let ax = 0, ay = rolls ? 0 : -9.81, az = 0;
        if (rolls && !halted) {
          // Along the car and across it, but not along its bouncing on the springs
          ax = p[0] * push.x + p[6] * push.z;
          ay = p[1] * push.x + p[7] * push.z;
          az = p[2] * push.x + p[8] * push.z;
        }
        const vx = p[12], vy = p[13], vz = p[14];
        p[12] += ax * h; p[13] += ay * h; p[14] += az * h;
        // Brakes stop a car and do not send it back. Its bobbing on the springs does not count
        const bobs = (p[3] * vx + p[4] * vy + p[5] * vz) * (p[3] * p[12] + p[4] * p[13] + p[5] * p[14]);
        if (rolls && !halted && p[12] * vx + p[13] * vy + p[14] * vz < bobs) {
          p[12] = p[13] = p[14] = p[15] = p[16] = p[17] = 0;
          halted = true;
        }
        p[9] += (vx + p[12]) * 0.5 * h; p[10] += (vy + p[13]) * 0.5 * h; p[11] += (vz + p[14]) * 0.5 * h;
        // The three axes turn about the car's own turning
        const wx = p[15] * h, wy = p[16] * h, wz = p[17] * h;
        for (let c = 0; c < 3; c++) {
          const x = p[c], y = p[c + 3], z = p[c + 6];
          p[c] = x + y * wz - z * wy;
          p[c + 3] = y + z * wx - x * wz;
          p[c + 6] = z + x * wy - y * wx;
        }
        this.square(p);
        if (rolls) {
          p[15] *= still;
          p[17] *= still;
          // Whatever turns it now eases off as the tyres answer
          if (!halted) p[16] += turn.y * h * Math.max(0, 1 - n * KNOT * 4);
        }
      }
      path.set(p, n * SLOTS);
    }
  }

  /** Make the three axes perpendicular again, and as long as they were */
  private square(p: Float64Array) {
    let l = 1 / Math.sqrt(p[6] ** 2 + p[7] ** 2 + p[8] ** 2);
    p[6] *= l; p[7] *= l; p[8] *= l;
    const d = p[3] * p[6] + p[4] * p[7] + p[5] * p[8];
    p[3] -= p[6] * d; p[4] -= p[7] * d; p[5] -= p[8] * d;
    l = 1 / Math.sqrt(p[3] ** 2 + p[4] ** 2 + p[5] ** 2);
    p[3] *= l; p[4] *= l; p[5] *= l;
    p[0] = p[4] * p[8] - p[5] * p[7]; p[1] = p[5] * p[6] - p[3] * p[8]; p[2] = p[3] * p[7] - p[4] * p[6];
  }

  /**
   * The car `t` s after the forecast was made, taken from where it really is by now. A little before that, and long after, it goes straight on.
   * @param slots 12 without how fast it is
   */
  private at(t: number, out: Float64Array, slots = SLOTS) {
    const { path, slip } = this;
    const k = t / KNOT, i = k < 0 ? 0 : k > KNOTS - 2 ? KNOTS - 2 : Math.floor(k), f = k - i;
    const a = i * SLOTS, b = a + SLOTS;
    const g = 1 - f;
    // Asked for thousands of times in a picture: written out six at a time
    for (let c = 0; c < slots; c += 6) {
      out[c] = path[a + c] * g + path[b + c] * f + slip[c];
      out[c + 1] = path[a + c + 1] * g + path[b + c + 1] * f + slip[c + 1];
      out[c + 2] = path[a + c + 2] * g + path[b + c + 2] * f + slip[c + 2];
      out[c + 3] = path[a + c + 3] * g + path[b + c + 3] * f + slip[c + 3];
      out[c + 4] = path[a + c + 4] * g + path[b + c + 4] * f + slip[c + 4];
      out[c + 5] = path[a + c + 5] * g + path[b + c + 5] * f + slip[c + 5];
    }
    return out;
  }

  /**
   * A straight way through the car, in car axes: the first place it goes in.
   * @param grow half the size of what flies there, m
   * @param skip which of the wheels cannot be hit, a bit each: what a tyre has just let go starts on it
   * @returns whether it hits, and `share`, normal, `part` and `wheel`
   */
  private cast(ax: number, ay: number, az: number, bx: number, by: number, bz: number, grow: number, skip: number) {
    const { box, blocks, planes, wheels, arches } = this;
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    if (Math.min(ax, bx) > box[1] + grow || Math.max(ax, bx) < box[0] - grow || Math.min(ay, by) > box[3] + grow || Math.max(ay, by) < box[2] - grow
      || Math.min(az, bz) > box[5] + grow || Math.max(az, bz) < box[4] - grow) return false;
    let best = 1, found = false, block = -1, room = -1, sign = 1, inside = false;
    this.wheel = -1;
    this.deep = 0;

    for (let i = 0; i < 4; i++) {
      const o = i * 12;
      if (!wheels[o + 3] || skip & (1 << i)) continue;
      const r = wheels[o + 3] + grow, h = wheels[o + 7] + grow;
      const px = ax - wheels[o], py = ay - wheels[o + 1], pz = az - wheels[o + 2];
      const ux = wheels[o + 4], uy = wheels[o + 5], uz = wheels[o + 6];
      const along = px * ux + py * uy + pz * uz, goes = dx * ux + dy * uy + dz * uz;
      const qx = px - ux * along, qy = py - uy * along, qz = pz - uz * along;
      const ex = dx - ux * goes, ey = dy - uy * goes, ez = dz - uz * goes;
      const A = ex * ex + ey * ey + ez * ez, B = qx * ex + qy * ey + qz * ez, C = qx * qx + qy * qy + qz * qz - r * r;
      let lo = -Infinity, hi = Infinity, cap = false;
      if (A > TINY) {
        const D = B * B - A * C;
        if (D <= 0) continue;
        const root = Math.sqrt(D);
        lo = (-B - root) / A;
        hi = (-B + root) / A;
      } else if (C > 0) continue;
      if (Math.abs(goes) > TINY) {
        const a = (-h - along) / goes, b = (h - along) / goes, from = Math.min(a, b);
        if (from > lo) { lo = from; cap = true; }
        hi = Math.min(hi, Math.max(a, b));
      } else if (Math.abs(along) > h) continue;
      if (hi <= 0 || lo >= hi || lo >= best) continue;
      if (lo < 0) {
        // Already in it: only a problem if it goes on inwards, and never more than it has come in at once
        const depth = r - Math.sqrt(C + r * r), side = h - Math.abs(along);
        const into = side < depth ? (along > 0 ? -goes : goes) : -B;
        if (into <= 0) continue;
        lo = 0;
        cap = side < depth;
        this.deep = Math.min(depth, side);
      } else this.deep = 0;
      best = lo;
      found = true;
      this.wheel = i;
      this.part = TYRE;
      if (cap) {
        const s = along + goes * lo > 0 ? 1 : -1;
        this.nx = ux * s; this.ny = uy * s; this.nz = uz * s;
      } else {
        const x = qx + ex * lo, y = qy + ey * lo, z = qz + ez * lo, l = 1 / Math.max(Math.sqrt(x * x + y * y + z * z), TINY);
        this.nx = x * l; this.ny = y * l; this.nz = z * l;
      }
    }

    // From when to when it is in one of the arches
    let ways = 0;
    const { from, till } = this;
    if (this.hasArches) for (let i = 0; i < 4; i++) {
      const o = i * 5, r = arches[o + 2] - grow, side = arches[o + 4], wall = arches[o + 3] + grow;
      from[i] = 1; till[i] = 0;
      if (Math.max(ax * side, bx * side) <= wall) continue;
      const y = ay - arches[o], z = az - arches[o + 1];
      if ((z > r && z + dz > r) || (z < -r && z + dz < -r)) continue;
      let lo = Infinity, hi = -Infinity;
      const A = dy * dy + dz * dz, B = y * dy + z * dz, C = y * y + z * z - r * r;
      if (A > TINY) {
        const D = B * B - A * C;
        if (D > 0) { const root = Math.sqrt(D); lo = (-B - root) / A; hi = (-B + root) / A; }
      } else if (C < 0) { lo = 0; hi = 1; }
      // And straight down from there
      let l = -Infinity, h = Infinity;
      if (Math.abs(dz) > TINY) { const a = (-r - z) / dz, b = (r - z) / dz; l = Math.min(a, b); h = Math.max(a, b); }
      if (Math.abs(dy) > TINY) { const a = -y / dy; if (dy > 0) h = Math.min(h, a); else l = Math.max(l, a); } else if (y > 0) h = -Infinity;
      if (l < h) { lo = Math.min(lo, l); hi = Math.max(hi, h); }
      const w = dx * side, x = ax * side - wall;
      if (Math.abs(w) > TINY) { const a = -x / w; if (w > 0) lo = Math.max(lo, a); else hi = Math.min(hi, a); }
      if (lo >= hi || hi <= 0 || lo >= 1) continue;
      from[i] = lo; till[i] = hi;
      ways++;
    }

    const cut = this.front < 9 || this.back > -9;
    // From where to where it goes, as thick as it is
    const downs = Math.min(ay, by) - grow, ups = Math.max(ay, by) + grow, backs = Math.min(az, bz) - grow, fronts = Math.max(az, bz) + grow;
    for (let b = 0; b < this.count; b++) {
      if (!this.alive[b]) continue;
      const o = b * 7;
      if (backs > blocks[o + 6] || fronts < blocks[o + 5] || downs > blocks[o + 4] || ups < blocks[o + 3]) continue;
      const x0 = ax - blocks[o], x1 = bx - blocks[o], wide = blocks[o + 2] + grow, only = blocks[o + 1];
      if (Math.min(x0, x1) > wide || Math.max(x0, x1) < -wide) continue;
      const across = x0 * x1 < 0 ? x0 / (x0 - x1) : 1;
      for (let half = 0; half < (across < 1 ? 2 : 1); half++) {
        let lo = half ? across : 0, hi = half ? 1 : across, face = -1;
        const start = lo, side = (half ? x1 : x0 !== 0 ? x0 : x1) < 0 ? -1 : 1;
        if (lo >= best || (only && side !== only)) continue;
        const x = x0 * side, ux = dx * side;
        for (let i = b * ROW, end = i + ROW; i < end; i += 4) {
          const off = planes[i] * x + planes[i + 1] * ay + planes[i + 2] * az - planes[i + 3] - grow;
          const goes = planes[i] * ux + planes[i + 1] * dy + planes[i + 2] * dz;
          if (goes < -TINY) {
            const s = -off / goes;
            if (s > lo) { lo = s; face = i; }
          } else if (goes > TINY) {
            const s = -off / goes;
            if (s < hi) hi = s;
          } else if (off > 0) hi = -1;
          if (lo >= hi) break;
        }
        if (lo < hi && cut) {
          const a = (blocks[o + 5] - grow - az) / dz, c = (blocks[o + 6] + grow - az) / dz, enter = Math.min(a, c);
          if (Math.abs(dz) > TINY) {
            if (enter > lo) { lo = enter; face = b * ROW + this.end(b, dz < 0); }
            hi = Math.min(hi, Math.max(a, c));
          }
        }
        if (lo >= hi || lo >= best || (face < 0 && start > 0)) continue;
        // Through an arch it gets as far as that goes
        let way = -1;
        if (ways) for (let again = 0; again < 2; again++) for (let i = 0; i < 4; i++) if (from[i] <= lo + 1e-6 && till[i] > lo) { lo = till[i]; way = i; }
        if (lo >= hi - 1e-9 || lo >= best) continue;
        if (way < 0 && face < 0) { inside = true; continue; }
        best = lo;
        found = true;
        block = way < 0 ? face : -1;
        room = way;
        sign = side;
        this.deep = 0;
      }
    }

    if (inside) {
      // It started in the middle of something: the nearest way out, unless it is on that already
      const { nx, ny, nz, part, wheel, deep } = this;
      if (this.measure(ax, ay, az, grow, 15) < 0 && dx * this.nx + dy * this.ny + dz * this.nz < 0) {
        this.share = 0;
        return true;
      }
      this.nx = nx; this.ny = ny; this.nz = nz;
      this.part = part;
      this.wheel = wheel;
      this.deep = deep;
    }
    if (!found) return false;
    this.share = best;
    const x = ax + dx * best, y = ay + dy * best, z = az + dz * best;
    if (block >= 0) {
      this.wheel = -1;
      const b = Math.floor(block / ROW);
      this.round(b, (x - blocks[b * 7]) * sign, y, z, sign);
      this.label(b, x, y, z);
    } else if (room >= 0) {
      this.part = ARCH;
      this.wheel = room;
      this.wall(room, x, y, z, grow);
    }
    return true;
  }

  /** The face of a block that looks most ahead, or back */
  private end(b: number, ahead: boolean) {
    const { planes } = this;
    let best = 0;
    for (let i = 4; i < ROW; i += 4) if (ahead ? planes[b * ROW + i + 2] > planes[b * ROW + best + 2] : planes[b * ROW + i + 2] < planes[b * ROW + best + 2]) best = i;
    return best;
  }
  private readonly from = new Float64Array(4);
  private readonly till = new Float64Array(4);

  /** Which way a block faces at a point of it: over the edges the planes blend */
  private round(b: number, x: number, y: number, z: number, side: number) {
    const { planes } = this;
    let most = -Infinity, nx = 0, ny = 0, nz = 0;
    const first = b * ROW, end = first + ROW;
    for (let i = first; i < end; i += 4) most = Math.max(most, planes[i] * x + planes[i + 1] * y + planes[i + 2] * z - planes[i + 3]);
    for (let i = first; i < end; i += 4) {
      const w = planes[i] * x + planes[i + 1] * y + planes[i + 2] * z - planes[i + 3] - most + ROUND;
      if (w <= 0) continue;
      nx += planes[i] * w * w; ny += planes[i + 1] * w * w; nz += planes[i + 2] * w * w;
    }
    const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
    this.nx = nx * l * side; this.ny = ny * l; this.nz = nz * l;
    return most;
  }

  /** The nearest wall of an arch, seen from inside it. Returns how far that is */
  private wall(i: number, x: number, y: number, z: number, grow = 0) {
    const { arches } = this;
    const o = i * 5, up = Math.max(0, y - arches[o]), along = z - arches[o + 1], l = Math.sqrt(up * up + along * along);
    const in1 = x * arches[o + 4] - arches[o + 3] - grow, out = arches[o + 2] - l - grow;
    if (in1 < out) { this.nx = arches[o + 4]; this.ny = this.nz = 0; } else { this.nx = 0; this.ny = -up / Math.max(l, TINY); this.nz = -along / Math.max(l, TINY); }
    return Math.min(in1, out);
  }

  /** What the body is made of there */
  private label(b: number, x: number, y: number, z: number) {
    const { spec } = this.car, profile = spec.bodyProfile ?? 'a110';
    this.part = BODY;
    if (this.ny < -0.7 && y < 0.35 - spec.cgHeight) this.part = FLOOR;
    else if (CAR_BLOCKS[profile][b].glass) {
      const { screen, rear, side } = CAR_GLASS[profile]!, up = y + spec.cgHeight;
      const beside = Math.abs(this.nx) > 0.6 && Math.abs(x) > 0.4;
      if (beside ? up > side[0] && up < side[1] && z < screen[1] && z > rear[0] : (z > screen[0] && z < screen[1]) || (z > rear[0] && z < rear[1])) this.part = GLASS;
    }
  }

  /**
   * Distance of a point in car axes from the surface, less than 0 inside, and the normal there or the nearest way out.
   * @param most nobody cares for anything further away than this from the surface, not counting `grow`: that much is the answer then
   */
  private measure(x: number, y: number, z: number, grow: number, skip = 0, most = Infinity) {
    const { blocks, planes, wheels, arches } = this;
    let best = most, room = -1, hollow = -Infinity;
    this.wheel = -1;
    this.part = NOTHING;
    // Most of what is asked about is nowhere near a block, and then its arches do not matter either
    let looked = !this.hasArches;
    let nearest = -1, side1 = 1, within = 0, beyond = false, bx = 0, by = 0, bz = 0;
    for (let b = 0; b < this.count; b++) {
      const o = b * 7;
      if (!this.alive[b]) continue;
      const ez = Math.max(0, blocks[o + 5] - z, z - blocks[o + 6]), ey = Math.max(0, blocks[o + 3] - y, y - blocks[o + 4]);
      // Most of them are far in front of it or behind it
      if (ez > best || ey > best) continue;
      const side = blocks[o + 1] || (x < blocks[o] ? -1 : 1), u = (x - blocks[o]) * side, ex = Math.max(0, u - blocks[o + 2]);
      const past = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (past > best) continue;
      if (!looked) {
        looked = true;
        for (let i = 0; i < 4; i++) {
          const a = i * 5, up = Math.max(0, y - arches[a]), along = z - arches[a + 1];
          const h = Math.min(arches[a + 2] - Math.sqrt(up * up + along * along), x * arches[a + 4] - arches[a + 3]);
          if (h > hollow) { hollow = h; room = i; }
        }
      }
      let d = Math.max(blocks[o + 5] - z, z - blocks[o + 6]);
      for (let i = b * ROW, end = i + ROW; i < end; i += 4) d = Math.max(d, planes[i] * u + planes[i + 1] * y + planes[i + 2] * z - planes[i + 3]);
      // Beyond a sharp edge the planes alone say far too little
      const edge = past > d && past > 0;
      if (edge) d = past;
      if (d < grow) within++;
      if (Math.max(d, hollow) < best) {
        best = Math.max(d, hollow);
        nearest = b;
        side1 = side;
        beyond = edge;
        if (edge) { bx = (ex * side) / past; by = (y < blocks[o + 3] ? -ey : ey) / past; bz = (z < blocks[o + 5] ? -ez : ez) / past; }
      }
    }
    if (nearest >= 0) {
      if (hollow > -grow && best <= hollow) {
        this.wall(room, x, y, z);
        this.part = ARCH;
        this.wheel = room;
      } else if (best < grow && within) {
        best = -this.escape(x, y, z, grow) + grow;
      } else {
        if (beyond) { this.nx = bx; this.ny = by; this.nz = bz; } else this.round(nearest, (x - blocks[nearest * 7]) * side1, y, z, side1);
        this.label(nearest, x, y, z);
      }
    }
    for (let i = 0; i < 4; i++) {
      const o = i * 12;
      if (!wheels[o + 3] || skip & (1 << i)) continue;
      const px = x - wheels[o], py = y - wheels[o + 1], pz = z - wheels[o + 2];
      const along = px * wheels[o + 4] + py * wheels[o + 5] + pz * wheels[o + 6];
      const qx = px - wheels[o + 4] * along, qy = py - wheels[o + 5] * along, qz = pz - wheels[o + 6] * along;
      const l = Math.sqrt(qx * qx + qy * qy + qz * qz), r = l - wheels[o + 3], s = Math.abs(along) - wheels[o + 7];
      if (Math.max(r, s) >= best) continue;
      best = Math.max(r, s);
      this.part = TYRE;
      this.wheel = i;
      if (r > s) { this.nx = qx / l; this.ny = qy / l; this.nz = qz / l; }
      else { const k = along < 0 ? -1 : 1; this.nx = wheels[o + 4] * k; this.ny = wheels[o + 5] * k; this.nz = wheels[o + 6] * k; }
    }
    this.deep = Math.max(0, grow - best);
    return best - grow;
  }

  /** The shortest straight way from inside the body to where no block is: into an arch counts. Returns its length, and sets the normal */
  private escape(x: number, y: number, z: number, grow: number) {
    const { blocks, planes, arches } = this;
    let best = Infinity, nx = 0, ny = 1, nz = 0, block = 0, room = -1;
    for (let b = 0; b < this.count; b++) {
      const o = b * 7;
      if (!this.alive[b] || z > blocks[o + 6] + grow || z < blocks[o + 5] - grow || y > blocks[o + 4] + grow || y < blocks[o + 3] - grow) continue;
      const side = blocks[o + 1] || (x < blocks[o] ? -1 : 1), u = (x - blocks[o]) * side;
      let d = Math.max(blocks[o + 5] - z, z - blocks[o + 6]);
      for (let i = b * ROW, end = i + ROW; i < end; i += 4) d = Math.max(d, planes[i] * u + planes[i + 1] * y + planes[i + 2] * z - planes[i + 3]);
      if (d >= grow) continue;
      for (let i = b * ROW, end = i + ROW; i < end; i += 4) {
        const far = grow + planes[i + 3] - (planes[i] * u + planes[i + 1] * y + planes[i + 2] * z);
        if (far >= best) continue;
        const px = planes[i] * side, py = planes[i + 1], pz = planes[i + 2], more = far + 0.001;
        if (this.solid(x + px * more, y + py * more, z + pz * more, grow)) continue;
        best = far; nx = px; ny = py; nz = pz; block = b;
      }
    }
    if (this.hasArches) for (let i = 0; i < 4; i++) {
      // Out through the wall into the arch
      const o = i * 5, up = Math.max(0, y - arches[o]), along = z - arches[o + 1], l = Math.sqrt(up * up + along * along);
      const wall = arches[o + 3] - x * arches[o + 4], round = l - arches[o + 2];
      const a = Math.max(0, wall + grow), b = Math.max(0, round + grow), far = Math.sqrt(a * a + b * b);
      if (far >= best) continue;
      best = far; room = i;
      if (far < TINY) {
        // Right on it
        this.wall(i, x, y, z);
        ({ nx, ny, nz } = this);
        continue;
      }
      nx = (arches[o + 4] * a) / far; ny = (-up / Math.max(l, TINY)) * (b / far); nz = (-along / Math.max(l, TINY)) * (b / far);
    }
    this.nx = nx; this.ny = ny; this.nz = nz;
    if (room >= 0) { this.part = ARCH; this.wheel = room; } else this.label(block, x + nx * best, y + ny * best, z + nz * best);
    return best === Infinity ? 0.3 : best;
  }

  private solid(x: number, y: number, z: number, grow: number) {
    const { blocks, planes, arches } = this;
    if (this.hasArches) for (let o = 0; o < 20; o += 5) {
      const up = Math.max(0, y - arches[o]), along = z - arches[o + 1];
      if (x * arches[o + 4] > arches[o + 3] + grow && up * up + along * along < (arches[o + 2] - grow) ** 2) return false;
    }
    for (let b = 0; b < this.count; b++) {
      if (!this.alive[b]) continue;
      const o = b * 7, side = blocks[o + 1] || (x < blocks[o] ? -1 : 1), u = (x - blocks[o]) * side;
      if (z < blocks[o + 5] - grow || z > blocks[o + 6] + grow) continue;
      let i = b * ROW;
      const end = i + ROW;
      while (i < end && planes[i] * u + planes[i + 1] * y + planes[i + 2] * z - planes[i + 3] < grow) i += 4;
      if (i === end) return true;
    }
    return false;
  }

  /** How fast the point at x, y, z of the car (or of one of its tyres) goes in the world */
  private goes(p: Float64Array, x: number, y: number, z: number, wheel: number, out: Vector3) {
    const wx = p[15], wy = p[16], wz = p[17];
    let vx = wy * z - wz * y, vy = wz * x - wx * z, vz = wx * y - wy * x;
    if (wheel >= 0) {
      const { wheels } = this;
      const o = wheel * 12, rx = x - wheels[o], ry = y - wheels[o + 1], rz = z - wheels[o + 2];
      const ux = wheels[o + 4] * wheels[o + 9], uy = wheels[o + 5] * wheels[o + 9] + wheels[o + 11], uz = wheels[o + 6] * wheels[o + 9];
      vx += uy * rz - uz * ry;
      vy += uz * rx - ux * rz + wheels[o + 10];
      vz += ux * ry - uy * rx;
    }
    return out.set(p[12] + p[0] * vx + p[3] * vy + p[6] * vz, p[13] + p[1] * vx + p[4] * vy + p[7] * vz, p[14] + p[2] * vx + p[5] * vy + p[8] * vz);
  }

  /** Write down what `cast` or `measure` has found */
  private tell(p: Float64Array, x: number, y: number, z: number, out: Contact) {
    const { nx, ny, nz } = this;
    out.part = this.part;
    out.wheel = this.wheel;
    out.point.set(p[9] + p[0] * x + p[3] * y + p[6] * z, p[10] + p[1] * x + p[4] * y + p[7] * z, p[11] + p[2] * x + p[5] * y + p[8] * z);
    out.normal.set(p[0] * nx + p[3] * ny + p[6] * nz, p[1] * nx + p[4] * ny + p[7] * nz, p[2] * nx + p[5] * ny + p[8] * nz);
    this.goes(p, x, y, z, this.part === TYRE ? this.wheel : -1, out.velocity);
  }

  /**
   * The first the car has to do with something that goes straight from `from` to `to` between two moments.
   * If it starts inside the car and goes further in, that is a hit at once, at the nearest point outside.
   * @param t0 when it starts and when it is there, s from now
   * @param size half its thickness, m
   * @param skip wheels to leave out, a bit each: what a tyre has just let go starts on it
   */
  hit(from: Vector3, to: Vector3, t0: number, t1: number, out: Contact, size = 0, skip = 0) {
    const { pose: p, pose2: q } = this;
    out.part = NOTHING;
    this.at(this.since + t0, p, 12);
    const far = this.reach + size + Math.sqrt((to.x - from.x) ** 2 + (to.y - from.y) ** 2 + (to.z - from.z) ** 2) + this.pace * (t1 - t0);
    if ((from.x - p[9]) ** 2 + (from.y - p[10]) ** 2 + (from.z - p[11]) ** 2 > far * far) return false;
    this.at(this.since + t1, q, 12);
    const x = from.x - p[9], y = from.y - p[10], z = from.z - p[11];
    const u = to.x - q[9], v = to.y - q[10], w = to.z - q[11];
    const ax = x * p[0] + y * p[1] + z * p[2], ay = x * p[3] + y * p[4] + z * p[5], az = x * p[6] + y * p[7] + z * p[8];
    const bx = u * q[0] + v * q[1] + w * q[2], by = u * q[3] + v * q[4] + w * q[5], bz = u * q[6] + v * q[7] + w * q[8];
    if (!this.cast(ax, ay, az, bx, by, bz, size, skip)) return false;
    this.pierced(ax, ay, az, bx, by, bz, t0, t1, out);
    return true;
  }

  /** Writes down where `cast` found that it goes in, on its way from a to b between two moments */
  private pierced(ax: number, ay: number, az: number, bx: number, by: number, bz: number, t0: number, t1: number, out: Contact) {
    const { share: s, deep } = this;
    out.t = t0 + (t1 - t0) * s;
    out.gap = -deep;
    // From the middle of the thing to the surface, and out of it if it was inside
    const p = this.at(this.since + out.t, this.pose);
    this.tell(p, ax + (bx - ax) * s + this.nx * deep, ay + (by - ay) * s + this.ny * deep, az + (bz - az) * s + this.nz * deep, out);
  }

  /**
   * Whether something beside, behind or ahead of the car gets away from it for good, as most of what it throws up does: no need
   * to follow it any further. Only yes if neither the car's braking and turning nor the air can bring them together again.
   * @param x and z where it is in car axes @param v how fast it goes @param wind and what the air makes of that in the end @param t s that count @param clear m it has to stay away
   */
  private leaves(p: Float64Array, x: number, z: number, v: Vector3, wind: { x: number; y: number; z: number }, t: number, clear: number) {
    const { box } = this;
    // What the car can do in that time: turn its ends towards it, and come after it
    const comes = this.reach * (Math.abs(p[15]) + Math.abs(p[16]) + Math.abs(p[17]) + this.swings) + this.jar + 0.5 * (20 + this.jolt) * t;
    for (let c = 0; c < 7; c += 6) {
      const at = c ? z : x, k = c ? 4 : 0, side = at > 0 ? 1 : -1;
      const far = at > 0 ? at - box[k + 1] : box[k] - at;
      if (far < CLEAR) continue;
      const nx = p[c] * side, ny = p[c + 1] * side, nz = p[c + 2] * side;
      const goes = Math.min(v.x * nx + v.z * nz, wind.x * nx + wind.z * nz) + Math.min(v.y * ny, wind.y * ny) - (p[12] * nx + p[13] * ny + p[14] * nz);
      if (far + (goes - comes) * t > clear) return true;
    }
    return false;
  }

  /** How far a point is from the car, less than 0 inside, and where the nearest surface is: `normal` is the way out. @param t s from now */
  near(at: Vector3, out: Contact, t = 0, skip = 0) {
    const p = t ? this.at(this.since + t, this.pose) : this.here;
    const x = at.x - p[9], y = at.y - p[10], z = at.z - p[11];
    const u = x * p[0] + y * p[1] + z * p[2], v = x * p[3] + y * p[4] + z * p[5], w = x * p[6] + y * p[7] + z * p[8];
    const d = this.measure(u, v, w, 0, skip);
    out.t = t;
    out.gap = d;
    this.tell(p, u - this.nx * d, v - this.ny * d, w - this.nz * d, out);
    return d;
  }

  /**
   * Take something out of the car that has got into it, as the car is seldom exactly where it was going to be.
   * @returns how far, m
   */
  free(at: Vector3, size = 0, t = 0, skip = 0) {
    const p = t ? this.at(this.since + t, this.pose, 12) : this.here, x = at.x - p[9], y = at.y - p[10], z = at.z - p[11];
    if (x * x + y * y + z * z > (this.reach + size) ** 2) return 0;
    // Nearly all that is asked about trails behind the car. The box knows nothing of steered wheels, so it gets some room.
    const { box } = this, w = x * p[6] + y * p[7] + z * p[8], v = x * p[3] + y * p[4] + z * p[5], u = x * p[0] + y * p[1] + z * p[2];
    if (w < box[4] - size - 0.15 || w > box[5] + size + 0.15 || v > box[3] + size + 0.1 || u < box[0] - size - 0.4 || u > box[1] + size + 0.4) return 0;
    const d = this.measure(u, v, w, size, skip, size);
    if (d >= 0) return 0;
    const { nx, ny, nz } = this, more = 1e-4 - d;
    at.set(at.x + (p[0] * nx + p[3] * ny + p[6] * nz) * more, at.y + (p[1] * nx + p[4] * ny + p[7] * nz) * more, at.z + (p[2] * nx + p[5] * ny + p[8] * nz) * more);
    return -d;
  }

  /**
   * Throw something: the first thing it meets of the car, going on as foreseen, and of the ground.
   * The way is the one ballistic.ts draws, see flight.ts.
   * @param air how fast the air slows it, 1/s
   * @param size half its thickness, m
   * @param after s from now until it leaves; less than 0 for something thrown since the last picture
   * @param skip the wheel that throws it, a bit each: it cannot hit that before it is clear of it
   * @param heightAt the ground, if that may stop it
   * @param until s after that it is gone, or comes down if whoever throws it knows when
   * @param wind where the air goes that slows it, m/s
   * @returns `out.part`: NOTHING, GROUND or what it hit; `out.t` is from now
   */
  fly(at: Vector3, v: Vector3, air: number, size: number, out: Contact, after = 0, skip = 0, heightAt?: (x: number, z: number) => number, until = 6, wind?: Vector3) {
    let end = until, lands = false;
    if (heightAt) {
      const down = landing(at, v, air, size, heightAt, wind);
      if (down <= until) { end = down; lands = true; }
    }
    // Where the car is at the beginning of a step, and at its end: that is the beginning of the next one
    let p = this.pose, q = this.pose2;
    out.close = out.late = false;
    const last = Math.min(end, FORESEEN - this.since - after), wx = wind ? wind.x : 0, wy = (wind ? wind.y : 0) - G / air, wz = wind ? wind.z : 0;
    const ends = wind ?? CALM;
    let t = 0, left = 1;
    if (t < last - 1e-4) this.at(this.since + after, p);
    let x = at.x - p[9], y = at.y - p[10], z = at.z - p[11];
    let ax = x * p[0] + y * p[1] + z * p[2], ay = x * p[3] + y * p[4] + z * p[5], az = x * p[6] + y * p[7] + z * p[8];
    while (t < last - 1e-4) {
      // Far away the steps are as long as it takes at least to get here, close to the car short enough for a bent way
      const gap = this.beside(ax, ay, az);
      _q.set(wx + (v.x - wx) * left, wy + (v.y - wy) * left, wz + (v.z - wz) * left);
      if (gap < 0.6) { out.close = true; if (t >= PARTS) out.late = true; }
      if (gap > CLEAR && this.leaves(p, ax, az, _q, ends, last - t, out.close ? CLEAR : 0.6)) break;
      const pace = Math.sqrt((_q.x - p[12]) ** 2 + (_q.y - p[13]) ** 2 + (_q.z - p[14]) ** 2);
      // Seen from the car its way is bent by weight, air and the car's turning: straight pieces that miss it by 4 mm at most
      const bent = Math.sqrt(0.032 / (10 + pace * (air + 2 * Math.abs(p[16])) + this.jolt));
      const step = Math.min(last - t, Math.max(bent, Math.min(gap / (pace + 8), 0.25))), then = t + step;
      left = Math.exp(-air * then);
      const share = (1 - left) / air;
      this.at(this.since + after + then, q);
      x = at.x + wx * then + (v.x - wx) * share - q[9]; y = at.y + wy * then + (v.y - wy) * share - q[10]; z = at.z + wz * then + (v.z - wz) * share - q[11];
      const bx = x * q[0] + y * q[1] + z * q[2], by = x * q[3] + y * q[4] + z * q[5], bz = x * q[6] + y * q[7] + z * q[8];
      if (gap < 0.3 + pace * step && this.cast(ax, ay, az, bx, by, bz, size, t < LETS_GO ? skip : 0)) {
        this.pierced(ax, ay, az, bx, by, bz, after + t, after + then, out);
        flownAt(v, air, out.t - after, out.arrives, wind);
        out.close = out.late = true;
        return out.part;
      }
      const w = p; p = q; q = w;
      ax = bx; ay = by; az = bz;
      t = then;
    }
    out.part = lands ? GROUND : NOTHING;
    out.wheel = -1;
    out.t = after + end;
    flownAt(v, air, end, out.arrives, wind);
    if (lands) {
      const { x, z, ground, slopeX, slopeZ } = LANDED;
      out.point.set(x, ground, z);
      out.normal.set(-slopeX, 1, -slopeZ).normalize();
    } else flownTo(at, v, air, end, out.point, wind);
    out.velocity.set(0, 0, 0);
    return out.part;
  }

  /**
   * A point of the tread and how fast it goes: whatever leaves a tyre starts with that. It has the speed of the car, its turning, pitching
   * and rolling, the hub's way up and down and the wheel's own turning in it, so a locked or a spinning wheel throws as it does.
   * @param round how far round from the road the tread has carried it, rad; more than 0 is up behind the wheel
   * @param across place on the tread, from -1 to 1 (the car's left)
   * @param t s from now; less than 0 since the last picture
   */
  tread(wheel: number, round: number, across: number, point: Vector3, velocity: Vector3, t = 0) {
    const { wheels } = this;
    const p = t ? this.at(this.since + t, this.pose) : this.here, o = wheel * 12, ux = wheels[o + 4], uy = wheels[o + 5], uz = wheels[o + 6];
    // Down in the plane of the wheel, and back
    const l = 1 / Math.sqrt(1 - uy * uy), dx = ux * uy * l, dy = (uy * uy - 1) * l, dz = uz * uy * l;
    const bx = uy * dz - uz * dy, by = uz * dx - ux * dz, bz = ux * dy - uy * dx;
    const c = Math.cos(round), s = Math.sin(round), half = (wheels[o + 7] - 0.008) * across;
    // Pressed flat where it stands
    const r = c > 0 ? Math.min(wheels[o + 3], wheels[o + 8] / c) : wheels[o + 3];
    const x = wheels[o] + ux * half + (dx * c + bx * s) * r, y = wheels[o + 1] + uy * half + (dy * c + by * s) * r, z = wheels[o + 2] + uz * half + (dz * c + bz * s) * r;
    point.set(p[9] + p[0] * x + p[3] * y + p[6] * z, p[10] + p[1] * x + p[4] * y + p[7] * z, p[11] + p[2] * x + p[5] * y + p[8] * z);
    // The rubber pressed flat runs through there no slower than round the rest of the wheel
    const more = wheels[o + 3] - r;
    return this.goes(p, x + (dx * c + bx * s) * more, y + (dy * c + by * s) * more, z + (dz * c + bz * s) * more, wheel, velocity);
  }

  /** How fast the car goes at a point in the world, or one of its wheels does. @param t s from now */
  velocityAt(at: Vector3, out: Vector3, wheel = -1, t = 0) {
    const p = t ? this.at(this.since + t, this.pose) : this.here, x = at.x - p[9], y = at.y - p[10], z = at.z - p[11];
    return this.goes(p, x * p[0] + y * p[1] + z * p[2], x * p[3] + y * p[4] + z * p[5], x * p[6] + y * p[7] + z * p[8], wheel, out);
  }

  /** From the world to the car, and back: for whatever sticks to it or runs down it. @param t s from now */
  aboard(at: Vector3, out: Vector3, t = 0) {
    const p = t ? this.at(this.since + t, this.pose) : this.here, x = at.x - p[9], y = at.y - p[10], z = at.z - p[11];
    return out.set(x * p[0] + y * p[1] + z * p[2], x * p[3] + y * p[4] + z * p[5], x * p[6] + y * p[7] + z * p[8]);
  }

  outside({ x, y, z }: Vector3, out: Vector3, t = 0) {
    const p = t ? this.at(this.since + t, this.pose) : this.here;
    return out.set(p[9] + p[0] * x + p[3] * y + p[6] * z, p[10] + p[1] * x + p[4] * y + p[7] * z, p[11] + p[2] * x + p[5] * y + p[8] * z);
  }

  /** Tell the shaders. Once in every picture, after `follow`. */
  publish(to = CAR_SHAPE) {
    const { blocks, planes, wheels, arches, pose } = this;
    const outer = to.uCarPlanes.value, k = to.uCarBlocks.value, w = to.uCarWheels.value, a = to.uCarArches.value;
    for (let b = 0; b < BLOCKS; b++) {
      const o = b * 7, at = b * 8;
      if (b >= this.count || !this.alive[b]) { k[at + 2] = -1; continue; }
      for (let c = 0; c < 3; c++) k[at + c] = blocks[o + c];
      k[at + 3] = this.exits[b];
      for (let c = 0; c < 2; c++) {
        k[at + 4 + c] = (blocks[o + 3 + c * 2] + blocks[o + 4 + c * 2]) / 2;
        k[at + 6 + c] = (blocks[o + 4 + c * 2] - blocks[o + 3 + c * 2]) / 2;
      }
      for (let i = b * ROW; i < b * ROW + ROW; i++) outer[i] = planes[i];
    }
    for (let i = 0; i < 4; i++) {
      for (let c = 0; c < 8; c++) w[i * 8 + c] = wheels[i * 12 + c];
      for (let c = 0; c < 3; c++) a[i * 4 + c] = arches[i * 5 + c];
      a[i * 4 + 3] = arches[i * 5 + 3] * arches[i * 5 + 4];
    }
    const p = this.at(this.since, pose);
    const x = p[9], y = p[10], z = p[11];
    to.uCarPose.value.set(
      p[0], p[1], p[2], -(p[0] * x + p[1] * y + p[2] * z),
      p[3], p[4], p[5], -(p[3] * x + p[4] * y + p[5] * z),
      p[6], p[7], p[8], -(p[6] * x + p[7] * y + p[8] * z),
      0, 0, 0, 1,
    );
    to.uCarAt.value.set(x, y, z, this.reach);
    to.uCarGoes.value.set(p[12], p[13], p[14]);
    to.uCarTurns.value.set(p[0] * p[15] + p[3] * p[16] + p[6] * p[17], p[1] * p[15] + p[4] * p[16] + p[7] * p[17], p[2] * p[15] + p[5] * p[16] + p[8] * p[17]);
  }

  /** Distance from the box around everything, in car axes */
  private beside(x: number, y: number, z: number) {
    const { box } = this;
    const a = Math.max(box[0] - x, x - box[1], 0), b = Math.max(box[2] - y, y - box[3], 0), c = Math.max(box[4] - z, z - box[5], 0);
    return Math.sqrt(a * a + b * b + c * c);
  }
}

/** For each: when it left, where, how fast, air, size, when it ends, the forecast that was good for, what it meets, and the wind */
const NOTES = 15;

/**
 * Remembers what was thrown near the car and flies by itself, as in ballistic.ts, until it has hit or landed. When the car leaves
 * the way that was foretold (it brakes, somebody steers), those still in the air are thrown again from where they are.
 */
export class Flights {
  private readonly notes: Float64Array;
  private clock = 0;
  private next = 0;
  private until = 0;
  /** The forecast that all of them are good for */
  private settled = -1;
  private readonly at = new Vector3();
  private readonly v = new Vector3();
  private readonly wind = new Vector3();
  private readonly contact = new Contact();
  /** s after which nobody cares any more */
  ends = 6;
  /** Whether those are left alone, too, that have been near the car only as they left */
  parts = false;

  /** @param each how many it looks at again in one picture at most: about 1 us each */
  constructor(private readonly shape: CarShape, private readonly max: number, private readonly heightAt?: (x: number, z: number) => number, private readonly each = 256) {
    this.notes = new Float64Array(max * NOTES);
  }

  /** Keep an eye on what `fly` has just been asked about, under the number the caller knows it by. Only what comes close to the car is worth it. */
  note(slot: number, from: Vector3, v: Vector3, air: number, size: number, { t, close: once, late, part }: Contact, after = 0, wind?: Vector3) {
    const { notes: n, clock } = this, close = this.parts ? late : once;
    const o = slot * NOTES;
    n[o + 9] = close ? clock + t : 0;
    if (!close) return;
    n[o] = clock + after;
    put(from, n, o + 1);
    put(v, n, o + 4);
    n[o + 7] = air; n[o + 8] = size; n[o + 10] = this.shape.epoch; n[o + 11] = part;
    n[o + 12] = wind?.x ?? 0; n[o + 13] = wind?.y ?? 0; n[o + 14] = wind?.z ?? 0;
    this.until = Math.max(this.until, clock + t);
  }

  /** @param again told of each that goes on differently: from here, at this speed, now, and what it meets */
  update(dt: number, again: (slot: number, at: Vector3, v: Vector3, meets: Contact) => void) {
    this.clock += dt;
    const { notes: n, shape, clock, max, at, v, contact, wind } = this;
    if (clock >= this.until || this.settled === shape.epoch) return;
    let left = this.each, all = true;
    for (let k = 0; k < max && left > 0; k++) {
      const slot = this.next, o = slot * NOTES;
      this.next = (this.next + 1) % max;
      if (n[o + 9] <= clock || n[o + 10] === shape.epoch) continue;
      if (n[o] > clock) { all = false; continue; }
      left--;
      const age = clock - n[o], air = n[o + 7], size = n[o + 8], due = n[o + 9];
      taken(at, n, o + 1);
      taken(v, n, o + 4);
      taken(wind, n, o + 12);
      flownTo(at, v, air, age, _p, wind);
      flownAt(v, air, age, v, wind);
      at.copy(_p);
      const was = n[o + 11], moved = shape.free(at, size) > 0;
      // Where it comes down has nothing to do with the car: only whether that is in its way before
      if ((was === NOTHING || was === GROUND) && !moved && shape.fly(at, v, air, size, contact, 0, 0, undefined, due - clock, wind) === NOTHING) {
        n[o + 10] = shape.epoch;
        if (!contact.close) n[o + 9] = 0;
        continue;
      }
      shape.fly(at, v, air, size, contact, 0, 0, this.heightAt, this.ends, wind);
      this.note(slot, at, v, air, size, contact, 0, wind);
      // The same as before, within a few milliseconds: leave it alone
      if (was === contact.part && Math.abs(clock + contact.t - due) < 0.004) continue;
      again(slot, at, v, contact);
    }
    if (all && left > 0) this.settled = shape.epoch;
  }

  /** Something else goes by this number now, that nobody need keep an eye on */
  forget(slot: number) { this.notes[slot * NOTES + 9] = 0; }

  clear() {
    this.notes.fill(0);
    this.settled = -1;
    this.clock = this.until = 0;
  }
}
