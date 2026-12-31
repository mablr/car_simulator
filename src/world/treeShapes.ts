import * as THREE from 'three';
import { FIXED, STIFF } from '../render/treeForm';

/**
 * What a tree is built of. Trunk, limbs and foliage share one skeleton, so the full tree, the lighter one
 * further off and the handful of cards on the horizon have the same outline.
 */
export interface TreeShape {
  /** Height and crown radius it is modelled at, m; instances are scaled from there */
  height: number;
  spread: number;
  /** Everything, close by */
  bark: THREE.BufferGeometry;
  leaves: THREE.BufferGeometry;
  /** Across the street: fewer and larger sprays */
  barkMid: THREE.BufferGeometry;
  leavesMid: THREE.BufferGeometry;
  /** Down the street */
  barkLight: THREE.BufferGeometry;
  leavesLight: THREE.BufferGeometry;
  /** On the horizon */
  leavesFar: THREE.BufferGeometry;
  /** What can come off, one by one */
  limbs: { from: THREE.Vector3; to: THREE.Vector3; r: number; spread: number; twigs: [THREE.Vector3, THREE.Vector3][] }[];
  /** The stem, from the ground up */
  trunk: { path: THREE.Vector3[]; r0: number; r1: number };
}

interface Plan { height: number; spread: number; clear: number; trunk: number; limbs: number; twigs: number; clumps: number; twig: number; seed: number }

/** Tall park and avenue tree, garden or street tree, shrub */
const PLANS: Plan[] = [
  { height: 16, spread: 5, clear: 3.4, trunk: 0.27, limbs: 14, twigs: 620, clumps: 64, twig: 1.12, seed: 7 },
  { height: 9, spread: 2.9, clear: 2.1, trunk: 0.15, limbs: 11, twigs: 400, clumps: 48, twig: 0.8, seed: 23 },
  { height: 2.4, spread: 1.3, clear: 0.1, trunk: 0.035, limbs: 9, twigs: 190, clumps: 26, twig: 0.48, seed: 41 },
];
export type TreeSpecies = 'broadleaf' | 'palm' | 'pine' | 'eucalyptus' | 'gorse' | 'spruce';
export const TALL = 0, SMALL = 1, SHRUB = 2, PALM = 3, PINE = 4, EUCALYPTUS = 5, GORSE = 6, SPRUCE = 7;
/** Number of the trunk among the parts of a tree; limbs come before it */
export const TRUNK = 15;
/** Columns of the picture with the foliage */
const COLUMN = 0.2;
/** How much each card is lit by the way it faces itself, beside that of the crown */
const OWN = 0.38;

/** Rows of the picture with the foliage: a twig above, a clump below */
const TWIG = [0.5, 1], CLUMP = [0, 0.5];
/** Below the fresh palm frond, twigs of a gum tree */
const HANGING = [0, 0.5];

const randomFrom = (seed: number) => {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
};

class Sheet {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly uv: number[] = [];
  /** Own rhythm, how far it swings in the wind, how much light gets there, which part it belongs to */
  readonly sway: number[] = [];
  readonly index: number[] = [];

  add(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, sway: number[]) {
    this.position.push(p.x, p.y, p.z);
    this.normal.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.sway.push(...sway);
    return this.position.length / 3 - 1;
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aSway', new THREE.Float32BufferAttribute(this.sway, 4));
    g.setIndex(this.index);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

interface Limb { path: THREE.Vector3[]; r0: number; r1: number; phase: number; flex: [number, number]; level: number; part: number }

/** A tapering tube along a path. The bark runs along it, in metres. */
function tube(sheet: Sheet, { path, r0, r1, phase, flex, part }: Limb, sides: number, flare = 0, shade?: (t: number, a: number, run: number) => number, pointed = false) {
  const dir = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), n = new THREE.Vector3(), p = new THREE.Vector3();
  const round = Math.max(1, Math.round(r0 * 7)); // whole repeats, so the bark closes
  let run = 0, before = -1;
  path.forEach((at, i) => {
    dir.copy(path[Math.min(i + 1, path.length - 1)]).sub(path[Math.max(i - 1, 0)]).normalize();
    side.set(dir.y, -dir.x, 0);
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
    side.addScaledVector(dir, -side.dot(dir)).normalize();
    up.crossVectors(dir, side);
    if (i) run += at.distanceTo(path[i - 1]);
    const t = i / (path.length - 1);
    const first = sheet.position.length / 3;
    if (pointed && t === 1) {
      // Its tip is lost among the leaves: one corner will do
      sheet.add(at, dir, round / 2, run, [phase, flex[1], shade ? shade(1, 0, run) : 1 - 0.35 * Math.min(1, flex[0] * 3), part]);
      for (let k = 0; k < sides; k++) sheet.index.push(before + k, before + k + 1, first);
      return;
    }
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      // Buttresses where the trunk meets the ground
      const r = (r0 + (r1 - r0) * t) * (1 + flare * Math.max(0, 1 - run / (r0 * 5)) ** 2 * (0.75 + 0.45 * Math.sin(a * 5 + 1)));
      n.copy(side).multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
      const tone = shade ? shade(t, a, run) : 1 - 0.35 * Math.min(1, flex[0] * 3);
      sheet.add(p.copy(at).addScaledVector(n, r), n, (k / sides) * round, run, [phase, flex[0] + (flex[1] - flex[0]) * t, tone, part]);
    }
    if (before >= 0) for (let k = 0; k < sides; k++) sheet.index.push(before + k, first + k + 1, first + k, before + k, before + k + 1, first + k + 1);
    before = first;
  });
}

/** The stem and its limbs for the middle distance, without twigs */
const limbMid = (sheet: Sheet, limb: Limb, flare: number, shade?: Parameters<typeof tube>[4]) => {
  if (limb.level < 2) tube(sheet, { ...limb, path: limb.level ? limb.path.filter((_, i) => i !== 1) : limb.path.filter((_, i, all) => i % 2 === 0 || i === all.length - 1) }, limb.level ? 4 : 7, limb.level ? 0 : flare, shade, limb.level > 0);
};

