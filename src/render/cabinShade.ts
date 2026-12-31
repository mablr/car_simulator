import * as THREE from 'three';

/** Side of a cell, m. Fine enough for the gap between a dashboard and a steering wheel */
const CELL = 0.03;
/** Ways to look from each spot, over the whole sphere */
const LOOKS = 48;
/** Corners closer than this that face more or less the same way share one answer, m. Further where the processor is slow. */
const [NEAR, COARSE] = [0.018, 0.034];

/** Evenly over a sphere, in a spiral */
const WAYS = Float32Array.from({ length: LOOKS * 3 }, (_, k) => {
  const i = Math.floor(k / 3), y = 1 - (2 * i + 1) / LOOKS, r = Math.sqrt(1 - y * y), a = i * 2.399963;
  return k % 3 === 0 ? Math.cos(a) * r : k % 3 === 1 ? y : Math.sin(a) * r;
});

/** The cabin as a block of cells, each full or empty */
export class Cells {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  private readonly full: Uint8Array;

  /** @param sill below this nothing but bodywork lies around the cabin, m: a look that gets out down there has found a gap in the model, not a window */
  constructor(private readonly box: THREE.Box3, private readonly sill: number, readonly cell = CELL) {
    const size = box.getSize(new THREE.Vector3());
    this.nx = Math.ceil(size.x / cell);
    this.ny = Math.ceil(size.y / cell);
    this.nz = Math.ceil(size.z / cell);
    this.full = new Uint8Array(this.nx * this.ny * this.nz);
  }

  private put(x: number, y: number, z: number) {
    const { min } = this.box, i = Math.floor((x - min.x) / this.cell), j = Math.floor((y - min.y) / this.cell), k = Math.floor((z - min.z) / this.cell);
    if (i >= 0 && j >= 0 && k >= 0 && i < this.nx && j < this.ny && k < this.nz) this.full[(k * this.ny + j) * this.nx + i] = 1;
  }

  /** Fills the cells a mesh runs through */
  add(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4) {
    const { position } = geometry.attributes, index = geometry.index;
    const n = index ? index.count : position.count;
    const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
    const step = this.cell * 0.75;
    for (let t = 0; t < n; t += 3) {
      for (let c = 0; c < 3; c++) p[c].fromBufferAttribute(position, index ? index.getX(t + c) : t + c).applyMatrix4(matrix);
      const [a, b, c] = p;
      const u = Math.max(1, Math.ceil(a.distanceTo(b) / step)), v = Math.max(1, Math.ceil(Math.max(a.distanceTo(c), b.distanceTo(c)) / step));
      for (let j = 0; j <= v; j++) {
        const f = j / v, along = Math.max(1, Math.ceil(u * (1 - f)));
        for (let i = 0; i <= along; i++) {
          const e = (i / along) * (1 - f), d = 1 - e - f;
          this.put(a.x * d + b.x * e + c.x * f, a.y * d + b.y * e + c.y * f, a.z * d + b.z * e + c.z * f);
        }
      }
    }
  }

  /** Whether a look from here gets out through a window */
  open(x: number, y: number, z: number, dx: number, dy: number, dz: number) {
    const { nx, ny, nz, cell, full, box: { min } } = this;
    let px = (x - min.x) / cell, py = (y - min.y) / cell, pz = (z - min.z) / cell;
    let i = Math.floor(px), j = Math.floor(py), k = Math.floor(pz);
    const si = dx > 0 ? 1 : -1, sj = dy > 0 ? 1 : -1, sk = dz > 0 ? 1 : -1;
    const ex = Math.abs(1 / (dx || 1e-9)), ey = Math.abs(1 / (dy || 1e-9)), ez = Math.abs(1 / (dz || 1e-9));
    px = (dx > 0 ? i + 1 - px : px - i) * ex;
    py = (dy > 0 ? j + 1 - py : py - j) * ey;
    pz = (dz > 0 ? k + 1 - pz : pz - k) * ez;
    while (i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz) {
      if (full[(k * ny + j) * nx + i]) return false;
      if (px < py && px < pz) { px += ex; i += si; } else if (py < pz) { py += ey; j += sj; } else { pz += ez; k += sk; }
    }
    return min.y + (j + 0.5) * cell > this.sill;
  }
}

/**
 * How much of the outside each corner of a mesh sees, once and for all: xyz is the mean way there, in the axes of the car,
 * w the share of the light an open sky would bring. Sheets have one side drawn for both, so of the two sides the one that
 * sees more is taken: the other lies against the body. Takes 0.1 to 0.5 s for a car on a busy processor, and a third of that
 * if it need not be fine. @returns the mean share
 */
