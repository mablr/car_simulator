import { clamp } from '../physics/util';
import { t, type Text } from './i18n';

export const STEERING = { buttons: 'Buttons', slide: 'Slide', tilt: 'Tilt' } as const;
export type Steering = keyof typeof STEERING;

export const HINTS: Record<Steering, Text> = {
  buttons: 'Steer with the arrows on the left, go and brake on the right.',
  slide: 'Slide your left thumb to steer, go and brake on the right.',
  tilt: 'Turn the device like a steering wheel. Go on the right, brake on the left.',
};

const STORE = 'car-simulator-steering';
/** Thumb travel for full lock, px */
const REACH = 64;
/** Tilt for full lock, and how far off level still counts as straight, degrees */
const [FULL_TILT, LEVEL] = [28, 1.5];
const RAD = Math.PI / 180;
/** Minimum progressive pedal output at the bottom edge, and lower fraction that modulates to full. */
const PEDAL_MIN = 0.28;
const PEDAL_MOD_RANGE = 0.7;

/**
 * How far the screen is turned clockwise like a steering wheel, degrees. Works from the direction
 * of gravity, so it does not matter whether the device is held upright or nearly flat.
 * @param screenAngle how far the picture is rotated on the device, degrees
 */
export function wheelAngle(beta: number, gamma: number, screenAngle: number) {
  const [b, g, a] = [beta * RAD, gamma * RAD, screenAngle * RAD];
  const [upX, upY] = [-Math.cos(b) * Math.sin(g), Math.sin(b)];
  return Math.asin(clamp(-(upX * Math.cos(a) - upY * Math.sin(a)), -1, 1)) / RAD;
}

/** Left is positive, like the car's steering. Gentle around the middle. */
export function tiltSteer(angle: number) {
  const amount = clamp((Math.abs(angle) - LEVEL) / (FULL_TILT - LEVEL), 0, 1);
  return amount === 0 ? 0 : -Math.sign(angle) * amount ** 1.25;
}

/** Steering from a thumb at `x`. The middle is dragged along past full lock, so turning back acts at once. */
export function slideSteer(x: number, middle: number) {
  const centre = clamp(middle, x - REACH, x + REACH);
  const offset = (x - centre) / REACH;
  return { centre, steer: offset === 0 ? 0 : -Math.sign(offset) * Math.abs(offset) ** 1.4 };
}

/**
 * Progressive analog pedal level from vertical touch position inside a pedal pad.
 * Bottom maps to 0.28, the lower 70% smoothly modulates 0.28..1.0, and the top 30% gives instant 1.0.
 */
export function touchPedalLevel(rectTop: number, rectHeight: number, clientY: number): number {
  if (!(rectHeight > 0) || !Number.isFinite(rectTop) || !Number.isFinite(clientY)) return 1;
  const fromBottom = (rectTop + rectHeight - clientY) / rectHeight;
  const frac = clamp(fromBottom / PEDAL_MOD_RANGE, 0, 1);
  return PEDAL_MIN + frac * (1 - PEDAL_MIN);
}

function smoothingFactor(dt: number, cutoffHz: number): number {
  const r = 2 * Math.PI * cutoffHz * dt;
  return r / (r + 1);
}

/**
 * 1 Euro Filter (Casiez et al., CHI 2012): adaptive low-pass filter that suppresses
 * hand tremor during steady tilt while opening cutoff frequency on rapid turns.
 */
export class OneEuroFilter {
  private x: number | null = null;
  private dx = 0;

  constructor(
    private readonly minCutoff = 2.4,
    private readonly beta = 4.0,
    private readonly dCutoff = 1.0,
  ) {}

  reset(value?: number): void {
    this.x = value ?? null;
    this.dx = 0;
  }

  filter(raw: number, dtSec: number): number {
    if (this.x === null || !(dtSec > 0)) {
      this.x = raw;
      this.dx = 0;
      return raw;
    }
    const dt = clamp(dtSec, 1 / 240, 0.1);
    const alphaD = smoothingFactor(dt, this.dCutoff);
    const dRaw = (raw - this.x) / dt;
    this.dx += (dRaw - this.dx) * alphaD;
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    const alpha = smoothingFactor(dt, cutoff);
    this.x += (raw - this.x) * alpha;
    return this.x;
  }
}

interface Finger {
  on: 'steer' | 'pedals' | 'handbrake';
  x: number;
  y: number;
  pedal?: 'gas' | 'brake';
}

