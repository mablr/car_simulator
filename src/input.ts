import { Quaternion, Vector3 } from 'three';
import { AutoShifter } from './physics/automatic';
import type { Controls, Vehicle } from './physics/vehicle';
import { AIR_DENSITY, clamp, smoothstep } from './physics/util';
import type { Touch } from './ui/touch';

const approach = (v: number, target: number, step: number) => v + clamp(target - v, -step, step);

/** Optional live input stream from a paired phone steering wheel. */
export interface RemoteWheel {
  readonly steer: number;
  readonly gas: number;
  readonly brake: number;
  readonly handbrake: number;
  readonly active: boolean;
}

/** Turns keyboard, gamepad, remote phone wheel or touch into pedals, steering and gear requests. */
export class Driver {
  readonly controls: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
  automatic = true;
  remote?: RemoteWheel;
  private readonly keys = new Set<string>();
  private readonly auto = new AutoShifter();
  private padShiftUp = false;
  private padShiftDown = false;
  private stopped = 0;
  private readonly localVel = new Vector3();
  private readonly invQuat = new Quaternion();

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

    let gas = keys.has('ArrowUp') ? 1 : 0;
    let brake = keys.has('ArrowDown') ? 1 : 0;
    let handbrake = keys.has('Space') ? 1 : 0;
    const keySteer = (keys.has('ArrowLeft') ? 1 : 0) - (keys.has('ArrowRight') ? 1 : 0);
    let steer = keySteer;
    let analog = false;
    if (pad) {
      const axis = Math.abs(pad.axes[0]) > 0.08 ? pad.axes[0] : 0;
      const buttons = pad.buttons;
      gas = Math.max(gas, buttons[7].value);
      brake = Math.max(brake, buttons[6].value);
      handbrake = Math.max(handbrake, buttons[0].value);
      if (axis && !keySteer) {
        steer = -Math.sign(axis) * Math.abs(axis) ** 1.6;
        analog = true;
      }
      const up = buttons[5].pressed;
      const down = buttons[4].pressed;
      if (up && !this.padShiftUp) this.shift(1);
      if (down && !this.padShiftDown) this.shift(-1);
      this.padShiftUp = up;
      this.padShiftDown = down;
    }

    const { state: finger } = this.touch;
    gas = Math.max(gas, clamp(finger.gas, 0, 1));
    brake = Math.max(brake, clamp(finger.brake, 0, 1));
    handbrake = Math.max(handbrake, clamp(finger.handbrake, 0, 1));
    if (!steer) {
      steer = finger.steer;
      analog = finger.analog;
    }

    let remoteSteer = false;
    const remote = this.remote;
    if (remote?.active) {
      gas = Math.max(gas, remote.gas);
      brake = Math.max(brake, remote.brake);
      handbrake = Math.max(handbrake, remote.handbrake);
      if (!keySteer && !steer) {
        steer = remote.steer;
        analog = true;
        remoteSteer = true;
      }
    }

    // In automatic, holding brake at a standstill selects reverse and swaps the pedals.
    if (this.automatic) {
      const d = car.drivetrain;
      const wantsOther = d.targetGear < 0 ? gas > 0.1 && brake < 0.1 : brake > 0.1 && gas < 0.1;
      this.stopped = Math.abs(car.forwardSpeed) < 0.4 && wantsOther ? this.stopped + dt : 0;
      if (this.stopped > 0.25) {
        d.shiftTo(d.targetGear < 0 ? 1 : -1);
        this.stopped = 0;
      }
      if (d.targetGear < 0) {
        const tmp = gas;
        gas = brake;
        brake = tmp;
      }
    }

