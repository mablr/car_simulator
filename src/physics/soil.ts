import type { SoilKind } from './ground';
import { clamp, lerp } from './util';

/**
 * Soft ground, after Bekker and Wong (J. Y. Wong, Theory of Ground Vehicles, 4th ed., ch. 2).
 *
 * A wheel sinks until the ground carries it: p = (kc / b + kphi) z^n. Pressing the rut costs work, which the car feels as
 * resistance. The ground can only be pushed back as hard as it can be sheared (Mohr-Coulomb), and only once it has been
 * sheared some way (Janosi and Hanamoto). A slipping wheel digs itself in, and the next wheel finds a firmer track.
 */
interface Soil {
  /** Exponent of sinkage, stiffness, N/m^(n+1) and N/m^(n+2) */
  n: number;
  kc: number;
  kphi: number;
  /** Cohesion, Pa, tangent of the angle of friction, shear travel, m */
  c: number;
  tan: number;
  k: number;
  /** How much of the slip sinkage of bare soil it shows */
  dig: number;
}
const tan = (degrees: number) => Math.tan((degrees * Math.PI) / 180);

/** Dry and soaked */
const SOILS: Record<SoilKind, readonly [Soil, Soil]> = {
  // Clayey soil of Wong's table 2.3 (38 % water), its roots making it stiffer the drier it is: estimated
  turf: [
    { n: 0.5, kc: 13.2e3, kphi: 6e6, c: 10e3, tan: tan(29), k: 0.01, dig: 0.3 },
    { n: 0.5, kc: 13.2e3, kphi: 2.6e6, c: 6e3, tan: tan(21), k: 0.016, dig: 0.3 },
  ],
  // Dry sand of the same table, made half as stiff again for the pebbles of a gravel trap, and with their angle of friction, some 38
  // degrees where sand has 30: with less a car on two driven wheels never gets off a beach. Water does not change them. They roll back
  // into the hole; it also means that a car left standing in it can crawl out, where a real one waits for the crane.
  sand: [
    { n: 1.1, kc: 0.99e3, kphi: 2.2e6, c: 1.04e3, tan: tan(38), k: 0.015, dig: 0.2 },
    { n: 1.1, kc: 0.99e3, kphi: 2.2e6, c: 1.04e3, tan: tan(38), k: 0.015, dig: 0.2 },
  ],
  // A road of earth and gravel, rolled firm: a few millimetres lie loose, a centimetre once soaked. Estimated.
  track: [
    { n: 0.8, kc: 0, kphi: 100e6, c: 0, tan: tan(36), k: 0.02, dig: 1 },
    { n: 0.8, kc: 0, kphi: 25e6, c: 3e3, tan: tan(30), k: 0.02, dig: 1 },
  ],
};
/** Weight of the ground, N/m³ */
const WEIGHT = 17000;
/** Of the layer a slipping tread shears off, what actually takes to the air */
const TORN = 0.22;
/** Of the radius of a wheel, how deep it can stand */
const DEEPEST = 0.4;

const CELL = 0.125;
const COLUMNS = 512;

/** How deep the ground has been pressed, in a square of 64 m that goes with the car. Older ruts are forgotten when their place is needed. */
export class Ruts {
  private readonly depth = new Float32Array(COLUMNS * COLUMNS);
  /** Which square of the world a cell stands for at the moment */
  private readonly whose = new Int32Array(COLUMNS * COLUMNS).fill(0x7fffffff);

  /** Depth at a point, m */
  at(x: number, z: number) {
    const c = Math.floor(x / CELL), r = Math.floor(z / CELL);
    const i = (r & (COLUMNS - 1)) * COLUMNS + (c & (COLUMNS - 1));
    return this.whose[i] === (((c >> 9) << 16) | ((r >> 9) & 0xffff)) ? this.depth[i] : 0;
  }

