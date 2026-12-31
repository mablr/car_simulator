import * as THREE from 'three';
import type { Bodywork } from '../physics/bodywork';
import { late } from './late';
import { Runs, whole } from './runs';

const NEIGHBOURS = 8;
/** How often the smallest parts are bent and cut out at loading: see `rehearse` */
const BENDS = 2000;
const CUTS = 1000;
/** What has happened to a vertex: it has moved, or something next to it has moved or gone */
const MOVED = 1, NEARBY = 2;
/** The deepest fold in sheet metal, m */
const FOLD = 0.04;

interface Skin {
  /** Which removable panel each triangle belongs to, and the full list of triangles */
  owners: Int8Array;
  index: ArrayLike<number>;
  material: THREE.Material;
  geometry: THREE.BufferGeometry;
  rest: Float32Array;
  normals: Float32Array;
  nodes: Uint16Array;
  weights: Float32Array;
  /** How far each vertex goes in or out where the sheet buckles, -1..1 */
  folds: Float32Array;
  /** What has happened to each since its normal was last worked out */
  marks: Uint8Array;
}

/** Something inside the shell that follows it, without folds of its own */
interface Trim {
  geometry: THREE.BufferGeometry;
  rest: Float32Array;
  /** Where in `rest` each vertex that moves begins */
  own: Uint32Array;
  slack: Float32Array;
  nodes: Uint16Array;
  weights: Float32Array;
  owners?: Int8Array;
  index: ArrayLike<number>;
}

/** The part of a skin that leaves with a panel */
interface Piece {
  mesh: THREE.Mesh;
  skin: Skin;
  /** Its triangles, by their number in the skin, and its vertices, likewise */
  tris: Uint32Array;
  verts: Uint32Array;
  /** Corners of the triangles, by their number in the piece */
  corners: Uint16Array | Uint32Array;
}

/** A panel that can come off, ready to do so: the graphics card has all of it before the first crash */
interface Panel {
  group: THREE.Group;
  pieces: Piece[];
  /** What leaves holes in the parts behind */
  holes: { index: THREE.BufferAttribute; tris: Uint32Array }[];
  back?: THREE.Mesh;
  depth: number;
  /** The piece whose back that is, as long as it is whole, and the triangles of the back then */
  sound?: { piece: Piece; seam: Seam; faces: Uint16Array | Uint32Array; corners: number };
  /** The piece whose back is still to be made, and whether the back has the triangles of `sound` */
  owed?: Piece;
  /** Whether nothing had flown off that piece when it was cut out */
  whole?: boolean;
  usual?: boolean;
}

/** Bare plastic and trim behind the paint */
const LINING = new THREE.MeshStandardMaterial({ color: 0x1c1e21, roughness: 0.75, side: THREE.DoubleSide, flatShading: true });
late(LINING, false);

/** Whatever `look`, `even` and `line` need while they work, large enough for the largest panel so far */
class Bench {
  /** Which point each vertex is, and where on the grid that one lies */
  same = new Uint32Array(0);
  grid = new Int32Array(0);
  at = new Float64Array(0);
  /** Which way each point faces, and the sum of its neighbours along the rim */
  out = new Float64Array(0);
  sum = new Float64Array(0);
  beside = new Uint16Array(0);
  first = new Int32Array(0);
  rim = new Uint32Array(0);
  /** Edges that belong to one triangle only: from, to, and whether that is still so; and where to find them */
  a = new Uint32Array(0);
  b = new Uint32Array(0);
  open = new Uint8Array(0);
  slots = new Int32Array(0);

  room(points: number, edges: number) {
    if (this.first.length < points) {
      this.same = new Uint32Array(points);
      this.grid = new Int32Array(points * 3);
      this.at = new Float64Array(points * 3);
      this.out = new Float64Array(points * 3);
      this.sum = new Float64Array(points * 3);
      this.beside = new Uint16Array(points);
      this.first = new Int32Array(points);
      this.rim = new Uint32Array(points);
    }
    if (this.a.length < edges) {
      this.a = new Uint32Array(edges);
      this.b = new Uint32Array(edges);
      this.open = new Uint8Array(edges);
    }
    const slots = 2 ** Math.ceil(Math.log2(Math.max(points, edges) * 2));
    if (this.slots.length < slots) this.slots = new Int32Array(slots);
  }

  /** Vertices that lie on each other, to a fifth of a millimetre, count as one. @returns how many are left then */
  join(from: ArrayLike<number>, vertices: number) {
    const { same, grid, slots } = this, mask = slots.length - 1;
    slots.fill(0);
    let points = 0;
    for (let i = 0; i < vertices; i++) {
      const x = Math.round(from[i * 3] * 5000), y = Math.round(from[i * 3 + 1] * 5000), z = Math.round(from[i * 3 + 2] * 5000);
      let slot = scatter(Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca6b) ^ Math.imul(z, 0xc2b2ae35)) & mask, p = 0;
      while ((p = slots[slot]) && (grid[p * 3 - 3] !== x || grid[p * 3 - 2] !== y || grid[p * 3 - 1] !== z)) slot = (slot + 1) & mask;
      if (!p) {
        slots[slot] = p = ++points;
        grid[p * 3 - 3] = x; grid[p * 3 - 2] = y; grid[p * 3 - 1] = z;
      }
      same[i] = p - 1;
    }
    return points;
  }
}
/** The upper bits of a product are the better mixed ones */
const scatter = (h: number) => h ^ (h >>> 15);
const bench = new Bench();

