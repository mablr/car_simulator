/** exp(-x) up to here, in so many steps for each 1 */
const FAR = 16, STEPS = 256;
const TABLE = Float64Array.from({ length: FAR * STEPS + 2 }, (_, i) => Math.exp(-i / STEPS));

/**
 * exp(-x) for x from 0, read off a table: right to 2 parts in a million, and several times faster than the real one.
 * For what is only looked at, and of which there is a lot in every picture. Physics use the real one.
 */
export function fades(x: number) {
  if (!(x < FAR)) return 0;
  const at = x * STEPS, i = at | 0;
  return TABLE[i] + (TABLE[i + 1] - TABLE[i]) * (at - i);
}
