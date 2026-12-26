import { describe, expect, it } from 'vitest';
import { crickets, horn, rain, song, splash, surf, thunder, wind, wings } from '../src/audio/ambience';

const RATE = 48000;
const rms = (a: Float32Array, from = 0, to = a.length) => { let s = 0; for (let i = from; i < to; i++) s += a[i] * a[i]; return Math.sqrt(s / (to - from)); };

describe('sounds of the place', () => {
  for (const [name, make] of Object.entries({ wind, rain, surf, crickets, song, thunder, splash, horn, wings })) it(`${name} is sound, neither silent nor clipped`, () => {
    const take = make(RATE);
    let peak = 0, sum = 0;
    for (const v of take) { peak = Math.max(peak, Math.abs(v)); sum += v; }
    expect(peak).toBeGreaterThan(0.3);
    expect(peak).toBeLessThanOrEqual(1.0001);
    expect(rms(take)).toBeGreaterThan(0.004);
    // No constant push on the loudspeaker
    expect(Math.abs(sum / take.length)).toBeLessThan(0.03);
  });

  it('goes round without a click', () => {
    for (const make of [wind, rain, surf]) {
      const take = make(RATE);
      let usual = 0;
      for (let i = 1; i < 20000; i++) usual = Math.max(usual, Math.abs(take[i] - take[i - 1]));
      expect(Math.abs(take[0] - take[take.length - 1])).toBeLessThan(usual * 1.5);
    }
  });

  it('lets waves come and go, and thunder roll away', () => {
    const waves = surf(RATE), parts = Array.from({ length: 14 }, (_, i) => rms(waves, i * RATE, (i + 1) * RATE - 1));
    expect(Math.max(...parts) / Math.min(...parts)).toBeGreaterThan(2);
    const roll = thunder(RATE);
    expect(rms(roll, 0, RATE)).toBeGreaterThan(2 * rms(roll, 5 * RATE, roll.length));
  });
});
