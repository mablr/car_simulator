import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { CarAudio } from '../src/audio/carAudio';
import { arc, crash, dicePour, laminatedCrack, leaves, metalClang, rip, rubble, shatter, straw, temperedBurst, treeFall, wireSnap, woodCrack, woodKnock } from '../src/audio/shots';
import { CarVoice, SILENT, type SoundState } from '../src/audio/voice';
import { ALPINE_A110, AUDI_QUATTRO, RED_BULL_RB19 } from '../src/physics/carSpec';
import { FLAT, type Ground, type GroundSample } from '../src/physics/ground';
import { Vehicle, type Controls } from '../src/physics/vehicle';

const RATE = 48000;
const { random } = Math;
/** No spy: that keeps a record of every call, and noise asks once for every sample */
function seededRandom(seed = 1) {
  let n = seed;
  Math.random = () => (n = (n * 16807) % 2147483647) / 2147483647;
  return { mockRestore() { Math.random = random; } };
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
  // A pointer that turns by the same angle each time: a sine and a cosine for every sample would take most of the time of these tests
  const turn = (2 * Math.PI * frequency) / RATE, dc = Math.cos(turn), ds = Math.sin(turn);
  let [re, im, c, s] = [0, 0, 1, 0];
  for (let i = 0; i < x.length; i++) {
    re += x[i] * c;
    im += x[i] * s;
    [c, s] = [c * dc - s * ds, s * dc + c * ds];
  }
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

  it('breaks a car window with a bang and a crunch, not with the ringing of a jar', () => {
    const rand = seededRandom(5);
    const [jar, side, screen, dice] = [shatter(RATE), temperedBurst(RATE), laminatedCrack(RATE), dicePour(RATE)];
    rand.mockRestore();
    // A ring repeats itself from one wave to the next; a dry tick does not
    const ringing = (x: Float32Array) => {
      let best = 0;
      const from = Math.floor(0.12 * RATE);
      for (let n = 0; n < 60; n++) {
        const w = x.subarray(from + n * 240, from + n * 240 + 240);
        const own = w.reduce((s, v) => s + v * v, 0);
        if (own < 1e-5) continue;
        let most = 0;
        for (let lag = 24; lag < 60; lag++) {
          let s = 0;
          for (let i = 0; i + lag < w.length; i++) s += w[i] * w[i + lag];
          most = Math.max(most, s / own);
        }
        best += most / 60;
      }
      return best;
    };
    expect(ringing(dice)).toBeLessThan(ringing(jar) * 0.75);
    const low = [150, 200, 250, 300, 350], high = [4000, 5000, 6500, 8000];
    const start = (x: Float32Array) => x.subarray(0, RATE * 0.08);
    const dull = (x: Float32Array) => bandEnergy(start(x), low) / bandEnergy(start(x), high);
    expect(dull(side)).toBeGreaterThan(4 * dull(jar));
    expect(dull(screen)).toBeGreaterThan(dull(side));
    for (const x of [side, screen, dice]) expect(x.every((v) => Math.abs(v) <= 1)).toBe(true);
  });

  it('tells wood, leaves and metal apart', () => {
    const rand = seededRandom(9);
    const takes = { knock: woodKnock(RATE), crack: woodCrack(RATE), fall: treeFall(RATE), leaves: leaves(RATE), metal: metalClang(RATE), wire: wireSnap(RATE) };
    rand.mockRestore();
    for (const [name, x] of Object.entries(takes)) {
      expect(x.every((v) => Math.abs(v) <= 1), name).toBe(true);
      expect(Math.max(...x.map(Math.abs)), name).toBeCloseTo(1, 3);
      // Nothing is cut off at the end
      expect(loudness(x.subarray(x.length - 200)), name).toBeLessThan(0.02);
    }
    const late = (x: Float32Array) => loudness(x.subarray(RATE * 0.2, RATE * 0.3)) / loudness(x.subarray(0, RATE * 0.05));
    // Steel rings on where wood is already silent
    expect(late(takes.metal)).toBeGreaterThan(8 * late(takes.knock));
    const [low, high] = [[80, 150, 260, 420], [1500, 2200, 3200, 4500]];
    expect(bandEnergy(takes.knock, low)).toBeGreaterThan(3 * bandEnergy(takes.knock, high));
    expect(bandEnergy(takes.leaves, high)).toBeGreaterThan(3 * bandEnergy(takes.leaves, low));
  });

  it('an arc spits, tape rips, and a bale lands with a thud before it rustles', () => {
    const rand = seededRandom(5);
    const takes = { arc: arc(RATE), straw: straw(RATE), rip: rip(RATE) };
    rand.mockRestore();
    for (const [name, x] of Object.entries(takes)) {
      expect(x.every((v) => Math.abs(v) <= 1), name).toBe(true);
      expect(Math.max(...x.map(Math.abs)), name).toBeCloseTo(1, 3);
      expect(loudness(x.subarray(x.length - 200)), name).toBeLessThan(0.1);
      expect(loudness(x), name).toBeGreaterThan(0.01);
    }
    const [low, high] = [[60, 90, 120, 170], [2200, 3000, 3800, 4800]];
    const [thud, rustle] = [takes.straw.subarray(0, RATE * 0.12), takes.straw.subarray(RATE * 0.35)];
    expect(bandEnergy(thud, low)).toBeGreaterThan(3 * bandEnergy(thud, high));
    expect(bandEnergy(rustle, high)).toBeGreaterThan(3 * bandEnergy(rustle, low));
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

  it('shapes crash as a broadband structural thump and crumple without synthetic sine beeps', () => {
    const rand = seededRandom(77);
    try {
      const hit = crash(RATE);
      const jar = shatter(RATE);
      expect(hit.every((v) => Number.isFinite(v) && Math.abs(v) <= 1.0001)).toBe(true);
      expect(Math.max(...hit.map(Math.abs))).toBeCloseTo(1, 5);
      // Clean fade-out at tail
      expect(loudness(hit.subarray(hit.length - 300))).toBeLessThan(0.02);

      // Strong structural low-end thump right at impact
      const impactWin = hit.subarray(0, Math.round(RATE * 0.1));
      expect(bandEnergy(impactWin, [45, 65, 90, 125])).toBeGreaterThan(bandEnergy(impactWin, [3500, 4800, 6200]) * 2.5);

      // Post-impact crumple/debris tail is broadband in mid/high frequencies (no synthetic sine-wave beeps like glass shards)
      const ringing = (x: Float32Array) => {
        let best = 0;
        const from = Math.floor(0.12 * RATE);
        const diff = new Float32Array(240);
        for (let n = 0; n < 45; n++) {
          const base = from + n * 240;
          let own = 0;
          for (let i = 0; i < 240; i++) {
            const d = x[base + i] - x[base + i - 1];
            diff[i] = d;
            own += d * d;
          }
          if (own < 1e-5) continue;
          let most = 0;
          for (let lag = 18; lag < 60; lag++) {
            let s = 0;
            for (let i = 0; i + lag < diff.length; i++) s += diff[i] * diff[i + lag];
            most = Math.max(most, s / own);
          }
          best += most / 45;
        }
        return best;
      };
      expect(ringing(hit)).toBeLessThan(ringing(jar) * 0.7);
    } finally {
      rand.mockRestore();
    }
  });

  it('adds continuous wet-road and puddle tyre spray in CarVoice, early-outs when dry, and forwards from CarAudio', () => {
    const rand = seededRandom(2026);
    try {
      // Early-out below threshold costs zero and stays silent
      expect(loudness(listen({ wetSpray: 0.002, puddleDepth: 0.002 }))).toBeLessThan(1e-6);

      const dry = listen({ speed: 24, wetSpray: 0, puddleDepth: 0 });
      const wet = listen({ speed: 24, wetSpray: 0.85, puddleDepth: 0 });
      const inPuddle = listen({ speed: 24, wetSpray: 0.85, puddleDepth: 0.9 });
      const sprayBand = [1200, 2100, 3200, 4400];

      expect(bandEnergy(wet, sprayBand)).toBeGreaterThan(bandEnergy(dry, sprayBand) * 2.5);
      expect(bandEnergy(inPuddle, sprayBand)).toBeGreaterThan(bandEnergy(wet, sprayBand) * 1.4);

      // Bounded and decays cleanly back to silence when leaving water
      const voice = new CarVoice(RATE);
      const block = new Float32Array(128);
      let peak = 0;
      for (let i = 0; i < 160; i++) {
        voice.render(block, { ...SILENT, speed: 35, wetSpray: 1, puddleDepth: 1 });
        for (const v of block) {
          expect(Number.isFinite(v)).toBe(true);
          peak = Math.max(peak, Math.abs(v));
        }
      }
      expect(peak).toBeLessThanOrEqual(1.5);
      for (let i = 0; i < 320; i++) voice.render(block, SILENT);
      expect(loudness(block)).toBeLessThan(1e-4);

      // CarAudio forwards wetSpray and puddleDepth from Vehicle state
      const car = new Vehicle(ALPINE_A110, FLAT);
      car.reset(0, 0, 0);
      car.velocity.set(0, 0, 18);
      for (let s = 0; s < 5; s++) car.step({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }, 0.001);
      car.wet = 0.8;
      car.puddle[0] = 0.02;
      car.puddle[1] = 0.02;
      car.puddle[2] = 0.015;
      car.puddle[3] = 0.015;
      const audio = new CarAudio();
      let sent: SoundState = { ...SILENT };
      (audio as unknown as { car: { port: { postMessage(m: SoundState): void } } }).car = {
        port: { postMessage(m: SoundState) { sent = { ...m }; } },
      };
      audio.update(car);
      expect(sent.wetSpray ?? 0).toBeGreaterThan(0.4);
      expect(sent.puddleDepth ?? 0).toBeGreaterThan(0.4);
    } finally {
      rand.mockRestore();
    }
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

  it('grinds hoarse and deep on gravel, without the brightness or the ring of glass', () => {
    const rand = seededRandom(1337);
    try {
      const rolling = listen({ speed: 20, slide: 1, dirtIntensity: 0.6, gravelSpray: 0.05 });
      const spraying = listen({ speed: 20, slide: 9, dirtIntensity: 0.85, gravelSpray: 0.85 });
      expect(loudness(spraying)).toBeGreaterThan(loudness(rolling) * 1.4);
      const wall = listen({ speed: 15, scrape: 0.8 });
      for (const x of [rolling, spraying, wall, rubble(RATE)]) {
        expect(bandEnergy(x, [200, 330, 470, 700])).toBeGreaterThan(bandEnergy(x, [3500, 4500, 6000, 8000]) * 5);
      }
      expect(loudness(wall)).toBeGreaterThan(loudness(listen({ speed: 15 })) * 2);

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
    expect(dirtSlide.engineProfile).toBe(0);
  });

  it('forwards engineProfile=1 for AUDI_QUATTRO and tracks manual rally upshifts cleanly', () => {
    const car = new Vehicle(AUDI_QUATTRO, FLAT);
    car.reset(0, 0, 0);
    car.drivetrain.gear = car.drivetrain.targetGear = 2;

    const audio = new CarAudio();
    let sent: SoundState = { ...SILENT };
    (audio as unknown as { car: { port: { postMessage(m: SoundState): void } } }).car = {
      port: { postMessage(m: SoundState) { sent = { ...m }; } },
    };

    audio.update(car);
    expect(sent.engineProfile).toBe(1);
    expect(sent.shifts).toBe(0);

    // Upshift 2 -> 3 on non-dual-clutch gearbox drops gear to 0 during shiftTimer; must still count as upshift
    car.drivetrain.shiftTo(3);
    car.step({ throttle: 1, brake: 0, steer: 0, handbrake: 0 }, 0.001);
    audio.update(car);
    expect(sent.shifts).toBe(1);

    // Finish shift into gear 3, then downshift 3 -> 2 must NOT count as power upshift
    for (let i = 0; i < 160; i++) car.step({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }, 0.001);
    audio.update(car);
    expect(car.drivetrain.gear).toBe(3);
    car.drivetrain.shiftTo(2);
    car.step({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }, 0.001);
    audio.update(car);
    expect(sent.shifts).toBe(1);
  });
});

describe('Audi Sport Quattro S1 inline-5 turbo sound (engineProfile = 1)', () => {
  it('is silent when nothing moves', () => {
    expect(loudness(listen({ engineProfile: 1 }))).toBeLessThan(1e-4);
  });

  it('produces unmistakable 2.5x inline-5 firing warble, chest growl, and straight-pipe bark under load', () => {
    const rand = seededRandom(1985);
    try {
      for (const rpm of [1050, 3000, 4800, 6000, 7500]) {
        const x = listen({ engineProfile: 1, rpm, load: 1, boost: 1 });
        const order = (k: number) => tone(x, (rpm / 60) * k);
        // 2.5x inline-5 primary firing order strongly dominates inline-4 orders (2.0x, 4.0x)
        const i5Dominant = Math.max(order(2.5), order(5.0), order(7.5));
        expect(order(2.5)).toBeGreaterThan(order(2.0) * 3);
        expect(i5Dominant).toBeGreaterThan(order(4.0) * 3);
        // Rich odd/half-order five-cylinder harmonics (1.25x, 3.75x, 5.0x, 7.5x) are present
        expect(order(1.25) + order(3.75)).toBeGreaterThan(0.015);
        expect(order(5.0) + order(7.5)).toBeGreaterThan(0.04);
      }

      // Throatier 160-420 Hz chest growl than Alpine A110 & raw 900-2200 Hz straight-pipe bark under load
      const chestFreqs = [180, 220, 270, 330, 390];
      const barkFreqs = [950, 1200, 1500, 1850, 2100];
      const a110 = listen({ engineProfile: 0, rpm: 4500, load: 1, boost: 0.9 });
      const qLow = listen({ engineProfile: 1, rpm: 4500, load: 0.12, boost: 0.1 });
      const qHigh = listen({ engineProfile: 1, rpm: 4500, load: 1, boost: 0.9 });

      expect(bandEnergy(qHigh, chestFreqs)).toBeGreaterThan(bandEnergy(a110, chestFreqs) * 2.0);
      expect(bandEnergy(qHigh, barkFreqs)).toBeGreaterThan(bandEnergy(qLow, barkFreqs) * 4.0);
      expect(loudness(qHigh)).toBeGreaterThan(loudness(qLow) * 2.0);
    } finally {
      rand.mockRestore();
    }
  });

  it('produces rising KKK K27 turbocharger spool whistle (1,900 -> 6,800 Hz) with boost and rpm', () => {
    const rand = seededRandom(2727);
    try {
      const noBoost = listen({ engineProfile: 1, rpm: 5500, load: 0.5, boost: 0 });
      const midBoost = listen({ engineProfile: 1, rpm: 4500, load: 0.8, boost: 0.55 });
      const fullBoost = listen({ engineProfile: 1, rpm: 7000, load: 1, boost: 1 });

      const midWhine = [3000, 3400, 3800, 4200, 4600];
      const highWhine = [5600, 6000, 6300, 6600, 6800];

      expect(bandEnergy(midBoost, midWhine)).toBeGreaterThan(bandEnergy(noBoost, midWhine) * 2.2);
      expect(bandEnergy(fullBoost, highWhine)).toBeGreaterThan(bandEnergy(noBoost, highWhine) * 8.0);
    } finally {
      rand.mockRestore();
    }
  });

  it('triggers Group B 14-18 Hz downward-sweeping compressor surge flutter on lift-off and boosted shifts', () => {
    const rand = seededRandom(851);
    try {
      // 1) Rapid throttle lift-off from high boost (> 0.35)
      const vLift = new CarVoice(RATE);
      const vCtrl = new CarVoice(RATE);
      const warm = new Float32Array(128);
      for (let i = 0; i < 300; i++) {
        vLift.render(warm, { ...SILENT, engineProfile: 1, rpm: 5500, load: 1, boost: 0.95 });
        vCtrl.render(warm, { ...SILENT, engineProfile: 1, rpm: 5500, load: 0.15, boost: 0.05 });
      }
      const flutterRec = new Float32Array(RATE);
      const ctrlRec = new Float32Array(RATE);
      for (let i = 0; i < RATE; i += 128) {
        vLift.render(flutterRec.subarray(i, i + 128), { ...SILENT, engineProfile: 1, rpm: 3200, load: 0.02, boost: 0.65 });
        vCtrl.render(ctrlRec.subarray(i, i + 128), { ...SILENT, engineProfile: 1, rpm: 3200, load: 0.02, boost: 0.05 });
      }

      const early = flutterRec.subarray(0, Math.round(RATE * 0.2));
      const mid = flutterRec.subarray(Math.round(RATE * 0.2), Math.round(RATE * 0.45));
      const late = flutterRec.subarray(Math.round(RATE * 0.6), RATE);
      const ctrlEarly = ctrlRec.subarray(0, Math.round(RATE * 0.2));

      const hiBand = [1750, 1950, 2150, 2350];
      const loBand = [1050, 1200, 1350, 1500];
      const fullBand = [...loBand, ...hiBand];

      // Strong air-chop burst in 1,100-2,400 Hz that decays back to baseline after ~0.45 s
      expect(bandEnergy(early, fullBand)).toBeGreaterThan(bandEnergy(ctrlEarly, fullBand) * 4.0);
      expect(bandEnergy(early, fullBand)).toBeGreaterThan(bandEnergy(late, fullBand) * 5.0);

      // Downward-sweeping pitch envelope: higher band dominates early, lower band dominates mid-tail
      const earlyRatio = bandEnergy(early, hiBand) / Math.max(1e-9, bandEnergy(early, loBand));
      const midRatio = bandEnergy(mid, hiBand) / Math.max(1e-9, bandEnergy(mid, loBand));
      expect(earlyRatio).toBeGreaterThan(midRatio * 1.4);

      // 14-18 Hz amplitude-modulation chop rate in the ~0.45 s burst envelope
      const winN = Math.round(RATE * 0.46);
      const env = new Float32Array(winN);
      let lp = 0;
      const lpAlpha = 1 - Math.exp(-1 / (0.004 * RATE));
      for (let i = 2; i < winN; i++) {
        const hp = flutterRec[i] - 1.4 * flutterRec[i - 1] + 0.5 * flutterRec[i - 2];
        lp += (Math.abs(hp) - lp) * lpAlpha;
        env[i] = lp;
      }
      let mean = 0;
      for (let i = 0; i < winN; i++) mean += env[i];
      mean /= winN;
      for (let i = 0; i < winN; i++) env[i] -= mean;
      const amPeak = Math.max(tone(env, 14), tone(env, 16), tone(env, 18));
      expect(amPeak).toBeGreaterThan(tone(env, 28) * 2.0);
      expect(amPeak).toBeGreaterThan(tone(env, 7) * 1.25);

      // 2) Boosted upshift also triggers flutter burst
      const vShift = new CarVoice(RATE);
      const vNoShift = new CarVoice(RATE);
      for (let i = 0; i < 300; i++) {
        vShift.render(warm, { ...SILENT, engineProfile: 1, rpm: 6500, load: 1, boost: 0.9, shifts: 0 });
        vNoShift.render(warm, { ...SILENT, engineProfile: 1, rpm: 6500, load: 1, boost: 0.9, shifts: 0 });
      }
      const shiftRec = new Float32Array(Math.round(RATE * 0.25));
      const noShiftRec = new Float32Array(Math.round(RATE * 0.25));
      for (let i = 0; i < shiftRec.length; i += 128) {
        const n = Math.min(128, shiftRec.length - i);
        vShift.render(shiftRec.subarray(i, i + n), { ...SILENT, engineProfile: 1, rpm: 4800, load: 0.35, boost: 0.85, shifts: 1 });
        vNoShift.render(noShiftRec.subarray(i, i + n), { ...SILENT, engineProfile: 1, rpm: 4800, load: 0.35, boost: 0.85, shifts: 0 });
      }
      expect(bandEnergy(shiftRec, hiBand)).toBeGreaterThan(bandEnergy(noShiftRec, hiBand) * 3.0);
    } finally {
      rand.mockRestore();
    }
  });

  it('adds woody 120-450 Hz exhaust overrun anti-lag pops only at high RPM off-throttle', () => {
    const rand = seededRandom(5500);
    try {
      const vHot = new CarVoice(RATE);
      const warm = new Float32Array(128);
      for (let i = 0; i < 300; i++) {
        vHot.render(warm, { ...SILENT, engineProfile: 1, rpm: 6200, load: 1, boost: 0.2 });
      }
      const hotOverrun = new Float32Array(RATE);
      for (let i = 0; i < RATE; i += 128) {
        vHot.render(hotOverrun.subarray(i, i + 128), { ...SILENT, engineProfile: 1, rpm: 5500, load: 0.02, boost: 0.05 });
      }

      const noPopCtrl = listen({ engineProfile: 1, rpm: 5500, load: 0.12, boost: 0.05 });
      const lowRpmCtrl = listen({ engineProfile: 1, rpm: 2500, load: 0.02, boost: 0.05 });

      const popBand = [140, 200, 260, 330, 410];
      expect(bandEnergy(hotOverrun, popBand)).toBeGreaterThan(bandEnergy(noPopCtrl, popBand) * 2.0);

      let hotPeak = 0;
      let ctrlPeak = 0;
      let lowPeak = 0;
      for (let i = 0; i < RATE; i++) {
        hotPeak = Math.max(hotPeak, Math.abs(hotOverrun[i]));
        ctrlPeak = Math.max(ctrlPeak, Math.abs(noPopCtrl[i]));
        lowPeak = Math.max(lowPeak, Math.abs(lowRpmCtrl[i]));
      }
      expect(hotPeak / loudness(hotOverrun)).toBeGreaterThan((ctrlPeak / loudness(noPopCtrl)) * 1.5);
      expect(hotPeak).toBeGreaterThan(lowPeak * 1.8);
    } finally {
      rand.mockRestore();
    }
  });

  it('stays strictly bounded (|s| <= 1.5) and finite across idle, boost, flutter, and dirt drift for both profiles', () => {
    const rand = seededRandom(99);
    try {
      const scenarios = (profile: number): SoundState[] => [
        // Idle
        { ...SILENT, engineProfile: profile, rpm: profile === 1 ? 1050 : 850, load: 0.08, boost: 0 },
        // Full boost WOT
        { ...SILENT, engineProfile: profile, rpm: profile === 1 ? 7800 : 6800, load: 1, boost: 1, speed: 62 },
        // Rapid lift-off flutter + overrun pops
        { ...SILENT, engineProfile: profile, rpm: 5600, load: 0.01, boost: 0.85, shifts: 1, speed: 52 },
        // High-slip dirt gravel drift with wheel-arch stone spray
        {
          ...SILENT, engineProfile: profile, rpm: 6400, load: 0.95, boost: 0.9, shifts: 2,
          speed: 38, skid: 0.8, slide: 14, rough: 1, dirtIntensity: 0.95, gravelSpray: 0.95,
        },
      ];

      for (const profile of [0, 1]) {
        const voice = new CarVoice(RATE);
        const block = new Float32Array(128);
        let peak = 0;
        for (const state of scenarios(profile)) {
          for (let i = 0; i < 200; i++) {
            voice.render(block, state);
            for (let k = 0; k < block.length; k++) {
              const v = block[k];
              expect(Number.isFinite(v)).toBe(true);
              const a = Math.abs(v);
              if (a > peak) peak = a;
            }
          }
        }
        expect(peak).toBeLessThanOrEqual(1.5);
        expect(peak).toBeGreaterThan(0.2);
      }

      // Live profile switching (0 <-> 1) stays finite and bounded
      const switcher = new CarVoice(RATE);
      const block = new Float32Array(128);
      for (let i = 0; i < 120; i++) {
        const p = i % 20 < 10 ? 0 : 1;
        switcher.render(block, {
          ...SILENT, engineProfile: p, rpm: 6500, load: i % 10 < 5 ? 1 : 0.02,
          boost: 0.9, shifts: i >> 4, speed: 45, dirtIntensity: 0.7, gravelSpray: 0.8,
        });
        for (let k = 0; k < block.length; k++) {
          expect(Number.isFinite(block[k])).toBe(true);
          expect(Math.abs(block[k])).toBeLessThanOrEqual(1.5);
        }
      }
    } finally {
      rand.mockRestore();
    }
  });
});

describe('Red Bull RB19 1.6L V6 Turbo-Hybrid F1 sound (engineProfile = 2)', () => {
  it('is silent when nothing moves', () => {
    expect(loudness(listen({ engineProfile: 2 }))).toBeLessThan(1e-4);
  });

  it('produces unmistakable 3x crank V6 firing harmonic peak at 12,000 RPM (600 Hz fundamental + upper titanium harmonics)', () => {
    const rand = seededRandom(2023);
    try {
      const x12k = listen({ engineProfile: 2, rpm: 12000, load: 1, boost: 1 });
      const order12k = (k: number) => tone(x12k, (12000 / 60) * k);

      // 3x crank fundamental (600 Hz) strongly dominates non-V6 orders (2x=400 Hz, 2.5x=500 Hz, 4x=800 Hz)
      expect(order12k(3)).toBeGreaterThan(order12k(2) * 4);
      expect(order12k(3)).toBeGreaterThan(order12k(2.5) * 4);
      expect(order12k(3)).toBeGreaterThan(order12k(4) * 4);

      // Screaming titanium single-exit exhaust harmonics: 6x (1200), 9x (1800), 12x (2400), 18x (3600 Hz)
      const upperHarmonics = order12k(6) + order12k(9) + order12k(12) + order12k(18);
      expect(upperHarmonics).toBeGreaterThan(0.12);
      expect(order12k(6)).toBeGreaterThan(order12k(4) * 3);
      expect(order12k(9)).toBeGreaterThan(order12k(5) * 2.5);

      // Also verify 12,500 RPM (625 / 1250 / 1875 / 2500 / 3750 Hz) and idle 4,200 RPM (210 Hz)
      for (const rpm of [4200, 9000, 12500]) {
        const x = listen({ engineProfile: 2, rpm, load: 1, boost: 1 });
        const order = (k: number) => tone(x, (rpm / 60) * k);
        expect(order(3)).toBeGreaterThan(order(2) * 3);
        expect(order(3)).toBeGreaterThan(order(2.5) * 3);
      }

      // Throttle load increases loudness
      const light = listen({ engineProfile: 2, rpm: 11000, load: 0.15, boost: 0.1 });
      const wot = listen({ engineProfile: 2, rpm: 11000, load: 1, boost: 1 });
      expect(loudness(wot)).toBeGreaterThan(loudness(light) * 1.4);
    } finally {
      rand.mockRestore();
    }
  });

  it('produces rising high-frequency MGU-H turbine whistle (5,500 -> 13,500 Hz) and MGU-K electric whine (1,800 -> 5,200 Hz)', () => {
    const rand = seededRandom(1933);
    try {
      // 1) MGU-H turbine whistle scales upward in frequency and energy with RPM & boost
      const noBoost = listen({ engineProfile: 2, rpm: 7000, load: 0.35, boost: 0 });
      const midBoost = listen({ engineProfile: 2, rpm: 8500, load: 0.7, boost: 0.5 });
      const fullBoost = listen({ engineProfile: 2, rpm: 12800, load: 1, boost: 1 });

      const midTurbineBand = [8200, 8800, 9400, 10000, 10600];
      const highTurbineBand = [11600, 12200, 12600, 13000, 13400];

      expect(bandEnergy(midBoost, midTurbineBand)).toBeGreaterThan(bandEnergy(noBoost, midTurbineBand) * 3.0);
      expect(bandEnergy(fullBoost, highTurbineBand)).toBeGreaterThan(bandEnergy(noBoost, highTurbineBand) * 6.0);
      expect(bandEnergy(fullBoost, highTurbineBand)).toBeGreaterThan(bandEnergy(midBoost, highTurbineBand) * 3.0);

      // 2) MGU-K electric motor whine (1,800 -> 5,200 Hz) audible under both WOT deployment & off-throttle regen
      // At 10,000 RPM: 1800 + (5200 - 1800) * (10000 - 4200) / 9600 = 3854.17 Hz
      const f10k = 1800 + 3400 * ((10000 - 4200) / 9600);
      const neutral10k = listen({ engineProfile: 2, rpm: 10000, load: 0.35, boost: 0.2 });
      const deploy10k = listen({ engineProfile: 2, rpm: 10000, load: 1, boost: 0.8 });
      const regen10k = listen({ engineProfile: 2, rpm: 10000, load: 0.02, boost: 0.1 });

      expect(tone(deploy10k, f10k)).toBeGreaterThan(tone(neutral10k, f10k) * 3.0);
      expect(tone(regen10k, f10k)).toBeGreaterThan(tone(neutral10k, f10k) * 3.0);

      // MGU-K pitch tracks RPM cleanly from 6,000 RPM (2437.5 Hz) up to 12,000 RPM (4562.5 Hz)
      const f6k = 1800 + 3400 * ((6000 - 4200) / 9600);
      const f12k = 1800 + 3400 * ((12000 - 4200) / 9600);
      const regen6k = listen({ engineProfile: 2, rpm: 6000, load: 0.02, boost: 0.05 });
      const regen12k = listen({ engineProfile: 2, rpm: 12000, load: 0.02, boost: 0.05 });

      expect(tone(regen6k, f6k)).toBeGreaterThan(tone(regen6k, f12k) * 2.5);
      expect(tone(regen12k, f12k)).toBeGreaterThan(tone(regen12k, f6k) * 2.5);
    } finally {
      rand.mockRestore();
    }
  });

  it('triggers an ultra-crisp 25 ms seamless F1 upshift crack and sharp high-RPM exhaust overrun rasp', () => {
    const rand = seededRandom(331);
    try {
      // 1) Seamless 25 ms upshift crack under load
      const vShift = new CarVoice(RATE);
      const vBase = new CarVoice(RATE);
      const warm = new Float32Array(128);
      for (let i = 0; i < 300; i++) {
        vShift.render(warm, { ...SILENT, engineProfile: 2, rpm: 12400, load: 1, boost: 1, shifts: 0 });
        vBase.render(warm, { ...SILENT, engineProfile: 2, rpm: 12400, load: 1, boost: 1, shifts: 0 });
      }

      const len = Math.round(RATE * 0.12);
      const shiftRec = new Float32Array(len);
      const baseRec = new Float32Array(len);
      for (let i = 0; i < len; i += 128) {
        const n = Math.min(128, len - i);
        vShift.render(shiftRec.subarray(i, i + n), { ...SILENT, engineProfile: 2, rpm: 11200, load: 1, boost: 1, shifts: 1 });
        vBase.render(baseRec.subarray(i, i + n), { ...SILENT, engineProfile: 2, rpm: 11200, load: 1, boost: 1, shifts: 0 });
      }

      const win25 = Math.round(RATE * 0.025);
      const winLateStart = Math.round(RATE * 0.055);
      const shiftEarly = shiftRec.subarray(0, win25);
      const baseEarly = baseRec.subarray(0, win25);
      const shiftLate = shiftRec.subarray(winLateStart, winLateStart + win25);

      const crackBand = [1450, 1950, 2900, 4100];
      expect(bandEnergy(shiftEarly, crackBand)).toBeGreaterThan(bandEnergy(baseEarly, crackBand) * 1.45);
      // Ultra-crisp: transient decays back toward steady-state well after 25 ms
      expect(bandEnergy(shiftEarly, crackBand)).toBeGreaterThan(bandEnergy(shiftLate, crackBand) * 1.35);

      // 2) Sharp high-RPM lift-off exhaust overrun rasp
      const vLift = new CarVoice(RATE);
      for (let i = 0; i < 250; i++) {
        vLift.render(warm, { ...SILENT, engineProfile: 2, rpm: 12200, load: 1, boost: 0.9 });
      }
      const liftOverrun = new Float32Array(Math.round(RATE * 0.4));
      for (let i = 0; i < liftOverrun.length; i += 128) {
        const n = Math.min(128, liftOverrun.length - i);
        vLift.render(liftOverrun.subarray(i, i + n), { ...SILENT, engineProfile: 2, rpm: 11000, load: 0.02, boost: 0.08 });
      }
      const idleCoast = listen({ engineProfile: 2, rpm: 4200, load: 0.02, boost: 0.05 }).subarray(0, liftOverrun.length);
      const raspBand = [1500, 2100, 2700, 3200];
      expect(bandEnergy(liftOverrun, raspBand)).toBeGreaterThan(bandEnergy(idleCoast, raspBand) * 3.0);
    } finally {
      rand.mockRestore();
    }
  });

  it('stays strictly bounded (|s| <= 1.5), finite, and DC-free across 4,200..13,800 RPM and live profile switches', () => {
    const rand = seededRandom(13800);
    try {
      const rpms = [4200, 6500, 9000, 11500, 12500, 13800];
      for (const rpm of rpms) {
        const steady = listen({ engineProfile: 2, rpm, load: 1, boost: 1, speed: 85 });
        let peak = 0;
        let sum = 0;
        for (let i = 0; i < steady.length; i++) {
          const v = steady[i];
          expect(Number.isFinite(v)).toBe(true);
          const a = Math.abs(v);
          if (a > peak) peak = a;
          sum += v;
        }
        expect(peak).toBeLessThanOrEqual(1.5);
        expect(peak).toBeGreaterThan(0.2);
        expect(Math.abs(sum / steady.length)).toBeLessThan(0.01);
      }

      // Extreme stress sweep: idle -> redline -> upshift cracks -> lift-off overrun + road/skid/gravel
      const voice = new CarVoice(RATE);
      const block = new Float32Array(128);
      let maxPeak = 0;
      for (let i = 0; i < 400; i++) {
        const phase = i % 80;
        const rpm = phase < 20 ? 4200 : phase < 50 ? 13800 : 11200;
        const load = phase < 20 ? 0.08 : phase < 50 ? 1 : 0.01;
        voice.render(block, {
          ...SILENT,
          engineProfile: 2,
          rpm,
          load,
          boost: phase < 20 ? 0.05 : 1,
          shifts: i >> 4,
          speed: 95,
          skid: phase < 50 ? 0.9 : 0.4,
          slide: 18,
          rough: 0.8,
          dirtIntensity: 0.6,
          gravelSpray: 0.7,
        });
        for (let k = 0; k < block.length; k++) {
          const v = block[k];
          expect(Number.isFinite(v)).toBe(true);
          const a = Math.abs(v);
          if (a > maxPeak) maxPeak = a;
        }
      }
      expect(maxPeak).toBeLessThanOrEqual(1.5);

      // Live profile switching across all three profiles (0 <-> 1 <-> 2)
      const switcher = new CarVoice(RATE);
      for (let i = 0; i < 180; i++) {
        const p = Math.floor(i / 20) % 3;
        switcher.render(block, {
          ...SILENT,
          engineProfile: p,
          rpm: p === 2 ? 12500 : p === 1 ? 7200 : 6200,
          load: i % 10 < 6 ? 1 : 0.02,
          boost: 0.95,
          shifts: i >> 4,
          speed: 70,
        });
        for (let k = 0; k < block.length; k++) {
          expect(Number.isFinite(block[k])).toBe(true);
          expect(Math.abs(block[k])).toBeLessThanOrEqual(1.5);
        }
      }

      // CarAudio maps RED_BULL_RB19 (engineSound === 'f1-v6') -> engineProfile = 2
      const car = new Vehicle(RED_BULL_RB19, FLAT);
      car.reset(0, 0, 0);
      const audio = new CarAudio();
      let sent: SoundState = { ...SILENT };
      (audio as unknown as { car: { port: { postMessage(m: SoundState): void } } }).car = {
        port: { postMessage(m: SoundState) { sent = { ...m }; } },
      };
      audio.update(car);
      expect(sent.engineProfile).toBe(2);
    } finally {
      rand.mockRestore();
    }
  });
});
