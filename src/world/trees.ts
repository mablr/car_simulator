import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Obstacle, type ObstacleSet } from '../physics/obstacles';
import { barkMaterial, leafMaterial, TREE_FOCUS, WIND_TIME } from '../render/foliage';
import { chosenQuality } from '../render/quality';
import { noiseTexture } from './kit';
import { SHRUB, SMALL, TALL, treeShapes, trunkRadius, type TreeShape } from './treeShapes';

export interface Planted {
  x: number;
  z: number;
  /** Height of its foot */
  y: number;
  height: number;
  /** What the car runs into; shrubs have none */
  obstacle?: Obstacle;
  /** Stands in open soil, where roots may give way before the trunk does */
  soil: boolean;
}

interface Tree extends Planted {
  id: number;
  shape: number;
  radius: number;
  kind: number;
  matrix: THREE.Matrix4;
  leaf: THREE.Color;
  bark: THREE.Color;
  square: Square;
  index: number;
  farIndex: number;
  /** Place among those drawn in full, or -1 */
  slot: number;
  shake?: Shake;
  down: boolean;
}

/** How far the top is out of place, m, how fast that changes, and how much the limbs rattle */
interface Shake { x: number; z: number; vx: number; vz: number; rattle: number; last: number }

interface Square {
  x0: number; x1: number; z0: number; z1: number;
  trees: Tree[];
  light: { trunk: THREE.InstancedMesh; leaves: THREE.InstancedMesh }[];
  far: THREE.InstancedMesh;
}

interface Felled {
  tree: Tree;
  slot: number;
  /** Torn out with its roots, rather than snapped */
  uprooted: boolean;
  axis: THREE.Vector3;
  way: THREE.Vector3;
  pivot: THREE.Vector3;
  angle: number;
  rate: number;
  end: number;
  slide: number;
  matrix: THREE.Matrix4;
  lying: boolean;
  log?: Obstacle;
  landed?: THREE.Matrix4;
}

const SQUARE = 160;
const NEAR_SQ = 175 * 175;
const TRUNK_SQ = 300 * 300;
/** How many trees are drawn in full, and how far away at most, m */
const FULL = { low: { most: 14, reach: 26 }, medium: { most: 40, reach: 40 }, high: { most: 90, reach: 58 } };
const MOST_DOWN = 14;
const FLYING = 170;
/** The trunk snaps this far above the ground, m */
const BREAK_AT = 0.55;
const UP = new THREE.Vector3(0, 1, 0);
const NOWHERE = new THREE.Matrix4().makeScale(0, 0, 0);

const hash = (x: number, z: number, k: number) => {
  const s = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453;
  return s - Math.floor(s);
};

/** The same shape with room for what differs from tree to tree */
function withRoom(source: THREE.BufferGeometry, attributes: Record<string, THREE.InstancedBufferAttribute>) {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(source.attributes)) g.setAttribute(name, a);
  g.setIndex(source.index);
  g.boundingBox = source.boundingBox;
  g.boundingSphere = source.boundingSphere;
  for (const [name, a] of Object.entries(attributes)) g.setAttribute(name, a);
  return g;
}

/** Trees that move in the wind, shudder when hit, and snap or keel over when hit hard enough */
export class Trees {
  readonly group = new THREE.Group();
  /** Something large is moving, so shadows must follow */
  stirring = false;
  /** How hard a tree has just cracked or hit the ground, 0 to 1. Whoever makes the noise sets it back. */
  thud = 0;
  private readonly shapes: TreeShape[];
  private readonly trees: Tree[] = [];
  private readonly squares: Square[] = [];
  private readonly budget = FULL[chosenQuality()];
  private readonly full: { bark: THREE.InstancedMesh; leaves: THREE.InstancedMesh; push: THREE.InstancedBufferAttribute; kind: THREE.InstancedBufferAttribute; shown: Tree[] }[] = [];
  private readonly fallen: { bark: THREE.InstancedMesh; leaves: THREE.InstancedMesh; push: THREE.InstancedBufferAttribute; kind: THREE.InstancedBufferAttribute; cut: THREE.InstancedBufferAttribute }[] = [];
  private readonly roots: THREE.InstancedMesh;
  private readonly holes: THREE.InstancedMesh;
  private readonly flying: THREE.InstancedMesh;
  private readonly bits: { at: THREE.Vector3; v: THREE.Vector3; spin: THREE.Vector3; turn: THREE.Euler; life: number; size: number; floor: number }[] = [];
  private nextBit = 0;
  private bitsAlive = false;
  private readonly shaking = new Set<Tree>();
  private readonly down: Felled[] = [];
  private readonly focus = new THREE.Vector2(Infinity, Infinity);
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly bark = noiseTexture([124, 114, 100], 26, 2, 1 / 1.4);

