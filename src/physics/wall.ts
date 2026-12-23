import { Vector3 } from 'three';
import { Obstacle } from './obstacles';

type Spot = [x: number, z: number];

/** One lump, 0-based: along the wall, up, and through it */
export interface Lump { i: number; j: number; k: number }

/** How far a lump may hang over a gap, in lumps, before it drops */
const OVERHANG = 2;

/**
 * A wall that breaks up where it is hit. It is cut beforehand into lumps that hold on to their neighbours, as
 * game engines do it (NVIDIA Blast: chunks and a graph of what supports what). A lump pushed harder than it can
 * bear cracks, then comes out; whatever no longer rests on the ground follows.
 */
export class Wall extends Obstacle {
  override readonly yields = true;
  readonly cols: number;
  readonly rows: number;
  readonly layers: number;
  /** 0 = sound, 1 = gone */
  readonly harm: Float32Array;
  /** Lumps that came out since somebody last looked: which, whether knocked out rather than dropped, and by what speed */
  readonly out: { lump: Lump; hit: boolean; by: Vector3 }[] = [];
  /** Bumped whenever it looks different */
  version = 0;
  private readonly load: Float32Array;
  private readonly strain: Float32Array;
  private readonly along: Spot;
  private at = 0;
  private lively = false;

  /**
   * @param a one end, on its middle line; the wall runs from there to `b`
   * @param foot height of its foot at each end; `tall` is what stands above
   * @param strength push that breaks one lump out of a single layer, N
   */
  constructor(readonly a: Spot, readonly b: Spot, readonly thick: number, readonly foot: Spot, readonly tall: number, readonly strength: number, lump = 0.36) {
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // Its box reaches a little below ground, as those of other walls do
    const [low, high] = [Math.min(...foot) - 0.5, Math.max(...foot) + tall];
    super({ kind: 'box', half: new Vector3(thick / 2, (high - low) / 2, long / 2) }, new Vector3((a[0] + b[0]) / 2, (low + high) / 2, (a[1] + b[1]) / 2), { heading: Math.atan2(b[0] - a[0], b[1] - a[1]) });
    this.along = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
    this.cols = Math.max(1, Math.round(long / lump));
    this.rows = Math.max(1, Math.round(tall / (lump * 0.9)));
    this.layers = Math.max(1, Math.round(thick / lump));
    const n = this.cols * this.rows * this.layers;
    this.harm = new Float32Array(n);
    this.load = new Float32Array(n);
    this.strain = new Float32Array(n);
  }

  get long() {
    return this.hz * 2;
  }

  get whole() {
    return !this.version;
  }

  /** Mass of one lump, kg */
  get lumpMass() {
    return (2300 * this.long * this.tall * this.thick) / this.harm.length;
  }

  id(i: number, j: number, k: number) {
    return (j * this.cols + i) * this.layers + k;
  }

  stands(i: number, j: number, k: number) {
    return i >= 0 && j >= 0 && k >= 0 && i < this.cols && j < this.rows && k < this.layers && this.harm[this.id(i, j, k)] < 1;
  }

  /** A point inside it: u along from `a`, v up from the foot, w through from the right-hand face, all 0 to 1 */
  place(u: number, v: number, w: number, out: Vector3) {
    const { a, b, foot, along, thick } = this;
    const side = (w - 0.5) * thick;
    return out.set(a[0] + (b[0] - a[0]) * u + along[1] * side, foot[0] + (foot[1] - foot[0]) * u + v * this.tall, a[1] + (b[1] - a[1]) * u - along[0] * side);
  }

  private into(p: Vector3, centre: Vector3 | null, normal: Vector3): number {
    const { a, along, thick, long, cols, rows, layers, foot, tall } = this;
    const [dx, dz] = [p.x - a[0], p.z - a[1]];
    const w = dx * along[1] - dz * along[0] + thick / 2;
    const u = dx * along[0] + dz * along[1];
    if (w <= 0 || w >= thick || u <= 0 || u >= long) return 0;
    const v = p.y - foot[0] - (foot[1] - foot[0]) * (u / long);
    if (v >= tall || v < -0.5) return 0;
    const i = Math.min(cols - 1, Math.floor((u / long) * cols));
    const j = Math.max(0, Math.min(rows - 1, Math.floor((v / tall) * rows)));
    const k = Math.min(layers - 1, Math.floor((w / thick) * layers));
    if (!this.stands(i, j, k)) return 0;
    this.at = this.id(i, j, k);

    // The shortest way out into the open
    let best = Infinity;
    const out = (depth: number, x: number, y: number, z: number) => {
      if (depth < best) { best = depth; normal.set(x, y, z); }
    };
    // Through the face that the other thing is on
    const cw = centre ? (centre.x - a[0]) * along[1] - (centre.z - a[1]) * along[0] + thick / 2 : w;
    if (cw >= thick / 2) {
      let n = k;
      while (this.stands(i, j, n + 1)) n++;
      out(((n + 1) * thick) / layers - w, along[1], 0, -along[0]);
    }
    if (cw <= thick / 2) {
      let n = k;
      while (this.stands(i, j, n - 1)) n--;
      out(w - (n * thick) / layers, -along[1], 0, along[0]);
    }
    if (!this.stands(i, j + 1, k)) out(((j + 1) * tall) / rows - v, 0, 1, 0);
    // Out of an end only from beyond it, or walls that carry on would catch on the joint
    const cu = centre ? (centre.x - a[0]) * along[0] + (centre.z - a[1]) * along[1] : u;
    if (i === 0 ? cu < 0 : !this.stands(i - 1, j, k)) out(u - (i * long) / cols, -along[0], 0, -along[1]);
    if (i === cols - 1 ? cu > long : !this.stands(i + 1, j, k)) out(((i + 1) * long) / cols - u, along[0], 0, along[1]);
    return best;
  }

