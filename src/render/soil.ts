import * as THREE from 'three';
import type { Ground } from '../physics/ground';
import type { Relief } from '../world/relief';
import { CLIMATE } from './climate';

/** Portuguese golden-ochre gravel and Minho granite, in linear light */
const GRAVEL = [0xc9a068, 0xb68b54, 0x8c683d, 0xa29c90, 0x706a60].map((c) => new THREE.Color(c));
/** Crushed limestone on the paths of towns and parks */
const CHIPPINGS = [0xb7ab92, 0xa89b80, 0xc4baa4, 0x968c7a, 0x8a8374].map((c) => new THREE.Color(c));
/** Washed river pebbles of all sorts, as they fill the traps beside a race track */
const PEBBLES = [0xb3a283, 0xa08f72, 0xc2b698, 0x8d8576, 0x99795a, 0x787571].map((c) => new THREE.Color(c));
/** Dark loam under grass */
const LOAM = new THREE.Color(0x4e4229);

/** What tyres stand on where they can dig: a firm road of earth and stones, a trap full of pebbles, a beach, a meadow */
export type Makeup = 'track' | 'pebbles' | 'sand' | 'turf';

/** Of what it throws: radius of a ball as heavy as the middle one, m, how widely they are spread (lognormal), smallest and largest, and how much of the whole flies as fine stuff that hangs together in a curtain */
export const GRAINS: Record<Makeup, { stone: number; spread: number; least: number; most: number; fine: number }> = {
  track: { stone: 0.006, spread: 0.55, least: 0.0018, most: 0.024, fine: 0.8 },
  // Traps are filled with stones of 5 to 16 mm, washed so that they roll
  pebbles: { stone: 0.0052, spread: 0.3, least: 0.0025, most: 0.009, fine: 0.35 },
  sand: { stone: 0.004, spread: 0.5, least: 0.002, most: 0.012, fine: 1 },
  turf: { stone: 0.0055, spread: 0.6, least: 0.002, most: 0.02, fine: 0.35 },
};

const colours = new WeakMap<Relief, THREE.Color[]>();
const reliefOf = (ground: Ground) => (ground as Ground & { terrain?: { relief?: Relief } }).terrain?.relief;

/** What it is made of there. @param soil what the physics take it for */
export function makeupOf(ground: Ground, kind: string, soil?: string): Makeup {
  // Where there is a sea it is a beach, and otherwise a gravel trap
  if (soil === 'sand') return !reliefOf(ground) || CLIMATE.uShore.value > -1e3 ? 'sand' : 'pebbles';
  return kind === 'dirt' ? 'track' : 'turf';
}

/** What the ground is made of at a point */
export interface Soil {
  colour: THREE.Color;
  /** 0: earth and stones that stick together. 1: loose dry sand */
  sand: number;
}
export const createSoil = (): Soil => ({ colour: new THREE.Color(), sand: 0 });

/** What lies between the stones of a track, and flies as dust and grit: a stone alone may be of any colour, all of them together have that of the road */
const OCHRE = new THREE.Color(0xb48e5c);
const PALE = new THREE.Color(0xb0a58d);
const SAND = new THREE.Color(0xbba675);
const GRIT = new THREE.Color(0xb1a58d);
const _grey = new THREE.Color();
export function fineAt(ground: Ground, makeup: Makeup, x: number, z: number, out: Soil) {
  const known = soilAt(ground, x, z, makeup === 'turf' ? 'grass' : 'dirt', 0.4, out);
  if (makeup === 'track') known.colour.copy(reliefOf(ground) ? OCHRE : PALE);
  else if (makeup === 'pebbles') known.colour.copy(GRIT);
  else if (makeup === 'sand') {
    if (known.sand < 0.5) known.colour.copy(SAND);
    // With light from all around, loose grains in the air look paler than where they lie
    const { r, g, b } = known.colour, grey = 0.3 * r + 0.6 * g + 0.1 * b;
    known.colour.lerp(_grey.setScalar(grey), 0.3);
  }
  return known;
}

/** One stone of whatever rock lies about there. @param luck 0 to 1 */
export function stoneAt(ground: Ground, makeup: Makeup, luck: number, out: THREE.Color) {
  const of = makeup === 'pebbles' ? PEBBLES : makeup === 'track' && !reliefOf(ground) ? CHIPPINGS : GRAVEL;
  return out.copy(of[Math.min(of.length - 1, Math.floor(luck * of.length))]);
}

/**
 * Colour of what a tyre tears loose. Tracks are of gravel; on open country the map says what lies there:
 * pale sand comes up as it is, while under anything green there is dark earth.
 * @param luck 0 to 1: which of the stones that lie about it is
 */
export function soilAt(ground: Ground, x: number, z: number, kind: string, luck: number, out: Soil) {
  out.sand = 0;
  const gravel = kind === 'dirt';
  out.colour.copy(gravel ? GRAVEL[Math.min(GRAVEL.length - 1, Math.floor(luck * GRAVEL.length))] : LOAM);
  const relief = reliefOf(ground);
  if (!relief?.palette?.length) return out;
  const i = Math.round((x - relief.x0) / relief.step), j = Math.round((z - relief.z0) / relief.step);
  if (i < 0 || j < 0 || i >= relief.columns || j * relief.columns + i >= relief.tints.length) return out;
  let known = colours.get(relief);
  if (!known) colours.set(relief, (known = relief.palette.map((c) => new THREE.Color(c))));
  const c = known[relief.tints[j * relief.columns + i]];
  if (!c) return out;
  // Neither green nor dark: bare sand
  const green = (2 * c.g - c.r - c.b) / (c.r + c.g + c.b + 1e-4);
  const sand = THREE.MathUtils.smoothstep(c.r, 0.32, 0.5) * (1 - THREE.MathUtils.smoothstep(green, 0.1, 0.25));
  // A track keeps its own stones, but the physics call a beach that as well
  if (gravel && sand < 0.5) return out;
  out.sand = sand;
  out.colour.lerp(c, 0.12 + 0.88 * sand);
  return out;
}
