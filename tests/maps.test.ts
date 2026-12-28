import { describe, expect, it } from 'vitest';
import { ALPINE_A110, RED_BULL_RB19 } from '../src/physics/carSpec';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { encode, readCity } from '../src/world/cityFile';
import { CityGround, cityWalls } from '../src/world/cityGround';
import { inspect } from '../src/world/localMaps';
import { defaultCarForMap, MAPS } from '../src/world/catalog';
import { chosenCar } from '../src/world/maps';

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

describe('built-in maps', () => {
  it('open with Paris, then Copacabana, which can be driven on from its start', async () => {
    expect(MAPS.map((m) => m.id)).toEqual(['cite', 'copacabana', 'portugal', 'spa', 'test']);
    expect(defaultCarForMap('cite')).toBe('a110');
    expect(defaultCarForMap('portugal')).toBe('quattro');
    expect(defaultCarForMap('spa')).toBe('rb19');
    expect(chosenCar('spa')).toBe('rb19');
    const map = await readCity(new Blob([readFileSync(new URL('../public/maps/copacabana.bin', import.meta.url))]));
    const ground = new CityGround(map);
    const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet(cityWalls(map, ground)));
    car.reset(map.start.x, map.start.z, map.start.heading);
    const drive = (throttle: number) => car.update({ throttle, brake: 0, steer: 0, handbrake: 0 }, 1 / 60);
    for (let i = 0; i < 60; i++) drive(0);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    for (let i = 0; i < 120; i++) drive(0.7);
    expect(Math.hypot(car.position.x - map.start.x, car.position.z - map.start.z)).toBeGreaterThan(5);
    expect(car.crash.peakG).toBeLessThan(2);
  });

  it('include Rally de Portugal — Fafe with a flush dirt stage ready to drive', async () => {
    const entry = MAPS.find((m) => m.id === 'portugal');
    expect(entry?.name).toBe('Rally de Portugal — Fafe');
    const map = await readCity(new Blob([readFileSync(new URL('../public/maps/portugal.bin', import.meta.url))]));
    expect(map.name).toBe('Rally de Portugal — Fafe');
    const ground = new CityGround(map);
    const atStart = ground.sample(map.start.x, map.start.z);
    expect(atStart.kind).toBe('dirt');
    expect(atStart.grip).toBeCloseTo(0.72, 2);
    expect(atStart.drag).toBeCloseTo(2.1, 2);
    expect(Math.abs(atStart.kerb!.height)).toBeLessThan(0.02);
    expect(atStart.kerb!.slope).toBeLessThan(0.14);

    const car = new Vehicle(ALPINE_A110, ground, new ObstacleSet(cityWalls(map, ground)));
    car.reset(map.start.x, map.start.z, map.start.heading);
    const drive = (throttle: number) => car.update({ throttle, brake: 0, steer: 0, handbrake: 0 }, 1 / 60);
    for (let i = 0; i < 60; i++) drive(0);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    for (let i = 0; i < 150; i++) drive(0.7);
    expect(Math.hypot(car.position.x - map.start.x, car.position.z - map.start.z)).toBeGreaterThan(5);
    expect(car.crash.peakG).toBeLessThan(2);
    expect(car.damage.wheels.some((w) => w.punctured)).toBe(false);
  });

  it('include Circuit de Spa-Francorchamps with Red Bull RB19 ready to launch off pole', async () => {
    const entry = MAPS.find((m) => m.id === 'spa');
    expect(entry?.name).toBe('Circuit de Spa-Francorchamps');
    expect(entry?.defaultCar).toBe('rb19');
    const map = await readCity(new Blob([readFileSync(new URL('../public/maps/spa.bin', import.meta.url))]));
    expect(map.name).toBe('Circuit de Spa-Francorchamps');
    const ground = new CityGround(map);
    const atStart = ground.sample(map.start.x, map.start.z);
    expect(atStart.kind).toBe('asphalt');

    const car = new Vehicle(RED_BULL_RB19, ground, new ObstacleSet(cityWalls(map, ground)));
    car.reset(map.start.x, map.start.z, map.start.heading);
    const drive = (throttle: number) => car.update({ throttle, brake: 0, steer: 0, handbrake: 0 }, 1 / 60);
    for (let i = 0; i < 60; i++) drive(0);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    for (let i = 0; i < 120; i++) drive(0.75);
    expect(Math.hypot(car.position.x - map.start.x, car.position.z - map.start.z)).toBeGreaterThan(10);
    expect(car.crash.peakG).toBeLessThan(2);
    expect(car.damage.wheels.some((w) => w.punctured)).toBe(false);
  });
});
