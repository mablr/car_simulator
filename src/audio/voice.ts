export type EngineProfile = 'alpine' | 'v8' | 'electric';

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
  /** Active engine profile: 'alpine' (turbo inline-4), 'v8' (4.0L twin-turbo V8), or 'electric' (dual-motor Cybercab EV) */
  profile?: EngineProfile;
  /** Exhaust backfire impulse / intensity from physics, 0..1 */
  backfire?: number;
  /** Turbo blow-off valve flutter intensity from physics, 0..1 */
  bov?: number;
  /** Nitro overdrive jet surge intensity, 0..1 */
  nitro?: number;
  /** VTOL antigrav hover engagement blend, 0..1 */
  flightBlend?: number;
  /** Live vertical VTOL thrust output, 0..1 */
  flightThrust?: number;
  /** Loose dirt / gravel rolling & drifting intensity, 0..1 */
  dirtIntensity?: number;
  /** Sharp gravel stone-spray intensity off driven/sliding wheels, 0..1 */
  gravelSpray?: number;
}

export const SILENT: SoundState = {
  rpm: 0,
  load: 0,
  boost: 0,
  shifts: 0,
  speed: 0,
  skid: 0,
  slide: 0,
  rough: 0,
  profile: 'alpine',
  backfire: 0,
  bov: 0,
  nitro: 0,
  flightBlend: 0,
  flightThrust: 0,
  dirtIntensity: 0,
  gravelSpray: 0,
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
    const f = frequency > 1 ? (frequency < this.maxFreq ? frequency : this.maxFreq) : 1;
    const g = Math.tan(this.piOverRate * f);
    const k = 1 / (q > 0.1 ? q : 0.1);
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
const CYLINDERS_I4 = [[1, 0.0006], [0.93, 0.0009], [1.05, 0.0007], [0.96, 0.0013]] as const;

/**
 * 4.0L cross-plane V8 firing order (1-5-4-8-6-3-7-2): [phaseOffset, baseGain, collectorDelaySec, bank (+1 L / -1 R)].
 * Bank L fires at 0°, 180°, 270°, 540° (gaps 180-90-270-180); Bank R at 90°, 360°, 450°, 630° (gaps 270-90-180-180).
 * Uneven per-bank pulse spacing + dual manifold path lengths create the signature cross-plane V8 lope/burble.
 */
const CYLINDERS_V8 = [
  [0.0, 1.08, 0.0006, 1],
  [0.125, 0.91, 0.0011, -1],
  [0.25, 1.12, 0.0005, 1],
  [0.375, 1.03, 0.0008, 1],
  [0.5, 0.87, 0.0012, -1],
  [0.625, 0.95, 0.0009, -1],
  [0.75, 1.06, 0.0007, 1],
  [0.875, 0.9, 0.001, -1],
] as const;

const COLLECTOR_SIZE = 512;
const COLLECTOR_MASK = COLLECTOR_SIZE - 1;
const TWO_PI = Math.PI * 2;

/**
 * Multi-profile turbocharged engine voice (inline-4 'alpine' + 4.0L twin-turbo cross-plane 'v8'),
 * plus integrated exhaust backfire multi-pop crackle, metallic BOV flutter, and Nitro jet surge.
 */
class EngineVoice {
  private profile: EngineProfile = 'alpine';
  private switchFade = 1;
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
  private turbine2 = 0;

  // Backfire multi-pop state
  private prevBackfire = 0;
  private crackleLeft = 0;
  private crackleTimer = 0;
  private backfireAmp = 0;
  private backfireBoom = 0;
  private boomPhase = 0;
  private boomFreq = 115;

  // Metallic BOV flutter ("stututu") state
  private prevBov = 0;
  private bovEnv = 0;
  private bovFlutter = 0;
  private bovCarrier = 0;

  // Nitro overdrive jet surge state
  private prevNitro = 0;
  private nitroEnv = 0;
  private nitroIgnite = 0;
  private nitroTurbine = 0;
  private nitroSubPhase = 0;

  // Dual-motor Cyberpunk electric powertrain oscillators (zero-GC)
  private evPhaseA = 0;
  private evPhaseB = 0;
  private evPhaseSub = 0;
  private evPhaseInv = 0;
  private evSpeed = 0;

  // Cylinder & collector buffers (pre-allocated, zero GC)
  private readonly strength4 = new Float64Array([1, 1, 1, 1]);
  private readonly cylGain4 = new Float64Array(4);
  private readonly cylDelay4 = new Int32Array(4);

  private readonly strength8 = new Float64Array([1, 1, 1, 1, 1, 1, 1, 1]);
  private readonly cylPhase8 = new Float64Array(8);
  private readonly cylGain8 = new Float64Array(8);
  private readonly cylDelay8 = new Int32Array(8);
  private readonly cylBank8 = new Float64Array(8);

  private readonly collector = new Float32Array(COLLECTOR_SIZE);
  private at = 0;

  // Sample-rate constants
  private readonly invRate: number;
  private readonly inv120Rate: number;
  private readonly rpmAlpha: number;
  private readonly loadAlpha: number;
  private readonly popDecay: number;
  private readonly switchFadeStep: number;
  private readonly backfireAmpDecay: number;
  private readonly backfireBoomDecay: number;

  // Alpine I4 acoustic chain (preserved identically for existing invariants)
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

  // Twin-Turbo Cross-Plane V8 acoustic chain
  private readonly v8Exhaust: Pipe;
  private readonly v8Tailpipe: Pipe;
  private readonly v8Plenum: Pipe;
  private readonly v8BodyFilters: Filter[];
  private readonly v8BodyLevels: Float64Array;
  private readonly v8Rasp: Filter;
  private readonly v8Roar0: Filter;
  private readonly v8Roar1: Filter;
  private readonly v8Muffler: Filter;
  private readonly v8Rumble: Filter;
  private readonly v8Sub: Filter;

  // FX filter chains (backfire crackle/boom, BOV metallic flutter, Nitro jet surge, EV harmonic sheen)
  private readonly backfireBand: Filter;
  private readonly backfireLow: Filter;
  private readonly bovFilter0: Filter;
  private readonly bovFilter1: Filter;
  private readonly nitroRoar: Filter;
  private readonly nitroJet: Filter;
  private readonly evTone: Filter;
  private readonly evResonance: Filter;

  constructor(rate: number) {
    this.invRate = 1 / rate;
    this.inv120Rate = 1 / (120 * rate);
    this.rpmAlpha = 50 / rate;
    this.loadAlpha = 60 / rate;
    this.popDecay = 1 - 95 / rate;
    this.switchFadeStep = 50 / rate;
    this.backfireAmpDecay = Math.exp(-62 / rate);
    this.backfireBoomDecay = Math.exp(-22 / rate);

    const maxDelay = COLLECTOR_MASK - 1;
    for (let i = 0; i < 4; i++) {
      this.cylGain4[i] = CYLINDERS_I4[i][0];
      this.cylDelay4[i] = Math.min(maxDelay, Math.round(CYLINDERS_I4[i][1] * rate));
    }
    for (let i = 0; i < 8; i++) {
      this.cylPhase8[i] = CYLINDERS_V8[i][0];
      this.cylGain8[i] = CYLINDERS_V8[i][1];
      this.cylDelay8[i] = Math.min(maxDelay, Math.round(CYLINDERS_V8[i][2] * rate));
      this.cylBank8[i] = CYLINDERS_V8[i][3];
    }

    // Alpine I4 pipes & formants
    this.exhaust = new Pipe(rate, 0.0092, -0.42, 0.35);
    this.tailpipe = new Pipe(rate, 0.0031, 0.3, 0.5);
    this.plenum = new Pipe(rate, 0.0022, -0.5, 0.4);
    const bodySpecs = [
      [95, 1, 0.8],
      [215, 1.2, 1.7],
      [430, 1.8, 1.05],
      [820, 1.6, 0.95],
      [1650, 1.3, 0.75],
      [2900, 1.2, 0.45],
    ] as const;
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

    // 4.0L Twin-Turbo V8 pipes & formants
    this.v8Exhaust = new Pipe(rate, 0.0122, -0.44, 0.34);
    this.v8Tailpipe = new Pipe(rate, 0.0039, 0.32, 0.48);
    this.v8Plenum = new Pipe(rate, 0.0032, -0.48, 0.38);
    const v8Specs = [
      [64, 1.15, 1.45],
      [138, 1.3, 1.9],
      [310, 1.65, 1.35],
      [690, 1.75, 1.18],
      [1420, 1.45, 0.92],
      [2650, 1.25, 0.56],
    ] as const;
    this.v8BodyFilters = v8Specs.map(([f, q]) => new Filter(rate, f, q));
    this.v8BodyLevels = Float64Array.from(v8Specs, (s) => s[2]);
    this.v8Rasp = new Filter(rate, 980, 0.95);
    this.v8Roar0 = new Filter(rate, 210, 2.0);
    this.v8Roar1 = new Filter(rate, 520, 1.9);
    this.v8Muffler = new Filter(rate, 760);
    this.v8Rumble = new Filter(rate, 22);
    this.v8Sub = new Filter(rate, 145, 0.8);

    // FX filters
    this.backfireBand = new Filter(rate, 1550, 1.8);
    this.backfireLow = new Filter(rate, 185, 1.9);
    this.bovFilter0 = new Filter(rate, 2600, 4.4);
    this.bovFilter1 = new Filter(rate, 3850, 5.0);
    this.nitroRoar = new Filter(rate, 210, 0.9);
    this.nitroJet = new Filter(rate, 2600, 1.2);
    this.evTone = new Filter(rate, 900, 0.9);
    this.evResonance = new Filter(rate, 420, 1.8);
  }

  /** Slow-moving parts, once per block */
  prepare(s: SoundState, dt: number) {
    const nextProfile: EngineProfile =
      s.profile === 'v8' ? 'v8' : s.profile === 'electric' ? 'electric' : 'alpine';
    if (nextProfile !== this.profile) {
      this.profile = nextProfile;
      this.collector.fill(0);
      if (this.time > 0.005) this.switchFade = 0;
    }

    const isV8 = this.profile === 'v8';
    const isElectric = this.profile === 'electric';
    if (s.shifts !== this.shifts) {
      this.shifts = s.shifts;
      if (!isElectric && s.load > 0.4) this.pop = 1; // the bark between gears
    }
    this.heat += (s.load - this.heat) * (1 - Math.exp(-dt / (s.load > this.heat ? 0.5 : 1.3)));
    const spin = isElectric ? 0 : s.boost * limit((s.rpm - (isV8 ? 1050 : 1200)) / (isV8 ? 2700 : 3200));
    this.spool += (spin - this.spool) * (1 - Math.exp(-dt / (isV8 ? 0.22 : 0.3)));

    // Lifting off leaves the turbo pushing against a closed throttle: the valve lets it out
    if (!isElectric) {
      if (s.load > 0.6) this.armed = true;
      else if (this.armed && s.load < 0.2) {
        this.armed = false;
        if (this.spool > 0.3) this.dump = this.spool;
      }
    }
    this.dump *= Math.exp(-dt / 0.13);

    if (isElectric) {
      const rpmNorm = limit(s.rpm / 11000);
      const speedNorm = limit(s.speed / 85);
      this.evSpeed += (s.speed - this.evSpeed) * (1 - Math.exp(-dt / 0.05));
      this.evTone.tune(480 + 2100 * rpmNorm + 1350 * this.load + 600 * speedNorm, 0.95);
      this.evResonance.tune(220 + 620 * rpmNorm + 340 * this.load, 1.85);
    } else if (isV8) {
      this.v8Muffler.tune(mix(720, 1650, limit(s.rpm / 6800)) + 4800 * this.load);
      this.whoosh.tune(1250 + 2900 * this.spool);
    } else {
      this.muffler.tune(mix(900, 1500, limit(s.rpm / 6800)) + 4500 * this.load);
      this.whoosh.tune(1400 + 2600 * this.spool);
    }
    this.valve.tune(900 + 1700 * this.dump);

    // --- Exhaust Backfire Pops & Bangs ---
    const bf = limit(s.backfire ?? 0);
    if ((bf > 0.1 && this.prevBackfire <= 0.1) || (bf > this.prevBackfire + 0.25 && bf > 0.2)) {
      this.backfireAmp = Math.max(this.backfireAmp, 0.72 + 0.5 * bf);
      this.backfireBoom = Math.max(this.backfireBoom, 0.68 + 0.52 * bf);
      this.pop = Math.max(this.pop, 0.55 + 0.45 * bf);
      this.boomFreq = isV8 ? 86 + Math.random() * 24 : 112 + Math.random() * 28;
      this.backfireBand.tune((isV8 ? 1220 : 1520) + Math.random() * 900, 1.7 + Math.random() * 0.7);
      this.crackleLeft = 2 + Math.floor(Math.random() * 3);
      this.crackleTimer = 0.032 + Math.random() * 0.038;
    } else if (bf > 0.35 && this.crackleLeft === 0 && this.crackleTimer <= 0) {
      this.crackleLeft = 1;
      this.crackleTimer = 0.048 + Math.random() * 0.048;
    }
    this.prevBackfire = bf;

    if (this.crackleTimer > 0) this.crackleTimer -= dt;
    if (this.crackleLeft > 0 && this.crackleTimer <= 0) {
      this.crackleLeft--;
      const sub = 0.42 + Math.random() * 0.48;
      this.backfireAmp = Math.max(this.backfireAmp, sub);
      this.backfireBoom = Math.max(this.backfireBoom, sub * 0.76);
      this.pop = Math.max(this.pop, sub * 0.6);
      this.boomFreq = (isV8 ? 90 : 118) + Math.random() * 34;
      this.backfireBand.tune(1280 + Math.random() * 1150, 1.8 + Math.random() * 0.85);
      this.crackleTimer = 0.034 + Math.random() * 0.052;
    }

    // --- Turbo Blow-Off Valve ("stututu" compressor flutter) ---
    const bov = limit(s.bov ?? 0);
    if (bov > 0.06 && (bov > this.prevBov + 0.05 || bov > this.bovEnv)) {
      if (this.bovEnv < 0.14) this.bovFlutter = 0;
      this.bovEnv = Math.max(this.bovEnv, bov);
    }
    this.prevBov = bov;
    this.bovEnv *= Math.exp(-dt / 0.17);
    if (this.bovEnv > 0.004) {
      const baseFreq = (isV8 ? 1950 : 1750) + 2100 * this.bovEnv;
      this.bovFilter0.tune(baseFreq, 2.6);
      this.bovFilter1.tune(baseFreq * 1.48, 3.2);
    }

    // --- Nitro Overdrive Jet Surge ---
    const nitro = limit(s.nitro ?? 0);
    if (nitro > 0.2 && this.prevNitro <= 0.2) this.nitroIgnite = 1;
    this.prevNitro = nitro;
    const nitroTau = nitro > this.nitroEnv ? 0.065 : 0.22;
    this.nitroEnv += (nitro - this.nitroEnv) * (1 - Math.exp(-dt / nitroTau));
    this.nitroIgnite *= Math.exp(-dt / 0.16);
    if (this.nitroEnv > 0.002 || this.nitroIgnite > 0.002) {
      const pace = limit(s.speed / 85);
      this.nitroRoar.tune(145 + 210 * pace + 125 * this.nitroIgnite, 0.9);
      this.nitroJet.tune(1900 + 2200 * this.nitroEnv + 800 * pace, 1.2);
    }
  }

  fill(out: Float32Array, s: SoundState) {
    if (this.profile === 'v8') this.fillV8(out, s);
    else if (this.profile === 'electric') this.fillElectric(out, s);
    else this.fillAlpine(out, s);
  }

  private fillAlpine(out: Float32Array, s: SoundState) {
    const {
      collector,
      cylGain4: cylGain,
      cylDelay4: cylDelay,
      strength4: strength,
      bodyFilters,
      bodyLevels,
      invRate,
      inv120Rate,
      rpmAlpha,
      loadAlpha,
      popDecay,
      switchFadeStep,
      backfireAmpDecay,
      backfireBoomDecay,
    } = this;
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
    const b0 = bodyFilters[0],
      b1 = bodyFilters[1],
      b2 = bodyFilters[2],
      b3 = bodyFilters[3],
      b4 = bodyFilters[4],
      b5 = bodyFilters[5];
    const l0 = bodyLevels[0],
      l1 = bodyLevels[1],
      l2 = bodyLevels[2],
      l3 = bodyLevels[3],
      l4 = bodyLevels[4],
      l5 = bodyLevels[5];

    // FX state locals
    const backfireBand = this.backfireBand;
    const backfireLow = this.backfireLow;
    const bovFilter0 = this.bovFilter0;
    const bovFilter1 = this.bovFilter1;
    const nitroRoar = this.nitroRoar;
    const nitroJet = this.nitroJet;
    const bovEnv = this.bovEnv;
    const nitroEnv = this.nitroEnv;
    const nitroIgnite = this.nitroIgnite;
    const boomFreq = this.boomFreq;
    const hasBackfire = this.backfireAmp > 1e-4 || this.backfireBoom > 1e-4;
    const hasBov = bovEnv > 0.004;
    const hasNitro = nitroEnv > 0.002 || nitroIgnite > 0.002;
    const fxActive = hasBackfire || hasBov || hasNitro;
    const bovStep = (15 + 11 * bovEnv) * invRate;
    const bovCarrierStep = (1750 + 2100 * bovEnv) * invRate;

    let time = this.time;
    let rpm = this.rpm;
    let load = this.load;
    let phase = this.phase;
    let at = this.at;
    let pop = this.pop;
    let turbine = this.turbine;
    let switchFade = this.switchFade;
    let backfireAmp = this.backfireAmp;
    let backfireBoom = this.backfireBoom;
    let boomPhase = this.boomPhase;
    let bovFlutter = this.bovFlutter;
    let bovCarrier = this.bovCarrier;
    let nitroTurbine = this.nitroTurbine;
    let nitroSubPhase = this.nitroSubPhase;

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
        collector[(at + cylDelay[i]) & COLLECTOR_MASK] += pulse;
      }
      const gas = collector[at];
      collector[at] = 0;
      at = (at + 1) & COLLECTOR_MASK;

      const force = 0.3 + 1.1 * load;
      pop *= popDecay;
      const bang = pop * (0.7 + 0.8 * noise());
      // Fast gas tears at the pipe walls, in time with the pulses
      const torn = noise() * gas * (0.1 + 0.5 * load);
      let x = tailpipe.run(exhaust.run(gas * force + torn * 0.35 + bang));
      rumble.run(x);
      x -= rumble.low; // no standing pressure

      let sound =
        b0.run(x) * l0 + b1.run(x) * l1 + b2.run(x) * l2 + b3.run(x) * l3 + b4.run(x) * l4 + b5.run(x) * l5;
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

      if (switchFade < 1) {
        switchFade += switchFadeStep;
        if (switchFade > 1) switchFade = 1;
      }
      const engineOut = Math.tanh(sound * limit(rpm / 400) * 0.75) * 0.8 * switchFade;

      if (!fxActive) {
        out[k] = engineOut;
        continue;
      }

      let fx = 0;
      if (hasBackfire) {
        backfireAmp *= backfireAmpDecay;
        backfireBoom *= backfireBoomDecay;
        boomPhase += boomFreq * (0.65 + 0.55 * backfireBoom) * invRate;
        if (boomPhase >= 1) boomPhase -= Math.floor(boomPhase);
        const n = noise();
        const crack = backfireBand.run(n * backfireAmp * 2.2);
        const boom = (Math.sin(boomPhase * TWO_PI) * 0.75 + backfireLow.run(n) * 0.65) * backfireBoom;
        fx += crack * 0.95 + boom * 0.68;
      }
      if (hasBov) {
        bovFlutter += bovStep;
        if (bovFlutter >= 1) bovFlutter -= Math.floor(bovFlutter);
        bovCarrier += bovCarrierStep;
        if (bovCarrier >= 1) bovCarrier -= Math.floor(bovCarrier);
        const chop = 0.5 + 0.5 * Math.sin(bovFlutter * TWO_PI);
        const gate = 0.18 + 0.82 * chop * chop;
        const src = noise() * 1.55 + Math.sin(bovCarrier * TWO_PI) * 0.42;
        fx += (bovFilter0.run(src) * 0.92 + bovFilter1.run(src) * 0.52) * bovEnv * gate * 1.35;
      }
      if (hasNitro) {
        const turbFreq = 680 + 1150 * nitroEnv + 420 * limit(rpm / 6800) + 380 * nitroIgnite;
        nitroTurbine += turbFreq * invRate;
        if (nitroTurbine >= 1) nitroTurbine -= Math.floor(nitroTurbine);
        const subFreq = 46 + 26 * nitroEnv + 45 * nitroIgnite;
        nitroSubPhase += subFreq * invRate;
        if (nitroSubPhase >= 1) nitroSubPhase -= Math.floor(nitroSubPhase);
        const n = noise();
        const whine = (Math.sin(nitroTurbine * TWO_PI) * 0.65 + Math.sin(nitroTurbine * TWO_PI * 1.5) * 0.28) * 0.14 * nitroEnv;
        const subRoar =
          Math.sin(nitroSubPhase * TWO_PI) * (0.24 * nitroEnv + 0.32 * nitroIgnite) +
          nitroRoar.run(n) * (0.42 * nitroEnv + 0.45 * nitroIgnite);
        const plasma = nitroJet.run(n) * (0.22 * nitroEnv + 0.28 * nitroIgnite);
        fx += whine + subRoar + plasma;
      }
      out[k] = Math.tanh(engineOut + fx * 0.72) * 0.96;
    }

    this.time = time;
    this.rpm = rpm;
    this.load = load;
    this.phase = phase;
    this.at = at;
    this.pop = pop;
    this.turbine = turbine;
    this.switchFade = switchFade;
    this.backfireAmp = backfireAmp;
    this.backfireBoom = backfireBoom;
    this.boomPhase = boomPhase;
    this.bovFlutter = bovFlutter;
    this.bovCarrier = bovCarrier;
    this.nitroTurbine = nitroTurbine;
    this.nitroSubPhase = nitroSubPhase;
  }

  /** Muscular 4.0L Twin-Turbo Cross-Plane V8 (Lamborghini Urus-2077) */
  private fillV8(out: Float32Array, s: SoundState) {
    const {
      collector,
      cylPhase8,
      cylGain8,
      cylDelay8,
      cylBank8,
      strength8,
      v8BodyFilters,
      v8BodyLevels,
      invRate,
      inv120Rate,
      rpmAlpha,
      loadAlpha,
      popDecay,
      switchFadeStep,
      backfireAmpDecay,
      backfireBoomDecay,
    } = this;
    const targetRpm = s.rpm;
    const targetLoad = s.load;
    const heat = this.heat;
    const spool = this.spool;
    const spoolSq = spool * spool;
    const dump = this.dump;
    const twinBaseFreq = 2850 + 6400 * spool;
    const turbineStep = twinBaseFreq * invRate;
    const turbine2Step = twinBaseFreq * 1.045 * invRate;

    const exhaust = this.v8Exhaust;
    const tailpipe = this.v8Tailpipe;
    const plenum = this.v8Plenum;
    const rumble = this.v8Rumble;
    const subFilter = this.v8Sub;
    const rasp = this.v8Rasp;
    const muffler = this.v8Muffler;
    const roar0 = this.v8Roar0;
    const roar1 = this.v8Roar1;
    const hiss = this.hiss;
    const whoosh = this.whoosh;
    const valve = this.valve;
    const b0 = v8BodyFilters[0],
      b1 = v8BodyFilters[1],
      b2 = v8BodyFilters[2],
      b3 = v8BodyFilters[3],
      b4 = v8BodyFilters[4],
      b5 = v8BodyFilters[5];
    const l0 = v8BodyLevels[0],
      l1 = v8BodyLevels[1],
      l2 = v8BodyLevels[2],
      l3 = v8BodyLevels[3],
      l4 = v8BodyLevels[4],
      l5 = v8BodyLevels[5];

    const backfireBand = this.backfireBand;
    const backfireLow = this.backfireLow;
    const bovFilter0 = this.bovFilter0;
    const bovFilter1 = this.bovFilter1;
    const nitroRoar = this.nitroRoar;
    const nitroJet = this.nitroJet;
    const bovEnv = this.bovEnv;
    const nitroEnv = this.nitroEnv;
    const nitroIgnite = this.nitroIgnite;
    const boomFreq = this.boomFreq;
    const hasBackfire = this.backfireAmp > 1e-4 || this.backfireBoom > 1e-4;
    const hasBov = bovEnv > 0.004;
    const hasNitro = nitroEnv > 0.002 || nitroIgnite > 0.002;
    const fxActive = hasBackfire || hasBov || hasNitro;
    const bovStep = (16 + 12 * bovEnv) * invRate;
    const bovCarrierStep = (1950 + 2100 * bovEnv) * invRate;

    let time = this.time;
    let rpm = this.rpm;
    let load = this.load;
    let phase = this.phase;
    let at = this.at;
    let pop = this.pop;
    let turbine = this.turbine;
    let turbine2 = this.turbine2;
    let switchFade = this.switchFade;
    let backfireAmp = this.backfireAmp;
    let backfireBoom = this.backfireBoom;
    let boomPhase = this.boomPhase;
    let bovFlutter = this.bovFlutter;
    let bovCarrier = this.bovCarrier;
    let nitroTurbine = this.nitroTurbine;
    let nitroSubPhase = this.nitroSubPhase;

    for (let k = 0; k < out.length; k++) {
      time += invRate;
      rpm += (targetRpm - rpm) * rpmAlpha;
      load += (targetLoad - load) * loadAlpha;
      const phaseStep = rpm * inv120Rate;
      phase += phaseStep;
      if (phase >= 1) phase -= Math.floor(phase);

      const rpmNorm = limit(rpm / 6800);
      // Cross-plane uneven bank burble is pronounced at idle/low RPM and coalesces into a ferocious howl above 4000 RPM
      const burbleDepth = mix(0.28, 0.07, limit((rpm - 900) / 3800));
      const width = Math.min((mix(0.00125, 0.00038, load) * rpm) / 120, 0.026);
      const invWidth = width > 0 ? 1 / width : Infinity;

      let push = 0;
      for (let i = 0; i < 8; i++) {
        let age = phase + cylPhase8[i];
        if (age >= 1) age -= 1;
        if (age < phaseStep) {
          const bankScale = 1 + cylBank8[i] * burbleDepth;
          strength8[i] = cylGain8[i] * bankScale * (1 + noise() * mix(0.2, 0.055, limit(rpm / 3200)));
          const overrun = load < 0.14 && rpm > 2400 ? heat : 0;
          if (overrun > 0 && Math.random() < overrun * 0.16) pop = Math.max(pop, 0.45 + 0.55 * Math.random());
        }
        const x = age * invWidth;
        if (!(x < 13)) continue;
        const pulse = x * Math.exp(1 - x) * strength8[i];
        push += pulse;
        collector[(at + cylDelay8[i]) & COLLECTOR_MASK] += pulse;
      }
      const gas = collector[at] * 0.62;
      collector[at] = 0;
      at = (at + 1) & COLLECTOR_MASK;

      // Deep cross-plane fundamental chest rumble (2nd + 4th + asymmetric 3rd crank order warmth)
      const p2 = phase * TWO_PI;
      const subWave =
        Math.sin(p2 * 2) * mix(0.32, 0.14, rpmNorm) +
        Math.sin(p2 * 3) * mix(0.22, 0.07, rpmNorm) +
        Math.sin(p2 * 4) * (0.26 + 0.22 * load);
      subFilter.run(subWave * (0.35 + 0.75 * load));

      const force = 0.34 + 1.18 * load;
      pop *= popDecay;
      const bang = pop * (0.75 + 0.85 * noise());
      const torn = noise() * gas * (0.14 + 0.58 * load);
      let raw = tailpipe.run(exhaust.run(gas * force + torn * 0.4 + bang));
      // Warm even-order exhaust manifold saturation (bounded before DC-blocking highpass)
      const sat = Math.tanh(raw * (0.95 + 0.45 * load));
      let x = raw * 0.68 + sat * 0.42 + 0.11 * sat * sat;
      rumble.run(x);
      x -= rumble.low;

      let sound =
        b0.run(x) * l0 + b1.run(x) * l1 + b2.run(x) * l2 + b3.run(x) * l3 + b4.run(x) * l4 + b5.run(x) * l5;
      muffler.run(sound + rasp.run(x) * (0.38 + 0.46 * rpmNorm) * (0.25 + 0.75 * load));
      sound = muffler.low + subFilter.low * 0.55;

      // Muscular 4.0L V8 plenum roar & exotic high-RPM howl (4000–6800 RPM)
      const breath = plenum.run((push * 0.55 - 0.35) * (0.08 + load) + noise() * push * 0.18 * load);
      const howlScale = 0.3 + 0.95 * limit((rpm - 1400) / 4800);
      sound += (roar0.run(breath) * 0.72 + roar1.run(breath) * 0.78) * howlScale;
      sound += hiss.run(noise() * push * 0.55) * (0.03 + 0.055 * rpmNorm);

      // Twin-turbo detuned compressor howl (two turbines beating softly under boost)
      turbine += turbineStep;
      if (turbine >= 1) turbine -= Math.floor(turbine);
      turbine2 += turbine2Step;
      if (turbine2 >= 1) turbine2 -= Math.floor(turbine2);
      const twinWhine = (Math.sin(turbine * TWO_PI) + Math.sin(turbine2 * TWO_PI)) * 0.5;
      sound += twinWhine * (0.028 + 0.02 * rpmNorm) * spoolSq;
      sound += whoosh.run(noise()) * 0.24 * spool * (0.25 + 0.75 * load);
      if (dump > 0.01) sound += valve.run(noise()) * dump * (0.75 + 0.35 * Math.sin(time * TWO_PI * 25));

      if (switchFade < 1) {
        switchFade += switchFadeStep;
        if (switchFade > 1) switchFade = 1;
      }
      const engineOut = Math.tanh(sound * limit(rpm / 380) * 0.82) * 0.84 * switchFade;

      if (!fxActive) {
        out[k] = engineOut;
        continue;
      }

      let fx = 0;
      if (hasBackfire) {
        backfireAmp *= backfireAmpDecay;
        backfireBoom *= backfireBoomDecay;
        boomPhase += boomFreq * (0.65 + 0.55 * backfireBoom) * invRate;
        if (boomPhase >= 1) boomPhase -= Math.floor(boomPhase);
        const n = noise();
        const crack = backfireBand.run(n * backfireAmp * 2.3);
        const boom = (Math.sin(boomPhase * TWO_PI) * 0.8 + backfireLow.run(n) * 0.72) * backfireBoom;
        fx += crack * 0.96 + boom * 0.86;
      }
      if (hasBov) {
        bovFlutter += bovStep;
        if (bovFlutter >= 1) bovFlutter -= Math.floor(bovFlutter);
        bovCarrier += bovCarrierStep;
        if (bovCarrier >= 1) bovCarrier -= Math.floor(bovCarrier);
        const chop = 0.5 + 0.5 * Math.sin(bovFlutter * TWO_PI);
        const gate = 0.18 + 0.82 * chop * chop;
        const src = noise() * 1.55 + Math.sin(bovCarrier * TWO_PI) * 0.45;
        fx += (bovFilter0.run(src) * 0.95 + bovFilter1.run(src) * 0.56) * bovEnv * gate * 1.4;
      }
      if (hasNitro) {
        const turbFreq = 640 + 1180 * nitroEnv + 460 * rpmNorm + 380 * nitroIgnite;
        nitroTurbine += turbFreq * invRate;
        if (nitroTurbine >= 1) nitroTurbine -= Math.floor(nitroTurbine);
        const subFreq = 44 + 26 * nitroEnv + 44 * nitroIgnite;
        nitroSubPhase += subFreq * invRate;
        if (nitroSubPhase >= 1) nitroSubPhase -= Math.floor(nitroSubPhase);
        const n = noise();
        const whine = (Math.sin(nitroTurbine * TWO_PI) * 0.65 + Math.sin(nitroTurbine * TWO_PI * 1.5) * 0.3) * 0.14 * nitroEnv;
        const subRoar =
          Math.sin(nitroSubPhase * TWO_PI) * (0.28 * nitroEnv + 0.35 * nitroIgnite) +
          nitroRoar.run(n) * (0.45 * nitroEnv + 0.48 * nitroIgnite);
        const plasma = nitroJet.run(n) * (0.24 * nitroEnv + 0.3 * nitroIgnite);
        fx += whine + subRoar + plasma;
      }
      out[k] = Math.tanh(engineOut + fx * 0.72) * 0.96;
    }

    this.time = time;
    this.rpm = rpm;
    this.load = load;
    this.phase = phase;
    this.at = at;
    this.pop = pop;
    this.turbine = turbine;
    this.turbine2 = turbine2;
    this.switchFade = switchFade;
    this.backfireAmp = backfireAmp;
    this.backfireBoom = backfireBoom;
    this.boomPhase = boomPhase;
    this.bovFlutter = bovFlutter;
    this.bovCarrier = bovCarrier;
    this.nitroTurbine = nitroTurbine;
    this.nitroSubPhase = nitroSubPhase;
  }

  /**
   * Futuristic Dual-Motor Cyberpunk Electric Powertrain (Tesla Cybercab-2077).
   * Smooth harmonic sine + soft-filtered triangle inverter sweep scaling cleanly with motor RPM & speed,
   * paired with warm cyber power-bus sub-resonance — zero harsh buzz or aliasing.
   */
  private fillElectric(out: Float32Array, s: SoundState) {
    const {
      invRate,
      rpmAlpha,
      loadAlpha,
      switchFadeStep,
      evTone,
      evResonance,
      nitroRoar,
      nitroJet,
    } = this;
    const targetRpm = s.rpm;
    const targetLoad = s.load;
    const speedNorm = limit(this.evSpeed / 85);
    const nitroEnv = this.nitroEnv;
    const nitroIgnite = this.nitroIgnite;
    const hasNitro = nitroEnv > 0.002 || nitroIgnite > 0.002;

    let time = this.time;
    let rpm = this.rpm;
    let load = this.load;
    let switchFade = this.switchFade;
    let phaseA = this.evPhaseA;
    let phaseB = this.evPhaseB;
    let phaseSub = this.evPhaseSub;
    let phaseInv = this.evPhaseInv;
    let nitroTurbine = this.nitroTurbine;
    let nitroSubPhase = this.nitroSubPhase;

    for (let k = 0; k < out.length; k++) {
      time += invRate;
      rpm += (targetRpm - rpm) * rpmAlpha;
      load += (targetLoad - load) * loadAlpha;

      const rpmNorm = limit(rpm / 11000);
      // Silent when stationary and motor RPM is zero; smoothly awakens with rotation or speed
      const gate = limit(Math.max(rpm / 420, speedNorm * 16));
      if (switchFade < 1) {
        switchFade += switchFadeStep;
        if (switchFade > 1) switchFade = 1;
      }

      // Dual slightly-detuned motor carriers (front + rear AWD inverters) create silky futuristic warmth
      const baseFreq = 92 + 560 * rpmNorm + 240 * speedNorm;
      const rearFreq = baseFreq * 1.0075;
      const subFreq = 48 + 78 * rpmNorm + 24 * load;
      const invFreq = 920 + 2450 * rpmNorm + 580 * speedNorm;

      phaseA += baseFreq * invRate;
      if (phaseA >= 1) phaseA -= Math.floor(phaseA);
      phaseB += rearFreq * invRate;
      if (phaseB >= 1) phaseB -= Math.floor(phaseB);
      phaseSub += subFreq * invRate;
      if (phaseSub >= 1) phaseSub -= Math.floor(phaseSub);
      phaseInv += invFreq * invRate;
      if (phaseInv >= 1) phaseInv -= Math.floor(phaseInv);

      // Soft triangle wave: 1 - 4 * |p - 0.5| (smooth odd harmonics, zero harsh square edge)
      const triA = 1 - 4 * Math.abs(phaseA - 0.5);
      const triB = 1 - 4 * Math.abs(phaseB - 0.5);
      const sinA = Math.sin(phaseA * TWO_PI);
      const sinB = Math.sin(phaseB * TWO_PI);
      const fifth = Math.sin(phaseA * TWO_PI * 1.5);
      const octave = Math.sin(phaseB * TWO_PI * 2);

      // Torque demand opens harmonic fifth/octave singing + resonant cyber power-bus warmth
      const driveLevel = 0.16 + 0.52 * load + 0.32 * rpmNorm;
      const rawMotor =
        (sinA + sinB) * 0.28 +
        (triA + triB) * (0.12 + 0.18 * load) +
        fifth * (0.09 + 0.16 * load) +
        octave * (0.05 + 0.11 * load);

      evTone.run(rawMotor);
      const smoothMotor = evTone.low * 0.84 + evResonance.run(rawMotor) * (0.18 + 0.24 * load);
      const powerSub = Math.sin(phaseSub * TWO_PI) * (0.14 + 0.34 * load) * (0.35 + 0.65 * rpmNorm);
      const inverterShimmer = Math.sin(phaseInv * TWO_PI) * (0.014 + 0.032 * load) * (0.2 + 0.8 * rpmNorm);

      let evOut = Math.tanh((smoothMotor * driveLevel + powerSub + inverterShimmer) * 1.15) * 0.66 * gate * switchFade;

      if (hasNitro) {
        const turbFreq = 760 + 1280 * nitroEnv + 520 * rpmNorm + 400 * nitroIgnite;
        nitroTurbine += turbFreq * invRate;
        if (nitroTurbine >= 1) nitroTurbine -= Math.floor(nitroTurbine);
        const nSubFreq = 48 + 28 * nitroEnv + 46 * nitroIgnite;
        nitroSubPhase += nSubFreq * invRate;
        if (nitroSubPhase >= 1) nitroSubPhase -= Math.floor(nitroSubPhase);
        const n = noise();
        const whine =
          (Math.sin(nitroTurbine * TWO_PI) * 0.65 + Math.sin(nitroTurbine * TWO_PI * 1.5) * 0.32) * 0.18 * nitroEnv;
        const subRoar =
          Math.sin(nitroSubPhase * TWO_PI) * (0.24 * nitroEnv + 0.3 * nitroIgnite) +
          nitroRoar.run(n) * (0.34 * nitroEnv + 0.38 * nitroIgnite);
        const plasma = nitroJet.run(n) * (0.26 * nitroEnv + 0.3 * nitroIgnite);
        evOut = Math.tanh(evOut + (whine + subRoar + plasma) * 0.72) * 0.94;
      }

      out[k] = evOut;
    }

    this.time = time;
    this.rpm = rpm;
    this.load = load;
    this.switchFade = switchFade;
    this.evPhaseA = phaseA;
    this.evPhaseB = phaseB;
    this.evPhaseSub = phaseSub;
    this.evPhaseInv = phaseInv;
    this.nitroTurbine = nitroTurbine;
    this.nitroSubPhase = nitroSubPhase;
  }
}

