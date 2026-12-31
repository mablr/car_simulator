import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { photo, type PhotoOptions } from '../src/render/photo';
import { COST, QUALITIES } from '../src/render/quality';
import { mirrorStreet, STREET_RADIANCE, STREET_UNIFORMS, StreetMirror } from '../src/render/reflections';
import { installSoftShadows } from '../src/render/softShadows';
import { expose } from '../src/render/weathered';

// @ts-expect-error node types are not installed; tests run in node
const { existsSync, readFileSync, statSync } = await import('node:fs');
const file = (path: string) => new URL(`../${path}`, import.meta.url);

/** What three.js would be given to compile */
function compiled(mat: THREE.Material) {
  const lib = THREE.ShaderLib.physical;
  const shader = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
  mat.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  return shader;
}
const wall = () => {
  const map = new THREE.Texture();
  map.userData.tile = [10, 12];
  return new THREE.MeshStandardMaterial({ map, roughnessMap: map });
};

/** Count active fragment texture samplers under High settings (envMap + dfgLUT + the one sheet of shadow maps + built-ins + active custom GLSL samplers). */
function countActiveFragmentSamplers(mat: THREE.MeshStandardMaterial) {
  const builtinProps = [
    'map', 'normalMap', 'bumpMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap',
    'alphaMap', 'lightMap', 'displacementMap', 'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap',
  ] as const;
  const builtin = builtinProps.filter((prop) => Boolean((mat as unknown as Record<string, unknown>)[prop]));
  const shader = compiled(mat);
  const defines = new Set<string>();
  const stack = [true];
  const custom = new Set<string>();
  for (const raw of shader.fragmentShader.split('\n')) {
    const line = raw.trim();
    const def = line.match(/^#define\s+(\w+)/);
    if (def && stack.every(Boolean)) { defines.add(def[1]); continue; }
    const ifdef = line.match(/^#ifdef\s+(\w+)/);
    if (ifdef) { stack.push(defines.has(ifdef[1])); continue; }
    const ifndef = line.match(/^#ifndef\s+(\w+)/);
    if (ifndef) { stack.push(!defines.has(ifndef[1])); continue; }
    const ifexpr = line.match(/^#if\s+(.+)/);
    if (ifexpr) {
      const expr = ifexpr[1].replace(/defined\s*\(\s*(\w+)\s*\)/g, (_, n) => (defines.has(n) ? '1' : '0'));
      let val = true;
      try { val = Boolean(Function(`return (${expr})`)()); } catch { /* leave true for unknown built-in macros */ }
      stack.push(val);
      continue;
    }
    if (/^#else\b/.test(line)) { stack[stack.length - 1] = !stack[stack.length - 1]; continue; }
    if (/^#endif\b/.test(line)) { if (stack.length > 1) stack.pop(); continue; }
    if (!stack.every(Boolean)) continue;
    const m = line.match(/uniform\s+(?:lowp\s+|mediump\s+|highp\s+)?sampler(?:2D|Cube|2DArray|3D)\s+([^;]+);/);
    if (m) {
      for (const part of m[1].split(',')) {
        const name = part.trim().split(/[\s[]/)[0];
        if (name) custom.add(name);
      }
    }
  }
  return {
    shader,
    builtin,
    custom: [...custom],
    // PBR envMap + dfgLUT (2) + the sheet of all shadow maps (1)
    total: builtin.length + 2 + 1 + custom.size,
  };
}

describe('photographed surfaces', () => {
  const kinds: [string, PhotoOptions][] = [
    ['road', { replace: true, loose: true, ground: true, road: true }],
    ['front', { bay: [2.6, 3.15] }],
    ['roof', { replace: true }],
    ['old wall', { bay: [2.7, 2.8], wall: true, loose: true }],
    ['meadow', { loose: true, ground: true, shade: 'litter' }],
  ];
  it.each(kinds)('fit into the shader of a %s', (_, options) => {
    const { fragmentShader, vertexShader, uniforms } = compiled(photo(wall(), 'stone', options));
    for (const part of ['shotColour', 'photoNr.b', 'slope', 'uCarShade']) expect(fragmentShader).toContain(part);
    expect(vertexShader).toContain('vPhotoAt =');
    expect(uniforms).toHaveProperty('uPhoto');
    // Running edges backwards is undefined, and showed as black blotches
    for (const [, a, b] of fragmentShader.matchAll(/smoothstep\( (-?[\d.]+), (-?[\d.]+),/g)) expect(Number(a)).toBeLessThan(Number(b));
  });

  it('are different programs when they differ', () => {
    const keys = kinds.map(([, o]) => photo(wall(), 'stone', o).customProgramCacheKey());
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('stay strictly under the WebGL2 16-unit fragment sampler limit on High settings', () => {
    const makeTex = () => {
      const t = new THREE.Texture();
      t.userData.tile = [9, 9];
      return t;
    };
    const cases: [string, THREE.MeshStandardMaterial][] = [
      [
        'field (Spa/village terrain)',
        (() => {
          const mat = photo(new THREE.MeshStandardMaterial({ map: makeTex(), vertexColors: true }), 'meadow', { loose: true, ground: true, colour: 0.65, relief: 1.12, shade: 'litter' });
          expose(mat, { soaks: true, puddles: true, soft: 'grown', mirrors: false });
          return mat;
        })(),
      ],
      [
        'dirt (Portugal rally)',
        (() => {
          const mat = photo(new THREE.MeshStandardMaterial({ map: makeTex(), bumpMap: makeTex(), roughnessMap: makeTex() }), 'earth', { loose: true, ground: true, colour: 1.15, relief: 1.38 });
          expose(mat, { soaks: true, puddles: true, soft: 'bare', mirrors: false });
          return mat;
        })(),
      ],
      [
        'haussmann/plaza (facade + normal + roughness + mirrors)',
        (() => {
          const mat = photo(new THREE.MeshStandardMaterial({ map: makeTex(), normalMap: makeTex(), roughnessMap: makeTex() }), 'stone', { bay: [2.6, 3.15], colour: 0.7, relief: 0.7 });
          expose(mat, { soaks: true, puddles: true, mirrors: true });
          return mat;
        })(),
      ],
      [
        'front (rooms + relief + railings + mirrors)',
        (() => {
          const mat = new THREE.MeshStandardMaterial({ map: makeTex(), roughnessMap: makeTex(), normalMap: makeTex() });
          mat.normalMap!.userData.height = true;
          photo(mat, 'stone', { bay: [2.6, 3.15], front: { hole: [0.6, 0.32, 2.57], rail: [0.68, 0.32, 1.17], rings: true, drips: true, flakes: 1 }, relief: 0.8 });
          expose(mat, { soaks: true, puddles: true, mirrors: true });
          return mat;
        })(),
      ],
      [
        'asphalt (road + mirrors)',
        (() => {
          const mat = photo(new THREE.MeshStandardMaterial({ map: makeTex() }), 'asphalt', { replace: true, loose: true, ground: true, road: true });
          expose(mat, { soaks: true, puddles: true, mirrors: true });
          return mat;
        })(),
      ],
    ];
    for (const [label, mat] of cases) {
      const { shader, total, builtin, custom } = countActiveFragmentSamplers(mat);
      expect(shader.fragmentShader, `${label}: no uPhotoDips`).not.toContain('uPhotoDips');
      expect(shader.fragmentShader, `${label}: no uPhotoDice`).not.toContain('uPhotoDice');
      expect(shader.uniforms, `${label}: no uPhotoDips uniform`).not.toHaveProperty('uPhotoDips');
      expect(shader.uniforms, `${label}: no uPhotoDice uniform`).not.toHaveProperty('uPhotoDice');
      expect(total, `${label} (${builtin.join(',')} + ${custom.join(',')})`).toBeLessThanOrEqual(15);
    }
  });

  // A map only fetches the ones it shows
  it('are all there in both sizes, and light', () => {
    const names = readFileSync(file('src/render/photo.ts'), 'utf8').match(/type Photo =([^;]+)/)![1].match(/[\w-]+/g)!;
    for (const size of new Set(Object.values(COST).map((c) => c.photos))) {
      let bytes = 0;
      for (const name of names) for (const ext of ['', '.nr']) {
        const at = file(`public/textures/${size}/${name}${ext}.avif`);
        expect(existsSync(at), `${size}/${name}${ext}`).toBe(true);
        expect(statSync(at).size, `${size}/${name}${ext}`).toBeLessThan(size > 512 ? 190e3 : 60e3);
        bytes += statSync(at).size;
      }
      expect(bytes).toBeLessThan(size > 512 ? 6e6 : 1.6e6);
    }
  });
});

describe('shadows and reflections', () => {
  it('find their place in three.js', () => {
    installSoftShadows();
    expect(THREE.ShaderChunk.lights_fragment_begin).toContain('sunLight( sunAt, sunFace )');
    expect(STREET_RADIANCE).toContain('uStreet');
    expect(compiled(mirrorStreet(new THREE.MeshPhysicalMaterial())).fragmentShader).toContain('samplerCube uStreet');
  });

  it('are drawn again for a parked car once the light has changed or the graphics chip has lost them', () => {
    let drawn = 0, now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000));
    const renderer = { coordinateSystem: THREE.WebGLCoordinateSystem, shadowMap: {}, setRenderTarget() {}, clear() {}, render() { drawn++; } } as unknown as THREE.WebGLRenderer;
    const mirror = new StreetMirror(renderer, new THREE.Scene(), 64), sky = Object.assign(new THREE.Object3D(), { material: { uniforms: {} } as THREE.ShaderMaterial });
    const at = new THREE.Vector3(3, 0, 4), rest = () => { drawn = 0; for (let i = 0; i < 80; i++) mirror.update(at, [], sky); return drawn; };
    expect(rest()).toBe(6);
    expect(rest()).toBe(0);
    mirror.renew();
    expect(rest()).toBeGreaterThan(4);
    expect(STREET_UNIFORMS.uStreetOn.value).toBe(1);
    mirror.forget();
    expect(STREET_UNIFORMS.uStreetOn.value).toBe(0);
    mirror.update(at, [], sky);
    expect(STREET_UNIFORMS.uStreetOn.value).toBe(0);
    expect(rest()).toBe(5);
    expect(STREET_UNIFORMS.uStreetOn.value).toBe(1);
    STREET_UNIFORMS.uStreetOn.value = 0;
    clock.mockRestore();
  });

  it('are left out on Low, which never costs more than High', () => {
    expect(Object.keys(COST)).toEqual(Object.keys(QUALITIES));
    expect(COST.low).toMatchObject({ fineSurroundings: false, reflections: 0 });
    for (const [part, low] of Object.entries(COST.low)) expect(Number(low), part).toBeLessThanOrEqual(Number(COST.high[part as keyof typeof COST.high]));
  });
});

it('leaves the street in the paint alone in the first pictures of a crash, but not for as long as one scrapes along a wall', () => {
  let now = 1000, drawn = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const renderer = { coordinateSystem: THREE.WebGLCoordinateSystem, shadowMap: { autoUpdate: false, needsUpdate: false }, toneMappingExposure: 1, setRenderTarget() {}, clear() {}, render: () => { drawn++; } };
    const mirror = new StreetMirror(renderer as unknown as THREE.WebGLRenderer, new THREE.Scene(), 64);
    const sky = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial({ uniforms: { showSunDisc: { value: 1 } } })), at = new THREE.Vector3();
    /** How many sides are drawn in so many pictures at 90 km/h */
    const drive = (pictures: number, hit = false) => {
      const before = drawn;
      for (let i = 0; i < pictures; i++) { now += 1000 / 60; at.x += 0.42; if (hit) mirror.rest(); mirror.update(at, [], sky); }
      return drawn - before;
    };
    drive(60);
    const usual = drive(60);
    expect(usual).toBeGreaterThan(5);
    while (!drive(1));
    mirror.rest();
    expect(drive(5)).toBe(0);
    expect(drive(60)).toBeGreaterThan(usual / 2);
    expect(drive(60, true)).toBeGreaterThan(1);
  } finally { clock.mockRestore(); }
});
