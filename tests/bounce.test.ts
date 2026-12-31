import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOUNCE, Bounce, BOUNCE_UNIFORMS, installBounce, resetBounce, shapesOf } from '../src/render/bounce';
import type { Order, Reply } from '../src/render/bounce.worker';
import { Climate } from '../src/render/climate';
import type { World } from '../src/world/kit';
import { eased, Field, GROW, half, heights, LAYERS, LEVELS, type Lit, type Patch, type Shape, SHEETS, TOP, thrown } from '../src/render/bounceField';

const quad = (a: number, b: number, c: number, d: number) => [a, b, c, a, c, d];
let ids = 0;
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, rgb: [number, number, number] = [0.5, 0.5, 0.5]): Shape {
  const p = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  return { id: ids++, position: Float32Array.from(p.flat()), index: Uint16Array.from([...quad(4, 5, 6, 7), ...quad(1, 0, 3, 2), ...quad(5, 1, 2, 6), ...quad(0, 4, 7, 3), ...quad(7, 6, 2, 3), ...quad(0, 1, 5, 4)]), rgb };
}
const ground = (y = 0): Shape => ({ id: ids++, position: Float32Array.from([-450, y, -450, 450, y, -450, 450, y, 450, -450, y, 450]), index: Uint16Array.from([0, 2, 1, 0, 3, 2]), rgb: [0.2, 0.2, 0.2] });
const NOON: Lit = { way: [0, 1, 0], sun: [4, 4, 4], sky: [1, 1, 1], lamp: [0, 0, 0] };
/** Low, from the side of positive x */
const EVENING: Lit = { way: [0.8, 0.6, 0], sun: [4, 4, 4], sky: [1, 1, 1], lamp: [0, 0, 0] };

function field(shapes: Shape[], light = NOON, options = {}) {
  const f = new Field({ spots: 32, rays: 48, bed: -60, ...options });
  shapes.forEach((s) => f.shapes.add(s));
  f.lit(light);
  f.centre(0, 0);
  return f;
}
function finish(f: Field, each?: (p: Patch) => void) {
  for (let i = 0; i < 1e5; i++) {
    const done = f.work();
    if (done === false) return f;
    if (typeof done === 'object') each?.(done);
  }
  throw new Error('never done');
}
/** Light from the sky that falls on something facing `n`, against all there is */
const sky = (f: Field, x: number, y: number, z: number, n = [0, 1, 0]) => { const s = f.at(0, x, y, z).sky; return s[3] + s[0] * n[0] + s[1] * n[1] + s[2] * n[2]; };
const glow = (f: Field, x: number, y: number, z: number, n: number[]) => { const g = f.at(0, x, y, z).glow; const k = Math.max(0, 1 + g[3] * n[0] + g[4] * n[1] + g[5] * n[2]); return [g[0] * k, g[1] * k, g[2] * k]; };

describe('numbers of 16 bits', () => {
  it('come back as three.js reads them', () => {
    for (const v of [0, 1, -1, 0.5, 0.3333, 43.71, -0.02, 1500]) expect(THREE.DataUtils.fromHalfFloat(half(v))).toBeCloseTo(v, v > 100 ? -1 : v > 10 ? 1 : 3);
    expect(half(1e9)).toBe(0x7bff);
  });
});

describe('the map as columns', () => {
  const top = (shapes: Shape[], x: number, z: number) => { const f = finish(field(shapes)), c = f.columns[0].at(x, z); return { top: f.columns[0].is[c * 8 + TOP], solid: (y: number) => f.columns[0].solid(c, y), low: f.columns[0].low[c] }; };

  it('a house is solid down into the ground, wherever its underside lies', () => {
    for (const under of [0.3, 0, -0.1, -2]) {
      const { solid, low } = top([ground(), box(4, under, 4, 12, 15, 12)], 8.5, 8.5);
      expect([0.1, 7, 14.9].map(solid)).toEqual([true, true, true]);
      expect(solid(15.1)).toBe(false);
      expect(low).toBeCloseTo(0, 4);
    }
  });

  it('a bridge hangs, and whoever is below is free', () => {
    const { solid } = top([ground(), box(-12, 6, -40, 12, 7.2, 40)], 0.5, 0.5);
    expect([-1, 1, 5.9, 6.5, 7.5].map(solid)).toEqual([true, false, false, true, false]);
  });
});