/** On-screen controls. They appear with the first touch and make way for a keyboard. */
export class Touch {
  readonly state = { gas: 0, brake: 0, handbrake: 0, steer: 0, analog: false };
  steering: Steering = 'buttons';
  shown = false;
  onShift = (_step: number) => {};
  onCamera = () => {};
  onRestart = () => {};
  onChange = () => {};
  onProblem = (_text: string) => {};
  private readonly root = document.createElement('div');
  private readonly fingers = new Map<number, Finger>();
  private readonly nodes: Record<string, HTMLElement> = {};
  private readonly tiltFilter = new OneEuroFilter(2.4, 4.0, 1.0);
  private middle = 0;
  private tilted = 0;
  private tiltZeroDeg = 0;
  private lastRawTiltDeg = 0;
  private lastTiltAt = 0;
  private listening = false;
  private sensed = false;
  private check?: ReturnType<typeof setTimeout>;
  private steerMidX = 0;
  private gasMidX = 0;
  private gasTop = 0;
  private gasHeight = 0;
  private brakeMidX = 0;
  private brakeTop = 0;
  private brakeHeight = 0;
  private rectsDirty = true;
  private lastGasOn = false;
  private lastBrakeOn = false;
  private lastGasLvl = NaN;
  private lastBrakeLvl = NaN;
  private lastHbOn = false;
  private lastWay = '';
  private lastThumb = false;
  private lastMiddle = NaN;
  private lastY = NaN;
  private lastTurn = NaN;

