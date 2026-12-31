import * as THREE from 'three';
import type { Bodywork, Patch } from '../physics/bodywork';

/** One arm: from the chassis (shell axes) to the upright (axes of the hub, from the middle of the wheel) */
export interface Arm { wheel: number; inner: THREE.Vector3; outer: THREE.Vector3; height: number; chord: number }

const SIDES = 8;
/** One ring of points at either end */
const RINGS = 2;
const PER_ARM = SIDES * RINGS + 2;

const noise = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/** Pushed in further than this, the chassis an arm is bolted to is in pieces, m */
const GONE = 0.42;

/** Tubes that are laid anew between any two points */
class Tubes {
  readonly geometry = new THREE.BufferGeometry();
  private readonly position: THREE.BufferAttribute;
  private readonly normal: THREE.BufferAttribute;
  private readonly d = new THREE.Vector3();
  private readonly across = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly n = new THREE.Vector3();

  constructor(count: number, repeat: number) {
    this.position = new THREE.BufferAttribute(new Float32Array(count * PER_ARM * 3), 3);
    this.normal = new THREE.BufferAttribute(new Float32Array(count * PER_ARM * 3), 3);
    const uv = new Float32Array(count * PER_ARM * 2);
    const index: number[] = [];
    for (let a = 0; a < count; a++) {
      const at = a * PER_ARM;
      for (let k = 0; k < SIDES; k++) {
        const l = (k + 1) % SIDES;
        index.push(at + k, at + SIDES + k, at + l, at + l, at + SIDES + k, at + SIDES + l);
        index.push(at + SIDES * RINGS, at + k, at + l, at + SIDES * RINGS + 1, at + SIDES + l, at + SIDES + k);
        uv.set([(k / SIDES) * 0.3, 0], (at + k) * 2);
        uv.set([(k / SIDES) * 0.3, repeat], (at + SIDES + k) * 2);
      }
    }
    this.geometry.setAttribute('position', this.position);
    this.geometry.setAttribute('normal', this.normal);
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.geometry.setIndex(index);
  }

  /** @param torn how ragged each end is, m */
  lay(slot: number, a: THREE.Vector3, b: THREE.Vector3, height: number, chord: number, tornA = 0, tornB = 0) {
    const { d, across, up, n } = this, position = this.position.array, normal = this.normal.array;
    d.subVectors(b, a).normalize();
    // Flat to the wind: wide along the car
    across.set(0, 0, 1).addScaledVector(d, -d.z).normalize();
    up.crossVectors(d, across);
    const at = slot * PER_ARM;
    for (let k = 0; k < SIDES; k++) {
      const t = (k / SIDES) * Math.PI * 2;
      const c = Math.cos(t), s = Math.sin(t);
      n.set(0, 0, 0).addScaledVector(across, c * height).addScaledVector(up, s * chord).normalize();
      for (let r = 0; r < RINGS; r++) {
        const i = (at + r * SIDES + k) * 3;
        const end = r ? b : a, torn = r ? tornB : tornA;
        // Splinters: some fibres reach further than others
        const more = torn ? (r ? 1 : -1) * torn * (noise(slot * 9 + k * 3.7 + r) * 1.6 - 0.8) : 0;
        // Straight into the lists: every wheel does this in every picture
        position[i] = end.x + across.x * c * chord * 0.5 + up.x * s * height * 0.5 + d.x * more;
        position[i + 1] = end.y + across.y * c * chord * 0.5 + up.y * s * height * 0.5 + d.y * more;
        position[i + 2] = end.z + across.z * c * chord * 0.5 + up.z * s * height * 0.5 + d.z * more;
        normal[i] = n.x;
        normal[i + 1] = n.y;
        normal[i + 2] = n.z;
      }
    }
    this.position.setXYZ(at + SIDES * RINGS, a.x, a.y, a.z);
    this.position.setXYZ(at + SIDES * RINGS + 1, b.x, b.y, b.z);
    this.normal.setXYZ(at + SIDES * RINGS, -d.x, -d.y, -d.z);
    this.normal.setXYZ(at + SIDES * RINGS + 1, d.x, d.y, d.z);
  }

  done() {
    this.position.needsUpdate = this.normal.needsUpdate = true;
  }
}

/**
 * Wishbones, rods and drive shafts of a car whose suspension is out in the open. They follow each wheel wherever
 * it goes, and once it has been torn off they end in splinters, some on the car and some on the wheel.
 */
