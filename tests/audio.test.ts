import { describe, expect, it } from 'vitest';
import { CarVoice, crash, SILENT, type SoundState } from '../src/audio/voice';

const RATE = 48000;
/** The second second of a steady sound */
function listen(state: Partial<SoundState>) {
  const voice = new CarVoice(RATE);
  const out = new Float32Array(RATE * 2);
  for (let i = 0; i < out.length; i += 128) voice.render(out.subarray(i, i + 128), { ...SILENT, ...state });
  return out.subarray(RATE);
}
const loudness = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
/** Strength of one frequency */
function tone(x: Float32Array, frequency: number) {
  let [re, im] = [0, 0];
  x.forEach((v, i) => {
    re += v * Math.cos((2 * Math.PI * frequency * i) / RATE);
    im += v * Math.sin((2 * Math.PI * frequency * i) / RATE);
  });
  return Math.hypot(re, im) / x.length;
}

describe('sound', () => {
  it('is silent when nothing moves', () => {
    expect(loudness(listen({}))).toBeLessThan(1e-4);
  });

  it('sounds like an inline four: two firings per crank turn, uneven ones quieter', () => {
    for (const rpm of [3000, 4800, 6000]) {
      const x = listen({ rpm, load: 1, boost: 1 });
      const order = (k: number) => tone(x, (rpm / 60) * k);
      const even = Math.max(order(2), order(4), order(6));
      for (const k of [0.5, 1, 1.5, 2.5, 3.5]) expect(order(k)).toBeLessThan(even * 0.6);
    }
  });

  it('gets louder with throttle and with speed', () => {
    expect(loudness(listen({ rpm: 4000, load: 1, boost: 1 }))).toBeGreaterThan(1.3 * loudness(listen({ rpm: 4000, load: 0.15 })));
    expect(loudness(listen({ speed: 50 }))).toBeGreaterThan(3 * loudness(listen({ speed: 15 })));
  });

  it('never runs away, whatever the car does', () => {
    const voice = new CarVoice(RATE);
    const block = new Float32Array(128);
    let peak = 0;
    for (let i = 0; i < 1500; i++) {
      const on = i % 200 < 100;
      voice.render(block, { rpm: on ? 6800 : 0, load: on ? 1 : 0, boost: on ? 1 : 0, shifts: i >> 5, speed: on ? 70 : 0, skid: on ? 1 : 0, slide: 40, rough: on ? 1 : 0 });
      for (const v of block) peak = Math.max(peak, Number.isFinite(v) ? Math.abs(v) : Infinity);
    }
    expect(peak).toBeLessThan(3);
    expect(Math.max(...crash(RATE).map(Math.abs))).toBeCloseTo(1, 5);
  });
});
