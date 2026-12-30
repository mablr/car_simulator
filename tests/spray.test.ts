import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { type Controls, Vehicle } from '../src/physics/vehicle';
import { CarShape, Contact } from '../src/render/carShape';
import { flownAt, flownTo, landing, LANDED } from '../src/render/flight';
import { fanned, FEELERS } from '../src/render/sheets';
import { Shower } from '../src/render/shower';
import { Smoke } from '../src/render/smoke';
import { BOW, eased, evenly, FILM, largest, shareOut, SIDE, slowing, terminal, threads, TREAD } from '../src/render/tyreWater';

const IDS: readonly CarId[] = ['a110', 'quattro', 'rb19'];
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
        const puffs = run.smoke.mesh.geometry.attributes.puffAt;
        for (let i = 0; i < run.smoke.count; i++) {
          at.fromBufferAttribute(puffs as never, i);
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
    expect(run.smoke.count).toBeGreaterThan(10);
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

  it('is pressed out of a puddle low and wide, as far as a throw goes', () => {
    const run = drive('a110', 65, { depth: 0.03 });
    const highs: number[] = [];
    let far = 0, n = 0, wide = 0;
    for (let f = 0; f < 60; f++) {
      run.step({});
      look(run, (p, d) => {
        // Large drops only: what the tyres press out beside them
        if (d[17] < 1) return;
        highs.push(p.y);
        const beside = Math.abs(p.x - run.car.position.x);
        far = Math.max(far, beside);
        if (p.y < 0.15) { n++; wide += beside; }
      });
    }
    // All but the odd one that gets out between tyre and arch
    const high = highs.sort((a, b) => a - b)[Math.floor(highs.length * 0.995)];
    // At most 7.7 m/s upwards (a gust in the water, and luck) are 3 m without air; 8.5 m/s outwards for a second no more than 9
    expect(high).toBeGreaterThan(0.6);
    expect(high).toBeLessThan(3);
    expect(far).toBeGreaterThan(2.2);
    expect(far).toBeLessThan(9);
    expect(wide / n).toBeGreaterThan(0.8);
  });

  it('goes up behind a racing car, and stays low behind one with wheel arches', () => {
    const height = (id: CarId) => {
      const run = drive(id, 200);
      const at = new Vector3();
      let sum = 0, all = 0;
      for (let f = 0; f < 60; f++) {
        run.step({ throttle: 0.7 });
        if (f < 40) continue;
        const { puffAt, puffLook } = run.smoke.mesh.geometry.attributes;
        for (let i = 0; i < run.smoke.count; i++) {
          at.fromBufferAttribute(puffAt as never, i);
          const much = puffLook.getZ(i);
          sum += at.y * much; all += much;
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

  it('hangs in the air the more the faster, not at all on a dry road, and is never more than lay there', () => {
    const run = (kmh: number, wet: number) => {
      const it = drive('a110', kmh, { wet });
      let way = 0, at = it.car.position.z;
      for (let f = 0; f < 30; f++) { it.step({ throttle: 0.2 }); way += it.car.position.z - at; at = it.car.position.z; }
      let mist = 0;
      const { puffLook, puffAt } = it.smoke.mesh.geometry.attributes;
      for (let i = 0; i < it.smoke.count; i++) mist += puffLook.getZ(i) * puffAt.getW(i) ** 2;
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
    expect(left).toBeLessThan(50);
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
      own = Math.max(own, run.smoke.count);
    }
    return { ...run, drench, most: own };
  }

  it('is there on a wet road only, over the road, and lands on the windscreen of whoever follows closely', () => {
    expect(follow(12, 0).drench).toBe(0);
    const close = follow(12, 1), far = follow(140, 1);
    expect(close.most).toBeGreaterThan(30);
    expect(close.drench).toBeGreaterThan(0.3);
    expect(far.drench).toBeLessThan(close.drench);
    const at = close.smoke.mesh.geometry.attributes.puffAt;
    for (let i = 0; i < close.smoke.count; i++) expect(at.getY(i)).toBeGreaterThan(0);
  });

  it('leaves room for more than a single car', () => {
    expect(follow(20, 1, 10).most).toBeLessThan(400);
  });
});
