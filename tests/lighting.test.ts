import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ATMOSPHERE_PRESETS,
  type AtmosphereMode,
  configureSky,
  configureSunLight,
  createEnvironmentGround,
  createEnvironmentNeonRing,
  createHemisphereLight,
  CYBER_SKY_FRAGMENT_SHADER,
  DEFAULT_ENVIRONMENT_INTENSITY,
  DEFAULT_EXPOSURE,
  DEFAULT_HEMI_GROUND,
  DEFAULT_HEMI_INTENSITY,
  DEFAULT_HEMI_SKY,
  DEFAULT_SKY_SCALE,
  DEFAULT_SUN_COLOR,
  DEFAULT_SUN_INTENSITY,
  DUSK_ENVIRONMENT_INTENSITY,
  DUSK_EXPOSURE,
  DUSK_HEMI_GROUND,
  DUSK_HEMI_INTENSITY,
  DUSK_HEMI_SKY,
  DUSK_SUN_COLOR,
  DUSK_SUN_INTENSITY,
  setupLighting,
} from '../src/render/lighting';
import {
  applyAerialPerspective,
  createFogUniforms,
  createGlowTexture,
  DEFAULT_ATMOSPHERE_MODE,
  DEFAULT_HAZE_COLOR,
  DEFAULT_HEIGHT_FALLOFF,
  DEFAULT_SUN_DIRECTION,
  DEFAULT_SUN_SCATTER_COLOR,
  DUSK_HAZE_COLOR,
  DUSK_HEIGHT_FALLOFF,
  DUSK_SUN_SCATTER_COLOR,
  enhanceBackdropMaterial,
  enhanceCarGlass,
  enhanceCarPaint,
  enhanceRoadMaterial,
  enhanceTerrainMaterial,
  enhanceWaterMaterial,
  installAerialPerspective,
  resetAerialPerspective,
  SHARED_FOG_UNIFORMS,
  SHARED_NIGHT_UNIFORM,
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
 * exact brace & paren balance relative to stock Three.js ShaderLib[kind], balanced #if/#endif,
 * and zero duplicate custom uniform declarations.
 */
function assertValidGlsl(glsl: string, stockGlsl: string, label: string) {
  expect(glsl, `${label}: unresolved #include`).not.toMatch(/#include\s+</);
  expect(glsl, `${label}: interpolated undefined/NaN`).not.toMatch(/\b(undefined|NaN)\b/);

  const got = braceDelta(glsl);
  const expected = braceDelta(stockGlsl);
  expect(got.braces, `${label}: brace delta vs stock shader`).toBe(expected.braces);
  expect(got.parens, `${label}: paren delta vs stock shader`).toBe(expected.parens);

  let ifDepth = 0;
  const customUniforms = new Set<string>();
  for (const rawLine of stripComments(glsl).split('\n')) {
    const line = rawLine.trim();
    if (/^#if(def|ndef)?\b/.test(line)) ifDepth++;
    else if (/^#endif\b/.test(line)) ifDepth--;
    expect(ifDepth, `${label}: unmatched #endif`).toBeGreaterThanOrEqual(0);

    const uMatch = /^uniform\s+\w+\s+(u[A-Z]\w*)\s*;/.exec(line);
    if (uMatch) {
      expect(customUniforms.has(uMatch[1]), `${label}: duplicate uniform ${uMatch[1]}`).toBe(false);
      customUniforms.add(uMatch[1]);
    }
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
  SHARED_NIGHT_UNIFORM.value = 1.0;
  vi.restoreAllMocks();
});

describe('Deep Night & Neon Dusk aerial perspective shader chunks', () => {
  it('defaults to Deep Night Cyberpunk constants while preserving Neon Dusk presets', () => {
    expect(DEFAULT_ATMOSPHERE_MODE).toBe('night');
    expect(SHARED_NIGHT_UNIFORM.value).toBe(1.0);
    expect(DEFAULT_HAZE_COLOR).toBe(0x050816);
    expect(DEFAULT_SUN_SCATTER_COLOR).toBe(0x181034);
    expect(DEFAULT_HEIGHT_FALLOFF).toBeCloseTo(0.0038, 6);

    expect(DUSK_HAZE_COLOR).toBe(0x171430);
    expect(DUSK_SUN_SCATTER_COLOR).toBe(0xb8346e);
    expect(DUSK_HEIGHT_FALLOFF).toBeCloseTo(0.0034, 6);
  });

  it('installs cleanly into Three.js ShaderChunk and expands validly across every material class', () => {
    const uniforms = installAerialPerspective(DEFAULT_HAZE_COLOR, DEFAULT_SUN_DIRECTION, { haze: [1500, 7500] });
    expect(uniforms).toBe(SHARED_FOG_UNIFORMS);
    expect(uniforms.uFogNear.value).toBe(1500);
    expect(uniforms.uFogFar.value).toBe(7500);
    expect(uniforms.uSunDir.value.length()).toBeCloseTo(1, 5);
    expect(uniforms.uNightFactor).toBe(SHARED_NIGHT_UNIFORM);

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
      expect(THREE.ShaderChunk.fog_fragment).toContain('apEmissiveKeep');
      expect(THREE.ShaderChunk.fog_fragment).toContain('apNight');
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

    const uniforms = createFogUniforms(0x050816, new THREE.Vector3(1, 1, 0), { haze: [1200, 7000] });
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
    expect(shader.uniforms.uAerialNight).toBe(SHARED_NIGHT_UNIFORM);
    expect(mat.customProgramCacheKey()).toContain('aerial-perspective-v1');
  });

  it('updates shared fogUniforms in-place with zero new wrapper allocations', () => {
    const u = createFogUniforms(DEFAULT_HAZE_COLOR, DEFAULT_SUN_DIRECTION, { haze: [400, 4200] });
    const sunRef = u.uSunDir;
    const colorRef = u.uHazeColor;
    const scatterRef = u.uSunScatterColor;
    updateFogUniforms(u, [1500, 7500], DUSK_HAZE_COLOR, new THREE.Vector3(0, 1, 1), DUSK_HEIGHT_FALLOFF, DUSK_SUN_SCATTER_COLOR, 0.0);
    expect(u.uSunDir).toBe(sunRef);
    expect(u.uHazeColor).toBe(colorRef);
    expect(u.uSunScatterColor).toBe(scatterRef);
    expect(u.uFogNear.value).toBe(1500);
    expect(u.uFogFar.value).toBe(7500);
    expect(u.uHazeColor.value.getHex()).toBe(DUSK_HAZE_COLOR);
    expect(u.uSunScatterColor.value.getHex()).toBe(DUSK_SUN_SCATTER_COLOR);
    expect(u.uHeightFalloff.value).toBeCloseTo(DUSK_HEIGHT_FALLOFF, 6);
    expect(u.uNightFactor.value).toBe(0.0);
    expect(u.uSunDir.value.length()).toBeCloseTo(1, 5);
  });
});

describe('Cyberpunk 2077 mode-responsive material shader enhancers', () => {
  it('enhanceRoadMaterial binds SHARED_NIGHT_UNIFORM for black-mirror puddles & zero periodic striping', () => {
    installAerialPerspective();
    const asphalt = enhanceRoadMaterial(new THREE.MeshStandardMaterial({ color: 0x262a34, roughness: 0.95 }));
    // Idempotent if called twice
    enhanceRoadMaterial(asphalt);
    expect(asphalt.envMapIntensity).toBeGreaterThanOrEqual(1.1);
    expect(asphalt.customProgramCacheKey()).toContain('road-wet-cyber-v1');

    for (const kind of ['standard', 'physical'] as const) {
      const mat =
        kind === 'standard'
          ? enhanceRoadMaterial(new THREE.MeshStandardMaterial({ color: 0x262a34, roughness: 0.95 }), { wetness: 1.1 })
          : enhanceRoadMaterial(new THREE.MeshPhysicalMaterial({ color: 0x242832, roughness: 0.9 }), { puddleRoughness: 0.08 });
      const { shader, expandedVert, expandedFrag } = compileSimulated(mat, kind);
      assertValidGlsl(expandedVert, STOCK_EXPANDED[kind].vert, `road ${kind} vert`);
      assertValidGlsl(expandedFrag, STOCK_EXPANDED[kind].frag, `road ${kind} frag`);
      assertVaryingsMatch(expandedVert, expandedFrag, ['vRoadWorldPos']);
      expect(shader.uniforms.uRoadTime).toBe(SHARED_TIME_UNIFORM);
      expect(shader.uniforms.uRoadNight).toBe(SHARED_NIGHT_UNIFORM);
      expect(expandedFrag).toContain('roadPuddle');
      expect(expandedFrag).toContain('rPuddleMirror');
      expect(expandedFrag).toContain('nonPerturbedNormal');
      expect(expandedFrag).toContain('rFresnel');
      expect(expandedFrag).toContain('rNeonCol');
      expect(expandedFrag).not.toContain('rShimmer');
    }
  });

  it('createGlowTexture returns a cached 128x128 CanvasTexture singleton and draws radial gradient when canvas exists', () => {
    const texA = createGlowTexture();
    const texB = createGlowTexture();
    expect(texA).toBe(texB);
    expect(texA).toBeInstanceOf(THREE.CanvasTexture);
    expect(texA.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(texA.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(texA.wrapT).toBe(THREE.ClampToEdgeWrapping);

    // Also verify canvas drawing path with a mocked document
    const stops: [number, string][] = [];
    const mockCtx = {
      createRadialGradient: vi.fn(() => ({
        addColorStop: (offset: number, color: string) => stops.push([offset, color]),
      })),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: '',
    };
    const mockCanvas = { width: 0, height: 0, getContext: vi.fn(() => mockCtx) };
    vi.stubGlobal('document', { createElement: vi.fn(() => mockCanvas) });
    try {
      const canvasTex = createGlowTexture();
      expect(canvasTex).toBeInstanceOf(THREE.CanvasTexture);
      expect(mockCanvas.width).toBe(128);
      expect(mockCanvas.height).toBe(128);
      expect(stops[0]).toEqual([0.0, 'rgba(255, 255, 255, 1.0)']);
      expect(stops[stops.length - 1]).toEqual([1.0, 'rgba(255, 255, 255, 0.0)']);
      expect(mockCtx.fillRect).toHaveBeenCalledWith(0, 0, 128, 128);
      // Cached after creation
      expect(createGlowTexture()).toBe(canvasTex);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('enhanceWaterMaterial binds SHARED_NIGHT_UNIFORM for pitch-indigo ocean, moonlight glints & gold/cyan/magenta glow', () => {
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
    expect(shader.uniforms.uWaterNight).toBe(SHARED_NIGHT_UNIFORM);
    expect(expandedFrag).toContain('wFresnel');
    expect(expandedFrag).toContain('wCityGlow');
    expect(expandedFrag).toContain('wCityGold');
    expect(expandedFrag).toContain('wGlintTight');
    expect(ocean.customProgramCacheKey()).toContain('water-coastal-v1');
  });

  it('enhanceTerrainMaterial binds SHARED_NIGHT_UNIFORM for dark emerald morros & silver moonlight ridge rim', () => {
    installAerialPerspective();
    for (const kind of ['standard', 'lambert'] as const) {
      const mat =
        kind === 'standard'
          ? new THREE.MeshStandardMaterial({ roughness: 1, vertexColors: true })
          : new THREE.MeshLambertMaterial({ vertexColors: true });
      enhanceTerrainMaterial(mat);
      const { shader, expandedVert, expandedFrag } = compileSimulated(mat, kind);
      assertValidGlsl(expandedVert, STOCK_EXPANDED[kind].vert, `terrain ${kind} vert`);
      assertValidGlsl(expandedFrag, STOCK_EXPANDED[kind].frag, `terrain ${kind} frag`);
      assertVaryingsMatch(expandedVert, expandedFrag, ['vTerrainWorldPos', 'vTerrainWorldNormal']);
      expect(shader.uniforms.uTerrainSunDir.value).toBe(SHARED_SUN_DIRECTION);
      expect(shader.uniforms.uTerrainNight).toBe(SHARED_NIGHT_UNIFORM);
      expect(expandedFrag).toContain('terrainCliffMask');
      expect(expandedFrag).toContain('terrainWaterMask');
      expect(expandedFrag).toContain('tElevRim');
      expect(expandedFrag).toContain('tDeepNightGrade');
      if (kind === 'standard') expect(expandedFrag).toContain('roughnessFactor = mix( roughnessFactor, 0.16, terrainWaterMask )');
    }
  });

  it('enhanceBackdropMaterial binds SHARED_NIGHT_UNIFORM for nocturnal Rio favela constellation & Cristo uplight', () => {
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
      expect(shader.uniforms.uBackdropNight).toBe(SHARED_NIGHT_UNIFORM);
      expect(expandedFrag).toContain('roofLift');
      expect(expandedFrag).toContain('bFloorBand');
      expect(expandedFrag).toContain('bWinCol');
      expect(expandedFrag).toContain('bHillside');
      expect(expandedFrag).toContain('bCristo');
      expect(expandedFrag).toContain('bUplight');
    }
  });

  it('enhanceCarPaint & enhanceCarGlass bind SHARED_NIGHT_UNIFORM cleanly across physical & standard shaders', () => {
    installAerialPerspective();
    const paint = enhanceCarPaint(
      new THREE.MeshPhysicalMaterial({ color: 0x111828, metalness: 0.35, roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.05 }),
    );
    expect(paint.clearcoat).toBe(1);
    expect(paint.clearcoatRoughness).toBeLessThanOrEqual(0.03);
    expect(paint.envMapIntensity).toBeGreaterThanOrEqual(1.8);

    const { shader: pShader, expandedVert, expandedFrag } = compileSimulated(paint, 'physical');
    assertValidGlsl(expandedVert, STOCK_EXPANDED.physical.vert, 'car paint vert');
    assertValidGlsl(expandedFrag, STOCK_EXPANDED.physical.frag, 'car paint frag');
    expect(pShader.uniforms.uCarPaintNight).toBe(SHARED_NIGHT_UNIFORM);
    expect(expandedFrag).toContain('cpFresnel');
    expect(expandedFrag).toContain('cpFlop');
    expect(expandedFrag).toContain('cpNeonSheen');

    const glass = enhanceCarGlass(new THREE.MeshPhysicalMaterial({ color: 0x0b0e12, metalness: 0.2, roughness: 0.06, clearcoat: 1 }));
    expect(glass.envMapIntensity).toBeGreaterThanOrEqual(2.0);
    expect(glass.clearcoatRoughness).toBeLessThanOrEqual(0.025);
    const { shader: gShader, expandedVert: gVert, expandedFrag: gFrag } = compileSimulated(glass, 'physical');
    assertValidGlsl(gVert, STOCK_EXPANDED.physical.vert, 'car glass vert');
    assertValidGlsl(gFrag, STOCK_EXPANDED.physical.frag, 'car glass frag');
    expect(gShader.uniforms.uCarGlassNight).toBe(SHARED_NIGHT_UNIFORM);
    expect(gFrag).toContain('cgFresnel');
    expect(gFrag).toContain('cgNightRim');
  });

  it('composes all material enhancers with applyAerialPerspective with unique cache keys and zero duplicate uniforms', () => {
    const u = createFogUniforms(DEFAULT_HAZE_COLOR, DEFAULT_SUN_DIRECTION, { haze: [1500, 7500] });
    const road = applyAerialPerspective(enhanceRoadMaterial(new THREE.MeshStandardMaterial()), u);
    const water = applyAerialPerspective(enhanceWaterMaterial(new THREE.MeshStandardMaterial()), u);
    const terrain = applyAerialPerspective(enhanceTerrainMaterial(new THREE.MeshStandardMaterial({ vertexColors: true })), u);
    const backdrop = applyAerialPerspective(enhanceBackdropMaterial(new THREE.MeshLambertMaterial({ vertexColors: true })), u);
    const paint = applyAerialPerspective(enhanceCarPaint(new THREE.MeshPhysicalMaterial({ clearcoat: 1 })), u);
    const glass = applyAerialPerspective(enhanceCarGlass(new THREE.MeshPhysicalMaterial({ clearcoat: 1 })), u);

    const keys = new Set([
      road.customProgramCacheKey(),
      water.customProgramCacheKey(),
      terrain.customProgramCacheKey(),
      backdrop.customProgramCacheKey(),
      paint.customProgramCacheKey(),
      glass.customProgramCacheKey(),
    ]);
    expect(keys.size).toBe(6);

    for (const [mat, kind, label] of [
      [road, 'standard', 'composed road'],
      [water, 'standard', 'composed water'],
      [terrain, 'standard', 'composed terrain'],
      [backdrop, 'lambert', 'composed backdrop'],
      [paint, 'physical', 'composed paint'],
      [glass, 'physical', 'composed glass'],
    ] as const) {
      const { expandedVert, expandedFrag } = compileSimulated(mat, kind);
      assertValidGlsl(expandedVert, STOCK_EXPANDED[kind].vert, `${label} vert`);
      assertValidGlsl(expandedFrag, STOCK_EXPANDED[kind].frag, `${label} frag`);
      expect(expandedFrag).toContain('#define USE_AERIAL_UNIFORMS');
    }
  });
});

describe('Deep Night & Neon Dusk lighting rig helpers + live setMode()', () => {
  it('configures dual-mode Sky with Deep Night default (starry sky + cyber moon) and Neon Dusk support', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rawSky = new Sky();
    const stockSkyFrag = resolveIncludes(rawSky.material.fragmentShader);
    const sky = configureSky(rawSky, DEFAULT_SUN_DIRECTION);
    expect(sky.scale.x).toBe(DEFAULT_SKY_SCALE);
    expect(sky.scale.x).toBe(9000);
    expect(sky.material.uniforms.rayleigh.value).toBeLessThan(1.1);
    expect(sky.material.uniforms.mieCoefficient.value).toBeLessThan(0.004);
    expect((sky.material.uniforms.sunPosition.value as THREE.Vector3).distanceTo(DEFAULT_SUN_DIRECTION)).toBeLessThan(1e-6);
    expect(sky.material.uniforms.uNightFactor).toBe(SHARED_NIGHT_UNIFORM);
    expect(SHARED_NIGHT_UNIFORM.value).toBe(1.0);
    expect(sky.material.uniforms.cloudCoverage.value).toBe(ATMOSPHERE_PRESETS.night.cloudCoverage);
    expect(sky.material.fragmentShader).toBe(CYBER_SKY_FRAGMENT_SHADER);
    expect(warnSpy).not.toHaveBeenCalled();

    // Expand Three.js chunks in custom dual-mode Sky fragment shader and validate GLSL integrity
    const expandedSkyFrag = resolveIncludes(sky.material.fragmentShader);
    assertValidGlsl(expandedSkyFrag, stockSkyFrag, 'cyber sky frag');
    assertVaryingsMatch(sky.material.vertexShader, expandedSkyFrag, ['vWorldPosition', 'vSunDirection']);
    expect(expandedSkyFrag).toContain('uNightFactor');
    expect(expandedSkyFrag).toContain('nightZenithCol');
    expect(expandedSkyFrag).toContain('nightMidCol');
    expect(expandedSkyFrag).toContain('nightHorizonCol');
    expect(expandedSkyFrag).toContain('moonDir');
    expect(expandedSkyFrag).toContain('0.255');
    expect(expandedSkyFrag).toContain('moonDisc');
    expect(expandedSkyFrag).toContain('moonCorona');
    expect(expandedSkyFrag).toContain('zenithCol');
    expect(expandedSkyFrag).toContain('magentaHorizonCol');
    expect(expandedSkyFrag).toContain('amberHorizonCol');
    expect(expandedSkyFrag).toContain('cityUnder');
    expect(expandedSkyFrag).toContain('pinpoint');

    // Explicit dusk mode configures dusk clouds & uNightFactor = 0.0
    const duskSky = configureSky(new Sky(), DEFAULT_SUN_DIRECTION, DEFAULT_SKY_SCALE, 'dusk');
    expect(SHARED_NIGHT_UNIFORM.value).toBe(0.0);
    expect(duskSky.material.uniforms.cloudCoverage.value).toBe(ATMOSPHERE_PRESETS.dusk.cloudCoverage);

    warnSpy.mockRestore();
    sky.dispose();
    duskSky.dispose();
  });

  it('creates HemisphereLight with Deep Night defaults and preserves Neon Dusk mode', () => {
    const nightHemi = createHemisphereLight();
    expect(nightHemi.color.getHex()).toBe(DEFAULT_HEMI_SKY);
    expect(nightHemi.color.getHex()).toBe(0x1c3d7c);
    expect(nightHemi.groundColor.getHex()).toBe(DEFAULT_HEMI_GROUND);
    expect(nightHemi.groundColor.getHex()).toBe(0x2c103a);
    expect(nightHemi.intensity).toBe(DEFAULT_HEMI_INTENSITY);
    expect(nightHemi.intensity).toBeCloseTo(0.68, 2);

    const duskHemi = createHemisphereLight(undefined, 'dusk');
    expect(duskHemi.color.getHex()).toBe(DUSK_HEMI_SKY);
    expect(duskHemi.color.getHex()).toBe(0x4678d4);
    expect(duskHemi.groundColor.getHex()).toBe(DUSK_HEMI_GROUND);
    expect(duskHemi.groundColor.getHex()).toBe(0x6e2758);
    expect(duskHemi.intensity).toBe(DUSK_HEMI_INTENSITY);
    expect(duskHemi.intensity).toBeCloseTo(1.12, 2);

    expect(DEFAULT_EXPOSURE).toBeCloseTo(0.94, 2);
    expect(DUSK_EXPOSURE).toBeCloseTo(0.90, 2);
    expect(DEFAULT_ENVIRONMENT_INTENSITY).toBeGreaterThanOrEqual(0.75);
    expect(DUSK_ENVIRONMENT_INTENSITY).toBeCloseTo(0.85, 2);
  });

  it('builds mode-specific environment ground discs & HDR neon reflection strip rings for PMREM capture', () => {
    for (const mode of ['night', 'dusk'] as AtmosphereMode[]) {
      const ground = createEnvironmentGround(6500, mode);
      expect(ground.material.vertexColors).toBe(true);
      const colAttr = ground.geometry.getAttribute('color');
      expect(colAttr).toBeDefined();
      expect(colAttr.count).toBeGreaterThan(30);
      ground.geometry.dispose();
      ground.material.dispose();

      const ring = createEnvironmentNeonRing(2400, mode);
      expect(ring.material.vertexColors).toBe(true);
      expect(ring.material.toneMapped).toBe(false);
      const ringColors = ring.geometry.getAttribute('color') as THREE.BufferAttribute;
      expect(ringColors.count).toBeGreaterThanOrEqual(128);
      let maxChannel = 0;
      for (let i = 0; i < ringColors.count; i++) {
        maxChannel = Math.max(maxChannel, ringColors.getX(i), ringColors.getY(i), ringColors.getZ(i));
      }
      // Bright HDR neon reflections without risking mobile half-float overflow
      expect(maxChannel).toBeGreaterThan(1.5);
      expect(maxChannel).toBeLessThanOrEqual(3.5);
      ring.geometry.dispose();
      ring.material.dispose();
    }
  });

  it('configures single shadow-casting silver-blue moonlight key for desktop, handheld & dusk', () => {
    const desktopSun = new THREE.DirectionalLight();
    const dCfg = configureSunLight(desktopSun, 110, false);
    expect(dCfg.shadowRes).toBe(2048);
    expect(dCfg.wide).toBe(true);
    expect(desktopSun.color.getHex()).toBe(DEFAULT_SUN_COLOR);
    expect(desktopSun.color.getHex()).toBe(0x8cb8ff);
    expect(desktopSun.intensity).toBe(DEFAULT_SUN_INTENSITY);
    expect(desktopSun.castShadow).toBe(true);
    expect(desktopSun.shadow.mapSize.x).toBe(2048);
    expect(desktopSun.shadow.camera.right).toBe(110);
    expect(desktopSun.shadow.camera.far).toBeGreaterThanOrEqual(420);

    const mobileSun = new THREE.DirectionalLight();
    const mCfg = configureSunLight(mobileSun, 110, true);
    expect(mCfg.shadowRes).toBe(1024);
    expect(mobileSun.shadow.mapSize.x).toBe(1024);

    const duskSun = new THREE.DirectionalLight();
    configureSunLight(duskSun, 110, false, undefined, 'dusk');
    expect(duskSun.color.getHex()).toBe(DUSK_SUN_COLOR);
    expect(duskSun.intensity).toBe(DUSK_SUN_INTENSITY);
  });

  it('setupLighting defaults to night and live-switches night <-> dusk via setMode() with zero reload', () => {
    const bakedTextures: THREE.Texture[] = [];
    vi.spyOn(THREE.PMREMGenerator.prototype, 'fromScene').mockImplementation(() => {
      const tex = new THREE.Texture();
      bakedTextures.push(tex);
      return { texture: tex } as ReturnType<THREE.PMREMGenerator['fromScene']>;
    });
    vi.spyOn(THREE.PMREMGenerator.prototype, 'dispose').mockImplementation(() => {});

    const fakeRenderer = {
      toneMapping: THREE.NoToneMapping,
      toneMappingExposure: 1,
      shadowMap: { enabled: false, autoUpdate: false, needsUpdate: false },
      capabilities: { isWebGL2: true },
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene();

    const rig = setupLighting(fakeRenderer, scene, { haze: [1400, 7200] });

    // Initial state: Deep Night Cyberpunk ('night')
    expect(bakedTextures).toHaveLength(2);
    const [nightTex, duskTex] = bakedTextures;
    expect(rig.getMode()).toBe('night');
    expect(rig.nightUniform).toBe(SHARED_NIGHT_UNIFORM);
    expect(SHARED_NIGHT_UNIFORM.value).toBe(1.0);
    expect(rig.envTexture).toBe(nightTex);
    expect(scene.environment).toBe(nightTex);
    expect(scene.environmentIntensity).toBe(DEFAULT_ENVIRONMENT_INTENSITY);
    expect(fakeRenderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);
    expect(fakeRenderer.toneMappingExposure).toBe(DEFAULT_EXPOSURE);
    expect(rig.sun.color.getHex()).toBe(DEFAULT_SUN_COLOR);
    expect(rig.sun.intensity).toBe(DEFAULT_SUN_INTENSITY);
    expect(rig.hemi.color.getHex()).toBe(DEFAULT_HEMI_SKY);
    expect(rig.hemi.groundColor.getHex()).toBe(DEFAULT_HEMI_GROUND);
    expect(rig.hemi.intensity).toBe(DEFAULT_HEMI_INTENSITY);
    expect(rig.fog.color.getHex()).toBe(DEFAULT_HAZE_COLOR);
    expect(rig.fog.near).toBe(1400);
    expect(rig.fog.far).toBe(7200);
    expect(rig.fogUniforms.uHazeColor.value.getHex()).toBe(DEFAULT_HAZE_COLOR);
    expect(rig.fogUniforms.uSunScatterColor.value.getHex()).toBe(DEFAULT_SUN_SCATTER_COLOR);
    expect(rig.fogUniforms.uHeightFalloff.value).toBeCloseTo(DEFAULT_HEIGHT_FALLOFF, 6);
    expect(rig.sky.material.uniforms.showSunDisc.value).toBe(1);

    // Live switch to Neon Dusk ('dusk')
    rig.setMode('dusk');
    expect(rig.getMode()).toBe('dusk');
    expect(SHARED_NIGHT_UNIFORM.value).toBe(0.0);
    expect(rig.envTexture).toBe(duskTex);
    expect(scene.environment).toBe(duskTex);
    expect(scene.environmentIntensity).toBe(DUSK_ENVIRONMENT_INTENSITY);
    expect(fakeRenderer.toneMappingExposure).toBe(DUSK_EXPOSURE);
    expect(rig.sun.color.getHex()).toBe(DUSK_SUN_COLOR);
    expect(rig.sun.intensity).toBe(DUSK_SUN_INTENSITY);
    expect(rig.hemi.color.getHex()).toBe(DUSK_HEMI_SKY);
    expect(rig.hemi.groundColor.getHex()).toBe(DUSK_HEMI_GROUND);
    expect(rig.hemi.intensity).toBe(DUSK_HEMI_INTENSITY);
    expect(rig.fog.color.getHex()).toBe(DUSK_HAZE_COLOR);
    expect(rig.fog.near).toBe(1400);
    expect(rig.fog.far).toBe(7200);
    expect(rig.fogUniforms.uHazeColor.value.getHex()).toBe(DUSK_HAZE_COLOR);
    expect(rig.fogUniforms.uSunScatterColor.value.getHex()).toBe(DUSK_SUN_SCATTER_COLOR);
    expect(rig.fogUniforms.uHeightFalloff.value).toBeCloseTo(DUSK_HEIGHT_FALLOFF, 6);
    expect(rig.sky.material.uniforms.cloudCoverage.value).toBe(ATMOSPHERE_PRESETS.dusk.cloudCoverage);

    // Update map haze and switch back to Deep Night ('night') — haze distances preserved!
    rig.setHaze([220, 1400]);
    rig.setMode('night');
    expect(rig.getMode()).toBe('night');
    expect(SHARED_NIGHT_UNIFORM.value).toBe(1.0);
    expect(rig.envTexture).toBe(nightTex);
    expect(scene.environment).toBe(nightTex);
    expect(rig.fog.color.getHex()).toBe(DEFAULT_HAZE_COLOR);
    expect(rig.fog.near).toBe(220);
    expect(rig.fog.far).toBe(1400);
    expect(rig.fogUniforms.uFogNear.value).toBe(220);
    expect(rig.fogUniforms.uFogFar.value).toBe(1400);
    expect(rig.sky.material.uniforms.cloudCoverage.value).toBe(ATMOSPHERE_PRESETS.night.cloudCoverage);

    // Clean disposal releases both baked PMREM textures
    const nightDispose = vi.spyOn(nightTex, 'dispose');
    const duskDispose = vi.spyOn(duskTex, 'dispose');
    rig.dispose();
    expect(nightDispose).toHaveBeenCalledTimes(1);
    expect(duskDispose).toHaveBeenCalledTimes(1);
  });

  it('setupLighting honors explicit initial mode: "dusk" option', () => {
    vi.spyOn(THREE.PMREMGenerator.prototype, 'fromScene').mockImplementation(
      () => ({ texture: new THREE.Texture() }) as ReturnType<THREE.PMREMGenerator['fromScene']>,
    );
    vi.spyOn(THREE.PMREMGenerator.prototype, 'dispose').mockImplementation(() => {});

    const fakeRenderer = {
      toneMapping: THREE.NoToneMapping,
      toneMappingExposure: 1,
      shadowMap: { enabled: false, autoUpdate: false, needsUpdate: false },
      capabilities: { isWebGL2: true },
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene();

    const rig = setupLighting(fakeRenderer, scene, { mode: 'dusk' });
    expect(rig.getMode()).toBe('dusk');
    expect(SHARED_NIGHT_UNIFORM.value).toBe(0.0);
    expect(rig.sun.color.getHex()).toBe(DUSK_SUN_COLOR);
    expect(rig.hemi.color.getHex()).toBe(DUSK_HEMI_SKY);
    expect(rig.fog.color.getHex()).toBe(DUSK_HAZE_COLOR);
    rig.dispose();
  });
});
