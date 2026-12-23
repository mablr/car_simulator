import { describe, expect, it } from 'vitest';
import { CarAudio } from '../src/audio/carAudio';
import {
  CYBER_RADIO_BPM,
  CYBER_RADIO_STEP_SECONDS,
  CyberRadio,
  getBassCutoffHz,
  getStepMidiNotes,
  midiToFreq,
} from '../src/audio/cyberRadio';
import { burst, CarVoice, crash, SILENT, type SoundState } from '../src/audio/voice';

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
function peakAndFinite(x: Float32Array) {
  let peak = 0;
  let allFinite = true;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (!Number.isFinite(v)) allFinite = false;
    else if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  return { peak, allFinite };
}

describe('sound', () => {
  it('is silent when nothing moves', () => {
    expect(loudness(listen({}))).toBeLessThan(1e-4);
    expect(loudness(listen({ profile: 'v8' }))).toBeLessThan(1e-4);
    expect(loudness(listen({ profile: 'electric' }))).toBeLessThan(1e-4);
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
    expect(Math.max(...burst(RATE).map(Math.abs))).toBeCloseTo(1, 5);
  });

  it('produces a rich, deep, muscular 4.0L twin-turbo V8 profile across idle and redline', () => {
    const idleV8 = listen({ profile: 'v8', rpm: 850, load: 0.25, boost: 0.1 });
    const midV8 = listen({ profile: 'v8', rpm: 3600, load: 0.9, boost: 0.8 });
    const roarV8 = listen({ profile: 'v8', rpm: 6200, load: 1, boost: 1 });
    const lightV8 = listen({ profile: 'v8', rpm: 4000, load: 0.12, boost: 0.1 });
    const heavyV8 = listen({ profile: 'v8', rpm: 4000, load: 1, boost: 1 });

    for (const buf of [idleV8, midV8, roarV8, lightV8, heavyV8]) {
      const { peak, allFinite } = peakAndFinite(buf);
      expect(allFinite).toBe(true);
      expect(peak).toBeGreaterThan(0.02);
      expect(peak).toBeLessThan(1.5);
    }

    // V8 responds strongly to throttle
    expect(loudness(heavyV8)).toBeGreaterThan(1.25 * loudness(lightV8));

    // V8 carries deeper sub-160 Hz low-end chest rumble at low RPM than the Alpine inline-4
    const lowAlpine = listen({ profile: 'alpine', rpm: 1400, load: 0.6, boost: 0.3 });
    const lowV8 = listen({ profile: 'v8', rpm: 1400, load: 0.6, boost: 0.3 });
    const subBand = (x: Float32Array) =>
      tone(x, 47) + tone(x, 70) + tone(x, 93) + tone(x, 117) + tone(x, 140);
    expect(subBand(lowV8)).toBeGreaterThan(subBand(lowAlpine) * 1.15);

    // High-RPM V8 has strong 4th-order firing presence (8 firings per 2 crank turns)
    const crankHz = 5400 / 60;
    const highV8 = listen({ profile: 'v8', rpm: 5400, load: 1, boost: 1 });
    expect(tone(highV8, crankHz * 4)).toBeGreaterThan(0.01);
  });

  it('handles live switching between alpine and v8 plus backfire, BOV, and nitro cleanly without NaNs or clipping', () => {
    // 1. Backfire adds measurable punch on overrun/decel
    const renderTrigger = (fx: Partial<SoundState>) => {
      const voice = new CarVoice(RATE);
      const out = new Float32Array(RATE);
      for (let i = 0; i < out.length; i += 128) {
        const active = i > RATE * 0.25 && i < RATE * 0.55;
        voice.render(out.subarray(i, i + 128), {
          ...SILENT,
          profile: 'v8',
          rpm: 2300,
          load: 0.08,
          boost: 0.2,
          ...(active ? fx : {}),
        });
      }
      return out.subarray(Math.floor(RATE * 0.25), Math.floor(RATE * 0.55));
    };

    const baseDecel = renderTrigger({});
    const withBackfire = renderTrigger({ backfire: 0.95 });
    const withBov = renderTrigger({ bov: 0.95 });
    const withNitro = renderTrigger({ nitro: 1 });

    expect(loudness(withBackfire)).toBeGreaterThan(loudness(baseDecel) * 1.15);
    expect(loudness(withBov)).toBeGreaterThan(loudness(baseDecel) * 1.05);
    expect(loudness(withNitro)).toBeGreaterThan(loudness(baseDecel) * 1.25);

    for (const buf of [withBackfire, withBov, withNitro]) {
      const { peak, allFinite } = peakAndFinite(buf);
      expect(allFinite).toBe(true);
      expect(peak).toBeLessThan(2.5);
    }

    // 2. Extreme live switching + all FX combined stress test
    const voice = new CarVoice(RATE);
    const block = new Float32Array(128);
    let maxPeak = 0;
    for (let i = 0; i < 1600; i++) {
      const isV8 = (i >> 7) % 2 === 1;
      const on = i % 160 < 80;
      voice.render(block, {
        rpm: on ? 6800 : 1200,
        load: on ? 1 : 0,
        boost: on ? 1 : 0.2,
        shifts: i >> 5,
        speed: on ? 82 : 12,
        skid: on ? 1 : 0,
        slide: 35,
        rough: on ? 1 : 0,
        profile: isV8 ? 'v8' : 'alpine',
        backfire: i % 90 < 8 ? 1 : 0,
        bov: i % 110 < 12 ? 0.9 : 0,
        nitro: on ? 1 : 0,
      });
      const { peak, allFinite } = peakAndFinite(block);
      expect(allFinite).toBe(true);
      if (peak > maxPeak) maxPeak = peak;
    }
    expect(maxPeak).toBeLessThan(3);
  });

  it('produces a smooth futuristic electric motor whine and VTOL antigrav hover hum without NaNs or clipping', () => {
    const lowEv = listen({ profile: 'electric', rpm: 1800, load: 0.2, speed: 10 });
    const highEv = listen({ profile: 'electric', rpm: 8200, load: 1.0, speed: 62 });
    const hoverIdle = listen({ profile: 'electric', rpm: 800, load: 0.1, speed: 5, flightBlend: 1, flightThrust: 0.25 });
    const hoverClimb = listen({ profile: 'electric', rpm: 3200, load: 0.65, speed: 35, flightBlend: 1, flightThrust: 1.0 });
    const v8Hover = listen({ profile: 'v8', rpm: 3000, load: 0.4, speed: 30, flightBlend: 1, flightThrust: 0.85, nitro: 1 });

    for (const buf of [lowEv, highEv, hoverIdle, hoverClimb, v8Hover]) {
      const { peak, allFinite } = peakAndFinite(buf);
      expect(allFinite).toBe(true);
      expect(peak).toBeGreaterThan(0.02);
      expect(peak).toBeLessThan(1.5);
    }

    // Electric drive scales strongly with motor RPM & load
    expect(loudness(highEv)).toBeGreaterThan(loudness(lowEv) * 1.4);

    // VTOL hover hum adds clear antigrav acoustic energy & responds to climb thrust
    const groundedSilent = listen({ profile: 'electric', rpm: 0, load: 0, speed: 0, flightBlend: 0, flightThrust: 0 });
    const pureHover = listen({ profile: 'electric', rpm: 0, load: 0, speed: 0, flightBlend: 1, flightThrust: 0.3 });
    const pureClimb = listen({ profile: 'electric', rpm: 0, load: 0, speed: 0, flightBlend: 1, flightThrust: 1.0 });
    expect(loudness(groundedSilent)).toBeLessThan(1e-4);
    expect(loudness(pureHover)).toBeGreaterThan(0.04);
    expect(loudness(pureClimb)).toBeGreaterThan(loudness(pureHover) * 1.3);

    // Live switching across all 3 profiles ('alpine' -> 'v8' -> 'electric') + VTOL + Nitro stress test
    const voice = new CarVoice(RATE);
    const block = new Float32Array(128);
    const profiles = ['alpine', 'v8', 'electric'] as const;
    let maxPeak = 0;
    for (let i = 0; i < 1200; i++) {
      const flying = (i >> 6) % 2 === 1;
      voice.render(block, {
        rpm: flying ? 5400 : 8800,
        load: i % 80 < 40 ? 1 : 0.15,
        boost: 0.9,
        shifts: i >> 5,
        speed: flying ? 78 : 45,
        skid: flying ? 0 : 0.4,
        slide: 12,
        rough: 0,
        profile: profiles[(i >> 7) % 3],
        nitro: i % 100 < 35 ? 1 : 0,
        flightBlend: flying ? 1 : 0,
        flightThrust: flying ? (i % 50 < 25 ? 1 : 0.25) : 0,
      });
      const { peak, allFinite } = peakAndFinite(block);
      expect(allFinite).toBe(true);
      if (peak > maxPeak) maxPeak = peak;
    }
    expect(maxPeak).toBeLessThan(2.5);
  });

  it('synthesizes distinct granular loose-gravel crunch and crisp metallic wheel-arch stone pings with zero asphalt leakage', () => {
    // Broadband high-frequency RMS (2nd-order finite difference isolates >1.5 kHz granular/ping energy with ~0% variance)
    const highRms = (x: Float32Array) => {
      let s = 0;
      for (let i = 2; i < x.length; i++) {
        const d = x[i] - 2 * x[i - 1] + x[i - 2];
        s += d * d;
      }
      return Math.sqrt(s / (x.length - 2));
    };

    // 1. Rolling on asphalt vs rolling on loose gravel vs hard gravel spray at identical speed & idle engine
    const asphaltRoll = listen({ speed: 22, rpm: 0, load: 0, dirtIntensity: 0, gravelSpray: 0 });
    const dirtRoll = listen({ speed: 22, rpm: 0, load: 0, dirtIntensity: 0.72, gravelSpray: 0.08 });
    const dirtSpray = listen({ speed: 26, rpm: 0, load: 0, slide: 9, dirtIntensity: 0.95, gravelSpray: 0.9 });

    for (const buf of [asphaltRoll, dirtRoll, dirtSpray]) {
      const { peak, allFinite } = peakAndFinite(buf);
      expect(allFinite).toBe(true);
      expect(peak).toBeLessThan(2.0);
    }

    // Loose gravel crunch adds substantial, distinct non-silent energy over asphalt
    expect(loudness(dirtRoll)).toBeGreaterThan(loudness(asphaltRoll) * 1.45);
    expect(highRms(dirtRoll)).toBeGreaterThan(highRms(asphaltRoll) * 1.8);

    // Hard gravel spray (> 0.15) adds crisp sporadic metallic wheel-arch stone pings & stronger peak transients
    const rollStats = peakAndFinite(dirtRoll);
    const sprayStats = peakAndFinite(dirtSpray);
    expect(loudness(dirtSpray)).toBeGreaterThan(loudness(dirtRoll) * 1.25);
    expect(sprayStats.peak).toBeGreaterThan(rollStats.peak * 1.2);
    expect(highRms(dirtSpray)).toBeGreaterThan(highRms(dirtRoll) * 1.4);

    // Zero asphalt leakage: dirtIntensity < 0.01 early-outs cleanly to silence when stationary
    expect(loudness(listen({ dirtIntensity: 0.005, gravelSpray: 0.005 }))).toBeLessThan(1e-4);

    // 2. CarAudio.update(car) forwards dirtIntensity & gravelSpray cleanly and suppresses asphalt squeal on dirt wheels
    const posted: SoundState[] = [];
    const carAudio = new CarAudio();
    Object.assign(carAudio as unknown as Record<string, unknown>, {
      car: { port: { postMessage: (m: SoundState) => posted.push({ ...m }) } },
    });
    const mockDirtCar = {
      drivetrain: {
        shifting: false,
        gear: 2,
        targetGear: 2,
        engine: { rpm: 4200, limiting: false, charge: 0.8, health: 1, boost: 0.6 },
      },
      speed: 24,
      wheels: Array.from({ length: 4 }, () => ({
        onGround: true,
        surface: 'dirt',
        groundKind: 'dirt',
        load: 3500,
        tire: { rho: 1.8, slideSpeed: 6.5, flat: 0 },
      })),
      dirtIntensity: 0.84,
      gravelSpray: 0.68,
    } as unknown as Parameters<CarAudio['update']>[0];
    carAudio.update(mockDirtCar);
    expect(posted).toHaveLength(1);
    expect(posted[0].dirtIntensity).toBeCloseTo(0.84, 5);
    expect(posted[0].gravelSpray).toBeCloseTo(0.68, 5);
    expect(posted[0].skid).toBe(0);
    expect(posted[0].slide).toBeCloseTo(6.5, 5);

    // 3. Stress test: toggling dirt & stone spray across all 3 engine profiles stays finite and bounded
    const voice = new CarVoice(RATE);
    const block = new Float32Array(128);
    const profiles = ['alpine', 'v8', 'electric'] as const;
    let maxPeak = 0;
    for (let i = 0; i < 900; i++) {
      const onDirt = i % 100 < 60;
      const spray = onDirt && i % 40 < 25 ? 0.95 : 0;
      voice.render(block, {
        rpm: 5200,
        load: 0.85,
        boost: 0.8,
        shifts: i >> 6,
        speed: onDirt ? 34 : 28,
        skid: onDirt ? 0 : 0.4,
        slide: onDirt ? 11 : 2,
        rough: 0,
        profile: profiles[(i >> 7) % 3],
        dirtIntensity: onDirt ? 0.95 : 0,
        gravelSpray: spray,
      });
      const { peak, allFinite } = peakAndFinite(block);
      expect(allFinite).toBe(true);
      if (peak > maxPeak) maxPeak = peak;
    }
    expect(maxPeak).toBeLessThan(2.5);
  });
});

