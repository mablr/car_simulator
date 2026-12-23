import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Obstacle, ObstacleSet } from '../physics/obstacles';
import type { Blow } from '../physics/vehicle';
import { CRATER, Marks, stage } from '../render/wounds';
import type { Break } from './breakage';
import { type Limb, Timber, type Wood } from '../physics/timber';
import { barkMaterial, leafMaterial, piecesDepth, TREE_FOCUS, WIND_TIME } from '../render/foliage';
import { chosenQuality } from '../render/quality';
import { noiseTexture } from './kit';
import { PALM, SHRUB, SMALL, TALL, TRUNK, treeShapes, trunkRadius, type TreeShape } from './treeShapes';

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
  palm?: boolean;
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

/** Bark and wood knocked off a trunk. `kJ` is all it has taken there, `fresh` what has not yet thrown out chips. */
interface Gash { t: Tree; m: THREE.Matrix4; at: THREE.Vector3; way: THREE.Vector3; kJ: number; fresh: number; quiet: number; age: number; slot: number }
const GASHES = 24;

interface Square {
  x0: number; x1: number; z0: number; z1: number;
  trees: Tree[];
  light: { trunk: THREE.InstancedMesh; leaves: THREE.InstancedMesh }[];
  /** Outlines on the horizon: leafy trees, palms */
  far: (THREE.InstancedMesh | undefined)[];
  casts: boolean;
}

/** Something that has come down: a tree, or a limb off one */
interface Piece {
  tree: Tree;
  body: Timber;
  /** Where the whole tree stood, or lay, when this became a piece of its own */
  base: THREE.Matrix4;
  /** Place among the fallen of its shape */
  slot: number;
  /** One bit for each part still on it */
  parts: number;
  /** Torn out with its roots, rather than snapped: which root plate, or -1 */
  plate: number;
  stump: number;
  hushed: number;
}