/** A leafy card: `out` points from its stalk to its tip, `face` is where it looks */
function card(sheet: Sheet, at: THREE.Vector3, out: THREE.Vector3, face: THREE.Vector3, size: number, rows: number[], light: (p: THREE.Vector3) => THREE.Vector3, sway: number[], flip: boolean, flat = false, col = 0, aspect = 1, droop = 0.16) {
  const across = new THREE.Vector3().crossVectors(out, face);
  if (across.lengthSq() < 1e-6) across.set(-out.z, 0, out.x);
  if (across.lengthSq() < 1e-6) across.set(1, 0, 0);
  across.normalize();
  const p = new THREE.Vector3();
  const o = sheet.position.length / 3;
  // A twig folds along its middle and hangs at the tip; a clump, or a twig further off, stays a plain card
  const hangs = rows !== CLUMP;
  const folded = hangs && !flat;
  const halfW = (size * aspect) / 2;
  // Each card has a beat of its own, near that of its bough. The shader tells its shade of green by it, too.
  const own = Math.sin(at.x * 12.9898 + at.y * 78.233 + at.z * 37.719) * 43758.5453, stiff = Math.floor(sway[0]);
  const beat = stiff + Math.min(0.999, Math.max(0, sway[0] - stiff + (own - Math.floor(own) - 0.5) * 0.12));
  for (const [u, v] of folded ? [[-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] : [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
    p.copy(at).addScaledVector(across, u * halfW).addScaledVector(out, v * size);
    if (folded) p.addScaledVector(face, (0.2 * (1 - Math.abs(u)) - 0.12) * size);
    if (hangs) p.y -= v * size * droop;
    const x = (flip ? -u : u) * 0.5 + 0.5;
    const n = light(p);
    // Lit as part of the crown, yet not all alike: some lean towards the light more than others
    if (stiff === 0) n.addScaledVector(face, n.dot(face) < 0 ? -OWN : OWN).normalize();
    sheet.add(p, n, col * COLUMN + 0.002 + x * (COLUMN - 0.004), rows[0] + 0.002 + v * (rows[1] - rows[0] - 0.004), [beat, sway[1] * (0.7 + 0.5 * v), sway[2], sway[3]]);
  }
  if (folded) sheet.index.push(o, o + 1, o + 4, o, o + 4, o + 3, o + 1, o + 2, o + 5, o + 1, o + 5, o + 4);
  else sheet.index.push(o, o + 1, o + 2, o, o + 2, o + 3);
}

function grow(plan: Plan): TreeShape {
  const { height, spread, clear, trunk, limbs, twig } = plan;
  const random = randomFrom(plan.seed);
  const shrub = clear < 1;
  const wood: Limb[] = [];
  const lobes: { at: THREE.Vector3; from: THREE.Vector3; r: number; phase: number; thick: number; twigs: [THREE.Vector3, THREE.Vector3][] }[] = [];
  const middle = new THREE.Vector3(0, clear + (height - clear) * 0.48, 0);

  // The trunk wanders a little on its way up
  const lean = random() * 6.3;
  const stem = (y: number) => new THREE.Vector3(Math.cos(lean + y * 0.5), 0, Math.sin(lean + y * 0.5)).multiplyScalar(0.018 * y).setY(y);
  const top = height * (shrub ? 0.3 : 0.74);
  wood.push({ path: Array.from({ length: 9 }, (_, i) => stem(i ? (top * i) / 8 : -0.35)), r0: trunk, r1: trunk * 0.3, phase: 0, flex: [0, 0.12], level: 0, part: TRUNK });

  for (let i = 0; i < limbs; i++) {
    const t = (i + 0.4) / limbs;
    const a = i * 2.39996 + random() * 0.5;
    const from = stem(clear + (top - clear) * t ** 0.85);
    // Round crown, widest a third of the way up
    const reach = spread * (0.42 + 0.34 * Math.sin(Math.PI * Math.min(1, 0.28 + t * 0.78))) * (0.82 + random() * 0.36) * (i === limbs - 1 ? 0.2 : 1);
    const r = Math.min(spread * (0.4 + random() * 0.13), (height - clear) * 0.27);
    const end = new THREE.Vector3(Math.cos(a) * reach, 0, Math.sin(a) * reach).setY(Math.min(height - r * 0.82, Math.max(shrub ? r * 0.7 : clear + r * 0.45, from.y + reach * (0.35 + 0.75 * t) + random() * 0.6 * (height / 16))));
    const phase = random();
    const path = [0, 0.3, 0.65, 1].map((s) => from.clone().lerp(end, s).add(new THREE.Vector3(0, -Math.sin(s * Math.PI) * reach * 0.1, 0)));
    const r0 = trunk * (0.5 - 0.25 * t);
    wood.push({ path, r0, r1: r0 * 0.28, phase, flex: [0.06, 0.55], level: 1, part: i });
    const twigs: [THREE.Vector3, THREE.Vector3][] = [];
    lobes.push({ at: end, from, r, phase, thick: r0, twigs });
    for (let k = 0; k < 4; k++) {
      const s = 0.4 + 0.16 * k;
      const start = path[1].clone().lerp(path[3], (s - 0.3) / 0.7);
      const tip = end.clone().add(new THREE.Vector3(random() - 0.5, random() * 0.7 - 0.2, random() - 0.5).multiplyScalar(r * 1.15));
      twigs.push([start, tip]);
      wood.push({ path: [start, start.clone().lerp(tip, 0.5).add(new THREE.Vector3(0, r * 0.12, 0)), tip], r0: r0 * 0.4, r1: 0.008, phase, flex: [0.35, 0.8], level: 2, part: i });
    }
  }

  const bark = new Sheet(), barkMid = new Sheet(), barkLight = new Sheet();
  for (const limb of wood) {
    tube(bark, limb, limb.level === 0 ? 10 : limb.level === 1 ? 6 : 3, limb.level === 0 && !shrub ? 0.5 : 0);
    limbMid(barkMid, limb, shrub ? 0 : 0.5);
    if (limb.level < 2) tube(barkLight, { ...limb, path: limb.path.filter((_, i, all) => limb.level ? i % 3 === 0 : i % 2 === 0 || i === all.length - 1) }, limb.level ? 3 : 6, limb.level || shrub ? 0 : 0.5, undefined, limb.level > 0);
  }

  const foliage = (sheet: Sheet, count: number, size: number, rows: number[], from: number, to: number, dim: number, flatly = sheet !== leaves) => {
    const out = new THREE.Vector3(), face = new THREE.Vector3(), at = new THREE.Vector3(), turn = random() * 6;
    for (let i = 0; i < count; i++) {
      const lobe = lobes[i % lobes.length];
      const k = Math.floor(i / lobes.length), all = Math.ceil(count / lobes.length);
      const y = 1 - (2 * (k + 0.3 + random() * 0.4)) / all;
      const a = k * 2.39996 + turn + lobe.phase * 9;
      const flat = Math.sqrt(Math.max(0, 1 - y * y));
      out.set(Math.cos(a) * flat, y, Math.sin(a) * flat);
      const f = from + (to - from) * Math.sqrt(random());
      at.copy(lobe.at).addScaledVector(out, lobe.r * f);
      const one = size * (0.82 + random() * 0.4);
      const depth = at.distanceTo(middle) / spread;
      // Dark inside and below, light where the sky gets in
      const open = dim * Math.min(1, 0.42 + 0.42 * depth + 0.22 * f) * (0.8 + 0.2 * Math.min(1, Math.max(0, (at.y - clear) / (height - clear) + 0.3)));
      const light = (p: THREE.Vector3) => {
        const n = p.clone().sub(lobe.at).multiplyScalar(0.9 / lobe.r).addScaledVector(p.clone().sub(middle), 0.75 / spread);
        n.y += 0.28;
        return n.normalize();
      };
      if (rows === TWIG) {
        // Twigs reach outwards and hang over a little, turned any way round themselves
        out.y = out.y * 0.7 + 0.12 + random() * 0.3;
        out.x += (random() - 0.5) * 0.7;
        out.z += (random() - 0.5) * 0.7;
        out.normalize();
        face.set(random() - 0.5, random() + 0.15, random() - 0.5).normalize();
        at.addScaledVector(out, -one * 0.55);
      } else {
        // Clumps look outwards
        face.copy(out).add(new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).multiplyScalar(1.1)).normalize();
        out.set(random() - 0.5, random() - 0.5, random() - 0.5).addScaledVector(face, 0);
        out.addScaledVector(face, -out.dot(face)).normalize();
        at.addScaledVector(out, -one * 0.5);
      }
      card(sheet, at, out, face, one, rows, light, [lobe.phase, 0.6 + 0.5 * f, open, i % lobes.length], random() < 0.5, flatly);
    }
  };
  const leaves = new Sheet(), leavesMid = new Sheet(), leavesLight = new Sheet(), leavesFar = new Sheet();
  const wide = lobes[0].r;
  // Large sprays that fold and hang, and between and beyond them small flat ones: together no more to draw, but a fine outline
  foliage(leaves, Math.round(plan.twigs * 0.5), twig * 1.02, TWIG, 0.3, 0.92, 1);
  foliage(leaves, Math.round(plan.twigs * 0.8), twig * 0.82, TWIG, 0.6, 1.08, 1.1, true);
  foliage(leaves, Math.round(plan.clumps * 0.85), wide * 0.98, CLUMP, 0, 0.42, 0.78);
  foliage(leavesLight, Math.round(plan.clumps * 0.8), wide * 1.2, CLUMP, 0.2, 0.68, 1.02);
  foliage(leavesLight, Math.round(plan.clumps * 0.9), wide * 0.95, TWIG, 0.55, 1, 1.04);
  foliage(leavesFar, lobes.length + 3, wide * 2.35, CLUMP, 0, 0.35, 1.2);
  foliage(leavesMid, Math.round(plan.twigs * 0.45), twig * 1.3, TWIG, 0.4, 1.04, 1.06);
  foliage(leavesMid, Math.round(plan.clumps * 0.7), wide * 1.08, CLUMP, 0, 0.5, 0.82);
  return { height, spread, bark: bark.build(), leaves: leaves.build(), barkMid: barkMid.build(), leavesMid: leavesMid.build(), barkLight: barkLight.build(), leavesLight: leavesLight.build(), leavesFar: leavesFar.build(), limbs: lobes.map((l) => ({ from: l.from, to: l.at, r: l.thick, spread: l.r, twigs: l.twigs })), trunk: { path: wood[0].path, r0: trunk, r1: trunk * 0.3 } };
}

/** A coconut palm: one bowed stem, and a head of fronds from upright young ones to old ones hanging down */
function palm(): TreeShape {
  const random = randomFrom(67);
  const [height, spread, top] = [11, 3.4, 9.1];
  const stem = (y: number) => new THREE.Vector3(1.5 * Math.max(0, y / top) ** 1.7, y, 0.25 * Math.sin((y / top) * 2.4));
  const trunk = { path: Array.from({ length: 12 }, (_, i) => stem(i ? (top * i) / 11 : -0.35)), r0: 0.17, r1: 0.105, phase: FIXED, flex: [0, 0.05] as [number, number], level: 0, part: TRUNK };
  const [bark, barkMid, barkLight, leaves, leavesMid, leavesLight, leavesFar] = Array.from({ length: 7 }, () => new Sheet());
  tube(bark, trunk, 10, 0.55);
  tube(barkMid, { ...trunk, path: trunk.path.filter((_, i) => i % 2 === 0 || i === 11) }, 7, 0.45);
  tube(barkLight, { ...trunk, path: trunk.path.filter((_, i) => i % 3 === 0 || i === 11) }, 5, 0.4);
  const head = stem(top);
  // The green shaft the fronds spring from, and the nuts below
  tube(bark, { path: [head.clone(), head.clone().add(new THREE.Vector3(0.06, 0.5, 0)), head.clone().add(new THREE.Vector3(0.08, 0.95, 0))], r0: 0.16, r1: 0.04, phase: FIXED, flex: [0.02, 0.05], level: 1, part: TRUNK }, 7);
  for (let i = 0; i < 7; i++) {
    const at = head.clone().add(new THREE.Vector3(Math.cos(i * 2.4) * 0.24, 0.02 - (i % 3) * 0.13, Math.sin(i * 2.4) * 0.24));
    tube(bark, { path: [-0.13, -0.07, 0.05, 0.12].map((y) => at.clone().add(new THREE.Vector3(0, y, 0))), r0: 0.03, r1: 0.03, phase: FIXED, flex: [0.02, 0.02], level: 2, part: TRUNK }, 5);
    const first = bark.position.length / 3 - 24;
    for (let k = 6; k < 18; k++) for (const c of [0, 2]) bark.position[(first + k) * 3 + c] = at.getComponent(c) + (bark.position[(first + k) * 3 + c] - at.getComponent(c)) * 3.6;
  }
  const crown = head.clone().add(new THREE.Vector3(0.06, 0.45, 0));
  const limbs: TreeShape['limbs'] = [];
  const COUNT = 24, GROUPS = 12;
  for (let i = 0; i < COUNT; i++) {
    const age = i / (COUNT - 1);
    const a = i * 2.39996 + random() * 0.25;
    const long = 3.5 + random() * 0.7 - 0.7 * (1 - age) ** 3;
    const [rise, droop] = [1.25 - 1.75 * age, 0.95 + 0.75 * random() + 0.35 * age];
    const phase = FIXED + random(), part = i % GROUPS;
    // The wind has rolled each one to its side, more so towards the tip, and swept it round a little
    const roll = (random() - 0.5) * 1.5, sweep = (random() - 0.5) * 0.7;
    const lay = (sheet: Sheet, steps: number, wide: number, row: number[], dim: number) => {
      const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), across = new THREE.Vector3(), rolled = new THREE.Vector3();
      const at = crown.clone(), p = new THREE.Vector3(), n = new THREE.Vector3();
      const first = sheet.position.length / 3;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const pitch = rise - droop * t ** 1.3 * 1.25;
        out.set(Math.cos(a + sweep * t * t), 0, Math.sin(a + sweep * t * t));
        if (s) at.addScaledVector(out, (Math.cos(pitch) * long) / steps).setY(at.y + (Math.sin(pitch) * long) / steps);
        n.copy(out).multiplyScalar(-Math.sin(pitch)).setY(Math.cos(pitch));
        across.set(-out.z, 0, out.x);
        const tilt = roll * t;
        rolled.copy(across).multiplyScalar(Math.cos(tilt)).addScaledVector(n, Math.sin(tilt));
        n.multiplyScalar(Math.cos(tilt)).addScaledVector(across, -Math.sin(tilt));
        // Leaflets hang to both sides of the rib
        for (const u of [-1, 0, 1]) {
          p.copy(at).addScaledVector(rolled, u * wide * (1 - 0.25 * age)).addScaledVector(n, u ? -wide * (0.22 + 0.3 * age + 0.3 * t) : 0).setY(p.y - (u ? wide * 0.22 : 0));
          const normal = n.clone().addScaledVector(rolled, u * 0.55).setY(n.y + 0.3).normalize();
          sheet.add(p, normal, 0.002 + (u * 0.5 + 0.5) * (COLUMN - 0.004), row[0] + 0.004 + t * 0.492, [phase, 0.25 + 1.5 * t * t, dim * (1 - 0.3 * age) * (0.72 + 0.28 * t), part]);
        }
        if (s) for (const k of [0, 1]) { const o = first + s * 3 + k; sheet.index.push(o - 3, o - 2, o + 1, o - 3, o + 1, o); }
      }
      return at;
    };
    const tip = lay(leaves, 7, 0.62, TWIG, 1.08);
    lay(leavesMid, 5, 0.64, TWIG, 1.07);
    if (i % 2 === 0) lay(leavesLight, 4, 0.78, TWIG, 1.05);
    if (i % 3 === 0) lay(leavesFar, 2, 1.25, TWIG, 1);
    if (i < GROUPS) limbs.push({ from: crown.clone(), to: crown.clone().lerp(tip, 0.7), r: 0.03, spread: 0.7, twigs: [] });
    else limbs[part].twigs.push([crown.clone(), crown.clone().lerp(tip, 0.7)]);
  }
  return { height, spread, bark: bark.build(), leaves: leaves.build(), barkMid: barkMid.build(), leavesMid: leavesMid.build(), barkLight: barkLight.build(), leavesLight: leavesLight.build(), leavesFar: leavesFar.build(), limbs, trunk: { path: trunk.path, r0: trunk.r0, r1: trunk.r1 } };
}

