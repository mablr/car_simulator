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
  /** Continuous wet-road tyre spray intensity, 0..1 */
  wetSpray?: number;
  /** Standing puddle immersion intensity under moving wheels, 0..1 */
  puddleDepth?: number;
  /** Bodywork dragged along stone, 0..1 */
  scrape?: number;
  /** Engine acoustic profile: 0 = Alpine A110 inline-4 (default), 1 = Audi Sport Quattro S1 inline-5 turbo, 2 = Red Bull RB19 1.6L V6 Turbo-Hybrid F1 */
  engineProfile?: number;
}

export const SILENT: SoundState = {
  rpm: 0, load: 0, boost: 0, shifts: 0, speed: 0, skid: 0, slide: 0, rough: 0, dirtIntensity: 0, gravelSpray: 0, wetSpray: 0, puddleDepth: 0, scrape: 0, engineProfile: 0,
};

export const noise = () => Math.random() * 2 - 1;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const limit = (v: number) => Math.min(Math.max(v, 0), 1);

/** Resonant filter that can be retuned at any moment without clicking */
export class Filter {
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
export const TWO_PI = Math.PI * 2;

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

/**
 * 1985 Audi Sport Quattro S1 2.1L 20V inline-5 (firing order 1-2-4-5-3).
 * Relative combustion pulse gain and exhaust-runner transit delay (s) to the KKK K27 collector
 * (at ~850°C hot exhaust speed of sound ~657 m/s: cyl 1 furthest front, cyl 4 right beside turbo).
 */
const I5_CYLINDERS = [
  [1.06, 0.00084], // Cyl 1 - front, longest runner
  [0.95, 0.00063], // Cyl 2
  [1.04, 0.00034], // Cyl 4 - nearest K27 turbine scroll
  [0.93, 0.00055], // Cyl 5 - rear
  [1.01, 0.00042], // Cyl 3 - center-close
] as const;
const FIVE_TWO_PI = TWO_PI * 5;

/**
 * 1985 Audi Sport Quattro S1 2.1L 20V Inline-5 Group B Turbo voice (zero-GC inside render loop).
 * Combines 2.5x uneven 5-cylinder firing pulses & odd/half-order header warble (0.5x, 1.25x, 2.5x,
 * 3.75x, 5.0x, 7.5x), throaty 160-420 Hz chest growl, raw 900-2200 Hz rally straight-pipe bark,
 * KKK K27 turbo spool whistle (1,900-6,800 Hz), Group B 14-18 Hz compressor-surge flutter
 * ("stu-tu-tu-tu-tu!"), and high-RPM overrun anti-lag exhaust pops.
 */
class QuattroEngineVoice {
  private cycle2 = 0; // Master 4-crank-rev phase (0.25x crank order) -> exact 0.5x/1.25x/2.5x/3.75x/5x/7.5x
  private rpm = 0;
  private load = 0;
  private heat = 0;
  private spool = 0;
  private peakBoost = 0;
  private recentLoad = 0;
  private flutterArmed = false;
  private flutterActive = false;
  private flutterFromLift = false;
  private flutterAge = 0;
  private flutterPhase = 0;
  private flutterStrength = 0;
  private shifts = 0;
  private turbine = 0;

  // Rally overrun / anti-lag exhaust pop & dry crackle state
  private popEnv = 0;
  private popDecay = 0.999;
  private popPhase = 0;
  private popFreq = 220;
  private crackleEnv = 0;
  private crackleDecay = 0.996;
  private popCooldown = 0;

  private readonly strength = new Float64Array([1, 1, 1, 1, 1]);
  private readonly cylGain = new Float64Array(5);
  private readonly cylDelay = new Int32Array(5);
  private readonly collector = new Float32Array(512);
  private at = 0;

  private readonly invRate: number;
  private readonly inv240Rate: number;
  private readonly rpmAlpha: number;
  private readonly loadAlpha: number;
  private readonly popDroop: number;
  private readonly exhaust: Pipe;
  private readonly sidepipe: Pipe;
  private readonly plenum: Pipe;
  private readonly bodyFilters: Filter[];
  private readonly bodyLevels: Float64Array;
  private readonly bark: Filter;
  private readonly straightPipe: Filter;
  private readonly roar0: Filter;
  private readonly roar1: Filter;
  private readonly valvetrain: Filter;
  private readonly turboWhine: Filter;
  private readonly whoosh: Filter;
  private readonly flutterMain: Filter;
  private readonly flutterBody: Filter;
  private readonly popThump: Filter;
  private readonly popCrackle: Filter;
  private readonly rumble: Filter;
  private turbineFreq = 1900;

  constructor(rate: number) {
    this.invRate = 1 / rate;
    this.inv240Rate = 1 / (240 * rate);
    this.rpmAlpha = 52 / rate;
    this.loadAlpha = 64 / rate;
    this.popDroop = Math.exp(-1 / (0.045 * rate));
    for (let i = 0; i < 5; i++) {
      this.cylGain[i] = I5_CYLINDERS[i][0];
      const d = Math.round(I5_CYLINDERS[i][1] * rate);
      this.cylDelay[i] = d < 510 ? d : 510;
    }
    this.exhaust = new Pipe(rate, 0.0112, -0.46, 0.30);
    this.sidepipe = new Pipe(rate, 0.0038, 0.35, 0.44);
    this.plenum = new Pipe(rate, 0.0026, -0.50, 0.38);

    // Throaty 160-420 Hz five-cylinder chest growl + 900-2200 Hz raw Group B straight-pipe presence
    const bodySpecs = [
      [115, 1.1, 0.65],
      [215, 1.5, 1.35],
      [355, 1.6, 1.15],
      [680, 1.4, 0.72],
      [1260, 1.35, 0.82],
      [1950, 1.25, 0.56],
    ] as const;
    this.bodyFilters = bodySpecs.map(([f, q]) => new Filter(rate, f, q));
    this.bodyLevels = Float64Array.from(bodySpecs, (s) => s[2]);

    this.bark = new Filter(rate, 1350, 1.35);
    this.straightPipe = new Filter(rate, 1450, 0.72);
    this.roar0 = new Filter(rate, 260, 2.0);
    this.roar1 = new Filter(rate, 580, 1.9);
    this.valvetrain = new Filter(rate, 4200, 0.7);
    this.turboWhine = new Filter(rate, 2200, 12.0);
    this.whoosh = new Filter(rate, 2200, 1.15);
    this.flutterMain = new Filter(rate, 2350, 3.6);
    this.flutterBody = new Filter(rate, 1820, 2.6);
    this.popThump = new Filter(rate, 250, 1.45);
    this.popCrackle = new Filter(rate, 1180, 1.1);
    this.rumble = new Filter(rate, 28, 0.7);
  }

  /** Reset transient state cleanly when switching engine profiles (zero allocations) */
  onSwitch(s: SoundState) {
    this.shifts = s.shifts;
    this.flutterArmed = false;
    this.flutterActive = false;
    this.flutterAge = 0;
    this.flutterStrength = 0;
    this.peakBoost = 0;
    this.recentLoad = 0;
    this.popEnv = 0;
    this.crackleEnv = 0;
    this.popCooldown = 0;
    this.collector.fill(0);
    this.at = 0;
  }

