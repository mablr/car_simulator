import * as THREE from 'three';
import type { Ground } from '../physics/ground';
import type { Relief } from '../world/relief';

/** Portuguese golden-ochre gravel and Minho granite, in linear light */
const GRAVEL = [0xc9a068, 0xb68b54, 0x8c683d, 0xa29c90, 0x706a60].map((c) => new THREE.Color(c));
/** Dark loam under grass */
const LOAM = new THREE.Color(0x4e4229);

const colours = new WeakMap<Relief, THREE.Color[]>();

/** What the ground is made of at a point */
export interface Soil {
  colour: THREE.Color;
  /** 0: earth and stones that stick together. 1: loose dry sand */
  sand: number;
}
export const createSoil = (): Soil => ({ colour: new THREE.Color(), sand: 0 });

/**
 * Colour of what a tyre tears loose. Tracks are of gravel; on open country the map says what lies there:
 * pale sand comes up as it is, while under anything green there is dark earth.
 * @param luck 0 to 1: which of the stones that lie about it is
 */
export function soilAt(ground: Ground, x: number, z: number, kind: string, luck: number, out: Soil) {
  out.sand = 0;
  if (kind === 'dirt') {
    out.colour.copy(GRAVEL[Math.min(GRAVEL.length - 1, Math.floor(luck * GRAVEL.length))]);
    return out;
  }
  out.colour.copy(LOAM);
  const relief = (ground as Ground & { terrain?: { relief?: Relief } }).terrain?.relief;
  if (!relief?.palette?.length) return out;
  const i = Math.round((x - relief.x0) / relief.step), j = Math.round((z - relief.z0) / relief.step);
  if (i < 0 || j < 0 || i >= relief.columns || j * relief.columns + i >= relief.tints.length) return out;
  let known = colours.get(relief);
  if (!known) colours.set(relief, (known = relief.palette.map((c) => new THREE.Color(c))));
  const c = known[relief.tints[j * relief.columns + i]];
  if (!c) return out;
  // Neither green nor dark: bare sand
  const green = (2 * c.g - c.r - c.b) / (c.r + c.g + c.b + 1e-4);
  out.sand = THREE.MathUtils.smoothstep(c.r, 0.32, 0.5) * (1 - THREE.MathUtils.smoothstep(green, 0.1, 0.25));
  out.colour.lerp(c, 0.12 + 0.88 * out.sand);
  return out;
}
