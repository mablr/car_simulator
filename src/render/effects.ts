import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { clamp } from '../physics/util';
import { drawn } from './texture';

/** Rubber laid on the road: a ring buffer of quads, one strip per wheel. */
export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private readonly max = 6000;
  private readonly pos = new Float32Array(this.max * 12);
  private readonly col = new Float32Array(this.max * 16);
  private next = 0;
  private readonly last: ({ l: THREE.Vector3; r: THREE.Vector3; a: number; c: THREE.Vector3 } | null)[] = [null, null, null, null];

  constructor() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    const index = new Uint32Array(this.max * 6);
    for (let i = 0; i < this.max; i++) index.set([0, 1, 2, 1, 3, 2].map((k) => i * 4 + k), i * 6);
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -12,
      }),
    );
    this.mesh.frustumCulled = false;
  }

  clear() {
    this.col.fill(0);
    this.mesh.geometry.attributes.color.needsUpdate = true;
    this.last.fill(null);
  }

  update(car: Vehicle) {
    let dirty = false;
    car.wheels.forEach((w, i) => {
      const alpha = w.onGround && w.surface !== 'grass'
        ? clamp((w.tire.rho - 1.15) * 0.5, 0, 0.6) * clamp(w.tire.slideSpeed / 2, 0, 1) * clamp(w.load / 3500, 0.2, 1.3)
        : 0;
      const prev = this.last[i];
      if (alpha < 0.02) {
        this.last[i] = null;
        return;
      }
      if (prev && prev.c.distanceTo(w.contact) < 0.12) return;
      const side = new THREE.Vector3(1, 0, 0).applyQuaternion(car.orientation).multiplyScalar(w.axle.tire.width * 0.42);
      const at = w.contact.clone().addScaledVector(w.normal, 0.006);
      const now = { l: at.clone().add(side), r: at.clone().sub(side), a: alpha, c: w.contact.clone() };
      if (prev && prev.c.distanceTo(now.c) < 5) {
        const n = this.next;
        [prev.l, prev.r, now.l, now.r].forEach((p, k) => p.toArray(this.pos, n * 12 + k * 3));
        [prev.a, prev.a, now.a, now.a].forEach((a, k) => this.col.set([0.03, 0.03, 0.035, a], n * 16 + k * 4));
        this.next = (n + 1) % this.max;
        dirty = true;
      }
      this.last[i] = now;
    });
    if (dirty) {
      this.mesh.geometry.attributes.position.needsUpdate = true;
      this.mesh.geometry.attributes.color.needsUpdate = true;
    }
  }
}

/** Tyre force arrows, 1 m = 4 kN. */
export class ForceArrows {
  readonly group = new THREE.Group();
  private readonly arrows: THREE.ArrowHelper[][] = [];

  constructor() {
    this.group.visible = false;
    for (let i = 0; i < 4; i++) {
      const pair = [0x3fa7ff, 0xffb020].map((c) => {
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
    car.wheels.forEach((w, i) => {
      const vertical = w.normal.clone().multiplyScalar(w.load);
      const inPlane = w.force.clone().sub(vertical);
      [vertical, inPlane].forEach((f, k) => {
        const a = this.arrows[i][k];
        const len = f.length() / 4000;
        a.visible = len > 0.03;
        if (!a.visible) return;
        a.position.copy(w.contact);
        a.setDirection(f.normalize());
        a.setLength(len, Math.min(0.15, len * 0.4), 0.09);
      });
    });
  }
}

/** Shards thrown off by hard impacts. */
export class Debris {
  readonly mesh: THREE.InstancedMesh;
  private readonly max = 160;
  private next = 0;
  private readonly bits = Array.from({ length: this.max }, () => ({
    p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), size: 0, live: false,
  }));

  constructor(private readonly heightAt: (x: number, z: number) => number) {
    this.mesh = new THREE.InstancedMesh(
      new THREE.TetrahedronGeometry(1),
      new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.2 }),
      this.max,
    );
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.clear();
  }

  clear() {
    for (const b of this.bits) b.size = 0;
    this.write();
  }

