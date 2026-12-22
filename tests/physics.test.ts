import { describe, expect, it } from 'vitest';
import { AutoShifter } from '../src/physics/automatic';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { G, RPM } from '../src/physics/util';
import { Vehicle, type Controls } from '../src/physics/vehicle';

const DT = 0.001;
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

function run(car: Vehicle, seconds: number, input: (t: number) => Partial<Controls>, each?: (t: number) => boolean | void) {
  const auto = new AutoShifter();
  for (let i = 0; i < seconds / DT; i++) {
    const c = { ...idle, ...input(i * DT) };
    auto.update(car, c.throttle, c.brake, DT);
    car.step(c, DT);
    if (each?.(i * DT)) return i * DT;
  }
  return seconds;
}
const make = () => new Vehicle(ALPINE_A110, FLAT);
const launchTo = (car: Vehicle, kmh: number) => run(car, 90, () => ({ throttle: 1 }), () => car.speed * 3.6 >= kmh);

describe('at rest', () => {
  it('settles at ride height with the right corner loads', () => {
    const car = make();
    run(car, 4, () => ({}));
    expect(car.speed).toBeLessThan(0.002);
    expect(car.position.y).toBeCloseTo(ALPINE_A110.cgHeight, 2);
    const total = car.wheels.reduce((s, w) => s + w.load, 0);
    expect(total / (ALPINE_A110.mass * G)).toBeCloseTo(1, 2);
    expect(car.drivetrain.engine.rpm).toBeGreaterThan(750);
    expect(car.drivetrain.engine.rpm).toBeLessThan(950);
  });
  it('stands still after a reset at speed', () => {
    const car = make();
    launchTo(car, 80);
    car.reset();
    run(car, 1, () => ({}));
    expect(car.speed).toBeLessThan(0.02);
  });
  it('settles again after being dropped', () => {
    const car = make();
    car.position.y += 0.5;
    run(car, 5, () => ({}));
    expect(car.position.y).toBeCloseTo(ALPINE_A110.cgHeight, 2);
    expect(Math.abs(car.wheels[0].travelRate)).toBeLessThan(0.005);
  });
});

describe('engine', () => {
  it('peaks at 185 kW', () => {
    const e = make().drivetrain.engine;
    let best = 0;
    for (let r = 1000; r < 8300; r += 50) best = Math.max(best, (e.fullThrottleTorque(r) * r) / RPM / 1000);
    expect(best).toBeGreaterThan(182);
    expect(best).toBeLessThan(188);
  });
});

describe('performance against the published A110 figures', () => {
  it('0-100 km/h, quarter mile and top speed', () => {
    const car = make();
    const t100 = launchTo(car, 100);
    const d100 = car.position.z;
    let tq = 0;
    const rest = run(car, 30, () => ({ throttle: 1 }), () => car.position.z >= 402.3);
    tq = t100 + rest;
    const drift = Math.abs(car.position.x);
    const trap = car.speed * 3.6;
    run(car, 90, () => ({ throttle: 1 }));
    const top = car.speed * 3.6;
    console.log({ t100, d100, tq, trap, top, drift, gear: car.drivetrain.gear });
    expect(t100).toBeGreaterThan(4.2);
    expect(t100).toBeLessThan(4.8);
    expect(tq).toBeGreaterThan(12.3);
    expect(tq).toBeLessThan(13.1);
    expect(top).toBeGreaterThan(247);
    expect(top).toBeLessThan(253);
    // Sideways drift on a straight would mean a left/right bug.
    expect(drift).toBeLessThan(1);
  });

  it('brakes from 100 km/h in a realistic distance, ABS beats locked wheels', () => {
    const stop = (abs: boolean) => {
      const car = make();
      car.absEnabled = abs;
      launchTo(car, 100);
      const z = car.position.z;
      let dive = 0;
      const t = run(car, 10, () => ({ brake: 1 }), () => {
        dive = Math.max(dive, car.wheels[0].travel);
        return car.speed < 0.1;
      });
      return { distance: car.position.z - z, t, dive };
    };
    const on = stop(true);
    const off = stop(false);
    console.log({ on, off });
    expect(on.distance).toBeGreaterThan(33);
    expect(on.distance).toBeLessThan(41);
    expect(on.distance).toBeLessThan(off.distance);
    expect(on.dive).toBeGreaterThan(0.015);
  });

  it('corners at a road-car limit, rolls outward and understeers at the limit', () => {
    const car = make();
    launchTo(car, 60);
    let peak = 0;
    let steer = 0;
    run(car, 25, (t) => {
      steer = Math.min(0.5, t * 0.022);
      return { steer, throttle: car.speed < 60 / 3.6 ? 0.45 : 0.05 };
    }, () => {
      peak = Math.max(peak, car.angularVelocity.y * car.speed);
    });
    const roll = Math.atan2(car.wheels[1].travel - car.wheels[0].travel, 2 * ALPINE_A110.front.halfTrack);
    console.log({ lateralG: peak / G, rollDeg: (roll * 180) / Math.PI, loads: car.wheels.map((w) => Math.round(w.load)), rho: car.wheels.map((w) => w.tire.rho) });
    expect(peak / G).toBeGreaterThan(0.88);
    expect(peak / G).toBeLessThan(1.05);
    expect((roll * 180) / Math.PI).toBeGreaterThan(1.5);
    expect((roll * 180) / Math.PI).toBeLessThan(5);
    expect(car.wheels[1].load).toBeGreaterThan(car.wheels[0].load);
  });
});

describe('stability control', () => {
  it('catches a full-throttle steering flick that throws the tail out without it', () => {
    const maxSlide = (enabled: boolean) => {
      const car = make();
      launchTo(car, 60);
      car.tcEnabled = enabled;
      let worst = 0;
      run(car, 3, () => ({ throttle: 1, steer: 0.4 }), () => {
        const v = car.velocity.clone().applyQuaternion(car.orientation.clone().invert());
        worst = Math.max(worst, Math.abs(Math.atan2(v.x, v.z)));
      });
      return { deg: (worst * 180) / Math.PI, yaw: car.angularVelocity.y, kmh: car.speed * 3.6 };
    };
    const on = maxSlide(true);
    const off = maxSlide(false);
    console.log({ on, off });
    expect(on.deg).toBeLessThan(15);
    expect(off.deg).toBeGreaterThan(on.deg + 10);
  });
});

describe('robustness', () => {
  it('stays finite under violent random input, and comes to rest afterwards', () => {
    const car = make();
    car.tcEnabled = car.absEnabled = false;
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let c: Controls = { ...idle };
    run(car, 60, (t) => {
      if (Math.round(t * 1000) % 400 === 0) c = { throttle: rnd() > 0.4 ? 1 : 0, brake: rnd() > 0.8 ? 1 : 0, steer: rnd() * 2 - 1, handbrake: rnd() > 0.85 ? 1 : 0 };
      return c;
    }, () => {
      if (!Number.isFinite(car.position.x + car.velocity.x + car.wheels[0].travel)) throw new Error('diverged');
    });
    expect(car.position.y).toBeGreaterThan(0.2);
    expect(car.position.y).toBeLessThan(1);
    run(car, 15, () => ({ brake: 1 }));
    expect(car.speed).toBeLessThan(0.01);
  });

  it('spins the rear wheels without traction control', () => {
    const car = make();
    car.tcEnabled = false;
    run(car, 1.5, () => ({ throttle: 1 }));
    expect(car.wheelSpeed(2) * ALPINE_A110.rear.tire.radius).toBeGreaterThan(car.speed * 1.5);
  });
});
