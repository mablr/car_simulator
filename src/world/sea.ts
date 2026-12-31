import type { CityMap } from './cityGround';
import type { WaterBody } from './kit';
import type { Relief } from './relief';

/** How the ground falls away from the shore: gently at first. @param d m from the beach @returns m below the surface */
export const seabed = (d: number) => Math.min(9, 0.035 * d + 0.0012 * d * d);

const wet = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  // In linear light, as the colours of the map were chosen
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => (v / 255) ** 2.2);
  return b - Math.max(r, g * 0.85) > 0.04;
};

/** Closest to a stony grey */
const grey = (hex: string) => {
  const n = parseInt(hex.slice(1), 16), v = [n >> 16, (n >> 8) & 255, n & 255];
  return Math.min(...v) - Math.max(...v);
};

const sandy = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return (n >> 16) - (n & 255) + ((n >> 8) & 255) * 0.5;
};

/** Distance of every point to the nearest one that is no water, in steps, worked out in two sweeps */
export function distanceToShore(water: Uint8Array, columns: number) {
  const rows = water.length / columns;
  const d = new Float32Array(water.length);
  for (let k = 0; k < d.length; k++) d[k] = water[k] ? 1e6 : 0;
  const pass = (k: number, i: number, j: number, s: number) => {
    if (!d[k]) return;
    let v = d[k];
    if (i - s >= 0 && i - s < columns) v = Math.min(v, d[k - s] + 1);
    if (j - s >= 0 && j - s < rows) {
      v = Math.min(v, d[k - s * columns] + 1);
      if (i - 1 >= 0) v = Math.min(v, d[k - s * columns - 1] + Math.SQRT2);
      if (i + 1 < columns) v = Math.min(v, d[k - s * columns + 1] + Math.SQRT2);
    }
    d[k] = v;
  };
  for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) pass(j * columns + i, i, j, 1);
  for (let j = rows - 1; j >= 0; j--) for (let i = columns - 1; i >= 0; i--) pass(j * columns + i, i, j, -1);
  return d;
}

/**
 * Elevation data ends at the surface of the sea. Give the sea a bottom that falls away from the beach, so that
 * real water can lie on it, thin at the edge and deep further out, and a car can drive in.
 * Only for a map whose water lies at one height; brooks in the hills stay as they are.
 */
export function digSea(map: Pick<CityMap, 'relief' | 'horizon'>): WaterBody | undefined {
  const grids = [map.relief, map.horizon].filter((r): r is Relief => !!r);
  const blue = (r: Relief) => r.palette.map(wet);
  const heights: number[] = [];
  for (const r of grids) {
    const is = blue(r);
    for (let k = 0; k < r.heights.length; k += 7) if (is[r.tints[k]]) heights.push(r.heights[k]);
  }
  if (heights.length < 200) return undefined;
  heights.sort((a, b) => a - b);
  const surface = heights[heights.length >> 1];
  if (heights.filter((h) => Math.abs(h - surface) < 0.7).length < heights.length * 0.6) return undefined;
  const level = surface + 0.12;
  for (const r of grids) {
    const is = blue(r);
    const n = r.heights.length;
    const water = new Uint8Array(n);
    // Close to the map the ground's colours say nothing of water: there it is whatever is as flat and as low as the sea
    for (let k = 0; k < n; k++) water[k] = (is[r.tints[k]] || r === map.relief) && r.heights[k] < surface + 0.1 ? 1 : 0;
    const far = distanceToShore(water, r.columns);
    const dug = Array.from(r.heights);
    // The beach goes on below the water
    const sand = r.palette.reduce((best, c, i) => (sandy(c) > sandy(r.palette[best]) ? i : best), 0);
    const rock = r.palette.reduce((best, c, i) => (grey(c) > grey(r.palette[best]) ? i : best), 0);
    const tints = Array.from(r.tints);
    /** Whether there is water within two cells */
    const washed = (k: number) => {
      for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) if (water[k + u + v * r.columns]) return true;
      return false;
    };
    for (let k = 0; k < n; k++) {
      if (water[k]) {
        dug[k] = level - Math.max(0.05, seabed(far[k] * r.step));
        tints[k] = r === map.relief ? sand : rock;
      }
      // Land behind the beach that the data puts below the sea would be flooded
      else {
        dug[k] = Math.max(dug[k], level + 0.02);
        // A coast coarser than the data must not stay painted as water
        if (r !== map.relief && is[r.tints[k]]) tints[k] = rock;
        // Nothing grows where the waves run up
        else if (r === map.relief && dug[k] < level + 1.2 && washed(k)) tints[k] = sand;
      }
    }
    // Shape both sides of the waterline into one even slope
    if (r === map.relief) {
      const c = r.columns;
      for (let round = 0; round < 2; round++) {
        const was = dug.slice();
        for (let k = c + 1; k < n - c - 1; k++) {
          if (Math.abs(was[k] - level) > 1.1 || k % c === 0 || k % c === c - 1) continue;
          if (!water[k] && !water[k - 1] && !water[k + 1] && !water[k - c] && !water[k + c] && !water[k - 2] && !water[k + 2]) continue;
          dug[k] = (was[k] * 4 + (was[k - 1] + was[k + 1] + was[k - c] + was[k + c]) * 2 + was[k - c - 1] + was[k - c + 1] + was[k + c - 1] + was[k + c + 1]) / 16;
        }
      }
    }
    r.heights = dug;
    r.tints = tints;
  }
  return { kind: 'sea', level, bed: map.relief };
}
