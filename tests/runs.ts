import { AutoShifter } from '../src/physics/automatic';
import type { CarSpec } from '../src/physics/carSpec';
import { createGroundSample, FLAT, type Ground, type GroundKind } from '../src/physics/ground';
import { G } from '../src/physics/util';
import { Vehicle, type Controls } from '../src/physics/vehicle';

/** Scripted drives that put numbers on how a car behaves, so that a change to the physics shows up as a change of numbers. */

const DT = 0.001;
const IDLE: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

/** The same everywhere, and level */
export function uniform(kind: GroundKind, grip: number, drag: number, more: Partial<ReturnType<typeof createGroundSample>> = {}): Ground {
  return {
    sample(_x, _z, out = createGroundSample()) {
      out.height = 0;
      out.normal.set(0, 1, 0);
      out.grip = grip;
      out.drag = drag;
      out.kind = kind;
      out.kerb = undefined;
      return Object.assign(out, more);
    },
  };
}
export const GRAVEL = uniform('dirt', 0.72, 2.1);

/** Drive until `each` says stop or time is up. Gives the time it took. */
export function drive(car: Vehicle, seconds: number, input: (t: number) => Partial<Controls>, each?: (t: number) => boolean | void) {
  const auto = new AutoShifter();
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    const c = { ...IDLE, ...input(i * DT) };
    auto.update(car, c.throttle, c.brake, DT);
    car.step(c, DT);
    if (each?.(i * DT)) return i * DT;
  }
  return seconds;
}

/** Already rolling at `kmh` in a fitting gear, settled on its springs */
export function rolling(spec: CarSpec, kmh: number, ground: Ground = FLAT, wet = 0) {
  const car = new Vehicle(spec, ground);
  car.wet = wet;
  car.reset();
  const v = kmh / 3.6;
  car.velocity.z = v;
  const w = v / spec.rear.tire.radius;
  for (let i = 0; i < 4; i++) car.wheelSpeeds[i] = v / car.wheels[i].axle.tire.radius;
  const d = car.drivetrain;
  let gear = 1;
  while (gear < spec.drivetrain.gears.length && w * d.ratio(gear) * 9.549 > 0.8 * spec.engine.redlineRpm) gear++;
  d.gear = d.targetGear = gear;
  d.engine.omega = w * d.ratio(gear);
  d.clutchEngagement = 1;
  drive(car, 0.6, () => ({ throttle: 0.25, steer: straight(car) }));
  return car;
}

export const slideOf = (car: Vehicle) => {
  const v = car.velocity.clone().applyQuaternion(car.orientation.clone().invert());
  return Math.atan2(v.x, Math.max(Math.abs(v.z), 0.1));
};

/** What a driver does to keep going straight along z */
export const straight = (car: Vehicle) => {
  const q = car.orientation;
  const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
  return Math.max(-0.5, Math.min(0.5, -(1.2 * heading + 0.02 * car.position.x + 0.15 * car.angularVelocity.y) / Math.max(1, car.speed / 20)));
};

const stop = (car: Vehicle) => {
  const { x, z } = car.position;
  drive(car, 20, () => ({ brake: 1, steer: straight(car) }), () => car.speed < 0.2);
  return Math.hypot(car.position.x - x, car.position.z - z);
};

/** Distance it takes to stop, scaled to exactly `kmh` as road tests do */
export function braking(spec: CarSpec, kmh: number, ground: Ground = FLAT, wet = 0) {
  const car = rolling(spec, kmh, ground, wet);
  const from = car.speed * 3.6;
  return stop(car) * (kmh / from) ** 2;
}

export function launch(spec: CarSpec, ground: Ground = FLAT, wet = 0) {
  const car = new Vehicle(spec, ground);
  car.wet = wet;
  car.reset();
  let t100 = NaN, quarter = NaN, trap = NaN;
  drive(car, 30, () => ({ throttle: 1, steer: straight(car) }), (t) => {
    if (Number.isNaN(t100) && car.speed * 3.6 >= 100) t100 = t;
    if (car.position.z >= 402.3) { quarter = t; trap = car.speed * 3.6; return true; }
  });
  return { t100, quarter, trap };
}

