import { Vector3 } from 'three';
import type { Ground, GroundSample } from '../physics/ground';
import { Obstacle } from '../physics/obstacles';
import { clamp, lerp } from '../physics/util';
import { wallThickness } from './cityFile';
import { type Relief, Terrain } from './relief';

/** Rings of flat [x, z, x, z...] coordinates; the first is the outside, the rest are holes. */
export type Rings = number[][];
export type SurfaceKind = 'asphalt' | 'sett' | 'kerb' | 'grass' | 'park' | 'plaza' | 'walk' | 'lower' | 'backdrop' | 'base' | 'fan' | 'stream';

export interface Bridge {
  name: string;
  /** How much higher the middle is than the ends, m */
  rise: number;
  arches: number;
  a: [number, number];
  b: [number, number];
  width: number;
}

export type MapAtmosphere = 'night' | 'dusk';

export interface BackdropBox {
  x: number;
  y0: number;
  y1: number;
  z: number;
  w: number;
  d: number;
  /** Heading, radians */
  a: number;
  /** Wall colour, #rrggbb */
  c: string;
  /** Roof colour, #rrggbb */
  r: string;
  /** Optional hero landmark / monument uplight glow hint */
  glow?: boolean;
}

export interface CityMap {
  name: string;
  credit: string;
  /** Optional default atmosphere hint ('night' = Deep Night Cyberpunk, 'dusk' = Neon Dusk) */
  atmosphere?: MapAtmosphere;
  /** Places named on the minimap */
  labels: { x: number; z: number; text: string }[];
  level: { lowerQuay: number; water: number };
  /** x0, z0, x1, z1 of the driveable area */
  bounds: [number, number, number, number];
  start: { x: number; z: number; heading: number };
  surfaces: { k: SurfaceKind; p: Rings }[];
  edges: { bridge: number; pts: number[] }[];
  lowerEdges: number[][];
  buildings: Building[];
  bridges: Bridge[];
  trees: [number, number, number, number][];
  lamps: [number, number][];
  benches: [number, number][];
  bollards: [number, number][];
  fence: number[][];
  hedge: number[][];
  /** x, z, heading, street width */
  crossings: number[][];
  dashes: number[][];
  cars: number[][];
  hoardings: number[][];
  streets: { n: string; p: number[] }[];
  /** Hills, for a town that is not flat. Heights in the map are then heights in the world. */
  relief?: Relief;
  /** Coarser hills, out to the horizon */
  horizon?: Relief;
  /** Distant 3D scenery boxes (favelas, skyline, landmarks) rendered in coarse merged batches */
  backdrop?: BackdropBox[];
}

/** Rendered, with a shop, bare rubble, modern house, metal hall, rubble church, neo-Gothic town hall, garden wall */
export type VillageStyle = 'village' | 'shop' | 'rubble' | 'villa' | 'shed' | 'church' | 'hall' | 'wall';
export type Roof = 'canal' | 'slate' | 'metal' | 'gravel';

export interface Building {
  s: 'haussmann' | 'old' | 'civic' | 'gothic' | VillageStyle;
  y0: number;
  /** Eaves */
  y1: number;
  p: Rings;
  /** Height of each wall corner where the roof slopes down to it */
  t?: number[][];
  /** Roof faces, rings of [x, y, z, ...] */
  r: Rings[];
  /** 1 = mansard roof: gets dormers */
  m?: number;
  c?: string;
  /** Roof covering and its colour, for the village styles */
  rm?: Roof;
  rc?: string;
  /** 1 = stands on the ground */
  solid?: number;
  /**
   * Per ring, one character per wall: 1 when a neighbour covers it, 0 when it is open but out of
   * reach, 2 and up for walls the car can hit, thinner each time
   */
  w: string[];
}

export const KERB = 0.1;
const CELL = 0.25;
const KINDS: Record<SurfaceKind, number> = { base: 0, lower: 0, backdrop: 0, asphalt: 1, sett: 2, kerb: 3, walk: 3, plaza: 4, park: 5, grass: 6, fan: 2, stream: 8 };
const FIELD = 7; // whatever a map with hills leaves uncovered
const FEEL: [grip: number, drag: number, kind: GroundSample['kind'], rough: number][] = [
  [0.4, 20, 'grass', 0], // water, lower quay
  [1, 1, 'asphalt', 0],
  [0.86, 1.3, 'cobbles', 0.003],
  [0.95, 1.1, 'asphalt', 0],
  [0.88, 1.2, 'cobbles', 0.001],
  [0.72, 2.1, 'dirt', 0.013],
  [0.5, 5, 'grass', 0.012],
  [0.6, 4, 'grass', 0.006],
  [0.4, 30, 'grass', 0.01],
];