  /** Five points in a row, along x, z from one end to the other. Neighbours often share a cell. */
  pressAcross(x: number, z: number, alongX: number, alongZ: number, depth: number) {
    let was = NaN, wasR = NaN;
    for (let o = -0.5; o <= 0.5; o += 0.25) {
      const px = x + alongX * o, pz = z + alongZ * o, c = Math.floor(px / CELL), r = Math.floor(pz / CELL);
      if (c === was && r === wasR) continue;
      was = c; wasR = r;
      this.press(px, pz, depth);
    }
  }

  press(x: number, z: number, depth: number) {
    const c = Math.floor(x / CELL), r = Math.floor(z / CELL);
    const i = (r & (COLUMNS - 1)) * COLUMNS + (c & (COLUMNS - 1));
    const key = ((c >> 9) << 16) | ((r >> 9) & 0xffff);
    if (this.whose[i] !== key) {
      this.whose[i] = key;
      this.depth[i] = depth;
    } else if (depth > this.depth[i]) this.depth[i] = depth;
  }
}

/** Slots of the packed numbers `SoilWheel.tread` reads, as passing them one by one would box them */
export const enum At { load, along, across, spin, wet, width, radius, pressure, dt, x, z, aheadX, aheadZ, slots }

/** The ground under one wheel */
export class SoilWheel {
  /** How deep the wheel stands in it, m */
  sink = 0;
  /** Force along the wheel, N, from pressing the rut and pushing ground ahead of a dragged wheel; and across it */
  along = 0;
  across = 0;
  /** Most the ground can be sheared with at this slip, N, and once fully sheared; 0 = as much as the tyre can use */
  hold = 0;
  most = 0;
  /** Ground thrown up, m³/s */
  thrown = 0;

  /** What follows from the ground, its wetness and the tyre alone. Powers are dear, and the ground is seldom another than a millisecond ago. */
  private kind?: SoilKind;
  private readonly same = new Float64Array(3).fill(NaN);
  private stiff = 0;
  private flat = 0;
  /** Up to here the wheel is as good as rigid */
  private firm = 0;
  private passive = 0;

  private know(kind: SoilKind, wet: number, b: number, pressure: number, n: number, grip: number) {
    const { same } = this;
    if (kind === this.kind && same[0] === wet && same[1] === b && same[2] === pressure) return;
    this.kind = kind;
    same[0] = wet; same[1] = b; same[2] = pressure;
    const [dry, soaked] = SOILS[kind];
    this.stiff = (dry.kc / b + dry.kphi) ** (1 - wet) * (soaked.kc / b + soaked.kphi) ** wet;
    this.flat = (pressure / this.stiff) ** (1 / n);
    this.firm = this.flat ** ((2 * n + 1) / 2) * (1 + 1e-9);
    const s = Math.sin(Math.atan(grip));
    this.passive = (1 + s) / (1 - s);
  }

  private readonly rut = new Float64Array(3);

  /** `before ** e`: for a few steps in a row the wheel follows the same bit of a rut */
  private stood(before: number, e: number) {
    const { rut } = this;
    if (!(before > 0)) return 0;
    if (rut[0] !== before || rut[1] !== e) { rut[0] = before; rut[1] = e; rut[2] = before ** e; }
    return rut[2];
  }

  clear() {
    this.sink = 0;
    this.release();
  }

  /** On firm ground: nothing pushes or flies any more. The depth is left to whoever drives the wheel out. */
  release() {
    this.along = this.across = this.hold = this.most = this.thrown = 0;
  }