/**
 * VTOL Antigrav Hover Hum & Vertical Ion-Thrust Voice (zero-GC, active for all cars in flight).
 * Early-outs at 0 CPU cost whenever grounded (`flightBlend === 0`).
 */
class FlightVoice {
  private blend = 0;
  private thrust = 0;
  private speed = 0;
  private nitro = 0;
  private phaseCore = 0;
  private phaseFifth = 0;
  private phaseJet = 0;
  private lfo = 0;
  private readonly invRate: number;
  private readonly blendAlpha: number;
  private readonly thrustAlpha: number;
  private readonly humFilter: Filter;
  private readonly airFilter: Filter;

  constructor(rate: number) {
    this.invRate = 1 / rate;
    this.blendAlpha = 28 / rate;
    this.thrustAlpha = 36 / rate;
    this.humFilter = new Filter(rate, 260, 1.4);
    this.airFilter = new Filter(rate, 760, 1.3);
  }

  prepare(s: SoundState, dt: number) {
    const targetBlend = limit(s.flightBlend ?? 0);
    const targetThrust = limit(s.flightThrust ?? 0);
    if (this.blend < 1e-4 && targetBlend < 1e-4) {
      this.blend = 0;
      return;
    }
    const ease = 1 - Math.exp(-dt / 0.055);
    this.speed += (s.speed - this.speed) * ease;
    this.nitro += (limit(s.nitro ?? 0) - this.nitro) * ease;
    const pace = limit(this.speed / 95);
    this.humFilter.tune(140 + 280 * targetThrust + 120 * pace + 110 * this.nitro, 1.5);
    this.airFilter.tune(420 + 1350 * targetThrust + 650 * pace + 500 * this.nitro, 1.25);
  }

