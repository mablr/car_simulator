import type { BackdropBox, Building, CityMap, Finish, Rings, Roof, SurfaceKind } from './cityGround';
import type { Relief } from './relief';

/**
 * The map as it is stored: gzipped JSON holding long lists of whole numbers. Lengths are in
 * centimetres and each value is the difference from the one before, which keeps numbers short.
 * `npm run map` writes it with `encode`, the game reads it with `decode`.
 */
type Lines = { count: number[]; steps: number[] };
type Table = number[][];

const KINDS: SurfaceKind[] = ['asphalt', 'sett', 'kerb', 'grass', 'park', 'plaza', 'walk', 'lower', 'backdrop', 'base', 'fan', 'stream', 'river', 'chippings', 'flags', 'cobble', 'gravel', 'earth'];
const STYLES: Building['s'][] = ['haussmann', 'old', 'civic', 'gothic', 'village', 'shop', 'rubble', 'villa', 'shed', 'church', 'hall', 'wall'];
const ROOFS: (Roof | undefined)[] = [undefined, 'canal', 'slate', 'metal', 'gravel', 'tile'];
const FINISHES: (Finish | undefined)[] = [undefined, 'roughcast', 'limewash', 'worn', 'granite', 'ashlar', 'brick', 'planks'];
const LARGEST = 20e6; // m2, for the memory the ground takes
const cm = (v: number) => Math.round(v * 100);

function steps(values: number[]) {
  const n = values.length;
  const out = new Array<number>(n);
  let last = 0;
  for (let i = 0; i < n; i++) {
    const v = cm(values[i]);
    out[i] = v - last;
    last = v;
  }
  return out;
}
function sums(list: number[]) {
  const n = list.length;
  const out = new Array<number>(n);
  let last = 0;
  for (let i = 0; i < n; i++) {
    last += list[i];
    out[i] = last / 100;
  }
  return out;
}

/** Rows of numbers, stored column by column */
function table(rows: number[][]): Table {
  if (!rows.length) return [];
  const cols = rows[0].length;
  const n = rows.length;
  const out = new Array<number[]>(cols);
  for (let k = 0; k < cols; k++) {
    const col = new Array<number>(n);
    let last = 0;
    for (let i = 0; i < n; i++) {
      const v = cm(rows[i][k]);
      col[i] = v - last;
      last = v;
    }
    out[k] = col;
  }
  return out;
}
function rows<T extends number[]>(t: Table) {
  if (!t.length) return [] as T[];
  const cols = t.length;
  const n = t[0].length;
  const columns = new Array<number[]>(cols);
  for (let k = 0; k < cols; k++) columns[k] = sums(t[k]);
  const out = new Array<T>(n);
  for (let i = 0; i < n; i++) {
    const row = new Array<number>(cols);
    for (let k = 0; k < cols; k++) row[k] = columns[k][i];
    out[i] = row as T;
  }
  return out;
}

/** Lists of x, z pairs. Each point is relative to the one before, across lists too. */
function lines(lists: number[][]): Lines {
  const count = new Array<number>(lists.length);
  let total = 0;
  for (let i = 0; i < lists.length; i++) {
    const len = lists[i].length;
    count[i] = len >> 1;
    total += len;
  }
  const st = new Array<number>(total);
  let lx = 0, lz = 0, o = 0;
  for (let i = 0; i < lists.length; i++) {
    const l = lists[i];
    for (let k = 0; k < l.length; k += 2) {
      const vx = cm(l[k]);
      const vz = cm(l[k + 1]);
      st[o++] = vx - lx;
      st[o++] = vz - lz;
      lx = vx;
      lz = vz;
    }
  }
  return { count, steps: st };
}
function unline({ count, steps: s }: Lines) {
  const out = new Array<number[]>(count.length);
  let lx = 0, lz = 0, i = 0;
  for (let c = 0; c < count.length; c++) {
    const len = count[c] * 2;
    const arr = new Array<number>(len);
    for (let k = 0; k < len; k += 2) {
      lx += s[i++];
      lz += s[i++];
      arr[k] = lx / 100;
      arr[k + 1] = lz / 100;
    }
    out[c] = arr;
  }
  return out;
}

/** Group a flat list by the given sizes */
function groups<T>(list: T[], sizes: number[]) {
  const out = new Array<T[]>(sizes.length);
  let i = 0;
  for (let k = 0; k < sizes.length; k++) out[k] = list.slice(i, (i += sizes[k]));
  return out;
}

/** Numeric key for centimetre-rounded (x, z) coordinates — avoids per-point string allocations */
const cmKey = (xCm: number, zCm: number) => (xCm + 2097152) * 4194304 + (zCm + 2097152);

/**
 * Roof corners are mostly wall corners, or corners of the roof face before. So each is stored as
 * a position in the building's list of points, counted from the one after the last corner.
 */
