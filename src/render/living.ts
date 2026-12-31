import * as THREE from 'three';
import type { CarAudio } from '../audio/carAudio';
import type { Ambience } from '../audio/ambience';
import { Afloat } from '../physics/afloat';
import { isF1Car } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { createGroundSample } from '../physics/ground';
import { ploughs } from '../physics/standing';
import type { World } from '../world/kit';
import type { CarModel } from './carModel';
import { CLIMATE, type Climate } from './climate';
import { Seen } from './gpuQueries';
import { PLANAR_UNIFORMS, PlanarReflection } from './planarReflection';
import { type Cost, isHandheld, isHeavyShadowFrame } from './quality';
import { atSea, Boats, berthsAlong } from '../world/boats';
import { Birds } from './birds';
import { Grass } from './grass';
import { Grime, type Surroundings } from './grime';
import { Rain } from './rain';
import { Mud, MUD } from './mud';
import { Puddles } from './puddles';
import type { Smoke } from './smoke';
import { soilAt } from './soil';
import type { CarShape } from './carShape';
import { Shower } from './shower';
import { STREET_UNIFORMS } from './reflections';
import { WetScreen } from './wipers';
import { Water } from './water';
import { HEADLIGHT } from './headlight';
import { type Exposed, exposeAll, LampGlow, LampMap, SHINING } from './weathered';

/** Things in the world that water runs off without leaving a trace */
const DRY = new Set(['MeshBasicMaterial', 'ShaderMaterial']);

/**
 * Hands the map over to the weather. Can be called again: whatever has been handed over stays as it is.
 * @returns whether any of its ground takes ruts
 */
export function exposeWorld(group: THREE.Object3D, cost: Cost, handheld: boolean): boolean {
  const mirrors = cost.reflections > 0, puddlesOn = cost.puddles > 0;
  let yields = false;
  exposeAll(group, (mat): Exposed | undefined => {
    const standard = mat as THREE.MeshStandardMaterial;
    const leaf = standard.alphaTest > 0.2 || !!mat.userData.wire;
    // Nothing is looked at more than once a dot there, and it would be a wall: blend it instead
    if (mat.alphaToCoverage && handheld && !cost.air) { mat.alphaToCoverage = false; mat.transparent = true; mat.alphaTest = 0.03; mat.depthWrite = false; }
    const soft = cost.mud ? (mat.userData.soft as Exposed['soft']) : undefined;
    yields ||= !!soft;
    // Earth mirrors nothing, and has enough pictures to look at as it is
    return { retro: mat.userData.retro as number | undefined, soaks: !DRY.has(mat.type), leaf, soft, puddles: puddlesOn && !leaf && !mat.transparent, mirrors: mirrors && !leaf && !soft };
  });
  return yields;
}

/** What the hour and the weather bring to a map: light from lamps, wet ground, and whatever moves about */
export class Living {
  /** What a mirror leaves out */
  readonly unmirrored: THREE.Object3D[] = [];
  private readonly glow?: LampGlow;
  private readonly lampMap: LampMap;
  readonly water?: Water;
  readonly planarReflection?: PlanarReflection;
  private readonly waterSeen?: Seen;
  /** The car in the water, on maps with any */
  readonly afloat?: Afloat;
  private readonly grass?: Grass;
  private readonly birds?: Birds;
  private readonly boats?: Boats;
  private readonly puddles: Puddles;
  /** Only on High */
  readonly mud?: Mud;
  /** Dust, mud and water on the car */
  readonly grime: Grime;
  private readonly weather: Surroundings;
  /** For each wheel: how deep it stood in water a moment ago, m, and how brown what it throws up is, 0..1 */
  private readonly stood = [0, 0, 0, 0];
  private readonly brown = [0, 0, 0, 0];
  /** Water under each wheel, that of a puddle or of a river, m */
  private readonly deep = [0, 0, 0, 0];
  private sinceSlap = 0;
  private readonly rain: Rain;
  /** All water in the air but the rain itself */
  readonly shower: Shower;
  private readonly screen: WetScreen;
  private readonly around: Parameters<Ambience['update']>[1] = { wind: 0, rain: 0, surf: 0, night: 0, green: 0, speed: 0 };
  private trimmed = 0;
  private planarInitialized = false;
  private planarTick = 0;
  private sinceShore = 0;
  private bubbles = 0;
  private readonly side = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private readonly spot = new THREE.Vector3();
  private readonly goes = new THREE.Vector3();

