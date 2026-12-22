import type { TireSpec } from './carSpec';
import { clamp, smoothstep } from './util';

/**
 * Combined-slip tyre based on Pacejka's Magic Formula with load sensitivity,
 * camber thrust, relaxation length and self-aligning torque.
 *
 * Longitudinal and lateral slip are normalised by their own peak, combined into one
 * number `rho`, and share a single friction budget: braking while cornering costs grip.
 */
export class Tire {
  /** Relaxed slip states (what the carcass has built up so far) */
  slipX = 0;
  slipY = 0;
  /** 1 = at the grip peak, above 1 = sliding */
  rho = 0;
  fx = 0;
  fy = 0;
  aligningTorque = 0;
  /** Speed of the rubber across the road, m/s (skid marks, sound) */
  slideSpeed = 0;

  private readonly bigB: number;

  constructor(readonly spec: TireSpec) {
    // Choose B so that the curve peaks exactly at rho = 1.
    this.bigB = Math.tan(Math.PI / (2 * spec.shape));
  }

  /**
   * @param load   vertical load, N
   * @param vx,vy  hub velocity along / across the wheel, m/s
   * @param omega  wheel spin, rad/s
   * @param camber wheel inclination relative to the road, positive leaning right
   * @param grip   surface friction multiplier
   */
  update(load: number, vx: number, vy: number, omega: number, camber: number, grip: number, dt: number) {
    const s = this.spec;
    if (load <= 0) {
      this.slipX = this.slipY = this.rho = this.fx = this.fy = 0;
      this.aligningTorque = this.slideSpeed = 0;
      return;
    }

    const rolling = omega * s.radius;
    const slideX = rolling - vx;
    const vRef = Math.max(Math.hypot(vx, vy), Math.abs(rolling), 0.1);

    // First-order lag over distance travelled.
    this.slipX += (slideX / vRef - this.slipX) * (1 - Math.exp((-vRef * dt) / s.relaxationX));
    this.slipY += (vy / vRef - this.slipY) * (1 - Math.exp((-vRef * dt) / s.relaxationY));

    // Near standstill the slip state acts as a carcass spring. It cannot wind up past
    // the point where the contact patch lets go, and it needs some damping.
    const slow = 1 - smoothstep(0.5, 4, vRef);
    if (slow > 0) {
      const wound = Math.hypot(this.slipX / s.peakSlipX, this.slipY / s.peakSlipY);
      const limit = 1 + (1 - slow) * 20;
      if (wound > limit) {
        this.slipX *= limit / wound;
        this.slipY *= limit / wound;
      }
    }
    const damping = 0.025 * slow;
    const sx = this.slipX + (damping * slideX) / s.relaxationX;
    const sy = this.slipY + (damping * vy) / s.relaxationY + 0.08 * camber;

    const overload = load / s.nominalLoad - 1;
    const peakGrowth = 1 + 0.15 * clamp(overload, -0.8, 2);
    const nx = sx / (s.peakSlipX * peakGrowth);
    const ny = sy / (s.peakSlipY * peakGrowth);
    const rho = Math.hypot(nx, ny);

    const sensitivity = clamp(1 - s.loadSensitivity * overload, 0.5, 1.2);
    const camberLoss = 1 - 1.2 * camber * camber;
    const budget = grip * load * sensitivity * camberLoss * Math.sin(s.shape * Math.atan(this.bigB * rho));
    const inv = rho > 1e-9 ? 1 / rho : 0;

    this.rho = rho;
    this.fx = s.muX * budget * nx * inv;
    this.fy = -s.muY * budget * ny * inv;
    // The trail collapses as the patch starts to slide: the steering goes light.
    this.aligningTorque = -s.pneumaticTrail * Math.max(0, 1 - rho) * this.fy;
    this.slideSpeed = Math.hypot(slideX, vy);
  }
}
