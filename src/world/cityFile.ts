import type { Building, CityMap, Rings, SurfaceKind } from './cityGround';

/**
 * The map as it is stored: gzipped JSON holding long lists of whole numbers. Lengths are in
 * centimetres and each value is the difference from the one before, which keeps numbers short.
 * `npm run map` writes it with `encode`, the game reads it with `decode`.
 */
type Lines = { count: number[]; steps: number[] };
type Table = number[][];

const KINDS: SurfaceKind[] = ['asphalt', 'sett', 'kerb', 'grass', 'park', 'plaza', 'walk', 'lower', 'backdrop', 'base'];
const STYLES: Building['s'][] = ['haussmann', 'old', 'civic', 'gothic'];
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

/** Thickness of the collision box behind a wall marked 2, 3, 4... */
export const wallThickness = (kind: number) => 1.6 / 1.4 ** (kind - 2);

export function encode(map: CityMap) {
  const { credit, level, bounds, start, bridges, surfaces, edges, buildings: b, streets } = map;
  return {
    credit, level, bounds, start, bridges,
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
    credit: f.credit, level: f.level, bounds: f.bounds, start: f.start, bridges: f.bridges,
    surfaces: surfaces.map((p, i) => ({ k: KINDS[f.surfaces.kind[i]], p })),
    edges: edges.map((pts, i) => ({ bridge: f.edges.bridge[i], pts })),
    lowerEdges: unline(f.lowerEdges),
    buildings: walls.map((p, i) => ({
      s: STYLES[b.style[i]], y0: b.base[i] / 100, y1: eaves[i], p, t: tops.get(i), r: roofs[i],
      m: b.dormers[i], c: b.color[i] || undefined, solid: b.solid[i], w: sides[i],
    })),
    trees: rows(f.trees), lamps: rows(f.lamps), benches: rows(f.benches), bollards: rows(f.bollards),
    crossings: rows(f.crossings), dashes: rows(f.dashes), cars: rows(f.cars), hoardings: rows(f.hoardings),
    fence: unline(f.fence), hedge: unline(f.hedge),
    streets: streets.map((p, i) => ({ n: f.streets.names[i], p })),
  };
}

export async function readCity(file: ReadableStream<Uint8Array<ArrayBuffer>>) {
  return decode(await new Response(file.pipeThrough(new DecompressionStream('gzip'))).json());
}