/**
 * Maritime Pine (Pinus pinaster — Pinheiro-bravo), iconic across Northern Portugal:
 * tall slightly swept rough trunk clear up to ~55% height, asymmetrical tiered umbrella boughs,
 * and flattened needle-cluster clouds catching the sun on top.
 */
function pine(): TreeShape {
  const random = randomFrom(83);
  const [height, spread, clear, trunkR, top] = [16, 4.6, 8.6, 0.25, 13.8];
  const wood: Limb[] = [];
  const lobes: { at: THREE.Vector3; from: THREE.Vector3; r: number; h: number; phase: number; thick: number; twigs: [THREE.Vector3, THREE.Vector3][] }[] = [];
  const middle = new THREE.Vector3(0, 12.5, 0);

  const lean = random() * 6.3;
  const stem = (y: number) => {
    const u = Math.max(0, y / top);
    return new THREE.Vector3(
      Math.cos(lean) * 0.34 * u * u + Math.sin(lean + u * 3.1) * 0.14 * u,
      y,
      Math.sin(lean) * 0.34 * u * u + Math.cos(lean + u * 2.7) * 0.14 * u,
    );
  };
  const trunkPath = Array.from({ length: 10 }, (_, i) => stem(i ? (top * i) / 9 : -0.35));
  wood.push({ path: trunkPath, r0: trunkR, r1: trunkR * 0.25, phase: 0, flex: [0, 0.11], level: 0, part: TRUNK });

  // A few short weathered dead stubs below the live crown, typical of mature Pinus pinaster
  for (let s = 0; s < 3; s++) {
    const y = 6.0 + s * 0.85 + random() * 0.3;
    const from = stem(y);
    const a = s * 2.35 + lean + 1.1;
    const len = 0.34 + random() * 0.22;
    const tip = from.clone().add(new THREE.Vector3(Math.cos(a) * len, -0.08 - random() * 0.12, Math.sin(a) * len));
    wood.push({ path: [from, tip], r0: 0.032, r1: 0.011, phase: random(), flex: [0.05, 0.08], level: 2, part: TRUNK });
  }

  // 12 asymmetrical tiered boughs: wide spreading umbrella arms + flattened upper parasol cap
  const LIMBS = 12;
  for (let i = 0; i < LIMBS; i++) {
    const t = i / (LIMBS - 1);
    const a = i * 2.39996 + (random() - 0.5) * 0.52;
    const from = stem(clear + (top - clear) * t ** 0.92);
    const asym = 0.8 + 0.38 * (0.5 + 0.5 * Math.cos(a - lean + 0.9));
    // Lower boughs reach out crookedly, mid-upper form the wide parasol, top 3 form the irregular crown cap
    const cap = i >= LIMBS - 3;
    const baseReach = cap ? spread * (0.24 + 0.26 * (1 - (i - (LIMBS - 3)) / 2.5)) : spread * (0.48 + 0.28 * Math.sin(Math.PI * Math.min(1, 0.22 + t * 0.88)));
    const reach = baseReach * asym * (0.86 + random() * 0.24);
    const r = Math.min(spread * (0.35 + random() * 0.12), 1.95) * (cap ? 0.88 : 1);
    const h = r * (cap ? 0.44 : 0.4);
    const lift = cap ? 1.15 + random() * 0.45 : reach * (0.24 + 0.28 * t) + 0.45 + random() * 0.55;
    const end = new THREE.Vector3(from.x + Math.cos(a) * reach, Math.min(height - h - 0.55, from.y + lift), from.z + Math.sin(a) * reach);
    const phase = random();
    // Pine boughs dip slightly along the mid-arm, then elbow upward at the sunlit tip
    const path = [0, 0.34, 0.68, 1].map((s) => from.clone().lerp(end, s).add(new THREE.Vector3(0, (s === 0.34 ? -0.14 : s === 0.68 ? -0.05 : 0) * reach, 0)));
    const r0 = trunkR * (0.43 - 0.21 * t);
    wood.push({ path, r0, r1: r0 * 0.3, phase, flex: [0.05, 0.44], level: 1, part: i });
    const twigs: [THREE.Vector3, THREE.Vector3][] = [];
    lobes.push({ at: end, from, r, h, phase, thick: r0, twigs });
    for (let k = 0; k < 3; k++) {
      const s = 0.46 + 0.22 * k;
      const start = path[1].clone().lerp(path[3], (s - 0.34) / 0.66);
      const ta = a + (k - 1) * 0.85 + (random() - 0.5) * 0.4;
      const dist = r * (0.72 + random() * 0.45);
      const tip = end.clone().add(new THREE.Vector3(Math.cos(ta) * dist, (random() * 0.55 - 0.1) * h, Math.sin(ta) * dist));
      twigs.push([start, tip]);
      wood.push({ path: [start, start.clone().lerp(tip, 0.5).add(new THREE.Vector3(0, h * 0.22, 0)), tip], r0: r0 * 0.42, r1: 0.01, phase, flex: [0.28, 0.68], level: 2, part: i });
    }
  }

  const bark = new Sheet(), barkMid = new Sheet(), barkLight = new Sheet();
  const trunkShade = (t: number, a: number) => 0.76 + 0.3 * t + 0.05 * Math.sin(a * 3 + t * 9);
  const limbShade = (t: number) => 0.7 + 0.24 * t;
  for (const limb of wood) {
    const shade = limb.level === 0 ? trunkShade : limbShade;
    tube(bark, limb, limb.level === 0 ? 10 : limb.level === 1 ? 6 : 3, limb.level === 0 ? 0.52 : 0, shade);
    limbMid(barkMid, limb, 0.5, shade);
    if (limb.level < 2) {
      tube(barkLight, { ...limb, path: limb.path.filter((_, i, all) => (limb.level ? i % 3 === 0 : i % 2 === 0 || i === all.length - 1)) }, limb.level ? 3 : 6, limb.level ? 0 : 0.48, shade, limb.level > 0);
    }
  }

  const foliage = (sheet: Sheet, count: number, size: number, rows: number[], from: number, to: number, dim: number) => {
    const out = new THREE.Vector3(), face = new THREE.Vector3(), at = new THREE.Vector3(), turn = random() * 6;
    for (let i = 0; i < count; i++) {
      const lobe = lobes[i % lobes.length];
      const k = Math.floor(i / lobes.length), all = Math.ceil(count / lobes.length);
      // Flattened oblate pad biased toward the flat sunlit top
      const y = 1 - (1.58 * (k + 0.25 + random() * 0.45)) / all;
      const a = k * 2.39996 + turn + lobe.phase * 9;
      const flat = Math.sqrt(Math.max(0, 1 - y * y));
      out.set(Math.cos(a) * flat, y, Math.sin(a) * flat);
      const f = from + (to - from) * Math.sqrt(random());
      at.set(lobe.at.x + out.x * lobe.r * f, lobe.at.y + out.y * lobe.h * f, lobe.at.z + out.z * lobe.r * f);
      const one = size * (0.84 + random() * 0.36);
      const depth = at.distanceTo(middle) / spread;
      const topness = Math.min(1, Math.max(0, (at.y - (lobe.at.y - lobe.h)) / (lobe.h * 2.1)));
      const open = dim * Math.min(1.08, 0.38 + 0.34 * depth + 0.22 * f) * (0.64 + 0.44 * topness);
      const light = (p: THREE.Vector3) => {
        const n = new THREE.Vector3((p.x - lobe.at.x) / lobe.r, (p.y - lobe.at.y) / lobe.h, (p.z - lobe.at.z) / lobe.r).multiplyScalar(0.85)
          .addScaledVector(p.clone().sub(middle), 0.65 / spread);
        n.y += 0.38;
        return n.normalize();
      };
      if (rows === TWIG) {
        // Needle tufts fan outward and gently upward along each horizontal pine tier
        out.y = out.y * 0.42 + 0.22 + random() * 0.26;
        out.x += (random() - 0.5) * 0.55;
        out.z += (random() - 0.5) * 0.55;
        out.normalize();
        face.set((random() - 0.5) * 0.7, 0.7 + random() * 0.6, (random() - 0.5) * 0.7).normalize();
        at.addScaledVector(out, -one * 0.48);
      } else {
        // Tiered horizontal cushions
        face.set(out.x * 0.55 + (random() - 0.5) * 0.6, 0.65 + out.y * 0.4 + random() * 0.35, out.z * 0.55 + (random() - 0.5) * 0.6).normalize();
        out.set(random() - 0.5, (random() - 0.5) * 0.35, random() - 0.5);
        out.addScaledVector(face, -out.dot(face));
        if (out.lengthSq() < 1e-4) out.set(1, 0, 0);
        out.normalize();
        at.addScaledVector(out, -one * 0.5);
      }
      card(sheet, at, out, face, one, rows, light, [lobe.phase, 0.45 + 0.45 * f, open, i % lobes.length], random() < 0.5, sheet !== leaves, 0, rows === TWIG ? 0.88 : 1.05, -0.06);
    }
  };

  const leaves = new Sheet(), leavesMid = new Sheet(), leavesLight = new Sheet(), leavesFar = new Sheet();
  const wide = lobes[0].r;
  foliage(leaves, 420, 1.08, TWIG, 0.38, 1.04, 1.04);
  foliage(leaves, 72, wide * 1.12, CLUMP, 0, 0.52, 0.68);
  foliage(leavesLight, 50, wide * 1.24, CLUMP, 0.15, 0.66, 1.04);
  foliage(leavesLight, 46, wide * 0.9, TWIG, 0.5, 1, 1.02);
  foliage(leavesFar, 18, wide * 2.15, CLUMP, 0, 0.28, 1.4);
  foliage(leavesMid, 190, 1.46, TWIG, 0.38, 1.04, 1.04);
  foliage(leavesMid, 54, wide * 1.16, CLUMP, 0, 0.55, 0.74);
  return {
    height, spread,
    bark: bark.build(), leaves: leaves.build(),
    barkMid: barkMid.build(), leavesMid: leavesMid.build(), barkLight: barkLight.build(), leavesLight: leavesLight.build(), leavesFar: leavesFar.build(),
    limbs: lobes.map((l) => ({ from: l.from, to: l.at, r: l.thick, spread: l.r, twigs: l.twigs })),
    trunk: { path: trunkPath, r0: trunkR, r1: trunkR * 0.25 },
  };
}

