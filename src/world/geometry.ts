/** Tools for building maps: polygons, roofs and walls. Lengths in metres, points as [x, z]. */
import ClipperLib from 'clipper-lib';
import { wallThickness } from './cityFile.ts';
import type { Building } from './cityGround';
import type { Spot } from './relief';

/** A corner in clipper's whole numbers */
export interface Corner { X: number; Y: number }
export type Path = Corner[];
/** x, y, z */
export type Peak = [number, number, number];

// --- Clipper helpers. Polygons are arrays of rings; ring 0 is the outside.
const S = 1000;
const { Clipper, ClipperOffset, ClipType: CT, PolyType: PT, PolyFillType: PF, JoinType: JT, EndType: ET, PolyTree, JS } = ClipperLib;
const toC = (ring: number[][]): Path => ring.map(([x, z]) => ({ X: Math.round(x * S), Y: Math.round(z * S) }));
const fromC = (path: Path) => path.map((p): Spot => [p.X / S, p.Y / S]);
function clip(type: number, subject: Path[], other: Path[] = []): Path[] {
  const c = new Clipper();
  c.AddPaths(subject, PT.ptSubject, true);
  if (other.length) c.AddPaths(other, PT.ptClip, true);
  const out: Path[] = [];
  c.Execute(type, out, PF.pftNonZero, PF.pftNonZero);
  return Clipper.CleanPolygons(out, 0.02 * S).filter((p: Path) => p.length > 2);
}
const union = (a: Path[], b: Path[] = []) => clip(CT.ctUnion, a, b);
const minus = (a: Path[], b: Path[]) => (a.length ? clip(CT.ctDifference, a, b) : []);
const inter = (a: Path[], b: Path[]) => (a.length && b.length ? clip(CT.ctIntersection, a, b) : []);
function grow(paths: Path[], d: number, join: number = JT.jtRound) {
  const o = new ClipperOffset(3, 0.03 * S);
  o.AddPaths(paths, join, ET.etClosedPolygon);
  const out: Path[] = [];
  o.Execute(out, d * S);
  return out;
}
function thick(lines: number[][][], width: number, end: number = ET.etOpenRound) {
  const o = new ClipperOffset(2, 0.05 * S);
  o.AddPaths(lines.map(toC), JT.jtRound, end);
  const out: Path[] = [];
  o.Execute(out, (width / 2) * S);
  return out;
}
interface Island { outer: Path; holes: Path[] }
function polygons(paths: Path[]): Spot[][][] {
  const c = new Clipper();
  c.AddPaths(paths, PT.ptSubject, true);
  const tree = new PolyTree();
  c.Execute(CT.ctUnion, tree, PF.pftNonZero, PF.pftNonZero);
  return JS.PolyTreeToExPolygons(tree).map((p: Island) => [fromC(p.outer), ...p.holes.map(fromC)]).filter((p: Spot[][]) => p[0].length > 2);
}
const orient = (ring: Spot[]) => (Clipper.Orientation(toC(ring)) ? ring : [...ring].reverse());
const area = (ring: Spot[]) => Math.abs(Clipper.Area(toC(ring))) / S / S;
const open = (ring: Spot[]) => {
  const [a, b] = [ring[0], ring[ring.length - 1]];
  return Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.01 ? ring.slice(0, -1) : ring;
};
const inside = ([x, z]: number[], ring: number[][]) => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i], ring[j]];
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
};
/** Edges sorted into rows, so a point is only tested against the few edges level with it. */
const rows = new WeakMap<Path[], Map<number, number[][]>>();
const ROW = 4;
function insideAny([x, z]: number[], paths: Path[]) {
  let index = rows.get(paths);
  if (!index) {
    const made = (index = new Map<number, number[][]>());
    rows.set(paths, made);
    for (const ring of paths.map(fromC)) {
      ring.forEach((a, i) => {
        const e = [...a, ...ring[(i + 1) % ring.length]];
        for (let k = Math.floor(Math.min(e[1], e[3]) / ROW); k <= Math.floor(Math.max(e[1], e[3]) / ROW); k++) {
          if (!made.has(k)) made.set(k, []);
          made.get(k)!.push(e);
        }
      });
    }
  }
  let c = false;
  for (const [ax, az, bx, bz] of index.get(Math.floor(z / ROW)) ?? []) {
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) c = !c;
  }
  return c;
}

