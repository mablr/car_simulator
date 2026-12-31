import type { Vehicle } from '../physics/vehicle';
import { clamp } from '../physics/util';
import type { Matter } from '../physics/obstacles';
import { Ambience, puddle, splash, type Surroundings, thunder, wings } from './ambience';
import * as shots from './shots';
import type { SoundState } from './voice';
import workletUrl from './worklet?worker&url';

const VOLUME = 0.8;

/** Everything that sounds once: how it is made, how loud it may get, and how long before it may be heard again, s */
const SHOTS = {
  /** Shop windows and lanterns; the two after it are the windows of cars, `dice` what they leave on the road */
  glass: [shots.shatter, 0.6, 0.12],
  tempered: [shots.temperedBurst, 0.95, 0.12],
  laminated: [shots.laminatedCrack, 0.7, 0.12],
  dice: [shots.dicePour, 0.45, 0.35],
  concrete: [shots.rubble, 0.6, 0.12],
  knock: [shots.woodKnock, 0.85, 0.14],
  timber: [shots.woodCrack, 0.95, 0.25],
  fall: [shots.treeFall, 0.9, 0.3],
  leaves: [shots.leaves, 0.5, 0.35],
  metal: [shots.metalClang, 0.7, 0.12],
  wire: [shots.wireSnap, 0.6, 0.08],
  arc: [shots.arc, 0.6, 0.09],
  straw: [shots.straw, 0.8, 0.12],
  rip: [shots.rip, 0.4, 0.08],
  burst: [shots.burst, 0.85, 0.05],
  splash: [splash, 0.95, 0.4],
  puddle: [puddle, 0.68, 0.28],
  thunder: [thunder, 0.85, 0.5],
  wings: [wings, 0.35, 0.6],
} satisfies Record<string, [make: (rate: number) => Float32Array<ArrayBuffer>, loud: number, gap: number]>;
export type Shot = keyof typeof SHOTS;

/** What a blow against each stuff sounds like, over the sheet metal of the car itself, and how much of that it swallows */
const STRUCK: Record<Matter, { shot?: Shot; dull: [least: number, most: number] }> = {
  stone: { dull: [380, 3600] },
  wood: { shot: 'knock', dull: [380, 3400] },
  metal: { shot: 'metal', dull: [550, 5200] },
  soft: { dull: [220, 1200] },
  leaf: { shot: 'leaves', dull: [220, 1500] },
};

/** Plays the car. Browsers allow sound only after a key press or click, so nothing exists until `start`. */
export class CarAudio {
  private ctx?: AudioContext;
  private master!: GainNode;
  private car?: AudioWorkletNode;
  private crashes: AudioBuffer[] = [];
  private readonly takes: Partial<Record<Shot, AudioBuffer>> = {};
  /** When each was last heard, and how loud */
  private readonly last: Partial<Record<Shot | 'impact', [at: number, strength: number]>> = {};
  private ambience?: Ambience;
  private rubbing = 0;
  private shifts = 0;
  private shifting = false;
  private prevGear = 0;
  private readonly msg: SoundState = {
    rpm: 0, load: 0, boost: 0, shifts: 0, speed: 0, skid: 0, slide: 0, rough: 0, dirtIntensity: 0, gravelSpray: 0, wetSpray: 0, puddleDepth: 0, scrape: 0, engineProfile: 0,
  };
  muted = false;

