/** Tools for building maps: polygons, roofs and walls. Lengths in metres, points as [x, z]. */
import ClipperLib from 'clipper-lib';
import { wallThickness } from './cityFile.ts';
import type { Building } from './cityGround';
import type { Spot } from './relief';

/** A corner in clipper's whole numbers */
export interface Corner { X: number; Y: number }
export type Path = Corner[];
/** x, y, z */
export type Peak = [number, number, number];

// --- Clipper helpers. Polygons are arrays of rings; ring 0 is the outside.
const S = 1000;
const INV_S = 1 / S;
const { Clipper, ClipperOffset, ClipType: CT, PolyType: PT, PolyFillType: PF, JoinType: JT, EndType: ET, PolyTree, JS } = ClipperLib;

function toC(ring: number[][]): Path {
  const n = ring.length;
  const out = new Array<Corner>(n);
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    out[i] = { X: Math.round(p[0] * S), Y: Math.round(p[1] * S) };
  }
  return out;
}

function fromC(path: Path): Spot[] {
  const n = path.length;
  const out = new Array<Spot>(n);
  for (let i = 0; i < n; i++) {
    const p = path[i];
    out[i] = [p.X * INV_S, p.Y * INV_S];
  }
  return out;
}

/**
 * ClipperLib's InsertLocalMinima prepends in O(1) when newLm.Y >= head.Y (descending Y list),
 * but scans O(M) linearly otherwise. Sorting paths by ascending maxY turns O(M²) into O(M).
 */
function sortByMaxY(paths: Path[]): Path[] {
  const n = paths.length;
  if (n <= 16) return paths;
  const maxY = new Float64Array(n);
  const idx = new Int32Array(n);
  let sorted = true;
  for (let i = 0; i < n; i++) {
    const p = paths[i];
    let my = -Infinity;
    for (let k = 0; k < p.length; k++) {
      const y = p[k].Y;
      if (y > my) my = y;
    }
    maxY[i] = my;
    idx[i] = i;
    if (i > 0 && my < maxY[i - 1]) sorted = false;
  }
  if (sorted) return paths;
  idx.sort((a, b) => maxY[a] - maxY[b]);
  const out = new Array<Path>(n);
  for (let i = 0; i < n; i++) out[i] = paths[idx[i]];
  return out;
}

/** Filter `paths` to those whose AABB overlaps [minX, minY, maxX, maxY] in Clipper units. */
function filterByBounds(paths: Path[], minX: number, minY: number, maxX: number, maxY: number): Path[] {
  const out: Path[] = [];
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    if (p.length < 3) continue;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let k = 0; k < p.length; k++) {
      const { X, Y } = p[k];
      if (X < x0) x0 = X;
      if (X > x1) x1 = X;
      if (Y < y0) y0 = Y;
      if (Y > y1) y1 = Y;
    }
    if (x1 >= minX && x0 <= maxX && y1 >= minY && y0 <= maxY) out.push(p);
  }
  return out;
}

/** Precompute flat AABBs [minX, minY, maxX, maxY] in Clipper units for a list of paths. */
function computeBounds(paths: Path[]): Float64Array {
  const n = paths.length;
  const b = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) {
    const p = paths[i];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < p.length; k++) {
      const { X, Y } = p[k];
      if (X < x0) x0 = X;
      if (X > x1) x1 = X;
      if (Y < y0) y0 = Y;
      if (Y > y1) y1 = Y;
    }
    const o = i * 4;
    b[o] = x0;
    b[o + 1] = y0;
    b[o + 2] = x1;
    b[o + 3] = y1;
  }
  return b;
}

/**
 * Partition `paths` into connected components of AABBs expanded by `pad` (in Clipper units).
 * Returns null if partitioning is ineffective (too many giant paths spanning the whole map).
 */
