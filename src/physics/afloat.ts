import { Quaternion, Vector3 } from 'three';
import type { Vehicle } from './vehicle';

/** Where the open water is, as far as a car cares */
export interface Waters {
  /** Height of the surface at a point, waves included, m */
  surface(x: number, z: number): number;
  /** Whether there is open water at a point */
  covers(x: number, z: number): boolean;
  /** Height of the bottom, m */
  bed(x: number, z: number): number;
}

/** Deeper than this, from the road under the tyres to the surface, and the engine drinks water, m */
const FORD = 0.95;
/** The part of the body that keeps water out, from the bottom to the roof, above the tyres' contact, m */
const [KEEL, ROOF] = [0.14, 1.18];
/** Seconds until the cabin has filled up so far that the car goes under */
const FILLS = 6;

const _up = new Vector3();
const _ahead = new Vector3();
const _turn = new Vector3();
const _spin = new Quaternion();

/**
 * A car in the water. In the shallows it wades: water holds it back and lifts it a little. Where it is deeper the
 * wheels lose the ground, and it floats, rocks on the waves, fills up from the end where the engine is, and sinks.
 */
export class Afloat {
  /** Seconds since the wheels lost the ground; 0 on land */
  time = 0;
  /** How deep the car stands in the water, from the road up, m */
  depth = 0;
  /** Speed at which it has just hit the surface, m/s; for whoever makes the splash, who sets it back to 0 */
  hit = 0;
  /** It has gone under */
  gone = false;

  constructor(private readonly car: Vehicle, private readonly waters: Waters) {}

  get floating() { return this.time > 0; }

  dry() {
    this.time = this.depth = this.hit = 0;
    this.gone = false;
  }

  /** After the car's own step, or instead of it while it floats */
  update(dt: number) {
    const { car, waters } = this;
    const { position: p, velocity: v } = car;
    const wet = waters.covers(p.x, p.z);
    const surface = wet ? waters.surface(p.x, p.z) : -Infinity;
    const foot = p.y - car.spec.cgHeight;
    const depth = Math.max(0, surface - foot);
    if (depth > 0.12 && this.depth <= 0.12) this.hit = Math.max(this.hit, Math.hypot(v.x * 0.35, v.y, v.z * 0.35));
    this.depth = depth;
    if (this.time > 0) this.float(dt, surface);
    else if (depth > FORD) this.time = 1e-6;
    else if (depth > 0.05) this.wade(dt, depth);
  }

  private wade(dt: number, depth: number) {
    const { car } = this;
    const v = car.velocity;
    // A wall of water in front of the bumper: with the square of the speed
    const hold = Math.exp(-dt * depth * (0.5 + 0.34 * Math.hypot(v.x, v.z)));
    v.x *= hold;
    v.z *= hold;
    v.y += dt * 9.81 * 0.75 * Math.max(0, depth - KEEL) - v.y * Math.min(1, dt * depth * 1.5);
    car.angularVelocity.multiplyScalar(Math.exp(-dt * depth * 1.2));
  }

  private float(dt: number, surface: number) {
    const { car, waters } = this;
    const { position: p, velocity: v, angularVelocity: w, orientation: q } = car;
    this.time += dt;
    const foot = p.y - car.spec.cgHeight;
    const under = Math.min(1, Math.max(0, (surface - foot - KEEL) / (ROOF - KEEL)));
    // Air inside carries more than twice the car's weight, until it is gone
    const lift = 2.3 * Math.exp(-this.time / FILLS) * under;
    v.y += (9.81 * (lift - 1) - v.y * (1.4 + 0.55 * Math.abs(v.y)) * under) * dt;
    const flat = Math.hypot(v.x, v.z);
    const hold = Math.exp(-dt * under * (0.35 + 0.42 * flat));
    v.x *= hold;
    v.z *= hold;

    // Back on an even keel, along the slope of the waves, with the heavy end down as it fills
    _up.set(0, 1, 0).applyQuaternion(q);
    _ahead.set(0, 0, 1).applyQuaternion(q);
    const e = 1.4;
    const sx = (waters.surface(p.x + e, p.z) - waters.surface(p.x - e, p.z)) / (2 * e);
    const sz = (waters.surface(p.x, p.z + e) - waters.surface(p.x, p.z - e)) / (2 * e);
    const heavy = (car.spec.drive === 'awd' ? 1 : -1) * Math.min(0.5, this.time * 0.075);
    _turn.set(-sx - _ahead.x * -heavy, 1, -sz - _ahead.z * -heavy).normalize();
    _turn.set(_up.y * _turn.z - _up.z * _turn.y, _up.z * _turn.x - _up.x * _turn.z, _up.x * _turn.y - _up.y * _turn.x);
    w.addScaledVector(_turn, 5.5 * under * dt).multiplyScalar(Math.exp(-dt * (0.2 + 1.9 * under)));

    const [nx, nz] = [p.x + v.x * dt, p.z + v.z * dt];
    // A quay or the pier of a bridge
    if (waters.covers(nx + Math.sign(v.x) * 1.4, nz + Math.sign(v.z) * 1.4)) { p.x = nx; p.z = nz; } else { v.x *= -0.25; v.z *= -0.25; }
    p.y += v.y * dt;
    const bed = waters.bed(p.x, p.z) + car.spec.cgHeight;
    if (p.y < bed) { p.y = bed; v.y = Math.max(0, v.y); }
    const turn = w.length();
    if (turn > 1e-6) q.premultiply(_spin.setFromAxisAngle(_turn.copy(w).divideScalar(turn), turn * dt)).normalize();

    // The engine drowns, and the wheels run down
    for (let i = 0; i < 4; i++) {
      car.wheelSpeeds[i] *= Math.exp(-dt * 1.5);
      car.wheels[i].onGround = false;
      car.wheels[i].tire.slideSpeed = 0;
    }
    car.drivetrain.engine.omega *= Math.exp(-dt * 1.4);
    this.gone = (foot + 2 < surface && this.time > 3) || this.time > 13;
  }
}
