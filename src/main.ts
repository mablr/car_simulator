import * as THREE from 'three';
import { CarAudio } from './audio/carAudio';
import { CyberRadio } from './audio/cyberRadio';
import { RaceManager } from './gameplay/races';
import { ScoreSystem } from './gameplay/scoring';
import { StuntRamps, wrapGroundWithRamps } from './gameplay/stunts';
import { Driver } from './input';
import { CAR_CATALOG, type CarId, getCarEntry } from './physics/carSpec';
import { createGroundSample } from './physics/ground';
import { type DriveMode, Vehicle } from './physics/vehicle';
import { CameraRig, type View } from './render/cameras';
import { CAR_LIVERIES, CarModel } from './render/carModel';
import { CyberRain } from './render/cyberRain';
import { CyberSky } from './render/cyberSky';
import { Debris, ForceArrows, LightTrails, NitroFlames, Shreds, SkidMarks, SpeedLines, Steam } from './render/effects';
import { type AtmosphereMode, setupLighting } from './render/lighting';
import { Hud, type HudRaceRouteInfo, NAMES, type Option } from './ui/hud';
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
const initialCarParam = new URLSearchParams(location.search).get('car');
let activeCarId: CarId =
  initialCarParam === 'urus' ? 'urus' : initialCarParam === 'cybercab' ? 'cybercab' : 'alpine';
const CYBERCAB_GOLD_LIVERY = 5;
let activeLiveryId = activeCarId === 'cybercab' ? Math.min(CYBERCAB_GOLD_LIVERY, CAR_LIVERIES.length - 1) : 0;
let userPickedLivery = false;
let activeDriveMode: DriveMode = 'sport';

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

// --- Sky, moonlight/twilight rig, aerial perspective, reflections & living Night City skyline
const ATMO_STORE = 'car-simulator-atmosphere';
let savedAtmosphere: AtmosphereMode | null = null;
try {
  const raw = localStorage.getItem(ATMO_STORE);
  if (raw === 'night' || raw === 'dusk') savedAtmosphere = raw;
} catch { /* private window */ }
let activeAtmosphere: AtmosphereMode = savedAtmosphere ?? world.atmosphere ?? 'night';
let activeRainEnabled = activeAtmosphere === 'night';

const lighting = setupLighting(renderer, scene, {
  shadowReach: world.shadowReach,
  haze: world.haze,
  handheld,
  mode: activeAtmosphere,
});
let shadowHold = 0;

// --- Gameplay systems: neon stunt ramps (wrapped ground), street races, style scoring
const stuntRamps = new StuntRamps(mapId, world.ground);
const ground = wrapGroundWithRamps(world.ground, stuntRamps);
const races = new RaceManager(mapId, ground);
const score = new ScoreSystem();
const cyberSky = new CyberSky();
cyberSky.setAtmosphere(activeAtmosphere);
world.setAtmosphere?.(activeAtmosphere);
const cyberRain = new CyberRain();
cyberRain.setEnabled(activeRainEnabled);
cyberRain.setIntensity(activeRainEnabled ? (activeAtmosphere === 'night' ? 1.0 : 0.72) : 0);

// --- Car, visual model, and zero-alloc FX pools
const initialEntry = getCarEntry(activeCarId);
let car = new Vehicle(initialEntry.spec, ground, world.obstacles);
car.setDriveMode(activeDriveMode);
const toStart = () => car.reset(world.start.x, world.start.z, world.start.heading);
toStart();

let model = new CarModel(car, activeCarId);
model.setLivery(activeLiveryId);
model.setAtmosphere(activeAtmosphere);

const skids = new SkidMarks();
const arrows = new ForceArrows();
const groundScratch = createGroundSample();
const heightAt = (x: number, z: number) => ground.sample(x, z, groundScratch).height;
const debris = new Debris(heightAt);
const shreds = new Shreds(heightAt);
const steam = new Steam();
const nitroFlames = new NitroFlames(model.exhaustLocalPositions);
const lightTrails = new LightTrails(model.tailRibbonLocalPositions);
const speedLines = new SpeedLines();
const raceGuidanceArrow = races.group.getObjectByName('RaceGuidanceArrow');
const speedLinesMat = speedLines.mesh.material as THREE.MeshBasicMaterial;
const speedLinesCam = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() } as unknown as THREE.Camera;
const speedLinesOff = new THREE.Vector3();

