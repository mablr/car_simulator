import { Filter, noise, TWO_PI } from './voice';

type Take = Float32Array<ArrayBuffer>;

/** Blend the end of a take into its start, so that it can go round without a click */
function round(take: Take, rate: number): Take {
  const n = Math.round(rate * 0.25);
  const out = take.slice(0, take.length - n);
  for (let i = 0; i < n; i++) {
    const t = i / n;
    out[i] = take[i] * Math.sqrt(t) + take[out.length + i] * Math.sqrt(1 - t);
  }
  return out;
}

function level(out: Take, peak = 1): Take {
  let most = 1e-6;
  for (const v of out) most = Math.max(most, Math.abs(v));
  for (let i = 0; i < out.length; i++) out[i] *= peak / most;
  return out;
}

/** Air in trees and around corners: deep noise whose colour wanders */
export function wind(rate: number): Take {
  const out = new Float32Array(Math.round(rate * 6.25));
  let [a, b, c] = [0, 0, 0];
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const open = 0.018 + 0.012 * Math.sin(TWO_PI * t / 3) + 0.006 * Math.sin(TWO_PI * t / 1.2 + 1);
    a += (noise() - a) * open;
    b += (a - b) * open * 1.6;
    c += (b - c) * 0.0015;
    out[i] = (b - c) * (0.75 + 0.25 * Math.sin(TWO_PI * t / 2 + 2));
  }
  return level(round(out, rate), 0.8);
}

/** Rain on the road: a hiss with single drops in it */
export function rain(rate: number): Take {
  const out = new Float32Array(Math.round(rate * 3.25));
  let [low, slow] = [0, 0];
  for (let i = 0; i < out.length; i++) {
    const n = noise();
    low += (n - low) * 0.42;
    slow += (low - slow) * 0.06;
    out[i] = (low - slow) * 0.28;
  }
  for (let d = 0; d < 900; d++) {
    const from = Math.floor(Math.random() * (out.length - rate * 0.02));
    const [pitch, ring, loud] = [900 + 3800 * Math.random(), 0.0012 + 0.0035 * Math.random(), 0.05 + 0.4 * Math.random() ** 4];
    for (let i = 0; i < ring * 5 * rate; i++) out[from + i] += loud * Math.exp(-i / rate / ring) * Math.sin((TWO_PI * pitch * i) / rate);
  }
  return level(round(out, rate), 0.8);
}

/** Waves on a beach, each a rush that builds, breaks and drains away through the sand */
export function surf(rate: number): Take {
  const out = new Float32Array(Math.round(rate * 14.25));
  let [low, deep, fizz] = [0, 0, 0];
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const n = noise();
    const swell = (every: number, at: number) => {
      const w = (((t + at) % every) + every) % every / every;
      return w < 0.22 ? (w / 0.22) ** 2 : Math.exp(-(w - 0.22) * 4.6);
    };
    const [one, two] = [swell(7, 0), swell(4.6666, 2) * 0.55];
    const open = 0.02 + 0.2 * (one + two);
    low += (n - low) * open;
    deep += (low - deep) * 0.004;
    fizz += (n - fizz) * 0.6;
    out[i] = (low - deep) * (0.2 + one + two) + (n - fizz) * 0.05 * Math.max(one, two) ** 2;
  }
  return level(round(out, rate), 0.9);
}

/** A field of crickets on a warm night */
export function crickets(rate: number): Take {
  const out = new Float32Array(Math.round(rate * 4));
  for (let c = 0; c < 7; c++) {
    const pitch = 3900 + 900 * Math.random(), loud = 0.12 + 0.5 * Math.random() ** 2;
    const chirps = 4 + Math.floor(Math.random() * 5), late = Math.random();
    for (let k = 0; k < chirps; k++) for (let p = 0; p < 3; p++) {
      const start = ((k + late) / chirps) * 3.9 + p * 0.024;
      const from = Math.floor(start * rate), n = Math.floor(0.017 * rate);
      for (let i = 0; i < n && from + i < out.length; i++) out[from + i] += loud * Math.sin((Math.PI * i) / n) ** 2 * Math.sin((TWO_PI * pitch * i) / rate);
    }
  }
  return level(out, 0.5);
}

