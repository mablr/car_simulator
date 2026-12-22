import { CityGround, type CityMap, cityWalls, type Building, type Roof } from './cityGround';
import { wallThickness } from './cityFile';
import { area, centre, Clipper, fromC, grow, inradius, insideAny, inter, markWalls, minus, orient, type Path, polygons, r2, roofFaces, S, thick, toC, union } from './geometry';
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
export interface Carmap {
  format: 'carmap';
  version: number;
  name: string;
  credit?: string;
  units?: 'degrees' | 'metres';
  look?: 'village' | 'city';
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
  const at = (i: number, j: number) => h.heights[clamp(j, 0, h.rows - 1) * h.columns + clamp(i, 0, h.columns - 1)];
  const curve = (a: number, b: number, c: number, d: number, t: number) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  return (x: number, z: number) => {
    const u = clamp(((x - x0) / (x1 - x0)) * (h.columns - 1), 0, h.columns - 1);
    const v = clamp(((z - z0) / (z1 - z0)) * (h.rows - 1), 0, h.rows - 1);
    const [i, j] = [Math.floor(u), Math.floor(v)];
    const row = (k: number) => curve(at(i - 1, k), at(i, k), at(i + 1, k), at(i + 2, k), u - i);
    return curve(row(j - 1), row(j), row(j + 1), row(j + 2), v - j);
  };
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

  const areas = (source.areas ?? []).map((a) => ({ kind: a.kind, paths: inter(a.line ? thick([a.line.map(project)], a.width!) : shape(a.outline!, a.holes), grow(region, 1500)) }));
  const kinds = (...k: string[]) => union(areas.filter((a) => k.includes(a.kind)).flatMap((a) => a.paths));

