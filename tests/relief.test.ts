import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { Mesher } from '../src/world/city';
import { encode, readCity } from '../src/world/cityFile';
import { CityGround, cityWalls } from '../src/world/cityGround';
import { Decks, tighten } from '../src/world/decks';
import { type Relief, type Spot, Terrain } from '../src/world/relief';

const relief = (height: (x: number, z: number) => number, columns = 41, step = 2): Relief => ({
  x0: -40, z0: -40, step, columns, heights: Array.from({ length: columns * columns }, (_, k) => height(-40 + (k % columns) * step, -40 + Math.floor(k / columns) * step)),
  tints: Array(columns * columns).fill(0), palette: ['#55663a'],
});
const bumpy = (x: number, z: number) => (x < 0 ? x * 0.1 : Math.sin(x / 5) * 3 + Math.cos(z / 4) * 2);
const area = (p: Spot[]) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
const town = async (height: (x: number, z: number) => number, top = 20) => {
  const plain = {
    credit: '', start: { x: 0, z: 0, heading: 0 }, bounds: [-38, -38, 38, 38], relief: relief(height),
    surfaces: [{ k: 'asphalt', p: [[-10, -38, 10, -38, 10, 38, -10, 38]] }, { k: 'walk', p: [[10, -38, 20, -38, 20, 38, 10, 38]] }],
    buildings: [{ s: 'village', y0: top - 28, y1: top, p: [[-20, 10, 20, 10, 20, 20, -20, 20]] }],
  };
  return readCity(new File([JSON.stringify(plain)], 'hill.json'));
};
const idle = { throttle: 0, brake: 1, steer: 0, handbrake: 1, clutch: 0 };

describe('hills', () => {
  it('cut shapes into flat pieces that cover them exactly and lie on the ground', () => {
    const terrain = new Terrain(relief(bumpy));
    const shape: Spot[] = [[-31.3, -22.7], [27.9, -18.1], [12.2, 33.3]];
    let covered = 0;
    terrain.cut(shape, (p) => {
      covered += area(p);
      // Flat: the middle is level with the corners' average
      const mean = [0, 1].map((k) => p.reduce((s, q) => s + q[k], 0) / p.length);
      expect(terrain.at(mean[0], mean[1])).toBeCloseTo(p.reduce((s, q) => s + terrain.at(...q), 0) / p.length, 4);
    });
    expect(covered).toBeCloseTo(area(shape), 3);
  });

  it('leave no seams between pieces of different sizes, through which the sky would shine', () => {
    // Level on one side, bumpy on the other: large pieces beside small ones
    const terrain = new Terrain(relief((x, z) => (x < 3 ? 2 : 2 + 0.6 * Math.sin(x * 0.9) * Math.cos(z * 0.7))));
    const pieces: Spot[][] = [];
    terrain.cut([[-30, -30], [30, -30], [30, 30], [-30, 30]], (p) => pieces.push(p.map((q) => [...q] as Spot)));
    const corners = new Map<string, Spot>();
    for (const p of pieces) for (const q of p) corners.set(q.map((c) => Math.round(c * 1e3)).join(), q);
    let seams = 0;
    for (const p of pieces) p.forEach((a, k) => {
      const b = p[(k + 1) % p.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l < 1e-3) return;
      for (const q of corners.values()) {
        const along = ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / l;
        const off = Math.abs((q[0] - a[0]) * (b[1] - a[1]) - (q[1] - a[1]) * (b[0] - a[0])) / l;
        if (along < 1e-3 || along > l - 1e-3 || off > 1e-3) continue;
        seams++;
      }
    });
    expect(seams).toBe(0);
  });

  it('draw even slopes with fewer triangles', () => {
    const count = (h: (x: number, z: number) => number) => {
      let n = 0;
      new Terrain(relief(h)).cells(() => n++);
      return n;
    };
    expect(count((x) => x * 0.1)).toBe(200);
    expect(count(bumpy)).toBeGreaterThan(1500);
  });

  it('carry a car that stands square to the slope and holds on its brakes', async () => {
    const map = await town((_, z) => z * 0.12);
    const ground = new CityGround(map);
    const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet(cityWalls(map, ground)));
    car.reset(0, -10, 0);
    for (let i = 0; i < 120; i++) car.update(idle, 1 / 60);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    expect(car.position.z).toBeCloseTo(-10, 0);
    expect(car.position.y).toBeGreaterThan(-1.2 + 0.2);
    expect(car.position.y).toBeLessThan(-1.2 + 0.8);
  });

  it('do not count as kerbs, however steep', async () => {
    const map = await town((x) => x * 0.3);
    const ground = new CityGround(map);
    const car = new Vehicle(ALPINE_A110, ground);
    // Along the slope at speed, then over the kerb
    car.reset(0, -30, 0);
    car.velocity.set(0, 0, 20);
    for (let i = 0; i < 90; i++) car.update({ ...idle, brake: 0, handbrake: 0 }, 1 / 60);
    expect(car.damage.wheels.some((w) => w.punctured)).toBe(false);
    expect(ground.sample(15, 0).height - ground.hump(15, 0)).toBeCloseTo(0.1, 2);
  });

  it('put walls at the height of the street beside them', async () => {
    const map = await town((_, z) => z * 0.12 + 50, 70);
    const ground = new CityGround(map);
    const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet(cityWalls(map, ground)));
    car.reset(0, -5, 0);
    car.velocity.set(0, 1.8, 15);
    for (let i = 0; i < 90; i++) car.update({ ...idle, brake: 0, handbrake: 0 }, 1 / 60);
    expect(car.crash.peakG).toBeGreaterThan(3);
    expect(car.position.z).toBeLessThan(10);
  });

  it('survive packing', async () => {
    const map = await town(bumpy);
    const again = await readCity(new File([JSON.stringify(encode(map))], 'hill.json'));
    again.relief!.heights.forEach((h, i) => expect(Math.abs(h - map.relief!.heights[i])).toBeLessThan(0.006));
    expect(again.relief!.tints).toEqual(map.relief!.tints);
    expect(again.buildings[0].s).toBe('village');
  });
});

