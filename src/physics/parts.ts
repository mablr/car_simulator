import { Quaternion, Vector3 } from 'three';
import type { Ground } from './ground';
import { Obstacle, type ObstacleSet } from './obstacles';
import { clamp } from './util';
import type { Patch } from './bodywork';
import type { Vehicle } from './vehicle';

export interface PartSpec {
  readonly name: string;
  /** Middle and half size, car axes with y = 0 on the road */
  readonly at: Vector3;
  readonly half: Vector3;
  readonly mass: number;
  /** Its mounts give way when the metal around them has moved this far (m)... */
  readonly crush: number;
  /** ...or under this deceleration alone (g). The two add up. */
  readonly g: number;
  /** How far the panel goes in behind its paint, m; only for show */
  readonly thick: number;
  /** How much of its shape it takes back once free, 0..1; only for show */
  readonly spring: number;
}

const panel = (name: string, [x, y, z]: number[], [hx, hy, hz]: number[], mass: number, crush: number, g: number, thick = 0, spring = 0.35): PartSpec => ({
  name, at: new Vector3(x, y, z), half: new Vector3(hx, hy, hz), mass, crush, g, thick, spring,
});

export type BodyProfile = 'a110' | 'quattro' | 'rb19';

/** Panels of the A110 that can come off. Mostly aluminium, so light. */
export const PANELS: readonly PartSpec[] = [
  panel('front bumper', [0, 0.32, 2.02], [0.78, 0.15, 0.16], 7, 0.42, 140, 0.05, 0.8),
  panel('rear bumper', [0, 0.4, -1.8], [0.74, 0.18, 0.14], 7, 0.4, 300, 0.05, 0.8),
  panel('bonnet', [0, 0.83, 1.5], [0.62, 0.05, 0.4], 8, 0.34, 170, 0.035),
  panel('engine lid', [0, 0.88, -1.6], [0.55, 0.05, 0.26], 7, 0.3, 260, 0.035),
  ...[1, -1].flatMap((s) => {
    const side = s > 0 ? 'left' : 'right';
    return [
      panel(`${side} door`, [s * 0.86, 0.52, 0.22], [0.05, 0.32, 0.64], 19, 0.26, 330, 0.11),
      panel(`${side} wing`, [s * 0.82, 0.68, 1.4], [0.1, 0.16, 0.48], 4, 0.34, 240, 0.03, 0.6),
      panel(`${side} mirror`, [s * 0.88, 0.93, 0.6], [0.09, 0.06, 0.07], 1, 0.12, 110),
    ];
  }),
];

/** Panels of the 1985 Audi Sport Quattro S1 (Group B). Same names & order as PANELS. */
export const QUATTRO_PANELS: readonly PartSpec[] = [
  panel('front bumper', [0, 0.44, 1.98], [0.86, 0.2, 0.16], 8, 0.44, 155, 0.05, 0.75),
  panel('rear bumper', [0, 0.46, -1.94], [0.84, 0.18, 0.14], 7, 0.42, 300, 0.05, 0.75),
  panel('bonnet', [0, 0.86, 1.38], [0.68, 0.05, 0.54], 9, 0.36, 185, 0.035),
  panel('engine lid', [0, 0.95, -1.68], [0.68, 0.1, 0.32], 10, 0.34, 260, 0.035),
  ...[1, -1].flatMap((s) => {
    const side = s > 0 ? 'left' : 'right';
    return [
      panel(`${side} door`, [s * 0.88, 0.6, 0.02], [0.05, 0.33, 0.56], 20, 0.28, 340, 0.11),
      panel(`${side} wing`, [s * 0.87, 0.66, 1.24], [0.11, 0.2, 0.56], 5, 0.36, 250, 0.035, 0.6),
      panel(`${side} mirror`, [s * 0.91, 1.0, 0.42], [0.09, 0.06, 0.08], 1, 0.13, 115),
    ];
  }),
];

