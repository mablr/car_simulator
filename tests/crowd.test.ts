import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Crowd } from '../src/world/crowd';
import { halfSize, KINDS, parkedCar, parkedCarFar } from '../src/world/parkedCar';
import { railing, railingFar } from '../src/world/railing';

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