describe('things on things', () => {
  const solid = (shapes: Shape[], y: number) => { const f = finish(field(shapes)); return f.columns[0].solid(f.columns[0].at(0.5, 0.5), y); };
  const deck = box(-12, 6, -40, 12, 7.2, 40);

  it('a stand with steps below its roof stays open', () => {
    const steps = [box(-6, 1, -20, 6, 1.6, 20), box(-6, 1.55, -20, 6, 1.8, 20)], roof = [box(-9, 7.4, -30, 9, 7.55, 30), box(-9, 7.56, -30, 9, 7.7, 30)];
    const all = [ground(), ...steps, ...roof];
    expect([1.5, 3, 6, 7.5].map((y) => solid(all, y))).toEqual([true, false, false, true]);
  });
  it('ground on a block of stone is still ground, a bridge over water still a bridge', () => {
    expect(solid([ground(), box(-9, -6, -9, 9, -1.5, 9)], -20)).toBe(true);
    const f = finish(field([box(-9, 3, -60, 9, 4, 60)], NOON, { bed: 0 })), c = f.columns[0].at(0.5, 0.5);
    expect([-0.5, 1.5, 3.5, 5].map((y) => f.columns[0].solid(c, y))).toEqual([true, false, true, false]);
  });
  it('a house far below the sea stands on its own ground', () => {
    const f = finish(field([ground(-180), box(-9, -180.5, -9, 9, -170, 9)], NOON, { bed: -1e4 }));
    expect(f.at(0, 1, -179, 1).base).toBeCloseTo(-180, 1);
    expect(sky(f, 21, -179, 1)).toBeGreaterThan(0.7);
  });
  it('spots stand above a steep slope, and light gets to them', () => {
    const slope: Shape = { id: ids++, position: Float32Array.from([-100, -140, -100, 100, 140, -100, 100, 140, 100, -100, -140, 100]), index: Uint16Array.from([0, 2, 1, 0, 3, 2]), rgb: [0.2, 0.2, 0.2] };
    const f = finish(field([slope]));
    for (const x of [-20.5, 1.5, 12.5]) expect(f.at(0, x, 1.4 * x + 1.2, 1).free).toBe(2);
    expect(f.at(0, 1, 3, 1).sky[3]).toBeGreaterThan(0.2);
  });
  it('a roof on a wall leaves the wall whole, also with a rim around it', () => {
    for (const rim of [0, 0.8]) expect(solid([ground(), box(-2, 0, -2, 2, 9 + rim, 2), box(-9, 8, -9, 9, 9, 9)], 4)).toBe(true);
  });
  it('a road on a bridge does not fill what is below, a pillar does', () => {
    const road: Shape = { id: ids++, position: Float32Array.from([-9, 7.25, -40, 9, 7.25, -40, 9, 7.25, 40, -9, 7.25, 40]), index: Uint16Array.from([0, 2, 1, 0, 3, 2]), rgb: [0.1, 0.1, 0.1] };
    expect(solid([ground(), deck, road], 3)).toBe(false);
    expect(solid([ground(), deck, road, box(-2, -1, -2, 2, 6.8, 2)], 3)).toBe(true);
  });
});

