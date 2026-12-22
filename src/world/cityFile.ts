import type { Building, CityMap, Rings, Roof, SurfaceKind } from './cityGround';
import type { Relief } from './relief';

/**
 * The map as it is stored: gzipped JSON holding long lists of whole numbers. Lengths are in
 * centimetres and each value is the difference from the one before, which keeps numbers short.
 * `npm run map` writes it with `encode`, the game reads it with `decode`.
 */
type Lines = { count: number[]; steps: number[] };
type Table = number[][];

const KINDS: SurfaceKind[] = ['asphalt', 'sett', 'kerb', 'grass', 'park', 'plaza', 'walk', 'lower', 'backdrop', 'base', 'fan', 'stream'];
const STYLES: Building['s'][] = ['haussmann', 'old', 'civic', 'gothic', 'village', 'shop', 'rubble', 'villa', 'shed', 'church', 'hall', 'wall'];
const ROOFS: (Roof | undefined)[] = [undefined, 'canal', 'slate', 'metal', 'gravel'];
const LARGEST = 9e6; // m2, for the memory the ground takes
const cm = (v: number) => Math.round(v * 100);

function steps(values: number[]) {
  let last = 0;
  return values.map((v) => -last + (last = cm(v)));
}
function sums(list: number[]) {
  let last = 0;
  return list.map((v) => (last += v) / 100);
}

/** Rows of numbers, stored column by column */
const table = (rows: number[][]): Table => (rows[0] ?? []).map((_, k) => steps(rows.map((r) => r[k])));
function rows<T extends number[]>(t: Table) {
  const columns = t.map(sums);
  return (columns[0] ?? []).map((_, i) => columns.map((c) => c[i]) as T);
}

/** Lists of x, z pairs. Each point is relative to the one before, across lists too. */
function lines(lists: number[][]): Lines {
  const last = [0, 0];
  return { count: lists.map((l) => l.length / 2), steps: lists.flatMap((l) => l.map((v, i) => -last[i & 1] + (last[i & 1] = cm(v)))) };
}
function unline({ count, steps: s }: Lines) {
  const last = [0, 0];
  let i = 0;
  return count.map((n) => Array.from({ length: n * 2 }, (_, k) => (last[k & 1] += s[i++]) / 100));
}

/** Group a flat list by the given sizes */
function groups<T>(list: T[], sizes: number[]) {
  let i = 0;
  return sizes.map((n) => list.slice(i, (i += n)));
}

/**
 * Roof corners are mostly wall corners, or corners of the roof face before. So each is stored as
 * a position in the building's list of points, counted from the one after the last corner.
 */
function encodeRoofs(buildings: Building[]) {
  const [faces, rings, corners, at, heights]: number[][] = [[], [], [], [], []];
  const added = buildings.map((b) => {
    const known = new Map<string, number>();
    const add = (x: number, z: number) => {
      const key = `${cm(x)},${cm(z)}`;
      if (!known.has(key)) known.set(key, known.size);
      return known.get(key)!;
    };
    for (const ring of b.p) for (let i = 0; i < ring.length; i += 2) add(ring[i], ring[i + 1]);
    const extra: number[] = [];
    let next = 0;
    let y = cm(b.y1);
    faces.push(b.r.length);
    for (const face of b.r) {
      rings.push(face.length);
      for (const ring of face) {
        corners.push(ring.length / 3);
        for (let i = 0; i < ring.length; i += 3) {
          const size = known.size;
          const k = add(ring[i], ring[i + 2]);
          if (known.size > size) extra.push(ring[i], ring[i + 2]);
          at.push(k - next);
          heights.push(cm(ring[i + 1]) - y);
          [next, y] = [k + 1, cm(ring[i + 1])];
        }
      }
    }
    return extra;
  });
  return { faces, rings, corners, at, heights, added: lines(added) };
}

function decodeRoofs(f: ReturnType<typeof encodeRoofs>, walls: Rings[], eaves: number[]): Rings[][] {
  const added = unline(f.added);
  let [face, ring, corner] = [0, 0, 0];
  return walls.map((p, b) => {
    const known = new Set<string>();
    const points: number[] = [];
    for (const flat of p) {
      for (let i = 0; i < flat.length; i += 2) {
        const key = `${flat[i]},${flat[i + 1]}`;
        if (!known.has(key)) points.push(flat[i], flat[i + 1]);
        known.add(key);
      }
    }
    points.push(...added[b]);
    let next = 0;
    let y = cm(eaves[b]);
    return Array.from({ length: f.faces[b] }, () =>
      Array.from({ length: f.rings[face++] }, () => {
        const out: number[] = [];
        for (let n = f.corners[ring++]; n > 0; n--, corner++) {
          const k = next + f.at[corner];
          y += f.heights[corner];
          out.push(points[k * 2], y / 100, points[k * 2 + 1]);
          next = k + 1;
        }
        return out;
      }),
    );
  });
}

