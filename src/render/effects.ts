import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { clamp, smoothstep } from '../physics/util';
import { drawn } from './texture';

/** Strips across the width of a wheel, as shares of it: a tyre lays one band, bare metal cuts a few lines */
const BAND = [[-0.42, 0.42]] as const;
const DIRT_BAND = [[-0.55, 0.55]] as const;
const SCRATCHES = [[-0.52, -0.38], [-0.14, -0.07], [0.18, 0.25], [0.36, 0.52]] as const;
const RUBBER_R = 0.014;
const RUBBER_G = 0.015;
const RUBBER_B = 0.024;
/** Deep compacted ochre-brown gravel rut (linear RGB calibrated for crisp contrast over golden gravel) */
const DIRT_RUT_R = 0.036;
const DIRT_RUT_G = 0.017;
const DIRT_RUT_B = 0.006;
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
  /** 0 = asphalt rubber, 1 = bare-metal scratch, 2 = compacted gravel rut */
  kind: 0 | 1 | 2;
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
    active: false, ax: 0, ay: 0, az: 0, sx: 0, sy: 0, sz: 0, alpha: 0, kind: 0,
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

    const gravelSpray = clamp(car.gravelSpray, 0, 1);
    const driftIntensity = clamp(car.driftIntensity, 0, 1);

    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      const dw = dmgWheels[i];
      const metal = dw.lost || (dw.punctured && dw.carcass === 0);
      const onDirt = !metal && w.groundKind === 'dirt';
      const kind: 0 | 1 | 2 = metal ? 1 : onDirt ? 2 : 0;
      let alpha = 0;
      if (w.groundKind === 'grass') alpha = 0;
      else if (metal) alpha = w.scrape > 0.5 ? 0.7 : 0;
      else if (w.onGround && onDirt) {
        // Carve dark compacted ochre-brown gravel ruts even at moderate gravel slip angles or brisk pace
        const slipRut = clamp((w.tire.rho - 0.30) * 0.74, 0, 0.88) * clamp(w.tire.slideSpeed / 1.0, 0, 1);
        const driftRut = driftIntensity * 0.68 * clamp(car.speed / 5.5, 0, 1);
        const sprayRut = gravelSpray * 0.62;
        const rollRut = car.speed > 5 ? clamp((car.speed - 5) / 13, 0, 1) * 0.28 : 0;
        const base = Math.max(slipRut, driftRut, sprayRut, rollRut);
        alpha = clamp(base * clamp(w.load / 3100, 0.42, 1.3), 0, 0.88);
      } else if (w.onGround) {
        alpha = clamp((w.tire.rho - 1.12) * 0.55, 0, 0.78) * clamp(w.tire.slideSpeed / 1.8, 0, 1) * clamp(w.load / 3500, 0.25, 1.35);
      }
      const prev = this.last[i];
      if (alpha < 0.02) {
        prev.active = false;
        continue;
      }
      const cx = w.contact.x;
      const cy = w.contact.y;
      const cz = w.contact.z;
      let distSq = 0;
      if (prev.active && prev.kind === kind) {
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

      if (prev.active && prev.kind === kind && distSq < 25) {
        // Lift gravel ruts slightly higher along normal to clear washboard gravel micro-dips cleanly
        const lift = onDirt ? 0.022 : 0.006;
        const lx = w.normal.x * lift;
        const ly = w.normal.y * lift;
        const lz = w.normal.z * lift;
        const strips = kind === 1 ? SCRATCHES : kind === 2 ? DIRT_BAND : BAND;
        const cr = kind === 1 ? SCRATCH_R : kind === 2 ? DIRT_RUT_R : RUBBER_R;
        const cg = kind === 1 ? SCRATCH_G : kind === 2 ? DIRT_RUT_G : RUBBER_G;
        const cb = kind === 1 ? SCRATCH_B : kind === 2 ? DIRT_RUT_B : RUBBER_B;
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
      prev.kind = kind;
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
  private hasPermanent = false;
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
    this.hasPermanent = false;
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
    if (!spark) this.hasPermanent = true;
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
        if (b.spark) {
          b.size *= 0.6;
          if (!b.live || b.size < 0.004) {
            b.size = 0;
            if (b.live) {
              b.live = false;
              this.liveCount--;
            }
          }
        }
      }
      this.writeSlot(i, b);
      if (i < minDirty) minDirty = i;
      if (i > maxDirty) maxDirty = i;
    }
    if (this.liveCount === 0 && !this.hasPermanent) {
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

  private writeSlot(i: number, b: { p: THREE.Vector3; r: THREE.Euler; size: number }) {
    this.mesh.setMatrixAt(i, this.mat.compose(b.p, this.quat.setFromEuler(b.r), this.scl.setScalar(b.size)));
  }
}

