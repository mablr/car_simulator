/**
 * The light that comes from the sky and off the ground, spot by spot: how much of the sky each spot of the map sees, and
 * from which side, and what the street and the houses throw back at it. Worked out away from the page (bounce.worker.ts).
 *
 * First the map becomes columns: for every square metre how high the ground is, what stands on it, and what hangs above
 * it. Then rays leave from a grid of spots in all directions and walk through those columns. One that meets nothing
 * brings light of the sky; one that hits something brings its colour times the light that falls there, which is looked
 * up in the very grid that is being made: so light goes round more than one corner, one more with every round of work.
 *
 * There are two grids, a fine one around the eye and a coarse one for the distance. Both stay where they are in the
 * world: what drops out behind the eye is worked out again ahead of it, and nothing else ever changes. No light swims.
 */

/** Spots above each other. The lowest is for what lies below a bridge; the others follow the ground, ever further apart. */
export const LAYERS = 9;
/** Sheets of a grid: height of the ground | sky by layer | light thrown back by layer | where that comes from by layer */
export const SHEETS = 1 + 3 * LAYERS;
/** How much further apart each layer is than the one before */
export const GROW = 1.35;

/** @param probe metres between spots @param cell width of a column @param first height of the first layer over the ground @param step from there to the second */
export interface Level { probe: number; cell: number; first: number; step: number }
export const LEVELS: readonly Level[] = [{ probe: 2, cell: 1, first: 0.5, step: 1.2 }, { probe: 8, cell: 4, first: 1.2, step: 3 }];
/** Heights of all layers but the lowest */
export const heights = ({ first, step }: Level) => Array.from({ length: LAYERS - 1 }, (_, k) => first + (step * (GROW ** k - 1)) / (GROW - 1));

/** Spots along a side that are worked out in one go, and columns along a side that are */
export const BLOCK = 8;
const TILE = 16;
/** Triangles are found by squares of this width, m */
const BIN = 32;
/** Less than this between two floors is no room, m; and a bridge is no thicker than that */
const GAP = 1.6, DECK = 4.5;
/** How much light a metre of leaves takes away, and what is left of it in there */
const LEAFY = 0.24;
const LEAF = [0.045, 0.07, 0.022];
/** Bare ground where nothing is known */
export const PLAIN = 0.2;

export interface Shape {
  id: number;
  position: Float32Array;
  index: Uint32Array | Uint16Array;
  /** One colour for each corner, `size` numbers apart; bytes, or light as it is */
  colour?: Uint8Array | Float32Array;
  size?: number;
  /** Average colour of the material, linear */
  rgb: readonly [number, number, number];
  /** Cloth and tin: seen from both sides, with nothing below it */
  thin?: boolean;
  /** Where it stands; missing if `position` already is in the world */
  matrix?: ArrayLike<number>;
}

/** What lights the map */
export interface Lit {
  /** To the sun or the moon, and its light on a surface that faces it */
  way: readonly [number, number, number];
  sun: readonly [number, number, number];
  /** Light of the open sky on level ground */
  sky: readonly [number, number, number];
  /** Street lamps: their light right below one */
  lamp: readonly [number, number, number];
}
/** Light that plain ground in the open throws back. All light in the grid is a multiple of this, so that a new hour already nearly fits before it is worked out. */
export const thrown = ({ way, sun, sky }: Lit): [number, number, number] => [0, 1, 2].map((c) => PLAIN * (sun[c] * Math.max(way[1], 0) + sky[c]) + 1e-5) as [number, number, number];

/** Part of a grid that is ready. Lies at x, z on each sheet, all sheets one after the other, four half floats to a spot. */
export interface Patch { level: number; x: number; z: number; w: number; d: number; data: Uint16Array }

const F = new Float32Array(1), U = new Uint32Array(F.buffer);
/** As a number of 16 bits, without those too small to matter */
export function half(v: number) {
  F[0] = v;
  const u = U[0], sign = (u >>> 16) & 0x8000, e = ((u >>> 23) & 255) - 112;
  if (e <= 0) return sign;
  if (e >= 31) return sign | 0x7bff;
  return sign | (e << 10) | ((u >>> 13) & 0x3ff);
}

const pack = (r: number, g: number, b: number) => (Math.min(255, r * 255) & 255) | ((Math.min(255, g * 255) & 255) << 8) | ((Math.min(255, b * 255) & 255) << 16);
const { floor, max, min, abs, hypot, sqrt } = Math;

/** Places in a square around 0, the nearest first */
const around = (r: number) => {
  const all: [number, number][] = [];
  for (let z = -r; z < r; z++) for (let x = -r; x < r; x++) all.push([x, z]);
  return all.sort((a, b) => hypot(a[0] + 0.5, a[1] + 0.5) - hypot(b[0] + 0.5, b[1] + 0.5));
};

/** Solid from below up to TOP. Nothing at all above ROOF. Two things may hang in between, from A0 to B0 and from A1 to B1, and leaves from C0 to C1. */
export const TOP = 0, ROOF = 1, A0 = 2, B0 = 3, A1 = 4, B1 = 5, C0 = 6, C1 = 7;
const NONE = [-1e9, -1e9, 1e9, -1e9, 1e9, -1e9, 1e9, -1e9];

interface Held { id: number; p: Float32Array; index: Uint32Array | Uint16Array; colour?: Uint8Array | Float32Array; size: number; rgb: readonly [number, number, number]; thin: boolean; seen: Uint32Array; bins: string[] }

/** The map as columns: a square of them that goes along, each tile of it worked out where it comes in */
export class Columns {
  readonly mask: number;
  /** Eight heights to a column, side by side as they are asked for together: see TOP and those after it */
  readonly is: Float32Array;
  /** The ground itself, which may lie deeper than what is solid, below a house */
  readonly low: Float32Array;
  /** Highest thing on each tile */
  private readonly peaks: Float32Array;
  /** Colours seen from above and from the side, and which way that side faces */
  readonly rgb: Uint32Array;
  readonly side: Uint32Array;
  readonly face: Int8Array;
  /** Which tile lies here */
  readonly tx: Int32Array; readonly tz: Int32Array;
  private readonly heads = new Int32Array(TILE * TILE * 4);
  private y = new Float32Array(4096);
  private hit = new Uint32Array(4096);
  private next = new Int32Array(4096);
  private count = 0;
  private readonly walls = new Float32Array(TILE * TILE * 6);
  private readonly sy = new Float32Array(64);
  private readonly sh = new Uint32Array(64);
  private stamp = 0;

