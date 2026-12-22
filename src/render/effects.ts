import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { clamp } from '../physics/util';
import { drawn } from './texture';

/** Strips across the width of a wheel, as shares of it: a tyre lays one band, bare metal cuts a few lines */
const BAND = [[-0.42, 0.42]];
const SCRATCHES = [[-0.52, -0.38], [-0.14, -0.07], [0.18, 0.25], [0.36, 0.52]];
const RUBBER = [0.03, 0.03, 0.035];
const SCRATCHED = [0.8, 0.8, 0.78];

/** Rubber laid on the road, and scratches from bare rims: a ring buffer of quads. */
export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private readonly max = 6000;
  private readonly pos = new Float32Array(this.max * 12);
  private readonly col = new Float32Array(this.max * 16);
  private next = 0;
  private readonly last: ({ at: THREE.Vector3; side: THREE.Vector3; alpha: number; metal: boolean } | null)[] = [null, null, null, null];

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
      const { lost, punctured, carcass } = car.damage.wheels[i];
      const metal = lost || (punctured && carcass === 0);
      let alpha = 0;
      if (w.surface === 'grass') alpha = 0;
      else if (metal) alpha = w.scrape > 0.5 ? 0.7 : 0;
      else if (w.onGround) alpha = clamp((w.tire.rho - 1.15) * 0.5, 0, 0.6) * clamp(w.tire.slideSpeed / 2, 0, 1) * clamp(w.load / 3500, 0.2, 1.3);
      const prev = this.last[i];
      if (alpha < 0.02) {
        this.last[i] = null;
        return;
      }
      if (prev && prev.metal === metal && prev.at.distanceTo(w.contact) < 0.12) return;
      const side = new THREE.Vector3(1, 0, 0).applyQuaternion(car.orientation).multiplyScalar(w.axle.tire.width);
      const now = { at: w.contact.clone(), side, alpha, metal };
      if (prev && prev.metal === metal && prev.at.distanceTo(now.at) < 5) {
        const lift = w.normal.clone().multiplyScalar(0.006);
        for (const edges of metal ? SCRATCHES : BAND) {
          const n = this.next;
          [prev, now].forEach((m, end) => edges.forEach((share, k) =>
            m.at.clone().add(lift).addScaledVector(m.side, -share).toArray(this.pos, n * 12 + (end * 2 + k) * 3)));
          [prev, prev, now, now].forEach((m, k) => this.col.set([...(metal ? SCRATCHED : RUBBER), m.alpha], n * 16 + k * 4));
          this.next = (n + 1) % this.max;
        }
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

/** Small loose bits that fly, bounce and come to rest: one draw call, and none while there are none. */
class Bits {
  readonly mesh: THREE.InstancedMesh;
  private next = 0;
  private readonly bits;

  constructor(private readonly heightAt: (x: number, z: number) => number, geometry: THREE.BufferGeometry, material: THREE.Material, private readonly max: number) {
    this.bits = Array.from({ length: max }, () => ({
      p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), size: 0, live: false, spark: false,
    }));
    this.mesh = new THREE.InstancedMesh(geometry, material, max);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.clear();
  }

  clear() {
    for (const b of this.bits) Object.assign(b, { size: 0, live: false });
    this.mesh.visible = false;
    this.write();
  }

  protected launch(at: THREE.Vector3, velocity: THREE.Vector3, spin: number, size: number, color?: THREE.Color, spark = false) {
    const b = this.bits[this.next];
    b.p.copy(at);
    b.v.copy(velocity);
    b.w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(spin);
    Object.assign(b, { size, spark, live: true });
    if (color) {
      this.mesh.setColorAt(this.next, color);
      this.mesh.instanceColor!.needsUpdate = true;
    }
    this.mesh.visible = true;
    this.next = (this.next + 1) % this.max;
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
        if (b.spark) b.size = b.live ? b.size * 0.6 : 0;
      }
    }
    this.write();
  }

  private write() {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    this.bits.forEach((b, i) => this.mesh.setMatrixAt(i, m.compose(b.p, q.setFromEuler(b.r), s.setScalar(b.size))));
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

const about = (spread: number) => (Math.random() - 0.5) * spread;

/** Shards thrown off by hard impacts, and sparks. */
export class Debris extends Bits {
  constructor(heightAt: (x: number, z: number) => number) {
    super(heightAt, new THREE.TetrahedronGeometry(1).scale(1, 0.4, 1), new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.2 }), 160);
  }

  burst(at: THREE.Vector3, carVelocity: THREE.Vector3, strength: number) {
    const colors = [0x0f4fa8, 0x15171a, 0xcfd8df, 0xb9bdc4];
    const spread = 3 + 9 * strength;
    for (let i = 0; i < Math.round(6 + 40 * strength); i++) {
      this.launch(
        new THREE.Vector3(about(0.7), Math.random() * 0.28, about(0.7)).add(at),
        carVelocity.clone().multiplyScalar(0.35).add(new THREE.Vector3(about(spread), 1 + Math.random() * 4 * strength, about(spread))),
        spread * 3, 0.015 + Math.random() * 0.045, new THREE.Color(colors[i % colors.length]),
      );
    }
  }

  /** Bare hubs and rims dragging over the road */
  sparks(car: Vehicle, dt: number) {
    for (const w of car.wheels) {
      if (w.scrape < 3 || Math.random() > dt * 70) continue;
      const v = car.velocity.clone().multiplyScalar(0.6).add(new THREE.Vector3(about(2), 0.8 + Math.random() * 2, about(2)));
      this.launch(w.contact, v, 0, 0.012, new THREE.Color(9, 3.5, 0.7), true);
    }
  }
}

