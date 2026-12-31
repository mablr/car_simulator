import * as THREE from 'three';
import { createGroundSample, type Ground } from '../physics/ground';
import type { Obstacle, ObstacleSet } from '../physics/obstacles';
import { clamp } from '../physics/util';
import type { Vehicle } from '../physics/vehicle';
import { chance } from '../random';
import { CarShape, TYRE } from './carShape';
import { Curtain, Ribbon } from './curtain';
import { Earth, Thrown } from './earth';
import { BLADE, CLOD, LUMP, SOD, STONE } from './looseShapes';
import { NearGround } from './nearGround';
import { createSoil, fineAt, GRAINS, type Makeup, makeupOf, stoneAt } from './soil';

const about = (spread: number) => (Math.random() - 0.5) * spread;
/** Normally distributed, about 0 */
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(6.283 * Math.random());
const DEG = Math.PI / 180;
/** Shares of a power law, from the smallest to the largest */
const heavy = (least: number, most: number) => least * (1 - Math.random() * (1 - (least / most) ** 2.2)) ** (-1 / 2.2);

/**
 * What there is to be had of each ground, dry and soaked. `clings`: m of it that stay on a tread that rolls over it, to be flung off. `film`: m that lie loose or fluid on top
 * and are squeezed out from under it. `torn`: kg for each metre that a tyre slides under 3.4 kN. `lumps`: share of all this that flies in single pieces, and `each`, how much
 * one of them weighs, kg; the rest hangs together in ribbons.
 */
const YIELDS: Record<Makeup, Record<'clings' | 'film' | 'torn' | 'lumps' | 'each', readonly [number, number]>> = {
  track: { clings: [0.25e-3, 1.5e-3], film: [0.25e-3, 3e-3], torn: [0.9, 1.3], lumps: [0.28, 0.18], each: [0.0065, 0.0055] },
  // Washed stones: water changes little
  pebbles: { clings: [0.3e-3, 0.3e-3], film: [0.5e-3, 0.5e-3], torn: [1.5, 1.5], lumps: [0.4, 0.4], each: [0.0025, 0.0025] },
  sand: { clings: [0.2e-3, 0.3e-3], film: [0.5e-3, 0.4e-3], torn: [0.9, 1], lumps: [0.1, 0.2], each: [0.0014, 0.002] },
  turf: { clings: [0.015e-3, 1e-3], film: [0, 1.8e-3], torn: [0.45, 0.9], lumps: [0.6, 0.25], each: [0.0065, 0.0055] },
};
/** kg/m³ of loose earth */
const HEAVY = 1700;
/** No wheel throws more than this, kg/s */
const MOST = 44;
/** Nor more pieces a second than this: beyond it they are only counted, not seen */
const PIECES = 340;
/** Of washed stones each one is seen */
const STONES = 950;
/** Of earth spread evenly over a surface, kg/m² that hide most of it, dry and wet: crumbs of half a mm, and drops and strings of slurry */
const HIDES = [0.55, 0.95] as const;
const DIRTY = new THREE.Color(0x6b5a3e);

/** One bit of ground just torn loose: where it starts and how fast */
export interface Leaves {
  readonly at: THREE.Vector3;
  readonly v: THREE.Vector3;
}

/**
 * How ground leaves a tyre. Three ways, and a wheel does all of them at once:
 * - carried: held by the tread, it lets go somewhere behind the wheel with the speed the tread has there. Of a rolling tyre most
 *   does so 10 to 50 degrees round from the road.
 * - sheared: dragged along by the slip under the tyre, it leaves flat at a share of the sliding speed. Behind a spinning wheel that is the rooster
 *   tail, a locked one ploughs it out ahead, and one that slides sideways throws it off that way.
 * - squeezed out sideways from under the shoulder, low and along the axle.
 * @param heavy radius, m: that much room it needs between tyre and road
 * @param t s from now, less than 0
 * @param sticks how well it clings to the rubber, 0..1: dry stones are off as soon as they can, wet earth goes further round
 * @param soaked 0..1: slurry goes off sideways as water does out of a puddle, as fast as the wheel pushes into it
 * @param dice where all that is left to chance comes from
 */
