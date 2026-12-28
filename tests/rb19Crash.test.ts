import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { RED_BULL_RB19 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';

const box = (x: number, z: number, hx: number, hz: number) => new Obstacle({ kind: 'box', half: new Vector3(hx, 2, hz) }, new Vector3(x, 1, z));

/** Let it go at this speed and see what is left after a while */
function crash(obstacle: Obstacle, vx: number, vz: number, each?: (car: Vehicle) => void) {
  const car = new Vehicle(RED_BULL_RB19, FLAT, new ObstacleSet([obstacle]));
  car.reset(0, 0, 0);
  car.velocity.set(vx, 0, vz);
  for (let i = 0; i < 4; i++) car.wheelSpeeds[i] = vz / 0.36;
  for (let i = 0; i < 150; i++) {
    car.update({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }, 1 / 60);
    each?.(car);
  }
  return car;
}
const gone = (car: Vehicle) => car.parts.loose.map((p) => (p.kind === 'wheel' ? `wheel ${p.index}` : car.parts.panels[p.index].name));
/** How far the survival cell has given way */
const cell = (car: Vehicle) => Math.max(...car.bodywork.nodes.filter((n) => n.wheel === undefined && n.strength >= 15000).map((n) => n.offset.length()));

describe('crashes of the RB19', () => {
  it('loses the wing first, then the nose, then the wheels, and the survival cell holds', () => {
    const slow = crash(box(0, 14, 8, 1), 0, 13);
    expect(gone(slow)).toContain('front bumper');
    expect(gone(slow)).not.toContain('bonnet');
    expect(slow.damage.wheels.some((w) => w.lost)).toBe(false);
    expect(slow.parts.downforce[0]).toBeLessThan(0.7);

    const hard = crash(box(0, 14, 8, 1), 0, 32);
    for (const part of ['front bumper', 'bonnet', 'wheel 0', 'wheel 1']) expect(gone(hard)).toContain(part);
    expect(cell(hard)).toBeLessThan(0.3);
  });

  it('breaks a front wheel off on a post, and the tether keeps it close', () => {
    let furthest = 0;
    const car = crash(new Obstacle({ kind: 'cylinder', radius: 0.15, half: 2 }, new Vector3(0.85, 1, 12)), 0, 20, (c) => {
      for (const p of c.parts.loose) if (p.tether) furthest = Math.max(furthest, p.body.position.distanceTo(c.position));
    });
    expect(car.damage.wheels.map((w) => w.lost)).toEqual([true, false, false, false]);
    expect(car.parts.loose.find((p) => p.kind === 'wheel')!.tether).toBeDefined();
    expect(furthest).toBeGreaterThan(1);
    expect(furthest).toBeLessThan(3.6);
    expect([...car.position.toArray(), ...car.velocity.toArray()].every(Number.isFinite)).toBe(true);
  });

  it('bends its arms when it brushes a wall', () => {
    const car = crash(box(4, 60, 1, 60), 12, 50);
    expect(car.damage.wheels.some((w) => !w.lost && Math.abs(w.toe) > 0.03)).toBe(true);
    expect(cell(car)).toBeLessThan(0.05);
  });

  it('is whole again after a repair', () => {
    const car = crash(box(0, 14, 8, 1), 0, 45);
    expect(gone(car).length).toBeGreaterThan(4);
    car.repair();
    expect(car.parts.loose.length).toBe(0);
    expect(car.parts.downforce).toEqual([1, 1]);
    expect(car.bodywork.maxCrush()).toBe(0);
    expect(car.damage.wheels.every((w) => !w.lost && !w.punctured && w.toe === 0)).toBe(true);
    expect(car.bodywork.wheelNodes.flat().every((n) => n.offset.length() === 0)).toBe(true);
  });
});
