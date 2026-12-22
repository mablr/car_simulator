import type { Vehicle } from '../physics/vehicle';
import { clamp } from '../physics/util';
import { burst, crash } from './voice';
import workletUrl from './worklet?worker&url';

const VOLUME = 0.8;

/** Plays the car. Browsers allow sound only after a key press or click, so nothing exists until `start`. */
export class CarAudio {
  private ctx?: AudioContext;
  private master!: GainNode;
  private car?: AudioWorkletNode;
  private crashes: AudioBuffer[] = [];
  private pop?: AudioBuffer;
  private lastImpact = 0;
  private shifts = 0;
  private shifting = false;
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
    if (!this.car) return;
    const { drivetrain } = car;
    const { engine } = drivetrain;
    if (drivetrain.shifting && !this.shifting && drivetrain.targetGear > drivetrain.gear) this.shifts++;
    this.shifting = drivetrain.shifting;
    let [skid, slide, rough] = [0, 0, 0];
    for (const w of car.wheels) {
      if (!w.onGround) continue;
      if (w.surface !== 'asphalt') rough += 0.25;
      rough += 0.6 * w.tire.flat; // thumping along on the rim
      if (w.surface === 'grass') continue;
      skid += clamp((w.tire.rho - 0.85) * 0.6, 0, 1) * clamp(w.tire.slideSpeed / 3, 0, 1) * clamp(w.load / 4000, 0, 1.5);
      slide = Math.max(slide, w.tire.slideSpeed);
    }
    this.car.port.postMessage({
      rpm: engine.rpm, load: engine.limiting ? 0 : engine.charge * engine.health, boost: engine.boost, shifts: this.shifts,
      speed: car.speed, skid: clamp(skid * 0.5, 0, 1), slide, rough,
    });
  }
}
