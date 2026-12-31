import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { shadowSizes } from '../src/render/lighting';
import { CAR_LAYER, ShadowSquare } from '../src/render/nearShadow';
import { effectiveCost } from '../src/render/quality';
import { CAR, COARSE, FAR, FINE, installSoftShadows, PLAN, PROBES, resetSoftShadows, TAPS, WIDE } from '../src/render/softShadows';
import { lay, SunShadows } from '../src/render/sunShadows';

const INCLUDE_RE = /^[ \t]*#include +<([\w\d./]+)>/gm;

function resolveIncludes(glsl: string, depth = 0): string {
  if (depth > 8) throw new Error('Shader include recursion limit exceeded');
  return glsl.replace(INCLUDE_RE, (_match, name: string) => {
    const chunk = THREE.ShaderChunk[name as keyof typeof THREE.ShaderChunk];
    if (chunk === undefined) throw new Error(`Missing Three.js ShaderChunk <${name}>`);
    return resolveIncludes(chunk, depth + 1);
  });
}

function stripComments(glsl: string): string {
  return glsl.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function balance(glsl: string): { braces: number; parens: number } {
  const s = stripComments(glsl);
  let braces = 0;
  let parens = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '{') braces++;
    else if (ch === '}') braces--;
    else if (ch === '(') parens++;
    else if (ch === ')') parens--;
  }
  return { braces, parens };
}

