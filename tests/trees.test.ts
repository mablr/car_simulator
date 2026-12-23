import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { type Planted, Trees } from '../src/world/trees';
import { treeShapes, treeStrength, trunkRadius } from '../src/world/treeShapes';

// No canvas in node, and nothing here looks at the pictures
vi.mock('../src/render/texture', async (original) => ({ ...(await original<object>()), drawn: () => new THREE.Texture() }));

const idle = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

/** Drive into a tree ten metres ahead and see what becomes of it */
function hit(height: number, kmh: number, soil = false) {
  const obstacle = new Obstacle({ kind: 'cylinder', radius: trunkRadius(height), half: 2 }, new THREE.Vector3(0, 2, 10), { breakForce: treeStrength(height) });
  const set = new ObstacleSet([obstacle]);
  const planted: Planted[] = [{ x: 0, z: 10, y: 0, height, obstacle, soil }, { x: 30, z: 10, y: 0, height: 2, soil }];
  const trees = new Trees(planted, set, () => 0, 5);
  const car = new Vehicle(ALPINE_A110, FLAT, set);
  car.velocity.set(0, 0, kmh / 3.6);
  for (let i = 0; i < 4; i++) (car as any).wheelSpeeds[i] = kmh / 3.6 / 0.33;
  car.drivetrain.gear = car.drivetrain.targetGear = 0;
  let sway = 0;
  let thuds = 0;
  for (let i = 0; i < 480; i++) {
    car.update(idle, 1 / 60);
    trees.update(car.position, car.velocity, 1 / 60);
    const shake = (trees as any).trees[0].shake;
    if (shake) sway = Math.max(sway, Math.hypot(shake.x, shake.z));
    if (trees.thud) { thuds++; trees.thud = 0; }
  }
  return { trees, set, car, obstacle, sway, thuds, felled: (trees as any).down[0] };
}

describe('trees', () => {
  it('have light geometry, and the same outline near and far', () => {
    for (const s of treeShapes()) {
      const count = (g: THREE.BufferGeometry) => g.index!.count / 3;
      expect(count(s.bark) + count(s.leaves)).toBeLessThan(4600);
      expect(count(s.barkLight) + count(s.leavesLight)).toBeLessThan(560);
      expect(count(s.leavesFar)).toBeLessThan(40);
      for (const g of [s.bark, s.leaves, s.leavesLight, s.leavesFar]) {
        for (const a of Object.values(g.attributes)) expect(Array.from(a.array).every(Number.isFinite)).toBe(true);
      }
      const top = (g: THREE.BufferGeometry) => g.boundingBox!.max.y;
      expect(Math.abs(top(s.leaves) - top(s.leavesLight))).toBeLessThan(s.height * 0.14);
      expect(top(s.leaves)).toBeGreaterThan(s.height * 0.78);
    }
  });

  it('shudder and stay when hit at town speed, then come to rest', () => {
    const r = hit(12, 35);
    expect(r.obstacle.broken).toBeNull();
    expect(r.sway).toBeGreaterThan(0.03);
    expect(r.sway).toBeLessThan(2);
    expect(r.felled).toBeUndefined();
  });

  it('snap when small and hit hard, and the car goes on', () => {
    const r = hit(7, 80);
    expect(r.obstacle.broken).not.toBeNull();
    expect(r.felled.lying).toBe(true);
    expect(r.felled.way.z).toBeGreaterThan(0.9);
    expect(r.car.position.z).toBeGreaterThan(12);
    expect(r.thuds).toBeGreaterThan(1);
  });

  it('stop a car when they are old and thick', () => {
    const r = hit(24, 110);
    expect(r.obstacle.broken).toBeNull();
    expect(r.car.position.z).toBeLessThan(9);
  });

  it('leave a trunk to run into, and stand again after a restart', () => {
    const r = hit(7, 90);
    r.trees.update(new THREE.Vector3(0, 0, 200), new THREE.Vector3(), 1 / 60);
    r.trees.update(new THREE.Vector3(0, 0, 200), new THREE.Vector3(), 1 / 60);
    expect(r.set.items.length).toBe(2);
    expect(r.set.items[1].movable).toBe(true);
    r.set.reset();
    r.trees.reset();
    expect(r.set.items).toEqual([r.obstacle]);
    expect((r.trees as any).trees.some((t: any) => t.down)).toBe(false);
    r.trees.update(new THREE.Vector3(0, 0, 0), new THREE.Vector3(), 1 / 60);
    expect((r.trees as any).trees[0].slot).toBe(0);
  });
});
