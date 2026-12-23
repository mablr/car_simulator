import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Obstacle, ObstacleSet } from '../physics/obstacles';
import { createGlowTexture, DEFAULT_SUN_DIRECTION, enhanceBackdropMaterial } from '../render/shaders';
import { drawn } from '../render/texture';
import { readCity } from './cityFile';
import { type BackdropBox, BREAK, type Bridge, type Building, CityGround, type CityMap, cityWalls, isShrub, KERB, type MapAtmosphere, pairs, PARAPET, pointInRings, solidBox } from './cityGround';
import { BAY, cityMaterials, type CityMaterial, FLOOR, GROUND_FLOOR, LANCET, type Materials, PAINT, VARIANTS, WEST_FRONT } from './cityMaterials';
import { CHART, type Chart, type World } from './kit';

declare module './kit' {
  interface World {
    /** Optional map-authored default atmosphere ('night' | 'dusk') */
    readonly atmosphere?: MapAtmosphere;
    /** Live zero-allocation atmosphere intensity adjustment ('night' = Deep Night Cyberpunk, 'dusk' = Neon Dusk) */
    setAtmosphere?(mode: MapAtmosphere): void;
  }
}
import type { Spot, Terrain } from './relief';
import { addVillageBuilding, isVillage } from './village';

export type Point = [x: number, y: number, z: number];
const UP = new THREE.Vector3(0, 1, 0);

/** Spatial chunk side for static buildings and roads, m */
const CHUNK = 320;
const INV_CHUNK = 1 / CHUNK;
/** Spatial chunk side for instanced props and parked cars, m (balances draw calls vs culling) */
const PROP_CHUNK = 460;
const INV_PROP_CHUNK = 1 / PROP_CHUNK;
/** Spatial chunk side for flat-map instanced road markings, m */
const MARKING_CHUNK = 640;
const INV_MARKING_CHUNK = 1 / MARKING_CHUNK;
/** Coarser chunk side for distant 40 m horizon terrain, m (avoids ~93 tiny horizon draw calls) */
const HORIZON_CHUNK = 2400;
const INV_HORIZON_CHUNK = 1 / HORIZON_CHUNK;
/** Coarse chunk side for distant 3D backdrop scenery boxes, m (1–4 draw calls total) */
const BACKDROP_CHUNK = 3600;
/** Coarse chunk side for Night City neon rooftop strips & holographic billboards, m */
const NEON_CHUNK = 1024;
const INV_NEON_CHUNK = 1 / NEON_CHUNK;
/** Spatial chunk side for merged stone bridges on river maps, m */
const BRIDGE_CHUNK = 640;
const INV_BRIDGE_CHUNK = 1 / BRIDGE_CHUNK;

/** Zero-allocation squared distance from point (px, pz) to 2D AABB [minX, maxX] x [minZ, maxZ]. */
function distSqAABB(px: number, pz: number, minX: number, maxX: number, minZ: number, maxZ: number) {
  const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
  const dz = pz < minZ ? minZ - pz : pz > maxZ ? pz - maxZ : 0;
  return dx * dx + dz * dz;
}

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
  constructor(
    readonly material: CityMaterial,
    readonly cx: number,
    readonly cz: number,
    readonly isHorizon = false,
  ) {}

  get vertexCount() {
    return this.count;
  }

  /** Returns the corner's number */
  corner(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, tint: THREE.Color, shade = 1, paint = 255) {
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
    g.setAttribute('normal', new THREE.BufferAttribute(this.normal.slice(0, n * 4), 4, true));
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

  /** Directly pack multiple Parts into ONE BufferGeometry in a single allocation (avoids intermediate geometries). */
  static mergeGeometry(parts: Part[], tinted: boolean) {
    if (parts.length === 1) return parts[0].geometry(tinted);
    let totalV = 0;
    let totalI = 0;
    for (let i = 0; i < parts.length; i++) {
      totalV += parts[i].count;
      totalI += parts[i].idxCount;
    }
    const position = new Float32Array(totalV * 3);
    const normal = new Int8Array(totalV * 4);
    const uv = new Float32Array(totalV * 2);
    const color = tinted ? new Uint8Array(totalV * 4) : null;
    const index = totalV <= 65535 ? new Uint16Array(totalI) : new Uint32Array(totalI);
    let vOff = 0;
    let iOff = 0;
    for (let pi = 0; pi < parts.length; pi++) {
      const p = parts[pi];
      const n = p.count;
      const ic = p.idxCount;
      position.set(p.position.subarray(0, n * 3), vOff * 3);
      normal.set(p.normal.subarray(0, n * 4), vOff * 4);
      uv.set(p.uv.subarray(0, n * 2), vOff * 2);
      if (color) color.set(p.color.subarray(0, n * 4), vOff * 4);
      const srcIdx = p.idx;
      for (let k = 0; k < ic; k++) index[iOff + k] = srcIdx[k] + vOff;
      vOff += n;
      iOff += ic;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    if (color) g.setAttribute('color', new THREE.BufferAttribute(color, 4, true));
    g.setIndex(new THREE.BufferAttribute(index, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

/** Materials that never cast directional shadows (flat ground surfaces, railings, hedges, thin eave trims, rooftop HVAC pods). */
const NO_CAST_SHADOW_MATERIALS = new Set<CityMaterial>([
  'asphalt', 'sett', 'fan', 'walk', 'plaza', 'park', 'grass', 'lower', 'backdrop', 'base', 'kerb', 'field', 'stream', 'paint',
  'rail', 'hedge', 'wood', 'fence', 'rooftop',
]);

/** Dark underside / ornamental trim / high-altitude rooftop HVAC materials that skip shadow-map PCF lookups. */
const NO_RECEIVE_SHADOW_MATERIALS = new Set<CityMaterial>(['wood', 'rooftop']);

interface SpatialCluster {
  cx: number;
  cz: number;
  verts: number;
  parts: Part[];
}

/** Bottom-up 2x2 quadtree coalescing: merges small sibling chunks within each vertex budget while keeping dense chunks tight. */
function mergeSpatialParts(parts: Part[], budgets: readonly number[]): Part[][] {
  if (parts.length <= 1) return parts.length ? [parts] : [];
  // Re-base coordinates at (minCx, minCz) so maps centered on (0, 0) never stall on the origin axes
  let minCx = Infinity;
  let minCz = Infinity;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].cx < minCx) minCx = parts[i].cx;
    if (parts[i].cz < minCz) minCz = parts[i].cz;
  }
  let clusters: SpatialCluster[] = new Array(parts.length);
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    clusters[i] = { cx: p.cx - minCx, cz: p.cz - minCz, verts: p.vertexCount, parts: [p] };
  }
  for (let bi = 0; bi < budgets.length && clusters.length > 1; bi++) {
    const budget = budgets[bi];
    const buckets = new Map<string, SpatialCluster[]>();
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      const pcx = c.cx >> 1;
      const pcz = c.cz >> 1;
      const key = `${pcx}/${pcz}`;
      let list = buckets.get(key);
      if (!list) buckets.set(key, (list = []));
      list.push(c);
    }
    const next: SpatialCluster[] = [];
    for (const list of buckets.values()) {
      if (list.length === 1) {
        const only = list[0];
        only.cx = only.cx >> 1;
        only.cz = only.cz >> 1;
        next.push(only);
        continue;
      }
      // Pack smaller sibling chunks together first so one huge chunk never blocks 3 tiny ones from merging
      list.sort((a, b) => a.verts - b.verts);
      let acc: SpatialCluster | null = null;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        const pcx = c.cx >> 1;
        const pcz = c.cz >> 1;
        if (acc && acc.verts + c.verts <= budget) {
          acc.verts += c.verts;
          for (let k = 0; k < c.parts.length; k++) acc.parts.push(c.parts[k]);
        } else {
          acc = { cx: pcx, cz: pcz, verts: c.verts, parts: c.parts };
          next.push(acc);
        }
      }
    }
    clusters = next;
  }
  const out: Part[][] = new Array(clusters.length);
  for (let i = 0; i < clusters.length; i++) out[i] = clusters[i].parts;
  return out;
}

/** Collects triangles by material and by map square, so squares out of view are skipped. */
export class Mesher {
  private readonly parts = new Map<string, Part>();

  private part(material: CityMaterial, x: number, z: number, horizon = false) {
    const inv = horizon ? INV_HORIZON_CHUNK : INV_CHUNK;
    const cx = Math.floor(x * inv);
    const cz = Math.floor(z * inv);
    const key = horizon ? `h/${material}/${cx}/${cz}` : `${material}/${cx}/${cz}`;
    let p = this.parts.get(key);
    if (!p) this.parts.set(key, (p = new Part(material, cx, cz, horizon)));
    return p;
  }

