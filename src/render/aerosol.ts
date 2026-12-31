import type { Vector2, Vector3 } from 'three';
import { isF1Car } from '../physics/carSpec';
import { clamp, smoothstep } from '../physics/util';
import type { Vehicle } from '../physics/vehicle';
import { BOW, covers, dropOf, FILM, largest, shareOut, SIDE, terminal, TREAD, upwash, WAYS } from './tyreWater';

/**
 * Water torn so fine that it stays in the air: how much of it each part of a car makes, and what becomes of it behind the car.
 * Nothing here draws; `cloud.ts` does.
 *
 * Three things tear it off the road. The tyres, by the ways of `tyreWater.ts`. The floor: air that rushes through the gap under
 * the car lifts the film once it pushes harder than the skin of the water holds, and the tighter the car is sucked down the
 * faster that air is. Spray guards on the wheels of racing cars made no difference one could see for that reason (tests of the
 * FIA in 2023): most of it comes out of the diffuser. And the wake as a whole, which stirs up a little behind any body.
 */

/** A film on a road in the heaviest rain, m, as in physics/standing.ts */
const RAIN = 0.0012;
const AIR = 1.2;
const TENSION = 0.0728;
/** Pressure of the air against the hold of its own skin at which a film is torn into drops */
const LIFTS_OFF = 12;
/** Larger drops than this soon are back on the road, m */
const HANGS = 0.0006;
/** Share of the water off a tyre that bursts into drops of a fifth of the size as it hits the arch, the road or other drops */
const BURSTS = 0.2;

export interface Source {
  /** Fine water, kg/s, by where it comes from */
  tyres: number;
  floor: number;
  body: number;
  /** Area that all of it takes out of the light every second, m²/s: what one sees of it */
  cover: number;
  /** How fast its drops sink, m/s */
  sinks: number;
  /** Speed of the air under the car, m/s */
  under: number;
  /** How fast the air behind the car goes up, m/s, and how wide and high half of the plume is where it leaves the car, m */
  rises: number;
  wide: number;
  high: number;
}

export const createSource = (): Source => ({ tyres: 0, floor: 0, body: 0, cover: 0, sinks: 0.3, under: 0, rises: 0, wide: 0.6, high: 0.4 });

const flow = new Float64Array(WAYS);
const DRY = [0, 0, 0, 0];

/**
 * @param depth of the puddle under each wheel, m. Unknown for a car driven elsewhere, of which one only hears where it is and
 * how it goes: that one is taken to roll straight on @param wet 0..1
 */
