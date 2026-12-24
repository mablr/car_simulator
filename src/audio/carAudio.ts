import type { Vehicle } from '../physics/vehicle';
import { clamp } from '../physics/util';
import { burst, crash, rubble, shatter, type SoundState } from './voice';
import workletUrl from './worklet?worker&url';

const VOLUME = 0.8;

/** Plays the car. Browsers allow sound only after a key press or click, so nothing exists until `start`. */
export class CarAudio {
  private ctx?: AudioContext;
  private master!: GainNode;
  private car?: AudioWorkletNode;
  private crashes: AudioBuffer[] = [];
  private pop?: AudioBuffer;
  private breaks: Partial<Record<'glass' | 'concrete', AudioBuffer>> = {};
  private lastBreak = 0;
  private lastImpact = 0;
  private shifts = 0;
  private shifting = false;
  private prevGear = 0;
  private readonly msg: SoundState = {
    rpm: 0, load: 0, boost: 0, shifts: 0, speed: 0, skid: 0, slide: 0, rough: 0, dirtIntensity: 0, gravelSpray: 0, engineProfile: 0,
  };
  muted = false;

  start() {
    if (this.ctx) {
      if (this.ctx.state !== 'running') void this.ctx.resume();
      return;
    }
    const ctx = (this.ctx = new AudioContext());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : VOLUME;
    const limiter = ctx.createDynamicsCompressor();
    Object.assign(limiter.threshold, { value: -8 });
    Object.assign(limiter.ratio, { value: 12 });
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
    this.crashes = [0, 1, 2].map(() => record(crash(ctx.sampleRate)));
    this.pop = record(burst(ctx.sampleRate));
    this.breaks = { glass: record(shatter(ctx.sampleRate)), concrete: record(rubble(ctx.sampleRate)) };
    document.addEventListener('visibilitychange', () => (document.hidden ? ctx.suspend() : ctx.resume()));
    void this.load(ctx);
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

  /** @param strength 0..1 */
  impact(strength: number) {
    const { ctx } = this;
    if (!ctx || ctx.currentTime - this.lastImpact < 0.09) return;
    this.lastImpact = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = this.crashes[Math.floor(Math.random() * this.crashes.length)];
    source.playbackRate.value = 1.25 - 0.35 * strength + Math.random() * 0.12; // heavier hits sound deeper
    const dull = ctx.createBiquadFilter();
    dull.frequency.value = 900 + 13000 * strength;
    const level = ctx.createGain();
    level.gain.value = 0.12 + 0.9 * strength;
    source.connect(dull).connect(level).connect(this.master);
    source.start();
  }

  /** Glass or masonry giving way. @param strength 0..1 */
  shatter(kind: 'glass' | 'concrete', strength: number) {
    const { ctx } = this;
    const buffer = this.breaks[kind];
    if (!ctx || !buffer || ctx.currentTime - this.lastBreak < 0.12) return;
    this.lastBreak = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 0.88 + Math.random() * 0.24;
    const level = ctx.createGain();
    level.gain.value = 0.15 + 0.6 * strength;
    source.connect(level).connect(this.master);
    source.start();
  }

  tyreBurst() {
    if (!this.ctx || !this.pop) return;
    const source = this.ctx.createBufferSource();
    source.buffer = this.pop;
    source.playbackRate.value = 0.92 + Math.random() * 0.16;
    source.connect(this.master);
    source.start();
  }

  toggle() {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : VOLUME, this.ctx.currentTime, 0.02);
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
    const wheels = car.wheels;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      if (!w.onGround) continue;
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
    m.engineProfile = car.spec.engineSound === 'i5-turbo' ? 1 : 0;
    this.car.port.postMessage(m);
  }
}
