import * as THREE from 'three';
import { CarAudio } from './audio/carAudio';
import { Driver } from './input';
import type { SpaRaceSession } from './multiplayer/spaMultiplayer';
import { CAR_SPECS, CARS, type CarId } from './physics/carSpec';
import { createGroundSample, type Ground } from './physics/ground';
import { Vehicle } from './physics/vehicle';
import { Arcs } from './render/arcs';
import { Bounce } from './render/bounce';
import { CameraRig } from './render/cameras';
import { CarModel } from './render/carModel';
import { CarShape } from './render/carShape';
import { Climate, CLIMATE } from './render/climate';
import type { Clouds } from './render/clouds';
import { Cockpit } from './render/cockpit';
import { Debris, Sparks } from './render/debris';
import { Early, seenFrom } from './render/early';
import { ForceArrows } from './render/forceArrows';
import { airThickness, Lens } from './render/lens';
import { paintClouds, setupLighting } from './render/lighting';
import { exposeWorld, Living } from './render/living';
import { CAR_SHADE, expectPhotos, loadPhotos, reglaze, texturesSettled } from './render/photo';
import { chosenQuality, type Quality, saveQuality } from './render/quality';
import { StreetMirror } from './render/reflections';
import { rehearse } from './render/rehearsal';
import { SkidMarks } from './render/skidMarks';
import { DUST, Smoke } from './render/smoke';
import { StillScene } from './render/stillScene';
import { Straw } from './render/straw';
import { slimShadow } from './render/textureStream';
import { Underlay } from './render/underlay';
import { VolumetricBeams } from './render/volumetricBeams';
import { drawFirst } from './run/firstPicture';
import { type Effects, Impacts } from './run/impacts';
import { Kept } from './run/kept';
import { Loop } from './run/loop';
import { gameOptions } from './run/options';
import { PhoneWheel } from './run/phoneWheel';
import { fetchRace, ownBox, Race } from './run/race';
import { openScreen, screenBeat } from './run/screen';
import { t, type Text } from './ui/i18n';
import { Hud, NAMES } from './ui/hud';
import { Touch } from './ui/touch';
import type { Pose } from './world/landing';
import { chosenCar, chosenMap, openMap } from './world/maps';
import { sightline } from './world/sightline';

