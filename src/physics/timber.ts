import { Vector3 } from 'three';
import type { Ground } from './ground';
import { createGroundSample } from './ground';
import { Obstacle } from './obstacles';
import { clamp, G } from './util';

/** A straight piece of wood */
export interface Stick {
  /** Ends, from the centre of mass, in the axes the tree stood in */
  a: Vector3;
  b: Vector3;
  r: number;
  /** Which part of the tree it belongs to; what bears on a twig bears on its limb */
  limb: Limb | null;
  /** Ends in the world */
  A: Vector3;
  B: Vector3;
  /** Side of it the car is on, car axes */
  side: Vector3;
}

export interface Limb {
  part: number;
  /** Force at its tip that breaks it off, N */
  strength: number;
  mass: number;
  load: number;
  torn: boolean;
  /** Broken by the car, rather than by the fall */
  byCar: boolean;
}

/** Something it rests on */
interface Foot { at: Vector3; r: number; limb: Limb | null; grip: number }

export interface Wood { a: Vector3; b: Vector3; r: number; limb: Limb | null }

const _sample = createGroundSample();
const _v = new Vector3();
const _p = new Vector3();
const _n = new Vector3();
const _o = new Vector3();

/** A felled tree, or a limb that came off one: a rigid body made of sticks */
export class Timber extends Obstacle {
  readonly sticks: Stick[];
  readonly feet: Foot[];
  readonly limbs: Limb[];
  /** Centre of mass when it was made */
  readonly origin: Vector3;
  /** How it lay along itself */
  private readonly along: Vector3;
  private readonly axis = new Vector3();
  private readonly across: number;
  private readonly twist: number;
  /** Hardest landing since somebody last looked, m/s */
  knock = 0;
  /** Just made, perhaps with the car already in its place: the car then sets it clear */
  fresh = true;
  /** The car has run into it, or it onto the car, since somebody last looked */
  touched = false;
  /** Turns this way rather than balance on its foot, as an axis */
  readonly way = new Vector3();
  private age = 0;
  private still = 0;
  private sinceCar = 1;
  /** Roots that still hold */
  private anchor: { home: Vector3; foot: Vector3; hold: number; reach: number; pulled: number } | null = null;

  constructor(wood: Wood[], feet: Foot[], weights: { at: Vector3; mass: number }[], along: Vector3) {
    let mass = 0;
    const origin = new Vector3();
    for (const w of weights) { mass += w.mass; origin.addScaledVector(w.at, w.mass); }
    origin.divideScalar(mass);
    let reach = 0.3;
    for (const w of wood) reach = Math.max(reach, w.a.distanceTo(origin), w.b.distanceTo(origin));
    super({ kind: 'box', half: new Vector3().setScalar(reach / Math.sqrt(3)) }, origin, { mass });
    this.origin = origin;
    this.along = along.clone().normalize();
    // A mast is hard to turn end over end, easy to roll
    let end = 0, roll = 0;
    for (const w of weights) {
      _v.copy(w.at).sub(origin);
      const l = _v.dot(this.along);
      end += w.mass * l * l;
      roll += w.mass * Math.max(0, _v.lengthSq() - l * l);
    }
    this.across = Math.max(end + roll / 2, mass * 0.03);
    this.twist = Math.max(roll, this.across * 0.15);
    this.sticks = wood.map((w) => ({ a: w.a.clone().sub(origin), b: w.b.clone().sub(origin), r: w.r, limb: w.limb, A: new Vector3(), B: new Vector3(), side: new Vector3(0, 0, -1) }));
    this.feet = feet.map((f) => ({ ...f, at: f.at.clone().sub(origin) }));
    this.limbs = [...new Set(wood.map((w) => w.limb).filter((l): l is Limb => !!l))];
    this.follow();
  }

  /** Held by its roots at `foot` with this much force, until they are pulled out by `reach` */
  root(foot: Vector3, hold: number, reach: number) {
    this.anchor = { home: foot.clone(), foot: foot.clone().sub(this.origin), hold, reach, pulled: 0 };
  }

  /** Set it down this much further, roots and all */
  shift(way: Vector3, by: number) {
    this.position.addScaledVector(way, by);
    this.anchor?.home.addScaledVector(way, by);
    this.follow();
  }

  /** Bring the ends up to date */
  follow() {
    for (const s of this.sticks) {
      s.A.copy(s.a).applyQuaternion(this.rotation).add(this.position);
      s.B.copy(s.b).applyQuaternion(this.rotation).add(this.position);
    }
    this.axis.copy(this.along).applyQuaternion(this.rotation);
  }

  override pushScalar(fx: number, fy: number, fz: number, px: number, py: number, pz: number, dt: number) {
    this.sinceCar = 0;
    this.still = 0;
    this.awake = true;
    this.shove(fx * dt, fy * dt, fz * dt, px, py, pz);
  }

  /** An impulse, N s, at a point in the world */
  shove(jx: number, jy: number, jz: number, px: number, py: number, pz: number) {
    const { position: c, velocity: v, spin: w, axis: u, mass } = this;
    v.x += jx / mass;
    v.y += jy / mass;
    v.z += jz / mass;
    const rx = px - c.x, ry = py - c.y, rz = pz - c.z;
    const tx = ry * jz - rz * jy, ty = rz * jx - rx * jz, tz = rx * jy - ry * jx;
    const roll = (tx * u.x + ty * u.y + tz * u.z) * (1 / this.twist - 1 / this.across);
    w.x += tx / this.across + u.x * roll;
    w.y += ty / this.across + u.y * roll;
    w.z += tz / this.across + u.z * roll;
  }

