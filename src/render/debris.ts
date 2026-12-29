import * as THREE from 'three';
import { createGroundSample, type Ground } from '../physics/ground';
import { Obstacle, type ObstacleSet } from '../physics/obstacles';
import { clamp } from '../physics/util';
import type { Vehicle } from '../physics/vehicle';
import { lump } from '../world/breakage';

const about = (spread: number) => (Math.random() - 0.5) * spread;
const noise = (n: number) => Math.abs((Math.sin(n * 127.1) * 43758.5) % 1);

/** Mark only the modified sub-range dirty for GPU upload, coalescing cleanly if unflushed ranges pile up. */
function markDirtyRange(attr: THREE.BufferAttribute, start: number, count: number) {
  if (count <= 0) return;
  const ranges = attr.updateRanges;
  if (ranges.length >= 32) {
    let minStart = start;
    let maxEnd = start + count;
    for (let i = 0; i < ranges.length; i++) {
      const r = ranges[i];
      if (r.start < minStart) minStart = r.start;
      if (r.start + r.count > maxEnd) maxEnd = r.start + r.count;
    }
    ranges[0].start = minStart;
    ranges[0].count = maxEnd - minStart;
    ranges.length = 1;
  } else {
    attr.addUpdateRange(start, count);
  }
  attr.needsUpdate = true;
}

/** A broken piece of moulded panel: jagged outline, a curve to it, a real thickness and a rib on the back. About 1 across. */
function shard(seed: number) {
  const corners = 7 + (seed % 3);
  const long = 0.55 + 0.35 * noise(seed);
  const rim = Array.from({ length: corners }, (_, i) => {
    const a = ((i + 0.7 * noise(seed * 7 + i)) / corners) * Math.PI * 2;
    const r = 0.32 + 0.2 * noise(seed * 13 + i * 3);
    return [Math.cos(a) * r, Math.sin(a) * r * long];
  });
  const rings = [0, 0.5, 1];
  const bend = (x: number, z: number) => 0.42 * x * x + 0.12 * x * z;
  const thick = 0.05;
  const position: number[] = [];
  const color: number[] = [];
  const point = (x: number, y: number, z: number, shade: number) => {
    position.push(x, y, z);
    color.push(shade, shade, shade);
  };
  const face = (a: number[], b: number[], c: number[], shade: number) => [a, b, c].forEach((p) => point(p[0], p[1], p[2], shade));
  const on = (i: number, r: number, below: number) => {
    const [x, z] = rim[i % corners];
    return [x * r, bend(x * r, z * r) - below, z * r];
  };
  for (let i = 0; i < corners; i++) {
    for (let k = 1; k < rings.length; k++) {
      const [r, s] = [rings[k - 1], rings[k]];
      // Painted face up, bare plastic below
      face(on(i, r, 0), on(i + 1, s, 0), on(i, s, 0), 1);
      if (r) face(on(i, r, 0), on(i + 1, r, 0), on(i + 1, s, 0), 1);
      face(on(i, r, thick), on(i, s, thick), on(i + 1, s, thick), 0.09);
      if (r) face(on(i, r, thick), on(i + 1, s, thick), on(i + 1, r, thick), 0.09);
    }
    face(on(i, 1, 0), on(i + 1, 1, 0), on(i + 1, 1, thick), 0.16);
    face(on(i, 1, 0), on(i + 1, 1, thick), on(i, 1, thick), 0.16);
  }
  // Mounting rib
  const [w, h, t] = [0.24, 0.1, 0.025];
  const rib = new THREE.BoxGeometry(w * 2, h, t).toNonIndexed().attributes.position;
  for (let i = 0; i < rib.count; i++) point(rib.getX(i), bend(rib.getX(i), 0) - thick - h * 0.4 + rib.getY(i) * 0.9, rib.getZ(i), 0.09);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  g.computeVertexNormals();
  g.center();
  return g;
}

/** A strip of tread about 1 long, bent the way it sat on the tyre, with torn ends and blocks */
function strip() {
  const g = new THREE.BoxGeometry(1, 0.05, 0.34, 12, 1, 4).toNonIndexed();
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const torn = 0.72 + 0.4 * noise(Math.round(x * 12) + Math.sign(z) * 31) - 0.35 * Math.abs(x);
    const groove = y > 0 && Math.abs(Math.abs(z) - 0.085) < 0.01 ? 0.03 : 0;
    p.setXYZ(i, x, 0.3 * Math.cos(x * 2.3) + y - groove + 0.03 * noise(Math.round(x * 12)), z * torn);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(p.count * 3).fill(1), 3));
  g.computeVertexNormals();
  g.center();
  return g;
}

interface Bit {
  body: Obstacle;
  scale: number;
  others: Obstacle[];
  /** Steps it has hardly moved for */
  still: number;
}
const STEP = 1 / 240;

