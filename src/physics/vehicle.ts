import { Quaternion, Vector3 } from 'three';
import { Abs, StabilityControl, TractionControl } from './assists';
import { Bodywork, CONTACT_STIFFNESS, CORE_STIFFNESS, type CrushNode } from './bodywork';
import type { AxleSpec, CarSpec } from './carSpec';
import { Damage } from './damage';
import { Drivetrain } from './drivetrain';
import type { Ground, GroundSample } from './ground';
import { ObstacleSet, type Obstacle } from './obstacles';
import { Parts } from './parts';
import { Tire } from './tire';
import { clamp, G, smoothstep } from './util';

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
  camber = 0;
  load = 0;
  onGround = false;
  /** Seconds since the tyre was on something as steep as a kerb */
  sinceEdge = 1;
  /** With the tyre or the whole wheel gone: how fast bare metal scrapes over the road, m/s */
  scrape = 0;
  surface: GroundSample['kind'] = 'asphalt';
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

  readonly bodywork: Bodywork;
  readonly damage: Damage;
  readonly parts = new Parts(this);
  /**
   * The latest impact: speed when it began (m/s) and peak deceleration (g).
   * `frameG` is the peak since a listener last set it to 0; `point` is where, in the world.
   */
  readonly crash = { speed: 0, peakG: 0, frameG: 0, point: new Vector3() };
  private pulse = 0;
  private eventPeak = 0;
  private entrySpeed = 0;
  private sinceContact = 1;
  private contacts = 0;
  private nearby: Obstacle[] = [];
  private sinceSearch = 0;

  private readonly wheelSpeeds = [0, 0, 0, 0];
  private readonly wheelInertias: number[];
  private readonly sprungMass: number;
  private readonly unsprungMass: number;
  private readonly yawInertia: number;
  private accumulator = 0;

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
    this.bodywork = new Bodywork(spec.cgHeight);
    this.damage = new Damage(
      this.bodywork,
      this.wheels.map((w) => new Vector3(w.side * w.axle.halfTrack, w.hubY, w.axle.z)),
    );
    this.wheelInertias = this.wheels.map((w) => w.axle.wheelInertia);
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

  /** Signed speed along the car's nose */
  get forwardSpeed() {
    return this.velocity.dot(new Vector3(0, 0, 1).applyQuaternion(this.orientation));
  }

  wheelSpeed(i: number) {
    return this.wheelSpeeds[i];
  }

  reset(x = 0, z = 0, heading = 0) {
    const up = new Vector3(0, 1, 0);
    const { height, normal } = this.ground.sample(x, z);
    this.position.set(x, height, z).addScaledVector(normal, this.spec.cgHeight);
    this.orientation.setFromAxisAngle(up, heading).premultiply(new Quaternion().setFromUnitVectors(up, normal));
    this.velocity.set(0, 0, 0);
    this.angularVelocity.set(0, 0, 0);
    this.acceleration.set(0, 0, 0);
    this.wheelSpeeds.fill(0);
    for (const w of this.wheels) {
      w.travel = w.travelRate = 0;
      w.tire.slipX = w.tire.slipY = 0;
      w.tire.cool();
    }
    this.accumulator = 0;
    this.sinceSearch = 0;
    this.drivetrain.reset();
    this.tc.factor = this.esc.throttle = 1;
  }

  /** Advance by a frame's worth of time in fixed 1 ms steps. */
  update(controls: Controls, frameTime: number) {
    this.accumulator += Math.min(frameTime, 0.1);
    while (this.accumulator >= FIXED_DT) {
      this.step(controls, FIXED_DT);
      this.accumulator -= FIXED_DT;
    }
  }

  step(controls: Controls, dt: number) {
    const { spec, wheels } = this;
    const toBody = this.orientation.clone().invert();
    const vBody = this.velocity.clone().applyQuaternion(toBody);
    const w = this.angularVelocity;
    const worldUp = new Vector3(0, 1, 0).applyQuaternion(toBody);

    const force = new Vector3(); // on the body, car axes
    const torque = new Vector3();
    const apply = (f: Vector3, at: Vector3) => {
      force.add(f);
      torque.add(at.clone().cross(f));
    };

    this.updateSteering(controls.steer);

    // Forces along the suspension axis on each wheel, resolved after the body accelerates.
    const wheelForce = [0, 0, 0, 0];
    const roadTorque = [0, 0, 0, 0];
    const axles: Vector3[] = [];

    for (const wheel of wheels) {
      const { axle, tire, side, index } = wheel;
      const harm = this.damage.wheels[index];
      const sus = axle.suspension;
      wheel.scrape = 0;
      if (harm.lost) {
        axles.push(new Vector3());
        this.slideOnHub(wheel, vBody, apply);
        continue;
      }

      // --- Wheel position and orientation
      const hub = this.hubPosition(wheel);
      const hubVel = w.clone().cross(hub).add(vBody);
      hubVel.y += wheel.travelRate;
      wheel.camber = sus.camber + sus.camberGain * wheel.travel + harm.camber;
      const lean = -side * wheel.camber;
      const cosLean = Math.cos(lean);
      const axis = new Vector3(
        cosLean * Math.cos(wheel.steerAngle), Math.sin(lean), -cosLean * Math.sin(wheel.steerAngle),
      );
      axles.push(axis);

      // --- Contact with the ground
      const hubWorld = hub.clone().applyQuaternion(this.orientation).add(this.position);
      const g = this.ground.sample(hubWorld.x, hubWorld.z);
      const normal = g.normal.clone().applyQuaternion(toBody);
      const clearance = (hubWorld.y - g.height) * g.normal.y;
      const squash = axle.tire.radius - harm.sag - clearance;
      const sidewall = axle.tire.radius - axle.tire.rimRadius;
      wheel.sinceEdge = squash > 0 && (g.kerb ? g.kerb.slope > STEEP : g.normal.y < EDGE) ? 0 : wheel.sinceEdge + dt;
      // Worn through, or cut between a kerb and the rim
      if (tire.wear >= 1 || (!harm.punctured && squash > PINCH * sidewall && wheel.sinceEdge < 0.05 && this.kerbSpeed(hubWorld) > KERB_SPEED)) harm.punctured = true;
      if (harm.punctured) this.deflate(wheel, sidewall, dt);
      const load =
        squash > 0
          ? Math.max(0, axle.tire.verticalStiffness * squash - axle.tire.verticalDamping * hubVel.dot(normal))
          : 0;
      wheel.load = load;
      wheel.onGround = load > 0;
      wheel.surface = g.kind;

      const contact = hub.clone().addScaledVector(normal, -Math.min(clearance, axle.tire.radius));
      const fwd = axis.clone().cross(normal).normalize();
      const lat = normal.clone().cross(fwd);

      // --- Suspension geometry: vertical travel also moves the patch sideways / lengthways
      // (roll centre height and anti-dive angles). The same terms carry jacking forces.
      const sideLink = (side * sus.rollCentreHeight) / axle.halfTrack;
      const longLink = sus.antiPitch;
      const patchVel = w.clone().cross(contact).add(vBody);
      const vx = hubVel.dot(fwd) + longLink * wheel.travelRate;
      const vy = patchVel.dot(lat) + (sideLink + lat.y) * wheel.travelRate;

      // --- Tyre
      const inclination = Math.asin(clamp(axis.dot(normal), -1, 1));
      tire.update(load, vx, vy, this.wheelSpeeds[index], inclination, g.grip * (1 - tire.flat * (0.6 - 0.15 * harm.carcass)), dt);
      const f = normal.clone().multiplyScalar(load).addScaledVector(fwd, tire.fx).addScaledVector(lat, tire.fy);
      const rolling =
        axle.tire.rollingResistance * g.drag * (1 + tire.flat * (9 - 4 * harm.carcass)) * load * tire.radius * Math.tanh(this.wheelSpeeds[index] * 2);
      roadTorque[index] = -tire.fx * tire.radius - rolling;
      const speed = Math.hypot(vx, vy);
      tire.heat(speed, 0.6 * axle.tire.rollingResistance * load * speed, g.kind === 'grass' ? 0.15 : g.grip, dt);

      wheel.contact.copy(contact).applyQuaternion(this.orientation).add(this.position);
      wheel.normal.copy(g.normal);
      wheel.force.copy(f).applyQuaternion(this.orientation);

      // --- Springs, dampers, anti-roll bar, bump stops
      const other = wheels[index ^ 1];
      const bar = this.damage.wheels[other.index].lost ? 0 : sus.antiRollRate * (wheel.travel - other.travel);
      let spring = Math.max(0, wheel.sprungLoad + sus.springRate * wheel.travel);
      const overBump = wheel.travel - sus.bumpTravel;
      if (overBump > 0) spring += 120000 * overBump + 6e6 * overBump * overBump;
      const overDroop = -sus.droopTravel - wheel.travel;
      if (overDroop > 0) spring -= 150000 * overDroop;

      const rate = wheel.travelRate;
      const [slow, fast] = rate > 0 ? [sus.bumpSlow, sus.bumpFast] : [sus.reboundSlow, sus.reboundFast];
      const pace = Math.abs(rate);
      const damping =
        slow * Math.min(pace, sus.kneeVelocity) + fast * Math.max(0, pace - sus.kneeVelocity);

      const jacking = sideLink * tire.fy + longLink * tire.fx;
      const suspension = spring + bar + Math.sign(rate) * damping;
      wheelForce[index] = f.y + jacking - suspension;

      // In-plane tyre force goes through the links; vertical goes through the springs.
      apply(new Vector3(f.x, 0, f.z), contact);
      apply(new Vector3(0, suspension - jacking, 0), hub);
      torque.addScaledVector(normal, tire.aligningTorque);
    }

    // --- Brakes, engine and drivetrain
    const braking = controls.brake > 0.02;
    this.abs.update(this.absEnabled, braking, Math.abs(vBody.z), wheels.map((x) => x.tire), dt);
    this.esc.update(
      this.tcEnabled,
      vBody.z,
      w.y,
      Math.atan2(vBody.x, Math.abs(vBody.z)),
      (wheels[0].steerAngle + wheels[1].steerAngle) / 2,
      spec.front.z - spec.rear.z,
      dt,
    );
    const brakeTorque = wheels.map(
      (x, i) =>
        (this.damage.wheels[i].lost ? 40 : this.damage.wheels[i].rub) + this.esc.brakes[i] + controls.brake * x.axle.brakeTorque * this.abs.pressure[i] + controls.handbrake * x.axle.handbrakeTorque,
    );
    const before = this.wheelSpeeds.slice();
    const engineSpeedBefore = this.drivetrain.engine.omega;
    const governor = spec.topSpeed ? clamp((spec.topSpeed + 1 - vBody.z) / 1.5, 0, 1) : 1;
    const throttle = controls.throttle * governor * this.esc.throttle * this.tc.update(this.tcEnabled, wheels.map((x) => x.tire), dt);
    this.damage.update(this.drivetrain.engine.charge, dt);
    this.drivetrain.engine.health = this.damage.power;
    this.drivetrain.update(throttle, this.wheelSpeeds, this.wheelInertias, roadTorque, brakeTorque, dt);

    // Spinning up parts pushes back on the body: wheels pitch it, the crankshaft rocks it.
    for (let i = 0; i < 4; i++) {
      torque.addScaledVector(axles[i], (-this.wheelInertias[i] * (this.wheelSpeeds[i] - before[i])) / dt);
    }
    const kick = (spec.engine.inertia * (this.drivetrain.engine.omega - engineSpeedBefore)) / dt;
    if (spec.engine.transverse) torque.x -= kick;
    else torque.z -= kick;

    // --- Aerodynamics
    const airspeed = vBody.length();
    const q = 0.5 * AIR_DENSITY * airspeed;
    apply(vBody.clone().multiplyScalar(-q * spec.aero.dragArea), new Vector3(0, spec.aero.height - spec.cgHeight, 0));
    const dynamic = 0.5 * AIR_DENSITY * vBody.z * vBody.z;
    apply(new Vector3(0, dynamic * spec.aero.liftAreaFront, 0), new Vector3(0, 0, spec.front.z));
    apply(new Vector3(0, dynamic * spec.aero.liftAreaRear, 0), new Vector3(0, 0, spec.rear.z));

    this.collide(vBody, apply, dt);

    // --- Body acceleration. Unsprung mass is carried along in the car's plane but not vertically.
    const total = spec.mass;
    this.acceleration.set(force.x / total, force.y / this.sprungMass, force.z / total);
    const accel = this.acceleration.clone().addScaledVector(worldUp, -G);

    const I = spec.inertia;
    const alpha = new Vector3(
      (torque.x - (I.z - this.yawInertia) * w.y * w.z) / I.x,
      (torque.y - (I.x - I.z) * w.z * w.x) / this.yawInertia,
      (torque.z - (this.yawInertia - I.x) * w.x * w.y) / I.z,
    );

    // --- Wheel travel, relative to the accelerating body
    for (const wheel of wheels) {
      if (this.damage.wheels[wheel.index].lost) continue;
      const hub = this.hubPosition(wheel);
      const bodyAccel =
        accel.y + alpha.clone().cross(hub).y + w.clone().cross(w.clone().cross(hub)).y;
      const relative = wheelForce[wheel.index] / wheel.axle.unsprungMass - G * worldUp.y - bodyAccel;
      wheel.travelRate += relative * dt;
      wheel.travel += wheel.travelRate * dt;
      wheel.spinAngle = (wheel.spinAngle + this.wheelSpeeds[wheel.index] * dt) % (Math.PI * 2);
    }

    // --- Integrate the body (semi-implicit Euler)
    this.velocity.addScaledVector(accel.applyQuaternion(this.orientation), dt);
    this.position.addScaledVector(this.velocity, dt);
    w.addScaledVector(alpha, dt);
    const dq = new Quaternion(w.x * dt * 0.5, w.y * dt * 0.5, w.z * dt * 0.5, 1);
    this.orientation.multiply(dq).normalize();

    this.obstacles.step(this.ground, dt);
    this.parts.step(this.pulse, this.ground, this.obstacles, dt);
  }

  /** Hub centre in car axes, including suspension travel and crash damage */
  hubPosition(wheel: Wheel) {
    return new Vector3(wheel.side * wheel.axle.halfTrack, wheel.hubY + wheel.travel, wheel.axle.z).add(
      this.damage.wheels[wheel.index].offset,
    );
  }

  /** How fast the car drives straight at the kerb around a point. Brushing along one is harmless. */
  private kerbSpeed(at: Vector3) {
    // Averaged over a ring, as a map may draw a slanting kerb in small steps
    let [x, z] = [0, 0];
    for (let i = 0; i < 12; i++) {
      const [dx, dz] = [Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6)];
      const g = this.ground.sample(at.x + 0.6 * dx, at.z + 0.6 * dz);
      const height = g.kerb?.height ?? g.height;
      x += height * dx;
      z += height * dz;
    }
    return Math.abs(this.velocity.x * x + this.velocity.z * z) / Math.max(Math.hypot(x, z), 1e-6);
  }

  /** Let the air out, then throw the tyre off the rim in strips as it rolls. */
  private deflate(wheel: Wheel, sidewall: number, dt: number) {
    const { tire, index } = wheel;
    const harm = this.damage.wheels[index];
    const rolling = Math.abs(this.wheelSpeeds[index]) * tire.radius;
    // It stays on at walking pace, and is gone after some 300 m at speed
    harm.carcass = Math.max(0, harm.carcass - (rolling * smoothstep(3, 14, rolling) * dt) / 300);
    const target = sidewall * (1 - 0.42 * harm.carcass);
    harm.sag += (target - harm.sag) * (1 - Math.exp(-dt / 0.05));
    tire.flat += (1 - tire.flat) * (1 - Math.exp(-dt / 0.05));
    tire.radius = tire.spec.radius - harm.sag;
    if (harm.carcass < 0.2 && wheel.onGround) wheel.scrape = this.speed;
  }

  /** A corner that lost its wheel drops onto the brake disc and scrapes along. */
  private slideOnHub(wheel: Wheel, vBody: Vector3, apply: (f: Vector3, at: Vector3) => void) {
    wheel.travel = wheel.travelRate = wheel.load = 0;
    wheel.onGround = false;
    wheel.force.set(0, 0, 0);
    wheel.tire.update(0, 0, 0, 0, 0, 0, 0);
    const toBody = this.orientation.clone().invert();
    const at = this.hubPosition(wheel).addScaledVector(new Vector3(0, 1, 0).applyQuaternion(toBody), -DISC_RADIUS);
    wheel.contact.copy(at).applyQuaternion(this.orientation).add(this.position);
    const g = this.ground.sample(wheel.contact.x, wheel.contact.z);
    const depth = (g.height - wheel.contact.y) * g.normal.y;
    if (depth <= 0) return;
    const n = g.normal.clone().applyQuaternion(toBody);
    const v = this.angularVelocity.clone().cross(at).add(vBody);
    const vn = v.dot(n);
    const push = clamp(220_000 * depth - 7000 * vn, 0, 60_000);
    v.addScaledVector(n, -vn);
    wheel.scrape = v.length();
    wheel.contact.y += depth;
    wheel.normal.copy(g.normal);
    wheel.surface = g.kind;
    apply(n.multiplyScalar(push).addScaledVector(v, (-0.45 * push) / Math.max(wheel.scrape, 0.1)), at);
  }

  /** Ackermann geometry: the inside wheel turns more so both roll around the same centre. */
  private updateSteering(steer: number) {
    const { spec, wheels } = this;
    const angle = clamp(steer, -1, 1) * spec.steering.maxAngle;
    const wheelbase = spec.front.z - spec.rear.z;
    const tan = Math.tan(angle);
    for (const wheel of wheels) {
      wheel.steerAngle = this.damage.wheels[wheel.index].toe;
      if (wheel.index < 2) wheel.steerAngle += Math.atan((wheelbase * tan) / (wheelbase - wheel.side * spec.front.halfTrack * tan));
    }
  }

  /** Bodywork against obstacles, and against the ground when rolled or bottomed out. */
  private collide(vBody: Vector3, apply: (f: Vector3, at: Vector3) => void, dt: number) {
    if (this.sinceSearch-- <= 0) {
      this.sinceSearch = 20;
      this.nearby = this.obstacles.near(this.position, 4);
    }
    const { bodywork, orientation, position } = this;
    const toBody = orientation.clone().invert();
    const worldUp = new Vector3(0, 1, 0).applyQuaternion(toBody);
    const upright = worldUp.y > 0.6;
    const narrow = clamp(Math.pow(27 / Math.max(this.contacts, 1), 0.35), 1, 1.8);
    const normal = new Vector3();
    const at = new Vector3();
    const point = new Vector3();
    const loads = new Map<Obstacle, number>();
    let contacts = 0;
    let strongest = 0;
    const total = new Vector3();

    const touch = (node: CrushNode, depth: number, obstacle: Obstacle | null, friction: number) => {
      const n = normal.clone().applyQuaternion(toBody);
      const v = this.angularVelocity.clone().cross(at).add(vBody);
      if (obstacle?.awake) v.sub(obstacle.velocityAt(point).applyQuaternion(toBody));
      // Light objects get a softer contact, or they would be flung by the integrator.
      const mass = obstacle?.mass ?? Infinity;
      const stiffness = Math.min(node.core ? CORE_STIFFNESS : CONTACT_STIFFNESS, mass * 4000);
      const vn = v.dot(n);
      const spring = bodywork.press(node, depth, stiffness, n, narrow);
      // Crumpled metal gives back little of what it absorbed.
      const recovery = vn > 0.05 ? 0.4 : 1;
      const push = recovery * clamp(spring - Math.min(2500, mass * 8) * vn, 0, spring * 1.3);
      const slide = v.addScaledVector(n, -vn);
      // Against a wall, crumpled metal shears up and down easily: the tail can rise.
      if (obstacle && Math.abs(normal.y) < 0.5) slide.addScaledVector(worldUp, -0.9 * slide.dot(worldUp));
      const f = n.multiplyScalar(push).addScaledVector(slide, (-friction * push) / Math.max(slide.length(), 1));
      apply(f, at);
      contacts++;
      total.add(f);
      if (obstacle) {
        loads.set(obstacle, (loads.get(obstacle) ?? 0) + push);
        obstacle.push(f.clone().negate().applyQuaternion(orientation), point, dt);
      }
      if (push > strongest) {
        strongest = push;
        this.crash.point.copy(point);
      }
    };

    // Point on the car's centre line nearest to each obstacle
    const centres = this.nearby.map((o) => {
      const local = o.position.clone().sub(position).applyQuaternion(toBody);
      return local.set(0, 0, clamp(local.z, -0.4, 0.4)).applyQuaternion(orientation).add(position);
    });

    for (const node of bodywork.nodes) {
      const checkGround = !upright || node.underside;
      if (!checkGround && this.nearby.length === 0) continue;
      at.addVectors(node.rest, node.offset);
      point.copy(at).applyQuaternion(orientation).add(position);
      for (let i = 0; i < this.nearby.length; i++) {
        const o = this.nearby[i];
        if (o.broken) continue;
        const depth = o.probeCar(point, centres[i], normal);
        if (depth > 0) touch(node, depth, o, 0.35);
      }
      if (checkGround) {
        const g = this.ground.sample(point.x, point.z);
        const depth = (g.height - point.y) * g.normal.y;
        if (depth > 0) {
          normal.copy(g.normal);
          touch(node, depth, null, 0.5);
        }
      }
    }
    // Last resort for extreme speeds: a fixed pole never crosses the middle of the car.
    this.nearby.forEach((o, i) => {
      if (o.shape.kind !== 'cylinder' || o.movable || o.broken) return;
      if (Math.abs(centres[i].y - o.position.y) > o.shape.half) return;
      const away = centres[i].clone().sub(o.position).setY(0);
      if (away.length() > o.shape.radius + 0.4) return;
      const n = away.normalize().applyQuaternion(toBody);
      const r = o.position.clone().setY(centres[i].y).sub(position).applyQuaternion(toBody);
      const closing = -this.angularVelocity.clone().cross(r).add(vBody).dot(n);
      if (closing <= 0) return;
      const arm = r.clone().cross(n);
      const { inertia, mass } = this.spec;
      const give = 1 / mass + arm.x ** 2 / inertia.x + arm.y ** 2 / this.yawInertia + arm.z ** 2 / inertia.z;
      const stop = n.multiplyScalar(closing / give / 0.006); // brings it to rest in about 6 ms
      apply(stop, r);
      total.add(stop);
      contacts++;
    });
    for (const [o, load] of loads) if (load > o.breakForce) o.broken = this.velocity.clone();
    this.contacts = contacts;
    this.recordCrash(total.length() / this.spec.mass, dt);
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
    c.frameG = Math.max(c.frameG, this.pulse);
  }

  /** Undo all damage on the spot. If the car is wedged into something, back it out first. */
  repair() {
    this.bodywork.repair();
    this.damage.repair();
    this.parts.repair();
    for (const { tire } of this.wheels) {
      tire.renew();
      tire.radius = tire.spec.radius;
    }
    // Put the wheels back on top of the road, not through it
    const sunk = this.wheels.map((w) => {
      const hub = this.hubPosition(w).applyQuaternion(this.orientation).add(this.position);
      return this.ground.sample(hub.x, hub.z).height + w.axle.tire.radius - hub.y;
    });
    this.position.y += Math.max(0, ...sunk) > 0.05 ? Math.max(...sunk) : 0;
    this.pulse = 0;
    Object.assign(this.crash, { speed: 0, peakG: 0, frameG: 0 });
    this.sinceContact = 1;

    const normal = new Vector3();
    for (const o of this.obstacles.near(this.position, 4)) {
      const away = this.position.clone().sub(o.position).applyQuaternion(o.rotation.clone().invert());
      if (o.shape.kind === 'box') {
        // Leave through the face the middle of the car is on
        const throughX = Math.abs(away.x) - o.shape.half.x > Math.abs(away.z) - o.shape.half.z;
        away.set(throughX ? away.x : 0, 0, throughX ? 0 : away.z);
      }
      away.applyQuaternion(o.rotation).setY(0).normalize();
      const inside = () =>
        this.bodywork.nodes.some((n) => o.probe(n.rest.clone().applyQuaternion(this.orientation).add(this.position), normal) > 0);
      for (let i = 0; i < 80 && inside(); i++) {
        this.position.addScaledVector(away, 0.05);
        this.velocity.set(0, 0, 0);
        this.angularVelocity.set(0, 0, 0);
      }
    }
  }
}