  /** How readily a point of it moves along `n`, 1/kg */
  give(point: Vector3, n: Vector3) {
    const arm = _p.copy(point).sub(this.position).cross(n);
    const roll = arm.dot(this.axis) ** 2;
    return 1 / this.mass + (arm.lengthSq() - roll) / this.across + roll / this.twist;
  }

  /** Get a point of it moving at `v` */
  kick(point: Vector3, v: Vector3) {
    const speed = v.length();
    if (speed < 0.01) return;
    const j = 1 / this.give(point, _n.copy(v).divideScalar(speed));
    this.shove(v.x * j, v.y * j, v.z * j, point.x, point.y, point.z);
  }

  /** What bears on a limb, N. True while it holds. */
  bear(limb: Limb, force: number, byCar: boolean) {
    if (limb.torn) return false;
    limb.load = Math.max(limb.load, force);
    if (force > limb.strength) {
      limb.torn = true;
      limb.byCar = byCar;
      return false;
    }
    return true;
  }

  override step(ground: Ground, others: Obstacle[], dt: number) {
    if (!this.awake) return;
    this.age += dt;
    this.sinceCar += dt;
    if (this.age > 0.04) this.fresh = false;
    const { velocity, spin, position, mass } = this;
    velocity.y -= G * dt;
    let down = false;

    for (const f of this.feet) {
      if (f.limb?.torn) continue;
      _p.copy(f.at).applyQuaternion(this.rotation).add(position);
      const g = ground.sample(_p.x, _p.z, _sample);
      const depth = g.height + f.r - _p.y;
      if (depth > 0) {
        down = true;
        this.velocityAt(_p, _v);
        let push: number;
        if (f.limb) {
          // A limb gives like a spring, and then it gives way
          const k = f.limb.strength / 0.22;
          push = clamp(k * depth - k * 0.035 * _v.y, 0, k);
          if (!this.bear(f.limb, push, false)) continue;
        } else {
          push = clamp(mass * (900 * Math.min(depth, 0.3) - 16 * _v.y), 0, mass * 350);
          if (-_v.y > this.knock) this.knock = -_v.y;
        }
        const drag = (-f.grip * push) / Math.max(0.3, Math.hypot(_v.x, _v.z));
        this.shove(_v.x * drag * dt, push * dt, _v.z * drag * dt, _p.x, _p.y, _p.z);
      }
      if (f.limb) continue;
      for (const o of others) {
        if (o.broken) continue;
        const into = o.probeFrom(_p, position, _n);
        if (into <= 0) continue;
        this.velocityAt(_p, _v).sub(o.velocityAt(_p, _o));
        const light = Math.min(mass, o.mass);
        const mag = clamp(light * (700 * into - 14 * _v.dot(_n)), 0, light * 300) * dt;
        this.shove(_n.x * mag, _n.y * mag, _n.z * mag, _p.x, _p.y, _p.z);
        o.pushScalar(-_n.x * mag, -_n.y * mag, -_n.z * mag, _p.x, _p.y, _p.z, 1);
      }
    }

    const roots = this.anchor;
    if (roots) {
      _p.copy(roots.foot).applyQuaternion(this.rotation).add(position);
      // Soil gives for good: only the last few centimetres spring back
      _n.copy(_p).sub(roots.home).setY(0);
      const far = _n.length();
      const most = roots.hold / (mass * 6000);
      if (far > most) {
        roots.home.addScaledVector(_n, (far - most) / far);
        roots.pulled += far - most;
      }
      // They tear one after another as it tips
      const hold = roots.hold * Math.min(1 - roots.pulled / roots.reach, 1 - (1 - this.axis.y) / 0.3);
      if (hold <= 0) this.anchor = null;
      else {
        this.velocityAt(_p, _v);
        _n.copy(roots.home).sub(_p).multiplyScalar(mass * 6000).addScaledVector(_v, -mass * 60);
        _n.y = 0; // they keep it from sliding, not from tipping
        _n.clampLength(0, hold).multiplyScalar(dt);
        this.shove(_n.x, _n.y, _n.z, _p.x, _p.y, _p.z);
      }
    }

    const upright = this.axis.y > 0.8 && this.age < 12;
    if (upright && spin.dot(this.way) < 0.35) spin.addScaledVector(this.way, 1.6 * dt);
    spin.multiplyScalar(1 - (down ? 1.4 : 0.08) * dt).clampLength(0, 14);
    position.addScaledVector(velocity, dt);
    const q = this.rotation;
    const [ax, ay, az] = [spin.x * dt * 0.5, spin.y * dt * 0.5, spin.z * dt * 0.5];
    const { x, y, z, w } = q;
    q.set(x + ax * w + ay * z - az * y, y + ay * w + az * x - ax * z, z + az * w + ax * y - ay * x, w - ax * x - ay * y - az * z).normalize();
    this.follow();

    // Held up by a car it stays awake, so it comes down when the car leaves
    this.still = down && !upright && this.sinceCar > 0.4 && velocity.length() + spin.length() < 0.16 ? this.still + dt : 0;
    if (this.still > 0.5) {
      this.awake = false;
      velocity.set(0, 0, 0);
      spin.set(0, 0, 0);
    }
  }

  /** Other things ask this; what the car feels is worked out in Vehicle.collideTimber */
  override probe(point: Vector3, normal: Vector3): number {
    for (const s of this.sticks) {
      if (s.limb?.torn) continue;
      _v.copy(s.B).sub(s.A);
      const t = clamp(_p.copy(point).sub(s.A).dot(_v) / (_v.lengthSq() || 1), 0, 1);
      normal.copy(point).sub(s.A).addScaledVector(_v, -t);
      const d = normal.length();
      if (d < s.r) { normal.divideScalar(d || 1); return s.r - d; }
    }
    return 0;
  }

  /** Loose things on the street pass through a crown rather than being thrown about by it */
  override probeFrom() {
    return 0;
  }
}
