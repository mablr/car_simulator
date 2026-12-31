import * as THREE from 'three';
import { expect, it } from 'vitest';
import { chance } from '../src/random';
import { Strewn, STREWN_SIZE } from '../src/world/strewn';

it('draws the small things around the car, all of them and no others, where they lie', () => {
  const things: number[] = [];
  for (let i = 0; i < 4000; i++) things.push(chance(i, 1) * 600 - 300, chance(i, 2), chance(i, 3) * 600 - 300, chance(i, 4) * 6, 0.1, 0.2, 0.3, chance(i, 5), 0.5, 0.25);
  // A heap on either side of an empty square
  for (let i = 0; i < 500; i++) things.push(i % 2 ? 999 : 1041, 0, 1020, 0, 1, 1, 1, 1, 1, 1);
  const reach = 40, strewn = new Strewn(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), things, reach);
  const { mesh } = strewn;
  const m = new THREE.Matrix4(), want = new THREE.Matrix4(), c = new THREE.Color(), p = new THREE.Vector3();
  for (const [x, z] of [[0, 0], [-250, 130], [299, -299], [1020, 1020], [5000, 0]]) {
    strewn.look(x, z);
    const near = things.map((_, k) => k).filter((k) => k % STREWN_SIZE === 0 && Math.hypot(things[k] - x, things[k + 2] - z) <= reach);
    const count = near.length;
    expect(mesh.count).toBe(count);
    expect(mesh.count).toBeLessThanOrEqual(mesh.instanceMatrix.count);
    expect(mesh.visible).toBe(count > 0);
    if (x > 900 || !count) continue;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      mesh.getColorAt(i, c);
      p.setFromMatrixPosition(m);
      const k = near.find((n) => Math.abs(things[n] - p.x) < 1e-4 && Math.abs(things[n + 2] - p.z) < 1e-4)!;
      want.makeRotationY(things[k + 3]).scale(new THREE.Vector3(...things.slice(k + 4, k + 7))).setPosition(...things.slice(k, k + 3) as [number, number, number]);
      m.elements.forEach((e, n) => expect(e).toBeCloseTo(want.elements[n], 4));
      expect(c.r).toBeCloseTo(things[k + 7], 5);
    }
  }
  strewn.look(1020, 1020);
  expect(mesh.count).toBe(500);
});
