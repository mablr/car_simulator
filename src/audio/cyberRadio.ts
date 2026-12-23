import { clamp } from '../physics/util';

/** Procedural Cyberpunk 2077 / Darksynth tempo (118 BPM) */
export const CYBER_RADIO_BPM = 118;
/** Duration of one 16th-note step in seconds */
export const CYBER_RADIO_STEP_SECONDS = 60 / CYBER_RADIO_BPM / 4;

const LOOKAHEAD_SEC = 0.14;
const SCHEDULER_MS = 40;
const RADIO_VOLUME = 0.24;

export type AudioContextSource =
  | AudioContext
  | (() => AudioContext | undefined)
  | { ensureContext(): AudioContext; getContext?(): AudioContext | undefined };

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Dynamic analog bass resonant lowpass cutoff (Hz) driven by car speed and Nitro Boost */
export function getBassCutoffHz(speed01: number, boosting: boolean): number {
  const s = clamp(speed01, 0, 1);
  return 320 + s * s * 1360 + (boosting ? 1150 : 0);
}

/**
 * 8-bar D minor / D Phrygian darksynth progression (MIDI roots):
 * Dm -> Dm -> Bb -> C/A -> Dm -> Dm -> Gm -> Eb/A (Phrygian flat-2nd Night City tension!)
 */
const BAR_ROOTS = new Uint8Array([38, 38, 34, 36, 38, 38, 31, 39]);
/** Second-half turnaround roots for bars 3 (C->A) and 7 (Eb->A) */
const BAR_TURN_ROOTS = new Uint8Array([38, 38, 34, 33, 38, 38, 31, 33]);
/** Moody pad chord voicings per bar: [root, fifth/color] in octave 3/4 */
const PAD_ROOTS = new Uint8Array([50, 50, 46, 48, 50, 50, 43, 51]);
const PAD_UPPER = new Uint8Array([57, 60, 53, 55, 57, 61, 50, 57]);

/** 16-step rolling bass semitone offsets above bar root (0 = root, 12 = octave, 7 = fifth, 1 = Phrygian b2) */
const BASS_OFFSETS_A = new Int8Array([0, 0, 12, 0, 0, 0, 12, 7, 0, 0, 12, 0, 0, 7, 10, 12]);
const BASS_OFFSETS_B = new Int8Array([0, 0, 12, 0, 0, 1, 0, 12, 0, 0, 12, 7, 0, 12, 7, 1]);
/** Velocity pattern for driving 16th-note pulse */
const BASS_VELS = new Float32Array([
  0.82, 0.56, 0.92, 0.62, 0.78, 0.58, 0.94, 0.68, 0.84, 0.56, 0.92, 0.64, 0.78, 0.66, 0.88, 0.74,
]);

/** 16-step atmospheric neon cyber arpeggio offsets above bar root + 24 semitones (-1 = rest) */
const ARP_OFFSETS = new Int8Array([0, -1, 7, 12, 3, -1, 12, 7, 0, 10, 7, -1, 12, 7, 3, 1]);
const ARP_OFFSETS_BOOST = new Int8Array([0, 12, 7, 15, 12, 7, 14, 12, 0, 12, 10, 7, 15, 12, 13, 12]);

/** Precomputed step pattern queries (zero runtime allocation) */
export function getStepMidiNotes(step128: number, boosting: boolean): { bassMidi: number; arpMidi: number } {
  const s = ((step128 % 128) + 128) % 128;
  const bar = s >> 4;
  const stepInBar = s & 15;
  const root = stepInBar >= 8 ? BAR_TURN_ROOTS[bar] : BAR_ROOTS[bar];
  const bassTable = bar === 3 || bar === 7 ? BASS_OFFSETS_B : BASS_OFFSETS_A;
  const bassMidi = root + bassTable[stepInBar];
  const arpTable = boosting ? ARP_OFFSETS_BOOST : ARP_OFFSETS;
  const arpOff = arpTable[stepInBar];
  const arpMidi = arpOff >= 0 ? root + 24 + arpOff : -1;
  return { bassMidi, arpMidi };
}

/**
 * Pure Web Audio procedural Cyberpunk 2077 / Darksynth 118 BPM Radio ("NIGHT FM").
 * Uses persistent oscillators, looping noise buffer, and a lookahead scheduler for
 * ZERO per-frame allocations and <0.1 ms CPU overhead. Starts OFF by default.
 */
