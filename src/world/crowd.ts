import * as THREE from 'three';
import { place } from '../render/place';
import { still } from './scatter';

/** One geometry of a thing, with its material. `tinted` takes the colour of each one, `marked` a number under that name. */
export interface Piece { geometry: THREE.BufferGeometry; material: THREE.Material; casts?: boolean; tinted?: boolean; marked?: string; name?: string }
/** How a thing is drawn up to a distance, m. The last one counts for whole squares, so nothing blinks out one at a time. */
export interface Level { upTo: number; pieces: Piece[] }
export interface Member { at: THREE.Matrix4; color?: THREE.Color }

interface One extends Member { x: number; z: number; mark: number; shown: boolean; level: number; /** Where it is written down: at which level, and as the how manyth there */ drawn: number; slot: number; square: Square }
interface Drawn { meshes: THREE.InstancedMesh[]; places: THREE.InstancedBufferAttribute; colors?: THREE.InstancedBufferAttribute; marks?: THREE.InstancedBufferAttribute }
interface Square { x0: number; x1: number; z0: number; z1: number; all: One[]; levels: Drawn[]; sphere: THREE.Sphere; seen: boolean; way: number; stale: boolean }

/** Side of the squares that are skipped when out of view, m */
const SQUARE = 320;
/** The shaded area reaches this far from the car, corners included, m */
const SHADE_SQ = 205 * 205;

/** Only what has been written: the buffer has room for all of a square at every level */
function send(a: THREE.InstancedBufferAttribute, from: number, count: number) {
  // Out of sight nothing is taken away: once it is seen again, all of it
  if (a.updateRanges.length > 15) {
    a.clearUpdateRanges();
    from = 0;
    count = a.array.length;
  }
  a.addUpdateRange(from, count);
  a.needsUpdate = true;
}

/** From the first that has changed to the last that is drawn, and with it whatever still waits to be sent */
function sendFrom(a: THREE.InstancedBufferAttribute, from: number, to: number) {
  for (const waits of a.updateRanges) from = Math.min(from, waits.start / a.itemSize);
  a.clearUpdateRanges();
  if (from < to) send(a, from * a.itemSize, (to - from) * a.itemSize);
}

/** Many things of one kind. Each is drawn in the detail that can be made out from where the car is. */
export class Crowd {
  readonly group = still(new THREE.Group());
  private readonly ones: One[] = [];
  private readonly squares: Square[] = [];
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly radius: number;
  private readonly counts: number[];
  /** The first of each level that is not where it was */
  private readonly fresh: number[];
  /** How far each level goes, squared */
  private readonly ends: Float64Array;

