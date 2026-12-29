import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Vehicle } from '../src/physics/vehicle';
import { CLIMATE, type Daylight } from '../src/render/climate';
import { airThickness, bloomStrength, Lens, shutter } from '../src/render/lens';
import { COST } from '../src/render/quality';

function createMockRenderer(width = 1280, height = 720) {
  let currentTarget: THREE.WebGLRenderTarget | null = null;
  const bufSize = new THREE.Vector2(width, height);
  const targetsDrawn: (THREE.WebGLRenderTarget | null)[] = [];
  const renderer = {
    extensions: { has: () => true },
    capabilities: { isWebGL2: true },
    coordinateSystem: THREE.WebGLCoordinateSystem,
    xr: { enabled: false },
    shadowMap: { enabled: true, autoUpdate: true, needsUpdate: true },
    getDrawingBufferSize: vi.fn((out: THREE.Vector2) => out.copy(bufSize)),
    getRenderTarget: vi.fn(() => currentTarget),
    setRenderTarget: vi.fn((t: THREE.WebGLRenderTarget | null) => {
      currentTarget = t;
    }),
    render: vi.fn(() => {
      targetsDrawn.push(currentTarget);
    }),
  };
  return {
    renderer: renderer as unknown as THREE.WebGLRenderer,
    bufSize,
    targetsDrawn,
    renderSpy: renderer.render,
  };
}

function makeLight(sunY: number): Daylight {
  return {
    toLight: new THREE.Vector3(0.3, sunY, 0.5).normalize(),
    sun: new THREE.Color(1, 0.92, 0.8),
    power: 9.8,
    hemiSky: new THREE.Color(0.68, 0.76, 0.88),
    hemiGround: new THREE.Color(0.48, 0.35, 0.21),
    hemi: 0.84,
    exposure: 0.95,
    haze: new THREE.Color(0.8, 0.85, 0.92),
    scatter: new THREE.Color(1, 0.95, 0.88),
    near: 1,
    far: 1,
    bounce: 1,
  };
}

function makeCar(): Vehicle {
  return {
    position: new THREE.Vector3(0, 0.5, 0),
    orientation: new THREE.Quaternion(),
    speed: 12,
    spec: { id: 'a110', cgHeight: 0.45 },
  } as unknown as Vehicle;
}

afterEach(() => {
  CLIMATE.uNight.value = 0;
  CLIMATE.uRain.value = 0;
});

it('blurs as much on a slow screen as on a fast one', () => {
  // What moves at 10 units a second is drawn out by the same length, whatever the time between frames
  const length = (fps: number) => (10 / fps) * shutter(1 / fps, false);
  expect(length(60)).toBeCloseTo(length(30), 6);
  expect(length(60)).toBeCloseTo(length(90), 6);
});

it('does not blur when the camera jumps, or while time stands still', () => {
  expect(shutter(1 / 60, true)).toBe(0);
  expect(shutter(0, false)).toBe(0);
});

it('has more light hanging in the air the less far one can see', () => {
  expect(airThickness(0.05)).toBeGreaterThan(airThickness(0.2));
  expect(airThickness(0.2)).toBeGreaterThan(airThickness(1));
  expect(Number.isFinite(airThickness(0))).toBe(true);
});

it('asks nothing of a device with low graphics', () => {
  expect([COST.low.air, COST.low.blur]).toEqual([0, 0]);
});

