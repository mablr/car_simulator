import * as THREE from 'three';

/** One geometry of a thing, with its material. `tinted` takes the colour of each one, `marked` a number under that name. */
export interface Piece { geometry: THREE.BufferGeometry; material: THREE.Material; casts?: boolean; tinted?: boolean; marked?: string; name?: string }
/** How a thing is drawn up to a distance, m. The last one counts for whole squares, so nothing blinks out one at a time. */
export interface Level { upTo: number; pieces: Piece[] }
export interface Member { at: THREE.Matrix4; color?: THREE.Color }

interface One extends Member { x: number; z: number; mark: number; shown: boolean; level: number; slot: number; square: Square }
interface Drawn { meshes: THREE.InstancedMesh[]; places: THREE.InstancedBufferAttribute; colors?: THREE.InstancedBufferAttribute; marks?: THREE.InstancedBufferAttribute }
interface Square { x0: number; x1: number; z0: number; z1: number; all: One[]; levels: Drawn[]; sphere: THREE.Sphere; seen: boolean; way: number; stale: boolean }

/** Side of the squares that are skipped when out of view, m */
const SQUARE = 320;
/** The shaded area reaches this far from the car, corners included, m */
const SHADE_SQ = 205 * 205;

/** Many things of one kind. Each is drawn in the detail that can be made out from where the car is. */
export class Crowd {
  readonly group = new THREE.Group();
  private readonly ones: One[] = [];
  private readonly squares: Square[] = [];
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly radius: number;

  constructor(private readonly levels: Level[], members: Member[]) {
    let radius = 0;
    for (const { pieces } of levels) for (const { geometry } of pieces) {
      geometry.computeBoundingSphere();
      radius = Math.max(radius, geometry.boundingSphere!.center.length() + geometry.boundingSphere!.radius);
      this.geometries.add(geometry);
    }
    this.radius = radius;
    const squares = new Map<string, Square>();
    for (const m of members) {
      const [x, z] = [m.at.elements[12], m.at.elements[14]];
      const key = `${Math.floor(x / SQUARE)}/${Math.floor(z / SQUARE)}`;
      let square = squares.get(key);
      if (!square) squares.set(key, (square = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity, all: [], levels: [], sphere: new THREE.Sphere(), seen: false, way: -1, stale: true }));
      const one: One = { ...m, x, z, mark: 0, shown: true, level: -1, slot: -1, square };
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
    at.toArray(places.array, one.slot * 16);
    places.needsUpdate = true;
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
    this.fill(one.square);
  }

  marked(index: number) {
    return this.ones[index].mark;
  }

  private levelAt(d2: number) {
    const last = this.levels.length - 1;
    for (let l = 0; l < last; l++) if (d2 < this.levels[l].upTo ** 2) return l;
    return last;
  }

  /** Decide what is drawn, and how, with the car at this spot */
  look(px: number, pz: number) {
    const far = this.levels[this.levels.length - 1].upTo;
    for (const s of this.squares) {
      const dx = Math.max(s.x0 - px, px - s.x1, 0), dz = Math.max(s.z0 - pz, pz - s.z1, 0);
      const d2 = dx * dx + dz * dz;
      s.seen = d2 < far * far;
      if (s.seen) {
        const ex = Math.max(px - s.x0, s.x1 - px), ez = Math.max(pz - s.z0, s.z1 - pz);
        // All of a square further off is drawn one way: no need to look at each
        const [near, away] = [this.levelAt(d2), this.levelAt(ex * ex + ez * ez)];
        const way = near === away ? near : -1;
        if (way < 0 || way !== s.way) for (const one of s.all) {
          const level = way >= 0 ? way : this.levelAt((one.x - px) ** 2 + (one.z - pz) ** 2);
          if (one.level === level) continue;
          one.level = level;
          s.stale = true;
        }
        s.way = way;
        if (s.stale) this.fill(s);
      }
      s.levels.forEach(({ meshes }, l) => meshes.forEach((mesh, i) => {
        mesh.visible = s.seen && mesh.count > 0;
        mesh.castShadow = !!this.levels[l].pieces[i].casts && d2 < SHADE_SQ;
      }));
    }
  }

  private fill(s: Square) {
    // Out of sight since the start: done once it comes near
    if (s.all[0].level < 0) return;
    s.stale = false;
    const counts = s.levels.map(() => 0);
    for (const one of s.all) {
      if (!one.shown) { one.slot = -1; continue; }
      const { places, colors, marks } = s.levels[one.level];
      one.slot = counts[one.level]++;
      one.at.toArray(places.array, one.slot * 16);
      if (colors) one.color!.toArray(colors.array, one.slot * 3);
      if (marks) marks.array[one.slot] = one.mark;
    }
    s.levels.forEach(({ meshes, places, colors, marks }, l) => {
      for (const mesh of meshes) {
        mesh.count = counts[l];
        mesh.visible = s.seen && counts[l] > 0;
      }
      if (!counts[l]) return;
      for (const a of [places, colors, marks]) if (a) a.needsUpdate = true;
    });
  }

  dispose() {
    for (const s of this.squares) for (const { meshes } of s.levels) for (const mesh of meshes) mesh.dispose();
    for (const g of this.geometries) g.dispose();
  }
}