  // --- Relief: streets levelled across and smoothed along, water in its bed
  const raw = source.relief ? surface(source.relief, project) : () => 0;
  const beyond = source.horizon ? surface(source.horizon, project) : raw;
  const zero = source.relief ? raw(0, 0) : 0;
  const size = (west - east) * (north - south);
  const step = size > 4e6 ? 4 : size > 2.5e6 ? 2.5 : 2;
  const FAR = 40;
  const [x0, z0] = [Math.floor((east - 10) / FAR) * FAR, Math.floor((south - 10) / FAR) * FAR];
  const [x1, z1] = [Math.ceil((west + 10) / FAR) * FAR, Math.ceil((north + 10) / FAR) * FAR];
  const columns = Math.round((x1 - x0) / step) + 1;
  const rows = Math.round((z1 - z0) / step) + 1;
  const node = (k: number): Spot => [x0 + (k % columns) * step, z0 + Math.floor(k / columns) * step];
  const heights = Array.from({ length: columns * rows }, (_, k) => raw(...node(k)) - zero);
  const pull = new Float32Array(heights.length);
  const level = new Float64Array(heights.length);
  const strength = new Float64Array(heights.length);
  for (const r of wheels) {
    const p = along(r.line, 1.5).map((q) => q.at);
    p.push(r.line[r.line.length - 1]);
    let h = p.map((q) => raw(...q) - zero);
    if (r.bridge) h = h.map((_, i) => h[0] + ((h[h.length - 1] - h[0]) * i) / (h.length - 1));
    // Ends stay put, so streets still meet
    else for (let pass = 0; pass < 14; pass++) h = h.map((v, i) => (i && i < h.length - 1 ? (h[i - 1] + 2 * v + h[i + 1]) / 4 : v));
    const [full, reach] = [r.width / 2 + r.sidewalk + 0.4 + step / 2, r.width / 2 + r.sidewalk + 1 + step * 1.6];
    p.forEach((q, n) => {
      const [ci, cj, R] = [(q[0] - x0) / step, (q[1] - z0) / step, reach / step];
      for (let j = Math.max(0, Math.ceil(cj - R)); j <= Math.min(rows - 1, cj + R); j++) {
        for (let i = Math.max(0, Math.ceil(ci - R)); i <= Math.min(columns - 1, ci + R); i++) {
          const d = hypot(i - ci, j - cj) * step;
          if (d > reach) continue;
          const k = j * columns + i;
          const w = (r.kind === 'service' || r.kind === 'track' ? 0.3 : 1) / (d ** 4 + 0.4);
          level[k] += h[n] * w;
          strength[k] += w;
          pull[k] = Math.max(pull[k], clamp((reach - d) / (reach - full), 0, 1));
        }
      }
    });
  }
  const water = kinds('water');
  const bed = grow(water, -0.5);
  // Water gathers in low places: few of its banks have lower ground close by
  const banks = source.relief ? water.flatMap((p) => fromC(p)).filter((p) => within(p, 40)) : [];
  const perched = banks.filter(([x, z]) => {
    const h = raw(x, z) - 1.5;
    return Array.from({ length: 12 }, (_, k) => (k * Math.PI) / 6).some((a) => raw(x + 40 * Math.sin(a), z + 40 * Math.cos(a)) < h);
  });
  if (perched.length > banks.length / 2) warn('relief: most of the water lies higher than ground close by. Is the grid upside down? Its first row is the northern one');
  for (let k = 0; k < heights.length; k++) {
    if (insideAny(node(k), bed)) heights[k] -= 1.3;
    if (strength[k]) heights[k] += (level[k] / strength[k] - heights[k]) * pull[k];
  }
  // Coarse hills outside, met along the border
  const EDGE = 3400;
  const [fx0, fz0] = [x0 - Math.ceil(EDGE / FAR) * FAR, z0 - Math.ceil(EDGE / FAR) * FAR];
  const farColumns = Math.round((x1 - x0) / FAR) + 2 * Math.ceil(EDGE / FAR) + 1;
  const farRows = Math.round((z1 - z0) / FAR) + 2 * Math.ceil(EDGE / FAR) + 1;
  const farNode = (k: number): Spot => [fx0 + (k % farColumns) * FAR, fz0 + Math.floor(k / farColumns) * FAR];
  const covered = (x: number, z: number) => x >= x0 && x <= x1 && z >= z0 && z <= z1;
  const farHeights = Array.from({ length: farColumns * farRows }, (_, k) => {
    const [x, z] = farNode(k);
    return r2((covered(x, z) ? raw : beyond)(x, z) - zero);
  });
  const plain = { tints: [], palette: [] };
  const far = new Terrain({ x0: fx0, z0: fz0, step: FAR, columns: farColumns, heights: farHeights, ...plain });
  for (let k = 0; k < heights.length; k++) {
    const [i, j] = [k % columns, Math.floor(k / columns)];
    const edge = Math.min(i, j, columns - 1 - i, rows - 1 - j) * step;
    if (edge < 20) heights[k] += (far.at(...node(k)) - heights[k]) * (1 - edge / 20);
    heights[k] = r2(heights[k]);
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
    const inner = inradius(p.map(toC));
    let [touching, round] = [0, 0];
    p[0].forEach((a, i) => {
      const e = p[0][(i + 1) % p[0].length];
      const l = hypot(e[0] - a[0], e[1] - a[1]) || 1e-6;
      round += l;
      if (insideAny([(a[0] + e[0]) / 2 + ((e[1] - a[1]) / l) * 0.5, (a[1] + e[1]) / 2 - ((e[0] - a[0]) / l) * 0.5], everything)) touching += l;
    });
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
    const roof = b.roof?.shape ?? (style === 'shed' || tiny && urban ? (m2 > 2000 ? 'flat' : 'gabled') : urban ? (m2 > 45 && inner > 2.5 && style !== 'gothic' ? 'mansard' : style === 'gothic' ? 'gabled' : 'flat') : p[0].length <= 6 ? 'gabled' : 'hipped');
    const usual = roof === 'flat' ? 0 : roof === 'mansard' ? 3.4 : roof === 'dome' ? inner : roof === 'skillion' ? Math.min(inner, 2) : style === 'shed' ? Math.min(inner * 0.3, 2.5) : style === 'church' || style === 'gothic' ? inner * 1.1 : Math.min(inner * 0.5, 3.2);
    const total = b.height ?? (b.levels ? b.levels * 3 + 0.6 : tiny || /garage|shed|hut|carport/.test(kind) ? 2.6 : style === 'church' || style === 'gothic' ? 10 : style === 'shed' ? 6.5 : urban ? 15 + random() * 3 : style === 'villa' ? 3.4 + random() * 2.4 : 6 + random() * 3) + (b.roof?.height ?? usual);
    const rise = Math.min(b.roof?.height ?? usual, total * 0.6);
    const levels = p[0].map(ground);
    const [low, high] = [Math.min(...levels), Math.max(...levels)];
    const foot = levels.reduce((s, v) => s + v) / levels.length;
    const eaves = Math.max(foot + total - rise, solid ? high + 2 : foot + (b.base ?? 0) + 0.2);
    const made = roofFaces(p, eaves, roof, rise);
    const cover = b.roof?.material ? COVERS[b.roof.material] : urban ? undefined : style === 'shed' ? 'metal' : roof === 'flat' ? 'gravel' : 'canal';
    buildings.push({
      s: style, y0: r2(solid ? low - 0.5 : foot + b.base!), y1: r2(eaves), p: (made.wall ?? p).map(flatten),
      ...(made.tops && { t: made.tops.map((r) => r.map(r2)) }),
      r: made.faces.map((f) => f.map(flatten)), m: roof === 'mansard' ? 1 : 0, solid: solid ? 1 : 0, rm: cover,
      c: b.color ?? (style === 'shed' ? pick(['#e4e6e6', '#cfd3d4', '#d9d4c8', '#b9c0c2']) : undefined),
      rc: b.roof?.color ?? (cover === 'canal' ? pick(['#ffe2cc', '#f6cdb2', '#ffd6ba', '#e9bfa4', '#ffffff']) : undefined), w: [],
    });
  }
  const footprint = union(buildings.filter((b) => b.solid).map((b) => {
    const ring: Spot[] = [];
    for (let i = 0; i < b.p[0].length; i += 2) ring.push([b.p[0][i], b.p[0][i + 1]]);
    return toC(orient(ring));
  }));

