import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { build, type Carmap, problems } from '../src/world/carmap';
import { cityFrom, encode } from '../src/world/cityFile';
import { CityGround, cityWalls, pairs } from '../src/world/cityGround';

// @ts-expect-error node types are not installed; tests run in node
const { readFileSync } = await import('node:fs');
const guide: string = readFileSync(new URL('../public/make-a-map.md', import.meta.url), 'utf8');
/** The very example the instructions give */
const example = (): Carmap => JSON.parse(guide.match(/```json\n(\{\n {2}"format"[\s\S]*?)```/)![1]);
const idle = { throttle: 0, brake: 1, steer: 0, handbrake: 1, clutch: 0 };
const slope = { area: [-200, -200, 200, 200] as [number, number, number, number], columns: 41, rows: 41, heights: Array.from({ length: 41 * 41 }, (_, k) => 300 + (40 - Math.floor(k / 41)) * 0.8 + (k % 41) * 0.2) };

function drive(map: ReturnType<typeof build>) {
  const ground = new CityGround(map);
  const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet(cityWalls(map, ground)));
  return { ground, car };
}

describe('.carmap files', () => {
  it('work as the instructions say', () => {
    const odd: string[] = [];
    const map = build(example(), (text) => odd.push(text));
    expect(odd).toEqual([]);
    const { ground, car } = drive(map);
    // East is -X and north is +Z: 100 m west of the middle, facing east
    expect(map.start.x).toBeCloseTo(100, 0);
    expect(Math.sin(map.start.heading)).toBeLessThan(-0.99);
    expect(ground.kindAt(0, 60)).toBe(2); // cobbles in Church Lane
    expect(map.trees.length).toBeGreaterThan(50); // the wood
    expect(map.buildings.map((b) => b.s)).toEqual(expect.arrayContaining(['shop', 'church']));
    car.reset(map.start.x, map.start.z, map.start.heading);
    for (let i = 0; i < 30; i++) car.update(idle, 1 / 60);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    expect(car.crash.peakG).toBeLessThan(2);
  });

  it.each(['village', 'city'] as const)('give a %s streets level from side to side on a slope, and houses that stand on it', (look) => {
    const map = build({ ...example(), look, relief: slope });
    const { ground } = drive(map);
    // North is uphill
    expect(ground.hump(0, 100) - ground.hump(0, 20)).toBeGreaterThan(5);
    expect(Math.abs(ground.hump(80, -0.5) - ground.hump(80, 5))).toBeLessThan(0.25);
    for (const b of map.buildings) {
      for (const [x, z] of pairs(b.p[0])) {
        expect(b.y0).toBeLessThan(ground.hump(x, z));
        expect(b.y1).toBeGreaterThan(ground.hump(x, z));
      }
    }
  });

  it('say what is wrong and where', () => {
    const map = { ...example(), look: 'mars', relief: { ...slope, rows: 40 } } as unknown as Carmap;
    map.buildings![1].outline[2] = [1] as never;
    map.roads[0].kind = 'river';
    expect(problems(map)).toEqual([
      expect.stringContaining('look: "mars"'), expect.stringContaining('roads[0].kind: "river"'),
      expect.stringContaining('buildings[1].outline[2]: must be [east, north]'), expect.stringContaining('relief.heights: must hold columns x rows = 1640'),
    ]);
    expect(() => build({ ...example(), version: 2 })).toThrow('newer than this game');
  });

  it('are suspected when the relief is upside down', () => {
    const odd: string[] = [];
    const hill = { ...slope, heights: slope.heights.map((h, k) => (Math.floor(k / 41) >= 29 && Math.floor(k / 41) <= 31 && k % 41 >= 29 && k % 41 <= 34 ? h + 20 : h)) };
    build({ ...example(), relief: hill }, (text) => odd.push(text));
    expect(odd).toEqual([expect.stringContaining('upside down')]);
  });

  it('are kept packed without losing anything', () => {
    const map = build({ ...example(), relief: slope });
    const again = cityFrom(JSON.parse(JSON.stringify(encode(map))));
    expect(again).toMatchObject({ start: map.start, trees: map.trees, streets: map.streets });
    expect(again.surfaces.length).toBe(map.surfaces.length);
    expect(again.relief!.heights.length).toBe(map.relief!.heights.length);
  });
});