/** A few notes of some small bird; every take is another one */
export function song(rate: number): Take {
  const out = new Float32Array(Math.round(rate * 1.3));
  const base = 2300 + 2600 * Math.random(), notes = 2 + Math.floor(Math.random() * 6), kind = Math.random();
  let at = 0;
  for (let k = 0; k < notes; k++) {
    const long = 0.05 + 0.1 * Math.random(), pitch = base * (0.85 + 0.4 * Math.random());
    const bend = (Math.random() - 0.5) * 1400, trill = kind > 0.6 ? 34 : 0;
    const from = Math.floor(at * rate), n = Math.floor(long * rate);
    let phase = 0;
    for (let i = 0; i < n && from + i < out.length; i++) {
      const t = i / n;
      phase += (TWO_PI * (pitch + bend * t + (trill ? 380 * Math.sin(TWO_PI * trill * (i / rate)) : 0))) / rate;
      out[from + i] += Math.sin(Math.PI * t) ** 1.5 * (Math.sin(phase) + 0.16 * Math.sin(2 * phase));
    }
    at += long + 0.03 + 0.09 * Math.random();
  }
  return level(out, 0.7);
}

/** A crack, then the long roll that comes back from the clouds */
export function thunder(rate: number): Take {
  const out = new Float32Array(Math.round(rate * 6));
  let [low, deep] = [0, 0];
  const rolls = Array.from({ length: 9 }, (_, i) => [i * 0.42 * Math.random() + i * 0.2, 0.3 + 0.7 * Math.random(), 0.25 + 0.5 * Math.random()]);
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    let loud = 1.1 * Math.exp(-t / 0.12);
    for (const [at, high, long] of rolls) if (t > at) loud += high * Math.min(1, (t - at) * 9) * Math.exp(-(t - at) / long) * 0.75;
    const open = 0.012 + 0.2 * Math.exp(-t / 0.16);
    low += (noise() - low) * open;
    deep += (low - deep) * 0.0012;
    out[i] = (low - deep) * loud * Math.min(1, (6 - t) * 2);
  }
  return level(out);
}

/** A tonne of car plunging into deep water: surface slap, cavity plunge, rising spray curtain and falling droplets */
export function splash(rate: number): Take {
  const dur = 1.5;
  const out = new Float32Array(Math.round(rate * dur));
  const slapLo = new Filter(rate, 680, 0.8);
  const slapHi = new Filter(rate, 1650, 0.7);
  const plunge = new Filter(rate, 185, 0.95);
  const dcBlock = new Filter(rate, 45, 0.7);
  const sprayLo = new Filter(rate, 1400, 0.65);
  const sprayHi = new Filter(rate, 2800, 0.6);

  let turb = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const n = noise();
    turb += (noise() - turb) * (90 / rate);
    const mod = 0.78 + 0.22 * Math.tanh(turb * 4);

    // Sharp surface impact slap (first ~70 ms)
    const slapEnv = Math.min(1, t / 0.005) * Math.exp(-t / 0.065);
    const slap = (slapLo.run(n) * 1.15 + slapHi.run(n) * 0.7) * slapEnv;

    // Warm displaced water cavity plunge (no DC / sub-45 Hz rumble)
    const plungeEnv = Math.min(1, t / 0.014) * Math.exp(-t / 0.17);
    const cavity = plunge.run(n) * plungeEnv * 1.35;

    // Rushing sheet of thrown water opening and draining away
    const curtainEnv = Math.min(1, t / 0.09) * Math.exp(-t / 0.44);
    const curtain = (sprayLo.run(n) * 0.85 + sprayHi.run(n) * 0.42) * curtainEnv * mod;

    let sample = slap + cavity + curtain;
    dcBlock.run(sample);
    sample -= dcBlock.low;
    out[i] = sample;
  }

  // Water droplets & small bubbles falling back onto the surface (subtle Minnaert rising chirps)
  for (let d = 0; d < 45; d++) {
    const start = 0.16 + Math.random() ** 1.25 * 1.15;
    const from = Math.floor(start * rate);
    const ring = 0.007 + 0.011 * Math.random();
    const len = Math.min(Math.floor(ring * 5 * rate), out.length - from);
    if (len <= 0) continue;
    const f0 = 480 + 720 * Math.random();
    const rise = 0.45 + 0.25 * Math.random();
    const loud = (0.04 + 0.1 * Math.random() ** 2) * Math.exp(-(start - 0.16) / 0.65);
    let phase = 0;
    for (let i = 0; i < len; i++) {
      const lt = i / rate;
      const freq = f0 * (1 + rise * (1 - Math.exp(-lt / ring)));
      phase += (TWO_PI * freq) / rate;
      out[from + i] += loud * Math.min(1, lt / 0.0015) * Math.exp(-lt / ring) * Math.sin(phase);
    }
  }

  // Clean 40 ms fade-out at tail
  const fade = Math.min(out.length, Math.round(rate * 0.04));
  for (let i = 0; i < fade; i++) {
    const k = out.length - fade + i;
    out[k] *= (fade - 1 - i) / fade;
  }
  return level(out);
}

