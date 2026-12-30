import { expect, it } from 'vitest';
import { chance, chanceAt, hash, seedOf, stream } from '../src/random';

it('runs the same way every time, and another way for another seed', () => {
  const a = stream('brick'), b = stream('brick'), c = stream('slate');
  const [x, y, z] = [a, b, c].map((next) => Array.from({ length: 50 }, next));
  expect(x).toEqual(y);
  expect(x).not.toEqual(z);
  expect(seedOf('brick')).not.toBe(seedOf('slate'));
});

it('is spread evenly, with neighbours that have nothing to do with each other', () => {
  const bins = new Array(16).fill(0);
  let together = 0;
  for (let i = -100; i < 100; i++) for (let j = -100; j < 100; j++) {
    const v = chance(i, j);
    bins[Math.floor(v * 16)]++;
    together += (v - 0.5) * (chance(i + 1, j) - 0.5);
  }
  for (const n of bins) expect(Math.abs(n - 2500)).toBeLessThan(250);
  expect(Math.abs(together / 40000)).toBeLessThan(0.003);
});

it('stays the same within a square of the world, on both sides of zero', () => {
  expect(chanceAt(4.1, -3.9, 4)).toBe(chanceAt(7.9, -0.1, 4));
  expect(chanceAt(-0.1, 1, 4)).not.toBe(chanceAt(0.1, 1, 4));
  expect(hash(1, 2, 3)).toBeLessThan(2 ** 32);
});
