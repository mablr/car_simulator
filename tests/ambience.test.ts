import { describe, expect, it } from 'vitest';
import { crickets, puddle, rain, song, splash, surf, thunder, wind, wings } from '../src/audio/ambience';

const RATE = 48000;
const rms = (a: Float32Array, from = 0, to = a.length) => { let s = 0; for (let i = from; i < to; i++) s += a[i] * a[i]; return Math.sqrt(s / (to - from)); };
const bandTone = (x: Float32Array, freqs: readonly number[]) => {
  let sum = 0;
  for (const f of freqs) {
    let re = 0, im = 0;
    for (let i = 0; i < x.length; i++) {
      const a = (2 * Math.PI * f * i) / RATE;
      re += x[i] * Math.cos(a);
      im += x[i] * Math.sin(a);
    }
    sum += Math.hypot(re, im) / x.length;
  }
  return sum / freqs.length;
};

describe('sounds of the place', () => {
  for (const [name, make] of Object.entries({ wind, rain, surf, crickets, song, thunder, splash, puddle, wings })) it(`${name} is sound, neither silent nor clipped`, () => {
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

  it('keeps road puddles shorter, brighter, and free of deep-water cannonball boom compared to splash', () => {
    const deep = splash(RATE);
    const road = puddle(RATE);
    expect(road.length).toBeLessThan(deep.length * 0.5);
    expect(rms(deep, deep.length - 300, deep.length)).toBeLessThan(0.02);
    expect(rms(road, road.length - 300, road.length)).toBeLessThan(0.02);

    const sub = [60, 80, 100, 130];
    const spray = [1500, 2200, 3200, 4200];
    // Each take is another roll of the dice, and single tones in noise jump about: a dozen takes of each
    const bright = (make: (rate: number) => Float32Array) => {
      let high = 0, low = 0;
      for (let i = 0; i < 12; i++) { const take = make(RATE); high += bandTone(take, spray); low += bandTone(take, sub); }
      return high / low;
    };
    const deepBright = bright(splash), roadBright = bright(puddle);
    expect(roadBright).toBeGreaterThan(deepBright * 2);
  });
});
