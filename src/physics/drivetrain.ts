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
    this.engine.boost = 0;
    this.engine.overdrive = 1;
    this.engine.limiting = false;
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
    const awd = spec.drive === 'awd';
    const frontSplit = awd ? clamp(spec.frontSplit ?? 0.4, 0.05, 0.95) : 0;
    const rearSplit = 1 - frontSplit;
    const shaftOmega = awd
      ? frontSplit * 0.5 * (omega[0] + omega[1]) + rearSplit * 0.5 * (omega[2] + omega[3])
      : (omega[2] + omega[3]) * 0.5;

    // --- Automated clutch and gear change
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      const handover = spec.dualClutch && this.gear > 0 && this.targetGear > this.gear;
      if (!handover) this.gear = 0;
      const ratio = this.ratio(this.targetGear);
      const wanted = Math.max(Math.abs(shaftOmega) * Math.abs(ratio) * RPM, engine.spec.idleRpm);
      // Cut on upshifts, blip on downshifts to match revs.
      if (!handover) throttle = clamp((Math.min(wanted, engine.spec.redlineRpm) - engine.omega * RPM) / 600, 0, 1);
      if (this.shiftTimer <= 0) this.gear = this.targetGear;
    }
    const g = this.ratio();
    const inputRpm = shaftOmega * g * RPM;
    if (g === 0) {
      this.clutchEngagement = 0;
    } else if (engine.spec.electric) {
      this.clutchEngagement = 1;
    } else {
      // Bite crisply with revs when launching; fully closed once rolling.
      const launch = 0.78 * smoothstep(950, 3200, engine.omega * RPM);
      const rolling = smoothstep(820, 1380, inputRpm);
      const target = launch > rolling ? launch : rolling;
      this.clutchEngagement += clamp(target - this.clutchEngagement, -14 * dt, 16 * dt);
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
    const clutchMax = this.clutchEngagement * spec.clutchCapacity * dt;
    const axleTorque = this.clutchTorque * g;
    const absAxleTorque = axleTorque < 0 ? -axleTorque : axleTorque;

    let clutchJ = 0;
    let bj0 = 0;
    let bj1 = 0;
    let bj2 = 0;
    let bj3 = 0;

    if (!awd) {
      // Fast RWD path (exact original solver)
      const half = g * 0.5;
      const clutchMass = 1 / (invE + half * half * (inv2 + inv3));
      const driving = axleTorque * (w2 + w3) >= 0;
      const lsdMax = (spec.lsdPreload + (driving ? spec.lsdRampPower : spec.lsdRampCoast) * absAxleTorque) * dt;
      const lsdMass = 1 / (inv2 + inv3);
      const loss = (1 - spec.efficiency) * absAxleTorque * 0.5;

      const maxB0 = brakeTorque[0] * dt;
      const maxB1 = brakeTorque[1] * dt;
      const maxB2 = (brakeTorque[2] + loss) * dt;
      const maxB3 = (brakeTorque[3] + loss) * dt;

      let lsdJ = 0;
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
    } else {
      // True torque-splitting AWD path: center diff + front LSD + rear LSD (zero heap allocs)
      const jf = g * frontSplit * 0.5;
      const jr = g * rearSplit * 0.5;
      const clutchMass = 1 / (invE + jf * jf * (inv0 + inv1) + jr * jr * (inv2 + inv3));
      const driving = axleTorque * (frontSplit * (w0 + w1) + rearSplit * (w2 + w3)) >= 0;

      const centerMass = 1 / (0.25 * (inv0 + inv1 + inv2 + inv3));
      const centerMax = ((spec.centerPreload ?? 55) + 0.35 * absAxleTorque) * dt;

      const lsdFrontMass = 1 / (inv0 + inv1);
      const lsdRearMass = 1 / (inv2 + inv3);
      const ramp = driving ? spec.lsdRampPower : spec.lsdRampCoast;
      const lsdFrontMax = (spec.lsdPreload * 0.6 + ramp * 0.5 * absAxleTorque * frontSplit) * dt;
      const lsdRearMax = (spec.lsdPreload + ramp * absAxleTorque * rearSplit) * dt;

      const lossF = (1 - spec.efficiency) * absAxleTorque * frontSplit * 0.5;
      const lossR = (1 - spec.efficiency) * absAxleTorque * rearSplit * 0.5;
      const maxB0 = (brakeTorque[0] + lossF) * dt;
      const maxB1 = (brakeTorque[1] + lossF) * dt;
      const maxB2 = (brakeTorque[2] + lossR) * dt;
      const maxB3 = (brakeTorque[3] + lossR) * dt;

      let centerJ = 0;
      let lsdFJ = 0;
      let lsdRJ = 0;
      for (let iter = 0; iter < 12; iter++) {
        if (g !== 0) {
          const slip = eOmega - (jf * (w0 + w1) + jr * (w2 + w3));
          const next = clamp(clutchJ + slip * clutchMass, -clutchMax, clutchMax);
          const d = next - clutchJ;
          clutchJ = next;
          eOmega -= d * invE;
          const df = d * jf;
          const dr = d * jr;
          w0 += df * inv0;
          w1 += df * inv1;
          w2 += dr * inv2;
          w3 += dr * inv3;
        }
        {
          const cNext = clamp(centerJ + 0.5 * (w0 + w1 - w2 - w3) * centerMass, -centerMax, centerMax);
          const dc = (cNext - centerJ) * 0.5;
          centerJ = cNext;
          w0 -= dc * inv0;
          w1 -= dc * inv1;
          w2 += dc * inv2;
          w3 += dc * inv3;
        }
        {
          const fNext = clamp(lsdFJ + (w0 - w1) * lsdFrontMass, -lsdFrontMax, lsdFrontMax);
          const d = fNext - lsdFJ;
          lsdFJ = fNext;
          w0 -= d * inv0;
          w1 += d * inv1;
        }
        {
          const rNext = clamp(lsdRJ + (w2 - w3) * lsdRearMass, -lsdRearMax, lsdRearMax);
          const d = rNext - lsdRJ;
          lsdRJ = rNext;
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
    const awd = spec.drive === 'awd';
    const frontSplit = awd ? clamp(spec.frontSplit ?? 0.4, 0.05, 0.95) : 0;
    const rearSplit = 1 - frontSplit;
    const shaftOmega = awd
      ? frontSplit * 0.5 * (omega[0] + omega[1]) + rearSplit * 0.5 * (omega[2] + omega[3])
      : (omega[2] + omega[3]) * 0.5;

    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      const handover = spec.dualClutch && this.gear > 0 && this.targetGear > this.gear;
      if (!handover) this.gear = 0;
      const ratio = this.ratio(this.targetGear);
      const wanted = Math.max(Math.abs(shaftOmega) * Math.abs(ratio) * RPM, engine.spec.idleRpm);
      if (!handover) throttle = clamp((Math.min(wanted, engine.spec.redlineRpm) - engine.omega * RPM) / 600, 0, 1);
      if (this.shiftTimer <= 0) this.gear = this.targetGear;
    }
    const g = this.ratio();
    const inputRpm = shaftOmega * g * RPM;
    if (g === 0) {
      this.clutchEngagement = 0;
    } else if (engine.spec.electric) {
      this.clutchEngagement = 1;
    } else {
      const launch = 0.78 * smoothstep(950, 3200, engine.omega * RPM);
      const rolling = smoothstep(820, 1380, inputRpm);
      const target = launch > rolling ? launch : rolling;
      this.clutchEngagement += clamp(target - this.clutchEngagement, -14 * dt, 16 * dt);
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

    const clutchMax = this.clutchEngagement * spec.clutchCapacity * dt;
    const axleTorque = this.clutchTorque * g;
    const absAxleTorque = axleTorque < 0 ? -axleTorque : axleTorque;

    let clutchJ = 0;
    let bj0 = 0;
    let bj1 = 0;
    let bj2 = 0;
    let bj3 = 0;

    if (!awd) {
      const half = g * 0.5;
      const clutchMass = 1 / (invE + half * half * (inv2 + inv3));
      const driving = axleTorque * (w2 + w3) >= 0;
      const lsdMax = (spec.lsdPreload + (driving ? spec.lsdRampPower : spec.lsdRampCoast) * absAxleTorque) * dt;
      const lsdMass = 1 / (inv2 + inv3);
      const loss = (1 - spec.efficiency) * absAxleTorque * 0.5;

      const maxB0 = brakeTorque[0] * dt;
      const maxB1 = brakeTorque[1] * dt;
      const maxB2 = (brakeTorque[2] + loss) * dt;
      const maxB3 = (brakeTorque[3] + loss) * dt;

      let lsdJ = 0;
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
    } else {
      const jf = g * frontSplit * 0.5;
      const jr = g * rearSplit * 0.5;
      const clutchMass = 1 / (invE + jf * jf * (inv0 + inv1) + jr * jr * (inv2 + inv3));
      const driving = axleTorque * (frontSplit * (w0 + w1) + rearSplit * (w2 + w3)) >= 0;

      const centerMass = 1 / (0.25 * (inv0 + inv1 + inv2 + inv3));
      const centerMax = ((spec.centerPreload ?? 55) + 0.35 * absAxleTorque) * dt;

      const lsdFrontMass = 1 / (inv0 + inv1);
      const lsdRearMass = 1 / (inv2 + inv3);
      const ramp = driving ? spec.lsdRampPower : spec.lsdRampCoast;
      const lsdFrontMax = (spec.lsdPreload * 0.6 + ramp * 0.5 * absAxleTorque * frontSplit) * dt;
      const lsdRearMax = (spec.lsdPreload + ramp * absAxleTorque * rearSplit) * dt;

      const lossF = (1 - spec.efficiency) * absAxleTorque * frontSplit * 0.5;
      const lossR = (1 - spec.efficiency) * absAxleTorque * rearSplit * 0.5;
      const maxB0 = (brakeTorque[0] + lossF) * dt;
      const maxB1 = (brakeTorque[1] + lossF) * dt;
      const maxB2 = (brakeTorque[2] + lossR) * dt;
      const maxB3 = (brakeTorque[3] + lossR) * dt;

      let centerJ = 0;
      let lsdFJ = 0;
      let lsdRJ = 0;
      for (let iter = 0; iter < 12; iter++) {
        if (g !== 0) {
          const slip = eOmega - (jf * (w0 + w1) + jr * (w2 + w3));
          const next = clamp(clutchJ + slip * clutchMass, -clutchMax, clutchMax);
          const d = next - clutchJ;
          clutchJ = next;
          eOmega -= d * invE;
          const df = d * jf;
          const dr = d * jr;
          w0 += df * inv0;
          w1 += df * inv1;
          w2 += dr * inv2;
          w3 += dr * inv3;
        }
        {
          const cNext = clamp(centerJ + 0.5 * (w0 + w1 - w2 - w3) * centerMass, -centerMax, centerMax);
          const dc = (cNext - centerJ) * 0.5;
          centerJ = cNext;
          w0 -= dc * inv0;
          w1 -= dc * inv1;
          w2 += dc * inv2;
          w3 += dc * inv3;
        }
        {
          const fNext = clamp(lsdFJ + (w0 - w1) * lsdFrontMass, -lsdFrontMax, lsdFrontMax);
          const d = fNext - lsdFJ;
          lsdFJ = fNext;
          w0 -= d * inv0;
          w1 += d * inv1;
        }
        {
          const rNext = clamp(lsdRJ + (w2 - w3) * lsdRearMass, -lsdRearMax, lsdRearMax);
          const d = rNext - lsdRJ;
          lsdRJ = rNext;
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
    }

    omega[0] = w0;
    omega[1] = w1;
    omega[2] = w2;
    omega[3] = w3;
    this.clutchTorque = clutchJ / dt;
    engine.omega = eOmega < 0 ? 0 : eOmega;
  }
}
