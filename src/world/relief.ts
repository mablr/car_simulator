import { clamp } from '../physics/util';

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
  const out: Spot[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const [p, q] = [polygon[i], polygon[(i + 1) % polygon.length]];
    const [dp, dq] = [a * p[0] + b * p[1] - c, a * q[0] + b * q[1] - c];
    if (dp <= 1e-9) out.push(p);
    if ((dp < -1e-9 && dq > 1e-9) || (dp > 1e-9 && dq < -1e-9)) {
      const t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/**
 * Hills. The surface is made of flat triangles, and everything drawn on it is cut along their
 * edges, so the wheels touch exactly what is seen.
 */
export class Terrain {
  readonly rows: number;
  private readonly even: Uint8Array;
  private readonly across: number;

  /** `beyond` takes over outside the grid */
  constructor(readonly relief: Relief, private readonly beyond?: Terrain) {
    const { columns, heights: h } = relief;
    this.rows = heights(relief);
    this.across = Math.ceil((columns - 1) / BLOCK);
    const down = Math.ceil((this.rows - 1) / BLOCK);
    this.even = new Uint8Array(this.across * down);
    for (let r = 0; r < down; r++) {
      for (let c = 0; c < this.across; c++) {
        const [i, j] = [c * BLOCK, r * BLOCK];
        if (i + BLOCK >= columns || j + BLOCK >= this.rows) continue;
        const at = (u: number, v: number) => h[(j + v) * columns + i + u];
        let even = true;
        for (let v = 0; v <= BLOCK && even; v++) {
          for (let u = 0; u <= BLOCK && even; u++) even = Math.abs(at(u, v) - slope(at(0, 0), at(BLOCK, 0), at(0, BLOCK), at(BLOCK, BLOCK), u / BLOCK, v / BLOCK)) < 0.011;
        }
        this.even[r * this.across + c] = even ? 1 : 0;
      }
    }
  }

  isEven(column: number, row: number) {
    return this.even[Math.floor(row / BLOCK) * this.across + Math.floor(column / BLOCK)] === 1;
  }

  covers(x: number, z: number) {
    const { x0, z0, step, columns } = this.relief;
    return x >= x0 && z >= z0 && x <= x0 + (columns - 1) * step && z <= z0 + (this.rows - 1) * step;
  }

  at(x: number, z: number): number {
    if (this.beyond && !this.covers(x, z)) return this.beyond.at(x, z);
    const { x0, z0, step, columns, heights: h } = this.relief;
    const u = clamp((x - x0) / step, 0, columns - 1.000001);
    const v = clamp((z - z0) / step, 0, this.rows - 1.000001);
    let [i, j, n] = [Math.floor(u), Math.floor(v), 1];
    if (this.isEven(i, j)) [i, j, n] = [i - (i % BLOCK), j - (j % BLOCK), BLOCK];
    const k = j * columns + i;
    return slope(h[k], h[k + n], h[k + n * columns], h[k + n * columns + n], (u - i) / n, (v - j) / n);
  }

  /** Uphill slope, smoothed for lighting */
  gradient(x: number, z: number): Spot {
    const e = this.relief.step * 0.8;
    return [(this.at(x + e, z) - this.at(x - e, z)) / (2 * e), (this.at(x, z + e) - this.at(x, z - e)) / (2 * e)];
  }

  /** Call `piece` for each part of a convex polygon that lies in one flat triangle of the terrain */
  cut(polygon: Spot[], piece: (p: Spot[]) => void) {
    const { x0, z0, step, columns } = this.relief;
    const range = (axis: 0 | 1, last: number) => {
      let [low, high] = [Infinity, -Infinity];
      for (const p of polygon) [low, high] = [Math.min(low, p[axis]), Math.max(high, p[axis])];
      const from = axis ? z0 : x0;
      return [clamp(Math.floor((low - from) / step + 1e-6), 0, last), clamp(Math.ceil((high - from) / step - 1e-6) - 1, 0, last)];
    };
    const [i0, i1] = range(0, columns - 2);
    const [j0, j1] = range(1, this.rows - 2);
    const halves = (p: Spot[], i: number, j: number) => {
      if (p.length < 3) return;
      const c = x0 + i * step - (z0 + j * step);
      for (const s of [1, -1]) {
        const half = clip(p, s, -s, s * c);
        if (half.length > 2) piece(half);
      }
    };
    for (let j = j0; j <= j1; ) {
      // A row of blocks at a time, then the cells of the blocks that need it
      const down = Math.min(BLOCK - (j % BLOCK), j1 - j + 1);
      const band = clip(clip(polygon, 0, 1, j + down > j1 ? Infinity : z0 + (j + down) * step), 0, -1, j === j0 ? Infinity : -(z0 + j * step));
      for (let i = i0; i <= i1; ) {
        const wide = Math.min(BLOCK - (i % BLOCK), i1 - i + 1);
        const part = band.length > 2 ? clip(clip(band, 1, 0, i + wide > i1 ? Infinity : x0 + (i + wide) * step), -1, 0, i === i0 ? Infinity : -(x0 + i * step)) : [];
        if (part.length > 2) {
          if (this.isEven(i, j)) halves(part, i - (i % BLOCK), j - (j % BLOCK));
          else {
            for (let r = j; r < j + down; r++) {
              const line = clip(clip(part, 0, 1, r === j1 ? Infinity : z0 + (r + 1) * step), 0, -1, r === j0 ? Infinity : -(z0 + r * step));
              if (line.length < 3) continue;
              for (let c = i; c < i + wide; c++) {
                halves(clip(clip(line, 1, 0, c === i1 ? Infinity : x0 + (c + 1) * step), -1, 0, c === i0 ? Infinity : -(x0 + c * step)), c, r);
              }
            }
          }
        }
        i += wide;
      }
      j += down;
    }
  }

  /** Points along a line where the ground bends, both ends included */
  along(a: Spot, c: Spot) {
    const n = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / (this.relief.step / 2)));
    const at = (i: number): Spot => [a[0] + ((c[0] - a[0]) * i) / n, a[1] + ((c[1] - a[1]) * i) / n];
    const h = Array.from({ length: n + 1 }, (_, i) => this.at(...at(i)));
    const out = [a];
    for (let from = 0, i = 1; i < n; i++) {
      // Keep a point only if a straight line past it would miss the ground
      let straight = true;
      for (let k = from + 1; k <= i && straight; k++) straight = Math.abs(h[k] - h[from] - ((h[i + 1] - h[from]) * (k - from)) / (i + 1 - from)) < 0.02;
      if (straight) continue;
      out.push(at(i));
      from = i;
    }
    out.push(c);
    return out;
  }

  /** The triangles of the terrain itself, as columns and rows of the grid */
  cells(draw: (corners: [column: number, row: number][]) => void) {
    for (let j = 0; j < this.rows - 1; j++) {
      for (let i = 0; i < this.relief.columns - 1; i++) {
        const even = this.isEven(i, j);
        if (even && (i % BLOCK || j % BLOCK)) continue;
        const n = even ? BLOCK : 1;
        draw([[i, j], [i + n, j + n], [i + n, j]]);
        draw([[i, j], [i, j + n], [i + n, j + n]]);
      }
    }
  }
}

const heights = (r: Relief) => Math.floor(r.heights.length / r.columns);

/** Height in a cell split along the diagonal from its first corner to its last */
function slope(a: number, b: number, c: number, d: number, u: number, v: number) {
  return u >= v ? a + (b - a) * u + (d - b) * v : a + (d - c) * u + (c - a) * v;
}