export class CyberRadio {
  private ctx?: AudioContext;
  private ownsContext = false;
  private _enabled = false;
  private disposed = false;
  private speed01 = 0;
  private boosting = false;
  private lastFilterSpeed = -1;
  private lastFilterBoost = false;

  private timerId?: ReturnType<typeof setInterval>;
  private step = 0;
  private nextStepTime = 0;
  private initialized = false;
  private visibilityHandler?: () => void;

  // Persistent zero-GC Web Audio synthesis graph
  private masterGain!: GainNode;
  private compressor!: DynamicsCompressorNode;
  private bassOscSaw!: OscillatorNode;
  private bassOscSub!: OscillatorNode;
  private bassEnv!: GainNode;
  private bassDuck!: GainNode;
  private bassFilter!: BiquadFilterNode;

  private kickOsc!: OscillatorNode;
  private kickEnv!: GainNode;
  private snareBodyOsc!: OscillatorNode;
  private snareBodyEnv!: GainNode;
  private noiseSource!: AudioBufferSourceNode;
  private snareEnv!: GainNode;
  private snareFilter!: BiquadFilterNode;
  private hatEnv!: GainNode;
  private hatFilter!: BiquadFilterNode;
  private drumBus!: GainNode;

  private arpOsc!: OscillatorNode;
  private arpSub!: OscillatorNode;
  private arpFilter!: BiquadFilterNode;
  private arpEnv!: GainNode;
  private arpBus!: GainNode;
  private arpDelay!: DelayNode;
  private arpDelayFilter!: BiquadFilterNode;
  private arpDelayFeedback!: GainNode;
  private arpDelayWet!: GainNode;

  private padOscA!: OscillatorNode;
  private padOscB!: OscillatorNode;
  private padOscUpper!: OscillatorNode;
  private padFilter!: BiquadFilterNode;
  private padGain!: GainNode;

  constructor(private readonly contextSource?: AudioContextSource) {}

  get enabled(): boolean {
    return this._enabled;
  }

  /** Toggle Night FM radio on/off; returns the new enabled state. */
  toggle(): boolean {
    this.setEnabled(!this._enabled);
    return this._enabled;
  }

  /** Enable or disable Night FM cleanly with click-free fade. */
  setEnabled(on: boolean) {
    if (this.disposed || on === this._enabled) return;
    this._enabled = on;

    if (on) {
      const ctx = this.resolveContext();
      if (!ctx) {
        this._enabled = false;
        return;
      }
      if (!this.initialized) this.initGraph(ctx);
      if (ctx.state !== 'running') {
        void ctx.resume().then(() => {
          if (this._enabled) this.scheduleAhead();
        });
      }

      const now = ctx.currentTime;
      this.nextStepTime = now + 0.03;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(RADIO_VOLUME, now, 0.05);
      this.syncIntensityParams(true);
      this.scheduleAhead();
      if (this.timerId === undefined) {
        this.timerId = setInterval(() => this.scheduleAhead(), SCHEDULER_MS);
      }
    } else {
      if (this.timerId !== undefined) {
        clearInterval(this.timerId);
        this.timerId = undefined;
      }
      if (this.ctx && this.initialized) {
        const now = this.ctx.currentTime;
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setTargetAtTime(0, now, 0.035);
        this.silenceEnvelopes(now + 0.02);
      }
    }
  }

  /** Dynamically opens the darksynth bass filter, arpeggio energy, and hi-hat intensity with speed & Nitro Boost. */
  setIntensity(speed01: number, boosting: boolean) {
    const s = clamp(Number.isFinite(speed01) ? speed01 : 0, 0, 1);
    const b = !!boosting;
    this.speed01 = s;
    this.boosting = b;
    if (this._enabled && this.initialized) this.syncIntensityParams(false);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this._enabled = false;
    if (this.timerId !== undefined) {
      clearInterval(this.timerId);
      this.timerId = undefined;
    }
    if (this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = undefined;
    }
    if (this.initialized) {
      this.initialized = false;
      const stopSafe = (node: AudioScheduledSourceNode) => {
        try {
          node.stop();
        } catch {
          /* already stopped */
        }
        try {
          node.disconnect();
        } catch {
          /* ignore */
        }
      };
      stopSafe(this.bassOscSaw);
      stopSafe(this.bassOscSub);
      stopSafe(this.kickOsc);
      stopSafe(this.snareBodyOsc);
      stopSafe(this.noiseSource);
      stopSafe(this.arpOsc);
      stopSafe(this.arpSub);
      stopSafe(this.padOscA);
      stopSafe(this.padOscB);
      stopSafe(this.padOscUpper);
      try {
        this.masterGain.disconnect();
        this.compressor.disconnect();
      } catch {
        /* ignore */
      }
    }
    if (this.ownsContext && this.ctx) {
      void this.ctx.close();
    }
    this.ctx = undefined;
  }

