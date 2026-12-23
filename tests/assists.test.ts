import { describe, expect, it } from 'vitest';
import { AutoShifter } from '../src/physics/automatic';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT, type Ground } from '../src/physics/ground';
import { Vehicle, type Controls } from '../src/physics/vehicle';

const DT = 0.001;
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
/** Flat ground whose grip depends on where you are across the road */
const surface = (grip: (x: number) => number): Ground => ({
  ...FLAT,
  sample(x, z, out) {
    const s = FLAT.sample(x, z, out);
    s.grip = grip(x);
    return s;
  },
});
const WET = surface(() => 0.65);

function at(kmh: number, { abs = true, tc = true, ground = FLAT }: { abs?: boolean; tc?: boolean; ground?: Ground } = {}) {
  const car = new Vehicle(ALPINE_A110, FLAT);
  const auto = new AutoShifter();
  const step = (c: Partial<Controls>) => {
    const all = { ...idle, ...c };
    auto.update(car, all.throttle, all.brake, DT);
    car.step(all, DT);
  };
  while (car.speed * 3.6 < kmh) step({ throttle: 1 });
  car.ground = ground;
  car.absEnabled = abs;
  car.tcEnabled = tc;
  return { car, step };
}
const slide = (car: Vehicle) => {
  const v = car.velocity.clone().applyQuaternion(car.orientation.clone().invert());
  return (Math.abs(Math.atan2(v.x, v.z)) * 180) / Math.PI;
};

describe('small steering corrections at speed', () => {
  it('cost next to no speed and leave the stability control asleep', () => {
    for (const kmh of [100, 150, 200]) {
      const after = (steer: number) => {
        const { car, step } = at(kmh);
        let woke = false;
        for (let i = 0; i < 1500; i++) {
          step({ throttle: 1, steer: i < 200 ? steer : i < 400 ? -steer : 0 });
          woke ||= car.esc.active;
        }
        return { v: car.speed * 3.6, woke };
      };
      const turned = after(0.04);
      expect(turned.woke).toBe(false);
      expect(after(0).v - turned.v).toBeLessThan(1);
    }
  });
});

describe('anti-lock brakes', () => {
  const stop = (abs: boolean, ground: Ground, steer = 0) => {
    const { car, step } = at(100, { abs, ground });
    const { x, z } = car.position;
    let worst = 0;
    let aside = 0;
    for (let i = 0; car.speed > 0.2 && i < 15000; i++) {
      step({ brake: 1, steer });
      if (car.speed > 3) worst = Math.max(worst, slide(car));
      if (i === 1500) aside = car.position.x - x;
    }
    return { distance: Math.hypot(car.position.x - x, car.position.z - z), worst, aside };
  };

  it('stop at least a sixth shorter than locked wheels, dry or wet', () => {
    for (const ground of [FLAT, WET]) expect(stop(true, ground).distance).toBeLessThan(stop(false, ground).distance * 0.84);
  });

  it('keep the car steerable, where locked wheels slide straight on', () => {
    const on = stop(true, FLAT, 0.2);
    const off = stop(false, FLAT, 0.2);
    expect(on.aside).toBeGreaterThan(4);
    expect(on.worst).toBeLessThan(8);
    expect(Math.abs(off.aside)).toBeLessThan(0.5);
  });

  it('hold the car straight with two wheels on a slippery verge', () => {
    const verge = surface((x) => (x > 0 ? 1 : 0.4));
    expect(stop(true, verge).worst).toBeLessThan(12);
    expect(stop(false, verge).worst).toBeGreaterThan(60);
  });
});

describe('traction and stability control', () => {
  it('pull away faster than spinning wheels', () => {
    const time = (tc: boolean, ground: Ground) => {
      const { car, step } = at(0, { tc, ground });
      let i = 0;
      for (; car.speed < 60 / 3.6 && i < 20000; i++) step({ throttle: 1 });
      return i * DT;
    };
    for (const ground of [FLAT, WET]) expect(time(true, ground)).toBeLessThan(time(false, ground));
  });

  it('catch a violent swerve that spins the car without them, and never lock a wheel doing it', () => {
    const swerve = (tc: boolean, abs = true) => {
      const { car, step } = at(150, { tc, abs });
      let worst = 0;
      let locked = 0;
      for (let i = 0; i < 2500; i++) {
        step({ throttle: 1, steer: i < 500 ? 0.25 : i < 1000 ? -0.25 : 0 });
        worst = Math.max(worst, slide(car));
        for (const w of car.wheels) locked = Math.min(locked, w.load > 500 ? w.tire.gripX : 0);
      }
      return { worst, locked };
    };
    for (const abs of [true, false]) {
      const on = swerve(true, abs);
      expect(on.worst).toBeLessThan(15);
      expect(on.locked).toBeGreaterThan(-2.5);
    }
    expect(swerve(false).worst).toBeGreaterThan(40);
  });

  it('do not mistake anti-lock braking for wheelspin', () => {
    const { car, step } = at(100);
    for (let i = 0; i < 1500; i++) {
      step({ brake: 1 });
      expect(car.tc.active || car.esc.active).toBe(false);
    }
    expect(car.abs.active).toBe(true);
  });
});