  /** @param n columns along a side, a power of two @param bed where the ground is if nothing is there */
  constructor(readonly cell: number, readonly n: number, private readonly bed: number) {
    this.mask = n - 1;
    this.is = new Float32Array(n * n * 8);
    for (let i = 0; i < this.is.length; i++) this.is[i] = NONE[i & 7];
    this.low = new Float32Array(n * n).fill(-1e9);
    this.peaks = new Float32Array((n / TILE) ** 2).fill(-1e9);
    this.rgb = new Uint32Array(n * n);
    this.side = new Uint32Array(n * n);
    this.face = new Int8Array(n * n * 2);
    this.tx = new Int32Array((n / TILE) ** 2).fill(1 << 30);
    this.tz = new Int32Array((n / TILE) ** 2).fill(1 << 30);
  }

  slot(tx: number, tz: number) { const m = this.n / TILE - 1; return (tz & m) * (m + 1) + (tx & m); }
  has(tx: number, tz: number) { const s = this.slot(tx, tz); return this.tx[s] === tx && this.tz[s] === tz; }

  at(x: number, z: number) { return (floor(z / this.cell) & this.mask) * this.n + (floor(x / this.cell) & this.mask); }
  solid(c: number, y: number) { const { is } = this, o = c * 8; return y < is[o] || (y < is[o + ROOF] && ((y > is[o + A0] && y < is[o + B0]) || (y > is[o + A1] && y < is[o + B1]))); }
  /** Higher than anything is */
  peak() { let most = -1e9; for (let i = 0; i < this.peaks.length; i++) if (this.peaks[i] > most) most = this.peaks[i]; return most; }