  burst(at: THREE.Vector3, carVelocity: THREE.Vector3, strength: number) {
    const colors = [0x0f4fa8, 0x15171a, 0xcfd8df, 0xb9bdc4];
    const n = Math.round(6 + 40 * strength);
    const spread = () => (Math.random() - 0.5) * (3 + 9 * strength);
    for (let i = 0; i < n; i++) {
      const b = this.bits[this.next];
      b.p.copy(at).add(new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.4, Math.random() - 0.5).multiplyScalar(0.7));
      b.v.copy(carVelocity).multiplyScalar(0.35).add(new THREE.Vector3(spread(), 1 + Math.random() * 4 * strength, spread()));
      b.w.set(spread(), spread(), spread()).multiplyScalar(3);
      b.size = 0.015 + Math.random() * 0.045;
      b.live = true;
      this.mesh.setColorAt(this.next, new THREE.Color(colors[i % colors.length]));
      this.next = (this.next + 1) % this.max;
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  update(dt: number) {
    if (!this.bits.some((b) => b.live)) return;
    for (const b of this.bits) {
      if (!b.live) continue;
      b.v.y -= 9.81 * dt;
      b.p.addScaledVector(b.v, dt);
      b.r.set(b.r.x + b.w.x * dt, b.r.y + b.w.y * dt, b.r.z + b.w.z * dt);
      const floor = this.heightAt(b.p.x, b.p.z) + b.size * 0.4;
      if (b.p.y < floor) {
        b.p.y = floor;
        b.v.set(b.v.x * 0.6, -b.v.y * 0.3, b.v.z * 0.6);
        b.w.multiplyScalar(0.5);
        if (b.v.length() < 0.25) b.live = false;
      }
    }
    this.write();
  }

  private write() {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    this.bits.forEach((b, i) => this.mesh.setMatrixAt(i, m.compose(b.p, q.setFromEuler(b.r), s.set(b.size, b.size * 0.4, b.size))));
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Steam from a holed radiator, darkening to smoke as the engine cooks. */
export class Steam {
  readonly group = new THREE.Group();
  private readonly puffs: { sprite: THREE.Sprite; age: number; v: THREE.Vector3 }[] = [];
  private due = 0;
  private next = 0;

  constructor() {
    const map = drawn(64, 64, (ctx) => {
      const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, 'rgba(255,255,255,0.9)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
    }, 1);
    for (let i = 0; i < 48; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false }));
      sprite.visible = false;
      this.group.add(sprite);
      this.puffs.push({ sprite, age: 9, v: new THREE.Vector3() });
    }
  }

  clear() {
    for (const p of this.puffs) p.age = 9;
  }

  update(car: Vehicle, dt: number) {
    const d = car.damage;
    const steaming = d.leak > 0.05 && d.coolant > 0 ? 0.3 + d.leak : 0;
    const smoking = d.temperature > 118 || (d.engine <= 0 && d.temperature > 60) ? 0.7 : 0;
    const rate = Math.max(steaming, smoking) * 16;
    this.due += rate * dt;
    while (this.due >= 1) {
      this.due--;
      const p = this.puffs[this.next];
      this.next = (this.next + 1) % this.puffs.length;
      const nose = car.bodywork.offsetNear(new THREE.Vector3(0, 0.3, 1.9), 0.5).z;
      p.sprite.position
        .set((Math.random() - 0.5) * 0.8, 0.34, 1.75 + nose)
        .applyQuaternion(car.orientation)
        .add(car.position);
      p.v.copy(car.velocity).multiplyScalar(0.25).add(new THREE.Vector3(Math.random() - 0.5, 1.1 + Math.random() * 0.5, Math.random() - 0.5));
      p.age = 0;
      p.sprite.material.color.setScalar(smoking ? 0.16 : 0.95);
    }
    for (const p of this.puffs) {
      p.age += dt;
      const t = p.age / 2;
      p.sprite.visible = t < 1;
      if (t >= 1) continue;
      p.sprite.position.addScaledVector(p.v, dt);
      p.sprite.scale.setScalar(0.3 + t * 1.5);
      p.sprite.material.opacity = 0.38 * (1 - t) * Math.min(1, p.age * 6);
    }
  }
}
