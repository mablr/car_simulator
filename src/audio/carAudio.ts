import type { Vehicle } from '../physics/vehicle';
import { clamp } from '../physics/util';
import { burst, crash, type EngineProfile, type SoundState } from './voice';
import workletUrl from './worklet?worker&url';

export type { EngineProfile };
export type AudioCueKind = 'gate' | 'combo' | 'finish' | 'nitro' | 'flight' | 'flip';

/** Optional live FX overrides for `CarAudio.update()`; read from `car` automatically when omitted. */
export interface CarAudioUpdateExtras {
  backfire?: number;
  bovPulse?: number;
  boosting?: boolean;
  flightBlend?: number;
  flightThrust?: number;
  dirtIntensity?: number;
  gravelSpray?: number;
}

const VOLUME = 0.8;

/** Plays the car, FX (backfire, BOV, nitro), and cyberpunk gameplay cues. Starts on first user gesture. */
export class CarAudio {
  private ctx?: AudioContext;
  private master!: GainNode;
  private car?: AudioWorkletNode;
  private crashes: AudioBuffer[] = [];
  private pop?: AudioBuffer;
  private whoosh?: AudioBuffer;
  private lastImpact = 0;
  private readonly lastCueTime: Record<AudioCueKind, number> = {
    gate: -1,
    combo: -1,
    finish: -1,
    nitro: -1,
    flight: -1,
    flip: -1,
  };
  private shifts = 0;
  private shifting = false;
  private _profile: EngineProfile = 'alpine';
  private readonly msg: SoundState = {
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
  muted = false;

  get profile(): EngineProfile {
    return this._profile;
  }

  /** Returns the shared AudioContext if already started. */
  getContext(): AudioContext | undefined {
    return this.ctx;
  }

  /** Ensures the shared AudioContext exists and is running (call inside a user gesture). */
  ensureContext(): AudioContext {
    this.start();
    return this.ctx!;
  }

  /** Live-switch engine DSP profile ('alpine' turbo-4 ↔ 'v8' 4.0L twin-turbo V8) with zero AudioContext rebuild. */
  setProfile(profile: EngineProfile) {
    this._profile = profile;
    this.shifting = false;
    this.msg.profile = profile;
    if (this.car) this.car.port.postMessage({ type: 'profile', profile });
  }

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
    // Short pink-ish air-whoosh noise buffer for 360° Sideflip barrel-roll cue
    const whooshLen = Math.round(ctx.sampleRate * 0.42);
    const whooshData = new Float32Array(whooshLen);
    let lp = 0;
    for (let i = 0; i < whooshLen; i++) {
      lp += (Math.random() * 2 - 1 - lp) * 0.35;
      whooshData[i] = lp * 1.45;
    }
    this.whoosh = record(whooshData);
    document.addEventListener('visibilitychange', () => (document.hidden ? ctx.suspend() : ctx.resume()));
    void this.load(ctx);
  }