  tread(kind: SoilKind, ruts: Ruts, p: Float64Array) {
    const load = p[At.load], along = p[At.along], across = p[At.across], dt = p[At.dt];
    this.along = this.across = this.hold = this.most = this.thrown = 0;
    if (!(load > 0)) return;
    const [dry, soaked] = SOILS[kind];
    const wet = p[At.wet], b = p[At.width], r = p[At.radius];
    const n = lerp(dry.n, soaked.n, wet);
    const c = lerp(dry.c, soaked.c, wet), grip = lerp(dry.tan, soaked.tan, wet), k = lerp(dry.k, soaked.k, wet);

    this.know(kind, wet, b, p[At.pressure], n, grip);
    const { stiff, flat, passive } = this;

    const rolling = p[At.spin] * r;
    const slide = Math.sqrt((rolling - along) ** 2 + across * across);
    const speed = Math.sqrt(along * along + across * across);
    const slip = clamp(slide / Math.max(speed, Math.abs(rolling), 0.3), 0, 1);
    const dig = slip * lerp(dry.dig, soaked.dig, wet);

    // Rigid wheel, unless the ground is so firm that the tyre goes flat instead
    const pressing = (3 * load) / (b * (3 - n) * stiff * Math.sqrt(2 * r));
    const stands = pressing > this.firm ? flat : Math.min(pressing ** (2 / (2 * n + 1)), flat);
    // Slip digs deeper: Lyasko, Slip sinkage effect in soil-vehicle mechanics, J. Terramechanics 47 (2010)
    const fresh = (stands * (1 + dig)) / (1 - 0.5 * dig);
    const way = along < 0 ? -1 : 1;
    const ax = p[At.aheadX], az = p[At.aheadZ];
    // The track of whoever went before, a little ahead of this wheel's own
    const fx = p[At.x] + ax * way * 0.24, fz = p[At.z] + az * way * 0.24;
    const before = 0.5 * (ruts.at(fx + (az * b) / 4, fz - (ax * b) / 4) + ruts.at(fx - (az * b) / 4, fz + (ax * b) / 4));
    // Every pass adds less: z = z1 N^(1/3) (Abebe et al., Soil and Tillage Research 14, 1989). Past a certain
    // depth the sides cave in, or a car going round in its own track would end up under the ground.
    const aim = Math.min(before > 0 ? Math.cbrt(before * before * before + fresh * fresh * fresh) : fresh, DEEPEST * r);
    const patch = Math.sqrt(2 * r * this.sink) + 0.1;
    this.sink += (aim - this.sink) * (1 - Math.exp(-((speed + slide) * dt) / patch - dt / 0.25));
    const z = this.sink;

    // Work done on the ground per metre
    const e = n + 1;
    const pressed = before < z ? Math.max(0, ((b * stiff) / e) * (z ** e - this.stood(before, e))) : 0;
    // Passive earth pressure on whatever is pushed through it (Rankine), sideways on the wheel's length, lengthways if it drags
    const wall = 0.5 * WEIGHT * z * z * passive + 2 * c * z * Math.sqrt(passive);
    const dragged = clamp((Math.abs(along) - Math.abs(rolling)) / Math.max(Math.abs(along), 0.5), 0, 1);
    this.along = -(pressed * clamp(along / 0.3, -1, 1) + wall * b * dragged * clamp(along / 0.3, -1, 1));
    this.across = -wall * patch * clamp(across / 0.6, -1, 1);

    if (kind !== 'track') {
      // On a firm road the tyre's own grip on gravel already says it
      this.most = b * patch * c + load * grip;
      const m = (slip * patch) / k;
      const sheared = m > 1e-3 ? 1 - (1 - Math.exp(-m)) / m : m / 2;
      // At a crawl the ground has all the time it needs
      const crawl = clamp(1.5 - speed, 0, 1);
      this.hold = Math.max(this.most * lerp(sheared, 1, crawl), 0.02 * load);
    }
    // Slip tears the ground up; a rolling tread only carries a little of it along
    this.thrown = b * Math.min(z, 0.03) * (TORN * slide + 0.012 * speed);

    const bx = p[At.x] - ax * way * 0.1, bz = p[At.z] - az * way * 0.1;
    ruts.pressAcross(bx, bz, az * b, -ax * b, z);
  }
}