export function aerosolOf(car: Vehicle, depth: ArrayLike<number> | undefined, wet: number, out: Source): Source {
  const { spec, wheels, damage } = car, { aero } = spec, speed = car.speed, open = isF1Car(spec);
  const pools = depth ?? DRY, rain = RAIN * wet * wet;
  out.tyres = out.floor = out.body = out.cover = out.under = 0;
  let falls = 0, met = 0;
  const add = (kg: number, size: number, bursts = 0) => {
    if (bursts) add(kg * bursts, size * 0.2);
    const area = covers(kg, size) * Math.min(1, (HANGS / size) ** 2);
    out.cover += area;
    falls += area * terminal(Math.min(size, HANGS));
    return kg;
  };
  for (let i = 0; i < 4; i++) {
    const w = wheels[i], { width } = w.axle.tire, { radius } = w.tire;
    if (damage.wheels[i].lost || (depth && (!w.onGround || w.load <= 0))) continue;
    const soft = !depth ? 1 : w.surface === 'grass' ? 0.4 : w.surface === 'dirt' ? 0.55 : 1;
    const film = pools[i] + rain * soft, spin = depth ? car.wheelSpeed(i) * radius : speed;
    met += film * 0.25;
    shareOut(film * (i > 1 && (!depth || Math.abs(car.forwardSpeed) > 0.7 * speed) ? 0.55 : 1), width, depth ? w.tire.grooves : (w.axle.tire.rain?.tread ?? w.tire.grooves), speed, spin, flow);
    // Under a wing some of it stays, runs together and drips off
    const out1 = open ? 1 : 0.75;
    const tread = dropOf(TREAD, spin, speed, radius, 0.35), wing = dropOf(SIDE, spin, speed, radius, 0.1);
    out.tyres += add(flow[FILM] * out1, dropOf(FILM, spin, speed, radius, 0.4), BURSTS) + add(flow[TREAD] * out1 * 0.6, tread, BURSTS) + add((flow[SIDE] + flow[BOW]) * 0.12, wing);
  }
  if (speed > 1 && met > 1e-5) {
    // Between the wheels, and thinner than a puddle: of deep water only the skin is within reach
    const film = Math.min(met, 0.004), strip = 2 * spec.front.halfTrack - spec.front.tire.width;
    const { floor } = aero, long = floor?.length ?? spec.front.z - spec.rear.z;
    const pressure = 0.5 * AIR * speed * speed, share = floor?.share ?? 0.5;
    // What pushes the car down is missing under it: the faster the air there
    const lift = depth ? car.aero.lift[0] + car.aero.lift[1] : pressure * (aero.liftAreaFront + aero.liftAreaRear);
    const down = floor ? Math.max(0, -lift) * share : 0;
    const gap = floor ? Math.max(0.01, depth ? (car.aero.height[0] + car.aero.height[1]) / 2 : floor.design[0]) : spec.cgHeight * 0.28;
    // Air that is dragged along with a floor far above the road brushes over the water less
    const near = Math.sqrt(Math.min(1, 0.05 / gap));
    out.under = speed * (0.6 + 0.4 * near) * Math.sqrt(1 + (1.6 * down) / Math.max(pressure * strip * long, 1));
    const lifts = (AIR * out.under * out.under * film) / TENSION / LIFTS_OFF;
    const torn = 0.4 * near * (1 - Math.exp(-Math.max(0, lifts - 1) / 8));
    out.floor = add(1000 * film * strip * speed * torn, largest(Math.max(out.under, 8)) * 0.85);
    // The air that the body drags behind it
    out.body = add(1000 * film * aero.dragArea * speed * 0.02 * (1 - Math.exp(-((speed / 30) ** 2))), largest(speed) * 0.5);
  }
  out.sinks = falls / Math.max(out.cover, 1e-6);
  const wings = !depth ? 1 : Math.min(1, (car.aero.share[0] + car.aero.share[1]) / 2);
  out.rises = upwash(speed, (aero.liftAreaFront + aero.liftAreaRear) * wings);
  // The whirls behind wings that push down stir a wider ring of air into it
  const roll = out.rises / Math.max(speed, 1);
  out.wide = (0.26 + 0.3 * Math.sqrt(aero.dragArea)) * (1 + 0.9 * roll);
  out.high = (0.2 + 0.24 * Math.sqrt(aero.dragArea)) * (1 + 0.35 * roll);
  return out;
}

/** Numbers of one stretch of the trail: x, ground, z, when | way x, z, speed of the car, m/s, of the air going up | area, m², half its length, width and height, m | wind before x, z, sinks, brown */
export const FLOATS = 16;

/** What a stretch of the trail is like some time after it was made */
export interface Stretch {
  x: number;
  /** Height of its middle over the road */
  y: number;
  z: number;
  long: number;
  wide: number;
  high: number;
  /** m² that are left of it */
  cover: number;
}

/**
 * The law of the trail, once more in `Trail.at`. A wake widens with the third root of the way; wings that push a car down push
 * the air behind it up, most of it within the first ten metres; and the air goes some way after the car. Later only the wind
 * spreads it, with the root of time, until it has rained out or is too thin to see.
 */
