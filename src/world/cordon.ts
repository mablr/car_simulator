import * as THREE from 'three';
import { loosened, Obstacle, type ObstacleSet } from '../physics/obstacles';
import type { Break } from './breakage';
import { byDistance, grown, type Place, scatter, squareOf } from './scatter';

/** The car, for whatever it runs into: where, how it is turned, and how fast */
export interface Ram { at: THREE.Vector3; turn: THREE.Quaternion; v: THREE.Vector3 }

export interface Run { a: number; b: number; /** Of its picture, along and across */ u0: number; v0: number; u1: number; v1: number }

interface Stake { x: number; y: number; z: number; yaw: number; tied: Ribbon[]; obstacle: Obstacle; place: Place; home: THREE.Matrix4; body?: Obstacle; drawn: THREE.Matrix4 }
interface Ribbon extends Run {
  mesh: THREE.Mesh;
  /** Of its corners in the mesh */
  first: number;
  /** Once it moves: one node more than at first when it is torn, as the two at `cut` and after it were one */
  loose?: { at: Float32Array; was: Float32Array; nodes: number; cut: number; held: [boolean, boolean]; link: number; still: number };
}

/** Pieces of tape between two stakes */
const LINKS = 3;
const NODES = LINKS + 1;
const WIDTH = 0.085;
/** Above the ground: where the tape is tied on, the top of a stake, and how deep that stands, m */
const TIED = 0.88;
const TOP = 1.035;
const DEEP = 0.315;
const MIDDLE = (TOP - DEEP) / 2;
const LONG = TOP + DEEP;
/** Wider than it looks, so that it cannot slip between the points at which the car feels what it touches, m */
const FELT = 0.12;
/** What pulls it out of the ground or snaps it, N */
const HOLDS = 1500;
const STEP = 1 / 90;
const CELL = 12;
const SQUARE = 300;
/** Half of the car's body, and how far above and below its middle tape can catch, m */
const CAR = new THREE.Vector3(0.92, 0.62, 2.05);

const yawOf = (i: number) => (i * 1.9) % (Math.PI * 2);

/** Stakes with tape between them that keep spectators back. A car goes through both, and takes some of it along. */
export class Cordon {
  private readonly stakes: Stake[];
  private readonly ribbons: Ribbon[] = [];
  private readonly cells = new Map<string, { stakes: Stake[]; ribbons: Ribbon[] }>();
  private readonly down: Stake[] = [];
  private readonly live: Ribbon[] = [];
  private readonly touched = new Set<THREE.Mesh>();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private spare = 0;
  private wind = 0;