  private triggerFlutter(strength: number, fromLift: boolean) {
    const lvl = limit((strength - 0.2) / 0.8);
    const nextStrength = 0.62 + 0.38 * lvl;
    if (nextStrength > this.flutterStrength || !this.flutterActive) {
      this.flutterStrength = nextStrength;
    }
    this.flutterAge = 0;
    this.flutterPhase = 0.04;
    this.flutterFromLift = fromLift;
    this.flutterActive = true;
  }

  private triggerPop(amp: number, big: boolean) {
    const invRate = this.invRate;
    const nextPop = this.popEnv + amp;
    this.popEnv = nextPop > 1.25 ? 1.25 : nextPop;
    this.popFreq = big ? 145 + Math.random() * 145 : 235 + Math.random() * 185;
    this.popPhase = 0;
    this.popDecay = Math.exp(-invRate / (big ? 0.024 + Math.random() * 0.014 : 0.012 + Math.random() * 0.008));
    const nextCrackle = this.crackleEnv + amp * 1.05;
    this.crackleEnv = nextCrackle > 1.3 ? 1.3 : nextCrackle;
    this.crackleDecay = Math.exp(-invRate / (0.0045 + Math.random() * 0.0045));
  }

  /** Slow-moving controls and filter retuning, once per audio block */
  prepare(s: SoundState, dt: number) {
    const safeRpm = s.rpm > 0 && s.rpm < 20000 ? s.rpm : 0;
    const safeLoad = limit(s.load || 0);
    const safeBoost = limit(s.boost || 0);

    // Exhaust thermal energy for rally overrun pops
    this.heat += (safeLoad - this.heat) * (1 - Math.exp(-dt / (safeLoad > this.heat ? 0.45 : 1.5)));

    // KKK K27 turbocharger shaft spool speed
    const rpmNorm = limit((safeRpm - 1400) / 5800);
    const targetSpool = safeRpm > 500
      ? limit(safeBoost * (0.42 + 0.58 * rpmNorm) + 0.10 * rpmNorm * safeLoad)
      : 0;
    const spoolTau = targetSpool > this.spool ? 0.20 : 0.36;
    this.spool += (targetSpool - this.spool) * (1 - Math.exp(-dt / spoolTau));

    // Peak boost & recent load tracking for Group B lift-off / shift compressor surge flutter
    if (safeBoost > this.peakBoost) {
      this.peakBoost = safeBoost;
    } else {
      this.peakBoost *= Math.exp(-dt / 0.55);
    }
    if (safeLoad > this.recentLoad) {
      this.recentLoad = safeLoad;
    } else {
      this.recentLoad *= Math.exp(-dt / 0.18);
    }
    if (safeLoad > 0.45 && (safeBoost > 0.35 || this.peakBoost > 0.35)) {
      this.flutterArmed = true;
    }

    let triggered = false;
    if (s.shifts !== this.shifts) {
      this.shifts = s.shifts;
      const shiftBoost = Math.max(safeBoost, this.peakBoost, this.spool);
      if (shiftBoost > 0.35) {
        this.triggerFlutter(shiftBoost, false);
        this.flutterArmed = false;
        triggered = true;
      }
      if (safeLoad > 0.4) {
        this.triggerPop(0.75 + 0.25 * Math.random(), true);
      }
    }

    if (!triggered && this.flutterArmed) {
      const loadDrop = this.recentLoad - safeLoad;
      const activeBoost = Math.max(safeBoost, this.peakBoost);
      if (loadDrop > 0.28 && safeLoad < 0.32 && activeBoost > 0.35) {
        this.triggerFlutter(activeBoost, true);
        this.flutterArmed = false;
      }
    }

    // Dynamic filter tuning
    const revFrac = limit(safeRpm / 7800);
    this.bark.tune(mix(980, 2120, limit(revFrac * 0.65 + safeLoad * 0.45)), 1.35);
    this.straightPipe.tune(mix(1250, 2400, revFrac) + 4600 * this.load, 0.72);

    const turboCurve = limit(this.spool * 0.82 + rpmNorm * 0.18 * limit(safeBoost * 1.4));
    const turboFreq = mix(1900, 6800, turboCurve);
    this.turbineFreq = turboFreq;
    this.turboWhine.tune(turboFreq, 12.0);
    this.whoosh.tune(1250 + 2500 * this.spool, 1.15);

    if (this.flutterActive) {
      const p = limit(this.flutterAge / 0.46);
      const sweepMain = mix(2380, 1100, p * (0.72 + 0.28 * p));
      const sweepBody = sweepMain * 0.78;
      this.flutterMain.tune(sweepMain, 3.6);
      this.flutterBody.tune(sweepBody, 2.6);
    }
  }

