import { clamp } from '../physics/util';

export const STEERING = { slide: 'Slide', buttons: 'Buttons', tilt: 'Tilt' } as const;
export type Steering = keyof typeof STEERING;

export const HINTS: Record<Steering, string> = {
  slide: 'Slide your left thumb to steer. Pedals are on the right.',
  buttons: 'Steer with the arrows on the left. Pedals are on the right.',
  tilt: 'Turn the device like a steering wheel. Brake left, accelerate right.',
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
  on: 'steer' | 'pedals' | 'handbrake';
  x: number;
  y: number;
}

/** On-screen controls. They appear with the first touch and make way for a keyboard. */
export class Touch {
  readonly state = { gas: 0, brake: 0, handbrake: 0, steer: 0, analog: false };
  steering: Steering = 'slide';
  shown = false;
  onShift = (_step: number) => {};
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

  constructor() {
    const arrow = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
    this.root.id = 'touch';
    this.root.innerHTML = `
      <div id="t-steer" data-on="steer"><div class="slide"><i></i></div><b class="left">${arrow('m15 5-7 7 7 7')}</b><b class="right">${arrow('m9 5 7 7-7 7')}</b></div>
      <div id="t-gears"><b data-shift="-1">−</b><b data-shift="1">+</b></div>
      <b id="t-handbrake" data-on="handbrake">Hand&shy;brake</b>
      <b id="t-brake" data-on="pedals"><span>Brake</span></b>
      <b id="t-gas" data-on="pedals"><span>Gas</span></b>`;
    document.getElementById('hud')!.before(this.root);
    for (const n of this.root.querySelectorAll<HTMLElement>('[id]')) this.nodes[n.id.slice(2)] = n;

    this.root.addEventListener('pointerdown', (e) => {
      const n = (e.target as Element).closest<HTMLElement>('[data-on], [data-shift]');
      if (!n) return;
      if (n.dataset.shift) return this.onShift(Number(n.dataset.shift));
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
      return this.giveUp('Tilt needs access to motion. Steering by sliding instead');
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
      if (!this.sensed) this.giveUp('This device does not report tilt. Steering by sliding instead');
    }, 1500);
  }

  private giveUp(text: string) {
    if (this.steering !== 'tilt') return;
    this.choose('slide');
    this.onProblem(text);
  }

  release() {
    this.fingers.clear();
    this.read();
  }

  private read() {
    const { state, nodes } = this;
    Object.assign(state, { gas: 0, brake: 0, handbrake: 0, steer: 0, analog: false });
    let thumb = false;
    for (const f of this.fingers.values()) {
      if (f.on === 'handbrake') state.handbrake = 1;
      else if (f.on === 'steer') {
        thumb = true;
        if (this.steering === 'buttons') {
          const box = nodes.steer.getBoundingClientRect();
          state.steer = f.x < box.left + box.width / 2 ? 1 : -1;
        } else {
          const { centre, steer } = slideSteer(f.x, this.middle);
          this.middle = centre;
          Object.assign(state, { steer, analog: true });
          nodes.steer.style.setProperty('--y', `${f.y}px`);
        }
      } else {
        // The thumb may roll from one pedal to the other. Low on a pedal is a light foot.
        const [gas, brake] = [nodes.gas, nodes.brake].map((n) => n.getBoundingClientRect());
        const onGas = Math.abs(f.x - gas.left - gas.width / 2) < Math.abs(f.x - brake.left - brake.width / 2);
        const box = onGas ? gas : brake;
        const press = clamp(0.3 + (1.4 * (box.bottom - f.y)) / box.height, 0.3, 1);
        if (onGas) state.gas = Math.max(state.gas, press);
        else state.brake = Math.max(state.brake, press);
      }
    }
    if (this.steering === 'tilt' && this.shown) Object.assign(state, { steer: this.tilted, analog: true });

    nodes.gas.style.setProperty('--press', String(state.gas));
    nodes.brake.style.setProperty('--press', String(state.brake));
    nodes.handbrake.classList.toggle('on', state.handbrake > 0);
    nodes.steer.dataset.way = state.steer > 0 ? 'left' : state.steer < 0 ? 'right' : '';
    nodes.steer.classList.toggle('held', thumb);
    nodes.steer.style.setProperty('--x', `${this.middle}px`);
    nodes.steer.style.setProperty('--turn', String(-Math.sign(state.steer) * Math.abs(state.steer) ** (1 / 1.4)));
  }
}
