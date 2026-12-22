import type { TireSpec } from './carSpec';
import { clamp, smoothstep } from './util';

/**
 * Combined-slip tyre based on Pacejka's Magic Formula with load sensitivity,
 * camber thrust, relaxation length and self-aligning torque.
 *
 * Longitudinal and lateral slip are normalised by their own peak, combined into one
 * number `rho`, and share a single friction budget: braking while cornering costs grip.
 *
 * Two temperatures, as in the thermal models used in racing, only with fewer layers: the
 * tread surface heats up in seconds and sets most of the grip, the carcass below follows
 * slowly. Sliding turns grip into heat, and heat into wear.
 */
const AMBIENT = 30; // °C, air and road on a sunny day
/** Heat to warm each layer by one degree, J/K, and what flows between them, W/K */
const SURFACE_HEAT = 2600;
const CORE_HEAT = 14000;
const CONDUCTION = 65;
/** The road takes the other half of the friction heat */
const HEAT_SHARE = 0.5;
/** Sliding work a tread survives, J. Real ones last longer; this keeps it within a long session of drifting. */
const TREAD_LIFE = 6.4e6;

export class Tire {
  /** Tread surface and carcass, °C */
  surface = AMBIENT;
  core = AMBIENT;
  /** 0 = new, 1 = through to the cords */
  wear = 0;
  /** 0 = pumped up, 1 = no air: it folds over instead of holding its line */
  flat = 0;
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

  /** Rolling radius, less without air */
  radius: number;

  constructor(readonly spec: TireSpec) {
    this.radius = spec.radius;
    // Choose B so that the curve peaks exactly at rho = 1.
    this.bigB = Math.tan(Math.PI / (2 * spec.shape));
  }

  /** Fit a new one */
  renew() {
    this.wear = this.flat = 0;
    this.cool();
  }

  cool() {
    this.surface = this.core = AMBIENT;
  }

  /** Rubber grips better once warm, and goes greasy when overheated. */
  get warmth() {
    const t = 0.75 * this.surface + 0.25 * this.core;
    return 1 + 0.1 * smoothstep(AMBIENT, 80, t) - 0.35 * smoothstep(115, 230, t);
  }

  /**
   * @param speed    of the hub, m/s
   * @param rolling  power lost to flexing, W
   * @param abrasion how rough the ground is on the tread, 1 = asphalt
   */
  heat(speed: number, rolling: number, abrasion: number, dt: number) {
    const friction = Math.hypot(this.fx, this.fy) * this.slideSpeed;
    const inward = CONDUCTION * (this.surface - this.core);
    const cooling = (8 + 1.6 * speed) * (this.surface - AMBIENT);
    this.surface += ((HEAT_SHARE * friction - inward - cooling) * dt) / SURFACE_HEAT;
    this.core += ((inward + rolling - 6 * (this.core - AMBIENT)) * dt) / CORE_HEAT;
    // Within its grip a tyre hardly wears. A slide scrubs it, and hot rubber tears off faster.
    const scrub = friction * smoothstep(0.9, 1.6, this.rho) * (1 + 1.5 * smoothstep(110, 200, this.surface));
    this.wear = Math.min(1, this.wear + (scrub * abrasion * dt) / TREAD_LIFE);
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

    const rolling = omega * this.radius;
    const slideX = rolling - vx;
    const vRef = Math.max(Math.hypot(vx, vy), Math.abs(rolling), 0.1);

    // Without air the sidewalls fold: it takes twice the slip to build up force
    const soft = 1 + this.flat;
    const peakX = s.peakSlipX * soft;
    const peakY = s.peakSlipY * soft;

    // First-order lag over distance travelled.
    this.slipX += (slideX / vRef - this.slipX) * (1 - Math.exp((-vRef * dt) / s.relaxationX));
    this.slipY += (vy / vRef - this.slipY) * (1 - Math.exp((-vRef * dt) / s.relaxationY));

    // Near standstill the slip state acts as a carcass spring. It cannot wind up past
    // the point where the contact patch lets go, and it needs some damping.
    const slow = 1 - smoothstep(0.5, 4, vRef);
    if (slow > 0) {
      const wound = Math.hypot(this.slipX / peakX, this.slipY / peakY);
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
    const nx = sx / (peakX * peakGrowth);
    const ny = sy / (peakY * peakGrowth);
    const rho = Math.hypot(nx, ny);

    const sensitivity = clamp(1 - s.loadSensitivity * overload, 0.5, 1.2);
    const camberLoss = 1 - 1.2 * camber * camber;
    const worn = 1 - 0.12 * smoothstep(0.6, 1, this.wear);
    const budget = grip * this.warmth * worn * load * sensitivity * camberLoss * Math.sin(s.shape * Math.atan(this.bigB * rho));
    const inv = rho > 1e-9 ? 1 / rho : 0;

    this.rho = rho;
    this.fx = s.muX * budget * nx * inv;
    this.fy = -s.muY * budget * ny * inv;
    // The trail collapses as the patch starts to slide: the steering goes light.
    this.aligningTorque = -s.pneumaticTrail * Math.max(0, 1 - rho) * this.fy;
    this.slideSpeed = Math.hypot(slideX, vy);
  }
}
