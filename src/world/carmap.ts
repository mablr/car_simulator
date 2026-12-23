import { type BackdropBox, CityGround, type CityMap, cityWalls, type Building, type Roof } from './cityGround';
import { wallThickness } from './cityFile';
import { area, centre, Clipper, computeBounds, filterByBounds, fromC, grow, inradius, insideAnyXY, inter, interPolygons, markWalls, minus, orient, type Path, polygons, r2, rasterizePolygonsToGrid, roofFaces, S, thick, toC, union } from './geometry';
import { landing } from './landing';
import { ObstacleSet } from '../physics/obstacles';
import { clamp } from '../physics/util';
import { type Relief, type Spot, Terrain } from './relief';

/**
 * The format people (and their AI agents) write maps in. It says what is there, as a map would:
 * street lines, building outlines, heights. Everything the game needs on top is worked out here.
 * Described in public/make-a-map.md; keep the two in step, and old files readable.
 */
export const VERSION = 1;

/** [longitude, latitude], or [east, north] with `units: "metres"` */
type Place = [number, number];
type Box = [west: number, south: number, east: number, north: number];

interface Heights { area: Box; columns: number; rows: number; heights: number[] }
interface Road { line: Place[]; kind?: string; name?: string; width?: number; lanes?: number; sidewalk?: number; surface?: string; bridge?: boolean }
interface Area { kind: string; outline?: Place[]; holes?: Place[][]; line?: Place[]; width?: number }
interface House {
  outline: Place[]; holes?: Place[][]; kind?: string; style?: string; height?: number; levels?: number; base?: number; color?: string;
  roof?: { shape?: string; height?: number; material?: string; color?: string };
}
interface Barrier { kind: string; line: Place[]; height?: number }
interface BackdropInput { at: Place; w: number; d: number; h: number; yaw?: number; color?: string; roof?: string; glow?: boolean }
export interface Carmap {
  format: 'carmap';
  version: number;
  name: string;
  credit?: string;
  units?: 'degrees' | 'metres';
  look?: 'village' | 'city';
  atmosphere?: 'night' | 'dusk';
  area: Box;
  start?: { at: Place; heading?: number };
  extras?: boolean;
  roads: Road[];
  areas?: Area[];
  buildings?: House[];
  barriers?: Barrier[];
  trees?: number[][];
  lamps?: Place[];
  benches?: Place[];
  bollards?: Place[];
  crossings?: Place[];
  labels?: { at: Place; text: string }[];
  relief?: Heights;
  horizon?: Heights;
  backdrop?: BackdropInput[];
}

/** Default widths, m. Those without a pavement of their own come second. */
const DRIVEN: Record<string, [width: number, sidewalk: number]> = {
  motorway: [11, 0], trunk: [9, 0], primary: [8, 1.8], secondary: [7, 1.6], tertiary: [6.5, 1.5], unclassified: [5.5, 0],
  residential: [5.6, 1.3], living_street: [4.8, 1], service: [3.6, 0], track: [2.8, 0],
};
const WALKED: Record<string, number> = { pedestrian: 5, footway: 1.8, path: 1.4, steps: 2, cycleway: 2.2 };
const SURFACES = ['asphalt', 'cobbles', 'fan', 'dirt'];
const GREEN: Record<string, string[]> = {
  grass: ['#5c7a3c', '#64813f'], park: ['#587a3a', '#618040'], meadow: ['#6d8446', '#77894a'], wood: ['#3a4d2a', '#40532c'], farmland: ['#8a7f50', '#7f8449'],
  sand: ['#c0ab7c', '#b8a375'], rock: ['#8a8577', '#7d796d'],
};
const AREAS = [...Object.keys(GREEN), 'water', 'plaza', 'parking', 'asphalt', 'cobbles'];
const STYLES: Record<string, Building['s']> = {
  house: 'villa', townhouse: 'village', shop: 'shop', stone: 'rubble', industrial: 'shed', church: 'church', hall: 'hall',
  haussmann: 'haussmann', old: 'old', civic: 'civic', gothic: 'gothic',
};
const ROOFS = ['flat', 'gabled', 'hipped', 'half-hipped', 'mansard', 'skillion', 'pyramidal', 'dome', 'round'];
const COVERS: Record<string, Roof> = { tiles: 'canal', slate: 'slate', metal: 'metal', gravel: 'gravel' };
const BARRIERS = ['wall', 'hedge', 'fence'];
const LARGEST = 9e6; // m²

