import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { CarAudio } from './audio/carAudio';
import { Driver } from './input';
import { ALPINE_A110 } from './physics/carSpec';
import { Vehicle } from './physics/vehicle';
import { CameraRig } from './render/cameras';
import { CarModel } from './render/carModel';
import { Debris, ForceArrows, Shreds, SkidMarks, Steam } from './render/effects';
import { Hud, NAMES, type Option } from './ui/hud';
import { Touch } from './ui/touch';
import type { Pose } from './world/landing';
import { chosenMap, openMap } from './world/maps';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
// Phones and tablets have dense screens but less power to fill them
const handheld = matchMedia('(pointer: coarse)').matches;
renderer.setPixelRatio(Math.min(devicePixelRatio, handheld ? 1.5 : 2));
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.62;

const scene = new THREE.Scene();

const mapId = chosenMap();
const loading = document.getElementById('loading')!;
const status = loading.querySelector('p')!;
/** Say what is going on, and give the browser time to show it. No frames come while the page is hidden. */
const say = (text: string) => {
  status.textContent = text;
  return new Promise<void>((shown) => {
    requestAnimationFrame(() => setTimeout(shown));
    setTimeout(shown, 100);
  });
};
const world = await openMap(mapId, (name) => {
  loading.querySelector('h1')!.textContent = name;
  return say('Building the streets');
}).catch((e: unknown) => {
  const back = Object.assign(document.createElement('a'), { href: '?', textContent: 'Open the Île de la Cité' });
  loading.classList.add('stopped');
  status.textContent = `The map could not be loaded. ${e instanceof Error ? e.message : ''}`;
  loading.append(back);
  throw e;
});
await say('Starting the engine');
scene.fog = new THREE.Fog(0xb9c9d6, ...world.haze);

// --- Sky, sun and reflections
const sunDirection = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(52), THREE.MathUtils.degToRad(125));
const sky = new Sky();
sky.scale.setScalar(5000);
Object.assign(sky.material.uniforms.rayleigh, { value: 1.1 });
Object.assign(sky.material.uniforms.mieCoefficient, { value: 0.004 });
sky.material.uniforms.sunPosition.value.copy(sunDirection);
const environment = new THREE.Scene();
const envGround = new THREE.Mesh(new THREE.CircleGeometry(4000, 32).rotateX(-Math.PI / 2).translate(0, -8, 0), new THREE.MeshBasicMaterial({ color: 0x4a4d48 }));
environment.add(sky, envGround);
// The sun's disc is too bright for the format reflections are stored in. iPhones turn it into infinity,
// and everything facing the sun black, so the sun lamp below provides that light instead.
Object.assign(sky.material.uniforms.showSunDisc, { value: 0 });
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(environment, 0, 0.1, 6000).texture;
Object.assign(sky.material.uniforms.showSunDisc, { value: 1 });
scene.environmentIntensity = 0.4;
scene.add(sky);

const sun = new THREE.DirectionalLight(new THREE.Color(1, 0.945, 0.871), 10.6);
sun.shadow.intensity = 0.38; // the open sky keeps shadows light
sun.castShadow = true;
const reach = world.shadowReach;
const wide = reach > 50;
sun.shadow.mapSize.setScalar(wide && !handheld ? 4096 : 2048);
Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: wide ? 420 : 90 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = wide ? 0.06 : 0.02;
scene.add(sun, sun.target);

// --- World and car
const car = new Vehicle(ALPINE_A110, world.ground, world.obstacles);
const toStart = () => car.reset(world.start.x, world.start.z, world.start.heading);
toStart();
const model = new CarModel(car);
const skids = new SkidMarks();
const arrows = new ForceArrows();
const heightAt = (x: number, z: number) => world.ground.sample(x, z).height;
const debris = new Debris(heightAt);
const shreds = new Shreds(heightAt);
const steam = new Steam();
scene.add(world.group, model.root, model.loose, skids.mesh, arrows.group, debris.mesh, shreds.mesh, steam.group);

const rig = new CameraRig(canvas);
const audio = new CarAudio();
const touch = new Touch();
// Phones allow sound only once a tap has ended
for (const type of ['pointerup', 'touchend', 'click']) addEventListener(type, () => audio.start());

const options: Option[] = [
  { label: 'Automatic gearbox', key: 'KeyX', get: () => driver.automatic, set: (on) => { driver.automatic = on; } },
  { label: 'Traction and stability', key: 'KeyT', get: () => car.tcEnabled, set: (on) => { car.tcEnabled = on; } },
  { label: 'ABS', key: 'KeyB', get: () => car.absEnabled, set: (on) => { car.absEnabled = on; } },
  { label: 'Sound', key: 'KeyN', get: () => !audio.muted, set: (on) => { if (on === audio.muted) audio.toggle(); } },
  { label: 'Tyre force arrows', key: 'KeyF', get: () => arrows.group.visible, set: (on) => { arrows.group.visible = on; } },
];

