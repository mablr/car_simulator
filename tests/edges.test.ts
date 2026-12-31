// @ts-expect-error The game itself never runs in node
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { FLAT, type Ground } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import { stream } from '../src/random';
import { readCity } from '../src/world/cityFile';
import { CityGround, cityWalls } from '../src/world/cityGround';

const IDLE: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
const CARS: CarId[] = ['a110', 'quattro', 'rb19', 'sf23'];

/** In motion and in height, kJ */
function energy(car: Vehicle) {
  const { mass, inertia: i } = car.spec, w = car.angularVelocity, { yawInertia } = car as unknown as { yawInertia: number };
  return (0.5 * mass * car.velocity.lengthSq() + 0.5 * (i.x * w.x ** 2 + yawInertia * w.y ** 2 + i.z * w.z ** 2) + mass * 9.81 * car.position.y) / 1000;
}
/** All wheels turn as fast as it goes */
function roll(car: Vehicle) {
  for (let i = 0; i < 4; i++) car.wheelSpeeds[i] = car.velocity.length() / car.wheels[i].tire.radius;
}

describe('nothing leaves a contact with more energy than it brought', () => {
  // Found among 2700 drives into it at random. Each of these used to throw the car up by 1 to 1.5 m.
  it('at the edge of the quay', async () => {
    const PLACES: [CarId, number, number, number, number][] = [
      ['a110', -343.637, -398.76, 0.9243, 94], ['a110', -139.467, 182.425, -2.8241, 115], ['a110', 692.899, 320.451, 0.9434, 89], ['sf23', -342.341, -397.986, 0.9733, 85],
      ['rb19', 503.152, 188.613, -1.8645, 133], ['rb19', -346.085, -399.616, 1.0057, 58], ['rb19', -344.198, -398.778, 0.9942, 83], ['rb19', -345.153, -399.219, 0.9954, 88],
    ];
    const map = await readCity(new Blob([readFileSync(new URL('../public/maps/cite.bin', import.meta.url))])), ground = new CityGround(map), walls = cityWalls(map, ground);
    for (const [id, x, z, heading, kmh] of PLACES) {
      const near = walls.filter((o) => Math.hypot(o.position.x - x, o.position.z - z) < o.reach + 60);
      const car = new Vehicle(CAR_SPECS[id], ground, new ObstacleSet(near));
      car.reset(x, z, heading);
      for (let i = 0; i < 60; i++) car.step(IDLE, 0.001);
      car.velocity.x += (Math.sin(heading) * kmh) / 3.6;
      car.velocity.z += (Math.cos(heading) * kmh) / 3.6;
      roll(car);
      const from = car.position.y;
      let rise = 0;
      for (let i = 0; i < 1500; i++) {
        car.step(IDLE, 0.001);
        rise = Math.max(rise, car.position.y - from);
      }
      expect(rise, `${id} at ${x}, ${z}`).toBeLessThan(0.8);
    }
  });

  it('where the ground beside a wheel is higher all at once', () => {
    for (const id of CARS) for (let seed = 0; seed < 12; seed++) {
      const luck = stream(`ledge ${seed}`), high = 0.3 + 2 * luck(), slant = 0.3 * luck();
      const ground: Ground = {
        sample(x, z, out) {
          const o = FLAT.sample(x, z, out);
          if (x + slant * (z - 10) > 1.6) o.height = high;
          return o;
        },
      };
      const car = new Vehicle(CAR_SPECS[id], ground, new ObstacleSet([]));
      car.reset(0, 0, 0);
      for (let i = 0; i < 300; i++) car.step(IDLE, 0.001);
      car.velocity.set(2 + 4 * luck(), 0, 25 * luck());
      roll(car);
      let least = energy(car), gained = 0, up = 0;
      for (let i = 0; i < 1500; i++) {
        car.step(IDLE, 0.001);
        const now = energy(car);
        least = Math.min(least, now);
        gained = Math.max(gained, now - least);
        up = Math.max(up, car.velocity.y);
      }
      expect(gained, `${id} ${seed}`).toBeLessThan(8);
      expect(up, `${id} ${seed}`).toBeLessThan(1.5);
    }
  });

  // As when it is put down there, or tips over so that its nose, which was not looked at before, is found under the road
  it('when a car is found deep in something all at once', () => {
    for (const id of CARS) for (let seed = 0; seed < 10; seed++) {
      const luck = stream(`inside ${seed}`), car = new Vehicle(CAR_SPECS[id], FLAT, new ObstacleSet([
        new Obstacle({ kind: 'box', half: new Vector3(4, 0.4 + luck(), 1) }, new Vector3(0, 0.3, 2.7 + 0.3 * luck()), { heading: 0.8 * (luck() - 0.5) }),
      ]));
      car.reset(0, 0, 0);
      let fastest = 0;
      for (let i = 0; i < 1500; i++) {
        car.step(IDLE, 0.001);
        fastest = Math.max(fastest, car.velocity.length());
      }
      expect(fastest, `${id} ${seed}`).toBeLessThan(car.spec.mass < 900 ? 2.2 : 0.8);
    }
  });

  it('when a car tumbles over its roof and its wheels', () => {
    // Those of 150 in which a tyre that lay on its side used to drive the car on, by up to 98 kJ
    for (const id of CARS) for (const seed of [0, 8, 25, 56, 71, 75, 104, 112, 131, 139]) {
      const luck = stream(`tumble ${seed}`), car = new Vehicle(CAR_SPECS[id], FLAT, new ObstacleSet([]));
      car.reset(0, 0, 0);
      car.orientation.setFromAxisAngle(new Vector3(luck() - 0.5, 0, luck() - 0.5).normalize(), 0.5 + 2.6 * luck());
      car.position.y = 2.6;
      car.velocity.set(6 * (luck() - 0.5), -3 * luck(), 25 * luck());
      car.angularVelocity.set(6 * (luck() - 0.5), 3 * (luck() - 0.5), 6 * (luck() - 0.5));
      // From one flight to the next: then no spring holds anything back
      const touches = car as unknown as { contacts: number };
      let before = energy(car), air = 0, gained = 0, spin = 0;
      for (let i = 0; i < 2500; i++) {
        const was = energy(car);
        car.step(IDLE, 0.001);
        for (const w of car.wheelSpeeds) spin = Math.max(spin, Math.abs(w));
        if (touches.contacts || car.wheels.some((w) => w.load > 0)) {
          if (air >= 10) before = was;
          air = 0;
        } else if (++air === 10) gained = Math.max(gained, energy(car) - before);
      }
      expect(gained, `${id} ${seed}`).toBeLessThan(3);
      // It never went faster than 26 m/s
      expect(spin, `${id} ${seed}`).toBeLessThan(150);
    }
  });
});

