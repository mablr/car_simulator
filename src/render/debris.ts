import * as THREE from 'three';
import { HASH_GLSL } from '../random';
import { createGroundSample, type Ground } from '../physics/ground';
import type { Obstacle, ObstacleSet } from '../physics/obstacles';
import { Rail } from '../physics/rail';
import { clamp } from '../physics/util';
import type { Blow, Vehicle } from '../physics/vehicle';
import { Ballistic, STONE } from './ballistic';
import type { Movers } from './movers';
import { CarShape, Contact, GROUND } from './carShape';
import { CLIMATE } from './climate';
import { Churn } from './churn';
import { ContactShade, UNDER } from './contactShade';
import { rebound } from './flight';
import { chunk, shard, sheet, sliver, type Shape } from './fracture';
import { Piece, Rigid, type Stuff } from './rigid';
import { chainOnBeforeCompile } from './shaders';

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

/** A strip of tread about 1 long, bent the way it sat on the tyre, with torn ends and blocks */
function strip(): Shape {
  const g = new THREE.BoxGeometry(1, 0.05, 0.34, 12, 1, 4).toNonIndexed();
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const torn = 0.72 + 0.4 * noise(Math.round(x * 12) + Math.sign(z) * 31) - 0.35 * Math.abs(x);
    const groove = y > 0 && Math.abs(Math.abs(z) - 0.085) < 0.01 ? 0.03 : 0;
    p.setXYZ(i, x, 0.3 * Math.cos(x * 2.3) + y - groove + 0.03 * noise(Math.round(x * 12)), z * torn);
  }
  white(g);
  g.computeVertexNormals();
  g.center();
  return { geometry: g, hull: sheet(g) };
}

/** What the pieces are made of */
const PANEL: Stuff = { density: 1500, bounce: 0.3, grip: 0.45, sheet: true };
const RUBBER: Stuff = { density: 1150, bounce: 0.5, grip: 0.9, sheet: true };
const CONCRETE: Stuff = { density: 2300, bounce: 0.22, grip: 0.7, brittle: true };
const WOOD: Stuff = { density: 520, bounce: 0.3, grip: 0.55 };
/** Straw pressed into slabs */
export const BALE: Stuff = { density: 110, bounce: 0.1, grip: 0.9 };

/** Copies of one shape, each a small solid body of its own that falls, tumbles and lies still. One draw call. */
export class Pieces {
  readonly mesh: THREE.InstancedMesh;
  /** The newest replaces the oldest. A place that has never been used is empty. */
  readonly bits: ({ body: Piece } | undefined)[];
  private readonly spare: { body: Piece }[];
  private next = 0;
  private live = 0;
  private readonly matrix = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();
  private readonly half = new THREE.Vector3();