  constructor(
    renderer: THREE.WebGLRenderer, private readonly scene: THREE.Scene, private readonly world: World, private readonly car: Vehicle, private readonly model: CarModel,
    private readonly climate: Climate, private readonly smoke: Smoke, heightAt: (x: number, z: number) => number, cost: Cost, shape: CarShape,
  ) {
    const lamps = world.lamps;
    this.lampMap = new LampMap(lamps?.at ?? [], heightAt, cost.lampMap, lamps?.tall);
    if (lamps?.at.length) {
      this.glow = new LampGlow(lamps.at, heightAt, lamps.tall);
      scene.add(this.glow.mesh);
      // Paint and puddles work out their own picture of each lamp
      this.unmirrored.push(this.glow.mesh);
    }
    PLANAR_UNIFORMS.uPlanarMap.value = null;
    PLANAR_UNIFORMS.uPlanarOn.value = 0;
    if (world.water) {
      if (world.water.kind === 'sea') CLIMATE.uShore.value = world.water.level;
      this.water = new Water(renderer, world.water, cost.waves, cost.waves > 128, world.covered && { covers: (x, z) => world.covered!(x, z), bounds: world.chart.bounds });
      scene.add(this.water.mesh);
      this.unmirrored.push(this.water.mesh);
      if (cost.planarReflection > 0) {
        this.planarReflection = new PlanarReflection(renderer, world.water.level, cost.planarReflection);
        this.planarReflection.mover = { root: model.root, reach: 3.4 };
        this.waterSeen = new Seen(renderer, this.water.mesh);
      }
      const { water } = this;
      const { level } = world.water;
      const sample = createGroundSample();
      const covers = (x: number, z: number) => world.covered?.(x, z) ?? false;
      const { bounds } = world.chart;
      const berths = world.water.kind === 'sea' ? atSea(covers, bounds, 9) : berthsAlong(covers, bounds, 14, world.moorings);
      if (berths.length) scene.add((this.boats = new Boats(world.water.kind === 'sea', berths, level, (x, z) => water.heightAt(x, z), covers, water.sails)).mesh);
      this.afloat = new Afloat(car, {
        surface: (x, z) => level + water.heightAt(x, z),
        covers: (x, z) => world.covered?.(x, z) ?? false,
        bed: (x, z) => world.ground.sample(x, z, sample).height,
      });
    }
    if (world.turf && cost.tufts > 0) {
      this.grass = new Grass(cost.tufts, world.turf, cost.fineSurroundings, cost.tufts > 5000 ? 0.42 : cost.tufts <= 900 ? 0.68 : 0.56);
      scene.add(this.grass.mesh);
      this.unmirrored.push(this.grass.mesh);
    }
    if (world.square && cost.birds > 0) {
      this.birds = new Birds(cost.birds, { heightAt, square: (x, z) => world.square!(x, z), sea: world.water?.kind === 'sea', country: !world.busy });
      scene.add(this.birds.mesh);
      this.unmirrored.push(this.birds.mesh);
    }
    smoke.soil = (x, z, kind, out) => soilAt(world.ground, x, z, kind, 0.4, out);
    const handheld = isHandheld();
    this.puddles = new Puddles(renderer, world.ground, cost.puddles);
    this.rain = new Rain(cost.drops);
    this.shower = new Shower(car, shape, handheld ? Math.round(Math.max(256, cost.drops * 0.6)) : cost.drops, heightAt, smoke);
    smoke.shape = shape;
    scene.add(this.rain.mesh, this.shower.spray.mesh, this.shower.sheets.mesh);
    this.unmirrored.push(this.rain.mesh, this.shower.spray.mesh, this.shower.sheets.mesh);
    this.screen = new WetScreen(model.glazing.panes[0], !isF1Car(car.spec));
    const yields = exposeWorld(world.group, cost, handheld);
    // A phone has less memory: it remembers half as far
    if (yields) this.mud = new Mud(renderer, handheld ? Math.min(cost.mud, 1024) : cost.mud);
    exposeAll(model.root, (mat) => ({ retro: mat.userData.retro as number | undefined }));
    this.grime = new Grime(model, cost.fineSurroundings ? 96 : 64);
    this.weather = { wet: 0, rain: 0, depth: 0, puddles: this.puddles.depth, soil: (x, z, kind, out) => soilAt(world.ground, x, z, kind, 0.3, out) };
  }

