import { Vector3 } from 'three';
import { Obstacle } from './obstacles';

type Spot = [x: number, z: number];

/** One lump, 0-based: along the wall, up, and through it */
export interface Lump { i: number; j: number; k: number }

/** How far a lump may hang over a gap, in lumps, before it drops */
const OVERHANG = 2;

// Module-level scratch buffers for zero-GC struck() / settle()
const _broke: number[] = [];
let _far = new Float32Array(256);
let _front: number[] = [];
let _next: number[] = [];

const AROUND_X = [1, -1, 0, 0, 0, 0];
const AROUND_Y = [0, 0, 1, -1, 0, 0];
const AROUND_Z = [0, 0, 0, 0, 1, -1];

/**
 * A wall that breaks up where it is hit. It is cut beforehand into lumps that hold on to their neighbours, as
 * game engines do it (NVIDIA Blast: chunks and a graph of what supports what). Every blow uses up some of what a
 * lump can take, however small: it cracks, then comes out; whatever no longer rests on the ground follows.
 */
export class Wall extends Obstacle {
  override readonly yields = true;
  readonly cols: number;
  readonly rows: number;
  readonly layers: number;
  /** 0 = sound, 1 = gone */
  readonly harm: Float32Array;
  /** Lumps that came out since somebody last looked: which, whether knocked out rather than dropped, at what speed and by how hard a blow */
  readonly out: { lump: Lump; hit: boolean; by: Vector3; kJ: number }[] = [];
  private _version = 0;
  /** @internal Optional dirty callback so Breakage avoids polling intact walls every frame */
  _onDirty: (() => void) | null = null;
  private readonly given: Float32Array;
  /** Energy of the blow it is taking, J */
  private blow = 0;
  private readonly ax: number;
  private readonly az: number;
  private readonly dxAB: number;
  private readonly dzAB: number;
  private readonly alongX: number;
  private readonly alongZ: number;
  private readonly halfThick: number;
  private readonly invLong: number;
  private readonly invTall: number;
  private readonly invThick: number;
  private readonly colStep: number;
  private readonly rowStep: number;
  private readonly layerStep: number;
  private readonly foot0: number;
  private readonly footDiff: number;
  private readonly footSlope: number;
  private at = 0;
  private lively = false;

  /**
   * @param a one end, on its middle line; the wall runs from there to `b`
   * @param foot height of its foot at each end; `tall` is what stands above
   * @param toughness energy that breaks one lump out of a single layer, J
   */
  constructor(readonly a: Spot, readonly b: Spot, readonly thick: number, readonly foot: Spot, readonly tall: number, readonly toughness: number, lump = 0.36) {
    const dxAB = b[0] - a[0];
    const dzAB = b[1] - a[1];
    const long = Math.hypot(dxAB, dzAB);
    // Its box reaches a little below ground, as those of other walls do
    const low = (foot[0] < foot[1] ? foot[0] : foot[1]) - 0.5;
    const high = (foot[0] > foot[1] ? foot[0] : foot[1]) + tall;
    super({ kind: 'box', half: new Vector3(thick / 2, (high - low) / 2, long / 2) }, new Vector3((a[0] + b[0]) / 2, (low + high) / 2, (a[1] + b[1]) / 2), { heading: Math.atan2(dxAB, dzAB) });
    const invLong = 1 / long;
    this.ax = a[0];
    this.az = a[1];
    this.dxAB = dxAB;
    this.dzAB = dzAB;
    this.alongX = dxAB * invLong;
    this.alongZ = dzAB * invLong;
    this.halfThick = thick * 0.5;
    this.invLong = invLong;
    this.invTall = 1 / tall;
    this.invThick = 1 / thick;
    this.cols = Math.max(1, Math.round(long / lump));
    this.rows = Math.max(1, Math.round(tall / (lump * 0.9)));
    this.layers = Math.max(1, Math.round(thick / lump));
    this.colStep = long / this.cols;
    this.rowStep = tall / this.rows;
    this.layerStep = thick / this.layers;
    this.foot0 = foot[0];
    this.footDiff = foot[1] - foot[0];
    this.footSlope = this.footDiff * invLong;
    const n = this.cols * this.rows * this.layers;
    this.harm = new Float32Array(n);
    this.given = new Float32Array(n);
    this.stone = high;
  }

  /** Bumped whenever it looks different */
  get version() {
    return this._version;
  }

  set version(v: number) {
    this._version = v;
    if (v !== 0 && this._onDirty !== null) this._onDirty();
  }

