import * as THREE from 'three';
import { place } from '../render/place';
import { still } from './scatter';

/** One geometry of a thing, with its material. `tinted` takes the colour of each one, `marked` a number under that name. */
export interface Piece { geometry: THREE.BufferGeometry; material: THREE.Material; casts?: boolean; tinted?: boolean; marked?: string; name?: string }
/** How a thing is drawn up to a distance, m. The last one counts for whole squares, so nothing blinks out one at a time. */
export interface Level { upTo: number; pieces: Piece[] }
export interface Member { at: THREE.Matrix4; color?: THREE.Color }

interface One extends Member { x: number; z: number; mark: number; shown: boolean; level: number; /** Where it is written down: at which level, and as the how manyth there */ drawn: number; slot: number; square: Square }
interface Drawn { meshes: THREE.InstancedMesh[]; /** Whoever is drawn so, in the order they are written down */ who: One[]; places: THREE.InstancedBufferAttribute; colors?: THREE.InstancedBufferAttribute; marks?: THREE.InstancedBufferAttribute }
interface Square { x0: number; x1: number; z0: number; z1: number; all: One[]; levels: Drawn[]; sphere: THREE.Sphere; seen: boolean; way: number; stale: boolean }

/** Side of the squares that are skipped when out of view, m */
const SQUARE = 320;
/** With no more corners than this, seen from afar, a crowd is cut into squares as wide as it can be seen: to draw what is behind the camera as well costs the graphics card less than each call costs the processor */
const FEW = 60000;
/** So many stretches of a list are sent on their own. With more, all from the first to the last. */
const STRETCHES = 6;
/** The shaded area reaches this far from the car, corners included, m */
const SHADE_SQ = 205 * 205;

/** This place in the list has been written, and is to be sent: with its neighbours, if they wait as well */
function send(a: THREE.InstancedBufferAttribute, slot: number) {
  const { itemSize: size, updateRanges: waits } = a, from = slot * size, to = from + size;
  a.needsUpdate = true;
  for (const w of waits) {
    if (from > w.start + w.count || to < w.start) continue;
    const end = Math.max(to, w.start + w.count);
    w.start = Math.min(from, w.start);
    w.count = end - w.start;
    return;
  }
  a.addUpdateRange(from, size);
  if (waits.length <= STRETCHES) return;
  let first = Infinity, last = 0;
  for (const w of waits) { first = Math.min(first, w.start); last = Math.max(last, w.start + w.count); }
  a.clearUpdateRanges();
  a.addUpdateRange(first, last - first);
}

/** Many things of one kind. Each is drawn in the detail that can be made out from where the car is. */
export class Crowd {
  readonly group = still(new THREE.Group());
  private readonly ones: One[] = [];
  private readonly squares: Square[] = [];
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly radius: number;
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
    this.ends = Float64Array.from(levels, (l) => l.upTo * l.upTo);
    const squares = new Map<string, Square>(), corners = levels.at(-1)!.pieces.reduce((n, p) => n + p.geometry.attributes.position.count, 0) * members.length;
    const side = corners < FEW ? Math.max(SQUARE, levels.at(-1)!.upTo * 1.5) : SQUARE;
    const [west, north] = [12, 14].map((k) => (side === SQUARE ? 0 : members.reduce((least, m) => Math.min(least, m.at.elements[k]), Infinity)));
    for (const m of members) {
      const [x, z] = [m.at.elements[12], m.at.elements[14]];
      const key = `${Math.floor((x - west) / side)}/${Math.floor((z - north) / side)}`;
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
    const drawn: Drawn = { meshes: [], who: [], places: room(16) };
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
    const { places } = square.levels[one.drawn];
    place(places, one.slot, at);
    send(places, one.slot);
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
    if (one.slot >= 0) this.write(one.square.levels[one.drawn], one);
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
          // Of one large square only those levels that begin within it
          meshes[i].castShadow = !!pieces[i].casts && d2 < SHADE_SQ && (l === 0 || ends[l - 1] < SHADE_SQ);
        }
      }
    }
  }

  private write({ places, colors, marks }: Drawn, one: One) {
    const { slot } = one;
    place(places, slot, one.at);
    send(places, slot);
    if (colors) { one.color!.toArray(colors.array, slot * 3); send(colors, slot); }
    if (marks) { marks.array[slot] = one.mark; send(marks, slot); }
  }

  /** Everyone to the level they belong to. Who leaves one makes room for the last in it, so that hardly anything has to be written. */
  private fill(s: Square) {
    // Out of sight since the start: done once it comes near
    if (s.all[0].level < 0) return;
    s.stale = false;
    for (const one of s.all) {
      const to = one.shown ? one.level : -1;
      if (one.drawn === to) continue;
      if (one.drawn >= 0) {
        const from = s.levels[one.drawn], last = from.who.pop()!;
        if (last !== one) {
          from.who[one.slot] = last;
          last.slot = one.slot;
          this.write(from, last);
        }
      }
      one.drawn = to;
      one.slot = to < 0 ? -1 : s.levels[to].who.push(one) - 1;
      if (to >= 0) this.write(s.levels[to], one);
    }
    for (const { meshes, who } of s.levels) for (const mesh of meshes) {
      mesh.count = who.length;
      mesh.visible = s.seen && who.length > 0;
    }
  }

  dispose() {
    for (const s of this.squares) for (const { meshes } of s.levels) for (const mesh of meshes) mesh.dispose();
    for (const g of this.geometries) g.dispose();
  }
}