/** Panels of the 2023 Red Bull RB19 (F1). The first are named and ordered as PANELS, so CarModel maps cleanly. Carbon: it hardly bends, and breaks. */
export const RB19_PANELS: readonly PartSpec[] = [
  panel('front bumper', [0, 0.16, 2.68], [0.44, 0.1, 0.2], 5, 0.17, 105, 0.012, 0.9), // middle of the front wing
  panel('rear bumper', [0, 0.7, -2.38], [0.5, 0.24, 0.2], 9, 0.2, 170, 0.012, 0.9), // rear wing
  panel('bonnet', [0, 0.3, 2.38], [0.15, 0.14, 0.36], 7, 0.3, 175, 0.015, 0.6), // nose
  panel('engine lid', [0, 0.72, -1.25], [0.3, 0.22, 0.76], 6, 0.2, 190, 0.012, 0.8),
  ...[1, -1].flatMap((s) => {
    const side = s > 0 ? 'left' : 'right';
    return [
      panel(`${side} door`, [s * 0.64, 0.36, -0.35], [0.22, 0.22, 0.88], 8, 0.2, 210, 0.015, 0.7), // sidepod
      panel(`${side} wing`, [s * 0.74, 0.11, -0.25], [0.16, 0.05, 1.15], 5, 0.15, 150, 0.012, 0.8), // edge of the floor
      panel(`${side} mirror`, [s * 0.48, 0.68, 0.42], [0.09, 0.05, 0.07], 0.7, 0.12, 100),
    ];
  }),
  ...[1, -1].map((s) => panel(`${s > 0 ? 'left' : 'right'} tip`, [s * 0.72, 0.18, 2.5], [0.26, 0.12, 0.22], 3, 0.1, 130, 0.012, 0.9)), // outer end of the front wing
];
/** Share of the downforce that goes with each, front and rear */
const DOWNFORCE: Record<string, readonly [number, number]> = {
  'front bumper': [0.4, 0], 'left tip': [0.15, 0], 'right tip': [0.15, 0], 'rear bumper': [0, 0.45], 'left wing': [0.1, 0.12], 'right wing': [0.1, 0.12],
};
/** What hangs on another panel of the RB19, and goes when that does */
const HANGS_ON: Record<string, string> = { 'front bumper': 'bonnet' };

export function panelsFor(profile: BodyProfile = 'a110'): readonly PartSpec[] {
  return profile === 'rb19' ? RB19_PANELS : profile === 'quattro' ? QUATTRO_PANELS : PANELS;
}
/** A wheel takes its upright and broken links along */
const WHEEL_CRUSH = 0.42;
const WHEEL_G = 500;
/** The same for one on slender arms out in the open */
const ARMS_CRUSH = 0.15;
const ARMS_G = 260;
/** Such a wheel stays tied to the chassis: how far it gets, m, what jolt the ropes still stand, g, and how hard they may be jerked, m/s */
const TETHER = 0.86;
const TETHER_G = 170;
const TETHER_JERK = 26;

const _lwAxle = new Vector3();
const _lwDown = new Vector3();
const _lwAhead = new Vector3();
const _strainOffset = new Vector3();
const _keepP = new Vector3();
const _keepOut = new Vector3();
const _keepInvQ = new Quaternion();
const _axisY = new Vector3(0, 1, 0);
const _axisX = new Vector3(1, 0, 0);
const _relOut = new Vector3();
const _relAxis = new Vector3();
const _idQuat = new Quaternion();
const _tieFrom = new Vector3();
const _tieAlong = new Vector3();
const _tieV = new Vector3();

/** A wheel on the loose: rests on its tread, so it rolls. Its axle is x. */
class LooseWheel extends Obstacle {
  protected override readonly maxSpin = 160;
  protected override readonly rollingLoss = 5;

