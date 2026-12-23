import type { Vehicle } from './vehicle';
import { lerp, RPM } from './util';

/** Automatic gear selection from road speed and throttle. */
export class AutoShifter {
  private cooldown = 0;

  reset() {
    this.cooldown = 0;
  }

  update(car: Vehicle, throttle: number, brake: number, dt: number) {
    this.cooldown -= dt;
    const d = car.drivetrain;
    if (d.gear < 1 || d.shifting || this.cooldown > 0) return;

    // Use road speed rather than wheel speed so wheelspin does not trigger a shift.
    const rpmBase = (car.forwardSpeed / car.spec.rear.tire.radius) * RPM;
    const { redlineRpm } = car.spec.engine;
    const bDemand = brake * 0.72;
    let demand = throttle > bDemand ? throttle : bDemand;
    if (car.boosting) demand = 1;
    const up = lerp(2500, redlineRpm - 100, demand);
    const down = lerp(1300, redlineRpm * 0.56, demand);
    const rpm = rpmBase * d.ratio(d.gear);

    const limiting = d.engine.limiting && rpm > redlineRpm * 0.8;
    if ((rpm > up || limiting) && d.gear < d.spec.gears.length && brake < 0.1) {
      d.shiftTo(d.gear + 1);
      this.cooldown = car.boosting ? 0.35 : 0.55;
    } else if (rpm < down && d.gear > 1 && rpmBase * d.ratio(d.gear - 1) < up * 0.92) {
      d.shiftTo(d.gear - 1);
      this.cooldown = 0.3;
    }
  }
}