it('a racing car wedged between a wall and a post comes to rest for good', () => {
  for (const id of ['rb19', 'sf23'] as CarId[]) for (const seed of [1, 6, 18, 28, 38]) {
    const luck = stream(`wallpost ${seed}`);
    const wall = new Obstacle({ kind: 'box', half: new Vector3(0.5, 1.5, 20) }, new Vector3(-1.6 - 0.3 * luck(), 0.5, 14));
    const post = new Obstacle({ kind: 'box', half: new Vector3(0.35, 1.2, 0.35) }, new Vector3(0.6 + 0.5 * luck(), 1.2, 14 + 2 * luck()));
    const car = new Vehicle(CAR_SPECS[id], FLAT, new ObstacleSet([wall, post])), v = (40 + 130 * luck()) / 3.6;
    car.reset(0, 0, 0.12 * (luck() - 0.5));
    for (let i = 0; i < 100; i++) car.step(IDLE, 0.001);
    car.velocity.set(Math.sin(car.orientation.y * 2) * v, 0, v);
    for (let i = 0; i < 4; i++) car.wheelSpeeds[i] = v / car.wheels[i].tire.radius;
    let fastest = 0, turning = 0;
    for (let frame = 0; frame < 360; frame++) {
      car.update({ ...IDLE, brake: 1 }, 1 / 60);
      if (frame < 240) continue;
      fastest = Math.max(fastest, car.velocity.length());
      turning = Math.max(turning, car.angularVelocity.length());
    }
    expect(fastest, `${id} ${seed}`).toBeLessThan(0.001);
    expect(turning, `${id} ${seed}`).toBeLessThan(0.001);
    // And it is not nailed down there
    const from = car.position.clone();
    for (let i = 0; i < 500; i++) {
      car.velocity.z -= 0.02;
      car.step(IDLE, 0.001);
    }
    expect(car.position.distanceTo(from), `${id} ${seed}`).toBeGreaterThan(0.01);
  }
});
