import { Quaternion, Vector3 } from 'three';
import { AutoShifter } from './physics/automatic';
import type { Controls, Vehicle } from './physics/vehicle';
import { clamp, smoothstep } from './physics/util';
import type { Touch } from './ui/touch';

const approach = (v: number, target: number, step: number) => v + clamp(target - v, -step, step);

/** Turns keyboard, gamepad or touch into pedals, steering, nitro, flight and gear requests. */
export class Driver {
  readonly controls: Controls = {
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: 0,
    nitro: 0,
    ascend: 0,
    descend: 0,
  };
  automatic = true;
  /** Clickable HUD / touch hold-to-climb flag for VTOL Flight Mode */
  uiAscend = false;
  /** Clickable HUD / touch hold-to-descend flag for VTOL Flight Mode */
  uiDescend = false;
  /** Optional callbacks invoked whenever flight mode toggles or a 360° sideflip triggers */
  onFlightToggle?: (flying: boolean) => void;
  onSideflip?: (dir: number) => void;
  private car: Vehicle;
  private readonly keys = new Set<string>();
  private readonly auto = new AutoShifter();
  private padShiftUp = false;
  private padShiftDown = false;
  private stopped = 0;
  private readonly localVel = new Vector3();
  private readonly invQuat = new Quaternion();

