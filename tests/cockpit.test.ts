import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import type { Cabin } from '../src/render/cabin';
import type { Daylight } from '../src/render/climate';
import { Cockpit } from '../src/render/cockpit';
import { SIDES } from '../src/render/cabinShade';
import { stream } from '../src/random';
import { loadCarKit } from '../src/render/car/kits';
import { CarModel } from '../src/render/carModel';
import { Head, Swing } from '../src/render/head';
import { Mirrors } from '../src/render/mirrors';
import { bladeAt, pivots, Runnels, sweptBy } from '../src/render/wipers';

beforeAll(async () => {
  await Promise.all([loadCarKit('quattro'), loadCarKit('rb19')]);
  // A pen that draws nothing: only shapes count here
  const context: object = new Proxy({}, { get: (_, name) => (name === 'createImageData' || name === 'getImageData' ? (w: number, h: number, a = w, b = h) => ({ width: a, height: b, data: new Uint8ClampedArray((name === 'getImageData' ? a * b : w * h) * 4) }) : name === 'measureText' ? () => ({ width: 10 }) : () => context), set: () => true });
  vi.stubGlobal('document', { createElement: () => ({ width: 1, height: 1, getContext: () => context }) });
});
afterAll(() => vi.unstubAllGlobals());

/** Draws nothing, and says what it was asked for */
const idle = (more: object = {}) => {
  let target: unknown = null;
  return { compile() {}, render() {}, clear() {}, getRenderTarget: () => target, setRenderTarget: (t: unknown) => { target = t; }, shadowMap: {}, toneMappingExposure: 1, coordinateSystem: THREE.WebGLCoordinateSystem, ...more } as unknown as THREE.WebGLRenderer;
};

const built = new Map<CarId, { model: CarModel; cabin: Cabin }>();
function cabinOf(id: CarId) {
  let it = built.get(id);
  if (!it) {
    const model = new CarModel(new Vehicle(CAR_SPECS[id], FLAT, new ObstacleSet([])));
    built.set(id, (it = { model, cabin: model.interior.group.userData.cabin as Cabin }));
  }
  return it;
}
/** The same as `cabinThrough` in the shader, with sharp edges */
function through(panes: number[], p: THREE.Vector3, d: THREE.Vector3) {
  const at = (k: number, v: THREE.Vector3, w: number) => panes[k] * v.x + panes[k + 1] * v.y + panes[k + 2] * v.z + panes[k + 3] * w;
  for (let k = 0; k < panes.length; k += (1 + SIDES) * 4) {
    const towards = at(k, d, 0), t = -at(k, p, 1) / towards;
    if (towards < 0.02 || t < 0) continue;
    const q = p.clone().addScaledVector(d, t);
    if (Array.from({ length: SIDES }, (_, i) => at(k + (i + 1) * 4, q, 1)).every((v) => v > 0)) return k / ((1 + SIDES) * 4);
  }
  return -1;
}

describe('light in the cabin', () => {
  it.each(['a110', 'quattro'] as const)('knows the windows of the %s', (id) => {
    const { panes } = cabinOf(id).cabin;
    expect(panes).toHaveLength(4 * (1 + SIDES) * 4);
    const eye = new THREE.Vector3(0.36, 1.08, -0.1);
    const look = (x: number, y: number, z: number) => through(panes, eye, new THREE.Vector3(x, y, z).normalize());
    expect(look(0, 0.02, 1)).toBe(0);
    expect(look(-0.25, 0.02, -1)).toBe(1);
    expect(look(1, 0, 0.1)).toBe(2);
    expect(look(-1, 0, 0.1)).toBe(3);
    // The roof, and the door below the window
    expect(look(0, 1, 0)).toBe(-1);
    expect(look(0.3, -1, 0.2)).toBe(-1);
  });

  it.each(['a110', 'quattro', 'rb19'] as const)('leaves the foot well of the %s darker than what lies under the windscreen', (id) => {
    const { model, cabin } = cabinOf(id);
    let [low, lows, high, highs] = [0, 0, 0, 0];
    model.interior.group.updateMatrixWorld(true);
    const to = new THREE.Matrix4().copy(model.interior.group.matrixWorld).invert(), p = new THREE.Vector3();
    model.interior.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      const open = mesh.geometry?.attributes.aOpen;
      if (!open) return;
      expect(open.count).toBe(mesh.geometry.attributes.position.count);
      for (let i = 0; i < open.count; i++) {
        p.fromBufferAttribute(mesh.geometry.attributes.position, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(to);
        if (id === 'rb19' ? p.y < 0.4 && Math.abs(p.x) < 0.16 && p.z > -0.3 && p.z < 0.3 : p.y < 0.45 && p.z > 0.3) { low += open.getW(i); lows++; }
        if (p.y > (id === 'rb19' ? 0.62 : 0.88) && p.z > 0.5 && p.y < 1) { high += open.getW(i); highs++; }
      }
    });
    if (lows) expect(low / lows).toBeLessThan((0.6 * high) / highs);
    expect(high / highs).toBeGreaterThan(0.1);
    expect(cabin.open).toBeGreaterThan(0.02);
    expect(cabin.open).toBeLessThan(0.9);
  });
});