/** What stays the same about a sheet however it is bent: which of its vertices are one point, where it ends, and the triangles of its back */
interface Seam {
  points: number;
  /** Which point each vertex is, and one vertex that lies there for each point */
  same: Uint32Array;
  first: Int32Array;
  /** Points at the rim, how many edges of the rim meet there, and those edges, from and to */
  rim: Uint32Array;
  beside: Uint16Array;
  ends: Uint32Array;
  /** The point at the rim nearest to each; -1 where the back is as thick as it gets anyhow */
  near: Int32Array;
}

/**
 * Look a sheet over for what `even` and `line` have to know. This takes longer than both, so it is done while the map loads.
 * It is also the only time to do it: once bent, seams within a sheet may gape by a centimetre, and would pass for its rim.
 * @param index three times the same number: no triangle. @param faces takes the triangles of the back: room for 21 numbers per triangle
 * @returns that, and how much of the room is taken
 */
function look(at: ArrayLike<number>, index: ArrayLike<number>, vertices: number, depth: number, faces: Uint16Array | Uint32Array): [Seam, corners: number] {
  bench.room(vertices, index.length);
  const count = bench.join(at, vertices);
  const { beside, first, rim, a, b, open, slots } = bench, same = bench.same.slice(0, vertices);
  first.fill(-1, 0, count);
  for (let i = 0; i < vertices; i++) if (first[same[i]] < 0) first[same[i]] = i;
  slots.fill(0);
  const mask = slots.length - 1;
  let edges = 0, corners = 0;
  for (let t = 0; t < index.length; t += 3) {
    const x = same[index[t]], y = same[index[t + 1]], z = same[index[t + 2]];
    if (x === y || y === z || z === x) continue;
    faces[corners++] = x; faces[corners++] = z; faces[corners++] = y;
    for (let k = 0; k < 3; k++) {
      const from = k === 0 ? x : k === 1 ? y : z, to = k === 0 ? y : k === 1 ? z : x;
      const lo = from < to ? from : to, hi = from < to ? to : from;
      let slot = scatter(Math.imul(lo, 0x9e3779b1) ^ Math.imul(hi, 0x85ebca6b)) & mask, e = 0;
      while ((e = slots[slot]) && !((a[e - 1] === lo && b[e - 1] === hi) || (a[e - 1] === hi && b[e - 1] === lo))) slot = (slot + 1) & mask;
      if (!e) slots[slot] = e = ++edges;
      else if (open[e - 1]) { open[e - 1] = 0; continue; } // An edge used twice is inside
      a[e - 1] = from; b[e - 1] = to; open[e - 1] = 1;
    }
  }
  beside.fill(0, 0, count);
  let round = 0, left = 0;
  for (let e = 0; e < edges; e++) if (open[e]) {
    if (!beside[a[e]]++) rim[round++] = a[e];
    if (!beside[b[e]]++) rim[round++] = b[e];
    left++;
  }
  const ends = new Uint32Array(left * 2), place = bench.slots;
  for (let e = 0, k = 0; e < edges; e++) if (open[e]) { ends[k++] = a[e]; ends[k++] = b[e]; }
  // The rim itself again, to close the gap between the two layers
  for (let k = 0; k < round; k++) place[rim[k]] = count + k;
  for (let e = 0; e < ends.length; e += 2) {
    const u = ends[e], v = ends[e + 1];
    faces[corners++] = u; faces[corners++] = v; faces[corners++] = place[v];
    faces[corners++] = u; faces[corners++] = place[v]; faces[corners++] = place[u];
  }
  const seam: Seam = { points: count, same, first: first.slice(0, count), rim: rim.slice(0, round), beside: beside.slice(0, count), ends, near: new Int32Array(count).fill(-1) };
  // Evened out as it will be, but on a copy
  const p = bench.at;
  for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) p[i * 3 + c] = at[first[i] * 3 + c];
  ease(seam);
  // Bent, two points may come a little nearer to each other
  const far = (Math.max(0.05, depth) * 1.3) ** 2;
  for (let i = 0; i < count; i++) {
    let best = far;
    if (beside[i]) seam.near[i] = i;
    else for (let k = 0; k < round; k++) {
      const o = i * 3, r = rim[k] * 3, dx = p[o] - p[r], dy = p[o + 1] - p[r + 1], dz = p[o + 2] - p[r + 2], d = dx * dx + dy * dy + dz * dz;
      if (d < best) { best = d; seam.near[i] = rim[k]; }
    }
  }
  return [seam, corners];
}

/** Even out the rim of the points on the bench */
function ease({ rim, beside, ends }: Seam) {
  const { at: p, sum } = bench;
  for (let pass = 0; pass < 4; pass++) {
    for (let k = 0; k < rim.length; k++) sum.fill(0, rim[k] * 3, rim[k] * 3 + 3);
    for (let e = 0; e < ends.length; e += 2) {
      const u = ends[e] * 3, v = ends[e + 1] * 3;
      for (let c = 0; c < 3; c++) { sum[u + c] += p[v + c]; sum[v + c] += p[u + c]; }
    }
    for (let k = 0; k < rim.length; k++) {
      const o = rim[k] * 3, share = 0.6 / beside[rim[k]];
      for (let c = 0; c < 3; c++) p[o + c] = sum[o + c] * share + p[o + c] * 0.4;
    }
  }
}

