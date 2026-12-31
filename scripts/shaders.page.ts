/** What `npm run shaders` draws: a street without houses, wet and dry, by day and by night, with all that can fly about */
import * as THREE from 'three';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { ObstacleSet } from '../src/physics/obstacles';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import { CLIMATE } from '../src/render/climate';
import { Debris, Sparks } from '../src/render/debris';
import { Lens } from '../src/render/lens';
import { setupLighting } from '../src/render/lighting';
import { Puddles } from '../src/render/puddles';
import { CarShape } from '../src/render/carShape';
import { Rain } from '../src/render/rain';
import { Shower } from '../src/render/shower';
import { Smoke } from '../src/render/smoke';
import { Water } from '../src/render/water';
import { expose } from '../src/render/weathered';

export async function run(fine: boolean) {
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas });
  renderer.setSize(256, 144, false);
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 5000);
  camera.position.set(0, 2.2, -7);
  camera.lookAt(0, 0.8, 0);
  camera.updateMatrixWorld();
  const ground = FLAT;
  const heightAt = () => 0;
  const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet());
  const lighting = setupLighting(renderer, scene);
  const lens = fine ? new Lens(renderer, lighting.sun, 3, 14, 12, true, true, true) : undefined;
  if (lens) lens.blur = true;
  const road = new THREE.MeshStandardMaterial({ color: 0x555555 });
  expose(road, { soaks: true, puddles: true, mirrors: true });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80).rotateX(-Math.PI / 2), road);
  const paint = new THREE.MeshPhysicalMaterial({ color: 0x2255cc, clearcoat: 1 });
  expose(paint);
  const box = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.2, 4), paint);
  box.position.y = 0.7;
  floor.receiveShadow = box.castShadow = true;
  const puddles = new Puddles(renderer, ground, 128);
  const water = new Water(renderer, { kind: 'sea', level: -0.4 } as ConstructorParameters<typeof Water>[1], fine ? 128 : 64, fine);
  const rain = new Rain(400), shape = new CarShape(car), smoke = new Smoke(heightAt, 100, true), shower = new Shower(car, shape, 700, heightAt, smoke), debris = new Debris(ground, car.obstacles, 40, true), sparks = new Sparks(heightAt, 60);
  scene.add(floor, box, water.mesh, rain.mesh, shower.spray.mesh, shower.sheets.mesh, smoke.mesh, debris.group, sparks.mesh);
  lens?.movers.others.push(box);
  debris.shape = sparks.shape = smoke.shape = shape;
  if (lens) { debris.tell(lens.movers); sparks.tell(lens.movers); lens.cloud = smoke.cloud; }
  const at = new THREE.Vector3(1, 0.5, 1), up = new THREE.Vector3(0, 3, 0);
  for (const [moment, weather] of [['morning', 'clear'], ['night', 'storm']] as const) {
    lighting.climate.setMoment(moment);
    lighting.climate.setWeather(weather);
    for (let i = 0; i < 40; i++) lighting.climate.update(0.3);
    CLIMATE.uBeam.value.set(moment === 'night' ? 1 : 0, 0.4, 2);
    for (let i = 0; i < 4; i++) {
      const dt = 1 / 60;
      car.position.z += 0.3;
      lighting.update(dt, car.position, camera, car.orientation);
      puddles.update(dt, car);
      water.update(dt, camera.position, lighting.climate.light.toLight, 1, car.position);
      rain.update(dt, 1, 1, camera.position);
      shape.follow(car, dt);
      shape.publish();
      shower.tick(dt, [0.02, 0.02, 0.02, 0.02], 1, [0, 0, 0, 0]);
      sparks.emit(at, up, 3);
      sparks.update(dt);
      debris.update(car, dt);
      // Drawn even with nothing in them
      debris.group.traverse((o) => { o.visible = true; });
      smoke.update(car, camera.position, dt);
      if (lens) lens.render(scene, camera, car, lighting.climate.light, 'chase', dt);
      else renderer.render(scene, camera);
    }
  }
  const gl = renderer.getContext();
  const error = gl.getError();
  const most = Math.max(...renderer.info.programs!.map((p) => { const program = (p as unknown as { program: WebGLProgram }).program; let n = 0; for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) { const u = gl.getActiveUniform(program, i)!; if ([gl.SAMPLER_2D, gl.SAMPLER_CUBE, 0x8b62, 0x8b5f, 0x8dc1, 0x8dc4].includes(u.type)) n += u.size; } return n; }));
  return { programs: renderer.info.programs!.length, most, error };
}
