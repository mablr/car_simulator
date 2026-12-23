import * as THREE from 'three';
import { loosened, Obstacle, type ObstacleSet } from '../physics/obstacles';
import type { Post } from '../physics/post';
import type { Rail } from '../physics/rail';
import { Timber } from '../physics/timber';
import type { Blow } from '../physics/vehicle';
import type { Wall } from '../physics/wall';
import { photo } from '../render/photo';
import { chosenQuality, COST } from '../render/quality';
import { noiseTexture } from './kit';
import { Masonry } from './masonry';

/** Something for the eyes and ears: `size` 0 to 1 */
export interface Break { kind: 'glass' | 'concrete' | 'wood' | 'metal'; at: THREE.Vector3; v: THREE.Vector3; size: number }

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

interface Bent { post: Post; parts: PostPart[]; home: THREE.Matrix4; show: (on: boolean) => void; group?: THREE.Group; shape: number; wobble: number; age: number; glassGone: boolean; bare?: boolean; body?: Timber; base?: THREE.Matrix4 }
interface Broken { wall: Wall; look: WallLook; show: (on: boolean) => void; seen: number; mesh?: THREE.Mesh }
interface Fence { rail: Rail; geometry: THREE.BufferGeometry; material: THREE.Material; home: THREE.Matrix4; show: (on: boolean) => void; seen: number; mesh?: THREE.Mesh; body?: Obstacle }
interface Hat { mesh: THREE.Mesh; body: Obstacle; base: THREE.Matrix4; hops: number }
interface Chunk { body: Obstacle; shape: number; slot: number }

const hash = (a: number, b: number, c = 0) => { const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return s - Math.floor(s); };
const about = (spread: number) => (Math.random() - 0.5) * spread;
/** Between these heights a post folds, m */
const [FOLD0, FOLD1] = [0.08, 0.62];
/** Posts lying about at once */
const MOST_TORN = 10;
/** Panels of railing bent or lying about at once */
const MOST_BENT = 40;
const WHITE = new THREE.Color(1, 1, 1);
const LIMESTONE = new THREE.Color(1.12, 1.06, 0.95);
const DARK = new THREE.Color(0x4a4640);
/** Bends in one crack */
const STEPS = 6;

/** The middle line of a post bent by `angle`, at height `s` along it: how far over, how high, and its slope there */
function curve(s: number, angle: number) {
  if (s <= FOLD0 || angle < 1e-4) return [0, s, 0];
  const r = (FOLD1 - FOLD0) / angle;
  const a = angle * Math.min(1, (s - FOLD0) / (FOLD1 - FOLD0));
  const rest = Math.max(0, s - FOLD1);
  return [r * (1 - Math.cos(a)) + rest * Math.sin(a), FOLD0 + r * Math.sin(a) + rest * Math.cos(a), a];
}

/** Bend a part towards (dx, dz), and flatten the tube where it folds */
function bend(from: THREE.BufferGeometry, to: THREE.BufferGeometry, angle: number, dx: number, dz: number) {
  const [p, q] = [from.attributes.position, to.attributes.position];
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const [over, up, a] = curve(y, angle);
    const pinch = Math.exp(-(((y - 0.35) / 0.16) ** 2)) * Math.min(1, angle);
    const along = (x * dx + z * dz) * (1 - 0.55 * pinch);
    const across = (x * dz - z * dx) * (1 + 0.3 * pinch);
    const c = Math.cos(a);
    q.setXYZ(i, dx * (over + along * c) + dz * across, up - along * Math.sin(a), dz * (over + along * c) - dx * across);
  }
  q.needsUpdate = true;
  to.computeVertexNormals();
  to.computeBoundingSphere();
}

