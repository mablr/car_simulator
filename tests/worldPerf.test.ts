import * as THREE from 'three';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createGroundSample } from '../src/physics/ground';
import { ObstacleSet } from '../src/physics/obstacles';
import { build, type Carmap, problems } from '../src/world/carmap';
import { Mesher } from '../src/world/city';
import { cityFrom, encode, readCity } from '../src/world/cityFile';
import { CityGround, cityWalls, KERB } from '../src/world/cityGround';
import type { Materials } from '../src/world/cityMaterials';
import { landing } from '../src/world/landing';
import { Terrain } from '../src/world/relief';

// @ts-expect-error node types are not installed; tests run in node
const { readFileSync } = await import('node:fs');
const guide: string = readFileSync(new URL('../public/make-a-map.md', import.meta.url), 'utf8');
const example = (): Carmap => JSON.parse(guide.match(/```json\n(\{\n {2}"format"[\s\S]*?)```/)![1]);

describe('world optimizations & backdrop/horizon support', () => {
  it('validates, grounds, and round-trip encodes/decodes backdrop boxes without breaking older maps', () => {
    const slope = {
      area: [-200, -200, 200, 200] as [number, number, number, number],
      columns: 41,
      rows: 41,
      heights: Array.from({ length: 41 * 41 }, (_, k) => 50 + (40 - Math.floor(k / 41)) * 0.5),
    };
    const bad: Carmap = {
      ...example(),
      backdrop: [
        { at: [500, 500], w: 0, d: 10, h: 500, color: 'red' },
      ],
    };
    const errs = problems(bad);
    expect(errs).toEqual(expect.arrayContaining([
      expect.stringContaining('backdrop[0].w'),
      expect.stringContaining('backdrop[0].h'),
      expect.stringContaining('backdrop[0].color'),
    ]));

    const src: Carmap = {
      ...example(),
      relief: slope,
      backdrop: [
        { at: [500, 300], w: 12, d: 8, h: 10, yaw: 45, color: '#c87450', roof: '#8d7e70' },
        { at: [-1200, 900], w: 24, d: 18, h: 40, yaw: 180, color: '#e8dcc8', roof: '#9a938a' },
      ],
    };
    expect(problems(src)).toEqual([]);
    const built = build(src);
    expect(built.backdrop).toHaveLength(2);
    // Base is sunk into slopes so boxes never float, while top preserves exact height
    expect(built.backdrop![0].y1 - built.backdrop![0].y0).toBeCloseTo(15, 1); // 10m + min(5, 5)
    expect(built.backdrop![1].y1 - built.backdrop![1].y0).toBeCloseTo(45, 1); // 40m + min(20, 5)

    // Packed encode/decode round-trip
    const encoded = encode(built);
    const decoded = cityFrom(JSON.parse(JSON.stringify(encoded)));
    expect(decoded.backdrop).toHaveLength(2);
    expect(decoded.backdrop![0]).toMatchObject({ w: 12, d: 8, c: '#c87450', r: '#8d7e70' });
    expect(decoded.backdrop![1]).toMatchObject({ w: 24, d: 18, c: '#e8dcc8', r: '#9a938a' });

    // Maps without backdrop omit the field cleanly
    const plainEncoded = encode(build(example()));
    expect('backdrop' in plainEncoded).toBe(false);
  });

  it('tints sea-level horizon water blue while keeping land green and expanding horizon to 4 km', () => {
    const seaRelief = {
      area: [-200, -200, 200, 200] as [number, number, number, number],
      columns: 21,
      rows: 21,
      heights: Array.from({ length: 21 * 21 }, (_, k) => ((k % 21) < 6 ? 0 : 10)),
    };
    const seaHorizon = {
      area: [-4500, -4500, 4500, 4500] as [number, number, number, number],
      columns: 41,
      rows: 41,
      heights: Array.from({ length: 41 * 41 }, (_, k) => ((k % 41) < 15 ? 0 : 35)),
    };
    const map = build({ ...example(), relief: seaRelief, horizon: seaHorizon });
    const h = map.horizon!;
    const spanX = (h.columns - 1) * h.step;
    expect(spanX).toBeGreaterThanOrEqual(8000);
    // Ocean palette entries exist on coastal horizon
    expect(h.palette).toEqual(expect.arrayContaining(['#245d84', '#1f5378']));
    const blueIdx = new Set([h.palette.indexOf('#245d84'), h.palette.indexOf('#1f5378')]);
    // In game coordinates +X is west (last columns of h), -X is east (first columns of h).
    // seaHorizon has 0 m in its western columns (col < 15 -> +X) and 35 m in its eastern columns (-X).
    const rows = h.heights.length / h.columns;
    const midRow = Math.floor(rows / 2);
    expect(blueIdx.has(h.tints[midRow * h.columns + h.columns - 2])).toBe(true);
    expect(blueIdx.has(h.tints[midRow * h.columns + 2])).toBe(false);
  });

  it('CityGround.sample(x, z, out) matches allocating sample(x, z) bit-for-bit across flat and hilly maps', async () => {
    const citeMap = await readCity(new Blob([readFileSync(new URL('../public/maps/cite.bin', import.meta.url))]));
    const flatGround = new CityGround(citeMap);
    const scratch = createGroundSample();
    const normalRef = scratch.normal;
    for (let i = 0; i < 200; i++) {
      const x = citeMap.start.x + ((i * 37) % 160) - 80;
      const z = citeMap.start.z + ((i * 53) % 160) - 80;
      const alloc = flatGround.sample(x, z);
      const reused = flatGround.sample(x, z, scratch);
      expect(reused).toBe(scratch);
      expect(reused.normal).toBe(normalRef);
      expect(reused.height).toBeCloseTo(alloc.height, 10);
      expect(reused.normal.distanceTo(alloc.normal)).toBeLessThan(1e-10);
      expect(reused.grip).toBe(alloc.grip);
      expect(reused.drag).toBe(alloc.drag);
      expect(reused.kind).toBe(alloc.kind);
      expect(reused.kerb).toBeUndefined();
    }

    // Hilly map: kerb object is allocated once and mutated in-place
    const slope = {
      area: [-200, -200, 200, 200] as [number, number, number, number],
      columns: 41,
      rows: 41,
      heights: Array.from({ length: 41 * 41 }, (_, k) => 10 + (40 - Math.floor(k / 41)) * 0.4 + (k % 41) * 0.1),
    };
    const hilly = new CityGround(build({ ...example(), relief: slope }));
    const hScratch = createGroundSample();
    hilly.sample(0, 0, hScratch);
    const kerbRef = hScratch.kerb;
    expect(kerbRef).toBeDefined();
    for (let i = 0; i < 80; i++) {
      const x = ((i * 23) % 120) - 60;
      const z = ((i * 29) % 120) - 60;
      const alloc = hilly.sample(x, z);
      const reused = hilly.sample(x, z, hScratch);
      expect(reused.kerb).toBe(kerbRef);
      expect(reused.height).toBeCloseTo(alloc.height, 10);
      expect(reused.normal.distanceTo(alloc.normal)).toBeLessThan(1e-10);
      expect(reused.kerb!.height).toBeCloseTo(alloc.kerb!.height, 10);
      expect(reused.kerb!.slope).toBeCloseTo(alloc.kerb!.slope, 10);
    }
    expect(new Vector3().copy(hScratch.normal).length()).toBeCloseTo(1, 5);
  });

  it('landing() preserves `this` binding when world.open is a class prototype method (like City)', async () => {
    const citeMap = await readCity(new Blob([readFileSync(new URL('../public/maps/cite.bin', import.meta.url))]));
    const ground = new CityGround(citeMap);
    const obstacles = new ObstacleSet(cityWalls(citeMap, ground));
    class ProtoWorld {
      readonly ground = ground;
      readonly obstacles = obstacles;
      readonly streets = citeMap.streets;
      readonly chart = { bounds: citeMap.bounds, background: '', paint() {}, labels: [], north: true };
      open(x: number, z: number, country = false) {
        return country ? this.ground.kindAt(x, z) > 0 : this.ground.paved(x, z);
      }
    }
    const pose = landing(new ProtoWorld(), citeMap.start.x, citeMap.start.z);
    expect(pose).not.toBeNull();
    expect(Math.hypot(pose!.x - citeMap.start.x, pose!.z - citeMap.start.z)).toBeLessThan(15);
  });

  it('Mesher.drape & drapeConvex keep steep rubble UVs 1:1 metre scale far from origin without stretching', () => {
    // Steep curved embankment located ~900 m from origin (like Ladeira dos Tabajaras)
    const x0 = 840, z0 = -420, step = 2.5, cols = 25, rows = 25;
    const heights = new Array<number>(cols * rows);
    for (let j = 0; j < rows; j++) {
      const z = z0 + j * step;
      for (let i = 0; i < cols; i++) {
        const x = x0 + i * step;
        const dx = x - (x0 + 30), dz = z - (z0 + 30);
        // Steep curved dome/bank: slope ~2.0 (steep > WALL) with rotating gradient around ~900 m radius
        heights[j * cols + i] = Math.max(0, 45 - Math.hypot(dx, dz) * 1.9);
      }
    }
    const terrain = new Terrain({ x0, z0, step, columns: cols, heights, tints: heights.map(() => 0), palette: ['#5a7440'] });
    const mesher = new Mesher();
    const quad: [number, number][] = [[x0 + 10, z0 + 10], [x0 + 50, z0 + 10], [x0 + 50, z0 + 50], [x0 + 10, z0 + 50]];
    mesher.drape('walk', [quad], terrain, KERB, new THREE.Color(1, 1, 1));
    mesher.drapeConvex('walk', [[x0 + 18, z0 + 18], [x0 + 42, z0 + 18], [x0 + 42, z0 + 42], [x0 + 18, z0 + 42]], terrain, KERB, new THREE.Color(1, 1, 1));

    const rubbleMat = new THREE.MeshStandardMaterial({ vertexColors: true });
    const otherMat = new THREE.MeshStandardMaterial({ vertexColors: false });
    const fakeMaterials = ((name: string) => (name === 'rubble' ? rubbleMat : otherMat)) as unknown as Materials;
    const group = new THREE.Group();
    mesher.build(fakeMaterials, group);

    let steepTris = 0;
    let maxRatioU = 0;
    let maxRatioV = 0;
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || mesh.material !== rubbleMat) return;
      const g = mesh.geometry;
      const pos = g.getAttribute('position');
      const uv = g.getAttribute('uv');
      const idx = g.getIndex()!;
      for (let t = 0; t < idx.count; t += 3) {
        steepTris++;
        const verts = [idx.getX(t), idx.getX(t + 1), idx.getX(t + 2)];
        for (let e = 0; e < 3; e++) {
          const a = verts[e], b = verts[(e + 1) % 3];
          const dpos = Math.hypot(pos.getX(b) - pos.getX(a), pos.getY(b) - pos.getY(a), pos.getZ(b) - pos.getZ(a));
          if (dpos < 1e-4) continue;
          const du = Math.abs(uv.getX(b) - uv.getX(a));
          const dv = Math.abs(uv.getY(b) - uv.getY(a));
          if (du / dpos > maxRatioU) maxRatioU = du / dpos;
          if (dv / dpos > maxRatioV) maxRatioV = dv / dpos;
          expect(du).toBeLessThanOrEqual(dpos * 1.5);
          expect(dv).toBeLessThanOrEqual(dpos * 1.5);
        }
      }
      g.dispose();
    });
    rubbleMat.dispose();
    otherMat.dispose();
    expect(steepTris).toBeGreaterThan(200);
    expect(maxRatioU).toBeLessThanOrEqual(1.01);
    expect(maxRatioV).toBeLessThanOrEqual(1.01);
  });

  it('has solid ground at the edge of the map and beyond it', () => {
    const ground = new CityGround(build({ ...example(), relief: { area: [-900, -900, 900, 900], columns: 2, rows: 2, heights: [3, 3, 3, 3] } }));
    for (let x = -800; x <= 800; x += 3.3) {
      for (let z = -800; z <= 800; z += 13.1) {
        const { height, normal } = ground.sample(x, z);
        if (!Number.isFinite(height + normal.x + normal.y + normal.z)) throw new Error(`no ground at ${x}, ${z}`);
      }
    }
  });
});