const carriageway = (kind: number) => kind === 1 || kind === 2 || kind === 5 || kind >= FIELD;

/** Call `span(row, from, to)` for every run of cell centres inside a polygon. */
function scan(rings: Rings, x0: number, z0: number, columns: number, lines: number, span: (row: number, from: number, to: number) => void) {
  const invCell = 1 / CELL;
  let minR = lines;
  let maxR = -1;
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    for (let i = 1; i < ring.length; i += 2) {
      const rz = (ring[i] - z0) * invCell - 0.5;
      const lo = Math.ceil(rz);
      const hi = Math.floor(rz);
      if (lo < minR) minR = lo;
      if (hi > maxR) maxR = hi;
    }
  }
  if (minR < 0) minR = 0;
  if (maxR >= lines) maxR = lines - 1;
  if (minR > maxR) return;

  const spanLen = maxR - minR + 1;
  const crossings: (number[] | undefined)[] = new Array(spanLen);

  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    const len = ring.length;
    for (let i = 0; i < len; i += 2) {
      const j = i + 2 < len ? i + 2 : 0;
      let ax = (ring[i] - x0) * invCell - 0.5;
      let az = (ring[i + 1] - z0) * invCell - 0.5;
      let bx = (ring[j] - x0) * invCell - 0.5;
      let bz = (ring[j + 1] - z0) * invCell - 0.5;
      if (az === bz) continue;
      if (az > bz) {
        let t = ax; ax = bx; bx = t;
        t = az; az = bz; bz = t;
      }
      const rStart = Math.max(minR, Math.ceil(az));
      const rEnd = Math.min(maxR, bz > Math.floor(bz) ? Math.floor(bz) : bz - 1);
      if (rStart > rEnd) continue;
      const slope = (bx - ax) / (bz - az);
      let xAt = ax + slope * (rStart - az);
      for (let r = rStart; r <= rEnd; r++, xAt += slope) {
        const idx = r - minR;
        const row = crossings[idx];
        if (row) row.push(xAt);
        else crossings[idx] = [xAt];
      }
    }
  }

  const maxCol = columns - 1;
  for (let bi = 0; bi < spanLen; bi++) {
    const c = crossings[bi];
    if (!c) continue;
    const clen = c.length;
    if (clen === 2) {
      let a = c[0], b = c[1];
      if (a > b) { const t = a; a = b; b = t; }
      const from = a > 0 ? Math.ceil(a) : 0;
      const to = b < maxCol ? Math.floor(b) : maxCol;
      if (to >= from) span(minR + bi, from, to);
    } else {
      if (clen <= 16) {
        for (let k = 1; k < clen; k++) {
          const v = c[k];
          let m = k - 1;
          while (m >= 0 && c[m] > v) { c[m + 1] = c[m]; m--; }
          c[m + 1] = v;
        }
      } else {
        c.sort((a, b) => a - b);
      }
      const r = minR + bi;
      for (let i = 0; i + 1 < clen; i += 2) {
        const from = c[i] > 0 ? Math.ceil(c[i]) : 0;
        const to = c[i + 1] < maxCol ? Math.floor(c[i + 1]) : maxCol;
        if (to >= from) span(r, from, to);
      }
    }
  }
}

/** Vertical snap margin below a rooftop deck within which `sampleAt()` catches a landing car, m */
export const ROOF_SNAP_MARGIN = 1.35;
const ROOF_CELL = 32;
const INV_ROOF_CELL = 1 / ROOF_CELL;

interface RoofPatch {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly minY: number;
  readonly maxY: number;
  readonly flat: boolean;
  /** Plane height y = ax * x + az * z + c (for flat roofs ax = az = 0, c = roofY) */
  readonly ax: number;
  readonly az: number;
  readonly c: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  /** Flat 2D [x0, z0, x1, z1, ...] rings; ring 0 is outer boundary, rings 1+ are courtyard holes */
  readonly rings: Float64Array[];
}