  add(out: Float32Array, s: SoundState) {
    const targetBlend = limit(s.flightBlend ?? 0);
    if (this.blend < 1e-4 && targetBlend < 1e-4) return;

    const targetThrust = limit(s.flightThrust ?? 0);
    const pace = limit(this.speed / 95);
    const nitro = this.nitro;
    const { invRate, blendAlpha, thrustAlpha, humFilter, airFilter } = this;

    let blend = this.blend;
    let thrust = this.thrust;
    let phaseCore = this.phaseCore;
    let phaseFifth = this.phaseFifth;
    let phaseJet = this.phaseJet;
    let lfo = this.lfo;

    for (let k = 0; k < out.length; k++) {
      blend += (targetBlend - blend) * blendAlpha;
      thrust += (targetThrust - thrust) * thrustAlpha;
      if (blend < 1e-5) continue;

      // Deep resonant antigrav hover pulse + rising climb turbine sweep
      const coreFreq = 56 + 38 * thrust + 18 * pace + 16 * nitro;
      const fifthFreq = coreFreq * 1.498;
      const jetFreq = 210 + 490 * thrust + 280 * pace + 220 * nitro;

      phaseCore += coreFreq * invRate;
      if (phaseCore >= 1) phaseCore -= Math.floor(phaseCore);
      phaseFifth += fifthFreq * invRate;
      if (phaseFifth >= 1) phaseFifth -= Math.floor(phaseFifth);
      phaseJet += jetFreq * invRate;
      if (phaseJet >= 1) phaseJet -= Math.floor(phaseJet);
      lfo += (3.8 + 4.4 * thrust) * invRate;
      if (lfo >= 1) lfo -= Math.floor(lfo);

      const pulse = 0.84 + 0.16 * Math.sin(lfo * TWO_PI);
      const triCore = 1 - 4 * Math.abs(phaseCore - 0.5);
      const hoverHarm =
        Math.sin(phaseCore * TWO_PI) * 0.44 +
        triCore * 0.22 +
        Math.sin(phaseFifth * TWO_PI) * (0.24 + 0.18 * thrust);
      humFilter.run(hoverHarm);
      const deepHum = (humFilter.low * 0.78 + hoverHarm * 0.22) * pulse;

      const thrustSweep = Math.sin(phaseJet * TWO_PI) * (0.07 + 0.16 * thrust + 0.08 * pace);
      const ionAir = airFilter.run(noise()) * (0.1 + 0.26 * thrust + 0.12 * nitro);

      const hoverSample = (deepHum * (0.34 + 0.28 * thrust) + thrustSweep + ionAir) * blend;
      out[k] = Math.tanh(out[k] + hoverSample) * 0.98;
    }

    this.blend = blend;
    this.thrust = thrust;
    this.phaseCore = phaseCore;
    this.phaseFifth = phaseFifth;
    this.phaseJet = phaseJet;
    this.lfo = lfo;
  }
}