describe('CyberRadio & CarAudio API', () => {
  it('opens darksynth bass filter dynamically with speed and Nitro Boost', () => {
    expect(CYBER_RADIO_BPM).toBe(118);
    expect(CYBER_RADIO_STEP_SECONDS).toBeCloseTo(60 / 118 / 4, 6);
    expect(midiToFreq(69)).toBeCloseTo(440, 6);

    const idleCut = getBassCutoffHz(0, false);
    const fastCut = getBassCutoffHz(1, false);
    const nitroCut = getBassCutoffHz(1, true);
    expect(fastCut).toBeGreaterThan(idleCut * 3);
    expect(nitroCut).toBeGreaterThan(fastCut * 1.4);

    for (let s = 0; s < 128; s++) {
      const normal = getStepMidiNotes(s, false);
      const boosted = getStepMidiNotes(s, true);
      expect(normal.bassMidi).toBeGreaterThanOrEqual(31);
      expect(normal.bassMidi).toBeLessThanOrEqual(56);
      expect(boosted.arpMidi).toBeGreaterThan(normal.bassMidi);
    }
  });

  it('supports CyberRadio lifecycle cleanly with a mock AudioContext and starts OFF by default', () => {
    const makeParam = () => ({
      value: 0,
      setValueAtTime: () => {},
      linearRampToValueAtTime: () => {},
      exponentialRampToValueAtTime: () => {},
      setTargetAtTime: () => {},
      cancelScheduledValues: () => {},
    });
    const makeNode = () => {
      const node = {
        gain: makeParam(),
        frequency: makeParam(),
        detune: makeParam(),
        Q: makeParam(),
        delayTime: makeParam(),
        threshold: makeParam(),
        knee: makeParam(),
        ratio: makeParam(),
        attack: makeParam(),
        release: makeParam(),
        type: 'sine',
        loop: false,
        buffer: null as unknown,
        connect: (dest: unknown) => dest,
        disconnect: () => {},
        start: () => {},
        stop: () => {},
      };
      return node;
    };
    let time = 0;
    const mockCtx = {
      state: 'running',
      sampleRate: 48000,
      get currentTime() {
        return time;
      },
      destination: makeNode(),
      resume: () => Promise.resolve(),
      suspend: () => Promise.resolve(),
      close: () => Promise.resolve(),
      createGain: () => makeNode(),
      createDynamicsCompressor: () => makeNode(),
      createBiquadFilter: () => makeNode(),
      createOscillator: () => makeNode(),
      createDelay: () => makeNode(),
      createBuffer: (_ch: number, len: number) => ({
        getChannelData: () => new Float32Array(len),
      }),
      createBufferSource: () => makeNode(),
    } as unknown as AudioContext;

    const radio = new CyberRadio(mockCtx);
    expect(radio.enabled).toBe(false);

    expect(radio.toggle()).toBe(true);
    expect(radio.enabled).toBe(true);

    radio.setIntensity(0.75, false);
    radio.setIntensity(1, true);
    time = 0.5;
    radio.setEnabled(false);
    expect(radio.enabled).toBe(false);

    radio.setEnabled(true);
    expect(radio.enabled).toBe(true);
    radio.dispose();
    expect(radio.enabled).toBe(false);
  });

  it('handles CarAudio profile switching and plays all cyberpunk cues cleanly', () => {
    const audio = new CarAudio();
    expect(audio.profile).toBe('alpine');
    audio.setProfile('v8');
    expect(audio.profile).toBe('v8');
    audio.setProfile('electric');
    expect(audio.profile).toBe('electric');
    audio.setProfile('alpine');
    expect(audio.profile).toBe('alpine');
    expect(audio.getContext()).toBeUndefined();
    // Safe no-op before AudioContext starts
    expect(() => {
      audio.playCue('gate');
      audio.playCue('combo');
      audio.playCue('finish');
      audio.playCue('nitro');
      audio.playCue('flight');
      audio.playCue('flip');
      audio.toggle();
    }).not.toThrow();

    // Exercise active cue synthesis path with a mock AudioContext
    let oscStarts = 0;
    const makeParam = () => ({
      value: 0,
      setValueAtTime: () => {},
      linearRampToValueAtTime: () => {},
      exponentialRampToValueAtTime: () => {},
      setTargetAtTime: () => {},
    });
    const makeNode = () => ({
      gain: makeParam(),
      frequency: makeParam(),
      detune: makeParam(),
      Q: makeParam(),
      type: 'sine',
      connect: (dest: unknown) => dest,
      start: () => {
        oscStarts++;
      },
      stop: () => {},
    });
    const mockCtx = {
      state: 'running',
      currentTime: 1.0,
      createOscillator: () => makeNode(),
      createGain: () => makeNode(),
      createBiquadFilter: () => makeNode(),
    } as unknown as AudioContext;
    const active = new CarAudio();
    Object.assign(active as unknown as Record<string, unknown>, { ctx: mockCtx, master: makeNode() });
    active.playCue('gate');
    active.playCue('combo');
    active.playCue('finish');
    active.playCue('nitro');
    active.playCue('flight');
    active.playCue('flip');
    expect(oscStarts).toBeGreaterThanOrEqual(22);
  });
});
