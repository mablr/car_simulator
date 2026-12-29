import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { configureSunLight } from '../src/render/lighting';
import { installNearShadow, NearShadow } from '../src/render/nearShadow';
import {
  installSoftShadows,
  resetSoftShadows,
  SOFT_SHADOW_DESKTOP_TAPS,
  SOFT_SHADOW_HANDHELD_TAPS,
} from '../src/render/softShadows';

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

/** Extract only the PCF getShadow function body from shadowmap_pars_fragment. */
function extractPcfGetShadow(chunk: string): string {
  const start = chunk.indexOf('#if defined( SHADOWMAP_TYPE_PCF )\n\t\t// SOFT_SHADOWS_VOGEL_IGN');
  expect(start, 'missing patched PCF getShadow block').toBeGreaterThan(-1);
  const end = chunk.indexOf('#elif defined( SHADOWMAP_TYPE_VSM )', start);
  expect(end, 'missing VSM branch terminator').toBeGreaterThan(start);
  return chunk.slice(start, end);
}

const STOCK_SHADOWMAP_CHUNK = THREE.ShaderChunk.shadowmap_pars_fragment;
const STOCK_LIGHTS_CHUNK = THREE.ShaderChunk.lights_fragment_begin;
const STOCK_FRAG = {
  standard: resolveIncludes(THREE.ShaderLib.standard.fragmentShader),
  physical: resolveIncludes(THREE.ShaderLib.physical.fragmentShader),
  lambert: resolveIncludes(THREE.ShaderLib.lambert.fragmentShader),
};

afterEach(() => {
  resetSoftShadows();
  THREE.ShaderChunk.lights_fragment_begin = STOCK_LIGHTS_CHUNK;
});

