import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  alcantaraPbr,
  armcoMetalPbr,
  asphaltTrackPbr,
  bakeNormalFromCanvas,
  bakeNormalMap,
  brakeRotorPbr,
  brushedMetalPbr,
  carbonTwillPbr,
  concreteBarrierPbr,
  graniteWallPbr,
  kevlarWeavePbr,
  meshGrillePbr,
  microFlakeNormal,
  paintedKerbPbr,
  perforatedLeatherPbr,
  woodPlankPbr,
  type PbrSet,
} from '../src/render/pbrTextures';
import { Painter } from '../src/world/painter';

function getRgbaData(tex: THREE.Texture): Uint8Array {
  const img = tex.image as { data: Uint8Array; width: number; height: number };
  expect(img).toBeTruthy();
  expect(img.data).toBeInstanceOf(Uint8Array);
  expect(img.width).toBeGreaterThan(0);
  expect(img.height).toBeGreaterThan(0);
  expect(img.data.length).toBe(img.width * img.height * 4);
  return img.data;
}

function normalStats(tex: THREE.Texture) {
  const data = getRgbaData(tex);
  const count = data.length / 4;
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  let minZ = 255;
  for (let i = 0; i < data.length; i += 4) {
    sumX += data[i];
    sumY += data[i + 1];
    sumZ += data[i + 2];
    if (data[i + 2] < minZ) minZ = data[i + 2];
  }
  const meanX = sumX / count;
  const meanY = sumY / count;
  const meanZ = sumZ / count;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < data.length; i += 4) {
    const dx = data[i] - meanX;
    const dy = data[i + 1] - meanY;
    varX += dx * dx;
    varY += dy * dy;
  }
  return {
    meanX,
    meanY,
    meanZ,
    minZ,
    stdX: Math.sqrt(varX / count),
    stdY: Math.sqrt(varY / count),
  };
}

function channelRange(tex: THREE.Texture): { min: number; max: number; mean: number } {
  const data = getRgbaData(tex);
  let min = 255;
  let max = 0;
  let sum = 0;
  const count = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    const v = data[i];
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return { min: min / 255, max: max / 255, mean: sum / (count * 255) };
}

function assertValidPbrSet(set: PbrSet, expectedWrap: THREE.Wrapping = THREE.RepeatWrapping) {
  expect(set.map).toBeInstanceOf(THREE.Texture);
  expect(set.normalMap).toBeInstanceOf(THREE.Texture);
  expect(set.roughnessMap).toBeInstanceOf(THREE.Texture);

  expect(set.map.colorSpace).toBe(THREE.SRGBColorSpace);
  expect(set.normalMap.colorSpace).toBe(THREE.NoColorSpace);
  expect(set.roughnessMap.colorSpace).toBe(THREE.NoColorSpace);

  for (const tex of [set.map, set.normalMap, set.roughnessMap]) {
    expect(tex.wrapS).toBe(expectedWrap);
    expect(tex.wrapT).toBe(expectedWrap);
    expect(tex.generateMipmaps).toBe(true);
    expect(tex.minFilter).toBe(THREE.LinearMipmapLinearFilter);
    expect(tex.magFilter).toBe(THREE.LinearFilter);
    getRgbaData(tex);
  }

  const ns = normalStats(set.normalMap);
  expect(ns.meanZ).toBeGreaterThan(160);
  expect(ns.minZ).toBeGreaterThanOrEqual(128);
  expect(Number.isFinite(ns.stdX) && Number.isFinite(ns.stdY)).toBe(true);
  expect(ns.stdX + ns.stdY).toBeGreaterThan(2.5);
}