describe('mirrors', () => {
  it.each(['a110', 'quattro', 'rb19'] as const)('of the %s are set for whoever drives it', (id) => {
    const { model } = cabinOf(id), { group } = model.interior;
    const eye = new THREE.PerspectiveCamera(), scene = new THREE.Scene().add(model.root);
    scene.updateMatrixWorld(true);
    const seat = new THREE.Vector3(...model.eye).applyMatrix4(group.matrixWorld);
    // Without a second look at the world, so nothing is drawn here
    const mirrors = new Mirrors({} as THREE.WebGLRenderer, model.root, group, model.eye, id !== 'rb19', new THREE.Texture(), false);
    const glass: THREE.Mesh[] = [];
    group.traverse((o) => { if ((o as THREE.Mesh).geometry?.attributes.aOut) glass.push(o as THREE.Mesh); });
    expect(glass).toHaveLength(id === 'rb19' ? 1 : 2);
    mirrors.update(scene, eye, true, true);
    for (const mesh of glass) {
      const { position, normal, aOut } = mesh.geometry.attributes, turn = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
      expect(mesh.visible).toBe(true);
      expect((mesh.material as THREE.Material).name).toBe('Mirror');
      for (let i = 0; i < position.count; i++) {
        const at = new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        const face = new THREE.Vector3().fromBufferAttribute(normal, i).add(new THREE.Vector3().fromBufferAttribute(aOut, i)).applyMatrix3(turn).normalize();
        const way = at.clone().sub(seat).normalize().reflect(face);
        expect(way.z).toBeLessThan(-0.85);
        expect(Math.abs(way.y)).toBeLessThan(0.25);
        // Those on the doors look outwards, past the car
        if (Math.abs(at.x) > 0.3) expect(way.x * Math.sign(at.x)).toBeGreaterThan(-0.02);
      }
    }
    mirrors.update(scene, eye, false, true);
    expect(glass.some((m) => (m.material as THREE.Material).name === 'Mirror')).toBe(false);
    mirrors.dispose();
  });
});

describe('water behind the car', () => {
  it('shows in the mirrors, and lies ready for the road ahead again afterwards', () => {
    const { model } = cabinOf('a110'), scene = new THREE.Scene().add(model.root);
    const eye = new THREE.PerspectiveCamera(62, 16 / 9, 0.1, 1000);
    scene.updateMatrixWorld(true);
    eye.position.set(...model.eye).applyMatrix4(model.interior.group.matrixWorld);
    eye.lookAt(eye.position.x, eye.position.y, eye.position.z + 9);
    const mesh = new THREE.Object3D(), spray = new THREE.Object3D(), asked: THREE.Camera[] = [];
    const seen: boolean[][] = [];
    const water = { mesh, view(camera: THREE.PerspectiveCamera) {
      asked.push(camera);
      // Where it looks from has to be right, and that is behind the glass and backwards
      if (camera !== eye) {
        expect(camera.position.distanceTo(eye.position)).toBeLessThan(1.5);
        expect(camera.getWorldDirection(new THREE.Vector3()).z).toBeLessThan(-0.9);
      }
      mesh.visible = camera !== eye;
    } };
    const mirrors = new Mirrors(idle({ render: () => seen.push([mesh.visible, spray.visible]) }), model.root, model.interior.group, model.eye, true, new THREE.Texture(), true);
    mirrors.update(scene, eye, true, true, [mesh, spray], water);
    expect(seen).toEqual([[true, false]]);
    expect(asked).toHaveLength(2);
    expect(asked[1]).toBe(eye);
    expect([mesh.visible, spray.visible]).toEqual([true, true]);
    mirrors.dispose();
  });
});

