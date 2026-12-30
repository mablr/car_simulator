import * as THREE from 'three';
import { createGroundSample, type Ground } from '../physics/ground';
import type { Obstacle, ObstacleSet } from '../physics/obstacles';
import { clamp } from '../physics/util';
import type { Vehicle } from '../physics/vehicle';
import { CarShape, TYRE } from './carShape';
import { Curtain } from './curtain';
import { Earth, Thrown } from './earth';
import { BLADE, CLOD, LUMP, SOD, STONE } from './looseShapes';
import { createSoil, fineAt, GRAINS, type Makeup, makeupOf, stoneAt } from './soil';

const about = (spread: number) => (Math.random() - 0.5) * spread;
/** Normally distributed, about 0 */
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(6.283 * Math.random());
const DEG = Math.PI / 180;

/** Pieces a second that a wheel at full work throws up, and bunches of fine stuff */
const PIECES: Record<Makeup, number> = { track: 400, pebbles: 560, sand: 70, turf: 330 };
const BUNCHES = 260;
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
 */
export function leaves(car: Vehicle, shape: CarShape, i: number, held: number, squeezed: number, heavy: number, t: number, out: Leaves, sticks = 0) {
  const w = car.wheels[i], { radius } = w.tire, { at, v } = out;
  const rolls = car.wheelSpeed(i) * radius, back = Math.sign(rolls) || 1;
  _ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
  _side.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation);
  // Nearer than this the wedge between tyre and road is too narrow for it
  const fits = Math.acos(clamp(1 - (2.2 * heavy) / radius, -1, 1)) + 0.015;
  const wide = w.axle.tire.width / 2, luck = Math.random();
  let round: number, across = about(1.9);
  if (luck < held && Math.abs(rolls) > 1) {
    round = back * clamp((21 + 11 * sticks) * DEG * Math.exp(0.45 * gauss()), Math.max(fits, 5 * DEG), (55 + 60 * sticks) * DEG);
    shape.tread(i, round, across, at, v, t);
    // Some of it slips on the rubber before it goes
    v.multiplyScalar(0.62 + 0.38 * Math.sqrt(Math.random())).addScaledVector(_side, about(0.09) * Math.abs(rolls) + about(0.6));
  } else {
    // How the rubber drags over the ground there
    shape.tread(i, 0, 0, _drag, _slip, t);
    _slip.addScaledVector(w.normal, -_slip.dot(w.normal));
    const slides = _slip.length();
    const forth = slides > 0.3 ? _slip.dot(_ahead) / slides : -back;
    const beside = luck > 1 - squeezed;
    if (beside) {
      across = (Math.random() < 0.5 ? -1 : 1) * (1 + (heavy + 0.012) / wide);
      round = back * (0.1 + 0.25 * Math.random()) * (Math.random() < 0.6 ? 1 : -1);
    } else {
      round = (forth < 0 ? 1 : -1) * (fits + 0.2 * Math.random() ** 2);
      // Sliding across its way, it leaves beside the tyre
      const off = slides > 0.3 ? _slip.dot(_side) / slides : 0;
      if (Math.abs(off) > 0.7) { across = Math.sign(off) * (1 + (heavy + 0.012) / wide); round = about(0.5); }
    }
    shape.tread(i, round, across, at, v, t);
    const steep = Math.tan(clamp((beside ? 14 : forth > 0.5 ? 13 : 21) * DEG * Math.exp(0.45 * gauss()), 3 * DEG, 62 * DEG));
    const press = clamp(w.load / 3500, 0.2, 1.6);
    if (beside) {
      const out1 = (0.5 + 0.045 * Math.abs(rolls) + 0.1 * slides) * press * Math.exp(0.55 * gauss());
      v.copy(_side).multiplyScalar(Math.sign(across) * Math.min(out1, 14)).addScaledVector(_slip, 0.35 * Math.random()).addScaledVector(car.velocity, 0.06);
      v.addScaledVector(w.normal, 0.25 + Math.min(out1, 14) * steep);
    } else {
      const share = 0.28 + 0.62 * Math.random() ** 0.8, fast = share * slides;
      // It fans out a little
      const fan = 0.16 * gauss();
      v.copy(_slip).multiplyScalar(share);
      _drag.crossVectors(w.normal, v);
      v.addScaledVector(_drag, fan).addScaledVector(w.normal, 0.3 + 0.5 * Math.random() + fast * steep);
    }
  }
  // Its middle is that far off the rubber
  at.addScaledVector(_ahead, -Math.sin(round) * heavy).addScaledVector(w.normal, -Math.cos(round) * heavy);
}
const _ahead = new THREE.Vector3();
const _side = new THREE.Vector3();
const _slip = new THREE.Vector3();
const _drag = new THREE.Vector3();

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
const away = ({ position: p, reach }: Obstacle, x: number, z: number) => Math.hypot(p.x - x, p.z - z) - reach;

