import { stream } from '../random';

/**
 * Unevenness of roads as ISO 8608 describes it: the power spectrum of the height along any line falls with the square
 * of the spatial frequency, Gd(n) = Gd(n0) (n / n0)^-2 with n0 = 0.1 waves per metre. Class A, a very good road, has
 * Gd(n0) = 16e-6 m³; every class further has four times that, so twice the height.
 *
 * Two sheets of random waves repeat every 20 and 164 m and are turned against each other, so what the car drives over
 * never does. They leave out what a tyre does not feel: it bridges gaps much shorter than its footprint (Zegelaar,
 * The Dynamic Response of Tyres to Brake Torque Variations and Road Unevennesses, 1998).
 */
const SIZE = 256;
const MASK = SIZE - 1;
/** Numbers in a row of a sheet: three for each point */
const ROW = SIZE * 3;
/** Gd(n0) n0² of class A, m */
const CLASS_A = 16e-6 * 0.01;
/** Length of a footprint, m */
const FOOTPRINT = 0.14;

/** Level of a road by its ISO class, as a multiple of the height of class A */
export const ISO = { A: 1, B: 2, C: 4, D: 8, E: 16 } as const;

/** Radix-2 transform of `n` complex numbers in place, `step` apart */
function fft(re: Float64Array, im: Float64Array, from: number, step: number, n: number) {
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const a = from + i * step, b = from + j * step;
      const r = re[a], m = im[a];
      re[a] = re[b]; im[a] = im[b]; re[b] = r; im[b] = m;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, turn = (2 * Math.PI) / len;
    for (let k = 0; k < half; k++) {
      const c = Math.cos(turn * k), s = Math.sin(turn * k);
      for (let i = k; i < n; i += len) {
        const a = from + i * step, b = a + half * step;
        const r = re[b] * c - im[b] * s, m = re[b] * s + im[b] * c;
        re[b] = re[a] - r; im[b] = im[a] - m;
        re[a] += r; im[a] += m;
      }
    }
  }
}

/** Height, and its slope along both sides, in turn for each point of a sheet `side` metres wide holding waves of `longest` to `shortest` metres */
function sheet(seed: string, side: number, longest: number, shortest: number) {
  const next = stream(seed);
  const parts: Float64Array[] = [];
  for (let k = 0; k < 6; k++) parts.push(new Float64Array(SIZE * SIZE));
  const [hr, hi, xr, xi, zr, zi] = parts;
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
    const kx = c < SIZE / 2 ? c : c - SIZE, kz = r < SIZE / 2 ? r : r - SIZE;
    const phase = 2 * Math.PI * next(), luck = Math.sqrt(-2 * Math.log(1 - next()));
    const n = Math.hypot(kx, kz) / side;
    if (n < 1 / longest || n >= 1 / shortest) continue;
    // In the plane the density falls with the cube, so that along a line it falls with the square
    const density = CLASS_A / 4 / (n * n * n);
    // What is left of a wave averaged over the footprint
    const u = Math.PI * n * FOOTPRINT;
    const seen = Math.exp((-u * u) / 6);
    // The real part of a sum of random waves: each of the two halves carries half the power
    const a = Math.sqrt(density) / side * luck * seen;
    const i = r * SIZE + c, re = a * Math.cos(phase), im = a * Math.sin(phase);
    const wx = (2 * Math.PI * kx) / side, wz = (2 * Math.PI * kz) / side;
    hr[i] = re; hi[i] = im;
    xr[i] = -wx * im; xi[i] = wx * re;
    zr[i] = -wz * im; zi[i] = wz * re;
  }
  const out = new Float32Array(SIZE * SIZE * 3);
  for (let k = 0; k < 3; k++) {
    const re = parts[k * 2], im = parts[k * 2 + 1];
    for (let r = 0; r < SIZE; r++) fft(re, im, r * SIZE, 1, SIZE);
    for (let c = 0; c < SIZE; c++) fft(re, im, c, SIZE, SIZE);
    for (let i = 0; i < SIZE * SIZE; i++) out[i * 3 + k] = re[i];
  }
  return out;
}

/** Waves of 0.3 to 1.6 m, and of 1.6 to 25 m. Longer ones are hills, which the map knows. */
const FINE_CELL = 0.08, COARSE_CELL = 0.64;
let sheets: { fine: Float32Array; coarse: Float32Array } | undefined;
const TURN = 0.6180339887, COS = Math.cos(TURN), SIN = Math.sin(TURN);

/** What a tyre feels of a class A road at a point: [0] = height, m, [1], [2] = slope along x and z. Multiply by the class. */
export function roughnessAt(x: number, z: number, out: Float64Array) {
  sheets ??= { fine: sheet('fine unevenness', SIZE * FINE_CELL, 1.6, 0.3), coarse: sheet('coarse unevenness', SIZE * COARSE_CELL, 25, 1.6) };
  // Asked seventy times per picture, so both sheets are read here and not by a function of their own: that saves a quarter
  const { coarse, fine } = sheets;
  let u = x * (1 / COARSE_CELL), v = z * (1 / COARSE_CELL);
  let c = Math.floor(u), r = Math.floor(v), f = u - c, g = v - r;
  let c0 = (c & MASK) * 3, c1 = ((c + 1) & MASK) * 3, r0 = (r & MASK) * ROW, r1 = ((r + 1) & MASK) * ROW;
  let a = r0 + c0, b = r0 + c1, d = r1 + c0, e = r1 + c1;
  let we = f * g, wb = f - we, wd = g - we, wa = 1 - f - wd;
  const height = coarse[a] * wa + coarse[b] * wb + coarse[d] * wd + coarse[e] * we;
  const slopeX = coarse[a + 1] * wa + coarse[b + 1] * wb + coarse[d + 1] * wd + coarse[e + 1] * we;
  const slopeZ = coarse[a + 2] * wa + coarse[b + 2] * wb + coarse[d + 2] * wd + coarse[e + 2] * we;
  // The fine one is turned
  u = (x * COS + z * SIN) * (1 / FINE_CELL);
  v = (z * COS - x * SIN) * (1 / FINE_CELL);
  c = Math.floor(u);
  r = Math.floor(v);
  f = u - c;
  g = v - r;
  c0 = (c & MASK) * 3;
  c1 = ((c + 1) & MASK) * 3;
  r0 = (r & MASK) * ROW;
  r1 = ((r + 1) & MASK) * ROW;
  a = r0 + c0;
  b = r0 + c1;
  d = r1 + c0;
  e = r1 + c1;
  we = f * g;
  wb = f - we;
  wd = g - we;
  wa = 1 - f - wd;
  const along = fine[a + 1] * wa + fine[b + 1] * wb + fine[d + 1] * wd + fine[e + 1] * we;
  const across = fine[a + 2] * wa + fine[b + 2] * wb + fine[d + 2] * wd + fine[e + 2] * we;
  out[0] = height + fine[a] * wa + fine[b] * wb + fine[d] * wd + fine[e] * we;
  out[1] = slopeX + along * COS - across * SIN;
  out[2] = slopeZ + along * SIN + across * COS;
}
