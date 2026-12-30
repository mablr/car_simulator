import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Grass } from '../src/render/grass';
import { photo } from '../src/render/photo';
import {
  chosenQuality,
  COST,
  effectiveCost,
  isHandheld,
  Sharpness,
  Thrift,
} from '../src/render/quality';
import { SkidMarks } from '../src/render/skidMarks';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubBrowser(opts: {
  coarse?: boolean;
  maxTouchPoints?: number;
  width?: number;
  height?: number;
  deviceMemory?: number;
  savedQuality?: string | null;
}) {
  const storage = new Map<string, string>();
  if (opts.savedQuality) storage.set('car-simulator-graphics', opts.savedQuality);

  const matchMedia = (query: string) => ({
    matches: query === '(pointer: coarse)' ? Boolean(opts.coarse) : false,
    media: query,
  });

  const scr = opts.width !== undefined && opts.height !== undefined
    ? { width: opts.width, height: opts.height }
    : undefined;

  vi.stubGlobal('window', { matchMedia, screen: scr });
  vi.stubGlobal('matchMedia', matchMedia);
  if (scr) vi.stubGlobal('screen', scr);
  vi.stubGlobal('navigator', {
    maxTouchPoints: opts.maxTouchPoints ?? 0,
    ...(opts.deviceMemory !== undefined ? { deviceMemory: opts.deviceMemory } : {}),
  });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
  });
}

describe('isHandheld()', () => {
  it('returns false safely in Node/Vitest where browser globals are absent', () => {
    expect(isHandheld()).toBe(false);
  });

  it('detects coarse-pointer mobile/tablet devices via matchMedia', () => {
    stubBrowser({ coarse: true, maxTouchPoints: 5, width: 390, height: 844 });
    expect(isHandheld()).toBe(true);
  });

  it('detects touch devices with min(width, height) <= 900 even when pointer: coarse is false', () => {
    stubBrowser({ coarse: false, maxTouchPoints: 5, width: 844, height: 390 });
    expect(isHandheld()).toBe(true);

    stubBrowser({ coarse: false, maxTouchPoints: 5, width: 1180, height: 820 });
    expect(isHandheld()).toBe(true);
  });

  it('returns false on desktop monitors including large touch-screen laptops', () => {
    stubBrowser({ coarse: false, maxTouchPoints: 0, width: 1920, height: 1080 });
    expect(isHandheld()).toBe(false);

    stubBrowser({ coarse: false, maxTouchPoints: 10, width: 1920, height: 1080 });
    expect(isHandheld()).toBe(false);
  });
});

describe('chosenQuality() mobile defaults', () => {
  it('defaults to low on handheld even when deviceMemory is undefined (iOS Safari) or 8 GB (Android)', () => {
    stubBrowser({ coarse: true, maxTouchPoints: 5, width: 390, height: 844 });
    expect(chosenQuality()).toBe('low');

    stubBrowser({ coarse: true, maxTouchPoints: 5, width: 412, height: 915, deviceMemory: 8 });
    expect(chosenQuality()).toBe('low');
  });

  it('respects explicit saved localStorage preference on handheld', () => {
    stubBrowser({ coarse: true, maxTouchPoints: 5, width: 390, height: 844, savedQuality: 'high' });
    expect(chosenQuality()).toBe('high');

    stubBrowser({ coarse: true, maxTouchPoints: 5, width: 390, height: 844, savedQuality: 'medium' });
    expect(chosenQuality()).toBe('low');
  });

  it('keeps desktop default behavior unchanged', () => {
    expect(chosenQuality()).toBe('high');

    stubBrowser({ coarse: false, maxTouchPoints: 0, width: 1920, height: 1080, deviceMemory: 8 });
    expect(chosenQuality()).toBe('high');

    stubBrowser({ coarse: false, maxTouchPoints: 0, width: 1920, height: 1080, deviceMemory: 2 });
    expect(chosenQuality()).toBe('low');
  });
});

describe('effectiveCost() mobile budgets & desktop invariance', () => {
  it('returns exact desktop COST[quality] unchanged when handheld is false', () => {
    expect(effectiveCost('low', false)).toBe(COST.low);
    expect(effectiveCost('high', false)).toBe(COST.high);
    // In Node default args resolve to chosenQuality() === 'high', isHandheld() === false
    expect(effectiveCost()).toBe(COST.high);
  });

  it('returns the ultra-fast mobile GPU budget for handheld low', () => {
    expect(effectiveCost('low', true)).toEqual({
      photos: 512,
      rooms: false,
      cracks: 256,
      nearShadow: 0,
      fineSurroundings: false,
      farShadow: 1024,
      farShadowStep: 0.16,
      reflections: 0,
      reflectionInterval: 6,
      planarReflection: 0,
      bloom: false,
      lampMap: 256,
      bounceSpots: 64,
      bounceRays: 24,
      drops: 320,
      tufts: 600,
      waves: 64,
      puddles: 64,
      mud: 0,
      shade: false,
      steady: false,
      air: 0,
      blur: 0,
      birds: 10,
      smoke: 80,
      debris: 6,
      rubble: 10,
      dice: 80,
      marks: 2500,
      trees: 4,
      limbs: 6,
      poles: 4,
      posts: 4,
      stakes: 8,
      straw: 240,
      arcs: 2,
      railings: 12,
      gashes: 6,
      leaves: 30,
    });
  });

  it('caps heavy mobile-killer costs on handheld high so Safari will not OOM', () => {
    const mobileHigh = effectiveCost('high', true);
    expect(mobileHigh).toMatchObject({
      photos: 512,
      mud: 0,
      air: 6,
      blur: 4,
      tufts: 2400,
      farShadow: 1024,
      nearShadow: 512,
      reflections: 0,
      marks: 5000,
    });
    // Every numeric/boolean budget on handheld high must not exceed desktop high
    for (const [k, v] of Object.entries(mobileHigh)) {
      expect(Number(v), k).toBeLessThanOrEqual(Number(COST.high[k as keyof typeof COST.high]));
    }
  });
});