/** Tyres on the road, and air over the body */
class RoadVoice {
  private skid = 0;
  private speed = 0;
  private slide = 0;
  private rough = 0;
  private flightBlend = 0;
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
    this.flightBlend += (limit(s.flightBlend ?? 0) - this.flightBlend) * ease;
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
    const groundMix = 1 - 0.88 * this.flightBlend;
    const rollGain = 0.2 * pace ** 0.8 * (1 + rough) * groundMix;
    const stoneGain = 0.55 * rough * Math.min(speed / 9, 1) * groundMix;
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
 * Crunchy loose-gravel granular bed + crisp sporadic metallic underbody / wheel-arch stone pings (zero GC).
 * Early-outs at 0 CPU cost on asphalt whenever `dirtIntensity < 0.01` and all decay tails have finished.
 */
class GravelVoice {
  private dirt = 0;
  private spray = 0;
  private speed = 0;
  private slide = 0;
  private flightBlend = 0;
  private grainEnv = 0;
  private churnPhase = 0;
  private pingCooldown = 0;
  private pingCursor = 0;
  private activePings = 0;

  // Fixed 4-voice zero-alloc stone-ping resonators (crisp strike click + 2 inharmonic sheet-metal modes)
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
    this.flightBlend += (limit(s.flightBlend ?? 0) - this.flightBlend) * ease;

