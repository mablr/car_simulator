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

export interface CityMap {
  name: string;
  credit: string;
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
  [0.62, 3, 'grass', 0.004],
  [0.5, 5, 'grass', 0.012],
  [0.6, 4, 'grass', 0.006],
  [0.4, 30, 'grass', 0.01],
];

const carriageway = (kind: number) => kind === 1 || kind === 2 || kind >= FIELD;

/** Call `span(row, from, to)` for every run of cell centres inside a polygon. */
function scan(rings: Rings, x0: number, z0: number, columns: number, lines: number, span: (row: number, from: number, to: number) => void) {
  const crossings: number[][] = [];
  let first = Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length;
      let [ax, az, bx, bz] = [(ring[i] - x0) / CELL - 0.5, (ring[i + 1] - z0) / CELL - 0.5, (ring[j] - x0) / CELL - 0.5, (ring[j + 1] - z0) / CELL - 0.5];
      if (az > bz) [ax, az, bx, bz] = [bx, bz, ax, az];
      for (let r = Math.max(0, Math.ceil(az)); r < bz && r < lines; r++) {
        (crossings[r] ??= []).push(ax + ((bx - ax) * (r - az)) / (bz - az));
        first = Math.min(first, r);
      }
    }
  }
  for (let r = first; r < crossings.length; r++) {
    const c = crossings[r]?.sort((a, b) => a - b);
    if (c) for (let i = 0; i + 1 < c.length; i += 2) span(r, Math.max(0, Math.ceil(c[i])), Math.min(columns - 1, Math.floor(c[i + 1])));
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
  private readonly spans: { x: number; z: number; dx: number; dz: number; length: number; half: number; rise: number }[];

  constructor(private readonly map: Pick<CityMap, 'bounds' | 'surfaces' | 'bridges' | 'level' | 'relief' | 'horizon'>) {
    const [x0, z0, x1, z1] = map.bounds;
    this.x0 = x0;
    this.z0 = z0;
    const w = (this.columns = Math.ceil((x1 - x0) / CELL));
    const h = (this.lines = Math.ceil((z1 - z0) / CELL));
    this.kinds = new Uint8Array(w * h);
    for (const s of map.surfaces) {
      const kind = KINDS[s.k];
      if (kind) scan(s.p, x0, z0, w, h, (r, a, b) => b >= a && this.kinds.fill(kind, r * w + a, r * w + b + 1));
    }
    this.closeCracks();
    if (map.relief) {
      if (map.horizon) this.horizon = new Terrain(map.horizon);
      this.terrain = new Terrain(map.relief, this.horizon);
      for (let i = 0; i < this.kinds.length; i++) this.kinds[i] ||= FIELD;
    }

    this.spans = map.bridges.map((b) => {
      const length = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
      return { x: b.a[0], z: b.a[1], dx: (b.b[0] - b.a[0]) / length, dz: (b.b[1] - b.a[1]) / length, length, half: b.width / 2 + 9, rise: b.rise };
    });
  }

  /** Cells that fell between two polygons take the kind of a neighbour. */
  private closeCracks() {
    const { kinds: k, columns: w } = this;
    for (let i = w; i < k.length - w; i++) {
      if (k[i]) continue;
      if (k[i - 1] && k[i + 1]) k[i] = k[i - 1];
      else if (k[i - w] && k[i + w]) k[i] = k[i - w];
    }
  }

  private index(x: number, z: number) {
    const c = Math.floor((x - this.x0) / CELL);
    const r = Math.floor((z - this.z0) / CELL);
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

  private arch(x: number, z: number) {
    for (const s of this.spans) {
      const px = x - s.x;
      const pz = z - s.z;
      const t = (px * s.dx + pz * s.dz) / s.length;
      if (t <= 0 || t >= 1 || Math.abs(px * s.dz - pz * s.dx) > s.half) continue;
      return s.rise * Math.sin(Math.PI * t) ** 2;
    }
    return 0;
  }

  /** Share of a cell and its neighbours that is raised, in sixteenths: this makes a kerb a short ramp */
  private raised(i: number) {
    const { kinds: k, columns: w } = this;
    let sum = 0;
    for (let r = -1; r <= 1; r++) {
      const j = i + r * w;
      const row = (carriageway(k[j - 1]) ? 0 : 1) + (carriageway(k[j]) ? 0 : 2) + (carriageway(k[j + 1]) ? 0 : 1);
      sum += r ? row : row * 2;
    }
    return sum;
  }

  private kerbHeight(x: number, z: number) {
    const u = clamp((x - this.x0) / CELL - 0.5, 0, this.columns - 2);
    const v = clamp((z - this.z0) / CELL - 0.5, 0, this.lines - 2);
    const [c, r] = [Math.floor(u), Math.floor(v)];
    const [fu, fv] = [u - c, v - r];
    const i = r * this.columns + c;
    const j = i + this.columns;
    return (lerp(lerp(this.raised(i), this.raised(i + 1), fu), lerp(this.raised(j), this.raised(j + 1), fu), fv) * KERB) / 16;
  }

  sample(x: number, z: number): GroundSample {
    const kind = this.kindAt(x, z);
    const [grip, drag, name, rough] = FEEL[kind];
    if (kind === 0) return { height: this.map.level.water, normal: new Vector3(0, 1, 0), grip, drag, kind: name };
    const { terrain } = this;
    const height = (a: number, b: number) =>
      this.kerbHeight(a, b) + this.arch(a, b) + (rough ? rough * Math.sin(a * 21 + Math.sin(b * 7)) * Math.sin(b * 19 + Math.sin(a * 5)) : 0);
    const e = 0.08;
    const nx = (height(x - e, z) - height(x + e, z)) / (2 * e);
    const nz = (height(x, z - e) - height(x, z + e)) / (2 * e);
    const own = height(x, z);
    if (!terrain) return { height: own, normal: new Vector3(nx, 1, nz).normalize(), grip, drag, kind: name };
    const tx = (terrain.at(x - e, z) - terrain.at(x + e, z)) / (2 * e);
    const tz = (terrain.at(x, z - e) - terrain.at(x, z + e)) / (2 * e);
    return {
      height: own + terrain.at(x, z), normal: new Vector3(nx + tx, 1, nz + tz).normalize(), grip, drag, kind: name,
      kerb: { height: own, slope: Math.hypot(nx, nz) },
    };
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