export function leaves(car: Vehicle, shape: CarShape, i: number, held: number, squeezed: number, heavy: number, t: number, out: Leaves, sticks = 0, soaked = 0, dice: () => number = Math.random) {
  const about = (spread: number) => (dice() - 0.5) * spread, gauss = () => Math.sqrt(-2 * Math.log(1 - 0.9999 * dice())) * Math.cos(6.283 * dice());
  const w = car.wheels[i], { radius } = w.tire, { at, v } = out;
  const rolls = car.wheelSpeed(i) * radius, back = Math.sign(rolls) || 1;
  _ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
  _side.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation);
  // Nearer than this the wedge between tyre and road is too narrow for it
  const fits = Math.acos(clamp(1 - (2.2 * heavy) / radius, -1, 1)) + 0.015;
  const wide = w.axle.tire.width / 2, luck = dice();
  let round: number, across = about(1.9);
  if (luck < held && Math.abs(rolls) > 1) {
    round = back * clamp((21 + 11 * sticks) * DEG * Math.exp(0.45 * gauss()), Math.max(fits, 5 * DEG), (55 + 60 * sticks) * DEG);
    shape.tread(i, round, across, at, v, t);
    // Some of it slips on the rubber before it goes
    v.multiplyScalar(0.62 + 0.38 * Math.sqrt(dice())).addScaledVector(_side, (about(0.09) + soaked * (0.1 * across + about(0.12))) * Math.abs(rolls) + about(0.6));
  } else {
    // How the rubber drags over the ground there
    shape.tread(i, 0, 0, _drag, _slip, t);
    _slip.addScaledVector(w.normal, -_slip.dot(w.normal));
    const slides = _slip.length();
    const forth = slides > 0.3 ? _slip.dot(_ahead) / slides : -back;
    const beside = luck > 1 - squeezed;
    if (beside) {
      across = (dice() < 0.5 ? -1 : 1) * (1 + (heavy + 0.012) / wide);
      round = back * (0.1 + 0.25 * dice()) * (dice() < 0.6 ? 1 : -1);
    } else {
      round = (forth < 0 ? 1 : -1) * (fits + 0.2 * dice() ** 2);
      // Sliding across its way, it leaves beside the tyre
      const off = slides > 0.3 ? _slip.dot(_side) / slides : 0;
      if (Math.abs(off) > 0.7) { across = Math.sign(off) * (1 + (heavy + 0.012) / wide); round = about(0.5); }
    }
    shape.tread(i, round, across, at, v, t);
    // Pushed ahead of the tyre rather than dragged along behind its tread: what is slower than that is run over
    const pushed = !beside && (forth > 0.5 || Math.abs(across) > 1);
    const steep = Math.tan(clamp((beside ? 14 + 22 * soaked : forth > 0.5 ? 13 : pushed ? 19 : 21 + 6 * soaked) * DEG * Math.exp((0.45 - 0.1 * soaked) * gauss()), 3 * DEG, (pushed ? 46 : 62) * DEG));
    const press = clamp(w.load / 3500, 0.2, 1.6);
    if (beside) {
      const out1 = (0.5 + (0.045 + 0.205 * soaked) * Math.abs(rolls) + 0.1 * slides) * press ** (1 - 0.6 * soaked) * Math.exp((0.55 - 0.15 * soaked) * gauss());
      v.copy(_side).multiplyScalar(Math.sign(across) * Math.min(out1, 14)).addScaledVector(_slip, 0.35 * dice()).addScaledVector(car.velocity, 0.06);
      v.addScaledVector(w.normal, 0.25 + Math.min(out1, 14) * steep);
    } else {
      const share = pushed ? (forth > 0.5 ? 0.72 + 0.45 * dice() : 1 + 0.6 * dice()) : 0.28 + 0.62 * dice() ** 0.8, fast = share * slides;
      // It fans out a little
      const fan = 0.16 * gauss();
      // The steeper it goes up, the less far out: nothing leaves faster than it was pushed
      const flat = 1 / Math.sqrt(1 + steep * steep);
      v.copy(_slip).multiplyScalar(share * flat);
      _drag.crossVectors(w.normal, v);
      v.addScaledVector(_drag, fan).addScaledVector(w.normal, 0.3 + 0.5 * dice() + fast * steep * flat);
    }
  }
  // Its middle is that far off the rubber
  at.addScaledVector(_ahead, -Math.sin(round) * heavy).addScaledVector(w.normal, -Math.cos(round) * heavy);
}
const _ahead = new THREE.Vector3();
const _side = new THREE.Vector3();
const _slip = new THREE.Vector3();
const _drag = new THREE.Vector3();
const _v = new THREE.Vector3();

/** Ways that ribbons leave a tyre: flung off the tread, squeezed out to the left and to the right, and torn off or pushed ahead by the slip */
const FLUNG = 0, LEFT = 1, RIGHT = 2, TORN = 3;
const WAYS = [FLUNG, LEFT, RIGHT, TORN, FLUNG, FLUNG] as const;

