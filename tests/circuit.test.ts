// @ts-expect-error node types are not installed; tests run in node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { closed, Course, drivenLine, edgeLines, rubber, STRIP_HALF } from '../src/world/circuit';
import { readCity } from '../src/world/cityFile';
import { SPA_SCENERY_DATA } from '../src/world/spaSceneryData';

const spa = await readCity(new Blob([readFileSync(new URL('../public/maps/spa.bin', import.meta.url))]));
const street = (name: string) => spa.streets.find((s) => s.n === name)!.p;
const course = new Course(closed(street('Circuit de Spa-Francorchamps')));
const driven = drivenLine(course);

describe('the circuit of Spa', () => {
  it('is one closed line along the points of the track', () => {
    expect(course.length).toBeGreaterThan(6900);
    expect(course.length).toBeLessThan(7060);
    const [a, b] = [course.at(-0.5), course.at(0.5)];
    expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeCloseTo(1, 1);
    // Neither a step nor a turn where its two ends meet
    const [m, n] = [course.left(-6), course.left(6)];
    expect(m[0] * n[0] + m[1] * n[1]).toBeGreaterThan(0.995);
    const on = Array.from({ length: Math.floor(course.length / 2) }, (_, i) => course.at(i * 2));
    for (const [x, z] of SPA_SCENERY_DATA.trackLoop) expect(Math.min(...on.map((p) => Math.hypot(p[0] - x, p[1] - z)))).toBeLessThan(3);
  });

  it('is driven wide into a hairpin and close to its inside, never over the edge', () => {
    let most = 0;
    for (let s = 0; s < course.length; s += 3) {
      most = Math.max(most, Math.abs(driven.off(s)));
      // It wanders across, and never jumps
      expect(Math.abs(driven.off(s + 1) - driven.off(s))).toBeLessThan(0.35);
      expect(driven.laid(s)).toBeGreaterThanOrEqual(0.5);
      expect(driven.laid(s)).toBeLessThanOrEqual(1);
    }
    expect(most).toBeGreaterThan(4);
    expect(most).toBeLessThanOrEqual(4.81);
    // Where the track turns the most within 40 m, that is La Source: on the inside there, on the outside before and after
    const turn = (s: number) => { const [a, b] = [course.left(s - 20), course.left(s + 20)]; return Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]); };
    let apex = 0;
    for (let s = 0; s < course.length; s += 2) if (Math.abs(turn(s)) > Math.abs(turn(apex))) apex = s;
    expect(Math.abs(turn(apex))).toBeGreaterThan(1.5);
    // Both `left` and `turn` run the same way round on the map: positive is a bend to the right
    const inside = (s: number) => -Math.sign(turn(apex)) * driven.off(s), around = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => inside(apex + from + i));
    expect(Math.max(...around(-15, 15))).toBeGreaterThan(4);
    expect(Math.min(...around(-120, -15))).toBeLessThan(-2);
    expect(Math.min(...around(15, 120))).toBeLessThan(-2);
  });

  it('has a white line along both edges, dashed where a pit lane joins', () => {
    const pits = [street('F1 Pit Lane'), street('Endurance Support Pit Lane')];
    const lines = edgeLines(course, pits), all = edgeLines(course, []);
    const long = (l: typeof lines) => l.reduce((n, p) => n + p.to - p.from, 0);
    expect(long(all)).toBeCloseTo(course.length * 2, 0);
    expect(long(lines)).toBeLessThan(long(all) - 60);
    expect(long(lines)).toBeGreaterThan(long(all) * 0.9);
    for (const p of lines) {
      const [a, b] = p.corners;
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeCloseTo(2 * STRIP_HALF, 5);
      // The picture lies on it from one edge to the other, and goes on where the last piece ended
      expect(p.picture(...a)[0]).toBeCloseTo(-STRIP_HALF, 5);
      expect(p.picture(...b)[0]).toBeCloseTo(STRIP_HALF, 5);
      expect(p.picture(...a)[1]).toBeCloseTo(p.from, 5);
      expect(p.picture(...p.corners[2])[1]).toBeCloseTo(p.to, 5);
    }
  });

  it('is rubbered between those lines, not on them', () => {
    const course2 = rubber(course, driven);
    expect(course2.reduce((n, p) => n + p.to - p.from, 0)).toBeCloseTo(course.length, 1);
    for (const p of course2) {
      const [a, b] = p.corners, m = course.at(p.from), l = course.left(p.from);
      for (const q of [a, b]) expect(Math.abs((q[0] - m[0]) * l[0] + (q[1] - m[1]) * l[1])).toBeLessThan(6.16);
      expect(p.picture(...b)[0] - p.picture(...a)[0]).toBeGreaterThan(4);
    }
  });
});
