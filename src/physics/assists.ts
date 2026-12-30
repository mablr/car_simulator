import { type CarSpec, yawInertia } from './carSpec';
import type { Tire } from './tire';
import { AIR_DENSITY, clamp, G, smoothstep } from './util';

/**
 * Driving aids, layered like the ones in production cars: stability control sits on top and only
 * states what it wants (extra braking on a wheel, or less slip on it), and one slip regulator per
 * wheel has the last word on brake torque. So the aids can never fight each other over a wheel.
 *
 * Slips are in units of the tyre's own grip peak: 1 = most force, above = sliding.
 */

/** Below this, m/s, wheels may lock: the car stops within a few centimetres anyway */
const CRAWL = 1.2;
/** Time constant of the hydraulics, s */
const HYDRAULICS = 0.012;

/** Anti-lock brakes: holds each wheel at the slip that brakes hardest while it still steers. */
export class Abs {
  /** Brake torque applied to each wheel, Nm */
  readonly torque = new Float64Array(4);
  active = false;
  /** What the pads have left of their friction, 0..1 */
  bite: ArrayLike<number> = [1, 1, 1, 1];
  private readonly cap = new Float64Array(4);

  constructor(private readonly spec: CarSpec) {}

  reset() {
    this.torque.fill(0);
    this.active = false;
  }

  /**
   * @param pedal   0..1
   * @param coupled inertia of the engine as each rear wheel feels it through the gears, kg m²
   * @param buf     [0] = speed, m/s, [1] = dt
   * @param onDirt  true on loose gravel/dirt for wider rally braking slip tolerance
   */
  update(
    enabled: boolean,
    pedal: number,
    tires: readonly Tire[],
    aids: StabilityControl,
    tc: TractionControl,
    coupled: number,
    buf: Float64Array,
    onDirt = false,
    onGrass = false,
  ) {
    const speed = buf[0];
    const dt = buf[1];
    const { cap, torque, spec } = this;
    const regulating = speed > CRAWL;
    const slowing = -(tires[0].fx + tires[1].fx + tires[2].fx + tires[3].fx) / spec.mass;
    const slipScale = onDirt ? 1.45 : onGrass ? 1.2 : 1;
    const isAwd = spec.drive === 'awd';
    const frontCoupled = isAwd ? (spec.frontTorqueShare ?? 0.45) ** 2 * coupled : 0;
    const rearCoupled = isAwd ? (1 - (spec.frontTorqueShare ?? 0.45)) ** 2 * coupled : coupled;
    for (let i = 0; i < 4; i++) {
      const tire = tires[i];
      const axle = i < 2 ? spec.front : spec.rear;
      const radius = axle.tire.radius;
      const inertia = axle.wheelInertia + (i < 2 ? frontCoupled : rearCoupled);
      // Grip already spent on cornering is not available for braking, unless stability control
      // wants this wheel to pull the car round. The rear keeps some in reserve.
      const free = aids.brakes[i] > 0 ? 1 : 1 - tire.gripY * tire.gripY;
      const aim = (i < 2 ? 1 : 0.88) * Math.sqrt(free > 0.4 ? free : 0.4) * aids.slip[i] * slipScale;
      // What the road gives back and what it takes to slow the wheel along with the car hold the
      // slip where it is; the rest moves it to the target.
      const push = tire.fx < 0 ? -tire.fx : tire.fx;
      const pace = speed > 5 ? speed : 5;
      const change = (slowing > 0 ? slowing : 0) + 30 * pace * axle.tire.peakSlipX * (aim + tire.gripX);
      const limit = push * radius + (inertia * change) / radius;
      cap[i] = limit > 0 ? limit : 0;
    }
    // Rear wheels follow the one with less grip, so that uneven ground does not spin the car round
    if (tires[2].fx !== 0 && tires[3].fx !== 0) cap[2] = cap[3] = Math.min(cap[2], cap[3]);

    const ease = 1 - Math.exp(-dt / HYDRAULICS);
    let active = false;
    for (let i = 0; i < 4; i++) {
      const foot = pedal * (i < 2 ? spec.front : spec.rear).brakeTorque * this.bite[i];
      const extra = aids.brakes[i] + (i < 2 ? tc.frontBrakes[i] : tc.brakes[i - 2]);
      let want = foot + extra;
      if (regulating && want > cap[i]) {
        if (enabled) {
          want = cap[i];
          if (foot > want * 1.05 && tires[i].gripX < -0.6 * slipScale) active = true;
        } else if (extra > 0) {
          // Without anti-lock the pedal does what it likes, but the aids never lock a wheel by themselves
          want = foot > cap[i] ? foot : cap[i];
        }
      }
      torque[i] += (want - torque[i]) * ease;
    }
    this.active = active;
  }
}