const about = (spread: number) => (Math.random() - 0.5) * spread;
const DEBRIS_COLORS = [0x141d32, 0x101218, 0x4b778e, 0x8f9aa8].map((c) => new THREE.Color(c));
/** Bright Minho ochre-quartz gravel pebbles & earth clods for rally roostertails (zero allocs). */
const GRAVEL_COLORS = [0xcda872, 0xb58952, 0xd9b884, 0x8f693c].map((c) => new THREE.Color(c));
/** Electric hot-amber, molten orange, white-hot arc, electric cyan, neon magenta & Cybercab gold sparks (linear RGB, toneMapped: false) */
const SPARK_COLORS = [
  new THREE.Color(1.0, 0.44, 0.04),
  new THREE.Color(1.0, 0.18, 0.015),
  new THREE.Color(1.0, 0.94, 0.82),
  new THREE.Color(0.02, 0.92, 1.0),
  new THREE.Color(1.0, 0.03, 0.32),
  new THREE.Color(1.0, 0.80, 0.22),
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
      opacity: 0.98,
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
  private landingCooldown = 0;
  private lastSideflipCount = 0;
  private gravelDue = 0;
  private gravelCursor = 0;
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpOff = new THREE.Vector3();
  private readonly tmpBack = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();

  constructor(heightAt: (x: number, z: number) => number) {
    super(heightAt, new THREE.TetrahedronGeometry(1).scale(1, 0.4, 1), new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.35 }), 160);
    // Tiny shards and sparks are sub-pixel in the shadow map
    this.mesh.castShadow = false;
    // Allocate instanceColor upfront so USE_INSTANCING_COLOR compiles behind the loading screen (no mid-crash stall)
    this.mesh.setColorAt(0, DEBRIS_COLORS[0]);
    this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    this.sparkEmitter = new CyberSparks(heightAt, 192);
    this.sparksMesh = this.sparkEmitter.mesh;
  }

  override clear() {
    super.clear();
    this.landingCooldown = 0;
    this.lastSideflipCount = 0;
    this.gravelDue = 0;
    this.gravelCursor = 0;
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

  /** Celebratory neon & molten-gold undercarriage spark shower on hard stunt-ramp landings. */
  burstLandingSparks(car: Vehicle, impactSpeed: number) {
    const strength = clamp((impactSpeed - 3.0) / 8.5, 0.4, 1.3);
    const count = Math.round(24 + 22 * strength);
    const wheels = car.wheels;
    const pos = this.tmpPos;
    const vel = this.tmpVel;
    const spread = 4.2 + 8.5 * strength;

    for (let i = 0; i < count; i++) {
      const w = wheels[i & 3];
      if (w.onGround) {
        pos.set(
          w.contact.x + about(0.32),
          w.contact.y + 0.04 + Math.random() * 0.14,
          w.contact.z + about(0.32),
        );
      } else {
        pos.set(
          car.position.x + about(1.1),
          car.position.y - car.spec.cgHeight + 0.08 + Math.random() * 0.18,
          car.position.z + about(1.6),
        );
      }
      vel.set(
        car.velocity.x * 0.62 + about(spread),
        1.5 + Math.random() * (2.6 + 3.6 * strength),
        car.velocity.z * 0.62 + about(spread),
      );
      // Celebratory cyber landing palette: electric cyan, white-hot arc, molten gold-amber & neon magenta
      const pick = Math.random();
      const cIdx = pick < 0.34 ? 3 : pick < 0.56 ? 0 : pick < 0.72 ? 2 : pick < 0.86 ? 1 : 4;
      this.sparkEmitter.emit(pos, vel, 0.02 + Math.random() * 0.022, 0.36 + Math.random() * 0.48, cIdx);
    }
  }

  /** Crisp 360° radial burst of electric-cyan & brushed-gold cyber energy sparks at the start of every Sideflip! */
  burstSideflipSparks(car: Vehicle) {
    const count = 36;
    const pos = this.tmpPos;
    const vel = this.tmpVel;
    const off = this.tmpOff;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + about(0.18);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const rad = 0.85 + Math.random() * 0.45;
      off.set(ca * rad, -0.15 + Math.random() * 0.45, sa * rad * 1.45).applyQuaternion(car.orientation);
      pos.copy(car.position).add(off);

      const speedOut = 4.5 + Math.random() * 6.5;
      vel.set(ca * speedOut, 1.4 + Math.random() * 3.8, sa * speedOut).applyQuaternion(car.orientation);
      vel.addScaledVector(car.velocity, 0.68);

      // Electric cyan (#00f0ff), Cybercab gold (#ffd666) & white-hot arc core
      const pick = i % 5;
      const cIdx = pick < 2 ? 3 : pick < 4 ? 5 : 2;
      this.sparkEmitter.emit(pos, vel, 0.022 + Math.random() * 0.018, 0.34 + Math.random() * 0.42, cIdx);
    }
  }

  /** Bare hubs and rims dragging over the road, stunt-ramp landing bursts, and Sideflip cyber energy sparks. */
  sparks(car: Vehicle, dt: number) {
    if (this.landingCooldown > 0) this.landingCooldown = Math.max(0, this.landingCooldown - dt);
    const landing = car.lastLandingImpact;
    if (landing > 3.5 && this.landingCooldown <= 0) {
      this.burstLandingSparks(car, landing);
      this.landingCooldown = 0.35;
    }

    // Emit crisp electric cyan/gold energy burst at the start of every Sideflip (`sideflipCount` increment)
    const flipCount = car.sideflipCount;
    if (flipCount > this.lastSideflipCount) {
      this.lastSideflipCount = flipCount;
      this.burstSideflipSparks(car);
    } else if (flipCount < this.lastSideflipCount) {
      this.lastSideflipCount = flipCount;
    }

    // Subtle trailing electric-cyan & gold cyber sparks while barrel-rolling mid-Sideflip
    if (car.sideflipActive && dt > 0 && Math.random() < dt * 52) {
      this.tmpOff.set(about(1.6), about(0.6), about(2.2)).applyQuaternion(car.orientation);
      this.tmpPos.copy(car.position).add(this.tmpOff);
      this.tmpVel.set(
        car.velocity.x * 0.55 + about(4.2),
        car.velocity.y * 0.45 + about(3.0),
        car.velocity.z * 0.55 + about(4.2),
      );
      const cIdx = Math.random() < 0.55 ? 3 : Math.random() < 0.85 ? 5 : 2;
      this.sparkEmitter.emit(this.tmpPos, this.tmpVel, 0.017 + Math.random() * 0.015, 0.24 + Math.random() * 0.30, cIdx);
    }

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

  /**
   * Flying ochre-brown gravel pebbles & dirt clod roostertails arcing off slipping wheels on `'dirt'`.
   * Shares the existing `Debris` InstancedMesh pool -> 0 extra draw calls, 0 per-frame allocations!
   */
  gravel(car: Vehicle, dt: number) {
    const spray = clamp(car.gravelSpray, 0, 1);
    if (spray <= 0.12 || dt <= 0) {
      this.gravelDue = 0;
      return;
    }

    const wheels = car.wheels;
    const dmgWheels = car.damage.wheels;
    let dirtMask = 0;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      if (w.onGround && !dmgWheels[i].lost && w.groundKind === 'dirt') {
        dirtMask |= 1 << i;
      }
    }
    if (dirtMask === 0) {
      this.gravelDue = 0;
      return;
    }

    const intensity = clamp((spray - 0.12) / 0.88, 0, 1);
    const rate = 18 + 64 * intensity;
    this.gravelDue = Math.min(this.gravelDue + rate * dt, 4);
    if (this.gravelDue < 1) return;

    this.tmpBack.set(0, 0, -1).applyQuaternion(car.orientation);
    this.tmpRight.set(1, 0, 0).applyQuaternion(car.orientation);
    const bx = this.tmpBack.x;
    const by = this.tmpBack.y;
    const bz = this.tmpBack.z;
    const rx = this.tmpRight.x;
    const ry = this.tmpRight.y;
    const rz = this.tmpRight.z;
    const pos = this.tmpPos;
    const vel = this.tmpVel;

    while (this.gravelDue >= 1) {
      this.gravelDue--;
      this.gravelCursor = (this.gravelCursor + 1) & 3;
      // Pick the most active slipping dirt wheel, rotating tie-break so both rear/driven tires roostertail evenly
      let pick = -1;
      let bestScore = -1;
      for (let k = 0; k < wheels.length; k++) {
        const idx = (k + this.gravelCursor) & 3;
        if ((dirtMask & (1 << idx)) === 0) continue;
        const w = wheels[idx];
        const score = w.tire.slideSpeed + w.tire.rho * 1.35 + (idx >= 2 ? 0.85 : 0) + ((k === 0) ? 0.45 : 0);
        if (score > bestScore) {
          bestScore = score;
          pick = idx;
        }
      }
      if (pick < 0) break;

      const w = wheels[pick];
      const lat = w.side * (0.04 + Math.random() * 0.12) + about(0.14);
      pos.set(
        w.contact.x + bx * 0.24 + rx * lat,
        w.contact.y + 0.06 + Math.random() * 0.08,
        w.contact.z + bz * 0.24 + rz * lat,
      );

      const kickBack = 5.2 + 9.2 * spray + Math.random() * 4.5;
      const kickOut = w.side * (0.65 + Math.random() * 1.65) + about(1.75);
      const kickUp = 2.1 + 3.6 * spray + Math.random() * 2.3;
      vel.set(
        car.velocity.x * 0.30 + bx * kickBack + rx * kickOut,
        Math.max(0.8, car.velocity.y * 0.25) + by * kickBack + ry * kickOut + kickUp,
        car.velocity.z * 0.30 + bz * kickBack + rz * kickOut,
      );

      const size = 0.032 + Math.random() * 0.032;
      const color = GRAVEL_COLORS[(this.gravelCursor + pick) & 3];
      this.launch(pos, vel, 16 + 22 * spray, size, color, true);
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
  drag: number;
  spin: number;
  v: THREE.Vector3;
}

/**
 * Radiator steam, overheated engine smoke, burst-tyre dust, subtle night-lit
 * violet-cyan illuminated drift tyre smoke, and billowing golden-ochre Portuguese
 * rally gravel dust clouds — 0 draw calls when idle, zero per-frame allocations.
 */
export class Steam {
  readonly group = new THREE.Group();
  private readonly texture: THREE.CanvasTexture;
  private readonly puffs: PuffSlot[] = [];
  private due = 0;
  private driftDue = 0;
  private driftToggle = 0;
  private dirtDue = 0;
  private dirtToggle = 0;
  private next = 0;
  private activeCount = 0;
  private readonly noseProbe = new THREE.Vector3(0, 0.3, 1.9);
  private readonly noseOff = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpVel = new THREE.Vector3();
  private readonly tmpBack = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();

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
    this.texture = map;
    for (let i = 0; i < 96; i++) {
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
        drag: 0,
        spin: 0,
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
    this.dirtDue = 0;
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
      this.emitRgb(at, vel, 0.14, 0.16, 0.26, 1.35, 0.30, 0.30, 1.25);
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
    drag = 0,
    spin = 0,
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
    p.drag = drag;
    p.spin = spin;
    p.sprite.material.rotation = Math.random() * Math.PI * 2;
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

    // Check tyre slide intensity across grounded paved wheels + loose-dirt gravel dust across dirt wheels
    const driftIntensity = clamp(car.driftIntensity, 0, 1);
    const gravelSpray = clamp(car.gravelSpray, 0, 1);
    const wheels = car.wheels;
    const dmgWheels = car.damage.wheels;
    let driftSum = 0;
    let bestWheel = -1;
    let bestSlip = 0;
    let dirtSum = 0;
    let bestDirtWheel = -1;
    let bestDirtScore = 0;

    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      if (!w.onGround || dmgWheels[i].lost) continue;
      if (w.groundKind === 'dirt') {
        const speedRamp = car.speed > 6 ? 0.24 + 0.76 * smoothstep(6, 26, car.speed) : 0;
        const rolling = speedRamp * (i >= 2 ? 0.72 : 0.36);
        const slipping = w.tire.rho > 0.5 && w.tire.slideSpeed > 1.2 && w.load > 500
          ? clamp((w.tire.rho - 0.5) * 0.72, 0, 1) * clamp(w.tire.slideSpeed / 3.6, 0, 1)
          : 0;
        const rearDrift = i >= 2 && driftIntensity > 0.15 && car.speed > 4 ? smoothstep(0.15, 0.75, driftIntensity) * 0.94 : 0;
        const sprayBoost = gravelSpray > 0.12 ? gravelSpray * (i >= 2 ? 0.78 : 0.36) : 0;
        const dust = Math.max(rolling, slipping, rearDrift, sprayBoost);
        if (dust > 0.02) {
          dirtSum += dust;
          const score = dust + ((i + this.dirtToggle) & 3) * 0.08 + (i >= 2 ? 0.18 : 0);
          if (score > bestDirtScore) {
            bestDirtScore = score;
            bestDirtWheel = i;
          }
        }
        continue;
      }
      if (w.groundKind === 'grass') continue;
      const slipFromTire = w.tire.rho > 1.3 && w.tire.slideSpeed > 2.6 && w.load > 900
        ? clamp((w.tire.rho - 1.3) * 0.65, 0, 1) * clamp((w.tire.slideSpeed - 2.4) / 7, 0, 1)
        : 0;
      const rearDriftBoost = i >= 2 && driftIntensity > 0.2 && car.speed > 5 ? (driftIntensity - 0.2) * 0.85 : 0;
      const slip = slipFromTire > rearDriftBoost ? slipFromTire : rearDriftBoost;
      if (slip <= 0) continue;
      driftSum += slip;
      // Rotate tie-break so both rear tyres emit evenly during twin-wheel powerslides
      const score = slip + ((i + this.driftToggle) & 3) * 0.06;
      if (score > bestSlip) {
        bestSlip = score;
        bestWheel = i;
      }
    }
    const neonDrift = smoothstep(0.2, 0.75, driftIntensity);
    const driftRate = Math.min(driftSum * (8.5 + 5.5 * neonDrift), 13 + 8 * neonDrift);
    const rallyIntensity = Math.max(driftIntensity, gravelSpray);
    const dirtRate = dirtSum > 0 ? Math.min(dirtSum * (9.5 + 10.5 * rallyIntensity), 32) : 0;

    if (rate === 0 && driftRate === 0 && dirtRate === 0 && this.activeCount === 0) return;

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
      if (smoking) this.emitRgb(this.tmpPos, this.tmpVel, 0.07, 0.06, 0.11, 1.85, 0.36, 0.28, 1.4);
      else this.emitRgb(this.tmpPos, this.tmpVel, 0.22, 0.46, 0.62, 1.85, 0.30, 0.28, 1.35);
    }

    if (bestWheel >= 0 && driftRate > 0) {
      this.driftDue = Math.min(this.driftDue + driftRate * dt, 3);
      while (this.driftDue >= 1) {
        this.driftDue--;
        const w = wheels[bestWheel];
        this.driftToggle = (this.driftToggle + 1) & 7;
        this.tmpPos.set(
          w.contact.x + w.normal.x * 0.1 + about(0.2),
          w.contact.y + w.normal.y * 0.1 + 0.05,
          w.contact.z + w.normal.z * 0.1 + about(0.2),
        );
        this.tmpVel.set(
          car.velocity.x * 0.18 + about(1.05),
          0.46 + Math.random() * 0.62 + neonDrift * 0.25,
          car.velocity.z * 0.18 + about(1.05),
        );
        // Sleek nocturnal neon-rimmed drift plumes (deep saturated linear RGB -> zero milky grey washout in Deep Night!)
        const cyanSide = (this.driftToggle & 1) === 0;
        const glow = 0.88 + Math.random() * 0.24;
        const maxAge = 1.18 + 0.28 * neonDrift;
        const maxOp = 0.17 + 0.10 * neonDrift;
        const baseScale = 0.26 + 0.12 * neonDrift;
        const growScale = 0.96 + 0.56 * neonDrift;
        if (cyanSide) {
          const r = (0.018 + 0.008 * (1 - neonDrift)) * glow;
          const g = (0.18 + 0.34 * neonDrift) * glow;
          const b = (0.32 + 0.44 * neonDrift) * glow;
          this.emitRgb(this.tmpPos, this.tmpVel, r, g, b, maxAge, maxOp, baseScale, growScale);
        } else {
          const r = (0.28 + 0.46 * neonDrift) * glow;
          const g = (0.022 + 0.012 * (1 - neonDrift)) * glow;
          const b = (0.22 + 0.28 * neonDrift) * glow;
          this.emitRgb(this.tmpPos, this.tmpVel, r, g, b, maxAge, maxOp, baseScale, growScale);
        }
      }
    } else {
      this.driftDue = 0;
    }

    if (bestDirtWheel >= 0 && dirtRate > 0) {
      this.dirtDue = Math.min(this.dirtDue + dirtRate * dt, 4);
      if (this.dirtDue >= 1) {
        this.tmpBack.set(0, 0, -1).applyQuaternion(car.orientation);
        this.tmpRight.set(1, 0, 0).applyQuaternion(car.orientation);
        const bx = this.tmpBack.x;
        const by = this.tmpBack.y;
        const bz = this.tmpBack.z;
        const rx = this.tmpRight.x;
        const ry = this.tmpRight.y;
        const rz = this.tmpRight.z;
        const speedNorm = smoothstep(6, 32, car.speed);

        while (this.dirtDue >= 1) {
          this.dirtDue--;
          this.dirtToggle = (this.dirtToggle + 1) & 7;
          // Alternate across grounded dirt wheels so twin rear rooster-plumes billow symmetrically
          let pick = bestDirtWheel;
          for (let k = 0; k < 4; k++) {
            const idx = (bestDirtWheel + this.dirtToggle + k) & 3;
            const cand = wheels[idx];
            if (cand.onGround && !dmgWheels[idx].lost && cand.groundKind === 'dirt') {
              if (idx >= 2 || (this.dirtToggle & 3) === 0) {
                pick = idx;
                break;
              }
            }
          }
          const w = wheels[pick];
          const isRear = pick >= 2;
          const backOff = isRear ? 0.45 : 0.26;
          const sideJitter = isRear
            ? w.side * (0.18 + Math.random() * 0.22) + about(0.28)
            : w.side * (0.28 + Math.random() * 0.18) + about(0.16);
          this.tmpPos.set(
            w.contact.x + bx * backOff + rx * sideJitter,
            w.contact.y + (isRear ? 0.28 + Math.random() * 0.18 : 0.16 + Math.random() * 0.08),
            w.contact.z + bz * backOff + rz * sideJitter,
          );

          const trailBack = (isRear ? 1.6 : 1.0) + 2.2 * speedNorm + 2.2 * gravelSpray + Math.random() * 1.1;
          const trailOut = isRear
            ? w.side * (0.65 + 1.25 * driftIntensity + Math.random() * 0.70) + about(1.30)
            : w.side * (0.85 + 0.65 * driftIntensity + Math.random() * 0.45) + about(0.55);
          const trailUp = isRear
            ? 1.05 + Math.random() * 0.85 + 0.65 * rallyIntensity
            : 0.48 + Math.random() * 0.35 + 0.25 * speedNorm;
          this.tmpVel.set(
            car.velocity.x * 0.24 + bx * trailBack + rx * trailOut,
            car.velocity.y * 0.15 + by * trailBack + ry * trailOut + trailUp,
            car.velocity.z * 0.24 + bz * trailBack + rz * trailOut,
          );

          // Luminous warm golden-ochre Portuguese rally dust (softly feathered translucent clouds, never opaque white!)
          // Rear plumes catch warm crimson-amber taillight scatter; front mist catches subtle headlight scatter
          const warmMix = Math.random();
          const shade = 0.88 + Math.random() * 0.22;
          const tailCatch = isRear && (this.dirtToggle & 1) === 0 ? 0.25 + 0.35 * rallyIntensity : 0;
          const headCatch = !isRear ? 0.18 + 0.20 * speedNorm : 0;
          const r = (0.58 + 0.18 * warmMix + 0.22 * tailCatch + 0.08 * headCatch) * shade;
          const g = (0.37 + 0.13 * warmMix + 0.04 * tailCatch + 0.07 * headCatch) * shade;
          const b = (0.15 + 0.08 * warmMix + 0.015 * tailCatch + 0.045 * headCatch) * shade;

          const maxAge = isRear ? 1.65 + 0.55 * rallyIntensity : 1.15 + 0.30 * speedNorm;
          const maxOp = isRear
            ? 0.44 + 0.20 * Math.max(speedNorm * 0.55, rallyIntensity)
            : 0.26 + 0.14 * Math.max(speedNorm * 0.6, rallyIntensity);
          const baseScale = isRear ? 0.68 + 0.28 * rallyIntensity : 0.42 + 0.18 * speedNorm;
          const growScale = isRear
            ? 2.85 + 1.55 * Math.max(speedNorm * 0.65, rallyIntensity)
            : 1.75 + 0.85 * speedNorm;
          this.emitRgb(this.tmpPos, this.tmpVel, r, g, b, maxAge, maxOp, baseScale, growScale, 1.65, about(1.1));
        }
      }
    } else {
      this.dirtDue = 0;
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
      if (p.drag > 0) {
        const horiz = Math.max(0, 1 - p.drag * dt);
        const vert = Math.max(0, 1 - p.drag * 0.55 * dt);
        p.v.x *= horiz;
        p.v.z *= horiz;
        p.v.y *= vert;
      }
      p.sprite.position.addScaledVector(p.v, dt);
      if (p.spin !== 0) p.sprite.material.rotation += p.spin * dt;
      const expand = p.drag > 0 ? t * (1.38 - 0.38 * t) : t;
      p.sprite.scale.setScalar(p.baseScale + expand * p.growScale);
      p.sprite.material.opacity = p.maxOpacity * (1 - t) * Math.min(1, p.age * 8.5);
    }
    this.activeCount = alive;
    if (alive === 0) this.group.visible = false;
  }

  dispose(): void {
    for (let i = 0; i < this.puffs.length; i++) {
      this.puffs[i].sprite.material.dispose();
    }
    this.texture.dispose();
  }
}

