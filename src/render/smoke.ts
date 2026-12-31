import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { clamp, smoothstep } from '../physics/util';
import { fades } from './fades';
import { disc, Haze, plumeMaterial } from './plume';
import { createSoil, type Soil } from './soil';
import { type CarShape, Contact } from './carShape';
import { covers, dropOf, FILM, shareOut, terminal, TREAD, upwash, WAYS } from './tyreWater';
import { type Draught, wakeAt } from './wake';

const SIZE = 128;

let sharedPuffTexture: THREE.DataTexture | undefined;

/** Four organic domain-warped puffs side by side: billowing normals (RG), curling wisp density (B), soft optical thickness (A) */
function puffs() {
  if (sharedPuffTexture) return sharedPuffTexture;
  const data = new Uint8Array(SIZE * 4 * SIZE * 4);
  const hash = (x: number, y: number, s: number) => Math.abs((Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453) % 1);
  const noise = (x: number, y: number, s: number) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const u = smoothstep(0, 1, x - i);
    const v = smoothstep(0, 1, y - j);
    return (hash(i, j, s) * (1 - u) + hash(i + 1, j, s) * u) * (1 - v) + (hash(i, j + 1, s) * (1 - u) + hash(i + 1, j + 1, s) * u) * v;
  };
  const fbmBillow = (x: number, y: number, seed: number) => {
    let n = 0;
    for (let o = 0, a = 0.5, f = 2.1; o < 5; o++, a *= 0.5, f *= 2.08) {
      n += a * (1 - Math.abs(2 * noise(x * f + 9.3, y * f + 9.7, seed + o) - 1));
    }
    return n;
  };
  const thick = new Float32Array(SIZE * SIZE);
  const wisp = new Float32Array(SIZE * SIZE);
  const at = (x: number, y: number) => thick[clamp(y, 0, SIZE - 1) * SIZE + clamp(x, 0, SIZE - 1)];
  const invSize = 2 / SIZE;
  for (let t = 0; t < 4; t++) {
    for (let y = 0; y < SIZE; y++) {
      const py = (y + 0.5) * invSize - 1;
      for (let x = 0; x < SIZE; x++) {
        const px = (x + 0.5) * invSize - 1;
        // Domain-warped curling eddies break any circular silhouette into organic billowing smoke/dust lobes
        const wx = (noise(px * 2.4 + 4.1, py * 2.4 + 7.3, t * 11 + 1) - 0.5) * 0.42;
        const wy = (noise(px * 2.4 + 8.7, py * 2.4 + 2.9, t * 11 + 2) - 0.5) * 0.42;
        const qx = px + wx;
        const qy = py + wy;
        const n = fbmBillow(qx, qy, t * 7);
        const fine = fbmBillow(qx * 1.9 + 3.2, qy * 1.9 - 1.7, t * 7 + 31);
        // Smooth radial falloff modulated by domain-warped curl so outer edges dissolve organically
        const dist = Math.hypot(px + wx * 0.45, py + wy * 0.45);
        const radial = clamp(1 - dist, 0, 1);
        const softRadial = radial * radial * (3 - 2 * radial);
        const body = clamp(n * 1.42 - 0.18 + 0.42 * softRadial, 0, 1);
        thick[y * SIZE + x] = clamp(softRadial * 1.55, 0, 1) * body;
        wisp[y * SIZE + x] = clamp(fine * 1.25 - 0.15 + 0.25 * n, 0, 1);
      }
    }
    for (let y = 0; y < SIZE; y++) {
      const py = (y + 0.5) * invSize - 1;
      for (let x = 0; x < SIZE; x++) {
        const px = (x + 0.5) * invSize - 1;
        const k = (y * SIZE * 4 + t * SIZE + x) * 4;
        // Round as a whole, and billowing in the small with crisp local curl relief
        data[k] = clamp(px * 0.55 - (at(x + 2, y) - at(x - 2, y)) * 1.85, -1, 1) * 127 + 128;
        data[k + 1] = clamp(py * 0.55 - (at(x, y + 2) - at(x, y - 2)) * 1.85, -1, 1) * 127 + 128;
        data[k + 2] = wisp[y * SIZE + x] * 255;
        data[k + 3] = at(x, y) * 255;
      }
    }
  }
  const texture = new THREE.DataTexture(data, SIZE * 4, SIZE);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  sharedPuffTexture = texture;
  return texture;
}

interface Puff {
  p: THREE.Vector3;
  v: THREE.Vector3;
  age: number;
  life: number;
  from: number;
  to: number;
  size: number;
  alpha: number;
  heat: number;
  seed: number;
  spinBase: number;
  spinRate: number;
  quad: number;
  floor: number;
  /** How the ground slopes there along x and z, and s until it is looked up again */
  slopeX: number;
  slopeZ: number;
  look: number;
  /** Made by this car just now: it is behind the body, not in its way, s */
  own: number;
  /** Water: the area its drops hide, m², spread ever thinner; 0 for anything else. And how fast they sink, m/s */
  cover: number;
  sinks: number;
  /** How fast the car that threw it up lifts the air behind it, m/s */
  rises: number;
  /** and how fast it went, m/s */
  rush: number;
  /** Thrown up by another car */
  theirs: boolean;
  r: number;
  g: number;
  b: number;
  /** Squared distance from the camera */
  far: number;
}
const byFar = (a: Puff, b: Puff) => b.far - a.far;
type Tint = readonly [number, number, number];
/** Cool blue-grey vulcanized tire smoke */
const RUBBER_SMOKE: Tint = [0.58, 0.61, 0.67];
const STEAM: Tint = [0.95, 0.96, 0.98];
const BURNT: Tint = [0.13, 0.13, 0.14];
export const DUST: Tint = [0.52, 0.47, 0.4];
/** Earthy-olive grass/turf kickup */
const TURF_DUST: Tint = [0.42, 0.44, 0.28];
/** Fine bits of straw */
export const CHAFF: Tint = [0.72, 0.6, 0.36];
/** Warm sunlit Portuguese golden-ochre gravel dust (#c9a675 / #b48d59 sunlit linear range) */
export const GRAVEL_DUST: Tint = [0.66, 0.49, 0.28];
const GRAVEL_DUST_DEEP: Tint = [0.53, 0.34, 0.16];
/** Crisp silvery-white fine water mist thrown by tires on wet asphalt */
const MIST: Tint = [0.75, 0.80, 0.86];
const MUDDY_MIST: Tint = [0.6, 0.52, 0.43];
const about = (spread: number) => (Math.random() - 0.5) * spread;