  private async load(ctx: AudioContext) {
    try {
      await ctx.audioWorklet.addModule(workletUrl);
      this.car = new AudioWorkletNode(ctx, 'car', { numberOfInputs: 0, outputChannelCount: [1] });
      this.car.connect(this.master);
      this.car.port.postMessage({ type: 'profile', profile: this._profile });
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

  tyreBurst() {
    if (!this.ctx || !this.pop) return;
    const source = this.ctx.createBufferSource();
    source.buffer = this.pop;
    source.playbackRate.value = 0.92 + Math.random() * 0.16;
    source.connect(this.master);
    source.start();
  }

  /** Subtle, clean Cyberpunk synth chimes for race gates, banked combos, race finish, and Nitro ignition. */
  playCue(kind: AudioCueKind) {
    const { ctx } = this;
    if (!ctx || this.muted || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    if (now - this.lastCueTime[kind] < 0.05) return;
    this.lastCueTime[kind] = now;

    if (kind === 'gate') {
      // Crisp 2-note neon glass checkpoint ping: D5 -> A5
      this.playTone(ctx, 587.33, now, 0.11, 0.15, 'triangle');
      this.playTone(ctx, 880.0, now + 0.06, 0.17, 0.14, 'triangle');
      this.playTone(ctx, 1760.0, now + 0.06, 0.14, 0.04, 'sine');
    } else if (kind === 'combo') {
      // Sleek ascending Dm9 cyber arpeggio: D5 -> F5 -> A5 -> E6
      const notes = [587.33, 698.46, 880.0, 1318.51];
      for (let i = 0; i < notes.length; i++) {
        const t = now + i * 0.048;
        this.playTone(ctx, notes[i], t, 0.18, 0.12 + i * 0.015, 'triangle');
        this.playTone(ctx, notes[i] * 2, t, 0.11, 0.03, 'sine');
      }
    } else if (kind === 'finish') {
      // Triumphant Night City cyber fanfare arpeggio + warm blooming Dm9 chord
      const arp = [587.33, 880.0, 1046.5, 1174.66];
      for (let i = 0; i < arp.length; i++) {
        this.playTone(ctx, arp[i], now + i * 0.065, 0.26, 0.14, 'triangle');
      }
      const chordStart = now + 0.22;
      const chord = [293.66, 440.0, 698.46, 880.0];
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = 1.6;
      filter.frequency.setValueAtTime(900, chordStart);
      filter.frequency.exponentialRampToValueAtTime(3400, chordStart + 0.28);
      filter.frequency.exponentialRampToValueAtTime(650, chordStart + 1.05);
      filter.connect(this.master);
      for (let i = 0; i < chord.length; i++) {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = i < 2 ? 'sawtooth' : 'triangle';
        osc.frequency.setValueAtTime(chord[i], chordStart);
        osc.detune.setValueAtTime(i % 2 === 0 ? -6 : 6, chordStart);
        env.gain.setValueAtTime(0.0001, chordStart);
        env.gain.linearRampToValueAtTime(0.065, chordStart + 0.04);
        env.gain.exponentialRampToValueAtTime(0.0001, chordStart + 1.02);
        osc.connect(env).connect(filter);
        osc.start(chordStart);
        osc.stop(chordStart + 1.05);
      }
    } else if (kind === 'nitro') {
      // Sleek rising cyber-turbine ignition sweep + crisp high ping
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(195, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
      const filt = ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.Q.value = 2.4;
      filt.frequency.setValueAtTime(520, now);
      filt.frequency.exponentialRampToValueAtTime(2800, now + 0.14);
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.16, now + 0.014);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);
      osc.connect(filt).connect(env).connect(this.master);
      osc.start(now);
      osc.stop(now + 0.21);
      this.playTone(ctx, 1174.66, now + 0.04, 0.14, 0.09, 'sine');
    } else if (kind === 'flight') {
      // Crisp sci-fi VTOL antigrav thruster engage chime + rising turbine swell
      const swell = ctx.createOscillator();
      const swellFilt = ctx.createBiquadFilter();
      const swellEnv = ctx.createGain();
      swell.type = 'sawtooth';
      swell.frequency.setValueAtTime(115, now);
      swell.frequency.exponentialRampToValueAtTime(420, now + 0.24);
      swellFilt.type = 'lowpass';
      swellFilt.Q.value = 2.6;
      swellFilt.frequency.setValueAtTime(340, now);
      swellFilt.frequency.exponentialRampToValueAtTime(2400, now + 0.22);
      swellEnv.gain.setValueAtTime(0.0001, now);
      swellEnv.gain.linearRampToValueAtTime(0.14, now + 0.03);
      swellEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
      swell.connect(swellFilt).connect(swellEnv).connect(this.master);
      swell.start(now);
      swell.stop(now + 0.3);
      // Shimmering cyber triad ping: C5 -> G5 -> C6
      this.playTone(ctx, 523.25, now, 0.14, 0.11, 'triangle');
      this.playTone(ctx, 783.99, now + 0.055, 0.16, 0.12, 'triangle');
      this.playTone(ctx, 1046.5, now + 0.11, 0.22, 0.1, 'sine');
    } else if (kind === 'flip') {
      // Exhilarating 360° barrel-roll air-whoosh + sleek gyro harmonic whip
      if (this.whoosh && typeof ctx.createBufferSource === 'function') {
        const src = ctx.createBufferSource();
        src.buffer = this.whoosh;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.value = 1.6;
        bp.frequency.setValueAtTime(320, now);
        bp.frequency.exponentialRampToValueAtTime(1950, now + 0.16);
        bp.frequency.exponentialRampToValueAtTime(280, now + 0.36);
        const wEnv = ctx.createGain();
        wEnv.gain.setValueAtTime(0.0001, now);
        wEnv.gain.linearRampToValueAtTime(0.32, now + 0.09);
        wEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
        src.connect(bp).connect(wEnv).connect(this.master);
        src.start(now);
        src.stop(now + 0.4);
      }
      // Harmonic gyro spin sweep (up-and-over arc matching the 360° roll)
      const gyro = ctx.createOscillator();
      const gyroFilt = ctx.createBiquadFilter();
      const gyroEnv = ctx.createGain();
      gyro.type = 'triangle';
      gyro.frequency.setValueAtTime(260, now);
      gyro.frequency.exponentialRampToValueAtTime(880, now + 0.15);
      gyro.frequency.exponentialRampToValueAtTime(340, now + 0.32);
      gyroFilt.type = 'bandpass';
      gyroFilt.Q.value = 1.8;
      gyroFilt.frequency.setValueAtTime(600, now);
      gyroFilt.frequency.exponentialRampToValueAtTime(2200, now + 0.16);
      gyroFilt.frequency.exponentialRampToValueAtTime(520, now + 0.32);
      gyroEnv.gain.setValueAtTime(0.0001, now);
      gyroEnv.gain.linearRampToValueAtTime(0.18, now + 0.04);
      gyroEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
      gyro.connect(gyroFilt).connect(gyroEnv).connect(this.master);
      gyro.start(now);
      gyro.stop(now + 0.36);
      this.playTone(ctx, 1318.51, now + 0.05, 0.15, 0.075, 'sine');
    }
  }

  private playTone(
    ctx: AudioContext,
    freq: number,
    start: number,
    duration: number,
    gain: number,
    type: OscillatorType,
  ) {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(gain, start + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(env).connect(this.master);
    osc.start(start);
    osc.stop(start + duration + 0.015);
  }

  toggle() {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : VOLUME, this.ctx.currentTime, 0.02);
  }

  update(car: Vehicle, extras?: CarAudioUpdateExtras) {
    const { drivetrain } = car;
    if (drivetrain.shifting && !this.shifting && drivetrain.targetGear > drivetrain.gear) this.shifts++;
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
      if (w.groundKind !== 'asphalt' && !onDirt) rough += 0.25;
      rough += 0.6 * w.tire.flat; // thumping along on the rim
      if (w.groundKind === 'grass' || onDirt) {
        if (onDirt && w.tire.slideSpeed > slide) slide = w.tire.slideSpeed;
        continue;
      }
      skid +=
        clamp((w.tire.rho - 0.85) * 0.6, 0, 1) *
        clamp(w.tire.slideSpeed / 3, 0, 1) *
        clamp(w.load / 4000, 0, 1.5);
      if (w.tire.slideSpeed > slide) slide = w.tire.slideSpeed;
    }

    const backfire = extras?.backfire ?? car.backfire;
    const bov = extras?.bovPulse ?? car.bovPulse;
    const boosting = extras?.boosting ?? car.boosting;
    const flightBlend = extras?.flightBlend ?? car.flightBlend;
    const flightThrust = extras?.flightThrust ?? car.flightThrust;
    const dirtIntensity = extras?.dirtIntensity ?? car.dirtIntensity;
    const gravelSpray = extras?.gravelSpray ?? car.gravelSpray;

    const m = this.msg;
    m.rpm = engine.rpm;
    m.load = engine.limiting ? 0 : engine.charge * engine.health;
    m.boost = engine.boost;
    m.shifts = this.shifts;
    m.speed = car.speed;
    m.skid = clamp(skid * 0.5, 0, 1);
    m.slide = slide;
    m.rough = rough;
    m.profile = this._profile;
    m.backfire = backfire > 0 ? backfire : 0;
    m.bov = bov > 0 ? bov : 0;
    m.nitro = boosting ? 1 : 0;
    m.flightBlend = clamp(flightBlend, 0, 1);
    m.flightThrust = clamp(flightThrust, 0, 1);
    m.dirtIntensity = clamp(dirtIntensity, 0, 1);
    m.gravelSpray = clamp(gravelSpray, 0, 1);
    this.car.port.postMessage(m);
  }
}
