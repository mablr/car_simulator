type HeightAt = (x: number, z: number) => number;

/** Points along each side of the square that is remembered, a power of two, and how many of them lie in a metre */
const SIDE = 64;
const FINE = 2;
/** Where the ground bends or climbs by more than this from one point to the next it is asked itself: kerbs, walls, the edges of bridges, m */
const BENT = 0.012;
const STEEP = 0.055;
const NONE = 0x7fffffff;
/** So much higher or lower than it was, it is another ground: under a bridge the road over it does not count, m */
const OTHER = 0.3;

/**
 * How high the ground is around the car, for hundreds of drops that ask in every picture within a few metres of each other.
 * To ask the ground itself means to look up bridges, kerbs, streets and hills each time; here it does so once for every half metre
 * the car passes. Points further away than the square is wide take each other's places, which only costs time.
 */
export class NearGround {
  private readonly heights = new Float64Array(SIDE * SIDE);
  private readonly xs = new Int32Array(SIDE * SIDE).fill(NONE);
  private readonly zs = new Int32Array(SIDE * SIDE);

  constructor(private readonly heightAt: HeightAt) {}

  private point(i: number, j: number) {
    const k = ((j & (SIDE - 1)) * SIDE) | (i & (SIDE - 1));
    if (this.xs[k] !== i || this.zs[k] !== j) {
      this.heights[k] = this.heightAt(i / FINE, j / FINE);
      this.xs[k] = i;
      this.zs[k] = j;
    }
    return this.heights[k];
  }

  /** Once in each step, where the car is: when it has driven under a bridge or out from there, nothing holds that was looked up before */
  follow(x: number, z: number) {
    if (!(Math.abs(this.at(x, z) - this.heightAt(x, z)) < OTHER)) this.xs.fill(NONE);
  }

  at(x: number, z: number) {
    const u = x * FINE, v = z * FINE, i = Math.floor(u), j = Math.floor(v), f = u - i, g = v - j;
    const a = this.point(i, j), b = this.point(i + 1, j), c = this.point(i, j + 1), d = this.point(i + 1, j + 1);
    // Written so that a height that is no number is asked again as well
    if (!(Math.abs(a + d - b - c) < BENT && Math.abs(b - a) < STEEP && Math.abs(c - a) < STEEP)) return this.heightAt(x, z);
    return (a + (b - a) * f) * (1 - g) + (c + (d - c) * f) * g;
  }
}
