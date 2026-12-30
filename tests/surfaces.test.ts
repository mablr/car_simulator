import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { hash } from '../src/random';
import { dipField, NOISE_CELLS, NOISE_DOTS, NOISE_STEEP, noisePixels } from '../src/render/noise';
import { photo } from '../src/render/photo';
import { expose, LampMap, SHINING } from '../src/render/weathered';
import { paintByte, PAINTS, roll, seedPaint } from '../src/world/painter';

const pixels = noisePixels();
const at = (x: number, y: number, c: number) => pixels[(((y + NOISE_DOTS) % NOISE_DOTS) * NOISE_DOTS + ((x + NOISE_DOTS) % NOISE_DOTS)) * 4 + c] / 255;

describe('the picture of noise', () => {
  it('is the same every time', () => {
    expect(noisePixels()).toEqual(pixels);
  });

  it('holds the hollows in which puddles stand', () => {
    const field = dipField();
    let worst = 0;
    for (let i = 0; i < field.length; i += 97) worst = Math.max(worst, Math.abs(field[i] - pixels[i * 4] / 255));
    expect(worst).toBeLessThanOrEqual(0.5 / 255 + 1e-6);
  });

  it('knows how steep it is, across the seam as well', () => {
    const dot = NOISE_CELLS / NOISE_DOTS;
    for (const [c, dx, dy] of [[2, 1, 0], [3, 0, 1]]) {
      let off = 0, n = 0;
      for (let y = 0; y < NOISE_DOTS; y += 7) for (const x of [0, 1, 2, 3, 200, NOISE_DOTS - 2, NOISE_DOTS - 1]) {
        const told = (at(x, y, c) - 0.5) * 2 * NOISE_STEEP;
        off += Math.abs(told - (at(x + dx, y + dy, 1) - at(x - dx, y - dy, 1)) / (2 * dot));
        n++;
      }
      expect(off / n).toBeLessThan(0.16);
    }
  });

  it('is level on average, so that far away it leaves nothing behind', () => {
    const mean = [0, 1, 2, 3].map((c) => { let s = 0; for (let i = c; i < pixels.length; i += 4) s += pixels[i]; return s / (pixels.length / 4) / 255; });
    for (const m of mean) expect(m).toBeCloseTo(0.5, 1);
  });
});

/** The weights of photoHex in photo.ts */
function looks(x: number, y: number) {
  const skewed = [x - 0.57735027 * y, 1.15470054 * y];
  const f = skewed.map((v) => v - Math.floor(v));
  const rest = 1 - f[0] - f[1];
  const w = (rest > 0 ? [rest, f[1], f[0]] : [-rest, 1 - f[1], 1 - f[0]]).map((v) => v ** 6);
  const sum = w[0] + w[1] + w[2];
  return w.map((v) => v / sum).filter((v) => v >= 0.08);
}

describe('surfaces without a repeat', () => {
  it('look less than twice at each photo, on average, and always at least once', () => {
    let sum = 0;
    const N = 20000;
    for (let i = 0; i < N; i++) {
      const n = looks(hash(i, 1) / 1e8, hash(i, 2) / 1e8).length;
      expect(n).toBeGreaterThan(0);
      sum += n;
    }
    expect(sum / N).toBeLessThan(1.5);
  });

  const text = (name: Parameters<typeof photo>[1], options: Parameters<typeof photo>[2], plain = false) => {
    const map = new THREE.Texture();
    Object.assign(map.userData, { tile: [2, 2], plain });
    const mat = photo(new THREE.MeshStandardMaterial({ map, normalMap: map }), name, options);
    expose(mat, { soaks: true, puddles: true });
    const lib = THREE.ShaderLib.standard;
    const shader = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
    mat.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    return shader;
  };

  it('slide straight courses, scatter rubble, and turn only what has no direction', () => {
    expect(text('brick', {}).fragmentShader).toContain('#define PHOTO_COURSES');
    expect(text('planks', {}).fragmentShader).toContain('#define PHOTO_UPRIGHT');
    const rubble = text('cobble', { ground: true }).fragmentShader;
    expect(rubble).toContain('#define PHOTO_HEX');
    expect(rubble).not.toContain('#define PHOTO_TURNED');
    expect(text('gravel', { ground: true, loose: true }).fragmentShader).toContain('#define PHOTO_TURNED');
  });

  it('never look at a drawing of mere specks that a photo replaces', () => {
    expect(text('asphalt', { replace: true }, true).fragmentShader).toContain('#define PHOTO_PLAIN');
    // Frames and panes are drawn: there it stays
    expect(text('granite', { replace: true, wall: true }, true).fragmentShader).not.toContain('#define PHOTO_PLAIN');
  });

  it('are wetted once, by the weather alone, and work out their noise once', () => {
    const { fragmentShader, uniforms } = text('asphalt', { replace: true, ground: true });
    expect(uniforms).not.toHaveProperty('uPhotoWet');
    expect(fragmentShader.indexOf('float surfPorous')).toBeLessThan(fragmentShader.indexOf('float film'));
    expect(fragmentShader.match(/uniform sampler2D uNoise;/g)!.length).toBeLessThanOrEqual(2);
    expect(fragmentShader).toContain('surfLost');
  });
});

