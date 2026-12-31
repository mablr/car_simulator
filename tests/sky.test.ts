import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { installAerialPerspective, resetAerialPerspective } from '../src/render/aerial';
import { airAhead, airView, skyLight, sunThrough, VIEW_H, VIEW_W } from '../src/render/atmosphere';
import { Climate, CLIMATE, CLOUD_EDGE, CLOUD_HIGH, CLOUD_TILE, type Moment, MOMENTS, SKY_PARS, type Weather, WEATHERS } from '../src/render/climate';
import { SkyDome } from '../src/render/sky';
import { expose } from '../src/render/weathered';

// @ts-ignore -- only here, not in the browser
const { readFileSync } = await import('node:fs');

const sine = (degrees: number) => Math.sin((degrees * Math.PI) / 180);
const look = (sun: number, up: number, along: number) => skyLight(sine(sun), up, along, [0, 0, 0, 0, 0, 0]);
const luma = (c: ArrayLike<number>) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

describe('air', () => {
  it('lets less of the sun through the lower it stands, and least of the blue', () => {
    let before = sunThrough(0, 1);
    for (const h of [60, 40, 20, 10, 5, 2, 0.5]) {
      const now = sunThrough(0, sine(h));
      for (let c = 0; c < 3; c++) expect(now[c]).toBeLessThan(before[c]);
      expect(now[2] / now[0]).toBeLessThan(before[2] / before[0]);
      before = now;
    }
    expect(sunThrough(0, sine(-2))).toEqual([0, 0, 0]);
    // Up where clouds are it shines longer, and whiter
    expect(sunThrough(3, sine(1))[1]).toBeGreaterThan(2 * sunThrough(0, sine(1))[1]);
  });

  it('is blue above, pale at the horizon by day, and red there at dusk', () => {
    const above = look(40, 1, 1), far = look(40, 0, 0), dusk = look(-2.5, 0, 1), dark = look(-2.5, 0, -1);
    expect(above[2] / above[0]).toBeGreaterThan(3);
    expect(far[2] / far[0]).toBeLessThan(1.5);
    expect(luma(far)).toBeGreaterThan(3 * luma(above));
    expect(dusk[0]).toBeGreaterThan(3 * dusk[2]);
    expect(dusk[0]).toBeGreaterThan(5 * dark[0]);
  });

  it('fades without a step from day to night', () => {
    let before = Infinity;
    for (const h of [34, 20, 11, 6, 3.5, 1.5, 0, -1, -2.5, -4, -6, -9]) {
      const now = luma(airView(h).mean);
      expect(now).toBeLessThan(before);
      expect(now).toBeGreaterThan(0);
      before = now;
    }
  });
});