/** The cut follows whole triangles: even out the edge of a sheet */
function even(at: Float32Array, seam: Seam) {
  const { same, first, rim, beside } = seam;
  bench.room(same.length, 0);
  const p = bench.at;
  for (let k = 0; k < rim.length; k++) for (let c = 0; c < 3; c++) p[rim[k] * 3 + c] = at[first[rim[k]] * 3 + c];
  ease(seam);
  for (let i = 0; i < same.length; i++) if (beside[same[i]]) for (let c = 0; c < 3; c++) at[i * 3 + c] = p[same[i] * 3 + c];
}

/**
 * The bodywork is a skin without thickness. Once a panel is off its back shows, so give it one: a second
 * layer `depth` behind the skin, ribbed, coming together at the edges and closed all round.
 * @param at the skin, its edge evened out. @param points room for twice as many as it has vertices. @returns how many are taken
 */
function line(at: Float32Array, normal: ArrayLike<number>, { points: count, same, first, rim, near }: Seam, depth: number, points: Float32Array) {
  bench.room(same.length, 0);
  const { out } = bench, deep = Math.max(0.05, depth);
  out.fill(0, 0, count * 3);
  for (let i = 0; i < same.length; i++) {
    const o = same[i] * 3, k = i * 3;
    out[o] += normal[k]; out[o + 1] += normal[k + 1]; out[o + 2] += normal[k + 2];
  }
  for (let i = 0; i < count; i++) {
    const o = i * 3, v = first[i] * 3, x = at[v], y = at[v + 1], z = at[v + 2];
    // Further in than this it is as thick as it gets
    let far = deep * deep;
    if (near[i] >= 0) {
      const r = first[near[i]] * 3, dx = x - at[r], dy = y - at[r + 1], dz = z - at[r + 2];
      far = Math.min(far, dx * dx + dy * dy + dz * dz);
    }
    const rib = 0.75 + 0.25 * Math.sign(Math.sin(x * 42) + Math.sin(z * 42) * 0.8);
    const by = -(0.012 + (depth - 0.012) * (Math.sqrt(far) / deep) * rib) / (Math.sqrt(out[o] ** 2 + out[o + 1] ** 2 + out[o + 2] ** 2) || 1);
    points[o] = x + out[o] * by; points[o + 1] = y + out[o + 1] * by; points[o + 2] = z + out[o + 2] * by;
  }
  for (let k = 0; k < rim.length; k++) {
    const o = (count + k) * 3, r = first[rim[k]] * 3;
    points[o] = at[r]; points[o + 1] = at[r + 1]; points[o + 2] = at[r + 2];
  }
  return count + rim.length;
}

/** The back of a sheet by itself */
export function lining(skin: THREE.BufferGeometry, depth: number) {
  const { position, normal } = skin.attributes, index = skin.index!.array;
  const points = new Float32Array(position.count * 6), faces = new Uint32Array(index.length * 7);
  const [seam, corners] = look(position.array, index, position.count, depth, faces);
  even(position.array as Float32Array, seam);
  const n = line(position.array as Float32Array, normal.array, seam, depth, points);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(points.slice(0, n * 3), 3));
  g.setIndex(new THREE.BufferAttribute(faces.slice(0, corners), 1));
  g.computeVertexNormals();
  return g;
}

/** Add up which way the triangles at each vertex face, weighed by their size. @param marks if given, only where there is one */
function gather(at: Float32Array, normal: Float32Array, index: ArrayLike<number>, corners: number, marks?: Uint8Array) {
  for (let t = 0; t < corners; t += 3) {
    const i = index[t], j = index[t + 1], k = index[t + 2];
    if (i === j) continue; // cut out
    const p = marks ? marks[i] : 1, q = marks ? marks[j] : 1, r = marks ? marks[k] : 1;
    if (!(p | q | r)) continue;
    const a = i * 3, b = j * 3, c = k * 3;
    const bx = at[b], by = at[b + 1], bz = at[b + 2];
    const ux = at[c] - bx, uy = at[c + 1] - by, uz = at[c + 2] - bz;
    const vx = at[a] - bx, vy = at[a + 1] - by, vz = at[a + 2] - bz;
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    if (p) { normal[a] += x; normal[a + 1] += y; normal[a + 2] += z; }
    if (q) { normal[b] += x; normal[b + 1] += y; normal[b + 2] += z; }
    if (r) { normal[c] += x; normal[c + 1] += y; normal[c + 2] += z; }
  }
}

/** Normals of a piece on its own */
function outward(at: Float32Array, normal: Float32Array, index: ArrayLike<number>, vertices: number, corners: number) {
  normal.fill(0, 0, vertices * 3);
  gather(at, normal, index, corners);
  for (let i = 0; i < vertices * 3; i += 3) {
    const l = 1 / (Math.sqrt(normal[i] ** 2 + normal[i + 1] ** 2 + normal[i + 2] ** 2) || 1);
    normal[i] *= l; normal[i + 1] *= l; normal[i + 2] *= l;
  }
}

/**
 * `computeVertexNormals` of three.js, without its detour through objects, and only around what has moved: this runs in every
 * picture of a crash. Whatever has not moved keeps the normals it was made with, and nothing is turned inside out.
 */