export function bakeOpen(meshes: readonly THREE.Mesh[], cells: Cells, into: THREE.Object3D, fine = true) {
  const near = fine ? NEAR : COARSE, step = fine ? 3 : 6;
  const known = new Map<number, number>();
  const answers: number[] = [];
  const p = new THREE.Vector3(), n = new THREE.Vector3(), turn = new THREE.Matrix3();
  const back = new THREE.Matrix4().copy(into.matrixWorld).invert(), own = new THREE.Matrix4();
  let sum = 0, count = 0;
  for (const mesh of meshes) {
    const { position, normal } = mesh.geometry.attributes;
    own.multiplyMatrices(back, mesh.matrixWorld);
    turn.setFromMatrix4(own);
    const open = new Int16Array(position.count * 4);
    for (let v = 0; v < position.count; v++) {
      p.fromBufferAttribute(position, v).applyMatrix4(own);
      n.fromBufferAttribute(normal, v).applyMatrix3(turn).normalize();
      const spot = (Math.round(p.x / near) + 512) * 1048576 + (Math.round(p.y / near) + 512) * 1024 + Math.round(p.z / near) + 512;
      const key = spot * 125 + (Math.round(n.x * 2) + 2) * 25 + (Math.round(n.y * 2) + 2) * 5 + Math.round(n.z * 2) + 2;
      let at = known.get(key);
      if (at === undefined) {
        known.set(key, (at = answers.length));
        let [x0, y0, z0, w0, x1, y1, z1, w1] = [0, 0, 0, 0, 0, 0, 0, 0];
        const off = cells.cell * 1.6;
        for (let k = 0; k < LOOKS * 3; k += step) {
          const x = WAYS[k], y = WAYS[k + 1], z = WAYS[k + 2], face = x * n.x + y * n.y + z * n.z, s = face > 0 ? off : -off;
          const much = Math.abs(face);
          if (much < 0.05 || !cells.open(p.x + n.x * s, p.y + n.y * s, p.z + n.z * s, x, y, z)) continue;
          if (face > 0) { x0 += x * much; y0 += y * much; z0 += z * much; w0 += much; } else { x1 += x * much; y1 += y * much; z1 += z * much; w1 += much; }
        }
        // All of a half sphere, weighed like this, is a quarter of all looks
        const all = (4 * step) / 3 / LOOKS;
        if (w1 > w0) answers.push(x1 * all, y1 * all, z1 * all, w1 * all);
        else answers.push(x0 * all, y0 * all, z0 * all, w0 * all);
      }
      for (let c = 0; c < 4; c++) open[v * 4 + c] = Math.max(-1, Math.min(1, answers[at + c])) * 32767;
      sum += answers[at + 3];
      count++;
    }
    mesh.geometry.setAttribute('aOpen', new THREE.BufferAttribute(open, 4, true));
  }
  return count ? sum / count : 0;
}

/** A window as a flat piece: first the plane it lies in, then one for each of its sides. Whatever is in front of all of those goes through. */
export const SIDES = 6;

/** @param ring corners of a window, in order. Curved glass is laid flat. @param middle of the cabin @returns (1 + SIDES) planes, four numbers each */
export function flatWindow(ring: readonly THREE.Vector3[], middle: THREE.Vector3): number[] {
  const mean = new THREE.Vector3(), n = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
  for (const p of ring) mean.addScaledVector(p, 1 / ring.length);
  ring.forEach((p, i) => n.add(a.copy(p).sub(mean).cross(b.copy(ring[(i + 1) % ring.length]).sub(mean))));
  n.normalize();
  if (n.dot(a.copy(mean).sub(middle)) < 0) n.negate();
  // In the plane, then the outline round it with ever fewer corners: the one that costs the least goes first
  const u = new THREE.Vector3(0, 1, 0).cross(n).normalize(), v = new THREE.Vector3().crossVectors(n, u);
  let flat = ring.map((p): [number, number] => [a.copy(p).sub(mean).dot(u), a.dot(v)]);
  const cross = (o: [number, number], p: [number, number], q: [number, number]) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  flat.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const half = (list: [number, number][]) => {
    const out: [number, number][] = [];
    for (const p of list) { while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], p) <= 1e-9) out.pop(); out.push(p); }
    return out.slice(0, -1);
  };
  flat = [...half(flat), ...half([...flat].reverse())];
  while (flat.length > SIDES) {
    let [least, at] = [Infinity, 0];
    flat.forEach((p, i) => {
      const cost = Math.abs(cross(flat[(i + flat.length - 1) % flat.length], p, flat[(i + 1) % flat.length]));
      if (cost < least) [least, at] = [cost, i];
    });
    flat.splice(at, 1);
  }
  const out = [n.x, n.y, n.z, -n.dot(mean)];
  for (let i = 0; i < SIDES; i++) {
    const p = flat[i % flat.length], q = flat[(i + 1) % flat.length];
    const long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    // They run round to the left, so inside is to the left of each
    a.copy(u).multiplyScalar(-(q[1] - p[1]) / long).addScaledVector(v, (q[0] - p[0]) / long);
    b.copy(mean).addScaledVector(u, p[0]).addScaledVector(v, p[1]);
    out.push(a.x, a.y, a.z, -a.dot(b));
  }
  return out;
}
