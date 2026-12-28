import { Rail } from '../physics/rail';
import type { Kerbs } from './kerbs';
import { Vector3 } from 'three';
import type { Ground, GroundSample } from '../physics/ground';
import { Wall } from '../physics/wall';
import { type Matter, Obstacle } from '../physics/obstacles';
import { clamp, lerp } from '../physics/util';
import { wallThickness } from './cityFile';
import { isHandheld } from '../render/quality';
import { type Deck, Decks, outline } from './decks';
import { type Relief, Terrain } from './relief';
import { SLENDER, treeStrength, trunkRadius, type TreeSpecies } from './treeShapes';

/** Rings of flat [x, z, x, z...] coordinates; the first is the outside, the rest are holes. */
export type Rings = number[][];
export type SurfaceKind = 'asphalt' | 'sett' | 'kerb' | 'grass' | 'park' | 'plaza' | 'walk' | 'lower' | 'backdrop' | 'base' | 'fan' | 'stream'
  /** Fresh water between banks, old country tarmac, paving slabs, rounded stones, stabilised ground, bare earth */
  | 'river' | 'chippings' | 'flags' | 'cobble' | 'gravel' | 'earth';

export interface Bridge {
  name: string;
  /** How much higher the middle is than the ends, m */
  rise: number;
  arches: number;
  a: [number, number];
  b: [number, number];
  width: number;
}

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
}

export interface CityMap {
  name: string;
  credit: string;
  /** Places named on the minimap */
  labels: { x: number; z: number; text: string }[];
  level: { lowerQuay: number; water: number };
  /** x0, z0, x1, z1 of the driveable area */
  bounds: [number, number, number, number];
  start: { x: number; z: number; heading: number };
  /** `under`: runs below a deck */
  surfaces: { k: SurfaceKind; p: Rings; under?: 1 }[];
  edges: { bridge: number; pts: number[] }[];
  lowerEdges: number[][];
  buildings: Building[];
  bridges: Bridge[];
  /** Bridges on a map with hills */
  decks?: Deck[];
  trees: [number, number, number, number][];
  /** x, z, height */
  palms?: [number, number, number][];
  lamps: [number, number][];
  /** Overhead lines: x and z of each pole in turn */
  wires?: number[][];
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
export type Roof = 'canal' | 'slate' | 'metal' | 'gravel' | 'tile';
/** What a house front is made of, for the village styles */
export type Finish = 'roughcast' | 'limewash' | 'worn' | 'granite' | 'ashlar' | 'brick' | 'planks';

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
  /** Smooth render if missing */
  f?: Finish;
  /** Paint on shutters and doors, a number in PAINTS; any if missing */
  sh?: number;
  /** Has shop windows; worked out while it is drawn */
  glazed?: boolean;
  /** 1 = stands on the ground */
  solid?: number;
  /**
   * Per ring, one character per wall: 1 when a neighbour covers it, 0 when it is open but out of
   * reach, 2 and up for walls the car can hit, thinner each time
   */
  w: string[];
}

export const KERB = 0.1;
/** How deep rivers are, m */
export const BED = 4.5;
const CELL_FINE = 0.25;
const CELL_LARGE = 0.5;
const KINDS: Record<SurfaceKind, number> = { base: 0, lower: 0, backdrop: 0, asphalt: 1, sett: 2, kerb: 3, walk: 3, plaza: 4, park: 5, grass: 6, fan: 2, stream: 8, river: 8, chippings: 1, flags: 4, cobble: 2, gravel: 5, earth: 5 };
const FIELD = 7; // whatever a map with hills leaves uncovered
const FEEL: [grip: number, drag: number, kind: GroundSample['kind'], rough: number][] = [
  [0.4, 20, 'grass', 0], // water, lower quay
  [1, 1, 'asphalt', 0],
  [0.86, 1.3, 'cobbles', 0.003],
  [0.95, 1.1, 'asphalt', 0],
  [0.88, 1.2, 'cobbles', 0.001],
  [0.72, 2.1, 'dirt', 0.013],
  [0.72, 1.7, 'grass', 0.008],
  [0.76, 1.6, 'grass', 0.005],
  [0.4, 30, 'grass', 0.01],
];
const KERBSTONE: (typeof FEEL)[number] = [0.93, 1.05, 'asphalt', 0];

const IS_CARR = new Uint8Array([0, 1, 1, 0, 0, 1, 0, 1, 1]);
const IS_RAISED = new Uint8Array([1, 0, 0, 1, 1, 0, 1, 0, 0]);

const SAMPLE_E = 0.08;
const INV_2E = 1 / (2 * SAMPLE_E);