  /** Corners anticlockwise as seen from outside, starting bottom left. `paint` picks the colour of shutters and doors. */
  quad(material: CityMaterial, corners: Point[], uv: number[], tint: THREE.Color, foot = 1, paint = 255) {
    const a = corners[0], b = corners[1], d = corners[3];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const invL = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    nx *= invL; ny *= invL; nz *= invL;
    const p = this.part(material, a[0], a[2]);
    // The lower two corners get a little grime and shade
    const i3 = p.corner(d[0], d[1], d[2], nx, ny, nz, uv[6], uv[7], tint, 1, paint);
    const c = corners[2];
    const i2 = p.corner(c[0], c[1], c[2], nx, ny, nz, uv[4], uv[5], tint, 1, paint);
    const i1 = p.corner(b[0], b[1], b[2], nx, ny, nz, uv[2], uv[3], tint, foot, paint);
    const i0 = p.corner(a[0], a[1], a[2], nx, ny, nz, uv[0], uv[1], tint, foot, paint);
    p.quadIdx(i0, i1, i2, i3);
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
    // Level faces share their corners; on slopes every triangle gets its own light
    const y0 = pts[0][1];
    let level = true;
    for (let i = 1; i < pts.length; i++) if (pts[i][1] !== y0) { level = false; break; }
    const shared = level ? new Int32Array(pts.length).fill(-1) : null;
    for (let ti = 0; ti < triangles.length; ti++) {
      const t = triangles[ti];
      const v0 = pts[t[0]], v1 = pts[t[1]], v2 = pts[t[2]];
      const ux = v1[0] - v0[0], uy = v1[1] - v0[1], uz = v1[2] - v0[2];
      const vx = v2[0] - v0[0], vy = v2[1] - v0[1], vz = v2[2] - v0[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const lenSq = nx * nx + ny * ny + nz * nz;
      if (lenSq < 1e-10) continue;
      let i0 = t[0], i1 = t[1], i2 = t[2];
      if (ny < 0) {
        const tmp = i1; i1 = i2; i2 = tmp;
        nx = -nx; ny = -ny; nz = -nz;
      }
      const invL = 1 / Math.sqrt(lenSq);
      nx *= invL; ny *= invL; nz *= invL;
      let ax: number, ay: number, az: number;
      if (ny > 0.999) {
        ax = 1; ay = 0; az = 0;
      } else {
        // UP x n = (nz, 0, -nx)
        const al = 1 / Math.hypot(nz, nx);
        ax = nz * al; ay = 0; az = -nx * al;
      }
      // up = n x along
      const bx = ny * az - nz * ay;
      const by = nz * ax - nx * az;
      const bz = nx * ay - ny * ax;
      const addV = (vi: number) => {
        if (shared && shared[vi] >= 0) return shared[vi];
        const q = pts[vi];
        const idx = p.corner(q[0], q[1], q[2], nx, ny, nz, q[0] * ax + q[1] * ay + q[2] * az, q[0] * bx + q[1] * by + q[2] * bz, tint);
        if (shared) shared[vi] = idx;
        return idx;
      };
      p.tri(addV(i0), addV(i1), addV(i2));
    }
  }

  /** Fast drape for an already-convex polygon (e.g. road markings), skipping ShapeUtils earcut */
  drapeConvex(material: CityMaterial, polygon: Spot[], terrain: Terrain, height: number, tint: THREE.Color) {
    const onRoad = height < KERB;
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
        : this.lay(part, piece[0][0], piece[0][1], terrain, height, tint);
      let prev = steep
        ? this.layWall(part, piece[1][0], piece[1][1], terrain, height, ROCK, tx, tz)
        : this.lay(part, piece[1][0], piece[1][1], terrain, height, tint);
      for (let i = 2; i < m; i++) {
        const curr = steep
          ? this.layWall(part, piece[i][0], piece[i][1], terrain, height, ROCK, tx, tz)
          : this.lay(part, piece[i][0], piece[i][1], terrain, height, tint);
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
              idx = this.lay(part, p0[0], p0[1], terrain, height, tint);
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

  private lay(part: Part, x: number, z: number, terrain: Terrain, height: number, tint: THREE.Color) {
    const gx = terrain.gradientX(x, z);
    const gz = terrain.gradientZ(x, z);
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
  private layGrid(part: Part, i: number, j: number, terrain: Terrain, tint: THREE.Color) {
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
    return part.corner(x, y, z, -gx * invL, invL, -gz * invL, x, -z, tint);
  }

  /** The hills themselves, except where `hidden` holds all over a triangle */
  hills(
    terrain: Terrain,
    hidden: (x: number, z: number) => boolean,
    hideBox?: [number, number, number, number],
    coastalSeam?: { bounds: [number, number, number, number]; horizon: Terrain },
  ) {
    const { x0, z0, step, columns, h } = terrain;
    const { tints, palette } = terrain.relief;
    const colors = palette.map((c) => new THREE.Color(c));
    const isHorizon = step >= 20;
    const corners = new Map<Part, Map<number, number>>();
    const hb0 = hideBox ? hideBox[0] : 0;
    const hb1 = hideBox ? hideBox[1] : 0;
    const hb2 = hideBox ? hideBox[2] : 0;
    const hb3 = hideBox ? hideBox[3] : 0;
    // Moonlit dark-slate granite cliff colour (#4e5666) for steep horizon morro cliffs
    const cliffR = 78, cliffG = 86, cliffB = 102;
    // Ocean-blue tint matching horizon ocean palette (#1f5378) to eliminate green sea-level border strips outside `bounds`
    const oceanColor = new THREE.Color(0x1f5378);
    let hCols = 0, hRows = 0, hX0 = 0, hZ0 = 0, hInvStep = 0;
    let hBluePalette: Uint8Array | null = null;
    let hTints: number[] | null = null;
    let cb0 = 0, cb1 = 0, cb2 = 0, cb3 = 0;
    if (coastalSeam && !isHorizon) {
      const hor = coastalSeam.horizon;
      hCols = hor.columns;
      hRows = hor.rows;
      hX0 = hor.x0;
      hZ0 = hor.z0;
      hInvStep = 1 / hor.step;
      hTints = hor.relief.tints;
      hBluePalette = new Uint8Array(hor.relief.palette.length);
      const tmp = new THREE.Color();
      for (let pi = 0; pi < hor.relief.palette.length; pi++) {
        tmp.set(hor.relief.palette[pi]);
        hBluePalette[pi] = tmp.b - Math.max(tmp.r, tmp.g * 0.85) > 0.04 ? 1 : 0;
      }
      [cb0, cb1, cb2, cb3] = coastalSeam.bounds;
    }
    const isSeaBorderVert = (vx: number, vz: number, vy: number, c: THREE.Color): boolean => {
      if (!hBluePalette || !hTints || vy > 0.14) return false;
      // Preserve sandy beach corners (red-dominant sand tint); only re-tint non-sand sea-level border strip outside bounds
      if (vx > cb0 + 3 && vx < cb2 - 3 && vz > cb1 + 3 && vz < cb3 - 3) return false;
      if (c.r - c.b > 0.14) return false;
      const hi = Math.max(0, Math.min(hCols - 1, Math.round((vx - hX0) * hInvStep)));
      const hj = Math.max(0, Math.min(hRows - 1, Math.round((vz - hZ0) * hInvStep)));
      return hBluePalette[hTints[hj * hCols + hi]] === 1;
    };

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
      if (step < 10 && ny < WALL) {
        // Too steep for earth: the retaining walls of the terraces
        const invHz = 1 / (Math.hypot(nx, nz) || 1);
        const part = this.part('rubble', mx, mz);
        const v0 = part.corner(a, h0, b, nx, ny, nz, (a * nz - b * nx) * invHz, h0, ROCK);
        const v1 = part.corner(c, h1, d, nx, ny, nz, (c * nz - d * nx) * invHz, h1, ROCK);
        const v2 = part.corner(e, h2, f, nx, ny, nz, (e * nz - f * nx) * invHz, h2, ROCK);
        part.tri(v0, v1, v2);
        return;
      }
      const part = this.part('field', mx, mz, isHorizon);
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
      if (v0 === undefined) {
        const c0 = colors[tints[k0]];
        known.set(k0, (v0 = this.layGrid(part, i0, j0, terrain, isSeaBorderVert(a, b, h0, c0) ? oceanColor : c0)));
      }
      let v1 = known.get(k1);
      if (v1 === undefined) {
        const c1 = colors[tints[k1]];
        known.set(k1, (v1 = this.layGrid(part, i1, j1, terrain, isSeaBorderVert(c, d, h1, c1) ? oceanColor : c1)));
      }
      let v2 = known.get(k2);
      if (v2 === undefined) {
        const c2 = colors[tints[k2]];
        known.set(k2, (v2 = this.layGrid(part, i2, j2, terrain, isSeaBorderVert(e, f, h2, c2) ? oceanColor : c2)));
      }
      part.tri(v0, v1, v2);
    });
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

  build(
    materials: Materials,
    group: THREE.Group,
    shadowBounds?: [number, number, number, number],
    shadowOut?: ShadowChunk[],
  ) {
    // Group parts by (material, isHorizon) so adaptive 2x2 merging collapses sparse/rare material draw calls
    const byMat = new Map<string, { material: CityMaterial; isHorizon: boolean; totalV: number; parts: Part[] }>();
    for (const p of this.parts.values()) {
      if (p.vertexCount === 0) continue;
      const key = p.isHorizon ? `h/${p.material}` : p.material;
      let entry = byMat.get(key);
      if (!entry) byMat.set(key, (entry = { material: p.material, isHorizon: p.isHorizon, totalV: 0, parts: [] }));
      entry.totalV += p.vertexCount;
      entry.parts.push(p);
    }

    for (const entry of byMat.values()) {
      const { material, isHorizon, totalV, parts } = entry;
      const mat = materials(material);
      const castsShadow = !isHorizon && !NO_CAST_SHADOW_MATERIALS.has(material);
      const budgets = isHorizon
        ? [16000, 16000]
        : castsShadow
          ? [6800, 5600, 4200]
          : totalV <= 70000
            ? [14000, 14000, 8000]
            : [13500];
      const merged = mergeSpatialParts(parts, budgets);

      for (let mi = 0; mi < merged.length; mi++) {
        const geo = Part.mergeGeometry(merged[mi], mat.vertexColors);
        const mesh = new THREE.Mesh(geo, mat);
        // Horizon terrain is distant 40 m outer scenery beyond fine terrain: always skip shadow PCF lookups
        let recv = !isHorizon && !NO_RECEIVE_SHADOW_MATERIALS.has(material);
        if (recv && shadowBounds && geo.boundingBox) {
          const bb = geo.boundingBox;
          const pad = 85;
          if (bb.max.x < shadowBounds[0] - pad || bb.min.x > shadowBounds[2] + pad || bb.max.z < shadowBounds[1] - pad || bb.min.z > shadowBounds[3] + pad) {
            recv = false;
          }
        }
        mesh.receiveShadow = recv;
        mesh.castShadow = castsShadow;
        mesh.frustumCulled = true;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        group.add(mesh);
        if (castsShadow && shadowOut && geo.boundingBox) {
          const bb = geo.boundingBox;
          shadowOut.push({ minX: bb.min.x, maxX: bb.max.x, minZ: bb.min.z, maxZ: bb.max.z, mesh });
        }
      }
    }
    this.parts.clear();
  }
}

const WHITE = new THREE.Color(1, 1, 1);
const QUAY = new THREE.Color(0x6e788a);
type CityStyle = 'haussmann' | 'old' | 'civic' | 'gothic';
/** Sleek cool-neutral Night City architectural tint multipliers preserving subtle building-to-building tone variation */
const TINTS: Record<CityStyle, number[]> = {
  haussmann: [0xd8e2f0, 0xcad6e8, 0xe0e4ee, 0xc8d8e6, 0xd4d0e2],
  old: [0xdce2ec, 0xccd4e2, 0xd4d0dc, 0xc6d0de, 0xd8dce4, 0xc8d4e0],
  civic: [0xdce6f4, 0xcfdce8],
  gothic: [0xc8d0de, 0xbec8d8],
};

/** Repeatable per-building randomness, so the city looks the same every time */
export function randomFrom(seed: number) {
  let s = (Math.abs(Math.floor(seed * 7919)) % 2147483646) + 1;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

const _lerpCyber = new THREE.Color(0xc4d0e4);
const _clayColor = new THREE.Color(0x5a4c50);
const _gothicRoofColor = new THREE.Color(0x687684);

function addBuilding(m: Mesher, b: Building & { s: CityStyle }, detailed: boolean, terrain?: Terrain) {
  const random = randomFrom(b.p[0][0] * 3.1 + b.p[0][1]);
  const tint = new THREE.Color(b.c && /^(#|[a-z]+$)/i.test(b.c) ? b.c : TINTS[b.s][Math.floor(random() * TINTS[b.s].length)]);
  if (b.c) tint.lerp(_lerpCyber, 0.62);
  const blank = tint.clone().multiplyScalar(0.82);
  let top = b.y1;
  for (let fi = 0; fi < b.r.length; fi++) {
    const r0 = b.r[fi][0];
    for (let k = 1; k < r0.length; k += 3) if (r0[k] > top) top = r0[k];
  }
  const shops = b.s === 'haussmann' ? random() < 0.85 : random() < 0.5;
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
        m.quad(mat, [[c[0], y0, c[1]], [a[0], y0, a[1]], [a[0], ya, a[1]], [c[0], yc, c[1]]], [...uv(0, y0), ...uv(1, y0), ...uv(1, ya), ...uv(0, yc)], color, y0 < 0.5 ? 0.8 : 1);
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
        for (let q = -w / 2 + 0.25; q < w / 2 - 0.1; q += 0.42) m.box('stone', p[0] + d[0] * q, baseY + h, p[2] + d[1] * q, 0.2, 0.55, 0.2, heading, _clayColor);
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

function buildBridgeGeometry(b: Bridge, water: number) {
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

/** Batch nearby stone bridges into coarse spatial chunks (cuts ~16 bridge draw calls -> 2-3 on river maps). */
function addBridges(bridges: Bridge[], water: number, material: THREE.Material, group: THREE.Group, shadowOut: ShadowChunk[]) {
  if (!bridges.length) return;
  const chunks = new Map<string, THREE.BufferGeometry[]>();
  for (let i = 0; i < bridges.length; i++) {
    const b = bridges[i];
    const mx = (b.a[0] + b.b[0]) * 0.5;
    const mz = (b.a[1] + b.b[1]) * 0.5;
    const key = `${Math.floor(mx * INV_BRIDGE_CHUNK)}/${Math.floor(mz * INV_BRIDGE_CHUNK)}`;
    let list = chunks.get(key);
    if (!list) chunks.set(key, (list = []));
    list.push(buildBridgeGeometry(b, water));
  }
  for (const list of chunks.values()) {
    const g = list.length === 1 ? list[0] : mergeGeometries(list)!;
    if (list.length > 1) for (let i = 0; i < list.length; i++) list[i].dispose();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, material);
    mesh.receiveShadow = mesh.castShadow = true;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    if (g.boundingBox) {
      const bb = g.boundingBox;
      shadowOut.push({ minX: bb.min.x, maxX: bb.max.x, minZ: bb.min.z, maxZ: bb.max.z, mesh });
    }
  }
}

/** Upward part of a normal below which a slope is a wall */
const WALL = 0.62;
const ROCK = new THREE.Color(0x8892a4);

/** Side of the squares trees are drawn in, m (300 m cuts grove draw calls ~3x while exact AABB culling stays crisp) */
const GROVE = 300;
const INV_GROVE = 1 / GROVE;
/** Exact AABB distance within which trees use full 64-card crowns */
const GROVE_NEAR_SQ = 160 * 160;
/** Exact AABB distance beyond which thin tree trunks are sub-pixel and hidden */
const GROVE_TRUNK_SQ = 280 * 280;
/** Base exact AABB distance beyond which far foliage crowns are hidden on ground (smoothly expands to 1100 m in flight) */
const GROVE_FAR_BASE = 650;
/** Base exact AABB distance within which parked cars are rendered on ground (smoothly expands to 540 m in flight) */
const CAR_VIS_BASE = 380;
/** Exact AABB distance within which parked car paint shells cast crisp directional shadows (> 72 m reach + 40 m lookahead) */
const CAR_SHADOW_SQ = 165 * 165;
/** Exact AABB distance from sun-shifted shadow focus within which solid building/bridge chunks cast shadows */
const BUILDING_SHADOW_SQ = 230 * 230;
/** Exact AABB distance within which dynamic prop/car collision state is polled each frame */
const ACTIVE_CHECK_SQ = 90 * 90;

/** Leaf cards spread through a ball of radius 1, lit as if it were solid */
function crown(cards: number, scale: number) {
  const position = new Float32Array(cards * 4 * 3);
  const normal = new Float32Array(cards * 4 * 3);
  const uv = new Float32Array(cards * 4 * 2);
  const index = new Uint16Array(cards * 12);
  const random = randomFrom(5);
  const centre = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  let vp = 0, vu = 0, vi = 0;
  for (let i = 0; i < cards; i++) {
    const y = 1 - (2 * (i + 0.5)) / cards;
    const a = i * 2.39996;
    const r = Math.sqrt(1 - y * y);
    centre.set(Math.cos(a) * r, y, Math.sin(a) * r).multiplyScalar(0.45 + 0.37 * random());
    e.set(random() * 6, random() * 6, random() * 6);
    q.setFromEuler(e);
    const size = (0.36 + random() * 0.14) * scale;
    const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let k = 0; k < 4; k++) {
      const u = corners[k][0], v = corners[k][1];
      p.set(u * size, v * size, 0).applyQuaternion(q).add(centre);
      n.copy(p).normalize();
      position[vp] = p.x;
      position[vp + 1] = p.y;
      position[vp + 2] = p.z;
      normal[vp] = n.x;
      normal[vp + 1] = n.y + 0.25;
      normal[vp + 2] = n.z;
      vp += 3;
      uv[vu] = (u + 1) * 0.5;
      uv[vu + 1] = (v + 1) * 0.5;
      vu += 2;
    }
    const o = i * 4;
    index[vi++] = o; index[vi++] = o + 1; index[vi++] = o + 2;
    index[vi++] = o; index[vi++] = o + 2; index[vi++] = o + 3;
    index[vi++] = o; index[vi++] = o + 2; index[vi++] = o + 1;
    index[vi++] = o; index[vi++] = o + 3; index[vi++] = o + 2;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

function lathe(profile: number[][], segments = 10, indexed = false) {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments);
  return indexed ? g : g.toNonIndexed();
}

/** Stamp a uniform RGB vertex color onto a geometry so multiple opaque sub-parts merge into 1 draw call */
function colorGeo(geo: THREE.BufferGeometry, hex: number) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const count = g.attributes.position.count;
  const col = new THREE.Color(hex);
  const r = Math.round(col.r * 255), gr = Math.round(col.g * 255), b = Math.round(col.b * 255);
  const colors = new Uint8Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    colors[o] = r;
    colors[o + 1] = gr;
    colors[o + 2] = b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
  return g;
}

/** Small hatchback, 4.1 m: paint, glass and merged vertex-colored trim (dark/lights/rear -> 3 draw calls instead of 5). */
function parkedCar() {
  const slab = (outline: number[][], width: number, bevel: number) => {
    const s = new THREE.Shape(outline.map(([z, y]) => new THREE.Vector2(z, y)));
    return new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1 })
      .translate(0, 0, -(width - bevel * 2) / 2)
      .rotateY(-Math.PI / 2);
  };
  const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z);
  const body = slab([[-1.95, 0.32], [-1.98, 0.7], [-1.9, 0.92], [0.85, 0.95], [1.75, 0.8], [1.95, 0.62], [1.95, 0.32]], 1.76, 0.07);
  const cabin = slab([[-1.82, 0.9], [-1.55, 1.36], [-0.1, 1.42], [0.95, 0.92]], 1.5, 0.06);
  const roof = slab([[-1.6, 1.38], [-1.5, 1.45], [-0.2, 1.5], [0.02, 1.44], [-0.1, 1.4]], 1.4, 0.04);
  const pillars = [-1, 1].flatMap((s) => [box(0.05, 0.5, 0.09, s * 0.77, 1.17, -0.62), box(0.05, 0.5, 0.2, s * 0.76, 1.15, -1.55)]);
  const wheels = [-1, 1].flatMap((s) => [-1.25, 1.27].map((z) => new THREE.CylinderGeometry(0.31, 0.31, 0.2, 8).toNonIndexed().rotateZ(Math.PI / 2).translate(s * 0.79, 0.31, z)));
  const dark = mergeGeometries([...wheels, box(1.7, 0.16, 3.7, 0, 0.27, 0), box(1.2, 0.14, 0.06, 0, 0.5, 2.0)])!;
  const lights = mergeGeometries([-1, 1].map((s) => box(0.38, 0.09, 0.08, s * 0.62, 0.72, 1.96)))!;
  const rear = box(1.56, 0.085, 0.06, 0, 0.78, -2.01);
  const out = {
    paint: mergeGeometries([body, roof, ...pillars])!,
    glass: mergeGeometries([cabin])!,
    trim: mergeGeometries([colorGeo(dark, 0x16181e), colorGeo(lights, 0x22c8e8), colorGeo(rear, 0xff1638)])!,
  };
  for (const g of Object.values(out)) {
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }
  return out;
}

interface Fallen {
  meshes: THREE.InstancedMesh[];
  index: number;
  obstacle: Obstacle;
  home: THREE.Matrix4;
  angle: number;
  rate: number;
  slid: THREE.Vector3;
  poolMesh?: THREE.InstancedMesh;
  poolIndex?: number;
  poolHome?: THREE.Matrix4;
}

interface ShadowChunk {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  mesh: THREE.Mesh;
}

interface Grove {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  trunk: THREE.InstancedMesh;
  near: THREE.InstancedMesh;
  far?: THREE.InstancedMesh;
}

interface PropChunk {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  meshMaxDistSq: number[];
  /** True for glowing boulevard lanterns & halos that smoothly expand visibility radius when flying high (> 25 m) */
  meshAltExpand: boolean[];
  meshes: THREE.InstancedMesh[];
  fragile: Fallen[];
}

interface CarChunk {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  meshes: THREE.InstancedMesh[];
  cars: { obstacle: Obstacle; index: number }[];
  awakened: boolean;
}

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

function finalizeInstanced(mesh: THREE.InstancedMesh, inflateRadius = 0) {
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  if (inflateRadius > 0 && mesh.boundingSphere) mesh.boundingSphere.radius += inflateRadius;
  mesh.frustumCulled = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
}

/** Curated Night City neon palette for rooftop edge trim & vertical corner accents */
const NEON_STRIP_PALETTE = [
  0x00f0ff, // electric cyan
  0x00f0ff,
  0x00f0ff,
  0xff2a78, // hot magenta
  0xff2a78,
  0xfcee0a, // cyber yellow
  0xfcee0a,
  0xa84cff, // electric violet
  0xff6a1a, // neon orange
];

/** 3-quad volumetric star centered on the lamp lantern (y = 3.68 m) for zero-CPU fake-bloom halos */
function createLampHaloGeometry() {
  const q1 = new THREE.PlaneGeometry(3.4, 3.4).translate(0, 3.68, 0);
  const q2 = new THREE.PlaneGeometry(3.4, 3.4).rotateY(Math.PI / 2).translate(0, 3.68, 0);
  const q3 = new THREE.PlaneGeometry(2.8, 2.8).rotateX(-Math.PI / 2).translate(0, 3.68, 0);
  const merged = mergeGeometries([q1, q2, q3])!;
  q1.dispose();
  q2.dispose();
  q3.dispose();
  return merged;
}

/**
 * Procedural 1024x512 Cyberpunk 2077 holographic billboard atlas: 8 crisp 512x128 vector panels
 * (2 columns x 4 rows) with scanlines, chamfered tech borders, vertical katakana accents & zero clip-art.
 */
function createBillboardAtlas() {
  const tex = drawn(1024, 512, (ctx) => {
    // Dark gunmetal background fills the 6px border around every cell (also sampled for steel stanchion legs)
    ctx.fillStyle = '#1a212e';
    ctx.fillRect(0, 0, 1024, 512);

    interface PanelSpec {
      title: string;
      sub: string;
      kana: string;
      bg0: string;
      bg1: string;
      primary: string;
      accent: string;
      glyph: (c: CanvasRenderingContext2D, x: number, y: number) => void;
    }

    const panels: PanelSpec[] = [
      {
        title: 'COPA // 2077',
        sub: 'RIO SECTOR 04  •  ATLÂNTICA LINK',
        kana: 'コパ',
        bg0: '#041224',
        bg1: '#0a2542',
        primary: '#00f0ff',
        accent: '#fcee0a',
        glyph: (c, x, y) => {
          // Stylized Calçadão wave ribbons in neon cyan + yellow
          c.strokeStyle = '#00f0ff';
          c.lineWidth = 4;
          for (let row = 0; row < 3; row++) {
            c.beginPath();
            for (let t = 0; t <= 64; t += 4) {
              const wy = y + 34 + row * 16 + Math.sin(t * 0.16 + row * 0.9) * 7;
              if (t === 0) c.moveTo(x + 22 + t, wy);
              else c.lineTo(x + 22 + t, wy);
            }
            c.stroke();
          }
          c.fillStyle = '#fcee0a';
          c.fillRect(x + 22, y + 84, 64, 6);
        },
      },
      {
        title: 'NEO-RIO',
        sub: 'COASTAL MEGAGRID  •  LIVE 24/7',
        kana: 'リオ',
        bg0: '#1c061b',
        bg1: '#300b2d',
        primary: '#ff2a78',
        accent: '#00f0ff',
        glyph: (c, x, y) => {
          // Geometric Sugarloaf neon triangle peaks
          c.strokeStyle = '#ff2a78';
          c.lineWidth = 3.5;
          c.beginPath();
          c.moveTo(x + 20, y + 88);
          c.lineTo(x + 48, y + 32);
          c.lineTo(x + 74, y + 88);
          c.closePath();
          c.stroke();
          c.strokeStyle = '#00f0ff';
          c.beginPath();
          c.moveTo(x + 54, y + 88);
          c.lineTo(x + 72, y + 48);
          c.lineTo(x + 92, y + 88);
          c.closePath();
          c.stroke();
        },
      },
      {
        title: 'KIRO-OPTICS',
        sub: 'MK.IX CYBERWARE  •  PRECISION VISION',
        kana: '光学',
        bg0: '#051522',
        bg1: '#0a2b3d',
        primary: '#18f4ff',
        accent: '#e8fcff',
        glyph: (c, x, y) => {
          const cx = x + 56, cy = y + 60;
          c.strokeStyle = '#18f4ff';
          c.lineWidth = 3.5;
          c.beginPath();
          c.arc(cx, cy, 28, 0, Math.PI * 2);
          c.stroke();
          c.strokeStyle = '#e8fcff';
          c.lineWidth = 2.5;
          c.beginPath();
          c.arc(cx, cy, 15, 0.4, Math.PI * 1.75);
          c.stroke();
          c.fillStyle = '#18f4ff';
          c.beginPath();
          c.arc(cx, cy, 6, 0, Math.PI * 2);
          c.fill();
          c.fillRect(cx - 36, cy - 1.5, 14, 3);
          c.fillRect(cx + 22, cy - 1.5, 14, 3);
        },
      },
      {
        title: 'V-TECH MOTORS',
        sub: 'QUADRA TURBO  •  NIGHT CITY SPEC',
        kana: '速',
        bg0: '#171306',
        bg1: '#2a2208',
        primary: '#fcee0a',
        accent: '#ff2248',
        glyph: (c, x, y) => {
          // Sharp racing speed chevrons
          for (let k = 0; k < 3; k++) {
            c.fillStyle = k === 2 ? '#ff2248' : '#fcee0a';
            const ox = x + 22 + k * 20;
            c.beginPath();
            c.moveTo(ox, y + 88);
            c.lineTo(ox + 16, y + 32);
            c.lineTo(ox + 28, y + 32);
            c.lineTo(ox + 12, y + 88);
            c.closePath();
            c.fill();
          }
        },
      },
      {
        title: 'NIGHT BEACH',
        sub: 'QUIOSQUE 24H  •  SYNTH LOUNGE',
        kana: '浜辺',
        bg0: '#160822',
        bg1: '#2c1028',
        primary: '#ff6a1a',
        accent: '#ff2a9d',
        glyph: (c, x, y) => {
          // Retro-futuristic striped neon horizon sun
          const cx = x + 56, cy = y + 58, r = 28;
          c.save();
          c.beginPath();
          c.arc(cx, cy, r, 0, Math.PI * 2);
          c.clip();
          const grad = c.createLinearGradient(cx, cy - r, cx, cy + r);
          grad.addColorStop(0, '#fcee0a');
          grad.addColorStop(0.5, '#ff6a1a');
          grad.addColorStop(1, '#ff2a9d');
          c.fillStyle = grad;
          c.fillRect(cx - r, cy - r, r * 2, r * 2);
          c.fillStyle = '#160822';
          for (let s = 4; s < r; s += 8) c.fillRect(cx - r, cy + s, r * 2, 3.2);
          c.restore();
        },
      },
      {
        title: 'SYNTH-CORP',
        sub: 'BIOTECH // NEURAL SYSTEMS',
        kana: '生体',
        bg0: '#0f0722',
        bg1: '#221044',
        primary: '#b44cff',
        accent: '#00f0ff',
        glyph: (c, x, y) => {
          const cx = x + 56, cy = y + 60;
          const hex = (rad: number, stroke: string) => {
            c.strokeStyle = stroke;
            c.lineWidth = 3;
            c.beginPath();
            for (let i = 0; i < 6; i++) {
              const a = (i / 6) * Math.PI * 2 - Math.PI / 6;
              const px = cx + Math.cos(a) * rad, py = cy + Math.sin(a) * rad;
              if (i === 0) c.moveTo(px, py);
              else c.lineTo(px, py);
            }
            c.closePath();
            c.stroke();
          };
          hex(28, '#b44cff');
          hex(15, '#00f0ff');
        },
      },
      {
        title: 'CYBER-DECK',
        sub: 'NETRUN OS 9.4  •  ICE BREAKER',
        kana: '電脳',
        bg0: '#041a15',
        bg1: '#083228',
        primary: '#00ff9d',
        accent: '#00e8ff',
        glyph: (c, x, y) => {
          // Equalizer / neural telemetry bar matrix
          const bars = [26, 48, 36, 56, 30, 44, 22];
          for (let i = 0; i < bars.length; i++) {
            c.fillStyle = i % 2 === 0 ? '#00ff9d' : '#00e8ff';
            c.fillRect(x + 20 + i * 10, y + 88 - bars[i], 7, bars[i]);
          }
        },
      },
      {
        title: 'HYPER-GRID',
        sub: 'POWER SECTOR  •  HIGH VOLTAGE',
        kana: '電力',
        bg0: '#180d05',
        bg1: '#2e1908',
        primary: '#ffae1a',
        accent: '#00f0ff',
        glyph: (c, x, y) => {
          // Crisp geometric power bolt frame
          c.strokeStyle = '#ffae1a';
          c.lineWidth = 3.5;
          c.strokeRect(x + 26, y + 30, 56, 58);
          c.fillStyle = '#00f0ff';
          c.beginPath();
          c.moveTo(x + 60, y + 34);
          c.lineTo(x + 42, y + 61);
          c.lineTo(x + 54, y + 61);
          c.lineTo(x + 48, y + 84);
          c.lineTo(x + 68, y + 55);
          c.lineTo(x + 56, y + 55);
          c.closePath();
          c.fill();
        },
      },
    ];

    panels.forEach((spec, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const px = col * 512;
      const py = row * 128;
      const pad = 6;
      const w = 512 - pad * 2;
      const h = 128 - pad * 2;
      const x0 = px + pad;
      const y0 = py + pad;

      // Rich dark glowing backdrop gradient
      const bg = ctx.createLinearGradient(x0, y0, x0 + w, y0 + h);
      bg.addColorStop(0, spec.bg0);
      bg.addColorStop(1, spec.bg1);
      ctx.fillStyle = bg;
      ctx.fillRect(x0, y0, w, h);

      // Subtle right-side color glow wash
      const glow = ctx.createRadialGradient(x0 + w * 0.72, y0 + h * 0.5, 10, x0 + w * 0.72, y0 + h * 0.5, 220);
      glow.addColorStop(0, `${spec.primary}38`);
      glow.addColorStop(1, '#00000000');
      ctx.fillStyle = glow;
      ctx.fillRect(x0, y0, w, h);

      // Crisp chamfered double neon frame
      ctx.strokeStyle = spec.primary;
      ctx.lineWidth = 3.5;
      ctx.strokeRect(x0 + 3, y0 + 3, w - 6, h - 6);
      ctx.fillStyle = spec.accent;
      ctx.fillRect(x0 + 3, y0 + 3, 14, h - 6);
      ctx.fillRect(x0 + w - 10, y0 + 3, 7, 28);
      ctx.fillRect(x0 + w - 10, y0 + h - 31, 7, 28);

      // Vector emblem on left
      spec.glyph(ctx, x0 + 6, y0);

      // Bold Cyberpunk main headline
      ctx.save();
      ctx.fillStyle = spec.primary;
      ctx.font = '900 44px "Arial Black", "Helvetica Neue", Arial, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = spec.primary;
      ctx.shadowBlur = 10;
      ctx.fillText(spec.title, x0 + 114, y0 + 52, 326);
      ctx.shadowBlur = 0;

      // Crisp high-contrast white/accent inner core pass for razor readability
      ctx.fillStyle = '#f2fcff';
      ctx.font = '900 44px "Arial Black", "Helvetica Neue", Arial, sans-serif';
      ctx.globalAlpha = 0.28;
      ctx.fillText(spec.title, x0 + 114, y0 + 52, 326);
      ctx.globalAlpha = 1;

      // Sub-header technical strip
      ctx.fillStyle = spec.accent;
      ctx.font = '700 14px "Courier New", monospace';
      ctx.fillText(spec.sub, x0 + 116, y0 + 91, 326);

      // Vertical katakana / cyber barcode column on right
      ctx.fillStyle = spec.accent;
      ctx.font = '700 22px sans-serif';
      ctx.textAlign = 'center';
      for (let k = 0; k < spec.kana.length; k++) {
        ctx.fillText(spec.kana[k], x0 + w - 34, y0 + 36 + k * 28);
      }
      // Micro tech bar ticks
      ctx.fillStyle = spec.primary;
      for (let b = 0; b < 5; b++) {
        ctx.fillRect(x0 + w - 48, y0 + 82 + b * 5, 28 - (b % 2) * 10, 2.5);
      }
      ctx.restore();

      // Subtle holographic scanlines across the panel
      ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
      for (let sy = y0 + 4; sy < y0 + h - 4; sy += 4) {
        ctx.fillRect(x0 + 4, sy, w - 8, 1.5);
      }
    });
  }, 8);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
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
        asphalt: CHART.road, sett: CHART.road, fan: CHART.road, stream: CHART.water, grass: CHART.green, park: map.relief ? '#b08b5c' : CHART.green, lower: '#24292f', plaza: '#363d45',
      };
      // Land first, streets after, so no seams show between the pieces
      for (const s of map.surfaces) if (!color[s.k]) fill(s.p, CHART.land);
      for (const s of map.surfaces) if (color[s.k]) fill(s.p, color[s.k]!);
      for (const b of map.buildings) if (b.solid) fill(b.p, ['gothic', 'church', 'hall'].includes(b.s) ? '#8a7748' : CHART.building);
    },
  };
}

