import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { readCity } from '../src/world/cityFile';
import { CityGround, cityWalls, KERB, pairs } from '../src/world/cityGround';

// @ts-expect-error node types are not installed; tests run in node
const { readFileSync } = await import('node:fs');
const map = await readCity(new Blob([readFileSync(new URL('../public/maps/cite.bin', import.meta.url))]));
const ground = new CityGround(map);
const walls = new ObstacleSet(cityWalls(map, ground));
const idle = { throttle: 0, brake: 0, steer: 0, handbrake: 0, clutch: 0 };
const street = (name: string) => map.streets.filter((s) => s.n.startsWith(name)).flatMap((s) => pairs(s.p));
const middle = (name: string) => street(name).reduce((s, p, _, all) => [s[0] + p[0] / all.length, s[1] + p[1] / all.length], [0, 0]);

function placed(x: number, z: number, heading: number, speed: number) {
  const car = new Vehicle(ALPINE_A110, ground, walls);
  car.reset(x, z, heading);
  car.velocity.set(Math.sin(heading) * speed, 0, Math.cos(heading) * speed);
  return car;
}

describe('Île de la Cité', () => {
  it('is the right way round: +X is west, +Z is north', () => {
    expect(middle('Pont Neuf')[0]).toBeGreaterThan(middle("Pont d'Arcole")[0] + 400);
    expect(middle('Pont au Change')[1]).toBeGreaterThan(middle('Pont Saint-Michel')[1] + 200);
  });

  it('has its real size', () => {
    // Boulevard du Palais runs about 220 m between the two arms of the river
    const p = street('Boulevard du Palais');
    const span = Math.max(...p.map((q) => q[1])) - Math.min(...p.map((q) => q[1]));
    expect(span).toBeGreaterThan(170);
    expect(span).toBeLessThan(260);
  });

  it('has no wall that a car can drive through', () => {
    const [at, normal] = [new Vector3(), new Vector3()];
    let open = 0;
    for (const b of map.buildings) if (b.solid && b.y1 > 0.3) for (const ring of b.p) pairs(ring).forEach((p, i, all) => {
      const q = all[(i + 1) % all.length];
      const [x, z] = [q[0] - p[0], q[1] - p[1]];
      const l = Math.hypot(x, z);
      if (l < 1) return;
      at.set((p[0] + q[0]) / 2 - (z / l) * 0.1, Math.min(0.6, b.y1 / 2), (p[1] + q[1]) / 2 + (x / l) * 0.1);
      if (!walls.near(at, 1).some((o) => o.probe(at, normal) > 0)) open++;
    });
    expect(open).toBe(0);
  });

  it('leaves every street open', () => {
    const blocked: string[] = [];
    let checked = 0;
    const normal = new Vector3();
    for (const s of map.streets) {
      const p = pairs(s.p);
      for (let i = 1; i < p.length; i++) {
        const l = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        for (let u = 0; u < l; u += 1.5) {
          const [x, z] = [p[i - 1][0] + ((p[i][0] - p[i - 1][0]) * u) / l, p[i - 1][1] + ((p[i][1] - p[i - 1][1]) * u) / l];
          if (ground.kindAt(x, z) === 0) continue;
          if (map.hoardings.some((h) => Math.hypot(h[0] - x, h[1] - z) < 4)) continue; // the map's limit
          checked++;
          const point = new Vector3(x, ground.sample(x, z).height + 0.5, z);
          if (walls.near(point, 1).some((o) => o.probe(point, normal) > 0)) blocked.push(`${s.n} ${x.toFixed(0)},${z.toFixed(0)}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(3000);
    expect(blocked).toEqual([]);
  });

  it('raises pavements above the road, and bridges in the middle', () => {
    const { x, z, heading } = map.start;
    expect(ground.sample(x, z)).toMatchObject({ kind: 'asphalt', height: 0 });
    let highest = 0;
    for (let o = 0; o < 14; o += 0.1) highest = Math.max(highest, ground.sample(x + Math.cos(heading) * o, z - Math.sin(heading) * o).height);
    expect(highest).toBeCloseTo(KERB, 2);
    const b = map.bridges.find((q) => q.name === 'Pont Notre-Dame')!;
    expect(ground.hump((b.a[0] + b.b[0]) / 2, (b.a[1] + b.b[1]) / 2)).toBeCloseTo(b.rise, 2);
    expect(ground.hump(...b.a)).toBeCloseTo(0, 5);
  });

  it('lets the car settle and mount a kerb without breaking anything', () => {
    const { x, z, heading } = map.start;
    const car = placed(x, z, heading, 0);
    for (let i = 0; i < 60; i++) car.update(idle, 1 / 60);
    expect(car.speed).toBeLessThan(0.05);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    const over = placed(x, z, heading + 0.5, 8);
    let top = 0;
    for (let i = 0; i < 90 && !over.crash.peakG; i++) {
      over.update(idle, 1 / 60);
      top = Math.max(top, over.position.y);
    }
    expect(top).toBeGreaterThan(0.53);
    expect(top).toBeLessThan(0.9);
  });

  it('stops the car at the river parapets', () => {
    let hits = 0;
    const long = map.edges.flatMap((e) => {
      const p = pairs(e.pts);
      return p.slice(1).map((c, i) => ({ a: p[i], c, l: Math.hypot(c[0] - p[i][0], c[1] - p[i][1]) }));
    }).filter((s) => s.l > 25);
    for (const { a, c, l } of long.slice(0, 12)) {
      const n = [(c[1] - a[1]) / l, -(c[0] - a[0]) / l];
      const [x, z] = [(a[0] + c[0]) / 2 - n[0] * 5, (a[1] + c[1]) / 2 - n[1] * 5];
      if (walls.near(new Vector3(x, 0.5, z), 2.6).some((o) => o.shape.kind === 'cylinder')) continue;
      const car = placed(x, z, Math.atan2(n[0], n[1]), 25);
      for (let i = 0; i < 60; i++) car.update(idle, 1 / 60);
      const past = (car.position.x - a[0]) * n[0] + (car.position.z - a[1]) * n[1];
      expect(past).toBeLessThan(0);
      expect(car.crash.peakG).toBeGreaterThan(10);
      hits++;
    }
    expect(hits).toBeGreaterThan(4);
  });
});