  /** Work out one tile from the triangles and trees above it */
  raster(tx: number, tz: number, shapes: Shapes) {
    const { cell, n, mask, heads, walls } = this;
    const s = this.slot(tx, tz), wide = TILE * cell, x0 = tx * wide, z0 = tz * wide;
    heads.fill(-1);
    walls.fill(0);
    this.count = 0;
    const stamp = ++this.stamp;
    for (let bz = floor(z0 / BIN); bz * BIN < z0 + wide; bz++) for (let bx = floor(x0 / BIN); bx * BIN < x0 + wide; bx++) {
      for (const { held, list } of shapes.bins.get(`${bx}/${bz}`) ?? []) for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (held.seen[t] === stamp + cell * 1e8) continue;
        held.seen[t] = stamp + cell * 1e8;
        this.triangle(held, t, x0, z0);
      }
    }
    for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) this.column(i, j, ((tz * TILE + j) & mask) * n + ((tx * TILE + i) & mask));
    for (let bz = floor(z0 / BIN); bz * BIN < z0 + wide; bz++) for (let bx = floor(x0 / BIN); bx * BIN < x0 + wide; bx++) {
      const { crowns } = shapes;
      for (const k of shapes.trees.get(`${bx}/${bz}`) ?? []) {
        const x = crowns[k], z = crowns[k + 1], y0 = crowns[k + 2], y1 = crowns[k + 3], r = crowns[k + 4];
        for (let j = max(0, floor((z - r - z0) / cell)); j <= min(TILE - 1, (z + r - z0) / cell); j++) for (let i = max(0, floor((x - r - x0) / cell)); i <= min(TILE - 1, (x + r - x0) / cell); i++) {
          const off = ((x0 + (i + 0.5) * cell - x) ** 2 + (z0 + (j + 0.5) * cell - z) ** 2) / (r * r);
          if (off >= 1) continue;
          // An egg: thinner towards its edge
          const thick = sqrt(1 - off) * (y1 - y0) * 0.5, mid = (y0 + y1) * 0.5, c = ((tz * TILE + j) & mask) * n + ((tx * TILE + i) & mask);
          const { is } = this, o = c * 8;
          is[o + C0] = min(is[o + C0], mid - thick);
          is[o + C1] = max(is[o + C1], mid + thick);
          is[o + ROOF] = max(is[o + ROOF], mid + thick);
        }
      }
    }
    let peak = -1e9;
    for (let j = 0; j < TILE; j++) for (let i = 0; i < TILE; i++) { const o = (((tz * TILE + j) & mask) * n + ((tx * TILE + i) & mask)) * 8; peak = max(peak, this.is[o], this.is[o + ROOF]); }
    this.peaks[s] = peak;
    this.tx[s] = tx;
    this.tz[s] = tz;
  }

  private push(sub: number, y: number, hit: number) {
    if (this.count === this.y.length) {
      const grown = <T extends Float32Array | Uint32Array | Int32Array>(old: T, next: T) => { next.set(old); return next; };
      this.y = grown(this.y, new Float32Array(this.count * 2));
      this.hit = grown(this.hit, new Uint32Array(this.count * 2));
      this.next = grown(this.next, new Int32Array(this.count * 2));
    }
    const i = this.count++;
    this.y[i] = y;
    this.hit[i] = hit;
    this.next[i] = this.heads[sub];
    this.heads[sub] = i;
  }

  private triangle(h: Held, t: number, x0: number, z0: number) {
    const { p, index } = h, { cell, walls } = this;
    const ia = index[t * 3], a = ia * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3;
    const ax = p[a] - x0, ay = p[a + 1], az = p[a + 2] - z0, bx = p[b] - x0, by = p[b + 1], bz = p[b + 2] - z0, cx = p[c] - x0, cy = p[c + 1], cz = p[c + 2] - z0;
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay), ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az), nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const area = hypot(nx, ny, nz);
    if (!(area > 1e-6)) return;
    let [r, g, blue] = h.rgb;
    if (h.colour) {
      const k = h.colour instanceof Uint8Array ? 1 / 255 : 1, at = ia * h.size;
      r *= h.colour[at] * k; g *= h.colour[at + 1] * k; blue *= h.colour[at + 2] * k;
    }
    const up = ny / area;
    if (abs(up) > 0.05) {
      const w = cell / 2, last = TILE * 2 - 1, sign = ny > 0 ? 1 : -1;
      const i0 = max(0, floor(min(ax, bx, cx) / w)), i1 = min(last, floor(max(ax, bx, cx) / w)), j0 = max(0, floor(min(az, bz, cz) / w)), j1 = min(last, floor(max(az, bz, cz) / w));
      const colour = pack(r, g, blue), e = -1e-5;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * w, z = (j + 0.5) * w;
        if (((bz - az) * (x - ax) - (bx - ax) * (z - az)) * sign < e || ((cz - bz) * (x - bx) - (cx - bx) * (z - bz)) * sign < e || ((az - cz) * (x - cx) - (ax - cx) * (z - cz)) * sign < e) continue;
        const y = ay - (nx * (x - ax) + nz * (z - az)) / ny, sub = j * TILE * 2 + i;
        if (h.thin) { this.push(sub, y, colour | 0x1000000); this.push(sub, y - 0.25, 0); } else this.push(sub, y, ny > 0 ? colour | 0x1000000 : 0);
      }
    }
    if (abs(up) < 0.7) {
      // Along the longest side as seen from above, a little inside of the wall
      const l0 = hypot(bx - ax, bz - az), l1 = hypot(cx - bx, cz - bz), l2 = hypot(ax - cx, az - cz), l = max(l0, l1, l2);
      const [px, pz, qx, qz] = l === l0 ? [ax, az, bx, bz] : l === l1 ? [bx, bz, cx, cz] : [cx, cz, ax, az];
      const flat = hypot(nx, nz), sx = nx / flat, sz = nz / flat, steps = max(1, Math.ceil((l / cell) * 2)), weight = area / 2 / steps;
      for (let k = 0; k < steps; k++) {
        const f = (k + 0.5) / steps, i = floor((px + (qx - px) * f) / cell - sx * 0.35), j = floor((pz + (qz - pz) * f) / cell - sz * 0.35);
        if (i < 0 || j < 0 || i >= TILE || j >= TILE) continue;
        const o = (j * TILE + i) * 6;
        walls[o] += r * weight; walls[o + 1] += g * weight; walls[o + 2] += blue * weight; walls[o + 3] += weight; walls[o + 4] += sx * weight; walls[o + 5] += sz * weight;
      }
    }
  }

  /** Four lines straight down through one column. What the highest of them hits counts, so that no thin wall is missed. */
  private column(i: number, j: number, c: number) {
    const { heads, sy, sh, y: all, hit, next, walls } = this;
    let top = -1e9, low = 1e9, built = false, rgb = 0, a0 = 1e9, b0 = -1e9, a1 = 1e9, b1 = -1e9;
    const hang = (a: number, b: number) => {
      if (a0 > b0 || (a < b0 + GAP && b > a0 - GAP)) { a0 = min(a0, a); b0 = max(b0, b); }
      else if (a1 > b1 || (a < b1 + GAP && b > a1 - GAP)) { a1 = min(a1, a); b1 = max(b1, b); }
    };
    for (let q = 0; q < 4; q++) {
      const sub = (j * 2 + (q >> 1)) * TILE * 2 + i * 2 + (q & 1);
      let m = 0;
      for (let k = heads[sub]; k >= 0 && m < 64; k = next[k]) {
        let at = m++;
        // Of two at one height the upper side comes first, or a slab would seem to have no underside
        while (at > 0 && (sy[at - 1] < all[k] || (sy[at - 1] === all[k] && sh[at - 1] < hit[k]))) { sy[at] = sy[at - 1]; sh[at] = sh[at - 1]; at--; }
        sy[at] = all[k]; sh[at] = hit[k];
      }
      // Whatever has an upper side and none below reaches down into the ground. Of the sides within `open`, `deep` is the lowest.
      let open = 0, spare = 0, left = 0, from = 0, colour = 0, deep = this.bed, shut0 = 0, shut1 = 0, shut = false;
      for (let k = 0; k < m; k++) {
        if (sh[k] >>> 24) {
          if (!open) { open = 1; from = sy[k]; colour = sh[k] & 0xffffff; }
          // At the same height, as a roof on its wall, or far below: another thing. In between it may be a road on its bridge.
          else if (deep - sy[k] < 0.004 || from - sy[k] > 2.5) open++;
          else spare++;
          deep = sy[k];
          continue;
        }
        // An underside that lies on the ground, or in it, ends nothing: a kerb
        if (!open || (deep < from && deep - sy[k] < 0.15) || --open) continue;
        // Below ground: what was taken for a road on its bridge stands on a pillar
        if (shut && left && from - sy[k] < 2.5) { open = 1; spare = left = 0; from = shut1; shut = false; continue; }
        if (shut) hang(shut0, shut1);
        shut0 = sy[k];
        shut1 = from;
        shut = true;
        left = spare;
        spare = 0;
      }
      // With nothing below it, it is the ground, unless it is a bridge a little above the water
      if (shut && !open && (shut1 - this.bed > 15 || shut1 - shut0 > DECK)) { open = 1; from = shut1; shut = false; }
      if (shut) hang(shut0, shut1);
      if (!open) from = this.bed;
      low = min(low, max(deep, this.bed));
      if (from - deep > 2) built = true;
      if (from > top) { top = from; if (open) rgb = colour; }
    }
    if (a0 < top + GAP) { a0 = 1e9; if (b0 > top) { built ||= b0 - top > 2; top = b0; } b0 = -1e9; }
    if (a1 < top + GAP) { a1 = 1e9; if (b1 > top) { built ||= b1 - top > 2; top = b1; } b1 = -1e9; }
    const { is } = this, to = c * 8;
    is[to] = top; is[to + ROOF] = max(b0, b1);
    is[to + A0] = a0; is[to + B0] = b0; is[to + A1] = a1; is[to + B1] = b1;
    is[to + C0] = 1e9; is[to + C1] = -1e9;
    // On a steep slope the ground is as high as its highest corner, or what stands half a metre above would be inside of it
    this.low[c] = built ? low : top;
    this.rgb[c] = rgb;
    const o = (j * TILE + i) * 6, w = walls[o + 3];
    if (w > 0) {
      const l = max(hypot(walls[o + 4], walls[o + 5]), 1e-6);
      this.side[c] = pack(walls[o] / w, walls[o + 1] / w, walls[o + 2] / w) | 0x1000000;
      this.face[c * 2] = (walls[o + 4] / l) * 127;
      this.face[c * 2 + 1] = (walls[o + 5] / l) * 127;
    } else this.side[c] = 0;
  }
}

