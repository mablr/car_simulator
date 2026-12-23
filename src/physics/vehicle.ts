import { Quaternion, Vector3 } from 'three';
import { Abs, StabilityControl, TractionControl, type DriveMode } from './assists';
import { Bodywork, CONTACT_STIFFNESS, CORE_STIFFNESS, type CrushNode } from './bodywork';
import { DEFAULT_FLIGHT_SPEC, type AxleSpec, type CarSpec, type FlightSpec } from './carSpec';
import { Damage } from './damage';
import { Drivetrain } from './drivetrain';
import { createGroundSample, surfaceCode, type Ground, type GroundSample } from './ground';
import { ObstacleSet, type Obstacle } from './obstacles';
import { Parts } from './parts';
import { Tire } from './tire';
import { clamp, G, RPM, smoothstep } from './util';

export type { DriveMode };

export interface Controls {
  throttle: number; // 0..1
  brake: number; // 0..1
  /** Road-wheel angle request, -1 (right) .. 1 (left) */
  steer: number;
  handbrake: number; // 0..1
  /** Nitro / Cyber-Boost request, 0..1 (optional for backwards compatibility) */
  nitro?: number;
  /** VTOL Flight climb request, 0..1 (optional) */
  ascend?: number;
  /** VTOL Flight descend request, 0..1 (optional) */
  descend?: number;
}

/** Optional altitude-aware ground extension (e.g. landable skyscraper rooftops in CityGround). */
type GroundWithAltitude = Ground & {
  sampleAt?: (x: number, y: number, z: number, out?: GroundSample) => GroundSample;
};

export class Wheel {
  readonly tire: Tire;
  readonly side: 1 | -1;
  /** Suspension travel from static ride height, + = compressed */
  travel = 0;
  travelRate = 0;
  spinAngle = 0;
  steerAngle = 0;
  camber = 0;
  load = 0;
  onGround = false;
  /** Seconds since the tyre was on something as steep as a kerb */
  sinceEdge = 1;
  /** With the tyre or the whole wheel gone: how fast bare metal scrapes over the road, m/s */
  scrape = 0;
  surface: GroundSample['kind'] = 'asphalt';
  /** Per-wheel ground surface kind (mirrors `surface`, zero-alloc, used for dust/ruts telemetry) */
  groundKind: GroundSample['kind'] = 'asphalt';
  /** World-space contact point and tyre force, for rendering */
  readonly contact = new Vector3();
  readonly normal = new Vector3(0, 1, 0);
  readonly force = new Vector3();
  /** Hub height in car axes at zero travel */
  readonly hubY: number;

  constructor(readonly index: number, readonly axle: AxleSpec, readonly sprungLoad: number, cgHeight: number) {
    this.tire = new Tire(axle.tire);
    this.side = index % 2 === 0 ? 1 : -1;
    const load = sprungLoad + axle.unsprungMass * G;
    this.hubY = axle.tire.radius - load / axle.tire.verticalStiffness - cgHeight;
  }
}

export type WheelState = Wheel;

const FIXED_DT = 1 / 1000;
/** Bottom of the brake disc below the hub, which a car without that wheel slides on */
const DISC_RADIUS = 0.15;
/** Slope that counts as an edge, as the upward part of its normal */
const EDGE = 0.99;
const STEEP = Math.sqrt(1 / EDGE ** 2 - 1); // the same as a slope
/** Share of the sidewall that can be pressed flat before an edge pinches it against the rim */
const PINCH = 0.62;
/** Speed straight at a kerb below which a tyre survives it, m/s */
const KERB_SPEED = 15.5;
const AIR_DENSITY = 1.2;
const TWO_PI = Math.PI * 2;

// Precomputed 12-point ring for kerbSpeed() (zero per-call trig/array allocations)
const KERB_COS = new Float64Array(12);
const KERB_SIN = new Float64Array(12);
for (let i = 0; i < 12; i++) {
  KERB_COS[i] = Math.cos((i * Math.PI) / 6);
  KERB_SIN[i] = Math.sin((i * Math.PI) / 6);
}

const UP = new Vector3(0, 1, 0);
const _resetQ = new Quaternion();

const FLIGHT_BLEND_TIME = 0.35;
const FLIGHT_MAX_BANK = (24 * Math.PI) / 180;
const FLIGHT_YAW_RATE = 1.65;
const FLIGHT_CEILING_START = 240;
const FLIGHT_CEILING_SPAN = 35;
const FLIGHT_GLIDE_REGEN = 0.045;
const SIDEFLIP_GROUND_DURATION = 0.72;
const SIDEFLIP_AIR_DURATION = 0.56;
const SIDEFLIP_COOLDOWN = 1.15;
const SIDEFLIP_LAUNCH_VY = 8.2;

function wrapAngle(a: number) {
  let r = a;
  while (r > Math.PI) r -= TWO_PI;
  while (r < -Math.PI) r += TWO_PI;
  return r;
}

/**
 * 14 degree-of-freedom car: 6 for the body, plus vertical travel and spin for each wheel.
 * Wheels are FL, FR, RL, RR.
 */
export class Vehicle {
  readonly position = new Vector3();
  readonly orientation = new Quaternion();
  readonly velocity = new Vector3();
  /** Angular velocity in car axes */
  readonly angularVelocity = new Vector3();
  /** Felt acceleration in car axes, m/s² (gravity excluded) */
  readonly acceleration = new Vector3();

  readonly wheels: Wheel[];
  readonly drivetrain: Drivetrain;
  readonly abs = new Abs();
  readonly tc = new TractionControl();
  readonly esc = new StabilityControl();
  absEnabled = true;
  /** Traction and stability control */
  tcEnabled = true;
  private _driveMode: DriveMode = 'sport';

  /** Nitro / Cyber-Boost reserve, 0..1 */
  nitro = 1;
  /** True while Nitro Overdrive is actively firing */
  boosting = false;
  /** Exhaust backfire flame pulse, 0..1 */
  backfire = 0;
  /** Turbo blow-off valve flutter pulse, 0..1 */
  bovPulse = 0;
  /** Per-wheel brake disc heat glow, 0..1 [FL, FR, RL, RR] */
  readonly brakeHeat = new Float32Array(4);
  /** Signed horizontal slip angle between velocity and nose, rad */
  driftAngle = 0;
  /** Smooth normalized drift intensity, 0..1 */
  driftIntensity = 0;
  /** Dominant surface kind under grounded wheels ('dirt' if >= 2 wheels on dirt) */
  surfaceKind: GroundSample['kind'] = 'asphalt';
  /** Smooth normalized dirt/gravel intensity, 0..1 (wheels on dirt × speed & slip) */
  dirtIntensity = 0;
  /** Sharp gravel stone-spray / roostertail intensity, 0..1 (wheelspin & hard slides on dirt) */
  gravelSpray = 0;
  /** Continuous time all 4 wheels have been off the ground, s */
  airborneTime = 0;
  /** Decaying vertical touchdown speed pulse from the last jump landing, m/s */
  lastLandingImpact = 0;

  // --- VTOL Hover / Flight Mode live state (zero-alloc) ---
  /** True while VTOL Hover/Flight Mode is active */
  flying = false;
  /** VTOL flight energy reserve, 0..1 (recharges rapidly on wheels) */
  flightEnergy = 1;
  /** Smooth 0..1 flight transition blend (~0.35 s) for wheel folding & VTOL thruster glow */
  flightBlend = 0;
  /** Live vertical thruster output, 0..1 (for flames & hover audio) */
  flightThrust = 0;
  /** Height above ground/rooftop directly beneath the car, m */
  altitude = 0;

  // --- 360° Sideflip Barrel-Roll live state (zero-alloc) ---
  /** True while executing a 360° barrel-roll sideflip */
  sideflipActive = false;
  /** Normalized progress through the active 360° sideflip, 0..1 */
  sideflipProgress = 0;
  /** Sideflip direction: +1 = left, -1 = right */
  sideflipDir = 1;
  /** Seconds remaining before the next sideflip can be triggered (0 = ready) */
  sideflipCooldown = 0;
  /** Short-lived pulse set true on trigger (also track `sideflipCount` so no listener misses a flip) */
  justSideflipped = false;
  /** Monotonically increasing counter incremented on every triggered sideflip */
  sideflipCount = 0;

  readonly bodywork: Bodywork;
  readonly damage: Damage;
  readonly parts = new Parts(this);
  /**
   * The latest impact: speed when it began (m/s) and peak deceleration (g).
   * `frameG` is the peak since a listener last set it to 0; `point` is where, in the world.
   */
  readonly crash = { speed: 0, peakG: 0, frameG: 0, point: new Vector3() };
  private readonly isAwd: boolean;
  private readonly flightSpec: Readonly<FlightSpec>;
  private wasBoosting = false;
  private prevGear = 1;
  private recentThrottle = 0;
  private recentBoost = 0;
  private backfireCooldown = 0;
  private wasAirborne = false;
  private airPeakFallSpeed = 0;
  private flightLiftoffTimer = 0;
  private flightGlidingDown = false;
  private postFlipCushion = 0;
  private lastHeading = 0;
  private lastSteer = 0;
  private sideflipElapsed = 0;
  private sideflipDuration = SIDEFLIP_GROUND_DURATION;
  private sideflipHeading = 0;
  private sideflipWasGround = true;
  private sideflipPulseTimer = 0;
  private readonly _flipStartQ = new Quaternion();
  private readonly _flipYawQ = new Quaternion();
  private readonly _flipRollQ = new Quaternion();
  private readonly _flipLevelQ = new Quaternion();
  private pulse = 0;
  private eventPeak = 0;
  private entrySpeed = 0;
  private sinceContact = 1;
  private contacts = 0;
  private readonly nearby: Obstacle[] = [];
  private sinceSearch = 0;

  private readonly wheelSpeeds = [0, 0, 0, 0];
  private readonly wheelInertias: Float64Array;
  private readonly tires: Tire[];
  private readonly sprungMass: number;
  private readonly unsprungMass: number;
  private readonly yawInertia: number;
  private accumulator = 0;

  // Pre-allocated scratch buffers for zero-GC step() / collide()
  private readonly _wheelForce = new Float64Array(4);
  private readonly _roadTorque = new Float64Array(4);
  private readonly _brakeTorque = new Float64Array(4);
  private readonly _before = new Float64Array(4);
  private readonly _pack = new Float64Array(16);
  private readonly _axles = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private readonly _force = new Vector3();
  private readonly _torque = new Vector3();
  private readonly _hub = new Vector3();
  private readonly _groundSample: GroundSample = createGroundSample();
  private readonly _kerbSample: GroundSample = createGroundSample();

  // Collision scratch buffers
  private readonly _touching: Obstacle[] = [];
  private readonly _touchingCentres: Vector3[] = [];
  private _touchingLoads = new Float64Array(16);
  private readonly _colNormal = new Vector3();
  private readonly _colNormalBody = new Vector3();
  private readonly _colPoint = new Vector3();
  private readonly _colObsVel = new Vector3();
  private _colContacts = 0;
  private _colStrongest = 0;
  private _colTotX = 0;
  private _colTotY = 0;
  private _colTotZ = 0;