/** A town drawn from a map file: Île de la Cité, or one of the player's own. */
export class City implements World {
  readonly group = new THREE.Group();
  readonly ground: CityGround;
  readonly obstacles = new ObstacleSet();
  readonly start: World['start'];
  readonly shadowReach = 72;
  readonly haze: World['haze'];
  readonly credit: string;
  readonly atmosphere?: MapAtmosphere;
  readonly chart: Chart;
  private readonly materials: Materials;
  private readonly extraMaterials: THREE.Material[] = [];
  private readonly extraGeometries: THREE.BufferGeometry[] = [];
  private readonly extraTextures: THREE.Texture[] = [];
  private readonly water?: THREE.MeshStandardMaterial;
  private lampHaloMat?: THREE.MeshBasicMaterial;
  private lampPoolMat?: THREE.MeshBasicMaterial;
  private neonStripMat?: THREE.MeshBasicMaterial;
  private billboardMat?: THREE.MeshBasicMaterial;
  private backdropGlowMat?: THREE.MeshBasicMaterial;
  private paintMarkMat?: THREE.MeshStandardMaterial;
  /** Solid building/bridge chunks whose castShadow is toggled strictly within directional shadow reach */
  private readonly shadowChunks: ShadowChunk[] = [];
  /** Trees by map square: near ones use 64-card crowns, mid use 10-card crowns, far are hidden */
  private readonly groves: Grove[] = [];
  private readonly propChunks: PropChunk[] = [];
  private readonly fragile: Fallen[] = [];
  private readonly falling = new Set<Fallen>();
  private readonly carChunks: CarChunk[] = [];
  private readonly streetIndex: StreetIndex;
  private readonly rooftopBeacons: { x: number; y: number; z: number; hex: number }[] = [];
  private readonly rooftopHelipads: { cx: number; cz: number; y: number; half: number; hex: number }[] = [];
  private lastLodX = NaN;
  private lastLodY = NaN;
  private lastLodZ = NaN;

  // Reusable zero-GC scratch objects for update()
  private readonly _mat = new THREE.Matrix4();
  private readonly _rot = new THREE.Matrix4();
  private readonly _v1 = new THREE.Vector3();
  private readonly _v2 = new THREE.Vector3();
  private readonly _v3 = new THREE.Vector3();

  static async open(file: Blob, name: string) {
    const map = await readCity(file);
    return new City(map, map.name || name);
  }

