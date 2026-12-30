import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Ballistic } from '../src/render/ballistic';
import { Spray } from '../src/render/spray';
import { createSoil, soilAt } from '../src/render/soil';
import { FLAT } from '../src/physics/ground';

type Run = THREE.Mesh<THREE.InstancedBufferGeometry>;
const record = (b: Ballistic, i: number) => {
  const { attributes } = (b.group.children[0] as Run).geometry;
  const read = (name: string) => [0, 1, 2, 3].map((c) => attributes[name].getComponent(i, c));
  return { from: read('aFrom'), go: read('aGo'), land: read('aLand'), look: read('aLook') };
};
const throwOne = (b: Ballistic, v: THREE.Vector3, at = new THREE.Vector3(0, 0.3, 0)) => b.launch(at, v, 0.02, 0.4, 0.3, 20);

describe('things thrown up', () => {
  it('land where the ground is, whatever its shape', () => {
    // A bank that climbs, and a drop
    for (const heightAt of [(x: number) => 0.25 * Math.max(0, x - 1), (x: number) => (x > 1.5 ? -2 : 0)]) {
      const b = new Ballistic(64, heightAt, 'stones');
      const v = new THREE.Vector3(6, 4, 1);
      throwOne(b, v);
      const { from, go, land } = record(b, 0);
      // The same flight, a thousandth of a second at a time
      const p = new THREE.Vector3(from[0], from[1], from[2]), w = new THREE.Vector3(go[0], go[1], go[2]);
      let t = 0;
      for (; t < 5 && (t < 0.01 || p.y > heightAt(p.x) + 0.0084); t += 1e-3) {
        w.y -= 9.81e-3;
        w.multiplyScalar(1 - go[3] * 1e-3);
        p.addScaledVector(w, 1e-3);
      }
      expect(Math.abs(land[0] - t)).toBeLessThan(0.04);
    }
  });

  it('come to lie on a hillside, not above or below it', () => {
    for (const slope of [-0.4, -0.15, -0.05, 0.05, 0.15, 0.3]) for (const fast of [4, 14, 26]) {
      const b = new Ballistic(64, (x) => slope * x, 'stones');
      b.launch(new THREE.Vector3(0, 0.1, 0), new THREE.Vector3(fast, 3, 0), 0.02, 0.25, 0.3, 20);
      const { from, go, land: [t] } = record(b, 0), left = Math.exp(-go[3] * t), fall = -9.81 / go[3];
      const x = (go[0] * (1 - left)) / go[3], y = from[1] + fall * t + ((go[1] - fall) * (1 - left)) / go[3];
      expect(Math.abs(y - slope * x)).toBeLessThan(0.03);
    }
  });

  it('are never taken out of the air for another', () => {
    const b = new Ballistic(64, () => 0, 'stones');
    const up = new THREE.Vector3(0, 8, 0);
    let thrown = 0;
    for (let i = 0; i < 100; i++) if (throwOne(b, up)) thrown++;
    expect(thrown).toBe(64);
    expect(b.airborne).toBe(64);
    const first = record(b, 0).look[1];
    b.update(0.5);
    expect(throwOne(b, up)).toBe(false);
    expect(record(b, 0).look[1]).toBe(first);
    // Once down, they make room
    b.update(1.5);
    expect(b.airborne).toBe(0);
    expect(throwOne(b, up)).toBe(true);
  });

  it('are uploaded once, and then cost nothing', () => {
    const b = new Ballistic(64, () => 0, 'stones');
    const run = b.group.children[0] as Run;
    const { data } = run.geometry.attributes.aFrom as THREE.InterleavedBufferAttribute;
    for (let i = 0; i < 5; i++) throwOne(b, new THREE.Vector3(1, 2, 0));
    b.update(0.016);
    expect(data.version).toBe(1);
    expect(data.updateRanges).toEqual([{ start: 0, count: 80 }]);
    for (let i = 0; i < 100; i++) b.update(0.016);
    expect(data.version).toBe(1);
    expect(run.visible).toBe(true);
    // Gone in the end
    for (let i = 0; i < 1300; i++) b.update(0.016);
    expect(run.visible).toBe(false);
    expect(b.lively).toBe(false);
  });

  it('lie within the ball that decides whether they are drawn', () => {
    const b = new Ballistic(64, () => 0, 'stones');
    for (let i = 0; i < 64; i++) throwOne(b, new THREE.Vector3(Math.sin(i) * 9, 1 + (i % 7), Math.cos(i) * 9));
    const ball = (b.group.children[0] as Run).geometry.boundingSphere!;
    for (let i = 0; i < 64; i++) {
      const { from, go, land } = record(b, i);
      const far = (1 - Math.exp(-go[3] * land[0])) / go[3];
      expect(ball.containsPoint(new THREE.Vector3(from[0] + go[0] * far, 0, from[2] + go[2] * far))).toBe(true);
    }
  });

  it('lie within it after their last hop too, however fast they came down', () => {
    // Down a slope, where they hop furthest. The same steps as in the shader
    const slope = -0.4;
    const b = new Ballistic(64, (x) => slope * x, 'stones');
    b.launch(new THREE.Vector3(0, 0.2, 0), new THREE.Vector3(26, 5, 0), 0.02, 0.2, 0.44, 20);
    const ball = (b.group.children[0] as Run).geometry.boundingSphere!;
    const { from, go, land: [t, slopeX, slopeZ, bounce] } = record(b, 0);
    const left = Math.exp(-go[3] * t), fall = -9.81 / go[3];
    const p = new THREE.Vector3(from[0] + (go[0] * (1 - left)) / go[3], from[1] + fall * t + ((go[1] - fall) * (1 - left)) / go[3], 0);
    const v = new THREE.Vector3(go[0] * left, fall + (go[1] - fall) * left, 0), n = new THREE.Vector3(-slopeX, 1, -slopeZ).normalize();
    let up = -v.dot(n);
    const along = v.clone().addScaledVector(n, up);
    for (let hop = 0; hop < 3; hop++) {
      up *= bounce;
      along.multiplyScalar(0.62);
      const q = (2 * up) / 9.81;
      expect(ball.containsPoint(p.clone().addScaledVector(along, q / 2).addScaledVector(n, (up * up) / 19.62))).toBe(true);
      p.addScaledVector(along, q);
    }
    p.addScaledVector(along, 1 / 7);
    expect(p.y).toBeCloseTo(slope * p.x, 1);
    expect(ball.containsPoint(p)).toBe(true);
  });

  it('do not pile up things to send while nobody looks', () => {
    const b = new Ballistic(64, () => 0, 'stones');
    const { data } = (b.group.children[0] as Run).geometry.attributes.aFrom as THREE.InterleavedBufferAttribute;
    let thrown = 0;
    for (let i = 0; i < 4000; i++) { if (throwOne(b, new THREE.Vector3(1, 0.5, 0))) thrown++; b.update(0.016); }
    expect(thrown).toBeGreaterThan(500);
    expect(data.updateRanges.length).toBeLessThanOrEqual(16);
  });
});

