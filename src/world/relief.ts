import { clamp } from '../physics/util';
import type { Decks } from './decks';

/** Heights on a regular grid, row by row, with a ground colour at each point */
export interface Relief {
  x0: number;
  z0: number;
  step: number;
  columns: number;
  /** m */
  heights: number[];
  /** Position in `palette` */
  tints: number[];
  palette: string[];
}

/** A corner in plan */
export type Spot = [x: number, z: number];

/** Cells to a block. Level or evenly sloping blocks are drawn with two triangles instead of 32, or else their quarters with two instead of 8. */
const BLOCK = 4;
/** What a block may leave out: bumps, m, and shades of its colours, 0 to 255 */
const FLAT = 0.035;
const PLAIN = 14;
/** Columns drawn at a time: narrow enough that the graphics card still knows the corners of the row before */
const STRIP = 2 * BLOCK;

/** Part of a convex polygon where a * x + b * z <= c */
function clip(polygon: Spot[], a: number, b: number, c: number) {
  const n = polygon.length;
  if (n < 3) return [];
  const out: Spot[] = [];
  let p = polygon[0];
  let dp = a * p[0] + b * p[1] - c;
  for (let i = 0; i < n; i++) {
    const q = polygon[i + 1 < n ? i + 1 : 0];
    const dq = a * q[0] + b * q[1] - c;
    if (dp <= 1e-9) out.push(p);
    if ((dp < -1e-9 && dq > 1e-9) || (dp > 1e-9 && dq < -1e-9)) {
      const t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
    p = q;
    dp = dq;
  }
  return out;
}

/**
 * Hills. The surface is made of flat triangles, and everything drawn on it is cut along their
 * edges, so the wheels touch exactly what is seen.
 */
export class Terrain {
  readonly rows: number;
  readonly columns: number;
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  readonly step: number;
  private readonly invStep: number;
  private readonly maxU: number;
  private readonly maxV: number;
  readonly h: Float64Array;
  /** Cells along the side of the flat square that each pair of rows and columns lies in: 1, 2 or 4 */
  private readonly size: Uint8Array;
  private readonly across: number;
  private readonly deckMinX: number;
  private readonly deckMinZ: number;
  private readonly deckMaxX: number;
  private readonly deckMaxZ: number;

  /** `beyond` takes over outside the grid; `decks` carry roads across its valleys */
  constructor(readonly relief: Relief, private readonly beyond?: Terrain, readonly decks?: Decks) {
    const { columns, x0, z0, step } = relief;
    const h = Float64Array.from(relief.heights);
    this.h = h;
    this.columns = columns;
    this.rows = heights(relief);
    this.x0 = x0;
    this.z0 = z0;
    this.step = step;
    this.invStep = 1 / step;
    this.x1 = x0 + (columns - 1) * step;
    this.z1 = z0 + (this.rows - 1) * step;
    this.maxU = columns - 1.000001;
    this.maxV = this.rows - 1.000001;
    let dMinX = Infinity, dMinZ = Infinity, dMaxX = -Infinity, dMaxZ = -Infinity;
    if (decks) {
      for (let i = 0; i < decks.all.length; i++) {
        const box = decks.all[i].box;
        if (box[0] < dMinX) dMinX = box[0];
        if (box[1] < dMinZ) dMinZ = box[1];
        if (box[2] > dMaxX) dMaxX = box[2];
        if (box[3] > dMaxZ) dMaxZ = box[3];
      }
    }
    this.deckMinX = dMinX;
    this.deckMinZ = dMinZ;
    this.deckMaxX = dMaxX;
    this.deckMaxZ = dMaxZ;
    this.across = Math.ceil((columns - 1) / 2);
    this.size = new Uint8Array(this.across * Math.ceil((this.rows - 1) / 2)).fill(1);
    const shades = relief.palette.map((c) => { const n = parseInt(c.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; });
    this.flatten(BLOCK, shades);
    this.flatten(2, shades);
  }

  /** Find the squares of `n` cells a side that two triangles can stand for */
  private flatten(n: number, shades: number[][]) {
    const { h, columns, rows, across, size } = this;
    const { tints } = this.relief;
    const inv = 1 / n;
    const found: number[] = [];
    for (let j = 0; j + n < rows; j += n) for (let i = 0; i + n < columns; i += n) {
      if (size[(j >> 1) * across + (i >> 1)] > n) continue;
      const k = j * columns + i;
      const [k10, k01, k11] = [k + n, k + n * columns, k + n * columns + n];
      const [h00, h10, h01, h11] = [h[k], h[k10], h[k01], h[k11]];
      let even = true;
      for (let v = 0; v <= n && even; v++) {
        for (let u = 0; u <= n; u++) {
          const [uf, vf] = [u * inv, v * inv];
          const s = uf >= vf ? h00 + (h10 - h00) * uf + (h11 - h10) * vf : h00 + (h11 - h01) * uf + (h01 - h00) * vf;
          if (Math.abs(h[k + v * columns + u] - s) >= FLAT) {
            even = false;
            break;
          }
        }
      }
      if (!even) continue;
      const [c00, c10, c01, c11] = [shades[tints[k]], shades[tints[k10]], shades[tints[k01]], shades[tints[k11]]];
      if (c00 && c10 && c01 && c11) {
        for (let v = 0; v <= n && even; v++) for (let u = 0; u <= n && even; u++) {
          const tint = shades[tints[k + v * columns + u]];
          if (tint === c00 && c00 === c10 && c00 === c01 && c00 === c11) continue;
          const [uf, vf] = [u * inv, v * inv];
          for (let c = 0; tint && c < 3; c++) {
            const s = uf >= vf ? c00[c] + (c10[c] - c00[c]) * uf + (c11[c] - c10[c]) * vf : c00[c] + (c11[c] - c01[c]) * uf + (c01[c] - c00[c]) * vf;
            if (Math.abs(tint[c] - s) >= PLAIN) even = false;
          }
        }
      }
      if (even) found.push(i, j);
    }
    for (let f = 0; f < found.length; f += 2) {
      const [i, j] = [found[f], found[f + 1]];
      for (let r = j >> 1; r < (j + n) >> 1; r++) size.fill(n, r * across + (i >> 1), r * across + ((i + n) >> 1));
      // Finer squares beside an even one meet it exactly, or the sky shines through the joint
      const k = j * columns + i;
      const [h00, h10, h01, h11] = [h[k], h[k + n], h[k + n * columns], h[k + n * columns + n]];
      for (let m = 1; m < n; m++) {
        const t = m * inv;
        h[k + m] = h00 + (h10 - h00) * t;
        h[k + n * columns + m] = h01 + (h11 - h01) * t;
        h[k + m * columns] = h00 + (h01 - h00) * t;
        h[k + m * columns + n] = h10 + (h11 - h10) * t;
      }
    }
  }

  covers(x: number, z: number) {
    return x >= this.x0 && z >= this.z0 && x <= this.x1 && z <= this.z1;
  }

  at(x: number, z: number): number {
    if (this.decks) {
      const h = this.decks.at(x, z);
      if (h === h) return h;
    }
    return this.bare(x, z);
  }

  /** The ground itself, whatever bridge runs above it */
  bare(x: number, z: number): number {
    if (this.beyond && (x < this.x0 || z < this.z0 || x > this.x1 || z > this.z1)) return this.beyond.at(x, z);
    let u = (x - this.x0) * this.invStep;
    if (u < 0) u = 0;
    else if (u > this.maxU) u = this.maxU;
    let v = (z - this.z0) * this.invStep;
    if (v < 0) v = 0;
    else if (v > this.maxV) v = this.maxV;
    let i = u | 0;
    let j = v | 0;
    const n = this.size[(j >> 1) * this.across + (i >> 1)];
    const invN = 1 / n;
    i &= -n;
    j &= -n;
    const cols = this.columns;
    const h = this.h;
    const k = j * cols + i;
    const fu = (u - i) * invN;
    const fv = (v - j) * invN;
    const a = h[k];
    const d = h[k + n * cols + n];
    if (fu >= fv) {
      const b = h[k + n];
      return a + (b - a) * fu + (d - b) * fv;
    }
    const c = h[k + n * cols];
    return a + (d - c) * fu + (c - a) * fv;
  }

  /**
   * Write `[height, tx, tz]` into `out` with zero allocations, where
   * `tx = (at(x - e, z) - at(x + e, z)) / (2 * e)` and `tz = (at(x, z - e) - at(x, z + e)) / (2 * e)`.
   * Fast-paths single-triangle interior points (~85–95% of queries) in one cell lookup instead of 5× `at()`.
   */
  sampleHeightSlope(x: number, z: number, e: number, out: Float64Array) {
    const decks = this.decks;
    if (
      (decks === undefined || x + e < this.deckMinX || x - e > this.deckMaxX || z + e < this.deckMinZ || z - e > this.deckMaxZ) &&
      (this.beyond === undefined || (x - e >= this.x0 && x + e <= this.x1 && z - e >= this.z0 && z + e <= this.z1))
    ) {
      const invStep = this.invStep;
      const u = (x - this.x0) * invStep;
      const v = (z - this.z0) * invStep;
      const de1 = e * invStep;
      if (u >= de1 && u <= this.maxU - de1 && v >= de1 && v <= this.maxV - de1) {
        let i = u | 0;
        let j = v | 0;
        const n = this.size[(j >> 1) * this.across + (i >> 1)];
        const invN = 1 / n;
        const de = de1 * invN;
        const invSpan = invStep * invN;
        i &= -n;
        j &= -n;
        const fu = (u - i) * invN;
        const fv = (v - j) * invN;
        const dePad = de + 1e-9;
        if (fu >= dePad && fu <= 1 - dePad && fv >= dePad && fv <= 1 - dePad) {
          const diff = fu - fv;
          if (diff > dePad) {
            const cols = this.columns;
            const h = this.h;
            const k = j * cols + i;
            const a = h[k];
            const b = h[k + n];
            const d = h[k + n * cols + n];
            out[0] = a + (b - a) * fu + (d - b) * fv;
            out[1] = (a - b) * invSpan;
            out[2] = (b - d) * invSpan;
            return;
          }
          if (diff < -dePad) {
            const cols = this.columns;
            const h = this.h;
            const k = j * cols + i;
            const a = h[k];
            const c = h[k + n * cols];
            const d = h[k + n * cols + n];
            out[0] = a + (d - c) * fu + (c - a) * fv;
            out[1] = (c - d) * invSpan;
            out[2] = (a - c) * invSpan;
            return;
          }
        }
      }
    }
    const inv2e = 0.5 / e;
    if (decks === undefined) {
      out[0] = this.bare(x, z);
      out[1] = (this.bare(x - e, z) - this.bare(x + e, z)) * inv2e;
      out[2] = (this.bare(x, z - e) - this.bare(x, z + e)) * inv2e;
    } else {
      out[0] = this.at(x, z);
      out[1] = (this.at(x - e, z) - this.at(x + e, z)) * inv2e;
      out[2] = (this.at(x, z - e) - this.at(x, z + e)) * inv2e;
    }
  }

  /** Uphill slope, smoothed for lighting */
  gradient(x: number, z: number): Spot {
    const deck = this.decks?.slope(x, z);
    if (deck) return deck;
    const e = this.step * 0.8;
    const inv2e = 1 / (2 * e);
    return [(this.at(x + e, z) - this.at(x - e, z)) * inv2e, (this.at(x, z + e) - this.at(x, z - e)) * inv2e];
  }

  /** Fast scalar gradient without array allocation */
  gradientX(x: number, z: number) {
    const deck = this.decks?.slope(x, z);
    if (deck) return deck[0];
    const e = this.step * 0.8;
    return (this.at(x + e, z) - this.at(x - e, z)) / (2 * e);
  }

  gradientZ(x: number, z: number) {
    const deck = this.decks?.slope(x, z);
    if (deck) return deck[1];
    const e = this.step * 0.8;
    return (this.at(x, z + e) - this.at(x, z - e)) / (2 * e);
  }

  /** Call `piece` for each part of a convex polygon that lies in one flat triangle of the terrain */
  cut(polygon: Spot[], piece: (p: Spot[]) => void) {
    const { x0, z0, step, invStep, columns, rows } = this;
    let lowX = Infinity, highX = -Infinity, lowZ = Infinity, highZ = -Infinity;
    for (let k = 0; k < polygon.length; k++) {
      const px = polygon[k][0], pz = polygon[k][1];
      if (px < lowX) lowX = px;
      if (px > highX) highX = px;
      if (pz < lowZ) lowZ = pz;
      if (pz > highZ) highZ = pz;
    }
    const i0 = clamp(Math.floor((lowX - x0) * invStep + 1e-6), 0, columns - 2);
    const i1 = clamp(Math.ceil((highX - x0) * invStep - 1e-6) - 1, 0, columns - 2);
    const j0 = clamp(Math.floor((lowZ - z0) * invStep + 1e-6), 0, rows - 2);
    const j1 = clamp(Math.ceil((highZ - z0) * invStep - 1e-6) - 1, 0, rows - 2);
    // Like `joins`: a flat square takes over the corners of finer ones beside it, or the sky shines through the seam
    const whole = (p: Spot[], i: number, j: number, n: number) => {
      if (n === 1) return piece(p);
      const ring: Spot[] = [];
      for (let k = 0; k < p.length; k++) {
        const a = p[k], b = p[k + 1 < p.length ? k + 1 : 0];
        ring.push(a);
        for (const axis of [0, 1] as const) {
          const from = axis ? z0 : x0, other = axis ? x0 : z0, own = axis ? j : i, cross = axis ? i : j;
          const on = (line: number) => Math.abs(a[axis] - line) < 1e-4 && Math.abs(b[axis] - line) < 1e-4;
          const low = from + own * step, high = from + (own + n) * step;
          const side = on(low) ? own - 1 : on(high) ? own + n : undefined;
          if (side === undefined) continue;
          const line = side < own ? low : high, up = b[1 - axis] > a[1 - axis];
          for (let v = 1; v < n; v++) {
            const at = cross + (up ? v : n - v), w = other + at * step;
            if ((w - a[1 - axis]) * (w - b[1 - axis]) >= -1e-4 || !(axis ? this.meets(at, side, at) : this.meets(side, at, at))) continue;
            ring.push(axis ? [w, line] : [line, w]);
          }
        }
      }
      if (ring.length === p.length) return piece(p);
      const middle: Spot = [0, 0];
      for (const q of p) { middle[0] += q[0] / p.length; middle[1] += q[1] / p.length; }
      for (let k = 0; k < ring.length; k++) piece([middle, ring[k], ring[k + 1 < ring.length ? k + 1 : 0]]);
    };
    const halves = (p: Spot[], i: number, j: number, n: number) => {
      if (p.length < 3) return;
      const c = x0 + i * step - (z0 + j * step);
      const h1 = clip(p, 1, -1, c);
      if (h1.length > 2) whole(h1, i, j, n);
      const h2 = clip(p, -1, 1, -c);
      if (h2.length > 2) whole(h2, i, j, n);
    };
    // A square of n cells whole if it is flat, or else its quarters
    const square = (p: Spot[], i: number, j: number, n: number) => {
      if (n <= this.size[(j >> 1) * this.across + (i >> 1)]) return halves(p, i, j, n);
      const m = n >> 1;
      for (let r = j; r < j + n; r += m) {
        if (r + m <= j0 || r > j1) continue;
        let line = p;
        if (r === j && r + m <= j1) line = clip(line, 0, 1, z0 + (r + m) * step);
        if (r > j && r > j0 && line.length > 2) line = clip(line, 0, -1, -(z0 + r * step));
        if (line.length < 3) continue;
        for (let c = i; c < i + n; c += m) {
          if (c + m <= i0 || c > i1) continue;
          let part = line;
          if (c === i && c + m <= i1) part = clip(part, 1, 0, x0 + (c + m) * step);
          if (c > i && c > i0 && part.length > 2) part = clip(part, -1, 0, -(x0 + c * step));
          if (part.length > 2) square(part, c, r, m);
        }
      }
    };
    for (let j = j0 & -BLOCK; j <= j1; j += BLOCK) {
      let band = polygon;
      if (j + BLOCK <= j1) band = clip(band, 0, 1, z0 + (j + BLOCK) * step);
      if (j > j0 && band.length > 2) band = clip(band, 0, -1, -(z0 + j * step));
      if (band.length < 3) continue;
      for (let i = i0 & -BLOCK; i <= i1; i += BLOCK) {
        let part = band;
        if (i + BLOCK <= i1) part = clip(part, 1, 0, x0 + (i + BLOCK) * step);
        if (i > i0 && part.length > 2) part = clip(part, -1, 0, -(x0 + i * step));
        if (part.length > 2) square(part, i, j, BLOCK);
      }
    }
  }

  /** Points along a line where the ground bends, both ends included */
  along(a: Spot, c: Spot) {
    const dx = c[0] - a[0];
    const dz = c[1] - a[1];
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (this.step * 0.5)));
    const invN = 1 / n;
    const h = new Float64Array(n + 1);
    for (let i = 0; i <= n; i++) h[i] = this.at(a[0] + dx * (i * invN), a[1] + dz * (i * invN));
    const out: Spot[] = [a];
    for (let from = 0, i = 1; i < n; i++) {
      // Keep a point only if a straight line past it would miss the ground
      let straight = true;
      const span = h[i + 1] - h[from];
      const invSpan = 1 / (i + 1 - from);
      const hFrom = h[from];
      for (let k = from + 1; k <= i; k++) {
        if (Math.abs(h[k] - hFrom - span * (k - from) * invSpan) >= 0.02) {
          straight = false;
          break;
        }
      }
      if (straight) continue;
      out.push([a[0] + dx * (i * invN), a[1] + dz * (i * invN)]);
      from = i;
    }
    out.push(c);
    return out;
  }

  /** The triangles of the terrain itself, as columns and rows of the grid */
  cells(draw: (corners: [column: number, row: number][]) => void) {
    this.forEachTriangle((a, b, c, d, e, f) => draw([[a, b], [c, d], [e, f]]));
  }

  /** Whether a corner of the grid on the side of a flat square is also one of the squares next to it. `i`, `j` is a cell across that side. */
  private meets(i: number, j: number, along: number) {
    if (i < 0 || j < 0 || i >= this.columns - 1 || j >= this.rows - 1) return false;
    return (along & (this.size[(j >> 1) * this.across + (i >> 1)] - 1)) === 0;
  }

  /** A flat square whose neighbours are finer gets their corners on the sides they share (zero-alloc) */
  private joins(i: number, j: number, n: number, draw: (i0: number, j0: number, i1: number, j1: number, i2: number, j2: number, n: number) => void) {
    // Lower-right half: (i,j) -> (i+n,j+n) -> (i+n,j), as a fan around (i,j) and then around the last corner on the east side
    let lz = j + n;
    for (let v = n - 1; v > 0; v--) {
      if (!this.meets(i + n, j + v, j + v)) continue;
      draw(i, j, i + n, lz, i + n, j + v, n);
      lz = j + v;
    }
    let lx = i + n;
    for (let u = n - 1; u >= 0; u--) {
      if (u && !this.meets(i + u, j - 1, i + u)) continue;
      draw(i + n, lz, lx, j, i + u, j, n);
      lx = i + u;
    }
    // Upper-left half, mirrored
    lx = i + n;
    for (let u = n - 1; u > 0; u--) {
      if (!this.meets(i + u, j + n, i + u)) continue;
      draw(i, j, i + u, j + n, lx, j + n, n);
      lx = i + u;
    }
    lz = j + n;
    for (let v = n - 1; v >= 0; v--) {
      if (v && !this.meets(i - 1, j + v, j + v)) continue;
      draw(lx, j + n, i, j + v, i, lz, n);
      lz = j + v;
    }
  }

  /** Zero-allocation triangle iterator: calls `draw(i0, j0, i1, j1, i2, j2, n)` */
  forEachTriangle(draw: (i0: number, j0: number, i1: number, j1: number, i2: number, j2: number, n: number) => void) {
    const cols1 = this.columns - 1;
    const rows1 = this.rows - 1;
    for (let from = 0; from < cols1; from += STRIP) {
      const to = Math.min(from + STRIP, cols1);
      for (let j = 0; j < rows1; j++) {
        const row = (j >> 1) * this.across;
        for (let i = from; i < to; i++) {
          const n = this.size[row + (i >> 1)];
          if (n > 1) {
            if (((i | j) & (n - 1)) === 0) this.joins(i, j, n, draw);
            continue;
          }
          draw(i, j, i + 1, j + 1, i + 1, j, 1);
          draw(i, j, i, j + 1, i + 1, j + 1, 1);
        }
      }
    }
  }
}

const heights = (r: Relief) => Math.floor(r.heights.length / r.columns);