describe('faster handheld Sharpness and Thrift', () => {
  it('drops resolution roughly 2x faster on handheld than desktop for slow and crawling frames', () => {
    const timeToDrop = (ms: number, handheld: boolean) => {
      const s = new Sharpness(1.25, 0.75, 1.5, handheld);
      let elapsed = 0;
      while (s.ratio === 1.25 && elapsed < 10000) {
        s.frame(ms);
        elapsed += ms;
      }
      return elapsed;
    };

    // Slow frames (~24 ms): desktop PAUSE = 2.0 s, handheld PAUSE = 1.0 s
    const desktopSlow = timeToDrop(24, false);
    const mobileSlow = timeToDrop(24, true);
    expect(mobileSlow).toBeLessThan(desktopSlow * 0.6);
    expect(mobileSlow).toBeGreaterThanOrEqual(1000);
    expect(mobileSlow).toBeLessThan(1200);

    // Crawling frames (~35 ms): desktop PAUSE/2 = 1.0 s, handheld PAUSE/2 = 0.5 s
    const desktopCrawl = timeToDrop(35, false);
    const mobileCrawl = timeToDrop(35, true);
    expect(mobileCrawl).toBeLessThan(desktopCrawl * 0.65);
    expect(mobileCrawl).toBeLessThan(700);
  });

  it('steps Thrift after ~2.0 s on handheld vs ~4.0 s on desktop', () => {
    const framesToStep = (handheld: boolean) => {
      const t = new Thrift(handheld);
      for (let i = 1; i <= 500; i++) {
        if (t.frame(40, true)) return i;
      }
      return Infinity;
    };

    const desktopFrames = framesToStep(false);
    const mobileFrames = framesToStep(true);
    expect(mobileFrames).toBeLessThan(desktopFrames * 0.65);
    expect(mobileFrames).toBeGreaterThanOrEqual(50); // >= 2.0 s at 40 ms/frame
    expect(desktopFrames).toBeGreaterThan(100); // > 4.0 s at 40 ms/frame

    // Still reaches all 3 trim levels cleanly and never triggers at 60 FPS
    const fast = new Thrift(true);
    for (let i = 0; i < 300; i++) fast.frame(16.7, true);
    expect(fast.level).toBe(0);
  });
});

describe('mobile GPU geometry and shader optimizations', () => {
  it('uses compact Uint16Array indices for SkidMarks within 16-bit vertex range', () => {
    const mobileSkids = new SkidMarks(effectiveCost('low', true).marks);
    const idx = mobileSkids.mesh.geometry.getIndex()!;
    expect(idx.array).toBeInstanceOf(Uint16Array);
    mobileSkids.mesh.geometry.dispose();
    (mobileSkids.mesh.material as THREE.Material).dispose();
  });

  it('reduces grass blades per tuft for mobile low tuft budgets and handles 0 tufts safely', () => {
    const flatTurf = () => false;
    const mobileGrass = new Grass(effectiveCost('low', true).tufts, flatTurf, false, 0.68);
    const desktopGrass = new Grass(COST.low.tufts, flatTurf, false, 0.56);
    expect(mobileGrass.mesh.geometry.getAttribute('position').count).toBe(9); // 3 blades * 3 verts
    expect(desktopGrass.mesh.geometry.getAttribute('position').count).toBe(15); // 5 blades * 3 verts
    mobileGrass.dispose();
    desktopGrass.dispose();

    const emptyGrass = new Grass(0, flatTurf, false);
    expect(emptyGrass.mesh.geometry.instanceCount).toBe(0);
    emptyGrass.dispose();
  });

  it('skips optional PHOTO_HEX and PHOTO_ROAD fragment loops on handheld low only', () => {
    const compileShader = (mat: THREE.Material) => {
      const lib = THREE.ShaderLib.standard;
      const shader = {
        uniforms: {},
        vertexShader: lib.vertexShader,
        fragmentShader: lib.fragmentShader,
      } as unknown as THREE.WebGLProgramParametersWithUniforms;
      mat.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      return shader.fragmentShader;
    };

    const makeMat = () => {
      const map = new THREE.Texture();
      map.userData.tile = [4, 4];
      return new THREE.MeshStandardMaterial({ map });
    };

    // Desktop keeps both PHOTO_HEX and PHOTO_ROAD
    const desktopFrag = compileShader(photo(makeMat(), 'asphalt', { replace: true, loose: true, ground: true, road: true }));
    expect(desktopFrag).toContain('#define PHOTO_HEX');
    expect(desktopFrag).toContain('#define PHOTO_ROAD');

    // Handheld Low skips both for mobile fillrate while keeping PHOTO_GROUND and PHOTO_REPLACE
    stubBrowser({ coarse: true, maxTouchPoints: 5, width: 390, height: 844 });
    const mobileFrag = compileShader(photo(makeMat(), 'asphalt', { replace: true, loose: true, ground: true, road: true }));
    expect(mobileFrag).not.toContain('#define PHOTO_HEX');
    expect(mobileFrag).not.toContain('#define PHOTO_ROAD');
    expect(mobileFrag).toContain('#define PHOTO_GROUND');
    expect(mobileFrag).toContain('#define PHOTO_REPLACE');
  });
});
