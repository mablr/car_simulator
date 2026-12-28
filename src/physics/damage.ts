import { Vector3 } from 'three';
import type { Bodywork, Patch } from './bodywork';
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
const BRITTLE = [2.1, 2.4, 2.6, 2.6];
/** How far the shock carries through the body before it has faded to a third, m. The screen is glued in and part of the shell. */
const CARRY = [1, 0.6, 0.6, 0.6];
/** How far the frame around each may bend, m */
const YIELD = [0.02, 0.07, 0.07, 0.07];

/** What each window has had to take, in order. Its film keeps a windscreen in place, so that one can be hit again. */
export interface GlassHit {
  pane: number;
  /** Where, car axes from the road */
  at: Vector3;
  /** 1 only just breaks it */
  force: number;
  /** The frame gave way or passed on the shock, so the cracks start at the edge; otherwise the glass itself was struck */
  frame: boolean;
  /** Goes up when the same blow turns out to be harder */
  version: number;
  /** When it was last added to, s */
  time: number;
}
const MOST_HITS = 7;
/** Corners of the windscreen, left and right, foot and top */
const CORNERS = [[0.6, 0.86, 1.0], [-0.6, 0.86, 1.0], [0.5, 1.12, 0.45], [-0.5, 1.12, 0.45]];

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
  readonly hits: GlassHit[] = [];
  private screenHits = 0;
  private screenBent = 0;
  private time = 0;
  private seen = 0;
  private readonly _moved = new Vector3();
  /** The bodywork around each window, each corner of the windscreen and each wheel */
  private readonly frames: Patch[];
  private readonly corners: Patch[];
  private readonly arches: Patch[];
  /** Radiators beside the driver instead of in the nose */
  private readonly sides?: Patch[];

  constructor(private readonly body: Bodywork, private readonly hubs: Vector3[], private readonly cgHeight = 0) {
    const around = ([x, y, z]: number[], range: number) => body.patch(new Vector3(x, y - cgHeight, z), range);
    this.frames = PANES.map((p) => around(p, 0.6));
    this.corners = CORNERS.map((c) => around(c, 0.5));
    this.arches = hubs.map((h) => body.patch(h, 0.5));
    if (body.profile === 'rb19') this.sides = [around([0.7, 0.38, 0.2], 0.55), around([-0.7, 0.38, 0.2], 0.55)];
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
      if (i && this.glass[i] >= 1) continue;
      const [px, py, pz] = PANES[i];
      const far = Math.hypot(x - px, (y + this.cgHeight - py) * 0.6, z - pz);
      let felt = (g * Math.exp(-far / CARRY[i])) / BRITTLE[i];
      // On its way to the far side it has to go round through roof and floor
      if (i > 1 && x * px < -0.15) felt *= 0.3;
      if (!(felt >= 1)) continue;
      this.glass[i] = i ? 1 : Math.max(this.glass[0], Math.min(1, 0.25 + 0.2 * felt));
      this.strike(i, x, y + this.cgHeight, z, felt, y + this.cgHeight < 0.75 || far > 0.75);
    }
  }

  private strike(pane: number, x: number, y: number, z: number, force: number, frame: boolean) {
    const { hits, time } = this;
    let same: GlassHit | undefined;
    for (let k = hits.length - 1; k >= 0 && !same; k--) {
      const h = hits[k];
      if (h.pane === pane && (time - h.time < 0.25 || (this.screenHits >= MOST_HITS && h.frame === frame))) same = h;
    }
    if (same) {
      same.time = time;
      if (force < same.force * 1.15) return;
      same.force = force;
      // A blow to the frame that goes on to reach the glass itself
      if (same.frame && !frame) { same.frame = false; same.at.set(x, y, z); }
      same.version++;
      return;
    }
    if (!pane && ++this.screenHits > MOST_HITS) return;
    hits.push({ pane, at: new Vector3(x, y, z), force, frame, version: 1, time });
  }

  update(load: number, dt: number) {
    this.time += dt;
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
    this.time += dt;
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
    const nose = this.sides ? Math.max(...this.sides.map((s) => this.body.offsetOf(s, this._moved).length())) : this.body.maxNoseCrush();
    const leak = this.sides ? smoothstep(0.08, 0.26, nose) : smoothstep(0.14, 0.45, nose);
    if (leak > this.leak) this.leak = leak;
    // The engine sits just ahead of the rear axle: only a hard hit from behind reaches it.
    const tail = this.body.maxTailCrush();
    const eng = 1 - smoothstep(0.4, 0.68, tail);
    if (eng < this.engine) this.engine = eng;
    if (this.engine < 0.05) this.engine = 0;

    for (let i = 0; i < 4; i++) {
      if (i && this.glass[i] >= 1) continue;
      const [x, y, z] = PANES[i];
      const bent = this.body.offsetOf(this.frames[i], this._moved).length();
      if (bent <= YIELD[i]) continue;
      if (i) {
        this.glass[i] = 1;
        this.strike(i, x, y, z, 1 + bent * 30, true);
      } else if (bent > this.screenBent + 0.015) {
        this.screenBent = bent;
        this.glass[0] = Math.max(this.glass[0], Math.min(1, 0.3 + 5 * bent));
        // The cracks set out from the corner that has moved most
        let [most, at] = [-1, CORNERS[0]];
        for (let c = 0; c < CORNERS.length; c++) {
          const d = this.body.offsetOf(this.corners[c], this._moved).lengthSq();
          if (d > most) [most, at] = [d, CORNERS[c]];
        }
        this.strike(0, at[0], at[1], at[2], 1 + bent * 40, true);
      }
    }

    const moved = this._moved;
    const wheels = this.wheels;
    const hubs = this.hubs;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      const hub = hubs[i];
      const side = hub.x > 0 ? 1 : hub.x < 0 ? -1 : 0;
      const shift = this.body.wheelShift(i);
      if (shift) {
        if (w.lost) continue;
        // Slender arms out in the open: they bend under any harder knock, and turn the wheel as they do
        w.offset.copy(shift).clampLength(0, 0.2);
        w.offset.y = clamp(w.offset.y, -0.02, 0.05);
        const inward = -side * shift.x;
        w.toe = clamp(-side * shift.z * 3.4 + side * inward * 2.6, -0.6, 0.6);
        w.camber = clamp(-inward * 2.4 - Math.abs(shift.z) * 1.1, -0.45, 0.1);
        if (shift.length() > 0.19) w.punctured = true;
        w.rub = 1200 * smoothstep(0.08, 0.16, shift.length());
        continue;
      }
      this.body.offsetOf(this.arches[i], moved);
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
    this.hits.length = this.screenHits = this.screenBent = 0;
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i];
      w.offset.set(0, 0, 0);
      w.toe = w.camber = w.rub = w.sag = 0;
      w.carcass = 1;
      w.punctured = w.lost = false;
    }
  }
}
