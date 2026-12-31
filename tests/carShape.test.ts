import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import { stream } from '../src/random';
import { ARCH, BODY, CarShape, Contact, FLOOR, Flights, GLASS, GROUND, NOTHING, TYRE } from '../src/render/carShape';
import { flownAt, flownTo, rebound } from '../src/render/flight';

const IDS: readonly CarId[] = ['a110', 'quattro', 'rb19'];
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

/** A car standing on flat ground and its shape */
function parked(id: CarId, settle = true) {
  const car = new Vehicle(CAR_SPECS[id], FLAT);
  if (settle) for (let i = 0; i < 300; i++) car.step(idle, 0.001);
  return { car, shape: new CarShape(car) };
}

describe('the shape of a car', () => {
  it.each(IDS)('%s: a way through it goes in where the distance to it turns negative', (id) => {
    const { car, shape } = parked(id);
    const luck = stream(id), c = new Contact(), d = new Contact();
    const from = new Vector3(), to = new Vector3(), at = new Vector3();
    let hits = 0;
    for (let n = 0; n < 1500; n++) {
      from.set(luck() * 5 - 2.5, luck() * 2, luck() * 8 - 4).add(car.position);
      to.set(luck() * 2 - 1, luck() * 1.2 - 0.2, luck() * 5 - 2.5).add(car.position);
      if (shape.near(from, d) < 0.01) continue;
      const hit = shape.hit(from, to, 0, 0, c);
      let first = 2;
      for (let k = 1; k <= 400 && first > 1; k++) if (shape.near(at.lerpVectors(from, to, k / 400), d) < -0.002) first = k / 400;
      if (first <= 1) expect(hit, `${n}`).toBe(true);
      if (!hit) continue;
      hits++;
      // On the surface, from outside, and facing whoever comes
      expect(Math.abs(shape.near(c.point, d))).toBeLessThan(0.004);
      expect(c.normal.length()).toBeCloseTo(1, 6);
      const along = c.point.distanceTo(from) / to.distanceTo(from);
      expect(along).toBeLessThan(first + 0.001);
      expect(c.part).not.toBe(NOTHING);
    }
    expect(hits).toBeGreaterThan(500);
  });

  it.each(IDS)('%s: the way out of it leads out, and is not much longer than need be', (id) => {
    const { car, shape } = parked(id);
    const luck = stream(`${id} out`), c = new Contact(), d = new Contact(), at = new Vector3(), way = new Vector3();
    let inside = 0;
    for (let n = 0; n < 4000; n++) {
      at.set(luck() * 2 - 1, luck() * 1.2 - 0.25, luck() * 5 - 2.5).add(car.position);
      const gap = shape.near(at, c);
      if (gap >= 0) continue;
      inside++;
      // The front wing and the tyres of a Formula 1 car all but touch
      expect(shape.near(way.copy(c.point).addScaledVector(c.normal, 0.004), d)).toBeGreaterThan(d.part === TYRE || c.part === TYRE ? -0.05 : -0.003);
      expect(at.distanceTo(c.point)).toBeCloseTo(-gap, 6);
    }
    expect(inside).toBeGreaterThan(300);
  });

  it('knows a windscreen, a floor and the room around a wheel', () => {
    const { car, shape } = parked('a110');
    const c = new Contact();
    const cast = (a: number[], b: number[], skip = 0) => {
      const road = car.position.y - car.spec.cgHeight;
      return shape.hit(new Vector3(a[0], a[1] + road, a[2]), new Vector3(b[0], b[1] + road, b[2]), 0, 0, c, 0, skip);
    };
    expect(cast([0.2, 1.1, 3], [0.2, 1.05, 0]) && c.part).toBe(GLASS);
    expect(cast([0, 0.8, 4], [0, 0.4, 0]) && c.part).toBe(BODY);
    expect(cast([0, 0.02, 0], [0, 0.6, 0]) && c.part).toBe(FLOOR);
    expect(c.normal.y).toBeLessThan(-0.95);
    expect(cast([2, 0.3, car.spec.front.z], [0, 0.3, car.spec.front.z]) && c.part).toBe(TYRE);
    expect(c.wheel).toBe(0);
    // With the wheel out of the way it goes on to the wall behind it, and from the road up under the wing
    expect(cast([2, 0.4, car.spec.front.z], [0, 0.4, car.spec.front.z], 15) && c.part).toBe(ARCH);
    expect(c.point.x).toBeCloseTo(0.51, 3);
    expect(cast([0.75, 0, car.spec.rear.z], [0.75, 1.5, car.spec.rear.z], 15) && c.part).toBe(ARCH);
    expect(c.normal.y).toBeCloseTo(-1, 3);
    expect(c.point.y - car.position.y + car.spec.cgHeight).toBeCloseTo(0.323 + 0.365, 2);
  });

  it.each(IDS)('%s: takes out whatever is in it, and leaves alone what is not', (id) => {
    const { car, shape } = parked(id), luck = stream(`${id} free`), c = new Contact(), was = new Vector3(), at = new Vector3();
    let inside = 0, beside = 0;
    for (let n = 0; n < 6000; n++) {
      was.set(luck() * 3 - 1.5, luck() * 1.6 - 0.4, luck() * 6 - 3).add(car.position);
      const size = [0, 0.01, 0.2][n % 3], gap = shape.near(was, c), moved = shape.free(at.copy(was), size);
      if (gap < -0.001) { inside++; expect(moved, `${n}`).toBeGreaterThan(0); }
      if (gap <= size + 0.001) continue;
      beside++;
      expect(moved, `${n}`).toBe(0);
      expect(at).toEqual(was);
    }
    expect(inside).toBeGreaterThan(300);
    expect(beside).toBeGreaterThan(1000);
  });

  it('crumples with the car, and loses what the car loses', () => {
    const wall = new Obstacle({ kind: 'box', half: new Vector3(4, 1, 0.5) }, new Vector3(0, 1, 6));
    const car = new Vehicle(CAR_SPECS.rb19, FLAT, new ObstacleSet([wall]));
    const shape = new CarShape(car), c = new Contact(), from = new Vector3(), to = new Vector3();
    /** How far ahead of the centre of gravity something is met this far out and up */
    const front = (x: number, y: number) => {
      shape.outside(from.set(x, y - car.spec.cgHeight, 6), from);
      shape.outside(to.set(x, y - car.spec.cgHeight, -6), to);
      return shape.hit(from, to, 0, 0, c) ? shape.aboard(c.point, from).z : -9;
    };
    expect(front(0, 0.2)).toBeGreaterThan(2.5);
    expect(front(0.85, 0.5)).toBeCloseTo(1.96 + 0.33, 1);
    car.velocity.set(0, 0, 25);
    for (let i = 0; i < 700; i++) car.step(idle, 0.001);
    shape.follow(car, 0.7);
    expect(car.parts.isLoose('panel', 2)).toBe(true); // the nose
    expect(front(0, 0.2)).toBeLessThan(2);
    expect(car.damage.wheels[0].lost).toBe(true);
    expect(front(0.85, 0.5)).toBeLessThan(0);
    car.repair();
    shape.follow(car, 0.016);
    expect(front(0, 0.2)).toBeGreaterThan(2.5);
  });
});