describe('soil', () => {
  const relief = { x0: 0, z0: 0, step: 10, columns: 2, heights: [0, 0, 0, 0], tints: [0, 1, 0, 1], palette: ['#e2d2a4', '#4c6b2f'] };
  const ground = { ...FLAT, terrain: { relief } } as unknown as Parameters<typeof soilAt>[0];
  it('is sand on a beach and earth under a meadow', () => {
    const [beach, meadow, off] = [createSoil(), createSoil(), createSoil()];
    soilAt(ground, 0, 0, 'grass', 0.5, beach);
    soilAt(ground, 10, 0, 'grass', 0.5, meadow);
    soilAt(ground, 900, 0, 'grass', 0.5, off);
    expect(beach.sand).toBeGreaterThan(0.9);
    expect(meadow.sand).toBeLessThan(0.05);
    expect(off.sand).toBe(0);
    expect(beach.colour.r).toBeGreaterThan(3 * meadow.colour.r);
  });
});

describe('spray', () => {
  it('turns its quads the way they fly and does not mirror them, which would show their undrawn backs', () => {
    const { material } = new Spray(8).mesh;
    const m = /way \* position\.y \* tall \+ vec2\( (- )?way\.y, (- )?way\.x \) \* position\.x/.exec(material.vertexShader)!;
    for (const [x, y] of [[1, 0], [0, 1], [0.6, -0.8]]) {
      const [ax, ay] = [m[1] ? -y : y, m[2] ? -x : x];
      expect(ax * y - ay * x).toBeCloseTo(1);
    }
  });

  it('lets every drop fall before its place is used again', () => {
    const spray = new Spray(8), at = new THREE.Vector3(), calm = new THREE.Vector3();
    const go = spray.mesh.geometry.attributes.aGo;
    const send = (vx: number) => spray.launch(at, new THREE.Vector3(vx, 1, 0), 1, calm, 0, 1, 0.05, 0.3, 0.01, 0, 0.002, 0);
    for (let i = 0; i < 8; i++) expect(send(i)).toBe(i);
    expect(send(99)).toBe(-1);
    expect(go.getX(0)).toBe(0);
    spray.update(1.1);
    expect(spray.mesh.visible).toBe(false);
    expect(send(99)).toBe(0);
    expect(go.getX(0)).toBe(99);
    spray.update(0.1);
    expect(spray.mesh.visible).toBe(true);
  });
});