  protected override fillCorners(out: Vector3[]): number {
    const h = this.hx;
    const r = this.hy;
    _lwAxle.set(1, 0, 0).applyQuaternion(this.rotation);
    _lwDown.set(0, -1, 0).addScaledVector(_lwAxle, _lwAxle.y);
    if (_lwDown.lengthSq() < 1e-4) _lwDown.set(0, 0, 1).applyQuaternion(this.rotation);
    _lwDown.normalize();
    _lwAhead.crossVectors(_lwAxle, _lwDown);

    const px = this.position.x;
    const py = this.position.y;
    const pz = this.position.z;
    const ax = _lwAxle.x * h;
    const ay = _lwAxle.y * h;
    const az = _lwAxle.z * h;
    const dx = _lwDown.x * r;
    const dy = _lwDown.y * r;
    const dz = _lwDown.z * r;
    const fx = _lwAhead.x * r;
    const fy = _lwAhead.y * r;
    const fz = _lwAhead.z * r;

    out[0].set(px + dx + ax, py + dy + ay, pz + dz + az);
    out[1].set(px + dx - ax, py + dy - ay, pz + dz - az);
    out[2].set(px + fx + ax, py + fy + ay, pz + fz + az);
    out[3].set(px + fx - ax, py + fy - ay, pz + fz - az);
    out[4].set(px - fx + ax, py - fy + ay, pz - fz + az);
    out[5].set(px - fx - ax, py - fy - ay, pz - fz - az);
    out[6].set(px - dx + ax, py - dy + ay, pz - dz + az);
    out[7].set(px - dx - ax, py - dy - ay, pz - dz - az);
    return 8;
  }
}

export interface LoosePart {
  /** Index into PANELS, or the wheel's number */
  readonly kind: 'panel' | 'wheel';
  readonly index: number;
  /** Where its middle was when it came off, car axes from the CG */
  readonly centre: Vector3;
  readonly body: Obstacle;
  others: Obstacle[];
  /** Where on the car it is still tied, car axes from the CG */
  tether?: Vector3;
}

/** Loose parts are light and out of the driver's hands: a coarser step will do. */
const EVERY = 4;

/**
 * Breaks whole parts off the car and lets them tumble.
 *
 * Every part hangs on mounts with one breaking point, so it leaves in one piece. Once off
 * it is a plain rigid body that goes to sleep as soon as it lies still.
 */
export class Parts {
  readonly loose: LoosePart[] = [];
  readonly panels: readonly PartSpec[];
  private readonly profile: BodyProfile;
  private tick = 0;
  private sinceSearch = 0;
  private panelLooseMask = 0;
  /** What the wings and the floor still press down, front and rear, 1 = all of it */
  readonly downforce = [1, 1];
  /** The bodywork around each wheel and each panel, which holds them */
  private readonly arches: Patch[];
  private readonly mounts: Patch[];

  constructor(private readonly car: Vehicle, profile: BodyProfile = 'a110') {
    this.profile = profile;
    this.panels = panelsFor(profile);
    const { bodywork, spec, wheels } = car;
    this.arches = wheels.map((w) => bodywork.patch(new Vector3(w.side * w.axle.halfTrack, w.hubY, w.axle.z), 0.5));
    this.mounts = this.panels.map((p) => bodywork.patch(new Vector3(p.at.x, p.at.y - spec.cgHeight, p.at.z), 0.55));
  }

  isLoose(kind: LoosePart['kind'], index: number) {
    if (kind === 'panel') return (this.panelLooseMask & (1 << index)) !== 0;
    for (let i = 0; i < this.loose.length; i++) {
      const p = this.loose[i];
      if (p.kind === kind && p.index === index) return true;
    }
    return false;
  }

  /** @param pulse current deceleration of the car, g */
  step(pulse: number, ground: Ground, obstacles: ObstacleSet, dt: number) {
    if (++this.tick % EVERY) return;
    if (pulse > 1.5) this.strain(pulse);
    const len = this.loose.length;
    if (!len) return;
    const search = this.sinceSearch-- <= 0;
    if (search) this.sinceSearch = 12;
    const subDt = dt * EVERY;
    for (let i = 0; i < len; i++) {
      const part = this.loose[i];
      const { body } = part;
      this.keepOutOfCar(body);
      if (part.tether && this.car.speed > 0.3) body.awake = true;
      if (!body.awake) continue;
      if (search) obstacles.nearInto(body.position.x, body.position.z, body.reach + 3, part.others);
      body.step(ground, part.others, subDt);
      if (part.tether) this.hold(part, pulse);
    }
  }

