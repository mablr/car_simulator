import { describe, expect, it } from 'vitest';
import { floorCurve, wakeOf } from '../src/physics/aero';
import { bite, Brakes } from '../src/physics/brakes';
import { ALPINE_A110, AUDI_QUATTRO, type CarSpec, RED_BULL_RB19, yawInertia } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Tire } from '../src/physics/tire';
import { Vehicle } from '../src/physics/vehicle';
import { drive, rolling, straight } from './runs';

const idle = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

describe('time', () => {
  it('ends every frame exactly on time: a rolling car moves by speed times frame at 144 and 240 Hz', () => {
    for (const hz of [60, 144, 165, 240]) {
      const car = rolling(ALPINE_A110, 200);
      car.drivetrain.gear = car.drivetrain.targetGear = 0;
      for (let i = 0; i < 40; i++) {
        const { z } = car.position, v = car.speed;
        car.update(idle, 1 / hz);
        const moved = car.position.z - z;
        expect(Math.abs(moved / (((v + car.speed) / 2) * (1 / hz)) - 1)).toBeLessThan(1e-3);
      }
    }
  });

  it('gives the same drive at any frame rate', () => {
    const after = (hz: number) => {
      const car = rolling(ALPINE_A110, 80);
      for (let i = 0; i < 2 * hz; i++) car.update({ ...idle, throttle: 0.5, steer: 0.1 }, 1 / hz);
      return car.position;
    };
    expect(after(144).distanceTo(after(60))).toBeLessThan(0.1);
    expect(after(240).distanceTo(after(60))).toBeLessThan(0.1);
  });
});

describe('what spins', () => {
  it('leans the car outwards in a bend by the torque w x H, and does no work', () => {
    const run = (spin: number) => {
      const still = (a: CarSpec['front']) => ({ ...a, wheelInertia: a.wheelInertia * spin });
      const car = new Vehicle({ ...ALPINE_A110, front: still(ALPINE_A110.front), rear: still(ALPINE_A110.rear) }, FLAT);
      car.position.y = 60; // in the air, where nothing else turns it
      car.drivetrain.gear = car.drivetrain.targetGear = 0;
      car.damage.engine = 0;
      car.drivetrain.engine.omega = 0;
      for (let i = 0; i < 4; i++) car.wheelSpeeds[i] = 100;
      car.angularVelocity.set(0, 0.5, 0); // turning left
      car.step(idle, 0.001);
      return car.angularVelocity.z / 0.001;
    };
    const { inertia, front, rear } = ALPINE_A110;
    // The axles point left. Turning left, the torque tips the left side up: positive about the nose... of w x H, reversed
    const H = 2 * (front.wheelInertia + rear.wheelInertia) * 100;
    expect(run(1) - run(1e-6)).toBeCloseTo((0.5 * H) / inertia.z, 1);
  });
});

describe('alignment', () => {
  it('points wheels inwards by their toe, and turns them out of the bend under load', () => {
    const car = new Vehicle(ALPINE_A110, FLAT);
    drive(car, 1, () => ({}));
    expect(car.wheels[2].steerAngle).toBeLessThan(0); // left wheel to the right
    expect(car.wheels[3].steerAngle).toBeCloseTo(-car.wheels[2].steerAngle, 6);
    const turning = rolling(ALPINE_A110, 80);
    drive(turning, 1.5, () => ({ steer: 0.12, throttle: 0.2 }));
    // The outer front wheel, on the right, is pushed left and pressed up: both turn it back to the right
    expect(turning.wheels[1].give).toBeLessThan(car.wheels[1].give - 0.002);
    // and caster leans it into the bend, more than bump alone does
    const { camber, camberGain } = ALPINE_A110.front.suspension;
    expect(turning.wheels[1].camber).toBeLessThan(camber + camberGain * turning.wheels[1].travel - 0.004);
  });

  it('gives aids the inertia the car really has', () => {
    expect(yawInertia(RED_BULL_RB19)).toBeGreaterThan(1.4 * RED_BULL_RB19.inertia.y);
    expect(yawInertia(ALPINE_A110)).toBeCloseTo(1400 + 66 * (1.355 ** 2 + 0.778 ** 2) + 70 * (1.064 ** 2 + 0.7765 ** 2), 0);
  });
});

