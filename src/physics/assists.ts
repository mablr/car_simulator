import type { Tire } from './tire';
import { clamp } from './util';

/** Anti-lock brakes: one pressure modulator per wheel. */
export class Abs {
  readonly pressure = [1, 1, 1, 1];
  active = false;

  update(enabled: boolean, braking: boolean, speed: number, tires: readonly Tire[], dt: number) {
    if (!enabled || !braking || speed < 1.5) {
      this.active = false;
      this.pressure[0] = this.pressure[1] = this.pressure[2] = this.pressure[3] = 1;
      return;
    }
    let active = false;
    for (let i = 0; i < 4; i++) {
      const tire = tires[i];
      const slip = -tire.slipX / tire.spec.peakSlipX;
      // Release quickly past the grip peak, re-apply more gently below it.
      const rate = slip > 1 ? -1 - 14 * (slip - 1 < 1.5 ? slip - 1 : 1.5) : 1 + 6 * (1 - (slip > 0 ? slip : 0));
      const p = clamp(this.pressure[i] + rate * dt, 0.05, 1);
      this.pressure[i] = p;
      if (p < 0.97) active = true;
    }
    this.active = active;
  }

  /** Packed variant reading [0]=speed, [1]=dt from `buf` (zero HeapNumber boxing). */
  updatePacked(enabled: boolean, braking: boolean, tires: readonly Tire[], buf: Float64Array) {
    if (!enabled || !braking || buf[0] < 1.5) {
      this.active = false;
      this.pressure[0] = this.pressure[1] = this.pressure[2] = this.pressure[3] = 1;
      return;
    }
    const dt = buf[1];
    let active = false;
    for (let i = 0; i < 4; i++) {
      const tire = tires[i];
      const slip = -tire.slipX / tire.spec.peakSlipX;
      const rate = slip > 1 ? -1 - 14 * (slip - 1 < 1.5 ? slip - 1 : 1.5) : 1 + 6 * (1 - (slip > 0 ? slip : 0));
      const p = clamp(this.pressure[i] + rate * dt, 0.05, 1);
      this.pressure[i] = p;
      if (p < 0.97) active = true;
    }
    this.active = active;
  }
}

/** Traction control: trims the throttle when the driven wheels spin past the grip peak. */
export class TractionControl {
  factor = 1;
  active = false;

  update(enabled: boolean, tires: readonly Tire[], dt: number) {
    if (!enabled) {
      this.factor = 1;
      this.active = false;
      return 1;
    }
    const t2 = tires[2];
    const t3 = tires[3];
    const s2 = Math.abs(t2.slipX) / t2.spec.peakSlipX;
    const s3 = Math.abs(t3.slipX) / t3.spec.peakSlipX;
    const slip = s2 > s3 ? s2 : s3;
    const rate = slip > 1 ? -1 - 5 * (slip - 1 < 1.5 ? slip - 1 : 1.5) : 1 + 6 * (1 - slip);
    this.factor = clamp(this.factor + rate * dt, 0.2, 1);
    this.active = this.factor < 0.95;
    return this.factor;
  }

  /** Packed variant reading [1]=dt from `buf`; writes `this.factor` without float return boxing. */
  updatePacked(enabled: boolean, tires: readonly Tire[], buf: Float64Array) {
    if (!enabled) {
      this.factor = 1;
      this.active = false;
      return;
    }
    const dt = buf[1];
    const t2 = tires[2];
    const t3 = tires[3];
    const s2 = Math.abs(t2.slipX) / t2.spec.peakSlipX;
    const s3 = Math.abs(t3.slipX) / t3.spec.peakSlipX;
    const slip = s2 > s3 ? s2 : s3;
    const rate = slip > 1 ? -1 - 5 * (slip - 1 < 1.5 ? slip - 1 : 1.5) : 1 + 6 * (1 - slip);
    this.factor = clamp(this.factor + rate * dt, 0.2, 1);
    this.active = this.factor < 0.95;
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
    const brakes = this.brakes;
    brakes[0] = brakes[1] = brakes[2] = brakes[3] = 0;
    let cut = 0;
    let brakingActive = false;
    if (enabled && speed > 5) {
      const limit = (0.92 * 9.81) / speed;
      const s32 = speed / 32;
      const wanted = clamp((speed * roadWheel) / (wheelbase * (1 + s32 * s32)), -limit, limit);
      const turn = yawRate > 0 ? 1 : yawRate < 0 ? -1 : 1;
      // Too much rotation, or the tail already hanging out in the direction of the spin
      const o1 = (yawRate - wanted) * turn - 0.08;
      const o2 = -slide * turn - 0.1;
      const over = (o1 > 0 ? o1 : 0) + 1.6 * (o2 > 0 ? o2 : 0);
      const wSign = wanted > 0 ? 1 : wanted < 0 ? -1 : 0;
      const u1 = (wanted - yawRate) * wSign - 0.18;
      const under = u1 > 0 ? u1 : 0;
      if (over > 0) {
        const b = clamp(over * 7000, 0, 2400);
        brakes[turn > 0 ? 1 : 0] = b;
        brakingActive = b > 100;
        cut = clamp(over * 4, 0, 1);
      } else if (under > 0) {
        const b = clamp(under * 1500, 0, 500);
        brakes[wanted > 0 ? 2 : 3] = b;
        brakingActive = b > 100;
        cut = clamp(under * 1.2, 0, 0.6);
      }
    }
    const target = 1 - cut;
    this.throttle += clamp(target - this.throttle, -15 * dt, 2.5 * dt);
    this.active = this.throttle < 0.9 || brakingActive;
  }

  /** Packed variant reading [0]=speed, [1]=dt, [2]=yawRate, [3]=slide, [4]=roadWheel, [5]=wheelbase. */
  updatePacked(enabled: boolean, buf: Float64Array) {
    const speed = buf[0];
    const dt = buf[1];
    const yawRate = buf[2];
    const slide = buf[3];
    const roadWheel = buf[4];
    const wheelbase = buf[5];
    const brakes = this.brakes;
    brakes[0] = brakes[1] = brakes[2] = brakes[3] = 0;
    let cut = 0;
    let brakingActive = false;
    if (enabled && speed > 5) {
      const limit = (0.92 * 9.81) / speed;
      const s32 = speed / 32;
      const wanted = clamp((speed * roadWheel) / (wheelbase * (1 + s32 * s32)), -limit, limit);
      const turn = yawRate > 0 ? 1 : yawRate < 0 ? -1 : 1;
      const o1 = (yawRate - wanted) * turn - 0.08;
      const o2 = -slide * turn - 0.1;
      const over = (o1 > 0 ? o1 : 0) + 1.6 * (o2 > 0 ? o2 : 0);
      const wSign = wanted > 0 ? 1 : wanted < 0 ? -1 : 0;
      const u1 = (wanted - yawRate) * wSign - 0.18;
      const under = u1 > 0 ? u1 : 0;
      if (over > 0) {
        const b = clamp(over * 7000, 0, 2400);
        brakes[turn > 0 ? 1 : 0] = b;
        brakingActive = b > 100;
        cut = clamp(over * 4, 0, 1);
      } else if (under > 0) {
        const b = clamp(under * 1500, 0, 500);
        brakes[wanted > 0 ? 2 : 3] = b;
        brakingActive = b > 100;
        cut = clamp(under * 1.2, 0, 0.6);
      }
    }
    const target = 1 - cut;
    this.throttle += clamp(target - this.throttle, -15 * dt, 2.5 * dt);
    this.active = this.throttle < 0.9 || brakingActive;
  }
}