  fill(out: Float32Array, s: SoundState) {
    const {
      collector, cylGain, cylDelay, strength, bodyFilters, bodyLevels,
      invRate, inv240Rate, rpmAlpha, loadAlpha, popDroop,
    } = this;
    const targetRpm = s.rpm > 0 && s.rpm < 20000 ? s.rpm : 0;
    const targetLoad = limit(s.load || 0);
    const heat = this.heat;
    const spool = this.spool;
    const spoolSq = spool * spool;
    const turbineStep = this.turbineFreq * invRate;

    const exhaust = this.exhaust;
    const sidepipe = this.sidepipe;
    const plenum = this.plenum;
    const rumble = this.rumble;
    const bark = this.bark;
    const straightPipe = this.straightPipe;
    const roar0 = this.roar0;
    const roar1 = this.roar1;
    const valvetrain = this.valvetrain;
    const turboWhine = this.turboWhine;
    const whoosh = this.whoosh;
    const flutterMain = this.flutterMain;
    const flutterBody = this.flutterBody;
    const popThump = this.popThump;
    const popCrackle = this.popCrackle;

    const b0 = bodyFilters[0], b1 = bodyFilters[1], b2 = bodyFilters[2];
    const b3 = bodyFilters[3], b4 = bodyFilters[4], b5 = bodyFilters[5];
    const l0 = bodyLevels[0], l1 = bodyLevels[1], l2 = bodyLevels[2];
    const l3 = bodyLevels[3], l4 = bodyLevels[4], l5 = bodyLevels[5];

    let rpm = this.rpm;
    let load = this.load;
    let cycle2 = this.cycle2;
    let at = this.at;
    let turbine = this.turbine;
    let flutterActive = this.flutterActive;
    const flutterFromLift = this.flutterFromLift;
    let flutterAge = this.flutterAge;
    let flutterPhase = this.flutterPhase;
    const flutterStrength = this.flutterStrength;
    let popEnv = this.popEnv;
    let popDecay = this.popDecay;
    let popPhase = this.popPhase;
    let popFreq = this.popFreq;
    let crackleEnv = this.crackleEnv;
    let crackleDecay = this.crackleDecay;
    let popCooldown = this.popCooldown;

    for (let k = 0; k < out.length; k++) {
      rpm += (targetRpm - rpm) * rpmAlpha;
      load += (targetLoad - load) * loadAlpha;
      const rpmGate = limit(rpm / 380);

      let hotSound = 0;
      let coldSound = 0;

      if (rpmGate > 1e-5) {
        const cycle2Step = rpm * inv240Rate;
        cycle2 += cycle2Step;
        if (cycle2 >= 1) cycle2 -= Math.floor(cycle2);
        const phase2 = cycle2 * 2;
        const cylPhase = phase2 >= 1 ? phase2 - 1 : phase2;
        const phaseStep = cycle2Step * 2;

        // Exact phase-locked five-cylinder harmonic family via Chebyshev identities
        // 0.5x (cycle), 1.25x (sub-fifth warble), 2.5x (dominant firing), 3.75x (odd-half), 5.0x, 7.5x
        const a125 = cycle2 * FIVE_TWO_PI;
        const s125 = Math.sin(a125);
        const c125 = Math.cos(a125);
        const s250 = 2 * s125 * c125;
        const c250 = 2 * c125 * c125 - 1;
        const s375 = s250 * c125 + c250 * s125;
        const s500 = 2 * s250 * c250;
        const c500 = 2 * c250 * c250 - 1;
        const s750 = s500 * c250 + c500 * s250;
        const s050 = Math.sin(cylPhase * TWO_PI);

        // 5-cylinder uneven combustion pressure pulses (1-2-4-5-3 unequal runner delays)
        const width = Math.min((mix(0.00095, 0.00028, load) * rpm) / 120, 0.03);
        const invWidth = width > 0 ? 1 / width : Infinity;
        let push = 0;
        for (let i = 0; i < 5; i++) {
          let age = cylPhase + i * 0.2;
          if (age >= 1) age -= 1;
          if (age < phaseStep) {
            const jitter = 1 + noise() * mix(0.17, 0.045, limit(rpm / 3200));
            strength[i] = cylGain[i] * jitter * (1 + 0.07 * c125);
          }
          const x = age * invWidth;
          if (!(x < 14)) continue;
          const pulse = x * Math.exp(1 - x) * strength[i];
          push += pulse;
          collector[(at + cylDelay[i]) & 511] += pulse;
        }
        const gas = collector[at];
        collector[at] = 0;
        at = (at + 1) & 511;

        const rpmNorm = limit(rpm / 7500);
        const lowEnd = 1 - limit((rpm - 1200) / 4800);
        const headerWave =
          s250 * (0.56 + 0.36 * load) +
          s500 * (0.28 + 0.30 * load + 0.18 * rpmNorm) +
          s750 * (0.12 + 0.24 * load * (0.35 + 0.65 * rpmNorm)) +
          s125 * (0.22 + 0.14 * lowEnd + 0.08 * load) +
          s375 * (0.15 + 0.16 * load + 0.08 * rpmNorm) +
          s050 * (0.15 + 0.16 * lowEnd);

        const force = (0.20 + 0.96 * load) / (1 + 0.42 * rpmNorm);
        const gasNoise = noise();
        const torn = gasNoise * gas * (0.09 + 0.48 * load);
        const exhaustIn =
          (gas * force + headerWave * (0.055 + 0.135 * load)) * (1 + 0.06 * gasNoise * load) +
          torn * 0.28;
        let x = sidepipe.run(exhaust.run(exhaustIn));
        rumble.run(x);
        x -= rumble.low;

        // Throaty 160-420 Hz chest growl + 900-2200 Hz raw Group B straight-pipe bark under load
        const body =
          b0.run(x) * l0 + b1.run(x) * l1 + b2.run(x) * l2 +
          b3.run(x) * l3 + b4.run(x) * l4 + b5.run(x) * l5;
        const barkDrive = Math.tanh(x * (1.35 + 1.65 * load));
        const rawBark = bark.run(barkDrive) * (0.06 + 0.56 * load);
        straightPipe.run(body + rawBark);
        let engineSound = straightPipe.low;

        // Front-mounted 20V aluminum plenum breathing & mechanical valvetrain grit
        const breath = plenum.run((push - 0.42) * (0.04 + 0.85 * load) + noise() * push * 0.22 * load);
        engineSound += (roar0.run(breath) * 0.42 + roar1.run(breath) * 0.52) * (0.22 + 0.78 * limit(rpm / 5400));
        engineSound += valvetrain.run(noise() * push) * (0.025 + 0.045 * rpmNorm);

        hotSound += engineSound * rpmGate;
      }

      // KKK K27 Turbocharger Spool Whistle (1,900 -> 6,800 Hz resonant air whine + subtle harmonic blade-pass)
      if (spool > 0.01) {
        const whiteTurbo = noise();
        turbine += turbineStep * (1 + 0.008 * whiteTurbo);
        if (turbine >= 1) turbine -= Math.floor(turbine);
        const bladeWhistle = (Math.sin(turbine * TWO_PI) * 0.72 + Math.sin(turbine * 2 * TWO_PI) * 0.22) * 0.026 * spoolSq;
        const airWhine = turboWhine.run(whiteTurbo) * 0.48 * spool * (0.25 + 0.75 * spool);
        const intakeWhoosh = whoosh.run(noise()) * 0.16 * spool * (0.2 + 0.8 * load);
        coldSound += bladeWhistle + airWhine + intakeWhoosh;
      }

      // Iconic Group B Compressor Surge / Wastegate Flutter ("stu-tu-tu-tu-tu!")
      // ~0.45 s decaying 14-18 Hz amplitude-modulated bandpassed air-chop burst sweeping 2,400 -> 1,100 Hz
      if (flutterActive) {
        const ageStep = flutterFromLift && load > 0.65 ? invRate * 4.5 : invRate;
        flutterAge += ageStep;
        if (flutterAge >= 0.49) {
          flutterActive = false;
        } else {
          const p = flutterAge * 2.127659574468085; // flutterAge / 0.47
          const pClamped = p < 1 ? p : 1;
          const chopHz = mix(17.5, 14.2, pClamped);
          flutterPhase += chopHz * invRate;
          if (flutterPhase >= 1) flutterPhase -= Math.floor(flutterPhase);

          // Crisp percussive compressor blade-stall chop envelope (deep 14-18 Hz AM)
          const chop = flutterPhase < 0.2
            ? flutterPhase * 5
            : Math.exp(-(flutterPhase - 0.2) * 3.8);
          const am = 0.06 + 0.94 * chop;
          const attack = flutterAge < 0.006 ? flutterAge * 166.66666666666666 : 1;
          const p2 = pClamped * pClamped;
          const tailFade = 1 - p2 * p2;
          const env = attack * Math.exp(-flutterAge * 3.2) * tailFade;

          const air = noise();
          const burst = flutterMain.run(air) * 2.45 + flutterBody.run(air) * 1.1;
          coldSound += burst * env * am * flutterStrength * 0.88;
        }
      }

      // Rally Exhaust Overrun Crackle / Anti-Lag Pops (high-RPM off-throttle: rpm > 3500 && load < 0.08)
      if (popCooldown > 0) popCooldown -= invRate;
      if (rpm > 3500 && load < 0.08 && popCooldown <= 0) {
        const rpmExc = limit((rpm - 3500) / 3500);
        const rateHz = (7.5 + 12.5 * heat) * (0.50 + 0.50 * rpmExc);
        if (Math.random() < rateHz * invRate) {
          const big = Math.random() < 0.48 + 0.25 * heat;
          const amp = (big ? 0.82 + 0.38 * Math.random() : 0.45 + 0.35 * Math.random()) * (0.62 + 0.38 * rpmExc);
          popEnv = popEnv + amp > 1.35 ? 1.35 : popEnv + amp;
          popFreq = big ? 145 + Math.random() * 145 : 235 + Math.random() * 185;
          popPhase = 0;
          popDecay = Math.exp(-invRate / (big ? 0.024 + Math.random() * 0.014 : 0.013 + Math.random() * 0.008));
          crackleEnv = crackleEnv + amp * 1.15 > 1.4 ? 1.4 : crackleEnv + amp * 1.15;
          crackleDecay = Math.exp(-invRate / (0.005 + Math.random() * 0.0045));
          popCooldown = Math.random() < 0.38 ? 0.026 + Math.random() * 0.024 : 0.058 + Math.random() * 0.082;
        }
      }

      if (popEnv > 1e-4 || crackleEnv > 1e-4) {
        popPhase += popFreq * invRate;
        if (popPhase >= 1) popPhase -= Math.floor(popPhase);
        popFreq *= popDroop;
        if (popFreq < 120) popFreq = 120;
        const popNoise = noise();
        const woody = (Math.sin(popPhase * TWO_PI) * 0.78 + popThump.run(popNoise) * 3.8) * popEnv;
        const drySnap = popCrackle.run(popNoise) * crackleEnv * 2.8;
        hotSound += woody * 0.72 + drySnap * 0.46;
        popEnv *= popDecay;
        crackleEnv *= crackleDecay;
        if (popEnv <= 1e-4) popEnv = 0;
        if (crackleEnv <= 1e-4) crackleEnv = 0;
      }

      // Separate hot exhaust saturation from cold K27 intake/compressor whistle & surge flutter
      const saturatedExhaust = Math.tanh(hotSound * 0.78) * 0.80;
      out[k] = Math.tanh(saturatedExhaust + coldSound) * 0.88;
    }

    this.rpm = rpm;
    this.load = load;
    this.cycle2 = cycle2;
    this.at = at;
    this.turbine = turbine;
    this.flutterActive = flutterActive;
    this.flutterAge = flutterAge;
    this.flutterPhase = flutterPhase;
    this.popEnv = popEnv;
    this.popDecay = popDecay;
    this.popPhase = popPhase;
    this.popFreq = popFreq;
    this.crackleEnv = crackleEnv;
    this.crackleDecay = crackleDecay;
    this.popCooldown = popCooldown;
  }
}

/**
 * 2023 Red Bull RB19 Honda RBPTH001 1.6L 90-degree V6 Turbo-Hybrid (firing order 1-4-2-5-3-6).
 * Alternating left/right banks merge into a single-exit titanium collector, giving a screaming
 * 3x crank firing order with subtle 1.5x bank-to-bank pulse modulation.
 */
const V6_CYLINDERS = [
  [1.04, 0.00028], // Cyl 1 - Bank A
  [0.94, 0.00044], // Cyl 4 - Bank B
  [1.02, 0.00033], // Cyl 2 - Bank A
  [0.97, 0.00049], // Cyl 5 - Bank B
  [1.05, 0.00030], // Cyl 3 - Bank A
  [0.95, 0.00041], // Cyl 6 - Bank B
] as const;
const THREE_TWO_PI = TWO_PI * 3;

/**
 * 2023 Formula 1 1.6L V6 Turbo-Hybrid (Honda RBPTH001) voice (zero per-sample allocations,
 * AudioWorklet safe).
 * - 3x crank V6 firing order (625 Hz @ 12,500 RPM) + titanium single-exit collector harmonics
 *   (3x, 6x, 9x, 12x, 18x crank) with uneven left/right bank pulse modulation (1.5x).
 * - MGU-H high-frequency turbine whistle (5,500 -> 13,500 Hz metallic sheen scaling with boost & rpm).
 * - MGU-K electric motor whine (1,800 -> 5,200 Hz under full-throttle deployment & off-throttle regen).
 * - Ultra-crisp 25 ms seamless F1 upshift crack & sharp high-RPM exhaust overrun rasp on lift-off.
 */
class F1V6Voice {
  private cycle = 0; // 720-degree 4-stroke cycle (0.5x crank order)
  private rpm = 0;
  private load = 0;
  private heat = 0;
  private recentLoad = 0;
  private spool = 0;
  private mguHPhase = 0;
  private mguKPhase = 0;
  private overrunPhase = 0;
  private liftRaspEnv = 0;

