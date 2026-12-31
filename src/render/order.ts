import type * as THREE from 'three';
import type { Ranked } from './send';

/** What three.js sorts before it draws; `z` is how far away the middle of it is, m */
export interface RenderItem { groupOrder: number; renderOrder: number; z: number; id: number; material: Ranked; materialVariant?: number }

/** Distances, m, at which one band ends and the next begins */
const BANDS = [3, 12, 30, 100, 400];
/** By program, as far as that is known, for there is more to tell when another one comes up than when it is only another material */
const rank = (m: Ranked) => m.rank ?? m.id;
const band = (d: number) => (d < BANDS[0] ? 0 : d < BANDS[1] ? 1 : d < BANDS[2] ? 2 : d < BANDS[3] ? 3 : d < BANDS[4] ? 4 : 5);

/**
 * Near things first: what they hide is not painted at all. But the middle of a wood or of a street says only roughly what is
 * in front of what, and to go by the last metre has every program, and all it is told, put in place anew for nearly every draw,
 * which costs the processor more than the drawing itself. So within a band they go by what they are made of, and only then by the metre.
 * Only at arm's length does each metre count: around the driver every part of the car hides many others, and all of them are large.
 * What has its middle behind the camera is a field or a long wall. It is as far away as it is, not in front of everything.
 * (Whole numbers: a fraction handed back is a scrap of garbage, thousands of times a picture)
 */
export function nearAndAlike(a: RenderItem, b: RenderItem) {
  const p = Math.abs(a.z), q = Math.abs(b.z), near = band(p);
  return a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || near - band(q)
    || (near && (rank(a.material) - rank(b.material) || a.materialVariant! - b.materialVariant!)) || (p < q ? -1 : p > q ? 1 : a.id - b.id);
}

/** What shows through goes the other way about, to the metre: there the order is to be seen */
export function farFirst(a: RenderItem, b: RenderItem) {
  return a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || (a.z < b.z ? 1 : a.z > b.z ? -1 : a.id - b.id);
}

export function sortDraws(renderer: THREE.WebGLRenderer) {
  renderer.setOpaqueSort(nearAndAlike);
  renderer.setTransparentSort(farFirst);
}