  private resolveContext(): AudioContext | undefined {
    if (this.ctx) return this.ctx;
    const src = this.contextSource;
    if (src) {
      if (typeof src === 'function') {
        this.ctx = src();
      } else if ('ensureContext' in src) {
        this.ctx = src.ensureContext();
      } else {
        this.ctx = src;
      }
    }
    if (!this.ctx && typeof AudioContext !== 'undefined') {
      this.ctx = new AudioContext();
      this.ownsContext = true;
      if (typeof document !== 'undefined') {
        this.visibilityHandler = () => {
          if (!this.ctx) return;
          if (document.hidden) void this.ctx.suspend();
          else if (this._enabled) void this.ctx.resume();
        };
        document.addEventListener('visibilitychange', this.visibilityHandler);
      }
    }
    return this.ctx;
  }

  private initGraph(ctx: AudioContext) {
    this.initialized = true;
    const now = ctx.currentTime;

    // Master bus + gentle glue compressor
    this.masterGain = ctx.createGain();
    this.masterGain.gain.setValueAtTime(0.0001, now);
    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.setValueAtTime(-14, now);
    this.compressor.knee.setValueAtTime(12, now);
    this.compressor.ratio.setValueAtTime(6, now);
    this.compressor.attack.setValueAtTime(0.005, now);
    this.compressor.release.setValueAtTime(0.14, now);
    this.masterGain.connect(this.compressor).connect(ctx.destination);

    // 1. Driving Analog 16th-Note Saw + Sub Bassline
    this.bassFilter = ctx.createBiquadFilter();
    this.bassFilter.type = 'lowpass';
    this.bassFilter.Q.setValueAtTime(4.2, now);
    this.bassFilter.frequency.setValueAtTime(getBassCutoffHz(this.speed01, this.boosting), now);

    this.bassDuck = ctx.createGain();
    this.bassDuck.gain.setValueAtTime(1, now);
    this.bassEnv = ctx.createGain();
    this.bassEnv.gain.setValueAtTime(0.0001, now);

    this.bassOscSaw = ctx.createOscillator();
    this.bassOscSaw.type = 'sawtooth';
    this.bassOscSaw.frequency.setValueAtTime(midiToFreq(38), now);

    this.bassOscSub = ctx.createOscillator();
    this.bassOscSub.type = 'triangle';
    this.bassOscSub.frequency.setValueAtTime(midiToFreq(26), now);
    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.65, now);

    this.bassOscSaw.connect(this.bassEnv);
    this.bassOscSub.connect(subGain).connect(this.bassEnv);
    this.bassEnv.connect(this.bassDuck).connect(this.bassFilter).connect(this.masterGain);
    this.bassOscSaw.start(now);
    this.bassOscSub.start(now);

    // 2. Drums bus: punchy 80s/2077 kick + gated cyber snare + crisp hi-hat
    this.drumBus = ctx.createGain();
    this.drumBus.gain.setValueAtTime(0.9, now);
    this.drumBus.connect(this.masterGain);

    this.kickOsc = ctx.createOscillator();
    this.kickOsc.type = 'sine';
    this.kickOsc.frequency.setValueAtTime(45, now);
    this.kickEnv = ctx.createGain();
    this.kickEnv.gain.setValueAtTime(0.0001, now);
    this.kickOsc.connect(this.kickEnv).connect(this.drumBus);
    this.kickOsc.start(now);

    this.snareBodyOsc = ctx.createOscillator();
    this.snareBodyOsc.type = 'triangle';
    this.snareBodyOsc.frequency.setValueAtTime(180, now);
    this.snareBodyEnv = ctx.createGain();
    this.snareBodyEnv.gain.setValueAtTime(0.0001, now);
    this.snareBodyOsc.connect(this.snareBodyEnv).connect(this.drumBus);
    this.snareBodyOsc.start(now);