/** A tyre hitting a shallow road puddle: brisk hydro-whoosh and arch slap, with no deep-water boom */
export function puddle(rate: number): Take {
  const dur = 0.48;
  const out = new Float32Array(Math.round(rate * dur));
  const whooshMid = new Filter(rate, 1450, 0.75);
  const whooshHi = new Filter(rate, 3600, 0.65);
  const arch = new Filter(rate, 340, 1.1);
  const hpCut = new Filter(rate, 115, 0.7);

  let turb = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const n = noise();
    turb += (noise() - turb) * (140 / rate);
    const mod = 0.8 + 0.2 * Math.sin(TWO_PI * 22 * t) * Math.tanh(turb * 5);

    // Smooth 18 ms tyre hydro-whoosh entry & ~130 ms spray tail
    const whooshEnv = Math.min(1, t / 0.018) * Math.exp(-t / 0.13);
    const whoosh = (whooshMid.run(n) * 1.1 + whooshHi.run(n) * 0.82) * whooshEnv * mod;

    // Gentle wheel-arch splash slap (tight mid-low, zero sub-115 Hz cannonball boom)
    const archEnv = Math.min(1, t / 0.008) * Math.exp(-t / 0.048);
    const slap = arch.run(n) * archEnv * 0.72;

    let sample = whoosh + slap;
    hpCut.run(sample);
    sample -= hpCut.low;
    out[i] = sample;
  }

  // Fine bright micro-droplet ticks striking the wheel arch & sill
  for (let d = 0; d < 35; d++) {
    const start = 0.01 + Math.random() ** 1.3 * 0.36;
    const from = Math.floor(start * rate);
    const decay = 0.0012 + 0.0024 * Math.random();
    const len = Math.min(Math.floor(decay * 6 * rate), out.length - from);
    if (len <= 0) continue;
    const drop = new Filter(rate, 2200 + 3000 * Math.random(), 1.1);
    const loud = (0.14 + 0.32 * Math.random() ** 2) * Math.exp(-start / 0.18);
    for (let i = 0; i < len; i++) {
      const lt = i / rate;
      out[from + i] += loud * Math.exp(-lt / decay) * drop.run(noise());
    }
  }

  // Clean 35 ms fade-out at tail
  const fade = Math.min(out.length, Math.round(rate * 0.035));
  for (let i = 0; i < fade; i++) {
    const k = out.length - fade + i;
    out[k] *= (fade - 1 - i) / fade;
  }
  return level(out, 0.92);
}

