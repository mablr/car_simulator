import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Obstacle, ObstacleSet } from '../physics/obstacles';
import type { Blow } from '../physics/vehicle';
import { CRATER, Marks, sleeve, stage } from '../render/wounds';
import type { Break } from './breakage';
import { type Limb, Timber, type Wood } from '../physics/timber';
import { barkMaterial, canopyAoMaterial, leafMaterial, piecesDepth, standingDepth, TREE_CLOSE, TREE_FADE, TREE_FOCUS, WIND_TIME } from '../render/foliage';
import { bend, FIXED, type Form, formOf, SHAPELY, STIFF } from '../render/treeForm';
import { chosenQuality, COST, isHandheld } from '../render/quality';
import { noiseTexture } from './kit';
import { EUCALYPTUS, GORSE, PALM, PINE, SHRUB, SMALL, SPRUCE, TALL, TRUNK, treeShapes, trunkRadius, type TreeShape, type TreeSpecies } from './treeShapes';
import { still } from './scatter';

export type { TreeSpecies };
export type TreeBiome = 'default' | 'portugal';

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
  /** Optional explicit species override */
  species?: TreeSpecies;
}

interface Tree extends Planted {
  id: number;
  shape: number;
  radius: number;
  kind: number;
  matrix: THREE.Matrix4;
  leaf: THREE.Color;
  bark: THREE.Color;
  farCell: FarCell;
  farIndex: number;
  shake?: Shake;
  down: boolean;
}

/** How far the top is out of place, m, how fast that changes, and how much the limbs rattle */
interface Shake { x: number; z: number; vx: number; vz: number; rattle: number; last: number }

/** Bark and wood knocked off a trunk. `kJ` is all it has taken there, `fresh` what has not yet thrown out chips. */
interface Gash { t: Tree; m: THREE.Matrix4; at: THREE.Vector3; way: THREE.Vector3; kJ: number; fresh: number; quiet: number; age: number; slot: number }

/** Trees that stand close together, to find those around the car quickly */
interface Square { x0: number; x1: number; z0: number; z1: number; trees: Tree[] }

/** Trees of one shape as one way of drawing shows them. Trunks and crowns stand in the same places, in the same order. `middle` is where they are when it comes to what is drawn first. */
interface Drawn { bark: THREE.InstancedMesh; leaves: THREE.InstancedMesh; middle: THREE.Vector3; kind?: THREE.InstancedBufferAttribute; push?: THREE.InstancedBufferAttribute }

/** Coarse spatial cell for distant horizon silhouettes (`trees:far`), never shadow-casting */
interface FarCell {
  x0: number; x1: number; z0: number; z1: number;
  /** Outlines on the horizon: broadleaf/shrubs, palms, high-crown pines/eucalyptus (only non-empty groups allocated) */
  far: (THREE.InstancedMesh | undefined)[];
  /** The same with fewer, larger clumps, for when a whole tree is but a few dots high */
  forms: [near: THREE.BufferGeometry, away: THREE.BufferGeometry][];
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

const SQUARE = 240;
const FAR_CELL = 480;
const AWAY = 420;
const LOOK_MOVE_SQ = 16;
const EDGE_MARGIN = 4.5;
/** How many trees are drawn twig by twig and with leaves of their own, how far away at most, and where the mere outlines take over, m */
const FULL = {
  low: { twigs: 9, close: 20, most: 26, reach: 40, horizon: 130 },
  high: { twigs: 34, close: 36, most: 120, reach: 80, horizon: 240 },
};
/** The lists of what a camera sees are used again until it has moved this far, m, or turned this much, rad */
const SLACK = 2.5, SLACK_TURN = 0.03;
/** The trunk snaps this far above the ground, m */
const BREAK_AT = 0.2;
const ALL_PARTS = 0xffff;
const UP = new THREE.Vector3(0, 1, 0);
const NOWHERE = new THREE.Matrix4().makeScale(0, 0, 0);

/** Horizon silhouettes: broadleaf/shrubs share TALL, palms use PALM, high-crown pines & eucalyptus share PINE, spruces are cones */
const FAR_SHAPES = [TALL, PALM, PINE, SPRUCE] as const;
const farGroupOf = (shape: number) =>
  shape === PALM ? 1 : shape === PINE || shape === EUCALYPTUS ? 2 : shape === SPRUCE ? 3 : 0;
const speciesOf = (shape: number): TreeSpecies =>
  shape === PALM ? 'palm' : shape === PINE ? 'pine' : shape === EUCALYPTUS ? 'eucalyptus' : shape === GORSE ? 'gorse' : shape === SPRUCE ? 'spruce' : 'broadleaf';

const stiffnessOf = (shape: number) => (shape === PALM ? FIXED : shape === SPRUCE ? STIFF : SHAPELY);

const hash = (x: number, z: number, k: number) => {
  const s = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453;
  return s - Math.floor(s);
};

function pickShape(p: Planted, luck: (k: number) => number, biome: TreeBiome) {
  const { x, z, height } = p;
  if (p.palm || p.species === 'palm') return PALM;
  if (p.species === 'pine') return PINE;
  if (p.species === 'eucalyptus') return EUCALYPTUS;
  if (p.species === 'gorse') return GORSE;
  if (p.species === 'spruce') return SPRUCE;
  if (p.species === 'broadleaf' || biome !== 'portugal') {
    return height < 3.4 ? SHRUB : height > 11.5 + luck(0) * 2 ? TALL : SMALL;
  }
  // Northern Portugal / Serra de Fafe mountain flora
  if (height < 3.4) return GORSE;
  const mix = luck(8) < 0.32 ? hash(Math.floor(x / 40), Math.floor(z / 40), 13) : luck(9);
  if (height >= 10) {
    // Tall slopes: ~55% Maritime Pine, ~30% Blue Gum Eucalyptus, ~15% Iberian oak/broadleaf
    if (mix < 0.55) return PINE;
    if (mix < 0.85) return EUCALYPTUS;
    return height > 12.5 + luck(0) * 2 ? TALL : SMALL;
  }
  // Medium trees (3.4..10 m): young Maritime Pines, Eucalyptus, and Iberian olive/scrub oaks
  if (mix < 0.45) return PINE;
  if (mix < 0.7) return EUCALYPTUS;
  return SMALL;
}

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

function uploadRange(attr: THREE.BufferAttribute, count: number) {
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, count);
  attr.needsUpdate = true;
}

/** One clump in three, each that much larger */
function fewer(g: THREE.BufferGeometry) {
  const index = g.index!, p = g.attributes.position;
  const out = new THREE.BufferGeometry();
  const kept: number[] = [], at = Float32Array.from(p.array);
  for (let i = 0; i + 3 < p.count; i += 12) {
    const mean = (c: (k: number) => number) => (c(i) + c(i + 1) + c(i + 2) + c(i + 3)) / 4;
    const middle = [mean((k) => p.getX(k)), mean((k) => p.getY(k)), mean((k) => p.getZ(k))];
    for (let k = i * 3; k < i * 3 + 12; k++) at[k] = middle[k % 3] + (at[k] - middle[k % 3]) * 1.5;
  }
  // Six corners of two triangles for each clump of four points
  for (let i = 0; i < index.count; i += 18) for (let k = i; k < Math.min(i + 6, index.count); k++) kept.push(index.getX(k));
  for (const [name, a] of Object.entries(g.attributes)) out.setAttribute(name, a);
  out.setAttribute('position', new THREE.BufferAttribute(at, 3));
  out.setIndex(kept);
  // Only what is drawn is worth sending
  return mergeVertices(out.toNonIndexed(), 1e-6);
}

function swapNear(trees: Tree[], d2: Float64Array, i: number, j: number) {
  const td = d2[i];
  d2[i] = d2[j];
  d2[j] = td;
  const tt = trees[i];
  trees[i] = trees[j];
  trees[j] = tt;
}