describe('Sobel normal map bakers', () => {
  it('bakes flat neutral (128,128,255) normals for a flat heightfield', () => {
    const flat = new Float32Array(16 * 16).fill(0.5);
    const tex = bakeNormalMap(flat, 16, 16, 2.0, true);
    expect(tex.colorSpace).toBe(THREE.NoColorSpace);
    expect(tex.wrapS).toBe(THREE.RepeatWrapping);
    expect(tex.wrapT).toBe(THREE.RepeatWrapping);
    const data = getRgbaData(tex);
    for (let i = 0; i < data.length; i += 4) {
      expect(data[i]).toBe(128);
      expect(data[i + 1]).toBe(128);
      expect(data[i + 2]).toBe(255);
      expect(data[i + 3]).toBe(255);
    }
  });

  it('bakes OpenGL tangent-space normals with correct edge directions and clamping', () => {
    const w = 16;
    const h = 16;
    const mesa = new Float32Array(w * h);
    for (let y = 5; y <= 10; y++) {
      for (let x = 5; x <= 10; x++) {
        mesa[y * w + x] = 1.0;
      }
    }
    const tex = bakeNormalMap(mesa, w, h, 2.5, false);
    expect(tex.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(tex.wrapT).toBe(THREE.ClampToEdgeWrapping);
    const data = getRgbaData(tex);

    // Left edge (x=5, y=8): height increases towards +U => nx < 0 => R < 128
    expect(data[(8 * w + 5) * 4]).toBeLessThan(100);
    // Right edge (x=10, y=8): height decreases towards +U => nx > 0 => R > 128
    expect(data[(8 * w + 10) * 4]).toBeGreaterThan(156);
    // Top edge (x=8, y=10): height decreases towards +V => ny > 0 => G > 128
    expect(data[(10 * w + 8) * 4 + 1]).toBeGreaterThan(156);
    // Bottom edge (x=8, y=5): height increases towards +V => ny < 0 => G < 128
    expect(data[(5 * w + 8) * 4 + 1]).toBeLessThan(100);
    // Center of mesa stays flat upward (128, 128, 255)
    expect(data[(8 * w + 8) * 4 + 2]).toBe(255);
  });

  it('bakeNormalFromCanvas falls back cleanly in headless Node and flips Y for CanvasTexture alignment', () => {
    // Missing/unavailable context fallback
    const fallback = bakeNormalFromCanvas({} as HTMLCanvasElement);
    expect(fallback.colorSpace).toBe(THREE.NoColorSpace);
    const fb = getRgbaData(fallback);
    expect(fb[0]).toBe(128);
    expect(fb[1]).toBe(128);
    expect(fb[2]).toBe(255);

    // Mock 16x16 canvas with a bright raised cornice at canvas TOP (cy = 0..3 => OpenGL V near 1)
    const w = 16;
    const h = 16;
    const pixels = new Uint8ClampedArray(w * h * 4);
    for (let cy = 0; cy < h; cy++) {
      const val = cy < 4 ? 255 : 64;
      for (let cx = 0; cx < w; cx++) {
        const o = (cy * w + cx) * 4;
        pixels[o] = val;
        pixels[o + 1] = val;
        pixels[o + 2] = val;
        pixels[o + 3] = 255;
      }
    }
    const mockCanvas = {
      width: w,
      height: h,
      getContext: () => ({ getImageData: () => ({ data: pixels }) }),
    } as unknown as HTMLCanvasElement;

    const normal = bakeNormalFromCanvas(mockCanvas, 2.0, false);
    const data = getRgbaData(normal);
    // Because cy=3..4 step is flipped to OpenGL row y=11..12 (near top V=1), bottom of cornice has ny < 0 (G < 128)
    expect(data[(12 * w + 8) * 4 + 1]).toBeLessThan(110);
    // Lower half (y=2) is completely flat
    expect(data[(2 * w + 8) * 4 + 1]).toBe(128);
    expect(data[(2 * w + 8) * 4 + 2]).toBe(255);
  });
});

describe('procedural PBR texture library (all 14 builders)', () => {
  const standardBuilders: [string, () => PbrSet][] = [
    ['carbonTwillPbr', () => carbonTwillPbr()],
    ['kevlarWeavePbr', () => kevlarWeavePbr()],
    ['brushedMetalPbr(aluminum)', () => brushedMetalPbr('aluminum')],
    ['brushedMetalPbr(titanium)', () => brushedMetalPbr('titanium')],
    ['brushedMetalPbr(dark)', () => brushedMetalPbr('dark')],
    ['meshGrillePbr', () => meshGrillePbr()],
    ['perforatedLeatherPbr', () => perforatedLeatherPbr()],
    ['alcantaraPbr', () => alcantaraPbr()],
    ['paintedKerbPbr', () => paintedKerbPbr()],
    ['concreteBarrierPbr', () => concreteBarrierPbr()],
    ['armcoMetalPbr', () => armcoMetalPbr()],
    ['graniteWallPbr', () => graniteWallPbr()],
    ['woodPlankPbr', () => woodPlankPbr()],
    ['asphaltTrackPbr', () => asphaltTrackPbr()],
  ];

  it.each(standardBuilders)('%s builds valid cached seamless PBR maps with Sobel normals', (_, build) => {
    const first = build();
    const second = build();
    expect(second).toBe(first);
    assertValidPbrSet(first, THREE.RepeatWrapping);
  });

  it('brakeRotorPbr builds cached ClampToEdgeWrapping steel and carbon discs', () => {
    for (const kind of ['steel', 'carbon'] as const) {
      const a = brakeRotorPbr(kind);
      const b = brakeRotorPbr(kind);
      expect(b).toBe(a);
      assertValidPbrSet(a, THREE.ClampToEdgeWrapping);
    }
    expect(brakeRotorPbr('steel')).not.toBe(brakeRotorPbr('carbon'));
  });

  it('microFlakeNormal builds a cached RepeatWrapping NoColorSpace normal map with sparkle variance', () => {
    const a = microFlakeNormal();
    const b = microFlakeNormal();
    expect(b).toBe(a);
    expect(a.colorSpace).toBe(THREE.NoColorSpace);
    expect(a.wrapS).toBe(THREE.RepeatWrapping);
    expect(a.wrapT).toBe(THREE.RepeatWrapping);
    const ns = normalStats(a);
    expect(ns.meanZ).toBeGreaterThan(240);
    expect(ns.minZ).toBeGreaterThan(200);
    expect(ns.stdX).toBeGreaterThan(3);
    expect(ns.stdY).toBeGreaterThan(3);
  });

  it('armcoMetalPbr includes a calibrated NoColorSpace metalnessMap', () => {
    const armco = armcoMetalPbr();
    expect(armco.metalnessMap).toBeInstanceOf(THREE.Texture);
    expect(armco.metalnessMap!.colorSpace).toBe(THREE.NoColorSpace);
    expect(armco.metalnessMap!.wrapS).toBe(THREE.RepeatWrapping);
    const range = channelRange(armco.metalnessMap!);
    expect(range.max).toBeGreaterThan(0.8);
    expect(range.min).toBeLessThan(0.6);
  });

  it('isolates repeat scaling on carbonTwillPbr(repeatX, repeatY) without mutating shared 1x1 handles', () => {
    const base = carbonTwillPbr(1, 1);
    const tiled = carbonTwillPbr(2, 2);
    const tiledAgain = carbonTwillPbr(2, 2);
    expect(tiledAgain).toBe(tiled);
    expect(tiled).not.toBe(base);
    expect(tiled.map).not.toBe(base.map);
    expect(tiled.normalMap).not.toBe(base.normalMap);
    expect(tiled.roughnessMap).not.toBe(base.roughnessMap);

    expect(base.map.repeat.toArray()).toEqual([1, 1]);
    expect(base.normalMap.repeat.toArray()).toEqual([1, 1]);
    expect(tiled.map.repeat.toArray()).toEqual([2, 2]);
    expect(tiled.normalMap.repeat.toArray()).toEqual([2, 2]);
    expect(tiled.roughnessMap.repeat.toArray()).toEqual([2, 2]);
    // Cloned texture handles share the exact same underlying pixel buffer (zero duplicate memory)
    expect(tiled.map.image).toBe(base.map.image);
    expect(tiled.normalMap.image).toBe(base.normalMap.image);
  });

  it('calibrates authentic physical roughness ranges across automotive & track materials', () => {
    const carbonR = channelRange(carbonTwillPbr().roughnessMap);
    expect(carbonR.min).toBeGreaterThanOrEqual(0.2);
    expect(carbonR.max).toBeLessThanOrEqual(0.4);

    const kevlarR = channelRange(kevlarWeavePbr().roughnessMap);
    expect(kevlarR.min).toBeGreaterThanOrEqual(0.6);
    expect(kevlarR.max).toBeLessThanOrEqual(0.86);

    const metalR = channelRange(brushedMetalPbr('aluminum').roughnessMap);
    expect(metalR.min).toBeGreaterThanOrEqual(0.16);
    expect(metalR.max).toBeLessThanOrEqual(0.36);

    const leatherR = channelRange(perforatedLeatherPbr().roughnessMap);
    expect(leatherR.min).toBeGreaterThanOrEqual(0.4);
    expect(leatherR.max).toBeLessThanOrEqual(0.64);

    const alcantaraR = channelRange(alcantaraPbr().roughnessMap);
    expect(alcantaraR.min).toBeGreaterThanOrEqual(0.84);
    expect(alcantaraR.max).toBeLessThanOrEqual(0.97);
  });
});

describe('Painter.material() Sobel normal-map upgrade', () => {
  it('bakes normalMap (not bumpMap) and keeps normalMap.repeat synced with map.repeat', () => {
    const prevDoc = (globalThis as { document?: unknown }).document;
    const fakeCanvas = () => {
      const c = {
        width: 16,
        height: 16,
        getContext: () => ({
          canvas: c,
          setTransform: () => {},
          fillStyle: '',
          fillRect: () => {},
          beginPath: () => {},
          fill: () => {},
          getImageData: () => ({
            data: new Uint8ClampedArray(16 * 16 * 4).map((_, idx) => (idx % 4 === 3 ? 255 : idx < 16 * 8 * 4 ? 220 : 80)),
          }),
        }),
      };
      return c;
    };
    (globalThis as { document?: unknown }).document = { createElement: fakeCanvas };
    try {
      const p = new Painter(4, 4, 4);
      const mat = p.material({}, 3);
      expect(mat.normalMap).toBeInstanceOf(THREE.Texture);
      expect(mat.bumpMap).toBeNull();
      expect(mat.normalScale.x).toBeGreaterThanOrEqual(0.5);
      expect(mat.normalScale.x).toBeLessThanOrEqual(0.78);
      // Simulates cityMaterials's scaled() / villageMaterials's per() updating map.repeat
      mat.map!.repeat.set(0.25, 0.5);
      expect(mat.normalMap!.repeat.toArray()).toEqual([0.25, 0.5]);

      const flatMat = p.material({}, 0);
      expect(flatMat.normalMap).toBeNull();
    } finally {
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = prevDoc;
    }
  });
});