const num = (v?: string) => (v === undefined ? undefined : Number.parseFloat(v));
const centre = (ring: number[][]): Spot => [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
/** Largest inward offset that leaves something. */
function inradius(paths: Path[]) {
  let lo = 0;
  let hi = 40;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    if (grow(paths, -mid, JT.jtMiter).some((p) => Math.abs(Clipper.Area(p)) > 0.05 * S * S)) lo = mid;
    else hi = mid;
  }
  return lo;
}
/** To centimetres, without negative zeros */
const r2 = (v: number) => Math.round(v * 100) / 100 + 0;
/** Roof as flat-in-plan faces: rings of [x, y, z]. */
function roofFaces(p: Spot[][], y0: number, shape: string, h: number, t: Record<string, string | undefined> = {}): { faces: Peak[][][]; wall?: Spot[][]; tops?: number[][]; solid?: boolean } {
  const paths = p.map(toC);
  const outer = p[0];
  const flat = (rings: Spot[][], y: number) => [rings.map((r) => r.map(([x, z]): Peak => [x, y, z]))];
  if (h < 0.15 || shape === 'flat') return { faces: flat(p, y0) };
  // Sloped in steps: each step is the ring between one outline and the next smaller one
  const stepped = (levels: [inset: number, top: number][]) => {
    const faces: Peak[][][] = [];
    let from = paths;
    let y = y0;
    for (const [inset, top] of levels) {
      const to = grow(paths, -inset, JT.jtMiter);
      if (!to.length) break;
      const high = new Set(to.flat().map((q: Corner) => q.X + ',' + q.Y));
      const c = new Clipper();
      c.AddPaths(from, PT.ptSubject, true);
      c.AddPaths(to, PT.ptClip, true);
      const tree = new PolyTree();
      c.Execute(CT.ctDifference, tree, PF.pftNonZero, PF.pftNonZero);
      for (const q of JS.PolyTreeToExPolygons(tree)) {
        faces.push([q.outer, ...q.holes].map((r: Path) => r.map((v): Peak => [v.X / S, high.has(v.X + ',' + v.Y) ? top : y, v.Y / S])));
      }
      from = to;
      y = top;
    }
    for (const q of polygons(from)) faces.push(...flat(q, y));
    return { faces };
  };
  const [cx, cz] = centre(outer);
  if (['pyramidal', 'cone', 'spire', 'onion'].includes(shape) && p.length === 1) {
    return { faces: outer.map((a, i) => { const b = outer[(i + 1) % outer.length]; return [[[a[0], y0, a[1]], [b[0], y0, b[1]], [cx, y0 + h, cz]] as Peak[]]; }), solid: true };
  }
  if (shape === 'dome' && p.length === 1) {
    const faces: Peak[][][] = [];
    const N = 5;
    const ring = (k: number) => outer.map(([x, z]): Peak => { const a = (k / N) * Math.PI * 0.5; const c = Math.cos(a); return [cx + (x - cx) * c, y0 + h * Math.sin(a), cz + (z - cz) * c]; });
    for (let k = 0; k < N; k++) {
      const [lo, hi] = [ring(k), ring(k + 1)];
      lo.forEach((a, i) => { const j = (i + 1) % lo.length; faces.push(k === N - 1 ? [[a, lo[j], hi[i]]] : [[a, lo[j], hi[j], hi[i]]]); });
    }
    return { faces, solid: true };
  }
  if (['gabled', 'round', 'skillion', 'half-hipped'].includes(shape)) {
    // Direction along the ridge
    let dir: Spot = [1, 0];
    let longest = 0;
    outer.forEach((a, i) => {
      const b = outer[(i + 1) % outer.length];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l > longest) { longest = l; dir = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; }
    });
    const bearing = num(t['roof:direction']);
    if (bearing !== undefined && Number.isFinite(bearing)) {
      const a = (bearing * Math.PI) / 180; // downhill compass direction
      dir = [Math.cos(a), Math.sin(a)]; // perpendicular to downhill (-sin, cos)
    } else {
      const span = (d: Spot) => { const v = outer.map(([x, z]) => x * d[0] + z * d[1]); return Math.max(...v) - Math.min(...v); };
      const other: Spot = [-dir[1], dir[0]];
      if ((span(other) > span(dir)) !== (t['roof:orientation'] === 'across')) dir = other;
    }
    const off = ([x, z]: Spot) => x * -dir[1] + z * dir[0];
    const v = outer.map(off);
    const [lo, hi] = [Math.min(...v), Math.max(...v)];
    const steps = shape === 'round' ? 6 : shape === 'skillion' ? 1 : 2;
    const height = (q: Spot) => {
      const s = (off(q) - lo) / (hi - lo || 1);
      if (shape === 'skillion') return y0 + h * (Number.isFinite(bearing) ? 1 - s : s);
      const e = Math.abs(2 * s - 1);
      return y0 + h * (shape === 'round' ? Math.sqrt(Math.max(0, 1 - e * e)) : 1 - e);
    };
    const faces: Peak[][][] = [];
    const cuts: number[] = [];
    for (let k = 0; k < steps; k++) {
      const [a, b] = [lo + ((hi - lo) * k) / steps, lo + ((hi - lo) * (k + 1)) / steps];
      if (k) cuts.push(a);
      const corner = (s: number, u: number): Spot => [dir[0] * s - dir[1] * u, dir[1] * s + dir[0] * u];
      const far = 5000;
      for (const q of polygons(inter(paths, [toC(orient([corner(-far, a), corner(far, a), corner(far, b), corner(-far, b)]))]))) {
        faces.push(q.map((r) => r.map((c): Peak => [c[0], height(c), c[1]])));
      }
    }
    // Walls must follow the slope, so they need a point wherever a fold crosses them
    const wall = p.map((r) => r.flatMap((a, i) => {
      const b = r[(i + 1) % r.length];
      const [oa, ob] = [off(a), off(b)];
      const extra = cuts.filter((c) => (c - oa) * (c - ob) < -1e-6).map((c) => (c - oa) / (ob - oa)).sort((m, n) => m - n);
      return [a, ...extra.map((s): Spot => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s])];
    }));
    return { faces, wall, tops: wall.map((r) => r.map(height)) };
  }
  const inner = inradius(paths);
  if (shape === 'hipped' || shape === 'half-hipped') return stepped([[inner * 0.95, y0 + h]]);
  // Mansard and the like: steep slate, then a shallow zinc cap
  const inset = Math.min(1.5, inner * 0.45);
  return stepped([[inset, y0 + h * 0.8], [Math.min(inner * 0.9, 6), y0 + h]]);
}