/** In-place zero-allocation QuickSelect partitioning [lo..hi] around the k-th smallest distance² */
function selectK(trees: Tree[], d2: Float64Array, lo: number, hi: number, k: number) {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (d2[mid] < d2[lo]) swapNear(trees, d2, lo, mid);
    if (d2[hi] < d2[lo]) swapNear(trees, d2, lo, hi);
    if (d2[mid] < d2[hi]) swapNear(trees, d2, mid, hi);
    const pivot = d2[hi];
    let i = lo;
    let j = hi - 1;
    while (true) {
      while (i <= j && d2[i] < pivot) i++;
      while (j >= i && d2[j] > pivot) j--;
      if (i >= j) break;
      swapNear(trees, d2, i, j);
      i++;
      j--;
    }
    swapNear(trees, d2, i, hi);
    if (i === k) return;
    if (i < k) lo = i + 1;
    else hi = i - 1;
  }
}

/** In-place zero-allocation sort for the small active `full` shortlist (<= 120 trees) */
function sortNear(trees: Tree[], d2: Float64Array, lo: number, hi: number) {
  if (hi - lo <= 16) {
    for (let i = lo + 1; i <= hi; i++) {
      const td = d2[i];
      const tt = trees[i];
      let j = i - 1;
      while (j >= lo && d2[j] > td) {
        d2[j + 1] = d2[j];
        trees[j + 1] = trees[j];
        j--;
      }
      d2[j + 1] = td;
      trees[j + 1] = tt;
    }
    return;
  }
  const mid = (lo + hi) >> 1;
  if (d2[mid] < d2[lo]) swapNear(trees, d2, lo, mid);
  if (d2[hi] < d2[lo]) swapNear(trees, d2, lo, hi);
  if (d2[mid] < d2[hi]) swapNear(trees, d2, mid, hi);
  const pivot = d2[hi];
  let i = lo;
  let j = hi - 1;
  while (true) {
    while (i <= j && d2[i] < pivot) i++;
    while (j >= i && d2[j] > pivot) j--;
    if (i >= j) break;
    swapNear(trees, d2, i, j);
    i++;
    j--;
  }
  swapNear(trees, d2, i, hi);
  if (lo < i - 1) sortNear(trees, d2, lo, i - 1);
  if (i + 1 < hi) sortNear(trees, d2, i + 1, hi);
}

