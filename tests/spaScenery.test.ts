import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadCarKit } from '../src/render/car/kits';
import { RED_BULL_RB19 } from '../src/physics/carSpec';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { CarModel } from '../src/render/carModel';
import { RB19_EYE } from '../src/render/rb19Interior';
import { readCity } from '../src/world/cityFile';
import { CityGround, cityWalls } from '../src/world/cityGround';
import { isSpaMap } from '../src/world/catalog';
import { SpaScenery, type SpaSceneryHost } from '../src/world/spaScenery';
import { SPA_SCENERY_DATA } from '../src/world/spaSceneryData';

// @ts-expect-error node types are not installed; tests run in node
const { readFileSync } = await import('node:fs');
const spaMap = await readCity(new Blob([readFileSync(new URL('../public/maps/spa.bin', import.meta.url))]));
const spaGround = new CityGround(spaMap);

function makeHost(obstacles: Obstacle[]): SpaSceneryHost {
  const { terrain } = spaGround;
  return {
    groundAt: (x, z) => spaGround.hump(x, z),
    normalAt: terrain
      ? (x, z) => {
          const gx = terrain.gradientX(x, z);
          const gz = terrain.gradientZ(x, z);
          const inv = 1 / Math.hypot(gx, 1, gz);
          return [-gx * inv, inv, -gz * inv];
        }
      : () => [0, 1, 0],
    addObstacle: (o) => obstacles.push(o),
    kindAt: (x, z) => spaGround.kindAt(x, z),
  };
}

beforeAll(() => loadCarKit('rb19'));

