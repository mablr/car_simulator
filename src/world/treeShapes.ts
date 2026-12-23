import * as THREE from 'three';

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
export const TALL = 0, SMALL = 1, SHRUB = 2, PALM = 3;
/** Number of the trunk among the parts of a tree; limbs come before it */
export const TRUNK = 15;
/** Columns of the picture with the foliage */
const COLUMN = 0.2;

/** Rows of the picture with the foliage: a twig above, a clump below */
const TWIG = [0.5, 1], CLUMP = [0, 0.5];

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
function tube(sheet: Sheet, { path, r0, r1, phase, flex, part }: Limb, sides: number, flare = 0) {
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
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      // Buttresses where the trunk meets the ground
      const r = (r0 + (r1 - r0) * t) * (1 + flare * Math.max(0, 1 - run / (r0 * 5)) ** 2 * (0.75 + 0.45 * Math.sin(a * 5 + 1)));
      n.copy(side).multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
      sheet.add(p.copy(at).addScaledVector(n, r), n, (k / sides) * round, run, [phase, flex[0] + (flex[1] - flex[0]) * t, 1 - 0.35 * Math.min(1, flex[0] * 3), part]);
    }
    if (before >= 0) for (let k = 0; k < sides; k++) sheet.index.push(before + k, first + k + 1, first + k, before + k, before + k + 1, first + k + 1);
    before = first;
  });
}

