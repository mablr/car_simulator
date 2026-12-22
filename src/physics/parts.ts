import { Quaternion, Vector3 } from 'three';
import type { Bodywork } from './bodywork';
import type { Ground } from './ground';
import { Obstacle, type ObstacleSet } from './obstacles';
import { clamp } from './util';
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
}

const panel = (name: string, [x, y, z]: number[], [hx, hy, hz]: number[], mass: number, crush: number, g: number): PartSpec => ({
  name, at: new Vector3(x, y, z), half: new Vector3(hx, hy, hz), mass, crush, g,
});

/** Panels of the A110 that can come off. Mostly aluminium, so light. */
export const PANELS: readonly PartSpec[] = [
  panel('front bumper', [0, 0.32, 2.02], [0.78, 0.15, 0.16], 7, 0.42, 140),
  panel('rear bumper', [0, 0.4, -1.8], [0.74, 0.18, 0.14], 7, 0.4, 300),
  panel('bonnet', [0, 0.83, 1.5], [0.62, 0.05, 0.4], 8, 0.34, 170),
  panel('engine lid', [0, 0.88, -1.6], [0.55, 0.05, 0.26], 7, 0.3, 260),
  ...[1, -1].flatMap((s) => {
    const side = s > 0 ? 'left' : 'right';
    return [
      panel(`${side} door`, [s * 0.86, 0.52, 0.22], [0.05, 0.32, 0.64], 19, 0.26, 330),
      panel(`${side} wing`, [s * 0.82, 0.68, 1.4], [0.1, 0.16, 0.48], 4, 0.34, 240),
      panel(`${side} mirror`, [s * 0.88, 0.93, 0.6], [0.09, 0.06, 0.07], 1, 0.12, 110),
    ];
  }),
];
/** A wheel takes its upright and broken links along */
const WHEEL_CRUSH = 0.42;
const WHEEL_G = 500;

/** A wheel on the loose: rests on its tread, so it rolls. Its axle is x. */
class LooseWheel extends Obstacle {
  protected override readonly maxSpin = 160;
  protected override readonly rollingLoss = 5;