describe('taking the seat', () => {
  it('draws the cabin first and leaves out what lies below the windows, until one gets out', () => {
    const { model } = cabinOf('a110');
    const cockpit = new Cockpit(idle(), new Vehicle(CAR_SPECS.a110, FLAT, new ObstacleSet([])), model, new THREE.DirectionalLight(), { reflections: 0, fineSurroundings: true, nearShadow: 512 });
    const light = { sun: new THREE.Color(1, 1, 1), power: 9, toLight: new THREE.Vector3(0.6, 0.64, 0.48) } as Daylight;
    const camera = new THREE.PerspectiveCamera();
    const layers = () => { const list: number[] = []; model.body.traverse((o) => list.push(o.layers.mask)); return list; };
    const before = layers();
    cockpit.update(1 / 60, 0, true, light, camera);
    const during = layers();
    expect(during.filter((l, i) => l !== before[i]).length).toBeGreaterThan(3);
    // What casts a shadow still has to
    let i = 0;
    model.body.traverse((o) => { if (o.castShadow) expect(during[i]).toBe(before[i]); i++; });
    expect(model.interior.frame.renderOrder).toBeLessThan(0);
    cockpit.update(1 / 60, 0, false, light, camera);
    expect(layers()).toEqual(before);
    expect(model.interior.frame.renderOrder).toBe(0);
  });
});

