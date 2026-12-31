import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Audience, type Seat } from '../src/world/spectators';

const seat = (x: number, z: number, more: Partial<Seat> = {}): Seat => ({ x, y: 1, z, yaw: 0.2, dry: false, party: Math.floor(x / 2), ...more });
const row = (z: number, n = 400, more: Partial<Seat> = {}) => Array.from({ length: n }, (_, i) => seat(i * 0.55, z, more));
const meshes = (a: Audience) => a.group.children as THREE.InstancedMesh[];
const looks = (m: THREE.InstancedMesh, name: string) => Array.from({ length: m.count }, (_, i) => new THREE.Vector4().fromBufferAttribute(m.geometry.attributes[name] as THREE.BufferAttribute, i));

describe('people in the stands', () => {
  it('draws each stand once, with two triangles a person', () => {
    const a = new Audience([row(0), row(900), []], 600);
    expect(meshes(a)).toHaveLength(2);
    for (const m of meshes(a)) {
      expect(m.count).toBe(400);
      expect(m.geometry.index!.count).toBe(6);
    }
    a.dispose();
  });

  it('leaves out stands that are too far off, and does nothing else as the car moves', () => {
    const a = new Audience([row(0), row(900)], 600);
    const [near, far] = meshes(a);
    const before = [near.instanceMatrix.version, far.instanceMatrix.version];
    a.look(100, 0);
    expect([near.visible, far.visible]).toEqual([true, false]);
    a.look(100, 900);
    expect([near.visible, far.visible]).toEqual([false, true]);
    expect([near.instanceMatrix.version, far.instanceMatrix.version]).toEqual(before);
    a.dispose();
  });

  it('keeps whoever stands up with their arms in the air within its bounds', () => {
    const a = new Audience([row(0)], 600);
    const { center, radius } = meshes(a)[0].boundingSphere!;
    for (const x of [0, 399 * 0.55]) expect(new THREE.Vector3(x, 3.2, 0.3).distanceTo(center)).toBeLessThan(radius);
    a.dispose();
  });

  it('seats the same people every time, and no two rows alike', () => {
    const [a, b] = [new Audience([row(0), row(9)], 600), new Audience([row(0), row(9)], 600)];
    const all = (m: THREE.InstancedMesh) => ['aCloth', 'aHead', 'aLegs', 'aMood'].map((n) => [...m.geometry.attributes[n].array]);
    expect(all(meshes(a)[0])).toEqual(all(meshes(b)[0]));
    expect(all(meshes(a)[0])).not.toEqual(all(meshes(a)[1]));
    a.dispose();
    b.dispose();
  });

  it('shows only people who are in the picture, mostly in dark and quiet clothes', () => {
    const a = new Audience([row(0, 3000)], 600);
    const [m] = meshes(a);
    for (const v of looks(m, 'aHead')) expect(v.w).toBeLessThan(17);
    for (const v of looks(m, 'aLegs')) expect(v.w >= 20 && v.w < 27).toBe(true);
    expect(new Set(looks(m, 'aHead').map((v) => v.w)).size).toBe(17);
    const loud = looks(m, 'aCloth').filter((v) => Math.max(v.x, v.y, v.z) - Math.min(v.x, v.y, v.z) > 110).length / m.count;
    expect(loud).toBeGreaterThan(0.08);
    expect(loud).toBeLessThan(0.4);
    a.dispose();
  });

  it('hardly ever seats two of a kind side by side, and nobody changes from hat to hair or grows as they get up', () => {
    const a = new Audience([row(0, 3000)], 600);
    const [m] = meshes(a);
    const [sit, stand, mood] = ['aHead', 'aLegs', 'aMood'].map((n) => looks(m, n));
    for (const of of [sit, stand]) expect(of.filter((v, i) => i > 0 && v.w === of[i - 1].w).length / m.count).toBeLessThan(0.02);
    const bareheaded = [0, 2, 3, 4, 9, 13, 15, 16];
    sit.forEach((v, i) => expect([21, 22, 24].includes(stand[i].w)).toBe(bareheaded.includes(v.w)));
    sit.forEach((v, i) => { if (v.w === 11) expect(mood[i].y).toBe(255); });
    a.dispose();
  });

  it('puts capes and umbrellas in the open, and hardly any under a roof', () => {
    const a = new Audience([row(0, 3000), row(0, 3000, { dry: true })], 600);
    const [open, roofed] = meshes(a).map((m) => looks(m, 'aMood').map((v) => v.z));
    const share = (of: number[], is: (v: number) => boolean) => of.filter(is).length / of.length;
    expect(share(open, (v) => v > 0)).toBeGreaterThan(0.75);
    expect(share(open, (v) => v > 3)).toBeGreaterThan(0.15);
    expect(share(roofed, (v) => v > 0)).toBeLessThan(0.2);
    expect(share(roofed, (v) => v > 3)).toBe(0);
    a.dispose();
  });

  it('shows the legs of those with nobody before them, and changes nothing else about them', () => {
    const [a, b] = [new Audience([row(0)], 600), new Audience([row(0, 400, { clear: true })], 600)];
    const [hidden, clear] = [a, b].map((x) => looks(meshes(x)[0], 'aMood'));
    expect(hidden.every((v) => v.z < 8)).toBe(true);
    expect(clear.map((v) => v.z - 8)).toEqual(hidden.map((v) => v.z));
    a.dispose();
    b.dispose();
  });
});
