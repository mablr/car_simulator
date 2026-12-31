import * as THREE from 'three';
import { loosened, Obstacle, type ObstacleSet } from '../physics/obstacles';
import type { Post } from '../physics/post';
import type { Rail } from '../physics/rail';
import { Timber } from '../physics/timber';
import type { Blow } from '../physics/vehicle';
import type { Wall } from '../physics/wall';
import { lateThing } from '../render/late';
import type { Movers } from '../render/movers';
import { photo } from '../render/photo';
import { chosenQuality, COST } from '../render/quality';
import { chunk, outermost } from '../render/fracture';
import { noiseTexture } from './kit';
import { Masonry } from './masonry';

/**
 * Something for the eyes and ears: `size` 0 to 1. `window` is that of a car, `glass` any other. `wood` is chips and splinters,
 * `timber` a limb or a whole trunk snapping, `fall` a crown and `thump` a bare log hitting the ground. A `wire` parts with a spark.
 * An `arc` jumps from `at` to `to`; whoever sends it may go on moving both. `straw` flies out of a bale, all of it from 0.5 up. `rip` is tape or cloth.
 */
export interface Break {
  kind: 'glass' | 'window' | 'concrete' | 'metal' | 'wood' | 'timber' | 'fall' | 'thump' | 'leaves' | 'wire' | 'arc' | 'straw' | 'rip';
  at: THREE.Vector3;
  v: THREE.Vector3;
  size: number;
  to?: THREE.Vector3;
}

/** One part of a post, modelled standing on y = 0. Glass goes at the first real shock, and a hat that rests on it comes off. */
export interface PostPart { geometry: THREE.BufferGeometry; material: THREE.Material; glass?: boolean; hat?: boolean }

export interface WallLook {
  skin: THREE.Material;
  /** Ends and top; the skin if missing */
  cap?: THREE.Material;
  tint?: THREE.Color;
  /** Stretch the skin's texture over the whole face rather than count in metres */
  fit?: boolean;
}

interface Bent { post: Post; parts: PostPart[]; home: THREE.Matrix4; show: (on: boolean) => void; group?: THREE.Group; shape: number; wobble: number; age: number; glassGone: boolean; bare?: boolean; body?: Timber; base?: THREE.Matrix4; active: boolean; lamp: number; /** Where current still jumps, for as long as somebody draws it: across the lamp, and at the foot */ head?: [THREE.Vector3, THREE.Vector3]; foot?: THREE.Vector3 }
interface Broken { wall: Wall; look: WallLook; show: (on: boolean) => void; seen: number; mesh?: THREE.Mesh; queued: boolean }
interface Fence { rail: Rail; /** How it is stretched and slanted from the way it is modelled */ own: THREE.Matrix4; geometry: THREE.BufferGeometry; material: THREE.Material; home: THREE.Matrix4; show: (on: boolean) => void; seen: number; mesh?: THREE.Mesh; body?: Obstacle; queued: boolean }
interface Hat { mesh: THREE.Mesh; body: Obstacle; base: THREE.Matrix4; hops: number }
interface Chunk { body: Obstacle; shape: number; slot: number }

const hash = (a: number, b: number, c = 0) => { const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return s - Math.floor(s); };
const about = (spread: number) => (Math.random() - 0.5) * spread;
/** Between these heights a post folds, m */
const FOLD0 = 0.08;
const FOLD1 = 0.62;
const FOLD_SPAN = FOLD1 - FOLD0;
const INV_FOLD_SPAN = 1 / FOLD_SPAN;
const WHITE = new THREE.Color(1, 1, 1);
const DARK = new THREE.Color(0x4a4640);
/** How a street lamp dies: from each moment on, s, how bright it still is */
const DYING = [[0, 0.1], [0.06, 0.9], [0.13, 0], [0.24, 0.6], [0.3, 0.05], [0.42, 0.35], [0.47, 0]];
/** Copies kept of each shape that bends: as many of one kind go down in a single crash, as a rule */
const SPARE = 3;
/** Walls that may lie in ruins before more room has to be made, and vertices in each: one cracked all over takes about as many */
const RUINS = 4;
const ROOM = 9000;
/** Bends in one crack */
const STEPS = 6;
const PIECES_DROP = [0.92];
const PIECES_LIGHT = [0.42, 0.34, 0.26];
const PIECES_MED = [0.62, 0.42];
const PIECES_HARD = [0.82, 0.4];
const PIECES_HEAVY = [0.96];

// Zero-alloc scratch outputs for curve()
let _curveOver = 0;
let _curveUp = 0;
let _curveA = 0;

/** The middle line of a post bent by `angle`, at height `s` along it: writes into `_curveOver`, `_curveUp`, `_curveA`. */
function evalCurve(s: number, angle: number) {
  if (s <= FOLD0 || angle < 1e-4) {
    _curveOver = 0;
    _curveUp = s;
    _curveA = 0;
    return;
  }
  const r = FOLD_SPAN / angle;
  const frac = (s - FOLD0) * INV_FOLD_SPAN;
  const a = angle * (frac < 1 ? frac : 1);
  const rest = s > FOLD1 ? s - FOLD1 : 0;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  _curveOver = r * (1 - ca) + rest * sa;
  _curveUp = FOLD0 + r * sa + rest * ca;
  _curveA = a;
}

/** Bend a part towards (dx, dz), and flatten the tube where it folds (zero-alloc) */
function bend(from: THREE.BufferGeometry, to: THREE.BufferGeometry, angle: number, dx: number, dz: number) {
  const p = from.attributes.position;
  const q = to.attributes.position;
  const clampedAngle = angle < 1 ? angle : 1;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    evalCurve(y, angle);
    const t = (y - 0.35) / 0.16;
    const pinch = Math.exp(-(t * t)) * clampedAngle;
    const along = (x * dx + z * dz) * (1 - 0.55 * pinch);
    const across = (x * dz - z * dx) * (1 + 0.3 * pinch);
    const c = Math.cos(_curveA);
    const s = Math.sin(_curveA);
    const proj = _curveOver + along * c;
    q.setXYZ(i, dx * proj + dz * across, _curveUp - along * s, dz * proj - dx * across);
  }
  q.needsUpdate = true;
  to.computeVertexNormals();
  to.computeBoundingSphere();
}

/** Where the one of a flock of one stands: nowhere else. The same for all, or each would send it anew. */
const ONE = new THREE.InstancedBufferAttribute(new Float32Array(new THREE.Matrix4().elements), 16);

/**
 * Copies of whatever bends, to be bent in its place. A few of each shape are made while the map loads, and sent to the graphics
 * card then rather than in the middle of a crash. None is ever thrown away: they share with the sound one all that bending leaves alone.
 */
class Spares {
  /** @param flocks whether the sound ones are copies of one shape that are drawn together */
  constructor(private readonly flocks: boolean) {}

  /** Drawn like the sound ones, a bent one needs no shaders of its own: a flock of one */
  mesh(g: THREE.BufferGeometry, material: THREE.Material) {
    if (!this.flocks) return new THREE.Mesh(g, material);
    const flock = new THREE.InstancedMesh(g, material, 1);
    flock.instanceMatrix = ONE;
    // It bends, and what is kept of it by itself would stay as it is now
    if (!g.boundingSphere) g.computeBoundingSphere();
    flock.boundingSphere = g.boundingSphere;
    return flock;
  }

  private readonly heaps = new Map<THREE.BufferGeometry, THREE.BufferGeometry[]>();
  private readonly paints = new Set<THREE.Material>();

