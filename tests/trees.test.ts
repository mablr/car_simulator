import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { type Planted, type TreeBiome, Trees } from '../src/world/trees';
import { EUCALYPTUS, GORSE, PALM, PINE, SHRUB, SMALL, TALL, TRUNK, type TreeSpecies, treeShapes, treeStrength, trunkRadius } from '../src/world/treeShapes';

// No canvas in node, and nothing here looks at the pictures
vi.mock('../src/render/texture', async (original) => ({ ...(await original<object>()), drawn: () => new THREE.Texture() }));

const idle = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

/** Is there a trunk or a branch in the cabin? */
function woodInside(car: Vehicle, trees: Trees) {
  const back = car.orientation.clone().conjugate(), p = new THREE.Vector3();
  for (const { body } of [...(trees as any).down, ...(trees as any).torn]) for (const s of body.sticks) {
    if (s.limb?.torn) continue;
    const n = Math.ceil(s.A.distanceTo(s.B) / 0.1);
    for (let k = 0; k <= n; k++) {
      p.copy(s.A).lerp(s.B, k / n).sub(car.position).applyQuaternion(back);
      if (Math.abs(p.x) < 0.5 && Math.abs(p.z) < 0.6 && p.y > -0.12 && p.y < 0.38) return true;
    }
  }
  return false;
}

/** Drive into a tree ten metres ahead and see what becomes of it */
function hit(height: number, kmh: number, { soil = false, palm = false, x = 0, species, biome = 'default' }: { soil?: boolean; palm?: boolean; x?: number; species?: TreeSpecies; biome?: TreeBiome } = {}) {
  const kind: boolean | TreeSpecies = species ?? palm;
  const obstacle = new Obstacle({ kind: 'cylinder', radius: trunkRadius(height, kind), half: 2 }, new THREE.Vector3(x, 2, 10), { breakForce: treeStrength(height, kind) });
  const set = new ObstacleSet([obstacle]);
  const planted: Planted[] = [{ x, z: 10, y: 0, height, obstacle, soil, palm, species }, { x: x + 30, z: 10, y: 0, height: 2, soil }];
  const trees = new Trees(planted, set, () => 0, 5, biome);
  const car = new Vehicle(ALPINE_A110, FLAT, set);
  car.velocity.set(0, 0, kmh / 3.6);
  for (let i = 0; i < 4; i++) (car as any).wheelSpeeds[i] = kmh / 3.6 / 0.33;
  car.drivetrain.gear = car.drivetrain.targetGear = 0;
  let sway = 0;
  let thuds = 0;
  let inside = 0;
  let highest = 0;
  for (let i = 0; i < 480; i++) {
    car.update(idle, 1 / 60);
    trees.update(car.position, car.velocity, 1 / 60);
    const shake = (trees as any).trees[0].shake;
    if (shake) sway = Math.max(sway, Math.hypot(shake.x, shake.z));
    if (woodInside(car, trees)) inside++;
    const tree = (trees as any).down[0];
    if (tree) highest = Math.max(highest, tree.body.sticks[0].A.y);
    if (trees.thud) { thuds++; trees.thud = 0; }
  }
  return { trees, set, car, obstacle, sway, thuds, inside, highest, felled: (trees as any).down[0] };
}

/** The same at another spot, as some have weaker roots than others */
const hitAt = (n: number) => hit(12, 130, { soil: true, x: n * 0.01 });

