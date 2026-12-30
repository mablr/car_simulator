import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT, type Ground, type GroundSample } from '../src/physics/ground';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import type { CarModel } from '../src/render/carModel';
import { Grime, type Surroundings } from '../src/render/grime';

const DIRT: Ground = {
  sample(_x, _z, out = { height: 0, normal: new THREE.Vector3(), grip: 0, drag: 0, kind: 'dirt' } as GroundSample) {
    out.height = 0;
    out.normal.set(0, 1, 0);
    out.grip = 0.72;
    out.drag = 2.1;
    out.kind = 'dirt';
    out.kerb = undefined;
    return out;
  },
};
const material = () => new THREE.MeshStandardMaterial();
function model() {
  const root = new THREE.Group(), interior = new THREE.Group();
  const [paint, seat, rubber, pane] = [material(), material(), material(), new THREE.MeshPhysicalMaterial({ transparent: true })];
  const mesh = (m: THREE.Material) => new THREE.Mesh(new THREE.BufferGeometry(), m);
  interior.add(mesh(seat));
  root.add(mesh(paint), interior, mesh(rubber), mesh(pane));
  return { parts: { root, interior: { group: interior }, glazing: { panes: [{ outside: pane }] }, wheelMaterials: { rubber } } as unknown as CarModel, paint, seat, rubber, pane };
}
const weather = (more: Partial<Surroundings> = {}): Surroundings => ({ wet: 0, rain: 0, puddles: [0, 0, 0, 0], depth: 0, soil: (_x, _z, _k, out) => { out.colour.set(0.4, 0.3, 0.2); return out; }, ...more });
const drive: Controls = { throttle: 1, brake: 0, steer: 0.7, handbrake: 0 };

function run(grime: Grime, seconds: number, around: Surroundings, ground: Ground, controls = drive) {
  const car = new Vehicle(ALPINE_A110, ground);
  car.reset(0, 0, 0);
  car.velocity.z = 15;
  for (let i = 0; i < seconds * 60; i++) { car.step(controls, 1 / 60); grime.tick(1 / 60, car, around); }
  return car;
}
/** Mean of a channel, 0 dust, 1 mud, 2 water, wherever `at` holds */
function mean(g: Grime, channel: number, at: (x: number, y: number, z: number) => boolean = () => true) {
  const spot = (g as unknown as { spot: Float32Array }).spot;
  let sum = 0, n = 0;
  for (let k = 0; k < g.coat.length; k += 4) if (at(spot[k], spot[k + 1], spot[k + 2])) { sum += g.coat[k + channel]; n++; }
  return sum / n;
}

describe('dirt on the car', () => {
  it('stays off on a clean dry road, and dust gathers most at the tail', () => {
    const g = new Grime(model().parts, 48);
    run(g, 4, weather(), FLAT);
    expect(g.coat.every((v) => v === 0)).toBe(true);
    run(g, 10, weather(), DIRT);
    const tail = mean(g, 0, (_x, _y, z) => z < -2.1), front = mean(g, 0, (_x, _y, z) => z > 2.1);
    expect(tail).toBeGreaterThan(0.1);
    expect(tail).toBeGreaterThan(front * 3);
    expect(mean(g, 1)).toBe(0);
    expect(g.wheels[2].x).toBeGreaterThan(0.1);
  });

  it('is mud in the wet, low down rather than on the roof', () => {
    const g = new Grime(model().parts, 48);
    run(g, 8, weather({ wet: 1 }), DIRT);
    const low = mean(g, 1, (x, y) => Math.abs(x) > 0.94 && y < 0), roof = mean(g, 1, (_x, y) => y > 0.65);
    expect(low).toBeGreaterThan(0.08);
    expect(roof).toBeLessThan(low * 0.3);
  });

  it('is washed off by rain, and gone at once when it is cleaned', () => {
    const g = new Grime(model().parts, 48);
    run(g, 10, weather(), DIRT);
    const before = mean(g, 0);
    run(g, 30, weather({ wet: 1, rain: 1 }), FLAT, { ...drive, throttle: 0 });
    expect(mean(g, 0)).toBeLessThan(before * 0.5);
    expect(mean(g, 2, (_x, y) => y > 0.6)).toBeGreaterThan(0.6);
    g.clean();
    expect(g.coat.every((v) => v === 0)).toBe(true);
    expect(g.wheels.every((w) => w.lengthSq() === 0)).toBe(true);
  });

  it('covers paint, glass and wheels, and leaves the cockpit alone', () => {
    const { parts, paint, seat, rubber, pane } = model();
    const plain = seat.customProgramCacheKey();
    new Grime(parts, 16);
    expect(seat.customProgramCacheKey()).toBe(plain);
    for (const m of [paint, rubber, pane]) {
      const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
      m.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
      expect(shader.fragmentShader).toContain('grimeHides');
      expect(shader.uniforms).toHaveProperty('uGrimeMap');
    }
    expect(new Set([paint, rubber, pane].map((m) => m.customProgramCacheKey())).size).toBe(3);
  });
});
