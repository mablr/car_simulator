import * as THREE from 'three';
import { chance, chanceAt, HASH_GLSL } from '../random';
import { railing, railingFar } from './railing';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loosened, type Matter, Obstacle, ObstacleSet } from '../physics/obstacles';
import { Post } from '../physics/post';
import { Rail } from '../physics/rail';
import type { Wall } from '../physics/wall';
import { smashable } from '../render/glazing';
import { isHandheld } from '../render/quality';
import { mirrorStreet } from '../render/reflections';
import { chainOnBeforeCompile, enhanceBackdropMaterial } from '../render/shaders';
import { loadLeaves } from '../render/foliage';
import { Breakage, type PostPart } from './breakage';
import { readCity } from './cityFile';
import { type BackdropBox, BREAK, type Bridge, type Building, CityGround, type CityMap, cityWalls, isShrub, KERB, pairs, PARAPET, solidBox, treeTrunk } from './cityGround';
import { BAY, cityMaterials, type CityMaterial, FLOOR, GROUND_FLOOR, LANCET, type Materials, PAINT, VARIANTS, WEST_FRONT } from './cityMaterials';
import { CHART, type Chart, type WaterBody, type World } from './kit';
import { digSea } from './sea';
import type { Turf } from '../render/grass';
import { insideRing } from './shapes';
import { Crowd, type Level, type Member } from './crowd';
import { type Decks, outline } from './decks';
import { type Spot, Terrain } from './relief';
import { PowerLines } from './powerLines';
import { halfSize, type Kind, kindOf, parkedCar, parkedCarAcross, parkedCarFar, parkedCarOutline } from './parkedCar';
import { isPortugalMap, isSpaMap } from './catalog';
import type { RallyScenery } from './rallyScenery';
import { paintByte } from './painter';
import { colorGeo, openBox, welded } from './shapes';
import { Kerbs } from './kerbs';
import type { SpaScenery } from './spaScenery';
import { type Fixture, standing } from './fixtures';
import { type Planted, Trees } from './trees';
import { callThinner, Thin } from './thin';
import { addVillageBuilding, isVillage } from './village';

export type Point = [x: number, y: number, z: number];
const UP = new THREE.Vector3(0, 1, 0);

/** Spatial chunk side for static buildings and roads, m */
const CHUNK = 160;
const INV_CHUNK = 1 / CHUNK;
/** Spatial chunk side for instanced props and parked cars, m (balances draw calls vs culling) */
const PROP_CHUNK = 160;
const INV_PROP_CHUNK = 1 / PROP_CHUNK;
/** Coarser chunk side for distant 40 m horizon terrain, m (avoids ~1,900 tiny draw calls) */
const HORIZON_CHUNK = 1200;
const INV_HORIZON_CHUNK = 1 / HORIZON_CHUNK;
/** Coarse chunk side for distant 3D backdrop scenery boxes, m (1–4 draw calls total) */
const BACKDROP_CHUNK = 2400;

function larger<T extends Float32Array | Int8Array | Uint8Array | Uint32Array>(old: T): T {
  const next = new (old.constructor as new (n: number) => T)(old.length * 2);
  next.set(old);
  return next;
}

/** One mesh in the making. Typed arrays that double when full: ordinary ones are too heavy for a whole city. */
class Part {
  private size = 512;
  private count = 0;
  private position = new Float32Array(this.size * 3);
  private uv = new Float32Array(this.size * 2);
  /** Normals and colours are bytes, four to a corner as graphics cards want it */
  private normal = new Int8Array(this.size * 4);
  private color = new Uint8Array(this.size * 4);
  private idx = new Uint32Array(1024);
  private idxCount = 0;
  constructor(readonly material: CityMaterial, readonly cx: number, readonly cz: number, readonly isHorizon = false, readonly trim = false) {}

  get vertices() {
    return this.count;
  }

  /** Several parts in one, so that they are drawn in one go */
  static merge(parts: Part[], tinted: boolean) {
    if (parts.length === 1) return parts[0].geometry(tinted);
    const corners = parts.reduce((n, p) => n + p.count, 0);
    const position = new Float32Array(corners * 3);
    const normal = new Int8Array(corners * 4);
    const uv = new Float32Array(corners * 2);
    const color = new Uint8Array(tinted ? corners * 4 : 0);
    const index = new (corners <= 65535 ? Uint16Array : Uint32Array)(parts.reduce((n, p) => n + p.idxCount, 0));
    let [v, i] = [0, 0];
    for (const p of parts) {
      position.set(p.position.subarray(0, p.count * 3), v * 3);
      normal.set(p.normal.subarray(0, p.count * 4), v * 4);
      uv.set(p.uv.subarray(0, p.count * 2), v * 2);
      if (tinted) color.set(p.color.subarray(0, p.count * 4), v * 4);
      for (let k = 0; k < p.idxCount; k++) index[i++] = p.idx[k] + v;
      v += p.count;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(position, 3));
    layNormals(g, parts[0].material, normal);
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    if (tinted) g.setAttribute('color', new THREE.BufferAttribute(color, 4, true));
    g.setIndex(new THREE.BufferAttribute(index, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  /** Returns the corner's number. Up to a corner that is `bare` this ground peters out, and what lies below shows. */
  corner(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, tint: THREE.Color, shade = 1, paint = 255, bare = false) {
    if (this.count === this.size) {
      this.size *= 2;
      this.position = larger(this.position);
      this.uv = larger(this.uv);
      this.normal = larger(this.normal);
      this.color = larger(this.color);
    }
    const { position, uv, normal, color } = this;
    const i = this.count++;
    const p3 = i * 3;
    position[p3] = x;
    position[p3 + 1] = y;
    position[p3 + 2] = z;
    const u2 = i * 2;
    uv[u2] = u;
    uv[u2 + 1] = v;
    const c4 = i * 4;
    normal[c4] = Math.round(nx * 127);
    normal[c4 + 1] = Math.round(ny * 127);
    normal[c4 + 2] = Math.round(nz * 127);
    normal[c4 + 3] = bare ? 127 : 0;
    const s255 = shade * 255;
    color[c4] = Math.round(tint.r * s255);
    color[c4 + 1] = Math.round(tint.g * s255);
    color[c4 + 2] = Math.round(tint.b * s255);
    color[c4 + 3] = paint;
    return i;
  }

  /** Fast RGB byte corner variant for blended horizon cliffs (avoids allocating THREE.Color) */
  cornerRGB(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, r255: number, g255: number, b255: number) {
    if (this.count === this.size) {
      this.size *= 2;
      this.position = larger(this.position);
      this.uv = larger(this.uv);
      this.normal = larger(this.normal);
      this.color = larger(this.color);
    }
    const { position, uv, normal, color } = this;
    const i = this.count++;
    const p3 = i * 3;
    position[p3] = x;
    position[p3 + 1] = y;
    position[p3 + 2] = z;
    const u2 = i * 2;
    uv[u2] = u;
    uv[u2 + 1] = v;
    const c4 = i * 4;
    normal[c4] = Math.round(nx * 127);
    normal[c4 + 1] = Math.round(ny * 127);
    normal[c4 + 2] = Math.round(nz * 127);
    color[c4] = r255;
    color[c4 + 1] = g255;
    color[c4 + 2] = b255;
    color[c4 + 3] = 255;
    return i;
  }

  tri(a: number, b: number, c: number) {
    if (this.idxCount + 3 > this.idx.length) this.idx = larger(this.idx);
    const arr = this.idx;
    const o = this.idxCount;
    arr[o] = a;
    arr[o + 1] = b;
    arr[o + 2] = c;
    this.idxCount = o + 3;
  }

  quadIdx(a: number, b: number, c: number, d: number) {
    if (this.idxCount + 6 > this.idx.length) this.idx = larger(this.idx);
    const arr = this.idx;
    const o = this.idxCount;
    arr[o] = a;
    arr[o + 1] = b;
    arr[o + 2] = c;
    arr[o + 3] = a;
    arr[o + 4] = c;
    arr[o + 5] = d;
    this.idxCount = o + 6;
  }

  geometry(tinted: boolean) {
    const g = new THREE.BufferGeometry();
    const n = this.count;
    g.setAttribute('position', new THREE.BufferAttribute(this.position.slice(0, n * 3), 3));
    layNormals(g, this.material, this.normal.slice(0, n * 4));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(0, n * 2), 2));
    if (tinted) g.setAttribute('color', new THREE.BufferAttribute(this.color.slice(0, n * 4), 4, true));
    if (n <= 65535) {
      const compact = new Uint16Array(this.idxCount);
      for (let i = 0; i < this.idxCount; i++) compact[i] = this.idx[i];
      g.setIndex(new THREE.BufferAttribute(compact, 1));
    } else {
      g.setIndex(new THREE.BufferAttribute(this.idx.slice(0, this.idxCount), 1));
    }
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

/** Kinds of hillside, each lying over those before it */
const HILL_LAYERS: readonly CityMaterial[] = ['pineFloor', 'mountainMeadow', 'graniteRock'];

/** The fourth byte of a normal says where the ground is bare */
function layNormals(g: THREE.BufferGeometry, material: CityMaterial, normal: Int8Array) {
  if (HILL_LAYERS.indexOf(material) < 1) return void g.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true));
  const both = new THREE.InterleavedBuffer(normal, 4);
  g.setAttribute('normal', new THREE.InterleavedBufferAttribute(both, 3, 0, true));
  g.setAttribute('aBare', new THREE.InterleavedBufferAttribute(both, 1, 3, true));
}

const FLAT_MATERIALS = new Set<CityMaterial>([
  'asphalt', 'sett', 'fan', 'walk', 'plaza', 'park', 'grass', 'lower', 'backdrop', 'base', 'kerb', 'field', 'stream', 'paint',
  'river', 'chippings', 'flags', 'cobble', 'gravel', 'earth', 'dirt', 'verge',
  'pineFloor', 'mountainMeadow', 'graniteRock', 'dirtVerge',
]);

/** Where one building's triangles ended up, so that they can be taken out of the picture */
export class Traced {
  readonly spans: { part: Part | null; from: number; to: number; mesh?: THREE.Mesh; kept?: Float32Array }[] = [];

  show(on: boolean) {
    for (const s of this.spans) {
      const p = s.mesh?.geometry.attributes.position as THREE.BufferAttribute | undefined;
      if (!p || on === !s.kept) continue;
      const [from, to] = [s.from * 3, s.to * 3];
      const all = p.array as Float32Array;
      if (on) all.set(s.kept!, from);
      else {
        s.kept = all.slice(from, to);
        for (let i = from; i < to; i += 3) all.copyWithin(i, from, from + 3);
      }
      if (on) s.kept = undefined;
      p.addUpdateRange(from, to - from);
      p.needsUpdate = true;
    }
  }
}

const _bandNormal = new THREE.Vector3(), _bandSide = new THREE.Vector3();

/** Collects triangles by material and by map square, so squares out of view are skipped. */
export class Mesher {
  private readonly parts = new Map<string, Part>();
  private readonly traces: Traced[] = [];
  private tracing?: Traced;
  private last?: { part: Part; pair: number[] };
  /** What is drawn now is too thin to be seen from afar: mouldings, balconies, chimney pots, road paint */
  trim = false;

  /** Remember where everything goes that `draw` adds */
  trace(draw: () => void) {
    const t = (this.tracing = new Traced());
    draw();
    this.tracing = undefined;
    for (const s of t.spans) s.to = s.part!.vertices;
    this.traces.push(t);
    return t;
  }

  private part(material: CityMaterial, x: number, z: number, horizon = false) {
    const inv = horizon ? INV_HORIZON_CHUNK : INV_CHUNK;
    const cx = Math.floor(x * inv);
    const cz = Math.floor(z * inv);
    const key = `${horizon ? 'h' : this.trim ? 't' : ''}/${material}/${cx}/${cz}`;
    let p = this.parts.get(key);
    if (!p) this.parts.set(key, (p = new Part(material, cx, cz, horizon, this.trim && !horizon)));
    if (this.tracing && !this.tracing.spans.some((s) => s.part === p)) this.tracing.spans.push({ part: p, from: p.vertices, to: 0 });
    return p;
  }

