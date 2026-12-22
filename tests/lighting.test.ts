import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  configureSky,
  configureSunLight,
  createEnvironmentGround,
  createHemisphereLight,
  DEFAULT_HEMI_GROUND,
  DEFAULT_HEMI_SKY,
  DEFAULT_SKY_SCALE,
} from '../src/render/lighting';
import {
  applyAerialPerspective,
  createFogUniforms,
  DEFAULT_SUN_DIRECTION,
  enhanceBackdropMaterial,
  enhanceCarGlass,
  enhanceCarPaint,
  enhanceTerrainMaterial,
  enhanceWaterMaterial,
  installAerialPerspective,
  resetAerialPerspective,
  SHARED_FOG_UNIFORMS,
  SHARED_SUN_DIRECTION,
  SHARED_TIME_UNIFORM,
  updateFogUniforms,
} from '../src/render/shaders';

type ShaderKind = 'standard' | 'physical' | 'lambert' | 'basic' | 'sprite';

const INCLUDE_RE = /^[ \t]*#include +<([\w\d./]+)>/gm;

/** Recursively expand `#include <chunk>` exactly as Three.js WebGLProgram does. */
function resolveIncludes(glsl: string, depth = 0): string {
  if (depth > 8) throw new Error('Shader include recursion limit exceeded');
  return glsl.replace(INCLUDE_RE, (_match, name: string) => {
    const chunk = THREE.ShaderChunk[name as keyof typeof THREE.ShaderChunk];
    if (chunk === undefined) throw new Error(`Missing Three.js ShaderChunk <${name}>`);
    return resolveIncludes(chunk, depth + 1);
  });
}

/** Run `material.onBeforeCompile` against real Three.js `ShaderLib[kind]` and expand all includes. */
function compileSimulated(material: THREE.Material, kind: ShaderKind) {
  const lib = THREE.ShaderLib[kind];
  const shader: THREE.WebGLProgramParametersWithUniforms = {
    uniforms: THREE.UniformsUtils.clone(lib.uniforms),
    vertexShader: lib.vertexShader,
    fragmentShader: lib.fragmentShader,
  } as THREE.WebGLProgramParametersWithUniforms;

  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);

  const expandedVert = resolveIncludes(shader.vertexShader);
  const expandedFrag = resolveIncludes(shader.fragmentShader);
  return { shader, expandedVert, expandedFrag };
}

