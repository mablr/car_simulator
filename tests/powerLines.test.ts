import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { type Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { PowerLines } from '../src/world/powerLines';

const FLAT = { sample: () => ({ height: 0, normal: new THREE.Vector3(0, 1, 0), grip: 1, drag: 0, kind: 'asphalt' as const }) };
const idle = { throttle: 0, brake: 0, steer: 0, handbrake: 0, clutch: 0 };

/** Drive into the middle one of five poles that stand in a row across the way */
function hit(kmh: number, seconds = 8) {
  const items: Obstacle[] = [];
  const set = new ObstacleSet(items);
  const lines = new PowerLines([[-80, -40, 0, 40, 80].map((x) => ({ x, y: 0, z: 10, yaw: Math.PI / 2 }))], {
    geometry: new THREE.CylinderGeometry(0.09, 0.14, 8.5, 8).translate(0, 3.95, 0), material: new THREE.MeshBasicMaterial(),
    radius: 0.14, height: 8.2, arms: [[-0.3, 7.9, 0], [0.3, 7.9, 0]], sag: () => 0.8, cable: { color: 0, opacity: 1 }, seen: 700,
  }, set, () => 0, (o) => items.push(o));
  const car = new Vehicle(ALPINE_A110, FLAT as never, set);
  car.velocity.set(0, 0, kmh / 3.6);
  for (let i = 0; i < 4; i++) (car as any).wheelSpeeds[i] = kmh / 3.6 / 0.33;
  car.drivetrain.gear = car.drivetrain.targetGear = 0;
  const kinds = new Set<string>();
  for (let i = 0; i < seconds * 60; i++) {
    car.update(idle as never, 1 / 60);
    for (const b of car.blows) lines.bruise(b);
    car.blows.length = 0;
    lines.update(car.position, car.orientation, car.velocity, 1 / 60);
    for (const e of lines.events) kinds.add(e.kind);
    lines.events.length = 0;
  }
  const cable = (lines as any).cables.geometry.attributes.position.array as Float32Array;
  return { lines, set, car, kinds, cable, down: (lines as any).down as any[], spans: (lines as any).spans as any[] };
}

describe('power lines', () => {
  it('take a slow knock without snapping', () => {
    const r = hit(20, 2);
    expect(r.down.length).toBe(0);
    expect(r.kinds.has('timber')).toBe(false);
  });

  it('snap when hit hard, and the cables tear off and come down with the pole', () => {
    const r = hit(90);
    expect(r.down.length).toBe(1);
    expect(r.down[0].x).toBe(0);
    expect(r.down[0].down.body.position.y).toBeLessThan(2.5);
    expect(r.kinds.has('timber')).toBe(true);
    expect(r.kinds.has('wire')).toBe(true);
    expect(r.cable.every(Number.isFinite)).toBe(true);
    // Only the two spans beside it have moved
    expect(r.spans.filter((s) => s.ropes).length).toBe(2);
    let lowest = Infinity;
    for (let i = 1; i < r.cable.length; i += 3) lowest = Math.min(lowest, r.cable[i]);
    expect(lowest).toBeLessThan(0.5);
    expect(lowest).toBeGreaterThan(-0.01);
    // A cable keeps its length
    for (const s of r.spans) for (const rope of s.ropes ?? []) {
      let long = 0;
      for (let k = 0; k < 10; k++) long += Math.hypot(...[0, 1, 2].map((c) => rope.at[k * 3 + 3 + c] - rope.at[k * 3 + c]));
      expect(long).toBeLessThan(rope.link * 10 * 1.06);
    }
  });

  it('stand again, cables and all, once the map starts over', () => {
    const r = hit(90, 4);
    const fresh = hit(0, 0.1).cable;
    r.set.reset();
    r.lines.reset();
    expect(r.down.length).toBe(0);
    expect(r.spans.some((s) => s.ropes)).toBe(false);
    r.cable.forEach((v, i) => expect(v).toBeCloseTo(fresh[i], 4));
  });
});