/** Steady speed, slowly winding on lock: the most it holds, in g, averaged over a quarter of a second */
export function skidpad(spec: CarSpec, kmh: number, ground: Ground = FLAT, wet = 0) {
  const car = rolling(spec, kmh, ground, wet);
  let held = 0, best = 0, worst = 0;
  drive(car, 14, (t) => ({ steer: Math.min(0.6, t * 0.03), throttle: car.speed * 3.6 < kmh ? 0.5 : 0.05 }), () => {
    held += ((car.angularVelocity.y * car.speed) / G - held) * (DT / 0.25);
    worst = Math.max(worst, Math.abs(slideOf(car)));
    if (worst > 0.35) return true; // it spins, which is not holding on
    best = Math.max(best, held);
  });
  return { g: best, slide: (worst * 180) / Math.PI };
}

/** Left and right in turn, as between cones 18 m apart at 65 km/h */
export function slalom(spec: CarSpec, kmh: number, ground: Ground = FLAT, wet = 0) {
  const car = rolling(spec, kmh, ground, wet);
  const v = kmh / 3.6;
  let yaw = 0, worst = 0, wide = 0;
  drive(car, 5, (t) => ({ steer: 0.13 * Math.sin((Math.PI * t * v) / 18), throttle: car.speed < v ? 0.6 : 0.1 }), () => {
    yaw = Math.max(yaw, Math.abs(car.angularVelocity.y));
    worst = Math.max(worst, Math.abs(slideOf(car)));
    wide = Math.max(wide, Math.abs(car.position.x));
  });
  return { yaw, slide: (worst * 180) / Math.PI, wide, exit: car.speed * 3.6 };
}

/** A lap's worth of everything in one go: pull, brake hard, a bend each way, a slide out of it on the throttle */
export function lap(spec: CarSpec, ground: Ground = FLAT, wet = 0) {
  const car = new Vehicle(spec, ground);
  car.wet = wet;
  car.reset();
  let far = 0, yaw = 0, worst = 0;
  drive(car, 24, (t) => {
    if (t < 7) return { throttle: 1 };
    const corner = Math.max(14, 0.4 * far / 7);
    if (t < 9.5) return { brake: car.speed > corner ? 0.9 : 0, throttle: car.speed > corner ? 0 : 0.2 };
    if (t < 12.5) return { steer: 0.16, throttle: 0.25 };
    if (t < 15) return { steer: -0.16, throttle: 0.25 };
    if (t < 17) return { steer: 0.1, throttle: 1 };
    if (t < 21) return { throttle: 1 };
    return { brake: 1 };
  }, (t) => {
    if (t < 7) far = car.position.z;
    yaw = Math.max(yaw, Math.abs(car.angularVelocity.y));
    worst = Math.max(worst, Math.abs(slideOf(car)));
  });
  return { x: car.position.x, z: car.position.z, end: car.speed * 3.6, yaw, slide: (worst * 180) / Math.PI };
}

/** Everything at once, for the table that the regression test keeps */
export function measure(spec: CarSpec) {
  const f1 = spec.bodyProfile === 'rb19';
  const l = launch(spec);
  const pad = skidpad(spec, f1 ? 100 : 80);
  const cones = slalom(spec, 65);
  const round = lap(spec);
  return {
    zeroTo100: l.t100, quarter: l.quarter, trap: l.trap,
    stop100: braking(spec, 100), stop200: braking(spec, 200),
    lateralG: pad.g, fastLateralG: skidpad(spec, f1 ? 250 : 140).g,
    slalomYaw: cones.yaw, slalomExit: cones.exit, slalomWide: cones.wide,
    lapX: round.x, lapZ: round.z, lapYaw: round.yaw, lapSlide: round.slide,
    wetStop100: braking(spec, 100, FLAT, 1), wetLateralG: skidpad(spec, 80, FLAT, 1).g, wetZeroTo100: launch(spec, FLAT, 1).t100,
    gravelZeroTo100: launch(spec, GRAVEL).t100, gravelStop80: braking(spec, 80, GRAVEL), gravelLapYaw: lap(spec, GRAVEL).yaw,
  };
}