/** A leafy card: `out` points from its stalk to its tip, `face` is where it looks */
function card(sheet: Sheet, at: THREE.Vector3, out: THREE.Vector3, face: THREE.Vector3, size: number, rows: number[], light: (p: THREE.Vector3) => THREE.Vector3, sway: number[], flip: boolean) {
  const across = new THREE.Vector3().crossVectors(out, face).normalize();
  const p = new THREE.Vector3();
  const o = sheet.position.length / 3;
  // A twig folds along its middle and hangs at the tip; a clump stays a plain card
  const folded = rows === TWIG;
  for (const [u, v] of folded ? [[-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] : [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
    p.copy(at).addScaledVector(across, (u * size) / 2).addScaledVector(out, v * size);
    if (folded) p.addScaledVector(face, (0.2 * (1 - Math.abs(u)) - 0.12) * size).setY(p.y - v * size * 0.16);
    const x = (flip ? -u : u) * 0.5 + 0.5;
    sheet.add(p, light(p), 0.002 + x * (COLUMN - 0.004), rows[0] + 0.002 + v * (rows[1] - rows[0] - 0.004), [sway[0], sway[1] * (0.7 + 0.5 * v), sway[2], sway[3]]);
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

  const bark = new Sheet(), barkLight = new Sheet();
  for (const limb of wood) {
    tube(bark, limb, limb.level === 0 ? 10 : limb.level === 1 ? 6 : 3, limb.level === 0 && !shrub ? 0.5 : 0);
    if (limb.level < 2) tube(barkLight, { ...limb, path: limb.path.filter((_, i, all) => limb.level ? i % 3 === 0 : i % 2 === 0 || i === all.length - 1) }, limb.level ? 3 : 6, limb.level || shrub ? 0 : 0.5);
  }

  const foliage = (sheet: Sheet, count: number, size: number, rows: number[], from: number, to: number, dim: number) => {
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
      card(sheet, at, out, face, one, rows, light, [lobe.phase, 0.6 + 0.5 * f, open, i % lobes.length], random() < 0.5);
    }
  };
  const leaves = new Sheet(), leavesLight = new Sheet(), leavesFar = new Sheet();
  const wide = lobes[0].r;
  foliage(leaves, plan.twigs, twig, TWIG, 0.45, 1, 1.06);
  foliage(leaves, Math.round(plan.clumps * 0.8), wide * 1.15, CLUMP, 0, 0.42, 0.66);
  foliage(leavesLight, Math.round(plan.clumps * 0.8), wide * 1.2, CLUMP, 0.2, 0.68, 0.94);
  foliage(leavesLight, Math.round(plan.clumps * 0.9), wide * 0.95, TWIG, 0.55, 1, 1.04);
  foliage(leavesFar, lobes.length + 3, wide * 2.35, CLUMP, 0, 0.35, 1);
  return { height, spread, bark: bark.build(), leaves: leaves.build(), barkLight: barkLight.build(), leavesLight: leavesLight.build(), leavesFar: leavesFar.build(), limbs: lobes.map((l) => ({ from: l.from, to: l.at, r: l.thick, spread: l.r, twigs: l.twigs })), trunk: { path: wood[0].path, r0: trunk, r1: trunk * 0.3 } };
}

/** A coconut palm: one bowed stem, and a head of fronds from upright young ones to old ones hanging down */
function palm(): TreeShape {
  const random = randomFrom(67);
  const [height, spread, top] = [11, 3.4, 9.1];
  const stem = (y: number) => new THREE.Vector3(1.5 * Math.max(0, y / top) ** 1.7, y, 0.25 * Math.sin((y / top) * 2.4));
  const trunk = { path: Array.from({ length: 12 }, (_, i) => stem(i ? (top * i) / 11 : -0.35)), r0: 0.17, r1: 0.105, phase: 0, flex: [0, 0.05] as [number, number], level: 0, part: TRUNK };
  const [bark, barkLight, leaves, leavesLight, leavesFar] = Array.from({ length: 5 }, () => new Sheet());
  tube(bark, trunk, 10, 0.55);
  tube(barkLight, { ...trunk, path: trunk.path.filter((_, i) => i % 3 === 0 || i === 11) }, 5, 0.4);
  const head = stem(top);
  // The green shaft the fronds spring from, and the nuts below
  tube(bark, { path: [head.clone(), head.clone().add(new THREE.Vector3(0.06, 0.5, 0)), head.clone().add(new THREE.Vector3(0.08, 0.95, 0))], r0: 0.16, r1: 0.04, phase: 0, flex: [0.02, 0.05], level: 1, part: TRUNK }, 7);
  for (let i = 0; i < 7; i++) {
    const at = head.clone().add(new THREE.Vector3(Math.cos(i * 2.4) * 0.24, 0.02 - (i % 3) * 0.13, Math.sin(i * 2.4) * 0.24));
    tube(bark, { path: [-0.13, -0.07, 0.05, 0.12].map((y) => at.clone().add(new THREE.Vector3(0, y, 0))), r0: 0.03, r1: 0.03, phase: 0, flex: [0.02, 0.02], level: 2, part: TRUNK }, 5);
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
    const phase = random(), part = i % GROUPS;
    const lay = (sheet: Sheet, steps: number, wide: number, row: number[], dim: number) => {
      const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), across = new THREE.Vector3(-out.z, 0, out.x);
      const at = crown.clone(), p = new THREE.Vector3(), n = new THREE.Vector3();
      const first = sheet.position.length / 3;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const pitch = rise - droop * t ** 1.3 * 1.25;
        if (s) at.addScaledVector(out, (Math.cos(pitch) * long) / steps).setY(at.y + (Math.sin(pitch) * long) / steps);
        n.copy(out).multiplyScalar(-Math.sin(pitch)).setY(Math.cos(pitch));
        // Leaflets hang to both sides of the rib
        for (const u of [-1, 0, 1]) {
          p.copy(at).addScaledVector(across, u * wide).addScaledVector(n, u ? -wide * (0.25 + 0.55 * age) : 0);
          const normal = n.clone().addScaledVector(across, u * 0.55).setY(n.y + 0.3).normalize();
          sheet.add(p, normal, 0.002 + (u * 0.5 + 0.5) * (COLUMN - 0.004), row[0] + 0.004 + t * 0.492, [phase, 0.25 + 1.5 * t * t, dim * (1 - 0.3 * age) * (0.72 + 0.28 * t), part]);
        }
        if (s) for (const k of [0, 1]) { const o = first + s * 3 + k; sheet.index.push(o - 3, o - 2, o + 1, o - 3, o + 1, o); }
      }
      return at;
    };
    const tip = lay(leaves, 7, 0.62, age > 0.8 ? CLUMP : TWIG, 1.08);
    if (i % 2 === 0) lay(leavesLight, 4, 0.78, TWIG, 1.05);
    if (i % 3 === 0) lay(leavesFar, 2, 0.95, TWIG, 1);
    if (i < GROUPS) limbs.push({ from: crown.clone(), to: crown.clone().lerp(tip, 0.7), r: 0.03, spread: 0.7, twigs: [] });
    else limbs[part].twigs.push([crown.clone(), crown.clone().lerp(tip, 0.7)]);
  }
  return { height, spread, bark: bark.build(), leaves: leaves.build(), barkLight: barkLight.build(), leavesLight: leavesLight.build(), leavesFar: leavesFar.build(), limbs, trunk: { path: trunk.path, r0: trunk.r0, r1: trunk.r1 } };
}

export const treeShapes = () => [...PLANS.map(grow), palm()];

/** Trunk radius at chest height, m */
export const trunkRadius = (height: number, palm = false) => (palm ? 0.11 + 0.004 * height : Math.min(0.02 + 0.014 * height, 0.42));

/**
 * Sideways force that brings a tree down, N. Sound green wood gives way at about 80 MPa, and a bumper
 * pushes half a metre above the ground: it takes a real crash to snap a garden tree, and an old plane never does.
 */
export const treeStrength = (height: number, palm = false) => 125e6 * trunkRadius(height, palm) ** 3;
