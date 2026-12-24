import * as THREE from 'three';
import { CarAudio } from './audio/carAudio';
import { Driver } from './input';
import { CAR_SPECS, CARS, type CarId } from './physics/carSpec';
import { createGroundSample, type Ground } from './physics/ground';
import { Vehicle } from './physics/vehicle';
import { CameraRig } from './render/cameras';
import { CarModel } from './render/carModel';
import { Debris, Sparks } from './render/debris';
import { ForceArrows } from './render/forceArrows';
import { setupLighting } from './render/lighting';
import { CAR_SHADE, loadPhotos, reglaze, shatter } from './render/photo';
import { chosenQuality, COST, type Quality, saveQuality } from './render/quality';
import { StreetMirror } from './render/reflections';
import { SkidMarks } from './render/skidMarks';
import { DUST, Smoke } from './render/smoke';
import { Hud, NAMES, type Option } from './ui/hud';
import { Touch } from './ui/touch';
import type { WheelHost } from './wheel/link';
import type { Pose } from './world/landing';
import { chosenCar, chosenMap, openMap } from './world/maps';

export async function startGame(): Promise<void> {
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
  const cost = COST[chosenQuality()];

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

  // --- Sky, sun, aerial perspective and reflections
  const lighting = setupLighting(renderer, scene, {
    shadowReach: world.shadowReach,
    haze: world.haze,
    handheld,
    nearShadow: cost.nearShadow,
  });
  const mirror = cost.reflections ? new StreetMirror(renderer, scene, cost.reflections) : undefined;
  let shadowHold = 0;

  // --- World and car
  const carId = chosenCar(mapId);
  const carName = CARS.find((c) => c.id === carId)?.name ?? carId;
  const car = new Vehicle(CAR_SPECS[carId], world.ground, world.obstacles);
  const toStart = () => car.reset(world.start.x, world.start.z, world.start.heading);
  toStart();
  const model = new CarModel(car);
  const skids = new SkidMarks(cost.marks);
  const arrows = new ForceArrows();
  const groundScratch = createGroundSample();
  const heightHelper = (world.ground as Ground & { heightAt?: (x: number, z: number) => number }).heightAt;
  const heightAt = heightHelper
    ? (x: number, z: number) => heightHelper.call(world.ground, x, z)
    : (x: number, z: number) => world.ground.sample(x, z, groundScratch).height;
  const debris = new Debris(world.ground, world.obstacles, cost.debris, cost.nearShadow > 0, cost.dice);
  const sparks = new Sparks(heightAt, cost.debris * 5);
  const smoke = new Smoke(heightAt, cost.smoke, cost.nearShadow > 0);
  scene.add(world.group, model.root, model.loose, skids.mesh, arrows.group, debris.group, sparks.mesh, smoke.mesh);

  const rig = new CameraRig(canvas, model.eye);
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

  let wheelHost: WheelHost | null = null;
  let wheelStarting = false;

  async function startPhoneWheel() {
    if (wheelStarting) return;
    stopPhoneWheel();
    wheelStarting = true;
    hud.setPhoneWheelStatus({ state: 'connecting' });
    try {
      const [{ WheelHost }, { qrSvg }] = await Promise.all([
        import('./wheel/link'),
        import('./wheel/qr'),
      ]);
      const host = new WheelHost({
        onStatus: (st) => {
          const svg = st.state === 'waiting' ? qrSvg(st.url) : undefined;
          hud.setPhoneWheelStatus(st, svg);
        },
        onShift: (step) => driver.shift(step),
        onCamera: () => hud.nextCamera(),
        onRestart: () => restart(),
        onConnect: (mode) => {
          audio.start();
          hud.closeMenu();
          hud.toast(mode === 'direct' ? 'Phone wheel connected (Direct)' : 'Phone wheel connected', 2.4);
        },
      });
      wheelHost = host;
      driver.remote = host.input;
      await host.start();
    } catch {
      /* Error status already emitted by WheelHost */
    } finally {
      wheelStarting = false;
    }
  }

  function stopPhoneWheel() {
    if (wheelHost) {
      wheelHost.close();
      wheelHost = null;
    }
    driver.remote = undefined;
    hud.setPhoneWheelStatus({ state: 'closed' });
  }

  addEventListener('beforeunload', () => wheelHost?.close());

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
  const hud = new Hud({
    onCar: chooseCar,
    onQuality: repaint,
    car,
    carId,
    driver,
    touch,
    rig,
    world,
    map: mapId,
    options,
    onRepair: repair,
    onRestart: restart,
    onGo: go,
    onPhoneWheel: () => void startPhoneWheel(),
    onPhoneWheelStop: stopPhoneWheel,
  });
  rig.snap(car);

  /** The picture is set up once, at the start: open the page again, at the same spot */
  const SPOT = 'car-simulator-spot';
  function saveSpot() {
    facing.set(0, 0, 1).applyQuaternion(car.orientation);
    try {
      sessionStorage.setItem(SPOT, JSON.stringify({ map: mapId, x: car.position.x, z: car.position.z, heading: Math.atan2(facing.x, facing.z) }));
    } catch { /* then from the start */ }
  }

  function repaint(quality: Quality) {
    if (quality === chosenQuality()) return;
    saveQuality(quality);
    saveSpot();
    location.reload();
  }

  function chooseCar(nextCar: CarId) {
    if (nextCar === carId) return;
    saveSpot();
    location.search = `?map=${encodeURIComponent(mapId)}&car=${encodeURIComponent(nextCar)}`;
  }

  function restart() {
    if (car.damage.wheels.some((w) => w.lost)) car.repair(); // it could not drive away
    toStart();
    rig.snap(car);
    skids.clear();
    world.reset();
    reglaze();
    debris.clear();
    sparks.clear();
    smoke.clear();
    lighting.markShadowDirty();
  }

  /** To a spot picked on the map, in the state the car is in unless it could not drive on */
  function go(to: Pose) {
    if (car.damage.wheels.some((w) => w.lost)) car.repair();
    car.reset(to.x, to.z, to.heading);
    rig.snap(car);
    skids.clear();
    debris.clear();
    sparks.clear();
    smoke.clear();
    lighting.markShadowDirty();
  }

  function repair() {
    car.repair();
    debris.clear();
    sparks.clear();
    smoke.clear();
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

  try {
    const spot = JSON.parse(sessionStorage.getItem(SPOT) ?? 'null');
    sessionStorage.removeItem(SPOT);
    if (spot?.map === mapId) go(spot);
  } catch { /* from the start */ }

  let wheelsLost = 0;
  let sinceDust = 1;
  let sinceScar = 1;
  const still = new THREE.Vector3();
  function tick(dt: number) {
    driver.update(dt);
    car.update(driver.controls, dt);
    if (car.crash.frameG > 2) {
      const strength = Math.min(car.crash.frameG / 35, 1);
      audio.impact(strength);
      rig.crash(car.crash.frameG);
      debris.crash(car.crash.point, car, strength);
      if (strength > 0.3) {
        if (sinceDust > 0.5) smoke.burst(car.crash.point, car.velocity, DUST, strength);
        sinceDust = 0;
        sparks.crash(car.crash.point, car, strength);
      }
      const { on, point } = car.crash;
      if (on?.glazed && sinceScar > 0.35 && strength > 0.1) {
        shatter(point, 0.9 + 2.2 * strength);
        debris.glass(point.clone().setY(point.y + 0.7), still, 0.4 + 0.6 * strength, 0.5, 0.6);
        audio.shatter('glass', 0.4 + strength);
        sinceScar = 0;
      }
      shadowHold = 2.5;
    }
    for (const b of car.blows) if (!world.trees?.bruise(b)) world.breakage.feed(b);
    car.blows.length = 0;
    sinceScar += dt;
    const panes = debris.windows(car);
    if (panes) audio.shatter('glass', 0.3 + 0.2 * panes);
    car.crash.frameG = 0;
    sinceDust += dt;
    sparks.scrape(car, dt);
    sparks.update(dt);
    const burst = debris.shed(car);
    debris.gravel(car, dt);
    debris.update(car, dt);
    for (let i = 0; i < burst.length; i++) smoke.burst(car.wheels[burst[i]].contact, car.velocity, DUST, 0.3);
    if (burst.length) {
      audio.tyreBurst();
      hud.toast(burst.length > 1 ? `${burst.length} tyres burst` : `${NAMES[burst[0]]} tyre burst`);
    }
    let lost = 0;
    const dmgWheels = car.damage.wheels;
    for (let i = 0; i < dmgWheels.length; i++) if (dmgWheels[i].lost) lost++;
    if (lost > wheelsLost) hud.toast(`${lost > 1 ? `${lost} wheels` : 'Wheel'} torn off. Repair to drive on`);
    wheelsLost = lost;
    smoke.update(car, rig.camera.position, dt);
    world.update(car.position, car.orientation, car.velocity, dt);
    const chips = world.trees?.chips;
    if (chips?.length) world.breakage.events.push(...chips.splice(0));
    for (const b of world.breakage.events) {
      if (b.kind === 'metal') audio.impact(b.size * 0.5);
      else if (b.kind !== 'wood') audio.shatter(b.kind, b.size);
      if (b.kind === 'wood') debris.crumble(b.at, b.v, b.size, true);
      if (b.kind === 'glass') debris.glass(b.at, b.v, b.size);
      if (b.kind === 'concrete') {
        debris.crumble(b.at, b.v, b.size);
        if (b.size < 0.2) continue;
        if (sinceDust > 0.12) smoke.burst(b.at, b.v, DUST, 0.4 + 0.8 * b.size);
        sinceDust = 0;
      }
    }
    world.breakage.events.length = 0;
    const thud = world.thud?.() ?? 0;
    if (thud > 0) audio.impact(thud * 0.6);
    skids.update(car, dt);
    if (world.lost(car.position)) {
      restart();
      hud.toast('Into the water! Back to the start');
    }
  }

  /** What the car's own reflections leave out */
  const unseen = [model.root, model.loose, arrows.group, smoke.mesh, sparks.mesh];
  const facing = new THREE.Vector3();
  function shade() {
    facing.set(0, 0, 1).applyQuaternion(car.orientation);
    CAR_SHADE.value.set(car.position.x, car.position.y - car.spec.cgHeight, car.position.z, Math.atan2(facing.x, facing.z));
  }

  function updateLighting(dt = 0) {
    if (shadowHold > 0) shadowHold = Math.max(0, shadowHold - dt);
    lighting.update(
      dt,
      car.position,
      rig.camera,
      car.orientation,
      shadowHold > 0 || car.parts.loose.length > 0 || debris.moving || !!world.stirring,
    );
  }

  // Pre-compile all shader programs behind the loading screen (including initially hidden effects & LOD chunks)
  // so driving, skidding, crashing, or approaching distant groves never triggers mid-drive shader stalls.
  model.update(0);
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

    wheelHost?.poll(now);
    tick(dt);
    model.update(driver.controls.brake);
    model.sit(rig.view === 'cockpit', now / 1000);
    arrows.update(car);
    audio.update(car);
    rig.update(car, dt);
    updateLighting(dt);
    hud.update(dt);
    if (wheelHost) {
      const g = car.drivetrain.shifting ? car.drivetrain.targetGear : car.drivetrain.gear;
      wheelHost.sendTelemetry({
        speed: Math.abs(car.forwardSpeed) * 3.6,
        rpm: car.drivetrain.engine.rpm,
        redline: car.drivetrain.engine.spec.redlineRpm,
        limiter: car.drivetrain.engine.spec.limiterRpm,
        gear: g < 0 ? 'R' : g === 0 ? 'N' : String(g),
        auto: driver.automatic,
        car: carName,
      }, now);
    }
    shade();
    renderer.render(scene, rig.camera);
    mirror?.update(car.position, unseen, lighting.sky);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame((now) => {
    last = now;
    frame(now);
    // The first picture takes longest. Once it is there, the loading screen fades.
    loading.classList.add('done');
    setTimeout(() => loading.remove(), 600);
    void loadPhotos(renderer);
  });

  // Handle for poking at the simulation from the console during development
  if (import.meta.env.DEV) Object.assign(window, { game: { hud, car, carId, driver, rig, tick, world, renderer, scene, restart, lighting, smoke, debris, skids, model } });
}
