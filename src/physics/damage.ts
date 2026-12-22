import { Vector3 } from 'three';
import type { Bodywork } from './bodywork';
import { clamp, smoothstep } from './util';

export interface WheelDamage {
  /** Hub pushed out of place, car axes, m */
  readonly offset: Vector3;
  /** Bent links: extra steer and camber, rad */
  toe: number;
  camber: number;
  punctured: boolean;
  /** How much of a flat tyre still hangs on the rim, 1 = all, 0 = bare rim */
  carcass: number;
  /** How much lower a flat tyre runs, m */
  sag: number;
  /** Drag from the wheel rubbing on crushed bodywork, Nm */
  rub: number;
  /** Torn off the car */
  lost: boolean;
}

/** Works out what the crushed bodywork has done to the parts behind it. */
export class Damage {
  readonly wheels: WheelDamage[];
  /** 1 = healthy, 0 = seized */
  engine = 1;
  /** Radiator hole size, 0..1, and coolant left, 0..1 */
  leak = 0;
  coolant = 1;
  temperature = 90;
  private seen = 0;

  constructor(private readonly body: Bodywork, private readonly hubs: Vector3[]) {
    this.wheels = hubs.map(() => ({ offset: new Vector3(), toe: 0, camber: 0, punctured: false, carcass: 1, sag: 0, rub: 0, lost: false }));
  }

  /** Share of full power the engine can still make */
  get power() {
    if (this.engine <= 0) return 0;
    return this.engine * (1 - 0.75 * smoothstep(112, 135, this.temperature));
  }

  update(load: number, dt: number) {
    if (this.seen !== this.body.version) {
      this.seen = this.body.version;
      this.inspect();
    }
    this.coolant = Math.max(0, this.coolant - this.leak * dt * 0.05);
    const target = 90 + (1 - this.coolant) * (25 + 55 * load);
    if (this.engine > 0) this.temperature += (target - this.temperature) * (1 - Math.exp(-dt / 12));
    if (this.temperature > 150) this.engine = 0;
  }

  private inspect() {
    const nose = this.body.maxCrush((n) => n.rest.z > 1.9 && Math.abs(n.rest.x) < 0.45);
    this.leak = Math.max(this.leak, smoothstep(0.14, 0.45, nose));
    // The engine sits just ahead of the rear axle: only a hard hit from behind reaches it.
    const tail = this.body.maxCrush((n) => n.rest.z < -1.6 && Math.abs(n.rest.x) < 0.45);
    this.engine = Math.min(this.engine, 1 - smoothstep(0.4, 0.68, tail));
    if (this.engine < 0.05) this.engine = 0;

    this.wheels.forEach((w, i) => {
      const hub = this.hubs[i];
      const side = Math.sign(hub.x);
      const moved = this.body.offsetNear(hub, 0.5);
      w.offset.set(clamp(moved.x * 0.6, -0.16, 0.16), 0, clamp(moved.z * 0.6, -0.22, 0.22));
      const inward = -side * w.offset.x;
      w.toe = clamp(side * (w.offset.z * 0.7 + inward * 0.6), -0.3, 0.3);
      w.camber = clamp(-inward * 1.2, -0.25, 0.25);
      const severity = moved.length();
      if (severity > 0.17) w.punctured = true;
      w.rub = 1600 * smoothstep(0.14, 0.32, severity);
    });
  }

  repair() {
    this.engine = this.coolant = 1;
    this.leak = 0;
    this.temperature = 90;
    for (const w of this.wheels) {
      w.offset.set(0, 0, 0);
      w.toe = w.camber = w.rub = w.sag = 0;
      w.carcass = 1;
      w.punctured = w.lost = false;
    }
  }
}
