import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { airThickness, Lens } from '../src/render/lens';
import { takeLate } from '../src/render/late';
import { PLANAR_UNIFORMS, PlanarReflection } from '../src/render/planarReflection';
import {
  beginGpuFrame,
  COST,
  effectiveCost,
  isHeavyShadowFrame,
  markHeavyShadowFrame,
} from '../src/render/quality';
import { copyMaterial } from '../src/render/shaders';
import { expose } from '../src/render/weathered';
import { VolumetricBeams } from '../src/render/volumetricBeams';


function createMockRenderer() {
  let currentTarget: THREE.WebGLRenderTarget | null = null;
  const renderer = {
    extensions: { has: () => true },
    capabilities: { isWebGL2: true },
    coordinateSystem: THREE.WebGLCoordinateSystem,
    xr: { enabled: false },
    shadowMap: { enabled: true, autoUpdate: true, needsUpdate: true },
    getRenderTarget: vi.fn(() => currentTarget),
    setRenderTarget: vi.fn((t: THREE.WebGLRenderTarget | null) => {
      currentTarget = t;
    }),
    clear: vi.fn(),
    render: vi.fn(),
  };
  return renderer as unknown as THREE.WebGLRenderer & {
    getRenderTarget: ReturnType<typeof vi.fn>;
    setRenderTarget: ReturnType<typeof vi.fn>;
    clear: ReturnType<typeof vi.fn>;
    render: ReturnType<typeof vi.fn>;
  };
}

afterEach(() => {
  PLANAR_UNIFORMS.uPlanarMap.value = null;
  PLANAR_UNIFORMS.uPlanarOn.value = 0;
  beginGpuFrame();
});

describe('cinematic quality budgets (planarReflection & bloom)', () => {
  it('enables planarReflection (512) and bloom (true) on Desktop High only', () => {
    const desktopHigh = effectiveCost('high', false);
    expect(desktopHigh).toBe(COST.high);
    expect(desktopHigh.planarReflection).toBe(512);
    expect(desktopHigh.bloom).toBe(true);
  });

  it('disables planarReflection and bloom on Desktop Low and all Handheld profiles', () => {
    const desktopLow = effectiveCost('low', false);
    const mobileLow = effectiveCost('low', true);
    const mobileHigh = effectiveCost('high', true);

    expect(desktopLow.planarReflection).toBe(0);
    expect(desktopLow.bloom).toBe(false);

    expect(mobileLow.planarReflection).toBe(0);
    expect(mobileLow.bloom).toBe(false);

    expect(mobileHigh.planarReflection).toBe(0);
    expect(mobileHigh.bloom).toBe(false);
  });

  it('tracks per-frame heavy shadow pacing flag cleanly', () => {
    beginGpuFrame();
    expect(isHeavyShadowFrame()).toBe(false);
    markHeavyShadowFrame();
    expect(isHeavyShadowFrame()).toBe(true);
    beginGpuFrame();
    expect(isHeavyShadowFrame()).toBe(false);
  });
});

