import { Vector3 } from 'three';
import type { Ground, GroundSample } from '../physics/ground';
import { Wall } from '../physics/wall';
import { Obstacle } from '../physics/obstacles';
import { clamp, lerp } from '../physics/util';
import { wallThickness } from './cityFile';
import { type Deck, Decks, outline } from './decks';
import { type Relief, Terrain } from './relief';
import { treeStrength, trunkRadius } from './treeShapes';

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
const CELL = 0.25;
const KINDS: Record<SurfaceKind, number> = { base: 0, lower: 0, backdrop: 0, asphalt: 1, sett: 2, kerb: 3, walk: 3, plaza: 4, park: 5, grass: 6, fan: 2, stream: 8, river: 8, chippings: 1, flags: 4, cobble: 2, gravel: 5, earth: 5 };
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

/** Streets, pavements, kerbs and humped bridges, looked up in a fine grid. */
export class CityGround implements Ground {
  private readonly columns: number;
  private readonly lines: number;
  private readonly kinds: Uint8Array;
  private readonly x0: number;
  private readonly z0: number;
  readonly terrain?: Terrain;
  readonly horizon?: Terrain;
  readonly decks?: Decks;
  private readonly spans: { x: number; z: number; dx: number; dz: number; length: number; half: number; rise: number; minX: number; maxX: number; minZ: number; maxZ: number }[];

  constructor(private readonly map: Pick<CityMap, 'bounds' | 'surfaces' | 'bridges' | 'level' | 'relief' | 'horizon' | 'decks'>) {
    const [x0, z0, x1, z1] = map.bounds;
    this.x0 = x0;
    this.z0 = z0;
    const w = (this.columns = Math.ceil((x1 - x0) / CELL));
    const h = (this.lines = Math.ceil((z1 - z0) / CELL));
    const kinds = (this.kinds = new Uint8Array(w * h));
    let minRow = h, maxRow = -1;
    for (let si = 0; si < map.surfaces.length; si++) {
      const s = map.surfaces[si];
      const kind = s.under ? 0 : KINDS[s.k];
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
      if (map.decks?.length) this.decks = new Decks(map.decks);
      this.terrain = new Terrain(map.relief, this.horizon, this.decks);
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
    // Peak slope stays ~0.075 (< 0.1425 kerb STEEP), giving crisp suspension feel with zero kerb-pinch punctures.
    const macro = Math.sin(x * 1.3 + Math.cos(z * 0.9)) * Math.cos(z * 1.15 - Math.sin(x * 0.7));
    const washboard = Math.sin(x * 3.5 + z * 2.1 + Math.sin(z * 1.4) * 0.8);
    const fine = Math.sin(x * 8.4 - z * 6.7) * Math.cos(z * 7.3 + x * 5.2);
    return rough * (0.55 * macro + 0.3 * washboard + 0.15 * fine);
  }

  private localHeight(x: number, z: number, rough: number, kind = 0) {
    const kh = this.kerbHeight(x, z) + (this.spans.length ? this.arch(x, z) : 0);
    if (!rough) return kh;
    if (kind === 5) return kh + this.dirtBump(x, z, rough);
    return kh + rough * Math.sin(x * 21 + Math.sin(z * 7)) * Math.sin(z * 19 + Math.sin(x * 5));
  }

  sample(x: number, z: number, out?: GroundSample): GroundSample {
    const below = this.decks !== undefined && this.decks.under(x, z);
    const kind = below ? 1 : this.kindAt(x, z);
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
    if (below || uniform) {
      own = below || isCarr ? 0 : KERB;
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
}

/** The thinnest wall there is, 0.3 m: stays inside any outline */
const THIN = 7;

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

/** What of a tree stops a car; nothing for shrubs and those out of reach */
export function treeTrunk([x, y, z, h]: CityMap['trees'][number], ground: CityGround, palm = false) {
  if (y || (!palm && isShrub(h))) return undefined;
  return new Obstacle({ kind: 'cylinder', radius: trunkRadius(h, palm), half: 2 }, new Vector3(x, ground.hump(x, z) + 2, z), { breakForce: treeStrength(h, palm) });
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
      const top = roof ? Math.max(b.y1, Math.max(ground.hump(...a), ground.hump(...c)) + 1.2) : b.y1;
      items.push(solidBox((a[0] + c[0]) / 2 - d[1] * half, (a[1] + c[1]) / 2 + d[0] * half, Math.atan2(d[0], d[1]), half, l / 2, Math.min(top - low, 12), low));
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
    for (const s of laid.spans) {
      const n = Math.ceil(s.length / 5);
      for (let k = 0; k < n; k++) for (const o of [-1, 1]) {
        const t = ((k + 0.5) * s.length) / n;
        const off = o * (laid.half - 0.1);
        items.push(solidBox(s.x + s.dx * t - s.dz * off, s.z + s.dz * t + s.dx * off, Math.atan2(s.dx, s.dz), 0.2, s.length / n / 2 + 0.05, 1.1, s.h0 + ((s.h1 - s.h0) * t) / s.length));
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
  for (const [x, z, heading] of map.hoardings) items.push(solidBox(x, z, heading, 0.2, 1.25, 2.1, ground.hump(x, z)));
  for (const t of map.trees) {
    const o = treeTrunk(t, ground);
    if (o) items.push(o);
  }
  for (const [x, z, h] of map.palms ?? []) items.push(treeTrunk([x, 0, z, h], ground, true)!);
  return items;
}

/** Impact force that snaps each kind of street furniture, N */
export const BREAK = { lamp: 45000, bench: 12000, bollard: 30000, fence: 38000 };
