import type { Vehicle } from './physics/vehicle';
import { clamp } from './physics/util';

/** Synthesised engine, tyre and wind sound. Starts on the first key press. */
export class CarAudio {
  private ctx?: AudioContext;
  private master!: GainNode;
  private oscillators: OscillatorNode[] = [];
  private engineGain!: GainNode;
  private engineFilter!: BiquadFilterNode;
  private skidGain!: GainNode;
  private skidFilter!: BiquadFilterNode;
  private windGain!: GainNode;
  private noiseBuffer!: AudioBuffer;
  private lastImpact = 0;
  muted = false;

  start() {
    if (this.ctx) return;
    const ctx = (this.ctx = new AudioContext());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.5;
    this.master.connect(ctx.destination);

    // One cycle = two crank turns. A four fires four times per cycle, so harmonic 4 leads.
    const imag = new Float32Array(40);
    for (const [h, a] of [[1, 0.08], [2, 0.42], [3, 0.1], [4, 1], [5, 0.08], [6, 0.4], [8, 0.62], [10, 0.25], [12, 0.38], [16, 0.24], [20, 0.16], [24, 0.1], [32, 0.06]]) imag[h] = a;
    const wave = ctx.createPeriodicWave(new Float32Array(40), imag);
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    for (const detune of [-5, 5]) {
      const o = ctx.createOscillator();
      o.setPeriodicWave(wave);
      o.detune.value = detune;
      o.connect(this.engineFilter);
      o.start();
      this.oscillators.push(o);
    }
    this.engineFilter.connect(this.engineGain).connect(this.master);

    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buffer;
    const noise = (type: BiquadFilterType, freq: number, q: number) => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = freq;
      filter.Q.value = q;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.master);
      src.start();
      return { filter, gain };
    };
    ({ filter: this.skidFilter, gain: this.skidGain } = noise('bandpass', 900, 7));
    ({ gain: this.windGain } = noise('lowpass', 500, 0.5));
  }

  /** Crash: a low body thump under a burst of crunching metal and glass. */
  impact(strength: number) {
    if (!this.ctx) return;
    const { ctx } = this;
    const t = ctx.currentTime;
    if (t - this.lastImpact < 0.09) return;
    this.lastImpact = t;
    const fade = (level: number, seconds: number) => {
      const g = ctx.createGain();
      g.gain.setValueAtTime(level, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + seconds);
      g.connect(this.master);
      return g;
    };
    const thump = ctx.createOscillator();
    thump.frequency.setValueAtTime(110, t);
    thump.frequency.exponentialRampToValueAtTime(35, t + 0.25);
    thump.connect(fade(0.3 + 0.7 * strength, 0.35));
    thump.start(t);
    thump.stop(t + 0.4);
    for (const [freq, level, seconds] of [[700, 0.9, 0.3], [3800, 0.45, 0.5 + 0.5 * strength]]) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = freq;
      band.Q.value = 0.8;
      src.connect(band).connect(fade(0.05 + level * strength, seconds));
      src.start(t, Math.random());
      src.stop(t + seconds);
    }
  }

  toggle() {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.value = this.muted ? 0 : 0.5;
  }

  update(car: Vehicle) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const e = car.drivetrain.engine;
    const load = e.limiting ? 0 : e.charge;
    const revs = e.rpm / e.spec.redlineRpm;
    for (const o of this.oscillators) o.frequency.setTargetAtTime(Math.max(e.rpm, 300) / 120, t, 0.015);
    this.engineFilter.frequency.setTargetAtTime(250 + 900 * revs + 3200 * load * (0.3 + revs), t, 0.03);
    this.engineGain.gain.setTargetAtTime(0.09 + 0.1 * revs + 0.16 * load, t, 0.03);

    let skid = 0;
    let slide = 0;
    for (const w of car.wheels) {
      if (w.surface === 'grass' || !w.onGround) continue;
      skid += clamp((w.tire.rho - 0.85) * 0.6, 0, 1) * clamp(w.tire.slideSpeed / 3, 0, 1) * clamp(w.load / 4000, 0, 1.5);
      slide = Math.max(slide, w.tire.slideSpeed);
    }
    this.skidGain.gain.setTargetAtTime(clamp(skid * 0.35, 0, 0.7), t, 0.04);
    this.skidFilter.frequency.setTargetAtTime(700 + Math.min(slide, 20) * 25, t, 0.05);
    this.windGain.gain.setTargetAtTime(clamp((car.speed / 70) ** 2 * 0.5, 0, 0.5), t, 0.1);
  }
}
