import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { FLAT, type Ground, type GroundSample } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import { stream } from '../src/random';
import { Ballistic } from '../src/render/ballistic';
import { CarShape, Contact } from '../src/render/carShape';
import { CLIMATE } from '../src/render/climate';
import { Debris, Sparks } from '../src/render/debris';
import { flownTo } from '../src/render/flight';
import { chunk, shard, sliver, type Shape } from '../src/render/fracture';
import type { Piece } from '../src/render/rigid';
import { Straw } from '../src/render/straw';
import { SuspensionArms } from '../src/render/suspensionArms';
import { Breakage } from '../src/world/breakage';

const V = THREE.Vector3;
const IDS: readonly CarId[] = ['a110', 'quattro', 'rb19'];
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
const GRASS: Ground = {
  sample(x: number, z: number, out?: GroundSample) {
    const g = FLAT.sample(x, z, out);
    g.kind = 'grass';
    return g;
  },
};

beforeEach(() => {
  const luck = stream('wreck');
  vi.spyOn(Math, 'random').mockImplementation(luck);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** What the tests look at that nobody else has to */
interface Inside {
  shards: Bodies[]; strips: Bodies; chips: Bodies; lumps: Bodies; splinters: Bodies; grit: Grains; dice: Grains;
}
interface Bodies { bits: ({ body: Piece } | undefined)[]; count: number }
interface Grains { p: Float32Array; live: Float32Array; mesh: THREE.InstancedMesh; part: unknown[] }
const inside = (d: Debris) => d as unknown as Inside;
const bodies = (d: Debris) => {
  const { shards, strips, chips, lumps, splinters } = inside(d);
  return [...shards, strips, chips, lumps, splinters].flatMap((p) => p.bits.flatMap((b) => (b?.body.used && !b.body.buried ? [b.body] : [])));
};
/** Crumbs that are drawn: middle, size, and which one it is */
function crumbs(d: Debris, see: (at: THREE.Vector3, size: number, which: string) => void) {
  const m = new THREE.Matrix4(), at = new V(), side = new V();
  for (const { mesh, part } of [inside(d).grit, inside(d).dice]) for (let i = 0; i < mesh.count; i++) {
    if (part[i]) continue;
    mesh.getMatrixAt(i, m);
    const size = side.setFromMatrixColumn(m, 0).length();
    if (size > 1e-5) see(at.setFromMatrixPosition(m), size, `${mesh.id}/${i}`);
  }
}

function drive(id: CarId, kmh: number, ground = FLAT, obstacles?: ObstacleSet) {
  const car = new Vehicle(CAR_SPECS[id], ground, obstacles);
  car.reset(0, 0, 0);
  car.velocity.set(0, 0, kmh / 3.6);
  for (let i = 0; i < 4; i++) car.wheelSpeeds[i] = kmh / 3.6 / car.wheels[i].axle.tire.radius;
  return car;
}

/** What the car may be doing while things fly about it */
const STATES: Record<string, { kmh: number; controls: Partial<Controls>; begin?: (car: Vehicle) => void }> = {
  straight: { kmh: 130, controls: { throttle: 0.6 } },
  drift: { kmh: 80, controls: { throttle: 1, steer: 0.6 }, begin: (car) => { car.velocity.x = 7; car.angularVelocity.y = 0.8; } },
  spin: { kmh: 90, controls: { handbrake: 1 }, begin: (car) => { car.angularVelocity.y = 5; } },
  braking: { kmh: 160, controls: { brake: 1 } },
  jump: { kmh: 90, controls: {}, begin: (car) => { car.position.y += 0.6; car.velocity.y = 3; car.angularVelocity.x = 0.6; } },
  reversing: { kmh: -40, controls: { throttle: 0.3 } },
};

describe('the pieces things break into', () => {
  /** Every edge belongs to two faces that run along it opposite ways */
  function open({ geometry }: Shape) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry, p = g.attributes.position;
    const key = (i: number) => [p.getX(i), p.getY(i), p.getZ(i)].map((v) => Math.round(v * 2e4)).join();
    const edges = new Map<string, number>();
    for (let i = 0; i < p.count; i += 3) for (let k = 0; k < 3; k++) {
      const [a, b] = [key(i + k), key(i + (k + 1) % 3)];
      if (a !== b) edges.set(`${a}|${b}`, (edges.get(`${a}|${b}`) ?? 0) + 1);
    }
    let n = 0;
    for (const [e, times] of edges) if ((edges.get(e.split('|').reverse().join('|')) ?? 0) !== times) n++;
    return n;
  }

  it('are closed, and none of their faces is missing or inside out', () => {
    const [a, b, c] = [new V(), new V(), new V()];
    for (let seed = 1; seed < 12; seed++) for (const shape of [chunk(seed), chunk(seed, 0.34), chunk(seed, 1, true), sliver(seed)]) {
      expect(open(shape)).toBe(0);
      const g = shape.geometry.index ? shape.geometry.toNonIndexed() : shape.geometry, p = g.attributes.position, n = g.attributes.normal;
      for (let i = 0; i < p.count; i += 3) {
        a.fromBufferAttribute(p, i);
        b.fromBufferAttribute(p, i + 1).sub(a);
        c.fromBufferAttribute(p, i + 2).sub(a);
        b.cross(c);
        if (b.length() < 1e-9) continue;
        expect(b.dot(a)).toBeGreaterThan(0);
        // Lit from the side it faces
        expect(b.normalize().dot(c.fromBufferAttribute(n, i))).toBeGreaterThan(0.1);
      }
    }
    for (let seed = 1; seed < 5; seed++) expect(open(shard(seed, 0.012, seed > 2))).toBe(0);
  });

  it('are as many and as large as the energy of the blow allows', () => {
    const volume = (kJ: number) => {
      const debris = new Debris(FLAT, new ObstacleSet([]), 30, false);
      debris.crumble(new V(0, 1, 0), new V(0, 0, -3), Math.min(1, Math.cbrt(kJ) / 8));
      const all = bodies(debris);
      return { most: Math.max(0, ...all.map((b) => 2 * b.reach)), litres: all.reduce((sum, b) => sum + (b.mass / 2300) * 1000, 0), grit: inside(debris).grit.mesh.count, n: all.length };
    };
    const [knock, crash, wreck] = [volume(1), volume(60), volume(510)];
    // A knock takes off grit and a scale or two as large as a fingernail
    expect(knock.most).toBeLessThan(0.03);
    expect(knock.n).toBeLessThan(4);
    expect(crash.n).toBeGreaterThan(knock.n);
    expect(wreck.n).toBeGreaterThan(crash.n);
    // The hardest crash there is leaves nothing larger than a hand
    expect(wreck.most).toBeGreaterThan(0.07);
    expect(wreck.most).toBeLessThan(0.2);
    // Crushing concrete costs 10 kJ a litre at the very least, and a car takes most of the energy itself
    for (const [kJ, { litres }] of [[1, knock], [60, crash], [510, wreck]] as const) expect(litres).toBeLessThan(kJ / 100 + 0.01);
    // Most of them are crumbs
    for (const { n, grit } of [knock, crash, wreck]) expect(grit).toBeGreaterThan(3 * n);
  });

  it('concrete does not come off in boulders, however hard it is hit', () => {
    // Nothing here is drawn: any canvas will do
    const context: unknown = new Proxy({}, { get: (_, key) => (key === 'createImageData' ? (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => context), set: () => true });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    const post = new Obstacle({ kind: 'box', half: new V(0.35, 1.2, 0.35) }, new V(0.2, 1.2, 14));
    post.stone = 2.4;
    const set = new ObstacleSet([post]), car = drive('rb19', 200, FLAT, set), breakage = new Breakage(set), before = set.items.length;
    let told = 0;
    for (let f = 0; f < 60; f++) {
      car.update({ ...idle, brake: 1 }, 1 / 60);
      for (const b of car.blows) breakage.feed(b);
      car.blows.length = 0;
      breakage.update(1 / 60);
      told += breakage.events.filter((e) => e.kind === 'concrete').length;
      breakage.events.length = 0;
    }
    expect(told).toBeGreaterThan(0);
    expect(set.items.length).toBe(before);
  });
});

describe('how pieces fall and lie', () => {
  const settle = (debris: Debris, car: Vehicle, s: number) => { for (let t = 0; t < s; t += 1 / 60) debris.update(car, 1 / 60); };
  const away = () => { const car = drive('a110', 0); car.position.set(500, 0.5, 500); return car; };

  it('they come to rest on their own corners, neither hovering nor sunk, and stay there', () => {
    const debris = new Debris(FLAT, new ObstacleSet([]), 30, false), car = away();
    for (let i = 0; i < 6; i++) {
      debris.crumble(new V(i, 1, 0), new V(0, 1, -2), 0.8);
      debris.crumble(new V(i, 1, 20), new V(0, 1, -2), 0.6, true);
    }
    settle(debris, car, 8);
    const all = bodies(debris);
    expect(all.length).toBeGreaterThan(80);
    const alone = all.filter((b) => !all.some((o) => o !== b && o.position.distanceTo(b.position) < o.reach + b.reach));
    expect(alone.length).toBeGreaterThan(40);
    expect(all.filter((b) => b.awake).length).toBe(0);
    for (const b of all) expect(b.lowest()).toBeGreaterThan(-0.004);
    for (const b of alone) {
      expect(b.lowest()).toBeLessThan(0.002);
      // On at least two of them, or it would tip over
      const { points } = b.hull, p = new V();
      let on = 0;
      for (let i = 0; i < points.length; i += 3) if (p.set(points[i], points[i + 1], points[i + 2]).multiply(b.scale).applyQuaternion(b.rotation).add(b.position).y < 0.004) on++;
      expect(on).toBeGreaterThan(1);
    }
    const were = all.map((b) => b.position.clone());
    settle(debris, car, 1);
    all.forEach((b, i) => expect(b.position.distanceTo(were[i])).toBe(0));
  });

  it('a stone falls like one, and a sheet of carbon as slowly as the air lets a sheet of its weight', () => {
    const debris = new Debris(FLAT, new ObstacleSet([]), 30, false), car = away(), { shards, lumps } = inside(debris);
    const white = new THREE.Color(1, 1, 1);
    type Launch = { launch(at: THREE.Vector3, v: THREE.Vector3, spin: number, scale: number, c: THREE.Color): void };
    (lumps as unknown as Launch).launch(new V(0, 30, 0), new V(), 3, 0.04, white);
    for (let i = 0; i < 12; i++) (shards[3] as unknown as Launch).launch(new V(4 * i, 30, 9), new V(), 6, 0.12, white);
    const [stone, ...sheets] = [lumps.bits[0]!.body, ...shards[3].bits.flatMap((b) => (b ? [b.body] : []))];
    let fast = 0, t = 0, stoneDown = 0;
    const down = sheets.map(() => 0);
    for (; t < 20 && (!stoneDown || down.some((d) => !d)); t += 1 / 60) {
      debris.update(car, 1 / 60);
      fast = Math.max(fast, stone.velocity.length());
      if (!stoneDown && (stone.velocity.y > 0 || stone.position.y < 0.05)) stoneDown = t;
      sheets.forEach((b, i) => { if (!down[i] && b.position.y < 0.15) down[i] = t; });
    }
    // sqrt(2 h / g) = 2.47 s and 24.3 m/s without air; a stone of 4 cm loses a few hundredths to that
    expect(stoneDown).toBeGreaterThan(2.45);
    expect(stoneDown).toBeLessThan(2.95);
    expect(fast).toBeGreaterThan(19);
    expect(fast).toBeLessThan(24.4);
    // 1.4 mm of carbon, 2.2 kg/m²: 5.5 m/s flat on, faster while it slips or tumbles
    const pace = down.map((d) => 30 / d);
    expect(Math.min(...pace)).toBeGreaterThan(3);
    expect(pace.reduce((a, b) => a + b) / pace.length).toBeLessThan(11);
    expect(pace.reduce((a, b) => a + b) / pace.length).toBeGreaterThan(4);
  });

  it('nothing goes further than its speed allows, and what slides is stopped by friction', () => {
    const debris = new Debris(FLAT, new ObstacleSet([]), 30, false), car = away();
    debris.crumble(new V(0, 1, 0), new V(0, 0, -4), 1);
    const all = bodies(debris), speeds = all.map((b) => b.velocity.length());
    expect(Math.max(...speeds)).toBeLessThan(19);
    settle(debris, car, 8);
    all.forEach((b, i) => {
      // Thrown at 45 degrees from 1.3 m up, then sliding on with half of that: nobody can get further
      const v = speeds[i], thrown = (v / 9.81) * Math.sqrt(v * v + 2 * 9.81 * 1.4), slides = (v * v) / (2 * 0.3 * 9.81);
      expect(Math.hypot(b.position.x, b.position.z)).toBeLessThan(thrown + slides + 0.6);
    });
    const far = all.map((b) => Math.hypot(b.position.x, b.position.z)).sort((a, b) => a - b);
    // Most of it lies close to the wall it came from
    expect(far[far.length >> 1]).toBeLessThan(8);
    expect(far[far.length - 1]).toBeGreaterThan(3);
  });

  it('a wheel grinds concrete to grit on the road, and presses it into soft ground', () => {
    for (const ground of [FLAT, GRASS]) {
      const debris = new Debris(ground, new ObstacleSet([]), 30, false), car = drive('a110', 0, ground), { chips, grit } = inside(debris);
      for (let i = 0; i < 60; i++) car.step(idle, 0.001);
      debris.update(car, 1 / 60);
      const x = car.wheels[0].contact.x;
      for (let i = 0; i < 12; i++) (chips as unknown as { launch(at: THREE.Vector3, v: THREE.Vector3, spin: number, scale: number, c: THREE.Color): void })
        .launch(new V(x, 0.03, 4 + i * 0.5), new V(), 0, 0.07, new THREE.Color(1, 1, 1));
      for (let f = 0; f < 60; f++) debris.update(car, 1 / 60);
      const all = bodies(debris), was = all.map((b) => b.reach), before = grit.mesh.count;
      car.velocity.set(0, 0, 8);
      for (let i = 0; i < 4; i++) car.wheelSpeeds[i] = 8 / car.wheels[i].axle.tire.radius;
      for (let f = 0; f < 120; f++) {
        car.update({ ...idle, throttle: 0.2 }, 1 / 60);
        debris.update(car, 1 / 60);
      }
      const broken = all.filter((b, i) => b.reach < was[i] * 0.6).length;
      if (ground === FLAT) {
        expect(broken).toBeGreaterThan(2);
        expect(grit.mesh.count).toBeGreaterThan(before);
      } else {
        expect(broken).toBe(0);
        expect(Math.max(...all.map((b) => b.sunk))).toBeGreaterThan(0.002);
        expect(Math.max(...all.map((b) => b.sunk))).toBeLessThanOrEqual(0.12);
      }
    }
  });
});

describe('what stands around', () => {
  it('stops glass and grit, however thin it is and however fast they come', () => {
    // Chance has a large say in how many hop over it, so one draw says little
    const DRAWS = 5;
    let looked = 0, within = 0, through = 0, beyond = 0, all = 0, pieces = 0, over = 0;
    for (let draw = 0; draw < DRAWS; draw++) {
      vi.spyOn(Math, 'random').mockImplementation(stream(`wall ${draw}`));
      const barrier = new Obstacle({ kind: 'box', half: new V(20, 0.5, 0.15) }, new V(0, 0.5, 14), { matter: 'stone' });
      const set = new ObstacleSet([barrier]), car = drive('a110', 140, FLAT, set), debris = new Debris(FLAT, set, 30, false, 300), shape = new CarShape(car), n = new V();
      const was = new Map<string, THREE.Vector3>();
      shape.follow(car, 0);
      debris.shape = shape;
      for (let f = 0; f < 180; f++) {
        car.update({ ...idle, brake: 1 }, 1 / 60);
        shape.follow(car, 1 / 60);
        if (car.crash.frameG > 2) debris.crash(car.crash.point, car, Math.min(car.crash.frameG / 35, 1));
        // A pane that goes at 40 m/s, half a metre up and so below its top
        if (f < 40 && f % 8 === 0) debris.glass(new V(-3, 0.5, 11), new V(0, 0, 60), 0.4, 0.3, 0.1);
        car.blows.length = 0;
        car.crash.frameG = 0;
        debris.update(car, 1 / 60);
        crumbs(debris, (at, _size, which) => {
          looked++;
          if (barrier.probe(at, n) > 0.01) within++;
          // From one side to the other in a single picture: only above its top
          const from = was.get(which);
          if (from && from.z < 13.85 && at.z > 14.15 && from.y + ((at.y - from.y) * (14 - from.z)) / (at.z - from.z) < 0.95) through++;
          if (from) from.copy(at);
          else was.set(which, at.clone());
        });
      }
      crumbs(debris, (at) => { all++; if (at.z > 14.15) beyond++; });
      pieces += bodies(debris).length;
      over += bodies(debris).filter((b) => b.position.z > 14.15).length;
    }
    expect(looked).toBeGreaterThan(20000 * DRAWS);
    expect(within).toBeLessThan(looked * 0.001);
    expect(through).toBe(0);
    // Some hop over it: about one in twenty
    expect(beyond).toBeLessThan(all * 0.07);
    expect(over).toBeLessThan(pieces * 0.12);
  }, 60000);

  it('no longer holds up what lay on it once it has broken off', () => {
    const post = new Obstacle({ kind: 'box', half: new V(0.6, 0.2, 0.6) }, new V(0, 0.2, 0), { matter: 'metal', breakForce: 100 });
    const debris = new Debris(FLAT, new ObstacleSet([post]), 30, false), car = drive('a110', 0), { chips } = inside(debris);
    car.position.set(100, 0.5, 100);
    for (let i = 0; i < 8; i++) (chips as unknown as { launch(at: THREE.Vector3, v: THREE.Vector3, spin: number, scale: number, c: THREE.Color): void }).launch(new V(-0.3 + i * 0.08, 0.5, 0), new V(), 0, 0.05, new THREE.Color(1, 1, 1));
    const settle = (s: number) => { for (let t = 0; t < s; t += 1 / 60) debris.update(car, 1 / 60); };
    settle(4);
    for (const b of bodies(debris)) { expect(b.awake).toBe(false); expect(b.lowest()).toBeGreaterThan(0.39); }
    post.broken = new V();
    settle(4);
    for (const b of bodies(debris)) { expect(b.awake).toBe(false); expect(b.lowest()).toBeLessThan(0.05); }
  });
});

describe('nothing gets into the car or under the ground', () => {
  it.each(IDS.flatMap((id) => Object.keys(STATES).map((s) => [id, s] as const)))('%s, %s: wreckage', (id, state) => {
    const { kmh, controls, begin } = STATES[state];
    const debris = new Debris(FLAT, new ObstacleSet([]), 30, false, 200), car = drive(id, kmh), shape = new CarShape(car), c = new Contact();
    begin?.(car);
    shape.follow(car, 0);
    debris.shape = shape;
    const at = new V(), v = new V(), luck = stream(`${id} ${state}`);
    let thrown = 0, looked = 0, near = 0, deepest = 0, low = 0;
    const deep: number[] = [];
    for (let f = 0; f < 100; f++) {
      car.update({ ...idle, ...controls }, 1 / 60);
      shape.follow(car, 1 / 60);
      if (f < 70 && f % 3 === 0) {
        // In its way and from the side, some of it standing in the air, some thrown at the car
        at.copy(car.velocity).setY(0).multiplyScalar(0.12 + 0.2 * luck());
        at.x += (luck() - 0.5) * 5;
        at.z += (luck() - 0.5) * 5;
        at.add(car.position).setY(0.1 + 1.4 * luck());
        v.set((luck() - 0.5) * 12, 2 * luck(), (luck() - 0.5) * 12);
        debris.crumble(at, v, 0.35 + 0.5 * luck());
        debris.crumble(at, v, 0.3, true);
        debris.glass(at, v, 0.15);
        if (f % 9 === 0) debris.crash(at, car, 0.3 + 0.007 * f);
        thrown += 60;
      }
      debris.update(car, 1 / 60);
      for (const b of bodies(debris)) {
        looked++;
        low = Math.min(low, b.lowest() + b.sunk);
        const gap = shape.near(b.position, c);
        if (gap < 0.3) near++;
        if (gap < 0) deep.push(-gap);
        deepest = Math.max(deepest, -gap);
      }
      crumbs(debris, (p, size) => {
        looked++;
        const gap = shape.near(p, c);
        if (gap < 0.3) near++;
        if (gap < 0) deep.push(-gap);
        deepest = Math.max(deepest, -gap);
        low = Math.min(low, p.y + size * 0.5);
      });
    }
    expect(thrown).toBeGreaterThan(1000);
    expect(looked).toBeGreaterThan(20000);
    // Plenty of it came close enough to matter
    expect(near).toBeGreaterThan(300);
    // The solid car is up to 2 cm larger than the drawn one: that deep and nothing shows
    deep.sort((a, b) => a - b);
    expect(deepest, `${deep.length} of ${near}`).toBeLessThan(0.04);
    expect(deep.filter((d) => d > 0.025).length).toBeLessThan(near * 0.002 + 3);
    expect(low).toBeGreaterThan(-0.02);
  }, 30000);

  it('the rehearsal while the map loads leaves nothing behind', () => {
    const debris = new Debris(FLAT, new ObstacleSet([]), 30, false), car = drive('rb19', 0);
    debris.rehearse(car);
    expect(bodies(debris).length).toBe(0);
    expect(debris.moving).toBe(false);
    expect(debris.group.children.filter((o) => o !== debris.group.children[8] && o.visible).length).toBe(0);
  });

  it.each(IDS)('%s: a crash into a post leaves pieces around the wreck, none of them in it, all at rest', (id) => {
    const post = new Obstacle({ kind: 'box', half: new V(0.35, 1.2, 0.35) }, new V(0.3, 1.2, 14));
    const set = new ObstacleSet([post]), car = drive(id, 120, FLAT, set), debris = new Debris(FLAT, set, 30, false), shape = new CarShape(car), c = new Contact();
    shape.follow(car, 0);
    debris.shape = shape;
    let fastest = 0;
    for (let f = 0; f < 480; f++) {
      car.update({ ...idle, brake: 1 }, 1 / 60);
      shape.follow(car, 1 / 60);
      if (car.crash.frameG > 2) {
        debris.crash(car.crash.point, car, Math.min(car.crash.frameG / 35, 1));
        if (f % 6 === 0) debris.crumble(car.crash.point.clone(), new V(0, 0, -2), 0.6);
      }
      car.blows.length = 0;
      car.crash.frameG = 0;
      debris.update(car, 1 / 60);
      for (const b of bodies(debris)) fastest = Math.max(fastest, b.velocity.length());
    }
    const all = bodies(debris);
    expect(all.length).toBeGreaterThan(25);
    // Squeezed out of the crash zone things may leave faster than the car came, but not by much
    expect(fastest).toBeLessThan((120 / 3.6) * 1.6);
    expect(all.filter((b) => b.awake).length).toBeLessThan(all.length * 0.08);
    for (const b of all) {
      expect(shape.near(b.position, c)).toBeGreaterThan(-0.03);
      expect(post.probe(b.position, c.point)).toBeLessThan(0.005);
      expect(b.lowest() + b.sunk).toBeGreaterThan(-0.03);
      if (shape.near(b.position, c) > 0.4 && post.probe(b.position, c.point) <= 0 && Math.hypot(b.position.x - 0.3, b.position.z - 14) > 1 && !b.awake) {
        // Out in the open it can only lie on the road or on another piece
        expect(b.lowest()).toBeLessThan(0.12);
      }
    }
  }, 30000);

  it('a wreck that is wedged in is no crash without end: nothing on it or around it keeps moving', () => {
    const post = new Obstacle({ kind: 'box', half: new V(0.35, 1.2, 0.35) }, new V(0.3, 1.2, 14));
    const set = new ObstacleSet([post]), car = drive('rb19', 140, FLAT, set), debris = new Debris(FLAT, set, 30, false), shape = new CarShape(car);
    shape.follow(car, 0);
    debris.shape = shape;
    let late = 0, moving = 0;
    for (let f = 0; f < 480; f++) {
      car.update({ ...idle, brake: 1 }, 1 / 60);
      shape.follow(car, 1 / 60);
      if (car.crash.frameG > 2) {
        debris.crash(car.crash.point, car, Math.min(car.crash.frameG / 35, 1));
        if (f % 6 === 0) debris.crumble(car.crash.point.clone(), new V(0, 0, -2), 0.6);
        if (f > 180) late++;
      }
      car.blows.length = 0;
      car.crash.frameG = 0;
      debris.update(car, 1 / 60);
      if (f >= 420) moving += bodies(debris).filter((b) => b.awake).length + inside(debris).grit.live.reduce((n, s) => n + +(s > 0), 0);
    }
    expect(bodies(debris).length).toBeGreaterThan(80);
    expect(shape.stands).toBe(true);
    expect(late).toBe(0);
    // At most two or three at a time in the last second
    expect(moving / 60).toBeLessThan(3);
  }, 30000);

  it.each(IDS.flatMap((id) => Object.keys(STATES).map((s) => [id, s] as const)))('%s, %s: sparks and straw', (id, state) => {
    const { kmh, controls, begin } = STATES[state];
    const car = drive(id, kmh), shape = new CarShape(car), c = new Contact(), sparks = new Sparks(() => 0, 150), straw = new Straw(600, FLAT, () => 0, new ObstacleSet([]), false);
    begin?.(car);
    shape.follow(car, 0);
    sparks.shape = shape;
    straw.shape = shape;
    const luck = stream(`${id} ${state} sparks`), at = new V(), v = new V(), p = new V();
    const { runs, uNow } = (sparks as unknown as { bits: { runs: { buffer: THREE.InstancedInterleavedBuffer; mesh: THREE.Mesh<THREE.InstancedBufferGeometry> }[]; uNow: { value: number } } }).bits;
    const tufts = straw as unknown as { count: number; uNow: { value: number }; from: THREE.BufferAttribute; way: THREE.BufferAttribute; place(i: number, t: number, out: THREE.Vector3): THREE.Vector3 };
    let looked = 0, near = 0, deep = 0, low = 0, straws = 0, strawDeep = 0;
    for (let f = 0; f < 90; f++) {
      car.update({ ...idle, ...controls }, 1 / 60);
      shape.follow(car, 1 / 60);
      const w = car.wheels[f % 4];
      for (let i = 0; i < 5; i++) {
        at.copy(w.contact).setY(0.01 + (i & 1) * 0.4 * luck());
        v.copy(car.velocity).multiplyScalar(0.2 + 0.7 * luck());
        sparks.emit(at, v, 3);
      }
      if (f % 20 === 0) straw.burst(at.copy(car.velocity).multiplyScalar(0.25).add(car.position).setY(0.6), v.set(0, 1, 0), 0.6);
      sparks.update(1 / 60);
      straw.update(1 / 60, car);
      for (let i = 0; i < tufts.count; i++) {
        const age = tufts.uNow.value - tufts.from.getW(i);
        if (age < 0 || age > tufts.way.getW(i)) continue;
        straws++;
        strawDeep = Math.max(strawDeep, -shape.near(tufts.place(i, age, p), c));
      }
      for (const { buffer, mesh } of runs) for (let i = 0; i < mesh.geometry.instanceCount; i++) {
        const o = i * 16, d = buffer.array, age = uNow.value - d[o + 3];
        // Until it lands: from then on it hops along the road
        if (age < 0 || age > Math.min(d[o + 14], d[o + 8])) continue;
        flownTo(at.set(d[o], d[o + 1], d[o + 2]), v.set(d[o + 4], d[o + 5], d[o + 6]), d[o + 7], age, p);
        looked++;
        const gap = shape.near(p, c);
        if (gap < 0.3) near++;
        if (gap < -0.03) deep++;
        low = Math.min(low, p.y);
      }
    }
    expect(looked).toBeGreaterThan(1500);
    expect(near).toBeGreaterThan(200);
    // They fly on by themselves for up to a second, while the car does what it likes
    // and nobody foresees how hard it lands
    expect(deep / near).toBeLessThan(state === 'jump' ? 0.05 : 0.02);
    expect(low).toBeGreaterThan(-0.01);
    expect(straws).toBeGreaterThan(1000);
    expect(strawDeep).toBeLessThan(0.04);
  }, 30000);
});

describe('sparks', () => {
  it('come from steel on stone, along the way it slides, with speeds and reaches of a grinder', () => {
    const { launch } = Ballistic.prototype, seen: { at: THREE.Vector3; v: THREE.Vector3; air: number; lives: number }[] = [];
    const spy = vi.spyOn(Ballistic.prototype, 'launch').mockImplementation(function (this: Ballistic, ...a: Parameters<typeof launch>) {
      seen.push({ at: a[0].clone(), v: a[1].clone(), air: a[3], lives: a[5] });
      return launch.apply(this, a);
    });
    const sparks = new Sparks(() => 0, 150), car = drive('quattro', 90);
    const wall = new Obstacle({ kind: 'box', half: new V(0.2, 0.5, 20) }, new V(1.2, 0.5, 0), { matter: 'stone' });
    const blow = { on: wall, work: 0, rub: 900, push: 40, at: new V(0.95, 0.6, 1).multiplyScalar(40), normal: new V(-40, 0, 0) };
    for (let i = 0; i < 40; i++) sparks.grind(blow, car, 1 / 60);
    expect(seen.length).toBeGreaterThan(60);
    expect(seen.every(({ at }) => at.x < 0.95 && Math.abs(at.y - 0.6) < 0.1 && Math.abs(at.z - 1) < 0.1)).toBe(true);
    for (const { v, air, lives } of seen) {
      // Off the wall and forwards, never faster than what tore them off, bar a little sideways
      expect(v.x).toBeLessThan(0);
      expect(v.z).toBeGreaterThan(0);
      expect(v.length()).toBeLessThan(25 * 1.15);
      expect(lives).toBeGreaterThan(0.15);
      expect(lives).toBeLessThan(1.3);
      // Showers of steel reach some metres, and 10 m at the very most
      expect((v.length() * (1 - Math.exp(-air * lives))) / air).toBeLessThan(18);
    }
    const reach = seen.map(({ v, air, lives }) => (v.length() * (1 - Math.exp(-air * lives))) / air).sort((a, b) => a - b);
    expect(reach[reach.length >> 1]).toBeGreaterThan(1.5);
    expect(reach[reach.length >> 1]).toBeLessThan(7);
    // Wood gives none, nor does anything that creeps
    const n = seen.length;
    sparks.grind({ ...blow, on: new Obstacle({ kind: 'box', half: new V(1, 1, 1) }, new V(), { matter: 'wood' }) }, car, 1 / 60);
    car.velocity.setLength(2);
    sparks.grind(blow, car, 1 / 60);
    expect(seen.length).toBe(n);
    spy.mockRestore();
  });

  it.each(IDS)('%s: a car that grinds along a wall throws them out between the two, not behind the wall and not through itself', (id) => {
    const wall = new Obstacle({ kind: 'box', half: new V(0.2, 0.5, 60) }, new V(1.45, 0.5, 50), { matter: 'stone' });
    const car = drive(id, 110, FLAT, new ObstacleSet([wall])), shape = new CarShape(car), sparks = new Sparks(() => 0, 150), c = new Contact();
    sparks.shape = shape;
    const { runs, uNow } = (sparks as unknown as { bits: { runs: { buffer: THREE.InstancedInterleavedBuffer; mesh: THREE.Mesh<THREE.InstancedBufferGeometry> }[]; uNow: { value: number } } }).bits;
    const at = new V(), v = new V(), p = new V();
    let looked = 0, behind = 0, deep = 0;
    for (let f = 0; f < 60; f++) {
      car.velocity.x = 1.5;
      car.velocity.z = 30;
      car.update(idle, 1 / 60);
      // Pushed against it all the time: it goes neither in nor away
      car.velocity.x = 0;
      shape.follow(car, 1 / 60);
      for (const b of car.blows) sparks.grind(b, car, 1 / 60);
      car.blows.length = 0;
      sparks.update(1 / 60);
      for (const { buffer, mesh } of runs) for (let i = 0; i < mesh.geometry.instanceCount; i++) {
        const o = i * 16, d = buffer.array, age = uNow.value - d[o + 3];
        if (age < 0 || age > Math.min(d[o + 14], d[o + 8])) continue;
        flownTo(at.set(d[o], d[o + 1], d[o + 2]), v.set(d[o + 4], d[o + 5], d[o + 6]), d[o + 7], age, p);
        looked++;
        if (p.x > 1.27 && p.y < 1) behind++;
        if (shape.near(p, c) < -0.03) deep++;
      }
    }
    expect(looked).toBeGreaterThan(600);
    expect(behind).toBeLessThan(looked * 0.01);
    expect(deep).toBeLessThan(looked * 0.03);
  });

  it('fly up behind a hub on the road but not in grass, and light up the place only while they burn', () => {
    const sparks = new Sparks(() => 0, 150), car = drive('a110', 60);
    car.wheels[2].scrape = 15;
    car.wheels[2].groundKind = 'grass';
    for (let i = 0; i < 30; i++) sparks.scrape(car, 1 / 60);
    expect(sparks.count).toBe(0);
    car.wheels[2].groundKind = 'asphalt';
    for (let i = 0; i < 30; i++) { sparks.scrape(car, 1 / 60); sparks.update(1 / 60); }
    expect(sparks.count).toBeGreaterThan(5);
    expect(CLIMATE.uArc.value.w).toBeLessThan(-0.1);
    for (let i = 0; i < 180; i++) sparks.update(1 / 60);
    expect(sparks.count).toBe(0);
    expect(CLIMATE.uArc.value.w).toBe(0);
  });
});

describe('what hangs on the wreck', () => {
  it('stubs of the suspension stay on the chassis where that is pushed in, and go with it where it is gone', () => {
    const car = drive('rb19', 0), { bodywork, spec } = car, drop = spec.cgHeight;
    const inner = [new V(0.19, 0.4, 1.4), new V(0.19, 0.3, -1.3)];
    const arms = new SuspensionArms(inner.map((at, i) => ({ wheel: i * 2, inner: at, outer: new V(-0.1, 0, 0), height: 0.02, chord: 0.04 })), new THREE.MeshBasicMaterial(), drop);
    arms.tie(bodywork);
    const hub = new THREE.Object3D(), p = arms.mesh.geometry.attributes.position, root = (i: number) => new V().fromBufferAttribute(p, i * 18 + 16);
    hub.position.set(0.8, -0.1, 1.4);
    arms.follow(0, hub, true);
    expect(root(0).distanceTo(new V(0.19, 0.4 - drop, 1.4))).toBeLessThan(1e-6);
    // Pushed back by a hand
    for (const n of bodywork.shellNodes) n.offset.set(0, 0, -0.15);
    bodywork.version++;
    arms.follow(0, hub, true);
    expect(root(0).distanceTo(new V(0.19, 0.4 - drop, 1.25))).toBeLessThan(1e-3);
    const stub = new V().fromBufferAttribute(p, 17).distanceTo(root(0));
    expect(stub).toBeGreaterThan(0.03);
    expect(stub).toBeLessThan(0.45);
    // And crushed to nothing: no sticks in the air
    for (const n of bodywork.shellNodes) n.offset.set(0, 0, -0.6);
    bodywork.version++;
    arms.follow(0, hub, true);
    expect(new V().fromBufferAttribute(p, 17).distanceTo(root(0))).toBeLessThan(0.001);
    // nor the end of one, cut off flat
    for (let i = 0; i < 16; i++) expect(new V().fromBufferAttribute(p, i).distanceTo(root(0))).toBeLessThan(0.001);
  });
});