/** Copies of one shape, each a small rigid body like the panels that come off: it falls flat and lies still. One draw call. */
export class Pieces {
  readonly mesh: THREE.InstancedMesh;
  readonly bits: (Bit | undefined)[];
  private readonly size = new THREE.Vector3();
  private readonly maxInstances: number;
  private next = 0;
  private rigidCount = 0;
  private readonly matrix = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, max: number, shadows: boolean, extra = 0) {
    this.bits = Array.from({ length: max });
    this.maxInstances = max + extra;
    geometry.computeBoundingBox();
    geometry.boundingBox!.getSize(this.size).multiplyScalar(0.5);
    this.mesh = new THREE.InstancedMesh(geometry, material, this.maxInstances);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Made up front, so the shader is ready before the first crash
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.castShadow = shadows;
    this.mesh.receiveShadow = true;
    this.clear();
  }

  get count() {
    return this.rigidCount;
  }

  get capacity() {
    return this.maxInstances;
  }

  clear() {
    this.bits.fill(undefined);
    this.next = 0;
    this.rigidCount = 0;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.clearUpdateRanges();
    this.mesh.instanceColor?.clearUpdateRanges();
    this.mesh.visible = false;
  }

  launch(at: THREE.Vector3, v: THREE.Vector3, spin: number, scale: number, color: THREE.Color) {
    // A piece without a place would count every obstacle of the map as its neighbour, and never lie still
    if (!Number.isFinite(at.x + at.y + at.z + v.x + v.y + v.z)) return;
    const i = this.next;
    this.next = (i + 1) % this.bits.length;
    const body = new Obstacle({ kind: 'box', half: this.size.clone().multiplyScalar(scale) }, at, { mass: 0.2 });
    body.rotation.set(about(2), about(2), about(2), about(2) + 0.01).normalize();
    body.syncTransform();
    body.velocity.copy(v);
    body.spin.set(about(spin), about(spin), about(spin));
    body.airDrag = 0.05;
    body.awake = true;
    this.bits[i] = { body, scale, others: [], still: 0 };
    this.mesh.setMatrixAt(i, this.matrix.compose(body.position, body.rotation, this.scale.setScalar(scale)));
    markDirtyRange(this.mesh.instanceMatrix, i * 16, 16);
    this.mesh.setColorAt(i, color);
    markDirtyRange(this.mesh.instanceColor!, i * 3, 3);
    this.rigidCount = Math.max(this.rigidCount, i + 1);
    this.mesh.count = Math.max(this.mesh.count, this.rigidCount);
    this.mesh.visible = true;
  }

  /** @returns whether anything still moves */
  update(steps: number, search: boolean, ground: Ground, obstacles: ObstacleSet, car: Vehicle) {
    if (this.rigidCount === 0) return false;
    let minDirty = this.rigidCount;
    let maxDirty = -1;
    for (let i = 0; i < this.rigidCount; i++) {
      const bit = this.bits[i];
      if (!bit) continue;
      const { body, scale, others } = bit;
      if (car.speed > 1.5) sweep(body, car);
      if (!body.awake) continue;
      if (i < minDirty) minDirty = i;
      if (i > maxDirty) maxDirty = i;
      if (search) obstacles.nearInto(body.position.x, body.position.z, body.reach + 1.5, others);
      for (let s = 0; s < steps; s++) body.step(ground, others, STEP);
      if (!Number.isFinite(body.position.x + body.position.y + body.position.z)) {
        this.bits[i] = undefined;
        this.mesh.setMatrixAt(i, this.matrix.makeScale(0, 0, 0));
        continue;
      }
      // So light that they would tremble on their corners for long
      bit.still = body.velocity.lengthSq() < 0.09 && body.spin.lengthSq() < 16 ? bit.still + steps : 0;
      if (bit.still > 70) {
        body.velocity.set(0, 0, 0);
        body.spin.set(0, 0, 0);
        body.awake = false;
        bit.still = 0;
      }
      this.mesh.setMatrixAt(i, this.matrix.compose(body.position, body.rotation, this.scale.setScalar(scale)));
    }
    if (maxDirty >= minDirty) {
      markDirtyRange(this.mesh.instanceMatrix, minDirty * 16, (maxDirty - minDirty + 1) * 16);
      return true;
    }
    return false;
  }
}

/** Split along the grain: long, flat and pointed */
function splinter() {
  const g = new THREE.BoxGeometry(2, 0.14, 0.34, 3, 1, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const thin = Math.abs(x) > 0.9 ? (x > 0 ? 0.12 : 0.45) : 1;
    p.setXYZ(i, x + (p.getZ(i) > 0 ? 0.16 : 0), p.getY(i) * thin + 0.05 * Math.sin(x * 2.3), p.getZ(i) * thin + 0.05 * x);
  }
  return g;
}

/** Wheels flick the pieces they roll over, and the nose shoves the rest along */
function sweep(body: Obstacle, car: Vehicle) {
  if (body.position.distanceToSquared(car.position) > 9) return;
  for (const w of car.wheels) {
    if (!w.onGround || w.contact.distanceToSquared(body.position) > 0.035) continue;
    if (body.velocity.lengthSq() > 4) continue;
    body.velocity.copy(car.velocity).multiplyScalar(0.12 + 0.2 * Math.random());
    body.velocity.x += about(2);
    body.velocity.y += 0.8 + Math.random() * 1.4;
    body.velocity.z += about(2);
    body.spin.set(about(20), about(20), about(20));
    body.awake = true;
  }
}

const [BLUE, WHITE, BLACK, CLEAR, RED, NAVY, YELLOW, CRIMSON] = [0x0053a6, 0xf2f1ec, 0x1b1d20, 0xc9d3da, 0x9a1010, 0x0c1630, 0xfcd700, 0xdc143c].map((c) => new THREE.Color(c));
/** What breaks off at the nose, the tail and the flanks of a car of this colour */
const breaks = (paint: THREE.Color) => ({ nose: [paint, BLACK, paint, BLACK, CLEAR], tail: [paint, BLACK, paint, RED], flank: [paint, BLACK, paint] });
const BREAKS = {
  a110: breaks(BLUE),
  quattro: breaks(WHITE),
  rb19: { nose: [BLACK, NAVY, BLACK, YELLOW, BLACK, CRIMSON], tail: [BLACK, NAVY, BLACK], flank: [BLACK, NAVY, BLACK, NAVY, CRIMSON] },
};
/** Portuguese golden-ochre gravel clods and Minho granite stones */
const GRAVEL_COLORS = [0xc9a068, 0xb68b54, 0x8c683d, 0xa29c90, 0x706a60].map((c) => new THREE.Color(c));
/** Earthy loam and mossy olive turf clods torn up on grass slides */
const TURF_COLORS = [0x4c4428, 0x5c5130, 0x3b3520, 0x625a34, 0x453924].map((c) => new THREE.Color(c));