function encodeRoofs(buildings: Building[]) {
  const [faces, rings, corners, at, heights]: number[][] = [[], [], [], [], []];
  const added = new Array<number[]>(buildings.length);
  for (let bi = 0; bi < buildings.length; bi++) {
    const b = buildings[bi];
    const known = new Map<number, number>();
    for (let pi = 0; pi < b.p.length; pi++) {
      const ring = b.p[pi];
      for (let i = 0; i < ring.length; i += 2) {
        const key = cmKey(cm(ring[i]), cm(ring[i + 1]));
        if (!known.has(key)) known.set(key, known.size);
      }
    }
    const extra: number[] = [];
    let next = 0;
    let y = cm(b.y1);
    faces.push(b.r.length);
    for (let fi = 0; fi < b.r.length; fi++) {
      const face = b.r[fi];
      rings.push(face.length);
      for (let ri = 0; ri < face.length; ri++) {
        const ring = face[ri];
        corners.push(ring.length / 3);
        for (let i = 0; i < ring.length; i += 3) {
          const rx = ring[i], ry = ring[i + 1], rz = ring[i + 2];
          const key = cmKey(cm(rx), cm(rz));
          let k = known.get(key);
          if (k === undefined) {
            k = known.size;
            known.set(key, k);
            extra.push(rx, rz);
          }
          const yCm = cm(ry);
          at.push(k - next);
          heights.push(yCm - y);
          next = k + 1;
          y = yCm;
        }
      }
    }
    added[bi] = extra;
  }
  return { faces, rings, corners, at, heights, added: lines(added) };
}

function decodeRoofs(f: ReturnType<typeof encodeRoofs>, walls: Rings[], eaves: number[]): Rings[][] {
  const added = unline(f.added);
  let face = 0, ring = 0, corner = 0;
  const outAll = new Array<Rings[]>(walls.length);
  for (let b = 0; b < walls.length; b++) {
    const p = walls[b];
    const known = new Set<number>();
    const points: number[] = [];
    for (let pi = 0; pi < p.length; pi++) {
      const flat = p[pi];
      for (let i = 0; i < flat.length; i += 2) {
        const key = cmKey(cm(flat[i]), cm(flat[i + 1]));
        if (!known.has(key)) {
          known.add(key);
          points.push(flat[i], flat[i + 1]);
        }
      }
    }
    const addB = added[b];
    for (let i = 0; i < addB.length; i++) points.push(addB[i]);
    let next = 0;
    let y = cm(eaves[b]);
    const nFaces = f.faces[b];
    const bRoofs = new Array<Rings>(nFaces);
    for (let fi = 0; fi < nFaces; fi++) {
      const nRings = f.rings[face++];
      const fRings = new Array<number[]>(nRings);
      for (let ri = 0; ri < nRings; ri++) {
        const nCorners = f.corners[ring++];
        const out = new Array<number>(nCorners * 3);
        let o = 0;
        for (let n = 0; n < nCorners; n++, corner++) {
          const k = next + f.at[corner];
          y += f.heights[corner];
          out[o++] = points[k * 2];
          out[o++] = y / 100;
          out[o++] = points[k * 2 + 1];
          next = k + 1;
        }
        fRings[ri] = out;
      }
      bRoofs[fi] = fRings;
    }
    outAll[b] = bRoofs;
  }
  return outAll;
}

/** Whole numbers, each as the difference from the one before */
function changes(values: number[]) {
  const n = values.length;
  const out = new Array<number>(n);
  let last = 0;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    out[i] = v - last;
    last = v;
  }
  return out;
}
function undo(list: number[]) {
  const n = list.length;
  const out = new Array<number>(n);
  let last = 0;
  for (let i = 0; i < n; i++) out[i] = (last += list[i]);
  return out;
}
const packRelief = (r?: Relief) => r && { ...r, heights: steps(r.heights), tints: changes(r.tints) };
const unpackRelief = (r?: Relief) => r && { ...r, heights: sums(r.heights), tints: undo(r.tints) };

function packBackdrop(list?: BackdropBox[]) {
  if (!list || !list.length) return undefined;
  const palette: string[] = [];
  const colorIdx = new Map<string, number>();
  const colorOf = (hex: string) => {
    let i = colorIdx.get(hex);
    if (i === undefined) {
      i = palette.length;
      palette.push(hex);
      colorIdx.set(hex, i);
    }
    return i;
  };
  const n = list.length;
  const geom: number[][] = new Array(n);
  const c = new Array<number>(n);
  const r = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const b = list[i];
    geom[i] = [b.x, b.y0, b.y1, b.z, b.w, b.d, b.a];
    c[i] = colorOf(b.c);
    r[i] = colorOf(b.r);
  }
  return { palette, geom: table(geom), c, r };
}

function unpackBackdrop(packed?: ReturnType<typeof packBackdrop>): BackdropBox[] | undefined {
  if (!packed || !packed.c.length) return undefined;
  const geom = rows(packed.geom);
  const palette = packed.palette;
  const n = geom.length;
  const out = new Array<BackdropBox>(n);
  for (let i = 0; i < n; i++) {
    const g = geom[i];
    out[i] = { x: g[0], y0: g[1], y1: g[2], z: g[3], w: g[4], d: g[5], a: g[6], c: palette[packed.c[i]], r: palette[packed.r[i]] };
  }
  return out;
}

