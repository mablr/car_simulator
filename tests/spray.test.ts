import { Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { type Controls, Vehicle } from '../src/physics/vehicle';
import { CarShape, Contact } from '../src/render/carShape';
import { flownAt, flownTo, landing, LANDED } from '../src/render/flight';
import { fanned, FEELERS } from '../src/render/sheets';
import type { Known } from '../src/render/known';
import { Shower } from '../src/render/shower';
import { Smoke } from '../src/render/smoke';
import { stream } from '../src/random';
import { BOW, eased, evenly, FILM, floats, jet, largest, shareOut, SIDE, slowing, terminal, threads, together, TREAD } from '../src/render/tyreWater';

const IDS: readonly CarId[] = ['a110', 'quattro', 'rb19'];
afterEach(() => { vi.restoreAllMocks(); });
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

describe('drops', () => {
  it('fall as fast as measured (Gunn and Kinzer, 1949)', () => {
    for (const [mm, speed] of [[0.1, 0.27], [0.3, 1.17], [0.5, 2.06], [1, 4.03], [2, 6.49], [3, 8.06], [4, 8.83], [5, 9.09]]) {
      expect(terminal(mm / 1000) / speed, `${mm} mm`).toBeGreaterThan(0.86);
      expect(terminal(mm / 1000) / speed, `${mm} mm`).toBeLessThan(1.14);
    }
  });

  it('come as far with an even drag as with the real one', () => {
    for (const mm of [0.15, 0.4, 1, 2, 4]) for (const v of [5, 15, 30, 70]) {
      let u = v, x = 0;
      const k = evenly(mm / 1000, v);
      for (let i = 0; i < 3000; i++) { u -= u * slowing(mm / 1000, u) * 1e-4; x += u * 1e-4; }
      expect(((v * (1 - Math.exp(-k * 0.3))) / k) / x, `${mm} mm at ${v} m/s`).toBeGreaterThan(0.75);
      expect(((v * (1 - Math.exp(-k * 0.3))) / k) / x, `${mm} mm at ${v} m/s`).toBeLessThan(1.25);
    }
  });

  it('are slowed by what the table says', () => {
    for (let i = 0; i < 400; i++) {
      const size = 3e-5 * 200 ** ((i % 20) / 19), speed = Math.floor(i / 20) * 5.3;
      expect(Math.abs(eased(size, speed) / evenly(size, speed) - 1), `${size} m, ${speed} m/s`).toBeLessThan(0.035);
    }
  });

  it('are the finer the faster: some tenths of a millimetre off a tyre on the motorway', () => {
    expect(threads(28, 0.32) * 1000).toBeGreaterThan(0.2);
    expect(threads(28, 0.32) * 1000).toBeLessThan(0.7);
    expect(threads(80, 0.36) * 1000).toBeLessThan(0.25);
    // Weber number of 12, and 6 mm at the most
    expect(largest(28) * 1000).toBeCloseTo(0.93, 1);
    expect(largest(3) * 1000).toBeCloseTo(5.5, 1);
  });

  it('are borne by rising air, and land where still air lets them', () => {
    const at = new Vector3(0, 1, 0), v = new Vector3(3, 2, 0), wind = new Vector3(2, 0, 1), p = new Vector3(), q = new Vector3();
    const t = landing(at, v, 6, 0, () => 0, wind);
    flownTo(at, v, 6, t, p, wind);
    expect(p.y).toBeCloseTo(0, 3);
    expect(p.x).toBeCloseTo(LANDED.x, 6);
    expect(p.z).toBeGreaterThan(0.2);
    expect(flownAt(v, 6, 3, q, wind).y).toBeCloseTo(-9.81 / 6, 2);
    expect(landing(at, v, 6, 0, () => 0, new Vector3(0, 4, 0))).toBe(Infinity);
    expect(landing(at, new Vector3(0, -40, 0), 6, 0, () => 0, new Vector3(0, 4, 0))).toBeLessThan(0.05);
  });
});

describe('water at a tyre', () => {
  const out = new Float64Array(4);
  const sum = () => out[0] + out[1] + out[2] + out[3];

  it('leaves it by four ways, and never more than there was', () => {
    for (const film of [0.0003, 0.0012, 0.01, 0.04]) for (const v of [3, 12, 30, 80]) for (const spin of [0, 0.5 * v, v, 2 * v]) {
      shareOut(film, 0.2, 7, v, spin, out);
      expect(sum()).toBeLessThanOrEqual(film * 0.2 * Math.max(v, 1.5) * 1000 * 1.0001);
      for (const kg of out) expect(kg).toBeGreaterThanOrEqual(0);
    }
  });

  it('is in the grooves on a wet road, and beside the tyre in a puddle', () => {
    shareOut(0.0012, 0.205, 7, 28, 28, out);
    expect(out[TREAD]).toBeGreaterThan(out[FILM]);
    expect(out[SIDE] + out[BOW]).toBeLessThan(0.1);
    shareOut(0.03, 0.205, 7, 17, 17, out);
    expect(out[SIDE]).toBeGreaterThan(10 * out[TREAD]);
    expect(out[SIDE]).toBeGreaterThan(50);
    expect(out[SIDE]).toBeLessThan(105);
    // Walking through it the tyre heaps more up in front of itself
    const fast = out[BOW] / out[SIDE];
    shareOut(0.03, 0.205, 7, 3, 3, out);
    expect(out[BOW] / out[SIDE]).toBeGreaterThan(1.5 * fast);
  });

  it('is not picked up by a locked wheel, nor by a slick', () => {
    shareOut(0.0012, 0.205, 7, 28, 0, out);
    expect(out[FILM] + out[TREAD]).toBe(0);
    shareOut(0.0012, 0.4, 0, 60, 60, out);
    expect(out[TREAD]).toBe(0);
    expect(out[FILM]).toBeGreaterThan(1);
    // One that spins on the spot throws little: it has soon wiped its place dry
    shareOut(0.0012, 0.2, 7, 0.1, 20, out);
    expect(sum()).toBeGreaterThan(0.05);
    expect(sum()).toBeLessThan(0.6);
  });
});

describe('a splash', () => {
  it('leaves at a good share of the speed of what makes it, ever faster with speed and depth, flatter the faster', () => {
    const at = floats(215e3), of = (deep: number, blunt: number, kmh: number) => ({ ...jet(deep, blunt, kmh / 3.6, at) });
    for (const blunt of [0, 1]) for (const deep of [0.05, 0.2, 0.8]) for (let kmh = 20, was = of(deep, blunt, 10); kmh < 300; kmh += 20) {
      const now = of(deep, blunt, kmh);
      expect(now.fast).toBeGreaterThan(was.fast);
      expect(now.fast * Math.sin(now.steep)).toBeGreaterThan(was.fast * Math.sin(was.steep));
      expect(now.steep).toBeLessThan(was.steep);
      expect(of(deep * 1.5, blunt, kmh).fast).toBeGreaterThan(now.fast);
      expect(of(deep, 1, kmh).fast).toBeGreaterThanOrEqual(now.fast);
      was = now;
    }
    // A road car in 3 cm at 100 km/h: some 40 degrees in the shallows of speed, near 20 where it floats (Maltby and Slatter)
    expect(of(0.15, 0, 100).fast / (100 / 3.6)).toBeGreaterThan(0.35);
    expect(of(0.15, 0, 100).fast / (100 / 3.6)).toBeLessThan(0.65);
    expect((of(0.05, 0, 5).steep * 180) / Math.PI).toBeGreaterThan(36);
    expect((of(0.05, 0, 95).steep * 180) / Math.PI).toBeLessThan(26);
  });

  it('keeps its speed the longer the more of it flies together, and never less long than a drop alone', () => {
    for (const alone of [0.6, 2, 9]) for (let kg = 0.1, was = together(alone, 0, 12); kg < 50; kg *= 2) {
      const now = together(alone, kg, 12);
      expect(now).toBeLessThanOrEqual(was);
      expect(now).toBeLessThanOrEqual(alone);
      was = now;
    }
    expect(together(6, 10, 10)).toBeLessThan(1.5);
  });

  it('goes up behind a wheel that spins in it, instead of aside', () => {
    const rolls = shareOut(0.05, 0.2, 5, 5, 5, new Float64Array(4)), spins = shareOut(0.05, 0.2, 5, 5, 20, new Float64Array(4));
    expect(spins[TREAD]).toBeGreaterThan(5 * rolls[TREAD]);
    expect(spins[SIDE]).toBeLessThan(rolls[SIDE]);
  });
});

/** Driving through the wet: the car, its shape and its water, one picture after the other */
function drive(id: CarId, kmh: number, { wet = 1, depth = 0, max = 2200, yaw = 0, spin = 1, high = 0 } = {}) {
  const car = new Vehicle(CAR_SPECS[id], FLAT);
  car.wet = wet;
  for (let i = 0; i < 200; i++) car.step(idle, 0.001);
  const v = kmh / 3.6;
  car.velocity.set(Math.sin(yaw) * v, 0, Math.cos(yaw) * v);
  car.position.y += high;
  car.wheels.forEach((w, i) => {
    car.wheelSpeeds[i] = (spin * v) / w.tire.radius;
    if (id === 'rb19') w.tire.tread = 3.5;
  });
  const shape = new CarShape(car), smoke = new Smoke(() => 0, 420, false);
  smoke.shape = shape;
  const shower = new Shower(car, shape, max, () => 0, smoke);
  const eye = new Vector3(0, 2, -8);
  const puddle = [depth, depth, depth, depth], mud = [0, 0, 0, 0];
  const step = (controls: Partial<Controls>, dt = 1 / 60) => {
    for (let i = 0; i < 4; i++) car.puddle[i] = depth;
    for (let k = 0; k < 16; k++) car.step({ ...idle, ...controls }, dt / 16);
    shape.follow(car, dt);
    shape.publish();
    shower.tick(dt, puddle, wet, mud);
    smoke.wet = wet;
    smoke.update(car, eye, dt);
  };
  return { car, shape, shower, smoke, step, puddle };
}

/** All handfuls of drops that would be drawn now. @returns how many */
function look({ shower: { spray } }: Pick<ReturnType<typeof drive>, 'shower'>, see: (p: Vector3, d: Float32Array, age: number) => void) {
  const p = new Vector3(), v = new Vector3(), wind = new Vector3();
  let n = 0;
  for (let i = 0; i < spray.mesh.geometry.instanceCount; i++) {
    const d = spray.read(i), age = spray.now - d[3];
    if (d[19] > 0.5 || age < 0 || age >= d[11]) continue;
    flownTo(p.set(d[0], d[1], d[2]), v.set(d[4], d[5], d[6]), d[7], age, p, wind.set(d[8], d[9], d[10]));
    see(p, d, age);
    n++;
  }
  return n;
}

/** Area that the fine water in the air takes out of the light, m² */
function hanging({ smoke: { cloud: { trail } } }: Pick<ReturnType<typeof drive>, 'smoke'>) {
  let sum = 0;
  for (let i = 0; i < trail.used; i++) sum += trail.at(i).cover;
  return sum;
}

describe('what a car throws up in the wet', () => {
  const STATES: readonly [string, number, Parameters<typeof drive>[2], (frame: number) => Partial<Controls>][] = [
    ['straight on', 100, {}, () => ({ throttle: 0.3 })],
    ['through a puddle', 65, { depth: 0.03 }, () => ({})],
    ['braking hard and steering', 110, {}, (f) => (f < 25 ? {} : { brake: 1, steer: 0.4 })],
    ['swerving', 90, { depth: 0.012 }, (f) => ({ throttle: 0.5, steer: Math.sin(f / 7) * 0.6 })],
    ['in a drift', 60, {}, () => ({ throttle: 1, steer: 0.5, handbrake: 0.5 })],
    ['broadside', 70, { yaw: 1.2, depth: 0.01 }, () => ({ steer: -0.5 })],
    ['locked', 80, { spin: 0 }, () => ({ handbrake: 1, brake: 1 })],
    ['off the line', 1, { spin: 12 }, () => ({ throttle: 1 })],
    ['backwards', -30, { depth: 0.02 }, () => ({ steer: 0.7 })],
    ['landing', 90, { high: 0.5 }, () => ({})],
  ];

  it.each(IDS)('%s: none of it is ever drawn inside the car or under the road', (id) => {
    const near = new Contact(), at = new Vector3();
    for (const [name, kmh, how, controls] of STATES) {
      const run = drive(id, kmh, how);
      let seen = 0, inside = 0, deepest = 0, under = 0, fog = 0, inFog = 0;
      for (let f = 0; f < 75; f++) {
        run.step(controls(f));
        seen += look(run, (p) => {
          const gap = run.shape.near(p, near);
          // The shader leaves out what is deeper than 3 cm, and makes the rest as small as the room there is
          if (gap < -0.03) inside++;
          deepest = Math.min(deepest, gap);
          if (p.y < -0.02) under++;
        });
        const { trail } = run.smoke.cloud;
        for (let i = 0; i < trail.used; i++) {
          const s = trail.at(i);
          if (s.cover <= 0) continue;
          at.set(s.x, s.y, s.z);
          fog++;
          if (run.shape.near(at, near) < -0.05) inFog++;
          if (at.y < 0) under++;
        }
      }
      expect(seen, name).toBeGreaterThan(200);
      // What lies just over the road where a landing squashes a tyre flat is run over: more of it has to be left out for a moment
      expect(inside / seen, `${name}, deepest ${deepest.toFixed(3)}`).toBeLessThan(name === 'landing' ? 0.02 : 0.004);
      expect(under, name).toBe(0);
      if (id !== 'rb19' && name === 'through a puddle') expect(run.shower.sheets.mesh.visible).toBe(true);
      expect(inFog / Math.max(fog, 1), `fog ${name}`).toBeLessThan(0.01);
    }
  });

  it.each(IDS)('%s: a sheet of water ends where it meets the car', (id) => {
    const near = new Contact(), from = new Vector3(), foot = new Vector3(), rim = new Vector3(), v = new Vector3(), p = new Vector3();
    for (const [kmh, steer] of [[65, 0], [80, 0.5], [45, -0.8]]) {
      const run = drive(id, kmh, { depth: 0.03 }), { sheets } = run.shower;
      let seen = 0, inside = 0;
      for (let f = 0; f < 60; f++) {
        run.step({ steer });
        for (let i = 0; i < sheets.wings * (sheets.columns + 1); i++) {
          const d = sheets.read(i), age = sheets.now - d[3];
          if (d[11] <= 0 || age < 0 || age > d[11]) continue;
          for (let k = 0; k < FEELERS; k++) {
            if (age > d[12 + k]) continue;
            fanned(foot.fromArray(d, 4), rim.fromArray(d, 8), k / (FEELERS - 1), v);
            flownTo(from.fromArray(d), v, d[7], age, p);
            seen++;
            if (run.shape.near(p, near) < -0.05) inside++;
          }
        }
      }
      expect(seen, `${kmh} km/h`).toBeGreaterThan(2000);
      expect(inside / seen, `${kmh} km/h`).toBeLessThan(0.01);
    }
  });

  it('throws as if each handful were worked out by itself, but hardly has to', () => {
    // The same dice each time: what a few heavy handfuls bring differs by up to a third from one run to the next, with or without what is known
    vi.spyOn(Math, 'random').mockImplementation(stream('spray'));
    for (const [id, kmh, depth, yaw] of [['quattro', 60, 0, 0], ['quattro', 100, 0.012, 0], ['a110', 50, 0.01, 0.8], ['rb19', 60, 0, 0]] as const) {
      const [knows, asks] = [true, false].map((known) => {
        const run = drive(id, kmh, { depth }), { car, shape, shower } = run, inner = shower as unknown as { known: Known; held: Float64Array; onBody: number };
        if (!known) { inner.known.recall = () => false; inner.known.again = () => 0; }
        const fly = shape.fly.bind(shape), launch = shower.spray.launch.bind(shower.spray), v = kmh / 3.6;
        const sum = { flies: 0, drops: 0, rings: 0, air: 0, high: 0, wide: 0, cover: 0, held: 0 }, frames = 420;
        for (let f = 0; f < frames + 60; f++) {
          if (f === 60) {
            shape.fly = (...all) => { sum.flies++; return fly(...all); };
            shower.spray.launch = (...all) => { sum[all[12] ? 'rings' : 'drops']++; return launch(...all); };
          }
          const { y } = car.velocity;
          car.velocity.set(Math.sin(yaw) * v, 0, Math.cos(yaw) * v).applyQuaternion(car.orientation).setY(y);
          car.angularVelocity.y = 0;
          car.wheels.forEach((w, i) => { car.wheelSpeeds[i] = v / w.tire.radius; });
          run.step({ throttle: 0.2 });
          if (f < 60) continue;
          sum.held += inner.held[0] + inner.held[2] + inner.onBody;
          if (f % 4 === 0) sum.air += look(run, (p, d) => { sum.high += p.y; sum.wide += Math.abs(p.x - car.position.x); sum.cover += d[14]; });
        }
        sum.high /= sum.air; sum.wide /= sum.air;
        for (const k of ['flies', 'drops', 'rings', 'held'] as const) sum[k] /= frames;
        return sum;
      });
      const what = `${id} ${kmh} km/h ${JSON.stringify([knows, asks])}`;
      // By chance they differ by some hundredths, and more in what a few heavy ones decide
      for (const k of ['drops', 'air', 'high', 'cover', 'wide', 'held'] as const) expect(Math.abs(knows[k] / asks[k] - 1), `${k} ${what}`).toBeLessThan(k === 'wide' || k === 'held' ? 0.35 : 0.15);
      expect(Math.abs(knows.rings - asks.rings), `rings ${what}`).toBeLessThan(0.15 * asks.rings + 0.5);
      // Most of what an open wheel throws is not under a wing, and flies on
      expect(knows.flies / asks.flies, what).toBeLessThan(id === 'rb19' ? 0.7 : 0.55);
    }
  });

  it('forgets what it knew once the car has got another shape, and at no other time', () => {
    const hurts: Record<string, (car: Vehicle) => void> = {
      'a bent body': (car) => {
        for (const n of car.bodywork.shellNodes) if (n.rest.z > 1) n.offset.z -= 0.25;
        car.bodywork.version++;
      },
      'a lost wheel': (car) => { car.damage.wheels[1].lost = true; },
      'a wheel pushed back': (car) => { car.damage.wheels[0].offset.z = -0.12; },
    };
    for (const [what, hurt] of Object.entries(hurts)) {
      const run = drive('quattro', 60), { car, shape, shower } = run, { known } = shower as unknown as { known: Known };
      const { recall, again } = known;
      let knew = 0;
      known.recall = (out) => { const is = recall.call(known, out); if (is) knew++; return is; };
      known.again = (at, v, after) => { const size = again.call(known, at, v, after); if (size) knew++; return size; };
      for (let f = 0; f < 60; f++) run.step({ throttle: 0.2 });
      const before = shape.shaped, usual = knew / 60;
      expect(usual, what).toBeGreaterThan(20);
      hurt(car);
      knew = 0;
      // Only what has been thrown since then is known, so hardly any of it
      run.step({ throttle: 0.2 });
      expect(shape.shaped, what).toBeGreaterThan(before);
      expect(knew, what).toBeLessThan(usual * 0.5);
      const after = shape.shaped;
      for (let f = 0; f < 60; f++) run.step({ throttle: 0.2 });
      expect(shape.shaped, what).toBe(after);
    }
  });

  it('is a sheet that never comes off its tyre, however few columns it has', () => {
    for (const [max, dt] of [[2200, 1 / 60], [2200, 1 / 144], [256, 1 / 30], [256, 1 / 60]]) {
      const run = drive('a110', 65, { depth: 0.03, max }), { sheets } = run.shower;
      let gap = 0, joined = 0;
      for (let f = 0; f < 0.6 / dt; f++) {
        run.step({}, dt);
        if (f < 4) continue;
        let newest = -1;
        for (let k = 0; k < sheets.columns; k++) newest = Math.max(newest, sheets.read(k)[3]);
        gap = Math.max(gap, sheets.now - newest);
      }
      for (let k = 0; k < sheets.columns; k++) joined += +(sheets.read(k)[11] > 0 && sheets.read(k + 1)[16] === sheets.read(k)[16] + 1);
      expect(gap, `${max} at ${dt} s`).toBeLessThan(1e-4);
      expect(joined, `${max} at ${dt} s`).toBeGreaterThan(max > 1000 ? 10 : 5);
    }
  });

  it('does not hang together across a tyre when the car turns through broadside', () => {
    const run = drive('a110', 60, { depth: 0.02, yaw: Math.PI / 2 - 0.05 }), { sheets } = run.shower;
    let pairs = 0;
    for (let f = 0; f < 50; f++) {
      run.step({});
      const v = run.car.speed, a = Math.PI / 2 - 0.05 + 0.003 * f;
      run.car.velocity.set(Math.sin(a) * v, run.car.velocity.y, Math.cos(a) * v);
      run.car.orientation.set(0, 0, 0, 1);
      run.car.angularVelocity.set(0, 0, 0);
    }
    for (let i = 0; i < sheets.wings * (sheets.columns + 1); i++) {
      const p = sheets.read(i), q = sheets.read(i + 1);
      if (p[11] <= 0 || q[16] !== p[16] + 1) continue;
      pairs++;
      expect((p[4] * q[4] + p[6] * q[6]) / Math.hypot(p[4], p[6]) / Math.hypot(q[4], q[6])).toBeGreaterThan(0.9);
    }
    expect(pairs).toBeGreaterThan(40);
  });

  it('is only mist on a device that cannot keep up, with neither drops nor sheets', () => {
    const run = drive('a110', 110, { depth: 0.02 });
    run.shower.fine = false;
    for (let f = 0; f < 30; f++) run.step({ throttle: 0.4 });
    expect(look(run, () => undefined)).toBe(0);
    expect(run.shower.sheets.mesh.visible).toBe(false);
    expect(hanging(run)).toBeGreaterThan(10);
  });

  it.each(IDS)('%s: goes up all round a car that falls into the water, and not through it', (id) => {
    const run = drive(id, 25, { wet: 0 }), near = new Contact();
    run.step({});
    run.shower.plunge(run.car.position.y - 0.3, 9);
    let seen = 0, inside = 0, left = 0, ahead = 0;
    for (let f = 0; f < 40; f++) {
      run.step({});
      seen += look(run, (p) => {
        if (run.shape.near(p, near) < -0.03) inside++;
        left += +(p.x > run.car.position.x); ahead += +(p.z > run.car.position.z);
      });
    }
    expect(seen).toBeGreaterThan(5000);
    expect(inside / seen).toBeLessThan(0.004);
    expect(left / seen).toBeGreaterThan(0.35);
    expect(left / seen).toBeLessThan(0.65);
    // It drives on after those
    expect(ahead / seen).toBeGreaterThan(0.1);
  });

  /** What a car at an even pace throws out of water: how high 97 in 100 parts of it stay and how far beyond its flank 95 in 100 come, m */
  function wall(id: CarId, kmh: number, depth: number, { yaw = 0, max = 2200 } = {}) {
    const run = drive(id, kmh, { depth, yaw, max }), { car, shower: { sheets } } = run, v = kmh / 3.6, turned = car.orientation.clone(), { y } = car.position;
    const highs: number[] = [], outs: number[] = [], from = new Vector3(), foot = new Vector3(), rim = new Vector3(), go = new Vector3(), p = new Vector3();
    const [sx, sz] = [Math.cos(yaw), -Math.sin(yaw)];
    let ahead = 0;
    for (let f = 0; f < 100; f++) {
      car.velocity.set(Math.sin(yaw) * v, 0, Math.cos(yaw) * v);
      car.angularVelocity.set(0, 0, 0);
      car.orientation.copy(turned);
      car.position.y = y;
      run.step({});
      if (f < 80 || f % 5) continue;
      for (let i = 0; i < sheets.wings * (sheets.columns + 1); i++) {
        const d = sheets.read(i), age = sheets.now - d[3];
        if (d[11] <= 0 || age < 0 || age > d[11] || d[18] <= 0) continue;
        for (let k = 0; k <= 8; k++) {
          fanned(foot.fromArray(d, 4), rim.fromArray(d, 8), k / 8, go);
          flownTo(from.fromArray(d), go, d[7], age, p);
          if (p.y < 0) continue;
          highs.push(p.y);
          p.sub(car.position);
          outs.push(Math.abs(p.x * sx + p.z * sz) - 0.9 * Math.cos(yaw) - 2 * Math.sin(Math.abs(yaw)));
          ahead = Math.max(ahead, p.x * -sz + p.z * sx);
        }
      }
    }
    const most = (a: number[], share: number) => (a.length ? a.sort((x, y) => x - y)[Math.floor(a.length * share)] : 0);
    return { high: most(highs, 0.97), out: most(outs, 0.95), ahead };
  }

  it('stands beside a road car as a wall as high as its roof, and goes over that of a rally car in deep water', () => {
    // 3 to 5 cm at 80 to 100 km/h, and 10 to 20 at 80 to 120, as photographs of both have it next to the height of the car
    const road = wall('a110', 90, 0.04), rally = wall('quattro', 100, 0.15), slow = wall('a110', 20, 0.04);
    expect(road.high).toBeGreaterThan(1.5);
    expect(road.high).toBeLessThan(3.2);
    expect(road.out).toBeGreaterThan(4);
    expect(road.out).toBeLessThan(8);
    expect(rally.high).toBeGreaterThan(3);
    expect(rally.high).toBeLessThan(5);
    expect(rally.out).toBeGreaterThan(5);
    // At walking pace only a wave runs out
    expect(slow.high).toBeLessThan(0.6);
  });

  it.each(IDS)('%s: goes on growing with the speed and the depth', (id) => {
    const speeds = [40, 70, 110, 160, 220].map((kmh) => wall(id, kmh, 0.04)), depths = [0.01, 0.03, 0.07, 0.15].map((deep) => wall(id, 100, deep));
    for (const [name, all] of [['speed', speeds], ['depth', depths]] as const) for (let i = 1; i < all.length; i++) {
      expect(all[i].high, `${name} ${i}`).toBeGreaterThan(all[i - 1].high * 1.04);
      expect(all[i].out, `${name} ${i}`).toBeGreaterThan(all[i - 1].out * 1.04);
    }
  });

  it('is ploughed up ahead by a car that comes sideways', () => {
    const straight = wall('quattro', 70, 0.08), sideways = wall('quattro', 70, 0.08, { yaw: 1.3 });
    // Beyond its flank, which leads
    expect(sideways.ahead).toBeGreaterThan(straight.ahead);
    expect(sideways.ahead).toBeGreaterThan(1.2);
    expect(sideways.high).toBeGreaterThan(1.8);
  });

  it('is pushed up at both ends of the foot of a tyre that comes sideways, and only at the outer one of one that rolls', () => {
    const inner = (yaw: number) => {
      const run = drive('quattro', 70, { depth: 0.08, yaw }), { sheets } = run.shower;
      for (let f = 0; f < 6; f++) run.step({});
      let on = 0;
      for (let wing = 4; wing < 8; wing++) for (let k = 0; k < sheets.columns; k++) on += +(sheets.read(wing * (sheets.columns + 1) + k)[18] > 0);
      return on;
    };
    expect(inner(1.3)).toBeGreaterThan(3);
    expect(inner(0)).toBe(0);
  });

  it('thins out where a puddle ends, however short that was, and is cut off nowhere', () => {
    for (const frames of [1, 2, 4, 12, 40]) {
      const run = drive('a110', 100, { depth: 0.05 }), { sheets } = run.shower;
      for (let f = 0; f < frames; f++) run.step({});
      run.puddle.fill(0);
      run.step({});
      const all = Array.from({ length: sheets.columns }, (_, k) => [...sheets.read(k).subarray(16, 19)]).filter(([number]) => number >= 0).sort((p, q) => p[0] - q[0]).map(([, , thick]) => thick);
      for (const thick of all) expect(Number.isFinite(thick)).toBe(true);
      expect(all[all.length - 1], `${frames}`).toBe(0);
      if (frames < 12) continue;
      // The one before it has less than those in the middle, but still something
      expect(all[all.length - 2]).toBeGreaterThan(0);
      expect(all[all.length - 2]).toBeLessThan(0.85 * Math.max(...all));
    }
  });

  it('is thrown up by the body too, once that is lower than the water, and by a river as by a puddle', () => {
    const joined = (id: CarId, depth: number, level = -Infinity) => {
      const run = drive(id, 60, { depth }), { sheets } = run.shower, body = (sheets.wings - 2) * (sheets.columns + 1);
      for (let f = 0; f < 30; f++) {
        run.step({});
        if (level > -Infinity) run.shower.tick(1 / 60, run.puddle, 1, [0, 0, 0, 0], level);
      }
      let much = 0;
      for (let i = body; i < body + 2 * (sheets.columns + 1); i++) if (sheets.read(i)[11] > 0) much = Math.max(much, sheets.read(i)[18]);
      return much;
    };
    expect(joined('quattro', 0.04)).toBe(0);
    expect(joined('rb19', 0.06)).toBeGreaterThan(5);
    expect(joined('quattro', 0.2)).toBeGreaterThan(20);
    expect(joined('quattro', 0.2, 0.2)).toBeGreaterThan(20);
  });

  it('comes down on the windscreen where the bow dips in, and not where it clears the water', () => {
    // A few heavy handfuls do it, so one drive alone would ride on luck
    const glass = (depth: number) => {
      let most = 0;
      for (let n = 0; n < 3; n++) {
        const run = drive('quattro', 110, { depth });
        for (let f = 0; f < 50; f++) { run.step({}); most = Math.max(most, run.shower.glass); }
      }
      return most;
    };
    expect(glass(0.22)).toBeGreaterThan(0.3);
    expect(glass(0.03)).toBeLessThan(0.05);
  });

  it('flies on when the car brakes: no part of a wall is taken away for a new one while it is still seen, and none is drawn out long', () => {
    const run = drive('quattro', 100, { depth: 0.15 }), sheets = run.shower.sheets as unknown as { add(...a: unknown[]): void; place(wing: number): number; read(column: number): Float32Array; now: number; step: Float64Array };
    const add = sheets.add.bind(sheets);
    let left = 0, long = 0, made = 0;
    sheets.add = (...a) => {
      if (!a[10]) {
        const old = sheets.read(sheets.place(a[0] as number));
        if (old[16] >= 0) left = Math.max(left, 1 - (sheets.now - old[3]) / old[11]);
        long = Math.max(long, sheets.step[a[0] as number]);
        made++;
      }
      add(...a);
    };
    for (let f = 0; f < 210; f++) {
      const v = (f < 100 ? 100 : Math.max(20, 100 - (f - 100) * 0.9)) / 3.6;
      run.car.velocity.set(0, run.car.velocity.y, v);
      run.car.wheels.forEach((w, i) => { run.car.wheelSpeeds[i] = v / w.tire.radius; });
      run.step({});
    }
    expect(made).toBeGreaterThan(300);
    expect(left).toBeLessThan(0.1);
    expect(long).toBeLessThan(1.6);
  });

  it('is thrown by wheels that skip over the bottom of a puddle too, not only while they press on it', () => {
    const run = drive('quattro', 110, { wet: 0 }), { sheets } = run.shower;
    run.step({});
    run.car.position.y += 0.4;
    for (let f = 0; f < 6; f++) run.step({});
    expect(run.car.wheels.some((w) => w.onGround)).toBe(false);
    expect(sheets.mesh.visible).toBe(false);
    run.puddle.fill(0.1);
    for (let f = 0; f < 4; f++) run.step({});
    expect(run.car.wheels.some((w) => w.onGround)).toBe(false);
    expect(sheets.mesh.visible).toBe(true);
    expect(run.shower.thrown).toBeGreaterThan(50);
  });

  it('bursts where a wheel meets still water, and then is even', () => {
    const run = drive('a110', 80, { depth: 0 }), { sheets } = run.shower, fast: number[] = [];
    for (let f = 0; f < 50; f++) {
      if (f === 10) run.puddle.fill(0.04);
      run.step({});
      for (let i = 0, last = -1; i < sheets.columns; i++) if (sheets.read(i)[3] > last) { last = sheets.read(i)[3]; fast[f] = Math.hypot(...sheets.read(i).subarray(4, 7)) / run.car.speed; }
    }
    expect(Math.max(...fast.slice(10, 20))).toBeGreaterThan(1.1 * fast[45]);
    expect(fast[49] / fast[45]).toBeCloseTo(1, 1);
  });

  it('goes up behind a racing car, and stays low behind one with wheel arches', () => {
    const height = (id: CarId) => {
      const run = drive(id, 200), { trail } = run.smoke.cloud;
      let sum = 0, all = 0;
      for (let f = 0; f < 60; f++) {
        run.step({ throttle: 0.7 });
        if (f < 40) continue;
        for (let i = 0; i < trail.used; i++) {
          const { y, z, cover } = trail.at(i);
          if (run.car.position.z - z > 22) continue;
          sum += y * cover; all += cover;
        }
      }
      return { high: sum / all, much: all };
    };
    const racer = height('rb19'), closed = height('a110');
    expect(racer.high).toBeGreaterThan(1.35 * closed.high);
    expect(racer.high).toBeLessThan(4);
    expect(closed.high).toBeLessThan(1.3);
    expect(racer.much).toBeGreaterThan(closed.much);
  });

  it('is kept low behind the front wheels of a racing car, and goes outwards there', () => {
    for (const kmh of [60, 120]) {
      const run = drive('rb19', kmh), { car } = run, { front } = car.spec;
      let seen = 0, high = 0, out = 0;
      for (let f = 0; f < 70; f++) {
        run.step({ throttle: 0.3 });
        if (f < 30) continue;
        look(run, (p) => {
          const ahead = p.z - car.position.z;
          if (ahead > front.z || ahead < 0) return;
          seen++;
          if (p.y > 1) high++;
          out += Math.abs(p.x - car.position.x);
        });
      }
      expect(seen, `${kmh} km/h`).toBeGreaterThan(100);
      expect(high / seen, `${kmh} km/h`).toBeLessThan(0.02);
      expect(out / seen, `${kmh} km/h`).toBeGreaterThan(front.halfTrack);
    }
  });

  it('is drawn out by the speed at which it passes the eye, and not by a cut from one camera to another', () => {
    const { shower: { spray } } = drive('rb19', 60), { uEyeGoes, uTall } = spray.mesh.material.uniforms, eye = new Vector3(5, 2, 0);
    spray.watch(eye, 700, 1 / 60);
    expect(uEyeGoes.value.length()).toBe(0);
    expect(uTall.value).toBe(700);
    for (let i = 0; i < 3; i++) { eye.z += 0.5; spray.watch(eye, 700, 1 / 60); }
    expect(uEyeGoes.value.z).toBeCloseTo(30, 3);
    eye.x += 40;
    spray.watch(eye, 700, 1 / 60);
    spray.watch(eye, 700, 0);
    expect(uEyeGoes.value.z).toBeCloseTo(30, 3);
    expect(uEyeGoes.value.x).toBeCloseTo(0, 3);
  });

  it('hangs in the air the more the faster, not at all on a dry road, and is never more than lay there', () => {
    const run = (kmh: number, wet: number) => {
      const it = drive('a110', kmh, { wet });
      let way = 0, at = it.car.position.z;
      for (let f = 0; f < 30; f++) { it.step({ throttle: 0.2 }); way += it.car.position.z - at; at = it.car.position.z; }
      const mist = hanging(it);
      return { kg: it.shower.thrown, way, mist };
    };
    expect(run(100, 0).kg).toBe(0);
    const slow = run(40, 1), fast = run(120, 1);
    // The tyres push as much aside for every metre, but tear it finer
    expect(fast.kg / fast.way).toBeGreaterThan(slow.kg / slow.way);
    expect(fast.mist).toBeGreaterThan(6 * slow.mist);
    // Four tyres 20 to 25 cm wide, 1.2 mm of water
    expect(fast.kg / fast.way).toBeLessThan(4 * 0.25 * 1.2);
  });

  it('stops soon after the wheels leave the road, and the arches drip dry', () => {
    const run = drive('a110', 100);
    for (let f = 0; f < 30; f++) run.step({ throttle: 0.3 });
    run.car.position.y += 60;
    const before = run.shower.thrown;
    for (let f = 0; f < 36; f++) run.step({});
    const flung = run.shower.thrown - before;
    expect(flung).toBeGreaterThan(0);
    for (let f = 0; f < 60; f++) run.step({});
    expect(run.shower.thrown - before - flung).toBeLessThan(0.05 * flung);
    // Half of what hangs there every third of a second, and no drop lasts longer than a second and a half
    for (let f = 0; f < 90; f++) run.step({});
    let left = 0;
    look(run, () => left++);
    // About 34 as a rule, by chance up to 50
    expect(left).toBeLessThan(60);
  });

  it('keeps to the places there are on a handheld', () => {
    const run = drive('rb19', 250, { max: 256, depth: 0.01 });
    let most = 0;
    for (let f = 0; f < 60; f++) { run.step({}); let n = 0; look(run, () => n++); most = Math.max(most, n); }
    expect(most).toBeGreaterThan(60);
    expect(most).toBeLessThanOrEqual(256);
    run.shower.clear();
    expect(look(run, () => undefined)).toBe(0);
  });
});

describe('mist behind another car', () => {
  /** Follow it at the same speed. @returns the mist and how wet the windscreen got */
  function follow(gap: number, wet: number, others = 1) {
    const run = drive('a110', 180, { wet: 0 }), eye = new Vector3();
    const peers = Array.from({ length: others }, (_, i) => {
      const it = new Vehicle(CAR_SPECS.rb19, FLAT);
      it.position.set(i * 2.5, it.spec.cgHeight, 0);
      return it;
    });
    let drench = 0, own = 0;
    for (let f = 0; f < 120; f++) {
      run.car.velocity.set(0, 0, 50);
      run.smoke.wet = wet;
      for (const it of peers) {
        it.velocity.set(0, 0, 50);
        it.position.z = run.car.position.z + gap;
        run.smoke.behind(it, 1 / 60, eye.copy(run.car.position));
      }
      run.car.position.z += 50 / 60;
      run.shape.follow(run.car, 1 / 60);
      run.smoke.update(run.car, eye, 1 / 60);
      if (f > 60) drench = Math.max(drench, run.smoke.drench);
      own = Math.max(own, run.smoke.cloud.trail.used);
    }
    return { ...run, drench, most: own };
  }

  it('is there on a wet road only, over the road, and lands on the windscreen of whoever follows closely', () => {
    expect(follow(12, 0).drench).toBe(0);
    const close = follow(12, 1), far = follow(140, 1);
    expect(close.most).toBeGreaterThan(10);
    expect(close.drench).toBeGreaterThan(0.3);
    expect(far.drench).toBeLessThan(close.drench);
    const { trail } = close.smoke.cloud;
    for (let i = 0; i < trail.used; i++) expect(trail.at(i).y).toBeGreaterThan(0);
  });

  it('glows with the rain light of the nearest car, and of none in the dry', () => {
    const { smoke } = drive('a110', 180, { wet: 0 }), eye = new Vector3(), { tail } = smoke.cloud;
    const at = (z: number) => {
      const it = new Vehicle(CAR_SPECS.rb19, FLAT);
      it.position.set(0, it.spec.cgHeight, z);
      it.velocity.set(0, 0, 50);
      smoke.behind(it, 1 / 60, eye);
    };
    smoke.wet = 1;
    for (const z of [60, 20, 90]) at(z);
    expect(tail.value.w).toBeGreaterThan(0);
    // Behind its rear axle
    expect(tail.value.z).toBeGreaterThan(20 - 3);
    expect(tail.value.z).toBeLessThan(20 - 2);
    smoke.update(new Vehicle(CAR_SPECS.a110, FLAT), eye, 1 / 60);
    smoke.wet = 0;
    at(20);
    expect(tail.value.w).toBe(0);
  });

  it('leaves room for more than a single car', () => {
    const { smoke: { cloud: { trail } }, most } = follow(20, 1, 10);
    expect(most).toBeLessThan(0.7 * trail.max);
  });
});