describe('installSoftShadows', () => {
  it('patches shadowmap_pars_fragment idempotently and supports switching between desktop and handheld cleanly', () => {
    installSoftShadows(false);
    const desktopOnce = THREE.ShaderChunk.shadowmap_pars_fragment;
    installSoftShadows(false);
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(desktopOnce);
    expect(desktopOnce.match(/SOFT_SHADOWS_VOGEL_IGN/g)?.length).toBe(1);

    installSoftShadows(true);
    const handheldOnce = THREE.ShaderChunk.shadowmap_pars_fragment;
    expect(handheldOnce).not.toBe(desktopOnce);
    installSoftShadows(true);
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(handheldOnce);
    expect(handheldOnce.match(/SOFT_SHADOWS_VOGEL_IGN/g)?.length).toBe(1);

    // Switching back to desktop yields the exact same shader chunk with zero leftover duplication
    installSoftShadows(false);
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(desktopOnce);

    resetSoftShadows();
    expect(THREE.ShaderChunk.shadowmap_pars_fragment).toBe(STOCK_SHADOWMAP_CHUNK);
  });

  it('uses 9-tap IGN-rotated Vogel disk + contact hardening on desktop', () => {
    installSoftShadows(false);
    const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
    const pcfBlock = extractPcfGetShadow(chunk);

    // Exact getShadow signature preserved
    expect(pcfBlock).toContain(
      'float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord )',
    );
    // IGN per-pixel rotation preserved (and IGN helper still present above)
    expect(chunk).toContain('fract( 52.9829189 * fract( dot( position, vec2( 0.06711056, 0.00583715 ) ) ) )');
    expect(pcfBlock).toContain('interleavedGradientNoise( gl_FragCoord.xy )');
    expect(pcfBlock).toContain('mat2 rot = mat2( c, - s, s, c );');

    // Contact hardening probe + clamped penumbra scale
    expect(pcfBlock).toContain('contactDepth');
    expect(pcfBlock).toContain('penumbraScale');
    expect(pcfBlock).toContain('softRadius');

    // Exactly 9 main Vogel-disk taps at shadowCoord.z, with Gaussian weights summing to 1.0
    const vogelTaps = [...pcfBlock.matchAll(/texture\(\s*shadowMap,\s*vec3\([^;]+?shadowCoord\.z\s*\)\s*\)\s*\*\s*([\d.]+)/g)];
    expect(vogelTaps.length).toBe(SOFT_SHADOW_DESKTOP_TAPS);
    const weightSum = vogelTaps.reduce((acc, m) => acc + Number(m[1]), 0);
    expect(weightSum).toBeCloseTo(1.0, 5);

    // Stock helpers & other shadow modes remain intact
    expect(chunk).toContain('vec2 vogelDiskSample(');
    expect(chunk).toContain('float getPointShadow(');
    expect(chunk).toContain('#elif defined( SHADOWMAP_TYPE_VSM )');
  });

  it('uses lightweight 4-tap IGN-rotated sampling on handheld/mobile with zero extra probe fetches', () => {
    installSoftShadows(true);
    const pcfBlock = extractPcfGetShadow(THREE.ShaderChunk.shadowmap_pars_fragment);

    expect(pcfBlock).toContain(
      'float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord )',
    );
    expect(pcfBlock).toContain('interleavedGradientNoise( gl_FragCoord.xy )');
    expect(pcfBlock).not.toContain('contactDepth');

    const totalFetches = pcfBlock.match(/texture\(\s*shadowMap\b/g)?.length ?? 0;
    expect(totalFetches).toBe(SOFT_SHADOW_HANDHELD_TAPS);
    expect(pcfBlock).toContain('* 0.25;');
  });

  it('expands to valid GLSL and composes cleanly with installNearShadow across all PBR/Lambert shaders', () => {
    for (const handheld of [false, true]) {
      resetSoftShadows();
      THREE.ShaderChunk.lights_fragment_begin = STOCK_LIGHTS_CHUNK;

      installSoftShadows(handheld);
      installNearShadow(handheld);

      expect(THREE.ShaderChunk.lights_fragment_begin).toContain('nearEdge');
      expect(THREE.ShaderChunk.lights_fragment_begin).toContain('smoothstep( 0.36, 0.492,');

      for (const kind of ['standard', 'physical', 'lambert'] as const) {
        const expanded = resolveIncludes(THREE.ShaderLib[kind].fragmentShader);
        assertValidGlsl(expanded, STOCK_FRAG[kind], `${handheld ? 'handheld' : 'desktop'} ${kind} + nearShadow`);
        expect(expanded).toContain('nearEdge');
        expect(expanded).toContain(handheld ? 'SOFT_SHADOWS_VOGEL_IGN_HANDHELD_4' : 'SOFT_SHADOWS_VOGEL_IGN_DESKTOP_9');
      }
    }
  });
});

describe('calibrated soft-shadow parameters', () => {
  it('calibrates sun shadow radius, bias, and normalBias for wide desktop, handheld/low, and compact maps', () => {
    const desktopWide = new THREE.DirectionalLight();
    configureSunLight(desktopWide, 110, false, 2048);
    expect(desktopWide.shadow.radius).toBeGreaterThanOrEqual(2.2);
    expect(desktopWide.shadow.radius).toBeLessThanOrEqual(3.2);
    expect(desktopWide.shadow.bias).toBeLessThan(0);
    expect(desktopWide.shadow.bias).toBeGreaterThan(-0.0005);
    expect(desktopWide.shadow.normalBias).toBeGreaterThan(0.05);
    expect(desktopWide.shadow.normalBias).toBeLessThan(0.12);

    const mobileWide = new THREE.DirectionalLight();
    configureSunLight(mobileWide, 110, true, 1024);
    expect(mobileWide.shadow.radius).toBeGreaterThanOrEqual(1.5);
    expect(mobileWide.shadow.radius).toBeLessThan(desktopWide.shadow.radius);
    expect(mobileWide.shadow.normalBias).toBeGreaterThan(desktopWide.shadow.normalBias);

    const compact = new THREE.DirectionalLight();
    configureSunLight(compact, 40, false, 2048);
    expect(compact.shadow.radius).toBeGreaterThan(1.5);
    expect(compact.shadow.normalBias).toBeLessThan(desktopWide.shadow.normalBias);
  });

  it('calibrates NearShadow radius, tight tire-contact bias, and normalBias for full and carOnly cascades', () => {
    const sun = new THREE.DirectionalLight();
    const dir = new THREE.Vector3(0.6, 0.64, -0.44).normalize();

    const fullNear = new NearShadow(sun, dir, 240, 1024, false);
    expect(fullNear.light.shadow.radius).toBeGreaterThanOrEqual(2.0);
    expect(fullNear.light.shadow.bias).toBeLessThan(0);
    expect(fullNear.light.shadow.bias).toBeGreaterThanOrEqual(-0.00015);
    expect(fullNear.light.shadow.normalBias).toBeGreaterThan(0.01);
    expect(fullNear.light.shadow.normalBias).toBeLessThan(0.035);

    const carNear = new NearShadow(sun, dir, 240, 512, true);
    expect(carNear.light.shadow.radius).toBeGreaterThanOrEqual(1.8);
    expect(carNear.light.shadow.radius).toBeLessThan(fullNear.light.shadow.radius);
    expect(carNear.light.shadow.normalBias).toBeLessThan(fullNear.light.shadow.normalBias);
  });
});
