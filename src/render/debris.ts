import * as THREE from 'three';
import { createGroundSample, type Ground } from '../physics/ground';
import { Obstacle, type ObstacleSet } from '../physics/obstacles';
import { clamp } from '../physics/util';
import type { Vehicle } from '../physics/vehicle';
import { lump } from '../world/breakage';
import { Ballistic, LUMP, SOD, STONE } from './ballistic';
import { createSoil, soilAt } from './soil';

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
  private next = 0;
  private rigidCount = 0;
  private readonly matrix = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, max: number, shadows: boolean) {
    this.bits = Array.from({ length: max });
    geometry.computeBoundingBox();
    geometry.boundingBox!.getSize(this.size).multiplyScalar(0.5);
    this.mesh = new THREE.InstancedMesh(geometry, material, max);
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

  /** Stones, sods and lumps of mud torn loose by the tyres */
  private readonly stones: Ballistic;
  private readonly gravelDue = new Float32Array(4);
  private readonly shadows: boolean;
  private readonly fastHeight: (x: number, z: number) => number;
  private readonly gravelAhead = new THREE.Vector3();
  private readonly gravelRight = new THREE.Vector3();
  private readonly soil = createSoil();

  /** @param most pieces that a very hard crash breaks off */
  constructor(private readonly ground: Ground, private readonly obstacles: ObstacleSet, private readonly most: number, shadows: boolean, dice = 300) {
    this.shadows = shadows;
    const heightHelper = (ground as Ground & { heightAt?: (x: number, z: number) => number }).heightAt;
    this.fastHeight = heightHelper
      ? (x: number, z: number) => heightHelper.call(ground, x, z)
      : (x: number, z: number) => ground.sample(x, z, this.groundScratch).height;
    const plastic = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, side: THREE.DoubleSide });
    const tread = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide });
    this.stones = new Ballistic(most >= 30 ? 4096 : 64 * most, this.fastHeight, 'stones', shadows);
    this.shards = [1, 2, 3, 4].map((seed) => new Pieces(shard(seed), plastic, Math.max(4, Math.ceil(most * 0.75)), shadows));
    this.strips = new Pieces(strip(), tread, 48, shadows);
    // No shadows until there are lumps of masonry large enough to throw one
    this.chips = new Pieces(lump(7), new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true }), most * 3, false);
    this.splinters = new Pieces(splinter(), new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }), most * 2, shadows);
    this.dice = new Dice(dice * 4, this.fastHeight);
    this.crumbs = dice;
    this.group.add(...this.shards.map((s) => s.mesh), this.strips.mesh, this.chips.mesh, this.splinters.mesh, this.dice.mesh, this.stones.group);
  }

  /** Stones, sods and lumps in the air */
  get gravelCount() {
    return this.stones.airborne;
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
    this.gravelDue.fill(0);
    this.stones.clear();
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

  /**
   * What the tyres tear loose. The tread carries it round from under the wheel and lets go somewhere behind: how fast and how
   * steeply it leaves follows from how fast the tread itself moves there. A locked wheel ploughs, and shoves it ahead instead.
   */
  gravel(car: Vehicle, dt: number) {
    if (dt <= 0) return;
    const { gravelAhead: ahead, gravelRight: right, pos, vel, soil, stones } = this;
    const plenty = stones.max / 4096;
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      const harm = car.damage.wheels[i];
      if (!w.onGround || harm.lost || (harm.punctured && harm.carcass === 0)) continue;
      const isDirt = w.groundKind === 'dirt';
      if (!isDirt && w.groundKind !== 'grass' && w.surface !== 'grass') continue;
      ahead.set(Math.sin(w.steerAngle), 0, Math.cos(w.steerAngle)).applyQuaternion(car.orientation);
      right.set(w.side, 0, 0).applyQuaternion(car.orientation);
      const tread = car.wheelSpeed(i) * w.tire.radius;
      const slide = w.tire.slideSpeed;
      const press = clamp(w.load / 3400, 0.2, 1.5);
      // Tearing takes sliding and weight. Rolling only flicks up a stone now and then.
      const torn = clamp((slide - 1.1) / 7, 0, 1);
      const flicked = isDirt ? 0.05 * clamp((car.speed - 7) / 22, 0, 1) : 0;
      // On soft ground the physics know how much is torn up: about 0.012 m³/s under a wheel that digs in
      const dug = Math.min((w.soil?.thrown ?? 0) / 0.012, 1.3);
      const work = Math.max((torn * (0.35 + 0.65 * torn) + flicked) * press, dug);
      if (work <= 0.004) { this.gravelDue[i] = 0; continue; }
      soilAt(this.ground, w.contact.x, w.contact.z, isDirt ? 'dirt' : 'grass', Math.random(), soil);
      // Wet earth sticks together: fewer pieces, and larger ones
      const wet = car.wet;
      this.gravelDue[i] = Math.min(this.gravelDue[i] + (isDirt ? 280 : 170) * work * (1 - 0.45 * wet) * plenty * dt, 24);
      for (; this.gravelDue[i] >= 1; this.gravelDue[i]--) {
        const round = 0.1 + 0.95 * Math.random() ** 2.4;
        const grips = (0.3 + 0.55 * Math.random()) * (0.45 + 0.55 * Math.min(1, slide / 5));
        const { radius } = w.tire;
        const back = Math.sign(tread) || 1;
        const lump = Math.random() < (isDirt ? 0.55 * wet : 0.3 + 0.7 * wet - 0.8 * soil.sand);
        pos.copy(w.contact)
          .addScaledVector(ahead, -back * Math.sin(round) * radius * 0.96)
          .addScaledVector(right, about(w.axle.tire.width * 0.9));
        pos.y += 0.025 + radius * (1 - Math.cos(round));
        vel.copy(car.velocity).addScaledVector(ahead, -tread * Math.cos(round)).multiplyScalar(grips);
        const up = Math.min(Math.abs(tread) * Math.sin(round) * grips, 4) + (0.3 + 1.5 * Math.random() ** 1.5) * (0.35 + torn);
        // Most stays in line with the wheel, the rest squirts out from under its edge
        vel.addScaledVector(right, about(0.7 + 0.16 * Math.abs(tread)) + (Math.random() < 0.3 ? (0.6 + 2.2 * Math.random()) * torn : 0));
        vel.y += up;
        // Many small, few large
        const luck = Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(6.283 * Math.random());
        const size = lump
          ? clamp(0.021 * Math.exp(0.5 * luck), 0.008, 0.055) * (0.8 + 0.35 * wet)
          : clamp((soil.sand > 0.5 ? 0.0055 : 0.0105) * Math.exp(0.55 * luck), 0.0035, 0.034);
        soilAt(this.ground, w.contact.x, w.contact.z, isDirt ? 'dirt' : 'grass', lump ? 0.5 : Math.random(), soil);
        const shade = (0.7 + 0.5 * Math.random()) * (1 - 0.58 * wet) * (lump ? 0.8 : 1);
        const { r, g, b } = soil.colour;
        const kind = lump ? (wet > 0.35 ? LUMP : SOD) : STONE;
        stones.launch(pos, vel, size, 0.1 + 0.0024 / size, lump ? 0.08 : soil.sand > 0.5 ? 0.12 : 0.24 + 0.2 * Math.random(), 14 + 30 * Math.random(), r * shade, g * shade, b * shade, kind);
      }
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
    this.stones.update(dt);
    if (this.splinters.update(steps, search, this.ground, this.obstacles, car)) this.moving = true;
    if (this.strips.update(steps, search, this.ground, this.obstacles, car)) this.moving = true;
  }
}