/** All triangles and trees near enough to matter, by squares of the map */
export class Shapes {
  readonly bins = new Map<string, { held: Held; list: number[] }[]>();
  readonly trees = new Map<string, number[]>();
  /** x, z, foot and top of the crown, radius */
  crowns: Float32Array = new Float32Array(0);
  private readonly held = new Map<number, Held>();

  add({ id, position, index, colour, size = 3, rgb, thin = false, matrix: m }: Shape) {
    if (m) for (let i = 0; i < position.length; i += 3) {
      const [x, y, z] = [position[i], position[i + 1], position[i + 2]];
      position[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
      position[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      position[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    const held: Held = { id, p: position, index, colour, size, rgb, thin, seen: new Uint32Array(index.length / 3), bins: [] };
    const own = new Map<string, number[]>();
    const p = position;
    for (let t = 0; t * 3 < index.length; t++) {
      const a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3;
      const x0 = floor((min(p[a], p[b], p[c]) - 1) / BIN), x1 = floor((max(p[a], p[b], p[c]) + 1) / BIN), z0 = floor((min(p[a + 2], p[b + 2], p[c + 2]) - 1) / BIN), z1 = floor((max(p[a + 2], p[b + 2], p[c + 2]) + 1) / BIN);
      // The sea has triangles kilometres wide; nothing stands on them
      if ((x1 - x0) * (z1 - z0) > 4096) continue;
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        const key = `${x}/${z}`, list = own.get(key);
        if (list) list.push(t);
        else own.set(key, [t]);
      }
    }
    for (const [key, list] of own) {
      held.bins.push(key);
      const there = this.bins.get(key);
      if (there) there.push({ held, list });
      else this.bins.set(key, [{ held, list }]);
    }
    this.held.set(id, held);
  }

  drop(id: number) {
    const held = this.held.get(id);
    if (!held) return;
    this.held.delete(id);
    for (const key of held.bins) {
      const left = this.bins.get(key)!.filter((b) => b.held !== held);
      if (left.length) this.bins.set(key, left);
      else this.bins.delete(key);
    }
  }

  plant(crowns: Float32Array) {
    this.crowns = crowns;
    this.trees.clear();
    for (let k = 0; k < crowns.length; k += 5) {
      const r = crowns[k + 4];
      for (let z = floor((crowns[k + 1] - r) / BIN); z * BIN <= crowns[k + 1] + r; z++) for (let x = floor((crowns[k] - r) / BIN); x * BIN <= crowns[k] + r; x++) {
        const key = `${x}/${z}`, list = this.trees.get(key);
        if (list) list.push(k);
        else this.trees.set(key, [k]);
      }
    }
  }
}

/** One grid of spots */
class Grid {
  readonly high: number[];
  /** Height from which the layers count */
  readonly base: Float32Array;
  /** Height of the spot below a bridge */
  readonly under: Float32Array;
  readonly lamp: Float32Array;
  /** 0: inside of something. 1: in the shade. 2: the sun gets there */
  readonly free: Uint8Array;
  /** By spot: twice the mean direction of the sky, and its share of all directions */
  readonly sky: Float32Array;
  /** By spot: light thrown back from all sides, and twice the mean direction it comes from */
  readonly glow: Float32Array;
  /** Block by block: which one lies here, for which light its spots were placed, and for which they were worked out. 0: not yet */
  readonly bx: Int32Array; readonly bz: Int32Array;
  readonly placed: Int32Array;
  readonly done: Int32Array;
  readonly blocks: number;
  /** Middle, in blocks */
  cx = 0;
  cz = 0;

  constructor(readonly level: Level, readonly n: number) {
    this.high = heights(level);
    const m = n * n;
    this.blocks = n / BLOCK;
    this.base = new Float32Array(m);
    this.under = new Float32Array(m);
    this.lamp = new Float32Array(m);
    this.free = new Uint8Array(m * LAYERS);
    this.sky = new Float32Array(m * LAYERS * 4);
    this.glow = new Float32Array(m * LAYERS * 6);
    this.bx = new Int32Array(this.blocks ** 2).fill(1 << 30);
    this.bz = new Int32Array(this.blocks ** 2).fill(1 << 30);
    this.placed = new Int32Array(this.blocks ** 2);
    this.done = new Int32Array(this.blocks ** 2);
  }

  slot(bx: number, bz: number) { const m = this.blocks - 1; return (bz & m) * this.blocks + (bx & m); }
  has(bx: number, bz: number) { const s = this.slot(bx, bz); return this.bx[s] === bx && this.bz[s] === bz; }

  layer(q: number, y: number) {
    const h = y - this.base[q], { high } = this;
    if (h < -0.4) return 0;
    let k = 1;
    while (k < LAYERS - 1 && h > (high[k - 1] + high[k]) * 0.5) k++;
    return k;
  }
}

/** Neighbours look in different directions, and are smoothed together afterwards: as if each had sent out many more rays */
const TURNS = 8;
/** Ways to look, evenly spread over the ball */
function ways(count: number, turn: number) {
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * i + 1) / count, r = sqrt(1 - y * y), a = i * 2.399963 + 0.3 + turn * 3.883222;
    out.set([r * Math.cos(a), y, r * Math.sin(a)], i * 3);
  }
  return out;
}

export interface FieldOptions {
  /** Spots along a side of each grid, a power of two */
  spots?: number;
  /** Rays from each spot */
  rays?: number;
  /** Height of the ground where the map has none, m */
  bed?: number;
}

/** How far the fine columns are asked, and all of them, m */
const NEAR_REACH = 46, REACH = [170, 420];

/**
 * How much brighter a dark spot is shown than it is, by the light there against that in the open. Whoever stands in a
 * lane sees all of it, and a camera is set for it; one brightness for the whole picture would leave the lane black, or
 * the square at its end white. At most fourteen times: a cellar stays dark.
 */
export const eased = (light: number) => (light < 1 ? min(max(light, 1e-3) ** -0.68, 14) : 1);

/** Sky, light and where it comes from, as a patch holds them, where nothing stands around */
const OPEN = [0, 0.5, 0, 0.5, 0.5, 0.5, 0.5, 0, -1, 0];

/** Everything about one map, worked out a bit at a time */
export class Field {
  readonly shapes = new Shapes();
  readonly columns: Columns[];
  readonly grids: Grid[];
  private readonly rays: number;
  private readonly ways: Float32Array[];
  /** Level by level: along each ray where to look, m, and how far it is from the look before. The last `coarse` looks are at the coarse columns. */
  private readonly looks: { at: Float32Array[]; gap: Float32Array; steps: number; fine: number; sun: Float32Array }[];
  /** What an open field gives these very rays, to be evened out */
  private readonly even: [share: number, up: number];
  private lamps: readonly (readonly [x: number, z: number])[] = [];
  private light: Lit = { way: [0, 1, 0], sun: [1, 1, 1], sky: [1, 1, 1], lamp: [0, 0, 0] };
  private unit: [number, number, number] = [1, 1, 1];
  /** Share of the sky and of the ground in the light of an open field */
  private above = 0.5;
  private below = 0.5;
  private version = 1;
  private readonly spiral: [number, number][];
  private readonly tiles: [number, number][];
  private readonly found = new Float32Array(3);
  /** Grids of which nothing is missing until the eye or the sun moves on */
  private readonly whole = LEVELS.map(() => false);

