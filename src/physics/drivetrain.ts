import type { CarSpec } from './carSpec';
import { Engine } from './engine';
import { clamp, RPM, smoothstep } from './util';

/**
 * Engine -> clutch -> gearbox -> limited-slip differential -> driven wheels.
 *
 * Clutch, differential lock and brakes are friction couplings. Each is solved as an
 * impulse that tries to remove the speed difference, limited by the torque it can
 * hold. This stays stable whether the coupling is locked or slipping.
 */
export class Drivetrain {
  readonly engine: Engine;
  /** -1 reverse, 0 neutral, 1.. forward gears */
  gear = 1;
  targetGear = 1;
  clutchEngagement = 0;
  /** Torque through the clutch, Nm (positive = driving) */
  clutchTorque = 0;
  private shiftTimer = 0;

  constructor(readonly spec: CarSpec['drivetrain'], engine: CarSpec['engine']) {
    this.engine = new Engine(engine);
  }

  reset() {
    this.engine.omega = this.engine.spec.idleRpm / RPM;
    this.engine.charge = 0;
    this.gear = this.targetGear = 1;
    this.clutchEngagement = this.clutchTorque = this.shiftTimer = 0;
  }

  get shifting() {
    return this.shiftTimer > 0;
  }

  ratio(gear = this.gear) {
    if (gear === 0) return 0;
    return (gear < 0 ? this.spec.reverse : this.spec.gears[gear - 1]) * this.spec.finalDrive;
  }

  shiftTo(gear: number) {
    gear = clamp(gear, -1, this.spec.gears.length);
    if (gear === this.targetGear || this.shifting) return false;
    this.targetGear = gear;
    this.shiftTimer = this.spec.shiftTime;
    return true;
  }

  /**
   * Advance engine and wheel speeds by dt.
   * @param omega       wheel speeds [FL, FR, RL, RR], updated in place
   * @param inertia     wheel inertias
   * @param roadTorque  torque from the tyres on each wheel
   * @param brakeTorque maximum friction torque holding each wheel
   */
  update(
    throttle: number,
    omega: number[],
    inertia: ArrayLike<number>,
    roadTorque: ArrayLike<number>,
    brakeTorque: ArrayLike<number>,
    dt: number,
  ) {
    const { engine, spec } = this;

    // --- Automated clutch and gear change
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      const handover = spec.dualClutch && this.gear > 0 && this.targetGear > this.gear;
      if (!handover) this.gear = 0;
      const ratio = this.ratio(this.targetGear);
      const wanted = Math.max(Math.abs((omega[2] + omega[3]) * 0.5) * Math.abs(ratio) * RPM, engine.spec.idleRpm);
      // Cut on upshifts, blip on downshifts to match revs.
      if (!handover) throttle = clamp((Math.min(wanted, engine.spec.redlineRpm) - engine.omega * RPM) / 600, 0, 1);
      if (this.shiftTimer <= 0) this.gear = this.targetGear;
    }
    const g = this.ratio();
    const inputRpm = (omega[2] + omega[3]) * 0.5 * g * RPM;
    if (g === 0) {
      this.clutchEngagement = 0;
    } else {
      // Bite progressively with revs when pulling away; fully closed once rolling.
      const launch = 0.62 * smoothstep(1000, 4200, engine.omega * RPM);
      const rolling = smoothstep(900, 1500, inputRpm);
      const target = launch > rolling ? launch : rolling;
      this.clutchEngagement += clamp(target - this.clutchEngagement, -12 * dt, 9 * dt);
    }

    // --- Free acceleration
    const engineTorque = engine.update(throttle, dt);
    const invE = 1 / engine.spec.inertia;
    const i0 = inertia[0];
    const i1 = inertia[1];
    const i2 = inertia[2];
    const i3 = inertia[3];
    const inv0 = 1 / i0;
    const inv1 = 1 / i1;
    const inv2 = 1 / i2;
    const inv3 = 1 / i3;

