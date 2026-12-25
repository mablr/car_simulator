import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

/** Stamp a uniform RGB vertex color onto a geometry so multiple opaque sub-parts merge into 1 draw call */
export function colorGeo(geo: THREE.BufferGeometry, hex: number) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const count = g.attributes.position.count;
  const col = new THREE.Color(hex);
  const r = Math.round(col.r * 255), gr = Math.round(col.g * 255), b = Math.round(col.b * 255);
  const colors = new Uint8Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    colors[o] = r;
    colors[o + 1] = gr;
    colors[o + 2] = b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
  return g;
}

/** Corners that agree in place, light and colour become one. For plain colours only: the picture coordinates go. */
export function welded(g: THREE.BufferGeometry) {
  g.deleteAttribute('uv');
  return mergeVertices(g);
}

type Side = 'left' | 'right' | 'top' | 'bottom' | 'front' | 'back';
const SIDES: Side[] = ['right', 'left', 'top', 'bottom', 'front', 'back'];

/** A box without the sides nobody can see. Front is +Z, right is +X. */
export function openBox(w: number, h: number, d: number, x: number, y: number, z: number, ...hidden: Side[]) {
  const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
  g.setIndex(Array.from(g.index!.array).filter((_, i) => !hidden.includes(SIDES[Math.floor(i / 6)])));
  g.clearGroups();
  return g.toNonIndexed();
}
