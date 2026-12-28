import { Vector3 } from 'three';

/** A point on the body surface that can be pushed in for good. Car axes, relative to the CG. */
export interface CrushNode {
  /** Place in `Bodywork.nodes` */
  readonly index: number;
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
  /** Which wheel it is on, for a car whose wheels stand clear of its body: they move as one, and nothing with them */
  readonly wheel?: number;
}

/** Nodes around a place, and how much each counts */
export interface Patch {
  readonly nodes: readonly CrushNode[];
  readonly weights: readonly number[];
  /** 1 / sum of the weights */
  readonly share: number;
}

export const CONTACT_STIFFNESS = 500_000;
export const CORE_STIFFNESS = 4_000_000;
/** A node always gives way before sinking this far, or it could come out the back of a thin pole */
const MAX_DEPTH = 0.15;
/** From this strength on something is no crumple zone but what that protects, and hardly follows when its surroundings are pushed in, N */
const CELL = 15000;

/**
 * Crushable body shell: a cloud of nodes over the car's surface.
 *
 * A node first acts as a spring. Past its strength it yields and stays where it was
 * pushed, turning kinetic energy into crush exactly as (force x distance). Force rises
 * with depth, which is how real crash-test cars behave.
 */
export class Bodywork {
  readonly profile: 'a110' | 'quattro' | 'rb19';
  readonly nodes: CrushNode[] = [];
  /** Pre-filtered subsets for hot paths (no per-step filtering or closures) */
  readonly shellNodes: CrushNode[] = [];
  /** Where those are on a sound car, x, y and z in turn */
  private readonly shellRests: Float64Array;
  readonly undersideNodes: CrushNode[] = [];
  readonly noseNodes: CrushNode[] = [];
  readonly tailNodes: CrushNode[] = [];
  /** Those on each wheel, if it stands clear of the body */
  readonly wheelNodes: CrushNode[][] = [];
  /** Where every node is now, x, y and z in turn: the car goes through all of them a thousand times a second */
  readonly spots: Float64Array;
  /** Set for each node that moves; whoever cares clears it first */
  readonly moved: Uint8Array;
  /** Bumped on every permanent change, so listeners know when to refresh */
  version = 0;

  /** Cached local AABB of all nodes (rest + offset), refreshed lazily when `version` changes */
  minX = 0;
  maxX = 0;
  minY = 0;
  maxY = 0;
  minZ = 0;
  maxZ = 0;
  private boundsVersion = -1;