const list = (l: string[]) => l.map((v) => `"${v}"`).join(', ');
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** What is wrong with a map, each with the place in the file, so that whoever wrote it can put it right */
export function problems(map: Carmap): string[] {
  const out: string[] = [];
  const say = (where: string, what: string) => void out.push(`${where}: ${what}`);
  const object = (v: unknown, where: string) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) return true;
    say(where, 'must be an object');
    return false;
  };
  const degrees = map.units !== 'metres';
  const isPlace = (p: unknown): p is Place => Array.isArray(p) && isNumber(p[0]) && isNumber(p[1]) && (!degrees || (Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90));
  const places = (v: unknown, where: string, least: number) => {
    if (!Array.isArray(v) || v.length < least) return say(where, `must be a list of at least ${least} points`);
    const i = v.findIndex((p) => !isPlace(p));
    if (i >= 0) say(`${where}[${i}]`, `must be ${degrees ? '[longitude, latitude]' : '[east, north]'}`);
  };
  const box = (v: unknown, where: string): v is Box => {
    const good = Array.isArray(v) && v.length === 4 && v.every(isNumber) && v[0] < v[2] && v[1] < v[3];
    if (!good) say(where, 'must be [west, south, east, north]');
    return good;
  };
  const oneOf = (v: unknown, options: string[], where: string) => {
    if (v !== undefined && !options.includes(v as string)) say(where, `${JSON.stringify(v)} is not known, use one of ${list(options)}`);
  };
  const size = (v: unknown, where: string, low: number, high: number) => {
    if (v !== undefined && !(isNumber(v) && v >= low && v <= high)) say(where, `must be a number from ${low} to ${high}`);
  };
  const color = (v: unknown, where: string) => {
    if (v !== undefined && !/^#[0-9a-f]{6}$/i.test(String(v))) say(where, 'must be a colour like "#e8d9b8"');
  };
  const each = <T>(v: T[] | undefined, where: string, test: (item: T, where: string) => void) => {
    if (v === undefined) return;
    if (!Array.isArray(v)) return say(where, 'must be a list');
    v.forEach((item, i) => object(item, `${where}[${i}]`) && test(item, `${where}[${i}]`));
  };

  if (map.version !== VERSION) {
    say('version', isNumber(map.version) && map.version > VERSION ? 'is newer than this game' : `must be ${VERSION}`);
    return out;
  }
  if (typeof map.name !== 'string' || !map.name.trim()) say('name', 'is missing');
  if (map.credit !== undefined && typeof map.credit !== 'string') say('credit', 'must be text');
  oneOf(map.units, ['degrees', 'metres'], 'units');
  oneOf(map.look, ['village', 'city'], 'look');
  oneOf(map.atmosphere, ['night', 'dusk'], 'atmosphere');
  if (box(map.area, 'area')) {
    if (degrees && !(isPlace([map.area[0], map.area[1]]) && isPlace([map.area[2], map.area[3]]))) say('area', 'is not in degrees; add "units": "metres" if it is in metres');
    else {
      const project = projection(map);
      const [a, b] = [project([map.area[0], map.area[1]]), project([map.area[2], map.area[3]])];
      const [w, h] = [Math.abs(a[0] - b[0]), b[1] - a[1]];
      if (w * h > LARGEST) say('area', `covers ${(w * h / 1e6).toFixed(1)} km², the most is ${LARGEST / 1e6}`);
      if (Math.min(w, h) < 60) say('area', 'must be at least 60 m wide and high');
    }
  }
  if (map.start !== undefined && object(map.start, 'start')) {
    if (!isPlace(map.start.at)) say('start.at', 'must be a point');
    size(map.start.heading, 'start.heading', -360, 360);
  }
  if (!Array.isArray(map.roads) || !map.roads.length) say('roads', 'must be a list with at least one road');
  else {
    each(map.roads, 'roads', (r, at) => {
      places(r.line, `${at}.line`, 2);
      oneOf(r.kind, [...Object.keys(DRIVEN), ...Object.keys(WALKED)], `${at}.kind`);
      oneOf(r.surface, SURFACES, `${at}.surface`);
      size(r.width, `${at}.width`, 1, 40);
      size(r.lanes, `${at}.lanes`, 1, 12);
      size(r.sidewalk, `${at}.sidewalk`, 0, 12);
      if (r.name !== undefined && typeof r.name !== 'string') say(`${at}.name`, 'must be text');
    });
    if (!map.roads.some((r) => (r?.kind ?? 'residential') in DRIVEN)) say('roads', 'none of them is for cars');
  }
  each(map.areas, 'areas', (a, at) => {
    if (a.kind === undefined) say(`${at}.kind`, 'is missing');
    oneOf(a.kind, AREAS, `${at}.kind`);
    if (a.line) {
      places(a.line, `${at}.line`, 2);
      size(a.width ?? NaN, `${at}.width`, 0.5, 500);
    } else places(a.outline, `${at}.outline`, 3);
    if (a.holes !== undefined && !Array.isArray(a.holes)) say(`${at}.holes`, 'must be a list of outlines');
    else a.holes?.forEach((h, i) => places(h, `${at}.holes[${i}]`, 3));
  });
  each(map.buildings, 'buildings', (b, at) => {
    places(b.outline, `${at}.outline`, 3);
    if (b.holes !== undefined && !Array.isArray(b.holes)) say(`${at}.holes`, 'must be a list of outlines');
    else b.holes?.forEach((h, i) => places(h, `${at}.holes[${i}]`, 3));
    oneOf(b.style, Object.keys(STYLES), `${at}.style`);
    size(b.height, `${at}.height`, 1, 400);
    size(b.levels, `${at}.levels`, 0, 120);
    size(b.base, `${at}.base`, 0, 400);
    color(b.color, `${at}.color`);
    if (b.roof !== undefined && object(b.roof, `${at}.roof`)) {
      oneOf(b.roof.shape, ROOFS, `${at}.roof.shape`);
      oneOf(b.roof.material, Object.keys(COVERS), `${at}.roof.material`);
      size(b.roof.height, `${at}.roof.height`, 0, 100);
      color(b.roof.color, `${at}.roof.color`);
    }
  });
  each(map.barriers, 'barriers', (b, at) => {
    if (b.kind === undefined) say(`${at}.kind`, 'is missing');
    oneOf(b.kind, BARRIERS, `${at}.kind`);
    places(b.line, `${at}.line`, 2);
    size(b.height, `${at}.height`, 0.3, 8);
  });
  for (const key of ['trees', 'lamps', 'benches', 'bollards', 'crossings'] as const) if (map[key] !== undefined) places(map[key], key, 0);
  each(map.labels, 'labels', (l, at) => {
    if (!isPlace(l.at)) say(`${at}.at`, 'must be a point');
    if (typeof l.text !== 'string') say(`${at}.text`, 'must be text');
  });
  each(map.backdrop, 'backdrop', (b, at) => {
    if (!isPlace(b.at)) say(`${at}.at`, 'must be a point');
    size(b.w ?? NaN, `${at}.w`, 1, 300);
    size(b.d ?? NaN, `${at}.d`, 1, 300);
    size(b.h ?? NaN, `${at}.h`, 1, 450);
    size(b.yaw, `${at}.yaw`, -360, 360);
    color(b.color, `${at}.color`);
    color(b.roof, `${at}.roof`);
    if (b.glow !== undefined && typeof b.glow !== 'boolean') say(`${at}.glow`, 'must be true or false');
  });
  for (const key of ['relief', 'horizon'] as const) {
    const r = map[key];
    if (r === undefined || !object(r, key)) continue;
    box(r.area, `${key}.area`);
    if (!(Number.isInteger(r.columns) && Number.isInteger(r.rows) && r.columns > 1 && r.rows > 1)) say(key, '"columns" and "rows" must be whole numbers above 1');
    else if (!Array.isArray(r.heights) || r.heights.length !== r.columns * r.rows) say(`${key}.heights`, `must hold columns x rows = ${r.columns * r.rows} numbers, not ${r.heights?.length}`);
    else {
      const i = r.heights.findIndex((h) => !isNumber(h) || h < -500 || h > 9000);
      if (i >= 0) say(`${key}.heights[${i}]`, `${r.heights[i]} is not a height in metres; fill gaps in the data`);
    }
  }
  if (map.relief && Array.isArray(map.relief.area) && Array.isArray(map.area)) {
    const [r, a] = [map.relief.area, map.area];
    if (r[0] > a[0] || r[1] > a[1] || r[2] < a[2] || r[3] < a[3]) say('relief.area', 'must cover the whole of "area"');
  }
  return out;
}

/** To metres from the middle of the map. The game's +X is west, +Z north. */
function projection(map: Pick<Carmap, 'area' | 'units'>) {
  const [w, s, e, n] = map.area;
  const [lon, lat] = [(w + e) / 2, (s + n) / 2];
  const [kx, kz] = map.units === 'metres' ? [1, 1] : [111320 * Math.cos((lat * Math.PI) / 180), 111180];
  return ([x, z]: number[]): Spot => [-(x - lon) * kx, (z - lat) * kz];
}

/** A smooth surface through a grid of heights whose first row is the northern one */
function surface(h: Heights, project: (p: number[]) => Spot) {
  const [x0, z0] = project([h.area[0], h.area[3]]);
  const [x1, z1] = project([h.area[2], h.area[1]]);
  const cols = h.columns;
  const rows = h.rows;
  const maxC = cols - 1;
  const maxR = rows - 1;
  const hs = Float64Array.from(h.heights);
  const sx = maxC / (x1 - x0);
  const sz = maxR / (z1 - z0);
  const curve = (a: number, b: number, c: number, d: number, t: number) =>
    b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  return (x: number, z: number) => {
    let u = (x - x0) * sx;
    if (u < 0) u = 0; else if (u > maxC) u = maxC;
    let v = (z - z0) * sz;
    if (v < 0) v = 0; else if (v > maxR) v = maxR;
    const i = u | 0;
    const j = v | 0;
    const fu = u - i;
    const fv = v - j;
    if (i >= 1 && i <= maxC - 2 && j >= 1 && j <= maxR - 2) {
      const o0 = (j - 1) * cols + i;
      const o1 = o0 + cols;
      const o2 = o1 + cols;
      const o3 = o2 + cols;
      const r0 = curve(hs[o0 - 1], hs[o0], hs[o0 + 1], hs[o0 + 2], fu);
      const r1 = curve(hs[o1 - 1], hs[o1], hs[o1 + 1], hs[o1 + 2], fu);
      const r2v = curve(hs[o2 - 1], hs[o2], hs[o2 + 1], hs[o2 + 2], fu);
      const r3 = curve(hs[o3 - 1], hs[o3], hs[o3 + 1], hs[o3 + 2], fu);
      return curve(r0, r1, r2v, r3, fv);
    }
    const i0 = i > 0 ? i - 1 : 0;
    const i1 = i;
    const i2 = i < maxC ? i + 1 : maxC;
    const i3 = i + 2 < maxC ? i + 2 : maxC;
    const j0 = (j > 0 ? j - 1 : 0) * cols;
    const j1 = j * cols;
    const j2 = (j < maxR ? j + 1 : maxR) * cols;
    const j3 = (j + 2 < maxR ? j + 2 : maxR) * cols;
    const r0 = curve(hs[j0 + i0], hs[j0 + i1], hs[j0 + i2], hs[j0 + i3], fu);
    const r1 = curve(hs[j1 + i0], hs[j1 + i1], hs[j1 + i2], hs[j1 + i3], fu);
    const r2v = curve(hs[j2 + i0], hs[j2 + i1], hs[j2 + i2], hs[j2 + i3], fu);
    const r3 = curve(hs[j3 + i0], hs[j3 + i1], hs[j3 + i2], hs[j3 + i3], fu);
    return curve(r0, r1, r2v, r3, fv);
  };
}

