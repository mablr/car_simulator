import type { Spot } from './relief';

/** Half the width of the track, m, how far in from there the middle of its white lines runs, and half their width */
const HALF = 6.5, LINE = 0.27, LINE_HALF = 0.075;
/** Half the width of the strip a line is drawn on, m. There is room to both sides, so that from afar it fades instead of breaking up. */
export const STRIP_HALF = 0.26;
/** The rubber reaches this far to either side of the line that is driven, marbles included, m. Its picture is as wide. */
export const RUBBER_REACH = 3.6;
/** One repeat of the pictures along the track, m */
export const LINE_TILE = 6, RUBBER_TILE = 28;

/** A closed line, looked up by the way along it */
export class Course {
  readonly length: number;
  private readonly way: Float64Array;

  constructor(private readonly line: readonly Spot[]) {
    this.way = new Float64Array(line.length + 1);
    line.forEach((a, i) => {
      const b = line[(i + 1) % line.length];
      this.way[i + 1] = this.way[i] + Math.hypot(b[0] - a[0], b[1] - a[1]);
    });
    this.length = this.way[line.length];
  }

  /** The point `s` metres on, `side` metres to the left */
  at(s: number, side = 0): Spot {
    const { way, line, length } = this;
    s = ((s % length) + length) % length;
    let [low, high] = [0, line.length - 1];
    while (low < high) {
      const m = (low + high + 1) >> 1;
      if (way[m] <= s) low = m; else high = m - 1;
    }
    const a = line[low], b = line[(low + 1) % line.length], t = (s - way[low]) / (way[low + 1] - way[low] || 1);
    const p: Spot = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (!side) return p;
    const n = this.left(s);
    return [p[0] + n[0] * side, p[1] + n[1] * side];
  }

  /** To the left at `s`, over a few metres, so that it turns with the track and not at its corners */
  left(s: number): Spot {
    const a = this.at(s - 2), b = this.at(s + 2), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
  }
}

/** The track's own line out of its street, whose end runs on past its beginning */
export function closed(street: readonly number[]): Spot[] {
  const line: Spot[] = [];
  for (let i = 0; i + 1 < street.length; i += 2) line.push([street[i], street[i + 1]]);
  const [x, z] = line[0], [u, v] = line[1], l = Math.hypot(u - x, v - z);
  for (let i = line.length - 1; i > line.length / 2; i--) {
    // The first of the points that lie behind the beginning is the last one needed
    const along = ((line[i][0] - x) * (u - x) + (line[i][1] - z) * (v - z)) / l;
    if (along < -0.5) return line.slice(0, i + 1);
  }
  return line;
}

/** Where cars drive: the least bent way round within the track. Metres to the left of its middle, `every` metres. */
export function drivenLine(course: Course, reach = HALF - 1.7) {
  const n = Math.round(course.length / 12), every = course.length / n;
  const at = Array.from({ length: n }, (_, i) => course.at(i * every)), left = at.map((_, i) => course.left(i * every));
  const off = new Float64Array(n), x = at.map((p) => p[0]), z = at.map((p) => p[1]);
  for (let round = 0; round < 900; round++) for (let i = 0; i < n; i++) {
    const [a, b, d, e] = [(i + n - 2) % n, (i + n - 1) % n, (i + 1) % n, (i + 2) % n];
    const bx = x[a] - 4 * x[b] + 6 * x[i] - 4 * x[d] + x[e], bz = z[a] - 4 * z[b] + 6 * z[i] - 4 * z[d] + z[e];
    off[i] = Math.max(-reach, Math.min(reach, off[i] - (1.6 / 6) * (bx * left[i][0] + bz * left[i][1])));
    x[i] = at[i][0] + left[i][0] * off[i];
    z[i] = at[i][1] + left[i][1] * off[i];
  }
  // How hard it bends there, 1/m
  const bend = off.map((_, i) => {
    const [a, d] = [(i + n - 1) % n, (i + 1) % n];
    return Math.hypot(x[a] - 2 * x[i] + x[d], z[a] - 2 * z[i] + z[d]) / (every * every);
  });
  const smooth = (v: Float64Array, s: number) => {
    const f = (((s / every) % n) + n) % n, i = Math.floor(f), t = f - i;
    const [a, b, c, d] = [v[(i + n - 1) % n], v[i % n], v[(i + 1) % n], v[(i + 2) % n]];
    const m = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    return Math.max(-reach, Math.min(reach, m));
  };
  // Most rubber stays where they brake, and in the bend itself
  const laid = off.map((_, i) => {
    let most = 0;
    for (let k = -1; k <= 9; k++) most = Math.max(most, bend[(i + k + n) % n] * (k > 0 ? 1 - k / 12 : 1));
    return 0.55 + 0.45 * Math.min(1, most / 0.014);
  });
  return { off: (s: number) => smooth(off, s), laid: (s: number) => Math.min(1, smooth(laid, s)) };
}

