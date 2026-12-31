import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ALPINE_A110, RED_BULL_RB19 } from '../src/physics/carSpec';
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
    // Then the shader has nothing to work out
    const on = (g as unknown as { uniforms: { uGrimeOn: { value: number } } }).uniforms.uGrimeOn;
    expect(on.value).toBe(0);
    run(g, 10, weather(), DIRT);
    expect(on.value).toBe(1);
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

  it('is worn off the tread by the road, little by little rolling and soon sliding, while the wall of the tyre stays dirty', () => {
    const g = new Grime(model().parts, 16), car = new Vehicle(RED_BULL_RB19, DIRT), idle = { ...drive, throttle: 0, steer: 0 }, dry = weather();
    const go = (metres: number, slide: number) => {
      for (let m = 0; m < metres; m += 0.5) {
        for (const w of car.wheels) { w.onGround = true; w.load = w.sprungLoad; w.tire.slideSpeed = slide; w.groundKind = kind; w.surface = kind; }
        car.velocity.set(0, 0, 30);
        g.tick(1 / 60, car, dry);
      }
    };
    let kind: 'dirt' | 'asphalt' = 'dirt';
    car.reset(0, 0, 0);
    car.step(idle, 1 / 60);
    go(80, 1);
    const [tread, wall] = [g.treads[2], g.wheels[2]];
    expect(tread.x).toBeGreaterThan(0.85);
    const before = wall.x;
    kind = 'asphalt';
    go(100, 0);
    const soon = tread.x;
    expect(soon).toBeGreaterThan(0.55);
    // The shoulders touch the road less
    expect(tread.z).toBeGreaterThan(soon);
    go(1000, 0);
    expect(tread.x).toBeLessThan(0.06);
    expect(wall.x).toBeGreaterThan(before * 0.4);
    // Sliding for less than a second does as much as a kilometre
    tread.set(0.9, 0, 0.9, 0);
    go(25, 60);
    expect(tread.x).toBeLessThan(0.1);
    go(40, 60);
    expect(tread.lengthSq()).toBeLessThan(0.05);
  });

  it('is sent to the graphics card only while it changes', () => {
    const g = new Grime(model().parts, 48);
    const { map } = g as unknown as { map: THREE.DataTexture };
    run(g, 4, weather(), DIRT);
    expect(map.version).toBeGreaterThan(20);
    run(g, 20, weather(), FLAT);
    const before = map.version;
    run(g, 10, weather(), FLAT);
    expect(map.version).toBe(before);
    expect(mean(g, 0)).toBeGreaterThan(0.01);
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

  it('takes a splash wherever one reaches, and looks at nothing else', () => {
    const grime = new Grime(model().parts, 64), { coat, spot } = grime as unknown as { coat: Float32Array; spot: Float32Array }, other = new Float32Array(coat.length);
    let n = 1;
    const luck = () => (n = (n * 48271) % 2147483647) / 2147483647;
    for (let k = 0; k < 300; k++) {
      const x = 2.4 * luck() - 1.2, y = 1.8 * luck() - 0.9, z = 5 * luck() - 2.5, wide = 0.03 + 0.5 * luck() ** 2, mud = k % 3 ? luck() : 0, drawn = k % 2 ? 1 + 2 * luck() : 1;
      grime.splash(x, y, z, wide, mud, drawn);
      for (let i = 0; i < other.length; i += 4) {
        const d = ((spot[i] - x) ** 2 + (spot[i + 1] - y) ** 2 + ((spot[i + 2] - z) / drawn) ** 2) / wide ** 2;
        if (d >= 1) continue;
        const share = (1 - d) ** 2;
        if (mud > 0) { other[i + 1] = Math.min(1, other[i + 1] + share * mud); other[i + 3] = Math.max(other[i + 3], Math.min(1, share * 2)); }
        else { other[i + 2] = Math.min(1, other[i + 2] + share); other[i] *= 1 - 0.4 * share; other[i + 1] *= 1 - 0.12 * share; }
      }
    }
    expect(other.reduce((a, b) => a + b, 0)).toBeGreaterThan(20);
    coat.forEach((c, i) => { if (Math.abs(c - other[i]) > 1e-5) expect(c, `spot ${i}`).toBeCloseTo(other[i], 5); });
  });
});