  ready(shape: THREE.BufferGeometry, material: THREE.Material, many: number) {
    const known = this.heaps.get(shape), heap = known ?? Array.from({ length: many }, () => this.copy(shape));
    this.heaps.set(shape, heap);
    // The same shape may come in another paint, which has a shader of its own
    const shown = known ? (this.paints.has(material) ? [] : known.slice(0, 1)) : heap;
    this.paints.add(material);
    for (const g of shown) {
      const mesh = this.mesh(g, material);
      mesh.castShadow = mesh.receiveShadow = true;
      lateThing(mesh);
    }
  }

  private copy(shape: THREE.BufferGeometry) {
    const g = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(shape.attributes)) g.setAttribute(name, name === 'position' || name === 'normal' ? a.clone() : a);
    g.setIndex(shape.index);
    for (const { start, count, materialIndex } of shape.groups) g.addGroup(start, count, materialIndex);
    return g;
  }

  take(shape: THREE.BufferGeometry) {
    return this.heaps.get(shape)?.pop() ?? this.copy(shape);
  }

  give(shape: THREE.BufferGeometry, g: THREE.BufferGeometry) {
    this.heaps.get(shape)?.push(g);
  }

  dispose() {
    for (const heap of this.heaps.values()) for (const g of heap) g.dispose();
    this.heaps.clear();
    this.paints.clear();
  }
}

/** A lump of masonry lies on the corners it is drawn with, not on those of the box around it */
export class Lump extends Obstacle {
  override readonly coarse = true;
  /** @param points its outermost ones, for a box 1 across */
  constructor(readonly points: Float32Array, half: THREE.Vector3, at: THREE.Vector3, heading: number, mass: number) {
    super({ kind: 'box', half }, at, { heading, mass, matter: 'stone' });
  }

  protected override fillCorners(out: THREE.Vector3[]) {
    const { points, extent, position, rotation } = this, n = Math.min(out.length, points.length / 3);
    for (let i = 0; i < n; i++) out[i].set(points[i * 3] * extent.x * 2, points[i * 3 + 1] * extent.y * 2, points[i * 3 + 2] * extent.z * 2).applyQuaternion(rotation).add(position);
    return n;
  }
}