/** Strips of tread coming off burst tyres: curved, ragged and black. */
export class Shreds extends Bits {
  /** What was left of each tyre when it last lost a strip */
  private readonly left = [1, 1, 1, 1];
  private readonly burst = [false, false, false, false];

  constructor(heightAt: (x: number, z: number) => number) {
    // A strip about a metre long at size 1, still bent the way it sat on the tyre, with torn edges
    const strip = new THREE.PlaneGeometry(1, 0.3, 10, 2);
    const p = strip.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const [x, side] = [p.getX(i), Math.sign(p.getY(i))];
      const torn = 0.7 + 0.45 * Math.sin(i * 12.9) ** 2;
      p.setXYZ(i, x, 0.22 * Math.cos(x * 2.4) - 0.1 + 0.03 * Math.sin(i * 5), side * 0.15 * torn * (1 - 0.5 * Math.abs(x)));
    }
    strip.computeVertexNormals();
    super(heightAt, strip, new THREE.MeshStandardMaterial({ color: 0x141516, roughness: 0.95, side: THREE.DoubleSide }), 72);
  }

  override clear() {
    super.clear();
    this.left?.fill(1);
    this.burst?.fill(false);
  }

  /** @returns the wheels whose tyre burst since the last call */
  shed(car: Vehicle) {
    const fresh: number[] = [];
    car.wheels.forEach((w, i) => {
      const { punctured, carcass, lost } = car.damage.wheels[i];
      if (!punctured) {
        this.left[i] = 1;
        this.burst[i] = false;
        return;
      }
      const hub = car.hubPosition(w).applyQuaternion(car.orientation).add(car.position);
      const strip = (size: number, violence: number) => {
        // Off the top or the back of the wheel, carried on by its speed
        const v = car.velocity.clone().multiplyScalar(0.55 + about(0.5));
        const out = new THREE.Vector3(w.side * (0.5 + Math.random()), 0.6 + Math.random() * 1.6, about(2)).multiplyScalar(violence);
        this.launch(new THREE.Vector3(about(0.2), about(0.4), about(0.4)).add(hub), v.add(out.applyQuaternion(car.orientation)), 22, size);
      };
      if (!this.burst[i]) {
        this.burst[i] = true;
        fresh.push(i);
        for (let k = 0; k < 7; k++) strip(0.12 + Math.random() * 0.2, 2.2);
      }
      if (!lost && this.left[i] - carcass > 0.08) {
        this.left[i] = carcass;
        strip(0.25 + Math.random() * 0.3, 1.5);
      }
    });
    return fresh;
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

  /** The air and dust that leave a bursting tyre */
  puff(at: THREE.Vector3, carVelocity: THREE.Vector3) {
    for (let i = 0; i < 6; i++) this.emit(at, carVelocity.clone().multiplyScalar(0.3).add(new THREE.Vector3(about(4), Math.random() * 1.2, about(4))), 0.45);
  }

  private emit(at: THREE.Vector3, v: THREE.Vector3, shade: number) {
    const p = this.puffs[this.next];
    this.next = (this.next + 1) % this.puffs.length;
    p.sprite.position.copy(at);
    p.v.copy(v);
    p.age = 0;
    p.sprite.material.color.setScalar(shade);
  }

  update(car: Vehicle, dt: number) {
    const d = car.damage;
    const steaming = d.leak > 0.05 && d.coolant > 0 ? 0.3 + d.leak : 0;
    const smoking = d.temperature > 118 || (d.engine <= 0 && d.temperature > 60) ? 0.7 : 0;
    const rate = Math.max(steaming, smoking) * 16;
    this.due += rate * dt;
    while (this.due >= 1) {
      this.due--;
      const nose = car.bodywork.offsetNear(new THREE.Vector3(0, 0.3, 1.9), 0.5).z;
      this.emit(
        new THREE.Vector3(about(0.8), 0.34, 1.75 + nose).applyQuaternion(car.orientation).add(car.position),
        car.velocity.clone().multiplyScalar(0.25).add(new THREE.Vector3(about(1), 1.1 + Math.random() * 0.5, about(1))),
        smoking ? 0.16 : 0.95,
      );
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
