// @ts-expect-error node types are not installed; tests run in node
import { readFileSync } from 'node:fs';
import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Afloat } from '../src/physics/afloat';
import { CAR_SPECS } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { Climate, CLIMATE } from '../src/render/climate';
import { Grass } from '../src/render/grass';
import { Thrift } from '../src/render/quality';
import { foamPattern, waveTrains } from '../src/render/water';
import { berthsAlong } from '../src/world/boats';
import { readCity } from '../src/world/cityFile';
import { digSea, distanceToShore, seabed } from '../src/world/sea';
import { insideRing } from '../src/world/shapes';
import { Driven, Roads, Traffic } from '../src/world/traffic';

const file = (name: string) => new Blob([readFileSync(new URL(`../public/maps/${name}.bin`, import.meta.url))]);
const still = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

describe('hours and weather', () => {
  it('glides from day to night, with one light handing over to the other', () => {
    const c = new Climate('morning', 'clear');
    expect(CLIMATE.uNight.value).toBe(0);
    const day = c.light.power;
    c.setMoment('night');
    let least = Infinity;
    for (let i = 0; i < 300; i++) { c.update(1 / 60); least = Math.min(least, c.light.power); expect(c.light.toLight.y).toBeGreaterThan(0); }
    expect(CLIMATE.uNight.value).toBe(1);
    expect(c.changing).toBe(false);
    expect(c.dark).toBe(true);
    expect(c.light.power).toBeLessThan(day / 4);
    expect(least).toBeLessThan(0.05);
  });

  it('soaks the ground quickly and dries it slowly, and only a storm thunders', () => {
    const c = new Climate('morning', 'clear');
    const run = (s: number) => { for (let i = 0; i < s * 30; i++) c.update(1 / 30); };
    CLIMATE.uWet.value = 0;
    c.setWeather('rain');
    run(10);
    expect(CLIMATE.uWet.value).toBe(1);
    expect(c.thunder).toHaveLength(0);
    c.setWeather('clear');
    run(20);
    expect(CLIMATE.uWet.value).toBeGreaterThan(0.6);
    run(90);
    expect(CLIMATE.uWet.value).toBe(0);
    c.setWeather('storm');
    run(60);
    expect(c.thunder.length).toBeGreaterThan(1);
  });
});

describe('water', () => {
  it('has waves of whole numbers across the tile, each as fast as deep water makes its length', () => {
    for (const kind of ['sea', 'river'] as const) {
      const trains = waveTrains(kind);
      expect(trains.length).toBeGreaterThan(20);
      for (const t of trains) {
        expect(Number.isInteger(t.kx) && Number.isInteger(t.kz)).toBe(true);
        expect(t.speed).toBeCloseTo(Math.sqrt(9.81 * ((2 * Math.PI * Math.hypot(t.kx, t.kz)) / 46)), 6);
      }
      const rms = Math.sqrt(trains.reduce((s, t) => s + t.height ** 2, 0) / 2);
      expect(rms).toBeCloseTo(kind === 'sea' ? 0.19 : 0.026, 6);
    }
  });

  it('draws foam that repeats without a seam', () => {
    const { data, width } = foamPattern(128).image as unknown as { data: Uint8Array; width: number };
    const step = (a: number, b: number) => { let s = 0; for (let j = 0; j < width; j++) s += Math.abs(data[(j * width + a) * 2] - data[(j * width + b) * 2]); return s / width; };
    expect(step(width - 1, 0)).toBeLessThan(2 * step(40, 41) + 12);
  });

  it('knows how far it is to the shore, and falls away from it', () => {
    const w = new Uint8Array(49).fill(1);
    w[24] = 0;
    const d = distanceToShore(w, 7);
    expect(d[24]).toBe(0);
    expect(d[25]).toBe(1);
    expect(d[0]).toBeCloseTo(3 * Math.SQRT2, 5);
    expect(seabed(0)).toBe(0);
    expect(seabed(10)).toBeGreaterThan(0.3);
    expect(seabed(10)).toBeLessThan(0.7);
    expect(seabed(500)).toBe(9);
  });

  it('gives Copacabana a sea with a bottom, and leaves the hills of Fafe alone', async () => {
    const [copacabana, portugal] = await Promise.all([readCity(file('copacabana')), readCity(file('portugal'))]);
    const sea = digSea(copacabana)!;
    expect(sea.kind).toBe('sea');
    const deep = Array.from(copacabana.relief!.heights).filter((h) => h < sea.level - 3).length;
    expect(deep).toBeGreaterThan(5000);
    expect(digSea(portugal)).toBeUndefined();
  });

  const pond = (deep: number) => {
    const car = new Vehicle(CAR_SPECS.a110, { ...FLAT, sample: (x, z, out) => { const g = FLAT.sample(x, z, out); g.height = -deep; return g; }, level: () => -deep }, new ObstacleSet());
    car.reset(0, 0, 0);
    return { car, afloat: new Afloat(car, { surface: () => 0, covers: () => true, bed: () => -deep }) };
  };

  it('lets a car float for some seconds, level, before it goes under', () => {
    const { car, afloat } = pond(9);
    car.position.y = 5;
    let floats = 0, deepest = 0;
    for (let i = 0; i < 60 * 20 && !afloat.gone; i++) {
      if (!afloat.floating) car.update(still, 1 / 60);
      afloat.update(1 / 60);
      if (afloat.floating) floats += 1 / 60;
      if (floats > 1 && floats < 3) deepest = Math.max(deepest, afloat.depth);
    }
    expect(afloat.gone).toBe(true);
    expect(floats).toBeGreaterThan(3);
    expect(floats).toBeLessThan(13.1);
    // The roof stays out of the water at first
    expect(deepest).toBeLessThan(1.3);
    expect(afloat.hit).toBeGreaterThan(5);
    expect(Number.isFinite(car.position.x + car.orientation.w)).toBe(true);
  });

  it('holds a wading car back without drowning it', () => {
    const run = (deep: number) => {
      const { car, afloat } = pond(deep);
      car.velocity.z = 14;
      car.wheelSpeeds.fill(14 / 0.32);
      for (let i = 0; i < 90; i++) { car.update(still, 1 / 60); if (deep) afloat.update(1 / 60); }
      return { speed: car.speed, afloat };
    };
    const [dry, wet] = [run(0), run(0.5)];
    expect(wet.afloat.floating).toBe(false);
    expect(wet.speed).toBeLessThan(dry.speed * 0.6);
    expect(wet.speed).toBeGreaterThan(0.3);
  });
});

