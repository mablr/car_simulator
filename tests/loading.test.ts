import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installAerialPerspective, resetAerialPerspective } from '../src/render/aerial';
import { installBounce, resetBounce } from '../src/render/bounce';
import { CLIMATE, Climate } from '../src/render/climate';
import { Early, seenFrom } from '../src/render/early';
import { barkMaterial, leafMaterial } from '../src/render/foliage';
import { scrap } from '../src/render/debris';
import { photo } from '../src/render/photo';
import { pick } from '../src/render/pick';
import { mirrorStreet } from '../src/render/reflections';
import { installSoftShadows, resetSoftShadows } from '../src/render/softShadows';
import { expose } from '../src/render/weathered';
import { stream } from '../src/random';
import { ObstacleSet } from '../src/physics/obstacles';
import { Post } from '../src/physics/post';
import { Wall } from '../src/physics/wall';
import { rouse, shadowKinds, takeLate } from '../src/render/late';
import { CAR_LAYER, SPARE_LAYER } from '../src/render/nearShadow';
import { Breakage } from '../src/world/breakage';
import { insideRing, ringBounds } from '../src/world/shapes';

// No canvas in node, and nothing here looks at the pictures
vi.mock('../src/render/texture', async (original) => ({ ...(await original<object>()), drawn: () => new THREE.Texture() }));

