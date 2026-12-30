import * as THREE from 'three';

export type Point = [number, number];

/** Smooth, non-overshooting curve through (z, value) points sorted by z. */
export function curve(points: Point[]) {
  const n = points.length;
  const slope = points.map((_, i) => {
    if (i === 0 || i === n - 1) return 0;
    const a = (points[i][1] - points[i - 1][1]) / (points[i][0] - points[i - 1][0]);
    const b = (points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0]);
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return (z: number) => {
    if (z <= points[0][0]) return points[0][1];
    for (let i = 1; i < n; i++) {
      if (z <= points[i][0]) {
        const [z0, y0] = points[i - 1];
        const [z1, y1] = points[i];
        const h = z1 - z0;
        const t = (z - z0) / h;
        const t2 = t * t;
        const t3 = t2 * t;
        return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * h * slope[i - 1] + (3 * t2 - 2 * t3) * y1 + (t3 - t2) * h * slope[i];
      }
    }
    return points[n - 1][1];
  };
}

export const range = (a: number, b: number, n: number) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);

/**
 * Skin a mirrored half-section (sill to centreline) along Z, with closed ends.
 * `bow(x, z)` bends the skin along the car, which gives nose and tail their plan shape.
 * @param across steps from side to side on the closed ends
 */
export function loft(zs: number[], section: (z: number) => Point[], bow: (x: number, z: number) => number, across = 28) {
  const half = section(zs[0]).length;
  const cols = half * 2 - 1;
  const pos: number[] = [];
  const faces: number[] = [];
  const put = (x: number, y: number, z: number) => pos.push(x, y, z + bow(x, z)) / 3 - 1;
  for (const z of zs) {
    const s = section(z);
    for (let v = 0; v < cols; v++) {
      const [x, y] = v < half ? s[v] : s[cols - 1 - v];
      put(v < half ? x : -x, y, z);
    }
  }
  for (let i = 0; i < zs.length - 1; i++) {
    for (let v = 0; v < cols - 1; v++) {
      const a = i * cols + v;
      faces.push(a, a + 1, a + cols, a + 1, a + cols + 1, a + cols);
    }
  }
  // Ends: rows straight across from one side to the other, sharing the rim so it shades smoothly
  for (const [ring, front] of [[0, false], [zs.length - 1, true]] as const) {
    const z = zs[ring];
    const s = section(z);
    const rows = s.map(([x, y], v) =>
      range(0, across, across).map((k) => {
        if (k === 0 || v === half - 1) return ring * cols + v;
        if (k === across) return ring * cols + cols - 1 - v;
        return put(x * (1 - (2 * k) / across), y, z);
      }),
    );
    for (let v = 0; v < half - 1; v++) {
      for (let k = 0; k < across; k++) {
        const [a, b, c, d] = [rows[v][k], rows[v][k + 1], rows[v + 1][k], rows[v + 1][k + 1]];
        if (front) faces.push(a, c, b, b, c, d);
        else faces.push(a, b, c, b, d, c);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(faces);
  geo.computeVertexNormals();
  return geo;
}

export type View = 'front' | 'rear' | 'left' | 'right' | 'top';

const CELL = 0.06;
const STRIDE = 9;
const key = (a: number, b: number) => Math.floor(a / CELL) * 4096 + Math.floor(b / CELL);

/**
 * Lays details onto finished skins, as seen from one side: windows, lamps, lettering, panel gaps.
 * Coordinates are (x, y) from the front and rear, (z, y) from the sides, (x, z) from above.
 */
export class Projector {
  private readonly bins = new Map<number, number[]>();
  /** Per vertex: position in the view (two numbers and the height towards the viewer), position, normal */
  private readonly seen: number[] = [];
  private readonly corners: number[] = [];
  private readonly sign: number;

  constructor(skins: THREE.BufferGeometry[], readonly view: View) {
    // Which axes run across, up and towards the viewer
    const [a, b, h, towards] = { front: [0, 1, 2, 1], rear: [0, 1, 2, -1], left: [2, 1, 0, 1], right: [2, 1, 0, -1], top: [0, 2, 1, 1] }[view];
    this.sign = { front: 1, rear: -1, left: -1, right: 1, top: -1 }[view];
    const { seen, corners, bins } = this;
    for (const g of skins) {
      const base = seen.length / STRIDE;
      const position = g.attributes.position.array;
      const normal = g.attributes.normal.array;
      for (let i = 0; i < position.length; i += 3) {
        seen.push(position[i + a], position[i + b], position[i + h] * towards, position[i], position[i + 1], position[i + 2], normal[i], normal[i + 1], normal[i + 2]);
      }
      const index = g.index!.array;
      for (let i = 0; i < index.length; i += 3) {
        const [p, q, r] = [base + index[i], base + index[i + 1], base + index[i + 2]];
        const id = corners.push(p * STRIDE, q * STRIDE, r * STRIDE) - 3;
        const cells = (k: number) => {
          const [u, v, w] = [seen[p * STRIDE + k], seen[q * STRIDE + k], seen[r * STRIDE + k]];
          return [Math.floor(Math.min(u, v, w) / CELL), Math.floor(Math.max(u, v, w) / CELL)];
        };
        const [a0, a1] = cells(0);
        const [b0, b1] = cells(1);
        for (let m = a0; m <= a1; m++) {
          for (let n = b0; n <= b1; n++) {
            const bin = bins.get(m * 4096 + n);
            if (bin) bin.push(id);
            else bins.set(m * 4096 + n, [id]);
          }
        }
      }
    }
  }

  /** The outermost skin at a point of the view, or undefined beside the car */
  at(a: number, b: number) {
    const bin = this.bins.get(key(a, b));
    if (!bin) return undefined;
    const { seen, corners } = this;
    let bestQ = -1;
    let bestR = 0;
    let bestS = 0;
    let bestU = 0;
    let bestV = 0;
    let bestW = 0;
    let height = -Infinity;
    for (let i = 0; i < bin.length; i++) {
      const id = bin[i];
      const q = corners[id];
      const r = corners[id + 1];
      const s = corners[id + 2];
      const qa = seen[q];
      const qb = seen[q + 1];
      const ra = seen[r];
      const rb = seen[r + 1];
      const sa = seen[s];
      const sb = seen[s + 1];
      const area = (ra - qa) * (sb - qb) - (sa - qa) * (rb - qb);
      if (Math.abs(area) < 1e-12) continue;
      const invArea = 1 / area;
      const v = ((a - qa) * (sb - qb) - (sa - qa) * (b - qb)) * invArea;
      const w = ((ra - qa) * (b - qb) - (a - qa) * (rb - qb)) * invArea;
      const u = 1 - v - w;
      if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
      const h = u * seen[q + 2] + v * seen[r + 2] + w * seen[s + 2];
      if (h <= height) continue;
      height = h;
      bestQ = q;
      bestR = r;
      bestS = s;
      bestU = u;
      bestV = v;
      bestW = w;
    }
    if (bestQ < 0) return undefined;
    const p = new THREE.Vector3(
      bestU * seen[bestQ + 3] + bestV * seen[bestR + 3] + bestW * seen[bestS + 3],
      bestU * seen[bestQ + 4] + bestV * seen[bestR + 4] + bestW * seen[bestS + 4],
      bestU * seen[bestQ + 5] + bestV * seen[bestR + 5] + bestW * seen[bestS + 5],
    );
    const n = new THREE.Vector3(
      bestU * seen[bestQ + 6] + bestV * seen[bestR + 6] + bestW * seen[bestS + 6],
      bestU * seen[bestQ + 7] + bestV * seen[bestR + 7] + bestW * seen[bestS + 7],
      bestU * seen[bestQ + 8] + bestV * seen[bestR + 8] + bestW * seen[bestS + 8],
    ).normalize();
    return { p, n };
  }

  /** Rows of view points become a sheet lying `lift` metres above the skin. */
  private sheet(rows: Point[][], lift: number, uv?: (i: number, j: number) => Point) {
    const pos: number[] = [];
    const nor: number[] = [];
    const tex: number[] = [];
    const index: number[] = [];
    const ids = rows.map((row, i) =>
      row.map(([a, b], j) => {
        const hit = this.at(a, b);
        if (!hit) return -1;
        hit.p.addScaledVector(hit.n, lift);
        pos.push(...hit.p.toArray());
        nor.push(...hit.n.toArray());
        tex.push(...(uv?.(i, j) ?? [0, 0]));
        return pos.length / 3 - 1;
      }),
    );
    for (let i = 0; i < rows.length - 1; i++) {
      for (let j = 0; j < rows[i].length - 1; j++) {
        const quad: [number, number][] = [[i, j], [i, j + 1], [i + 1, j], [i + 1, j + 1]];
        for (const tri of [[0, 1, 2], [1, 3, 2]]) {
          const c = tri.map((k) => quad[k]);
          const k = c.map(([r, s]) => ids[r][s]);
          if (k.includes(-1)) continue;
          const [p, q, r] = c.map(([m, n]) => rows[m][n]);
          const area = (q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1]);
          if (Math.abs(area) < 1e-12) continue;
          index.push(...(area * this.sign > 0 ? k : [k[0], k[2], k[1]]));
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(tex, 2));
    g.setIndex(index);
    return g;
  }

  /** A filled outline. `round` runs a smooth curve through the points. Texture: from the middle out, and around. */
  patch(outline: Point[], lift = 0.004, { round = true, rings = 5, steps = 56 } = {}) {
    const pts = outline.map(([a, b]) => new THREE.Vector3(a, b, 0));
    const line = round
      ? new THREE.CatmullRomCurve3(pts, true, 'centripetal')
      : pts.reduce((path, p, i) => (path.add(new THREE.LineCurve3(p, pts[(i + 1) % pts.length])), path), new THREE.CurvePath<THREE.Vector3>());
    const rim = range(0, 1, steps).map((t) => line.getPointAt(Math.min(t, 1)));
    const c = rim.slice(1).reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(steps);
    return this.sheet(range(0, 1, rings).map((k) => rim.map((p): Point => [c.x + (p.x - c.x) * k, c.y + (p.y - c.y) * k])), lift, (i, j) => [i / rings, j / steps]);
  }

  /** Ring or disc: `inner` 0 fills it. Angles in radians leave gaps. */
  ring(a: number, b: number, outer: number, inner = 0, lift = 0.006, from = 0, to = Math.PI * 2) {
    return this.sheet(range(inner, outer, 3).map((r) => range(from, to, 36).map((t): Point => [a + Math.cos(t) * r, b + Math.sin(t) * r])), lift);
  }

  /** A line of constant width. Its u says how far to the side of the middle, m */
  ribbon(points: Point[], width: number, lift = 0.003, round = false) {
    const p3 = points.map(([a, b]) => new THREE.Vector3(a, b, 0));
    let line = p3;
    if (round) line = new THREE.CatmullRomCurve3(p3).getSpacedPoints(points.length * 10);
    else line = p3.flatMap((p, i) => (i ? range(0, 1, 8).slice(1).map((t) => p3[i - 1].clone().lerp(p, t)) : [p]));
    const edge = (side: number) =>
      line.map((p, i): Point => {
        const d = line[Math.min(i + 1, line.length - 1)].clone().sub(line[Math.max(i - 1, 0)]).normalize();
        return [p.x - d.y * width * side, p.y + d.x * width * side];
      });
    return this.sheet([edge(-0.5), edge(0.5)], lift, (i) => [(i - 0.5) * width, 0]);
  }

  /** A rectangle carrying a picture the right way round for this view */
  label(a: number, b: number, width: number, height: number, lift = 0.005) {
    const flip = this.view === 'front' || this.view === 'right' ? 1 : -1;
    return this.sheet(
      range(0, 1, 6).map((v) => range(0, 1, 24).map((u): Point => [a + (u - 0.5) * width * flip, b + (v - 0.5) * height])),
      lift,
      (i, j) => [j / 24, i / 6],
    );
  }
}

/**
 * Even out the normals along the mesh, but not across an edge: lacquer shows the slightest unevenness as a kink in what
 * it mirrors, and shapes with rings at uneven distances have plenty of those.
 */
export function smoothNormals<T extends THREE.BufferGeometry>(geometry: T, rounds = 6): T {
  const { index, attributes: { position, normal } } = geometry;
  const from = index!.array, { count } = position;
  // Points in the same place count as one
  const known = new Map<string, number>(), one = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const key = `${Math.round(position.getX(i) * 1e4)},${Math.round(position.getY(i) * 1e4)},${Math.round(position.getZ(i) * 1e4)}`;
    if (!known.has(key)) known.set(key, i);
    one[i] = known.get(key)!;
  }
  let now = Float32Array.from(normal.array as Float32Array);
  for (let round = 0; round < rounds; round++) {
    const next = now.slice();
    for (let t = 0; t < from.length; t += 3) for (let k = 0; k < 3; k++) {
      const a = one[from[t + k]] * 3, b = one[from[t + ((k + 1) % 3)]] * 3;
      if (now[a] * now[b] + now[a + 1] * now[b + 1] + now[a + 2] * now[b + 2] < 0.93) continue;
      for (let c = 0; c < 3; c++) {
        next[a + c] += now[b + c] * 0.5;
        next[b + c] += now[a + c] * 0.5;
      }
    }
    for (let i = 0; i < next.length; i += 3) {
      const l = Math.hypot(next[i], next[i + 1], next[i + 2]) || 1;
      for (let c = 0; c < 3; c++) next[i + c] /= l;
    }
    now = next;
  }
  for (let i = 0; i < count; i++) {
    const a = one[i] * 3;
    // Two sheets of a crease keep apart
    if (now[a] * normal.getX(i) + now[a + 1] * normal.getY(i) + now[a + 2] * normal.getZ(i) > 0.8) normal.setXYZ(i, now[a], now[a + 1], now[a + 2]);
  }
  return geometry;
}
