import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CAR_SPECS } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import { CarModel } from '../src/render/carModel';
import { loadCarKit } from '../src/render/car/kits';
import { carbonStuff, coachwork, type Finish, isPlainStuff, mixedStuff } from '../src/render/car/finish';
import { lampFrame, lampOptics, type LampKind } from '../src/render/car/lamps';
import { bakeShade } from '../src/render/car/occlusion';
import { smoothNormals } from '../src/render/surface';

/** What the graphics card would get */
function written(mat: THREE.Material) {
  const { vertexShader, fragmentShader } = THREE.ShaderLib.physical;
  const shader = { vertexShader, fragmentShader, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
  mat.onBeforeCompile(shader, undefined as unknown as THREE.WebGLRenderer);
  return shader;
}
const physical = () => new THREE.MeshPhysicalMaterial({ clearcoat: 1 });

describe('the stuff cars are made of', () => {
  const finishes: Record<string, Finish> = {
    metallic: { paint: { flakes: 0.6 }, plain: false }, solid: { paint: {}, plain: false }, phone: { paint: { flakes: 0.6 }, plain: true },
    glass: { glass: true }, disc: { turned: true, arch: 0.3 }, tyre: { tyre: 0.33, mirrors: false, plain: false }, mixed: { mixed: true },
  };

  it.each(Object.entries(finishes))('puts all its parts into the shader: %s', (name, finish) => {
    const { fragmentShader: f, vertexShader: v } = written(coachwork(physical(), finish));
    for (const part of ['vec3 coachT', 'vec3 coachFace', 'float coachGrain', 'if ( vCoachShade > 0.004 )', 'envMapIntensity * 2.0']) expect(f).toContain(part);
    expect(v).toContain('vCoachShade = aShade');
    // Neither sky nor street is brightened twice
    expect(f).not.toContain('* 1.3');
    expect(f.includes('coachGlint( halfDir )')).toBe(name === 'metallic');
    expect(f.includes('vec2 dimples')).toBe(true);
    expect(f.includes('uniform sampler2D uNoise')).toBe(name === 'metallic' || name === 'solid' || name === 'tyre');
    expect(f.includes('roughnessFactor = vFinish.x')).toBe(name === 'mixed');
    // The weather hangs its own lamps onto this line
    expect(f).toContain('#include <lights_physical_pars_fragment>');
  });

  it('weaves carbon with two ways for its highlights', () => {
    expect(written(carbonStuff()).fragmentShader.match(/D_GGX_Anisotropic\( alphaT, alpha, dotNH/g)).toHaveLength(2);
  });

  it.each<LampKind>([{ kind: 'projector' }, { kind: 'bulb' }, { kind: 'prisms' }, { kind: 'diodes', pitch: 0.008 }, { kind: 'tubes', lines: [[[0, 0], [1, 0], [1, 1]]] }])('looks into a lamp: $kind', (look) => {
    const { fragmentShader: f, vertexShader: v } = written(lampOptics(physical(), look, -1, false));
    expect(f).toContain('totalEmissiveRadiance = glow');
    expect(v).toContain('vLamp = aLamp');
    expect(lampFrame(new THREE.BoxGeometry(1, 1, 1), [0, 0, 0], 0.5).attributes.aLamp.getW(0)).toBe(0.5);
  });

  it('only joins what is nothing but a colour', () => {
    expect(isPlainStuff(new THREE.MeshStandardMaterial())).toBe(true);
    expect(isPlainStuff(coachwork(physical(), { paint: {} }))).toBe(false);
    expect(isPlainStuff(new THREE.MeshStandardMaterial({ emissive: 0xff0000 }))).toBe(false);
    expect(isPlainStuff(new THREE.MeshStandardMaterial({ map: new THREE.Texture() }))).toBe(false);
    expect(isPlainStuff(mixedStuff())).toBe(false);
  });
});

describe('the shapes under it', () => {
  it('are darker under a roof than on top of it', () => {
    const roof = new THREE.BoxGeometry(1, 0.05, 1, 8, 1, 8).translate(0, 0.4, 0), floor = new THREE.PlaneGeometry(1, 1, 8, 8).rotateX(-Math.PI / 2).translate(0, 0.1, 0);
    bakeShade([roof, floor], [], 0.03, 20);
    const at = (g: THREE.BufferGeometry, x: number, y: number, z: number) => {
      const { position, normal, aShade } = g.attributes;
      for (let i = 0; i < position.count; i++) if (Math.hypot(position.getX(i) - x, position.getY(i) - y, position.getZ(i) - z) < 1e-6 && normal.getY(i) > 0.5) return aShade.getX(i);
      return NaN;
    };
    expect(at(roof, 0, 0.425, 0)).toBe(0);
    expect(at(floor, 0, 0.1, 0)).toBeGreaterThan(0.45);
  });

  it('keep their edges when their normals are evened out', () => {
    const box = new THREE.BoxGeometry(1, 1, 1, 3, 3, 3), before = box.attributes.normal.array.slice();
    smoothNormals(box);
    box.attributes.normal.array.forEach((n, i) => expect(n).toBeCloseTo(before[i], 6));
  });

  it('have no holes in their numbers, and few pieces', async () => {
    await loadCarKit('rb19');
    const model = new CarModel(new Vehicle(CAR_SPECS.rb19, FLAT), { remote: true });
    let pieces = 0, shaded = 0;
    model.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      pieces++;
      const { attributes } = o.geometry as THREE.BufferGeometry;
      for (const [name, { array }] of Object.entries(attributes) as [string, THREE.BufferAttribute][]) expect(array.every(Number.isFinite), `${o.material.type} ${name}`).toBe(true);
      if (o.material.vertexColors) expect(attributes.aFinish && attributes.color).toBeTruthy();
      if (!attributes.aShade) return;
      let most = 0;
      for (const shade of attributes.aShade.array) most = Math.max(most, shade);
      expect(most).toBeLessThan(0.95);
      if (most > 0.5) shaded++;
    });
    expect(shaded).toBeGreaterThan(3);
    expect(pieces).toBeLessThan(45);
    model.dispose();
  });
});