describe('light at a spot', () => {
  it('is all of it in the open', () => {
    const f = finish(field([ground()])), s = f.at(0, 1, 1, 1);
    expect(sky(f, 1, 1, 1)).toBeCloseTo(1, 1);
    expect(sky(f, 1, 1, 1, [1, 0, 0])).toBeCloseTo(0.5, 1);
    // Nothing comes from above but sky, and the ground lights what faces it as much as it always did
    expect(glow(f, 1, 1, 1, [0, 1, 0])[0]).toBeLessThan(0.1);
    expect(glow(f, 1, 1, 1, [0, -1, 0])[0]).toBeGreaterThan(0.8);
    expect(glow(f, 1, 1, 1, [0, -1, 0])[0]).toBeLessThan(1.25);
    expect(s.free).toBe(2);
  });

  it('gets less the narrower the street, and more further up', () => {
    const street = (wide: number) => finish(field([ground(), box(-20, 0, -60, -wide / 2, 16, 60), box(wide / 2, 0, -60, 20, 16, 60)]));
    const narrow = street(6), broad = street(20);
    expect(sky(narrow, 1, 1, 1)).toBeLessThan(0.35);
    expect(sky(broad, 1, 1, 1)).toBeGreaterThan(sky(narrow, 1, 1, 1) + 0.2);
    expect(sky(narrow, 1, 13, 1)).toBeGreaterThan(sky(narrow, 1, 1, 1) + 0.2);
  });

  it('under a bridge there is hardly any sky, on top of it there is all', () => {
    const f = finish(field([ground(), box(-12, 6, -200, 12, 7.2, 200)]));
    expect(sky(f, 1, 1, 1)).toBeLessThan(0.3);
    expect(sky(f, 1, 8, 1)).toBeGreaterThan(0.9);
    expect(f.at(0, 1, 1, 1).free).toBe(1);
    expect(f.at(0, 1, 8, 1).free).toBe(2);
  });

  it('a red wall in the sun makes red what stands before it', () => {
    const f = finish(field([ground(), box(-9, 0, -30, -5, 9, 30, [0.7, 0.05, 0.05])], EVENING));
    const [r, g] = glow(f, -3, 1, 1, [-1, 0, 0]), [r2] = glow(f, -3, 1, 1, [1, 0, 0]);
    expect(r).toBeGreaterThan(g * 1.8);
    expect(r).toBeGreaterThan(r2 * 1.5);
  });

  it('does not come through a house', () => {
    const shut = [box(-9, 0, -9, -7, 9, 9), box(7, 0, -9, 9, 9, 9), box(-9, 0, -9, 9, 9, -7), box(-9, 0, 7, 9, 9, 9), box(-9, 8, -9, 9, 9, 9)];
    const f = finish(field([ground(), ...shut]));
    expect(sky(f, 1, 1, 1)).toBeLessThan(0.01);
    expect(glow(f, 1, 1, 1, [0, -1, 0])[0]).toBeLessThan(0.05);
    expect(sky(f, 13, 1, 1)).toBeGreaterThan(0.6);
  });

  it('leaves let some of it through', () => {
    const f = field([ground()]);
    f.shapes.plant(Float32Array.from([1, 1, 3, 9, 5]));
    finish(f);
    expect(sky(f, 1, 1, 1)).toBeGreaterThan(0.15);
    expect(sky(f, 1, 1, 1)).toBeLessThan(0.8);
  });

  it('street lamps light the ground at night', () => {
    const night: Lit = { way: [0, 1, 0], sun: [0, 0, 0], sky: [0.01, 0.01, 0.01], lamp: [1, 0.6, 0.3] };
    const f = field([ground()], night);
    f.hang([[1, 1]]);
    finish(f);
    expect(glow(f, 1, 1, 1, [0, -1, 0])[0]).toBeGreaterThan(glow(f, 25, 1, 1, [0, -1, 0])[0] * 3);
  });
});