/** Dice still hanging together as they leave a car window */
export interface Flake {
  /** Middle, how it moves and turns: world axes, or those of the car (from its centre of gravity) for one that slides down inside */
  p: THREE.Vector3;
  v: THREE.Vector3;
  q: THREE.Quaternion;
  spin: THREE.Vector3;
  /** How a die lies in it, and how much longer than wide it is */
  lie: THREE.Quaternion;
  stretch: number;
  inside: boolean;
  /** Inside: which way it slides, and how far until the door has swallowed it */
  down: THREE.Vector3;
  /** Seconds until it comes apart in the air */
  life: number;
  /** Lowest point below the middle, m */
  reach: number;
}

/** Crumbs of tempered glass: too many and too small to be bodies, they fall, hop and lie. One draw call. */
class Dice {
  readonly mesh: THREE.InstancedMesh;
  private readonly p: Float32Array;
  private readonly v: Float32Array;
  /** Seconds left to move */
  private readonly live: Float32Array;
  private readonly sizes: Float32Array;
  /** The flake each is still part of, and for one that slides, how far it has to go */
  private readonly part: (Flake | undefined)[];
  private readonly sill: Float32Array;
  private readonly flakes = new Set<Flake>();
  private next = 0;
  private busy = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly at = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly shade = new THREE.Color(1, 1, 1);
  /** A slight lean of its own for each die, so that a flake glitters and has no rows */
  private readonly lean: THREE.Quaternion[] = Array.from({ length: 61 }, (_, i) => new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4 * (noise(i + 3) - 0.5), 1.5 * (noise(i + 71) - 0.5), 0.4 * (noise(i + 139) - 0.5))));

  constructor(private readonly max: number, private readonly heightAt: (x: number, z: number) => number) {
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.live = new Float32Array(max);
    this.sizes = new Float32Array(max);
    this.sill = new Float32Array(max);
    this.part = Array.from({ length: max });
    const g = new THREE.BoxGeometry(1, 0.55, 0.9);
    const c = g.attributes.position;
    for (let i = 0; i < c.count; i++) c.setX(i, c.getX(i) + 0.35 * c.getZ(i));
    g.computeVertexNormals();
    this.mesh = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ color: 0xb9d6d2, roughness: 0.08, metalness: 0.35, envMapIntensity: 1.8 }), max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, this.shade);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.clear();
  }

  clear() {
    this.live.fill(0);
    this.part.fill(undefined);
    this.flakes.clear();
    this.next = this.busy = 0;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.clearUpdateRanges();
    this.mesh.visible = false;
  }

  private take(at: THREE.Vector3, shade: number) {
    const i = this.next;
    this.mesh.setColorAt(i, this.shade.setScalar(shade));
    markDirtyRange(this.mesh.instanceColor!, i * 3, 3);
    this.next = (i + 1) % this.max;
    at.toArray(this.p, i * 3);
    this.part[i] = undefined;
    this.live[i] = 6;
    this.busy = 6;
    this.mesh.count = Math.max(this.mesh.count, i + 1);
    this.mesh.visible = true;
    this.mesh.frustumCulled = false;
    return i;
  }

  launch(at: THREE.Vector3, v: THREE.Vector3) {
    const i = this.take(at, 1);
    v.toArray(this.v, i * 3);
    this.sizes[i] = 0.009 + 0.009 * noise(i + 1);
  }

  /** One die of a flake. @param off from its middle. @param size of the die, m. @param sill how far it can slide */
  join(flake: Flake, off: THREE.Vector3, size: number, sill: number) {
    const i = this.take(off, 0.3 + 0.8 * Math.random());
    this.part[i] = flake;
    this.sizes[i] = size;
    this.sill[i] = sill;
    this.flakes.add(flake);
  }

  private fall(dt: number) {
    for (const f of this.flakes) {
      f.life -= dt;
      if (f.inside) {
        // Rubs along the rest and the frame
        f.v.addScaledVector(f.down, 7.5 * dt);
      } else {
        f.v.y -= 9.81 * dt;
        f.v.multiplyScalar(1 - 0.25 * dt);
        this.q.set(f.spin.x * dt * 0.5, f.spin.y * dt * 0.5, f.spin.z * dt * 0.5, 0).multiply(f.q);
        f.q.set(f.q.x + this.q.x, f.q.y + this.q.y, f.q.z + this.q.z, f.q.w + this.q.w).normalize();
        if (f.p.y - f.reach < this.heightAt(f.p.x, f.p.z)) f.life = 0;
      }
      f.p.addScaledVector(f.v, dt);
    }
  }

  update(dt: number, car: Vehicle) {
    if (this.busy <= 0) {
      if (!this.mesh.count) return;
      const { mesh } = this;
      if (!mesh.frustumCulled) {
        // All at rest: from now on they are only drawn when in view
        mesh.computeBoundingSphere();
        mesh.frustumCulled = true;
      }
      // From further away a die is far smaller than a dot
      mesh.visible = car.position.distanceTo(mesh.boundingSphere!.center) < mesh.boundingSphere!.radius + 120;
      return;
    }
    this.busy -= dt;
    const { p, v, live, sizes, part } = this;
    if (this.flakes.size) this.fall(dt);
    const count = this.mesh.count;
    let minDirty = count;
    let maxDirty = -1;
    for (let i = 0; i < count; i++) {
      if (live[i] <= 0) continue;
      if (i < minDirty) minDirty = i;
      if (i > maxDirty) maxDirty = i;
      const k = i * 3;
      const f = part[i];
      if (f) {
        this.at.set(p[k], p[k + 1], p[k + 2]).applyQuaternion(f.q);
        const size = sizes[i];
        if (f.inside) {
          this.at.add(f.p);
          if (f.v.lengthSq() / 15 > this.sill[i] || f.life <= 0) {
            live[i] = 0;
            part[i] = undefined;
            this.mesh.setMatrixAt(i, this.m.makeScale(0, 0, 0).setPosition(car.position));
            continue;
          }
          this.at.applyQuaternion(car.orientation).add(car.position);
          this.q.multiplyQuaternions(car.orientation, f.lie);
        } else if (f.life <= 0) {
          // Falls to pieces: each on its own from here
          const [x, y, z] = [this.at.x, this.at.y, this.at.z];
          const low = f.p.y - f.reach < this.heightAt(f.p.x, f.p.z) + 0.02;
          v[k] = f.v.x * (low ? 0.6 : 1) + f.spin.y * z - f.spin.z * y + about(low ? 1.6 : 0.5);
          v[k + 1] = low ? Math.random() * 1.1 : f.v.y + f.spin.z * x - f.spin.x * z + about(0.4);
          v[k + 2] = f.v.z * (low ? 0.6 : 1) + f.spin.x * y - f.spin.y * x + about(low ? 1.6 : 0.5);
          this.at.add(f.p).toArray(p, k);
          part[i] = undefined;
          sizes[i] = Math.min(sizes[i], 0.009 + 0.008 * Math.random());
          this.q.multiplyQuaternions(f.q, f.lie);
        } else {
          this.at.add(f.p);
          this.q.multiplyQuaternions(f.q, f.lie);
        }
        // A pane is only 4 mm thick
        this.mesh.setMatrixAt(i, this.m.compose(this.at, this.q.multiply(this.lean[i % 61]), this.s.set(size * 1.12, 0.0075, size * 1.24 * f.stretch)));
        continue;
      }
      live[i] -= dt;
      v[k + 1] -= 9.81 * dt;
      p[k] += v[k] * dt;
      p[k + 1] += v[k + 1] * dt;
      p[k + 2] += v[k + 2] * dt;
      const size = sizes[i];
      const floor = this.heightAt(p[k], p[k + 2]) + size * 0.3;
      if (p[k + 1] < floor) {
        p[k + 1] = floor;
        v[k] *= 0.55;
        v[k + 2] *= 0.55;
        v[k + 1] = Math.abs(v[k + 1]) > 0.6 ? -v[k + 1] * 0.28 : 0;
        if (v[k] * v[k] + v[k + 1] * v[k + 1] + v[k + 2] * v[k + 2] < 0.01) live[i] = 0;
      }
      const flying = live[i] > 0 ? p[k + 1] - floor : 0;
      this.q.setFromEuler(this.e.set(flying * 17, i * 2.4, flying * 11 + (i % 3 ? 0 : 1.57)));
      this.mesh.setMatrixAt(i, this.m.compose(this.at.set(p[k], p[k + 1], p[k + 2]), this.q, this.s.setScalar(size)));
    }
    for (const f of this.flakes) if (f.life <= 0) this.flakes.delete(f);
    if (maxDirty >= minDirty) {
      markDirtyRange(this.mesh.instanceMatrix, minDirty * 16, (maxDirty - minDirty + 1) * 16);
    } else {
      // Every glass crumb has settled early: stop scanning and uploading immediately!
      this.busy = 0;
    }
  }
}