/** Trees that move in the wind, shudder when hit, and snap or keel over when hit hard enough */
export class Trees {
  readonly group = still(new THREE.Group());
  /** Something large is moving, so shadows must follow */
  stirring = false;
  /** What has cracked, fallen or rustled since somebody last emptied the list */
  readonly events: Break[] = [];
  private readonly budget = FULL[chosenQuality()];
  private readonly cost = COST[chosenQuality()];
  private readonly gashes = new Marks(sleeve(), true, this.cost.gashes);
  private hurt: Gash[] = [];
  private nextGash = 0;
  private readonly byTrunk = new Map<Obstacle, Tree>();
  private readonly shapes: TreeShape[];
  private readonly trees: Tree[] = [];
  private readonly squares: Square[] = [];
  private readonly farCells: FarCell[] = [];
  private readonly nearTrees: Tree[] = [];
  private nearD2 = new Float64Array(256);
  /** Of these, how many are drawn in any detail, and from where on without their twigs, m */
  private nearCount = 0;
  private close = 0;
  private readonly full: (Required<Drawn> & { shown: Tree[] } | undefined)[] = [];
  /** Those a little further off */
  private readonly mid: (Drawn & { shown: Tree[] } | undefined)[] = [];
  /** Lighter ones for the middle distance */
  private readonly light: (Drawn | undefined)[] = [];
  /** What throws the shadows, for each lamp */
  private readonly shade: (Drawn | undefined)[][] = [[], []];
  private readonly shadeCounts: Int32Array[] = [];
  /** By tree: middle and radius of the ball around it, matrix, colours of bark and leaves */
  private readonly balls: Float32Array;
  private readonly poses: Float32Array;
  private readonly tints: [bark: Float32Array, leaves: Float32Array];
  /** Trees within sight of the car: first those that still show their crown, then mere trunks */
  private around = new Int32Array(1024);
  private crowns = 0;
  private near = 0;
  private readonly planes = new Float64Array(24);
  private readonly frustum = new THREE.Frustum();
  private readonly fallen: ({ bark: THREE.InstancedMesh; leaves: THREE.InstancedMesh; push: THREE.InstancedBufferAttribute; kind: THREE.InstancedBufferAttribute; cut: THREE.InstancedBufferAttribute; parts: THREE.InstancedBufferAttribute; home: THREE.InstancedBufferAttribute; taken: boolean[] } | undefined)[] = [];
  private readonly roots: THREE.InstancedMesh;
  private readonly holes: THREE.InstancedMesh;
  private readonly flying: THREE.InstancedMesh;
  /** Soft shade on the ground under every tree in range, chosen whenever the lists are */
  private readonly ao: THREE.InstancedMesh;
  /** By tree: how its shade lies and how dark it is */
  private readonly aoPoses: Float32Array;
  private readonly aoParams: Float32Array;
  /** What the lists of trees in view were last made for */
  private readonly seen = { camera: null as THREE.Camera | null, at: new THREE.Vector3(), way: new THREE.Vector3(), up: new THREE.Vector3(), lens: new THREE.Matrix4(), focus: new THREE.Vector2(), close: 0, edge: 0, stale: true };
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
  private readonly aoScale = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);

  constructor(planted: Planted[], private readonly obstacles: ObstacleSet, private readonly ground: (x: number, z: number) => number, widest: number, biome: TreeBiome = 'default') {
    this.shapes = treeShapes();
    this.group.add(this.gashes.mesh);
    const keep = <T extends THREE.BufferGeometry>(g: T) => (this.geometries.push(g), g);
    const leaf = { full: leafMaterial('full'), mid: leafMaterial('mid'), light: leafMaterial('light'), far: leafMaterial('far'), felled: leafMaterial('felled') };
    const bark = { full: barkMaterial('full', this.bark), mid: barkMaterial('mid', this.bark), light: barkMaterial('light', this.bark), felled: barkMaterial('felled', this.bark) };
    const depth = { bark: piecesDepth(false), leaves: piecesDepth(true), standingBark: standingDepth(), standing: standingDepth(), standingPine: standingDepth(3), standingPalm: standingDepth(4) };
    // Needles have a picture of their own
    const needles = planted.some((p) => p.species === 'spruce') ? { full: leafMaterial('full', true), mid: leafMaterial('mid', true), light: leafMaterial('light', true), far: leafMaterial('far', true), felled: leafMaterial('felled', true) } : leaf;
    const foliage = (shape: number) => (shape === SPRUCE ? needles : leaf);
    if (needles !== leaf) this.materials.push(...Object.values(needles));
    this.materials.push(...Object.values(leaf), ...Object.values(bark), ...Object.values(depth));
    for (const s of this.shapes) for (const g of [s.bark, s.leaves, s.barkMid, s.leavesMid, s.barkLight, s.leavesLight, s.leavesFar]) keep(g);

    const squares = new Map<string, Tree[]>();
    const farGroups = new Map<string, Tree[]>();
    const countByShape = new Int32Array(this.shapes.length);
    const breakable = new Uint8Array(this.shapes.length);
    planted.forEach((p, id) => {
      const { x, z, y, height } = p;
      const luck = (k: number) => hash(x, z, k);
      const shape = pickShape(p, luck, biome);
      const s = this.shapes[shape];
      const spread = shape === PALM
        ? (2 + height * 0.13) * (0.92 + luck(1) * 0.16)
        : shape === PINE
          ? Math.min(height * 0.29, widest * 0.95) * (0.86 + luck(1) * 0.28)
          : shape === EUCALYPTUS
            ? Math.min(height * 0.2, widest * 0.78) * (0.86 + luck(1) * 0.28)
            : shape === SPRUCE
              ? Math.min(height * 0.185, 4.2) * (0.86 + luck(1) * 0.3)
            : shape === GORSE
              ? Math.min(height * 0.92, 2.2) * (0.84 + luck(1) * 0.34)
              : Math.min(height * (shape === SHRUB ? 0.5 : 0.32), shape === SHRUB ? 1.5 : widest) * (0.88 + luck(1) * 0.26);
      const [wide, tall] = [spread / s.spread, height / s.height];
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3(x, y - 0.04, z), new THREE.Quaternion().setFromAxisAngle(UP, luck(2) * 6.28), new THREE.Vector3(wide, tall, wide));
      // Neighbours tend to be of one kind; 0 to 2 are broad leaves, 3 pine needles, 4 palms and gums
      const kind = shape === PALM || shape === EUCALYPTUS
        ? 4
        : shape === SPRUCE
          ? 0
        : shape === PINE || shape === GORSE
          ? 3
          : biome === 'portugal' && shape !== SHRUB
            ? (luck(3) < 0.55 ? 2 : 1)
            : shape === SHRUB
              ? 2
              : (luck(3) < 0.75 ? Math.floor(hash(Math.floor(x / 70), Math.floor(z / 70), 9) * 3) : Math.floor(luck(4) * 3));
      let leafColor: THREE.Color;
      let barkColor: THREE.Color;
      if (shape === PINE) {
        const tone = (0.84 + luck(5) * 0.28) * (height < 10 ? 1.08 : 1);
        const warm = luck(6);
        // Deep Mediterranean Maritime Pine green & warm cinnamon-brown rough bark
        leafColor = new THREE.Color(tone * (0.58 + warm * 0.14), tone * (0.8 + warm * 0.12), tone * (0.84 - warm * 0.12));
        barkColor = new THREE.Color(1.3, 0.74, 0.48).multiplyScalar(0.86 + luck(7) * 0.24);
      } else if (shape === EUCALYPTUS) {
        const tone = 0.88 + luck(5) * 0.24;
        const glaucous = luck(6);
        // Grey-green eucalyptus foliage, some with a silvery bloom, & pale grey-tan peeling bark
        leafColor = new THREE.Color(tone * (1 + glaucous * 0.14), tone * (1.04 + glaucous * 0.12), tone * (1.5 + glaucous * 0.4));
        barkColor = new THREE.Color(1.46, 1.44, 1.36).multiplyScalar(0.88 + luck(7) * 0.22);
      } else if (shape === SPRUCE) {
        const tone = 0.86 + luck(5) * 0.36;
        const blue = luck(6);
        // From yellowish young green to the blue-black of old ones, on scaly red-brown bark
        leafColor = new THREE.Color(tone * (1.12 - blue * 0.3), tone * (1.06 - blue * 0.1), tone * (0.86 + blue * 0.34));
        barkColor = new THREE.Color(0.8, 0.7, 0.62).multiplyScalar(0.82 + luck(7) * 0.26);
      } else if (shape === GORSE) {
        const tone = 0.88 + luck(5) * 0.26;
        const warm = luck(6);
        const bloom = luck(10);
        // ~35% golden-yellow flowering gorse (Tojo), ~40% warm olive-green, ~25% bronze-green mountain heather (Urze)
        leafColor = bloom < 0.35
          ? new THREE.Color(tone * (2.65 + warm * 0.55), tone * (1.46 + warm * 0.22), tone * (0.24 + warm * 0.08))
          : bloom < 0.75
            ? new THREE.Color(tone * (0.98 + warm * 0.18), tone * (0.9 + warm * 0.14), tone * (0.5 + warm * 0.14))
            : new THREE.Color(tone * (1.36 + warm * 0.2), tone * (0.78 + warm * 0.14), tone * (0.54 + warm * 0.16));
        barkColor = new THREE.Color(0.78, 0.7, 0.56).multiplyScalar(0.85 + luck(7) * 0.24);
      } else if (biome === 'portugal' && shape !== PALM && shape !== SHRUB) {
        const tone = 0.88 + luck(5) * 0.26;
        const warm = luck(6);
        const olive = height < 10 && luck(10) < 0.45;
        // Iberian olive / scrub oak & cork oak tones
        leafColor = olive
          ? new THREE.Color(tone * (1.0 + warm * 0.12), tone * (1.06 + warm * 0.12), tone * (1.4 + warm * 0.28))
          : new THREE.Color(tone * (0.9 + warm * 0.18), tone * (0.9 + warm * 0.12), tone * (0.72 - warm * 0.1));
        barkColor = (olive ? new THREE.Color(0.94, 0.92, 0.86) : new THREE.Color(0.9, 0.86, 0.78)).multiplyScalar(0.85 + luck(7) * 0.24);
      } else {
        const [light, warm] = [0.98 + luck(5) * 0.34, luck(6)];
        leafColor = new THREE.Color(light * (0.94 + warm * 0.24), light, light * (1.04 - warm * 0.2));
        barkColor = [new THREE.Color(1.12, 1.08, 0.95), new THREE.Color(0.86, 0.82, 0.76), new THREE.Color(0.95, 0.93, 0.9), new THREE.Color(1.02, 1.04, 1.03), new THREE.Color(1.22, 1.16, 1.04)][kind].multiplyScalar(0.85 + luck(7) * 0.25);
      }
      const tree: Tree = {
        ...p, id, shape, kind, matrix, radius: spread, farIndex: 0, down: false, farCell: undefined!,
        leaf: leafColor,
        bark: barkColor,
      };
      countByShape[shape]++;
      if (p.obstacle) breakable[shape] = 1;
      this.trees.push(tree);
      if (p.obstacle) this.byTrunk.set(p.obstacle, tree);
      const key = `${Math.floor(x / SQUARE)}/${Math.floor(z / SQUARE)}`;
      (squares.get(key) ?? squares.set(key, []).get(key)!).push(tree);
      const farKey = `${Math.floor(x / FAR_CELL)}/${Math.floor(z / FAR_CELL)}`;
      (farGroups.get(farKey) ?? farGroups.set(farKey, []).get(farKey)!).push(tree);
    });

    const outlines = (g: THREE.BufferGeometry, trees: Tree[], shape: number) => {
      const kinds = new THREE.InstancedBufferAttribute(Float32Array.from(trees, (t) => t.kind), 1);
      const mesh = new THREE.InstancedMesh(keep(withRoom(g, { aKind: kinds })), foliage(shape).far, trees.length);
      for (let i = 0; i < trees.length; i++) {
        const t = trees[i];
        mesh.setMatrixAt(i, this.farPose(t));
        mesh.setColorAt(i, t.leaf);
      }
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      return mesh;
    };

    const boundsOf = (list: Tree[]) => {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let i = 0; i < list.length; i++) {
        const { x, z } = list[i];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (z < z0) z0 = z;
        if (z > z1) z1 = z;
      }
      return { x0: x0 - 6, x1: x1 + 6, z0: z0 - 6, z1: z1 + 6 };
    };

    for (const list of squares.values()) this.squares.push({ ...boundsOf(list), trees: list });

    const n = this.trees.length;
    this.balls = new Float32Array(n * 4);
    this.poses = new Float32Array(n * 16);
    this.tints = [new Float32Array(n * 3), new Float32Array(n * 3)];
    for (const t of this.trees) {
      this.balls.set([t.x, t.y + t.height * 0.5, t.z, Math.hypot(t.height * 0.5, t.radius * 1.3) * 1.1 + 0.9], t.id * 4);
      t.matrix.toArray(this.poses, t.id * 16);
      t.bark.toArray(this.tints[0], t.id * 3);
      t.leaf.toArray(this.tints[1], t.id * 3);
    }

    const sparse = FAR_SHAPES.map((shape) => keep(fewer(this.shapes[shape].leavesFar)));
    // Super-batch distant horizon silhouettes into 480 m cells (never shadow-casting, clean frustum culling)
    for (const list of farGroups.values()) {
      const b = boundsOf(list);
      const cell: FarCell = { x0: b.x0, x1: b.x1, z0: b.z0, z1: b.z1, far: [], forms: [] };
      for (let i = 0; i < list.length; i++) list[i].farCell = cell;
      FAR_SHAPES.forEach((farShape, groupIndex) => {
        const own = list.filter((t) => farGroupOf(t.shape) === groupIndex);
        if (!own.length) { cell.far.push(undefined); cell.forms.push(undefined!); return; }
        for (let i = 0; i < own.length; i++) own[i].farIndex = i;
        const far = outlines(this.shapes[farShape].leavesFar, own, farShape);
        cell.far.push(far);
        const kinds = far.geometry.attributes.aKind as THREE.InstancedBufferAttribute;
        cell.forms.push([far.geometry, farShape === PALM ? far.geometry : keep(withRoom(sparse[groupIndex], { aKind: kinds }))]);
      });
      this.farCells.push(cell);
    }

    const pool = (g: THREE.BufferGeometry, mat: THREE.Material, most: number, attributes: Record<string, THREE.InstancedBufferAttribute>) => {
      const mesh = new THREE.InstancedMesh(keep(withRoom(g, attributes)), mat, most);
      mesh.setColorAt(0, new THREE.Color());
      mesh.count = 0;
      // three.js puts everything in place for a mesh before it finds that there is none of it. Many of these never get any.
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.boundingSphere = new THREE.Sphere();
      mesh.matrixAutoUpdate = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      return mesh;
    };
    const room = (most: number, size: number) => new THREE.InstancedBufferAttribute(new Float32Array(most * size), size).setUsage(THREE.DynamicDrawUsage);
    /** One list of places for both the trunks and the crowns */
    const share = <T extends Omit<Drawn, 'middle'>>(d: T, most: number): T & Drawn => {
      d.bark.instanceMatrix = d.leaves.instanceMatrix = room(most, 16);
      // Nothing may count on the size of this ball: it only says what is drawn first
      d.bark.boundingSphere = d.leaves.boundingSphere;
      return Object.assign(d, { middle: d.bark.boundingSphere!.center });
    };
    this.shapes.forEach((s, i) => {
      const count = countByShape[i];
      if (!count) { for (const list of [this.full, this.mid, this.light, this.fallen, ...this.shade]) list.push(undefined); return; }
      const cap = Math.min(this.budget.twigs, count), midCap = Math.min(this.budget.most, count);
      const push = room(cap, 3), kind = room(cap, 1), midKind = room(midCap, 1), lightKind = room(count, 1);
      this.full.push(share({ push, kind, shown: [], bark: pool(s.bark, bark.full, cap, { aPush: push }), leaves: pool(s.leaves, foliage(i).full, cap, { aPush: push, aKind: kind }) }, cap));
      this.mid.push(share({ kind: midKind, shown: [], bark: pool(s.barkMid, bark.mid, midCap, {}), leaves: pool(s.leavesMid, foliage(i).mid, midCap, { aKind: midKind }) }, midCap));
      this.light.push(share({ kind: lightKind, bark: pool(s.barkLight, bark.light, count, {}), leaves: pool(s.leavesLight, foliage(i).light, count, { aKind: lightKind }) }, count));
      // Low scrub throws none worth the work
      this.shade.forEach((list, lamp) => list.push(i === SHRUB || i === GORSE ? undefined : this.caster(share({ bark: pool(s.barkLight, bark.light, count, {}), leaves: pool(s.leavesLight, foliage(i).light, count, {}) }, count), i, lamp, depth)));
      if (!breakable[i]) { this.fallen.push(undefined); return; }
      const size = this.cost.trees * 2 + this.cost.limbs;
      const [p2, k2, cut, parts, home] = [room(size, 3), room(size, 1), room(size, 1), room(size, 1), room(size, 2)];
      const down = { push: p2, kind: k2, cut, parts, home, taken: new Array<boolean>(size).fill(false), bark: pool(s.bark, bark.felled, size, { aPush: p2, aCut: cut, aParts: parts, aHome: home }), leaves: pool(s.leaves, foliage(i).felled, size, { aPush: p2, aKind: k2, aParts: parts, aHome: home }) };
      down.bark.castShadow = down.leaves.castShadow = true;
      down.bark.customDepthMaterial = depth.bark;
      down.leaves.customDepthMaterial = depth.leaves;
      this.fallen.push(down);
    });

    for (const _ of this.shade) this.shadeCounts.push(new Int32Array(this.shapes.length));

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
    this.roots = still(rootPlate(), soil, this.cost.trees);
    this.roots.castShadow = true;
    this.holes = still(hole(), pit, this.cost.trees);
    const bit = singleLeaf();
    bit.setAttribute('aKind', new THREE.InstancedBufferAttribute(Float32Array.from({ length: this.cost.leaves }, (_, i) => i % 3), 1));
    this.flying = still(bit, flying, this.cost.leaves);
    for (let i = 0; i < this.cost.leaves; i++) {
      this.flying.setColorAt(i, new THREE.Color(1.1, 1.05, 0.8));
      this.bits.push({ at: new THREE.Vector3(), v: new THREE.Vector3(), spin: new THREE.Vector3(), turn: new THREE.Euler(), life: 0, size: 1, floor: 0 });
    }

    // Soft shade under every tree. Only those in range are sent, see `look`.
    const handheld = isHandheld();
    const aoCount = Math.max(1, n);
    this.aoPoses = new Float32Array(aoCount * 16);
    this.aoParams = new Float32Array(aoCount * 4);
    for (const t of this.trees) {
      const [canopyStr, coreSharp, coreStr] = aoProfileOf(t.shape);
      this.aoParams.set([canopyStr, coreSharp, coreStr, hash(t.x, t.z, 17) * 6.283], t.id * 4);
      this.aoPose(t, this.m).toArray(this.aoPoses, t.id * 16);
    }
    const aoGeo = keep(new THREE.CircleGeometry(1.04, 8).rotateX(-Math.PI / 2));
    aoGeo.setAttribute('aAo', room(aoCount, 4));
    const aoMat = canopyAoMaterial(handheld ? 0.78 : 0.92);
    this.materials.push(aoMat);
    this.ao = new THREE.InstancedMesh(aoGeo, aoMat, aoCount);
    this.ao.name = 'tree-shade';
    this.ao.instanceMatrix = room(aoCount, 16);
    this.ao.count = 0;
    this.ao.visible = false;
    // It lies all around the car
    this.ao.frustumCulled = false;
    this.ao.boundingSphere = new THREE.Sphere();
    this.ao.castShadow = false;
    this.ao.receiveShadow = false;
    this.ao.matrixAutoUpdate = false;
    this.group.add(this.ao);
  }

  /** Canopy ground AO contact disc matrix aligned to the local terrain slope */
  private aoPose(t: Tree, out: THREE.Matrix4) {
    const r = aoRadiusOf(t);
    const e = Math.max(0.8, r * 0.45);
    const n = this.w.set(
      this.ground(t.x - e, t.z) - this.ground(t.x + e, t.z),
      2 * e,
      this.ground(t.x, t.z - e) - this.ground(t.x, t.z + e),
    ).normalize();
    return out.compose(
      this.v.set(t.x + n.x * 0.03, t.y + n.y * 0.03, t.z + n.z * 0.03),
      this.q.setFromUnitVectors(UP, n),
      this.aoScale.set(r, 1, r),
    );
  }

  /** Small trees and shrubs on the horizon wear the outline of a tall one, scaled to size */
  private farPose(t: Tree) {
    const farShape = FAR_SHAPES[farGroupOf(t.shape)];
    if (t.shape === farShape) return t.matrix;
    const ref = this.shapes[farShape];
    return this.m.copy(t.matrix).scale(this.v.set(this.shapes[t.shape].spread / ref.spread, this.shapes[t.shape].height / ref.height, this.shapes[t.shape].spread / ref.spread));
  }

  /** Seen by one lamp only, and by no camera */
  private caster(d: Drawn, shape: number, lamp: number, depth: { standingBark: THREE.Material; standing: THREE.Material; standingPine: THREE.Material; standingPalm: THREE.Material }) {
    for (const mesh of [d.bark, d.leaves]) {
      mesh.castShadow = true;
      mesh.customDepthMaterial = mesh === d.bark ? depth.standingBark : shape === PINE ? depth.standingPine : shape === PALM || shape === EUCALYPTUS ? depth.standingPalm : depth.standing;
      mesh.onBeforeShadow = (_r, _o, _c, eye) => { mesh.count = eye.userData.lamp === lamp ? this.shadeCounts[lamp][shape] : 0; };
      mesh.onAfterShadow = () => { mesh.count = 0; };
    }
    return d;
  }

  /** Decide which trees are drawn in full, and which are near enough to be drawn as trees at all */
  look(px: number, pz: number) {
    this.focus.set(px, pz);
    const { twigs, close, most, reach, horizon } = this.budget;
    this.seen.stale = true;
    const farMin = Math.max(0, horizon * 0.72 - 5);
    const farMinSq = farMin * farMin;
    for (let i = 0; i < this.farCells.length; i++) {
      const c = this.farCells[i];
      const fx = Math.max(px - c.x0, c.x1 - px);
      const fz = Math.max(pz - c.z0, c.z1 - pz);
      const vis = fx * fx + fz * fz > farMinSq;
      const far = c.far;
      const nx = Math.max(c.x0 - px, px - c.x1, 0), nz = Math.max(c.z0 - pz, pz - c.z1, 0);
      const away = nx * nx + nz * nz > AWAY * AWAY ? 1 : 0;
      for (let g = 0; g < far.length; g++) {
        const m = far[g];
        if (!m) continue;
        m.visible = vis;
        m.geometry = c.forms[g][away];
      }
    }

    const crownSq = (horizon + 5) * (horizon + 5);
    const trunkSq = (horizon + 95) * (horizon + 95);
    const reachSq = reach * reach;
    let nearCount = 0;
    this.crowns = this.near = 0;
    if (this.around.length < this.trees.length) this.around = new Int32Array(this.trees.length);
    const { around } = this;
    let trunks = around.length;
    for (let i = 0; i < this.squares.length; i++) {
      const s = this.squares[i];
      const dx = Math.max(s.x0 - px, px - s.x1, 0);
      const dz = Math.max(s.z0 - pz, pz - s.z1, 0);
      if (dx * dx + dz * dz > trunkSq) continue;
      const sTrees = s.trees;
      for (let j = 0; j < sTrees.length; j++) {
        const t = sTrees[j];
        if (t.down) continue;
        const tdx = t.x - px;
        const tdz = t.z - pz;
        const td2 = tdx * tdx + tdz * tdz;
        if (td2 < crownSq) around[this.crowns++] = t.id;
        else if (td2 < trunkSq && t.shape !== SHRUB && t.shape !== GORSE) around[--trunks] = t.id;
        if (td2 < reachSq) {
          if (nearCount === this.nearD2.length) {
            const next = new Float64Array(this.nearD2.length * 2);
            next.set(this.nearD2);
            this.nearD2 = next;
          }
          this.nearTrees[nearCount] = t;
          this.nearD2[nearCount] = td2;
          nearCount++;
        }
      }
    }
    // The trunks were collected from the other end
    around.copyWithin(this.crowns, trunks);
    this.near = this.crowns + around.length - trunks;

    // In a dense wood the circle shrinks, so none goes missing between the two ways of drawing
    let edgeSq = reachSq;
    let limit = nearCount;
    if (nearCount > most) {
      selectK(this.nearTrees, this.nearD2, 0, nearCount - 1, most);
      edgeSq = this.nearD2[most];
      limit = most;
    }
    if (limit > 1) sortNear(this.nearTrees, this.nearD2, 0, limit - 1);
    this.edge = nearCount > most ? Math.sqrt(edgeSq) : reach;
    this.close = Math.min(this.edge, limit > twigs ? Math.min(close, Math.sqrt(this.nearD2[twigs])) : close);
    this.nearCount = limit;

    for (const list of [this.full, this.mid]) for (const f of list) if (f) f.shown.length = 0;
    // The circle may still be opening
    const [whole, twigless] = [this.close, Math.max(0, Math.min(TREE_CLOSE.value, this.close - EDGE_MARGIN) * TREE_FADE - SLACK - 4)];
    for (let i = 0; i < limit; i++) {
      if (this.nearD2[i] >= edgeSq) break;
      const t = this.nearTrees[i];
      const d2 = this.nearD2[i];
      if (i < twigs && d2 < whole * whole) this.full[t.shape]!.shown.push(t);
      if (d2 > twigless * twigless) this.mid[t.shape]!.shown.push(t);
    }

    // The shade below them fades out within the same circle
    const params = this.ao.geometry.attributes.aAo as THREE.InstancedBufferAttribute;
    const to = this.ao.instanceMatrix.array as Float32Array, how = params.array as Float32Array;
    for (let i = 0; i < this.crowns; i++) {
      const id = around[i];
      for (let k = 0, from = id * 16, at = i * 16; k < 16; k++) to[at + k] = this.aoPoses[from + k];
      for (let k = 0; k < 4; k++) how[i * 4 + k] = this.aoParams[id * 4 + k];
    }
    this.ao.count = this.crowns;
    this.ao.visible = this.crowns > 0;
    if (this.crowns) {
      uploadRange(this.ao.instanceMatrix, this.crowns * 16);
      uploadRange(params, this.crowns * 4);
    }
  }

  private setPlanes(f: THREE.Frustum) {
    const planes = this.planes;
    const src = f.planes;
    for (let i = 0; i < 6; i++) {
      const p = src[i];
      const n = p.normal;
      const o = i * 4;
      planes[o] = n.x;
      planes[o + 1] = n.y;
      planes[o + 2] = n.z;
      planes[o + 3] = p.constant;
    }
  }

  /** @param slack how much further than the edge of the picture still counts, m */
  private sees(id: number, slack = 0) {
    const { planes, balls } = this;
    const i = id * 4;
    const x = balls[i], y = balls[i + 1], z = balls[i + 2], r = -balls[i + 3] - slack;
    for (let p = 0; p < 24; p += 4) if (planes[p] * x + planes[p + 1] * y + planes[p + 2] * z + planes[p + 3] < r) return false;
    return true;
  }

  private put(d: Drawn, slot: number, id: number) {
    const { poses, tints } = this;
    const to = d.bark.instanceMatrix.array as Float32Array;
    for (let i = slot * 16, from = id * 16, end = i + 16; i < end; i++, from++) to[i] = poses[from];
    if (!d.kind) return;
    d.kind.array[slot] = this.trees[id].kind;
    const wood = d.bark.instanceColor!.array, green = d.leaves.instanceColor!.array;
    for (let c = 0; c < 3; c++) {
      wood[slot * 3 + c] = tints[0][id * 3 + c];
      green[slot * 3 + c] = tints[1][id * 3 + c];
    }
  }

  private send(d: Drawn, trunks: number, crowns: number) {
    d.bark.count = trunks;
    d.leaves.count = crowns;
    d.bark.visible = trunks > 0;
    d.leaves.visible = crowns > 0;
    if (!trunks) return;
    uploadRange(d.bark.instanceMatrix, trunks * 16);
    if (d.kind) {
      uploadRange(d.bark.instanceColor!, trunks * 3);
      if (crowns) {
        uploadRange(d.kind, crowns);
        uploadRange(d.leaves.instanceColor!, crowns * 3);
      }
    }
    if (d.push) uploadRange(d.push, trunks * 3);
  }

  /** Where leaves keep the sky out, five numbers a tree: x, z, from and to which height, and how wide */
  shelter(): Float32Array {
    const tall = this.trees.filter((t) => t.height > 3.4);
    const foot = (shape: number) => ({ [PALM]: 0.8, [PINE]: 0.55, [EUCALYPTUS]: 0.45, [SPRUCE]: 0.12 }[shape] ?? 0.3);
    return Float32Array.from(tall.flatMap((t) => [t.x, t.z, t.y + t.height * foot(t.shape), t.y + t.height, t.radius]));
  }

  private readonly counts = new Int32Array(8);
  private readonly crownCounts = new Int32Array(8);

  /** Whether the lists of what was seen last still hold for this camera */
  private holds(camera: THREE.Camera) {
    const { seen, m2 } = this;
    const e = camera.matrixWorldInverse.elements;
    // Rows of the turned world: up and backwards of the camera, and where it is
    this.v.set(e[2], e[6], e[10]);
    this.w.set(e[1], e[5], e[9]);
    m2.copy(camera.matrixWorldInverse).invert();
    const [x, y, z] = [m2.elements[12], m2.elements[13], m2.elements[14]];
    const still = !seen.stale && !this.shaking.size && seen.camera === camera
      && (seen.at.x - x) ** 2 + (seen.at.y - y) ** 2 + (seen.at.z - z) ** 2 < (SLACK * 0.8) ** 2
      && seen.way.distanceToSquared(this.v) < (SLACK_TURN * 0.8) ** 2 && seen.up.distanceToSquared(this.w) < (SLACK_TURN * 0.8) ** 2
      && (seen.focus.x - TREE_FOCUS.value.x) ** 2 + (seen.focus.y - TREE_FOCUS.value.y) ** 2 < (SLACK * 0.8) ** 2
      && Math.abs(seen.edge - TREE_FOCUS.value.z) < 1 && Math.abs(seen.close - TREE_CLOSE.value) < 1
      && seen.lens.equals(camera.projectionMatrix);
    if (still) return true;
    seen.stale = false;
    seen.camera = camera;
    seen.at.set(x, y, z);
    seen.way.copy(this.v);
    seen.up.copy(this.w);
    seen.lens.copy(camera.projectionMatrix);
    seen.focus.set(TREE_FOCUS.value.x, TREE_FOCUS.value.y);
    seen.edge = TREE_FOCUS.value.z;
    seen.close = TREE_CLOSE.value;
    return false;
  }

  /**
   * Call before each picture is drawn: only trees that this camera sees are sent to be drawn, and only those whose
   * shadow falls into a map that is about to be renewed. `lamps` are the wide light and the fine one around the car.
   * @param renewing whether this picture renews any shadows at all
   */
  view(camera: THREE.Camera, lamps: readonly (THREE.DirectionalLight | undefined)[], renewing = true) {
    if (!this.holds(camera)) this.choose(camera);
    const { around, counts, trees } = this;
    this.shade.forEach((list, lamp) => {
      const light = lamps[lamp];
      const due = renewing && !!light?.castShadow && light.shadow.needsUpdate;
      counts.fill(0);
      if (due) {
        light.shadow.camera.userData.lamp = lamp;
        light.shadow.updateMatrices(light);
        this.setPlanes(light.shadow.getFrustum());
        for (let i = 0; i < this.near; i++) {
          const id = around[i];
          const { shape } = trees[id];
          const d = list[shape];
          if (d && this.sees(id)) this.put(d, counts[shape]++, id);
        }
      }
      this.shadeCounts[lamp].set(counts.subarray(0, list.length));
      list.forEach((d, shape) => {
        if (!d) return;
        this.send(d, counts[shape], counts[shape]);
        d.bark.count = d.leaves.count = 0;
      });
    });
  }

  private choose(camera: THREE.Camera) {
    const { frustum, around, balls, counts, crownCounts, trees, seen } = this;
    this.setPlanes(frustum.setFromProjectionMatrix(this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem, camera.reversedDepth));
    const { x: fx, y: fz, z: edge } = TREE_FOCUS.value;
    const close = TREE_CLOSE.value;
    const eyes = seen.at;
    const list = (all: typeof this.mid, from: number, to: number) => {
      const [least, most] = [Math.max(0, from - SLACK) ** 2, (to + SLACK) ** 2];
      for (const f of all) {
        if (!f) continue;
        let n = 0;
        const { shown } = f;
        for (let i = 0; i < shown.length; i++) {
          const t = shown[i];
          const d2 = (t.x - fx) ** 2 + (t.z - fz) ** 2;
          if (d2 >= most || d2 < least || !this.sees(t.id, SLACK + 3)) continue;
          if (!n) f.middle.set(t.x, t.y, t.z);
          this.put(f, n, t.id);
          if (f.push) {
            // A blow bends the whole tree
            const { shake } = t;
            const k = 1 / (t.height * t.height);
            if (shake) f.push.setXYZ(n, shake.x * k, shake.z * k, shake.rattle);
            else f.push.setXYZ(n, 0, 0, 0);
          }
          n++;
        }
        if (n || f.bark.count) this.send(f, n, n);
      }
    };
    list(this.full, 0, close);
    list(this.mid, close * TREE_FADE, edge);
    // Those closest are drawn with leaves of their own and nothing else
    const inner = Math.max(0, edge * TREE_FADE - SLACK) ** 2;
    const { nearest } = this;
    counts.fill(0);
    nearest.fill(Infinity);
    for (let i = 0; i < this.near; i++) {
      if (i === this.crowns) crownCounts.set(counts);
      const id = around[i];
      const x = balls[id * 4], z = balls[id * 4 + 2];
      const d2 = (x - fx) ** 2 + (z - fz) ** 2;
      if (d2 <= inner) continue;
      const e2 = (x - eyes.x) ** 2 + (z - eyes.z) ** 2;
      // Turning by a little moves what is far away by a lot
      if (!this.sees(id, SLACK + SLACK_TURN * Math.sqrt(e2))) continue;
      const { shape } = trees[id];
      const d = this.light[shape]!;
      if (e2 < nearest[shape]) { nearest[shape] = e2; d.middle.set(x, balls[id * 4 + 1], z); }
      this.put(d, counts[shape]++, id);
    }
    if (this.near === this.crowns) crownCounts.set(counts);
    this.light.forEach((d, shape) => { if (d && (counts[shape] || d.bark.count)) this.send(d, counts[shape], crownCounts[shape]); });
  }
  private readonly nearest = new Float64Array(8);

  private shake(t: Tree) {
    this.shaking.add(t);
    return (t.shake ??= { x: 0, z: 0, vx: 0, vz: 0, rattle: 0, last: 0 });
  }

  update(car: THREE.Vector3, velocity: THREE.Vector3, dt: number) {
    WIND_TIME.value += dt;
    const focus = TREE_FOCUS.value;
    const fdx = car.x - this.focus.x;
    const fdz = car.z - this.focus.y;
    // Put down somewhere else: nobody saw the trees there before
    const fresh = this.focus.x === Infinity || fdx * fdx + fdz * fdz > 900;
    // Four metres change nothing
    if (fresh || fdx * fdx + fdz * fdz > LOOK_MOVE_SQ) this.look(car.x, car.z);
    // The lists are up to four metres old: fade a little inside them. In a wood the circle opens gently.
    const edge = Math.max(1, this.edge - EDGE_MARGIN);
    focus.set(car.x, car.z, fresh ? edge : Math.min(edge, focus.z + dt * 14), this.budget.horizon);
    const close = Math.min(focus.z, Math.max(1, this.close - EDGE_MARGIN));
    TREE_CLOSE.value = fresh ? close : Math.min(close, TREE_CLOSE.value + dt * 10);
    if (dt <= 0) return;

    // Nearest first: the list ends where the car can no longer have been, wherever it was made
    for (let i = 0; i < this.nearCount; i++) {
      const t = this.nearTrees[i];
      if (this.nearD2[i] > 225) break;
      const dx = t.x - car.x, dz = t.z - car.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 100) continue;
      const o = t.obstacle;
      if (!o) this.brush(t, dx, dz, d2, car, velocity, dt);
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
          this.tell('leaves', t, more * 1.6);
        }
      }
    }
    // Fells take trees out of the lists above: do it once those are done
    if (this.falls.length) {
      for (let i = 0; i < this.falls.length; i++) this.drop(this.falls[i]);
      this.falls.length = 0;
      this.look(car.x, car.z);
    }

    if (this.shaking.size > 0) {
      const rattleDecay = Math.exp(-dt * 2.2);
      const lastDecay = Math.exp(-dt * 1.5);
      for (const t of this.shaking) {
        const s = t.shake!;
        const w = Math.max(3.2, 9 - t.height * 0.3) * (t.obstacle ? 1 : 1.6); // tall ones swing slowly
        const loss = Math.exp(-dt * (t.obstacle ? 0.75 : 3));
        s.vx = (s.vx - s.x * w * w * dt) * loss;
        s.vz = (s.vz - s.z * w * w * dt) * loss;
        s.x += s.vx * dt;
        s.z += s.vz * dt;
        s.rattle *= rattleDecay;
        s.last *= lastDecay;
        if (Math.abs(s.x) + Math.abs(s.z) + Math.abs(s.vx) + Math.abs(s.vz) < 0.004 && s.rattle < 0.001) {
          t.shake = undefined;
          this.shaking.delete(t);
        }
      }
    }

    if (this.hurt.length > 0) this.splinter(dt);
    this.stirring = false;
    for (let i = 0; i < this.down.length; i++) this.follow(this.down[i], velocity, dt);
    for (let i = 0; i < this.torn.length; i++) this.follow(this.torn[i], velocity, dt);
    if (this.settling.size > 0) this.settle(dt);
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
      const slot = this.nextGash++ % this.cost.gashes;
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

  /** The stem of this very tree */
  private stem(t: Tree) {
    const form = formOf(t.x, t.z, stiffnessOf(t.shape));
    return this.shapes[t.shape].trunk.path.map((p) => bend(p.clone(), form, false, stiffnessOf(t.shape)));
  }

  private gash(g: Gash) {
    const { t } = g;
    const s = this.shapes[t.shape];
    const { r0, r1 } = s.trunk;
    const path = this.stem(t);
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
      if (g.fresh > 0.8) this.events.push({ kind: 'wood', at: g.at.clone().addScaledVector(g.way, 0.1), v: g.way.clone().multiplyScalar(1 + 3 * size), size: size * 0.8 });
      g.fresh = g.age = 0;
      // The wood that is gone no longer holds: the next blow finds a weaker tree
      const o = g.t.obstacle!;
      o.wear = Math.min(0.5, (0.5 * g.kJ) / (o.breakForce * 0.0002));
    }
  }

  /** The car ploughs through a shrub */
  private brush(t: Tree, dx: number, dz: number, d2: number, car: THREE.Vector3, velocity: THREE.Vector3, dt: number) {
    const reach = t.radius * 0.75 + 1;
    if (d2 > reach * reach || Math.abs(car.y - t.y) > 2) return;
    const speedSq = velocity.x * velocity.x + velocity.z * velocity.z;
    if (speedSq < 0.25) return;
    const d = Math.sqrt(d2);
    const speed = Math.sqrt(speedSq);
    const s = this.shake(t);
    const k = (1 - d / reach) * Math.min(speed, 12) * dt * 14;
    s.vx += ((dx / (d || 1)) * 0.5 + velocity.x / speed) * k * 0.6;
    s.vz += ((dz / (d || 1)) * 0.5 + velocity.z / speed) * k * 0.6;
    const most = t.height * 3;
    s.vx = Math.max(-most, Math.min(most, s.vx));
    s.vz = Math.max(-most, Math.min(most, s.vz));
    if (s.rattle < 0.03 && speed > 3) {
      this.shed(t, 10);
      this.tell('leaves', t, 0.2 + speed / 25);
    }
    s.rattle = Math.min(0.07, s.rattle + dt * speed * 0.05);
  }

  private readonly falls: { t: Tree; v: THREE.Vector3 }[] = [];

  /** Take the outline of a tree off the horizon, or put it back. Closer ways of drawing choose their trees anew. */
  private show(t: Tree) {
    const outline = t.farCell.far[farGroupOf(t.shape)]!;
    outline.setMatrixAt(t.farIndex, t.down ? NOWHERE : this.farPose(t));
    outline.instanceMatrix.addUpdateRange(t.farIndex * 16, 16);
    outline.instanceMatrix.needsUpdate = true;
  }

  /** Take a place among the fallen of a shape, and show `parts` of the tree there */
  private lay(t: Tree, parts: number, cut: number) {
    const set = this.fallen[t.shape]!;
    const slot = set.taken.indexOf(false);
    set.taken[slot] = true;
    set.kind.setX(slot, t.kind);
    set.cut.setX(slot, cut);
    set.parts.setX(slot, parts);
    set.home.setXY(slot, t.x, t.z);
    set.push.setXYZ(slot, 0, 0, 0);
    set.bark.setColorAt(slot, t.bark);
    set.leaves.setColorAt(slot, t.leaf);
    this.pose(t, slot, t.matrix);
    this.refresh(set);
    return slot;
  }

  private refresh(set: NonNullable<(typeof this.fallen)[number]>) {
    const count = set.taken.lastIndexOf(true) + 1;
    set.bark.count = set.leaves.count = count;
    set.bark.visible = set.leaves.visible = count > 0;
    if (count === 0) return;
    uploadRange(set.kind, count);
    uploadRange(set.cut, count);
    uploadRange(set.parts, count);
    uploadRange(set.home, count * 2);
    uploadRange(set.push, count * 3);
    uploadRange(set.bark.instanceColor!, count * 3);
    uploadRange(set.leaves.instanceColor!, count * 3);
  }

  private pose(t: Tree, slot: number, matrix: THREE.Matrix4) {
    const set = this.fallen[t.shape]!;
    set.bark.setMatrixAt(slot, matrix);
    set.leaves.setMatrixAt(slot, matrix);
    set.bark.instanceMatrix.needsUpdate = set.leaves.instanceMatrix.needsUpdate = true;
  }

  /** The tree gives way: from here on it is a body of its own */
  private drop({ t, v }: (typeof this.falls)[number]) {
    if (this.down.length >= this.cost.trees) this.clear(this.down.shift()!);
    t.down = true;
    this.shaking.delete(t);
    t.shake = undefined;
    this.show(t);
    const s = this.shapes[t.shape];
    const isPalm = t.shape === PALM;
    const uprootChance = isPalm ? 0.35 : t.shape === PINE ? 0.48 : t.shape === EUCALYPTUS ? 0.56 : t.shape === SPRUCE ? 0.72 : 0.65;
    const uprooted = t.soil && hash(t.x, t.z, 11) < uprootChance;
    const [wide, tall] = [t.radius / s.spread, t.height / s.height];
    const at = (p: THREE.Vector3) => p.clone().applyMatrix4(t.matrix);
    const form: Form = formOf(t.x, t.z, stiffnessOf(t.shape));
    /** On a limb of this very tree */
    const out = (p: THREE.Vector3) => bend(p.clone(), form, true, stiffnessOf(t.shape)).applyMatrix4(t.matrix);
    const whole = ALL_PARTS & ~form.gone;
    const wood: Wood[] = [];
    const feet: ConstructorParameters<typeof Timber>[1] = [];
    const weights: { at: THREE.Vector3; mass: number }[] = [];

    // The trunk, in four lengths
    const { r0, r1 } = s.trunk;
    const path = this.stem(t);
    const last = path.length - 1;
    const r = Math.max(trunkRadius(t.height, speciesOf(t.shape)), r0 * wide);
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
      if (form.gone & (1 << part)) return;
      const [a, b] = [out(l.from), out(l.to)];
      const [thick, long, bushy] = [l.r * wide, a.distanceTo(b), l.spread * wide];
      const mass = 350 * Math.PI * thick * thick * long + (isPalm ? 5 : 3 * bushy * bushy);
      const limb: Limb = { part, strength: isPalm ? 900 : Math.max(400, (32e6 * Math.PI * thick ** 3) / (4 * long)), mass, load: 0, torn: false, byCar: false };
      wood.push({ a, b, r: thick * 0.7, limb });
      for (const [c, d] of l.twigs) wood.push({ a: out(c), b: out(d), r: 0.02, limb });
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

    const slot = this.lay(t, whole, uprooted ? 0 : BREAK_AT / tall);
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
    const piece: Piece = { tree: t, body, base: t.matrix, slot, parts: whole, plate, stump, hushed: 0 };
    this.down.push(piece);
    this.place(piece);
    this.shed(t, 60);
    this.tell('timber', t, 0.5 + t.height / 24);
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
    const r = Math.max(trunkRadius(t.height, speciesOf(t.shape)), s.trunk.r0 * (t.radius / s.spread)) * 5.2;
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
      this.events.push({ kind: 'fall', at: body.position, v: body.velocity, size: Math.min(1, 0.3 + body.knock * 0.06 + f.tree.height * 0.02) });
      this.shed(f.tree, 45, body);
      this.rustle(f, 0.1);
      f.hushed = 0.35;
    }
    body.knock = 0;
    // The car pushes through what is left of the crown
    if (body.touched && f.parts !== 1 << TRUNK && car.lengthSq() > 4) this.events.push({ kind: 'leaves', at: body.position, v: car, size: Math.min(1, car.length() / 20) });
    body.touched = false;
  }

  private tell(kind: Break['kind'], t: Tree, size: number) {
    this.events.push({ kind, at: new THREE.Vector3(t.x, t.y + 0.5, t.z), v: new THREE.Vector3(), size: Math.min(1, size) });
  }

  /** A limb breaks off and goes its own way */
  private tear(f: Piece, limb: Limb, car: THREE.Vector3) {
    const { tree: t, body } = f;
    f.parts &= ~(1 << limb.part);
    const set = this.fallen[t.shape]!;
    set.parts.setX(f.slot, f.parts);
    set.parts.needsUpdate = true;
    if (this.torn.length >= this.cost.limbs) this.clear(this.torn.shift()!);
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
    this.events.push({ kind: 'timber', at: part.position, v: part.velocity, size: 0.3 });
  }

  private rustle(f: Piece, much: number) {
    const { push } = this.fallen[f.tree.shape]!;
    push.setXYZ(f.slot, 0, 0, much);
    push.needsUpdate = true;
    this.settling.add(f);
  }
  private readonly settling = new Set<Piece>();

  private settle(dt: number) {
    const decay = Math.exp(-dt * 2.5);
    for (const f of this.settling) {
      const { push } = this.fallen[f.tree.shape]!;
      const left = push.getZ(f.slot) * decay;
      push.setZ(f.slot, left < 0.002 ? 0 : left);
      push.needsUpdate = true;
      if (left < 0.002) this.settling.delete(f);
    }
  }

  /** Leaves come off, from the crown or from around a fallen piece */
  private shed(t: Tree, count: number, f?: Timber) {
    if (t.shape === PALM) count = Math.round(count * 0.15);
    else if (t.shape === PINE) count = Math.round(count * 0.55);
    const needles = t.shape === SPRUCE;
    for (let i = 0; i < count; i++) {
      const slot = this.nextBit;
      const b = this.bits[slot];
      this.nextBit = (this.nextBit + 1) % this.cost.leaves;
      this.flying.setColorAt(slot, t.leaf);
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
      b.size = (0.75 + Math.random() * 0.6) * (needles ? 0.5 : 1);
      b.floor = this.ground(b.at.x, b.at.z) + 0.015;
    }
    if (count > 0) {
      this.flying.instanceColor!.needsUpdate = true;
      this.bitsAlive = this.flying.visible = true;
    }
  }

  private blow(dt: number) {
    let alive = false;
    for (let i = 0; i < this.cost.leaves; i++) {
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
    const set = this.fallen[f.tree.shape]!;
    if (f.slot >= 0) {
      set.taken[f.slot] = false;
      this.pose(f.tree, f.slot, NOWHERE);
    }
    if (f.stump >= 0) {
      set.taken[f.stump] = false;
      this.pose(f.tree, f.stump, NOWHERE);
    }
    this.refresh(set);
    if (f.plate >= 0) {
      this.roots.setMatrixAt(f.plate, NOWHERE);
      this.roots.instanceMatrix.needsUpdate = true;
      this.holes.setMatrixAt(f.plate, NOWHERE);
      this.holes.instanceMatrix.needsUpdate = true;
    }
    this.settling.delete(f);
    this.obstacles.remove(f.body);
  }

  /** Every tree back on its feet. The obstacles themselves have been put back already. */
  reset() {
    for (const f of [...this.down, ...this.torn]) this.clear(f);
    this.down.length = this.torn.length = 0;
    this.hurt = [];
    this.events.length = this.nextGash = 0;
    this.gashes.clear();
    for (const t of this.trees) {
      if (t.obstacle) t.obstacle.jolt = 0;
      if (t.down) { t.down = false; this.show(t); }
    }
    for (const t of this.shaking) t.shake = undefined;
    this.shaking.clear();
    for (const b of this.bits) b.life = 0;
    for (let i = 0; i < this.cost.leaves; i++) this.flying.setMatrixAt(i, NOWHERE);
    this.flying.instanceMatrix.needsUpdate = true;
    this.bitsAlive = this.flying.visible = this.stirring = false;
    this.focus.set(Infinity, Infinity);
  }

  dispose() {
    this.nearTrees.length = 0;
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.bark.dispose();
    this.gashes.dispose();
    this.group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
  }
}