/** O(1) 2D spatial hash for point spacing checks (replaces O(N²) array scans). */
class PointGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly inv: number;
  constructor(cellSize: number) { this.inv = 1 / cellSize; }
  private key(cx: number, cz: number) { return ((cx + 32768) << 16) | ((cz + 32768) & 0xffff); }
  add(x: number, z: number) {
    const k = this.key(Math.floor(x * this.inv), Math.floor(z * this.inv));
    let bucket = this.cells.get(k);
    if (!bucket) this.cells.set(k, (bucket = []));
    bucket.push(x, z);
  }
  /** True if every stored point is strictly farther than `d` from `(x, z)` */
  apart(x: number, z: number, d: number) {
    const d2 = d * d;
    const c0 = Math.floor((x - d) * this.inv);
    const c1 = Math.floor((x + d) * this.inv);
    const r0 = Math.floor((z - d) * this.inv);
    const r1 = Math.floor((z + d) * this.inv);
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const bucket = this.cells.get(this.key(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i += 2) {
          const dx = bucket[i] - x, dz = bucket[i + 1] - z;
          if (dx * dx + dz * dz <= d2) return false;
        }
      }
    }
    return true;
  }
}

/** O(1) spatial hash for road segments (accelerates crossing snap & parked-car junction clearance). */
class RoadGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly ax: Float64Array;
  private readonly az: Float64Array;
  private readonly dx: Float64Array;
  private readonly dz: Float64Array;
  private readonly invLenSq: Float64Array;
  private readonly heading: Float64Array;
  private readonly roadIdx: Int32Array;
  private readonly inv = 1 / 16;

  constructor(lines: Spot[][]) {
    let total = 0;
    for (let r = 0; r < lines.length; r++) total += Math.max(0, lines[r].length - 1);
    this.ax = new Float64Array(total);
    this.az = new Float64Array(total);
    this.dx = new Float64Array(total);
    this.dz = new Float64Array(total);
    this.invLenSq = new Float64Array(total);
    this.heading = new Float64Array(total);
    this.roadIdx = new Int32Array(total);
    let idx = 0;
    for (let r = 0; r < lines.length; r++) {
      const line = lines[r];
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        const ux = b[0] - a[0], uz = b[1] - a[1];
        const m = ux * ux + uz * uz || 1e-9;
        this.ax[idx] = a[0];
        this.az[idx] = a[1];
        this.dx[idx] = ux;
        this.dz[idx] = uz;
        this.invLenSq[idx] = 1 / m;
        this.heading[idx] = Math.atan2(ux, uz);
        this.roadIdx[idx] = r;
        const c0 = Math.floor((a[0] < b[0] ? a[0] : b[0]) * this.inv);
        const c1 = Math.floor((a[0] > b[0] ? a[0] : b[0]) * this.inv);
        const r0 = Math.floor((a[1] < b[1] ? a[1] : b[1]) * this.inv);
        const r1 = Math.floor((a[1] > b[1] ? a[1] : b[1]) * this.inv);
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

  /** True if every road other than `skipRoad` is strictly farther than `dist` from `(x, z)` */
  clearOfOthers(x: number, z: number, skipRoad: number, dist: number) {
    const d2 = dist * dist;
    const c0 = Math.floor((x - dist) * this.inv);
    const c1 = Math.floor((x + dist) * this.inv);
    const r0 = Math.floor((z - dist) * this.inv);
    const r1 = Math.floor((z + dist) * this.inv);
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const bucket = this.cells.get(((cx + 32768) << 16) | ((cz + 32768) & 0xffff));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const s = bucket[k];
          if (this.roadIdx[s] === skipRoad) continue;
          const ax = this.ax[s], az = this.az[s], ux = this.dx[s], uz = this.dz[s];
          let t = ((x - ax) * ux + (z - az) * uz) * this.invLenSq[s];
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const ex = x - ax - ux * t, ez = z - az - uz * t;
          if (ex * ex + ez * ez <= d2) return false;
        }
      }
    }
    return true;
  }

  /** Closest road segment within `maxDist` (or exact full search fallback if none nearby) */
  nearest(x: number, z: number, maxDist: number) {
    let bestD2 = maxDist * maxDist;
    let bestRoad = -1;
    let bestHeading = 0;
    const c0 = Math.floor((x - maxDist) * this.inv);
    const c1 = Math.floor((x + maxDist) * this.inv);
    const r0 = Math.floor((z - maxDist) * this.inv);
    const r1 = Math.floor((z + maxDist) * this.inv);
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = r0; cz <= r1; cz++) {
        const bucket = this.cells.get(((cx + 32768) << 16) | ((cz + 32768) & 0xffff));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const s = bucket[k];
          const ax = this.ax[s], az = this.az[s], ux = this.dx[s], uz = this.dz[s];
          let t = ((x - ax) * ux + (z - az) * uz) * this.invLenSq[s];
          if (t < 0) t = 0; else if (t > 1) t = 1;
          const ex = x - ax - ux * t, ez = z - az - uz * t;
          const d2 = ex * ex + ez * ez;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestRoad = this.roadIdx[s];
            bestHeading = this.heading[s];
          }
        }
      }
    }
    return { road: bestRoad, d: Math.sqrt(bestD2), heading: bestHeading };
  }
}

const { hypot } = Math;
const flatten = (r: number[][]) => r.flat().map(r2);
const rectangle = (x0: number, z0: number, x1: number, z1: number) => [toC([[x0, z0], [x1, z0], [x1, z1], [x0, z1]])];
const opened = (paths: Path[], d: number) => grow(grow(paths, -d), d);
/** Points at even steps along a line, with the direction there */
function along(line: Spot[], step: number, first = 0) {
  const out: { at: Spot; d: Spot; run: number }[] = [];
  let run = 0;
  let next = first;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const l = hypot(b[0] - a[0], b[1] - a[1]);
    if (l < 1e-6) continue;
    const d: Spot = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    for (; next <= run + l; next += step) out.push({ at: [a[0] + d[0] * (next - run), a[1] + d[1] * (next - run)], d, run: next });
    run += l;
  }
  return out;
}

