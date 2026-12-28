/** One kerb beside a track: a line along its edge, and how far it reaches from there to its side, m */
export interface KerbRun { points: readonly (readonly [number, number])[]; side: 1 | -1; width: number }

/** Across a kerb: where, as a share of its width, and how high above the ground, m. It is drawn with the last corner hidden in the turf. */
export const KERB_PROFILE = [[0, 0.038], [0.18, 0.095], [0.85, 0.075], [1, -0.055]] as const;
export const kerbWidth = (k: { width: number }) => Math.max(0.65, Math.min(2.6, k.width || 1.15));

const CELL = 4;
/** Rises over this much on the track's side, m */
const LIP = 0.25;
/** Ridges across that shake the car: how high, half, and how far apart, m */
const RIDGE = 0.006;
const EVERY = 0.42;

/** The kerbs of a race track as the wheels feel them. Away from them a look costs next to nothing. */
export class Kerbs {
  private readonly x0: number;
  private readonly z0: number;
  private readonly columns: number;
  private readonly lines: number;
  /** For each cell which pieces reach into it: they start at one offset and end at the next */
  private readonly from: Int32Array;
  private readonly list: Int32Array;
  /** Of each piece: start, direction, length, width with the side as its sign, and way along the kerb so far */
  private readonly pieces: Float64Array;

  constructor(runs: readonly KerbRun[]) {
    const all: number[] = [];
    let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const run of runs) {
      let along = 0;
      const width = kerbWidth(run);
      for (let i = 1; i < run.points.length; i++) {
        const [[ax, az], [bx, bz]] = [run.points[i - 1], run.points[i]];
        const l = Math.hypot(bx - ax, bz - az);
        if (l < 0.05) continue;
        all.push(ax, az, (bx - ax) / l, (bz - az) / l, l, width * (run.side >= 0 ? 1 : -1), along);
        along += l;
        x0 = Math.min(x0, ax - 3, bx - 3); x1 = Math.max(x1, ax + 3, bx + 3);
        z0 = Math.min(z0, az - 3, bz - 3); z1 = Math.max(z1, az + 3, bz + 3);
      }
    }
    this.pieces = Float64Array.from(all);
    [this.x0, this.z0] = [x0, z0];
    this.columns = all.length ? Math.ceil((x1 - x0) / CELL) : 0;
    this.lines = all.length ? Math.ceil((z1 - z0) / CELL) : 0;
    const cells: number[][] = [];
    for (let p = 0; p < all.length / 7; p++) {
      const [x, z, dx, dz, l, w] = all.slice(p * 7, p * 7 + 6);
      const r = Math.abs(w) + LIP;
      const [a, b] = [[x, x + dx * l], [z, z + dz * l]].map((e) => [Math.min(...e) - r, Math.max(...e) + r]);
      for (let j = Math.floor((b[0] - z0) / CELL); j <= Math.floor((b[1] - z0) / CELL); j++) {
        for (let i = Math.floor((a[0] - x0) / CELL); i <= Math.floor((a[1] - x0) / CELL); i++) (cells[j * this.columns + i] ??= []).push(p);
      }
    }
    this.from = new Int32Array(this.columns * this.lines + 1);
    const list: number[] = [];
    for (let i = 0; i < this.columns * this.lines; i++) {
      list.push(...(cells[i] ?? []));
      this.from[i + 1] = list.length;
    }
    this.list = Int32Array.from(list);
  }

  /** Height above the ground, m; zero beside them */
  at(x: number, z: number): number {
    const i = Math.floor((x - this.x0) / CELL);
    const j = Math.floor((z - this.z0) / CELL);
    if (i < 0 || j < 0 || i >= this.columns || j >= this.lines) return 0;
    const cell = j * this.columns + i;
    const to = this.from[cell + 1];
    let high = 0;
    const p = this.pieces;
    for (let k = this.from[cell]; k < to; k++) {
      const n = this.list[k] * 7;
      const px = x - p[n], pz = z - p[n + 1];
      const dx = p[n + 2], dz = p[n + 3], w = p[n + 5];
      let u = px * dx + pz * dz;
      const wide = w < 0 ? -w : w;
      // Round the outside of a bend the pieces leave wedges between them: their ends reach round
      const past = u < 0 ? -u : u > p[n + 4] ? u - p[n + 4] : 0;
      if (past > wide) continue;
      let v = (px * dz - pz * dx) * (w < 0 ? -1 : 1);
      if (past > 0) {
        if (v <= 0) continue;
        v = Math.sqrt(v * v + past * past);
        u = u < 0 ? 0 : p[n + 4];
      }
      if (v <= -LIP || v >= wide) continue;
      const h = across(v, wide) + (v > 0.18 * wide && v < 0.85 * wide ? RIDGE * Math.sin(((p[n + 6] + u) * 2 * Math.PI) / EVERY) : 0);
      if (h > high) high = h;
    }
    return high;
  }
}

function across(v: number, wide: number) {
  if (v < 0) return KERB_PROFILE[0][1] * (1 + v / LIP);
  const s = v / wide;
  for (let k = 1; k < KERB_PROFILE.length; k++) {
    const [s1, h1] = KERB_PROFILE[k];
    if (s > s1) continue;
    const [s0, h0] = KERB_PROFILE[k - 1];
    return h0 + ((h1 - h0) * (s - s0)) / (s1 - s0);
  }
  return 0;
}