/** Footprint radius for the grounded canopy AO disc, scaled per species */
function aoRadiusOf(t: Tree) {
  switch (t.shape) {
    case PINE: return t.radius * 1.24;
    case EUCALYPTUS: return t.radius * 1.2;
    case PALM: return t.radius * 1.1;
    case SHRUB: return t.radius * 1.12;
    case GORSE: return t.radius * 1.08;
    default: return t.radius * 1.18;
  }
}

/** Per-species [canopyStrength, trunkCoreSharpness, trunkCoreStrength] for grounded AO discs */
function aoProfileOf(shape: number): readonly [number, number, number] {
  switch (shape) {
    case SPRUCE: return [0.56, 10, 0.28];
    case TALL: return [0.48, 18, 0.3];
    case SMALL: return [0.45, 16, 0.28];
    case SHRUB: return [0.52, 6, 0.24];
    case GORSE: return [0.44, 5.5, 0.2];
    case PINE: return [0.38, 22, 0.32];
    case EUCALYPTUS: return [0.32, 24, 0.28];
    case PALM: return [0.28, 24, 0.32];
    default: return [0.46, 16, 0.28];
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

/** One leaf as a small square: the loose one in the corner of each sort of spray */
function singleLeaf() {
  const g = new THREE.PlaneGeometry(0.15, 0.15);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (0.01 + uv.getX(i) * 0.16) * 0.2, 0.5 + (0.005 + uv.getY(i) * 0.16) * 0.5);
  g.setAttribute('aSway', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0], 4));
  return g;
}