const SQUARE = 160;
const SHADE_SQ = 175 * 175;
/** How many trees are drawn in full and how far away at most, where the mere outlines take over, m, and how many torn limbs may lie about */
const FULL = {
  low: { most: 18, reach: 34, horizon: 130, limbs: 8 },
  medium: { most: 50, reach: 54, horizon: 185, limbs: 20 },
  high: { most: 120, reach: 80, horizon: 240, limbs: 40 },
};
const MOST_DOWN = 12;
const FLYING = 170;
/** The trunk snaps this far above the ground, m */
const BREAK_AT = 0.2;
const ALL_PARTS = 0xffff;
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
  /** Bits of wood that have come off since somebody last emptied the list */
  readonly chips: Break[] = [];
  private readonly gashes = new Marks(sleeve(), true, GASHES);
  private hurt: Gash[] = [];
  private nextGash = 0;
  private readonly byTrunk = new Map<Obstacle, Tree>();
  private readonly shapes: TreeShape[];
  private readonly trees: Tree[] = [];
  private readonly squares: Square[] = [];
  private readonly budget = FULL[chosenQuality()];
  private readonly full: { bark: THREE.InstancedMesh; leaves: THREE.InstancedMesh; push: THREE.InstancedBufferAttribute; kind: THREE.InstancedBufferAttribute; shown: Tree[] }[] = [];
  private readonly fallen: { bark: THREE.InstancedMesh; leaves: THREE.InstancedMesh; push: THREE.InstancedBufferAttribute; kind: THREE.InstancedBufferAttribute; cut: THREE.InstancedBufferAttribute; parts: THREE.InstancedBufferAttribute; taken: boolean[] }[] = [];
  private readonly roots: THREE.InstancedMesh;
  private readonly holes: THREE.InstancedMesh;
  private readonly flying: THREE.InstancedMesh;
  private readonly bits: { at: THREE.Vector3; v: THREE.Vector3; spin: THREE.Vector3; turn: THREE.Euler; life: number; size: number; floor: number }[] = [];
  private nextBit = 0;
  private bitsAlive = false;
  private readonly shaking = new Set<Tree>();
  private readonly down: Piece[] = [];
  private readonly torn: Piece[] = [];
  private edge = 0;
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
    this.group.add(this.gashes.mesh);
    const keep = <T extends THREE.BufferGeometry>(g: T) => (this.geometries.push(g), g);
    const leaf = { full: leafMaterial('full'), light: leafMaterial('light'), far: leafMaterial('far'), felled: leafMaterial('felled') };
    const bark = { full: barkMaterial('full', this.bark), light: barkMaterial('light', this.bark), felled: barkMaterial('felled', this.bark) };
    const depth = { bark: piecesDepth(false), leaves: piecesDepth(true) };
    this.materials.push(...Object.values(leaf), ...Object.values(bark), ...Object.values(depth));
    for (const s of this.shapes) for (const g of [s.bark, s.leaves, s.barkLight, s.leavesLight, s.leavesFar]) keep(g);

    const squares = new Map<string, Tree[]>();
    planted.forEach((p, id) => {
      const { x, z, y, height } = p;
      const luck = (k: number) => hash(x, z, k);
      const shape = p.palm ? PALM : height < 3.5 ? SHRUB : height > 11.5 + luck(0) * 2 ? TALL : SMALL;
      const s = this.shapes[shape];
      const spread = p.palm ? (2 + height * 0.13) * (0.92 + luck(1) * 0.16) : Math.min(height * (shape === SHRUB ? 0.5 : 0.32), shape === SHRUB ? 1.5 : widest) * (0.88 + luck(1) * 0.26);
      const [wide, tall] = [spread / s.spread, height / s.height];
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3(x, y - 0.04, z), new THREE.Quaternion().setFromAxisAngle(UP, luck(2) * 6.28), new THREE.Vector3(wide, tall, wide));
      // Neighbours tend to be of one kind
      const kind = p.palm ? 4 : shape === SHRUB ? 2 : (luck(3) < 0.75 ? Math.floor(hash(Math.floor(x / 70), Math.floor(z / 70), 9) * 4) : Math.floor(luck(4) * 4));
      const [light, warm] = [0.98 + luck(5) * 0.34, luck(6)];
      const tree: Tree = {
        ...p, id, shape, kind, matrix, radius: spread, index: 0, farIndex: 0, slot: -1, down: false, square: undefined!,
        leaf: new THREE.Color(light * (0.94 + warm * 0.24), light, light * (1.04 - warm * 0.2)),
        bark: [new THREE.Color(1.12, 1.08, 0.95), new THREE.Color(0.86, 0.82, 0.76), new THREE.Color(0.95, 0.93, 0.9), new THREE.Color(1.02, 1.04, 1.03), new THREE.Color(1.22, 1.16, 1.04)][kind].multiplyScalar(0.85 + luck(7) * 0.25),
      };
      this.trees.push(tree);
      if (p.obstacle) this.byTrunk.set(p.obstacle, tree);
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
      const square: Square = { x0: Math.min(...xs) - 6, x1: Math.max(...xs) + 6, z0: Math.min(...zs) - 6, z1: Math.max(...zs) + 6, trees: list, light, far: [], casts: false };
      this.shapes.forEach((s, shape) => {
        const own = list.filter((t) => t.shape === shape);
        own.forEach((t, i) => (t.index = i));
        if (!own.length) { light.push(undefined!); return; }
        const meshes = { trunk: add(s.barkLight, bark.light, own, false), leaves: add(s.leavesLight, leaf.light, own, true) };
        meshes.trunk.receiveShadow = meshes.leaves.receiveShadow = true;
        light.push(meshes);
      });
      // One outline does for all leafy trees on the horizon, and one for the palms
      list.forEach((t) => (t.square = square));
      for (const shape of [TALL, PALM]) {
        const own = list.filter((t) => (t.shape === PALM) === (shape === PALM));
        if (!own.length) { square.far.push(undefined); continue; }
        const far = add(this.shapes[shape].leavesFar, leaf.far, own, true);
        own.forEach((t, i) => {
          t.farIndex = i;
          far.setMatrixAt(i, this.farPose(t));
        });
        far.computeBoundingSphere();
        square.far.push(far);
      }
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
      if (i === SHRUB) { this.fallen.push(undefined!); return; }
      const size = MOST_DOWN * 2 + this.budget.limbs;
      const [p2, k2, cut, parts] = [room(size, 3), room(size, 1), room(size, 1), room(size, 1)];
      const down = { push: p2, kind: k2, cut, parts, taken: new Array<boolean>(size).fill(false), bark: pool(s.bark, bark.felled, size, { aPush: p2, aCut: cut, aParts: parts }), leaves: pool(s.leaves, leaf.felled, size, { aPush: p2, aKind: k2, aParts: parts }) };
      down.bark.castShadow = down.leaves.castShadow = true;
      down.bark.customDepthMaterial = depth.bark;
      down.leaves.customDepthMaterial = depth.leaves;
      this.fallen.push(down);
    });

    const soil = new THREE.MeshStandardMaterial({ color: 0x43382b, roughness: 1, vertexColors: true, envMapIntensity: 0.4 });
    const pit = new THREE.MeshStandardMaterial({ color: 0x33281c, roughness: 1, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    const flying = leafMaterial('loose');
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
    if (t.shape === PALM) return t.matrix;
    const tall = this.shapes[TALL];
    return this.m.copy(t.matrix).scale(this.v.set(this.shapes[t.shape].spread / tall.spread, this.shapes[t.shape].height / tall.height, this.shapes[t.shape].spread / tall.spread));
  }

  /** Decide which trees are drawn in full, and which squares in what detail */
  look(px: number, pz: number) {
    this.focus.set(px, pz);
    const near: { t: Tree; d: number }[] = [];
    const { most, reach, horizon } = this.budget;
    for (const s of this.squares) {
      const dx = Math.max(s.x0 - px, px - s.x1, 0), dz = Math.max(s.z0 - pz, pz - s.z1, 0);
      const d2 = dx * dx + dz * dz;
      const farthest = Math.hypot(Math.max(px - s.x0, s.x1 - px), Math.max(pz - s.z0, s.z1 - pz));
      // Each tree fades between its ways of being drawn; a square only has to offer all that may show
      for (const far of s.far) if (far) far.visible = farthest > horizon * 0.7;
      const close = d2 < (horizon + 3) ** 2, casts = d2 < SHADE_SQ;
      for (const l of s.light) if (l) {
        l.leaves.visible = close;
        l.trunk.visible = d2 < (horizon + 93) ** 2;
        l.trunk.castShadow = l.leaves.castShadow = casts;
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
    this.edge = edge;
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
    const focus = TREE_FOCUS.value;
    const fresh = this.focus.x === Infinity;
    // Two metres change nothing
    if ((car.x - this.focus.x) ** 2 + (car.z - this.focus.y) ** 2 > 4) this.look(car.x, car.z);
    // The lists are up to two metres old: fade a little inside them. In a wood the circle opens gently.
    const edge = Math.max(1, this.edge - 2.5);
    focus.set(car.x, car.z, fresh ? edge : Math.min(edge, focus.z + dt * 14), this.budget.horizon);
    if (dt <= 0) return;

    for (const f of this.full) for (let i = 0; i < f.shown.length; i++) {
      const t = f.shown[i];
      const dx = t.x - car.x, dz = t.z - car.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 100) continue;
      const o = t.obstacle;
      if (!o) this.brush(t, dx, dz, Math.sqrt(d2), car, velocity, dt);
      else if (o.broken) this.falls.push({ t, v: o.broken });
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

    this.splinter(dt);
    this.stirring = false;
    for (const f of this.down) this.follow(f, velocity, dt);
    for (const f of this.torn) this.follow(f, velocity, dt);
    this.settle(dt);
    if (this.bitsAlive) this.blow(dt);
  }

  /** A blow against a trunk scrapes the bark, then strips it, then bites into the wood. @returns whether it hit a tree */
  bruise(b: Blow) {
    const t = this.byTrunk.get(b.on);
    if (!t) return false;
    const kJ = b.work / 1000;
    if (kJ < 0.02 || b.push <= 0 || t.down) return true;
    const at = this.v.copy(b.at).divideScalar(b.push);
    const way = this.w.copy(b.normal).setY(0).normalize();
    let g = this.hurt.find((o) => o.t === t && o.way.dot(way) > 0.6);
    if (!g) {
      const slot = this.nextGash++ % GASHES;
      this.hurt = this.hurt.filter((o) => o.slot !== slot);
      this.hurt.push((g = { t, m: new THREE.Matrix4(), at: at.clone(), way: way.clone(), kJ: 0, fresh: 0, quiet: 0, age: 0, slot }));
    }
    g.kJ += kJ;
    g.fresh += kJ;
    g.quiet = 0;
    const share = Math.min(1, kJ / g.kJ);
    g.at.lerp(at, share);
    g.way.lerp(way, share).normalize();
    this.gash(g);
    return true;
  }

  private gash(g: Gash) {
    const { t } = g;
    const s = this.shapes[t.shape];
    const { path, r0, r1 } = s.trunk;
    const [wide, tall] = [t.radius / s.spread, t.height / s.height];
    const cell = stage(g.kJ);
    const high = Math.min(1.9, Math.max(0.26, 0.24 * Math.cbrt(g.kJ)));
    const middle = Math.max(g.at.y - t.y, high * 0.46);
    // The trunk as it is drawn at that height
    const y = middle / tall;
    let k = 1;
    while (k < path.length - 1 && path[k].y < y) k++;
    const f = (y - path[k - 1].y) / (path[k].y - path[k - 1].y);
    const core = path[k - 1].clone().lerp(path[k], f).setY(y).applyMatrix4(t.matrix);
    // Its roots spread it at the foot, more to some sides than to others
    const [sin, cos] = [t.matrix.elements[8] / wide, t.matrix.elements[0] / wide];
    const a = Math.atan2(-(g.way.x * sin + g.way.z * cos), g.way.x * cos - g.way.z * sin);
    const bulge = Math.max(...[-0.5, 0, 0.5].map((o) => 0.75 + 0.45 * Math.sin((a + o) * 5 + 1)));
    const ring = (n: number) => (r0 + ((r1 - r0) * n) / (path.length - 1)) * (1 + 0.55 * Math.max(0, 1 - (path[n].y - path[0].y) / (r0 * 5)) ** 2 * bulge);
    const r = (ring(k - 1) + (ring(k) - ring(k - 1)) * f) * wide * 1.02 + 0.004;
    g.m.makeBasis(new THREE.Vector3(g.way.z, 0, -g.way.x), UP, g.way).scale(this.w.set(r, high, r)).setPosition(core);
    this.gashes.set(g.slot, cell === CRATER ? CRATER + (g.slot % 2) : cell, g.m);
  }

  private splinter(dt: number) {
    for (const g of this.hurt) if (g.fresh) {
      g.quiet += dt;
      g.age += dt;
      if (g.quiet < 0.05 && g.age < 0.15) continue;
      const size = Math.min(1, Math.cbrt(g.fresh) / 8);
      if (g.fresh > 0.8) this.chips.push({ kind: 'wood', at: g.at.clone().addScaledVector(g.way, 0.1), v: g.way.clone().multiplyScalar(1 + 3 * size), size: size * 0.8 });
      g.fresh = g.age = 0;
      // The wood that is gone no longer holds: the next blow finds a weaker tree
      const o = g.t.obstacle!;
      o.wear = Math.min(0.5, (0.5 * g.kJ) / (o.breakForce * 0.0002));
    }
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

  private readonly falls: { t: Tree; v: THREE.Vector3 }[] = [];

  private show(t: Tree) {
    const { light, far } = t.square;
    const { trunk, leaves } = light[t.shape];
    trunk.setMatrixAt(t.index, t.down ? NOWHERE : t.matrix);
    leaves.setMatrixAt(t.index, t.down ? NOWHERE : t.matrix);
    const outline = far[t.shape === PALM ? 1 : 0]!;
    outline.setMatrixAt(t.farIndex, t.down ? NOWHERE : this.farPose(t));
    trunk.instanceMatrix.needsUpdate = leaves.instanceMatrix.needsUpdate = outline.instanceMatrix.needsUpdate = true;
  }

  /** Take a place among the fallen of a shape, and show `parts` of the tree there */
  private lay(t: Tree, parts: number, cut: number) {
    const set = this.fallen[t.shape];
    const slot = set.taken.indexOf(false);
    set.taken[slot] = true;
    set.kind.setX(slot, t.kind);
    set.cut.setX(slot, cut);
    set.parts.setX(slot, parts);
    set.push.setXYZ(slot, 0, 0, 0);
    set.bark.setColorAt(slot, t.bark);
    set.leaves.setColorAt(slot, t.leaf);
    this.pose(t, slot, t.matrix);
    this.refresh(set);
    return slot;
  }

  private refresh(set: (typeof this.fallen)[number]) {
    set.bark.count = set.leaves.count = set.taken.lastIndexOf(true) + 1;
    set.bark.visible = set.leaves.visible = set.bark.count > 0;
    for (const a of [set.kind, set.cut, set.parts, set.push, set.bark.instanceColor!, set.leaves.instanceColor!]) a.needsUpdate = true;
  }

  private pose(t: Tree, slot: number, matrix: THREE.Matrix4) {
    const set = this.fallen[t.shape];
    set.bark.setMatrixAt(slot, matrix);
    set.leaves.setMatrixAt(slot, matrix);
    set.bark.instanceMatrix.needsUpdate = set.leaves.instanceMatrix.needsUpdate = true;
  }

  /** The tree gives way: from here on it is a body of its own */
  private drop({ t, v }: (typeof this.falls)[number]) {
    if (this.down.length >= MOST_DOWN) this.clear(this.down.shift()!);
    t.down = true;
    this.shaking.delete(t);
    t.shake = undefined;
    this.show(t);
    const s = this.shapes[t.shape];
    const uprooted = t.soil && hash(t.x, t.z, 11) < (t.palm ? 0.35 : 0.65);
    const [wide, tall] = [t.radius / s.spread, t.height / s.height];
    const at = (p: THREE.Vector3) => p.clone().applyMatrix4(t.matrix);
    const wood: Wood[] = [];
    const feet: ConstructorParameters<typeof Timber>[1] = [];
    const weights: { at: THREE.Vector3; mass: number }[] = [];

    // The trunk, in four lengths
    const { path, r0, r1 } = s.trunk;
    const last = path.length - 1;
    const r = Math.max(trunkRadius(t.height, t.palm), r0 * wide);
    const foot = path[0].clone().lerp(path[1], -path[0].y / (path[1].y - path[0].y)).setY(uprooted ? 0 : BREAK_AT / tall);
    let from = at(foot);
    const bottom = from.clone(), top = at(path[last]);
    // Not under the ground to begin with, or it would be thrown up
    if (!uprooted) feet.push({ at: from.clone(), r: Math.min(r * 0.9, BREAK_AT), limb: null, grip: 0.6 });
    for (let i = 1; i <= 4; i++) {
      const k = Math.round((last * i) / 4);
      const to = at(path[k]);
      const thick = r + (r1 * wide - r) * ((i - 0.5) / 4);
      wood.push({ a: from, b: to, r: thick, limb: null });
      weights.push({ at: from.clone().lerp(to, 0.5), mass: 900 * Math.PI * thick * thick * from.distanceTo(to) });
      feet.push({ at: to.clone(), r: thick * 0.9, limb: null, grip: 0.6 });
      from = to;
    }
    s.limbs.forEach((l, part) => {
      const [a, b] = [at(l.from), at(l.to)];
      const [thick, long, bushy] = [l.r * wide, a.distanceTo(b), l.spread * wide];
      const mass = 350 * Math.PI * thick * thick * long + (t.palm ? 5 : 3 * bushy * bushy);
      const limb: Limb = { part, strength: t.palm ? 900 : Math.max(400, (32e6 * Math.PI * thick ** 3) / (4 * long)), mass, load: 0, torn: false, byCar: false };
      wood.push({ a, b, r: thick * 0.7, limb });
      for (const [c, d] of l.twigs) wood.push({ a: at(c), b: at(d), r: 0.02, limb });
      weights.push({ at: b.clone(), mass });
      feet.push({ at: b.clone(), r: bushy * 0.15, limb, grip: 0.5 });
    });
    if (uprooted) {
      const plate = r * 5.2;
      weights.push({ at: bottom.clone(), mass: 260 * Math.PI * plate * plate });
      for (let i = 0; i < 8; i++) feet.push({ at: bottom.clone().add(new THREE.Vector3(Math.cos(i * 0.785) * plate * 0.35, 0.1, Math.sin(i * 0.785) * plate * 0.35)), r: 0.1, limb: null, grip: 0.95 });
    }

    const body = new Timber(wood, feet, weights, top.clone().sub(bottom));
    if (uprooted) body.root(bottom, t.obstacle!.breakForce * 0.8, r * 9);
    // The bumper takes the foot of it along
    this.v.copy(v).setY(0).multiplyScalar(uprooted ? 0.06 : 0.4);
    body.kick(this.w.copy(bottom).setY(t.y + 0.5), this.v);
    const speed = Math.hypot(v.x, v.z) || 1;
    body.way.set(v.z / speed, 0, -v.x / speed);
    this.obstacles.add(body);

    const slot = this.lay(t, ALL_PARTS, uprooted ? 0 : BREAK_AT / tall);
    // What is left standing
    const stump = uprooted ? -1 : this.lay(t, 1 << TRUNK, -BREAK_AT / tall);
    let plate = -1;
    if (uprooted) {
      plate = 0;
      while (this.down.some((f) => f.plate === plate)) plate++;
      this.m.compose(this.v.set(t.x, t.y + 0.02, t.z), this.q.setFromUnitVectors(UP, this.slope(t.x, t.z)), this.w.setScalar(r * 6.5));
      this.holes.setMatrixAt(plate, this.m);
      this.holes.instanceMatrix.needsUpdate = true;
      this.holes.visible = true;
    }
    const piece: Piece = { tree: t, body, base: t.matrix, slot, parts: ALL_PARTS, plate, stump, hushed: 0 };
    this.down.push(piece);
    this.place(piece);
    this.shed(t, 60);
    this.thud = Math.max(this.thud, 0.85);
  }

  private slope(x: number, z: number) {
    const e = 0.8;
    return this.w.set(this.ground(x - e, z) - this.ground(x + e, z), 2 * e, this.ground(x, z - e) - this.ground(x, z + e)).normalize();
  }

  /** Where the drawing of a piece goes, given where its body is */
  private whereabouts(f: Piece, out: THREE.Matrix4) {
    const { origin, position, rotation } = f.body;
    out.compose(position, rotation, this.one);
    return out.multiply(this.m2.makeTranslation(-origin.x, -origin.y, -origin.z)).multiply(f.base);
  }

  private place(f: Piece) {
    const { tree: t } = f;
    this.pose(t, f.slot, this.whereabouts(f, this.m));
    if (f.stump !== -2) for (const g of this.hurt) if (g.t === t) {
      this.gashes.set(g.slot, this.gashes.cellOf(g.slot), this.m2.copy(t.matrix).invert().premultiply(this.m).multiply(g.m));
    }
    if (f.plate < 0) return;
    const s = this.shapes[t.shape];
    const r = Math.max(trunkRadius(t.height, t.palm), s.trunk.r0 * (t.radius / s.spread)) * 5.2;
    this.m.scale(this.v.set((r * s.spread) / t.radius, (r * s.height) / t.height, (r * s.spread) / t.radius));
    this.roots.setMatrixAt(f.plate, this.m);
    this.roots.instanceMatrix.needsUpdate = true;
    this.roots.visible = true;
  }

  private follow(f: Piece, car: THREE.Vector3, dt: number) {
    const { body } = f;
    if (!body.awake) return;
    this.stirring = true;
    f.hushed -= dt;
    this.place(f);
    if (f.stump === -2) { body.knock = 0; return; }
    for (const limb of body.limbs) if (limb.torn && f.parts & (1 << limb.part)) this.tear(f, limb, car);
    if (body.knock > 1.6 && f.hushed <= 0) {
      // The crown lands: it cracks, bounces and loses leaves
      this.thud = Math.max(this.thud, Math.min(1, 0.3 + body.knock * 0.06 + f.tree.height * 0.02));
      this.shed(f.tree, 45, body);
      this.rustle(f, 0.1);
      f.hushed = 0.35;
    }
    body.knock = 0;
  }

  /** A limb breaks off and goes its own way */
  private tear(f: Piece, limb: Limb, car: THREE.Vector3) {
    const { tree: t, body } = f;
    f.parts &= ~(1 << limb.part);
    const set = this.fallen[t.shape];
    set.parts.setX(f.slot, f.parts);
    set.parts.needsUpdate = true;
    if (this.torn.length >= this.budget.limbs) this.clear(this.torn.shift()!);
    const own = body.sticks.filter((s) => s.limb === limb);
    const wood = own.map((s) => ({ a: s.A.clone(), b: s.B.clone(), r: s.r, limb: null }));
    const feet = [{ at: wood[0].a.clone(), r: wood[0].r, limb: null, grip: 0.6 }, ...wood.map((w) => ({ at: w.b.clone(), r: 0.07, limb: null, grip: 0.6 }))];
    const part = new Timber(wood, feet, [{ at: wood[0].a.clone(), mass: limb.mass * 0.4 }, { at: wood[0].b.clone(), mass: limb.mass * 0.6 }], wood[0].b.clone().sub(wood[0].a));
    body.velocityAt(part.position, part.velocity);
    part.spin.copy(body.spin);
    // Off the bumper it goes with the car; off the ground it just stays behind
    if (limb.byCar) part.velocity.lerp(car, 0.6);
    else { part.fresh = false; part.velocity.multiplyScalar(0.5); part.spin.multiplyScalar(0.4); }
    this.obstacles.add(part);
    const piece: Piece = { tree: t, body: part, base: this.whereabouts(f, new THREE.Matrix4()), slot: this.lay(t, 1 << limb.part, 0), parts: 1 << limb.part, plate: -1, stump: -2, hushed: 0 };
    this.torn.push(piece);
    this.place(piece);
    this.rustle(piece, 0.08);
    this.shed(t, 8, part);
    this.thud = Math.max(this.thud, 0.35);
  }

  private rustle(f: Piece, much: number) {
    const { push } = this.fallen[f.tree.shape];
    push.setXYZ(f.slot, 0, 0, much);
    push.needsUpdate = true;
    this.settling.add(f);
  }
  private readonly settling = new Set<Piece>();

  private settle(dt: number) {
    for (const f of this.settling) {
      const { push } = this.fallen[f.tree.shape];
      const left = push.getZ(f.slot) * Math.exp(-dt * 2.5);
      push.setZ(f.slot, left < 0.002 ? 0 : left);
      push.needsUpdate = true;
      if (left < 0.002) this.settling.delete(f);
    }
  }

  /** Leaves come off, from the crown or from around a fallen piece */
  private shed(t: Tree, count: number, f?: Timber) {
    if (t.palm) count = Math.round(count * 0.15);
    for (let i = 0; i < count; i++) {
      const b = this.bits[this.nextBit];
      this.nextBit = (this.nextBit + 1) % FLYING;
      const a = Math.random() * 6.28, out = Math.sqrt(Math.random()) * t.radius;
      b.at.set(t.x + Math.cos(a) * out, t.y + t.height * (t.obstacle ? 0.32 + Math.random() * 0.5 : 0.2 + Math.random() * 0.8), t.z + Math.sin(a) * out);
      if (f) {
        const s = f.sticks[Math.floor(Math.random() * f.sticks.length)];
        b.at.copy(s.A).lerp(s.B, 0.4 + Math.random() * 0.6).add(this.v.set(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5));
      }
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
  }

  private clear(f: Piece) {
    if (f.stump !== -2) this.hurt = this.hurt.filter((g) => g.t !== f.tree || void this.gashes.hide(g.slot));
    const set = this.fallen[f.tree.shape];
    for (const slot of [f.slot, f.stump]) if (slot >= 0) {
      set.taken[slot] = false;
      this.pose(f.tree, slot, NOWHERE);
    }
    this.refresh(set);
    if (f.plate >= 0) for (const mesh of [this.roots, this.holes]) {
      mesh.setMatrixAt(f.plate, NOWHERE);
      mesh.instanceMatrix.needsUpdate = true;
    }
    this.settling.delete(f);
    this.obstacles.remove(f.body);
  }

  /** Every tree back on its feet. The obstacles themselves have been put back already. */
  reset() {
    for (const f of [...this.down, ...this.torn]) this.clear(f);
    this.down.length = this.torn.length = 0;
    this.hurt = [];
    this.chips.length = this.nextGash = 0;
    this.gashes.clear();
    for (const t of this.trees) {
      if (t.obstacle) t.obstacle.jolt = 0;
      if (t.down) { t.down = false; this.show(t); }
    }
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
    this.gashes.dispose();
    this.group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
  }
}

/** The side of a trunk that faces +z, radius 1 and height 1 */
function sleeve() {
  return new THREE.CylinderGeometry(1, 1, 1, 14, 1, true, -1.35, 2.7);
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
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (0.125 - 0.016 + uv.getX(i) * 0.034) * 0.8, 0.915 + uv.getY(i) * 0.068);
  g.setAttribute('aSway', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0], 4));
  return g;
}
