// @ts-expect-error node types are not installed; tests run in node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { NearGround } from '../src/render/nearGround';
import { closed, Course } from '../src/world/circuit';
import { readCity } from '../src/world/cityFile';
import { CityGround } from '../src/world/cityGround';
import { Kerbs } from '../src/world/kerbs';
import { SPA_SCENERY_DATA } from '../src/world/spaSceneryData';

it('knows the ground around a car without asking for it again for every drop', async () => {
  const map = await readCity(new Blob([readFileSync(new URL('../public/maps/spa.bin', import.meta.url))])), ground = new CityGround(map);
  ground.lay(new Kerbs(SPA_SCENERY_DATA.kerbs));
  const course = new Course(closed(map.streets.find((s) => s.n === 'Circuit de Spa-Francorchamps')!.p));
  let asked = 0, looks = 0, worst = 0, off = 0;
  const near = new NearGround((x, z) => { asked++; return ground.heightAt(x, z); });
  // Once round at 180 km/h, 200 drops in every picture up to 5 m beside the middle and 6 m along
  for (let s = 0, n = 0; s < course.length; s += 50 / 60) {
    const [x, z] = course.at(s);
    for (let k = 0; k < 200; k++, n++) {
      const u = x + (((n * 0.618034) % 1) - 0.5) * 10, v = z + (((n * 0.754878) % 1) - 0.5) * 12;
      const wrong = Math.abs(near.at(u, v) - ground.heightAt(u, v));
      looks++;
      worst = Math.max(worst, wrong);
      if (wrong > 0.01) off++;
    }
  }
  expect(asked / looks).toBeLessThan(0.4);
  // Seldom more than a drop is wide, and never as much as a kerb is high
  expect(off / looks).toBeLessThan(0.02);
  expect(worst).toBeLessThan(0.07);
});

it('does not take the road over a bridge for the one under it', () => {
  // The bridge counts until the car is close to it
  let under = false;
  const near = new NearGround((_x, z) => (!under && z > 10 && z < 20 ? 6 : 0));
  for (let z = 0; z < 30; z += 0.3) near.at(0.2, z);
  expect(near.at(0.2, 15)).toBe(6);
  under = true;
  near.follow(0, 11);
  for (let z = 0; z < 30; z += 0.3) expect(near.at(0.2, z)).toBe(0);
});