  /** Corners anticlockwise as seen from outside, starting bottom left. `paint` picks the colour of shutters and doors. */
  quad(material: CityMaterial, corners: Point[], uv: number[], tint: THREE.Color, foot = 1, paint = 255) {
    const a = corners[0], b = corners[1], c = corners[2], d = corners[3];
    // From the diagonals: a gable's side shrinks to a point, and would leave no normal, hence a black wall
    const ux = c[0] - a[0], uy = c[1] - a[1], uz = c[2] - a[2];
    const vx = d[0] - b[0], vy = d[1] - b[1], vz = d[2] - b[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const invL = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    nx *= invL; ny *= invL; nz *= invL;
    const p = this.part(material, a[0], a[2]);
    // The lower two corners get a little grime and shade
    const i3 = p.corner(d[0], d[1], d[2], nx, ny, nz, uv[6], uv[7], tint, 1, paint);
    const i2 = p.corner(c[0], c[1], c[2], nx, ny, nz, uv[4], uv[5], tint, 1, paint);
    const i1 = p.corner(b[0], b[1], b[2], nx, ny, nz, uv[2], uv[3], tint, foot, paint);
    const i0 = p.corner(a[0], a[1], a[2], nx, ny, nz, uv[0], uv[1], tint, foot, paint);
    p.quadIdx(i0, i1, i2, i3);
  }

  /** One more piece of a band along a road: its near end (left, right), then its far end. A piece that follows the last one shares its corners. */
  band(material: CityMaterial, ends: [Point, Point, Point, Point], along: [number, number], wide: number, tint: THREE.Color, follows: boolean) {
    const [l0, r0, l1, r1] = ends;
    const part = this.part(material, l0[0], l0[2]);
    const n = _bandNormal.set(r0[0] - l1[0], r0[1] - l1[1], r0[2] - l1[2]).cross(_bandSide.set(r1[0] - l0[0], r1[1] - l0[1], r1[2] - l0[2])).normalize();
    const pair = (l: Point, r: Point, u: number) => [part.corner(l[0], l[1], l[2], n.x, n.y, n.z, u, 0, tint), part.corner(r[0], r[1], r[2], n.x, n.y, n.z, u, wide, tint)];
    const [a, b] = follows && this.last?.part === part ? this.last.pair : pair(l0, r0, along[0]);
    const [c, d] = pair(l1, r1, along[1]);
    part.quadIdx(c, a, b, d);
    this.last = { part, pair: [c, d] };
  }

  /** Any face seen from above, holes allowed. UVs run along and up the slope, in metres. */
  face(material: CityMaterial, rings: Point[][], tint: THREE.Color) {
    const flat = rings.map((r) => r.map((v) => new THREE.Vector2(v[0], v[2])));
    let triangles: number[][];
    try {
      triangles = THREE.ShapeUtils.triangulateShape(flat[0], flat.slice(1));
    } catch {
      return;
    }
    const pts = rings.flat();
    if (!pts.length) return;
    const p = this.part(material, pts[0][0], pts[0][2]);
    // Triangles of one plane share their corners, their light and the lie of their texture
    const planes: { n: Point; along: Point; up: Point; corners: Int32Array }[] = [];
    for (const t of triangles) {
      const v0 = pts[t[0]], v1 = pts[t[1]], v2 = pts[t[2]];
      const ux = v1[0] - v0[0], uy = v1[1] - v0[1], uz = v1[2] - v0[2];
      const vx = v2[0] - v0[0], vy = v2[1] - v0[1], vz = v2[2] - v0[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const lenSq = nx * nx + ny * ny + nz * nz;
      if (lenSq < 1e-10) continue;
      const over = ny < 0;
      const invL = (over ? -1 : 1) / Math.sqrt(lenSq);
      nx *= invL; ny *= invL; nz *= invL;
      let plane = planes.find(({ n }) => n[0] * nx + n[1] * ny + n[2] * nz > 1 - 1e-5);
      if (!plane) {
        // UP x n = (nz, 0, -nx)
        const al = 1 / (Math.hypot(nz, nx) || 1);
        const along: Point = ny > 0.999 ? [1, 0, 0] : [nz * al, 0, -nx * al];
        const [ax, ay, az] = along;
        planes.push((plane = { n: [nx, ny, nz], along, up: [ny * az - nz * ay, nz * ax - nx * az, nx * ay - ny * ax], corners: new Int32Array(pts.length).fill(-1) }));
      }
      const { n, along, up, corners } = plane;
      const corner = (vi: number) => {
        if (corners[vi] >= 0) return corners[vi];
        const q = pts[vi];
        return (corners[vi] = p.corner(q[0], q[1], q[2], n[0], n[1], n[2], q[0] * along[0] + q[1] * along[1] + q[2] * along[2], q[0] * up[0] + q[1] * up[1] + q[2] * up[2], tint));
      };
      p.tri(corner(t[0]), corner(over ? t[2] : t[1]), corner(over ? t[1] : t[2]));
    }
  }

  /** Fast drape for an already-convex polygon (e.g. road markings), skipping ShapeUtils earcut */
  drapeConvex(material: CityMaterial, polygon: Spot[], terrain: Terrain, height: number, tint: THREE.Color) {
    const onRoad = height < KERB;
    const water = material === 'stream' || material === 'river';
    terrain.cut(polygon, (piece) => {
      const m = piece.length;
      const mx = (piece[0][0] + piece[1][0] + piece[2][0]) / 3;
      const mz = (piece[0][1] + piece[1][1] + piece[2][1]) / 3;
      let steep = false;
      let tx = 0, tz = 0;
      if (!onRoad) {
        const gmx = terrain.gradientX(mx, mz);
        const gmz = terrain.gradientZ(mx, mz);
        if (1 / Math.hypot(gmx, 1, gmz) < WALL) {
          steep = true;
          const invS = 1 / (Math.hypot(gmx, gmz) || 1);
          tx = -gmz * invS;
          tz = gmx * invS;
        }
      }
      const part = this.part(steep ? 'rubble' : material, piece[0][0], piece[0][1]);
      let turn = 0;
      for (let i = 0; i < m; i++) {
        const a = piece[i], b = piece[i + 1 < m ? i + 1 : 0];
        turn += a[0] * b[1] - b[0] * a[1];
      }
      const first = steep
        ? this.layWall(part, piece[0][0], piece[0][1], terrain, height, ROCK, tx, tz)
        : this.lay(part, piece[0][0], piece[0][1], terrain, height, tint, water);
      let prev = steep
        ? this.layWall(part, piece[1][0], piece[1][1], terrain, height, ROCK, tx, tz)
        : this.lay(part, piece[1][0], piece[1][1], terrain, height, tint, water);
      for (let i = 2; i < m; i++) {
        const curr = steep
          ? this.layWall(part, piece[i][0], piece[i][1], terrain, height, ROCK, tx, tz)
          : this.lay(part, piece[i][0], piece[i][1], terrain, height, tint, water);
        if (turn > 0) part.tri(first, curr, prev);
        else part.tri(first, prev, curr);
        prev = curr;
      }
    });
  }

  /** A flat shape laid over hills, `height` above them */
  drape(material: CityMaterial, rings: Spot[][], terrain: Terrain, height: number, tint: THREE.Color) {
    const flat = rings.map((r) => r.map((v) => new THREE.Vector2(v[0], v[1])));
    let triangles: number[][];
    try {
      triangles = THREE.ShapeUtils.triangulateShape(flat[0], flat.slice(1));
    } catch {
      return;
    }
    const points = rings.flat();
    const corners = new Map<Part, Map<number, number>>();
    const onRoad = height < KERB;
    const water = material === 'stream' || material === 'river';
    const tri: Spot[] = [[0, 0], [0, 0], [0, 0]];
    const atBuf: number[] = [];
    for (let ti = 0; ti < triangles.length; ti++) {
      const t = triangles[ti];
      tri[0] = points[t[0]];
      tri[1] = points[t[1]];
      tri[2] = points[t[2]];
      terrain.cut(tri, (piece) => {
        const m = piece.length;
        const mx = (piece[0][0] + piece[1][0] + piece[2][0]) / 3;
        const mz = (piece[0][1] + piece[1][1] + piece[2][1]) / 3;
        let steep = false;
        let tx = 0, tz = 0;
        if (!onRoad) {
          const gmx = terrain.gradientX(mx, mz);
          const gmz = terrain.gradientZ(mx, mz);
          if (1 / Math.hypot(gmx, 1, gmz) < WALL) {
            steep = true;
            const invS = 1 / (Math.hypot(gmx, gmz) || 1);
            tx = -gmz * invS;
            tz = gmx * invS;
          }
        }
        const part = this.part(steep ? 'rubble' : material, piece[0][0], piece[0][1]);
        atBuf.length = m;
        let turn = 0;
        if (steep) {
          // Steep rubble uses a constant per-piece horizontal tangent (tx, tz) and unshared vertices
          // so UVs stay exact 1:1 metre scale even far from the map origin on curved embankments.
          for (let k = 0; k < m; k++) {
            const p0 = piece[k];
            const p1 = piece[k + 1 < m ? k + 1 : 0];
            turn += p0[0] * p1[1] - p1[0] * p0[1];
            atBuf[k] = this.layWall(part, p0[0], p0[1], terrain, height, ROCK, tx, tz);
          }
        } else {
          let known = corners.get(part);
          if (!known) corners.set(part, (known = new Map()));
          for (let k = 0; k < m; k++) {
            const p0 = piece[k];
            const p1 = piece[k + 1 < m ? k + 1 : 0];
            turn += p0[0] * p1[1] - p1[0] * p0[1];
            const key = (Math.round(p0[0] * 200) + 2097152) * 4194304 + (Math.round(p0[1] * 200) + 2097152);
            let idx = known.get(key);
            if (idx === undefined) {
              idx = this.lay(part, p0[0], p0[1], terrain, height, tint, water);
              known.set(key, idx);
            }
            atBuf[k] = idx;
          }
        }
        const a0 = atBuf[0];
        for (let i = 2; i < m; i++) {
          const a1 = atBuf[i - 1], a2 = atBuf[i];
          if (a0 === a1 || a1 === a2 || a0 === a2) continue;
          if (turn > 0) part.tri(a0, a2, a1);
          else part.tri(a0, a1, a2);
        }
      });
    }
  }

  private lay(part: Part, x: number, z: number, terrain: Terrain, height: number, tint: THREE.Color, level = false) {
    const gx = level ? 0 : terrain.gradientX(x, z);
    const gz = level ? 0 : terrain.gradientZ(x, z);
    const invL = 1 / Math.hypot(gx, 1, gz);
    const y = terrain.at(x, z) + height;
    return part.corner(x, y, z, -gx * invL, invL, -gz * invL, x, -z, tint);
  }

  private layWall(part: Part, x: number, z: number, terrain: Terrain, height: number, tint: THREE.Color, tx: number, tz: number) {
    const gx = terrain.gradientX(x, z);
    const gz = terrain.gradientZ(x, z);
    const invL = 1 / Math.hypot(gx, 1, gz);
    const y = terrain.at(x, z) + height;
    // Stones on a retaining wall lie level: constant horizontal tangent (tx, tz) per piece, v = y
    return part.corner(x, y, z, -gx * invL, invL, -gz * invL, x * tx + z * tz, y, tint);
  }

  /** Fast grid-vertex lay using direct array height & central differences (avoids 5x terrain.at per vertex) */
  private layGrid(part: Part, i: number, j: number, terrain: Terrain, tint: THREE.Color, bare = false) {
    const cols = terrain.columns;
    const rows = terrain.rows;
    const h = terrain.h;
    const step = terrain.step;
    const x = terrain.x0 + i * step;
    const z = terrain.z0 + j * step;
    const y = h[j * cols + i];
    const i0 = i > 0 ? i - 1 : 0;
    const i1 = i + 1 < cols ? i + 1 : cols - 1;
    const j0 = j > 0 ? j - 1 : 0;
    const j1 = j + 1 < rows ? j + 1 : rows - 1;
    const gx = (h[j * cols + i1] - h[j * cols + i0]) / ((i1 - i0 || 1) * step);
    const gz = (h[j1 * cols + i] - h[j0 * cols + i]) / ((j1 - j0 || 1) * step);
    const invL = 1 / Math.hypot(gx, 1, gz);
    return part.corner(x, y, z, -gx * invL, invL, -gz * invL, x, -z, tint, 1, 255, bare);
  }

  /** The hills themselves, except where `hidden` holds all over a triangle */
  hills(terrain: Terrain, hidden: (x: number, z: number) => boolean, hideBox?: [number, number, number, number], shore?: { bounds: CityMap['bounds']; horizon: Terrain }, portugal = false) {
    const { x0, z0, step, columns, h } = terrain;
    const { palette } = terrain.relief;
    const colors = palette.map((c) => new THREE.Color(c));
    let { tints } = terrain.relief;
    if (shore) {
      // Between the edge of the map and the land around it, the sea is sea too
      const { bounds, horizon } = shore;
      const sea = horizon.relief.palette.findIndex((c) => isWater(new THREE.Color(c)));
      if (sea >= 0) {
        colors.push(new THREE.Color(horizon.relief.palette[sea]));
        tints = tints.map((tint, k) => {
          const x = x0 + (k % columns) * step, z = z0 + Math.floor(k / columns) * step;
          const { r, b } = colors[tint];
          if (h[k] > 0.5 || r - b > 0.14 || (x > bounds[0] + 3 && x < bounds[2] - 3 && z > bounds[1] + 3 && z < bounds[3] - 3)) return tint;
          const i = Math.floor((x - horizon.x0) / horizon.step), j = Math.floor((z - horizon.z0) / horizon.step);
          const near = [0, 1, horizon.columns, horizon.columns + 1].map((o) => horizon.relief.tints[j * horizon.columns + i + o]);
          return near.some((t) => t !== undefined && isWater(new THREE.Color(horizon.relief.palette[t]))) ? colors.length - 1 : tint;
        });
      }
    }
    const isHorizon = step >= 20;
    const biomeMats: CityMaterial[] | null = portugal && !isHorizon ? colors.map(portugalHillMaterial) : null;
    const corners = new Map<Part, Map<number, number>>();
    const hb0 = hideBox ? hideBox[0] : 0;
    const hb1 = hideBox ? hideBox[1] : 0;
    const hb2 = hideBox ? hideBox[2] : 0;
    const hb3 = hideBox ? hideBox[3] : 0;
    // Granite rock face colour (#7e796f) for steep horizon morro cliffs
    const cliffR = 126, cliffG = 121, cliffB = 111;

    terrain.forEachTriangle((i0, j0, i1, j1, i2, j2, n) => {
      const a = x0 + i0 * step, b = z0 + j0 * step;
      const c = x0 + i1 * step, d = z0 + j1 * step;
      const e = x0 + i2 * step, f = z0 + j2 * step;
      if (hideBox) {
        // Convex AABB containment: all 3 corners inside => whole triangle covered
        if (a >= hb0 && a <= hb2 && b >= hb1 && b <= hb3 &&
            c >= hb0 && c <= hb2 && d >= hb1 && d <= hb3 &&
            e >= hb0 && e <= hb2 && f >= hb1 && f <= hb3) return;
      } else {
        // Fast corner reject before scanning interior half-steps
        if (hidden(a, b) && hidden(c, d) && hidden(e, f)) {
          const n2 = 2 * n;
          const invN2 = 1 / n2;
          let covered = true;
          for (let ii = 0; covered && ii <= n2; ii++) {
            for (let jj = 0; covered && ii + jj <= n2; jj++) {
              if ((ii === 0 && jj === 0) || (ii === n2 && jj === 0) || (ii === 0 && jj === n2)) continue;
              covered = hidden(a + ((c - a) * ii + (e - a) * jj) * invN2, b + ((d - b) * ii + (f - b) * jj) * invN2);
            }
          }
          if (covered) return;
        }
      }
      const k0 = j0 * columns + i0;
      const k1 = j1 * columns + i1;
      const k2 = j2 * columns + i2;
      const h0 = h[k0], h1 = h[k1], h2 = h[k2];
      const ux = c - a, uy = h1 - h0, uz = d - b;
      const vx = e - a, vy = h2 - h0, vz = f - b;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const invL = 1 / (Math.hypot(nx, ny, nz) || 1);
      nx *= invL; ny *= invL; nz *= invL;
      const mx = (a + c + e) / 3;
      const mz = (b + d + f) / 3;
      if (step < 10 && ny < CLIFF) {
        // Too steep for earth: the retaining walls of the terraces (exposed Iberian granite on Portugal)
        const invHz = 1 / (Math.hypot(nx, nz) || 1);
        const part = this.part(portugal ? 'graniteRock' : 'rubble', mx, mz);
        const v0 = part.corner(a, h0, b, nx, ny, nz, (a * nz - b * nx) * invHz, h0, ROCK);
        const v1 = part.corner(c, h1, d, nx, ny, nz, (c * nz - d * nx) * invHz, h1, ROCK);
        const v2 = part.corner(e, h2, f, nx, ny, nz, (e * nz - f * nx) * invHz, h2, ROCK);
        part.tri(v0, v1, v2);
        return;
      }
      let mat: CityMaterial = 'field';
      if (biomeMats) {
        const m0 = biomeMats[tints[k0]];
        const m1 = biomeMats[tints[k1]];
        const m2 = biomeMats[tints[k2]];
        mat = m0 === m1 || m0 === m2 ? m0 : m1 === m2 ? m1 : m0;
        if (mat !== 'field' && (m0 !== m1 || m1 !== m2) && !(step >= 10 && ny < 0.8)) {
          // Where kinds of ground meet, the lowest lies everywhere and the others over it, each up to a ragged edge of its own
          const ranks = [m0, m1, m2].map((m) => HILL_LAYERS.indexOf(m));
          const least = Math.min(...ranks.filter((r) => r >= 0));
          for (const layer of new Set(ranks.map((r) => Math.max(r, least)))) {
            const over = this.part(HILL_LAYERS[layer], mx, mz);
            let known = corners.get(over);
            if (!known) corners.set(over, (known = new Map()));
            const [v0, v1, v2] = [[i0, j0, k0], [i1, j1, k1], [i2, j2, k2]].map(([i, j, k], n) => {
              const bare = Math.max(ranks[n], least) < layer;
              const key = bare ? -1 - k : k;
              let v = known.get(key);
              if (v === undefined) known.set(key, (v = this.layGrid(over, i, j, terrain, colors[tints[k]], bare)));
              return v;
            });
            over.tri(v0, v1, v2);
          }
          return;
        }
      }
      const part = this.part(mat, mx, mz, isHorizon);
      // On coarse horizon hills, blend granite cliff rock on steep faces (n.y < 0.80)
      if (step >= 10 && ny < 0.8) {
        const blend = Math.min(1, (0.8 - ny) * 4);
        const keep = 1 - blend;
        const c0 = colors[tints[k0]], c1 = colors[tints[k1]], c2 = colors[tints[k2]];
        const v0 = part.cornerRGB(a, h0, b, nx, ny, nz, a, -b, Math.round(c0.r * 255 * keep + cliffR * blend), Math.round(c0.g * 255 * keep + cliffG * blend), Math.round(c0.b * 255 * keep + cliffB * blend));
        const v1 = part.cornerRGB(c, h1, d, nx, ny, nz, c, -d, Math.round(c1.r * 255 * keep + cliffR * blend), Math.round(c1.g * 255 * keep + cliffG * blend), Math.round(c1.b * 255 * keep + cliffB * blend));
        const v2 = part.cornerRGB(e, h2, f, nx, ny, nz, e, -f, Math.round(c2.r * 255 * keep + cliffR * blend), Math.round(c2.g * 255 * keep + cliffG * blend), Math.round(c2.b * 255 * keep + cliffB * blend));
        part.tri(v0, v1, v2);
        return;
      }
      let known = corners.get(part);
      if (!known) corners.set(part, (known = new Map()));
      let v0 = known.get(k0);
      if (v0 === undefined) known.set(k0, (v0 = this.layGrid(part, i0, j0, terrain, colors[tints[k0]])));
      let v1 = known.get(k1);
      if (v1 === undefined) known.set(k1, (v1 = this.layGrid(part, i1, j1, terrain, colors[tints[k1]])));
      let v2 = known.get(k2);
      if (v2 === undefined) known.set(k2, (v2 = this.layGrid(part, i2, j2, terrain, colors[tints[k2]])));
      part.tri(v0, v1, v2);
    });
  }

  /** Carries the sea on from the edges of the land around until the haze hides it */
  sea(terrain: Terrain, reach: number) {
    const { x0, z0, step, columns, rows, h } = terrain;
    const { tints, palette } = terrain.relief;
    const colors = palette.map((c) => new THREE.Color(c));
    const [x1, z1] = [x0 + (columns - 1) * step, z0 + (rows - 1) * step];
    const wet = (i: number, j: number) => h[j * columns + i] < 0.5 && isWater(colors[tints[j * columns + i]]);
    const lay = (a: number, b: number, c: number, d: number, i: number, j: number) => {
      const part = this.part('field', (a + c) / 2, (b + d) / 2, true);
      const k = j * columns + i;
      const [p, q, r, s] = [[a, b], [a, d], [c, d], [c, b]].map(([x, z]) => part.corner(x, h[k], z, 0, 1, 0, x, -z, colors[tints[k]]));
      part.tri(p, q, r);
      part.tri(p, r, s);
    };
    // Along each edge, whole stretches of water at a time
    const along = (n: number, at: (k: number) => [i: number, j: number], strip: (from: number, to: number, i: number, j: number) => void) => {
      for (let k = 0; k < n; k++) {
        const from = k;
        while (k < n && wet(...at(k))) k++;
        if (k - from > 1) strip(from * step, (k - 1) * step, ...at(from));
      }
    };
    along(rows, (k) => [0, k], (a, b, i, j) => lay(x0 - reach, z0 + a, x0, z0 + b, i, j));
    along(rows, (k) => [columns - 1, k], (a, b, i, j) => lay(x1, z0 + a, x1 + reach, z0 + b, i, j));
    along(columns, (k) => [k, 0], (a, b, i, j) => lay(x0 + a, z0 - reach, x0 + b, z0, i, j));
    along(columns, (k) => [k, rows - 1], (a, b, i, j) => lay(x0 + a, z1, x0 + b, z1 + reach, i, j));
    if (wet(0, 0)) lay(x0 - reach, z0 - reach, x0, z0, 0, 0);
    if (wet(columns - 1, 0)) lay(x1, z0 - reach, x1 + reach, z0, columns - 1, 0);
    if (wet(0, rows - 1)) lay(x0 - reach, z1, x0, z1 + reach, 0, rows - 1);
    if (wet(columns - 1, rows - 1)) lay(x1, z1, x1 + reach, z1 + reach, columns - 1, rows - 1);
  }

  /** Upright box standing on y0. `w` runs along `heading`'s right, `d` along `heading`. */
  box(material: CityMaterial, x: number, y0: number, z: number, w: number, h: number, d: number, heading: number, tint: THREE.Color) {
    const s = Math.sin(heading), c = Math.cos(heading);
    const hw = w * 0.5, hd = d * 0.5;
    const at = (u: number, y: number, v: number): Point => [x + c * u * hw + s * v * hd, y, z - s * u * hw + c * v * hd];
    const y1 = y0 + h;
    this.quad(material, [at(-1, y0, 1), at(1, y0, 1), at(1, y1, 1), at(-1, y1, 1)], [0, 0, w, 0, w, h, 0, h], tint);
    this.quad(material, [at(1, y0, 1), at(1, y0, -1), at(1, y1, -1), at(1, y1, 1)], [0, 0, d, 0, d, h, 0, h], tint);
    this.quad(material, [at(1, y0, -1), at(-1, y0, -1), at(-1, y1, -1), at(1, y1, -1)], [0, 0, w, 0, w, h, 0, h], tint);
    this.quad(material, [at(-1, y0, -1), at(-1, y0, 1), at(-1, y1, 1), at(-1, y1, -1)], [0, 0, d, 0, d, h, 0, h], tint);
    this.quad(material, [at(-1, y1, 1), at(1, y1, 1), at(1, y1, -1), at(-1, y1, -1)], [0, 0, w, 0, w, d, 0, d], tint);
  }

  /** `casters` collects what throws shadows */
  build(materials: Materials, group: THREE.Group, shadowBounds: CityMap['bounds'] = [-1e9, -1e9, 1e9, 1e9], casters: Caster[] = [], trims: Caster[] = [], thin?: Thin) {
    const kinds = new Map<string, Part[]>();
    const spans = new Map<Part, Traced['spans']>();
    for (const t of this.traces) for (const s of t.spans) spans.set(s.part!, [...(spans.get(s.part!) ?? []), s]);
    this.traces.length = 0;
    for (const p of this.parts.values()) {
      if (!p.vertices) continue;
      const key = `${p.isHorizon}/${p.trim}/${p.material}`;
      kinds.set(key, [...(kinds.get(key) ?? []), p]);
    }
    for (const parts of kinds.values()) {
      const { material, isHorizon, trim } = parts[0];
      const mat = materials(material);
      const casts = !isHorizon && !FLAT_MATERIALS.has(material) && material !== 'rail';
      for (const square of gather(parts, isHorizon ? 16000 : casts ? 9000 : 13500, trim ? 2 : 3)) {
        const geo = Part.merge(square, mat.vertexColors);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = `city:${material}${trim ? ':trim' : isHorizon ? ':far' : ''}`;
        const box = spread(geo.boundingBox!);
        const pad = 160;
        // The far hills lie beyond the reach of shadows
        mesh.receiveShadow = !(isHorizon && (box.x1 < shadowBounds[0] - pad || box.x0 > shadowBounds[2] + pad || box.z1 < shadowBounds[1] - pad || box.z0 > shadowBounds[3] + pad));
        mesh.castShadow = casts;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        group.add(mesh);
        let start = 0;
        for (const p of square) {
          for (const s of spans.get(p) ?? []) Object.assign(s, { part: null, from: s.from + start, to: s.to + start, mesh });
          start += p.vertices;
        }
        if (casts) casters.push({ ...box, mesh });
        if (trim) trims.push({ ...box, mesh });
        else thin?.add(mesh, box, !isHorizon && FLAT_MATERIALS.has(material));
      }
    }
    this.parts.clear();
  }
}

const isWater = ({ r, g, b }: THREE.Color) => b - Math.max(r, g * 0.85) > 0.04;

/** Classify Serra de Fafe relief palette colours into photographed Iberian hill PBR materials */
function portugalHillMaterial(c: THREE.Color): CityMaterial {
  if (isWater(c)) return 'field';
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  if (lum < 0.105) return 'pineFloor';
  const sat = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
  if (sat < 0.095) return 'graniteRock';
  return 'mountainMeadow';
}

const WARM = new THREE.Color(0xb8a184);

/** Some cars were washed yesterday, others have stood in the street for months: dust from the sills up and on all that lies flat */
function weathered(mat: THREE.MeshPhysicalMaterial) {
  chainOnBeforeCompile(mat, 'weathered-car', (shader) => {
    shader.vertexShader = `varying vec4 vDust;\n${HASH_GLSL}\n${shader.vertexShader}`.replace('#include <begin_vertex>', `#include <begin_vertex>
	#ifdef USE_INSTANCING_COLOR
		float months = luck( ivec3( instanceColor * 8191.0 ) );
		vDust = vec4( position, months * months );
	#else
		vDust = vec4( 0.0 );
	#endif`);
    shader.fragmentShader = `varying vec4 vDust;\n${HASH_GLSL}\n${shader.fragmentShader}`
      .replace('#include <color_fragment>', `#include <color_fragment>
	vec3 dustAt = vDust.xyz * vec3( 5.0, 9.0, 5.0 );
	float cloudy = 0.5 + 0.25 * ( sin( dustAt.x + 1.7 * sin( dustAt.z * 0.7 + vDust.w * 40.0 ) ) + sin( dustAt.z * 1.3 + dustAt.y + vDust.w * 90.0 ) );
	float dusty = vDust.w * clamp( 0.24 * cloudy + 0.85 - 0.85 * smoothstep( 0.2, 0.62 + 0.16 * cloudy, vDust.y ), 0.0, 0.85 );
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.25, 0.205, 0.15 ), dusty );`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = mix( roughnessFactor, 0.92, dusty );')
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n\t#ifdef USE_CLEARCOAT\n\t\tmaterial.clearcoat *= 1.0 - dusty;\n\t#endif');
  });
}

/** Grass and rock give way to what lies below them in tufts and tongues, not along the sides of triangles */
function raggedEdge(mat: THREE.Material) {
  chainOnBeforeCompile(mat, 'ragged-edge', (shader) => {
    shader.vertexShader = `attribute float aBare;\nvarying vec3 vBare;\n${shader.vertexShader}`
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvBare = vec3( aBare, position.xz );');
    shader.fragmentShader = `varying vec3 vBare;
${HASH_GLSL}
float raggedNoise( vec2 p ) {
	ivec2 i = ivec2( floor( p ) );
	vec2 f = fract( p );
	f *= f * ( 3.0 - 2.0 * f );
	return mix( mix( luck( i ), luck( i + ivec2( 1, 0 ) ), f.x ), mix( luck( i + ivec2( 0, 1 ) ), luck( i + ivec2( 1, 1 ) ), f.x ), f.y );
}
${shader.fragmentShader}`.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
	// Too far away to tell, and drawn from larger triangles
	if ( vBare.x > 0.02 && vViewPosition.z < 700.0 ) {
		float ragged = 0.5 * raggedNoise( vBare.yz * 0.37 ) + 0.28 * raggedNoise( vBare.yz * 1.3 + 7.0 ) + 0.22 * raggedNoise( vBare.yz * 6.0 );
		if ( vBare.x > 0.04 + 0.92 * smoothstep( 0.15, 0.85, ragged ) ) discard;
	}`);
  });
}

/** Ground covered by something, and how far a spot is from it */
interface Extent { x0: number; x1: number; z0: number; z1: number }
interface Caster extends Extent { mesh: THREE.Mesh }
const spread = (b: THREE.Box3): Extent => ({ x0: b.min.x, x1: b.max.x, z0: b.min.z, z1: b.max.z });
const extentOf = (at: { x: number; z: number }[], margin: number): Extent => ({
  x0: at.reduce((v, p) => Math.min(v, p.x), Infinity) - margin, x1: at.reduce((v, p) => Math.max(v, p.x), -Infinity) + margin,
  z0: at.reduce((v, p) => Math.min(v, p.z), Infinity) - margin, z1: at.reduce((v, p) => Math.max(v, p.z), -Infinity) + margin,
});
/** Sorts things into map squares */
function squares<T>(all: T[], at: (one: T) => { x: number; z: number }, margin: number): Reach<T>[] {
  const found = new Map<string, T[]>();
  for (const one of all) {
    const { x, z } = at(one);
    const key = `${Math.floor(x * INV_PROP_CHUNK)}/${Math.floor(z * INV_PROP_CHUNK)}`;
    (found.get(key) ?? found.set(key, []).get(key)!).push(one);
  }
  return [...found.values()].map((list) => ({ ...extentOf(list.map(at), margin), all: list }));
}
function distanceSq(px: number, pz: number, e: Extent) {
  const dx = px < e.x0 ? e.x0 - px : px > e.x1 ? px - e.x1 : 0;
  const dz = pz < e.z0 ? e.z0 - pz : pz > e.z1 ? pz - e.z1 : 0;
  return dx * dx + dz * dz;
}

/** Join neighbouring squares, two by two, as long as they stay small enough to be worth skipping out of view */
function gather(parts: Part[], most: number, rounds: number): Part[][] {
  const left = Math.min(...parts.map((p) => p.cx));
  const low = Math.min(...parts.map((p) => p.cz));
  let squares = parts.map((p) => ({ x: p.cx - left, z: p.cz - low, vertices: p.vertices, parts: [p] }));
  for (let round = 0; round < rounds; round++) {
    const next = new Map<string, typeof squares>();
    for (const s of squares.sort((a, b) => a.vertices - b.vertices)) {
      s.x >>= 1;
      s.z >>= 1;
      const key = `${s.x}/${s.z}`;
      const there = next.get(key) ?? [];
      next.set(key, there);
      const last = there[there.length - 1];
      if (last && last.vertices + s.vertices <= most) {
        last.vertices += s.vertices;
        last.parts.push(...s.parts);
      } else there.push(s);
    }
    squares = [...next.values()].flat();
  }
  return squares.map((s) => s.parts);
}

const WHITE = new THREE.Color(1, 1, 1);
const QUAY = new THREE.Color(0.86, 0.79, 0.66);
const PINE_VERGE_TINT = new THREE.Color(0xb8936e);
type CityStyle = 'haussmann' | 'old' | 'civic' | 'gothic';
const TINTS: Record<CityStyle, number[]> = {
  haussmann: [0xfff4df, 0xf7ead2, 0xefe0c4, 0xfffaf0, 0xe9dcc6],
  old: [0xffffff, 0xf6efe0, 0xeadfca, 0xf4e6cf, 0xe6e2d8, 0xf0dcc0],
  civic: [0xf6e6c6, 0xeedcb8],
  gothic: [0xe6d9bd, 0xe0d2b4],
};

/** Repeatable per-building randomness, so the city looks the same every time */
export function randomFrom(seed: number) {
  let s = (Math.abs(Math.floor(seed * 7919)) % 2147483646) + 1;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

const _lerpCream = new THREE.Color(0xfff6e6);
const _clayColor = new THREE.Color(0xb5694a);
const _gothicRoofColor = new THREE.Color(0xc3cbc4);

function addBuilding(m: Mesher, b: Building & { s: CityStyle }, detailed: boolean, terrain?: Terrain) {
  const random = randomFrom(b.p[0][0] * 3.1 + b.p[0][1]);
  const tint = new THREE.Color(b.c && /^(#|[a-z]+$)/i.test(b.c) ? b.c : TINTS[b.s][Math.floor(random() * TINTS[b.s].length)]);
  if (b.c) tint.lerp(_lerpCream, 0.5);
  const blank = tint.clone().multiplyScalar(0.82);
  const paint = paintByte(5, chanceAt(b.p[0][0], b.p[0][1], 0.1));
  let top = b.y1;
  for (let fi = 0; fi < b.r.length; fi++) {
    const r0 = b.r[fi][0];
    for (let k = 1; k < r0.length; k += 3) if (r0[k] > top) top = r0[k];
  }
  const shops = b.s === 'haussmann' ? random() < 0.85 : random() < 0.5;
  b.glazed = shops && b.s !== 'civic';
  // On hills the ground floor starts level with the middle of the slope, on a plain stone base
  const corners = pairs(b.p[0]);
  const foot = terrain ? corners.reduce((s, q) => s + terrain.at(q[0], q[1]), 0) / corners.length : 0;
  const base = terrain && b.y0 < foot + 1 ? Math.max(foot, b.y0) : b.y0;

  b.p.forEach((flat, k) => {
    const ring = pairs(flat);
    ring.forEach((a, i) => {
      const j = (i + 1) % ring.length;
      const c = ring[j];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (len < 0.02) return;
      const d = [(c[0] - a[0]) / len, (c[1] - a[1]) / len];
      const heading = Math.atan2(d[0], d[1]);
      const [ta, tc] = [b.t?.[k][i] ?? b.y1, b.t?.[k][j] ?? b.y1];
      const shared = b.w[k][i] === '1';
      // Seen from outside, the wall runs from c (left) to a (right)
      const wall = (mat: CityMaterial, y0: number, ya: number, yc: number, uv: (s: number, y: number) => number[], color = tint) =>
        m.quad(mat, [[c[0], y0, c[1]], [a[0], y0, a[1]], [a[0], ya, a[1]], [c[0], yc, c[1]]], [...uv(0, y0), ...uv(1, y0), ...uv(1, ya), ...uv(0, yc)], color, y0 < 0.5 ? 0.8 : 1, paint);
      const metres = (s: number, y: number) => [s * len, y];
      const out = (u: number, o: number, y: number): Point => [a[0] + d[0] * u + d[1] * o, y, a[1] + d[1] * u - d[0] * o];

      if (b.s === 'gothic') {
        const bays = Math.round(len / LANCET.width);
        const rows = Math.max(1, Math.round((b.y1 - b.y0) / LANCET.height));
        if (bays < 1 || len < 2.6 || b.y1 - b.y0 < 5) wall('stone', b.y0, ta, tc, metres);
        else wall('gothic', b.y0, ta, tc, (s, y) => [s * bays, ((y - b.y0) / (b.y1 - b.y0)) * rows]);
        return;
      }
      if (len < 1.5 || (shared && b.s !== 'civic') || b.y1 - b.y0 < 2.4) {
        wall('stone', b.y0, ta, tc, metres, shared ? blank : tint);
      } else {
        const bays = Math.max(1, Math.round(len / BAY));
        const shift = Math.floor(random() * VARIANTS);
        const u = (s: number) => (shift + s * bays) / VARIANTS;
        let y = b.y0;
        if (base < foot + 1 && b.y1 > foot + GROUND_FLOOR + 2) {
          y = foot + GROUND_FLOOR;
          if (base > b.y0) wall('stone', b.y0, base, base, metres);
          wall(b.s === 'civic' ? 'civic-ground' : shops && k === 0 ? 'shops' : 'old-ground', base, y, y, (s, v) => [u(s), (v - base) / (y - base)]);
        }
        const floors = Math.max(1, Math.round((b.y1 - y) / FLOOR));
        const from = Math.floor(random() * VARIANTS);
        const v = (h: number) => (from + ((h - y) / (b.y1 - y)) * floors) / VARIANTS;
        wall(`${b.s}-upper`, y, ta, tc, (s, h) => [u(s), v(h)]);

        if (!detailed || shared || len < 3) return;
        // Cornice under the roof
        const ledge = (y0: number, h: number, o: number) => {
          m.quad('stone', [out(len + o, o, y0), out(-o, o, y0), out(-o, o, y0 + h), out(len + o, o, y0 + h)], [0, 0, len, 0, len, h, 0, h], tint);
          m.quad('stone', [out(len + o, o, y0 + h), out(-o, o, y0 + h), out(0, 0, y0 + h), out(len, 0, y0 + h)], [0, 0, len, 0, len, o, 0, o], tint);
          m.quad('stone', [out(len, 0, y0), out(0, 0, y0), out(-o, o, y0), out(len + o, o, y0)], [0, 0, len, 0, len, o, 0, o], blank);
        };
        m.trim = true;
        if (!b.t) ledge(b.y1 - 0.35, 0.4, b.s === 'old' ? 0.22 : 0.4);
        // Running balconies on the second and fifth floors
        if (b.s === 'haussmann' && k === 0 && len > 5) {
          const h = (b.y1 - y) / floors;
          for (const f of [1, floors - 1]) {
            if (f < 1 || (f === 1 && floors < 4)) continue;
            const at = y + f * h;
            ledge(at - 0.12, 0.18, 0.7);
            m.quad('rail', [out(len, 0.66, at + 0.06), out(0, 0.66, at + 0.06), out(0, 0.66, at + 1.0), out(len, 0.66, at + 1.0)], [0, 0, len, 0, len, 1, 0, 1], WHITE);
          }
        }
        m.trim = false;
        if (b.m && b.s !== 'civic') {
          for (let n = 0; n < bays; n += 1) {
            if (bays > 2 && n % 2 !== shift % 2) continue;
            const [mid, y0, w, h] = [((n + 0.5) * len) / bays, b.y1 + 0.45, 0.62, 1.75];
            // Window cut from the facade texture, stone cheeks, zinc lid
            const [cu, cv] = [(n % VARIANTS) / VARIANTS, (shift % VARIANTS) / VARIANTS];
            const [u0, u1, v0, v1] = [cu + 0.32 / VARIANTS, cu + 0.68 / VARIANTS, cv + 0.42 / VARIANTS, cv + 0.86 / VARIANTS];
            m.quad(`${b.s}-upper`, [out(mid + w, -0.35, y0), out(mid - w, -0.35, y0), out(mid - w, -0.35, y0 + h), out(mid + w, -0.35, y0 + h)], [u0, v0, u1, v0, u1, v1, u0, v1], tint);
            m.quad('slate', [out(mid - w, -0.35, y0), out(mid - w, -2, y0), out(mid - w, -2, y0 + h), out(mid - w, -0.35, y0 + h)], [0, 0, 1.6, 0, 1.6, h, 0, h], WHITE);
            m.quad('slate', [out(mid + w, -2, y0), out(mid + w, -0.35, y0), out(mid + w, -0.35, y0 + h), out(mid + w, -2, y0 + h)], [0, 0, 1.6, 0, 1.6, h, 0, h], WHITE);
            m.quad('zinc', [out(mid + w + 0.1, -0.2, y0 + h), out(mid - w - 0.1, -0.2, y0 + h), out(mid - w - 0.1, -2.6, y0 + h + 0.35), out(mid + w + 0.1, -2.6, y0 + h + 0.35)], [0, 0, 1.4, 0, 1.4, 2.4, 0, 2.4], WHITE);
          }
        }
      }
      // Chimney stacks stand on the walls between neighbours
      if (detailed && shared && b.m && len > 6 && random() < 0.55) {
        const p = out(len * (0.35 + random() * 0.3), -0.35, 0);
        const w = 1.4 + random() * 1.8;
        const baseY = b.y1;
        const h = top - baseY + 1.3;
        m.box('stone', p[0], baseY, p[2], 0.55, h, w, heading, blank);
        m.trim = true;
        for (let q = -w / 2 + 0.25; q < w / 2 - 0.1; q += 0.42) m.box('stone', p[0] + d[0] * q, baseY + h, p[2] + d[1] * q, 0.2, 0.55, 0.2, heading, _clayColor);
        m.trim = false;
      }
    });
  });

  const tiled = b.s === 'old' && random() < 0.4;
  for (const f of b.r) {
    const rings = f.map((r) => {
      const out: Point[] = [];
      for (let i = 0; i < r.length; i += 3) out.push([r[i], r[i + 1], r[i + 2]]);
      return out;
    });
    let minY = Infinity, maxY = -Infinity;
    for (let ri = 0; ri < rings.length; ri++) {
      for (let pi = 0; pi < rings[ri].length; pi++) {
        const y = rings[ri][pi][1];
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const pitched = maxY - minY > 0.3;
    const mat: CityMaterial = b.s === 'gothic' ? (pitched ? 'zinc' : 'stone') : tiled && pitched ? 'tiles' : pitched ? 'slate' : 'zinc';
    m.face(mat, rings, b.s === 'gothic' && pitched ? _gothicRoofColor : WHITE);
  }
}

function bridgeShape(b: Bridge, water: number) {
  const length = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
  const top = (t: number) => b.rise * Math.sin(Math.PI * t) ** 2 - 0.12;
  const bottom = water - 1;
  const pier = b.arches > 1 ? 3 : 0;
  const bay = (length - 6) / b.arches;
  const s = new THREE.Shape();
  s.moveTo(0, bottom);
  for (let k = 0; k < b.arches; k++) {
    const [x0, x1] = [3 + k * bay + pier / 2, 3 + (k + 1) * bay - pier / 2];
    const crownY = top((x0 + x1) / 2 / length) - 1.1;
    const spring = Math.max(water + 0.8, crownY - (x1 - x0) * 0.42);
    s.lineTo(x0, bottom);
    for (let i = 0; i <= 24; i++) {
      const a = Math.PI * (1 - i / 24);
      s.lineTo((x0 + x1) / 2 + (Math.cos(a) * (x1 - x0)) / 2, spring + Math.sin(a) * (crownY - spring));
    }
    s.lineTo(x1, bottom);
  }
  s.lineTo(length, bottom);
  for (let i = 0; i <= 30; i++) s.lineTo(length * (1 - i / 30), top(1 - i / 30));
  const g = new THREE.ExtrudeGeometry(s, { depth: b.width, bevelEnabled: false });
  const dir = new THREE.Vector3((b.b[0] - b.a[0]) / length, 0, (b.b[1] - b.a[1]) / length);
  const side = dir.clone().cross(UP);
  g.applyMatrix4(new THREE.Matrix4().makeBasis(dir, UP, side).setPosition(b.a[0] - (side.x * b.width) / 2, 0, b.a[1] - (side.z * b.width) / 2));
  const color = [...QUAY.toArray().map((v) => Math.round(v * 255)), 255];
  g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(g.attributes.position.count * 4).map((_, i) => color[i % 4]), 4, true));
  return g;
}

/** Upward part of a normal below which a slope is a wall */
const WALL = 0.62;
/** Grass holds on to steeper ground than that */
const CLIFF = 0.3;
const ROCK = new THREE.Color(0xc4b49a);

/** The furthest a building can stand and still throw its shadow into the shaded area: 170 m, and the length of a high-rise's shadow */
const CAST_SQ = 290 * 290;
const HANDHELD_CAST_SQ = 180 * 180;
/** Beyond this a moulding or the edge of a verge is thinner than a dot on the screen */
const TRIM_SQ = 500 * 500;
const HANDHELD_TRIM_SQ = 260 * 260;
/** Things further away than this cannot have been hit */
const HIT_SQ = 90 * 90;

function lathe(profile: number[][], segments = 10, indexed = false) {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments);
  return indexed ? g : g.toNonIndexed();
}

interface Fallen {
  crowd: Crowd;
  index: number;
  obstacle: Obstacle;
  home: THREE.Matrix4;
  /** Solid size, half, and weight once it is loose */
  half: THREE.Vector3;
  mass: number;
  /** Knocked off: what it does now, and how it stands to that */
  body?: Obstacle;
  base?: THREE.Matrix4;
}

/** Stands loose and is pushed about; `stirred` since the map was last reset */
interface Rolling { crowd: Crowd; index: number; home: THREE.Matrix4; base: THREE.Matrix4; stirred: boolean }
/** Things that can be knocked about, looked after only when the car is near */
interface Reach<T> extends Extent { all: T[]; awakened?: boolean }
interface Parked { x: number; z: number; obstacle: Obstacle; kind: Kind; /** Among those of its kind */ index: number }
/** Of parked cars, kg */
const MASS: Record<Kind, number> = { mini: 930, hatch: 1180, saloon: 1380, crossover: 1420, van: 1350 };

/** O(1) spatial hash for streetAt(x, z) — avoids linear scan over all map streets every frame */
class StreetIndex {
  private readonly cells = new Map<number, number[]>();
  private readonly ax: Float64Array;
  private readonly az: Float64Array;
  private readonly dx: Float64Array;
  private readonly dz: Float64Array;
  private readonly invLenSq: Float64Array;
  private readonly nameIdx: Int32Array;
  private readonly names: string[];
  private readonly inv = 1 / 64;

  constructor(streets: { n: string; p: number[] }[]) {
    let total = 0;
    for (let i = 0; i < streets.length; i++) total += Math.max(0, (streets[i].p.length >> 1) - 1);
    this.ax = new Float64Array(total);
    this.az = new Float64Array(total);
    this.dx = new Float64Array(total);
    this.dz = new Float64Array(total);
    this.invLenSq = new Float64Array(total);
    this.nameIdx = new Int32Array(total);
    this.names = streets.map((s) => s.n);
    let idx = 0;
    for (let s = 0; s < streets.length; s++) {
      const p = streets[s].p;
      for (let i = 2; i < p.length; i += 2) {
        const ax = p[i - 2], az = p[i - 1], bx = p[i], bz = p[i + 1];
        const ux = bx - ax, uz = bz - az;
        const l2 = ux * ux + uz * uz;
        this.ax[idx] = ax;
        this.az[idx] = az;
        this.dx[idx] = ux;
        this.dz[idx] = uz;
        this.invLenSq[idx] = l2 ? 1 / l2 : 0;
        this.nameIdx[idx] = s;
        const c0 = Math.floor((ax < bx ? ax : bx) * this.inv);
        const c1 = Math.floor((ax > bx ? ax : bx) * this.inv);
        const r0 = Math.floor((az < bz ? az : bz) * this.inv);
        const r1 = Math.floor((az > bz ? az : bz) * this.inv);
        for (let cx = c0; cx <= c1; cx++) {
          for (let cz = r0; cz <= r1; cz++) {
            const key = ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
            let bucket = this.cells.get(key);
            if (!bucket) this.cells.set(key, (bucket = []));
            bucket.push(idx);
          }
        }
        idx++;
      }
    }
  }

  at(x: number, z: number) {
    let best2 = 13 * 13;
    let name = '';
    const c0 = Math.floor((x - 13) * this.inv);
    const c1 = Math.floor((x + 13) * this.inv);
    const r0 = Math.floor((z - 13) * this.inv);
    const r1 = Math.floor((z + 13) * this.inv);
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const bucket = this.cells.get(((cx + 32768) << 16) | ((cz + 32768) & 0xffff));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const s = bucket[k];
          const ax = this.ax[s], az = this.az[s], ux = this.dx[s], uz = this.dz[s];
          const invL2 = this.invLenSq[s];
          let t = invL2 ? ((x - ax) * ux + (z - az) * uz) * invL2 : 0;
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const ex = x - ax - ux * t, ez = z - az - uz * t;
          const d2 = ex * ex + ez * ez;
          if (d2 < best2) {
            best2 = d2;
            name = this.names[this.nameIdx[s]];
          }
        }
      }
    }
    return name;
  }
}

/** The same outline with enough points near the ground to fold there */
const refined = (profile: number[][]) => profile.flatMap((p, i) => {
  if (!i) return [p];
  const q = profile[i - 1];
  const n = q[1] < 0.7 ? Math.ceil((p[1] - q[1]) / 0.06) : 1;
  return Array.from({ length: n }, (_, k) => [q[0] + ((p[0] - q[0]) * (k + 1)) / n, q[1] + ((p[1] - q[1]) * (k + 1)) / n]);
});
/** Corners shared again, for smooth shading after bending */
function finer(g: THREE.BufferGeometry) {
  g.deleteAttribute('normal');
  const joined = welded(g);
  joined.computeVertexNormals();
  return joined;
}

function finalizeInstanced(mesh: THREE.InstancedMesh) {
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  mesh.frustumCulled = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
}

function cityChart(map: CityMap): Chart {
  return {
    bounds: map.bounds,
    background: map.relief ? CHART.land : CHART.water,
    north: true,
    labels: map.labels,
    paint: (ctx) => {
      const fill = (rings: number[][], color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const ring of rings) {
          pairs(ring).forEach(([x, z], i) => (i ? ctx.lineTo(x, z) : ctx.moveTo(x, z)));
          ctx.closePath();
        }
        ctx.fill('evenodd');
      };
      const color: Partial<Record<CityMap['surfaces'][number]['k'], string>> = {
        asphalt: CHART.road, sett: CHART.road, fan: CHART.road, stream: CHART.water, river: CHART.water, chippings: CHART.road, cobble: CHART.road, grass: CHART.green, park: map.relief ? '#b08b5c' : CHART.green, gravel: '#b08b5c', earth: '#b08b5c', lower: '#24292f', plaza: '#363d45',
      };
      // Land first, streets after, so no seams show between the pieces
      for (const s of map.surfaces) if (!color[s.k]) fill(s.p, CHART.land);
      for (const s of map.surfaces) if (color[s.k]) fill(s.p, color[s.k]!);
      for (const b of map.buildings) if (b.solid) fill(b.p, ['gothic', 'church', 'hall'].includes(b.s) ? '#8a7748' : CHART.building);
    },
  };
}

/** What stands along the road on one map only is fetched along with that map */
async function sceneryOf(name: string) {
  const [rally, spa, data] = await Promise.all([
    isPortugalMap(name) ? import('./rallyScenery') : undefined,
    isSpaMap(name) ? import('./spaScenery') : undefined,
    isSpaMap(name) ? import('./spaSceneryData') : undefined,
  ]);
  return { rally, spa: spa && data && { ...spa, ...data } };
}

/** A town drawn from a map file: Île de la Cité, or one of the player's own. */
export class City implements World {
  readonly group = new THREE.Group();
  readonly ground: CityGround;
  readonly obstacles = new ObstacleSet();
  readonly breakage: Breakage;
  readonly start: World['start'];
  readonly shadowReach = 110;
  readonly haze: World['haze'];
  readonly credit: string;
  readonly chart: Chart;
  private readonly handheld = isHandheld();
  private readonly portugal: boolean;
  private readonly spa: boolean;
  private readonly rallyScenery?: RallyScenery;
  private readonly spaScenery?: SpaScenery;
  private readonly materials: Materials;
  private readonly extraMaterials: THREE.Material[] = [];
  private readonly extraGeometries: THREE.BufferGeometry[] = [];
  readonly water?: WaterBody;
  readonly trees?: Trees;
  readonly lines: PowerLines[] = [];
  private readonly casters: Caster[] = [];
  private readonly trims: (Caster & { seen?: number })[] = [];
  private readonly thin = new Thin();
  private readonly stones: Member[] = [];
  /** Where the car was when distances were last looked at */
  private readonly sorted = new THREE.Vector2(Infinity, Infinity);
  private readonly crowds: Crowd[] = [];
  private readonly cars = new Map<Kind, Crowd>();
  private readonly props: Reach<Fallen>[] = [];
  private readonly fragile: Fallen[] = [];
  private readonly falling = new Set<Fallen>();
  private readonly rolling = new Map<Obstacle, Rolling>();
  private readonly parks: Reach<Parked>[] = [];
  private readonly streetIndex: StreetIndex;

  // Reusable zero-GC scratch objects for update()
  private readonly _mat = new THREE.Matrix4();
  private readonly _turn = new THREE.Quaternion();
  private readonly _v1 = new THREE.Vector3();
  private readonly _one = new THREE.Vector3(1, 1, 1);

  static async open(file: Blob, name: string) {
    if (!isHandheld()) callThinner();
    const [map] = await Promise.all([readCity(file), loadLeaves(isSpaMap(name)), sceneryOf(name)]);
    // The name in the file counts, and is nearly always the same
    const own = map.name || name;
    return new City(map, own, await sceneryOf(own));
  }

  /** Colours of open ground, linear */
  private readonly blades: number[][];
  /** Quays at the foot of the walls, just above the water */
  private readonly low: number[][];

  private constructor(private readonly map: CityMap, readonly name: string, { rally, spa }: Awaited<ReturnType<typeof sceneryOf>>) {
    this.portugal = isPortugalMap(name);
    this.spa = isSpaMap(name);
    this.credit = map.credit;
    this.water = this.spa ? undefined : map.relief ? digSea(map) : { kind: 'river', level: map.level.water };
    this.low = map.surfaces.filter((s) => s.k === 'lower').flatMap((s) => s.p);
    this.ground = new CityGround(map);
    this.blades = (map.relief?.palette ?? []).map((c) => new THREE.Color(c).toArray());
    this.start = map.start;
    this.haze = this.handheld
      ? (this.spa ? [1100, 4200] : map.horizon ? [900, 3800] : [140, 850])
      : (this.spa ? [1800, 7800] : map.horizon ? [1500, 7500] : [180, 1250]);
    this.chart = cityChart(map);
    this.streetIndex = new StreetIndex(map.streets);
    this.materials = cityMaterials();
    const materials = this.materials;
    if (this.portugal) {
      // Match `field` polygonOffset so draped y = 0 rally dirt/asphalt tracks never z-fight at hillside edges
      HILL_LAYERS.forEach((key, layer) => {
        const mat = materials(key);
        mat.polygonOffset = true;
        // What lies over the others is a little nearer
        mat.polygonOffsetFactor = 2 - layer * 0.3;
        mat.polygonOffsetUnits = 12 - layer * 3;
        if (layer) raggedEdge(mat);
      });
    }
    const m = new Mesher();
    this.surfaces(m);
    this.verges(m);
    this.quays(m);
    if (this.ground.decks) this.spans(m, this.ground.decks);
    const traced = new Map<Building, Traced>();
    const [x0, z0, x1, z1] = map.bounds;
    for (const b of map.buildings) {
      const [x, z] = b.p[0];
      if (isVillage(b) && b.s === 'wall') traced.set(b, m.trace(() => addVillageBuilding(m, b, this.ground)));
      else if (isVillage(b)) addVillageBuilding(m, b, this.ground);
      else addBuilding(m, b as Building & { s: CityStyle }, x > x0 && x < x1 && z > z0 && z < z1, this.ground.terrain);
    }
    this.westFront(m);
    for (const line of map.hedge) this.hedge(m, line);
    this.markings(m);
    m.build(materials, this.group, map.bounds, this.casters, this.trims, this.thin);
    this.bridges(materials('stone'));

    if (map.backdrop?.length) this.buildBackdrop(map.backdrop);

    const garden = new Map<Building, Wall>();
    this.obstacles.items.push(...cityWalls(map, this.ground, garden));
    this.breakage = new Breakage(this.obstacles);
    this.group.add(this.breakage.group);
    for (const [b, wall] of garden) {
      const t = traced.get(b)!;
      this.breakage.wall(wall, { skin: materials(b.f ? `render:${b.f}` : 'rubble'), tint: new THREE.Color(b.c ?? '#ffffff') }, (on) => t.show(on));
    }
    this.furniture(materials);
    this.strew();
    this.parked();
    if (rally) {
      this.rallyScenery = new rally.RallyScenery({
        groundAt: (x, z) => this.ground.hump(x, z),
        addObstacle: (o) => { this.obstacles.items.push(o); },
        kindAt: (x, z) => this.ground.kindAt(x, z),
        obstacles: this.obstacles,
        events: this.breakage.events,
      });
      if (this.rallyScenery.lines) this.lines.push(this.rallyScenery.lines);
      this.group.add(this.rallyScenery.group);
      for (const f of this.rallyScenery.fixtures) this.fix(f);
    }
    if (spa) {
      const { terrain } = this.ground;
      this.spaScenery = new spa.SpaScenery({
        groundAt: (x, z) => this.ground.hump(x, z),
        normalAt: terrain
          ? (x, z) => {
              const gx = terrain.gradientX(x, z);
              const gz = terrain.gradientZ(x, z);
              const inv = 1 / Math.hypot(gx, 1, gz);
              return [-gx * inv, inv, -gz * inv];
            }
          : () => [0, 1, 0],
        addObstacle: (o) => { this.obstacles.items.push(o); },
        kindAt: (x, z) => this.ground.kindAt(x, z),
      });
      this.group.add(this.spaScenery.group);
      if (this.spaScenery.audience) this.crowds.push(this.spaScenery.audience);
      for (const { seen, casts, ...piece } of this.spaScenery.pieces) {
        if (casts) this.casters.push(piece);
        if (seen < Infinity) this.trims.push({ ...piece, seen });
      }
      for (const f of this.spaScenery.fixtures) this.fix(f);
    }
    this.trees = this.plant();

    // Initialize LOD and distance culling around start pose so frame 1 is already optimal
    this.updateLOD(map.start.x, map.start.z);
    if (!this.handheld) this.thin.start(map.start.x, map.start.z);
    // Everything stands on the ground beneath them
    if (spa) this.ground.lay(new Kerbs(spa.SPA_SCENERY_DATA.kerbs));
  }

  private surfaces(m: Mesher) {
    const { map, ground } = this;
    const { terrain, horizon, decks } = ground;
    const bare = decks && terrain ? new Terrain(terrain.relief, horizon) : terrain;
    if (terrain) {
      // Leave out what streets hide
      m.hills(terrain, (x, z) => ground.paved(x, z) && !decks?.covers(x, z), undefined, !this.spa && horizon ? { bounds: map.bounds, horizon } : undefined, this.portugal);
      if (horizon) {
        m.hills(horizon, (x, z) => terrain.covers(x, z), [terrain.x0, terrain.z0, terrain.x1, terrain.z1]);
        if (!this.water && !this.spa) m.sea(horizon, 4000);
      }
    }
    const levels: Partial<Record<CityMap['surfaces'][number]['k'], number>> = { asphalt: 0, sett: 0, fan: 0, stream: 0, river: 0, chippings: 0, cobble: 0, park: 0, gravel: 0, earth: 0, base: -0.06, backdrop: 0.05, lower: map.level.lowerQuay };
    for (const s of map.surfaces) {
      // The sea is no surface of the map any more, but a body of water
      if (s.k === 'stream' && this.water) continue;
      const y = levels[s.k] ?? KERB;
      const raised = (x: number, z: number) => (s.k === 'lower' || s.k === 'backdrop' ? y : y + ground.hump(x, z));
      if (terrain) m.drape(s.k === 'park' ? 'dirt' : s.k, s.p.map(pairs), s.under || s.k === 'stream' || s.k === 'river' ? bare! : terrain, y, WHITE);
      else m.face(s.k, s.p.map((r) => pairs(r).map(([x, z]): Point => [x, raised(x, z), z])), WHITE);
      if (s.k !== 'kerb') continue;
      for (const ring of s.p) {
        const corners = pairs(ring);
        corners.forEach((from, i) => {
          const to = corners[(i + 1) % corners.length];
          const p = terrain ? terrain.along(from, to) : [from, to];
          let left = Math.hypot(to[0] - from[0], to[1] - from[1]);
          for (let k = 1; k < p.length; k++) {
            const [a, c] = [p[k - 1], p[k]];
            const [ya, yc] = [raised(...a), raised(...c)];
            const next = left - Math.hypot(c[0] - a[0], c[1] - a[1]);
            m.band('kerb', [[a[0], ya - KERB, a[1]], [a[0], ya, a[1]], [c[0], yc - KERB, c[1]], [c[0], yc, c[1]]], [left, next], KERB, WHITE, k > 1);
            left = next;
          }
        });
      }
    }
  }

  /** Grass and grit creep over the edge of a road that has no kerb, so it is no ruled line */
  private verges(m: Mesher) {
    const { map, ground } = this;
    const { terrain } = ground;
    if (!terrain) return;
    const { relief } = terrain;
    const colors = relief.palette.map((c) => new THREE.Color(c));
    const tint = new THREE.Color();
    m.trim = true;
    for (const s of map.surfaces) if (!s.under && ['asphalt', 'chippings', 'gravel', 'earth', 'park', 'walk'].includes(s.k)) for (const flat of s.p) {
      const ring = pairs(flat);
      let run = 0;
      ring.forEach((a, i) => {
        let follows = false;
        const c = ring[(i + 1) % ring.length];
        const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
        if (l < 0.05) return;
        const n = [(c[1] - a[1]) / l, -(c[0] - a[0]) / l];
        const parts = Math.ceil(l / 1.6);
        for (let k = 0; k < parts; k++, run += l / parts) {
          const at = (t: number): Spot => [a[0] + ((c[0] - a[0]) * t) / parts, a[1] + ((c[1] - a[1]) * t) / parts];
          const [p, q, mid] = [at(k), at(k + 1), at(k + 0.5)];
          // Open country outside, the road inside
          if (ground.kindAt(mid[0] + n[0] * 0.4, mid[1] + n[1] * 0.4) !== 7 || ground.kindAt(mid[0] - n[0] * 0.5, mid[1] - n[1] * 0.5) >= 7 || ground.decks?.covers(...mid)) { follows = false; continue; }
          const node = Math.round((mid[1] + n[1] * 1.5 - relief.z0) / relief.step) * relief.columns + Math.round((mid[0] + n[0] * 1.5 - relief.x0) / relief.step);
          tint.copy(colors[relief.tints[node]] ?? WHITE);
          const dirtRoad = this.portugal && (s.k === 'park' || s.k === 'gravel' || s.k === 'earth');
          if (dirtRoad) {
            if (portugalHillMaterial(tint) === 'pineFloor') tint.copy(PINE_VERGE_TINT);
            else tint.lerp(WHITE, 0.48);
          }
          const lift = (s.k === 'asphalt' || s.k === 'chippings' || s.k === 'park' || s.k === 'gravel' || s.k === 'earth' ? 0 : KERB) + 0.018;
          const spot = (o: Spot, out: number): Point => { const [x, z] = [o[0] + n[0] * out, o[1] + n[1] * out]; return [x, terrain.at(x, z) + (out > 0 ? 0.03 : lift), z]; };
          m.band(dirtRoad ? 'dirtVerge' : 'verge', [spot(p, 0.12), spot(p, -0.55), spot(q, 0.12), spot(q, -0.55)], [run / 4, (run + l / parts) / 4], 1, tint, follows);
          follows = true;
          // Stones that wheels and rain have carried there, in heaps and gaps
          const [here, there] = [Math.round(mid[0] * 8), Math.round(mid[1] * 8)];
          const many = (dirtRoad ? 3.4 : 0.8) * chanceAt(mid[0], mid[1], 9, 31) ** 2;
          for (let c = 0; c < 4 && chance(here, there, 40 + c) < many - c; c++) {
            const draw = (of: number) => chance(here, there, 50 + c * 10 + of);
            const [x, z] = at(draw(0)).map((v, axis) => v + n[axis] * (0.05 + 1.1 * draw(1) ** 1.6));
            if (ground.kindAt(x, z) !== 7) continue;
            const size = (dirtRoad ? 0.035 : 0.02) * (1 + 2.4 * draw(2) ** 4);
            const lie = new THREE.Matrix4().makeRotationY(draw(3) * 6.283).scale(new THREE.Vector3(size * (0.8 + 0.7 * draw(4)), size * (0.5 + 0.4 * draw(5)), size));
            this.stones.push({ at: lie.setPosition(x, terrain.at(x, z) + size * 0.15, z), color: new THREE.Color(0x8a8175).lerp(tint, 0.15 + 0.3 * draw(6)).multiplyScalar(0.7 + 0.6 * draw(7)) });
          }
        }
      });
    }
    m.trim = false;
  }

  /** Small stones by the roadside, only drawn close to the car */
  private strew() {
    if (!this.stones.length) return;
    const geometry = new THREE.IcosahedronGeometry(1, 0);
    const { position } = geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      // The same corner of each face moves the same way
      const own = (k: number) => 0.78 + 0.44 * chance(Math.round(position.getX(i) * 50), Math.round(position.getY(i) * 50), Math.round(position.getZ(i) * 50) + k * 1000);
      position.setXYZ(i, position.getX(i) * own(1), position.getY(i) * own(2), position.getZ(i) * own(3));
    }
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ roughness: 0.95 });
    this.extraMaterials.push(material);
    const reach = this.handheld ? 26 : 48;
    this.crowd([{ upTo: reach, pieces: [{ geometry, material, tinted: true, name: 'verge-stones' }] }, { upTo: reach + 1, pieces: [] }], this.stones);
    this.stones.length = 0;
  }

  /** Decks over a valley: what carries them, and the parapets */
  private spans(m: Mesher, { all }: Decks) {
    for (const laid of all) {
      const { deck, half } = laid;
      const stone = deck.arches > 0;
      const mat: CityMaterial = stone ? 'rubble' : 'concrete';
      const line = outline(laid, (x, z) => this.ground.terrain!.bare(x, z));
      const at = (q: (typeof line)[number], o: number, y: number): Point => [q.at[0] + q.side[0] * o, y, q.at[1] + q.side[1] * o];
      const high = stone && !deck.rail ? 0.95 : 0.28;
      const rail = deck.rail ? new THREE.Color(deck.rail) : WHITE;
      for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1], line[i]];
        const [s, t] = [a.s, b.s];
        for (const o of [-1, 1]) {
          // Outer face from the arch up to the top of the parapet, its inner face and its top
          const [l, r] = o > 0 ? [b, a] : [a, b];
          const w = half * o;
          const n = (half - 0.34) * o;
          m.quad(mat, [at(l, w, l.low), at(r, w, r.low), at(r, w, r.top + high), at(l, w, l.top + high)], [l.s * -o, l.low, r.s * -o, r.low, r.s * -o, r.top + high, l.s * -o, l.top + high], WHITE);
          if (t - s < 0.01) continue;
          m.quad(mat, [at(r, n, r.top - 0.05), at(l, n, l.top - 0.05), at(l, n, l.top + high), at(r, n, r.top + high)], [r.s * o, 0, l.s * o, 0, l.s * o, high, r.s * o, high], WHITE);
          m.quad(stone ? 'stone' : mat, [at(l, w, l.top + high), at(r, w, r.top + high), at(r, n, r.top + high), at(l, n, l.top + high)], [l.s, 0, r.s, 0, r.s, 0.34, l.s, 0.34], stone ? QUAY : WHITE);
        }
        m.quad(mat, [at(a, half, a.low), at(b, half, b.low), at(b, -half, b.low), at(a, -half, a.low)], [0, s + a.low, 0, t + b.low, half * 2, t + b.low, half * 2, s + a.low], WHITE, 0.75);
      }
      if (stone && !deck.rail) continue;
      // Steel railing
      for (const q of laid.spans) {
        const heading = Math.atan2(q.dx, q.dz);
        const n = Math.max(1, Math.round(q.length / 2));
        const long = q.length / n;
        for (let k = 0; k < n; k++) for (const o of [-1, 1]) {
          const off = (half - 0.17) * o;
          const spot = (u: number) => [q.x + q.dx * u - q.dz * off, q.h0 + ((q.h1 - q.h0) * u) / q.length + high, q.z + q.dz * u + q.dx * off];
          const [p, e] = [spot(k * long), spot((k + 1) * long)];
          m.box('steel', p[0], p[1], p[2], 0.06, 0.8, 0.06, heading, rail);
          for (const y of [0.25, 0.5, 0.78]) m.box('steel', (p[0] + e[0]) / 2, (p[1] + e[1]) / 2 + y, (p[2] + e[2]) / 2, 0.045, 0.045, long + 0.02, heading, rail);
        }
      }
    }
  }

  /** All bridges of a square kilometre in one */
  private bridges(stone: THREE.Material) {
    const squares = new Map<string, THREE.BufferGeometry[]>();
    for (const b of this.map.bridges) {
      const key = `${Math.floor(b.a[0] / 640)}/${Math.floor(b.a[1] / 640)}`;
      squares.set(key, [...(squares.get(key) ?? []), bridgeShape(b, this.map.level.water)]);
    }
    for (const list of squares.values()) {
      const g = mergeGeometries(list)!;
      for (const part of list) part.dispose();
      g.computeBoundingBox();
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, stone);
      mesh.receiveShadow = mesh.castShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
      this.casters.push({ ...spread(g.boundingBox!), mesh });
    }
  }

  /** Quay walls, bridge sides and the stone parapets on top of them */
  private quays(m: Mesher) {
    const { map, ground } = this;
    const wall = (a: number[], c: number[], o: number, y0: number, ya: number, yc: number) => {
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const n = [(c[1] - a[1]) / l, -(c[0] - a[0]) / l];
      const p = (q: number[], y: number): Point => [q[0] + n[0] * o, y, q[1] + n[1] * o];
      m.quad('stone', [p(c, y0), p(a, y0), p(a, ya), p(c, yc)], [0, y0, l, y0, l, ya, 0, yc], QUAY);
    };
    const T = PARAPET.thickness;
    for (const e of map.edges) {
      const p = pairs(e.pts);
      for (let i = 1; i < p.length; i++) {
        const [a, c] = [p[i - 1], p[i]];
        const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
        if (l < 0.03) continue;
        const n = [(c[1] - a[1]) / l, -(c[0] - a[0]) / l];
        const [ya, yc] = [ground.hump(...a) + KERB, ground.hump(...c) + KERB];
        const high = PARAPET.height;
        wall(a, c, 0, e.bridge ? Math.min(ya, yc) - 1.1 : map.level.water - 1, ya + high, yc + high);
        const inner = (q: number[]): [number, number] => [q[0] - n[0] * T, q[1] - n[1] * T];
        wall(inner(c), inner(a), 0, Math.min(ya, yc) - 0.05, yc + high, ya + high);
        const [ia, ic] = [inner(a), inner(c)];
        m.quad('stone', [[c[0], yc + high, c[1]], [a[0], ya + high, a[1]], [ia[0], ya + high, ia[1]], [ic[0], yc + high, ic[1]]], [0, 0, l, 0, l, T, 0, T], QUAY);
      }
    }
    for (const e of map.lowerEdges) {
      const p = pairs(e);
      for (let i = 1; i < p.length; i++) if (Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]) > 0.03) wall(p[i - 1], p[i], 0, map.level.water - 1, map.level.lowerQuay, map.level.lowerQuay);
    }
  }

  /** A carved face in front of the cathedral's two towers */
  private westFront(m: Mesher) {
    const towers = this.map.buildings.filter((b) => b.s === 'gothic' && b.y0 === 0 && b.y1 === WEST_FRONT.height);
    if (towers.length !== 2) return;
    const corners = towers.flatMap((b) => pairs(b.p[0]));
    // South to north along the front, and outwards to the square (+X is west)
    const centre = (b: Building) => pairs(b.p[0]).reduce((s, q, _, all) => [s[0] + q[0] / all.length, s[1] + q[1] / all.length], [0, 0]);
    const [south, north] = towers.map(centre).sort((a, b) => a[1] - b[1]);
    const l = Math.hypot(north[0] - south[0], north[1] - south[1]);
    const d = [(north[0] - south[0]) / l, (north[1] - south[1]) / l];
    const n = [d[1], -d[0]];
    const along = corners.map((c) => c[0] * d[0] + c[1] * d[1]);
    const face = Math.max(...corners.map((c) => c[0] * n[0] + c[1] * n[1])) + 0.15;
    const [s0, s1] = [Math.min(...along), Math.max(...along)];
    const at = (s: number, o: number, y: number): Point => [d[0] * s + n[0] * o, y, d[1] * s + n[1] * o];
    const tint = new THREE.Color(TINTS.gothic[0]);
    const block = (from: number, to: number, y0: number, y1: number) => {
      const [a, b] = [s0 + (s1 - s0) * from, s0 + (s1 - s0) * to]; // seen from the square, north is on the left
      const [v0, v1, w, h] = [y0 / WEST_FRONT.height, y1 / WEST_FRONT.height, b - a, y1 - y0];
      m.quad('west-front', [at(b, face, y0), at(a, face, y0), at(a, face, y1), at(b, face, y1)], [1 - to, v0, 1 - from, v0, 1 - from, v1, 1 - to, v1], tint);
      m.quad('stone', [at(a, face, y0), at(a, face - 3, y0), at(a, face - 3, y1), at(a, face, y1)], [0, 0, 3, 0, 3, h, 0, h], tint);
      m.quad('stone', [at(b, face - 3, y0), at(b, face, y0), at(b, face, y1), at(b, face - 3, y1)], [0, 0, 3, 0, 3, h, 0, h], tint);
      m.quad('stone', [at(b, face, y1), at(a, face, y1), at(a, face - 3, y1), at(b, face - 3, y1)], [0, 0, w, 0, w, 3, 0, 3], tint);
    };
    block(0, 1, 0, WEST_FRONT.shoulder);
    block(0, 0.4, WEST_FRONT.shoulder, WEST_FRONT.height + 0.05);
    block(0.6, 1, WEST_FRONT.shoulder, WEST_FRONT.height + 0.05);
    const middle = at((s0 + s1) / 2, face - 1.5, 0);
    this.obstacles.items.push(solidBox(middle[0], middle[2], Math.atan2(d[0], d[1]), 1.5, (s1 - s0) / 2, 12));
  }

  /** Distant 3D backdrop scenery batched into 1–4 coarse frustum-culled vertex-colored meshes (0 shadows, <0.15 ms GPU) */
  private buildBackdrop(boxes: BackdropBox[]) {
    const groups = new Map<string, BackdropBox[]>();
    const inv = 1 / BACKDROP_CHUNK;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const key = `${Math.floor(b.x * inv)}/${Math.floor(b.z * inv)}`;
      let list = groups.get(key);
      if (!list) groups.set(key, (list = []));
      list.push(b);
    }
    const mat = enhanceBackdropMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.extraMaterials.push(mat);
    const col = new THREE.Color();
    const rCol = new THREE.Color();

    for (const list of groups.values()) {
      const n = list.length;
      const pos = new Float32Array(n * 20 * 3);
      const norm = new Int8Array(n * 20 * 4);
      const color = new Uint8Array(n * 20 * 4);
      const use32 = n * 20 > 65535;
      const idx = use32 ? new Uint32Array(n * 30) : new Uint16Array(n * 30);
      let vp = 0, vc = 0, vi = 0, vBase = 0;

      const pushQuad = (
        x0: number, y0: number, z0: number,
        x1: number, y1: number, z1: number,
        x2: number, y2: number, z2: number,
        x3: number, y3: number, z3: number,
        nx: number, ny: number, nz: number,
        rBot: number, gBot: number, bBot: number,
        rTop: number, gTop: number, bTop: number,
      ) => {
        const nxb = Math.round(nx * 127), nyb = Math.round(ny * 127), nzb = Math.round(nz * 127);
        pos[vp++] = x0; pos[vp++] = y0; pos[vp++] = z0;
        pos[vp++] = x1; pos[vp++] = y1; pos[vp++] = z1;
        pos[vp++] = x2; pos[vp++] = y2; pos[vp++] = z2;
        pos[vp++] = x3; pos[vp++] = y3; pos[vp++] = z3;
        for (let k = 0; k < 4; k++) {
          norm[vc] = nxb; norm[vc + 1] = nyb; norm[vc + 2] = nzb; norm[vc + 3] = 0;
          const isBot = k < 2;
          color[vc] = isBot ? rBot : rTop;
          color[vc + 1] = isBot ? gBot : gTop;
          color[vc + 2] = isBot ? bBot : bTop;
          color[vc + 3] = 255;
          vc += 4;
        }
        idx[vi++] = vBase; idx[vi++] = vBase + 1; idx[vi++] = vBase + 2;
        idx[vi++] = vBase; idx[vi++] = vBase + 2; idx[vi++] = vBase + 3;
        vBase += 4;
      };

      for (let i = 0; i < n; i++) {
        const b = list[i];
        col.set(b.c);
        rCol.set(b.r);
        const s = Math.sin(b.a), c = Math.cos(b.a);
        const hw = b.w * 0.5, hd = b.d * 0.5;
        const ux = c * hw, uz = -s * hw;
        const vx = s * hd, vz = c * hd;
        // 4 base corners in plan
        const ax = b.x - ux + vx, az = b.z - uz + vz; // (-1, +1)
        const bx = b.x + ux + vx, bz = b.z + uz + vz; // (+1, +1)
        const cx = b.x + ux - vx, cz = b.z + uz - vz; // (+1, -1)
        const dx = b.x - ux - vx, dz = b.z - uz - vz; // (-1, -1)
        const y0 = b.y0, y1 = b.y1;
        const wR = Math.round(col.r * 255), wG = Math.round(col.g * 255), wB = Math.round(col.b * 255);
        const bR = Math.round(wR * 0.84), bG = Math.round(wG * 0.84), bB = Math.round(wB * 0.84);
        const rR = Math.round(rCol.r * 255), rG = Math.round(rCol.g * 255), rB = Math.round(rCol.b * 255);

        // +d face (normal = (s, 0, c))
        pushQuad(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az, s, 0, c, bR, bG, bB, wR, wG, wB);
        // +w face (normal = (c, 0, -s))
        pushQuad(bx, y0, bz, cx, y0, cz, cx, y1, cz, bx, y1, bz, c, 0, -s, bR, bG, bB, wR, wG, wB);
        // -d face (normal = (-s, 0, -c))
        pushQuad(cx, y0, cz, dx, y0, dz, dx, y1, dz, cx, y1, cz, -s, 0, -c, bR, bG, bB, wR, wG, wB);
        // -w face (normal = (-c, 0, s))
        pushQuad(dx, y0, dz, ax, y0, az, ax, y1, az, dx, y1, dz, -c, 0, s, bR, bG, bB, wR, wG, wB);
        // roof (normal = (0, 1, 0))
        pushQuad(ax, y1, az, bx, y1, bz, cx, y1, cz, dx, y1, dz, 0, 1, 0, rR, rG, rB, rR, rG, rB);
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(norm, 4, true));
      geo.setAttribute('color', new THREE.BufferAttribute(color, 4, true));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private hedge(m: Mesher, line: number[]) {
    const p = pairs(line);
    const green = new THREE.Color(0.9, 1, 0.75);
    for (let i = 1; i < p.length; i++) {
      const [a, c] = [p[i - 1], p[i]];
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (l < 0.2) continue;
      const [x, z, heading] = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2, Math.atan2(c[0] - a[0], c[1] - a[1])];
      const { terrain } = this.ground;
      if (!terrain) {
        m.box('grass', x, KERB, z, 0.6, 0.8, l, heading, green);
        this.obstacles.items.push(solidBox(x, z, heading, 0.3, l / 2, 0.9, 0, 'leaf'));
        continue;
      }
      // Stepped down the slope, and taller: these stand round gardens
      const n = Math.ceil(l / 3);
      for (let k = 0; k < n; k++) {
        const [u, v] = [a[0] + ((c[0] - a[0]) * (k + 0.5)) / n, a[1] + ((c[1] - a[1]) * (k + 0.5)) / n];
        const low = terrain.at(u, v);
        m.box('hedge', u, low - 0.5, v, 0.8, 2.1, l / n + 0.02, heading, green);
        this.obstacles.items.push(solidBox(u, v, heading, 0.4, l / n / 2, 1.6, low, 'leaf'));
      }
    }
  }

  private markings(m: Mesher) {
    const { map, ground } = this;
    const marks: { x: number; z: number; heading: number; w: number; l: number }[] = [];
    for (const [x, z, heading, width] of map.crossings) {
      const n = Math.floor(width + 1);
      for (let i = 0; i <= n; i++) {
        const o = i - n / 2;
        marks.push({ x: x + Math.cos(heading) * o, z: z - Math.sin(heading) * o, heading, w: 0.5, l: 3 });
      }
    }
    for (const [x, z, heading] of map.dashes) marks.push({ x, z, heading, w: 0.12, l: 3 });
    const kept = marks.filter((k) => [-1, 1].every((s) => ground.kindAt(k.x + (Math.sin(k.heading) * k.l * s) / 2, k.z + (Math.cos(k.heading) * k.l * s) / 2) === 1));
    if (!kept.length) return;
    if (ground.terrain) {
      m.trim = true;
      for (let i = 0; i < kept.length; i++) {
        const k = kept[i];
        const s = Math.sin(k.heading) * k.l * 0.5, c = Math.cos(k.heading) * k.l * 0.5;
        const u = Math.cos(k.heading) * k.w * 0.5, v = -Math.sin(k.heading) * k.w * 0.5;
        m.drapeConvex('paint', [[k.x - s - u, k.z - c - v], [k.x - s + u, k.z - c + v], [k.x + s + u, k.z + c + v], [k.x + s - u, k.z + c - v]], ground.terrain, 0.012, WHITE);
      }
      m.trim = false;
      return;
    }
    // Spatially chunked frustum-culled markings for flat maps
    const paint = new THREE.MeshStandardMaterial(PAINT);
    paint.userData.retro = 1;
    const quad = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    quad.computeBoundingBox();
    quad.computeBoundingSphere();
    this.extraMaterials.push(paint);
    this.extraGeometries.push(quad);
    const chunks = new Map<string, typeof kept>();
    for (let i = 0; i < kept.length; i++) {
      const k = kept[i];
      const key = `${Math.floor(k.x * INV_PROP_CHUNK)}/${Math.floor(k.z * INV_PROP_CHUNK)}`;
      let list = chunks.get(key);
      if (!list) chunks.set(key, (list = []));
      list.push(k);
    }
    const q = new THREE.Quaternion();
    const f = new THREE.Vector3();
    const side = new THREE.Vector3();
    const up = new THREE.Vector3();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const mat = new THREE.Matrix4();
    const basis = new THREE.Matrix4();
    for (const list of chunks.values()) {
      const mesh = new THREE.InstancedMesh(quad, paint, list.length);
      for (let i = 0; i < list.length; i++) {
        const k = list[i];
        // Tilt with the bridge humps
        f.set(Math.sin(k.heading), 0, Math.cos(k.heading));
        const e = k.l * 0.5;
        f.y = (ground.hump(k.x + f.x * e, k.z + f.z * e) - ground.hump(k.x - f.x * e, k.z - f.z * e)) / k.l;
        side.crossVectors(UP, f).normalize();
        f.normalize();
        up.crossVectors(f, side);
        q.setFromRotationMatrix(basis.makeBasis(side, up, f));
        mesh.setMatrixAt(i, mat.compose(pos.set(k.x, ground.hump(k.x, k.z) + 0.012, k.z), q, scl.set(k.w, 1, k.l)));
      }
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      finalizeInstanced(mesh);
      this.group.add(mesh);
    }
  }

  private plant() {
    const { map, ground } = this;
    const spruces = this.spaScenery?.spruces ?? [];
    const gorse = this.rallyScenery?.gorse ?? [];
    if (!map.trees.length && !map.palms?.length && !spruces.length && !gorse.length) return undefined;
    const trunks = new Map(this.obstacles.items.filter((o) => !o.isBox).map((o) => [`${o.position.x}/${o.position.z}`, o]));
    const planted: Planted[] = map.trees.map(([x, y, z, height]) => ({
      x, z, y: y || KERB + ground.hump(x, z), height,
      obstacle: y || isShrub(height) ? undefined : trunks.get(`${x}/${z}`),
      soil: !ground.paved(x, z),
    }));
    for (const [x, z, height] of map.palms ?? []) planted.push({ x, z, height, palm: true, y: (ground.paved(x, z) ? KERB : 0) + ground.hump(x, z), obstacle: trunks.get(`${x}/${z}`), soil: !ground.paved(x, z) });
    for (const { x, y, z, height } of gorse) planted.push({ x, y, z, height, species: 'gorse', soil: true });
    const grown: Obstacle[] = [];
    const at = new THREE.Vector3(), way = new THREE.Vector3();
    for (const { x, y, z, height } of spruces) {
      // Not up against a wall, nor through another tree
      if ([0, 1, 2, 3, 4].some((k) => {
        at.set(x + (k ? 1.6 * Math.cos(k * 1.571) : 0), y + 1, z + (k ? 1.6 * Math.sin(k * 1.571) : 0));
        return this.obstacles.near(at, 0.8).some((o) => o.probe(at, way) > 0);
      }) || grown.some((o) => (o.position.x - x) ** 2 + (o.position.z - z) ** 2 < 2.6 ** 2)) continue;
      const obstacle = treeTrunk([x, 0, z, height], ground, 'spruce')!;
      grown.push(obstacle);
      planted.push({ x, y, z, height, species: 'spruce', obstacle, soil: !ground.paved(x, z) });
    }
    this.obstacles.items.push(...grown);
    const trees = new Trees(planted, this.obstacles, (x, z) => ground.hump(x, z), map.relief ? 5.2 : 3.8, this.portugal ? 'portugal' : 'default');
    this.group.add(trees.group);
    return trees;
  }

  /** Lamps, bollards, benches, railings and hoardings — spatially chunked and frustum-culled */
  private furniture(materials: Materials) {
    const { map, ground } = this;
    // Only the hoardings are among what the map's walls brought along
    const hoardings = this.obstacles.items.filter((o) => o instanceof Rail);
    const iron = new THREE.MeshStandardMaterial({ color: 0x20302a, roughness: 0.5, metalness: 0.4 });
    const lantern = new THREE.MeshStandardMaterial({ color: 0xf3ecd8, roughness: 0.25, transparent: true, opacity: 0.7 });
    const propMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65, metalness: 0.15 });
    const hoardingMat = new THREE.MeshStandardMaterial({ color: 0x9aa39c, roughness: 0.7 });
    this.extraMaterials.push(iron, lantern, propMat, hoardingMat);

    const place = (
      levels: Level[],
      at: number[][],
      make: (x: number, y: number, z: number, heading: number) => Obstacle,
      bent?: PostPart[],
      loose?: Fixture['loose'],
      lamps = false,
    ) => {
      const spots = at.map(([x, z, heading = 0]) => ({ x, y: ground.hump(x, z) + KERB, z, heading }));
      this.fix({ levels, bent, loose, lamps, homes: spots.map((s) => standing(s.x, s.y, s.z, s.heading)), obstacles: spots.map((s) => make(s.x, s.y, s.z, s.heading)) });
    };
    const box = (w: number, h: number, d: number, breakForce: number, matter: Matter) => (x: number, y: number, z: number, heading: number) =>
      new Obstacle({ kind: 'box', half: new THREE.Vector3(w / 2, h / 2, d / 2) }, new THREE.Vector3(x, y + h / 2, z), { heading, breakForce, matter });

    /** A metal post that buckles. `weight` in kg */
    const metal = (radius: number, height: number, strength: number, weight: number) => (x: number, y: number, z: number) =>
      new Post(radius, height, new THREE.Vector3(x, y, z), strength, weight);

    const column = [[0.2, 0], [0.2, 0.25], [0.13, 0.35], [0.11, 0.9], [0.14, 0.95], [0.06, 1.05], [0.045, 3.2], [0.09, 3.25], [0.05, 3.3], [0.14, 3.42]];
    const cap = lathe([[0.24, 3.95], [0.26, 3.98], [0.12, 4.12], [0.03, 4.25], [0, 4.32]], 6);
    const panes = (sides: number) => lathe([[0.14, 3.42], [0.23, 3.95]], sides, true);
    const plain = (post: number[][], hat: number[][], sides: number) => welded(mergeGeometries([lathe(post, sides), lathe(hat, sides)])!);
    const h = this.handheld;
    place([
      { upTo: h ? 30 : 45, pieces: [{ geometry: welded(mergeGeometries([lathe(column, 8), cap.clone()])!), material: iron, casts: true }, { geometry: panes(6), material: lantern }] },
      // From here a bend in the outline is less than a dot
      { upTo: h ? 130 : 200, pieces: [{ geometry: plain([[0.2, 0], [0.13, 0.35], [0.12, 0.93], [0.055, 1.05], [0.05, 3.25], [0.14, 3.42]], [[0.24, 3.95], [0.12, 4.12], [0, 4.32]], 6), material: iron, casts: true }, { geometry: panes(6), material: lantern }] },
      { upTo: h ? 480 : 900, pieces: [{ geometry: plain([[0.13, 0], [0.12, 0.93], [0.055, 1.05], [0.05, 3.3]], [[0.26, 3.95], [0, 4.32]], 4), material: iron, casts: true }, { geometry: panes(4), material: lantern }] },
    ], map.lamps, metal(0.16, 4.3, BREAK.lamp, 110), [
      { geometry: finer(lathe(refined(column), 12)), material: iron },
      { geometry: finer(cap.clone()), material: iron, hat: true },
      { geometry: panes(6), material: lantern, glass: true },
    ], undefined, true);

    if (map.wires?.length) {
      const pole = lathe([[0.15, -0.3], [0.09, 8.2], [0, 8.21]], 7);
      const around = pole.attributes.uv;
      for (let i = 0; i < around.count; i++) around.setY(i, around.getY(i) * 8);
      this.extraGeometries.push(pole);
      const lines = new PowerLines(map.wires.map(pairs).map((line) => line.map(([x, z], i) => {
        const [a, b] = i + 1 < line.length ? [line[i], line[i + 1]] : [line[Math.max(0, i - 1)], line[i]];
        return { x, y: ground.hump(x, z) + KERB, z, yaw: Math.atan2(b[0] - a[0], b[1] - a[1]) };
      })), {
        geometry: pole, material: materials('pole'), radius: 0.14, height: 8.2, grain: 8 / 8.5,
        arms: [[0.28, 7.8, 0], [0, 7.95, 0], [-0.28, 7.8, 0], [-0.12, 6.8, 0]],
        sag: (span) => (span * span) / 700 * 0.6,
        cable: { color: 0x14161a, opacity: 0.55 },
        seen: 700,
      }, this.obstacles, (x, z) => ground.hump(x, z), (o) => this.obstacles.items.push(o));
      this.lines.push(lines);
      this.group.add(lines.group);
    }

    // Merged vertex-colored bollard (1 draw call per chunk instead of 2)
    const stake = [[0.07, 0], [0.06, 0.1], [0.045, 0.14], [0.04, 0.92], [0.055, 0.94]];
    const post2 = colorGeo(lathe(stake, 8), 0x20302a);
    const knob = colorGeo(lathe([[0.03, 0.94], [0.06, 0.98], [0.06, 1.02], [0, 1.07]], 8), 0xe9e7df);
    const stub = [colorGeo(lathe([[0.07, 0], [0.045, 0.14], [0.042, 0.93]], 6), 0x20302a), colorGeo(lathe([[0.03, 0.94], [0.06, 1], [0, 1.07]], 6), 0xe9e7df)];
    place([
      { upTo: h ? 30 : 45, pieces: [{ geometry: welded(mergeGeometries([post2, knob])!), material: propMat }] },
      { upTo: h ? 240 : 420, pieces: [{ geometry: welded(mergeGeometries(stub)!), material: propMat }] },
    ], map.bollards, metal(0.12, 1.05, BREAK.bollard, 16), [
      { geometry: finer(mergeGeometries([colorGeo(lathe(refined(stake), 10), 0x20302a), knob.clone()])!), material: propMat },
    ]);

    // Merged vertex-colored bench (1 draw call per chunk instead of 2)
    const plank = (y: number, z: number, h: number, d: number) => colorGeo(openBox(1.9, h, d, 0, y, z), 0x2f4a38);
    const legs = [-0.75, 0.75].map((x) => colorGeo(openBox(0.06, 0.44, 0.45, x, 0.22, 0, 'top', 'bottom'), 0x20302a));
    const bench = welded(mergeGeometries([plank(0.45, -0.12, 0.04, 0.2), plank(0.45, 0.12, 0.04, 0.2), plank(0.78, -0.27, 0.22, 0.04), ...legs])!);
    place([{ upTo: h ? 260 : 450, pieces: [{ geometry: bench, material: propMat, casts: true }] }], map.benches.map((b, i) => [...b, (i * 1.7) % 3]), box(1.9, 0.85, 0.6, BREAK.bench, 'wood'), undefined, { half: new THREE.Vector3(0.95, 0.425, 0.3), mass: 60 });

    // Railings come in short panels that can be knocked down one at a time
    const panels: number[][] = [];
    const size = 2;
    for (const line of map.fence) {
      const p = pairs(line);
      for (let i = 1; i < p.length; i++) {
        const l = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        const heading = Math.atan2(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        for (let u = size / 2; u < l + size * 0.4; u += size) panels.push([p[i - 1][0] + Math.sin(heading) * u, p[i - 1][1] + Math.cos(heading) * u, heading]);
      }
    }
    if (panels.length) {
      const panel = new THREE.PlaneGeometry(size, 1.1).rotateY(Math.PI / 2).translate(0, 0.55, 0);
      panel.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, size, 1, 0, 0, size, 0], 2));
      place([
        { upTo: h ? 20 : 30, pieces: [{ geometry: railing(size), material: iron, casts: true }] },
        { upTo: h ? 60 : 90, pieces: [{ geometry: railingFar(size), material: iron, casts: true }] },
        { upTo: h ? 260 : 450, pieces: [{ geometry: panel, material: materials('fence') }] },
      ], panels, (x, y, z, heading) => new Rail(new THREE.Vector3(x, y, z), heading, size, 1.1, BREAK.fence, 35), [{ geometry: railing(size, true), material: iron }]);
    }

    if (map.hoardings.length) {
      // The panel, and the concrete feet that hold it up. It dents, but it is where the map ends, and stays there.
      const board = (pieces: number) => welded(mergeGeometries([new THREE.BoxGeometry(0.08, 2.1, 2.36, 1, pieces, pieces).translate(0, 1.05, 0), ...[-0.9, 0.9].map((z) => new THREE.BoxGeometry(0.4, 0.3, 0.5).translate(0, 0.15, z))])!);
      this.fix({
        levels: [{ upTo: 2500, pieces: [{ geometry: board(1), material: hoardingMat, casts: true }] }],
        homes: map.hoardings.map(([x, z, heading]) => standing(x, ground.hump(x, z), z, heading)),
        obstacles: hoardings,
        bent: [{ geometry: board(10), material: hoardingMat }],
      }, true);
    }
  }

  /** Put up things of one kind, and see to what becomes of them. @param solid their obstacles are on the map already */
  private fix({ levels, homes, colors, obstacles, bent, loose, lamps }: Fixture, solid = false) {
    if (!homes.length) return;
    for (const { material } of [...levels.flatMap((l) => l.pieces), ...(bent ?? [])]) if (!this.extraMaterials.includes(material)) this.extraMaterials.push(material);
    if (bent) this.extraGeometries.push(...bent.map((b) => b.geometry));
    const crowd = this.crowd(levels, homes.map((home, i) => ({ at: home.clone(), color: colors?.[i] })));
    const fragile: Fallen[] = [];
    obstacles.forEach((obstacle, index) => {
      if (!solid) this.obstacles.items.push(obstacle);
      const home = homes[index];
      const show = (on: boolean) => crowd.show(index, on);
      if (bent && obstacle instanceof Post) this.breakage.post(obstacle, bent, home, show, lamps ? index : -1);
      else if (bent && obstacle instanceof Rail) this.breakage.rail(obstacle, bent[0].geometry, bent[0].material, home, show);
      else if (obstacle.movable) this.rolling.set(obstacle, { crowd, index, home, base: this.within(obstacle, home), stirred: false });
      else if (loose) fragile.push({ crowd, index, obstacle, home, ...loose });
    });
    this.fragile.push(...fragile);
    this.props.push(...squares(fragile, (f) => f.obstacle.position, 2));
  }

  /** How a thing is placed as seen from its obstacle */
  private within(o: Obstacle, home: THREE.Matrix4) {
    return new THREE.Matrix4().compose(o.position, o.rotation, this._one).invert().multiply(home);
  }

  private crowd(...of: ConstructorParameters<typeof Crowd>) {
    const crowd = new Crowd(...of);
    this.crowds.push(crowd);
    this.group.add(crowd.group);
    return crowd;
  }

  private parked() {
    if (!this.map.cars.length) return;
    const coat = { roughness: 0.42, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.06 };
    const paint = mirrorStreet(new THREE.MeshPhysicalMaterial(coat));
    const whole = mirrorStreet(new THREE.MeshPhysicalMaterial({ ...coat, vertexColors: true }));
    const glass = smashable(mirrorStreet(new THREE.MeshStandardMaterial({ color: 0x0d1012, roughness: 0.06 })));
    // Rubber is dull, rims and lamps shine
    const trim = chainOnBeforeCompile(new THREE.MeshStandardMaterial({ vertexColors: true }), 'car-trim', (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix( 0.8, 0.22, smoothstep( 0.1, 0.35, max( vColor.r, vColor.g ) ) );');
    });
    this.extraMaterials.push(paint, whole, glass, trim);
    for (const mat of [paint, whole]) weathered(mat);
    // The body's shadow holds those of the glass and the wheels
    const close = (kind: Kind, upTo: number): Level => {
      const shape = parkedCar(kind, 2);
      return { upTo, pieces: [{ geometry: shape.paint, material: paint, casts: true, tinted: true }, { geometry: shape.glass, material: glass, marked: 'aSmashed' }, { geometry: shape.trim, material: trim }] };
    };
    const across = (kind: Kind, upTo: number): Level => {
      const shape = parkedCarAcross(kind);
      return { upTo, pieces: [{ geometry: shape.whole, material: whole, casts: true, tinted: true }, { geometry: shape.glass, material: glass, marked: 'aSmashed' }] };
    };
    // Mostly white, black and greys, as on any street
    const colors = [0xe9e9e6, 0xe9e9e6, 0x141517, 0x141517, 0x8c9196, 0x8c9196, 0x4a4e53, 0x4a4e53, 0xb9bcbe, 0x1f3560, 0x2f5d8c, 0x7a1717, 0xa8231c, 0x33473a, 0xb5a78c, 0xc46a1f].map((c) => new THREE.Color(c));
    const { terrain } = this.ground;
    /** The same car at the same place every time */
    const chance = (index: number, of: number) => {
      const s = Math.sin(index * 127.1 + of * 311.7) * 43758.5453;
      return s - Math.floor(s);
    };
    const members = new Map<Kind, Member[]>();
    const cars = this.map.cars.map(([x, z, heading], i): Parked => {
      const kind = kindOf(chance(i, 1));
      const up = new THREE.Vector3(0, 1, 0);
      if (terrain) up.set(-terrain.gradientX(x, z), 1, -terrain.gradientZ(x, z)).normalize();
      const half = halfSize(kind);
      const obstacle = new Obstacle({ kind: 'box', half }, new THREE.Vector3(x, this.ground.hump(x, z), z).addScaledVector(up, half.y), { heading, mass: MASS[kind], up });
      this.obstacles.items.push(obstacle);
      let same = members.get(kind);
      if (!same) members.set(kind, (same = []));
      const paintwork = colors[kind === 'van' && chance(i, 2) < 0.7 ? 0 : Math.floor(chance(i, 3) * colors.length)];
      // No two of the same shade, and from the shade follows how dusty a car is, see `weathered`
      const color = paintwork.clone().multiplyScalar(0.86 + 0.2 * chance(i, 4)).lerp(WARM, 0.05 * chance(i, 5));
      return { x, z, obstacle, kind, index: same.push({ at: this.carAt(obstacle).clone(), color }) - 1 };
    });
    const h = this.handheld;
    for (const [kind, same] of members) this.cars.set(kind, this.crowd([close(kind, h ? 14 : 22), across(kind, h ? 36 : 54),
      { upTo: h ? 90 : 150, pieces: [{ geometry: parkedCarFar(kind), material: whole, casts: true, tinted: true }] },
      { upTo: h ? 340 : 560, pieces: [{ geometry: parkedCarOutline(kind), material: whole, casts: true, tinted: true }] }], same));
    this.parks.push(...squares(cars, (c) => c, 2.5));
  }

  /** Where the picture of a parked car goes */
  private carAt(o: Obstacle) {
    return this._mat.makeRotationFromQuaternion(o.rotation).setPosition(this._v1.set(0, -o.hy, 0).applyQuaternion(o.rotation).add(o.position));
  }

  private updateLOD(px: number, pz: number) {
    this.sorted.set(px, pz);
    const castSq = this.handheld ? HANDHELD_CAST_SQ : CAST_SQ;
    const trimSq = this.handheld ? HANDHELD_TRIM_SQ : TRIM_SQ;
    for (let i = 0; i < this.casters.length; i++) {
      const c = this.casters[i];
      c.mesh.castShadow = distanceSq(px, pz, c) < castSq;
    }
    for (const t of this.trims) t.mesh.visible = distanceSq(px, pz, t) < (t.seen ? t.seen * t.seen * (trimSq / TRIM_SQ) : trimSq);
    this.thin.look(px, pz);
    for (const crowd of this.crowds) crowd.look(px, pz);
  }

  /** The map is open and on the screen */
  opened() {
    this.thin.shown = true;
    this.thin.start(this.sorted.x || 0, this.sorted.y || 0);
  }

  update(carPos: THREE.Vector3, carRot: THREE.Quaternion, carVel: THREE.Vector3, dt: number) {
    const px = carPos.x, pz = carPos.z;
    this.ground.decks?.follow(px, carPos.y, pz);
    // Two metres change nothing
    if ((px - this.sorted.x) ** 2 + (pz - this.sorted.y) ** 2 > 4) this.updateLOD(px, pz);
    if (!this.thin.settled) this.thin.look(px, pz);
    this.trees?.update(carPos, carVel, dt);
    this.rallyScenery?.update(dt, carPos, carRot, carVel);
    this.spaScenery?.update(dt);

    for (const park of this.parks) {
      if (!park.awakened && distanceSq(px, pz, park) > HIT_SQ) continue;
      for (const { obstacle, kind, index } of park.all) {
        const crowd = this.cars.get(kind)!;
        if (obstacle.jolt > 9000 && !crowd.marked(index)) {
          const side = this._v1.copy(carPos).sub(obstacle.position).applyQuaternion(this._turn.copy(obstacle.rotation).conjugate()).x;
          crowd.mark(index, 0.55 + 0.4 * THREE.MathUtils.clamp(side / 1.5, -1, 1));
          this.breakage.events.push({ kind: 'window', at: obstacle.position.clone().setY(obstacle.position.y + 0.5), v: obstacle.velocity, size: 0.9 });
        }
        if (!obstacle.awake) continue;
        park.awakened = true;
        crowd.move(index, this.carAt(obstacle));
      }
    }

    for (const near of this.props) {
      if (distanceSq(px, pz, near) > HIT_SQ) continue;
      for (const f of near.all) if (f.obstacle.broken && !f.body) this.knockOff(f);
    }

    if (this.rolling.size) for (const o of this.obstacles.moving) {
      const r = this.rolling.get(o);
      if (!r) continue;
      r.stirred = true;
      r.crowd.move(r.index, this._mat.compose(o.position, o.rotation, this._one).multiply(r.base));
    }

    this.breakage.update(dt);
    for (const l of this.lines) l.update(carPos, carRot, carVel, dt);

    if (this.falling.size > 0) {
      for (const f of this.falling) {
        const body = f.body!;
        if (!body.awake) continue;
        f.crowd.move(f.index, this._mat.compose(body.position, body.rotation, this._v1.set(1, 1, 1)).multiply(f.base!));
      }
    }
  }

  /** From now on it tumbles about, and the car, walls and other things feel it */
  private knockOff(f: Fallen) {
    const { obstacle: o } = f;
    f.body = loosened(o.position, 2 * Math.atan2(o.rotation.y, o.rotation.w), f.half, f.mass, o.broken!, o.matter);
    f.base = this.within(o, f.home);
    this.breakage.events.push({ kind: o.matter === 'wood' ? 'wood' : 'metal', at: o.position, v: o.broken!, size: Math.min(0.8, 0.3 + f.mass / 300) });
    this.obstacles.add(f.body);
    this.falling.add(f);
  }

  get stirring() {
    if (this.trees?.stirring || this.breakage.moving || (this.rolling.size > 0 && this.obstacles.moving.length > 0) || this.lines.some((l) => l.stirring)) return true;
    if (this.falling.size > 0) for (const f of this.falling) if (f.body!.awake) return true;
    return false;
  }

  get busy() { return this.map.cars.length > 0; }

  square(x: number, z: number) {
    const kind = this.ground.kindAt(x, z);
    return (kind >= 3 && kind <= 6 || (kind === 7 && !!this.ground.terrain)) && !this.covered(x, z);
  }

  readonly turf = (x: number, z: number, out: Turf) => {
    const { ground } = this;
    const kind = ground.kindAt(x, z);
    if (kind === 6) {
      // A lawn, kept short
      out.y = ground.heightAt(x, z);
      [out.r, out.g, out.b] = [0.085, 0.15, 0.035];
      out.tall = 0.085;
      return true;
    }
    const { terrain } = ground;
    if (kind !== 7 || !terrain) return false;
    const { relief } = terrain;
    const [i, j] = [Math.round((x - relief.x0) / relief.step), Math.round((z - relief.z0) / relief.step)];
    if (i < 0 || j < 0 || i >= relief.columns || j * relief.columns + i >= relief.tints.length) return false;
    const [r, g, b] = this.blades[relief.tints[j * relief.columns + i]];
    // Thick on green ground, straw here and there on dry ground, next to nothing on sand and rock
    const green = (2 * g - r - b) / (r + g + b), dry = (r - b) / (r + g + b);
    const chance = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1;
    if (chance > (r > 0.4 ? 0.012 : green > 0.22 ? 0.95 : dry > 0.2 && green > 0.05 ? 0.6 : 0.03) || this.covered(x, z)) return false;
    if (ground.decks?.covers(x, z)) return false;
    out.y = ground.heightAt(x, z);
    const straw = green > 0.22 ? 0.12 + 0.3 * ((chance * 7.7) % 1) : 0.75;
    out.r = r * 1.15 + straw * 0.13;
    out.g = g * 0.98 + straw * 0.075;
    out.b = b * 0.6;
    out.tall = green > 0.22 ? 0.3 + 0.16 * ((chance * 3.3) % 1) : 0.26;
    return true;
  };

  covered(x: number, z: number) {
    if (!this.water) return false;
    const { ground } = this;
    if (ground.terrain) return ground.hump(x, z) < this.water.level + 0.3;
    return ground.kindAt(x, z) === 0 && !this.low.some((ring) => insideRing(ring, x, z));
  }

  lost(at: THREE.Vector3) {
    // In the river a car floats for a while. The quay below the streets has no way back up.
    if (!this.ground.terrain && at.y < 0 && this.covered(at.x, at.z)) return false;
    return at.y < (this.ground.terrain ? this.ground.hump(at.x, at.z) : 0) - 4;
  }

  reset() {
    this.obstacles.reset();
    this.rallyScenery?.reset();
    this.trees?.reset();
    this.breakage.reset();
    for (const l of this.lines) l.reset();
    this.falling.clear();
    for (let i = 0; i < this.fragile.length; i++) {
      const f = this.fragile[i];
      if (!f.body) continue;
      f.body = f.base = undefined;
      f.crowd.move(f.index, f.home);
    }
    for (const r of this.rolling.values()) {
      if (!r.stirred) continue;
      r.stirred = false;
      r.crowd.move(r.index, r.home);
    }
    for (const park of this.parks) {
      for (const { kind, index } of park.all) this.cars.get(kind)!.mark(index, 0);
      if (!park.awakened) continue;
      park.awakened = false;
      for (const { obstacle, kind, index } of park.all) this.cars.get(kind)!.move(index, this.carAt(obstacle));
    }
  }

  get bales() {
    return this.rallyScenery?.bales ?? false;
  }

  get lamps() {
    return { at: this.map.lamps, tall: 3.72 };
  }

  get streets() {
    return this.map.streets;
  }

  open(x: number, z: number, country = false) {
    return country ? this.ground.kindAt(x, z) > 0 : this.ground.paved(x, z);
  }

  streetAt(x: number, z: number) {
    return this.streetIndex.at(x, z);
  }

  dispose() {
    this.thin.stop();
    this.trees?.dispose();
    this.breakage.dispose();
    for (const l of this.lines) l.dispose();
    this.rallyScenery?.dispose();
    this.spaScenery?.dispose();
    for (const crowd of this.crowds) crowd.dispose();
    const geos = new Set<THREE.BufferGeometry>(this.extraGeometries);
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry) geos.add(mesh.geometry);
    });
    for (const g of geos) g.dispose();
    for (const mat of this.extraMaterials) mat.dispose();
    this.materials.dispose();
  }
}
