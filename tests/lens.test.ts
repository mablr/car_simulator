import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Vehicle } from '../src/physics/vehicle';
import { CLIMATE, type Daylight } from '../src/render/climate';
import { toSheet } from '../src/render/grade';
import { airThickness, bloomStrength, Lens, shutter } from '../src/render/lens';
import { sightUniforms } from '../src/render/pass';
import { COST } from '../src/render/quality';
import { type Lamps, WetMirror } from '../src/render/wetMirror';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { sightline } from '../src/world/sightline';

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
    properties: { get: () => ({}) },
    render: vi.fn((scene: THREE.Scene, camera: THREE.Camera) => {
      // An empty one only holds a row of passes together
      if (scene.onAfterRender === THREE.Object3D.prototype.onAfterRender) targetsDrawn.push(currentTarget);
      else (scene.onAfterRender as (...a: unknown[]) => void)(renderer, scene, camera);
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
  const setUp = (bloom: boolean, shade = false, steady = false) => {
    const { renderer, bufSize, targetsDrawn } = createMockRenderer(1280, 720);
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 5000);
    camera.updateMatrixWorld();
    const lens = new Lens(renderer, new THREE.DirectionalLight(), 3, 12, 8, bloom, shade, steady);
    const inside = lens as unknown as { pyramid: THREE.WebGLRenderTarget[]; eye: THREE.WebGLRenderTarget; flat?: THREE.WebGLRenderTarget; show: { material: THREE.ShaderMaterial }; corners?: { soft: THREE.WebGLRenderTarget }; steady?: { picture: THREE.WebGLRenderTarget; aside: THREE.Vector2 }; whole?: THREE.WebGLRenderTarget };
    const draw = (sunY = 0.64) => {
      targetsDrawn.length = 0;
      lens.render(new THREE.Scene(), camera, makeCar(), makeLight(sunY), 'chase', 1 / 60);
      return targetsDrawn.slice();
    };
    return { lens, inside, draw, bufSize, camera, renderer };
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
    expect([inside.corners!.soft.width, inside.corners!.soft.height]).toEqual([640, 360]);
    lens.airy = false;
    expect(draw()).toHaveLength(2);
  });

  it('adds up over time: half the dots, a finished picture as large as the screen, and no enlarging', () => {
    const { lens, inside, draw } = setUp(false, false, true);
    lens.scale = 0.7;
    // Nothing to lay over it, so no pass for that
    const first = draw(), second = draw();
    expect(first).toEqual([lens.sheet, first[1], null]);
    expect([lens.sheet.width, first[1]!.width, first[1]!.height]).toEqual([896, 1280, 720]);
    // Two pictures take turns
    expect(second[1]).not.toBe(first[1]);
    expect(inside.steady!.picture).toBe(second[1]);
    lens.scale = 0.5;
    draw();
    expect([lens.sheet.width, inside.steady!.picture.width]).toEqual([640, 1280]);
  });

  it('looks beside the last picture each time, evenly, and leaves the camera as it was', () => {
    const { inside, draw, camera, renderer } = setUp(false, false, true);
    const before = camera.projectionMatrix.clone();
    const seen: number[][] = [];
    vi.mocked(renderer.render).mockImplementation((_scene, c) => { if (c === camera) seen.push([c.projectionMatrix.elements[8], c.projectionMatrix.elements[9]]); });
    for (let i = 0; i < 16; i++) draw();
    expect(camera.projectionMatrix.equals(before)).toBe(true);
    expect(seen).toHaveLength(16);
    expect(new Set(seen.map(String)).size).toBeGreaterThanOrEqual(8);
    // Never further than half a dot, and on average nowhere
    for (const [x, y] of seen) { expect(Math.abs(x) * 640).toBeLessThanOrEqual(0.5); expect(Math.abs(y) * 360).toBeLessThanOrEqual(0.5); }
    expect(Math.abs(seen.reduce((s, [x]) => s + x * 640, 0) / 16)).toBeLessThan(0.08);
    expect(inside.steady!.aside.length()).toBeLessThan(0.71);
  });

  it('makes the shaders of rain, night and enlarging before the drive, on the targets they will draw on', () => {
    const { lens, renderer, inside, bufSize } = setUp(true, true);
    const made = new Map<string, THREE.WebGLRenderTarget | null>();
    Object.assign(renderer, { compile: (scene: THREE.Scene) => made.set(((scene.children[0] as THREE.Mesh).material as THREE.ShaderMaterial).name, renderer.getRenderTarget()) });
    lens.warm();
    expect([...made.keys()].sort()).toEqual(['Air', 'AirEven', 'Corners', 'CornersEven', 'Enlarge', 'Lens', 'Nearest', 'Star', 'WetMirror', 'WetMirrorEven']);
    expect(made.get('Enlarge')).toBeNull();
    expect(made.get('Lens')).toBe(inside.flat);
    expect(made.get('CornersEven')).toBe(inside.corners!.soft);
    expect(bufSize.width).toBe(1280);
    expect(renderer.getRenderTarget()).toBeNull();
  });

  it('disposes of everything', () => {
    const { lens, inside } = setUp(true, true);
    const spies = [lens.sheet, inside.eye, inside.corners!.soft, ...inside.pyramid].map((t) => vi.spyOn(t, 'dispose'));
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

it('sees past the end of a wall and over it, but not through it, and through trees', () => {
  const wall = (heading: number) => new Obstacle({ kind: 'box', half: new THREE.Vector3(0.5, 3, 10) }, new THREE.Vector3(20, 3, 0), { heading });
  const tree = new Obstacle({ kind: 'cylinder', radius: 0.4, half: 3 }, new THREE.Vector3(8, 3, 0));
  const from = new THREE.Vector3(0, 0.1, 0), clear = sightline(new ObstacleSet([wall(0), tree]));
  expect(clear(from, new THREE.Vector3(60, 5, 0))).toBe(false);
  expect(clear(from, new THREE.Vector3(18, 5, 0))).toBe(true);
  expect(clear(from, new THREE.Vector3(60, 25, 0))).toBe(true);
  expect(clear(from, new THREE.Vector3(60, 5, 40))).toBe(true);
  // Turned by a quarter it lies along the way: 10 to 30 m, half a metre to both sides
  const along = sightline(new ObstacleSet([wall(Math.PI / 2)]));
  expect(along(new THREE.Vector3(20, 1, -5), new THREE.Vector3(20, 1, 5))).toBe(false);
  expect(along(new THREE.Vector3(0, 1, 1), new THREE.Vector3(60, 1, 1))).toBe(true);
});

describe('lamps in the wet road', () => {
  const lamps = Array.from({ length: 60 }, (_, i) => [((i % 6) - 2.5) * 12, -i * 4] as [number, number]);
  const pick = (night: number, shine?: number[], clear?: Lamps['clear']) => {
    CLIMATE.uNight.value = night;
    const mirror = new WetMirror(sightUniforms(null), new THREE.Texture());
    mirror.street = { at: lamps, heightAt: () => 0, tall: 4, shine, clear };
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 1.5, 0);
    camera.updateMatrixWorld();
    const inside = mirror as unknown as { choose(c: THREE.Camera, toCar: THREE.Matrix4): number; lamps: THREE.Vector4[] };
    return { many: inside.choose(camera, new THREE.Matrix4()), lamps: inside.lamps, again: () => inside.choose(camera, new THREE.Matrix4()) };
  };

  it('picks the nearest ones ahead, brightest close by, and lets the last fade out', () => {
    const { many, lamps: chosen } = pick(1);
    expect(many).toBe(12);
    const at = chosen.map((l) => Math.hypot(l.x, l.z + 30));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // Height above the eye, as the camera sees it
    expect(chosen[0].y).toBeCloseTo(2.5, 5);
    expect(chosen[0].w).toBeGreaterThan(0);
    expect(chosen[11].w).toBeCloseTo(0, 5);
  });

  it('has none by day, and none where the lamp is broken', () => {
    expect(pick(0).many).toBe(0);
    expect(pick(1, lamps.map(() => 0)).many).toBe(0);
  });

  it('shows no lamp through a house, and lets it come and go softly', () => {
    let open = false;
    const looks: number[] = [];
    const { lamps: chosen, again } = pick(1, undefined, (from, to) => {
      looks.push(from.z);
      // Looked for from the road between the eye and the lamp, not from the eye
      expect(from.y).toBeCloseTo(0.1);
      expect(Math.abs(from.z)).toBeLessThan(Math.abs(to.z));
      return open;
    });
    expect(chosen.every((l) => l.w === 0)).toBe(true);
    expect(looks).toHaveLength(12);
    again();
    expect(looks).toHaveLength(14);
    open = true;
    const seen = Array.from({ length: 60 }, () => (again(), chosen[0].w));
    expect(Math.max(...seen.map((w, i) => w - (seen[i - 1] ?? 0)))).toBeLessThan(42 * 0.16);
    expect(seen.at(-1)).toBeCloseTo(42, 0);
  });
});