const include = (glsl: string): string => glsl.replace(/^[ \t]*#include +<([\w\d./]+)>/gm, (_, name: keyof typeof THREE.ShaderChunk) => include(THREE.ShaderChunk[name]));
function shaderOf(mat: THREE.Material) {
  const { uniforms, vertexShader, fragmentShader } = THREE.ShaderLib.standard;
  const shader = { uniforms: { ...uniforms }, vertexShader, fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
  mat.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  return { uniforms: shader.uniforms, vertex: include(shader.vertexShader), fragment: include(shader.fragmentShader) };
}
const keyOf = (mat: THREE.Material) => mat.customProgramCacheKey();
const plain = (glsl: string) => glsl.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

describe('pick', () => {
  it('names each one of the list by itself', () => {
    expect(pick('uA', 'i', 3)).toBe('( i == 0 ? uA[ 0 ] : i == 1 ? uA[ 1 ] : uA[ 2 ] )');
    expect(pick('uA', 'i', 2, (i) => i * 4 + 2)).toBe('( i == 0 ? uA[ 2 ] : uA[ 6 ] )');
    expect(pick('uA', 'i', 1)).toBe('( uA[ 0 ] )');
  });
});

describe('what every material on the map has in it', () => {
  afterEach(() => { resetSoftShadows(); resetBounce(); resetAerialPerspective(); });

  for (const light of [false, true]) it(`asks no list for something it only knows while drawing, ${light ? 'on phones' : 'on computers'}`, () => {
    installSoftShadows(light);
    installBounce(light);
    installAerialPerspective();
    const map = new THREE.Texture();
    map.userData.tile = [10, 12];
    const mat = mirrorStreet(photo(new THREE.MeshStandardMaterial({ map, roughnessMap: map }), 'asphalt'));
    expose(mat, { soaks: true, puddles: true, mirrors: true });
    const glsl = plain(shaderOf(mat).fragment);
    expect(glsl).toContain('uSunPlan[ 6 ]');
    // three.js's own lists are named in loops that it writes out
    const asked = [...glsl.matchAll(/\bu[A-Z]\w*\[\s*([^\]]+?)\s*\]/g)].filter(([, index]) => !/^\d+$/.test(index)).map(([all]) => all);
    expect(asked.filter((all) => !glsl.includes(`uniform vec4 ${all}`) && !glsl.includes(`uniform vec3 ${all}`) && !glsl.includes(`uniform float ${all}`))).toEqual([]);
  });

  it('works out shadows and reflected lamps at one spot each', () => {
    installSoftShadows(false);
    const mat = new THREE.MeshStandardMaterial();
    expose(mat, { soaks: true });
    const glsl = plain(shaderOf(mat).fragment);
    expect(glsl.match(/[^t] sunThrough\(/g)).toHaveLength(1);
    expect(glsl.match(/RE_Direct\( lamp,/g)).toHaveLength(1);
  });
});

describe('materials that differ by a number', () => {
  it('share a program whether they throw light back or not', () => {
    const paint = new THREE.MeshStandardMaterial(), road = new THREE.MeshStandardMaterial();
    expose(paint, { soaks: true, retro: 1 });
    expose(road, { soaks: true });
    expect(keyOf(paint)).toBe(keyOf(road));
    const [a, b] = [paint, road].map(shaderOf);
    expect(a.fragment).toBe(b.fragment);
    expect([a.uniforms.uRetro.value, b.uniforms.uRetro.value]).toEqual([1, 0]);
  });

  it('share it with their neighbours whatever part of a tree they are', () => {
    const [full, mid, light, felled] = (['full', 'mid', 'light', 'felled'] as const).map((part) => barkMaterial(part, new THREE.Texture()));
    expect(keyOf(mid)).toBe(keyOf(full));
    expect(keyOf(light)).toBe(keyOf(full));
    expect(keyOf(felled)).not.toBe(keyOf(full));
    const made = [full, mid, light].map(shaderOf);
    expect(made[1].vertex).toBe(made[0].vertex);
    expect(made[2].vertex).toBe(made[0].vertex);
    expect(made.map((m) => m.uniforms.uTreePart.value)).toEqual([0, 1, 2]);
  });

  it('share one for all leaves close by, and one for those that stand in great numbers', () => {
    const made = (['full', 'mid', 'felled', 'light', 'far', 'loose'] as const).map((part) => leafMaterial(part));
    const keys = made.map(keyOf), shaders = made.map(shaderOf);
    expect(new Set(keys.slice(0, 3)).size).toBe(1);
    expect(new Set(keys.slice(3)).size).toBe(1);
    expect(keys[3]).not.toBe(keys[0]);
    for (const group of [shaders.slice(0, 3), shaders.slice(3)]) {
      expect(new Set(group.map((m) => m.vertex)).size).toBe(1);
      expect(new Set(group.map((m) => m.fragment)).size).toBe(1);
      expect(new Set(group.map((m) => m.uniforms.uTreePart.value)).size).toBe(3);
    }
  });

  it('share it whatever they are pieces of', () => {
    const plastic = scrap(0.5), concrete = scrap(0.95, true);
    expect(keyOf(concrete)).toBe(keyOf(plastic));
    const [a, b] = [plastic, concrete].map(shaderOf);
    expect(b.fragment).toBe(a.fragment);
    expect([a.uniforms.uConcrete.value, b.uniforms.uConcrete.value]).toEqual([0, 1]);
    // What three.js goes by besides
    for (const k of ['side', 'vertexColors', 'flatShading', 'transparent', 'alphaTest'] as const) expect(concrete[k]).toBe(plastic[k]);
  });

  it('share the state of the card as well: all are moved towards the eye, most by nothing to speak of', () => {
    const road = new THREE.MeshStandardMaterial(), paint = new THREE.MeshStandardMaterial({ polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
    expose(road);
    expose(paint);
    expect(road.polygonOffset).toBe(true);
    // Zero would switch it off again
    expect(Math.fround(road.polygonOffsetFactor)).not.toBe(0);
    expect(Math.abs(road.polygonOffsetFactor)).toBeLessThan(1e-9);
    expect([paint.polygonOffsetFactor, paint.polygonOffsetUnits]).toEqual([-2, -8]);
  });
});

describe('the sky', () => {
  // As it is once the lamps of a town have been drawn on the map of its light
  beforeEach(() => { CLIMATE.uLampBox.value.set(0, 0, 0.01, 0.01); });
  afterEach(() => { CLIMATE.uLampBox.value.set(0, 0, 0, 0); });

  it('is not painted a second time because of the street lamps', () => {
    for (const moment of ['morning', 'golden', 'night'] as const) {
      const late = new Climate(moment, 'clear'), early = new Climate(moment, 'clear');
      early.lampsAhead();
      expect(early.update(1 / 60), moment).toBe(false);
      expect(early.changing).toBe(false);
      expect(late.update(1 / 60), moment).toBe(true);
      expect(early.light).toEqual(late.light);
    }
  });
});

describe('Early', () => {
  function stage(ready: () => boolean) {
    const did: string[] = [], programs = [{ isReady: () => ready() }, { isReady: () => true }];
    let target: unknown = null;
    const renderer = {
      info: { programs }, shadowMap: { autoUpdate: false, needsUpdate: true },
      compile: () => did.push(`compile ${target}`), render: () => did.push(`draw ${target} ${renderer.shadowMap.needsUpdate}`),
      getRenderTarget: () => target, setRenderTarget: (t: unknown) => { target = t; },
    };
    const early = new Early(renderer as unknown as THREE.WebGLRenderer, new THREE.Scene(), new THREE.Camera(), () => 'picture' as unknown as THREE.WebGLRenderTarget);
    return { did, early, renderer };
  }

  it('asks for the programs at once, and draws once when the last of them is there', () => {
    let there = false;
    const { did, early, renderer } = stage(() => there);
    expect(did).toEqual(['compile picture']);
    expect(early.look()).toBe(false);
    expect(did).toHaveLength(1);
    there = true;
    expect(early.look()).toBe(true);
    expect(early.look()).toBe(false);
    expect(did).toEqual(['compile picture', 'draw picture false']);
    // The shadows that were asked for are still to be drawn
    expect(renderer.shadowMap).toEqual({ autoUpdate: false, needsUpdate: true });
    expect(renderer.getRenderTarget()).toBe(null);
  });

  it('stands behind the car and looks along the road', () => {
    const eye = seenFrom({ x: 10, z: 20, heading: Math.PI / 2 }, 5), ahead = eye.getWorldDirection(new THREE.Vector3());
    expect(eye.position.x).toBeCloseTo(4);
    expect(eye.position.y).toBeCloseTo(7.2);
    expect(ahead.x).toBeGreaterThan(0.99);
  });
});

describe('ringBounds', () => {
  it('holds every spot that is inside', () => {
    const random = stream(5);
    for (let n = 0; n < 50; n++) {
      const ring = Array.from({ length: 12 }, () => random() * 100 - 50), [x0, z0, x1, z1] = ringBounds(ring);
      for (let k = 0; k < 50; k++) {
        const x = random() * 140 - 70, z = random() * 140 - 70;
        if (insideRing(ring, x, z)) expect(x >= x0 && x <= x1 && z >= z0 && z <= z1).toBe(true);
      }
    }
  });
});

describe('what breaks', () => {
  it('is drawn once before it does, each part of it, with the shaders and the layout it will have', () => {
    takeLate();
    const breakage = new Breakage(new ObstacleSet([]), true), iron = new THREE.MeshStandardMaterial(), skin = new THREE.MeshStandardMaterial();
    const pole = new THREE.CylinderGeometry(0.05, 0.05, 4, 6, 8).translate(0, 2, 0);
    breakage.post(new Post(0.05, 4, new THREE.Vector3(), 9000, 40), [{ geometry: pole, material: iron }], new THREE.Matrix4(), () => {});
    breakage.wall(new Wall([-2, 16], [2, 16], 0.34, [0, 0], 1.4, 4500), { skin }, () => {});
    const waiting = takeLate().children as THREE.Mesh[];
    const poles = waiting.filter((m) => m.material === iron) as THREE.InstancedMesh[], ruins = waiting.filter((m) => Array.isArray(m.material));
    // Like the many that stand, so they share their program
    expect(poles.length).toBeGreaterThan(0);
    expect(poles.every((m) => m.isInstancedMesh && m.count === 1 && m.instanceMatrix === poles[0].instanceMatrix)).toBe(true);
    expect([...poles[0].instanceMatrix.array]).toEqual(new THREE.Matrix4().elements);
    // Bent, it is looked for where it is then
    poles[0].geometry.attributes.position.setX(0, 50);
    poles[0].geometry.computeBoundingSphere();
    expect(poles[0].boundingSphere!.radius).toBeGreaterThan(20);
    // Nothing is left to the first time something is drawn with it
    expect(ruins.length).toBeGreaterThan(0);
    for (const { geometry } of ruins) expect(geometry.groups.map(({ count, materialIndex }) => [count, materialIndex])).toEqual([[3, 0], [3, 1], [3, 2], [3, 3]]);
    // And nothing with another layout, which would be a program of its own
    expect(waiting.length).toBe(poles.length + ruins.length);
  });
});

describe('rouse', () => {
  const shape = (count: number) => { const g = new THREE.BufferGeometry(); for (const k of ['position', 'normal']) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(count * 3), 3)); return g; };

  it('has something of every kind drawn once, though nothing has been thrown so far', () => {
    const root = new THREE.Group(), mat = new THREE.MeshStandardMaterial(), other = new THREE.MeshStandardMaterial();
    const thrown = new THREE.InstancedMesh(shape(9), mat, 50);
    thrown.count = 0;
    const cloud = new THREE.Mesh(new THREE.InstancedBufferGeometry().copy(shape(6) as THREE.InstancedBufferGeometry), other);
    cloud.geometry.instanceCount = 0;
    const loose = new THREE.Mesh(shape(30), [mat, other]);
    loose.geometry.setDrawRange(0, 0);
    loose.geometry.addGroup(0, 0, 0);
    loose.geometry.addGroup(0, 6, 1);
    loose.castShadow = true;
    root.add(thrown, cloud, loose);
    const state = () => [thrown.count, cloud.geometry.instanceCount, loose.geometry.drawRange.count, ...loose.geometry.groups.map((g) => g.count), ...root.children.map((o) => o.frustumCulled)];
    const before = state(), rest = rouse(root);
    expect(state()).toEqual([1, 1, 3, 3, 6, false, false, false]);
    rest();
    expect(state()).toEqual(before);
  });

  it('takes the smallest of each kind, and leaves the others out of sight where they are', () => {
    const root = new THREE.Group(), mat = new THREE.MeshStandardMaterial();
    const [big, small] = [300, 3].map((n) => new THREE.Mesh(shape(n), mat)), shadowed = new THREE.Mesh(shape(300), mat);
    shadowed.castShadow = true;
    root.add(big, small, shadowed);
    const rest = rouse(root);
    expect([big, small, shadowed].map((o) => o.frustumCulled)).toEqual([true, false, false]);
    rest();
    expect(small.frustumCulled).toBe(true);
  });
});

describe('shadowKinds', () => {
  it('has three.js look for the program of each kind of shadow there is, whatever was drawn before', () => {
    const state = (o: THREE.Object3D) => !(o instanceof THREE.InstancedMesh) ? 'single' : o.instanceColor ? 'dyed' : 'flock';
    for (const before of ['single', 'flock', 'dyed']) {
      const made = new Set<string>();
      let last = before;
      for (const o of shadowKinds().children as THREE.Mesh[]) {
        const now = state(o), { map, side } = o.material as THREE.MeshBasicMaterial;
        // As in WebGLRenderer.setProgram: other sides or another picture alone are not noticed
        if (now !== last) made.add(`${now} ${!!map} ${side}`);
        last = now;
      }
      expect(made.size, before).toBe(3 * 2 * 3);
    }
  });

  it('is seen by the sun only', () => {
    const eye = new THREE.Layers();
    eye.enable(CAR_LAYER);
    for (const o of shadowKinds().children) {
      expect(o.castShadow && !o.frustumCulled).toBe(true);
      expect(o.layers.test(eye)).toBe(false);
      expect(o.layers.isEnabled(SPARE_LAYER)).toBe(true);
    }
  });
});