/** One of the ribbons that hang on a wheel. Where and how it leaves changes little by little, so that one stretch goes on where the last one ends. */
class Strand {
  /** s until its next stretch is due, and how far along the pattern it has come */
  due = 0;
  along: number;
  /** Where it lies across the pattern, and how light it is: not two are alike */
  readonly across: number;
  readonly light: number;
  /** Chances for how it leaves at the start of the next stretch, and at its end, where the one after that starts */
  luck: Float32Array;
  then: Float32Array;
  /** @param way one of `WAYS` @param id no two begin alike */
  constructor(public way: number, id: number) {
    this.along = chance(id, 99) * 9;
    this.across = chance(id, 98) * 9;
    this.light = 0.86 + 0.28 * chance(id, 97);
    this.luck = Float32Array.from({ length: 4 }, (_, k) => chance(id, k));
    this.then = Float32Array.from(this.luck, (u, k) => u + (chance(id, k + 4) - u) * 0.3);
  }

  /** On by one stretch. @param far how much may change from one to the next */
  step(far: number) {
    const { luck, then } = this;
    this.luck = then;
    this.then = luck;
    for (let k = 0; k < luck.length; k++) {
      const u = then[k] + (Math.random() - 0.5) * far;
      luck[k] = u < 0 ? -u : u > 1 ? 2 - u : u;
    }
  }
}

/** One moment of a ribbon: where it leaves the tyre, and how fast its edges do, the lowest and the highest of it */
export interface Fan {
  readonly at: THREE.Vector3;
  readonly low: THREE.Vector3;
  readonly high: THREE.Vector3;
}

/**
 * How a sheet of slurry or a swarm of grains leaves a tyre at one moment, by the same laws as single pieces in `leaves`, but all that goes the same way at once.
 * @param way one of `WAYS` @param slot which of several of that way: -1 to the left, 0, 1 to the right
 * @param luck four chances
 * @param t s from now, less than 0
 */
export function fans(car: Vehicle, shape: CarShape, i: number, way: number, slot: number, soaked: number, luck: ArrayLike<number>, t: number, out: Fan) {
  const w = car.wheels[i], { radius } = w.tire, { at, low, high } = out, wide = w.axle.tire.width / 2;
  const rolls = car.wheelSpeed(i) * radius, back = Math.sign(rolls) || 1, press = clamp(w.load / 3500, 0.2, 1.6);
  _ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
  _side.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation);
  shape.tread(i, 0, 0, _drag, _slip, t);
  _slip.addScaledVector(w.normal, -_slip.dot(w.normal));
  const slides = _slip.length();
  if (way === FLUNG) {
    // From where the tread lifts off the ground to where it is all but empty: wet earth clings to it for longer
    // but not where it goes round so fast that it cannot hold on
    const from = 7 * DEG, to = (18 + 14 * soaked + 26 * luck[0]) * clamp(17 / Math.abs(rolls), 0.5, 1) * DEG, across = slot * 0.6 + 0.5 * (luck[1] - 0.5);
    const aside = (slot * 0.06 + (0.06 + 0.18 * soaked) * (luck[2] - 0.5)) * Math.abs(rolls);
    shape.tread(i, back * from, across, _drag, low, t);
    shape.tread(i, back * to, across, _drag, high, t);
    // All of it from where the steepest comes off: that would go into the tyre from any place below
    shape.tread(i, back * to, across, at, _drag, t);
    at.addScaledVector(w.normal, -0.02);
    // Some of it slips on the rubber before it goes, and what is left for last is flung out wider
    low.multiplyScalar(0.92).addScaledVector(_side, aside * 0.6);
    high.multiplyScalar(0.72 + 0.2 * luck[3]).addScaledVector(_side, aside * 1.6);
  } else if (way === TORN) {
    const forth = slides > 0.3 ? _slip.dot(_ahead) / slides : -back, off = slides > 0.3 ? _slip.dot(_side) / slides : 0;
    const beside = Math.abs(off) > 0.7, pushed = beside || forth > 0.5;
    // A heap pushed ahead stays low, behind a wheel that spins it goes up as steeply as the tail of the car lets it
    const steep = (beside ? 26 + 22 * luck[0] : forth > 0.5 ? 14 + 12 * luck[0] : 22 + 26 * luck[0]) * DEG;
    shape.tread(i, beside ? 0.6 * (luck[1] - 0.5) : (forth < 0 ? 1 : -1) * (0.3 + 0.7 * steep), beside ? Math.sign(off) * (1 + 0.02 / wide) : slot * 0.5 + 0.9 * (luck[1] - 0.5), at, _drag, t);
    const fast = slides * (pushed ? 1.2 + 0.5 * luck[3] : 0.86 + 0.28 * luck[3]);
    _drag.crossVectors(w.normal, _slip);
    low.copy(_slip).addScaledVector(_drag, slot * 0.1 + 0.3 * (luck[2] - 0.5));
    high.copy(low).setLength(fast * Math.cos(steep)).addScaledVector(w.normal, 0.4 + fast * Math.sin(steep));
    low.setLength(fast).addScaledVector(w.normal, 0.2 + fast * (pushed ? 0.05 : 0.12));
  } else {
    // Which way it goes out is that of the axle; the deeper in the wheel stands, the faster it has to get out of its way
    const out1 = way === LEFT ? 1 : -1, fast = Math.min((0.5 + (0.06 + 0.33 * soaked) * Math.abs(car.velocity.dot(_ahead)) + 0.12 * slides) * press ** 0.5 * (0.72 + 0.56 * luck[0]), 17), steep = (46 + 26 * luck[1]) * DEG;
    shape.tread(i, back * (0.05 + 0.3 * luck[2]), out1 * (1 + 0.02 / wide), at, _drag, t);
    at.addScaledVector(w.normal, 0.03);
    low.copy(_side).multiplyScalar(out1 * fast).addScaledVector(car.velocity, 0.06).addScaledVector(_slip, 0.15).addScaledVector(w.normal, 0.2 + 0.1 * fast);
    high.copy(_side).multiplyScalar(out1 * fast * Math.cos(steep)).addScaledVector(car.velocity, 0.1).addScaledVector(_slip, 0.15).addScaledVector(w.normal, 0.3 + fast * (0.9 + 0.35 * luck[3]) * Math.sin(steep));
  }
}