  // --- Streets, pavements and squares
  const open = minus(region, grow(footprint, 0.3));
  const lay = (which: typeof roads, extra = 0) => union(which.flatMap((r) => thick([r.line], r.width + extra)));
  const parking = kinds('parking');
  const surfaced = (s: string) => wheels.filter((r) => r.surface === s);
  const fan = opened(inter(lay(surfaced('fan')), open), 0.4);
  const sett = opened(minus(inter(union(lay(surfaced('cobbles')), kinds('cobbles')), open), fan), 0.4);
  const tar = union(union(lay(surfaced('asphalt')), kinds('asphalt')), parking);
  const asphalt = opened(minus(inter(grow(grow(tar, 1), -1), open), union(fan, sett)), 0.4);
  const carriage = union(asphalt, union(sett, fan));
  const free = minus(minus(region, footprint), carriage);
  const dirt = inter(lay(roads.filter((r) => r.surface === 'dirt')), free);
  const besides = opened(inter(union(wheels.filter((r) => r.sidewalk > 0).flatMap((r) => thick([r.line], r.width + 2 * r.sidewalk))), minus(free, dirt)), 0.3);
  const green = kinds(...Object.keys(GREEN));
  // In a city, whatever lies near houses and is not green is paved
  const between = city ? minus(inter(grow(footprint, 14), free), union(green, union(dirt, water))) : [];
  const yard = union(besides, minus(between, grow(water, 0.5)));
  const squares = minus(inter(union(kinds('plaza'), lay(roads.filter((r) => !r.driven && r.surface !== 'dirt'))), free), union(yard, dirt));
  const kerb = inter(minus(grow(carriage, 0.22), carriage), yard);
  const plaza = opened(minus(squares, kerb), 0.05);
  const walk = opened(minus(yard, union(kerb, plaza)), 0.1);
  const paved = union(union(carriage, kerb), union(union(plaza, walk), dirt));
  const stream = minus(inter(water, region), union(paved, footprint));
  const surfaces: CityMap['surfaces'] = [];
  for (const [k, paths] of Object.entries({ stream, park: dirt, asphalt, sett, fan, kerb, plaza, walk }) as [CityMap['surfaces'][number]['k'], Path[]][]) {
    // Cut into squares, so out-of-view pieces are skipped and triangles stay compact
    for (let x = east; x < west; x += 100) {
      const column = inter(paths, rectangle(x, south, x + 100, north));
      if (column.length) for (let z = south; z < north; z += 100) {
        for (const p of polygons(inter(column, rectangle(x, z, x + 100, z + 100)))) if (area(p[0]) > 0.05) surfaces.push({ k, p: p.map(flatten) });
      }
    }
  }

