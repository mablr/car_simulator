import * as THREE from 'three';
import { CarAudio } from './audio/carAudio';
import { Driver } from './input';
import { CAR_SPECS, CARS, F1_2023_CARS, type CarId } from './physics/carSpec';
import type { Controls } from './physics/vehicle';
import { createGroundSample, type Ground } from './physics/ground';
import type { Obstacle } from './physics/obstacles';
import { Timber } from './physics/timber';
import { Vehicle } from './physics/vehicle';
import { Arcs } from './render/arcs';
import { Bounce } from './render/bounce';
import { CameraRig } from './render/cameras';
import { CarModel } from './render/carModel';
import { CLIMATE } from './render/climate';
import { CarShape } from './render/carShape';
import { rehearse } from './render/rehearsal';
import { Debris, Sparks } from './render/debris';
import { ForceArrows } from './render/forceArrows';
import { Climate } from './render/climate';
import type { Clouds } from './render/clouds';
import { paintClouds, setupLighting } from './render/lighting';
import { rouse, shadowKinds, takeLate } from './render/late';
import { airThickness, Lens } from './render/lens';
import { GpuClock } from './render/gpuQueries';
import { Early, seenFrom } from './render/early';
import { exposeWorld, Living } from './render/living';
import { sortDraws } from './render/order';
import { drawFresh } from './render/pass';
import { CAR_SHADE, expectPhotos, loadPhotos, reglaze, shatter, texturesSettled } from './render/photo';
import { chosenQuality, effectiveCost, isHandheld, type Quality, saveQuality, Sharpness, Thrift } from './render/quality';
import { Cockpit } from './render/cockpit';
import { StreetMirror } from './render/reflections';
import { meetPrograms, sendLess } from './render/send';
import { SkidMarks } from './render/skidMarks';
import { slimShadow } from './render/textureStream';
import { CHAFF, DUST, Smoke } from './render/smoke';
import { StillScene } from './render/stillScene';
import { Straw } from './render/straw';
import { VolumetricBeams } from './render/volumetricBeams';
import { Hud, NAMES, type Option } from './ui/hud';
import { LandscapeGuard, tryLockLandscape } from './ui/landscapeGuard';
import { t, type Text } from './ui/i18n';
import { Touch } from './ui/touch';
import type { WheelHost } from './wheel/link';
import type { SpaRaceSession } from './multiplayer/spaMultiplayer';
import type { CarNetState, RaceResults, RaceStanding } from './multiplayer/protocol';
import type { CarPose, RemoteCarsManager, RemoteCarsUpdateOptions } from './multiplayer/remoteCars';
import type { RaceOverlay } from './multiplayer/raceOverlay';
import type { WinnerCinematic } from './multiplayer/raceCinematic';
import type { Break } from './world/breakage';
import type { Pose } from './world/landing';
import { chosenCar, chosenMap, openMap } from './world/maps';
import { sightline } from './world/sightline';