// ---------------------------------------------------------------------------
// Car FX Overdrive: NitroFlames, LightTrails (Akira Ribbons) & SpeedLines
// ---------------------------------------------------------------------------

export type LocalPoint3 = readonly [number, number, number];

const MAX_EXHAUSTS = 8;
const FLAME_LAYERS = 3;
const MAX_FLAME_INSTANCES = MAX_EXHAUSTS * FLAME_LAYERS;

/** Procedural Mach-diamond plasma flame texture (v=1 nozzle -> v=0 wispy tip, soft radial falloff). */
function createPlasmaFlameTexture(): THREE.CanvasTexture {
  const tex = drawn(64, 128, (ctx) => {
    ctx.clearRect(0, 0, 64, 128);
    const img = ctx.createImageData(64, 128);
    const d = img.data;
    for (let y = 0; y < 128; y++) {
      const t = y / 127; // 0 = exhaust nozzle, 1 = flame tip
      const nozzleIn = smoothstep(0.0, 0.055, t);
      const tipOut = Math.pow(Math.max(0, 1 - t), 1.45);
      // Two supersonic Mach shock diamond pulses along the plasma jet
      const d1 = Math.exp(-((t - 0.20) * (t - 0.20)) / 0.0085) * 0.42;
      const d2 = Math.exp(-((t - 0.48) * (t - 0.48)) / 0.013) * 0.28;
      const axial = nozzleIn * (tipOut * 0.88 + d1 + d2);
      // Narrow slightly toward the tip so crossed axial fins taper to a needle
      const halfSpan = Math.max(0.12, 0.5 * (1 - t * 0.65));

      for (let x = 0; x < 64; x++) {
        const u = (x / 63) - 0.5;
        const radial = Math.max(0, 1 - Math.abs(u) / halfSpan);
        const softRad = radial * radial * (3 - 2 * radial);
        const core = Math.pow(radial, 2.6) * 0.45;
        const v = clamp(axial * (softRad * 0.82 + core), 0, 1);
        const off = (y * 64 + x) * 4;
        const c = Math.round(v * 255);
        d[off] = 255;
        d[off + 1] = 255;
        d[off + 2] = 255;
        d[off + 3] = c;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, 1);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/**
 * Sculpted teardrop plasma flame cone + internal crossed axial fins extending from z=0 to z=-1.
 * Dense and luminous from both rear chase camera and 3/4 side hero angles (1 draw call).
 */
function buildPlasmaFlameGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];

  // Smooth aerodynamic jet envelope radius profile along t ∈ [0..1] (z = -t)
  const rings: readonly [t: number, r: number][] = [
    [0.0, 0.55],
    [0.09, 0.88],
    [0.22, 1.0],
    [0.42, 0.78],
    [0.64, 0.46],
    [0.84, 0.18],
    [1.0, 0.02],
  ];
  const radialSegs = 12;

  // 1. Sculpted outer plasma shell (u=0.5 centerline brightness, v=1-t axial falloff)
  for (let ri = 0; ri < rings.length; ri++) {
    const [t, r] = rings[ri];
    const z = -t;
    const v = 1 - t;
    for (let si = 0; si <= radialSegs; si++) {
      const a = (si / radialSegs) * Math.PI * 2;
      pos.push(Math.cos(a) * r, Math.sin(a) * r, z);
      uv.push(0.5, v);
    }
  }
  const stride = radialSegs + 1;
  for (let ri = 0; ri < rings.length - 1; ri++) {
    for (let si = 0; si < radialSegs; si++) {
      const a = ri * stride + si;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }

  // 2. Two internal crossed axial fins (u=0..1 fades radially to 0 -> invisible fin edges, glowing core!)
  for (const vertical of [false, true]) {
    const base = pos.length / 3;
    for (let ri = 0; ri < rings.length; ri++) {
      const [t, r] = rings[ri];
      const z = -t;
      const v = 1 - t;
      const w = r * 1.05;
      if (vertical) {
        pos.push(0, -w, z, 0, w, z);
      } else {
        pos.push(-w, 0, z, w, 0, z);
      }
      uv.push(0, v, 1, v);
    }
    for (let ri = 0; ri < rings.length - 1; ri++) {
      const a = base + ri * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

/**
 * Multi-layered flickering plasma exhaust flames for Nitro Boost & Backfire pops.
 * Renders from every exhaust tip (2 on Alpine, 4 quad pipes on Urus via `setExhausts()`):
 * - 1 draw call when active (`AdditiveBlending`, `depthWrite: false`, `toneMapped: false`, `castShadow = false`)
 * - 0 draw calls (`mesh.visible = false`) when idle!
 * - Zero per-frame allocations!
 */
export class NitroFlames {
  readonly mesh: THREE.InstancedMesh;
  private readonly texture: THREE.CanvasTexture;
  private readonly exhausts = new Float32Array(MAX_EXHAUSTS * 3);
  private exhaustCount = 0;
  private nitroBlend = 0;
  private phase = 0;

  // Reusable scratch objects (zero per-frame allocations)
  private readonly tipWorld = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly spinQuat = new THREE.Quaternion();
  private readonly splayQuat = new THREE.Quaternion();
  private readonly splayAxis = new THREE.Vector3();
  private readonly scl = new THREE.Vector3();
  private readonly mat = new THREE.Matrix4();
  private readonly col = new THREE.Color();

  constructor(exhaustLocalPositions?: readonly LocalPoint3[]) {
    const geo = buildPlasmaFlameGeometry();
    this.texture = createPlasmaFlameTexture();
    const material = new THREE.MeshBasicMaterial({
      map: this.texture,
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, material, MAX_FLAME_INSTANCES);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
    this.mesh.renderOrder = 3;

    // Allocate instanceColor upfront so USE_INSTANCING_COLOR compiles behind #loading
    this.col.setRGB(0, 0, 0);
    this.mesh.setColorAt(0, this.col);
    this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);

    if (exhaustLocalPositions && exhaustLocalPositions.length > 0) {
      this.setExhausts(exhaustLocalPositions);
    } else {
      // Sensible default (Alpine A110 twin center tips in car-root local space)
      this.setExhausts([[-0.09, -0.11, -1.96], [0.09, -0.11, -1.96]]);
    }
  }

  /** Configure local-space exhaust tips (2 on Alpine, 4 quad pipes on Urus). Zero allocations. */
  setExhausts(localPositions: readonly LocalPoint3[]): void {
    const n = Math.min(localPositions.length, MAX_EXHAUSTS);
    this.exhaustCount = n;
    for (let i = 0; i < n; i++) {
      const p = localPositions[i];
      const o = i * 3;
      this.exhausts[o] = p[0];
      this.exhausts[o + 1] = p[1];
      this.exhausts[o + 2] = p[2];
    }
    this.clear();
  }

  clear(): void {
    this.nitroBlend = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  update(car: Vehicle, dt: number): void {
    const boosting = car.boosting;
    const backfire = clamp(car.backfire, 0, 1);
    const flying = car.flying;
    const flightBlend = clamp(car.flightBlend, 0, 1);
    const flightThrust = clamp(car.flightThrust, 0, 1);
    const sideflipActive = car.sideflipActive;
    const sideflipProg = clamp(car.sideflipProgress, 0, 1);
    const flipPulse = sideflipActive ? Math.sin(sideflipProg * Math.PI) : 0;

    const targetNitro = boosting ? 1 : 0;
    if (dt > 0) {
      const rate = boosting ? 26 : 13;
      this.nitroBlend += (targetNitro - this.nitroBlend) * (1 - Math.exp(-rate * dt));
      if (!boosting && this.nitroBlend < 0.008) this.nitroBlend = 0;
    } else {
      this.nitroBlend = targetNitro;
    }

    const popActive = backfire > 0.05;
    const nitroActive = this.nitroBlend > 0.008;
    const flightActive = flying || flightBlend > 0.04;
    const flipActive = sideflipActive && flipPulse > 0.02;
    if (this.exhaustCount === 0 || (!nitroActive && !popActive && !flightActive && !flipActive)) {
      if (this.mesh.visible) {
        this.mesh.visible = false;
        this.mesh.count = 0;
      }
      return;
    }

    const engine = car.drivetrain.engine;
    const rpmNorm = clamp(engine.rpm / Math.max(engine.spec.redlineRpm, 1000), 0, 1.15);
    const charge = clamp(engine.charge, 0, 1);
    const safeDt = dt > 0 ? Math.min(dt, 0.1) : 0;
    this.phase += safeDt * (46 + rpmNorm * 56 + (boosting ? 30 : 0) + (flightActive ? 28 : 0) + (flipActive ? 42 : 0));

    const popStrength = popActive ? clamp((backfire - 0.05) / 0.95, 0, 1) : 0;
    const popRoot = Math.sqrt(popStrength);
    const nitro = this.nitroBlend;
    const speedFactor = clamp(car.speed / 85, 0, 1);
    const flightLevel = flightActive ? Math.max(flightBlend, flying ? 0.5 : 0) : 0;
    const flightPower = flightLevel * (0.58 + 0.48 * flightThrust + 0.36 * speedFactor);
    // Scale flame radius slightly wider for quad/single setups; keep crisp inside pipe diameter
    const radiusScale = this.exhaustCount >= 4 ? 0.96 : 1.04;

    let slot = 0;
    for (let e = 0; e < this.exhaustCount; e++) {
      const o = e * 3;
      this.tipWorld.set(this.exhausts[o], this.exhausts[o + 1], this.exhausts[o + 2])
        .applyQuaternion(car.orientation)
        .add(car.position);

      const f1 = 0.5 + 0.5 * Math.sin(this.phase + e * 2.17);
      const f2 = 0.5 + 0.5 * Math.sin(this.phase * 1.93 + e * 4.31);
      const flicker = 0.72 + 0.28 * (f1 * 0.62 + f2 * 0.38);
      const roll = this.phase * 0.42 + e * 1.47;

      for (let layer = 0; layer < FLAME_LAYERS; layer++) {
        let rad = 0;
        let len = 0;
        let r = 0;
        let g = 0;
        let b = 0;

        if (nitroActive) {
          // Blazing Nitro Overdrive (and extra-huge Flight Afterburner when flying + Nitro!)
          const afterburner = 1 + flightLevel * 0.48;
          const power = nitro * (0.78 + 0.22 * charge + 0.16 * rpmNorm) * flicker * afterburner;
          if (layer === 0) {
            // Outer roaring hot-magenta / violet plasma sheath
            rad = (0.092 + 0.028 * f2) * radiusScale * (0.7 + 0.3 * nitro) * (1 + flightLevel * 0.22);
            len = (1.28 + 0.68 * f1) * power;
            r = (1.05 - 0.35 * flightLevel) * nitro;
            g = (0.022 + 0.12 * flightLevel) * nitro;
            b = (0.34 + 0.72 * flightLevel) * nitro;
          } else if (layer === 1) {
            // Mid blazing electric-cyan plasma jet
            rad = (0.062 + 0.018 * f1) * radiusScale * (0.7 + 0.3 * nitro) * (1 + flightLevel * 0.18);
            len = (0.98 + 0.50 * f2) * power;
            r = 0.015 * nitro;
            g = 0.88 * nitro;
            b = 1.08 * nitro;
          } else {
            // Inner incandescent white-cyan Mach shock core
            rad = (0.036 + 0.011 * f2) * radiusScale * (1 + flightLevel * 0.15);
            len = (0.56 + 0.28 * f1) * power;
            r = 0.62 * nitro;
            g = 0.96 * nitro;
            b = 1.08 * nitro;
          }
          if (popStrength > 0) {
            len += (layer === 0 ? 0.42 : layer === 1 ? 0.30 : 0.18) * popRoot;
            rad += (layer === 0 ? 0.038 : 0.020) * popRoot;
            r = Math.min(1.3, r + popStrength * (layer === 0 ? 0.90 : 0.55));
            g = Math.min(1.2, g + popStrength * (layer === 0 ? 0.24 : 0.55));
            b = Math.min(1.2, b + popStrength * (layer === 2 ? 0.50 : 0.04));
          }
        } else if (flightActive) {
          // Continuous crisp cyan-violet rear cruise plasma jets during Flight Mode!
          const power = flightPower * flicker;
          if (layer === 0) {
            // Outer glowing cyber-violet plasma sheath
            rad = (0.088 + 0.022 * f2) * radiusScale * (0.65 + 0.35 * flightLevel);
            len = (0.96 + 0.52 * f1) * power;
            r = 0.46 * flightLevel;
            g = 0.14 * flightLevel;
            b = 1.06 * flightLevel;
          } else if (layer === 1) {
            // Mid electric-cyan ion cruise jet
            rad = (0.058 + 0.015 * f1) * radiusScale * (0.65 + 0.35 * flightLevel);
            len = (0.74 + 0.38 * f2) * power;
            r = 0.02 * flightLevel;
            g = 0.86 * flightLevel;
            b = 1.08 * flightLevel;
          } else {
            // Incandescent ice-white plasma core
            rad = (0.034 + 0.009 * f2) * radiusScale;
            len = (0.44 + 0.22 * f1) * power;
            r = 0.66 * flightLevel;
            g = 0.97 * flightLevel;
            b = 1.08 * flightLevel;
          }
        } else if (popActive) {
          // Sharp explosive amber-orange / white-cyan backfire pop!
          if (layer === 0) {
            rad = (0.112 + 0.036 * f1) * radiusScale * popRoot;
            len = (0.56 + 0.44 * f2) * popRoot;
            r = 1.18 * popStrength;
            g = 0.15 * popStrength;
            b = 0.008 * popStrength;
          } else if (layer === 1) {
            rad = (0.072 + 0.022 * f2) * radiusScale * popRoot;
            len = (0.40 + 0.30 * f1) * popRoot;
            r = 1.12 * popStrength;
            g = 0.52 * popStrength;
            b = 0.04 * popStrength;
          } else {
            rad = (0.044 + 0.014 * f1) * radiusScale * popRoot;
            len = (0.25 + 0.18 * f2) * popRoot;
            r = 0.62 * popStrength;
            g = 0.95 * popStrength;
            b = 1.12 * popStrength;
          }
        }

        // Dramatic radial burst flare pulse during 360° Sideflip barrel-roll!
        if (flipActive) {
          const burst = flipPulse * (0.78 + 0.22 * f1);
          rad = Math.max(rad, (layer === 0 ? 0.155 : layer === 1 ? 0.105 : 0.062) * radiusScale * burst);
          len += (layer === 0 ? 1.08 : layer === 1 ? 0.78 : 0.48) * burst;
          if (layer === 0) {
            r = Math.min(1.25, r + 0.95 * burst);
            g = Math.min(1.15, g + 0.65 * burst);
            b = Math.min(1.25, b + 0.42 * burst);
          } else if (layer === 1) {
            r = Math.min(1.2, r + 0.08 * burst);
            g = Math.min(1.2, g + 0.94 * burst);
            b = Math.min(1.25, b + 1.12 * burst);
          } else {
            r = Math.min(1.25, r + 0.85 * burst);
            g = Math.min(1.25, g + 0.98 * burst);
            b = Math.min(1.25, b + 1.12 * burst);
          }
        }

        this.spinQuat.setFromAxisAngle(Z_AXIS, roll + layer * 1.05);
        this.quat.copy(car.orientation).multiply(this.spinQuat);
        if (flipActive && layer < 2) {
          // Subtle radial outward thruster splay during Sideflip barrel-roll
          const splayAng = (layer === 0 ? 0.28 : 0.15) * flipPulse;
          const dirA = e * Math.PI + layer * 1.6 + this.phase * 0.25;
          this.splayAxis.set(Math.cos(dirA), Math.sin(dirA), 0);
          this.splayQuat.setFromAxisAngle(this.splayAxis, splayAng);
          this.quat.multiply(this.splayQuat);
        }
        this.scl.set(rad, rad, len);
        this.mat.compose(this.tipWorld, this.quat, this.scl);
        this.mesh.setMatrixAt(slot, this.mat);
        this.col.setRGB(r, g, b);
        this.mesh.setColorAt(slot, this.col);
        slot++;
      }
    }

    this.mesh.count = slot;
    this.mesh.visible = true;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.texture.dispose();
  }
}

const MAX_TRAIL_ANCHORS = 2;
const TRAIL_SEGMENTS = 48;
const RIBBONS_PER_ANCHOR = 2; // crossed horizontal + vertical blades -> readable from every camera angle!
const MAX_TRAIL_AGE = 0.62;
const TRAIL_SAMPLE_INTERVAL = 0.013;
const TRAIL_SAMPLE_DIST_SQ = 0.32 * 0.32;
const TRAIL_TELEPORT_DIST_SQ = 12 * 12;

/** Soft incandescent-core cross-section texture for Akira neon tail-light ribbons. */
function createRibbonGlowTexture(): THREE.CanvasTexture {
  const tex = drawn(8, 64, (ctx) => {
    const g = ctx.createLinearGradient(0, 0, 0, 64);
    g.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
    g.addColorStop(0.18, 'rgba(255, 255, 255, 0.24)');
    g.addColorStop(0.38, 'rgba(255, 255, 255, 0.78)');
    g.addColorStop(0.50, 'rgba(255, 255, 255, 1.0)');
    g.addColorStop(0.62, 'rgba(255, 255, 255, 0.78)');
    g.addColorStop(0.82, 'rgba(255, 255, 255, 0.24)');
    g.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 8, 64);
  }, 1);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/**
 * Akira / Cyberpunk 2077 Dual Neon Tail-Light Ribbons!
 * Single-draw-call additive crossed-ribbon `BufferGeometry` ring buffer streaming behind left & right
 * rear LED tail-light corners:
 * - Fades in smoothly above ~26 m/s (~95 km/h) or during drifts (`car.driftIntensity > 0.25`)
 * - Blazes brightly & shifts hot crimson-magenta -> electric-cyan during Nitro Boost
 * - Zero draw calls when idle, zero per-frame allocations, auto-clears on teleport/reset/swap!
 */
export class LightTrails {
  readonly mesh: THREE.Mesh;
  private readonly texture: THREE.CanvasTexture;

  private readonly anchorLocal = new Float32Array(MAX_TRAIL_ANCHORS * 3);
  private anchorCount = 0;

  // Flat ring-buffer sample storage per anchor (0 = newest head slot, wrapping modulo TRAIL_SEGMENTS)
  private readonly head = new Int32Array(MAX_TRAIL_ANCHORS);
  private readonly count = new Int32Array(MAX_TRAIL_ANCHORS);
  private readonly px = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly py = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly pz = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly rx = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly ry = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly rz = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly ux = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly uy = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly uz = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly age = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly sampleBoost = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly sampleDrift = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly sampleFlight = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly sampleFlip = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);
  private readonly sampleAlpha = new Float32Array(MAX_TRAIL_ANCHORS * TRAIL_SEGMENTS);

  private readonly posBuf: Float32Array;
  private readonly colBuf: Float32Array;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;

  private sampleTimer = 0;
  private boostSmooth = 0;
  private wasEmitting = false;

  // Scratch vectors (zero per-frame allocations)
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();

  constructor(anchorLocalPositions?: readonly LocalPoint3[]) {
    const totalRibbons = MAX_TRAIL_ANCHORS * RIBBONS_PER_ANCHOR;
    const vertsPerRibbon = TRAIL_SEGMENTS * 2;
    const totalVerts = totalRibbons * vertsPerRibbon;
    const quadsPerRibbon = TRAIL_SEGMENTS - 1;

    this.posBuf = new Float32Array(totalVerts * 3);
    this.colBuf = new Float32Array(totalVerts * 3);
    const uvBuf = new Float32Array(totalVerts * 2);
    const indices = new Uint16Array(totalRibbons * quadsPerRibbon * 6);

    let ui = 0;
    let ii = 0;
    for (let r = 0; r < totalRibbons; r++) {
      const vBase = r * vertsPerRibbon;
      for (let s = 0; s < TRAIL_SEGMENTS; s++) {
        const u = s / (TRAIL_SEGMENTS - 1);
        uvBuf[ui++] = u; uvBuf[ui++] = 0;
        uvBuf[ui++] = u; uvBuf[ui++] = 1;
      }
      for (let s = 0; s < quadsPerRibbon; s++) {
        const a = vBase + s * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices[ii++] = a; indices[ii++] = b; indices[ii++] = c;
        indices[ii++] = b; indices[ii++] = d; indices[ii++] = c;
      }
    }

    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.posBuf, 3).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.colBuf, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', this.colAttr);
    geo.setAttribute('uv', new THREE.BufferAttribute(uvBuf, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.setDrawRange(0, 0);

    this.texture = createRibbonGlowTexture();
    const mat = new THREE.MeshBasicMaterial({
      map: this.texture,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
    this.mesh.visible = false;
    this.mesh.renderOrder = 3;

    if (anchorLocalPositions && anchorLocalPositions.length > 0) {
      this.setAnchors(anchorLocalPositions);
    } else {
      // Default Alpine A110 outer rear LED tail-light corners (car-root local space)
      this.setAnchors([[-0.71, 0.27, -1.94], [0.71, 0.27, -1.94]]);
    }
  }

  /** Set left & right rear LED tail-light anchor positions in car-root local space. */
  setAnchors(localPositions: readonly LocalPoint3[]): void {
    const n = Math.min(localPositions.length, MAX_TRAIL_ANCHORS);
    this.anchorCount = n;
    for (let i = 0; i < n; i++) {
      const p = localPositions[i];
      const o = i * 3;
      this.anchorLocal[o] = p[0];
      this.anchorLocal[o + 1] = p[1];
      this.anchorLocal[o + 2] = p[2];
    }
    this.clear();
  }

  /** Immediately clear all ribbons (call on car reset, teleport, or vehicle swap). */
  clear(): void {
    this.head.fill(0);
    this.count.fill(0);
    this.sampleTimer = 0;
    this.boostSmooth = 0;
    this.wasEmitting = false;
    this.mesh.visible = false;
    this.mesh.geometry.setDrawRange(0, 0);
  }

  update(car: Vehicle, dt: number): void {
    if (this.anchorCount === 0) return;
    const safeDt = dt > 0 ? Math.min(dt, 0.1) : 0;

    const speed = car.speed;
    const boosting = car.boosting;
    const driftIntensity = clamp(car.driftIntensity, 0, 1);
    const flightBlend = clamp(car.flightBlend, 0, 1);
    const flying = car.flying;
    const sideflipActive = car.sideflipActive;

    const boostTarget = boosting ? 1 : 0;
    if (safeDt > 0) {
      this.boostSmooth += (boostTarget - this.boostSmooth) * (1 - Math.exp(-(boosting ? 14 : 6) * safeDt));
      if (!boosting && this.boostSmooth < 0.005) this.boostSmooth = 0;
    } else {
      this.boostSmooth = boostTarget;
    }

    // Smooth activation: high speed (> ~26 m/s), drift, Nitro Boost, VTOL Flight Mode, OR 360° Sideflip!
    const speedFactor = smoothstep(24, 46, speed);
    const driftFactor = smoothstep(0.22, 0.72, driftIntensity) * smoothstep(5, 14, speed);
    const boostFactor = this.boostSmooth * smoothstep(2, 10, speed);
    const flightLevel = Math.max(flightBlend, flying ? 0.6 : 0);
    const flightFactor = smoothstep(0.12, 0.65, flightLevel) * 0.96;
    const flipFactor = sideflipActive ? 1.32 : 0;
    const emitIntensity = Math.max(speedFactor * 0.80, driftFactor * 0.94, boostFactor * 1.15, flightFactor, flipFactor);

    const activeEmit = emitIntensity > 0.015;
    let hasSamples = false;
    for (let a = 0; a < this.anchorCount; a++) {
      if (this.count[a] > 0) {
        hasSamples = true;
        break;
      }
    }

    if (!activeEmit && !hasSamples) {
      if (this.mesh.visible) {
        this.mesh.visible = false;
        this.mesh.geometry.setDrawRange(0, 0);
      }
      return;
    }

    // Age existing trail samples & trim expired tail points
    for (let a = 0; a < this.anchorCount; a++) {
      const base = a * TRAIL_SEGMENTS;
      let c = this.count[a];
      const h = this.head[a];
      for (let k = 0; k < c; k++) {
        const slot = base + ((h - k + TRAIL_SEGMENTS) % TRAIL_SEGMENTS);
        this.age[slot] += safeDt;
      }
      while (c > 0) {
        const tailSlot = base + ((h - (c - 1) + TRAIL_SEGMENTS) % TRAIL_SEGMENTS);
        if (this.age[tailSlot] > MAX_TRAIL_AGE) c--;
        else break;
      }
      this.count[a] = c;
    }

    // Compute live car-basis right & up vectors once (0 allocations)
    this.tmpRight.set(1, 0, 0).applyQuaternion(car.orientation);
    this.tmpUp.set(0, 1, 0).applyQuaternion(car.orientation);
    const rx = this.tmpRight.x;
    const ry = this.tmpRight.y;
    const rz = this.tmpRight.z;
    const ux = this.tmpUp.x;
    const uy = this.tmpUp.y;
    const uz = this.tmpUp.z;

    this.sampleTimer += safeDt;
    let pushedAny = false;

    for (let a = 0; a < this.anchorCount; a++) {
      const ao = a * 3;
      this.tmpPos.set(this.anchorLocal[ao], this.anchorLocal[ao + 1], this.anchorLocal[ao + 2])
        .applyQuaternion(car.orientation)
        .add(car.position);
      const wx = this.tmpPos.x;
      const wy = this.tmpPos.y;
      const wz = this.tmpPos.z;

      const base = a * TRAIL_SEGMENTS;
      const c = this.count[a];

      if (c > 0) {
        const curSlot = base + this.head[a];
        const dx = wx - this.px[curSlot];
        const dy = wy - this.py[curSlot];
        const dz = wz - this.pz[curSlot];
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq > TRAIL_TELEPORT_DIST_SQ) {
          // Teleport / map jump guard: wipe cleanly so ribbons never streak across the world
          this.clear();
          return;
        }
        // If resuming after a pause in emission and the car moved away, start a clean ribbon
        if (activeEmit && !this.wasEmitting && distSq > 2.25) {
          this.count[a] = 0;
        }
      }

      if (activeEmit) {
        const curCount = this.count[a];
        if (curCount === 0) {
          // Seed initial 2 slots (tail + live head) so distance accumulates accurately at any framerate
          const s0 = base;
          const s1 = base + 1;
          this.head[a] = 1;
          this.count[a] = 2;
          for (const s of [s0, s1]) {
            this.px[s] = wx; this.py[s] = wy; this.pz[s] = wz;
            this.rx[s] = rx; this.ry[s] = ry; this.rz[s] = rz;
            this.ux[s] = ux; this.uy[s] = uy; this.uz[s] = uz;
            this.age[s] = 0;
            this.sampleBoost[s] = this.boostSmooth;
            this.sampleDrift[s] = driftIntensity;
            this.sampleFlight[s] = flightLevel;
            this.sampleFlip[s] = sideflipActive ? 1 : 0;
            this.sampleAlpha[s] = emitIntensity;
          }
        } else {
          const prevIdx = (this.head[a] - 1 + TRAIL_SEGMENTS) % TRAIL_SEGMENTS;
          const prevSlot = base + prevIdx;
          const dx = wx - this.px[prevSlot];
          const dy = wy - this.py[prevSlot];
          const dz = wz - this.pz[prevSlot];
          const distSq = dx * dx + dy * dy + dz * dz;

          const interval = sideflipActive ? 0.011 : TRAIL_SAMPLE_INTERVAL;
          const minDistSq = sideflipActive ? 0.18 * 0.18 : TRAIL_SAMPLE_DIST_SQ;
          if (this.sampleTimer >= interval || distSq >= minDistSq) {
            const nextH = (this.head[a] + 1) % TRAIL_SEGMENTS;
            this.head[a] = nextH;
            if (this.count[a] < TRAIL_SEGMENTS) this.count[a]++;
            pushedAny = true;
          }

          // Always keep the newest head slot locked tightly onto the live tail-light corner
          const headSlot = base + this.head[a];
          this.px[headSlot] = wx; this.py[headSlot] = wy; this.pz[headSlot] = wz;
          this.rx[headSlot] = rx; this.ry[headSlot] = ry; this.rz[headSlot] = rz;
          this.ux[headSlot] = ux; this.uy[headSlot] = uy; this.uz[headSlot] = uz;
          this.age[headSlot] = 0;
          this.sampleBoost[headSlot] = this.boostSmooth;
          this.sampleDrift[headSlot] = driftIntensity;
          this.sampleFlight[headSlot] = flightLevel;
          this.sampleFlip[headSlot] = sideflipActive ? 1 : 0;
          this.sampleAlpha[headSlot] = emitIntensity;
        }
      }
    }

    this.wasEmitting = activeEmit;
    if (pushedAny) this.sampleTimer = 0;

    // Check if any ribbon has >= 2 live points to draw
    let maxCount = 0;
    for (let a = 0; a < this.anchorCount; a++) {
      if (this.count[a] > maxCount) maxCount = this.count[a];
    }
    if (maxCount < 2) {
      this.mesh.visible = false;
      this.mesh.geometry.setDrawRange(0, 0);
      return;
    }

    // Write crossed horizontal + vertical ribbons sequentially into GPU buffers (zero allocs)
    const posBuf = this.posBuf;
    const colBuf = this.colBuf;
    const vertsPerRibbon = TRAIL_SEGMENTS * 2;

    for (let a = 0; a < this.anchorCount; a++) {
      const base = a * TRAIL_SEGMENTS;
      const c = this.count[a];
      const h = this.head[a];
      const ribbonH = a * 2;
      const ribbonV = ribbonH + 1;
      const vOffH = ribbonH * vertsPerRibbon * 3;
      const vOffV = ribbonV * vertsPerRibbon * 3;

      for (let k = 0; k < TRAIL_SEGMENTS; k++) {
        const clampedK = k < c ? k : Math.max(0, c - 1);
        const slot = base + ((h - clampedK + TRAIL_SEGMENTS) % TRAIL_SEGMENTS);
        const alive = c >= 2 && k < c;
        const sx = this.px[slot];
        const sy = this.py[slot];
        const sz = this.pz[slot];

        let cr = 0;
        let cg = 0;
        let cb = 0;
        let halfH = 0;
        let halfV = 0;

        if (alive) {
          const ageNorm = clamp(this.age[slot] / MAX_TRAIL_AGE, 0, 1);
          const idxNorm = k / Math.max(1, c - 1);
          const headSoft = k === 0 ? 0.28 : k === 1 ? 0.76 : 1.0;
          const fade = headSoft * Math.pow(Math.max(0, 1 - ageNorm), 1.55) * Math.pow(Math.max(0, 1 - idxNorm), 0.75);
          const alpha = this.sampleAlpha[slot] * fade;

          if (alpha > 0.002) {
            const bMix = this.sampleBoost[slot];
            const dMix = smoothstep(0.25, 0.85, this.sampleDrift[slot]);
            const fMix = this.sampleFlight[slot];
            const flipMix = this.sampleFlip[slot];
            // Linear RGB for saturated sRGB output: Akira crimson-magenta -> Flight cyan-violet -> Sideflip dual-helix cyan & gold-magenta -> Nitro electric cyan!
            let r = 1.0;
            let g = 0.015 + 0.015 * dMix;
            let b = 0.14 + 0.24 * dMix;

            if (fMix > 0.01) {
              // Flight Mode: glowing electric cyan (anchor 0) & cyan-violet plasma wing (anchor 1)
              const fr = a === 0 ? 0.04 : 0.34;
              const fg = a === 0 ? 0.90 : 0.42;
              const fb = 1.06;
              r += (fr - r) * fMix;
              g += (fg - g) * fMix;
              b += (fb - b) * fMix;
            }

            if (flipMix > 0.01) {
              // 360° Sideflip double-helix corkscrew: blazing electric-cyan strand + luminous cyber-gold/magenta strand!
              const sr = a === 0 ? 0.08 : 1.08;
              const sg = a === 0 ? 0.96 : 0.74;
              const sb = a === 0 ? 1.12 : 0.24;
              r += (sr - r) * flipMix;
              g += (sg - g) * flipMix;
              b += (sb - b) * flipMix;
            }

            // Near-head Nitro flare gets an extra incandescent white-cyan kick
            const headKick = bMix * (1 - idxNorm) * 0.20;
            r = r + (0.012 - r) * bMix + headKick;
            g = g + (0.86 - g) * bMix + headKick * 0.4;
            b = b + (1.00 - b) * bMix;

            cr = r * alpha;
            cg = g * alpha;
            cb = b * alpha;

            const taper = 0.22 + 0.78 * (1 - ageNorm);
            const boostW = 1 + 0.38 * bMix + 0.32 * flipMix + 0.18 * fMix;
            halfH = 0.082 * taper * boostW;
            halfV = 0.064 * taper * boostW;
          }
        }

        const rvx = this.rx[slot] * halfH;
        const rvy = this.ry[slot] * halfH;
        const rvz = this.rz[slot] * halfH;
        const uvx = this.ux[slot] * halfV;
        const uvy = this.uy[slot] * halfV;
        const uvz = this.uz[slot] * halfV;

        const pH = vOffH + k * 6;
        posBuf[pH] = sx - rvx;
        posBuf[pH + 1] = sy - rvy;
        posBuf[pH + 2] = sz - rvz;
        posBuf[pH + 3] = sx + rvx;
        posBuf[pH + 4] = sy + rvy;
        posBuf[pH + 5] = sz + rvz;

        colBuf[pH] = cr; colBuf[pH + 1] = cg; colBuf[pH + 2] = cb;
        colBuf[pH + 3] = cr; colBuf[pH + 4] = cg; colBuf[pH + 5] = cb;

        const pV = vOffV + k * 6;
        posBuf[pV] = sx - uvx;
        posBuf[pV + 1] = sy - uvy;
        posBuf[pV + 2] = sz - uvz;
        posBuf[pV + 3] = sx + uvx;
        posBuf[pV + 4] = sy + uvy;
        posBuf[pV + 5] = sz + uvz;

        colBuf[pV] = cr; colBuf[pV + 1] = cg; colBuf[pV + 2] = cb;
        colBuf[pV + 3] = cr; colBuf[pV + 4] = cg; colBuf[pV + 5] = cb;
      }
    }

    this.mesh.geometry.setDrawRange(0, this.anchorCount * RIBBONS_PER_ANCHOR * (TRAIL_SEGMENTS - 1) * 6);
    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
    this.mesh.visible = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.texture.dispose();
  }
}

const SPEED_LINE_COUNT = 32;
const SPEED_LINE_Z_FAR = -25;
const SPEED_LINE_Z_NEAR = -1.8;

/** Crisp pinpoint-centerline wind-streak texture fading softly to 0 at every border. */
function createSpeedLineTexture(): THREE.CanvasTexture {
  const tex = drawn(16, 64, (ctx) => {
    ctx.clearRect(0, 0, 16, 64);
    const img = ctx.createImageData(16, 64);
    const d = img.data;
    for (let y = 0; y < 64; y++) {
      const ty = y / 63;
      const along = Math.sin(ty * Math.PI);
      const axial = along * along;
      for (let x = 0; x < 16; x++) {
        const tx = Math.abs(x / 15 - 0.5) * 2;
        const rad = Math.max(0, 1 - tx);
        const a = Math.round(clamp(axial * rad * rad, 0, 1) * 255);
        const off = (y * 16 + x) * 4;
        d[off] = 255;
        d[off + 1] = 255;
        d[off + 2] = 255;
        d[off + 3] = a;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, 1);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/** Crossed razor-thin micro-streak geometry along local Z ∈ [-0.5, +0.5]. */
function buildSpeedLineGeometry(): THREE.BufferGeometry {
  const hw = 0.015;
  const hl = 0.5;
  const pos = new Float32Array([
    // Horizontal blade (XZ)
    -hw, 0, -hl, hw, 0, -hl, hw, 0, hl, -hw, 0, hl,
    // Vertical blade (YZ)
    0, -hw, -hl, 0, hw, -hl, 0, hw, hl, 0, -hw, hl,
  ]);
  const uv = new Float32Array([
    0, 0, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 1, 1, 0, 1,
  ]);
  const idx = new Uint16Array([
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

/**
 * Hyper-Velocity Neon Wind Streaks (32-instance additive cyan/white peripheral rush):
 * - Activates ONLY when `car.speed > 42 m/s` (~150 km/h) or `car.boosting`!
 * - 0 draw calls (`mesh.visible = false`) when cruising slowly, zero per-frame allocations!
 */
export class SpeedLines {
  readonly mesh: THREE.InstancedMesh;
  private readonly texture: THREE.CanvasTexture;

  private readonly lineAngle = new Float32Array(SPEED_LINE_COUNT);
  private readonly lineRadius = new Float32Array(SPEED_LINE_COUNT);
  private readonly lineZ = new Float32Array(SPEED_LINE_COUNT);
  private readonly lineSpeed = new Float32Array(SPEED_LINE_COUNT);
  private readonly lineLen = new Float32Array(SPEED_LINE_COUNT);
  private readonly lineTint = new Uint8Array(SPEED_LINE_COUNT);
  private intensity = 0;

  // Scratch objects (zero per-frame allocations)
  private readonly localPos = new THREE.Vector3();
  private readonly scl = new THREE.Vector3();
  private readonly mat = new THREE.Matrix4();
  private readonly col = new THREE.Color();

  constructor() {
    const geo = buildSpeedLineGeometry();
    this.texture = createSpeedLineTexture();
    const material = new THREE.MeshBasicMaterial({
      map: this.texture,
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, material, SPEED_LINE_COUNT);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
    this.mesh.renderOrder = 4;

    // Pre-allocate instanceColor so USE_INSTANCING_COLOR compiles behind #loading
    this.col.setRGB(0, 0, 0);
    this.mesh.setColorAt(0, this.col);
    this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);

    for (let i = 0; i < SPEED_LINE_COUNT; i++) {
      const h1 = Math.abs(Math.sin(i * 19.13 + 7.3) * 43758.5453) % 1;
      const h2 = Math.abs(Math.sin(i * 41.77 + 23.1) * 24634.6345) % 1;
      // Distribute cleanly around camera periphery (slightly sparser at bottom-center HUD/car zone)
      const baseAngle = ((i + h1 * 0.65) / SPEED_LINE_COUNT) * Math.PI * 2;
      this.lineAngle[i] = baseAngle;
      this.lineRadius[i] = 2.65 + h2 * 2.85;
      this.lineZ[i] = SPEED_LINE_Z_FAR + (i / SPEED_LINE_COUNT) * (SPEED_LINE_Z_NEAR - SPEED_LINE_Z_FAR);
      this.lineSpeed[i] = 0.82 + h1 * 0.56;
      this.lineLen[i] = 2.2 + h2 * 2.3;
      this.lineTint[i] = i % 5; // 0,1,2 cyan, 3 white-ice, 4 magenta accent during nitro
    }

    this.clear();
  }

  clear(): void {
    this.intensity = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  update(car: Vehicle, camera: THREE.Camera, dt: number): void {
    const speed = car.speed;
    const boosting = car.boosting;

    const speedAmt = smoothstep(42, 74, speed);
    const boostAmt = boosting ? Math.max(0.52, smoothstep(14, 52, speed) * 0.95) : 0;
    const target = Math.max(speedAmt * 0.72, boostAmt);
    const safeDt = dt > 0 ? Math.min(dt, 0.1) : 0;

    if (safeDt > 0) {
      const rate = target > this.intensity ? 6.5 : 5.0;
      this.intensity += (target - this.intensity) * (1 - Math.exp(-rate * safeDt));
      if (target === 0 && this.intensity < 0.004) this.intensity = 0;
    } else {
      this.intensity = target;
    }

    if (this.intensity <= 0) {
      if (this.mesh.visible) {
        this.mesh.visible = false;
        this.mesh.count = 0;
      }
      return;
    }

    const baseFlow = 52 + speed * 0.92 + (boosting ? 26 : 0);
    const span = SPEED_LINE_Z_NEAR - SPEED_LINE_Z_FAR;
    const camPos = camera.position;
    const camQuat = camera.quaternion;
    const boostScale = boosting ? 1.28 : 1.0;

    for (let i = 0; i < SPEED_LINE_COUNT; i++) {
      let z = this.lineZ[i] + baseFlow * this.lineSpeed[i] * safeDt;
      if (z > SPEED_LINE_Z_NEAR) {
        z -= span;
      }
      this.lineZ[i] = z;

      const angle = this.lineAngle[i];
      const rad = this.lineRadius[i];
      // Push streaks outward slightly at bottom center so the car & cockpit stay crystal-clear
      const sinA = Math.sin(angle);
      const bottomPush = sinA < -0.35 ? 1.28 : 1.0;
      const lx = Math.cos(angle) * rad * bottomPush;
      const ly = sinA * rad * 0.72 * bottomPush;

      this.localPos.set(lx, ly, z).applyQuaternion(camQuat).add(camPos);
      const len = this.lineLen[i] * boostScale * (0.65 + 0.55 * this.intensity);
      this.scl.set(1, 1, len);
      this.mat.compose(this.localPos, camQuat, this.scl);
      this.mesh.setMatrixAt(i, this.mat);

      const endFade = smoothstep(SPEED_LINE_Z_FAR, SPEED_LINE_Z_FAR + 6.5, z) * smoothstep(SPEED_LINE_Z_NEAR, SPEED_LINE_Z_NEAR - 3.6, z);
      const alpha = endFade * this.intensity * (boosting ? 0.64 : 0.44);
      const tint = this.lineTint[i];
      if (tint === 3) {
        // Crisp ice-white streak (linear RGB)
        this.col.setRGB(0.68 * alpha, 0.94 * alpha, 1.0 * alpha);
      } else if (tint === 4 && boosting) {
        // Subtle neon magenta overdrive streak during Nitro
        this.col.setRGB(1.0 * alpha, 0.025 * alpha, 0.28 * alpha);
      } else {
        // Electric cyan hyper-velocity streak
        this.col.setRGB(0.012 * alpha, 0.82 * alpha, 1.0 * alpha);
      }
      this.mesh.setColorAt(i, this.col);
    }

    this.mesh.count = SPEED_LINE_COUNT;
    this.mesh.visible = true;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.texture.dispose();
  }
}