/** Traction control: engine torque follows what the driven tyres can take, brakes calm a lone spinning wheel. */
export class TractionControl {
  /** Most throttle allowed */
  limit = 1;
  /** Brake torque asked for at the rear, Nm */
  readonly brakes = new Float64Array(2);
  /** Brake torque asked for at the front on AWD cars, Nm */
  readonly frontBrakes = new Float64Array(2);
  active = false;

  constructor(private readonly spec: CarSpec) {}

  reset() {
    this.limit = 1;
    this.brakes.fill(0);
    this.frontBrakes.fill(0);
    this.active = false;
  }

  /**
   * @param throttle what the driver asks for
   * @param ratio    overall, between crank and wheels
   * @param full     crank torque at full throttle, Nm
   * @param clutch   0 = open, 1 = closed
   * @param onDirt   true on loose gravel/dirt for lively rally wheelspin leeway
   */
  update(
    enabled: boolean,
    throttle: number,
    tires: readonly Tire[],
    ratio: number,
    full: number,
    clutch: number,
    buf: Float64Array,
    onDirt = false,
    onGrass = false,
  ) {
    const { brakes, frontBrakes, spec } = this;
    brakes[0] = brakes[1] = 0;
    frontBrakes[0] = frontBrakes[1] = 0;
    this.active = false;
    const g = ratio < 0 ? -ratio : ratio;
    if (!enabled || g === 0 || throttle < 0.02) {
      this.limit = 1;
      return;
    }
    const speed = buf[0];
    const dt = buf[1];
    const way = ratio < 0 ? -1 : 1;
    const pace = speed > 5 ? speed : 5;
    const slipScale = onDirt ? 1.75 : onGrass ? 1.35 : 1;
    const apartThresh = 0.4 * slipScale;
    const spinThresh = 0.8 * slipScale;

    const driveFx = (t: Tire) => (t.plowingDrag > 0 ? t.driveFx : t.fx);

    if (spec.drive === 'awd') {
      const f = spec.frontTorqueShare ?? 0.45;
      const r = 1 - f;
      const fL = tires[0].gripX * way;
      const fR = tires[1].gripX * way;
      const rL = tires[2].gripX * way;
      const rR = tires[3].gripX * way;
      const frontAvg = 0.5 * (fL + fR);
      const rearAvg = 0.5 * (rL + rR);
      const avgSlip = f * frontAvg + r * rearAvg;
      const peakAxle = frontAvg > rearAvg ? frontAvg : rearAvg;
      const slip = avgSlip > 0.85 * peakAxle ? avgSlip : 0.85 * peakAxle;

      const frontFx = (driveFx(tires[0]) + driveFx(tires[1])) * way;
      const rearFx = (driveFx(tires[2]) + driveFx(tires[3])) * way;
      const avgRadius = f * spec.front.tire.radius + r * spec.rear.tire.radius;
      const peakSlipX = f * spec.front.tire.peakSlipX + r * spec.rear.tire.peakSlipX;
      const inertia = (2 * spec.front.wheelInertia + 2 * spec.rear.wheelInertia) / g + spec.engine.inertia * g;
      const road = (frontFx * spec.front.tire.radius + rearFx * spec.rear.tire.radius) / (g * spec.drivetrain.efficiency);
      const gaining = (frontFx + rearFx) / spec.mass;
      const more = (inertia * (gaining + 12 * pace * peakSlipX * (0.95 * slipScale - slip))) / avgRadius;
      const least = 0.45 * (1 - clutch);
      const floor = onDirt ? Math.max(least, 0.58) : onGrass ? Math.max(least, 0.52) : least;
      const wanted = clamp((road + more) / full, floor, 1);
      this.limit += clamp(wanted - this.limit, -25 * dt, 8 * dt);

      const apartF = fL - fR;
      if (apartF > apartThresh && fL > spinThresh) frontBrakes[0] = clamp((apartF - apartThresh) * 500, 0, 1000);
      else if (apartF < -apartThresh && fR > spinThresh) frontBrakes[1] = clamp((-apartF - apartThresh) * 500, 0, 1000);

      const apartR = rL - rR;
      if (apartR > apartThresh && rL > spinThresh) brakes[0] = clamp((apartR - apartThresh) * 500, 0, 1000);
      else if (apartR < -apartThresh && rR > spinThresh) brakes[1] = clamp((-apartR - apartThresh) * 500, 0, 1000);

      this.active = this.limit < throttle - 0.05 && slip > 0.7 * slipScale;
      return;
    }

    const { tire, wheelInertia } = spec.rear;
    const left = tires[2].gripX * way;
    const right = tires[3].gripX * way;
    const rearFx = (driveFx(tires[2]) + driveFx(tires[3])) * way;
    const inertia = (2 * wheelInertia) / g + spec.engine.inertia * g;
    const road = (rearFx * tire.radius) / (g * spec.drivetrain.efficiency);
    // Taking engine and wheels up to speed with the car costs torque too, on top of the push itself
    const gaining = rearFx / spec.mass;
    const more = (inertia * (gaining + 12 * pace * tire.peakSlipX * (0.95 * slipScale - (left + right) / 2))) / tire.radius;
    // The clutch needs some revs to pull away
    const least = 0.45 * (1 - clutch);
    const floor = onDirt ? Math.max(least, 0.42) : onGrass ? Math.max(least, 0.36) : least;
    const wanted = clamp((road + more) / full, floor, 1);
    this.limit += clamp(wanted - this.limit, -25 * dt, 8 * dt);

    const apart = left - right;
    if (apart > apartThresh && left > spinThresh) brakes[0] = clamp((apart - apartThresh) * 500, 0, 1000);
    else if (apart < -apartThresh && right > spinThresh) brakes[1] = clamp((-apart - apartThresh) * 500, 0, 1000);
    this.active = this.limit < throttle - 0.05 && left + right > 1.4 * slipScale;
  }
}