    let eOmega = engine.omega + engineTorque * invE * dt;
    let w0 = omega[0] + roadTorque[0] * inv0 * dt;
    let w1 = omega[1] + roadTorque[1] * inv1 * dt;
    let w2 = omega[2] + roadTorque[2] * inv2 * dt;
    let w3 = omega[3] + roadTorque[3] * inv3 * dt;

    // --- Friction couplings
    const half = g * 0.5;
    const clutchMass = 1 / (invE + half * half * (inv2 + inv3));
    const clutchMax = this.clutchEngagement * spec.clutchCapacity * dt;

    const axleTorque = this.clutchTorque * g;
    const absAxleTorque = axleTorque < 0 ? -axleTorque : axleTorque;
    const driving = axleTorque * (w2 + w3) >= 0;
    const lsdMax = (spec.lsdPreload + (driving ? spec.lsdRampPower : spec.lsdRampCoast) * absAxleTorque) * dt;
    const lsdMass = 1 / (inv2 + inv3);
    const loss = (1 - spec.efficiency) * absAxleTorque * 0.5;

    const maxB0 = brakeTorque[0] * dt;
    const maxB1 = brakeTorque[1] * dt;
    const maxB2 = (brakeTorque[2] + loss) * dt;
    const maxB3 = (brakeTorque[3] + loss) * dt;

    let clutchJ = 0;
    let lsdJ = 0;
    let bj0 = 0;
    let bj1 = 0;
    let bj2 = 0;
    let bj3 = 0;

    for (let iter = 0; iter < 12; iter++) {
      if (g !== 0) {
        const slip = eOmega - half * (w2 + w3);
        const next = clamp(clutchJ + slip * clutchMass, -clutchMax, clutchMax);
        const d = next - clutchJ;
        clutchJ = next;
        eOmega -= d * invE;
        const dh = d * half;
        w2 += dh * inv2;
        w3 += dh * inv3;
      }
      {
        const next = clamp(lsdJ + (w2 - w3) * lsdMass, -lsdMax, lsdMax);
        const d = next - lsdJ;
        lsdJ = next;
        w2 -= d * inv2;
        w3 += d * inv3;
      }
      {
        const next = clamp(bj0 - w0 * i0, -maxB0, maxB0);
        w0 += (next - bj0) * inv0;
        bj0 = next;
      }
      {
        const next = clamp(bj1 - w1 * i1, -maxB1, maxB1);
        w1 += (next - bj1) * inv1;
        bj1 = next;
      }
      {
        const next = clamp(bj2 - w2 * i2, -maxB2, maxB2);
        w2 += (next - bj2) * inv2;
        bj2 = next;
      }
      {
        const next = clamp(bj3 - w3 * i3, -maxB3, maxB3);
        w3 += (next - bj3) * inv3;
        bj3 = next;
      }
    }