const WALLS = 8;
/** Of all that stands about, the few that are nearest: along a fence or between trees there are many more, in no order */
export function nearest(all: readonly Obstacle[], { x, z }: THREE.Vector3, out: Obstacle[]) {
  out.length = 0;
  for (const o of all) {
    // Twigs and leaves stop nothing
    if (o.matter === 'leaf') continue;
    const far = away(o, x, z);
    let k = out.length;
    if (k === WALLS) { if (away(out[k - 1], x, z) <= far) continue; k--; }
    for (; k > 0 && away(out[k - 1], x, z) > far; k--) out[k] = out[k - 1];
    out[k] = o;
  }
}
const smooth = (x: number) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };
const away = ({ position: p, reach }: Obstacle, x: number, z: number) => Math.hypot(p.x - x, p.z - z) - reach;

/** What the tyres tear out of the ground, and what becomes of it */
export class Churn {
  readonly earth: Earth;
  readonly curtain: Curtain;
  private readonly around: NearGround;
  /** Told where dry ground goes up in dust as something strikes it. @param much 0..1 */
  dust?: (at: THREE.Vector3, v: THREE.Vector3, much: number, colour: THREE.Color) => void;
  /** Told where wet earth stays on the car, in its own axes. @param wide m @param much 0..1 */
  stick?: (x: number, y: number, z: number, wide: number, much: number) => void;
  /** Told of stones that are heard as they strike the car. @param strength 0..1 @param light 0: a heavy one, 1: a small one */
  knock?: (strength: number, light: number) => void;
  private shape?: CarShape;
  private own = false;
  private readonly plenty: number;
  private readonly due = new Float32Array(4);
  private readonly strands: readonly (readonly Strand[])[];
  private readonly ribbon = new Ribbon();
  private readonly first: Fan = { at: new THREE.Vector3(), low: new THREE.Vector3(), high: new THREE.Vector3() };
  private readonly last: Fan = { at: new THREE.Vector3(), low: new THREE.Vector3(), high: new THREE.Vector3() };
  /** kg that went into ribbons so far */
  weight = 0;
  private readonly rolled = new Float32Array(8);
  /** For each wheel: s off the ground, m/s that it came down with, and how full of earth its tread is, 0..1 */
  private readonly aloft = new Float32Array(4);
  private readonly falls = new Float32Array(4);
  private readonly clings = new Float32Array(4);
  private readonly sample = createGroundSample();
  private readonly soil = createSoil();
  private readonly it = new Thrown();
  private readonly stone = new THREE.Color();
  private readonly pale = new THREE.Color();
  private readonly near: Obstacle[] = [];
  private since = 1;
  private readonly was = new THREE.Vector3();
  private puffs = 0;
  private splats = 0;
  private quiet = 0;