describe('the head of the driver', () => {
  it('swings the same however long the steps are', () => {
    const [a, b] = [new Swing(1.7, 0.6), new Swing(1.7, 0.6)];
    for (let i = 0; i < 60; i++) a.step(1, 1 / 60);
    for (let i = 0; i < 10; i++) b.step(1, 0.1);
    expect(a.at).toBeCloseTo(b.at, 6);
  });

  it('is at rest from the first moment in a car that stands still', () => {
    const car = new Vehicle(CAR_SPECS.a110, FLAT, new ObstacleSet([]));
    const head = new Head();
    car.drivetrain.engine.omega = 0;
    car.acceleration.set(0, 9.81, 0);
    for (let i = 0; i < 60; i++) { head.update(car, 1 / 60, false); expect(Math.abs(head.y)).toBeLessThan(1e-5); }
  });

  it('gives way to the brakes, stays within reach, and comes back', () => {
    const car = new Vehicle(CAR_SPECS.a110, FLAT, new ObstacleSet([]));
    const head = new Head();
    car.drivetrain.engine.omega = 0;
    car.acceleration.set(0, 9.81, -10);
    let most = 0;
    for (let i = 0; i < 240; i++) { head.update(car, 1 / 60, false); most = Math.max(most, head.z); }
    expect(head.z).toBeGreaterThan(0.015);
    expect(most).toBeLessThan(0.07);
    car.acceleration.set(0, 9.81, 0);
    for (let i = 0; i < 240; i++) head.update(car, 1 / 60, false);
    expect(Math.abs(head.z)).toBeLessThan(0.0005);
    head.moves = false;
    car.acceleration.set(9, 30, 5);
    head.update(car, 1 / 60, false);
    expect([head.x, head.y, head.z, head.nod, head.lean]).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('water on the windscreen', () => {
  it('lies on the visor in front of everything else, for whoever has no roof', () => {
    const { model } = cabinOf('rb19');
    const cockpit = new Cockpit(idle(), new Vehicle(CAR_SPECS.rb19, FLAT, new ObstacleSet([])), model, new THREE.DirectionalLight(), { reflections: 0, fineSurroundings: true, nearShadow: 512 });
    const light = { sun: new THREE.Color(1, 1, 1), power: 9, toLight: new THREE.Vector3(0.6, 0.64, 0.48) } as Daylight;
    cockpit.update(1 / 60, 1, true, light, new THREE.PerspectiveCamera());
    expect(cockpit.screen.mesh!.renderOrder).toBeGreaterThan(10);
    expect(model.interior.frame.renderOrder).toBeLessThan(0);
    cockpit.dispose();
  });

  it('has its shaders made for where they are used, and moves the blades with each frame seen from outside', () => {
    const { model } = cabinOf('a110');
    const targets: unknown[] = [];
    const renderer: THREE.WebGLRenderer = idle({ compile: () => targets.push(renderer.getRenderTarget()) });
    const cockpit = new Cockpit(renderer, new Vehicle(CAR_SPECS.a110, FLAT, new ObstacleSet([])), model, new THREE.DirectionalLight(), { reflections: 0, fineSurroundings: true, nearShadow: 512 });
    expect(targets.length).toBeGreaterThan(0);
    expect(targets).not.toContain(null);
    const light = { sun: new THREE.Color(1, 1, 1), power: 9, toLight: new THREE.Vector3(0.6, 0.64, 0.48) } as Daylight;
    const { uSwing } = cockpit.screen.mesh!.material.uniforms;
    let last = uSwing.value as number;
    for (let i = 0; i < 20; i++) {
      cockpit.update(1 / 60, 1, false, light, new THREE.PerspectiveCamera());
      expect(uSwing.value).toBeGreaterThan(last);
      last = uSwing.value as number;
    }
    cockpit.dispose();
  });

  const nothing = () => {};
  /** The usual fate of a drop: the middle one of many, as luck decides where the glass holds it */
  const run = (r: number, across: number, up: number, seconds = 1) => {
    const all = Array.from({ length: 41 }, (_, i) => fate(i, r, across, up, seconds)), middle = (k: 'x' | 'y' | 'trail') => all.map((f) => f[k]).sort((a, b) => a - b)[20];
    return { x: middle('x'), y: middle('y'), trail: middle('trail') };
  };
  const fate = (seed: number, r: number, across: number, up: number, seconds: number) => {
    const water = new Runnels(1.4, 0.8, stream(seed));
    water.add(0, 0.5, r);
    let trail = 0;
    for (let i = 0; i < seconds * 60 && water.count; i++) water.step(1 / 60, across, up, 0, (x0, y0, x1, y1) => { trail += Math.hypot(x1 - x0, y1 - y0); }, nothing);
    return { y: water.count ? water.y[0] : -1, x: water.count ? water.x[0] : 0, trail };
  };

  it('lets small drops cling and large ones run down', () => {
    expect(run(0.0012, 0, -5).y).toBe(0.5);
    const big = run(0.0042, 0, -5);
    expect(big.y).toBeLessThan(0.47);
    expect(big.trail).toBeGreaterThan(0.02);
  });

  it('blows them up the glass at speed, and out of a bend', () => {
    expect(run(0.0042, 0, 18, 0.3).y).toBeGreaterThan(0.52);
    expect(run(0.0042, 9, -5, 0.3).x).toBeGreaterThan(0.01);
  });

  it('flows together, and is taken by the blade', () => {
    const water = new Runnels(1.4, 0.8);
    water.add(0, 0.4, 0.002);
    water.add(0.002, 0.4, 0.002);
    water.step(1 / 60, 0, -5, 0, nothing, nothing);
    expect(water.count).toBe(1);
    expect(water.r[0]).toBeGreaterThan(0.0024);
    const [one] = pivots(1.4, 0.8);
    const middle = bladeAt(Math.PI / 2), x = one.x + Math.cos(middle) * 0.4, y = Math.sin(middle) * 0.4;
    expect(sweptBy(x, y, one, bladeAt(1.2), bladeAt(1.8))).toBe(true);
    expect(sweptBy(x, y, one, bladeAt(0.1), bladeAt(0.6))).toBe(false);
    expect(sweptBy(one.x, one.len + 0.05, one, 0, 3)).toBe(false);
  });
});