describe('PlanarReflection & PLANAR_UNIFORMS lifecycle', () => {
  it('starts disabled by default before any capture', () => {
    expect(PLANAR_UNIFORMS.uPlanarOn.value).toBe(0);
    expect(PLANAR_UNIFORMS.uPlanarMap.value).toBeNull();
  });

  it('captures mirrored scene, respects skip/underwater guards, restores state, and resets uniforms on dispose()', () => {
    const renderer = createMockRenderer();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 5000);
    camera.position.set(10, 4.5, 20);
    camera.lookAt(10, 1, 0);
    const waterMesh = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial());
    waterMesh.position.y = 0;

    takeLate();
    const planar = new PlanarReflection(renderer, 0, 512);
    // What tilts its near plane has its shader made while the map loads: it was built in the middle of a crash
    expect(takeLate().children.map((o) => ((o as THREE.Mesh).material as THREE.Material).colorWrite)).toEqual([false]);
    expect(planar.target.width).toBe(512);
    expect(planar.target.height).toBe(512);

    // Skipping before first capture keeps uPlanarOn = 0 and does not render
    planar.update(scene, camera, waterMesh, true);
    expect(PLANAR_UNIFORMS.uPlanarOn.value).toBe(0);
    expect(renderer.render).not.toHaveBeenCalled();

    // Active render populates uPlanarMap, activates uPlanarOn, and restores renderer/mesh flags
    planar.update(scene, camera, waterMesh, false);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(PLANAR_UNIFORMS.uPlanarOn.value).toBe(1);
    expect(PLANAR_UNIFORMS.uPlanarMap.value).toBe(planar.target.texture);
    expect(waterMesh.visible).toBe(true);
    expect(renderer.shadowMap.autoUpdate).toBe(true);
    expect(renderer.shadowMap.needsUpdate).toBe(true);

    // It hangs on the world, so every other frame can do without a new one
    planar.update(scene, camera, waterMesh, false);
    expect(renderer.render).toHaveBeenCalledTimes(1);

    // Skipping on a heavy shadow frame preserves previous valid reflection without re-rendering
    planar.update(scene, camera, waterMesh, true);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(PLANAR_UNIFORMS.uPlanarOn.value).toBe(1);

    // Camera below water plane skips rendering safely
    camera.position.set(10, -0.5, 20);
    planar.update(scene, camera, waterMesh, false);
    expect(renderer.render).toHaveBeenCalledTimes(1);

    // resize() updates dimensions and clears active flag until next capture
    planar.resize(256);
    expect(planar.target.width).toBe(256);
    expect(PLANAR_UNIFORMS.uPlanarOn.value).toBe(0);

    // dispose() resets shared uniforms cleanly (e.g. when leaving a water map or switching to Low)
    camera.position.set(10, 4.5, 20);
    planar.update(scene, camera, waterMesh, false);
    expect(PLANAR_UNIFORMS.uPlanarOn.value).toBe(1);
    planar.dispose();
    expect(PLANAR_UNIFORMS.uPlanarOn.value).toBe(0);
    expect(PLANAR_UNIFORMS.uPlanarMap.value).toBeNull();

    waterMesh.geometry.dispose();
    (waterMesh.material as THREE.Material).dispose();
  });

  it('leaves out what no wave could show: a car that stands where the mirror does not look', () => {
    const renderer = createMockRenderer();
    const scene = new THREE.Scene();
    const car = new THREE.Group();
    car.add(new THREE.Mesh(new THREE.BoxGeometry(2, 1, 4), new THREE.MeshBasicMaterial()));
    scene.add(car);
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 5000);
    camera.position.set(0, 4, 0);
    camera.lookAt(0, 2, -40);
    const planar = new PlanarReflection(renderer, 0, 512);
    planar.mover = { root: car, reach: 3 };
    const drawn: THREE.Object3D[] = [];
    renderer.render.mockImplementation((s: THREE.Scene) => { drawn.length = 0; s.traverseVisible((o) => { drawn.push(o); }); });
    car.position.set(0, 0, 60);
    planar.update(scene, camera, new THREE.Object3D());
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.includes(car)).toBe(false);
    expect(car.visible).toBe(true);
    car.position.set(0, 0, -20);
    for (let i = 0; i < 6; i++) planar.update(scene, camera, new THREE.Object3D());
    expect(drawn.includes(car)).toBe(true);
    planar.dispose();
  });

  it('draws only the part of the mirrored picture that lies over water, with fewer dots for less of it', () => {
    const renderer = createMockRenderer();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 5000);
    camera.position.set(10, 4.5, 20);
    camera.rotation.set(-0.1, 0.4, 0, 'YXZ');
    camera.updateMatrixWorld();
    const water = new THREE.Object3D();
    const planar = new PlanarReflection(renderer, 0, 512);
    // A strip of water to the left, below the horizon
    const span = new THREE.Vector4(-0.9, -0.8, -0.3, -0.2);
    const dots = () => planar.target.width * planar.target.height;
    planar.update(scene, camera, water, false, [], span);
    const little = dots();
    expect(little).toBeLessThan((512 * 512) / 2);
    const at = new THREE.Vector3(), seen = new THREE.Vector4();
    for (const x of [-0.9, -0.6, -0.3]) for (const y of [-0.8, -0.5, -0.2]) {
      // Where the line of sight meets the water
      at.set(x, y, 0.5).unproject(camera).sub(camera.position);
      at.multiplyScalar(-camera.position.y / at.y).add(camera.position);
      seen.set(at.x, at.y, at.z, 1).applyMatrix4(PLANAR_UNIFORMS.uPlanarMatrix.value);
      const [u, v] = [seen.x / seen.w, seen.y / seen.w];
      for (const share of [u, v]) { expect(share).toBeGreaterThan(0.03); expect(share).toBeLessThan(0.97); }
      // What stands over the water is mirrored below it: further down in the mirror's picture, which stands on its head
      seen.set(at.x, 1, at.z, 1).applyMatrix4(PLANAR_UNIFORMS.uPlanarMatrix.value);
      expect(seen.y / seen.w).toBeLessThan(v);
    }
    // More water, more dots, at once; and never more than before all this
    span.set(-1, -1, 1, 0.1);
    for (let i = 0; i < 6; i++) planar.update(scene, camera, water, false, [], span);
    expect(dots()).toBeGreaterThan(little);
    expect(dots()).toBeLessThanOrEqual(512 * 512);
    // Less water: it waits a while before it lets go of them
    span.set(-0.9, -0.8, -0.3, -0.2);
    for (let i = 0; i < 6; i++) planar.update(scene, camera, water, false, [], span);
    expect(dots()).toBeGreaterThan(little);
    for (let i = 0; i < 400; i++) planar.update(scene, camera, water, false, [], span);
    expect(dots()).toBe(little);
    planar.dispose();
  });
});

