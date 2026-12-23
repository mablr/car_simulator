import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { encode, readCity } from '../src/world/cityFile';
import { CityGround, cityWalls } from '../src/world/cityGround';
import { inspect } from '../src/world/localMaps';
import { MAPS } from '../src/world/maps';

// @ts-expect-error node types are not installed; tests run in node
const { readFileSync } = await import('node:fs');
const example = readFileSync(new URL('./old-map.json', import.meta.url), 'utf8');
const file = (content: unknown, name = 'my town.json') => new File([typeof content === 'string' ? content : JSON.stringify(content)], name);
const street = { k: 'asphalt', p: [[0, 0, 50, 0, 50, 50, 0, 50]] };
const start = { x: 25, z: 25, heading: 0 };

describe('maps in the older plain form', () => {
  it('can be driven on, with walls that stop the car', async () => {
    const map = await readCity(file(example));
    const ground = new CityGround(map);
    const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet(cityWalls(map, ground)));
    car.reset(map.start.x, map.start.z, map.start.heading);
    const controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0, clutch: 0 };
    for (let i = 0; i < 60; i++) car.update(controls, 1 / 60);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    // Into the house front at x = 12, from the street
    car.reset(0, 0, Math.PI / 2);
    car.velocity.set(12, 0, 0);
    for (let i = 0; i < 120; i++) car.update(controls, 1 / 60);
    expect(car.crash.peakG).toBeGreaterThan(3);
    expect(car.position.x).toBeLessThan(12);
  });

  it('need only a start and surfaces, drawn either way round', async () => {
    const [ring] = street.p;
    const back = [0, 50, 50, 50, 50, 0, 0, 0];
    const a = await readCity(file({ start, surfaces: [{ k: 'asphalt', p: [ring] }] }));
    const b = await readCity(file({ start, surfaces: [{ k: 'asphalt', p: [back] }] }));
    expect(a.bounds).toEqual([0, 0, 50, 50]);
    expect(a.surfaces[0].p[0]).toEqual(ring);
    expect(b.surfaces[0].p[0]).toEqual(ring);
  });

  it('take their name from the map, or else the file', async () => {
    expect((await inspect(file({ name: 'Mine', start, surfaces: [street] }))).name).toBe('Mine');
    expect((await inspect(file({ start, surfaces: [street] }))).name).toBe('my town');
  });

  it('survive packing', async () => {
    const map = await readCity(file(example));
    const again = await readCity(file(encode(map)));
    expect(again).toMatchObject({ name: map.name, labels: map.labels, bounds: map.bounds, surfaces: map.surfaces, streets: map.streets });
  });

  it('preserve optional atmosphere hint across plain and packed formats without breaking existing bins', async () => {
    const nightPlain = await readCity(file({ name: 'Night Town', atmosphere: 'night', start, surfaces: [street] }));
    expect(nightPlain.atmosphere).toBe('night');
    const nightPacked = await readCity(file(encode(nightPlain)));
    expect(nightPacked.atmosphere).toBe('night');

    const duskPlain = await readCity(file({ name: 'Dusk Town', atmosphere: 'dusk', start, surfaces: [street] }));
    expect(duskPlain.atmosphere).toBe('dusk');
    const duskPacked = await readCity(file(encode(duskPlain)));
    expect(duskPacked.atmosphere).toBe('dusk');

    // Existing built-in maps decode cleanly with undefined atmosphere (defaulting to Deep Night in runtime)
    const citeBin = readFileSync(new URL('../public/maps/cite.bin', import.meta.url));
    const citeMap = await readCity(new Blob([citeBin]));
    expect(citeMap.atmosphere).toBeUndefined();
    expect(citeMap.lamps.length).toBeGreaterThan(100);
  });

  it.each([
    ['a file that is not JSON', 'hello', 'not valid JSON'],
    ['another JSON file', { name: 'package' }, 'not a map'],
    ['an unknown surface', { start, surfaces: [{ ...street, k: 'lava' }] }, 'unknown kind'],
    ['a broken outline', { start, surfaces: [{ k: 'asphalt', p: [[0, 0, 5]] }] }, 'outline'],
    ['a start off the street', { start: { ...start, x: 80 }, surfaces: [street] }, 'not on a street'],
    ['a map too large', { start, surfaces: [{ k: 'asphalt', p: [[0, 0, 9000, 0, 9000, 9000, 0, 9000]] }] }, 'larger'],
  ])('are refused with a reason: %s', async (_, content, reason) => {
    await expect(inspect(file(content))).rejects.toThrow(reason);
  });
});