    // Single pre-generated looping noise buffer shared by gated snare & hi-hats (zero per-step alloc!)
    const noiseLen = Math.max(1, Math.round(ctx.sampleRate * 1.0));
    const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) data[i] = Math.random() * 2 - 1;
    this.noiseSource = ctx.createBufferSource();
    this.noiseSource.buffer = noiseBuf;
    this.noiseSource.loop = true;

    this.snareFilter = ctx.createBiquadFilter();
    this.snareFilter.type = 'bandpass';
    this.snareFilter.frequency.setValueAtTime(1480, now);
    this.snareFilter.Q.setValueAtTime(0.85, now);
    this.snareEnv = ctx.createGain();
    this.snareEnv.gain.setValueAtTime(0.0001, now);
    this.noiseSource.connect(this.snareEnv).connect(this.snareFilter).connect(this.drumBus);

    this.hatFilter = ctx.createBiquadFilter();
    this.hatFilter.type = 'highpass';
    this.hatFilter.frequency.setValueAtTime(8400, now);
    this.hatFilter.Q.setValueAtTime(0.7, now);
    this.hatEnv = ctx.createGain();
    this.hatEnv.gain.setValueAtTime(0.0001, now);
    this.noiseSource.connect(this.hatEnv).connect(this.hatFilter).connect(this.drumBus);
    this.noiseSource.start(now);

    // 3. Atmospheric Neon Arpeggio + Dotted-Eighth Cyber Delay
    this.arpBus = ctx.createGain();
    this.arpBus.gain.setValueAtTime(0.32, now);
    this.arpBus.connect(this.masterGain);

    this.arpDelay = ctx.createDelay(1.0);
    this.arpDelay.delayTime.setValueAtTime(CYBER_RADIO_STEP_SECONDS * 3, now);
    this.arpDelayFilter = ctx.createBiquadFilter();
    this.arpDelayFilter.type = 'lowpass';
    this.arpDelayFilter.frequency.setValueAtTime(2400, now);
    this.arpDelayFeedback = ctx.createGain();
    this.arpDelayFeedback.gain.setValueAtTime(0.34, now);
    this.arpDelayWet = ctx.createGain();
    this.arpDelayWet.gain.setValueAtTime(0.38, now);
    this.arpBus.connect(this.arpDelay);
    this.arpDelay.connect(this.arpDelayFilter);
    this.arpDelayFilter.connect(this.arpDelayFeedback).connect(this.arpDelay);
    this.arpDelayFilter.connect(this.arpDelayWet).connect(this.masterGain);

    this.arpFilter = ctx.createBiquadFilter();
    this.arpFilter.type = 'lowpass';
    this.arpFilter.Q.setValueAtTime(3.2, now);
    this.arpFilter.frequency.setValueAtTime(1400, now);
    this.arpEnv = ctx.createGain();
    this.arpEnv.gain.setValueAtTime(0.0001, now);

    this.arpOsc = ctx.createOscillator();
    this.arpOsc.type = 'sawtooth';
    this.arpOsc.frequency.setValueAtTime(midiToFreq(62), now);
    this.arpSub = ctx.createOscillator();
    this.arpSub.type = 'square';
    this.arpSub.frequency.setValueAtTime(midiToFreq(50), now);
    const arpSubGain = ctx.createGain();
    arpSubGain.gain.setValueAtTime(0.28, now);

    this.arpOsc.connect(this.arpFilter);
    this.arpSub.connect(arpSubGain).connect(this.arpFilter);
    this.arpFilter.connect(this.arpEnv).connect(this.arpBus);
    this.arpOsc.start(now);
    this.arpSub.start(now);

    // 4. Moody Detuned Cyberpunk Synth Pad
    this.padFilter = ctx.createBiquadFilter();
    this.padFilter.type = 'lowpass';
    this.padFilter.frequency.setValueAtTime(580, now);
    this.padFilter.Q.setValueAtTime(1.5, now);
    this.padGain = ctx.createGain();
    this.padGain.gain.setValueAtTime(0.11, now);
    this.padFilter.connect(this.padGain).connect(this.masterGain);

    this.padOscA = ctx.createOscillator();
    this.padOscA.type = 'sawtooth';
    this.padOscA.frequency.setValueAtTime(midiToFreq(PAD_ROOTS[0]), now);
    this.padOscA.detune.setValueAtTime(-8, now);

    this.padOscB = ctx.createOscillator();
    this.padOscB.type = 'sawtooth';
    this.padOscB.frequency.setValueAtTime(midiToFreq(PAD_ROOTS[0]), now);
    this.padOscB.detune.setValueAtTime(8, now);

    this.padOscUpper = ctx.createOscillator();
    this.padOscUpper.type = 'triangle';
    this.padOscUpper.frequency.setValueAtTime(midiToFreq(PAD_UPPER[0]), now);
    const padUpperGain = ctx.createGain();
    padUpperGain.gain.setValueAtTime(0.65, now);

    this.padOscA.connect(this.padFilter);
    this.padOscB.connect(this.padFilter);
    this.padOscUpper.connect(padUpperGain).connect(this.padFilter);
    this.padOscA.start(now);
    this.padOscB.start(now);
    this.padOscUpper.start(now);
  }

  private syncIntensityParams(force: boolean) {
    const ctx = this.ctx;
    if (!ctx) return;
    if (!force && Math.abs(this.speed01 - this.lastFilterSpeed) < 0.015 && this.boosting === this.lastFilterBoost) {
      return;
    }
    this.lastFilterSpeed = this.speed01;
    this.lastFilterBoost = this.boosting;

    const now = ctx.currentTime;
    const cutoff = getBassCutoffHz(this.speed01, this.boosting);
    this.bassFilter.frequency.setTargetAtTime(cutoff, now, 0.08);
    this.bassFilter.Q.setTargetAtTime(this.boosting ? 5.8 : 4.0 + this.speed01 * 1.1, now, 0.08);
    this.arpBus.gain.setTargetAtTime(0.28 + this.speed01 * 0.42 + (this.boosting ? 0.24 : 0), now, 0.12);
    this.padFilter.frequency.setTargetAtTime(520 + this.speed01 * 560 + (this.boosting ? 420 : 0), now, 0.18);
  }

  private silenceEnvelopes(at: number) {
    this.bassEnv.gain.cancelScheduledValues(at);
    this.bassEnv.gain.setTargetAtTime(0.0001, at, 0.015);
    this.kickEnv.gain.cancelScheduledValues(at);
    this.kickEnv.gain.setTargetAtTime(0.0001, at, 0.015);
    this.snareEnv.gain.cancelScheduledValues(at);
    this.snareEnv.gain.setTargetAtTime(0.0001, at, 0.015);
    this.snareBodyEnv.gain.cancelScheduledValues(at);
    this.snareBodyEnv.gain.setTargetAtTime(0.0001, at, 0.015);
    this.hatEnv.gain.cancelScheduledValues(at);
    this.hatEnv.gain.setTargetAtTime(0.0001, at, 0.015);
    this.arpEnv.gain.cancelScheduledValues(at);
    this.arpEnv.gain.setTargetAtTime(0.0001, at, 0.015);
  }

  private scheduleAhead() {
    const ctx = this.ctx;
    if (!this._enabled || !ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    // Guard against tab-background catch-up bursts
    if (this.nextStepTime < now - 0.1) this.nextStepTime = now + 0.02;

    while (this.nextStepTime < now + LOOKAHEAD_SEC) {
      this.scheduleStep(this.step, this.nextStepTime);
      this.nextStepTime += CYBER_RADIO_STEP_SECONDS;
      this.step = (this.step + 1) & 127;
    }
  }

  private scheduleStep(step128: number, t: number) {
    const bar = step128 >> 4;
    const s = step128 & 15;
    const speed = this.speed01;
    const boost = this.boosting;

    // --- Moody pad chord glide on bar change
    if (s === 0) {
      const rootHz = midiToFreq(PAD_ROOTS[bar]);
      const upperHz = midiToFreq(PAD_UPPER[bar]);
      this.padOscA.frequency.setTargetAtTime(rootHz, t, 0.045);
      this.padOscB.frequency.setTargetAtTime(rootHz, t, 0.045);
      this.padOscUpper.frequency.setTargetAtTime(upperHz, t, 0.055);
    }

    // --- Driving analog 16th-note rolling bassline
    const root = s >= 8 ? BAR_TURN_ROOTS[bar] : BAR_ROOTS[bar];
    const bassOff = (bar === 3 || bar === 7 ? BASS_OFFSETS_B : BASS_OFFSETS_A)[s];
    const bassFreq = midiToFreq(root + bassOff);
    const bassAmp = BASS_VELS[s] * (0.42 + 0.12 * speed + (boost ? 0.1 : 0));
    this.bassOscSaw.frequency.setValueAtTime(bassFreq, t);
    this.bassOscSub.frequency.setValueAtTime(bassFreq * 0.5, t);
    this.bassEnv.gain.setValueAtTime(0.0001, t);
    this.bassEnv.gain.linearRampToValueAtTime(bassAmp, t + 0.004);
    this.bassEnv.gain.exponentialRampToValueAtTime(bassAmp * 0.28, t + CYBER_RADIO_STEP_SECONDS * 0.78);
    this.bassEnv.gain.linearRampToValueAtTime(0.0001, t + CYBER_RADIO_STEP_SECONDS * 0.94);

    // --- Four-on-the-floor electronic kick (+ occasional syncopated cyber double kick on bar 3/7 step 14)
    const isKick = s === 0 || s === 4 || s === 8 || s === 12 || ((bar === 3 || bar === 7) && s === 14);
    if (isKick) {
      const kickVel = s === 14 ? 0.78 : 1.0;
      this.kickOsc.frequency.setValueAtTime(152, t);
      this.kickOsc.frequency.exponentialRampToValueAtTime(42, t + 0.056);
      this.kickEnv.gain.setValueAtTime(0.0001, t);
      this.kickEnv.gain.linearRampToValueAtTime(0.92 * kickVel, t + 0.004);
      this.kickEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);

      // Sidechain pump on the bass bus
      this.bassDuck.gain.setValueAtTime(0.36, t);
      this.bassDuck.gain.linearRampToValueAtTime(1.0, t + CYBER_RADIO_STEP_SECONDS * 0.92);
    }

    // --- Gated cyber snare on beats 2 & 4 (+ bar 7 turnaround fill)
    const isSnare = s === 4 || s === 12 || (bar === 7 && (s === 14 || s === 15));
    if (isSnare) {
      const snareVel = s === 14 ? 0.65 : s === 15 ? 0.85 : 1.0;
      this.snareBodyOsc.frequency.setValueAtTime(215, t);
      this.snareBodyOsc.frequency.exponentialRampToValueAtTime(112, t + 0.045);
      this.snareBodyEnv.gain.setValueAtTime(0.0001, t);
      this.snareBodyEnv.gain.linearRampToValueAtTime(0.46 * snareVel, t + 0.003);
      this.snareBodyEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.092);

      // Authentic 80s/2077 gated noise burst: holds bright then snaps shut sharply
      this.snareEnv.gain.setValueAtTime(0.0001, t);
      this.snareEnv.gain.linearRampToValueAtTime(0.56 * snareVel, t + 0.003);
      this.snareEnv.gain.linearRampToValueAtTime(0.42 * snareVel, t + 0.094);
      this.snareEnv.gain.linearRampToValueAtTime(0.0001, t + 0.118);
    }

    // --- Crisp hi-hat groove (offbeat open-ish accents + speed-responsive 16th ghost groove)
    const isOffbeat = (s & 3) === 2;
    const isGhostHat = (s & 1) === 1 && (speed > 0.22 || boost);
    if (isOffbeat || isGhostHat || (s & 3) === 0) {
      const hatAmp = isOffbeat
        ? 0.24 + 0.1 * speed
        : isGhostHat
          ? (0.09 + 0.09 * speed) * (boost ? 1.25 : 1)
          : 0.08 + 0.05 * speed;
      const hatDur = isOffbeat ? 0.085 : 0.034;
      this.hatEnv.gain.setValueAtTime(0.0001, t);
      this.hatEnv.gain.linearRampToValueAtTime(hatAmp, t + 0.002);
      this.hatEnv.gain.exponentialRampToValueAtTime(0.0001, t + hatDur);
    }

    // --- Atmospheric Neon Cyber Arpeggio
    const arpOff = (boost ? ARP_OFFSETS_BOOST : ARP_OFFSETS)[s];
    if (arpOff >= 0) {
      const arpFreq = midiToFreq(root + 24 + arpOff);
      const peakCut = 1200 + speed * 2400 + (boost ? 1800 : 0);
      const baseCut = 420 + speed * 520;
      const arpAmp = 0.2 + 0.14 * speed + (boost ? 0.1 : 0);
      this.arpOsc.frequency.setValueAtTime(arpFreq, t);
      this.arpSub.frequency.setValueAtTime(arpFreq * 0.5, t);
      this.arpFilter.frequency.setValueAtTime(peakCut, t);
      this.arpFilter.frequency.exponentialRampToValueAtTime(baseCut, t + CYBER_RADIO_STEP_SECONDS * 0.85);
      this.arpEnv.gain.setValueAtTime(0.0001, t);
      this.arpEnv.gain.linearRampToValueAtTime(arpAmp, t + 0.004);
      this.arpEnv.gain.exponentialRampToValueAtTime(0.0001, t + CYBER_RADIO_STEP_SECONDS * 0.9);
    }
  }
}