export const TRAIL_GLSL = /* glsl */ `
attribute vec4 trailFrom, trailWay, trailBody, trailWind;
uniform vec2 uTrailNow, uTrailWind;
/** @returns the middle, and what is left, m²; half of its length, width and height in size */
vec4 trailAt( out vec3 size ) {
	float age = uTrailNow.x - trailFrom.w, rush = trailWay.z, s = rush * max( age, 0.0 ), root = pow( 1.0 + s / 1.5, 0.3333 );
	float much = trailBody.x * ( 1.0 - smoothstep( uTrailNow.y * 0.45, uTrailNow.y, age ) ) * step( - 0.05, age );
	float still = sqrt( max( age, 0.0 ) );
	size = vec3( trailBody.y + 0.2 * still, trailBody.z * root + 0.22 * still, trailBody.w * pow( root, 0.85 ) + 0.12 * still );
	float lift = trailWay.w / max( rush, 1.0 );
	float y = trailBody.w * ( 0.55 + 0.5 * root ) + lift * ( 6.0 * ( 1.0 - exp( - s / 6.0 ) ) + 2.0 * ( 1.0 - exp( - s / 40.0 ) ) ) - 0.4 * trailWind.z * age;
	y = max( y, 0.4 * size.z );
	much *= exp( - age * ( 0.08 + trailWind.z / ( 2.0 * size.z + y + 0.5 ) ) );
	vec2 at = trailFrom.xz + trailWay.xy * ( 2.8 * ( root - 1.0 ) ) + ( uTrailWind - trailWind.xy );
	return vec4( at.x, trailFrom.y + y, at.y, much );
}`;

interface Track {
  slot: number;
  /** m and m² since the last stretch was finished */
  since: number;
  cover: number;
  x: number;
  z: number;
  at: number;
}

/** What is asked of a trail: how close together its stretches are, s, how long they last, s, and how many there can be */
export interface Lasting { step: number; life: number; max: number }

/** The way of each car, written down once for every metre or two: everything else follows from that and the time */
export class Trail {
  /** `FLOATS` for each stretch */
  readonly data: Float32Array;
  /** First and last stretch written since `sent` */
  readonly fresh = [Infinity, -1];
  /** Wind since the beginning, m */
  windX = 0;
  windZ = 0;
  now = 0;
  used = 0;
  readonly life: number;
  readonly max: number;
  /** s of the way of this car in one stretch */
  step: number;
  private next = 0;
  private until = -1;
  private tracks = new WeakMap<Vehicle, Track>();
  /** Whether a stretch comes from another car */
  private readonly theirs: Uint8Array;
  private readonly source = createSource();
  private readonly out: Stretch = { x: 0, y: 0, z: 0, long: 0, wide: 0, high: 0, cover: 0 };

  constructor({ step, life, max }: Lasting, private readonly heightAt: (x: number, z: number) => number) {
    this.step = step;
    this.life = life;
    this.max = max;
    this.data = new Float32Array(max * FLOATS);
    this.theirs = new Uint8Array(max);
  }

  get lively() { return this.now < this.until; }

  clear() {
    this.next = this.used = this.now = this.windX = this.windZ = 0;
    this.until = -1;
    this.fresh[0] = Infinity;
    this.fresh[1] = -1;
    this.tracks = new WeakMap();
  }

  update(dt: number, wind: Vector2) {
    if (this.until < 0) return;
    this.now += dt;
    this.windX += wind.x * dt;
    this.windZ += wind.y * dt;
    if (!this.lively) this.clear();
  }

