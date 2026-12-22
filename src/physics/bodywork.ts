import { Vector3 } from 'three';

/** A point on the body surface that can be pushed in for good. Car axes, relative to the CG. */
export interface CrushNode {
  readonly rest: Vector3;
  /** Permanent displacement from `rest` */
  readonly offset: Vector3;
  /** Crush force: base (N) plus rise per metre of crush (N/m) */
  readonly strength: number;
  readonly hardening: number;
  /** Crush depth at which it meets something solid: engine block, cabin frame */
  readonly solidAt: number;
  /** Low corner points used for grounding out while the car is upright */
  readonly underside: boolean;
  /** Hidden rigid structure (engine block, cabin floor): stops obstacles, does not shape the panels */
  readonly core: boolean;
}

export const CONTACT_STIFFNESS = 500_000;
export const CORE_STIFFNESS = 4_000_000;
/** A node always gives way before sinking this far, or it could come out the back of a thin pole */
const MAX_DEPTH = 0.15;

/**
 * Crushable body shell: a cloud of nodes over the car's surface.
 *
 * A node first acts as a spring. Past its strength it yields and stays where it was
 * pushed, turning kinetic energy into crush exactly as (force x distance). Force rises
 * with depth, which is how real crash-test cars behave.
 */
export class Bodywork {
  readonly nodes: CrushNode[] = [];
  /** Bumped on every permanent change, so listeners know when to refresh */
  version = 0;

  constructor(cgHeight: number) {
    const add = (x: number, y: number, z: number, strength: number, hardening: number, solidAt: number, underside = false, core = false) =>
      this.nodes.push({ rest: new Vector3(x, y - cgHeight, z), offset: new Vector3(), strength, hardening, solidAt, underside, core });

    // Alpine A110. A light aluminium body, so it gives way at lower forces than a steel saloon.
    // Nose and tail, both bowed in plan
    for (let i = -4; i <= 4; i++) {
      const x = i * 0.19;
      const k = Math.abs(i) / 4;
      // The rails and bumper beam that carry a head-on hit sit low; what is above them is mostly sheet
      for (const [y, share] of [[0.22, 1.7], [0.38, 1], [0.54, 0.3]]) add(x, y, 2.235 - 0.25 * k ** 2.6, 2500, 22500 * share, 0.62, y < 0.3 && Math.abs(i) === 4);
      for (const y of [0.28, 0.53, 0.78]) add(x, y, -1.945 + 0.2 * k ** 2.4, 2400, 24000, 0.6, y < 0.3 && Math.abs(i) === 4);
    }
    for (const s of [1, -1]) {
      // Flanks: stiffer at sill height, solid once the door meets the seats
      for (let z = -1.6; z <= 1.81; z += 0.243) {
        const wing = z > 1 || z < -0.75;
        const x = z > 1.6 ? 0.86 : 0.88;
        for (const y of [0.28, 0.52, 0.78]) add(s * x, y, z, y < 0.4 ? 5800 : 3300, 36000, wing ? 0.4 : 0.32);
      }
      // Roof rails and pillars
      for (const [z, y] of [[0.8, 0.98], [0.5, 1.1], [0.2, 1.18], [-0.15, 1.19], [-0.5, 1.15], [-0.85, 1.06], [-1.2, 0.95]]) {
        add(s * 0.56, y, z, 7500, 75000, 0.3);
      }
    }
    for (const x of [-0.25, 0.25]) for (const [z, y] of [[0.2, 1.24], [-0.2, 1.24], [-0.6, 1.18]]) add(x, y, z, 5000, 58000, 0.35);
    // Bonnet and engine lid
    for (const x of [-0.55, 0, 0.55]) {
      const drop = x ? 0.05 : 0;
      for (const [z, y] of [[1.95, 0.75], [1.55, 0.86], [1.15, 0.92]]) add(x, y - drop, z, 1900, 31000, 0.3);
      for (const [z, y] of [[-1.7, 0.88], [-1.4, 0.92]]) add(x, y - drop / 2, z, 1900, 31000, 0.3);
    }
    // Core: a ring with cross-members, spaced tighter than the thinnest pole
    // It sits low, in the floor and its rails: a head-on hit pushes below the centre of gravity,
    // which dips the nose and lifts the tail.
    const core = (x: number, z: number) => add(x, 0.34, z, 70000, 1250000, 0.15, false, true);
    for (let x = -0.5; x <= 0.51; x += 0.125) {
      // Front bulkhead, floor cross-members, engine
      for (const z of [1.1, 0.8, 0.5, 0.1, -0.4, -0.7, -1, -1.25]) core(x, z);
    }
    for (let z = -1.1; z < 1; z += 0.156) {
      core(-0.5, z);
      core(0.5, z);
    }
  }

  /**
   * Elastic force a node returns at this depth. Beyond its strength the node gives way
   * along `inward` (unit vector, car axes) and the depth is used up.
   * @param narrow extra strength when few nodes share the load, as the sheet around them helps
   */
  press(node: CrushNode, depth: number, stiffness: number, inward: Vector3, narrow: number) {
    const crush = node.offset.length();
    const solid = Math.max(0, crush - node.solidAt);
    const limit = Math.min((node.strength + node.hardening * crush) * narrow + 170_000 * solid, stiffness * MAX_DEPTH);
    const force = stiffness * depth;
    if (force <= limit) return force;
    this.dent(node, inward, (force - limit) / stiffness);
    return limit;
  }

  /** Push a node in permanently and drag its surroundings along. */
  dent(node: CrushNode, dir: Vector3, distance: number) {
    node.offset.addScaledVector(dir, distance);
    this.version++;
    const depth = node.offset.dot(dir);
    if (depth < 0.01) return;
    // The dent fades out over more than its own depth, so panels compress without folding through.
    const reach = Math.max(0.4, depth * 2.3);
    const d = new Vector3();
    for (const other of this.nodes) {
      if (other === node || other.core) continue;
      d.subVectors(other.rest, node.rest);
      const along = d.dot(dir);
      const across = Math.sqrt(Math.max(0, d.lengthSq() - along * along));
      const target = depth * (1 - (Math.abs(along) + 2 * across) / reach);
      const lacking = target - other.offset.dot(dir);
      if (target > 0 && lacking > 0) other.offset.addScaledVector(dir, lacking);
    }
  }

  /** Mean displacement of the nodes within `range` of a point (car axes). */
  offsetNear(point: Vector3, range: number) {
    const sum = new Vector3();
    let total = 0;
    for (const n of this.nodes) {
      if (n.core) continue;
      const w = 1 - n.rest.distanceTo(point) / range;
      if (w <= 0) continue;
      sum.addScaledVector(n.offset, w);
      total += w;
    }
    return total ? sum.divideScalar(total) : sum;
  }

  maxCrush(filter: (n: CrushNode) => boolean = () => true) {
    let max = 0;
    for (const n of this.nodes) if (!n.core && filter(n)) max = Math.max(max, n.offset.length());
    return max;
  }

  repair() {
    for (const n of this.nodes) n.offset.set(0, 0, 0);
    this.version++;
  }
}
