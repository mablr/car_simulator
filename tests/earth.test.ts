import { type BufferAttribute, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { createGroundSample, type Ground } from '../src/physics/ground';
import { Obstacle } from '../src/physics/obstacles';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import { stream } from '../src/random';
import { CarShape, Contact } from '../src/render/carShape';
import { Churn, leaves, nearest } from '../src/render/churn';
import { Curtain, Ribbon } from '../src/render/curtain';
import { airOf, blocked, Earth, kindOf, Thrown, through } from '../src/render/earth';
import { flownTo, LANDED, landingOver } from '../src/render/flight';
import { BLADE, CLOD, cornersOf, LUMP, SIDES, SOD, STONE, stretch } from '../src/render/looseShapes';
import { CLIMATE } from '../src/render/climate';
import { makeupOf } from '../src/render/soil';
import { slurryTexture } from '../src/render/slurry';
import { Smoke } from '../src/render/smoke';
import { uniform } from './runs';

const IDS: readonly CarId[] = ['a110', 'quattro', 'rb19'];
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

/** Ground that rolls up and down, as a function of its height */
const hilly = (kind: 'dirt' | 'grass', soil: 'track' | 'turf' | 'sand', heightAt: (x: number, z: number) => number): Ground & { heightAt: typeof heightAt } => ({
  heightAt,
  sample(x, z, out = createGroundSample()) {
    const e = 0.05;
    uniform(kind, 0.72, 2, { rough: 4, soil }).sample(x, z, out);
    out.height = heightAt(x, z);
    out.normal.set(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e)).normalize();
    return out;
  },
});
const waves = (x: number, z: number) => 0.12 * Math.sin(x * 0.7) + 0.2 * Math.sin(z * 0.31) + 0.03 * Math.sin(x * 2.1 + z * 1.3);
const GROUNDS = {
  track: hilly('dirt', 'track', waves),
  sand: hilly('dirt', 'sand', waves),
  turf: hilly('grass', 'turf', waves),
};

beforeEach(() => {
  const luck = stream('earth');
  vi.spyOn(Math, 'random').mockImplementation(luck);
});
afterEach(() => { vi.restoreAllMocks(); });

function rolling(id: CarId, ground: Ground, speed: number) {
  const car = new Vehicle(CAR_SPECS[id], ground);
  car.reset(0, 0, 0);
  car.velocity.set(0, 0, speed);
  car.wheels.forEach((w, i) => { car.wheelSpeeds[i] = speed / w.tire.radius; });
  return car;
}

/** What one may do with a car, and how it begins */
const STATES: Record<string, { speed: number; how: (t: number) => Partial<Controls>; begin?: (car: Vehicle) => void }> = {
  straight: { speed: 28, how: () => ({ throttle: 0.6 }) },
  'full throttle from a stand': { speed: 0, how: () => ({ throttle: 1 }) },
  drift: { speed: 19, how: (t) => ({ throttle: 1, steer: t < 0.5 ? 0.6 : -0.35 }), begin: (car) => { car.angularVelocity.y = 0.9; } },
  spin: { speed: 22, how: () => ({ handbrake: 1, steer: 1 }), begin: (car) => { car.angularVelocity.y = 2.6; } },
  braking: { speed: 30, how: () => ({ brake: 1 }), begin: (car) => { car.absEnabled = false; } },
  jump: { speed: 24, how: () => ({ throttle: 0.8 }), begin: (car) => { car.position.y += 1; car.velocity.y = 2; } },
  reversing: { speed: -7, how: () => ({ brake: 0.9, steer: 0.5 }) },
  sideways: { speed: 0, how: () => ({ steer: 0.2 }), begin: (car) => { car.velocity.set(14, 0, 3); } },
};

function drive(id: CarId, ground: Ground & { heightAt(x: number, z: number): number }, name: string, seconds = 1.8) {
  const { speed, how, begin } = STATES[name];
  const car = rolling(id, ground, speed);
  car.tcEnabled = false;
  begin?.(car);
  const churn = new Churn(4096, ground, ground.heightAt, false);
  const shape = new CarShape(car);
  churn.meet(shape);
  return { car, churn, shape, run(each: (now: number) => void) {
    const dt = 1 / 60;
    for (let t = 0; t < seconds; t += dt) {
      for (let k = 0; k < 16; k++) car.step({ ...idle, ...how(t) }, dt / 16);
      shape.follow(car, dt);
      churn.update(car, dt);
      churn.throw(car, dt);
      churn.flush();
      each(t);
    }
  } };
}
const _p = new Vector3();
const seen = () => ({ at: new Vector3(), turn: new Quaternion(), size: 0, shape: 0, id: 0, flies: false, lies: false });


