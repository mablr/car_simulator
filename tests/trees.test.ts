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

/** Is there a trunk or a branch in the cabin? */
function woodInside(car: Vehicle, trees: Trees) {
  const back = car.orientation.clone().conjugate(), p = new THREE.Vector3();
  for (const { body } of [...(trees as any).down, ...(trees as any).torn]) for (const s of body.sticks) {
    if (s.limb?.torn) continue;
    const n = Math.ceil(s.A.distanceTo(s.B) / 0.1);
    for (let k = 0; k <= n; k++) {
      p.copy(s.A).lerp(s.B, k / n).sub(car.position).applyQuaternion(back);
      if (Math.abs(p.x) < 0.5 && Math.abs(p.z) < 0.6 && p.y > -0.12 && p.y < 0.38) return true;
    }
  }
  return false;
}

/** Drive into a tree ten metres ahead and see what becomes of it */
function hit(height: number, kmh: number, { soil = false, palm = false, x = 0 } = {}) {
  const obstacle = new Obstacle({ kind: 'cylinder', radius: trunkRadius(height, palm), half: 2 }, new THREE.Vector3(x, 2, 10), { breakForce: treeStrength(height, palm) });
  const set = new ObstacleSet([obstacle]);
  const planted: Planted[] = [{ x, z: 10, y: 0, height, obstacle, soil, palm }, { x: x + 30, z: 10, y: 0, height: 2, soil }];
  const trees = new Trees(planted, set, () => 0, 5);
  const car = new Vehicle(ALPINE_A110, FLAT, set);
  car.velocity.set(0, 0, kmh / 3.6);
  for (let i = 0; i < 4; i++) (car as any).wheelSpeeds[i] = kmh / 3.6 / 0.33;
  car.drivetrain.gear = car.drivetrain.targetGear = 0;
  let sway = 0;
  let thuds = 0;
  let inside = 0;
  let highest = 0;
  for (let i = 0; i < 480; i++) {
    car.update(idle, 1 / 60);
    trees.update(car.position, car.velocity, 1 / 60);
    const shake = (trees as any).trees[0].shake;
    if (shake) sway = Math.max(sway, Math.hypot(shake.x, shake.z));
    if (woodInside(car, trees)) inside++;
    const tree = (trees as any).down[0];
    if (tree) highest = Math.max(highest, tree.body.sticks[0].A.y);
    if (trees.thud) { thuds++; trees.thud = 0; }
  }
  return { trees, set, car, obstacle, sway, thuds, inside, highest, felled: (trees as any).down[0] };
}

/** The same at another spot, as some have weaker roots than others */
const hitAt = (n: number) => hit(12, 130, { soil: true, x: n * 0.01 });

describe('trees', () => {
  it('have light geometry, and the same outline near and far', () => {
    for (const s of treeShapes()) {
      const count = (g: THREE.BufferGeometry) => g.index!.count / 3;
      expect(count(s.bark) + count(s.leaves)).toBeLessThan(4600);
      expect(count(s.barkLight) + count(s.leavesLight)).toBeLessThan(560);
      expect(count(s.leavesFar)).toBeLessThan(70);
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
    expect(r.felled.body.awake).toBe(false);
    expect(r.felled.body.position.y).toBeLessThan(1.5);
    expect(r.car.position.z).toBeGreaterThan(12);
    expect(r.thuds).toBeGreaterThan(1);
  });

  it('stop a car when they are old and thick', () => {
    const r = hit(24, 110);
    expect(r.obstacle.broken).toBeNull();
    expect(r.car.position.z).toBeLessThan(9);
  });

  it('come down over the car, never through it', () => {
    for (const [height, kmh, palm] of [[6, 60, false], [9, 100, false], [12, 130, false], [16, 160, false], [7, 70, true], [11, 120, true]] as [number, number, boolean][]) {
      const r = hit(height, kmh, { palm, x: 0.2 });
      expect(r.felled, `${height} m at ${kmh}`).toBeDefined();
      expect(r.inside, `${height} m at ${kmh}`).toBe(0);
      expect(r.felled.body.limbs.filter((l: any) => l.torn).length).toBeGreaterThan(0);
    }
  });

  it('are pulled out by the roots without taking off', () => {
    let r = hit(12, 130, { soil: true });
    for (let x = 1; !(r.felled?.plate >= 0) && x < 20; x++) r = hitAt(x);
    expect(r.felled.plate).toBeGreaterThanOrEqual(0);
    expect(r.highest).toBeLessThan(1.6);
    const { A } = r.felled.body.sticks[0], { B } = r.felled.body.sticks[3];
    expect(Math.max(A.y, B.y)).toBeLessThan(1.5);
    expect(r.felled.body.awake).toBe(false);
    expect(r.car.velocity.z).toBeGreaterThan(-6); // it is not flung back
    expect(r.inside).toBe(0);
  });

  it('lose more limbs when the car runs into them again', () => {
    const r = hit(9, 100);
    const { body } = r.felled;
    const torn = () => body.limbs.filter((l: any) => l.torn).length;
    const before = torn();
    r.car.repair();
    r.car.reset(body.position.x - 12, body.position.z, Math.PI / 2);
    r.car.velocity.set(20, 0, 0);
    let inside = 0;
    for (let i = 0; i < 180; i++) {
      r.car.update(idle, 1 / 60);
      r.trees.update(r.car.position, r.car.velocity, 1 / 60);
      if (woodInside(r.car, r.trees)) inside++;
    }
    expect(torn()).toBeGreaterThan(before);
    expect(inside).toBe(0);
    expect(r.car.velocity.x).toBeLessThan(17);
  });

  it('stand again after a restart', () => {
    const r = hit(7, 90);
    expect(r.set.near(r.felled.body.position, 1)).toContain(r.felled.body);
    r.set.reset();
    r.trees.reset();
    expect(r.set.items).toEqual([r.obstacle]);
    expect(r.set.near(r.felled.body.position, 1)).not.toContain(r.felled.body);
    expect((r.trees as any).trees.some((t: any) => t.down)).toBe(false);
    r.trees.update(new THREE.Vector3(0, 0, 0), new THREE.Vector3(), 1 / 60);
    expect((r.trees as any).trees[0].slot).toBe(0);
  });
});
