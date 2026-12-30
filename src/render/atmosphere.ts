/**
 * The air as it really scatters light, after S. Hillaire, "A Scalable and Production Ready Sky and Atmosphere Rendering
 * Technique" (EGSR 2020): molecules, dust and ozone in shells around the earth, a table of how much light gets through,
 * and one for all the light that is scattered more than once. Everything the hour changes comes out of the same air: the
 * colour of the sun, of the sky, of the shade, of the haze and of the clouds.
 *
 * It is worked out here and not on the graphics card: the answer depends on nothing but the height of the sun, so a dozen
 * small pictures of the sky, made once and mixed, do for every hour. No float target is needed, and tests can look at it.
 */

/** Dots of a picture of the sky: from the sun round to its opposite, and from the horizon up */
export const VIEW_W = 32, VIEW_H = 40;

/** Radii of ground and top of the air, km */
const GROUND = 6360, TOP = 6460;
/** The eye, km above the sea */
const EYE = 0.2;
/** Light taken per km at the sea: molecules, dust (a clear summer day; blue suffers more), and ozone far up */
const RAYLEIGH = [5.802e-3, 13.558e-3, 33.1e-3], DUST = [5.2e-3, 6.6e-3, 8.4e-3], DUST_LOST = [5.6e-3, 7.3e-3, 9.8e-3], OZONE = [0.65e-3, 1.881e-3, 0.085e-3];
/** What the ground gives back */
const ALBEDO = 0.22;
/** How far dust scatters forwards */
export const DUST_G = 0.8;

const { PI, abs, cos, exp, max, min, sin, sqrt } = Math;
const clamp01 = (v: number) => max(0, min(1, v));

/** Distance to a shell of radius `R` from radius `r`, looking up by the sine `mu`; -1 without a hit */
function toShell(r: number, mu: number, R: number) {
  const under = r * r * (mu * mu - 1) + R * R;
  if (under < 0) return -1;
  const s = sqrt(under), near = -r * mu - s;
  return near > 0 ? near : -r * mu + s;
}

// How much light gets through from a height along a direction to space, by the layout of Bruneton
const T_W = 64, T_H = 24, HORIZON = sqrt(TOP * TOP - GROUND * GROUND);
let through: Float32Array | undefined;
// All light scattered more than once, for the height of a spot and that of the sun
const M_N = 16;
let many: Float32Array | undefined;

/** Reads three colours between the dots of a table */
function read(table: Float32Array, w: number, h: number, u: number, v: number, out: number[]) {
  const x = clamp01(u) * (w - 1), y = clamp01(v) * (h - 1), i = min(x | 0, w - 2), j = min(y | 0, h - 2), a = x - i, b = y - j;
  const at = (j * w + i) * 3, up = at + w * 3;
  const p = (1 - a) * (1 - b), q = a * (1 - b), r = (1 - a) * b, s = a * b;
  for (let c = 0; c < 3; c++) out[c] = table[at + c] * p + table[at + 3 + c] * q + table[up + c] * r + table[up + 3 + c] * s;
}

function readThrough(r: number, mu: number, out: number[]) {
  // The earth is in the way; its edge is as soft as the disc of the sun is wide
  const rim = -sqrt(max(0, 1 - (GROUND / r) ** 2));
  const free = clamp01((mu - rim) / 0.0093 + 0.5);
  if (free <= 0) { out[0] = out[1] = out[2] = 0; return; }
  mu = max(mu, rim);
  const rho = sqrt(max(0, r * r - GROUND * GROUND)), d = max(0, -r * mu + sqrt(max(0, r * r * (mu * mu - 1) + TOP * TOP)));
  const least = TOP - r, most = rho + HORIZON;
  read(through!, T_W, T_H, (d - least) / (most - least), rho / HORIZON, out);
  for (let c = 0; c < 3; c++) out[c] *= free;
}

/** Densities at a height: molecules, dust, ozone */
const air = [0, 0, 0];
function densities(h: number) {
  air[0] = exp(-h / 8);
  air[1] = exp(-h / 1.2);
  air[2] = max(0, 1 - abs(h - 25) / 15);
}