describe('what the tyres throw', () => {
  for (const id of IDS) it(`${id}: is never drawn in the car or under the ground, whatever the driver does`, () => {
    let all = 0, touched = 0, sheets = 0, sheetsIn = 0;
    for (const name of Object.keys(STATES)) for (const [kind, ground] of Object.entries(GROUNDS)) {
      const { churn, shape, run } = drive(id, ground, name);
      const one = seen(), c = new Contact(), p = new Vector3();
      let many = 0, inside = 0, under = 0, deepest = 0;
      churn.earth.struck = () => { touched++; };
      run(() => {
        for (let i = 0; i < churn.earth.max; i++) {
          if (!churn.earth.look(i, one)) continue;
          expect(Number.isFinite(one.at.x + one.at.y + one.at.z + one.turn.w)).toBe(true);
          if (one.at.y - ground.heightAt(one.at.x, one.at.z) < -0.02) under++;
          // What a wheel has just come to stand on lies under it
          if (one.lies) continue;
          many++;
          const gap = shape.near(one.at, c);
          deepest = Math.min(deepest, gap);
          if (gap < -0.005) inside++;
        }
        for (let i = 0; i < churn.curtain.max; i++) for (const k of [0, 1, 2]) if (churn.curtain.look(i, p, k)) { sheets++; if (shape.near(p, c) < -0.03) sheetsIn++; }
      });
      expect(inside, `${name} on ${kind}: ${many}, at worst ${deepest}`).toBe(0);
      expect(under, `${name} on ${kind}`).toBe(0);
      all += many;
    }
    expect(all).toBeGreaterThan(200000);
    // and many of them would have been in it
    expect(touched).toBeGreaterThan(5000);
    expect(sheets).toBeGreaterThan(8000);
    expect(sheetsIn / sheets).toBeLessThan(0.0005);
  }, 200000);

  it('leaves a rolling tyre a little way up behind it, with the speed of the tread there', () => {
    const level = hilly('dirt', 'track', () => 0), car = rolling('quattro', level, 25), shape = new CarShape(car), it1 = new Thrown();
    const angles: number[] = [], shares: number[] = [];
    for (let n = 0; n < 4000; n++) {
      leaves(car, shape, 2, 1, 0, 0.004, 0, it1);
      const r = car.wheels[2].tire.radius, hub = car.hubPosition(car.wheels[2], new Vector3());
      // Seen from the car, which stands on uneven ground
      shape.aboard(it1.at, it1.at);
      const round = Math.atan2(hub.z - it1.at.z, hub.y - it1.at.y);
      angles.push((round * 180) / Math.PI);
      // As seen from the road, a point of the rim goes at 2 v sin(half of how far round it is)
      shares.push(Math.hypot(it1.v.y, it1.v.z) / (2 * 25 * Math.sin(round / 2)));
      expect(it1.at.distanceTo(hub)).toBeGreaterThan(r - 0.03);
      expect(it1.v.y).toBeGreaterThan(-0.5);
    }
    angles.sort((a, b) => a - b); shares.sort((a, b) => a - b);
    expect(angles[2000]).toBeGreaterThan(14);
    expect(angles[2000]).toBeLessThan(35);
    expect(angles.filter((a) => a > 10 && a < 50).length / 4000).toBeGreaterThan(0.85);
    expect(shares[2000]).toBeGreaterThan(0.75);
    expect(shares[3900]).toBeLessThan(1.15);
  });

  it('is ploughed out ahead by a locked wheel, and flies far behind a spinning one', () => {
    const go = (speed: number, spin: number) => {
      const car = rolling('quattro', GROUNDS.track, speed);
      car.wheelSpeeds.fill(spin);
      const shape = new CarShape(car), one = new Thrown(), all = { z: 0, up: 0, fastest: 0 };
      for (let n = 0; n < 3000; n++) {
        leaves(car, shape, 2, 0, 0, 0.004, 0, one);
        all.z += one.v.z / 3000;
        all.up += Math.atan2(one.v.y, Math.abs(one.v.z)) / 3000;
        all.fastest = Math.max(all.fastest, one.v.length());
      }
      return all;
    };
    const locked = go(20, 0), spinning = go(0, 60);
    expect(locked.z).toBeGreaterThan(8);
    // Never faster than what pushes it, but for the little hop
    expect(locked.z).toBeLessThan(20);
    expect((locked.up * 180) / Math.PI).toBeGreaterThan(4);
    expect((locked.up * 180) / Math.PI).toBeLessThan(28);
    expect(spinning.z).toBeLessThan(-7);
    expect((spinning.up * 180) / Math.PI).toBeGreaterThan(12);
    expect((spinning.up * 180) / Math.PI).toBeLessThan(45);
    expect(spinning.fastest).toBeLessThan(45);
  });

  it('is squeezed out to both sides from under the shoulders, low and slower than the car', () => {
    const car = rolling('a110', GROUNDS.sand, 20), shape = new CarShape(car), one = new Thrown(), hub = new Vector3();
    let left = 0;
    for (let n = 0; n < 2000; n++) {
      leaves(car, shape, 2, 0, 1, 0.004, 0, one);
      // Along the axle: the car stands on uneven ground
      shape.aboard(one.at, one.at);
      const out = one.at.x - car.hubPosition(car.wheels[2], hub).x;
      expect(Math.abs(out)).toBeGreaterThan(car.spec.rear.tire.width / 2);
      expect(one.v.x * out).toBeGreaterThan(0);
      expect(Math.abs(one.v.x)).toBeLessThan(20);
      if (out > 0) left++;
    }
    expect(Math.abs(left - 1000)).toBeLessThan(150);
  });
});

