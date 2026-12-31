import * as THREE from 'three';
import { Obstacle, type ObstacleSet } from '../physics/obstacles';
import { Timber, type Wood } from '../physics/timber';
import type { Blow } from '../physics/vehicle';
import { lateThing } from '../render/late';
import { chosenQuality, COST } from '../render/quality';
import { Marks, sleeve, stage } from '../render/wounds';
import type { Break } from './breakage';
import { still } from './scatter';

export interface Pole { x: number; y: number; z: number; /** Across the line, for its arms */ yaw: number }

/** What the poles of a map look like and are made of. Lengths in m, all from the foot of the pole. */
export interface PoleKind {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  radius: number;
  height: number;
  /** Where the cables hang: across the line, height, along the line */
  arms: readonly (readonly [across: number, up: number, along: number])[];
  /** Share of the texture per metre of height, so that a stump keeps its grain */
  grain?: number;
  sag(span: number): number;
  cable: { color: number; opacity: number };
  names?: [poles: string, cables: string];
  casts?: boolean;
  /** Poles further away than this are not drawn */
  seen: number;
}

/** Pieces a cable is made of between two poles */
const LINKS = 10;
const NODES = LINKS + 1;
/** The pole snaps this far above the ground, m */
const BREAK_AT = 0.28;
const CHUNK = 400;
const STEP = 1 / 120;
const ROUNDS = 10;
/** How a cable pulls once it is taut, N/m and N s/m, and what its fastening bears, N */
const STIFF = 9000;
const DAMP = 260;
const HOLDS = 4300;
/** A cable that has just parted is live until the fuse blows, s. A loose end near the ground or the car arcs across, m. */
const LIVE = 2.4;
const JUMPS = 0.7;
/** Half of the car's body, m */
const CAR = new THREE.Vector3(0.9, 0.66, 2.1);
const UP = new THREE.Vector3(0, 1, 0);
const GONE = new THREE.Matrix4().makeScale(0, 0, 0);

const hash = (n: number) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
/** Dry wood does not break flat: long splinters all round, m */
const jag = (a: number) => 0.13 * Math.sin(a * 3 + 1) + 0.09 * Math.sin(a * 7 + 2) + 0.05 * Math.sin(a * 13);

/** Force at bumper height that snaps a wooden pole, N: half that of a living trunk, as it is dry and stands in no roots */
export const poleStrength = (radius: number) => 62e6 * radius ** 3;

/** One cable between two poles, once it hangs free */
interface Rope {
  span: number;
  arm: number;
  /** One node more than at first once it has parted: the two at `cut` and after it were one */
  at: Float64Array;
  was: Float64Array;
  nodes: number;
  /** Last node before the gap; -1 while it is whole */
  cut: number;
  /** Length of one link */
  link: number;
  /** Its ends still hang on their insulators */
  held: [boolean, boolean];
  /** Loose ends where current still wants to go, for whoever draws the arcs, and s until each spits again */
  tips: Tip[];
  live: number;
}
interface Tip { node: number; at: THREE.Vector3; to: THREE.Vector3; wait: number }

interface Standing extends Pole { obstacle: Obstacle; chunk: THREE.InstancedMesh; index: number; kJ: number; /** Not yet thrown out as splinters */ fresh: number; /** Since the last blow, and since the first of this series, s */ quiet: number; age: number; slot: number; gash?: THREE.Matrix4; down?: Down; line: number; place: number }
interface Down { body: Timber; top: THREE.Mesh; stump: THREE.Mesh; home: THREE.Matrix4; base: THREE.Matrix4; quiet: number }
interface Span { a: Standing; b: Standing; ropes?: Rope[]; still: number }

