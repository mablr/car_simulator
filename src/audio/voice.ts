/** What the car is doing, as far as the ear is concerned */
export interface SoundState {
  rpm: number;
  /** Air charge in the cylinders, 0..1 */
  load: number;
  /** Charge the turbo can supply, 0..1 */
  boost: number;
  /** Counts gear changes under power */
  shifts: number;
  /** m/s */
  speed: number;
  /** How hard the tyres scrub, 0..1, and how fast, m/s */
  skid: number;
  slide: number;
  /** Share of the wheels on cobbles or grass, 0..1 */
  rough: number;
}

export const SILENT: SoundState = { rpm: 0, load: 0, boost: 0, shifts: 0, speed: 0, skid: 0, slide: 0, rough: 0 };

const noise = () => Math.random() * 2 - 1;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const limit = (v: number) => Math.min(Math.max(v, 0), 1);

/** Resonant filter that can be retuned at any moment without clicking */
class Filter {
  private s1 = 0;
  private s2 = 0;
  private g = 0;
  private k = 1;
  low = 0;

  constructor(private readonly rate: number, frequency: number, q = 0.7) {
    this.tune(frequency, q);
  }

  tune(frequency: number, q = 1 / this.k) {
    this.g = Math.tan((Math.PI * Math.min(frequency, this.rate * 0.45)) / this.rate);
    this.k = 1 / q;
  }

  /** Returns the band around the frequency; `low` holds what lies below it */
  run(x: number) {
    const { g, k } = this;
    const band = (this.s1 + g * (x - this.s2)) / (1 + g * (g + k));
    this.low = this.s2 + g * band;
    this.s1 = 2 * band - this.s1;
    this.s2 = 2 * this.low - this.s2;
    return band * k;
  }
}

/** A pipe: what goes in comes back from the far end a little later, duller and weaker */
class Pipe {
  private readonly line: Float32Array;
  private at = 0;
  private dull = 0;

  constructor(rate: number, seconds: number, private readonly reflection: number, private readonly damping: number) {
    this.line = new Float32Array(Math.max(1, Math.round(rate * seconds)));
  }

  run(x: number) {
    this.dull += (this.line[this.at] - this.dull) * this.damping;
    const out = x + this.dull * this.reflection;
    this.line[this.at] = out;
    this.at = (this.at + 1) % this.line.length;
    return out;
  }
}

/** Firing strength of each cylinder and how long its pulse takes to reach the collector, s. No two are alike. */
const CYLINDERS = [[1, 0.0006], [0.93, 0.0009], [1.05, 0.0007], [0.96, 0.0013]];

/**
 * Turbocharged four, heard from behind. Every cylinder sends a pressure pulse down the exhaust once
 * per two crank turns. Pipes and silencer have fixed resonances, which the pulses sweep through as
 * revs rise: that, and the small differences between pulses, is what separates an engine from a tone.
 */
class EngineVoice {
  private phase = 0;
  private rpm = 0;
  private load = 0;
  /** Unburnt fuel and hot pipes left over from pulling hard */
  private heat = 0;
  private spool = 0;
  private armed = false;
  private dump = 0;
  private time = 0;
  private shifts = 0;
  private pop = 0;
  private turbine = 0;
  private readonly strength = [1, 1, 1, 1];
  private readonly collector = new Float32Array(256);
  private at = 0;
  private readonly exhaust: Pipe;
  private readonly tailpipe: Pipe;
  private readonly plenum: Pipe;
  private readonly body: [filter: Filter, level: number][];
  private readonly rasp: Filter;
  private readonly hiss: Filter;
  private readonly roar: [Filter, Filter];
  private readonly muffler: Filter;
  private readonly whoosh: Filter;
  private readonly valve: Filter;
  private readonly rumble: Filter;

  constructor(private readonly rate: number) {
    this.exhaust = new Pipe(rate, 0.0092, -0.42, 0.35);
    this.tailpipe = new Pipe(rate, 0.0031, 0.3, 0.5);
    this.plenum = new Pipe(rate, 0.0022, -0.5, 0.4);
    this.body = [[95, 1, 0.8], [215, 1.2, 1.7], [430, 1.8, 1.05], [820, 1.6, 0.95], [1650, 1.3, 0.75], [2900, 1.2, 0.45]].map(([f, q, level]) => [new Filter(rate, f, q), level]);
    this.rasp = new Filter(rate, 1300, 0.8);
    this.hiss = new Filter(rate, 3800, 0.6);
    this.roar = [new Filter(rate, 290, 2.2), new Filter(rate, 640, 2)];
    this.muffler = new Filter(rate, 900);
    this.whoosh = new Filter(rate, 2500, 1.2);
    this.valve = new Filter(rate, 1700, 0.9);
    this.rumble = new Filter(rate, 30);
  }

