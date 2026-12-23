import * as THREE from 'three';
import type { Obstacle } from '../physics/obstacles';
import type { Blow } from '../physics/vehicle';
import { CRATER, Marks, SCRATCH, SCUFF, stage } from '../render/wounds';

interface Wound {
  on: Obstacle;
  at: THREE.Vector3;
  normal: THREE.Vector3;
  /** All that this spot has taken, and what of it has not yet thrown out any stone, kJ */
  kJ: number;
  fresh: number;
  quiet: number;
  age: number;
  slot: number;
}

/** Wounds first, then the scratches between them */
const WOUNDS = 48, SCRATCHES = 144;

/**
 * What blows do to stone that stands: scratches first, then chips, flakes and craters. Their width goes with the
 * cube root of the energy, as it does for real craters, and blows at one spot add up.
 */
export class Masonry {
  private readonly marks = new Marks(new THREE.PlaneGeometry(1, 1), false, WOUNDS + SCRATCHES);
  readonly mesh = this.marks.mesh;
  private wounds: Wound[] = [];
  private next = 0;
  private lines = 0;
  /** Where the car last rubbed along something */
  private readonly trails = new Map<Obstacle, { at: THREE.Vector3; rub: number; quiet: number }>();
  private readonly m = new THREE.Matrix4();
  private readonly at = new THREE.Vector3();
  private readonly n = new THREE.Vector3();
  private readonly along = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly size = new THREE.Vector3();

  /** @param crumble told once per blow how hard it was */
  constructor(private readonly crumble: (on: Obstacle, at: THREE.Vector3, normal: THREE.Vector3, kJ: number) => void) {}

  feed(b: Blow) {
    if (!b.on.stone || b.push <= 0) return;
    const at = this.at.copy(b.at).divideScalar(b.push);
    const n = this.n.copy(b.normal);
    if (n.y ** 2 > 0.3 * n.lengthSq()) return;
    n.setY(0).normalize();
    at.y = Math.min(at.y, b.on.stone - 0.12);
    this.scratch(b, at, n);
    const kJ = b.work / 1000;
    if (kJ < 0.02) return;
    let w = this.wounds.find((o) => o.on === b.on && o.normal.dot(n) > 0.8 && o.at.distanceTo(at) < 0.3 + 0.12 * Math.cbrt(o.kJ));
    if (!w) {
      const slot = this.next++ % WOUNDS;
      this.wounds = this.wounds.filter((o) => o.slot !== slot);
      this.wounds.push((w = { on: b.on, at: at.clone(), normal: n.clone(), kJ: 0, fresh: 0, quiet: 0, age: 0, slot }));
    }
    w.kJ += kJ;
    w.at.lerp(at, Math.min(1, kJ / w.kJ));
    w.fresh += kJ;
    w.quiet = 0;
    this.draw(w);
  }

  update(dt: number) {
    for (const w of this.wounds) if (w.fresh) {
      w.quiet += dt;
      w.age += dt;
      if (w.quiet < 0.04 && w.age < 0.14) continue;
      this.crumble(w.on, w.at, w.normal, w.fresh);
      w.fresh = w.age = 0;
    }
    for (const [on, t] of this.trails) if ((t.quiet += dt) > 0.25) this.trails.delete(on);
  }

  /** Marks on stone that has since come out go with it */
  prune(on: Obstacle) {
    this.wounds = this.wounds.filter((w) => {
      if (w.on !== on || on.probe(this.at.copy(w.at).addScaledVector(w.normal, -0.04), this.up) > 0) return true;
      this.marks.hide(w.slot);
      return false;
    });
  }

  clear() {
    this.wounds.length = 0;
    this.trails.clear();
    this.next = this.lines = 0;
    this.marks.clear();
  }

  dispose() {
    this.marks.dispose();
  }

  private scratch(b: Blow, at: THREE.Vector3, n: THREE.Vector3) {
    const t = this.trails.get(b.on);
    if (!t) { this.trails.set(b.on, { at: at.clone(), rub: b.rub, quiet: 0 }); return; }
    t.rub += b.rub;
    t.quiet = 0;
    const far = t.at.distanceTo(at);
    if (far < 0.3) return;
    if (far < 3 && t.rub > 60) {
      const middle = this.along.copy(t.at).lerp(at, 0.5).addScaledVector(n, 0.006);
      const tall = Math.min(0.5, 0.16 + 0.05 * Math.cbrt(t.rub / 60), (b.on.stone - middle.y) * 2);
      this.lay(WOUNDS + (this.lines++ % SCRATCHES), t.rub / far > 1500 ? SCRATCH : SCUFF, middle, n, far * 1.35, tall);
    }
    t.at.copy(at);
    t.rub = 0;
  }

  private draw(w: Wound) {
    const { on, at, normal: n } = w;
    const cell = stage(w.kJ);
    let wide = 0.3 * Math.cbrt(w.kJ);
    let tall = cell === SCUFF ? wide * 0.6 : wide;
    if (cell === SCUFF) wide = Math.max(0.3, wide * 1.3);
    // Not beyond the ends of the wall, nor over its top
    const heading = 2 * Math.atan2(on.rotation.y, on.rotation.w);
    const [sx, sz] = [-n.z, n.x];
    const long = Math.abs(sx * Math.sin(heading) + sz * Math.cos(heading)) > 0.7 ? on.hz : on.hx;
    const off = Math.abs((at.x - on.position.x) * sx + (at.z - on.position.z) * sz);
    wide = Math.min(wide, Math.max(0.2, (long - off) * 2));
    tall = Math.min(tall, (on.stone - at.y) * 2);
    this.lay(w.slot, cell === CRATER ? CRATER + (w.slot % 2) : cell, this.along.copy(at).addScaledVector(n, 0.008), n, wide, tall);
  }

  private lay(slot: number, cell: number, at: THREE.Vector3, n: THREE.Vector3, wide: number, tall: number) {
    this.m.makeBasis(this.size.set(n.z, 0, -n.x), this.up.set(0, 1, 0), n).scale(this.size.set(wide, tall, 1)).setPosition(at);
    this.marks.set(slot, cell, this.m);
  }
}
