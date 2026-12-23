import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { clamp } from '../physics/util';
import { drawn } from './texture';

/** Strips across the width of a wheel, as shares of it: a tyre lays one band, bare metal cuts a few lines */
const BAND = [[-0.42, 0.42]] as const;
const SCRATCHES = [[-0.52, -0.38], [-0.14, -0.07], [0.18, 0.25], [0.36, 0.52]] as const;
const RUBBER_R = 0.014;
const RUBBER_G = 0.015;
const RUBBER_B = 0.024;
const SCRATCH_R = 0.72;
const SCRATCH_G = 0.88;
const SCRATCH_B = 0.98;

interface SkidSlot {
  active: boolean;
  ax: number;
  ay: number;
  az: number;
  sx: number;
  sy: number;
  sz: number;
  alpha: number;
  metal: boolean;
}

/** Rubber laid on the road, and scratches from bare rims: a ring buffer of quads with sub-range GPU uploads. */
export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private readonly max = 6000;
  private readonly pos = new Float32Array(this.max * 12);
  private readonly col = new Float32Array(this.max * 16);
  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private next = 0;
  private used = 0;
  private readonly last: SkidSlot[] = Array.from({ length: 4 }, () => ({
    active: false, ax: 0, ay: 0, az: 0, sx: 0, sy: 0, sz: 0, alpha: 0, metal: false,
  }));
  private readonly sideScratch = new THREE.Vector3();

  constructor() {
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', this.colAttr);
    const index = new Uint32Array(this.max * 6);
    for (let i = 0; i < this.max; i++) {
      const b = i * 4;
      const o = i * 6;
      index[o] = b;
      index[o + 1] = b + 1;
      index[o + 2] = b + 2;
      index[o + 3] = b + 1;
      index[o + 4] = b + 3;
      index[o + 5] = b + 2;
    }
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -12,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
    this.mesh.visible = false;
  }

  clear() {
    this.next = 0;
    this.used = 0;
    this.mesh.visible = false;
    this.mesh.geometry.setDrawRange(0, 0);
    this.posAttr.clearUpdateRanges();
    this.colAttr.clearUpdateRanges();
    for (let i = 0; i < 4; i++) this.last[i].active = false;
  }

  update(car: Vehicle) {
    let dirtyCount = 0;
    const startNext = this.next;
    const wheels = car.wheels;
    const dmgWheels = car.damage.wheels;
    const pos = this.pos;
    const col = this.col;
    const sideVec = this.sideScratch;

    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      const dw = dmgWheels[i];
      const metal = dw.lost || (dw.punctured && dw.carcass === 0);
      let alpha = 0;
      if (w.surface === 'grass') alpha = 0;
      else if (metal) alpha = w.scrape > 0.5 ? 0.7 : 0;
      else if (w.onGround) alpha = clamp((w.tire.rho - 1.12) * 0.55, 0, 0.78) * clamp(w.tire.slideSpeed / 1.8, 0, 1) * clamp(w.load / 3500, 0.25, 1.35);
      const prev = this.last[i];
      if (alpha < 0.02) {
        prev.active = false;
        continue;
      }
      const cx = w.contact.x;
      const cy = w.contact.y;
      const cz = w.contact.z;
      let distSq = 0;
      if (prev.active && prev.metal === metal) {
        const dx = prev.ax - cx;
        const dy = prev.ay - cy;
        const dz = prev.az - cz;
        distSq = dx * dx + dy * dy + dz * dz;
        if (distSq < 0.0144) continue; // 0.12^2
      }
      sideVec.set(w.axle.tire.width, 0, 0).applyQuaternion(car.orientation);
      const nsx = sideVec.x;
      const nsy = sideVec.y;
      const nsz = sideVec.z;

      if (prev.active && prev.metal === metal && distSq < 25) {
        const lx = w.normal.x * 0.006;
        const ly = w.normal.y * 0.006;
        const lz = w.normal.z * 0.006;
        const strips = metal ? SCRATCHES : BAND;
        const cr = metal ? SCRATCH_R : RUBBER_R;
        const cg = metal ? SCRATCH_G : RUBBER_G;
        const cb = metal ? SCRATCH_B : RUBBER_B;
        const pax = prev.ax + lx;
        const pay = prev.ay + ly;
        const paz = prev.az + lz;
        const nax = cx + lx;
        const nay = cy + ly;
        const naz = cz + lz;
        for (let s = 0; s < strips.length; s++) {
          const e0 = -strips[s][0];
          const e1 = -strips[s][1];
          const n = this.next;
          const pOff = n * 12;
          pos[pOff] = pax + prev.sx * e0;
          pos[pOff + 1] = pay + prev.sy * e0;
          pos[pOff + 2] = paz + prev.sz * e0;
          pos[pOff + 3] = pax + prev.sx * e1;
          pos[pOff + 4] = pay + prev.sy * e1;
          pos[pOff + 5] = paz + prev.sz * e1;
          pos[pOff + 6] = nax + nsx * e0;
          pos[pOff + 7] = nay + nsy * e0;
          pos[pOff + 8] = naz + nsz * e0;
          pos[pOff + 9] = nax + nsx * e1;
          pos[pOff + 10] = nay + nsy * e1;
          pos[pOff + 11] = naz + nsz * e1;

          const cOff = n * 16;
          col[cOff] = cr; col[cOff + 1] = cg; col[cOff + 2] = cb; col[cOff + 3] = prev.alpha;
          col[cOff + 4] = cr; col[cOff + 5] = cg; col[cOff + 6] = cb; col[cOff + 7] = prev.alpha;
          col[cOff + 8] = cr; col[cOff + 9] = cg; col[cOff + 10] = cb; col[cOff + 11] = alpha;
          col[cOff + 12] = cr; col[cOff + 13] = cg; col[cOff + 14] = cb; col[cOff + 15] = alpha;

          this.next = n + 1 === this.max ? 0 : n + 1;
          if (this.used < this.max) this.used++;
          dirtyCount++;
        }
      }
      prev.active = true;
      prev.ax = cx;
      prev.ay = cy;
      prev.az = cz;
      prev.sx = nsx;
      prev.sy = nsy;
      prev.sz = nsz;
      prev.alpha = alpha;
      prev.metal = metal;
    }

    if (dirtyCount > 0) {
      this.mesh.visible = true;
      this.mesh.geometry.setDrawRange(0, this.used * 6);
      // Upload only the newly written quads (splitting across ring-buffer wrap if needed)
      if (this.posAttr.updateRanges.length > 32) {
        this.posAttr.clearUpdateRanges();
        this.colAttr.clearUpdateRanges();
      } else {
        const firstPart = Math.min(dirtyCount, this.max - startNext);
        this.posAttr.addUpdateRange(startNext * 12, firstPart * 12);
        this.colAttr.addUpdateRange(startNext * 16, firstPart * 16);
        const rem = dirtyCount - firstPart;
        if (rem > 0) {
          this.posAttr.addUpdateRange(0, rem * 12);
          this.colAttr.addUpdateRange(0, rem * 16);
        }
      }
      this.posAttr.needsUpdate = true;
      this.colAttr.needsUpdate = true;
    }
  }
}