/** Zero-allocation even-odd point-in-rings test over flat 2D [x0, z0, ...] rings (respects courtyard holes). */
export function pointInRings(x: number, z: number, rings: readonly (readonly number[] | Float64Array)[]): boolean {
  let inside = false;
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    const len = ring.length;
    if (len < 6) continue;
    let jx = ring[len - 2];
    let jz = ring[len - 1];
    for (let i = 0; i < len; i += 2) {
      const ix = ring[i];
      const iz = ring[i + 1];
      if ((iz > z) !== (jz > z) && x < ((jx - ix) * (z - iz)) / (jz - iz) + ix) {
        inside = !inside;
      }
      jx = ix;
      jz = iz;
    }
  }
  return inside;
}

/** Streets, pavements, kerbs, humped bridges and landable building rooftops, looked up in fine spatial grids. */
export class CityGround implements Ground {
  private readonly columns: number;
  private readonly lines: number;
  private readonly kinds: Uint8Array;
  private readonly x0: number;
  private readonly z0: number;
  readonly terrain?: Terrain;
  readonly horizon?: Terrain;
  private readonly spans: { x: number; z: number; dx: number; dz: number; length: number; half: number; rise: number; minX: number; maxX: number; minZ: number; maxZ: number }[];
  private readonly roofs: RoofPatch[] = [];
  private readonly roofCols: number = 0;
  private readonly roofRows: number = 0;
  private readonly roofX0: number = 0;
  private readonly roofZ0: number = 0;
  private readonly roofOffsets: Int32Array = new Int32Array(0);
  private readonly roofIndices: Int32Array = new Int32Array(0);

  constructor(private readonly map: Pick<CityMap, 'bounds' | 'surfaces' | 'bridges' | 'level' | 'relief' | 'horizon'> & { buildings?: Building[] }) {
    const [x0, z0, x1, z1] = map.bounds;
    this.x0 = x0;
    this.z0 = z0;
    const w = (this.columns = Math.ceil((x1 - x0) / CELL));
    const h = (this.lines = Math.ceil((z1 - z0) / CELL));
    const kinds = (this.kinds = new Uint8Array(w * h));
    let minRow = h, maxRow = -1;
    for (let si = 0; si < map.surfaces.length; si++) {
      const s = map.surfaces[si];
      const kind = KINDS[s.k];
      if (kind) scan(s.p, x0, z0, w, h, (r, a, b) => {
        if (r < minRow) minRow = r;
        if (r > maxRow) maxRow = r;
        kinds.fill(kind, r * w + a, r * w + b + 1);
      });
    }
    const hasRelief = !!map.relief;
    this.closeCracks(hasRelief, minRow, maxRow);
    if (map.relief) {
      if (map.horizon) this.horizon = new Terrain(map.horizon);
      this.terrain = new Terrain(map.relief, this.horizon);
    }

    this.spans = map.bridges.map((b) => {
      const length = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
      const half = b.width / 2 + 9;
      const pad = half + 0.5;
      return {
        x: b.a[0], z: b.a[1], dx: (b.b[0] - b.a[0]) / length, dz: (b.b[1] - b.a[1]) / length, length, half, rise: b.rise,
        minX: Math.min(b.a[0], b.b[0]) - pad, maxX: Math.max(b.a[0], b.b[0]) + pad,
        minZ: Math.min(b.a[1], b.b[1]) - pad, maxZ: Math.max(b.a[1], b.b[1]) + pad,
      };
    });

    if (map.buildings?.length) {
      const built = this.buildRoofIndex(map.buildings);
      this.roofs = built.roofs;
      this.roofCols = built.cols;
      this.roofRows = built.rows;
      this.roofX0 = built.x0;
      this.roofZ0 = built.z0;
      this.roofOffsets = built.offsets;
      this.roofIndices = built.indices;
    }
  }