/** The pole cut through: what stands or what falls, with a torn end of raw wood */
function broken(whole: THREE.BufferGeometry, radius: number, grain: number, top: boolean) {
  const g = whole.index ? whole.toNonIndexed() : whole.clone();
  const { position: p, uv } = g.attributes;
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const at = BREAK_AT + jag(Math.atan2(z, x));
    if (top ? y >= at : y <= at) continue;
    // Whatever sat on the lost part shrinks into the wood
    const k = Math.min(1, radius / (Math.hypot(x, z) || 1));
    p.setXYZ(i, x * k, at, z * k);
    if (uv) uv.setY(i, uv.getY(i) + (at - y) * grain);
  }
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/** Raw wood that closes the break. Its rim follows the corners of the pole, so that no gap is left. */
function tornEnd(whole: THREE.BufferGeometry, radius: number, top: boolean) {
  const p = whole.attributes.position;
  const corners = new Map<number, number>();
  for (let i = 0; i < p.count; i++) {
    const r = Math.hypot(p.getX(i), p.getZ(i));
    if (p.getY(i) < BREAK_AT && r > radius * 0.5) corners.set(Math.round(Math.atan2(p.getZ(i), p.getX(i)) * 1000), r);
  }
  // The seam at half a turn may turn up as both ends
  if (corners.has(3142)) corners.delete(-3142);
  const rim = [...corners].sort((a, b) => a[0] - b[0]);
  const n = rim.length;
  const at: number[] = [], color: number[] = [];
  const point = (i: number, share: number) => {
    const [turn, r] = rim[i % n];
    const a = turn / 1000;
    // Splinters stand up in the middle as well
    return [Math.cos(a) * r * share, BREAK_AT + (share === 1 ? jag(a) : 0.16 * Math.sin((i % n) * 2.4) + 0.05 * Math.sin((i % n) * 5.3)), Math.sin(a) * r * share];
  };
  const put = (...corner: number[][]) => { for (const c of top ? corner : corner.reverse()) { at.push(...c); const v = 0.62 + 0.5 * hash(c[0] * 90 + c[1] * 70); color.push(v, v, v); } };
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [point(i, 1), point(i + 1, 1), point(i, 0.5), point(i + 1, 0.5)];
    put(a, b, c);
    put(b, d, c);
    put(c, d, [0, BREAK_AT + 0.05, 0]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  g.computeVertexNormals();
  return g;
}

/**
 * Wooden poles and the cables between them. Poles take blows like trees: bark and wood fly, and past a point they snap.
 * The cables next to a snapped pole come to life. They hold it back until they tear off or part, and then lie where they fell.
 */
export class PowerLines {
  readonly group = still(new THREE.Group());
  readonly events: Break[] = [];
  /** A pole is on its way down */
  stirring = false;
  private readonly poles: Standing[] = [];
  private readonly spans: Span[] = [];
  private readonly byPost = new Map<Obstacle, Standing>();
  private readonly chunks: { mesh: THREE.InstancedMesh; x: number; z: number; r: number }[] = [];
  private readonly down: Standing[] = [];
  private readonly live: Span[] = [];
  private readonly cables?: THREE.LineSegments;
  private readonly hurt = new Set<Standing>();
  private readonly cost = COST[chosenQuality()];
  private readonly gashes: Marks;
  private nextGash = 0;
  private readonly topOf: THREE.BufferGeometry;
  private readonly stumpOf: THREE.BufferGeometry;
  private readonly ends: [THREE.BufferGeometry, THREE.BufferGeometry];
  private readonly raw = new THREE.MeshStandardMaterial({ color: 0xc9a878, roughness: 0.95, vertexColors: true, side: THREE.DoubleSide });
  private spare = 0;
  private readonly seen = new THREE.Vector2(Infinity, Infinity);

  private readonly m = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();
  private readonly w = new THREE.Vector3();
  private readonly n = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();

  constructor(lines: Pole[][], private readonly kind: PoleKind, private readonly obstacles: ObstacleSet, private readonly ground: (x: number, z: number) => number, add: (o: Obstacle) => void) {
    const { geometry, material, radius, height, grain = 0 } = kind;
    const squares = new Map<string, Standing[]>();
    lines.forEach((line, li) => line.forEach((p, place) => {
      const obstacle = new Obstacle({ kind: 'cylinder', radius: radius * 1.1, half: height / 2 }, this.v.set(p.x, p.y + height / 2, p.z), { breakForce: poleStrength(radius), matter: 'wood' });
      add(obstacle);
      const pole: Standing = { ...p, obstacle, chunk: undefined!, index: 0, kJ: 0, fresh: 0, quiet: 0, age: 0, slot: -1, line: li, place };
      this.poles.push(pole);
      this.byPost.set(obstacle, pole);
      if (place) this.spans.push({ a: this.poles[this.poles.length - 2], b: pole, still: 0 });
      const key = `${Math.floor(p.x / CHUNK)}/${Math.floor(p.z / CHUNK)}`;
      (squares.get(key) ?? squares.set(key, []).get(key)!).push(pole);
    }));
    for (const list of squares.values()) {
      const mesh = new THREE.InstancedMesh(geometry, material, list.length);
      list.forEach((p, i) => {
        p.chunk = mesh;
        p.index = i;
        mesh.setMatrixAt(i, this.home(p, this.m));
      });
      mesh.name = kind.names?.[0] ?? 'poles';
      mesh.castShadow = kind.casts ?? true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
      this.group.add(mesh);
      const { center, radius: r } = mesh.boundingSphere!;
      this.chunks.push({ mesh, x: center.x, z: center.z, r });
    }
    // Once snapped, a pole is drawn on its own, with raw wood at the end
    this.topOf = broken(geometry, radius, grain, true);
    this.stumpOf = broken(geometry, radius, grain, false);
    this.ends = [tornEnd(geometry, radius, true), tornEnd(geometry, radius, false)];
    for (const [g, m] of [[this.topOf, material], [this.stumpOf, material], [this.ends[0], this.raw], [this.ends[1], this.raw]] as const) {
      const mesh = new THREE.Mesh(g, m);
      mesh.castShadow = mesh.receiveShadow = true;
      lateThing(mesh);
    }
    this.gashes = new Marks(sleeve(), true, this.cost.gashes);
    this.group.add(this.gashes.mesh);

    if (this.spans.length) {
      const at = new Float32Array(this.spans.length * kind.arms.length * LINKS * 6);
      const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(at, 3));
      const { color, opacity } = kind.cable;
      this.cables = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
      this.cables.name = kind.names?.[1] ?? 'cables';
      this.cables.matrixAutoUpdate = false;
      const rope = new Float64Array(NODES * 3);
      this.spans.forEach((s, si) => kind.arms.forEach((_, arm) => { this.hang(s, arm, rope); this.write(si, arm, rope); }));
      g.computeBoundingBox();
      g.computeBoundingSphere();
      // Cables only ever come down, and never far
      g.boundingSphere!.radius += 15;
      this.group.add(this.cables);
    }
  }

  private home(p: Pole, out: THREE.Matrix4) {
    return out.makeRotationY(p.yaw).setPosition(p.x, p.y, p.z);
  }

  /** Where a cable is fastened, wherever the pole has got to */
  private insulator(p: Standing, arm: number, out: THREE.Vector3) {
    const [across, up, along] = this.kind.arms[arm];
    return out.set(across, up, along).applyMatrix4(p.down ? p.down.top.matrix : this.home(p, this.m));
  }

  /** The curve of a cable at rest */
  private hang(s: Span, arm: number, out: Float64Array) {
    const a = this.insulator(s.a, arm, this.v), b = this.insulator(s.b, arm, this.w);
    const sag = this.kind.sag(Math.hypot(b.x - a.x, b.z - a.z));
    for (let k = 0; k < NODES; k++) {
      const t = k / LINKS;
      out[k * 3] = a.x + (b.x - a.x) * t;
      out[k * 3 + 1] = a.y + (b.y - a.y) * t - sag * 4 * t * (1 - t);
      out[k * 3 + 2] = a.z + (b.z - a.z) * t;
    }
  }

  private write(span: number, arm: number, rope: Float64Array, cut = -1) {
    const at = this.cables!.geometry.attributes.position.array as Float32Array;
    let o = (span * this.kind.arms.length + arm) * LINKS * 6;
    for (let k = 0; k < LINKS; k++, o += 6) {
      const from = (cut >= 0 && k >= cut ? k + 1 : k) * 3;
      for (let c = 0; c < 6; c++) at[o + c] = rope[from + c];
    }
  }

  /** What the car has just done to something fixed. @returns whether it was a pole */
  bruise(b: Blow) {
    const p = this.byPost.get(b.on);
    if (!p) return false;
    if (p.down) return true;
    const kJ = b.work / 1000;
    if (kJ < 0.02 || b.push <= 0) {
      if (b.on.broken) this.fell(p, b.on.broken);
      return true;
    }
    p.kJ += kJ;
    p.fresh += kJ;
    p.quiet = 0;
    this.hurt.add(p);
    // Every blow leaves less wood to hold the next one
    b.on.wear = Math.min(0.5, (0.5 * p.kJ) / (b.on.breakForce * 0.0002));
    const way = this.w.copy(b.normal).setY(0).normalize();
    if (p.slot < 0) {
      p.slot = this.nextGash++ % this.cost.gashes;
      for (const o of this.poles) if (o !== p && o.slot === p.slot) { o.slot = -1; o.gash = undefined; }
    }
    const high = Math.min(1.6, Math.max(0.26, 0.24 * Math.cbrt(p.kJ)));
    const r = this.kind.radius * 1.04;
    p.gash = new THREE.Matrix4().makeBasis(new THREE.Vector3(way.z, 0, -way.x), UP, way).scale(this.n.set(r, high, r)).setPosition(p.x, Math.max(b.at.y / b.push, p.y + high * 0.46), p.z);
    this.gashes.set(p.slot, stage(p.kJ), p.gash);
    if (b.on.broken) this.fell(p, b.on.broken);
    return true;
  }

  /** Splinters fly once per blow, not once per picture */
  private splinter(p: Standing, dt: number) {
    p.quiet += dt;
    p.age += dt;
    if (p.quiet < 0.05 && p.age < 0.15) return;
    const size = Math.min(1, Math.cbrt(p.fresh) / 8);
    const { elements: e } = p.gash!;
    const way = new THREE.Vector3(e[8], 0, e[10]).normalize();
    if (p.fresh > 0.8) this.events.push({ kind: 'wood', at: new THREE.Vector3(e[12], e[13], e[14]).addScaledVector(way, 0.2), v: way.multiplyScalar(1 + 3 * size), size: size * 0.8 });
    p.fresh = p.age = 0;
    this.hurt.delete(p);
  }

  private fell(p: Standing, hit: THREE.Vector3) {
    const { radius, height, arms } = this.kind;
    if (this.down.length >= this.cost.poles) this.clear(this.down.shift()!);
    const home = this.home(p, new THREE.Matrix4());
    const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(home);
    const marks = [BREAK_AT, height * 0.35, height * 0.7, height].map((y) => at(0, y, 0));
    const wood: Wood[] = marks.slice(1).map((b, i) => ({ a: marks[i], b, r: radius * (1 - 0.1 * i), limb: null }));
    const feet = marks.map((m) => ({ at: m.clone(), r: radius * 0.9, limb: null, grip: 0.6 }));
    const weights = wood.map((s) => ({ at: s.a.clone().lerp(s.b, 0.5), mass: 620 * Math.PI * s.r * s.r * s.a.distanceTo(s.b) }));
    const wide = Math.max(...arms.map(([across]) => Math.abs(across)));
    if (wide > 0.4) {
      const y = height * 0.93;
      wood.push({ a: at(-wide, y, 0), b: at(wide, y, 0), r: 0.06, limb: null });
      for (const x of [-wide, wide]) feet.push({ at: at(x, y, 0), r: 0.06, limb: null, grip: 0.7 });
      weights.push({ at: at(-wide * 0.7, y, 0), mass: 14 }, { at: at(wide * 0.7, y, 0), mass: 14 });
    }
    const body = new Timber(wood, feet, weights, UP);
    // The bumper takes the foot of it along
    body.kick(this.w.copy(marks[0]).setY(p.y + 0.5), this.v.copy(hit).setY(0).multiplyScalar(0.4));
    const speed = Math.hypot(hit.x, hit.z) || 1;
    body.way.set(hit.z / speed, 0, -hit.x / speed);
    this.obstacles.add(body);

    const piece = (g: THREE.BufferGeometry, end: THREE.BufferGeometry) => {
      const mesh = new THREE.Mesh(g, this.kind.material);
      const torn = new THREE.Mesh(end, this.raw);
      mesh.add(torn);
      for (const m of [mesh, torn]) { m.castShadow = m.receiveShadow = true; m.matrixAutoUpdate = false; }
      mesh.matrix.copy(home);
      mesh.matrixWorldNeedsUpdate = true;
      this.group.add(mesh);
      return mesh;
    };
    p.down = {
      body, home, top: piece(this.topOf, this.ends[0]), stump: piece(this.stumpOf, this.ends[1]), quiet: 0,
      base: new THREE.Matrix4().makeTranslation(-body.origin.x, -body.origin.y, -body.origin.z).multiply(home),
    };
    this.down.push(p);
    this.show(p, false);
    for (const s of this.spans) if (s.a === p || s.b === p) this.wake(s);
    this.events.push({ kind: 'timber', at: marks[0].clone(), v: hit.clone().multiplyScalar(0.3), size: 0.8 });
    this.stirring = true;
  }

  private show(p: Standing, on: boolean) {
    p.chunk.setMatrixAt(p.index, on ? this.home(p, this.m) : GONE);
    p.chunk.instanceMatrix.needsUpdate = true;
  }

  private wake(s: Span) {
    s.still = 0;
    if (s.ropes) {
      if (!this.live.includes(s)) this.live.push(s);
      return;
    }
    const span = this.spans.indexOf(s);
    s.ropes = this.kind.arms.map((_, arm) => {
      const at = new Float64Array((NODES + 1) * 3);
      // As it hung before the pole went
      const [a, b] = [s.a.down, s.b.down];
      s.a.down = s.b.down = undefined;
      this.hang(s, arm, at);
      [s.a.down, s.b.down] = [a, b];
      let long = 0;
      for (let k = 0; k < LINKS; k++) long += Math.hypot(at[k * 3 + 3] - at[k * 3], at[k * 3 + 4] - at[k * 3 + 1], at[k * 3 + 5] - at[k * 3 + 2]);
      return { span, arm, at, was: at.slice(), nodes: NODES, cut: -1, link: long / LINKS, held: [true, true] as [boolean, boolean], tips: [], live: 0 };
    });
    this.live.push(s);
  }

  /** Cables hold a falling pole back, until the pull is too much for their fastening or for themselves */
  private pull(s: Span, end: 0 | 1, dt: number) {
    const p = end ? s.b : s.a;
    const { down } = p;
    if (!down) return;
    for (const r of s.ropes!) {
      if (r.cut >= 0 || !r.held[0] || !r.held[1]) continue;
      const at = this.insulator(p, r.arm, this.v);
      const way = this.insulator(end ? s.a : s.b, r.arm, this.w).sub(at);
      const far = way.length();
      const over = far - r.link * LINKS;
      if (over <= 0) continue;
      way.divideScalar(far);
      const apart = -down.body.velocityAt(at, this.n).dot(way);
      const force = Math.max(0, STIFF * over + DAMP * apart);
      const most = Math.max(0, apart + over / dt) / down.body.give(at, this.n.copy(way));
      const j = Math.min(force * dt, most);
      if (down.body.awake) down.body.shove(way.x * j, way.y * j, way.z * j, at.x, at.y, at.z);
      if (force > this.strength(r)) this.give(s, r, end);
    }
  }

  private strength(r: Rope) {
    return HOLDS * (0.75 + 0.5 * hash(r.span * 7 + r.arm * 3));
  }

  /** Too much: it comes off an insulator, or parts somewhere along its way */
  private give(s: Span, r: Rope, end: 0 | 1) {
    const luck = hash(r.span * 11 + r.arm * 5 + 7);
    if (luck < 0.4) this.part(s, r, end);
    // Rather near the end that is being pulled at
    else this.snap(s, r, end ? 9 - Math.floor(luck * 6) : 1 + Math.floor(luck * 6));
  }

  /** Whatever drags a cable along pulls at both of its fastenings: with the car caught in it, it parts there */
  private strain(s: Span, r: Rope, car: THREE.Vector3) {
    if (r.cut >= 0 || !r.held[0] || !r.held[1]) return;
    const { at } = r;
    let long = 0, near = 0, nearest = Infinity;
    for (let i = 0; i < NODES * 3; i += 3) {
      if (i) long += Math.hypot(at[i] - at[i - 3], at[i + 1] - at[i - 2], at[i + 2] - at[i - 1]);
      const d = (at[i] - car.x) ** 2 + (at[i + 1] - car.y) ** 2 + (at[i + 2] - car.z) ** 2;
      if (d < nearest) { nearest = d; near = i / 3; }
    }
    if (STIFF * (long - r.link * LINKS) > this.strength(r)) this.snap(s, r, Math.max(1, Math.min(LINKS - 1, near)));
  }

  /** It parts at a node: from there on two loose ends, flung apart by the pull that was in it */
  private snap(s: Span, r: Rope, node: number) {
    const { at, was } = r;
    const k = node * 3;
    at.copyWithin(k + 3, k, NODES * 3);
    was.copyWithin(k + 3, k, NODES * 3);
    r.cut = node;
    r.nodes = NODES + 1;
    s.still = 0;
    for (const [i, from] of [[k, k - 3], [k + 3, k + 6]]) {
      const [dx, dy, dz] = [at[from] - at[i], at[from + 1] - at[i + 1], at[from + 2] - at[i + 2]];
      const far = Math.hypot(dx, dy, dz) || 1;
      const kick = (7 + 5 * Math.random()) * STEP;
      was[i] = at[i] - (dx / far) * kick;
      was[i + 1] = at[i + 1] - (dy / far) * kick - 1.5 * STEP;
      was[i + 2] = at[i + 2] - (dz / far) * kick;
    }
    const [a, b] = [this.tip(r, node, 0.5), this.tip(r, node + 1, 0.8)];
    r.live = LIVE;
    this.events.push({ kind: 'wire', at: a.at.clone(), v: new THREE.Vector3(), size: 0.9 }, { kind: 'arc', at: a.at, to: b.at, v: b.at, size: 1 });
  }

  private tip(r: Rope, node: number, wait: number) {
    const t: Tip = { node, at: new THREE.Vector3().fromArray(r.at, node * 3), to: new THREE.Vector3(), wait };
    r.tips.push(t);
    return t;
  }

  /** Current jumps from a loose end to the ground, or to the car, as often as it comes near one */
  private spit(r: Rope, car: THREE.Vector3, dt: number) {
    for (const t of r.tips) {
      t.at.fromArray(r.at, t.node * 3);
      if (r.live <= 0 || (t.wait -= dt) > 0) continue;
      const floor = this.ground(t.at.x, t.at.z);
      const metal = t.at.distanceToSquared(car) < 4;
      if (!metal && t.at.y - floor > JUMPS) continue;
      if (metal) t.to.copy(car).lerp(t.at, 0.35);
      else t.to.set(t.at.x + (Math.random() - 0.5) * 0.9, floor, t.at.z + (Math.random() - 0.5) * 0.9);
      this.events.push({ kind: 'arc', at: t.at, to: t.to, v: t.to, size: 0.35 + 0.5 * Math.random() });
      t.wait = 0.12 + 0.6 * Math.random();
    }
    r.live -= dt;
  }

  private part(s: Span, r: Rope, end: 0 | 1) {
    // Mostly it tears off the falling pole; now and then it is the other end that lets go
    const far = hash(r.span * 13 + r.arm * 5 + 2) < 0.25;
    const off = far ? (end ? 0 : 1) : end;
    r.held[off] = false;
    s.still = 0;
    const t = this.tip(r, off ? LINKS : 0, 0.5);
    this.insulator(off ? s.b : s.a, r.arm, t.at);
    r.live = LIVE;
    this.events.push({ kind: 'wire', at: t.at.clone(), v: new THREE.Vector3(), size: 0.7 }, { kind: 'arc', at: t.at, to: t.at.clone(), v: t.to, size: 0.8 });
  }

  update(car: THREE.Vector3, turn: THREE.Quaternion, velocity: THREE.Vector3, dt: number) {
    if ((car.x - this.seen.x) ** 2 + (car.z - this.seen.y) ** 2 > 400) {
      this.seen.set(car.x, car.z);
      for (const c of this.chunks) c.mesh.visible = Math.hypot(c.x - car.x, c.z - car.z) - c.r < this.kind.seen;
    }
    this.stirring = false;
    if (dt <= 0) return;
    for (const p of this.hurt) if (p.gash) this.splinter(p, dt); else this.hurt.delete(p);
    if (!this.down.length) return;
    for (const p of this.down) {
      const d = p.down!;
      const { body } = d;
      if (!body.awake) continue;
      this.stirring = true;
      d.top.matrix.compose(body.position, body.rotation, this.n.set(1, 1, 1)).multiply(d.base);
      d.top.matrixWorldNeedsUpdate = true;
      if (p.gash) this.gashes.set(p.slot, this.gashes.cellOf(p.slot), this.m.copy(d.home).invert().premultiply(d.top.matrix).multiply(p.gash));
      d.quiet -= dt;
      if (body.knock > 1.6 && d.quiet <= 0) {
        this.events.push({ kind: 'thump', at: body.position, v: body.velocity, size: Math.min(1, 0.25 + body.knock * 0.07) });
        d.quiet = 0.3;
      }
      body.knock = 0;
    }
    this.near(car);
    if (!this.live.length) return;
    this.q.copy(turn).conjugate();
    this.spare = Math.min(this.spare + dt, 0.05);
    const steps = Math.floor(this.spare / STEP);
    this.spare -= steps * STEP;
    const position = this.cables!.geometry.attributes.position as THREE.BufferAttribute;
    const size = this.kind.arms.length * LINKS * 6;
    for (let i = this.live.length - 1; i >= 0; i--) {
      const s = this.live[i];
      this.pull(s, 0, dt);
      this.pull(s, 1, dt);
      let fastest = 0;
      for (let k = 0; k < steps; k++) for (const r of s.ropes!) fastest = Math.max(fastest, this.swing(s, r, car, turn, velocity));
      for (const r of s.ropes!) {
        if (steps) this.strain(s, r, car);
        if (r.tips.length) this.spit(r, car, dt);
        if (steps) this.write(r.span, r.arm, r.at, r.cut);
      }
      if (steps) {
        position.addUpdateRange(s.ropes![0].span * size, size);
        position.needsUpdate = true;
        const awake = s.a.down?.body.awake || s.b.down?.body.awake;
        s.still = awake || fastest > 0.12 ? 0 : s.still + dt;
      }
      const near = Math.hypot((s.a.x + s.b.x) / 2 - car.x, (s.a.z + s.b.z) / 2 - car.z) < Math.hypot(s.a.x - s.b.x, s.a.z - s.b.z) / 2 + 15;
      if (s.still > 1.2 && !near) this.live.splice(i, 1);
    }
  }

  /** Bring sleeping cables back once the car is among them */
  private near(car: THREE.Vector3) {
    for (const p of this.down) for (const s of this.spans) {
      if ((s.a !== p && s.b !== p) || this.live.includes(s)) continue;
      if (Math.hypot((s.a.x + s.b.x) / 2 - car.x, (s.a.z + s.b.z) / 2 - car.z) < Math.hypot(s.a.x - s.b.x, s.a.z - s.b.z) / 2 + 10) this.wake(s);
    }
  }

  /** One short step of a cable: it falls, keeps its length, and lies on the road and over the car. @returns its top speed, m/s */
  private swing(s: Span, r: Rope, car: THREE.Vector3, turn: THREE.Quaternion, velocity: THREE.Vector3) {
    const half = CAR;
    const { at, was, link } = r;
    const last = r.nodes * 3 - 3;
    const gap = r.cut * 3;
    let fastest = 0;
    for (let i = 0; i <= last; i += 3) {
      const [vx, vy, vz] = [at[i] - was[i], at[i + 1] - was[i + 1], at[i + 2] - was[i + 2]];
      fastest = Math.max(fastest, vx * vx + vy * vy + vz * vz);
      was[i] = at[i];
      was[i + 1] = at[i + 1];
      was[i + 2] = at[i + 2];
      // The wind takes the swing out of a thin cable quickly
      at[i] += vx * 0.994;
      at[i + 1] += vy * 0.994 - 9.81 * STEP * STEP;
      at[i + 2] += vz * 0.994;
    }
    const a = r.held[0] ? this.insulator(s.a, r.arm, this.v) : undefined;
    const b = r.held[1] ? this.insulator(s.b, r.arm, this.w) : undefined;
    for (let round = 0; round < ROUNDS; round++) {
      if (a) { at[0] = a.x; at[1] = a.y; at[2] = a.z; }
      if (b) { at[last] = b.x; at[last + 1] = b.y; at[last + 2] = b.z; }
      for (let i = 0; i < last; i += 3) {
        if (i === gap) continue;
        const [dx, dy, dz] = [at[i + 3] - at[i], at[i + 4] - at[i + 1], at[i + 5] - at[i + 2]];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        // It can be slack but hardly stretched
        if (d <= link) continue;
        const k = (0.5 * (d - link)) / d;
        at[i] += dx * k; at[i + 1] += dy * k; at[i + 2] += dz * k;
        at[i + 3] -= dx * k; at[i + 4] -= dy * k; at[i + 5] -= dz * k;
      }
    }
    for (let i = 0; i <= last; i += 3) {
      const floor = this.ground(at[i], at[i + 2]) + 0.02;
      if (at[i + 1] >= floor) continue;
      at[i + 1] = floor;
      was[i + 1] = floor;
      was[i] += (at[i] - was[i]) * 0.35;
      was[i + 2] += (at[i + 2] - was[i + 2]) * 0.35;
    }
    // Over the car: links are longer than a car is wide, so it is the nearest point of each that counts
    const { q, n } = this;
    for (let i = 0; i < last; i += 3) {
      if (i === gap) continue;
      const [dx, dy, dz] = [at[i + 3] - at[i], at[i + 4] - at[i + 1], at[i + 5] - at[i + 2]];
      const t = Math.max(0, Math.min(1, ((car.x - at[i]) * dx + (car.y - at[i + 1]) * dy + (car.z - at[i + 2]) * dz) / (dx * dx + dy * dy + dz * dz || 1)));
      n.set(at[i] + dx * t - car.x, at[i + 1] + dy * t - car.y, at[i + 2] + dz * t - car.z);
      if (n.lengthSq() > 9) continue;
      n.applyQuaternion(q);
      // The roof slopes away to the bonnet and the tail
      const roof = half.y * (Math.abs(n.z) < half.z * 0.35 ? 1 : 0.45);
      const [ox, oy, oz] = [half.x - Math.abs(n.x), roof - n.y, half.z - Math.abs(n.z)];
      if (ox <= 0 || oy <= 0 || oz <= 0 || n.y < -half.y * 0.5) continue;
      if (oy <= ox && oy <= oz) n.set(0, oy, 0);
      else if (ox < oz) n.set(Math.sign(n.x) * ox, 0, 0);
      else n.set(0, 0, Math.sign(n.z) * oz);
      n.applyQuaternion(turn);
      const share = 1 / ((1 - t) ** 2 + t * t);
      for (const [o, k] of [[i, (1 - t) * share], [i + 3, t * share]]) {
        at[o] += n.x * k; at[o + 1] += n.y * k; at[o + 2] += n.z * k;
        // Paint is smooth, but it drags a little
        was[o] += (at[o] - velocity.x * STEP - was[o]) * 0.25 * Math.min(1, k);
        was[o + 1] = at[o + 1] - Math.max(0, velocity.y) * STEP;
        was[o + 2] += (at[o + 2] - velocity.z * STEP - was[o + 2]) * 0.25 * Math.min(1, k);
      }
    }
    return Math.sqrt(fastest) / STEP;
  }

  private clear(p: Standing) {
    const { down } = p;
    if (!down) return;
    this.obstacles.remove(down.body);
    this.group.remove(down.top, down.stump);
    for (const s of this.spans) if (s.ropes && (s.a === p || s.b === p)) for (const r of s.ropes) r.held[s.a === p ? 0 : 1] = false;
  }

  /** Call after the obstacles themselves have been set back */
  reset() {
    for (const p of this.poles) {
      if (!p.down) continue;
      this.clear(p);
      p.down = undefined;
      this.show(p, true);
    }
    this.down.length = this.live.length = this.events.length = 0;
    this.spare = this.nextGash = 0;
    this.stirring = false;
    for (const p of this.poles) { p.kJ = p.fresh = p.age = 0; p.slot = -1; p.gash = undefined; p.obstacle.jolt = 0; }
    this.hurt.clear();
    this.gashes.clear();
    let touched = false;
    this.spans.forEach((s, si) => {
      if (!s.ropes) return;
      for (const r of s.ropes) { this.hang(s, r.arm, r.at); this.write(si, r.arm, r.at); }
      s.ropes = undefined;
      touched = true;
    });
    if (touched) {
      const position = this.cables!.geometry.attributes.position as THREE.BufferAttribute;
      position.clearUpdateRanges();
      position.needsUpdate = true;
    }
  }

  /** The poles' own geometry and material belong to whoever gave them */
  dispose() {
    this.reset();
    for (const g of [this.topOf, this.stumpOf, ...this.ends]) g.dispose();
    for (const c of this.chunks) c.mesh.dispose();
    this.raw.dispose();
    this.gashes.dispose();
    this.cables?.geometry.dispose();
    (this.cables?.material as THREE.Material | undefined)?.dispose();
  }
}