/** Tyre force arrows, 1 m = 4 kN. */
export class ForceArrows {
  readonly group = new THREE.Group();
  private readonly arrows: THREE.ArrowHelper[][] = [];
  private readonly vert = new THREE.Vector3();
  private readonly inPlane = new THREE.Vector3();

  constructor() {
    this.group.visible = false;
    for (let i = 0; i < 4; i++) {
      const pair = [0x00f0ff, 0xfcee0a].map((c) => {
        const a = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 1, c, 0.15, 0.09);
        for (const part of [a.line, a.cone]) {
          const mat = part.material as THREE.Material;
          mat.depthTest = false;
          part.renderOrder = 10;
        }
        this.group.add(a);
        return a;
      });
      this.arrows.push(pair);
    }
  }

  update(car: Vehicle) {
    if (!this.group.visible) return;
    const wheels = car.wheels;
    const vert = this.vert;
    const inPlane = this.inPlane;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      vert.copy(w.normal).multiplyScalar(w.load);
      inPlane.copy(w.force).sub(vert);
      for (let k = 0; k < 2; k++) {
        const f = k === 0 ? vert : inPlane;
        const a = this.arrows[i][k];
        const len = f.length() / 4000;
        a.visible = len > 0.03;
        if (!a.visible) continue;
        a.position.copy(w.contact);
        a.setDirection(f.normalize());
        a.setLength(len, Math.min(0.15, len * 0.4), 0.09);
      }
    }
  }
}