/**
 * Blue Gum Eucalyptus (Eucalyptus globulus), ubiquitous in Serra de Fafe / Minho:
 * tall slender sinuous pale-bark trunk with steep arching branches and high, airy drooping lanceolate foliage.
 */
function eucalyptus(): TreeShape {
  const random = randomFrom(107);
  const [height, spread, clear, trunkR, top] = [18, 3.6, 8.2, 0.215, 15.6];
  const wood: Limb[] = [];
  const lobes: { at: THREE.Vector3; from: THREE.Vector3; r: number; h: number; phase: number; thick: number; twigs: [THREE.Vector3, THREE.Vector3][] }[] = [];
  const middle = new THREE.Vector3(0, 13.2, 0);

  const lean = random() * 6.3;
  const stem = (y: number) => {
    const u = Math.max(0, y / top);
    const wave = Math.sin(u * Math.PI * 1.35) * 0.42 * u;
    const drift = 0.22 * u * u;
    return new THREE.Vector3(
      Math.cos(lean) * (wave + drift) - Math.sin(lean) * 0.18 * Math.sin(u * 4.2) * u,
      y,
      Math.sin(lean) * (wave + drift) + Math.cos(lean) * 0.18 * Math.sin(u * 4.2) * u,
    );
  };
  const trunkPath = Array.from({ length: 11 }, (_, i) => stem(i ? (top * i) / 10 : -0.35));
  wood.push({ path: trunkPath, r0: trunkR, r1: trunkR * 0.22, phase: 0, flex: [0, 0.16], level: 0, part: TRUNK });

  const LIMBS = 11;
  for (let i = 0; i < LIMBS; i++) {
    const t = (i + 0.35) / LIMBS;
    const a = i * 2.39996 + (random() - 0.5) * 0.48;
    const from = stem(clear + (top - clear) * t ** 0.9);
    const reach = spread * (0.36 + 0.48 * Math.sin(Math.PI * Math.min(1, 0.2 + t * 0.78))) * (0.82 + random() * 0.36) * (i === LIMBS - 1 ? 0.32 : 1);
    const r = Math.min(spread * (0.37 + random() * 0.13), 1.62);
    const h = r * 1.24;
    const end = new THREE.Vector3(
      from.x + Math.cos(a) * reach,
      Math.min(height - 1.1, from.y + reach * (0.44 + 0.46 * t) + 0.5 + random() * 0.55),
      from.z + Math.sin(a) * reach,
    );
    const phase = random();
    // Slender eucalyptus boughs arch upward like a plume and bow over gently near their tips
    const path = [0, 0.34, 0.68, 1].map((s) => from.clone().lerp(end, s).add(new THREE.Vector3(0, Math.sin(s * Math.PI) * reach * 0.18, 0)));
    const r0 = trunkR * (0.41 - 0.21 * t);
    wood.push({ path, r0, r1: r0 * 0.24, phase, flex: [0.08, 0.68], level: 1, part: i });
    const twigs: [THREE.Vector3, THREE.Vector3][] = [];
    // Foliage cluster hangs slightly below the ascending branch tip
    const cluster = end.clone().add(new THREE.Vector3(0, -h * 0.18, 0));
    lobes.push({ at: cluster, from, r, h, phase, thick: r0, twigs });
    for (let k = 0; k < 3; k++) {
      const s = 0.44 + 0.22 * k;
      const start = path[1].clone().lerp(path[3], (s - 0.34) / 0.66);
      const ta = a + (k - 1) * 0.9 + (random() - 0.5) * 0.45;
      const dist = r * (0.62 + random() * 0.45);
      const tip = end.clone().add(new THREE.Vector3(Math.cos(ta) * dist, -h * (0.15 + random() * 0.5), Math.sin(ta) * dist));
      twigs.push([start, tip]);
      wood.push({ path: [start, start.clone().lerp(tip, 0.45).add(new THREE.Vector3(0, r * 0.16, 0)), tip], r0: r0 * 0.38, r1: 0.008, phase, flex: [0.4, 0.95], level: 2, part: i });
    }
  }

  const bark = new Sheet(), barkMid = new Sheet(), barkLight = new Sheet();
  // Darker fibrous bark stocking near ground, peeling pale silvery-cream smooth bark higher up
  const eucTrunkShade = (t: number, a: number, run: number) =>
    run < 2.2 ? 0.72 + 0.14 * (run / 2.2) : 0.96 + 0.08 * t + 0.09 * Math.sin(a * 2 + run * 1.15);
  const eucLimbShade = (t: number) => 0.84 + 0.16 * t;
  for (const limb of wood) {
    const shade = limb.level === 0 ? eucTrunkShade : eucLimbShade;
    tube(bark, limb, limb.level === 0 ? 9 : limb.level === 1 ? 5 : 3, limb.level === 0 ? 0.34 : 0, shade);
    limbMid(barkMid, limb, 0.32, shade);
    if (limb.level < 2) {
      tube(barkLight, { ...limb, path: limb.path.filter((_, i, all) => (limb.level ? i % 3 === 0 : i % 2 === 0 || i === all.length - 1)) }, limb.level ? 3 : 5, limb.level ? 0 : 0.3, shade, limb.level > 0);
    }
  }

  const foliage = (sheet: Sheet, count: number, size: number, rows: number[], from: number, to: number, dim: number) => {
    const out = new THREE.Vector3(), face = new THREE.Vector3(), at = new THREE.Vector3(), turn = random() * 6;
    for (let i = 0; i < count; i++) {
      const lobe = lobes[i % lobes.length];
      const k = Math.floor(i / lobes.length), all = Math.ceil(count / lobes.length);
      const y = 1 - (2 * (k + 0.25 + random() * 0.45)) / all;
      const a = k * 2.39996 + turn + lobe.phase * 9;
      const flat = Math.sqrt(Math.max(0, 1 - y * y));
      out.set(Math.cos(a) * flat, y, Math.sin(a) * flat);
      const f = from + (to - from) * Math.sqrt(random());
      at.set(lobe.at.x + out.x * lobe.r * f, lobe.at.y + out.y * lobe.h * f, lobe.at.z + out.z * lobe.r * f);
      const one = size * (0.82 + random() * 0.42);
      const depth = at.distanceTo(middle) / spread;
      const open = dim * Math.min(1.12, 0.52 + 0.36 * depth + 0.22 * f) * (0.82 + 0.2 * Math.min(1, Math.max(0, (at.y - clear) / (height - clear) + 0.25)));
      const light = (p: THREE.Vector3) => {
        const n = new THREE.Vector3((p.x - lobe.at.x) / lobe.r, (p.y - lobe.at.y) / lobe.h, (p.z - lobe.at.z) / lobe.r).multiplyScalar(0.85)
          .addScaledVector(p.clone().sub(middle), 0.7 / spread);
        n.y += 0.28;
        return n.normalize();
      };
      if (rows === TWIG) {
        // Long pendulous lanceolate clusters hanging outward & downward
        out.set(out.x * 0.58 + (random() - 0.5) * 0.45, -0.56 - random() * 0.38, out.z * 0.58 + (random() - 0.5) * 0.45).normalize();
        face.set(Math.cos(a) + (random() - 0.5) * 0.9, 0.25 + random() * 0.45, Math.sin(a) + (random() - 0.5) * 0.9).normalize();
        at.y += one * 0.28;
        at.addScaledVector(out, -one * 0.25);
      } else {
        face.copy(out).add(new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5)).normalize();
        out.set((random() - 0.5) * 0.4, -0.9, (random() - 0.5) * 0.4);
        out.addScaledVector(face, -out.dot(face));
        if (out.lengthSq() < 1e-4) out.set(0, -1, 0);
        out.normalize();
        at.addScaledVector(out, -one * 0.5);
      }
      card(sheet, at, out, face, one, rows === TWIG ? HANGING : CLUMP, light, [lobe.phase, 0.75 + 0.6 * f, open, i % lobes.length], random() < 0.5, sheet !== leaves, 0, rows === TWIG ? 0.62 : 0.78, 0.24);
    }
  };

  const leaves = new Sheet(), leavesMid = new Sheet(), leavesLight = new Sheet(), leavesFar = new Sheet();
  const wide = lobes[0].r;
  foliage(leaves, 400, 1.18, TWIG, 0.4, 1, 1.08);
  foliage(leaves, 54, wide * 1.05, CLUMP, 0, 0.45, 0.72);
  foliage(leavesLight, 42, wide * 1.5, CLUMP, 0.18, 0.68, 1.04);
  foliage(leavesLight, 52, wide * 1.4, TWIG, 0.5, 1, 1.06);
  foliage(leavesFar, 16, wide * 2.55, CLUMP, 0, 0.34, 1.4);
  foliage(leavesMid, 185, 1.55, TWIG, 0.4, 1, 1.08);
  foliage(leavesMid, 42, wide * 1.1, CLUMP, 0, 0.48, 0.78);
  return {
    height, spread,
    bark: bark.build(), leaves: leaves.build(),
    barkMid: barkMid.build(), leavesMid: leavesMid.build(), barkLight: barkLight.build(), leavesLight: leavesLight.build(), leavesFar: leavesFar.build(),
    limbs: lobes.map((l) => ({ from: l.from, to: l.at, r: l.thick, spread: l.r, twigs: l.twigs })),
    trunk: { path: trunkPath, r0: trunkR, r1: trunkR * 0.22 },
  };
}