function makeThrough() {
  through = new Float32Array(T_W * T_H * 3);
  const STEPS = 28;
  for (let j = 0; j < T_H; j++) for (let i = 0; i < T_W; i++) {
    const rho = (HORIZON * j) / (T_H - 1), r = sqrt(rho * rho + GROUND * GROUND);
    const least = TOP - r, d = least + (i / (T_W - 1)) * (rho + HORIZON - least);
    const mu = d === 0 ? 1 : max(-1, min(1, (HORIZON * HORIZON - rho * rho - d * d) / (2 * r * d)));
    const sum = [0, 0, 0];
    for (let s = 0; s < STEPS; s++) {
      const t = ((s + 0.5) / STEPS) * d;
      densities(sqrt(r * r + t * t + 2 * r * mu * t) - GROUND);
      for (let c = 0; c < 3; c++) sum[c] += (air[0] * RAYLEIGH[c] + air[1] * DUST_LOST[c] + air[2] * OZONE[c]) * (d / STEPS);
    }
    for (let c = 0; c < 3; c++) through[(j * T_W + i) * 3 + c] = exp(-sum[c]);
  }
}

const sunT = [0, 0, 0], more = [0, 0, 0];

function makeMany() {
  const table = new Float32Array(M_N * M_N * 3);
  const STEPS = 10, WAYS = 20;
  for (let j = 0; j < M_N; j++) for (let i = 0; i < M_N; i++) {
    const sun = -0.35 + (1.35 * i) / (M_N - 1), r = GROUND + 0.01 + 60 * (j / (M_N - 1)) ** 2;
    const light = [0, 0, 0], again = [0, 0, 0];
    for (let k = 0; k < WAYS; k++) {
      // Evenly over the ball
      const mu = 1 - (2 * k + 1) / WAYS, turn = k * 2.399963, side = sqrt(1 - mu * mu) * sqrt(1 - sun * sun) * cos(turn);
      const toSun = mu * sun + side;
      const ground = toShell(r, mu, GROUND), d = ground > 0 && mu < 0 ? ground : toShell(r, mu, TOP);
      const T = [1, 1, 1];
      let past = 0;
      for (let s = 0; s < STEPS; s++) {
        const t1 = d * ((s + 1) / STEPS) ** 2, t = (past + t1) / 2, dt = t1 - past;
        past = t1;
        const at = sqrt(r * r + t * t + 2 * r * mu * t);
        densities(at - GROUND);
        readThrough(at, (r * sun + t * toSun) / at, sunT);
        for (let c = 0; c < 3; c++) {
          const given = air[0] * RAYLEIGH[c] + air[1] * DUST[c], lost = air[0] * RAYLEIGH[c] + air[1] * DUST_LOST[c] + air[2] * OZONE[c];
          const step = exp(-lost * dt), share = lost > 1e-9 ? ((1 - step) / lost) * T[c] : dt * T[c];
          light[c] += (sunT[c] * given * share) / (4 * PI * WAYS);
          again[c] += (given * share) / WAYS;
          T[c] *= step;
        }
      }
      if (ground > 0 && mu < 0) {
        const up = (r * sun + d * toSun) / GROUND;
        readThrough(GROUND + 0.001, up, sunT);
        for (let c = 0; c < 3; c++) light[c] += (T[c] * sunT[c] * max(0, up) * ALBEDO) / (PI * WAYS);
      }
    }
    for (let c = 0; c < 3; c++) table[(j * M_N + i) * 3 + c] = light[c] / (1 - min(0.95, again[c]));
  }
  many = table;
}

function ready() {
  if (many) return;
  makeThrough();
  makeMany();
}

/** Share of sunlight that reaches a height, km, with the sun at a sine of its height */
export function sunThrough(height: number, sun: number, out: number[] = [0, 0, 0]) {
  ready();
  readThrough(GROUND + max(0.001, height), sun, out);
  return out;
}

/**
 * Light from one direction of the sky, for a sun as bright as 1.
 * @param out light of molecules and of everything scattered twice, then what dust sends on, before its phase is known
 */