  /** @param shade and from which place in it on these have their dark spots on the ground */
  constructor(private readonly shape: Shape, material: THREE.Material, max: number, shadows: boolean, private readonly stuff: Stuff, private readonly rigid: Rigid, private readonly shade?: ContactShade, private readonly from = 0) {
    this.bits = Array.from({ length: max });
    this.spare = Array.from({ length: max }, () => ({ body: new Piece() }));
    const { geometry, hull } = shape;
    for (const { body } of this.spare) rigid.add(body, hull.planes.length > 0);
    geometry.computeBoundingBox();
    geometry.boundingBox!.getSize(this.half).multiplyScalar(0.5);
    this.mesh = new THREE.InstancedMesh(geometry, material, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Made up front, so the shader is ready before the first crash
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.castShadow = shadows;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = UNDER + 1;
    this.clear();
  }

  get count() {
    return this.live;
  }

  clear() {
    this.bits.fill(undefined);
    for (const { body } of this.spare) body.used = body.awake = false;
    this.next = 0;
    this.live = 0;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.clearUpdateRanges();
    this.mesh.instanceColor?.clearUpdateRanges();
    this.mesh.visible = false;
  }

  /** @param scale from the way it is drawn: one number, or each way by itself. @returns whether there was room for it */
  launch(at: THREE.Vector3, v: THREE.Vector3, spin: number, scale: number | THREE.Vector3, color: THREE.Color) {
    // A piece without a place would count every obstacle of the map as its neighbour, and never lie still
    if (!Number.isFinite(at.x + at.y + at.z + v.x + v.y + v.z)) return false;
    const i = this.next;
    this.next = (i + 1) % this.bits.length;
    const { body } = this.spare[i];
    // Whatever lay on the one that goes falls down
    if (this.bits[i]) this.rigid.rouse(body.position, body.reach);
    this.bits[i] = this.spare[i];
    body.form(this.shape.hull, this.stuff, typeof scale === 'number' ? this.scale.setScalar(scale) : scale);
    body.position.copy(at);
    body.rotation.set(about(2), about(2), about(2), about(2) + 0.01).normalize();
    body.velocity.copy(v);
    body.spin.set(about(spin), about(spin), about(spin));
    body.used = body.awake = true;
    body.buried = body.crushed = body.soft = body.rests = false;
    body.still = body.rocks = body.sunk = 0;
    body.on = undefined;
    body.near.length = 0;
    this.mesh.setColorAt(i, color);
    markDirtyRange(this.mesh.instanceColor!, i * 3, 3);
    this.live = Math.max(this.live, i + 1);
    this.mesh.count = Math.max(this.mesh.count, this.live);
    this.mesh.visible = true;
    const room = this.rigid.settle(body);
    if (room) this.show(i);
    else {
      this.drop(i);
      this.next = i;
    }
    markDirtyRange(this.mesh.instanceMatrix, i * 16, 16);
    return room;
  }

  private drop(i: number) {
    const { body } = this.spare[i];
    body.used = body.awake = false;
    this.bits[i] = undefined;
    this.mesh.setMatrixAt(i, this.matrix.makeScale(0, 0, 0));
    this.shade?.hide(this.from + i);
  }

  private show(i: number) {
    const { body: o } = this.spare[i], { shade, from, half } = this;
    this.mesh.setMatrixAt(i, this.matrix.compose(o.position, o.rotation, o.scale));
    shade?.put(from + i, o.position, o.floor, o.up, o.rotation, this.scale.copy(half).multiply(o.scale), o.reach);
  }

  /** @param crush told of each that has been rolled over. @returns whether anything still moves */
  update(dt: number, search: boolean, crush?: (o: Piece) => void) {
    if (this.live === 0) return false;
    let minDirty = this.live;
    let maxDirty = -1;
    for (let i = 0; i < this.live; i++) {
      const { body } = this.spare[i];
      if (!body.used || !this.rigid.move(body, dt, search)) continue;
      if (i < minDirty) minDirty = i;
      if (i > maxDirty) maxDirty = i;
      if (body.buried || !Number.isFinite(body.position.x + body.position.y + body.position.z)) {
        this.drop(i);
        continue;
      }
      if (body.crushed) {
        body.crushed = false;
        crush?.(body);
        // What is left of it
        body.form(this.shape.hull, this.stuff, this.scale.copy(body.scale).multiplyScalar(0.5));
        body.awake = true;
      }
      this.show(i);
    }
    if (maxDirty < minDirty) return false;
    markDirtyRange(this.mesh.instanceMatrix, minDirty * 16, (maxDirty - minDirty + 1) * 16);
    return true;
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
/** The other Formula 1 cars differ in little but their paint */
const PAINTS: Record<string, [number, number]> = { w14: [0x111317, 0x00d2be], sf23: [0xdc0000, 0xffeb00], mcl60: [0xff8000, 0x47c7fc], amr23: [0x00594f, 0xcedc00] };
/** Shares of a power law: many small, few large, as things break. @param steep how many more there are of half the size, as a power of 2 */
const broken = (least: number, most: number, steep: number) => least * (1 - Math.random() * (1 - (least / most) ** steep)) ** (-1 / steep);
/** What it takes to break a litre out of concrete by hitting it, kJ, and the share of a blow by something as soft as a car that goes into that */
const TOUGH = 30, SPENT = 0.05;
/** Even the hardest of them leaves no piece longer than a hand is wide, m */
const HAND = 0.11;

const _from = new THREE.Vector3(), _to = new THREE.Vector3(), _speed = new THREE.Vector3();
const _meets = new Contact();
const _wall = new THREE.Vector3(), _on = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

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

/** What crumbs look like and how they hop: glass, or grit of stone, paint and carbon */
interface Crumb { geometry: THREE.BufferGeometry; material: THREE.Material; bounce: number; air: number }

/** Crumbs of tempered glass, and grit: too many and too small to be bodies, they fall, hop and lie. One draw call. */
class Crumbs {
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

  /** The car, which none may get into */
  shape?: CarShape;
  /** Lying on the car rather than on the ground, and gone as soon as that drives off */
  private readonly rides: Uint8Array;
  private riders = 0;

  /** What stands around, and those of it that are near any of them that still moves */
  private readonly around: Obstacle[] = [];
  private readonly walls: Obstacle[] = [];
  private sinceSearch = Infinity;
  /** Box around all that move: x and z from and to */
  private readonly box = [0, 0, 0, 0];

  constructor(private readonly max: number, private readonly heightAt: (x: number, z: number) => number, private readonly kind: Crumb, private readonly obstacles: ObstacleSet) {
    this.rides = new Uint8Array(max);
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.live = new Float32Array(max);
    this.sizes = new Float32Array(max);
    this.sill = new Float32Array(max);
    this.part = Array.from({ length: max });
    this.mesh = new THREE.InstancedMesh(kind.geometry, kind.material, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, this.shade);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.clear();
  }

  clear() {
    this.live.fill(0);
    this.rides.fill(0);
    this.riders = 0;
    this.part.fill(undefined);
    this.flakes.clear();
    this.next = this.busy = 0;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.clearUpdateRanges();
    this.mesh.visible = false;
  }

  private take(at: THREE.Vector3, shade: THREE.Color) {
    const i = this.next;
    this.mesh.setColorAt(i, shade);
    if (this.rides[i]) { this.rides[i] = 0; this.riders--; }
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

  launch(at: THREE.Vector3, v: THREE.Vector3, size = 0.009 + 0.009 * Math.random(), shade = this.shade.setScalar(1)) {
    if (!Number.isFinite(at.x + at.y + at.z + v.x + v.y + v.z)) return;
    if (this.free(at, size) === Infinity) return;
    const [x0, x1, z0, z1] = this.box;
    // The first of them, or somewhere else than the rest
    if (this.sinceSearch > 0.1 || at.x < x0 - 2 || at.x > x1 + 2 || at.z < z0 - 2 || at.z > z1 + 2) {
      if (this.busy <= 0) { this.box[0] = this.box[1] = at.x; this.box[2] = this.box[3] = at.z; }
      this.widen(at);
      this.search();
    } else this.widen(at);
    // Out of a wall as well, on the side the car is on
    if (this.walls.length && this.stop(at, this.shape ? this.shape.car.position : at, size)) {
      const deep = this.free(at, size);
      if (deep === Infinity || (deep > 0 && this.stop(at, at, size))) return;
    }
    const i = this.take(at, shade);
    v.toArray(this.v, i * 3);
    this.sizes[i] = size;
  }

  private widen({ x, z }: THREE.Vector3) {
    const { box } = this;
    if (x < box[0]) box[0] = x;
    if (x > box[1]) box[1] = x;
    if (z < box[2]) box[2] = z;
    if (z > box[3]) box[3] = z;
  }

  /** What they may run into before the next look. What can be pushed about is left out, and so are iron railings, light for their length: they fly between the bars. */
  private search() {
    const { box, around, walls } = this, x = (box[0] + box[1]) / 2, z = (box[2] + box[3]) / 2;
    if (!Number.isFinite(x + z)) return;
    this.obstacles.nearInto(x, z, Math.hypot(box[1] - x, box[3] - z) + 3, around);
    walls.length = 0;
    for (const o of around) if (!o.movable && !(o instanceof Rail && o.weight < 50 * o.hz)) walls.push(o);
    this.sinceSearch = 0;
  }

  /** Out of whatever stands there, back to the side that `from` is on. @returns whether it was in anything, and `_meets` which way that faces */
  private stop(at: THREE.Vector3, from: THREE.Vector3, size: number) {
    let hit = false;
    for (const o of this.walls) {
      if (o.broken || Math.abs(at.y - o.position.y) > o.reach) continue;
      const x = at.x - o.position.x, z = at.z - o.position.z;
      if (x * x + z * z > o.reach * o.reach) continue;
      const deep = o.probeFrom(at, from, _wall);
      if (deep <= 0) continue;
      at.addScaledVector(_wall, deep + size * 0.4);
      _meets.normal.copy(_wall);
      hit = true;
    }
    return hit;
  }

  /** The same on its way from `from`, however thin that wall is */
  private pass(from: THREE.Vector3, at: THREE.Vector3, size: number) {
    const x = at.x - from.x, y = at.y - from.y, z = at.z - from.z, steps = Math.min(8, Math.ceil(Math.sqrt(x * x + y * y + z * z) / 0.1));
    for (let k = 1; k < steps; k++) {
      _on.set(from.x + (x * k) / steps, from.y + (y * k) / steps, from.z + (z * k) / steps);
      if (this.stop(_on, from, size)) { at.copy(_on); return true; }
    }
    return this.stop(at, from, size);
  }

  /** Out of the car, from one part of it after the other. @returns how deep it was, or infinity if there is no way out */
  private free(at: THREE.Vector3, size: number) {
    const { shape } = this;
    let deep = 0;
    for (let i = 0; shape && i < 4; i++) {
      const d = shape.free(at, size);
      if (!d) return deep;
      deep = Math.max(deep, d);
    }
    return shape ? Infinity : 0;
  }

  /** One die of a flake. @param off from its middle. @param size of the die, m. @param sill how far it can slide */
  join(flake: Flake, off: THREE.Vector3, size: number, sill: number) {
    const i = this.take(off, this.shade.setScalar(0.3 + 0.8 * Math.random()));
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
    const stands = this.shape ? this.shape.stands : car.speed < 0.05;
    if (this.riders && !stands) {
      for (let i = 0; i < this.mesh.count; i++) if (this.rides[i]) { this.rides[i] = 0; this.live[i] = 6; }
      this.riders = 0;
      this.busy = 6;
      this.mesh.frustumCulled = false;
    }
    if (this.busy <= 0) {
      this.sinceSearch = Infinity;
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
    if ((this.sinceSearch += dt) > 0.1) this.search();
    const { box, walls } = this;
    box[0] = box[2] = Infinity;
    box[1] = box[3] = -Infinity;
    const count = this.mesh.count;
    let minDirty = count;
    let maxDirty = -1;
    const { shape } = this, reach = shape ? shape.reach + 0.5 + car.speed * dt : 0;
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
      const size = sizes[i], { bounce } = this.kind;
      _from.set(p[k], p[k + 1], p[k + 2]);
      _speed.set(v[k], v[k + 1], v[k + 2]);
      // The smaller, the sooner the air has stopped it
      _speed.multiplyScalar(1 / (1 + (this.kind.air / size) * _speed.length() * dt));
      _speed.y -= 9.81 * dt;
      _to.copy(_from).addScaledVector(_speed, dt);
      let held = false, lies = false;
      if (walls.length && this.pass(_from, _to, size)) {
        _meets.velocity.set(0, 0, 0);
        lies = rebound(_speed, _meets, bounce, 0.45) < 0.5 && _meets.normal.y > 0.6 && _speed.lengthSq() < 0.04;
      }
      this.widen(_to);
      let floor = this.heightAt(_to.x, _to.z) + size * 0.3;
      if (reach && _to.distanceToSquared(car.position) < reach * reach) {
        if (shape!.hit(_from, _to, -dt, 0, _meets, size * 0.4)) {
          _to.copy(_meets.point);
          if (stands) _meets.velocity.set(0, 0, 0);
          held = rebound(_speed, _meets, bounce, 0.45) < 0.5 && _meets.normal.y > 0.6;
        }
        // Pressed into the ground by the floor or a tyre, or shut in: nobody can see it there, and it does not come back out
        const deep = this.free(_to, size * 0.4);
        if (deep > 0 && (deep === Infinity || _to.y < floor - 0.004)) {
          live[i] = 0;
          _to.toArray(p, k);
          this.mesh.setMatrixAt(i, this.m.makeScale(0, 0, 0).setPosition(_to));
          continue;
        }
      }
      if (_to.y < floor) {
        _to.y = floor;
        _speed.x *= 0.55;
        _speed.z *= 0.55;
        _speed.y = Math.abs(_speed.y) > 0.6 ? -_speed.y * bounce : 0;
        if (_speed.lengthSq() < 0.01) live[i] = 0;
      } else if (lies && !held) {
        // On top of a wall, or on a ledge
        floor = _to.y;
        live[i] = 0;
      } else if (held) {
        // On the bonnet or in the footwell of a wreck it stays where it is
        floor = _to.y;
        if (stands && _speed.lengthSq() < 0.04) { live[i] = 0; this.rides[i] = 1; this.riders++; }
        else live[i] = Math.max(live[i], 0.5);
      }
      _to.toArray(p, k);
      _speed.toArray(v, k);
      const flying = live[i] > 0 ? p[k + 1] - floor : 0;
      this.q.setFromEuler(this.e.set(flying * 17, i * 2.4, flying * 11 + (i % 3 ? 0 : 1.57)));
      this.mesh.setMatrixAt(i, this.m.compose(this.at.set(p[k], p[k + 1], p[k + 2]), this.q, this.s.setScalar(size)));
    }
    for (const f of this.flakes) if (f.life <= 0) this.flakes.delete(f);
    if (maxDirty >= minDirty) {
      markDirtyRange(this.mesh.instanceMatrix, minDirty * 16, (maxDirty - minDirty + 1) * 16);
    } else {
      // Every crumb has settled early: stop scanning and uploading immediately!
      this.busy = 0;
    }
  }
}

/** Broken bits of bodywork from hard impacts, crumbs of glass and stone, and strips of tread from burst tyres. */
export class Debris {
  readonly group = new THREE.Group();
  /** Something is still falling */
  moving = false;
  private readonly rigid: Rigid;
  private readonly shards: Pieces[];
  private readonly strips: Pieces;
  /** Scales off the surface of concrete, and what comes from deeper in */
  private readonly chips: Pieces;
  private readonly lumps: Pieces;
  private readonly splinters: Pieces;
  private readonly dice: Crumbs;
  private readonly grit: Crumbs;
  private readonly shade: ContactShade;
  private breaks: typeof BREAKS.a110 | undefined;
  /** How fast the car was before it hit something */
  private readonly before = new THREE.Vector3();
  private readonly push = new THREE.Vector3();
  private readonly size = new THREE.Vector3();
  private readonly rubber = new THREE.Color(0x141516);
  private readonly crumbs: number;
  private readonly tint = new THREE.Color();
  private given = 0;
  private calm = 0;
  private sinceSearch = 0;
  private readonly left = [1, 1, 1, 1];
  private readonly flat = [false, false, false, false];
  private readonly fresh: number[] = [];
  private readonly pos = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private readonly out = new THREE.Vector3();
  private readonly back = new THREE.Quaternion();
  private readonly groundScratch = createGroundSample();

  /** Whatever the tyres tear out of the ground */
  readonly churn: Churn;
  private owed = 0;
  private readonly fastHeight: (x: number, z: number) => number;

  /** @param most pieces that a very hard crash breaks off */
  constructor(ground: Ground, obstacles: ObstacleSet, private readonly most: number, shadows: boolean, dice = 300) {
    const heightHelper = (ground as Ground & { heightAt?: (x: number, z: number) => number }).heightAt;
    this.fastHeight = heightHelper
      ? (x: number, z: number) => heightHelper.call(ground, x, z)
      : (x: number, z: number) => ground.sample(x, z, this.groundScratch).height;
    const plastic = scrap(0.4), tread = scrap(0.95), wood = scrap(0.9), stone = scrap(0.95), fresh = scrap(0.96, true);
    // The thinnest of them
    tread.shadowSide = THREE.DoubleSide;
    this.churn = new Churn(most >= 30 ? 4096 : 64 * most, ground, this.fastHeight, shadows, obstacles);
    const rigid = this.rigid = new Rigid(ground, obstacles);
    const each = Math.max(4, Math.ceil(most * 0.75));
    const shade = this.shade = new ContactShade(each * 4 + 48 + most * 5);
    let from = 0;
    const of = (shape: Shape, material: THREE.Material, max: number, stuff: Stuff) => new Pieces(shape, material, max, shadows, stuff, rigid, shade, (from += max) - max);
    // Two of plastic and sheet metal, two of carbon with its straight sharp breaks
    this.shards = [1, 2, 3, 4].map((seed) => of(shard(seed, seed < 3 ? 0.018 : 0.012, seed > 2), plastic, each, PANEL));
    this.strips = of(strip(), tread, 48, RUBBER);
    this.chips = of(chunk(7, 0.34), fresh, most * 2, CONCRETE);
    this.lumps = of(chunk(4), fresh, most, CONCRETE);
    this.splinters = of(sliver(3), wood, most * 2, WOOD);
    const die = new THREE.BoxGeometry(1, 0.55, 0.9), c = die.attributes.position;
    for (let i = 0; i < c.count; i++) c.setX(i, c.getX(i) + 0.35 * c.getZ(i));
    die.computeVertexNormals();
    this.dice = new Crumbs(dice * 4, this.fastHeight, { geometry: die, material: crumbGlass(), bounce: 0.28, air: 2e-4 }, obstacles);
    this.grit = new Crumbs(most * 20, this.fastHeight, { geometry: white(new THREE.TetrahedronGeometry(0.75).scale(1, 0.6, 0.8)), material: stone, bounce: 0.25, air: 2.4e-4 }, obstacles);
    this.crumbs = dice;
    this.group.add(...this.shards.map((s) => s.mesh), this.strips.mesh, this.chips.mesh, this.splinters.mesh, this.dice.mesh, this.churn.earth.group, this.lumps.mesh, this.grit.mesh, shade.mesh, this.churn.curtain.mesh);
  }

  /** The car that throws it all and that none of it may get into. Whoever hands it over keeps it up to date; without one this makes its own. */
  set shape(shape: CarShape) {
    this.rigid.shape = this.dice.shape = this.grit.shape = shape;
    this.churn.meet(shape);
    this.own = undefined;
    this.handed = true;
  }

  private own?: CarShape;
  private handed = false;
  private follow(car: Vehicle, dt: number) {
    if (!this.handed) {
      if (this.own?.car !== car) this.rigid.shape = this.dice.shape = this.grit.shape = this.own = new CarShape(car);
      this.own!.follow(car, dt);
    }
    return this.rigid.shape!;
  }

  /** @param id which car this is, where the paint does not follow from its body */
  dress(id: string) {
    const paint = PAINTS[id];
    if (!paint) return;
    const [main, trim] = paint.map((c) => new THREE.Color(c));
    this.breaks = { nose: [main, BLACK, BLACK, trim, main], tail: [main, BLACK, BLACK], flank: [main, BLACK, main, BLACK] };
  }

  /** What this camera does not see of the loose earth is not worked out as closely */
  watch(camera: THREE.PerspectiveCamera) { this.churn.earth.watch(camera); }

  /** Tell how each piece moves */
  tell(movers: Pick<Movers, 'own' | 'flock'>) {
    for (const { mesh } of [...this.shards, this.strips, this.chips, this.lumps, this.splinters, this.dice, this.grit]) movers.flock(mesh);
    this.churn.earth.tell(movers);
    this.churn.curtain.tell(movers);
  }

  /** What flies right beside the car would be seen in its paint as if it were as far away as the houses, and huge */
  get unmirrored(): THREE.Object3D[] { return [this.churn.earth.group, this.churn.curtain.mesh]; }

  /** Stones, sods and lumps in the air */
  get gravelCount() {
    return this.churn.earth.airborne;
  }

  clear() {
    for (let i = 0; i < this.shards.length; i++) this.shards[i].clear();
    this.strips.clear();
    this.chips.clear();
    this.lumps.clear();
    this.splinters.clear();
    this.dice.clear();
    this.grit.clear();
    this.shade.clear();
    this.left.fill(1);
    this.flat.fill(false);
    this.churn.clear();
    this.owed = 0;
    this.given = 0;
    this.moving = false;
  }

  /**
   * One crash that nobody sees, while the map loads: the browser compiles the solver when it first runs hot, and that would
   * otherwise be in the very pictures of the first real one.
   */
  rehearse(car: Vehicle) {
    const at = new THREE.Vector3(0, 0, 2.2).applyQuaternion(car.orientation).add(car.position), v = new THREE.Vector3(0, 1, 0);
    this.crash(at, car, 1);
    this.crumble(at, v, 0.8);
    this.crumble(at, v, 0.6, true);
    this.glass(at, v, 1);
    for (let i = 0; i < 25; i++) this.update(car, 1 / 60);
    this.clear();
    this.calm = 1;
  }

  /**
   * Called for every frame of an impact: tops up to what its hardest moment is worth. What is crushed is squeezed out sideways between
   * the car and what it hit; the rest goes on as fast as the car was going.
   */
  crash(at: THREE.Vector3, car: Vehicle, strength: number) {
    const shape = this.follow(car, 0);
    const worth = Math.round(this.most * Math.max(0, strength - 0.18) / 0.82);
    // Rubbing and settling break nothing, and the next real blow starts from how fast it is then
    if (worth > 0) this.calm = 0;
    if (this.given >= worth) return;
    const { pos, vel, out, push, tint } = this;
    out.copy(at).sub(car.position).applyQuaternion(this.back.copy(car.orientation).conjugate());
    const { nose, tail, flank } = this.breaks ?? BREAKS[car.spec.bodyProfile ?? 'a110'];
    const colors = out.z > 1 ? nose : out.z < -1 ? tail : flank;
    // What has stopped it so far says which way it was hit, and how hard
    push.copy(car.velocity).sub(this.before).setY(0);
    if (push.lengthSq() < 1) push.subVectors(car.position, at).setY(0).normalize().multiplyScalar(14 * strength);
    const hard = Math.min(push.length(), 30), carbon = car.spec.bodyProfile === 'rb19';
    push.normalize();
    const wide = Math.abs(out.z) > 1 ? 1.3 : 0.4;
    for (; this.given < worth; this.given++) {
      // Carbon shatters into small sharp pieces, plastic and sheet metal tear into larger ones
      const size = broken(0.05, carbon ? 0.12 + 0.16 * strength : 0.12 + 0.24 * strength, 1.6);
      this.size.set(size, size, size * (0.7 + 0.6 * Math.random()));
      const paint = colors[Math.floor(Math.random() * colors.length)];
      const kind = this.shards[carbon ? 2 + (this.given & 1) : this.given & 1];
      // Between car and wall there may be no room for it where it broke off: then beside that
      for (let tries = 0; tries < 5; tries++) {
        pos.set(out.x * 0.6 + about(wide), Math.max(0.15, out.y + 0.45) - car.spec.cgHeight + about(0.3), out.z + about(1.7 - wide)).applyQuaternion(car.orientation).add(car.position);
        shape.free(pos, 0.03);
        this.squeeze(pos, hard, 1);
        if (kind.launch(pos, vel, 20, this.size, paint)) break;
      }
      if (carbon) {
        for (let k = 0; k < 2; k++) {
          this.squeeze(pos, hard, 1.4);
          this.sliver(pos, 0.03 + 0.05 * Math.random() ** 2, 0.4, tint.setHex(0x15171b).multiplyScalar(0.7 + 0.8 * Math.random()));
        }
      }
      for (let k = carbon ? 9 : 5; k > 0; k--) {
        this.squeeze(pos, hard, 1.6);
        this.grit.launch(_to.copy(pos), vel, broken(0.004, 0.016, 2), tint.copy(k % 3 ? BLACK : paint).multiplyScalar(0.7 + 0.6 * Math.random()));
      }
      this.moving = true;
    }
  }

  /** Sets `vel` to how something leaves a place where the car is being crushed. @param light how much faster than a large piece */
  private squeeze(from: THREE.Vector3, hard: number, light: number) {
    const { vel, push, before } = this;
    // Out between the two surfaces, all round, and a little way back
    const a = Math.random() * 6.283, fast = hard * (0.06 + 0.3 * Math.random() ** 2) * light, c = Math.cos(a) * fast, s = Math.sin(a) * fast;
    vel.set(-push.z * c, s < 0 ? -s * 0.3 : s * 0.7, push.x * c).addScaledVector(push, hard * 0.12 * Math.random() * light);
    vel.x += about(1); vel.y += 0.6 * Math.random(); vel.z += about(1);
    vel.addScaledVector(this.rigid.shape!.velocityAt(from, _speed), 0.55).addScaledVector(before, 0.1 + 0.3 * Math.random());
  }

  /** One splinter. @param half its length, m. @param stout how thick it is for that */
  private sliver(at: THREE.Vector3, half: number, stout: number, color: THREE.Color) {
    this.splinters.launch(at, this.vel, 18, this.size.set(half, half * stout, half * stout * (0.7 + 0.6 * Math.random())), color);
  }

  /**
   * Bits of stone, or splinters of wood, that a blow has knocked out: `size` is the cube root of its energy in kJ, over 8.
   * Most of what comes off concrete is dust and grit; only the hardest blows take off a few scales as large as a hand.
   * @param v which way they go
   */
  crumble(at: THREE.Vector3, v: THREE.Vector3, size: number, wood = false) {
    const { pos, vel, out, tint, most } = this;
    const fast = v.length();
    if (fast > 0.01) out.copy(v).divideScalar(fast); else out.set(0, 1, 0);
    // Out in a wide cone, the small ones faster than the large ones
    const leave = (share: number, spread: number) => {
      pos.set(at.x + about(spread), at.y + about(spread), at.z + about(spread));
      pos.y = Math.max(pos.y, this.fastHeight(pos.x, pos.z) + 0.03);
      const lean = Math.random() ** 0.7 * 1.25, a = Math.random() * 6.283, s = Math.sin(lean);
      _to.set(Math.cos(a) * s, Math.sin(a) * s, 0);
      // Two ways across the one they mostly take
      _from.set(-out.z, 0, out.x);
      if (_from.lengthSq() < 1e-4) _from.set(1, 0, 0);
      _from.normalize();
      vel.copy(out).multiplyScalar(Math.cos(lean)).addScaledVector(_from, _to.x);
      _from.cross(out);
      vel.addScaledVector(_from, _to.y);
      vel.multiplyScalar((0.8 + 7 * size) * (0.35 + 0.65 * Math.random()) / share ** 0.35);
      if (vel.length() > 16) vel.setLength(16);
      vel.addScaledVector(v, 0.12 + 0.2 * Math.random());
    };
    if (wood) {
      for (let n = Math.round(most * (0.15 + 0.9 * size)); n > 0; n--) {
        const half = broken(0.015, 0.03 + 0.17 * size, 1.3);
        leave(half / (0.03 + 0.17 * size), 0.3 + 0.3 * size);
        // The longer, the thinner for their length
        this.sliver(pos, half, 0.35 + 0.9 * Math.exp(-half * 25), tint.setHex(0xd2ac74).multiplyScalar(0.6 + 0.5 * Math.random()));
      }
      for (let n = Math.round(most * 2 * size); n > 0; n--) {
        leave(0.1, 0.3);
        this.grit.launch(pos, vel, broken(0.004, 0.014, 2), tint.setHex(0xc9a26a).multiplyScalar(0.6 + 0.5 * Math.random()));
      }
      this.moving = true;
      return;
    }
    // The largest is a fifth of all that comes off; below that there are 6 times as many of half the size
    const litres = (SPENT * (8 * size) ** 3) / TOUGH;
    const largest = clamp(1.5 * Math.cbrt(0.2 * litres * 1e-3), 0.012, HAND);
    for (let n = Math.min(most * 1.5, Math.round((largest / 0.018) ** 2.6)), i = 0; i < n; i++) {
      const s = i ? broken(0.018, Math.max(largest, 0.019), 2.6) : largest;
      leave(s / largest, 0.06 + 0.3 * size);
      this.size.set(s, s * (0.8 + 0.4 * Math.random()), s * (0.7 + 0.5 * Math.random()));
      // The largest is always a scale off the surface
      (!i || Math.random() < 0.65 ? this.chips : this.lumps).launch(pos, vel, 14 / (0.4 + s * 20), this.size, tint.setHex(0xb3ada2).multiplyScalar(0.75 + 0.35 * Math.random()));
      this.moving = true;
    }
    for (let n = Math.min(most * 7, 4 + 260 * size ** 1.5) * (most < 30 ? 0.5 : 1); n > 0; n--) {
      leave(0.15, 0.05 + 0.25 * size);
      this.grit.launch(pos, vel, broken(0.003, 0.017, 2.6), tint.setHex(0xa8a297).multiplyScalar(0.7 + 0.45 * Math.random()));
    }
  }

  /** What a wheel has broken: half of it goes to grit */
  private readonly grind = (o: Piece) => {
    for (let n = Math.min(14, 3 + o.reach * 120); n > 0; n--) {
      this.vel.set(about(3), 1.2 * Math.random(), about(3)).addScaledVector(o.velocity, 0.3);
      this.pos.copy(o.position);
      this.pos.y = o.floor + 0.012;
      this.grit.launch(this.pos, this.vel, broken(0.003, 0.014, 2), this.tint.setHex(0xa8a297).multiplyScalar(0.7 + 0.45 * Math.random()));
    }
  };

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

  /** A strip of tread lets go where the wheel has carried it to, as fast as it goes there */
  private tear(car: Vehicle, i: number, size: number, violence: number) {
    const { pos, vel, out } = this, shape = this.follow(car, 0);
    const w = car.wheels[i];
    shape.tread(i, 0.5 + 2.2 * Math.random(), about(1.6), pos, vel);
    shape.velocityAt(pos, out);
    // Torn off, it has taken only part of that along
    vel.sub(out).multiplyScalar(0.3 + 0.5 * Math.random()).add(out);
    out.set(w.side * (0.4 + 1.2 * Math.random()), 0.3 + Math.random(), about(1.4)).multiplyScalar(violence).applyQuaternion(car.orientation);
    this.strips.launch(pos, vel.add(out), 18, size, this.rubber);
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

  /** What the tyres tear loose in this step: `update` throws it, once all that is in the air already has moved on */
  gravel(_car: Vehicle, dt: number) { this.owed = dt; }

  update(car: Vehicle, dt: number) {
    const { churn } = this;
    churn.update(car, dt);
    churn.throw(car, this.owed);
    churn.flush();
    this.owed = 0;
    if ((this.calm += dt) > 0.6) this.given = 0;
    if (this.calm > 0.25) this.before.copy(car.velocity);
    if (dt <= 0) return;
    this.follow(car, dt);
    const search = (this.sinceSearch += dt) > 0.08 || this.calm < 0.05;
    if (search) this.sinceSearch = 0;
    let moving = false;
    for (let i = 0; i < this.shards.length; i++) moving = this.shards[i].update(dt, search) || moving;
    moving = this.chips.update(dt, search, this.grind) || moving;
    moving = this.lumps.update(dt, search, this.grind) || moving;
    moving = this.splinters.update(dt, search) || moving;
    this.moving = this.strips.update(dt, search) || moving;
    this.dice.update(dt, car);
    this.grit.update(dt, car);
  }
}

/** A die of tempered glass: clear through its faces, bright along its broken edges, with the sky in it */
function crumbGlass() {
  const mat = new THREE.MeshStandardMaterial({ color: 0xd3e6e0, roughness: 0.08, metalness: 0.06, envMapIntensity: 1.8, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
  mat.defines = { ...mat.defines, USE_UV: '' };
  return chainOnBeforeCompile(mat, 'crumb-glass', (shader) => {
    // What it mirrors is added in full to what is seen through it
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', /* glsl */ `
vec2 toRim = abs( vUv - 0.5 ) * 2.0;
float rim = max( toRim.x, toRim.y ), soft = max( fwidth( vUv.x ), fwidth( vUv.y ) ) * 2.0;
// From afar the edges are all that is left of it
float body = mix( 0.1, 0.62, smoothstep( 0.74 - soft, 0.94 + soft, rim ) );
outgoingLight -= totalDiffuse * ( 1.0 - body );
diffuseColor.a = clamp( body + 0.8 * dot( totalSpecular, vec3( 0.25, 0.65, 0.1 ) ), 0.0, 1.0 );
#include <opaque_fragment>`);
  });
}

/** Everything three.js draws in the colours of its corners has to have some */
function white(g: THREE.BufferGeometry) {
  return g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
}

/**
 * All that flies about, from bodywork to grit: one program for the lot, as each has to be made while the map loads.
 * @param concrete freshly broken: grey-white cement with pebbles in it, no two alike, and no picture needed
 */
export function scrap(roughness: number, concrete = false) {
  return chainOnBeforeCompile(new THREE.MeshStandardMaterial({ vertexColors: true, roughness }), 'scrap', (shader) => {
    shader.uniforms.uConcrete = { value: concrete ? 1 : 0 };
    shader.vertexShader = `varying vec3 vGrain;\n${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
	vGrain = position * vec3( length( instanceMatrix[ 0 ].xyz ), length( instanceMatrix[ 1 ].xyz ), length( instanceMatrix[ 2 ].xyz ) ) + float( gl_InstanceID ) * 0.37;`);
    shader.fragmentShader = `${HASH_GLSL}varying vec3 vGrain;
uniform float uConcrete;
float grainOf( vec3 p ) {
	ivec3 i = ivec3( floor( p ) );
	vec3 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	vec4 a = vec4( luck( i ), luck( i + ivec3( 1, 0, 0 ) ), luck( i + ivec3( 0, 1, 0 ) ), luck( i + ivec3( 1, 1, 0 ) ) );
	i.z ++;
	vec4 b = vec4( luck( i ), luck( i + ivec3( 1, 0, 0 ) ), luck( i + ivec3( 0, 1, 0 ) ), luck( i + ivec3( 1, 1, 0 ) ) );
	a = mix( a, b, f.z );
	a.xy = mix( a.xz, a.yw, f.x );
	return mix( a.x, a.y, f.y );
}
${shader.fragmentShader}`.replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
	if ( uConcrete > 0.5 ) {
	// Pebbles of a centimetre, and sand between them; from further off they run together
	float grainFine = 1.0 - smoothstep( 0.002, 0.01, length( fwidth( vGrain ) ) );
	float grainPebble = grainOf( vGrain * 105.0 + 40.0 ), grainSand = grainOf( vGrain * 420.0 );
	vec3 grainStone = mix( vec3( 0.62, 0.55, 0.47 ), vec3( 0.86, 0.87, 0.9 ), smoothstep( 0.6, 0.85, grainPebble ) );
	diffuseColor.rgb *= mix( vec3( 1.0 ), mix( vec3( 0.86 + 0.28 * grainSand ), grainStone, smoothstep( 0.56, 0.62, grainPebble ) ), grainFine );
	}`);
  });
}

/** Slower than this, metal rubs without getting hot enough to glow, m/s */
const GLOWS = 4;
/** How much of what rubs on each car is steel or titanium: aluminium, carbon and plastic give no sparks */
const STEEL = { a110: 0.35, quattro: 1, rb19: 0.5 };

/**
 * Glowing drops of metal, torn off where it is dragged over stone or steel. They leave along the way it slides, slower than the car,
 * burn for a few tenths of a second, hop on the road and off the car, and light up what is around them.
 */
export class Sparks {
  readonly mesh: THREE.Object3D;
  /** The car, which none may fly through */
  shape?: CarShape;
  private readonly bits: Ballistic;
  private readonly way = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly at = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private readonly lit = new THREE.Vector3();
  private glow = 0;
  /** The clock of the graphics card goes on before the next picture, which already shows the car where it is now, s */
  private lead = 0;

  constructor(private readonly heightAt: (x: number, z: number) => number, max: number) {
    // A shower of them costs next to nothing on the graphics card
    this.bits = new Ballistic(Math.min(512, max * 3), heightAt, 'sparks');
    this.mesh = this.bits.group;
  }

  get count() { return this.bits.airborne; }

  /** Tell how each of them moves */
  tell(movers: Pick<Movers, 'own'>) { this.bits.tell(movers); }

  clear() {
    this.bits.clear();
    this.glow = 0;
    if (CLIMATE.uArc.value.w < 0) CLIMATE.uArc.value.w = 0;
  }

  emit(at: THREE.Vector3, v: THREE.Vector3, spread: number) {
    this.v.set(v.x + about(spread), v.y + 0.6 + Math.random() * spread * 0.6, v.z + about(spread));
    this.shoot(this.at.copy(at));
  }

  /** One drop from `at`, as fast as `this.v`. @param wall which way the wall faces that it may not get behind */
  private shoot(at: THREE.Vector3, wall?: THREE.Vector3) {
    const { v, bits, shape, heightAt } = this, luck = Math.random() ** 2;
    // Drops of a quarter to one millimetre: air stops the fine ones within a few metres, and they burn out sooner
    const drop = 0.00025 + 0.0007 * luck, air = 0.4 + (6e-5 * v.length()) / drop, size = 0.0013 + 0.002 * luck;
    const burns = 0.12 + 650 * drop * (0.5 + Math.random());
    this.lit.copy(at);
    this.glow = Math.min(1.6, this.glow + 0.02);
    let from = 0;
    if (shape) {
      let deep = 1;
      for (let i = 0; i < 4 && deep > 0; i++) deep = shape.free(at, 0.004);
      if (deep > 0) return;
    }
    // Off the car, at most twice, and on from there
    for (let leg = 0; leg < 3; leg++) {
      const hits = shape ? shape.fly(at, v, air, 0.002, _meets, from, 0, heightAt, burns - from) : 0;
      const ends = hits > 0 && hits < GROUND ? _meets.t : burns;
      bits.launch(at, v, size, air, 0.5, ends - from, burns, from, 1, STONE, false, from + this.lead);
      if (ends >= burns - 0.01) return;
      at.copy(_meets.point).addScaledVector(_meets.normal, 0.004);
      v.copy(_meets.arrives);
      rebound(v, _meets, 0.45, 0.35);
      from = ends;
      const back = wall ? v.dot(wall) : 0;
      if (back < 0) v.addScaledVector(wall!, -1.4 * back);
      // Caught between a tyre and its arch, say
      if (shape!.near(at, _meets, from) < 0) return;
    }
  }

  crash(at: THREE.Vector3, car: Vehicle, strength: number) {
    this.way.copy(car.velocity).multiplyScalar(0.4);
    for (let i = 0; i < strength * 9; i++) this.emit(at, this.way, 9);
  }

  /** A shower off a surface that faces `n`, by something sliding over it as fast as `slides`. @param many of them. @param wall whether that is a wall */
  private shower(at: THREE.Vector3, slides: THREE.Vector3, n: THREE.Vector3, many: number, wall = false) {
    const { way, side, v } = this;
    way.copy(slides).addScaledVector(n, -slides.dot(n));
    const fast = way.length();
    if (fast < GLOWS) return;
    side.crossVectors(way.divideScalar(fast), n);
    for (; many > Math.random(); many--) {
      // A flat fan: most of them stay within a hand's breadth of the surface
      const goes = fast * (0.25 + 0.6 * Math.random());
      v.copy(way).multiplyScalar(goes).addScaledVector(side, goes * about(0.35) + about(1)).addScaledVector(n, 0.3 + goes * 0.22 * Math.random() ** 2 + Math.random());
      this.at.copy(at).addScaledVector(side, about(0.08)).addScaledVector(way, about(0.1)).addScaledVector(n, 0.006);
      if (!wall) this.shoot(this.at);
      else if (this.seam(this.at)) this.shoot(this.at, n);
    }
  }

  /** Between car and wall there is no room to see any: they come out where the gap opens, above it, below or behind. @returns whether it does */
  private seam(at: THREE.Vector3) {
    const { shape, way } = this;
    if (!shape) return true;
    const luck = Math.random();
    for (let i = 0; i < 12; i++) {
      if (shape.near(at, _meets) > 0.006) return at.y > this.heightAt(at.x, at.z);
      if (luck < 0.5) at.y += 0.04;
      else if (luck < 0.8) at.y -= 0.04;
      else at.addScaledVector(way, -0.05);
    }
    return false;
  }

  /** The car rubs along a wall or a barrier. @param dt s it has been doing so */
  grind({ on, rub, push, at, normal }: Blow, car: Vehicle, dt: number) {
    if (on.matter !== 'stone' && on.matter !== 'metal') return;
    const steel = STEEL[car.spec.bodyProfile ?? 'a110'], share = on.matter === 'metal' ? 0.5 + 0.5 * steel : steel;
    // 50 kW of rubbing, 10 m/s at half a tonne, is a shower of 200 a second
    if (!(rub > 0 && push > 0)) return;
    // Both are sums, weighted by the pushes
    this.shower(_from.copy(at).divideScalar(push), car.velocity, _to.copy(normal).normalize(), Math.min(rub * 0.004, 400 * dt) * share, true);
  }

  /** Bare hubs and rims dragging over the road, and the floor where it touches down */
  scrape(car: Vehicle, dt: number) {
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      // Nothing to strike sparks from in grass and earth
      if (w.scrape < GLOWS || w.groundKind === 'grass' || w.groundKind === 'dirt') continue;
      this.shower(w.contact, car.velocity, UP, dt * Math.min(w.scrape * 14, 260));
    }
    // Titanium blocks in the plank of a Formula 1 car, the subframe of another
    if (car.speed < 12) return;
    const low = car.bodywork.undersideNodes;
    for (let i = 0; i < low.length; i++) {
      const { rest, offset } = low[i], { at } = this, { groundKind } = car.wheels[(rest.z > 0 ? 0 : 2) + (rest.x > 0 ? 0 : 1)];
      if (groundKind === 'grass' || groundKind === 'dirt') continue;
      at.copy(rest).add(offset);
      // They sit near the middle
      at.x *= 0.3;
      at.applyQuaternion(car.orientation).add(car.position);
      const floor = this.heightAt(at.x, at.z);
      if (at.y > floor + 0.003) continue;
      at.y = floor;
      this.shower(_from.copy(at), car.velocity, UP, dt * Math.min(car.speed * 5, 300));
    }
  }

  update(dt: number) {
    this.bits.update(dt);
    this.lead = dt;
    // They light up the place with what else glows there, unless that is an arc, which outshines them. Below 0: a warm light.
    const flash = CLIMATE.uArc.value;
    if (flash.w > 0 || (!this.glow && !flash.w)) return;
    this.glow *= Math.exp(-7 * dt);
    if (this.glow < 0.01) this.glow = 0;
    flash.set(this.lit.x, this.lit.y + 0.15, this.lit.z, -this.glow);
    if (!this.glow) flash.w = 0;
  }
}
