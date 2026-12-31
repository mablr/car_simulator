import type { RubberSpec, TireSpec } from './carSpec';
import { SURFACE_DIRT } from './ground';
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
 * slowly. Sliding turns grip into heat, and heat into wear. Each compound has its own window.
 */
const AMBIENT = 30; // °C, air and road on a sunny day
/** Heat to warm each layer by one degree, J/K, and what flows between them, W/K */
const SURFACE_HEAT = 2600;
const CORE_HEAT = 14000;
const INV_SURFACE_HEAT = 1 / SURFACE_HEAT;
const INV_CORE_HEAT = 1 / CORE_HEAT;
const CONDUCTION = 65;
/** The road takes the other half of the friction heat */
const HEAT_SHARE = 0.5;
/** Sliding work a tread survives, J. Real ones last longer; this keeps it within a long session of drifting. */
const TREAD_LIFE = 6.4e6;
const INV_TREAD_LIFE = 1 / TREAD_LIFE;

/** Loose-gravel rally tire multipliers (applied only on `'dirt'` surface). */
const DIRT_PEAK_SLIP_X = 1.85;
const DIRT_PEAK_SLIP_Y = 2.25;
const DIRT_SHAPE_MULT = 0.72;
const DIRT_RELAX_MULT = 1.45;
const DIRT_PLOW_SLIP_THRESHOLD = 0.22;
const DIRT_PLOW_DRAG_GAIN = 8.0;
const DIRT_PLOW_FORCE_GAIN = 0.25;
const DIRT_DIG_IN_BOOST = 0.08;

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
  /** Its two parts, along (positive = driving) and across the wheel */
  gripX = 0;
  gripY = 0;
  fx = 0;
  /** Pure Pacejka longitudinal traction force before loose-gravel sidewall plowing drag */
  driveFx = 0;
  fy = 0;
  aligningTorque = 0;
  /** Speed of the rubber across the road, m/s (skid marks, sound) */
  slideSpeed = 0;
  /** Extra loose-gravel sidewall plowing rolling resistance multiplier on `'dirt'` */
  plowingDrag = 0;

  private readonly bigB: number;
  private readonly dirtShape: number;
  private readonly dirtB: number;
  private readonly invNominalLoad: number;
  private readonly invRelaxX: number;
  private readonly invRelaxY: number;
  private readonly dirtInvRelaxX: number;
  private readonly dirtInvRelaxY: number;

  /** Rolling radius, less without air */
  radius: number;
  /** What it is made of, how deep its grooves are, mm, and its grip next to the usual tyre: they change with the weather */
  rubber: RubberSpec;
  tread: number;
  private hold = 1;
  /** Fitted for rain */
  onRain = false;

  constructor(readonly spec: TireSpec) {
    this.radius = spec.radius;
    this.rubber = spec.rubber;
    this.tread = spec.tread;
    this.cool();
    // Choose B so that the curve peaks exactly at rho = 1.
    this.bigB = Math.tan(Math.PI / (2 * spec.shape));
    // Softened gravel shape factor for a wide, progressive rally drift plateau without B singularity.
    this.dirtShape = spec.shape * DIRT_SHAPE_MULT;
    this.dirtB = this.bigB * 1.2;
    this.invNominalLoad = 1 / spec.nominalLoad;
    this.invRelaxX = 1 / spec.relaxationX;
    this.invRelaxY = 1 / spec.relaxationY;
    this.dirtInvRelaxX = this.invRelaxX / DIRT_RELAX_MULT;
    this.dirtInvRelaxY = this.invRelaxY / DIRT_RELAX_MULT;
  }

  /** Fit a new one */
  renew() {
    this.wear = this.flat = 0;
    this.plowingDrag = 0;
    this.driveFx = 0;
    this.cool();
  }

  cool() {
    this.surface = this.core = this.rubber.start;
  }

  /** Change to the tyres the weather asks for. Says whether there was anything to change. */
  fit(rain: boolean) {
    const other = this.spec.rain;
    if (!other || rain === this.onRain) return false;
    this.onRain = rain;
    this.rubber = rain ? other.rubber : this.spec.rubber;
    this.tread = rain ? other.tread : this.spec.tread;
    this.hold = rain ? other.grip : 1;
    this.wear = 0;
    this.cool();
    return true;
  }

  /** Heat from the brake next to it, J */
  warm(heat: number) {
    this.core += heat * INV_CORE_HEAT;
  }

  /** Grooves left, mm */
  get grooves() {
    return this.tread * (1 - this.wear);
  }

  /** Rubber grips better once warm, and goes greasy when overheated. */
  get warmth() {
    const t = 0.75 * this.surface + 0.25 * this.core;
    const r = this.rubber;
    return r.cold + (1.1 - r.cold) * smoothstep(AMBIENT, r.low, t) - r.fade * smoothstep(r.high, r.burnt, t);
  }

  /**
   * Force, rolling torque and temperature for one step, through a packed Float64Array to avoid float64 HeapNumber argument boxing across non-inlined JS call boundaries.
   * Input slots: [0]=load, [1]=vx, [2]=vy, [3]=omega, [4]=camber, [5]=grip,
   *              [6]=drag, [7]=carcass, [8]=abrasion, [9]=dt,
   *              [11]=surfaceCode (optional; default 0 = asphalt),
   *              [12]=loss of grip with sliding on water, s/m, [13]=most the ground can take, N, or 0,
   *              [14]=wetness, 0..1 (optional, all three).
   * Output slot: [10]=roadTorque.
   */
  stepPacked(buf: Float64Array) {
    const load = buf[0];
    const vx = buf[1];
    const vy = buf[2];
    const omega = buf[3];
    const camber = buf[4];
    const grip = buf[5];
    const drag = buf[6];
    const carcass = buf[7];
    const abrasion = buf[8];
    const dt = buf[9];
    const more = buf.length > 14;
    const isDirt = buf.length > 11 && buf[11] === SURFACE_DIRT;

    const s = this.spec;
    const flat = this.flat;
    const rad = this.radius;
    let fx = 0;
    let fy = 0;
    let pacejkaFx = 0;
    let pacejkaFy = 0;
    let rho = 0;
    let nx = 0;
    let ny = 0;
    let slideSpeed = 0;
    let aligningTorque = 0;
    let plowingDrag = 0;

    if (load > 0) {
      const rolling = omega * rad;
      const slideX = rolling - vx;
      const vHub = Math.sqrt(vx * vx + vy * vy);
      const absRoll = rolling < 0 ? -rolling : rolling;
      const vRef = vHub > absRoll ? (vHub > 0.1 ? vHub : 0.1) : (absRoll > 0.1 ? absRoll : 0.1);
      const invVRef = 1 / vRef;

      const soft = 1 + flat;
      // Loose ground moves along with the tread, so it takes more slip to get the most out of it
      const loose = isDirt || (more && buf[13] > 0);
      const peakX = s.peakSlipX * soft * (loose ? DIRT_PEAK_SLIP_X : 1);
      const peakY = s.peakSlipY * soft * (loose ? DIRT_PEAK_SLIP_Y : 1);
      const invRX = isDirt ? this.dirtInvRelaxX : this.invRelaxX;
      const invRY = isDirt ? this.dirtInvRelaxY : this.invRelaxY;

      const dist = -vRef * dt;
      let slipX = this.slipX + (slideX * invVRef - this.slipX) * (1 - Math.exp(dist * invRX));
      let slipY = this.slipY + (vy * invVRef - this.slipY) * (1 - Math.exp(dist * invRY));

      const slow = 1 - smoothstep(0.5, 4, vRef);
      if (slow > 0) {
        const wx = slipX / peakX;
        const wy = slipY / peakY;
        const woundSq = wx * wx + wy * wy;
        const limit = 1 + (1 - slow) * 20;
        if (woundSq > limit * limit) {
          const scale = limit / Math.sqrt(woundSq);
          slipX *= scale;
          slipY *= scale;
        }
      }
      this.slipX = slipX;
      this.slipY = slipY;

      const damping = 0.025 * slow;
      const sx = slipX + damping * slideX * invRX;
      const sy = slipY + damping * vy * invRY + 0.08 * camber;

      const overload = load * this.invNominalLoad - 1;
      const peakGrowth = 1 + 0.15 * clamp(overload, -0.8, 2);
      nx = sx / (peakX * peakGrowth);
      ny = sy / (peakY * peakGrowth);
      rho = Math.sqrt(nx * nx + ny * ny);

      const sensitivity = clamp(1 - s.loadSensitivity * overload, 0.5, 1.2);
      // On its shoulder, or on its side, a tyre still slides like rubber. Below zero it would push the way it slides.
      const camberLoss = Math.max(1 - 1.2 * camber * camber, 0.4);
      const worn = 1 - 0.12 * smoothstep(0.6, 1, this.wear);
      const warmth = this.warmth * this.hold;
      // A locked or spinning tyre smears over the road instead of biting into it, the more the faster
      slideSpeed = Math.sqrt(slideX * slideX + vy * vy);
      const smear = 1 - 0.12 * smoothstep(1, 2.5, rho) * smoothstep(1, 12, slideSpeed);
      const shape = isDirt ? this.dirtShape : s.shape;
      const bigB = isDirt ? this.dirtB : this.bigB;
      const slippery = more && buf[12] > 0 ? Math.exp(-slideSpeed * buf[12]) : 1;
      const budget = slippery * grip * warmth * worn * smear * load * sensitivity * camberLoss * Math.sin(shape * Math.atan(bigB * rho));
      const inv = rho > 1e-9 ? 1 / rho : 0;

      fx = s.muX * budget * nx * inv;
      fy = -s.muY * budget * ny * inv;

      if (more && buf[13] > 0) {
        // Ground that shears off before the rubber lets go. Rounded where the two meet.
        const share = Math.sqrt(fx * fx + fy * fy) / buf[13];
        const cut = 1 / Math.sqrt(Math.sqrt(1 + share * share * share * share));
        fx *= cut;
        fy *= cut;
      }

      if (isDirt) {
        // Low-speed longitudinal gravel dig-in bite under throttle at low slip ratios (+8% traction)
        if (slipX > 0 && fx > 0) {
          const digSpeed = 1 - smoothstep(8, 26, vHub);
          const digSlip = 1 - smoothstep(0.18, 0.42, slipX);
          fx *= 1 + DIRT_DIG_IN_BOOST * digSpeed * digSlip;
        }
        pacejkaFx = fx;
        pacejkaFy = fy;
        // Lateral plowing wedge (Scandinavian Flick): high |slipY| piles loose dirt against sidewall.
        // Plowing opposes hub velocity through the gravel bed without falsely spinning the wheel forward.
        const absSlipY = slipY < 0 ? -slipY : slipY;
        if (absSlipY > DIRT_PLOW_SLIP_THRESHOLD) {
          const plowRaw = clamp((absSlipY - DIRT_PLOW_SLIP_THRESHOLD) / 0.48, 0, 1);
          const plow = plowRaw * (0.5 + 0.5 * plowRaw);
          plowingDrag = plow * DIRT_PLOW_DRAG_GAIN;
          const speedGate = smoothstep(0.5, 3.0, vHub);
          if (speedGate > 0 && vHub > 1e-4) {
            const plowForce = load * plow * DIRT_PLOW_FORCE_GAIN * speedGate;
            const invVHub = 1 / vHub;
            fx -= plowForce * vx * invVHub;
            fy -= plowForce * vy * invVHub * 0.45;
          }
        }
      } else {
        pacejkaFx = fx;
        pacejkaFy = fy;
      }

      aligningTorque = rho < 1 ? -s.pneumaticTrail * (1 - rho) * fy : 0;
    } else {
      this.slipX = 0;
      this.slipY = 0;
    }

    this.rho = rho;
    this.gripX = nx;
    this.gripY = ny;
    this.fx = fx;
    this.driveFx = pacejkaFx;
    this.fy = fy;
    this.aligningTorque = aligningTorque;
    this.slideSpeed = slideSpeed;
    this.plowingDrag = plowingDrag;

    const effectiveDrag = drag + plowingDrag;
    const rollingTorque = s.rollingResistance * effectiveDrag * (1 + flat * (9 - 4 * carcass)) * load * rad * Math.tanh(omega * 2);
    buf[10] = -pacejkaFx * rad - rollingTorque;

    // Thermal update (rubber friction comes from Pacejka contact forces, not gravel plowing)
    const patchSpeed = Math.sqrt(vx * vx + vy * vy);
    const rollingHeat = this.rubber.flex * s.rollingResistance * load * patchSpeed;
    const friction = Math.sqrt(pacejkaFx * pacejkaFx + pacejkaFy * pacejkaFy) * slideSpeed;
    const inward = CONDUCTION * (this.surface - this.core);
    const cooling = (8 + 1.6 * patchSpeed) * (more ? 1 + 2 * buf[14] : 1) * (this.surface - AMBIENT);
    this.surface += (HEAT_SHARE * friction - inward - cooling) * dt * INV_SURFACE_HEAT;
    this.core += (inward + rollingHeat - 6 * (this.core - AMBIENT)) * dt * INV_CORE_HEAT;
    if (friction > 0 && rho > 0.9) {
      const scrub = friction * smoothstep(0.9, 1.6, rho) * (1 + 1.5 * smoothstep(110, 200, this.surface));
      const nextWear = this.wear + scrub * abrasion * dt * INV_TREAD_LIFE;
      this.wear = nextWear < 1 ? nextWear : 1;
    }
  }
}