  /** Build a zero-alloc flat CSR spatial hash grid over all solid/flat and gently-sloped building roofs. */
  private buildRoofIndex(buildings: Building[]) {
    const roofs: RoofPatch[] = [];
    let gMinX = Infinity;
    let gMaxX = -Infinity;
    let gMinZ = Infinity;
    let gMaxZ = -Infinity;

    const pushFlat = (rings: Float64Array[], roofY: number, minX: number, maxX: number, minZ: number, maxZ: number) => {
      if (maxX - minX < 2.2 || maxZ - minZ < 2.2) return;
      roofs.push({
        minX, maxX, minZ, maxZ,
        minY: roofY, maxY: roofY,
        flat: true,
        ax: 0, az: 0, c: roofY,
        nx: 0, ny: 1, nz: 0,
        rings,
      });
      if (minX < gMinX) gMinX = minX;
      if (maxX > gMaxX) gMaxX = maxX;
      if (minZ < gMinZ) gMinZ = minZ;
      if (maxZ > gMaxZ) gMaxZ = maxZ;
    };

    for (let bi = 0; bi < buildings.length; bi++) {
      const b = buildings[bi];
      if (b.s === 'wall') continue;
      // Include ground-standing buildings AND solid elevated tower/podium tiers (e.g. Copacabana Palace upper wings)
      if (!b.solid && b.y1 - b.y0 < 1.8) continue;

      if (b.r.length > 0) {
        for (let fi = 0; fi < b.r.length; fi++) {
          const face = b.r[fi];
          const outer = face[0];
          if (!outer || outer.length < 9) continue;
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          let minY = Infinity, maxY = -Infinity;
          const rings: Float64Array[] = new Array(face.length);
          for (let ri = 0; ri < face.length; ri++) {
            const src = face[ri];
            const nPts = (src.length / 3) | 0;
            const flat = new Float64Array(nPts * 2);
            for (let k = 0; k < nPts; k++) {
              const rx = src[k * 3];
              const ry = src[k * 3 + 1];
              const rz = src[k * 3 + 2];
              flat[k * 2] = rx;
              flat[k * 2 + 1] = rz;
              if (ri === 0) {
                if (rx < minX) minX = rx;
                if (rx > maxX) maxX = rx;
                if (rz < minZ) minZ = rz;
                if (rz > maxZ) maxZ = rz;
              }
              if (ry < minY) minY = ry;
              if (ry > maxY) maxY = ry;
            }
            rings[ri] = flat;
          }
          if (maxX - minX < 2.2 || maxZ - minZ < 2.2) continue;

          if (maxY - minY <= 0.45) {
            pushFlat(rings, maxY, minX, maxX, minZ, maxZ);
          } else {
            // Fit plane to gently-sloped roof face (e.g. coastal villas) so landing cars never fall through
            const nPts = (outer.length / 3) | 0;
            const ox = outer[0], oy = outer[1], oz = outer[2];
            let bestArea = 0, bnx = 0, bny = 1, bnz = 0;
            for (let k = 1; k < nPts - 1; k++) {
              const ux = outer[k * 3] - ox, uy = outer[k * 3 + 1] - oy, uz = outer[k * 3 + 2] - oz;
              const vx = outer[(k + 1) * 3] - ox, vy = outer[(k + 1) * 3 + 1] - oy, vz = outer[(k + 1) * 3 + 2] - oz;
              const nx = uy * vz - uz * vy;
              const ny = uz * vx - ux * vz;
              const nz = ux * vy - uy * vx;
              const areaSq = nx * nx + ny * ny + nz * nz;
              if (areaSq > bestArea) {
                bestArea = areaSq;
                bnx = nx; bny = ny; bnz = nz;
              }
            }
            if (bestArea < 1e-4) continue;
            const invLen = (bny < 0 ? -1 : 1) / Math.sqrt(bestArea);
            bnx *= invLen; bny *= invLen; bnz *= invLen;
            if (bny < 0.72) continue; // skip near-vertical gables / steep mansard aprons
            const ax = -bnx / bny;
            const az = -bnz / bny;
            const c = oy - ax * ox - az * oz;
            roofs.push({
              minX, maxX, minZ, maxZ,
              minY, maxY,
              flat: false,
              ax, az, c,
              nx: bnx, ny: bny, nz: bnz,
              rings,
            });
            if (minX < gMinX) gMinX = minX;
            if (maxX > gMaxX) gMaxX = maxX;
            if (minZ < gMinZ) gMinZ = minZ;
            if (maxZ > gMaxZ) gMaxZ = maxZ;
          }
        }
      } else if (b.solid && b.y1 - b.y0 >= 2 && b.p.length > 0 && b.p[0].length >= 6) {
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        const rings = b.p.map((src, ri) => {
          const flat = Float64Array.from(src);
          if (ri === 0) {
            for (let k = 0; k < flat.length; k += 2) {
              const rx = flat[k], rz = flat[k + 1];
              if (rx < minX) minX = rx;
              if (rx > maxX) maxX = rx;
              if (rz < minZ) minZ = rz;
              if (rz > maxZ) maxZ = rz;
            }
          }
          return flat;
        });
        pushFlat(rings, b.y1, minX, maxX, minZ, maxZ);
      }
    }

    if (!roofs.length) {
      return { roofs, cols: 0, rows: 0, x0: 0, z0: 0, offsets: new Int32Array(0), indices: new Int32Array(0) };
    }

    const x0 = Math.floor(gMinX * INV_ROOF_CELL) * ROOF_CELL;
    const z0 = Math.floor(gMinZ * INV_ROOF_CELL) * ROOF_CELL;
    const cols = Math.max(1, Math.floor((gMaxX - x0) * INV_ROOF_CELL) + 1);
    const rows = Math.max(1, Math.floor((gMaxZ - z0) * INV_ROOF_CELL) + 1);
    const cellCount = cols * rows;
    const counts = new Int32Array(cellCount);

    for (let i = 0; i < roofs.length; i++) {
      const r = roofs[i];
      const c0 = Math.max(0, Math.floor((r.minX - x0) * INV_ROOF_CELL));
      const c1 = Math.min(cols - 1, Math.floor((r.maxX - x0) * INV_ROOF_CELL));
      const r0 = Math.max(0, Math.floor((r.minZ - z0) * INV_ROOF_CELL));
      const r1 = Math.min(rows - 1, Math.floor((r.maxZ - z0) * INV_ROOF_CELL));
      for (let rr = r0; rr <= r1; rr++) {
        const base = rr * cols;
        for (let cc = c0; cc <= c1; cc++) counts[base + cc]++;
      }
    }

    const offsets = new Int32Array(cellCount + 1);
    for (let i = 0; i < cellCount; i++) offsets[i + 1] = offsets[i] + counts[i];
    const indices = new Int32Array(offsets[cellCount]);
    counts.fill(0);

    for (let i = 0; i < roofs.length; i++) {
      const r = roofs[i];
      const c0 = Math.max(0, Math.floor((r.minX - x0) * INV_ROOF_CELL));
      const c1 = Math.min(cols - 1, Math.floor((r.maxX - x0) * INV_ROOF_CELL));
      const r0 = Math.max(0, Math.floor((r.minZ - z0) * INV_ROOF_CELL));
      const r1 = Math.min(rows - 1, Math.floor((r.maxZ - z0) * INV_ROOF_CELL));
      for (let rr = r0; rr <= r1; rr++) {
        const base = rr * cols;
        for (let cc = c0; cc <= c1; cc++) {
          const cell = base + cc;
          indices[offsets[cell] + counts[cell]++] = i;
        }
      }
    }

    return { roofs, cols, rows, x0, z0, offsets, indices };
  }