  /**
   * One step of a car. @param depth of the puddle under each wheel, m, if known @param brown how muddy that water is, 0..1
   * @param others how many other cars there are, if it is one of them: they share the room
   */
  follow(car: Vehicle, dt: number, depth: ArrayLike<number> | undefined, wet: number, brown: number, others = 0) {
    if (dt <= 0) return;
    const source = aerosolOf(car, depth, wet, this.source);
    const { x: vx, z: vz } = car.velocity, speed = Math.hypot(vx, vz);
    let track = this.tracks.get(car);
    if (source.cover < 0.5) { if (track) track.slot = -1; return; }
    if (!track) this.tracks.set(car, (track = { slot: -1, since: 0, cover: 0, x: 0, z: 0, at: 0 }));
    const { x: qx, y: qy, z: qz, w: qw } = car.orientation;
    let ax = 2 * (qx * qz + qw * qy), az = 1 - 2 * (qx * qx + qy * qy);
    const flat = Math.hypot(ax, az) || 1;
    ax /= flat; az /= flat;
    const wx = speed > 0.5 ? vx / speed : ax, wz = speed > 0.5 ? vz / speed : az;
    // How much of the car's side leads: a car that slides sideways has a wider and shorter wake
    const aside = Math.abs(wx * az - wz * ax);
    const step = Math.max(others ? 2.4 : 1.2, speed * this.step * (others ? 1.5 + others * 0.3 : 1));
    // Long stretches reach out further to both sides of their middle
    const back = Math.max(0, step - 2.5) * 0.3 + (0.95 + (wx * ax + wz * az < 0 ? car.spec.front.z : -car.spec.rear.z)) * Math.sqrt(Math.max(0, 1 - aside * aside)) + 1.05 * aside;
    const x = car.position.x - wx * back, z = car.position.z - wz * back;
    const gone = Math.hypot(x - track.x, z - track.z);
    if (track.slot >= 0 && (gone > 3 + speed * dt * 3 || this.now - track.at > 0.3)) track.slot = -1;
    // On the spot it goes on by time
    const way = Math.max(speed, 1.5) * dt;
    if (track.slot < 0) { track.slot = this.take(others > 0); track.since = track.cover = 0; }
    track.x = x; track.z = z; track.at = this.now;
    // This car has already gone where it will be once the clock has moved on; others are heard of after that
    const rush = Math.max(speed, 2), now = this.now + (others ? 0 : dt);
    for (let left = way; left > 1e-6;) {
      const goes = Math.min(left, Math.max(step - track.since, 1e-6));
      track.since += goes;
      left -= goes;
      track.cover += (source.cover * dt * goes) / way;
      const behind = speed > 1.5 ? left + track.since / 2 : 0, cx = x - wx * behind, cz = z - wz * behind;
      const o = track.slot * FLOATS, d = this.data;
      d[o] = cx; d[o + 1] = this.heightAt(cx, cz); d[o + 2] = cz; d[o + 3] = now - (dt * left) / way - track.since / 2 / Math.max(speed, 1.5);
      d[o + 4] = wx; d[o + 5] = wz; d[o + 6] = rush; d[o + 7] = source.rises;
      d[o + 8] = track.cover;
      // No longer than what it stands for: neighbours still overlap to one even body, and it does not reach out ahead of the car
      d[o + 9] = Math.max(0.46 * track.since, 0.5); d[o + 10] = source.wide * (1 + 0.8 * aside); d[o + 11] = source.high;
      d[o + 12] = this.windX; d[o + 13] = this.windZ; d[o + 14] = source.sinks; d[o + 15] = brown;
      this.touch(track.slot);
      if (track.since >= step - 1e-5) { track.slot = this.take(others > 0); track.since = track.cover = 0; }
    }
    this.until = this.now + this.life;
  }

  private take(theirs: boolean) {
    const slot = this.next;
    this.next = (slot + 1) % this.max;
    this.used = Math.max(this.used, slot + 1);
    this.data.fill(0, slot * FLOATS, (slot + 1) * FLOATS);
    this.data[slot * FLOATS + 3] = this.now;
    this.theirs[slot] = theirs ? 1 : 0;
    this.touch(slot);
    return slot;
  }

  private touch(slot: number) {
    if (slot < this.fresh[0]) this.fresh[0] = slot;
    if (slot > this.fresh[1]) this.fresh[1] = slot;
  }

