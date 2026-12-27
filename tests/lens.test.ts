import { expect, it } from 'vitest';
import { airThickness, shutter } from '../src/render/lens';
import { COST } from '../src/render/quality';

it('blurs as much on a slow screen as on a fast one', () => {
  // What moves at 10 units a second is drawn out by the same length, whatever the time between frames
  const length = (fps: number) => (10 / fps) * shutter(1 / fps, false);
  expect(length(60)).toBeCloseTo(length(30), 6);
  expect(length(60)).toBeCloseTo(length(90), 6);
});

it('does not blur when the camera jumps, or while time stands still', () => {
  expect(shutter(1 / 60, true)).toBe(0);
  expect(shutter(0, false)).toBe(0);
});

it('has more light hanging in the air the less far one can see', () => {
  expect(airThickness(0.05)).toBeGreaterThan(airThickness(0.2));
  expect(airThickness(0.2)).toBeGreaterThan(airThickness(1));
  expect(Number.isFinite(airThickness(0))).toBe(true);
});

it('asks nothing of a device with low graphics', () => {
  expect([COST.low.air, COST.low.blur]).toEqual([0, 0]);
});
