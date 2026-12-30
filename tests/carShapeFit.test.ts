import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CAR_SPECS } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import { loadCarKit } from '../src/render/car/kits';
import { CarModel } from '../src/render/carModel';
import { CarShape, Contact } from '../src/render/carShape';

/** Something for the car to paint its textures on, which nobody looks at here */
beforeAll(() => {
  const paint: unknown = new Proxy(() => {}, {
    get: (_, k) => (k === Symbol.toPrimitive ? () => 1 : k === 'data' ? new Uint8ClampedArray(4096 * 4096 * 4) : k === 'width' ? 10 : paint),
    apply: () => paint,
    set: () => true,
  });
  vi.stubGlobal('document', { createElement: () => ({ width: 1, height: 1, getContext: () => paint, style: {} }) });
});
afterAll(() => { vi.unstubAllGlobals(); });

/** The drawn body in car axes, without the wheels, their arms and the shadow under it */
function drawn(model: CarModel) {
  model.update(0);
  model.root.updateMatrixWorld(true);
  const { wheels, arms, contact } = model as unknown as { wheels: { hub: THREE.Object3D }[]; arms?: { mesh: THREE.Object3D; stumps?: THREE.Object3D[] }; contact: { mesh: THREE.Object3D } };
  const not = new Set<THREE.Object3D | undefined>([contact.mesh, arms?.mesh, ...(arms?.stumps ?? []), ...wheels.map((w) => w.hub)]);
  const back = model.root.matrixWorld.clone().invert(), own = new THREE.Matrix4(), v = new THREE.Vector3(), out: number[] = [];
  const visit = (o: THREE.Object3D) => {
    if (!o.visible || not.has(o)) return;
    o.children.forEach(visit);
    const { isMesh, geometry } = o as THREE.Mesh;
    if (!isMesh) return;
    const { position } = geometry.attributes, { index } = geometry;
    own.multiplyMatrices(back, o.matrixWorld);
    for (let i = 0, n = index?.count ?? position.count; i < n; i++) {
      v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(own);
      out.push(v.x, v.y, v.z);
    }
  };
  visit(model.root);
  return out;
}

const CELL = 0.04, LOW = [-1.2, -0.6, -2.9], MANY = [61, 53, 150];

/** What is drawn nearest to an onlooker on the side `s` of an axis, at each point of a grid */
function nearest(tris: number[], axis: number, s: number) {
  const u = (axis + 1) % 3, v = (axis + 2) % 3, map = new Float64Array(MANY[u] * MANY[v]).fill(-Infinity);
  for (let t = 0; t < tris.length; t += 9) {
    const au = tris[t + u], av = tris[t + v], bu = tris[t + 3 + u] - au, bv = tris[t + 3 + v] - av, cu = tris[t + 6 + u] - au, cv = tris[t + 6 + v] - av;
    const area = bu * cv - cu * bv;
    if (Math.abs(area) < 1e-12) continue;
    const cell = (x: number, a: number) => (x - LOW[a]) / CELL;
    for (let i = Math.max(0, Math.ceil(cell(au + Math.min(0, bu, cu), u))); i <= Math.min(MANY[u] - 1, cell(au + Math.max(0, bu, cu), u)); i++) {
      for (let j = Math.max(0, Math.ceil(cell(av + Math.min(0, bv, cv), v))); j <= Math.min(MANY[v] - 1, cell(av + Math.max(0, bv, cv), v)); j++) {
        const x = LOW[u] + i * CELL - au, y = LOW[v] + j * CELL - av, b = (x * cv - cu * y) / area, c = (bu * y - x * bv) / area;
        if (b < 0 || c < 0 || b + c > 1) continue;
        const a = tris[t + axis], at = i * MANY[v] + j;
        map[at] = Math.max(map[at], s * (a + b * (tris[t + 3 + axis] - a) + c * (tris[t + 6 + axis] - a)));
      }
    }
  }
  return map;
}

it.each(['a110', 'quattro', 'rb19'] as const)('%s: from above, the side and the front, the solid car is where the drawn one is', async (id) => {
  await loadCarKit(id);
  const car = new Vehicle(CAR_SPECS[id], FLAT), shape = new CarShape(car), contact = new Contact();
  const tris = drawn(new CarModel(car, { remote: true }));
  const from = new THREE.Vector3(), to = new THREE.Vector3();
  // Rays along the car graze its long flat faces, and so are far off after a small miss
  for (const [axis, s, half, most] of [[1, 1, 0.02, 0.09], [0, 1, 0.025, 0.09], [2, 1, 0.065, 0.4]]) {
    const map = nearest(tris, axis, s), u = (axis + 1) % 3, v = (axis + 2) % 3, off: number[] = [];
    let one = 0;
    for (let i = 0; i < MANY[u]; i++) for (let j = 0; j < MANY[v]; j++) {
      from.setComponent(axis, 4 * s).setComponent(u, LOW[u] + i * CELL).setComponent(v, LOW[v] + j * CELL);
      to.copy(from).setComponent(axis, -4 * s);
      // Not the wheels
      const hit = shape.hit(shape.outside(from, from), shape.outside(to, to), 0, 0, contact, 0, 15), there = map[i * MANY[v] + j];
      if (hit !== there > -Infinity) one++;
      else if (hit) off.push(Math.abs(shape.aboard(contact.point, from).getComponent(axis) * s - there));
    }
    off.sort((a, b) => a - b);
    expect(off.length).toBeGreaterThan(500);
    expect(off[off.length >> 1]).toBeLessThan(half);
    expect(off[Math.floor(off.length * 0.9)]).toBeLessThan(most);
    // Aerials, mirrors, winglets, and gaps that are filled in
    expect(one / (one + off.length)).toBeLessThan(0.15);
  }
}, 120000);
