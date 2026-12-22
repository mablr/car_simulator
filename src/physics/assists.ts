import type { Tire } from './tire';
import { clamp } from './util';

/** Anti-lock brakes: one pressure modulator per wheel. */
export class Abs {
  readonly pressure = [1, 1, 1, 1];
  active = false;

  update(enabled: boolean, braking: boolean, speed: number, tires: Tire[], dt: number) {
    this.active = false;
    for (let i = 0; i < 4; i++) {
      if (!enabled || !braking || speed < 1.5) {
        this.pressure[i] = 1;
        continue;
      }
      const slip = -tires[i].slipX / tires[i].spec.peakSlipX;
      // Release quickly past the grip peak, re-apply more gently below it.
      const rate = slip > 1 ? -1 - 14 * Math.min(slip - 1, 1.5) : 1 + 6 * (1 - Math.max(slip, 0));
      this.pressure[i] = clamp(this.pressure[i] + rate * dt, 0.05, 1);
      if (this.pressure[i] < 0.97) this.active = true;
    }
  }
}

/** Traction control: trims the throttle when the driven wheels spin past the grip peak. */
export class TractionControl {
  factor = 1;
  active = false;

  update(enabled: boolean, tires: Tire[], dt: number) {
    if (!enabled) {
      this.factor = 1;
      this.active = false;
      return 1;
    }
    let slip = 0;
    for (const i of [2, 3]) slip = Math.max(slip, Math.abs(tires[i].slipX) / tires[i].spec.peakSlipX);
    const rate = slip > 1 ? -1 - 5 * Math.min(slip - 1, 1.5) : 1 + 6 * (1 - slip);
    this.factor = clamp(this.factor + rate * dt, 0.2, 1);
    this.active = this.factor < 0.95;
    return this.factor;
  }
}

/**
 * Stability control. Compares the yaw rate with what the steering asks for and brakes
 * a single wheel to pull the car back: outer front against a spin, inner rear against a push.
 */
export class StabilityControl {
  readonly brakes = [0, 0, 0, 0];
  throttle = 1;
  active = false;

  /**
   * @param speed     forward speed, m/s
   * @param yawRate   rad/s, positive left
   * @param slide     angle between nose and travel, rad, positive = travelling left of the nose
   * @param roadWheel mean front wheel angle, rad
   */
  update(enabled: boolean, speed: number, yawRate: number, slide: number, roadWheel: number, wheelbase: number, dt: number) {
    this.brakes.fill(0);
    let cut = 0;
    if (enabled && speed > 5) {
      const limit = (0.92 * 9.81) / speed;
      const wanted = clamp((speed * roadWheel) / (wheelbase * (1 + (speed / 32) ** 2)), -limit, limit);
      const turn = Math.sign(yawRate) || 1;
      // Too much rotation, or the tail already hanging out in the direction of the spin
      const over = Math.max(0, (yawRate - wanted) * turn - 0.08) + 1.6 * Math.max(0, -slide * turn - 0.1);
      const under = Math.max(0, (wanted - yawRate) * Math.sign(wanted) - 0.18);
      if (over > 0) {
        this.brakes[turn > 0 ? 1 : 0] = clamp(over * 7000, 0, 2400);
        cut = clamp(over * 4, 0, 1);
      } else if (under > 0) {
        this.brakes[wanted > 0 ? 2 : 3] = clamp(under * 1500, 0, 500);
        cut = clamp(under * 1.2, 0, 0.6);
      }
    }
    const target = 1 - cut;
    this.throttle += clamp(target - this.throttle, -15 * dt, 2.5 * dt);
    this.active = this.throttle < 0.9 || this.brakes.some((b) => b > 100);
  }
}