  /** Leave out what is nice to have, on a device that cannot keep up. @param level see `Thrift` */
  trim(level: number) {
    this.trimmed = level;
    if (this.grass) this.grass.mesh.visible = false;
    // Ruts stay, but flat
    MUD.uMudAt.value.w = level > 1 ? 0 : 12;
    if (level > 1) {
      // The street mirrored in the car would stay behind
      STREET_UNIFORMS.uStreetOn.value = 0;
      PLANAR_UNIFORMS.uPlanarOn.value = 0;
    }
    if (level > 2) {
      if (this.birds) this.birds.mesh.visible = false;
      // Its mist stays, as cheap as any smoke
      this.shower.clear();
      this.shower.fine = false;
    }
  }

  /** Whatever else is in the scene takes the light of the hour, but does not get wet */
  settle() {
    this.mud?.warm();
    exposeAll(this.scene, (mat) => ({ retro: mat.userData.retro as number | undefined }));
  }

  /** What happens to the car: wet roads and open water. Before the picture, with each step of the car. */
  tick(dt: number, audio: CarAudio) {
    const { car, smoke, afloat, water, shower } = this;
    const wet = CLIMATE.uWet.value;
    car.wet = wet;
    // Slower down here than up where the clouds go
    smoke.wind.set(0.62, 0.38).multiplyScalar(this.climate.wind);
    // Under water nothing raises dust
    smoke.wet = afloat && afloat.depth > 0.03 ? 1 : wet;
    if (afloat && water) {
      afloat.update(dt);
      const { x, y, z } = car.position;
      const level = water.body.level;
      if (afloat.hit > 0) {
        const hit = afloat.hit;
        if (hit > 0.8) {
          shower.plunge(level, Math.min(hit, 14));
          water.push(1, x, z, -Math.min(0.55, hit * 0.05), 3);
          audio.play('splash', Math.min(1, hit / 9));
        }
        afloat.hit = 0;
      } else water.push(1, x, z, 0, 3);
      if (afloat.depth > 0.05) {
        this.ahead.set(0, 0, 1).applyQuaternion(car.orientation);
        const flat = Math.hypot(car.velocity.x, car.velocity.z);
        const push = afloat.floating ? -Math.max(-0.05, Math.min(0.05, car.velocity.y * 0.02)) + 0.004 * Math.min(flat, 6) : 0.006 * Math.min(flat, 9) * Math.min(1, afloat.depth * 2.5);
        const way = Math.sign(car.forwardSpeed || 1) * 1.7;
        water.push(0, x + this.ahead.x * way, z + this.ahead.z * way, push, 1.7);
        // While its wheels still find ground it throws the water up as in any puddle: see `wade`. After that air comes out of it
        this.bubbles += afloat.floating ? dt * 26 * Math.max(0, 1 - afloat.time / 9) : 0;
        for (; this.bubbles >= 1; this.bubbles--) {
          const side = Math.random() < 0.5 ? -1 : 1, up = 0.5 + Math.random();
          this.side.set(1, 0, 0).applyQuaternion(car.orientation).multiplyScalar(side);
          const along = 1.9 * (Math.random() * 2 - 1);
          this.spot.set(x + this.side.x * 0.95 + this.ahead.x * along, level + 0.05, z + this.side.z * 0.95 + this.ahead.z * along);
          this.goes.set(this.side.x * (0.6 + 0.25 * flat) + car.velocity.x * 0.5, up, this.side.z * (0.6 + 0.25 * flat) + car.velocity.z * 0.5);
          shower.gush(this.spot, this.goes, 0.02 + 0.03 * Math.random());
        }
      } else water.push(0, x, z, 0, 3);
      if (y < level - 30) afloat.gone = true;
    }
    const { birds } = this;
    if (birds && this.trimmed < 3) {
      birds.update(dt, car.position, car.velocity);
      if (birds.startled > 2) { audio.play('wings', Math.min(1, birds.startled / 8), { away: 8 }); birds.startled = 0; }
    }
    this.wade(dt, audio, wet);
    const { weather } = this;
    weather.wet = wet;
    weather.rain = this.climate.rain;
    weather.depth = afloat?.depth ?? 0;
    this.grime.tick(dt, car, weather);
    const { thunder } = this.climate;
    for (let i = thunder.length - 1; i >= 0; i--) {
      thunder[i] -= dt;
      if (thunder[i] > 0) continue;
      audio.play('thunder', 0.4 + 0.6 * Math.random(), { pitch: 0.75 + 0.35 * Math.random() });
      thunder.splice(i, 1);
    }
    this.listen(dt, audio);
  }