/**
 * Iberian Gorse / Mountain Heath (Ulex europaeus — Tojo & Urze):
 * low, sprawling, gnarled rocky-hillside scrub cushion for mountain slopes and road embankments.
 */
function gorse(): TreeShape {
  const random = randomFrom(131);
  const [height, spread, trunkR, top] = [1.5, 1.45, 0.042, 0.28];
  const wood: Limb[] = [];
  const lobes: { at: THREE.Vector3; from: THREE.Vector3; r: number; h: number; phase: number; thick: number; twigs: [THREE.Vector3, THREE.Vector3][] }[] = [];
  const middle = new THREE.Vector3(0, 0.58, 0);

  const lean = random() * 6.3;
  const stem = (y: number) => new THREE.Vector3(Math.cos(lean) * 0.06 * Math.max(0, y), y, Math.sin(lean) * 0.06 * Math.max(0, y));
  // Extends slightly below y = 0 so shrubs seat firmly on steep granite mountain banks
  const trunkPath = [-0.25, -0.06, 0.06, 0.17, top].map(stem);
  wood.push({ path: trunkPath, r0: trunkR, r1: trunkR * 0.42, phase: 0, flex: [0, 0.06], level: 0, part: TRUNK });

  const LIMBS = 9;
  for (let i = 0; i < LIMBS; i++) {
    const outer = i < 6;
    const t = i / (LIMBS - 1);
    const a = i * 2.39996 + (random() - 0.5) * 0.65;
    const from = stem(outer ? 0.02 + random() * 0.14 : 0.14 + random() * 0.14);
    const reach = outer ? spread * (0.46 + random() * 0.34) : spread * (0.18 + random() * 0.3);
    const r = outer ? 0.46 + random() * 0.2 : 0.42 + random() * 0.16;
    const h = r * (outer ? 0.66 : 0.72);
    const end = new THREE.Vector3(
      Math.cos(a) * reach,
      outer ? 0.34 + random() * 0.48 : 0.94 + random() * 0.28,
      Math.sin(a) * reach,
    );
    const phase = random();
    // Crooked sprawling woody runners hugging rocky ground
    const path = [0, 0.36, 0.72, 1].map((s) => from.clone().lerp(end, s).add(new THREE.Vector3((random() - 0.5) * 0.08 * s, Math.sin(s * Math.PI) * (outer ? -0.06 : 0.08), (random() - 0.5) * 0.08 * s)));
    const r0 = trunkR * (0.62 - 0.24 * t);
    wood.push({ path, r0, r1: 0.008, phase, flex: [0.08, 0.45], level: 1, part: i });
    const twigs: [THREE.Vector3, THREE.Vector3][] = [];
    lobes.push({ at: end, from, r, h, phase, thick: r0, twigs });
    for (let k = 0; k < 2; k++) {
      const start = path[1].clone().lerp(path[3], 0.35 + 0.35 * k);
      const tip = end.clone().add(new THREE.Vector3((random() - 0.5) * r * 1.2, (random() * 0.7 - 0.2) * h, (random() - 0.5) * r * 1.2));
      twigs.push([start, tip]);
      wood.push({ path: [start, start.clone().lerp(tip, 0.5).add(new THREE.Vector3(0, 0.06, 0)), tip], r0: r0 * 0.45, r1: 0.006, phase, flex: [0.25, 0.65], level: 2, part: i });
    }
  }

  const bark = new Sheet(), barkMid = new Sheet(), barkLight = new Sheet();
  const woodyShade = (t: number) => 0.6 + 0.24 * t;
  for (const limb of wood) {
    tube(bark, limb, limb.level === 0 ? 6 : limb.level === 1 ? 4 : 3, 0, woodyShade);
    limbMid(barkMid, limb, 0, woodyShade);
    if (limb.level < 2) tube(barkLight, { ...limb, path: limb.path.filter((_, i, all) => i === 0 || i === all.length - 1) }, limb.level ? 3 : 4, 0, woodyShade, limb.level > 0);
  }

  const foliage = (sheet: Sheet, count: number, size: number, rows: number[], from: number, to: number, dim: number) => {
    const out = new THREE.Vector3(), face = new THREE.Vector3(), at = new THREE.Vector3(), turn = random() * 6;
    for (let i = 0; i < count; i++) {
      const lobe = lobes[i % lobes.length];
      const k = Math.floor(i / lobes.length), all = Math.ceil(count / lobes.length);
      const y = 1 - (1.8 * (k + 0.25 + random() * 0.45)) / all;
      const a = k * 2.39996 + turn + lobe.phase * 9;
      const flat = Math.sqrt(Math.max(0, 1 - y * y));
      out.set(Math.cos(a) * flat, y, Math.sin(a) * flat);
      const f = from + (to - from) * Math.sqrt(random());
      at.set(lobe.at.x + out.x * lobe.r * f, Math.max(-0.08, lobe.at.y + out.y * lobe.h * f), lobe.at.z + out.z * lobe.r * f);
      const one = size * (0.8 + random() * 0.44);
      const depth = at.distanceTo(middle) / spread;
      const open = dim * Math.min(1.16, 0.4 + 0.42 * depth + 0.24 * f) * (0.72 + 0.36 * Math.min(1, Math.max(0, at.y / height)));
      const light = (p: THREE.Vector3) => {
        const n = new THREE.Vector3((p.x - lobe.at.x) / lobe.r, (p.y - lobe.at.y) / lobe.h, (p.z - lobe.at.z) / lobe.r).multiplyScalar(0.8)
          .addScaledVector(p.clone().sub(middle), 0.75 / spread);
        n.y += 0.4;
        return n.normalize();
      };
      if (rows === TWIG) {
        out.y = out.y * 0.55 + 0.2 + random() * 0.35;
        out.x += (random() - 0.5) * 0.7;
        out.z += (random() - 0.5) * 0.7;
        out.normalize();
        face.set(random() - 0.5, 0.45 + random() * 0.7, random() - 0.5).normalize();
        at.addScaledVector(out, -one * 0.5);
      } else {
        face.copy(out).add(new THREE.Vector3(random() - 0.5, 0.3 + random() * 0.5, random() - 0.5)).normalize();
        out.set(random() - 0.5, random() - 0.5, random() - 0.5);
        out.addScaledVector(face, -out.dot(face));
        if (out.lengthSq() < 1e-4) out.set(1, 0, 0);
        out.normalize();
        at.addScaledVector(out, -one * 0.5);
      }
      card(sheet, at, out, face, one, rows, light, [lobe.phase, 0.38 + 0.35 * f, open, i % lobes.length], random() < 0.5, sheet !== leaves, 0, rows === TWIG ? 0.84 : 1.05, 0.08);
    }
  };

  const leaves = new Sheet(), leavesMid = new Sheet(), leavesLight = new Sheet(), leavesFar = new Sheet();
  foliage(leaves, 210, 0.44, TWIG, 0.38, 1, 1.08);
  foliage(leaves, 34, 0.68, CLUMP, 0, 0.48, 0.64);
  foliage(leavesLight, 28, 0.76, CLUMP, 0.15, 0.65, 0.94);
  foliage(leavesLight, 24, 0.56, TWIG, 0.52, 1, 1.04);
  foliage(leavesFar, 10, 1.25, CLUMP, 0, 0.3, 1.2);
  foliage(leavesMid, 96, 0.6, TWIG, 0.38, 1, 1.08);
  foliage(leavesMid, 24, 0.72, CLUMP, 0, 0.5, 0.7);
  return {
    height, spread,
    bark: bark.build(), leaves: leaves.build(),
    barkMid: barkMid.build(), leavesMid: leavesMid.build(), barkLight: barkLight.build(), leavesLight: leavesLight.build(), leavesFar: leavesFar.build(),
    limbs: lobes.map((l) => ({ from: l.from, to: l.at, r: l.thick, spread: l.r, twigs: l.twigs })),
    trunk: { path: trunkPath, r0: trunkR, r1: trunkR * 0.42 },
  };
}