  start() {
    if (this.ctx) {
      if (this.ctx.state !== 'running') this.resume();
      return;
    }
    const ctx = (this.ctx = new AudioContext());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : VOLUME;
    const limiter = ctx.createDynamicsCompressor();
    Object.assign(limiter.threshold, { value: -8 });
    Object.assign(limiter.ratio, { value: 20 });
    Object.assign(limiter.knee, { value: 2 });
    Object.assign(limiter.attack, { value: 0.001 });
    this.master.connect(limiter).connect(ctx.destination);
    // A trace of echo from the walls around, different in each ear
    const echo = ctx.createConvolver();
    const tail = ctx.createBuffer(2, ctx.sampleRate * 0.5, ctx.sampleRate);
    for (const side of [0, 1]) {
      tail.getChannelData(side).forEach((_, i, data) => {
        const t = i / ctx.sampleRate;
        data[i] = t < 0.012 ? 0 : (Math.random() * 2 - 1) * Math.exp(-t / 0.09);
      });
    }
    echo.buffer = tail;
    const wet = ctx.createGain();
    wet.gain.value = 0.22;
    this.master.connect(echo).connect(wet).connect(limiter);

    const record = (sound: Float32Array<ArrayBuffer>) => {
      const buffer = ctx.createBuffer(1, sound.length, ctx.sampleRate);
      buffer.copyToChannel(sound, 0);
      return buffer;
    };
    // Drawn up one at a time, so that no frame has to wait for all of them
    const jobs: (() => void)[] = [
      ...[0, 1, 2].map((i) => () => { this.crashes[i] = record(shots.crash(ctx.sampleRate)); }),
      ...(Object.keys(SHOTS) as Shot[]).map((name) => () => { this.takes[name] = record(SHOTS[name][0](ctx.sampleRate)); }),
    ];
    this.ambience = new Ambience(ctx, this.master, record, (job) => jobs.push(job));
    const next = () => {
      jobs.shift()?.();
      if (jobs.length) setTimeout(next, 30);
    };
    next();
    document.addEventListener('visibilitychange', () => (document.hidden ? this.suspend() : this.resume()));
    void this.load(ctx);
  }

  suspend(): void {
    void this.ctx?.suspend().catch(() => {});
  }

  resume(): void {
    if (!this.muted) void this.ctx?.resume().catch(() => {});
  }