  constructor() {
    const arrow = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
    this.root.id = 'touch';
    this.root.innerHTML = `
      <div id="t-steer" data-on="steer"><div class="slide"><i></i></div><b class="left">${arrow('m15 5-7 7 7 7')}</b><b class="right">${arrow('m9 5 7 7-7 7')}</b></div>
      <div id="t-gears"><b data-shift="-1">−</b><b data-shift="1">+</b></div>
      <div id="t-actions"><b id="t-cam" data-action="camera" aria-label="${t('Change camera')}">${t('Cam')}</b><b id="t-reset" data-action="restart" aria-label="${t('Restart')}">↺</b><b id="t-center" data-action="center" aria-label="${t('Center tilt')}">◎</b></div>
      <b id="t-handbrake" data-on="handbrake">${t('Hand&shy;brake')}</b>
      <b id="t-brake" data-on="pedals" aria-label="${t('Brake and reverse')}"><span class="t-fill" aria-hidden="true"></span>${arrow('m5 9 7 7 7-7')}</b>
      <b id="t-gas" data-on="pedals" aria-label="${t('Accelerate')}"><span class="t-fill" aria-hidden="true"></span>${arrow('m5 15 7-7 7 7')}</b>`;
    document.getElementById('hud')!.before(this.root);
    for (const n of this.root.querySelectorAll<HTMLElement>('[id]')) this.nodes[n.id.slice(2)] = n;

    // Prevent iOS Safari rubber-banding, double-tap zoom, and gesture hijacking across multi-touch pads
    const preventTouch = (e: Event) => e.preventDefault();
    this.root.addEventListener('touchstart', preventTouch, { passive: false });
    this.root.addEventListener('touchmove', preventTouch, { passive: false });

    this.root.addEventListener('pointerdown', (e) => {
      const n = (e.target as Element).closest<HTMLElement>('[data-on], [data-shift], [data-action]');
      if (!n) return;
      const action = n.dataset.action;
      if (action) {
        globalThis.navigator?.vibrate?.(8);
        if (action === 'camera') this.onCamera();
        else if (action === 'restart') this.onRestart();
        else if (action === 'center') this.recenterTilt();
        return;
      }
      if (n.dataset.shift) {
        globalThis.navigator?.vibrate?.(8);
        return this.onShift(Number(n.dataset.shift));
      }
      const on = n.dataset.on as Finger['on'];
      if (on === 'steer') this.middle = e.clientX;
      const pedal = on === 'pedals' ? (n.id === 't-gas' ? 'gas' : 'brake') : undefined;
      this.fingers.set(e.pointerId, { on, x: e.clientX, y: e.clientY, pedal });
      this.read();
    });
    // Listening on the window: a thumb that wanders off its control still counts
    addEventListener('pointermove', (e) => {
      const f = this.fingers.get(e.pointerId);
      if (!f) return;
      [f.x, f.y] = [e.clientX, e.clientY];
      this.read();
    });
    for (const type of ['pointerup', 'pointercancel']) {
      addEventListener(type, (e) => {
        if (this.fingers.delete((e as PointerEvent).pointerId)) this.read();
      });
    }
    const releaseAll = () => this.release();
    addEventListener('blur', releaseAll);
    addEventListener('pagehide', releaseAll);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.release();
    });
    const markDirty = () => { this.rectsDirty = true; };
    addEventListener('resize', markDirty);
    addEventListener('orientationchange', markDirty);
    globalThis.visualViewport?.addEventListener('resize', markDirty);
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());

    addEventListener('pointerdown', (e) => e.pointerType === 'touch' && this.show(true), { capture: true });
    addEventListener('keydown', (e) => /^(Key|Arrow)/.test(e.code) && this.show(false));

    try {
      const saved = localStorage.getItem(STORE);
      if (saved && saved in STEERING) this.steering = saved as Steering;
    } catch { /* not allowed to */ }
    // iPhones ask before sharing the tilt, and only when a finger has just been lifted
    for (const type of ['touchend', 'click']) addEventListener(type, () => this.shown && this.steering === 'tilt' && void this.sense());
    this.apply();
    if (matchMedia('(pointer: coarse)').matches) this.show(true);
  }

  get hint() {
    return t(this.steering === 'tilt' && !this.listening ? 'Tap the screen to turn on tilt steering' : HINTS[this.steering]);
  }

  show(on: boolean) {
    if (on === this.shown) return;
    this.shown = on;
    this.rectsDirty = true;
    document.body.classList.toggle('touch', on);
    if (!on) this.release();
    else if (this.steering === 'tilt') void this.sense(true);
    this.onChange();
  }

  /** Call from a tap: tilt may need the player's permission */
  choose(steering: Steering) {
    this.steering = steering;
    this.apply();
    try {
      localStorage.setItem(STORE, steering);
    } catch { /* private window */ }
  }

  /** Recalibrate the current physical tilt angle as straight ahead. */
  recenterTilt() {
    this.tiltZeroDeg = this.lastRawTiltDeg;
    this.tilted = 0;
    this.tiltFilter.reset(0);
    this.lastTiltAt = 0;
    if (this.steering === 'tilt') this.read();
  }

  private apply() {
    this.root.dataset.steering = this.steering;
    this.rectsDirty = true;
    this.tiltFilter.reset();
    this.lastTiltAt = 0;
    this.release();
    this.onChange();
  }

  /** @param quiet without a tap to answer to, so leave the question for the next one */
  private async sense(quiet = false) {
    if (this.listening) return this.sensed || quiet ? undefined : this.checkSensor();
    const events = globalThis.DeviceOrientationEvent as (typeof DeviceOrientationEvent & { requestPermission?(): Promise<string> }) | undefined;
    if (events?.requestPermission && quiet) return;
    this.listening = true;
    try {
      if (events?.requestPermission && (await events.requestPermission()) !== 'granted') throw new Error();
      this.onChange();
    } catch {
      this.listening = false;
      return this.giveUp(t('Tilt needs access to motion. Steering by buttons instead'));
    }
    addEventListener('deviceorientation', (e) => {
      if (e.beta === null || e.gamma === null) return;
      const screenAngle =
        globalThis.screen?.orientation?.angle ??
        (globalThis.window as (Window & { orientation?: number }) | undefined)?.orientation ??
        0;
      const raw = wheelAngle(e.beta, e.gamma, screenAngle);
      if (!Number.isFinite(raw)) return;
      this.sensed = true;
      this.lastRawTiltDeg = raw;
      const now = performance.now();
      const dtSec = this.lastTiltAt > 0 && now > this.lastTiltAt ? (now - this.lastTiltAt) * 0.001 : 1 / 60;
      this.lastTiltAt = now;
      const target = tiltSteer(raw - this.tiltZeroDeg);
      this.tilted = this.tiltFilter.filter(target, dtSec);
      if (target === 0 && Math.abs(this.tilted) < 0.0015) {
        this.tilted = 0;
        this.tiltFilter.reset(0);
      }
      if (this.steering === 'tilt') this.read();
    });
    this.checkSensor();
  }

  private checkSensor() {
    clearTimeout(this.check);
    this.check = setTimeout(() => {
      if (!this.sensed) this.giveUp(t('This device does not report tilt. Steering by buttons instead'));
    }, 1500);
  }

  private giveUp(text: string) {
    if (this.steering !== 'tilt') return;
    this.choose('buttons');
    this.onProblem(text);
  }

  release() {
    this.fingers.clear();
    this.read();
  }

  private measureControls() {
    const steer = this.nodes.steer.getBoundingClientRect();
    const gas = this.nodes.gas.getBoundingClientRect();
    const brake = this.nodes.brake.getBoundingClientRect();
    this.steerMidX = steer.left + steer.width * 0.5;
    this.gasMidX = gas.left + gas.width * 0.5;
    this.gasTop = gas.top;
    this.gasHeight = gas.height;
    this.brakeMidX = brake.left + brake.width * 0.5;
    this.brakeTop = brake.top;
    this.brakeHeight = brake.height;
    this.rectsDirty = gas.height === 0 && brake.height === 0;
  }

  private read() {
    const { state, nodes } = this;
    state.gas = 0;
    state.brake = 0;
    state.handbrake = 0;
    state.steer = 0;
    state.analog = false;
    let thumb = false;
    if (this.fingers.size > 0 && this.rectsDirty) this.measureControls();
    for (const f of this.fingers.values()) {
      if (f.on === 'handbrake') state.handbrake = 1;
      else if (f.on === 'steer') {
        thumb = true;
        if (this.steering === 'buttons') {
          state.steer = f.x < this.steerMidX ? 1 : -1;
        } else {
          const { centre, steer } = slideSteer(f.x, this.middle);
          this.middle = centre;
          state.steer = steer;
          state.analog = true;
          if (f.y !== this.lastY) {
            this.lastY = f.y;
            nodes.steer.style.setProperty('--y', `${f.y}px`);
          }
        }
      } else {
        // The thumb may roll smoothly between gas and brake without lifting
        const isGas =
          this.gasMidX !== this.brakeMidX
            ? Math.abs(f.x - this.gasMidX) < Math.abs(f.x - this.brakeMidX)
            : f.pedal === 'gas';
        if (isGas) {
          state.gas = Math.max(state.gas, touchPedalLevel(this.gasTop, this.gasHeight, f.y));
        } else {
          state.brake = Math.max(state.brake, touchPedalLevel(this.brakeTop, this.brakeHeight, f.y));
        }
      }
    }
    if (this.steering === 'tilt' && this.shown) {
      state.steer = this.tilted;
      state.analog = true;
    }

    const gasOn = state.gas > 0;
    if (gasOn !== this.lastGasOn) { this.lastGasOn = gasOn; nodes.gas.classList.toggle('on', gasOn); }
    const brakeOn = state.brake > 0;
    if (brakeOn !== this.lastBrakeOn) { this.lastBrakeOn = brakeOn; nodes.brake.classList.toggle('on', brakeOn); }
    const gasLvl = Math.round(state.gas * 1000) / 1000;
    if (gasLvl !== this.lastGasLvl) { this.lastGasLvl = gasLvl; nodes.gas.style.setProperty('--lvl', String(gasLvl)); }
    const brakeLvl = Math.round(state.brake * 1000) / 1000;
    if (brakeLvl !== this.lastBrakeLvl) { this.lastBrakeLvl = brakeLvl; nodes.brake.style.setProperty('--lvl', String(brakeLvl)); }
    const hbOn = state.handbrake > 0;
    if (hbOn !== this.lastHbOn) { this.lastHbOn = hbOn; nodes.handbrake.classList.toggle('on', hbOn); }
    const way = state.steer > 0 ? 'left' : state.steer < 0 ? 'right' : '';
    if (way !== this.lastWay) { this.lastWay = way; nodes.steer.dataset.way = way; }
    if (thumb !== this.lastThumb) { this.lastThumb = thumb; nodes.steer.classList.toggle('held', thumb); }
    if (this.middle !== this.lastMiddle) { this.lastMiddle = this.middle; nodes.steer.style.setProperty('--x', `${this.middle}px`); }
    const turn = Math.round(-Math.sign(state.steer) * Math.abs(state.steer) ** (1 / 1.4) * 1000) / 1000;
    if (turn !== this.lastTurn) { this.lastTurn = turn; nodes.steer.style.setProperty('--turn', String(turn)); }
  }
}