describe('what is sent to the graphics card', () => {
  const shapes = () => [ground(), box(-20, 0, -60, -3, 16, 60), box(3, 0, -60, 20, 16, 60)];

  it('covers both grids without a gap, and only with sound numbers', () => {
    const seen = LEVELS.map(() => new Set<number>());
    let wrong = 0;
    finish(field(shapes()), (p) => {
      for (let j = 0; j < p.d; j++) for (let i = 0; i < p.w; i++) seen[p.level].add((p.z + j) * 32 + p.x + i);
      expect(p.x + p.w).toBeLessThanOrEqual(32);
      expect(p.z + p.d).toBeLessThanOrEqual(32);
      expect(p.data.length).toBe(p.w * p.d * SHEETS * 4);
      for (const v of p.data) if ((v & 0x7c00) === 0x7c00) wrong++;
    });
    expect(seen.map((s) => s.size)).toEqual([1024, 1024]);
    expect(wrong).toBe(0);
  });

  it('a roof higher than the highest layer lies in the open, whatever is in the street beside it', () => {
    const f = field([ground(), box(-30, 0, -30, -4, 40, 30), box(4, 0, -30, 30, 40, 30), box(-30, 0, -34, 30, 40, -30)]), found: number[][] = [];
    finish(f, (p) => {
      if (p.level) return;
      // Spots 10 to 24 m into the house, on the highest layer
      for (let j = 0; j < p.d; j++) for (let i = 0; i < p.w; i++) {
        if (![5, 6, 7, 8, 9, 10].includes(p.x + i) || p.z + j > 8) continue;
        const of = (sheet: number) => [0, 1, 2, 3].map((c) => THREE.DataUtils.fromHalfFloat(p.data[((sheet * p.d + j) * p.w + i) * 4 + c]));
        found.push([...of(LAYERS), ...of(2 * LAYERS).slice(0, 3)]);
      }
    });
    expect(found.length).toBeGreaterThan(20);
    for (const v of found) expect(v).toEqual([0, 0.5, 0, 0.5, 0.5, 0.5, 0.5]);
  });

  it('lifts what is dark a little, and leaves the open alone', () => {
    expect([eased(1), eased(1.7)]).toEqual([1, 1]);
    // Darker stays darker
    let last = 0;
    for (const t of [0.02, 0.05, 0.1, 0.3, 0.6, 1]) { expect(t * eased(t)).toBeGreaterThan(last); last = t * eased(t); }
    expect(0.1 * eased(0.1)).toBeLessThan(0.5);
    // A lane is more than a stop below the square, a cellar far more
    expect(0.05 * eased(0.05)).toBeGreaterThan(0.3);
    expect(0.005 * eased(0.005)).toBeLessThan(0.08);
    expect(eased(0)).toBe(14);
  });

  it('after a few metres only what is new is worked out, and the rest stays as it was', () => {
    const f = finish(field(shapes())), before = f.at(0, 1, 1, 1);
    let parts = 0;
    f.centre(17, 0);
    finish(f, () => parts++);
    // One row of blocks in the fine grid, looked at three times; none in the coarse one
    expect(parts).toBeLessThanOrEqual(4 * 3);
    expect(parts).toBeGreaterThan(0);
    expect(f.at(0, 1, 1, 1)).toEqual(before);
    expect(f.ready(0)).toEqual([16, 0]);
  });

  it('a new hour is worked out anew, and is nearly right before that', () => {
    const f = finish(field([ground()])), a = f.at(0, 1, 1, 1).glow[0];
    f.lit({ ...NOON, sun: [1, 1, 1], sky: [0.3, 0.3, 0.3] });
    expect(f.at(0, 1, 1, 1).glow[0]).toBe(a);
    let parts = 0;
    finish(f, () => parts++);
    expect(parts).toBeGreaterThan(16);
    expect(f.at(0, 1, 1, 1).glow[0]).toBeCloseTo(a, 1);
    expect(thrown(NOON)[0]).toBeCloseTo(1, 3);
  });

  it('forgets a shape that is taken away', () => {
    const f = field([ground()]), house = box(-20, 0, -20, 20, 16, 20);
    f.shapes.add(house);
    f.shapes.drop(house.id);
    expect(sky(finish(f), 1, 1, 1)).toBeCloseTo(1, 1);
  });
});