/** Small loose bits that fly, bounce and come to rest: one draw call, and none while there are none. */
class Bits {
  readonly mesh: THREE.InstancedMesh;
  private next = 0;
  private liveCount = 0;
  private activeCount = 0;
  private readonly bits;
  private readonly mat = new THREE.Matrix4();
  private readonly quat = new THREE.Quaternion();
  private readonly scl = new THREE.Vector3();

  constructor(private readonly heightAt: (x: number, z: number) => number, geometry: THREE.BufferGeometry, material: THREE.Material, private readonly max: number) {
    this.bits = Array.from({ length: max }, () => ({
      p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), size: 0, live: false, spark: false,
    }));
    this.mesh = new THREE.InstancedMesh(geometry, material, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
    this.mesh.castShadow = true;
    this.clear();
  }

  clear() {
    for (let i = 0; i < this.bits.length; i++) {
      const b = this.bits[i];
      b.size = 0;
      b.live = false;
    }
    this.next = 0;
    this.liveCount = 0;
    this.activeCount = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.instanceMatrix.clearUpdateRanges();
  }

  protected launch(at: THREE.Vector3, velocity: THREE.Vector3, spin: number, size: number, color?: THREE.Color, spark = false) {
    const idx = this.next;
    const b = this.bits[idx];
    if (!b.live) this.liveCount++;
    b.p.copy(at);
    b.v.copy(velocity);
    b.w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(spin);
    b.size = size;
    b.spark = spark;
    b.live = true;
    if (color) {
      this.mesh.setColorAt(idx, color);
      const ic = this.mesh.instanceColor!;
      if (ic.updateRanges.length > 32) ic.clearUpdateRanges();
      else ic.addUpdateRange(idx * 3, 3);
      ic.needsUpdate = true;
    }
    if (idx + 1 > this.activeCount) {
      this.activeCount = idx + 1;
      this.mesh.count = this.activeCount;
    }
    this.writeSlot(idx, b);
    const im = this.mesh.instanceMatrix;
    if (im.updateRanges.length > 32) im.clearUpdateRanges();
    else im.addUpdateRange(idx * 16, 16);
    im.needsUpdate = true;
    this.mesh.visible = true;
    this.next = idx + 1 === this.max ? 0 : idx + 1;
  }

  update(dt: number) {
    if (this.liveCount === 0) return;
    let minDirty = this.activeCount;
    let maxDirty = -1;
    for (let i = 0; i < this.activeCount; i++) {
      const b = this.bits[i];
      if (!b.live) continue;
      b.v.y -= 9.81 * dt;
      b.p.addScaledVector(b.v, dt);
      b.r.set(b.r.x + b.w.x * dt, b.r.y + b.w.y * dt, b.r.z + b.w.z * dt);
      const floor = this.heightAt(b.p.x, b.p.z) + b.size * 0.4;
      if (b.p.y < floor) {
        b.p.y = floor;
        b.v.set(b.v.x * 0.6, -b.v.y * 0.3, b.v.z * 0.6);
        b.w.multiplyScalar(0.5);
        if (b.v.lengthSq() < 0.0625) {
          b.live = false;
          this.liveCount--;
        }
        if (b.spark) b.size = b.live ? b.size * 0.6 : 0;
      }
      this.writeSlot(i, b);
      if (i < minDirty) minDirty = i;
      if (i > maxDirty) maxDirty = i;
    }
    if (maxDirty >= minDirty) {
      const im = this.mesh.instanceMatrix;
      if (im.updateRanges.length > 32) im.clearUpdateRanges();
      else im.addUpdateRange(minDirty * 16, (maxDirty - minDirty + 1) * 16);
      im.needsUpdate = true;
    }
  }

  private writeSlot(i: number, b: { p: THREE.Vector3; r: THREE.Euler; size: number }) {
    this.mesh.setMatrixAt(i, this.mat.compose(b.p, this.quat.setFromEuler(b.r), this.scl.setScalar(b.size)));
  }
}

