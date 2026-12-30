import { expect, it } from 'vitest';
import { roughnessAt } from '../src/physics/roughness';

const at = (x: number, z: number) => { const o = new Float64Array(3); roughnessAt(x, z, o); return o; };

/** One-sided power density of the height along a line, m³, averaged over a band of spatial frequencies */
function density(from: number, to: number) {
  const step = 0.05, length = 200, count = length / step;
  let sum = 0, n = 0;
  for (let line = 0; line < 12; line++) {
    const angle = line * 0.7, [s, c] = [Math.sin(angle), Math.cos(angle)];
    const h = Float64Array.from({ length: count }, (_, i) => at(line * 37 + i * step * s, line * 53 + i * step * c)[0]);
    for (let k = Math.ceil(from * length); k < to * length; k++) {
      let re = 0, im = 0;
      for (let i = 0; i < count; i++) {
        // A smooth window, or the long waves leak into the short ones
        const w = 1 - Math.cos((2 * Math.PI * i) / count);
        re += w * h[i] * Math.cos((2 * Math.PI * k * i) / count);
        im += w * h[i] * Math.sin((2 * Math.PI * k * i) / count);
      }
      sum += (2 * step * (re * re + im * im)) / (1.5 * count);
      n++;
    }
  }
  return sum / n;
}

it('has the spectrum of an ISO 8608 class A road: 16e-6 m³ at 0.1 waves per metre, falling with the square', () => {
  // Averaging n^-2 over a band gives 1 / (from to)
  const expected = (from: number, to: number) => (16e-6 * 0.01) / (from * to);
  for (const [from, to] of [[0.08, 0.13], [0.2, 0.32], [0.8, 0.95], [1.2, 1.4]]) {
    const ratio = density(from, to) / expected(from, to);
    expect(ratio).toBeGreaterThan(0.6);
    expect(ratio).toBeLessThan(1.6);
  }
});

it('gives slopes that belong to its heights', () => {
  let off = 0, all = 0;
  for (let i = 0; i < 400; i++) {
    const x = i * 1.37 - 200, z = i * 2.11 - 90, e = 0.04;
    const [, sx, sz] = at(x, z);
    const dx = (at(x + e, z)[0] - at(x - e, z)[0]) / (2 * e), dz = (at(x, z + e)[0] - at(x, z - e)[0]) / (2 * e);
    off += (sx - dx) ** 2 + (sz - dz) ** 2;
    all += dx * dx + dz * dz;
  }
  expect(off / all).toBeLessThan(0.06); // straight lines between the points of a sheet
});

it('does not come round again within a map, along no matter which line', () => {
  for (const angle of [0, 0.4, Math.PI / 2]) {
    const line = (from: number) => Float64Array.from({ length: 400 }, (_, i) => at((from + i * 0.1) * Math.sin(angle), (from + i * 0.1) * Math.cos(angle))[1]);
    const first = line(0), own = first.reduce((s, v) => s + v * v, 0);
    for (let shift = 5; shift < 800; shift += 0.16 * 8) {
      const other = line(shift);
      expect(first.reduce((s, v, i) => s + v * other[i], 0) / own).toBeLessThan(0.75);
    }
  }
});