/**
 * Mark each wall: 1 = shared with a neighbour, so blank and in need of no collision box, 0 = out of
 * reach, 2 and up = the car can hit it. The box must stay inside the outline, so it may be thin.
 */
function markWalls(b: Pick<Building, 'p' | 'solid'>, around: Path[], footprint: Path[]) {
  return b.p.map((flatRing, k) => {
    const ring: Spot[] = [];
    for (let i = 0; i < flatRing.length; i += 2) ring.push([flatRing[i], flatRing[i + 1]]);
    const near = insideAny(ring[0], around);
    const all = b.p.map((f) => { const q: Spot[] = []; for (let i = 0; i < f.length; i += 2) q.push([f[i], f[i + 1]]); return q; });
    const within = (q: Spot) => all.reduce((n, g) => n + (inside(q, g) ? 1 : 0), 0) % 2 === 1;
    let flags = '';
    ring.forEach((a, i) => {
      const c = ring[(i + 1) % ring.length];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (len < 0.05) { flags += '1'; return; }
      const d = [(c[0] - a[0]) / len, (c[1] - a[1]) / len];
      const mid = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
      const shared = insideAny([mid[0] + d[1] * 0.4, mid[1] - d[0] * 0.4], footprint);
      if (shared || !near || !b.solid || k > 0) { flags += shared ? '1' : '0'; return; }
      let kind = 2;
      const corner = (u: number, v: number): Spot => [a[0] + d[0] * u - d[1] * v, a[1] + d[1] * u + d[0] * v];
      const fits = (t: number) => within(corner(0.05, t)) && within(corner(len - 0.05, t));
      while (wallThickness(kind) > 0.3 && !fits(wallThickness(kind))) kind++;
      flags += kind;
    });
    return flags;
  });
}

export { CT, Clipper, ClipperOffset, ET, JS, JT, PF, PT, PolyTree, S, area, centre, clip, fromC, grow, inradius, inside, insideAny, inter, markWalls, minus, num, open, orient, polygons, r2, roofFaces, thick, toC, union };
