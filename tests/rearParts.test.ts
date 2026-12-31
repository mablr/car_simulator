import * as THREE from 'three';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CAR_SPECS, type CarId } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import { loadCarKit } from '../src/render/car/kits';
import { CarModel } from '../src/render/carModel';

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

/** Side of a square of the net that is laid over the back of a car, m */
const STEP = 0.004, WIDE = 500, HIGH = 350;

// Which of two parts in one plane is seen depends on which is drawn last, dot by dot: whoever drives behind sees them flicker
it.each(['a110', 'quattro', 'rb19'] as CarId[])('%s: seen from behind, no two parts lie in one plane', async (id) => {
  await loadCarKit(id);
  const model = new CarModel(new Vehicle(CAR_SPECS[id], FLAT));
  model.root.updateMatrixWorld(true);
  // The two hindmost surfaces at each place, and whose they are
  const last = new Float32Array(WIDE * HIGH).fill(1e9), next = last.slice(), whose = new Int32Array(WIDE * HIGH);
  const [a, b, c] = [0, 1, 2].map(() => new THREE.Vector3());
  model.root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh, m = mesh.material as THREE.Material;
    if (!mesh.isMesh || Array.isArray(m) || m.transparent || !m.depthWrite || !m.visible || (mesh as unknown as THREE.InstancedMesh).isInstancedMesh) return;
    const p = mesh.geometry.getAttribute('position'), index = mesh.geometry.index, many = index ? index.count : p.count;
    for (let i = 0; i < many; i += 3) {
      [a, b, c].forEach((v, k) => v.fromBufferAttribute(p, index ? index.getX(i + k) : i + k).applyMatrix4(mesh.matrixWorld));
      const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
      // Only what faces backwards
      if (area > -1e-9) continue;
      const at = (v: number) => Math.floor(v / STEP);
      for (let r = Math.max(0, at(Math.min(a.y, b.y, c.y))); r <= Math.min(HIGH - 1, at(Math.max(a.y, b.y, c.y))); r++) for (let s = Math.max(0, at(Math.min(a.x, b.x, c.x)) + WIDE / 2); s <= Math.min(WIDE - 1, at(Math.max(a.x, b.x, c.x)) + WIDE / 2); s++) {
        const x = (s - WIDE / 2 + 0.5) * STEP, y = (r + 0.5) * STEP;
        const u = ((x - a.x) * (c.y - a.y) - (c.x - a.x) * (y - a.y)) / area, v = ((b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y)) / area;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const z = a.z + u * (b.z - a.z) + v * (c.z - a.z), k = r * WIDE + s;
        if (z < last[k]) {
          if (whose[k] !== mesh.id) next[k] = last[k];
          last[k] = z;
          whose[k] = mesh.id;
        } else if (whose[k] !== mesh.id && z < next[k]) next[k] = z;
      }
    }
  });
  let same = 0, seen = 0;
  for (let k = 0; k < last.length; k++) if (last[k] < 1e8) { seen++; if (next[k] - last[k] < 5e-5) same++; }
  expect(seen).toBeGreaterThan(20000);
  // Where one goes through another there is always a dot or two
  expect(same).toBeLessThan(30);
});
