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
  private readonly isAwd: boolean;
  private readonly frontShare: number;
  private readonly centerDiffPreload: number;
  private readonly centerDiffRamp: number;

  constructor(
    readonly spec: CarSpec['drivetrain'],
    engine: CarSpec['engine'],
    car?: Pick<CarSpec, 'drive' | 'frontTorqueShare' | 'centerDiffPreload' | 'centerDiffRamp'>,
  ) {
    this.engine = new Engine(engine);
    this.isAwd = (car?.drive ?? spec.drive) === 'awd';
    this.frontShare = clamp(car?.frontTorqueShare ?? spec.frontTorqueShare ?? 0.45, 0.05, 0.95);
    this.centerDiffPreload = car?.centerDiffPreload ?? spec.centerDiffPreload ?? 120;
    this.centerDiffRamp = car?.centerDiffRamp ?? spec.centerDiffRamp ?? 0.45;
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
    const { engine, spec, isAwd } = this;

    // --- Automated clutch and gear change
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      const handover = spec.dualClutch && this.gear > 0 && this.targetGear > this.gear;
      if (!handover) this.gear = 0;
      const ratio = this.ratio(this.targetGear);
      const wheelAvg = isAwd ? (omega[0] + omega[1] + omega[2] + omega[3]) * 0.25 : (omega[2] + omega[3]) * 0.5;
      const wanted = Math.max(Math.abs(wheelAvg) * Math.abs(ratio) * RPM, engine.spec.idleRpm);
      // Cut on upshifts, blip on downshifts to match revs.
      if (!handover) throttle = clamp((Math.min(wanted, engine.spec.redlineRpm) - engine.omega * RPM) / 600, 0, 1);
      if (this.shiftTimer <= 0) this.gear = this.targetGear;
    }
    const g = this.ratio();
    const drivenAvg = isAwd ? (omega[0] + omega[1] + omega[2] + omega[3]) * 0.25 : (omega[2] + omega[3]) * 0.5;
    const inputRpm = drivenAvg * g * RPM;
    if (g === 0) {
      this.clutchEngagement = 0;
    } else if (isAwd) {
      // Group B rally launch in 1st gear: slip clutch cleanly into the turbo powerband under throttle,
      // while engaging smoothly from just above idle (zero idle creep) and staying locked in gears 2-5.
      const launchBias = this.gear === 1 ? throttle : 0;
      const launchStart = engine.spec.idleRpm + 150 + launchBias * 2100;
      const launch = 0.8 * smoothstep(launchStart, launchStart + 1800, engine.omega * RPM);
      const rolling = smoothstep(900 + launchBias * 1400, 1500 + launchBias * 1700, inputRpm);
      const target = launch > rolling ? launch : rolling;
      this.clutchEngagement += clamp(target - this.clutchEngagement, -12 * dt, 10 * dt);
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
    let clutchJ = 0;
    if (isAwd) {
      const f = this.frontShare;
      const r = 1 - f;
      const gf = g * f * 0.5;
      const gr = g * r * 0.5;
      const clutchMass = 1 / (invE + gf * gf * (inv0 + inv1) + gr * gr * (inv2 + inv3));
      const clutchMax = this.clutchEngagement * spec.clutchCapacity * dt;

      const totalTorque = this.clutchTorque * g;
      const absTotalTorque = totalTorque < 0 ? -totalTorque : totalTorque;
      const drivingF = totalTorque * (w0 + w1) >= 0;
      const drivingR = totalTorque * (w2 + w3) >= 0;
      const lsdMaxF = (spec.lsdPreload + (drivingF ? spec.lsdRampPower : spec.lsdRampCoast) * absTotalTorque * f) * dt;
      const lsdMaxR = (spec.lsdPreload + (drivingR ? spec.lsdRampPower : spec.lsdRampCoast) * absTotalTorque * r) * dt;
      const lsdMassF = 1 / (inv0 + inv1);
      const lsdMassR = 1 / (inv2 + inv3);

      // Smoothly relax center diff lock when hydraulic rally handbrake is pulled (high rear vs front brake torque)
      const frontBrakeAvg = (brakeTorque[0] + brakeTorque[1]) * 0.5;
      const rearBrakeAvg = (brakeTorque[2] + brakeTorque[3]) * 0.5;
      const handbrakeRelease = smoothstep(500, 1400, rearBrakeAvg - frontBrakeAvg);
      const centerMax = (this.centerDiffPreload + this.centerDiffRamp * absTotalTorque) * (1 - 0.98 * handbrakeRelease) * dt;
      const centerMass = 4 / (inv0 + inv1 + inv2 + inv3);

      const lossF = (1 - spec.efficiency) * absTotalTorque * f * 0.5;
      const lossR = (1 - spec.efficiency) * absTotalTorque * r * 0.5;

      const maxB0 = (brakeTorque[0] + lossF) * dt;
      const maxB1 = (brakeTorque[1] + lossF) * dt;
      const maxB2 = (brakeTorque[2] + lossR) * dt;
      const maxB3 = (brakeTorque[3] + lossR) * dt;

      let lsdFJ = 0;
      let lsdRJ = 0;
      let centerJ = 0;
      let bj0 = 0;
      let bj1 = 0;
      let bj2 = 0;
      let bj3 = 0;

      for (let iter = 0; iter < 16; iter++) {
        if (g !== 0) {
          const slip = eOmega - (gf * (w0 + w1) + gr * (w2 + w3));
          const next = clamp(clutchJ + slip * clutchMass, -clutchMax, clutchMax);
          const d = next - clutchJ;
          clutchJ = next;
          eOmega -= d * invE;
          const df = d * gf;
          const dr = d * gr;
          w0 += df * inv0;
          w1 += df * inv1;
          w2 += dr * inv2;
          w3 += dr * inv3;
        }
        {
          const next = clamp(lsdFJ + (w0 - w1) * lsdMassF, -lsdMaxF, lsdMaxF);
          const d = next - lsdFJ;
          lsdFJ = next;
          w0 -= d * inv0;
          w1 += d * inv1;
        }
        {
          const next = clamp(lsdRJ + (w2 - w3) * lsdMassR, -lsdMaxR, lsdMaxR);
          const d = next - lsdRJ;
          lsdRJ = next;
          w2 -= d * inv2;
          w3 += d * inv3;
        }
        {
          const diff = (w0 + w1 - w2 - w3) * 0.5;
          const next = clamp(centerJ + diff * centerMass, -centerMax, centerMax);
          const d = next - centerJ;
          centerJ = next;
          const dh = d * 0.5;
          w0 -= dh * inv0;
          w1 -= dh * inv1;
          w2 += dh * inv2;
          w3 += dh * inv3;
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
    const { engine, spec, isAwd } = this;

    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      const handover = spec.dualClutch && this.gear > 0 && this.targetGear > this.gear;
      if (!handover) this.gear = 0;
      const ratio = this.ratio(this.targetGear);
      const wheelAvg = isAwd ? (omega[0] + omega[1] + omega[2] + omega[3]) * 0.25 : (omega[2] + omega[3]) * 0.5;
      const wanted = Math.max(Math.abs(wheelAvg) * Math.abs(ratio) * RPM, engine.spec.idleRpm);
      if (!handover) throttle = clamp((Math.min(wanted, engine.spec.redlineRpm) - engine.omega * RPM) / 600, 0, 1);
      if (this.shiftTimer <= 0) this.gear = this.targetGear;
    }
    const g = this.ratio();
    const drivenAvg = isAwd ? (omega[0] + omega[1] + omega[2] + omega[3]) * 0.25 : (omega[2] + omega[3]) * 0.5;
    const inputRpm = drivenAvg * g * RPM;
    if (g === 0) {
      this.clutchEngagement = 0;
    } else if (isAwd) {
      const launchBias = this.gear === 1 ? throttle : 0;
      const launchStart = engine.spec.idleRpm + 150 + launchBias * 2100;
      const launch = 0.8 * smoothstep(launchStart, launchStart + 1800, engine.omega * RPM);
      const rolling = smoothstep(900 + launchBias * 1400, 1500 + launchBias * 1700, inputRpm);
      const target = launch > rolling ? launch : rolling;
      this.clutchEngagement += clamp(target - this.clutchEngagement, -12 * dt, 10 * dt);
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

    let clutchJ = 0;
    if (isAwd) {
      const f = this.frontShare;
      const r = 1 - f;
      const gf = g * f * 0.5;
      const gr = g * r * 0.5;
      const clutchMass = 1 / (invE + gf * gf * (inv0 + inv1) + gr * gr * (inv2 + inv3));
      const clutchMax = this.clutchEngagement * spec.clutchCapacity * dt;

      const totalTorque = this.clutchTorque * g;
      const absTotalTorque = totalTorque < 0 ? -totalTorque : totalTorque;
      const drivingF = totalTorque * (w0 + w1) >= 0;
      const drivingR = totalTorque * (w2 + w3) >= 0;
      const lsdMaxF = (spec.lsdPreload + (drivingF ? spec.lsdRampPower : spec.lsdRampCoast) * absTotalTorque * f) * dt;
      const lsdMaxR = (spec.lsdPreload + (drivingR ? spec.lsdRampPower : spec.lsdRampCoast) * absTotalTorque * r) * dt;
      const lsdMassF = 1 / (inv0 + inv1);
      const lsdMassR = 1 / (inv2 + inv3);

      const frontBrakeAvg = (brakeTorque[0] + brakeTorque[1]) * 0.5;
      const rearBrakeAvg = (brakeTorque[2] + brakeTorque[3]) * 0.5;
      const handbrakeRelease = smoothstep(500, 1400, rearBrakeAvg - frontBrakeAvg);
      const centerMax = (this.centerDiffPreload + this.centerDiffRamp * absTotalTorque) * (1 - 0.98 * handbrakeRelease) * dt;
      const centerMass = 4 / (inv0 + inv1 + inv2 + inv3);

      const lossF = (1 - spec.efficiency) * absTotalTorque * f * 0.5;
      const lossR = (1 - spec.efficiency) * absTotalTorque * r * 0.5;

      const maxB0 = (brakeTorque[0] + lossF) * dt;
      const maxB1 = (brakeTorque[1] + lossF) * dt;
      const maxB2 = (brakeTorque[2] + lossR) * dt;
      const maxB3 = (brakeTorque[3] + lossR) * dt;

      let lsdFJ = 0;
      let lsdRJ = 0;
      let centerJ = 0;
      let bj0 = 0;
      let bj1 = 0;
      let bj2 = 0;
      let bj3 = 0;

      for (let iter = 0; iter < 16; iter++) {
        if (g !== 0) {
          const slip = eOmega - (gf * (w0 + w1) + gr * (w2 + w3));
          const next = clamp(clutchJ + slip * clutchMass, -clutchMax, clutchMax);
          const d = next - clutchJ;
          clutchJ = next;
          eOmega -= d * invE;
          const df = d * gf;
          const dr = d * gr;
          w0 += df * inv0;
          w1 += df * inv1;
          w2 += dr * inv2;
          w3 += dr * inv3;
        }
        {
          const next = clamp(lsdFJ + (w0 - w1) * lsdMassF, -lsdMaxF, lsdMaxF);
          const d = next - lsdFJ;
          lsdFJ = next;
          w0 -= d * inv0;
          w1 += d * inv1;
        }
        {
          const next = clamp(lsdRJ + (w2 - w3) * lsdMassR, -lsdMaxR, lsdMaxR);
          const d = next - lsdRJ;
          lsdRJ = next;
          w2 -= d * inv2;
          w3 += d * inv3;
        }
        {
          const diff = (w0 + w1 - w2 - w3) * 0.5;
          const next = clamp(centerJ + diff * centerMass, -centerMax, centerMax);
          const d = next - centerJ;
          centerJ = next;
          const dh = d * 0.5;
          w0 -= dh * inv0;
          w1 -= dh * inv1;
          w2 += dh * inv2;
          w3 += dh * inv3;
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
    }

    omega[0] = w0;
    omega[1] = w1;
    omega[2] = w2;
    omega[3] = w3;
    this.clutchTorque = clutchJ / dt;
    engine.omega = eOmega < 0 ? 0 : eOmega;
  }
}
