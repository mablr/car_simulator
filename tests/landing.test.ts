import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { readCity } from '../src/world/cityFile';
import { CityGround, cityWalls } from '../src/world/cityGround';
import { fits, landing } from '../src/world/landing';

// @ts-expect-error node types are not installed; tests run in node
const { readFileSync } = await import('node:fs');
const map = await readCity(new Blob([readFileSync(new URL('../public/maps/cite.bin', import.meta.url))]));
const ground = new CityGround(map);
const obstacles = new ObstacleSet(cityWalls(map, ground));
const [x0, z0, x1, z1] = map.bounds;
const world = { ground, obstacles, streets: map.streets, open: (x: number, z: number, country = false) => (country ? ground.kindAt(x, z) > 0 : ground.paved(x, z)), chart: { bounds: map.bounds } as never };
const idle = { throttle: 0, brake: 1, steer: 0, handbrake: 1, clutch: 0 };

/** Squares the car can reach from the start, turning any way it likes */
const STEP = 1;
const key = (i: number, j: number) => `${i},${j}`;
const free = (x: number, z: number) => [0, 1, 2, 3, 4, 5, 6, 7].some((k) => fits(world, { x, z, heading: (k * Math.PI) / 8 }));
const reached = new Set<string>();
const queue = [[0, 0]];
while (queue.length) {
  const [i, j] = queue.pop()!;
  if (reached.has(key(i, j)) || !free(map.start.x + i * STEP, map.start.z + j * STEP)) continue;
  reached.add(key(i, j));
  queue.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
}

describe('going to a place picked on the map', () => {
  it('always puts the car down safely, where it can drive on', () => {
    const bad: string[] = [];
    let n = 0;
    const car = new Vehicle(ALPINE_A110, ground, obstacles);
    for (let x = x0 + 10; x < x1; x += 75) {
      for (let z = z0 + 10; z < z1; z += 75) {
        const to = landing(world, x, z)!;
        n++;
        car.repair();
        car.crash.peakG = 0;
        car.reset(to.x, to.z, to.heading);
        for (let k = 0; k < 6; k++) car.update(idle, 1 / 60);
        const moved = Math.hypot(car.position.x - to.x, car.position.z - to.z);
        const [i, j] = [Math.round((to.x - map.start.x) / STEP), Math.round((to.z - map.start.z) / STEP)];
        const linked = [-1, 0, 1].some((a) => [-1, 0, 1].some((b) => reached.has(key(i + a, j + b))));
        if (car.crash.peakG > 2 || moved > 0.5 || !linked) bad.push(`${x},${z} -> ${to.x.toFixed()},${to.z.toFixed()} ${car.crash.peakG.toFixed(1)} g, ${linked ? 'linked' : 'cut off'}`);
      }
    }
    expect(n).toBeGreaterThan(100);
    expect(bad).toEqual([]);
  });

  it('lines the car up with a street picked directly', () => {
    const p = map.streets.find((s) => s.n === 'Boulevard du Palais')!.p;
    const [x, z] = [(p[0] + p[2]) / 2, (p[1] + p[3]) / 2];
    const to = landing(world, x + 2, z)!;
    expect(Math.hypot(to.x - x, to.z - z)).toBeLessThan(8);
    expect(Math.abs(Math.sin(to.heading - Math.atan2(p[2] - p[0], p[3] - p[1])))).toBeLessThan(0.3);
  });
});
