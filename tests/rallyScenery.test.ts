import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { readCity } from '../src/world/cityFile';
import { CityGround, cityWalls, pairs } from '../src/world/cityGround';
import { FAFE_SCENERY_DATA, type FafeSceneryData } from '../src/world/fafeSceneryData';
import { isPortugalMap } from '../src/world/catalog';
import { RallyScenery, type RallySceneryHost } from '../src/world/rallyScenery';

// @ts-expect-error node types are not installed; tests run in node
const { readFileSync, statSync } = await import('node:fs');
const portugalMap = await readCity(new Blob([readFileSync(new URL('../public/maps/portugal.bin', import.meta.url))]));
const portugalGround = new CityGround(portugalMap);

function inspectGroup(group: THREE.Group): { drawCalls: number; triangles: number } {
  let drawCalls = 0;
  let triangles = 0;
  const layers = new Set<string>();
  group.traverse((obj) => {
    const m = obj as THREE.Mesh & THREE.InstancedMesh & THREE.LineSegments;
    if ((!m.isMesh && !m.isLineSegments) || m.count === 0) return;
    // Layers count, not the squares they are cut into so that those out of sight are never drawn
    if (!layers.has(m.name) || !m.name) drawCalls++;
    layers.add(m.name);
    if (m.isMesh) {
      const geo = m.geometry;
      const verts = geo.index ? geo.index.count : geo.attributes.position.count;
      triangles += (verts / 3) * (m.isInstancedMesh ? m.count : 1);
    }
  });
  return { drawCalls, triangles };
}

/** All squares a layer is cut into */
function layer(group: THREE.Group, name: string): THREE.InstancedMesh[] {
  const found: THREE.InstancedMesh[] = [];
  group.traverse((o) => { if (o.name === name) found.push(o as THREE.InstancedMesh); });
  return found;
}

const countOf = (meshes: THREE.InstancedMesh[]) => meshes.reduce((n, m) => n + m.count, 0);
const EMPTY: FafeSceneryData = { turbines: [], boulders: [], gantries: [], signs: [], tapeRuns: [], barriers: [], structures: [], poleLines: [], scrub: [] };

