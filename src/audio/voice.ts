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
  /** Loose dirt / gravel rolling & drifting intensity, 0..1 */
  dirtIntensity?: number;
  /** Sharp gravel stone-spray intensity off driven/sliding wheels, 0..1 */
  gravelSpray?: number;
}

export const SILENT: SoundState = {
  rpm: 0, load: 0, boost: 0, shifts: 0, speed: 0, skid: 0, slide: 0, rough: 0, dirtIntensity: 0, gravelSpray: 0,
};

const noise = () => Math.random() * 2 - 1;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const limit = (v: number) => Math.min(Math.max(v, 0), 1);

/** Resonant filter that can be retuned at any moment without clicking */
class Filter {
  private s1 = 0;
  private s2 = 0;
  private g = 0;
  private k = 1;
  private invDenom = 1;
  private readonly maxFreq: number;
  private readonly piOverRate: number;
  low = 0;

  constructor(rate: number, frequency: number, q = 0.7) {
    this.maxFreq = rate * 0.45;
    this.piOverRate = Math.PI / rate;
    this.tune(frequency, q);
  }

  tune(frequency: number, q = 1 / this.k) {
    const g = Math.tan(this.piOverRate * (frequency < this.maxFreq ? frequency : this.maxFreq));
    const k = 1 / q;
    this.g = g;
    this.k = k;
    this.invDenom = 1 / (1 + g * (g + k));
  }

  /** Returns the band around the frequency; `low` holds what lies below it */
  run(x: number) {
    const g = this.g;
    const band = (this.s1 + g * (x - this.s2)) * this.invDenom;
    const low = this.s2 + g * band;
    this.low = low;
    this.s1 = 2 * band - this.s1;
    this.s2 = 2 * low - this.s2;
    return band * this.k;
  }
}

/** A pipe: what goes in comes back from the far end a little later, duller and weaker */
class Pipe {
  private readonly line: Float32Array;
  private readonly len: number;
  private at = 0;
  private dull = 0;

  constructor(rate: number, seconds: number, private readonly reflection: number, private readonly damping: number) {
    this.len = Math.max(1, Math.round(rate * seconds));
    this.line = new Float32Array(this.len);
  }

  run(x: number) {
    this.dull += (this.line[this.at] - this.dull) * this.damping;
    const out = x + this.dull * this.reflection;
    this.line[this.at] = out;
    const next = this.at + 1;
    this.at = next === this.len ? 0 : next;
    return out;
  }
}