function smooth(at: Float32Array, normal: Float32Array, index: ArrayLike<number>, skin: Skin) {
  spread(index, skin.marks);
  blank(normal, skin.marks);
  gather(at, normal, index, index.length, skin.marks);
  settle(at, normal, skin);
}

/** What moves turns the triangles it is part of, and those count for their other corners as well */
function spread(index: ArrayLike<number>, marks: Uint8Array) {
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2];
    if (a === b || !((marks[a] | marks[b] | marks[c]) & MOVED)) continue;
    marks[a] |= NEARBY; marks[b] |= NEARBY; marks[c] |= NEARBY;
  }
}

function blank(normal: Float32Array, marks: Uint8Array) {
  for (let v = 0; v < marks.length; v++) if (marks[v]) normal[v * 3] = normal[v * 3 + 1] = normal[v * 3 + 2] = 0;
}

function settle(at: Float32Array, normal: Float32Array, { rest, normals, marks }: Skin) {
  for (let v = 0; v < marks.length; v++) {
    if (!marks[v]) continue;
    const i = v * 3, x = normals[i], y = normals[i + 1], z = normals[i + 2];
    let l = Math.sqrt(normal[i] ** 2 + normal[i + 1] ** 2 + normal[i + 2] ** 2);
    if (l < 1e-10 || (at[i] === rest[i] && at[i + 1] === rest[i + 1] && at[i + 2] === rest[i + 2])) {
      normal[i] = x;
      normal[i + 1] = y;
      normal[i + 2] = z;
      continue;
    }
    if (normal[i] * x + normal[i + 1] * y + normal[i + 2] * z < 0) l = -l;
    normal[i] /= l;
    normal[i + 1] /= l;
    normal[i + 2] /= l;
  }
}

/**
 * How far each vertex may be folded out, 1 as sheet metal is. The two sides of a rod lean opposite ways, and folded like sheet
 * metal a wiper as thick as a pencil would swell to the size of a fist: it gets no thicker than about twice what it is.
 */
export function limpness(at: ArrayLike<number>, index: ArrayLike<number>) {
  const count = at.length / 3, piece = Uint32Array.from({ length: count }, (_, i) => i);
  const top = (v: number) => { while (piece[v] !== v) v = piece[v] = piece[piece[v]]; return v; };
  for (let k = 0; k < index.length; k += 3) for (let n = 1; n < 3; n++) piece[top(index[k + n])] = top(index[k]);
  // Of each piece: its area, that area with its direction, and what it encloses
  const sums = new Map<number, number[]>();
  for (let k = 0; k < index.length; k += 3) {
    const own = top(index[k]), a = index[k] * 3, b = index[k + 1] * 3, c = index[k + 2] * 3, o = own * 3;
    const ux = at[b] - at[a], uy = at[b + 1] - at[a + 1], uz = at[b + 2] - at[a + 2];
    const vx = at[c] - at[a], vy = at[c + 1] - at[a + 1], vz = at[c + 2] - at[a + 2];
    const x = (uy * vz - uz * vy) / 2, y = (uz * vx - ux * vz) / 2, z = (ux * vy - uy * vx) / 2;
    let s = sums.get(own);
    if (!s) sums.set(own, (s = [0, 0, 0, 0, 0]));
    s[0] += Math.sqrt(x * x + y * y + z * z);
    s[1] += x; s[2] += y; s[3] += z;
    s[4] += ((at[a] - at[o]) * x + (at[a + 1] - at[o + 1]) * y + (at[a + 2] - at[o + 2]) * z) / 3;
  }
  return Float32Array.from({ length: count }, (_, v) => {
    const s = sums.get(top(v));
    // A sheet faces one way, and has no two sides that could part
    if (!s || Math.hypot(s[1], s[2], s[3]) > 0.2 * s[0]) return 1;
    return Math.min(1, (2 * Math.abs(s[4])) / s[0] / FOLD);
  });
}

/** Makes visible meshes follow the crush nodes of the physics model. */
export class Deformer {
  private readonly skins: Skin[] = [];
  private readonly trims: Trim[] = [];
  /** The nearest nodes of the place at hand, closest first, and one more */
  private readonly near = new Uint16Array(NEIGHBOURS + 1);
  private readonly far = new Float64Array(NEIGHBOURS + 1);
  private readonly nodeOffsets: Float32Array;
  /** Which nodes have moved since the last update */
  private readonly stirred: Uint8Array;
  private readonly shellX: Float32Array;
  private readonly shellY: Float32Array;
  private readonly shellZ: Float32Array;
  private readonly shellK: Uint16Array;
  private seen = 0;
  private wasIntact = true;
  private readonly panels = new Map<number, Panel>();
  /** Those that have come off without a back so far */
  private readonly owing: Panel[] = [];
  private readonly runs = new Runs();