  // Seamless 25 ms F1 upshift crack state
  private shifts = 0;
  private shiftCrackActive = false;
  private shiftCrackAge = 0;
  private shiftCrackPhase = 0;
  private shiftCrackAmp = 0;

  // Output DC blocker state
  private dcPrevIn = 0;
  private dcPrevOut = 0;

  private readonly strength = new Float64Array([1, 1, 1, 1, 1, 1]);
  private readonly cylGain = new Float64Array(6);
  private readonly cylDelay = new Int32Array(6);
  private readonly collector = new Float32Array(256);
  private at = 0;

  private readonly invRate: number;
  private readonly inv120Rate: number;
  private readonly maxSafeFreq: number;
  private readonly rpmAlpha: number;
  private readonly loadAlpha: number;
  private readonly dcCoeff: number;

  private readonly exhaust: Pipe;
  private readonly megaphone: Pipe;
  private readonly intake: Pipe;
  private readonly bodyFilters: Filter[];
  private readonly bodyLevels: Float64Array;
  private readonly screamEdge: Filter;
  private readonly titaniumOut: Filter;
  private readonly intakeRes0: Filter;
  private readonly intakeRes1: Filter;
  private readonly mguHWhine: Filter;
  private readonly mguKFilter: Filter;
  private readonly shiftCrackMid: Filter;
  private readonly shiftCrackHi: Filter;
  private readonly overrunRasp: Filter;
  private readonly rumble: Filter;

  constructor(rate: number) {
    this.invRate = 1 / rate;
    this.inv120Rate = 1 / (120 * rate);
    this.maxSafeFreq = rate * 0.42;
    this.rpmAlpha = 75 / rate;
    this.loadAlpha = 85 / rate;
    this.dcCoeff = Math.max(0.9, 1 - (TWO_PI * 18) / rate);

    for (let i = 0; i < 6; i++) {
      this.cylGain[i] = V6_CYLINDERS[i][0];
      const d = Math.round(V6_CYLINDERS[i][1] * rate);
      this.cylDelay[i] = d < 254 ? d : 254;
    }

    // Short, bright thin-wall Inconel/titanium single-exit F1 exhaust + carbon airbox intake
    this.exhaust = new Pipe(rate, 0.0042, -0.38, 0.48);
    this.megaphone = new Pipe(rate, 0.0019, 0.34, 0.58);
    this.intake = new Pipe(rate, 0.0016, -0.44, 0.45);

    // Titanium collector formants spanning the screaming 625 / 1250 / 1875 / 2500 / 3750 Hz bands
    const bodySpecs = [
      [320, 1.3, 0.48],
      [625, 1.6, 1.25],
      [1250, 1.7, 1.16],
      [1875, 1.6, 1.00],
      [2550, 1.5, 0.84],
      [3750, 1.4, 0.66],
    ] as const;
    this.bodyFilters = bodySpecs.map(([f, q]) => new Filter(rate, f, q));
    this.bodyLevels = Float64Array.from(bodySpecs, (s) => s[2]);

    this.screamEdge = new Filter(rate, 2100, 1.35);
    this.titaniumOut = new Filter(rate, 4800, 0.72);
    this.intakeRes0 = new Filter(rate, 520, 2.0);
    this.intakeRes1 = new Filter(rate, 1180, 1.9);
    this.mguHWhine = new Filter(rate, Math.min(8000, this.maxSafeFreq), 14.0);
    this.mguKFilter = new Filter(rate, 2800, 16.0);
    this.shiftCrackMid = new Filter(rate, 1750, 1.45);
    this.shiftCrackHi = new Filter(rate, 4100, 1.2);
    this.overrunRasp = new Filter(rate, 2100, 1.65);
    this.rumble = new Filter(rate, 38, 0.7);
  }

