import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { installNearShadow, NearShadow } from '../src/render/nearShadow';
import { photo, type PhotoOptions } from '../src/render/photo';
import { COST, QUALITIES } from '../src/render/quality';
import { mirrorStreet, STREET_RADIANCE } from '../src/render/reflections';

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
    installNearShadow();
    expect(THREE.ShaderChunk.lights_fragment_begin).toContain('nearEdge');
    expect(STREET_RADIANCE).toContain('uStreet');
    expect(compiled(mirrorStreet(new THREE.MeshPhysicalMaterial())).fragmentShader).toContain('samplerCube uStreet');
  });

  it('keep the fine shadow around the car, in whole steps', () => {
    const sun = new THREE.DirectionalLight();
    const direction = new THREE.Vector3(0.6, 0.64, -0.44).normalize();
    const near = new NearShadow(sun, direction, 240, 2048);
    const car = new THREE.Vector3(120, 3, -80);
    near.update(car);
    expect(near.light.target.position.distanceTo(car)).toBeLessThan(0.03);
    const before = near.light.target.position.clone();
    near.update(car.clone().add(new THREE.Vector3(0.002, 0, 0)));
    expect(near.light.target.position.distanceTo(before)).toBeLessThan(0.022);
    expect(near.light.intensity).toBe(0);
  });

  it('are left out on Low, which never costs more than High', () => {
    expect(Object.keys(COST)).toEqual(Object.keys(QUALITIES));
    expect(COST.low).toMatchObject({ fineSurroundings: false, reflections: 0 });
    for (const [part, low] of Object.entries(COST.low)) expect(Number(low), part).toBeLessThanOrEqual(Number(COST.high[part as keyof typeof COST.high]));
  });
});
