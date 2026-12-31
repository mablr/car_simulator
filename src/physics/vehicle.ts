import { Quaternion, Vector3 } from 'three';
import { Aero } from './aero';
import { Abs, StabilityControl, TractionControl } from './assists';
import { Bodywork, CONTACT_STIFFNESS, CORE_STIFFNESS, type CrushNode } from './bodywork';
import { Brakes } from './brakes';
import { type AxleSpec, type CarSpec, yawInertia } from './carSpec';
import { Damage } from './damage';
import { Drivetrain } from './drivetrain';
import { createGroundSample, levelOf, SURFACE_ASPHALT, surfaceCode, type Ground, type GroundKind, type GroundSample } from './ground';
import { ObstacleSet, type Obstacle } from './obstacles';
import { Parts } from './parts';
import { roughnessAt } from './roughness';
import { At, Ruts, SoilWheel } from './soil';
import { soak, type Soaked } from './standing';
import { Timber } from './timber';
import { Tire } from './tire';
import { AIR_DENSITY, clamp, G, smoothstep } from './util';

export interface Controls {
  throttle: number; // 0..1
  brake: number; // 0..1
  /** Road-wheel angle request, -1 (right) .. 1 (left) */
  steer: number;
  handbrake: number; // 0..1
}

export class Wheel {
  readonly tire: Tire;
  readonly side: 1 | -1;
  /** Suspension travel from static ride height, + = compressed */
  travel = 0;
  travelRate = 0;
  spinAngle = 0;
  steerAngle = 0;
  /** Share of that which comes from toe, bump and the give of the bushes, rad */
  give = 0;
  camber = 0;
  load = 0;
  onGround = false;
  /** Seconds since the tyre was on something as steep as a kerb */
  sinceEdge = 1;
  /** With the tyre or the whole wheel gone: how fast bare metal scrapes over the road, m/s */
  scrape = 0;
  surface: GroundKind = 'asphalt';
  /** Per-wheel ground surface kind (mirrors `surface`, zero-alloc, used for dust/ruts telemetry) */
  groundKind: GroundKind = 'asphalt';
  /** World-space contact point and tyre force, for rendering */
  readonly contact = new Vector3();
  readonly normal = new Vector3(0, 1, 0);
  readonly force = new Vector3();
  /** The ground under it, where that gives way: `sink` is how deep it stands, `thrown` how much it throws up, m³/s */
  readonly soil = new SoilWheel();
  /** Water it pushes aside, m³/s */
  splash = 0;
  /** Unevenness of what it rolls on, 1 = class A */
  rough = 0;
  /** How far the ground reached into the tyre in the last step, m; negative in the air */
  private reached = 0;
  /** What of that is a step in the ground beside it, which it has not been pressed on to, m */
  private ledge = 0;
  /** Hub height in car axes at zero travel */
  readonly hubY: number;

  constructor(readonly index: number, readonly axle: AxleSpec, readonly sprungLoad: number, cgHeight: number) {
    this.tire = new Tire(axle.tire);
    this.side = index % 2 === 0 ? 1 : -1;
    const load = sprungLoad + axle.unsprungMass * G;
    this.hubY = axle.tire.radius - load / axle.tire.verticalStiffness - cgHeight;
  }

  /**
   * How far the tyre is squashed where the ground reaches `into` it. At the edge of a quay, or beside a bridge, that grows by
   * metres from one step to the next: a tyre squashed that far would throw the car over the houses. It is let up at walking pace.
   */
  squash(into: number, dt: number) {
    if (into > 0 && into - this.reached > LEDGE) this.ledge += into - Math.max(0, this.reached);
    this.reached = into;
    if (this.ledge > 0) this.ledge = Math.min(this.ledge - SHOW_OUT * dt, into);
    if (this.ledge < 0) this.ledge = 0;
    return into - this.ledge;
  }

  /** It has been put down somewhere else */
  settle() {
    this.reached = this.ledge = 0;
  }
}

/** Longest step the tyres and hubs are computed with, s */
const STEP = 1 / 1000;
/** How quickly bushes give way, s. Also keeps the toe they cause from chasing the force that causes it within one step. */
const BUSH = 0.005;
/** Speed at which something leaves what it should never have got into, m/s */
const SHOW_OUT = 0.4;
/** Ground that rises more than this in one step was not driven on to: nothing goes that fast, m */
const LEDGE = 0.15;
/** A wreck that gets no further than this, m and as the sine of half an angle, in so many seconds has come to rest... */
const [LINGERS, TURNS, WHILE] = [0.02, 0.02, 0.4];
/** ...unless something pushes it harder than this, m/s², and more than friction can hold */
const HOLDS = 1;
/** Bottom of the brake disc below the hub, which a car without that wheel slides on */
const DISC_RADIUS = 0.15;
/** Slope that counts as an edge, as the upward part of its normal */
const EDGE = 0.99;
const STEEP = Math.sqrt(1 / EDGE ** 2 - 1); // the same as a slope
/** Share of the sidewall that can be pressed flat before an edge pinches it against the rim */
const PINCH = 0.62;
/** Speed straight at a kerb below which a tyre survives it, m/s */
const KERB_SPEED = 21;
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

/** What the car has put into one fixed thing since somebody last emptied the list */
export interface Blow {
  on: Obstacle;
  /** Energy of the knock and of the rubbing along, J */
  work: number;
  rub: number;
  /** Sum of the pushes, N s; the two below are weighted by it */
  push: number;
  at: Vector3;
  normal: Vector3;
}

/**
 * Set a bit for each point that is in a box, see `Obstacle.seenFrom`. By itself, as this is what a crash asks most often: the browser
 * throws away what it has compiled once it meets a kind of thing it has not seen before, and here there are none but numbers.
 */