  /** Reset transient state cleanly when switching engine profiles (zero allocations) */
  onSwitch(s: SoundState) {
    this.shifts = s.shifts;
    this.shiftCrackActive = false;
    this.shiftCrackAge = 0;
    this.shiftCrackPhase = 0;
    this.shiftCrackAmp = 0;
    this.liftRaspEnv = 0;
    this.recentLoad = 0;
    this.dcPrevIn = 0;
    this.dcPrevOut = 0;
    this.collector.fill(0);
    this.at = 0;
  }

  /** Slow-moving controls and filter retuning, once per audio block */
  prepare(s: SoundState, dt: number) {
    const safeRpm = Number.isFinite(s.rpm) && s.rpm > 0 ? Math.min(s.rpm, 20000) : 0;
    const safeLoad = Number.isFinite(s.load) ? limit(s.load) : 0;
    const safeBoost = Number.isFinite(s.boost) ? limit(s.boost) : 0;

    // Exhaust thermal energy for high-RPM lift-off overrun rasp
    this.heat += (safeLoad - this.heat) * (1 - Math.exp(-dt / (safeLoad > this.heat ? 0.35 : 1.2)));

    if (safeLoad > this.recentLoad) {
      this.recentLoad = safeLoad;
    } else {
      this.recentLoad *= Math.exp(-dt / 0.16);
    }

    // MGU-H electrically assisted turbocharger shaft spool (fast F1 transient response)
    const rpmNorm = limit((safeRpm - 3500) / 10300);
    const targetSpool = safeRpm > 600
      ? limit(safeBoost * (0.48 + 0.52 * rpmNorm) + 0.14 * rpmNorm * safeLoad)
      : 0;
    const spoolTau = targetSpool > this.spool ? 0.08 : 0.18;
    this.spool += (targetSpool - this.spool) * (1 - Math.exp(-dt / spoolTau));

    // Ultra-crisp 25 ms seamless F1 upshift crack on gear increment under load
    if (s.shifts !== this.shifts) {
      this.shifts = s.shifts;
      if (safeLoad > 0.35 && safeRpm > 3000) {
        this.shiftCrackActive = true;
        this.shiftCrackAge = 0;
        this.shiftCrackPhase = 0;
        this.shiftCrackAmp = 0.8 + 0.2 * safeLoad;
      }
    }

    // Sharp lift-off exhaust overrun bark at high RPM
    if (this.recentLoad - safeLoad > 0.35 && safeLoad < 0.15 && safeRpm > 5800) {
      const liftLvl = limit((safeRpm - 5000) / 7000);
      if (liftLvl > this.liftRaspEnv) this.liftRaspEnv = liftLvl;
    }
    this.liftRaspEnv *= Math.exp(-dt / 0.18);

    // Dynamic titanium exhaust, MGU-H (5,500 -> 13,500 Hz), and MGU-K (1,800 -> 5,200 Hz) filter tuning
    const revFrac = limit(safeRpm / 13800);
    this.screamEdge.tune(mix(1400, 3400, limit(revFrac * 0.72 + safeLoad * 0.28)), 1.35);
    this.titaniumOut.tune(Math.min(mix(2800, 6200, revFrac) + 3200 * this.load, this.maxSafeFreq), 0.72);

    const mguHCurve = limit(this.spool * 0.72 + rpmNorm * 0.28);
    const mguHFreq = Math.min(mix(5500, 13500, mguHCurve), this.maxSafeFreq);
    this.mguHWhine.tune(mguHFreq, 14.0);

    const mguKFreq = Math.min(mix(1800, 5200, limit((safeRpm - 4200) / 9600)), this.maxSafeFreq);
    this.mguKFilter.tune(mguKFreq, 16.0);

    this.overrunRasp.tune(mix(1200, 3100, limit((safeRpm - 5000) / 8800)), 1.65);
  }