/** Glowing streaks from metal on stone: gone within a second. */
export class Sparks {
  readonly mesh: THREE.Object3D;
  private readonly bits: Ballistic;
  private readonly way = new THREE.Vector3();
  private readonly at = new THREE.Vector3();
  private readonly v = new THREE.Vector3();

  constructor(heightAt: (x: number, z: number) => number, max: number) {
    // A shower of them costs next to nothing on the graphics card
    this.bits = new Ballistic(Math.min(512, max * 3), heightAt, 'sparks');
    this.mesh = this.bits.group;
  }

  get count() { return this.bits.airborne; }

  clear() { this.bits.clear(); }

  emit(at: THREE.Vector3, v: THREE.Vector3, spread: number) {
    this.v.set(v.x + about(spread), v.y + 0.6 + Math.random() * spread * 0.6, v.z + about(spread));
    this.bits.launch(this.at.copy(at), this.v, 0.0022 + 0.003 * Math.random() ** 2, 0.5 + 1.6 * Math.random(), 0.45, 0.22 + 0.75 * Math.random() ** 1.5, 1, 1, 1, STONE, false);
  }

  crash(at: THREE.Vector3, car: Vehicle, strength: number) {
    this.way.copy(car.velocity).multiplyScalar(0.4);
    for (let i = 0; i < strength * 9; i++) this.emit(at, this.way, 9);
  }

  /** Bare hubs and rims dragging over the road */
  scrape(car: Vehicle, dt: number) {
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      if (w.scrape < 3) continue;
      this.way.copy(car.velocity).multiplyScalar(0.65);
      for (let n = dt * Math.min(w.scrape * 14, 260); n > Math.random(); n--) this.emit(w.contact, this.way, 2.6);
    }
  }

  update(dt: number) { this.bits.update(dt); }
}
