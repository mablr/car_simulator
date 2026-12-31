import type { Vehicle } from '../physics/vehicle';

const { exp, sin, cos, sqrt, min, max, PI } = Math;
const clamp = (v: number, low: number, high: number) => min(high, max(low, v));

/** Something on a spring, pushed from outside. Worked out exactly for each step, so it swings the same at any rate of pictures. */
export class Swing {
  at = 0;
  pace = 0;

  /** @param beat how often it would swing to and fro, Hz. @param calm 1: comes to rest without going past */
  constructor(private readonly beat: number, private readonly calm: number) {}

  step(goal: number, dt: number) {
    const w = 2 * PI * this.beat, c = min(this.calm, 0.999), wd = w * sqrt(1 - c * c);
    const off = this.at - goal, fade = exp(-c * w * dt), s = sin(wd * dt), k = cos(wd * dt);
    const b = (this.pace + c * w * off) / wd;
    this.at = goal + fade * (off * k + b * s);
    this.pace = fade * (this.pace * k - (c * w * b + wd * off) * s);
    return this.at;
  }

  still() { this.at = this.pace = 0; }
}

/**
 * The head of whoever drives. It sits on a neck, so it gives way to what pushes the car, and swings back. What the eyes
 * look at stays put, though, as eyes make up for most of what the head does: the view shifts, but hardly turns.
 * The engine and the road add a tremble that is felt more than seen.
 */
export class Head {
  /** Off for whoever gets sick of it: then the view is bolted to the car */
  moves = true;
  /** To the left, up and forwards, m */
  x = 0;
  y = 0;
  z = 0;
  /** Up, and over to the left, rad */
  nod = 0;
  lean = 0;
  private readonly side = new Swing(1.7, 0.62);
  private readonly rise = new Swing(2.9, 0.5);
  private readonly fore = new Swing(1.9, 0.68);
  private readonly tip = new Swing(1.5, 0.75);
  private readonly roll = new Swing(1.4, 0.75);
  /** What the road does to the car up and down, without what lasts, m/s² */
  private bump = 0;
  private slow?: number;
  private time = 0;

  /** @param strapped held by six belts and a collar, as in a racing car: moves less and trembles more */
  update(car: Vehicle, dt: number, strapped: boolean) {
    if (!this.moves) { this.still(); return; }
    if (!(dt > 0)) return;
    const { x: ax, y: ay, z: az } = car.acceleration;
    const give = strapped ? 0.32 : 1;
    // Weight is there from the start
    this.slow ??= ay;
    this.slow += (ay - this.slow) * (1 - exp(-dt * 1.2));
    const jolt = clamp(ay - this.slow, -14, 14);
    this.bump += (Math.abs(jolt) - this.bump) * (1 - exp(-dt * 9));
    this.side.step(clamp(-ax * 0.0036, -0.045, 0.045) * give, dt);
    this.fore.step(clamp(-az * 0.0032, -0.032, 0.045) * give, dt);
    this.rise.step(clamp(-jolt * 0.0011, -0.014, 0.014) * give, dt);
    // Thrown forwards the chin drops; in a bend the head leans in by a little, against the roll of the car
    this.tip.step(clamp(az * 0.0011, -0.012, 0.006) * give, dt);
    this.roll.step(clamp(ax * 0.0016, -0.017, 0.017) * give, dt);
    // Beats that no two of which fall together. Faster ones would only flicker at sixty pictures a second.
    this.time = (this.time + dt) % 1000;
    const { engine } = car.drivetrain, t = this.time;
    const revs = clamp(engine.rpm / car.spec.engine.redlineRpm, 0, 1.1);
    // An engine shakes the most at a standstill and near its end
    const hum = engine.rpm < 100 ? 0 : 0.35 * exp(-(((revs - 0.12) / 0.09) ** 2)) + 0.65 * revs * revs;
    const much = (strapped ? 0.00042 : 0.00016) * hum + min(0.0011, this.bump * (strapped ? 0.00016 : 0.00009));
    const a = sin(t * 113.1) + 0.6 * sin(t * 71.3 + 1), b = sin(t * 97.7 + 2) + 0.6 * sin(t * 59.9), c = sin(t * 83.3 + 4);
    this.x = this.side.at + a * much * 0.5;
    this.y = this.rise.at + b * much;
    this.z = this.fore.at;
    this.nod = this.tip.at + b * much * 0.35;
    this.lean = this.roll.at + c * much * 0.3;
  }

  still() {
    for (const s of [this.side, this.rise, this.fore, this.tip, this.roll]) s.still();
    this.x = this.y = this.z = this.nod = this.lean = this.bump = 0;
    this.slow = undefined;
  }
}
