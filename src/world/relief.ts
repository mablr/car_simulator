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

/** Cells to a block. Level or evenly sloping blocks are drawn with two triangles instead of 32. */
const BLOCK = 4;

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
  private readonly even: Uint8Array;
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
    this.across = Math.ceil((columns - 1) / BLOCK);
    const down = Math.ceil((this.rows - 1) / BLOCK);
    this.even = new Uint8Array(this.across * down);
    const invBlock = 1 / BLOCK;
    for (let r = 0; r < down; r++) {
      const j = r * BLOCK;
      if (j + BLOCK >= this.rows) continue;
      for (let c = 0; c < this.across; c++) {
        const i = c * BLOCK;
        if (i + BLOCK >= columns) continue;
        const k00 = j * columns + i;
        const h00 = h[k00];
        const h10 = h[k00 + BLOCK];
        const h01 = h[k00 + BLOCK * columns];
        const h11 = h[k00 + BLOCK * columns + BLOCK];
        let even = true;
        for (let v = 0; v <= BLOCK && even; v++) {
          const vf = v * invBlock;
          const rowBase = (j + v) * columns + i;
          for (let u = 0; u <= BLOCK; u++) {
            const uf = u * invBlock;
            const s = uf >= vf ? h00 + (h10 - h00) * uf + (h11 - h10) * vf : h00 + (h11 - h01) * uf + (h01 - h00) * vf;
            if (Math.abs(h[rowBase + u] - s) >= 0.035) {
              even = false;
              break;
            }
          }
        }
        this.even[r * this.across + c] = even ? 1 : 0;
      }
    }
    // Finer blocks beside an even one meet it exactly, or the sky shines through the joint
    for (let r = 0; r < down; r++) for (let c = 0; c < this.across; c++) {
      if (!this.even[r * this.across + c]) continue;
      const [i, j] = [c * BLOCK, r * BLOCK];
      const k = j * columns + i;
      const [h00, h10, h01, h11] = [h[k], h[k + BLOCK], h[k + BLOCK * columns], h[k + BLOCK * columns + BLOCK]];
      for (let n = 1; n < BLOCK; n++) {
        const t = n * invBlock;
        h[k + n] = h00 + (h10 - h00) * t;
        h[k + BLOCK * columns + n] = h01 + (h11 - h01) * t;
        h[k + n * columns] = h00 + (h01 - h00) * t;
        h[k + n * columns + BLOCK] = h10 + (h11 - h10) * t;
      }
    }
  }

  isEven(column: number, row: number) {
    return this.even[(row >> 2) * this.across + (column >> 2)] === 1;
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
    let n = 1;
    let invN = 1;
    if (this.even[(j >> 2) * this.across + (i >> 2)] === 1) {
      i &= ~3;
      j &= ~3;
      n = 4;
      invN = 0.25;
    }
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
        let n = 1;
        let invN = 1;
        let de = de1;
        let invSpan = invStep;
        if (this.even[(j >> 2) * this.across + (i >> 2)] === 1) {
          i &= ~3;
          j &= ~3;
          n = 4;
          invN = 0.25;
          de = de1 * 0.25;
          invSpan = invStep * 0.25;
        }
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
    const halves = (p: Spot[], i: number, j: number) => {
      if (p.length < 3) return;
      const c = x0 + i * step - (z0 + j * step);
      const h1 = clip(p, 1, -1, c);
      if (h1.length > 2) piece(h1);
      const h2 = clip(p, -1, 1, -c);
      if (h2.length > 2) piece(h2);
    };
    for (let j = j0; j <= j1; ) {
      // A row of blocks at a time, then the cells of the blocks that need it
      const down = Math.min(BLOCK - (j & 3), j1 - j + 1);
      let band = polygon;
      if (j + down <= j1) band = clip(band, 0, 1, z0 + (j + down) * step);
      if (j > j0 && band.length > 2) band = clip(band, 0, -1, -(z0 + j * step));
      if (band.length > 2) {
        const jBlock = j & ~3;
        const jEvenRow = (j >> 2) * this.across;
        for (let i = i0; i <= i1; ) {
          const wide = Math.min(BLOCK - (i & 3), i1 - i + 1);
          let part = band;
          if (i + wide <= i1) part = clip(part, 1, 0, x0 + (i + wide) * step);
          if (i > i0 && part.length > 2) part = clip(part, -1, 0, -(x0 + i * step));
          if (part.length > 2) {
            if (this.even[jEvenRow + (i >> 2)] === 1) halves(part, i & ~3, jBlock);
            else {
              for (let r = j; r < j + down; r++) {
                let line = part;
                if (r < j1) line = clip(line, 0, 1, z0 + (r + 1) * step);
                if (r > j0 && line.length > 2) line = clip(line, 0, -1, -(z0 + r * step));
                if (line.length < 3) continue;
                for (let c = i; c < i + wide; c++) {
                  let cellPoly = line;
                  if (c < i1) cellPoly = clip(cellPoly, 1, 0, x0 + (c + 1) * step);
                  if (c > i0 && cellPoly.length > 2) cellPoly = clip(cellPoly, -1, 0, -(x0 + c * step));
                  halves(cellPoly, c, r);
                }
              }
            }
          }
          i += wide;
        }
      }
      j += down;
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
    const cols1 = this.columns - 1;
    const rows1 = this.rows - 1;
    for (let j = 0; j < rows1; j++) {
      const evenRow = (j >> 2) * this.across;
      const jMod = j & 3;
      for (let i = 0; i < cols1; i++) {
        const even = this.even[evenRow + (i >> 2)] === 1;
        if (even && (i & 3 || jMod)) continue;
        const n = even ? BLOCK : 1;
        draw([[i, j], [i + n, j + n], [i + n, j]]);
        draw([[i, j], [i, j + n], [i + n, j + n]]);
      }
    }
  }

  /** An even block with finer neighbours gets their corners on the sides they share (zero-alloc) */
  private joins(i: number, j: number, draw: (i0: number, j0: number, i1: number, j1: number, i2: number, j2: number, n: number) => void) {
    const c = i >> 2;
    const r = j >> 2;
    const across = this.across;
    const maxRow = this.rows - 1;
    const even = this.even;
    const east = c + 1 < across && r * BLOCK < maxRow && !even[r * across + (c + 1)];
    const south = r > 0 && c < across && (r - 1) * BLOCK < maxRow && !even[(r - 1) * across + c];
    const west = c > 0 && r * BLOCK < maxRow && !even[r * across + (c - 1)];
    const north = (r + 1) * BLOCK < maxRow && c < across && !even[(r + 1) * across + c];
    if (!east && !south && !west && !north) return false;
    // Lower-right half: (i,j) -> (i+4,j+4) -> (i+4,j)
    let lx = i + 4, lz = j + 4;
    if (east) {
      for (let v = 3; v > 0; v--) {
        const nz = j + v;
        draw(i, j, lx, lz, i + 4, nz, BLOCK);
        lx = i + 4; lz = nz;
      }
    }
    if (!south) {
      draw(i, j, lx, lz, i + 4, j, BLOCK);
    } else {
      let fx = i + 4;
      for (let u = 3; u >= 0; u--) {
        const nx = i + u;
        draw(lx, lz, fx, j, nx, j, BLOCK);
        fx = nx;
      }
    }
    // Upper-left half: (i,j) -> (i,j+4) -> (i+4,j+4) (mirrored & reversed winding)
    lx = i + 4; lz = j + 4;
    if (north) {
      for (let v = 3; v > 0; v--) {
        const nx = i + v;
        draw(i, j, nx, j + 4, lx, lz, BLOCK);
        lx = nx; lz = j + 4;
      }
    }
    if (!west) {
      draw(i, j, i, j + 4, lx, lz, BLOCK);
    } else {
      let fz = j + 4;
      for (let u = 3; u >= 0; u--) {
        const nz = j + u;
        draw(lx, lz, i, nz, i, fz, BLOCK);
        fz = nz;
      }
    }
    return true;
  }

  /** Zero-allocation triangle iterator: calls `draw(i0, j0, i1, j1, i2, j2, n)` */
  forEachTriangle(draw: (i0: number, j0: number, i1: number, j1: number, i2: number, j2: number, n: number) => void) {
    const cols1 = this.columns - 1;
    const rows1 = this.rows - 1;
    for (let j = 0; j < rows1; j++) {
      const evenRow = (j >> 2) * this.across;
      const jMod = j & 3;
      for (let i = 0; i < cols1; i++) {
        const even = this.even[evenRow + (i >> 2)] === 1;
        if (even && ((i & 3) !== 0 || jMod !== 0)) continue;
        const n = even ? BLOCK : 1;
        if (!even || !this.joins(i, j, draw)) {
          draw(i, j, i + n, j + n, i + n, j, n);
          draw(i, j, i, j + n, i + n, j + n, n);
        }
      }
    }
  }
}

const heights = (r: Relief) => Math.floor(r.heights.length / r.columns);