function stripComments(glsl: string): string {
  return glsl.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function braceDelta(glsl: string): { braces: number; parens: number } {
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

/**
 * Structural GLSL validation: no unresolved includes, no NaN/undefined interpolation,
 * exact brace & paren balance relative to stock Three.js ShaderLib[kind], and balanced #if/#endif.
 */
function assertValidGlsl(glsl: string, stockGlsl: string, label: string) {
  expect(glsl, `${label}: unresolved #include`).not.toMatch(/#include\s+</);
  expect(glsl, `${label}: interpolated undefined/NaN`).not.toMatch(/\b(undefined|NaN)\b/);

  const got = braceDelta(glsl);
  const expected = braceDelta(stockGlsl);
  expect(got.braces, `${label}: brace delta vs stock shader`).toBe(expected.braces);
  expect(got.parens, `${label}: paren delta vs stock shader`).toBe(expected.parens);

  let ifDepth = 0;
  for (const rawLine of stripComments(glsl).split('\n')) {
    const line = rawLine.trim();
    if (/^#if(def|ndef)?\b/.test(line)) ifDepth++;
    else if (/^#endif\b/.test(line)) ifDepth--;
    expect(ifDepth, `${label}: unmatched #endif`).toBeGreaterThanOrEqual(0);
  }
  expect(ifDepth, `${label}: unclosed #if/#ifdef`).toBe(0);
}

/** Expand stock ShaderLib[kind] with original Three.js chunks as baseline. */
const STOCK_EXPANDED: Record<ShaderKind, { vert: string; frag: string }> = {
  standard: { vert: resolveIncludes(THREE.ShaderLib.standard.vertexShader), frag: resolveIncludes(THREE.ShaderLib.standard.fragmentShader) },
  physical: { vert: resolveIncludes(THREE.ShaderLib.physical.vertexShader), frag: resolveIncludes(THREE.ShaderLib.physical.fragmentShader) },
  lambert: { vert: resolveIncludes(THREE.ShaderLib.lambert.vertexShader), frag: resolveIncludes(THREE.ShaderLib.lambert.fragmentShader) },
  basic: { vert: resolveIncludes(THREE.ShaderLib.basic.vertexShader), frag: resolveIncludes(THREE.ShaderLib.basic.fragmentShader) },
  sprite: { vert: resolveIncludes(THREE.ShaderLib.sprite.vertexShader), frag: resolveIncludes(THREE.ShaderLib.sprite.fragmentShader) },
};

/** Verify every custom varying declared in the fragment shader is also declared in the vertex shader. */
function assertVaryingsMatch(vert: string, frag: string, customVaryings: string[]) {
  for (const name of customVaryings) {
    expect(vert, `vertex shader missing varying ${name}`).toMatch(new RegExp(`varying\\s+\\w+\\s+${name}\\s*;`));
    expect(frag, `fragment shader missing varying ${name}`).toMatch(new RegExp(`varying\\s+\\w+\\s+${name}\\s*;`));
  }
}

afterEach(() => {
  resetAerialPerspective();
});

describe('aerial perspective shader chunks', () => {
  it('installs cleanly into Three.js ShaderChunk and expands validly across every material class', () => {
    const uniforms = installAerialPerspective(0xa8cae6, DEFAULT_SUN_DIRECTION, { haze: [1500, 7500] });
    expect(uniforms).toBe(SHARED_FOG_UNIFORMS);
    expect(uniforms.uFogNear.value).toBe(1500);
    expect(uniforms.uFogFar.value).toBe(7500);
    expect(uniforms.uSunDir.value.length()).toBeCloseTo(1, 5);

    const kinds: ShaderKind[] = ['standard', 'physical', 'lambert', 'basic', 'sprite'];
    for (const kind of kinds) {
      const mat = new THREE.MeshStandardMaterial();
      const { expandedVert, expandedFrag } = compileSimulated(mat, kind);
      assertValidGlsl(expandedVert, STOCK_EXPANDED[kind].vert, `${kind} vert`);
      assertValidGlsl(expandedFrag, STOCK_EXPANDED[kind].frag, `${kind} frag`);
      assertVaryingsMatch(expandedVert, expandedFrag, ['vFogDepth', 'vAerialOffset']);
      // Must NOT depend on worldPosition (which sprite & non-envmap shaders do not declare)
      expect(THREE.ShaderChunk.fog_vertex).not.toContain('worldPosition');
      expect(THREE.ShaderChunk.fog_vertex).toContain('mvPosition');
      expect(THREE.ShaderChunk.fog_fragment).toContain('apHeightFactor');
      expect(THREE.ShaderChunk.fog_fragment).toContain('apSunScatter');
    }
  });

  it('restores original ShaderChunk strings via resetAerialPerspective', () => {
    const beforeFrag = THREE.ShaderChunk.fog_fragment;
    installAerialPerspective();
    expect(THREE.ShaderChunk.fog_fragment).not.toBe(beforeFrag);
    resetAerialPerspective();
    expect(THREE.ShaderChunk.fog_fragment).toBe(beforeFrag);
  });

  it('applyAerialPerspective works standalone (without global install) and chains with existing onBeforeCompile', () => {
    const mat = new THREE.MeshStandardMaterial();
    let prevCalled = false;
    mat.onBeforeCompile = (shader) => {
      prevCalled = true;
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n// existing-hook');
    };

    const uniforms = createFogUniforms(0x9fc2de, new THREE.Vector3(1, 1, 0), { haze: [1200, 7000] });
    applyAerialPerspective(mat, uniforms);
    // Calling twice must be idempotent
    applyAerialPerspective(mat, uniforms);

    const { shader, expandedVert, expandedFrag } = compileSimulated(mat, 'standard');
    expect(prevCalled).toBe(true);
    expect(expandedFrag).toContain('// existing-hook');
    expect(expandedFrag).toContain('#define USE_AERIAL_UNIFORMS');
    assertValidGlsl(expandedVert, STOCK_EXPANDED.standard.vert, 'standalone aerial vert');
    assertValidGlsl(expandedFrag, STOCK_EXPANDED.standard.frag, 'standalone aerial frag');
    assertVaryingsMatch(expandedVert, expandedFrag, ['vFogDepth', 'vAerialOffset']);

    expect(shader.uniforms.uSunDir).toBe(uniforms.uSunDir);
    expect(shader.uniforms.uFogNear).toBe(uniforms.uFogNear);
    expect(shader.uniforms.uFogFar).toBe(uniforms.uFogFar);
    expect(shader.uniforms.uHazeColor).toBe(uniforms.uHazeColor);
    expect(shader.uniforms.uSunScatterColor).toBe(uniforms.uSunScatterColor);
    expect(shader.uniforms.uHeightFalloff).toBe(uniforms.uHeightFalloff);
    expect(mat.customProgramCacheKey()).toContain('aerial-perspective-v1');
  });

  it('updates shared fogUniforms in-place with zero new wrapper allocations', () => {
    const u = createFogUniforms(0xa8cae6, DEFAULT_SUN_DIRECTION, { haze: [400, 4200] });
    const sunRef = u.uSunDir;
    const colorRef = u.uHazeColor;
    updateFogUniforms(u, [1500, 7500], 0x99bfe0, new THREE.Vector3(0, 1, 1));
    expect(u.uSunDir).toBe(sunRef);
    expect(u.uHazeColor).toBe(colorRef);
    expect(u.uFogNear.value).toBe(1500);
    expect(u.uFogFar.value).toBe(7500);
    expect(u.uSunDir.value.length()).toBeCloseTo(1, 5);
  });
});

describe('zero-cost material shader enhancers', () => {
  it('enhanceWaterMaterial patches standard water (with & without normalMap) cleanly', () => {
    installAerialPerspective();
    const ocean = enhanceWaterMaterial(
      new THREE.MeshStandardMaterial({ color: 0x3a4436, roughness: 0.15 }),
      SHARED_SUN_DIRECTION,
      SHARED_TIME_UNIFORM,
    );
    expect(ocean.roughness).toBeLessThanOrEqual(0.11);
    expect(ocean.envMapIntensity).toBeGreaterThanOrEqual(1.8);

    const { shader, expandedVert, expandedFrag } = compileSimulated(ocean, 'standard');
    assertValidGlsl(expandedVert, STOCK_EXPANDED.standard.vert, 'water vert');
    assertValidGlsl(expandedFrag, STOCK_EXPANDED.standard.frag, 'water frag');
    assertVaryingsMatch(expandedVert, expandedFrag, ['vWaterWorldPos']);
    expect(shader.uniforms.uWaterTime).toBe(SHARED_TIME_UNIFORM);
    expect(shader.uniforms.uWaterSunDir.value).toBe(SHARED_SUN_DIRECTION);
    expect(expandedFrag).toContain('wFresnel');
    expect(expandedFrag).toContain('wGlintTight');
    expect(ocean.customProgramCacheKey()).toContain('water-coastal-v1');
  });

  it('enhanceTerrainMaterial patches both MeshStandardMaterial (field) and MeshLambertMaterial cleanly', () => {
    installAerialPerspective();
    for (const kind of ['standard', 'lambert'] as const) {
      const mat =
        kind === 'standard'
          ? new THREE.MeshStandardMaterial({ roughness: 1, vertexColors: true })
          : new THREE.MeshLambertMaterial({ vertexColors: true });
      enhanceTerrainMaterial(mat);
      const { expandedVert, expandedFrag } = compileSimulated(mat, kind);
      assertValidGlsl(expandedVert, STOCK_EXPANDED[kind].vert, `terrain ${kind} vert`);
      assertValidGlsl(expandedFrag, STOCK_EXPANDED[kind].frag, `terrain ${kind} frag`);
      assertVaryingsMatch(expandedVert, expandedFrag, ['vTerrainWorldPos', 'vTerrainWorldNormal']);
      expect(expandedFrag).toContain('terrainCliffMask');
      expect(expandedFrag).toContain('terrainWaterMask');
      if (kind === 'standard') expect(expandedFrag).toContain('roughnessFactor = mix( roughnessFactor, 0.18, terrainWaterMask )');
    }
  });

  it('enhanceBackdropMaterial patches both MeshLambertMaterial and MeshStandardMaterial cleanly', () => {
    installAerialPerspective();
    for (const kind of ['lambert', 'standard'] as const) {
      const mat =
        kind === 'lambert'
          ? new THREE.MeshLambertMaterial({ vertexColors: true })
          : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
      enhanceBackdropMaterial(mat);
      const { shader, expandedVert, expandedFrag } = compileSimulated(mat, kind);
      assertValidGlsl(expandedVert, STOCK_EXPANDED[kind].vert, `backdrop ${kind} vert`);
      assertValidGlsl(expandedFrag, STOCK_EXPANDED[kind].frag, `backdrop ${kind} frag`);
      assertVaryingsMatch(expandedVert, expandedFrag, ['vBackdropWorldPos', 'vBackdropWorldNormal']);
      expect(shader.uniforms.uBackdropSunDir.value).toBe(SHARED_SUN_DIRECTION);
      expect(expandedFrag).toContain('roofLift');
      expect(expandedFrag).toContain('bFloorBand');
    }
  });

  it('enhanceCarPaint & enhanceCarGlass patch physical & standard car materials cleanly', () => {
    installAerialPerspective();
    const paint = enhanceCarPaint(
      new THREE.MeshPhysicalMaterial({ color: 0x0667b2, metalness: 0.35, roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.05 }),
    );
    expect(paint.clearcoat).toBe(1);
    expect(paint.clearcoatRoughness).toBeLessThanOrEqual(0.04);
    expect(paint.envMapIntensity).toBeGreaterThanOrEqual(1.4);

    const { expandedVert, expandedFrag } = compileSimulated(paint, 'physical');
    assertValidGlsl(expandedVert, STOCK_EXPANDED.physical.vert, 'car paint vert');
    assertValidGlsl(expandedFrag, STOCK_EXPANDED.physical.frag, 'car paint frag');
    expect(expandedFrag).toContain('cpFresnel');
    expect(expandedFrag).toContain('cpFlop');

    const glass = enhanceCarGlass(new THREE.MeshPhysicalMaterial({ color: 0x0b0e12, metalness: 0.2, roughness: 0.06, clearcoat: 1 }));
    expect(glass.envMapIntensity).toBeGreaterThanOrEqual(1.6);
    expect(glass.clearcoatRoughness).toBeLessThanOrEqual(0.03);
  });

  it('composes material enhancers with applyAerialPerspective cleanly with unique cache keys', () => {
    const u = createFogUniforms(0xa8cae6, DEFAULT_SUN_DIRECTION, { haze: [1500, 7500] });
    const water = applyAerialPerspective(enhanceWaterMaterial(new THREE.MeshStandardMaterial()), u);
    const terrain = applyAerialPerspective(enhanceTerrainMaterial(new THREE.MeshStandardMaterial({ vertexColors: true })), u);
    const backdrop = applyAerialPerspective(enhanceBackdropMaterial(new THREE.MeshLambertMaterial({ vertexColors: true })), u);
    const paint = applyAerialPerspective(enhanceCarPaint(new THREE.MeshPhysicalMaterial({ clearcoat: 1 })), u);

    const keys = new Set([
      water.customProgramCacheKey(),
      terrain.customProgramCacheKey(),
      backdrop.customProgramCacheKey(),
      paint.customProgramCacheKey(),
    ]);
    expect(keys.size).toBe(4);

    for (const [mat, kind, label] of [
      [water, 'standard', 'composed water'],
      [terrain, 'standard', 'composed terrain'],
      [backdrop, 'lambert', 'composed backdrop'],
      [paint, 'physical', 'composed paint'],
    ] as const) {
      const { expandedVert, expandedFrag } = compileSimulated(mat, kind);
      assertValidGlsl(expandedVert, STOCK_EXPANDED[kind].vert, `${label} vert`);
      assertValidGlsl(expandedFrag, STOCK_EXPANDED[kind].frag, `${label} frag`);
      expect(expandedFrag).toContain('#define USE_AERIAL_UNIFORMS');
    }
  });
});

describe('zero-cost coastal lighting rig helpers', () => {
  it('configures Sky with 9000 m scale and without deprecated turbidity warnings', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sky = configureSky(new Sky(), DEFAULT_SUN_DIRECTION);
    expect(sky.scale.x).toBe(DEFAULT_SKY_SCALE);
    expect(sky.scale.x).toBe(9000);
    expect(sky.material.uniforms.rayleigh.value).toBeLessThan(1.1);
    expect(sky.material.uniforms.mieCoefficient.value).toBeLessThan(0.004);
    expect((sky.material.uniforms.sunPosition.value as THREE.Vector3).distanceTo(DEFAULT_SUN_DIRECTION)).toBeLessThan(1e-6);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
    sky.dispose();
  });

  it('creates HemisphereLight with coastal sky & warm earth bounce colors', () => {
    const hemi = createHemisphereLight();
    expect(hemi.color.getHex()).toBe(DEFAULT_HEMI_SKY);
    expect(hemi.groundColor.getHex()).toBe(DEFAULT_HEMI_GROUND);
    expect(hemi.intensity).toBeGreaterThan(0.5);
  });

  it('builds vertex-colored sunlit environment ground disc for PMREM bounce', () => {
    const ground = createEnvironmentGround(6500);
    expect(ground.material.vertexColors).toBe(true);
    const colAttr = ground.geometry.getAttribute('color');
    expect(colAttr).toBeDefined();
    expect(colAttr.count).toBeGreaterThan(30);
    ground.geometry.dispose();
    ground.material.dispose();
  });

  it('configures single shadow-casting sun light cleanly for desktop and handheld', () => {
    const desktopSun = new THREE.DirectionalLight();
    const dCfg = configureSunLight(desktopSun, 110, false);
    expect(dCfg.shadowRes).toBe(2048);
    expect(dCfg.wide).toBe(true);
    expect(desktopSun.castShadow).toBe(true);
    expect(desktopSun.shadow.mapSize.x).toBe(2048);
    expect(desktopSun.shadow.camera.right).toBe(110);
    expect(desktopSun.shadow.camera.far).toBeGreaterThanOrEqual(420);

    const mobileSun = new THREE.DirectionalLight();
    const mCfg = configureSunLight(mobileSun, 110, true);
    expect(mCfg.shadowRes).toBe(1024);
    expect(mobileSun.shadow.mapSize.x).toBe(1024);
  });
});
