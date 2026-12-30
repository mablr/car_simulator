import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Vehicle } from '../src/physics/vehicle';
import { CLIMATE, type Daylight } from '../src/render/climate';
import { toSheet } from '../src/render/grade';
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
    near: 1,
    far: 1,
    bounce: 1,
  };
}

function makeCar(): Vehicle {
  return {
    position: new THREE.Vector3(0, 0.5, 0),
    orientation: new THREE.Quaternion(),
    wheels: [1, 1, -1, -1].map((z) => ({ onGround: true, contact: new THREE.Vector3(0, 0, z) })),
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

describe('the sheet and what is made of it', () => {
  const setUp = (bloom: boolean, shade = false) => {
    const { renderer, bufSize, targetsDrawn } = createMockRenderer(1280, 720);
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 5000);
    camera.updateMatrixWorld();
    const lens = new Lens(renderer, new THREE.DirectionalLight(), 3, 12, 8, bloom, shade);
    const inside = lens as unknown as { pyramid: THREE.WebGLRenderTarget[]; eye: THREE.WebGLRenderTarget; flat?: THREE.WebGLRenderTarget; show: { material: THREE.ShaderMaterial }; corners?: THREE.WebGLRenderTarget };
    const draw = (sunY = 0.64) => {
      targetsDrawn.length = 0;
      lens.render(new THREE.Scene(), camera, makeCar(), makeLight(sunY), 'chase', 1 / 60);
      return targetsDrawn.slice();
    };
    return { lens, inside, draw, bufSize };
  };

  it('keeps light as light: a small format with room above white, finished in one pass', () => {
    const { lens, draw } = setUp(false);
    expect(lens.sheet.texture.type).toBe(THREE.UnsignedInt101111Type);
    expect(lens.sheet.texture.colorSpace).toBe(THREE.LinearSRGBColorSpace);
    // No shadow map yet, so no light in the air either
    expect(draw()).toEqual([lens.sheet, null]);
  });

  it('works through the pyramid for glare and light meter, and leaves it out when asked to', () => {
    const { lens, inside, draw, bufSize } = setUp(true);
    const { pyramid, eye } = inside;
    expect(draw()).toEqual([lens.sheet, ...pyramid, eye, ...pyramid.slice(0, -1).reverse(), null]);
    expect(pyramid.map((t) => [t.width, t.height])).toEqual([[320, 180], [160, 90], [80, 45], [40, 23], [20, 12]]);
    bufSize.set(1921, 1081);
    draw();
    expect([pyramid[0].width, pyramid[0].height]).toEqual([481, 271]);
    lens.bloom = false;
    expect(draw()).toEqual([lens.sheet, null]);
  });

  it('draws fewer dots than the screen has, and enlarges them in a pass of its own', () => {
    const { lens, inside, draw } = setUp(false);
    lens.scale = 0.6;
    expect(draw()).toEqual([lens.sheet, inside.flat, null]);
    expect([lens.sheet.width, lens.sheet.height, inside.flat!.width]).toEqual([768, 432, 768]);
    lens.scale = 1;
    expect(draw()).toEqual([lens.sheet, null]);
  });

  it('looks for corners on half the dots, until the machine is too slow for it', () => {
    const { lens, inside, draw } = setUp(false, true);
    expect(draw()).toHaveLength(4);
    expect([inside.corners!.width, inside.corners!.height]).toEqual([640, 360]);
    lens.airy = false;
    expect(draw()).toHaveLength(2);
  });

  it('disposes of everything', () => {
    const { lens, inside } = setUp(true, true);
    const spies = [lens.sheet, inside.eye, inside.corners!, ...inside.pyramid].map((t) => vi.spyOn(t, 'dispose'));
    lens.dispose();
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
  });
});

it('spreads about twice as much light in the lens when it is dark, low or wet', () => {
  const noon = bloomStrength(0.64, 0, 0);
  expect(noon).toBeLessThan(0.05);
  for (const [sun, night, rain] of [[0.191, 0, 0], [0.62, 0.55, 0], [0.62, 1, 0], [0.64, 0, 0.62], [0.62, 1, 1]]) {
    expect(bloomStrength(sun, night, rain)).toBeGreaterThan(noon * 1.7);
    expect(bloomStrength(sun, night, rain)).toBeLessThanOrEqual(0.1);
  }
});

it('writes light down without losing the sun, and in order', () => {
  expect(toSheet(0.4)).toBe(0.4);
  expect(toSheet(1)).toBeCloseTo(1, 6);
  expect(toSheet(5000)).toBeLessThan(10);
  expect(Math.exp(toSheet(5000) - 1)).toBeCloseTo(5000, 0);
  expect(toSheet(-1)).toBe(0);
});