describe('built-in Copacabana map', () => {
  it('is the default built-in map and drives cleanly from start', async () => {
    expect(MAPS.map((m) => m.id)).toEqual(['copacabana', 'portugal', 'cite', 'test']);
    expect(MAPS[0].name).toBe('Copacabana, Rio de Janeiro');
    expect(MAPS[1].name).toBe('Rally de Portugal — Fafe');

    const bin = readFileSync(new URL('../public/maps/copacabana.bin', import.meta.url));
    const map = await readCity(new Blob([bin]));
    expect(map.name).toBe('Copacabana, Rio de Janeiro');
    expect(map.buildings.length).toBeGreaterThan(1000);
    expect(map.relief?.heights.length).toBeGreaterThan(0);
    expect(map.horizon?.heights.length).toBeGreaterThan(0);
    expect(map.backdrop?.length).toBeGreaterThan(0);

    const ground = new CityGround(map);
    expect(ground.paved(map.start.x, map.start.z)).toBe(true);

    const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet(cityWalls(map, ground)));
    car.reset(map.start.x, map.start.z, map.start.heading);
    const idle = { throttle: 0, brake: 0, steer: 0, handbrake: 0, clutch: 0 };
    for (let i = 0; i < 60; i++) car.update(idle, 1 / 60);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    expect(car.crash.peakG).toBeLessThan(1);

    const drive = { throttle: 0.7, brake: 0, steer: 0, handbrake: 0, clutch: 0 };
    for (let i = 0; i < 120; i++) car.update(drive, 1 / 60);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    expect(Math.hypot(car.position.x - map.start.x, car.position.z - map.start.z)).toBeGreaterThan(5);
    expect(car.crash.peakG).toBeLessThan(2);
  });
});

describe('built-in Rally de Portugal — Fafe map', () => {
  it('decodes cleanly with dirt gravel surfaces, relief, horizon & buildings and drives on dirt from start', async () => {
    expect(MAPS.find((m) => m.id === 'portugal')?.name).toBe('Rally de Portugal — Fafe');

    const bin = readFileSync(new URL('../public/maps/portugal.bin', import.meta.url));
    const map = await readCity(new Blob([bin]));
    expect(map.name).toBe('Rally de Portugal — Fafe');
    expect(map.surfaces.some((s) => s.k === 'park')).toBe(true);
    expect(map.buildings.length).toBeGreaterThan(100);
    expect(map.relief?.heights.length).toBeGreaterThan(0);
    expect(map.horizon?.heights.length).toBeGreaterThan(0);
    expect(map.backdrop?.length).toBeGreaterThan(0);

    const ground = new CityGround(map);
    expect(ground.paved(map.start.x, map.start.z)).toBe(true);
    expect(ground.kindAt(map.start.x, map.start.z)).toBe(5);
    const startSample = ground.sample(map.start.x, map.start.z);
    expect(startSample.kind).toBe('dirt');
    expect(startSample.grip).toBeCloseTo(0.72, 3);
    expect(startSample.drag).toBeCloseTo(2.1, 3);
    // Multi-frequency washboard gravel bump stays well below kerb pinch threshold (STEEP ~ 0.1425)
    expect(startSample.kerb?.slope ?? 0).toBeLessThan(0.11);

    const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet(cityWalls(map, ground)));
    car.reset(map.start.x, map.start.z, map.start.heading);
    const idle = { throttle: 0, brake: 0, steer: 0, handbrake: 0, clutch: 0 };
    for (let i = 0; i < 60; i++) car.update(idle, 1 / 60);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    expect(car.surfaceKind).toBe('dirt');
    expect(car.crash.peakG).toBeLessThan(1);

    const drive = { throttle: 0.7, brake: 0, steer: 0, handbrake: 0, clutch: 0 };
    for (let i = 0; i < 120; i++) car.update(drive, 1 / 60);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    expect(car.surfaceKind).toBe('dirt');
    expect(car.dirtIntensity).toBeGreaterThan(0.1);
    expect(car.damage.wheels.every((w) => !w.punctured && !w.lost)).toBe(true);
    expect(Math.hypot(car.position.x - map.start.x, car.position.z - map.start.z)).toBeGreaterThan(5);
    expect(car.crash.peakG).toBeLessThan(2);
  });
});