  /** Water on the road and in puddles, and what the tyres do with it. What it does to the car is worked out in physics/standing.ts. */
  private wade(dt: number, audio: CarAudio, wet: number) {
    const { car, puddles, stood, brown, shower, afloat, deep } = this;
    puddles.feel(car);
    const wades = afloat !== undefined && afloat.depth > 0, level = wades ? this.water!.body.level : -Infinity;
    this.sinceSlap += dt;
    const flat = Math.hypot(car.velocity.x, car.velocity.z);
    for (let i = 0; i < 4; i++) {
      const depth = puddles.depth[i], w = car.wheels[i];
      car.puddle[i] = depth;
      deep[i] = wades && !afloat!.floating ? Math.max(depth, level - w.contact.y) : depth;
      const entered = depth > 0.006 && stood[i] <= 0.006;
      stood[i] = depth;
      // It carries the earth of the road it has come over for a while
      const dirt = w.surface === 'dirt' ? 1 : w.surface === 'grass' ? 0.55 : 0;
      if (w.onGround) brown[i] += (dirt - brown[i]) * Math.min(1, dt * (dirt > brown[i] ? 8 : 1.2) * Math.min(1, flat / 4));
      if (entered && this.sinceSlap > 0.16 && flat > 3) {
        const much = Math.min(1, depth / 0.03), pace = Math.min(1, flat / 17);
        this.sinceSlap = 0;
        audio.play('splash', Math.min(0.75, 0.1 + 0.6 * pace * (0.5 + 0.5 * much)), { pitch: 1.75 - 0.6 * pace + 0.2 * Math.random() });
      }
    }
    // Where a puddle is deeper than the car is high its body ploughs as well; in a river physics/afloat.ts sees to that
    if (!wades) {
      const { depth } = puddles, dips = (depth[0] + depth[1] + depth[2] + depth[3]) / 4 - shower.outline.low;
      if (dips > 0) car.velocity.multiplyScalar(ploughs(dips, 2 * shower.outline.half, car.spec.mass, flat, dt));
    }
    shower.wind.copy(this.smoke.wind);
    // A river or a ford is a puddle that goes on: wheels and body throw it up in the same way, however deep, until the car floats
    shower.tick(dt, deep, wades && afloat!.depth > 0.12 ? 0 : wet, brown, level);
  }

  private listen(dt: number, audio: CarAudio) {
    const { around, world, car } = this;
    around.wind = Math.min(1, this.climate.wind / 2.6);
    around.rain = this.climate.rain;
    around.night = CLIMATE.uNight.value;
    around.speed = car.speed;
    around.green = world.trees ? (world.lines?.length ? 1 : 0.5) : 0.25;
    // How far it is to the sea, felt out a direction at a time
    this.sinceShore += dt;
    if (world.water?.kind === 'sea' && world.covered && this.sinceShore > 0.4) {
      this.sinceShore = 0;
      let nearest = 260;
      for (let a = 0; a < 8; a++) for (let d = 0; d < nearest; d += 20) {
        if (world.covered(car.position.x + Math.sin(a * 0.785) * d, car.position.z + Math.cos(a * 0.785) * d)) { nearest = d; break; }
      }
      around.surf = (1 - nearest / 260) ** 2;
    }
    audio.surround(dt, around);
  }

  /** Dry again and clean, at the start of another drive */
  dry() {
    this.afloat?.dry();
    this.shower.clear();
    this.mud?.clear();
    this.grime.clean();
  }