/** Everything on a map that bends, crumbles or shatters. The map starts over with `reset`. */
export class Breakage {
  readonly group = new THREE.Group();
  /** What broke since somebody last emptied the list */
  readonly events: Break[] = [];
  /** Something large is moving */
  moving = false;
  private readonly posts: Bent[] = [];
  private readonly walls: Broken[] = [];
  private readonly activePosts: Bent[] = [];
  private readonly dirtyWalls: Broken[] = [];
  private readonly dirtyFences: Fence[] = [];
  private readonly postByObs = new Map<Obstacle, Bent>();
  private readonly fenceByObs = new Map<Obstacle, Fence>();
  private torn: Bent[] = [];
  /** How bright each street lamp of the map is, 0 to 1, and those that have changed since somebody last emptied the list */
  readonly shine: number[] = [];
  readonly relit: number[] = [];
  /** Where the lantern of a broken one is */
  readonly lanterns: (THREE.Vector3 | undefined)[] = [];
  private readonly dying: { lamp: number; age: number; step: number }[] = [];
  private readonly chunks: Chunk[] = [];
  private readonly lumps: THREE.InstancedMesh[];
  private readonly corners: Float32Array[];
  private readonly free: number[][];
  private readonly raw: THREE.MeshStandardMaterial;
  private readonly crack = new THREE.MeshBasicMaterial({ color: DARK, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  private readonly spares: Spares;
  /** Room for what is left of walls, used again and again */
  private readonly ruins: THREE.BufferGeometry[] = [];
  private readonly fences: Fence[] = [];
  private bent: Fence[] = [];
  private hats: Hat[] = [];
  private readonly masonry = new Masonry((on, at, normal, kJ) => this.spall(on, at, normal, kJ));
  private masonryTimer = 0;
  private feedCount = 0;
  private sinceChips = 1;
  private readonly cost = COST[chosenQuality()];
  private readonly m = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();
  private readonly w = new THREE.Vector3();
  private readonly from = new THREE.Vector3();
  private readonly size = new THREE.Vector3();
  private readonly tint = new THREE.Color();

  /** @param flocks whether posts and railings that stand are drawn together, many at a time */
  constructor(private readonly obstacles: ObstacleSet, flocks = false) {
    this.spares = new Spares(flocks);
    const map = noiseTexture([158, 152, 143], 60, 2, 1);
    this.raw = photo(new THREE.MeshStandardMaterial({ map, roughness: 0.97, vertexColors: true, flatShading: true }), 'concrete', { replace: true, loose: true });
    const loose = photo(new THREE.MeshStandardMaterial({ map, roughness: 0.97, vertexColors: true }), 'concrete', { replace: true });
    const shapes = [1, 2, 3].map((seed) => chunk(seed, 1, true).geometry);
    this.corners = shapes.map((g) => outermost(g.attributes.position.array, 8));
    this.lumps = shapes.map((shape) => {
      const mesh = new THREE.InstancedMesh(shape, loose, this.cost.rubble);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, WHITE);
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = true;
      return mesh;
    });
    this.free = this.lumps.map(() => []);
    this.group.add(...this.lumps, this.masonry.mesh);
    this.empty();
  }

  /** Tell how loose lumps move */
  tell(movers: Pick<Movers, 'flock'>) { for (const mesh of this.lumps) movers.flock(mesh); }

  /** @param show puts the sound one on the map, or takes it away. @param lamp which of the map's street lamps it carries */
  post(post: Post, parts: PostPart[], home: THREE.Matrix4, show: (on: boolean) => void, lamp = -1) {
    if (lamp >= 0) this.shine[lamp] = 1;
    for (const p of parts) this.spares.ready(p.geometry, p.material, SPARE);
    const entry: Bent = { post, parts, home, show, shape: 0, wobble: 0, age: 0, glassGone: false, active: false, lamp };
    this.posts.push(entry);
    this.postByObs.set(post, entry);
  }

  wall(wall: Wall, look: WallLook, show: (on: boolean) => void) {
    const entry: Broken = { wall, look, show, seen: 0, queued: false };
    if (!this.walls.length) for (let i = 0; i < RUINS; i++) {
      const g = rubbleOf(ROOM);
      // A triangle without a size for each part: drivers finish a program only once they are to draw something with it
      for (let part = 0; part < 4; part++) g.addGroup(0, 3, part);
      g.boundingSphere = new THREE.Sphere();
      this.ruins.push(g);
      const mesh = new THREE.Mesh(g, [look.skin, look.cap ?? look.skin, this.raw, this.crack]);
      mesh.castShadow = mesh.receiveShadow = true;
      lateThing(mesh);
    }
    // Broken it is drawn by programs of its own, with the soot in its colours. Those are to be there before the first blow
    else if (!this.walls.some((w) => w.look.skin === look.skin && w.look.cap === look.cap)) {
      const g = rubbleOf(3), mesh = new THREE.Mesh(g, [look.skin, look.cap ?? look.skin]);
      for (let part = 0; part < 2; part++) g.addGroup(0, 3, part);
      mesh.castShadow = mesh.receiveShadow = true;
      lateThing(mesh);
    }
    this.walls.push(entry);
    wall._onDirty = () => {
      if (!entry.queued) {
        entry.queued = true;
        this.dirtyWalls.push(entry);
      }
    };
  }

  /** A panel of railings, modelled like a post, its length along z. `home` may stretch it and make it follow a slope. */
  rail(rail: Rail, geometry: THREE.BufferGeometry, material: THREE.Material, home: THREE.Matrix4, show: (on: boolean) => void) {
    this.spares.ready(geometry, material, SPARE);
    const foot = new THREE.Matrix4().makeRotationY(rail.heading).setPosition(rail.position.x, rail.position.y - rail.hy, rail.position.z);
    const entry: Fence = { rail, own: foot.invert().multiply(home), geometry, material, home, show, seen: 0, queued: false };
    this.fences.push(entry);
    this.fenceByObs.set(rail, entry);
  }

  /** What the car has just done to something fixed */
  feed(b: Blow) {
    this.feedCount++;
    this.chip(b);
    if (b.on.stone && b.push > 0) this.masonryTimer = 0.35;
    this.masonry.feed(b);
    const p = this.postByObs.get(b.on);
    if (p !== undefined && !p.active) {
      p.active = true;
      this.activePosts.push(p);
    }
    const f = this.fenceByObs.get(b.on);
    if (f !== undefined && !f.queued) {
      f.queued = true;
      this.dirtyFences.push(f);
    }
  }

  /** Planks throw splinters, and hedges leaves, whether they give way or not. Trees see to that themselves. */
  private chip({ on, work, push, at, normal }: Blow) {
    if ((on.matter !== 'wood' && on.matter !== 'leaf') || work < 300 || push <= 0 || this.sinceChips < 0.12) return;
    this.sinceChips = 0;
    this.events.push({ kind: on.matter === 'wood' ? 'wood' : 'leaves', at: at.clone().divideScalar(push), v: normal.clone().multiplyScalar(2), size: Math.min(0.8, Math.cbrt(work / 1000) / 6) });
  }

  update(dt: number) {
    this.moving = false;
    this.sinceChips += dt;
    if (this.masonryTimer > 0) {
      this.masonryTimer -= dt;
      this.masonry.update(dt);
    }
    // Safety sweep only if car.blows hit its 12-item cap in a massive multi-object pileup
    if (this.feedCount >= 12) {
      const fences = this.fences;
      for (let i = 0; i < fences.length; i++) {
        const f = fences[i];
        if (!f.queued && (f.rail.version !== f.seen || (f.rail.broken && !f.body))) {
          f.queued = true;
          this.dirtyFences.push(f);
        }
      }
      const posts = this.posts;
      for (let i = 0; i < posts.length; i++) {
        const b = posts[i];
        if (!b.active && (b.post.stirred || b.group)) {
          b.active = true;
          this.activePosts.push(b);
        }
      }
    }
    this.feedCount = 0;

    const dirtyFences = this.dirtyFences;
    if (dirtyFences.length > 0) {
      for (let i = 0; i < dirtyFences.length; i++) {
        const f = dirtyFences[i];
        f.queued = false;
        if (f.rail.version !== f.seen || (f.rail.broken && !f.body)) this.fold(f);
      }
      dirtyFences.length = 0;
    }

    const bent = this.bent;
    for (let i = 0; i < bent.length; i++) {
      const f = bent[i];
      const body = f.body;
      if (body && body.awake) {
        this.moving = true;
        f.mesh!.matrix.compose(body.position, body.rotation, this.size.set(1, 1, 1)).multiply(this.m.makeTranslation(-0.35 * f.rail.dent, -f.rail.hy, 0)).multiply(f.own);
        f.mesh!.matrixWorldNeedsUpdate = true;
      }
    }

    const hats = this.hats;
    for (let i = 0; i < hats.length; i++) {
      const h = hats[i];
      if (!h.body.awake) continue;
      this.moving = true;
      // It cannot stand on its tip
      const { rotation: r, velocity, spin } = h.body;
      if (r.x * r.x + r.z * r.z > 0.75 && velocity.lengthSq() < 0.3 && h.hops++ < 5) {
        velocity.y = 1.3;
        spin.set(about(9), 0, 7);
      }
      h.mesh.matrix.compose(h.body.position, h.body.rotation, this.size.set(1, 1, 1)).multiply(h.base);
      h.mesh.matrixWorldNeedsUpdate = true;
    }

    this.fade(dt);
    const activePosts = this.activePosts;
    if (activePosts.length > 0) {
      let write = 0;
      for (let i = 0; i < activePosts.length; i++) {
        const b = activePosts[i];
        if (b.post.stirred || b.group) this.sway(b, dt);
        this.trail(b);
        if (b.group && !b.body) {
          activePosts[write++] = b;
        } else {
          b.active = false;
        }
      }
      activePosts.length = write;
    }

    const dirtyWalls = this.dirtyWalls;
    if (dirtyWalls.length > 0) {
      for (let i = 0; i < dirtyWalls.length; i++) {
        const b = dirtyWalls[i];
        b.queued = false;
        if (b.wall.version !== b.seen) this.crumble(b);
      }
      dirtyWalls.length = 0;
    }

    const torn = this.torn;
    for (let i = 0; i < torn.length; i++) {
      const b = torn[i];
      const body = b.body!;
      if (body.knock > 1.5) this.events.push({ kind: 'metal', at: body.position, v: body.velocity, size: Math.min(1, body.knock * 0.08) });
      body.knock = 0;
      if (!body.awake) continue;
      this.moving = true;
      b.group!.matrix.compose(body.position, body.rotation, this.size.set(1, 1, 1)).multiply(b.base!);
      b.group!.matrixWorldNeedsUpdate = true;
      this.trail(b);
      b.foot?.set(0, 0.06, 0).applyMatrix4(b.group!.matrix);
    }

    const chunks = this.chunks;
    if (chunks.length > 0) {
      let dirtyLumps = 0;
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        if (c.body.awake) {
          this.put(c);
          dirtyLumps |= 1 << c.shape;
        }
      }
      if (dirtyLumps !== 0) {
        this.moving = true;
        const lumps = this.lumps;
        for (let i = 0; i < lumps.length; i++) {
          if ((dirtyLumps & (1 << i)) !== 0) lumps[i].instanceMatrix.needsUpdate = true;
        }
      }
    }
  }

  // --- Posts

  private sway(b: Bent, dt: number) {
    const { post } = b;
    if (b.body) return;
    if (post.stirred) {
      post.stirred = false;
      b.wobble = Math.max(b.wobble, Math.min(0.035, post.jolt / post.strength * 0.03));
      b.age = 0;
      if (!b.glassGone && post.jolt > 7000 && b.parts.some((p) => p.glass)) {
        b.glassGone = true;
        evalCurve(post.height * 0.88, post.angle);
        const at = this.v.setFromMatrixPosition(b.home).clone().setY(b.home.elements[13] + _curveUp);
        if (b.lamp >= 0) {
          b.head = [new THREE.Vector3(), new THREE.Vector3()];
          this.lanterns[b.lamp] = b.head[1];
          this.trail(b);
          at.copy(b.head[1]);
        }
        this.events.push({ kind: 'glass', at, v: new THREE.Vector3(), size: 0.35 });
        this.douse(b);
      }
      post.jolt = 0;
      if (!b.group) {
        b.show(false);
        b.group = new THREE.Group();
        for (const p of b.parts) {
          const mesh = this.spares.mesh(this.spares.take(p.geometry), p.material);
          mesh.castShadow = !p.glass;
          mesh.receiveShadow = true;
          mesh.matrixAutoUpdate = false;
          b.group.add(mesh);
        }
        b.group.matrixAutoUpdate = false;
        b.group.matrix.copy(b.home);
        this.group.add(b.group);
        b.shape = NaN;
      }
    }
    b.age += dt;
    const shake = b.wobble * Math.exp(-b.age * 1.6);
    if (b.glassGone && !b.bare) this.doff(b);
    const angle = post.angle + (shake > 0.0004 ? shake * Math.sin(b.age * 19) : 0);
    if (post.broken) return this.fell(b);
    if (angle === b.shape) return;
    this.moving = true;
    this.form(b, angle);
    // Shaken but not bent: back among the others
    if (shake <= 0.0004) {
      b.wobble = 0;
      if (angle < 0.008 && !b.glassGone) this.straighten(b);
    }
  }