  /** @param max how many may be about at once */
  constructor(max: number, private readonly ground: Ground, heightAt: (x: number, z: number) => number, fine: boolean, private readonly obstacles?: ObstacleSet) {
    const near = this.around = new NearGround(heightAt), nearly = (x: number, z: number) => near.at(x, z);
    this.earth = new Earth(max, ground, heightAt, fine, nearly);
    this.curtain = new Curtain(max >= 2048 ? 640 : 192, nearly, fine);
    this.curtain.walls = this.earth.walls;
    this.plenty = max / 4096;
    this.strands = [0, 1, 2, 3].map((i) => WAYS.slice(0, max >= 2048 ? 6 : 4).map((way, k) => new Strand(way, i * 8 + k)));
    this.rolled.fill(NaN);
    this.earth.struck = (meets, kind, size, hard) => {
      if (kind === LUMP && this.stick && this.splats < 4) {
        this.splats++;
        const { x, y, z } = this.shape!.aboard(meets.point, _drag);
        this.stick(x, y, z, 0.03 + size * 5, clamp(size * 45, 0.12, 0.7));
      }
      // 0.1 J is about where it is heard over the tyres
      const work = 5500 * size * size * size * hard * hard;
      if (kind === STONE && meets.part !== TYRE && work > 0.1 && this.quiet <= 0) {
        this.quiet = 0.05 + 0.2 * Math.random();
        this.knock?.(clamp(0.06 + 0.3 * Math.sqrt(work), 0, 1), clamp(1.15 - size * 90, 0, 1));
      }
    };
    this.curtain.struck = (at, wide, dense, wet) => {
      if (!this.stick || wet < 0.3 || dense < 0.05 || this.splats >= 6) return;
      this.splats++;
      const { x, y, z } = this.shape!.aboard(at, _drag);
      this.stick(x, y, z, clamp(wide * 0.8, 0.08, 0.32), clamp(dense, 0.06, 0.5));
    };
    this.earth.landed = (at, v, _kind, size, hard, dry) => {
      // A few of the hardest are enough
      if (!dry || !this.dust || this.puffs >= 2 || hard < 1.8 || size < 0.0045 || Math.random() > 0.25 * size * hard * 40) return;
      this.puffs++;
      const g = ground.sample(at.x, at.z, this.sample);
      fineAt(ground, makeupOf(ground, g.kind, g.soil), at.x, at.z, this.soil);
      this.dust(at, v, clamp(size * hard * 9, 0.1, 1), this.soil.colour);
    };
  }

  /** Bounce off this one, which somebody else keeps up with the car */
  meet(shape: CarShape) {
    this.shape = this.earth.shape = this.curtain.shape = shape;
    this.own = false;
  }

  clear() {
    this.earth.clear();
    this.curtain.clear();
    this.due.fill(0);
    for (const all of this.strands) for (const s of all) s.due = 0;
    this.rolled.fill(NaN);
    this.aloft.fill(0);
    this.clings.fill(0);
  }

  /** Before `throw`: what is about flies on */
  update(car: Vehicle, dt: number) {
    if (!this.shape) {
      this.meet(new CarShape(car));
      this.own = true;
    } else if (this.own) this.shape.follow(car, dt);
    const { earth, curtain, near } = this;
    // Put down elsewhere, the car leaves all of it behind
    if (this.was.distanceTo(car.position) > 20 + car.speed * dt * 2) this.clear();
    this.was.copy(car.position);
    this.puffs = this.splats = 0;
    this.quiet -= dt;
    earth.wet = car.wet;
    this.around.follow(car.position.x, car.position.z);
    this.since += dt;
    if (this.obstacles && this.since > 0.1 && earth.airborne) {
      this.since = 0;
      this.obstacles.nearInto(car.position.x, car.position.z, 9, near);
      nearest(near, car.position, earth.walls);
    }
    earth.update(dt);
    curtain.update(dt);
  }