/** The game: puts together what it is made of, moves all of it on by a step, and draws it. What it is run by is in run/. */
export async function startGame(mpSession?: SpaRaceSession): Promise<void> {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const { renderer, handheld, cost, maxDpr, sharpness, thrift, clock } = openScreen(canvas);
  // Early, so that lost graphics are noticed even while the map loads
  const loop = new Loop(canvas, handheld);
  expectPhotos(renderer);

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
  const raceParts = mpSession && fetchRace();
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
  // Off from the start for those who ask their device for less movement
  const calm = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const blur = new Kept('car-simulator-blur', calm), sway = new Kept('car-simulator-head', calm);
  const bloom = cost.bloom ? new Kept('car-simulator-bloom', () => true) : undefined;
  const lens = cost.air ? new Lens(renderer, lighting.sun, 4, handheld ? 8 : cost.air, handheld ? 5 : cost.blur, !!bloom?.on, cost.shade, cost.steady) : undefined;
  if (lens) {
    lens.blur = blur.on;
    lens.scale = sharpness.ratio / maxDpr;
  }
  // Starts now, so that it is done by the time the first picture is shown
  const bounce = new Bounce(renderer, world, { spots: cost.bounceSpots, rays: cost.bounceRays });
  let shadowHold = 0;
  scene.add(world.group);
  scene.onBeforeRender = (_renderer, _scene, camera) => world.view?.(camera);
  exposeWorld(world.group, cost, handheld);
  // About where the car will be seen from
  const early = new Early(renderer, scene, seenFrom(world.start, world.ground.sample(world.start.x, world.start.z, createGroundSample()).height), () => lens?.prepare() ?? null);

  // --- World and car
  const carId: CarId = mpSession ? mpSession.car : chosenCar(mapId);
  const carName = CARS.find((c) => c.id === carId)?.name ?? CAR_SPECS[carId].name ?? carId;
  const car = new Vehicle(CAR_SPECS[carId], world.ground, world.obstacles);
  const start = (mpSession && ownBox(mpSession)) ?? world.start;
  const toStart = () => car.reset(start.x, start.z, start.heading);
  toStart();
  const grid = { position: car.position.clone(), orientation: car.orientation.clone() };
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
  const fx: Effects = { debris, sparks, arcs, smoke, straw };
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
  rig.head.moves = sway.on;
  debris.watch(rig.camera);
  // The chips of phones look what is hidden before they paint anything
  if (!handheld) scene.add(new Underlay(rig.camera).mesh);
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
    loop.touched();
  };
  for (const type of ['touchstart', 'pointerdown', 'pointerup', 'touchend', 'click']) {
    addEventListener(type, unlockGesture, { passive: true });
  }

  let over = false;
  function leave() {
    if (over) return;
    over = true;
    loop.dispose();
    race?.dispose();
    model.root.remove(beams.group);
    beams.dispose();
    living.dispose();
    cockpit.dispose();
    bounce.dispose();
  }
  addEventListener('beforeunload', leave);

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
      case 'KeyL': hud.toggle('menu', 'Maps'); break;
      case 'KeyH': hud.toggle('menu'); break;
      case 'Escape': hud.escape(); break;
    }
  });
  const options = gameOptions({ driver, car, audio, arrows, head: rig.head, sway, lens, blur, bloom });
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
    onPhoneWheel: () => phoneWheel.open(),
    onPhoneWheelStop: () => phoneWheel.stop(),
  });
  touch.onCamera = () => hud.nextCamera();
  touch.onRestart = () => restart();
  rig.snap(car);

  const phoneWheel = new PhoneWheel(driver, hud, audio, () => restart());
  // Take up again with the one that was there before the map, the car or the graphics were changed
  phoneWheel.open(true);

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
    leave();
    location.reload();
  }

  function chooseCar(nextCar: CarId) {
    if (mpSession || nextCar === carId) return;
    saveSpot();
    leave();
    location.search = `?map=${encodeURIComponent(mapId)}&car=${encodeURIComponent(nextCar)}`;
  }

  /** The car is somewhere else, and nothing of what happened before is to be seen */
  function clean() {
    skids.clear();
    living.dry();
    reglaze();
    debris.clear();
    straw?.clear();
    arcs.clear();
    sparks.clear();
    smoke.clear();
    lighting.markShadowDirty();
  }

  function restart() {
    const back = () => {
      if (car.damage.wheels.some((w) => w.lost)) car.repair(); // it could not drive away
      toStart();
    };
    if (!race) back();
    else if (!race.restart(back)) return;
    rig.snap(car);
    if (!race) world.reset();
    clean();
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
    if (loop.contextLost) return;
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

  let race: Race | undefined;
  if (mpSession) {
    race = new Race(mpSession, await raceParts!, {
      scene, world, car, model, driver, rig, hud, audio, touch, lighting, lens, fx, heightAt, grid, clean, leave,
      phoneWheel: () => { if (phoneWheel.idle) phoneWheel.open(); },
    });
  }

  const impacts = new Impacts(car, world, audio, fx);
  let wheelsLost = 0;
  function tick(dt: number) {
    if (!race?.hold(dt)) {
      driver.update(dt);
      if (!living.afloat?.floating) car.update(driver.controls, dt);
    }
    shape.follow(car, dt, model.sink);
    shape.publish();
    living.tick(dt, audio);
    if (impacts.crash(dt)) {
      rig.crash(car.crash.frameG);
      mirror?.rest();
      shadowHold = 2.5;
    }
    const glass = model.glaze(dt, cost.dice * 1.3, debris);
    if (glass.burst) audio.play('tempered', glass.burst);
    if (glass.crack) audio.play('laminated', glass.crack);
    if (glass.pour) audio.pour(glass.pour);
    car.crash.frameG = 0;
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
    impacts.settle();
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

  model.update(0);
  rig.update(car, 0);
  updateLighting(0);
  await drawFirst(renderer, scene, rig.camera, { thrown: [debris.group, sparks.mesh, smoke.mesh, arcs.mesh], living, model, lens, gone: () => loop.contextLost });

  /** How long a picture takes as a rule, s */
  let stride = 0.05;
  function frame(now: number, rawMs: number) {
    // Cap simulation step at 50 ms (50 substeps max) to prevent spiral-of-death lag spikes after hiccups
    // One late picture is not to make the next one late: the longer the step, the more there is to compute. Where pictures come fast
    // one or two left out are made up for, or the car would jerk. In a race the clock goes on.
    const took = Math.min(rawMs * 0.001, 0.05), dt = race ? took : Math.min(took, Math.max(2 * stride, 1 / 30));
    stride += (took - stride) * 0.1;
    if (sharpness.frame(rawMs, clock.read())) {
      if (lens) lens.scale = sharpness.ratio / maxDpr;
      else renderer.setPixelRatio(sharpness.ratio);
    }
    if (thrift.frame(rawMs, sharpness.spent)) {
      living.trim(thrift.level);
      if (lens) lens.airy = false;
    }

    phoneWheel.poll(now);
    tick(dt);
    const brakeVisual = race ? race.brake : driver.controls.brake, results = race?.phase === 'results';
    model.update(brakeVisual);
    model.sit(!results && rig.view === 'cockpit', now / 1000);
    arrows.update(car);
    audio.update(car);
    // After the race the camera goes round the winner
    if (!results) {
      rig.update(car, dt);
      const { position: eye } = rig.camera;
      // Not under water
      if (world.water && rig.view !== 'cockpit' && eye.y < world.water.level + 0.45 && world.covered?.(eye.x, eye.z)) eye.y = world.water.level + 0.45;
    }
    race?.update(now, dt);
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
    phoneWheel.tell(car, carName, now);
    shade();
    model.glazing.send(renderer);
    clock.begin();
    living.updateReflections(rig.camera, thrift.level);
    cockpit.reflect(scene, rig.camera, living.unmirrored, thrift.level, living.water);
    if (lens) lens.render(scene, rig.camera, car, lighting.climate.light, rig.take, dt);
    else renderer.render(scene, rig.camera);
    if (thrift.level < 2) mirror?.update(car.position, unseen, lighting.sky);
    clock.end();
  }
  const release = () => { touch.release(); rig.release(); };
  loop.meet({
    frame, resize, release,
    silence: () => audio.suspend(),
    sound: () => audio.resume(),
    lost: () => hud.toast('Graphics paused — recovering…', 4),
    restored() {
      clock.reset();
      resize();
      lighting.restore(rig.camera.position);
      mirror?.forget();
      living.forget();
      model.glazing.warm(renderer);
      lighting.markShadowDirty();
      renderer.shadowMap.needsUpdate = true;
      hud.toast('Graphics restored', 2.4);
    },
  });
  // Whoever looks, be it the driver, the mirror or a reflection, gets the trees in view
  const { lamps } = lighting.shadows, pieces = lighting.shadows.still = new StillScene(world.group, world.trees ? [world.trees.group] : []);
  scene.onBeforeRender = (_renderer, _scene, camera) => {
    world.view?.(camera);
    world.trees?.view(camera, lamps);
    pieces.look(camera);
  };
  scene.onAfterRender = () => pieces.back();
  // While the shaders were made, all that is usually hidden was in the picture and the trees were not: draw the shadows again
  lighting.markShadowDirty();
  sharpness.watch(await screenBeat());
  requestAnimationFrame((now) => {
    loop.start(now);
    // The first picture takes longest. Once it is there, the loading screen fades.
    loading.classList.add('done');
    race?.ready();
    setTimeout(() => loading.remove(), 600);
    void loadPhotos(renderer, scene, rig.camera.position);
    world.opened?.();
  });

  // Handle for poking at the simulation from the console during development
  if (import.meta.env.DEV) Object.assign(window, { game: { bounce, hud, car, carId, driver, rig, tick, world, renderer, scene, restart, lighting, smoke, debris, skids, model, beams, audio, mirror, living, thrift, lens, sharpness, texturesSettled } });
}