if (document.fullscreenEnabled && matchMedia('(any-pointer: coarse)').matches) {
  options.push({
    label: 'Full screen',
    get: () => !!document.fullscreenElement,
    set: (on) => void (on ? fillScreen() : document.exitFullscreen()),
  });
}
async function fillScreen() {
  try {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    // Keeps the picture still while tilting; not every device can
    await (screen.orientation as ScreenOrientation & { lock(way: string): Promise<void> }).lock('landscape');
  } catch { /* still playable without */ }
}

const driver = new Driver(car, touch, (code) => {
  audio.start();
  const option = options.find((o) => o.key === code);
  if (option) {
    option.set(!option.get());
    hud.toast(`${option.label} ${option.get() ? 'on' : 'off'}`);
  }
  switch (code) {
    case 'KeyC': hud.nextCamera(); break;
    case 'KeyR': restart(); break;
    case 'KeyP': repair(); break;
    case 'KeyV': hud.enlargeMap(); break;
    case 'KeyG': hud.toggle('telemetry'); break;
    case 'KeyL': hud.toggle('maps'); break;
    case 'KeyH': hud.toggle('menu'); break;
    case 'Escape': hud.escape(); break;
  }
});
const hud = new Hud({ car, driver, touch, rig, world, map: mapId, options, onRepair: repair, onRestart: restart, onGo: go });
rig.snap(car);

function restart() {
  if (car.damage.wheels.some((w) => w.lost)) car.repair(); // it could not drive away
  toStart();
  rig.snap(car);
  skids.clear();
  world.reset();
  debris.clear();
  shreds.clear();
  steam.clear();
}

/** To a spot picked on the map, in the state the car is in unless it could not drive on */
function go(to: Pose) {
  if (car.damage.wheels.some((w) => w.lost)) car.repair();
  car.reset(to.x, to.z, to.heading);
  rig.snap(car);
  skids.clear();
  debris.clear();
  shreds.clear();
  steam.clear();
}

function repair() {
  car.repair();
  debris.clear();
  shreds.clear();
  steam.clear();
  hud.toast('Car repaired');
}

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  rig.camera.aspect = innerWidth / innerHeight;
  rig.camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

let wheelsLost = 0;
function tick(dt: number) {
  driver.update(dt);
  car.update(driver.controls, dt);
  if (car.crash.frameG > 2) {
    const strength = Math.min(car.crash.frameG / 35, 1);
    audio.impact(strength);
    if (strength > 0.15) debris.burst(car.crash.point, car.velocity, strength);
  }
  car.crash.frameG = 0;
  debris.sparks(car, dt);
  debris.update(dt);
  const burst = shreds.shed(car);
  shreds.update(dt);
  for (const i of burst) steam.puff(car.wheels[i].contact, car.velocity);
  if (burst.length) {
    audio.tyreBurst();
    hud.toast(burst.length > 1 ? `${burst.length} tyres burst` : `${NAMES[burst[0]]} tyre burst`);
  }
  const lost = car.damage.wheels.filter((w) => w.lost).length;
  if (lost > wheelsLost) hud.toast(`${lost > 1 ? `${lost} wheels` : 'Wheel'} torn off. Repair to drive on`);
  wheelsLost = lost;
  steam.update(car, dt);
  world.update(car.position, car.orientation, car.velocity, dt);
  skids.update(car);
  if (world.lost(car.position)) {
    restart();
    hud.toast('Into the water! Back to the start');
  }
}

let last = performance.now();
function frame(now: number) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  tick(dt);
  model.update(driver.controls.brake);
  arrows.update(car);
  audio.update(car);
  rig.update(car, dt);
  // A wide shadow area sits mostly ahead of the camera. It moves in whole steps so edges do not shimmer.
  const middle = sun.target.position.copy(car.position);
  if (wide) {
    const ahead = rig.camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
    middle.addScaledVector(ahead, reach * 0.55);
    const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(sunDirection, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)));
    const texel = (2 * reach) / sun.shadow.mapSize.x;
    middle.applyQuaternion(turn.clone().invert());
    middle.set(Math.round(middle.x / texel) * texel, Math.round(middle.y / texel) * texel, middle.z).applyQuaternion(turn);
  }
  sun.position.copy(middle).addScaledVector(sunDirection, wide ? 210 : 45);
  sky.position.copy(rig.camera.position);
  hud.update(dt);
  renderer.render(scene, rig.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame((now) => {
  frame(now);
  // The first picture takes longest. Once it is there, the loading screen fades.
  loading.classList.add('done');
  setTimeout(() => loading.remove(), 600);
});

// Handle for poking at the simulation from the console during development
if (import.meta.env.DEV) Object.assign(window, { game: { hud, car, driver, rig, tick, world, renderer, scene, restart } });
