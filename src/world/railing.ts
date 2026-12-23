import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** A panel of iron railings, its length along z, standing on y = 0. `fine` has enough corners to bend. */
export function railing(long: number, fine = false) {
  const box = (x: number, y: number, z: number, at: [number, number], ny = 1, nz = 1) => new THREE.BoxGeometry(x, y, z, 1, fine ? ny : 1, fine ? nz : 1).translate(0, ...at);
  const parts: THREE.BufferGeometry[] = [box(0.03, 0.045, long, [0.14, 0], 1, 20), box(0.034, 0.045, long, [0.94, 0], 1, 20)];
  for (const s of [-1, 1]) parts.push(box(0.05, 1.1, 0.05, [0.55, s * (long / 2 - 0.025)], 9));
  const n = Math.round(long / 0.125);
  for (let i = 1; i < n; i++) {
    const z = -long / 2 + (i * long) / n;
    parts.push(box(0.02, 0.98, 0.02, [0.55, z], 9));
    // A spike on top
    parts.push(new THREE.ConeGeometry(0.02, 0.09, 4).translate(0, 1.075, z));
  }
  const all = mergeGeometries(parts.map((p) => p.toNonIndexed()))!;
  all.deleteAttribute('uv');
  return all;
}
