import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { type Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Post } from '../src/physics/post';
import { Vehicle } from '../src/physics/vehicle';
import { Arcs } from '../src/render/arcs';
import { CLIMATE } from '../src/render/climate';
import { Sparks } from '../src/render/debris';
import { Straw } from '../src/render/straw';
import { LampGlow, LampMap } from '../src/render/weathered';
import { type Break, Breakage } from '../src/world/breakage';
import type { FafeSceneryData } from '../src/world/fafeSceneryData';
import { grown } from '../src/world/scatter';
import { RallyScenery } from '../src/world/rallyScenery';

const EMPTY: FafeSceneryData = { turbines: [], boulders: [], gantries: [], signs: [], tapeRuns: [], barriers: [], structures: [], poleLines: [], scrub: [] };
const idle = { throttle: 0, brake: 0, steer: 0, handbrake: 0, clutch: 1 };

/** Send a car along z, `x` beside the middle of the road */
function drive(data: Partial<FafeSceneryData>, kmh: number, x = 0, seconds = 3) {
  const items: Obstacle[] = [];
  const obstacles = new ObstacleSet(items);
  const events: Break[] = [];
  const scenery = new RallyScenery({ groundAt: () => 0, addObstacle: (o) => items.push(o), obstacles, events }, { ...EMPTY, ...data });
  const car = new Vehicle(ALPINE_A110, FLAT, obstacles);
  for (let i = 0; i < 60; i++) car.update(idle as never, 1 / 60);
  car.position.x = x;
  const positions = () => scenery.group.children.flatMap((lod) => lod.children).flatMap((m) => [
    ...((m as THREE.InstancedMesh).instanceMatrix?.array ?? []), ...((m as THREE.Mesh).geometry?.attributes.position.array ?? [])]);
  const home = positions();
  car.velocity.set(0, 0, kmh / 3.6);
  for (let i = 0; i < 4; i++) (car as any).wheelSpeeds[i] = kmh / 3.6 / 0.33;
  for (let i = 0; i < seconds * 60; i++) {
    car.update(idle as never, 1 / 60);
    car.blows.length = 0;
    scenery.update(1 / 60, car.position, car.orientation, car.velocity);
  }
  return { scenery, obstacles, items, events, car, home, positions, kinds: events.map((e) => e.kind) };
}
const across = { color: 0 as const, points: [-4.5, 12, 4.5, 12] };

describe('stakes and tape beside the track', () => {
  it.each([40, 90, 160])('are knocked over wherever the car meets them, at %i km/h', (kmh) => {
    // The stakes of this run stand at -4.5, -1.5, 1.5 and 4.5
    for (const x of [1.5, 1.37, 1.1, 0.95, 0.82, 0.75, 2.1, 2.25]) {
      const told = grown.times, r = drive({ tapeRuns: [across] }, kmh, x, 1.5);
      // It may end up outside of the ball it stood in, and whoever has made a note of that has to know
      expect(grown.times).toBeGreaterThan(told);
      const stake = r.items.find((o) => Math.abs(o.position.x - 1.5) < 0.01)!;
      expect(stake.broken, `${x} m`).toBeTruthy();
      expect(r.kinds).toContain('wood');
      // It costs next to nothing
      expect(r.car.speed * 3.6).toBeGreaterThan(kmh * 0.6);
      expect(r.car.damage.wheels.every((w) => !w.lost && !w.punctured)).toBe(true);
    }
  });

  it('tape tears where the car goes through it, and comes down', () => {
    const r = drive({ tapeRuns: [across] }, 70, 0, 6);
    expect(r.items.every((o) => !o.broken)).toBe(true);
    expect(r.kinds.filter((k) => k === 'rip').length).toBe(1);
    const ribbon = (r.scenery as any).cordon.ribbons[1];
    const { at, cut } = ribbon.loose;
    for (const i of [cut, cut + 1]) expect(at[i * 3 + 1]).toBeLessThan(0.6);
    expect((r.scenery as any).cordon.live.length).toBe(0);
    expect(r.positions().every(Number.isFinite)).toBe(true);
  });

  it('stand again once the map starts over', () => {
    const r = drive({ tapeRuns: [across] }, 90, 1.3);
    r.obstacles.reset();
    r.scenery.reset();
    r.positions().forEach((v, i) => expect(v).toBeCloseTo(r.home[i], 4));
    expect(r.items.every((o) => !o.broken)).toBe(true);
  });
});