describe('VolumetricBeams across Alpine, Quattro, and RB19', () => {
  const carIds: CarId[] = ['a110', 'quattro', 'rb19'];

  it.each(carIds)('attaches 4 volumetric cones in car-local space and hides completely in clear midday (%s)', (id) => {
    const beams = new VolumetricBeams(CAR_SPECS[id]);
    // Left and right share a draw call, ahead and behind each have their own
    const spans = beams.group.children.map((o) => new THREE.Box3().setFromBufferAttribute((o as THREE.Mesh).geometry.attributes.position as THREE.BufferAttribute));
    expect(spans).toHaveLength(2);
    for (const { min, max } of spans) expect(max.x).toBeCloseTo(-min.x, 3);
    expect(spans[0].min.z).toBeGreaterThan(1);
    expect(spans[1].max.z).toBeLessThan(-1);
    expect(beams.group.visible).toBe(false);

    // Clear midday (night=0, rain=0, clear haze=airThickness(1), brake=0, lamps off) -> 0 draw calls
    beams.update(0, 0, airThickness(1), 0, false);
    expect(beams.group.visible).toBe(false);

    // Dusk with lamps on -> clearly visible
    beams.update(0.55, 0, airThickness(1), 0, true);
    expect(beams.group.visible).toBe(true);

    // Pitch night with lamps on -> clearly visible
    beams.update(1, 0, airThickness(1), 0, true);
    expect(beams.group.visible).toBe(true);

    // Daytime mist (low visibility far = 0.055) -> clearly visible
    beams.update(0, 0, airThickness(0.055), 0, true);
    expect(beams.group.visible).toBe(true);

    // Rainstorm with braking -> clearly visible
    beams.update(0, 0.85, airThickness(0.15), 1, true);
    expect(beams.group.visible).toBe(true);

    // Back to clear midday -> hides again
    beams.update(0, 0, airThickness(1), 0, false);
    expect(beams.group.visible).toBe(false);

    // Clean disposal does not throw
    expect(() => beams.dispose()).not.toThrow();
  });
});

describe('Lens bloom flag wiring', () => {
  it('accepts cost.bloom in constructor and can be switched while driving', () => {
    const renderer = createMockRenderer();
    const sun = new THREE.DirectionalLight();
    const highCost = effectiveCost('high', false);
    const mobileHighCost = effectiveCost('high', true);

    const desktopLens = new Lens(renderer, sun, 3, highCost.air, highCost.blur, highCost.bloom);
    expect(desktopLens.bloom).toBe(true);
    desktopLens.bloom = false;
    expect(desktopLens.bloom).toBe(false);
    desktopLens.bloom = true;
    expect(desktopLens.bloom).toBe(true);
    desktopLens.dispose();

    const mobileLens = new Lens(renderer, sun, 4, mobileHighCost.air, mobileHighCost.blur, mobileHighCost.bloom);
    expect(mobileLens.bloom).toBe(false);
    mobileLens.dispose();
  });
});

it('does not weather a copy of a material twice', () => {
  const steel = new THREE.MeshStandardMaterial();
  expose(steel, { soaks: true });
  const copy = copyMaterial(steel);
  const hook = copy.onBeforeCompile;
  expose(copy);
  expect(copy.onBeforeCompile).toBe(hook);
});