describe('sky', () => {
  it('works ahead on a sky a little at a time, and comes to the same', () => {
    expect(airAhead(17, 25)).toBe(false);
    expect(airAhead(17, 25)).toBe(true);
    const { mean, dots } = airView(17);
    expect(luma(mean)).toBeGreaterThan(luma(airView(11).mean));
    expect(luma(mean)).toBeLessThan(luma(airView(20).mean));
    expect(dots[dots.length - 1]).toBeGreaterThan(0);
  });

  it('has clouds light up and go dark without a jump, all day round', () => {
    const climate = new Climate('morning', 'clear') as unknown as { hour: number; work(): void };
    const lit = CLIMATE.uCloudLit.value, before = new THREE.Color();
    for (let i = 0; i <= 4000; i++) {
      climate.hour = 4.5 + (i * 17) / 4000;
      climate.work();
      for (const c of ['r', 'g', 'b'] as const) {
        expect(lit[c]).toBeGreaterThanOrEqual(0);
        if (i) expect(Math.abs(lit[c] - before[c])).toBeLessThan(0.25);
      }
      before.copy(lit);
    }
  });

  it('brings all clouds, the ice too, back to where they were as the wind starts over', () => {
    const climate = new Climate('morning', 'clear'), at = CLIMATE.uCloudAt.value;
    const lap = 2 / ((8 / CLOUD_TILE) * climate.wind);
    at.x = 0;
    climate.update(lap * 0.75);
    expect(at.x).toBeCloseTo(1.5, 5);
    climate.update(lap * 0.5);
    expect(at.x).toBeCloseTo(0.5, 5);
    const fields = Number(readFileSync(new URL('../src/render/clouds.ts', import.meta.url), 'utf8').match(/const ICE = ([\d.]+)/)![1]) * (CLOUD_TILE / CLOUD_HIGH);
    expect(fields * 2).toBe(Math.round(fields * 2));
    at.set(0, 0, at.z);
  });

  const every = (Object.keys(MOMENTS) as Moment[]).flatMap((m) => (Object.keys(WEATHERS) as Weather[]).map((w) => [m, w] as const));

  it.each(every)('ends at the horizon in the colour of the haze: %s, %s', (moment, weather) => {
    new Climate(moment, weather);
    const dots = (CLIMATE.uSkyView.value as THREE.DataTexture).image.data as unknown as Uint16Array;
    const { uSkyHorizon: h, uSkySide: s, uSkyAway: a } = CLIMATE;
    for (let i = 0; i < VIEW_W; i++) {
      const c = 1 - 2 * (i / (VIEW_W - 1)) ** 2;
      for (const [k, n] of [['r', 0], ['g', 1], ['b', 2]] as const) {
        const ring = s.value[k] + 0.5 * c * (h.value[k] - a.value[k] + c * (h.value[k] + a.value[k] - 2 * s.value[k]));
        expect(ring).toBeGreaterThanOrEqual(0);
        expect(THREE.DataUtils.fromHalfFloat(dots[i * 4 + n])).toBeCloseTo(ring, 2);
      }
      expect(THREE.DataUtils.fromHalfFloat(dots[i * 4 + 3])).toBeCloseTo(1, 3);
    }
    for (let i = 0; i < VIEW_W * VIEW_H * 4; i++) expect(THREE.DataUtils.fromHalfFloat(dots[i])).toBeLessThan(20);
  });

  it('has the haze throw light as the sky does', () => {
    installAerialPerspective();
    const haze = THREE.ShaderChunk.fog_pars_fragment.match(/apSunScatter = ([\d.]+) \* ([\d.]+) .* \+ ([\d.]+) \* ([\d.]+) /)!.slice(1).map(Number);
    resetAerialPerspective();
    const [, wide, g1, tight, g2] = SKY_PARS.match(/return ([\d.]+) \* skyHg\( toSun, ([\d.]+) \) \+ ([\d.]+) \* skyHg\( toSun, ([\d.]+) \)/)!.map(Number);
    expect(haze[0]).toBe(wide);
    expect(haze[1]).toBeCloseTo((1 - g1) ** 3, 9);
    expect(haze[2]).toBe(tight);
    expect(haze[3]).toBeCloseTo((1 - g2) ** 3, 9);
  });

  it('has streets of clouds along the wind, and all of them repeat after the field', () => {
    const glsl = readFileSync(new URL('../src/render/clouds.ts', import.meta.url), 'utf8');
    // Drawn out where the second of the two stays the same
    const [, turn] = glsl.match(/vec2\( p\.x, ([\d.]+) \* p\.y - p\.x \)/)!.map(Number);
    expect(turn).toBe(Math.round(turn));
    const climate = new Climate('morning', 'clear'), at = CLIMATE.uCloudAt.value;
    at.set(0, 0, at.z);
    climate.update(1);
    expect(Math.abs(Math.atan2(at.y, at.x) - Math.atan2(1, turn))).toBeLessThan(0.1);
    at.set(0, 0, at.z);
    // Their shadows are thrown from between foot and top
    const [, foot, tall] = glsl.match(/uKind\.value\.set\(.*?, (\d+) - \d+ \* closed, (\d+) \+/)!.map(Number);
    expect(CLOUD_HIGH).toBeGreaterThan(foot);
    expect(CLOUD_HIGH).toBeLessThan(foot + tall / 2);
  });

  it('goes grey under a closed sky, and lets no sun through', () => {
    new Climate('morning', 'clear');
    const [blue, disc] = [CLIMATE.uSkyZenith.value.clone(), CLIMATE.uSunDisc.value.r];
    new Climate('morning', 'storm');
    const grey = CLIMATE.uSkyZenith.value;
    expect(blue.b / blue.r).toBeGreaterThan(2 * (grey.b / grey.r));
    expect(CLIMATE.uSunDisc.value.r).toBeLessThan(disc / 100);
  });

  it('throws the shadow of the very cloud that hides the sun', () => {
    const material = new THREE.MeshLambertMaterial();
    expose(material);
    const lib = THREE.ShaderLib.lambert;
    const shader = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader } as THREE.WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    const [, high, scale] = shader.fragmentShader.match(/max\( uCloudSun\.y, 0\.12 \) \* ([\d.]+) \) \* ([\d.e+-]+) \+ uCloudDrift\.xy/)!;
    expect(Number(high)).toBe(CLOUD_HIGH);
    expect(Number(scale)).toBeCloseTo(1 / CLOUD_TILE, 9);
    // It begins where the cloud itself does, and wisps, which are never broad, throw hardly any
    const glsl = readFileSync(new URL('../src/render/clouds.ts', import.meta.url), 'utf8');
    const from = glsl.match(/smoothstep\( (vec2\( [\d., ]+ \)) - uFrom\.z/)![1];
    expect(shader.fragmentShader).toContain(`smoothstep( ${from} - uCloudShare, vec2( ${(1 + CLOUD_EDGE).toFixed(2)}, `);
    expect(shader.fragmentShader).toContain('over.x * over.y * uCloudDrift.z');
    // The sea carries both this and the sky: no name may be given twice
    const names = (glsl: string) => [...glsl.matchAll(/^\s*uniform \w+ ([^;[]+)/gm)].flatMap((m) => m[1].split(',').map((n) => n.trim()));
    const mine = names(SKY_PARS);
    expect(mine).toContain('uSkyView');
    expect(names(shader.fragmentShader).filter((n) => mine.includes(n))).toEqual([]);
  });

  it('asks for no more than two pictures by day and a third at night', () => {
    const sky = new SkyDome(9000);
    const named = sky.material.fragmentShader.match(/uniform sampler2D [^;]+/g)!.join(',');
    expect(named.match(/\bu[A-Z]\w+/g)!.sort()).toEqual(['uCloudDome', 'uMilky', 'uSkyView']);
    for (const name of named.match(/\bu[A-Z]\w+/g)!) expect(sky.material.uniforms).toHaveProperty(name);
    sky.dispose();
  });
});

it('does not let the moon shine through rain', () => {
  const night = (weather: 'clear' | 'rain') => {
    const climate = new Climate();
    climate.setMoment('night');
    climate.setWeather(weather);
    for (let i = 0; i < 60; i++) climate.update(0.3);
    return climate.light.power;
  };
  expect(night('clear')).toBeGreaterThan(0.4);
  expect(night('rain')).toBeLessThan(0.002);
});