/** Yaw error, rad/s, and sideslip error, rad, that are left to the driver */
const YAW_MARGIN = 0.13;
const SLIDE_MARGIN = 0.06;
const WHOLE = [1, 1];

/**
 * Stability control. Runs a small model of the same car on tyres that never let go, fed with the
 * driver's steering up to what the ground can hold, and steps in only when the real car strays from
 * it. The model swings into a bend the way the car does, so ordinary corrections pass untouched.
 */
export class StabilityControl {
  /** Brake torque asked for on each wheel, Nm */
  readonly brakes = [0, 0, 0, 0];
  /** Share of the usual slip each wheel may use while braking */
  readonly slip = [1, 1, 1, 1];
  throttle = 1;
  active = false;
  /** Yaw rate and sideslip of the model */
  private yaw = 0;
  private slide = 0;
  private readonly front: number;
  private readonly rear: number;
  private readonly inertia: number;

  constructor(private readonly spec: CarSpec) {
    this.inertia = yawInertia(spec);
    // Cornering stiffness per unit of load: the slope of the tyre curve at the origin
    const slope = ({ tire: t }: CarSpec['front']) => (t.muY * t.shape * Math.tan(Math.PI / (2 * t.shape))) / t.peakSlipY;
    // less what load transfer, camber and roll take away, more at the front
    this.front = 0.7 * slope(spec.front);
    this.rear = 0.8 * slope(spec.rear);
  }

  reset() {
    this.yaw = this.slide = 0;
    this.throttle = 1;
    this.active = false;
    for (let i = 0; i < 4; i++) {
      this.brakes[i] = 0;
      this.slip[i] = 1;
    }
  }

