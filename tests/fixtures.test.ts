import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Ground } from '../src/physics/ground';
import { ObstacleSet } from '../src/physics/obstacles';
import { ALPINE_A110, RED_BULL_RB19 } from '../src/physics/carSpec';
import { Post } from '../src/physics/post';
import { Rail } from '../src/physics/rail';
import { Vehicle } from '../src/physics/vehicle';
import { readCity } from '../src/world/cityFile';
import { CityGround, cityWalls } from '../src/world/cityGround';
import { KERB_PROFILE, Kerbs } from '../src/world/kerbs';
import { SpaScenery } from '../src/world/spaScenery';
import { SPA_SCENERY_DATA } from '../src/world/spaSceneryData';

// @ts-expect-error no Node types here
const { readFileSync } = await import('node:fs');
const spa = await readCity(new Blob([readFileSync(new URL('../public/maps/spa.bin', import.meta.url))]));
const ground = new CityGround(spa);
const scenery = new SpaScenery({ groundAt: (x, z) => ground.hump(x, z) }, SPA_SCENERY_DATA);

describe('things that give way to a car', () => {
  it('have an obstacle for each one that is drawn, and something to show once hit', () => {
    expect(scenery.fixtures.length).toBeGreaterThan(9);
    for (const f of scenery.fixtures) {
      expect(f.homes.length).toBeGreaterThan(0);
      expect(f.obstacles).toHaveLength(f.homes.length);
      f.obstacles.forEach((o, i) => {
        // Drawn where it is solid
        const at = new THREE.Vector3().setFromMatrixPosition(f.homes[i]);
        expect(Math.hypot(at.x - o.position.x, at.z - o.position.z)).toBeLessThan(0.6);
        if (o instanceof Post || o instanceof Rail) expect(f.bent).toBeDefined();
        else if (!o.movable) expect(f.loose).toBeDefined();
      });
    }
  });

  it('hold hoardings where the map ends, however hard they are hit', () => {
    expect(cityWalls(spa, ground).filter((o) => o instanceof Rail).length).toBeGreaterThanOrEqual(spa.hoardings!.length);
    const row = Array.from({ length: 9 }, (_, i) => new Rail(new THREE.Vector3((i - 4) * 2.5, 0, 0), Math.PI / 2, 2.5, 2.1, 60000, 120, false));
    const flat: Ground = { sample: () => ({ height: 0, normal: new THREE.Vector3(0, 1, 0), grip: 1, drag: 1, kind: 'asphalt' }) };
    for (const speed of [20, 50]) {
      const car = new Vehicle(ALPINE_A110, flat, new ObstacleSet(row));
      car.reset(0, -12, 0);
      car.velocity.set(0, 0, speed);
      for (let i = 0; i < 90; i++) car.update({ throttle: 1, brake: 0, steer: 0, handbrake: 0 }, 1 / 60);
      expect(car.position.z).toBeLessThan(0);
      expect(row.some((r) => r.dent !== 0)).toBe(true);
      expect(row.some((r) => r.broken)).toBe(false);
    }
  });

  it('make houses in the distance solid, too', () => {
    const set = new ObstacleSet(cityWalls(spa, ground));
    for (const b of spa.backdrop!.slice(0, 50)) expect(set.near(new THREE.Vector3(b.x, (b.y0 + b.y1) / 2, b.z), 1).length).toBeGreaterThan(0);
  });
});

describe('kerbs', () => {
  it('can be ridden flat out without a puncture', () => {
    const own = new CityGround(spa);
    own.lay(new Kerbs(SPA_SCENERY_DATA.kerbs));
    for (const spec of [RED_BULL_RB19, ALPINE_A110]) {
      for (const [n, speed] of [[0, 60], [3, 70], [8, 45], [14, 60]]) {
        const k = SPA_SCENERY_DATA.kerbs[n];
        const [a, b] = [k.points[0], k.points[2]];
        const heading = Math.atan2(b[0] - a[0], b[1] - a[1]);
        // From the track across it at a shallow angle, and on to the grass
        const slant = heading + k.side * 0.12;
        const car = new Vehicle(spec, own);
        car.reset(a[0] - Math.sin(slant) * 9, a[1] - Math.cos(slant) * 9, slant);
        car.velocity.set(Math.sin(slant) * speed, 0, Math.cos(slant) * speed);
        for (let i = 0; i < 4; i++) car.wheelSpeeds[i] = speed / 0.34;
        for (let i = 0; i < 90; i++) car.update({ throttle: 0.2, brake: 0, steer: 0, handbrake: 0 }, 1 / 60);
        expect(car.damage.wheels.filter((w) => w.punctured), `${spec.name}, kerb ${n}`).toHaveLength(0);
      }
    }
  });
  const kerbs = new Kerbs([{ points: [[0, 0], [0, 40]], side: 1, width: 2 }]);
  it('are as high for the wheels as they are drawn', () => {
    const side = kerbs.at(1, 20) > 0 ? 1 : -1;
    expect(kerbs.at(-side, 20)).toBe(0);
    for (const [s, h] of KERB_PROFILE.slice(0, 3)) expect(Math.abs(kerbs.at(side * (s * 2 + 1e-6), 20) - h)).toBeLessThan(0.008);
    expect(kerbs.at(side * 2.1, 20)).toBe(0);
    expect(kerbs.at(side, 60)).toBe(0);
  });
  it('lift the ground of the race track, and grip like concrete', () => {
    const own = new CityGround(spa);
    own.lay(new Kerbs(SPA_SCENERY_DATA.kerbs));
    let raised = 0;
    for (const k of SPA_SCENERY_DATA.kerbs) {
      const [a, b] = [k.points[1], k.points[2]];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const [x, z] = [(a[0] + b[0]) / 2 + ((b[1] - a[1]) / l) * k.side * 0.8, (a[1] + b[1]) / 2 - ((b[0] - a[0]) / l) * k.side * 0.8];
      const plain = ground.sample(x, z).height;
      const g = own.sample(x, z);
      if (g.height > plain + 0.05 && g.height < plain + 0.11 && g.kind === 'asphalt') raised++;
    }
    expect(raised).toBeGreaterThan(SPA_SCENERY_DATA.kerbs.length * 0.9);
  });
});

describe('the ground a car feels at Spa', () => {
  it('is sand in the gravel traps only, and turf around them', () => {
    const { x0, z0, step, columns, tints, palette } = spa.relief!;
    let sand = 0, soft = 0;
    tints.forEach((tint, i) => {
      const { kind, soil, rough } = ground.sample(x0 + (i % columns) * step, z0 + Math.floor(i / columns) * step);
      if (kind === 'asphalt') expect(soil).toBeUndefined();
      expect(rough).toBeGreaterThan(0);
      if (soil) soft++;
      if (soil !== 'sand') return;
      sand++;
      expect(['#c0ab7c', '#b8a375']).toContain(palette[tint]);
    });
    expect(sand).toBeGreaterThan(1000);
    expect(soft).toBeGreaterThan(10 * sand);
  });
});