/** Broken bits of bodywork from hard impacts, crumbs of glass and stone, and strips of tread from burst tyres. */
export class Debris {
  readonly group = new THREE.Group();
  /** Something is still falling */
  moving = false;
  private readonly shards: Pieces[];
  private readonly strips: Pieces;
  private readonly chips: Pieces;
  private readonly splinters: Pieces;
  private readonly dice: Dice;
  private readonly rubber = new THREE.Color(0x141516);
  private readonly crumbs: number;
  private readonly grit = new THREE.Color();
  private given = 0;
  private calm = 0;
  private clock = 0;
  private sinceSearch = 0;
  private readonly left = [1, 1, 1, 1];
  private readonly flat = [false, false, false, false];
  private readonly fresh: number[] = [];
  private readonly pos = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private readonly out = new THREE.Vector3();
  private readonly back = new THREE.Quaternion();
  private readonly groundScratch = createGroundSample();

  // Zero-GC ballistic gravel pebble & turf clod pool sharing `this.chips.mesh` (0 extra draw calls)
  private readonly gravelMax: number;
  private readonly gravelPos: Float32Array;
  private readonly gravelVel: Float32Array;
  private readonly gravelRot: Float32Array;
  private readonly gravelAngVel: Float32Array;
  private readonly gravelAge: Float32Array;
  private readonly gravelLife: Float32Array;
  private readonly gravelSize: Float32Array;
  private readonly gravelColor: Float32Array;
  private readonly gravelAspect: Float32Array;
  private readonly gravelFloor: Float32Array;
  private readonly gravelFloorX: Float32Array;
  private readonly gravelFloorZ: Float32Array;
  private readonly gravelDue = new Float32Array(4);
  private readonly shadows: boolean;
  private readonly fastHeight: (x: number, z: number) => number;
  private gravelNext = 0;
  private gravelActive = 0;
  private hadGravel = false;
  private readonly gravelAhead = new THREE.Vector3();
  private readonly gravelRight = new THREE.Vector3();
  private readonly gravelMat = new THREE.Matrix4();
  private readonly gravelQuat = new THREE.Quaternion();
  private readonly gravelEuler = new THREE.Euler();
  private readonly gravelScale = new THREE.Vector3();
  private readonly gravelAt = new THREE.Vector3();
  private readonly gravelTint = new THREE.Color();