  private constructor(private readonly map: CityMap, readonly name: string) {
    this.credit = map.credit;
    this.atmosphere = map.atmosphere;
    this.ground = new CityGround(map);
    this.start = map.start;
    this.haze = map.horizon ? [1500, 7500] : [260, 1950];
    this.chart = cityChart(map);
    this.streetIndex = new StreetIndex(map.streets);
    this.materials = cityMaterials();
    const materials = this.materials;
    const m = new Mesher();
    this.surfaces(m);
    this.quays(m);
    const [x0, z0, x1, z1] = map.bounds;
    for (const b of map.buildings) {
      const [x, z] = b.p[0];
      if (isVillage(b)) addVillageBuilding(m, b, this.ground);
      else addBuilding(m, b as Building & { s: CityStyle }, x > x0 && x < x1 && z > z0 && z < z1, this.ground.terrain);
    }
    this.addRooftopArchitecture(m);
    this.westFront(m);
    for (const line of map.hedge) this.hedge(m, line);
    this.markings(m);
    m.build(materials, this.group, map.bounds, this.shadowChunks);
    addBridges(map.bridges, map.level.water, materials('stone'), this.group, this.shadowChunks);

    if (!map.relief) {
      // Expanded 11x11 km water plane with proportional normalMap repeat so wave scale stays 1:1 from 0 to 250 m altitude
      this.water = materials('water');
      const riverGeo = new THREE.PlaneGeometry(11000, 11000).rotateX(-Math.PI / 2).translate(0, map.level.water, 0);
      riverGeo.computeBoundingBox();
      riverGeo.computeBoundingSphere();
      const river = new THREE.Mesh(riverGeo, this.water);
      this.water.normalMap!.repeat.set(582, 582);
      river.receiveShadow = true;
      river.matrixAutoUpdate = false;
      river.updateMatrix();
      this.group.add(river);
      if (!map.horizon) this.addFlatCitySkirt(materials('backdrop'));
    } else if (map.horizon) {
      this.addHorizonOceanSkirt(materials('stream'));
    }

    if (map.backdrop?.length) this.buildBackdrop(map.backdrop);

    this.buildCyberNeon();
    this.obstacles.items.push(...cityWalls(map, this.ground));
    this.trees(materials('leaves'));
    this.furniture(materials);
    this.parked();

    // Initialize LOD and distance culling around start pose so frame 1 is already optimal
    this.updateLOD(map.start.x, 0, map.start.z);
  }