const about = (spread: number) => (Math.random() - 0.5) * spread;
const DEBRIS_COLORS = [0x141d32, 0x101218, 0x4b778e, 0x8f9aa8].map((c) => new THREE.Color(c));
/** Electric hot-amber, molten gold, white-hot arc, electric cyan & neon magenta sparks (toneMapped: false) */
const SPARK_COLORS = [
  new THREE.Color(1.0, 0.72, 0.16),
  new THREE.Color(1.0, 0.46, 0.08),
  new THREE.Color(1.0, 0.96, 0.84),
  new THREE.Color(0.06, 0.96, 1.0),
  new THREE.Color(1.0, 0.16, 0.54),
];
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/** Self-illuminated velocity-stretched cyberpunk sparks: 1 additive InstancedMesh, 0 draw calls when idle. */
class CyberSparks {
  readonly mesh: THREE.InstancedMesh;
  private next = 0;
  private liveCount = 0;
  private activeCount = 0;
  private colorCursor = 0;
  private readonly slots;
  private readonly mat = new THREE.Matrix4();
  private readonly quat = new THREE.Quaternion();
  private readonly scl = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();

  constructor(private readonly heightAt: (x: number, z: number) => number, private readonly max = 144) {
    this.slots = Array.from({ length: max }, () => ({
      p: new THREE.Vector3(),
      v: new THREE.Vector3(),
      age: 0,
      ttl: 0,
      baseSize: 0,
      size: 0,
      live: false,
    }));
    const geo = new THREE.OctahedronGeometry(1, 0).scale(0.32, 0.32, 2.6);
    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, material, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
    this.mesh.castShadow = false;
    // Allocate instanceColor upfront so USE_INSTANCING_COLOR compiles behind #loading (zero mid-crash stutter)
    this.mesh.setColorAt(0, SPARK_COLORS[0]);
    this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    this.clear();
  }

  clear() {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      s.size = 0;
      s.live = false;
    }
    this.next = 0;
    this.liveCount = 0;
    this.activeCount = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.instanceMatrix.clearUpdateRanges();
  }

  emit(at: THREE.Vector3, velocity: THREE.Vector3, size: number, ttl: number, colorIndex?: number) {
    const idx = this.next;
    const s = this.slots[idx];
    if (!s.live) this.liveCount++;
    s.p.copy(at);
    s.v.copy(velocity);
    s.age = 0;
    s.ttl = ttl;
    s.baseSize = size;
    s.size = size;
    s.live = true;

    const cIdx = colorIndex ?? (this.colorCursor++ % SPARK_COLORS.length);
    this.mesh.setColorAt(idx, SPARK_COLORS[cIdx]);
    const ic = this.mesh.instanceColor!;
    if (ic.updateRanges.length > 32) ic.clearUpdateRanges();
    else ic.addUpdateRange(idx * 3, 3);
    ic.needsUpdate = true;

    if (idx + 1 > this.activeCount) {
      this.activeCount = idx + 1;
      this.mesh.count = this.activeCount;
    }
    this.writeSlot(idx, s);
    const im = this.mesh.instanceMatrix;
    if (im.updateRanges.length > 32) im.clearUpdateRanges();
    else im.addUpdateRange(idx * 16, 16);
    im.needsUpdate = true;
    this.mesh.visible = true;
    this.next = idx + 1 === this.max ? 0 : idx + 1;
  }

  update(dt: number) {
    if (this.liveCount === 0) return;
    let minDirty = this.activeCount;
    let maxDirty = -1;
    for (let i = 0; i < this.activeCount; i++) {
      const s = this.slots[i];
      if (!s.live) continue;
      s.age += dt;
      if (s.age >= s.ttl) {
        s.live = false;
        s.size = 0;
        this.liveCount--;
        this.writeSlot(i, s);
        if (i < minDirty) minDirty = i;
        if (i > maxDirty) maxDirty = i;
        continue;
      }
      s.v.y -= 11.5 * dt;
      // Subtle air drag keeps sparks curling behind the car realistically
      const drag = Math.max(0, 1 - 1.15 * dt);
      s.v.x *= drag;
      s.v.z *= drag;
      s.p.addScaledVector(s.v, dt);
      const floor = this.heightAt(s.p.x, s.p.z) + 0.015;
      if (s.p.y < floor) {
        s.p.y = floor;
        s.v.set(s.v.x * 0.68, Math.abs(s.v.y) * 0.42 + 0.35, s.v.z * 0.68);
        s.baseSize *= 0.72;
      }
      const life = 1 - s.age / s.ttl;
      s.size = s.baseSize * Math.sqrt(life);
      if (s.size < 0.0015) {
        s.live = false;
        s.size = 0;
        this.liveCount--;
      }
      this.writeSlot(i, s);
      if (i < minDirty) minDirty = i;
      if (i > maxDirty) maxDirty = i;
    }
    if (this.liveCount === 0) {
      this.mesh.visible = false;
      this.activeCount = 0;
      this.mesh.count = 0;
      this.next = 0;
      this.mesh.instanceMatrix.clearUpdateRanges();
      return;
    }
    if (maxDirty >= minDirty) {
      const im = this.mesh.instanceMatrix;
      if (im.updateRanges.length > 32) im.clearUpdateRanges();
      else im.addUpdateRange(minDirty * 16, (maxDirty - minDirty + 1) * 16);
      im.needsUpdate = true;
    }
  }

  private writeSlot(i: number, s: { p: THREE.Vector3; v: THREE.Vector3; size: number }) {
    if (s.size <= 0) {
      this.mesh.setMatrixAt(i, this.mat.makeScale(0, 0, 0));
      return;
    }
    const speedSq = s.v.lengthSq();
    if (speedSq > 0.04) {
      const speed = Math.sqrt(speedSq);
      this.dir.copy(s.v).multiplyScalar(1 / speed);
      this.quat.setFromUnitVectors(Z_AXIS, this.dir);
      const streak = clamp(speed * 0.14, 0.9, 2.7);
      this.scl.set(s.size, s.size, s.size * streak);
    } else {
      this.quat.identity();
      this.scl.setScalar(s.size);
    }
    this.mesh.setMatrixAt(i, this.mat.compose(s.p, this.quat, this.scl));
  }
}