  /** @param most pieces that a very hard crash breaks off */
  constructor(private readonly ground: Ground, private readonly obstacles: ObstacleSet, private readonly most: number, shadows: boolean, dice = 300) {
    this.shadows = shadows;
    const heightHelper = (ground as Ground & { heightAt?: (x: number, z: number) => number }).heightAt;
    this.fastHeight = heightHelper
      ? (x: number, z: number) => heightHelper.call(ground, x, z)
      : (x: number, z: number) => ground.sample(x, z, this.groundScratch).height;
    const plastic = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, side: THREE.DoubleSide });
    const tread = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide });
    this.gravelMax = Math.max(48, most * 4);
    this.gravelPos = new Float32Array(this.gravelMax * 3);
    this.gravelVel = new Float32Array(this.gravelMax * 3);
    this.gravelRot = new Float32Array(this.gravelMax * 3);
    this.gravelAngVel = new Float32Array(this.gravelMax * 3);
    this.gravelAge = new Float32Array(this.gravelMax);
    this.gravelLife = new Float32Array(this.gravelMax);
    this.gravelSize = new Float32Array(this.gravelMax);
    this.gravelColor = new Float32Array(this.gravelMax * 3);
    this.gravelAspect = new Float32Array(this.gravelMax * 3);
    this.gravelFloor = new Float32Array(this.gravelMax);
    this.gravelFloorX = new Float32Array(this.gravelMax);
    this.gravelFloorZ = new Float32Array(this.gravelMax);
    for (let i = 0; i < this.gravelMax; i++) {
      const k = i * 3;
      this.gravelAspect[k] = 0.85 + 0.35 * noise(i + 1);
      this.gravelAspect[k + 1] = 0.6 + 0.3 * noise(i + 13);
      this.gravelAspect[k + 2] = 0.85 + 0.35 * noise(i + 29);
    }
    this.shards = [1, 2, 3, 4].map((seed) => new Pieces(shard(seed), plastic, Math.max(4, Math.ceil(most * 0.75)), shadows));
    this.strips = new Pieces(strip(), tread, 48, shadows);
    // Start chips with castShadow=false until actual concrete wall crumble chunks exist (2–5 cm gravel pebbles are sub-texel!)
    this.chips = new Pieces(lump(7), new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true }), most * 3, false, this.gravelMax);
    this.splinters = new Pieces(splinter(), new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }), most * 2, shadows);
    this.dice = new Dice(dice * 4, this.fastHeight);
    this.crumbs = dice;
    this.group.add(...this.shards.map((s) => s.mesh), this.strips.mesh, this.chips.mesh, this.splinters.mesh, this.dice.mesh);
  }

  /** Number of flying gravel stones currently airborne / settling */
  get gravelCount() {
    return this.gravelActive;
  }

  clear() {
    for (let i = 0; i < this.shards.length; i++) this.shards[i].clear();
    this.strips.clear();
    this.chips.clear();
    this.chips.mesh.castShadow = false;
    this.splinters.clear();
    this.dice.clear();
    this.left.fill(1);
    this.flat.fill(false);
    this.gravelLife.fill(0);
    this.gravelAge.fill(0);
    this.gravelDue.fill(0);
    this.gravelNext = 0;
    this.gravelActive = 0;
    this.hadGravel = false;
    this.given = 0;
    this.moving = false;
  }

  /** Called for every frame of an impact: tops up to what its hardest moment is worth */
  crash(at: THREE.Vector3, car: Vehicle, strength: number) {
    this.calm = 0;
    const worth = Math.round(this.most * Math.max(0, strength - 0.18) / 0.82);
    const { pos, vel, out } = this;
    out.copy(at).sub(car.position).applyQuaternion(this.back.copy(car.orientation).conjugate());
    const { nose, tail, flank } = BREAKS[car.spec.bodyProfile ?? 'a110'];
    const colors = out.z > 1 ? nose : out.z < -1 ? tail : flank;
    for (; this.given < worth; this.given++) {
      const n = this.given;
      const wide = Math.abs(out.z) > 1 ? 1.3 : 0.4;
      pos.set(out.x * 0.6 + about(wide), Math.max(0.15, out.y + 0.45) - car.spec.cgHeight + about(0.3), out.z + about(1.7 - wide)).applyQuaternion(car.orientation).add(car.position);
      // Most keep some of the car's speed and drop near it; a few are thrown wide
      const hard = (0.5 + Math.random() ** 2 * 1.8) * (0.6 + strength);
      vel.set(about(3), 0.6 + Math.random() * 1.8, about(3)).multiplyScalar(hard).addScaledVector(car.velocity, 0.3 + 0.4 * Math.random());
      const size = 0.08 + 0.2 * Math.random() ** 1.5;
      this.shards[n % this.shards.length].launch(pos, vel, 26, size, colors[Math.floor(Math.random() * colors.length)]);
      // Carbon does not bend, it splits into slivers
      if (car.spec.bodyProfile === 'rb19') {
        for (let k = 0; k < 2; k++) {
          this.vel.multiplyScalar(0.8 + 0.5 * Math.random());
          this.splinters.launch(pos, this.vel, 26, 0.05 + 0.16 * Math.random() ** 2, this.grit.setHex(0x15171b).multiplyScalar(0.7 + 0.8 * Math.random()));
        }
      }
      this.moving = true;
    }
  }

  /** Bits of stone, or splinters of wood, spat out by a blow: more and larger ones as `size` goes from 0 to 1 */
  crumble(at: THREE.Vector3, v: THREE.Vector3, size: number, wood = false) {
    const n = Math.round(this.most * (0.12 + 1.1 * size));
    for (let i = 0; i < n; i++) {
      this.pos.set(at.x + about(0.9), at.y + about(0.7), at.z + about(0.9));
      this.pos.y = Math.max(this.pos.y, this.fastHeight(this.pos.x, this.pos.z) + 0.1);
      this.vel.set(about(5), Math.random() * 3, about(5)).multiplyScalar(0.4 + size).addScaledVector(v, 0.15 + 0.35 * Math.random());
      if (wood) this.splinters.launch(this.pos, this.vel, 24, 0.04 + 0.05 * size + 0.2 * size * Math.random() ** 2, this.grit.setHex(0xd2ac74).multiplyScalar(0.6 + 0.5 * Math.random()));
      else {
        this.chips.launch(this.pos, this.vel, 20, 0.018 + 0.03 * size + 0.13 * size * Math.random() ** 2, this.grit.setHex(0x9b958b).multiplyScalar(0.6 + 0.5 * Math.random()));
        this.chips.mesh.castShadow = this.shadows;
      }
    }
    this.moving = true;
  }

  /** Glass bursting around a point. `size` 0 to 1 */
  glass(at: THREE.Vector3, v: THREE.Vector3, size: number, wide = 0.25, tall = 0.25) {
    const n = Math.round(this.crumbs * 0.45 * size);
    for (let i = 0; i < n; i++) {
      this.pos.set(at.x + about(wide * 2), at.y + about(tall * 2), at.z + about(wide * 2));
      this.vel.set(about(3), about(2) + 0.5, about(3)).addScaledVector(v, 0.3 + 0.4 * Math.random());
      this.dice.launch(this.pos, this.vel);
    }
  }

  /** One crumb of a car window */
  crumb(at: THREE.Vector3, v: THREE.Vector3) {
    this.dice.launch(at, v);
  }

  /** One die of a flake from a car window */
  joinFlake(flake: Flake, off: THREE.Vector3, size: number, sill: number) {
    this.dice.join(flake, off, size, sill);
  }

  private tear(car: Vehicle, i: number, size: number, violence: number) {
    const { pos, vel, out } = this;
    const w = car.wheels[i];
    car.hubPosition(w, pos).applyQuaternion(car.orientation).add(car.position);
    pos.x += about(0.2);
    pos.y += about(0.3);
    pos.z += about(0.3);
    out.set(w.side * (0.5 + Math.random()), 0.6 + Math.random() * 1.6, about(2)).multiplyScalar(violence).applyQuaternion(car.orientation);
    vel.copy(car.velocity).multiplyScalar(0.55 + about(0.5)).add(out);
    this.strips.launch(pos, vel, 24, size, this.rubber);
    this.moving = true;
  }

  /** @returns the wheels whose tyre burst since the last call (the same list every time) */
  shed(car: Vehicle) {
    this.fresh.length = 0;
    for (let i = 0; i < 4; i++) {
      const harm = car.damage.wheels[i];
      if (!harm.punctured) {
        this.left[i] = 1;
        this.flat[i] = false;
        continue;
      }
      if (!this.flat[i]) {
        this.flat[i] = true;
        this.fresh.push(i);
        for (let k = 0; k < 4; k++) this.tear(car, i, 0.14 + Math.random() * 0.16, 2.2);
      }
      if (!harm.lost && this.left[i] - harm.carcass > 0.08) {
        this.left[i] = harm.carcass;
        this.tear(car, i, 0.28 + Math.random() * 0.3, 1.5);
      }
    }
    return this.fresh;
  }

  /** Kick up tumbling ochre/granite gravel pebbles and turf clods arcing backward off slipping tires (0 allocations, 0 extra draw calls) */
  gravel(car: Vehicle, dt: number) {
    if (dt <= 0) return;
    const dirtSpray = car.gravelSpray > 0.10 ? clamp((car.gravelSpray - 0.10) / 0.90, 0, 1) : 0;
    const { gravelAhead: ahead, gravelRight: right, pos, vel } = this;
    const scaleRate = this.gravelMax / 120;
    const awd = car.spec.drive === 'awd';
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      const harm = car.damage.wheels[i];
      if (!w.onGround || harm.lost || (harm.punctured && harm.carcass === 0)) continue;
      const isDirt = w.groundKind === 'dirt';
      const isGrass = !isDirt && (w.groundKind === 'grass' || w.surface === 'grass');
      if (!isDirt && !isGrass) continue;
      ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
      right.set(w.side, 0, 0).applyQuaternion(car.orientation);
      const spinDelta = car.wheelSpeed(i) * w.tire.radius - car.velocity.dot(ahead);
      const wheelSlip = Math.abs(spinDelta);
      const slide = w.tire.slideSpeed;
      // High-slip dirt or grass ejects crisp stones / turf clods; gentle rolling stays clean
      const localSpray = isDirt
        ? Math.max(dirtSpray, clamp((slide + wheelSlip * 0.65 - 2.2) / 6.5, 0, 1))
        : clamp((slide + wheelSlip * 0.7 - 2.5) / 6.5, 0, 0.85);
      if (localSpray <= 0.04) continue;
      const slipFactor = clamp((slide + wheelSlip * 0.72) / 6.8, 0.28, 1.55);
      const axleBias = i >= 2 ? 1.3 : awd ? 0.92 : 0.72;
      // Wet earth holds loose stones slightly tighter and darkens those flung loose
      const surfaceRate = isDirt ? (11 + 40 * localSpray) : (7 + 24 * localSpray);
      const rate = surfaceRate * slipFactor * axleBias * scaleRate * (1 - 0.68 * car.wet);
      this.gravelDue[i] = Math.min(this.gravelDue[i] + rate * dt, 5);
      const spinDir = spinDelta < -1.2 ? -1 : 1;
      for (; this.gravelDue[i] >= 1; this.gravelDue[i]--) {
        const slot = this.gravelNext;
        this.gravelNext = (slot + 1) % this.gravelMax;
        if (this.gravelAge[slot] >= this.gravelLife[slot]) this.gravelActive++;
        // Launch from the rear tread exit patch with natural contact scatter
        pos.copy(w.contact)
          .addScaledVector(ahead, (-0.20 - Math.random() * 0.16) * spinDir)
          .addScaledVector(right, about(0.22) + w.side * 0.04);
        pos.y += 0.04 + Math.random() * 0.09;
        // Parabolic arc: small pebbles fly higher & faster, heavier clods arc lower and tumble heavily
        const pebbleClass = Math.random();
        const isClod = isGrass || pebbleClass > 0.72;
        const speedMul = isClod ? 0.78 : 1.12;
        const backSpeed = (3.4 + (6.0 + 3.8 * Math.random()) * localSpray * Math.min(1.25, slipFactor)) * speedMul * spinDir;
        const upSpeed = (1.7 + (2.8 + 2.1 * Math.random()) * localSpray) * (isClod ? 0.85 : 1.08);
        const sideKick = about(2.1) + w.side * (0.45 + 1.45 * localSpray * Math.random());
        vel.copy(car.velocity).multiplyScalar(0.22).addScaledVector(ahead, -backSpeed).addScaledVector(right, sideKick);
        vel.y += upSpeed;
        const k = slot * 3;
        this.gravelPos[k] = pos.x;
        this.gravelPos[k + 1] = pos.y;
        this.gravelPos[k + 2] = pos.z;
        this.gravelVel[k] = vel.x;
        this.gravelVel[k + 1] = vel.y;
        this.gravelVel[k + 2] = vel.z;
        this.gravelRot[k] = Math.random() * 6.283;
        this.gravelRot[k + 1] = Math.random() * 6.283;
        this.gravelRot[k + 2] = Math.random() * 6.283;
        const tumble = (isClod ? 9 : 15) + 22 * Math.random();
        this.gravelAngVel[k] = about(tumble);
        this.gravelAngVel[k + 1] = about(tumble);
        this.gravelAngVel[k + 2] = about(tumble);
        this.gravelAge[slot] = 0;
        this.gravelLife[slot] = 0.50 + 0.60 * Math.random();
        const baseSize = isClod ? 0.032 + 0.024 * Math.random() : 0.020 + 0.020 * Math.random();
        this.gravelSize[slot] = baseSize * (1 - 0.35 * car.wet);
        this.gravelFloor[slot] = w.contact.y;
        this.gravelFloorX[slot] = pos.x;
        this.gravelFloorZ[slot] = pos.z;
        const palette = isDirt ? GRAVEL_COLORS : TURF_COLORS;
        const c = palette[Math.floor(Math.random() * palette.length)];
        const shade = (0.82 + 0.34 * Math.random()) * (1 - 0.56 * car.wet);
        this.gravelColor[k] = c.r * shade;
        this.gravelColor[k + 1] = c.g * shade;
        this.gravelColor[k + 2] = c.b * shade;
        this.hadGravel = true;
      }
    }
  }

  private updateGravel(dt: number) {
    if (this.gravelActive === 0 && !this.hadGravel) return;
    const {
      gravelPos: p, gravelVel: v, gravelRot: rot, gravelAngVel: ang, gravelAge: age, gravelLife: life,
      gravelSize: size, gravelColor: col, gravelAspect: aspect,
      gravelMat, gravelQuat, gravelEuler, gravelScale, gravelAt, gravelTint,
    } = this;
    const mesh = this.chips.mesh;
    const cap = this.chips.capacity;
    const base = this.chips.count;
    let outIdx = base;
    let alive = 0;
    const airDrag = Math.exp(-0.42 * dt);
    for (let i = 0; i < this.gravelMax; i++) {
      const maxLife = life[i];
      if (maxLife <= 0 || age[i] >= maxLife) continue;
      const a = age[i] + dt;
      age[i] = a;
      if (a >= maxLife) {
        life[i] = 0;
        continue;
      }
      const k = i * 3;
      v[k] *= airDrag;
      v[k + 1] = v[k + 1] * airDrag - 9.81 * dt;
      v[k + 2] *= airDrag;
      p[k] += v[k] * dt;
      p[k + 1] += v[k + 1] * dt;
      p[k + 2] += v[k + 2] * dt;
      rot[k] += ang[k] * dt;
      rot[k + 1] += ang[k + 1] * dt;
      rot[k + 2] += ang[k + 2] * dt;
      const s = size[i];
      // Only re-sample terrain height when pebble approaches its cached ground plane (or travelled far horizontally),
      // cutting per-pebble ground queries by ~10x while preserving exact bounces on sloped Fafe hills!
      const dx = p[k] - this.gravelFloorX[i];
      const dz = p[k + 2] - this.gravelFloorZ[i];
      const movedSq = dx * dx + dz * dz;
      const clearance = p[k + 1] - (this.gravelFloor[i] + s * 0.4);
      if (movedSq > 0.04 && (clearance < 0.22 || (movedSq > 0.36 && clearance * clearance < movedSq * 0.30 + 0.09))) {
        this.gravelFloor[i] = this.fastHeight(p[k], p[k + 2]);
        this.gravelFloorX[i] = p[k];
        this.gravelFloorZ[i] = p[k + 2];
      }
      const floor = this.gravelFloor[i] + s * 0.4;
      if (p[k + 1] < floor) {
        p[k + 1] = floor;
        const hitSpeed = -v[k + 1];
        v[k] *= 0.60;
        v[k + 2] *= 0.60;
        if (hitSpeed > 0.55) {
          v[k + 1] = hitSpeed * 0.34;
          // Crisp tumbling kick on ground skip
          ang[k] = ang[k] * 0.65 + (v[k + 2] * 3.5);
          ang[k + 1] *= 0.72;
          ang[k + 2] = ang[k + 2] * 0.65 - (v[k] * 3.5);
        } else {
          v[k + 1] = 0;
          ang[k] *= 0.45;
          ang[k + 1] *= 0.45;
          ang[k + 2] *= 0.45;
        }
      }
      alive++;
      if (outIdx < cap) {
        const t = a / maxLife;
        const shrink = t > 0.8 ? (1 - t) * 5 : 1;
        const r = s * shrink;
        gravelEuler.set(rot[k], rot[k + 1], rot[k + 2]);
        gravelQuat.setFromEuler(gravelEuler);
        gravelAt.set(p[k], p[k + 1], p[k + 2]);
        gravelScale.set(r * aspect[k], r * aspect[k + 1], r * aspect[k + 2]);
        mesh.setMatrixAt(outIdx, gravelMat.compose(gravelAt, gravelQuat, gravelScale));
        gravelTint.setRGB(col[k], col[k + 1], col[k + 2]);
        mesh.setColorAt(outIdx, gravelTint);
        outIdx++;
      }
    }
    this.gravelActive = alive;
    this.hadGravel = alive > 0;
    mesh.count = outIdx;
    mesh.visible = outIdx > 0;
    const written = outIdx - base;
    if (written > 0) {
      markDirtyRange(mesh.instanceMatrix, base * 16, written * 16);
      markDirtyRange(mesh.instanceColor!, base * 3, written * 3);
    }
  }

  update(car: Vehicle, dt: number) {
    if ((this.calm += dt) > 0.6) this.given = 0;
    this.clock += dt;
    const steps = Math.min(Math.floor(this.clock / STEP), 12);
    this.clock = Math.min(this.clock - steps * STEP, STEP);
    const search = (this.sinceSearch += dt) > 0.08 || this.calm < 0.05;
    if (search) this.sinceSearch = 0;
    this.moving = false;
    for (const p of this.shards) if (p.update(steps, search, this.ground, this.obstacles, car)) this.moving = true;
    this.dice.update(dt, car);
    if (this.chips.update(steps, search, this.ground, this.obstacles, car)) this.moving = true;
    this.updateGravel(dt);
    if (this.splinters.update(steps, search, this.ground, this.obstacles, car)) this.moving = true;
    if (this.strips.update(steps, search, this.ground, this.obstacles, car)) this.moving = true;
  }
}