  /** Cells that fell between two polygons take the kind of a neighbour; optionally fill remaining 0s with FIELD in one sweep. */
  private closeCracks(fillField: boolean, minRow: number, maxRow: number) {
    const k = this.kinds;
    const w = this.columns;
    const len = k.length;
    if (maxRow < minRow) {
      if (fillField) k.fill(FIELD);
      return;
    }
    const startRow = Math.max(1, minRow);
    const endRow = Math.min(this.lines - 2, maxRow);
    const start = startRow * w;
    const end = (endRow + 1) * w;
    if (fillField) {
      if (start > 0) k.fill(FIELD, 0, start);
      for (let i = start; i < end; i++) {
        if (k[i] !== 0) continue;
        const l = k[i - 1];
        if (l !== 0 && l !== FIELD) {
          const r = k[i + 1];
          if (r !== 0 && r !== FIELD) { k[i] = l; continue; }
        }
        const u = k[i - w];
        if (u !== 0 && u !== FIELD) {
          const d = k[i + w];
          if (d !== 0 && d !== FIELD) { k[i] = u; continue; }
        }
        k[i] = FIELD;
      }
      if (end < len) k.fill(FIELD, end, len);
    } else {
      for (let i = start; i < end; i++) {
        if (k[i] !== 0) continue;
        const l = k[i - 1];
        if (l !== 0 && k[i + 1] !== 0) { k[i] = l; continue; }
        const u = k[i - w];
        if (u !== 0 && k[i + w] !== 0) k[i] = u;
      }
    }
  }

  private index(x: number, z: number) {
    const c = Math.floor((x - this.x0) * 4);
    const r = Math.floor((z - this.z0) * 4);
    return c < 0 || r < 0 || c >= this.columns || r >= this.lines ? -1 : r * this.columns + c;
  }