// Precomputed trig constants for exact central-difference dirtBump & roughBump at SAMPLE_E = 0.08
const S_136E = Math.sin(13.6 * SAMPLE_E);
const S_32E = Math.sin(3.2 * SAMPLE_E);
const S_06E = Math.sin(0.6 * SAMPLE_E);
const S_140E = Math.sin(14.0 * SAMPLE_E);
const S_35E_2 = 2 * Math.sin(3.5 * SAMPLE_E);
const C_14E_M1 = Math.cos(1.4 * SAMPLE_E) - 1;
const S_14E = Math.sin(1.4 * SAMPLE_E);
const C_13E = Math.cos(1.3 * SAMPLE_E);
const S_13E = Math.sin(1.3 * SAMPLE_E);
const C_07E_M1 = Math.cos(0.7 * SAMPLE_E) - 1;
const S_07E = Math.sin(0.7 * SAMPLE_E);
const C_115E = Math.cos(1.15 * SAMPLE_E);
const S_115E = Math.sin(1.15 * SAMPLE_E);
const C_09E_M1 = Math.cos(0.9 * SAMPLE_E) - 1;
const S_09E = Math.sin(0.9 * SAMPLE_E);
const C_21E = Math.cos(21 * SAMPLE_E);
const S_21E = Math.sin(21 * SAMPLE_E);
const C_19E = Math.cos(19 * SAMPLE_E);
const S_19E = Math.sin(19 * SAMPLE_E);
const C_5E_M1 = Math.cos(5 * SAMPLE_E) - 1;
const S_5E = Math.sin(5 * SAMPLE_E);
const C_7E_M1 = Math.cos(7 * SAMPLE_E) - 1;
const S_7E = Math.sin(7 * SAMPLE_E);