  constructor({ spots = 128, rays = 48, bed = -1e3 }: FieldOptions = {}) {
    this.rays = rays;
    this.ways = Array.from({ length: TURNS }, (_, t) => ways(rays, t));
    this.columns = LEVELS.map((l) => new Columns(l.cell, spots * 4, bed));
    this.grids = LEVELS.map((l) => new Grid(l, spots));
    this.spiral = around(spots / BLOCK / 2);
    // As far as the outermost spots look, but never so far that the square bites its tail
    this.tiles = around(spots / BLOCK - 2);
    this.looks = LEVELS.map((l, i) => {
      const s: number[] = [];
      let fine = 0;
      for (let d = l.cell * 0.9; d < REACH[i]; d += max(d < NEAR_REACH && !i ? 0.9 : LEVELS[1].cell * 0.9, d * 0.18)) { s.push(d); if (!i && d < NEAR_REACH) fine = s.length; }
      const at = this.ways.map((way) => {
        const all = new Float32Array(rays * s.length * 3);
        for (let r = 0; r < rays; r++) s.forEach((d, k) => { for (let c = 0; c < 3; c++) all[(r * s.length + k) * 3 + c] = way[r * 3 + c] * d; });
        return all;
      });
      return { at, gap: Float32Array.from(s, (d, k) => d - (s[k - 1] ?? 0)), steps: s.length, fine, sun: new Float32Array(s.length * 3) };
    });
    let [share, up] = [0, 0];
    for (let r = 0; r < rays; r++) if (this.ways[0][r * 3 + 1] > 0) { share++; up += this.ways[0][r * 3 + 1]; }
    this.even = [(0.5 * rays) / share, (0.25 * rays) / up];
    this.lit(this.light);
  }

  lit(light: Lit) {
    this.light = light;
    this.unit = thrown(light);
    const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], sky = lum(light.sky), ground = lum(this.unit);
    this.above = sky / (sky + ground);
    this.below = 1 - this.above;
    this.version += 2;
    this.whole.fill(false);
    for (const l of this.looks) {
      let d = 0;
      for (let k = 0; k < l.steps; k++) { d += l.gap[k]; for (let c = 0; c < 3; c++) l.sun[k * 3 + c] = light.way[c] * d; }
    }
  }

  hang(lamps: readonly (readonly [x: number, z: number])[]) { this.lamps = lamps; }

  /** Go along with the eye */
  centre(x: number, z: number) {
    this.whole.fill(false);
    for (const g of this.grids) {
      const w = g.level.probe * BLOCK;
      g.cx = Math.round(x / w);
      g.cz = Math.round(z / w);
    }
  }

  /** Do a little. @returns a part of a grid that is ready, true if there is more to do, false if not */
  work(): Patch | boolean {
    const { grids, columns, spiral, tiles, version } = this;
    // First all that is missing, the fine grid before the coarse one
    for (let l = 0; l < grids.length; l++) {
      if (this.whole[l]) continue;
      const g = grids[l], col = columns[l];
      let some = 0;
      for (const [x, z] of tiles) if (!col.has(g.cx + x, g.cz + z)) {
        col.raster(g.cx + x, g.cz + z, this.shapes);
        if (++some >= 6) return true;
      }
      for (const [x, z] of spiral) if (!g.has(g.cx + x, g.cz + z) || g.placed[g.slot(g.cx + x, g.cz + z)] < version) {
        this.place(l, g.cx + x, g.cz + z);
        if (++some >= 12) return true;
      }
      for (const [x, z] of spiral) { const s = g.slot(g.cx + x, g.cz + z); if (g.done[s] < 1) return this.trace(l, g.cx + x, g.cz + z, s); }
      this.whole[l] = true;
    }
    // Then what has seen another light, and twice, for light that comes round two corners
    for (let round = 0; round < 2; round++) for (let l = 0; l < grids.length; l++) {
      const g = grids[l];
      for (const [x, z] of spiral) { const s = g.slot(g.cx + x, g.cz + z); if (g.done[s] < version + round) return this.trace(l, g.cx + x, g.cz + z, s); }
    }
    return false;
  }

  /** Middle of a grid, m, once light has been worked out all around there */
  ready(level: number): [number, number] | undefined {
    const g = this.grids[level], w = g.level.probe * BLOCK;
    for (const [x, z] of this.spiral) if (!g.has(g.cx + x, g.cz + z) || g.done[g.slot(g.cx + x, g.cz + z)] < 1) return;
    return [g.cx * w, g.cz * w];
  }