/** Shards thrown off by hard impacts, plus blazing cyberpunk electric sparks. */
export class Debris extends Bits {
  /** Additive emissive spark streaks mesh (0 draw calls when idle) */
  readonly sparksMesh: THREE.InstancedMesh;
  private readonly sparkEmitter: CyberSparks;
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();

  constructor(heightAt: (x: number, z: number) => number) {
    super(heightAt, new THREE.TetrahedronGeometry(1).scale(1, 0.4, 1), new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.35 }), 160);
    // Tiny shards and sparks are sub-pixel in the shadow map
    this.mesh.castShadow = false;
    // Allocate instanceColor upfront so USE_INSTANCING_COLOR compiles behind the loading screen (no mid-crash stall)
    this.mesh.setColorAt(0, DEBRIS_COLORS[0]);
    this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    this.sparkEmitter = new CyberSparks(heightAt, 144);
    this.sparksMesh = this.sparkEmitter.mesh;
  }

  override clear() {
    super.clear();
    this.sparkEmitter?.clear();
  }

  override update(dt: number) {
    super.update(dt);
    this.sparkEmitter.update(dt);
  }

  burst(at: THREE.Vector3, carVelocity: THREE.Vector3, strength: number) {
    const spread = 3 + 9 * strength;
    const count = Math.round(6 + 40 * strength);
    const pos = this.tmpPos;
    const vel = this.tmpVel;
    for (let i = 0; i < count; i++) {
      pos.set(at.x + about(0.7), at.y + Math.random() * 0.28, at.z + about(0.7));
      vel.set(
        carVelocity.x * 0.35 + about(spread),
        carVelocity.y * 0.35 + 1 + Math.random() * 4 * strength,
        carVelocity.z * 0.35 + about(spread),
      );
      this.launch(pos, vel, spread * 3, 0.015 + Math.random() * 0.045, DEBRIS_COLORS[i & 3]);
    }
    this.burstSparks(at, carVelocity, strength);
  }

  /** Blazing hot-amber & cyan-magenta electric sparks on wall scrapes and impacts. */
  burstSparks(at: THREE.Vector3, carVelocity: THREE.Vector3, strength: number) {
    const spread = 3.5 + 11 * strength;
    const count = Math.round(8 + 26 * strength);
    const pos = this.tmpPos;
    const vel = this.tmpVel;
    for (let i = 0; i < count; i++) {
      pos.set(at.x + about(0.45), at.y + 0.05 + Math.random() * 0.35, at.z + about(0.45));
      vel.set(
        carVelocity.x * 0.45 + about(spread),
        carVelocity.y * 0.3 + 1.4 + Math.random() * (3.2 + 4.5 * strength),
        carVelocity.z * 0.45 + about(spread),
      );
      // Mix hot amber/gold (~60%) with electric cyan & neon magenta (~40%) for authentic Night City arc sparks
      const pick = Math.random();
      const cIdx = pick < 0.36 ? 0 : pick < 0.56 ? 1 : pick < 0.68 ? 2 : pick < 0.86 ? 3 : 4;
      this.sparkEmitter.emit(pos, vel, 0.018 + Math.random() * 0.022, 0.32 + Math.random() * 0.48, cIdx);
    }
  }

  /** Bare hubs and rims dragging over the road */
  sparks(car: Vehicle, dt: number) {
    const wheels = car.wheels;
    const prob = dt * 80;
    const vel = this.tmpVel;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      if (w.scrape < 3 || Math.random() > prob) continue;
      vel.set(
        car.velocity.x * 0.55 + about(2.6),
        car.velocity.y * 0.5 + 1.0 + Math.random() * 2.4,
        car.velocity.z * 0.55 + about(2.6),
      );
      const cIdx = Math.random() < 0.72 ? (Math.random() < 0.65 ? 0 : 1) : 3;
      this.sparkEmitter.emit(w.contact, vel, 0.016 + Math.random() * 0.014, 0.28 + Math.random() * 0.38, cIdx);
    }
  }
}

