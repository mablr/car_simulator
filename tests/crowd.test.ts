import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Birds } from '../src/render/birds';
import { place } from '../src/render/place';
import { Crowd } from '../src/world/crowd';
import { halfSize, KINDS, parkedCar, parkedCarFar } from '../src/world/parkedCar';
import { railing, railingFar } from '../src/world/railing';
import { still } from '../src/world/scatter';

/** Where one has been put */
const crowdAt = (crowd: Crowd, index: number) => (crowd as unknown as { ones: { at: THREE.Matrix4 }[] }).ones[index].at;

describe('things drawn in the detail that shows', () => {
  const material = new THREE.MeshBasicMaterial();
  const at = (x: number, z: number) => new THREE.Matrix4().setPosition(x, 0, z);
  const spots = [[5, 5], [40, 5], [200, 5], [2000, 5]];
  const make = () => new Crowd(
    [10, 100, 500].map((upTo, i) => ({ upTo, pieces: [{ geometry: new THREE.BoxGeometry(1 + i, 1, 1), material, casts: i < 2, tinted: true, marked: 'aMark' }] })),
    spots.map(([x, z], i) => ({ at: at(x, z), color: new THREE.Color(i / 4, 0, 0) })),
  );
  /** Where each one is drawn, by the width of its box, as three.js would */
  const drawn = (crowd: Crowd) => {
    const found: string[] = [];
    const m = new THREE.Matrix4(), c = new THREE.Color();
    for (const mesh of crowd.group.children as THREE.InstancedMesh[]) for (let i = 0; mesh.visible && i < mesh.count; i++) {
      mesh.getMatrixAt(i, m);
      mesh.getColorAt(i, c);
      const { parameters, attributes } = mesh.geometry as THREE.BoxGeometry;
      const wide = parameters?.width ?? attributes.position.getX(0) * 2;
      found.push(`${m.elements[12]} as ${wide} red ${c.r} mark ${attributes.aMark.getX(i)}`);
    }
    return found.sort();
  };

  it('gives each one its form by distance, with its own colour and mark', () => {
    const crowd = make();
    crowd.look(0, 0);
    expect(drawn(crowd)).toEqual(['200 as 3 red 0.5 mark 0', '40 as 2 red 0.25 mark 0', '5 as 1 red 0 mark 0']);
    crowd.mark(1, 0.5);
    crowd.look(38, 0);
    expect(drawn(crowd)).toEqual(['200 as 3 red 0.5 mark 0', '40 as 1 red 0.25 mark 0.5', '5 as 2 red 0 mark 0']);
  });

  it('sends no more places to the graphics card than are drawn', () => {
    const crowd = make();
    crowd.look(0, 0);
    let some = 0;
    for (const mesh of crowd.group.children as THREE.InstancedMesh[]) {
      if (!mesh.count) continue;
      some++;
      expect(mesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: mesh.count * 16 }]);
      expect(mesh.instanceColor!.updateRanges).toEqual([{ start: 0, count: mesh.count * 3 }]);
    }
    expect(some).toBe(3);
  });

  it('writes down and sends only those that are no longer where they were', () => {
    const crowd = make(), meshes = crowd.group.children as THREE.InstancedMesh[];
    crowd.look(0, 0);
    const sent = () => meshes.map((m) => m.instanceMatrix.updateRanges.map((r) => [r.start / 16, r.count / 16]));
    const asDrawn = () => { for (const m of meshes) for (const a of [m.instanceMatrix, m.instanceColor!, m.geometry.attributes.aMark as THREE.InstancedBufferAttribute]) a.clearUpdateRanges(); };
    asDrawn();
    const before = meshes.map((m) => m.instanceMatrix.version);
    // From 5 m to 11 m: the first goes over to the second level, behind the one that is there
    crowd.look(-5, 0);
    expect(sent().filter((r) => r.length)).toEqual([[[1, 1]]]);
    expect(meshes.filter((m, i) => m.instanceMatrix.version !== before[i])).toHaveLength(1);
    asDrawn();
    // Nobody has gone anywhere
    crowd.look(-6, 0);
    expect(sent().flat()).toEqual([]);
    // What has not been sent yet is not forgotten when more comes along behind it
    crowd.mark(0, 0.25);
    crowd.mark(1, 0.5);
    expect(sent().filter((r) => r.length)).toEqual([[[0, 2]]]);
    // However it got there, it is the same picture
    const other = make();
    other.mark(0, 0.25);
    other.mark(1, 0.5);
    other.look(-6, 0);
    expect(drawn(crowd)).toEqual(drawn(other));
    for (const x of [30, 90, 250, 60, -3, 900, 12]) {
      crowd.look(x, 0);
      other.show(2, x !== 250);
      crowd.show(2, x !== 250);
      other.look(x + 3000, 0);
      other.look(x, 0);
      expect(drawn(crowd), String(x)).toEqual(drawn(other));
    }
  });

  it('lets the last one in a list take the place of whoever leaves it, and sends far stretches apart', () => {
    const many = Array.from({ length: 60 }, (_, i) => [i * 6, 0]), box = new THREE.BoxGeometry(1, 1, 1);
    const crowd = new Crowd([{ upTo: 100, pieces: [{ geometry: box, material }] }, { upTo: 900, pieces: [{ geometry: box.clone(), material }] }], many.map(([x, z]) => ({ at: at(x, z) })));
    const [near, far] = crowd.group.children as THREE.InstancedMesh[], m = new THREE.Matrix4();
    const where = () => [near, far].flatMap((mesh) => Array.from({ length: mesh.count }, (_, i) => { mesh.getMatrixAt(i, m); return m.elements[12]; })).sort((a, b) => a - b);
    // So few corners need no squares
    expect(crowd.group.children).toHaveLength(2);
    for (let x = 0; x < 360; x += 2) {
      for (const mesh of [near, far]) mesh.instanceMatrix.clearUpdateRanges();
      crowd.look(x, 0);
      expect(where()).toEqual(many.map(([v]) => v));
      if (x) expect(near.instanceMatrix.updateRanges.concat(far.instanceMatrix.updateRanges).reduce((n, r) => n + r.count / 16, 0)).toBeLessThanOrEqual(4);
    }
    // Not sent for long: it does not become a list of its own
    for (let x = 0; x < 360; x += 2) crowd.look(x, 0);
    expect(near.instanceMatrix.updateRanges.length).toBeLessThanOrEqual(6);
  });

  it('writes places down itself: the way three.js has for it is slow once it has seen many kinds of lists', () => {
    const m = new THREE.Matrix4().set(...Array.from({ length: 16 }, (_, i) => i * 1.1 - 7) as Parameters<THREE.Matrix4['set']>), a = new THREE.InstancedBufferAttribute(new Float32Array(48), 16);
    place(a, 1, m);
    expect([...a.array]).toEqual([...new Float32Array([...Array(16).fill(0), ...m.elements, ...Array(16).fill(0)])]);
    const { toArray } = THREE.Matrix4.prototype, crowd = make();
    const birds = new Birds(12, { heightAt: () => 0, square: () => true, sea: false, country: true });
    let slow = 0;
    THREE.Matrix4.prototype.toArray = function (this: THREE.Matrix4, ...to: []) { slow++; return toArray.apply(this, to); } as typeof toArray;
    try {
      crowd.look(0, 0);
      crowd.look(38, 0);
      crowd.move(0, at(6, 5));
      for (let i = 0; i < 5; i++) birds.update(1 / 60, new THREE.Vector3(), new THREE.Vector3(0, 0, 20));
    } finally { THREE.Matrix4.prototype.toArray = toArray; }
    expect(slow).toBe(0);
    expect(birds.mesh.instanceMatrix.array.some((v) => v !== 0)).toBe(true);
  });

  it('takes one away and puts it back, near or far', () => {
    const crowd = make();
    crowd.look(0, 0);
    const before = drawn(crowd);
    crowd.show(0, false);
    expect(drawn(crowd)).toHaveLength(2);
    crowd.look(3000, 3000);
    expect(drawn(crowd)).toHaveLength(0);
    crowd.show(0, true);
    expect(drawn(crowd)).toHaveLength(0);
    crowd.look(0, 0);
    expect(drawn(crowd)).toEqual(before);
  });

  it('follows what is pushed about, and still knows where it can be seen', () => {
    const crowd = make();
    crowd.look(0, 0);
    crowd.move(0, at(-30, 5));
    expect(drawn(crowd)).toContain('-30 as 1 red 0 mark 0');
    const { boundingSphere } = crowd.group.children[0] as THREE.InstancedMesh;
    expect(boundingSphere!.containsPoint(new THREE.Vector3(-31, 0, 5))).toBe(true);
    crowd.look(0, 1);
    crowd.look(0, 8);
    expect(drawn(crowd)).toContain('-30 as 2 red 0 mark 0');
    // Back to a form it had before it was pushed on, or marked, in another one
    crowd.move(0, at(-31, 5));
    crowd.look(-30, 5);
    expect(drawn(crowd)).toContain('-31 as 1 red 0 mark 0');
    crowd.look(0, 8);
    crowd.mark(0, 0.5);
    crowd.look(-30, 5);
    expect(drawn(crowd)).toContain('-31 as 1 red 0 mark 0.5');
  });

  it('has everything that is drawn on the graphics chip, and sends little of the rest', () => {
    let seed = 5;
    const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const many = Array.from({ length: 60 }, (_, i) => ({ at: at(chance() * 300, chance() * 300), color: new THREE.Color(i / 60, 0, 0) }));
    const crowd = new Crowd([60, 150, 500].map((upTo) => ({ upTo, pieces: [{ geometry: new THREE.BoxGeometry(), material, tinted: true, marked: 'aMark' }] })), many);
    const chip = new Map<THREE.InstancedBufferAttribute, THREE.TypedArray>(), all = [0, 1, 2].map(() => new Set<string>());
    let sent = 0, x = 0;
    for (let n = 0; n < 900; n++) {
      crowd.look((x += 0.5) % 420, 150);
      const i = Math.floor(chance() * 60);
      if (n % 9 === 0) crowd.show(i, chance() > 0.4);
      if (n % 31 === 0) crowd.mark(i, chance());
      if (n % 50 < 4) crowd.move(n % 7, at(chance() * 300, chance() * 300));
      // Now and then nobody looks that way
      if (n % 100 < 30) continue;
      let shown = 0;
      (crowd.group.children as THREE.InstancedMesh[]).forEach((mesh, level) => {
        if (!mesh.visible) return;
        for (const a of [mesh.instanceMatrix, mesh.instanceColor!, mesh.geometry.attributes.aMark as THREE.InstancedBufferAttribute]) {
          if (!chip.has(a)) chip.set(a, a.array.slice());
          const there = chip.get(a)!;
          for (const { start, count } of a.updateRanges) { there.set(a.array.subarray(start, start + count), start); sent += count; }
          a.clearUpdateRanges();
          const drawn = mesh.count * a.itemSize;
          expect(there.subarray(0, drawn)).toEqual(a.array.subarray(0, drawn));
        }
        shown += mesh.count;
        for (let k = 0; k < mesh.count; k++) all[level].add(`${mesh.instanceColor!.getX(k)}`);
      });
      const there = new Set((crowd.group.children as THREE.InstancedMesh[]).flatMap((m) => (m.visible ? Array.from({ length: m.count }, (_, k) => m.instanceColor!.getX(k)) : [])));
      expect(there.size).toBe(shown);
      // Each with its own colour, where it was put and with its own mark
      for (const m of crowd.group.children as THREE.InstancedMesh[]) for (let k = 0; m.visible && k < m.count; k++) {
        const own = Math.round(m.instanceColor!.getX(k) * 60);
        expect(m.instanceMatrix.array[k * 16 + 12]).toBe(Math.fround(crowdAt(crowd, own).elements[12]));
        expect((m.geometry.attributes.aMark as THREE.InstancedBufferAttribute).getX(k)).toBe(Math.fround(crowd.marked(own)));
      }
    }
    expect(all.every((l) => l.size > 9)).toBe(true);
    expect(sent / 630).toBeLessThan(60 * 20 * 0.25);
  });

  it('leaves alone what stands still, and follows what moves among it', () => {
    const scene = still(new THREE.Scene()), crowd = make(), one = new THREE.Mesh(), { multiplyMatrices } = THREE.Matrix4.prototype;
    crowd.group.add(one);
    scene.add(crowd.group);
    scene.updateMatrixWorld();
    let many = 0;
    THREE.Matrix4.prototype.multiplyMatrices = function (a, b) { many++; return multiplyMatrices.call(this, a, b); };
    try {
      one.position.x = 7;
      scene.updateMatrixWorld();
    } finally { THREE.Matrix4.prototype.multiplyMatrices = multiplyMatrices; }
    expect(many).toBe(1);
    expect(one.matrixWorld.elements[12]).toBe(7);
  });

  it('keeps the outline of the simpler forms', () => {
    const size = (g: THREE.BufferGeometry) => { g.computeBoundingBox(); return g.boundingBox!.getSize(new THREE.Vector3()); };
    for (const kind of KINDS) {
      const [close, near, far] = [parkedCar(kind, 2), parkedCar(kind, 1), parkedCarFar(kind)];
      for (const part of ['paint', 'glass', 'trim'] as const) expect(size(close[part]).distanceTo(size(near[part])), `${kind} ${part}`).toBeLessThan(0.1);
      const outline = size(close.trim.clone()).max(size(close.paint));
      expect(Math.hypot(size(far).z - outline.z, size(far).y - outline.y), kind).toBeLessThan(0.12);
      // What is seen is what is hit
      expect(Math.abs(size(close.paint).z - halfSize(kind).z * 2), kind).toBeLessThan(0.2);
      const triangles = (...of: THREE.BufferGeometry[]) => of.reduce((n, g) => n + g.index!.count / 3, 0);
      expect(triangles(close.paint, close.glass, close.trim), kind).toBeLessThan(6500);
      expect(triangles(near.paint, near.glass, near.trim), kind).toBeLessThan(2500);
      expect(triangles(far), kind).toBeLessThan(640);
    }
    expect(size(railing(2)).distanceTo(size(railingFar(2)))).toBeLessThan(0.01);
    expect(railingFar(2).attributes.position.count).toBeLessThan(railing(2).attributes.position.count * 0.6);
  });
});