  // --- Things along the streets
  const [crossings, dashes, cars, lamps, hoardings]: number[][][] = [[], [], [], [], []];
  const nearest = (p: Spot, l: Spot[]) => {
    let best = { d: Infinity, heading: 0 };
    for (let i = 1; i < l.length; i++) {
      const [a, b] = [l[i - 1], l[i]];
      const m = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1e-9;
      const t = clamp(((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / m, 0, 1);
      const d = hypot(p[0] - a[0] - (b[0] - a[0]) * t, p[1] - a[1] - (b[1] - a[1]) * t);
      if (d < best.d) best = { d, heading: Math.atan2(b[0] - a[0], b[1] - a[1]) };
    }
    return best;
  };
  for (const c of source.crossings ?? []) {
    const p = project(c);
    const best = wheels.map((r) => ({ r, ...nearest(p, r.line) })).sort((a, b) => a.d - b.d)[0];
    if (within(p, 2) && best.d < best.r.width) crossings.push([...p, best.heading, best.r.width]);
  }
  const inRoad = (p: Spot, d: Spot, w: number, l: number, paths: Path[]) =>
    [[-w, -l], [w, -l], [w, l], [-w, l]].every(([u, v]) => insideAny([p[0] - d[1] * u + d[0] * v, p[1] + d[0] * u + d[1] * v], paths));
  const apart = (l: number[][], p: Spot, d: number) => l.every((q) => hypot(q[0] - p[0], q[1] - p[1]) > d);
  const [offRoad, offWalls, town] = [grow(carriage, 0.35), grow(footprint, 0.2), grow(footprint, 30)];
  for (const r of wheels) {
    const side = (q: { at: Spot; d: Spot }, o: number): Spot => [q.at[0] - q.d[1] * o, q.at[1] + q.d[0] * o];
    const marked = r.surface === 'asphalt' && (r.lanes ? r.lanes > 1 : ['trunk', 'primary', 'secondary', 'tertiary'].includes(r.kind)) && r.width >= 5.4;
    if (marked) {
      const lanes = Math.max(2, r.lanes ?? 2);
      for (const q of along(r.line, 9, 4)) for (let k = 1; k < lanes; k++) {
        const p = side(q, (k / lanes - 0.5) * r.width);
        if (apart(crossings, p, 5) && inRoad(p, q.d, 0.3, 2, asphalt)) dashes.push([...p, Math.atan2(q.d[0], q.d[1])]);
      }
    }
    if (extras && !source.lamps && r.sidewalk > 0) for (const q of along(r.line, 29, 9 + random() * 10)) {
      const s = random() < 0.5 ? -1 : 1;
      for (let o = r.width / 2; o < r.width / 2 + r.sidewalk; o += 0.2) {
        const p = side(q, o * s);
        if (!within(p, 3) || insideAny(p, offRoad) || insideAny(p, offWalls)) continue;
        if (insideAny(p, town) && apart(lamps, p, 12)) lamps.push([...p]);
        break;
      }
    }
    if (extras && r.width >= 5.5 && (r.kind === 'residential' || r.kind === 'unclassified' && r.sidewalk > 0)) for (const q of along(r.line, 6.4, 6)) {
      const p = side(q, r.width / 2 - 1.05);
      if (random() < 0.35 && insideAny(p, town) && apart(cars, p, 5.5) && apart(crossings, p, 8) && inRoad(p, q.d, 0.92, 2.2, asphalt) && wheels.every((o) => o === r || nearest(p, o.line).d > 6)) cars.push([...p, Math.atan2(q.d[0], q.d[1])]);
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
  const lanes = union(wheels.flatMap((r) => thick([r.line], 3.4)));
  for (const [ring] of polygons(inter(parking, region))) {
    if (area(ring) < 60) continue;
    let [long, o, d]: [number, Spot, Spot] = [0, ring[0], [1, 0]];
    ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]; const l = hypot(b[0] - a[0], b[1] - a[1]); if (l > long) [long, o, d] = [l, a, [(b[0] - a[0]) / l, (b[1] - a[1]) / l]]; });
    const lot = inter([toC(orient(ring))], asphalt);
    const across: Spot = [-d[1], d[0]];
    const deep = Math.max(...ring.map((q) => (q[0] - o[0]) * across[0] + (q[1] - o[1]) * across[1]));
    const reach = ring.map((q) => (q[0] - o[0]) * d[0] + (q[1] - o[1]) * d[1]);
    for (let row = 0; row * 7.9 < deep; row++) for (let u = Math.min(...reach) + 1.4; u < Math.max(...reach); u += 2.5) {
      const v = 2.7 + Math.floor(row / 2) * 15.8 + (row % 2) * 10.6;
      const p: Spot = [o[0] + d[0] * u + across[0] * v, o[1] + d[1] * u + across[1] * v];
      if (!inRoad(p, across, 1.1, 2.4, lot) || [-2.3, 0, 2.3].some((m) => insideAny([p[0] + across[0] * m, p[1] + across[1] * m], lanes))) continue;
      const heading = Math.atan2(across[0], across[1]);
      for (const s of [-1.25, 1.25]) for (const w of [-0.9, 0.9]) {
        const q: Spot = [p[0] + d[0] * s + across[0] * w, p[1] + d[1] * s + across[1] * w];
        if (apart(dashes, q, 0.4)) dashes.push([...q, heading]);
      }
      if (extras && random() < 0.45 && apart(cars, p, 2.3)) cars.push([...p, heading + (random() < 0.5 ? Math.PI : 0)]);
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
    if (![p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] as Spot, q].every((c) => within(c, 2) && !insideAny(c, offStreet))) return;
    if (b.kind === 'wall') wallPiece(p, q, b.height ?? 1.4, '#efe3cf');
    else (b.kind === 'hedge' ? hedge : fence).push(flatten([p, q]));
  });
  const keepOut = union(union(grow(footprint, 0.5), grow(carriage, 0.5)), union(union(grow(plaza, 1), grow(dirt, 1)), union(grow(walk, 0.05), water)));
  for (const r of wheels.filter((q) => q.bridge)) for (const s of [-1, 1]) {
    pieces(r.line.map((p, i): Spot => {
      const [a, b] = [r.line[Math.max(0, i - 1)], r.line[Math.min(r.line.length - 1, i + 1)]];
      const l = hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const o = s * (r.width / 2 + r.sidewalk + 0.4);
      return [p[0] - ((b[1] - a[1]) / l) * o, p[1] + ((b[0] - a[0]) / l) * o];
    }), (p, q) => [p, q].every((c) => within(c, 2) && !insideAny(c, offStreet)) && wallPiece(p, q, 0.95, '#f3e7d2'));
  }
  if (extras && !city) {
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
        const m: Spot = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        const n = [(q[1] - p[1]) / l, -(q[0] - p[0]) / l];
        if (kind === 'none' || !within(m, 4) || [p, m, q].some((c) => insideAny(c, keepOut)) || insideAny(m, given)) return;
        if (!insideAny(m, nearHouse) || !insideAny([m[0] + n[0] * 14, m[1] + n[1] * 14], nearHouse)) return;
        if (kind === 'wall') wallPiece(p, q, h, tint);
        else hedge.push(flatten([p, q]));
      });
    }
  }

  // --- Trees: those given, then woods and gardens
  const obstructed = union(union(grow(footprint, 1), grow(carriage, 0.7)), water);
  const planted = new Map<string, Spot[]>();
  const trees: CityMap['trees'] = [];
  const plant = (p: Spot, h: number, gap: number) => {
    const [i, j] = [Math.floor(p[0] / 8), Math.floor(p[1] / 8)];
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (planted.get(`${i + a},${j + b}`)?.some((q) => hypot(q[0] - p[0], q[1] - p[1]) < gap)) return;
    if (!within(p, 1) || insideAny(p, obstructed)) return;
    planted.set(`${i},${j}`, [...(planted.get(`${i},${j}`) ?? []), p]);
    trees.push([r2(p[0]), 0, r2(p[1]), r2(h)]);
  };
  const MOST = 14000;
  for (const t of source.trees ?? []) if (trees.length < MOST) plant(project(t), isNumber(t[2]) ? clamp(t[2], 1, 40) : 6 + random() * 5, 1.5);
  if (source.trees && source.trees.length > MOST) warn(`trees: only the first ${MOST} are used`);
  const scatter = (paths: Path[], gap: number, low: number, high: number, chance: number, most: number) => {
    const inThere = minus(inter(paths, region), grow(paved, 1));
    for (const ring of polygons(inThere)) {
      const xs = ring[0].map((q) => q[0]);
      const zs = ring[0].map((q) => q[1]);
      const one = ring.map((q) => toC(q));
      for (let x = Math.min(...xs); x < Math.max(...xs); x += gap) for (let z = Math.min(...zs); z < Math.max(...zs); z += gap) {
        const p: Spot = [x + random() * gap, z + random() * gap];
        if (random() < chance && trees.length < most && insideAny(p, one)) plant(p, low + random() * (high - low), gap * 0.55);
      }
    }
  };
  if (extras) {
    scatter(kinds('wood'), 7, 8, 17, 0.95, MOST * 0.8);
    if ((source.trees?.length ?? 0) < 50) {
      scatter(kinds('park'), 14, 6, 13, 0.5, MOST * 0.9);
      if (!city) scatter(minus(grow(footprint, 22), union(grow(footprint, 2.5), kinds('farmland', 'meadow', 'plaza'))), 9, 2.4, 9, 0.35, MOST);
    }
  }

  // --- Collisions with walls, ground colours
  const around = grow(region, 1);
  for (const b of buildings) if (!b.w.length) b.w = markWalls(b, around, footprint);
  const palette = ['#5a7440', '#617a43', '#55703d', '#66804a'];
  const covers = areas.filter((a) => a.kind in GREEN).map((a) => {
    const at = palette.length;
    palette.push(...GREEN[a.kind]);
    return { at, paths: a.paths };
  });
  // One entry per colour
  const colours = [...new Set(palette)];
  const entry = palette.map((c) => colours.indexOf(c));
  const noise = (x: number, z: number) => Math.sin(x * 0.031 + 2 * Math.sin(z * 0.017)) + Math.sin(z * 0.043 + Math.sin(x * 0.023) * 2);
  const tint = ([x, z]: Spot) => {
    let at = -1;
    for (const c of covers) if (insideAny([x, z], c.paths)) at = c.at;
    const n = noise(x, z);
    return at < 0 ? entry[n > 0.7 ? 1 : n < -0.7 ? 2 : n > 0 ? 0 : 3] : entry[at + (n > 0 ? 1 : 0)];
  };
  const relief: Relief = { x0, z0, step, columns, heights, tints: heights.map((_, k) => tint(node(k))), palette: colours };
  const horizon: Relief = { x0: fx0, z0: fz0, step: FAR, columns: farColumns, heights: farHeights, tints: farHeights.map((_, k) => tint(farNode(k))), palette: colours };

  // --- Finished, but for the start
  const spots = (l: Place[] | undefined, clear = obstructed) => (l ?? []).map(project).filter((p) => within(p, 2) && !insideAny(p, clear)).map((p): [number, number] => [r2(p[0]), r2(p[1])]);
  const round = (l: number[][]) => l.map((p) => p.map(r2));
  const labels = (source.labels ?? []).map((l) => ({ at: project(l.at), text: l.text })).filter((l) => within(l.at)).map((l) => ({ x: r2(l.at[0]), z: r2(l.at[1]), text: l.text }));
  const map: CityMap = {
    name: source.name.trim(), credit: source.credit ?? '', labels, level: { lowerQuay: 0, water: 0 }, bounds, start: { x: 0, z: 0, heading: 0 },
    surfaces, edges: [], lowerEdges: [], buildings, bridges: [], trees, lamps: source.lamps ? spots(source.lamps) : round(lamps) as Spot[],
    benches: spots(source.benches), bollards: spots(source.bollards), fence, hedge, crossings: round(crossings), dashes: round(dashes), cars: round(cars), hoardings: round(hoardings),
    streets: wheels.map((r) => ({ n: r.name, p: flatten(r.line) })), relief, horizon,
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
    const inTheWay = along(r.line, 4, 2).filter((q) => within(q.at, 4) && insideAny(q.at, footprint));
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