describe('thin things', () => {
  it.each([50, 110, 170])('signs and tents do not let a car through unharmed at %i km/h', (kmh) => {
    for (const x of [0, 0.41, 0.55, 0.68, 0.75]) {
      expect(drive({ signs: [[0, 12, 0, 3, 1]] }, kmh, x, 1).items[0].broken, `sign, ${x} m`).toBeTruthy();
      const tent = drive({ structures: [[1.72, 14, 0, 2, 1]] }, kmh, x, 1.5);
      expect(tent.items.slice(0, 4).every((o) => o.broken), `tent, ${x} m`).toBe(true);
    }
  });

  it('a tent folds up when a pole goes, and stands again', () => {
    const r = drive({ structures: [[1.72, 14, 0, 2, 1]] }, 70, 0, 4);
    const canopy = r.scenery.group.children.flatMap((l) => l.children).find((m) => m.name === 'fafe-rally-canopies') as THREE.Mesh;
    const { array } = canopy.geometry.attributes.position;
    let top = 0;
    for (let i = 1; i < array.length; i += 3) top = Math.max(top, array[i]);
    expect(top).toBeLessThan(0.7);
    r.obstacles.reset();
    r.scenery.reset();
    r.positions().forEach((v, i) => expect(v).toBeCloseTo(r.home[i], 4));
  });
});

describe('bales of straw', () => {
  const bale = { barriers: [[0, 14, 0, 0]] as FafeSceneryData['barriers'] };
  it('are pushed aside by a slow car', () => {
    const r = drive(bale, 18);
    expect(r.events.every((e) => e.kind !== 'straw' || e.size < 0.5)).toBe(true);
    expect(r.items[0].broken).toBeNull();
  });

  it('burst when hit hard, once, and come back', () => {
    const r = drive(bale, 80);
    expect(r.events.filter((e) => e.kind === 'straw' && e.size >= 0.5).length).toBe(1);
    expect(r.items[0].broken).toBeTruthy();
    r.obstacles.reset();
    r.scenery.reset();
    r.positions().forEach((v, i) => expect(v).toBeCloseTo(r.home[i], 4));
  });

  it('straw flies with the car, stays on the ground and never runs out of room', () => {
    const straw = new Straw(300, FLAT, () => 0, new ObstacleSet([]), false);
    const car = new Vehicle(ALPINE_A110, FLAT, new ObstacleSet([]));
    const s = straw as any;
    straw.burst(new THREE.Vector3(0, 0.4, 0), new THREE.Vector3(0, 0, 20), 1);
    const first = straw.lying;
    expect(first).toBeGreaterThan(50);
    let [ahead, wide] = [0, 0];
    for (let i = 0; i < first; i++) {
      ahead += s.rest[i * 3 + 2] / first;
      wide = Math.max(wide, Math.abs(s.rest[i * 3]));
      expect(s.rest[i * 3 + 1]).toBeGreaterThan(0);
      expect(s.rest[i * 3 + 1]).toBeLessThan(0.05);
      expect(s.way.getW(i)).toBeLessThan(14);
    }
    expect(ahead).toBeGreaterThan(1);
    expect(wide).toBeGreaterThan(2);
    for (let i = 0; i < 9; i++) straw.burst(new THREE.Vector3(0, 0.4, 0), new THREE.Vector3(0, 0, 20), 1);
    expect(straw.lying).toBe(300);
    straw.update(1 / 60, car);
    straw.clear();
    expect(straw.lying).toBe(0);
  });
});

