import type { AeroSpec } from './carSpec';
import { clamp, smoothstep } from './util';

/**
 * Air. Drag and lift of the wings are constants; the floor of a ground-effect car is not: it works like a venturi that
 * sucks harder the lower it runs, until the gap is so small that it chokes (Zhang, Toet and Zerihan, Ground Effect
 * Aerodynamics of Race Cars, Appl. Mech. Rev. 59, 2006). Teams do not publish their curves; this shape is an estimate.
 */

/** Share of its best that a floor gives at `h` times the height it likes most: falls slowly above it and fast below */
export function floorCurve(h: number) {
  if (h >= 1) return (2 * h) / (1 + h * h);
  const under = 1 - clamp(h, 0, 1);
  return 1 - 1.3 * under * under;
}

/** What is left of the air for a car that follows another one */
export interface Wake {
  drag: number;
  front: number;
  rear: number;
}

/**
 * Air behind another car. Downforce lost by 2022-23 cars is what the FIA published: 4 % at 20 m and 18 % at 10 m, more of it in
 * front. The tow is an estimate: a third of the drag right behind, gone after some 100 m.
 * @param behind metres from its tail along its path @param aside metres off its line
 */
export function wakeOf(behind: number, aside: number, out: Wake): Wake {
  out.drag = out.front = out.rear = 1;
  if (behind <= 0 || behind > 150) return out;
  const wide = 1.1 + 0.045 * behind;
  const inside = Math.exp(-((aside / wide) ** 2));
  const lost = 0.18 * inside * Math.exp(-Math.max(0, behind - 10) / 6.65);
  out.drag = 1 - 0.34 * inside * Math.exp(-behind / 38);
  out.front = 1 - Math.min(1.25 * lost, 0.4);
  out.rear = 1 - Math.min(0.75 * lost, 0.3);
  return out;
}

export class Aero {
  /** Share of the full floor, front and rear, as it is now */
  readonly floor = new Float64Array(2);
  /** Heights of the floor over the ground at the axles, m */
  readonly height = new Float64Array(2);
  readonly wake: Wake = { drag: 1, front: 1, rear: 1 };
  /** Lift at each axle, N, + = up */
  readonly lift = new Float64Array(2);
  /** Share of the downforce this car would have on a level road at speed, front and rear: what the driving aids count on */
  readonly share = [1, 1];

  constructor(private readonly spec: AeroSpec) {
    this.reset();
  }

  reset() {
    const { floor } = this.spec;
    this.floor[0] = this.floor[1] = 1;
    if (floor) { this.height[0] = floor.static; this.height[1] = floor.static; }
    this.wake.drag = this.wake.front = this.wake.rear = 1;
    this.share[0] = this.share[1] = 1;
  }

  /**
   * @param pack [0] = speed forwards, m/s, [1] = speed to the left, [2] = dynamic pressure, Pa, [3] = dt,
   *             [4], [5] = height of the floor at the front and rear axle, m
   */
  update(pack: Float64Array, parts: ArrayLike<number>) {
    const { spec, wake } = this;
    const ahead = pack[0], aside = pack[1], pressure = pack[2], dt = pack[3];
    const { floor } = spec;
    for (let i = 0; i < 2; i++) {
      let area = i ? spec.liftAreaRear : spec.liftAreaFront;
      let much = parts[i] * (i ? wake.rear : wake.front);
      if (floor) {
        this.height[i] = pack[4 + i];
        const best = floor.best[i];
        // The air under the car takes about its own length to notice, which is what lets a stiff car porpoise
        const late = 1 - Math.exp((-dt * Math.max(Math.abs(ahead), 5)) / floor.length);
        const now = floorCurve(pack[4 + i] / best) / floorCurve(floor.design[i] / best);
        this.floor[i] += (now - this.floor[i]) * late;
        // Sideways the edges of the floor no longer seal
        const yaw = ahead > 5 ? Math.abs(aside) / ahead : aside === 0 ? 0 : 1;
        const sealed = 1 - 0.55 * smoothstep(0.06, 0.5, yaw);
        much *= 1 - floor.share + floor.share * this.floor[i] * sealed;
      }
      this.share[i] = much;
      this.lift[i] = area * pressure * much;
    }
  }
}