  /**
   * Batched 3D rooftop mechanical penthouses, louvered AC chillers, aviation beacon masts & helipad deck sites
   * on wide flat-roofed solid towers (merged into zero-shadow `'rooftop'` Mesher chunks -> 0-1 draw call, 0 shadow tris).
   */
  private addRooftopArchitecture(m: Mesher) {
    const { map } = this;
    if (!map.buildings.length) return;
    const pentTint = new THREE.Color(0xc2cce0);
    const chillerTint = new THREE.Color(0x98a4bc);
    const mastTint = new THREE.Color(0x6c7890);

    interface HelipadCandidate {
      cx: number;
      cz: number;
      y: number;
      half: number;
      score: number;
      hex: number;
    }
    const helipadCandidates: HelipadCandidate[] = [];
    const { start, labels } = map;

    const boxFitsInside = (
      px: number, pz: number, hw: number, hd: number, cosH: number, sinH: number,
      rings: readonly Float64Array[],
    ): boolean => {
      if (!pointInRings(px, pz, rings)) return false;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const cx = px + cosH * sx * hw + sinH * sz * hd;
          const cz = pz - sinH * sx * hw + cosH * sz * hd;
          if (!pointInRings(cx, cz, rings)) return false;
        }
      }
      return true;
    };

    const probeFracs: readonly [number, number][] = [
      [0.5, 0.5],
      [0.32, 0.34],
      [0.68, 0.34],
      [0.32, 0.66],
      [0.68, 0.66],
    ];

    let beaconCount = 0;

    for (let bi = 0; bi < map.buildings.length; bi++) {
      const b = map.buildings[bi];
      if (!b.solid || b.s === 'gothic' || b.s === 'church' || b.s === 'wall' || b.s === 'shed') continue;
      const h = b.y1 - b.y0;
      if (h <= 20 || !b.r.length) continue;

      // Pick the widest flat roof face on this building
      let bestFace: number[][] | null = null;
      let bestSpan = 0;
      let fMinX = 0, fMaxX = 0, fMinZ = 0, fMaxZ = 0, roofY = b.y1;
      for (let fi = 0; fi < b.r.length; fi++) {
        const face = b.r[fi];
        const outer = face[0];
        if (!outer || outer.length < 9) continue;
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        let minY = Infinity, maxY = -Infinity;
        for (let k = 0; k < outer.length; k += 3) {
          const rx = outer[k], ry = outer[k + 1], rz = outer[k + 2];
          if (rx < minX) minX = rx;
          if (rx > maxX) maxX = rx;
          if (rz < minZ) minZ = rz;
          if (rz > maxZ) maxZ = rz;
          if (ry < minY) minY = ry;
          if (ry > maxY) maxY = ry;
        }
        if (maxY - minY > 0.45) continue;
        const span = Math.min(maxX - minX, maxZ - minZ);
        if (span > bestSpan) {
          bestSpan = span;
          bestFace = face;
          fMinX = minX; fMaxX = maxX; fMinZ = minZ; fMaxZ = maxZ;
          roofY = maxY;
        }
      }
      if (!bestFace || bestSpan < 10) continue;

      const rng = randomFrom(fMinX * 2.7 + fMinZ * 5.3 + bi * 0.41);
      const keepProb = h > 38 ? 0.72 : 0.48;
      if (rng() > keepProb) continue;

      // Extract flat 2D rings (including courtyard holes) for strict inside-roof verification
      const rings2d: Float64Array[] = new Array(bestFace.length);
      for (let ri = 0; ri < bestFace.length; ri++) {
        const src = bestFace[ri];
        const nPts = (src.length / 3) | 0;
        const arr = new Float64Array(nPts * 2);
        for (let k = 0; k < nPts; k++) {
          arr[k * 2] = src[k * 3];
          arr[k * 2 + 1] = src[k * 3 + 2];
        }
        rings2d[ri] = arr;
      }

      // Align mechanical penthouse with the roof's longest outer edge for crisp architecture
      const r0 = rings2d[0];
      let longestSq = 0;
      let heading = 0;
      for (let k = 0; k < r0.length; k += 2) {
        const nk = k + 2 < r0.length ? k + 2 : 0;
        const edx = r0[nk] - r0[k];
        const edz = r0[nk + 1] - r0[k + 1];
        const l2 = edx * edx + edz * edz;
        if (l2 > longestSq) {
          longestSq = l2;
          heading = Math.atan2(edx, edz);
        }
      }
      const cosH = Math.cos(heading);
      const sinH = Math.sin(heading);

      const spanX = fMaxX - fMinX;
      const spanZ = fMaxZ - fMinZ;
      const pw = Math.min(6.2, Math.max(2.8, bestSpan * 0.24));
      const pd = Math.min(5.0, Math.max(2.4, bestSpan * 0.20));
      const ph = 2.0 + rng() * 1.45;
      const margin = 1.25;

      // On very wide towers (>= 18 m), offset penthouse slightly to one wing so open roof deck stays landable!
      const startProbe = bestSpan >= 18 ? 1 : 0;
      let px = 0, pz = 0, placed = false;
      for (let pi = 0; pi < probeFracs.length; pi++) {
        const [fx, fz] = probeFracs[(pi + startProbe) % probeFracs.length];
        const tx = fMinX + spanX * fx;
        const tz = fMinZ + spanZ * fz;
        if (boxFitsInside(tx, tz, pw * 0.5 + margin, pd * 0.5 + margin, cosH, sinH, rings2d)) {
          px = tx;
          pz = tz;
          placed = true;
          break;
        }
      }
      if (!placed) continue;

      // 1) Crisp rooftop mechanical penthouse / elevator bulkhead
      m.box('rooftop', px, roofY - 0.15, pz, pw, ph + 0.15, pd, heading, pentTint);

      // 2) Companion louvered AC chiller pod tucked alongside penthouse on spacious towers
      if (bestSpan >= 14) {
        const cw = Math.min(3.2, pw * 0.62);
        const cd = Math.min(2.6, pd * 0.58);
        const ch = 1.15 + rng() * 0.55;
        const off = (pw + cw) * 0.5 + 0.85;
        for (const side of [1, -1]) {
          const cx = px + cosH * side * off;
          const cz = pz - sinH * side * off;
          if (boxFitsInside(cx, cz, cw * 0.5 + 0.9, cd * 0.5 + 0.9, cosH, sinH, rings2d)) {
            m.box('rooftop', cx, roofY - 0.1, cz, cw, ch + 0.1, cd, heading, chillerTint);
            break;
          }
        }
      }

      // 3) Subtle glowing crimson-red / cyber-cyan aviation obstruction beacon atop the tallest skyscrapers (> 38 m)
      if (h > 38 && beaconCount < 240 && (h > 50 || rng() < 0.36)) {
        const mastH = 2.0 + rng() * 1.4;
        const bx = px + cosH * (pw * 0.25);
        const bz = pz - sinH * (pw * 0.25);
        m.box('rooftop', bx, roofY + ph - 0.1, bz, 0.18, mastH + 0.1, 0.18, heading, mastTint);
        const hex = rng() < 0.72 ? 0xff1e38 : 0x00f4ff; // authentic aviation crimson + occasional cyber-cyan spire
        this.rooftopBeacons.push({ x: bx, y: roofY + ph + mastH, z: bz, hex });
        beaconCount++;
      }

      // 4) Collect open rooftop helipad landing zone candidates on iconic wide towers (>= 20 m span)
      if (bestSpan >= 20) {
        const padHalf = 4.6;
        for (let pi = probeFracs.length - 1; pi >= 0; pi--) {
          const [fx, fz] = probeFracs[pi];
          const hx = fMinX + spanX * fx;
          const hz = fMinZ + spanZ * fz;
          // Ensure pad does not overlap our mechanical penthouse
          if (Math.hypot(hx - px, hz - pz) < padHalf + Math.max(pw, pd) * 0.5 + 1.4) continue;
          if (!boxFitsInside(hx, hz, padHalf + 1.0, padHalf + 1.0, 1, 0, rings2d)) continue;
          const dStart = Math.hypot(hx - start.x, hz - start.z);
          let labelScore = 0;
          for (let li = 0; li < labels.length; li++) {
            const dl = Math.hypot(hx - labels[li].x, hz - labels[li].z);
            if (dl < 160) labelScore = Math.max(labelScore, (1 - dl / 160) * 65);
          }
          helipadCandidates.push({
            cx: hx,
            cz: hz,
            y: roofY + 0.06,
            half: padHalf,
            score: bestSpan + Math.min(h, 60) * 0.6 + labelScore + (dStart < 550 ? (1 - dStart / 550) * 55 : 0),
            hex: helipadCandidates.length % 3 === 0 ? 0xfcee0a : 0x00f4ff,
          });
          break;
        }
      }
    }

    // Keep up to 14 well-spaced glowing rooftop cyber-helipads (min 90 m apart, rendered in stripChunks -> 0 draw calls)
    helipadCandidates.sort((a, b) => b.score - a.score);
    const minPadSepSq = 90 * 90;
    for (let i = 0; i < helipadCandidates.length && this.rooftopHelipads.length < 14; i++) {
      const c = helipadCandidates[i];
      let ok = true;
      for (let j = 0; j < this.rooftopHelipads.length; j++) {
        const o = this.rooftopHelipads[j];
        const dx = c.cx - o.cx, dz = c.cz - o.cz;
        if (dx * dx + dz * dz < minPadSepSq) { ok = false; break; }
      }
      if (ok) this.rooftopHelipads.push({ cx: c.cx, cz: c.cz, y: c.y, half: c.half, hex: c.hex });
    }
  }

  /**
   * Single low-poly circular outer nocturnal city-glow skirt ring for flat maps without horizon terrain
   * (e.g. Paris Île de la Cité), eliminating sharp square world borders from 180-250 m altitude (1 draw call, 0 shadows).
   */
  private addFlatCitySkirt(mat: THREE.Material) {
    let backdropExtent = 0;
    for (let i = 0; i < this.map.surfaces.length; i++) {
      const s = this.map.surfaces[i];
      if (s.k !== 'backdrop') continue;
      for (let ri = 0; ri < s.p.length; ri++) {
        const ring = s.p[ri];
        for (let k = 0; k < ring.length; k += 2) {
          const ax = Math.abs(ring[k]);
          const az = Math.abs(ring[k + 1]);
          if (ax > backdropExtent) backdropExtent = ax;
          if (az > backdropExtent) backdropExtent = az;
        }
      }
    }
    const [x0, z0, x1, z1] = this.map.bounds;
    const boundR = Math.max(Math.hypot(x0, z0), Math.hypot(x1, z0), Math.hypot(x0, z1), Math.hypot(x1, z1));
    const innerR = backdropExtent >= 1200 ? Math.max(1200, backdropExtent - 45) : Math.max(1200, boundR + 180);
    const outerR = 5600;
    const ringGeo = new THREE.RingGeometry(innerR, outerR, 64).rotateX(-Math.PI / 2).translate(0, -0.06, 0);
    // World-space UVs so the noise map matches `backdrop` seamlessly across the boundary
    const pos = ringGeo.attributes.position;
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uv[i * 2] = pos.getX(i);
      uv[i * 2 + 1] = -pos.getZ(i);
    }
    ringGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    ringGeo.computeBoundingBox();
    ringGeo.computeBoundingSphere();
    const skirt = new THREE.Mesh(ringGeo, mat);
    skirt.castShadow = false;
    skirt.receiveShadow = false;
    skirt.frustumCulled = true;
    skirt.matrixAutoUpdate = false;
    skirt.updateMatrix();
    this.group.add(skirt);
  }

  /**
   * Single 8-triangle hollow outer ocean ring extending from the horizon terrain boundary (~5 km) out to 9.6 km
   * at y = -0.15 m so flying 250 m above Copacabana has unbroken Atlantic Ocean out to the midnight sky with
   * zero z-fighting against Copacabana Beach sand (1 draw call, 0 shadows).
   */
  private addHorizonOceanSkirt(mat: THREE.Material) {
    const hor = this.ground.horizon;
    if (!hor) return;
    // Detect coastal ocean perimeter vertices (blue-dominant palette entries) & compute exact waterline elevation
    const { heights, tints, palette } = hor.relief;
    const isBlue = new Uint8Array(palette.length);
    const tmpCol = new THREE.Color();
    for (let pi = 0; pi < palette.length; pi++) {
      tmpCol.set(palette[pi]);
      isBlue[pi] = tmpCol.b - Math.max(tmpCol.r, tmpCol.g * 0.85) > 0.04 ? 1 : 0;
    }
    const seaHeights: number[] = [];
    const cols = hor.columns;
    const rows = hor.rows;
    const check = (k: number) => {
      if (isBlue[tints[k]] === 1 && heights[k] <= 1.0) seaHeights.push(heights[k]);
    };
    for (let i = 0; i < cols; i++) {
      check(i);
      check((rows - 1) * cols + i);
    }
    for (let j = 1; j < rows - 1; j++) {
      check(j * cols);
      check(j * cols + cols - 1);
    }
    if (seaHeights.length < 20) return;
    seaHeights.sort((a, b) => a - b);
    const oceanY = seaHeights[seaHeights.length >> 1];

    const ix0 = hor.x0 + 25;
    const iz0 = hor.z0 + 25;
    const ix1 = hor.x1 - 25;
    const iz1 = hor.z1 - 25;
    const ox0 = hor.x0 - 4600;
    const oz0 = hor.z0 - 4600;
    const ox1 = hor.x1 + 4600;
    const oz1 = hor.z1 + 4600;
    const y = oceanY - 0.12;

    // 8 vertices (4 outer + 4 inner), 8 CCW upward-facing triangles forming a hollow square ring
    const positions = new Float32Array([
      ox0, y, oz0,  ox1, y, oz0,  ox1, y, oz1,  ox0, y, oz1,
      ix0, y, iz0,  ix1, y, iz0,  ix1, y, iz1,  ix0, y, iz1,
    ]);
    const normals = new Float32Array(8 * 3);
    const uvs = new Float32Array(8 * 2);
    for (let i = 0; i < 8; i++) {
      normals[i * 3 + 1] = 1;
      uvs[i * 2] = positions[i * 3];
      uvs[i * 2 + 1] = -positions[i * 3 + 2];
    }
    const indices = new Uint16Array([
      0, 4, 5,  0, 5, 1,
      1, 5, 6,  1, 6, 2,
      2, 6, 7,  2, 7, 3,
      3, 7, 4,  3, 4, 0,
    ]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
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

  private surfaces(m: Mesher) {
    const { map, ground } = this;
    const { terrain, horizon } = ground;
    if (terrain) {
      // Leave out what streets hide; on coastal maps re-tint sea-level relief border strips outside `bounds` to ocean blue
      m.hills(terrain, (x, z) => ground.paved(x, z), undefined, horizon ? { bounds: map.bounds, horizon } : undefined);
      if (horizon) m.hills(horizon, (x, z) => terrain.covers(x, z), [terrain.x0, terrain.z0, terrain.x1, terrain.z1]);
    }
    const levels: Partial<Record<CityMap['surfaces'][number]['k'], number>> = { asphalt: 0, sett: 0, park: 0, base: -0.06, backdrop: 0.05, lower: map.level.lowerQuay };
    for (const s of map.surfaces) {
      const y = levels[s.k] ?? (s.k === 'fan' || s.k === 'stream' ? 0 : KERB);
      const raised = (x: number, z: number) => (s.k === 'lower' || s.k === 'backdrop' ? y : y + ground.hump(x, z));
      if (terrain) m.drape(s.k, s.p.map(pairs), terrain, y, WHITE);
      else m.face(s.k, s.p.map((r) => pairs(r).map(([x, z]): Point => [x, raised(x, z), z])), WHITE);
      if (s.k !== 'kerb') continue;
      for (const ring of s.p) {
        const corners = pairs(ring);
        const p = terrain ? corners.flatMap((a, i) => terrain.along(a, corners[(i + 1) % corners.length]).slice(0, -1)) : corners;
        p.forEach((a, i) => {
          const c = p[(i + 1) % p.length];
          const [ya, yc] = [raised(...a), raised(...c)];
          const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
          m.quad('kerb', [[c[0], yc - KERB, c[1]], [a[0], ya - KERB, a[1]], [a[0], ya, a[1]], [c[0], yc, c[1]]], [0, 0, l, 0, l, KERB, 0, KERB], WHITE);
        });
      }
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
    const glowBoxes: BackdropBox[] = [];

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
        const lift = b.glow ? 1.24 : 1;
        if (b.glow) glowBoxes.push(b);
        const wR = Math.min(255, Math.round(col.r * 255 * lift));
        const wG = Math.min(255, Math.round(col.g * 255 * lift));
        const wB = Math.min(255, Math.round(col.b * 255 * lift));
        const bR = Math.round(wR * 0.84), bG = Math.round(wG * 0.84), bB = Math.round(wB * 0.84);
        const rR = Math.min(255, Math.round(rCol.r * 255 * lift));
        const rG = Math.min(255, Math.round(rCol.g * 255 * lift));
        const rB = Math.min(255, Math.round(rCol.b * 255 * lift));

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

    // Optional batched additive uplight halos for hero skyline monuments marked with `glow: true` (0 draw calls if unused)
    if (glowBoxes.length) {
      const g1 = new THREE.PlaneGeometry(1, 1);
      const g2 = new THREE.PlaneGeometry(1, 1).rotateY(Math.PI / 2);
      const glowGeo = mergeGeometries([g1, g2])!;
      g1.dispose();
      g2.dispose();
      glowGeo.computeBoundingBox();
      glowGeo.computeBoundingSphere();
      const glowMat = new THREE.MeshBasicMaterial({
        map: createGlowTexture(),
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      this.backdropGlowMat = glowMat;
      this.extraGeometries.push(glowGeo);
      this.extraMaterials.push(glowMat);
      const glowMesh = new THREE.InstancedMesh(glowGeo, glowMat, glowBoxes.length);
      const gm = new THREE.Matrix4();
      const gq = new THREE.Quaternion();
      const gp = new THREE.Vector3();
      const gs = new THREE.Vector3();
      const warmTint = new THREE.Color(0xffd28a);
      for (let i = 0; i < glowBoxes.length; i++) {
        const b = glowBoxes[i];
        const h = Math.max(4, b.y1 - b.y0);
        const span = Math.max(b.w, b.d) * 2.1;
        gq.setFromAxisAngle(UP, b.a);
        gm.compose(gp.set(b.x, b.y0 + h * 0.58, b.z), gq, gs.set(span, h * 1.35, span));
        glowMesh.setMatrixAt(i, gm);
        col.set(b.c).lerp(warmTint, 0.45);
        glowMesh.setColorAt(i, col);
      }
      glowMesh.castShadow = false;
      glowMesh.receiveShadow = false;
      finalizeInstanced(glowMesh);
      this.group.add(glowMesh);
    }
  }

  /**
   * Zero-lag Night City neon infrastructure:
   * - Chunked vertex-colored rooftop edge trim & skyscraper vertical accents (0 shadows, ~1–3 visible draw calls)
   * - Chunked holographic rooftop billboards (~75–85 prominent buildings with steel stanchions) + beachfront quiosque neon fascia signs (0 shadows, ~1–3 visible draw calls)
   */
  private buildCyberNeon() {
    const { map } = this;
    if (!map.buildings.length) return;

    interface StripChunk {
      pos: number[];
      col: number[];
      idx: number[];
    }
    interface BoardChunk {
      pos: number[];
      uv: number[];
      idx: number[];
    }

    const stripChunks = new Map<string, StripChunk>();
    const boardChunks = new Map<string, BoardChunk>();

    const [bx0, bz0] = map.bounds;
    const getStripChunk = (x: number, z: number) => {
      const key = `${Math.floor((x - bx0) * INV_NEON_CHUNK)}/${Math.floor((z - bz0) * INV_NEON_CHUNK)}`;
      let ch = stripChunks.get(key);
      if (!ch) stripChunks.set(key, (ch = { pos: [], col: [], idx: [] }));
      return ch;
    };

    const getBoardChunk = (x: number, z: number) => {
      const key = `${Math.floor((x - bx0) * INV_NEON_CHUNK)}/${Math.floor((z - bz0) * INV_NEON_CHUNK)}`;
      let ch = boardChunks.get(key);
      if (!ch) boardChunks.set(key, (ch = { pos: [], uv: [], idx: [] }));
      return ch;
    };

    const tmpCol = new THREE.Color();
    const pushStripQuad = (
      ch: StripChunk,
      p0: Point, p1: Point, p2: Point, p3: Point,
      r: number, g: number, b: number,
    ) => {
      const base = ch.pos.length / 3;
      ch.pos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2]);
      ch.col.push(r, g, b, r, g, b, r, g, b, r, g, b);
      ch.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    const pushBoardQuad = (
      ch: BoardChunk,
      p0: Point, p1: Point, p2: Point, p3: Point,
      u0: number, v0: number, u1: number, v1: number,
    ) => {
      const base = ch.pos.length / 3;
      ch.pos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2]);
      ch.uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
      ch.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    const panelUV = (panelIdx: number) => {
      const col = panelIdx % 2;
      const row = Math.floor(panelIdx / 2) % 4;
      const uMin = (col * 512 + 7) / 1024;
      const uMax = ((col + 1) * 512 - 7) / 1024;
      const vTop = 1 - (row * 128 + 7) / 512;
      const vBot = 1 - ((row + 1) * 128 - 7) / 512;
      return { uMin, uMax, vBot, vTop };
    };
    // Dark steel swatch in the outer margin of the atlas for mounting stanchions
    const steelU = 2 / 1024;
    const steelV = 1 - 2 / 512;

    interface BoardCandidate {
      cx: number;
      cz: number;
      ax: number;
      az: number;
      dx: number;
      dz: number;
      nx: number;
      nz: number;
      len: number;
      yEaves: number;
      yRoof: number;
      score: number;
      panel: number;
    }

    interface BladeCandidate {
      px: number;
      pz: number;
      ax: number;
      az: number;
      dx: number;
      dz: number;
      nx: number;
      nz: number;
      uMount: number;
      yBot: number;
      bladeW: number;
      bladeH: number;
      score: number;
      panel: number;
      accentHex: number;
    }

    const candidates: BoardCandidate[] = [];
    const bladeCandidates: BladeCandidate[] = [];
    const { start, labels } = map;
    const { ground } = this;
    const startFwdX = Math.sin(start.heading);
    const startFwdZ = Math.cos(start.heading);

    for (let bi = 0; bi < map.buildings.length; bi++) {
      const b = map.buildings[bi];
      if (!b.solid || b.s === 'gothic' || b.s === 'church' || b.s === 'wall' || b.s === 'shed') continue;
      const h = b.y1 - b.y0;
      const ring = pairs(b.p[0]);
      const n = ring.length;
      if (n < 3) continue;
      const rng = randomFrom(ring[0][0] * 3.7 + ring[0][1] * 2.1 + bi * 0.13);

      // Compute centroid & exposed edges
      let cx = 0, cz = 0;
      for (let i = 0; i < n; i++) { cx += ring[i][0]; cz += ring[i][1]; }
      cx /= n;
      cz /= n;

      interface EdgeInfo {
        ax: number;
        az: number;
        dx: number;
        dz: number;
        nx: number;
        nz: number;
        len: number;
        ta: number;
        tc: number;
        street: boolean;
      }

      const edges: EdgeInfo[] = [];
      for (let i = 0; i < n; i++) {
        if (b.w[0][i] === '1') continue; // shared wall with neighbour
        const j = (i + 1) % n;
        const a = ring[i], c = ring[j];
        const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
        if (len < 3.2) continue;
        const ta = b.t?.[0][i] ?? b.y1;
        const tc = b.t?.[0][j] ?? b.y1;
        if (Math.abs(ta - tc) > 0.7) continue;
        const dx = (c[0] - a[0]) / len;
        const dz = (c[1] - a[1]) / len;
        edges.push({
          ax: a[0], az: a[1], dx, dz, nx: dz, nz: -dx, len, ta, tc,
          street: Number(b.w[0][i]) >= 2,
        });
      }
      if (!edges.length) continue;

      // Sort exposed edges: street-facing & longest first
      edges.sort((e1, e2) => (Number(e2.street) - Number(e1.street)) * 1000 + (e2.len - e1.len));

      // 1) Neon Rooftop Edge Trim on tall solid buildings (y1 - y0 > 16 m)
      if (h > 16) {
        const keepProb = h > 36 ? 0.74 : 0.48;
        if (rng() < keepProb) {
          const hex = NEON_STRIP_PALETTE[Math.floor(rng() * NEON_STRIP_PALETTE.length)];
          tmpCol.set(hex);
          const r255 = Math.round(tmpCol.r * 255);
          const g255 = Math.round(tmpCol.g * 255);
          const b255 = Math.round(tmpCol.b * 255);
          const ch = getStripChunk(cx, cz);
          const edgeCount = Math.min(edges.length, h > 34 && rng() < 0.65 ? 2 : 1);
          const barH = h > 50 ? 0.56 : h > 30 ? 0.44 : 0.34;
          const barD = 0.22;
          const outO =
            b.s === 'haussmann' || b.s === 'civic'
              ? (b.t ? 0.05 : 0.41)
              : b.s === 'old'
                ? (b.t ? 0.05 : 0.23)
                : b.rm === 'canal'
                  ? 0.51
                  : b.rm && b.rm !== 'gravel'
                    ? 0.29
                    : 0.04;

          for (let ei = 0; ei < edgeCount; ei++) {
            const e = edges[ei];
            if (e.len < 5.5) continue;
            const inset = Math.min(0.4, e.len * 0.12);
            const u0 = inset;
            const u1 = e.len - inset;
            const yTop = Math.min(e.ta, e.tc);
            const y0 = yTop - barH * 0.32;
            const y1 = yTop + barH * 0.68;
            const pt = (u: number, o: number, y: number): Point => [e.ax + e.dx * u + e.nx * o, y, e.az + e.dz * u + e.nz * o];
            const o0 = Math.max(0, outO - 0.04);
            const o1 = outO + barD;
            // Front face (+nOut), Top face (+Y), Bottom face (-Y, glows looking up from avenue!)
            pushStripQuad(ch, pt(u1, o1, y0), pt(u0, o1, y0), pt(u0, o1, y1), pt(u1, o1, y1), r255, g255, b255);
            pushStripQuad(ch, pt(u1, o1, y1), pt(u0, o1, y1), pt(u0, o0, y1), pt(u1, o0, y1), r255, g255, b255);
            pushStripQuad(ch, pt(u1, o0, y0), pt(u0, o0, y0), pt(u0, o1, y0), pt(u1, o1, y0), r255, g255, b255);
          }

          // Vertical neon corner accent spine bolted flush to the wall below the cornice on tall towers (h > 44 m)
          if (h > 44 && rng() < 0.30) {
            const e = edges[0];
            const yTop = Math.min(e.ta, e.tc) - 0.45;
            const spineH = Math.min(18, h * 0.28);
            const uEnd = e.len - 0.35;
            const uStart = uEnd - 0.34;
            const pt = (u: number, o: number, y: number): Point => [e.ax + e.dx * u + e.nx * o, y, e.az + e.dz * u + e.nz * o];
            pushStripQuad(ch, pt(uEnd, 0.14, yTop - spineH), pt(uStart, 0.14, yTop - spineH), pt(uStart, 0.14, yTop), pt(uEnd, 0.14, yTop), r255, g255, b255);
          }
        }
      }

      // 2) Glowing beachfront quiosque & low cyber-shop fascia signs + eaves accent bars
      if (b.s === 'shop' && h >= 2.2 && h <= 6.2) {
        const e = edges[0];
        if (e.len >= 3.2) {
          const quiosquePanels = [0, 4, 1, 3, 5, 6]; // COPA // 2077, NIGHT BEACH, NEO-RIO, V-TECH, SYNTH, CYBER-DECK
          const panel = quiosquePanels[Math.floor(rng() * quiosquePanels.length)];
          const uv = panelUV(panel);
          const sw = Math.min(5.2, Math.max(2.6, e.len * 0.78));
          const sh = Math.min(0.88, sw / 3.8);
          const mid = e.len * 0.5;
          const u0 = mid - sw * 0.5;
          const u1 = mid + sw * 0.5;
          const hasEave = !!b.rm && b.rm !== 'gravel';
          const y1 = Math.min(e.ta, e.tc) - (hasEave ? 0.24 : 0.08);
          const y0 = Math.max(b.y0 + 1.65, y1 - sh);
          const oSign = 0.14;
          const pt = (u: number, o: number, y: number): Point => [e.ax + e.dx * u + e.nx * o, y, e.az + e.dz * u + e.nz * o];
          const bch = getBoardChunk(cx, cz);
          pushBoardQuad(bch, pt(u1, oSign, y0), pt(u0, oSign, y0), pt(u0, oSign, y1), pt(u1, oSign, y1), uv.uMin, uv.vBot, uv.uMax, uv.vTop);

          // Slim neon eaves strip directly along the quiosque roof lip
          const hex = NEON_STRIP_PALETTE[Math.floor(rng() * NEON_STRIP_PALETTE.length)];
          tmpCol.set(hex);
          const r255 = Math.round(tmpCol.r * 255), g255 = Math.round(tmpCol.g * 255), b255 = Math.round(tmpCol.b * 255);
          const sch = getStripChunk(cx, cz);
          const eaveOut = b.rm === 'canal' ? 0.52 : hasEave ? 0.30 : 0.18;
          const ey0 = Math.min(e.ta, e.tc) - (b.rm === 'canal' ? 0.20 : hasEave ? 0.12 : 0.02);
          const ey1 = ey0 + 0.14;
          pushStripQuad(sch, pt(e.len - 0.15, eaveOut, ey0), pt(0.15, eaveOut, ey0), pt(0.15, eaveOut, ey1), pt(e.len - 0.15, eaveOut, ey1), r255, g255, b255);
        }
      }

      // 3) Collect prominent medium/tall rooftop billboard candidates & perpendicular avenue blade billboards
      const best = edges[0];
      if (best.street && h >= 17 && best.len >= 7.5) {
        const uMount = best.len * (0.34 + rng() * 0.32);
        const mx = best.ax + best.dx * uMount;
        const mz = best.az + best.dz * uMount;
        // Verify projection space (~3.5 m out from wall) is over open street/sidewalk so blades never clip neighbors
        const projKind = ground.kindAt(mx + best.nx * 3.5, mz + best.nz * 3.5);
        if (projKind >= 1 && projKind <= 4) {
          const distStart = Math.hypot(mx - start.x, mz - start.z);
          const relX = mx - start.x;
          const relZ = mz - start.z;
          const ahead = relX * startFwdX + relZ * startFwdZ;
          const lateral = Math.abs(relX * startFwdZ - relZ * startFwdX);
          // Strong priority for buildings lining the main avenue directly ahead of spawn (e.g. Avenida Atlântica!)
          const spawnSightBoost = ahead > 18 && ahead < 420 && lateral < 130 ? (1 - ahead / 420) * 120 + (1 - lateral / 130) * 60 : 0;
          let labelBoost = 0;
          for (let li = 0; li < labels.length; li++) {
            const dl = Math.hypot(mx - labels[li].x, mz - labels[li].z);
            if (dl < 220) labelBoost = Math.max(labelBoost, 1 - dl / 220);
          }
          const bladeW = h > 32 ? 4.4 + rng() * 1.0 : 3.2 + rng() * 0.7; // bold cantilevered projection scaled to tower height
          const bladeH = bladeW / 2.75;
          const minY = b.y0 + 14.5;
          const maxY = Math.min(Math.min(best.ta, best.tc) - bladeH - 1.8, b.y0 + 28.5);
          if (maxY >= minY) {
            const yBot = minY + rng() * (maxY - minY);
            const score =
              spawnSightBoost +
              (distStart < 520 ? (1 - distStart / 520) * 45 : 0) +
              labelBoost * 36 +
              Math.min(h, 60) * 0.55 +
              rng() * 14;
            bladeCandidates.push({
              px: mx,
              pz: mz,
              ax: best.ax,
              az: best.az,
              dx: best.dx,
              dz: best.dz,
              nx: best.nx,
              nz: best.nz,
              uMount,
              yBot,
              bladeW,
              bladeH,
              score,
              panel: Math.floor(rng() * 8),
              accentHex: NEON_STRIP_PALETTE[Math.floor(rng() * NEON_STRIP_PALETTE.length)],
            });
          }
        }
      }

      if (h >= 12 && best.len >= 9.5) {
        let maxRoofY = b.y1;
        for (let fi = 0; fi < b.r.length; fi++) {
          const r0 = b.r[fi]?.[0];
          if (!r0) continue;
          for (let k = 1; k < r0.length; k += 3) if (r0[k] > maxRoofY) maxRoofY = r0[k];
        }
        if (maxRoofY - b.y1 <= 5.5) {
          const distStart = Math.hypot(cx - start.x, cz - start.z);
          let labelBoost = 0;
          for (let li = 0; li < labels.length; li++) {
            const dl = Math.hypot(cx - labels[li].x, cz - labels[li].z);
            if (dl < 220) labelBoost = Math.max(labelBoost, 1 - dl / 220);
          }
          const score =
            (best.street ? 35 : 0) +
            Math.min(h, 65) * 0.75 +
            Math.min(best.len, 28) * 1.1 +
            (distStart < 450 ? (1 - distStart / 450) * 55 : 0) +
            labelBoost * 32 +
            rng() * 14;
          candidates.push({
            cx, cz,
            ax: best.ax, az: best.az, dx: best.dx, dz: best.dz, nx: best.nx, nz: best.nz,
            len: best.len,
            yEaves: Math.min(best.ta, best.tc),
            yRoof: maxRoofY,
            score,
            panel: Math.floor(rng() * 8),
          });
        }
      }
    }

    // Select up to 82 well-spaced rooftop billboards (min 44 m separation -> dramatic, never cluttered)
    candidates.sort((a, b) => b.score - a.score);
    const chosen: BoardCandidate[] = [];
    const minSepSq = 44 * 44;
    for (let i = 0; i < candidates.length && chosen.length < 82; i++) {
      const c = candidates[i];
      let clear = true;
      for (let j = 0; j < chosen.length; j++) {
        const dx = c.cx - chosen[j].cx, dz = c.cz - chosen[j].cz;
        if (dx * dx + dz * dz < minSepSq) { clear = false; break; }
      }
      if (!clear) continue;
      chosen.push(c);
    }

    for (let i = 0; i < chosen.length; i++) {
      const c = chosen[i];
      // Cycle panel index nicely across chosen billboards so all 8 brands appear cleanly across the skyline
      const uv = panelUV((c.panel + i) % 8);
      const bw = Math.min(15.6, Math.max(7.6, c.len * 0.62));
      const bh = bw / 3.4;
      const mid = c.len * 0.5;
      const u0 = mid - bw * 0.5;
      const u1 = mid + bw * 0.5;
      // Mount inward inside the roof perimeter (clamped to footprint depth so skinny buildings never overshoot)
      const midX = c.ax + c.dx * mid;
      const midZ = c.az + c.dz * mid;
      const inwardDepth = (c.cx - midX) * (-c.nx) + (c.cz - midZ) * (-c.nz);
      const oCenter = -Math.min(0.85, Math.max(0.25, inwardDepth * 0.45));
      const oFront = oCenter + 0.09;
      const oBack = oCenter - 0.09;
      const yPanel0 = c.yRoof + 0.8;
      const yPanel1 = yPanel0 + bh;
      const yLeg0 = c.yEaves - 0.4;
      const yLeg1 = yPanel0 + 0.15;
      const pt = (u: number, o: number, y: number): Point => [c.ax + c.dx * u + c.nx * o, y, c.az + c.dz * u + c.nz * o];
      const bch = getBoardChunk(c.cx, c.cz);

      // Front face (readable left-to-right from street) & back face (readable left-to-right from rear)
      pushBoardQuad(bch, pt(u1, oFront, yPanel0), pt(u0, oFront, yPanel0), pt(u0, oFront, yPanel1), pt(u1, oFront, yPanel1), uv.uMin, uv.vBot, uv.uMax, uv.vTop);
      pushBoardQuad(bch, pt(u0, oBack, yPanel0), pt(u1, oBack, yPanel0), pt(u1, oBack, yPanel1), pt(u0, oBack, yPanel1), uv.uMin, uv.vBot, uv.uMax, uv.vTop);

      // Two dark-steel mounting stanchions anchoring the billboard solidly into the roof (front + back faces)
      for (const legFrac of [0.22, 0.78]) {
        const lu = u0 + bw * legFrac;
        const hw = 0.14;
        pushBoardQuad(bch, pt(lu + hw, oFront, yLeg0), pt(lu - hw, oFront, yLeg0), pt(lu - hw, oFront, yLeg1), pt(lu + hw, oFront, yLeg1), steelU, steelV, steelU, steelV);
        pushBoardQuad(bch, pt(lu - hw, oBack, yLeg0), pt(lu + hw, oBack, yLeg0), pt(lu + hw, oBack, yLeg1), pt(lu - hw, oBack, yLeg1), steelU, steelV, steelU, steelV);
      }
    }

    // 4) Select up to 44 well-spaced perpendicular cantilevered avenue blade billboards (0 extra draw calls, 0 shadows)
    bladeCandidates.sort((a, b) => b.score - a.score);
    const chosenBlades: BladeCandidate[] = [];
    const bladeMinSepSq = 24 * 24;
    for (let i = 0; i < bladeCandidates.length && chosenBlades.length < 44; i++) {
      const c = bladeCandidates[i];
      let clear = true;
      for (let j = 0; j < chosenBlades.length; j++) {
        const dx = c.px - chosenBlades[j].px, dz = c.pz - chosenBlades[j].pz;
        if (dx * dx + dz * dz < bladeMinSepSq) { clear = false; break; }
      }
      if (!clear) continue;
      chosenBlades.push(c);
    }

    const heroPanels = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let i = 0; i < chosenBlades.length; i++) {
      const c = chosenBlades[i];
      // Ensure iconic brands (COPA // 2077, NEO-RIO, KIRO-OPTICS, V-TECH, NIGHT BEACH) lead the avenue sightline
      const panelIdx = i < 10 ? heroPanels[i % 5] : (c.panel + i) % 8;
      const uv = panelUV(panelIdx);
      const o0 = 0.85; // clears Haussmann balconies (0.70 m) & cornices cleanly
      const o1 = o0 + c.bladeW;
      const uMinus = c.uMount - 0.08;
      const uPlus = c.uMount + 0.08;
      const y0 = c.yBot;
      const y1 = c.yBot + c.bladeH;
      const pt = (u: number, o: number, y: number): Point => [c.ax + c.dx * u + c.nx * o, y, c.az + c.dz * u + c.nz * o];
      const bch = getBoardChunk(c.px, c.pz);

      // Double-sided perpendicular blade: face -d & face +d both read crisp left-to-right from either driving direction!
      pushBoardQuad(bch, pt(uMinus, o1, y0), pt(uMinus, o0, y0), pt(uMinus, o0, y1), pt(uMinus, o1, y1), uv.uMin, uv.vBot, uv.uMax, uv.vTop);
      pushBoardQuad(bch, pt(uPlus, o0, y0), pt(uPlus, o1, y0), pt(uPlus, o1, y1), pt(uPlus, o0, y1), uv.uMin, uv.vBot, uv.uMax, uv.vTop);

      // Upper & lower dark-steel cantilever brackets anchoring the blade solidly into the building wall
      for (const by of [y0 + 0.14, y1 - 0.24]) {
        const by1 = by + 0.12;
        pushBoardQuad(bch, pt(uMinus, o0 + 0.1, by), pt(uMinus, -0.25, by), pt(uMinus, -0.25, by1), pt(uMinus, o0 + 0.1, by1), steelU, steelV, steelU, steelV);
        pushBoardQuad(bch, pt(uPlus, -0.25, by), pt(uPlus, o0 + 0.1, by), pt(uPlus, o0 + 0.1, by1), pt(uPlus, -0.25, by1), steelU, steelV, steelU, steelV);
      }

      // Glowing vertical neon tip bar on the outer edge of the blade (merged into stripChunks, 0 extra draw calls)
      tmpCol.set(c.accentHex);
      const r255 = Math.round(tmpCol.r * 255), g255 = Math.round(tmpCol.g * 255), b255 = Math.round(tmpCol.b * 255);
      const sch = getStripChunk(c.px, c.pz);
      const oTip = o1 + 0.10;
      pushStripQuad(sch, pt(uMinus, oTip, y0), pt(uMinus, o1, y0), pt(uMinus, o1, y1), pt(uMinus, oTip, y1), r255, g255, b255);
      pushStripQuad(sch, pt(uPlus, o1, y0), pt(uPlus, oTip, y0), pt(uPlus, oTip, y1), pt(uPlus, o1, y1), r255, g255, b255);
      pushStripQuad(sch, pt(uPlus, oTip, y0), pt(uMinus, oTip, y0), pt(uMinus, oTip, y1), pt(uPlus, oTip, y1), r255, g255, b255);
    }

    // 5) Glowing crimson-red & cyan aviation obstruction beacon caps on tallest skyscrapers (> 38 m, 0 extra draw calls)
    for (let i = 0; i < this.rooftopBeacons.length; i++) {
      const bc = this.rooftopBeacons[i];
      tmpCol.set(bc.hex);
      const r255 = Math.round(tmpCol.r * 255), g255 = Math.round(tmpCol.g * 255), b255 = Math.round(tmpCol.b * 255);
      const sch = getStripChunk(bc.x, bc.z);
      const hs = 0.24;
      const y0 = bc.y;
      const y1 = bc.y + 0.44;
      const x0 = bc.x - hs, x1 = bc.x + hs, z0 = bc.z - hs, z1 = bc.z + hs;
      // 4 outward side faces + top cap (all CCW outward/upward)
      pushStripQuad(sch, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], r255, g255, b255);
      pushStripQuad(sch, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], r255, g255, b255);
      pushStripQuad(sch, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], r255, g255, b255);
      pushStripQuad(sch, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], r255, g255, b255);
      pushStripQuad(sch, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], r255, g255, b255);
    }

    // 6) Crisp glowing rooftop cyber-helipad landing zone frames & H markings on flagship wide towers (0 extra draw calls)
    for (let i = 0; i < this.rooftopHelipads.length; i++) {
      const pad = this.rooftopHelipads[i];
      tmpCol.set(pad.hex);
      const r255 = Math.round(tmpCol.r * 255), g255 = Math.round(tmpCol.g * 255), b255 = Math.round(tmpCol.b * 255);
      const sch = getStripChunk(pad.cx, pad.cz);
      const pushFlatRect = (x0: number, z0: number, x1: number, z1: number) => {
        pushStripQuad(sch, [x0, pad.y, z1], [x1, pad.y, z1], [x1, pad.y, z0], [x0, pad.y, z0], r255, g255, b255);
      };
      const h = pad.half;
      const bw = 0.28;
      // Outer glowing perimeter border
      pushFlatRect(pad.cx - h, pad.cz - h, pad.cx + h, pad.cz - h + bw);
      pushFlatRect(pad.cx - h, pad.cz + h - bw, pad.cx + h, pad.cz + h);
      pushFlatRect(pad.cx - h, pad.cz - h + bw, pad.cx - h + bw, pad.cz + h - bw);
      pushFlatRect(pad.cx + h - bw, pad.cz - h + bw, pad.cx + h, pad.cz + h - bw);
      // Center H landing emblem
      const hx = h * 0.36;
      const hz = h * 0.44;
      const hb = 0.24;
      pushFlatRect(pad.cx - hx - hb, pad.cz - hz, pad.cx - hx + hb, pad.cz + hz);
      pushFlatRect(pad.cx + hx - hb, pad.cz - hz, pad.cx + hx + hb, pad.cz + hz);
      pushFlatRect(pad.cx - hx + hb, pad.cz - hb, pad.cx + hx - hb, pad.cz + hb);
    }

    // Finalize chunked neon rooftop edge trim meshes
    if (stripChunks.size) {
      const stripMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
      this.neonStripMat = stripMat;
      this.extraMaterials.push(stripMat);
      for (const ch of stripChunks.values()) {
        if (!ch.idx.length) continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ch.pos), 3));
        g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(ch.col), 3, true));
        const vertCount = ch.pos.length / 3;
        g.setIndex(new THREE.BufferAttribute(vertCount > 65535 ? new Uint32Array(ch.idx) : new Uint16Array(ch.idx), 1));
        g.computeBoundingBox();
        g.computeBoundingSphere();
        const mesh = new THREE.Mesh(g, stripMat);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = true;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        this.group.add(mesh);
      }
    }

    // Finalize chunked holographic billboard & quiosque sign meshes
    if (boardChunks.size) {
      const atlas = createBillboardAtlas();
      this.extraTextures.push(atlas);
      const boardMat = new THREE.MeshBasicMaterial({ map: atlas, toneMapped: false });
      this.billboardMat = boardMat;
      this.extraMaterials.push(boardMat);
      for (const ch of boardChunks.values()) {
        if (!ch.idx.length) continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ch.pos), 3));
        g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(ch.uv), 2));
        const vertCount = ch.pos.length / 3;
        g.setIndex(new THREE.BufferAttribute(vertCount > 65535 ? new Uint32Array(ch.idx) : new Uint16Array(ch.idx), 1));
        g.computeBoundingBox();
        g.computeBoundingSphere();
        const mesh = new THREE.Mesh(g, boardMat);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = true;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        this.group.add(mesh);
      }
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
        this.obstacles.items.push(solidBox(x, z, heading, 0.3, l / 2, 0.9));
        continue;
      }
      // Stepped down the slope, and taller: these stand round gardens
      const n = Math.ceil(l / 3);
      for (let k = 0; k < n; k++) {
        const [u, v] = [a[0] + ((c[0] - a[0]) * (k + 0.5)) / n, a[1] + ((c[1] - a[1]) * (k + 0.5)) / n];
        const low = terrain.at(u, v);
        m.box('hedge', u, low - 0.5, v, 0.8, 2.1, l / n + 0.02, heading, green);
        this.obstacles.items.push(solidBox(u, v, heading, 0.4, l / n / 2, 1.6, low));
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
      for (let i = 0; i < kept.length; i++) {
        const k = kept[i];
        const s = Math.sin(k.heading) * k.l * 0.5, c = Math.cos(k.heading) * k.l * 0.5;
        const u = Math.cos(k.heading) * k.w * 0.5, v = -Math.sin(k.heading) * k.w * 0.5;
        m.drapeConvex('paint', [[k.x - s - u, k.z - c - v], [k.x - s + u, k.z - c + v], [k.x + s + u, k.z + c + v], [k.x + s - u, k.z + c - v]], ground.terrain, 0.018, WHITE);
      }
      return;
    }
    // Spatially chunked frustum-culled markings for flat maps
    const paint = new THREE.MeshStandardMaterial(PAINT);
    this.paintMarkMat = paint;
    const quad = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    quad.computeBoundingBox();
    quad.computeBoundingSphere();
    this.extraMaterials.push(paint);
    this.extraGeometries.push(quad);
    const [bx0, bz0] = map.bounds;
    const chunks = new Map<string, typeof kept>();
    for (let i = 0; i < kept.length; i++) {
      const k = kept[i];
      const key = `${Math.floor((k.x - bx0) * INV_MARKING_CHUNK)}/${Math.floor((k.z - bz0) * INV_MARKING_CHUNK)}`;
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
        mesh.setMatrixAt(i, mat.compose(pos.set(k.x, ground.hump(k.x, k.z) + 0.018, k.z), q, scl.set(k.w, 1, k.l)));
      }
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      finalizeInstanced(mesh);
      this.group.add(mesh);
    }
  }

  private trees(leaves: THREE.Material) {
    const { trees } = this.map;
    if (!trees.length) return;
    const random = randomFrom(3);
    const bark = new THREE.MeshStandardMaterial({ color: 0x323038, roughness: 0.94 });
    const stem = lathe([[0.2, 0], [0.15, 0.4], [0.11, 1], [0.03, 1.5]], 8, true);
    stem.computeBoundingBox();
    stem.computeBoundingSphere();
    const full = crown(64, 1);
    const many = trees.length > 600;
    const sparse = many ? crown(10, 2.15) : undefined;
    this.extraMaterials.push(bark);
    this.extraGeometries.push(stem, full);
    if (sparse) this.extraGeometries.push(sparse);

    interface PlacedTree {
      x: number;
      z: number;
      trunk: THREE.Matrix4;
      top: THREE.Matrix4;
      color: THREE.Color;
    }
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    const [bx0, bz0] = this.map.bounds;
    const squares = new Map<string, PlacedTree[]>();
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      const x = t[0], y = t[1], z = t[2], h = t[3];
      const base = y || KERB + this.ground.hump(x, z);
      const r = Math.min(h * 0.3, isShrub(h) ? 1.5 : this.map.relief ? 5 : 3.4) * (0.9 + random() * 0.25);
      const tall = h * (isShrub(h) ? 0.55 : 0.36);
      const trunkMat = new THREE.Matrix4().makeScale(1 + h / 30, h * 0.5, 1 + h / 30).setPosition(x, base - 0.05, z);
      const topMat = new THREE.Matrix4().compose(pos.set(x, base + h - tall, z), quat.setFromAxisAngle(UP, random() * 6), scl.set(r, tall, r));
      const color = new THREE.Color().setHSL(0.32 + random() * 0.08, 0.32, 0.34 + random() * 0.14);
      const key = `${Math.floor((x - bx0) * INV_GROVE)}/${Math.floor((z - bz0) * INV_GROVE)}`;
      let list = squares.get(key);
      if (!list) squares.set(key, (list = []));
      list.push({ x, z, trunk: trunkMat, top: topMat, color });
    }

    for (const list of squares.values()) {
      const n = list.length;
      const trunk = new THREE.InstancedMesh(stem, bark, n);
      const near = new THREE.InstancedMesh(full, leaves, n);
      const far = sparse ? new THREE.InstancedMesh(sparse, leaves, n) : undefined;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < n; i++) {
        const t = list[i];
        if (t.x < minX) minX = t.x;
        if (t.x > maxX) maxX = t.x;
        if (t.z < minZ) minZ = t.z;
        if (t.z > maxZ) maxZ = t.z;
        trunk.setMatrixAt(i, t.trunk);
        near.setMatrixAt(i, t.top);
        near.setColorAt(i, t.color);
        if (far) {
          far.setMatrixAt(i, t.top);
          far.setColorAt(i, t.color);
        }
      }
      // Disable shadow casting & receiving on high-poly 64-card foliage crowns & thin tree trunks:
      // eliminates ~2.7M noisy foliage shadow triangles while keeping solid buildings & cars razor-crisp.
      trunk.castShadow = trunk.receiveShadow = false;
      near.castShadow = near.receiveShadow = false;
      finalizeInstanced(trunk);
      finalizeInstanced(near);
      this.group.add(trunk, near);
      if (far) {
        far.castShadow = false;
        far.receiveShadow = false;
        finalizeInstanced(far);
        this.group.add(far);
      }
      this.groves.push({
        minX: minX - 6,
        maxX: maxX + 6,
        minZ: minZ - 6,
        maxZ: maxZ + 6,
        trunk,
        near,
        far,
      });
    }
  }

  /** Lamps (cyber gunmetal + neon heads + zero-cost fake-bloom halos & wet-street light pools), bollards, benches, railings and hoardings */
  private furniture(materials: Materials) {
    const { map, ground } = this;
    const iron = new THREE.MeshStandardMaterial({ color: 0x1a212e, roughness: 0.32, metalness: 0.76 });
    const lantern = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    const haloMat = new THREE.MeshBasicMaterial({
      map: createGlowTexture(),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.lampHaloMat = haloMat;
    const propMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.35 });
    const hoardingMat = new THREE.MeshStandardMaterial({ color: 0x262e3d, roughness: 0.58, metalness: 0.35 });
    this.extraMaterials.push(iron, lantern, haloMat, propMat, hoardingMat);

    type PropPart = [
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      castShadow: boolean,
      receiveShadow?: boolean,
      colorFn?: (x: number, z: number, index: number, out: THREE.Color) => void,
      maxDistOverride?: number,
      altExpand?: boolean,
    ];
    const tmpColor = new THREE.Color();

    const place = (
      geometries: PropPart[],
      at: number[][],
      make: (x: number, y: number, z: number, heading: number) => Obstacle,
      maxDist: number,
      onPlaced?: (fallen: Fallen, x: number, y: number, z: number, chunkIndex: number) => void,
    ) => {
      if (!at.length) return;
      for (const [g] of geometries) {
        g.computeBoundingBox();
        g.computeBoundingSphere();
        this.extraGeometries.push(g);
      }
      const [bx0, bz0] = map.bounds;
      const chunks = new Map<string, number[][]>();
      for (let i = 0; i < at.length; i++) {
        const item = at[i];
        const key = `${Math.floor((item[0] - bx0) * INV_PROP_CHUNK)}/${Math.floor((item[1] - bz0) * INV_PROP_CHUNK)}`;
        let list = chunks.get(key);
        if (!list) chunks.set(key, (list = []));
        list.push(item);
      }
      const meshMaxDistSq = geometries.map((part) => {
        const d = part[5] ?? maxDist;
        return d * d;
      });
      const meshAltExpand = geometries.map((part) => !!part[6]);
      for (const list of chunks.values()) {
        const meshes = geometries.map(([g, mat]) => new THREE.InstancedMesh(g, mat, list.length));
        const chunkFragile: Fallen[] = [];
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (let index = 0; index < list.length; index++) {
          const [x, z, heading = 0] = list[index];
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
          const y = ground.hump(x, z) + KERB;
          const home = new THREE.Matrix4().makeRotationY(heading).setPosition(x, y, z);
          const obstacle = make(x, y, z, heading);
          this.obstacles.items.push(obstacle);
          for (let mi = 0; mi < meshes.length; mi++) {
            meshes[mi].setMatrixAt(index, home);
            const colorFn = geometries[mi][4];
            if (colorFn) {
              colorFn(x, z, index, tmpColor);
              meshes[mi].setColorAt(index, tmpColor);
            }
          }
          const fallen: Fallen = { meshes, index, obstacle, home, angle: 0, rate: 0, slid: new THREE.Vector3() };
          if (onPlaced) onPlaced(fallen, x, y, z, index);
          this.fragile.push(fallen);
          chunkFragile.push(fallen);
        }
        for (let mi = 0; mi < meshes.length; mi++) {
          const mesh = meshes[mi];
          mesh.castShadow = geometries[mi][2];
          mesh.receiveShadow = geometries[mi][3] ?? false;
          finalizeInstanced(mesh, 4);
          this.group.add(mesh);
        }
        this.propChunks.push({ minX: minX - 2, maxX: maxX + 2, minZ: minZ - 2, maxZ: maxZ + 2, meshMaxDistSq, meshAltExpand, meshes, fragile: chunkFragile });
      }
    };
    const post = (radius: number, height: number, breakForce: number) => (x: number, y: number, z: number) =>
      new Obstacle({ kind: 'cylinder', radius, half: height / 2 }, new THREE.Vector3(x, y + height / 2, z), { breakForce });
    const box = (w: number, h: number, d: number, breakForce: number) => (x: number, y: number, z: number, heading: number) =>
      new Obstacle({ kind: 'box', half: new THREE.Vector3(w / 2, h / 2, d / 2) }, new THREE.Vector3(x, y + h / 2, z), { heading, breakForce });

    // Alternating Night City boulevard lamp rhythm: crisp cyan, warm sodium-amber & occasional neon magenta
    const lampColor = (x: number, z: number, index: number, out: THREE.Color, halo = false) => {
      const hash = Math.abs(Math.floor(x * 0.17 + z * 0.23) + index) % 7;
      const hex = hash === 6 ? 0xff3898 : hash % 2 === 0 ? 0x28f0ff : 0xff9e32;
      out.set(hex);
      if (halo) out.multiplyScalar(0.85);
    };
    const lamp = lathe([[0.2, 0], [0.2, 0.25], [0.13, 0.35], [0.11, 0.9], [0.14, 0.95], [0.06, 1.05], [0.045, 3.2], [0.09, 3.25], [0.05, 3.3], [0.14, 3.42]], 6);
    const cap = lathe([[0.25, 3.95], [0.28, 3.98], [0.12, 4.12], [0.03, 4.25], [0, 4.32]], 6);

    // ONE batched frustum-culled InstancedMesh projecting soft glowing wet-street light pools beneath every street lamp (1 draw call, 0 shadows)
    let lampPoolMesh: THREE.InstancedMesh | undefined;
    let poolCursor = 0;
    const poolUp = new THREE.Vector3();
    const poolQuat = new THREE.Quaternion();
    const poolPos = new THREE.Vector3();
    const poolOne = new THREE.Vector3(1, 1, 1);
    const { terrain } = ground;
    if (map.lamps.length) {
      const poolGeo = new THREE.PlaneGeometry(7.8, 7.8).rotateX(-Math.PI / 2);
      poolGeo.computeBoundingBox();
      poolGeo.computeBoundingSphere();
      const poolMat = new THREE.MeshBasicMaterial({
        map: createGlowTexture(),
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        opacity: 0.46,
        polygonOffset: true,
        polygonOffsetFactor: -5,
        polygonOffsetUnits: -20,
        toneMapped: false,
      });
      this.lampPoolMat = poolMat;
      this.extraGeometries.push(poolGeo);
      this.extraMaterials.push(poolMat);
      lampPoolMesh = new THREE.InstancedMesh(poolGeo, poolMat, map.lamps.length);
    }

    place(
      [
        // Thin dark lamp poles: no shadows, culled beyond 360 m while lanterns & halos glow down the boulevard (650 m ground -> 1150 m in flight!)
        [mergeGeometries([lamp, cap])!, iron, false, false, undefined, 360, false],
        [lathe([[0.15, 3.42], [0.23, 3.95]], 6, true), lantern, false, false, (x, z, i, out) => lampColor(x, z, i, out, false), 650, true],
        [createLampHaloGeometry(), haloMat, false, false, (x, z, i, out) => lampColor(x, z, i, out, true), 650, true],
      ],
      map.lamps,
      post(0.16, 3.6, BREAK.lamp),
      650,
      lampPoolMesh
        ? (fallen, x, y, z, chunkIndex) => {
            const pi = poolCursor++;
            if (terrain) {
              poolUp.set(-terrain.gradientX(x, z), 1, -terrain.gradientZ(x, z)).normalize();
              poolQuat.setFromUnitVectors(UP, poolUp);
            } else {
              poolQuat.identity();
            }
            const poolHome = new THREE.Matrix4().compose(poolPos.set(x, y + 0.06, z), poolQuat, poolOne);
            lampPoolMesh!.setMatrixAt(pi, poolHome);
            lampColor(x, z, chunkIndex, tmpColor, true);
            tmpColor.multiplyScalar(0.88);
            lampPoolMesh!.setColorAt(pi, tmpColor);
            fallen.poolMesh = lampPoolMesh;
            fallen.poolIndex = pi;
            fallen.poolHome = poolHome;
          }
        : undefined,
    );

    if (lampPoolMesh) {
      lampPoolMesh.castShadow = false;
      lampPoolMesh.receiveShadow = false;
      finalizeInstanced(lampPoolMesh);
      this.group.add(lampPoolMesh);
    }

    // Merged vertex-colored cyber bollard (1 draw call per chunk, 0 shadows, culled beyond 260 m)
    const post2 = colorGeo(lathe([[0.07, 0], [0.06, 0.1], [0.045, 0.14], [0.04, 0.92], [0.055, 0.94]], 8), 0x1c2330);
    const knob = colorGeo(lathe([[0.03, 0.94], [0.06, 0.98], [0.06, 1.02], [0, 1.07]], 8), 0x62e8ff);
    place([[mergeGeometries([post2, knob])!, propMat, false, false]], map.bollards, post(0.12, 1.05, BREAK.bollard), 260);

    // Merged vertex-colored cyber bench (1 draw call per chunk, 0 shadows, culled beyond 280 m)
    const plank = (y: number, z: number, h: number, d: number) => colorGeo(new THREE.BoxGeometry(1.9, h, d).toNonIndexed().translate(0, y, z), 0x263442);
    const legs = [-0.75, 0.75].map((x) => colorGeo(new THREE.BoxGeometry(0.06, 0.44, 0.45).toNonIndexed().translate(x, 0.22, 0), 0x1a202c));
    place([[mergeGeometries([plank(0.45, -0.12, 0.04, 0.2), plank(0.45, 0.12, 0.04, 0.2), plank(0.78, -0.27, 0.22, 0.04), ...legs])!, propMat, false, false]], map.benches.map((b, i) => [...b, (i * 1.7) % 3]), box(1.9, 0.85, 0.6, BREAK.bench), 280);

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
      place([[panel, materials('fence'), false, false]], panels, box(0.35, 1.1, size, BREAK.fence), 300);
    }

    if (map.hoardings.length) {
      const board = new THREE.BoxGeometry(0.06, 2.1, 2.36).translate(0, 1.05, 0);
      board.computeBoundingBox();
      board.computeBoundingSphere();
      this.extraGeometries.push(board);
      const [bx0, bz0] = map.bounds;
      const chunks = new Map<string, number[][]>();
      for (let i = 0; i < map.hoardings.length; i++) {
        const h = map.hoardings[i];
        const key = `${Math.floor((h[0] - bx0) * INV_PROP_CHUNK)}/${Math.floor((h[1] - bz0) * INV_PROP_CHUNK)}`;
        let list = chunks.get(key);
        if (!list) chunks.set(key, (list = []));
        list.push(h);
      }
      const m4 = new THREE.Matrix4();
      const hoardingMaxSq = 400 * 400;
      for (const list of chunks.values()) {
        const hoarding = new THREE.InstancedMesh(board, hoardingMat, list.length);
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (let i = 0; i < list.length; i++) {
          const [x, z, heading] = list[i];
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
          hoarding.setMatrixAt(i, m4.makeRotationY(heading).setPosition(x, ground.hump(x, z), z));
        }
        hoarding.castShadow = false;
        hoarding.receiveShadow = true;
        finalizeInstanced(hoarding);
        this.group.add(hoarding);
        this.propChunks.push({
          minX: minX - 2,
          maxX: maxX + 2,
          minZ: minZ - 2,
          maxZ: maxZ + 2,
          meshMaxDistSq: [hoardingMaxSq],
          meshAltExpand: [false],
          meshes: [hoarding],
          fragile: [],
        });
      }
    }
  }

  private parked() {
    if (!this.map.cars.length) return;
    const shape = parkedCar();
    const paint = new THREE.MeshPhysicalMaterial({ roughness: 0.25, metalness: 0.58, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.5 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x0b121c, roughness: 0.06, metalness: 0.2, envMapIntensity: 1.6 });
    const trimMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.52 });
    // Zero-extra-draw-call emissive glow on parked car red rear LED marker bar & dim cyan front parking lights
    trimMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#include <emissivemap_fragment>
        float cpRear = smoothstep(0.45, 0.85, vColor.r) * (1.0 - smoothstep(0.10, 0.30, vColor.g));
        float cpFront = smoothstep(0.35, 0.70, vColor.b) * (1.0 - smoothstep(0.15, 0.35, vColor.r));
        totalEmissiveRadiance += vec3(2.2, 0.10, 0.24) * cpRear + vec3(0.22, 0.72, 0.95) * cpFront;`,
      );
    };
    trimMat.customProgramCacheKey = () => 'parked-cyber-trim-v1';
    this.extraMaterials.push(paint, glassMat, trimMat);
    this.extraGeometries.push(shape.paint, shape.glass, shape.trim);

    // Only the solid car paint shell (body + roof + pillars) casts shadows (within close shadow range);
    // glass & high-poly wheel/LED trim skip shadow casting (-210k shadow tris on Copacabana!).
    const parts: [THREE.BufferGeometry, THREE.Material, boolean, boolean][] = [
      [shape.paint, paint, true, true],
      [shape.glass, glassMat, false, true],
      [shape.trim, trimMat, false, false],
    ];
    const colors = [0x181c26, 0x1c2d4a, 0x4a5364, 0x5c1828, 0x2c282a, 0x163642, 0x748094, 0x2a1a32];
    const col = new THREE.Color();

    // Group parked cars into spatial chunks anchored at map bounds with exact AABB bounds for tight frustum & shadow culling
    const [bx0, bz0] = this.map.bounds;
    const chunks = new Map<string, { x: number; z: number; heading: number; colorIdx: number }[]>();
    for (let i = 0; i < this.map.cars.length; i++) {
      const [x, z, heading] = this.map.cars[i];
      const key = `${Math.floor((x - bx0) * INV_PROP_CHUNK)}/${Math.floor((z - bz0) * INV_PROP_CHUNK)}`;
      let list = chunks.get(key);
      if (!list) chunks.set(key, (list = []));
      list.push({ x, z, heading, colorIdx: (i * 5) % colors.length });
    }

    const { terrain } = this.ground;
    const up = new THREE.Vector3();
    for (const list of chunks.values()) {
      const n = list.length;
      const meshes = parts.map(([g, material]) => new THREE.InstancedMesh(g, material, n));
      const chunkCars: { obstacle: Obstacle; index: number }[] = [];
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let index = 0; index < n; index++) {
        const { x, z, heading, colorIdx } = list[index];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
        up.set(0, 1, 0);
        if (terrain) up.set(-terrain.gradientX(x, z), 1, -terrain.gradientZ(x, z)).normalize();
        const y = this.ground.hump(x, z);
        const obstacle = new Obstacle({ kind: 'box', half: new THREE.Vector3(0.88, 0.72, 2.0) }, new THREE.Vector3(x, y, z).addScaledVector(up, 0.72), { heading, mass: 1150, up });
        this.obstacles.items.push(obstacle);
        chunkCars.push({ obstacle, index });
        meshes[0].setColorAt(index, col.set(colors[colorIdx]));
        this.placeCar(meshes, obstacle, index);
      }
      for (let mi = 0; mi < meshes.length; mi++) {
        const mesh = meshes[mi];
        mesh.castShadow = parts[mi][2];
        mesh.receiveShadow = parts[mi][3];
        finalizeInstanced(mesh);
        this.group.add(mesh);
      }
      this.carChunks.push({
        minX: minX - 2.5,
        maxX: maxX + 2.5,
        minZ: minZ - 2.5,
        maxZ: maxZ + 2.5,
        meshes,
        cars: chunkCars,
        awakened: false,
      });
    }
  }

  private placeCar(meshes: THREE.InstancedMesh[], o: Obstacle, index: number) {
    const m = this._mat.makeRotationFromQuaternion(o.rotation);
    const pos = this._v1.set(0, -0.72, 0).applyQuaternion(o.rotation).add(o.position);
    m.setPosition(pos);
    for (let i = 0; i < meshes.length; i++) {
      meshes[i].setMatrixAt(index, m);
      meshes[i].instanceMatrix.needsUpdate = true;
    }
  }

  private setFragile(f: Fallen, matrix: THREE.Matrix4) {
    for (let i = 0; i < f.meshes.length; i++) {
      f.meshes[i].setMatrixAt(f.index, matrix);
      f.meshes[i].instanceMatrix.needsUpdate = true;
    }
  }

  private updateLOD(px: number, agl: number, pz: number) {
    this.lastLodX = px;
    this.lastLodY = agl;
    this.lastLodZ = pz;

    // Smoothly expand distant far foliage & glowing street-lantern tapestry when flying above 25 m AGL
    // (0 change on ground <= 25 m, strictly horizontal 2D distance everywhere so climbing straight up never pops objects underneath!)
    const altT = agl > 25 ? Math.min(1, (agl - 25) / 140) : 0;
    const groveFarDist = GROVE_FAR_BASE + 450 * altT;
    const groveFarSq = groveFarDist * groveFarDist;
    const lampAltDist = GROVE_FAR_BASE + 500 * altT;
    const lampAltSq = lampAltDist * lampAltDist;
    const carVisDist = CAR_VIS_BASE + 160 * altT;
    const carVisSq = carVisDist * carVisDist;

    // Gate solid building/bridge shadow casting to chunks physically able to cast into the 72 m shadow frustum (strictly 2D XZ)
    const sx = px + DEFAULT_SUN_DIRECTION.x * 75;
    const sz = pz + DEFAULT_SUN_DIRECTION.z * 75;
    for (let i = 0; i < this.shadowChunks.length; i++) {
      const ch = this.shadowChunks[i];
      ch.mesh.castShadow = distSqAABB(sx, sz, ch.minX, ch.maxX, ch.minZ, ch.maxZ) <= BUILDING_SHADOW_SQ;
    }

    for (let i = 0; i < this.groves.length; i++) {
      const g = this.groves[i];
      const d2 = distSqAABB(px, pz, g.minX, g.maxX, g.minZ, g.maxZ);
      if (g.far) {
        const isNear = d2 < GROVE_NEAR_SQ;
        g.near.visible = isNear;
        g.far.visible = !isNear && d2 < groveFarSq;
        g.trunk.visible = d2 < GROVE_TRUNK_SQ;
      } else {
        g.near.visible = d2 < groveFarSq;
        g.trunk.visible = d2 < GROVE_TRUNK_SQ;
      }
    }

    for (let i = 0; i < this.propChunks.length; i++) {
      const ch = this.propChunks[i];
      const d2 = distSqAABB(px, pz, ch.minX, ch.maxX, ch.minZ, ch.maxZ);
      const meshes = ch.meshes;
      const dists = ch.meshMaxDistSq;
      const expand = ch.meshAltExpand;
      for (let mi = 0; mi < meshes.length; mi++) {
        const limitSq = altT > 0 && expand[mi] ? lampAltSq : dists[mi];
        meshes[mi].visible = d2 < limitSq;
      }
    }

    for (let i = 0; i < this.carChunks.length; i++) {
      const ch = this.carChunks[i];
      const d2 = distSqAABB(px, pz, ch.minX, ch.maxX, ch.minZ, ch.maxZ);
      const vis = ch.awakened || d2 < carVisSq;
      const meshes = ch.meshes;
      for (let mi = 0; mi < meshes.length; mi++) meshes[mi].visible = vis;
      // Only parked cars close to the 72 m shadow frustum cast shadows
      meshes[0].castShadow = vis && (ch.awakened || d2 < CAR_SHADOW_SQ);
    }
  }

  update(carPos: THREE.Vector3, _carRot: THREE.Quaternion, _carVel: THREE.Vector3, dt: number) {
    if (this.water) {
      const drift = this.water.normalMap!.offset;
      drift.x = (drift.x + dt * 0.012) % 1;
      drift.y = (drift.y + dt * 0.02) % 1;
    }
    const px = carPos.x, pz = carPos.z;
    const baseY = this.ground.terrain ? this.ground.hump(px, pz) : 0;
    const agl = carPos.y > baseY ? carPos.y - baseY : 0;
    const ldx = px - this.lastLodX, ldz = pz - this.lastLodZ;
    const ldy = agl - this.lastLodY;
    if (!(ldx * ldx + ldz * ldz < 4 && ldy * ldy < 16)) this.updateLOD(px, agl, pz);

    for (let ci = 0; ci < this.carChunks.length; ci++) {
      const ch = this.carChunks[ci];
      if (!ch.awakened && distSqAABB(px, pz, ch.minX, ch.maxX, ch.minZ, ch.maxZ) > ACTIVE_CHECK_SQ) continue;
      const cars = ch.cars;
      for (let i = 0; i < cars.length; i++) {
        const { obstacle, index } = cars[i];
        if (!obstacle.awake) continue;
        if (!ch.awakened) {
          ch.awakened = true;
          for (let mi = 0; mi < ch.meshes.length; mi++) ch.meshes[mi].frustumCulled = false;
        }
        this.placeCar(ch.meshes, obstacle, index);
      }
    }

    for (let ci = 0; ci < this.propChunks.length; ci++) {
      const ch = this.propChunks[ci];
      if (!ch.fragile.length || distSqAABB(px, pz, ch.minX, ch.maxX, ch.minZ, ch.maxZ) > ACTIVE_CHECK_SQ) continue;
      const list = ch.fragile;
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        if (f.obstacle.broken && f.angle === 0) this.falling.add(f);
      }
    }

    if (this.falling.size) {
      const vHit = this._v1;
      const axis = this._v2;
      const at = this._v3;
      const m = this._mat;
      const rot = this._rot;
      for (const f of this.falling) {
        // Topples the way it was hit, sliding a little
        const hit = f.obstacle.broken!;
        const speed = Math.hypot(hit.x, hit.z);
        f.rate += (Math.sin(f.angle) * 5 + 2 + speed * (f.angle === 0 ? 20 : 0) * 0.02) * dt;
        f.angle = Math.min(f.angle + Math.max(f.rate, 0.001) * dt, Math.PI / 2 - 0.03);
        const left = 1 - f.angle / (Math.PI / 2);
        f.slid.addScaledVector(vHit.set(hit.x, 0, hit.z), dt * 0.7 * left);
        axis.set(hit.z, 0, -hit.x);
        if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
        else axis.normalize();
        at.setFromMatrixPosition(f.home).add(f.slid);
        m.makeRotationAxis(axis, f.angle).multiply(rot.extractRotation(f.home)).setPosition(at);
        this.setFragile(f, m);
        // Smoothly fade & hide the ground light pool beneath a knocked-over street lamp (zero allocations)
        if (f.poolMesh && f.poolHome && f.poolIndex !== undefined) {
          const fade = Math.max(0, left * 1.4 - 0.4);
          if (fade <= 0.001) m.makeScale(0, 0, 0);
          else m.copy(f.poolHome).scale(vHit.set(fade, fade, fade));
          f.poolMesh.setMatrixAt(f.poolIndex, m);
          f.poolMesh.instanceMatrix.needsUpdate = true;
        }
        if (left < 0.021) this.falling.delete(f);
      }
    }
  }

  /** Live zero-allocation atmosphere intensity adjustment for Deep Night vs Neon Dusk. */
  setAtmosphere(mode: MapAtmosphere) {
    const night = mode === 'night';
    if (this.lampHaloMat) this.lampHaloMat.opacity = night ? 0.5 : 0.36;
    if (this.lampPoolMat) this.lampPoolMat.opacity = night ? 0.46 : 0.26;
    if (this.neonStripMat) this.neonStripMat.color.setScalar(night ? 1 : 0.86);
    if (this.billboardMat) this.billboardMat.color.setScalar(night ? 1 : 0.9);
    if (this.backdropGlowMat) this.backdropGlowMat.opacity = night ? 0.5 : 0.28;
    if (this.paintMarkMat) this.paintMarkMat.emissiveIntensity = night ? 0.46 : 0.34;
    this.materials.setEmissiveScale(night ? 1 : 0.88);
  }

  lost(at: THREE.Vector3) {
    return at.y < (this.ground.terrain ? this.ground.hump(at.x, at.z) : 0) - 4;
  }

  reset() {
    this.obstacles.reset();
    this.falling.clear();
    this.lastLodX = NaN;
    this.lastLodY = NaN;
    this.lastLodZ = NaN;
    for (let i = 0; i < this.fragile.length; i++) {
      const f = this.fragile[i];
      if (f.angle === 0) continue;
      f.angle = f.rate = 0;
      f.slid.set(0, 0, 0);
      this.setFragile(f, f.home);
      if (f.poolMesh && f.poolHome && f.poolIndex !== undefined) {
        f.poolMesh.setMatrixAt(f.poolIndex, f.poolHome);
        f.poolMesh.instanceMatrix.needsUpdate = true;
      }
    }
    for (let ci = 0; ci < this.carChunks.length; ci++) {
      const ch = this.carChunks[ci];
      if (!ch.awakened) continue;
      ch.awakened = false;
      for (let i = 0; i < ch.cars.length; i++) {
        const { obstacle, index } = ch.cars[i];
        this.placeCar(ch.meshes, obstacle, index);
      }
      for (let mi = 0; mi < ch.meshes.length; mi++) ch.meshes[mi].frustumCulled = true;
    }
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
    const geos = new Set<THREE.BufferGeometry>(this.extraGeometries);
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry) geos.add(mesh.geometry);
    });
    for (const g of geos) g.dispose();
    for (const mat of this.extraMaterials) mat.dispose();
    for (const tex of this.extraTextures) tex.dispose();
    this.materials.dispose();
  }
}