function partitionComponents(paths: Path[], pad = 0): Path[][] | null {
  const n = paths.length;
  const bounds = computeBounds(paths);
  if (pad > 0) {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      bounds[o] -= pad;
      bounds[o + 1] -= pad;
      bounds[o + 2] += pad;
      bounds[o + 3] += pad;
    }
  }
  let gMinX = Infinity, gMinY = Infinity, gMaxX = -Infinity, gMaxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (bounds[o] < gMinX) gMinX = bounds[o];
    if (bounds[o + 1] < gMinY) gMinY = bounds[o + 1];
    if (bounds[o + 2] > gMaxX) gMaxX = bounds[o + 2];
    if (bounds[o + 3] > gMaxY) gMaxY = bounds[o + 3];
  }
  const spanX = Math.max(1, gMaxX - gMinX);
  const spanY = Math.max(1, gMaxY - gMinY);
  const cellSize = Math.max(25 * S, Math.sqrt((spanX * spanY) / Math.max(1, n)) * 1.5);
  const invCell = 1 / cellSize;
  const cols = Math.min(256, Math.max(1, Math.ceil(spanX * invCell)));
  const rows = Math.min(256, Math.max(1, Math.ceil(spanY * invCell)));
  const sx = cols / (spanX + 1);
  const sy = rows / (spanY + 1);

  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (a: number) => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const cells = new Map<number, number[]>();
  let huge = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const x0 = bounds[o], y0 = bounds[o + 1], x1 = bounds[o + 2], y1 = bounds[o + 3];
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor((x0 - gMinX) * sx)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor((x1 - gMinX) * sx)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor((y0 - gMinY) * sy)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor((y1 - gMinY) * sy)));
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > 128) {
      huge++;
      if (huge > 8) return null;
    }
    for (let r = r0; r <= r1; r++) {
      const rOff = r * cols;
      for (let c = c0; c <= c1; c++) {
        const key = rOff + c;
        let list = cells.get(key);
        if (!list) cells.set(key, (list = [i]));
        else {
          for (let k = 0; k < list.length; k++) {
            const j = list[k];
            const jo = j * 4;
            if (x1 >= bounds[jo] && x0 <= bounds[jo + 2] && y1 >= bounds[jo + 1] && y0 <= bounds[jo + 3]) unite(i, j);
          }
          list.push(i);
        }
      }
    }
  }

  const comps = new Map<number, Path[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let list = comps.get(r);
    if (!list) comps.set(r, (list = []));
    list.push(paths[i]);
  }
  if (comps.size <= 2) return null;
  return [...comps.values()];
}

/**
 * Spatial AABB connected-components union for large polygon sets.
 * Components whose bounding boxes never overlap cannot intersect or nest, so uniting each
 * component independently is mathematically identical while keeping Clipper's AEL tiny.
 */
function unionClustered(paths: Path[]): Path[] {
  const comps = partitionComponents(paths, 0);
  if (!comps) return clipDirect(CT.ctUnion, paths);
  const clipper = new Clipper();
  const result: Path[] = [];
  const tmp: Path[] = [];
  for (let ci = 0; ci < comps.length; ci++) {
    clipper.Clear();
    clipper.AddPaths(sortByMaxY(comps[ci]), PT.ptSubject, true);
    tmp.length = 0;
    clipper.Execute(CT.ctUnion, tmp, PF.pftNonZero, PF.pftNonZero);
    const cleaned = Clipper.CleanPolygons(tmp, 0.02 * S);
    for (let k = 0; k < cleaned.length; k++) if (cleaned[k].length > 2) result.push(cleaned[k]);
  }
  return result;
}

function clipDirect(type: number, subject: Path[], other: Path[] = []): Path[] {
  const c = new Clipper();
  c.AddPaths(sortByMaxY(subject), PT.ptSubject, true);
  if (other.length) c.AddPaths(sortByMaxY(other), PT.ptClip, true);
  const out: Path[] = [];
  c.Execute(type, out, PF.pftNonZero, PF.pftNonZero);
  return Clipper.CleanPolygons(out, 0.02 * S).filter((p: Path) => p.length > 2);
}

function clip(type: number, subject: Path[], other: Path[] = []): Path[] {
  if (!subject.length && !other.length) return [];
  if (type === CT.ctUnion) {
    const all = other.length ? [...subject, ...other] : subject;
    if (all.length > 96) return unionClustered(all);
    return clipDirect(CT.ctUnion, all);
  }
  return clipDirect(type, subject, other);
}

