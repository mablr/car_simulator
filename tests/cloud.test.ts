import { Vector2, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import { aerosolOf, createSource, Trail } from '../src/render/aerosol';

const NO_PUDDLES = [0, 0, 0, 0], idle = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

/** Straight on through the rain at an even speed */
function rain(id: CarId, kmh: number, { wet = 1, seconds = 2.5, unknown = false, step = 0.036, life = 9, wind = 0, dt = 1 / 60 } = {}) {
  const car = new Vehicle(CAR_SPECS[id], FLAT), v = kmh / 3.6, trail = new Trail({ step, life, max: 640 }, () => 0), blows = new Vector2(wind, 0);
  car.wet = wet;
  if (id === 'rb19') car.wheels.forEach((w) => { w.tire.tread = 3.5; });
  for (let i = 0; i < 200; i++) car.step(idle, 0.001);
  const drive = (follow = true) => {
    car.velocity.set(0, 0, v);
    car.angularVelocity.set(0, 0, 0);
    car.orientation.identity();
    car.wheels.forEach((w, i) => { car.wheelSpeeds[i] = v / w.tire.radius; });
    for (let s = 0; s < 16; s++) car.step(idle, dt / 16);
    car.position.x = 0;
    if (follow) trail.follow(car, dt, unknown ? undefined : NO_PUDDLES, wet, 0, unknown ? 1 : 0);
    trail.update(dt, blows);
  };
  for (let f = 0; f < seconds / dt; f++) drive();
  /** Optical depth from one side to the other so far behind the tail, so high over the road */
  const across = (back: number, y: number) => trail.between(new Vector3(-30, y, car.position.z - 2 - back), new Vector3(30, y, car.position.z - 2 - back));
  const thickest = (back: number) => Math.max(...[0.3, 0.6, 1, 1.5, 2, 2.6, 3.2, 4].map((y) => across(back, y)));
  /** Up to where one does not see through it: a third of the light is gone */
  const top = (back: number) => { let y = 0; while (y < 20 && across(back, y + 0.1) > 0.4) y += 0.1; return y; };
  return { car, trail, drive, across, thickest, top, source: aerosolOf(car, unknown ? undefined : NO_PUDDLES, wet, createSource()) };
}

describe('where fine water comes from', () => {
  it('out of the floor of a racing car above all, and from under any other hardly at all', () => {
    const racer = rain('rb19', 250, { seconds: 0.2 }).source, slow = rain('rb19', 80, { seconds: 0.2 }).source, road = rain('a110', 130, { seconds: 0.2 }).source;
    // Without what the floor does there would be far less of it to see
    const { car } = rain('rb19', 250, { seconds: 0.2 });
    const spec = { ...car.spec, aero: { ...car.spec.aero, floor: undefined, liftAreaFront: 0, liftAreaRear: 0 } };
    const flat = aerosolOf(Object.assign(Object.create(car) as Vehicle, { spec }), NO_PUDDLES, 1, createSource());
    expect(racer.cover).toBeGreaterThan(1.6 * flat.cover);
    expect(racer.under).toBeGreaterThan(1.2 * 69.4);
    expect(slow.floor).toBeLessThan(0.1 * slow.tyres);
    expect(road.floor).toBeLessThan(0.2 * road.tyres);
    expect(road.tyres).toBeGreaterThan(3);
    // Never more than lies on the road where it goes
    expect(racer.tyres + racer.floor + racer.body).toBeLessThan(0.0012 * 2 * 69.4 * 1000);
  });

  it('is less with less downforce, less water, and none in the dry', () => {
    const { car } = rain('rb19', 250, { seconds: 0.3 }), it = (wet: number) => aerosolOf(car, NO_PUDDLES, wet, createSource());
    const whole = it(1);
    expect(it(0).cover).toBe(0);
    expect(it(0.6).cover).toBeLessThan(0.7 * whole.cover);
    car.parts.downforce[0] = car.parts.downforce[1] = 0.3;
    for (let i = 0; i < 200; i++) car.step(idle, 0.001);
    const harmed = it(1);
    expect(harmed.floor).toBeLessThan(0.9 * whole.floor);
    expect(harmed.rises).toBeLessThan(0.7 * whole.rises);
  });

  it('is guessed right for a car of which only the place and the speed are known', () => {
    for (const id of ['a110', 'rb19'] as const) {
      const known = rain(id, 200, { seconds: 0.3 }).source, heard = rain(id, 200, { seconds: 0.3, unknown: true }).source;
      expect(heard.cover / known.cover, id).toBeGreaterThan(0.6);
      expect(heard.cover / known.cover, id).toBeLessThan(1.6);
    }
  });
});

describe('the cloud behind a car', () => {
  it('hides everything behind a racing car at 250 km/h, higher than its wing within ten metres, and is still there a hundred metres on', () => {
    const { thickest, top } = rain('rb19', 250);
    expect(thickest(5)).toBeGreaterThan(5);
    expect(thickest(20)).toBeGreaterThan(4);
    expect(thickest(100)).toBeGreaterThan(1.5);
    expect(top(10)).toBeGreaterThan(2);
    expect(top(60)).toBeGreaterThan(3);
    expect(top(60)).toBeLessThan(8);
  });

  it('is a low haze at 80 km/h, and as high as the roof behind a road car on a motorway', () => {
    expect(rain('a110', 80).thickest(20)).toBeLessThan(0.5);
    const road = rain('a110', 130);
    expect(road.thickest(5)).toBeGreaterThan(1);
    expect(road.top(6)).toBeGreaterThan(0.9);
    expect(road.top(6)).toBeLessThan(2);
    expect(road.thickest(60)).toBeLessThan(0.7);
  });

  it('is one even body, however fast it is driven and however slow the machine', () => {
    for (const [kmh, dt] of [[70, 1 / 60], [130, 1 / 60], [250, 1 / 60], [250, 1 / 20]]) {
      const run = rain('rb19', kmh, { dt });
      // Along it, and from one picture to the next right behind the tail
      const along = Array.from({ length: 40 }, (_, i) => run.across(6 + i * 0.35, 0.9));
      for (let i = 1; i < along.length; i++) expect(Math.abs(along[i] / along[i - 1] - 1), `${kmh} km/h`).toBeLessThan(0.1);
      const near: number[] = [];
      for (let f = 0; f < 12; f++) { run.drive(); near.push(run.across(4, 0.9)); }
      expect(Math.max(...near) / Math.min(...near), `${kmh} km/h`).toBeLessThan(1.15);
    }
  });

  it('begins at the tail: it neither stands in the car nor runs ahead of it, not even where stretches are few and long', () => {
    for (const run of [rain('rb19', 250), rain('rb19', 250, { unknown: true }), rain('rb19', 250, { unknown: true, step: 0.06 }), rain('a110', 130)]) {
      for (let f = 0; f < 8; f++) {
        run.drive();
        // Across the front axle, against behind the tail
        const over = (z: number) => run.trail.between(new Vector3(-30, 0.8, run.car.position.z + z), new Vector3(30, 0.8, run.car.position.z + z));
        expect(over(1.6)).toBeLessThan(0.08 * over(-7));
      }
    }
  });

  it('hangs for seconds, goes with the wind and is gone in the end without a jump', () => {
    const run = rain('rb19', 200, { wind: 2 }), { trail } = run, slot = 40, x = trail.at(slot).x, left: number[] = [];
    run.car.velocity.set(0, 0, 0);
    for (let f = 0; f < 60 * 9; f++) { trail.update(1 / 60, new Vector2(2, 0)); left.push(trail.lively ? trail.at(slot).cover : 0); if (f === 59) expect(trail.at(slot).x - x).toBeCloseTo(2, 1); }
    expect(left[120]).toBeGreaterThan(0.4 * left[0]);
    for (let i = 1; i < left.length; i++) expect(left[i - 1] - left[i]).toBeLessThan(0.02 * left[0]);
    expect(trail.lively).toBe(false);
  });
});