describe('RallyScenery (Rally de Portugal — Fafe)', () => {
  it('identifies Portugal / Fafe map names cleanly', () => {
    expect(isPortugalMap('Rally de Portugal — Fafe')).toBe(true);
    expect(isPortugalMap('portugal')).toBe(true);
    expect(isPortugalMap('Salto de Fafe')).toBe(true);
    expect(isPortugalMap('Île de la Cité')).toBe(false);
    expect(isPortugalMap('Copacabana, Rio de Janeiro')).toBe(false);
    expect(isPortugalMap('Test track')).toBe(false);
    expect(isPortugalMap('')).toBe(false);
    expect(isPortugalMap(undefined)).toBe(false);
  });

  it('keeps curated fafeSceneryData.ts compact (< 40 KB) with all iconic Fafe elements', () => {
    const bytes = statSync(new URL('../src/world/fafeSceneryData.ts', import.meta.url)).size;
    expect(bytes).toBeLessThan(40 * 1024);
    expect(FAFE_SCENERY_DATA.turbines.length).toBeGreaterThanOrEqual(14);
    expect(FAFE_SCENERY_DATA.boulders.length).toBeGreaterThanOrEqual(100);
    expect(FAFE_SCENERY_DATA.gantries.length).toBeGreaterThanOrEqual(3);
    expect(FAFE_SCENERY_DATA.signs.length).toBeGreaterThanOrEqual(50);
    expect(FAFE_SCENERY_DATA.tapeRuns.length).toBeGreaterThanOrEqual(10);
    expect(FAFE_SCENERY_DATA.barriers.length).toBeGreaterThanOrEqual(50);
    expect(FAFE_SCENERY_DATA.structures.length).toBeGreaterThanOrEqual(10);
    expect(FAFE_SCENERY_DATA.poleLines.length).toBeGreaterThanOrEqual(5);
  });

  it('builds complete Fafe scenery grounded on portugal.bin within <= 25 draw calls and zero NaN vertices', () => {
    const obstacles: Obstacle[] = [];
    const host: RallySceneryHost = {
      groundAt: (x, z) => portugalGround.hump(x, z),
      kindAt: (x, z) => portugalGround.kindAt(x, z),
      addObstacle: (o) => obstacles.push(o),
      obstacles: new ObstacleSet(obstacles),
    };

    const scenery = new RallyScenery(host, FAFE_SCENERY_DATA);
    const { drawCalls, triangles } = inspectGroup(scenery.group);
    expect(drawCalls).toBeGreaterThanOrEqual(12);
    expect(drawCalls).toBeLessThanOrEqual(25);
    expect(triangles).toBeLessThan(220_000);
    expect(obstacles.length).toBeGreaterThan(100);

    // Every iconic scenery layer must be present
    for (const name of [
      'fafe-turbine-towers',
      'fafe-turbine-rotors',
      'fafe-boulders-0',
      'fafe-boulders-1',
      'fafe-boulders-2',
      'fafe-gantry-trusses',
      'fafe-gantry-banners',
      'fafe-sign-posts',
      'fafe-rally-signs',
      'fafe-tape-stakes',
      'fafe-safety-tape',
      'fafe-hay-bales',
      'fafe-tyre-barriers',
      'fafe-spectator-timber',
      'fafe-rally-canopies',
      'fafe-utility-poles',
      'fafe-utility-wires',
    ]) {
      expect(scenery.group.getObjectByName(name), `missing layer ${name}`).toBeDefined();
    }

    // All 5 curated stage gantries and all 30 turbines survive grounding & clearance checks
    const banners = scenery.group.getObjectByName('fafe-gantry-banners') as THREE.Mesh;
    expect(banners.geometry.index!.count / 12).toBe(FAFE_SCENERY_DATA.gantries.length);
    expect(countOf(layer(scenery.group, 'fafe-turbine-towers'))).toBe(FAFE_SCENERY_DATA.turbines.length);

    // Every geometry attribute, bounding sphere, and instance matrix must be strictly finite
    const checked = new Set<string>();
    const mat4 = new THREE.Matrix4();
    scenery.group.traverse((obj) => {
      const m = obj as THREE.Mesh & THREE.InstancedMesh & THREE.LineSegments;
      // Marks left by blows are empty until something is hit
      if ((!m.isMesh && !m.isLineSegments) || m.count === 0) return;
      checked.add(m.name || m.uuid);
      const geo = m.geometry;
      expect(geo.boundingBox).toBeTruthy();
      expect(geo.boundingSphere).toBeTruthy();
      expect(Number.isFinite(geo.boundingSphere!.radius)).toBe(true);
      for (const [attrName, attr] of Object.entries(geo.attributes)) {
        const arr = (attr as THREE.BufferAttribute).array;
        for (let i = 0; i < arr.length; i++) {
          if (!Number.isFinite(arr[i])) {
            throw new Error(`Non-finite value in ${m.name}.${attrName}[${i}] = ${arr[i]}`);
          }
        }
      }
      if (m.isInstancedMesh) {
        expect(m.count).toBeGreaterThan(0);
        for (let i = 0; i < m.count; i++) {
          m.getMatrixAt(i, mat4);
          for (let e = 0; e < 16; e++) {
            expect(Number.isFinite(mat4.elements[e])).toBe(true);
          }
        }
      }
    });
    expect(checked.size).toBe(drawCalls);

    scenery.dispose();
    expect(scenery.group.children.length).toBe(0);
  });

  it('smoothly rotates Parque Eólico wind turbine blades in update(dt) at varied speeds without shifting hubs', () => {
    const host: RallySceneryHost = {
      groundAt: (x, z) => portugalGround.hump(x, z),
      kindAt: (x, z) => portugalGround.kindAt(x, z),
    };
    const scenery = new RallyScenery(host, FAFE_SCENERY_DATA);
    const rotors = layer(scenery.group, 'fafe-turbine-rotors');
    expect(countOf(rotors)).toBeGreaterThanOrEqual(14);
    const matrixOf = (n: number, out: THREE.Matrix4) => {
      for (const mesh of rotors) {
        if (n < mesh.count) return mesh.getMatrixAt(n, out);
        n -= mesh.count;
      }
      throw new Error('no such rotor');
    };

    const before0 = new THREE.Matrix4();
    const after0 = new THREE.Matrix4();
    const before1 = new THREE.Matrix4();
    const after1 = new THREE.Matrix4();
    const posBefore = new THREE.Vector3();
    const posAfter = new THREE.Vector3();
    const q0Before = new THREE.Quaternion();
    const q0After = new THREE.Quaternion();
    const q1Before = new THREE.Quaternion();
    const q1After = new THREE.Quaternion();
    const scaleTmp = new THREE.Vector3();

    matrixOf(0, before0);
    matrixOf(1, before1);
    before0.decompose(posBefore, q0Before, scaleTmp);
    before1.decompose(posAfter, q1Before, scaleTmp);

    // Invalid / zero dt should be safe no-ops
    scenery.update(0);
    scenery.update(-1);
    scenery.update(Number.NaN);
    matrixOf(0, after0);
    expect(after0.elements).toEqual(before0.elements);

    // Real frame steps advance rotor spin while keeping hub world coordinates pinned
    for (let step = 0; step < 30; step++) scenery.update(1 / 60);
    matrixOf(0, after0);
    matrixOf(1, after1);
    after0.decompose(posAfter, q0After, scaleTmp);
    after1.decompose(scaleTmp, q1After, scaleTmp);

    expect(posAfter.distanceTo(posBefore)).toBeLessThan(1e-5);
    const delta0 = q0Before.angleTo(q0After);
    const delta1 = q1Before.angleTo(q1After);
    expect(delta0).toBeGreaterThan(0.15);
    expect(delta0).toBeLessThan(1.2);
    expect(Math.abs(delta0 - delta1)).toBeGreaterThan(0.005); // varied wind speeds

    scenery.dispose();
    // Safe to call update after dispose
    expect(() => scenery.update(1 / 60)).not.toThrow();
  });

  it('syncs knocked hay bale barriers in update(dt) and restores cleanly on obstacle reset', () => {
    const obstacles: Obstacle[] = [];
    const data: FafeSceneryData = {
      turbines: [],
      boulders: [],
      gantries: [],
      signs: [],
      tapeRuns: [],
      barriers: [[10, 10, 0, 0]],
      structures: [],
      poleLines: [],
      scrub: [],
    };
    const scenery = new RallyScenery(
      {
        groundAt: () => 0,
        kindAt: () => 7,
        addObstacle: (o) => obstacles.push(o),
      },
      data,
    );
    expect(obstacles.length).toBe(1);
    const baleObs = obstacles[0];
    const hayMesh = scenery.group.getObjectByName('fafe-hay-bales') as THREE.InstancedMesh;
    const home = new THREE.Matrix4();
    const moved = new THREE.Matrix4();
    const restored = new THREE.Matrix4();
    hayMesh.getMatrixAt(0, home);

    // Simulate car knocking hay bale
    baleObs.awake = true;
    baleObs.position.set(12.5, 0.9, 11.2);
    scenery.update(1 / 60);
    hayMesh.getMatrixAt(0, moved);
    expect(moved.elements[12]).toBeCloseTo(12.5, 2);

    // Simulate world reset restoring obstacle home pose
    baleObs.reset();
    scenery.update(1 / 60);
    hayMesh.getMatrixAt(0, restored);
    expect(restored.elements[12]).toBeCloseTo(home.elements[12], 3);
    expect(restored.elements[14]).toBeCloseTo(home.elements[14], 3);

    scenery.dispose();
  });

  it('lets a car knock a sign off its foot, and puts it back', () => {
    const items: Obstacle[] = [];
    const obstacles = new ObstacleSet(items);
    const scenery = new RallyScenery({ groundAt: () => 0, kindAt: () => 7, addObstacle: (o) => items.push(o), obstacles }, { ...EMPTY, signs: [[10, 10, 0.4, 0, 1], [40, 10, 0.4, 3, 1]] });
    const [posts] = layer(scenery.group, 'fafe-sign-posts');
    const boards = scenery.group.getObjectByName('fafe-rally-signs') as THREE.Mesh;
    const state = () => [[...posts.instanceMatrix.array], [...boards.geometry.attributes.position.array], [...boards.geometry.attributes.normal.array]];
    const home = state();
    items[0].broken = new THREE.Vector3(0, 0, 15);
    scenery.update(1 / 60);
    const [body] = obstacles.moving;
    expect(body.mass).toBe(16);
    body.position.z += 3;
    scenery.update(1 / 60);
    const now = state();
    expect(now[0][14] - home[0][14]).toBeCloseTo(3, 4);
    expect(now[1][2] - home[1][2]).toBeCloseTo(3, 4);
    // The other one stands as before
    expect(now[1].slice(24)).toEqual(home[1].slice(24));
    obstacles.reset();
    scenery.reset();
    state().forEach((list, i) => list.forEach((v, k) => expect(v).toBeCloseTo(home[i][k], 4)));
    scenery.dispose();
  });

  it('gives every rock a collider, and none that reaches into a road', () => {
    const items: Obstacle[] = [];
    const scenery = new RallyScenery({ groundAt: (x, z) => portugalGround.hump(x, z), kindAt: (x, z) => portugalGround.kindAt(x, z), addObstacle: (o) => items.push(o) }, { ...EMPTY, boulders: FAFE_SCENERY_DATA.boulders });
    const rocks = [0, 1, 2].reduce((n, v) => n + countOf(layer(scenery.group, `fafe-boulders-${v}`)), 0);
    expect(items.length).toBeGreaterThanOrEqual(rocks);
    const inRoad = items.filter((o) => Array.from({ length: 16 }, (_, a) => portugalGround.kindAt(o.position.x + Math.cos((a * Math.PI) / 8) * o.hx, o.position.z + Math.sin((a * Math.PI) / 8) * o.hx)).some((k) => k >= 1 && k <= 5));
    expect(inRoad.map((o) => [o.position.x, o.position.z, o.hx])).toEqual([]);
    scenery.dispose();
  });

  it('enforces road-clearance guard: skips solid props on carriageways 1..5 and widens gantry legs cleanly', () => {
    const blockedData: FafeSceneryData = {
      turbines: [[0, 0, 60, 26, 0, 0.6, 0]],
      boulders: [[0, 10, 2.0, 1.8, 0, 0, 0]],
      gantries: [[0, 20, 0, 9.6, 0]],
      signs: [[0, 30, 0, 2, 1.0]],
      tapeRuns: [{ color: 0, points: [0, 35, 0, 45] }],
      barriers: [[0, 50, 0, 0], [0, 52, 0, 1]],
      structures: [[0, 60, 0, 0, 1.0], [0, 70, 0, 1, 1.0]],
      poleLines: [[0, 80, 0, 110]],
      scrub: [[0, 90, 1.2, 0.8, 0, 0]],
    };

    // Case 1: entire area is carriageway kind 5 -> zero props or obstacles may spawn
    const allRoadObs: Obstacle[] = [];
    const allRoad = new RallyScenery(
      {
        groundAt: () => 10,
        kindAt: () => 5,
        addObstacle: (o) => allRoadObs.push(o),
      },
      blockedData,
    );
    expect(allRoadObs.length).toBe(0);
    expect(inspectGroup(allRoad.group).drawCalls).toBe(0);
    allRoad.dispose();

    // Case 2: 9 m wide road along Z (|x| <= 4.5 -> kind 5, outside -> kind 7)
    // Gantry straddling x = 0 must place BOTH legs strictly outside |x| > 4.5, clear span >= 9.5 m, height >= 5.5 m!
    const roadObs: Obstacle[] = [];
    const halfRoad = new RallyScenery(
      {
        groundAt: () => 10,
        kindAt: (x) => (Math.abs(x) <= 4.5 ? 5 : 7),
        addObstacle: (o) => roadObs.push(o),
      },
      {
        turbines: [],
        boulders: [[3.6, 10, 1.5, 1.4, 0, 1, 0]], // intrudes on road -> should nudge safely off-road!
        gantries: [[0, 20, 0, 9.5, 1]],
        signs: [],
        tapeRuns: [],
        barriers: [],
        structures: [],
        poleLines: [],
        scrub: [],
      },
    );

    // Every registered obstacle must be strictly outside carriageway (|x| > 4.5)
    expect(roadObs.length).toBeGreaterThanOrEqual(2);
    for (const o of roadObs) {
      expect(Math.abs(o.position.x)).toBeGreaterThan(4.5);
    }

    // Gantry legs specifically: two steel columns at z = 20 with inner clear span >= 9.5 m
    const gantryLegs = roadObs.filter((o) => Math.abs(o.position.z - 20) < 0.1 && o.matter === 'metal');
    expect(gantryLegs.length).toBe(2);
    const legSeparation = Math.abs(gantryLegs[0].position.x - gantryLegs[1].position.x);
    expect(legSeparation - gantryLegs[0].hx * 2).toBeGreaterThanOrEqual(9.5);

    // Overhead banner bottom must be >= 5.5 m above road surface (y = 10)
    const bannerMesh = halfRoad.group.getObjectByName('fafe-gantry-banners') as THREE.Mesh;
    expect(bannerMesh).toBeDefined();
    expect(bannerMesh.geometry.boundingBox!.min.y - 10).toBeGreaterThanOrEqual(5.5);

    halfRoad.dispose();
  });

  it('never blocks any driveable road centerline in real portugal.bin and lets a car launch cleanly through Start gantry', () => {
    const obstacles: Obstacle[] = [];
    const scenery = new RallyScenery(
      {
        groundAt: (x, z) => portugalGround.hump(x, z),
        kindAt: (x, z) => portugalGround.kindAt(x, z),
        addObstacle: (o) => obstacles.push(o),
      },
      FAFE_SCENERY_DATA,
    );

    // 1. No solid obstacle center sits on a carriageway kind 1..5
    for (const o of obstacles) {
      const k = portugalGround.kindAt(o.position.x, o.position.z);
      expect(k < 1 || k > 5, `Obstacle at (${o.position.x.toFixed(1)}, ${o.position.z.toFixed(1)}) has road kind=${k}`).toBe(true);
    }

    // 2. Every street centerline point across all 82 Fafe roads is 100% unobstructed
    const set = new ObstacleSet(obstacles);
    const normal = new THREE.Vector3();
    const probePt = new THREE.Vector3();
    const blocked: string[] = [];

    for (const s of portugalMap.streets) {
      const pts = pairs(s.p);
      for (let i = 1; i < pts.length; i++) {
        const ax = pts[i - 1][0], az = pts[i - 1][1];
        const bx = pts[i][0], bz = pts[i][1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 0.1) continue;
        for (let u = 0; u <= len; u += 1.5) {
          const t = u / len;
          const x = ax + (bx - ax) * t;
          const z = az + (bz - az) * t;
          const k = portugalGround.kindAt(x, z);
          if (k < 1 || k > 5) continue;
          const y = portugalGround.hump(x, z) + 0.65;
          probePt.set(x, y, z);
          if (set.near(probePt, 1.0).some((o) => o.probe(probePt, normal) > 0)) {
            blocked.push(`${s.n} (${x.toFixed(1)}, ${z.toFixed(1)})`);
          }
        }
      }
    }
    expect(blocked).toEqual([]);

    // 3. Real Vehicle launch straight from map.start passes right through the Start gantry (+15 m ahead) with zero crash!
    const fullObstacles = new ObstacleSet([...cityWalls(portugalMap, portugalGround), ...obstacles]);
    const car = new Vehicle(ALPINE_A110, portugalGround, fullObstacles);
    car.reset(portugalMap.start.x, portugalMap.start.z, portugalMap.start.heading);
    const drive = (throttle: number) => car.update({ throttle, brake: 0, steer: 0, handbrake: 0 }, 1 / 60);
    for (let i = 0; i < 45; i++) drive(0);
    for (let i = 0; i < 240; i++) {
      drive(0.8);
      scenery.update(1 / 60);
    }
    const dist = Math.hypot(car.position.x - portugalMap.start.x, car.position.z - portugalMap.start.z);
    expect(dist).toBeGreaterThan(25); // cleanly past the Start gantry at +15 m!
    expect(car.crash.peakG).toBeLessThan(1.5);

    scenery.dispose();
  });
});
