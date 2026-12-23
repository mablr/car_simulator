import type { Tire } from './tire';
import { clamp } from './util';

export type DriveMode = 'sport' | 'drift' | 'pro';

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

  update(enabled: boolean, tires: readonly Tire[], dt: number, mode: DriveMode = 'sport', awd = false) {
    if (!enabled || mode === 'pro') {
      this.factor = 1;
      this.active = false;
      return 1;
    }
    const t2 = tires[2];
    const t3 = tires[3];
    let slip = Math.abs(t2.slipX) / t2.spec.peakSlipX;
    const s3 = Math.abs(t3.slipX) / t3.spec.peakSlipX;
    if (s3 > slip) slip = s3;
    if (awd) {
      const s0 = Math.abs(tires[0].slipX) / tires[0].spec.peakSlipX;
      const s1 = Math.abs(tires[1].slipX) / tires[1].spec.peakSlipX;
      if (s0 > slip) slip = s0;
      if (s1 > slip) slip = s1;
    }
    const drift = mode === 'drift';
    const thresh = drift ? 1.55 : 1.1;
    const floor = drift ? 0.62 : 0.36;
    const excess = slip - thresh;
    const rate =
      excess > 0
        ? -1 - (drift ? 2.6 : 4.6) * (excess < 1.5 ? excess : 1.5)
        : (drift ? 3.0 : 2.0) + (drift ? 9.0 : 8.5) * (thresh - slip);
    this.factor = clamp(this.factor + rate * dt, floor, 1);
    this.active = this.factor < 0.95;
    return this.factor;
  }

  /** Packed variant reading [1]=dt from `buf`; writes `this.factor` without float return boxing. */
  updatePacked(enabled: boolean, tires: readonly Tire[], buf: Float64Array, mode: DriveMode = 'sport', awd = false) {
    if (!enabled || mode === 'pro') {
      this.factor = 1;
      this.active = false;
      return;
    }
    const dt = buf[1];
    const t2 = tires[2];
    const t3 = tires[3];
    let slip = Math.abs(t2.slipX) / t2.spec.peakSlipX;
    const s3 = Math.abs(t3.slipX) / t3.spec.peakSlipX;
    if (s3 > slip) slip = s3;
    if (awd) {
      const s0 = Math.abs(tires[0].slipX) / tires[0].spec.peakSlipX;
      const s1 = Math.abs(tires[1].slipX) / tires[1].spec.peakSlipX;
      if (s0 > slip) slip = s0;
      if (s1 > slip) slip = s1;
    }
    const drift = mode === 'drift';
    const thresh = drift ? 1.55 : 1.1;
    const floor = drift ? 0.62 : 0.36;
    const excess = slip - thresh;
    const rate =
      excess > 0
        ? -1 - (drift ? 2.6 : 4.6) * (excess < 1.5 ? excess : 1.5)
        : (drift ? 3.0 : 2.0) + (drift ? 9.0 : 8.5) * (thresh - slip);
    this.factor = clamp(this.factor + rate * dt, floor, 1);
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
  update(
    enabled: boolean,
    speed: number,
    yawRate: number,
    slide: number,
    roadWheel: number,
    wheelbase: number,
    dt: number,
    mode: DriveMode = 'sport',
  ) {
    const brakes = this.brakes;
    brakes[0] = brakes[1] = brakes[2] = brakes[3] = 0;
    let cut = 0;
    let brakingActive = false;
    const drift = mode === 'drift';
    if (enabled && mode !== 'pro' && speed > 5) {
      const limit = ((drift ? 1.12 : 0.96) * 9.81) / speed;
      const s32 = speed / 32;
      const wanted = clamp((speed * roadWheel) / (wheelbase * (1 + s32 * s32)), -limit, limit);
      const turn = yawRate > 0 ? 1 : yawRate < 0 ? -1 : 1;
      // Too much rotation, or the tail already hanging out in the direction of the spin
      const o1 = (yawRate - wanted) * turn - (drift ? 0.75 : 0.09);
      const o2 = -slide * turn - (drift ? 0.5 : 0.1);
      const over = (o1 > 0 ? o1 : 0) + (drift ? 0.95 : 1.6) * (o2 > 0 ? o2 : 0);
      const wSign = wanted > 0 ? 1 : wanted < 0 ? -1 : 0;
      const u1 = drift ? 0 : (wanted - yawRate) * wSign - 0.22;
      const under = u1 > 0 ? u1 : 0;
      if (over > 0) {
        const b = drift ? clamp(over * 1600, 0, 750) : clamp(over * 6800, 0, 2400);
        brakes[turn > 0 ? 1 : 0] = b;
        brakingActive = b > 100;
        cut = drift ? clamp(over * 0.4, 0, 0.12) : clamp(over * 3.2, 0, 0.78);
      } else if (under > 0) {
        const b = clamp(under * 1400, 0, 480);
        brakes[wanted > 0 ? 2 : 3] = b;
        brakingActive = b > 100;
        cut = clamp(under * 0.5, 0, 0.22);
      }
    }
    const target = 1 - cut;
    this.throttle += clamp(target - this.throttle, -15 * dt, (drift ? 8 : 6.5) * dt);
    this.active = this.throttle < 0.9 || brakingActive;
  }

  /** Packed variant reading [0]=speed, [1]=dt, [2]=yawRate, [3]=slide, [4]=roadWheel, [5]=wheelbase. */
  updatePacked(enabled: boolean, buf: Float64Array, mode: DriveMode = 'sport') {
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
    const drift = mode === 'drift';
    if (enabled && mode !== 'pro' && speed > 5) {
      const limit = ((drift ? 1.12 : 0.96) * 9.81) / speed;
      const s32 = speed / 32;
      const wanted = clamp((speed * roadWheel) / (wheelbase * (1 + s32 * s32)), -limit, limit);
      const turn = yawRate > 0 ? 1 : yawRate < 0 ? -1 : 1;
      const o1 = (yawRate - wanted) * turn - (drift ? 0.75 : 0.09);
      const o2 = -slide * turn - (drift ? 0.5 : 0.1);
      const over = (o1 > 0 ? o1 : 0) + (drift ? 0.95 : 1.6) * (o2 > 0 ? o2 : 0);
      const wSign = wanted > 0 ? 1 : wanted < 0 ? -1 : 0;
      const u1 = drift ? 0 : (wanted - yawRate) * wSign - 0.22;
      const under = u1 > 0 ? u1 : 0;
      if (over > 0) {
        const b = drift ? clamp(over * 1600, 0, 750) : clamp(over * 6800, 0, 2400);
        brakes[turn > 0 ? 1 : 0] = b;
        brakingActive = b > 100;
        cut = drift ? clamp(over * 0.4, 0, 0.12) : clamp(over * 3.2, 0, 0.78);
      } else if (under > 0) {
        const b = clamp(under * 1400, 0, 480);
        brakes[wanted > 0 ? 2 : 3] = b;
        brakingActive = b > 100;
        cut = clamp(under * 0.5, 0, 0.22);
      }
    }
    const target = 1 - cut;
    this.throttle += clamp(target - this.throttle, -15 * dt, (drift ? 8 : 6.5) * dt);
    this.active = this.throttle < 0.9 || brakingActive;
  }
}