describe('trees', () => {
  it('have light geometry, and the same outline near and far', () => {
    for (const s of treeShapes()) {
      const count = (g: THREE.BufferGeometry) => g.index!.count / 3;
      expect(count(s.bark) + count(s.leaves)).toBeLessThan(4600);
      expect(count(s.barkLight) + count(s.leavesLight)).toBeLessThan(560);
      expect(count(s.leavesFar)).toBeLessThan(70);
      for (const g of [s.bark, s.leaves, s.leavesLight, s.leavesFar]) {
        for (const a of Object.values(g.attributes)) expect(Array.from(a.array).every(Number.isFinite)).toBe(true);
      }
      const top = (g: THREE.BufferGeometry) => g.boundingBox!.max.y;
      expect(Math.abs(top(s.leaves) - top(s.leavesLight))).toBeLessThan(s.height * 0.14);
      expect(top(s.leaves)).toBeGreaterThan(s.height * 0.78);
    }
  });

  it('shudder and stay when hit at town speed, then come to rest', () => {
    const r = hit(12, 35);
    expect(r.obstacle.broken).toBeNull();
    expect(r.sway).toBeGreaterThan(0.03);
    expect(r.sway).toBeLessThan(2);
    expect(r.felled).toBeUndefined();
  });

  it('snap when small and hit hard, and the car goes on', () => {
    const r = hit(7, 80);
    expect(r.obstacle.broken).not.toBeNull();
    expect(r.felled.body.awake).toBe(false);
    expect(r.felled.body.position.y).toBeLessThan(1.5);
    expect(r.car.position.z).toBeGreaterThan(12);
    expect(r.thuds).toBeGreaterThan(1);
  });

  it('stop a car when they are old and thick', () => {
    const r = hit(24, 110);
    expect(r.obstacle.broken).toBeNull();
    expect(r.car.position.z).toBeLessThan(9);
  });

  it('come down over the car, never through it', () => {
    for (const [height, kmh, palm] of [[6, 60, false], [9, 100, false], [12, 130, false], [16, 160, false], [7, 70, true], [11, 120, true]] as [number, number, boolean][]) {
      const r = hit(height, kmh, { palm, x: 0.2 });
      expect(r.felled, `${height} m at ${kmh}`).toBeDefined();
      expect(r.inside, `${height} m at ${kmh}`).toBe(0);
      expect(r.felled.body.limbs.filter((l: any) => l.torn).length).toBeGreaterThan(0);
    }
  });

  it('are pulled out by the roots without taking off', () => {
    let r = hit(12, 130, { soil: true });
    for (let x = 1; !(r.felled?.plate >= 0) && x < 20; x++) r = hitAt(x);
    expect(r.felled.plate).toBeGreaterThanOrEqual(0);
    expect(r.highest).toBeLessThan(1.6);
    const { A } = r.felled.body.sticks[0], { B } = r.felled.body.sticks[3];
    expect(Math.max(A.y, B.y)).toBeLessThan(1.5);
    expect(r.felled.body.awake).toBe(false);
    expect(r.car.velocity.z).toBeGreaterThan(-6); // it is not flung back
    expect(r.inside).toBe(0);
  });

  it('lose more limbs when the car runs into them again', () => {
    const r = hit(9, 100);
    const { body } = r.felled;
    const torn = () => body.limbs.filter((l: any) => l.torn).length;
    const before = torn();
    r.car.repair();
    r.car.reset(body.position.x - 12, body.position.z, Math.PI / 2);
    r.car.velocity.set(20, 0, 0);
    let inside = 0;
    for (let i = 0; i < 180; i++) {
      r.car.update(idle, 1 / 60);
      r.trees.update(r.car.position, r.car.velocity, 1 / 60);
      if (woodInside(r.car, r.trees)) inside++;
    }
    expect(torn()).toBeGreaterThan(before);
    expect(inside).toBe(0);
    expect(r.car.velocity.x).toBeLessThan(17);
  });

  it('stand again after a restart', () => {
    const r = hit(7, 90);
    expect(r.set.near(r.felled.body.position, 1)).toContain(r.felled.body);
    r.set.reset();
    r.trees.reset();
    expect(r.set.items).toEqual([r.obstacle]);
    expect(r.set.near(r.felled.body.position, 1)).not.toContain(r.felled.body);
    expect((r.trees as any).trees.some((t: any) => t.down)).toBe(false);
    r.trees.update(new THREE.Vector3(0, 0, 0), new THREE.Vector3(), 1 / 60);
    expect((r.trees as any).trees[0].slot).toBe(0);
  });

  it('provide all 7 species shapes with authentic proportions and valid limb bitmask indices', () => {
    const shapes = treeShapes();
    expect(shapes).toHaveLength(7);
    expect([TALL, SMALL, SHRUB, PALM, PINE, EUCALYPTUS, GORSE]).toEqual([0, 1, 2, 3, 4, 5, 6]);

    // Maritime Pine: tall bare trunk clear up to ~55% height, tiered umbrella crown, realistic limbs
    const sPine = shapes[PINE];
    expect(sPine.leaves.boundingBox!.min.y).toBeGreaterThan(sPine.height * 0.5);
    expect(sPine.limbs.length).toBeGreaterThanOrEqual(10);
    expect(sPine.limbs.length).toBeLessThanOrEqual(TRUNK);

    // Blue Gum Eucalyptus: slender tall crown, clear lower trunk
    const sEuc = shapes[EUCALYPTUS];
    expect(sEuc.spread / sEuc.height).toBeLessThan(0.25);
    expect(sEuc.leaves.boundingBox!.min.y).toBeGreaterThan(sEuc.height * 0.38);
    expect(sEuc.limbs.length).toBeGreaterThanOrEqual(8);
    expect(sEuc.limbs.length).toBeLessThanOrEqual(TRUNK);

    // Iberian Gorse: low wide sprawling hillside shrub
    const sGorse = shapes[GORSE];
    expect(sGorse.height).toBeLessThanOrEqual(2);
    expect(sGorse.spread / sGorse.height).toBeGreaterThan(0.8);
    expect(sGorse.leaves.boundingBox!.min.y).toBeLessThan(0.15);
    expect(sGorse.limbs.length).toBeLessThanOrEqual(TRUNK);

    // All trunk paths strictly increase in y and all part indices fit inside the 16-bit aParts mask
    for (const s of shapes) {
      for (let i = 1; i < s.trunk.path.length; i++) {
        expect(s.trunk.path[i].y).toBeGreaterThan(s.trunk.path[i - 1].y);
      }
      for (const l of s.limbs) expect(l.from.distanceTo(l.to)).toBeGreaterThan(0.05);
      for (const g of [s.bark, s.leaves, s.barkLight, s.leavesLight, s.leavesFar]) {
        const sway = g.attributes.aSway.array;
        for (let k = 3; k < sway.length; k += 4) {
          expect(sway[k]).toBeGreaterThanOrEqual(0);
          expect(sway[k]).toBeLessThanOrEqual(TRUNK);
        }
      }
    }
  });

  it('compute realistic trunk radii and breaking strengths across species', () => {
    expect(trunkRadius(12)).toBeCloseTo(trunkRadius(12, 'broadleaf'), 6);
    expect(trunkRadius(11, true)).toBeCloseTo(trunkRadius(11, 'palm'), 6);
    expect(treeStrength(12)).toBeCloseTo(treeStrength(12, 'broadleaf'), 2);
    expect(treeStrength(11, true)).toBeCloseTo(treeStrength(11, 'palm'), 2);

    // Eucalyptus is slenderer than broadleaf; pine & eucalyptus strengths scale realistically with height
    expect(trunkRadius(16, 'eucalyptus')).toBeLessThan(trunkRadius(16, 'broadleaf'));
    expect(trunkRadius(16, 'pine')).toBeGreaterThan(0.2);
    expect(trunkRadius(1.5, 'gorse')).toBeLessThan(0.05);
    expect(treeStrength(16, 'pine')).toBeGreaterThan(treeStrength(8, 'pine') * 4);
    expect(treeStrength(16, 'eucalyptus')).toBeGreaterThan(treeStrength(8, 'eucalyptus') * 4);
  });

  it('populate Portugal biome with Maritime Pine, Eucalyptus, Iberian Oak and flowering Gorse while leaving default unchanged', () => {
    const set = new ObstacleSet([]);
    const grid = (count: number, height: number, extra: Partial<Planted> = {}): Planted[] =>
      Array.from({ length: count }, (_, i) => ({
        x: (i % 20) * 37 + 13,
        z: Math.floor(i / 20) * 41 + 7,
        y: 0,
        height,
        soil: true,
        ...extra,
      }));

    // Default biome never assigns Portugal-only shapes
    const defTrees = new Trees([...grid(40, 14), ...grid(40, 7), ...grid(40, 2)], set, () => 0, 5);
    const defShapes = new Set((defTrees as any).trees.map((t: any) => t.shape));
    expect(defShapes.has(PINE)).toBe(false);
    expect(defShapes.has(EUCALYPTUS)).toBe(false);
    expect(defShapes.has(GORSE)).toBe(false);
    expect(defShapes.has(TALL)).toBe(true);
    expect(defShapes.has(SMALL)).toBe(true);
    expect(defShapes.has(SHRUB)).toBe(true);
    // Absent shapes allocate zero full/fallen InstancedMeshes
    expect((defTrees as any).full[PALM]).toBeUndefined();
    expect((defTrees as any).full[PINE]).toBeUndefined();
    expect((defTrees as any).full[EUCALYPTUS]).toBeUndefined();
    expect((defTrees as any).full[GORSE]).toBeUndefined();
    for (const cell of (defTrees as any).farCells) {
      expect(cell.far.filter(Boolean).length).toBe(1);
    }

    // Portugal < 3.4 m: 100% GORSE with golden flowering (~35%), olive-green, and bronze heather colors
    const gorseSet = new Trees(grid(200, 1.8), set, () => 0, 5.2, 'portugal');
    const gorseTrees: any[] = (gorseSet as any).trees;
    expect(gorseTrees.every((t) => t.shape === GORSE)).toBe(true);
    const golden = gorseTrees.filter((t) => t.leaf.r > t.leaf.g * 1.4 && t.leaf.b < 0.5).length;
    expect(golden / gorseTrees.length).toBeGreaterThan(0.2);
    expect(golden / gorseTrees.length).toBeLessThan(0.5);

    // Portugal >= 10 m: ~55% PINE, ~30% EUCALYPTUS, ~15% Iberian broadleaf
    const tallSet = new Trees(grid(300, 14), set, () => 0, 5.2, 'portugal');
    const tallTrees: any[] = (tallSet as any).trees;
    const tallPines = tallTrees.filter((t) => t.shape === PINE);
    const tallEucs = tallTrees.filter((t) => t.shape === EUCALYPTUS);
    const tallOaks = tallTrees.filter((t) => t.shape === TALL || t.shape === SMALL);
    expect(tallPines.length / tallTrees.length).toBeGreaterThan(0.42);
    expect(tallPines.length / tallTrees.length).toBeLessThan(0.68);
    expect(tallEucs.length / tallTrees.length).toBeGreaterThan(0.18);
    expect(tallEucs.length / tallTrees.length).toBeLessThan(0.42);
    expect(tallOaks.length / tallTrees.length).toBeGreaterThan(0.06);
    expect(tallOaks.length / tallTrees.length).toBeLessThan(0.26);
    // Warm reddish pine bark & silvery blue-green eucalyptus foliage + pale bark
    expect(tallPines[0].bark.r).toBeGreaterThan(tallPines[0].bark.b * 2);
    expect(tallEucs[0].leaf.b).toBeGreaterThan(tallEucs[0].leaf.g * 1.5);
    expect(tallEucs[0].bark.b).toBeGreaterThan(1.0);

    // Portugal 3.4..10 m: mixes young pines, eucalyptus, and olive/scrub oaks
    const medSet = new Trees(grid(200, 6.5), set, () => 0, 5.2, 'portugal');
    const medShapes = new Set((medSet as any).trees.map((t: any) => t.shape));
    expect(medShapes.has(PINE)).toBe(true);
    expect(medShapes.has(EUCALYPTUS)).toBe(true);
    expect(medShapes.has(SMALL)).toBe(true);

    // Palms and explicit species overrides are always respected in portugal biome
    const overrides = new Trees([
      { x: 0, z: 0, y: 0, height: 11, soil: true, palm: true },
      { x: 10, z: 0, y: 0, height: 11, soil: true, species: 'palm' },
      { x: 20, z: 0, y: 0, height: 14, soil: true, species: 'pine' },
      { x: 30, z: 0, y: 0, height: 14, soil: true, species: 'eucalyptus' },
      { x: 40, z: 0, y: 0, height: 1.6, soil: true, species: 'gorse' },
      { x: 50, z: 0, y: 0, height: 14, soil: true, species: 'broadleaf' },
    ], set, () => 0, 5.2, 'portugal');
    expect((overrides as any).trees.map((t: any) => t.shape)).toEqual([PALM, PALM, PINE, EUCALYPTUS, GORSE, TALL]);

    defTrees.dispose();
    gorseSet.dispose();
    tallSet.dispose();
    medSet.dispose();
    overrides.dispose();
  });

  it('fell Maritime Pine and Eucalyptus cleanly over the car and brush smoothly through Gorse', () => {
    for (const [height, kmh, species] of [
      [8, 90, 'pine'],
      [12, 135, 'pine'],
      [9, 95, 'eucalyptus'],
      [12, 135, 'eucalyptus'],
    ] as [number, number, TreeSpecies][]) {
      const r = hit(height, kmh, { species, x: 0.2, biome: 'portugal' });
      expect(r.felled, `${species} ${height} m at ${kmh}`).toBeDefined();
      expect(r.inside, `${species} ${height} m at ${kmh}`).toBe(0);
      expect(r.felled.body.limbs.filter((l: any) => l.torn).length).toBeGreaterThan(0);
      expect(r.thuds).toBeGreaterThan(0);
      r.set.reset();
      r.trees.reset();
      expect((r.trees as any).trees.some((t: any) => t.down)).toBe(false);
      r.trees.dispose();
    }

    // Brushing through an obstacle-free Gorse shrub shakes it without stopping the car
    const set = new ObstacleSet([]);
    const gorseTrees = new Trees([{ x: 0, z: 8, y: 0, height: 1.5, soil: true, species: 'gorse' }], set, () => 0, 5.2, 'portugal');
    const car = new Vehicle(ALPINE_A110, FLAT, set);
    car.velocity.set(0, 0, 14);
    let maxShake = 0;
    for (let i = 0; i < 180; i++) {
      car.update(idle, 1 / 60);
      gorseTrees.update(car.position, car.velocity, 1 / 60);
      const s = (gorseTrees as any).trees[0].shake;
      if (s) maxShake = Math.max(maxShake, Math.hypot(s.x, s.z));
    }
    expect(maxShake).toBeGreaterThan(0.05);
    expect(car.position.z).toBeGreaterThan(15);
    gorseTrees.dispose();
  });

  it('super-batch far silhouettes into 480 m cells, coarsen light to 240 m, and hide/restore far instances on fell & reset', () => {
    const planted: Planted[] = [];
    const obstacles: Obstacle[] = [];
    // Spread trees across a 900 m x 900 m area (4 x 4 = 16 squares at 240 m, 2 x 2 = 4 farCells at 480 m)
    for (let x = 20; x < 900; x += 120) {
      for (let z = 20; z < 900; z += 120) {
        const height = (x + z) % 240 === 0 ? 1.8 : 13;
        const obstacle = height >= 3.4 ? new Obstacle({ kind: 'cylinder', radius: trunkRadius(height, 'pine'), half: 2 }, new THREE.Vector3(x, 2, z), { breakForce: treeStrength(height, 'pine') }) : undefined;
        if (obstacle) obstacles.push(obstacle);
        planted.push({ x, z, y: 0, height, obstacle, soil: true });
      }
    }
    const set = new ObstacleSet(obstacles);
    const trees = new Trees(planted, set, () => 0, 5.2, 'portugal');

    expect((trees as any).squares.length).toBe(16);
    expect((trees as any).farCells.length).toBe(4);
    for (const cell of (trees as any).farCells) {
      for (const far of cell.far) {
        if (!far) continue;
        expect(far.castShadow).toBe(false);
        expect(far.frustumCulled).toBe(true);
        expect(far.boundingSphere).not.toBeNull();
        expect(far.boundingSphere.radius).toBeGreaterThan(0);
      }
    }

    // Fell a tree via hit() and verify both its light and 480 m farCell matrices hide to zero scale and restore on reset()
    const r = hit(7, 90, { species: 'pine', biome: 'portugal' });
    const tree = (r.trees as any).trees[0];
    const light = tree.square.light[tree.shape];
    const far = tree.farCell.far[2]; // PINE uses farGroup 2
    const m = new THREE.Matrix4();
    light.leaves.getMatrixAt(tree.index, m);
    expect(m.elements[0]).toBe(0);
    far.getMatrixAt(tree.farIndex, m);
    expect(m.elements[0]).toBe(0);

    r.set.reset();
    r.trees.reset();
    light.leaves.getMatrixAt(tree.index, m);
    expect(Math.hypot(m.elements[0], m.elements[2])).toBeGreaterThan(0.1);
    far.getMatrixAt(tree.farIndex, m);
    expect(Math.hypot(m.elements[0], m.elements[2])).toBeGreaterThan(0.1);

    r.trees.dispose();
    trees.dispose();
  });

  it('skip castShadow on SHRUB and GORSE and tighten SHADE_SQ to 135 m', () => {
    const set = new ObstacleSet([]);
    // Near square around (10, 10) has tall pine, broadleaf shrub (explicit), and gorse; far square at (400, 10) is > 135 m away
    const trees = new Trees([
      { x: 10, z: 10, y: 0, height: 14, soil: true, species: 'pine' },
      { x: 14, z: 10, y: 0, height: 1.8, soil: true, species: 'gorse' },
      { x: 18, z: 10, y: 0, height: 2.0, soil: true, species: 'broadleaf' },
      { x: 400, z: 10, y: 0, height: 14, soil: true, species: 'pine' },
    ], set, () => 0, 5.2, 'portugal');

    trees.look(10, 10);
    const nearSq = (trees as any).squares.find((s: any) => s.x0 < 20);
    const farSq = (trees as any).squares.find((s: any) => s.x0 > 300);

    expect(nearSq.light[PINE].leaves.castShadow).toBe(true);
    expect(nearSq.light[PINE].trunk.castShadow).toBe(true);
    expect(nearSq.light[GORSE].leaves.castShadow).toBe(false);
    expect(nearSq.light[GORSE].trunk.castShadow).toBe(false);
    expect(nearSq.light[SHRUB].leaves.castShadow).toBe(false);
    expect(nearSq.light[SHRUB].trunk.castShadow).toBe(false);
    // Square 384 m away (> 135 m) must not cast shadows
    expect(farSq.light[PINE].leaves.castShadow).toBe(false);
    expect(farSq.light[PINE].trunk.castShadow).toBe(false);

    // Move to 150 m from the near square (between old 175 m and new 135 m threshold): shadows off!
    trees.look(175, 10);
    expect(nearSq.light[PINE].leaves.castShadow).toBe(false);
    expect(nearSq.light[PINE].trunk.castShadow).toBe(false);

    trees.dispose();
  });

  it('skip uploads on empty full pools, use tight updateRanges, select closest N in dense woods, and debounce look() to 4 m', () => {
    const set = new ObstacleSet([]);
    // Dense grove of 180 pines within 60 m of origin, plus 1 palm far away at (600, 0)
    const planted: Planted[] = Array.from({ length: 180 }, (_, i) => {
      const a = i * 2.39996;
      const r = 4 + (i / 180) * 55;
      return { x: Math.cos(a) * r, z: Math.sin(a) * r, y: 0, height: 14, soil: true, species: 'pine' };
    });
    planted.push({ x: 600, z: 0, y: 0, height: 11, soil: true, palm: true });
    const trees = new Trees(planted, set, () => 0, 5.2, 'portugal');

    trees.look(0, 0);
    const pinePool = (trees as any).full[PINE];
    const palmPool = (trees as any).full[PALM];

    // Dense grove caps full instances at budget.most (120) sorted closest-first
    expect(pinePool.shown.length).toBe(120);
    for (let i = 1; i < pinePool.shown.length; i++) {
      const prev = pinePool.shown[i - 1], cur = pinePool.shown[i];
      expect(prev.x * prev.x + prev.z * prev.z).toBeLessThanOrEqual(cur.x * cur.x + cur.z * cur.z + 1e-9);
    }
    // Tight updateRanges on active pool
    expect(pinePool.bark.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 120 * 16 }]);
    expect(pinePool.bark.instanceColor.updateRanges).toEqual([{ start: 0, count: 120 * 3 }]);
    expect(pinePool.push.updateRanges).toEqual([{ start: 0, count: 120 * 3 }]);
    expect(pinePool.kind.updateRanges).toEqual([{ start: 0, count: 120 }]);

    // Empty palm pool (0 -> 0) must not mark buffers dirty
    const palmMatVer = palmPool.bark.instanceMatrix.version;
    const palmPushVer = palmPool.push.version;
    trees.look(1, 0);
    expect(palmPool.bark.count).toBe(0);
    expect(palmPool.bark.instanceMatrix.version).toBe(palmMatVer);
    expect(palmPool.push.version).toBe(palmPushVer);

    // 4 m movement threshold in update(): moving 3.5 m does NOT trigger look(), moving 4.5 m DOES
    const lookSpy = vi.spyOn(trees, 'look');
    const vel = new THREE.Vector3();
    trees.update(new THREE.Vector3(1, 0, 0), vel, 1 / 60);
    expect(lookSpy).toHaveBeenCalledTimes(0);
    trees.update(new THREE.Vector3(4.5, 0, 0), vel, 1 / 60); // 3.5 m from (1, 0)
    expect(lookSpy).toHaveBeenCalledTimes(0);
    trees.update(new THREE.Vector3(5.5, 0, 0), vel, 1 / 60); // 4.5 m from (1, 0) -> > 4 m
    expect(lookSpy).toHaveBeenCalledTimes(1);

    trees.dispose();
  });
});