    const speedNorm = limit(this.speed / 45);
    const slideNorm = limit(this.slide / 16);
    // Retune earthy aggregate rumble + crisp dry pebble crackle bands with speed & slip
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
      invRate,
      envAlpha,
      grainDecay,
      clickDecay,
      crunchLow,
      crunchHigh,
      pingAmp,
      pingDecay,
      pingClick,
      pingPhase1,
      pingPhase2,
      pingStep1,
      pingStep2,
    } = this;

    const groundMix = 1 - 0.88 * this.flightBlend;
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

      // Layer 1: Granular loose-gravel crunch bed (modulated earth band + coarse stochastic pebble crackle)
      if (dirt > 1e-4 && groundMix > 1e-3) {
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
        const bedLevel = dirt * (0.15 + 0.26 * dirt + 0.18 * spray + 0.10 * slideNorm) * speedGate * groundMix;
        sample += (earth * 0.62 + crackle * 0.78) * bedLevel;
      }

      // Layer 2: Crisp sporadic metallic wheel-arch / skidplate stone pings when gravelSpray > 0.15
      if (pingCooldown > 0) pingCooldown -= invRate;
      if (spray > 0.15 && groundMix > 0.1 && pingCooldown <= 0) {
        const sprayExcess = (spray - 0.15) / 0.85;
        const pingProb = (8 + 38 * sprayExcess) * invRate;
        if (Math.random() < pingProb) {
          const slot = pingCursor;
          pingCursor = (pingCursor + 1) & (PING_VOICES - 1);
          if (pingAmp[slot] <= 1e-4) activePings++;
          // Damped aluminum/steel wheel-arch resonance (1.95–4.4 kHz + inharmonic plate mode)
          const f1 = 1950 + Math.random() * 2450;
          const f2 = f1 * (1.52 + Math.random() * 0.28);
          const amp = (0.16 + 0.24 * Math.random()) * (0.35 + 0.65 * sprayExcess) * groundMix;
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
  private readonly flight: FlightVoice;

  constructor(private readonly rate: number) {
    this.engine = new EngineVoice(rate);
    this.road = new RoadVoice(rate);
    this.gravel = new GravelVoice(rate);
    this.flight = new FlightVoice(rate);
  }

  render(out: Float32Array, state: SoundState) {
    const dt = out.length / this.rate;
    this.engine.prepare(state, dt);
    this.road.prepare(state, dt);
    this.gravel.prepare(state, dt);
    this.flight.prepare(state, dt);
    this.engine.fill(out, state);
    this.road.add(out);
    this.gravel.add(out, state);
    this.flight.add(out, state);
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
      out[from + i] +=
        level *
        Math.exp(-t / decay) *
        Math.min(1, t * 2500) *
        (Math.sin(TWO_PI * frequency * t) * (1 - dirt) + noise() * dirt);
    }
  };
  burst(0, 0.9, 58, 0.09, 0.05);
  burst(0, 0.5, 135, 0.05, 0.35);
  burst(0, 0.4, 900, 0.035, 0.95);
  for (let i = 0; i < 60; i++) {
    const start = -Math.log(1 - Math.random() * 0.97) * 0.14;
    const pitch = 260 * 2 ** (Math.random() * 4.3);
    burst(
      start,
      (0.3 * Math.random() * Math.exp(-start / 0.3)) / (1 + pitch / 2500),
      pitch,
      0.006 + 0.03 * Math.random(),
      0.3 + 0.5 * Math.random(),
    );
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
    const v =
      hiss * Math.exp(-t / 0.006) +
      1.6 * low * Math.exp(-t / 0.045) +
      0.7 * Math.sin(TWO_PI * 85 * t) * Math.exp(-t / 0.05) +
      0.1 * hiss * Math.exp(-t / 0.18);
    out[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const inv = 1 / peak;
  for (let i = 0; i < len; i++) out[i] *= inv;
  return out;
}