describe('brakes', () => {
  const stop = (car: Vehicle, from: number) => {
    car.velocity.set(0, 0, from / 3.6);
    for (let i = 0; i < 4; i++) car.wheelSpeeds[i] = from / 3.6 / car.wheels[i].axle.tire.radius;
    const { z } = car.position;
    drive(car, 12, () => ({ brake: 1, steer: straight(car) }), () => car.speed < 0.3);
    return car.position.z - z;
  };

  it('turn the motion of the car into heat, all of which is accounted for', () => {
    const car = new Vehicle(ALPINE_A110, FLAT);
    car.drivetrain.gear = car.drivetrain.targetGear = 0;
    let into = 0;
    const before = [...car.brakes.temperature];
    car.velocity.z = 100 / 3.6;
    for (let i = 0; i < 4; i++) car.wheelSpeeds[i] = 100 / 3.6 / car.wheels[i].axle.tire.radius;
    const energy = 0.5 * ALPINE_A110.mass * car.speed ** 2;
    drive(car, 10, () => ({ brake: 1 }), () => {
      into += car.brakes.power.reduce((s, p) => s + p, 0) * 0.001;
      return car.speed < 0.2;
    });
    // The rest goes into sliding rubber, air and turning wheels coming to a stop
    expect(into / energy).toBeGreaterThan(0.82);
    expect(into / energy).toBeLessThan(1.02);
    const stored = car.brakes.temperature.reduce((s, t, i) => s + (t - before[i]) * (i < 2 ? ALPINE_A110.front : ALPINE_A110.rear).brake.heat, 0);
    expect(stored / into).toBeGreaterThan(0.95);
    expect(stored / into).toBeLessThanOrEqual(1);
  });

  it('fade after many stops on road pads, and lengthen the way', () => {
    const car = new Vehicle(ALPINE_A110, FLAT);
    const first = stop(car, 160);
    let last = first;
    for (let i = 0; i < 11; i++) last = stop(car, 160);
    expect(car.brakes.temperature[0]).toBeGreaterThan(550);
    expect(car.brakes.smoke[0]).toBeGreaterThan(0.3);
    expect(last).toBeGreaterThan(first * 1.04);
    expect(last).toBeLessThan(first * 1.8);
  });

  it('of carbon want heat, glow after one stop from 300 km/h, and cool on the straight', () => {
    const pads = RED_BULL_RB19.front.brake;
    expect(bite(pads, 50)).toBeLessThan(0.65);
    expect(bite(pads, 600)).toBeCloseTo(1, 2);
    const car = rolling(RED_BULL_RB19, 310);
    const cold = car.brakes.temperature[0];
    stop(car, 300);
    const hot = car.brakes.temperature[0];
    expect(hot).toBeGreaterThan(cold + 200);
    expect(car.brakes.glow[0]).toBeGreaterThan(0.02);
    const b = new Brakes(RED_BULL_RB19);
    b.temperature.fill(900);
    const tires = car.wheels.map((w) => w.tire);
    for (let i = 0; i < 10000; i++) b.update([0, 0, 0, 0], [200, 200, 200, 200], tires, Float64Array.of(75, 0.001, 0));
    expect(b.temperature[0]).toBeLessThan(620);
    expect(b.temperature[0]).toBeGreaterThan(300);
  });
});

