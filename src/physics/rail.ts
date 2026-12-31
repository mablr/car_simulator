import { Vector3 } from 'three';
import { Obstacle } from './obstacles';

/** Pushed in this far at bumper height, a panel comes off its fixings, m */
const TEAR = 0.7;
/** Pushed this far out of its place, a guardrail comes off its posts, m: it goes back over its whole height, not only at its top */
const BEAM_TEAR = 0.62;
/** Half the width of a dent, m */
const WIDE = 0.85;
/** ...and of one in a guardrail, whose steel beams carry the blow on to the posts beside it */
const BEAM_WIDE = 1.75;

/** One panel of iron railings: it folds inwards from its foot where it is pushed, stays that way, and at last comes off. A guardrail bends as a beam does. */
export class Rail extends Obstacle {
  override readonly yields = true;
  /** How far it is pushed in at bumper height, along its own x axis, m */
  dent = 0;
  /** Where along the panel the dent is deepest, from its middle, m */
  at = 0;
  /** Bumped whenever it looks different */
  version = 0;
  private readonly nx: number;
  private readonly nz: number;
  private across = 0;
  private along = 0;
  private spot = 0;
  private readonly moved = new Vector3();

  /** @param strength force that starts to fold it, N. @param weight kg. @param tears whether it comes off in the end, or only gets harder to push in. @param beam whether stiff beams run along it: they give way in one long bow, as far at their top as at their foot */
  constructor(foot: Vector3, readonly heading: number, long: number, tall: number, readonly strength: number, readonly weight: number, private readonly tears = true, readonly beam = false) {
    super({ kind: 'box', half: new Vector3(0.08, tall / 2, long / 2) }, new Vector3(foot.x, foot.y + tall / 2, foot.z), { heading, matter: 'metal' });
    this.nx = Math.cos(heading);
    this.nz = -Math.sin(heading);
  }

  /** How far a point of it has moved: `u` along from its middle, `y` up from its foot */
  shift(u: number, y: number) {
    if (!this.dent) return 0;
    if (this.beam) return (this.dent * Math.min(1, Math.max(0, y / 0.24))) / (1 + ((u - this.at) / BEAM_WIDE) ** 4);
    const up = Math.max(0, y / 0.5);
    const off = ((u - this.at) / WIDE) ** 2;
    return (this.dent * Math.min(1.5, up * Math.sqrt(Math.sqrt(up)))) / (1 + off * off);
  }

  private sound(p: Vector3) {
    const [x, z] = [p.x - this.position.x, p.z - this.position.z];
    const s = this.shift(-x * this.nz + z * this.nx, p.y - this.position.y + this.hy);
    return this.moved.set(p.x - this.nx * s, p.y, p.z - this.nz * s);
  }

  override probe(point: Vector3, normal: Vector3) {
    return super.probe(this.sound(point), normal);
  }

  override probeCar(point: Vector3, centre: Vector3, normal: Vector3) {
    return super.probeCar(this.sound(point), centre, normal);
  }

  override probeFrom(point: Vector3, centre: Vector3, normal: Vector3) {
    return super.probeFrom(this.sound(point), centre, normal);
  }

  override pushScalar(fx: number, _fy: number, fz: number, px: number, _py: number, pz: number) {
    const f = fx * this.nx + fz * this.nz;
    this.across += f;
    this.along += -fx * this.nz + fz * this.nx;
    this.spot += Math.abs(f) * (-(px - this.position.x) * this.nz + (pz - this.position.z) * this.nx);
  }

  override struck(load: number, by: Vector3, dt: number) {
    if (load > this.jolt) this.jolt = load;
    const { across, along, spot } = this;
    this.across = this.along = this.spot = 0;
    const force = Math.abs(across);
    const over = force - this.strength * (1 + 0.7 * Math.abs(this.dent) + (this.tears ? 0 : 60 * this.dent ** 4));
    if (over > 0) {
      const more = Math.min(over / 1.2e6, 0.05 * (dt / 0.001));
      this.at += (Math.max(-this.hz, Math.min(this.hz, spot / force)) - this.at) * (more / (more + Math.abs(this.dent)));
      this.dent += Math.sign(across) * more;
      this.slack = 1.5 * Math.abs(this.dent);
      this.version++;
    }
    if (!this.tears) return 0;
    // End on, it has little to hold it
    if (Math.abs(this.dent) < (this.beam ? BEAM_TEAR : TEAR) && Math.abs(along) < this.strength * 2.5) return 0;
    this.broken = by.clone();
    return this.weight;
  }

  override reset() {
    super.reset();
    this.dent = this.slack = this.at = this.version = this.across = this.along = this.spot = 0;
  }
}