describe('shapes of a map', () => {
  it('keeps the colour of a drawing that is packed later on', () => {
    const map = new THREE.DataTexture(new Uint8Array(64).map((_, i) => [255, 0, 0, 255][i % 4]), 4, 4), group = new THREE.Group();
    map.colorSpace = THREE.SRGBColorSpace;
    group.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshStandardMaterial({ map })));
    const { list } = shapesOf({ group });
    map.image = { width: 4, height: 4 } as typeof map.image;
    expect(list[0].take(0).rgb).toEqual([1, 0, 0]);
  });
  it('takes what stands still and can not be seen through, with its colour', () => {
    const group = new THREE.Group(), g = new THREE.BoxGeometry(2, 2, 2);
    const add = (name: string, m: THREE.Material) => { const mesh = new THREE.Mesh(g, m); mesh.name = name; group.add(mesh); return mesh; };
    add('house', new THREE.MeshStandardMaterial({ color: new THREE.Color(0.5, 0.25, 0.1) })).position.set(10, 1, 0);
    add('house:trim', new THREE.MeshStandardMaterial());
    add('glass', new THREE.MeshStandardMaterial({ transparent: true }));
    add('fence', new THREE.MeshStandardMaterial({ alphaTest: 0.5 }));
    add('light', new THREE.MeshBasicMaterial());
    group.add(new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial(), 3));
    const { list, crowns } = shapesOf({ group });
    expect(list.length).toBe(1);
    expect(crowns.length).toBe(0);
    expect([list[0].x0, list[0].x1]).toEqual([9, 11]);
    const shape = list[0].take(7);
    expect(shape.id).toBe(7);
    expect(shape.rgb.map((v) => +v.toFixed(3))).toEqual([0.5, 0.25, 0.1]);
    expect(shape.index.length).toBe(36);
    // A copy: the buffers go to the worker, and the picture still needs its own
    expect(shape.position).not.toBe(g.attributes.position.array);
    const f = field([ground()]);
    f.shapes.add(shape);
    finish(f);
    expect(f.columns[0].is[f.columns[0].at(10.5, 0.5) * 8 + TOP]).toBeCloseTo(2, 3);
  });
});

describe('a map that has been thinned out already', () => {
  it('is taken once, not with the lists for the distance behind it', () => {
    const g = new THREE.PlaneGeometry(4, 4, 2, 2), full = Array.from(g.index!.array), group = new THREE.Group();
    g.setIndex([...full, ...full.slice(0, 6)]);
    g.setDrawRange(0, full.length);
    group.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial()));
    const { list } = shapesOf({ group });
    expect([...list[0].take(0).index]).toEqual(full);
    g.setDrawRange(full.length, 6);
    expect([...shapesOf({ group }).list[0].take(0).index]).toEqual(full.slice(0, 6));
    // What draws nothing yet is not there
    g.setDrawRange(0, 0);
    expect(shapesOf({ group }).list).toHaveLength(0);
  });
});

describe('in the shaders', () => {
  afterEach(resetBounce);

  it('goes to every lit material once, through one texture', () => {
    const before = THREE.ShaderChunk.lights_fragment_begin;
    installBounce();
    const once = THREE.ShaderChunk.lights_fragment_begin;
    installBounce();
    expect(THREE.ShaderChunk.lights_fragment_begin).toBe(once);
    expect(once).toContain('bounceFind');
    expect(THREE.ShaderChunk.lights_fragment_maps).toContain('bounceDull');
    expect(THREE.ShaderChunk.envmap_physical_pars_fragment).toContain('bounceShine');
    expect(THREE.ShaderChunk.envmap_common_pars_fragment.match(/uniform[^;]*sampler/g)).toHaveLength(1 + (THREE.ShaderChunk.envmap_common_pars_fragment.match(/samplerCube|sampler2D envMap/g)?.length ?? 0));
    for (const kind of ['standard', 'physical', 'lambert', 'phong'] as const) expect(THREE.ShaderLib[kind].uniforms.uBounceField).toBe(BOUNCE_UNIFORMS.uBounceField);
    resetBounce();
    expect(THREE.ShaderChunk.lights_fragment_begin).toBe(before);
  });

  it('three.js gives all materials the same texture and numbers, not copies', () => {
    const copy = THREE.UniformsUtils.clone(BOUNCE_UNIFORMS);
    expect(copy.uBounceField.value).toBe(BOUNCE_UNIFORMS.uBounceField.value);
    expect(copy.uBounce.value).toBe(BOUNCE_UNIFORMS.uBounce.value);
  });

  it('layers follow each other as the shader counts them', () => {
    for (const level of LEVELS) heights(level).forEach((h, k) => {
      const above = h - level.first;
      expect(2 + Math.log2(1 + (above * (GROW - 1)) / level.step) / Math.log2(GROW)).toBeCloseTo(k + 2, 4);
      expect(k + 1).toBeLessThan(LAYERS);
    });
  });
});