/** Strips of tread coming off burst tyres: curved, ragged and black. */
export class Shreds extends Bits {
  /** What was left of each tyre when it last lost a strip */
  private readonly left = [1, 1, 1, 1];
  private readonly burst = [false, false, false, false];
  private readonly fresh: number[] = [];
  private readonly tmpHub = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpOut = new THREE.Vector3();

  constructor(heightAt: (x: number, z: number) => number) {
    // A strip about a metre long at size 1, still bent the way it sat on the tyre, with torn edges
    const strip = new THREE.PlaneGeometry(1, 0.3, 10, 2);
    const p = strip.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const side = Math.sign(p.getY(i));
      const torn = 0.7 + 0.45 * Math.sin(i * 12.9) ** 2;
      p.setXYZ(i, x, 0.22 * Math.cos(x * 2.4) - 0.1 + 0.03 * Math.sin(i * 5), side * 0.15 * torn * (1 - 0.5 * Math.abs(x)));
    }
    strip.computeVertexNormals();
    super(heightAt, strip, new THREE.MeshStandardMaterial({ color: 0x111216, roughness: 0.92, side: THREE.DoubleSide }), 72);
  }

  override clear() {
    super.clear();
    this.left?.fill(1);
    this.burst?.fill(false);
  }

  private emitStrip(car: Vehicle, side: number, size: number, violence: number) {
    // Off the top or the back of the wheel, carried on by its speed
    const hub = this.tmpHub;
    const pos = this.tmpPos.set(hub.x + about(0.2), hub.y + about(0.4), hub.z + about(0.4));
    const scale = 0.55 + about(0.5);
    const vel = this.tmpVel.copy(car.velocity).multiplyScalar(scale);
    const out = this.tmpOut.set(side * (0.5 + Math.random()), 0.6 + Math.random() * 1.6, about(2)).multiplyScalar(violence).applyQuaternion(car.orientation);
    vel.add(out);
    this.launch(pos, vel, 22, size);
  }

  /** @returns the wheels whose tyre burst since the last call (reused array; do not retain across frames) */
  shed(car: Vehicle) {
    const fresh = this.fresh;
    fresh.length = 0;
    const wheels = car.wheels;
    const dmgWheels = car.damage.wheels;
    for (let i = 0; i < wheels.length; i++) {
      const dw = dmgWheels[i];
      if (!dw.punctured) {
        this.left[i] = 1;
        this.burst[i] = false;
        continue;
      }
      const w = wheels[i];
      const needBurst = !this.burst[i];
      const needStrip = !dw.lost && this.left[i] - dw.carcass > 0.08;
      if (!needBurst && !needStrip) continue;
      car.hubPosition(w, this.tmpHub).applyQuaternion(car.orientation).add(car.position);
      if (needBurst) {
        this.burst[i] = true;
        fresh.push(i);
        for (let k = 0; k < 7; k++) this.emitStrip(car, w.side, 0.12 + Math.random() * 0.2, 2.2);
      }
      if (needStrip) {
        this.left[i] = dw.carcass;
        this.emitStrip(car, w.side, 0.25 + Math.random() * 0.3, 1.5);
      }
    }
    return fresh;
  }
}