/**
 * Norway spruce (Picea abies), the tree of the Ardennes: one straight stem to the very tip, whorls of boughs from near
 * the ground up. The old ones low down hang and turn up at their ends, the young ones at the top reach for the sky,
 * and side sprays droop from them like curtains.
 */
function spruce(): TreeShape {
  const random = randomFrom(151);
  const [height, spread, low, trunkR, top] = [18, 3.3, 1.3, 0.22, 17.5];
  const lean = random() * 6.3;
  const stem = (y: number) => new THREE.Vector3(Math.cos(lean + y * 0.3), 0, Math.sin(lean + y * 0.3)).multiplyScalar(0.007 * Math.max(0, y)).setY(y);
  const trunk: Limb = { path: Array.from({ length: 11 }, (_, i) => stem(i ? (top * i) / 10 : -0.35)), r0: trunkR, r1: 0.014, phase: STIFF, flex: [0, 0.1], level: 0, part: TRUNK };

  // What breaks off is a fifth of the height and a third of the way round
  const [TIERS, SIDES] = [5, 3];
  interface Bough extends Limb { a: number; u: number; long: number; out: THREE.Vector3 }
  const boughs: Bough[] = [];
  for (let y = low, whorl = 0; y < height - 0.75; whorl++) {
    const u = (y - low) / (height - low);
    const count = u > 0.86 ? 4 : 5;
    for (let k = 0; k < count; k++) {
      const a = whorl * 0.72 + (k / count) * Math.PI * 2 + (random() - 0.5) * 0.4;
      const long = (0.24 + (spread - 0.24) * (1 - u) ** 0.88 * Math.min(1, 0.84 + u * 1.6)) * (0.84 + random() * 0.26);
      const from = stem(y + (random() - 0.5) * 0.3);
      // Steep at the top, level half way down, hanging below
      const rise = 0.78 * u ** 1.4 - 0.36 * (1 - u) + (random() - 0.5) * 0.12;
      const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const path = [0, 0.4, 0.75, 1].map((s) => from.clone().addScaledVector(out, long * s).setY(from.y + long * (rise * s - 0.2 * Math.sin(s * Math.PI) * (1 - u) + 0.12 * s * s)));
      const part = Math.min(TIERS - 1, Math.floor(u * TIERS)) * SIDES + Math.floor((((a / (Math.PI * 2)) % 1) + 1) % 1 * SIDES);
      boughs.push({ path, r0: 0.014 + 0.011 * long, r1: 0.005, phase: STIFF + random(), flex: [0.03, 0.16 + 0.12 * long], level: 1, part, a, u, long, out });
    }
    y += 0.92 - 0.42 * u;
  }

  const [bark, barkMid, barkLight, leaves, leavesMid, leavesLight, leavesFar] = Array.from({ length: 7 }, () => new Sheet());
  const trunkShade = (t: number, a: number) => (0.8 - 0.25 * t) * (1 + 0.06 * Math.sin(a * 3 + t * 11));
  tube(bark, trunk, 10, 0.5, trunkShade);
  tube(barkMid, { ...trunk, path: trunk.path.filter((_, i) => i % 2 === 0) }, 8, 0.48, trunkShade);
  tube(barkLight, { ...trunk, path: trunk.path.filter((_, i) => i % 2 === 0) }, 6, 0.46, trunkShade);
  for (const b of boughs) tube(bark, { ...b, path: [b.path[0], b.path[2], b.path[3]] }, 3, 0, (t) => 0.5 + 0.2 * t, true);

  const DOWN = new THREE.Vector3(0, -1, 0);
  /** Lit as the cone it is part of, and each bough from above */
  const light = (b: Bough) => (p: THREE.Vector3) => {
    const f = Math.min(1, Math.hypot(p.x, p.z) / b.long);
    return new THREE.Vector3(p.x, 0, p.z).normalize().multiplyScalar(0.35 + 0.55 * f).setY(0.62 + 0.3 * b.u).normalize();
  };
  /** Little light finds its way in to the stem, and less the more boughs there are above */
  const open = (b: Bough, f: number) => (0.36 + 0.68 * Math.min(1, f) ** 1.2) * (0.8 + 0.26 * b.u);
  const along = (b: Bough, f: number) => {
    const i = f < 0.4 ? 0 : f < 0.75 ? 1 : 2, [f0, f1] = [[0, 0.4], [0.4, 0.75], [0.75, 1]][i];
    return b.path[i].clone().lerp(b.path[i + 1], (f - f0) / (f1 - f0));
  };
  const face = new THREE.Vector3(), out = new THREE.Vector3();
  boughs.forEach((b, i) => {
    const across = new THREE.Vector3(-b.out.z, 0, b.out.x);
    const [foot, tip] = [b.path[0], b.path[3]];
    const way = tip.clone().sub(foot).normalize();
    const lit = light(b);
    // Close by: sprays to both sides, one over the other, and one at the end
    const pairs = Math.max(1, Math.round(b.long / 0.62));
    for (let k = 0; k < pairs; k++) for (const side of [-1, 1]) {
      const f = 0.16 + (0.72 * (k + 0.25 + random() * 0.5)) / pairs;
      const size = Math.min(1.25, (0.24 + b.long * 0.42) * (1.15 - 0.5 * f)) * (0.88 + random() * 0.26);
      out.copy(way).multiplyScalar(0.62).addScaledVector(across, side * 0.8).addScaledVector(DOWN, (0.5 - 0.42 * b.u) * (0.7 + random() * 0.6)).normalize();
      face.set((random() - 0.5) * 0.4, 1, (random() - 0.5) * 0.4).addScaledVector(across, side * 0.35).addScaledVector(b.out, 0.3).normalize();
      card(leaves, along(b, f), out, face, size, TWIG, lit, [b.phase, b.flex[1] * (0.6 + f), open(b, f + 0.12), b.part], random() < 0.5, false, 0, 0.86, 0.2 * (1 - b.u));
    }
    const end = Math.min(1.1, 0.3 + b.long * 0.34);
    out.copy(way).addScaledVector(DOWN, -0.1).normalize();
    face.set(b.out.x * -0.2, 1, b.out.z * -0.2).normalize();
    card(leaves, along(b, 0.8).addScaledVector(out, -end * 0.2), out, face, end, TWIG, lit, [b.phase, b.flex[1] * 1.3, open(b, 1), b.part], i % 2 > 0, false, 0, 0.8, 0.1);
    // The mass of it hangs down on both sides like a roof. This is all there is of a bough further off.
    const roof = (sheet: Sheet, size: number, wide: number, dim: number, sides: number[]) => {
      for (const side of sides) {
        out.copy(way).addScaledVector(DOWN, 0.16 * (1 - b.u)).normalize();
        face.copy(across).multiplyScalar(side * 0.85).addScaledVector(b.out, 0.25).setY(0.62).normalize();
        const at = foot.clone().addScaledVector(b.out, b.long * 0.04).addScaledVector(across, side * size * wide * 0.2).addScaledVector(DOWN, size * wide * 0.16);
        card(sheet, at, out, face, size, CLUMP, lit, [b.phase, b.flex[1], open(b, 0.55) * dim, b.part], random() < 0.5, true, 0, wide);
      }
    };
    roof(leaves, b.long * 0.84, Math.min(1.5, 0.72 + 0.2 / b.long), 0.72, [i % 2 ? 1 : -1]);
    roof(leavesMid, b.long * 0.86, Math.min(1.5, 0.72 + 0.2 / b.long), 0.86, [i % 2 ? 1 : -1]);
    roof(leavesLight, b.long * 0.92, Math.min(1.5, 0.7 + 0.2 / b.long), 1.06, [i % 2 ? 1 : -1]);
    // A single spray beyond it keeps the outline ragged
    const past = 0.35 + b.long * 0.62;
    out.copy(way).addScaledVector(DOWN, 0.12 * (1 - b.u)).normalize();
    face.copy(across).multiplyScalar(i % 2 ? -0.75 : 0.75).setY(0.7).normalize();
    // Half way: one large spray to each side, and the end
    for (const side of [-1, 1]) {
      const size = Math.min(1.5, 0.4 + b.long * 0.5), f = side > 0 ? 0.42 : 0.6;
      const turned = way.clone().multiplyScalar(0.72).addScaledVector(across, side * 0.7).addScaledVector(DOWN, 0.42 - 0.34 * b.u).normalize();
      card(leavesMid, along(b, f), turned, new THREE.Vector3(0, 1, 0).addScaledVector(across, side * 0.4).addScaledVector(b.out, 0.3).normalize(), size, TWIG, lit, [b.phase, b.flex[1], open(b, f + 0.12), b.part], (i + side) % 4 > 1, true, 0, 0.95, 0.18 * (1 - b.u));
    }
    card(leavesMid, along(b, 0.86).addScaledVector(out, -past * 0.62), out, face, past, TWIG, lit, [b.phase, b.flex[1], open(b, 0.95) * 1.06, b.part], i % 4 > 1, true, 0, 0.95, 0.12);
    card(leavesLight, along(b, 0.86).addScaledVector(out, -past * 0.62), out, face, past, TWIG, lit, [b.phase, b.flex[1], open(b, 0.95) * 1.06, b.part], i % 4 > 1, true, 0, 1.05, 0.12);
  });
  // The leader, with the few sprays round it
  const crown: Bough = { ...boughs[boughs.length - 1], long: 0.4, u: 1 };
  for (const [sheet, count] of [[leaves, 5], [leavesMid, 3], [leavesLight, 2]] as const) for (let k = 0; k < count; k++) {
    const a = k * (sheet === leaves ? 1.256 : 1.571);
    out.set(Math.cos(a) * (k ? 0.16 : 0), 1, Math.sin(a) * (k ? 0.16 : 0)).normalize();
    card(sheet, stem(height - 1.15 - (k % 2) * 0.3), out, face.set(-Math.sin(a), 0.1, Math.cos(a)), 1.2, TWIG, light(crown), [STIFF + 0.5, 0.2, 1, TRUNK], k % 2 > 0, true, 0, 0.34, 0);
  }
  // On the horizon: skirts hung on the stem, narrower towards the top, so that it stays a cone however few are drawn
  const [LEVELS, SKIRTS] = [11, 34];
  for (let i = 0; i < SKIRTS; i++) {
    const level = i % LEVELS, u = level / LEVELS, a = Math.floor(i / 3) * 1.047 + (i % 3) * 2.094;
    const deep = ((height - low) / LEVELS) * (1.6 + random() * 0.5);
    const at = stem(Math.min(height, low + (u + 1 / LEVELS) * (height - low) + deep * 0.42));
    const wide = (1.8 + random() * 0.65) * (0.2 + (spread - 0.2) * (1 - u) ** 0.88);
    card(leavesFar, at, DOWN, face.set(Math.cos(a), 0.2, Math.sin(a)).normalize(), deep, CLUMP, (p) => new THREE.Vector3(p.x, 0, p.z).multiplyScalar(0.9 / wide).setY(0.4).normalize(), [STIFF + random(), 0.1, 0.5 + 0.3 * u, 0], i % 2 > 0, true, 0, wide / deep);
  }

  // One bough of each group carries the rest. The lowest are whips that bend out of a car's way.
  const limbs: TreeShape['limbs'] = Array.from({ length: TIERS * SIDES }, (_, part) => {
    const own = boughs.filter((b) => b.part === part && b.path[0].y > 2.6).sort((a, b) => b.long - a.long);
    const [main, ...rest] = own;
    return { from: main.path[0], to: main.path[3], r: main.r0 * 1.35, spread: 0.35 + main.long * 0.42, twigs: rest.slice(0, 3).map((b) => [b.path[0], b.path[3]] as [THREE.Vector3, THREE.Vector3]) };
  });
  return {
    height, spread,
    bark: bark.build(), leaves: leaves.build(),
    barkMid: barkMid.build(), leavesMid: leavesMid.build(), barkLight: barkLight.build(), leavesLight: leavesLight.build(), leavesFar: leavesFar.build(),
    limbs, trunk: { path: trunk.path, r0: trunk.r0, r1: trunk.r1 },
  };
}

