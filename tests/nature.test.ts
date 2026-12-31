// @ts-expect-error node types are not installed; tests run in node
import { readFileSync } from 'node:fs';
import { InstancedBufferAttribute, Object3D, PerspectiveCamera, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import { Afloat } from '../src/physics/afloat';
import { CAR_SPECS } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { Climate, CLIMATE } from '../src/render/climate';
import { Seen } from '../src/render/gpuQueries';
import { Grass } from '../src/render/grass';
import { Thrift } from '../src/render/quality';
import { riverFlow } from '../src/render/riverFlow';
import { foamPattern } from '../src/render/water';
import { Patches, Wetness } from '../src/render/waterMesh';
import { CHOP, raise, TILES, TURNED, Waves, waveTrains } from '../src/render/waves';
import { stream } from '../src/random';
import { berthsAlong, mooring } from '../src/world/boats';
import { readCity } from '../src/world/cityFile';
import { digSea, distanceToShore, seabed } from '../src/world/sea';
import { insideRing } from '../src/world/shapes';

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
  it('has waves of whole numbers across each tile, as fast and as high as measured seas have them', () => {
    for (const kind of ['sea', 'river'] as const) {
      const trains = waveTrains(kind), deep = kind === 'sea' ? 9 : 5;
      expect(trains.length).toBeGreaterThan(80);
      for (const t of trains) {
        expect(Number.isInteger(t.kx) && Number.isInteger(t.kz)).toBe(true);
        const k = (2 * Math.PI * Math.hypot(t.kx, t.kz)) / TILES[kind][t.tile];
        expect(t.k).toBeCloseTo(k, 9);
        expect(t.speed).toBeCloseTo(Math.sqrt(9.81 * k * Math.tanh(k * deep)), 9);
        // Every train fits the pictures that hold it
        expect(Math.max(Math.abs(t.kx), Math.abs(t.kz))).toBeLessThan(32);
      }
      const rms = () => Math.sqrt(trains.reduce((s, t) => s + t.height ** 2, 0) / 2);
      const breeze = rms();
      // From trough to crest a sea is four times that: under a metre in a breeze, the river a few centimetres
      expect(breeze * 4).toBeGreaterThan(kind === 'sea' ? 0.5 : 0.02);
      expect(breeze * 4).toBeLessThan(kind === 'sea' ? 1.1 : 0.12);
      const steep = trains.reduce((s, t) => s + (t.height * t.k) ** 2, 0) / 2;
      expect(steep).toBeGreaterThan(0.004);
      expect(steep).toBeLessThan(0.04);
      raise(trains, kind, 2.6);
      expect(rms()).toBeGreaterThan(breeze * 1.4);
      raise(trains, kind, 1);
      expect(rms()).toBeCloseTo(breeze, 9);
    }
    // The same sea on every visit
    expect(waveTrains('sea')).toEqual(waveTrains('sea'));
  });

  it('knows how high the water stands over a spot, although waves carry it to and fro', () => {
    const slope = { x0: -200, z0: -200, step: 4, columns: 101, heights: Float32Array.from({ length: 101 * 101 }, (_, k) => -6 + 0.02 * (k % 101)) };
    for (const [kind, bed] of [['sea', undefined], ['sea', slope], ['river', undefined]] as const) {
      const waves = new Waves({ kind, level: 0, bed });
      for (let i = 0; i < 300; i++) waves.blow(kind === 'sea' ? 2.2 : 1.4, 0.05);
      waves.clock = 37.4;
      const random = stream('drawn');
      let worst = 0, sum = 0, highest = 0;
      for (let n = 0; n < 400; n++) {
        const [x, z] = [(random() - 0.5) * 340, (random() - 0.5) * 340];
        // As the shader does it: up from the pictures of the two larger tiles, at the piece of water that lies there in a calm
        const depth = waves.depthAt(x, z), s = Math.min(1, Math.max(0, depth / 2.4)), calm = s * s * (3 - 2 * s);
        const to = [0, 0, 0];
        for (const t of waves.trains) if (t.tile < 2) {
          const c = Math.cos(TURNED[t.tile]), q = Math.sin(TURNED[t.tile]), side = TILES[kind][t.tile];
          const u = (c * x + q * z) / side, v = (-q * x + c * z) / side;
          const a = 2 * Math.PI * (t.kx * (u - Math.floor(u)) + t.kz * (v - Math.floor(v))) - ((t.phase + t.speed * waves.clock) % (2 * Math.PI));
          const m = Math.hypot(t.kx, t.kz);
          to[0] += ((t.kx * c - t.kz * q) / m) * Math.cos(a) * t.height * CHOP * calm;
          to[1] += Math.sin(a) * t.height * calm;
          to[2] += ((t.kx * q + t.kz * c) / m) * Math.cos(a) * t.height * CHOP * calm;
        }
        // Breakers and run-up come on top of that in the shallows
        if (bed && depth < 4.4) continue;
        const off = Math.abs(waves.heightAt(x + to[0], z + to[2]) - to[1]);
        worst = Math.max(worst, off);
        sum += off * off;
        highest = Math.max(highest, Math.abs(to[1]));
      }
      expect(highest).toBeGreaterThan(kind === 'sea' ? 0.6 : 0.03);
      expect(Math.sqrt(sum / 400)).toBeLessThan(highest * 0.02);
      expect(worst).toBeLessThan(highest * 0.12);
    }
  });

  it('lets a river run along its banks, faster where it is narrow, and around an island', () => {
    const covers = (x: number, z: number) => Math.abs(z - 20 * Math.sin(x * 0.01)) < (Math.abs(x) < 60 ? 24 : 44) && Math.hypot((x - 200) / 3, z - 20 * Math.sin(2)) > 9;
    const river = riverFlow(covers, [-400, -120, 400, 120]);
    for (let x = -350; x <= 350; x += 25) {
      const [u, v] = river.at(x, 20 * Math.sin(x * 0.01));
      if (Math.abs(x - 200) < 60) continue;
      expect(u).toBeGreaterThan(0.2);
      // Within half a right angle of the way the bed runs
      expect(Math.abs(Math.atan2(v, u) - Math.atan(0.2 * Math.cos(x * 0.01)))).toBeLessThan(0.4);
    }
    const pace = (x: number, z: number) => Math.hypot(...river.at(x, z));
    expect(pace(0, 0)).toBeGreaterThan(pace(-250, 20 * Math.sin(-2.5)) * 1.3);
    expect(river.wetness.any(-20, -20, 40)).toBe(true);
    expect(river.wetness.any(0, 80, 16)).toBe(false);
    river.map.dispose();
  });

  it('lays out patches over the water in the picture and nowhere else', () => {
    const wet = new Wetness(-1000, -1000, 10, 200, 200, (_, j) => j < 100);
    const patches = new Patches(0, wet, 1);
    const eye = new PerspectiveCamera(58, 16 / 9, 0.1, 10000);
    eye.position.set(0, 3, 10);
    eye.lookAt(0, 0, -100);
    expect(patches.select(eye)).toBe(true);
    const at = patches.geometry.getAttribute('aPatch');
    const many = patches.geometry.instanceCount;
    expect(many * patches.geometry.index!.count / 3).toBeLessThan(13000);
    let area = 0;
    for (let i = 0; i < many; i++) {
      const [x, z, side] = [at.getX(i), at.getY(i), at.getZ(i)];
      // Behind the camera there is only the last cell or so of the coarse ones
      expect(z).toBeLessThan(10 + side);
      area += side * side;
      for (let k = 0; k < i; k++) expect(x < at.getX(k) + at.getZ(k) && at.getX(k) < x + side && z < at.getY(k) + at.getZ(k) && at.getY(k) < z + side).toBe(false);
    }
    expect(area).toBeGreaterThan(1e7);
    // The horizon is the upper edge of it, a little above the middle
    expect(patches.span.w).toBeGreaterThan(-0.1);
    expect(patches.span.w).toBeLessThan(0.3);
    // Inland, looking inland
    eye.position.set(0, 3, 500);
    eye.lookAt(0, 0, 800);
    patches.select(eye);
    for (let i = 0; i < patches.geometry.instanceCount; i++) expect(at.getY(i) + at.getZ(i)).toBeGreaterThan(900);
    // Seen from above, and by a driver who sinks from below: the same triangles, turned over
    const position = patches.geometry.getAttribute('position');
    for (const under of [true, false]) {
      patches.select(eye, under);
      const index = patches.geometry.index!;
      for (let k = 0; k < index.count; k += 3) {
        const [a, b, c] = [index.getX(k), index.getX(k + 1), index.getX(k + 2)];
        const up = (position.getZ(b) - position.getZ(a)) * (position.getX(c) - position.getX(a)) - (position.getX(b) - position.getX(a)) * (position.getZ(c) - position.getZ(a));
        expect(Math.sign(up)).toBe(under ? -1 : 1);
      }
    }
    patches.dispose();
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

it('sends the graphics chip every tuft that is sown again, and little else', () => {
  // Lawn, then a road for longer than the square is wide, then lawn
  const grass = new Grass(2500, (x, z, out) => { Object.assign(out, { y: z, r: 0.1, g: 0.2, b: 0.05, tall: 0.3 }); return Math.abs(x - 40) > 15; }, false);
  const car = new Vehicle(CAR_SPECS.a110, FLAT, new ObstacleSet()), eye = new PerspectiveCamera().position;
  const { aTuft, aBlade } = grass.mesh.geometry.attributes as Record<string, InstancedBufferAttribute>;
  const there = [aTuft, aBlade].map((a) => a.array.slice());
  let sent = 0;
  for (let n = 0; n < 200; n++) {
    eye.set(n * 0.4, 0, Math.sin(n / 9) * 6);
    grass.update(car, eye, 1);
    let now = 0;
    [aTuft, aBlade].forEach((a, i) => {
      if (!grass.mesh.visible) return;
      for (const { start, count } of a.updateRanges) { there[i].set(a.array.subarray(start, start + count), start); now += count; }
      a.clearUpdateRanges();
      if (grass.mesh.geometry.instanceCount) expect(there[i]).toEqual(a.array);
    });
    if (n) sent += now;
  }
  expect(sent / 200).toBeLessThan(2 * aTuft.array.length * 0.35);
});

it('asks again whether the river is to be seen once the graphics chip has forgotten the question', () => {
  // What WebGL does with a query from before the loss: it has no answer, not even that there is none yet
  let answer: boolean | null = true, made = 0;
  const gl = { createQuery: () => ({ made: ++made }), beginQuery() {}, endQuery() {}, isContextLost: () => false, QUERY_RESULT_AVAILABLE: 1, QUERY_RESULT: 2, getQueryParameter: (_: unknown, what: number) => (what === 1 ? answer : answer === null ? null : 0) };
  const mesh = new Object3D(), seen = new Seen({ getContext: () => gl } as unknown as WebGLRenderer, mesh);
  const draw = () => { (mesh.onBeforeRender as () => void)(); (mesh.onAfterRender as () => void)(); };
  draw();
  expect(seen.update()).toBe(false);
  draw();
  answer = null;
  expect(seen.update()).toBe(true);
  answer = true;
  draw();
  expect(made).toBe(2);
  expect(seen.update()).toBe(false);
});

it('carries grass on beyond the fine turf, and draws only what has grown', () => {
  const car = new Vehicle(CAR_SPECS.a110, FLAT, new ObstacleSet());
  const eye = new PerspectiveCamera().position;
  const sown = (from: number) => {
    const grass = new Grass(9000, (x, z, out) => { Object.assign(out, { y: 0, r: 0.1, g: 0.2, b: 0.05, tall: 0.3 }); return Math.hypot(x, z) > from; }, false, 0.42);
    grass.update(car, eye, 1);
    const ring = grass.mesh.children[0] as typeof grass.mesh;
    return [grass.mesh.visible, grass.mesh.geometry.instanceCount > 0, ring.visible];
  };
  expect(sown(0)).toEqual([true, true, true]);
  // Only far away: the ring alone
  expect(sown(40)).toEqual([true, false, true]);
  expect(sown(200)).toEqual([false, false, false]);
  // A phone goes without
  expect(new Grass(900, () => true, false, 0.68).mesh.children.length).toBe(0);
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

it('takes what a map has standing in the river for a boat, and keeps its place free', () => {
  const b = mooring([-17, 13, 17, 13, 18, 15.5, 17, 18, -17, 18]);
  expect([b.x, b.z]).toEqual([0.5, 15.5]);
  expect(Math.abs(Math.sin(b.heading))).toBeCloseTo(1);
  const berths = berthsAlong((x, z) => Math.abs(z) < 20 && Math.abs(x) < 300, [-300, -25, 300, 25], 6, [b]);
  expect(berths[0]).toBe(b);
  for (const o of berths.slice(1)) expect(Math.hypot(o.x - b.x, o.z - b.z)).toBeGreaterThanOrEqual(36);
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