const BLUR = 'car-simulator-blur';
/** Off from the start for those who ask their device for less movement */
function readBlur() {
  try {
    const saved = localStorage.getItem(BLUR);
    if (saved) return saved === 'on';
  } catch { /* private window */ }
  return !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const BLOOM = 'car-simulator-bloom';
/** Multi-mip HDR bloom preference (Desktop High only; on by default) */
function readBloom() {
  try {
    const saved = localStorage.getItem(BLOOM);
    if (saved) return saved === 'on';
  } catch { /* private window */ }
  return true;
}

const HEAD = 'car-simulator-head';
/** Whether the head sways with the car, for the view from the driver's seat */
function readHead() {
  try {
    const saved = localStorage.getItem(HEAD);
    if (saved) return saved === 'on';
  } catch { /* private window */ }
  return !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export async function startGame(mpSession?: SpaRaceSession): Promise<void> {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  // Phones and tablets have dense screens but less power to fill them
  const handheld = isHandheld();
  const cost = effectiveCost(chosenQuality(), handheld);
  const renderer = new THREE.WebGLRenderer({
    canvas,
    // The lens smooths edges on a sheet of its own. On high-DPI mobile screens, skip WebGL MSAA to cut GPU fill cost.
    antialias: !handheld && !cost.air,
    // and has a depth of its own
    depth: !cost.air,
    powerPreference: 'high-performance',
    stencil: false,
  });
  sendLess(renderer);
  const maxDpr = Math.min(devicePixelRatio || 1, handheld ? 1.5 : 2);
  // The lens draws a smaller picture larger, along its edges. Without it the browser does, and that is not pretty.
  const minDpr = handheld ? 0.7 : cost.air ? maxDpr * (cost.steady ? 0.5 : 0.55) : 1;
  const thrift = new Thrift(handheld);
  // A phone begins a little below its best, and gets there once it has shown that it can
  // and a huge screen starts with about as many dots as a common one. A picture that adds up over time starts with half the dots.
  const startDpr = handheld ? Math.min(maxDpr, 1.15) : cost.air ? Math.max(minDpr, maxDpr * Math.min(cost.steady ? 0.7 : 1, Math.sqrt((cost.steady ? 2.6e6 : 4.2e6) / (innerWidth * innerHeight * maxDpr ** 2 || 1)))) : maxDpr;
  const sharpness = new Sharpness(startDpr, minDpr, maxDpr, handheld);
  const clock = new GpuClock(renderer);
  renderer.setPixelRatio(cost.air ? maxDpr : sharpness.ratio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  sortDraws(renderer);

  // Guard WebGL context loss early so preventDefault() always fires even during map load
  let contextLost = false;
  let onContextLostHook: (() => void) | undefined;
  let onContextRestoredHook: (() => void) | undefined;
  let onPortraitChangeHook: ((blocked: boolean) => void) | undefined;
  const landscape = new LandscapeGuard((blocked) => {
    onPortraitChangeHook?.(blocked);
  }, handheld);
  let portraitBlocked = landscape.blocked;
  if (handheld) {
    const lockOnce = () => {
      if (!landscape.blocked) void tryLockLandscape(false);
    };
    addEventListener('pointerdown', lockOnce, { once: true, passive: true });
  }
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
    onContextLostHook?.();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    // three.js starts over with a new list of programs, also while the map is still loading
    sendLess(renderer);
    onContextRestoredHook?.();
  });

  // Screen Wake Lock on handheld touch devices to prevent auto-dimming mid-drive
  let wakeLock: WakeLockSentinel | null = null;
  let wakeLockRequesting = false;
  async function acquireWakeLock() {
    if (!handheld || document.hidden || wakeLock || wakeLockRequesting) return;
    const api = navigator.wakeLock as { request(type: 'screen'): Promise<WakeLockSentinel> } | undefined;
    if (!api) return;
    wakeLockRequesting = true;
    try {
      const sentinel = await api.request('screen');
      if (document.hidden) {
        await sentinel.release().catch(() => {});
        return;
      }
      wakeLock = sentinel;
      sentinel.addEventListener('release', () => {
        if (wakeLock === sentinel) wakeLock = null;
      });
    } catch {
      /* unsupported, low battery, or denied */
    } finally {
      wakeLockRequesting = false;
    }
  }
  function releaseWakeLock() {
    const current = wakeLock;
    wakeLock = null;
    void current?.release().catch(() => {});
  }
  expectPhotos(renderer);
  if (handheld) addEventListener('pagehide', releaseWakeLock);

  // Or three.js would work out anew in each picture where a thousand things are that never move
  const scene = new THREE.Scene();
  scene.matrixAutoUpdate = false;

  const mapId = mpSession ? 'spa' : chosenMap();
  const loading = document.getElementById('loading')!;
  const status = loading.querySelector('p')!;
  status.textContent = t('Loading');
  /** Say what is going on, and give the browser time to show it. No frames come while the page is hidden. */
  const say = (text: Text) => {
    status.textContent = t(text);
    return new Promise<void>((shown) => {
      requestAnimationFrame(() => setTimeout(shown));
      setTimeout(shown, 100);
    });
  };
  const mpModulesPromise = mpSession
    ? Promise.all([
        import('./multiplayer/remoteCars'),
        import('./multiplayer/raceOverlay'),
        import('./multiplayer/raceCinematic'),
        import('./multiplayer/protocol'),
        import('./multiplayer/spaRecovery'),
      ])
    : null;
  const climate = new Climate();
  let clouds: Clouds | undefined;
  const world = await openMap(mapId, async (name) => {
    loading.querySelector('h1')!.textContent = name;
    await say('Building the streets');
    // Not before that, or the words would only be shown when the sky is done
    clouds = paintClouds(renderer, handheld);
  }).catch((e: unknown) => {
    const back = Object.assign(document.createElement('a'), { href: './', textContent: t('Main menu') });
    loading.classList.add('stopped');
    status.textContent = `${t('The map could not be loaded.')} ${e instanceof Error ? e.message : ''}`;
    loading.append(back);
    throw e;
  });
  await say('Starting the engine');

  // --- Sky, sun, aerial perspective and reflections
  const lighting = setupLighting(renderer, scene, {
    shadowReach: world.shadowReach,
    haze: world.haze,
    handheld,
    sheet: cost.air > 0,
    climate,
    clouds,
    town: !!world.lamps?.at.length,
  });
  scene.traverse((o) => { if (o instanceof THREE.DirectionalLight && o.castShadow) slimShadow(o.shadow); });
  const mirror = cost.reflections ? new StreetMirror(renderer, scene, cost.reflections) : undefined;
  let blur = readBlur();
  let bloomPref = readBloom();
  const lens = cost.air ? new Lens(renderer, lighting.sun, 4, handheld ? 8 : cost.air, handheld ? 5 : cost.blur, cost.bloom && bloomPref, cost.shade, cost.steady) : undefined;
  if (lens) {
    lens.blur = blur;
    lens.scale = sharpness.ratio / maxDpr;
  }
  // Starts now, so that it is done by the time the first picture is shown
  const bounce = new Bounce(renderer, world, { spots: cost.bounceSpots, rays: cost.bounceRays });
  let shadowHold = 0;
  scene.add(world.group);
  exposeWorld(world.group, cost, handheld);
  // About where the car will be seen from
  const early = new Early(renderer, scene, seenFrom(world.start, world.ground.sample(world.start.x, world.start.z, createGroundSample()).height), () => lens?.prepare() ?? null);

  // --- World and car
  const carId: CarId = mpSession ? mpSession.car : chosenCar(mapId);
  const carName = CARS.find((c) => c.id === carId)?.name ?? CAR_SPECS[carId].name ?? carId;
  const car = new Vehicle(CAR_SPECS[carId], world.ground, world.obstacles);
  const myGrid = mpSession
    ? (mpSession.grid.find((g) => g.id === mpSession.selfId) ?? mpSession.grid[0])
    : undefined;
  const toStart = () =>
    myGrid
      ? car.reset(myGrid.x, myGrid.z, myGrid.heading)
      : car.reset(world.start.x, world.start.z, world.start.heading);
  toStart();
  const gridPos = mpSession ? car.position.clone() : null;
  const gridQuat = mpSession ? car.orientation.clone() : null;
  const model = new CarModel(car);
  early.look();
  const beams = new VolumetricBeams(car.spec);
  model.root.add(beams.group);
  const skids = new SkidMarks(cost.marks);
  const arrows = new ForceArrows();
  const groundScratch = createGroundSample();
  const heightHelper = (world.ground as Ground & { heightAt?: (x: number, z: number) => number }).heightAt;
  const heightAt = heightHelper
    ? (x: number, z: number) => heightHelper.call(world.ground, x, z)
    : (x: number, z: number) => world.ground.sample(x, z, groundScratch).height;
  const debris = new Debris(world.ground, world.obstacles, cost.debris, cost.fineSurroundings, cost.dice);
  const sparks = new Sparks(heightAt, cost.debris * 5);
  const arcs = new Arcs(cost.arcs, sparks);
  const straw = world.bales ? new Straw(cost.straw, world.ground, heightAt, world.obstacles, cost.fineSurroundings) : undefined;
  const smoke = new Smoke(heightAt, cost.smoke, cost.fineSurroundings);
  // What flies about meets the car as it is at that moment
  const shape = new CarShape(car);
  shape.follow(car, 0);
  debris.shape = sparks.shape = shape;
  if (straw) straw.shape = shape;
  debris.dress(carId);
  debris.rehearse(car);
  rehearse(car, model, heightAt, cost.debris, cost.dice);
  model.prepare(cost.dice * 1.3);
  early.look();
  scene.add(model.root, model.loose, skids.mesh, arrows.group, debris.group, sparks.mesh, smoke.mesh, arcs.mesh);
  if (straw) scene.add(straw.group);

  if (lens) {
    lens.movers.car = model.root;
    lens.movers.heaps.push(model.loose);
    debris.tell(lens.movers);
    sparks.tell(lens.movers);
    world.breakage?.tell(lens.movers);
    lens.waterLevel = world.water?.level;
    lens.cloud = smoke.cloud;
    if (world.lamps) lens.lamps = { ...world.lamps, heightAt, shine: world.breakage?.shine, clear: sightline(world.obstacles) };
  }
  const living = new Living(renderer, scene, world, car, model, lighting.climate, smoke, heightAt, cost, shape);
  const cockpit = new Cockpit(renderer, car, model, lighting.sun, cost, lens?.sheet);
  early.look();

  const rig = new CameraRig(canvas, model.eye);
  debris.watch(rig.camera);
  const audio = new CarAudio();
  smoke.shape = shape;
  const { churn } = debris;
  churn.meet(shape);
  churn.dust = (at, v, much, colour) => smoke.strike(at, v, much, colour);
  churn.stick = (x, y, z, wide, much) => living.grime.splash(x, y, z, wide, much);
  churn.knock = (strength, light) => audio.play('metal', 0.35 * strength, { pitch: 1.5 + 1.1 * light });
  const touch = new Touch();
  // Unlock Web Audio & request Screen Wake Lock on the very first touch/gesture (iOS Safari & Android Chrome)
  const unlockGesture = () => {
    audio.start();
    if (handheld) void acquireWakeLock();
  };
  for (const type of ['touchstart', 'pointerdown', 'pointerup', 'touchend', 'click']) {
    addEventListener(type, unlockGesture, { passive: true });
  }

  const options: Option[] = [
    { group: 'aids', label: 'Automatic gearbox', key: 'KeyX', get: () => driver.automatic, set: (on) => { driver.automatic = on; } },
    { group: 'aids', label: 'Traction and stability', key: 'KeyT', get: () => car.tcEnabled, set: (on) => { car.tcEnabled = on; } },
    { group: 'aids', label: 'ABS', key: 'KeyB', get: () => car.absEnabled, set: (on) => { car.absEnabled = on; } },
    { group: 'extras', label: 'Sound', key: 'KeyN', get: () => !audio.muted, set: (on) => { if (on === audio.muted) audio.toggle(); } },
    { group: 'extras', label: 'Tyre force arrows', key: 'KeyF', get: () => arrows.group.visible, set: (on) => { arrows.group.visible = on; } },
  ];

  rig.head.moves = readHead();
  options.push({
    group: 'extras',
    label: 'Head movement',
    get: () => rig.head.moves,
    set: (on) => {
      rig.head.moves = on;
      try { localStorage.setItem(HEAD, on ? 'on' : 'off'); } catch { /* private window */ }
    },
  });
  if (lens) {
    options.push({
      group: 'extras',
      label: 'Motion blur',
      get: () => blur,
      set: (on) => {
        blur = on;
        lens.blur = on;
        try { localStorage.setItem(BLUR, on ? 'on' : 'off'); } catch { /* private window */ }
      },
    });
    if (cost.bloom) {
      options.push({
        group: 'extras',
        label: 'Bloom',
        get: () => bloomPref,
        set: (on) => {
          bloomPref = on;
          lens.bloom = on;
          try { localStorage.setItem(BLOOM, on ? 'on' : 'off'); } catch { /* private window */ }
        },
      });
    }
  }
  if (document.fullscreenEnabled && matchMedia('(any-pointer: coarse)').matches) {
    options.push({
      group: 'extras',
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
  const WHEEL_SESSION_KEY = 'car-simulator-wheel-session';

  function readSavedWheel(): { room: string; brokerIdx: number; paired: boolean } | null {
    try {
      const raw = sessionStorage.getItem(WHEEL_SESSION_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw) as { room?: unknown; brokerIdx?: unknown; paired?: unknown } | null;
      if (
        !obj ||
        typeof obj.room !== 'string' ||
        !/^[a-z0-9]{4,16}$/i.test(obj.room) ||
        typeof obj.brokerIdx !== 'number' ||
        !Number.isInteger(obj.brokerIdx) ||
        obj.brokerIdx < 0 ||
        typeof obj.paired !== 'boolean'
      ) {
        return null;
      }
      return { room: obj.room, brokerIdx: obj.brokerIdx, paired: obj.paired };
    } catch {
      return null;
    }
  }

  async function startPhoneWheel(resume?: { room: string; brokerIdx: number }) {
    if (wheelStarting) return;
    stopPhoneWheel(!resume);
    wheelStarting = true;
    const isResume = !!resume;
    let connected = false;
    hud.setPhoneWheelStatus({ state: 'connecting' }, undefined, isResume);
    try {
      const [{ WheelHost, saveWheelSession }, { qrSvg }] = await Promise.all([
        import('./wheel/link'),
        import('./wheel/qr'),
      ]);
      const host = new WheelHost({
        onStatus: (st) => {
          const svg = st.state === 'waiting' ? qrSvg(st.url) : undefined;
          hud.setPhoneWheelStatus(st, svg, isResume);
        },
        onShift: (step) => driver.shift(step),
        onCamera: () => hud.nextCamera(),
        onRestart: () => restart(),
        onConnect: (mode) => {
          connected = true;
          saveWheelSession({ room: host.room, brokerIdx: host.brokerIdx, paired: true });
          audio.start();
          if (!isResume) hud.closeMenu();
          const label = isResume
            ? mode === 'direct'
              ? 'Phone wheel reconnected (Direct)'
              : 'Phone wheel reconnected'
            : mode === 'direct'
              ? 'Phone wheel connected (Direct)'
              : 'Phone wheel connected';
          hud.toast(label, 2.4);
        },
      });
      wheelHost = host;
      driver.remote = host.input;
      const started = await host.start(resume ? { room: resume.room, brokerIdx: resume.brokerIdx } : undefined);
      saveWheelSession({ room: started.room, brokerIdx: started.brokerIdx, paired: isResume || connected });
    } catch {
      /* Error status already emitted by WheelHost */
    } finally {
      wheelStarting = false;
    }
  }

  function stopPhoneWheel(clearSaved = true) {
    if (clearSaved) {
      try {
        sessionStorage.removeItem(WHEEL_SESSION_KEY);
      } catch { /* ignore */ }
    }
    if (wheelHost) {
      wheelHost.close();
      wheelHost = null;
    }
    driver.remote = undefined;
    hud.setPhoneWheelStatus({ state: 'closed' });
  }

  // Suspend gracefully on map/car/quality reload (keeps pairing alive for instant auto-reconnect)
  const suspendWheel = () => wheelHost?.suspend();
  addEventListener('pagehide', suspendWheel);
  addEventListener('beforeunload', suspendWheel);

  interface MpRuntime {
    phase: 'loading' | 'countdown' | 'racing' | 'results';
    collisions: boolean;
    raceStartPerfMs: number;
    cutoffAt: number | null;
    standings: RaceStanding[];
    remoteCars: RemoteCarsManager;
    raceOverlay: RaceOverlay;
    winnerCinematic: WinnerCinematic | null;
    WinnerCinematicCtor: new () => WinnerCinematic;
    winnerId: number;
    winnerPose: CarPose;
    netState: CarNetState;
    frameNow: number;
    gridPos: THREE.Vector3;
    gridQuat: THREE.Quaternion;
    gridControls: Controls;
    resultsControls: Controls;
    remoteUpdateOpts: RemoteCarsUpdateOptions;
  }
  let mpRuntime: MpRuntime | null = null;
  let rafId = 0;

  let tornDown = false;
  function teardownRender() {
    if (tornDown) return;
    tornDown = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (mpRuntime) {
      mpSession?.attachListeners?.(null);
      mpRuntime.remoteCars.dispose();
      mpRuntime.raceOverlay.dispose();
      mpRuntime.winnerCinematic?.dispose();
      mpSession?.client.disconnect();
    }
    landscape.dispose();
    model.root.remove(beams.group);
    beams.dispose();
    living.dispose();
    cockpit.dispose();
    bounce.dispose();
  }
  addEventListener('beforeunload', teardownRender);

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
      case 'KeyJ': hud.nextMoment(); break;
      case 'KeyK': hud.nextWeather(); break;
      case 'KeyL': hud.toggle('maps'); break;
      case 'KeyH': hud.toggle('menu'); break;
      case 'Escape': hud.escape(); break;
    }
  });
  const hud = new Hud({
    onCar: chooseCar,
    onQuality: repaint,
    climate: lighting.climate,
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
    onPhoneWheel: () => {
      const saved = readSavedWheel();
      void startPhoneWheel(saved?.paired ? { room: saved.room, brokerIdx: saved.brokerIdx } : undefined);
    },
    onPhoneWheelStop: () => stopPhoneWheel(true),
  });
  touch.onCamera = () => hud.nextCamera();
  touch.onRestart = () => restart();
  rig.snap(car);

  // Auto-resume an already-paired iPhone steering wheel seamlessly after map/car/quality reloads
  const savedWheel = readSavedWheel();
  if (savedWheel?.paired) {
    void startPhoneWheel({ room: savedWheel.room, brokerIdx: savedWheel.brokerIdx });
  }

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
    teardownRender();
    location.reload();
  }

  function chooseCar(nextCar: CarId) {
    if (mpSession || nextCar === carId) return;
    saveSpot();
    teardownRender();
    location.search = `?map=${encodeURIComponent(mapId)}&car=${encodeURIComponent(nextCar)}`;
  }

  function restart() {
    if (mpRuntime) {
      if (mpRuntime.phase === 'loading' || mpRuntime.phase === 'countdown') {
        if (car.damage.wheels.some((w) => w.lost)) car.repair();
        toStart();
        car.drivetrain.gear = 0;
        car.drivetrain.targetGear = 0;
      } else if (mpRuntime.phase === 'racing') {
        mpRuntime.raceOverlay.triggerRecover();
        return;
      } else {
        return;
      }
    } else {
      if (car.damage.wheels.some((w) => w.lost)) car.repair(); // it could not drive away
      toStart();
    }
    rig.snap(car);
    skids.clear();
    if (!mpRuntime) world.reset();
    living.dry();
    reglaze();
    debris.clear();
    straw?.clear();
    arcs.clear();
    sparks.clear();
    smoke.clear();
    lighting.markShadowDirty();
  }

  /** To a spot picked on the map, in the state the car is in unless it could not drive on */
  function go(to: Pose) {
    if (mpSession) return;
    if (car.damage.wheels.some((w) => w.lost)) car.repair();
    car.reset(to.x, to.z, to.heading);
    living.afloat?.dry();
    living.shower.clear();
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
    if (contextLost) return;
    renderer.setPixelRatio(lens ? maxDpr : sharpness.ratio);
    renderer.setSize(innerWidth, innerHeight, false);
    rig.camera.aspect = innerWidth / innerHeight;
    rig.camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);
  resize();

  if (!mpSession) {
    try {
      const spot = JSON.parse(sessionStorage.getItem(SPOT) ?? 'null');
      sessionStorage.removeItem(SPOT);
      if (spot?.map === mapId) go(spot);
    } catch { /* from the start */ }
  }

  const resolveWinnerPose = (rt: MpRuntime): CarPose => {
    if (rt.winnerId !== mpSession!.selfId) {
      const remotePose = rt.remoteCars.getCarWorldPose(rt.winnerId, rt.winnerPose);
      if (remotePose) return remotePose;
    }
    const q = car.orientation;
    rt.winnerPose.position.copy(car.position);
    rt.winnerPose.heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    return rt.winnerPose;
  };

  const enterMpResults = (rt: MpRuntime, results: RaceResults) => {
    if (rt.phase === 'results') return;
    rt.phase = 'results';
    touch.release();
    const winnerRow =
      (results.winnerId !== null
        ? results.standings.find((s) => s.id === results.winnerId)
        : undefined) ?? results.standings[0];
    rt.winnerId = winnerRow?.id ?? results.winnerId ?? mpSession!.selfId;
    const winnerMeta = F1_2023_CARS.find((c) => c.id === (winnerRow?.car ?? mpSession!.car));
    const accentHex = winnerMeta?.accentHex ?? '#ffd13b';

    const pose = resolveWinnerPose(rt);
    if (!rt.winnerCinematic) {
      rt.winnerCinematic = new rt.WinnerCinematicCtor();
      scene.add(rt.winnerCinematic.group);
    }
    rt.winnerCinematic.start(pose.position, pose.heading, accentHex);
    rig.take++;
    rt.raceOverlay.showResults(results, mpSession!.selfId, () => {
      teardownRender();
      mpSession!.onReturnToLobby();
    });
  };

  if (mpSession && mpModulesPromise && gridPos && gridQuat) {
    const [
      { RemoteCarsManager },
      { RaceOverlay },
      { WinnerCinematic },
      { createEmptyNetState },
      { findNearestSpaTrackPose, SPA_TRACK_MAP },
    ] = await mpModulesPromise;

    const remoteCars = new RemoteCarsManager(heightAt);
    scene.add(remoteCars.group);
    lighting.shadows.company = remoteCars.group;
    lens?.movers.others.push(remoteCars.group);
    for (const peer of mpSession.grid) {
      if (peer.id === mpSession.selfId) continue;
      remoteCars.addOrUpdatePeer(peer, { x: peer.x, z: peer.z, heading: peer.heading });
    }

    const recoverToTrack = (): boolean => {
      if (!mpRuntime || mpRuntime.phase !== 'racing') return false;
      const selfStanding = mpRuntime.standings.find((s) => s.id === mpSession.selfId);
      const cp = selfStanding?.checkpoint;
      const pose =
        world.lost(car.position) && (cp ?? 0) === 0 && myGrid
          ? { x: myGrid.x, z: myGrid.z, heading: myGrid.heading }
          : findNearestSpaTrackPose(car.position.x, car.position.z, cp);

      car.repair();
      car.reset(pose.x, pose.z, pose.heading);
      car.drivetrain.gear = 1;
      car.drivetrain.targetGear = 1;
      rig.snap(car);
      skids.clear();
      living.dry();
      reglaze();
      debris.clear();
      straw?.clear();
      arcs.clear();
      sparks.clear();
      smoke.clear();
      lighting.markShadowDirty();
      hud.toast('Véhicule réparé et remis en piste');
      return true;
    };

    const raceOverlay = new RaceOverlay({
      onLeave: () => {
        teardownRender();
        mpSession.onReturnToLobby();
      },
      onRecover: recoverToTrack,
      onPhoneWheel: () => {
        hud.openPhoneWheel();
        if (!wheelHost && !wheelStarting) {
          const saved = readSavedWheel();
          void startPhoneWheel(
            saved?.paired ? { room: saved.room, brokerIdx: saved.brokerIdx } : undefined,
          );
        }
      },
    });

    const initialStandings: RaceStanding[] = [...mpSession.grid]
      .sort((a, b) => a.slot - b.slot)
      .map((g, idx) => ({
        id: g.id,
        name: g.name,
        car: g.car,
        color: g.color,
        pos: idx + 1,
        checkpoint: 0,
        progress: 0,
        finished: false,
        finishMs: null,
        gapMs: null,
        dnf: false,
      }));

    const rt: MpRuntime = {
      phase: mpSession.startedAt !== null ? 'racing' : mpSession.initialPhase,
      collisions: mpSession.collisions,
      raceStartPerfMs:
        mpSession.startedAt !== null
          ? performance.now() - Math.max(0, Date.now() - mpSession.startedAt)
          : performance.now(),
      cutoffAt: mpSession.bufferedCutoff?.cutoffAt ?? null,
      standings: mpSession.bufferedStandings?.list ?? initialStandings,
      remoteCars,
      raceOverlay,
      winnerCinematic: null,
      WinnerCinematicCtor: WinnerCinematic,
      winnerId: mpSession.selfId,
      winnerPose: { position: car.position.clone(), heading: 0 },
      netState: createEmptyNetState(),
      frameNow: performance.now(),
      gridPos,
      gridQuat,
      gridControls: { throttle: 0, brake: 1, steer: 0, handbrake: 1 },
      resultsControls: { throttle: 0, brake: 0.35, steer: 0, handbrake: 0 },
      remoteUpdateOpts: {
        collisions: mpSession.collisions,
        smoke,
        sparks,
        onBump: (peerId, ix, iy, iz, impactSpeed) => {
          mpSession.client.sendHit(peerId, ix, iy, iz, rt.frameNow);
          if (impactSpeed > 1.5) {
            audio.impact(Math.min(1, impactSpeed / 22), 'metal');
            rig.crash(impactSpeed * 1.4);
          }
        },
      },
    };
    mpRuntime = rt;

    const releaseGridHold = (raceStartAt?: number) => {
      if (rt.phase !== 'loading' && rt.phase !== 'countdown') return;
      rt.phase = 'racing';
      car.drivetrain.gear = 1;
      car.drivetrain.targetGear = 1;
      const elapsed = typeof raceStartAt === 'number' ? Math.max(0, Date.now() - raceStartAt) : 0;
      rt.raceStartPerfMs = performance.now() - elapsed;
      rt.raceOverlay.showLightsOut();
    };

    // Attach live listeners immediately so zero events are missed
    mpSession.attachListeners?.({
      onGridReadyStatus: (status) => {
        if (rt.phase === 'loading') {
          rt.raceOverlay.setWaitingForGrid(status.readyCount, status.totalCount);
        }
      },
      onCountdown: (info) => {
        if (rt.phase === 'loading') {
          rt.phase = 'countdown';
          rt.raceOverlay.setLights(info.lights, info.preStartMs);
        }
      },
      onLights: (lights) => {
        if (rt.phase === 'countdown') rt.raceOverlay.setLights(lights);
      },
      onRaceGo: (raceStartAt) => {
        releaseGridHold(raceStartAt);
      },
      onStandings: (info) => {
        rt.standings = info.list;
        if (info.cutoffAt !== null) rt.cutoffAt = info.cutoffAt;
        if (rt.phase === 'racing') {
          rt.raceStartPerfMs = performance.now() - Math.max(0, info.raceMs);
        }
      },
      onRacerFinished: (info) => {
        if (info.id === mpSession.selfId) {
          rt.raceOverlay.showSelfFinished(info.position, info.finishMs);
        }
      },
      onCutoff: (info) => {
        rt.cutoffAt = info.cutoffAt;
        rt.raceOverlay.setCutoff(info);
      },
      onResults: (results) => {
        enterMpResults(rt, results);
      },
      onResumed: (info) => {
        rt.collisions = info.collisions;
        if (info.standings.length > 0) rt.standings = info.standings;
        if (info.cutoffAt !== null) rt.cutoffAt = info.cutoffAt;
        if (info.phase === 'results' && info.results) {
          enterMpResults(rt, info.results);
          return;
        }
        if (info.phase === 'racing') {
          if (rt.phase === 'loading' || rt.phase === 'countdown') {
            releaseGridHold(info.raceStartAt ?? Date.now() - info.raceMs);
          } else {
            rt.phase = 'racing';
            rt.raceStartPerfMs = performance.now() - Math.max(0, info.raceMs);
          }
          if (info.cutoff) rt.raceOverlay.setCutoff(info.cutoff);
          if (info.selfFinished) {
            rt.raceOverlay.showSelfFinished(
              info.selfFinished.position,
              info.selfFinished.finishMs,
            );
          }
        } else if (info.phase === 'countdown') {
          rt.phase = 'countdown';
          rt.raceOverlay.setLights(info.lights, info.preStartMs);
        } else if (info.phase === 'loading') {
          rt.phase = 'loading';
          rt.raceOverlay.setWaitingForGrid(info.readyCount, info.totalCount);
          mpSession.client.sendGridReady();
        }
      },
      onPeerJoin: (peer) => {
        if (peer.id !== mpSession.selfId) rt.remoteCars.addOrUpdatePeer(peer);
      },
      onPeerMeta: (peer) => {
        if (peer.id !== mpSession.selfId) rt.remoteCars.addOrUpdatePeer(peer);
      },
      onPeerLeave: (id) => {
        rt.remoteCars.removePeer(id);
      },
      onPeerState: (id, state, arrivalMs, sourceTimeMs) => {
        rt.remoteCars.pushState(id, state, arrivalMs, sourceTimeMs);
      },
      onHit: (hit) => {
        if (!rt.collisions || rt.phase !== 'racing') return;
        rt.remoteCars.applyIncomingHit(car, hit);
        const mag = Math.hypot(hit.ix, hit.iy, hit.iz);
        if (mag > 1.2) {
          audio.impact(Math.min(1, mag / 14), 'metal');
          rig.crash(mag * 1.2);
        }
      },
      onCollisionsChange: (on) => {
        rt.collisions = on;
      },
    });

    // Replay any buffered race state that arrived while Spa was loading
    if (mpSession.bufferedResults) {
      enterMpResults(rt, mpSession.bufferedResults);
    } else if (rt.phase === 'racing') {
      rt.raceOverlay.showLightsOut();
      if (mpSession.bufferedStandings) {
        rt.standings = mpSession.bufferedStandings.list;
        rt.raceStartPerfMs = performance.now() - Math.max(0, mpSession.bufferedStandings.raceMs);
      }
      if (mpSession.bufferedCutoff) {
        rt.cutoffAt = mpSession.bufferedCutoff.cutoffAt;
        rt.raceOverlay.setCutoff(mpSession.bufferedCutoff);
      }
      if (mpSession.bufferedSelfFinished) {
        rt.raceOverlay.showSelfFinished(
          mpSession.bufferedSelfFinished.position,
          mpSession.bufferedSelfFinished.finishMs,
        );
      }
    } else if (rt.phase === 'loading') {
      car.drivetrain.gear = 0;
      car.drivetrain.targetGear = 0;
      rt.raceOverlay.setWaitingForGrid(mpSession.gridReadyCount, mpSession.gridTotalCount);
    } else {
      car.drivetrain.gear = 0;
      car.drivetrain.targetGear = 0;
      const preStartMs =
        mpSession.initialPreStartEndsAt !== null
          ? Math.max(0, mpSession.initialPreStartEndsAt - Date.now())
          : 0;
      rt.raceOverlay.setLights(mpSession.initialLights, preStartMs);
    }

    hud.setRaceTrackMap({
      loop: SPA_TRACK_MAP.loop,
      startFinish: SPA_TRACK_MAP.startFinish,
      selfColor: myGrid?.color ?? '#ff5a2f',
    });
    hud.setRemotePlayers(rt.remoteCars.getMinimapPeers());
  }

  /** Everything on the map that breaks, falls or rustles, and tells of it */
  const breaking = [world.breakage, ...(world.trees ? [world.trees] : []), ...(world.lines ?? [])];
  function notice({ kind, at, v, size, to }: Break) {
    const how = { away: at.distanceTo(car.position) };
    switch (kind) {
      case 'metal':
        audio.play('metal', size, how);
        break;
      case 'window':
        audio.play('tempered', size, how);
        audio.pour(0.6);
        debris.glass(at, v, size);
        break;
      case 'glass':
        audio.play('glass', size, how);
        debris.glass(at, v, size);
        break;
      case 'concrete':
        audio.play('concrete', size, how);
        debris.crumble(at, v, size);
        if (size < 0.2) break;
        if (sinceDust > 0.12) smoke.burst(at, v, DUST, 0.4 + 0.8 * size);
        sinceDust = 0;
        break;
      case 'timber':
        // A branch cracks higher than a trunk
        audio.play('timber', size, { ...how, pitch: 1.6 - 0.75 * size });
        debris.crumble(at, v, size, true);
        break;
      case 'wood':
        // The knock itself has been heard already
        debris.crumble(at, v, size, true);
        break;
      case 'thump':
        audio.play('knock', size, { ...how, pitch: 0.72 });
        break;
      case 'wire':
        audio.play('wire', size, how);
        for (let i = 0; i < 14; i++) sparks.emit(at, still, 5);
        break;
      case 'arc':
        audio.play('arc', size, how);
        arcs.strike(at, to ?? at, size);
        for (let i = 0; i < 10 * size; i++) sparks.emit(at, still, 6);
        break;
      case 'straw':
        audio.play('straw', size, { ...how, pitch: size < 0.5 ? 1.35 : 1 });
        straw?.burst(at, v, size);
        if (size < 0.5) break;
        // Fine chaff, some of it left behind and some drawn along
        smoke.burst(at, v, CHAFF, 0.25 + 0.2 * size);
        smoke.burst(at, chaff.copy(v).multiplyScalar(2.6), CHAFF, 0.15 + 0.2 * size);
        break;
      default:
        audio.play(kind, size, how);
    }
  }

  /** Whatever has been knocked loose is heard when it hits the ground. Trees and poles speak for themselves. */
  function land(o: Obstacle) {
    if (o instanceof Timber) return;
    const { knock, matter, mass } = o;
    o.knock = 0;
    if (knock < 1.5 || mass > 500) return;
    const size = Math.min(1, knock / 10) * Math.min(1, 0.35 + mass / 60);
    const how = { away: o.position.distanceTo(car.position), pitch: Math.min(1.7, Math.max(0.9, (40 / mass) ** 0.25)) };
    if (matter === 'metal') audio.play('metal', size * 0.6, how);
    else if (matter === 'wood') audio.play('knock', size * 0.7, how);
    else if (matter === 'stone') audio.play('concrete', size * 0.4, how);
  }

  let wheelsLost = 0;
  let sinceDust = 1;
  let sinceScar = 1;
  const still = new THREE.Vector3();
  const chaff = new THREE.Vector3();
  function tick(dt: number) {
    if (mpRuntime) {
      if (mpRuntime.phase === 'loading' || mpRuntime.phase === 'countdown') {
        driver.update(dt);
        // Hold F1 car locked in its grid box while letting the V6 hybrid rev audibly in neutral
        car.drivetrain.gear = 0;
        car.drivetrain.targetGear = 0;
        mpRuntime.gridControls.throttle = driver.controls.throttle;
        mpRuntime.gridControls.steer = driver.controls.steer;
        car.update(mpRuntime.gridControls, dt);
        car.position.copy(mpRuntime.gridPos);
        car.orientation.copy(mpRuntime.gridQuat);
        car.velocity.set(0, 0, 0);
        car.angularVelocity.set(0, 0, 0);
        car.wheelSpeeds[0] = car.wheelSpeeds[1] = car.wheelSpeeds[2] = car.wheelSpeeds[3] = 0;
      } else if (mpRuntime.phase === 'results') {
        car.update(mpRuntime.resultsControls, dt);
      } else {
        driver.update(dt);
        if (!living.afloat?.floating) car.update(driver.controls, dt);
      }
    } else {
      driver.update(dt);
      if (!living.afloat?.floating) car.update(driver.controls, dt);
    }
    shape.follow(car, dt, model.sink);
    shape.publish();
    living.tick(dt, audio);
    if (car.crash.frameG > 2) {
      const strength = Math.min(car.crash.frameG / 35, 1);
      const { on } = car.crash;
      audio.impact(strength, on?.matter);
      // Another car is sheet metal, like this one: it does not ring
      if (on?.movable && on.mass < 500) audio.strike(on.matter, strength, on.hy * 2);
      rig.crash(car.crash.frameG);
      mirror?.rest();
      debris.crash(car.crash.point, car, strength);
      const hard = on?.matter ?? 'stone';
      if (strength > 0.3 && hard === 'stone') {
        if (sinceDust > 0.5) smoke.burst(car.crash.point, car.velocity, DUST, strength);
        sinceDust = 0;
      }
      if (strength > 0.3 && (hard === 'stone' || hard === 'metal')) sparks.crash(car.crash.point, car, strength);
      const { point } = car.crash;
      if (on?.glazed && sinceScar > 0.35 && strength > 0.1) {
        shatter(point, 0.9 + 2.2 * strength);
        debris.glass(point.clone().setY(point.y + 0.7), still, 0.4 + 0.6 * strength, 0.5, 0.6);
        audio.play('glass', 0.4 + strength);
        sinceScar = 0;
      }
      shadowHold = 2.5;
    }
    for (const b of car.blows) {
      const { on } = b;
      if (on.matter === 'stone' || on.matter === 'metal') audio.rub(b.rub / dt);
      sparks.grind(b, car, dt);
      if (b.work > 40 && car.speed > 0.15) audio.strike(on.matter, Math.min(1, Math.cbrt(b.work / 1000) / 4), on.hy * 2);
      if (!world.trees?.bruise(b) && !world.lines?.some((l) => l.bruise(b))) world.breakage.feed(b);
    }
    car.blows.length = 0;
    sinceScar += dt;
    const glass = model.glaze(dt, cost.dice * 1.3, debris);
    if (glass.burst) audio.play('tempered', glass.burst);
    if (glass.crack) audio.play('laminated', glass.crack);
    if (glass.pour) audio.pour(glass.pour);
    car.crash.frameG = 0;
    sinceDust += dt;
    sparks.scrape(car, dt);
    arcs.update(dt);
    sparks.update(dt);
    straw?.update(dt, car);
    const burst = debris.shed(car);
    debris.gravel(car, dt);
    debris.update(car, dt);
    for (let i = 0; i < burst.length; i++) smoke.burst(car.wheels[burst[i]].contact, car.velocity, DUST, 0.3);
    if (burst.length) {
      audio.play('burst', 1);
      hud.toast(burst.length > 1 ? `${burst.length} tyres burst` : `${NAMES[burst[0]]} tyre burst`);
    }
    let lost = 0;
    const dmgWheels = car.damage.wheels;
    for (let i = 0; i < dmgWheels.length; i++) if (dmgWheels[i].lost) lost++;
    if (lost > wheelsLost) hud.toast(`${lost > 1 ? `${lost} wheels` : 'Wheel'} torn off. Repair to drive on`);
    wheelsLost = lost;
    smoke.update(car, rig.camera.position, dt);
    world.update(car.position, car.orientation, car.velocity, dt);
    for (const o of world.obstacles.moving) land(o);
    for (const p of car.parts.loose) land(p.body);
    for (const { events } of breaking) {
      for (const b of events) notice(b);
      events.length = 0;
    }
    skids.update(car, dt);
    if (world.lost(car.position) || living.afloat?.gone) {
      restart();
      hud.toast('Into the water! Back to the start');
    }
  }

  /** What the car's own reflections leave out */
  const unseen = [model.root, model.loose, arrows.group, smoke.mesh, sparks.mesh, arcs.mesh, ...debris.unmirrored, ...living.unmirrored];
  const facing = new THREE.Vector3();
  function shade() {
    facing.set(0, 0, 1).applyQuaternion(car.orientation);
    CAR_SHADE.value.set(car.position.x, car.position.y - car.spec.cgHeight, car.position.z, Math.atan2(facing.x, facing.z));
  }

  let gliding = false;
  function updateLighting(dt = 0) {
    if (shadowHold > 0) shadowHold = Math.max(0, shadowHold - dt);
    // Small bits only matter in the fine shadow map; large ones also in the wide one
    const heavy = !!world.stirring || car.parts.loose.some((p) => p.body.awake);
    lighting.update(dt, car.position, rig.camera, car.orientation, shadowHold > 0 || debris.moving || heavy, heavy);
    const rested = bounce.update(rig.camera.position, lighting.climate.light, dt, lighting.sun), { changing } = lighting.climate;
    // While it gets dark or starts to rain, wet road and paint are not to show the sky of before, and once more when that is over
    if (rested || changing || gliding) mirror?.renew();
    gliding = changing;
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
  // Nothing has been thrown yet, so there is nowhere for it to be in sight, and none of its buffers would be made
  const nowhere: THREE.Object3D[] = [];
  for (const thrown of [debris.group, sparks.mesh, smoke.mesh, arcs.mesh]) thrown.traverse((o) => { if (o.frustumCulled) nowhere.push(o); });
  for (const o of nowhere) o.frustumCulled = false;
  const backstage = takeLate();
  scene.add(backstage);
  living.settle();
  if (!contextLost) {
    model.glazing.warm(renderer);
    // Made for the target they will be used on
    lens?.warm();
    if (lens) renderer.setRenderTarget(lens.prepare());
    // Drivers that can, build the programs side by side while the page stays alive. Asking for one too early waits for it alone
    if (renderer.extensions.has('KHR_parallel_shader_compile')) await Promise.race([renderer.compileAsync(scene, rig.camera), new Promise((r) => setTimeout(r, 20000))]);
    else renderer.compile(scene, rig.camera);
    if (lens) renderer.setRenderTarget(lens.prepare());
    // Shadows have programs of their own, made at the first drawing. Not before this, or some would be made for looking at them as well
    backstage.add(shadowKinds());
    const rest = rouse(scene, renderer);
    renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, rig.camera);
    rest();
    renderer.setRenderTarget(null);
    lens?.compile(rig.camera);
    drawFresh(renderer);
    meetPrograms(renderer);
  }
  scene.remove(backstage);
  backstage.traverse((o) => { o.frustumCulled = true; });
  for (const o of nowhere) o.frustumCulled = true;
  for (let i = 0; i < hiddenDuringCompile.length; i++) hiddenDuringCompile[i].visible = false;

  let last = performance.now();
  let paused = document.hidden;
  let resetClock = false;
  let started = false;
  /** How long a picture takes as a rule, s */
  let stride = 0.05;

  const isSuspended = () => paused || portraitBlocked || contextLost;

  function scheduleFrame() {
    if (!rafId && !isSuspended()) {
      rafId = requestAnimationFrame(frame);
    }
  }

  onPortraitChangeHook = (blocked) => {
    portraitBlocked = blocked;
    if (blocked) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      resetClock = true;
      touch.release();
      rig.release();
      audio.suspend();
    } else {
      resetClock = true;
      last = performance.now();
      resize();
      audio.resume();
      if (handheld) void acquireWakeLock();
      if (started && !isSuspended()) scheduleFrame();
    }
  };

  onContextLostHook = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    resetClock = true;
    touch.release();
    rig.release();
    hud.toast('Graphics paused — recovering…', 4);
  };
  onContextRestoredHook = () => {
    resetClock = true;
    clock.reset();
    last = performance.now();
    resize();
    lighting.restore(rig.camera.position);
    mirror?.forget();
    living.forget();
    model.glazing.warm(renderer);
    lighting.markShadowDirty();
    renderer.shadowMap.needsUpdate = true;
    hud.toast('Graphics restored', 2.4);
    if (started && !isSuspended()) scheduleFrame();
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      paused = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      resetClock = true;
      last = performance.now();
      touch.release();
      rig.release();
      audio.suspend();
      releaseWakeLock();
    } else {
      paused = false;
      resetClock = true;
      last = performance.now();
      if (!portraitBlocked) {
        audio.resume();
        if (handheld) void acquireWakeLock();
      }
      if (started && !isSuspended()) scheduleFrame();
    }
  });

  function frame(now: number) {
    rafId = 0;
    if (isSuspended()) return;
    if (resetClock) {
      last = now;
      resetClock = false;
    }
    const rawMs = Math.max(0, now - last);
    last = now;
    // Cap simulation step at 50 ms (50 substeps max) to prevent spiral-of-death lag spikes after hiccups
    // One late picture is not to make the next one late: the longer the step, the more there is to compute. Where pictures come fast
    // one or two left out are made up for, or the car would jerk. In a race the clock goes on.
    const took = Math.min(rawMs * 0.001, 0.05), dt = mpRuntime ? took : Math.min(took, Math.max(2 * stride, 1 / 30));
    stride += (took - stride) * 0.1;
    if (sharpness.frame(rawMs, clock.read())) {
      if (lens) lens.scale = sharpness.ratio / maxDpr;
      else renderer.setPixelRatio(sharpness.ratio);
    }
    if (thrift.frame(rawMs, sharpness.spent)) {
      living.trim(thrift.level);
      if (lens) lens.airy = false;
    }

    wheelHost?.poll(now);
    tick(dt);
    const brakeVisual = mpRuntime?.phase === 'results' ? mpRuntime.resultsControls.brake : driver.controls.brake;
    model.update(brakeVisual);
    model.sit(mpRuntime?.phase === 'results' ? false : rig.view === 'cockpit', now / 1000);
    arrows.update(car);
    audio.update(car);
    if (mpRuntime) {
      mpRuntime.frameNow = now;
      if (mpRuntime.phase !== 'results') {
        rig.update(car, dt);
        if (world.water && rig.view !== 'cockpit' && rig.camera.position.y < world.water.level + 0.45 && world.covered?.(rig.camera.position.x, rig.camera.position.z)) rig.camera.position.y = world.water.level + 0.45;
      }
      if (
        mpRuntime.phase === 'loading' ||
        mpRuntime.phase === 'countdown' ||
        mpRuntime.phase === 'racing'
      ) {
        const ns = mpRuntime.netState;
        ns.t = now;
        ns.x = car.position.x;
        ns.y = car.position.y;
        ns.z = car.position.z;
        ns.qx = car.orientation.x;
        ns.qy = car.orientation.y;
        ns.qz = car.orientation.z;
        ns.qw = car.orientation.w;
        ns.vx = car.velocity.x;
        ns.vy = car.velocity.y;
        ns.vz = car.velocity.z;
        ns.steer = (car.wheels[0].steerAngle + car.wheels[1].steerAngle) * 0.5;
        ns.spin = car.wheels[2].spinAngle;
        ns.speed = car.speed;
        ns.brake = driver.controls.brake;
        ns.rev = car.drivetrain.gear < 0;
        ns.lamps = model.lampsOn;
        ns.onDirt = car.surfaceKind === 'dirt' || car.surfaceKind === 'grass';
        const r2 = car.wheels[2].tire;
        const r3 = car.wheels[3].tire;
        ns.slip = (r2.slideSpeed > 1.2 && r2.rho > 1.05) || (r3.slideSpeed > 1.2 && r3.rho > 1.05) ? 1 : 0;
        mpSession!.client.sendState(ns, now);
      }
      mpRuntime.remoteUpdateOpts.collisions = mpRuntime.collisions && mpRuntime.phase === 'racing';
      mpRuntime.remoteCars.update(now, dt, car, rig.camera.position, mpRuntime.remoteUpdateOpts);
      hud.setRemotePlayers(mpRuntime.remoteCars.getMinimapPeers());
      if (mpRuntime.phase === 'racing') {
        mpRuntime.raceOverlay.updateRace(
          Math.max(0, now - mpRuntime.raceStartPerfMs),
          mpRuntime.standings,
          mpSession!.selfId,
          mpRuntime.cutoffAt,
          Date.now(),
        );
      } else if (mpRuntime.phase === 'results' && mpRuntime.winnerCinematic) {
        const pose = resolveWinnerPose(mpRuntime);
        mpRuntime.winnerCinematic.update(dt, pose.position, pose.heading, rig.camera);
      }
    } else {
      rig.update(car, dt);
      // Not under water
      if (world.water && rig.view !== 'cockpit' && rig.camera.position.y < world.water.level + 0.45 && world.covered?.(rig.camera.position.x, rig.camera.position.z)) rig.camera.position.y = world.water.level + 0.45;
    }
    living.update(dt, brakeVisual, rig.camera.position, (innerHeight * sharpness.ratio) / (2 * Math.tan((rig.camera.fov * Math.PI) / 360)));
    updateLighting(dt);
    cockpit.update(dt, Math.max(lighting.climate.rain, smoke.drench, living.shower.glass), model.seated, lighting.climate.light, rig.camera);
    const headlightsOn = model.lampsOn && (model.beams[0] + model.beams[1]) > 0;
    beams.update(
      CLIMATE.uNight.value,
      lighting.climate.rain,
      airThickness(lighting.climate.light.far),
      brakeVisual,
      headlightsOn,
    );
    // The lens already finds the light of the lamps in the air
    if (lens?.airy) beams.group.visible = false;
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
    model.glazing.send(renderer);
    clock.begin();
    living.updateReflections(rig.camera, thrift.level);
    cockpit.reflect(scene, rig.camera, living.unmirrored, thrift.level, living.water);
    if (lens) lens.render(scene, rig.camera, car, lighting.climate.light, rig.take, dt);
    else renderer.render(scene, rig.camera);
    if (thrift.level < 2) mirror?.update(car.position, unseen, lighting.sky);
    clock.end();
    scheduleFrame();
  }
  // Whoever looks, be it the driver, the mirror or a reflection, gets the trees in view
  const { lamps } = lighting.shadows, pieces = lighting.shadows.still = new StillScene(world.group, world.trees ? [world.trees.group] : []);
  scene.onBeforeRender = (_renderer, _scene, camera) => { world.trees?.view(camera, lamps); pieces.look(camera); };
  scene.onAfterRender = () => pieces.back();
  // While the shaders were made, all that is usually hidden was in the picture and the trees were not: draw the shadows again
  lighting.markShadowDirty();
  // How fast the screen is can only be seen while there is nothing to draw
  const beat = await new Promise<number>((done) => {
    const gaps: number[] = [];
    let before = 0;
    const look = (now: number) => {
      if (before) gaps.push(now - before);
      before = now;
      if (gaps.length < 12) requestAnimationFrame(look);
      else done(gaps.sort((a, b) => a - b)[4]);
    };
    requestAnimationFrame(look);
    // No frames come while the page is hidden
    setTimeout(() => done(1000 / 60), 900);
  });
  sharpness.watch(beat);
  requestAnimationFrame((now) => {
    started = true;
    last = now;
    if (!isSuspended()) frame(now);
    // The first picture takes longest. Once it is there, the loading screen fades.
    loading.classList.add('done');
    if (mpSession && mpRuntime && mpRuntime.phase === 'loading') {
      mpSession.client.sendGridReady();
    }
    setTimeout(() => loading.remove(), 600);
    void loadPhotos(renderer, scene, rig.camera.position);
    world.opened?.();
  });

  // Handle for poking at the simulation from the console during development
  if (import.meta.env.DEV) Object.assign(window, { game: { bounce, hud, car, carId, driver, rig, tick, world, renderer, scene, restart, lighting, smoke, debris, skids, model, beams, audio, mirror, living, thrift, lens, sharpness, texturesSettled } });
}