  /** 0 = off the streets (river, lower quay, beyond a flat map) */
  kindAt(x: number, z: number) {
    const i = this.index(x, z);
    return i < 0 ? (this.terrain ? FIELD : 0) : this.kinds[i];
  }

  /** Street, pavement, park or lawn, not river or open country */
  paved(x: number, z: number) {
    const kind = this.kindAt(x, z);
    return kind > 0 && kind < FIELD;
  }

  /** Height of streets: the hills and bridge humps; zero on flat land */
  hump(x: number, z: number) {
    return this.terrain ? this.terrain.at(x, z) + this.arch(x, z) : this.arch(x, z);
  }

  private nearBridge(x: number, z: number) {
    const spans = this.spans;
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i];
      if (x >= s.minX && x <= s.maxX && z >= s.minZ && z <= s.maxZ) return true;
    }
    return false;
  }

  private arch(x: number, z: number) {
    const spans = this.spans;
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i];
      if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
      const px = x - s.x;
      const pz = z - s.z;
      const t = (px * s.dx + pz * s.dz) / s.length;
      if (t <= 0 || t >= 1 || Math.abs(px * s.dz - pz * s.dx) > s.half) continue;
      const sn = Math.sin(Math.PI * t);
      return s.rise * sn * sn;
    }
    return 0;
  }

  /** Share of a cell and its neighbours that is raised, in sixteenths: this makes a kerb a short ramp */
  private raised(i: number) {
    const k = this.kinds;
    const w = this.columns;
    const j0 = i - w;
    const j2 = i + w;
    return (
      (carriageway(k[j0 - 1]) ? 0 : 1) + (carriageway(k[j0]) ? 0 : 2) + (carriageway(k[j0 + 1]) ? 0 : 1) +
      ((carriageway(k[i - 1]) ? 0 : 1) + (carriageway(k[i]) ? 0 : 2) + (carriageway(k[i + 1]) ? 0 : 1)) * 2 +
      (carriageway(k[j2 - 1]) ? 0 : 1) + (carriageway(k[j2]) ? 0 : 2) + (carriageway(k[j2 + 1]) ? 0 : 1)
    );
  }

  private kerbHeight(x: number, z: number) {
    const u = clamp((x - this.x0) * 4 - 0.5, 0, this.columns - 2);
    const v = clamp((z - this.z0) * 4 - 0.5, 0, this.lines - 2);
    const c = u | 0;
    const r = v | 0;
    const fu = u - c;
    const fv = v - r;
    const i = r * this.columns + c;
    const j = i + this.columns;
    return (lerp(lerp(this.raised(i), this.raised(i + 1), fu), lerp(this.raised(j), this.raised(j + 1), fu), fv) * KERB) * 0.0625;
  }

  private dirtBump(x: number, z: number, rough: number) {
    // Multi-frequency organic Portuguese rally washboard & shallow wheel-rut undulations:
    // macro crests (~4.8 m), mid washboard corrugations (~1.8 m), fine gravel grain (~0.75 m).
    // Peak slope stays ~0.075 (< 0.1425 kerb STEEP), giving crisp suspension feel with zero jitter spikes or kerb-pinch punctures.
    const macro = Math.sin(x * 1.3 + Math.cos(z * 0.9)) * Math.cos(z * 1.15 - Math.sin(x * 0.7));
    const washboard = Math.sin(x * 3.5 + z * 2.1 + Math.sin(z * 1.4) * 0.8);
    const fine = Math.sin(x * 8.4 - z * 6.7) * Math.cos(z * 7.3 + x * 5.2);
    return rough * (0.55 * macro + 0.30 * washboard + 0.15 * fine);
  }

  private localHeight(x: number, z: number, rough: number, kind = 0) {
    const kh = this.kerbHeight(x, z) + (this.spans.length ? this.arch(x, z) : 0);
    if (!rough) return kh;
    if (kind === 5) return kh + this.dirtBump(x, z, rough);
    return kh + rough * Math.sin(x * 21 + Math.sin(z * 7)) * Math.sin(z * 19 + Math.sin(x * 5));
  }

  sample(x: number, z: number, out?: GroundSample): GroundSample {
    const kind = this.kindAt(x, z);
    const feel = FEEL[kind];
    const grip = feel[0], drag = feel[1], name = feel[2], rough = feel[3];
    if (kind === 0) {
      if (out) {
        out.height = this.map.level.water;
        out.normal.set(0, 1, 0);
        out.grip = grip;
        out.drag = drag;
        out.kind = name;
        out.kerb = undefined;
        return out;
      }
      return { height: this.map.level.water, normal: new Vector3(0, 1, 0), grip, drag, kind: name };
    }
    const terrain = this.terrain;
    const e = 0.08;
    const inv2e = 1 / (2 * e);

    // Fast path: if the 4x4 neighbourhood around the sample is uniform carriageway/raised
    // and there are no bridge arches or roughness, kerbHeight is constant and slope is zero.
    let own: number;
    let nx: number;
    let nz: number;
    const u = (x - this.x0) * 4 - 0.5;
    const v = (z - this.z0) * 4 - 0.5;
    const c = Math.floor(u);
    const r = Math.floor(v);
    const w = this.columns;
    let uniform = false;
    let isCarr = false;
    if (rough === 0 && (this.spans.length === 0 || !this.nearBridge(x, z)) && c >= 2 && r >= 2 && c < w - 3 && r < this.lines - 3) {
      const k = this.kinds;
      const c0 = u - c < 0.32 ? c - 2 : c - 1;
      const c1 = u - c > 0.68 ? c + 3 : c + 2;
      const r0 = v - r < 0.32 ? r - 2 : r - 1;
      const r1 = v - r > 0.68 ? r + 3 : r + 2;
      isCarr = carriageway(k[r * w + c]);
      uniform = true;
      for (let rr = r0; rr <= r1 && uniform; rr++) {
        const base = rr * w;
        for (let cc = c0; cc <= c1; cc++) {
          if (carriageway(k[base + cc]) !== isCarr) {
            uniform = false;
            break;
          }
        }
      }
    }
    if (uniform) {
      own = isCarr ? 0 : KERB;
      nx = 0;
      nz = 0;
    } else {
      nx = (this.localHeight(x - e, z, rough, kind) - this.localHeight(x + e, z, rough, kind)) * inv2e;
      nz = (this.localHeight(x, z - e, rough, kind) - this.localHeight(x, z + e, rough, kind)) * inv2e;
      own = this.localHeight(x, z, rough, kind);
    }

    if (!terrain) {
      const invLen = 1 / Math.hypot(nx, 1, nz);
      if (out) {
        out.height = own;
        out.normal.set(nx * invLen, invLen, nz * invLen);
        out.grip = grip;
        out.drag = drag;
        out.kind = name;
        out.kerb = undefined;
        return out;
      }
      return { height: own, normal: new Vector3(nx * invLen, invLen, nz * invLen), grip, drag, kind: name };
    }
    const tx = (terrain.at(x - e, z) - terrain.at(x + e, z)) * inv2e;
    const tz = (terrain.at(x, z - e) - terrain.at(x, z + e)) * inv2e;
    const nnx = nx + tx, nnz = nz + tz;
    const invLen = 1 / Math.hypot(nnx, 1, nnz);
    const totalH = own + terrain.at(x, z);
    const kerbSlope = nx === 0 && nz === 0 ? 0 : Math.hypot(nx, nz);
    if (out) {
      out.height = totalH;
      out.normal.set(nnx * invLen, invLen, nnz * invLen);
      out.grip = grip;
      out.drag = drag;
      out.kind = name;
      if (out.kerb) {
        out.kerb.height = own;
        out.kerb.slope = kerbSlope;
      } else {
        out.kerb = { height: own, slope: kerbSlope };
      }
      return out;
    }
    return {
      height: totalH, normal: new Vector3(nnx * invLen, invLen, nnz * invLen), grip, drag, kind: name,
      kerb: { height: own, slope: kerbSlope },
    };
  }

  /**
   * Altitude-aware ground sampling supporting solid landable building rooftops (100% zero-alloc with `out`).
   * When `(x, z)` lies inside a solid/flat building roof polygon and `y >= roofY - 1.35`, returns that rooftop;
   * otherwise falls back identically to `sample(x, z, out)`.
   */
  sampleAt(x: number, y: number, z: number, out?: GroundSample): GroundSample {
    const cols = this.roofCols;
    if (cols > 0) {
      const c = Math.floor((x - this.roofX0) * INV_ROOF_CELL);
      const r = Math.floor((z - this.roofZ0) * INV_ROOF_CELL);
      if (c >= 0 && r >= 0 && c < cols && r < this.roofRows) {
        const cell = r * cols + c;
        const start = this.roofOffsets[cell];
        const end = this.roofOffsets[cell + 1];
        if (start < end) {
          const roofs = this.roofs;
          const indices = this.roofIndices;
          let bestPatch: RoofPatch | null = null;
          let bestY = -Infinity;
          for (let i = start; i < end; i++) {
            const p = roofs[indices[i]];
            if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
            if (y < p.minY - ROOF_SNAP_MARGIN) continue;
            if (!pointInRings(x, z, p.rings)) continue;
            const ry = p.flat ? p.c : clamp(p.ax * x + p.az * z + p.c, p.minY, p.maxY);
            if (y >= ry - ROOF_SNAP_MARGIN && ry > bestY) {
              bestY = ry;
              bestPatch = p;
            }
          }
          if (bestPatch !== null) {
            if (out) {
              out.height = bestY;
              out.normal.set(bestPatch.nx, bestPatch.ny, bestPatch.nz);
              out.grip = 0.95;
              out.drag = 1.05;
              out.kind = 'asphalt';
              out.kerb = undefined;
              return out;
            }
            return {
              height: bestY,
              normal: new Vector3(bestPatch.nx, bestPatch.ny, bestPatch.nz),
              grip: 0.95,
              drag: 1.05,
              kind: 'asphalt',
            };
          }
        }
      }
    }
    return this.sample(x, z, out);
  }
}