/** One piece of a strip: its corners, and where a point of it lies on the picture (across, along) */
export interface Piece { corners: [Spot, Spot, Spot, Spot]; picture: (x: number, z: number) => Spot; from: number; to: number }

function piece(course: Course, from: number, to: number, right: (s: number) => number, left: (s: number) => number, middle: (s: number) => number): Piece {
  const [c0, c1, n0, n1] = [course.at(from), course.at(to), course.left(from), course.left(to)];
  const [m0, m1] = [middle(from), middle(to)];
  const on = (c: Spot, n: Spot, o: number): Spot => [c[0] + n[0] * o, c[1] + n[1] * o];
  return {
    corners: [on(c0, n0, right(from)), on(c0, n0, left(from)), on(c1, n1, left(to)), on(c1, n1, right(to))],
    // Between its two ends, so that it is the same for the pieces on both sides of an end
    picture: (x, z) => {
      const d0 = Math.abs((x - c0[0]) * n0[1] - (z - c0[1]) * n0[0]), d1 = Math.abs((x - c1[0]) * n1[1] - (z - c1[1]) * n1[0]);
      const t = d0 / (d0 + d1 || 1), w = 1 - t;
      return [(x - c0[0] * w - c1[0] * t) * (n0[0] * w + n1[0] * t) + (z - c0[1] * w - c1[1] * t) * (n0[1] * w + n1[1] * t) - m0 * w - m1 * t, from + (to - from) * t];
    },
    from, to,
  };
}

/** Long pieces where it is straight, short ones in bends */
function* steps(course: Course, from: number, to: number, longest: number) {
  for (let s = from; s < to - 0.01;) {
    let l = Math.min(longest, to - s);
    const a = course.left(s);
    while (l > 3) {
      const b = course.left(s + l), m = course.left(s + l / 2);
      if (a[0] * b[0] + a[1] * b[1] > 0.9995 && a[0] * m[0] + a[1] * m[1] > 0.9995) break;
      l /= 2;
    }
    yield [s, s + l] as const;
    s += l;
  }
}

/** The white lines along both edges. Across the mouth of a pit lane they are dashed. */
export function edgeLines(course: Course, pits: readonly (readonly number[])[]): (Piece & { side: 1 | -1 })[] {
  const lanes = pits.flatMap((p) => {
    const line: Spot[] = [];
    for (let i = 0; i + 3 < p.length; i += 2) {
      const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]), n = Math.ceil(l / 2);
      for (let k = 0; k < n; k++) line.push([p[i] + ((p[i + 2] - p[i]) * k) / n, p[i + 1] + ((p[i + 3] - p[i + 1]) * k) / n]);
    }
    return line;
  });
  const out: (Piece & { side: 1 | -1 })[] = [];
  const DASH = 3;
  for (const side of [1, -1] as const) {
    const middle = side * (HALF - LINE), mouth = (s: number) => {
      const [x, z] = course.at(s, middle);
      return lanes.some((q) => (q[0] - x) ** 2 + (q[1] - z) ** 2 < 4.4 * 4.4);
    };
    const n = Math.floor(course.length / DASH), long = course.length / n;
    const open = Array.from({ length: n }, (_, i) => mouth((i + 0.5) * long));
    for (let i = 0; i < n;) {
      const from = i;
      while (i < n && !open[i]) i++;
      const edge = () => middle;
      for (const [a, b] of steps(course, from * long, i * long, 24)) out.push({ ...piece(course, a, b, () => middle - STRIP_HALF, () => middle + STRIP_HALF, edge), side });
      for (; i < n && open[i]; i++) if (i % 2) out.push({ ...piece(course, i * long, (i + 1) * long, () => middle - STRIP_HALF, () => middle + STRIP_HALF, edge), side });
    }
  }
  return out;
}

/** The dark band of rubber where cars drive, never past the white lines, with crumbs of it to both sides */
export function rubber(course: Course, line: ReturnType<typeof drivenLine>): Piece[] {
  const most = HALF - LINE - LINE_HALF - 0.05, out: Piece[] = [];
  for (const [a, b] of steps(course, 0, course.length, 12)) {
    out.push(piece(course, a, b, (s) => Math.max(-most, line.off(s) - RUBBER_REACH), (s) => Math.min(most, line.off(s) + RUBBER_REACH), line.off));
  }
  return out;
}