  /** Slow-moving parts, once per block */
  prepare(s: SoundState, dt: number) {
    if (s.shifts !== this.shifts) {
      this.shifts = s.shifts;
      if (s.load > 0.4) this.pop = 1; // the bark between gears
    }
    this.heat += (s.load - this.heat) * (1 - Math.exp(-dt / (s.load > this.heat ? 0.5 : 1.3)));
    const spin = s.boost * limit((s.rpm - 1200) / 3200);
    this.spool += (spin - this.spool) * (1 - Math.exp(-dt / 0.3));
    // Lifting off leaves the turbo pushing against a closed throttle: the valve lets it out
    if (s.load > 0.6) this.armed = true;
    else if (this.armed && s.load < 0.2) {
      this.armed = false;
      if (this.spool > 0.3) this.dump = this.spool;
    }
    this.dump *= Math.exp(-dt / 0.13);
    this.muffler.tune(mix(900, 1500, limit(s.rpm / 6800)) + 4500 * this.load);
    this.whoosh.tune(1400 + 2600 * this.spool);
    this.valve.tune(900 + 1700 * this.dump);
  }

  step(s: SoundState) {
    const { rate, collector } = this;
    this.time += 1 / rate;
    this.rpm += (s.rpm - this.rpm) * (50 / rate);
    this.load += (s.load - this.load) * (60 / rate);
    const { rpm, load } = this;
    this.phase = (this.phase + rpm / 120 / rate) % 1;

    // Hard-worked cylinders open on higher pressure, so the pulse is stronger and steeper
    const width = Math.min((mix(0.0009, 0.00028, load) * rpm) / 120, 0.03);
    let push = 0;
    for (let i = 0; i < 4; i++) {
      const age = (this.phase + i / 4) % 1;
      if (age < rpm / 120 / rate) {
        // At idle, combustion varies more from one cycle to the next
        this.strength[i] = CYLINDERS[i][0] * (1 + noise() * mix(0.16, 0.05, limit(rpm / 3000)));
        const overrun = load < 0.12 && rpm > 2600 ? this.heat : 0;
        if (Math.random() < overrun * 0.13) this.pop = Math.max(this.pop, 0.4 + 0.6 * Math.random());
      }
      const x = age / width;
      if (!(x < 14)) continue;
      const pulse = x * Math.exp(1 - x) * this.strength[i];
      push += pulse;
      collector[(this.at + Math.round(CYLINDERS[i][1] * rate)) & 255] += pulse;
    }
    const gas = collector[this.at];
    collector[this.at] = 0;
    this.at = (this.at + 1) & 255;

    const force = 0.3 + 1.1 * load;
    this.pop *= 1 - 95 / rate;
    const bang = this.pop * (0.7 + 0.8 * noise());
    // Fast gas tears at the pipe walls, in time with the pulses
    const torn = noise() * gas * (0.1 + 0.5 * load);
    let x = this.tailpipe.run(this.exhaust.run(gas * force + torn * 0.35 + bang));
    this.rumble.run(x);
    x -= this.rumble.low; // no standing pressure

    let sound = 0;
    for (const [filter, level] of this.body) sound += filter.run(x) * level;
    this.muffler.run(sound + this.rasp.run(x) * 0.5 * load);
    sound = this.muffler.low;

    // The engine sits behind the seats, so its breathing is heard too
    const breath = this.plenum.run((push - 0.35) * (0.05 + load) + noise() * push * 0.25 * load);
    sound += (this.roar[0].run(breath) * 0.6 + this.roar[1].run(breath) * 0.7) * (0.25 + 0.75 * limit(rpm / 5000));
    sound += this.hiss.run(noise() * push) * (0.035 + 0.05 * limit(rpm / 6000)); // valves and injectors

    this.turbine = (this.turbine + (3200 + 6200 * this.spool) / rate) % 1;
    sound += Math.sin(this.turbine * 2 * Math.PI) * 0.022 * this.spool ** 2;
    sound += this.whoosh.run(noise()) * 0.2 * this.spool * load;
    if (this.dump > 0.01) sound += this.valve.run(noise()) * this.dump * (0.75 + 0.35 * Math.sin(this.time * 2 * Math.PI * 27));
    return sound * limit(rpm / 400);
  }
}

/** Tyres on the road, and air over the body */
class RoadVoice {
  private skid = 0;
  private speed = 0;
  private slide = 0;
  private rough = 0;
  private wander = 0;
  private flutter = 0;
  private gust = 0;
  private cycle = 0;
  private readonly squeal: Filter[];
  private readonly scrub: Filter;
  private readonly roll: Filter;
  private readonly wind: Filter;
  private readonly stones: Filter;

  constructor(private readonly rate: number) {
    this.squeal = [820, 1580, 2450].map((f) => new Filter(rate, f, 9));
    this.scrub = new Filter(rate, 420, 0.8);
    this.roll = new Filter(rate, 180, 0.6);
    this.wind = new Filter(rate, 500, 0.5);
    this.stones = new Filter(rate, 95, 1.2);
  }