export const treeShapes = () => [...PLANS.map(grow), palm(), pine(), eucalyptus(), gorse(), spruce()];

/** Anything thinner than this would slip through between the points at which the body of a car feels what it touches, m */
export const SLENDER = 0.12;

/** Trunk radius at chest height, m */
export const trunkRadius = (height: number, kind: boolean | TreeSpecies = false) => {
  if (kind === true || kind === 'palm') return 0.11 + 0.004 * height;
  if (kind === 'pine') return Math.min(0.03 + 0.0135 * height, 0.38);
  if (kind === 'eucalyptus') return Math.min(0.025 + 0.0115 * height, 0.34);
  if (kind === 'spruce') return Math.min(0.03 + 0.0115 * height, 0.36);
  if (kind === 'gorse') return Math.min(0.015 + 0.01 * height, 0.06);
  return Math.min(0.02 + 0.014 * height, 0.42);
};

/**
 * Sideways force that brings a tree down, N. Sound green wood gives way at about 80 MPa, and a bumper
 * pushes half a metre above the ground: it takes a real crash to snap a garden tree, and an old plane never does.
 */
export const treeStrength = (height: number, kind: boolean | TreeSpecies = false) => {
  const wood = kind === 'pine' ? 0.85 : kind === 'eucalyptus' ? 1.12 : kind === 'spruce' ? 0.82 : 1;
  return 125e6 * wood * trunkRadius(height, kind) ** 3;
};