  protected override corners() {
    const { x: h, y: r } = this.extent;
    const axle = new Vector3(1, 0, 0).applyQuaternion(this.rotation);
    const down = new Vector3(0, -1, 0).addScaledVector(axle, axle.y);
    if (down.lengthSq() < 1e-4) down.set(0, 0, 1).applyQuaternion(this.rotation);
    down.normalize();
    const ahead = axle.clone().cross(down);
    return [down, ahead, ahead.clone().negate(), down.clone().negate()].flatMap((d) =>
      [h, -h].map((side) => this.position.clone().addScaledVector(d, r).addScaledVector(axle, side)),
    );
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
  private tick = 0;
  private sinceSearch = 0;

  constructor(private readonly car: Vehicle) {}

  isLoose(kind: LoosePart['kind'], index: number) {
    return this.loose.some((p) => p.kind === kind && p.index === index);
  }

  /** @param pulse current deceleration of the car, g */
  step(pulse: number, ground: Ground, obstacles: ObstacleSet, dt: number) {
    if (++this.tick % EVERY) return;
    if (pulse > 1.5) this.strain(pulse);
    if (!this.loose.length) return;
    const search = this.sinceSearch-- <= 0;
    if (search) this.sinceSearch = 12;
    for (const part of this.loose) {
      const { body } = part;
      this.keepOutOfCar(body);
      if (!body.awake) continue;
      if (search) part.others = obstacles.near(body.position, body.reach + 3);
      body.step(ground, part.others, dt * EVERY);
    }
  }

  /** Break whatever the crash has overloaded. */
  private strain(pulse: number) {
    const { car } = this;
    const { bodywork, damage, spec } = car;
    const load = (at: Vector3, range: number, crush: number, g: number) => bodywork.offsetNear(at, range).length() / crush + pulse / g;
    car.wheels.forEach((wheel, i) => {
      const harm = damage.wheels[i];
      const rest = new Vector3(wheel.side * wheel.axle.halfTrack, wheel.hubY, wheel.axle.z);
      if (harm.lost || load(rest, 0.5, WHEEL_CRUSH, WHEEL_G) < 1) return;
      const { radius, width } = wheel.axle.tire;
      const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), wheel.steerAngle);
      turn.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), wheel.spinAngle));
      const body = new LooseWheel({ kind: 'box', half: new Vector3(width / 2, radius, radius) }, new Vector3(), { mass: wheel.axle.unsprungMass });
      this.release({ kind: 'wheel', index: i, centre: car.hubPosition(wheel), body, others: [] }, pulse, turn, car.wheelSpeed(i));
      harm.lost = true;
    });
    PANELS.forEach((p, index) => {
      if (this.isLoose('panel', index)) return;
      const centre = p.at.clone().setY(p.at.y - spec.cgHeight);
      if (load(centre, 0.55, p.crush, p.g) < 1) return;
      const body = new Obstacle({ kind: 'box', half: p.half }, new Vector3(), { mass: p.mass });
      // Tumbling, it shows the wind about half of its largest face
      const [, b, c] = p.half.toArray().sort((m, n) => m - n);
      body.airDrag = (0.5 * 1.2 * 2 * b * c) / p.mass;
      centre.add(bodywork.offsetNear(centre, 0.55));
      this.release({ kind: 'panel', index, centre, body, others: [] }, pulse, new Quaternion(), 0);
    });
  }

  private release(part: LoosePart, pulse: number, turn: Quaternion, rolling: number) {
    const { car } = this;
    const { body, centre } = part;
    body.position.copy(centre).applyQuaternion(car.orientation).add(car.position);
    body.rotation.copy(car.orientation).multiply(turn);
    // It keeps the speed it had, plus a push outwards from the metal springing back
    const kick = 1 + clamp(pulse / 60, 0, 3);
    const out = new Vector3(Math.sign(centre.x) * Math.min(1, Math.abs(centre.x) * 1.4), 0.9, centre.z * 0.15);
    body.velocity
      .copy(car.angularVelocity).cross(centre)
      .addScaledVector(out, part.kind === 'wheel' ? kick * 0.7 : kick)
      .applyQuaternion(car.orientation)
      .add(car.velocity);
    // Every part tumbles its own way, the same each time
    const k = part.index * 2.4 + centre.z;
    body.spin.set(Math.sin(k) * 1.6, Math.cos(k * 1.7), Math.sin(k * 2.3)).multiplyScalar(part.kind === 'wheel' ? kick * 0.5 : kick * 1.5);
    if (rolling) body.spin.addScaledVector(new Vector3(1, 0, 0).applyQuaternion(body.rotation), rolling);
    body.awake = true;
    this.sinceSearch = 0;
    this.loose.push(part);
  }

  /** The car sweeps loose parts aside, through whichever side is nearest. */
  private keepOutOfCar(body: Obstacle) {
    const { car } = this;
    if (body.position.distanceToSquared(car.position) > 7) return;
    const p = body.position.clone().sub(car.position).applyQuaternion(car.orientation.clone().invert());
    const long = p.z > 0 ? 2.15 - car.bodywork.maxCrush(NOSE) : 1.9 - car.bodywork.maxCrush(TAIL);
    const deep = [0.85 - Math.abs(p.x), 0.5 - Math.abs(p.y), long - Math.abs(p.z)];
    const depth = Math.min(...deep);
    if (depth <= 0.02) return;
    const out = new Vector3();
    const axis = (['x', 'y', 'z'] as const)[deep.indexOf(depth)];
    out[axis] = axis === 'y' ? 1 : Math.sign(p[axis]) || 1;
    out.applyQuaternion(car.orientation);
    const lacking = car.velocity.dot(out) + Math.min(depth * 8, 3) - body.velocity.dot(out);
    if (lacking <= 0) return;
    body.velocity.addScaledVector(out, lacking);
    body.awake = true;
  }

  repair() {
    this.loose.length = 0;
  }
}

type Filter = NonNullable<Parameters<Bodywork['maxCrush']>[0]>;
const NOSE: Filter = (n) => n.rest.z > 1.9 && Math.abs(n.rest.x) < 0.45;
const TAIL: Filter = (n) => n.rest.z < -1.6 && Math.abs(n.rest.x) < 0.45;