  constructor(cgHeight: number, profile: 'a110' | 'quattro' | 'rb19' = 'a110') {
    this.profile = profile;
    const add = (x: number, y: number, z: number, strength: number, hardening: number, solidAt: number, underside = false, core = false, wheel?: number) => {
      const node: CrushNode = { index: this.nodes.length, rest: new Vector3(x, y - cgHeight, z), offset: new Vector3(), strength, hardening, solidAt, underside, core, wheel };
      this.nodes.push(node);
      if (underside) this.undersideNodes.push(node);
      if (!core) {
        this.shellNodes.push(node);
        if (z > 1.9 && Math.abs(x) < 0.45) this.noseNodes.push(node);
        if (z < -1.6 && Math.abs(x) < 0.45) this.tailNodes.push(node);
      }
    };

    if (profile === 'rb19') {
      // 2023 Red Bull RB19 (F1): long narrow carbon monocoque, wide front wing (z ~ +2.82),
      // rear wing & crash attenuator (z ~ -2.55), low 0.06 m underside plank, and rigid FIA survival cell.
      for (let i = -4; i <= 4; i++) {
        const x = i * 0.245; // ±0.98 m front wing span
        const k = Math.abs(i) / 4;
        const z = 2.82 - 0.18 * k ** 1.6;
        const isNose = Math.abs(i) <= 1;
        for (const [y, share] of [[0.09, 1.3], [0.24, 0.9]]) {
          add(x, y, z, isNose ? 3200 : 2100, (isNose ? 38000 : 22000) * share, isNose ? 0.55 : 0.42);
        }
      }
      // The nose crumples, back to the bulkhead at the end of the survival cell, which does not
      for (const [z, hx, yLo, yHi, k] of [
        [2.52, 0.15, 0.18, 0.36, 1],
        [2.16, 0.2, 0.2, 0.44, 1.6],
        [1.78, 0.25, 0.2, 0.51, 9],
        [1.4, 0.29, 0.2, 0.56, 9],
        [1.02, 0.33, 0.2, 0.59, 9],
      ]) {
        const solid = k > 2 ? 0.08 : 0.32;
        for (const s of [1, -1]) {
          add(s * hx, yLo, z, 3600 * k, 44000 * k, solid);
          add(s * hx, yHi, z, 3200 * k, 40000 * k, solid);
        }
        add(0, yHi + 0.03, z, 3000 * k, 38000 * k, solid);
      }
      // Tyres: outer face, and round the tread as far as something could get at it
      [[1, 1.96, 0.845, 0.152], [-1, 1.96, 0.845, 0.152], [1, -1.64, 0.805, 0.202], [-1, -1.64, 0.805, 0.202]].forEach(([s, z, x, half], wheel) => {
        const tyre = (across: number, y: number, along: number) => add(s * (x + across * half), y, z + along, 11000, 60000, 0.3, false, true, wheel);
        for (const [y, along] of [[0.36, 0], [0.36, 0.3], [0.36, -0.3], [0.62, 0], [0.55, 0.22], [0.55, -0.22], [0.14, 0.2], [0.14, -0.2]]) tyre(1, y, along);
        for (const across of [-1, 0, 1]) for (const [y, along] of [[0.2, 0.32], [0.38, 0.36], [0.54, 0.31]]) {
          tyre(across, y, along);
          tyre(across, y, -along);
        }
        this.wheelNodes[wheel] = this.nodes.filter((n) => n.wheel === wheel);
      });
      // Four low 0.06 m underside plank / floor corners for upright ground-contact checks
      for (const s of [1, -1]) {
        add(s * 0.72, 0.06, 1.45, 8000, 90000, 0.14, true);
        add(s * 0.72, 0.06, -1.65, 8000, 90000, 0.14, true);
      }
      // Sidepods, ground-effect floor edges, and narrow cockpit monocoque flanks
      for (const s of [1, -1]) {
        for (let z = -1.55; z <= 1.06; z += 0.29) {
          add(s * 0.8, 0.1, z, 3600, 38000, 0.26);
        }
        for (const [z, sx] of [[0.55, 0.72], [0.2, 0.76], [-0.15, 0.75], [-0.5, 0.71], [-0.85, 0.65], [-1.2, 0.56], [-1.52, 0.45]]) {
          add(s * sx, 0.28, z, 4800, 48000, 0.28);
          add(s * (sx - 0.04), 0.5, z, 3800, 42000, 0.28);
        }
        for (const z of [0.82, 0.48, 0.14, -0.2]) {
          add(s * 0.38, 0.64, z, 9500, 95000, 0.2);
        }
      }
      // FIA Titanium Halo, roll hoop / airbox crown & tapered engine cover spine
      for (const [z, y, hx] of [
        [0.58, 0.82, 0.12],
        [0.25, 0.89, 0.24],
        [-0.08, 0.9, 0.24],
        [-0.42, 0.96, 0.18],
      ]) {
        add(0, y, z, 18000, 180000, 0.15);
        add(hx, y - 0.03, z, 16000, 165000, 0.16);
        add(-hx, y - 0.03, z, 16000, 165000, 0.16);
      }
      for (const [z, y, hx] of [[-0.82, 0.86, 0.24], [-1.22, 0.76, 0.22], [-1.62, 0.64, 0.2], [-2.02, 0.52, 0.18]]) {
        add(0, y, z, 4200, 46000, 0.24);
        add(hx, y - 0.12, z, 3800, 42000, 0.24);
        add(-hx, y - 0.12, z, 3800, 42000, 0.24);
      }
      // Rear wing (span ±0.50 m) & FIA rear crash attenuator (z = -2.55)
      for (let i = -2; i <= 2; i++) {
        const x = i * 0.25;
        add(x, 0.74, -2.5, 2800, 30000, 0.42);
        add(x, 0.92, -2.52, 2400, 26000, 0.42);
      }
      for (const x of [-0.24, 0, 0.24]) {
        add(x, 0.22, -2.55, 3800, 42000, 0.5);
        add(x, 0.42, -2.55, 3400, 38000, 0.5);
      }
      // Rigid FIA carbon survival cell + engine/gearbox structural core
      const core = (x: number, z: number, y = 0.24) => add(x, y, z, 120000, 1900000, 0.1, false, true);
      for (let x = -0.36; x <= 0.37; x += 0.12) {
        for (const z of [1.15, 0.8, 0.45, 0.1, -0.25, -0.6, -0.95, -1.3, -1.65]) core(x, z);
      }
      for (let z = -1.5; z < 1.1; z += 0.16) {
        core(-0.36, z);
        core(0.36, z);
      }
      for (const s of [1, -1]) {
        for (const z of [0.45, 0.1, -0.25, -0.5]) add(s * 0.32, 0.72, z, 110000, 1750000, 0.1, false, true);
      }
      [this.spots, this.moved, this.shellRests] = this.buffers();
      this.settle();
      return;
    }

    if (profile === 'quattro') {
      // 1985 Audi Sport Quattro S1 (Group B): shortened boxy coupe with Kevlar wide arches,
      // deep front air dam, high gravel ride clearance (0.27 m) and full welded steel roll cage.
      for (let i = -4; i <= 4; i++) {
        const x = i * 0.215;
        const k = Math.abs(i) / 4;
        // Boxy deep Group B front air dam & bumper beam (nose z ~ +2.10)
        for (const [y, share] of [[0.27, 1.8], [0.5, 1.2], [0.74, 0.45]]) {
          add(x, y, 2.1 - 0.09 * k ** 2.4, 3000, 28000 * share, 0.56, y < 0.3 && Math.abs(i) === 4);
        }
        // Chopped Kammback rear panel & bumper (tail z ~ -2.06)
        for (const y of [0.27, 0.56, 0.86]) {
          add(x, y, -2.06 + 0.07 * k ** 2.4, 2900, 29000, 0.55, y < 0.3 && Math.abs(i) === 4);
        }
      }
      for (const s of [1, -1]) {
        // Wide blister box-arch flanks (half-width 0.91 across arches, 0.88 at doors)
        for (let z = -1.82; z <= 1.84; z += 0.244) {
          const wing = z > 0.55 || z < -0.7;
          const x = wing ? 0.91 : 0.88;
          for (const y of [0.28, 0.57, 0.89]) {
            add(s * x, y, z, y < 0.4 ? 7200 : 4100, 44000, wing ? 0.38 : 0.3);
          }
        }
        // Steep Ur-Quattro A-pillars, boxy flat roof rails (y ~ 1.34) & angular C-pillars
        for (const [z, y] of [[0.78, 0.96], [0.54, 1.15], [0.24, 1.32], [-0.15, 1.34], [-0.52, 1.34], [-0.84, 1.28], [-1.18, 1.12], [-1.44, 0.96]]) {
          add(s * 0.61, y, z, 11500, 110000, 0.24);
        }
      }
      // Roll-caged flat-ish roof crown
      for (const x of [-0.3, 0.3]) {
        for (const [z, y] of [[0.22, 1.34], [-0.2, 1.35], [-0.66, 1.34]]) {
          add(x, y, z, 9000, 95000, 0.26);
        }
      }
      // Louvered bonnet and rear deck
      for (const x of [-0.6, 0, 0.6]) {
        const drop = x ? 0.03 : 0;
        for (const [z, y] of [[1.94, 0.78], [1.54, 0.84], [1.14, 0.89], [0.78, 0.92]]) {
          add(x, y - drop, z, 2300, 35000, 0.28);
        }
        for (const [z, y] of [[-1.92, 0.89], [-1.66, 0.93], [-1.44, 0.96]]) {
          add(x, y - drop / 2, z, 2400, 36000, 0.28);
        }
      }
      // Stiff Group B steel floor pan, front longitudinal inline-5 subframe & welded roll-cage core
      const core = (x: number, z: number, y = 0.38) => add(x, y, z, 90000, 1550000, 0.13, false, true);
      for (let x = -0.54; x <= 0.55; x += 0.135) {
        for (const z of [1.18, 0.84, 0.48, 0.12, -0.24, -0.6, -0.96, -1.32]) core(x, z);
      }
      for (let z = -1.18; z < 1.06; z += 0.16) {
        core(-0.54, z);
        core(0.54, z);
      }
      // Upper welded steel roll-cage cabin protection hoop
      for (const s of [1, -1]) {
        for (const z of [0.3, -0.18, -0.68]) add(s * 0.52, 1.18, z, 80000, 1350000, 0.14, false, true);
      }
      [this.spots, this.moved, this.shellRests] = this.buffers();
      this.settle();
      return;
    }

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
    [this.spots, this.moved, this.shellRests] = this.buffers();
    this.settle();
  }