describe('painted textures', () => {
  it('come out the same whatever was painted before', () => {
    seedPaint('shops');
    const first = [roll(), roll(), roll()];
    seedPaint('slate');
    expect(roll()).not.toBe(first[0]);
    seedPaint('shops');
    expect([roll(), roll(), roll()]).toEqual(first);
  });

  it('hold the paint of the shutters and the number of the house in one byte', () => {
    for (let p = 0; p < PAINTS.length; p++) for (const luck of [0, 0.31, 0.99999]) {
      const byte = paintByte(p, luck);
      expect(byte).toBeLessThanOrEqual(255);
      expect(byte % PAINTS.length).toBe(p);
      expect(Math.floor(byte / 10)).toBe(Math.min(24, Math.floor(luck * 25)));
    }
  });
});

describe('street lamps mirrored in the wet', () => {
  const lamps = Array.from({ length: 30 }, (_, i) => [i * 20 - 300, 6] as const);
  const map = new LampMap(lamps, () => 2, 8, 4);
  const near = SHINING.uNearLamps.value;
  const lit = () => near.filter((l) => l.w > 0);

  it('are the nearest, and hang at their own height', () => {
    map.gather(new THREE.Vector3(3, 1, 0), new THREE.Vector3(0, 0, 1));
    expect(lit().length).toBeGreaterThan(3);
    expect(near[0].x).toBe(0);
    for (const l of lit()) expect(l.y).toBe(6);
  });

  it('shine in full where there are no more of them than fit', () => {
    new LampMap([[0, 6], [20, 6]], () => 2, 8, 4).gather(new THREE.Vector3(3, 1, 0), new THREE.Vector3(0, 0, 1));
    expect(near.map((l) => l.w)).toEqual([1, 1, 0, 0, 0, 0]);
  });

  it('fade out before another takes their place', () => {
    const shown = new Map<number, number>();
    const eye = new THREE.Vector3(), ahead = new THREE.Vector3(1, 0, 0);
    let jump = 0;
    for (let x = -150; x < 150; x += 0.25) {
      map.gather(eye.set(x, 1, 0), ahead);
      const now = new Map(lit().map((l) => [l.x, l.w]));
      if (x > -150) for (const k of new Set([...shown.keys(), ...now.keys()])) jump = Math.max(jump, Math.abs((now.get(k) ?? 0) - (shown.get(k) ?? 0)));
      shown.clear();
      for (const [k, w] of now) shown.set(k, w);
    }
    expect(jump).toBeLessThan(0.06);
  });

  it('shine and fade where there are but a few of them, too', () => {
    const few = Array.from({ length: 9 }, (_, i) => [i * 40, 6] as const);
    const sparse = new LampMap(few, () => 2, 8, 4);
    const eye = new THREE.Vector3(), ahead = new THREE.Vector3(1, 0, 0);
    let last: number[] | undefined, jump = 0, brightest = 0;
    for (let x = -300; x < 500; x += 0.25) {
      sparse.gather(eye.set(x, 1, 0), ahead);
      expect(near.every((l) => l.w >= 0 && l.w <= 1)).toBe(true);
      const now = few.map(([at]) => near.find((l) => l.w > 0 && l.x === at)?.w ?? 0);
      now.forEach((w, i) => { jump = Math.max(jump, Math.abs(w - (last ?? now)[i])); brightest = Math.max(brightest, w); });
      last = now;
    }
    expect(jump).toBeLessThan(0.06);
    expect(brightest).toBe(1);
  });

  it('go out when they are broken', () => {
    map.gather(new THREE.Vector3(3, 1, 0), new THREE.Vector3(0, 0, 1));
    map.dim(15, 0);
    map.gather(new THREE.Vector3(3, 1, 0), new THREE.Vector3(0, 0, 1));
    expect(near.some((l) => l.w > 0 && l.x === 0)).toBe(false);
    map.dim(15, 1);
  });
});