  private readonly m = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();
  private readonly w = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly calm = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);

  /** @param most stakes that tumble about at once, before the first of them is left where it is */
  constructor(
    group: THREE.Group, stakes: readonly (readonly [x: number, y: number, z: number])[], runs: readonly Run[], wood: THREE.Material, tape: THREE.Material,
    private readonly host: { groundAt(x: number, z: number): number; addObstacle?(o: Obstacle): void; obstacles?: ObstacleSet; events?: Break[] }, private readonly most: number,
  ) {
    const post = new THREE.BoxGeometry(0.068, LONG, 0.068).translate(0, MIDDLE, 0);
    this.geometries.push(post);
    const homes = stakes.map(([x, y, z], i) => new THREE.Matrix4().makeRotationY(yawOf(i)).setPosition(x, y, z));
    const places = scatter(group, { name: 'fafe-tape-stakes', material: wood, looks: [{ geometry: post, upTo: 350 }], side: 250, casts: false }, homes);
    this.stakes = stakes.map(([x, y, z], i) => {
      const obstacle = new Obstacle({ kind: 'box', half: new THREE.Vector3(FELT, TOP / 2, FELT) }, new THREE.Vector3(x, y + TOP / 2, z), { breakForce: HOLDS, matter: 'wood' });
      // A thin stake gives a little: the car hardly feels it
      obstacle.heft = 14;
      host.addObstacle?.(obstacle);
      const stake: Stake = { x, y, z, yaw: yawOf(i), tied: [], obstacle, place: places[i], home: homes[i], drawn: homes[i].clone() };
      this.cell(squareOf(x, z, CELL)).stakes.push(stake);
      return stake;
    });

    const squares = new Map<string, Run[]>();
    for (const r of runs) {
      const key = squareOf(stakes[r.a][0], stakes[r.a][2], SQUARE);
      (squares.get(key) ?? squares.set(key, []).get(key)!).push(r);
    }
    for (const list of squares.values()) {
      const g = new THREE.BufferGeometry();
      const corners = list.length * LINKS * 4;
      const [uv, index] = [new Float32Array(corners * 2), [] as number[]];
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(corners * 3), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(corners * 3), 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      const mesh = new THREE.Mesh(g, tape);
      list.forEach((r, i) => {
        const ribbon: Ribbon = { ...r, mesh, first: i * LINKS * 4 };
        for (let k = 0; k < LINKS; k++) {
          const c = ribbon.first + k * 4;
          const [u0, u1] = [k, k + 1].map((n) => r.u0 + ((r.u1 - r.u0) * n) / LINKS);
          uv.set([u0, r.v0, u1, r.v0, u1, r.v1, u0, r.v1], c * 2);
          index.push(c, c + 1, c + 2, c, c + 2, c + 3);
        }
        this.ribbons.push(ribbon);
        this.stakes[r.a].tied.push(ribbon);
        this.stakes[r.b].tied.push(ribbon);
        const [a, b] = [stakes[r.a], stakes[r.b]];
        for (const key of new Set([0, 0.5, 1].map((t) => squareOf(a[0] + (b[0] - a[0]) * t, a[2] + (b[2] - a[2]) * t, CELL)))) this.cell(key).ribbons.push(ribbon);
        this.draw(ribbon, this.hang(ribbon));
      });
      g.setIndex(index);
      g.computeBoundingBox();
      g.computeBoundingSphere();
      // The car may carry some of it off
      g.boundingSphere!.radius += 40;
      this.geometries.push(g);
      mesh.name = 'fafe-safety-tape';
      mesh.receiveShadow = true;
      group.add(byDistance([{ mesh, upTo: 500 }]));
    }
  }

  private cell(key: string) {
    let c = this.cells.get(key);
    if (!c) this.cells.set(key, (c = { stakes: [], ribbons: [] }));
    return c;
  }

  /** The curve of whole tape between two standing stakes */
  private hang(r: Ribbon, out = new Float32Array((NODES + 1) * 3)) {
    const [a, b] = [this.stakes[r.a], this.stakes[r.b]];
    const sag = Math.min(0.09, Math.hypot(b.x - a.x, b.z - a.z) * 0.018);
    for (let k = 0; k < NODES; k++) {
      const t = k / LINKS;
      out[k * 3] = a.x + (b.x - a.x) * t;
      out[k * 3 + 1] = a.y + (b.y - a.y) * t + TIED - sag * 4 * t * (1 - t);
      out[k * 3 + 2] = a.z + (b.z - a.z) * t;
    }
    return out;
  }

  /** Tape stands upright between its stakes, and lies flat once it is on the ground */
  private draw(r: Ribbon, at: Float32Array, cut = -1, loose = false) {
    const { position, normal } = r.mesh.geometry.attributes;
    const [p, n] = [position.array as Float32Array, normal.array as Float32Array];
    for (let k = 0; k < LINKS; k++) {
      const i = (cut >= 0 && k >= cut ? k + 1 : k) * 3;
      const [dx, dz] = [at[i + 3] - at[i], at[i + 5] - at[i + 2]];
      const far = Math.hypot(dx, dz) || 1;
      const [sx, sz] = [-dz / far, dx / far];
      const c = (r.first + k * 4) * 3;
      for (let e = 0; e < 2; e++) {
        const j = i + e * 3;
        let turn = 0;
        if (loose) {
          const high = at[j + 1] - this.host.groundAt(at[j], at[j + 2]);
          turn = Math.max(0, 1 - high / 0.5) * 1.5 + Math.min(1, high) * 0.8 * Math.sin(this.wind * 6 + j + r.first);
        }
        const [up, side] = [Math.cos(turn) * WIDTH * 0.5, Math.sin(turn) * WIDTH * 0.5];
        const [lo, hi] = e ? [c + 3, c + 6] : [c, c + 9];
        p[lo] = at[j] - sx * side; p[lo + 1] = at[j + 1] - up; p[lo + 2] = at[j + 2] - sz * side;
        p[hi] = at[j] + sx * side; p[hi + 1] = at[j + 1] + up; p[hi + 2] = at[j + 2] + sz * side;
        n[lo] = n[hi] = sx * Math.cos(turn);
        n[lo + 1] = n[hi + 1] = Math.abs(Math.sin(turn));
        n[lo + 2] = n[hi + 2] = sz * Math.cos(turn);
      }
    }
    position.needsUpdate = normal.needsUpdate = true;
  }

  private wake(r: Ribbon) {
    if (!r.loose) {
      const at = this.hang(r);
      let long = 0;
      for (let i = 3; i < NODES * 3; i++) if (i % 3 === 0) long += Math.hypot(at[i] - at[i - 3], at[i + 1] - at[i - 2], at[i + 2] - at[i - 1]);
      r.loose = { at, was: at.slice(), nodes: NODES, cut: -1, held: [true, true], link: long / LINKS, still: 0 };
    }
    r.loose.still = 0;
    if (!this.live.includes(r)) this.live.push(r);
    return r.loose;
  }

  /** It tears at a node, or comes off a stake at either end */
  private tear(r: Ribbon, node: number, v: THREE.Vector3) {
    const l = this.wake(r);
    if (l.cut >= 0) return;
    if (node <= 0 || node >= LINKS) {
      const end = node <= 0 ? 0 : 1;
      if (!l.held[end]) return;
      l.held[end] = false;
    } else {
      const k = node * 3;
      l.at.copyWithin(k + 3, k, NODES * 3);
      l.was.copyWithin(k + 3, k, NODES * 3);
      l.cut = node;
      l.nodes = NODES + 1;
      for (const i of [k, k + 3]) for (let c = 0; c < 3; c++) l.was[i + c] = l.at[i + c] - [v.x, 1.5, v.z][c] * STEP * (0.35 + 0.3 * Math.random());
    }
    const k = Math.max(0, Math.min(LINKS, node)) * 3;
    this.host.events?.push({ kind: 'rip', at: new THREE.Vector3().fromArray(l.at, k), v: v.clone(), size: 0.5 });
  }

  private fell(s: Stake) {
    const { obstacles, events } = this.host;
    const hit = s.obstacle.broken!;
    if (!obstacles || s.body) return;
    // Out of the ground it comes, with the end that was in there
    const body = loosened(this.v.set(s.x, s.y + LONG / 2 + 0.02, s.z), s.yaw, new THREE.Vector3(0.04, LONG / 2, 0.04), 3, hit, 'wood');
    body.spin.x += (Math.random() - 0.5) * 6;
    body.spin.z += (Math.random() - 0.5) * 6;
    s.body = body;
    obstacles.add(body);
    this.down.push(s);
    if (this.down.length > this.most) obstacles.remove(this.down.shift()!.body!);
    events?.push({ kind: 'wood', at: new THREE.Vector3(s.x, s.y + 0.4, s.z), v: hit.clone().multiplyScalar(0.5), size: 0.08 });
    for (const r of s.tied) this.wake(r);
  }

  /** Where tape is tied on, wherever the stake has got to */
  private knot(s: Stake, out: THREE.Vector3) {
    return out.set(0, TIED, 0).applyMatrix4(s.drawn);
  }

  update(dt: number, ram?: Ram) {
    if (ram && ram.v.lengthSq() > 0.2) this.meet(ram);
    if (!this.down.length && !this.live.length) return;
    for (const s of this.down) {
      const body = s.body!;
      if (!body.awake) continue;
      s.drawn.compose(body.position, body.rotation, this.one).multiply(this.m.makeTranslation(0, -MIDDLE, 0));
      s.place.mesh.setMatrixAt(s.place.index, s.drawn);
      s.place.mesh.instanceMatrix.needsUpdate = true;
      if (!this.touched.has(s.place.mesh)) {
        this.touched.add(s.place.mesh);
        s.place.mesh.boundingSphere!.radius += 60;
        grown.times++;
      }
    }
    if (!this.live.length) return;
    this.wind += dt;
    this.spare = Math.min(this.spare + dt, 0.05);
    const steps = Math.floor(this.spare / STEP);
    this.spare -= steps * STEP;
    if (!steps) return;
    for (let i = this.live.length - 1; i >= 0; i--) {
      const r = this.live[i];
      const l = r.loose!;
      const [a, b] = [this.stakes[r.a], this.stakes[r.b]];
      let fastest = 0;
      for (let k = 0; k < steps; k++) fastest = Math.max(fastest, this.swing(r, a, b, ram));
      this.draw(r, l.at, l.cut, true);
      const pulled = (l.held[0] && a.body?.awake) || (l.held[1] && b.body?.awake);
      l.still = pulled || fastest > 0.15 ? 0 : l.still + dt;
      if (l.still > 1) this.live.splice(i, 1);
    }
  }

  /** The car goes through stakes and tape */
  private meet({ at, turn, v }: Ram) {
    const { x, z } = at;
    // Half a square to each side: that is two by two of them
    for (let i = -0.5; i < 1; i++) for (let j = -0.5; j < 1; j++) {
      const cell = this.cells.get(squareOf(x + i * CELL, z + j * CELL, CELL));
      if (!cell) continue;
      for (const s of cell.stakes) if (s.obstacle.broken && !s.body) this.fell(s);
      for (const r of cell.ribbons) {
        if (r.loose && (r.loose.cut >= 0 || !r.loose.held[0] || !r.loose.held[1])) continue;
        // Between the two stakes, as the car sees them
        const p = this.knot(this.stakes[r.a], this.v).sub(at).applyQuaternion(this.q.copy(turn).conjugate());
        const d = this.knot(this.stakes[r.b], this.w).sub(at).applyQuaternion(this.q).sub(p);
        let [from, to] = [0, 1];
        for (const c of ['x', 'y', 'z'] as const) {
          if (Math.abs(d[c]) < 1e-6) { if (Math.abs(p[c]) > CAR[c]) from = 2; continue; }
          const [s0, s1] = [(-CAR[c] - p[c]) / d[c], (CAR[c] - p[c]) / d[c]];
          from = Math.max(from, Math.min(s0, s1));
          to = Math.min(to, Math.max(s0, s1));
        }
        if (from < to) this.tear(r, Math.max(1, Math.min(LINKS - 1, Math.round(((from + to) / 2) * LINKS))), v);
      }
    }
  }

  /** One short step: it is so light that the air soon stops it, and it flutters down. @returns its top speed, m/s */
  private swing(r: Ribbon, a: Stake, b: Stake, ram?: Ram) {
    const { at, was, held, cut, link, nodes } = r.loose!;
    const last = nodes * 3 - 3;
    const gap = cut * 3;
    let fastest = 0;
    for (let i = 0; i <= last; i += 3) {
      const [vx, vy, vz] = [at[i] - was[i], at[i + 1] - was[i + 1], at[i + 2] - was[i + 2]];
      fastest = Math.max(fastest, vx * vx + vy * vy + vz * vz);
      was[i] = at[i]; was[i + 1] = at[i + 1]; was[i + 2] = at[i + 2];
      at[i] += vx * 0.965;
      at[i + 1] += vy * 0.93 - 9.81 * STEP * STEP;
      at[i + 2] += vz * 0.965;
    }
    const [p, q] = [this.v, this.w];
    if (held[0]) this.knot(a, p);
    if (held[1]) this.knot(b, q);
    if (cut < 0 && held[0] && held[1] && p.distanceTo(q) > link * LINKS * 1.12) {
      // Stretched too far: off the stake that is on the move
      const end = a.body?.awake ? 0 : 1;
      this.tear(r, Math.random() < 0.5 ? end * LINKS : 1 + end * (LINKS - 2), (end ? b : a).body?.velocity ?? this.calm);
      return 1;
    }
    for (let round = 0; round < 6; round++) {
      if (held[0]) p.toArray(at, 0);
      if (held[1]) q.toArray(at, last);
      for (let i = 0; i < last; i += 3) {
        if (i === gap) continue;
        const [dx, dy, dz] = [at[i + 3] - at[i], at[i + 4] - at[i + 1], at[i + 5] - at[i + 2]];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d <= link) continue;
        const k = (0.5 * (d - link)) / d;
        at[i] += dx * k; at[i + 1] += dy * k; at[i + 2] += dz * k;
        at[i + 3] -= dx * k; at[i + 4] -= dy * k; at[i + 5] -= dz * k;
      }
    }
    for (let i = 0; i <= last; i += 3) {
      const floor = this.host.groundAt(at[i], at[i + 2]) + 0.025;
      if (at[i + 1] < floor) {
        at[i + 1] = was[i + 1] = floor;
        was[i] += (at[i] - was[i]) * 0.4;
        was[i + 2] += (at[i + 2] - was[i + 2]) * 0.4;
      }
      if (!ram) continue;
      // Carried along by the car for as long as it hangs on its nose
      const n = p.set(at[i], at[i + 1], at[i + 2]).sub(ram.at).applyQuaternion(this.q.copy(ram.turn).conjugate());
      if (Math.abs(n.x) > CAR.x || Math.abs(n.y) > CAR.y || Math.abs(n.z) > CAR.z) continue;
      was[i] = at[i] - ram.v.x * STEP * 0.8;
      was[i + 1] = at[i + 1] - 1.2 * STEP;
      was[i + 2] = at[i + 2] - ram.v.z * STEP * 0.8;
    }
    return Math.sqrt(fastest) / STEP;
  }

  /** Call after the obstacles themselves have been set back */
  reset() {
    this.down.length = this.live.length = 0;
    for (const s of this.stakes) {
      if (!s.body) continue;
      s.body = undefined;
      s.drawn.copy(s.home);
      s.place.mesh.setMatrixAt(s.place.index, s.home);
      s.place.mesh.instanceMatrix.needsUpdate = true;
    }
    for (const r of this.ribbons) {
      if (!r.loose) continue;
      r.loose = undefined;
      this.draw(r, this.hang(r));
    }
  }

  dispose() {
    for (const g of this.geometries) g.dispose();
  }
}
