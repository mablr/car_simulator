import { clamp } from '../physics/util';

export const STEERING = { buttons: 'Buttons', slide: 'Slide', tilt: 'Tilt' } as const;
export type Steering = keyof typeof STEERING;

export const HINTS: Record<Steering, string> = {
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
  return -Math.sign(angle) * amount ** 1.25;
}

/** Steering from a thumb at `x`. The middle is dragged along past full lock, so turning back acts at once. */
export function slideSteer(x: number, middle: number) {
  const centre = clamp(middle, x - REACH, x + REACH);
  const offset = (x - centre) / REACH;
  return { centre, steer: -Math.sign(offset) * Math.abs(offset) ** 1.4 };
}

interface Finger {
  on: 'steer' | 'pedals' | 'handbrake' | 'nitro' | 'ascend' | 'descend';
  x: number;
  y: number;
}

/** On-screen controls. They appear with the first touch and make way for a keyboard. */
export class Touch {
  readonly state = { gas: 0, brake: 0, handbrake: 0, nitro: 0, steer: 0, analog: false, ascend: 0, descend: 0 };
  steering: Steering = 'buttons';
  shown = false;
  onShift = (_step: number) => {};
  onToggleFlight = () => {};
  onSideflip = () => {};
  onChange = () => {};
  onProblem = (_text: string) => {};
  private readonly root = document.createElement('div');
  private readonly fingers = new Map<number, Finger>();
  private readonly nodes: Record<string, HTMLElement> = {};
  private middle = 0;
  private tilted = 0;
  private listening = false;
  private sensed = false;
  private check?: ReturnType<typeof setTimeout>;
  private steerMidX = 0;
  private gasMidX = 0;
  private brakeMidX = 0;
  private rectsDirty = true;
  private lastGasOn = false;
  private lastBrakeOn = false;
  private lastHbOn = false;
  private lastNitroOn = false;
  private lastUpOn = false;
  private lastDnOn = false;
  private lastFlying = false;
  private lastWay = '';
  private lastThumb = false;
  private lastMiddle = NaN;
  private lastTurn = NaN;