  /** Where the spots of a block are, whether they are inside of something, and whether the sun gets there */
  private place(l: number, bx: number, bz: number) {
    const g = this.grids[l], col = this.columns[l], { probe } = g.level, { n, high, base, under, lamp, free } = g, s = g.slot(bx, bz);
    const known = g.has(bx, bz);
    for (let j = 0; j < BLOCK; j++) for (let i = 0; i < BLOCK; i++) {
      const pi = bx * BLOCK + i, pj = bz * BLOCK + j, x = (pi + 0.5) * probe, z = (pj + 0.5) * probe;
      const q = (pj & (n - 1)) * n + (pi & (n - 1)), c = col.at(x, z);
      if (!known) {
        base[q] = col.low[c];
        under[q] = NaN;
        // Below a bridge there is one spot; all others stand on top of it. Two of the four columns around decide, so that no pillar does.
        const { is } = col, h = col.cell / 2;
        let decks = 0, deck = -1e9, below = 0;
        for (let e = 0; e < 4; e++) {
          const o8 = col.at(x + (e & 1 ? h : -h), z + (e > 1 ? h : -h)) * 8;
          // The higher of two, and what is right below it: the other one, or the ground
          const o = is[o8 + B1] > is[o8 + B0] ? o8 + A1 : o8 + A0, top = max(is[o8], is[o === o8 + A0 ? o8 + B1 : o8 + B0]);
          if (!(is[o] < is[o + 1] && is[o + 1] - is[o] < DECK && is[o] - top > GAP)) continue;
          decks++;
          if (is[o + 1] > deck) { deck = is[o + 1]; below = top + min(1.5, (is[o] - top) / 2); }
        }
        if (decks > 1) { base[q] = deck; under[q] = below; }
        let shine = 0;
        for (const [lx, lz] of this.lamps) {
          const r2 = (lx - x) ** 2 + (lz - z) ** 2;
          if (r2 < 441) shine += (1 / (1 + r2 / 15)) * (1 - r2 / 441) ** 2;
        }
        lamp[q] = shine;
      }
      for (let k = 0; k < LAYERS; k++) {
        const y = k ? base[q] + high[k - 1] : Number.isNaN(under[q]) ? base[q] + high[0] : under[q];
        free[q * LAYERS + k] = col.solid(c, y) ? 0 : this.sunny(l, x, y, z) ? 2 : 1;
      }
    }
    g.bx[s] = bx;
    g.bz[s] = bz;
    g.placed[s] = this.version;
    // Another sun moves the shadows; the light worked out before nearly fits until its turn comes
    if (!known) g.done[s] = 0;
  }

  private sunny(l: number, x: number, y: number, z: number) {
    const { sun, steps, fine, gap } = this.looks[l];
    let left = 1, last = y;
    for (let k = 0; k < steps; k++) {
      const col = this.columns[k < fine ? 0 : 1], px = x + sun[k * 3], py = y + sun[k * 3 + 1], pz = z + sun[k * 3 + 2], c = col.at(px, pz);
      const { is } = col, o = c * 8;
      if (py < is[o]) return false;
      if (last < is[o + ROOF] && ((py > is[o + A0] && last < is[o + B0]) || (py > is[o + A1] && last < is[o + B1]))) return false;
      last = py;
      if (py > is[o + C0] && py < is[o + C1]) { left *= Math.exp(-LEAFY * gap[k]); if (left < 0.5) return false; }
    }
    return true;
  }

