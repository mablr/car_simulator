import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { describe, expect, it } from 'vitest';
import {
  ALPINE_A110,
  ASTON_AMR23,
  AUDI_QUATTRO,
  CARS,
  CAR_SPECS,
  F1_2023_CARS,
  FERRARI_SF23,
  MCLAREN_MCL60,
  MERCEDES_W14,
  RED_BULL_RB19,
  isF1Car,
  type F1CarId,
} from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import { buildF12023Exterior } from '../src/render/f12023Models';
import { Rb19Interior } from '../src/render/rb19Interior';
import { VolumetricBeams } from '../src/render/volumetricBeams';
import { airThickness } from '../src/render/lens';

const ALL_F1_IDS: readonly F1CarId[] = ['rb19', 'w14', 'sf23', 'mcl60', 'amr23'];

function assertValidIndexedGeometry(geo: THREE.BufferGeometry, label: string): number {
  const pos = geo.attributes.position;
  expect(pos, `${label} missing position attribute`).toBeDefined();
  expect(pos.count, `${label} empty position attribute`).toBeGreaterThan(0);

  const idx = geo.index;
  expect(idx, `${label} must be indexed`).not.toBeNull();
  expect(idx!.count, `${label} empty index buffer`).toBeGreaterThan(0);

  const posArr = pos.array as ArrayLike<number>;
  for (let i = 0; i < posArr.length; i++) {
    if (!Number.isFinite(posArr[i])) {
      throw new Error(`${label} has non-finite position at index ${i}: ${posArr[i]}`);
    }
  }

  const nor = geo.attributes.normal;
  if (nor) {
    const norArr = nor.array as ArrayLike<number>;
    for (let i = 0; i < norArr.length; i++) {
      if (!Number.isFinite(norArr[i])) {
        throw new Error(`${label} has non-finite normal at index ${i}: ${norArr[i]}`);
      }
    }
  }

  return pos.count;
}

