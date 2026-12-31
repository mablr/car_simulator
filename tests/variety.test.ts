import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { bend, FIXED, formOf, SHAPELY } from '../src/render/treeForm';
import { halfSize, KINDS, parkedCarFar, parkedCarOutline } from '../src/world/parkedCar';
import { Mesher } from '../src/world/city';
import { Terrain } from '../src/world/relief';
import { callThinner, Thin } from '../src/world/thin';

describe('the form of a tree', () => {
  const spots = Array.from({ length: 400 }, (_, i): [number, number] => [(i % 20) * 7.3 - 60, Math.floor(i / 20) * 6.1 - 40]);

  it('is the same at every visit and another one next door', () => {
    expect(formOf(12.3, -45.6)).toEqual(formOf(12.3, -45.6));
    expect(new Set(spots.map(([x, z]) => formOf(x, z).f.join())).size).toBe(spots.length);
  });

  it('leaves most limbs on, and never takes the top', () => {
    const lost = spots.map(([x, z]) => formOf(x, z).gone);
    const count = (n: number) => n.toString(2).replace(/0/g, '').length;
    expect(lost.every((n) => n < 4096)).toBe(true);
    const mean = lost.reduce((s, n) => s + count(n), 0) / lost.length;
    expect(mean).toBeGreaterThan(0.6);
    expect(mean).toBeLessThan(2.2);
    expect(lost.filter((n) => !n).length / lost.length).toBeGreaterThan(0.3);
  });

  it('keeps the foot where it is and the crown within reach', () => {
    for (const [x, z] of spots) {
      const form = formOf(x, z);
      const foot = bend(new THREE.Vector3(0.3, 0, 0.1), form, false);
      expect(foot.distanceTo(new THREE.Vector3(0.3, 0, 0.1))).toBeLessThan(1e-6);
      for (const a of [0, 1.5, 3, 4.5]) {
        const p = new THREE.Vector3(Math.cos(a) * 4, 9, Math.sin(a) * 4);
        const q = bend(p.clone(), form, true, SHAPELY);
        expect(q.distanceTo(p)).toBeLessThan(3.6);
        expect(bend(p.clone(), form, true, FIXED).y).toBe(9);
      }
    }
  });
});

it('draws a parked car down the street from a handful of faces, all looking outwards', () => {
  for (const kind of KINDS) {
    const g = parkedCarOutline(kind);
    expect(g.index!.count / 3).toBeLessThan(120);
    expect(g.index!.count).toBeLessThan((parkedCarFar(kind).index!.count) / 4);
    g.computeBoundingBox();
    const size = g.boundingBox!.getSize(new THREE.Vector3()), half = halfSize(kind);
    expect(Math.abs(size.z / 2 - half.z)).toBeLessThan(0.12);
    expect(Math.abs(size.y / 2 - half.y)).toBeLessThan(0.06);
    const [p, i] = [g.attributes.position, g.index!];
    const [a, b, c] = [0, 1, 2].map(() => new THREE.Vector3());
    let volume = 0;
    for (let k = 0; k < i.count; k += 3) {
      [a, b, c].forEach((v, n) => v.fromBufferAttribute(p, i.getX(k + n)));
      const middle = a.clone().add(b).add(c).divideScalar(3).setY(0);
      const n = b.sub(a).cross(c.sub(a));
      volume += n.length();
      n.normalize();
      // To its own side, to its own end, or up
      if (Math.abs(n.x) > 0.5) expect(n.x * middle.x).toBeGreaterThan(0);
      else if (Math.abs(n.z) > 0.6) expect(n.z * middle.z).toBeGreaterThan(0);
      else expect(n.y).toBeGreaterThan(0);
    }
    expect(volume).toBeGreaterThan(10);
  }
});

describe('where kinds of hillside meet', () => {
  // Pine floor, meadow and rock as the map of Fafe has them
  const palette = ['#3f4a2c', '#8f8a4e', '#a5a39d'];
  const n = 13;
  const tints = Array.from({ length: n * n }, (_, k) => Math.min(2, Math.floor((k % n) / 5) + (Math.floor(k / n) > 8 ? 1 : 0)));
  const terrain = new Terrain({ x0: 0, z0: 0, step: 6, columns: n, rows: n, heights: new Array(n * n).fill(20), tints, palette } as never);
  const build = (portugal: boolean) => {
    const group = new THREE.Group();
    const m = new Mesher();
    m.hills(terrain, () => false, undefined, undefined, portugal);
    m.build(((_: string) => new THREE.MeshStandardMaterial({ vertexColors: true })) as never, group);
    return group.children as THREE.Mesh[];
  };
  const area = (meshes: THREE.Mesh[], whole: boolean) => {
    let sum = 0;
    for (const { geometry: g } of meshes) {
      const p = g.attributes.position, bare = g.attributes.aBare, i = g.index!;
      for (let k = 0; k < i.count; k += 3) {
        const [a, b, c] = [0, 1, 2].map((o) => i.getX(k + o));
        if (whole && bare && [a, b, c].some((v) => bare.getX(v) > 0)) continue;
        sum += Math.abs((p.getX(b) - p.getX(a)) * (p.getZ(c) - p.getZ(a)) - (p.getX(c) - p.getX(a)) * (p.getZ(b) - p.getZ(a))) / 2;
      }
    }
    return sum;
  };

  it('leaves no hole: one of them covers every spot whole', () => {
    const all = area(build(false), false);
    const layers = build(true);
    expect(layers.length).toBe(3);
    expect(area(layers, true)).toBeCloseTo(all, 3);
    expect(area(layers, false)).toBeGreaterThan(all * 1.05);
    expect(layers.find((m) => m.name === 'city:pineFloor')!.geometry.attributes.aBare).toBeUndefined();
    // Corners and directions are untouched by the byte that rides along with them
    for (const m of layers) expect(m.geometry.attributes.normal.getY(0)).toBeCloseTo(1, 2);
  });
});

it('tells the thinning of hills where one kind of ground ends, even where nothing is tinted', () => {
  const sent: { color?: Float32Array }[] = [];
  const was = (globalThis as { Worker?: unknown }).Worker;
  (globalThis as { Worker?: unknown }).Worker = class { postMessage(task: { color?: Float32Array }) { sent.push(task); } terminate() {} };
  try {
    const geometry = new THREE.PlaneGeometry(100, 100, 40, 40);
    const { count } = geometry.attributes.position;
    geometry.setAttribute('aBare', new THREE.BufferAttribute(Float32Array.from({ length: count }, (_, i) => i % 2), 1));
    const thin = new Thin();
    thin.add(new THREE.Mesh(geometry), { x0: 0, x1: 100, z0: 0, z1: 100 }, true);
    thin.start(0, 0);
    expect(sent.length).toBe(1);
    // Far more than any step towards fewer triangles may be off
    expect(sent[0].color![3] - sent[0].color![0]).toBeGreaterThan(10);
  } finally {
    (globalThis as { Worker?: unknown }).Worker = was;
  }
});

it('sends the thinning worker home when a map has nothing to thin', () => {
  let working = 0;
  const was = (globalThis as { Worker?: unknown }).Worker;
  (globalThis as { Worker?: unknown }).Worker = class { constructor() { working++; } terminate() { working--; } };
  try {
    callThinner();
    callThinner();
    expect(working).toBe(1);
    new Thin().start(0, 0);
    expect(working).toBe(0);
  } finally {
    (globalThis as { Worker?: unknown }).Worker = was;
  }
});
