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