const union = (a: Path[], b: Path[] = []) => clip(CT.ctUnion, a, b);
const minus = (a: Path[], b: Path[]) => (a.length ? (b.length ? clipDirect(CT.ctDifference, a, b) : clip(CT.ctUnion, a)) : []);
const inter = (a: Path[], b: Path[]) => (a.length && b.length ? clipDirect(CT.ctIntersection, a, b) : []);

/** Intersection directly to ExPolygons in one Clipper call (avoids inter() + polygons() double pass). */
function interPolygons(a: Path[], b: Path[], cleanDist = 0.02): Spot[][][] {
  if (!a.length || !b.length) return [];
  const c = new Clipper();
  c.AddPaths(sortByMaxY(a), PT.ptSubject, true);
  c.AddPaths(sortByMaxY(b), PT.ptClip, true);
  const tree = new PolyTree();
  c.Execute(CT.ctIntersection, tree, PF.pftNonZero, PF.pftNonZero);
  const ex = JS.PolyTreeToExPolygons(tree) as Island[];
  const cleanTol = cleanDist * S;
  const out: Spot[][][] = [];
  for (let i = 0; i < ex.length; i++) {
    const item = ex[i];
    const outer = Clipper.CleanPolygon(item.outer, cleanTol);
    if (outer.length <= 2) continue;
    const rings: Spot[][] = [fromC(outer)];
    for (let h = 0; h < item.holes.length; h++) {
      const hole = Clipper.CleanPolygon(item.holes[h], cleanTol);
      if (hole.length > 2) rings.push(fromC(hole));
    }
    out.push(rings);
  }
  return out;
}

function growOnce(paths: Path[], d: number, join: number): Path[] {
  const absD = Math.abs(d);
  // Keep 3 cm precision for street/kerb offsets (<= 2 m), scale gracefully for wide 14–30 m buffers
  const arcTol = (absD > 2 ? Math.max(0.03, absD * 0.02) : 0.03) * S;
  if (paths.length > 48) {
    const comps = partitionComponents(paths, d > 0 ? d * S + 1 : 0);
    if (comps) {
      const result: Path[] = [];
      const tmp: Path[] = [];
      for (let i = 0; i < comps.length; i++) {
        const o = new ClipperOffset(3, arcTol);
        o.AddPaths(sortByMaxY(comps[i]), join, ET.etClosedPolygon);
        tmp.length = 0;
        o.Execute(tmp, d * S);
        for (let k = 0; k < tmp.length; k++) result.push(tmp[k]);
      }
      return result;
    }
  }
  const o = new ClipperOffset(3, arcTol);
  o.AddPaths(sortByMaxY(paths), join, ET.etClosedPolygon);
  const out: Path[] = [];
  o.Execute(out, d * S);
  return out;
}

function grow(paths: Path[], d: number, join: number = JT.jtRound): Path[] {
  if (!paths.length) return [];
  // Large positive round offsets on dense building sets (e.g. 14 m / 30 m): exact Minkowski staging
  // B(r1) + B(r2) = B(r1 + r2) collapses adjacent buildings into blocks early, avoiding O(N²) overlap blowups.
  if (d > 5 && join === JT.jtRound && paths.length > 128) {
    let cur = paths;
    let rem = d;
    for (const step of [3, 5]) {
      if (rem <= step + 1) break;
      cur = growOnce(cur, step, join);
      rem -= step;
      if (cur.length <= 48) break;
    }
    return growOnce(cur, rem, join);
  }
  return growOnce(paths, d, join);
}

function thick(lines: number[][][], width: number, end: number = ET.etOpenRound) {
  if (!lines.length) return [];
  const o = new ClipperOffset(2, 0.05 * S);
  o.AddPaths(sortByMaxY(lines.map(toC)), JT.jtRound, end);
  const out: Path[] = [];
  o.Execute(out, (width / 2) * S);
  return out;
}

