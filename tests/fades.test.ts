import { expect, it } from 'vitest';
import { fades } from '../src/render/fades';

it('fades as the real thing does', () => {
  for (let x = 0; x < 20; x += 0.00137) expect(Math.abs(fades(x) - Math.exp(-x))).toBeLessThan(2e-6);
  expect(fades(0)).toBe(1);
  expect(fades(16)).toBe(0);
  expect(fades(Infinity)).toBe(0);
});