  // Current step car rotation matrix columns (body -> world); transpose is world -> body
  private _ux = 1;
  private _uy = 0;
  private _uz = 0;
  private _vx = 0;
  private _vy = 1;
  private _vz = 0;
  private _wx = 0;
  private _wy = 0;
  private _wz = 1;

  constructor(readonly spec: CarSpec, public ground: Ground, public obstacles = new ObstacleSet()) {
    const { front, rear } = spec;
    this.unsprungMass = 2 * (front.unsprungMass + rear.unsprungMass);
    this.sprungMass = spec.mass - this.unsprungMass;
    const wheelbase = front.z - rear.z;
    const frontCorner = (this.sprungMass * G * -rear.z) / wheelbase / 2;
    const rearCorner = (this.sprungMass * G * front.z) / wheelbase / 2;
    this.wheels = [0, 1, 2, 3].map(
      (i) => new Wheel(i, i < 2 ? front : rear, i < 2 ? frontCorner : rearCorner, spec.cgHeight),
    );
    this.tires = this.wheels.map((w) => w.tire);
    this.isAwd = spec.drivetrain.drive === 'awd';
    this.flightSpec = spec.flight ?? DEFAULT_FLIGHT_SPEC;
    this.bodywork = new Bodywork(spec.cgHeight, spec.body);
    this.damage = new Damage(
      this.bodywork,
      this.wheels.map((w) => new Vector3(w.side * w.axle.halfTrack, w.hubY, w.axle.z)),
    );
    this.wheelInertias = new Float64Array(this.wheels.map((w) => w.axle.wheelInertia));
    // Wheels move with the body in yaw, so their mass counts there.
    this.yawInertia =
      spec.inertia.y +
      2 * front.unsprungMass * (front.z ** 2 + front.halfTrack ** 2) +
      2 * rear.unsprungMass * (rear.z ** 2 + rear.halfTrack ** 2);
    this.drivetrain = new Drivetrain(spec.drivetrain, spec.engine);
    this.reset();
  }

  get speed() {
    return this.velocity.length();
  }

  get driveMode(): DriveMode {
    return this._driveMode;
  }

  set driveMode(mode: DriveMode) {
    this._driveMode = mode;
    if (mode === 'pro') {
      this.tcEnabled = false;
      this.absEnabled = false;
    } else {
      this.tcEnabled = true;
      this.absEnabled = true;
    }
  }

  setDriveMode(mode: DriveMode) {
    this.driveMode = mode;
  }

  /** Refill Nitro / Cyber-Boost reserve by `amount` (clamped to 0..1). */
  addNitro(amount: number) {
    this.nitro = clamp(this.nitro + amount, 0, 1);
  }

  /** Refill VTOL Flight Energy reserve by `amount` (clamped to 0..1). */
  addFlightEnergy(amount: number) {
    this.flightEnergy = clamp(this.flightEnergy + amount, 0, 1);
  }

  /** Enable or disable VTOL Hover/Flight Mode cleanly. */
  setFlying(on: boolean): void {
    if (on) {
      if (this.damage.immobilised || this.flightEnergy <= 0.005) return;
      const wasFlying = this.flying;
      this.flying = true;
      this.flightGlidingDown = false;
      if (!wasFlying) {
        this.syncOrientationBasis();
        const hLen = Math.hypot(this._wx, this._wz);
        if (hLen > 0.05) this.lastHeading = Math.atan2(this._wx, this._wz);
        // Gentle initial lift kick near ground so toggling flight immediately levitates cleanly to ~2.5 m
        if (this.altitude < 2.2) {
          this.flightLiftoffTimer = 0.7;
          if (this.velocity.y < 4.5) this.velocity.y = 4.5;
        } else {
          this.flightLiftoffTimer = 0;
        }
      }
    } else {
      if (!this.flying) return;
      this.flying = false;
      this.flightLiftoffTimer = 0;
      if (this.altitude > 1.2) {
        this.flightGlidingDown = true;
      }
    }
  }

  /** Toggle VTOL Hover/Flight Mode; returns the new `flying` state. */
  toggleFlight(): boolean {
    if (this.flying) {
      this.setFlying(false);
      return false;
    }
    if (this.damage.immobilised || this.flightEnergy <= 0.04) return false;
    this.setFlying(true);
    return this.flying;
  }

  /** Trigger a gyro-controlled 360° barrel-roll sideflip (ground hop or aerial roll). */
  triggerSideflip(dir?: number): boolean {
    if (this.sideflipActive || this.sideflipCooldown > 0 || this.damage.immobilised) return false;
    const chosenDir =
      dir !== undefined && dir !== 0
        ? dir > 0
          ? 1
          : -1
        : this.lastSteer > 0.1
          ? 1
          : this.lastSteer < -0.1
            ? -1
            : 1;

    this.syncOrientationBasis();
    const hLen = Math.hypot(this._wx, this._wz);
    if (hLen > 0.05) this.lastHeading = Math.atan2(this._wx, this._wz);
    const onGroundFlip = !this.flying && this.altitude < 1.2;

    this.sideflipActive = true;
    this.sideflipProgress = 0;
    this.sideflipDir = chosenDir;
    this.sideflipCooldown = SIDEFLIP_COOLDOWN;
    this.sideflipElapsed = 0;
    this.sideflipDuration = onGroundFlip ? SIDEFLIP_GROUND_DURATION : SIDEFLIP_AIR_DURATION;
    this.sideflipHeading = this.lastHeading;
    this.sideflipWasGround = onGroundFlip;
    this._flipStartQ.copy(this.orientation);
    this.justSideflipped = true;
    this.sideflipPulseTimer = 0.08;
    this.sideflipCount++;

    if (onGroundFlip) {
      // Crisp ~3.4 m hop so even wide chassis clear the road with >1.5 m headroom mid-inversion
      this.velocity.y = (this.velocity.y > 0 ? this.velocity.y : 0) + SIDEFLIP_LAUNCH_VY;
      this.postFlipCushion = 0;
    } else if (this.flying) {
      // Refresh a slight hover lift kick so aerial rolls never lose altitude
      if (this.velocity.y < 1.6) this.velocity.y = 1.6;
    } else {
      // Mid-air non-flight roll: tiny hang-time kick so the flip completes cleanly
      this.velocity.y = (this.velocity.y > -1 ? this.velocity.y : -1) + 2.4;
      this.postFlipCushion = 1.2;
    }
    return true;
  }

  /** Altitude-aware zero-alloc ground sampling (supports optional `ground.sampleAt` for rooftops). */
  private sampleGroundAt(x: number, y: number, z: number, out: GroundSample): GroundSample {
    const g = this.ground as GroundWithAltitude;
    return g.sampleAt ? g.sampleAt(x, y, z, out) : g.sample(x, z, out);
  }

  /** Signed speed along the car's nose */
  get forwardSpeed() {
    const q = this.orientation;
    const x = q.x;
    const y = q.y;
    const z = q.z;
    const w = q.w;
    // Column 2 of rotation matrix = (0, 0, 1) rotated by orientation
    const fx = 2 * (x * z + w * y);
    const fy = 2 * (y * z - w * x);
    const fz = 1 - 2 * (x * x + y * y);
    return this.velocity.x * fx + this.velocity.y * fy + this.velocity.z * fz;
  }

  wheelSpeed(i: number) {
    return this.wheelSpeeds[i];
  }

  private syncOrientationBasis() {
    const q = this.orientation;
    const x = q.x;
    const y = q.y;
    const z = q.z;
    const w = q.w;
    const x2 = x + x;
    const y2 = y + y;
    const z2 = z + z;
    const xx = x * x2;
    const xy = x * y2;
    const xz = x * z2;
    const yy = y * y2;
    const yz = y * z2;
    const zz = z * z2;
    const wx = w * x2;
    const wy = w * y2;
    const wz = w * z2;

    this._ux = 1 - (yy + zz);
    this._uy = xy + wz;
    this._uz = xz - wy;
    this._vx = xy - wz;
    this._vy = 1 - (xx + zz);
    this._vz = yz + wx;
    this._wx = xz + wy;
    this._wy = yz - wx;
    this._wz = 1 - (xx + yy);
  }

  private applyForce(fx: number, fy: number, fz: number, ax: number, ay: number, az: number) {
    this._force.x += fx;
    this._force.y += fy;
    this._force.z += fz;
    this._torque.x += ay * fz - az * fy;
    this._torque.y += az * fx - ax * fz;
    this._torque.z += ax * fy - ay * fx;
  }