export function skyLight(sun: number, up: number, along: number, out: number[], steps = 18) {
  ready();
  const r = GROUND + EYE, mu = max(up, -0.02);
  const toSun = mu * sun + sqrt(max(0, 1 - mu * mu)) * sqrt(max(0, 1 - sun * sun)) * along;
  const ray = (3 / (16 * PI)) * (1 + toSun * toSun);
  const ground = mu < 0 ? toShell(r, mu, GROUND) : -1, d = ground > 0 ? ground : toShell(r, mu, TOP);
  const T = [1, 1, 1];
  out.fill(0);
  let past = 0;
  for (let s = 0; s < steps; s++) {
    const t1 = d * ((s + 1) / steps) ** 2, t = (past + t1) / 2, dt = t1 - past;
    past = t1;
    const at = sqrt(r * r + t * t + 2 * r * mu * t), h = at - GROUND, sunHere = (r * sun + t * toSun) / at;
    densities(h);
    readThrough(at, sunHere, sunT);
    read(many!, M_N, M_N, (sunHere + 0.35) / 1.35, sqrt(clamp01(h / 60)), more);
    for (let c = 0; c < 3; c++) {
      const mol = air[0] * RAYLEIGH[c], dust = air[1] * DUST[c], lost = mol + air[1] * DUST_LOST[c] + air[2] * OZONE[c];
      const step = exp(-lost * dt), share = lost > 1e-9 ? ((1 - step) / lost) * T[c] : dt * T[c];
      out[c] += (mol * sunT[c] * ray + (mol + dust) * more[c]) * share;
      out[3 + c] += dust * sunT[c] * share;
      T[c] *= step;
    }
  }
  return out;
}

/** Everything one height of the sun makes of the air, for a sun as bright as 1 */
export interface AirView {
  /** Per dot: light in the three colours, and how much dust there is to light up, against that at the horizon */
  dots: Float32Array;
  /** What dust sends on, before its phase: at the horizon below the sun, and in front of the sun itself */
  dust: number[];
  around: number[];
  /** Mean over the sky as the ground feels it */
  mean: number[];
}

const views = new Map<number, AirView>();
const begun = new Map<number, Generator<undefined, AirView>>();

/** The sky with the sun that high, degrees. Made at the first question, about 5 ms, and kept. */
export function airView(height: number): AirView {
  airAhead(height, Infinity);
  return views.get(height)!;
}

/** Works some rows of dots ahead on a sky that will be asked for. @returns whether it is ready */
export function airAhead(height: number, rows: number) {
  if (views.has(height)) return true;
  let work = begun.get(height);
  if (!work) begun.set(height, (work = paint(height)));
  for (; rows > 0; rows--) {
    const { done, value } = work.next();
    if (!done) continue;
    views.set(height, value);
    begun.delete(height);
    return true;
  }
  return false;
}

function* paint(height: number): Generator<undefined, AirView> {
  const sun = sin((height * PI) / 180), o = [0, 0, 0, 0, 0, 0];
  const dots = new Float32Array(VIEW_W * VIEW_H * 4), mean = [0, 0, 0];
  const dust = skyLight(sun, 0, 1, o).slice(3), around = skyLight(sun, max(sun, 0), 1, o).slice(3);
  const whole = dust[0] + dust[1] + dust[2] + 1e-12;
  let all = 0;
  for (let j = 0, at = 0; j < VIEW_H; j++, yield) for (let i = 0; i < VIEW_W; i++, at += 4) {
    // As skyBare() looks it up: no turning function is needed, and the dots crowd at the horizon and around the sun
    const v = j / (VIEW_H - 1), u = i / (VIEW_W - 1), up = v * v;
    skyLight(sun, up, 1 - 2 * u * u, o);
    dots[at] = o[0]; dots[at + 1] = o[1]; dots[at + 2] = o[2];
    dots[at + 3] = (o[3] + o[4] + o[5]) / whole;
    // Dots stand unevenly round the sky and up it; and light from above counts most
    const w = (up * v) / sqrt(max(1 - u * u, 0.02));
    for (let c = 0; c < 3; c++) mean[c] += w * (o[c] + o[3 + c] / (4 * PI));
    all += w;
  }
  return { dots, dust, around, mean: mean.map((v) => v / all) };
}