function assertValidGlsl(glsl: string, stockGlsl: string, label: string) {
  expect(glsl, `${label}: unresolved #include`).not.toMatch(/#include\s+</);
  expect(glsl, `${label}: interpolated undefined/NaN`).not.toMatch(/\b(undefined|NaN)\b/);

  const got = balance(glsl);
  const expected = balance(stockGlsl);
  expect(got.braces, `${label}: brace balance vs stock`).toBe(expected.braces);
  expect(got.parens, `${label}: paren balance vs stock`).toBe(expected.parens);

  let ifDepth = 0;
  for (const rawLine of stripComments(glsl).split('\n')) {
    const line = rawLine.trim();
    if (/^#if(def|ndef)?\b/.test(line)) ifDepth++;
    else if (/^#endif\b/.test(line)) ifDepth--;
    expect(ifDepth, `${label}: unmatched #endif`).toBeGreaterThanOrEqual(0);
  }
  expect(ifDepth, `${label}: unclosed #if/#ifdef`).toBe(0);

  for (const [, a, b] of glsl.matchAll(/smoothstep\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,/g)) {
    expect(Number(a), `${label}: smoothstep edges must ascend`).toBeLessThan(Number(b));
  }
}

const STOCK_FRAG = {
  standard: resolveIncludes(THREE.ShaderLib.standard.fragmentShader),
  physical: resolveIncludes(THREE.ShaderLib.physical.fragmentShader),
  lambert: resolveIncludes(THREE.ShaderLib.lambert.fragmentShader),
};
const STOCK_PARS = THREE.ShaderChunk.shadowmap_pars_fragment;
const STOCK_BEGIN = THREE.ShaderChunk.lights_fragment_begin;

/** What was added to three.js's own shadows */
const added = () => THREE.ShaderChunk.shadowmap_pars_fragment.slice(STOCK_PARS.length);

afterEach(resetSoftShadows);

describe('installSoftShadows', () => {
  it('can be called again, switched between phones and the rest, and taken back', () => {
    installSoftShadows();
    const full = THREE.ShaderChunk.shadowmap_pars_fragment;
    installSoftShadows();
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(full);
    expect(full.match(/SUN_PLAN/g)?.length).toBe(1);
    installSoftShadows(true);
    const light = THREE.ShaderChunk.shadowmap_pars_fragment;
    expect(light).not.toBe(full);
    expect(light.match(/SUN_PLAN/g)?.length).toBe(1);
    installSoftShadows();
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(full);
    resetSoftShadows();
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(STOCK_PARS);
    expect(THREE.ShaderChunk.lights_fragment_begin).toBe(STOCK_BEGIN);
  });

  it('reaches every shader with lamps, through one plan that is written once', () => {
    installSoftShadows();
    for (const kind of ['standard', 'physical', 'lambert', 'phong'] as const) {
      const copy = THREE.UniformsUtils.clone(THREE.ShaderLib[kind].uniforms);
      expect(copy.uSunPlan.value, kind).toBe(PLAN);
    }
  });

  it('is valid GLSL in every kind of material', () => {
    for (const light of [false, true]) {
      installSoftShadows(light);
      for (const kind of ['standard', 'physical', 'lambert'] as const) {
        const expanded = resolveIncludes(THREE.ShaderLib[kind].fragmentShader);
        assertValidGlsl(expanded, STOCK_FRAG[kind], `${light ? 'light' : 'full'} ${kind}`);
        expect(expanded).toContain('directLight.color *= sunLight(');
        // The stock lookup is not called any more, so only one map is ever read
        expect(THREE.ShaderChunk.lights_fragment_begin).not.toContain('getShadow( directionalShadowMap');
        expect(added()).not.toMatch(/directionalShadowMap\[ (?!0 \])/);
      }
    }
  });

  it('looks once where nothing is in the way and twice in full shade, and works out only the edges', () => {
    for (const level of ['full', 'light'] as const) {
      installSoftShadows(level === 'light');
      const every = stripComments(added()), plain = /#ifdef SUN_PLAIN[^#]*#endif/g;
      // Torn stuff in the air makes do with one more look. No other material has that in its shader at all
      const short = (every.match(plain) ?? []).join('');
      expect(short.match(/textureLod/g)?.length).toBe(1);
      expect(short).toContain('return');
      const glsl = every.replace(plain, '');
      const loop = glsl.indexOf('for ( int i = 0; i < taps');
      const looks = (part: string) => part.match(/textureLod\( directionalShadowMap/g)?.length ?? 0;
      expect(looks(glsl.slice(0, glsl.indexOf('return 1.0;')))).toBe(1);
      expect(looks(glsl.slice(0, glsl.indexOf('return 0.0;')))).toBe(2);
      // How far off it is, is asked at one spot that is passed several times
      const far = Number(glsl.match(/for \( int i = 0; i < (\d+); i \+\+ \) \{\s*far -=/)?.[1] ?? 0);
      expect(looks(glsl.slice(0, loop)) + Math.max(far - 1, 0)).toBe(PROBES[level]);
      expect(looks(glsl.slice(loop))).toBe(1);
      expect(Math.max(...TAPS[level]) + PROBES[level]).toBeLessThanOrEqual(level === 'light' ? 6 : 22);
    }
    expect(TAPS.light[0]).toBeLessThan(TAPS.full[0]);
  });
});

describe('a shadow map', () => {
  it('lies on whole dots counted from the middle of the world, so shadows stand still while driving', () => {
    const square = new ShadowSquare(20, 1024, 4.6, 0.36);
    for (const x of [0, 3.3337, 812.12345, -2500.777]) {
      square.wish.set(x, x * 0.37, 5);
      square.begin(0.6);
      for (const v of [square.next.x, square.next.y]) expect(Math.abs(v / square.texel - Math.round(v / square.texel))).toBeLessThan(1e-6);
      expect(Math.abs(square.next.x - x)).toBeLessThanOrEqual(square.texel / 2 + 1e-9);
    }
  });

  it('is drawn again before the car leaves what is sure to be covered', () => {
    for (const s of [new ShadowSquare(20, 1024, 4.6), new ShadowSquare(110, 2048, 14.3), new ShadowSquare(330, 1024, 44)]) {
      expect(s.stale).toBe(true);
      s.begin(0.5);
      s.finish();
      expect(s.stale).toBe(false);
      s.wish.x += s.step * 0.99;
      expect(s.stale).toBe(false);
      s.wish.x += s.step * 0.02;
      expect(s.stale).toBe(true);
      expect(s.sure + s.step).toBeLessThan(s.reach);
      s.wish.x = 0;
      s.old = true;
      expect(s.stale).toBe(true);
    }
  });

  it('looks deeper into the light the lower the sun stands', () => {
    const s = new ShadowSquare(110, 2048);
    s.begin(0.9);
    const high = s.nextDeep;
    s.begin(0.085);
    expect(s.nextDeep).toBeGreaterThan(high * 3);
    // The far end of flat ground at the edge of the square is still inside
    expect(s.nextDeep).toBeGreaterThan(110 * Math.sqrt(1 - 0.085 ** 2) / 0.085);
  });
});

const LEVELS = [
  ['High', shadowSizes(effectiveCost('high', false), false)],
  ['Low', shadowSizes(effectiveCost('low', false), false)],
  ['High on a phone', shadowSizes(effectiveCost('high', true), true)],
  ['Low on a phone', shadowSizes(effectiveCost('low', true), true)],
] as const;

describe('the sheet of all shadow maps', () => {
  it.each(LEVELS)('has room for every map and its small copy: %s', (_, sizes) => {
    const { places, width, height } = lay(sizes);
    const boxes = [[CAR, sizes.car], [FINE, sizes.fine], [WIDE, sizes.wide], [FAR, sizes.far]].filter(([, n]) => n).flatMap(([c, n]) => {
      const { x, y, small } = places[c];
      return [[x, y, n, n], [small.x, small.y, (2 * n) / COARSE, n / COARSE]];
    });
    for (const [x, y, w, h] of boxes) {
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(width);
      expect(y + h).toBeLessThanOrEqual(height);
    }
    for (let i = 0; i < boxes.length; i++) for (let k = 0; k < i; k++) {
      const [a, b] = [boxes[i], boxes[k]];
      expect(a[0] + a[2] <= b[0] || b[0] + b[2] <= a[0] || a[1] + a[3] <= b[1] || b[1] + b[3] <= a[1], `${a} on ${b}`).toBe(true);
    }
    // What every device with WebGL2 can do, and most phones no more
    expect(Math.max(width, height)).toBeLessThanOrEqual(4096);
  });

  it('gives the car a map of its own at every level, and the rest what it can pay for', () => {
    const [high, low, phone, weak] = LEVELS.map(([, s]) => s);
    for (const s of [high, low, phone, weak]) {
      expect(s.car).toBeGreaterThan(0);
      expect(s.reach).toBeGreaterThanOrEqual(110);
    }
    expect(high).toMatchObject({ fine: 1024, wide: 2048, far: 1024 });
    for (const s of [low, phone, weak]) expect(s).toMatchObject({ fine: 0, far: 0, wide: 1024 });
    expect(weak.car).toBeLessThan(low.car);
  });
});

/** Enough of a renderer to see what is drawn when */
function stage(sizes = shadowSizes(effectiveCost('high', false), false)) {
  const drawn: { half: number; layers: number; x: number; y: number }[] = [];
  const gl = new Proxy({}, { get: (_, name) => (/^[A-Z_0-9]+$/.test(String(name)) ? 1 : () => ({})) });
  const kept = new WeakMap<object, Record<string, unknown>>();
  const properties = { get: (o: object) => kept.get(o) ?? kept.set(o, {}).get(o)! };
  let flat = 0;
  const shadowMap = {
    enabled: true, autoUpdate: false, needsUpdate: false,
    render(lights: THREE.DirectionalLight[]) {
      for (const { shadow } of lights) {
        const c = shadow.camera;
        drawn.push({ half: c.right, layers: c.layers.mask, x: c.position.x, y: c.position.z });
        shadow.needsUpdate = false;
      }
      shadowMap.needsUpdate = false;
    },
  };
  const renderer = {
    shadowMap, properties, state: { bindFramebuffer() {}, setMaterial() {}, setPolygonOffset() {} }, getContext: () => gl, initTexture() {},
    setRenderTargetFramebuffer: (t: object) => { properties.get(t).__useDefaultFramebuffer = false; },
    setRenderTarget() {}, getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, renderBufferDirect: () => { flat++; },
  };
  const sun = new THREE.DirectionalLight();
  const direction = new THREE.Vector3(0.5, 0.6, 0.3).normalize();
  const shadows = new SunShadows(renderer as unknown as THREE.WebGLRenderer, sun, sizes, direction);
  const ahead = new THREE.Vector3(0, 0, 1);
  const car = new THREE.Vector3(1200, 4, -300);
  /** One frame. @returns what was drawn in it */
  const frame = (moving = false, falling = false, moved = true) => {
    drawn.length = flat = 0;
    const much = shadows.update(car, ahead, moved, moving, falling);
    const due = shadows.lamps.map((l) => l.shadow.needsUpdate);
    shadowMap.needsUpdate = true;
    (shadowMap.render as unknown as (...a: unknown[]) => void)([sun], null, null);
    return { drawn: [...drawn], much, due, flat };
  };
  return { shadows, sun, direction, car, ahead, frame, renderer, drawn };
}
const own = (d: { layers: number }) => d.layers === 1 << CAR_LAYER;

describe('the shadows of the sun', () => {
  it('draw what stands still only when the car has come some way', () => {
    const { frame, car } = stage();
    expect(frame().much).toBe(true);
    for (let i = 0; i < 8; i++) frame();
    let still = 0, cars = 0;
    // 90 km/h for four seconds
    for (let i = 0; i < 240; i++) {
      car.z += 25 / 60;
      const { drawn, much } = frame();
      expect(much).toBe(false);
      // Never more than one part of the world in a frame, beside the car
      expect(drawn.filter((d) => !own(d)).length).toBeLessThanOrEqual(1);
      cars += drawn.filter(own).length;
      still += drawn.filter((d) => !own(d)).length;
    }
    expect(cars).toBe(240);
    expect(still).toBeGreaterThan(20);
    expect(still).toBeLessThan(240 * 0.25);
  });

  it('draw nothing at all while everything stands still', () => {
    const { frame } = stage();
    for (let i = 0; i < 10; i++) frame();
    expect(frame(false, false, false)).toMatchObject({ drawn: [], flat: 0 });
  });

  it('draw a wide map in quarters that together cover all of it', () => {
    const { frame, car, shadows } = stage();
    for (let i = 0; i < 10; i++) frame();
    car.x += 60;
    const wide = shadows.squares[WIDE]!;
    const before = wide.at.clone();
    const parts = [];
    for (let i = 0; i < 12 && parts.length < 4; i++) {
      parts.push(...frame().drawn.filter((d) => d.half === wide.reach / 2));
      // The old one stays until the new one is complete
      if (parts.length < 4) expect(wide.at.equals(before)).toBe(true);
    }
    expect(parts.length).toBe(4);
    expect(new Set(parts.map((d) => `${d.x.toFixed(2)} ${d.y.toFixed(2)}`)).size).toBe(4);
    expect(wide.at.equals(before)).toBe(false);
  });

  it('follow what falls, and once more after it has come to rest', () => {
    const { frame } = stage();
    for (let i = 0; i < 10; i++) frame();
    let close = 0, wide = 0;
    for (let i = 0; i < 30; i++) for (const d of frame(true, true).drawn) if (d.half === 20) close++; else if (d.half === 55) wide++;
    expect(close).toBeGreaterThanOrEqual(15);
    expect(wide).toBeGreaterThanOrEqual(12);
    let rest = 0;
    for (let i = 0; i < 20; i++) rest += frame().drawn.filter((d) => !own(d)).length;
    expect(rest).toBeGreaterThanOrEqual(5);
    expect(rest).toBeLessThanOrEqual(9);
    expect(frame().drawn.filter((d) => !own(d))).toEqual([]);
  });

  it('tell others beforehand what is about to be drawn, so that only trees in it are sent along', () => {
    const { frame, car } = stage();
    expect(frame().due).toEqual([true, true]);
    for (let i = 0; i < 10; i++) frame();
    expect(frame().due).toEqual([false, false]);
    car.z += 8;
    expect(frame().due).toEqual([false, true]);
  });

  it('put the car in the middle of its own map, within the whole of it', () => {
    const { frame, car, sun, shadows } = stage();
    car.set(3000.123, 80, 1500.7);
    frame();
    const seen = car.clone().applyMatrix4(sun.shadow.matrix);
    expect(seen.length()).toBeLessThan(1e-6);
    for (const c of [CAR, FINE, WIDE]) {
      const [x, y, half] = PLAN.slice(c * 16 + 8);
      expect(Math.max(Math.abs(seen.x - x), Math.abs(seen.y - y))).toBeLessThan(half);
      const s = shadows.squares[c]!;
      // And the depth it is looked up with is the one it was drawn with
      expect(PLAN[c * 16 + 12] - seen.z * PLAN[c * 16 + 13]).toBeCloseTo(0.5 + (s.at.z - car.dot(shadows['direction'])) / (2 * s.deep), 5);
    }
  });

  it('take other cars close by onto the map of the car, as long as that stays fine', () => {
    const { frame, car, shadows, sun } = stage();
    shadows.company = new THREE.Group();
    const [other, sign, third] = [new THREE.Object3D(), new THREE.Sprite(), new THREE.Object3D()];
    shadows.company.add(other, sign, third);
    const map = shadows.squares[CAR]!;
    /** Whether a car there, up to its nose and tail, is within the part that is looked at */
    const covered = (o: { position: THREE.Vector3 }) => {
      const p = o.position.clone().applyMatrix4(sun.shadow.matrix);
      const [x, y, half] = PLAN.slice(CAR * 16 + 8);
      return Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) + 3.3 < half;
    };
    // Across the light, where nothing is foreshortened
    const across = new THREE.Vector3(0, 1, 0).cross(shadows['direction']).normalize();
    third.position.copy(car).addScaledVector(across, -41);
    let widest = 0;
    for (const [far, near] of [[300, false], [20, true], [-12, true], [38, false], [5, true], [300, false]] as const) {
      other.position.copy(car).addScaledVector(across, far);
      sign.position.copy(other.position).setY(car.y + 2);
      frame();
      expect(covered({ position: car })).toBe(true);
      expect(covered(other), `${far} m away`).toBe(near);
      widest = Math.max(widest, map.texel);
      if (!near) expect(map.texel).toBeLessThan(0.013);
    }
    // One that is too far away may not blur the shadow of the car itself
    expect(widest).toBeLessThan(0.055);
  });

  it('leave the maps alone while the sky or anything else without the sun in it is drawn', () => {
    const { shadows, sun, car, renderer, drawn } = stage();
    shadows.update(car, undefined, true, false, false);
    renderer.shadowMap.needsUpdate = true;
    const render = renderer.shadowMap.render as unknown as (...a: unknown[]) => void;
    render([], null, null);
    expect(drawn).toEqual([]);
    render([sun], null, null);
    expect(drawn.length).toBe(3);
  });

  it('draw what was asked for even if the world was brought up to date twice before', () => {
    const { shadows, sun, car, renderer, drawn } = stage();
    shadows.update(car, undefined, true, false, false);
    shadows.update(car, undefined, false, false, false);
    renderer.shadowMap.needsUpdate = true;
    (renderer.shadowMap.render as unknown as (...a: unknown[]) => void)([sun], null, null);
    expect(drawn.filter(own).length).toBe(1);
    expect(shadows.squares.map((s) => s!.live)).toEqual([true, true, true, false]);
  });

  it('draw everything again when the graphics chip has lost it, and three.js has made a new list of shadows', () => {
    const { frame, renderer, shadows, car } = stage();
    for (let i = 0; i < 10; i++) frame();
    expect(shadows.squares.every((s) => s!.live)).toBe(true);
    const fresh = { ...renderer.shadowMap, render: () => {} };
    renderer.shadowMap = fresh;
    const stock = fresh.render;
    expect(shadows.update(car, undefined, false, false, false)).toBe(true);
    expect(fresh.render).not.toBe(stock);
    expect(shadows.lamps.map((l) => l.shadow.needsUpdate)).toEqual([true, true]);
    // What was on the sheet is gone: nothing is to be looked up there until it is drawn
    expect(shadows.squares.some((s) => s!.live)).toBe(false);
  });
});

it('is asked by every shader through the plan, as the maps no longer lie where three.js would look', () => {
  const sources = import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
  const asking = Object.entries(sources).filter(([name, text]) => !/softShadows|sunShadows/.test(name) && /directionalShadowMap\b|directionalShadowMatrix\b/.test(text));
  expect(asking.length).toBeGreaterThan(0);
  for (const [name, text] of asking) {
    expect(text, name).not.toMatch(/directionalShadowMap\[ [1-9i]/);
    expect(text, name).toContain('sunLook(');
  }
});