  get long() {
    return this.hz * 2;
  }

  get whole() {
    return !this._version;
  }

  /** Mass of one lump, kg */
  get lumpMass() {
    return (2300 * this.long * this.tall * this.thick) / this.harm.length;
  }

  id(i: number, j: number, k: number) {
    return (j * this.cols + i) * this.layers + k;
  }

  stands(i: number, j: number, k: number) {
    return i >= 0 && j >= 0 && k >= 0 && i < this.cols && j < this.rows && k < this.layers && this.harm[(j * this.cols + i) * this.layers + k] < 1;
  }

  /** A point inside it: u along from `a`, v up from the foot, w through from the right-hand face, all 0 to 1 */
  place(u: number, v: number, w: number, out: Vector3) {
    const side = (w - 0.5) * this.thick;
    return out.set(
      this.ax + this.dxAB * u + this.alongZ * side,
      this.foot0 + this.footDiff * u + v * this.tall,
      this.az + this.dzAB * u - this.alongX * side,
    );
  }

  private into(p: Vector3, centre: Vector3 | null, normal: Vector3): number {
    const dx = p.x - this.ax;
    const dz = p.z - this.az;
    const alX = this.alongX;
    const alZ = this.alongZ;
    const halfThick = this.halfThick;
    const w = dx * alZ - dz * alX + halfThick;
    const thick = this.thick;
    if (w <= 0 || w >= thick) return 0;
    const u = dx * alX + dz * alZ;
    const long = this.hz * 2;
    if (u <= 0 || u >= long) return 0;
    const v = p.y - this.foot0 - this.footSlope * u;
    const tall = this.tall;
    if (v >= tall || v < -0.5) return 0;
    const cols = this.cols;
    const rows = this.rows;
    const layers = this.layers;
    let i = Math.floor(u * this.invLong * cols);
    if (i >= cols) i = cols - 1;
    let j = Math.floor(v * this.invTall * rows);
    if (j < 0) j = 0;
    else if (j >= rows) j = rows - 1;
    let k = Math.floor(w * this.invThick * layers);
    if (k >= layers) k = layers - 1;
    const baseIdx = (j * cols + i) * layers;
    const harm = this.harm;
    if (harm[baseIdx + k] >= 1) return 0;
    this.at = baseIdx + k;

    // The shortest way out into the open (zero closure / zero array allocations)
    let best = Infinity;
    let nx = 0, ny = 0, nz = 0;
    const cw = centre !== null ? (centre.x - this.ax) * alZ - (centre.z - this.az) * alX + halfThick : w;
    if (cw >= halfThick) {
      let n = k;
      while (n + 1 < layers && harm[baseIdx + n + 1] < 1) n++;
      const d = (n + 1) * this.layerStep - w;
      if (d < best) { best = d; nx = alZ; ny = 0; nz = -alX; }
    }
    if (cw <= halfThick) {
      let n = k;
      while (n - 1 >= 0 && harm[baseIdx + n - 1] < 1) n--;
      const d = w - n * this.layerStep;
      if (d < best) { best = d; nx = -alZ; ny = 0; nz = alX; }
    }
    if (j + 1 >= rows || harm[((j + 1) * cols + i) * layers + k] >= 1) {
      const d = (j + 1) * this.rowStep - v;
      if (d < best) { best = d; nx = 0; ny = 1; nz = 0; }
    }
    // Out of an end only from beyond it, or walls that carry on would catch on the joint
    const cu = centre !== null ? (centre.x - this.ax) * alX + (centre.z - this.az) * alZ : u;
    if (i === 0 ? cu < 0 : harm[(j * cols + i - 1) * layers + k] >= 1) {
      const d = u - i * this.colStep;
      if (d < best) { best = d; nx = -alX; ny = 0; nz = -alZ; }
    }
    if (i === cols - 1 ? cu > long : harm[(j * cols + i + 1) * layers + k] >= 1) {
      const d = (i + 1) * this.colStep - u;
      if (d < best) { best = d; nx = alX; ny = 0; nz = alZ; }
    }
    if (best < Infinity) normal.set(nx, ny, nz);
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
  override take(joules: number) {
    this.given[this.at] += joules;
    this.blow += joules;
    this.lively = true;
  }

  override pushScalar() {}

  override struck(total: number, by: Vector3, dt: number) {
    if (total > this.jolt) this.jolt = total;
    this.blow *= Math.exp(-dt / 0.15);
    if (!this.lively) return 0;
    this.lively = false;
    const { given, harm, layers, cols, rows } = this;
    const len = given.length;
    let kg = 0;
    let brokeCount = 0;
    let dirty = false;
    const maxStep = dt / 0.004;
    for (let n = 0; n < len; n++) {
      const joules = given[n];
      if (!joules) continue;
      given[n] = 0;
      if (harm[n] >= 1) continue;
      // What stands behind a lump holds it up
      const k = n % layers;
      let backed = 0;
      const base = n - k;
      for (let m = base; m < base + layers; m++) if (m !== n && harm[m] < 1) backed++;
      const before = harm[n];
      // It takes a moment to come loose, however hard the blow
      const inc = joules / (this.toughness * (1 + 0.35 * backed));
      harm[n] += inc < maxStep ? inc : maxStep;
      if (Math.floor(before * 4) !== Math.floor(harm[n] * 4)) {
        this._version++;
        dirty = true;
      }
      if (harm[n] >= 1) _broke[brokeCount++] = n;
    }
    const lumpMass = brokeCount > 0 ? this.lumpMass : 0;
    for (let bi = 0; bi < brokeCount; bi++) {
      const n = _broke[bi];
      kg += lumpMass;
      this.drop(n, true, by);
      dirty = true;
      const column = (n / layers) | 0;
      const i = column % cols;
      const j = (column / cols) | 0;
      const k = n % layers;
      // Cracks run into what is left around it
      for (let a = 0; a < 6; a++) {
        const ni = i + AROUND_X[a];
        const nj = j + AROUND_Y[a];
        const nk = k + AROUND_Z[a];
        if (ni >= 0 && nj >= 0 && nk >= 0 && ni < cols && nj < rows && nk < layers) {
          const m = (nj * cols + ni) * layers + nk;
          if (harm[m] < 1) {
            const next = harm[m] + 0.2;
            harm[m] = next < 0.95 ? next : 0.95;
          }
        }
      }
    }
    if (brokeCount > 0) this.settle(by);
    if (dirty && this._onDirty !== null) this._onDirty();
    return kg;
  }

  lump(n: number): Lump {
    const { cols, layers } = this;
    const column = Math.floor(n / layers);
    return { i: column % cols, j: Math.floor(column / cols), k: n % layers };
  }

  private drop(n: number, hit: boolean, by: Vector3) {
    this.harm[n] = 1;
    this._version++;
    this.out.push({ lump: this.lump(n), hit, by: by.clone(), kJ: this.blow / 1000 });
  }

  /** Whatever has lost its footing comes down */
  private settle(by: Vector3) {
    const { harm, cols, rows, layers } = this;
    const len = harm.length;
    if (_far.length < len) _far = new Float32Array(len);
    _far.fill(Infinity, 0, len);
    const far = _far;
    let frontLen = 0;
    for (let i = 0; i < cols; i++) {
      const base = i * layers;
      for (let k = 0; k < layers; k++) {
        const n = base + k;
        if (harm[n] < 1) {
          far[n] = 0;
          _front[frontLen++] = n;
        }
      }
    }
    while (frontLen > 0) {
      let nextLen = 0;
      for (let fi = 0; fi < frontLen; fi++) {
        const n = _front[fi];
        const column = (n / layers) | 0;
        const i = column % cols;
        const j = (column / cols) | 0;
        const k = n % layers;
        const fn = far[n];
        for (let a = 0; a < 6; a++) {
          const ni = i + AROUND_X[a];
          const nj = j + AROUND_Y[a];
          const nk = k + AROUND_Z[a];
          if (ni < 0 || nj < 0 || nk < 0 || ni >= cols || nj >= rows || nk >= layers) continue;
          const m = (nj * cols + ni) * layers + nk;
          if (harm[m] >= 1) continue;
          const cost = fn + (AROUND_Y[a] > 0 ? 0 : 1);
          if (cost < far[m] && cost <= OVERHANG) {
            far[m] = cost;
            _next[nextLen++] = m;
          }
        }
      }
      const tmp = _front;
      _front = _next;
      _next = tmp;
      frontLen = nextLen;
    }
    for (let n = 0; n < len; n++) if (harm[n] < 1 && far[n] === Infinity) this.drop(n, false, by);
  }

  override reset() {
    super.reset();
    this.harm.fill(0);
    this.given.fill(0);
    this.blow = 0;
    this.out.length = 0;
    this._version = 0;
    this.lively = false;
  }
}
