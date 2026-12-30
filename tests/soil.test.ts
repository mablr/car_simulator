import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ALPINE_A110, AUDI_QUATTRO, RED_BULL_RB19 } from '../src/physics/carSpec';
import type { SoilKind } from '../src/physics/ground';
import { At, ejection, Ruts, SoilWheel } from '../src/physics/soil';
import { drive, rolling, straight, uniform } from './runs';

const B = 0.2, R = 0.32;
/** Roll one wheel along z over fresh or rutted ground */
function roll(kind: SoilKind, { load = 4000, v = 10, spin = 10 / R, wet = 0, metres = 6, ruts = new Ruts(), across = 0 }: { load?: number; v?: number; spin?: number; wet?: number; metres?: number; ruts?: Ruts; across?: number } = {}) {
  const w = new SoilWheel(), p = new Float64Array(At.slots), dt = 0.001;
  p.set([load, v, across, spin, wet, B, R, 215e3, dt]);
  p[At.aheadZ] = 1;
  for (let z = 0; z < metres; z += v * dt) {
    p[At.z] = z;
    w.tread(kind, ruts, p);
  }
  return { w, ruts };
}

describe('soft ground', () => {
  it('lets a wheel sink as Bekker works out for dry sand', () => {
    // p = k z^n integrated over the rim of a rigid wheel gives W = b k sqrt(D) (3 - n) / 3 z^(n + 1/2)
    const z = roll('sand').w.sink, k = 0.99e3 / B + 2.2e6;
    expect((B * k * Math.sqrt(2 * R) * 1.9 * z ** 1.6) / 3).toBeCloseTo(4000, -2);
  });

  it('holds the car back by the work the rut costs, no more and no less', () => {
    const { w } = roll('sand', { metres: 10 });
    // Work per metre of rut: pressure over the depth, over the width
    let work = 0;
    const k = 0.99e3 / B + 2.2e6, n = 2000;
    for (let i = 0; i < n; i++) work += k * (((i + 0.5) / n) * w.sink) ** 1.1 * (w.sink / n) * B;
    expect(-w.along / work).toBeCloseTo(1, 2);
    expect(-w.along / 4000).toBeGreaterThan(0.12);
  });

  it('is firmer for whoever follows in the track, and soaked turf softer than dry', () => {
    const first = roll('sand');
    const second = roll('sand', { ruts: first.ruts, metres: 5 });
    expect(Math.abs(second.w.along)).toBeLessThan(0.7 * Math.abs(first.w.along));
    expect(second.w.sink).toBeGreaterThan(first.w.sink);
    expect(second.w.sink).toBeLessThan(first.w.sink * 1.4);
    expect(roll('turf', { wet: 1 }).w.sink).toBeGreaterThan(2.5 * roll('turf').w.sink);
    expect(roll('track').w.sink).toBeLessThan(0.002);
  });

  it('gives no more push than it can be sheared with, and that only with slip', () => {
    const gentle = roll('turf', { spin: 10.2 / R }).w, hard = roll('turf', { spin: 14 / R }).w;
    expect(hard.hold).toBeGreaterThan(gentle.hold);
    expect(hard.hold).toBeLessThanOrEqual(hard.most);
    // Mohr-Coulomb: cohesion times area, load times tan(phi)
    expect(hard.most).toBeGreaterThan(4000 * Math.tan((29 * Math.PI) / 180));
    expect(hard.most).toBeLessThan(4000);
  });

  it('pushes back sideways, and flies backwards and up off a spinning wheel', () => {
    expect(roll('sand', { across: 2 }).w.across).toBeLessThan(-100);
    expect(roll('sand', { across: -2 }).w.across).toBeGreaterThan(100);
    const spinning = roll('turf', { spin: 60, wet: 1 }).w;
    expect(spinning.thrown).toBeGreaterThan(5 * roll('turf', { wet: 1 }).w.thrown);
    const v = ejection(new Vector3(), new Vector3(0, 0, 1), new Vector3(0, 1, 0), 10, 60 * R, spinning.sink, R);
    expect(v.z).toBeLessThan(0);
    expect(v.y).toBeGreaterThan(3);
    // Seen from the hub it leaves with the speed of the tread
    expect(Math.hypot(v.y, v.z - 10)).toBeCloseTo(60 * R, 5);
  });

  it('forgets ruts only once their place in the field is needed', () => {
    const r = new Ruts();
    r.press(3, -7, 0.05);
    r.press(3, -7, 0.02);
    expect(r.at(3, -7)).toBeCloseTo(0.05);
    expect(r.at(3 + 64, -7)).toBe(0);
    r.press(3 + 64, -7, 0.01);
    expect(r.at(3, -7)).toBe(0);
  });

  it('stops a car in a gravel trap much sooner than on grass, yet lets it crawl out again', () => {
    const trap = uniform('dirt', 0.72, 2.1, { rough: 4, soil: 'sand' }), lawn = uniform('grass', 0.72, 1.7, { rough: 4, soil: 'turf' });
    for (const spec of [ALPINE_A110, AUDI_QUATTRO, RED_BULL_RB19]) {
      const slowed = (ground: typeof trap) => {
        const car = rolling(spec, 100, ground);
        car.drivetrain.gear = car.drivetrain.targetGear = 0;
        const v = car.speed;
        drive(car, 1, () => ({ steer: straight(car) }));
        return (v - car.speed) / 9.81;
      };
      expect(slowed(trap)).toBeGreaterThan(0.17);
      expect(slowed(trap)).toBeGreaterThan(2.5 * slowed(lawn));
      const car = rolling(spec, 1, trap);
      const { z } = car.position;
      drive(car, 12, () => ({ throttle: 0.7, steer: straight(car) }));
      expect(car.position.z - z).toBeGreaterThan(4);
    }
  });
});
