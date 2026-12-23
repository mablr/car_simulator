import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import { CityGround } from '../src/world/cityGround';

const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
const box = (z: number) => [[-60, -60, 60, -60, 60, z, -60, z]];
/** A road up to z = 10, then a pavement */
const kerb = new CityGround({
  bounds: [-60, -60, 60, 60], surfaces: [{ k: 'walk', p: box(60) }, { k: 'asphalt', p: box(10) }], bridges: [], level: { water: -6 },
} as unknown as ConstructorParameters<typeof CityGround>[0]);

function rolling(ground: ConstructorParameters<typeof Vehicle>[1], kmh: number, z = 0, heading = 0) {
  const car = new Vehicle(ALPINE_A110, ground);
  car.reset(0, z, heading);
  car.velocity.set(Math.sin(heading), 0, Math.cos(heading)).multiplyScalar(kmh / 3.6);
  for (let i = 0; i < 4; i++) (car as any).wheelSpeeds[i] = kmh / 3.6 / 0.317;
  car.drivetrain.gear = car.drivetrain.targetGear = 0;
  return car;
}
const run = (car: Vehicle, seconds: number, controls: Partial<Controls> = {}) => {
  for (let i = 0; i < seconds * 1000; i++) car.step({ ...idle, ...controls }, 0.001);
  return car;
};
const flats = (car: Vehicle) => car.damage.wheels.filter((w) => w.punctured).length;

describe('tyres', () => {
  it('grip better warm than cold, and worse again overheated', () => {
    const { tire } = rolling(FLAT, 0).wheels[0];
    const at = (t: number) => ((tire.surface = tire.core = t), tire.warmth);
    expect(at(85)).toBeGreaterThan(at(30) * 1.08);
    expect(at(220)).toBeLessThan(at(30));
  });

  it('hardly wear or warm up just rolling, but sliding heats and scrubs them', () => {
    const cruise = run(rolling(FLAT, 90), 10).wheels[2].tire;
    expect(cruise.surface).toBeLessThan(40);
    expect(cruise.wear).toBeLessThan(0.001);
    const skid = run(rolling(FLAT, 90), 3, { handbrake: 1 }).wheels[2].tire;
    expect(skid.surface).toBeGreaterThan(45);
    expect(skid.wear).toBeGreaterThan(0.01);
  });

  it('burst when worn through, then come off the rim in pieces', () => {
    const car = rolling(FLAT, 100);
    car.wheels[2].tire.wear = 1;
    run(car, 1);
    expect(car.damage.wheels.map((w) => w.punctured)).toEqual([false, false, true, false]);
    expect(car.damage.wheels[2].carcass).toBeLessThan(1);
    expect(car.damage.wheels[2].carcass).toBeGreaterThan(0.7);
    for (let i = 0; i < 20; i++) {
      car.velocity.setLength(28);
      run(car, 1);
    }
    expect(car.damage.wheels[2].carcass).toBe(0);
    expect(car.wheels[2].tire.radius).toBeCloseTo(ALPINE_A110.rear.tire.rimRadius, 2);
  });

  it('survive a kerb taken slowly or at a shallow angle, not one taken fast', () => {
    for (const kmh of [45, 60, 70]) expect(flats(run(rolling(kerb, kmh, 0), 2))).toBe(0);
    expect(flats(run(rolling(kerb, 90, 0), 1))).toBe(4);
    expect(flats(run(rolling(kerb, 60, 0, 1.4), 2.5))).toBe(0);
  });

  it('survive brushing along a slanting kerb, which the map draws in small steps', () => {
    for (const slant of [0.2, 0.5, 0.9]) {
      // Pavement on the left of a road that runs at `slant` from north
      const [s, c] = [Math.sin(slant), Math.cos(slant)];
      const at = (across: number, along: number) => [along * s + across * c, along * c - across * s];
      const pavement = [...at(1.5, -80), ...at(1.5, 80), ...at(40, 80), ...at(40, -80)];
      const ground = new CityGround({
        bounds: [-80, -80, 80, 80], surfaces: [{ k: 'asphalt', p: [[-80, -80, 80, -80, 80, 80, -80, 80]] }, { k: 'walk', p: [pavement] }], bridges: [], level: { water: -6 },
      } as unknown as ConstructorParameters<typeof CityGround>[0]);
      const burst = (kmh: number, degrees: number) => flats(run(rolling(ground, kmh, 0, slant + (degrees * Math.PI) / 180), 1.5)) > 0;
      for (const kmh of [50, 90, 130]) expect({ slant, kmh, burst: burst(kmh, 5) }).toEqual({ slant, kmh, burst: false });
      expect(burst(90, 10)).toBe(false);
      expect(burst(90, 60)).toBe(true);
    }
  });

  it('are new again after a repair', () => {
    const car = run(rolling(kerb, 90, 0), 1);
    car.repair();
    let top = 0;
    for (let i = 0; i < 1500; i++) {
      car.step({ ...idle, brake: 1 }, 0.001);
      top = Math.max(top, car.position.y);
    }
    expect(flats(car)).toBe(0);
    expect(car.wheels.every((w) => w.tire.wear < 0.1 && w.tire.radius === w.tire.spec.radius && w.tire.flat === 0)).toBe(true);
    expect(top).toBeLessThan(0.65);
  });
});
