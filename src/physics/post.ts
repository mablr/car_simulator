import { Vector3 } from 'three';
import { Obstacle } from './obstacles';

/** How high up a bumper meets it, m */
const CONTACT = 0.5;
/** Pushed this far over at that height, the foot tears off its bolts, m */
const TEAR = 0.85;

/**
 * A metal post on a foot plate: springs back from a nudge, then buckles near the ground and stays bent,
 * at a steady force, which is how lighting columns take the speed out of a car (EN 12767). Too far over, it tears off.
 */
export class Post extends Obstacle {
  override readonly yields = true;
  /** How far it is pushed over at bumper height, world */
  readonly lean = new Vector3();
  /** Something about it has changed since somebody last looked */
  stirred = false;
  private readonly home: Vector3;
  private readonly shove = new Vector3();

  /** @param strength force at bumper height that buckles it, N. @param weight kg */
  constructor(radius: number, readonly height: number, foot: Vector3, readonly strength: number, readonly weight: number) {
    super({ kind: 'cylinder', radius, half: height / 2 }, new Vector3(foot.x, foot.y + height / 2, foot.z), { matter: 'metal' });
    this.home = this.position.clone();
  }

  /** Angle from upright, rad */
  get angle() {
    return Math.atan(this.lean.length() / CONTACT);
  }

  override pushScalar(fx: number, _fy: number, fz: number) {
    this.shove.x += fx;
    this.shove.z += fz;
  }

  override struck(load: number, by: Vector3, dt: number) {
    if (load > this.jolt) this.jolt = load;
    if (load > 2000) this.stirred = true;
    const { shove: push, lean } = this;
    const force = push.length();
    let kg = 0;
    // Metal hardens a little as it folds
    const over = force - this.strength * (1 + 0.25 * lean.length());
    if (over > 0) {
      const far = Math.min(over / 1.5e6, 0.06 * (dt / 0.001));
      lean.addScaledVector(push, far / force);
      this.position.copy(this.home).add(lean);
      if (lean.length() > TEAR) {
        this.broken = by.clone();
        kg = this.weight;
      }
    }
    push.set(0, 0, 0);
    return kg;
  }

  override reset() {
    super.reset();
    this.lean.set(0, 0, 0);
    this.shove.set(0, 0, 0);
    this.position.copy(this.home);
    this.stirred = false;
  }
}