  /**
   * @param buf    [0] = forward speed, m/s, [1] = dt, [2] = yaw rate, rad/s, positive left,
   *               [3] = angle from nose to travel, rad, positive = travelling left of the nose,
   *               [4] = mean front wheel angle, rad, [5] = grip the tyres find, water and all
   * @param onDirt true on loose gravel/dirt for generous rally drift leeway (+0.20 rad slide)
   * @param wings  share of the downforce that is there, front and rear: the model must not corner on a wing that came off
   */
  update(enabled: boolean, buf: Float64Array, onDirt = false, onGrass = false, wings: ArrayLike<number> = WHOLE) {
    const speed = buf[0];
    const dt = buf[1];
    const yawRate = buf[2];
    const slide = buf[3];
    const { brakes, slip } = this;
    brakes[0] = brakes[1] = brakes[2] = brakes[3] = 0;
    slip[0] = slip[1] = slip[2] = slip[3] = 1;
    let cut = 0;
    if (enabled && speed > 5) {
      const a = this.spec.front.z;
      const b = -this.spec.rear.z;
      const isAwd = this.spec.drive === 'awd';
      const awdDirt = onDirt && isAwd;
      const looseStiff = awdDirt ? 0.58 : onGrass ? 0.78 : 1;
      const frontStiff = this.front * looseStiff;
      const rearStiff = this.rear * looseStiff;
      const load = this.spec.mass * G;
      const qDyn = 0.5 * AIR_DENSITY * speed * speed;
      const downF = Math.max(0, -this.spec.aero.liftAreaFront * wings[0] * qDyn);
      const downR = Math.max(0, -this.spec.aero.liftAreaRear * wings[1] * qDyn);
      const aeroScale = (load + downF + downR) / load;
      const most = buf[5] * aeroScale * ((G * (a + b)) / (speed * speed) + 1 / frontStiff - 1 / rearStiff);
      const steer = clamp(buf[4], -most, most);
      // Side force per unit of load at each axle
      const front = frontStiff * (steer - this.slide - (a * this.yaw) / speed);
      const rear = rearStiff * ((b * this.yaw) / speed - this.slide);
      const atFront = (load * b) / (a + b) + downF;
      const atRear = (load * a) / (a + b) + downR;
      this.yaw += ((a * atFront * front - b * atRear * rear) / this.inertia) * dt;
      this.slide += ((atFront * front + atRear * rear) / (this.spec.mass * speed) - this.yaw) * dt;

      const turn = yawRate < 0 ? -1 : 1;
      const yawMargin = awdDirt ? YAW_MARGIN + 0.34 : onDirt ? YAW_MARGIN + 0.19 : onGrass ? YAW_MARGIN + 0.14 : YAW_MARGIN;
      const slideMargin = awdDirt ? SLIDE_MARGIN + 0.3 : onDirt ? SLIDE_MARGIN + 0.2 : onGrass ? SLIDE_MARGIN + 0.14 : SLIDE_MARGIN;
      const spin = (yawRate - this.yaw) * turn - yawMargin;
      const tail = (this.slide - slide) * turn - slideMargin;
      const over = (spin > 0 ? spin : 0) + (awdDirt ? 1.3 : onDirt ? 1.5 : onGrass ? 1.6 : 2) * (tail > 0 ? tail : 0);
      const side = this.yaw < 0 ? -1 : 1;
      const under = (this.yaw - yawRate) * side - (awdDirt ? 0.38 : onDirt ? 0.3 : onGrass ? 0.24 : 0.15);
      if (over > 0) {
        // Spinning: brake the outer front, and let the rear tyres spend their grip on holding the line
        if (awdDirt) {
          const speedScale = smoothstep(5.5, 11, speed);
          brakes[turn > 0 ? 1 : 0] = clamp(over * 1800, 0, 1050) * speedScale;
          slip[2] = slip[3] = clamp(1 - 1.1 * over * speedScale, 0.55, 1);
          slip[turn > 0 ? 0 : 1] = clamp(1 - 1.1 * over * speedScale, 0.55, 1);
          cut = clamp(over * 0.55, 0, 0.28) * speedScale;
        } else if (onGrass) {
          const speedScale = smoothstep(5.5, 11, speed);
          brakes[turn > 0 ? 1 : 0] = clamp(over * 3000, 0, 1200) * speedScale;
          slip[2] = slip[3] = clamp(1 - 1.3 * over * speedScale, 0.5, 1);
          slip[turn > 0 ? 0 : 1] = clamp(1 - 1.3 * over * speedScale, 0.5, 1);
          cut = clamp(over * 1.1, 0, 0.4) * speedScale;
        } else {
          brakes[turn > 0 ? 1 : 0] = clamp(over * (onDirt ? 5000 : 7000), 0, 2400);
          slip[2] = slip[3] = clamp(1 - 2 * over, 0.4, 1);
          slip[turn > 0 ? 0 : 1] = clamp(1 - 2 * over, 0.4, 1);
          cut = clamp(over * (onDirt ? 2.4 : 4), 0, onDirt ? 0.85 : 1);
        }
      } else if (under > 0) {
        // Pushing wide: brake the inner rear, and give the front tyres back their grip to steer
        brakes[side > 0 ? 2 : 3] = clamp(under * (awdDirt ? 1600 : 1500), 0, awdDirt ? 750 : 500);
        slip[0] = slip[1] = clamp(1 - under, 0.6, 1);
        cut = awdDirt
          ? clamp(under * 0.2, 0, 0.1)
          : onGrass
            ? clamp(under * 0.25, 0, 0.15)
            : clamp(under * (onDirt ? 0.7 : 1.2), 0, onDirt ? 0.4 : 0.6);
      }
    } else {
      this.yaw = yawRate;
      this.slide = slide;
    }
    this.throttle += clamp(1 - cut - this.throttle, -15 * dt, 4 * dt);
    this.active = this.throttle < 0.9 || brakes[0] + brakes[1] + brakes[2] + brakes[3] > 100;
  }
}
