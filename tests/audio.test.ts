import { Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { CarAudio } from '../src/audio/carAudio';
import { CarVoice, crash, SILENT, type SoundState } from '../src/audio/voice';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT, type Ground, type GroundSample } from '../src/physics/ground';
import { Vehicle, type Controls } from '../src/physics/vehicle';

const RATE = 48000;
function seededRandom(seed = 1) {
  let n = seed;
  return vi.spyOn(Math, 'random').mockImplementation(() => (n = (n * 16807) % 2147483647) / 2147483647);
}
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
/** Average spectral magnitude across a set of probe frequencies */
function bandEnergy(x: Float32Array, freqs: readonly number[]) {
  return freqs.reduce((sum, f) => sum + tone(x, f), 0) / freqs.length;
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
      voice.render(block, {
        rpm: on ? 6800 : 0,
        load: on ? 1 : 0,
        boost: on ? 1 : 0,
        shifts: i >> 5,
        speed: on ? 70 : 0,
        skid: on ? 1 : 0,
        slide: 40,
        rough: on ? 1 : 0,
        dirtIntensity: on ? 1 : 0,
        gravelSpray: on ? 1 : 0,
      });
      for (const v of block) peak = Math.max(peak, Number.isFinite(v) ? Math.abs(v) : Infinity);
    }
    expect(peak).toBeLessThan(3);
    expect(Math.max(...crash(RATE).map(Math.abs))).toBeCloseTo(1, 5);
  });

  it('early-outs gravel DSP cleanly below threshold and adds crunch on loose dirt', () => {
    const rand = seededRandom(42);
    try {
      expect(loudness(listen({ dirtIntensity: 0.005, gravelSpray: 0.005 }))).toBeLessThan(1e-6);

      const asphalt = listen({ speed: 22, dirtIntensity: 0, gravelSpray: 0 });
      const gravel = listen({ speed: 22, slide: 4, dirtIntensity: 0.7, gravelSpray: 0.08 });
      expect(loudness(gravel)).toBeGreaterThan(loudness(asphalt) * 1.6);

      const crunchFreqs = [520, 950, 1700, 2400];
      expect(bandEnergy(gravel, crunchFreqs)).toBeGreaterThan(bandEnergy(asphalt, crunchFreqs) * 2.5);
    } finally {
      rand.mockRestore();
    }
  });

  it('adds crisp wheel-arch metallic stone pings under high gravel spray and decays back to silence', () => {
    const rand = seededRandom(1337);
    try {
      const rolling = listen({ speed: 20, slide: 1, dirtIntensity: 0.6, gravelSpray: 0.05 });
      const spraying = listen({ speed: 20, slide: 9, dirtIntensity: 0.85, gravelSpray: 0.85 });

      const pingFreqs = [2200, 2850, 3500, 4150];
      expect(bandEnergy(spraying, pingFreqs)).toBeGreaterThan(bandEnergy(rolling, pingFreqs) * 1.4);

      // Peak transient sharpness increases when pebbles strike the wheel arch
      let rollPeak = 0;
      let sprayPeak = 0;
      for (let i = 0; i < rolling.length; i++) {
        rollPeak = Math.max(rollPeak, Math.abs(rolling[i]));
        sprayPeak = Math.max(sprayPeak, Math.abs(spraying[i]));
      }
      expect(sprayPeak).toBeGreaterThan(rollPeak * 1.4);

      // Decays cleanly to silence once stopped
      const voice = new CarVoice(RATE);
      const block = new Float32Array(128);
      for (let i = 0; i < 200; i++) voice.render(block, { ...SILENT, speed: 22, slide: 10, dirtIntensity: 0.9, gravelSpray: 0.9 });
      for (let i = 0; i < 400; i++) voice.render(block, SILENT);
      expect(loudness(block)).toBeLessThan(1e-4);
    } finally {
      rand.mockRestore();
    }
  });

  it('forwards dirt telemetry from CarAudio and suppresses asphalt tyre squeal on dirt', () => {
    const FLAT_DIRT: Ground = {
      sample(_x: number, _z: number, out?: GroundSample): GroundSample {
        if (out) {
          out.height = 0;
          out.normal.set(0, 1, 0);
          out.grip = 0.72;
          out.drag = 2.1;
          out.kind = 'dirt';
          out.kerb = undefined;
          return out;
        }
        return { height: 0, normal: new Vector3(0, 1, 0), grip: 0.72, drag: 2.1, kind: 'dirt' };
      },
    };
    const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
    const capture = (ground: Ground, controls: Partial<Controls>) => {
      const car = new Vehicle(ALPINE_A110, ground);
      car.reset(0, 0, 0);
      car.velocity.set(0, 0, 20);
      for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 20 / 0.317;
      car.drivetrain.gear = car.drivetrain.targetGear = 0;

      const audio = new CarAudio();
      let sent: SoundState = { ...SILENT };
      (audio as unknown as { car: { port: { postMessage(m: SoundState): void } } }).car = {
        port: { postMessage(m: SoundState) { sent = { ...m }; } },
      };
      for (let i = 0; i < 30; i++) {
        for (let s = 0; s < 16; s++) car.step({ ...idle, ...controls }, 0.001);
        audio.update(car);
      }
      return sent;
    };

    const asphaltSlide = capture(FLAT, { handbrake: 1 });
    expect(asphaltSlide.skid).toBeGreaterThan(0.15);
    expect(asphaltSlide.dirtIntensity).toBe(0);
    expect(asphaltSlide.gravelSpray).toBe(0);

    const dirtSlide = capture(FLAT_DIRT, { steer: 0.7, throttle: 1 });
    expect(dirtSlide.skid).toBe(0);
    expect(dirtSlide.rough).toBe(0);
    expect(dirtSlide.dirtIntensity).toBeGreaterThan(0.25);
    expect(dirtSlide.gravelSpray).toBeGreaterThan(0.15);
    expect(dirtSlide.slide).toBeGreaterThan(1);
  });
});
