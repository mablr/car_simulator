import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Sharpness } from '../src/render/quality';
import { dips } from '../src/render/puddles';
import { Thin } from '../src/world/thin';

describe('puddles', () => {
  const N = 128, d = dips(N, 5);

  it('cover the same share of the ground however hard it rains', () => {
    const under = (level: number) => d.reduce((n, v) => n + Number(v < level), 0) / d.length;
    for (const level of [0.1, 0.3, 0.6]) expect(under(level)).toBeCloseTo(level, 1);
  });

  it('meet at the seams of the repeated tile', () => {
    let inside = 0, across = 0;
    for (let i = 0; i < N; i++) {
      inside += Math.abs(d[i * N + 60] - d[i * N + 61]);
      across += Math.abs(d[i * N + N - 1] - d[i * N]);
    }
    expect(across).toBeLessThan(inside * 2 + 0.5);
  });
});

describe('far hills', () => {
  it('are drawn from fewer triangles, and in full again when near', () => {
    const geometry = new THREE.PlaneGeometry(100, 100, 40, 40);
    const full = geometry.index!.count;
    const thin = new Thin();
    const mesh = new THREE.Mesh(geometry);
    thin.take({ mesh, box: { x0: 0, x1: 100, z0: 0, z1: 100 } }, [600, 300, 60].map((n) => new Uint32Array(n)));
    expect(thin.settled).toBe(false);
    const drawn = (x: number) => { thin.look(x, 50); return { ...geometry.drawRange }; };
    expect(drawn(50)).toEqual({ start: 0, count: full });
    expect(drawn(500)).toEqual({ start: full, count: 600 });
    expect(drawn(5000)).toEqual({ start: full + 900, count: 60 });
    expect(drawn(50)).toEqual({ start: 0, count: full });
    expect(geometry.index!.count).toBe(full + 960);
  });
});

it('a crawling picture gets coarser sooner than a slow one', () => {
  const until = (ms: number) => {
    const s = new Sharpness(1.5, 0.85, 1.5);
    let t = 0;
    while (s.ratio > 1 && t < 60000) { s.frame(ms); t += ms; }
    return t;
  };
  expect(until(45)).toBeLessThan(until(24) / 2);
});

it('works the sharpness out where the browser tells how long the graphics chip took', () => {
  // A chip that needs `full` ms for all the dots, on a screen that shows `rate` pictures a second
  const settle = (full: number, rate: number, most = 2) => {
    const s = new Sharpness(most, most * 0.55, most);
    s.watch(1000 / rate);
    expect(s.refresh).toBe(rate);
    let changes = 0;
    for (let i = 0; i < rate * 40; i++) {
      const chip = full * (s.ratio / most) ** 2;
      if (s.frame(Math.max(1, Math.ceil(chip * rate / 1000)) * 1000 / rate, chip)) changes++;
    }
    return { share: s.ratio / most, ms: full * (s.ratio / most) ** 2, changes };
  };
  expect(settle(8, 60)).toMatchObject({ share: 1, changes: 0 });
  // Too much for 60: coarser until it fits, and then it stays
  const heavy = settle(24, 60);
  expect(heavy.ms).toBeLessThan(1000 / 60);
  expect(heavy.ms).toBeGreaterThan(11);
  expect(heavy.changes).toBeLessThan(6);
  // A fast screen is worth some sharpness, but not all of it
  const fast = settle(11, 144);
  expect(fast.ms).toBeLessThan(1000 / 144);
  expect(settle(14, 240).share).toBeGreaterThan(0.68);
});
