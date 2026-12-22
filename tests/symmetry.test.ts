import { expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';

it('left and right turns mirror each other', () => {
  const drive = (sign: number) => {
    const car = new Vehicle(ALPINE_A110, FLAT);
    car.velocity.z = 20; // coasting in neutral, so no crankshaft reaction
    car.drivetrain.gear = car.drivetrain.targetGear = 0;
    for (let i = 0; i < 4; i++) (car as any).wheelSpeeds[i] = 20 / 0.33;
    for (let i = 0; i < 4000; i++) car.step({ throttle: 0, brake: 0, steer: sign * 0.15, handbrake: 0 }, 0.001);
    return car;
  };
  const left = drive(1);
  const right = drive(-1);
  expect(left.position.x).toBeGreaterThan(5);
  expect(left.position.x + right.position.x).toBeCloseTo(0, 1);
  expect(left.position.z - right.position.z).toBeCloseTo(0, 1);
});
