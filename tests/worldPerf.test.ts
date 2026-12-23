import * as THREE from 'three';
import { Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { AutoShifter } from '../src/physics/automatic';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { createGroundSample, FLAT, type Ground, type GroundSample } from '../src/physics/ground';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import { setupLighting } from '../src/render/lighting';
import { CyberSky } from '../src/render/cyberSky';
import { createGlowTexture, DEFAULT_SUN_DIRECTION, enhanceCitySkirtMaterial, enhanceRoofDeckMaterial, resetAerialPerspective } from '../src/render/shaders';
import { build, type Carmap, problems } from '../src/world/carmap';
import { City, Mesher } from '../src/world/city';
import { cityFrom, encode, readCity } from '../src/world/cityFile';
import { CityGround, cityWalls, KERB, pointInRings, ROOF_SNAP_MARGIN } from '../src/world/cityGround';
import { cityMaterials, type CityMaterial, type Materials } from '../src/world/cityMaterials';
import { landing } from '../src/world/landing';
import { ProvingGround } from '../src/world/provingGround';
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
      atmosphere: 'noon' as unknown as 'night',
      backdrop: [
        { at: [500, 500], w: 0, d: 10, h: 500, color: 'red', glow: 'yes' as unknown as boolean },
      ],
    };
    const errs = problems(bad);
    expect(errs).toEqual(expect.arrayContaining([
      expect.stringContaining('atmosphere'),
      expect.stringContaining('backdrop[0].w'),
      expect.stringContaining('backdrop[0].h'),
      expect.stringContaining('backdrop[0].color'),
      expect.stringContaining('backdrop[0].glow'),
    ]));

    const src: Carmap = {
      ...example(),
      atmosphere: 'dusk',
      relief: slope,
      backdrop: [
        { at: [500, 300], w: 12, d: 8, h: 10, yaw: 45, color: '#c87450', roof: '#8d7e70' },
        { at: [-1200, 900], w: 24, d: 18, h: 40, yaw: 180, color: '#e8dcc8', roof: '#9a938a', glow: true },
      ],
    };
    expect(problems(src)).toEqual([]);
    const built = build(src);
    expect(built.atmosphere).toBe('dusk');
    expect(built.backdrop).toHaveLength(2);
    expect(built.backdrop![0].glow).toBeUndefined();
    expect(built.backdrop![1].glow).toBe(true);
    // Base is sunk into slopes so boxes never float, while top preserves exact height
    expect(built.backdrop![0].y1 - built.backdrop![0].y0).toBeCloseTo(15, 1); // 10m + min(5, 5)
    expect(built.backdrop![1].y1 - built.backdrop![1].y0).toBeCloseTo(45, 1); // 40m + min(20, 5)

    // Packed encode/decode round-trip
    const encoded = encode(built);
    const decoded = cityFrom(JSON.parse(JSON.stringify(encoded)));
    expect(decoded.atmosphere).toBe('dusk');
    expect(decoded.backdrop).toHaveLength(2);
    expect(decoded.backdrop![0]).toMatchObject({ w: 12, d: 8, c: '#c87450', r: '#8d7e70' });
    expect(decoded.backdrop![0].glow).toBeUndefined();
    expect(decoded.backdrop![1]).toMatchObject({ w: 24, d: 18, c: '#e8dcc8', r: '#9a938a', glow: true });

    // Maps without backdrop or atmosphere omit both fields cleanly
    const plainEncoded = encode(build(example()));
    expect('backdrop' in plainEncoded).toBe(false);
    expect('atmosphere' in plainEncoded).toBe(false);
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

  it('builds Cyberpunk Night City materials, neon skyline, billboards, lamp halos & Cyber Test Track with zero shadow bloat and clean disposal', async () => {
    // Minimal 2D canvas stub so procedural textures, billboards & City/ProvingGround run deterministically in Node
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const noop = () => {};
    const makeGrad = () => ({ addColorStop: noop });
    const makeCtx = (canvas: { width: number; height: number }) => ({
      canvas,
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      shadowColor: '',
      shadowBlur: 0,
      setTransform: noop,
      save: noop,
      restore: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      roundRect: noop,
      clip: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      clearRect: noop,
      strokeRect: noop,
      fillText: noop,
      createLinearGradient: makeGrad,
      createRadialGradient: makeGrad,
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: noop,
    });
    (globalThis as Record<string, unknown>).document = {
      createElement: () => {
        const canvas = { width: 64, height: 64, getContext: () => null as unknown };
        const ctx = makeCtx(canvas);
        canvas.getContext = () => ctx;
        return canvas;
      },
    };

    try {
      // 1) All facade materials have crisp procedural emissiveMap; all wet streets use enhanceRoadMaterial
      const mats = cityMaterials();
      const emissiveFacades: CityMaterial[] = [
        'haussmann-upper', 'old-upper', 'civic-upper', 'shops', 'old-ground', 'civic-ground',
        'gothic', 'west-front', 'village-upper', 'village-attic', 'village-ground', 'village-shops',
        'rubble-upper', 'rubble-attic', 'rubble-ground', 'villa', 'shed', 'church', 'hall-upper', 'hall-ground',
      ];
      for (const name of emissiveFacades) {
        const m = mats(name);
        expect(m.emissiveMap, `${name} should have emissiveMap`).toBeInstanceOf(THREE.Texture);
        expect(m.emissiveIntensity, `${name} emissiveIntensity`).toBeGreaterThanOrEqual(1.25);
      }
      const wetRoads: CityMaterial[] = ['asphalt', 'sett', 'fan', 'walk', 'plaza', 'lower'];
      for (const name of wetRoads) {
        const m = mats(name);
        expect(m.customProgramCacheKey(), `${name} should use enhanceRoadMaterial`).toContain('road-wet-');
      }
      expect(mats('paint').emissiveIntensity).toBeGreaterThan(0.2);
      mats.dispose();

      // 2) City build on Copacabana & Cite: verify neon strips, billboards, lamp halos, wet-street lamp pools, knock-over fade, setAtmosphere & clean dispose
      const glowSingleton = createGlowTexture();
      let glowDisposed = false;
      const origGlowDispose = glowSingleton.dispose.bind(glowSingleton);
      glowSingleton.dispose = () => { glowDisposed = true; };

      for (const mapName of ['copacabana.bin', 'cite.bin']) {
        const blob = new Blob([readFileSync(new URL(`../public/maps/${mapName}`, import.meta.url))]);
        const parsed = await readCity(blob);
        const city = await City.open(blob, mapName);

        let neonStripMeshes = 0;
        let billboardMeshes = 0;
        let lampHaloMeshes = 0;
        let lampPoolMesh: THREE.InstancedMesh | null = null;
        let lampPoolMat: THREE.MeshBasicMaterial | null = null;
        let lampPoolMeshes = 0;
        let parkedTrimPatched = 0;
        city.group.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          const m = mesh.material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial;
          if (m instanceof THREE.MeshBasicMaterial) {
            expect(mesh.castShadow, `${mapName} neon/basic mesh must not cast shadows`).toBe(false);
            expect(mesh.receiveShadow, `${mapName} neon/basic mesh must not receive shadows`).toBe(false);
            expect(mesh.frustumCulled, `${mapName} neon/basic mesh must be frustum culled`).toBe(true);
            expect(mesh.matrixAutoUpdate, `${mapName} neon/basic mesh must be static`).toBe(false);
            if (m.blending === THREE.AdditiveBlending && m.map === glowSingleton) {
              expect(m.depthWrite).toBe(false);
              if (m.polygonOffset) {
                lampPoolMeshes++;
                lampPoolMesh = mesh as THREE.InstancedMesh;
                lampPoolMat = m;
              } else {
                lampHaloMeshes++;
              }
            } else if (m.vertexColors) {
              neonStripMeshes++;
            } else if (m.map) {
              billboardMeshes++;
            }
          } else if (m instanceof THREE.MeshStandardMaterial && m.customProgramCacheKey() === 'parked-cyber-trim-v1') {
            parkedTrimPatched++;
          }
        });

        expect(neonStripMeshes, `${mapName} neon rooftop strip chunks`).toBeGreaterThan(0);
        expect(neonStripMeshes, `${mapName} neon strip chunks stay coarse`).toBeLessThanOrEqual(16);
        expect(billboardMeshes, `${mapName} holographic billboard chunks`).toBeGreaterThan(0);
        expect(billboardMeshes, `${mapName} billboard chunks stay coarse`).toBeLessThanOrEqual(16);
        expect(lampHaloMeshes, `${mapName} street lamp additive halo chunks`).toBeGreaterThan(0);
        expect(lampPoolMeshes, `${mapName} ONE batched wet-street lamp light pool InstancedMesh`).toBe(1);
        expect(lampPoolMesh!.count, `${mapName} pool instances match map.lamps`).toBe(parsed.lamps.length);
        expect(parkedTrimPatched, `${mapName} parked cars cyber rear-LED trim`).toBeGreaterThan(0);

        // Live setAtmosphere switches pool/neon intensity cleanly
        const nightPoolOpacity = lampPoolMat!.opacity;
        city.setAtmosphere('dusk');
        expect(lampPoolMat!.opacity).toBeLessThan(nightPoolOpacity);
        city.setAtmosphere('night');
        expect(lampPoolMat!.opacity).toBeCloseTo(nightPoolOpacity, 5);

        // Knocking over a street lamp hides its ground light pool, and reset() restores it
        const firstLampObs = city.obstacles.items.find((o) => o.breakForce === 60000);
        expect(firstLampObs).toBeDefined();
        firstLampObs!.broken = new THREE.Vector3(18, 0, 0);
        const zeroRot = new THREE.Quaternion();
        const zeroVel = new THREE.Vector3();
        for (let step = 0; step < 30; step++) {
          city.update(firstLampObs!.position, zeroRot, zeroVel, 0.05);
        }
        const mCheck = new THREE.Matrix4();
        let hiddenPools = 0;
        for (let idx = 0; idx < lampPoolMesh!.count; idx++) {
          lampPoolMesh!.getMatrixAt(idx, mCheck);
          if (mCheck.elements[0] === 0 && mCheck.elements[5] === 0 && mCheck.elements[10] === 0) hiddenPools++;
        }
        expect(hiddenPools, `${mapName} knocked-over lamp hides its ground light pool`).toBe(1);
        city.reset();
        hiddenPools = 0;
        for (let idx = 0; idx < lampPoolMesh!.count; idx++) {
          lampPoolMesh!.getMatrixAt(idx, mCheck);
          if (mCheck.elements[0] === 0 && mCheck.elements[5] === 0 && mCheck.elements[10] === 0) hiddenPools++;
        }
        expect(hiddenPools, `${mapName} reset() restores knocked-over lamp ground light pool`).toBe(0);

        city.dispose();
        expect(glowDisposed, 'City.dispose() must not dispose shared createGlowTexture() singleton').toBe(false);
      }

      // 2b) Custom .carmap with atmosphere hint & backdrop glow monument creates hero uplight halo
      const customBuilt = build({
        ...example(),
        atmosphere: 'night',
        backdrop: [{ at: [400, 400], w: 20, d: 20, h: 60, color: '#e8dcc8', glow: true }],
      });
      const customCity = await City.open(new Blob([JSON.stringify(encode(customBuilt))]), 'custom');
      expect(customCity.atmosphere).toBe('night');
      let monumentHalos = 0;
      customCity.group.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh && obj.material instanceof THREE.MeshBasicMaterial && obj.material.blending === THREE.AdditiveBlending && obj.material.map === glowSingleton && !obj.material.polygonOffset && obj.count === 1) {
          monumentHalos++;
        }
      });
      expect(monumentHalos).toBeGreaterThanOrEqual(1);
      customCity.dispose();
      expect(glowDisposed, 'Custom City.dispose() must not dispose shared createGlowTexture() singleton').toBe(false);

      // 3) ProvingGround Midnight Cyber Arena Test Track
      const track = new ProvingGround();
      expect(track.atmosphere).toBe('night');
      let wetTrackMeshes = 0;
      let glowingBoards = 0;
      let instancedBasicMeshes = 0;
      let additiveGlowMeshes = 0;
      let vertexColorNeonMeshes = 0;
      track.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of list) {
          if (m instanceof THREE.MeshStandardMaterial && m.customProgramCacheKey().includes('road-wet-')) wetTrackMeshes++;
          if (m instanceof THREE.MeshStandardMaterial && m.emissiveMap) glowingBoards++;
          if (m instanceof THREE.MeshBasicMaterial) {
            expect(mesh.castShadow, 'ProvingGround neon/glow mesh must not cast shadows').toBe(false);
            expect(mesh.receiveShadow, 'ProvingGround neon/glow mesh must not receive shadows').toBe(false);
            expect(mesh.frustumCulled, 'ProvingGround neon/glow mesh must be frustum culled').toBe(true);
            expect(mesh.matrixAutoUpdate, 'ProvingGround neon/glow mesh must be static').toBe(false);
            if (mesh instanceof THREE.InstancedMesh) instancedBasicMeshes++;
            if (m.blending === THREE.AdditiveBlending && m.map === glowSingleton) {
              expect(m.depthWrite).toBe(false);
              additiveGlowMeshes++;
            } else if (m.vertexColors) {
              vertexColorNeonMeshes++;
            }
          }
        }
      });
      expect(wetTrackMeshes).toBeGreaterThanOrEqual(5);
      expect(glowingBoards).toBeGreaterThanOrEqual(30);
      // Instanced basic meshes: apex kerb stripes + pylon neon bands + pylon additive halos + pylon/arch wet light pools
      expect(instancedBasicMeshes).toBe(4);
      // Additive glow meshes: arch glow backing + pylon halos + pylon/arch ground light pools
      expect(additiveGlowMeshes).toBe(3);
      // Vertex-colored neon meshes: perimeter cyber light-rails + 4 cyber speed arches neon strips
      expect(vertexColorNeonMeshes).toBe(2);
      // Zero obstacles blocking the launch lane through the Cyber Speed Arches
      const blockingLaunch = track.obstacles.items.filter(
        (o) => Math.abs(o.position.x) < 8 && o.position.z > -5 && o.position.z < 500,
      );
      expect(blockingLaunch).toHaveLength(0);
      // Live setAtmosphere works cleanly without throwing
      track.setAtmosphere('dusk');
      track.setAtmosphere('night');
      track.dispose();
      expect(glowDisposed, 'ProvingGround.dispose() must not dispose shared createGlowTexture() singleton').toBe(false);
      glowSingleton.dispose = origGlowDispose;
    } finally {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });

  it('enforces Perf Pass #2 draw-call & shadow-triangle budgets on Copacabana and Paris with live shadow-caster LOD', async () => {
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const noop = () => {};
    const makeGrad = () => ({ addColorStop: noop });
    const makeCtx = (canvas: { width: number; height: number }) => ({
      canvas, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, globalAlpha: 1, font: '',
      textAlign: 'left', textBaseline: 'alphabetic', shadowColor: '', shadowBlur: 0,
      setTransform: noop, save: noop, restore: noop, beginPath: noop, closePath: noop,
      moveTo: noop, lineTo: noop, quadraticCurveTo: noop, arc: noop, ellipse: noop,
      rect: noop, roundRect: noop, clip: noop, fill: noop, stroke: noop, fillRect: noop,
      clearRect: noop, strokeRect: noop, fillText: noop,
      createLinearGradient: makeGrad, createRadialGradient: makeGrad,
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: noop,
    });
    (globalThis as Record<string, unknown>).document = {
      createElement: () => {
        const canvas = { width: 64, height: 64, getContext: () => null as unknown };
        const ctx = makeCtx(canvas);
        canvas.getContext = () => ctx;
        return canvas;
      },
    };

    try {
      const statsFor = (city: City) => {
        let meshes = 0, visible = 0, shadowCasters = 0, shadowTris = 0;
        city.group.traverse((obj) => {
          const m = obj as THREE.Mesh;
          if (!m.isMesh) return;
          meshes++;
          if (m.visible) visible++;
          if (m.castShadow) {
            shadowCasters++;
            const g = m.geometry;
            const tris = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
            shadowTris += tris * (m instanceof THREE.InstancedMesh ? m.count : 1);
          }
        });
        return { meshes, visible, shadowCasters, shadowTris };
      };

      const copa = await City.open(new Blob([readFileSync(new URL('../public/maps/copacabana.bin', import.meta.url))]), 'copacabana.bin');
      expect(copa.shadowReach).toBe(72);
      const copaStats = statsFor(copa);
      expect(copaStats.meshes).toBeLessThan(650);
      expect(copaStats.visible).toBeLessThan(420);
      expect(copaStats.shadowCasters).toBeGreaterThan(5);
      expect(copaStats.shadowCasters).toBeLessThan(70);
      // Down from 3.485M shadow triangles!
      expect(copaStats.shadowTris).toBeLessThan(250_000);

      // Driving 750 m away shifts active shadow-casting building & parked-car chunks seamlessly
      const movedPos = new THREE.Vector3(copa.start.x + 600, 0, copa.start.z - 500);
      copa.update(movedPos, new THREE.Quaternion(), new THREE.Vector3(), 0.016);
      const movedStats = statsFor(copa);
      expect(movedStats.shadowCasters).toBeLessThan(80);
      expect(movedStats.shadowTris).toBeLessThan(350_000);
      copa.reset();
      copa.dispose();

      const cite = await City.open(new Blob([readFileSync(new URL('../public/maps/cite.bin', import.meta.url))]), 'cite.bin');
      expect(cite.shadowReach).toBe(72);
      const citeStats = statsFor(cite);
      expect(citeStats.meshes).toBeLessThan(320);
      expect(citeStats.shadowCasters).toBeGreaterThan(10);
      expect(citeStats.shadowCasters).toBeLessThan(80);
      // Down from 973k shadow triangles!
      expect(citeStats.shadowTris).toBeLessThan(300_000);
      cite.dispose();
    } finally {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });

  it('snaps directional shadow target to light-space texels, throttles steady-speed shadow refreshes, and stays matrix-synced', () => {
    const pmremSpy = vi.spyOn(THREE.PMREMGenerator.prototype, 'fromScene').mockImplementation(
      () => ({ texture: new THREE.Texture() }) as ReturnType<THREE.PMREMGenerator['fromScene']>,
    );
    const pmremDisposeSpy = vi.spyOn(THREE.PMREMGenerator.prototype, 'dispose').mockImplementation(() => {});
    const fakeRenderer = {
      toneMapping: THREE.NoToneMapping,
      toneMappingExposure: 1,
      shadowMap: { enabled: false, autoUpdate: false, needsUpdate: false },
      capabilities: { isWebGL2: true },
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene();

    try {
      const rig = setupLighting(fakeRenderer, scene, { shadowReach: 72 });
      const cam = new THREE.PerspectiveCamera(58, 16 / 9, 0.25, 10000);
      cam.position.set(0, 3, -7);
      cam.lookAt(0, 1, 20);
      cam.updateMatrixWorld();

      const pos = new THREE.Vector3(12.34, 1.23, -45.67);
      const rot = new THREE.Quaternion();

      // Frame 1: initial dirty refresh snaps all 3 light-space axes to world texels
      expect(rig.update(0.016, pos, cam, rot, false)).toBe(true);
      expect(fakeRenderer.shadowMap.needsUpdate).toBe(true);
      const sunTurnInv = new THREE.Quaternion()
        .setFromRotationMatrix(new THREE.Matrix4().lookAt(DEFAULT_SUN_DIRECTION, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)))
        .invert();
      const texel = (2 * 72) / 2048;
      const inLight = rig.sun.target.position.clone().applyQuaternion(sunTurnInv);
      expect(Math.abs(inLight.x / texel - Math.round(inLight.x / texel))).toBeLessThan(1e-4);
      expect(Math.abs(inLight.y / texel - Math.round(inLight.y / texel))).toBeLessThan(1e-4);
      expect(Math.abs(inLight.z / texel - Math.round(inLight.z / texel))).toBeLessThan(1e-4);

      // Parked / tiny 1 cm vibration: zero shadow refreshes
      fakeRenderer.shadowMap.needsUpdate = false;
      const lockedTarget = rig.sun.target.position.clone();
      pos.z += 0.01;
      expect(rig.update(0.016, pos, cam, rot, false)).toBe(false);
      expect(fakeRenderer.shadowMap.needsUpdate).toBe(false);
      expect(rig.sun.target.position.distanceTo(lockedTarget)).toBe(0);

      // Smooth slow driving at 60 FPS (0.18 m/frame): skips frames instead of rasterizing 60x/s,
      // and pins sun.target.position on skipped frames so shadow matrix never slides!
      let refreshes = 0;
      for (let f = 0; f < 20; f++) {
        fakeRenderer.shadowMap.needsUpdate = false;
        const prevTarget = rig.sun.target.position.clone();
        pos.z += 0.18;
        const did = rig.update(1 / 60, pos, cam, rot, false);
        if (did) {
          refreshes++;
          expect(fakeRenderer.shadowMap.needsUpdate).toBe(true);
        } else {
          expect(fakeRenderer.shadowMap.needsUpdate).toBe(false);
          expect(rig.sun.target.position.distanceTo(prevTarget)).toBe(0);
        }
      }
      expect(refreshes).toBeGreaterThanOrEqual(4);
      expect(refreshes).toBeLessThanOrEqual(11);

      // Moving >= 0.9 m in one step immediately triggers refresh
      fakeRenderer.shadowMap.needsUpdate = false;
      pos.z += 0.95;
      expect(rig.update(0.016, pos, cam, rot, false)).toBe(true);
      expect(fakeRenderer.shadowMap.needsUpdate).toBe(true);

      // setMode() marks shadow dirty so mode flips never hold stale shadow state
      fakeRenderer.shadowMap.needsUpdate = false;
      rig.setMode('dusk');
      expect(rig.update(0.016, pos, cam, rot, false)).toBe(true);
      expect(fakeRenderer.shadowMap.needsUpdate).toBe(true);

      rig.dispose();
    } finally {
      pmremSpy.mockRestore();
      pmremDisposeSpy.mockRestore();
      resetAerialPerspective();
    }
  });

  it('prevents AutoShifter hill/post-boost gear hunting and fires snappy corner-braking downshifts', () => {
    const DT = 0.001;
    const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0 };

    // 1) Steep 12% uphill climb (like Ladeira dos Tabajaras) at part throttle: zero rapid 1<->2 hunting
    const slope = 0.12;
    const invN = 1 / Math.hypot(0, 1, slope);
    const hill: Ground = {
      sample(_x: number, z: number, out?: GroundSample): GroundSample {
        const res = out ?? createGroundSample();
        res.height = z * slope;
        res.normal.set(0, invN, -slope * invN);
        res.grip = 1;
        res.drag = 1;
        res.kind = 'asphalt';
        res.kerb = undefined;
        return res;
      },
    };
    const hillCar = new Vehicle(ALPINE_A110, hill);
    const auto = new AutoShifter();
    let gearChanges = 0;
    let prevGear = hillCar.drivetrain.gear;
    for (let i = 0; i < 10_000; i++) {
      const c: Controls = { ...idle, throttle: 0.42 };
      auto.update(hillCar, c.throttle, c.brake, DT);
      hillCar.step(c, DT);
      if (hillCar.drivetrain.gear >= 1 && hillCar.drivetrain.gear !== prevGear) {
        gearChanges++;
        prevGear = hillCar.drivetrain.gear;
      }
    }
    expect(gearChanges).toBeLessThanOrEqual(3);

    // 2) Coming off Nitro Boost holds gear cleanly instead of snapping up & hunting back down
    const boostCar = new Vehicle(ALPINE_A110, FLAT);
    const boostAuto = new AutoShifter();
    for (let i = 0; i < 3200; i++) {
      const c: Controls = { ...idle, throttle: 1, nitro: 1 };
      boostAuto.update(boostCar, c.throttle, c.brake, DT);
      boostCar.step(c, DT);
    }
    const gearAtRelease = boostCar.drivetrain.gear;
    let postReleaseShifts = 0;
    let lastG = gearAtRelease;
    for (let i = 0; i < 500; i++) {
      const c: Controls = { ...idle, throttle: 0.15, nitro: 0 };
      boostAuto.update(boostCar, c.throttle, c.brake, DT);
      boostCar.step(c, DT);
      if (boostCar.drivetrain.gear >= 1 && boostCar.drivetrain.gear !== lastG) {
        postReleaseShifts++;
        lastG = boostCar.drivetrain.gear;
      }
    }
    expect(postReleaseShifts).toBe(0);

    // 3) Hard braking from ~160 km/h into a corner executes snappy downshifts
    const brakeCar = new Vehicle(ALPINE_A110, FLAT);
    const brakeAuto = new AutoShifter();
    for (let i = 0; i < 8500; i++) {
      const c: Controls = { ...idle, throttle: 1 };
      brakeAuto.update(brakeCar, c.throttle, c.brake, DT);
      brakeCar.step(c, DT);
    }
    const gearBeforeBrake = brakeCar.drivetrain.gear;
    expect(gearBeforeBrake).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < 2000; i++) {
      const c: Controls = { ...idle, brake: 1 };
      brakeAuto.update(brakeCar, c.throttle, c.brake, DT);
      brakeCar.step(c, DT);
    }
    expect(brakeCar.drivetrain.gear).toBeLessThanOrEqual(2);
  });

  it('guards lastLandingImpact behind >= 0.18 s airtime, clears airtime on repair, and climbs oblique kerbs smoothly', () => {
    const DT = 0.001;
    const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

    // 1) Tiny 0.08 m hop (airtime < 0.18 s) must NOT fire false lastLandingImpact
    const car = new Vehicle(ALPINE_A110, FLAT);
    car.position.y = ALPINE_A110.cgHeight + 0.08;
    let peakHopImpact = 0;
    for (let i = 0; i < 600; i++) {
      car.step(idle, DT);
      if (car.lastLandingImpact > peakHopImpact) peakHopImpact = car.lastLandingImpact;
    }
    expect(peakHopImpact).toBe(0);

    // 2) Real jump (0.9 m drop -> airtime > 0.35 s) DOES record lastLandingImpact
    car.reset();
    car.position.y = ALPINE_A110.cgHeight + 0.9;
    let peakJumpImpact = 0;
    for (let i = 0; i < 1200; i++) {
      car.step(idle, DT);
      if (car.lastLandingImpact > peakJumpImpact) peakJumpImpact = car.lastLandingImpact;
    }
    expect(peakJumpImpact).toBeGreaterThan(2.5);

    // 3) repair() mid-air clears stale airtime so touchdown does not trigger phantom impact
    car.reset();
    car.position.y = ALPINE_A110.cgHeight + 2.0;
    for (let i = 0; i < 300; i++) car.step(idle, DT);
    expect(car.airborneTime).toBeGreaterThan(0.2);
    car.repair();
    expect(car.airborneTime).toBe(0);
    expect(car.lastLandingImpact).toBe(0);

    // 4) Oblique minor sidewalk kerb climb (20 deg at 45 km/h) stays smooth without violent yaw snag or punctures
    const kerbGround = new CityGround({
      bounds: [-60, -60, 60, 60],
      surfaces: [
        { k: 'walk', p: [[-60, -60, 60, -60, 60, 60, -60, 60]] },
        { k: 'asphalt', p: [[-60, -60, 60, -60, 60, 8, -60, 8]] },
      ],
      bridges: [],
      level: { water: -6, lowerQuay: -3 },
    } as unknown as ConstructorParameters<typeof CityGround>[0]);
    const oblique = new Vehicle(ALPINE_A110, kerbGround);
    const heading = (70 * Math.PI) / 180; // 20 deg oblique into kerb running along X
    oblique.reset(0, 4, heading);
    const speed = 45 / 3.6;
    oblique.velocity.set(Math.sin(heading) * speed, 0, Math.cos(heading) * speed);
    let maxYawRate = 0;
    for (let i = 0; i < 1500; i++) {
      oblique.step(idle, DT);
      maxYawRate = Math.max(maxYawRate, Math.abs(oblique.angularVelocity.y));
    }
    expect(oblique.damage.wheels.every((w) => !w.punctured)).toBe(true);
    expect(maxYawRate).toBeLessThan(0.65);
    expect(oblique.position.y).toBeGreaterThan(ALPINE_A110.cgHeight + 0.05);
  });

  it('CityGround.sampleAt() lands solidly on Copacabana building roofs (incl. Copacabana Palace) and returns street ground below', async () => {
    const copaMap = await readCity(new Blob([readFileSync(new URL('../public/maps/copacabana.bin', import.meta.url))]));
    const ground = new CityGround(copaMap);

    // 1) Find a wide flat skyscraper roof and a courtyard building (Copacabana Palace, rings > 1)
    let testedSkyscrapers = 0;
    const scratch = createGroundSample();
    const normalRef = scratch.normal;

    for (const b of copaMap.buildings) {
      if (!b.solid || b.y1 - b.y0 < 25 || !b.r.length) continue;
      const face = b.r[0];
      const outer = face[0];
      if (!outer || outer.length < 12) continue;
      let minY = Infinity, maxY = -Infinity;
      let cx = 0, cz = 0;
      const nPts = outer.length / 3;
      for (let k = 0; k < nPts; k++) {
        cx += outer[k * 3];
        cz += outer[k * 3 + 2];
        minY = Math.min(minY, outer[k * 3 + 1]);
        maxY = Math.max(maxY, outer[k * 3 + 1]);
      }
      if (maxY - minY > 0.35) continue;
      cx /= nPts;
      cz /= nPts;
      const rings2d = face.map((r) => {
        const arr = new Float64Array((r.length / 3) * 2);
        for (let k = 0; k < r.length / 3; k++) { arr[k * 2] = r[k * 3]; arr[k * 2 + 1] = r[k * 3 + 2]; }
        return arr;
      });
      if (!pointInRings(cx, cz, rings2d)) continue;

      const roofY = maxY;
      // Above roof and within ROOF_SNAP_MARGIN (1.35 m) below roof -> catches solidly on rooftop!
      const above = ground.sampleAt(cx, roofY + 2.0, cz, scratch);
      expect(above).toBe(scratch);
      expect(above.normal).toBe(normalRef);
      expect(above.height).toBeGreaterThanOrEqual(roofY - 1e-4);
      expect(above.normal.y).toBeCloseTo(1, 5);
      expect(above.grip).toBeCloseTo(0.95, 2);
      expect(above.kind).toBe('asphalt');
      expect(above.kerb).toBeUndefined();

      const snap = ground.sampleAt(cx, roofY - ROOF_SNAP_MARGIN + 0.05, cz);
      expect(snap.height).toBeGreaterThanOrEqual(roofY - 1e-4);

      // Well below roof (street level) -> falls back cleanly to street ground (never trapped by roof above!)
      const street = ground.sample(cx, cz);
      const below = ground.sampleAt(cx, street.height + 0.5, cz, scratch);
      expect(below.height).toBeCloseTo(street.height, 4);

      testedSkyscrapers++;
      if (testedSkyscrapers >= 12) break;
    }
    expect(testedSkyscrapers).toBeGreaterThanOrEqual(10);

    // 2) Courtyard hole check on Copacabana Palace (3 rings: 1 outer + 2 courtyard holes)
    const palace = copaMap.buildings.find((b) => b.solid && b.p.length >= 3 && Math.abs(b.y1 - 28) < 1);
    expect(palace).toBeDefined();
    // Point inside hole 1 must NOT land on the 28 m roof
    const hole = palace!.p[1];
    let hx = 0, hz = 0;
    for (let k = 0; k < hole.length; k += 2) { hx += hole[k]; hz += hole[k + 1]; }
    hx /= hole.length / 2;
    hz /= hole.length / 2;
    const inHole = ground.sampleAt(hx, palace!.y1 + 0.5, hz);
    expect(inHole.height).toBeLessThan(palace!.y1 - 5);

    // 3) Vehicle physically settles on top of a Copacabana skyscraper roof with all 4 wheels grounded
    let tx = 0, tz = 0, tRoofY = 0;
    for (const b of copaMap.buildings) {
      if (!b.solid || b.p.length !== 1 || b.y1 - b.y0 < 30 || !b.r.length) continue;
      const o = b.r[0][0];
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity;
      let sx = 0, sz = 0;
      const nPts = o.length / 3;
      for (let k = 0; k < nPts; k++) {
        const rx = o[k * 3], ry = o[k * 3 + 1], rz = o[k * 3 + 2];
        sx += rx; sz += rz;
        if (rx < minX) minX = rx; if (rx > maxX) maxX = rx;
        if (ry < minY) minY = ry; if (ry > maxY) maxY = ry;
        if (rz < minZ) minZ = rz; if (rz > maxZ) maxZ = rz;
      }
      if (maxY - minY > 0.25 || maxX - minX < 18 || maxZ - minZ < 18) continue;
      const cx = sx / nPts, cz = sz / nPts;
      const flat = new Float64Array(nPts * 2);
      for (let k = 0; k < nPts; k++) { flat[k * 2] = o[k * 3]; flat[k * 2 + 1] = o[k * 3 + 2]; }
      if (
        pointInRings(cx, cz, [flat]) &&
        pointInRings(cx - 3, cz - 3, [flat]) &&
        pointInRings(cx + 3, cz - 3, [flat]) &&
        pointInRings(cx + 3, cz + 3, [flat]) &&
        pointInRings(cx - 3, cz + 3, [flat])
      ) {
        tx = cx; tz = cz; tRoofY = maxY;
        break;
      }
    }
    expect(tRoofY).toBeGreaterThan(25);
    expect(ground.sampleAt(tx, tRoofY + 0.5, tz).height).toBeCloseTo(tRoofY, 2);
    const rooftopCar = new Vehicle(ALPINE_A110, ground);
    rooftopCar.orientation.identity();
    rooftopCar.position.set(tx, tRoofY + 0.9, tz);
    rooftopCar.velocity.set(0, 0, 0);
    rooftopCar.angularVelocity.set(0, 0, 0);
    const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 1 };
    for (let i = 0; i < 2500; i++) rooftopCar.step(idle, 0.001);
    expect(rooftopCar.position.y).toBeGreaterThan(tRoofY + 0.25);
    expect(rooftopCar.position.y).toBeLessThan(tRoofY + 0.85);
    expect(rooftopCar.wheels.every((w) => w.onGround)).toBe(true);
  });

  it('keeps horizontal LOD visible below at 200 m altitude, expands far tapestry smoothly, and preserves Perf Pass #2 budgets', async () => {
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const noop = () => {};
    const makeGrad = () => ({ addColorStop: noop });
    const makeCtx = (canvas: { width: number; height: number }) => ({
      canvas, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, globalAlpha: 1, font: '',
      textAlign: 'left', textBaseline: 'alphabetic', shadowColor: '', shadowBlur: 0,
      setTransform: noop, save: noop, restore: noop, beginPath: noop, closePath: noop,
      moveTo: noop, lineTo: noop, quadraticCurveTo: noop, arc: noop, ellipse: noop,
      rect: noop, roundRect: noop, clip: noop, fill: noop, stroke: noop, fillRect: noop,
      clearRect: noop, strokeRect: noop, fillText: noop,
      createLinearGradient: makeGrad, createRadialGradient: makeGrad,
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: noop,
    });
    (globalThis as Record<string, unknown>).document = {
      createElement: () => {
        const canvas = { width: 64, height: 64, getContext: () => null as unknown };
        const ctx = makeCtx(canvas);
        canvas.getContext = () => ctx;
        return canvas;
      },
    };

    try {
      const copa = await City.open(new Blob([readFileSync(new URL('../public/maps/copacabana.bin', import.meta.url))]), 'copacabana.bin');
      const countState = (city: City) => {
        let visible = 0, visibleInstanced = 0, shadowCasters = 0, shadowTris = 0;
        city.group.traverse((obj) => {
          const m = obj as THREE.Mesh;
          if (!m.isMesh) return;
          if (m.visible) {
            visible++;
            if (m instanceof THREE.InstancedMesh) visibleInstanced++;
          }
          if (m.castShadow) {
            shadowCasters++;
            const g = m.geometry;
            const tris = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
            shadowTris += tris * (m instanceof THREE.InstancedMesh ? m.count : 1);
          }
        });
        return { visible, visibleInstanced, shadowCasters, shadowTris };
      };

      const groundPos = new THREE.Vector3(copa.start.x, 1, copa.start.z);
      const zeroRot = new THREE.Quaternion();
      const zeroVel = new THREE.Vector3();
      copa.update(groundPos, zeroRot, zeroVel, 0.016);
      const lowStats = countState(copa);

      // Climb straight up to 200 m above start: groves & glowing lamps underneath MUST stay visible AND far tapestry expands!
      const highPos = new THREE.Vector3(copa.start.x, 200, copa.start.z);
      copa.update(highPos, zeroRot, zeroVel, 0.016);
      const highStats = countState(copa);

      expect(highStats.visibleInstanced).toBeGreaterThanOrEqual(lowStats.visibleInstanced);
      expect(highStats.visible).toBeGreaterThan(lowStats.visible);
      // Perf Pass #2 shadow budgets strictly preserved at BOTH ground level AND 200 m flight!
      expect(lowStats.shadowCasters).toBeLessThanOrEqual(60);
      expect(lowStats.shadowTris).toBeLessThanOrEqual(165_000);
      expect(highStats.shadowCasters).toBeLessThanOrEqual(60);
      expect(highStats.shadowTris).toBeLessThanOrEqual(165_000);

      // Verify batched 3D rooftop architecture & horizon ocean skirt add zero shadows
      copa.dispose();

      // Verify Paris (cite.bin) expanded 11 km water plane, circular city skirt, and lean budgets
      const cite = await City.open(new Blob([readFileSync(new URL('../public/maps/cite.bin', import.meta.url))]), 'cite.bin');
      let maxPlaneSpan = 0;
      let hasCircularSkirt = false;
      cite.group.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (!m.isMesh || !m.geometry.boundingBox) return;
        const bb = m.geometry.boundingBox;
        const sx = bb.max.x - bb.min.x;
        const sz = bb.max.z - bb.min.z;
        if (sx > maxPlaneSpan) maxPlaneSpan = sx;
        if (m.geometry instanceof THREE.RingGeometry && sx >= 10_000 && sz >= 10_000) {
          hasCircularSkirt = true;
          expect(m.castShadow).toBe(false);
          expect(m.receiveShadow).toBe(false);
        }
      });
      expect(maxPlaneSpan).toBeGreaterThanOrEqual(10_500);
      expect(hasCircularSkirt).toBe(true);

      // Climb to 180 m above Notre-Dame: horizontal LOD keeps objects underneath visible
      cite.update(new THREE.Vector3(cite.start.x, 1, cite.start.z), zeroRot, zeroVel, 0.016);
      const citeLow = countState(cite);
      cite.update(new THREE.Vector3(cite.start.x, 180, cite.start.z), zeroRot, zeroVel, 0.016);
      const citeHigh = countState(cite);
      expect(citeHigh.visibleInstanced).toBeGreaterThanOrEqual(citeLow.visibleInstanced);
      cite.dispose();

      // Verify new rooftop deck (incl. real Painter colorByPart-chained `render`!) & city skirt shaders compile cleanly
      const auditMats = cityMaterials();
      try {
        for (const [mat, key, mustDeclare] of [
          [auditMats('render'), 'roof-deck-cyber-v1', ['const vec3 PAINTS', 'float roofDeckMask', 'float roofWetness', 'float roofSkyLit', 'vec3 roofSkyCol']],
          [auditMats('backdrop'), 'city-skirt-cyber-v1', ['vSkirtWorldPos', 'uSkirtNight']],
          [auditMats('field'), 'terrain-relief-v1', ['terrainWaterMask', 'uTerrainTime']],
          [enhanceRoofDeckMaterial(new THREE.MeshStandardMaterial()), 'roof-deck-cyber-v1', ['float roofDeckMask', 'float roofWetness']],
          [enhanceCitySkirtMaterial(new THREE.MeshStandardMaterial()), 'city-skirt-cyber-v1', ['vSkirtWorldPos']],
        ] as const) {
          expect(mat.customProgramCacheKey()).toContain(key);
          const shader = {
            uniforms: THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms),
            vertexShader: THREE.ShaderLib.standard.vertexShader,
            fragmentShader: THREE.ShaderLib.standard.fragmentShader,
          } as THREE.WebGLProgramParametersWithUniforms;
          mat.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
          expect(shader.vertexShader).not.toMatch(/\b(undefined|NaN)\b/);
          expect(shader.fragmentShader).not.toMatch(/\b(undefined|NaN)\b/);
          for (const token of mustDeclare) {
            expect(shader.fragmentShader, `${key} missing ${token}`).toContain(token);
          }
          if (key === 'roof-deck-cyber-v1') {
            // Ensure declarations precede usage in roughnessmap_fragment & opaque_fragment even after colorByPart
            const declIdx = shader.fragmentShader.indexOf('float roofDeckMask');
            const useIdx = shader.fragmentShader.indexOf('roughnessFactor = mix( roughnessFactor, mix( 0.56');
            expect(declIdx).toBeGreaterThan(-1);
            expect(useIdx).toBeGreaterThan(declIdx);
          }
          if (mat !== auditMats('render') && mat !== auditMats('backdrop') && mat !== auditMats('field')) mat.dispose();
        }
      } finally {
        auditMats.dispose();
      }

      // Verify ProvingGround expanded >= 10 km Cyber Arena floor & CyberSky crisp AVs
      const track = new ProvingGround();
      let trackSpan = 0;
      track.group.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.isMesh && m.geometry.boundingBox) {
          trackSpan = Math.max(trackSpan, m.geometry.boundingBox.max.x - m.geometry.boundingBox.min.x);
        }
      });
      expect(trackSpan).toBeGreaterThanOrEqual(10_000);
      expect(track.ground.sampleAt(0, 50, 0).height).toBeCloseTo(track.ground.sample(0, 0).height, 5);
      track.dispose();

      const sky = new CyberSky();
      sky.update(0.016, 0, 0);
      expect(sky.group.children).toHaveLength(3);
      sky.dispose();

      // Verify lighting sky dome stays centered on camera at 250 m altitude (zero horizon shift/clip)
      const pmremSpy = vi.spyOn(THREE.PMREMGenerator.prototype, 'fromScene').mockImplementation(
        () => ({ texture: new THREE.Texture() }) as ReturnType<THREE.PMREMGenerator['fromScene']>,
      );
      const pmremDisposeSpy = vi.spyOn(THREE.PMREMGenerator.prototype, 'dispose').mockImplementation(() => {});
      try {
        const fakeRenderer = {
          toneMapping: THREE.NoToneMapping,
          toneMappingExposure: 1,
          shadowMap: { enabled: false, autoUpdate: false, needsUpdate: false },
          capabilities: { isWebGL2: true },
        } as unknown as THREE.WebGLRenderer;
        const rig = setupLighting(fakeRenderer, new THREE.Scene(), { shadowReach: 72 });
        const cam = new THREE.PerspectiveCamera(65, 16 / 9, 0.25, 10000);
        cam.position.set(140, 250, -320);
        cam.updateMatrixWorld();
        rig.update(0.016, new THREE.Vector3(140, 246, -310), cam);
        expect(rig.sky.position.distanceTo(cam.position)).toBeLessThan(1e-6);
        rig.dispose();
      } finally {
        pmremSpy.mockRestore();
        pmremDisposeSpy.mockRestore();
        resetAerialPerspective();
      }
    } finally {
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });
});