/** What the tyres tear out of the ground, and what becomes of it */
export class Churn {
  readonly earth: Earth;
  readonly curtain: Curtain;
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
  private readonly fine = new Float32Array(4);
  private readonly rolled = new Float32Array(8);
  /** For each wheel: s off the ground, and how full of earth its tread is, 0..1 */
  private readonly aloft = new Float32Array(4);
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
    this.earth = new Earth(max, ground, heightAt, fine);
    this.curtain = new Curtain(max >= 2048 ? 512 : 128, heightAt, fine);
    this.curtain.walls = this.earth.walls;
    this.plenty = max / 4096;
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
    this.fine.fill(0);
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
      if (!w.onGround || harm.lost || (harm.punctured && harm.carcass === 0)) { this.rolled[i * 2] = NaN; this.aloft[i] += dt; continue; }
      this.over(car, i);
      const isDirt = w.groundKind === 'dirt';
      if (!isDirt && w.groundKind !== 'grass' && w.surface !== 'grass') { this.aloft[i] = 0; this.shed(car, i, dt); continue; }
      this.tear(car, i, isDirt, dt);
    }
  }

  private tear(car: Vehicle, i: number, isDirt: boolean, dt: number) {
    const { due, fine, it, soil, earth, curtain, plenty, shape } = this, { wet } = car;
    const w = car.wheels[i], slide = w.tire.slideSpeed, press = clamp(w.load / 3400, 0.2, 1.5);
    const g = this.ground.sample(w.contact.x, w.contact.z, this.sample), made = makeupOf(this.ground, isDirt ? 'dirt' : 'grass', g.soil), grains = GRAINS[made];
    const loose = made === 'pebbles' || made === 'sand';
    // Tearing takes sliding and weight. Rolling only flicks up a stone now and then, more where all is loose.
    const torn = clamp((slide - 1.1) / 7, 0, 1);
    const flicked = (isDirt ? (loose ? 0.16 : 0.05) : 0) * clamp((car.speed - (loose ? 3 : 7)) / 22, 0, 1);
    // On soft ground the physics know how much is torn up: about 0.012 m³/s under a wheel that digs in
    const dug = Math.min((w.soil?.thrown ?? 0) / 0.012, 1.3);
    const work = Math.max((torn * (0.35 + 0.65 * torn) + flicked) * press, dug);
    // Out of the air it comes down like a foot: what was there goes out to the sides
    const stamps = this.aloft[i] > 0.12 ? clamp((w.load - 3000) / 9000, 0, 1) : 0;
    if (stamps || this.aloft[i] < 0.12 || w.load > 2000) this.aloft[i] = 0;
    // The tread fills up
    const { clings } = this;
    clings[i] += (0.3 + 0.7 * wet - clings[i]) * Math.min(1, dt * 0.12 * Math.abs(car.wheelSpeed(i) * w.tire.radius));
    if (work <= 0.004 && !stamps) { due[i] = fine[i] = 0; return; }
    // Lugs and wet earth hold on longer
    const rolls = Math.abs(car.wheelSpeed(i) * w.tire.radius);
    const held = clamp(0.24 + 0.4 * wet + 0.45 * (1 - torn), 0, 0.85) * clamp(rolls / 6, 0, 1);
    const squeezed = stamps ? 0.9 : clamp(0.12 + 0.12 * press, 0, 0.3) * (1 - held);
    fineAt(this.ground, made, w.contact.x, w.contact.z, soil);
    const { r, g: green, b } = soil.colour;
    // Wet earth sticks together: fewer pieces, and larger ones
    due[i] = Math.min(due[i] + (PIECES[made] * work * dt + 60 * stamps) * (1 - 0.45 * wet) * plenty, 60);
    for (; due[i] >= 1; due[i]--) {
      this.pick(made, wet, torn, r, green, b);
      const t = -Math.random() * dt;
      leaves(car, shape!, i, it.kind === STONE ? held * 0.8 : held, squeezed, it.size * 0.85, t, it, it.kind === STONE ? 0.25 * wet : 0.3 + 0.7 * wet);
      it.spin.set(about(2), about(2), about(2)).multiplyScalar(Math.min((0.5 * it.v.length()) / it.size, 70));
      earth.throw(it, t);
    }
    // Dry fine stuff, or what is left of it once wet: a brown slurry
    const grit = grains.fine * (1 - 0.5 * wet);
    if (grit * (work + stamps) < 0.02) return;
    fine[i] = Math.min(fine[i] + (BUNCHES * Math.sqrt(work) * dt + 24 * stamps) * grit * Math.sqrt(plenty), 24);
    for (; fine[i] >= 1; fine[i]--) {
      const t = -Math.random() * dt, shade = (0.72 + 0.4 * Math.random()) * (1 - 0.5 * wet) * 0.95;
      leaves(car, shape!, i, held * 0.6, squeezed, 0.024, t, it, 0.3 + 0.7 * wet);
      it.v.multiplyScalar(0.9);
      curtain.throw(it.at, it.v, 0.05 + 0.1 * Math.random() ** 2, clamp((0.35 + 0.65 * Math.random()) * (0.3 + 0.8 * Math.max(work, stamps)) * (loose ? 1.1 : 0.8), 0, 1), r * shade, green * shade, b * shade, t);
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
      case LUMP: it.size = sized(0.0085, 0.5, 0.003, 0.026); break;
      default: it.size = made === 'sand' ? sized(stone, spread, least, most) : sized(0.0095, 0.5, 0.0035, 0.028);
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
