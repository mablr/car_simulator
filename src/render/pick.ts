/**
 * One of a list of uniforms in a shader, asked for by a number that is only known while drawing.
 *
 * `uList[ i ]` with such an `i` is the dearest thing a fragment shader can say: every dot has to fetch its own. Where the
 * processor draws, a single one in a shader that every material shares made each of a hundred programs 130 ms dearer to
 * build, a quarter of all, and each dot dearer as well. Spelt out, it is a few comparisons, and in a loop of fixed length nothing at all.
 */
export function pick(list: string, index: string, count: number, from = (i: number) => i): string {
  let all = `${list}[ ${from(count - 1)} ]`;
  for (let i = count - 2; i >= 0; i--) all = `${index} == ${i} ? ${list}[ ${from(i)} ] : ${all}`;
  return `( ${all} )`;
}