export class SuspensionArms {
  readonly mesh: THREE.Mesh;
  /** What stays on each wheel, in the axes of its hub */
  readonly stumps: THREE.Mesh[] = [];
  private readonly tubes: Tubes;
  private readonly seen: Float64Array;
  private readonly to = new THREE.Vector3();
  private readonly from = new THREE.Vector3();
  private readonly moved = new THREE.Vector3();
  private body?: Bodywork;
  private holds: Patch[] = [];

  constructor(private readonly arms: readonly Arm[], material: THREE.Material, private readonly drop: number) {
    this.tubes = new Tubes(arms.length, 2);
    this.mesh = new THREE.Mesh(this.tubes.geometry, material);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.seen = new Float64Array(4 * 8).fill(NaN);
    for (let wheel = 0; wheel < 4; wheel++) {
      const own = arms.filter((a) => a.wheel === wheel);
      const tubes = new Tubes(own.length, 1);
      own.forEach((a, i) => {
        // From the upright back towards where it came from, bent aside a little
        const back = new THREE.Vector3(Math.sign(a.outer.x) * (0.1 + 0.2 * noise(i + wheel * 7)), 0.1 * (noise(i * 3 + wheel) - 0.5), 0.12 * (noise(i * 5 + wheel) - 0.5));
        tubes.lay(i, a.outer, back.add(a.outer), a.height, a.chord, 0, 0.05);
      });
      const mesh = new THREE.Mesh(tubes.geometry, material);
      mesh.castShadow = true;
      mesh.visible = false;
      mesh.matrixAutoUpdate = false;
      this.stumps.push(mesh);
    }
  }

  /** The same arms for another car */
  twin() {
    return new SuspensionArms(this.arms, this.mesh.material as THREE.Material, this.drop);
  }

  /** The arms of this car only: the material belongs to all of them */
  dispose() {
    for (const { geometry } of [this.mesh, ...this.stumps]) geometry.dispose();
  }

  /** Where the chassis is pushed in, the mounts of the arms go with it */
  tie(body: Bodywork) {
    this.body = body;
    this.holds = this.arms.map(({ inner }) => body.patch(this.from.copy(inner).setY(inner.y - this.drop), 0.4));
  }

  /** @param hub where that wheel is on the car. @param lost whether it has been torn off */
  follow(wheel: number, hub: THREE.Object3D, lost: boolean) {
    const { seen, to, from } = this;
    const { position: p, rotation: r } = hub;
    const at = wheel * 8, dents = this.body?.version ?? 0;
    if (seen[at + 7] !== dents) {
      // Whatever has not moved is laid again all the same: this happens in a crash and hardly ever else
    } else if (lost) {
      if (seen[at + 6] === 1) return;
    } else if (seen[at + 6] === 0 && Math.abs(seen[at] - p.x) + Math.abs(seen[at + 1] - p.y) + Math.abs(seen[at + 2] - p.z) < 3e-4
      && Math.abs(seen[at + 3] - r.x) + Math.abs(seen[at + 4] - r.y) + Math.abs(seen[at + 5] - r.z) < 2e-3) return;
    seen[at] = p.x; seen[at + 1] = p.y; seen[at + 2] = p.z;
    seen[at + 3] = r.x; seen[at + 4] = r.y; seen[at + 5] = r.z;
    seen[at + 6] = +lost;
    seen[at + 7] = dents;
    this.stumps[wheel].visible = lost;
    hub.updateMatrix();
    for (let i = 0; i < this.arms.length; i++) {
      const a = this.arms[i];
      if (a.wheel !== wheel) continue;
      from.copy(a.inner);
      from.y -= this.drop;
      const pushed = this.body ? this.body.offsetOf(this.holds[i], this.moved).length() : 0;
      if (pushed) from.add(this.moved);
      to.copy(a.outer).applyMatrix4(hub.matrix);
      if (lost) {
        // A stub of it is left, knocked back and hanging down
        const length = from.distanceTo(to);
        const left = pushed > GONE ? 1e-4 : length * (0.12 + 0.4 * noise(i * 2.3));
        to.sub(from);
        to.y -= length * (0.05 + 0.4 * noise(i * 4.1));
        to.z -= length * (0.5 * noise(i * 6.7) - 0.05);
        to.setLength(left).add(from);
      }
      const none = lost && pushed > GONE;
      this.tubes.lay(i, from, to, none ? 0 : a.height, none ? 0 : a.chord, 0, lost && !none ? 0.05 : 0);
    }
    this.tubes.done();
  }
}
