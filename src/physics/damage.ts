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

/** Windscreen, rear window, left and right side windows: middle of each, y = 0 on the road */
export const PANES = [[0, 1.03, 0.75], [0, 1.03, -1.05], [0.7, 1.0, 0.1], [-0.7, 1.0, 0.1]];
/**
 * Shock that breaks each, g. Side and rear windows are tempered: any crack runs through the whole pane at once.
 * The windscreen is laminated: it cracks from the hit outwards, and its film holds it in place.
 */
const BRITTLE = [1.6, 1, 1, 1];

/** Works out what the crushed bodywork has done to the parts behind it. */
export class Damage {
  readonly wheels: WheelDamage[];
  /** 1 = healthy, 0 = seized */
  engine = 1;
  /** Radiator hole size, 0..1, and coolant left, 0..1 */
  leak = 0;
  coolant = 1;
  temperature = 90;
  /** 0 = whole. A windscreen cracks further with every hit, up to 1; the others are gone at 1. */
  readonly glass = [0, 0, 0, 0];
  /** Where the windscreen was hit first, car axes from the road */
  readonly chip = new Vector3(0, 1.03, 0.75);
  private seen = 0;
  private readonly _moved = new Vector3();
  private readonly _at = new Vector3();

  constructor(private readonly body: Bodywork, private readonly hubs: Vector3[], private readonly cgHeight = 0) {
    this.wheels = hubs.map(() => ({ offset: new Vector3(), toe: 0, camber: 0, punctured: false, carcass: 1, sag: 0, rub: 0, lost: false }));
  }

  /** Share of full power the engine can still make */
  get power() {
    if (this.engine <= 0) return 0;
    return this.engine * (1 - 0.75 * smoothstep(112, 135, this.temperature));
  }

  /** A blow of so many g at a point in car axes: glass feels it less the further away it is */
  shock(g: number, x: number, y: number, z: number) {
    for (let i = 0; i < 4; i++) {
      if (this.glass[i] >= 1) continue;
      const [px, py, pz] = PANES[i];
      const far = Math.hypot(x - px, (y + this.cgHeight - py) * 0.6, z - pz);
      const felt = (g * Math.exp(-far / 1.5)) / BRITTLE[i];
      if (felt < 1) continue;
      if (i) this.glass[i] = 1;
      else {
        if (!this.glass[0]) this.chip.set(clamp(x * 0.7, -0.5, 0.5), 1.03, 0.72);
        this.glass[0] = Math.max(this.glass[0], Math.min(1, 0.25 + 0.2 * felt));
      }
    }
  }

  update(load: number, dt: number) {
    if (this.seen !== this.body.version) {
      this.seen = this.body.version;
      this.inspect();
    }
    if (this.leak > 0) {
      const nextCoolant = this.coolant - this.leak * dt * 0.05;
      this.coolant = nextCoolant > 0 ? nextCoolant : 0;
    }
    const target = 90 + (1 - this.coolant) * (25 + 55 * load);
    if (this.engine > 0) this.temperature += (target - this.temperature) * (1 - Math.exp(-dt / 12));
    if (this.temperature > 150) this.engine = 0;
  }

  /** Packed variant reading [0]=load, [1]=dt; writes power into [2] (zero HeapNumber boxing). */
  updatePacked(buf: Float64Array) {
    if (this.seen !== this.body.version) {
      this.seen = this.body.version;
      this.inspect();
    }
    const load = buf[0];
    const dt = buf[1];
    if (this.leak > 0) {
      const nextCoolant = this.coolant - this.leak * dt * 0.05;
      this.coolant = nextCoolant > 0 ? nextCoolant : 0;
    }
    const target = 90 + (1 - this.coolant) * (25 + 55 * load);
    if (this.engine > 0) this.temperature += (target - this.temperature) * (1 - Math.exp(-dt / 12));
    if (this.temperature > 150) this.engine = 0;
    buf[2] = this.engine <= 0 ? 0 : this.engine * (1 - 0.75 * smoothstep(112, 135, this.temperature));
  }

  private inspect() {
    const nose = this.body.maxNoseCrush();
    const leak = smoothstep(0.14, 0.45, nose);
    if (leak > this.leak) this.leak = leak;
    // The engine sits just ahead of the rear axle: only a hard hit from behind reaches it.
    const tail = this.body.maxTailCrush();
    const eng = 1 - smoothstep(0.4, 0.68, tail);
    if (eng < this.engine) this.engine = eng;
    if (this.engine < 0.05) this.engine = 0;

    for (let i = 0; i < 4; i++) {
      if (this.glass[i] >= 1) continue;
      const [x, y, z] = PANES[i];
      const bent = this.body.offsetNear(this._at.set(x, y - this.cgHeight, z), 0.6, this._moved).length();
      if (bent > 0.02) this.glass[i] = i ? 1 : Math.max(this.glass[0], Math.min(1, 0.3 + 5 * bent));
    }

    const moved = this._moved;
    const wheels = this.wheels;
    const hubs = this.hubs;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      const hub = hubs[i];
      const side = hub.x > 0 ? 1 : hub.x < 0 ? -1 : 0;
      this.body.offsetNear(hub, 0.5, moved);
      w.offset.set(clamp(moved.x * 0.6, -0.16, 0.16), 0, clamp(moved.z * 0.6, -0.22, 0.22));
      const inward = -side * w.offset.x;
      w.toe = clamp(side * (w.offset.z * 0.7 + inward * 0.6), -0.3, 0.3);
      w.camber = clamp(-inward * 1.2, -0.25, 0.25);
      const severity = Math.sqrt(moved.x * moved.x + moved.y * moved.y + moved.z * moved.z);
      if (severity > 0.17) w.punctured = true;
      w.rub = 1600 * smoothstep(0.14, 0.32, severity);
    }
  }

  repair() {
    this.engine = this.coolant = 1;
    this.leak = 0;
    this.temperature = 90;
    this.glass.fill(0);
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i];
      w.offset.set(0, 0, 0);
      w.toe = w.camber = w.rub = w.sag = 0;
      w.carcass = 1;
      w.punctured = w.lost = false;
    }
  }
}