  update(dt: number, brake: number, camera: THREE.Vector3, tall: number) {
    const { car, model } = this;
    const u = CLIMATE;
    model.lampsOn = this.climate.dark;
    const front = car.spec.id === 'quattro' ? 1.96 : 2;
    this.side.set(1, 0, 0).applyQuaternion(car.orientation);
    this.up.set(0, 1, 0).applyQuaternion(car.orientation);
    this.ahead.set(0, 0, 1).applyQuaternion(car.orientation);
    const { side: s, up: v, ahead: a } = this;
    const on = model.lampsOn ? 1 : 0;
    // Nobody asks where lamps are that are off, and by day a hundred shaders need not be told
    if (on) {
      u.uBeamTurn.value.set(s.x, v.x, a.x, s.y, v.y, a.y, s.z, v.z, a.z);
      u.uBeamAt.value.copy(car.position).addScaledVector(a, front).addScaledVector(v, 0.62 - car.spec.cgHeight);
    }
    u.uBeam.value.set(on * (model.beams[0] + model.beams[1]) * 0.5, on * (0.35 + 1.1 * brake), front + 1.9);
    // High beams where no street lamps are, once under way; dipped in rain, which would only shine back
    const kind = HEADLIGHT.uBeamKind.value;
    let lit = 0;
    for (const lamp of SHINING.uNearLamps.value) lit += lamp.w;
    // Once on they stay on a little longer, or they would blink at a bend taken at just that pace
    const stay = kind.w > 0.5;
    const high = on && lit < (stay ? 0.6 : 0.3) && car.speed > (stay ? 9 : 12) && this.climate.rain < (stay ? 0.2 : 0.1) ? 1 : 0;
    kind.w += (high - kind.w) * Math.min(1, dt * 4);
    if (Math.abs(kind.w - high) < 0.01) kind.w = high;
    if (car.spec.id === 'quattro') kind.set(1, 0.86, 0.66, kind.w);
    else kind.set(0.97, 0.97, 1, kind.w);
    this.screen.update(dt, Math.max(this.climate.rain, this.smoke.drench, this.shower.glass), this.car.speed);
    this.rain.update(dt, this.climate.rain, this.climate.wind, camera);
    this.shower.spray.watch(camera, tall, dt);
    if (!this.trimmed) this.grass?.update(car, camera, this.climate.wind);
    this.boats?.update(dt, Math.min(1, this.climate.wind / 2));
    this.puddles.update(dt, car);
    if (this.mud) {
      this.mud.update(dt, car);
      // The wheels already stand in the ground they have pressed down; what the picture adds is only the rest
      const { wheels: [a, b, c, d] } = car;
      model.sink = Math.max(0, this.mud.sink - (a.soil.sink + b.soil.sink + c.soil.sink + d.soil.sink) / 4);
    }
    this.grime.update(car, model.sink);
    const { relit, shine, lanterns } = this.world.breakage;
    if (relit.length) {
      for (const lamp of relit) {
        this.lampMap.dim(lamp, shine[lamp]);
        this.glow?.dim(lamp, shine[lamp], lanterns[lamp]);
      }
      relit.length = 0;
    }
    this.glow?.update();
    if (u.uNight.value > 0.02) this.lampMap.gather(camera, a);
    this.water?.update(dt, camera, this.climate.light.toLight, this.climate.wind, car.position);
  }

  /** Renders real-time planar water reflections before the main scene pass; paces to 30 Hz and yields under shadow/thrift pressure. */
  updateReflections(camera: THREE.PerspectiveCamera, thriftLevel = this.trimmed) {
    if (!this.water) return;
    this.water.view(camera);
    if (!this.planarReflection) return;
    // Behind the houses nobody misses it. What was mirrored when it was last in view would be wrong when it comes back.
    const seen = this.waterSeen!.update() && this.water.inView;
    if (!seen) {
      PLANAR_UNIFORMS.uPlanarOn.value = 0;
      this.planarInitialized = false;
    }
    const pacedSkip = this.planarInitialized && (this.planarTick++ & 1) === 1;
    const skip = !seen || isHeavyShadowFrame() || thriftLevel >= 2 || pacedSkip;
    this.planarReflection.update(this.scene, camera, this.water.mesh, skip, this.unmirrored, this.water.span);
    if (!skip) this.planarInitialized = true;
  }

  /** Releases GPU resources owned by Living and resets shared planar reflection uniforms. */
  /** The graphics chip has lost everything, and with it the question whether the water is in sight */
  forget() { this.waterSeen?.reset(); }

  dispose() {
    this.planarReflection?.dispose();
    PLANAR_UNIFORMS.uPlanarMap.value = null;
    PLANAR_UNIFORMS.uPlanarOn.value = 0;
    this.water?.dispose();
    this.grass?.dispose();
    this.birds?.dispose();
    this.boats?.dispose();
    this.puddles.dispose();
    this.mud?.dispose();
    this.grime.dispose();
    this.rain.dispose();
    this.shower.dispose();
  }
}