/** Whole numbers, each as the difference from the one before */
const changes = (values: number[]) => values.map((v, i) => v - (i ? values[i - 1] : 0));
function undo(list: number[]) {
  let last = 0;
  return list.map((v) => (last += v));
}
const packRelief = (r?: Relief) => r && { ...r, heights: steps(r.heights), tints: changes(r.tints) };
const unpackRelief = (r?: Relief) => r && { ...r, heights: sums(r.heights), tints: undo(r.tints) };

/** Thickness of the collision box behind a wall marked 2, 3, 4... */
export const wallThickness = (kind: number) => 1.6 / 1.4 ** (kind - 2);

export function encode(map: CityMap) {
  const { name, credit, labels, level, bounds, start, bridges, surfaces, edges, buildings: b, streets } = map;
  return {
    name, credit, labels, level, bounds, start, bridges,
    surfaces: { kind: surfaces.map((s) => KINDS.indexOf(s.k)), rings: surfaces.map((s) => s.p.length), lines: lines(surfaces.flatMap((s) => s.p)) },
    edges: { bridge: edges.map((e) => e.bridge), lines: lines(edges.map((e) => e.pts)) },
    lowerEdges: lines(map.lowerEdges),
    buildings: {
      style: b.map((q) => STYLES.indexOf(q.s)),
      base: b.map((q) => cm(q.y0)),
      eaves: b.map((q) => cm(q.y1)),
      dormers: b.map((q) => q.m ?? 0),
      solid: b.map((q) => q.solid ?? 0),
      color: b.map((q) => q.c ?? 0),
      ...(b.some((q) => q.rm) && { roofing: b.map((q) => ROOFS.indexOf(q.rm)), roofColor: b.map((q) => q.rc ?? 0) }),
      tops: b.flatMap((q, i) => (q.t ? [[i, ...steps(q.t.flat())]] : [])),
      rings: b.map((q) => q.p.length),
      lines: lines(b.flatMap((q) => q.p)),
      walls: b.flatMap((q) => q.w).join(''),
      roofs: encodeRoofs(b),
    },
    trees: table(map.trees), lamps: table(map.lamps), benches: table(map.benches), bollards: table(map.bollards),
    crossings: table(map.crossings), dashes: table(map.dashes), cars: table(map.cars), hoardings: table(map.hoardings),
    fence: lines(map.fence), hedge: lines(map.hedge),
    streets: { names: streets.map((s) => s.n), lines: lines(streets.map((s) => s.p)) },
    relief: packRelief(map.relief), horizon: packRelief(map.horizon),
  };
}

export function decode(f: ReturnType<typeof encode>): CityMap {
  const b = f.buildings;
  const walls = groups(unline(b.lines), b.rings);
  const flags = groups([...b.walls], b.lines.count).map((w) => w.join(''));
  const sides = groups(flags, b.rings);
  const eaves = b.eaves.map((v) => v / 100);
  const roofs = decodeRoofs(b.roofs, walls, eaves);
  const tops = new Map(b.tops.map(([i, ...t]) => [i, groups(sums(t), walls[i].map((r) => r.length / 2))]));
  const surfaces = groups(unline(f.surfaces.lines), f.surfaces.rings);
  const edges = unline(f.edges.lines);
  const streets = unline(f.streets.lines);
  return {
    name: f.name ?? '', credit: f.credit, labels: f.labels ?? [], level: f.level, bounds: f.bounds, start: f.start, bridges: f.bridges,
    surfaces: surfaces.map((p, i) => ({ k: KINDS[f.surfaces.kind[i]], p })),
    edges: edges.map((pts, i) => ({ bridge: f.edges.bridge[i], pts })),
    lowerEdges: unline(f.lowerEdges),
    buildings: walls.map((p, i) => ({
      s: STYLES[b.style[i]], y0: b.base[i] / 100, y1: eaves[i], p, t: tops.get(i), r: roofs[i],
      m: b.dormers[i], c: b.color[i] || undefined, solid: b.solid[i], w: sides[i],
      rm: ROOFS[b.roofing?.[i] ?? 0], rc: b.roofColor?.[i] || undefined,
    })),
    trees: rows(f.trees), lamps: rows(f.lamps), benches: rows(f.benches), bollards: rows(f.bollards),
    crossings: rows(f.crossings), dashes: rows(f.dashes), cars: rows(f.cars), hoardings: rows(f.hoardings),
    fence: unline(f.fence), hedge: unline(f.hedge),
    streets: streets.map((p, i) => ({ n: f.streets.names[i], p })),
    relief: unpackRelief(f.relief), horizon: unpackRelief(f.horizon),
  };
}