/** A lump of broken concrete, about 1 across */
export function lump(seed: number) {
  const g = new THREE.BoxGeometry(1, 1, 1, 3, 3, 3).toNonIndexed();
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const n = (k: number) => hash(Math.round(x * 6) + seed * 9, Math.round(y * 6) + 5, Math.round(z * 6) + k * 13) - 0.5;
    // Broken along a few planes, with the corners knocked off
    const round = 1 - 0.42 * Math.max(0, x * x + y * y + z * z - 0.3);
    const lean = 0.22 * (hash(seed, 1) - 0.5);
    p.setXYZ(i, x * round + n(1) * 0.13 + lean * y, y * round + n(2) * 0.13, z * round + n(3) * 0.13 - lean * x);
  }
  g.computeVertexNormals();
  g.computeBoundingBox();
  const size = g.boundingBox!.getSize(new THREE.Vector3());
  return g.center().scale(1 / size.x, 1 / size.y, 1 / size.z);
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
  private torn: Bent[] = [];
  private readonly chunks: Chunk[] = [];
  private readonly lumps: THREE.InstancedMesh[];
  private readonly free: number[][];
  private readonly raw: THREE.MeshStandardMaterial;
  private readonly crack = new THREE.MeshBasicMaterial({ color: DARK, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  private readonly fences: Fence[] = [];
  private bent: Fence[] = [];
  private hats: Hat[] = [];
  private readonly masonry = new Masonry((on, at, normal, kJ) => this.spall(on, at, normal, kJ));
  private readonly most = COST[chosenQuality()].rubble;
  private readonly m = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();
  private readonly w = new THREE.Vector3();
  private readonly size = new THREE.Vector3();
  private readonly tint = new THREE.Color();

  constructor(private readonly obstacles: ObstacleSet) {
    const map = noiseTexture([158, 152, 143], 60, 2, 1);
    this.raw = photo(new THREE.MeshStandardMaterial({ map, roughness: 0.97, vertexColors: true, flatShading: true }), 'concrete', { replace: true, loose: true });
    const loose = photo(new THREE.MeshStandardMaterial({ map, roughness: 0.97, flatShading: true }), 'concrete', { replace: true });
    this.lumps = [1, 2, 3].map((seed) => {
      const mesh = new THREE.InstancedMesh(lump(seed), loose, this.most);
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

  /** @param show puts the sound one on the map, or takes it away */
  post(post: Post, parts: PostPart[], home: THREE.Matrix4, show: (on: boolean) => void) {
    this.posts.push({ post, parts, home, show, shape: 0, wobble: 0, age: 0, glassGone: false });
  }

  wall(wall: Wall, look: WallLook, show: (on: boolean) => void) {
    this.walls.push({ wall, look, show, seen: 0 });
  }

  /** A panel of railings, modelled like a post, its length along z */
  rail(rail: Rail, geometry: THREE.BufferGeometry, material: THREE.Material, home: THREE.Matrix4, show: (on: boolean) => void) {
    this.fences.push({ rail, geometry, material, home, show, seen: 0 });
  }

  /** What the car has just done to something fixed */
  feed(b: Blow) {
    this.masonry.feed(b);
  }

  update(dt: number) {
    this.moving = false;
    this.masonry.update(dt);
    for (let i = 0; i < this.fences.length; i++) {
      const f = this.fences[i];
      if (f.rail.version !== f.seen || (f.rail.broken && !f.body)) this.fold(f);
    }
    for (const f of this.bent) if (f.body?.awake) {
      this.moving = true;
      f.mesh!.matrix.compose(f.body.position, f.body.rotation, this.size.set(1, 1, 1)).multiply(this.m.makeTranslation(-0.35 * f.rail.dent, -f.rail.hy, 0));
      f.mesh!.matrixWorldNeedsUpdate = true;
    }
    for (const h of this.hats) if (h.body.awake) {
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
    for (let i = 0; i < this.posts.length; i++) {
      const b = this.posts[i];
      if (b.post.stirred || b.group) this.sway(b, dt);
    }
    for (let i = 0; i < this.walls.length; i++) {
      const b = this.walls[i];
      if (b.wall.version !== b.seen) this.crumble(b);
    }
    for (const b of this.torn) {
      const body = b.body!;
      if (body.knock > 1.5) this.events.push({ kind: 'metal', at: body.position, v: body.velocity, size: Math.min(1, body.knock * 0.08) });
      body.knock = 0;
      if (!body.awake) continue;
      this.moving = true;
      b.group!.matrix.compose(body.position, body.rotation, this.size.set(1, 1, 1)).multiply(b.base!);
      b.group!.matrixWorldNeedsUpdate = true;
    }
    let stirred = false;
    for (const c of this.chunks) if (c.body.awake) { this.put(c); stirred = true; }
    if (stirred) {
      this.moving = true;
      for (const mesh of this.lumps) mesh.instanceMatrix.needsUpdate = true;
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
        const top = curve(post.height * 0.88, post.angle)[1];
        this.events.push({ kind: 'glass', at: this.v.setFromMatrixPosition(b.home).clone().setY(b.home.elements[13] + top), v: new THREE.Vector3(), size: 0.35 });
      }
      post.jolt = 0;
      if (!b.group) {
        b.show(false);
        b.group = new THREE.Group();
        for (const p of b.parts) {
          const mesh = new THREE.Mesh(p.geometry.clone(), p.material);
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
      const [over, up, a] = curve(middle.y, post.angle);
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
      const mesh = new THREE.Mesh(g, p.material);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.hats.push({ mesh, body, base: new THREE.Matrix4().makeTranslation(-middle.x, -middle.y, -middle.z), hops: 0 });
      if (this.hats.length > MOST_TORN * 2) this.lose(this.hats.shift()!);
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
    this.form(b, post.angle);
    const way = this.v.copy(post.lean).setY(0).normalize().clone();
    const foot = new THREE.Vector3().setFromMatrixPosition(b.home);
    const at = (s: number) => { const [over, up] = curve(s, post.angle); return foot.clone().addScaledVector(way, over).setY(foot.y + Math.max(up, 0.06)); };
    const marks = [0, FOLD1 * 0.6, FOLD1 + (post.height - FOLD1) * 0.33, FOLD1 + (post.height - FOLD1) * 0.67, post.height].map((s) => at(Math.min(s, post.height)));
    const r = Math.max(0.05, post.hx * 0.5);
    const wood = marks.slice(1).map((p, i) => ({ a: marks[i], b: p, r, limb: null }));
    const feet = marks.map((p) => ({ at: p.clone(), r, limb: null, grip: 0.45 }));
    const weights = wood.map((s, i) => ({ at: s.a.clone().lerp(s.b, 0.5), mass: post.weight * [0.4, 0.25, 0.18, 0.17][i] }));
    const body = new Timber(wood, feet, weights, marks[4].clone().sub(marks[0]));
    // Off the bumper: its foot goes with the car, its head hangs back
    body.velocity.copy(hit).setY(0).multiplyScalar(0.75);
    body.velocity.y = Math.min(2.5, hit.length() * 0.06);
    body.spin.set(hit.z, 0, -hit.x).multiplyScalar(-0.05);
    b.body = body;
    b.base = new THREE.Matrix4().makeTranslation(-body.origin.x, -body.origin.y, -body.origin.z).multiply(b.home);
    this.obstacles.add(body);
    this.torn.push(b);
    this.events.push({ kind: 'metal', at: foot, v: hit, size: 0.8 });
    if (this.torn.length > MOST_TORN) {
      const old = this.torn.shift()!;
      this.obstacles.remove(old.body!);
      this.discard(old);
    }
    this.moving = true;
  }

  private discard(b: Bent) {
    if (!b.group) return;
    this.group.remove(b.group);
    for (const c of b.group.children) (c as THREE.Mesh).geometry.dispose();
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
      f.mesh = new THREE.Mesh(f.geometry.clone(), f.material);
      f.mesh.castShadow = f.mesh.receiveShadow = true;
      f.mesh.matrixAutoUpdate = false;
      f.mesh.matrix.copy(f.home);
      this.group.add(f.mesh);
      this.bent.push(f);
      this.events.push({ kind: 'metal', at: rail.position, v: rail.velocity, size: Math.min(0.7, rail.jolt / 1.5e5) });
      if (this.bent.length > MOST_BENT) {
        const old = this.bent.shift()!;
        if (old.body) this.obstacles.remove(old.body);
        this.group.remove(old.mesh!);
      }
    }
    this.moving = true;
    if (f.seen !== rail.version) {
      f.seen = rail.version;
      const [p, q] = [f.geometry.attributes.position, f.mesh.geometry.attributes.position];
      for (let i = 0; i < p.count; i++) {
        const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
        const s = rail.shift(z, y);
        // It gets no longer by folding, and bars bow a little each their own way
        const own = s * 0.12 * (hash(Math.round(z * 8), 3) - 0.5);
        q.setXYZ(i, x + s, y - Math.min(y, (0.32 * s * s) / Math.max(0.3, y)), z + own);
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
      b.mesh = new THREE.Mesh(undefined, [look.skin, look.cap ?? look.skin, this.raw, this.crack]);
      b.mesh.castShadow = b.mesh.receiveShadow = true;
      b.mesh.matrixAutoUpdate = false;
      this.group.add(b.mesh);
    }
    b.seen = wall.version;
    b.mesh.geometry.dispose();
    b.mesh.geometry = ruin(wall, look);
    this.masonry.prune(wall);
    this.moving = true;
    if (!wall.out.length) return;

    const { cols, rows, layers } = wall;
    const [dx, dy, dz] = [wall.long / cols, wall.tall / rows, wall.thick / layers];
    const from = new THREE.Vector3();
    const heading = Math.atan2(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
    let hits = 0;
    for (const { lump: { i, j, k }, hit, by, kJ } of wall.out) {
      wall.place((i + 0.5) / cols, (j + 0.5) / rows, (k + 0.5) / layers, from);
      if (hit) hits++;
      // A light blow leaves gravel, a hard one throws whole blocks
      const pieces = !hit ? [0.92] : kJ < 20 ? [0.42, 0.34, 0.26] : kJ < 60 ? [0.62, 0.42] : kJ < 150 ? [0.82, 0.4] : [0.96];
      for (const s of pieces) {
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
    const last = wall.out[wall.out.length - 1];
    wall.place((last.lump.i + 0.5) / cols, (last.lump.j + 0.5) / rows, 0.5, from);
    this.events.push({ kind: 'concrete', at: from.clone(), v: last.by.clone(), size: Math.min(1, 0.25 + 0.09 * hits + 0.04 * wall.out.length) });
    wall.out.length = 0;
  }

  /** A loose lump that the car, the ground and other things feel. The oldest makes room. */
  private scatter(at: THREE.Vector3, size: THREE.Vector3, v: THREE.Vector3, heading: number, spin: number, tint = WHITE) {
    let c: Chunk;
    if (this.chunks.length >= this.most) {
      c = this.chunks.shift()!;
      this.obstacles.remove(c.body);
      this.hide(c);
    } else c = { shape: 0, slot: 0 } as Chunk;
    const shape = Math.floor(Math.random() * this.lumps.length);
    const slot = this.free[shape].pop() ?? this.lumps[shape].count++;
    const half = size.clone().multiplyScalar(0.5);
    const body = new Obstacle({ kind: 'box', half }, at, { heading, mass: Math.max(4, 2300 * size.x * size.y * size.z * 0.8) });
    // A softer touch, so that a bumper shoves it along rather than shoots it off
    body.heft = body.mass * 0.4;
    body.velocity.copy(v);
    body.spin.set(about(spin), about(spin), about(spin));
    body.airDrag = 0.01;
    body.awake = true;
    this.obstacles.add(body);
    Object.assign(c, { body, shape, slot });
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

  /** What a blow of so many kJ knocks out of a wall */
  private spall(on: Obstacle, at: THREE.Vector3, normal: THREE.Vector3, kJ: number) {
    if (kJ < 0.4) return;
    const size = Math.min(1, Math.cbrt(kJ) / 8);
    this.events.push({ kind: 'concrete', at: at.clone().addScaledVector(normal, 0.05), v: normal.clone().multiplyScalar(1 + 3 * size), size });
    // Walls that give way throw out their own lumps
    if (on.yields || kJ < 18) return;
    const big = Math.min(0.5, 0.065 * Math.cbrt(kJ));
    const n = Math.min(6, Math.round(1 + kJ / 50));
    for (let i = 0; i < n; i++) {
      const s = big * (i ? 0.45 + 0.4 * Math.random() : 1);
      // Out to the sides, as the car stands in front
      const side = (i % 2 ? 1 : -1) * (0.95 + 0.25 * Math.random());
      this.v.copy(at).addScaledVector(normal, s * 0.7 + 0.05);
      this.v.x -= normal.z * side;
      this.v.z += normal.x * side;
      this.v.y += Math.random() * 0.4;
      this.w.copy(normal).multiplyScalar(0.6 + 2 * size * Math.random());
      const out = Math.sign(side) * (0.4 + 2.5 * size * Math.random());
      this.w.x -= normal.z * out;
      this.w.z += normal.x * out;
      this.w.y = 1.5 * size * Math.random();
      this.scatter(this.v, this.size.set(s * (0.5 + 0.4 * Math.random()), s * (0.6 + 0.4 * Math.random()), s), this.w, Math.random() * 6.28, 6, LIMESTONE);
    }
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
    for (const b of this.posts) {
      if (b.group || b.body) this.straighten(b);
      b.body = b.base = undefined;
      b.glassGone = b.bare = false;
      b.wobble = b.age = 0;
    }
    for (const b of this.walls) {
      b.seen = 0;
      if (!b.mesh) continue;
      this.group.remove(b.mesh);
      b.mesh.geometry.dispose();
      b.mesh = undefined;
      b.show(true);
    }
    for (const f of this.fences) {
      f.seen = 0;
      f.body = undefined;
      if (!f.mesh) continue;
      this.group.remove(f.mesh);
      f.mesh.geometry.dispose();
      f.mesh = undefined;
      f.show(true);
    }
    this.bent = [];
    this.empty();
  }

  dispose() {
    this.reset();
    for (const mesh of this.lumps) mesh.geometry.dispose();
    this.masonry.dispose();
    this.raw.map!.dispose();
    for (const mat of [this.raw, this.crack, this.lumps[0].material]) (mat as THREE.Material).dispose();
  }
}

/** What is left of a wall. Lumps meet at corners that are out of line, so holes get ragged edges. */
export function ruin(wall: Wall, look: WallLook) {
  const { cols, rows, layers, long } = wall;
  const pos: number[][] = [[], [], [], []];
  const uvs: number[][] = [[], [], [], []];
  const col: number[][] = [[], [], [], []];
  const tint = look.tint ?? WHITE;
  const spot = new THREE.Vector3();
  const corner = (i: number, j: number, k: number) => {
    const w = i > 0 && i < cols ? 0.85 * (hash(i, j, k * 0.13 + 1) - 0.5) : 0;
    const h = j > 0 && j < rows ? 0.85 * (hash(i, j, k * 0.13 + 2) - 0.5) : 0;
    const d = k > 0 && k < layers ? 0.5 * (hash(i, j, 3) - 0.5) : 0;
    // Its foot goes on into the ground
    const [u, v] = [(i + w) / cols, j ? (j + h) / rows : -0.1];
    return { p: wall.place(u, v, (k + d) / layers, spot).toArray(), u, v };
  };
  type C = ReturnType<typeof corner>;
  const tri = (part: number, cs: { p: number[]; t: number[] }[], shade: THREE.Color) => {
    for (const c of cs) { pos[part].push(...c.p); uvs[part].push(...c.t); col[part].push(shade.r, shade.g, shade.b, 1); }
  };
  /** An outer face; `right` says from which end its texture runs */
  const outer = (part: number, q: C[], right: boolean) => {
    const t = (c: C) => (look.fit ? [right ? 1 - c.u : c.u, c.v] : [right ? long * (1 - c.u) : long * c.u, c.p[1]]);
    const [a, b, c, d] = q.map((n) => ({ p: n.p, t: t(n) }));
    tri(part, [a, b, c, a, c, d], tint);
  };
  /** A face laid bare: rough, with its middle in or out */
  const bare = (q: C[], seed: number, flat: [number, number]) => {
    const mid = [0, 1, 2].map((n) => q.reduce((s, c) => s + c.p[n] / 4, 0));
    const [a, b, c] = q.map((n) => new THREE.Vector3(...(n.p as [number, number, number])));
    const n = b.sub(a).cross(c.sub(a)).normalize().multiplyScalar((hash(seed, 8) - 0.35) * 0.14);
    const m = [mid[0] + n.x, mid[1] + n.y, mid[2] + n.z];
    const t = (p: number[]) => [p[0] * flat[0] + p[2] * flat[1] + p[1] * 0.3, p[1] + p[0] * flat[1]];
    for (let e = 0; e < 4; e++) {
      const [f, g] = [q[e].p, q[(e + 1) % 4].p];
      tri(2, [{ p: f, t: t(f) }, { p: g, t: t(g) }, { p: m, t: t(m) }], WHITE);
    }
  };
  const [ox, oz] = [(wall.b[1] - wall.a[1]) / long, -(wall.b[0] - wall.a[0]) / long];
  /** A dark, uneven line on the face, from one corner to the next */
  const crack = (a: C, b: C, side: number, wide: number, seed: number) => {
    const span = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]) || 1;
    // It wanders on its way, within the face
    const [dy, dl] = [(b.p[1] - a.p[1]) / span, ((b.p[2] - a.p[2]) * ox - (b.p[0] - a.p[0]) * oz) / span];
    const at = Array.from({ length: STEPS + 1 }, (_, s) => {
      const f = s / STEPS;
      const off = s && s < STEPS ? (hash(seed, s + 20) - 0.5) * 0.26 * span * (s % 2 ? 1 : 0.6) : 0;
      return [a.p[0] + (b.p[0] - a.p[0]) * f + oz * dy * off, a.p[1] + (b.p[1] - a.p[1]) * f + dl * off, a.p[2] + (b.p[2] - a.p[2]) * f - ox * dy * off];
    });
    const width = at.map((_, s) => wide * (0.3 + 0.9 * hash(seed, s + 40)));
    for (let s = 0; s < STEPS; s++) {
      const [p, q] = [at[s], at[s + 1]];
      const [lx, ly, lz] = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
      // Across it, on the face
      const [nx, ny, nz] = [ly * oz, lz * ox - lx * oz, -ly * ox];
      const l = Math.hypot(nx, ny, nz) || 1;
      const e = (o: number[], f: number) => ({ p: [o[0] + (nx / l) * f + ox * side * 0.004, o[1] + (ny / l) * f, o[2] + (nz / l) * f + oz * side * 0.004], t: [0, 0] });
      const quad = [e(p, -width[s]), e(q, -width[s + 1]), e(q, width[s + 1]), e(p, width[s])];
      tri(3, side > 0 ? [quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]] : [quad[0], quad[2], quad[1], quad[0], quad[3], quad[2]], WHITE);
    }
  };

  const along: [number, number] = [(wall.b[0] - wall.a[0]) / long, (wall.b[1] - wall.a[1]) / long];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) for (let k = 0; k < layers; k++) {
    if (!wall.stands(i, j, k)) continue;
    const c = (x: number, y: number, z: number) => corner(i + x, j + y, k + z);
    const seed = wall.id(i, j, k) + 1;
    // Anticlockwise from outside. +w is to the right of the way from a to b.
    const right = () => [c(1, 0, 1), c(0, 0, 1), c(0, 1, 1), c(1, 1, 1)];
    const left = () => [c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0)];
    if (k === layers - 1) outer(0, right(), true);
    else if (!wall.stands(i, j, k + 1)) bare(right(), seed, along);
    if (k === 0) outer(0, left(), false);
    else if (!wall.stands(i, j, k - 1)) bare(left(), seed + 0.1, along);
    const top = () => [c(0, 1, 0), c(1, 1, 0), c(1, 1, 1), c(0, 1, 1)];
    if (j === rows - 1) outer(1, top(), false);
    else if (!wall.stands(i, j + 1, k)) bare(top(), seed + 0.2, [1, 0]);
    if (j > 0 && !wall.stands(i, j - 1, k)) bare([c(0, 0, 1), c(1, 0, 1), c(1, 0, 0), c(0, 0, 0)], seed + 0.3, [1, 0]);
    const far = () => [c(1, 0, 0), c(1, 0, 1), c(1, 1, 1), c(1, 1, 0)];
    const near = () => [c(0, 0, 1), c(0, 0, 0), c(0, 1, 0), c(0, 1, 1)];
    if (i === cols - 1) outer(1, far(), false);
    else if (!wall.stands(i + 1, j, k)) bare(far(), seed + 0.4, [-along[1], along[0]]);
    if (i === 0) outer(1, near(), false);
    else if (!wall.stands(i - 1, j, k)) bare(near(), seed + 0.5, [-along[1], along[0]]);
    const harm = wall.harm[wall.id(i, j, k)];
    if (harm < 0.2) continue;
    for (const [side, face, shown] of [[1, right, k === layers - 1], [-1, left, k === 0]] as const) if (shown) {
      const q = face();
      for (let e = 0; e < 4; e++) if (hash(seed, e, side) < harm + 0.3) crack(q[e], q[(e + 1) % 4], side, 0.001 + 0.0055 * harm ** 1.5, seed * 7 + e);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos.flat(), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs.flat(), 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col.flat(), 4));
  let from = 0;
  pos.forEach((p, part) => { if (p.length) g.addGroup(from, p.length / 3, part); from += p.length / 3; });
  g.computeVertexNormals();
  return g;
}