    // A foot takes a moment to travel; releasing is quicker.
    // Remote wheel and progressive touch pedals are analog inputs, so track them crisply.
    const remotePedals = !!remote?.active;
    const touchPedals = !remotePedals && (!!this.touch.shown || finger.gas > 0 || finger.brake > 0) && !keys.has('ArrowUp') && !keys.has('ArrowDown');
    const throttleRate = remotePedals ? (gas > c.throttle ? 50 : 68) : touchPedals ? (gas > c.throttle ? 16 : 26) : (gas > c.throttle ? 4 : 8);
    const brakeRate = remotePedals ? (brake > c.brake ? 55 : 72) : touchPedals ? (brake > c.brake ? 18 : 28) : (brake > c.brake ? 5 : 10);
    const hbRate = remotePedals ? 65 : touchPedals ? 24 : 10;
    c.throttle = approach(c.throttle, gas, throttleRate * dt);
    c.brake = approach(c.brake, brake, brakeRate * dt);
    c.handbrake = approach(c.handbrake, handbrake, hbRate * dt);
    this.steer(steer, analog, remoteSteer, dt);
    if (this.automatic) this.auto.update(car, c.throttle, c.brake, dt);
  }

  /**
   * Full lock at speed would just scrub the front tyres, so scale the request to the
   * angle that reaches peak front grip, and lean into the slide the way a caster-driven
   * steering wheel does on its own.
   */
  private steer(input: number, analog: boolean, remoteSteer: boolean, dt: number) {
    const { car, controls } = this;
    const { front, rear, steering } = car.spec;
    const local = this.localVel.copy(car.velocity).applyQuaternion(this.invQuat.copy(car.orientation).invert());
    const offRoad = car.surfaceKind === 'dirt' || car.surfaceKind === 'grass';
    const awdDirt = offRoad && car.spec.drive === 'awd';
    const v = offRoad ? Math.hypot(local.x, Math.max(local.z, 0)) : Math.max(local.z, 0);
    const wheelbase = front.z - rear.z;
    const slipMargin = awdDirt ? 1.05 * 1.65 : offRoad ? 1.05 * 1.45 : 1.05;
    const downforceArea = -(car.spec.aero.liftAreaFront + car.spec.aero.liftAreaRear);
    const highAero = !offRoad && downforceArea > 0.8;
    let latG = awdDirt ? 6.2 : offRoad ? 7.0 : 9.5;
    if (highAero) {
      const staticLoad = car.spec.mass * 9.81;
      const downforce = 0.5 * AIR_DENSITY * downforceArea * v * v;
      const mu = 0.5 * (front.tire.muY + rear.tire.muY);
      latG = clamp(9.81 * mu * ((staticLoad + downforce) / staticLoad), 12, 46);
    }
    // A soaked road bends the car less, and a wheel turned for a dry one would only scrub. The numbers off the road are its own already.
    if (!offRoad) latG *= Math.min(1, car.footing);
    const limit = Math.min(steering.maxAngle, Math.atan((wheelbase * latG) / Math.max(v * v, 1)) + front.tire.peakSlipY * slipMargin);
    const slideCap = awdDirt ? 0.78 : offRoad ? 0.62 : 0.5;
    const slide = offRoad
      ? smoothstep(2.5, 6, v) * clamp(Math.atan2(local.x, Math.max(local.z, 0.5)), -slideCap, slideCap)
      : v > 5
        ? clamp(Math.atan2(local.x, local.z), -slideCap, slideCap)
        : 0;
    const counterGain = awdDirt ? 0.92 : offRoad ? 0.75 + 0.12 : 0.75;
    const target = clamp((input * limit + slide * counterGain) / steering.maxAngle, -1, 1);
    if (remoteSteer) {
      const rate = 60 / (1 + v * 0.0015);
      controls.steer += (target - controls.steer) * (1 - Math.exp(-rate * dt));
      if (Math.abs(target - controls.steer) < 1e-4) controls.steer = target;
    } else {
      const returning = Math.abs(target) < Math.abs(controls.steer) || target * controls.steer < 0;
      const baseRate = highAero
        ? (analog ? 7.5 : returning ? 5.2 : 3.4)
        : awdDirt
          ? (analog ? 5.2 : returning ? 4.0 : 2.35)
          : offRoad
            ? (analog ? 5 : returning ? 3.6 : 1.85)
            : analog
              ? 5
              : returning
                ? 3.2
                : 2;
      const rate = baseRate / (1 + v * (highAero ? 0.011 : 0.018));
      controls.steer = approach(controls.steer, target, rate * dt);
    }
  }
}
