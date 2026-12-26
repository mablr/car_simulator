import { noise, TWO_PI } from './voice';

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

/** A tonne of car on water: a slap, then what it threw up coming down again */
export function splash(rate: number): Take {
  const out = new Float32Array(Math.round(rate * 1.9));
  let [low, slow, body] = [0, 0, 0];
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const n = noise();
    const open = 0.05 + 0.4 * Math.exp(-t / 0.3);
    low += (n - low) * open;
    slow += (low - slow) * 0.01;
    body += (n - body) * 0.012;
    out[i] = (low - slow) * (Math.min(1, t * 300) * Math.exp(-t / 0.22) + 0.5 * Math.min(1, t * 3) * Math.exp(-t / 0.5)) + body * 7 * Math.exp(-t / 0.09);
  }
  return level(out);
}

/** Two notes at once, as all car horns have */
export function horn(rate: number): Take {
  const out = new Float32Array(Math.round(rate * 0.62));
  let low = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const reed = (f: number) => Math.tanh(3 * Math.sin(TWO_PI * f * t) + 1.2 * Math.sin(TWO_PI * 2 * f * t));
    low += (reed(415) + reed(523) - low) * 0.32;
    out[i] = low * Math.min(1, t * 90) * Math.min(1, (0.62 - t) * 40);
  }
  return level(out);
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