  /** `TRAIL_GLSL` on this side */
  at(slot: number): Stretch {
    const { data: d, out } = this, o = slot * FLOATS, age = Math.max(0, this.now - d[o + 3]), rush = d[o + 6], s = rush * age, root = Math.cbrt(1 + s / 1.5);
    const still = Math.sqrt(age), sinks = d[o + 14];
    out.long = d[o + 9] + 0.2 * still;
    out.wide = d[o + 10] * root + 0.22 * still;
    out.high = d[o + 11] * root ** 0.85 + 0.12 * still;
    const y = Math.max(0.4 * out.high, d[o + 11] * (0.55 + 0.5 * root) + (d[o + 7] / Math.max(rush, 1)) * (6 * (1 - Math.exp(-s / 6)) + 2 * (1 - Math.exp(-s / 40))) - 0.4 * sinks * age);
    out.cover = d[o + 8] * (1 - smoothstep(this.life * 0.45, this.life, age)) * Math.exp(-age * (0.08 + sinks / (2 * out.high + y + 0.5)));
    const drawn = 2.8 * (root - 1);
    out.x = d[o] + d[o + 4] * drawn + this.windX - d[o + 12];
    out.z = d[o + 2] + d[o + 5] * drawn + this.windZ - d[o + 13];
    out.y = y;
    return out;
  }

  /** Optical depth from one point to another: light that comes through is exp of minus that. @param foreign only what other cars threw up */
  between(a: Vector3, b: Vector3, foreign = false) {
    const { data: d } = this;
    const far = a.distanceTo(b) || 1e-6, dx = (b.x - a.x) / far, dy = (b.y - a.y) / far, dz = (b.z - a.z) / far;
    let sum = 0;
    for (let i = 0; i < this.used; i++) {
      const o = i * FLOATS;
      if (d[o + 8] <= 0 || (foreign && !this.theirs[i])) continue;
      const s = this.at(i);
      if (s.cover < 1e-3) continue;
      const wx = d[o + 4], wz = d[o + 5], px = a.x - s.x, py = a.y - d[o + 1] - s.y, pz = a.z - s.z;
      // As the stretch sees it, with all three of its sizes as 1
      const u0 = (px * wx + pz * wz) / s.long, v0 = (px * wz - pz * wx) / s.wide, w0 = py / s.high;
      const u1 = (dx * wx + dz * wz) / s.long, v1 = (dx * wz - dz * wx) / s.wide, w1 = dy / s.high;
      const k = Math.sqrt(u1 * u1 + v1 * v1 + w1 * w1), near = -(u0 * u1 + v0 * v1 + w0 * w1) / k;
      const off = u0 * u0 + v0 * v0 + w0 * w0 - near * near;
      if (off > 20) continue;
      sum += ((s.cover / (2 * Math.PI * s.long * s.wide * s.high * k)) * Math.exp(-off / 2) * (Math.tanh(0.8 * (far * k - near)) + Math.tanh(0.8 * near))) / 2;
    }
    return sum;
  }

  /** How thick it is at a point, 1/m */
  thick(p: Vector3, foreign = false) {
    const { data: d } = this;
    let sum = 0;
    for (let i = 0; i < this.used; i++) {
      const o = i * FLOATS;
      if (d[o + 8] <= 0 || (foreign && !this.theirs[i])) continue;
      const s = this.at(i), x = p.x - s.x, y = (p.y - d[o + 1] - s.y) / s.high, z = p.z - s.z;
      const u = (x * d[o + 4] + z * d[o + 5]) / s.long, v = (x * d[o + 5] - z * d[o + 4]) / s.wide, q = u * u + v * v + y * y;
      if (q < 20) sum += (s.cover / (15.75 * s.long * s.wide * s.high)) * Math.exp(-q / 2);
    }
    return sum;
  }
}

/** How brown the water of all wheels together is */
export const brownOf = (mud: ArrayLike<number>) => clamp((mud[0] + mud[1] + mud[2] + mud[3]) / 4, 0, 1);
