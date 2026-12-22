import type { CarSpec } from './carSpec';
import { clamp, RPM } from './util';

/** Engine: torque curve, friction, intake and turbo lag, idle control and rev limiter. */
export class Engine {
  /** Crank speed, rad/s */
  omega: number;
  /** Air charge actually in the cylinders after intake lag, 0..1 */
  charge = 0;
  /** Charge the turbo can supply at once, 0..1 */
  private boost = 0;
  /** Net crank torque produced this step, Nm */
  torque = 0;
  limiting = false;
  /** Share of combustion torque available: 1 healthy, 0 dead (set by damage) */
  health = 1;

  constructor(readonly spec: CarSpec['engine']) {
    this.omega = spec.idleRpm / RPM;
  }

  get rpm() {
    return this.omega * RPM;
  }

  fullThrottleTorque(rpm: number) {
    const c = this.spec.torqueCurve;
    if (rpm <= c[0][0]) return c[0][1];
    for (let i = 1; i < c.length; i++) {
      if (rpm <= c[i][0]) {
        const [r0, t0] = c[i - 1];
        const [r1, t1] = c[i];
        return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
      }
    }
    return c[c.length - 1][1];
  }

  frictionTorque(rpm: number) {
    return this.spec.frictionBase + this.spec.frictionPerRpm * Math.max(rpm, 0);
  }

  update(throttle: number, dt: number) {
    const s = this.spec;
    const rpm = this.rpm;

    // The butterfly valve chokes less at low rpm, so small openings give more torque there.
    const load = 1 - Math.pow(1 - clamp(throttle, 0, 1), 1 + 0.8 * clamp(1 - rpm / s.redlineRpm, 0, 1));
    const friction = this.frictionTorque(rpm);
    const gross = this.fullThrottleTorque(rpm) + friction;

    // Idle valve: feed in friction torque plus a proportional correction.
    const idle = clamp((friction + (s.idleRpm - rpm) * 0.5) / (gross * Math.max(this.health, 0.1)), 0, 1);
    const target = Math.max(load, idle);
    let response = s.response;
    // Past what the engine breathes by itself, the turbo has to spin up first. Exhaust flow, so revs, helps.
    if (s.turbo && target > this.charge && this.charge > Math.max(s.turbo.offBoost, this.boost)) response = s.turbo.lag * clamp(3000 / Math.max(rpm, 500), 0.5, 2.5);
    this.charge += (target - this.charge) * (1 - Math.exp(-dt / response));
    // The turbo keeps spinning through a gear change or a short lift
    this.boost = Math.max(this.charge, this.boost * Math.exp(-dt / 0.8));

    if (rpm > s.limiterRpm) this.limiting = true;
    else if (rpm < s.limiterRpm - 120) this.limiting = false;

    this.torque = (this.limiting ? 0 : this.charge * gross * this.health) - friction;
    if (this.omega <= 0 && this.torque < 0) this.torque = 0;
    return this.torque;
  }
}