/** A map written by hand: plain JSON in the shape of CityMap, where only the start and the surfaces are needed. */
type Sketch = Pick<CityMap, 'start' | 'surfaces'> &
  Partial<Omit<CityMap, 'buildings'>> & { buildings?: (Pick<Building, 'p'> & Partial<Building>)[] };

/** Outlines run one way and holes the other, which tells the inside of a wall or kerb from the outside. */
function turned(rings: Rings): Rings {
  return rings.map((r, k) => {
    let area = 0;
    for (let i = 0; i < r.length; i += 2) {
      const j = (i + 2) % r.length;
      area += r[i] * r[j + 1] - r[j] * r[i + 1];
    }
    if (area > 0 === (k === 0)) return r;
    return r.map((_, i) => r[r.length - 2 - (i & ~1) + (i & 1)]);
  });
}

function complete(s: Sketch): CityMap {
  const shape = (p: unknown, what: string, i: number) => {
    const good = Array.isArray(p) && p.length && p.every((r) => Array.isArray(r) && r.length >= 6 && r.length % 2 === 0 && r.every(Number.isFinite));
    if (!good) throw new Error(`The outline of ${what} ${i + 1} is wrong`);
    return turned(p as Rings);
  };
  const surfaces = s.surfaces.map(({ k, p }, i) => {
    if (!KINDS.includes(k)) throw new Error(`Surface ${i + 1} has an unknown kind`);
    return { k, p: shape(p, 'surface', i) };
  });
  const buildings = (s.buildings ?? []).map((b, i): Building => {
    const p = shape(b.p, 'building', i);
    const y1 = b.y1 ?? 15;
    if (b.s && !STYLES.includes(b.s)) throw new Error(`Building ${i + 1} has an unknown style`);
    return {
      s: b.s ?? 'haussmann', y0: b.y0 ?? 0, rm: b.rm, rc: b.rc, y1, p, solid: b.solid ?? 1, c: b.c,
      r: [p.map((ring) => ring.flatMap((v, k) => (k & 1 ? [y1, v] : [v])))], // flat roof
      w: p.map((ring, k) => (k ? '0' : '2').repeat(ring.length / 2)),
    };
  });
  const outlines = surfaces.map((q) => q.p[0]);
  const range = (axis: number) => {
    let [low, high] = [Infinity, -Infinity];
    for (const ring of outlines) for (let i = axis; i < ring.length; i += 2) [low, high] = [Math.min(low, ring[i]), Math.max(high, ring[i])];
    return [low, high];
  };
  const [[x0, x1], [z0, z1]] = [range(0), range(1)];
  for (const r of [s.relief, s.horizon]) {
    if (!r) continue;
    const rows = r.heights?.length / r.columns;
    if (!(r.step > 0 && r.columns > 1 && rows > 1 && Number.isInteger(rows)) || ![r.x0, r.z0, ...r.heights].every(Number.isFinite)) throw new Error('The relief is wrong');
    r.palette ??= ['#4e6234'];
    r.tints ??= r.heights.map(() => 0);
  }
  return {
    name: '', credit: '', labels: [], bounds: [x0, z0, x1, z1], edges: [], lowerEdges: [], bridges: [], trees: [], lamps: [], benches: [],
    bollards: [], fence: [], hedge: [], crossings: [], dashes: [], cars: [], hoardings: [], streets: [],
    ...s, level: { lowerQuay: -5.5, water: -8, ...s.level }, surfaces, buildings,
  };
}

/** The contents of a map file, zipped or not */
export async function readJson(file: Blob) {
  const [a, b] = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const text = a === 0x1f && b === 0x8b ? new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))) : file;
  try {
    return JSON.parse(await text.text());
  } catch (e) {
    throw new Error(`This is not a map: the file is not valid JSON (${e instanceof Error ? e.message : e})`);
  }
}

/** A finished map: the packed form, or the plain JSON that came before .carmap files */
export function cityFrom(data: any): CityMap {
  if (!data?.start || !data.surfaces) throw new Error('This is not a map');
  const map = Array.isArray(data.surfaces) ? complete(data) : decode(data);
  const { bounds: [x0, z0, x1, z1], start } = map;
  if (!(x1 > x0 && z1 > z0) || ![start.x, start.z, start.heading].every(Number.isFinite)) throw new Error('The size or the start is wrong');
  if ((x1 - x0) * (z1 - z0) > LARGEST) throw new Error('The map is larger than 9 km²');
  return map;
}

export const readCity = async (file: Blob) => cityFrom(await readJson(file));
