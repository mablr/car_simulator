import type { BrakeSpec, CarSpec } from './carSpec';
import type { Tire } from './tire';
import { clamp, smoothstep } from './util';

/**
 * Temperature of the four brake discs, and what it does to them.
 *
 * All the work a brake does turns into heat in the disc: C dT/dt = |torque x wheel speed| - what the air and the
 * glow carry off (Limpert, Brake Design and Safety, ch. 3). Pads hold their friction inside a window: steel on road
 * pads fades when hot, carbon on carbon bites poorly when cold.
 */
const AMBIENT = 25;
const KELVIN = 273;
const STEFAN = 5.67e-8;
const EMISSIVITY = 0.8;
/** Of the heat leaving a disc, what goes through the hub into rim and tyre */
const INTO_TYRE = 0.02;

/** Friction of the pads as a share of their best */
export function bite(spec: BrakeSpec, t: number) {
  const [cold, warm, hot, faded] = spec.window;
  return (spec.coldBite + (1 - spec.coldBite) * smoothstep(cold, warm, t)) * (1 - spec.fade * smoothstep(hot, faded, t));
}

export class Brakes {
  /** °C */
  readonly temperature = new Float64Array(4);
  /** Friction of the pads, 1 = best */
  readonly bite = new Float64Array(4).fill(1);
  /** How brightly each disc glows, 0..1: nothing below the Draper point, 525 °C */
  readonly glow = new Float64Array(4);
  /** Smoke off the pads, 0..1, once their resin burns. Carbon has none and only gives off a little dust. */
  readonly smoke = new Float64Array(4);
  /** Heat going into each disc, W */
  readonly power = new Float64Array(4);

  constructor(private readonly spec: CarSpec) {
    this.reset();
  }

  private of(i: number) {
    return (i < 2 ? this.spec.front : this.spec.rear).brake;
  }

  reset() {
    for (let i = 0; i < 4; i++) {
      this.temperature[i] = this.of(i).start;
      this.power[i] = this.glow[i] = this.smoke[i] = 0;
      this.bite[i] = bite(this.of(i), this.temperature[i]);
    }
  }

  /**
   * @param torque friction torque on each disc, Nm
   * @param speeds wheel speeds, rad/s
   * @param pack   [0] = speed of the car through the air, m/s, [1] = dt, [2] = how wet the road is, 0..1
   */
  update(torque: ArrayLike<number>, speeds: ArrayLike<number>, tires: readonly Tire[], pack: Float64Array) {
    const speed = pack[0];
    const dt = pack[1];
    const spray = pack[2];
    for (let i = 0; i < 4; i++) {
      const s = this.of(i);
      const t = this.temperature[i];
      const power = Math.abs(torque[i] * speeds[i]);
      const k = t + KELVIN, a = AMBIENT + KELVIN;
      const glowLoss = STEFAN * EMISSIVITY * s.area * (k * k * k * k - a * a * a * a);
      const airLoss = (s.airStill + s.airFlow * speed) * (1 + 0.6 * spray) * (t - AMBIENT);
      this.temperature[i] = Math.max(t + ((power - glowLoss - airLoss) * dt) / s.heat, AMBIENT);
      this.power[i] = power;
      this.bite[i] = bite(s, t);
      this.glow[i] = clamp((t - 525) / 475, 0, 1);
      this.smoke[i] = s.carbon ? 0 : smoothstep(s.window[2], s.window[3], t);
      tires[i].warm((glowLoss + airLoss) * INTO_TYRE * dt);
    }
  }
}