/** Glowing streaks from metal on stone: gone within a second. */
export class Sparks {
  readonly mesh: THREE.InstancedMesh;
  private readonly bits: { p: THREE.Vector3; v: THREE.Vector3; age: number; life: number }[];
  private next = 0;
  private active = false;
  private readonly matrix = new THREE.Matrix4();
  private readonly turn = new THREE.Quaternion();
  private readonly size = new THREE.Vector3();
  private readonly way = new THREE.Vector3();
  private readonly along = new THREE.Vector3(0, 0, 1);

  constructor(private readonly heightAt: (x: number, z: number) => number, private readonly max: number) {
    this.bits = Array.from({ length: max }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), age: 1, life: 0 }));
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 5.5, 1.3) }), max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.clear();
  }

  clear() {
    for (let i = 0; i < this.bits.length; i++) this.bits[i].life = 0;
    this.active = false;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.clearUpdateRanges();
    this.mesh.visible = false;
  }

  emit(at: THREE.Vector3, v: THREE.Vector3, spread: number) {
    const b = this.bits[this.next];
    this.next = (this.next + 1) % this.max;
    b.p.copy(at);
    b.v.set(v.x + about(spread), v.y + 0.6 + Math.random() * spread * 0.6, v.z + about(spread));
    b.age = 0;
    b.life = 0.25 + Math.random() * 0.6;
    this.active = true;
  }

  crash(at: THREE.Vector3, car: Vehicle, strength: number) {
    this.way.copy(car.velocity).multiplyScalar(0.4);
    for (let i = 0; i < strength * 5; i++) this.emit(at, this.way, 9);
  }

  /** Bare hubs and rims dragging over the road */
  scrape(car: Vehicle, dt: number) {
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      if (w.scrape < 3) continue;
      this.way.copy(car.velocity).multiplyScalar(0.65);
      for (let n = dt * Math.min(w.scrape * 7, 130); n > Math.random(); n--) this.emit(w.contact, this.way, 2.6);
    }
  }

  update(dt: number) {
    if (!this.active) return;
    let n = 0;
    for (let i = 0; i < this.bits.length; i++) {
      const b = this.bits[i];
      if (b.age >= b.life) continue;
      b.age += dt;
      b.v.y -= 9.81 * dt;
      b.p.addScaledVector(b.v, dt);
      const floor = this.heightAt(b.p.x, b.p.z) + 0.004;
      if (b.p.y < floor) {
        b.p.y = floor;
        b.v.set(b.v.x * 0.7, Math.abs(b.v.y) * 0.35, b.v.z * 0.7);
      }
      const speed = b.v.length();
      const fade = Math.max(0, 1 - b.age / b.life);
      this.turn.setFromUnitVectors(this.along, this.way.copy(b.v).divideScalar(speed || 1));
      this.size.set(0.005 * fade + 0.001, 0.005 * fade + 0.001, 0.01 + speed * 0.018 * fade);
      this.mesh.setMatrixAt(n++, this.matrix.compose(b.p, this.turn, this.size));
    }
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    if (n > 0) {
      markDirtyRange(this.mesh.instanceMatrix, 0, n * 16);
    } else {
      this.active = false;
    }
  }
}