  private readonly m = new THREE.Matrix4();
  private readonly m2 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly w = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);

  constructor(planted: Planted[], private readonly obstacles: ObstacleSet, private readonly ground: (x: number, z: number) => number, widest: number) {
    this.shapes = treeShapes();
    const keep = <T extends THREE.BufferGeometry>(g: T) => (this.geometries.push(g), g);
    const leaf = { full: leafMaterial('full'), light: leafMaterial('light'), far: leafMaterial('far'), felled: leafMaterial('felled') };
    const bark = { full: barkMaterial('full', this.bark), light: barkMaterial('light', this.bark), felled: barkMaterial('felled', this.bark) };
    this.materials.push(...Object.values(leaf), ...Object.values(bark));
    for (const s of this.shapes) for (const g of [s.bark, s.leaves, s.barkLight, s.leavesLight, s.leavesFar]) keep(g);

    const squares = new Map<string, Tree[]>();
    planted.forEach((p, id) => {
      const { x, z, y, height } = p;
      const luck = (k: number) => hash(x, z, k);
      const shape = height < 3.5 ? SHRUB : height > 11.5 + luck(0) * 2 ? TALL : SMALL;
      const s = this.shapes[shape];
      const spread = Math.min(height * (shape === SHRUB ? 0.5 : 0.32), shape === SHRUB ? 1.5 : widest) * (0.88 + luck(1) * 0.26);
      const [wide, tall] = [spread / s.spread, height / s.height];
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3(x, y - 0.04, z), new THREE.Quaternion().setFromAxisAngle(UP, luck(2) * 6.28), new THREE.Vector3(wide, tall, wide));
      // Neighbours tend to be of one kind
      const kind = shape === SHRUB ? 2 : (luck(3) < 0.75 ? Math.floor(hash(Math.floor(x / 70), Math.floor(z / 70), 9) * 4) : Math.floor(luck(4) * 4));
      const [light, warm] = [0.98 + luck(5) * 0.34, luck(6)];
      const tree: Tree = {
        ...p, id, shape, kind, matrix, radius: spread, index: 0, farIndex: 0, slot: -1, down: false, square: undefined!,
        leaf: new THREE.Color(light * (0.94 + warm * 0.24), light, light * (1.04 - warm * 0.2)),
        bark: [new THREE.Color(1.12, 1.08, 0.95), new THREE.Color(0.86, 0.82, 0.76), new THREE.Color(0.95, 0.93, 0.9), new THREE.Color(1.02, 1.04, 1.03)][kind].multiplyScalar(0.85 + luck(7) * 0.25),
      };
      this.trees.push(tree);
      const key = `${Math.floor(x / SQUARE)}/${Math.floor(z / SQUARE)}`;
      (squares.get(key) ?? squares.set(key, []).get(key)!).push(tree);
    });

    for (const list of squares.values()) {
      const add = (g: THREE.BufferGeometry, mat: THREE.Material, trees: Tree[], leaves: boolean) => {
        const kinds = new THREE.InstancedBufferAttribute(Float32Array.from(trees, (t) => t.kind), 1);
        const mesh = new THREE.InstancedMesh(leaves ? keep(withRoom(g, { aKind: kinds })) : g, mat, trees.length);
        trees.forEach((t, i) => {
          mesh.setMatrixAt(i, t.matrix);
          mesh.setColorAt(i, leaves ? t.leaf : t.bark);
        });
        mesh.computeBoundingBox();
        mesh.computeBoundingSphere();
        mesh.matrixAutoUpdate = false;
        this.group.add(mesh);
        return mesh;
      };
      const light: Square['light'] = [];
      const xs = list.map((t) => t.x), zs = list.map((t) => t.z);
      const square: Square = { x0: Math.min(...xs) - 6, x1: Math.max(...xs) + 6, z0: Math.min(...zs) - 6, z1: Math.max(...zs) + 6, trees: list, light, far: undefined! };
      this.shapes.forEach((s, shape) => {
        const own = list.filter((t) => t.shape === shape);
        own.forEach((t, i) => (t.index = i));
        if (!own.length) { light.push(undefined!); return; }
        const meshes = { trunk: add(s.barkLight, bark.light, own, false), leaves: add(s.leavesLight, leaf.light, own, true) };
        meshes.trunk.receiveShadow = meshes.leaves.receiveShadow = true;
        light.push(meshes);
      });
      // One outline does for all on the horizon
      const tall = this.shapes[TALL];
      square.far = add(tall.leavesFar, leaf.far, list, true);
      list.forEach((t, i) => {
        t.square = square;
        t.farIndex = i;
        square.far.setMatrixAt(i, this.farPose(t));
      });
      square.far.computeBoundingSphere();
      this.squares.push(square);
    }

    const pool = (g: THREE.BufferGeometry, mat: THREE.Material, most: number, attributes: Record<string, THREE.InstancedBufferAttribute>) => {
      const mesh = new THREE.InstancedMesh(keep(withRoom(g, attributes)), mat, most);
      mesh.setColorAt(0, new THREE.Color());
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      return mesh;
    };
    const room = (most: number, size: number) => new THREE.InstancedBufferAttribute(new Float32Array(most * size), size).setUsage(THREE.DynamicDrawUsage);
    this.shapes.forEach((s, i) => {
      const { most } = this.budget;
      const push = room(most, 3), kind = room(most, 1);
      this.full.push({ push, kind, shown: [], bark: pool(s.bark, bark.full, most, { aPush: push }), leaves: pool(s.leaves, leaf.full, most, { aPush: push, aKind: kind }) });
      if (i === SHRUB) return;
      const [p2, k2, cut] = [room(MOST_DOWN * 2, 3), room(MOST_DOWN, 1), room(MOST_DOWN * 2, 1)];
      const down = { push: p2, kind: k2, cut, bark: pool(s.bark, bark.felled, MOST_DOWN * 2, { aPush: p2, aCut: cut }), leaves: pool(s.leaves, leaf.felled, MOST_DOWN, { aPush: p2, aKind: k2 }) };
      down.bark.castShadow = down.leaves.castShadow = true;
      for (let k = 0; k < MOST_DOWN * 2; k++) { down.bark.setMatrixAt(k, NOWHERE); if (k < MOST_DOWN) down.leaves.setMatrixAt(k, NOWHERE); }
      this.fallen.push(down);
    });

    const soil = new THREE.MeshStandardMaterial({ color: 0x43382b, roughness: 1, vertexColors: true, envMapIntensity: 0.4 });
    const pit = new THREE.MeshStandardMaterial({ color: 0x33281c, roughness: 1, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    const flying = leafMaterial('far');
    this.materials.push(soil, pit, flying);
    const still = (g: THREE.BufferGeometry, mat: THREE.Material, count: number) => {
      const mesh = new THREE.InstancedMesh(keep(g), mat, count);
      for (let i = 0; i < count; i++) mesh.setMatrixAt(i, NOWHERE);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.receiveShadow = true;
      mesh.visible = false;
      this.group.add(mesh);
      return mesh;
    };
    this.roots = still(rootPlate(), soil, MOST_DOWN);
    this.roots.castShadow = true;
    this.holes = still(hole(), pit, MOST_DOWN);
    const bit = singleLeaf();
    bit.setAttribute('aKind', new THREE.InstancedBufferAttribute(Float32Array.from({ length: FLYING }, (_, i) => i % 4), 1));
    this.flying = still(bit, flying, FLYING);
    for (let i = 0; i < FLYING; i++) {
      this.flying.setColorAt(i, new THREE.Color(1.1, 1.05, 0.8));
      this.bits.push({ at: new THREE.Vector3(), v: new THREE.Vector3(), spin: new THREE.Vector3(), turn: new THREE.Euler(), life: 0, size: 1, floor: 0 });
    }
  }

  /** Small trees and shrubs on the horizon wear the outline of a tall one, scaled to size */
  private farPose(t: Tree) {
    const tall = this.shapes[TALL];
    return this.m.copy(t.matrix).scale(this.v.set(this.shapes[t.shape].spread / tall.spread, this.shapes[t.shape].height / tall.height, this.shapes[t.shape].spread / tall.spread));
  }

  /** Decide which trees are drawn in full, and which squares in what detail */
  look(px: number, pz: number) {
    this.focus.set(px, pz);
    const near: { t: Tree; d: number }[] = [];
    const { most, reach } = this.budget;
    for (const s of this.squares) {
      const dx = Math.max(s.x0 - px, px - s.x1, 0), dz = Math.max(s.z0 - pz, pz - s.z1, 0);
      const d2 = dx * dx + dz * dz;
      const close = d2 < NEAR_SQ;
      s.far.visible = !close;
      for (const l of s.light) if (l) {
        l.leaves.visible = l.leaves.castShadow = close;
        l.trunk.visible = d2 < TRUNK_SQ;
        l.trunk.castShadow = close;
      }
      if (d2 > reach * reach) continue;
      for (const t of s.trees) {
        const d = Math.hypot(t.x - px, t.z - pz);
        if (d < reach) near.push({ t, d });
      }
    }
    near.sort((a, b) => a.d - b.d);
    // In a dense wood the circle shrinks, so none goes missing between the two ways of drawing
    const edge = near.length > most ? near[most].d : reach;
    TREE_FOCUS.value.set(px, pz, edge);
    for (const f of this.full) { for (const t of f.shown) t.slot = -1; f.shown.length = 0; }
    for (const { t, d } of near) {
      if (d >= edge || t.down) continue;
      const f = this.full[t.shape];
      t.slot = f.shown.push(t) - 1;
      f.bark.setMatrixAt(t.slot, t.matrix);
      f.leaves.setMatrixAt(t.slot, t.matrix);
      f.bark.setColorAt(t.slot, t.bark);
      f.leaves.setColorAt(t.slot, t.leaf);
      f.kind.setX(t.slot, t.kind);
      this.bend(t);
    }
    for (const f of this.full) {
      f.bark.count = f.leaves.count = f.shown.length;
      f.bark.visible = f.leaves.visible = f.shown.length > 0;
      for (const mesh of [f.bark, f.leaves]) { mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor!.needsUpdate = true; }
      f.push.needsUpdate = f.kind.needsUpdate = true;
    }
  }

  private bend(t: Tree) {
    if (t.slot < 0) return;
    const { push } = this.full[t.shape];
    const s = t.shake;
    const k = 1 / (t.height * t.height);
    push.setXYZ(t.slot, s ? s.x * k : 0, s ? s.z * k : 0, s ? s.rattle : 0);
    push.needsUpdate = true;
  }

  private shake(t: Tree) {
    this.shaking.add(t);
    return (t.shake ??= { x: 0, z: 0, vx: 0, vz: 0, rattle: 0, last: 0 });
  }

  update(car: THREE.Vector3, velocity: THREE.Vector3, dt: number) {
    WIND_TIME.value += dt;
    // Two metres change nothing
    if ((car.x - this.focus.x) ** 2 + (car.z - this.focus.y) ** 2 > 4) this.look(car.x, car.z);
    if (dt <= 0) return;

    for (const f of this.full) for (let i = 0; i < f.shown.length; i++) {
      const t = f.shown[i];
      const dx = t.x - car.x, dz = t.z - car.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 100) continue;
      const o = t.obstacle;
      if (!o) this.brush(t, dx, dz, Math.sqrt(d2), car, velocity, dt);
      else if (o.broken) this.fell(t, dx, dz, o.broken);
      else if (o.jolt > 0) {
        const s = this.shake(t);
        const hit = Math.min(1, o.jolt / o.breakForce);
        o.jolt = 0;
        // Only what a blow adds to the one before: leaning on a tree does not shake it
        if (hit > s.last + 0.01) {
          const more = hit - s.last;
          const d = Math.sqrt(d2) || 1;
          s.vx += (dx / d) * more * t.height * 0.42;
          s.vz += (dz / d) * more * t.height * 0.42;
          s.rattle = Math.min(0.16, s.rattle + more * 0.2);
          s.last = hit;
          this.shed(t, Math.round(more * 45));
        }
      }
    }
    // Fells take trees out of the lists above: do it once those are done
    if (this.falls.length) {
      for (const f of this.falls) this.drop(f);
      this.falls.length = 0;
      this.look(car.x, car.z);
    }

    for (const t of this.shaking) {
      const s = t.shake!;
      const w = Math.max(3.2, 9 - t.height * 0.3) * (t.obstacle ? 1 : 1.6); // tall ones swing slowly
      const loss = Math.exp(-dt * (t.obstacle ? 0.75 : 3));
      s.vx = (s.vx - s.x * w * w * dt) * loss;
      s.vz = (s.vz - s.z * w * w * dt) * loss;
      s.x += s.vx * dt;
      s.z += s.vz * dt;
      s.rattle *= Math.exp(-dt * 2.2);
      s.last *= Math.exp(-dt * 1.5);
      if (Math.abs(s.x) + Math.abs(s.z) + Math.abs(s.vx) + Math.abs(s.vz) < 0.004 && s.rattle < 0.001) {
        t.shake = undefined;
        this.shaking.delete(t);
      }
      this.bend(t);
    }

    this.stirring = false;
    for (const f of this.down) this.topple(f, car, dt);
    if (this.bitsAlive) this.blow(dt);
  }

  /** The car ploughs through a shrub */
  private brush(t: Tree, dx: number, dz: number, d: number, car: THREE.Vector3, velocity: THREE.Vector3, dt: number) {
    const reach = t.radius * 0.75 + 1;
    if (d > reach || Math.abs(car.y - t.y) > 2) return;
    const speed = Math.hypot(velocity.x, velocity.z);
    if (speed < 0.5) return;
    const s = this.shake(t);
    const k = (1 - d / reach) * Math.min(speed, 12) * dt * 14;
    s.vx += ((dx / (d || 1)) * 0.5 + velocity.x / speed) * k * 0.6;
    s.vz += ((dz / (d || 1)) * 0.5 + velocity.z / speed) * k * 0.6;
    const most = t.height * 3;
    s.vx = Math.max(-most, Math.min(most, s.vx));
    s.vz = Math.max(-most, Math.min(most, s.vz));
    if (s.rattle < 0.03 && speed > 3) this.shed(t, 10);
    s.rattle = Math.min(0.07, s.rattle + dt * speed * 0.05);
  }

  private readonly falls: { t: Tree; way: THREE.Vector3; speed: number }[] = [];
  private fell(t: Tree, dx: number, dz: number, v: THREE.Vector3) {
    const d = Math.hypot(dx, dz) || 1, speed = Math.hypot(v.x, v.z);
    const way = new THREE.Vector3(dx / d + v.x / (speed + 1), 0, dz / d + v.z / (speed + 1)).normalize();
    this.falls.push({ t, way, speed });
  }

  private show(t: Tree) {
    const { light, far } = t.square;
    const { trunk, leaves } = light[t.shape];
    trunk.setMatrixAt(t.index, t.down ? NOWHERE : t.matrix);
    leaves.setMatrixAt(t.index, t.down ? NOWHERE : t.matrix);
    far.setMatrixAt(t.farIndex, t.down ? NOWHERE : this.farPose(t));
    trunk.instanceMatrix.needsUpdate = leaves.instanceMatrix.needsUpdate = far.instanceMatrix.needsUpdate = true;
  }

  private drop({ t, way, speed }: (typeof this.falls)[number]) {
    if (this.down.length >= MOST_DOWN) this.clear(this.down.shift()!);
    const taken = new Set(this.down.map((f) => f.slot));
    let slot = 0;
    while (taken.has(slot)) slot++;
    t.down = true;
    this.shaking.delete(t);
    t.shake = undefined;
    this.show(t);
    const uprooted = t.soil && hash(t.x, t.z, 11) < 0.65;
    const r = trunkRadius(t.height);
    const pivot = new THREE.Vector3(t.x, t.y + (uprooted ? 0 : BREAK_AT), t.z);
    // It comes to rest on its crown, on ground that may rise or fall that way
    const reach = t.height * 0.72;
    const rise = Math.atan2(this.ground(t.x + way.x * reach, t.z + way.z * reach) + t.radius * 0.42 - pivot.y, reach);
    const f: Felled = {
      tree: t, slot, uprooted, way, pivot, axis: new THREE.Vector3(way.z, 0, -way.x), angle: 0.02,
      rate: Math.min(1.5, 0.25 + (speed * 0.75) / t.height), end: Math.max(0.6, Math.min(2.1, Math.PI / 2 - rise)), slide: 0, matrix: t.matrix.clone(), lying: false,
    };
    this.down.push(f);
    const set = this.fallen[t.shape];
    set.kind.setX(slot, t.kind);
    set.kind.needsUpdate = true;
    const tall = t.height / this.shapes[t.shape].height;
    // Above the break, and what is left standing
    set.cut.setX(slot, uprooted ? 0 : BREAK_AT / tall);
    set.cut.setX(slot + MOST_DOWN, uprooted ? 0 : -BREAK_AT / tall);
    set.cut.needsUpdate = true;
    set.leaves.setColorAt(slot, t.leaf);
    set.bark.setColorAt(slot, t.bark);
    set.bark.setColorAt(slot + MOST_DOWN, t.bark);
    set.leaves.instanceColor!.needsUpdate = set.bark.instanceColor!.needsUpdate = true;
    set.bark.setMatrixAt(slot + MOST_DOWN, uprooted ? NOWHERE : t.matrix);
    set.bark.count = MOST_DOWN * 2;
    set.leaves.count = MOST_DOWN;
    if (uprooted) {
      this.m.compose(this.v.set(t.x, t.y + 0.02, t.z), this.q.setFromUnitVectors(UP, this.slope(t.x, t.z)), this.w.setScalar(r * 6.5));
      this.holes.setMatrixAt(slot, this.m);
      this.holes.instanceMatrix.needsUpdate = true;
      this.holes.visible = true;
    }
    this.place(f);
    this.shed(t, 60);
    this.thud = Math.max(this.thud, 0.7);
  }

  private slope(x: number, z: number) {
    const e = 0.8;
    return this.w.set(this.ground(x - e, z) - this.ground(x + e, z), 2 * e, this.ground(x, z - e) - this.ground(x, z + e)).normalize();
  }

  private topple(f: Felled, car: THREE.Vector3, dt: number) {
    const t = f.tree;
    if (!f.lying) {
      this.stirring = true;
      // A pole tipping over: 3g / 2L; roots hold back at first
      const hold = f.uprooted ? 1.1 * Math.max(0, 1 - f.angle * 2.2) : 0;
      f.rate += ((14.7 / t.height) * Math.sin(f.angle) * 0.85 - hold * f.rate) * dt;
      f.rate = Math.max(f.rate, 0.12);
      f.angle += f.rate * dt;
      if (!f.uprooted) f.slide = Math.min(0.5, f.slide + dt * 0.9);
      if (f.angle >= f.end) {
        f.angle = f.end;
        if (f.rate > 0.35) {
          this.thud = Math.max(this.thud, Math.min(1, 0.35 + t.height * 0.04));
          this.shed(t, 45, f);
          f.rate = -f.rate * 0.16;
          this.settle(f);
        } else f.lying = true;
      }
      this.place(f);
      return;
    }
    if (f.log) {
      if (f.log.awake) {
        this.stirring = true;
        this.place(f);
      }
      return;
    }
    // The trunk becomes something to run into, once the car is out of its way
    const long = t.height * 0.62;
    this.v.copy(f.way).multiplyScalar(Math.sin(f.angle)).setY(Math.cos(f.angle));
    const along = Math.max(0, Math.min(long, this.w.copy(car).sub(f.pivot).dot(this.v)));
    if (this.w.copy(f.pivot).addScaledVector(this.v, along).distanceTo(car) < 3.6) return;
    const r = trunkRadius(t.height) * 0.85;
    const middle = this.w.copy(f.pivot).addScaledVector(f.way, f.slide).addScaledVector(this.v, long / 2 + 0.2);
    const clear = this.ground(middle.x, middle.z) + r + 0.02;
    if (middle.y < clear) middle.y = clear;
    f.log = new Obstacle({ kind: 'box', half: new THREE.Vector3(r, long / 2, r) }, middle, { up: this.v, mass: 250 + 700 * Math.PI * r * r * long });
    f.landed = new THREE.Matrix4().compose(f.log.position, f.log.rotation, this.one).invert().multiply(f.matrix);
    this.obstacles.items.push(f.log);
  }

  /** Branches bounce as the crown lands */
  private settle(f: Felled) {
    const { push } = this.fallen[f.tree.shape];
    push.setXYZ(f.slot, 0, 0, 0.1);
    push.needsUpdate = true;
    this.settling.add(f);
  }
  private readonly settling = new Set<Felled>();

  private place(f: Felled) {
    const { m, m2, q } = this;
    if (f.log) f.matrix.compose(f.log.position, f.log.rotation, this.one).multiply(f.landed!);
    else {
      m.compose(this.v.copy(f.pivot).addScaledVector(f.way, f.slide), q.setFromAxisAngle(f.axis, f.angle), this.one);
      m2.makeTranslation(-f.pivot.x, -f.pivot.y, -f.pivot.z).multiply(f.tree.matrix);
      f.matrix.multiplyMatrices(m, m2);
    }
    const set = this.fallen[f.tree.shape];
    set.bark.setMatrixAt(f.slot, f.matrix);
    set.leaves.setMatrixAt(f.slot, f.matrix);
    set.bark.instanceMatrix.needsUpdate = set.leaves.instanceMatrix.needsUpdate = true;
    set.bark.visible = set.leaves.visible = true;
    if (f.uprooted) {
      const s = this.shapes[f.tree.shape];
      const r = trunkRadius(f.tree.height) * 5.2;
      m.copy(f.matrix).scale(this.v.set((r * s.spread) / f.tree.radius, (r * s.height) / f.tree.height, (r * s.spread) / f.tree.radius));
      this.roots.setMatrixAt(f.slot, m);
      this.roots.instanceMatrix.needsUpdate = true;
      this.roots.visible = true;
    }
  }

  /** Leaves come off, from the crown or along a fallen one */
  private shed(t: Tree, count: number, f?: Felled) {
    for (let i = 0; i < count; i++) {
      const b = this.bits[this.nextBit];
      this.nextBit = (this.nextBit + 1) % FLYING;
      const a = Math.random() * 6.28, out = Math.sqrt(Math.random()) * t.radius;
      b.at.set(t.x + Math.cos(a) * out, t.y + t.height * (t.obstacle ? 0.32 + Math.random() * 0.5 : 0.2 + Math.random() * 0.8), t.z + Math.sin(a) * out);
      if (f) b.at.copy(f.pivot).addScaledVector(f.way, t.height * (0.35 + Math.random() * 0.6)).add(this.v.set(Math.cos(a) * out, 0.5 + Math.random() * 1.5, Math.sin(a) * out));
      b.v.set((Math.random() - 0.5) * 2.5, Math.random() * (f ? 2.5 : 0.8), (Math.random() - 0.5) * 2.5);
      b.spin.set(Math.random() * 6 - 3, Math.random() * 6 - 3, Math.random() * 6 - 3);
      b.turn.set(Math.random() * 6, Math.random() * 6, 0);
      b.life = 14 + Math.random() * 8;
      b.size = 0.75 + Math.random() * 0.6;
      b.floor = this.ground(b.at.x, b.at.z) + 0.015;
    }
    if (count > 0) this.bitsAlive = this.flying.visible = true;
  }

  private blow(dt: number) {
    let alive = false;
    for (let i = 0; i < FLYING; i++) {
      const b = this.bits[i];
      if (b.life <= 0) continue;
      b.life -= dt;
      if (b.at.y > b.floor) {
        // Leaves sink at a metre or so a second, swinging from side to side
        const drag = Math.exp(-dt * 2.6);
        const swing = Math.sin(WIND_TIME.value * 3.1 + i);
        b.v.set((b.v.x - 0.7) * drag + 0.7 + swing * dt * 3, (b.v.y + 1.25) * drag - 1.25, (b.v.z - 0.5) * drag + 0.5 + Math.cos(WIND_TIME.value * 2.7 + i) * dt * 3);
        b.at.addScaledVector(b.v, dt);
        b.turn.x += b.spin.x * dt;
        b.turn.y += b.spin.y * dt;
        if (b.at.y <= b.floor) {
          b.floor = this.ground(b.at.x, b.at.z) + 0.015;
          b.at.y = b.floor;
          b.turn.set(-Math.PI / 2, 0, b.turn.y);
        }
      }
      if (b.life > 0) alive = true;
      this.flying.setMatrixAt(i, b.life > 0 ? this.m.compose(b.at, this.q.setFromEuler(b.turn), this.v.setScalar(b.size * Math.min(1, b.life))) : NOWHERE);
    }
    this.flying.instanceMatrix.needsUpdate = true;
    this.bitsAlive = this.flying.visible = alive;
    for (const f of this.settling) {
      const { push } = this.fallen[f.tree.shape];
      const left = push.getZ(f.slot) * Math.exp(-dt * 2.5);
      push.setZ(f.slot, left < 0.002 ? 0 : left);
      push.needsUpdate = true;
      if (left < 0.002) this.settling.delete(f);
    }
  }

  private clear(f: Felled) {
    const set = this.fallen[f.tree.shape];
    set.bark.setMatrixAt(f.slot, NOWHERE);
    set.bark.setMatrixAt(f.slot + MOST_DOWN, NOWHERE);
    set.leaves.setMatrixAt(f.slot, NOWHERE);
    set.push.setXYZ(f.slot, 0, 0, 0);
    this.roots.setMatrixAt(f.slot, NOWHERE);
    this.holes.setMatrixAt(f.slot, NOWHERE);
    for (const mesh of [set.bark, set.leaves, this.roots, this.holes]) mesh.instanceMatrix.needsUpdate = true;
    this.settling.delete(f);
    if (f.log) {
      // The list is indexed by length: out of the way is enough while driving, reset() tidies up
      f.log.broken = new THREE.Vector3();
      f.log.awake = false;
    }
  }

  /** Every tree back on its feet. The obstacles themselves have been put back already. */
  reset() {
    const logs = new Set<Obstacle>();
    for (const f of this.down) {
      this.clear(f);
      if (f.log) logs.add(f.log);
    }
    this.down.length = 0;
    for (const t of this.trees) {
      if (t.obstacle) t.obstacle.jolt = 0;
      if (t.down) { t.down = false; this.show(t); }
    }
    const { items } = this.obstacles;
    for (let i = items.length - 1; i >= 0; i--) if (logs.has(items[i])) items.splice(i, 1);
    for (const t of this.shaking) t.shake = undefined;
    this.shaking.clear();
    for (const b of this.bits) b.life = 0;
    for (let i = 0; i < FLYING; i++) this.flying.setMatrixAt(i, NOWHERE);
    this.flying.instanceMatrix.needsUpdate = true;
    this.bitsAlive = this.flying.visible = this.stirring = false;
    this.focus.set(Infinity, Infinity);
  }

  dispose() {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.bark.dispose();
    this.group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
  }
}