describe('a car on the move', () => {
  /** Rolling freely at this speed */
  function rolling(id: CarId, speed: number) {
    const { car } = parked(id);
    car.velocity.set(0, 0, speed);
    car.wheels.forEach((w, i) => { car.wheelSpeeds[i] = speed / w.tire.radius; });
    return { car, shape: new CarShape(car) };
  }

  it('gives everything that leaves a tyre the speed of its tread', () => {
    const { car, shape } = rolling('a110', 30);
    const p = new Vector3(), v = new Vector3(), hub = new Vector3();
    shape.tread(2, 0, 0, p, v);
    expect(v.length()).toBeLessThan(0.2); // stands on the road
    expect(p.y).toBeCloseTo(0, 2);
    shape.tread(2, Math.PI / 2, 1, p, v);
    expect(v.y).toBeCloseTo(30, 0); // straight up behind the wheel
    expect(v.z).toBeCloseTo(30, 0);
    expect(p.z).toBeLessThan(car.hubPosition(car.wheels[2], hub).z + car.position.z - 0.3);
    shape.tread(2, Math.PI, 0, p, v);
    expect(v.z).toBeCloseTo(60, 0);
    // Locked, it only slides; spinning on the spot, it throws back what lies under it
    car.wheelSpeeds[2] = 0;
    shape.follow(car, 0);
    expect(shape.tread(2, 0, 0, p, v).z).toBeCloseTo(30, 2);
    car.velocity.set(0, 0, 0);
    car.wheelSpeeds[2] = 60;
    shape.follow(car, 0);
    expect(shape.tread(2, 0, 0, p, v).z).toBeLessThan(-18);
    // The tail of a car that turns to the left swings out to the right
    car.wheelSpeeds[2] = 0;
    car.angularVelocity.set(0, 2, 0);
    shape.follow(car, 0);
    expect(shape.tread(2, 0, 0, p, v).x).toBeCloseTo(-2 * 1.064, 1);
  });

  it('drives into what stands in its way, and knocks it on ahead', () => {
    const { car, shape } = rolling('quattro', 30);
    const c = new Contact(), still = new Vector3(0, 0, 0);
    const at = new Vector3(0.1, 0.6, car.position.z + 5);
    expect(shape.fly(at, still, 0.01, 0.005, c)).toBe(BODY);
    expect(c.t).toBeGreaterThan(2.8 / 30);
    expect(c.t).toBeLessThan(3.2 / 30);
    expect(c.velocity.z).toBeCloseTo(30, 0);
    expect(c.normal.z).toBeGreaterThan(0.8);
    const v = c.arrives.clone();
    expect(rebound(v, c, 0.4, 0.3)).toBeGreaterThan(20);
    expect(v.z).toBeGreaterThan(36);
    // A mountain in the way is met first
    expect(shape.fly(at, new Vector3(0, -9, 20), 0.01, 0.005, c, 0, 0, () => 0)).toBe(GROUND);
    expect(c.t).toBeLessThan(0.07);
  });

  it('does not follow what has left it for good, and misses nothing by that', () => {
    let hits = 0;
    for (const how of ['rolls', 'brakes', 'turns'] as const) for (const id of IDS) {
      const { car, shape } = rolling(id, how === 'turns' ? 22 : 45), luck = stream(`${id} ${how}`);
      for (let i = 1; i < 20; i++) {
        if (how === 'brakes') car.velocity.z -= 38 / 60;
        if (how === 'turns') car.angularVelocity.y = 0.9;
        car.position.addScaledVector(car.velocity, 1 / 60);
        shape.follow(car, 1 / 60);
      }
      const inner = shape as unknown as { beside(x: number, y: number, z: number): number; leaves(...a: unknown[]): boolean };
      const { beside, leaves } = inner;
      let steps = 0, all = 0, looks = 0;
      inner.beside = (x, y, z) => { looks++; return beside.call(shape, x, y, z); };
      const a = new Contact(), b = new Contact(), from = new Vector3(), v = new Vector3(), wind = new Vector3(1.5, 0, -2);
      const few = (much: number) => (luck() - 0.5) * 2 * much;
      for (let n = 0; n < 500; n++) {
        const air = 0.6 + (n % 7), wheel = n & 3;
        // Off a tyre, now and then flung on ahead of the car, which then comes after it
        shape.tread(wheel, 0.1 + 1.4 * luck(), few(1), from, v);
        v.x += few(3); v.y += few(2); v.z += few(6) + (n % 5 === 0 ? 30 : 0);
        looks = 0;
        shape.fly(from, v, air, 0.012, a, 0, 1 << wheel, undefined, 0.9, wind);
        steps += looks;
        looks = 0;
        inner.leaves = () => false;
        shape.fly(from, v, air, 0.012, b, 0, 1 << wheel, undefined, 0.9, wind);
        inner.leaves = leaves;
        all += looks;
        expect([a.part, a.wheel, a.close], `${id} ${how} ${n}`).toEqual([b.part, b.wheel, b.close]);
        expect(a.t).toBe(b.t);
        hits += +(a.part !== NOTHING);
      }
      if (id === 'rb19' && how !== 'turns') expect(steps / all, `${id} ${how}: of the looks it would take`).toBeLessThan(0.75);
    }
    expect(hits).toBeGreaterThan(500);
  });

  it('foresees where it will be: braking to a halt it does not roll back', () => {
    const { car, shape } = rolling('a110', 10);
    const at = new Vector3();
    for (let i = 0; i < 36; i++) {
      for (let k = 0; k < 16; k++) car.step({ ...idle, brake: 0.8 }, 0.001);
      shape.follow(car, 0.016);
    }
    const ahead = [0.1, 0.3, 0.6, 1.2].map((t) => shape.outside(at.set(0, 0, 0), at, t).z);
    for (let k = 0, t = 0; t < 1.2; t += 0.001) {
      car.step({ ...idle, brake: 0.8 }, 0.001);
      if (k < 4 && t + 0.001 >= [0.1, 0.3, 0.6, 1.2][k] - 1e-9) expect(Math.abs(ahead[k] - car.position.z)).toBeLessThan([0.03, 0.1, 0.25, 0.3][k++]);
    }
    expect(ahead[3]).toBeGreaterThanOrEqual(ahead[2] - 1e-3);
  });

  /** What the tyres throw while somebody brakes and steers: how many end up in the car, and how deep */
  function shower(id: CarId, watch: boolean) {
    const { car, shape } = rolling(id, 22);
    const luck = stream(`${id} shower`);
    const MANY = 600, AIR = 0.4, SIZE = 0.006;
    const flying = Array.from({ length: MANY }, () => ({ at: new Vector3(), v: new Vector3(), born: -1, end: -1, part: NOTHING, hits: 0, normal: new Vector3(), surface: new Vector3() }));
    const flights = new Flights(shape, MANY), c = new Contact(), d = new Contact(), p = new Vector3(), q = new Vector3();
    const go = (n: number, at: Vector3, v: Vector3, meets: Contact, now: number, after: number) => {
      const f = flying[n];
      f.at.copy(at); f.v.copy(v); f.born = now + after; f.end = now + meets.t; f.part = meets.part; f.normal.copy(meets.normal); f.surface.copy(meets.velocity);
      if (watch) flights.note(n, at, v, AIR, SIZE, meets, after);
    };
    const floor = () => 0;
    let next = 0, inside = 0, seen = 0, deepest = 0, touched = 0, now = 0;
    for (let frame = 0; frame < 70; frame++) {
      const dt = 1 / 60;
      const controls = frame < 20 ? idle : frame < 45 ? { ...idle, brake: 1, steer: 0.25 } : { ...idle, throttle: 1, steer: -0.3 };
      for (let k = 0; k < 16; k++) car.step(controls, dt / 16);
      now += dt;
      shape.follow(car, dt);
      flights.update(dt, (n, at, v, meets) => go(n, at, v, meets, now, 0));
      for (const [n, f] of flying.entries()) {
        if (f.born < 0) continue;
        while (f.born >= 0 && now >= f.end) {
          // Bounces as often as it likes
          if (f.part === GROUND || f.part === NOTHING || f.hits > 12) { f.born = -1; break; }
          touched++;
          f.hits++;
          const after = f.end - now;
          flownTo(f.at, f.v, AIR, f.end - f.born, p);
          flownAt(f.v, AIR, f.end - f.born, q);
          rebound(q, { normal: f.normal, velocity: f.surface }, 0.3, 0.3);
          shape.free(p, SIZE, after);
          shape.fly(p, q, AIR, SIZE, c, after, 0, floor);
          go(n, p, q, c, now, after);
        }
        if (f.born < 0) continue;
        const gap = shape.near(flownTo(f.at, f.v, AIR, now - f.born, p), d);
        seen++;
        if (gap < -0.03) inside++;
        deepest = Math.min(deepest, gap);
      }
      for (let k = 0; k < 12; k++) {
        const f = flying[next % MANY];
        if (f.born >= 0) continue;
        const wheel = k & 3, after = -dt * luck();
        shape.tread(wheel, 0.15 + 0.9 * luck(), luck() * 1.8 - 0.9, p, q, after);
        q.multiplyScalar(0.4 + 0.5 * luck());
        q.x += luck() * 3 - 1.5;
        f.hits = 0;
        shape.fly(p, q, AIR, SIZE, c, after, 1 << wheel, floor);
        go(next++ % MANY, p, q, c, now, after);
      }
    }
    return { share: inside / seen, seen, deepest, touched };
  }

  it.each(IDS)('%s: nothing its tyres throw goes through it, whatever the driver does', (id) => {
    const watched = shower(id, true), left = shower(id, false);
    expect(watched.touched).toBeGreaterThan(40);
    expect(watched.share).toBeLessThan(0.004);
    expect(watched.share).toBeLessThanOrEqual(left.share);
  });
});