  /** Its lamp goes out, not without a fight */
  private douse(b: Bent) {
    const { lamp, post } = b;
    if (lamp < 0 || this.shine[lamp] < 1 || this.dying.some((d) => d.lamp === lamp)) return;
    this.dying.push({ lamp, age: 0, step: 0 });
    // Between what is left of its socket and the frame
    this.trail(b);
    this.events.push({ kind: 'arc', at: b.head![0], to: b.head![1], v: post.lean, size: 0.8 });
  }

  /** The broken lamp, wherever its post has got to */
  private trail(b: Bent) {
    const g = b.parts.find((p) => p.glass)?.geometry;
    if (!g || !b.head) return;
    if (!g.boundingBox) g.computeBoundingBox();
    const { min, max } = g.boundingBox!;
    const [x, z] = [(min.x + max.x) / 2, (min.z + max.z) / 2];
    const way = this.v.copy(b.post.lean).setY(0);
    if (way.lengthSq() < 1e-8) way.set(1, 0, 0);
    way.normalize().transformDirection(this.m.copy(b.home).invert());
    const along = x * way.x + z * way.z, across = x * way.z - z * way.x;
    b.head.forEach((out, end) => {
      evalCurve(end ? min.y - 0.12 : max.y + 0.04, b.post.angle);
      const over = _curveOver + along * Math.cos(_curveA);
      out.set(way.x * over + way.z * across, _curveUp - along * Math.sin(_curveA), way.z * over - way.x * across).applyMatrix4(b.group?.matrix ?? b.home);
    });
  }

  private fade(dt: number) {
    const { dying, shine } = this;
    for (let i = dying.length - 1; i >= 0; i--) {
      const d = dying[i];
      d.age += dt;
      let now = -1;
      while (d.step < DYING.length && DYING[d.step][0] <= d.age) now = DYING[d.step++][1];
      if (now >= 0) {
        shine[d.lamp] = now;
        this.relit.push(d.lamp);
      }
      if (d.step === DYING.length) dying.splice(i, 1);
    }
  }

  private form(b: Bent, angle: number) {
    b.shape = angle;
    const way = this.v.copy(b.post.lean);
    if (way.lengthSq() < 1e-8) way.set(1, 0, 0);
    way.normalize().transformDirection(this.m.copy(b.home).invert());
    b.parts.forEach((p, i) => {
      const mesh = b.group!.children[i] as THREE.Mesh;
      mesh.visible = !((p.glass || p.hat) && b.glassGone);
      if (mesh.visible) bend(p.geometry, mesh.geometry, angle, way.x, way.z);
    });
  }

  /** Nothing holds the hat of a lantern up once its panes are gone */
  private doff(b: Bent) {
    b.bare = true;
    b.shape = NaN;
    const { post } = b;
    for (const p of b.parts) if (p.hat) {
      const g = p.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      const middle = g.boundingBox!.getCenter(new THREE.Vector3());
      const half = g.boundingBox!.getSize(new THREE.Vector3()).multiplyScalar(0.5);
      // The middle of the hat, wherever the post has got to by now
      evalCurve(middle.y, post.angle);
      const over = _curveOver, up = _curveUp, a = _curveA;
      const way = this.v.copy(post.lean).setY(0);
      if (way.lengthSq() > 1e-8) way.normalize();
      const at = new THREE.Vector3().setFromMatrixPosition(b.home).addScaledVector(way, over);
      at.y += up;
      const body = new Obstacle({ kind: 'box', half }, at, { mass: 6 });
      body.rotation.setFromAxisAngle(this.w.set(way.z, 0, -way.x), a);
      if (a < 1e-4) body.rotation.identity();
      body.syncTransform();
      body.velocity.copy(way).multiplyScalar(1 + 3 * a);
      body.velocity.x += about(0.8);
      body.velocity.z += about(0.8);
      body.spin.set(way.z * 3 + about(3), about(4), -way.x * 3 + about(3));
      body.awake = true;
      this.obstacles.add(body);
      const mesh = this.spares.mesh(g, p.material);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.hats.push({ mesh, body, base: new THREE.Matrix4().makeTranslation(-middle.x, -middle.y, -middle.z), hops: 0 });
      if (this.hats.length > this.cost.posts * 2) this.lose(this.hats.shift()!);
    }
  }

  private lose(h: Hat) {
    this.obstacles.remove(h.body);
    this.group.remove(h.mesh);
  }

  /** Torn off its foot: from now on a loose, bent pole that the car can hit again */
  private fell(b: Bent) {
    const { post } = b;
    const hit = post.broken!;
    if (!b.glassGone && b.parts.some((p) => p.glass)) {
      b.glassGone = true;
      this.doff(b);
    }
    this.douse(b);
    this.form(b, post.angle);
    const way = this.v.copy(post.lean).setY(0).normalize().clone();
    const foot = new THREE.Vector3().setFromMatrixPosition(b.home);
    const at = (s: number) => { evalCurve(s, post.angle); return foot.clone().addScaledVector(way, _curveOver).setY(foot.y + Math.max(_curveUp, 0.06)); };
    const marks = [0, FOLD1 * 0.6, FOLD1 + (post.height - FOLD1) * 0.33, FOLD1 + (post.height - FOLD1) * 0.67, post.height].map((s) => at(Math.min(s, post.height)));
    const r = Math.max(0.05, post.hx * 0.5);
    const wood = marks.slice(1).map((p, i) => ({ a: marks[i], b: p, r, limb: null }));
    const feet = marks.map((p) => ({ at: p.clone(), r, limb: null, grip: 0.45 }));
    const weights = wood.map((s, i) => ({ at: s.a.clone().lerp(s.b, 0.5), mass: post.weight * [0.4, 0.25, 0.18, 0.17][i] }));
    const body = new Timber(wood, feet, weights, marks[4].clone().sub(marks[0]));
    body.matter = 'metal';
    // Off the bumper: its foot goes with the car, its head hangs back
    body.velocity.copy(hit).setY(0).multiplyScalar(0.75);
    body.velocity.y = Math.min(2.5, hit.length() * 0.06);
    body.spin.set(hit.z, 0, -hit.x).multiplyScalar(-0.05);
    b.body = body;
    b.base = new THREE.Matrix4().makeTranslation(-body.origin.x, -body.origin.y, -body.origin.z).multiply(b.home);
    this.obstacles.add(body);
    this.torn.push(b);
    if (b.lamp >= 0) {
      // The cable in the ground is torn out of its foot
      b.foot = foot.clone();
      this.events.push({ kind: 'arc', at: foot.clone().setY(foot.y + 0.04), to: b.foot, v: post.lean, size: 0.9 });
    }
    this.events.push({ kind: 'metal', at: foot, v: hit, size: 0.8 });
    if (this.torn.length > this.cost.posts) {
      const old = this.torn.shift()!;
      this.obstacles.remove(old.body!);
      this.discard(old);
    }
    this.moving = true;
  }