interface Island { outer: Path; holes: Path[] }
function polygons(paths: Path[]): Spot[][][] {
  if (!paths.length) return [];
  const c = new Clipper();
  c.AddPaths(sortByMaxY(paths), PT.ptSubject, true);
  const tree = new PolyTree();
  c.Execute(CT.ctUnion, tree, PF.pftNonZero, PF.pftNonZero);
  return JS.PolyTreeToExPolygons(tree).map((p: Island) => [fromC(p.outer), ...p.holes.map(fromC)]).filter((p: Spot[][]) => p[0].length > 2);
}

/** Signed shoelace area matching Clipper.Area (positive = CCW in Clipper coordinates). */
function signedArea(ring: Spot[]) {
  const n = ring.length;
  if (n < 3) return 0;
  let a = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return -a * 0.5;
}

const orient = (ring: Spot[]) => (signedArea(ring) >= 0 ? ring : [...ring].reverse());
const area = (ring: Spot[]) => Math.abs(signedArea(ring));
const open = (ring: Spot[]) => {
  const [a, b] = [ring[0], ring[ring.length - 1]];
  return Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.01 ? ring.slice(0, -1) : ring;
};
const inside = ([x, z]: number[], ring: number[][]) => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    const az = a[1], bz = b[1];
    if (az > z !== bz > z && x < ((b[0] - a[0]) * (z - az)) / (bz - az) + a[0]) c = !c;
  }
  return c;
};

/** Flat CSR row index for fast, allocation-free point-in-polygon queries. */
interface PolyIndex {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  row0: number;
  rowCount: number;
  rowOffset: Int32Array;
  /** Packed 5 doubles per edge: [az, bz, ax, invSlope, maxX] */
  edges: Float64Array;
}

const polyCache = new WeakMap<Path[], PolyIndex>();
const ROW = 4;
const INV_ROW = 1 / ROW;
const EMPTY_INDEX: PolyIndex = {
  minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity,
  row0: 0, rowCount: 0, rowOffset: new Int32Array(1), edges: new Float64Array(0),
};

function buildPolyIndex(paths: Path[]): PolyIndex {
  if (!paths.length) return EMPTY_INDEX;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let edgeCount = 0;
  for (let p = 0; p < paths.length; p++) {
    const ring = paths[p];
    const n = ring.length;
    if (n < 3) continue;
    edgeCount += n;
    for (let i = 0; i < n; i++) {
      const x = ring[i].X * INV_S;
      const z = ring[i].Y * INV_S;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!edgeCount || !Number.isFinite(minZ)) return EMPTY_INDEX;

  const row0 = Math.floor(minZ * INV_ROW);
  const row1 = Math.floor(maxZ * INV_ROW);
  const rowCount = row1 - row0 + 1;
  const counts = new Int32Array(rowCount);

  // Pass 1: count non-horizontal edges per row
  for (let p = 0; p < paths.length; p++) {
    const ring = paths[p];
    const n = ring.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[i + 1 < n ? i + 1 : 0];
      if (a.Y === b.Y) continue;
      const az = a.Y * INV_S;
      const bz = b.Y * INV_S;
      const lo = Math.floor((az < bz ? az : bz) * INV_ROW) - row0;
      const hi = Math.floor((az > bz ? az : bz) * INV_ROW) - row0;
      for (let r = lo; r <= hi; r++) counts[r]++;
    }
  }

  const rowOffset = new Int32Array(rowCount + 1);
  let total = 0;
  for (let r = 0; r < rowCount; r++) {
    rowOffset[r] = total;
    total += counts[r];
  }
  rowOffset[rowCount] = total;

  const cursor = rowOffset.slice(0, rowCount);
  const edges = new Float64Array(total * 5);

  // Pass 2: fill flat CSR edge buffer
  for (let p = 0; p < paths.length; p++) {
    const ring = paths[p];
    const n = ring.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[i + 1 < n ? i + 1 : 0];
      if (a.Y === b.Y) continue;
      const ax = a.X * INV_S, az = a.Y * INV_S;
      const bx = b.X * INV_S, bz = b.Y * INV_S;
      const invSlope = (bx - ax) / (bz - az);
      const exMax = ax > bx ? ax : bx;
      const lo = Math.floor((az < bz ? az : bz) * INV_ROW) - row0;
      const hi = Math.floor((az > bz ? az : bz) * INV_ROW) - row0;
      for (let r = lo; r <= hi; r++) {
        const o = cursor[r]++ * 5;
        edges[o] = az;
        edges[o + 1] = bz;
        edges[o + 2] = ax;
        edges[o + 3] = invSlope;
        edges[o + 4] = exMax;
      }
    }
  }

  return { minX, maxX, minZ, maxZ, row0, rowCount, rowOffset, edges };
}

