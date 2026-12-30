import * as THREE from 'three';
import type { CarAudio } from '../audio/carAudio';
import type { Ambience } from '../audio/ambience';
import { Afloat } from '../physics/afloat';
import type { Vehicle } from '../physics/vehicle';
import { createGroundSample } from '../physics/ground';
import type { World } from '../world/kit';
import type { CarModel } from './carModel';
import { CLIMATE, type Climate } from './climate';
import { Seen } from './gpuQueries';
import { PLANAR_UNIFORMS, PlanarReflection } from './planarReflection';
import { type Cost, isHandheld, isHeavyShadowFrame } from './quality';
import { atSea, Boats, berthsAlong } from '../world/boats';
import { Birds } from './birds';
import { Grass } from './grass';
import { Rain, Spray } from './rain';
import { Mud, MUD } from './mud';
import { Puddles } from './puddles';
import type { Smoke } from './smoke';
import { STREET_UNIFORMS } from './reflections';
import { WetScreen } from './wipers';
import { Water } from './water';
import { type Exposed, exposeAll, LampGlow, LampMap } from './weathered';

/** Things in the world that water runs off without leaving a trace */
const DRY = new Set(['MeshBasicMaterial', 'ShaderMaterial']);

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
  /** For each wheel: drops still owed, and how deep it stood in water a moment ago, m */
  private readonly gush = [0, 0, 0, 0];
  private readonly stood = [0, 0, 0, 0];
  private readonly haze = [0, 0, 0, 0];
  private readonly clods = [0, 0, 0, 0];
  private sinceSlap = 0;
  private brown = 0;
  private readonly rain: Rain;
  private readonly spray: Spray;
  private readonly screen: WetScreen;
  private readonly drip = [0, 0, 0, 0];
  private readonly around: Parameters<Ambience['update']>[1] = { wind: 0, rain: 0, surf: 0, night: 0, green: 0, speed: 0 };
  private trimmed = 0;
  private sinceShore = 0;
  private bubbles = 0;
  private readonly side = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();

  constructor(
    renderer: THREE.WebGLRenderer, private readonly scene: THREE.Scene, private readonly world: World, private readonly car: Vehicle, private readonly model: CarModel,
    private readonly climate: Climate, private readonly smoke: Smoke, heightAt: (x: number, z: number) => number, cost: Cost,
  ) {
    const lamps = world.lamps;
    this.lampMap = new LampMap(lamps?.at ?? [], heightAt, cost.lampMap, lamps?.tall);
    if (lamps?.at.length) {
      this.glow = new LampGlow(lamps.at, heightAt, lamps.tall);
      scene.add(this.glow.mesh);
    }
    PLANAR_UNIFORMS.uPlanarMap.value = null;
    PLANAR_UNIFORMS.uPlanarOn.value = 0;
    if (world.water) {
      if (world.water.kind === 'sea') CLIMATE.uShore.value = world.water.level;
      this.water = new Water(renderer, world.water, cost.waves, cost.waves > 128);
      scene.add(this.water.mesh);
      this.unmirrored.push(this.water.mesh);
      if (cost.planarReflection > 0) {
        this.planarReflection = new PlanarReflection(renderer, world.water.level, cost.planarReflection);
        this.waterSeen = new Seen(renderer, this.water.mesh);
      }
      const { water } = this;
      const { level } = world.water;
      const sample = createGroundSample();
      const covers = (x: number, z: number) => world.covered?.(x, z) ?? false;
      const { bounds } = world.chart;
      const berths = world.water.kind === 'sea' ? atSea(covers, bounds, 9) : berthsAlong(covers, bounds, 14);
      if (berths.length) scene.add((this.boats = new Boats(world.water.kind === 'sea', berths, level, (x, z) => water.heightAt(x, z), covers)).mesh);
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
    const handheld = isHandheld();
    this.puddles = new Puddles(renderer, world.ground, cost.puddles);
    this.rain = new Rain(cost.drops);
    this.spray = new Spray(Math.max(handheld ? 256 : 1000, Math.round(cost.drops * 0.8)));
    scene.add(this.rain.mesh, this.spray.points);
    this.unmirrored.push(this.rain.mesh, this.spray.points);
    this.screen = new WetScreen(model.glazing.panes[0]);
    const mirrors = cost.reflections > 0;
    const puddlesOn = cost.puddles > 0;
    let yields = false;
    exposeAll(world.group, (mat): Exposed | undefined => {
      const standard = mat as THREE.MeshStandardMaterial;
      const leaf = standard.alphaTest > 0.2;
      const soft = cost.mud ? (mat.userData.soft as Exposed['soft']) : undefined;
      yields ||= !!soft;
      // Earth mirrors nothing, and has enough pictures to look at as it is
      return { soaks: !DRY.has(mat.type), leaf, soft, puddles: puddlesOn && !leaf && !mat.transparent, mirrors: mirrors && !leaf && !soft };
    });
    // A phone has less memory: it remembers half as far
    if (yields) this.mud = new Mud(renderer, handheld ? Math.min(cost.mud, 1024) : cost.mud);
    exposeAll(model.root, () => ({}));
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
      this.spray.points.visible = false;
    }
  }

  /** Whatever else is in the scene takes the light of the hour, but does not get wet */
  settle() {
    exposeAll(this.scene, () => ({}));
  }

  /** What happens to the car: wet roads and open water. Before the picture, with each step of the car. */
  tick(dt: number, audio: CarAudio) {
    const { car, smoke, afloat, water, spray } = this;
    const wet = CLIMATE.uWet.value;
    car.wet = wet;
    // Under water nothing raises dust
    smoke.wet = afloat && afloat.depth > 0.03 ? 1 : wet;
    if (afloat && water) {
      afloat.update(dt);
      const { x, y, z } = car.position;
      const level = water.body.level;
      if (afloat.hit > 0) {
        const hit = afloat.hit;
        if (hit > 0.8) {
          spray.splash(car.position, level, Math.min(hit, 14), 1.6);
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
        this.bubbles += dt * (afloat.floating ? 26 * Math.max(0, 1 - afloat.time / 9) : 9 * flat * Math.min(1, afloat.depth * 3));
        for (; this.bubbles >= 1; this.bubbles--) {
          const side = Math.random() < 0.5 ? -1 : 1, up = afloat.floating ? 0.5 + Math.random() : 0.12 * flat + Math.random();
          this.side.set(1, 0, 0).applyQuaternion(car.orientation).multiplyScalar(side);
          const along = 1.9 * (afloat.floating ? Math.random() * 2 - 1 : Math.sign(way));
          spray.throw(x + this.side.x * 0.9 + this.ahead.x * along, level + 0.05, z + this.side.z * 0.9 + this.ahead.z * along,
            this.side.x * (0.6 + 0.25 * flat) + car.velocity.x * 0.5, up, this.side.z * (0.6 + 0.25 * flat) + car.velocity.z * 0.5, 12 + 40 * Math.random() ** 2, 0.5 + 0.5 * Math.random());
        }
      } else water.push(0, x, z, 0, 3);
      if (y < level - 30) afloat.gone = true;
    }
    const { birds } = this;
    if (birds && this.trimmed < 3) {
      birds.update(dt, car.position, car.velocity);
      if (birds.startled > 2) { audio.play('wings', Math.min(1, birds.startled / 8), { away: 8 }); birds.startled = 0; }
    }
    this.wade(dt, audio);
    if (wet > 0.3 && car.speed > 3 && this.trimmed < 3) this.tyres(dt, wet);
    if (this.mud && wet > 0.25 && this.trimmed < 3) this.sling(dt, wet);
    const { thunder } = this.climate;
    for (let i = thunder.length - 1; i >= 0; i--) {
      thunder[i] -= dt;
      if (thunder[i] > 0) continue;
      audio.play('thunder', 0.4 + 0.6 * Math.random(), { pitch: 0.75 + 0.35 * Math.random() });
      thunder.splice(i, 1);
    }
    this.listen(dt, audio);
  }

  /** Through standing water: each tyre throws up a wing of it, the car is held back a little and may swim up */
  private wade(dt: number, audio: CarAudio) {
    const { car, spray, side, ahead, puddles, gush, stood } = this;
    puddles.feel(car);
    this.sinceSlap += dt;
    const flat = Math.hypot(car.velocity.x, car.velocity.z);
    const swims = Math.min(1, Math.max(0, (flat - 13) / 17));
    ahead.set(0, 0, 1).applyQuaternion(car.orientation);
    const way = Math.sign(car.forwardSpeed || 1);
    let held = 0, dirt = 0;
    for (let i = 0; i < 4; i++) {
      const depth = puddles.depth[i];
      const much = Math.min(1, depth / 0.03);
      car.swim[i] = much * swims;
      held += much;
      const entered = depth > 0.006 && stood[i] <= 0.006;
      stood[i] = depth;
      if (much < 0.06 || flat < 1.2) { gush[i] = 0; continue; }
      const w = car.wheels[i];
      if (w.surface === 'dirt') dirt = 1;
      const pace = Math.min(1, flat / 17);
      gush[i] += dt * much * (30 + 720 * pace) * spray.share + (entered ? (8 + 60 * pace) * spray.share : 0);
      if (entered && this.sinceSlap > 0.16 && flat > 3) {
        this.sinceSlap = 0;
        audio.play('splash', Math.min(0.75, 0.1 + 0.6 * pace * (0.5 + 0.5 * much)), { pitch: 1.75 - 0.6 * pace + 0.2 * Math.random() });
      }
      if (this.trimmed > 2) { gush[i] = 0; continue; }
      for (; gush[i] >= 1; gush[i]--) {
        // Most of it goes outwards; what goes inwards strikes the underside
        const out = Math.random() < 0.8 ? w.side : -w.side;
        const r = Math.random(), veil = Math.random() < 0.36;
        const off = (0.7 + 4.6 * pace) * (0.3 + 0.8 * r), up = (0.7 + 6 * pace) * (0.15 + 0.85 * Math.random() ** 1.4) * (out === w.side ? 1 : 0.4);
        const drag = 0.55 + 0.4 * Math.random();
        side.set(out, 0, 0).applyQuaternion(car.orientation);
        spray.throw(w.contact.x + side.x * 0.15 + ahead.x * 0.12 * way * r, w.contact.y + 0.03, w.contact.z + side.z * 0.15 + ahead.z * 0.12 * way * r,
          car.velocity.x * drag + side.x * off, up, car.velocity.z * drag + side.z * off,
          veil ? 110 + 260 * pace * Math.random() + 60 * pace : 5 + 26 * Math.random() ** 3 * (0.4 + pace), Math.min(1.5, 0.25 + up * 0.23));
      }
      // The finest of it hangs in the air as a haze that the car drags along
      this.haze[i] += dt * much * pace * 34;
      for (; this.haze[i] >= 1; this.haze[i]--) this.smoke.vapour(w.contact, car.velocity, side.set(w.side, 0, 0).applyQuaternion(car.orientation), pace, w.surface === 'dirt');
    }
    if (held > 0) {
      car.velocity.x -= car.velocity.x * Math.min(1, dt * held * 0.05 * (0.3 + flat / 25));
      car.velocity.z -= car.velocity.z * Math.min(1, dt * held * 0.05 * (0.3 + flat / 25));
      this.brown += (dirt - this.brown) * Math.min(1, dt * 6);
      spray.mud = this.brown;
    } else if (this.afloat && this.afloat.depth > 0) spray.mud = this.brown = 0;
  }

  /** Lumps of mud torn out by tyres that slide or spin: off the tread backwards, and pushed out sideways */
  private sling(dt: number, wet: number) {
    const { car, spray, side, ahead, clods } = this;
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      const slip = Math.min(1, Math.max(0, (w.tire.slideSpeed - 1) / 6));
      if (!w.onGround || slip <= 0 || (w.groundKind !== 'dirt' && w.surface !== 'grass')) { clods[i] = 0; continue; }
      ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
      side.set(w.side, 0, 0).applyQuaternion(car.orientation);
      const spin = Math.max(-16, Math.min(16, car.wheelSpeed(i) * w.tire.radius - car.velocity.dot(ahead)));
      clods[i] += dt * slip * wet * (w.groundKind === 'dirt' ? 35 : 160) * spray.share;
      for (; clods[i] >= 1; clods[i]--) {
        const r = Math.random(), up = 0.5 + (1 + 3.4 * slip) * Math.random() ** 1.5, back = -spin * (0.25 + 0.4 * r), off = (Math.random() - 0.35) * 2.6;
        spray.throw(w.contact.x + side.x * 0.1 - ahead.x * 0.15, w.contact.y + 0.05, w.contact.z + side.z * 0.1 - ahead.z * 0.15,
          car.velocity.x * 0.55 + ahead.x * back + side.x * off, up, car.velocity.z * 0.55 + ahead.z * back + side.z * off, -(10 + 62 * Math.random() ** 2.2), Math.min(1.4, 0.3 + up * 0.2));
      }
    }
  }

  /** Drops flung off the tread and out from under it */
  private tyres(dt: number, wet: number) {
    const { car, spray, side, ahead } = this;
    ahead.set(0, 0, 1).applyQuaternion(car.orientation);
    const way = Math.sign(car.forwardSpeed || 1);
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      if (!w.onGround || car.damage.wheels[i].lost) continue;
      this.drip[i] = Math.min(this.drip[i] + dt * wet * Math.min(car.speed, 36) * 2.4, 6);
      side.set(w.side, 0, 0).applyQuaternion(car.orientation);
      for (; this.drip[i] >= 1; this.drip[i]--) {
        const out = Math.random() < 0.45 ? 1 : 0, r = Math.random();
        // Behind the tread it is carried up; beside it, it shoots out flat
        const [back, up, off] = out ? [0.75, 0.4 + r * 1.3, (0.5 + r) * Math.min(3.2, car.speed * 0.16)] : [0.35 + 0.4 * r, 0.6 + 0.085 * car.speed * r, (r - 0.5) * 0.7];
        spray.throw(w.contact.x - ahead.x * 0.22 * way + side.x * 0.1 * out, w.contact.y + 0.06, w.contact.z - ahead.z * 0.22 * way + side.z * 0.1 * out,
          car.velocity.x * back + side.x * off, up, car.velocity.z * back + side.z * off, 6 + 15 * Math.random() ** 2, 0.3 + 0.35 * Math.random());
      }
    }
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

  /** Dry again, at the start of another drive */
  dry() {
    this.afloat?.dry();
    this.mud?.clear();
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
    u.uBeamTurn.value.set(s.x, v.x, a.x, s.y, v.y, a.y, s.z, v.z, a.z);
    u.uBeamAt.value.copy(car.position).addScaledVector(a, front).addScaledVector(v, 0.62 - car.spec.cgHeight);
    const on = model.lampsOn ? 1 : 0;
    u.uBeam.value.set(on * (model.beams[0] + model.beams[1]) * 0.5, on * (0.35 + 1.1 * brake), front + 1.9);
    this.screen.update(dt, this.climate.rain, this.car.speed);
    this.rain.update(dt, this.climate.rain, this.climate.wind, camera);
    if (this.trimmed < 3) this.spray.update(dt, tall);
    if (!this.trimmed) this.grass?.update(car, camera, this.climate.wind);
    this.boats?.update(dt, Math.min(1, this.climate.wind / 2));
    this.puddles.update(dt, car);
    if (this.mud) {
      this.mud.update(dt, car);
      model.sink = this.mud.sink;
    }
    const { relit, shine, lanterns } = this.world.breakage;
    if (relit.length) {
      for (const lamp of relit) {
        this.lampMap.dim(lamp, shine[lamp]);
        this.glow?.dim(lamp, shine[lamp], lanterns[lamp]);
      }
      relit.length = 0;
    }
    this.glow?.update();
    this.water?.update(dt, camera, this.climate.light.toLight, this.climate.wind, car.position);
  }

  /** Renders real-time planar water reflections before the main scene pass; yields under shadow/thrift pressure. */
  updateReflections(camera: THREE.PerspectiveCamera, thriftLevel = this.trimmed) {
    if (!this.planarReflection || !this.water) return;
    // Behind the houses nobody misses it. What was mirrored when it was last in view would be wrong when it comes back.
    const seen = this.waterSeen!.update();
    if (!seen) PLANAR_UNIFORMS.uPlanarOn.value = 0;
    this.planarReflection.update(this.scene, camera, this.water.mesh, !seen || isHeavyShadowFrame() || thriftLevel >= 2, this.unmirrored);
  }

  /** Releases GPU resources owned by Living and resets shared planar reflection uniforms. */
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
    this.rain.dispose();
    this.spray.dispose();
  }
}