const paintWith = (g: THREE.BufferGeometry, shade: (x: number, y: number, z: number) => number[], size: number) => {
  const p = g.attributes.position;
  g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: p.count }, (_, i) => shade(p.getX(i), p.getY(i), p.getZ(i))).flat(), size));
  return g;
};

/** Disc of soil and roots that comes up with the trunk, radius 1 */
function rootPlate() {
  const g = new THREE.SphereGeometry(0.86, 30, 14, 0, Math.PI * 2, Math.PI * 0.4, Math.PI * 0.6);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const a = Math.atan2(z, x);
    // Roots stick out like spokes
    const spoke = 1 + 0.28 * Math.max(0, Math.sin(a * 7 + 1)) ** 3 * Math.hypot(x, z) + 0.14 * Math.sin(a * 13 + y * 9) + 0.08 * Math.sin(x * 23 + z * 17);
    const lump = 1 + 0.11 * Math.sin(x * 31 + y * 13) * Math.sin(z * 29 + y * 19);
    p.setXYZ(i, x * spoke * lump, Math.min(0.02, y * 0.5 * spoke * lump + 0.05), z * spoke * lump);
  }
  // Torn roots, thick and thin
  const spikes = Array.from({ length: 26 }, (_, i) => {
    const long = 0.35 + hash(i, 1, 2) * 0.5;
    const spike = new THREE.ConeGeometry(0.02 + hash(i, 3, 4) * 0.045, long, 5, 3).translate(0, long / 2, 0);
    const q = spike.attributes.position;
    for (let k = 0; k < q.count; k++) q.setX(k, q.getX(k) + 0.12 * Math.sin((q.getY(k) / long) * 3 + i) * q.getY(k));
    const a = i * 2.39996, down = 0.1 + hash(i, 5, 6) * 1.1;
    const way = new THREE.Vector3(Math.cos(a) * Math.cos(down), -Math.sin(down), Math.sin(a) * Math.cos(down));
    return spike.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, way)).translate(way.x * 0.68, way.y * 0.38, way.z * 0.68);
  });
  const all = mergeGeometries([g, ...spikes])!;
  all.computeVertexNormals();
  return paintWith(all, (x, y, z) => { const v = 0.65 + 0.5 * Math.abs(Math.sin(x * 9 + y * 17) * Math.cos(z * 11)); return [v, v * 0.94, v * 0.85]; }, 3);
}

function hole() {
  const g = new THREE.RingGeometry(0, 1, 20, 3).rotateX(-Math.PI / 2);
  return paintWith(g, (x, _, z) => [1, 1, 1, Math.hypot(x, z) > 0.95 ? 0 : 0.95], 4);
}

/** One leaf out of the picture, as a small tilted square */
function singleLeaf() {
  const g = new THREE.PlaneGeometry(0.15, 0.15);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.125 - 0.016 + uv.getX(i) * 0.034, 0.915 + uv.getY(i) * 0.068);
  g.setAttribute('aSway', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  return g;
}