  private discard(b: Bent) {
    if (!b.group) return;
    this.group.remove(b.group);
    b.parts.forEach((p, i) => this.spares.give(p.geometry, (b.group!.children[i] as THREE.Mesh).geometry));
    b.group = undefined;
  }

  private straighten(b: Bent) {
    this.discard(b);
    b.show(true);
  }

  // --- Railings

  private fold(f: Fence) {
    const { rail } = f;
    if (!f.mesh) {
      f.show(false);
      f.mesh = this.spares.mesh(this.spares.take(f.geometry), f.material);
      f.mesh.castShadow = f.mesh.receiveShadow = true;
      f.mesh.matrixAutoUpdate = false;
      f.mesh.matrix.copy(f.home);
      this.group.add(f.mesh);
      this.bent.push(f);
      this.events.push({ kind: 'metal', at: rail.position, v: rail.velocity, size: Math.min(0.7, rail.jolt / 1.5e5) });
      if (this.bent.length > this.cost.railings) {
        const old = this.bent.shift()!;
        if (old.body) this.obstacles.remove(old.body);
        this.group.remove(old.mesh!);
      }
    }
    this.moving = true;
    if (f.seen !== rail.version) {
      f.seen = rail.version;
      const p = f.geometry.attributes.position;
      const q = f.mesh.geometry.attributes.position;
      const long = f.own.elements[10];
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i);
        const y = p.getY(i);
        const z = p.getZ(i);
        const s = rail.shift(z * long, y);
        // It gets no longer by folding, and bars bow a little each their own way
        const own = rail.beam ? 0 : s * 0.12 * (hash(Math.round(z * 8), 3) - 0.5);
        // A beam keeps its shape: all of it comes down with the posts
        const dy = rail.beam ? (y > 0 ? 0.24 * s * s : 0) : (0.32 * s * s) / (y > 0.3 ? y : 0.3);
        q.setXYZ(i, x + s, y - (dy < y ? dy : y), z + own);
      }
      q.needsUpdate = true;
      f.mesh.geometry.computeVertexNormals();
      f.mesh.geometry.computeBoundingSphere();
    }
    if (!rail.broken || f.body) return;
    const half = rail.extent.clone();
    half.x = Math.max(0.06, Math.abs(rail.dent) * 0.35);
    // Its box reaches from the frame to the deepest of the dent
    const [sin, cos] = [Math.sin(rail.heading), Math.cos(rail.heading)];
    const middle = this.v.copy(rail.position).add(this.w.set(cos, 0, -sin).multiplyScalar(0.35 * rail.dent));
    f.body = loosened(middle.clone(), rail.heading, half, rail.weight, rail.broken);
    // Nothing holds it upright any more
    f.body.spin.addScaledVector(this.w.set(sin, 0, cos), -3.2 * Math.sign(rail.dent));
    this.obstacles.add(f.body);
    this.events.push({ kind: 'metal', at: rail.position, v: rail.broken, size: 0.8 });
  }

  // --- Walls

  private crumble(b: Broken) {
    const { wall, look } = b;
    if (!b.mesh) {
      b.show(false);
      b.mesh = new THREE.Mesh(this.ruins.pop() ?? rubbleOf(ROOM), [look.skin, look.cap ?? look.skin, this.raw, this.crack]);
      b.mesh.castShadow = b.mesh.receiveShadow = true;
      b.mesh.matrixAutoUpdate = false;
      this.group.add(b.mesh);
    }
    b.seen = wall.version;
    const was = b.mesh.geometry, now = ruin(wall, look, was);
    if (now !== was) {
      was.dispose();
      b.mesh.geometry = now;
    }
    this.masonry.prune(wall);
    this.moving = true;
    if (!wall.out.length) return;

    const { cols, rows, layers } = wall;
    const dx = wall.long / cols;
    const dy = wall.tall / rows;
    const dz = wall.thick / layers;
    const from = this.from;
    const heading = Math.atan2(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
    let hits = 0;
    const outList = wall.out;
    for (let oi = 0; oi < outList.length; oi++) {
      const { lump: { i, j, k }, hit, by, kJ } = outList[oi];
      wall.place((i + 0.5) / cols, (j + 0.5) / rows, (k + 0.5) / layers, from);
      if (hit) hits++;
      // A light blow leaves gravel, a hard one throws whole blocks
      const pieces = !hit ? PIECES_DROP : kJ < 20 ? PIECES_LIGHT : kJ < 60 ? PIECES_MED : kJ < 150 ? PIECES_HARD : PIECES_HEAVY;
      for (let pi = 0; pi < pieces.length; pi++) {
        const s = pieces[pi];
        const size = this.size.set(dz * s * (0.75 + 0.25 * Math.random()), dy * s * (0.8 + 0.2 * Math.random()), dx * s * (0.8 + 0.2 * Math.random()));
        this.w.copy(by).setY(0);
        const speed = this.w.length();
        // Clear of the bumper that sent it off
        const at = this.v.copy(from).addScaledVector(this.w, hit ? Math.min(0.03, 0.25 / (speed || 1)) : 0);
        at.x += about(dx * (1 - s));
        at.z += about(dx * (1 - s));
        this.w.multiplyScalar(hit ? 0.7 + 0.25 * Math.random() : 0.08);
        this.w.x += about(hit ? 1 + speed * 0.08 : 0.4);
        this.w.z += about(hit ? 1 + speed * 0.08 : 0.4);
        this.w.y = hit ? Math.random() * (0.5 + speed * 0.06) : 0;
        this.scatter(at, size, this.w, heading, hit ? 5 + speed * 0.2 : 1.5, look.tint);
      }
    }
    const last = outList[outList.length - 1];
    wall.place((last.lump.i + 0.5) / cols, (last.lump.j + 0.5) / rows, 0.5, from);
    this.events.push({ kind: 'concrete', at: from.clone(), v: last.by.clone(), size: Math.min(1, 0.25 + 0.09 * hits + 0.04 * outList.length) });
    outList.length = 0;
  }

  /** A loose lump that the car, the ground and other things feel. The oldest makes room. */
  private scatter(at: THREE.Vector3, size: THREE.Vector3, v: THREE.Vector3, heading: number, spin: number, tint = WHITE) {
    let c: Chunk;
    if (this.chunks.length >= this.cost.rubble) {
      c = this.chunks.shift()!;
      this.obstacles.remove(c.body);
      this.hide(c);
    } else c = { shape: 0, slot: 0 } as Chunk;
    const shape = Math.floor(Math.random() * this.lumps.length);
    const slot = this.free[shape].pop() ?? this.lumps[shape].count++;
    const half = size.clone().multiplyScalar(0.5);
    const body = new Lump(this.corners[shape], half, at, heading, Math.max(4, 2300 * size.x * size.y * size.z * 0.55));
    // A softer touch, so that a bumper shoves it along rather than shoots it off
    body.heft = body.mass * 0.4;
    body.velocity.copy(v);
    body.spin.set(about(spin), about(spin), about(spin));
    body.airDrag = 0.01;
    body.awake = true;
    this.obstacles.add(body);
    c.body = body;
    c.shape = shape;
    c.slot = slot;
    this.chunks.push(c);
    const mesh = this.lumps[shape];
    mesh.setColorAt(slot, this.tint.copy(tint).multiplyScalar(0.85 + 0.25 * Math.random()));
    mesh.instanceColor!.needsUpdate = true;
    mesh.visible = true;
    this.put(c);
  }

  private put({ body, shape, slot }: Chunk) {
    this.lumps[shape].setMatrixAt(slot, this.m.compose(body.position, body.rotation, this.size.copy(body.extent).multiplyScalar(2)));
  }

  private hide(c: Chunk) {
    this.lumps[c.shape].setMatrixAt(c.slot, this.m.makeScale(0, 0, 0));
    this.lumps[c.shape].instanceMatrix.needsUpdate = true;
    this.free[c.shape].push(c.slot);
  }

  // --- Stone that stands

  /** What a blow of so many kJ knocks out of a wall: dust, grit and a few scales, as concrete far outlasts a car. Whoever hears of it draws them. */
  private spall(on: Obstacle, at: THREE.Vector3, normal: THREE.Vector3, kJ: number) {
    if (kJ < 0.4) return;
    const size = Math.min(1, Math.cbrt(kJ) / 8);
    // Walls that give way throw out their own lumps, once the blow is hard enough
    if (on.yields && kJ >= 18) return;
    this.events.push({ kind: 'concrete', at: at.clone().addScaledVector(normal, 0.05), v: normal.clone().multiplyScalar(1 + 3 * size), size });
  }

  private empty() {
    for (const mesh of this.lumps) { mesh.count = 0; mesh.visible = false; }
    this.masonry.clear();
    for (const h of this.hats) this.lose(h);
    this.hats = [];
    for (const f of this.free) f.length = 0;
    this.chunks.length = 0;
    this.torn = [];
    this.events.length = 0;
  }

  /** Call after the obstacles themselves have been set back */
  reset() {
    for (let i = 0; i < this.posts.length; i++) {
      const b = this.posts[i];
      if (b.group || b.body) this.straighten(b);
      b.body = b.base = b.foot = b.head = undefined;
      b.glassGone = b.bare = false;
      b.wobble = b.age = 0;
      b.active = false;
    }
    for (let i = 0; i < this.walls.length; i++) {
      const b = this.walls[i];
      b.seen = 0;
      b.queued = false;
      if (!b.mesh) continue;
      this.group.remove(b.mesh);
      this.ruins.push(b.mesh.geometry);
      b.mesh = undefined;
      b.show(true);
    }
    for (let i = 0; i < this.fences.length; i++) {
      const f = this.fences[i];
      f.seen = 0;
      f.queued = false;
      f.body = undefined;
      if (!f.mesh) continue;
      this.group.remove(f.mesh);
      this.spares.give(f.geometry, f.mesh.geometry);
      f.mesh = undefined;
      f.show(true);
    }
    this.dying.length = this.lanterns.length = 0;
    for (let i = 0; i < this.shine.length; i++) {
      if (this.shine[i] === 1) continue;
      this.shine[i] = 1;
      this.relit.push(i);
    }
    this.activePosts.length = 0;
    this.dirtyWalls.length = 0;
    this.dirtyFences.length = 0;
    this.masonryTimer = 0;
    this.feedCount = 0;
    this.bent = [];
    this.empty();
  }

  dispose() {
    this.reset();
    for (const mesh of this.lumps) mesh.geometry.dispose();
    this.masonry.dispose();
    this.spares.dispose();
    for (const g of this.ruins) g.dispose();
    this.raw.map!.dispose();
    for (const mat of [this.raw, this.crack, this.lumps[0].material]) (mat as THREE.Material).dispose();
  }
}