describe('loose earth', () => {
  const flat = hilly('dirt', 'track', () => 0);
  const road: typeof flat = { ...uniform('asphalt', 1, 0), heightAt: () => 0 };
  const it0 = () => Object.assign(new Thrown(), { lies: 200 });

  it('flies as far as a stone with drag that grows with the square of its speed', () => {
    for (const size of [0.002, 0.005, 0.012, 0.03]) for (const speed of [6, 15, 30]) for (const up of [0.3, 0.8]) {
      const one = it0(), earth = new Earth(64, flat, flat.heightAt, false);
      one.size = size;
      one.at.set(0, 0.05, 0);
      one.v.set(0, speed * Math.sin(up), speed * Math.cos(up));
      let y = 0.05, z = 0, vy = one.v.y, vz = one.v.z, came = -1, highest = 0, high = 0;
      const k = (3 / 8) * 0.8 * 1.2 / (2650 * size);
      for (let dt = 0.0005; y > 0; ) {
        const v = Math.hypot(vy, vz);
        vy -= (9.81 + k * v * vy) * dt; vz -= k * v * vz * dt;
        y += vy * dt; z += vz * dt;
        high = Math.max(high, y);
      }
      earth.landed = (at) => { if (came < 0) came = at.z; };
      earth.throw(one);
      const s = seen();
      for (let t = 0; t < 6 && came < 0; t += 0.01) { earth.update(0.01); if (earth.look(0, s)) highest = Math.max(highest, s.at.y); }
      expect(Math.abs(came / z - 1), `${size} ${speed} ${up}: ${came} for ${z}`).toBeLessThan(0.2);
      expect(Math.abs(highest / high - 1), `${size} ${speed} ${up}: ${highest} for ${high}`).toBeLessThan(0.2);
    }
  });

  it('hops lower each time, higher on a road than on a track and hardly at all on sand', () => {
    const hops = (ground: typeof flat) => {
      const sum = [0, 0];
      for (let n = 0; n < 40; n++) {
        const earth = new Earth(64, ground, ground.heightAt, false), one = it0(), s = seen();
        one.at.set(0, 1.5, 0); one.size = 0.008; one.v.set(0, 0, 4);
        let hits = 0, top = [0, 0, 0];
        earth.landed = () => { hits++; };
        earth.throw(one);
        for (let t = 0; t < 3; t += 0.005) { earth.update(0.005); if (hits && hits < 3 && earth.look(0, s)) top[hits] = Math.max(top[hits], s.at.y); }
        expect(top[1]).toBeLessThan(0.75);
        sum[0] += top[1] / 40; sum[1] += top[2] / 40;
      }
      return sum;
    };
    const hard = hops(road), track = hops(flat), sand = hops(hilly('dirt', 'sand', () => 0));
    // 1.5 m times the square of 0.45 / 1.2, and what spin and stones make of it
    expect(hard[0]).toBeGreaterThan(0.12);
    expect(hard[0]).toBeLessThan(0.45);
    expect(hard[1]).toBeLessThan(hard[0]);
    expect(track[0]).toBeLessThan(hard[0]);
    expect(sand[0]).toBeLessThan(0.06);
  });

  it('turns as fast as it rolls, slows down and comes to rest on a side, on the ground, however that slopes', () => {
    const slope = hilly('dirt', 'track', (x, z) => 0.25 * x + 0.1 * Math.sin(z * 0.8));
    const p = new Vector3(), scale = new Vector3(), n = new Vector3(), kinds = new Set<number>();
    let rolled = 0, flatly = 0, stones = 0;
    const earth = new Earth(1024, slope, slope.heightAt, false), s = seen(), was = new Map<number, { at: Vector3; turn: Quaternion }>();
    for (let k = 0; k < 900; k++) {
      const one = it0();
      one.kind = k % 5;
      one.size = one.kind === BLADE ? 0.03 : 0.004 + 0.012 * Math.random();
      one.at.set(Math.random() * 4, 1.5 + Math.random(), Math.random() * 20);
      one.v.set(Math.random() * 4 - 2, 2, Math.random() * 9);
      one.spin.set(Math.random() * 40, 0, 20);
      earth.throw(one);
    }
    const dt = 0.004;
    for (let t = 0; t < 8; t += dt) {
      earth.update(dt);
      for (let i = 0; i < 1024 && t < 2.5; i += 7) {
        const phase = earth.look(i, s);
        if (!phase || s.flies || s.lies || kindOf(s.shape) !== STONE) { was.delete(i); continue; }
        const before = was.get(i);
        if (before) {
          const way = before.at.distanceTo(s.at), turned = before.turn.angleTo(s.turn);
          // Tipping over in the end aside, it neither skates nor spins on the spot
          if (way / dt > 1.2 && way < 1.5 * s.size) { rolled++; expect(turned * s.size * 0.85 / way).toBeGreaterThan(0.3); expect(turned * s.size * 0.85 / way).toBeLessThan(2.6); }
        }
        was.set(i, { at: s.at.clone(), turn: s.turn.clone() });
      }
    }
    expect(rolled).toBeGreaterThan(100);
    expect(earth.airborne).toBe(0);
    let lying = 0;
    for (let i = 0; i < earth.max; i++) {
      if (!earth.look(i, s)) continue;
      expect(s.lies).toBe(true);
      lying++;
      const kind = kindOf(s.shape), corners = cornersOf(s.shape);
      kinds.add(kind);
      stretch(s.id, s.shape, scale);
      n.copy(slope.sample(s.at.x, s.at.z).normal);
      const over: number[] = [];
      for (const [cx, cy, cz] of corners) {
        p.set(cx, cy, cz).multiply(scale).applyQuaternion(s.turn).multiplyScalar(s.size).add(s.at);
        over.push(((p.y - slope.heightAt(s.at.x, s.at.z)) * n.y + (p.x - s.at.x) * n.x + (p.z - s.at.z) * n.z) / s.size);
      }
      over.sort((a, b) => a - b);
      // Splats are pressed flat by the shader
      if (kind === LUMP) continue;
      
      expect(over[0], `${s.shape}`).toBeGreaterThan(-0.12);
      expect(over[0], `${s.shape}`).toBeLessThan(0.05);
      // Most of it is to be seen
      expect(over[over.length - 1]).toBeGreaterThan(kind === BLADE ? 0 : 0.5);
      if (kind === STONE) { stones++; if (over[2] - over[0] < 0.12) flatly++; }
    }
    expect(lying).toBeGreaterThan(800);
    expect(kinds.size).toBe(5);
    expect(flatly / stones).toBeGreaterThan(0.95);
  });

  it('goes the same way wherever it is seen, and lies down at once where it is not', () => {
    const camera = new PerspectiveCamera(60, 16 / 9), aims = { none: undefined, there: [0, 1, 20], beside: [20, 1, 0], behind: [0, 1, -20], far: [0, 1, 60], tiny: [0, 1, 20] } as const;
    const ways = Object.entries(aims).map(([how, to]) => {
      vi.mocked(Math.random).mockImplementation(stream('seen'));
      const earth = new Earth(512, flat, flat.heightAt, false), one = it0(), s = seen(), ends: number[] = [];
      const inner = earth as unknown as Record<'send' | 'settle', (...a: unknown[]) => unknown>, calls = { send: 0, settle: 0 };
      for (const k of ['send', 'settle'] as const) { const was = inner[k]; inner[k] = function (...a) { calls[k]++; return was.apply(this, a); }; }
      camera.position.set(0, 1.5, how === 'far' ? -40 : how === 'tiny' ? -13 : -6);
      if (to) { camera.lookAt(to[0], to[1], to[2]); earth.watch(camera); }
      for (let n = 0; n < 60; n++) { one.at.set(0, 1.5, 0); one.size = 0.008; one.v.set(n / 60, 0, 4); one.lies = 30; earth.throw(one); }
      for (let t = 0; t < 8; t += 1 / 60) earth.update(1 / 60);
      for (let i = 0; i < 60; i++) {
        earth.look(i, s);
        expect(s.lies, how).toBe(true);
        expect(s.at.y, how).toBeGreaterThan(0);
        expect(s.at.y, how).toBeLessThan(0.012);
        ends.push(s.at.x, s.at.y, s.at.z);
      }
      return { how, ends, ...calls };
    });
    const [none, there, ...others] = ways;
    expect(there.ends).toEqual(none.ends);
    expect(none.send).toBeGreaterThan(110);
    for (const { how, send, settle } of others) expect([send, settle], how).toEqual([60, 0]);
  });

  it('is not looked for in the car while that is far away, but as soon as it may get there', () => {
    const { car, churn, shape } = drive('quattro', GROUNDS.track, 'straight'), { earth } = churn, one = it0(), s = seen(), c = new Contact();
    const inner = earth as unknown as { place(...a: unknown[]): unknown }, { place } = inner;
    let asked = 0, quiet = 0, { epoch } = shape;
    // They fly on ahead of the car as fast as it goes, until it is hurled at them
    for (let n = 0; n < 200; n++) { one.at.copy(car.position).add(_p.set((n % 20) * 0.07 - 0.7, n * 0.002, 6)); one.size = 0.006; one.v.set(0, 3.3, 28); one.lies = 30; earth.throw(one); }
    inner.place = function (...a) { asked++; return place.apply(this, a); };
    for (let k = 0; k < 60; k++) {
      if (k === 20) {
        // Once in five steps each at most
        expect(quiet).toBeGreaterThan(8);
        expect(asked).toBeLessThan(200 * quiet * 0.2);
        car.velocity.set(0, 0, 90);
      }
      car.position.addScaledVector(car.velocity, 1 / 60);
      car.position.y = GROUNDS.track.heightAt(car.position.x, car.position.z) + car.spec.cgHeight;
      shape.follow(car, 1 / 60);
      const before = asked;
      earth.update(1 / 60);
      // When the car is forecast anew all of them are looked at
      if (shape.epoch !== epoch) asked = before; else quiet++;
      ({ epoch } = shape);
      const now = asked;
      for (let i = 0; i < 200; i++) if (earth.look(i, s) && !s.lies) expect(shape.near(s.at, c)).toBeGreaterThan(-0.005);
      asked = now;
    }
  });

  it('comes down to the ground itself where that is only roughly known', () => {
    const height = (x: number, z: number) => 0.03 * z + 0.02 * Math.sin(x), ground = hilly('dirt', 'track', height);
    for (const wrong of [-0.06, 0.06]) {
      const earth = new Earth(256, ground, height, false, (x, z) => height(x, z) + wrong), one = it0(), s = seen();
      let lands = 0, off = 0;
      earth.landed = (at) => { lands++; if (Math.abs(at.y - height(at.x, at.z)) > 0.03) off++; };
      for (let n = 0; n < 60; n++) { one.at.set(n / 20, 1.5, 0); one.size = 0.008; one.v.set(n / 60, 0, 4); one.lies = 30; earth.throw(one); }
      for (let t = 0; t < 8; t += 1 / 60) earth.update(1 / 60);
      expect(lands).toBeGreaterThan(59);
      expect(off, `${wrong}`).toBe(0);
      for (let i = 0; i < 60; i++) if (earth.look(i, s)) expect(Math.abs(s.at.y - height(s.at.x, s.at.z))).toBeLessThan(0.02);
    }
  });

  it('asks for the ground once where a hundred of them fly over it', () => {
    let asked = 0;
    const road = hilly('dirt', 'track', (x, z) => 0.02 * Math.sin(x * 0.1) + 0.03 * z), counted = { ...road, heightAt: (x: number, z: number) => { asked++; return road.heightAt(x, z); } };
    const { churn, run } = drive('quattro', counted, 'straight', 2), { earth } = churn, inner = earth as unknown as { nearly(x: number, z: number): number };
    const { nearly } = inner;
    let flies = 0, steps = 0, looks = 0;
    inner.nearly = (x, z) => { const was = asked, y = nearly(x, z); flies++; looks += asked - was; expect(Math.abs(y - road.heightAt(x, z))).toBeLessThan(0.003); return y; };
    run(() => { steps++; });
    expect(flies / steps).toBeGreaterThan(40);
    expect(looks / flies).toBeLessThan(0.25);
  });

  it('is not in the car either once that has been stopped dead', () => {
    for (const id of IDS) {
      const { car, churn, shape, run } = drive(id, GROUNDS.track, 'straight', 2), one = seen(), c = new Contact();
      let many = 0, inside = 0, deepest = 0;
      run((t) => {
        if (t > 1.2 && t < 1.4) { car.velocity.set(0, 0, 0); car.wheelSpeeds.fill(0); }
        if (t < 1.2) return;
        for (let i = 0; i < churn.earth.max; i++) {
          if (!churn.earth.look(i, one) || one.lies) continue;
          many++;
          const gap = shape.near(one.at, c);
          deepest = Math.min(deepest, gap);
          if (gap < -0.005) inside++;
        }
      });
      expect(inside, `${id}: ${many}, at worst ${deepest}`).toBe(0);
      expect(many, id).toBeGreaterThan(5000);
    }
  }, 60000);

  it('bounces off a wall instead of flying through it', () => {
    const wall = new Obstacle({ kind: 'box', half: new Vector3(4, 2, 0.2) }, new Vector3(0, 2, 5)), post = new Obstacle({ kind: 'cylinder', radius: 0.1, half: 1 }, new Vector3(6, 1, 5));
    const n = new Vector3();
    expect(through(wall, new Vector3(0, 1, 0), new Vector3(0, 1, 10), 0, n)).toBeCloseTo(0.48, 6);
    expect(n.z).toBe(-1);
    expect(through(wall, new Vector3(4.5, 1, 0), new Vector3(4.5, 1, 10), 0, n)).toBe(2);
    expect(through(post, new Vector3(6, 1, 0), new Vector3(6, 1, 10), 0, n)).toBeCloseTo(0.49, 6);
    expect(through(post, new Vector3(6, 2.1, 0), new Vector3(6, 2.1, 10), 0, n)).toBe(2);
    // Standing still in it, it is not struck, but what leans on it does not go in
    expect(through(wall, new Vector3(0, 1, 5), new Vector3(0, 1, 5), 0, n)).toBe(2);
    expect(through(wall, new Vector3(0, 1, 4.8001), new Vector3(0, 1, 5), 0, n)).toBe(0);
    const earth = new Earth(512, flat, flat.heightAt, false), s = seen(), one = it0();
    earth.walls.push(wall);
    for (let k = 0; k < 300; k++) {
      one.at.set(Math.random() * 6 - 3, 0.3, 0); one.v.set(Math.random() * 2 - 1, 3, 12 + 10 * Math.random()); one.size = 0.006;
      earth.throw(one);
    }
    for (let t = 0; t < 2; t += 0.01) {
      earth.update(0.01);
      for (let i = 0; i < 300; i++) if (earth.look(i, s) && s.at.y < 4 && Math.abs(s.at.x) < 4) expect(s.at.z).toBeLessThan(4.82);
    }
  });

  it('rolls up to a wall and not on through it, and stays on top of what it lands on', () => {
    const wall = new Obstacle({ kind: 'box', half: new Vector3(20, 1, 0.3) }, new Vector3(0, 1, 2)), earth = new Earth(512, road, road.heightAt, false), s = seen(), one = it0();
    earth.walls.push(wall);
    for (let k = 0; k < 200; k++) {
      one.at.set(k * 0.1 - 10, 0.01, 0); one.v.set(0, 0, 3 + 3 * Math.random()); one.size = 0.006; one.kind = STONE;
      earth.throw(one);
    }
    for (let k = 0; k < 100; k++) { one.at.set(k * 0.1 - 5, 2.6, 2); one.v.set(0, 0, 0); earth.throw(one); }
    let near = 0;
    for (let t = 0; t < 4; t += 0.01) {
      earth.update(0.01);
      for (let i = 0; i < 300; i++) if (earth.look(i, s) && s.at.y < 1.95) expect(Math.abs(s.at.z - 2), `${i} at ${t}: ${s.at.z}`).toBeGreaterThan(0.3);
    }
    for (let i = 0; i < 200; i++) if (earth.look(i, s) && s.at.z > 1) near++;
    expect(near).toBeGreaterThan(50);
  });

  it('is stopped by a wall as a curtain, too', () => {
    const wall = new Obstacle({ kind: 'box', half: new Vector3(20, 2, 0.2) }, new Vector3(0, 2, 3)), curtain = new Curtain(128, flat.heightAt, false), p = new Vector3();
    curtain.walls = [wall];
    for (let k = 0; k < 60; k++) curtain.throw(new Vector3(k * 0.1, 0.4, 0), new Vector3(0, 3, 14), 0.08, 1, 1, 1, 1);
    let came = 0;
    for (let t = 0; t < 1; t += 0.01) {
      curtain.update(0.01);
      for (let i = 0; i < 60; i++) if (curtain.look(i, p)) { came = Math.max(came, p.z); expect(p.z).toBeLessThan(2.81); }
    }
    expect(came).toBeGreaterThan(2.5);
  });

  it('looks out for the nearest things that stand about, however many there are', () => {
    const posts = Array.from({ length: 40 }, (_, k) => new Obstacle({ kind: 'cylinder', radius: 0.1, half: 1 }, new Vector3(((k * 17) % 40) + 1, 1, 0), { matter: k === 0 ? 'leaf' : 'wood' }));
    const found: Obstacle[] = [];
    nearest(posts, new Vector3(), found);
    // The one at 1 m is a bush
    expect(found.map((o) => o.position.x)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('keeps its books in order: nothing twice, and nothing piles up while it is out of the picture', () => {
    const { churn, run } = drive('quattro', GROUNDS.turf, 'drift', 1.8), { busy, runs } = churn.earth as unknown as { busy: Int32Array; runs: { buffer: { updateRanges: { start: number; count: number }[]; array: Float32Array } }[] };
    const books = churn.earth as unknown as { moving: number };
    let most = 0;
    run(() => {
      expect(new Set(busy.subarray(0, books.moving)).size).toBe(books.moving);
      most = Math.max(most, books.moving);
      for (const { buffer } of runs) {
        expect(buffer.updateRanges.length).toBeLessThan(2);
        for (const u of buffer.updateRanges) { expect(u.start).toBeGreaterThanOrEqual(0); expect(u.start + u.count).toBeLessThanOrEqual(buffer.array.length); }
      }
    });
    expect(most).toBeGreaterThan(300);
  });

  it('breaks up when it is a clod and lands hard, and only then', () => {
    const count = (kind: number, y: number) => {
      const earth = new Earth(512, flat, flat.heightAt, false), one = it0();
      for (let k = 0; k < 50; k++) { one.kind = kind; one.size = 0.012; one.at.set(k, y, 0); one.v.set(0, 0, 0); earth.throw(one); }
      for (let t = 0; t < 2; t += 0.02) earth.update(0.02);
      return earth.count;
    };
    expect(count(CLOD, 2)).toBeGreaterThan(150);
    expect(count(CLOD, 0.1)).toBe(50);
    expect(count(STONE, 2)).toBe(50);
  });

  it('is flung aside or pressed in where a wheel goes over it', () => {
    const earth = new Earth(512, flat, flat.heightAt, false), one = it0(), s = seen();
    for (let k = 0; k < 200; k++) { one.kind = STONE; one.size = 0.006; one.at.set(k * 0.05, 0.01, 0); one.v.set(0, 0, 0); earth.throw(one); }
    for (let t = 0; t < 1; t += 0.02) earth.update(0.02);
    expect(earth.airborne).toBe(0);
    let met = 0;
    earth.around(5, 0, 6);
    for (let x = 0; x < 10; x += 0.2) earth.tread(x, 0, 1, 0, 0.1, true, (_i, at, across) => { met++; expect(Math.abs(across)).toBeLessThan(0.1); expect(Math.abs(at.z)).toBeLessThan(0.1); return false; });
    expect(met).toBeGreaterThan(150);
    let left = 0;
    for (let i = 0; i < 512; i++) if (earth.look(i, s)) left++;
    expect(left).toBe(200 - met);
  });

  it('sees every side its shapes can lie on', () => {
    for (const sides of SIDES) expect(sides.length).toBeGreaterThanOrEqual(2);
    expect(airOf(STONE, 0.005, 20)).toBeLessThan(airOf(STONE, 0.002, 20));
    expect(airOf(BLADE, 0.03, 20)).toBeGreaterThan(5);
  });
});

describe('what is thrown where', () => {
  it('takes sand for a beach by the sea, and for a trap full of pebbles anywhere else', () => {
    const inland = Object.assign(hilly('dirt', 'sand', () => 0), { terrain: { relief: { palette: ['#c0ab7c', '#245d84'] } } }), shore = CLIMATE.uShore.value;
    expect(makeupOf(inland, 'dirt', 'sand')).toBe('pebbles');
    CLIMATE.uShore.value = 0;
    expect(makeupOf(inland, 'dirt', 'sand')).toBe('sand');
    CLIMATE.uShore.value = shore;
    expect(makeupOf(inland, 'dirt', 'track')).toBe('track');
    expect(makeupOf(inland, 'grass', 'turf')).toBe('turf');
  });

  it('goes out to the sides as a car comes down after a jump', () => {
    const level = hilly('dirt', 'track', () => 0), car = rolling('quattro', level, 0);
    car.position.y += 1.3;
    const churn = new Churn(4096, level, level.heightAt, false), shape = new CarShape(car), out = [0, 0];
    churn.meet(shape);
    const original = churn.earth.throw.bind(churn.earth);
    vi.spyOn(churn.earth, 'throw').mockImplementation((piece, after) => { out[Math.abs(piece.v.x) > Math.abs(piece.v.z) ? 0 : 1]++; return original(piece, after); });
    for (let t = 0; t < 1.2; t += 1 / 60) {
      for (let k = 0; k < 16; k++) car.step(idle, 1 / 960);
      shape.follow(car, 1 / 60); churn.update(car, 1 / 60); churn.throw(car, 1 / 60); churn.flush();
      if (t < 0.35) expect(churn.earth.count).toBe(0);
    }
    expect(out[0]).toBeGreaterThan(40);
    expect(out[0]).toBeGreaterThan(out[1] * 2);
  });

  it('raises dust that goes round the car and not through it', () => {
    const { car, shape, churn, run } = drive('quattro', GROUNDS.track, 'drift', 1.5), smoke = new Smoke(GROUNDS.track.heightAt, 420, false);
    smoke.shape = shape;
    let struck = 0, puffs = 0, inside = 0;
    churn.dust = (at, v, much, colour) => { struck++; smoke.strike(at, v, much, colour); };
    const eye = new Vector3(), c = new Contact(), at = new Vector3();
    run(() => {
      smoke.update(car, eye, 1 / 60);
      const places = (smoke.mesh.geometry.getAttribute('puffAt') as BufferAttribute).array;
      for (let i = 0; i < smoke.count; i++) { puffs++; if (shape.near(at.fromArray(places, i * 4), c) < -0.03) inside++; }
    });
    expect(struck).toBeGreaterThan(10);
    expect(puffs).toBeGreaterThan(2000);
    expect(inside / puffs).toBeLessThan(0.005);
  });

  it('comes off the tread for a while once the car is back on the road', () => {
    // Earth up to z = 0, and road from there on
    const edge = GROUNDS.turf, road = uniform('asphalt', 1, 0);
    const half: Ground & { heightAt(x: number, z: number): number } = { heightAt: () => 0, sample: (x, z, out) => { (z < 0 ? edge : road).sample(x, z, out); out!.height = 0; out!.normal.set(0, 1, 0); return out!; } };
    const car = rolling('quattro', { sample: (x, z, out = createGroundSample()) => half.sample(x, z, out) }, 20);
    car.reset(0, -25, 0);
    car.velocity.set(0, 0, 20);
    car.wheels.forEach((w, i) => { car.wheelSpeeds[i] = 20 / w.tire.radius; });
    const ground = { ...half, sample: (x: number, z: number, out = createGroundSample()) => half.sample(x, z, out) };
    const churn = new Churn(4096, ground, half.heightAt, false), thrown = [0, 0, 0], shape = new CarShape(car);
    churn.meet(shape);
    const original = churn.earth.throw.bind(churn.earth);
    vi.spyOn(churn.earth, 'throw').mockImplementation((piece, after) => { if (car.position.z > 4) thrown[Math.min(2, Math.floor((car.position.z - 4) / 30))]++; return original(piece, after); });
    for (let t = 0; t < 7; t += 1 / 60) {
      for (let k = 0; k < 16; k++) car.step({ ...idle, throttle: 0.2 }, 1 / 960);
      shape.follow(car, 1 / 60); churn.update(car, 1 / 60); churn.throw(car, 1 / 60); churn.flush();
    }
    expect(thrown[0]).toBeGreaterThan(25);
    expect(thrown[1]).toBeLessThan(thrown[0] / 2);
    expect(thrown[2]).toBeLessThan(thrown[0] / 5);
  });

  it('suits the ground: turf and grass from a meadow, mud when it is wet, which sticks to the car', () => {
    const kinds = (ground: (typeof GROUNDS)['track'], wet: number) => {
      const { car, churn, run } = drive('quattro', ground, 'spin', 1), found = new Map<number, number>(), s = seen();
      car.wet = wet;
      let stuck = 0;
      churn.earth.struck = (_, kind) => { if (kind === LUMP) stuck++; };
      run(() => { car.wet = wet; });
      for (let i = 0; i < churn.earth.max; i++) if (churn.earth.look(i, s)) found.set(kindOf(s.shape), (found.get(kindOf(s.shape)) ?? 0) + 1);
      return { found, stuck };
    };
    const dry = kinds(GROUNDS.turf, 0), wet = kinds(GROUNDS.turf, 1), track = kinds(GROUNDS.track, 0), sand = kinds(GROUNDS.sand, 0);
    expect(dry.found.get(SOD)).toBeGreaterThan(5);
    expect(dry.found.get(BLADE)).toBeGreaterThan(50);
    expect(dry.found.has(LUMP)).toBe(false);
    expect(wet.found.get(LUMP)).toBeGreaterThan(50);
    expect(wet.stuck).toBeGreaterThan(20);
    expect(track.found.get(STONE)! / (track.found.get(CLOD) ?? 1)).toBeGreaterThan(1);
    expect(track.found.has(BLADE) || track.found.has(SOD)).toBe(false);
    expect(sand.found.has(STONE)).toBe(false);
  });
});

describe('masses of mud', () => {
  /** Held at one speed for a second: kg/s in pieces and in ribbons, how high they get, how far out and how far behind */
  const held = (ground: (typeof GROUNDS)['track'], wet: number, { v = 0, side = 0, spin = v }: { v?: number; side?: number; spin?: number }) => {
    const car = rolling('quattro', ground, v), churn = new Churn(4096, ground, ground.heightAt, false), shape = new CarShape(car), p = new Vector3(), s = seen();
    churn.meet(shape);
    const outs: number[] = [];
    let kg = 0, high = 0, back = 0, most = 0, before = 0;
    const original = churn.earth.throw.bind(churn.earth);
    vi.spyOn(churn.earth, 'throw').mockImplementation((it, after) => { const i = original(it, after); if (i >= 0 && it.kind !== BLADE) kg += 4.19 * it.size ** 3 * (it.kind === STONE ? 2650 : 1800); return i; });
    for (let k = 0; k < 90; k++) {
      car.wet = wet;
      for (let n = 0; n < 16; n++) {
        car.step(idle, 1 / 960);
        car.velocity.x = side; car.velocity.z = v; car.angularVelocity.set(0, 0, 0);
        car.wheels.forEach((w, i) => { car.wheelSpeeds[i] = spin / w.tire.radius; });
      }
      shape.follow(car, 1 / 60); churn.update(car, 1 / 60); churn.throw(car, 1 / 60); churn.flush();
      if (k === 29) { kg = 0; before = churn.weight; }
      if (k < 30) continue;
      for (let i = 0; i < churn.curtain.max; i++) for (const k of [0, 1, 2]) if (churn.curtain.look(i, p, k)) { high = Math.max(high, p.y - ground.heightAt(p.x, p.z)); outs.push(Math.abs(p.x - car.position.x)); back = Math.max(back, car.position.z - p.z); }
      for (let i = 0; i < churn.earth.max; i++) if (churn.earth.look(i, s) && s.flies) back = Math.max(back, car.position.z - s.at.z);
      most = Math.max(most, churn.earth.airborne);
    }
    // As far as one in twenty of them gets
    outs.sort((a, b) => a - b);
    return { pieces: kg, ribbons: churn.weight - before, high, out: outs[Math.floor(outs.length * 0.95)] ?? 0, back, most };
  };
  const flat = hilly('dirt', 'track', () => 0), meadow = hilly('grass', 'turf', () => 0), trap = hilly('dirt', 'sand', () => 0);

  it('flies off wheels that only roll, the more the faster, and far more where it is wet', () => {
    for (const ground of [flat, meadow]) {
      const dry = held(ground, 0, { v: 17 }), slow = held(ground, 1, { v: 7 }), wet = held(ground, 1, { v: 17 }), fast = held(ground, 1, { v: 30 });
      const all = (h: typeof dry) => h.pieces + h.ribbons;
      expect(all(wet)).toBeGreaterThan(20);
      expect(all(wet)).toBeGreaterThan(4 * all(dry));
      expect(all(wet)).toBeGreaterThan(2 * all(slow));
      expect(all(fast)).toBeGreaterThan(1.25 * all(wet));
      // Up to the sills and over them, and out beside the car
      expect(wet.high).toBeGreaterThan(0.9);
      expect(wet.out).toBeGreaterThan(1.8);
      expect(fast.out).toBeGreaterThan(wet.out);
      expect(fast.most).toBeLessThan(1600);
    }
    // Stones off dry gravel as well
    expect(held(flat, 0, { v: 25 }).pieces).toBeGreaterThan(2);
    expect(held(trap, 0, { v: 17 }).pieces).toBeGreaterThan(1.2);
  });

  it('goes several metres up and ten behind spinning wheels, and out ahead of those that slide', () => {
    const spins = held(flat, 1, { v: 7, spin: 24 }), slides = held(flat, 1, { side: 13 });
    expect(spins.pieces + spins.ribbons).toBeGreaterThan(40);
    expect(spins.high).toBeGreaterThan(2);
    expect(spins.high).toBeLessThan(9);
    expect(spins.back).toBeGreaterThan(10);
    // The car goes sideways: what is still further out than its wheels is ahead of it
    expect(slides.out).toBeGreaterThan(2.5);
    expect(slides.high).toBeGreaterThan(0.6);
  });

  it('hangs on the wheel as ribbons whose stretches follow each other', () => {
    const car = rolling('quattro', flat, 20), churn = new Churn(4096, flat, flat.heightAt, false), shape = new CarShape(car);
    churn.meet(shape);
    const own = new Vector3(), ends = new Map<number, number>(), original = churn.curtain.throw.bind(churn.curtain);
    let joined = 0, all = 0, wide = 0;
    vi.spyOn(churn.curtain, 'throw').mockImplementation((at: Vector3, speed: Vector3, size: number, dense: number, r: number, g: number, b: number, after = 0, ribbon: Ribbon = new Ribbon()): boolean => {
      // What bursts against the car goes on by itself
      if (ribbon.lone) return original(at, speed, size, dense, r, g, b, after, ribbon);
      all++;
      if (ends.has(Math.round(ribbon.from * 1e4))) joined++;
      ends.set(Math.round((ribbon.to % 64) * 1e4), all);
      wide = Math.max(wide, size);
      // It starts on the tread
      shape.aboard(at, own, after);
      expect(Math.min(...car.wheels.map((w) => car.hubPosition(w, new Vector3()).distanceTo(own) - w.tire.radius))).toBeLessThan(0.1);
      return original(at, speed, size, dense, r, g, b, after, ribbon);
    });
    for (let k = 0; k < 60; k++) {
      car.wet = 1;
      for (let n = 0; n < 16; n++) car.step({ ...idle, throttle: 0.3 }, 1 / 960);
      shape.follow(car, 1 / 60); churn.update(car, 1 / 60); churn.throw(car, 1 / 60); churn.flush();
    }
    expect(all).toBeGreaterThan(100);
    expect(joined / all).toBeGreaterThan(0.8);
    expect(wide).toBeLessThan(0.2);
  });

  it('opens into broad fans, the broader the faster, and each edge ends by itself', () => {
    const broad = (v: number) => {
      const car = rolling('quattro', flat, v), churn = new Churn(4096, flat, flat.heightAt, false), shape = new CarShape(car), low = new Vector3(), high = new Vector3(), spans: number[] = [];
      churn.meet(shape);
      let alone = 0;
      for (let k = 0; k < 60; k++) {
        car.wet = 1;
        for (let n = 0; n < 16; n++) car.step(idle, 1 / 960);
        shape.follow(car, 1 / 60); churn.update(car, 1 / 60); churn.throw(car, 1 / 60); churn.flush();
        for (let i = 0; k > 30 && i < churn.curtain.max; i++) {
          const a = churn.curtain.look(i, low, 0), b = churn.curtain.look(i, high, 2);
          if (a && b) spans.push(low.distanceTo(high)); else if (a || b) alone++;
        }
      }
      expect(alone).toBeGreaterThan(200);
      return spans.sort((a, b) => a - b)[Math.floor(spans.length * 0.9)];
    };
    const slow = broad(9), fast = broad(25);
    expect(slow).toBeGreaterThan(0.15);
    expect(fast).toBeGreaterThan(0.9);
    expect(fast).toBeGreaterThan(2 * slow);
  });

  it('never leaves faster than what throws it', () => {
    // Slid sideways at 14 m/s, a wheel does not throw stones 15 m up
    const car = rolling('quattro', flat, 0), shape = new CarShape(car), it1 = new Thrown();
    car.velocity.set(14, 0, 0);
    let most = 0, high = 0;
    for (let n = 0; n < 3000; n++) { leaves(car, shape, 0, 0, 0, 0.006, 0, it1); most = Math.max(most, it1.v.length()); high = Math.max(high, it1.v.y); }
    expect(most).toBeLessThan(14 * 1.75);
    expect(high * high / 19.6).toBeLessThan(9);
  });

  it('comes down on the first crest in its way, and asks for the ground no more often than it must', () => {
    let asked = 0;
    const ground = (x: number, z: number) => { asked++; return waves(x, z) + (Math.abs(z - 6) < 0.6 ? 0.5 : 0); }, at = new Vector3(), v = new Vector3(), p = new Vector3();
    for (const about of [false, true]) {
      asked = 0;
      let crests = 0, astray = 0;
      const many = 1500;
      for (let n = 0; n < many; n++) {
        at.set(Math.random() * 20, 0, Math.random() * 4); at.y = ground(at.x, at.z) + 0.03 + 1.2 * Math.random() ** 2;
        v.set(Math.random() * 6 - 3, Math.random() * 9 - 1, 3 + 17 * Math.random());
        const air = 0.5 + 2 * Math.random(), t = landingOver(at, v, air, 0.01, ground, Infinity, about), { x, z } = LANDED;
        flownTo(at, v, air, t, p);
        expect(Math.hypot(p.x - x, p.z - z)).toBeLessThan(1e-9);
        // Nowhere before has it been in the ground, but for an edge that it cuts between two looks
        const kept = asked;
        for (let k = 1; k < 24; k++) { flownTo(at, v, air, (t * k) / 24, p); expect(p.y - ground(p.x, p.z), `${n}, ${k}`).toBeGreaterThan(-0.51); }
        flownTo(at, v, air, t, p);
        const high = p.y - 0.01 - ground(p.x, p.z);
        // On the ground, or right before a wall of earth. Upright as that is, a few of the tries to hit it end short of it
        if (high > 0.03) { crests++; if (Math.abs(p.z - 6) > 0.75) astray++; }
        asked = kept;
      }
      expect(crests).toBeGreaterThan(20);
      // Ribbons go on into the ground for a while: for them a few centimetres are near enough
      expect(astray / many).toBeLessThan(about ? 0.12 : 0.02);
      expect(asked / many).toBeLessThan(about ? 12 : 16);
    }
  });

  it('leaves out only those walls that it cannot meet', () => {
    const at = new Vector3(), v = new Vector3(), n = new Vector3(), a = new Vector3(), b = new Vector3(), walls: Obstacle[] = [];
    for (let k = 0; k < 8; k++) walls.push(new Obstacle(k % 2 ? { kind: 'box', half: new Vector3(0.7, 0.6, 0.3) } : { kind: 'cylinder', radius: 0.4, half: 0.7 }, new Vector3(Math.random() * 14 - 7, 0.6, Math.random() * 14 - 7)));
    let met = 0;
    for (let k = 0; k < 4000; k++) {
      at.set(Math.random() * 18 - 9, Math.random(), Math.random() * 18 - 9); v.set(Math.random() * 30 - 15, Math.random() * 8 - 4, Math.random() * 30 - 15);
      const air = 0.2 + 3 * Math.random(), end = Math.random();
      let first = end;
      for (let s = 0; s < 5 && first === end; s++) for (const w of walls) {
        const share = through(w, flownTo(at, v, air, (end * s) / 5, a), flownTo(at, v, air, (end * (s + 1)) / 5, b), 0.01, n);
        if (share < 1) first = Math.min(first, (end * (s + share)) / 5);
      }
      if (first < end) met++;
      expect(blocked(walls, at, v, air, 0.01, end)).toBeCloseTo(first, 9);
    }
    expect(met).toBeGreaterThan(150);
  });

  it('draws and sends no more ribbons than there are', () => {
    const hills = GROUNDS.track, car = rolling('quattro', hills, 24), churn = new Churn(4096, hills, hills.heightAt, false), shape = new CarShape(car), { curtain } = churn;
    churn.meet(shape);
    const buffer = (curtain.mesh.geometry.attributes.aFrom as unknown as { data: { updateRanges: { start: number; count: number }[]; clearUpdateRanges(): void; array: Float32Array } }).data;
    let drawn = 0, there = 0, sent = 0, looks = 0, thrown = 0;
    const inner = curtain as unknown as { heightAt: (x: number, z: number) => number }, original = curtain.throw.bind(curtain);
    inner.heightAt = (x, z) => { looks++; return hills.heightAt(x, z); };
    vi.spyOn(curtain, 'throw').mockImplementation((...all: Parameters<typeof original>) => { thrown++; return original(...all); });
    for (let k = 0; k < 150; k++) {
      car.wet = 1;
      for (let n = 0; n < 16; n++) car.step({ ...idle, throttle: 0.3 }, 1 / 960);
      shape.follow(car, 1 / 60); churn.update(car, 1 / 60); churn.throw(car, 1 / 60); churn.flush();
      if (k < 60) { buffer.clearUpdateRanges(); looks = thrown = 0; continue; }
      drawn += curtain.mesh.geometry.instanceCount; there += curtain.count;
      for (const r of buffer.updateRanges) sent += r.count / 40;
      buffer.clearUpdateRanges();
    }
    expect(there / 90).toBeGreaterThan(100);
    // Places that come free are taken first: next to none of those drawn are long gone
    expect(drawn / there).toBeLessThan(1.4);
    expect(sent).toBeLessThan(drawn);
    // Three ways for each, over hills, and once more when the car goes another way than foretold. It was some 60.
    expect(looks / thrown).toBeLessThan(36);
  });

  it('shows as much of its pattern as it is cut for', () => {
    const { data } = slurryTexture().image as { data: Uint8Array };
    for (const layer of [0, 1, 2]) for (const cut of [0.1, 0.5, 0.9]) {
      let above = 0;
      for (let k = layer; k < data.length; k += 4) if (data[k] > cut * 255) above++;
      expect(above / (data.length / 4)).toBeCloseTo(1 - cut, 1);
    }
  });
});
