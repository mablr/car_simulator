import { AutoShifter } from './physics/automatic';
import type { Controls, Vehicle } from './physics/vehicle';
import { clamp } from './physics/util';
import type { Touch } from './ui/touch';

const approach = (v: number, target: number, step: number) => v + clamp(target - v, -step, step);

/** Turns keyboard, gamepad or touch into pedals, steering and gear requests. */
export class Driver {
  readonly controls: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
  automatic = true;
  private readonly keys = new Set<string>();
  private readonly auto = new AutoShifter();
  private padButtons: boolean[] = [];
  private stopped = 0;

  constructor(private readonly car: Vehicle, private readonly touch: Touch, onKey: (code: string) => void) {
    touch.onShift = (step) => this.shift(step);
    addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLInputElement && e.code !== 'Escape') return;
      // Leave Space to a button that was reached with Tab
      if (e.code === 'Space' && e.target instanceof HTMLButtonElement) return;
      if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'KeyE') this.shift(1);
      if (e.code === 'KeyQ') this.shift(-1);
      onKey(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  shift(step: number) {
    this.car.drivetrain.shiftTo(this.car.drivetrain.targetGear + step);
  }

  update(dt: number) {
    const { car, controls: c } = this;
    const down = (code: string) => this.keys.has(code);
    const pad = [...(navigator.getGamepads?.() ?? [])].find((p) => p?.connected && p.mapping === 'standard');

    let gas = down('ArrowUp') ? 1 : 0;
    let brake = down('ArrowDown') ? 1 : 0;
    let handbrake = down('Space') ? 1 : 0;
    const keySteer = (down('ArrowLeft') ? 1 : 0) - (down('ArrowRight') ? 1 : 0);
    let steer = keySteer;
    let analog = false;
    if (pad) {
      const axis = Math.abs(pad.axes[0]) > 0.08 ? pad.axes[0] : 0;
      gas = Math.max(gas, pad.buttons[7].value);
      brake = Math.max(brake, pad.buttons[6].value);
      handbrake = Math.max(handbrake, pad.buttons[0].value);
      if (axis && !keySteer) {
        steer = -Math.sign(axis) * Math.abs(axis) ** 1.6;
        analog = true;
      }
      const pressed = pad.buttons.map((b) => b.pressed);
      if (pressed[5] && !this.padButtons[5]) this.shift(1);
      if (pressed[4] && !this.padButtons[4]) this.shift(-1);
      this.padButtons = pressed;
    }

    const { state: finger } = this.touch;
    gas = Math.max(gas, finger.gas);
    brake = Math.max(brake, finger.brake);
    handbrake = Math.max(handbrake, finger.handbrake);
    if (!steer) ({ steer, analog } = finger);

    // In automatic, holding brake at a standstill selects reverse and swaps the pedals.
    if (this.automatic) {
      const d = car.drivetrain;
      const wantsOther = d.targetGear < 0 ? gas > 0.1 && brake < 0.1 : brake > 0.1 && gas < 0.1;
      this.stopped = Math.abs(car.forwardSpeed) < 0.4 && wantsOther ? this.stopped + dt : 0;
      if (this.stopped > 0.25) {
        d.shiftTo(d.targetGear < 0 ? 1 : -1);
        this.stopped = 0;
      }
      if (d.targetGear < 0) [gas, brake] = [brake, gas];
    }

    // A foot takes a moment to travel; releasing is quicker.
    c.throttle = approach(c.throttle, gas, (gas > c.throttle ? 4 : 8) * dt);
    c.brake = approach(c.brake, brake, (brake > c.brake ? 5 : 10) * dt);
    c.handbrake = approach(c.handbrake, handbrake, 10 * dt);
    this.steer(steer, analog, dt);
    if (this.automatic) this.auto.update(car, c.throttle, c.brake, dt);
  }

  /**
   * Full lock at speed would just scrub the front tyres, so scale the request to the
   * angle that reaches peak front grip, and lean into the slide the way a caster-driven
   * steering wheel does on its own.
   */
  private steer(input: number, analog: boolean, dt: number) {
    const { car, controls } = this;
    const { front, rear, steering } = car.spec;
    const local = car.velocity.clone().applyQuaternion(car.orientation.clone().invert());
    const v = Math.max(local.z, 0);
    const wheelbase = front.z - rear.z;
    const limit = Math.min(steering.maxAngle, Math.atan((wheelbase * 9.5) / Math.max(v * v, 1)) + front.tire.peakSlipY * 1.05);
    const slide = v > 5 ? clamp(Math.atan2(local.x, local.z), -0.5, 0.5) : 0;
    const target = clamp((input * limit + slide * 0.75) / steering.maxAngle, -1, 1);
    const returning = Math.abs(target) < Math.abs(controls.steer) || target * controls.steer < 0;
    const rate = (analog ? 5 : returning ? 3.2 : 2) / (1 + v * 0.018);
    controls.steer = approach(controls.steer, target, rate * dt);
  }
}