it('needs more road to stop in the wet', () => {
  const stop = (wet: number) => {
    const car = new Vehicle(CAR_SPECS.a110, FLAT, new ObstacleSet());
    car.reset(0, 0, 0);
    car.wet = wet;
    car.velocity.z = 100 / 3.6;
    car.wheelSpeeds.fill(100 / 3.6 / 0.32);
    for (let i = 0; i < 600 && car.speed > 0.5; i++) car.update({ ...still, brake: 1 }, 1 / 60);
    return car.position.z;
  };
  const [dry, wet] = [stop(0), stop(1)];
  expect(wet / dry).toBeGreaterThan(1.15);
  expect(wet / dry).toBeLessThan(1.6);
});

describe('traffic', () => {
  const streets = [{ p: [-200, 0, 0, 0, 200, 0] }, { p: [0, -200, 0, 0, 0, 200] }, { p: [200, 0, 200, 200, 0, 200] }];
  const town = () => ({ streets, obstacles: new ObstacleSet(), heightAt: () => 0, road: (x: number, z: number) => Math.min(Math.abs(x), Math.abs(z), Math.abs(x - 200), Math.abs(z - 200)) < 5 });

  it('joins streets where they meet', () => {
    const roads = new Roads(streets);
    expect(roads.x).toHaveLength(6);
    const middle = roads.x.findIndex((x, i) => x === 0 && roads.z[i] === 0);
    expect(roads.next[middle]).toHaveLength(4);
  });

  it('stays on the road and apart, and gives way to physics when it is hit', () => {
    const t = town();
    const traffic = new Traffic(t, 6);
    const me = new Vector3(60, 0, 60), v = new Vector3();
    const drivers = (traffic as unknown as { drivers: { body: Driven; x: number; z: number; to: number; speed: number }[] }).drivers;
    let moved = 0;
    for (let i = 0; i < 60 * 40; i++) {
      traffic.update(1 / 60, me, v);
      for (const d of drivers) if (d.to >= 0) { moved += d.speed / 60; expect(t.road(d.x, d.z) || d.speed < 7).toBe(true); }
    }
    expect(moved).toBeGreaterThan(300);
    const one = drivers.find((d) => d.to >= 0 && d.body.guided)!;
    one.body.pushScalar(9000, 0, 0, one.body.position.x, one.body.position.y, one.body.position.z, 0.001);
    expect(one.body.guided).toBe(false);
    traffic.reset();
    expect(one.body.guided).toBe(true);
  });
});

it('sows grass once per place and carries the square along with the camera', () => {
  let asked = 0;
  const grass = new Grass(400, (x, _z, out) => { asked++; Object.assign(out, { y: 1, r: 0.1, g: 0.2, b: 0.05, tall: 0.3 }); return x > 0; }, false, 0.5);
  const car = new Vehicle(CAR_SPECS.a110, FLAT, new ObstacleSet());
  const eye = new PerspectiveCamera().position;
  grass.update(car, eye, 1);
  expect(asked).toBe(400);
  grass.update(car, eye, 1);
  expect(asked).toBe(400);
  eye.x = 1;
  grass.update(car, eye, 1);
  expect(asked).toBe(440);
  expect(grass.mesh.visible).toBe(true);
  const at = grass.mesh.geometry.attributes.aTuft.array;
  for (let k = 0; k < at.length; k += 4) expect(Math.abs(at[k] - 1)).toBeLessThan(5.6);
});

it('moors boats along a wall, clear of it and of each other', () => {
  const covers = (x: number, z: number) => Math.abs(z) < 20 && Math.abs(x) < 300;
  const berths = berthsAlong(covers, [-300, -25, 300, 25], 6);
  expect(berths.length).toBeGreaterThan(2);
  for (const b of berths) {
    expect(Math.abs(b.z)).toBeGreaterThan(14);
    expect(Math.abs(Math.sin(b.heading))).toBeGreaterThan(0.9);
  }
});

it('tells what lies inside a ring', () => {
  const ring = [0, 0, 10, 0, 10, 10, 0, 10];
  expect([insideRing(ring, 5, 5), insideRing(ring, 11, 5), insideRing(ring, 5, -1)]).toEqual([true, false, false]);
});

it('leaves things out one at a time, and only when the picture cannot get any coarser', () => {
  const t = new Thrift();
  for (let i = 0; i < 1000; i++) expect(t.frame(40, false)).toBe(false);
  const steps: number[] = [];
  for (let i = 0; i < 1000; i++) if (t.frame(40, true)) steps.push(i);
  expect(steps).toHaveLength(3);
  expect(steps[0]).toBeGreaterThan(80);
  const fast = new Thrift();
  for (let i = 0; i < 1000; i++) fast.frame(16.7, true);
  expect(fast.level).toBe(0);
});
