import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Sharpness } from '../src/render/quality';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import { CLIMATE } from '../src/render/climate';
import { deepOf, dips, Puddles } from '../src/render/puddles';
import { Water } from '../src/render/water';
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

describe('the depth of puddles', () => {
  // How far the ground lies under the brim, everywhere it does once it is soaked: three tenths of all ground, evenly spread
  const under = dips(256, 5).filter((v) => v > 0.7).map((v) => v - 0.7), deep = (earth: number) => under.map((dip) => deepOf(dip, earth)).sort();

  it('stays such that a racing car gets through on tarmac', () => {
    const road = deep(0);
    expect(road[road.length - 1]).toBeLessThan(0.075);
    expect(road[road.length >> 1]).toBeGreaterThan(0.02);
    expect(road[road.length >> 1]).toBeLessThan(0.045);
  });

  it('is mostly a few centimetres on earth, and to the sills in few of them', () => {
    const earth = deep(1), at = (share: number) => earth[Math.floor(earth.length * share)];
    expect(at(0.5)).toBeGreaterThan(0.03);
    expect(at(0.5)).toBeLessThan(0.06);
    expect(at(0.9)).toBeGreaterThan(0.1);
    expect(at(0.999)).toBeGreaterThan(0.15);
    expect(at(0.999)).toBeLessThan(0.2);
  });
});

describe('a wheel in a puddle', () => {
  it('is in the water as well while it skips over the ground under it, and out of it above that', () => {
    const puddles = new Puddles(undefined as never, FLAT, 8), car = new Vehicle(ALPINE_A110, FLAT), wet = CLIMATE.uWet.value;
    CLIMATE.uWet.value = 1;
    let [x, z] = [0, 0];
    for (let i = 0; i < 6400; i++) if (puddles.dipAt(i % 80, Math.floor(i / 80)) > puddles.dipAt(x, z)) [x, z] = [i % 80, Math.floor(i / 80)];
    const feel = (high: number) => {
      for (const w of car.wheels) { w.contact.set(x, high, z); w.onGround = high <= 0; w.surface = 'asphalt'; }
      puddles.feel(car);
      return puddles.depth[0];
    };
    const rests = feel(0);
    expect(rests).toBeGreaterThan(0.05);
    expect(feel(0.02)).toBeCloseTo(rests - 0.02, 5);
    expect(feel(0.1)).toBe(0);
    CLIMATE.uWet.value = wet;
    puddles.dispose();
  });
});

it('water that a wheel or a car stirs has its programs before anything touches it', () => {
  const made: string[] = [];
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget() {},
    compile: (s: THREE.Scene) => s.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.ShaderMaterial | undefined; if (m) made.push(m.fragmentShader); }),
  } as unknown as THREE.WebGLRenderer;
  new Puddles(renderer, FLAT, 64).warm();
  new Water(renderer, { kind: 'river', level: 0 }, 64, false).warm();
  expect(made).toHaveLength(2);
  expect(made[0]).toContain('uPress');
  expect(made[1]).toContain('uPush');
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