  reset(x = 0, z = 0, heading = 0) {
    const g = this.ground.sample(x, z, this._groundSample);
    this.position.set(x, g.height, z).addScaledVector(g.normal, this.spec.cgHeight);
    const h2 = heading * 0.5;
    this.orientation.set(0, Math.sin(h2), 0, Math.cos(h2)).premultiply(_resetQ.setFromUnitVectors(UP, g.normal));
    this.velocity.set(0, 0, 0);
    this.angularVelocity.set(0, 0, 0);
    this.acceleration.set(0, 0, 0);
    this.wheelSpeeds[0] = this.wheelSpeeds[1] = this.wheelSpeeds[2] = this.wheelSpeeds[3] = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.travel = w.travelRate = 0;
      w.surface = g.kind;
      w.groundKind = g.kind;
      w.tire.slipX = w.tire.slipY = 0;
      w.tire.plowingDrag = 0;
      w.tire.cool();
    }
    this.accumulator = 0;
    this.sinceSearch = 0;
    this.nearby.length = 0;
    this.drivetrain.reset();
    this.tc.factor = this.esc.throttle = 1;
    this.nitro = 1;
    this.boosting = false;
    this.wasBoosting = false;
    this.sideflipActive = false;
    this.sideflipProgress = 0;
    this.flightGlidingDown = false;
    this.postFlipCushion = 0;
    this.backfire = 0;
    this.bovPulse = 0;
    this.brakeHeat[0] = this.brakeHeat[1] = this.brakeHeat[2] = this.brakeHeat[3] = 0;
    this.driftAngle = 0;
    this.driftIntensity = 0;
    this.surfaceKind = g.kind;
    this.dirtIntensity = 0;
    this.gravelSpray = 0;
    this.airborneTime = 0;
    this.lastLandingImpact = 0;
    this.prevGear = 1;
    this.recentThrottle = 0;
    this.recentBoost = 0;
    this.backfireCooldown = 0;
    this.wasAirborne = false;
    this.airPeakFallSpeed = 0;
    this.flying = false;
    this.flightEnergy = 1;
    this.flightBlend = 0;
    this.flightThrust = 0;
    this.altitude = 0;
    this.flightLiftoffTimer = 0;
    this.flightGlidingDown = false;
    this.postFlipCushion = 0;
    this.lastHeading = heading;
    this.lastSteer = 0;
    this.sideflipActive = false;
    this.sideflipProgress = 0;
    this.sideflipDir = 1;
    this.sideflipCooldown = 0;
    this.justSideflipped = false;
    this.sideflipCount = 0;
    this.sideflipElapsed = 0;
    this.sideflipDuration = SIDEFLIP_GROUND_DURATION;
    this.sideflipHeading = heading;
    this.sideflipWasGround = true;
    this.sideflipPulseTimer = 0;
  }

  /** Advance by a frame's worth of time in fixed 1 ms steps. */
  update(controls: Controls, frameTime: number) {
    this.accumulator += frameTime < 0.1 ? frameTime : 0.1;
    while (this.accumulator >= FIXED_DT) {
      this.step(controls, FIXED_DT);
      this.accumulator -= FIXED_DT;
    }
  }

  step(controls: Controls, dt: number) {
    const { spec, wheels } = this;
    this.syncOrientationBasis();
    const ux = this._ux;
    const uy = this._uy;
    const uz = this._uz;
    const vx = this._vx;
    const vy = this._vy;
    const vz = this._vz;
    const wx = this._wx;
    const wy = this._wy;
    const wz = this._wz;

    const vel = this.velocity;
    const vbx = ux * vel.x + uy * vel.y + uz * vel.z;
    const vby = vx * vel.x + vy * vel.y + vz * vel.z;
    const vbz = wx * vel.x + wy * vel.y + wz * vel.z;

    const w = this.angularVelocity;
    const angX = w.x;
    const angY = w.y;
    const angZ = w.z;

    let forceX = 0;
    let forceY = 0;
    let forceZ = 0;
    let torqueX = 0;
    let torqueY = 0;
    let torqueZ = 0;

    // Ackermann steering (inlined to avoid float arg boxing)
    {
      const steerInput = clamp(controls.steer, -1, 1);
      this.lastSteer = steerInput;
      const steerAngle = steerInput * spec.steering.maxAngle;
      const wb = spec.front.z - spec.rear.z;
      const tan = Math.tan(steerAngle);
      const halfTrack = spec.front.halfTrack;
      for (let i = 0; i < 4; i++) {
        const wheel = wheels[i];
        let a = this.damage.wheels[i].toe;
        if (i < 2) a += Math.atan((wb * tan) / (wb - wheel.side * halfTrack * tan));
        wheel.steerAngle = a;
      }
    }

    // Track altitude AGL (rooftop-aware via optional ground.sampleAt) & heading
    const pos = this.position;
    const px = pos.x;
    const py = pos.y;
    const pz = pos.z;
    {
      const hLen = Math.hypot(wx, wz);
      if (hLen > 0.05) this.lastHeading = Math.atan2(wx, wz);
      const cgSample = this.sampleGroundAt(px, py, pz, this._groundSample);
      const rawAlt = py - spec.cgHeight - cgSample.height;
      this.altitude = rawAlt > 0 ? rawAlt : 0;
    }

    // Cooldowns & pulse timers for Sideflip
    if (this.sideflipCooldown > 0) {
      const nextCd = this.sideflipCooldown - dt;
      this.sideflipCooldown = nextCd > 0 ? nextCd : 0;
    }
    if (this.sideflipPulseTimer > 0) {
      this.sideflipPulseTimer -= dt;
      if (this.sideflipPulseTimer <= 0) {
        this.sideflipPulseTimer = 0;
        this.justSideflipped = false;
      }
    }
    if (this.damage.immobilised && this.flying) {
      this.setFlying(false);
    }

    // Forces along the suspension axis on each wheel, resolved after the body accelerates.
    const wheelForce = this._wheelForce;
    const roadTorque = this._roadTorque;
    const axles = this._axles;
    const pack = this._pack;
    let groundedCount = 0;
    let asphaltWheels = 0;
    let cobblesWheels = 0;
    let grassWheels = 0;
    let dirtWheels = 0;
    let dirtIntensitySum = 0;
    let gravelSpraySum = 0;
    let gravelSprayMax = 0;

    for (let index = 0; index < 4; index++) {
      const wheel = wheels[index];
      const { axle, tire, side } = wheel;
      const harm = this.damage.wheels[index];
      const sus = axle.suspension;
      const axVec = axles[index];
      wheel.scrape = 0;
      if (harm.lost) {
        axVec.x = axVec.y = axVec.z = 0;
        wheelForce[index] = 0;
        roadTorque[index] = 0;
        this._force.x = forceX;
        this._force.y = forceY;
        this._force.z = forceZ;
        this._torque.x = torqueX;
        this._torque.y = torqueY;
        this._torque.z = torqueZ;
        this.slideOnHub(wheel, vbx, vby, vbz);
        forceX = this._force.x;
        forceY = this._force.y;
        forceZ = this._force.z;
        torqueX = this._torque.x;
        torqueY = this._torque.y;
        torqueZ = this._torque.z;
        continue;
      }

      // --- Wheel position and orientation
      const hx = side * axle.halfTrack + harm.offset.x;
      const hy = wheel.hubY + wheel.travel + harm.offset.y;
      const hz = axle.z + harm.offset.z;

      const hvx = angY * hz - angZ * hy + vbx;
      const hvy = angZ * hx - angX * hz + vby + wheel.travelRate;
      const hvz = angX * hy - angY * hx + vbz;

      wheel.camber = sus.camber + sus.camberGain * wheel.travel + harm.camber;
      const lean = -side * wheel.camber;
      const cosLean = Math.cos(lean);
      const axX = cosLean * Math.cos(wheel.steerAngle);
      const axY = Math.sin(lean);
      const axZ = -cosLean * Math.sin(wheel.steerAngle);
      axVec.x = axX;
      axVec.y = axY;
      axVec.z = axZ;

      // --- Contact with the ground
      const hwx = px + ux * hx + vx * hy + wx * hz;
      const hwy = py + uy * hx + vy * hy + wy * hz;
      const hwz = pz + uz * hx + vz * hy + wz * hz;

      const g = this.sampleGroundAt(hwx, hwy > py ? hwy : py, hwz, this._groundSample);
      const gnx = g.normal.x;
      const gny = g.normal.y;
      const gnz = g.normal.z;
      const nx = ux * gnx + uy * gny + uz * gnz;
      const ny = vx * gnx + vy * gny + vz * gnz;
      const nz = wx * gnx + wy * gny + wz * gnz;

      const clearance = (hwy - g.height) * gny;
      const squash = axle.tire.radius - harm.sag - clearance;
      const sidewall = axle.tire.radius - axle.tire.rimRadius;
      const isKerbEdge = g.kerb ? g.kerb.slope > STEEP : gny < EDGE;
      wheel.sinceEdge = squash > 0 && isKerbEdge ? 0 : wheel.sinceEdge + dt;
      // Worn through, or cut between a kerb and the rim
      if (tire.wear >= 1 || (!harm.punctured && squash > PINCH * sidewall && wheel.sinceEdge < 0.05 && this.kerbSpeed(hwx, hwz) > KERB_SPEED)) {
        harm.punctured = true;
      }
      if (harm.punctured) this.deflate(wheel, sidewall, dt);
      // Pneumatic tyre enveloping on oblique minor kerb climbs: softens sudden horizontal kerb-lip snagging
      // while keeping vertical climb, smooth hillside reactions, and head-on kerb impacts 100% faithful.
      let kerbEnvelop = 1;
      if (squash > 0 && isKerbEdge && ny > 0.84) {
        const nhSq = nx * nx + nz * nz;
        const vhSq = hvx * hvx + hvz * hvz;
        if (nhSq > 1e-6 && vhSq > 1) {
          const cosGlance = Math.abs(hvx * nx + hvz * nz) / Math.sqrt(nhSq * vhSq);
          kerbEnvelop = 0.38 + 0.62 * smoothstep(0.15, 0.72, cosGlance);
        }
      }
      let load = 0;
      if (squash > 0) {
        const vn = hvy * ny + (hvx * nx + hvz * nz) * kerbEnvelop;
        const rawLoad = axle.tire.verticalStiffness * squash - axle.tire.verticalDamping * vn;
        if (rawLoad > 0) load = rawLoad;
      }
      wheel.load = load;
      wheel.onGround = load > 0;
      if (load > 0) {
        groundedCount++;
        if (g.kind === 'dirt') dirtWheels++;
        else if (g.kind === 'cobbles') cobblesWheels++;
        else if (g.kind === 'grass') grassWheels++;
        else asphaltWheels++;
      }
      wheel.surface = g.kind;
      wheel.groundKind = g.kind;

      const drop = clearance < axle.tire.radius ? clearance : axle.tire.radius;
      const cx = hx - nx * drop;
      const cy = hy - ny * drop;
      const cz = hz - nz * drop;

      // fwd = normalize(axis x normal)
      let fwdX = axY * nz - axZ * ny;
      let fwdY = axZ * nx - axX * nz;
      let fwdZ = axX * ny - axY * nx;
      const fwdLen = Math.sqrt(fwdX * fwdX + fwdY * fwdY + fwdZ * fwdZ);
      if (fwdLen > 0) {
        const invFwd = 1 / fwdLen;
        fwdX *= invFwd;
        fwdY *= invFwd;
        fwdZ *= invFwd;
      }
      // lat = normal x fwd
      const latX = ny * fwdZ - nz * fwdY;
      const latY = nz * fwdX - nx * fwdZ;
      const latZ = nx * fwdY - ny * fwdX;

      // --- Suspension geometry: vertical travel also moves the patch sideways / lengthways
      // (roll centre height and anti-dive angles). The same terms carry jacking forces.
      const sideLink = (side * sus.rollCentreHeight) / axle.halfTrack;
      const longLink = sus.antiPitch;
      const pvx = angY * cz - angZ * cy + vbx;
      const pvy = angZ * cx - angX * cz + vby;
      const pvz = angX * cy - angY * cx + vbz;
      const vLong = hvx * fwdX + hvy * fwdY + hvz * fwdZ + longLink * wheel.travelRate;
      const vLat = pvx * latX + pvy * latY + pvz * latZ + (sideLink + latY) * wheel.travelRate;

      // --- Tyre (packed buffer avoids float64 HeapNumber boxing across call boundary)
      const inclination = Math.asin(clamp(axX * nx + axY * ny + axZ * nz, -1, 1));
      pack[0] = load;
      pack[1] = vLong;
      pack[2] = vLat;
      pack[3] = this.wheelSpeeds[index];
      pack[4] = inclination;
      pack[5] = g.grip * (1 - tire.flat * (0.6 - 0.15 * harm.carcass));
      pack[6] = g.drag;
      pack[7] = harm.carcass;
      pack[8] = g.kind === 'grass' ? 0.15 : g.kind === 'dirt' ? 0.42 : g.grip;
      pack[9] = dt;
      pack[11] = surfaceCode(g.kind);
      tire.stepPacked(pack);
      roadTorque[index] = pack[10];

      // Subtle gravel washboard vibration & per-wheel dirt/spray telemetry (100% zero-alloc)
      let washboardForce = 0;
      if (load > 0 && g.kind === 'dirt') {
        const wSpeed = Math.sqrt(vLong * vLong + vLat * vLat);
        const rollDirt = smoothstep(1.5, 22, wSpeed) * 0.72;
        const slipDirt = smoothstep(0.6, 5.5, tire.slideSpeed) * 0.45;
        const wheelDirt = rollDirt + slipDirt;
        dirtIntensitySum += wheelDirt < 1 ? wheelDirt : 1;

        const isDriven = this.isAwd || index >= 2;
        const spinOver = isDriven ? this.wheelSpeeds[index] * tire.radius - vLong : 0;
        const spinSpray = spinOver > 0 ? smoothstep(1.2, 8.5, spinOver) : 0;
        const slideSpray =
          smoothstep(2.2, 9.5, tire.slideSpeed) *
          smoothstep(0.65, 1.45, tire.rho) *
          (isDriven ? 0.95 : 0.65);
        const wSprayRaw = spinSpray + slideSpray * 0.75;
        const wSpray = wSprayRaw < 1 ? wSprayRaw : 1;
        gravelSpraySum += wSpray;
        if (wSpray > gravelSprayMax) gravelSprayMax = wSpray;

        // Deterministic multi-frequency gravel washboard micro-impulse into vertical wheel travel
        const washSpeed = smoothstep(3, 18, wSpeed);
        if (washSpeed > 0) {
          const absHwx = hwx < 0 ? -hwx : hwx;
          const wave =
            0.65 * Math.sin(hwz * 3.8 + absHwx * 2.1) +
            0.35 * Math.sin(hwz * 7.4 - absHwx * 4.3);
          washboardForce = wave * washSpeed * wheel.sprungLoad * 0.075;
        }
      }

      const tfx = nx * load * kerbEnvelop + fwdX * tire.fx + latX * tire.fy;
      const tfy = ny * load + fwdY * tire.fx + latY * tire.fy;
      const tfz = nz * load * kerbEnvelop + fwdZ * tire.fx + latZ * tire.fy;

      wheel.contact.x = px + ux * cx + vx * cy + wx * cz;
      wheel.contact.y = py + uy * cx + vy * cy + wy * cz;
      wheel.contact.z = pz + uz * cx + vz * cy + wz * cz;
      wheel.normal.x = gnx;
      wheel.normal.y = gny;
      wheel.normal.z = gnz;
      wheel.force.x = ux * tfx + vx * tfy + wx * tfz;
      wheel.force.y = uy * tfx + vy * tfy + wy * tfz;
      wheel.force.z = uz * tfx + vz * tfy + wz * tfz;

      // --- Springs, dampers, anti-roll bar, bump stops
      if (!wheel.onGround && (this.flying || this.sideflipActive)) {
        // In VTOL flight or mid-sideflip, keep airborne wheels neatly tucked near static ride height
        // without banging droop stops or tugging vertically on the flying body.
        const tuckForce = -18000 * wheel.travel - 900 * wheel.travelRate;
        wheelForce[index] = tuckForce;
      } else {
        const other = wheels[index ^ 1];
        const bar = this.damage.wheels[other.index].lost ? 0 : sus.antiRollRate * (wheel.travel - other.travel);
        const rawSpring = wheel.sprungLoad + sus.springRate * wheel.travel;
        let spring = rawSpring > 0 ? rawSpring : 0;
        const overBump = wheel.travel - sus.bumpTravel;
        if (overBump > 0) spring += 120000 * overBump + 6e6 * overBump * overBump;
        const overDroop = -sus.droopTravel - wheel.travel;
        if (overDroop > 0) spring -= 150000 * overDroop;

        const rate = wheel.travelRate;
        const slow = rate > 0 ? sus.bumpSlow : sus.reboundSlow;
        const fast = rate > 0 ? sus.bumpFast : sus.reboundFast;
        const pace = rate < 0 ? -rate : rate;
        const knee = sus.kneeVelocity;
        const damping = slow * (pace < knee ? pace : knee) + fast * (pace > knee ? pace - knee : 0);

        const jacking = sideLink * tire.fy + longLink * tire.fx;
        const rateSign = rate > 0 ? 1 : rate < 0 ? -1 : 0;
        const suspension = spring + bar + rateSign * damping;
        wheelForce[index] = tfy + jacking - suspension + washboardForce;

        // In-plane tyre force goes through the links; vertical goes through the springs.
        forceX += tfx;
        forceZ += tfz;
        torqueX += cy * tfz;
        torqueY += cz * tfx - cx * tfz;
        torqueZ += -cy * tfx;

        const vSus = suspension - jacking;
        forceY += vSus;
        torqueX += -hz * vSus;
        torqueZ += hx * vSus;

        const align = tire.aligningTorque;
        torqueX += nx * align;
        torqueY += ny * align;
        torqueZ += nz * align;
      }
    }

    // --- Airtime, landing impact, drift telemetry & drift-mode yaw stabilization
    if (this.lastLandingImpact > 0) {
      this.lastLandingImpact *= Math.exp(-dt / 0.12);
      if (this.lastLandingImpact < 0.05) this.lastLandingImpact = 0;
    }
    if (groundedCount === 0) {
      this.airborneTime += dt;
      if (!this.flying) {
        const fall = -vel.y;
        if (fall > this.airPeakFallSpeed) this.airPeakFallSpeed = fall;
      } else {
        this.airPeakFallSpeed = 0;
      }
      this.wasAirborne = true;
    } else {
      if (this.wasAirborne) {
        // Require real airtime (>= 0.18 s) and meaningful fall speed so minor kerb/road seams never fire false impacts
        if (!this.flying && this.airborneTime >= 0.18 && this.airPeakFallSpeed > 1.5) {
          this.lastLandingImpact = this.airPeakFallSpeed;
        }
        this.wasAirborne = false;
        this.airPeakFallSpeed = 0;
      }
      this.airborneTime = 0;
    }

    // --- Dominant surface & dirt/gravel telemetry (zero-alloc)
    if (groundedCount > 0) {
      if (dirtWheels >= 2) {
        this.surfaceKind = 'dirt';
      } else if (dirtWheels > asphaltWheels && dirtWheels >= cobblesWheels && dirtWheels >= grassWheels) {
        this.surfaceKind = 'dirt';
      } else if (cobblesWheels > asphaltWheels && cobblesWheels >= grassWheels && cobblesWheels >= dirtWheels) {
        this.surfaceKind = 'cobbles';
      } else if (grassWheels > asphaltWheels && grassWheels > cobblesWheels && grassWheels >= dirtWheels) {
        this.surfaceKind = 'grass';
      } else {
        this.surfaceKind = 'asphalt';
      }
    } else if (this.flying || this.airborneTime > 0.35) {
      this.surfaceKind = 'asphalt';
    }
    const targetDirt = clamp(dirtIntensitySum * 0.25, 0, 1);
    this.dirtIntensity += (targetDirt - this.dirtIntensity) * (1 - Math.exp(-dt / 0.08));
    if (this.dirtIntensity < 1e-4) this.dirtIntensity = 0;
    const targetSpray = clamp(gravelSprayMax * 0.65 + gravelSpraySum * 0.2, 0, 1);
    const sprayTau = targetSpray > this.gravelSpray ? 0.03 : 0.11;
    this.gravelSpray += (targetSpray - this.gravelSpray) * (1 - Math.exp(-dt / sprayTau));
    if (this.gravelSpray < 1e-4) this.gravelSpray = 0;

    const horizSpeed = Math.sqrt(vbx * vbx + vbz * vbz);
    const rawDriftAngle = horizSpeed > 2.5 && vbz > 1 ? Math.atan2(vbx, vbz) * smoothstep(2.5, 6, horizSpeed) : 0;
    this.driftAngle = rawDriftAngle;
    const absDrift = rawDriftAngle < 0 ? -rawDriftAngle : rawDriftAngle;
    const targetDrift = groundedCount > 0 ? smoothstep(0.07, 0.38, absDrift) * smoothstep(4.5, 11, horizSpeed) : 0;
    this.driftIntensity += (targetDrift - this.driftIntensity) * (1 - Math.exp(-dt / 0.05));
    if (this.driftIntensity < 1e-4) this.driftIntensity = 0;

    if (this._driveMode === 'drift' && this.tcEnabled && groundedCount >= 2 && vbz > 5 && absDrift > 0.16) {
      const slipDir = vbx > 0 ? -1 : 1;
      const spinIntoDrift = slipDir * angY;
      const overAngle = smoothstep(0.24, 0.72, absDrift);
      if (overAngle > 0 && spinIntoDrift > 0.3) {
        torqueY -= slipDir * (spinIntoDrift - 0.3) * overAngle * this.yawInertia * 3.8;
      }
      if (absDrift > 0.75) {
        torqueY -= slipDir * (absDrift - 0.75) * this.yawInertia * 5.5;
      }
    }

    // --- Nitro Overdrive
    const nitroReq = controls.nitro ?? 0;
    const canBoost =
      nitroReq > 0.1 &&
      this.nitro > (this.boosting ? 0.005 : 0.02) &&
      (this.flying || vbz > -2) &&
      !this.damage.immobilised;
    this.boosting = canBoost;
    if (canBoost) {
      const nextNitro = this.nitro - 0.28 * dt;
      this.nitro = nextNitro > 0 ? nextNitro : 0;
      if (!this.wasBoosting && !spec.engine.electric && this.backfire < 0.95) this.backfire = 0.95;
      if (!this.flying) {
        const maxBoostSpeed = spec.topSpeed ? spec.topSpeed * 1.18 : 110;
        const speedScale = clamp((maxBoostSpeed - vbz) / 14, 0, 1);
        const groundFactor = groundedCount > 0 ? 0.65 + 0.35 * (groundedCount * 0.25) : 0.35;
        forceZ += spec.mass * 4.2 * speedScale * groundFactor;
      }
    } else {
      const nextNitro = this.nitro + 0.045 * dt;
      this.nitro = nextNitro < 1 ? nextNitro : 1;
    }
    this.wasBoosting = canBoost;
    this.drivetrain.engine.overdrive = canBoost ? 1.45 : 1;

    // --- VTOL Hover / Flight Mode Physics & Fast-Recharging Energy Gauge (100% zero-alloc!)
    const fSpec = this.flightSpec;
    const ascendReq = clamp(controls.ascend ?? 0, 0, 1);
    const descendReq = clamp(controls.descend ?? 0, 0, 1);
    const blendStep = dt / FLIGHT_BLEND_TIME;
    if (this.flying) {
      const nextBlend = this.flightBlend + blendStep;
      this.flightBlend = nextBlend < 1 ? nextBlend : 1;
    } else {
      const nextBlend = this.flightBlend - blendStep;
      this.flightBlend = nextBlend > 0 ? nextBlend : 0;
    }

    if (this.flying && this.flightEnergy > 0.005) {
      // Smooth energy drain (or gentle glide regen when descending without climbing/boosting)
      const glidingDown = descendReq > 0.15 && ascendReq < 0.1 && !canBoost;
      if (glidingDown) {
        const nextE = this.flightEnergy + FLIGHT_GLIDE_REGEN * dt;
        this.flightEnergy = nextE < 1 ? nextE : 1;
      } else {
        const drainMult = ascendReq > 0.1 || canBoost ? 1.3 : 1.0;
        const nextE = this.flightEnergy - fSpec.drainRate * drainMult * dt;
        this.flightEnergy = nextE > 0 ? nextE : 0;
      }

      if (this.flightEnergy <= 0.005) {
        this.flightEnergy = 0;
        this.setFlying(false);
      } else {
        // Horizontal forward & left unit vectors from heading
        const hxW = Math.sin(this.lastHeading);
        const hzW = Math.cos(this.lastHeading);
        const lxW = hzW;
        const lzW = -hxW;
        const vFwd = vel.x * hxW + vel.z * hzW;
        const vSide = vel.x * lxW + vel.z * lzW;

        // Liftoff timer (automatically lifts car to ~2.5 m hover when toggled on the ground)
        if (ascendReq > 0.1 || descendReq > 0.1) {
          this.flightLiftoffTimer = 0;
        } else if (this.flightLiftoffTimer > 0) {
          this.flightLiftoffTimer = this.flightLiftoffTimer > dt ? this.flightLiftoffTimer - dt : 0;
        }

        // Smooth touchdown auto-disengage when descending onto road or skyscraper rooftop
        if (descendReq > 0.25 && this.altitude < 0.65 && vel.y <= 0.6 && vel.y >= -4.8) {
          this.setFlying(false);
        } else {
          // 1. Vertical velocity servo with automatic ground-proximity landing flare + soft ceiling above 240 m AGL
          let targetVy = 0;
          if (ascendReq > 0.02) {
            targetVy = ascendReq * fSpec.climbSpeed;
          } else if (descendReq > 0.02) {
            const maxSink = this.altitude < 6 ? 2.2 + (this.altitude / 6) * 15.8 : 18;
            targetVy = -descendReq * maxSink;
          } else if (this.flightLiftoffTimer > 0 && this.altitude < 2.6) {
            targetVy = clamp((2.6 - this.altitude) * 3.0, 0.4, 6.2);
          } else if (this.altitude < 0.85) {
            // Subtle ground-effect hover cushion so belly never scrapes while hovering low
            targetVy = clamp((0.85 - this.altitude) * 2.2, 0, 2.0);
          }

          let ceilPull = 0;
          if (this.altitude > FLIGHT_CEILING_START) {
            const over = this.altitude - FLIGHT_CEILING_START;
            const ceilFrac = clamp(over / FLIGHT_CEILING_SPAN, 0, 1);
            if (targetVy > 0) targetVy *= 1 - ceilFrac;
            ceilPull = -over * 1.15;
          }

          const vertAccel = clamp((targetVy - vel.y) * 5.2 + ceilPull, -26, 36);
          const fWorldY = G + vertAccel;

          // 2. Forward / air-brake / reverse flight propulsion & carved lateral anti-skid
          const fThrottle = clamp(controls.throttle, 0, 1);
          const fBrake = clamp(controls.brake, 0, 1);
          const maxFlightSpeed = fSpec.maxSpeed * (canBoost ? 1.2 : 1.0);
          let fwdAccel = 0;
          if (fThrottle > 0.02) {
            // Slight feedforward (+2.2 m/s) offsets aero drag so cruise reaches true maxFlightSpeed cleanly
            const desiredFwd = (maxFlightSpeed + 2.2) * fThrottle;
            fwdAccel = clamp((desiredFwd - vFwd) * 1.65, -8, canBoost ? 34 : 24);
          } else if (fBrake > 0.02) {
            if (vFwd > 1.5) {
              fwdAccel = -clamp(vFwd * 2.2, 6, 30) * fBrake;
            } else {
              fwdAccel = clamp((-18 * fBrake - vFwd) * 2.0, -14, 14);
            }
          } else {
            // Smooth aerial coasting drag to hover
            fwdAccel = -vFwd * 0.65;
          }
          const sideAccel = -vSide * 2.4;

          const fWorldX = hxW * fwdAccel + lxW * sideAccel;
          const fWorldZ = hzW * fwdAccel + lzW * sideAccel;

          // Convert desired felt world acceleration into body-axis forces (exact mass per axis!)
          const aBodyX = ux * fWorldX + uy * fWorldY + uz * fWorldZ;
          const aBodyY = vx * fWorldX + vy * fWorldY + vz * fWorldZ;
          const aBodyZ = wx * fWorldX + wy * fWorldY + wz * fWorldZ;
          const bodyVertMass = groundedCount === 0 ? this.sprungMass : spec.mass;
          forceX += aBodyX * spec.mass;
          forceY += aBodyY * bodyVertMass;
          forceZ += aBodyZ * spec.mass;

          // Live thruster output (0..1) for glowing hover jets & audio hum
          const targetThrust = clamp(
            0.42 + (vertAccel / 24) * 0.46 + fThrottle * 0.12 + (canBoost ? 0.16 : 0),
            0.08,
            1,
          );
          this.flightThrust += (targetThrust - this.flightThrust) * (1 - Math.exp(-dt / 0.08));

          // 3. Banked Aerial Turning & Critically-Damped PD Attitude Stabilization (skipped during Sideflip roll)
          if (!this.sideflipActive) {
            const steer = clamp(controls.steer, -1, 1);
            const targetYawRate = steer * FLIGHT_YAW_RATE;
            const speedBank = 0.45 + 0.55 * smoothstep(2, 22, Math.abs(vFwd));
            const targetRoll = -steer * FLIGHT_MAX_BANK * speedBank;
            const pitchDeg = clamp(
              -fThrottle * 9.5 + fBrake * 9.0 + ascendReq * 7.5 - descendReq * 6.5,
              -11,
              11,
            );
            const targetPitch = (pitchDeg * Math.PI) / 180;

            const curPitch = Math.asin(clamp(wy, -1, 1));
            const curRoll = Math.atan2(uy, vy);
            const rollErr = wrapAngle(targetRoll - curRoll);
            const pitchErr = curPitch - targetPitch;

            // Project desired world-Y yaw rate into body frame so banked turns stay horizon-level!
            const wantAngX = uy * targetYawRate;
            const wantAngY = vy * targetYawRate;
            const wantAngZ = wy * targetYawRate;

            const I = spec.inertia;
            torqueX += (42 * pitchErr + 13 * (wantAngX - angX)) * I.x;
            torqueY += 10.5 * (wantAngY - angY) * this.yawInertia;
            torqueZ += (56 * rollErr + 15 * (wantAngZ - angZ)) * I.z;
          }
        }
      }
    } else {
      // Not flying: fast ground recharge (~2.5 s Cybercab / ~3.1 s others) or gentle glide regen mid-air
      const recharge = groundedCount > 0 ? fSpec.rechargeRate : FLIGHT_GLIDE_REGEN;
      const nextE = this.flightEnergy + recharge * dt;
      this.flightEnergy = nextE < 1 ? nextE : 1;
      if (this.flightThrust > 0) {
        this.flightThrust *= Math.exp(-dt / 0.14);
        if (this.flightThrust < 1e-4) this.flightThrust = 0;
      }

      // Gentle gyro-leveling & safe air-drag landing cushion after flight runs out or post-sideflip drop
      if (groundedCount >= 2) {
        this.flightGlidingDown = false;
        this.postFlipCushion = 0;
      } else if (groundedCount === 0 && !this.sideflipActive) {
        if (this.flightGlidingDown) {
          const curPitch = Math.asin(clamp(wy, -1, 1));
          const curRoll = Math.atan2(uy, vy);
          const I = spec.inertia;
          torqueX += (30 * curPitch - 12 * angX) * I.x;
          torqueZ += (-34 * curRoll - 13 * angZ) * I.z;
          // Emergency antigrav descent: brisk ~8 m/s high up, flaring smoothly to ~3.4 m/s near touchdown
          const safeSink = this.altitude < 8 ? 2.5 + (this.altitude / 8) * 5.5 : 8.0;
          if (vel.y < -safeSink) {
            const cushionAcc = clamp((-vel.y - safeSink) * 10.5, 0, 28);
            forceX += uy * cushionAcc * spec.mass;
            forceY += vy * cushionAcc * spec.mass;
            forceZ += wy * cushionAcc * spec.mass;
          }
        } else if (this.postFlipCushion > 0) {
          this.postFlipCushion = this.postFlipCushion > dt ? this.postFlipCushion - dt : 0;
          const curPitch = Math.asin(clamp(wy, -1, 1));
          const curRoll = Math.atan2(uy, vy);
          const I = spec.inertia;
          torqueX += (32 * curPitch - 12 * angX) * I.x;
          torqueZ += (-36 * curRoll - 13 * angZ) * I.z;
          // Brisk fall above 2.2 m, then crisp antigrav landing flare so all 4 wheels stick with zero bounce or crush
          const safeFall = this.altitude < 2.2 ? 1.9 + (this.altitude / 2.2) * 4.1 : 6.0;
          if (vel.y < -safeFall) {
            const cushionAcc = clamp((-vel.y - safeFall) * 14.0, 0, 32);
            forceX += uy * cushionAcc * spec.mass;
            forceY += vy * cushionAcc * spec.mass;
            forceZ += wy * cushionAcc * spec.mass;
          }
        }
      }
    }

    // --- Brakes, engine and drivetrain
    const braking = controls.brake > 0.02;
    const onDirt = this.surfaceKind === 'dirt';
    const absVbz = vbz < 0 ? -vbz : vbz;
    pack[0] = absVbz;
    pack[1] = dt;
    this.abs.updatePacked(this.absEnabled, braking, this.tires, pack, onDirt);

    pack[0] = vbz;
    pack[1] = dt;
    pack[2] = angY;
    pack[3] = Math.atan2(vbx, absVbz);
    pack[4] = (wheels[0].steerAngle + wheels[1].steerAngle) * 0.5;
    pack[5] = spec.front.z - spec.rear.z;
    this.esc.updatePacked(this.tcEnabled, pack, this._driveMode, onDirt);

    const brakeTorque = this._brakeTorque;
    const before = this._before;
    const ws = this.wheelSpeeds;
    const brakeHeat = this.brakeHeat;
    const airborneFlight = this.flying && groundedCount === 0;
    for (let i = 0; i < 4; i++) {
      const dmg = this.damage.wheels[i];
      const axle = wheels[i].axle;
      const driverBrake = airborneFlight
        ? 18
        : controls.brake * axle.brakeTorque * this.abs.pressure[i] +
          controls.handbrake * axle.handbrakeTorque;
      brakeTorque[i] = (dmg.lost ? 40 : dmg.rub) + (airborneFlight ? 0 : this.esc.brakes[i]) + driverBrake;
      const wAbs = ws[i] < 0 ? -ws[i] : ws[i];
      const heatIn = airborneFlight ? 0 : (driverBrake * wAbs) / (axle.brakeTorque * 85);
      const cool = (0.06 + 0.008 * absVbz) * brakeHeat[i];
      brakeHeat[i] = clamp(brakeHeat[i] + (0.85 * heatIn - cool) * dt, 0, 1);
      before[i] = ws[i];
    }
    const engineSpeedBefore = this.drivetrain.engine.omega;
    const topLimit = spec.topSpeed ? spec.topSpeed * (canBoost ? 1.18 : 1) : 0;
    const governor = topLimit > 0 ? clamp((topLimit + 1 - vbz) / 1.5, 0, 1) : 1;
    this.tc.updatePacked(this.tcEnabled, this.tires, pack, this._driveMode, this.isAwd, onDirt);
    const throttleReq = canBoost && controls.throttle < 0.92 ? 0.92 : controls.throttle;
    const throttle = airborneFlight ? 0 : throttleReq * governor * this.esc.throttle * this.tc.factor;
    pack[0] = this.drivetrain.engine.charge;
    pack[1] = dt;
    this.damage.updatePacked(pack);
    this.drivetrain.engine.health = pack[2];
    pack[0] = throttle;
    pack[1] = dt;
    this.drivetrain.updatePacked(pack, ws, this.wheelInertias, roadTorque, brakeTorque);

    // --- Exhaust backfire & turbo blow-off valve telemetry
    if (this.backfire > 0) {
      this.backfire *= Math.exp(-dt / 0.09);
      if (this.backfire < 1e-4) this.backfire = 0;
    }
    if (this.bovPulse > 0) {
      this.bovPulse *= Math.exp(-dt / 0.14);
      if (this.bovPulse < 1e-4) this.bovPulse = 0;
    }
    if (this.backfireCooldown > 0) this.backfireCooldown -= dt;

    const curGear = this.drivetrain.gear;
    const rpm = this.drivetrain.engine.omega * RPM;
    const curBoost = this.drivetrain.engine.boost;
    if (!spec.engine.electric) {
      if (curGear > this.prevGear && this.prevGear >= 1 && rpm > spec.engine.redlineRpm * 0.6) {
        if (this.backfire < 0.9) this.backfire = 0.9;
        if (spec.engine.turbo && this.recentBoost > 0.65) {
          const bp = clamp((this.recentBoost - 0.45) * 1.6, 0.35, 0.9);
          if (this.bovPulse < bp) this.bovPulse = bp;
        }
      } else if (curGear < this.prevGear && curGear >= 1 && rpm > spec.engine.redlineRpm * 0.56) {
        if (this.backfire < 0.72) this.backfire = 0.72;
      }

      if (this.recentThrottle > 0.6 && controls.throttle < 0.16) {
        if (rpm > 4500 && this.backfireCooldown <= 0) {
          if (this.backfire < 0.88) this.backfire = 0.88;
          this.backfireCooldown = 0.28;
        }
        if (spec.engine.turbo && this.recentBoost > 0.58) {
          const bp = clamp((this.recentBoost - 0.4) * 1.65, 0.4, 1);
          if (this.bovPulse < bp) this.bovPulse = bp;
          this.recentBoost = 0;
        }
        this.recentThrottle = controls.throttle;
      } else {
        const decayedT = this.recentThrottle - 3.5 * dt;
        this.recentThrottle = controls.throttle > decayedT ? controls.throttle : (decayedT > 0 ? decayedT : 0);
      }
    }
    const decayedB = this.recentBoost - 2.5 * dt;
    this.recentBoost = curBoost > decayedB ? curBoost : (decayedB > 0 ? decayedB : 0);
    this.prevGear = curGear;

    // Spinning up parts pushes back on the body: wheels pitch it, the crankshaft rocks it.
    const invDt = 1 / dt;
    for (let i = 0; i < 4; i++) {
      const rx = -this.wheelInertias[i] * (ws[i] - before[i]) * invDt;
      const ax = axles[i];
      torqueX += ax.x * rx;
      torqueY += ax.y * rx;
      torqueZ += ax.z * rx;
    }
    const kick = spec.engine.inertia * (this.drivetrain.engine.omega - engineSpeedBefore) * invDt;
    if (spec.engine.transverse) torqueX -= kick;
    else torqueZ -= kick;

    // --- Aerodynamics
    const airspeed = Math.sqrt(vbx * vbx + vby * vby + vbz * vbz);
    const dragFactor = -0.5 * AIR_DENSITY * airspeed * spec.aero.dragArea;
    const dfx = vbx * dragFactor;
    const dfy = vby * dragFactor;
    const dfz = vbz * dragFactor;
    const aeroY = spec.aero.height - spec.cgHeight;
    forceX += dfx;
    forceY += dfy;
    forceZ += dfz;
    torqueX += aeroY * dfz;
    torqueZ -= aeroY * dfx;
    const dynamic = 0.5 * AIR_DENSITY * vbz * vbz * (1 - this.flightBlend);
    const liftF = dynamic * spec.aero.liftAreaFront;
    const liftR = dynamic * spec.aero.liftAreaRear;
    forceY += liftF + liftR;
    torqueX -= spec.front.z * liftF + spec.rear.z * liftR;

    this._force.x = forceX;
    this._force.y = forceY;
    this._force.z = forceZ;
    this._torque.x = torqueX;
    this._torque.y = torqueY;
    this._torque.z = torqueZ;

    pack[0] = vbx;
    pack[1] = vby;
    pack[2] = vbz;
    pack[3] = dt;
    this.collidePacked();

    // --- Body acceleration. Unsprung mass is carried along in the car's plane but not vertically.
    const total = spec.mass;
    const axBody = this._force.x / total;
    const ayBody = this._force.y / this.sprungMass;
    const azBody = this._force.z / total;
    this.acceleration.x = axBody;
    this.acceleration.y = ayBody;
    this.acceleration.z = azBody;

    const accX = axBody - uy * G;
    const accY = ayBody - vy * G;
    const accZ = azBody - wy * G;

    const I = spec.inertia;
    const alphaX = (this._torque.x - (I.z - this.yawInertia) * angY * angZ) / I.x;
    const alphaY = (this._torque.y - (I.x - I.z) * angZ * angX) / this.yawInertia;
    const alphaZ = (this._torque.z - (this.yawInertia - I.x) * angX * angY) / I.z;

    // --- Wheel travel, relative to the accelerating body
    for (let i = 0; i < 4; i++) {
      if (this.damage.wheels[i].lost) continue;
      const wheel = wheels[i];
      if (!wheel.onGround && (this.flying || this.sideflipActive)) {
        wheel.travel *= Math.exp(-dt * 12);
        wheel.travelRate = 0;
        wheel.spinAngle = (wheel.spinAngle + ws[i] * dt) % TWO_PI;
        continue;
      }
      const harmOff = this.damage.wheels[i].offset;
      const hx = wheel.side * wheel.axle.halfTrack + harmOff.x;
      const hy = wheel.hubY + wheel.travel + harmOff.y;
      const hz = wheel.axle.z + harmOff.z;
      const crossAlphaY = alphaZ * hx - alphaX * hz;
      const whx = angY * hz - angZ * hy;
      const whz = angX * hy - angY * hx;
      const centY = angZ * whx - angX * whz;
      const bodyAccel = accY + crossAlphaY + centY;
      const relative = wheelForce[i] / wheel.axle.unsprungMass - G * vy - bodyAccel;
      wheel.travelRate += relative * dt;
      wheel.travel += wheel.travelRate * dt;
      wheel.spinAngle = (wheel.spinAngle + ws[i] * dt) % TWO_PI;
    }

    // --- Integrate the body (semi-implicit Euler)
    vel.x += (ux * accX + vx * accY + wx * accZ) * dt;
    vel.y += (uy * accX + vy * accY + wy * accZ) * dt;
    vel.z += (uz * accX + vz * accY + wz * accZ) * dt;
    pos.x += vel.x * dt;
    pos.y += vel.y * dt;
    pos.z += vel.z * dt;

    if (this.sideflipActive) {
      if (this.contacts > 0 && this.sideflipElapsed > 0.08) {
        // Real obstacle collision mid-roll: hand back cleanly to rigid-body crash physics
        this.sideflipActive = false;
        this.sideflipProgress = 0;
        const nwX = angX + alphaX * dt;
        const nwY = angY + alphaY * dt;
        const nwZ = angZ + alphaZ * dt;
        w.x = nwX;
        w.y = nwY;
        w.z = nwZ;
        const q = this.orientation;
        const bx = nwX * dt * 0.5;
        const by = nwY * dt * 0.5;
        const bz = nwZ * dt * 0.5;
        const qx = q.x;
        const qy = q.y;
        const qz = q.z;
        const qw = q.w;
        const nqx = qx + qw * bx + qy * bz - qz * by;
        const nqy = qy + qw * by + qz * bx - qx * bz;
        const nqz = qz + qw * bz + qx * by - qy * bx;
        const nqw = qw - qx * bx - qy * by - qz * bz;
        const qLen = Math.sqrt(nqx * nqx + nqy * nqy + nqz * nqz + nqw * nqw);
        const invQ = qLen > 0 ? 1 / qLen : 1;
        q.set(nqx * invQ, nqy * invQ, nqz * invQ, nqw * invQ);
      } else {
        this.sideflipElapsed += dt;
        const dur = this.sideflipDuration;
        const u = this.sideflipElapsed < dur ? this.sideflipElapsed / dur : 1;
        this.sideflipProgress = u;
        if (this.flying) {
          this.sideflipHeading += clamp(controls.steer, -1, 1) * 0.85 * dt;
        }
        // Smooth C2 raised-cosine profile: exact 0 -> 360 deg with zero angular velocity at start & end
        const twoPiU = TWO_PI * u;
        const rollAngle = -this.sideflipDir * (twoPiU - Math.sin(twoPiU));
        const rollRate = (-this.sideflipDir * TWO_PI * (1 - Math.cos(twoPiU))) / dur;
        const h2 = this.sideflipHeading * 0.5;
        this._flipYawQ.set(0, Math.sin(h2), 0, Math.cos(h2));
        const levelBlend = smoothstep(0, 0.16, u);
        this._flipLevelQ.copy(this._flipStartQ).slerp(this._flipYawQ, levelBlend);
        const r2 = rollAngle * 0.5;
        this._flipRollQ.set(0, 0, Math.sin(r2), Math.cos(r2));
        this.orientation.copy(this._flipLevelQ).multiply(this._flipRollQ).normalize();
        w.set(0, this.flying ? clamp(controls.steer, -1, 1) * 0.85 : 0, rollRate);
        if (u >= 1) {
          this.sideflipActive = false;
          this.sideflipProgress = 0;
          this.orientation.copy(this._flipYawQ);
          w.set(0, 0, 0);
          if (this.sideflipWasGround && !this.flying) {
            this.postFlipCushion = 1.4;
          }
        }
      }
    } else {
      const nwX = angX + alphaX * dt;
      const nwY = angY + alphaY * dt;
      const nwZ = angZ + alphaZ * dt;
      w.x = nwX;
      w.y = nwY;
      w.z = nwZ;

      const q = this.orientation;
      const bx = nwX * dt * 0.5;
      const by = nwY * dt * 0.5;
      const bz = nwZ * dt * 0.5;
      const qx = q.x;
      const qy = q.y;
      const qz = q.z;
      const qw = q.w;
      const nqx = qx + qw * bx + qy * bz - qz * by;
      const nqy = qy + qw * by + qz * bx - qx * bz;
      const nqz = qz + qw * bz + qx * by - qy * bx;
      const nqw = qw - qx * bx - qy * by - qz * bz;
      const qLen = Math.sqrt(nqx * nqx + nqy * nqy + nqz * nqz + nqw * nqw);
      const invQ = qLen > 0 ? 1 / qLen : 1;
      q.set(nqx * invQ, nqy * invQ, nqz * invQ, nqw * invQ);
    }

    this.obstacles.step(this.ground, dt);
    this.parts.step(this.pulse, this.ground, this.obstacles, dt);
  }

  /** Hub centre in car axes, including suspension travel and crash damage */
  hubPosition(wheel: Wheel, out?: Vector3) {
    const off = this.damage.wheels[wheel.index].offset;
    const res = out ?? new Vector3();
    return res.set(
      wheel.side * wheel.axle.halfTrack + off.x,
      wheel.hubY + wheel.travel + off.y,
      wheel.axle.z + off.z,
    );
  }

  /** How fast the car drives straight at the kerb around a point. Brushing along one is harmless. */
  private kerbSpeed(atX: number, atZ: number) {
    // Averaged over a ring, as a map may draw a slanting kerb in small steps
    let sx = 0;
    let sz = 0;
    const sample = this._kerbSample;
    for (let i = 0; i < 12; i++) {
      const dx = KERB_COS[i];
      const dz = KERB_SIN[i];
      const g = this.ground.sample(atX + 0.6 * dx, atZ + 0.6 * dz, sample);
      const height = g.kerb ? g.kerb.height : g.height;
      sx += height * dx;
      sz += height * dz;
    }
    const norm = Math.sqrt(sx * sx + sz * sz);
    return Math.abs(this.velocity.x * sx + this.velocity.z * sz) / (norm > 1e-6 ? norm : 1e-6);
  }

  /** Let the air out, then throw the tyre off the rim in strips as it rolls. */
  private deflate(wheel: Wheel, sidewall: number, dt: number) {
    const { tire, index } = wheel;
    const harm = this.damage.wheels[index];
    const rolling = Math.abs(this.wheelSpeeds[index]) * tire.radius;
    // It stays on at walking pace, and is gone after some 300 m at speed
    const nextCarcass = harm.carcass - (rolling * smoothstep(3, 14, rolling) * dt) / 300;
    harm.carcass = nextCarcass > 0 ? nextCarcass : 0;
    const target = sidewall * (1 - 0.42 * harm.carcass);
    const alpha = 1 - Math.exp(-dt / 0.05);
    harm.sag += (target - harm.sag) * alpha;
    tire.flat += (1 - tire.flat) * alpha;
    tire.radius = tire.spec.radius - harm.sag;
    if (harm.carcass < 0.2 && wheel.onGround) wheel.scrape = this.speed;
  }

  /** A corner that lost its wheel drops onto the brake disc and scrapes along. */
  private slideOnHub(wheel: Wheel, vbx: number, vby: number, vbz: number) {
    wheel.travel = wheel.travelRate = wheel.load = 0;
    wheel.onGround = false;
    wheel.force.set(0, 0, 0);
    wheel.tire.update(0, 0, 0, 0, 0, 0, 0);
    const off = this.damage.wheels[wheel.index].offset;
    const ux = this._ux;
    const uy = this._uy;
    const uz = this._uz;
    const vx = this._vx;
    const vy = this._vy;
    const vz = this._vz;
    const wx = this._wx;
    const wy = this._wy;
    const wz = this._wz;

    const atX = wheel.side * wheel.axle.halfTrack + off.x - uy * DISC_RADIUS;
    const atY = wheel.hubY + off.y - vy * DISC_RADIUS;
    const atZ = wheel.axle.z + off.z - wy * DISC_RADIUS;

    const cwx = this.position.x + ux * atX + vx * atY + wx * atZ;
    const cwy = this.position.y + uy * atX + vy * atY + wy * atZ;
    const cwz = this.position.z + uz * atX + vz * atY + wz * atZ;
    wheel.contact.set(cwx, cwy, cwz);

    const g = this.sampleGroundAt(cwx, cwy, cwz, this._groundSample);
    const gnx = g.normal.x;
    const gny = g.normal.y;
    const gnz = g.normal.z;
    const depth = (g.height - cwy) * gny;
    if (depth <= 0) return;

    const nx = ux * gnx + uy * gny + uz * gnz;
    const ny = vx * gnx + vy * gny + vz * gnz;
    const nz = wx * gnx + wy * gny + wz * gnz;

    const ang = this.angularVelocity;
    let svx = ang.y * atZ - ang.z * atY + vbx;
    let svy = ang.z * atX - ang.x * atZ + vby;
    let svz = ang.x * atY - ang.y * atX + vbz;
    const vn = svx * nx + svy * ny + svz * nz;
    const push = clamp(220_000 * depth - 7000 * vn, 0, 60_000);
    svx -= nx * vn;
    svy -= ny * vn;
    svz -= nz * vn;
    const scrape = Math.sqrt(svx * svx + svy * svy + svz * svz);
    wheel.scrape = scrape;
    wheel.contact.y += depth;
    wheel.normal.set(gnx, gny, gnz);
    wheel.surface = g.kind;
    wheel.groundKind = g.kind;
    const drag = (-0.45 * push) / (scrape > 0.1 ? scrape : 0.1);
    this.applyForce(nx * push + svx * drag, ny * push + svy * drag, nz * push + svz * drag, atX, atY, atZ);
  }

  // Scratch fields for zero-boxing touchNode()
  private _tnAtX = 0;
  private _tnAtY = 0;
  private _tnAtZ = 0;
  private _tnDepth = 0;
  private _tnFriction = 0;
  private _tnVbx = 0;
  private _tnVby = 0;
  private _tnVbz = 0;
  private _tnNarrow = 0;
  private _tnDt = 0;

  private touchNode(node: CrushNode, obstacle: Obstacle | null, touchIdx: number) {
    const atX = this._tnAtX;
    const atY = this._tnAtY;
    const atZ = this._tnAtZ;
    const depth = this._tnDepth;
    const friction = this._tnFriction;
    const vbx = this._tnVbx;
    const vby = this._tnVby;
    const vbz = this._tnVbz;
    const narrow = this._tnNarrow;
    const dt = this._tnDt;
    const ux = this._ux;
    const uy = this._uy;
    const uz = this._uz;
    const vx = this._vx;
    const vy = this._vy;
    const vz = this._vz;
    const wx = this._wx;
    const wy = this._wy;
    const wz = this._wz;
    const normal = this._colNormal;
    const nwx = normal.x;
    const nwy = normal.y;
    const nwz = normal.z;
    const nbx = ux * nwx + uy * nwy + uz * nwz;
    const nby = vx * nwx + vy * nwy + vz * nwz;
    const nbz = wx * nwx + wy * nwy + wz * nwz;
    const normalBody = this._colNormalBody;
    normalBody.x = nbx;
    normalBody.y = nby;
    normalBody.z = nbz;

    const ang = this.angularVelocity;
    let rvx = ang.y * atZ - ang.z * atY + vbx;
    let rvy = ang.z * atX - ang.x * atZ + vby;
    let rvz = ang.x * atY - ang.y * atX + vbz;
    const point = this._colPoint;
    if (obstacle && obstacle.awake) {
      const obsVel = this._colObsVel;
      obstacle.velocityAt(point, obsVel);
      rvx -= ux * obsVel.x + uy * obsVel.y + uz * obsVel.z;
      rvy -= vx * obsVel.x + vy * obsVel.y + vz * obsVel.z;
      rvz -= wx * obsVel.x + wy * obsVel.y + wz * obsVel.z;
    }
    // Light objects get a softer contact, or they would be flung by the integrator.
    const mass = obstacle ? obstacle.mass : Infinity;
    const baseStiff = node.core ? CORE_STIFFNESS : CONTACT_STIFFNESS;
    const massStiff = mass * 4000;
    const stiffness = baseStiff < massStiff ? baseStiff : massStiff;
    const vn = rvx * nbx + rvy * nby + rvz * nbz;
    const spring = this.bodywork.press(node, depth, stiffness, normalBody, narrow);
    // Crumpled metal gives back little of what it absorbed.
    const recovery = vn > 0.05 ? 0.4 : 1;
    const damp = mass * 8 < 2500 ? mass * 8 : 2500;
    const push = recovery * clamp(spring - damp * vn, 0, spring * 1.3);
    let sx = rvx - nbx * vn;
    let sy = rvy - nby * vn;
    let sz = rvz - nbz * vn;
    // Against a wall, crumpled metal shears up and down easily: the tail can rise.
    if (obstacle && Math.abs(nwy) < 0.5) {
      const upDot = sx * uy + sy * vy + sz * wy;
      sx -= 0.9 * upDot * uy;
      sy -= 0.9 * upDot * vy;
      sz -= 0.9 * upDot * wy;
    }
    const slideLen = Math.sqrt(sx * sx + sy * sy + sz * sz);
    const drag = (-friction * push) / (slideLen > 1 ? slideLen : 1);
    const fx = nbx * push + sx * drag;
    const fy = nby * push + sy * drag;
    const fz = nbz * push + sz * drag;
    this._force.x += fx;
    this._force.y += fy;
    this._force.z += fz;
    this._torque.x += atY * fz - atZ * fy;
    this._torque.y += atZ * fx - atX * fz;
    this._torque.z += atX * fy - atY * fx;
    this._colContacts++;
    this._colTotX += fx;
    this._colTotY += fy;
    this._colTotZ += fz;
    if (obstacle) {
      this._touchingLoads[touchIdx] += push;
      if (obstacle.movable) {
        const wfx = -(ux * fx + vx * fy + wx * fz);
        const wfy = -(uy * fx + vy * fy + wy * fz);
        const wfz = -(uz * fx + vz * fy + wz * fz);
        obstacle.pushScalar(wfx, wfy, wfz, point.x, point.y, point.z, dt);
      }
    }
    if (push > this._colStrongest) {
      this._colStrongest = push;
      this.crash.point.x = point.x;
      this.crash.point.y = point.y;
      this.crash.point.z = point.z;
    }
  }

  /** Bodywork against obstacles, and against the ground when rolled or bottomed out. */
  private collidePacked() {
    const vbx = this._pack[0];
    const vby = this._pack[1];
    const vbz = this._pack[2];
    const dt = this._pack[3];
    if (this.sinceSearch-- <= 0) {
      this.sinceSearch = 20;
      const searchRange = this.spec.body ? 4.8 : 4;
      this.obstacles.nearInto(this.position.x, this.position.z, searchRange, this.nearby);
    }

    const { bodywork, position } = this;
    const px = position.x;
    const py = position.y;
    const pz = position.z;
    const ux = this._ux;
    const uy = this._uy;
    const uz = this._uz;
    const vx = this._vx;
    const vy = this._vy;
    const vz = this._vz;
    const wx = this._wx;
    const wy = this._wy;
    const wz = this._wz;

    const upright = vy > 0.6;
    const narrow = clamp(Math.pow(27 / (this.contacts > 1 ? this.contacts : 1), 0.35), 1, 1.8);
    const ang = this.angularVelocity;
    const angX = ang.x;
    const angY = ang.y;
    const angZ = ang.z;

    // Filter `nearby` against the car's world AABB before looping over all ~279 bodywork nodes!
    const nearby = this.nearby;
    const nearbyLen = nearby.length;
    const touching = this._touching;
    const touchingCentres = this._touchingCentres;
    let touchingCount = 0;

    if (nearbyLen > 0) {
      bodywork.ensureBounds();
      const lcx = 0.5 * (bodywork.minX + bodywork.maxX);
      const lcy = 0.5 * (bodywork.minY + bodywork.maxY);
      const lcz = 0.5 * (bodywork.minZ + bodywork.maxZ);
      const lhx = 0.5 * (bodywork.maxX - bodywork.minX) + 0.02;
      const lhy = 0.5 * (bodywork.maxY - bodywork.minY) + 0.02;
      const lhz = 0.5 * (bodywork.maxZ - bodywork.minZ) + 0.02;

      const wcx = px + ux * lcx + vx * lcy + wx * lcz;
      const wcy = py + uy * lcx + vy * lcy + wy * lcz;
      const wcz = pz + uz * lcx + vz * lcy + wz * lcz;
      const whx = Math.abs(ux) * lhx + Math.abs(vx) * lhy + Math.abs(wx) * lhz;
      const why = Math.abs(uy) * lhx + Math.abs(vy) * lhy + Math.abs(wy) * lhz;
      const whz = Math.abs(uz) * lhx + Math.abs(vz) * lhy + Math.abs(wz) * lhz;

      for (let i = 0; i < nearbyLen; i++) {
        const o = nearby[i];
        if (o.broken) continue;
        if (o.movable) o.syncTransform();
        if (
          Math.abs(o.position.x - wcx) > o._aabbHX + whx ||
          Math.abs(o.position.y - wcy) > o._aabbHY + why ||
          Math.abs(o.position.z - wcz) > o._aabbHZ + whz
        ) {
          continue;
        }
        touching[touchingCount] = o;
        if (touchingCount >= touchingCentres.length) touchingCentres.push(new Vector3());
        // Nearest point on the car's centre line z in [-0.4, 0.4]
        const odx = o.position.x - px;
        const ody = o.position.y - py;
        const odz = o.position.z - pz;
        const localZ = clamp(wx * odx + wy * ody + wz * odz, -0.4, 0.4);
        touchingCentres[touchingCount].set(px + wx * localZ, py + wy * localZ, pz + wz * localZ);
        touchingCount++;
      }
      if (touchingCount > this._touchingLoads.length) {
        this._touchingLoads = new Float64Array(touchingCount * 2);
      }
      for (let i = 0; i < touchingCount; i++) this._touchingLoads[i] = 0;
    }

    this._colContacts = 0;
    this._colStrongest = 0;
    this._colTotX = 0;
    this._colTotY = 0;
    this._colTotZ = 0;
    this._tnVbx = vbx;
    this._tnVby = vby;
    this._tnVbz = vbz;
    this._tnNarrow = narrow;
    this._tnDt = dt;
    const normal = this._colNormal;
    const point = this._colPoint;

    if (upright && touchingCount === 0) {
      // Fast path: upright driving with no obstacle touching the car's AABB — check only the 4 underside nodes!
      const underside = bodywork.undersideNodes;
      for (let ni = 0; ni < underside.length; ni++) {
        const node = underside[ni];
        const atX = node.rest.x + node.offset.x;
        const atY = node.rest.y + node.offset.y;
        const atZ = node.rest.z + node.offset.z;
        const wpx = px + ux * atX + vx * atY + wx * atZ;
        const wpy = py + uy * atX + vy * atY + wy * atZ;
        const wpz = pz + uz * atX + vz * atY + wz * atZ;
        const g = this.sampleGroundAt(wpx, wpy > py ? wpy : py, wpz, this._groundSample);
        const depth = (g.height - wpy) * g.normal.y;
        if (depth > 0) {
          point.x = wpx;
          point.y = wpy;
          point.z = wpz;
          normal.x = g.normal.x;
          normal.y = g.normal.y;
          normal.z = g.normal.z;
          this._tnAtX = atX;
          this._tnAtY = atY;
          this._tnAtZ = atZ;
          this._tnDepth = depth;
          this._tnFriction = 0.5;
          this.touchNode(node, null, -1);
        }
      }
    } else {
      const nodes = bodywork.nodes;
      for (let ni = 0; ni < nodes.length; ni++) {
        const node = nodes[ni];
        const checkGround = !upright || node.underside;
        const atX = node.rest.x + node.offset.x;
        const atY = node.rest.y + node.offset.y;
        const atZ = node.rest.z + node.offset.z;
        const wpx = px + ux * atX + vx * atY + wx * atZ;
        const wpy = py + uy * atX + vy * atY + wy * atZ;
        const wpz = pz + uz * atX + vz * atY + wz * atZ;
        point.x = wpx;
        point.y = wpy;
        point.z = wpz;
        for (let i = 0; i < touchingCount; i++) {
          const o = touching[i];
          if (o.broken) continue;
          const depth = o.probeCar(point, touchingCentres[i], normal);
          if (depth > 0) {
            this._tnAtX = atX;
            this._tnAtY = atY;
            this._tnAtZ = atZ;
            this._tnDepth = depth;
            this._tnFriction = 0.35;
            this.touchNode(node, o, i);
          }
        }
        if (checkGround) {
          const g = this.sampleGroundAt(wpx, wpy > py ? wpy : py, wpz, this._groundSample);
          const depth = (g.height - wpy) * g.normal.y;
          if (depth > 0) {
            normal.x = g.normal.x;
            normal.y = g.normal.y;
            normal.z = g.normal.z;
            this._tnAtX = atX;
            this._tnAtY = atY;
            this._tnAtZ = atZ;
            this._tnDepth = depth;
            this._tnFriction = 0.5;
            this.touchNode(node, null, -1);
          }
        }
      }
    }

    // Last resort for extreme speeds: a fixed pole never crosses the middle of the car.
    for (let i = 0; i < nearbyLen; i++) {
      const o = nearby[i];
      if (o.isBox || o.movable || o.broken) continue;
      const odx = o.position.x - px;
      const ody = o.position.y - py;
      const odz = o.position.z - pz;
      const localZ = clamp(wx * odx + wy * ody + wz * odz, -0.4, 0.4);
      const pcx = px + wx * localZ;
      const pcy = py + wy * localZ;
      const pcz = pz + wz * localZ;
      if (Math.abs(pcy - o.position.y) > o.hy) continue;
      const awX = pcx - o.position.x;
      const awZ = pcz - o.position.z;
      const awSq = awX * awX + awZ * awZ;
      const lim = o.hx + 0.4;
      if (awSq > lim * lim) continue;
      const invAw = awSq > 0 ? 1 / Math.sqrt(awSq) : 0;
      const nwx = awX * invAw;
      const nwz = awZ * invAw;
      const nbx = ux * nwx + uz * nwz;
      const nby = vx * nwx + vz * nwz;
      const nbz = wx * nwx + wz * nwz;

      const rdx = o.position.x - px;
      const rdy = pcy - py;
      const rdz = o.position.z - pz;
      const rx = ux * rdx + uy * rdy + uz * rdz;
      const ry = vx * rdx + vy * rdy + vz * rdz;
      const rz = wx * rdx + wy * rdy + wz * rdz;

      const closing = -(
        (angY * rz - angZ * ry + vbx) * nbx +
        (angZ * rx - angX * rz + vby) * nby +
        (angX * ry - angY * rx + vbz) * nbz
      );
      if (closing <= 0) continue;
      const armX = ry * nbz - rz * nby;
      const armY = rz * nbx - rx * nbz;
      const armZ = rx * nby - ry * nbx;
      const { inertia, mass } = this.spec;
      const give = 1 / mass + (armX * armX) / inertia.x + (armY * armY) / this.yawInertia + (armZ * armZ) / inertia.z;
      const mag = closing / give / 0.006; // brings it to rest in about 6 ms
      const sfx = nbx * mag;
      const sfy = nby * mag;
      const sfz = nbz * mag;
      this.applyForce(sfx, sfy, sfz, rx, ry, rz);
      this._colTotX += sfx;
      this._colTotY += sfy;
      this._colTotZ += sfz;
      this._colContacts++;
    }

    for (let i = 0; i < touchingCount; i++) {
      const o = touching[i];
      if (this._touchingLoads[i] > o.breakForce) o.broken = this.velocity.clone();
    }
    this.contacts = this._colContacts;
    const tx = this._colTotX;
    const ty = this._colTotY;
    const tz = this._colTotZ;
    this.recordCrash(Math.sqrt(tx * tx + ty * ty + tz * tz) / this.spec.mass, dt);
  }

  private recordCrash(deceleration: number, dt: number) {
    const c = this.crash;
    // 10 ms smoothing, close to how crash-test pulses are filtered
    this.pulse += (deceleration / G - this.pulse) * (1 - Math.exp(-dt / 0.01));
    if (deceleration > 0) {
      if (this.sinceContact > 0.4) {
        this.entrySpeed = this.speed;
        this.eventPeak = 0;
      }
      this.sinceContact = 0;
    } else {
      this.sinceContact += dt;
    }
    // Scrapes and rubbing after a crash should not replace it as the latest impact.
    if (this.sinceContact < 0.1 && this.pulse > Math.max(this.eventPeak, 1.5)) {
      this.eventPeak = c.peakG = this.pulse;
      c.speed = this.entrySpeed;
    }
    if (this.pulse > c.frameG) c.frameG = this.pulse;
  }

  /** Undo all damage on the spot. If the car is wedged into something, back it out first. */
  repair() {
    this.bodywork.repair();
    this.damage.repair();
    this.parts.repair();
    for (let i = 0; i < 4; i++) {
      const { tire } = this.wheels[i];
      tire.renew();
      tire.radius = tire.spec.radius;
    }
    // Put the wheels back on top of the road, not through it
    let maxSunk = -Infinity;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      this.hubPosition(w, this._hub).applyQuaternion(this.orientation).add(this.position);
      const s = this.sampleGroundAt(this._hub.x, this._hub.y, this._hub.z, this._groundSample).height + w.axle.tire.radius - this._hub.y;
      if (s > maxSunk) maxSunk = s;
    }
    if (maxSunk > 0.05) this.position.y += maxSunk;
    this.pulse = 0;
    this.crash.speed = 0;
    this.crash.peakG = 0;
    this.crash.frameG = 0;
    this.sinceContact = 1;
    this.sinceSearch = 0;
    this.brakeHeat[0] = this.brakeHeat[1] = this.brakeHeat[2] = this.brakeHeat[3] = 0;
    this.backfire = 0;
    this.bovPulse = 0;
    this.airborneTime = 0;
    this.wasAirborne = false;
    this.airPeakFallSpeed = 0;
    this.lastLandingImpact = 0;
    this.boosting = false;
    this.wasBoosting = false;
    this.sideflipActive = false;
    this.sideflipProgress = 0;
    this.flightGlidingDown = false;
    this.postFlipCushion = 0;

    const normal = this._colNormal;
    const away = this._hub;
    const invQ = _resetQ;
    const near = this.obstacles.nearInto(this.position.x, this.position.z, 4, this._touching);
    for (let k = 0; k < near.length; k++) {
      const o = near[k];
      invQ.copy(o.rotation).conjugate();
      away.subVectors(this.position, o.position).applyQuaternion(invQ);
      if (o.shape.kind === 'box') {
        // Leave through the face the middle of the car is on
        const throughX = Math.abs(away.x) - o.shape.half.x > Math.abs(away.z) - o.shape.half.z;
        away.set(throughX ? away.x : 0, 0, throughX ? 0 : away.z);
      }
      away.applyQuaternion(o.rotation).setY(0).normalize();
      for (let iter = 0; iter < 80; iter++) {
        let hit = false;
        const nodes = this.bodywork.nodes;
        for (let ni = 0; ni < nodes.length; ni++) {
          this._colPoint.copy(nodes[ni].rest).applyQuaternion(this.orientation).add(this.position);
          if (o.probe(this._colPoint, normal) > 0) {
            hit = true;
            break;
          }
        }
        if (!hit) break;
        this.position.addScaledVector(away, 0.05);
        this.velocity.set(0, 0, 0);
        this.angularVelocity.set(0, 0, 0);
      }
    }
  }
}