  constructor(private readonly levels: Level[], members: Member[]) {
    let radius = 0;
    for (const { pieces } of levels) for (const { geometry } of pieces) {
      geometry.computeBoundingSphere();
      radius = Math.max(radius, geometry.boundingSphere!.center.length() + geometry.boundingSphere!.radius);
      this.geometries.add(geometry);
    }
    this.radius = radius;
    this.counts = levels.map(() => 0);
    this.fresh = levels.map(() => 0);
    this.ends = Float64Array.from(levels, (l) => l.upTo * l.upTo);
    const squares = new Map<string, Square>();
    for (const m of members) {
      const [x, z] = [m.at.elements[12], m.at.elements[14]];
      const key = `${Math.floor(x / SQUARE)}/${Math.floor(z / SQUARE)}`;
      let square = squares.get(key);
      if (!square) squares.set(key, (square = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity, all: [], levels: [], sphere: new THREE.Sphere(), seen: false, way: -1, stale: true }));
      const one: One = { ...m, x, z, mark: 0, shown: true, level: -1, drawn: -1, slot: -1, square };
      square.all.push(one);
      this.ones.push(one);
      this.reach(square, one);
    }
    for (const square of squares.values()) {
      const box = new THREE.Box3();
      for (const { at } of square.all) box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(at));
      box.expandByScalar(radius).getBoundingSphere(square.sphere);
      square.levels = levels.map(({ pieces }) => this.meshes(pieces, square));
      this.squares.push(square);
    }
  }

  private meshes(pieces: Piece[], { all, sphere }: Square): Drawn {
    const room = (size: number) => new THREE.InstancedBufferAttribute(new Float32Array(all.length * size), size);
    const drawn: Drawn = { meshes: [], places: room(16) };
    for (const p of pieces) {
      let { geometry } = p;
      if (p.marked) {
        // The same corners, with numbers of its own
        geometry = new THREE.BufferGeometry().setIndex(geometry.index);
        for (const [name, a] of Object.entries(p.geometry.attributes)) geometry.setAttribute(name, a);
        geometry.setAttribute(p.marked, (drawn.marks ??= room(1)));
        this.geometries.add(geometry);
      }
      const mesh = new THREE.InstancedMesh(geometry, p.material, 0);
      if (p.name) mesh.name = p.name;
      mesh.instanceMatrix = drawn.places;
      if (p.tinted) mesh.instanceColor = drawn.colors ??= room(3);
      mesh.boundingSphere = sphere;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      drawn.meshes.push(mesh);
      this.group.add(mesh);
    }
    return drawn;
  }

  private reach(s: Square, { x, z }: One) {
    s.x0 = Math.min(s.x0, x - this.radius);
    s.x1 = Math.max(s.x1, x + this.radius);
    s.z0 = Math.min(s.z0, z - this.radius);
    s.z1 = Math.max(s.z1, z + this.radius);
  }

  /** Put one somewhere else */
  move(index: number, at: THREE.Matrix4) {
    const one = this.ones[index];
    const { square } = one;
    one.at.copy(at);
    one.x = at.elements[12];
    one.z = at.elements[14];
    this.reach(square, one);
    const centre = square.sphere.center;
    square.sphere.radius = Math.max(square.sphere.radius, Math.hypot(one.x - centre.x, at.elements[13] - centre.y, one.z - centre.z) + this.radius);
    if (one.slot < 0) return;
    const { places } = square.levels[one.level];
    place(places, one.slot, at);
    send(places, one.slot * 16, 16);
  }

  /** Take one out of the picture, or put it back */
  show(index: number, on: boolean) {
    const one = this.ones[index];
    if (one.shown === on) return;
    one.shown = on;
    this.fill(one.square);
  }

  mark(index: number, value: number) {
    const one = this.ones[index];
    if (one.mark === value) return;
    one.mark = value;
    one.slot = -1;
    this.fill(one.square);
  }

  marked(index: number) {
    return this.ones[index].mark;
  }

  private levelAt(d2: number) {
    const { ends } = this, last = ends.length - 1;
    for (let l = 0; l < last; l++) if (d2 < ends[l]) return l;
    return last;
  }

  /** Decide what is drawn, and how, with the car at this spot */
  look(px: number, pz: number) {
    const { ends } = this, last = ends.length - 1, far = ends[last];
    for (const s of this.squares) {
      const dx = Math.max(s.x0 - px, px - s.x1, 0), dz = Math.max(s.z0 - pz, pz - s.z1, 0);
      const d2 = dx * dx + dz * dz;
      s.seen = d2 < far;
      if (s.seen) {
        const ex = Math.max(px - s.x0, s.x1 - px), ez = Math.max(pz - s.z0, s.z1 - pz);
        // All of a square further off is drawn one way: no need to look at each
        const near = this.levelAt(d2), way = near === this.levelAt(ex * ex + ez * ez) ? near : -1;
        if (way < 0 || way !== s.way) for (const one of s.all) {
          let level = way;
          if (way < 0) {
            const x = one.x - px, z = one.z - pz, away = x * x + z * z;
            for (level = 0; level < last && away >= ends[level]; level++);
          }
          if (one.level === level) continue;
          one.level = level;
          s.stale = true;
        }
        s.way = way;
        if (s.stale) this.fill(s);
      }
      for (let l = 0; l < s.levels.length; l++) {
        const { meshes } = s.levels[l], { pieces } = this.levels[l];
        for (let i = 0; i < meshes.length; i++) {
          meshes[i].visible = s.seen && meshes[i].count > 0;
          meshes[i].castShadow = !!pieces[i].casts && d2 < SHADE_SQ;
        }
      }
    }
  }

  private fill(s: Square) {
    // Out of sight since the start: done once it comes near
    if (s.all[0].level < 0) return;
    s.stale = false;
    const { counts, fresh } = this;
    counts.fill(0);
    fresh.fill(Infinity);
    for (const one of s.all) {
      if (!one.shown) { one.slot = -1; continue; }
      const { level } = one, slot = counts[level]++;
      // Most stay where they are when one of them goes over to another level
      if (one.slot === slot && one.drawn === level) continue;
      one.slot = slot;
      one.drawn = level;
      if (slot < fresh[level]) fresh[level] = slot;
      const { places, colors, marks } = s.levels[level];
      place(places, slot, one.at);
      if (colors) one.color!.toArray(colors.array, slot * 3);
      if (marks) marks.array[slot] = one.mark;
    }
    for (let l = 0; l < s.levels.length; l++) {
      const { meshes, places, colors, marks } = s.levels[l], many = counts[l];
      for (const mesh of meshes) {
        mesh.count = many;
        mesh.visible = s.seen && many > 0;
      }
      if (fresh[l] >= many) continue;
      sendFrom(places, fresh[l], many);
      if (colors) sendFrom(colors, fresh[l], many);
      if (marks) sendFrom(marks, fresh[l], many);
    }
  }

  dispose() {
    for (const s of this.squares) for (const { meshes } of s.levels) for (const mesh of meshes) mesh.dispose();
    for (const g of this.geometries) g.dispose();
  }
}