  /** @param brittle carbon: it does not fold, and flies to pieces where it is pushed in too far */
  constructor(private body: Bodywork, cgHeight: number, private readonly brittle = false) {
    const all = body.nodes;
    this.nodeOffsets = new Float32Array(all.length * 3);
    this.stirred = new Uint8Array(all.length);
    let shellCount = 0;
    for (let i = 0; i < all.length; i++) if (!all[i].core) shellCount++;
    this.shellX = new Float32Array(shellCount);
    this.shellY = new Float32Array(shellCount);
    this.shellZ = new Float32Array(shellCount);
    this.shellK = new Uint16Array(shellCount);
    for (let i = 0, j = 0; i < all.length; i++) {
      const n = all[i];
      if (n.core) continue;
      this.shellX[j] = n.rest.x;
      this.shellY[j] = n.rest.y + cgHeight;
      this.shellZ[j] = n.rest.z;
      this.shellK[j] = i;
      j++;
    }
  }

  /** Tie each vertex of a mesh, which must sit untransformed in the shell, to its nearest nodes. */
  bind(mesh: THREE.Mesh, owners: Int8Array) {
    const { geometry } = mesh;
    mesh.frustumCulled = false;

    const rest = (geometry.attributes.position.array as Float32Array).slice();
    const count = rest.length / 3;
    const nodes = new Uint16Array(count * NEIGHBOURS);
    const weights = new Float32Array(count * NEIGHBOURS);
    for (let i = 0; i < count; i++) this.tie(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2], nodes, weights, i * NEIGHBOURS);
    const folds = new Float32Array(count), limp = this.brittle ? undefined : limpness(rest, geometry.index!.array);
    for (let i = 0; i < count; i++) {
      const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2];
      folds[i] = Math.sin(z * 31 + x * 9 + 2 * Math.sin(x * 13 + y * 7)) * 0.65 + Math.sin(x * 37 - y * 29 + z * 17) * 0.35;
      if (limp) folds[i] *= limp[i];
    }
    this.skins.push({ folds, marks: new Uint8Array(count), geometry, rest, normals: (geometry.attributes.normal.array as Float32Array).slice(), nodes, weights, owners, index: geometry.index!.array.slice(), material: mesh.material as THREE.Material });
  }

  /**
   * Have a part inside the shell pushed along by it.
   * @param room how much air there is between a place and the shell, m. `userData.owners`: the panel each triangle leaves with
   */
  follow({ geometry, userData }: THREE.Mesh, room: (x: number, y: number, z: number) => number) {
    const rest = (geometry.attributes.position.array as Float32Array).slice();
    const own: number[] = [];
    const slack: number[] = [];
    for (let i = 0; i < rest.length; i += 3) {
      const gap = room(rest[i], rest[i + 1], rest[i + 2]);
      if (gap > 0.4) continue;
      own.push(i);
      // Never quite flat, so that what lies in front of something stays there
      slack.push(gap * 0.85);
    }
    const nodes = new Uint16Array(own.length * NEIGHBOURS);
    const weights = new Float32Array(own.length * NEIGHBOURS);
    own.forEach((i, n) => {
      this.tie(rest[i], rest[i + 1], rest[i + 2], nodes, weights, n * NEIGHBOURS);
    });
    this.trims.push({ geometry, rest, own: Uint32Array.from(own), slack: Float32Array.from(slack), nodes, weights, owners: userData.owners, index: geometry.index!.array.slice() });
  }

  /** The nodes nearest to a place, and how much each of them has to say there */
  private tie(x: number, y: number, z: number, nodes: Uint16Array, weights: Float32Array, base: number) {
    const { shellX, shellY, shellZ, shellK, near, far } = this;
    far.fill(Infinity);
    for (let s = 0; s < shellK.length; s++) {
      const dx = shellX[s] - x;
      const dy = shellY[s] - y;
      const dz = shellZ[s] - z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d >= far[NEIGHBOURS]) continue;
      let k = NEIGHBOURS;
      for (; k > 0 && far[k - 1] > d; k--) {
        far[k] = far[k - 1];
        near[k] = near[k - 1];
      }
      far[k] = d;
      near[k] = shellK[s];
    }
    // Weights reach zero at the first node left out, so the surface stays continuous.
    const edge = Math.sqrt(far[NEIGHBOURS]);
    let sum = 0;
    for (let k = 0; k < NEIGHBOURS; k++) sum += weights[base + k] = (1 - Math.sqrt(far[k]) / edge) ** 2 + 1e-6;
    for (let k = 0; k < NEIGHBOURS; k++) {
      weights[base + k] /= sum;
      nodes[base + k] = near[k];
    }
  }

  /** Returns true when the shape changed. */
  update() {
    if (this.seen === this.body.version) return false;
    this.seen = this.body.version;
    const bodyNodes = this.body.nodes;
    const { nodeOffsets: offsets, stirred } = this;
    let intact = true;
    for (let i = 0; i < bodyNodes.length; i++) {
      const { x, y, z } = bodyNodes[i].offset;
      const at = i * 3;
      stirred[i] = +(Math.fround(x) !== offsets[at] || Math.fround(y) !== offsets[at + 1] || Math.fround(z) !== offsets[at + 2]);
      offsets[at] = x;
      offsets[at + 1] = y;
      offsets[at + 2] = z;
      if (x !== 0 || y !== 0 || z !== 0) intact = false;
    }
    if (intact && this.wasIntact) return true;
    this.wasIntact = intact;
    // Carbon may have splintered without a panel coming off
    if (intact) this.mend();
    const { runs } = this;
    for (const s of this.skins) {
      const { position, normal } = s.geometry.attributes as Record<string, THREE.BufferAttribute>, { marks } = s;
      if (intact) {
        position.array.set(s.rest);
        normal.array.set(s.normals);
        marks.fill(0);
        whole(position);
        whole(normal);
        continue;
      }
      if (!this.fold(s)) continue;
      runs.begin();
      for (let i = 0; i < marks.length; i++) if (marks[i]) runs.add(i);
      runs.send(position);
      runs.send(normal);
      marks.fill(0);
    }
    for (const t of this.trims) {
      const { position } = t.geometry.attributes as Record<string, THREE.BufferAttribute>;
      if (intact) {
        position.array.set(t.rest);
        whole(position);
        continue;
      }
      runs.begin();
      this.shove(t, position.array as Float32Array);
      runs.send(position);
    }
    return true;
  }

  /** Bend one skin as its nodes have moved. Returns whether any of it was touched. */
  private fold(skin: Skin) {
    const { position, normal } = skin.geometry.attributes, at = position.array as Float32Array;
    if (!this.press(skin, at)) return false;
    if (this.brittle) this.shatter(skin, at);
    smooth(at, normal.array as Float32Array, skin.geometry.index!.array, skin);
    return true;
  }

  /** Move what follows the shell, and note which that was */
  private shove({ rest, own, slack, nodes, weights }: Trim, out: Float32Array) {
    const { nodeOffsets: offsets, stirred, runs } = this;
    for (let i = 0, k = 0; i < own.length; i++, k += NEIGHBOURS) {
      let moved = 0;
      for (let j = k; j < k + NEIGHBOURS; j++) moved |= stirred[nodes[j]];
      if (!moved) continue;
      const at = own[i];
      runs.add(at / 3);
      let x = 0, y = 0, z = 0;
      for (let j = k; j < k + NEIGHBOURS; j++) {
        const n = nodes[j] * 3, w = weights[j];
        x += offsets[n] * w;
        y += offsets[n + 1] * w;
        z += offsets[n + 2] * w;
      }
      const pushed = Math.sqrt(x * x + y * y + z * z);
      const share = pushed > slack[i] ? 1 - slack[i] / pushed : 0;
      out[at] = rest[at] + x * share;
      out[at + 1] = rest[at + 1] + y * share;
      out[at + 2] = rest[at + 2] + z * share;
    }
  }

  /** Move the vertices whose nodes have moved. Returns whether there were any. */
  private press({ rest, normals, nodes, weights, folds, marks }: Skin, out: Float32Array) {
    const { nodeOffsets: offsets, stirred } = this;
    let any = false;
    for (let i = 0, k = 0; i < folds.length; i++, k += NEIGHBOURS) {
      let moved = 0;
      for (let j = k; j < k + NEIGHBOURS; j++) moved |= stirred[nodes[j]];
      if (!moved) continue;
      any = true;
      marks[i] |= MOVED;
      let dx = 0, dy = 0, dz = 0;
      for (let j = k; j < k + NEIGHBOURS; j++) {
        const n = nodes[j] * 3, w = weights[j];
        dx += offsets[n] * w;
        dy += offsets[n + 1] * w;
        dz += offsets[n + 2] * w;
      }
      // Buckling: folds across the panel, growing with the crush
      const wave = this.brittle ? 0 : Math.min(Math.sqrt(dx * dx + dy * dy + dz * dz) * 0.13, FOLD) * folds[i];
      const at = i * 3;
      out[at] = rest[at] + dx + normals[at] * wave;
      out[at + 1] = rest[at + 1] + dy + normals[at + 1] * wave;
      out[at + 2] = rest[at + 2] + dz + normals[at + 2] * wave;
    }
    return any;
  }

  /** Leave out the triangles that have been pushed further than they can stand, each a little more or less than the next */
  private shatter({ geometry, rest, folds, marks }: Skin, at: Float32Array) {
    const index = geometry.index!, list = index.array, { runs } = this;
    runs.begin();
    for (let t = 0; t < list.length; t += 3) {
      const v = list[t];
      // One that has not moved now has stood it before
      if (v === list[t + 1] || !(marks[v] & MOVED)) continue;
      const i = v * 3;
      const far = (at[i] - rest[i]) ** 2 + (at[i + 1] - rest[i + 1]) ** 2 + (at[i + 2] - rest[i + 2]) ** 2;
      if (far < 0.0081 || far < (0.15 + 0.06 * folds[v] + 0.02 * ((t / 3) % 3)) ** 2) continue;
      marks[v] |= NEARBY; marks[list[t + 1]] |= NEARBY; marks[list[t + 2]] |= NEARBY;
      list[t] = list[t + 1] = list[t + 2] = 0;
      runs.add(t / 3);
    }
    runs.send(index, 3);
  }

  /** What leaves with a panel, made long before it does. @param depth how thick it is behind the paint */
  ready(panel: number, depth: number): Panel {
    let made = this.panels.get(panel);
    if (made) return made;
    const mine = (owners: Int8Array) => {
      const list: number[] = [];
      owners.forEach((owner, t) => { if (owner === panel) list.push(t); });
      return Uint32Array.from(list);
    };
    const pieces = this.skins.flatMap((skin): Piece[] => {
      const tris = mine(skin.owners);
      if (!tris.length) return [];
      const { geometry, index, material } = skin;
      const moved = new Map<number, number>(), faces: number[] = [];
      for (const t of tris) for (let k = t * 3; k < t * 3 + 3; k++) {
        if (!moved.has(index[k])) moved.set(index[k], moved.size);
        faces.push(moved.get(index[k])!);
      }
      const verts = Uint32Array.from(moved.keys()), corners = moved.size < 65536 ? Uint16Array.from(faces) : Uint32Array.from(faces);
      const g = new THREE.BufferGeometry();
      for (const [name, from] of Object.entries(geometry.attributes) as [string, THREE.BufferAttribute][]) {
        const to = new Float32Array(verts.length * from.itemSize);
        verts.forEach((v, i) => { for (let c = 0; c < from.itemSize; c++) to[i * from.itemSize + c] = from.getComponent(v, c); });
        g.setAttribute(name, new THREE.BufferAttribute(to, from.itemSize));
      }
      g.setIndex(new THREE.BufferAttribute(corners.slice(), 1));
      const mesh = new THREE.Mesh(g, material);
      mesh.castShadow = true;
      return [{ mesh, skin, tris, verts, corners }];
    });
    const holes = this.trims.flatMap(({ geometry, owners }) => (owners?.includes(panel) ? [{ index: geometry.index!, tris: mine(owners) }] : []));
    const group = new THREE.Group().add(...pieces.map((p) => p.mesh));
    made = { group, pieces, holes, depth };
    if (depth && pieces.length) {
      const most = Math.max(...pieces.map((p) => p.verts.length)) * 2, corners = Math.max(...pieces.map((p) => p.tris.length)) * 21;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(most * 3), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(most * 3), 3));
      g.setIndex(new THREE.BufferAttribute(most < 65536 ? new Uint16Array(corners) : new Uint32Array(corners), 1));
      made.back = new THREE.Mesh(g, LINING);
      made.back.castShadow = true;
      group.add(made.back);
      const piece = pieces.reduce((a, b) => (b.tris.length > a.tris.length ? b : a)), { array } = g.index!;
      const [seam, used] = look(piece.mesh.geometry.attributes.position.array, piece.corners, piece.verts.length, depth, array as Uint16Array);
      made.sound = { piece, seam, faces: (array as Uint16Array).slice(0, used), corners: used };
    }
    this.panels.set(panel, made);
    return made;
  }

  /**
   * Cut a panel out of the bodywork as it is now. The pieces are placed relative to `centre` (shell axes).
   * @param shift how far its middle has been pushed
   * @param spring how much of its shape it takes back once free, 0..1: plastic a lot, metal little
   */
  cut(panel: number, centre: THREE.Vector3, shift: THREE.Vector3, depth: number, spring: number) {
    const made = this.ready(panel, depth), { runs } = this;
    this.shape(made, centre, shift, spring);
    if (made.owed) this.owing.push(made);
    // A triangle without area is not drawn
    for (const { index, tris } of made.holes) {
      runs.begin();
      for (const t of tris) { index.array[t * 3] = index.array[t * 3 + 1] = index.array[t * 3 + 2] = 0; runs.add(t); }
      runs.send(index, 3);
    }
    for (const { skin: { geometry, marks }, tris } of made.pieces) {
      const index = geometry.index!, list = index.array;
      runs.begin();
      for (const t of tris) {
        if (list[t * 3] === list[t * 3 + 1]) continue;
        for (let k = t * 3; k < t * 3 + 3; k++) { marks[list[k]] |= NEARBY; list[k] = 0; }
        runs.add(t);
      }
      runs.send(index, 3);
    }
    return made.group;
  }

  /** Give a panel the shape that its place in the bodywork has now. Its back is left for `finish`. */
  private shape(made: Panel, centre: THREE.Vector3, shift: THREE.Vector3, spring: number) {
    const { pieces, back: behind, sound } = made;
    let largest: Piece | undefined, most = 0;
    for (const piece of pieces) {
      const { mesh: { geometry }, skin, tris, verts, corners } = piece;
      const from = skin.geometry.attributes.position.array, list = skin.geometry.index!.array, { rest } = skin;
      const { position, normal } = geometry.attributes as Record<string, THREE.BufferAttribute>;
      const at = position.array as Float32Array, index = geometry.index!.array;
      let left = 0;
      for (let t = 0; t < tris.length; t++) {
        const there = list[tris[t] * 3] !== list[tris[t] * 3 + 1];
        for (let k = t * 3; k < t * 3 + 3; k++) index[k] = there ? corners[k] : 0;
        left += +there;
      }
      piece.mesh.visible = left > 0;
      for (let i = 0; i < verts.length; i++) {
        const v = verts[i] * 3, o = i * 3, x = from[v], y = from[v + 1], z = from[v + 2];
        at[o] = x + (rest[v] + shift.x - x) * spring - centre.x;
        at[o + 1] = y + (rest[v + 1] + shift.y - y) * spring - centre.y;
        at[o + 2] = z + (rest[v + 2] + shift.z - z) * spring - centre.z;
      }
      outward(at, normal.array as Float32Array, index, verts.length, index.length);
      if (piece === sound?.piece && left === tris.length) even(at, sound.seam);
      if (left > most) { most = left; largest = piece; }
      position.needsUpdate = normal.needsUpdate = geometry.index!.needsUpdate = true;
    }
    if (behind) {
      behind.visible = false;
      made.owed = largest;
      made.whole = most === largest?.tris.length;
    }
    for (const { mesh: { geometry }, verts } of pieces) {
      geometry.boundingSphere ??= new THREE.Sphere();
      geometry.boundingSphere.center.set(0, 0, 0);
      geometry.boundingSphere.radius = reach(geometry.attributes.position.array, verts.length);
    }
  }

  /**
   * Make the back of one panel that has come off. That is for the picture after: cutting it out is work enough for one,
   * and nobody has seen behind it yet. @returns whether there was one
   */
  finish() {
    const made = this.owing.shift();
    if (made) this.line(made);
    return !!made;
  }

  private line(made: Panel) {
    const { back: behind, owed: piece, sound, depth } = made;
    made.owed = undefined;
    if (!behind || !piece) return;
    const { geometry } = behind, own = piece.mesh.geometry, { length } = piece.verts;
    const { position, normal } = geometry.attributes as Record<string, THREE.BufferAttribute>, index = geometry.index!;
    const at = own.attributes.position.array as Float32Array;
    let seam: Seam, corners: number;
    if (made.whole && sound?.piece === piece) {
      ({ seam, corners } = sound);
      if (!made.usual) (index.array as Uint16Array).set(sound.faces);
    } else {
      // Parts of it have flown off before: all has to be looked over again
      [seam, corners] = look(at, own.index!.array, length, depth, index.array as Uint16Array);
      even(at, seam);
      own.attributes.position.needsUpdate = true;
    }
    const sent = made.usual && seam === sound?.seam;
    made.usual = seam === sound?.seam;
    const n = line(at, own.attributes.normal.array, seam, depth, position.array as Float32Array);
    outward(position.array as Float32Array, normal.array as Float32Array, index.array, n, corners);
    geometry.setDrawRange(0, corners);
    for (const [buffer, used] of [[position, n * 3], [normal, n * 3], [index, sent ? 0 : corners]] as const) {
      if (!used) continue;
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, used);
      buffer.needsUpdate = true;
    }
    // What is behind that is left from another time
    geometry.boundingSphere ??= new THREE.Sphere();
    geometry.boundingSphere.center.set(0, 0, 0);
    geometry.boundingSphere.radius = reach(position.array, n);
    behind.visible = true;
  }

  /** Get every panel ready to come off, shaped as it is. @returns all of them, to be drawn once out of sight */
  prepare(panels: readonly { at: THREE.Vector3; thick: number; spring: number }[]) {
    const none = new THREE.Vector3();
    // Each once off and on again, or the first real crash would be the one that teaches the browser how
    panels.forEach(({ at, thick, spring }, i) => {
      this.cut(i, at, none, thick, spring);
      this.finish();
      this.mend();
    });
    this.update();
    return panels.map(({ at, thick, spring }, i) => {
      const made = this.ready(i, thick);
      this.shape(made, at, none, spring);
      this.line(made);
      return made.group;
    });
  }

  /**
   * Follow another body for as long as `play` lasts, one of the same kind, and be as before after that. Then the smallest parts are
   * bent and cut out over and over: the browser compiles a function for good once it has been called often, however long its loops.
   */
  rehearse(body: Bodywork, panels: readonly { at: THREE.Vector3; thick: number; spring: number }[], play: () => void) {
    const own = this.body, none = new THREE.Vector3();
    this.body = body;
    this.seen = -1;
    play();
    // As crumpled as it is by now, everything comes off once
    panels.forEach(({ at, thick, spring }, i) => { this.cut(i, at, none, thick, spring); this.finish(); });
    this.mend();
    const size = (i: number) => this.panels.get(i)!.pieces.reduce((n, { tris }) => n + tris.length, 0);
    const [small] = [...this.panels.keys()].filter((i) => this.panels.get(i)!.back).sort((a, b) => size(a) - size(b));
    if (small !== undefined) for (let n = 0, made = this.panels.get(small)!; n < CUTS; n++) {
      this.shape(made, panels[small].at, none, panels[small].spring);
      this.line(made);
    }
    const least = <T extends { geometry: THREE.BufferGeometry }>(all: T[]) => all.reduce((a, b) => (b.geometry.index!.count < a.geometry.index!.count ? b : a), all[0]);
    const skin = least(this.skins), trim = least(this.trims);
    this.stirred.fill(1);
    for (let n = 0; n < BENDS; n++) {
      this.runs.begin();
      if (skin) this.fold(skin);
      if (trim) this.shove(trim, trim.geometry.attributes.position.array as Float32Array);
    }
    this.body = own;
    this.seen = -1;
    this.wasIntact = false;
    this.mend();
    this.update();
  }

  /** Put every panel back. */
  mend() {
    this.owing.length = 0;
    for (const { geometry, index } of [...this.skins, ...this.trims]) {
      (geometry.index!.array as Uint32Array).set(index);
      whole(geometry.index!);
    }
    if (!this.wasIntact) for (const { marks } of this.skins) marks.fill(NEARBY);
  }

  dispose() {
    for (const { group } of this.panels.values()) for (const piece of group.children) (piece as THREE.Mesh).geometry.dispose();
    this.panels.clear();
  }
}

/** How far the furthest of so many points is from the middle */
function reach(at: ArrayLike<number>, points: number) {
  let far = 0;
  for (let i = 0; i < points * 3; i += 3) far = Math.max(far, at[i] ** 2 + at[i + 1] ** 2 + at[i + 2] ** 2);
  return Math.sqrt(far);
}