/** Thickness of the collision box behind a wall marked 2, 3, 4... */
export const wallThickness = (kind: number) => 1.6 / 1.4 ** (kind - 2);

export function encode(map: CityMap) {
  const { name, credit, labels, level, bounds, start, bridges, surfaces, edges, buildings: b, streets } = map;
  return {
    name, credit, labels, level, bounds, start, bridges, ...(map.decks?.length && { decks: map.decks }),
    surfaces: { ...(surfaces.some((s) => s.under) && { under: surfaces.flatMap((s, i) => (s.under ? [i] : [])) }), kind: surfaces.map((s) => KINDS.indexOf(s.k)), rings: surfaces.map((s) => s.p.length), lines: lines(surfaces.flatMap((s) => s.p)) },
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
      ...(b.some((q) => q.f) && { finish: b.map((q) => FINISHES.indexOf(q.f)) }),
      ...(b.some((q) => q.sh !== undefined) && { paint: b.map((q) => q.sh ?? -1) }),
      tops: b.flatMap((q, i) => (q.t ? [[i, ...steps(q.t.flat())]] : [])),
      rings: b.map((q) => q.p.length),
      lines: lines(b.flatMap((q) => q.p)),
      walls: b.flatMap((q) => q.w).join(''),
      roofs: encodeRoofs(b),
    },
    ...(map.palms && { palms: table(map.palms) }),
    trees: table(map.trees), lamps: table(map.lamps), benches: table(map.benches), bollards: table(map.bollards),
    crossings: table(map.crossings), dashes: table(map.dashes), cars: table(map.cars), hoardings: table(map.hoardings),
    fence: lines(map.fence), hedge: lines(map.hedge), ...(map.wires?.length && { wires: lines(map.wires) }),
    streets: { names: streets.map((s) => s.n), lines: lines(streets.map((s) => s.p)) },
    relief: packRelief(map.relief), horizon: packRelief(map.horizon),
    ...(map.backdrop?.length ? { backdrop: packBackdrop(map.backdrop) } : {}),
  };
}

export function decode(f: ReturnType<typeof encode>): CityMap {
  const b = f.buildings;
  const walls = groups(unline(b.lines), b.rings);
  const counts = b.lines.count;
  const flags = new Array<string>(counts.length);
  for (let i = 0, pos = 0; i < counts.length; i++) flags[i] = b.walls.slice(pos, (pos += counts[i]));
  const sides = groups(flags, b.rings);
  const eaves = b.eaves.map((v) => v / 100);
  const roofs = decodeRoofs(b.roofs, walls, eaves);
  const tops = new Map(b.tops.map(([i, ...t]) => [i, groups(sums(t), walls[i].map((r) => r.length / 2))]));
  const surfaces = groups(unline(f.surfaces.lines), f.surfaces.rings);
  const under = f.surfaces.under && new Set(f.surfaces.under);
  const edges = unline(f.edges.lines);
  const streets = unline(f.streets.lines);
  return {
    name: f.name ?? '', credit: f.credit, labels: f.labels ?? [], level: f.level, bounds: f.bounds, start: f.start, bridges: f.bridges, decks: f.decks || undefined,
    surfaces: surfaces.map((p, i) => ({ k: KINDS[f.surfaces.kind[i]], p, ...(under?.has(i) && { under: 1 as const }) })),
    edges: edges.map((pts, i) => ({ bridge: f.edges.bridge[i], pts })),
    lowerEdges: unline(f.lowerEdges),
    buildings: walls.map((p, i) => ({
      s: STYLES[b.style[i]], y0: b.base[i] / 100, y1: eaves[i], p, t: tops.get(i), r: roofs[i],
      m: b.dormers[i], c: b.color[i] || undefined, solid: b.solid[i], w: sides[i],
      rm: ROOFS[b.roofing?.[i] ?? 0], rc: b.roofColor?.[i] || undefined, f: FINISHES[b.finish?.[i] ?? 0], sh: (b.paint?.[i] ?? -1) < 0 ? undefined : b.paint![i],
    })),
    ...(f.palms && { palms: rows<[number, number, number]>(f.palms) }),
    trees: rows(f.trees), lamps: rows(f.lamps), benches: rows(f.benches), bollards: rows(f.bollards),
    crossings: rows(f.crossings), dashes: rows(f.dashes), cars: rows(f.cars), hoardings: rows(f.hoardings),
    fence: unline(f.fence), hedge: unline(f.hedge), wires: f.wires && unline(f.wires),
    streets: streets.map((p, i) => ({ n: f.streets.names[i], p })),
    relief: unpackRelief(f.relief), horizon: unpackRelief(f.horizon),
    ...(f.backdrop ? { backdrop: unpackBackdrop(f.backdrop) } : {}),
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
  if ((x1 - x0) * (z1 - z0) > LARGEST) throw new Error('The map is larger than 20 km²');
  return map;
}

export const readCity = async (file: Blob) => cityFrom(await readJson(file));
