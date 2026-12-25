/** Side of one clump of dice, m */
const CLUMP = 0.028;
const OUTSIDE = 0, HELD = 1, GONE = 2;

const inRing = (a: number, b: number, ring: ArrayLike<number>) => {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > b !== ring[j + 1] > b && a < ((ring[j] - ring[i]) * (b - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) inside = !inside;
  }
  return inside;
};

/** Middle distance between two flakes, m: dice come out of the frame still hanging together in pieces of about this size */
const FLAKE = 0.095;

/**
 * A pane of tempered glass. The crack that breaks it runs through all of it in a millisecond and leaves dice of
 * about a centimetre, but these stay wedged against each other in the frame. Once that gives, there is no stopping:
 * within a second the whole pane comes down in flakes, from where it was hit outwards. Only a few teeth stay behind.
 */
export class Tempered {
  readonly cols: number;
  readonly rows: number;
  /** Per clump: 0 outside the frame, 1 still there, 2 fallen out */
  readonly cells: Uint8Array;
  /** Per clump: the flake it falls with */
  readonly flake: Uint8Array;
  /** Lower corner and size of the grid, in the pane's own plane, m */
  readonly box: readonly [u: number, v: number, wide: number, tall: number];
  /** Cracked all over, whether or not anything has dropped yet */
  broken = false;
  /** Clumps that have come loose in the last call; only the first `fallenCount` count */
  readonly fallen: Uint16Array;
  fallenCount = 0;
  /** Clumps still to come down. Without them only teeth along the frame remain. */
  left = 0;
  private readonly rim: Uint8Array;
  private readonly tooth: Uint8Array;
  private readonly seeds: [u: number, v: number][] = [];
  /** When each flake lets go, s after the first */
  private readonly due: Float32Array;
  /** Seconds since the first flake let go; before that, below zero */
  private clock = 0;

  /** @param ring outline of the pane, u and v in turn. @param speed at which the collapse runs through it, m/s */
  constructor(ring: ArrayLike<number>, private readonly speed = 2, private readonly random: () => number = Math.random) {
    let [u0, v0, u1, v1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < ring.length; i += 2) {
      u0 = Math.min(u0, ring[i]);
      u1 = Math.max(u1, ring[i]);
      v0 = Math.min(v0, ring[i + 1]);
      v1 = Math.max(v1, ring[i + 1]);
    }
    this.box = [u0, v0, u1 - u0, v1 - v0];
    const cols = (this.cols = Math.max(3, Math.round((u1 - u0) / CLUMP)));
    const rows = (this.rows = Math.max(3, Math.round((v1 - v0) / CLUMP)));
    const n = cols * rows;
    this.cells = new Uint8Array(n);
    this.rim = new Uint8Array(n);
    this.tooth = new Uint8Array(n);
    this.flake = new Uint8Array(n);
    this.fallen = new Uint16Array(n);
    for (let i = 0; i < n; i++) this.cells[i] = inRing(this.u(i), this.v(i), ring) ? HELD : OUTSIDE;
    for (let i = 0; i < n; i++) {
      const c = i % cols;
      if (this.cells[i] && (c === 0 || c === cols - 1 || i < cols || i >= n - cols || !this.cells[i - 1] || !this.cells[i + 1] || !this.cells[i - cols] || !this.cells[i + cols])) this.rim[i] = 1;
    }
    // Uneven patches. A byte holds their number, which is enough for any car window.
    const step = Math.max(FLAKE, Math.sqrt((this.box[2] * this.box[3]) / 200));
    for (let v = v0 + step / 2; v < v1 + step / 2; v += step) {
      for (let u = u0 + step / 2; u < u1 + step / 2; u += step) this.seeds.push([u + (random() - 0.5) * step * 0.9, v + (random() - 0.5) * step * 0.9]);
    }
    this.due = new Float32Array(this.seeds.length);
    for (let i = 0; i < n; i++) {
      let best = Infinity;
      this.seeds.forEach(([u, v], f) => {
        const d = Math.hypot(this.u(i) - u, this.v(i) - v) + random() * 0.012;
        if (d < best) [best, this.flake[i]] = [d, f];
      });
    }
  }

  u(i: number) {
    return this.box[0] + (((i % this.cols) + 0.5) / this.cols) * this.box[2];
  }

  v(i: number) {
    return this.box[1] + ((Math.floor(i / this.cols) + 0.5) / this.rows) * this.box[3];
  }

  /** @param force 1 only just breaks it, 10 blows it out of its frame */
  shatter(u: number, v: number, force: number) {
    if (this.broken) return;
    this.broken = true;
    const { cells, rim, tooth, random } = this;
    this.left = 0;
    for (let i = 0; i < cells.length; i++) {
      tooth[i] = rim[i] && random() < (force > 5 ? 0.12 : 0.35) ? 1 : 0;
      if (cells[i] === HELD && !tooth[i]) this.left++;
    }
    // Hit hard, it is gone at once; otherwise it hangs together for a moment, longest when only the frame gave way
    this.clock = force < 2 ? -0.3 - 0.9 * random() : force < 3 ? -0.15 * random() : 0;
    const quick = this.speed * Math.max(1, force * 0.7);
    this.seeds.forEach(([a, b], f) => {
      const far = Math.max(0, Math.hypot(a - u, b - v) - 0.03 * force);
      // What lies above slides after what it stood on
      this.due[f] = (far + 0.35 * Math.max(0, b - v)) / quick + 0.07 * random();
    });
    this.release();
  }

  /** @param shake how hard the car is being shaken, g */
  step(dt: number, shake: number) {
    this.fallenCount = 0;
    if (!this.broken || (!this.left && shake < 2)) return;
    this.clock += this.clock < 0 ? dt * (1 + 4 * shake) : dt;
    if (this.left) this.release();
    else for (let i = 0; i < this.cells.length; i++) if (this.cells[i] === HELD && this.random() < 0.3 * dt * shake) this.drop(i);
  }

  reset() {
    this.broken = false;
    this.fallenCount = this.left = 0;
    for (let i = 0; i < this.cells.length; i++) if (this.cells[i] === GONE) this.cells[i] = HELD;
  }

  private release() {
    this.fallenCount = 0;
    if (this.clock < 0) return;
    for (let i = 0; i < this.cells.length; i++) {
      if (this.cells[i] !== HELD || this.tooth[i] || this.due[this.flake[i]] > this.clock) continue;
      this.drop(i);
      this.left--;
    }
  }

  private drop(i: number) {
    this.cells[i] = GONE;
    this.fallen[this.fallenCount++] = i;
  }
}