  /** What the tyres do in this step */
  throw(car: Vehicle, dt: number) {
    if (dt <= 0 || !this.shape) return;
    this.earth.around(car.position.x, car.position.z, 3 + car.speed * dt);
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i], harm = car.damage.wheels[i];
      if (!w.onGround || harm.lost || (harm.punctured && harm.carcass === 0)) { this.rolled[i * 2] = NaN; this.aloft[i] += dt; this.falls[i] = -car.velocity.y; continue; }
      this.over(car, i);
      const isDirt = w.groundKind === 'dirt';
      if (!isDirt && w.groundKind !== 'grass' && w.surface !== 'grass') { this.aloft[i] = 0; this.shed(car, i, dt); continue; }
      this.tear(car, i, isDirt, dt);
    }
  }

  private tear(car: Vehicle, i: number, isDirt: boolean, dt: number) {
    const { due, it, soil, earth, plenty, shape } = this;
    const w = car.wheels[i], slide = w.tire.slideSpeed, press = clamp(w.load / 3400, 0.2, 1.5), wide = w.axle.tire.width;
    const g = this.ground.sample(w.contact.x, w.contact.z, this.sample), made = makeupOf(this.ground, isDirt ? 'dirt' : 'grass', g.soil), of = YIELDS[made];
    // Where a pool stands the ground is soaked, whatever the rest of it is like
    const wet = Math.max(car.wet, clamp(car.puddle[i] / 0.005, 0, 1)), soaked = made === 'pebbles' ? 0 : smooth((wet - 0.12) / 0.4);
    const now = (what: keyof typeof of) => of[what][0] + (of[what][1] - of[what][0]) * soaked;
    const rolls = Math.abs(car.wheelSpeed(i) * w.tire.radius), sweeps = wide * HEAVY;
    // A tread holds on to it until it goes round fast enough
    const flung = now('clings') * sweeps * rolls * clamp((rolls - 2.5) / 9, 0, 1) * Math.sqrt(press);
    // Only going straight on does it press anything out to its sides
    const goes = Math.abs(car.velocity.dot(_ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation)));
    const squeezed = now('film') * sweeps * goes * clamp((goes - 2) / 9, 0, 1) * press;
    // Tearing takes sliding and weight. On soft ground the physics know how much comes up.
    const torn = clamp((slide - 1.1) / 7, 0, 1), tears = Math.max(now('torn') * torn * slide * press, slide > 1.1 ? (w.soil?.thrown ?? 0) * HEAVY : 0);
    // Out of the air it comes down like a foot: what was there goes out to the sides
    const stamps = this.aloft[i] > 0.12 ? clamp((this.falls[i] - 0.8) / 4.5, 0, 1) : 0;
    this.aloft[i] = 0;
    // The tread fills up
    const { clings } = this;
    clings[i] += (0.3 + 0.7 * wet - clings[i]) * Math.min(1, dt * 0.12 * rolls);
    const whole = flung + squeezed + tears, most = Math.min(1, MOST / whole);
    if (whole < 0.03 && !stamps) { due[i] = 0; return; }
    fineAt(this.ground, made, w.contact.x, w.contact.z, soil);
    const { r, g: green, b } = soil.colour, lumps = now('lumps');
    // A stone that is torn off is mostly dragged along first: it can get between the lugs then, too
    const held = clamp((flung + 0.35 * tears * clamp(rolls / 12, 0, 1)) / (whole + 1e-6), 0, 0.9), aside = stamps ? 0.9 : (squeezed + 0.1 * tears) / (whole + 1e-6);
    const pieces = Math.min((whole * most * lumps) / now('each'), made === 'pebbles' ? STONES * (0.35 + 0.65 * torn) : PIECES * (1 - 0.3 * soaked)) * dt + 70 * stamps * (made === 'track' ? 1 : 1.4);
    due[i] = Math.min(due[i] + pieces * plenty, 80);
    for (; due[i] >= 1; due[i]--) {
      this.pick(made, wet, torn, r, green, b);
      const t = -Math.random() * dt, stone = it.kind === STONE;
      leaves(car, shape!, i, stone ? held * 0.8 : held, (1 - held) * aside, it.size * 0.85, t, it, stone ? 0.25 * wet : 0.3 + 0.7 * wet, soaked * (stone ? 0.4 : 0.8));
      it.spin.set(about(2), about(2), about(2)).multiplyScalar(Math.min((0.5 * it.v.length()) / it.size, 70));
      earth.throw(it, t);
    }
    // Wet earth is dark. Full of air and with light coming through it, slurry is not quite as dark as the ground it was
    const shade = 0.95 - 0.45 * soaked, rest = most * (1 - lumps);
    const strands = this.strands[i], more = strands.length - 4;
    for (let k = 0; k < strands.length; k++) {
      // The last ones go where there is most of it
      const s = strands[k], many = 1 + ((s.way === TORN) === tears > flung ? more : 0);
      if (k > 3) s.way = tears > flung ? TORN : FLUNG;
      this.spin(car, i, s, many > 1 ? (k > 3 ? 2 * k - 9 : 0) : 0, (rest * (s.way === FLUNG ? flung / many : s.way === TORN ? tears / many : squeezed * ((s.way === LEFT) === w.side > 0 ? 0.85 : 0.15))), soaked, wide, r * shade, green * shade, b * shade, dt);
    }
    if (stamps) this.burst(car, i, stamps, soaked, r * shade, green * shade, b * shade);
  }

  /** On with one ribbon. @param flows kg/s @param slot which of several of its way */
  private spin(car: Vehicle, i: number, s: Strand, slot: number, flows: number, soaked: number, wide: number, r: number, g: number, b: number, dt: number) {
    if (flows < 0.05) { s.due = 0; return; }
    const { first, last, ribbon, curtain, shape } = this;
    ribbon.wet = soaked;
    ribbon.lone = false;
    ribbon.across = s.across;
    for (s.due -= dt; s.due <= 0;) {
      const t = Math.max(s.due, -dt);
      fans(car, shape!, i, s.way, slot, soaked, s.luck, t, first);
      fans(car, shape!, i, s.way, slot, soaked, s.then, t, last);
      s.step(0.5);
      _v.addVectors(first.low, first.high).multiplyScalar(0.5);
      ribbon.fan.subVectors(first.high, first.low).multiplyScalar(0.5);
      ribbon.last.addVectors(last.low, last.high).multiplyScalar(0.5);
      ribbon.fanLast.subVectors(last.high, last.low).multiplyScalar(0.5);
      ribbon.shift.subVectors(last.at, first.at);
      shape!.velocityAt(first.at, ribbon.ride, -1, t);
      // Seen from the wheel it goes that fast. Short enough to bend, long enough that a few do.
      const pace = Math.max(_v.distanceTo(ribbon.ride), 1), lasts = clamp(1.15 / pace, 0.055, 0.11) * (this.plenty < 0.5 ? 1.5 : 1);
      ribbon.during = lasts;
      ribbon.from = s.along;
      ribbon.to = s.along + (pace * lasts) / 0.85;
      const half = s.way === LEFT || s.way === RIGHT ? 0.07 : 0.4 * wide, dense = flows / (2 * half * pace * (HIDES[0] + (HIDES[1] - HIDES[0]) * soaked));
      if (curtain.throw(first.at, _v, half, Math.min(dense, 3.5), r * s.light, g * s.light, b * s.light, t, ribbon)) this.weight += flows * lasts;
      s.along = ribbon.to % 64;
      s.due += lasts;
    }
  }

  /** A wheel comes down: all round it the ground goes up in a crown */
  private burst(car: Vehicle, i: number, hard: number, soaked: number, r: number, g: number, b: number) {
    const { it, ribbon, curtain } = this, w = car.wheels[i], many = this.plenty < 0.5 ? 5 : 11, from = Math.random();
    const half = w.axle.tire.width / 2 + 0.03;
    _side.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation);
    _ahead.crossVectors(_side, w.normal);
    for (let k = 0; k < many; k++) {
      const a = ((k + from + 0.6 * Math.random()) / many) * 6.283, x = Math.cos(a), z = Math.sin(a), fast = (3 + 5.5 * hard) * (0.7 + 0.7 * Math.random()) * (1 + 0.3 * soaked);
      it.at.copy(w.contact).addScaledVector(_side, x * half).addScaledVector(_ahead, z * 0.16).addScaledVector(w.normal, 0.03);
      // More to the sides, where nothing is in its way; from flat to steep
      _v.set(0, 0, 0).addScaledVector(_side, x * fast).addScaledVector(_ahead, z * fast * 0.6);
      const steep = 0.55 + 0.4 * Math.random();
      it.v.copy(_v).multiplyScalar(0.75).addScaledVector(w.normal, fast * (0.08 + steep) * 0.5);
      ribbon.fan.copy(_v).multiplyScalar(-0.25).addScaledVector(w.normal, fast * (steep - 0.08) * 0.5);
      ribbon.fanLast.copy(ribbon.fan).multiplyScalar(0.8);
      ribbon.ride.copy(_v).multiplyScalar(0.2).addScaledVector(car.velocity, 0.45);
      it.v.addScaledVector(car.velocity, 0.45);
      ribbon.last.copy(it.v).sub(ribbon.ride).multiplyScalar(0.7).add(ribbon.ride);
      ribbon.shift.set(0, 0, 0);
      ribbon.lone = true;
      ribbon.across = Math.random() * 9;
      ribbon.during = 0.09;
      ribbon.wet = soaked;
      ribbon.from = Math.random() * 9;
      ribbon.to = ribbon.from + 0.35;
      const light = 0.86 + 0.28 * Math.random();
      if (curtain.throw(it.at, it.v, 0.14 + 0.1 * Math.random(), 1.6 + 3 * hard, r * light, g * light, b * light, 0, ribbon)) this.weight += 0.45 * hard;
    }
  }

  /** Back on the road the tread flings off what it has brought along: all but a tenth is gone after 50 m */
  private shed(car: Vehicle, i: number, dt: number) {
    const { clings, due, it, earth, shape } = this, w = car.wheels[i], rolls = Math.abs(car.wheelSpeed(i) * w.tire.radius);
    if (clings[i] < 0.03 || rolls < 2) { due[i] = 0; return; }
    due[i] = Math.min(due[i] + 150 * clings[i] * clamp(rolls / 14, 0.1, 1.6) * this.plenty * dt, 12);
    clings[i] *= Math.exp(-0.045 * rolls * dt);
    // What the last ground was made of is as good as gone: brown is brown
    const { r, g, b } = DIRTY;
    for (; due[i] >= 1; due[i]--) {
      this.pick('turf', car.wet, 0, r, g, b);
      if (it.kind === BLADE || it.kind === SOD) it.kind = car.wet > 0.3 ? LUMP : CLOD;
      it.size = clamp(it.size, 0.002, 0.009);
      const t = -Math.random() * dt;
      leaves(car, shape!, i, 1, 0, it.size * 0.85, t, it, 1);
      it.spin.set(about(2), about(2), about(2)).multiplyScalar(Math.min((0.5 * it.v.length()) / it.size, 70));
      earth.throw(it, t);
    }
  }

  /** What the next piece is: `it` */
  private pick(made: Makeup, wet: number, torn: number, r: number, g: number, b: number) {
    const { it } = this, { stone, spread, least, most } = GRAINS[made], luck = Math.random();
    const sized = (middle: number, wide: number, from: number, to: number) => clamp(middle * Math.exp(wide * gauss()), from, to);
    it.kind = STONE;
    if (made === 'track') { if (luck < 0.12 + 0.43 * wet) it.kind = wet > 0.35 ? LUMP : CLOD; }
    else if (made === 'sand') it.kind = CLOD;
    else if (made === 'turf') it.kind = luck < 0.3 ? BLADE : luck < 0.34 + 0.13 * torn ? SOD : luck < 0.93 ? (Math.random() < wet * 1.2 - 0.2 ? LUMP : CLOD) : STONE;
    it.round = made === 'pebbles' && Math.random() < 0.8;
    it.lies = 22 + 34 * Math.random();
    let shade = 0.75 + 0.45 * Math.random();
    switch (it.kind) {
      case STONE: {
        // Many small, few large
        it.size = sized(stone, spread, least, most);
        stoneAt(this.ground, made, Math.random(), this.stone);
        // Earth clings to it, and where wet it is darker
        this.stone.lerp(this.pale.setRGB(r, g, b), made === 'pebbles' ? 0.15 : 0.3);
        shade *= 1 - 0.45 * wet;
        it.r = this.stone.r * shade; it.g = this.stone.g * shade; it.b = this.stone.b * shade;
        return;
      }
      case BLADE:
        it.size = 0.02 + 0.035 * Math.random();
        // Fresh ones, and dry ones from below
        if (Math.random() < 0.75) { it.r = 0.09 * shade; it.g = 0.17 * shade; it.b = 0.035 * shade; } else { it.r = 0.32 * shade; it.g = 0.27 * shade; it.b = 0.12 * shade; }
        it.lies = 12 + 14 * Math.random();
        return;
      case SOD: it.size = sized(0.017, 0.35, 0.009, 0.034); break;
      // Few as large as a fist, very many as small as peas
      case LUMP: it.size = heavy(0.0045, 0.05); break;
      default: it.size = made === 'sand' ? sized(stone, spread, least, most) : heavy(0.005, 0.045);
    }
    shade *= (1 - 0.58 * wet) * 0.88;
    it.r = r * shade; it.g = g * shade; it.b = b * shade;
  }

  /** Stones that lie in the way of a wheel */
  private over(car: Vehicle, i: number) {
    const { rolled, earth, shape } = this, w = car.wheels[i], { x, z } = w.contact;
    const ox = rolled[i * 2], oz = rolled[i * 2 + 1], dx = x - ox, dz = z - oz, far = Math.hypot(dx, dz);
    if (far < 0.12) return;
    rolled[i * 2] = x; rolled[i * 2 + 1] = z;
    if (!(far < 4)) return;
    const soft = w.groundKind === 'grass' || w.groundKind === 'dirt', wide = w.axle.tire.width / 2 + 0.008;
    const slides = w.tire.slideSpeed;
    // In steps: from one picture to the next it may be half a metre further
    const steps = Math.ceil(far / 0.24);
    _side.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation);
    const sx = _side.x, sz = _side.z;
    for (let s = 1; s <= steps; s++) {
      earth.tread(ox + (dx * s) / steps, oz + (dz * s) / steps, -sz, sx, wide, soft, (_, at, across, it) => {
        // A tyre presses most of them into soft ground; of those on a road hardly any gets away but sideways
        if (soft && Math.random() > 0.25 + 0.05 * slides) return false;
        const way = across < 0 ? -1 : 1, fast = Math.min((0.5 + 0.05 * car.speed + 0.12 * slides) * Math.exp(0.5 * gauss()), 13);
        shape!.velocityAt(at, it.v).multiplyScalar(0.1);
        it.at.copy(at);
        it.at.x += sx * way * (wide - Math.abs(across) + it.size + 0.012);
        it.at.z += sz * way * (wide - Math.abs(across) + it.size + 0.012);
        it.v.x += sx * way * fast; it.v.z += sz * way * fast;
        it.v.y = fast * 0.24 * Math.exp(0.4 * gauss());
        it.spin.set(about(80), about(80), about(80));
        return true;
      });
    }
  }

  /** At the end of a step */
  flush() {
    this.earth.flush();
    this.curtain.flush();
  }
}