interface PuffSlot {
  sprite: THREE.Sprite;
  age: number;
  maxAge: number;
  maxOpacity: number;
  baseScale: number;
  growScale: number;
  v: THREE.Vector3;
}

/**
 * Radiator steam, overheated engine smoke, burst-tyre dust, and subtle night-lit
 * violet-cyan illuminated drift tyre smoke — 0 draw calls when idle, zero per-frame allocations.
 */
export class Steam {
  readonly group = new THREE.Group();
  private readonly puffs: PuffSlot[] = [];
  private due = 0;
  private driftDue = 0;
  private driftToggle = 0;
  private next = 0;
  private activeCount = 0;
  private readonly noseProbe = new THREE.Vector3(0, 0.3, 1.9);
  private readonly noseOff = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();

  constructor() {
    // Soft multi-lobe wispy smoke texture (64x64, created once)
    const map = drawn(64, 64, (ctx) => {
      const drawLobe = (cx: number, cy: number, r: number, a: number) => {
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        g.addColorStop(0, `rgba(255,255,255,${a})`);
        g.addColorStop(0.55, `rgba(255,255,255,${a * 0.42})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 64, 64);
      };
      drawLobe(32, 32, 28, 0.62);
      drawLobe(24, 28, 19, 0.32);
      drawLobe(40, 35, 18, 0.28);
      drawLobe(30, 40, 17, 0.24);
    }, 1);
    for (let i = 0; i < 56; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false }));
      sprite.visible = false;
      this.group.add(sprite);
      this.puffs.push({
        sprite,
        age: 9,
        maxAge: 2,
        maxOpacity: 0.36,
        baseScale: 0.3,
        growScale: 1.4,
        v: new THREE.Vector3(),
      });
    }
    this.group.visible = false;
  }

  clear() {
    for (let i = 0; i < this.puffs.length; i++) {
      this.puffs[i].age = 9;
      this.puffs[i].sprite.visible = false;
    }
    this.activeCount = 0;
    this.due = 0;
    this.driftDue = 0;
    this.group.visible = false;
  }

  /** The air and dust that leave a bursting tyre */
  puff(at: THREE.Vector3, carVelocity: THREE.Vector3) {
    const vel = this.tmpVel;
    for (let i = 0; i < 6; i++) {
      vel.set(
        carVelocity.x * 0.3 + about(4),
        carVelocity.y * 0.3 + Math.random() * 1.2,
        carVelocity.z * 0.3 + about(4),
      );
      this.emitRgb(at, vel, 0.44, 0.42, 0.56, 1.5, 0.36, 0.32, 1.35);
    }
  }

  private emitRgb(
    at: THREE.Vector3,
    v: THREE.Vector3,
    r: number,
    g: number,
    b: number,
    maxAge: number,
    maxOpacity: number,
    baseScale: number,
    growScale: number,
  ) {
    const p = this.puffs[this.next];
    this.next = this.next + 1 === this.puffs.length ? 0 : this.next + 1;
    if (p.age >= p.maxAge) this.activeCount++;
    p.sprite.position.copy(at);
    p.sprite.visible = true;
    p.v.copy(v);
    p.age = 0;
    p.maxAge = maxAge;
    p.maxOpacity = maxOpacity;
    p.baseScale = baseScale;
    p.growScale = growScale;
    p.sprite.material.color.setRGB(r, g, b);
    p.sprite.scale.setScalar(baseScale);
    p.sprite.material.opacity = 0;
    this.group.visible = true;
  }

  update(car: Vehicle, dt: number) {
    const d = car.damage;
    const steaming = d.leak > 0.05 && d.coolant > 0 ? 0.3 + d.leak : 0;
    const smoking = d.temperature > 118 || (d.engine <= 0 && d.temperature > 60) ? 0.7 : 0;
    const rate = Math.max(steaming, smoking) * 16;

    // Check tyre slide intensity across grounded paved wheels for night-lit drift smoke
    const wheels = car.wheels;
    const dmgWheels = car.damage.wheels;
    let driftSum = 0;
    let bestWheel = -1;
    let bestSlip = 0;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      if (!w.onGround || w.surface === 'grass' || dmgWheels[i].lost) continue;
      if (w.tire.rho <= 1.3 || w.tire.slideSpeed <= 2.6 || w.load <= 900) continue;
      const slip = clamp((w.tire.rho - 1.3) * 0.65, 0, 1) * clamp((w.tire.slideSpeed - 2.4) / 7, 0, 1);
      driftSum += slip;
      // Rotate tie-break so both rear tyres emit evenly during twin-wheel powerslides
      const score = slip + ((i + this.driftToggle) & 3) * 0.05;
      if (score > bestSlip) {
        bestSlip = score;
        bestWheel = i;
      }
    }
    const driftRate = Math.min(driftSum * 8.5, 13);

    if (rate === 0 && driftRate === 0 && this.activeCount === 0) return;

    this.due = Math.min(this.due + rate * dt, 3);
    while (this.due >= 1) {
      this.due--;
      const nose = car.bodywork.offsetNear(this.noseProbe, 0.5, this.noseOff).z;
      this.tmpPos.set(about(0.8), 0.34, 1.75 + nose).applyQuaternion(car.orientation).add(car.position);
      this.tmpVel.set(
        car.velocity.x * 0.25 + about(1),
        car.velocity.y * 0.25 + 1.1 + Math.random() * 0.5,
        car.velocity.z * 0.25 + about(1),
      );
      if (smoking) this.emitRgb(this.tmpPos, this.tmpVel, 0.2, 0.17, 0.27, 2.0, 0.38, 0.3, 1.5);
      else this.emitRgb(this.tmpPos, this.tmpVel, 0.66, 0.88, 0.98, 2.0, 0.36, 0.3, 1.45);
    }

    if (bestWheel >= 0 && driftRate > 0) {
      this.driftDue = Math.min(this.driftDue + driftRate * dt, 2.5);
      while (this.driftDue >= 1) {
        this.driftDue--;
        const w = wheels[bestWheel];
        this.driftToggle = (this.driftToggle + 1) & 7;
        this.tmpPos.set(
          w.contact.x + w.normal.x * 0.09 + about(0.16),
          w.contact.y + w.normal.y * 0.09 + 0.04,
          w.contact.z + w.normal.z * 0.09 + about(0.16),
        );
        this.tmpVel.set(
          car.velocity.x * 0.16 + about(0.9),
          0.42 + Math.random() * 0.52,
          car.velocity.z * 0.16 + about(0.9),
        );
        // Alternate soft cyan-lit and violet-magenta-lit night drift haze (restrained opacity = zero overdraw lag)
        const cyanSide = (this.driftToggle & 1) === 0;
        const glow = 0.88 + Math.random() * 0.24;
        if (cyanSide) {
          this.emitRgb(this.tmpPos, this.tmpVel, 0.34 * glow, 0.66 * glow, 0.86 * glow, 1.35, 0.23, 0.28, 1.05);
        } else {
          this.emitRgb(this.tmpPos, this.tmpVel, 0.60 * glow, 0.36 * glow, 0.78 * glow, 1.35, 0.22, 0.28, 1.05);
        }
      }
    } else {
      this.driftDue = 0;
    }

    let alive = 0;
    for (let i = 0; i < this.puffs.length; i++) {
      const p = this.puffs[i];
      if (p.age >= p.maxAge) continue;
      p.age += dt;
      const t = p.age / p.maxAge;
      if (t >= 1) {
        p.sprite.visible = false;
        continue;
      }
      alive++;
      p.sprite.visible = true;
      p.sprite.position.addScaledVector(p.v, dt);
      p.sprite.scale.setScalar(p.baseScale + t * p.growScale);
      p.sprite.material.opacity = p.maxOpacity * (1 - t) * Math.min(1, p.age * 7);
    }
    this.activeCount = alive;
    if (alive === 0) this.group.visible = false;
  }
}