  /** Ropes keep a wheel that has come off close to the car, and the car pays for dragging it along. */
  private hold(part: LoosePart, pulse: number) {
    const { car } = this;
    const { body } = part;
    // Two of them on their ropes end up in the same spot sooner or later
    for (const other of this.loose) {
      if (other === part || !other.tether) continue;
      const apart = _tieAlong.subVectors(body.position, other.body.position);
      const d = apart.length();
      if (d < 0.62 && d > 1e-3) {
        apart.divideScalar(d);
        const closing = _tieV.subVectors(body.velocity, other.body.velocity).dot(apart);
        body.velocity.addScaledVector(apart, Math.max(0, -closing) * 0.5 + (0.62 - d) * 4);
      }
    }
    const from = _tieFrom.copy(part.tether!).applyQuaternion(car.orientation);
    const along = _tieAlong.copy(from).add(car.position).sub(body.position);
    const far = along.length();
    if (far <= TETHER) return;
    along.divideScalar(far);
    const pull = _tieV.copy(car.angularVelocity).cross(part.tether!).applyQuaternion(car.orientation).add(car.velocity).sub(body.velocity).dot(along);
    if (pull > TETHER_JERK || pulse > TETHER_G) {
      part.tether = undefined;
      return;
    }
    const change = Math.max(0, pull) + Math.min(4, (far - TETHER) * 12);
    body.velocity.addScaledVector(along, change);
    body.spin.multiplyScalar(0.985);
    if (pull > 0) car.velocity.addScaledVector(along, (-pull * body.mass) / car.spec.mass);
  }

  /** Break whatever the crash has overloaded. */
  private strain(pulse: number) {
    const { car } = this;
    const { bodywork, damage, spec, wheels } = car;
    for (let i = 0; i < wheels.length; i++) {
      const harm = damage.wheels[i];
      if (harm.lost) continue;
      const wheel = wheels[i];
      const shift = bodywork.wheelShift(i);
      if (shift) {
        if (shift.length() / ARMS_CRUSH + pulse / ARMS_G < 1) continue;
      } else {
        bodywork.offsetOf(this.arches[i], _strainOffset);
        if (_strainOffset.length() / WHEEL_CRUSH + pulse / WHEEL_G < 1) continue;
      }
      const { radius, width } = wheel.axle.tire;
      const turn = new Quaternion().setFromAxisAngle(_axisY, wheel.steerAngle);
      turn.multiply(new Quaternion().setFromAxisAngle(_axisX, wheel.spinAngle));
      const body = new LooseWheel({ kind: 'box', half: new Vector3(width / 2, radius, radius) }, new Vector3(), { mass: wheel.axle.unsprungMass });
      const tether = shift && pulse < TETHER_G ? new Vector3(wheel.side * 0.2, wheel.hubY, wheel.axle.z) : undefined;
      this.release({ kind: 'wheel', index: i, centre: car.hubPosition(wheel), body, others: [], tether }, pulse, turn, car.wheelSpeed(i) * (shift ? 0.3 : 1));
      harm.lost = true;
      if (shift) bodywork.dropWheel(i);
    }
    const panels = this.panels;
    for (let index = 0; index < panels.length; index++) {
      if ((this.panelLooseMask & (1 << index)) !== 0) continue;
      const p = panels[index];
      bodywork.offsetOf(this.mounts[index], _strainOffset);
      const carrier = this.profile === 'rb19' ? HANGS_ON[p.name] : undefined;
      if (_strainOffset.length() / p.crush + pulse / p.g < 1 && !(carrier && this.isLoose('panel', panels.findIndex((q) => q.name === carrier)))) continue;
      const body = new Obstacle({ kind: 'box', half: p.half }, new Vector3(), { mass: p.mass });
      // Tumbling, it shows the wind about half of its largest face
      const hx = p.half.x;
      const hy = p.half.y;
      const hz = p.half.z;
      const minH = hx < hy ? (hx < hz ? hx : hz) : (hy < hz ? hy : hz);
      const area = minH === hx ? hy * hz : minH === hy ? hx * hz : hx * hy;
      body.airDrag = (0.5 * 1.2 * 2 * area) / p.mass;
      const centre = new Vector3(p.at.x + _strainOffset.x, p.at.y - spec.cgHeight + _strainOffset.y, p.at.z + _strainOffset.z);
      this.panelLooseMask |= 1 << index;
      if (this.profile === 'rb19') {
        const [front, rear] = DOWNFORCE[p.name] ?? [0, 0];
        this.downforce[0] = Math.max(0.1, this.downforce[0] - front);
        this.downforce[1] = Math.max(0.1, this.downforce[1] - rear);
      }
      this.release({ kind: 'panel', index, centre, body, others: [] }, pulse, _idQuat, 0);
    }
  }