  override probe(point: Vector3, normal: Vector3) {
    return this.into(point, null, normal);
  }

  override probeCar(point: Vector3, centre: Vector3, normal: Vector3) {
    return this.into(point, centre, normal);
  }

  override probeFrom(point: Vector3, centre: Vector3, normal: Vector3) {
    return this.into(point, centre, normal);
  }

  /** Follows the probe that found this contact */
  override pushScalar(fx: number, fy: number, fz: number) {
    this.load[this.at] += Math.hypot(fx, fy, fz);
    this.lively = true;
  }

  override struck(total: number, by: Vector3, dt: number) {
    if (total > this.jolt) this.jolt = total;
    if (!this.lively) return 0;
    const { load, strain, harm, layers } = this;
    let busy = false;
    let kg = 0;
    const share = Math.min(1, dt / 0.004);
    const broke: number[] = [];
    for (let n = 0; n < load.length; n++) {
      if (!load[n] && !strain[n]) continue;
      strain[n] += (load[n] - strain[n]) * share;
      load[n] = 0;
      if (strain[n] < 50) { strain[n] = 0; continue; }
      busy = true;
      if (harm[n] >= 1) continue;
      // What stands behind a lump holds it up
      const k = n % layers;
      let backed = 0;
      for (let m = n - k; m < n - k + layers; m++) if (m !== n && harm[m] < 1) backed++;
      const over = strain[n] / (this.strength * (1 + 0.5 * backed)) - 1;
      if (over <= 0) continue;
      const before = harm[n];
      harm[n] += (0.15 + over) * (dt / 0.004);
      if (Math.floor(before * 4) !== Math.floor(harm[n] * 4)) this.version++;
      if (harm[n] >= 1) broke.push(n);
    }
    this.lively = busy;
    for (const n of broke) {
      kg += this.lumpMass;
      this.drop(n, true, by);
      const { i, j, k } = this.lump(n);
      // Cracks run into what is left around it
      for (const [x, y, z] of AROUND) if (this.stands(i + x, j + y, k + z)) {
        const m = this.id(i + x, j + y, k + z);
        harm[m] = Math.min(0.95, harm[m] + 0.3);
      }
    }
    if (broke.length) this.settle(by);
    return kg;
  }

  lump(n: number): Lump {
    const { cols, layers } = this;
    const column = Math.floor(n / layers);
    return { i: column % cols, j: Math.floor(column / cols), k: n % layers };
  }

  private drop(n: number, hit: boolean, by: Vector3) {
    this.harm[n] = 1;
    this.strain[n] = 0;
    this.version++;
    this.out.push({ lump: this.lump(n), hit, by: by.clone() });
  }

  /** Whatever has lost its footing comes down */
  private settle(by: Vector3) {
    const { harm } = this;
    const far = new Float32Array(harm.length).fill(Infinity);
    let front: number[] = [];
    for (let i = 0; i < this.cols; i++) for (let k = 0; k < this.layers; k++) if (this.stands(i, 0, k)) {
      const n = this.id(i, 0, k);
      far[n] = 0;
      front.push(n);
    }
    while (front.length) {
      const next: number[] = [];
      for (const n of front) {
        const { i, j, k } = this.lump(n);
        for (const [x, y, z] of AROUND) {
          if (!this.stands(i + x, j + y, k + z)) continue;
          const m = this.id(i + x, j + y, k + z);
          const cost = far[n] + (y > 0 ? 0 : 1);
          if (cost < far[m] && cost <= OVERHANG) { far[m] = cost; next.push(m); }
        }
      }
      front = next;
    }
    for (let n = 0; n < harm.length; n++) if (harm[n] < 1 && far[n] === Infinity) this.drop(n, false, by);
  }

  override reset() {
    super.reset();
    this.harm.fill(0);
    this.load.fill(0);
    this.strain.fill(0);
    this.out.length = 0;
    this.version = 0;
    this.lively = false;
  }
}

const AROUND: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