  constructor(car: Vehicle, private readonly touch: Touch, onKey: (code: string) => void) {
    this.car = car;
    touch.onShift = (step) => this.shift(step);
    addEventListener('keydown', (e) => {
      const isCtrlKey = e.code === 'ControlLeft' || e.code === 'ControlRight';
      if (e.metaKey || e.altKey) return;
      // Allow ControlLeft / ControlRight itself (flight descend!) and flight Arrow/Space combos while blocking Ctrl+W/R/C shortcuts.
      if (e.ctrlKey && !isCtrlKey && !(this.car.flying && (e.code.startsWith('Arrow') || e.code === 'Space'))) {
        return;
      }
      const target = e.target;
      const isFormField =
        (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement) ||
        (typeof HTMLTextAreaElement !== 'undefined' && target instanceof HTMLTextAreaElement) ||
        (typeof HTMLSelectElement !== 'undefined' && target instanceof HTMLSelectElement) ||
        (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement && target.isContentEditable);
      if (isFormField && e.code !== 'Escape') return;
      // Never let a focused HUD button hijack Space (Handbrake / Flight Ascend!) while keeping Enter for keyboard a11y.
      if (e.code === 'Space' && !isFormField) {
        e.preventDefault();
        if (typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) {
          const tag = target.tagName;
          if (tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A') target.blur();
        }
      } else if (e.code.startsWith('Arrow')) {
        e.preventDefault();
      }
      if (e.repeat) return;
      this.keys.add(e.code);
      if (isCtrlKey) return;
      if (e.code === 'KeyF') {
        this.toggleFlight();
      } else if (e.code === 'KeyX') {
        this.triggerSideflip();
      }
      if (e.code === 'BracketRight' || (!this.automatic && !this.car.flying && e.code === 'KeyE')) this.shift(1);
      if (e.code === 'BracketLeft' || (!this.automatic && !this.car.flying && e.code === 'KeyQ')) this.shift(-1);
      onKey(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => {
      this.keys.clear();
      this.uiAscend = false;
      this.uiDescend = false;
    });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          this.keys.clear();
          this.uiAscend = false;
          this.uiDescend = false;
        }
      });
    }
  }

  /** Reset transient auto-shifter, reverse-hold & UI flight hold state after teleports or restarts. */
  reset() {
    this.stopped = 0;
    this.auto.reset();
    this.controls.steer = 0;
    this.controls.ascend = 0;
    this.controls.descend = 0;
    this.uiAscend = false;
    this.uiDescend = false;
  }

  /** Swap the active vehicle cleanly at runtime (zero reload). */
  setCar(car: Vehicle) {
    this.car = car;
    this.reset();
  }

  shift(step: number) {
    this.car.drivetrain.shiftTo(this.car.drivetrain.targetGear + step);
  }

  /** Toggle VTOL Hover/Flight Mode on the active vehicle (AZERTY/QWERTY KeyF or HUD FLY button). */
  toggleFlight(): boolean {
    const wasFlying = this.car.flying;
    const nowFlying = this.car.toggleFlight();
    if (nowFlying !== wasFlying) this.onFlightToggle?.(nowFlying);
    return nowFlying;
  }

  /** Trigger a 360° barrel-roll sideflip on the active vehicle (KeyX or HUD SIDEFLIP button). */
  triggerSideflip(dir?: number): boolean {
    let chosen = dir;
    if (chosen === undefined || chosen === 0) {
      const keySteer =
        (this.keys.has('ArrowLeft') || this.keys.has('KeyA') ? 1 : 0) -
        (this.keys.has('ArrowRight') || this.keys.has('KeyD') ? 1 : 0);
      if (keySteer !== 0) chosen = keySteer;
      else if (this.controls.steer > 0.1) chosen = 1;
      else if (this.controls.steer < -0.1) chosen = -1;
      else chosen = 1;
    }
    const ok = this.car.triggerSideflip(chosen);
    if (ok) this.onSideflip?.(this.car.sideflipDir);
    return ok;
  }

  update(dt: number) {
    const { car, controls: c, keys } = this;
    let pad: Gamepad | null = null;
    const pads = navigator.getGamepads?.();
    if (pads) {
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i];
        if (p && p.connected && p.mapping === 'standard') {
          pad = p;
          break;
        }
      }
    }

    // Physical KeyW/KeyS/KeyA/KeyD work natively on QWERTY (WASD) AND AZERTY (ZQSD) alongside Arrow keys.
    const flying = car.flying;
    let gas = keys.has('ArrowUp') || keys.has('KeyW') ? 1 : 0;
    let brake = keys.has('ArrowDown') || keys.has('KeyS') ? 1 : 0;
    let handbrake = !flying && keys.has('Space') ? 1 : 0;
    let ascend = flying && (keys.has('Space') || keys.has('KeyE') || this.uiAscend) ? 1 : 0;
    let descend =
      flying && (keys.has('ControlLeft') || keys.has('ControlRight') || keys.has('KeyB') || this.uiDescend) ? 1 : 0;
    let nitro = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 1 : 0;
    const keySteer =
      (keys.has('ArrowLeft') || keys.has('KeyA') ? 1 : 0) -
      (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0);
    let steer = keySteer;
    let analog = false;
    if (pad) {
      const axis = Math.abs(pad.axes[0]) > 0.08 ? pad.axes[0] : 0;
      const buttons = pad.buttons;
      gas = Math.max(gas, buttons[7]?.value ?? 0);
      brake = Math.max(brake, buttons[6]?.value ?? 0);
      if (flying) {
        ascend = Math.max(ascend, buttons[0]?.value ?? 0);
        descend = Math.max(descend, buttons[2]?.value ?? 0);
      } else {
        handbrake = Math.max(handbrake, buttons[0]?.value ?? 0);
      }
      nitro = Math.max(nitro, buttons[1]?.value ?? 0);
      if (axis && !keySteer) {
        steer = -Math.sign(axis) * Math.abs(axis) ** 1.6;
        analog = true;
      }
      const up = buttons[5]?.pressed ?? false;
      const down = buttons[4]?.pressed ?? false;
      if (up && !this.padShiftUp) this.shift(1);
      if (down && !this.padShiftDown) this.shift(-1);
      this.padShiftUp = up;
      this.padShiftDown = down;
    }

    const finger = this.touch.state as Touch['state'] & {
      boost?: number;
      nitro?: number;
      ascend?: number;
      descend?: number;
    };
    gas = Math.max(gas, finger.gas);
    brake = Math.max(brake, finger.brake);
    if (flying) {
      ascend = Math.max(ascend, finger.ascend ?? 0);
      descend = Math.max(descend, finger.descend ?? 0);
    } else {
      handbrake = Math.max(handbrake, finger.handbrake);
    }
    const touchBoost = finger.boost ?? finger.nitro ?? 0;
    if (touchBoost > nitro) nitro = touchBoost;
    if (!steer) {
      steer = finger.steer;
      analog = finger.analog;
    }

    // In automatic on wheels, holding brake at a standstill selects reverse and swaps the pedals.
    if (this.automatic && !flying) {
      const d = car.drivetrain;
      const wantsOther = d.targetGear < 0 ? gas > 0.1 && brake < 0.1 : brake > 0.1 && gas < 0.1;
      this.stopped = Math.abs(car.forwardSpeed) < 0.7 && wantsOther ? this.stopped + dt : 0;
      if (this.stopped > 0.14) {
        d.shiftTo(d.targetGear < 0 ? 1 : -1);
        this.stopped = 0;
      }
      if (d.targetGear < 0) {
        const tmp = gas;
        gas = brake;
        brake = tmp;
      }
    }

    // Crisp, immediate pedal & flight thruster feel; releasing is even quicker.
    c.throttle = approach(c.throttle, gas, (gas > c.throttle ? 8 : 14) * dt);
    c.brake = approach(c.brake, brake, (brake > c.brake ? 10 : 16) * dt);
    c.handbrake = flying ? 0 : approach(c.handbrake, handbrake, (handbrake > c.handbrake ? 14 : 18) * dt);
    const curNitro = c.nitro ?? 0;
    c.nitro = approach(curNitro, nitro, (nitro > curNitro ? 16 : 20) * dt);
    const curAsc = c.ascend ?? 0;
    const curDesc = c.descend ?? 0;
    c.ascend = approach(curAsc, ascend, (ascend > curAsc ? 14 : 18) * dt);
    c.descend = approach(curDesc, descend, (descend > curDesc ? 14 : 18) * dt);
    this.steer(steer, analog, dt);
    if (this.automatic && !flying) this.auto.update(car, c.throttle, c.brake, dt);
  }

  /**
   * Snappy progressive steering with speed-scaled peak-grip authority and gentle
   * mode-aware countersteer assist on the road, and direct crisp aerial authority in Flight Mode.
   */
  private steer(input: number, analog: boolean, dt: number) {
    const { car, controls } = this;
    if (car.flying) {
      const target = clamp(input, -1, 1);
      const returning = Math.abs(target) < Math.abs(controls.steer) || target * controls.steer < 0;
      const rate = analog ? 12 : returning ? 10 : 7.5;
      controls.steer = approach(controls.steer, target, rate * dt);
      return;
    }
    const { front, rear, steering } = car.spec;
    const local = this.localVel.copy(car.velocity).applyQuaternion(this.invQuat.copy(car.orientation).invert());
    const v = Math.max(local.z, 0);
    const wheelbase = front.z - rear.z;
    const mode = car.driveMode;
    const onDirt = car.surfaceKind === 'dirt';
    const latG = mode === 'drift' ? 12.0 : 10.8;
    const baseSlipMargin = mode === 'drift' ? 1.45 : 1.12;
    const slipMargin = onDirt ? baseSlipMargin * 1.45 : baseSlipMargin;
    const limit = Math.min(steering.maxAngle, Math.atan((wheelbase * latG) / Math.max(v * v, 1)) + front.tire.peakSlipY * slipMargin);
    const slideBlend = smoothstep(3, 9, v);
    const slide = slideBlend > 0 ? clamp(Math.atan2(local.x, Math.max(local.z, 1)), -0.65, 0.65) * slideBlend : 0;
    const baseCounter = mode === 'drift' ? 0.48 : mode === 'pro' ? 0.14 : 0.32;
    const counterGain = onDirt ? Math.min(baseCounter + 0.12, 0.58) : baseCounter;
    const target = clamp((input * limit + slide * counterGain) / steering.maxAngle, -1, 1);
    const returning = Math.abs(target) < Math.abs(controls.steer) || target * controls.steer < 0;
    const baseRate = onDirt ? (analog ? 9.5 : returning ? 8.2 : 3.9) : analog ? 10 : returning ? 7.6 : 4.6;
    const rate = baseRate / (1 + v * 0.008);
    controls.steer = approach(controls.steer, target, rate * dt);
  }
}