// Module-level scratch buffers for ruin() (eliminates per-crumble Vector3/array/flat churn)
const _ruinSpot = new THREE.Vector3();
const _ruinCrackX = new Float64Array(STEPS + 1);
const _ruinCrackY = new Float64Array(STEPS + 1);
const _ruinCrackZ = new Float64Array(STEPS + 1);
const _ruinCrackW = new Float64Array(STEPS + 1);
const _ruinPos: [number[], number[], number[], number[]] = [[], [], [], []];
const _ruinUvs: [number[], number[], number[], number[]] = [[], [], [], []];
const _ruinCol: [number[], number[], number[], number[]] = [[], [], [], []];

const _ruinBox = new THREE.Box3();

/** What is left of a wall. Lumps meet at corners that are out of line, so holes get ragged edges. @param into is used again if there is room in it */
export function ruin(wall: Wall, look: WallLook, into?: THREE.BufferGeometry) {
  const { cols, rows, layers, long } = wall;
  const pos = _ruinPos;
  const uvs = _ruinUvs;
  const col = _ruinCol;
  for (let p = 0; p < 4; p++) { pos[p].length = 0; uvs[p].length = 0; col[p].length = 0; }
  const tint = look.tint ?? WHITE;
  const tintR = tint.r, tintG = tint.g, tintB = tint.b;
  const fit = !!look.fit;

  // Flat corner cache: 5 floats per corner (x, y, z, u, v) so shared corners aren't recomputed or allocated
  const cCols = cols + 1;
  const cRows = rows + 1;
  const cLayers = layers + 1;
  const cornerBuf = new Float64Array(cCols * cRows * cLayers * 5);
  const cornerDone = new Uint8Array(cCols * cRows * cLayers);
  const invCols = 1 / cols;
  const invRows = 1 / rows;
  const invLayers = 1 / layers;

  const getCorner = (i: number, j: number, k: number) => {
    const idx = (j * cCols + i) * cLayers + k;
    const off = idx * 5;
    if (cornerDone[idx] === 0) {
      cornerDone[idx] = 1;
      const w = i > 0 && i < cols ? 0.85 * (hash(i, j, k * 0.13 + 1) - 0.5) : 0;
      const h = j > 0 && j < rows ? 0.85 * (hash(i, j, k * 0.13 + 2) - 0.5) : 0;
      const d = k > 0 && k < layers ? 0.5 * (hash(i, j, 3) - 0.5) : 0;
      const u = (i + w) * invCols;
      const v = j ? (j + h) * invRows : -0.1;
      wall.place(u, v, (k + d) * invLayers, _ruinSpot);
      cornerBuf[off] = _ruinSpot.x;
      cornerBuf[off + 1] = _ruinSpot.y;
      cornerBuf[off + 2] = _ruinSpot.z;
      cornerBuf[off + 3] = u;
      cornerBuf[off + 4] = v;
    }
    return off;
  };

  const pushVert = (part: number, x: number, y: number, z: number, tu: number, tv: number, r: number, g: number, b: number) => {
    pos[part].push(x, y, z);
    uvs[part].push(tu, tv);
    col[part].push(r, g, b, 1);
  };

  const outer = (part: number, o0: number, o1: number, o2: number, o3: number, right: boolean) => {
    const u0 = cornerBuf[o0 + 3], v0 = cornerBuf[o0 + 4];
    const u1 = cornerBuf[o1 + 3], v1 = cornerBuf[o1 + 4];
    const u2 = cornerBuf[o2 + 3], v2 = cornerBuf[o2 + 4];
    const u3 = cornerBuf[o3 + 3], v3 = cornerBuf[o3 + 4];
    const tu0 = fit ? (right ? 1 - u0 : u0) : (right ? long * (1 - u0) : long * u0);
    const tv0 = fit ? v0 : cornerBuf[o0 + 1];
    const tu1 = fit ? (right ? 1 - u1 : u1) : (right ? long * (1 - u1) : long * u1);
    const tv1 = fit ? v1 : cornerBuf[o1 + 1];
    const tu2 = fit ? (right ? 1 - u2 : u2) : (right ? long * (1 - u2) : long * u2);
    const tv2 = fit ? v2 : cornerBuf[o2 + 1];
    const tu3 = fit ? (right ? 1 - u3 : u3) : (right ? long * (1 - u3) : long * u3);
    const tv3 = fit ? v3 : cornerBuf[o3 + 1];
    const pp = pos[part], uu = uvs[part], cc = col[part];
    const x0 = cornerBuf[o0], y0 = cornerBuf[o0 + 1], z0 = cornerBuf[o0 + 2];
    const x1 = cornerBuf[o1], y1 = cornerBuf[o1 + 1], z1 = cornerBuf[o1 + 2];
    const x2 = cornerBuf[o2], y2 = cornerBuf[o2 + 1], z2 = cornerBuf[o2 + 2];
    const x3 = cornerBuf[o3], y3 = cornerBuf[o3 + 1], z3 = cornerBuf[o3 + 2];
    pp.push(x0, y0, z0, x1, y1, z1, x2, y2, z2, x0, y0, z0, x2, y2, z2, x3, y3, z3);
    uu.push(tu0, tv0, tu1, tv1, tu2, tv2, tu0, tv0, tu2, tv2, tu3, tv3);
    for (let k = 0; k < 6; k++) cc.push(tintR, tintG, tintB, 1);
  };

  const bare = (o0: number, o1: number, o2: number, o3: number, seed: number, f0: number, f1: number) => {
    const x0 = cornerBuf[o0], y0 = cornerBuf[o0 + 1], z0 = cornerBuf[o0 + 2];
    const x1 = cornerBuf[o1], y1 = cornerBuf[o1 + 1], z1 = cornerBuf[o1 + 2];
    const x2 = cornerBuf[o2], y2 = cornerBuf[o2 + 1], z2 = cornerBuf[o2 + 2];
    const x3 = cornerBuf[o3], y3 = cornerBuf[o3 + 1], z3 = cornerBuf[o3 + 2];
    const ex1 = x1 - x0, ey1 = y1 - y0, ez1 = z1 - z0;
    const ex2 = x2 - x0, ey2 = y2 - y0, ez2 = z2 - z0;
    const nx = ey1 * ez2 - ez1 * ey2;
    const ny = ez1 * ex2 - ex1 * ez2;
    const nz = ex1 * ey2 - ey1 * ex2;
    const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    const scale = ((hash(seed, 8) - 0.35) * 0.14) / nLen;
    const mx = (x0 + x1 + x2 + x3) * 0.25 + nx * scale;
    const my = (y0 + y1 + y2 + y3) * 0.25 + ny * scale;
    const mz = (z0 + z1 + z2 + z3) * 0.25 + nz * scale;
    const mu = mx * f0 + mz * f1 + my * 0.3, mv = my + mx * f1;
    const u0 = x0 * f0 + z0 * f1 + y0 * 0.3, v0 = y0 + x0 * f1;
    const u1 = x1 * f0 + z1 * f1 + y1 * 0.3, v1 = y1 + x1 * f1;
    const u2 = x2 * f0 + z2 * f1 + y2 * 0.3, v2 = y2 + x2 * f1;
    const u3 = x3 * f0 + z3 * f1 + y3 * 0.3, v3 = y3 + x3 * f1;
    const pp = pos[2], uu = uvs[2], cc = col[2];
    pp.push(
      x0, y0, z0, x1, y1, z1, mx, my, mz,
      x1, y1, z1, x2, y2, z2, mx, my, mz,
      x2, y2, z2, x3, y3, z3, mx, my, mz,
      x3, y3, z3, x0, y0, z0, mx, my, mz,
    );
    uu.push(
      u0, v0, u1, v1, mu, mv,
      u1, v1, u2, v2, mu, mv,
      u2, v2, u3, v3, mu, mv,
      u3, v3, u0, v0, mu, mv,
    );
    for (let k = 0; k < 12; k++) cc.push(1, 1, 1, 1);
  };

  const ox = (wall.b[1] - wall.a[1]) / long;
  const oz = -(wall.b[0] - wall.a[0]) / long;
  const crack = (oa: number, ob: number, side: number, wide: number, seed: number) => {
    const ax = cornerBuf[oa], ay = cornerBuf[oa + 1], az = cornerBuf[oa + 2];
    const dx = cornerBuf[ob] - ax, dyRaw = cornerBuf[ob + 1] - ay, dz = cornerBuf[ob + 2] - az;
    const span = Math.sqrt(dx * dx + dyRaw * dyRaw + dz * dz) || 1;
    const dy = dyRaw / span;
    const dl = (dz * ox - dx * oz) / span;
    for (let s = 0; s <= STEPS; s++) {
      const f = s / STEPS;
      const off = s > 0 && s < STEPS ? (hash(seed, s + 20) - 0.5) * 0.26 * span * (s & 1 ? 1 : 0.6) : 0;
      _ruinCrackX[s] = ax + dx * f + oz * dy * off;
      _ruinCrackY[s] = ay + dyRaw * f + dl * off;
      _ruinCrackZ[s] = az + dz * f - ox * dy * off;
      _ruinCrackW[s] = wide * (0.3 + 0.9 * hash(seed, s + 40));
    }
    const offX = ox * side * 0.004;
    const offZ = oz * side * 0.004;
    for (let s = 0; s < STEPS; s++) {
      const px = _ruinCrackX[s], py = _ruinCrackY[s], pz = _ruinCrackZ[s];
      const qx = _ruinCrackX[s + 1], qy = _ruinCrackY[s + 1], qz = _ruinCrackZ[s + 1];
      const lx = qx - px, ly = qy - py, lz = qz - pz;
      const nx = ly * oz, ny = lz * ox - lx * oz, nz = -ly * ox;
      const invL = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
      const ux = nx * invL, uy = ny * invL, uz = nz * invL;
      const ws = _ruinCrackW[s], wn = _ruinCrackW[s + 1];
      const q0x = px - ux * ws + offX, q0y = py - uy * ws, q0z = pz - uz * ws + offZ;
      const q1x = qx - ux * wn + offX, q1y = qy - uy * wn, q1z = qz - uz * wn + offZ;
      const q2x = qx + ux * wn + offX, q2y = qy + uy * wn, q2z = qz + uz * wn + offZ;
      const q3x = px + ux * ws + offX, q3y = py + uy * ws, q3z = pz + uz * ws + offZ;
      if (side > 0) {
        pushVert(3, q0x, q0y, q0z, 0, 0, 1, 1, 1);
        pushVert(3, q1x, q1y, q1z, 0, 0, 1, 1, 1);
        pushVert(3, q2x, q2y, q2z, 0, 0, 1, 1, 1);
        pushVert(3, q0x, q0y, q0z, 0, 0, 1, 1, 1);
        pushVert(3, q2x, q2y, q2z, 0, 0, 1, 1, 1);
        pushVert(3, q3x, q3y, q3z, 0, 0, 1, 1, 1);
      } else {
        pushVert(3, q0x, q0y, q0z, 0, 0, 1, 1, 1);
        pushVert(3, q2x, q2y, q2z, 0, 0, 1, 1, 1);
        pushVert(3, q1x, q1y, q1z, 0, 0, 1, 1, 1);
        pushVert(3, q0x, q0y, q0z, 0, 0, 1, 1, 1);
        pushVert(3, q3x, q3y, q3z, 0, 0, 1, 1, 1);
        pushVert(3, q2x, q2y, q2z, 0, 0, 1, 1, 1);
      }
    }
  };

  const along0 = (wall.b[0] - wall.a[0]) / long;
  const along1 = (wall.b[1] - wall.a[1]) / long;
  const harmArr = wall.harm;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      for (let k = 0; k < layers; k++) {
        if (!wall.stands(i, j, k)) continue;
        const id = wall.id(i, j, k);
        const seed = id + 1;
        let r0 = -1, r1 = -1, r2 = -1, r3 = -1;
        let l0 = -1, l1 = -1, l2 = -1, l3 = -1;
        if (k === layers - 1) {
          r0 = getCorner(i + 1, j, k + 1); r1 = getCorner(i, j, k + 1); r2 = getCorner(i, j + 1, k + 1); r3 = getCorner(i + 1, j + 1, k + 1);
          outer(0, r0, r1, r2, r3, true);
        } else if (!wall.stands(i, j, k + 1)) {
          bare(getCorner(i + 1, j, k + 1), getCorner(i, j, k + 1), getCorner(i, j + 1, k + 1), getCorner(i + 1, j + 1, k + 1), seed, along0, along1);
        }
        if (k === 0) {
          l0 = getCorner(i, j, k); l1 = getCorner(i + 1, j, k); l2 = getCorner(i + 1, j + 1, k); l3 = getCorner(i, j + 1, k);
          outer(0, l0, l1, l2, l3, false);
        } else if (!wall.stands(i, j, k - 1)) {
          bare(getCorner(i, j, k), getCorner(i + 1, j, k), getCorner(i + 1, j + 1, k), getCorner(i, j + 1, k), seed + 0.1, along0, along1);
        }
        if (j === rows - 1) {
          outer(1, getCorner(i, j + 1, k), getCorner(i + 1, j + 1, k), getCorner(i + 1, j + 1, k + 1), getCorner(i, j + 1, k + 1), false);
        } else if (!wall.stands(i, j + 1, k)) {
          bare(getCorner(i, j + 1, k), getCorner(i + 1, j + 1, k), getCorner(i + 1, j + 1, k + 1), getCorner(i, j + 1, k + 1), seed + 0.2, 1, 0);
        }
        if (j > 0 && !wall.stands(i, j - 1, k)) {
          bare(getCorner(i, j, k + 1), getCorner(i + 1, j, k + 1), getCorner(i + 1, j, k), getCorner(i, j, k), seed + 0.3, 1, 0);
        }
        if (i === cols - 1) {
          outer(1, getCorner(i + 1, j, k), getCorner(i + 1, j, k + 1), getCorner(i + 1, j + 1, k + 1), getCorner(i + 1, j + 1, k), false);
        } else if (!wall.stands(i + 1, j, k)) {
          bare(getCorner(i + 1, j, k), getCorner(i + 1, j, k + 1), getCorner(i + 1, j + 1, k + 1), getCorner(i + 1, j + 1, k), seed + 0.4, -along1, along0);
        }
        if (i === 0) {
          outer(1, getCorner(i, j, k + 1), getCorner(i, j, k), getCorner(i, j + 1, k), getCorner(i, j + 1, k + 1), false);
        } else if (!wall.stands(i - 1, j, k)) {
          bare(getCorner(i, j, k + 1), getCorner(i, j, k), getCorner(i, j + 1, k), getCorner(i, j + 1, k + 1), seed + 0.5, -along1, along0);
        }
        const harm = harmArr[id];
        if (harm < 0.2) continue;
        const crackWide = 0.001 + 0.0055 * harm ** 1.5;
        if (k === layers - 1) {
          if (hash(seed, 0, 1) < harm + 0.3) crack(r0, r1, 1, crackWide, seed * 7);
          if (hash(seed, 1, 1) < harm + 0.3) crack(r1, r2, 1, crackWide, seed * 7 + 1);
          if (hash(seed, 2, 1) < harm + 0.3) crack(r2, r3, 1, crackWide, seed * 7 + 2);
          if (hash(seed, 3, 1) < harm + 0.3) crack(r3, r0, 1, crackWide, seed * 7 + 3);
        }
        if (k === 0) {
          if (hash(seed, 0, -1) < harm + 0.3) crack(l0, l1, -1, crackWide, seed * 7);
          if (hash(seed, 1, -1) < harm + 0.3) crack(l1, l2, -1, crackWide, seed * 7 + 1);
          if (hash(seed, 2, -1) < harm + 0.3) crack(l2, l3, -1, crackWide, seed * 7 + 2);
          if (hash(seed, 3, -1) < harm + 0.3) crack(l3, l0, -1, crackWide, seed * 7 + 3);
        }
      }
    }
  }
  let totalPos = 0;
  for (let p = 0; p < 4; p++) totalPos += pos[p].length;
  const g = into && totalPos <= into.attributes.position.array.length ? into : rubbleOf(totalPos / 3);
  const { position, uv, color, normal } = g.attributes as Record<string, THREE.BufferAttribute>;
  const at = position.array as Float32Array, n = normal.array as Float32Array;
  g.clearGroups();
  let pOff = 0, uOff = 0, cOff = 0, vFrom = 0;
  for (let p = 0; p < 4; p++) {
    const pp = pos[p];
    if (pp.length > 0) {
      at.set(pp, pOff); pOff += pp.length;
      uv.array.set(uvs[p], uOff); uOff += uvs[p].length;
      color.array.set(col[p], cOff); cOff += col[p].length;
      const vCount = pp.length / 3;
      g.addGroup(vFrom, vCount, p);
      vFrom += vCount;
    }
  }
  g.setDrawRange(0, vFrom);
  // Each triangle by itself, and the box around them
  const { min, max } = _ruinBox.makeEmpty();
  for (let i = 0; i < totalPos; i += 9) {
    const ux = at[i + 6] - at[i + 3], uy = at[i + 7] - at[i + 4], uz = at[i + 8] - at[i + 5];
    const vx = at[i] - at[i + 3], vy = at[i + 1] - at[i + 4], vz = at[i + 2] - at[i + 5];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    for (let k = i; k < i + 9; k += 3) {
      n[k] = x * l; n[k + 1] = y * l; n[k + 2] = z * l;
      if (at[k] < min.x) min.x = at[k];
      if (at[k] > max.x) max.x = at[k];
      if (at[k + 1] < min.y) min.y = at[k + 1];
      if (at[k + 1] > max.y) max.y = at[k + 1];
      if (at[k + 2] < min.z) min.z = at[k + 2];
      if (at[k + 2] > max.z) max.z = at[k + 2];
    }
  }
  _ruinBox.getBoundingSphere(g.boundingSphere ??= new THREE.Sphere());
  for (const a of [position, uv, color, normal]) {
    a.clearUpdateRanges();
    a.addUpdateRange(0, vFrom * a.itemSize);
    a.needsUpdate = true;
  }
  return g;
}

/** Room for what is left of a wall, in so many vertices */
function rubbleOf(vertices: number) {
  const g = new THREE.BufferGeometry();
  for (const [name, size] of [['position', 3], ['uv', 2], ['color', 4], ['normal', 3]] as const) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(vertices * size), size));
  return g;
}