  fill(out: Float32Array, s: SoundState) {
    const {
      collector, cylGain, cylDelay, strength, bodyFilters, bodyLevels,
      invRate, inv120Rate, maxSafeFreq, rpmAlpha, loadAlpha, dcCoeff,
    } = this;
    const targetRpm = Number.isFinite(s.rpm) && s.rpm > 0 ? Math.min(s.rpm, 20000) : 0;
    const targetLoad = Number.isFinite(s.load) ? limit(s.load) : 0;
    const heat = this.heat;
    const spool = this.spool;
    const liftRaspEnv = this.liftRaspEnv;

    const exhaust = this.exhaust;
    const megaphone = this.megaphone;
    const intake = this.intake;
    const rumble = this.rumble;
    const screamEdge = this.screamEdge;
    const titaniumOut = this.titaniumOut;
    const intakeRes0 = this.intakeRes0;
    const intakeRes1 = this.intakeRes1;
    const mguHWhine = this.mguHWhine;
    const mguKFilter = this.mguKFilter;
    const shiftCrackMid = this.shiftCrackMid;
    const shiftCrackHi = this.shiftCrackHi;
    const overrunRasp = this.overrunRasp;

    const b0 = bodyFilters[0], b1 = bodyFilters[1], b2 = bodyFilters[2];
    const b3 = bodyFilters[3], b4 = bodyFilters[4], b5 = bodyFilters[5];
    const l0 = bodyLevels[0], l1 = bodyLevels[1], l2 = bodyLevels[2];
    const l3 = bodyLevels[3], l4 = bodyLevels[4], l5 = bodyLevels[5];

    let rpm = this.rpm;
    let load = this.load;
    let cycle = this.cycle;
    let at = this.at;
    let mguHPhase = this.mguHPhase;
    let mguKPhase = this.mguKPhase;
    let overrunPhase = this.overrunPhase;
    let shiftCrackActive = this.shiftCrackActive;
    let shiftCrackAge = this.shiftCrackAge;
    let shiftCrackPhase = this.shiftCrackPhase;
    const shiftCrackAmp = this.shiftCrackAmp;
    let dcPrevIn = this.dcPrevIn;
    let dcPrevOut = this.dcPrevOut;

    for (let k = 0; k < out.length; k++) {
      rpm += (targetRpm - rpm) * rpmAlpha;
      load += (targetLoad - load) * loadAlpha;
      const rpmGate = limit(rpm / 500);

      let hotSound = 0;
      let coldSound = 0;
      let s3 = 0;
      let s6 = 0;

      // Seamless 25 ms F1 upshift ignition-cut & supersonic titanium crack
      let ignitionCut = 1;
      if (shiftCrackActive) {
        shiftCrackAge += invRate;
        if (shiftCrackAge >= 0.036) {
          shiftCrackActive = false;
        } else {
          if (shiftCrackAge < 0.015) {
            ignitionCut = 0.22 + 0.78 * (shiftCrackAge / 0.015);
          }
          const attack = shiftCrackAge < 0.0006 ? shiftCrackAge / 0.0006 : 1;
          const decay = shiftCrackAge < 0.025
            ? Math.exp(-shiftCrackAge / 0.0085)
            : Math.exp(-0.025 / 0.0085) * Math.exp(-(shiftCrackAge - 0.025) / 0.0028);
          const crackEnv = attack * decay * shiftCrackAmp;
          const crackFreq = mix(420, 145, limit(shiftCrackAge / 0.025));
          shiftCrackPhase += crackFreq * invRate;
          if (shiftCrackPhase >= 1) shiftCrackPhase -= Math.floor(shiftCrackPhase);
          const crackNoise = noise();
          const crackPunch = Math.sin(shiftCrackPhase * TWO_PI) * 0.55;
          const crackBite = shiftCrackMid.run(crackNoise) * 2.5 + shiftCrackHi.run(crackNoise) * 2.1;
          hotSound += (crackPunch + crackBite) * crackEnv * 0.90;
        }
      }

      if (rpmGate > 1e-5) {
        const cycleStep = rpm * inv120Rate;
        cycle += cycleStep;
        if (cycle >= 1) cycle -= Math.floor(cycle);

        // Phase-locked V6 harmonic family via Chebyshev angle doubling from 1.5x bank order:
        // 1.5x (bank modulation), 3x (primary firing: 625 Hz @ 12.5k), 6x, 9x, 12x, 18x crank
        const a15 = cycle * THREE_TWO_PI;
        const s15 = Math.sin(a15);
        const c15 = Math.cos(a15);
        s3 = 2 * s15 * c15;
        const c3 = 2 * c15 * c15 - 1;
        s6 = 2 * s3 * c3;
        const c6 = 2 * c3 * c3 - 1;
        const s9 = s6 * c3 + c6 * s3;
        const c9 = c6 * c3 - s6 * s3;
        const s12 = 2 * s6 * c6;
        const s18 = 2 * s9 * c9;

        // 6-cylinder V6 combustion pulses (alternating Bank A / Bank B runner delays)
        const width = Math.min((mix(0.00055, 0.00018, load) * rpm) / 120, 0.024);
        const invWidth = width > 0 ? 1 / width : Infinity;
        let push = 0;
        for (let i = 0; i < 6; i++) {
          let age = cycle + i * 0.16666666666666666;
          if (age >= 1) age -= 1;
          if (age < cycleStep) {
            const jitter = 1 + noise() * mix(0.11, 0.03, limit((rpm - 3500) / 8000));
            // Subtle bank-to-bank pulse unbalance
            const bankScale = (i & 1) === 0 ? 1 + 0.05 * s15 : 1 - 0.05 * s15;
            strength[i] = cylGain[i] * jitter * bankScale;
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

        const rpmNorm = limit((rpm - 3500) / 10300);
        const bankMod = 1 + 0.08 * s15;
        const headerWave = (
          s3 * (0.64 + 0.34 * load) +
          s6 * (0.38 + 0.34 * load + 0.16 * rpmNorm) +
          s9 * (0.24 + 0.28 * load + 0.18 * rpmNorm) +
          s12 * (0.14 + 0.22 * load * (0.4 + 0.6 * rpmNorm)) +
          s18 * (0.08 + 0.16 * load * rpmNorm)
        ) * bankMod;

        const force = (0.18 + 0.92 * load) * ignitionCut / (1 + 0.38 * rpmNorm);
        const gasNoise = noise();
        const torn = gasNoise * gas * (0.08 + 0.42 * load);
        const exhaustIn =
          (gas * force + headerWave * (0.07 + 0.16 * load) * ignitionCut) * (1 + 0.04 * gasNoise * load) +
          torn * 0.24;
        let x = megaphone.run(exhaust.run(exhaustIn));
        rumble.run(x);
        x -= rumble.low;

        const body =
          b0.run(x) * l0 + b1.run(x) * l1 + b2.run(x) * l2 +
          b3.run(x) * l3 + b4.run(x) * l4 + b5.run(x) * l5;
        const edgeDrive = Math.tanh(x * (1.25 + 1.45 * load));
        const edge = screamEdge.run(edgeDrive) * (0.08 + 0.44 * load);
        titaniumOut.run(body + edge);
        let engineSound = titaniumOut.low;

        // Overhead carbon airbox induction howl
        const breath = intake.run((push - 0.48) * (0.04 + 0.78 * load) + noise() * push * 0.18 * load);
        engineSound += (intakeRes0.run(breath) * 0.38 + intakeRes1.run(breath) * 0.46) * (0.24 + 0.76 * rpmNorm);

        hotSound += engineSound * rpmGate;

        // Sharp high-RPM Honda F1 exhaust overrun rasp (metallic cylinder-cut chatter on lift-off)
        if (rpm > 5200 && load < 0.15) {
          const overrunLevel =
            limit((rpm - 5200) / 5500) *
            limit((0.15 - load) / 0.15) *
            (0.55 + 0.55 * heat + 0.65 * liftRaspEnv);
          overrunPhase += mix(38, 74, rpmNorm) * invRate;
          if (overrunPhase >= 1) overrunPhase -= Math.floor(overrunPhase);
          const chop = overrunPhase < 0.44 ? 1 : 0.14;
          const raspSrc = (noise() * 0.9 + s3 * 0.45 + s6 * 0.40) * chop;
          hotSound += overrunRasp.run(Math.tanh(raspSrc * 2.8)) * overrunLevel * 1.55;
        }

        // MGU-H high-frequency turbine whistle (5,500 -> 13,500 Hz metallic sheen)
        const white = noise();
        if (spool > 0.01) {
          const mguHCurve = limit(spool * 0.72 + rpmNorm * 0.28);
          const mguHFreq = Math.min(mix(5500, 13500, mguHCurve), maxSafeFreq);
          mguHPhase += mguHFreq * (1 + 0.004 * white) * invRate;
          if (mguHPhase >= 1) mguHPhase -= Math.floor(mguHPhase);
          const spoolAmt = spool * (0.30 + 0.70 * spool);
          const mguHTone = Math.sin(mguHPhase * TWO_PI) * 0.062 * spoolAmt;
          const mguHAir = mguHWhine.run(white) * 0.36 * spoolAmt;
          coldSound += (mguHTone + mguHAir) * rpmGate;
        }

        // MGU-K electric motor whine (1,800 -> 5,200 Hz under full-throttle deployment & off-throttle regen)
        const deploy = limit((load - 0.5) / 0.5) * limit((rpm - 4000) / 5000);
        const regen = limit((0.24 - load) / 0.24) * limit((rpm - 4600) / 5200);
        const mguKLevel = deploy > regen * 1.15 ? deploy : regen * 1.15;
        if (mguKLevel > 0.01) {
          const mguKFreq = Math.min(mix(1800, 5200, limit((rpm - 4200) / 9600)), maxSafeFreq);
          mguKPhase += mguKFreq * invRate;
          if (mguKPhase >= 1) mguKPhase -= Math.floor(mguKPhase);
          const elecMain = Math.sin(mguKPhase * TWO_PI) * 0.088;
          const elecHarm = Math.sin(mguKPhase * 2 * TWO_PI) * (0.022 + 0.024 * regen);
          const elecRes = mguKFilter.run(white) * 0.18;
          coldSound += (elecMain + elecHarm + elecRes) * mguKLevel * rpmGate;
        }
      }

      const saturatedHot = Math.tanh(hotSound * 0.76) * 0.80;
      const mixed = saturatedHot + coldSound;
      const dcOut = mixed - dcPrevIn + dcCoeff * dcPrevOut;
      dcPrevIn = mixed;
      dcPrevOut = dcOut;
      out[k] = Math.tanh(dcOut) * 0.90;
    }

    this.rpm = rpm;
    this.load = load;
    this.cycle = cycle;
    this.at = at;
    this.mguHPhase = mguHPhase;
    this.mguKPhase = mguKPhase;
    this.overrunPhase = overrunPhase;
    this.shiftCrackActive = shiftCrackActive;
    this.shiftCrackAge = shiftCrackAge;
    this.shiftCrackPhase = shiftCrackPhase;
    this.dcPrevIn = dcPrevIn;
    this.dcPrevOut = dcPrevOut;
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

const KNOCKS = 4;

/**
 * Loose stones under and around the car. Stone against stone in earth hardly rings: what is heard is grinding, a
 * deep hoarse rasp that catches and lets go, and dull knocks where a stone meets the floor. Also the body dragging
 * along a wall. Costs nothing on asphalt.
 */
class GravelVoice {
  private dirt = 0;
  private spray = 0;
  private drag = 0;
  private speed = 0;
  private slide = 0;
  /** Stones giving way, one on top of the other */
  private grain = 0;
  /** Where the ground is in its catching and letting go, and how fast it does */
  private catching = 0;
  private catchStep = 0;
  private hold = 1;
  private cooldown = 0;
  private cursor = 0;
  private knocks = 0;
  private readonly amp = new Float64Array(KNOCKS);
  private readonly decay = new Float64Array(KNOCKS);
  private readonly phase = new Float64Array(KNOCKS);
  private readonly step = new Float64Array(KNOCKS);
  private readonly invRate: number;
  private readonly ease: number;
  private readonly grainDecay: number;
  private readonly body: Filter;
  private readonly rasp: Filter;
  private readonly wall: Filter;
  /** Takes off the top, where stones would turn to glass */
  private readonly lid: Filter;
  private readonly dull: Filter;

  constructor(rate: number) {
    this.invRate = 1 / rate;
    this.ease = 26 / rate;
    this.grainDecay = Math.exp(-1 / (0.012 * rate));
    this.body = new Filter(rate, 190, 0.8);
    this.rasp = new Filter(rate, 560, 0.9);
    this.wall = new Filter(rate, 700, 1.1);
    this.lid = new Filter(rate, 1900, 0.6);
    this.dull = new Filter(rate, 480, 0.6);
  }

  private quiet(dirt: number, spray: number, drag: number) {
    return dirt < 0.01 && spray < 0.01 && drag < 0.01 && this.dirt < 1e-4 && this.spray < 1e-4 && this.drag < 1e-4 && !this.knocks;
  }

  prepare(s: SoundState, dt: number) {
    if (this.quiet(limit(s.dirtIntensity ?? 0), limit(s.gravelSpray ?? 0), limit(s.scrape ?? 0))) {
      this.dirt = this.spray = this.drag = this.grain = 0;
      return;
    }
    const ease = 1 - Math.exp(-dt / 0.045);
    this.speed += (s.speed - this.speed) * ease;
    this.slide += (s.slide - this.slide) * ease;
    const [fast, sliding] = [limit(this.speed / 45), limit(this.slide / 16)];
    this.body.tune(150 + 90 * fast + 40 * sliding);
    this.rasp.tune(430 + 260 * fast + 200 * sliding);
    this.wall.tune(520 + 420 * fast);
    this.lid.tune(1500 + 900 * fast + 300 * sliding);
  }

  add(out: Float32Array, s: SoundState) {
    const [toDirt, toSpray, toDrag] = [limit(s.dirtIntensity ?? 0), limit(s.gravelSpray ?? 0), limit(s.scrape ?? 0)];
    if (this.quiet(toDirt, toSpray, toDrag)) return;
    const { invRate, ease, grainDecay, body, rasp, wall, lid, dull, amp, decay, phase, step } = this;
    const fast = limit(this.speed / 40);
    const sliding = limit(this.slide / 12);
    const gate = limit(Math.max(this.speed / 8, toSpray * 1.15, sliding * 0.85, 0.25));
    let { dirt, spray, drag, grain, catching, catchStep, hold, cooldown } = this;

    for (let k = 0; k < out.length; k++) {
      dirt += (toDirt - dirt) * ease;
      spray += (toSpray - spray) * ease;
      drag += (toDrag - drag) * ease;

      // Catches and lets go again some tens of times a second, never twice alike: that is what makes it hoarse
      catching += catchStep;
      if (catching >= 1 || !catchStep) {
        catching = 0;
        catchStep = (24 + 34 * fast + 26 * sliding) * (0.45 + 1.1 * Math.random()) * invRate;
        hold = 0.35 + 0.65 * Math.random();
      }
      const grip = hold * (1 - catching) * Math.min(1, catching * 12);
      const white = noise();
      grain *= grainDecay;
      if (Math.random() < (35 + 90 * dirt + 60 * spray + 50 * sliding) * invRate) grain = Math.min(1.8, grain + 0.3 + 1.1 * Math.random() ** 3);

      let sound = 0;
      if (dirt > 1e-4) {
        const deep = body.run(white) * (0.6 + 0.5 * grain);
        const rough = rasp.run(white) * (0.25 + 0.75 * grain + (0.4 + 1.9 * sliding) * grip);
        sound = (deep * 1.5 + rough * (1.1 + 0.8 * sliding)) * dirt * (0.22 + 0.3 * dirt + 0.2 * spray + 0.16 * sliding) * gate;
      }
      if (drag > 1e-4) sound += wall.run(noise()) * (0.35 + 1.9 * grip) * drag * 0.6;
      // Driven hard into itself it turns thick
      sound = 0.33 * Math.tanh(sound * 3.2);
      lid.run(sound);
      let sample = lid.low;

      if (cooldown > 0) cooldown -= invRate;
      else if (spray > 0.15 && Math.random() < (5 + 24 * spray) * invRate) {
        const heavy = Math.random() ** 2;
        const slot = this.cursor;
        this.cursor = (slot + 1) % KNOCKS;
        if (amp[slot] <= 1e-4) this.knocks++;
        amp[slot] = (0.1 + 0.3 * heavy) * (0.35 + 0.65 * spray);
        // Gone within two or three waves, too short to be a note
        const pitch = 320 - 190 * heavy + 60 * Math.random();
        decay[slot] = Math.exp((-invRate * pitch) / 1.6);
        phase[slot] = 0;
        step[slot] = pitch * invRate;
        cooldown = 0.015 + 0.03 * Math.random();
      }
      if (this.knocks) {
        let [sum, level, alive] = [0, 0, 0];
        for (let i = 0; i < KNOCKS; i++) {
          if (amp[i] <= 1e-4) continue;
          phase[i] += step[i];
          sum += Math.sin(phase[i] * TWO_PI) * amp[i];
          level += amp[i];
          amp[i] *= decay[i];
          if (amp[i] <= 1e-4) amp[i] = 0;
          else alive++;
        }
        this.knocks = alive;
        dull.run(noise() * level);
        sample += sum * 0.7 + dull.low * 1.8;
      }
      if (sample !== 0) out[k] = Math.tanh(out[k] + sample) * 0.98;
    }
    Object.assign(this, { dirt, spray, drag, grain, catching, catchStep, hold, cooldown });
  }
}

/**
 * Continuous wet-road tyre hiss and puddle hydro-spray (zero-GC, early-outs on dry roads).
 * Shapes broadband noise through 3 speed-tuned water-curtain bands with organic 14-28 Hz hydro-turbulence.
 */
class WetSprayVoice {
  private wet = 0;
  private puddle = 0;
  private speed = 0;
  private turbPhase = 0;
  private turbRand = 0;
  private readonly invRate: number;
  private readonly wetAtk: number;
  private readonly wetRel: number;
  private readonly puddleAtk: number;
  private readonly puddleRel: number;
  private readonly body: Filter;
  private readonly spray: Filter;
  private readonly mist: Filter;

  constructor(rate: number) {
    this.invRate = 1 / rate;
    this.wetAtk = 1 - Math.exp(-1 / (0.035 * rate));
    this.wetRel = 1 - Math.exp(-1 / (0.095 * rate));
    this.puddleAtk = 1 - Math.exp(-1 / (0.022 * rate));
    this.puddleRel = 1 - Math.exp(-1 / (0.085 * rate));
    this.body = new Filter(rate, 850, 0.75);
    this.spray = new Filter(rate, 2200, 0.65);
    this.mist = new Filter(rate, 4400, 0.6);
  }

  private quiet(wet: number, puddle: number) {
    return wet < 0.005 && puddle < 0.005 && this.wet < 1e-4 && this.puddle < 1e-4;
  }

  prepare(s: SoundState, dt: number) {
    const toWet = limit(s.wetSpray ?? 0);
    const toPuddle = limit(s.puddleDepth ?? 0);
    if (this.quiet(toWet, toPuddle)) {
      this.wet = 0;
      this.puddle = 0;
      return;
    }
    const ease = 1 - Math.exp(-dt / 0.045);
    this.speed += (s.speed - this.speed) * ease;
    const fast = limit(this.speed / 45);
    this.body.tune(650 + 700 * fast);
    this.spray.tune(1700 + 1700 * fast);
    this.mist.tune(3800 + 2000 * fast);
  }

  add(out: Float32Array, s: SoundState) {
    const toWet = limit(s.wetSpray ?? 0);
    const toPuddle = limit(s.puddleDepth ?? 0);
    if (this.quiet(toWet, toPuddle)) return;

    const { invRate, wetAtk, wetRel, puddleAtk, puddleRel, body, spray, mist } = this;
    const fast = limit(this.speed / 45);
    const turbStep = (14 + 14 * fast) * invRate;
    const turbRandAlpha = 18 * invRate;

    let wet = this.wet;
    let puddle = this.puddle;
    let turbPhase = this.turbPhase;
    let turbRand = this.turbRand;

    for (let k = 0; k < out.length; k++) {
      wet += (toWet - wet) * (toWet > wet ? wetAtk : wetRel);
      puddle += (toPuddle - puddle) * (toPuddle > puddle ? puddleAtk : puddleRel);
      if (wet < 1e-5 && puddle < 1e-5) continue;

      const white = noise();
      turbPhase += turbStep;
      if (turbPhase >= 1) turbPhase -= Math.floor(turbPhase);
      turbRand += (noise() - turbRand) * turbRandAlpha;
      const mod = 0.82 + 0.18 * (Math.sin(turbPhase * TWO_PI) * 0.65 + turbRand * 0.9);

      const film = wet * (0.14 + 0.24 * fast);
      const surge = puddle * (0.28 + 0.34 * fast);
      const sample = (
        body.run(white) * (film * 0.65 + surge * 1.15) +
        spray.run(white) * (film * 1.15 + surge * 1.35) +
        mist.run(white) * (film * 0.62 + surge * 0.55)
      ) * mod;
      out[k] += Math.tanh(sample * 1.6) * 0.62;
    }

    this.wet = wet < 1e-5 ? 0 : wet;
    this.puddle = puddle < 1e-5 ? 0 : puddle;
    this.turbPhase = turbPhase;
    this.turbRand = turbRand;
  }
}

/** Everything that sounds without a break, one sample at a time. Runs in the audio thread. */
export class CarVoice {
  private readonly engine: EngineVoice;
  private readonly quattro: QuattroEngineVoice;
  private readonly f1v6: F1V6Voice;
  private readonly road: RoadVoice;
  private readonly gravel: GravelVoice;
  private readonly wet: WetSprayVoice;
  private activeProfile = 0;

  constructor(private readonly rate: number) {
    this.engine = new EngineVoice(rate);
    this.quattro = new QuattroEngineVoice(rate);
    this.f1v6 = new F1V6Voice(rate);
    this.road = new RoadVoice(rate);
    this.gravel = new GravelVoice(rate);
    this.wet = new WetSprayVoice(rate);
  }

  render(out: Float32Array, state: SoundState) {
    const dt = out.length / this.rate;
    const profile = state.engineProfile === 2 ? 2 : state.engineProfile === 1 ? 1 : 0;
    if (profile !== this.activeProfile) {
      this.activeProfile = profile;
      if (profile === 1) this.quattro.onSwitch(state);
      else if (profile === 2) this.f1v6.onSwitch(state);
    }
    if (profile === 2) {
      this.f1v6.prepare(state, dt);
    } else if (profile === 1) {
      this.quattro.prepare(state, dt);
    } else {
      this.engine.prepare(state, dt);
    }
    this.road.prepare(state, dt);
    this.gravel.prepare(state, dt);
    this.wet.prepare(state, dt);
    if (profile === 2) {
      this.f1v6.fill(out, state);
    } else if (profile === 1) {
      this.quattro.fill(out, state);
    } else {
      this.engine.fill(out, state);
    }
    this.road.add(out);
    this.gravel.add(out, state);
    this.wet.add(out, state);
    // Transparent soft ceiling above unity so extreme road+engine+gravel mixes stay finite and <= 1.45
    for (let k = 0; k < out.length; k++) {
      const v = out[k];
      if (v > 1) {
        out[k] = 1 + 0.45 * Math.tanh((v - 1) * 2.2222222222222223);
      } else if (v < -1) {
        out[k] = -1 + 0.45 * Math.tanh((v + 1) * 2.2222222222222223);
      }
    }
  }
}
