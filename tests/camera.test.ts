import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { CameraRig } from '../src/render/cameras';

const DT = 1 / 60;
const setup = (heading = 0, obstacles: Obstacle[] = []) => {
  const car = new Vehicle(ALPINE_A110, FLAT, new ObstacleSet(obstacles));
  car.reset(0, 0, heading);
  const rig = new CameraRig({ addEventListener: () => {}, setPointerCapture: () => {} });
  rig.snap(car);
  const run = (seconds: number) => { for (let t = 0; t < seconds; t += DT) rig.update(car, DT); };
  /** Degrees between the camera and the spot directly behind the car */
  const offset = () => {
    const back = new Vector3(0, 0, -1).applyQuaternion(car.orientation);
    const c = rig.camera.position.clone().sub(car.position).setY(0);
    return (c.angleTo(back.setY(0)) * 180) / Math.PI;
  };
  return { car, rig, run, offset };
};

describe('chase camera', () => {
  it('sits behind the car whichever way it faces', () => {
    for (const heading of [0, 1.5, 3.1, -2.4]) {
      const { run, offset } = setup(heading);
      run(0.5);
      expect(offset()).toBeLessThan(0.5);
    }
  });

  it('swings smoothly behind after a turn', () => {
    const { car, run, offset } = setup();
    car.reset(0, 0, Math.PI / 2);
    run(DT);
    expect(offset()).toBeGreaterThan(80); // no jump
    run(1);
    expect(offset()).toBeLessThan(2);
  });

  it('keeps a dragged view while parked, and returns once driving', () => {
    const { car, rig, run, offset } = setup();
    rig.hold(true);
    rig.drag(200, 0);
    rig.hold(false);
    run(5);
    expect(offset()).toBeGreaterThan(60);
    expect(rig.away).toBe(true);
    car.velocity.set(0, 0, 10);
    run(1);
    expect(offset()).toBeGreaterThan(60); // a moment to look around
    run(3);
    expect(offset()).toBeLessThan(1);
    expect(rig.away).toBe(false);
  });

  it('never swings back while the mouse button is held', () => {
    const { car, rig, run, offset } = setup();
    car.velocity.set(0, 0, 10);
    rig.hold(true);
    rig.drag(-200, 0);
    run(5);
    expect(offset()).toBeGreaterThan(60);
    rig.recentre();
    run(2);
    expect(offset()).toBeLessThan(1);
  });

  it('stays in front of a wall behind the car', () => {
    const wall = new Obstacle({ kind: 'box', half: new Vector3(10, 5, 0.5) }, new Vector3(0, 5, -4));
    const { rig, run } = setup(0, [wall]);
    run(1);
    expect(rig.camera.position.z).toBeGreaterThan(-3.5);
  });
});