scene.add(
  world.group,
  cyberSky.group,
  stuntRamps.group,
  races.group,
  model.root,
  model.loose,
  skids.mesh,
  arrows.group,
  debris.mesh,
  debris.sparksMesh,
  shreds.mesh,
  steam.group,
  nitroFlames.mesh,
  lightTrails.mesh,
  speedLines.mesh,
  cyberRain.mesh,
);

const rig = new CameraRig(canvas);
const audio = new CarAudio();
audio.setProfile(initialEntry.audioProfile);
const radio = new CyberRadio(audio);
const touch = new Touch();
// Phones allow sound only once a tap has ended
for (const type of ['pointerup', 'touchend', 'click']) addEventListener(type, () => audio.start());

const options: Option[] = [
  { label: 'Automatic gearbox', key: 'KeyO', get: () => driver.automatic, set: (on) => { driver.automatic = on; } },
  { label: 'Traction and stability', key: 'KeyT', get: () => car.tcEnabled, set: (on) => { car.tcEnabled = on; } },
  { label: 'ABS', key: 'KeyB', get: () => car.absEnabled, set: (on) => { car.absEnabled = on; } },
  { label: 'Sound', key: 'KeyU', get: () => !audio.muted, set: (on) => { if (on === audio.muted) audio.toggle(); } },
  { label: 'Tyre force arrows', key: 'KeyY', get: () => arrows.group.visible, set: (on) => { arrows.group.visible = on; } },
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

function buildRaceSummaries(): HudRaceRouteInfo[] {
  return races.routes.map((r) => ({
    id: r.id,
    name: r.name,
    gateCount: r.gates.length,
    description: r.subtitle,
    bestTime: races.getBestTime(r.id),
  }));
}

function clearTransientFx() {
  skids.clear();
  debris.clear();
  shreds.clear();
  steam.clear();
  nitroFlames.clear();
  lightTrails.clear();
  speedLines.clear();
}

const driver = new Driver(car, touch, (code) => {
  audio.start();
  const option = options.find((o) => o.key === code && !(code === 'KeyB' && car.flying));
  if (option) {
    option.set(!option.get());
    hud.toast(`${option.label} ${option.get() ? 'on' : 'off'}`);
  }
  switch (code) {
    case 'KeyC': hud.nextCamera(); break;
    case 'KeyG': hud.toggle('garage'); break;
    case 'KeyN': setAtmosphere(activeAtmosphere === 'night' ? 'dusk' : 'night'); break;
    case 'KeyR': hud.toggle('races'); break;
    case 'KeyM': hud.toggleRadio(); break;
    case 'KeyI': hud.toggle('telemetry'); break;
    case 'KeyP': repair(); break;
    case 'KeyV': hud.toggleFirstPerson(); break;
    case 'KeyL': hud.toggle('maps'); break;
    case 'KeyH': hud.toggle('menu'); break;
    case 'Backspace': restart(); break;
    case 'Escape': hud.escape(); break;
  }
});

let wheelsLost = 0;
let wasBoosting = false;
let wasFlying = false;
let lastSideflipCount = 0;
let lastSeenPopupId = 0;

function handleToggleFlight() {
  audio.start();
  const before = car.flying;
  const after = driver.toggleFlight();
  if (!before && !after && car.flightEnergy < 0.08) {
    hud.toast('// FLIGHT ENERGY RECHARGING', 1.1);
  }
  return after;
}

function handleSideflip(dir?: number) {
  audio.start();
  return driver.triggerSideflip(dir);
}

driver.onFlightToggle = (flying) => {
  wasFlying = flying;
  audio.start();
  audio.playCue('flight');
  hud.updateFlight();
  hud.toast(flying ? '// VTOL FLIGHT ENGAGED' : '// FLIGHT DISENGAGED', 1.3);
};
driver.onSideflip = () => {
  lastSideflipCount = car.sideflipCount;
  audio.start();
  audio.playCue('flip');
  hud.updateFlight();
};
touch.onToggleFlight = () => { handleToggleFlight(); };
touch.onSideflip = () => { handleSideflip(); };

function switchCar(nextId: CarId) {
  if (nextId === activeCarId) return;
  const entry = getCarEntry(nextId);
  const px = car.position.x;
  const pz = car.position.z;
  const q = car.orientation;
  const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
  const savedNitro = car.nitro;
  const isCockpit = rig.view === 'cockpit';

  scene.remove(model.root, model.loose);
  model.dispose();

  activeCarId = nextId;
  if (!userPickedLivery) {
    activeLiveryId = nextId === 'cybercab' ? Math.min(CYBERCAB_GOLD_LIVERY, CAR_LIVERIES.length - 1) : 0;
  }
  car = new Vehicle(entry.spec, ground, world.obstacles);
  car.setDriveMode(activeDriveMode);
  car.reset(px, pz, heading);
  car.nitro = savedNitro;

  model = new CarModel(car, nextId);
  model.setLivery(activeLiveryId);
  model.setAtmosphere(activeAtmosphere);
  model.setCockpitView(isCockpit);
  scene.add(model.root, model.loose);
  model.update(0, 0);

  // Pre-compile both exterior & cockpit shaders for the swapped car so toggling 1st/3rd never stalls
  const hiddenInModel: THREE.Object3D[] = [];
  model.root.traverse((obj) => {
    if (!obj.visible) {
      hiddenInModel.push(obj);
      obj.visible = true;
    }
  });
  renderer.compile(scene, rig.camera);
  for (let i = 0; i < hiddenInModel.length; i++) hiddenInModel[i].visible = false;

  driver.setCar(car);
  nitroFlames.setExhausts(model.exhaustLocalPositions);
  lightTrails.setAnchors(model.tailRibbonLocalPositions);
  clearTransientFx();
  score.resetCombo();
  audio.setProfile(entry.audioProfile);
  hud.setCar(car, nextId);
  hud.setLivery(activeLiveryId);
  hud.updateScore(score.getSnapshot());
  hud.updateNitro(car.nitro, car.boosting);
  hud.updateFlight();
  hud.updateSurface();
  rig.snap(car);
  rig.update(car, 0, model.driverEyeLocal);
  cyberRain.setNearCull(isCockpit ? 3.2 : 1.6);

  wheelsLost = 0;
  wasBoosting = false;
  wasFlying = false;
  lastSideflipCount = car.sideflipCount;
  lighting.markShadowDirty();
  hud.toast(`${entry.name} // ${entry.drivetrain} ${entry.id === 'cybercab' ? '750 Nm VTOL' : entry.power}`);
}

function setLivery(liveryId: number) {
  userPickedLivery = true;
  activeLiveryId = liveryId;
  model.setLivery(liveryId);
  hud.setLivery(liveryId);
  const liv = CAR_LIVERIES[liveryId];
  if (liv) hud.toast(`Livery: ${liv.name}`);
}

function setDriveMode(mode: DriveMode) {
  activeDriveMode = mode;
  car.setDriveMode(mode);
  hud.setDriveMode(mode);
  hud.toast(`Drive mode: ${mode.toUpperCase()}`);
}

function applyRain(on: boolean) {
  activeRainEnabled = on;
  cyberRain.setEnabled(on);
  cyberRain.setIntensity(on ? (activeAtmosphere === 'night' ? 1.0 : 0.72) : 0);
  hud.setRain(on);
}

function setAtmosphere(mode: AtmosphereMode, announce = true) {
  if (mode === activeAtmosphere) return;
  activeAtmosphere = mode;
  lighting.setMode(mode);
  model.setAtmosphere(mode);
  cyberSky.setAtmosphere(mode);
  world.setAtmosphere?.(mode);
  applyRain(mode === 'night');
  hud.setAtmosphere(mode);
  try {
    localStorage.setItem(ATMO_STORE, mode);
  } catch { /* private window */ }
  if (announce) {
    hud.toast(mode === 'night' ? 'ATMOSPHERE // MIDNIGHT' : 'ATMOSPHERE // NEON DUSK');
  }
}

function setRain(on: boolean, announce = true) {
  applyRain(on);
  if (announce) {
    hud.toast(on ? 'CYBER RAIN // ON' : 'CYBER RAIN // OFF');
  }
}

function startRace(routeId: string) {
  if (car.damage.wheels.some((w) => w.lost)) car.repair();
  const state = races.start(routeId, car, true);
  car.nitro = 1;
  driver.reset();
  score.resetCombo();
  hud.updateScore(score.getSnapshot());
  hud.updateNitro(car.nitro, car.boosting);
  hud.updateFlight();
  hud.updateSurface();
  rig.snap(car);
  clearTransientFx();
  model.update(0, 0);
  rig.update(car, 0, model.driverEyeLocal);
  if (raceGuidanceArrow) raceGuidanceArrow.visible = rig.view !== 'cockpit';
  wheelsLost = 0;
  wasBoosting = false;
  wasFlying = false;
  lastSideflipCount = car.sideflipCount;
  lighting.markShadowDirty();
  hud.updateRace(state, races.gateMarkers(), buildRaceSummaries());
  audio.playCue('gate');
  hud.toast(`${state.routeName} — GO!`, 2.0);
}

function stopRace() {
  races.stop();
  hud.updateRace(races.getState(), races.gateMarkers(), buildRaceSummaries());
}

const hud = new Hud({
  car,
  driver,
  touch,
  rig,
  world,
  map: mapId,
  options,
  carId: activeCarId,
  cars: CAR_CATALOG.map((c) => ({
    id: c.id,
    name: c.name,
    subtitle: c.subtitle,
    drivetrain: c.drivetrain,
    power: c.id === 'cybercab' ? '750 Nm' : c.power,
    weight: c.weight,
  })),
  liveries: CAR_LIVERIES.map((l) => ({
    id: l.id,
    name: l.name,
    bodyColor: l.swatch,
    accentColor: l.accentSwatch,
  })),
  liveryId: activeLiveryId,
  driveMode: activeDriveMode,
  atmosphere: activeAtmosphere,
  rainEnabled: activeRainEnabled,
  races: buildRaceSummaries(),
  radioEnabled: radio.enabled,
  onRepair: repair,
  onRestart: restart,
  onGo: go,
  onSwitchCar: (id) => switchCar(id as CarId),
  onSetLivery: setLivery,
  onSetDriveMode: setDriveMode,
  onSetAtmosphere: (mode) => setAtmosphere(mode),
  onSetRain: (on) => setRain(on),
  onStartRace: startRace,
  onStopRace: stopRace,
  onToggleRadio: () => {
    audio.start();
    return radio.toggle();
  },
  onToggleFlight: () => { handleToggleFlight(); },
  onSideflip: () => { handleSideflip(); },
  onSetAscend: (held) => { driver.uiAscend = held; },
  onSetDescend: (held) => { driver.uiDescend = held; },
});
hud.setStuntRamps(stuntRamps.rampMarkers());
hud.updateScore(score.getSnapshot());
hud.updateNitro(car.nitro, car.boosting);
hud.updateFlight();
rig.snap(car);

function syncCameraMode(view: View) {
  const isCockpit = view === 'cockpit';
  model.setCockpitView(isCockpit);
  cyberRain.setNearCull(isCockpit ? 3.2 : 1.6);
  if (raceGuidanceArrow) raceGuidanceArrow.visible = !isCockpit;
  speedLinesMat.opacity = isCockpit ? 0.56 : 0.85;
  hud.syncCameraView(view);
}
rig.onViewChange = syncCameraMode;
syncCameraMode(rig.view);

function restart() {
  if (races.getState().active) stopRace();
  if (car.damage.wheels.some((w) => w.lost)) car.repair(); // it could not drive away
  toStart();
  driver.reset();
  score.resetCombo();
  hud.updateScore(score.getSnapshot());
  hud.updateNitro(car.nitro, car.boosting);
  hud.updateFlight();
  hud.updateSurface();
  rig.snap(car);
  clearTransientFx();
  world.reset();
  model.update(0, 0);
  rig.update(car, 0, model.driverEyeLocal);
  wheelsLost = 0;
  wasBoosting = false;
  wasFlying = false;
  lastSideflipCount = car.sideflipCount;
  lighting.markShadowDirty();
}

/** To a spot picked on the map, in the state the car is in unless it could not drive on */
function go(to: Pose) {
  if (races.getState().active) stopRace();
  if (car.damage.wheels.some((w) => w.lost)) car.repair();
  car.reset(to.x, to.z, to.heading);
  driver.reset();
  score.resetCombo();
  hud.updateScore(score.getSnapshot());
  hud.updateNitro(car.nitro, car.boosting);
  hud.updateFlight();
  hud.updateSurface();
  rig.snap(car);
  clearTransientFx();
  model.update(0, 0);
  rig.update(car, 0, model.driverEyeLocal);
  wheelsLost = 0;
  wasBoosting = false;
  wasFlying = false;
  lastSideflipCount = car.sideflipCount;
  lighting.markShadowDirty();
}

function repair() {
  car.repair();
  debris.clear();
  shreds.clear();
  steam.clear();
  wheelsLost = 0;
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

function tick(dt: number) {
  driver.update(dt);
  car.update(driver.controls, dt);

  const frameG = car.crash.frameG;
  if (frameG > 2) {
    const strength = Math.min(frameG / 35, 1);
    audio.impact(strength);
    rig.addShake(strength);
    if (strength > 0.15) debris.burst(car.crash.point, car.velocity, strength);
    else debris.burstSparks(car.crash.point, car.velocity, strength);
    shadowHold = 2.5;
  }

  // Evaluate style scoring BEFORE zeroing car.crash.frameG so smash & crash-break read peak G
  const scoreSnap = score.update(car, dt, frameG);
  car.crash.frameG = 0;

  if (car.boosting && !wasBoosting) audio.playCue('nitro');
  wasBoosting = car.boosting;
  if (car.flying !== wasFlying) {
    wasFlying = car.flying;
    audio.playCue('flight');
  }
  if (car.sideflipCount > lastSideflipCount) {
    lastSideflipCount = car.sideflipCount;
    audio.playCue('flip');
  } else if (car.sideflipCount < lastSideflipCount) {
    lastSideflipCount = car.sideflipCount;
  }

  if (scoreSnap.justBanked || scoreSnap.justMilestone) audio.playCue('combo');
  for (let i = 0; i < scoreSnap.popupCount; i++) {
    const p = scoreSnap.popups[i];
    if (p.id > lastSeenPopupId) {
      lastSeenPopupId = p.id;
      const tone = p.kind === 'bank' ? 'bank' : p.kind === 'break' ? 'fail' : 'stunt';
      const text = p.kind === 'break'
        ? p.label
        : p.points > 0
          ? `${p.label} +${Math.round(p.points).toLocaleString('en-US')}`
          : p.label;
      hud.pushScorePopup(text, tone, p.duration);
    }
  }
  hud.updateScore(scoreSnap);
  hud.updateNitro(car.nitro, car.boosting);
  hud.updateFlight(car.flightEnergy, car.flying, car.altitude, car.sideflipCooldown, car.sideflipActive);

  const raceState = races.update(car, dt);
  if (raceState.justFinished) {
    audio.playCue('finish');
    hud.updateRace(raceState, races.gateMarkers(), buildRaceSummaries());
  } else if (raceState.justPassedGate) {
    audio.playCue('gate');
    hud.updateRace(raceState, races.gateMarkers());
  } else if (raceState.active) {
    hud.updateRace(raceState, races.gateMarkers());
  }

  debris.sparks(car, dt);
  debris.gravel(car, dt);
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
  stuntRamps.update(dt);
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
// NitroFlames, LightTrails, SpeedLines, RaceManager gates/arrows, StuntRamps, CyberSky, and
// cyberpunk emissive/glow/wet-road materials) so driving or boosting never triggers shader stalls.
model.update(0, 0);
rig.update(car, 0, model.driverEyeLocal);
cyberSky.update(0, car.position.x, car.position.z);
cyberRain.update(0, rig.camera.position, car.velocity);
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
  nitroFlames.update(car, dt);
  lightTrails.update(car, dt);
  arrows.update(car);
  audio.update(car);
  if (radio.enabled) radio.setIntensity(Math.min(car.speed / 70, 1), car.boosting);
  rig.update(car, dt, model.driverEyeLocal);
  if (rig.view === 'cockpit') {
    speedLinesCam.quaternion.copy(rig.camera.quaternion);
    speedLinesOff.set(0, 0.55, 3.0).applyQuaternion(rig.camera.quaternion);
    speedLinesCam.position.copy(rig.camera.position).add(speedLinesOff);
    speedLines.update(car, speedLinesCam, dt);
  } else {
    speedLines.update(car, rig.camera, dt);
  }
  cyberRain.update(dt, rig.camera.position, car.velocity);
  cyberSky.update(dt, car.position.x, car.position.z);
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
if (import.meta.env.DEV) {
  Object.assign(window, {
    game: {
      get car() { return car; },
      get model() { return model; },
      get carId() { return activeCarId; },
      get atmosphere() { return activeAtmosphere; },
      get rainEnabled() { return activeRainEnabled; },
      hud,
      driver,
      rig,
      lighting,
      tick,
      world,
      renderer,
      scene,
      restart,
      switchCar,
      flight(on?: boolean) {
        if (on === undefined) return handleToggleFlight();
        const prev = car.flying;
        car.setFlying(on);
        if (car.flying !== prev) driver.onFlightToggle?.(car.flying);
        hud.updateFlight();
        return car.flying;
      },
      sideflip: handleSideflip,
      setLivery,
      setDriveMode,
      setAtmosphere,
      setRain,
      startRace,
      stopRace,
      races,
      score,
      stuntRamps,
      cyberSky,
      cyberRain,
      skids,
      debris,
      steam,
      nitroFlames,
      lightTrails,
      speedLines,
      audio,
      radio,
    },
  });
}