describe('Circuit de Spa-Francorchamps map & scenery', () => {
  it('identifies Spa-Francorchamps map names cleanly', () => {
    expect(isSpaMap('Circuit de Spa-Francorchamps')).toBe(true);
    expect(isSpaMap('spa')).toBe(true);
    expect(isSpaMap('Francorchamps')).toBe(true);
    expect(isSpaMap('Rally de Portugal — Fafe')).toBe(false);
    expect(isSpaMap('Île de la Cité')).toBe(false);
    expect(isSpaMap('Test track')).toBe(false);
    expect(isSpaMap('Spain')).toBe(false);
    expect(isSpaMap('')).toBe(false);
    expect(isSpaMap(undefined)).toBe(false);
  });

  it('decodes public/maps/spa.bin with non-empty 5 km Ardennes horizon and >500 backdrop buildings', () => {
    expect(spaMap.name).toBe('Circuit de Spa-Francorchamps');
    expect(spaMap.relief).toBeDefined();
    expect(spaMap.relief!.heights.length).toBeGreaterThan(100_000);
    expect(spaMap.horizon).toBeDefined();
    expect(spaMap.horizon!.heights.length).toBeGreaterThan(20_000);
    expect(spaMap.horizon!.palette.length).toBeGreaterThan(4);
    expect(spaMap.backdrop).toBeDefined();
    expect(spaMap.backdrop!.length).toBeGreaterThan(500);
    expect(spaGround.horizon).toBeDefined();
  });

  it('instantiates SpaScenery on Spa CityGround with 0 NaN vertices, animates Ferris wheel, and disposes cleanly', () => {
    const obstacles: Obstacle[] = [];
    const scenery = new SpaScenery(makeHost(obstacles), SPA_SCENERY_DATA);

    expect(obstacles.length).toBeGreaterThan(100);

    let meshCount = 0;
    const mat4 = new THREE.Matrix4();
    scenery.group.traverse((obj) => {
      const m = obj as THREE.Mesh & THREE.InstancedMesh & THREE.LineSegments;
      if (!m.isMesh && !m.isLineSegments) return;
      meshCount++;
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
        for (let i = 0; i < m.count; i++) {
          m.getMatrixAt(i, mat4);
          for (let e = 0; e < 16; e++) {
            if (!Number.isFinite(mat4.elements[e])) {
              throw new Error(`Non-finite instance matrix in ${m.name}[${i}][${e}]`);
            }
          }
        }
      }
    });
    expect(meshCount).toBeGreaterThanOrEqual(12);
    // Many, but each no larger than its map square and what sticks out of it, so that a view holds only a few
    expect(meshCount).toBeLessThanOrEqual(260);
    for (const { mesh, x0, x1, z0, z1 } of scenery.pieces) expect(Math.max(x1 - x0, z1 - z0), mesh.name).toBeLessThan(900);

    // Verify Ferris wheel rotates smoothly in update(0.016) without throwing
    const wheel = scenery.group.getObjectByName('spa-ferris-wheel') as THREE.Mesh | undefined;
    expect(wheel).toBeDefined();
    const beforeQuat = wheel!.quaternion.clone();
    const beforeRotZ = wheel!.rotation.z;
    const beforeMatrix = wheel!.matrix.clone();
    scenery.update(0.016);
    scenery.update(0.5);
    const moved =
      !wheel!.quaternion.equals(beforeQuat) ||
      wheel!.rotation.z !== beforeRotZ ||
      !wheel!.matrix.equals(beforeMatrix);
    expect(moved).toBe(true);

    // Clean disposal empties the scenery group without throwing
    scenery.dispose();
    expect(scenery.group.children.length).toBe(0);
  });

  it('cuts the circuit up, and draws the crowd in fewer triangles the further off it is', () => {
    const scenery = new SpaScenery(makeHost([]), SPA_SCENERY_DATA);
    const kinds = new Map<string, number>();
    for (const { mesh } of scenery.pieces) kinds.set(mesh.name, (kinds.get(mesh.name) ?? 0) + 1);
    for (const name of ['spa-kerbs', 'spa-steel-structures', 'spa-grandstands']) expect(kinds.get(name), name).toBeGreaterThan(4);
    const cost = (x: number, z: number) => {
      scenery.audience!.look(x, z);
      let triangles = 0, people = 0;
      for (const mesh of scenery.audience!.group.children as THREE.InstancedMesh[]) {
        if (!mesh.visible) continue;
        people += mesh.count;
        triangles += (mesh.count * mesh.geometry.index!.count) / 3;
      }
      return { triangles, people };
    };
    const { startFinish } = SPA_SCENERY_DATA;
    const start = cost(startFinish.x, startFinish.z);
    expect(start.people).toBeGreaterThan(200);
    expect(start.triangles).toBeLessThan(80_000);
    const away = cost(startFinish.x + 2600, startFinish.z);
    expect(away.triangles).toBeLessThan(away.people * 8 + 1);
    scenery.dispose();
  });

  it('hides the legs only of those who sit behind the wall or behind others', () => {
    const scenery = new SpaScenery(makeHost([]), SPA_SCENERY_DATA);
    let shown = 0, all = 0;
    for (const mesh of scenery.audience!.group.children as THREE.InstancedMesh[]) {
      const { array } = mesh.geometry.attributes.aMood;
      const seats = Array.from({ length: mesh.count }, (_, i) => ({ x: mesh.instanceMatrix.array[i * 16 + 12], y: mesh.instanceMatrix.array[i * 16 + 13], z: mesh.instanceMatrix.array[i * 16 + 14], clear: array[i * 4 + 2] > 7 }));
      const front = Math.min(...seats.map((s) => s.y));
      for (const s of seats) {
        all++;
        if (s.clear) shown++;
        if (s.y < front + 0.1) { expect(s.clear).toBe(false); continue; }
        // One row down, 0.88 m further forward
        const before = seats.filter((o) => Math.abs(o.y - s.y + 0.52) < 0.1 && Math.hypot(o.x - s.x, o.z - s.z) < 1.45).length;
        if (!s.clear) expect(before).toBeGreaterThan(2);
      }
    }
    expect(shown / all).toBeGreaterThan(0.02);
    expect(shown / all).toBeLessThan(0.5);
    scenery.dispose();
  });

  it('registers zero obstacles overlapping the GP track start/finish straight', () => {
    const obstacles: Obstacle[] = [];
    const scenery = new SpaScenery(makeHost(obstacles), SPA_SCENERY_DATA);
    const set = new ObstacleSet(obstacles);

    const { x: sx, z: sz, heading } = spaMap.start;
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    const rx = fz;
    const rz = -fx;
    const probe = new THREE.Vector3();
    const normal = new THREE.Vector3();

    // Sample a 160 m corridor (-40 m behind pole to +120 m ahead, +/- 5 m across the 13 m asphalt straight)
    for (let along = -40; along <= 120; along += 2) {
      for (let across = -5; across <= 5; across += 1.25) {
        const px = sx + fx * along + rx * across;
        const pz = sz + fz * along + rz * across;
        const py = spaGround.hump(px, pz) + 0.6;
        probe.set(px, py, pz);
        for (const obs of set.near(probe, 2.5)) {
          expect(obs.probe(probe, normal)).toBe(0);
        }
      }
    }

    scenery.dispose();
  });

  it('wires CarModel with RB19 exterior, Rb19Interior cockpit, and glowing carbon-ceramic discs cleanly', () => {
    const obstacles = new ObstacleSet(cityWalls(spaMap, spaGround));
    const car = new Vehicle(RED_BULL_RB19, spaGround, obstacles);
    car.reset(spaMap.start.x, spaMap.start.z, spaMap.start.heading);

    const model = new CarModel(car);
    expect(model.eye).toEqual(RB19_EYE);

    // External update + hard braking from high speed heats discs without error
    car.velocity.set(Math.sin(spaMap.start.heading) * 75, 0, Math.cos(spaMap.start.heading) * 75);
    model.lampsOn = true;
    for (let i = 0; i < 20; i++) model.update(1);
    model.lampsOn = false;

    // Exterior view hides 1st-person Halo cockpit so there is zero double-Halo overlap; cockpit view reveals it
    const interiorGroup = (model as unknown as { interior: { group: THREE.Group } }).interior.group;
    expect(interiorGroup.visible).toBe(false);
    model.sit(true, 1.0);
    expect(interiorGroup.visible).toBe(true);
    model.sit(true, 1.05);
    model.sit(false, 1.1);
    expect(interiorGroup.visible).toBe(false);
    model.update(0);
  });
});