  private trace(l: number, bx: number, bz: number, s: number): Patch {
    const g = this.grids[l], { probe } = g.level, { n, high, base, under, free, sky, glow } = g;
    const { rays, even, unit, found } = this, { gap, steps, fine } = this.looks[l], [near, wide] = this.columns;
    const leaf = LEAF.map((v, c) => ((this.light.sun[c] * 0.4 + this.light.sky[c] * 0.6) * v * 2) / Math.PI);
    // Hills far away look the same from a few metres further up
    let close = 0;
    for (let d = 0; close < steps && d < REACH[l] / 3; close++) d += gap[close];
    const peak = max(near.peak(), wide.peak()), perNear = 1 / near.cell, perWide = 1 / wide.cell;
    const share = even[0] / rays, up = (even[1] * 2) / rays, mean = Math.PI / rays;
    for (let j = 0; j < BLOCK; j++) for (let i = 0; i < BLOCK; i++) {
      const pi = bx * BLOCK + i, pj = bz * BLOCK + j, x = (pi + 0.5) * probe, z = (pj + 0.5) * probe, q = (pj & (n - 1)) * n + (pi & (n - 1));
      let clear = false;
      for (let k = 0; k < LAYERS; k++) {
        const o = q * LAYERS + k;
        if (!free[o]) { clear = false; continue; }
        if (!k && Number.isNaN(under[q])) continue;
        if (clear) {
          // Nothing near stands higher than the spot below, so it is the same from up here: most of the work in open country
          for (let c = 0; c < 4; c++) sky[o * 4 + c] = sky[o * 4 - 4 + c];
          for (let c = 0; c < 6; c++) glow[o * 6 + c] = glow[o * 6 - 6 + c];
          continue;
        }
        let shut = 0;
        const y = k ? base[q] + high[k - 1] : under[q];
        const turn = (pi + 3 * pj + 5 * k) & (TURNS - 1), way = this.ways[turn], at = this.looks[l].at[turn];
        let open = 0, sx = 0, sy = 0, sz = 0, r = 0, gr = 0, b = 0, wx = 0, wy = 0, wz = 0, bright = 0;
        for (let ray = 0; ray < rays; ray++) {
          const dx = way[ray * 3], dy = way[ray * 3 + 1], dz = way[ray * 3 + 2];
          let left = 1, hit = false, lost = 0, last = y;
          for (let step = 0, o3 = ray * steps * 3; step < steps; step++, o3 += 3) {
            const py = y + at[o3 + 1];
            // Above everything: nothing is left in the way
            if (dy > 0 && last > peak) break;
            const col = step < fine ? near : wide, { is } = col, px = x + at[o3], pz = z + at[o3 + 2], per = step < fine ? perNear : perWide;
            const c = (floor(pz * per) & col.mask) * col.n + (floor(px * per) & col.mask), c8 = c * 8;
            // A step may be longer than a bridge is thick: what hangs is asked about all the way since the last look
            const lower = py < last ? py : last, upper = py < last ? last : py;
            last = py;
            // Over an edge between two looks: it depends on where it was halfway
            if (py >= is[c8] && (lower + upper) * 0.5 >= is[c8]) {
              if (lower >= is[c8 + ROOF]) continue;
              if (py > is[c8 + C0] && py < is[c8 + C1]) {
                const kept = left * Math.exp(-LEAFY * min(gap[step], (is[c8 + C1] - is[c8 + C0]) / max(abs(dy), 0.05)));
                if (dy > 0 && step < close) shut++;
                lost += left - kept;
                left = kept;
              }
              if (!((upper > is[c8 + A0] && lower < is[c8 + B0]) || (upper > is[c8 + A1] && lower < is[c8 + B1]))) continue;
            }
            const back = step ? o3 - 3 : -1;
            if (back < 0) this.shine(l, col, c, x, y, z, px, py, pz, dx, dz);
            else this.shine(l, col, c, x + at[back], y + at[back + 1], z + at[back + 2], px, py, pz, dx, dz);
            hit = true;
            if (dy > 0 && step < close) shut++;
            break;
          }
          if (!hit) {
            if (dy > 0) {
              open += left; sx += dx * left; sy += dy * left; sz += dz * left;
              left = 0;
            } else { found[0] = unit[0] / Math.PI; found[1] = unit[1] / Math.PI; found[2] = unit[2] / Math.PI; }
          }
          // Leaves shine as well, for about half of them are in the sun
          const fr = found[0] * left + lost * leaf[0], fg = found[1] * left + lost * leaf[1], fb = found[2] * left + lost * leaf[2];
          if (left + lost <= 0) continue;
          const lum = 0.2126 * fr + 0.7152 * fg + 0.0722 * fb;
          r += fr; gr += fg; b += fb;
          bright += lum; wx += dx * lum; wy += dy * lum; wz += dz * lum;
        }
        clear = k > 1 && shut === 0;
        const a = o * 4, e = o * 6;
        sky[a] = sx * up; sky[a + 1] = sy * up; sky[a + 2] = sz * up; sky[a + 3] = open * share;
        glow[e] = (r * mean) / unit[0]; glow[e + 1] = (gr * mean) / unit[1]; glow[e + 2] = (b * mean) / unit[2];
        const w = 2 / max(bright, 1e-9);
        glow[e + 3] = wx * w; glow[e + 4] = wy * w; glow[e + 5] = wz * w;
      }
    }
    g.done[s] = g.done[s] < this.version ? this.version : this.version + 1;
    return this.patch(l, bx, bz);
  }

  /** Light that a ray finds where it ends, into `found`. It came from x, y, z, which is free, to px, py, pz in column `c`, which is not. */
  private shine(l: number, col: Columns, c: number, x: number, y: number, z: number, px: number, py: number, pz: number, dx: number, dz: number) {
    const { light, found, unit } = this, { way, sun, sky: above, lamp } = light, { cell } = col;
    let nx = 0, ny = 0, nz = 0, rgb = col.rgb[c];
    // How high it was when it came into the column: over the edge, or against the side
    const x0 = floor(px / cell) * cell, z0 = floor(pz / cell) * cell;
    const tx = dx > 0 ? (x < x0 ? (x0 - x) / (px - x) : 0) : x > x0 + cell ? (x0 + cell - x) / (px - x) : 0;
    const tz = dz > 0 ? (z < z0 ? (z0 - z) / (pz - z) : 0) : z > z0 + cell ? (z0 + cell - z) / (pz - z) : 0;
    const t = min(1, max(tx, tz)), into = y + (py - y) * t;
    const { is } = col, o8 = c * 8, span = min(y, py) < is[o8 + B0] && max(y, py) > is[o8 + A0] ? o8 + A0 : o8 + A1;
    if (min(y, py) < is[o8]) ny = into >= is[o8] - 0.02 ? 1 : 0;
    else if (into <= is[span] || into >= is[span + 1] - 0.02) ny = y <= is[span] ? -1 : 1;
    // The colour from above has to do for undersides as well
    if (!ny && col.side[c]) { rgb = col.side[c]; nx = col.face[c * 2] / 127; nz = col.face[c * 2 + 1] / 127; if (nx * dx + nz * dz > 0) { nx = -nx; nz = -nz; } }
    else if (!ny) { const w = 1 / max(hypot(dx, dz), 1e-3); nx = -dx * w; nz = -dz * w; }
    // What falls on it, asked half a step back, so that no spot inside of the wall is
    const g = this.grids[l], { probe } = g.level, i = floor((x - dx * probe * 0.5) / probe), j = floor((z - dz * probe * 0.5) / probe), m = g.n - 1;
    const near = abs(i - g.cx * BLOCK) < g.n / 2 - 1 && abs(j - g.cz * BLOCK) < g.n / 2 - 1 && g.has(i >> 3, j >> 3);
    const q = (j & m) * g.n + (i & m);
    let clear = 0.5 + 0.5 * ny, sunlit = 1, o = 0, round = false, lamps = 0;
    if (near) {
      let k = g.layer(q, y);
      if (!k && Number.isNaN(g.under[q])) k = 1;
      o = q * LAYERS + k;
      const f = g.free[o];
      sunlit = f === 2 ? 1 : 0;
      if (f && g.done[g.slot(i >> 3, j >> 3)] !== 0) {
        const a = o * 4;
        clear = max(0, g.sky[a + 3] + g.sky[a] * nx + g.sky[a + 1] * ny + g.sky[a + 2] * nz);
        round = true;
      } else clear *= f ? 0.6 : 0.3;
      const over = max(0, y - g.base[q] - 3);
      lamps = g.lamp[q] / (1 + over * over * 0.2);
    }
    const facing = sunlit * max(0, nx * way[0] + ny * way[1] + nz * way[2]);
    const e = o * 6, turned = round ? max(0, 1 + g.glow[e + 3] * nx + g.glow[e + 4] * ny + g.glow[e + 5] * nz) : 0;
    for (let c3 = 0; c3 < 3; c3++) {
      const own = ((rgb >>> (c3 * 8)) & 255) / 255;
      found[c3] = (own / Math.PI) * (sun[c3] * facing + above[c3] * clear + lamp[c3] * lamps + (round ? g.glow[e + c3] * unit[c3] * turned : 0));
    }
  }