describe('on the page', () => {
  afterEach(() => vi.unstubAllGlobals());
  /** A map of two meshes, one of them far away, and a worker that only writes down what it is told */
  function page() {
    vi.stubGlobal('Worker', class {});
    const group = new THREE.Group();
    for (const x of [0, 2000]) { const m = new THREE.Mesh(new THREE.PlaneGeometry(100, 100).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial()); m.position.x = x; group.add(m); }
    const told: Order[] = [], copied: number[][] = [];
    const worker = { postMessage: (o: Order) => told.push(o), terminate: vi.fn(), onmessage: undefined as unknown as (e: { data: Reply }) => void };
    const chip = new EventTarget(), renderer = { domElement: chip, copyTextureToTexture: (_a: unknown, _b: unknown, box: THREE.Box3, to: THREE.Vector3) => copied.push([...to.toArray(), ...box.max.toArray()]) };
    const b = new Bounce(renderer as unknown as THREE.WebGLRenderer, { group } as unknown as World, { spots: 32, rays: 8 }, () => worker as unknown as Worker);
    const light = new Climate('morning', 'clear').light, eye = new THREE.Vector3(), sun = new THREE.DirectionalLight();
    const run = (n = 20) => { for (let i = 0; i < n; i++) b.update(eye, light, 0.1, sun); };
    const ready = (x: number, all = true) => { const { trip } = told.filter((t) => t.to).at(-1)!; for (const level of [0, 1]) worker.onmessage({ data: { level, middle: [x, 0], trip: trip!, all } }); };
    return { b, told, copied, worker, eye, sun, run, ready, chip };
  }

  it('hands over what is near, forgets what is far behind, and says where to go', () => {
    const { told, eye, run } = page();
    run();
    expect(told[0].open?.spots).toBe(32);
    expect(told.filter((t) => t.shape).map((t) => t.shape!.matrix?.[12] ?? 0)).toEqual([0]);
    expect(told.filter((t) => t.light)).toHaveLength(1);
    expect(told.at(-1)!.to ?? told.at(-2)!.to).toEqual([0, 0]);
    eye.x = 2000;
    run();
    expect(told.filter((t) => t.shape)).toHaveLength(2);
    expect(told.filter((t) => t.drop !== undefined)).toHaveLength(1);
    const many = told.length;
    run();
    // Nothing moves: nothing to say
    expect(told).toHaveLength(many);
  });

  it('shows nothing before a grid is whole, then fades it in, and shadows get as dark as they are', () => {
    const { copied, worker, sun, run, ready, chip, b } = page();
    run();
    expect([BOUNCE[0], BOUNCE[1]]).toEqual([0, 0]);
    worker.onmessage({ data: { level: 1, x: 8, z: 16, w: 2, d: 1, data: new Uint16Array(2 * SHEETS * 4).fill(half(0.25)) } });
    run();
    expect(copied).toEqual([[8, 16, SHEETS, 2, 1, SHEETS]]);
    const { data } = BOUNCE_UNIFORMS.uBounceField.value.image as unknown as { data: Uint16Array };
    const counted = (light: number) => data.reduce((n, v) => n + +(v === half(light)), 0);
    // Only when the graphics chip forgets everything is it needed here: the last there was of each place, and where it belongs
    worker.onmessage({ data: { level: 1, x: 8, z: 16, w: 2, d: 1, data: new Uint16Array(2 * SHEETS * 4).fill(half(0.5)) } });
    run(1);
    expect(counted(0.5)).toBe(0);
    chip.dispatchEvent(new Event('webglcontextlost'));
    expect([counted(0.25), counted(0.5)]).toEqual([0, 2 * SHEETS * 4]);
    for (let k = 0; k < SHEETS; k++) for (const c of [0, 7]) expect(data[(((SHEETS + k) * 32 + 16) * 32 + 8) * 4 + c]).toBe(half(0.5));
    expect(BOUNCE[1]).toBe(0);
    expect(sun.shadow.intensity).toBeCloseTo(0.9, 5);
    ready(0);
    run(1);
    expect(BOUNCE[0]).toBeGreaterThan(0);
    expect(BOUNCE[0]).toBeLessThan(0.5);
    run(60);
    expect(BOUNCE[0]).toBeCloseTo(1, 2);
    expect(sun.shadow.intensity).toBeCloseTo(1, 2);
    b.dispose();
    data.fill(0);
    chip.dispatchEvent(new Event('webglcontextlost'));
    expect(counted(0.5)).toBe(0);
  });

  it('at a steady hour, whatever the weather, the worker is left alone', () => {
    for (const weather of ['clear', 'storm', 'rain'] as const) {
      const { b, told, eye, sun } = page(), climate = new Climate('golden', weather);
      for (let i = 0; i < 100; i++) { climate.update(0.1); b.update(eye, climate.light, 0.1, sun); }
      const lights = told.filter((t) => t.light).length;
      for (let i = 0; i < 300; i++) { climate.update(0.1); b.update(eye, climate.light, 0.1, sun); }
      expect(told.filter((t) => t.light)).toHaveLength(lights);
    }
  });

  it('light thrown back is kept in bounds: at dawn no pools of light stay below the lamps', () => {
    const { b, eye, sun } = page(), most = (c: Climate) => { b.update(eye, c.light, 0.1, sun); return BOUNCE[3]; };
    // By day nothing on a map is much brighter than open ground, in a low sun some walls are, at night all below a lamp
    const noon = most(new Climate('morning', 'clear')), golden = most(new Climate('golden', 'clear')), night = most(new Climate('night', 'clear'));
    expect(noon).toBeGreaterThan(2.4);
    expect(noon).toBeLessThan(3);
    expect(golden).toBeGreaterThan(3);
    expect(night).toBeGreaterThan(5);
    installBounce();
    expect(THREE.ShaderChunk.envmap_common_pars_fragment).toContain('min( bounceGlow, uBounce[ 0 ].w )');
    resetBounce();
  });

  it('says once that the light has come to rest', () => {
    const { b, eye, sun, run, ready } = page(), light = new Climate('morning', 'clear').light;
    run();
    ready(0);
    let news = 0;
    for (let i = 0; i < 80; i++) if (b.update(eye, light, 0.1, sun)) news++;
    expect(news).toBe(1);
  });

  it('the rim that is written anew ahead of a fast car is not shown behind it', () => {
    const { eye, run, ready } = page();
    run();
    ready(0);
    run(60);
    expect(BOUNCE[11]).toBeCloseTo(16, 5);
    eye.x = 33;
    run(1);
    expect(BOUNCE[11]).toBeLessThanOrEqual(0);
    ready(32);
    run(1);
    // It glides there
    expect(BOUNCE[8]).toBeGreaterThan(0);
    expect(BOUNCE[8]).toBeLessThan(32);
    run(60);
    expect(BOUNCE[8]).toBe(32);
    expect(BOUNCE[11]).toBeCloseTo(16, 5);
  });

  it('after a leap everything is as in an open field until the worker has caught up', () => {
    const { eye, told, worker, run, ready } = page();
    run();
    ready(0);
    run(60);
    const { trip } = told.filter((t) => t.to).at(-1)!;
    eye.x = 700;
    run(1);
    expect([BOUNCE[0], BOUNCE[1]]).toEqual([0, 0]);
    // Late word from where it was before
    worker.onmessage({ data: { level: 0, middle: [0, 0], trip: trip!, all: true } });
    run();
    expect(BOUNCE[0]).toBe(0);
    ready(704);
    run(60);
    expect(BOUNCE[0]).toBeCloseTo(1, 2);
  });

  it('without a worker, or once it has broken down, the light is what it always was', () => {
    const { b, worker, sun, run, ready } = page();
    run();
    ready(0);
    run(60);
    (worker as unknown as Worker).onerror!(new Event('error') as ErrorEvent);
    run();
    expect([BOUNCE[0], BOUNCE[1]]).toEqual([0, 0]);
    expect(sun.shadow.intensity).toBeCloseTo(0.9, 5);
    expect(worker.terminate).toHaveBeenCalled();
    b.dispose();
    vi.unstubAllGlobals();
    vi.stubGlobal('Worker', undefined);
    const none = new Bounce({} as THREE.WebGLRenderer, { group: new THREE.Group() } as unknown as World, { spots: 32, rays: 8 });
    none.update(new THREE.Vector3(), new Climate('morning', 'clear').light, 0.1);
    expect([BOUNCE[0], BOUNCE[1]]).toEqual([0, 0]);
  });
});
