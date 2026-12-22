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
  update(throttle: number, omega: number[], inertia: number[], roadTorque: number[], brakeTorque: number[], dt: number) {
    const { engine, spec } = this;

    // --- Automated clutch and gear change
    if (this.shiftTimer > 0) {
      this.shiftTimer -= dt;
      const handover = this.spec.dualClutch && this.gear > 0 && this.targetGear > this.gear;
      if (!handover) this.gear = 0;
      const ratio = this.ratio(this.targetGear);
      const wanted = Math.max((Math.abs((omega[2] + omega[3]) / 2) * Math.abs(ratio)) * RPM, engine.spec.idleRpm);
      // Cut on upshifts, blip on downshifts to match revs.
      if (!handover) throttle = clamp((Math.min(wanted, engine.spec.redlineRpm) - engine.rpm) / 600, 0, 1);
      if (this.shiftTimer <= 0) this.gear = this.targetGear;
    }
    const g = this.ratio();
    const inputRpm = ((omega[2] + omega[3]) / 2) * g * RPM;
    if (g === 0) {
      this.clutchEngagement = 0;
    } else {
      // Bite progressively with revs when pulling away; fully closed once rolling.
      const launch = 0.62 * smoothstep(1000, 4200, engine.rpm);
      const rolling = smoothstep(900, 1500, inputRpm);
      const target = Math.max(launch, rolling);
      this.clutchEngagement += clamp(target - this.clutchEngagement, -12 * dt, 9 * dt);
    }

    // --- Free acceleration
    const engineTorque = engine.update(throttle, dt);
    engine.omega += (engineTorque / engine.spec.inertia) * dt;
    for (let i = 0; i < 4; i++) omega[i] += (roadTorque[i] / inertia[i]) * dt;

    // --- Friction couplings
    const invE = 1 / engine.spec.inertia;
    const invL = 1 / inertia[2];
    const invR = 1 / inertia[3];
    const half = g / 2;
    const clutchMass = 1 / (invE + half * half * (invL + invR));
    const clutchMax = this.clutchEngagement * spec.clutchCapacity * dt;

    const axleTorque = this.clutchTorque * g;
    const driving = axleTorque * (omega[2] + omega[3]) >= 0;
    const lsdMax = (spec.lsdPreload + (driving ? spec.lsdRampPower : spec.lsdRampCoast) * Math.abs(axleTorque)) * dt;
    const lsdMass = 1 / (invL + invR);
    const loss = (1 - spec.efficiency) * Math.abs(axleTorque) * 0.5;

    let clutchJ = 0;
    let lsdJ = 0;
    const brakeJ = [0, 0, 0, 0];
    for (let iter = 0; iter < 12; iter++) {
      if (g !== 0) {
        const slip = engine.omega - (half * (omega[2] + omega[3]));
        const next = clamp(clutchJ + slip * clutchMass, -clutchMax, clutchMax);
        const d = next - clutchJ;
        clutchJ = next;
        engine.omega -= d * invE;
        omega[2] += d * half * invL;
        omega[3] += d * half * invR;
      }
      {
        const next = clamp(lsdJ + (omega[2] - omega[3]) * lsdMass, -lsdMax, lsdMax);
        const d = next - lsdJ;
        lsdJ = next;
        omega[2] -= d * invL;
        omega[3] += d * invR;
      }
      for (let i = 0; i < 4; i++) {
        const max = (brakeTorque[i] + (i >= 2 ? loss : 0)) * dt;
        const next = clamp(brakeJ[i] - omega[i] * inertia[i], -max, max);
        omega[i] += (next - brakeJ[i]) / inertia[i];
        brakeJ[i] = next;
      }
    }
    this.clutchTorque = clutchJ / dt;
    if (engine.omega < 0) engine.omega = 0;
  }
}
