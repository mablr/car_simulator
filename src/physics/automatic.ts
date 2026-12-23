import type { Vehicle } from './vehicle';
import { clamp, lerp, RPM } from './util';

/** Automatic gear selection from road speed, throttle, braking, grade & Nitro hold. */
export class AutoShifter {
  private cooldown = 0;
  private demand = 0;
  private boostHold = 0;
  private lastShiftDir: -1 | 0 | 1 = 0;
  private sinceLastShift = 10;

  reset() {
    this.cooldown = 0;
    this.demand = 0;
    this.boostHold = 0;
    this.lastShiftDir = 0;
    this.sinceLastShift = 10;
  }

  update(car: Vehicle, throttle: number, brake: number, dt: number) {
    this.cooldown -= dt;
    this.sinceLastShift += dt;
    if (this.boostHold > 0) this.boostHold = Math.max(0, this.boostHold - dt);
    if (car.flying) return;

    // Track smoothed sport demand: fast attack (instant kickdown/launch), slow decay so brief
    // throttle lifts or releasing Nitro Boost never trigger awkward upshift -> downshift hunting.
    const braking = brake > 0.15;
    const bDemand = brake * 0.85;
    const rawDemand = car.boosting ? 1 : throttle > bDemand ? throttle : bDemand;
    if (car.boosting) this.boostHold = 0.65;

    // Uphill grade compensation (forward +Z world Y component > 0 means climbing a hill like Ladeira dos Tabajaras)
    const q = car.orientation;
    const grade = 2 * (q.y * q.z - q.w * q.x);
    const hillFloor = grade > 0.03 && throttle > 0.12 ? clamp((grade - 0.03) * 3.0, 0, 0.48) : 0;
    const targetDemand = Math.max(rawDemand, hillFloor, this.boostHold > 0 ? 0.78 : 0);

    if (targetDemand >= this.demand) {
      this.demand = targetDemand;
    } else {
      // Smooth hold-gear decay on lift-off (~0.6 s time constant)
      const decay = 1 - Math.exp(-dt / 0.6);
      this.demand += (targetDemand - this.demand) * decay;
    }

    const d = car.drivetrain;
    if (d.gear < 1 || d.shifting || this.cooldown > 0) return;

    // Use road speed rather than wheel speed so wheelspin does not trigger a shift.
    const rpmBase = (car.forwardSpeed / car.spec.rear.tire.radius) * RPM;
    const { redlineRpm } = car.spec.engine;
    const demand = this.demand;
    const up = lerp(2600, redlineRpm - 100, demand);
    const down = braking
      ? lerp(1550, redlineRpm * 0.58, clamp(brake, 0, 1))
      : lerp(1300, redlineRpm * 0.52, demand);
    const rpm = rpmBase * d.ratio(d.gear);

    const limiting = d.engine.limiting && rpm > redlineRpm * 0.8;
    // Anti-hunting hysteresis: after a downshift require slightly higher RPM before upshifting back,
    // and while post-boost hold is active only upshift at real redline so releasing Nitro never causes an unwanted shift.
    const upMargin = this.lastShiftDir === -1 && this.sinceLastShift < 1.25 ? 320 : 0;
    const upGate = this.boostHold > 0 && !car.boosting ? Math.max(up, redlineRpm - 120) : up + upMargin;

    if ((rpm > upGate || limiting) && d.gear < d.spec.gears.length && brake < 0.1) {
      d.shiftTo(d.gear + 1);
      this.cooldown = car.boosting ? 0.35 : 0.55;
      this.lastShiftDir = 1;
      this.sinceLastShift = 0;
    } else if (d.gear > 1) {
      const lowerRpm = rpmBase * d.ratio(d.gear - 1);
      // After an upshift, widen the downshift hysteresis unless braking hard or engine is lugging
      const postUpGuard = !braking && this.lastShiftDir === 1 && this.sinceLastShift < 1.15;
      const downThreshold = postUpGuard ? down * 0.84 : down;
      const lowerCap = braking ? redlineRpm * 0.86 : Math.min(up * 0.86, redlineRpm * 0.88);
      if (rpm < downThreshold && lowerRpm < lowerCap) {
        d.shiftTo(d.gear - 1);
        this.cooldown = braking ? 0.16 : 0.36;
        this.lastShiftDir = -1;
        this.sinceLastShift = 0;
      }
    }
  }
}