function getPolyIndex(paths: Path[]): PolyIndex {
  let idx = polyCache.get(paths);
  if (!idx) polyCache.set(paths, (idx = buildPolyIndex(paths)));
  return idx;
}

function insideAnyXY(x: number, z: number, paths: Path[]) {
  const idx = getPolyIndex(paths);
  if (x < idx.minX || x > idx.maxX || z < idx.minZ || z > idx.maxZ) return false;
  const r = Math.floor(z * INV_ROW) - idx.row0;
  if (r < 0 || r >= idx.rowCount) return false;
  const edges = idx.edges;
  const end = idx.rowOffset[r + 1] * 5;
  let c = false;
  for (let o = idx.rowOffset[r] * 5; o < end; o += 5) {
    if (x >= edges[o + 4]) continue;
    const az = edges[o], bz = edges[o + 1];
    if ((az > z) !== (bz > z) && x < edges[o + 2] + (z - az) * edges[o + 3]) c = !c;
  }
  return c;
}

function insideAny([x, z]: number[], paths: Path[]) {
  return insideAnyXY(x, z, paths);
}

/**
 * Exact scanline rasterization of Clipper paths onto a regular grid `(x0 + i*step, z0 + j*step)`.
 * Matches `insideAny([x0 + i*step, z0 + j*step], paths)` identically while avoiding O(N*M) queries.
 */