describe('2023 Formula 1 Top-5 cars specs & registry', () => {
  it('keeps Solo mode CARS strictly untouched at length 3 (a110, quattro, rb19)', () => {
    expect(CARS.map((c) => c.id)).toEqual(['a110', 'quattro', 'rb19']);
    expect(CARS).toHaveLength(3);
  });

  it('registers all 5 2023 F1 cars in CAR_SPECS and F1_2023_CARS with balanced Spa traits', () => {
    expect(F1_2023_CARS.map((c) => c.id)).toEqual(ALL_F1_IDS);
    expect(F1_2023_CARS.map((c) => c.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(F1_2023_CARS.map((c) => c.number)).toEqual([1, 44, 16, 4, 14]);

    expect(CAR_SPECS.rb19).toBe(RED_BULL_RB19);
    expect(CAR_SPECS.w14).toBe(MERCEDES_W14);
    expect(CAR_SPECS.sf23).toBe(FERRARI_SF23);
    expect(CAR_SPECS.mcl60).toBe(MCLAREN_MCL60);
    expect(CAR_SPECS.amr23).toBe(ASTON_AMR23);

    for (const id of ALL_F1_IDS) {
      const spec = CAR_SPECS[id];
      expect(spec.id).toBe(id);
      expect(spec.bodyProfile).toBe('rb19');
      expect(spec.engineSound).toBe('f1-v6');
      expect(spec.mass).toBe(798);
      expect(spec.drive).toBe('rwd');
      expect(spec.drivetrain.gears).toHaveLength(8);
      expect(isF1Car(spec)).toBe(true);
    }

    expect(isF1Car(ALPINE_A110)).toBe(false);
    expect(isF1Car(AUDI_QUATTRO)).toBe(false);

    // Per-team Spa traits
    expect(FERRARI_SF23.aero.dragArea).toBeLessThan(RED_BULL_RB19.aero.dragArea);
    expect(FERRARI_SF23.topSpeed!).toBeGreaterThan(RED_BULL_RB19.topSpeed!);
    expect(MCLAREN_MCL60.aero.liftAreaFront).toBeLessThan(RED_BULL_RB19.aero.liftAreaFront);
    expect(MCLAREN_MCL60.aero.liftAreaRear).toBeLessThan(RED_BULL_RB19.aero.liftAreaRear);
    expect(MERCEDES_W14.aero.liftAreaRear).toBeLessThan(RED_BULL_RB19.aero.liftAreaRear);
    expect(ASTON_AMR23.drivetrain.lsdPreload).toBeGreaterThan(RED_BULL_RB19.drivetrain.lsdPreload);
  });
});

describe('buildF12023Exterior & Rb19Interior in headless Node', () => {
  const meshCountByCar = new Map<F1CarId, number>();
  const vertDigestByCar = new Map<F1CarId, number>();

  it.each(ALL_F1_IDS)('builds valid indexed 3D exterior, wheels, 18+ suspension arms, and themed cockpit for %s', (carId) => {
    const car = new Vehicle(CAR_SPECS[carId], FLAT);
    const shell = new THREE.Group();
    const windows = [new THREE.MeshPhysicalMaterial()];
    const brakeLights = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()];
    const headlights = [new THREE.MeshStandardMaterial()];
    const reverseLights = new THREE.MeshStandardMaterial();

    const ext = buildF12023Exterior(carId, {
      car,
      shell,
      windows,
      brakeLights,
      headlights,
      reverseLights,
    });

    // Exterior shell meshes: all indexed, finite, non-empty
    expect(shell.children.length).toBeGreaterThan(40);
    meshCountByCar.set(carId, shell.children.length);

    let totalVerts = 0;
    let yChecksum = 0;
    shell.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        totalVerts += assertValidIndexedGeometry(obj.geometry, `${carId} exterior mesh`);
        const pos = obj.geometry.attributes.position;
        for (let i = 0; i < pos.count; i += 17) {
          yChecksum += pos.getY(i);
        }
      }
    });
    expect(totalVerts).toBeGreaterThan(5000);
    vertDigestByCar.set(carId, yChecksum);

    // Verify carModel.ts material-group mergeGeometries contract succeeds cleanly for every material group
    const groups = new Map<string, THREE.BufferGeometry[]>();
    for (const child of shell.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      const mat = child.material as THREE.MeshPhysicalMaterial;
      const keepUv = !!(mat.map || mat.normalMap || mat.roughnessMap || mat.clearcoatNormalMap);
      const key = `${mat.uuid}/${child.castShadow}`;
      const g = child.geometry.clone();
      if (!keepUv) g.deleteAttribute('uv');
      const list = groups.get(key) ?? [];
      list.push(g);
      groups.set(key, list);
    }
    for (const [key, geos] of groups) {
      const merged = mergeGeometries(geos);
      expect(merged, `${carId} mergeGeometries failed for group ${key}`).not.toBeNull();
      assertValidIndexedGeometry(merged!, `${carId} merged group ${key}`);
      merged!.dispose();
      for (const g of geos) g.dispose();
    }

    // Suspension arms: 24 arms (6 per wheel >= 18), all finite
    expect(ext.arms.length).toBeGreaterThanOrEqual(18);
    expect(ext.arms).toHaveLength(24);
    for (const arm of ext.arms) {
      expect([0, 1, 2, 3]).toContain(arm.wheel);
      expect(arm.inner.toArray().every(Number.isFinite)).toBe(true);
      expect(arm.outer.toArray().every(Number.isFinite)).toBe(true);
    }

    // Interior shell factory returns valid indexed coaming geometry
    const interiorShell = ext.makeInteriorShell();
    assertValidIndexedGeometry(interiorShell.glasshouse, `${carId} interior glasshouse`);

    // Front & rear wheels build cleanly with valid indexed geometries
    for (const [axle, side] of [
      [car.spec.front, 1 as const],
      [car.spec.rear, -1 as const],
    ] as const) {
      const spin = new THREE.Group();
      const hub = new THREE.Group();
      const rubber = ext.buildWheel(spin, hub, axle.tire, side, 0.175);
      expect(rubber).toBe(ext.wheelMaterials.rubber);
      expect(spin.children.length).toBeGreaterThan(3);
      expect(hub.children.length).toBeGreaterThan(3);
      for (const g of [spin, hub]) {
        g.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            assertValidIndexedGeometry(obj.geometry, `${carId} wheel mesh`);
          }
        });
      }
    }

    // Themed 1st-person F1 cockpit builds, updates, and disposes cleanly
    const interior = new Rb19Interior(interiorShell, carId);
    assertValidIndexedGeometry(interior.frame.geometry, `${carId} interior frame`);
    expect(interior.group.children.length).toBeGreaterThan(2);
    expect(() => interior.update(car, 0.5, false)).not.toThrow();
    expect(() => interior.dispose()).not.toThrow();

    // VolumetricBeams uses F1 layout and toggles cleanly
    const beams = new VolumetricBeams(CAR_SPECS[carId]);
    expect(beams.group.children).toHaveLength(2); // the pair ahead, the pair behind
    beams.update(0, 0, airThickness(1), 0, false);
    expect(beams.group.visible).toBe(false);
    beams.update(0.8, 0.5, airThickness(0.2), 1, true);
    expect(beams.group.visible).toBe(true);
    beams.dispose();
  });

  it('produces genuinely distinct 3D aero geometry across the 2023 teams (not flat recolors)', () => {
    const rivals: RivalCheck[] = ['w14', 'sf23', 'mcl60', 'amr23'];
    const digests = rivals.map((id) => vertDigestByCar.get(id)!);
    for (let i = 0; i < digests.length; i++) {
      for (let j = i + 1; j < digests.length; j++) {
        expect(Math.abs(digests[i] - digests[j])).toBeGreaterThan(1e-2);
      }
    }
  });
});

type RivalCheck = Exclude<F1CarId, 'rb19'>;