  private buffers(): [Float64Array, Uint8Array, Float64Array] {
    const n = this.nodes.length;
    return [new Float64Array(n * 3), new Uint8Array(n), Float64Array.from(this.shellNodes.flatMap(({ rest }) => rest.toArray()))];
  }

  private settle() {
    for (let i = 0; i < this.nodes.length; i++) this.place(this.nodes[i]);
    this.ensureBounds();
  }

  private place(n: CrushNode) {
    this.moved[n.index] = 1;
    const at = n.index * 3;
    this.spots[at] = n.rest.x + n.offset.x;
    this.spots[at + 1] = n.rest.y + n.offset.y;
    this.spots[at + 2] = n.rest.z + n.offset.z;
  }

  /** Recompute local AABB of all nodes if bodywork has deformed since last check. */
  ensureBounds() {
    if (this.boundsVersion === this.version) return;
    this.boundsVersion = this.version;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const spots = this.spots;
    for (let i = 0; i < spots.length; i += 3) {
      const x = spots[i];
      const y = spots[i + 1];
      const z = spots[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    this.minX = minX;
    this.maxX = maxX;
    this.minY = minY;
    this.maxY = maxY;
    this.minZ = minZ;
    this.maxZ = maxZ;
  }

  /**
   * Elastic force a node returns at this depth. Beyond its strength the node gives way
   * along `inward` (unit vector, car axes) and the depth is used up.
   * @param narrow extra strength when few nodes share the load, as the sheet around them helps
   */
  press(node: CrushNode, depth: number, stiffness: number, inward: Vector3, narrow: number) {
    const o = node.offset;
    const crush = Math.sqrt(o.x * o.x + o.y * o.y + o.z * o.z);
    const solid = crush > node.solidAt ? crush - node.solidAt : 0;
    const rawLimit = (node.strength + node.hardening * crush) * narrow + 170_000 * solid;
    const cap = stiffness * MAX_DEPTH;
    const limit = rawLimit < cap ? rawLimit : cap;
    const force = stiffness * depth;
    if (force <= limit) return force;
    this.dent(node, inward, (force - limit) / stiffness);
    return limit;
  }

  /** Push a node in permanently and drag its surroundings along. */
  dent(node: CrushNode, dir: Vector3, distance: number) {
    if (node.wheel !== undefined) {
      // Several of them are pushed at once
      for (const n of this.wheelNodes[node.wheel]) {
        n.offset.addScaledVector(dir, distance * 0.3);
        this.place(n);
      }
      this.version++;
      return;
    }
    const dirX = dir.x;
    const dirY = dir.y;
    const dirZ = dir.z;
    const no = node.offset;
    no.x += dirX * distance;
    no.y += dirY * distance;
    no.z += dirZ * distance;
    this.place(node);
    this.version++;
    const depth = no.x * dirX + no.y * dirY + no.z * dirZ;
    if (depth < 0.01) return;
    // The dent fades out over more than its own depth, so panels compress without folding through.
    const reach = depth * 2.3 > 0.4 ? depth * 2.3 : 0.4;
    const invReach = 1 / reach;
    const rx = node.rest.x;
    const ry = node.rest.y;
    const rz = node.rest.z;
    const farSq = reach * reach * 1.000001;
    const { shellNodes: shell, shellRests: rests } = this;
    for (let i = 0; i < shell.length; i++) {
      const dx = rests[i * 3] - rx;
      const dy = rests[i * 3 + 1] - ry;
      const dz = rests[i * 3 + 2] - rz;
      if (dx * dx + dy * dy + dz * dz > farSq) continue; // most of them
      const other = shell[i];
      if (other === node) continue;
      const along = dx * dirX + dy * dirY + dz * dirZ;
      const absAlong = along < 0 ? -along : along;
      if (absAlong >= reach) continue;
      const acrossSq = dx * dx + dy * dy + dz * dz - along * along;
      const across = acrossSq > 0 ? Math.sqrt(acrossSq) : 0;
      const target = depth * (1 - (absAlong + 2 * across) * invReach) * (other.strength >= CELL ? 0.2 : 1);
      if (target <= 0) continue;
      const oo = other.offset;
      const lacking = target - (oo.x * dirX + oo.y * dirY + oo.z * dirZ);
      if (lacking > 0) {
        oo.x += dirX * lacking;
        oo.y += dirY * lacking;
        oo.z += dirZ * lacking;
        this.place(other);
      }
    }
  }

  /** How far a wheel that stands clear of the body has been pushed out of place */
  wheelShift(wheel: number): Vector3 | undefined {
    return this.wheelNodes[wheel]?.[0].offset;
  }

  /** That wheel is gone: nothing can touch it any more */
  dropWheel(wheel: number) {
    for (const n of this.wheelNodes[wheel] ?? []) {
      n.offset.copy(n.rest).negate(); // inside the car
      this.place(n);
    }
    this.version++;
  }

  /** The nodes within `range` of a point (car axes). Worth keeping where the same place is looked at over and over. */
  patch(point: Vector3, range: number): Patch {
    const px = point.x;
    const py = point.y;
    const pz = point.z;
    const rangeSq = range * range;
    const invRange = 1 / range;
    const nodes: CrushNode[] = [];
    const weights: number[] = [];
    let total = 0;
    const shell = this.shellNodes;
    for (let i = 0; i < shell.length; i++) {
      const n = shell[i];
      const dx = n.rest.x - px;
      const dy = n.rest.y - py;
      const dz = n.rest.z - pz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq >= rangeSq) continue;
      const w = 1 - Math.sqrt(dSq) * invRange;
      nodes.push(n);
      weights.push(w);
      total += w;
    }
    return { nodes, weights, share: total > 0 ? 1 / total : 0 };
  }

  /** Mean displacement of the nodes of a patch, the nearest counting most */
  offsetOf({ nodes, weights, share }: Patch, out: Vector3) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let i = 0; i < nodes.length; i++) {
      const o = nodes[i].offset;
      const w = weights[i];
      sx += o.x * w;
      sy += o.y * w;
      sz += o.z * w;
    }
    return out.set(sx * share, sy * share, sz * share);
  }

  /** Mean displacement around a point (car axes) */
  offsetNear(point: Vector3, range: number, out = new Vector3()) {
    return this.offsetOf(this.patch(point, range), out);
  }

  maxCrush(filter?: (n: CrushNode) => boolean) {
    let maxSq = 0;
    const shell = this.shellNodes;
    if (filter) {
      for (let i = 0; i < shell.length; i++) {
        const n = shell[i];
        if (!filter(n)) continue;
        const o = n.offset;
        const sq = o.x * o.x + o.y * o.y + o.z * o.z;
        if (sq > maxSq) maxSq = sq;
      }
    } else {
      for (let i = 0; i < shell.length; i++) {
        const o = shell[i].offset;
        const sq = o.x * o.x + o.y * o.y + o.z * o.z;
        if (sq > maxSq) maxSq = sq;
      }
    }
    return Math.sqrt(maxSq);
  }

  maxNoseCrush() {
    let maxSq = 0;
    const nodes = this.noseNodes;
    for (let i = 0; i < nodes.length; i++) {
      const o = nodes[i].offset;
      const sq = o.x * o.x + o.y * o.y + o.z * o.z;
      if (sq > maxSq) maxSq = sq;
    }
    return Math.sqrt(maxSq);
  }

  maxTailCrush() {
    let maxSq = 0;
    const nodes = this.tailNodes;
    for (let i = 0; i < nodes.length; i++) {
      const o = nodes[i].offset;
      const sq = o.x * o.x + o.y * o.y + o.z * o.z;
      if (sq > maxSq) maxSq = sq;
    }
    return Math.sqrt(maxSq);
  }

  repair() {
    const nodes = this.nodes;
    for (let i = 0; i < nodes.length; i++) nodes[i].offset.set(0, 0, 0);
    this.version++;
    this.settle();
  }
}