  private async load(ctx: AudioContext) {
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      this.car = new AudioWorkletNode(ctx, 'car', { numberOfInputs: 0, outputChannelCount: [1] });
      this.car.connect(this.master);
    } catch (e) {
      console.warn('No engine sound:', e);
    }
  }

  /** The body of the car takes a blow. @param strength 0..1 @param on what it ran into */
  impact(strength: number, on: Matter = 'metal') {
    const { ctx } = this;
    const buffer = this.crashes[Math.floor(Math.random() * this.crashes.length)];
    if (!ctx || !buffer || !this.due('impact', strength, 0.14)) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 1.08 - 0.24 * strength + (Math.random() - 0.5) * 0.08; // heavier hits sound deeper
    const dull = ctx.createBiquadFilter();
    const [least, most] = STRUCK[on].dull;
    dull.frequency.value = least + (most - least) * strength;
    dull.Q.value = 0.65;
    const level = ctx.createGain();
    level.gain.value = 0.10 + 0.85 * strength ** 0.85;
    source.connect(dull).connect(level).connect(this.master);
    source.start();
  }

  /** The same sound is not heard twice at once, unless the second is clearly the louder: a blow often starts softly */
  private due(name: Shot | 'impact', strength: number, gap: number) {
    const now = this.ctx!.currentTime;
    const [at, before] = this.last[name] ?? [-1, 0];
    if (now - at < gap && strength < before * 1.5 + 0.1) return false;
    this.last[name] = [now, strength];
    return true;
  }

  /** What was struck answers in its own voice. @param strength 0..1 @param tall m; a short post sounds higher than a mast */
  strike(on: Matter, strength: number, tall = 4) {
    const { shot } = STRUCK[on];
    if (shot) this.play(shot, strength, { pitch: clamp((4 / Math.max(tall, 0.5)) ** 0.3, 0.8, 1.7) });
  }

  /** The body rubs along stone. @param power of the rubbing, W */
  rub(power: number) {
    this.rubbing = Math.max(this.rubbing, clamp(Math.sqrt(power / 60000), 0, 1));
  }

  /** Dice have left a car window. They are heard once they reach the road. @param share of the pane, 0..1 */
  pour(share: number) {
    if (share > 0.004) this.play('dice', Math.min(1, 0.35 + share * 3), { delay: 0.3 });
  }

  /** @param strength 0..1 @param away m from the car */
  play(name: Shot, strength: number, { pitch = 1, delay = 0, away = 0 } = {}) {
    const { ctx } = this;
    const buffer = this.takes[name];
    const [, loud, gap] = SHOTS[name];
    if (!ctx || !buffer) return;
    strength = clamp(strength, 0, 1);
    if (!this.due(name, strength, gap)) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = pitch * (0.9 + Math.random() * 0.2);
    const level = ctx.createGain();
    level.gain.value = (loud * (0.18 + 0.82 * strength)) / (1 + Math.max(0, away - 4) / 14);
    source.connect(level).connect(this.master);
    source.start(ctx.currentTime + delay);
  }

  toggle() {
    this.muted = !this.muted;
    if (this.ctx) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : VOLUME, this.ctx.currentTime, 0.02);
      if (!this.muted && this.ctx.state !== 'running') this.resume();
    }
  }

  /** The place itself */
  surround(dt: number, around: Surroundings) {
    if (!this.muted) this.ambience?.update(dt, around);
  }

  update(car: Vehicle) {
    const { drivetrain } = car;
    if (drivetrain.gear !== 0) this.prevGear = drivetrain.gear;
    const fromGear = drivetrain.gear !== 0 ? drivetrain.gear : this.prevGear;
    if (drivetrain.shifting && !this.shifting && drivetrain.targetGear > fromGear) this.shifts++;
    this.shifting = drivetrain.shifting;
    if (!this.car || this.muted) return;
    const { engine } = drivetrain;
    let skid = 0;
    let slide = 0;
    let rough = 0;
    let grounded = 0;
    let puddleSum = 0;
    const wheels = car.wheels;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      if (!w.onGround) continue;
      grounded++;
      puddleSum += Math.min(1, (car.puddle[i] ?? 0) / 0.025);
      const onDirt = w.groundKind === 'dirt';
      if (w.surface !== 'asphalt' && !onDirt) rough += 0.25;
      rough += 0.6 * w.tire.flat; // thumping along on the rim
      if (w.surface === 'grass' || onDirt) {
        if (onDirt && w.tire.slideSpeed > slide) slide = w.tire.slideSpeed;
        continue;
      }
      skid += clamp((w.tire.rho - 0.85) * 0.6, 0, 1) * clamp(w.tire.slideSpeed / 3, 0, 1) * clamp(w.load / 4000, 0, 1.5);
      if (w.tire.slideSpeed > slide) slide = w.tire.slideSpeed;
    }
    const groundFrac = grounded * 0.25;
    const puddleNorm = puddleSum * 0.25;
    const wetSpeed = clamp((car.speed - 2.5) / 28, 0, 1);
    const puddleSpeed = clamp((car.speed - 1.5) / 14, 0, 1);
    const m = this.msg;
    m.rpm = engine.rpm;
    m.load = engine.limiting ? 0 : engine.charge * engine.health;
    m.boost = engine.boost;
    m.shifts = this.shifts;
    m.speed = car.speed;
    m.skid = clamp(skid * 0.5, 0, 1);
    m.slide = slide;
    m.rough = rough;
    m.dirtIntensity = clamp(car.dirtIntensity, 0, 1);
    m.gravelSpray = clamp(car.gravelSpray, 0, 1);
    m.wetSpray = clamp(Math.max(car.wet * wetSpeed * groundFrac, puddleNorm * puddleSpeed), 0, 1);
    m.puddleDepth = clamp(puddleNorm * puddleSpeed, 0, 1);
    m.scrape = this.rubbing > 0.03 ? this.rubbing : 0;
    this.rubbing *= 0.8;
    m.engineProfile = car.spec.engineSound === 'f1-v6' ? 2 : car.spec.engineSound === 'i5-turbo' ? 1 : 0;
    this.car.port.postMessage(m);
  }
}