/** Call `span(row, from, to)` for every run of cell centres inside a polygon. */
function scan(rings: Rings, x0: number, z0: number, columns: number, lines: number, invCell: number, span: (row: number, from: number, to: number) => void) {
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

/** Streets, pavements, kerbs and humped bridges, looked up in a fine grid. */
export class CityGround implements Ground {
  private readonly cell: number;
  private readonly invCell: number;
  private readonly columns: number;
  private readonly lines: number;
  private readonly kinds: Uint8Array;
  private readonly blockCols: number;
  private readonly blockState: Uint8Array;
  private readonly x0: number;
  private readonly z0: number;
  readonly terrain?: Terrain;
  readonly horizon?: Terrain;
  readonly decks?: Decks;
  private readonly spans: { x: number; z: number; dx: number; dz: number; length: number; half: number; rise: number; minX: number; maxX: number; minZ: number; maxZ: number }[];
  /** Highest that kerbs, roughness and bridges can stand above the hills, m */
  private mostOnTop: number;
  private kerbs?: Kerbs;
  private readonly bridgeMinX: number;
  private readonly bridgeMaxX: number;
  private readonly bridgeMinZ: number;
  private readonly bridgeMaxZ: number;
  private readonly _terrainOut = new Float64Array(3);
  private readonly _bumpOut = new Float64Array(3);

  constructor(private readonly map: Pick<CityMap, 'bounds' | 'surfaces' | 'bridges' | 'level' | 'relief' | 'horizon' | 'decks'>) {
    const [x0, z0, x1, z1] = map.bounds;
    this.x0 = x0;
    this.z0 = z0;
    const areaLimit = isHandheld() ? 4e6 : 9e6;
    const cell = (this.cell = (x1 - x0) * (z1 - z0) > areaLimit ? CELL_LARGE : CELL_FINE);
    const invCell = (this.invCell = 1 / cell);
    const w = (this.columns = Math.ceil((x1 - x0) * invCell));
    const h = (this.lines = Math.ceil((z1 - z0) * invCell));
    this.blockCols = (w + 3) >> 2;
    this.blockState = new Uint8Array(this.blockCols * ((h + 3) >> 2));
    const kinds = (this.kinds = new Uint8Array(w * h));
    const hasRelief = !!map.relief;
    if (hasRelief) kinds.fill(FIELD);
    const rowMin = new Int32Array(h);
    const rowMax = new Int32Array(h);
    rowMin.fill(w);
    rowMax.fill(-1);
    let minRow = h, maxRow = -1;
    for (let si = 0; si < map.surfaces.length; si++) {
      const s = map.surfaces[si];
      const kind = s.under ? 0 : KINDS[s.k];
      if (kind) scan(s.p, x0, z0, w, h, invCell, (r, a, b) => {
        if (r < minRow) minRow = r;
        if (r > maxRow) maxRow = r;
        if (a < rowMin[r]) rowMin[r] = a;
        if (b > rowMax[r]) rowMax[r] = b;
        kinds.fill(kind, r * w + a, r * w + b + 1);
      });
    }
    this.closeCracks(hasRelief, minRow, maxRow, rowMin, rowMax);
    if (map.relief) {
      if (map.horizon) this.horizon = new Terrain(map.horizon);
      if (map.decks?.length) this.decks = new Decks(map.decks);
      this.terrain = new Terrain(map.relief, this.horizon, this.decks);
    }

    let bMinX = Infinity, bMaxX = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity;
    this.spans = map.bridges.map((b) => {
      const length = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
      const half = b.width / 2 + 9;
      const pad = half + 0.5;
      const minX = Math.min(b.a[0], b.b[0]) - pad;
      const maxX = Math.max(b.a[0], b.b[0]) + pad;
      const minZ = Math.min(b.a[1], b.b[1]) - pad;
      const maxZ = Math.max(b.a[1], b.b[1]) + pad;
      if (minX < bMinX) bMinX = minX;
      if (maxX > bMaxX) bMaxX = maxX;
      if (minZ < bMinZ) bMinZ = minZ;
      if (maxZ > bMaxZ) bMaxZ = maxZ;
      return {
        x: b.a[0], z: b.a[1], dx: (b.b[0] - b.a[0]) / length, dz: (b.b[1] - b.a[1]) / length, length, half, rise: b.rise,
        minX, maxX, minZ, maxZ,
      };
    });
    this.mostOnTop = KERB + 0.02 + Math.max(0, ...map.bridges.map((b) => b.rise));
    this.bridgeMinX = bMinX;
    this.bridgeMaxX = bMaxX;
    this.bridgeMinZ = bMinZ;
    this.bridgeMaxZ = bMaxZ;
  }

  /** Let the wheels feel the kerbs of a race track, which are no part of the map */
  lay(kerbs: Kerbs) {
    this.kerbs = kerbs;
    this.mostOnTop += 0.11;
  }

  /** Cells that fell between two polygons take the kind of a neighbour (row-bounded, pre-filled FIELD). */
  private closeCracks(fillField: boolean, minRow: number, maxRow: number, rowMin: Int32Array, rowMax: Int32Array) {
    if (maxRow < minRow) return;
    const k = this.kinds;
    const w = this.columns;
    const empty = fillField ? FIELD : 0;
    const startRow = Math.max(1, minRow);
    const endRow = Math.min(this.lines - 2, maxRow);
    for (let r = startRow; r <= endRow; r++) {
      let c0 = rowMin[r];
      if (rowMin[r - 1] < c0) c0 = rowMin[r - 1];
      if (rowMin[r + 1] < c0) c0 = rowMin[r + 1];
      let c1 = rowMax[r];
      if (rowMax[r - 1] > c1) c1 = rowMax[r - 1];
      if (rowMax[r + 1] > c1) c1 = rowMax[r + 1];
      if (c0 < 0) c0 = 0;
      if (c1 >= w) c1 = w - 1;
      if (c0 > c1) continue;
      const rowBase = r * w;
      for (let c = c0; c <= c1; c++) {
        const i = rowBase + c;
        if (k[i] !== empty) continue;
        const l = k[i - 1];
        if (l !== empty && k[i + 1] !== empty) { k[i] = l; continue; }
        const u = k[i - w];
        if (u !== empty && k[i + w] !== empty) k[i] = u;
      }
    }
  }

  private index(x: number, z: number) {
    const c = Math.floor((x - this.x0) * this.invCell);
    const r = Math.floor((z - this.z0) * this.invCell);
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

  /** Fast height-only lookup (kerb + bridge arch + terrain; no normals or micro-roughness trig) for debris/smoke/sparks. */
  heightAt(x: number, z: number): number {
    if (this.decks !== undefined && this.decks.under(x, z)) {
      return this.terrain ? this.terrain.at(x, z) : 0;
    }
    if (this.kindAt(x, z) === 0) return this.map.level.water;
    const own = this.kerbAndArch(x, z);
    return this.terrain ? own + this.terrain.at(x, z) : own;
  }

  /** Height above the hills, but for the roughness of the surface */
  private kerbAndArch(x: number, z: number) {
    const gx = (x - this.x0) * this.invCell;
    const gz = (z - this.z0) * this.invCell;
    const kc = Math.floor(gx);
    const kr = Math.floor(gz);
    const w = this.columns;
    const c = gx - kc < 0.5 ? kc - 1 : kc;
    const r = gz - kr < 0.5 ? kr - 1 : kr;
    let state = 7;
    if (c >= 0 && r >= 0 && c < w && r < this.lines) {
      const bi = (r >> 2) * this.blockCols + (c >> 2);
      state = this.blockState[bi];
      if (state === 0) state = this.classifyBlock(c >> 2, r >> 2, bi);
    }
    const ks = state & 3;
    let own = ks === 1 ? 0 : ks === 2 ? KERB : this.kerbHeight(x, z);
    if ((state & 4) !== 0 && this.spans.length > 0 && this.nearBridge(x, z)) {
      own += this.arch(x, z);
    }
    if (this.kerbs !== undefined) own += this.kerbs.at(x, z);
    return own;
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
      IS_RAISED[k[j0 - 1]] + (IS_RAISED[k[j0]] << 1) + IS_RAISED[k[j0 + 1]] +
      ((IS_RAISED[k[i - 1]] + (IS_RAISED[k[i]] << 1) + IS_RAISED[k[i + 1]]) << 1) +
      IS_RAISED[k[j2 - 1]] + (IS_RAISED[k[j2]] << 1) + IS_RAISED[k[j2 + 1]]
    );
  }

  /** Lazily classify a 4x4 cell block (1 m x 1 m + 2-cell stencil halo): bits 0..1 = kerb (1=carr, 2=raised, 3=mixed), bit 2 = near bridge. */
  private classifyBlock(bc: number, br: number, bi: number): number {
    const cStart = (bc << 2) - 2;
    const cEnd = (bc << 2) + 6;
    const rStart = (br << 2) - 2;
    const rEnd = (br << 2) + 6;
    const w = this.columns;
    let state: number;
    if (cStart < 0 || cEnd >= w || rStart < 0 || rEnd >= this.lines) {
      state = 3;
    } else {
      const k = this.kinds;
      const first = IS_CARR[k[rStart * w + cStart]];
      let uniform = true;
      for (let rr = rStart; rr <= rEnd; rr++) {
        const base = rr * w;
        for (let cc = cStart; cc <= cEnd; cc++) {
          if (IS_CARR[k[base + cc]] !== first) {
            uniform = false;
            break;
          }
        }
        if (!uniform) break;
      }
      state = uniform ? (first ? 1 : 2) : 3;
    }
    if (this.spans.length > 0) {
      const bx0 = this.x0 + ((bc << 2) + 0.5) * this.cell;
      const bx1 = bx0 + 4 * this.cell;
      const bz0 = this.z0 + ((br << 2) + 0.5) * this.cell;
      const bz1 = bz0 + 4 * this.cell;
      if (bx1 >= this.bridgeMinX && bx0 <= this.bridgeMaxX && bz1 >= this.bridgeMinZ && bz0 <= this.bridgeMaxZ) {
        const spans = this.spans;
        for (let i = 0; i < spans.length; i++) {
          const s = spans[i];
          if (bx1 >= s.minX && bx0 <= s.maxX && bz1 >= s.minZ && bz0 <= s.maxZ) {
            state |= 4;
            break;
          }
        }
      }
    }
    return (this.blockState[bi] = state);
  }

  /** `raised` looks at the cells around, so keep one clear of the edge: beyond the map its last kerb goes on */
  private kerbHeight(x: number, z: number) {
    const u = clamp((x - this.x0) * this.invCell - 0.5, 1, this.columns - 3);
    const v = clamp((z - this.z0) * this.invCell - 0.5, 1, this.lines - 3);
    const c = u | 0;
    const r = v | 0;
    const fu = u - c;
    const fv = v - r;
    const i = r * this.columns + c;
    const j = i + this.columns;
    return (lerp(lerp(this.raised(i), this.raised(i + 1), fu), lerp(this.raised(j), this.raised(j + 1), fu), fv) * KERB) * 0.0625;
  }

  /** Exact central-difference kerb height & slope for cells inside a mixed kerb block (with local uniformity short-circuit). */
  private sampleKerbMixed(x: number, z: number, u: number, v: number, c: number, r: number, out: Float64Array) {
    const w = this.columns;
    if (c >= 2 && r >= 2 && c < w - 3 && r < this.lines - 3) {
      const k = this.kinds;
      const c0 = u - c < 0.32 ? c - 2 : c - 1;
      const c1 = u - c > 0.68 ? c + 3 : c + 2;
      const r0 = v - r < 0.32 ? r - 2 : r - 1;
      const r1 = v - r > 0.68 ? r + 3 : r + 2;
      const isCarr = IS_CARR[k[r * w + c]];
      let uniform = true;
      for (let rr = r0; rr <= r1; rr++) {
        const base = rr * w;
        for (let cc = c0; cc <= c1; cc++) {
          if (IS_CARR[k[base + cc]] !== isCarr) {
            uniform = false;
            break;
          }
        }
        if (!uniform) break;
      }
      if (uniform) {
        out[0] = isCarr ? 0 : KERB;
        out[1] = 0;
        out[2] = 0;
        return;
      }
    }
    out[0] = this.kerbHeight(x, z);
    out[1] = (this.kerbHeight(x - SAMPLE_E, z) - this.kerbHeight(x + SAMPLE_E, z)) * INV_2E;
    out[2] = (this.kerbHeight(x, z - SAMPLE_E) - this.kerbHeight(x, z + SAMPLE_E)) * INV_2E;
  }

  /** Multi-frequency Portuguese rally washboard & gravel undulations (exact 5-point stencil via angle addition). */
  private sampleDirtBump(x: number, z: number, rough: number, out: Float64Array) {
    const cz09 = Math.cos(z * 0.9);
    const sz09 = Math.sin(z * 0.9);
    const sx07 = Math.sin(x * 0.7);
    const cx07 = Math.cos(x * 0.7);
    const U = x * 1.3 + cz09;
    const V = z * 1.15 - sx07;
    const su = Math.sin(U), cu = Math.cos(U);
    const cv = Math.cos(V), sv = Math.sin(V);

    const macro0 = su * cv;
    const dVBase = sx07 * C_07E_M1;
    const dVHalf = cx07 * S_07E;
    const dVm = dVBase - dVHalf;
    const dVp = dVBase + dVHalf;
    const dVm2 = dVm * dVm;
    const dVp2 = dVp * dVp;
    const cVm = 1 - dVm2 * (0.5 - dVm2 * (1 / 24));
    const sVm = dVm * (1 - dVm2 * (1 / 6 - dVm2 * (1 / 120)));
    const cVp = 1 - dVp2 * (0.5 - dVp2 * (1 / 24));
    const sVp = dVp * (1 - dVp2 * (1 / 6 - dVp2 * (1 / 120)));
    const suC13 = su * C_13E;
    const cuS13 = cu * S_13E;
    const macroDx = (suC13 - cuS13) * (cv * cVm + sv * sVm) - (suC13 + cuS13) * (cv * cVp + sv * sVp);

    const dUBase = cz09 * C_09E_M1;
    const dUHalf = sz09 * S_09E;
    const dUm = dUBase + dUHalf;
    const dUp = dUBase - dUHalf;
    const dUm2 = dUm * dUm;
    const dUp2 = dUp * dUp;
    const cUm = 1 - dUm2 * (0.5 - dUm2 * (1 / 24 - dUm2 * (1 / 720)));
    const sUm = dUm * (1 - dUm2 * (1 / 6 - dUm2 * (1 / 120)));
    const cUp = 1 - dUp2 * (0.5 - dUp2 * (1 / 24 - dUp2 * (1 / 720)));
    const sUp = dUp * (1 - dUp2 * (1 / 6 - dUp2 * (1 / 120)));
    const cvC115 = cv * C_115E;
    const svS115 = sv * S_115E;
    const macroDz = (su * cUm + cu * sUm) * (cvC115 + svS115) - (su * cUp + cu * sUp) * (cvC115 - svS115);

    const s14z = Math.sin(z * 1.4);
    const c14z = Math.cos(z * 1.4);
    const W = x * 3.5 + z * 2.1 + s14z * 0.8;
    const sw = Math.sin(W), cw = Math.cos(W);
    const washDx = -cw * S_35E_2;
    const db = 0.8 * s14z * C_14E_M1;
    const hw = 2.1 * SAMPLE_E + 0.8 * c14z * S_14E;
    const hw2 = hw * hw;
    const sinHw = hw * (1 - hw2 * (1 / 6 - hw2 * (1 / 120 - hw2 * (1 / 5040))));
    const washDz = -2 * (cw * (1 - 0.5 * db * db) - sw * db) * sinHw;

    const P = x * 13.6 + z * 0.6;
    const Q = x * 3.2 - z * 14.0;
    const fine0 = 0.5 * (Math.sin(P) + Math.sin(Q));
    const cp = Math.cos(P), cq = Math.cos(Q);
    const fineDx = -cp * S_136E - cq * S_32E;
    const fineDz = -cp * S_06E + cq * S_140E;

    out[0] = rough * (0.55 * macro0 + 0.3 * sw + 0.15 * fine0);
    const rInv2e = rough * INV_2E;
    out[1] = rInv2e * (0.55 * macroDx + 0.3 * washDx + 0.15 * fineDx);
    out[2] = rInv2e * (0.55 * macroDz + 0.3 * washDz + 0.15 * fineDz);
  }

  /** Non-dirt rough surface bump (cobbles, grass, field): exact 5-point stencil via angle addition. */
  private sampleRoughBump(x: number, z: number, rough: number, out: Float64Array) {
    const sz7 = Math.sin(z * 7), cz7 = Math.cos(z * 7);
    const sx5 = Math.sin(x * 5), cx5 = Math.cos(x * 5);
    const A = x * 21 + sz7;
    const B = z * 19 + sx5;
    const sa = Math.sin(A), ca = Math.cos(A);
    const sb = Math.sin(B), cb = Math.cos(B);

    const dBBase = sx5 * C_5E_M1;
    const dBHalf = cx5 * S_5E;
    const dBm = dBBase - dBHalf;
    const dBp = dBBase + dBHalf;
    const dBm2 = dBm * dBm;
    const dBp2 = dBp * dBp;
    const cBm = 1 - dBm2 * (0.5 - dBm2 * (1 / 24 - dBm2 * (1 / 720 - dBm2 * (1 / 40320))));
    const sBm = dBm * (1 - dBm2 * (1 / 6 - dBm2 * (1 / 120 - dBm2 * (1 / 5040 - dBm2 * (1 / 362880)))));
    const cBp = 1 - dBp2 * (0.5 - dBp2 * (1 / 24 - dBp2 * (1 / 720 - dBp2 * (1 / 40320))));
    const sBp = dBp * (1 - dBp2 * (1 / 6 - dBp2 * (1 / 120 - dBp2 * (1 / 5040 - dBp2 * (1 / 362880)))));
    const saC21 = sa * C_21E, caS21 = ca * S_21E;
    const rDx = (saC21 - caS21) * (sb * cBm + cb * sBm) - (saC21 + caS21) * (sb * cBp + cb * sBp);

    const dABase = sz7 * C_7E_M1;
    const dAHalf = cz7 * S_7E;
    const dAm = dABase - dAHalf;
    const dAp = dABase + dAHalf;
    const dAm2 = dAm * dAm;
    const dAp2 = dAp * dAp;
    const cAm = 1 - dAm2 * (0.5 - dAm2 * (1 / 24 - dAm2 * (1 / 720 - dAm2 * (1 / 40320))));
    const sAm = dAm * (1 - dAm2 * (1 / 6 - dAm2 * (1 / 120 - dAm2 * (1 / 5040 - dAm2 * (1 / 362880)))));
    const cAp = 1 - dAp2 * (0.5 - dAp2 * (1 / 24 - dAp2 * (1 / 720 - dAp2 * (1 / 40320))));
    const sAp = dAp * (1 - dAp2 * (1 / 6 - dAp2 * (1 / 120 - dAp2 * (1 / 5040 - dAp2 * (1 / 362880)))));
    const sbC19 = sb * C_19E, cbS19 = cb * S_19E;
    const rDz = (sa * cAm + ca * sAm) * (sbC19 - cbS19) - (sa * cAp + ca * sAp) * (sbC19 + cbS19);

    out[0] = rough * sa * sb;
    const rInv2e = rough * INV_2E;
    out[1] = rInv2e * rDx;
    out[2] = rInv2e * rDz;
  }

  /** Stops as soon as the hills, and then kerbs and bridges, turn out to be too low to matter */
  level(x: number, z: number, above: number): number {
    const terrain = this.terrain;
    if (this.decks !== undefined && this.decks.under(x, z)) return terrain ? terrain.at(x, z) : 0;
    const kind = this.kindAt(x, z);
    if (kind === 0) return this.map.level.water - BED;
    const hills = terrain ? terrain.at(x, z) : 0;
    if (hills + this.mostOnTop < above) return hills;
    let own = this.kerbAndArch(x, z);
    const rough = FEEL[kind][3];
    if (rough !== 0 && own + hills + rough + 1e-6 > above) {
      if (kind === 5) {
        const macro = Math.sin(x * 1.3 + Math.cos(z * 0.9)) * Math.cos(z * 1.15 - Math.sin(x * 0.7));
        const wash = Math.sin(x * 3.5 + z * 2.1 + Math.sin(z * 1.4) * 0.8);
        const fine = 0.5 * (Math.sin(x * 13.6 + z * 0.6) + Math.sin(x * 3.2 - z * 14.0));
        own += rough * (0.55 * macro + 0.3 * wash + 0.15 * fine);
      } else own += rough * Math.sin(x * 21 + Math.sin(z * 7)) * Math.sin(z * 19 + Math.sin(x * 5));
    }
    return own + hills;
  }

  sample(x: number, z: number, out?: GroundSample): GroundSample {
    const below = this.decks !== undefined && this.decks.under(x, z);
    const gx = (x - this.x0) * this.invCell;
    const gz = (z - this.z0) * this.invCell;
    const kc = Math.floor(gx);
    const kr = Math.floor(gz);
    const w = this.columns;
    const inGrid = kc >= 0 && kr >= 0 && kc < w && kr < this.lines;
    const kind = below ? 1 : inGrid ? this.kinds[kr * w + kc] : (this.terrain ? FIELD : 0);
    const kerbs = this.kerbs;
    const ridge = kerbs !== undefined && !below ? kerbs.at(x, z) : 0;
    // Painted concrete, whatever grows beside it
    const feel = ridge > 0.02 ? KERBSTONE : FEEL[kind];
    const grip = feel[0], drag = feel[1], name = feel[2], rough = feel[3];
    if (kind === 0) {
      if (out) {
        out.height = this.map.level.water - BED;
        out.normal.set(0, 1, 0);
        out.grip = grip;
        out.drag = drag;
        out.kind = name;
        out.kerb = undefined;
        return out;
      }
      return { height: this.map.level.water - BED, normal: new Vector3(0, 1, 0), grip, drag, kind: name };
    }

    let own = 0;
    let nx = 0;
    let nz = 0;
    // Those of a race track are rounded off, and no edge that could pinch a tyre
    let rx = 0;
    let rz = 0;

    if (!below) {
      // 1. Kerb + bridge block lookup: single O(1) Uint8Array read
      const u = gx - 0.5;
      const v = gz - 0.5;
      const c = gx - kc < 0.5 ? kc - 1 : kc;
      const r = gz - kr < 0.5 ? kr - 1 : kr;
      let state = 7;
      if (c >= 0 && r >= 0 && c < w && r < this.lines) {
        const bi = (r >> 2) * this.blockCols + (c >> 2);
        state = this.blockState[bi];
        if (state === 0) state = this.classifyBlock(c >> 2, r >> 2, bi);
      }
      const kerbState = state & 3;
      if (kerbState === 2) {
        own = KERB;
      } else if (kerbState === 3) {
        const b = this._bumpOut;
        this.sampleKerbMixed(x, z, u, v, c, r, b);
        own = b[0];
        nx = b[1];
        nz = b[2];
      }

      // 2. Bridge arch contribution (skipped unless block bit 2 is set)
      if ((state & 4) !== 0 && this.spans.length > 0 && this.nearBridge(x, z)) {
        own += this.arch(x, z);
        nx += (this.arch(x - SAMPLE_E, z) - this.arch(x + SAMPLE_E, z)) * INV_2E;
        nz += (this.arch(x, z - SAMPLE_E) - this.arch(x, z + SAMPLE_E)) * INV_2E;
      }

      if (ridge > 0) {
        rx = (kerbs!.at(x - SAMPLE_E, z) - kerbs!.at(x + SAMPLE_E, z)) * INV_2E;
        rz = (kerbs!.at(x, z - SAMPLE_E) - kerbs!.at(x, z + SAMPLE_E)) * INV_2E;
      }

      // 3. Surface micro-roughness (exact angle-addition 5-point stencil: 2.5x fewer trig calls)
      if (rough !== 0) {
        const b = this._bumpOut;
        if (kind === 5) this.sampleDirtBump(x, z, rough, b);
        else this.sampleRoughBump(x, z, rough, b);
        own += b[0];
        nx += b[1];
        nz += b[2];
      }
    }

    const kerbSlope = nx === 0 && nz === 0 ? 0 : Math.sqrt(nx * nx + nz * nz);
    const edge = own;
    own += ridge;
    nx += rx;
    nz += rz;

    const terrain = this.terrain;
    if (!terrain) {
      const invLen = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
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
    const tOut = this._terrainOut;
    terrain.sampleHeightSlope(x, z, SAMPLE_E, tOut);
    const nnx = nx + tOut[1], nnz = nz + tOut[2];
    const invLen = 1 / Math.sqrt(nnx * nnx + 1 + nnz * nnz);
    const totalH = own + tOut[0];
    if (out) {
      out.height = totalH;
      out.normal.set(nnx * invLen, invLen, nnz * invLen);
      out.grip = grip;
      out.drag = drag;
      out.kind = name;
      if (out.kerb) {
        out.kerb.height = edge;
        out.kerb.slope = kerbSlope;
      } else {
        out.kerb = { height: edge, slope: kerbSlope };
      }
      return out;
    }
    return {
      height: totalH, normal: new Vector3(nnx * invLen, invLen, nnz * invLen), grip, drag, kind: name,
      kerb: { height: edge, slope: kerbSlope },
    };
  }
}

/** The thinnest wall there is, 0.3 m: stays inside any outline */
const THIN = 7;

/** Too low to have a trunk that stops a car. Trees are drawn as shrubs up to the same height. */
export const isShrub = (height: number) => height > 0 && height < 3.4;

export const PARAPET = { height: 0.95, thickness: 0.38 };

/** Immovable box from below ground up to `height` above it */
export function solidBox(x: number, z: number, heading: number, halfX: number, halfZ: number, height: number, ground = 0, matter: Matter = 'stone') {
  return new Obstacle({ kind: 'box', half: new Vector3(halfX, (height + 2) / 2, halfZ) }, new Vector3(x, ground + (height - 2) / 2, z), { heading, matter });
}

export function pairs(ring: number[]) {
  const out: [number, number][] = [];
  for (let i = 0; i < ring.length; i += 2) out.push([ring[i], ring[i + 1]]);
  return out;
}

/** What of a tree stops a car; nothing for shrubs and those out of reach */
export function treeTrunk([x, y, z, h]: CityMap['trees'][number], ground: CityGround, kind: boolean | TreeSpecies = false) {
  if (y || (!kind && isShrub(h))) return undefined;
  return new Obstacle({ kind: 'cylinder', radius: Math.max(SLENDER, trunkRadius(h, kind)), half: 2 }, new Vector3(x, ground.hump(x, z) + 2, z), { breakForce: treeStrength(h, kind), matter: 'wood' });
}

/** A free-standing wall gives way to a hard enough hit; a longer or thicker one than usual counts as a house */
function gardenWall(b: Building, ground: CityGround) {
  const ring = pairs(b.p[0]);
  if (b.p.length > 1 || ring.length !== 4) return undefined;
  const long = (i: number) => Math.hypot(ring[(i + 1) % 4][0] - ring[i][0], ring[(i + 1) % 4][1] - ring[i][1]);
  const first = long(0) > long(1) ? 1 : 0;
  const thick = (long(first) + long(first + 2)) / 2;
  if (thick > 0.8 || thick < 0.1) return undefined;
  const end = (i: number) => {
    const [p, q] = [ring[i], ring[(i + 1) % 4]];
    const [x, z] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    return { at: [x, z] as [number, number], top: ((b.t?.[0][i] ?? b.y1) + (b.t?.[0][(i + 1) % 4] ?? b.y1)) / 2, low: ground.hump(x, z) };
  };
  const [a, c] = [end(first), end(first + 2)];
  const tall = Math.max(a.top - a.low, c.top - c.low);
  if (tall < 0.3 || tall > 3.5) return undefined;
  return new Wall(a.at, c.at, thick, [a.top - tall, c.top - tall], tall, 4500);
}

/** Everything that never moves: house fronts, parapets, trees and the hoardings at the map's limit */
export function cityWalls(map: CityMap, ground: CityGround, garden = new Map<Building, Wall>()) {
  const items: Obstacle[] = [];
  for (const b of map.buildings) {
    const wall = b.s === 'wall' && gardenWall(b, ground);
    if (wall) {
      garden.set(b, wall);
      items.push(wall);
      continue;
    }
    // One box per wall, lying inside the outline; courtyards too, whose rings run the other way round
    b.p.forEach((flat, r) => pairs(flat).forEach((a, i, ring) => {
      // Out of reach or covered by a neighbour is only what the map's maker saw from the middle of the wall
      let kind = Number(b.w[r][i]);
      if (kind < 2 && !b.solid) return;
      if (kind < 2) kind = THIN;
      const c = ring[(i + 1) % ring.length];
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (l < 0.2) return;
      const low = ground.terrain ? Math.min(ground.hump(...a), ground.hump(...c)) : 0;
      const d = [(c[0] - a[0]) / l, (c[1] - a[1]) / l];
      const half = wallThickness(kind) / 2;
      // Down a bank, the street may be level with the roof: it is still in the way
      const roof = b.solid && b.s !== 'wall' && b.y1 - (b.y0 ?? 0) > 2;
      const high = ground.terrain ? Math.max(ground.hump(...a), ground.hump(...c)) : 0;
      const top = roof ? Math.max(b.y1, high + 1.2) : b.y1;
      items.push(solidBox((a[0] + c[0]) / 2 - d[1] * half, (a[1] + c[1]) / 2 + d[0] * half, Math.atan2(d[0], d[1]), half, l / 2, Math.min(top - low, Math.max(12, high - low + 4)), low));
      items[items.length - 1].stone = top;
      items[items.length - 1].glazed = b.glazed ?? b.s === 'shop';
    }));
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
      items[items.length - 1].stone = Math.min(ground.hump(...a), ground.hump(...c)) + KERB + PARAPET.height;
    }
  }
  for (const laid of ground.decks?.all ?? []) {
    const { terrain } = ground;
    // Beams, and arches with a painted rail, carry a steel railing in place of a parapet
    const steel = !laid.deck.arches || !!laid.deck.rail;
    for (const s of laid.spans) {
      const n = Math.ceil(s.length / 5);
      for (let k = 0; k < n; k++) for (const o of [-1, 1]) {
        const t = ((k + 0.5) * s.length) / n;
        const off = o * (laid.half - 0.1);
        const side = solidBox(s.x + s.dx * t - s.dz * off, s.z + s.dz * t + s.dx * off, Math.atan2(s.dx, s.dz), 0.2, s.length / n / 2 + 0.05, 1.1, s.h0 + ((s.h1 - s.h0) * t) / s.length, steel ? 'metal' : 'stone');
        if (!steel) side.stone = s.h0 + ((s.h1 - s.h0) * (s.h1 > s.h0 ? k : k + 1)) / n + PARAPET.height;
        items.push(side);
      }
    }
    // Masonry too low to drive under
    const line = outline(laid, (x, z) => terrain!.bare(x, z));
    for (let i = 1, from = 0; i <= line.length; i++) {
      const shut = (k: number) => k < line.length && line[k].low - line[k].bed < 2.5;
      if (shut(i) && shut(from)) continue;
      const [a, b] = [line[from], line[i - 1]];
      const [x, z] = [b.at[0] - a.at[0], b.at[1] - a.at[1]];
      const [bed, top] = [Math.min(a.bed, b.bed), Math.min(a.top, b.top) - 1];
      if (shut(from) && top - bed > 0.5) items.push(solidBox((a.at[0] + b.at[0]) / 2, (a.at[1] + b.at[1]) / 2, Math.atan2(x, z), laid.half - 0.1, Math.hypot(x, z) / 2, top - bed - 2, bed + 2));
      from = i;
    }
  }
  for (const [x, z, heading] of map.hoardings) {
    items.push(new Rail(new Vector3(x, ground.hump(x, z), z), heading, 2.5, 2.1, BREAK.hoarding, 120, false));
  }
  // Houses in the distance are plain boxes, but as solid as any
  for (const b of map.backdrop ?? []) {
    const o = new Obstacle({ kind: 'box', half: new Vector3(b.w / 2, (b.y1 - b.y0) / 2, b.d / 2) }, new Vector3(b.x, (b.y0 + b.y1) / 2, b.z), { heading: b.a });
    o.stone = b.y1;
    items.push(o);
  }
  for (const t of map.trees) {
    const o = treeTrunk(t, ground);
    if (o) items.push(o);
  }
  for (const [x, z, h] of map.palms ?? []) items.push(treeTrunk([x, 0, z, h], ground, true)!);
  return items;
}

/** Impact force that snaps each kind of street furniture, N */
export const BREAK = { lamp: 45000, bench: 12000, bollard: 30000, fence: 38000, hoarding: 60000 };