  prepare(s: SoundState, dt: number) {
    const ease = 1 - Math.exp(-dt / 0.045);
    this.skid += (s.skid - this.skid) * ease;
    this.slide += (s.slide - this.slide) * ease;
    this.rough += (s.rough - this.rough) * ease;
    this.speed += (s.speed - this.speed) * ease;
    this.wander += (noise() - this.wander) * (1 - Math.exp(-dt / 0.06));
    this.gust += (noise() - this.gust) * (1 - Math.exp(-dt / 0.4));
    const pitch = (640 + 18 * Math.min(this.slide, 18)) * (1 + 0.5 * this.wander);
    this.squeal.forEach((f, i) => f.tune(pitch * [1, 1.93, 2.98][i]));
    this.wind.tune(250 + 16 * this.speed);
    this.roll.tune(120 + 9 * this.speed);
  }

  step() {
    const { rate, skid, speed, rough } = this;
    const white = noise();
    const pace = Math.min(speed / 60, 1.2);
    let sound = this.roll.run(white) * 0.2 * pace ** 0.8 * (1 + rough);
    // Cobbles drum at the rate the wheels meet them
    this.cycle = (this.cycle + speed / 0.15 / rate) % 1;
    sound += this.stones.run((this.cycle < 0.3 ? 1 : 0) * (0.6 + white)) * 0.55 * rough * Math.min(speed / 9, 1);
    sound += this.wind.run(noise()) * 0.6 * pace ** 2 * (1 + 0.8 * this.gust);
    if (skid > 0.002) {
      // Rubber sticks and slips: a rough, wandering note with overtones, over the scrape itself
      const pitch = (640 + 18 * Math.min(this.slide, 18)) * (1 + 0.5 * this.wander);
      this.flutter = (this.flutter + (pitch * (1 + 0.12 * white)) / rate) % 1;
      const grab = (this.flutter * 2 - 1) * 0.35 + white * 0.65;
      const tone = this.squeal[0].run(grab) + this.squeal[1].run(grab) * 0.55 + this.squeal[2].run(grab) * 0.3;
      sound += skid * (tone * 0.5 + this.scrub.run(white) * 0.35);
    }
    return sound;
  }
}

/** Everything that sounds without a break, one sample at a time. Runs in the audio thread. */
export class CarVoice {
  private readonly engine: EngineVoice;
  private readonly road: RoadVoice;

  constructor(private readonly rate: number) {
    this.engine = new EngineVoice(rate);
    this.road = new RoadVoice(rate);
  }

  render(out: Float32Array, state: SoundState) {
    this.engine.prepare(state, out.length / this.rate);
    this.road.prepare(state, out.length / this.rate);
    for (let i = 0; i < out.length; i++) out[i] = Math.tanh(this.engine.step(state) * 0.75) * 0.8 + this.road.step();
  }
}

/** One crash: a heavy thud, then sheet metal buckling and small parts rattling */
export function crash(rate: number) {
  const out = new Float32Array(Math.round(rate * 1.2));
  const burst = (start: number, level: number, frequency: number, decay: number, dirt: number) => {
    const from = Math.floor(start * rate);
    const n = Math.min(Math.floor(decay * 6 * rate), out.length - from);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      out[from + i] += level * Math.exp(-t / decay) * Math.min(1, t * 2500) * (Math.sin(2 * Math.PI * frequency * t) * (1 - dirt) + noise() * dirt);
    }
  };
  burst(0, 0.9, 58, 0.09, 0.05);
  burst(0, 0.5, 135, 0.05, 0.35);
  burst(0, 0.4, 900, 0.035, 0.95);
  for (let i = 0; i < 60; i++) {
    const start = -Math.log(1 - Math.random() * 0.97) * 0.14;
    const pitch = 260 * 2 ** (Math.random() * 4.3);
    burst(start, (0.3 * Math.random() * Math.exp(-start / 0.3)) / (1 + pitch / 2500), pitch, 0.006 + 0.03 * Math.random(), 0.3 + 0.5 * Math.random());
  }
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return out.map((v) => v / peak);
}

/** A tyre letting go: a sharp crack, a boom from the wheel arch and the rest of the air rushing out */
export function burst(rate: number) {
  let low = 0;
  const out = new Float32Array(Math.round(rate * 0.6)).map((_, i) => {
    const t = i / rate;
    const hiss = noise();
    low += (hiss - low) * 0.25;
    return hiss * Math.exp(-t / 0.006) + 1.6 * low * Math.exp(-t / 0.045) + 0.7 * Math.sin(2 * Math.PI * 85 * t) * Math.exp(-t / 0.05) + 0.1 * hiss * Math.exp(-t / 0.18);
  });
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return out.map((v) => v / peak);
}