  /** A block and its rim, ready for the graphics card. Spots inside of a wall take the light of those beside them. */
  private patch(level: number, bx: number, bz: number): Patch {
    const g = this.grids[level], col = this.columns[level], { n, sky, glow, free, base, under } = g, m = n - 1;
    const i0 = max(bx * BLOCK - 1, (g.cx - g.blocks / 2) * BLOCK), j0 = max(bz * BLOCK - 1, (g.cz - g.blocks / 2) * BLOCK);
    const i1 = min(bx * BLOCK + BLOCK + 1, (g.cx + g.blocks / 2) * BLOCK), j1 = min(bz * BLOCK + BLOCK + 1, (g.cz + g.blocks / 2) * BLOCK);
    // Split where the grid bites its tail: such a rim is left out, it comes again with the block over there
    const x0 = (i0 & m) > (bx * BLOCK & m) ? bx * BLOCK : i0, z0 = (j0 & m) > (bz * BLOCK & m) ? bz * BLOCK : j0;
    const x1 = ((i1 - 1) & m) < (bx * BLOCK & m) ? bx * BLOCK + BLOCK : i1, z1 = ((j1 - 1) & m) < (bz * BLOCK & m) ? bz * BLOCK + BLOCK : j1;
    const w = x1 - x0, d = z1 - z0, sheet = w * d * 4, data = new Uint16Array(sheet * SHEETS), v = new Float32Array(10), keep = new Float32Array(10);
    for (let j = z0; j < z1; j++) for (let i = x0; i < x1; i++) {
      const at = ((j - z0) * w + i - x0) * 4, q = (j & m) * n + (i & m);
      data[at] = half(base[q]);
      // Above the highest layer is the open, which is what a roof even higher than that sees
      v.set(OPEN);
      for (let k = LAYERS - 1; k >= 0; k--) {
        // Where no bridge is, below is as just above
        const from = !k && Number.isNaN(under[q]) ? 1 : k, o = q * LAYERS + from;
        let lifted = false;
        if (free[o]) {
          v.fill(0);
          let sum = 0;
          const y = from ? base[q] + g.high[from - 1] : under[q];
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            const i2 = i + di, j2 = j + dj;
            if (!g.has(i2 >> 3, j2 >> 3) || !g.done[g.slot(i2 >> 3, j2 >> 3)]) continue;
            const q2 = (j2 & m) * n + (i2 & m), o2 = q2 * LAYERS + (from || (Number.isNaN(under[q2]) ? 1 : 0));
            // Not through a wall, and not from a bridge to the river
            if (!free[o2] || abs(base[q2] - base[q]) > g.level.probe * 0.75 || ((di || dj) && col.solid(col.at((i + 0.5 + di * 0.5) * g.level.probe, (j + 0.5 + dj * 0.5) * g.level.probe), y))) continue;
            const much = (2 - abs(di)) * (2 - abs(dj));
            sum += much;
            for (let c = 0; c < 4; c++) v[c] += sky[o2 * 4 + c] * much;
            for (let c = 0; c < 6; c++) v[4 + c] += glow[o2 * 6 + c] * much;
          }
          // None yet: this one is written again together with its own block
          if (sum) for (let c = 0; c < 10; c++) v[c] /= sum;
        } else {
          keep.set(v);
          v.fill(0);
          let sum = 0;
          for (let r = 1; r < 3 && !sum; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
            const i2 = i + di, j2 = j + dj;
            if (!g.has(i2 >> 3, j2 >> 3) || !g.done[g.slot(i2 >> 3, j2 >> 3)]) continue;
            const q2 = (j2 & m) * n + (i2 & m), o2 = q2 * LAYERS + (from || (Number.isNaN(under[q2]) ? 1 : 0));
            if (!free[o2]) continue;
            const near = 1 / (di * di + dj * dj);
            sum += near;
            for (let c = 0; c < 4; c++) v[c] += sky[o2 * 4 + c] * near;
            for (let c = 0; c < 6; c++) v[4 + c] += glow[o2 * 6 + c] * near;
          }
          // In the middle of a house: as above it
          if (sum) for (let c = 0; c < 10; c++) v[c] /= sum;
          else { v.set(keep); lifted = true; }
        }
        const lift = lifted ? 1 : eased((this.above * v[3] + this.below * (0.2126 * v[4] + 0.7152 * v[5] + 0.0722 * v[6])) * 2);
        for (let c = 0; c < 7; c++) v[c] *= lift;
        const a = at + sheet * (1 + k), b = a + sheet * LAYERS, c3 = b + sheet * LAYERS;
        for (let c = 0; c < 4; c++) data[a + c] = half(v[c]);
        for (let c = 0; c < 3; c++) { data[b + c] = half(v[4 + c]); data[c3 + c] = half(v[7 + c]); }
      }
    }
    return { level, x: x0 & m, z: z0 & m, w, d, data };
  }

  /** What the shader finds at a spot, without its smoothing between spots. For tests, and whoever asks on this side. */
  at(level: number, x: number, y: number, z: number) {
    const g = this.grids[level], i = floor(x / g.level.probe), j = floor(z / g.level.probe), q = (j & (g.n - 1)) * g.n + (i & (g.n - 1));
    let k = g.layer(q, y);
    if (!k && Number.isNaN(g.under[q])) k = 1;
    const o = q * LAYERS + k;
    return { base: g.base[q], layer: k, free: g.free[o], sky: [...g.sky.subarray(o * 4, o * 4 + 4)], glow: [...g.glow.subarray(o * 6, o * 6 + 6)] };
  }
}
