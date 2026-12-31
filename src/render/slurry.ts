import * as THREE from 'three';
import { stream } from '../random';

/** Texels from one side to the other, and the same as a wrap */
const SIZE = 256;
const WRAP = SIZE - 1;

/** Spread evenly from 0 to 1, in the order it has: whatever share of it shall be seen, that share lies above one minus it */
function even(field: Float32Array) {
  const order = Uint32Array.from(field, (_, i) => i).sort((a, b) => field[a] - field[b]);
  order.forEach((at, rank) => { field[at] = rank / (order.length - 1); });
  return field;
}

/**
 * How thrown earth hangs together. Cut at a height, each picture shows as much of it as lies above, so that the more it is drawn out, the higher
 * it is cut: slurry goes from a skin with holes to strings with blobs where they meet, and from those to single drops, a few large and very many small.
 * r slurry, g crumbs of dry earth, b how unevenly it is spread, a grit
 */
export function slurryTexture() {
  const luck = stream('slurry'), web = new Float32Array(SIZE * SIZE), crumbs = new Float32Array(SIZE * SIZE), uneven = new Float32Array(SIZE * SIZE);
  /** A rounded blob, as high as `top` in its middle */
  const blob = (to: Float32Array, x: number, y: number, r: number, top: number, long = 1) => {
    const wide = Math.ceil(r * 1.35), high = Math.ceil(r * long * 1.35), turn = luck() * 6.283, rough = r > 3 ? 0.34 * luck() : 0;
    for (let j = -high; j <= high; j++) for (let i = -wide; i <= wide; i++) {
      let d = (i * i) / (r * r) + (j * j) / (r * r * long * long);
      if (d >= 1.8) continue;
      // Torn, not round
      if (rough) { const a = Math.atan2(j, i); d *= 1 + rough * (Math.sin(a * 2 + turn) + 0.6 * Math.sin(a * 3 - turn * 2) + 0.35 * Math.sin(a * 5 + turn)); }
      if (d >= 1) continue;
      const k = ((Math.floor(y) + j) & WRAP) * SIZE + ((Math.floor(x) + i) & WRAP);
      to[k] = Math.max(to[k], top * Math.sqrt(1 - d));
    }
  };
  // Very many small ones, few large
  const heavy = (least: number, most: number, steep: number) => least * (1 - luck() * (1 - (least / most) ** steep)) ** (-1 / steep);
  const nodes = Array.from({ length: 90 }, () => ({ x: luck() * SIZE, y: luck() * SIZE, r: heavy(2.6, 22, 1.6) }));
  const near = (a: number) => a - Math.round(a / SIZE) * SIZE;
  for (const n of nodes) {
    // However large it is, it may be among the last to be left
    blob(web, n.x, n.y, n.r, 0.62 + 0.36 * luck(), 1.15);
    // Strings to the nearest of the others, thin in the middle and with beads on them
    const next = nodes.map((o) => ({ dx: near(o.x - n.x), dy: near(o.y - n.y), r: o.r })).filter((o) => o.dx || o.dy)
      .sort((a, b) => a.dx ** 2 * 1.9 + a.dy ** 2 - b.dx ** 2 * 1.9 - b.dy ** 2).slice(0, 3);
    for (const o of next) {
      const far = Math.hypot(o.dx, o.dy), bent = (luck() - 0.5) * 0.35 * far, holds = 0.4 + 0.28 * luck();
      for (let s = 0; s <= far; s++) {
        const t = s / far, off = bent * Math.sin(Math.PI * t), neck = 0.25 + 0.75 * Math.abs(2 * t - 1) ** 1.6;
        blob(web, n.x + o.dx * t - (o.dy / far) * off, n.y + o.dy * t + (o.dx / far) * off, 1.5 + 0.34 * Math.min(n.r, o.r) * neck, holds * (0.72 + 0.28 * neck));
      }
      for (let b = luck() * 3; b > 1; b--) {
        const t = 0.15 + 0.7 * luck(), off = bent * Math.sin(Math.PI * t);
        blob(web, n.x + o.dx * t - (o.dy / far) * off, n.y + o.dy * t + (o.dx / far) * off, 2 + 3 * luck(), 0.55 + 0.3 * luck(), 1.4);
      }
    }
  }
  for (let k = 0; k < 1100; k++) blob(web, luck() * SIZE, luck() * SIZE, heavy(1.1, 6, 1.9), 0.42 + 0.6 * luck(), 1.3);
  for (let k = 0; k < 2600; k++) blob(crumbs, luck() * SIZE, luck() * SIZE, heavy(1.1, 9, 2.1), 0.35 + 0.65 * luck());
  const soft = (cells: number, salt: number[]) => (x: number, y: number) => {
    const u = (x * cells) / SIZE, v = (y * cells) / SIZE, i = Math.floor(u), j = Math.floor(v), at = (a: number, b: number) => salt[((b % cells) * cells + (a % cells))];
    const [a, b] = [u - i, v - j].map((t) => t * t * (3 - 2 * t));
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  };
  const layers = [[4, 0.5], [9, 0.3], [21, 0.2]].map(([n, w]) => ({ f: soft(n, Array.from({ length: n * n }, luck)), w }));
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let k = 0; k < uneven.length; k++) {
    for (const { f, w } of layers) uneven[k] += f(k % SIZE, Math.floor(k / SIZE)) * w;
    // Where there is nothing the skin between is thicker here and thinner there
    web[k] += 0.12 * uneven[k];
    crumbs[k] += 0.1 * uneven[k];
  }
  even(web); even(crumbs); even(uneven);
  for (let k = 0; k < uneven.length; k++) data.set([web[k] * 255, crumbs[k] * 255, uneven[k] * 255, luck() * 255], k * 4);
  const texture = new THREE.DataTexture(data, SIZE, SIZE);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
