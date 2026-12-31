import { Vector3 } from 'three';
import { createGroundSample } from '../physics/ground';
import { Obstacle, ObstacleSet } from '../physics/obstacles';
import { Vehicle } from '../physics/vehicle';
import { CLIMATE } from './climate';
import type { CarModel } from './carModel';
import { CarShape } from './carShape';
import { Debris, Sparks } from './debris';

const FOOT = { throttle: 1, brake: 0, steer: 0.1, handbrake: 0 };

/** Kept from being cleared away: the browser drops what it has compiled along with the things it was compiled for */
const troupe: unknown[] = [];

/**
 * A whole crash that nobody sees, while the map loads. The browser only compiles what has run hot for a while, and until then it
 * runs many times slower: without this, that would be the case in the very pictures of the first real crash.
 * It is a car of its own that goes into a wall, on the ground of the map but with nothing else around, and nothing it breaks is
 * ever shown. Only the bodywork is that of the model, and is as before when this returns.
 */
export function rehearse(car: Vehicle, model: CarModel, heightAt: (x: number, z: number) => number, most: number, dice: number, pictures = 40) {
  const ahead = new Vector3(0, 0, 1).applyQuaternion(car.orientation).setY(0).normalize(), aside = new Vector3(ahead.z, 0, -ahead.x);
  const at = car.position.clone(), sample = createGroundSample();
  // Beside the road if there is any grass, so that it tears up the ground as well
  search: for (let far = 5; far < 45; far += 2) for (const side of [1, -1]) {
    const x = car.position.x + aside.x * far * side, z = car.position.z + aside.z * far * side;
    if (car.ground.sample(x, z, sample).kind !== 'grass') continue;
    at.set(x, 0, z);
    break search;
  }
  const middle = at.clone().addScaledVector(ahead, 9).addScaledVector(aside, 2), heading = Math.atan2(ahead.x, ahead.z);
  middle.y = heightAt(middle.x, middle.z) + 1;
  const wall = new Obstacle({ kind: 'box', half: new Vector3(3, 3, 0.4) }, middle, { heading });
  const set = new ObstacleSet([wall]), stunt = new Vehicle(car.spec, car.ground, set);
  stunt.reset(at.x, at.z, heading);
  stunt.velocity.copy(ahead).multiplyScalar(48);
  stunt.wheelSpeeds.fill(48 / car.spec.front.tire.radius);
  const shape = new CarShape(stunt), debris = new Debris(car.ground, set, most, false, dice), sparks = new Sparks(heightAt, most * 5);
  debris.shape = sparks.shape = shape;
  troupe.splice(0, troupe.length, stunt, set, shape, debris, sparks);
  const dt = 1 / 60;
  model.rehearse(stunt, (bend) => {
    for (let i = 0; i < pictures; i++) {
      stunt.update(FOOT, dt);
      shape.follow(stunt, dt);
      const { frameG, point } = stunt.crash, strength = Math.min(frameG / 35, 1);
      if (frameG > 2) {
        debris.crash(point, stunt, strength);
        sparks.crash(point, stunt, strength);
        debris.crumble(point, stunt.velocity, strength);
        debris.crumble(point, stunt.velocity, strength, true);
      }
      stunt.crash.frameG = 0;
      for (const b of stunt.blows) sparks.grind(b, stunt, dt);
      stunt.blows.length = 0;
      sparks.update(dt);
      debris.shed(stunt);
      debris.gravel(stunt, dt);
      debris.update(stunt, dt);
      bend();
    }
  });
  CLIMATE.uArc.value.set(0, 0, 0, 0);
}
