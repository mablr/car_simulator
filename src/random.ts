/**
 * Chance that is the same every time. The world varies from place to place, yet looks the same on every visit, to every
 * player, and in every picture taken to compare two versions. `Math.random` is only for what is gone in seconds.
 */

/** Mixes up to three whole numbers into 32 well-stirred bits. HASH_GLSL does exactly the same on the graphics card. */
export function hash(a: number, b = 0, c = 0): number {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The same as a share, from 0 up to but not including 1 */
export const chance = (a: number, b = 0, c = 0) => hash(a, b, c) / 4294967296;

/** Of a spot in the world: steady within each square of `cell` metres */
export const chanceAt = (x: number, z: number, cell = 1, salt = 0) => chance(Math.floor(x / cell), Math.floor(z / cell), salt);

/** A whole number out of a name */
export function seedOf(name: string): number {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A drop-in for Math.random that always runs the same way. Each user takes its own, so none disturbs another. */
export function stream(seed: number | string): () => number {
  const from = typeof seed === 'string' ? seedOf(seed) : seed;
  let n = 0;
  return () => chance(from, n++);
}

/** For shaders in GLSL ES 3.00. `luck` gives what `chance` gives, to the precision of a float. */
export const HASH_GLSL = /* glsl */ `
#ifndef HASH_GLSL
#define HASH_GLSL
highp uint hash3( ivec3 p ) {
	uvec3 q = uvec3( p );
	highp uint h = ( q.x * 0x9e3779b1u ) ^ ( q.y * 0x85ebca77u ) ^ ( q.z * 0xc2b2ae3du );
	h = ( h ^ ( h >> 16u ) ) * 0x7feb352du;
	h = ( h ^ ( h >> 15u ) ) * 0x846ca68bu;
	return h ^ ( h >> 16u );
}
float luck( ivec3 p ) { return float( hash3( p ) >> 8u ) * ( 1.0 / 16777216.0 ); }
float luck( ivec2 p ) { return luck( ivec3( p, 0 ) ); }
#endif
`;