  private release(part: LoosePart, pulse: number, turn: Quaternion, rolling: number) {
    const { car } = this;
    const { body, centre } = part;
    body.position.copy(centre).applyQuaternion(car.orientation).add(car.position);
    body.rotation.copy(car.orientation).multiply(turn);
    body.syncTransform();
    // It keeps the speed it had, plus a push outwards from the metal springing back
    const kick = 1 + clamp(pulse / 60, 0, 3);
    _relOut.set(Math.sign(centre.x) * Math.min(1, Math.abs(centre.x) * 1.4), 0.9, centre.z * 0.15);
    body.velocity
      .copy(car.angularVelocity).cross(centre)
      .addScaledVector(_relOut, part.kind === 'wheel' ? kick * 0.7 : kick)
      .applyQuaternion(car.orientation)
      .add(car.velocity);
    // Every part tumbles its own way, the same each time
    const k = part.index * 2.4 + centre.z;
    body.spin.set(Math.sin(k) * 1.6, Math.cos(k * 1.7), Math.sin(k * 2.3)).multiplyScalar(part.kind === 'wheel' ? kick * 0.5 : kick * 1.5);
    if (rolling) body.spin.addScaledVector(_relAxis.set(1, 0, 0).applyQuaternion(body.rotation), rolling);
    body.awake = true;
    this.sinceSearch = 0;
    this.loose.push(part);
  }

  /** The car sweeps loose parts aside, through whichever side is nearest. */
  private keepOutOfCar(body: Obstacle) {
    const { car } = this;
    const isRb19 = this.profile === 'rb19';
    if (body.position.distanceToSquared(car.position) > (isRb19 ? 10 : 7)) return;
    _keepInvQ.copy(car.orientation).conjugate();
    _keepP.subVectors(body.position, car.position).applyQuaternion(_keepInvQ);
    const isQuattro = this.profile === 'quattro';
    const long = _keepP.z > 0
      ? (isRb19 ? 2.82 : isQuattro ? 2.08 : 2.15) - car.bodywork.maxNoseCrush()
      : (isRb19 ? 2.55 : isQuattro ? 2.02 : 1.9) - car.bodywork.maxTailCrush();
    // Between the wheels of an open car there is only its slender middle
    const waist = _keepP.z > 1.1 ? 0.5 : _keepP.z < -1.1 ? 0.56 : 0.9;
    const dx = (isRb19 ? waist : isQuattro ? 0.89 : 0.85) - Math.abs(_keepP.x);
    const dy = (isRb19 ? 0.48 : isQuattro ? 0.62 : 0.5) - Math.abs(_keepP.y);
    const dz = long - Math.abs(_keepP.z);
    let depth = dx;
    let axis = 0;
    if (dy < depth) {
      depth = dy;
      axis = 1;
    }
    if (dz < depth) {
      depth = dz;
      axis = 2;
    }
    if (depth <= 0.02) return;
    if (axis === 0) _keepOut.set(_keepP.x < 0 ? -1 : 1, 0, 0);
    else if (axis === 1) _keepOut.set(0, 1, 0);
    else _keepOut.set(0, 0, _keepP.z < 0 ? -1 : 1);
    _keepOut.applyQuaternion(car.orientation);
    const lacking = car.velocity.dot(_keepOut) + (depth * 8 < 3 ? depth * 8 : 3) - body.velocity.dot(_keepOut);
    if (lacking <= 0) return;
    body.velocity.addScaledVector(_keepOut, lacking);
    body.awake = true;
  }

  repair() {
    this.loose.length = 0;
    this.panelLooseMask = 0;
    this.downforce.fill(1);
  }
}