describe('joints between coarse and fine ground', () => {
  it('leave no gap: every edge is shared by two triangles, or lies on the rim', () => {
    const terrain = new Terrain(relief((x, z) => (x < 4 ? 0.02 * Math.sin(z) : bumpy(x, z))));
    const edges = new Map<string, number>();
    let area2 = 0;
    terrain.forEachTriangle((a, b, c, d, e, f) => {
      area2 += (e - a) * (d - b) - (c - a) * (f - b);
      for (const [p, q, r, s] of [[a, b, c, d], [c, d, e, f], [e, f, a, b]]) {
        const key = p < r || (p === r && q < s) ? `${p},${q},${r},${s}` : `${r},${s},${p},${q}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    });
    expect(area2).toBe(2 * 40 * 40);
    const loose = [...edges].filter(([key, n]) => { const [p, q, r, s] = key.split(',').map(Number); return n !== 2 && !((p === r && (p === 0 || p === 40)) || (q === s && (q === 0 || q === 40))); });
    expect(loose).toEqual([]);
  });
});

describe('bridges over a valley', () => {
  const valley = (z: number) => (Math.abs(z) < 12 ? -6 : Math.abs(z) < 18 ? -6 + Math.abs(z) - 12 : 0);
  const s = Array.from({ length: 57 }, (_, i) => i - 28);

  it('run level from bank to bank, and only where there is a gap', () => {
    const deck = tighten(s, s.map(valley))!;
    for (const h of deck.h) expect(h).toBeCloseTo(0, 6);
    expect(deck.gap[0]).toBeGreaterThan(-19.1);
    expect(deck.gap[1]).toBeLessThan(19.1);
    expect(tighten(s, s.map((v) => v * 0.1))).toBeNull();
  });

  it('carry whoever is on them and let others pass beneath, packed or not', async () => {
    const plain = await town((_, z) => valley(z));
    const map = { ...plain, buildings: [], decks: [{ p: [0, -22, 0, 22], h: [0, 0], w: 8, arches: 0, gap: [4, 40] as [number, number] }] };
    const again = await readCity(new File([JSON.stringify(encode(map))], 'bridge.json'));
    expect(again.decks).toEqual(map.decks);
    const ground = new CityGround(again);
    ground.decks!.follow(0, 1, 0);
    expect(ground.sample(0, 0).height).toBeCloseTo(0, 1);
    ground.decks!.follow(0, -5, 0);
    expect(ground.sample(0, 0).height).toBeCloseTo(-6, 1);
    expect(new Decks(map.decks).covers(9, 0)).toBe(false);
  });

  it('keep a car on the deck from one bank to the other', async () => {
    const plain = await town((_, z) => valley(z));
    const map = { ...plain, buildings: [], decks: [{ p: [0, -22, 0, 22], h: [0, 0], w: 8, arches: 0, gap: [4, 40] as [number, number] }] };
    const ground = new CityGround(map);
    const car = new Vehicle(ALPINE_A110, ground);
    car.reset(0, -28, 0);
    car.velocity.set(0, 0, 18);
    let low = Infinity;
    for (let i = 0; i < 170; i++) {
      ground.decks!.follow(car.position.x, car.position.y, car.position.z);
      car.update({ ...idle, brake: 0, handbrake: 0 }, 1 / 60);
      low = Math.min(low, car.position.y);
    }
    expect(car.position.z).toBeGreaterThan(5);
    expect(low).toBeGreaterThan(0.1);
  });
});

describe('walls', () => {
  it.each([
    ['a gable, pointed on the left', [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 0, 0]]],
    ['a gable, pointed on the right', [[0, 0, 0], [4, 0, 0], [4, 0, 0], [0, 2, 0]]],
    ['a plain front', [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]]],
  ] as [string, [number, number, number][]][])('face outwards: %s', (_, corners) => {
    const m = new Mesher();
    m.quad('render', corners, [0, 0, 1, 0, 1, 1, 0, 1], new THREE.Color(1, 1, 1));
    const group = new THREE.Group();
    m.build((() => new THREE.MeshStandardMaterial()) as never, group, [-10, -10, 10, 10], []);
    const normals: number[][] = [];
    group.traverse((o) => { const n = (o as THREE.Mesh).geometry?.attributes.normal; if (n) for (let i = 0; i < n.count; i++) normals.push([n.getX(i), n.getY(i), n.getZ(i)]); });
    expect(normals.length).toBeGreaterThan(2);
    for (const n of normals) expect(n[2]).toBeCloseTo(1, 1);
  });

  it('are painted before what they hide, as are roads and hills; what has holes, or lies flat, is not', () => {
    const m = new Mesher(), white = new THREE.Color(1, 1, 1), group = new THREE.Group(), ragged = new THREE.MeshStandardMaterial();
    for (const kind of ['render', 'asphalt', 'field', 'walk', 'paint', 'mountainMeadow'] as const) m.quad(kind, [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]], [0, 0, 1, 0, 1, 1, 0, 1], white);
    ragged.userData.ragged = true;
    m.build(((kind: string) => (kind === 'mountainMeadow' ? ragged : new THREE.MeshStandardMaterial({ transparent: kind === 'paint' }))) as never, group, [-10, -10, 10, 10], []);
    expect(group.children.filter((o) => o.userData.hides).map((o) => o.name).sort()).toEqual(['city:asphalt', 'city:field', 'city:render']);
  });
});
