import * as THREE from 'three';
import { expect, it } from 'vitest';
import { Birds } from '../src/render/birds';

it('turns birds where they fly, up or down and into the bend, and those on the ground where they look', () => {
  // Many flocks: by chance a few might all sit, or all fly
  const birds = new Birds(200, { heightAt: () => 0, square: () => true, sea: false, country: false });
  const car = new THREE.Vector3(), v = new THREE.Vector3(0, 0, 12);
  for (let i = 0; i < 300; i++) birds.update(1 / 60, car.addScaledVector(v, 1 / 60), v);
  const inside = birds as unknown as { birds: { x: number; y: number; z: number; vx: number; vy: number; vz: number; heading: number; air: number; flock: number }[]; flocks: { turn: number; high: number }[] };
  const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), nose = new THREE.Vector3();
  let flying = 0, sitting = 0;
  inside.birds.forEach((b, i) => {
    birds.mesh.getMatrixAt(i, m);
    m.decompose(p, q, s);
    expect(p.distanceTo(b as unknown as THREE.Vector3)).toBeLessThan(1e-3);
    const { turn, high } = inside.flocks[b.flock];
    expect(s.distanceTo(new THREE.Vector3(1, 1, 1).multiplyScalar(high ? 0.5 : 0.62))).toBeLessThan(1e-5);
    if (b.air) {
      flying++;
      const up = -Math.max(-0.6, Math.min(0.8, b.vy * 0.08));
      expect(q.angleTo(new THREE.Quaternion().setFromEuler(new THREE.Euler(up, Math.atan2(b.vx, b.vz), -0.35 * turn, 'YXZ')))).toBeLessThan(1e-3);
    } else {
      sitting++;
      nose.set(0, 0, 1).applyQuaternion(q).setY(0).normalize();
      expect(nose.dot(new THREE.Vector3(Math.sin(b.heading), 0, Math.cos(b.heading)))).toBeCloseTo(1, 4);
    }
  });
  expect(flying).toBeGreaterThan(5);
  expect(sitting).toBeGreaterThan(5);
});