function rasterizePolygonsToGrid(
  paths: Path[],
  x0: number,
  z0: number,
  step: number,
  columns: number,
  rows: number,
  onSpan: (rowBase: number, iStart: number, iEnd: number) => void,
) {
  if (!paths.length) return;
  const invStep = 1 / step;
  let minZ = Infinity, maxZ = -Infinity;
  for (let p = 0; p < paths.length; p++) {
    const ring = paths[p];
    for (let i = 0; i < ring.length; i++) {
      const z = ring[i].Y * INV_S;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  const jMin = Math.max(0, Math.ceil((minZ - z0) * invStep));
  const jMax = Math.min(rows - 1, Math.floor((maxZ - z0) * invStep));
  if (jMin > jMax) return;

  const spanRows = jMax - jMin + 1;
  const buckets: number[][] = new Array(spanRows);

  for (let p = 0; p < paths.length; p++) {
    const ring = paths[p];
    const n = ring.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[i + 1 < n ? i + 1 : 0];
      if (a.Y === b.Y) continue;
      const ax = a.X * INV_S, az = a.Y * INV_S;
      const bx = b.X * INV_S, bz = b.Y * INV_S;
      const zLo = az < bz ? az : bz;
      const zHi = az > bz ? az : bz;
      const rStart = Math.max(jMin, Math.ceil((zLo - z0) * invStep));
      const rEnd = Math.min(jMax, Math.floor((zHi - z0) * invStep));
      if (rStart > rEnd) continue;
      const invSlope = (bx - ax) / (bz - az);
      for (let j = rStart; j <= rEnd; j++) {
        const z = z0 + j * step;
        if ((az > z) === (bz > z)) continue;
        const xCross = ax + (z - az) * invSlope;
        const bi = j - jMin;
        let row = buckets[bi];
        if (!row) buckets[bi] = [xCross];
        else row.push(xCross);
      }
    }
  }

  for (let bi = 0; bi < spanRows; bi++) {
    const xs = buckets[bi];
    if (!xs || xs.length < 2) continue;
    const len = xs.length;
    if (len === 2) {
      if (xs[0] > xs[1]) {
        const tmp = xs[0];
        xs[0] = xs[1];
        xs[1] = tmp;
      }
    } else if (len <= 16) {
      for (let k = 1; k < len; k++) {
        const v = xs[k];
        let m = k - 1;
        while (m >= 0 && xs[m] > v) { xs[m + 1] = xs[m]; m--; }
        xs[m + 1] = v;
      }
    } else {
      xs.sort((a, b) => a - b);
    }
    const rowBase = (jMin + bi) * columns;
    for (let k = 0; k + 1 < len; k += 2) {
      const xa = xs[k];
      const xb = xs[k + 1];
      let i0 = Math.max(0, Math.ceil((xa - x0) * invStep));
      while (i0 > 0 && x0 + (i0 - 1) * step >= xa) i0--;
      while (i0 < columns && x0 + i0 * step < xa) i0++;
      let i1 = Math.min(columns - 1, Math.floor((xb - x0) * invStep));
      while (i1 >= i0 && x0 + i1 * step >= xb) i1--;
      if (i1 >= i0) onSpan(rowBase, i0, i1);
    }
  }
}

const num = (v?: string) => (v === undefined ? undefined : Number.parseFloat(v));
const centre = (ring: number[][]): Spot => [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];

/** Largest inward offset that leaves something. */
function inradius(paths: Path[]) {
  if (!paths.length) return 0;
  // Exact O(1) analytical fast path for 4-corner rectangles (most urban/favela houses)
  if (paths.length === 1 && paths[0].length === 4) {
    const r = paths[0];
    const ax = r[1].X - r[0].X, ay = r[1].Y - r[0].Y;
    const bx = r[2].X - r[1].X, by = r[2].Y - r[1].Y;
    const cx = r[3].X - r[2].X, cy = r[3].Y - r[2].Y;
    const dx = r[0].X - r[3].X, dy = r[0].Y - r[3].Y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    const lc = Math.hypot(cx, cy), ld = Math.hypot(dx, dy);
    if (la > 0 && lb > 0 && Math.abs(la - lc) < la * 0.02 && Math.abs(lb - ld) < lb * 0.02 && Math.abs(ax * bx + ay * by) < la * lb * 0.02) {
      const halfMin = Math.min(la, lb) * (0.5 * INV_S);
      return halfMin > 40 ? 40 : halfMin;
    }
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let p = 0; p < paths.length; p++) {
    const ring = paths[p];
    for (let i = 0; i < ring.length; i++) {
      const { X, Y } = ring[i];
      if (X < minX) minX = X;
      if (X > maxX) maxX = X;
      if (Y < minY) minY = Y;
      if (Y > maxY) maxY = Y;
    }
  }
  let lo = 0;
  let hi = Math.min(40, (maxX - minX) * (0.5 * INV_S), (maxY - minY) * (0.5 * INV_S));
  if (hi <= 0.05) return 0;
  const iters = Math.max(1, Math.min(14, Math.ceil(Math.log2(hi / 0.00244))));
  const minArea = 0.05 * S * S;
  const out: Path[] = [];
  for (let i = 0; i < iters; i++) {
    const mid = (lo + hi) * 0.5;
    const o = new ClipperOffset(3, 0.03 * S);
    o.AddPaths(paths, JT.jtMiter, ET.etClosedPolygon);
    out.length = 0;
    o.Execute(out, -mid * S);
    let ok = false;
    for (let k = 0; k < out.length; k++) {
      if (Math.abs(Clipper.Area(out[k])) > minArea) {
        ok = true;
        break;
      }
    }
    if (ok) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** To centimetres, without negative zeros */
const r2 = (v: number) => Math.round(v * 100) / 100 + 0;

/** Roof as flat-in-plan faces: rings of [x, y, z]. */
function roofFaces(
  p: Spot[][],
  y0: number,
  shape: string,
  h: number,
  t: Record<string, string | undefined> = {},
  knownInner?: number,
): { faces: Peak[][][]; wall?: Spot[][]; tops?: number[][]; solid?: boolean } {
  const flat = (rings: Spot[][], y: number) => [rings.map((r) => r.map(([x, z]): Peak => [x, y, z]))];
  if (h < 0.15 || shape === 'flat') return { faces: flat(p, y0) };
  const outer = p[0];
  if (['pyramidal', 'cone', 'spire', 'onion'].includes(shape) && p.length === 1) {
    const [cx, cz] = centre(outer);
    return { faces: outer.map((a, i) => { const b = outer[(i + 1) % outer.length]; return [[[a[0], y0, a[1]], [b[0], y0, b[1]], [cx, y0 + h, cz]] as Peak[]]; }), solid: true };
  }
  if (shape === 'dome' && p.length === 1) {
    const [cx, cz] = centre(outer);
    const faces: Peak[][][] = [];
    const N = 5;
    const ring = (k: number) => outer.map(([x, z]): Peak => { const a = (k / N) * Math.PI * 0.5; const c = Math.cos(a); return [cx + (x - cx) * c, y0 + h * Math.sin(a), cz + (z - cz) * c]; });
    for (let k = 0; k < N; k++) {
      const [lo, hi] = [ring(k), ring(k + 1)];
      lo.forEach((a, i) => { const j = (i + 1) % lo.length; faces.push(k === N - 1 ? [[a, lo[j], hi[i]]] : [[a, lo[j], hi[j], hi[i]]]); });
    }
    return { faces, solid: true };
  }
  const paths = p.map(toC);
  // Sloped in steps: each step is the ring between one outline and the next smaller one
  const stepped = (levels: [inset: number, top: number][]) => {
    const faces: Peak[][][] = [];
    let from = paths;
    let y = y0;
    for (const [inset, top] of levels) {
      const to = grow(paths, -inset, JT.jtMiter);
      if (!to.length) break;
      const high = new Set<number>();
      for (let ti = 0; ti < to.length; ti++) {
        const tr = to[ti];
        for (let tj = 0; tj < tr.length; tj++) high.add((tr[tj].X + 16777216) * 33554432 + (tr[tj].Y + 16777216));
      }
      const c = new Clipper();
      c.AddPaths(from, PT.ptSubject, true);
      c.AddPaths(to, PT.ptClip, true);
      const tree = new PolyTree();
      c.Execute(CT.ctDifference, tree, PF.pftNonZero, PF.pftNonZero);
      for (const q of JS.PolyTreeToExPolygons(tree)) {
        faces.push([q.outer, ...q.holes].map((r: Path) => r.map((v): Peak => [v.X * INV_S, high.has((v.X + 16777216) * 33554432 + (v.Y + 16777216)) ? top : y, v.Y * INV_S])));
      }
      from = to;
      y = top;
    }
    for (const q of polygons(from)) faces.push(...flat(q, y));
    return { faces };
  };
  if (['gabled', 'round', 'skillion', 'half-hipped'].includes(shape)) {
    // Direction along the ridge
    let dir: Spot = [1, 0];
    let longest = 0;
    outer.forEach((a, i) => {
      const b = outer[(i + 1) % outer.length];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l > longest) { longest = l; dir = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; }
    });
    const bearing = num(t['roof:direction']);
    if (bearing !== undefined && Number.isFinite(bearing)) {
      const a = (bearing * Math.PI) / 180; // downhill compass direction
      dir = [Math.cos(a), Math.sin(a)]; // perpendicular to downhill (-sin, cos)
    } else {
      const span = (d: Spot) => { const v = outer.map(([x, z]) => x * d[0] + z * d[1]); return Math.max(...v) - Math.min(...v); };
      const other: Spot = [-dir[1], dir[0]];
      if ((span(other) > span(dir)) !== (t['roof:orientation'] === 'across')) dir = other;
    }
    const off = ([x, z]: Spot) => x * -dir[1] + z * dir[0];
    const v = outer.map(off);
    const [lo, hi] = [Math.min(...v), Math.max(...v)];
    const steps = shape === 'round' ? 6 : shape === 'skillion' ? 1 : 2;
    const height = (q: Spot) => {
      const s = (off(q) - lo) / (hi - lo || 1);
      if (shape === 'skillion') return y0 + h * (Number.isFinite(bearing) ? 1 - s : s);
      const e = Math.abs(2 * s - 1);
      return y0 + h * (shape === 'round' ? Math.sqrt(Math.max(0, 1 - e * e)) : 1 - e);
    };
    const faces: Peak[][][] = [];
    const cuts: number[] = [];
    for (let k = 0; k < steps; k++) {
      const [a, b] = [lo + ((hi - lo) * k) / steps, lo + ((hi - lo) * (k + 1)) / steps];
      if (k) cuts.push(a);
      const corner = (s: number, u: number): Spot => [dir[0] * s - dir[1] * u, dir[1] * s + dir[0] * u];
      const far = 5000;
      for (const q of interPolygons(paths, [toC(orient([corner(-far, a), corner(far, a), corner(far, b), corner(-far, b)]))])) {
        faces.push(q.map((r) => r.map((c): Peak => [c[0], height(c), c[1]])));
      }
    }
    // Walls must follow the slope, so they need a point wherever a fold crosses them
    const wall = p.map((r) => r.flatMap((a, i) => {
      const b = r[(i + 1) % r.length];
      const [oa, ob] = [off(a), off(b)];
      const extra = cuts.filter((c) => (c - oa) * (c - ob) < -1e-6).map((c) => (c - oa) / (ob - oa)).sort((m, n) => m - n);
      return [a, ...extra.map((s): Spot => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s])];
    }));
    return { faces, wall, tops: wall.map((r) => r.map(height)) };
  }
  const inner = knownInner ?? inradius(paths);
  if (shape === 'hipped' || shape === 'half-hipped') return stepped([[inner * 0.95, y0 + h]]);
  // Mansard and the like: steep slate, then a shallow zinc cap
  const inset = Math.min(1.5, inner * 0.45);
  return stepped([[inset, y0 + h * 0.8], [Math.min(inner * 0.9, 6), y0 + h]]);
}

/**
 * Mark each wall: 1 = shared with a neighbour, so blank and in need of no collision box, 0 = out of
 * reach, 2 and up = the car can hit it. The box must stay inside the outline, so it may be thin.
 */
function markWalls(b: Pick<Building, 'p' | 'solid'>, around: Path[], footprint: Path[]) {
  const all = b.p.map((f) => {
    const q: Spot[] = new Array(f.length >> 1);
    for (let i = 0; i < f.length; i += 2) q[i >> 1] = [f[i], f[i + 1]];
    return q;
  });
  const within = (x: number, z: number) => {
    let parity = 0;
    for (let g = 0; g < all.length; g++) {
      const ring = all[g];
      let c = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i], d = ring[j];
        if (a[1] > z !== d[1] > z && x < ((d[0] - a[0]) * (z - a[1])) / (d[1] - a[1]) + a[0]) c = !c;
      }
      if (c) parity ^= 1;
    }
    return parity === 1;
  };
  return all.map((ring, k) => {
    const near = insideAnyXY(ring[0][0], ring[0][1], around);
    let flags = '';
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const c = ring[i + 1 < n ? i + 1 : 0];
      const dx = c[0] - a[0], dz = c[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.05) { flags += '1'; continue; }
      const invLen = 1 / len;
      const ux = dx * invLen, uz = dz * invLen;
      const mx = (a[0] + c[0]) * 0.5, mz = (a[1] + c[1]) * 0.5;
      const shared = insideAnyXY(mx + uz * 0.4, mz - ux * 0.4, footprint);
      if (shared || !near || !b.solid || k > 0) { flags += shared ? '1' : '0'; continue; }
      let kind = 2;
      while (wallThickness(kind) > 0.3) {
        const t = wallThickness(kind);
        const x1 = a[0] + ux * 0.05 - uz * t, z1 = a[1] + uz * 0.05 + ux * t;
        const x2 = a[0] + ux * (len - 0.05) - uz * t, z2 = a[1] + uz * (len - 0.05) + ux * t;
        if (within(x1, z1) && within(x2, z2)) break;
        kind++;
      }
      flags += kind;
    }
    return flags;
  });
}

export { CT, Clipper, ClipperOffset, ET, JS, JT, PF, PT, PolyTree, S, area, centre, clip, computeBounds, filterByBounds, fromC, grow, inradius, inside, insideAny, insideAnyXY, inter, interPolygons, markWalls, minus, num, open, orient, polygons, r2, rasterizePolygonsToGrid, roofFaces, thick, toC, union };