/** A flock taking off */
export function wings(rate: number): Take {
  const out = new Float32Array(Math.round(rate * 1.4));
  for (let b = 0; b < 7; b++) {
    let [low, slow, at] = [0, 0, 0.12 * Math.random()];
    const every = 0.075 + 0.03 * Math.random();
    for (; at < 1.2; at += every * (0.9 + 0.2 * Math.random())) {
      const from = Math.floor(at * rate), n = Math.floor(0.045 * rate), loud = (0.3 + Math.random()) * Math.exp(-at * 1.7);
      for (let i = 0; i < n; i++) {
        low += (noise() - low) * 0.22;
        slow += (low - slow) * 0.03;
        out[from + i] += (low - slow) * loud * Math.sin((Math.PI * i) / n) ** 2;
      }
    }
  }
  return level(out);
}

/** What there is to hear besides the car, each 0..1 */
export interface Surroundings {
  wind: number;
  rain: number;
  surf: number;
  /** How dark it is */
  night: number;
  /** How green the place is: crickets and birds need it */
  green: number;
  /** m/s */
  speed: number;
}

const BEDS = { wind, rain, surf, crickets };

/** The sounds of the place: a few takes that go round, turned up and down, and now and then a bird */
export class Ambience {
  private readonly gains: Partial<Record<keyof typeof BEDS, GainNode>> = {};
  private readonly songs: AudioBuffer[] = [];
  private hush?: BiquadFilterNode;
  private due = 0;
  private nextSong = 2;

  /** @param later runs a job when there is time for it */
  constructor(private readonly ctx: AudioContext, private readonly to: AudioNode, record: (take: Take) => AudioBuffer, later: (job: () => void) => void) {
    // Air rushing past at speed is brighter than a breeze
    this.hush = ctx.createBiquadFilter();
    this.hush.frequency.value = 900;
    this.hush.connect(to);
    for (const name of Object.keys(BEDS) as (keyof typeof BEDS)[]) later(() => {
      const source = ctx.createBufferSource();
      source.buffer = record(BEDS[name](ctx.sampleRate));
      source.loop = true;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      source.connect(gain).connect(name === 'wind' ? this.hush! : to);
      source.start();
      this.gains[name] = gain;
    });
    for (let i = 0; i < 6; i++) later(() => this.songs.push(record(song(ctx.sampleRate))));
  }

  update(dt: number, s: Surroundings) {
    this.due -= dt;
    this.nextSong -= dt;
    if (this.nextSong < 0) {
      this.nextSong = 0.4 + Math.random() * 5;
      if (s.green > 0.1 && s.night < 0.4 && s.rain < 0.2) this.sing(s.green * Math.max(0, 1 - s.speed / 22));
    }
    if (this.due > 0) return;
    this.due = 0.15;
    const now = this.ctx.currentTime;
    const rush = Math.min(1, (s.speed / 62) ** 2);
    this.hush!.frequency.setTargetAtTime(500 + 3200 * rush, now, 0.2);
    const quiet = 1 / (1 + s.speed / 25);
    const set = (name: keyof typeof BEDS, v: number) => this.gains[name]?.gain.setTargetAtTime(v, now, 0.3);
    set('wind', Math.min(0.9, 0.035 + 0.1 * s.wind + 0.6 * rush));
    set('rain', s.rain * (0.34 + 0.16 * Math.min(1, s.speed / 30)));
    set('surf', s.surf * 0.5);
    set('crickets', s.green * Math.max(0, s.night - 0.3) * (1 - Math.min(1, s.rain * 3)) * 0.13 * quiet);
  }

  private sing(loud: number) {
    const buffer = this.songs[Math.floor(Math.random() * this.songs.length)];
    if (!buffer || loud < 0.02) return;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 0.9 + Math.random() * 0.25;
    const gain = this.ctx.createGain();
    gain.gain.value = loud * (0.02 + 0.1 * Math.random() ** 2);
    const side = this.ctx.createStereoPanner();
    side.pan.value = Math.random() * 1.8 - 0.9;
    source.connect(gain).connect(side).connect(this.to);
    source.start();
  }
}
