import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { encode, readCity } from '../src/world/cityFile';
import { CityGround, cityWalls } from '../src/world/cityGround';
import { type Relief, type Spot, Terrain } from '../src/world/relief';

const relief = (height: (x: number, z: number) => number, columns = 41, step = 2): Relief => ({
  x0: -40, z0: -40, step, columns, heights: Array.from({ length: columns * columns }, (_, k) => height(-40 + (k % columns) * step, -40 + Math.floor(k / columns) * step)),
  tints: Array(columns * columns).fill(0), palette: ['#55663a'],
});
const bumpy = (x: number, z: number) => (x < 0 ? x * 0.1 : Math.sin(x / 5) * 3 + Math.cos(z / 4) * 2);
const area = (p: Spot[]) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
const town = async (height: (x: number, z: number) => number, top = 20) => {
  const plain = {
    credit: '', start: { x: 0, z: 0, heading: 0 }, bounds: [-38, -38, 38, 38], relief: relief(height),
    surfaces: [{ k: 'asphalt', p: [[-10, -38, 10, -38, 10, 38, -10, 38]] }, { k: 'walk', p: [[10, -38, 20, -38, 20, 38, 10, 38]] }],
    buildings: [{ s: 'village', y0: top - 28, y1: top, p: [[-20, 10, 20, 10, 20, 20, -20, 20]] }],
  };
  return readCity(new File([JSON.stringify(plain)], 'hill.json'));
};
const idle = { throttle: 0, brake: 1, steer: 0, handbrake: 1, clutch: 0 };

describe('hills', () => {
  it('cut shapes into flat pieces that cover them exactly and lie on the ground', () => {
    const terrain = new Terrain(relief(bumpy));
    const shape: Spot[] = [[-31.3, -22.7], [27.9, -18.1], [12.2, 33.3]];
    let covered = 0;
    terrain.cut(shape, (p) => {
      covered += area(p);
      // Flat: the middle is level with the corners' average
      const mean = [0, 1].map((k) => p.reduce((s, q) => s + q[k], 0) / p.length);
      expect(terrain.at(mean[0], mean[1])).toBeCloseTo(p.reduce((s, q) => s + terrain.at(...q), 0) / p.length, 4);
    });
    expect(covered).toBeCloseTo(area(shape), 3);
  });

  it('draw even slopes with fewer triangles', () => {
    const count = (h: (x: number, z: number) => number) => {
      let n = 0;
      new Terrain(relief(h)).cells(() => n++);
      return n;
    };
    expect(count((x) => x * 0.1)).toBe(200);
    expect(count(bumpy)).toBeGreaterThan(1500);
  });

  it('carry a car that stands square to the slope and holds on its brakes', async () => {
    const map = await town((_, z) => z * 0.12);
    const ground = new CityGround(map);
    const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet(cityWalls(map, ground)));
    car.reset(0, -10, 0);
    for (let i = 0; i < 120; i++) car.update(idle, 1 / 60);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    expect(car.position.z).toBeCloseTo(-10, 0);
    expect(car.position.y).toBeGreaterThan(-1.2 + 0.2);
    expect(car.position.y).toBeLessThan(-1.2 + 0.8);
  });

  it('do not count as kerbs, however steep', async () => {
    const map = await town((x) => x * 0.3);
    const ground = new CityGround(map);
    const car = new Vehicle(ALPINE_A110, ground);
    // Along the slope at speed, then over the kerb
    car.reset(0, -30, 0);
    car.velocity.set(0, 0, 20);
    for (let i = 0; i < 90; i++) car.update({ ...idle, brake: 0, handbrake: 0 }, 1 / 60);
    expect(car.damage.wheels.some((w) => w.punctured)).toBe(false);
    expect(ground.sample(15, 0).height - ground.hump(15, 0)).toBeCloseTo(0.1, 2);
  });

  it('put walls at the height of the street beside them', async () => {
    const map = await town((_, z) => z * 0.12 + 50, 70);
    const ground = new CityGround(map);
    const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet(cityWalls(map, ground)));
    car.reset(0, -5, 0);
    car.velocity.set(0, 1.8, 15);
    for (let i = 0; i < 90; i++) car.update({ ...idle, brake: 0, handbrake: 0 }, 1 / 60);
    expect(car.crash.peakG).toBeGreaterThan(3);
    expect(car.position.z).toBeLessThan(10);
  });

  it('survive packing', async () => {
    const map = await town(bumpy);
    const again = await readCity(new File([JSON.stringify(encode(map))], 'hill.json'));
    again.relief!.heights.forEach((h, i) => expect(Math.abs(h - map.relief!.heights[i])).toBeLessThan(0.006));
    expect(again.relief!.tints).toEqual(map.relief!.tints);
    expect(again.buildings[0].s).toBe('village');
  });
});