/** Work out the whole town. `warn` is told about things that are odd but not wrong. */
export function build(source: Carmap, warn: (text: string) => void = () => {}): CityMap {
  const wrong = problems(source);
  if (wrong.length) throw new Error(wrong.length > 20 ? [...wrong.slice(0, 20), `and ${wrong.length - 20} more`].join('\n') : wrong.join('\n'));

  let seed = 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = <T>(l: T[]) => l[Math.floor(random() * l.length)];
  const project = projection(source);
  const city = source.look === 'city';
  const extras = source.extras !== false;
  const [east, south] = project([source.area[2], source.area[1]]);
  const [west, north] = project([source.area[0], source.area[3]]);
  const bounds: CityMap['bounds'] = [r2(east), r2(south), r2(west), r2(north)];
  const region = rectangle(east + 1, south + 1, west - 1, north - 1);
  const within = ([x, z]: Spot, m = 0) => x > east + m && x < west - m && z > south + m && z < north - m;
  const shape = (outline: Place[], holes: Place[][] = []) => {
    const outer = union([toC(orient(outline.map(project)))]);
    return holes.length ? minus(outer, holes.map((h) => toC(orient(h.map(project))))) : outer;
  };

  // --- Roads
  const roads = source.roads.map((r) => {
    const kind = r.kind ?? 'residential';
    const driven = kind in DRIVEN;
    const width = r.width ?? (driven ? Math.max(DRIVEN[kind][0], (r.lanes ?? 0) * 3) : WALKED[kind]);
    const line = r.line.map(project).filter((p, i, all) => !i || hypot(p[0] - all[i - 1][0], p[1] - all[i - 1][1]) > 0.05);
    const surface = r.surface ?? (kind === 'track' || kind === 'path' ? 'dirt' : 'asphalt');
    return { kind, driven, width, line, surface, name: r.name ?? '', bridge: !!r.bridge, lanes: r.lanes, sidewalk: r.sidewalk ?? (driven ? DRIVEN[kind][1] * (city && DRIVEN[kind][1] ? 1.8 : 1) : 0) };
  }).filter((r) => r.line.length > 1 && r.line.some((p) => within(p, -40)));
  if (!roads.some((r) => r.driven && r.line.some((p) => within(p)))) throw new Error('roads: none for cars lies inside "area". Are longitude and latitude swapped?');
  const wheels = roads.filter((r) => r.driven);
  if (roads.length < source.roads.length) warn(`roads: ${source.roads.length - roads.length} of ${source.roads.length} lie outside "area", left out`);

  const EDGE = 4000;
  // Local box covers the entire inner relief grid (+60 m past area) so Clipper never crunches 4 km horizon polygons
  const localBox = rectangle(east - 60, south - 60, west + 60, north + 60);
  const localMinX = Math.round((east - 60) * S);
  const localMaxX = Math.round((west + 60) * S);
  const localMinZ = Math.round((south - 60) * S);
  const localMaxZ = Math.round((north + 60) * S);
  const clipLocal = (paths: Path[]) => {
    if (!paths.length) return [];
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < paths.length; i++) {
      const r = paths[i];
      for (let k = 0; k < r.length; k++) {
        const { X, Y } = r[k];
        if (X < x0) x0 = X;
        if (X > x1) x1 = X;
        if (Y < z0) z0 = Y;
        if (Y > z1) z1 = Y;
      }
    }
    if (x1 < localMinX || x0 > localMaxX || z1 < localMinZ || z0 > localMaxZ) return [];
    if (x0 >= localMinX && x1 <= localMaxX && z0 >= localMinZ && z1 <= localMaxZ) return paths;
    return inter(paths, localBox);
  };
  const rawAreas = (source.areas ?? []).map((a) => ({ kind: a.kind, paths: a.line ? thick([a.line.map(project)], a.width!) : shape(a.outline!, a.holes) }));
  const areas = rawAreas.map((a) => ({ kind: a.kind, paths: clipLocal(a.paths) })).filter((a) => a.paths.length > 0);
  const kinds = (...k: string[]) => union(areas.filter((a) => k.includes(a.kind)).flatMap((a) => a.paths));

  // --- Relief: streets levelled across and smoothed along, water in its bed
  const raw = source.relief ? surface(source.relief, project) : () => 0;
  const beyond = source.horizon ? surface(source.horizon, project) : raw;
  const zero = source.relief ? raw(0, 0) : 0;
  const size = (west - east) * (north - south);
  const step = size > 4e6 ? 4 : size > 2.5e6 ? 2.5 : 2;
  const invStep = 1 / step;
  const step2 = step * step;
  const FAR = 40;
  const [x0, z0] = [Math.floor((east - 10) / FAR) * FAR, Math.floor((south - 10) / FAR) * FAR];
  const [x1, z1] = [Math.ceil((west + 10) / FAR) * FAR, Math.ceil((north + 10) / FAR) * FAR];
  const columns = Math.round((x1 - x0) / step) + 1;
  const rows = Math.round((z1 - z0) / step) + 1;
  const totalNodes = columns * rows;
  const heights = new Array<number>(totalNodes);
  for (let j = 0, k = 0; j < rows; j++) {
    const z = z0 + j * step;
    for (let i = 0; i < columns; i++, k++) heights[k] = raw(x0 + i * step, z) - zero;
  }
  const pull = new Float32Array(totalNodes);
  const level = new Float64Array(totalNodes);
  const strength = new Float64Array(totalNodes);
  for (const r of wheels) {
    const steps = along(r.line, 1.5);
    const plen = steps.length + 1;
    const px = new Float64Array(plen);
    const pz = new Float64Array(plen);
    for (let n = 0; n < steps.length; n++) {
      px[n] = steps[n].at[0];
      pz[n] = steps[n].at[1];
    }
    const lastPt = r.line[r.line.length - 1];
    px[plen - 1] = lastPt[0];
    pz[plen - 1] = lastPt[1];
    let h = new Float64Array(plen);
    for (let n = 0; n < plen; n++) h[n] = raw(px[n], pz[n]) - zero;
    if (r.bridge) {
      const h0 = h[0], dh = h[plen - 1] - h0, invLast = 1 / (plen - 1);
      for (let i = 0; i < plen; i++) h[i] = h0 + dh * i * invLast;
    } else {
      // Ends stay put, so streets still meet
      let hNext = new Float64Array(plen);
      hNext[0] = h[0];
      hNext[plen - 1] = h[plen - 1];
      for (let pass = 0; pass < 14; pass++) {
        for (let i = 1; i < plen - 1; i++) hNext[i] = (h[i - 1] + 2 * h[i] + h[i + 1]) * 0.25;
        const tmp = h; h = hNext; hNext = tmp;
      }
    }
    const full = r.width * 0.5 + r.sidewalk + 0.4 + step * 0.5;
    const reach = r.width * 0.5 + r.sidewalk + 1 + step * 1.6;
    const reach2 = reach * reach;
    const invSpan = 1 / (reach - full);
    const R = reach * invStep;
    const factor = r.kind === 'service' || r.kind === 'track' ? 0.3 : 1;
    for (let n = 0; n < plen; n++) {
      const ci = (px[n] - x0) * invStep;
      const cj = (pz[n] - z0) * invStep;
      const hn = h[n];
      const jStart = Math.max(0, Math.ceil(cj - R));
      const jEnd = Math.min(rows - 1, Math.floor(cj + R));
      const iStart = Math.max(0, Math.ceil(ci - R));
      const iEnd = Math.min(columns - 1, Math.floor(ci + R));
      for (let j = jStart; j <= jEnd; j++) {
        const dj = j - cj;
        const dj2 = dj * dj;
        const rowOff = j * columns;
        for (let i = iStart; i <= iEnd; i++) {
          const di = i - ci;
          const d2 = (di * di + dj2) * step2;
          if (d2 > reach2) continue;
          const d = Math.sqrt(d2);
          const k = rowOff + i;
          const w = factor / (d2 * d2 + 0.4);
          level[k] += hn * w;
          strength[k] += w;
          let pVal = (reach - d) * invSpan;
          if (pVal > 1) pVal = 1;
          else if (pVal < 0) pVal = 0;
          if (pVal > pull[k]) pull[k] = pVal;
        }
      }
    }
  }
  const water = kinds('water');
  const bed = grow(water, -0.5);
  // Water gathers in low places: few of its banks have lower ground close by
  const banks = source.relief ? water.flatMap((p) => fromC(p)).filter((p) => within(p, 40)) : [];
  const perched = banks.filter(([x, z]) => {
    const h = raw(x, z) - 1.5;
    for (let k = 0; k < 12; k++) {
      const a = (k * Math.PI) / 6;
      if (raw(x + 40 * Math.sin(a), z + 40 * Math.cos(a)) < h) return true;
    }
    return false;
  });
  if (perched.length > banks.length / 2) warn('relief: most of the water lies higher than ground close by. Is the grid upside down? Its first row is the northern one');
  rasterizePolygonsToGrid(bed, x0, z0, step, columns, rows, (rowBase, iStart, iEnd) => {
    for (let i = iStart; i <= iEnd; i++) heights[rowBase + i] -= 1.3;
  });
  for (let k = 0; k < totalNodes; k++) {
    if (strength[k]) heights[k] += (level[k] / strength[k] - heights[k]) * pull[k];
  }
  // Coarse hills outside, met along the border
  const [fx0, fz0] = [x0 - Math.ceil(EDGE / FAR) * FAR, z0 - Math.ceil(EDGE / FAR) * FAR];
  const farColumns = Math.round((x1 - x0) / FAR) + 2 * Math.ceil(EDGE / FAR) + 1;
  const farRows = Math.round((z1 - z0) / FAR) + 2 * Math.ceil(EDGE / FAR) + 1;
  const fx1 = fx0 + (farColumns - 1) * FAR;
  const fz1 = fz0 + (farRows - 1) * FAR;
  const farHeights = new Array<number>(farColumns * farRows);
  for (let j = 0, k = 0; j < farRows; j++) {
    const z = fz0 + j * FAR;
    const zIn = z >= z0 && z <= z1;
    for (let i = 0; i < farColumns; i++, k++) {
      const x = fx0 + i * FAR;
      farHeights[k] = r2((zIn && x >= x0 && x <= x1 ? raw : beyond)(x, z) - zero);
    }
  }
  const plain = { tints: [], palette: [] };
  const far = new Terrain({ x0: fx0, z0: fz0, step: FAR, columns: farColumns, heights: farHeights, ...plain });
  for (let j = 0, k = 0; j < rows; j++) {
    const ej = Math.min(j, rows - 1 - j);
    const z = z0 + j * step;
    for (let i = 0; i < columns; i++, k++) {
      const edge = Math.min(i, columns - 1 - i, ej) * step;
      if (edge < 20) heights[k] += (far.at(x0 + i * step, z) - heights[k]) * (1 - edge * 0.05);
      heights[k] = r2(heights[k]);
    }
  }
  const terrain = new Terrain({ x0, z0, step, columns, heights, ...plain });
  const ground = (p: Spot) => terrain.at(p[0], p[1]);

  // --- Buildings
  interface Plan { b: House; p: Spot[][]; m2: number; solid: boolean }
  const plans: Plan[] = [];
  let [outside, small] = [0, 0];
  (source.buildings ?? []).forEach((b, i) => {
    const pieces = polygons(shape(b.outline, b.holes));
    if (!pieces.length) return warn(`buildings[${i}]: the outline has no area, left out`);
    for (const p of pieces) {
      const simple = p.map((r) => fromC(Clipper.CleanPolygon(toC(r), 0.12 * S))).filter((r) => r.length > 2);
      if (!simple.length || area(simple[0]) < 3) {
        small++;
        continue;
      }
      if (within(centre(simple[0]), 3)) plans.push({ b, p: simple, m2: area(simple[0]), solid: !(b.base! > 2) });
      else outside++;
    }
  });
  if (outside) warn(`buildings: ${outside} lie outside "area", left out`);
  if (small) warn(`buildings: ${small} are smaller than 3 m², left out`);
  const everything = union(plans.filter((q) => q.solid).map((q) => toC(orient(q.p[0]))));
  const buildings: Building[] = [];
  for (const { b, p, m2, solid } of plans) {
    let innerVal: number | undefined;
    const getInner = () => (innerVal ??= inradius(p.map(toC)));
    let [touching, round] = [0, 0];
    const outerRing = p[0];
    for (let i = 0, n = outerRing.length; i < n; i++) {
      const a = outerRing[i];
      const e = outerRing[i + 1 < n ? i + 1 : 0];
      const dx = e[0] - a[0], dz = e[1] - a[1];
      const l = Math.hypot(dx, dz) || 1e-6;
      round += l;
      if (insideAnyXY((a[0] + e[0]) * 0.5 + (dz / l) * 0.5, (a[1] + e[1]) * 0.5 - (dx / l) * 0.5, everything)) touching += l;
    }
    const terrace = touching / round > 0.12;
    const kind = (b.kind ?? '').toLowerCase();
    let style = b.style && STYLES[b.style];
    if (!style) {
      if (/church|chapel|cathedral|mosque|temple|synagogue|basilica/.test(kind)) style = city ? 'gothic' : 'church';
      else if (/townhall|castle|palace/.test(kind)) style = city ? 'civic' : 'hall';
      else if (/industrial|warehouse|hangar|supermarket|farm_auxiliary|barn|greenhouse/.test(kind)) style = 'shed';
      else if (/retail|commercial|shop|restaurant|cafe|hotel/.test(kind) && m2 < 900) style = city ? 'haussmann' : 'shop';
      else if (/garage|shed|hut|roof|carport/.test(kind)) style = city ? 'old' : 'villa';
      else if (city) style = /government|hospital|school|university|public|museum|train_station|office/.test(kind) || m2 > 2600 ? 'civic' : random() < 0.35 ? 'old' : 'haussmann';
      else style = m2 > 1100 ? 'shed' : terrace || /apartments|terrace/.test(kind) ? (random() < 0.12 ? 'rubble' : 'village') : 'villa';
    }
    const urban = style === 'haussmann' || style === 'old' || style === 'civic' || style === 'gothic';
    const tiny = m2 < 34;
    const roof = b.roof?.shape ?? (style === 'shed' || tiny && urban ? (m2 > 2000 ? 'flat' : 'gabled') : urban ? (m2 > 45 && style !== 'gothic' && getInner() > 2.5 ? 'mansard' : style === 'gothic' ? 'gabled' : 'flat') : p[0].length <= 6 ? 'gabled' : 'hipped');
    const usual = roof === 'flat' ? 0 : roof === 'mansard' ? 3.4 : roof === 'dome' ? getInner() : roof === 'skillion' ? Math.min(getInner(), 2) : style === 'shed' ? Math.min(getInner() * 0.3, 2.5) : style === 'church' || style === 'gothic' ? getInner() * 1.1 : Math.min(getInner() * 0.5, 3.2);
    const total = b.height ?? (b.levels ? b.levels * 3 + 0.6 : tiny || /garage|shed|hut|carport/.test(kind) ? 2.6 : style === 'church' || style === 'gothic' ? 10 : style === 'shed' ? 6.5 : urban ? 15 + random() * 3 : style === 'villa' ? 3.4 + random() * 2.4 : 6 + random() * 3) + (b.roof?.height ?? usual);
    const rise = Math.min(b.roof?.height ?? usual, total * 0.6);
    const levels = p[0].map(ground);
    const [low, high] = [Math.min(...levels), Math.max(...levels)];
    const foot = levels.reduce((s, v) => s + v) / levels.length;
    const eaves = Math.max(foot + total - rise, solid ? high + 2 : foot + (b.base ?? 0) + 0.2);
    const made = roofFaces(p, eaves, roof, rise, undefined, innerVal);
    const cover = b.roof?.material ? COVERS[b.roof.material] : urban ? undefined : style === 'shed' ? 'metal' : roof === 'flat' ? 'gravel' : 'canal';
    buildings.push({
      s: style, y0: r2(solid ? low - 0.5 : foot + b.base!), y1: r2(eaves), p: (made.wall ?? p).map(flatten),
      ...(made.tops && { t: made.tops.map((r) => r.map(r2)) }),
      r: made.faces.map((f) => f.map(flatten)), m: roof === 'mansard' ? 1 : 0, solid: solid ? 1 : 0, rm: cover,
      c: b.color ?? (style === 'shed' ? pick(['#e4e6e6', '#cfd3d4', '#d9d4c8', '#b9c0c2']) : undefined),
      rc: b.roof?.color ?? (cover === 'canal' ? pick(['#ffe2cc', '#f6cdb2', '#ffd6ba', '#e9bfa4', '#ffffff']) : undefined), w: [],
    });
  }
  const footprint = everything;

  // --- Streets, pavements and squares
  const open = minus(region, grow(footprint, 0.3));
  const lay = (which: typeof roads, extra = 0) => union(which.flatMap((r) => thick([r.line], r.width + extra)));
  const parking = kinds('parking');
  const surfaced = (s: string) => wheels.filter((r) => r.surface === s);
  const fan = opened(inter(lay(surfaced('fan')), open), 0.4);
  const sett = opened(minus(inter(union(lay(surfaced('cobbles')), kinds('cobbles')), open), fan), 0.4);
  const tar = union([...lay(surfaced('asphalt')), ...kinds('asphalt'), ...parking]);
  const asphalt = opened(minus(inter(grow(grow(tar, 1), -1), open), union(fan, sett)), 0.4);
  const carriage = union([...asphalt, ...sett, ...fan]);
  const free = minus(region, union(footprint, carriage));
  const dirt = inter(lay(roads.filter((r) => r.surface === 'dirt')), free);
  const besides = opened(inter(union(wheels.filter((r) => r.sidewalk > 0).flatMap((r) => thick([r.line], r.width + 2 * r.sidewalk))), minus(free, dirt)), 0.3);
  const green = kinds(...Object.keys(GREEN));
  // In a city, whatever lies near houses and is not green is paved
  const footprint14 = city ? grow(footprint, 14) : [];
  const between = city ? minus(inter(footprint14, free), union([...green, ...dirt, ...water])) : [];
  const yard = union(besides, minus(between, grow(water, 0.5)));
  const squares = minus(inter(union(kinds('plaza'), lay(roads.filter((r) => !r.driven && r.surface !== 'dirt'))), free), union(yard, dirt));
  const kerb = inter(minus(grow(carriage, 0.22), carriage), yard);
  const plaza = opened(minus(squares, kerb), 0.05);
  const walk = opened(minus(yard, union(kerb, plaza)), 0.1);
  const paved = union([...carriage, ...kerb, ...plaza, ...walk, ...dirt]);
  const stream = minus(inter(water, region), union(paved, footprint));
  const surfaces: CityMap['surfaces'] = [];
  for (const [k, paths] of Object.entries({ stream, park: dirt, asphalt, sett, fan, kerb, plaza, walk }) as [CityMap['surfaces'][number]['k'], Path[]][]) {
    if (!paths.length) continue;
    // Cut into squares, so out-of-view pieces are skipped and triangles stay compact
    const pBounds = computeBounds(paths);
    for (let x = east; x < west; x += 100) {
      const x0S = Math.round(x * S), x1S = Math.round((x + 100) * S);
      const colIn: Path[] = [];
      for (let pi = 0; pi < paths.length; pi++) {
        const o = pi * 4;
        if (pBounds[o + 2] >= x0S && pBounds[o] <= x1S) colIn.push(paths[pi]);
      }
      if (!colIn.length) continue;
      const column = inter(colIn, rectangle(x, south, x + 100, north));
      if (!column.length) continue;
      const cBounds = computeBounds(column);
      for (let z = south; z < north; z += 100) {
        const z0S = Math.round(z * S), z1S = Math.round((z + 100) * S);
        const cellIn: Path[] = [];
        for (let ci = 0; ci < column.length; ci++) {
          const o = ci * 4;
          if (cBounds[o + 3] >= z0S && cBounds[o + 1] <= z1S) cellIn.push(column[ci]);
        }
        if (!cellIn.length) continue;
        const pieces = interPolygons(cellIn, rectangle(x, z, x + 100, z + 100), 0.06);
        for (const p of pieces) if (area(p[0]) > 0.05) surfaces.push({ k, p: p.map(flatten) });
      }
    }
  }

  // --- Things along the streets
  const [crossings, dashes, cars, lamps, hoardings]: number[][][] = [[], [], [], [], []];
  const crossingGrid = new PointGrid(10);
  const dashGrid = new PointGrid(4);
  const lampGrid = new PointGrid(16);
  const carGrid = new PointGrid(8);
  const roadGrid = new RoadGrid(wheels.map((r) => r.line));
  for (const c of source.crossings ?? []) {
    const p = project(c);
    if (!within(p, 2)) continue;
    const best = roadGrid.nearest(p[0], p[1], 45);
    if (best.road >= 0 && best.d < wheels[best.road].width) {
      crossings.push([p[0], p[1], best.heading, wheels[best.road].width]);
      crossingGrid.add(p[0], p[1]);
    }
  }
  const inRoad = (x: number, z: number, dx: number, dz: number, w: number, l: number, paths: Path[]) =>
    insideAnyXY(x + dz * w - dx * l, z - dx * w - dz * l, paths) &&
    insideAnyXY(x - dz * w - dx * l, z + dx * w - dz * l, paths) &&
    insideAnyXY(x - dz * w + dx * l, z + dx * w + dz * l, paths) &&
    insideAnyXY(x + dz * w + dx * l, z - dx * w + dz * l, paths);
  const [offRoad, offWalls, town] = [grow(carriage, 0.35), grow(footprint, 0.2), city ? grow(footprint14, 16) : grow(footprint, 30)];
  for (let ri = 0; ri < wheels.length; ri++) {
    const r = wheels[ri];
    const side = (q: { at: Spot; d: Spot }, o: number): Spot => [q.at[0] - q.d[1] * o, q.at[1] + q.d[0] * o];
    const marked = r.surface === 'asphalt' && (r.lanes ? r.lanes > 1 : ['trunk', 'primary', 'secondary', 'tertiary'].includes(r.kind)) && r.width >= 5.4;
    if (marked) {
      const lanesCount = Math.max(2, r.lanes ?? 2);
      for (const q of along(r.line, 9, 4)) for (let k = 1; k < lanesCount; k++) {
        const o = (k / lanesCount - 0.5) * r.width;
        const px = q.at[0] - q.d[1] * o, pz = q.at[1] + q.d[0] * o;
        if (crossingGrid.apart(px, pz, 5) && inRoad(px, pz, q.d[0], q.d[1], 0.3, 2, asphalt)) {
          dashes.push([px, pz, Math.atan2(q.d[0], q.d[1])]);
          dashGrid.add(px, pz);
        }
      }
    }
    if (extras && !source.lamps && r.sidewalk > 0) for (const q of along(r.line, 29, 9 + random() * 10)) {
      const s = random() < 0.5 ? -1 : 1;
      for (let o = r.width / 2; o < r.width / 2 + r.sidewalk; o += 0.2) {
        const px = q.at[0] - q.d[1] * o * s, pz = q.at[1] + q.d[0] * o * s;
        if (!(px > east + 3 && px < west - 3 && pz > south + 3 && pz < north - 3) || insideAnyXY(px, pz, offRoad) || insideAnyXY(px, pz, offWalls)) continue;
        if (insideAnyXY(px, pz, town) && lampGrid.apart(px, pz, 12)) {
          lamps.push([px, pz]);
          lampGrid.add(px, pz);
        }
        break;
      }
    }
    if (extras && r.width >= 5.5 && (r.kind === 'residential' || r.kind === 'unclassified' && r.sidewalk > 0)) for (const q of along(r.line, 6.4, 6)) {
      const o = r.width / 2 - 1.05;
      const px = q.at[0] - q.d[1] * o, pz = q.at[1] + q.d[0] * o;
      if (random() < 0.35 && insideAnyXY(px, pz, town) && carGrid.apart(px, pz, 5.5) && crossingGrid.apart(px, pz, 8) && inRoad(px, pz, q.d[0], q.d[1], 0.92, 2.2, asphalt) && roadGrid.clearOfOthers(px, pz, ri, 6)) {
        cars.push([px, pz, Math.atan2(q.d[0], q.d[1])]);
        carGrid.add(px, pz);
      }
    }
    // Barriers where a street leaves the map
    const steps = along(r.line, 0.5);
    for (let i = 1; i < steps.length; i++) {
      if (within(steps[i].at, 4) === within(steps[i - 1].at, 4)) continue;
      const q = steps[i];
      for (let o = -r.width / 2 - 0.6; o < r.width / 2 + 1; o += 2.4) hoardings.push([...side(q, o + 0.6), Math.atan2(q.d[0], q.d[1]) + Math.PI / 2]);
    }
  }
  // Rows of bays in car parks
  const lanes = parking.length ? union(wheels.flatMap((r) => thick([r.line], 3.4))) : [];
  for (const [ring] of interPolygons(parking, region)) {
    if (area(ring) < 60) continue;
    let [long, o, d]: [number, Spot, Spot] = [0, ring[0], [1, 0]];
    ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]; const l = hypot(b[0] - a[0], b[1] - a[1]); if (l > long) [long, o, d] = [l, a, [(b[0] - a[0]) / l, (b[1] - a[1]) / l]]; });
    const lot = inter([toC(orient(ring))], asphalt);
    const across: Spot = [-d[1], d[0]];
    const deep = Math.max(...ring.map((q) => (q[0] - o[0]) * across[0] + (q[1] - o[1]) * across[1]));
    const reach = ring.map((q) => (q[0] - o[0]) * d[0] + (q[1] - o[1]) * d[1]);
    for (let row = 0; row * 7.9 < deep; row++) for (let u = Math.min(...reach) + 1.4; u < Math.max(...reach); u += 2.5) {
      const v = 2.7 + Math.floor(row / 2) * 15.8 + (row % 2) * 10.6;
      const px = o[0] + d[0] * u + across[0] * v, pz = o[1] + d[1] * u + across[1] * v;
      if (!inRoad(px, pz, across[0], across[1], 1.1, 2.4, lot) || [-2.3, 0, 2.3].some((m) => insideAnyXY(px + across[0] * m, pz + across[1] * m, lanes))) continue;
      const heading = Math.atan2(across[0], across[1]);
      for (const s of [-1.25, 1.25]) for (const w of [-0.9, 0.9]) {
        const qx = px + d[0] * s + across[0] * w, qz = pz + d[1] * s + across[1] * w;
        if (dashGrid.apart(qx, qz, 0.4)) {
          dashes.push([qx, qz, heading]);
          dashGrid.add(qx, qz);
        }
      }
      if (extras && random() < 0.45 && carGrid.apart(px, pz, 2.3)) {
        cars.push([px, pz, heading + (random() < 0.5 ? Math.PI : 0)]);
        carGrid.add(px, pz);
      }
    }
  }

  // --- Walls, hedges and fences
  const [hedge, fence]: number[][][] = [[], []];
  let thin = 2;
  while (wallThickness(thin) > 0.3) thin++;
  const wallPiece = (a: Spot, b: Spot, h: number, tint: string) => {
    const l = hypot(b[0] - a[0], b[1] - a[1]);
    if (l < 0.3) return;
    const n = [(-(b[1] - a[1]) / l) * 0.17, ((b[0] - a[0]) / l) * 0.17];
    const ring = orient([[a[0] - n[0], a[1] - n[1]], [b[0] - n[0], b[1] - n[1]], [b[0] + n[0], b[1] + n[1]], [a[0] + n[0], a[1] + n[1]]]);
    const tops = ring.map((q) => r2(ground(q) + h));
    const w = ring.map((q, i) => (hypot(ring[(i + 1) % 4][0] - q[0], ring[(i + 1) % 4][1] - q[1]) > 0.5 ? thin : 0)).join('');
    buildings.push({ s: 'wall', y0: r2(Math.min(...tops) - h - 0.7), y1: Math.max(...tops), p: [flatten(ring)], t: [tops], r: [[flatten(ring.map((q, i) => [q[0], tops[i], q[1]]))]], c: tint, solid: 1, w: [w] });
  };
  const pieces = (line: Spot[], use: (a: Spot, b: Spot) => void) => {
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const n = Math.max(1, Math.ceil(hypot(b[0] - a[0], b[1] - a[1]) / 4));
      const at = (k: number): Spot => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
      for (let k = 0; k < n; k++) use(at(k), at(k + 1));
    }
  };
  const offStreet = grow(carriage, 0.3);
  for (const b of source.barriers ?? []) pieces(b.line.map(project), (p, q) => {
    // Never across a street
    if (![p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] as Spot, q].every((c) => within(c, 2) && !insideAnyXY(c[0], c[1], offStreet))) return;
    if (b.kind === 'wall') wallPiece(p, q, b.height ?? 1.4, '#efe3cf');
    else (b.kind === 'hedge' ? hedge : fence).push(flatten([p, q]));
  });
  for (const r of wheels.filter((q) => q.bridge)) for (const s of [-1, 1]) {
    pieces(r.line.map((p, i): Spot => {
      const [a, b] = [r.line[Math.max(0, i - 1)], r.line[Math.min(r.line.length - 1, i + 1)]];
      const l = hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const o = s * (r.width / 2 + r.sidewalk + 0.4);
      return [p[0] - ((b[1] - a[1]) / l) * o, p[1] + ((b[0] - a[0]) / l) * o];
    }), (p, q) => [p, q].every((c) => within(c, 2) && !insideAnyXY(c[0], c[1], offStreet)) && wallPiece(p, q, 0.95, '#f3e7d2'));
  }
  if (extras && !city) {
    const keepOut = union([...grow(footprint, 0.5), ...grow(carriage, 0.5), ...grow(plaza, 1), ...grow(dirt, 1), ...grow(walk, 0.05), ...water]);
    const nearHouse = grow(footprint, 24);
    // None beside those given
    const given = union((source.barriers ?? []).flatMap((b) => thick([b.line.map(project)], 16)));
    for (const r of polygons(grow(union(carriage, walk), 0.45)).flat()) {
      let [kind, left, h, tint] = ['wall', 0, 1.3, '#efe3cf'];
      pieces([...r, r[0]], (p, q) => {
        const l = hypot(q[0] - p[0], q[1] - p[1]);
        if (l < 0.4) return;
        if ((left -= l) < 0) {
          left = 16 + random() * 22;
          kind = kind === 'none' ? (random() < 0.5 ? 'hedge' : 'wall') : 'none';
          if (kind === 'none') left = 5;
          h = 0.9 + random() * 0.9;
          tint = pick(['#efe3cf', '#dccfbd', '#fffaf0', '#e8d6bb']);
        }
        const mx = (p[0] + q[0]) * 0.5, mz = (p[1] + q[1]) * 0.5;
        const nx = (q[1] - p[1]) / l, nz = -(q[0] - p[0]) / l;
        if (kind === 'none' || !(mx > east + 4 && mx < west - 4 && mz > south + 4 && mz < north - 4) || insideAnyXY(p[0], p[1], keepOut) || insideAnyXY(mx, mz, keepOut) || insideAnyXY(q[0], q[1], keepOut) || insideAnyXY(mx, mz, given)) return;
        if (!insideAnyXY(mx, mz, nearHouse) || !insideAnyXY(mx + nx * 14, mz + nz * 14, nearHouse)) return;
        if (kind === 'wall') wallPiece(p, q, h, tint);
        else hedge.push(flatten([p, q]));
      });
    }
  }

  // --- Trees: those given, then woods and gardens
  const obstructed = union([...grow(footprint, 1), ...grow(carriage, 0.7), ...water]);
  const planted = new PointGrid(8);
  const trees: CityMap['trees'] = [];
  const plant = (px: number, pz: number, h: number, gap: number) => {
    if (!planted.apart(px, pz, gap)) return;
    if (!(px > east + 1 && px < west - 1 && pz > south + 1 && pz < north - 1) || insideAnyXY(px, pz, obstructed)) return;
    planted.add(px, pz);
    trees.push([r2(px), 0, r2(pz), r2(h)]);
  };
  const MOST = 14000;
  for (const t of source.trees ?? []) if (trees.length < MOST) {
    const pt = project(t);
    plant(pt[0], pt[1], isNumber(t[2]) ? clamp(t[2], 1, 40) : 6 + random() * 5, 1.5);
  }
  if (source.trees && source.trees.length > MOST) warn(`trees: only the first ${MOST} are used`);
  const scatter = (paths: Path[], gap: number, low: number, high: number, chance: number, most: number) => {
    if (!paths.length) return;
    const clipped = inter(paths, region);
    if (!clipped.length) return;
    let cMinX = Infinity, cMaxX = -Infinity, cMinY = Infinity, cMaxY = -Infinity;
    for (let i = 0; i < clipped.length; i++) {
      const r = clipped[i];
      for (let k = 0; k < r.length; k++) {
        const { X, Y } = r[k];
        if (X < cMinX) cMinX = X;
        if (X > cMaxX) cMaxX = X;
        if (Y < cMinY) cMinY = Y;
        if (Y > cMaxY) cMaxY = Y;
      }
    }
    const padS = 2 * S;
    const localPaved = filterByBounds(paved, cMinX - padS, cMinY - padS, cMaxX + padS, cMaxY + padS);
    const inThere = localPaved.length ? minus(clipped, grow(localPaved, 1)) : clipped;
    for (const ring of polygons(inThere)) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      const outer = ring[0];
      for (let i = 0; i < outer.length; i++) {
        const qx = outer[i][0], qz = outer[i][1];
        if (qx < minX) minX = qx;
        if (qx > maxX) maxX = qx;
        if (qz < minZ) minZ = qz;
        if (qz > maxZ) maxZ = qz;
      }
      const one = ring.map((q) => toC(q));
      for (let x = minX; x < maxX; x += gap) for (let z = minZ; z < maxZ; z += gap) {
        const px = x + random() * gap, pz = z + random() * gap;
        if (random() < chance && trees.length < most && insideAnyXY(px, pz, one)) plant(px, pz, low + random() * (high - low), gap * 0.55);
      }
    }
  };
  if (extras) {
    scatter(kinds('wood'), 7, 8, 17, 0.95, MOST * 0.8);
    if ((source.trees?.length ?? 0) < 50) {
      scatter(kinds('park'), 14, 6, 13, 0.5, MOST * 0.9);
      if (!city) scatter(minus(grow(footprint, 22), union([...grow(footprint, 2.5), ...kinds('farmland', 'meadow', 'plaza')])), 9, 2.4, 9, 0.35, MOST);
    }
  }

  // --- Collisions with walls, ground colours
  const around = grow(region, 1);
  for (const b of buildings) if (!b.w.length) b.w = markWalls(b, around, footprint);
  const palette = ['#5a7440', '#617a43', '#55703d', '#66804a'];
  const WATER_COLORS = ['#245d84', '#1f5378'];
  const covers = areas.filter((a) => a.kind in GREEN).map((a) => {
    const at = palette.length;
    palette.push(...GREEN[a.kind]);
    return { at, paths: a.paths };
  });
  // Horizon paints all GREEN + water areas across the full 4 km horizon via scanline rasterization (zero Clipper overhead)
  const waterAt = palette.length;
  const hasOceanHorizon = !!(source.relief || source.horizon) && rawAreas.some((a) => a.kind === 'water' && a.paths.length > 0);
  if (hasOceanHorizon) palette.push(...WATER_COLORS);
  const horizonCovers = rawAreas
    .filter((a) => a.kind in GREEN || (hasOceanHorizon && a.kind === 'water'))
    .map((a) => {
      if (a.kind === 'water') return { at: waterAt, paths: a.paths };
      const at = palette.length;
      palette.push(...GREEN[a.kind]);
      return { at, paths: a.paths };
    });
  // One entry per colour
  const colours = [...new Set(palette)];
  const entry = palette.map((c) => colours.indexOf(c));
  const rasterTints = (
    gx0: number,
    gz0: number,
    gStep: number,
    gCols: number,
    gRows: number,
    coverList: { at: number; paths: Path[] }[],
    oceanHeights?: number[],
  ) => {
    const n = gCols * gRows;
    const coverAt = new Int16Array(n);
    coverAt.fill(-1);
    for (let ci = 0; ci < coverList.length; ci++) {
      const { at, paths } = coverList[ci];
      rasterizePolygonsToGrid(paths, gx0, gz0, gStep, gCols, gRows, (rowBase, iStart, iEnd) => {
        coverAt.fill(at, rowBase + iStart, rowBase + iEnd + 1);
      });
    }
    const out = new Array<number>(n);
    const e0 = entry[0], e1 = entry[1], e2 = entry[2], e3 = entry[3];
    const w0 = hasOceanHorizon ? entry[waterAt] : e0;
    const w1 = hasOceanHorizon ? entry[waterAt + 1] : e1;
    for (let j = 0, k = 0; j < gRows; j++) {
      const z = gz0 + j * gStep;
      const sinZ17 = 2 * Math.sin(z * 0.017);
      const z043 = z * 0.043;
      for (let i = 0; i < gCols; i++, k++) {
        const x = gx0 + i * gStep;
        const nv = Math.sin(x * 0.031 + sinZ17) + Math.sin(z043 + Math.sin(x * 0.023) * 2);
        const at = coverAt[k];
        if (at >= 0) {
          out[k] = entry[at + (nv > 0 ? 1 : 0)];
        } else if (oceanHeights && oceanHeights[k] + zero <= 0.15) {
          out[k] = nv > 0 ? w0 : w1;
        } else {
          out[k] = nv > 0.7 ? e1 : nv < -0.7 ? e2 : nv > 0 ? e0 : e3;
        }
      }
    }
    return out;
  };
  const relief: Relief = { x0, z0, step, columns, heights, tints: rasterTints(x0, z0, step, columns, rows, covers), palette: colours };
  const horizon: Relief = {
    x0: fx0, z0: fz0, step: FAR, columns: farColumns, heights: farHeights,
    tints: rasterTints(fx0, fz0, FAR, farColumns, farRows, horizonCovers, hasOceanHorizon ? farHeights : undefined),
    palette: colours,
  };

  // --- Distant 3D backdrop scenery (zero collision / Clipper cost)
  let backdrop: BackdropBox[] | undefined;
  if (source.backdrop?.length) {
    backdrop = [];
    for (let i = 0; i < source.backdrop.length; i++) {
      const b = source.backdrop[i];
      const [bx, bz] = project(b.at);
      if (bx < fx0 || bx > fx1 || bz < fz0 || bz > fz1) continue;
      const g = terrain.covers(bx, bz) ? terrain.at(bx, bz) : far.at(bx, bz);
      const sink = Math.min(b.h * 0.5, 5);
      const wallColor = b.color ?? '#ddd2be';
      const roofColor = b.roof ?? '#b8ad9b';
      const heading = b.yaw !== undefined ? (-b.yaw * Math.PI) / 180 : 0;
      backdrop.push({
        x: r2(bx), y0: r2(g - sink), y1: r2(g + b.h), z: r2(bz),
        w: r2(b.w), d: r2(b.d), a: r2(heading), c: wallColor, r: roofColor,
        ...(b.glow ? { glow: true } : {}),
      });
    }
    if (!backdrop.length) backdrop = undefined;
  }

  // --- Finished, but for the start
  const spots = (l: Place[] | undefined, clear = obstructed) => (l ?? []).map(project).filter((p) => within(p, 2) && !insideAnyXY(p[0], p[1], clear)).map((p): [number, number] => [r2(p[0]), r2(p[1])]);
  const round = (l: number[][]) => l.map((p) => p.map(r2));
  const labels = (source.labels ?? []).map((l) => ({ at: project(l.at), text: l.text })).filter((l) => within(l.at)).map((l) => ({ x: r2(l.at[0]), z: r2(l.at[1]), text: l.text }));
  const map: CityMap = {
    name: source.name.trim(), credit: source.credit ?? '', labels, level: { lowerQuay: 0, water: 0 }, bounds, start: { x: 0, z: 0, heading: 0 },
    surfaces, edges: [], lowerEdges: [], buildings, bridges: [], trees, lamps: source.lamps ? spots(source.lamps) : round(lamps) as Spot[],
    benches: spots(source.benches), bollards: spots(source.bollards), fence, hedge, crossings: round(crossings), dashes: round(dashes), cars: round(cars), hoardings: round(hoardings),
    streets: wheels.map((r) => ({ n: r.name, p: flatten(r.line) })), relief, horizon,
    ...(source.atmosphere ? { atmosphere: source.atmosphere } : {}),
    ...(backdrop ? { backdrop } : {}),
  };
  const world = new CityGround(map);
  const place = {
    ground: world, obstacles: new ObstacleSet(cityWalls(map, world)), streets: map.streets, chart: { bounds } as Parameters<typeof landing>[0]['chart'],
    open: (x: number, z: number, country = false) => (country ? world.kindAt(x, z) > 0 : world.paved(x, z)),
  };
  const wish = source.start ? project(source.start.at) : [0, 0];
  const start = landing(place, wish[0], wish[1]);
  if (!start) throw new Error('roads: the car fits on none of them. Check that buildings do not stand on the streets.');
  const moved = hypot(start.x - wish[0], start.z - wish[1]);
  if (source.start && moved > 15) warn(`start: moved ${Math.round(moved)} m to the closest street the car fits on`);
  // Compass degrees turn the other way from the game's headings
  if (source.start?.heading !== undefined && Math.cos((-source.start.heading * Math.PI) / 180 - start.heading) < 0) start.heading += Math.PI;
  map.start = { x: r2(start.x), z: r2(start.z), heading: start.heading };

  // Streets that houses stand on
  for (const r of wheels) {
    const inTheWay = along(r.line, 4, 2).filter((q) => within(q.at, 4) && insideAnyXY(q.at[0], q.at[1], footprint));
    if (inTheWay.length) warn(`road "${r.name || r.kind}": runs through a building for about ${inTheWay.length * 4} m near ${where(source, inTheWay[0].at)}`);
  }
  return map;
}

/** Back to the units of the file */
function where(source: Carmap, [x, z]: Spot) {
  const [w, s, e, n] = source.area;
  const lat = (s + n) / 2;
  const [kx, kz, digits] = source.units === 'metres' ? [1, 1, 0] : [111320 * Math.cos((lat * Math.PI) / 180), 111180, 5];
  return `[${((w + e) / 2 - x / kx).toFixed(digits)}, ${(lat + z / kz).toFixed(digits)}]`;
}