/** Too low to have a trunk that stops a car */
export const isShrub = (height: number) => height > 0 && height < 3.5;

export const PARAPET = { height: 0.95, thickness: 0.38 };

/** Immovable box from below ground up to `height` above it */
export function solidBox(x: number, z: number, heading: number, halfX: number, halfZ: number, height: number, ground = 0) {
  return new Obstacle({ kind: 'box', half: new Vector3(halfX, (height + 2) / 2, halfZ) }, new Vector3(x, ground + (height - 2) / 2, z), { heading });
}

export function pairs(ring: number[]) {
  const out: [number, number][] = [];
  for (let i = 0; i < ring.length; i += 2) out.push([ring[i], ring[i + 1]]);
  return out;
}

/** Everything that never moves: house fronts, parapets, trees and the hoardings at the map's limit */
export function cityWalls(map: CityMap, ground: CityGround) {
  const items: Obstacle[] = [];
  for (const b of map.buildings) {
    // One box per wall, lying inside the outline
    const ring = pairs(b.p[0]);
    ring.forEach((a, i) => {
      const kind = Number(b.w[0][i]);
      if (kind < 2) return;
      const c = ring[(i + 1) % ring.length];
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const low = ground.terrain ? Math.min(ground.hump(...a), ground.hump(...c)) : 0;
      const d = [(c[0] - a[0]) / l, (c[1] - a[1]) / l];
      const half = wallThickness(kind) / 2;
      items.push(solidBox((a[0] + c[0]) / 2 - d[1] * half, (a[1] + c[1]) / 2 + d[0] * half, Math.atan2(d[0], d[1]), half, l / 2, Math.min(b.y1 - low, 12), low));
    });
  }
  for (const e of map.edges) {
    const p = pairs(e.pts);
    for (let i = 1; i < p.length; i++) {
      const [a, c] = [p[i - 1], p[i]];
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (l < 0.03) continue;
      const n = [(c[1] - a[1]) / l, -(c[0] - a[0]) / l];
      // The box reaches out over the water, so nothing squeezes through a thin wall
      const [out, t] = [1.4, PARAPET.thickness];
      const o = (out - t) / 2;
      const low = ground.terrain ? Math.min(ground.hump(...a), ground.hump(...c)) : 0;
      const y = Math.max(ground.hump(...a), ground.hump(...c)) - low + KERB + 1.4;
      items.push(solidBox((a[0] + c[0]) / 2 + n[0] * o, (a[1] + c[1]) / 2 + n[1] * o, Math.atan2(c[0] - a[0], c[1] - a[1]), (out + t) / 2, l / 2, y, low));
    }
  }
  for (const [x, z, heading] of map.hoardings) items.push(solidBox(x, z, heading, 0.4, 1.25, 2.1, ground.hump(x, z)));
  for (const [x, y, z, h] of map.trees) if (!y && !isShrub(h)) items.push(new Obstacle({ kind: 'cylinder', radius: 0.2, half: 2 }, new Vector3(x, ground.hump(x, z) + 2, z)));
  return items;
}

/** Impact force that snaps each kind of street furniture, N */
export const BREAK = { lamp: 60000, bench: 12000, bollard: 30000, fence: 20000 };
