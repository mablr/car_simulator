import type { CarSpec } from './carSpec';
import { clamp, RPM } from './util';

/** Engine: torque curve, friction, intake and turbo lag, idle control and rev limiter. */
export class Engine {
  /** Crank speed, rad/s */
  omega: number;
  /** Air charge actually in the cylinders after intake lag, 0..1 */
  charge = 0;
  /** Charge the turbo can supply at once, 0..1 */
  boost = 0;
  /** Net crank torque produced this step, Nm */
  torque = 0;
  limiting = false;
  /** Share of combustion torque available: 1 healthy, 0 dead (set by damage) */
  health = 1;
  /** Crank torque multiplier from Nitro Overdrive (1 = normal, >1 = boosting) */
  overdrive = 1;

  private readonly curveRpm: Float64Array;
  private readonly curveTorque: Float64Array;
  private readonly curveSlope: Float64Array;
  private readonly curveLen: number;
  private readonly invRedline: number;

  constructor(readonly spec: CarSpec['engine']) {
    this.omega = spec.idleRpm / RPM;
    const c = spec.torqueCurve;
    const n = c.length;
    this.curveLen = n;
    this.curveRpm = new Float64Array(n);
    this.curveTorque = new Float64Array(n);
    this.curveSlope = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      this.curveRpm[i] = c[i][0];
      this.curveTorque[i] = c[i][1];
      if (i > 0) {
        this.curveSlope[i] = (c[i][1] - c[i - 1][1]) / (c[i][0] - c[i - 1][0]);
      }
    }
    this.invRedline = 1 / spec.redlineRpm;
  }

  get rpm() {
    return this.omega * RPM;
  }

  fullThrottleTorque(rpm: number) {
    const r = this.curveRpm;
    const t = this.curveTorque;
    const n = this.curveLen;
    if (rpm <= r[0]) return t[0];
    for (let i = 1; i < n; i++) {
      if (rpm <= r[i]) {
        return t[i - 1] + this.curveSlope[i] * (rpm - r[i - 1]);
      }
    }
    return t[n - 1];
  }

  frictionTorque(rpm: number) {
    return this.spec.frictionBase + this.spec.frictionPerRpm * (rpm > 0 ? rpm : 0);
  }

  update(throttle: number, dt: number) {
    const s = this.spec;
    const rpm = this.omega * RPM;

    // The butterfly valve chokes less at low rpm, so small openings give more torque there.
    const load = 1 - Math.pow(1 - clamp(throttle, 0, 1), 1 + 0.8 * clamp(1 - rpm * this.invRedline, 0, 1));
    const friction = this.frictionTorque(rpm);
    const gross = this.fullThrottleTorque(rpm) * this.overdrive + friction;

    // Idle valve: feed in friction torque plus a proportional correction.
    const health = this.health > 0.1 ? this.health : 0.1;
    const idle = clamp((friction + (s.idleRpm - rpm) * 0.5) / (gross * health), 0, 1);
    const target = load > idle ? load : idle;
    let response = s.response;
    // Past what the engine breathes by itself, the turbo has to spin up first. Exhaust flow, so revs, helps.
    const turbo = s.turbo;
    if (turbo && target > this.charge) {
      const thresh = turbo.offBoost > this.boost ? turbo.offBoost : this.boost;
      if (this.charge > thresh) {
        response = turbo.lag * clamp(3000 / (rpm > 500 ? rpm : 500), 0.5, 2.5);
      }
    }
    this.charge += (target - this.charge) * (1 - Math.exp(-dt / response));
    // The turbo keeps spinning through a gear change or a short lift
    const decayedBoost = this.boost * Math.exp(-dt / 0.8);
    this.boost = this.charge > decayedBoost ? this.charge : decayedBoost;

    if (rpm > s.limiterRpm) this.limiting = true;
    else if (rpm < s.limiterRpm - 120) this.limiting = false;

    this.torque = (this.limiting ? 0 : this.charge * gross * this.health) - friction;
    if (this.omega <= 0 && this.torque < 0) this.torque = 0;
    return this.torque;
  }

  /** Packed variant reading [0]=throttle, [1]=dt; writes `this.torque` without float boxing. */
  updatePacked(buf: Float64Array) {
    const throttle = buf[0];
    const dt = buf[1];
    const s = this.spec;
    const rpm = this.omega * RPM;

    const load = 1 - Math.pow(1 - clamp(throttle, 0, 1), 1 + 0.8 * clamp(1 - rpm * this.invRedline, 0, 1));
    const friction = s.frictionBase + s.frictionPerRpm * (rpm > 0 ? rpm : 0);
    const gross = this.fullThrottleTorque(rpm) * this.overdrive + friction;

    const health = this.health > 0.1 ? this.health : 0.1;
    const idle = clamp((friction + (s.idleRpm - rpm) * 0.5) / (gross * health), 0, 1);
    const target = load > idle ? load : idle;
    let response = s.response;
    const turbo = s.turbo;
    if (turbo && target > this.charge) {
      const thresh = turbo.offBoost > this.boost ? turbo.offBoost : this.boost;
      if (this.charge > thresh) {
        response = turbo.lag * clamp(3000 / (rpm > 500 ? rpm : 500), 0.5, 2.5);
      }
    }
    this.charge += (target - this.charge) * (1 - Math.exp(-dt / response));
    const decayedBoost = this.boost * Math.exp(-dt / 0.8);
    this.boost = this.charge > decayedBoost ? this.charge : decayedBoost;

    if (rpm > s.limiterRpm) this.limiting = true;
    else if (rpm < s.limiterRpm - 120) this.limiting = false;

    this.torque = (this.limiting ? 0 : this.charge * gross * this.health) - friction;
    if (this.omega <= 0 && this.torque < 0) this.torque = 0;
  }
}
