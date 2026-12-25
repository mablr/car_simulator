import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { openBox, welded } from './shapes';

/** Bars between the two posts of a panel: where they stand along z */
const bars = (long: number) => {
  const n = Math.round(long / 0.125);
  return Array.from({ length: n - 1 }, (_, i) => -long / 2 + ((i + 1) * long) / n);
};
/** A spike on top */
const spike = (z: number, open: boolean) => new THREE.ConeGeometry(0.02, 0.09, 4, 1, open).translate(0, 1.075, z);

/** A panel of iron railings, its length along z, standing on y = 0. `fine` has enough corners to bend. */
export function railing(long: number, fine = false) {
  const parts: THREE.BufferGeometry[] = [];
  if (fine) {
    const box = (x: number, y: number, z: number, at: [number, number], ny = 1, nz = 1) => new THREE.BoxGeometry(x, y, z, 1, ny, nz).translate(0, ...at);
    parts.push(box(0.03, 0.045, long, [0.14, 0], 1, 20), box(0.034, 0.045, long, [0.94, 0], 1, 20));
    for (const s of [-1, 1]) parts.push(box(0.05, 1.1, 0.05, [0.55, s * (long / 2 - 0.025)], 9));
    for (const z of bars(long)) parts.push(box(0.02, 0.98, 0.02, [0.55, z], 9), spike(z, false));
    const all = mergeGeometries(parts.map((p) => p.toNonIndexed()))!;
    all.deleteAttribute('uv');
    return all;
  }
  // The posts hide the ends of the rails, and the spikes the ends of the bars
  parts.push(openBox(0.03, 0.045, long, 0, 0.14, 0, 'front', 'back'), openBox(0.034, 0.045, long, 0, 0.94, 0, 'front', 'back'));
  for (const s of [-1, 1]) parts.push(openBox(0.05, 1.1, 0.05, 0, 0.55, s * (long / 2 - 0.025), 'bottom'));
  for (const z of bars(long)) parts.push(openBox(0.02, 0.98, 0.02, 0, 0.55, z, 'top', 'bottom'), spike(z, true).toNonIndexed());
  return welded(mergeGeometries(parts)!);
}

/** The same from further off, where a bar is thinner than a dot on the screen: its sides share their corners */
export function railingFar(long: number) {
  const stick = (w: number, h: number, d: number) => new THREE.CylinderGeometry(Math.SQRT1_2, Math.SQRT1_2, 1, 4, 1, true).rotateY(Math.PI / 4).scale(w, h, d);
  const rail = (w: number, y: number) => stick(w, long, 0.045).rotateX(Math.PI / 2).translate(0, y, 0);
  const parts = [rail(0.03, 0.14), rail(0.034, 0.94)];
  for (const s of [-1, 1]) parts.push(stick(0.05, 1.1, 0.05).translate(0, 0.55, s * (long / 2 - 0.025)));
  for (const z of bars(long)) {
    const tip = spike(z, true);
    const { position, normal } = tip.attributes;
    for (let i = 0; i < position.count; i++) if (position.getY(i) > 1.1) normal.setXYZ(i, 0, 1, 0);
    parts.push(stick(0.02, 0.98, 0.02).translate(0, 0.55, z), tip);
  }
  return welded(mergeGeometries(parts)!);
}
