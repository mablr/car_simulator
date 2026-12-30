import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { airThickness, Lens } from '../src/render/lens';
import { PLANAR_UNIFORMS, PlanarReflection } from '../src/render/planarReflection';
import {
  beginGpuFrame,
  COST,
  effectiveCost,
  isHeavyShadowFrame,
  markHeavyShadowFrame,
} from '../src/render/quality';
import {
  installSoftShadows,
  resetSoftShadows,
  SOFT_SHADOW_DESKTOP_TAPS,
  SOFT_SHADOW_HANDHELD_TAPS,
} from '../src/render/softShadows';
import { copyMaterial } from '../src/render/shaders';
import { expose } from '../src/render/weathered';
import { VolumetricBeams } from '../src/render/volumetricBeams';

const STOCK_SHADOWMAP_CHUNK = THREE.ShaderChunk.shadowmap_pars_fragment;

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
  resetSoftShadows();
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

describe('installSoftShadows desktop vs handheld integration', () => {
  it('is idempotent per mode and switches cleanly between desktop and handheld without corrupting chunks', () => {
    installSoftShadows(false);
    const desktopChunk = THREE.ShaderChunk.shadowmap_pars_fragment;
    expect(desktopChunk).toContain('SOFT_SHADOWS_VOGEL_IGN_DESKTOP_9');
    expect(desktopChunk).toContain('float getShadow(');
    expect(desktopChunk).toContain('contactDepth');
    const desktopTaps = desktopChunk.match(/shadowCoord\.z\s*\)\s*\)\s*\*\s*0\.\d+/g)?.length ?? 0;
    expect(desktopTaps).toBe(SOFT_SHADOW_DESKTOP_TAPS);

    // Calling again is a strict no-op
    installSoftShadows(false);
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(desktopChunk);

    // Switching to handheld replaces desktop chunk cleanly with 4-tap rotated disk
    installSoftShadows(true);
    const handheldChunk = THREE.ShaderChunk.shadowmap_pars_fragment;
    expect(handheldChunk).toContain('SOFT_SHADOWS_VOGEL_IGN_HANDHELD_4');
    expect(handheldChunk).not.toContain('SOFT_SHADOWS_VOGEL_IGN_DESKTOP_9');
    expect(handheldChunk).not.toContain('contactDepth');
    const pcfStart = handheldChunk.indexOf('#if defined( SHADOWMAP_TYPE_PCF )');
    const pcfEnd = handheldChunk.indexOf('#elif defined( SHADOWMAP_TYPE_VSM )', pcfStart);
    const handheldFetches = handheldChunk.slice(pcfStart, pcfEnd).match(/texture\(\s*shadowMap\b/g)?.length ?? 0;
    expect(handheldFetches).toBe(SOFT_SHADOW_HANDHELD_TAPS);

    // Idempotent in handheld mode too
    installSoftShadows(true);
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(handheldChunk);

    // Restores stock chunk identically on reset
    resetSoftShadows();
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(STOCK_SHADOWMAP_CHUNK);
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

    const planar = new PlanarReflection(renderer, 0, 512);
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
});

describe('VolumetricBeams across Alpine, Quattro, and RB19', () => {
  const carIds: CarId[] = ['a110', 'quattro', 'rb19'];

  it.each(carIds)('attaches 4 volumetric cones in car-local space and hides completely in clear midday (%s)', (id) => {
    const beams = new VolumetricBeams(CAR_SPECS[id]);
    expect(beams.group.children.length).toBe(4);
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