    omega[0] = w0;
    omega[1] = w1;
    omega[2] = w2;
    omega[3] = w3;
    this.clutchTorque = clutchJ / dt;
    engine.omega = eOmega < 0 ? 0 : eOmega;
  }

  /** Packed variant reading [0]=throttle, [1]=dt from `buf` (zero HeapNumber boxing). */
  updatePacked(
    buf: Float64Array,
    omega: number[],
    inertia: ArrayLike<number>,
    roadTorque: ArrayLike<number>,
    brakeTorque: ArrayLike<number>,
  ) {
    let throttle = buf[0];
    const dt = buf[1];
    const { engine, spec } = this;

    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      const handover = spec.dualClutch && this.gear > 0 && this.targetGear > this.gear;
      if (!handover) this.gear = 0;
      const ratio = this.ratio(this.targetGear);
      const wanted = Math.max(Math.abs((omega[2] + omega[3]) * 0.5) * Math.abs(ratio) * RPM, engine.spec.idleRpm);
      if (!handover) throttle = clamp((Math.min(wanted, engine.spec.redlineRpm) - engine.omega * RPM) / 600, 0, 1);
      if (this.shiftTimer <= 0) this.gear = this.targetGear;
    }
    const g = this.ratio();
    const inputRpm = (omega[2] + omega[3]) * 0.5 * g * RPM;
    if (g === 0) {
      this.clutchEngagement = 0;
    } else {
      const launch = 0.62 * smoothstep(1000, 4200, engine.omega * RPM);
      const rolling = smoothstep(900, 1500, inputRpm);
      const target = launch > rolling ? launch : rolling;
      this.clutchEngagement += clamp(target - this.clutchEngagement, -12 * dt, 9 * dt);
    }

    buf[0] = throttle;
    engine.updatePacked(buf);
    const engineTorque = engine.torque;
    const invE = 1 / engine.spec.inertia;
    const i0 = inertia[0];
    const i1 = inertia[1];
    const i2 = inertia[2];
    const i3 = inertia[3];
    const inv0 = 1 / i0;
    const inv1 = 1 / i1;
    const inv2 = 1 / i2;
    const inv3 = 1 / i3;

    let eOmega = engine.omega + engineTorque * invE * dt;
    let w0 = omega[0] + roadTorque[0] * inv0 * dt;
    let w1 = omega[1] + roadTorque[1] * inv1 * dt;
    let w2 = omega[2] + roadTorque[2] * inv2 * dt;
    let w3 = omega[3] + roadTorque[3] * inv3 * dt;

    const half = g * 0.5;
    const clutchMass = 1 / (invE + half * half * (inv2 + inv3));
    const clutchMax = this.clutchEngagement * spec.clutchCapacity * dt;

    const axleTorque = this.clutchTorque * g;
    const absAxleTorque = axleTorque < 0 ? -axleTorque : axleTorque;
    const driving = axleTorque * (w2 + w3) >= 0;
    const lsdMax = (spec.lsdPreload + (driving ? spec.lsdRampPower : spec.lsdRampCoast) * absAxleTorque) * dt;
    const lsdMass = 1 / (inv2 + inv3);
    const loss = (1 - spec.efficiency) * absAxleTorque * 0.5;

    const maxB0 = brakeTorque[0] * dt;
    const maxB1 = brakeTorque[1] * dt;
    const maxB2 = (brakeTorque[2] + loss) * dt;
    const maxB3 = (brakeTorque[3] + loss) * dt;

    let clutchJ = 0;
    let lsdJ = 0;
    let bj0 = 0;
    let bj1 = 0;
    let bj2 = 0;
    let bj3 = 0;

    for (let iter = 0; iter < 12; iter++) {
      if (g !== 0) {
        const slip = eOmega - half * (w2 + w3);
        const next = clamp(clutchJ + slip * clutchMass, -clutchMax, clutchMax);
        const d = next - clutchJ;
        clutchJ = next;
        eOmega -= d * invE;
        const dh = d * half;
        w2 += dh * inv2;
        w3 += dh * inv3;
      }
      {
        const next = clamp(lsdJ + (w2 - w3) * lsdMass, -lsdMax, lsdMax);
        const d = next - lsdJ;
        lsdJ = next;
        w2 -= d * inv2;
        w3 += d * inv3;
      }
      {
        const next = clamp(bj0 - w0 * i0, -maxB0, maxB0);
        w0 += (next - bj0) * inv0;
        bj0 = next;
      }
      {
        const next = clamp(bj1 - w1 * i1, -maxB1, maxB1);
        w1 += (next - bj1) * inv1;
        bj1 = next;
      }
      {
        const next = clamp(bj2 - w2 * i2, -maxB2, maxB2);
        w2 += (next - bj2) * inv2;
        bj2 = next;
      }
      {
        const next = clamp(bj3 - w3 * i3, -maxB3, maxB3);
        w3 += (next - bj3) * inv3;
        bj3 = next;
      }
    }

    omega[0] = w0;
    omega[1] = w1;
    omega[2] = w2;
    omega[3] = w3;
    this.clutchTorque = clutchJ / dt;
    engine.omega = eOmega < 0 ? 0 : eOmega;
  }
}