describe('street lamps and arcs', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a lamp knocked down goes out for good, with an arc, until the map starts over', () => {
    // Nothing here is drawn: any canvas will do
    const context = new Proxy({}, { get: (_, key) => (key === 'createImageData' ? (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => context), set: () => true }) as any;
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    const obstacles = new ObstacleSet([]);
    const breakage = new Breakage(obstacles);
    const post = new Post(0.16, 4.3, new THREE.Vector3(), 45000, 110);
    const [iron, glass] = [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()];
    breakage.post(post, [{ geometry: new THREE.CylinderGeometry(0.05, 0.05, 4, 6, 8).translate(0, 2, 0), material: iron }, { geometry: new THREE.BoxGeometry(0.3, 0.4, 0.3).translate(0, 3.7, 0), material: glass, glass: true }], new THREE.Matrix4(), () => {}, 0);
    expect(breakage.shine).toEqual([1]);
    post.lean.set(0, 0, 1);
    post.broken = new THREE.Vector3(0, 0, 20);
    post.jolt = 90000;
    post.stirred = true;
    breakage.feed({ on: post, work: 1, rub: 0, push: 1, at: new THREE.Vector3(), normal: new THREE.Vector3() } as never);
    for (let i = 0; i < 60; i++) breakage.update(1 / 60);
    expect(breakage.shine).toEqual([0]);
    // Not at once: it flickers
    expect(breakage.relit.length).toBeGreaterThan(3);
    expect(breakage.events.filter((e) => e.kind === 'arc').length).toBe(2);
    breakage.relit.length = 0;
    breakage.reset();
    expect(breakage.shine).toEqual([1]);
    expect(breakage.relit).toEqual([0]);
  });

  it('the map of light loses that lamp and no other, and gets it back exactly', () => {
    const map = new LampMap([[0, 0], [25, 5], [300, 40]], () => 0, 256, 4);
    const { data } = CLIMATE.uLampMap.value!.image as { data: Uint16Array };
    const box = CLIMATE.uLampBox.value;
    const at = (x: number, z: number) => THREE.DataUtils.fromHalfFloat(data[(Math.floor((z - box.y) * box.w * 256) * 256 + Math.floor((x - box.x) * box.z * 256)) * 2]);
    const before = data.slice();
    const [near, other, far] = [at(0, 0), at(25, 5), at(300, 40)];
    map.dim(0, 0);
    expect(at(0, 0)).toBeLessThan(near * 0.1);
    expect(at(25, 5)).toBeGreaterThan(other * 0.9);
    expect(at(300, 40)).toBe(far);
    map.dim(1, 0);
    expect(at(0, 0)).toBe(0);
    map.dim(0, 1);
    map.dim(1, 1);
    expect(data.every((v, i) => Math.abs(v - before[i]) <= 1)).toBe(true);
  });

  it('the glow of a falling lamp stays with its lantern, and goes home with it', () => {
    const glow = new LampGlow([[0, 0], [25, 5]], () => 0, 4);
    const at = glow.mesh.geometry.attributes.aLamp;
    const lantern = new THREE.Vector3(0.5, 3.5, 0);
    glow.dim(0, 0.5, lantern);
    lantern.set(2, 1, 0.5);
    glow.update();
    expect([at.getX(0), at.getY(0), at.getZ(0)]).toEqual([2, 1, 0.5]);
    expect([at.getX(1), at.getY(1), at.getZ(1)]).toEqual([25, 4, 5]);
    glow.dim(0, 1);
    glow.update();
    expect([at.getX(0), at.getY(0), at.getZ(0)]).toEqual([0, 4, 0]);
  });

  it('arcs light up the place, die by themselves and leave nothing on', () => {
    const arcs = new Arcs(3, new Sparks(() => 0, 40));
    for (let i = 0; i < 5; i++) arcs.strike(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0.2, 0, 0), 1);
    let lit = 0;
    for (let i = 0; i < 90; i++) {
      arcs.update(1 / 60);
      if (CLIMATE.uArc.value.w > 0) lit++;
    }
    expect(lit).toBeGreaterThan(8);
    expect(CLIMATE.uArc.value.w).toBe(0);
    expect(arcs.mesh.visible).toBe(false);
    // Pulled too far apart, it goes out at once
    arcs.strike(new THREE.Vector3(), new THREE.Vector3(9, 0, 0), 1);
    arcs.update(1 / 60);
    expect(arcs.mesh.visible).toBe(false);
  });
});