  constructor() {
    const arrow = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
    this.root.id = 'touch';
    this.root.innerHTML = `
      <div id="t-steer" data-on="steer"><div class="slide"><i></i></div><b class="left">${arrow('m16 5-7 7 7 7M11 8l-4 4 4 4')}</b><b class="right">${arrow('m8 5 7 7-7 7M13 8l4 4-4 4')}</b></div>
      <b id="t-fly" data-action="fly" aria-label="Toggle VTOL Flight">Fly</b>
      <b id="t-flip" data-action="flip" aria-label="360 Sideflip">Flip</b>
      <b id="t-up" data-on="ascend" aria-label="Climb">▲ Up</b>
      <b id="t-dn" data-on="descend" aria-label="Descend">▼ Dn</b>
      <div id="t-gears"><b data-shift="-1">−</b><b data-shift="1">+</b></div>
      <b id="t-nitro" data-on="nitro" aria-label="Nitro boost">Boost</b>
      <b id="t-handbrake" data-on="handbrake">Hand&shy;brake</b>
      <b id="t-brake" data-on="pedals" aria-label="Brake and reverse">${arrow('m5 8 7 7 7-7M8 13l4 4 4-4')}</b>
      <b id="t-gas" data-on="pedals" aria-label="Accelerate">${arrow('m5 16 7-7 7 7M8 11l4-4 4 4')}</b>`;
    document.getElementById('hud')!.before(this.root);
    for (const n of this.root.querySelectorAll<HTMLElement>('[id]')) this.nodes[n.id.slice(2)] = n;

    this.root.addEventListener('pointerdown', (e) => {
      const n = (e.target as Element).closest<HTMLElement>('[data-on], [data-shift], [data-action]');
      if (!n) return;
      if (n.dataset.shift) return this.onShift(Number(n.dataset.shift));
      if (n.dataset.action === 'fly') return this.onToggleFlight();
      if (n.dataset.action === 'flip') return this.onSideflip();
      const on = n.dataset.on as Finger['on'];
      if (on === 'steer') this.middle = e.clientX;
      this.fingers.set(e.pointerId, { on, x: e.clientX, y: e.clientY });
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
    addEventListener('blur', () => this.release());
    addEventListener('resize', () => { this.rectsDirty = true; });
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
    return this.steering === 'tilt' && !this.listening ? 'Tap the screen to turn on tilt steering' : HINTS[this.steering];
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

  private apply() {
    this.root.dataset.steering = this.steering;
    this.rectsDirty = true;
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
      return this.giveUp('Tilt needs access to motion. Steering by buttons instead');
    }
    addEventListener('deviceorientation', (e) => {
      if (e.beta === null || e.gamma === null) return;
      this.sensed = true;
      this.tilted = tiltSteer(wheelAngle(e.beta, e.gamma, window.orientation ?? screen.orientation?.angle ?? 0));
      if (this.steering === 'tilt') this.read();
    });
    this.checkSensor();
  }

  private checkSensor() {
    clearTimeout(this.check);
    this.check = setTimeout(() => {
      if (!this.sensed) this.giveUp('This device does not report tilt. Steering by buttons instead');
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

  /** Sync touch FLY button glow and release climb/descend holds when flight turns off. */
  setFlying(on: boolean) {
    if (on === this.lastFlying) return;
    this.lastFlying = on;
    this.nodes.fly?.classList.toggle('on', on);
    if (!on) {
      let dropped = false;
      for (const [id, f] of this.fingers) {
        if (f.on === 'ascend' || f.on === 'descend') {
          this.fingers.delete(id);
          dropped = true;
        }
      }
      if (dropped) this.read();
    }
  }

  private measureControls() {
    const steer = this.nodes.steer.getBoundingClientRect();
    const gas = this.nodes.gas.getBoundingClientRect();
    const brake = this.nodes.brake.getBoundingClientRect();
    this.steerMidX = steer.left + steer.width * 0.5;
    this.gasMidX = gas.left + gas.width * 0.5;
    this.brakeMidX = brake.left + brake.width * 0.5;
    this.rectsDirty = false;
  }

  private read() {
    const { state, nodes } = this;
    state.gas = 0;
    state.brake = 0;
    state.handbrake = 0;
    state.nitro = 0;
    state.ascend = 0;
    state.descend = 0;
    state.steer = 0;
    state.analog = false;
    let thumb = false;
    if (this.fingers.size > 0 && this.rectsDirty) this.measureControls();
    for (const f of this.fingers.values()) {
      if (f.on === 'handbrake') state.handbrake = 1;
      else if (f.on === 'nitro') state.nitro = 1;
      else if (f.on === 'ascend') state.ascend = 1;
      else if (f.on === 'descend') state.descend = 1;
      else if (f.on === 'steer') {
        thumb = true;
        if (this.steering === 'buttons') {
          state.steer = f.x < this.steerMidX ? 1 : -1;
        } else {
          const { centre, steer } = slideSteer(f.x, this.middle);
          this.middle = centre;
          state.steer = steer;
          state.analog = true;
          nodes.steer.style.setProperty('--y', `${f.y}px`);
        }
      } else {
        // The thumb may roll from one button to the other without lifting
        if (Math.abs(f.x - this.gasMidX) < Math.abs(f.x - this.brakeMidX)) state.gas = 1;
        else state.brake = 1;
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
    const hbOn = state.handbrake > 0;
    if (hbOn !== this.lastHbOn) { this.lastHbOn = hbOn; nodes.handbrake.classList.toggle('on', hbOn); }
    const nitroOn = state.nitro > 0;
    if (nitroOn !== this.lastNitroOn) { this.lastNitroOn = nitroOn; nodes.nitro.classList.toggle('on', nitroOn); }
    const upOn = state.ascend > 0;
    if (upOn !== this.lastUpOn) { this.lastUpOn = upOn; nodes.up?.classList.toggle('on', upOn); }
    const dnOn = state.descend > 0;
    if (dnOn !== this.lastDnOn) { this.lastDnOn = dnOn; nodes.dn?.classList.toggle('on', dnOn); }
    const way = state.steer > 0 ? 'left' : state.steer < 0 ? 'right' : '';
    if (way !== this.lastWay) { this.lastWay = way; nodes.steer.dataset.way = way; }
    if (thumb !== this.lastThumb) { this.lastThumb = thumb; nodes.steer.classList.toggle('held', thumb); }
    if (this.middle !== this.lastMiddle) { this.lastMiddle = this.middle; nodes.steer.style.setProperty('--x', `${this.middle}px`); }
    const turn = Math.round(-Math.sign(state.steer) * Math.abs(state.steer) ** (1 / 1.4) * 1000) / 1000;
    if (turn !== this.lastTurn) { this.lastTurn = turn; nodes.steer.style.setProperty('--turn', String(turn)); }
  }
}
