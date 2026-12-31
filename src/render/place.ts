import type { BufferAttribute, Matrix4 } from 'three';

/**
 * Writes down where the `i`th of many things is. three.js has a way for this, but it is handed lists of so many kinds
 * that no browser can make it fast: two microseconds each instead of a few hundredths. This one only ever sees one kind.
 */
export function place(places: BufferAttribute, i: number, { elements: m }: Matrix4) {
  const to = places.array as Float32Array, o = i * 16;
  to[o] = m[0]; to[o + 1] = m[1]; to[o + 2] = m[2]; to[o + 3] = m[3];
  to[o + 4] = m[4]; to[o + 5] = m[5]; to[o + 6] = m[6]; to[o + 7] = m[7];
  to[o + 8] = m[8]; to[o + 9] = m[9]; to[o + 10] = m[10]; to[o + 11] = m[11];
  to[o + 12] = m[12]; to[o + 13] = m[13]; to[o + 14] = m[14]; to[o + 15] = m[15];
}