function mark(boxes: Float64Array, at: number, bit: number, spots: Float64Array, inside: Int32Array) {
  const ax = boxes[at], ay = boxes[at + 1], az = boxes[at + 2], ao = boxes[at + 3], ah = boxes[at + 4];
  const bx = boxes[at + 5], by = boxes[at + 6], bz = boxes[at + 7], bo = boxes[at + 8], bh = boxes[at + 9];
  const cx = boxes[at + 10], cy = boxes[at + 11], cz = boxes[at + 12], co = boxes[at + 13], ch = boxes[at + 14];
  for (let i = 0, n = 0; i < inside.length; i++, n += 3) {
    const x = spots[n], y = spots[n + 1], z = spots[n + 2];
    const a = ax * x + ay * y + az * z + ao;
    if (a >= ah || -a >= ah) continue;
    const b = bx * x + by * y + bz * z + bo;
    if (b >= bh || -b >= bh) continue;
    const c = cx * x + cy * y + cz * z + co;
    if (c < ch && -c < ch) inside[i] |= bit;
  }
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
  /** How wet the ground is, 0..1 */
  wet = 0;
  /** Depth of standing water under each wheel, m. Whoever knows the puddles writes it. */
  readonly puddle = [0, 0, 0, 0];
  /** Share of its load that the water under each wheel carries, 0..1: at 1 it floats and neither steers nor brakes */
  readonly swim = [0, 0, 0, 0];
  /** Grip under the car, 1 = dry asphalt: the ground and the water on it, wheels counted by the load they carry */
  footing = 1;
  /** Felt acceleration in car axes, m/s² (gravity excluded) */
  readonly acceleration = new Vector3();

  readonly wheels: Wheel[];
  readonly drivetrain: Drivetrain;
  readonly abs: Abs;
  readonly tc: TractionControl;
  readonly esc: StabilityControl;
  /** Disc temperatures, glow and smoke */
  readonly brakes: Brakes;
  /** Air: `aero.wake` is for whoever knows of cars ahead, see `wakeOf` */
  readonly aero: Aero;
  /** Where the wheels have pressed the ground, made when they first do */
  private ruts?: Ruts;
  absEnabled = true;
  /** Traction and stability control */
  tcEnabled = true;

  /** Dominant surface kind under grounded wheels ('dirt' if >= 2 wheels on dirt) */
  surfaceKind: GroundKind = 'asphalt';
  /** Smooth normalized dirt/gravel intensity, 0..1 (wheels on dirt × speed & slip) */
  dirtIntensity = 0;
  /** Sharp gravel stone-spray / roostertail intensity, 0..1 (wheelspin & hard slides on dirt) */
  gravelSpray = 0;

  readonly bodywork: Bodywork;
  readonly damage: Damage;
  readonly parts: Parts;
  /** What the car has run into since somebody last emptied the list */
  readonly blows: Blow[] = [];
  /**
   * The latest impact: speed when it began (m/s) and peak deceleration (g).
   * `frameG` is the peak since a listener last set it to 0; `point` is where, in the world.
   */
  readonly crash = { speed: 0, peakG: 0, frameG: 0, point: new Vector3(), on: null as Obstacle | null };
  private pulse = 0;
  private eventPeak = 0;
  private entrySpeed = 0;
  private sinceContact = 1;
  private contacts = 0;
  private readonly nearby: Obstacle[] = [];
  /** Those of them that are round and never give way */
  private readonly poles: Obstacle[] = [];
  private sinceSearch = 0;

  readonly wheelSpeeds = [0, 0, 0, 0];
  private readonly wheelInertias: Float64Array;
  private readonly tires: Tire[];
  private readonly sprungMass: number;
  private readonly unsprungMass: number;
  private readonly yawInertia: number;

  // Pre-allocated scratch buffers for zero-GC step() / collide()
  private readonly _wheelForce = new Float64Array(4);
  private readonly _roadTorque = new Float64Array(4);
  private readonly _brakeTorque = new Float64Array(4);
  private readonly _before = new Float64Array(4);
  private readonly _pack = new Float64Array(16);
  private readonly _rough = new Float64Array(3);
  private readonly _soilPack = new Float64Array(At.slots);
  private readonly _soaked: Soaked = { grip: 1, lift: 0, fade: 0, drag: 0, splash: 0 };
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
  /** Which of them come near the bodywork itself, and their boxes as `Obstacle.seenFrom` writes them */
  private readonly _close: number[] = [];
  private _boxes = new Float64Array(15 * 16);
  private readonly _pose = new Float64Array(12);
  private readonly _inside: Int32Array;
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

  /** How far each front wheel is turned, but for its toe, with the steering at `steered` */
  private readonly ackermann = new Float64Array(2);
  private steered = NaN;

  constructor(readonly spec: CarSpec, public ground: Ground, public obstacles = new ObstacleSet()) {
    const { front, rear } = spec;
    this.abs = new Abs(spec);
    this.tc = new TractionControl(spec);
    this.esc = new StabilityControl(spec);
    this.brakes = new Brakes(spec);
    this.abs.bite = this.brakes.bite;
    this.aero = new Aero(spec.aero);
    this.unsprungMass = 2 * (front.unsprungMass + rear.unsprungMass);
    this.sprungMass = spec.mass - this.unsprungMass;
    const wheelbase = front.z - rear.z;
    const frontCorner = (this.sprungMass * G * -rear.z) / wheelbase / 2;
    const rearCorner = (this.sprungMass * G * front.z) / wheelbase / 2;
    this.wheels = [0, 1, 2, 3].map(
      (i) => new Wheel(i, i < 2 ? front : rear, i < 2 ? frontCorner : rearCorner, spec.cgHeight),
    );
    this.tires = this.wheels.map((w) => w.tire);
    this.bodywork = new Bodywork(spec.cgHeight, spec.bodyProfile);
    this._pressed = new Float64Array(2 * this.bodywork.nodes.length);
    this._pressedAt = new Int32Array(2 * this.bodywork.nodes.length).fill(-2);
    this._inside = new Int32Array(this.bodywork.nodes.length);
    this.damage = new Damage(
      this.bodywork,
      this.wheels.map((w) => new Vector3(w.side * w.axle.halfTrack, w.hubY, w.axle.z)), spec.cgHeight);
    this.parts = new Parts(this, spec.bodyProfile);
    this.wheelInertias = new Float64Array(this.wheels.map((w) => w.axle.wheelInertia));
    // Wheels move with the body in yaw, so their mass counts there.
    this.yawInertia = yawInertia(spec);
    this.drivetrain = new Drivetrain(spec.drivetrain, spec.engine, spec);
    this.reset();
  }

  get speed() {
    return this.velocity.length();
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
      w.travel = w.travelRate = w.give = 0;
      w.surface = g.kind;
      w.groundKind = g.kind;
      w.tire.slipX = w.tire.slipY = 0;
      w.tire.plowingDrag = 0;
      w.settle();
      w.tire.cool();
      w.soil.clear();
      w.rough = g.rough ?? 0;
      w.splash = 0;
      this.puddle[i] = this.swim[i] = 0;
    }
    this.changeTyres();
    this.brakes.reset();
    this.aero.reset();
    this.footing = 1;
    // The sheets of unevenness take a tenth of a second to make. Better now than in the first frame of the drive.
    if (g.rough) roughnessAt(0, 0, this._rough);
    this.surfaceKind = g.kind;
    this.dirtIntensity = 0;
    this.gravelSpray = 0;
    this._owed.set(0, 0, 0);
    this.sinceSearch = 0;
    this.nearby.length = this.poles.length = 0;
    this.drivetrain.reset();
    this.abs.reset();
    this.tc.reset();
    this.esc.reset();
  }

  /**
   * Advance by a frame's worth of time, in equal steps of at most 1 ms that end exactly with the frame.
   * Fixed steps would leave a rest: at 144 Hz the car would go 6 ms ahead in one picture and 7 in the next.
   */
  update(controls: Controls, frameTime: number) {
    if (!(frameTime > 0)) return;
    const time = frameTime < 0.1 ? frameTime : 0.1;
    const steps = Math.max(1, Math.ceil(time / STEP - 1e-6));
    // Between two frames a tree may have come down or a crate broken up: look around anew, or the car drives through it at first
    this.sinceSearch = 0;
    for (let i = 0; i < steps; i++) this.step(controls, time / steps);
  }

  /** On a wet road a car that has them gets its rain tyres while it stands, as in a pit stop */
  private changeTyres() {
    const { onRain } = this.tires[0];
    const rain = this.wet > (onRain ? 0.2 : 0.35);
    if (rain !== onRain) for (const t of this.tires) t.fit(rain);
  }

  step(controls: Controls, dt: number) {
    const { spec, wheels } = this;
    if (this.tires[0].spec.rain && this.velocity.lengthSq() < 0.04) this.changeTyres();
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
      const steerAngle = clamp(controls.steer, -1, 1) * spec.steering.maxAngle;
      const wb = spec.front.z - spec.rear.z;
      const halfTrack = spec.front.halfTrack;
      if (steerAngle !== this.steered) {
        this.steered = steerAngle;
        const tan = Math.tan(steerAngle);
        for (let i = 0; i < 2; i++) this.ackermann[i] = Math.atan((wb * tan) / (wb - wheels[i].side * halfTrack * tan));
      }
      const ease = 1 - Math.exp(-dt / BUSH);
      for (let i = 0; i < 4; i++) {
        const wheel = wheels[i];
        const { toe, bumpToe, sideCompliance, brakeCompliance } = wheel.axle.suspension;
        const { fx, fy } = wheel.tire;
        // What the links and bushes do to it. A side force turns both wheels the same way, the rest turns them towards or away from each other.
        const inward = toe + bumpToe * wheel.travel + brakeCompliance * fx;
        wheel.give += (-wheel.side * inward - sideCompliance * fy - wheel.give) * ease;
        let a = this.damage.wheels[i].toe + wheel.give;
        if (i < 2) a += this.ackermann[i];
        wheel.steerAngle = a;
      }
    }

    // Forces along the suspension axis on each wheel, resolved after the body accelerates.
    let footing = 0;
    let loads = 0;
    let heightF = spec.aero.floor ? spec.aero.floor.static - spec.cgHeight : 0;
    let heightR = heightF;
    let groundedCount = 0;
    let asphaltWheels = 0;
    let cobblesWheels = 0;
    let grassWheels = 0;
    let dirtWheels = 0;
    let dirtIntensitySum = 0;
    let gravelSpraySum = 0;
    let gravelSprayMax = 0;
    // How far it gets in this step from the feel of one surface to that of the next: the same for each wheel
    const settles = 1 - Math.exp(-(0.5 + this.speed) * 2 * dt);
    const wheelForce = this._wheelForce;
    const roadTorque = this._roadTorque;
    const axles = this._axles;
    const pack = this._pack;
    const pos = this.position;
    const px = pos.x;
    const py = pos.y;
    const pz = pos.z;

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
        this.slideOnHub(wheel, vbx, vby, vbz, dt);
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

      wheel.camber = sus.camber + sus.camberGain * wheel.travel + harm.camber + side * sus.caster * Math.sin(wheel.steerAngle);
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

      const g = this.ground.sample(hwx, hwz, this._groundSample);
      let gnx = g.normal.x;
      let gny = g.normal.y;
      let gnz = g.normal.z;
      const steep = g.kerb ? g.kerb.slope > STEEP : gny < EDGE;
      // The ground is as high as its map says, plus its unevenness, less what the wheel has sunk into it
      const soil = wheel.soil;
      // Back on firm ground the wheel climbs out of its rut over a metre or so; all at once would kick the car like a ramp
      if (!g.soil && soil.sink > 0) soil.sink = soil.sink > 1e-5 ? soil.sink * Math.exp(-(0.5 + this.speed) * dt) : 0;
      let level = g.height - soil.sink;
      // From one surface to the next it changes over half a metre, or there would be a step
      const uneven = (wheel.rough += ((g.rough ?? 0) - wheel.rough) * settles);
      if (uneven > 0.01) {
        const r = this._rough;
        roughnessAt(hwx, hwz, r);
        level += uneven * r[0];
        const sx = gnx / gny - uneven * r[1];
        const sz = gnz / gny - uneven * r[2];
        gny = 1 / Math.sqrt(sx * sx + 1 + sz * sz);
        gnx = sx * gny;
        gnz = sz * gny;
      }
      const nx = ux * gnx + uy * gny + uz * gnz;
      const ny = vx * gnx + vy * gny + vz * gnz;
      const nz = wx * gnx + wy * gny + wz * gnz;

      const clearance = (hwy - level) * gny;
      if (index < 2) heightF += 0.5 * (clearance - wheel.travel - wheel.hubY);
      else heightR += 0.5 * (clearance - wheel.travel - wheel.hubY);
      const squash = wheel.squash(axle.tire.radius - harm.sag - clearance, dt);
      const sidewall = axle.tire.radius - axle.tire.rimRadius;
      wheel.sinceEdge = squash > 0 && steep ? 0 : wheel.sinceEdge + dt;
      // Worn through, or cut between a kerb and the rim
      if (tire.wear >= 1 || (!harm.punctured && squash > PINCH * sidewall && wheel.sinceEdge < 0.05 && this.kerbSpeed(hwx, hwz) > KERB_SPEED)) {
        harm.punctured = true;
      }
      if (harm.punctured) this.deflate(wheel, sidewall, dt);
      let load = 0;
      if (squash > 0) {
        const rawLoad = axle.tire.verticalStiffness * squash - axle.tire.verticalDamping * (hvx * nx + hvy * ny + hvz * nz);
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
      // Water between rubber and road: worst on smooth stones, least on gravel & grass turf
      const wades = this.wet > 0 || this.puddle[index] > 0;
      const soaked = this._soaked;
      if (wades) {
        soak(g.kind, this.wet, load > 0 ? this.puddle[index] : 0, Math.sqrt(vLong * vLong + vLat * vLat), tire.grooves, tire.spec.pressure, tire.spec.width, index > 1, soaked);
      }
      this.swim[index] = wades ? soaked.lift : 0;
      wheel.splash = wades && load > 0 ? soaked.splash : 0;
      let mu = g.grip * (wades ? soaked.grip : 1) * (1 - tire.flat * (0.6 - 0.15 * harm.carcass));
      pack[12] = wades ? soaked.fade : 0;
      pack[13] = 0;
      pack[14] = this.wet;
      if (g.soil) {
        const p = this._soilPack;
        p[At.load] = load;
        p[At.along] = vLong;
        p[At.across] = vLat;
        p[At.spin] = this.wheelSpeeds[index];
        p[At.wet] = this.wet;
        p[At.width] = tire.spec.width;
        p[At.radius] = tire.radius;
        p[At.pressure] = tire.spec.pressure;
        p[At.dt] = dt;
        p[At.x] = hwx;
        p[At.z] = hwz;
        const ax = ux * fwdX + vx * fwdY + wx * fwdZ;
        const az = uz * fwdX + vz * fwdY + wz * fwdZ;
        const flat = 1 / Math.sqrt(ax * ax + az * az + 1e-9);
        p[At.aheadX] = ax * flat;
        p[At.aheadZ] = az * flat;
        soil.tread(g.soil, (this.ruts ??= new Ruts()), p);
        if (load > 0 && soil.hold > 0) {
          pack[13] = soil.hold;
          mu = Math.min(mu, soil.most / (load * tire.spec.muY));
        }
      } else if (soil.along || soil.across || soil.thrown) soil.release();
      pack[5] = pack[13] > 0 ? g.grip : mu;
      footing += mu * load;
      loads += load;
      pack[6] = g.drag;
      pack[7] = harm.carcass;
      pack[8] = g.kind === 'grass' ? 0.15 : g.kind === 'dirt' ? 0.42 : g.grip;
      pack[9] = dt;
      pack[11] = surfaceCode(g.kind);
      tire.stepPacked(pack);
      roadTorque[index] = pack[10];

      // Dirt and spray telemetry (zero-alloc)
      if (load > 0 && g.kind === 'dirt') {
        const wSpeed = Math.sqrt(vLong * vLong + vLat * vLat);
        const rollDirt = smoothstep(1.5, 22, wSpeed) * 0.72;
        const slipDirt = smoothstep(0.6, 5.5, tire.slideSpeed) * 0.45;
        const wheelDirt = rollDirt + slipDirt;
        dirtIntensitySum += wheelDirt < 1 ? wheelDirt : 1;

        const isDriven = spec.drive === 'awd' || index >= 2;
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
      }

      let pushLong = tire.fx;
      let pushLat = tire.fy;
      if (g.soil && load > 0) {
        // What the surface's own rolling resistance has already counted is not counted again
        const counted = tire.spec.rollingResistance * (g.drag - 1) * load;
        pushLong += Math.sign(soil.along) * Math.max(0, Math.abs(soil.along) - counted);
        pushLat += soil.across;
      }
      if (wades && load > 0 && soaked.drag > 0) {
        // Wading holds back each wheel for itself, so deeper water on one side pulls the car that way
        const pace = Math.sqrt(vLong * vLong + vLat * vLat);
        const held = Math.min(soaked.drag / (pace > 0.1 ? pace : 0.1), 400);
        pushLong -= vLong * held;
        pushLat -= vLat * held;
      }
      const tfx = nx * load + fwdX * pushLong + latX * pushLat;
      const tfy = ny * load + fwdY * pushLong + latY * pushLat;
      const tfz = nz * load + fwdZ * pushLong + latZ * pushLat;

      wheel.contact.x = px + ux * cx + vx * cy + wx * cz;
      // Where the ground is drawn, not where the tyre feels it, or marks would end up under the road
      wheel.contact.y = py + uy * cx + vy * cy + wy * cz + g.height - level;
      wheel.contact.z = pz + uz * cx + vz * cy + wz * cz;
      wheel.normal.x = gnx;
      wheel.normal.y = gny;
      wheel.normal.z = gnz;
      wheel.force.x = ux * tfx + vx * tfy + wx * tfz;
      wheel.force.y = uy * tfx + vy * tfy + wy * tfz;
      wheel.force.z = uz * tfx + vz * tfy + wz * tfz;

      // --- Springs, dampers, anti-roll bar, bump stops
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

      const jacking = sideLink * pushLat + longLink * pushLong;
      const rateSign = rate > 0 ? 1 : rate < 0 ? -1 : 0;
      const suspension = spring + bar + rateSign * damping;
      wheelForce[index] = tfy + jacking - suspension;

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
    }
    const targetDirt = clamp(dirtIntensitySum * 0.25, 0, 1);
    this.dirtIntensity += (targetDirt - this.dirtIntensity) * (1 - Math.exp(-dt / 0.08));
    if (this.dirtIntensity < 1e-4) this.dirtIntensity = 0;
    const targetSpray = clamp(gravelSprayMax * 0.65 + gravelSpraySum * 0.2, 0, 1);
    const sprayTau = targetSpray > this.gravelSpray ? 0.03 : 0.11;
    this.gravelSpray += (targetSpray - this.gravelSpray) * (1 - Math.exp(-dt / sprayTau));
    if (this.gravelSpray < 1e-4) this.gravelSpray = 0;

    // --- Brakes, engine and drivetrain
    const { engine } = this.drivetrain;
    const governor = spec.topSpeed ? clamp((spec.topSpeed + 1 - vbz) / 1.5, 0, 1) : 1;
    const pedal = controls.throttle * governor;
    const onDirt = this.surfaceKind === 'dirt';
    const onGrass = this.surfaceKind === 'grass';
    const absVbz = vbz < 0 ? -vbz : vbz;
    pack[0] = vbz;
    pack[1] = dt;
    pack[2] = angY;
    pack[3] = Math.atan2(vbx, absVbz);
    pack[4] = (wheels[0].steerAngle + wheels[1].steerAngle) * 0.5;
    // In the air it expects what the ground gave last
    if (loads > 0) this.footing = footing / loads;
    pack[5] = this.footing;
    this.esc.update(this.tcEnabled, pack, onDirt, onGrass, this.aero.share);
    pack[0] = absVbz;
    const ratio = this.drivetrain.ratio();
    const clutch = this.drivetrain.clutchEngagement;
    this.tc.update(this.tcEnabled, pedal, this.tires, ratio, engine.fullThrottleTorque(engine.rpm), clutch, pack, onDirt, onGrass);
    this.abs.update(this.absEnabled, controls.brake, this.tires, this.esc, this.tc, 0.5 * clutch * ratio * ratio * spec.engine.inertia, pack, onDirt, onGrass);

    const brakeTorque = this._brakeTorque;
    const before = this._before;
    const ws = this.wheelSpeeds;
    for (let i = 0; i < 4; i++) {
      const dmg = this.damage.wheels[i];
      brakeTorque[i] = (dmg.lost ? 40 : dmg.rub) + this.abs.torque[i] + controls.handbrake * wheels[i].axle.handbrakeTorque * this.brakes.bite[i];
      before[i] = ws[i];
    }
    pack[0] = absVbz;
    pack[1] = dt;
    pack[2] = this.wet;
    this.brakes.update(brakeTorque, ws, this.tires, pack);
    const engineSpeedBefore = engine.omega;
    const throttle = Math.min(pedal * this.esc.throttle, this.tc.limit);
    pack[0] = this.drivetrain.engine.charge;
    pack[1] = dt;
    this.damage.updatePacked(pack);
    this.drivetrain.engine.health = pack[2];
    pack[0] = throttle;
    pack[1] = dt;
    this.drivetrain.updatePacked(pack, ws, this.wheelInertias, roadTorque, brakeTorque);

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
    else torqueZ += kick; // seen from the front it turns clockwise, as nearly all do

    // What spins resists being turned: -ω x H. In a bend the wheels lean the car outwards a little more,
    // and in the air yaw and roll pull on each other.
    const crank = spec.engine.inertia * this.drivetrain.engine.omega;
    let hX = spec.engine.transverse ? crank : 0;
    let hY = 0;
    let hZ = spec.engine.transverse ? 0 : -crank;
    for (let i = 0; i < 4; i++) {
      const h = this.wheelInertias[i] * ws[i];
      hX += axles[i].x * h;
      hY += axles[i].y * h;
      hZ += axles[i].z * h;
    }
    torqueX -= angY * hZ - angZ * hY;
    torqueY -= angZ * hX - angX * hZ;
    torqueZ -= angX * hY - angY * hX;

    // --- Aerodynamics
    const airspeed = Math.sqrt(vbx * vbx + vby * vby + vbz * vbz);
    const { aero } = this;
    const thick = -0.5 * AIR_DENSITY * airspeed;
    const dragFactor = thick * spec.aero.dragArea * aero.wake.drag;
    const dfx = vbx * (dragFactor + thick * spec.aero.sideArea);
    const dfy = vby * dragFactor;
    const dfz = vbz * dragFactor;
    const aeroY = spec.aero.height - spec.cgHeight;
    forceX += dfx;
    forceY += dfy;
    forceZ += dfz;
    torqueX += aeroY * dfz;
    torqueZ -= aeroY * dfx;
    const dynamic = 0.5 * AIR_DENSITY * vbz * vbz;
    pack[0] = vbz;
    pack[1] = vbx;
    pack[2] = dynamic;
    pack[3] = dt;
    pack[4] = heightF;
    pack[5] = heightR;
    aero.update(pack, this.parts.downforce);
    const liftF = aero.lift[0];
    const liftR = aero.lift[1];
    forceY += liftF + liftR;
    torqueX -= spec.front.z * liftF + spec.rear.z * liftR;
    // The side force acts ahead of the middle of a road car, which unsettles it, and behind it where a car has a fin
    torqueY += spec.aero.sideCentre * vbx * thick * spec.aero.sideArea;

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
      const spun = wheel.spinAngle + ws[i] * dt;
      wheel.spinAngle = spun > -TWO_PI && spun < TWO_PI ? spun : spun % TWO_PI;
    }

    // --- Integrate the body (semi-implicit Euler)
    const calm = this.calm(controls, accX, accY, accZ, alphaX, alphaY, alphaZ, dt);
    vel.x = (vel.x + (ux * accX + vx * accY + wx * accZ) * dt) * calm;
    vel.y = (vel.y + (uy * accX + vy * accY + wy * accZ) * dt) * calm;
    vel.z = (vel.z + (uz * accX + vz * accY + wz * accZ) * dt) * calm;
    pos.x += vel.x * dt;
    pos.y += vel.y * dt;
    pos.z += vel.z * dt;
    const nwX = (angX + alphaX * dt) * calm;
    const nwY = (angY + alphaY * dt) * calm;
    const nwZ = (angZ + alphaZ * dt) * calm;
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

    this.obstacles.step(this.ground, dt);
    this.parts.step(this.pulse, this.ground, this.obstacles, dt);
  }

  /**
   * Metal that rubs holds nothing in place here, it only slows it down. So a wreck wedged between two things would creep or tremble
   * for good, and shake whatever lies on it. Once it gets nowhere any more and nothing pushes it, it is brought to rest.
   * @returns what is left of its speed after this step
   */
  private calm(controls: Controls, ax: number, ay: number, az: number, bx: number, by: number, bz: number, dt: number) {
    const { _net: net, _stood: at, _stoodTurned: turned, position: p, orientation: q, spec } = this;
    // Trembling pushes to and fro. What is left on average is what would move it.
    const share = dt / 0.05;
    net[0] += (ax - net[0]) * share; net[1] += (ay - net[1]) * share; net[2] += (az - net[2]) * share;
    net[3] += (bx - net[3]) * share; net[4] += (by - net[4]) * share; net[5] += (bz - net[5]) * share;
    // Friction holds up to a share of what presses: metal against metal, and tyres that do not turn
    let rubs = this._rubs;
    if (controls.brake > 0.1 || controls.handbrake > 0.1) for (const w of this.wheels) rubs += 1.5 * w.load;
    net[6] += (rubs - net[6]) * share;
    // At rest it has no speed left, unless somebody else has given it some
    const pushed = this.lingered >= 3 * WHILE && this.velocity.lengthSq() + this.angularVelocity.lengthSq() > 1e-6;
    const holds = HOLDS + net[6] / spec.mass, turns = HOLDS + net[6] / spec.inertia.x;
    if (
      pushed || this.sinceContact > 0.1 || controls.throttle > 0.02 || this.velocity.lengthSq() > 1 || this.angularVelocity.lengthSq() > 1 ||
      net[0] ** 2 + net[1] ** 2 + net[2] ** 2 > holds ** 2 || net[3] ** 2 + net[4] ** 2 + net[5] ** 2 > turns ** 2 ||
      at.distanceToSquared(p) > LINGERS ** 2 || 1 - turned.dot(q) ** 2 > TURNS ** 2
    ) {
      this.lingered = 0;
      at.copy(p);
      turned.copy(q);
      return 1;
    }
    this.lingered += dt;
    if (this.lingered < WHILE) return 1;
    // Gently at first, so that a spring still under load can find its place, and then not at all
    return this.lingered < 3 * WHILE ? Math.exp(-dt * 4 * 2 ** ((this.lingered - WHILE) * 10)) : 0;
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
  private slideOnHub(wheel: Wheel, vbx: number, vby: number, vbz: number, dt: number) {
    wheel.travel = wheel.travelRate = wheel.load = 0;
    wheel.onGround = false;
    wheel.force.set(0, 0, 0);
    this._pack.fill(0, 0, 9);
    this._pack[9] = dt;
    this._pack[11] = SURFACE_ASPHALT;
    wheel.tire.stepPacked(this._pack);
    if (this.bodywork.wheelNodes.length) {
      this.slideOnFloor(wheel);
      return;
    }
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

    const g = this.ground.sample(cwx, cwz, this._groundSample);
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

  /** Without its arms a corner of an open car has nothing to stand on but the floor, which bears it like the rest of the body: only sparks are left to do */
  private slideOnFloor(wheel: Wheel) {
    const corner = this.bodywork.undersideNodes[wheel.index];
    if (!corner) return;
    const at = this._hub.copy(corner.rest).add(corner.offset);
    wheel.contact.copy(at).applyQuaternion(this.orientation).add(this.position);
    const g = this.ground.sample(wheel.contact.x, wheel.contact.z, this._groundSample);
    if (wheel.contact.y > g.height + 0.03) return;
    wheel.contact.y = g.height;
    wheel.normal.copy(g.normal);
    wheel.surface = wheel.groundKind = g.kind;
    wheel.scrape = this.speed;
  }

  // Scratch fields for zero-boxing touchNode()
  private readonly _timber: Timber[] = [];
  private readonly _la = new Vector3();
  private readonly _lb = new Vector3();
  private readonly _ln = new Vector3();
  private readonly _clear = new Vector3();
  /** Momentum still to be handed over to what the car broke loose, world */
  private readonly _owed = new Vector3();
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
  /** How far each node is pressed in, in this step and the one before, m, and in which step that was */
  private readonly _pressed: Float64Array;
  private readonly _pressedAt: Int32Array;
  private _stepNo = 0;
  /** Since when it has got nowhere, s, and where that is */
  private lingered = 0;
  private readonly _stood = new Vector3();
  private readonly _stoodTurned = new Quaternion();
  /** What accelerates and turns it, car axes, and what friction could hold, N, averaged */
  private readonly _net = new Float64Array(7);
  private _rubs = 0;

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
    const mass = obstacle ? obstacle.heft : Infinity;
    const baseStiff = node.core && node.wheel === undefined ? CORE_STIFFNESS : CONTACT_STIFFNESS;
    const massStiff = mass * 4000;
    const stiffness = baseStiff < massStiff ? baseStiff : massStiff;
    const vn = rvx * nbx + rvy * nby + rvz * nbz;
    // A spring holds what was pressed into it and no more: where a node turns up deep in something all at once, it is only shown out
    const { _pressed: pressed, _pressedAt: pressedAt } = this;
    const slot = 2 * node.index + (this._stepNo & 1), before = 2 * node.index + (~this._stepNo & 1);
    const known = pressedAt[before] === this._stepNo - 1 ? pressed[before] : 0;
    const most = known + ((vn < 0 ? -vn : 0) * 1.5 + SHOW_OUT) * dt;
    // Of a felled tree everything beyond the stick is in the way, so that is as it should be
    const sudden = depth > most && !(obstacle instanceof Timber);
    const leaving = sudden && vn > SHOW_OUT;
    const felt = leaving ? 0 : sudden ? most : depth;
    if (pressedAt[slot] !== this._stepNo || pressed[slot] < felt) pressed[slot] = felt;
    pressedAt[slot] = this._stepNo;
    const spring = leaving ? 0 : this.bodywork.press(node, felt, stiffness, normalBody, narrow);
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
    this._rubs += friction * push;
    this._torque.x += atY * fz - atZ * fy;
    this._torque.y += atZ * fx - atX * fz;
    this._torque.z += atX * fy - atY * fx;
    this._colContacts++;
    this._colTotX += fx;
    this._colTotY += fy;
    this._colTotZ += fz;
    if (obstacle) {
      this._touchingLoads[touchIdx] += push;
      if (!obstacle.movable) this.blow(obstacle, vn < 0 ? -vn * push * dt : 0, -drag * slideLen * slideLen * dt, push * dt, depth);
      if (obstacle.movable || obstacle.yields) {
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
      this.crash.on = obstacle;
    }
  }

  /** Adds one push at `_colPoint` along `_colNormal` to what a thing has had to take */
  private blow(on: Obstacle, work: number, rub: number, push: number, depth: number) {
    const { blows, _colPoint: p, _colNormal: n } = this;
    let b: Blow | undefined;
    for (let i = 0; i < blows.length; i++) if (blows[i].on === on) b = blows[i];
    if (!b) {
      if (blows.length > 11) return;
      blows.push((b = { on, work: 0, rub: 0, push: 0, at: new Vector3(), normal: new Vector3() }));
    }
    b.work += work;
    b.rub += rub;
    b.push += push;
    b.at.x += (p.x + n.x * depth) * push;
    b.at.y += (p.y + n.y * depth) * push;
    b.at.z += (p.z + n.z * depth) * push;
    b.normal.addScaledVector(n, push);
    on.take(work);
  }

  /**
   * Bodywork against a felled tree. Nodes stand further apart than a branch is thick, so each stick counts as
   * a flat bar as wide as the gaps, and everything beyond it is pushed back to the side the car is on.
   */
  private collideTimber(tree: Timber, dt: number) {
    const { bodywork, position, _la: la, _lb: lb, _ln: n, _colNormal: normal, _colPoint: point } = this;
    const { nodes, spots } = bodywork;
    const [ux, uy, uz, vx, vy, vz, wx, wy, wz] = [this._ux, this._uy, this._uz, this._vx, this._vy, this._vz, this._wx, this._wy, this._wz];
    const spineY = 0.5 * (bodywork.minY + bodywork.maxY) - 0.08;
    const back = bodywork.minZ + 0.85, front = bodywork.maxZ - 0.85;
    let deepest = 0;
    let free = true;
    const slot = this._touchingLoads.length - 1; // the others are in use
    for (const s of tree.sticks) {
      const { limb } = s;
      if (limb?.torn) continue;
      const wide = s.r > 0.21 ? s.r : 0.21;
      let dx = s.A.x - position.x, dy = s.A.y - position.y, dz = s.A.z - position.z;
      la.set(ux * dx + uy * dy + uz * dz, vx * dx + vy * dy + vz * dz, wx * dx + wy * dy + wz * dz);
      dx = s.B.x - position.x; dy = s.B.y - position.y; dz = s.B.z - position.z;
      lb.set(ux * dx + uy * dy + uz * dz, vx * dx + vy * dy + vz * dz, wx * dx + wy * dy + wz * dz);
      if (Math.min(la.x, lb.x) > bodywork.maxX + wide || Math.max(la.x, lb.x) < bodywork.minX - wide
        || Math.min(la.y, lb.y) > bodywork.maxY + wide || Math.max(la.y, lb.y) < bodywork.minY - wide
        || Math.min(la.z, lb.z) > bodywork.maxZ + wide || Math.max(la.z, lb.z) < bodywork.minZ - wide) continue;
      const ex = lb.x - la.x, ey = lb.y - la.y, ez = lb.z - la.z;
      const long2 = ex * ex + ey * ey + ez * ez || 1e-6;
      // Where the stick and the backbone of the car come closest
      let t = 0.5, spine = 0;
      for (let k = 0; k < 4; k++) {
        spine = clamp(la.z + ez * t, back, front);
        t = clamp((-la.x * ex + (spineY - la.y) * ey + (spine - la.z) * ez) / long2, 0, 1);
      }
      n.set(-(la.x + ex * t), spineY - (la.y + ey * t), spine - (la.z + ez * t));
      const apart = n.length();
      if (apart > 0.16) s.side.copy(n.divideScalar(apart));
      else n.copy(s.side);
      normal.set(ux * n.x + vx * n.y + wx * n.z, uy * n.x + vy * n.y + wy * n.z, uz * n.x + vz * n.y + wz * n.z);
      tree.heft = limb ? Math.min(tree.mass * 0.3, limb.strength / 700) : tree.mass * 0.3;
      this._touchingLoads[slot] = 0;
      let sunk = 0;
      for (let ni = 0; ni < nodes.length; ni++) {
        const px = spots[ni * 3], py = spots[ni * 3 + 1], pz = spots[ni * 3 + 2];
        const qx = px - la.x, qy = py - la.y, qz = pz - la.z;
        const f = (qx * ex + qy * ey + qz * ez) / long2;
        const c = f < 0 ? 0 : f > 1 ? 1 : f;
        const rx = qx - ex * c, ry = qy - ey * c, rz = qz - ez * c;
        const along = rx * n.x + ry * n.y + rz * n.z;
        if (along >= s.r || along < -0.7) continue;
        if (rx * rx + ry * ry + rz * rz - along * along > wide * wide) continue;
        const depth = s.r - along;
        if (depth > deepest) { deepest = depth; this._clear.copy(normal); }
        if (tree.fresh) continue;
        if (depth > sunk) sunk = depth;
        free = false;
        point.set(position.x + ux * px + vx * py + wx * pz, position.y + uy * px + vy * py + wy * pz, position.z + uz * px + vz * py + wz * pz);
        this._tnAtX = px;
        this._tnAtY = py;
        this._tnAtZ = pz;
        this._tnDepth = depth < 0.4 ? depth : 0.4;
        this._tnFriction = 0.35;
        this.touchNode(nodes[ni], tree, slot);
      }
      // Metal only gives so much: past that, car and trunk go on together
      if (!limb && sunk > 0.14) {
        const cx = la.x + ex * t, cy = la.y + ey * t, cz = la.z + ez * t;
        point.set(position.x + ux * cx + vx * cy + wx * cz, position.y + uy * cx + vy * cy + wy * cz, position.z + uz * cx + vz * cy + wz * cz);
        const { angularVelocity: turn, velocity } = this;
        const tv = tree.velocityAt(point, this._colObsVel);
        const [ax, ay, az] = [cy * n.z - cz * n.y, cz * n.x - cx * n.z, cx * n.y - cy * n.x];
        const closing = (tv.x - velocity.x) * normal.x + (tv.y - velocity.y) * normal.y + (tv.z - velocity.z) * normal.z - (turn.x * ax + turn.y * ay + turn.z * az);
        const wanted = closing + Math.min(3, (sunk - 0.14) * 12);
        if (wanted > 0) {
          const { inertia, mass } = this.spec;
          const give = 1 / mass + (ax * ax) / inertia.x + (ay * ay) / this.yawInertia + (az * az) / inertia.z + tree.give(point, normal);
          const push = (wanted / give) * Math.min(1, dt / 0.004) / dt;
          this.applyForce(n.x * push, n.y * push, n.z * push, cx, cy, cz);
          this._colTotX += n.x * push;
          this._colTotY += n.y * push;
          this._colTotZ += n.z * push;
          this._colContacts++;
          tree.pushScalar(-normal.x * push, -normal.y * push, -normal.z * push, point.x, point.y, point.z, dt);
        }
      }
      if (limb && this._touchingLoads[slot] > 0) tree.bear(limb, this._touchingLoads[slot], true);
    }
    if (tree.fresh && deepest > 0) {
      tree.shift(this._clear, -deepest);
      tree.fresh = false;
    }
    if (!free) tree.touched = true;
  }

  /**
   * The crush nodes stand up to a hand's breadth apart, and wheels have none. So the corners of loose things
   * are held against the car as well: its lower body, its cabin and its wheels.
   */
  private shoveLoose(o: Obstacle, dt: number) {
    const { bodywork: b, position: p, spec, _la: at, _lb: n, _colPoint: point, _colNormal: normal } = this;
    const isQuattro = spec.bodyProfile === 'quattro';
    const isRb19 = spec.bodyProfile === 'rb19';
    const low = (isRb19 ? 0.06 : isQuattro ? 0.24 : 0.16) - spec.cgHeight;
    const { hx, hy, hz } = o;
    const turn = 3 / (hx * hx + hy * hy + hz * hz);
    const bodyHalfX = isRb19 ? 0.8 : isQuattro ? 0.88 : 0.84;
    const bodyHalfY = isRb19 ? 0.24 : 0.33;
    const cabY = (isRb19 ? 0.72 : isQuattro ? 1.12 : 1) - spec.cgHeight;
    const cabZ = isRb19 ? -0.35 : isQuattro ? -0.25 : -0.15;
    const cabHX = isRb19 ? 0.34 : isQuattro ? 0.62 : 0.58;
    const cabHY = isRb19 ? 0.22 : isQuattro ? 0.24 : 0.2;
    const cabHZ = isRb19 ? 1.05 : 0.85;
    const { x: qx, y: qy, z: qz, w: qw } = o.rotation, { position: q } = o;
    const x0 = q.x - p.x, y0 = q.y - p.y, z0 = q.z - p.z;
    for (let c = 0; c < 9; c++) {
      const lx = c === 8 ? 0 : c & 1 ? hx : -hx, ly = c === 8 ? 0 : c & 2 ? hy : -hy, lz = c === 8 ? 0 : c & 4 ? hz : -hz;
      const tx = 2 * (qy * lz - qz * ly), ty = 2 * (qz * lx - qx * lz), tz = 2 * (qx * ly - qy * lx);
      const dx = x0 + lx + qw * tx + qy * tz - qz * ty, dy = y0 + ly + qw * ty + qz * tx - qx * tz, dz = z0 + lz + qw * tz + qx * ty - qy * tx;
      at.set(this._ux * dx + this._uy * dy + this._uz * dz, this._vx * dx + this._vy * dy + this._vz * dz, this._wx * dx + this._wy * dy + this._wz * dz);
      let depth = this.sunk(at, n, 0, low + bodyHalfY, (b.minZ + b.maxZ) / 2, bodyHalfX, bodyHalfY, (b.maxZ - b.minZ) / 2 - 0.1);
      if (!depth) depth = this.sunk(at, n, 0, cabY, cabZ, cabHX, cabHY, cabHZ);
      // Only the wheel of its own corner of the car can reach it
      const i = (at.z > 0 ? 0 : 2) + (at.x > 0 ? 0 : 1);
      if (!depth && !this.damage.wheels[i].lost) {
        const w = this.wheels[i];
        const hub = this.hubPosition(w, this._hub);
        if ((at.y - hub.y) ** 2 + (at.z - hub.z) ** 2 < w.tire.radius ** 2) depth = this.sunk(at, n, hub.x, hub.y, hub.z, w.axle.tire.width / 2 + 0.02, w.tire.radius, w.tire.radius);
      }
      if (!depth) continue;
      point.set(p.x + dx, p.y + dy, p.z + dz);
      normal.set(this._ux * n.x + this._vx * n.y + this._wx * n.z, this._uy * n.x + this._vy * n.y + this._wy * n.z, this._uz * n.x + this._vz * n.y + this._wz * n.z);
      const v = o.velocityAt(point, this._colObsVel);
      const { angularVelocity: w } = this;
      const own = (w.y * at.z - w.z * at.y) * n.x + (w.z * at.x - w.x * at.z) * n.y + (w.x * at.y - w.y * at.x) * n.z;
      const closing = this.velocity.dot(normal) + own - v.dot(normal);
      const wanted = closing + Math.min(2.5, depth * 25);
      if (wanted <= 0) continue;
      const arm = c === 8 ? 0 : (point.x - o.position.x) ** 2 + (point.y - o.position.y) ** 2 + (point.z - o.position.z) ** 2 - ((point.x - o.position.x) * normal.x + (point.y - o.position.y) * normal.y + (point.z - o.position.z) * normal.z) ** 2;
      const push = (0.6 * wanted * o.mass) / (1 + arm * turn * 1.5) / dt;
      o.pushScalar(normal.x * push, normal.y * push, normal.z * push, point.x, point.y, point.z, dt);
      this.applyForce(-n.x * push, -n.y * push, -n.z * push, at.x, at.y, at.z);
    }
  }

  /** How deep a point in car axes is in a box, and the way out of it */
  private sunk(at: Vector3, out: Vector3, x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const dx = at.x - x, ox = hx - Math.abs(dx);
    if (ox <= 0) return 0;
    const dy = at.y - y, oy = hy - Math.abs(dy);
    if (oy <= 0) return 0;
    const dz = at.z - z, oz = hz - Math.abs(dz);
    if (oz <= 0) return 0;
    if (oy < ox && oy < oz) { out.set(0, Math.sign(dy) || 1, 0); return oy; }
    if (ox < oz) { out.set(Math.sign(dx) || 1, 0, 0); return ox; }
    out.set(0, 0, Math.sign(dz) || 1);
    return oz;
  }

  /** Bodywork against obstacles, and against the ground when rolled or bottomed out. */
  private collidePacked() {
    const vbx = this._pack[0];
    const vby = this._pack[1];
    const vbz = this._pack[2];
    const dt = this._pack[3];
    this._stepNo++;
    this._rubs = 0;
    if (this.sinceSearch-- <= 0) {
      this.sinceSearch = 20;
      this.obstacles.nearInto(this.position.x, this.position.z, 4, this.nearby);
      this.poles.length = 0;
      for (const o of this.nearby) if (!o.isBox && !o.movable && !o.yields) this.poles.push(o);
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
    const close = this._close;
    let closeCount = 0;
    const timber = this._timber;
    let timbers = 0;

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
        if (o instanceof Timber) {
          if ((o.position.x - wcx) ** 2 + (o.position.y - wcy) ** 2 + (o.position.z - wcz) ** 2 < (o.reach + 2.6) ** 2) timber[timbers++] = o;
          continue;
        }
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
      if (touchingCount >= this._touchingLoads.length) {
        this._touchingLoads = new Float64Array(touchingCount * 2);
        this._boxes = new Float64Array(15 * touchingCount * 2);
      }
      const pose = this._pose;
      pose[0] = ux; pose[1] = uy; pose[2] = uz;
      pose[3] = vx; pose[4] = vy; pose[5] = vz;
      pose[6] = wx; pose[7] = wy; pose[8] = wz;
      pose[9] = px; pose[10] = py; pose[11] = pz;
      for (let i = 0; i < touchingCount; i++) {
        this._touchingLoads[i] = 0;
        const b = this._boxes;
        const at = i * 15;
        touching[i].seenFrom(pose, b, at);
        // Upright boxes round slanting things overlap long before the things do: compare along the axes of both
        let apart = false;
        let ox = 0, oy = 0, oz = 0, ex = lhx, ey = lhy, ez = lhz;
        for (let r = at; r < at + 15; r += 5) {
          const x = b[r], y = b[r + 1], z = b[r + 2], off = b[r + 3], half = b[r + 4];
          if (Math.abs(x * lcx + y * lcy + z * lcz + off) > half + Math.abs(x) * lhx + Math.abs(y) * lhy + Math.abs(z) * lhz) apart = true;
          ox -= x * off; oy -= y * off; oz -= z * off;
          ex += Math.abs(x) * half; ey += Math.abs(y) * half; ez += Math.abs(z) * half;
        }
        if (apart || Math.abs(ox - lcx) > ex || Math.abs(oy - lcy) > ey || Math.abs(oz - lcz) > ez) continue;
        close[closeCount++] = i;
      }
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

    if (upright && closeCount === 0) {
      // Fast path: upright driving with nothing close enough to touch — check only the 4 underside nodes!
      const underside = bodywork.undersideNodes;
      for (let ni = 0; ni < underside.length; ni++) {
        const node = underside[ni];
        const atX = node.rest.x + node.offset.x;
        const atY = node.rest.y + node.offset.y;
        const atZ = node.rest.z + node.offset.z;
        const wpx = px + ux * atX + vx * atY + wx * atZ;
        const wpy = py + uy * atX + vy * atY + wy * atZ;
        const wpz = pz + uz * atX + vz * atY + wz * atZ;
        if (levelOf(this.ground, wpx, wpz, wpy, this._groundSample) <= wpy) continue;
        const g = this.ground.sample(wpx, wpz, this._groundSample);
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
      const { nodes, spots, moved } = bodywork;
      const boxes = this._boxes;
      // One bit for each close thing whose box a node is in, so the loop below only looks at a handful of pairs
      const inside = this._inside.fill(0);
      for (let k = 0; k < closeCount; k++) {
        mark(boxes, close[k] * 15, 1 << (k & 31), spots, inside); // past 32 things they share bits, and `probeCar` sorts it out
      }
      // The underside has to look at the ground in any case
      for (const n of bodywork.undersideNodes) inside[n.index] |= 1;
      // A dent drags other nodes along, perhaps into what was out of reach a moment ago
      moved.fill(0);
      for (let ni = 0; ni < nodes.length; ni++) {
        const mask = inside[ni];
        const all = moved[ni] !== 0;
        if (mask === 0 && upright && !all) continue;
        const node = nodes[ni];
        const checkGround = !upright || node.underside;
        const atX = spots[ni * 3];
        const atY = spots[ni * 3 + 1];
        const atZ = spots[ni * 3 + 2];
        const wpx = px + ux * atX + vx * atY + wx * atZ;
        const wpy = py + uy * atX + vy * atY + wy * atZ;
        const wpz = pz + uz * atX + vz * atY + wz * atZ;
        point.x = wpx;
        point.y = wpy;
        point.z = wpz;
        const count = all ? touchingCount : closeCount;
        for (let k = 0; k < count; k++) {
          if (!all && (mask & (1 << (k & 31))) === 0) continue;
          const i = all ? k : close[k];
          const o = touching[i];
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
          if (levelOf(this.ground, wpx, wpz, wpy, this._groundSample) <= wpy) continue;
          const g = this.ground.sample(wpx, wpz, this._groundSample);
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

    for (let i = 0; i < timbers; i++) this.collideTimber(timber[i], dt);
    for (let i = 0; i < touchingCount; i++) if (touching[i].movable && touching[i].mass < 300 && !touching[i].broken) this.shoveLoose(touching[i], dt);

    // Last resort for extreme speeds: a fixed pole never crosses the middle of the car.
    for (let i = 0; i < this.poles.length; i++) {
      const o = this.poles[i];
      if (o.broken) continue;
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
      this._colPoint.set(o.position.x + nwx * o.hx, pcy, o.position.z + nwz * o.hx);
      this._colNormal.set(nwx, 0, nwz);
      this.blow(o, mag * closing * dt, 0, mag * dt, 0);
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
      const kg = touching[i].struck(this._touchingLoads[i], this.velocity, dt);
      // Rubble leaves at close to the car's own speed, and the car pays for that
      if (kg) this._owed.addScaledVector(this.velocity, (-0.7 * kg * this.spec.mass) / (kg + this.spec.mass)).setY(0);
    }
    if (this._owed.x || this._owed.z) {
      const share = Math.min(1, dt / 0.008);
      const f = this._ln.copy(this._owed).multiplyScalar(share / dt);
      this._owed.multiplyScalar(this._owed.lengthSq() < 1 ? 0 : 1 - share);
      this.applyForce(ux * f.x + uz * f.z, vx * f.x + vz * f.z, wx * f.x + wz * f.z, 0, 0, 0);
      this._colTotX += f.x;
      this._colTotZ += f.z;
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
    // A wreck that is wedged in is pushed from all sides for good, and goes nowhere: that is no crash any more
    if (this.pulse > c.frameG && this.speed > 0.15) c.frameG = this.pulse;
    if (deceleration > 0 && this.pulse > 3) {
      const [x, y, z] = [c.point.x - this.position.x, c.point.y - this.position.y, c.point.z - this.position.z];
      this.damage.shock(this.pulse, this._ux * x + this._uy * y + this._uz * z, this._vx * x + this._vy * y + this._vz * z, this._wx * x + this._wy * y + this._wz * z);
    }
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
      const s = this.ground.sample(this._hub.x, this._hub.z, this._groundSample).height + w.axle.tire.radius - this._hub.y;
      if (s > maxSunk) maxSunk = s;
    }
    if (maxSunk > 0.05) this.position.y += maxSunk;
    this.pulse = 0;
    this.crash.speed = 0;
    this.crash.peakG = 0;
    this.crash.frameG = 0;
    this.sinceContact = 1;
    this.sinceSearch = 0;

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
