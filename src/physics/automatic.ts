import { clamp, lerp, RPM } from './util';
import type { Vehicle } from './vehicle';

/** Automatic gear selection from road speed, throttle, braking and slope. */
export class AutoShifter {
  private cooldown = 0;
  /** How much of the engine the driver has been asking for, 0 to 1: rises at once, fades slowly */
  private demand = 0;
  private lastShift: -1 | 0 | 1 = 0;
  private sinceShift = 0;

  update(car: Vehicle, throttle: number, brake: number, dt: number) {
    this.cooldown -= dt;
    this.sinceShift += dt;

    // Climbing takes a lower gear
    const q = car.orientation;
    const grade = 2 * (q.y * q.z - q.w * q.x);
    const climb = grade > 0.03 && throttle > 0.12 ? clamp((grade - 0.03) * 3, 0, 0.48) : 0;
    const asked = Math.max(throttle, brake * 0.85, climb);
    // Lifting off for a moment does not change gear
    this.demand = asked > this.demand ? asked : this.demand + (asked - this.demand) * (1 - Math.exp(-dt / 0.6));

    const d = car.drivetrain;
    if (d.gear < 1 || d.shifting || this.cooldown > 0) return;

    // Use road speed rather than wheel speed so wheelspin does not trigger a shift.
    const base = (car.forwardSpeed / car.spec.rear.tire.radius) * RPM;
    const { idleRpm, redlineRpm } = car.spec.engine;
    const seamless = d.spec.shiftTime < 0.05;
    const braking = brake > 0.15;
    const rpm = base * d.ratio(d.gear);
    const upFloor = seamless ? Math.max(2500, idleRpm * 1.15) : 2500;
    const up = lerp(upFloor, redlineRpm - 100, this.demand);
    const down = braking ? lerp(1550, redlineRpm * 0.58, brake) : lerp(1300, redlineRpm * 0.52, this.demand);

    // Wait a little before undoing the last change
    const late = this.lastShift === -1 && this.sinceShift < 1.25 ? Math.min(up + 320, redlineRpm - 100) : up;
    const early = !braking && this.lastShift === 1 && this.sinceShift < 1.15 ? down * 0.84 : down;
    const limiting = d.engine.limiting && rpm > redlineRpm * 0.8;
    if ((rpm > late || limiting) && d.gear < d.spec.gears.length && brake < 0.1) {
      this.change(car, 1, seamless ? 0.16 : 0.55);
    } else if (rpm < early && d.gear > 1 && base * d.ratio(d.gear - 1) < (braking ? redlineRpm * 0.86 : up * 0.86)) {
      this.change(car, -1, braking ? (seamless ? 0.11 : 0.2) : 0.36);
    }
  }

  private change(car: Vehicle, by: -1 | 1, cooldown: number) {
    car.drivetrain.shiftTo(car.drivetrain.gear + by);
    this.cooldown = cooldown;
    this.lastShift = by;
    this.sinceShift = 0;
  }
}