/**
 * Smoke from sliding tyres, steam from a holed radiator, and dust. The air it hangs in moves with the car:
 * pushed aside by the nose, dragged along and stirred up behind the tail.
 */
export class Smoke {
  readonly mesh: THREE.Mesh;
  private readonly puffs: Puff[];
  private readonly live: Puff[] = [];
  private readonly at: THREE.InstancedBufferAttribute;
  private readonly look: THREE.InstancedBufferAttribute;
  private readonly tint: THREE.InstancedBufferAttribute;
  private readonly foot: THREE.InstancedBufferAttribute;
  private readonly atArr: Float32Array;
  private readonly lookArr: Float32Array;
  private readonly tintArr: Float32Array;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly due = [0, 0, 0, 0];
  private readonly prevGround = [true, true, true, true];
  private steamDue = 0;
  private readonly padsDue = new Float32Array(4);
  /** How wet the ground is, 0..1: no dust, hardly any smoke, but spray */
  wet = 0;
  /** Where the wind goes near the ground, m/s */
  readonly wind = new THREE.Vector2(0.45, 0.25);
  /** What the ground is made of, for the colour of its dust */
  soil?: (x: number, z: number, kind: string, out: Soil) => Soil;
  private readonly haze: Haze;
  private readonly under = createSoil();
  /** m driven since a veil of dust was last left behind, and how thick the plume has been since */
  private since = 0;
  private plume = 0;
  private readonly plumeTint = new THREE.Color();
  /** Light that the water thrown up since the last veil keeps back, m², and m since then */
  private veil = 0;
  private sinceVeil = 0;
  private readonly draught: Draught = { along: 0, much: 0, up: 0, across: 0 };
  /** How much of what other cars throw up hits the windscreen, 0..1 */
  drench = 0;
  /** Other cars that leave mist in this picture, and in the last */
  private others = 0;
  private before = 1;
  private readonly flow = new Float64Array(WAYS);
  private readonly near = new Contact();
  /** The body it has to go round */
  shape?: CarShape;
  private next = 0;
  private readonly pos = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private readonly nose = new THREE.Vector3();
  private readonly probe = new THREE.Vector3(0, 0.3, 1.9);
  private readonly dustTint: [number, number, number] = [GRAVEL_DUST[0], GRAVEL_DUST[1], GRAVEL_DUST[2]];
  private readonly turfTint: [number, number, number] = [TURF_DUST[0], TURF_DUST[1], TURF_DUST[2]];
  private readonly mistTint: [number, number, number] = [MIST[0], MIST[1], MIST[2]];