describe('multi-mip HDR bloom pyramid', () => {
  it('lazily allocates 1/4, 1/8, 1/16 HalfFloat targets only when bloom is enabled, resizes cleanly, and disposes all resources', () => {
    const { renderer, bufSize, targetsDrawn } = createMockRenderer(1280, 720);
    const sun = new THREE.DirectionalLight();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 5000);
    camera.updateMatrixWorld();
    const car = makeCar();
    const light = makeLight(0.64);

    // Start with bloom disabled: zero bloom targets allocated or drawn
    const lens = new Lens(renderer, sun, 3, 12, 8, false);
    const internals = lens as unknown as {
      bloom4A?: THREE.WebGLRenderTarget;
      bloom4B?: THREE.WebGLRenderTarget;
      bloom8A?: THREE.WebGLRenderTarget;
      bloom8B?: THREE.WebGLRenderTarget;
      bloom16A?: THREE.WebGLRenderTarget;
      bloom16B?: THREE.WebGLRenderTarget;
      bloomExtract?: { dispose: () => void };
      bloomDown?: { dispose: () => void };
      bloomBlur?: { dispose: () => void };
      show: { material: THREE.ShaderMaterial };
    };

    lens.render(scene, camera, car, light, 'chase', 1 / 60);
    expect(internals.bloom4A).toBeUndefined();
    expect(internals.bloom8A).toBeUndefined();
    expect(internals.bloom16A).toBeUndefined();
    expect(internals.show.material.uniforms.uBloomOn.value).toBe(false);
    // Only scene -> sheet and show -> null (no shadow map so no air gather/smooth)
    expect(targetsDrawn.length).toBe(2);

    // Enable bloom via setBloom(true): allocates all 6 HalfFloat targets across 3 mip levels
    targetsDrawn.length = 0;
    lens.setBloom(true);
    expect(lens.bloom).toBe(true);
    lens.render(scene, camera, car, light, 'chase', 1 / 60);

    const targets = [
      internals.bloom4A, internals.bloom4B,
      internals.bloom8A, internals.bloom8B,
      internals.bloom16A, internals.bloom16B,
    ];
    for (const t of targets) {
      expect(t).toBeDefined();
      expect(t!.texture.type).toBe(THREE.HalfFloatType);
      expect(t!.texture.minFilter).toBe(THREE.LinearFilter);
      expect(t!.texture.magFilter).toBe(THREE.LinearFilter);
      expect(t!.texture.generateMipmaps).toBe(false);
      expect(t!.depthBuffer).toBe(false);
    }
    expect([internals.bloom4A!.width, internals.bloom4A!.height]).toEqual([320, 180]);
    expect([internals.bloom8A!.width, internals.bloom8A!.height]).toEqual([160, 90]);
    expect([internals.bloom16A!.width, internals.bloom16A!.height]).toEqual([80, 45]);

    const showU = internals.show.material.uniforms;
    expect(showU.uBloomOn.value).toBe(true);
    expect(showU.uBloom4.value).toBe(internals.bloom4A!.texture);
    expect(showU.uBloom8.value).toBe(internals.bloom8A!.texture);
    expect(showU.uBloom16.value).toBe(internals.bloom16A!.texture);
    // 1 scene->sheet + 9 pyramid passes (extract, 4H, 4V, down8, 8H, 8V, down16, 16H, 16V) + 1 show->null
    expect(targetsDrawn.length).toBe(11);

    // Viewport resize updates all 3 mip levels cleanly (using ceil)
    bufSize.set(1921, 1081);
    lens.render(scene, camera, car, light, 'chase', 1 / 60);
    expect([internals.bloom4A!.width, internals.bloom4A!.height]).toEqual([481, 271]);
    expect([internals.bloom4B!.width, internals.bloom4B!.height]).toEqual([481, 271]);
    expect([internals.bloom8A!.width, internals.bloom8A!.height]).toEqual([241, 136]);
    expect([internals.bloom8B!.width, internals.bloom8B!.height]).toEqual([241, 136]);
    expect([internals.bloom16A!.width, internals.bloom16A!.height]).toEqual([121, 68]);
    expect([internals.bloom16B!.width, internals.bloom16B!.height]).toEqual([121, 68]);

    // Toggling off via setBloom(false) skips bloom passes cleanly
    targetsDrawn.length = 0;
    lens.setBloom(false);
    expect(lens.bloom).toBe(false);
    lens.render(scene, camera, car, light, 'chase', 1 / 60);
    expect(showU.uBloomOn.value).toBe(false);
    expect(targetsDrawn.length).toBe(2);

    // plain === true bypasses the entire Lens pipeline even when bloom is enabled
    targetsDrawn.length = 0;
    lens.setBloom(true);
    lens.plain = true;
    lens.render(scene, camera, car, light, 'chase', 1 / 60);
    expect(targetsDrawn).toEqual([null]);

    // dispose() cleanly disposes all 6 targets and all 3 bloom passes
    const spies = [
      ...targets.map((t) => vi.spyOn(t!, 'dispose')),
      vi.spyOn(internals.bloomExtract!, 'dispose'),
      vi.spyOn(internals.bloomDown!, 'dispose'),
      vi.spyOn(internals.bloomBlur!, 'dispose'),
    ];
    lens.dispose();
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('scales uBloomStrength dynamically from crisp 0.48 midday up to 0.78–0.88 in golden hour, dusk, night, and rain', () => {
    // Clear midday
    expect(bloomStrength(0.64, 0, 0)).toBeCloseTo(0.48, 4);
    // Golden hour (~11 deg elevation, sin(11 deg) ~= 0.191)
    const golden = bloomStrength(0.191, 0, 0);
    expect(golden).toBeGreaterThanOrEqual(0.78);
    expect(golden).toBeLessThanOrEqual(0.88);
    // Dusk (uNight ~= 0.55)
    const dusk = bloomStrength(0.62, 0.55, 0);
    expect(dusk).toBeGreaterThanOrEqual(0.78);
    expect(dusk).toBeLessThanOrEqual(0.88);
    // Night (uNight = 1)
    const night = bloomStrength(0.62, 1, 0);
    expect(night).toBeGreaterThanOrEqual(0.78);
    expect(night).toBeLessThanOrEqual(0.88);
    // Daytime rain (uRain = 0.62)
    const rain = bloomStrength(0.64, 0, 0.62);
    expect(rain).toBeGreaterThanOrEqual(0.78);
    expect(rain).toBeLessThanOrEqual(0.88);
    // Night storm stays bounded at <= 0.88
    const nightStorm = bloomStrength(0.62, 1, 1);
    expect(nightStorm).toBeGreaterThanOrEqual(night);
    expect(nightStorm).toBeLessThanOrEqual(0.88);

    // Verify Lens.render() drives show.material.uniforms.uBloomStrength dynamically
    const { renderer } = createMockRenderer(1280, 720);
    const sun = new THREE.DirectionalLight();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 5000);
    camera.updateMatrixWorld();
    const car = makeCar();
    const lens = new Lens(renderer, sun, 3, 12, 8, true);
    const showU = (lens as unknown as { show: { material: THREE.ShaderMaterial } }).show.material.uniforms;

    CLIMATE.uNight.value = 0;
    CLIMATE.uRain.value = 0;
    lens.render(scene, camera, car, makeLight(0.8), 'chase', 1 / 60);
    expect(showU.uBloomStrength.value).toBeCloseTo(0.48, 4);

    CLIMATE.uNight.value = 1;
    CLIMATE.uRain.value = 0.62;
    lens.render(scene, camera, car, makeLight(0.62), 'chase', 1 / 60);
    expect(showU.uBloomStrength.value).toBeGreaterThanOrEqual(0.82);
    expect(showU.uBloomStrength.value).toBeLessThanOrEqual(0.88);

    lens.dispose();
  });
});