/** Firing strength of each cylinder and how long its pulse takes to reach the collector, s. No two are alike. */
const CYLINDERS = [[1, 0.0006], [0.93, 0.0009], [1.05, 0.0007], [0.96, 0.0013]] as const;
const TWO_PI = Math.PI * 2;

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
  private readonly strength = new Float64Array([1, 1, 1, 1]);
  private readonly cylGain = new Float64Array(4);
  private readonly cylDelay = new Int32Array(4);
  private readonly collector = new Float32Array(256);
  private at = 0;
  private readonly invRate: number;
  private readonly inv120Rate: number;
  private readonly rpmAlpha: number;
  private readonly loadAlpha: number;
  private readonly popDecay: number;
  private readonly exhaust: Pipe;
  private readonly tailpipe: Pipe;
  private readonly plenum: Pipe;
  private readonly bodyFilters: Filter[];
  private readonly bodyLevels: Float64Array;
  private readonly rasp: Filter;
  private readonly hiss: Filter;
  private readonly roar0: Filter;
  private readonly roar1: Filter;
  private readonly muffler: Filter;
  private readonly whoosh: Filter;
  private readonly valve: Filter;
  private readonly rumble: Filter;

  constructor(rate: number) {
    this.invRate = 1 / rate;
    this.inv120Rate = 1 / (120 * rate);
    this.rpmAlpha = 50 / rate;
    this.loadAlpha = 60 / rate;
    this.popDecay = 1 - 95 / rate;
    for (let i = 0; i < 4; i++) {
      this.cylGain[i] = CYLINDERS[i][0];
      this.cylDelay[i] = Math.round(CYLINDERS[i][1] * rate);
    }
    this.exhaust = new Pipe(rate, 0.0092, -0.42, 0.35);
    this.tailpipe = new Pipe(rate, 0.0031, 0.3, 0.5);
    this.plenum = new Pipe(rate, 0.0022, -0.5, 0.4);
    const bodySpecs = [[95, 1, 0.8], [215, 1.2, 1.7], [430, 1.8, 1.05], [820, 1.6, 0.95], [1650, 1.3, 0.75], [2900, 1.2, 0.45]] as const;
    this.bodyFilters = bodySpecs.map(([f, q]) => new Filter(rate, f, q));
    this.bodyLevels = Float64Array.from(bodySpecs, (s) => s[2]);
    this.rasp = new Filter(rate, 1300, 0.8);
    this.hiss = new Filter(rate, 3800, 0.6);
    this.roar0 = new Filter(rate, 290, 2.2);
    this.roar1 = new Filter(rate, 640, 2);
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

  fill(out: Float32Array, s: SoundState) {
    const { collector, cylGain, cylDelay, strength, bodyFilters, bodyLevels, invRate, inv120Rate, rpmAlpha, loadAlpha, popDecay } = this;
    const targetRpm = s.rpm;
    const targetLoad = s.load;
    const heat = this.heat;
    const spool = this.spool;
    const spoolSq = spool * spool;
    const dump = this.dump;
    const turbineStep = (3200 + 6200 * spool) * invRate;
    const exhaust = this.exhaust;
    const tailpipe = this.tailpipe;
    const plenum = this.plenum;
    const rumble = this.rumble;
    const rasp = this.rasp;
    const muffler = this.muffler;
    const roar0 = this.roar0;
    const roar1 = this.roar1;
    const hiss = this.hiss;
    const whoosh = this.whoosh;
    const valve = this.valve;
    const b0 = bodyFilters[0], b1 = bodyFilters[1], b2 = bodyFilters[2], b3 = bodyFilters[3], b4 = bodyFilters[4], b5 = bodyFilters[5];
    const l0 = bodyLevels[0], l1 = bodyLevels[1], l2 = bodyLevels[2], l3 = bodyLevels[3], l4 = bodyLevels[4], l5 = bodyLevels[5];

    let time = this.time;
    let rpm = this.rpm;
    let load = this.load;
    let phase = this.phase;
    let at = this.at;
    let pop = this.pop;
    let turbine = this.turbine;

    for (let k = 0; k < out.length; k++) {
      time += invRate;
      rpm += (targetRpm - rpm) * rpmAlpha;
      load += (targetLoad - load) * loadAlpha;
      const phaseStep = rpm * inv120Rate;
      phase += phaseStep;
      if (phase >= 1) phase -= Math.floor(phase);

      // Hard-worked cylinders open on higher pressure, so the pulse is stronger and steeper
      const width = Math.min((mix(0.0009, 0.00028, load) * rpm) / 120, 0.03);
      const invWidth = width > 0 ? 1 / width : Infinity;
      let push = 0;
      for (let i = 0; i < 4; i++) {
        let age = phase + i * 0.25;
        if (age >= 1) age -= 1;
        if (age < phaseStep) {
          // At idle, combustion varies more from one cycle to the next
          strength[i] = cylGain[i] * (1 + noise() * mix(0.16, 0.05, limit(rpm / 3000)));
          const overrun = load < 0.12 && rpm > 2600 ? heat : 0;
          if (overrun > 0 && Math.random() < overrun * 0.13) pop = Math.max(pop, 0.4 + 0.6 * Math.random());
        }
        const x = age * invWidth;
        if (!(x < 14)) continue;
        const pulse = x * Math.exp(1 - x) * strength[i];
        push += pulse;
        collector[(at + cylDelay[i]) & 255] += pulse;
      }
      const gas = collector[at];
      collector[at] = 0;
      at = (at + 1) & 255;

      const force = 0.3 + 1.1 * load;
      pop *= popDecay;
      const bang = pop * (0.7 + 0.8 * noise());
      // Fast gas tears at the pipe walls, in time with the pulses
      const torn = noise() * gas * (0.1 + 0.5 * load);
      let x = tailpipe.run(exhaust.run(gas * force + torn * 0.35 + bang));
      rumble.run(x);
      x -= rumble.low; // no standing pressure

      let sound =
        b0.run(x) * l0 + b1.run(x) * l1 + b2.run(x) * l2 +
        b3.run(x) * l3 + b4.run(x) * l4 + b5.run(x) * l5;
      muffler.run(sound + rasp.run(x) * 0.5 * load);
      sound = muffler.low;

      // The engine sits behind the seats, so its breathing is heard too
      const breath = plenum.run((push - 0.35) * (0.05 + load) + noise() * push * 0.25 * load);
      sound += (roar0.run(breath) * 0.6 + roar1.run(breath) * 0.7) * (0.25 + 0.75 * limit(rpm / 5000));
      sound += hiss.run(noise() * push) * (0.035 + 0.05 * limit(rpm / 6000)); // valves and injectors

      turbine += turbineStep;
      if (turbine >= 1) turbine -= Math.floor(turbine);
      sound += Math.sin(turbine * TWO_PI) * 0.022 * spoolSq;
      sound += whoosh.run(noise()) * 0.2 * spool * load;
      if (dump > 0.01) sound += valve.run(noise()) * dump * (0.75 + 0.35 * Math.sin(time * TWO_PI * 27));
      out[k] = Math.tanh(sound * limit(rpm / 400) * 0.75) * 0.8;
    }

    this.time = time;
    this.rpm = rpm;
    this.load = load;
    this.phase = phase;
    this.at = at;
    this.pop = pop;
    this.turbine = turbine;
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
  private squealPitch = 640;
  private readonly invRate: number;
  private readonly cycleScale: number;
  private readonly squeal0: Filter;
  private readonly squeal1: Filter;
  private readonly squeal2: Filter;
  private readonly scrub: Filter;
  private readonly roll: Filter;
  private readonly wind: Filter;
  private readonly stones: Filter;

  constructor(rate: number) {
    this.invRate = 1 / rate;
    this.cycleScale = 1 / (0.15 * rate);
    this.squeal0 = new Filter(rate, 820, 9);
    this.squeal1 = new Filter(rate, 1580, 9);
    this.squeal2 = new Filter(rate, 2450, 9);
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
    this.squealPitch = pitch;
    this.squeal0.tune(pitch);
    this.squeal1.tune(pitch * 1.93);
    this.squeal2.tune(pitch * 2.98);
    this.wind.tune(250 + 16 * this.speed);
    this.roll.tune(120 + 9 * this.speed);
  }

  add(out: Float32Array) {
    const { skid, speed, rough, squealPitch, invRate } = this;
    const pace = Math.min(speed / 60, 1.2);
    const rollGain = 0.2 * pace ** 0.8 * (1 + rough);
    const stoneGain = 0.55 * rough * Math.min(speed / 9, 1);
    const windGain = 0.6 * pace * pace * (1 + 0.8 * this.gust);
    const cycleStep = speed * this.cycleScale;
    const squeal = skid > 0.002;
    const roll = this.roll;
    const stones = this.stones;
    const wind = this.wind;
    const squeal0 = this.squeal0;
    const squeal1 = this.squeal1;
    const squeal2 = this.squeal2;
    const scrub = this.scrub;
    let cycle = this.cycle;
    let flutter = this.flutter;

    for (let k = 0; k < out.length; k++) {
      const white = noise();
      let sound = roll.run(white) * rollGain;
      // Cobbles drum at the rate the wheels meet them
      cycle += cycleStep;
      if (cycle >= 1) cycle -= Math.floor(cycle);
      sound += stones.run((cycle < 0.3 ? 1 : 0) * (0.6 + white)) * stoneGain;
      sound += wind.run(noise()) * windGain;
      if (squeal) {
        // Rubber sticks and slips: a rough, wandering note with overtones, over the scrape itself
        flutter += squealPitch * (1 + 0.12 * white) * invRate;
        if (flutter >= 1) flutter -= Math.floor(flutter);
        const grab = (flutter * 2 - 1) * 0.35 + white * 0.65;
        const tone = squeal0.run(grab) + squeal1.run(grab) * 0.55 + squeal2.run(grab) * 0.3;
        sound += skid * (tone * 0.5 + scrub.run(white) * 0.35);
      }
      out[k] += sound;
    }

    this.cycle = cycle;
    this.flutter = flutter;
  }
}

const PING_VOICES = 4;

/**
 * Granular loose-gravel crunch bed plus sporadic metallic wheel-arch / underbody stone pings (zero GC).
 * Early-outs at zero CPU cost on asphalt whenever `dirtIntensity < 0.01`, `gravelSpray < 0.01`, and all tails have decayed.
 */
class GravelVoice {
  private dirt = 0;
  private spray = 0;
  private speed = 0;
  private slide = 0;
  private grainEnv = 0;
  private churnPhase = 0;
  private pingCooldown = 0;
  private pingCursor = 0;
  private activePings = 0;

  // Pre-allocated 4-voice stone-ping resonators (strike transient + 2 inharmonic sheet-metal modes)
  private readonly pingAmp = new Float64Array(PING_VOICES);
  private readonly pingDecay = new Float64Array(PING_VOICES);
  private readonly pingClick = new Float64Array(PING_VOICES);
  private readonly pingPhase1 = new Float64Array(PING_VOICES);
  private readonly pingPhase2 = new Float64Array(PING_VOICES);
  private readonly pingStep1 = new Float64Array(PING_VOICES);
  private readonly pingStep2 = new Float64Array(PING_VOICES);

  private readonly invRate: number;
  private readonly envAlpha: number;
  private readonly grainDecay: number;
  private readonly clickDecay: number;
  private readonly crunchLow: Filter;
  private readonly crunchHigh: Filter;

  constructor(rate: number) {
    this.invRate = 1 / rate;
    this.envAlpha = 26 / rate;
    this.grainDecay = Math.exp(-1 / (0.0065 * rate));
    this.clickDecay = Math.exp(-1 / (0.0011 * rate));
    this.crunchLow = new Filter(rate, 520, 1.15);
    this.crunchHigh = new Filter(rate, 2150, 1.45);
  }

  prepare(s: SoundState, dt: number) {
    const rawDirt = limit(s.dirtIntensity ?? 0);
    const rawSpray = limit(s.gravelSpray ?? 0);
    if (rawDirt < 0.01 && rawSpray < 0.01 && this.dirt < 1e-4 && this.spray < 1e-4 && this.activePings === 0) {
      this.dirt = 0;
      this.spray = 0;
      this.grainEnv = 0;
      return;
    }
    const ease = 1 - Math.exp(-dt / 0.045);
    this.speed += (s.speed - this.speed) * ease;
    this.slide += (s.slide - this.slide) * ease;

    const speedNorm = limit(this.speed / 45);
    const slideNorm = limit(this.slide / 16);
    this.crunchLow.tune(360 + 360 * speedNorm + 140 * slideNorm, 1.15);
    this.crunchHigh.tune(1450 + 1350 * speedNorm + 650 * slideNorm + 380 * rawSpray, 1.45);
  }

  add(out: Float32Array, s: SoundState) {
    const targetDirt = limit(s.dirtIntensity ?? 0);
    const targetSpray = limit(s.gravelSpray ?? 0);
    if (targetDirt < 0.01 && targetSpray < 0.01 && this.dirt < 1e-4 && this.spray < 1e-4 && this.activePings === 0) {
      return;
    }

    const {
      invRate, envAlpha, grainDecay, clickDecay, crunchLow, crunchHigh,
      pingAmp, pingDecay, pingClick, pingPhase1, pingPhase2, pingStep1, pingStep2,
    } = this;

    const speedNorm = limit(this.speed / 40);
    const slideNorm = limit(this.slide / 14);
    const speedGate = limit(Math.max(this.speed / 8, targetSpray * 1.15, slideNorm * 0.85, 0.25));
    const churnStep = (11 + 24 * speedNorm + 12 * slideNorm) * invRate;

    let dirt = this.dirt;
    let spray = this.spray;
    let grainEnv = this.grainEnv;
    let churnPhase = this.churnPhase;
    let pingCooldown = this.pingCooldown;
    let pingCursor = this.pingCursor;
    let activePings = this.activePings;

    for (let k = 0; k < out.length; k++) {
      dirt += (targetDirt - dirt) * envAlpha;
      spray += (targetSpray - spray) * envAlpha;

      let sample = 0;

      // Layer 1: Granular loose-gravel crunch (dual modulated bandpass noise + stochastic pebble crackle)
      if (dirt > 1e-4) {
        const white = noise();
        churnPhase += churnStep;
        if (churnPhase >= 1) churnPhase -= Math.floor(churnPhase);
        const churn = 0.5 + 0.5 * Math.sin(churnPhase * TWO_PI);

        grainEnv *= grainDecay;
        const grainProb = (48 + 190 * dirt + 130 * spray + 85 * slideNorm) * invRate;
        if (Math.random() < grainProb) {
          const impulse = 0.45 + 0.75 * Math.random();
          grainEnv = grainEnv + impulse > 1.75 ? 1.75 : grainEnv + impulse;
        }

        const earth = crunchLow.run(white) * (0.45 + 0.55 * churn);
        const crackle = crunchHigh.run(white) * (0.18 + 0.92 * grainEnv);
        const bedLevel = dirt * (0.15 + 0.26 * dirt + 0.18 * spray + 0.10 * slideNorm) * speedGate;
        sample += (earth * 0.62 + crackle * 0.78) * bedLevel;
      }

      // Layer 2: Crisp metallic wheel-arch / underbody stone pings during high-slip gravel spray
      if (pingCooldown > 0) pingCooldown -= invRate;
      if (spray > 0.15 && pingCooldown <= 0) {
        const sprayExcess = (spray - 0.15) / 0.85;
        const pingProb = (8 + 38 * sprayExcess) * invRate;
        if (Math.random() < pingProb) {
          const slot = pingCursor;
          pingCursor = (pingCursor + 1) & (PING_VOICES - 1);
          if (pingAmp[slot] <= 1e-4) activePings++;
          const f1 = 1950 + Math.random() * 2450;
          const f2 = f1 * (1.52 + Math.random() * 0.28);
          const amp = (0.16 + 0.24 * Math.random()) * (0.35 + 0.65 * sprayExcess);
          const tau = 0.007 + Math.random() * 0.012;
          pingAmp[slot] = amp;
          pingDecay[slot] = Math.exp(-invRate / tau);
          pingClick[slot] = amp * 1.15;
          pingPhase1[slot] = 0;
          pingPhase2[slot] = 0;
          pingStep1[slot] = f1 * invRate;
          pingStep2[slot] = f2 * invRate;
          pingCooldown = 0.011 + Math.random() * 0.014;
        }
      }

      if (activePings > 0) {
        let pingSum = 0;
        let stillAlive = 0;
        for (let i = 0; i < PING_VOICES; i++) {
          let a = pingAmp[i];
          if (a <= 1e-4) continue;
          let p1 = pingPhase1[i] + pingStep1[i];
          if (p1 >= 1) p1 -= Math.floor(p1);
          pingPhase1[i] = p1;
          let p2 = pingPhase2[i] + pingStep2[i];
          if (p2 >= 1) p2 -= Math.floor(p2);
          pingPhase2[i] = p2;

          let clk = pingClick[i];
          const ring = Math.sin(p1 * TWO_PI) * 0.68 + Math.sin(p2 * TWO_PI) * 0.38;
          pingSum += ring * a + noise() * clk * 0.55;

          a *= pingDecay[i];
          clk *= clickDecay;
          pingClick[i] = clk;
          if (a <= 1e-4) {
            pingAmp[i] = 0;
          } else {
            pingAmp[i] = a;
            stillAlive++;
          }
        }
        activePings = stillAlive;
        sample += pingSum;
      }

      if (sample !== 0) {
        out[k] = Math.tanh(out[k] + sample) * 0.98;
      }
    }

    this.dirt = dirt;
    this.spray = spray;
    this.grainEnv = grainEnv;
    this.churnPhase = churnPhase;
    this.pingCooldown = pingCooldown;
    this.pingCursor = pingCursor;
    this.activePings = activePings;
  }
}

/** Everything that sounds without a break, one sample at a time. Runs in the audio thread. */
export class CarVoice {
  private readonly engine: EngineVoice;
  private readonly road: RoadVoice;
  private readonly gravel: GravelVoice;

  constructor(private readonly rate: number) {
    this.engine = new EngineVoice(rate);
    this.road = new RoadVoice(rate);
    this.gravel = new GravelVoice(rate);
  }

  render(out: Float32Array, state: SoundState) {
    const dt = out.length / this.rate;
    this.engine.prepare(state, dt);
    this.road.prepare(state, dt);
    this.gravel.prepare(state, dt);
    this.engine.fill(out, state);
    this.road.add(out);
    this.gravel.add(out, state);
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
      out[from + i] += level * Math.exp(-t / decay) * Math.min(1, t * 2500) * (Math.sin(TWO_PI * frequency * t) * (1 - dirt) + noise() * dirt);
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
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  const inv = 1 / peak;
  for (let i = 0; i < out.length; i++) out[i] *= inv;
  return out;
}

/** Glass going to pieces: a hard crack, then hundreds of crumbs ringing as they land */
export function shatter(rate: number) {
  const out = new Float32Array(Math.round(rate * 1.1));
  for (let i = 0; i < rate * 0.05; i++) out[i] += noise() * Math.exp(-i / rate / 0.008) * 0.9;
  for (let n = 0; n < 150; n++) {
    const start = n < 50 ? Math.random() * 0.05 : 0.12 + -Math.log(1 - Math.random() * 0.97) * 0.16;
    const pitch = 2600 + 7000 * Math.random() ** 1.4;
    const [from, ring, level] = [Math.floor(start * rate), 0.004 + 0.02 * Math.random(), (0.05 + 0.2 * Math.random()) * Math.exp(-start * 2)];
    const len = Math.min(Math.floor(ring * 5 * rate), out.length - from);
    for (let i = 0; i < len; i++) out[from + i] += level * Math.exp(-i / rate / ring) * (Math.sin((TWO_PI * pitch * i) / rate) + 0.5 * Math.sin((TWO_PI * pitch * 1.71 * i) / rate));
  }
  return loudest(out);
}

/** Masonry coming down: a dull blow and a rattle of lumps, no ring to it */
export function rubble(rate: number) {
  const out = new Float32Array(Math.round(rate * 1.5));
  for (let n = 0; n < 60; n++) {
    const start = n ? -Math.log(1 - Math.random() * 0.96) * 0.3 : 0;
    const heavy = n ? 0.1 + 0.45 * Math.random() ** 2 : 1;
    const [from, decay] = [Math.floor(start * rate), 0.012 + 0.05 * heavy];
    const smooth = 0.05 + 0.3 * (1 - heavy) * Math.random();
    let low = 0;
    const len = Math.min(Math.floor(decay * 6 * rate), out.length - from);
    for (let i = 0; i < len; i++) {
      const t = i / rate;
      low += (noise() - low) * smooth;
      out[from + i] += heavy * Math.exp(-t / decay - start) * Math.min(1, t * 1500) * (low * 2.2 + 0.4 * Math.sin(TWO_PI * (55 + 90 * (1 - heavy)) * t));
    }
  }
  return loudest(out);
}

function loudest(out: Float32Array<ArrayBuffer>) {
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-6);
  return out.map((v) => v / peak);
}

/** A tyre letting go: a sharp crack, a boom from the wheel arch and the rest of the air rushing out */
export function burst(rate: number) {
  let low = 0;
  const len = Math.round(rate * 0.6);
  const out = new Float32Array(len);
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / rate;
    const hiss = noise();
    low += (hiss - low) * 0.25;
    const v = hiss * Math.exp(-t / 0.006) + 1.6 * low * Math.exp(-t / 0.045) + 0.7 * Math.sin(TWO_PI * 85 * t) * Math.exp(-t / 0.05) + 0.1 * hiss * Math.exp(-t / 0.18);
    out[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const inv = 1 / peak;
  for (let i = 0; i < len; i++) out[i] *= inv;
  return out;
}