describe('air', () => {
  it('sucks hardest at one height: less above it, and little once the floor chokes', () => {
    expect(floorCurve(1)).toBe(1);
    expect(floorCurve(2)).toBeCloseTo(0.8, 5);
    expect(floorCurve(0.3)).toBeLessThan(0.5);
    for (let h = 0.05; h < 3; h += 0.05) expect(floorCurve(h)).toBeLessThanOrEqual(1);
  });

  it('presses a Formula 1 car down by some 1.2 times its weight at 250 km/h, less in a slide, and never makes it hop out of control', () => {
    const car = rolling(RED_BULL_RB19, 250);
    drive(car, 1, () => ({ throttle: 0.5, steer: straight(car) }));
    const down = -(car.aero.lift[0] + car.aero.lift[1]) * (250 / 3.6 / car.speed) ** 2;
    expect(down / (798 * 9.81)).toBeGreaterThan(1.1);
    expect(down / (798 * 9.81)).toBeLessThan(1.6);
    const pack = Float64Array.of(60, 0, 2160, 10, 0.03, 0.03);
    car.aero.update(pack, [1, 1]);
    const straightOn = car.aero.lift[0];
    pack[1] = 25;
    car.aero.update(pack, [1, 1]);
    expect(car.aero.lift[0]).toBeGreaterThan(straightOn * 0.8);
    const fast = rolling(RED_BULL_RB19, 330);
    let lowest = 1, highest = 0;
    drive(fast, 4, (t) => ({ throttle: 1, steer: straight(fast) + (t < 0.05 ? 0.01 : 0) }), (t) => {
      if (t < 2) return;
      lowest = Math.min(lowest, fast.position.y);
      highest = Math.max(highest, fast.position.y);
    });
    expect(highest - lowest).toBeLessThan(0.004);
    expect(lowest).toBeGreaterThan(RED_BULL_RB19.cgHeight - 0.055);
  });

  it('pushes against a car that travels sideways', () => {
    const air = (sideArea: number) => {
      const car = new Vehicle({ ...AUDI_QUATTRO, aero: { ...AUDI_QUATTRO.aero, sideArea } }, FLAT);
      car.position.y = 50;
      car.velocity.set(10, 0, 50);
      car.step(idle, 0.001);
      return car.acceleration.x;
    };
    // 1/2 rho V v A
    expect((air(0) - air(4)) * AUDI_QUATTRO.mass).toBeCloseTo(0.5 * 1.2 * Math.hypot(10, 50) * 10 * 4, 0);
  });

  it('is thinner behind another car: 18 % of the downforce gone at 10 m and 4 % at 20 m, as published', () => {
    const at = (behind: number, aside = 0) => wakeOf(behind, aside, { drag: 1, front: 1, rear: 1 });
    const lost = (d: number) => 1 - (at(d).front + at(d).rear) / 2;
    expect(lost(10)).toBeCloseTo(0.18, 2);
    expect(lost(20)).toBeCloseTo(0.04, 2);
    expect(at(10).drag).toBeLessThan(0.8);
    expect(at(10, 6).drag).toBeGreaterThan(0.98);
    expect(at(-3)).toEqual({ drag: 1, front: 1, rear: 1 });
    const alone = rolling(RED_BULL_RB19, 280), towed = rolling(RED_BULL_RB19, 280);
    towed.aero.wake.drag = 0.7;
    drive(alone, 3, () => ({ throttle: 1, steer: straight(alone) }));
    drive(towed, 3, () => ({ throttle: 1, steer: straight(towed) }));
    expect(towed.speed).toBeGreaterThan(alone.speed + 1.5);
  });
});

describe('rubber', () => {
  it('of a slick wants 90 to 120 °C, starts warm from its blankets and is slippery when cold', () => {
    const slick = new Tire(RED_BULL_RB19.front.tire);
    expect(slick.surface).toBe(70);
    expect(slick.warmth).toBeGreaterThan(0.97);
    const at = (t: number) => ((slick.surface = slick.core = t), slick.warmth);
    expect(at(30)).toBeLessThan(0.8);
    expect(at(105)).toBeCloseTo(1.1, 5);
    expect(at(180)).toBeLessThan(0.85);
    expect(new Tire(ALPINE_A110.front.tire).warmth).toBe(1);
  });
});
