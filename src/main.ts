import * as THREE from 'three';
import { CarAudio } from './audio/carAudio';
import { Driver } from './input';
import { ALPINE_A110 } from './physics/carSpec';
import { createGroundSample } from './physics/ground';
import { Vehicle } from './physics/vehicle';
import { CameraRig } from './render/cameras';
import { CarModel } from './render/carModel';
import { Debris, ForceArrows, Shreds, SkidMarks, Steam } from './render/effects';
import { setupLighting } from './render/lighting';
import { Hud, NAMES, type Option } from './ui/hud';
import { Touch } from './ui/touch';
import type { Pose } from './world/landing';
import { chosenMap, openMap } from './world/maps';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
  stencil: false,
});
// Phones and tablets have dense screens but less power to fill them
const handheld = matchMedia('(pointer: coarse)').matches;
const maxDpr = Math.min(devicePixelRatio || 1, handheld ? 1.5 : 2);
const minDpr = handheld ? 0.85 : 1;
let currentDpr = maxDpr;
renderer.setPixelRatio(currentDpr);
renderer.shadowMap.enabled = true;
renderer.shadowMap.autoUpdate = false;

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
  const back = Object.assign(document.createElement('a'), { href: '?', textContent: 'Open Copacabana, Rio de Janeiro' });
  loading.classList.add('stopped');
  status.textContent = `The map could not be loaded. ${e instanceof Error ? e.message : ''}`;
  loading.append(back);
  throw e;
});
await say('Starting the engine');

// --- Sky, sun, aerial perspective and reflections
const lighting = setupLighting(renderer, scene, {
  shadowReach: world.shadowReach,
  haze: world.haze,
  handheld,
});
let shadowHold = 0;

// --- World and car
const car = new Vehicle(ALPINE_A110, world.ground, world.obstacles);
const toStart = () => car.reset(world.start.x, world.start.z, world.start.heading);
toStart();
const model = new CarModel(car);
const skids = new SkidMarks();
const arrows = new ForceArrows();
const groundScratch = createGroundSample();
const heightAt = (x: number, z: number) => world.ground.sample(x, z, groundScratch).height;
const debris = new Debris(heightAt);
const shreds = new Shreds(heightAt);
const steam = new Steam();
scene.add(world.group, model.root, model.loose, skids.mesh, arrows.group, debris.mesh, debris.sparksMesh, shreds.mesh, steam.group);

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
  lighting.markShadowDirty();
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
  lighting.markShadowDirty();
}

function repair() {
  car.repair();
  debris.clear();
  shreds.clear();
  steam.clear();
  lighting.markShadowDirty();
  hud.toast('Car repaired');
}

function resize() {
  renderer.setPixelRatio(currentDpr);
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
    else debris.burstSparks(car.crash.point, car.velocity, strength);
    shadowHold = 2.5;
  }
  car.crash.frameG = 0;
  debris.sparks(car, dt);
  debris.update(dt);
  const burst = shreds.shed(car);
  shreds.update(dt);
  for (let i = 0; i < burst.length; i++) steam.puff(car.wheels[burst[i]].contact, car.velocity);
  if (burst.length) {
    audio.tyreBurst();
    hud.toast(burst.length > 1 ? `${burst.length} tyres burst` : `${NAMES[burst[0]]} tyre burst`);
  }
  let lost = 0;
  const dmgWheels = car.damage.wheels;
  for (let i = 0; i < dmgWheels.length; i++) if (dmgWheels[i].lost) lost++;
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

function updateLighting(dt = 0) {
  if (shadowHold > 0) shadowHold = Math.max(0, shadowHold - dt);
  lighting.update(
    dt,
    car.position,
    rig.camera,
    car.orientation,
    shadowHold > 0 || car.parts.loose.length > 0 || shreds.mesh.visible,
  );
}

// Pre-compile all shader programs behind the loading screen (including initially hidden effects,
// cyberpunk emissive/glow/wet-road materials, and LOD chunks) so driving, braking, skidding,
// crashing, or approaching distant groves never triggers mid-drive shader stalls.
model.update(0, 0);
rig.update(car, 0);
updateLighting(0);
const hiddenDuringCompile: THREE.Object3D[] = [];
scene.traverse((obj) => {
  if (!obj.visible) {
    hiddenDuringCompile.push(obj);
    obj.visible = true;
  }
});
renderer.compile(scene, rig.camera);
for (let i = 0; i < hiddenDuringCompile.length; i++) hiddenDuringCompile[i].visible = false;

// Adaptive DPR controller: stays at full crisp maxDpr when hitting target FPS, steps down smoothly on sustained slow GPUs
let frameEmaMs = 16.67;
let dprCooldown = 2.0;

let last = performance.now();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) last = performance.now();
});

function frame(now: number) {
  const rawMs = now - last;
  last = now;
  // Cap simulation step at 50 ms (50 substeps max) to prevent spiral-of-death lag spikes after hiccups
  const dt = rawMs > 0 ? Math.min(rawMs * 0.001, 0.05) : 0;
  if (maxDpr > minDpr && rawMs > 0 && rawMs < 250) {
    frameEmaMs += (rawMs - frameEmaMs) * 0.1;
    dprCooldown -= dt;
    if (dprCooldown <= 0) {
      let nextDpr = currentDpr;
      if (frameEmaMs > 24 && currentDpr > minDpr) nextDpr = Math.max(minDpr, Math.round((currentDpr - 0.25) * 20) / 20);
      else if (frameEmaMs < 12 && currentDpr < maxDpr) nextDpr = Math.min(maxDpr, Math.round((currentDpr + 0.25) * 20) / 20);
      if (nextDpr !== currentDpr) {
        currentDpr = nextDpr;
        renderer.setPixelRatio(currentDpr);
        renderer.setSize(innerWidth, innerHeight, false);
        dprCooldown = 2.0;
      }
    }
  }

  tick(dt);
  model.update(driver.controls.brake, dt);
  arrows.update(car);
  audio.update(car);
  rig.update(car, dt);
  updateLighting(dt);
  hud.update(dt);
  renderer.render(scene, rig.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame((now) => {
  last = now;
  frame(now);
  // The first picture takes longest. Once it is there, the loading screen fades.
  loading.classList.add('done');
  setTimeout(() => loading.remove(), 600);
});

// Handle for poking at the simulation from the console during development
if (import.meta.env.DEV) Object.assign(window, { game: { hud, car, driver, rig, tick, world, renderer, scene, restart } });