  /** @param shadows whether the smoke lies in the shade of things */
  constructor(private readonly heightAt: (x: number, z: number) => number, private readonly max: number, shadows: boolean) {
    this.puffs = Array.from({ length: max }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), age: 1, life: 0, from: 0, to: 0, size: 0, alpha: 0, heat: 0, seed: 0, spinBase: 0, spinRate: 0, quad: 0, floor: 0, slopeX: 0, slopeZ: 0, look: 0, own: 0, cover: 0, sinks: 0, rises: 0, rush: 0, theirs: false, r: 1, g: 1, b: 1, far: 0 }));
    const geo = disc();
    const attribute = (name: string, size = 4) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(max * size), size).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    };
    this.at = attribute('puffAt');
    this.look = attribute('puffLook');
    this.tint = attribute('puffTint');
    this.foot = attribute('puffFoot', 2);
    this.atArr = this.at.array as Float32Array;
    this.lookArr = this.look.array as Float32Array;
    this.tintArr = this.tint.array as Float32Array;
    this.geo = geo;
    const map = { value: puffs() };
    this.mesh = new THREE.Mesh(geo, plumeMaterial(map, shadows));
    this.haze = new Haze(max >= 420 ? 384 : Math.round(max * 0.45), map, shadows, heightAt);
    this.mesh.add(this.haze.mesh);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
  }

  get count() {
    return this.live.length;
  }

  clear() {
    for (let i = 0; i < this.puffs.length; i++) {
      const p = this.puffs[i];
      p.age = p.life = 0;
    }
    this.live.length = 0;
    this.due[0] = this.due[1] = this.due[2] = this.due[3] = 0;
    this.prevGround[0] = this.prevGround[1] = this.prevGround[2] = this.prevGround[3] = true;
    this.steamDue = 0;
    this.padsDue.fill(0);
    this.geo.instanceCount = 0;
    this.at.clearUpdateRanges();
    this.look.clearUpdateRanges();
    this.tint.clearUpdateRanges();
    this.foot.clearUpdateRanges();
    this.haze.clear();
    this.since = this.plume = this.veil = this.sinceVeil = this.drench = this.others = 0;
    this.mesh.visible = false;
  }

  private emit(at: THREE.Vector3, v: THREE.Vector3, [r, g, b]: Tint, from: number, to: number, life: number, alpha: number, heat: number, own = 0) {
    const p = this.puffs[this.next];
    this.next = (this.next + 1) % this.max;
    if (p.age >= p.life) this.live.push(p);
    p.p.copy(at);
    p.v.copy(v);
    p.floor = this.heightAt(at.x, at.z);
    p.slopeX = clamp((this.heightAt(at.x + 0.8, at.z) - p.floor) * 1.25, -0.8, 0.8);
    p.slopeZ = clamp((this.heightAt(at.x, at.z + 0.8) - p.floor) * 1.25, -0.8, 0.8);
    const seed = Math.random();
    p.look = 0.15 + 0.3 * seed;
    p.age = 0;
    p.life = life;
    p.from = from;
    p.to = to;
    p.size = from;
    p.alpha = alpha;
    p.heat = heat;
    p.seed = seed;
    p.spinBase = seed * 6.283185;
    p.spinRate = (seed - 0.5) * 1.15;
    p.quad = Math.floor(seed * 3.999);
    p.own = own;
    p.cover = p.sinks = p.rises = p.rush = 0;
    p.theirs = false;
    p.r = r;
    p.g = g;
    p.b = b;
    return p;
  }

  /** A cloud thrown up at once: a tyre letting go, or a wall being hit */
  burst(at: THREE.Vector3, carVelocity: THREE.Vector3, tint: Tint, strength: number) {
    const count = Math.round(Math.min(5 + 12 * strength, this.max / 8));
    for (let i = 0; i < count; i++) {
      this.vel.set(about(5), Math.random() * 2, about(5)).multiplyScalar(0.4 + strength).addScaledVector(carVelocity, 0.2);
      this.pos.set(at.x + about(0.5), at.y + 0.15 + Math.random() * 0.3, at.z + about(0.5));
      this.emit(this.pos, this.vel, tint, 0.2, 0.8 + Math.random() * 0.9 * strength, 1.2 + Math.random() * 1.4, 0.18 + 0.22 * strength, 0);
    }
  }

  /** What a stone or a clod knocks out of dry ground as it lands. @param much 0..1 */
  strike(at: THREE.Vector3, v: THREE.Vector3, much: number, { r, g, b }: THREE.Color) {
    // The tyres come first
    if (this.wet > 0.3 || this.live.length > this.max * 0.6) return;
    const pale = 0.1, tint = this.turfTint;
    tint[0] = r * 1.15 + pale; tint[1] = g * 1.15 + pale; tint[2] = b * 1.15 + pale;
    this.pos.copy(at);
    this.pos.y += 0.03 + 0.05 * much;
    this.vel.copy(v).multiplyScalar(0.14);
    this.vel.y = 0.25 + 0.7 * much * Math.random();
    this.emit(this.pos, this.vel, tint, 0.05 + 0.06 * much, 0.24 + 0.55 * much, 0.5 + 0.9 * Math.random(), 0.12 + 0.26 * much, 0.02);
  }

  private tyres(car: Vehicle, dt: number) {
    const { ahead, right, pos, vel } = this;
    const plenty = this.max / 420;
    // At a standstill the smoke billows out from under the arches. On the move it is left where it was made.
    const calm = 1 / (1 + (car.speed / 7) ** 2);
    const awd = car.spec.drive === 'awd';
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      const { tire } = w;
      const harm = car.damage.wheels[i];
      const wasGround = this.prevGround[i];
      this.prevGround[i] = w.onGround;
      if (!w.onGround || harm.lost || (harm.punctured && harm.carcass === 0)) continue;
      // Water does not smoke, unless the tyre boils it off. What it throws up is seen to in shower.ts
      if (this.wet > 0.3 && (w.tire.surface < 90 || car.speed > 9)) continue;
      const dirt = w.groundKind === 'dirt';
      if (dirt) {
        const landed = !wasGround && (w.travelRate > 0.45 || w.load > 3600);
        const pace = smoothstep(2.5, 16, car.speed);
        const roll = 0.8 * smoothstep(5.5, 28, car.speed);
        const slide = 0.66 * smoothstep(1.25, 8.6, tire.slideSpeed) * clamp(w.load / 2600, 0.35, 1.2) + 0.22 * car.gravelSpray;
        // A wheel that digs in raises as much as it tears up
        const digs = 0.55 * clamp((w.soil?.thrown ?? 0) / 0.012, 0, 1);
        const thick = clamp(Math.max(roll, slide, digs) + 0.18 * Math.min(roll, slide) + (landed ? 0.45 : 0), 0, 1);
        if (thick < 0.02) continue;
        // On a beach or in a gravel trap it has the colour of those
        const sand = this.soil?.(w.contact.x, w.contact.z, 'dirt', this.under).sand ?? 0, { r: sr, g: sg, b: sb } = this.under.colour;
        this.dustTint[0] = GRAVEL_DUST[0] + (sr * 1.2 - GRAVEL_DUST[0]) * sand;
        this.dustTint[1] = GRAVEL_DUST[1] + (sg * 1.2 - GRAVEL_DUST[1]) * sand;
        this.dustTint[2] = GRAVEL_DUST[2] + (sb * 1.2 - GRAVEL_DUST[2]) * sand;
        this.trail(thick * (0.35 + 0.65 * pace), this.dustTint);
        ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
        right.set(w.side, 0, 0).applyQuaternion(car.orientation);
        const spin = car.wheelSpeed(i) * tire.radius - car.velocity.dot(ahead);
        const frontDrive = i < 2 && awd
          ? smoothstep(1.2, 6.0, Math.abs(spin)) * 0.32 + smoothstep(2.0, 7.0, tire.slideSpeed) * 0.20
          : 0;
        // Distinct per-wheel roostertails: rear wheels lead, AWD fronts stay crisp without flooding the tail
        const axleBias = i >= 2 ? 0.96 : awd ? 0.30 + frontDrive : 0.26;
        // Prevent low-speed pull-offs from stacking an opaque wall behind the bumper
        const speedSpread = 0.42 + 0.58 * pace;
        const landBoost = landed ? 2.0 * plenty : 0;
        this.due[i] = Math.min(this.due[i] + (4.5 + 16.5 * thick + 0.38 * car.speed * Math.min(1, thick * 2.5)) * axleBias * speedSpread * plenty * dt + landBoost, 4);
        for (; this.due[i] >= 1; this.due[i]--) {
          const thrown = -clamp(spin, -16, 16) * (0.14 + 0.22 * Math.random());
          // Track-aligned behind each wheel with slight outward bias so center gravel tracks & rear bumper stay visible
          pos.copy(w.contact).addScaledVector(ahead, -0.32 + about(0.16)).addScaledVector(right, about(0.15) + 0.08 + 0.08 * thick);
          pos.addScaledVector(car.velocity, -Math.random() * dt);
          pos.y += 0.11 + Math.random() * 0.13;
          vel.copy(car.velocity).multiplyScalar(0.04 + 0.16 * calm).addScaledVector(ahead, thrown * (0.35 + 0.65 * calm));
          vel.addScaledVector(right, (0.28 + Math.random() * 0.65) * calm + about(0.36) * (1 - calm));
          vel.y += 0.26 + 0.34 * thick + Math.random() * 0.38 + (landed ? 0.45 : 0);
          // Blend golden-ochre sunlit highlights with deep warm terracotta cores
          const depth = Math.random() * 0.68 + 0.32 * thick;
          this.dustTint[0] = (GRAVEL_DUST[0] + (GRAVEL_DUST_DEEP[0] - GRAVEL_DUST[0]) * depth) * (1 - sand) + sr * (1.2 - 0.25 * depth) * sand;
          this.dustTint[1] = (GRAVEL_DUST[1] + (GRAVEL_DUST_DEEP[1] - GRAVEL_DUST[1]) * depth) * (1 - sand) + sg * (1.2 - 0.25 * depth) * sand;
          this.dustTint[2] = (GRAVEL_DUST[2] + (GRAVEL_DUST_DEEP[2] - GRAVEL_DUST[2]) * depth) * (1 - sand) + sb * (1.2 - 0.25 * depth) * sand;
          this.emit(
            pos,
            vel,
            this.dustTint,
            0.18 + 0.10 * thick,
            0.7 + (1.1 + 1.1 * Math.random()) * thick * (0.55 + 0.45 * pace),
            1.35 + (1.45 + 1.0 * Math.random()) * (0.35 + 0.65 * thick),
            (0.17 + 0.29 * thick) * (0.62 + 0.38 * pace),
            0.06 + 0.10 * thick,
            0.8 * (1 - calm),
          );
        }
        continue;
      }
      const soft = w.surface === 'grass';
      if (soft) {
        // Short earthy-olive turf/soil kickup on grass slides or brisk off-road bursts
        const ground = this.soil?.(w.contact.x, w.contact.z, 'grass', this.under);
        const sand = ground?.sand ?? 0;
        // Bare sand gives off far more dust than turf
        const turfThick = clamp((0.42 * smoothstep(1.8, 8.5, tire.slideSpeed) + 0.16 * smoothstep(9, 26, car.speed)) * (1 + 1.1 * sand), 0, 1);
        if (turfThick < 0.025) continue;
        const dust = this.dustTint;
        const { r: lr, g: lg, b: lb } = this.under.colour;
        dust[0] = DUST[0] + (lr * 1.3 - DUST[0]) * sand;
        dust[1] = DUST[1] + (lg * 1.3 - DUST[1]) * sand;
        dust[2] = DUST[2] + (lb * 1.3 - DUST[2]) * sand;
        this.trail(turfThick * (0.4 + 0.6 * sand), dust);
        // Close enough behind each other to be one body, each as much thinner as there are more of them
        const often = 7 + 26 * turfThick + 0.5 * car.speed * turfThick, more = clamp((car.speed * 1.3) / often, 1, 3.5);
        this.due[i] = Math.min(this.due[i] + often * more * plenty * dt, 5);
        ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
        right.set(w.side, 0, 0).applyQuaternion(car.orientation);
        const spin = car.wheelSpeed(i) * tire.radius - car.velocity.dot(ahead);
        for (; this.due[i] >= 1; this.due[i]--) {
          const thrown = -clamp(spin, -12, 12) * (0.11 + 0.18 * Math.random());
          pos.copy(w.contact).addScaledVector(ahead, -0.22 + about(0.16)).addScaledVector(right, about(0.2) + 0.05);
          pos.addScaledVector(car.velocity, -Math.random() * dt);
          pos.y += 0.10 + Math.random() * 0.12;
          vel.copy(car.velocity).multiplyScalar(0.06 + 0.22 * calm).addScaledVector(ahead, thrown * (0.35 + 0.65 * calm));
          vel.addScaledVector(right, (0.28 + Math.random() * 0.75) * calm + about(0.45) * (1 - calm));
          vel.y += 0.30 + 0.35 * turfThick + Math.random() * 0.45;
          const mixEarth = Math.random() * 0.55;
          for (let c = 0; c < 3; c++) this.turfTint[c] = TURF_DUST[c] + (dust[c] - TURF_DUST[c]) * Math.max(mixEarth, sand);
          this.emit(
            pos,
            vel,
            this.turfTint,
            0.18 + 0.08 * turfThick,
            0.62 + (0.48 + 0.42 * Math.random()) * turfThick,
            0.95 + (0.85 + 0.55 * Math.random()) * turfThick,
            (0.19 + 0.25 * turfThick) / more ** 0.75,
            0,
            0.7 * (1 - calm),
          );
        }
        continue;
      }
      // Dry asphalt slip/drift: what the slide turns into heat, W; a hot tyre smokes far more and curls upward
      const power = Math.hypot(tire.fx, tire.fy) * tire.slideSpeed;
      const hot = smoothstep(45, 120, tire.surface);
      const thick = smoothstep(2500, 17000, power) * (0.3 + 0.7 * hot) + 0.12 * smoothstep(130, 190, tire.surface);
      if (thick < 0.02) continue;
      this.trail(thick * 0.6, RUBBER_SMOKE);
      this.due[i] = Math.min(this.due[i] + (10 + 82 * thick + 1.65 * car.speed * Math.min(1, thick * 3)) * plenty * dt, 6);
      ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
      right.set(w.side, 0, 0).applyQuaternion(car.orientation);
      const spin = car.wheelSpeed(i) * tire.radius - car.velocity.dot(ahead);
      for (; this.due[i] >= 1; this.due[i]--) {
        // The tread throws it out behind a spinning wheel, and ahead of a locked one
        const thrown = -clamp(spin, -14, 14) * (0.12 + 0.2 * Math.random());
        pos.copy(w.contact).addScaledVector(ahead, Math.sign(-spin) * 0.18 + about(0.2)).addScaledVector(right, about(0.22) + 0.06);
        pos.addScaledVector(car.velocity, -Math.random() * dt);
        pos.y += 0.12 + Math.random() * 0.14;
        vel.copy(car.velocity).multiplyScalar(0.03 + 0.25 * calm).addScaledVector(ahead, thrown * (0.35 + 0.65 * calm));
        vel.addScaledVector(right, (0.3 + Math.random() * 1.1) * calm + about(0.46) * (1 - calm));
        vel.y += 0.38 + 0.22 * thick + Math.random() * 0.85;
        this.emit(
          pos,
          vel,
          RUBBER_SMOKE,
          0.20 + 0.13 * thick,
          0.86 + (1.05 + Math.random() * 0.95) * thick,
          1.7 + 3.6 * thick * (0.6 + 0.55 * Math.random()),
          0.22 + 0.52 * thick,
          0.62 + 1.12 * thick,
          0.8 * (1 - calm),
        );
      }
    }
  }

  /** One wheel raises this much: some of it will hang about */
  private trail(thick: number, tint: Tint) {
    if (thick <= this.plume) return;
    this.plume = thick;
    this.plumeTint.setRGB(tint[0], tint[1], tint[2]);
  }

  /** Every few metres of a plume a thin veil stays behind, long after the puffs that hide it at first are gone */
  private linger(car: Vehicle, dt: number) {
    const { haze, plume, plumeTint: c } = this;
    const step = haze.max >= 384 ? 1.7 : 3.4;
    this.since += Math.max(car.speed, 2.5) * dt;
    if (this.since < step) return;
    this.since = Math.min(this.since - step, step);
    this.plume = 0;
    const dry = 1 - smoothstep(0.05, 0.4, this.wet);
    if (plume * dry < 0.06) return;
    this.ahead.set(0, 0, 1).applyQuaternion(car.orientation);
    const rubber = c.b > c.r;
    // As long as there are enough of them for the whole trail
    const life = Math.min((haze.max * step * 0.95) / Math.max(car.speed, 6), rubber ? 3.5 + 3 * Math.random() : 11 + 13 * Math.random());
    const back = 1.6 + Math.random();
    haze.leave(car.position.x - this.ahead.x * back + about(1.5), car.position.z - this.ahead.z * back + about(1.5),
      0.85 + 0.4 * Math.random() + 0.4 * plume, life, (0.16 + 0.44 * plume) * dry, c.r, c.g, c.b, this.wind);
  }

  /** Puffs there are to have, next to the most any device has */
  get plenty() { return this.max / 420; }

  /**
   * Water torn so fine that it stays in the air for a while: `v` is how that goes where it is made.
   * @param cover area that its drops hide together, m² @param size of the drops, m @param wide the puff at first, m @param mud how brown, 0..1 @param rises see `wakeAt`, m/s @param rush how fast the car goes, m/s
   */
  fog(at: THREE.Vector3, v: THREE.Vector3, cover: number, size: number, wide: number, mud: number, rises: number, rush: number) {
    const sinks = terminal(size), tint = this.mistTint;
    for (let c = 0; c < 3; c++) tint[c] = MIST[c] + (MUDDY_MIST[c] - MIST[c]) * mud;
    // Until it has rained out, or is too thin to see. The coarser, the sooner
    const life = Math.min(0.55 + 0.75 / sinks, 3.4) * (0.75 + 0.5 * Math.random());
    const p = this.emit(at, v, tint, wide, wide + 0.75 + 0.6 * Math.random() + 0.075 * rises, life, 0, 0.02, 0.3);
    p.cover = cover;
    p.sinks = sinks;
    p.rises = rises;
    p.rush = rush;
    return p;
  }

  /** The veil that hangs over the road behind a fast car in the wet, every few metres */
  private hang(car: Vehicle, dt: number) {
    this.sinceVeil += car.speed * dt;
    const step = this.haze.max >= 384 ? 4.5 : 9;
    if (this.sinceVeil < step) return;
    // Seen from the side it is about as high as the car
    const thick = 1 - Math.exp((-0.3 * this.veil) / (this.sinceVeil * 1.6));
    this.sinceVeil = this.veil = 0;
    if (thick < 0.06 || car.speed < 14) return;
    this.ahead.copy(car.velocity).setY(0).normalize();
    const back = 3.5 + 2 * Math.random();
    this.haze.leave(car.position.x - this.ahead.x * back + about(1), car.position.z - this.ahead.z * back + about(1),
      1.15 + 0.5 * Math.random(), 2.2 + 2.4 * Math.random(), 0.42 * thick, MIST[0], MIST[1], MIST[2], this.wind);
  }

  /** Pads too hot for their resin smoke, and it comes out through the wheel */
  private pads(car: Vehicle, dt: number) {
    const smoke = car.brakes?.smoke;
    if (!smoke) return;
    for (let i = 0; i < 4; i++) {
      if (smoke[i] < 0.02 || car.damage.wheels[i].lost) { this.padsDue[i] = 0; continue; }
      const w = car.wheels[i];
      this.padsDue[i] += smoke[i] * 16 * Math.min(1, this.max / 250) * dt;
      for (; this.padsDue[i] >= 1; this.padsDue[i]--) {
        this.right.set(w.side, 0, 0).applyQuaternion(car.orientation);
        this.pos.copy(w.contact).addScaledVector(this.right, 0.14);
        this.pos.y += w.tire.radius * (1 + 0.5 * Math.random());
        this.vel.set(about(0.25), 0.5 + 0.5 * Math.random(), about(0.25)).addScaledVector(car.velocity, 0.35).addScaledVector(this.right, 0.4);
        this.emit(this.pos, this.vel, STEAM, 0.1, 0.5 + 0.5 * Math.random(), 0.9 + 0.8 * Math.random(), 0.08 + 0.16 * smoke[i], 0.9);
      }
    }
  }

  private radiator(car: Vehicle, dt: number) {
    const d = car.damage;
    const steaming = d.leak > 0.05 && d.coolant > 0 ? 0.3 + d.leak : 0;
    const burning = d.temperature > 118 || (d.engine <= 0 && d.temperature > 60) ? 0.7 : 0;
    // On the move it is drawn out behind the car: more puffs of less each, or they hang there one by one like balls
    const many = 1 + car.speed / 5, thin = 1 / (1 + car.speed / 11);
    this.steamDue += Math.max(steaming, burning) * 18 * many * Math.min(1, this.max / 250) * dt;
    for (; this.steamDue >= 1; this.steamDue--) {
      const back = car.bodywork.offsetNear(this.probe, 0.5, this.nose).z;
      this.pos.set(about(0.8), 0.34, 1.75 + back).applyQuaternion(car.orientation).add(car.position);
      this.pos.addScaledVector(car.velocity, -Math.random() * dt);
      this.vel.set(about(0.8), 1 + Math.random() * 0.6, about(0.8)).addScaledVector(car.velocity, 0.3);
      this.emit(this.pos, this.vel, burning ? BURNT : STEAM, 0.18, 1 + Math.random() * 0.6, (2 + Math.random()) * (0.55 + 0.45 * thin), (burning ? 0.42 : 0.26) * thin, 1.6);
    }
  }

  /** Where the air takes a puff of water, in `vel`: with the wind, with the wake behind the car, along its flanks, and down as fast as its drops sink */
  private drift(p: Puff, dx: number, dz: number, car: Vehicle, road: number, fast: number, size: number, dt: number) {
    const { ahead, right, vel, draught: d } = this;
    vel.set(this.wind.x, -p.sinks, this.wind.y);
    p.size = size;
    if (dx * dx + dz * dz > 2300 || fast < 1) return;
    const way = car.velocity.dot(ahead) < 0 ? -1 : 1;
    const x = dx * right.x + dz * right.z, y = p.p.y - road, z = (dx * ahead.x + dz * ahead.z) * way;
    let along = 0, across = 0, much = 0;
    if (z > -2) {
      // Beside and under it the air is dragged along next to the skin, and pushed out by what is under the car
      const beside = Math.max(0, Math.abs(x) - 0.8);
      much = Math.exp(-beside * 1.6) * (z < 2.6 && y < 1.5 ? 1 : 0);
      along = 0.42;
      across = Math.sign(x) * 0.07 * Math.min(fast, 30);
    } else {
      wakeAt(x, y, z, fast, p.rises, d);
      ({ along, much, across } = d);
      vel.y += d.up * much;
      // Eddies as large as the car, turning with its speed
      const turn = p.age * (2.2 + 0.05 * fast) + p.seed * 40, eddy = 0.075 * Math.min(fast, 45) * much * Math.exp((z + 2) / 14);
      across += Math.sin(turn) * eddy;
      vel.y += Math.cos(turn * 0.83 + 1.3) * eddy * 0.75;
      // and they tear it apart
      const more = 1 + 0.55 * eddy * dt / Math.max(size, 0.3);
      p.to *= more;
      p.from *= more;
      p.size = size * more;
    }
    vel.x += (car.velocity.x * along - vel.x * 0.5) * much + right.x * across;
    vel.z += (car.velocity.z * along - vel.z * 0.5) * much + right.z * across;
  }

  /** Fast air makes a long trail of it, that hides the road for whoever follows. @param cover see `fog` */
  leaves(cover: number) { this.veil += cover; }

  /**
   * The mist behind another car. Of that one it is only known where it is and how it goes, so its mist is left
   * where the air behind it has already carried it: see `wakeAt`.
   * @param camera nobody sees it from further away than its light comes through the rain
   */
  behind(other: Vehicle, dt: number, camera: THREE.Vector3) {
    const { flow, draught: d, pos, vel, right, ahead } = this;
    const fast = other.speed;
    if (this.wet < 0.12 || fast < 9 || other.position.distanceToSquared(camera) > 150 * 150) return;
    this.others++;
    const { tire } = other.spec.rear, lift = other.spec.aero.liftAreaFront + other.spec.aero.liftAreaRear;
    shareOut(0.0012 * this.wet * this.wet, tire.width, other.wheels[2].tire.grooves, fast, fast, flow);
    const size = dropOf(FILM, fast, fast, tire.radius, 0.4), cover = 4 * (covers(flow[FILM], size) + 0.5 * covers(flow[TREAD], size)) * Math.min(1, (0.0006 / size) ** 2);
    if (cover < 0.05) return;
    // All of them together leave room for that of this car
    const often = (this.plenty * 75 * (1 - Math.exp(-cover / 1.6))) / Math.max(1, this.before * 0.5);
    const rises = upwash(fast, lift);
    ahead.copy(other.velocity).divideScalar(fast);
    right.set(ahead.z, 0, -ahead.x);
    for (let n = Math.floor(often * dt + Math.random()); n > 0; n--) {
      const back = 2.3 + 3.5 * Math.random(), beside = about(2 * other.spec.rear.halfTrack + 0.5), high = 0.3 + (0.35 + 0.16 * rises) * Math.random();
      wakeAt(beside, high, -back, fast, rises, d);
      pos.copy(other.position).addScaledVector(ahead, -back - fast * dt * Math.random()).addScaledVector(right, beside);
      pos.y += high - other.spec.cgHeight;
      vel.copy(other.velocity).multiplyScalar(d.along * d.much).addScaledVector(right, d.across);
      vel.y += d.up;
      const p = this.fog(pos, vel, cover / often, size, 0.35 + 0.35 * Math.random() + 0.04 * rises, 0, 0, fast);
      p.theirs = true;
    }
  }

  /** No puff of water in the bodywork: it goes round it, with the skin of the car as it slides along */
  private aside(p: Puff, size: number) {
    const { shape, near } = this;
    if (!shape || shape.aboard(p.p, this.pos).lengthSq() > (shape.reach + size) ** 2) return;
    const room = Math.min(0.3 * size, 0.3), { normal: n, velocity: s } = near;
    // Out of one part of it may be into the next
    for (let k = 0; k < 3; k++) {
      const gap = shape.near(p.p, near);
      if (gap >= (k ? 0 : room)) { if (k) break; return; }
      p.p.addScaledVector(n, room - gap);
      // Between the floor of the car and the road it lies as flat as it has to
      p.p.y = Math.max(p.p.y, p.floor + 0.04);
    }
    const into = (p.v.x - s.x) * n.x + (p.v.y - s.y) * n.y + (p.v.z - s.z) * n.z;
    if (into < 0) p.v.addScaledVector(n, -into);
  }

  update(car: Vehicle, camera: THREE.Vector3, dt: number) {
    this.tyres(car, dt);
    this.radiator(car, dt);
    this.pads(car, dt);
    this.linger(car, dt);
    this.hang(car, dt);
    this.haze.update(dt, this.wind);
    const { live, ahead, right } = this;
    this.before = Math.max(1, this.others);
    this.others = 0;
    if (!live.length) {
      this.drench = 0;
      this.geo.instanceCount = 0;
      this.mesh.visible = this.haze.lively;
      return;
    }
    const { x: windX, y: windZ } = this.wind;
    ahead.set(0, 0, 1).applyQuaternion(car.orientation);
    right.set(1, 0, 0).applyQuaternion(car.orientation);
    const road = car.position.y - car.spec.cgHeight;
    const speed = car.velocity.dot(ahead);
    const fast = Math.abs(speed);
    // The same for each of them: how soon the air takes drops along, and dust where no car stirs it
    const drops = 1 - Math.exp(-9 * dt), calm = 1 - Math.exp(-2.6 * dt);
    let kept = 0, hits = 0;
    const liveLen = live.length;
    for (let i = 0; i < liveLen; i++) {
      const p = live[i];
      p.age += dt;
      if (p.age >= p.life) continue;
      let size = p.from + (p.to - p.from) * (1 - fades(p.age * (p.cover > 0 ? 1.4 + 0.07 * p.rush : 1.45)));
      // Where the air around this puff is going: a light breeze, buoyant thermal rise + gentle turbulent curl for hot tire smoke
      const thermalCurl = p.heat > 0.35 ? Math.min(1, p.heat * 0.65) * (1 - fades(p.age * 1.8)) * 0.34 : 0;
      // Close to the ground there is hardly any wind
      const blows = Math.min(0.3 + 0.55 * Math.sqrt(Math.max(p.p.y - p.floor, 0)), 1.25);
      let ax = windX * blows;
      let ay = p.heat > 0 ? p.heat * 0.78 * fades(p.age * 0.68) : -0.08 * Math.min(1, p.age * 0.5);
      let az = windZ * blows;
      if (thermalCurl > 0) {
        const phase = p.age * 2.8 + p.seed * 31.4;
        ax += Math.sin(phase) * thermalCurl;
        az += Math.cos(phase * 0.87) * thermalCurl;
      }
      let grip = 2.6;
      const dx = p.p.x - car.position.x;
      const dz = p.p.z - car.position.z;
      if (p.cover > 0) {
        this.drift(p, dx, dz, car, road, fast, size, dt);
        size = p.size;
        ax = this.vel.x;
        ay = this.vel.y;
        az = this.vel.z;
        // Drops this fine have the speed of the air at once
        grip = 9;
      } else if (dx * dx + dz * dz < 64) {
        // ...and what the car does to it
        const x = dx * right.x + dz * right.z;
        const z = (dx * ahead.x + dz * ahead.z) * (speed < 0 ? -1 : 1);
        const y = p.p.y - road;
        const out = x < 0 ? -1 : 1;
        const beside = Math.abs(x);
        let along = 0;
        let across = 0;
        if (p.age < p.own && z > -2.4) {
          // Fresh from under a moving tyre: it stands still and the car leaves it behind
        } else if (y < 1.5 && z < 2.7 && z > -2 && beside < 1 + size * 0.25) {
          // In the way of the body: swept up, over and round it
          along = 0.5;
          across = out * (0.8 + 0.4 * fast);
          ay += 0.16 * fast;
          grip = 4 + fast * 0.8;
        } else if (z <= -2 && z > -8 && beside < 1.9 && y < 2.4) {
          // Ground-hugging trailing vortex wake drags plumes along and rolls them outward/upward
          const w = (1 + (z + 2) / 6) * (1 - beside / 1.9);
          along = 0.36 * w;
          across = (Math.sin(p.age * 7 + p.seed * 40) * 0.26 - out * 0.11) * Math.min(fast, 7) * w;
          ay += (0.06 + 0.18 * Math.cos(p.age * 6 + p.seed * 40)) * Math.min(fast, 12) * w;
          grip = 2.6 + fast * 0.35 * w;
          p.age += dt * fast * 0.03 * w; // torn apart sooner
          size = p.from + (p.to - p.from) * (1 - Math.exp(-p.age * 1.45));
        } else if (z > -2.2 && z < 2.6 && beside < 2.6 && y < 1.8) {
          const w = (2.6 - beside) / 1.6;
          along = 0.12 * w;
          across = out * 0.13 * Math.min(fast, 7) * w;
          grip = 2.6 + fast * 0.15 * w;
        }
        ax += car.velocity.x * along + right.x * across;
        az += car.velocity.z * along + right.z * across;
      }
      const k = grip === 2.6 ? calm : grip === 9 ? drops : 1 - fades(grip * dt);
      p.v.x += (ax - p.v.x) * k;
      p.v.y += (ay - p.v.y) * k;
      p.v.z += (az - p.v.z) * k;
      p.p.addScaledVector(p.v, dt);
      // Until it next looks the ground up it follows its slope, or a hill would cut it off along a line
      p.floor += (p.slopeX * p.v.x + p.slopeZ * p.v.z) * dt;
      // The ground where it is now, not where it rose
      if ((p.look -= dt) < 0) {
        p.look = 0.35 + 0.3 * p.seed;
        p.floor = this.heightAt(p.p.x, p.p.z);
        if (size > 0.45) {
          p.slopeX = clamp((this.heightAt(p.p.x + 0.8, p.p.z) - p.floor) * 1.25, -0.8, 0.8);
          p.slopeZ = clamp((this.heightAt(p.p.x, p.p.z + 0.8) - p.floor) * 1.25, -0.8, 0.8);
        }
      }
      // Its middle never gets into the car
      if (this.shape && dx * dx + dz * dz < 12 && this.shape.free(p.p, Math.min(size * 0.3, 0.25)) > 0) p.v.multiplyScalar(0.92).addScaledVector(car.velocity, 0.08);
      // Ground-hugging contact cushion: dust & spray roll low along the road while expanding horizontally
      const minY = p.floor + size * (p.heat > 0.35 ? 0.30 : 0.24);
      if (p.p.y < minY) {
        p.p.y = minY;
        if (p.v.y < 0) p.v.y *= -0.15;
      }
      if (p.cover > 0) this.aside(p, size);
      if (p.theirs && dx * ahead.x + dz * ahead.z > 0 && dx * dx + dz * dz < (size + 1) ** 2) hits += p.cover / (3 * size * size + 1);
      p.size = size;
      p.far = p.p.distanceToSquared(camera);
      live[kept++] = p;
    }
    live.length = kept;
    // The faster it is driven into, the more of it lands on the glass
    this.drench = (1 - Math.exp(-3 * hits)) * Math.min(1, fast / 25);
    if (kept === 0) {
      this.geo.instanceCount = 0;
      this.mesh.visible = this.haze.lively;
      return;
    }
    live.sort(byFar);
    const { atArr: at, lookArr: look, tintArr: tint } = this, foot = this.foot.array as Float32Array;
    for (let i = 0; i < kept; i++) {
      const p = live[i];
      const t = p.age / p.life;
      const j = i * 4;
      at[j] = p.p.x;
      at[j + 1] = p.p.y;
      at[j + 2] = p.p.z;
      at[j + 3] = p.size;
      look[j] = p.spinBase + p.age * p.spinRate;
      look[j + 1] = 0.02 + 0.42 * t * t;
      look[j + 2] = p.cover > 0
        // The picture of a puff covers some 0.45 of its disc: all of it together hides as much as its drops do
        ? 0.72 * (1 - fades(p.cover / (1.1 * p.size * p.size))) * Math.min(1, p.age * 14) * (1 - t * t)
        : p.alpha * Math.min(1, p.age * 9) * (1 - t) * Math.sqrt(Math.sqrt(1 - t));
      look[j + 3] = p.quad;
      tint[j] = p.r;
      tint[j + 1] = p.g;
      tint[j + 2] = p.b;
      tint[j + 3] = p.floor;
      foot[i * 2] = p.slopeX;
      foot[i * 2 + 1] = p.slopeZ;
    }
    const floats = kept * 4;
    this.at.clearUpdateRanges();
    this.at.addUpdateRange(0, floats);
    this.at.needsUpdate = true;
    this.look.clearUpdateRanges();
    this.look.addUpdateRange(0, floats);
    this.look.needsUpdate = true;
    this.tint.clearUpdateRanges();
    this.tint.addUpdateRange(0, floats);
    this.tint.needsUpdate = true;
    this.foot.clearUpdateRanges();
    this.foot.addUpdateRange(0, kept * 2);
    this.foot.needsUpdate = true;
    this.geo.instanceCount = kept;
    this.mesh.visible = true;
  }
}
