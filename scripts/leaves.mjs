// Grows twigs and clumps of foliage from photographed CC0 leaves (ambientCG) and packs them into one picture.
// Usage: node scripts/leaves.mjs <folder with an unpacked 1K-PNG download per leaf set>   (needs ImageMagick and avifenc)
//   leaves.avif     colour, four kinds side by side: a twig above, a dense clump below; last a palm frond, fresh and tattered
//   leaves.nr.avif  red, blue: slope of the surface; green: where there is a leaf
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const from = process.argv[2];
const to = fileURLToPath(new URL('../public/textures', import.meta.url));
const SIZE = 1024;
// Which way the tip points in the scan, how long a leaf is beside its twig, and the tone aimed for (sRGB)
const KINDS = [
  { set: 'LeafSet010', turn: 0, long: 0.135, tone: [94, 118, 52] }, // maple, plane
  { set: 'LeafSet023', turn: 90, long: 0.12, tone: [88, 116, 56] }, // lime
  { set: 'LeafSet014', turn: 0, long: 0.115, tone: [84, 108, 46] }, // hornbeam
  { set: 'LeafSet024', turn: 0, long: 0.108, tone: [72, 98, 50] }, // beech
];

let seed = 11;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const read = (path, channels) => execFileSync('magick', [path, '-resize', `${SIZE}x${SIZE}!`, '-depth', '8', channels === 1 ? 'gray:-' : 'rgb:-'], { maxBuffer: 1e9 });

/** Single leaves, cut out: colour, slope, and the box they fill */
function leavesOf({ set, turn, tone }) {
  const file = (part) => join(from, set, `${set}_1K-PNG_${part}.png`);
  const [colour, normal, mask] = [read(file('Color'), 3), read(file('NormalGL'), 3), read(file('Opacity'), 1)];
  const seen = new Uint8Array(SIZE * SIZE);
  const found = [];
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || mask[start] < 128) continue;
    const stack = [start];
    seen[start] = 1;
    let [x0, x1, y0, y1, n] = [SIZE, 0, SIZE, 0, 0];
    while (stack.length) {
      const i = stack.pop();
      const [x, y] = [i % SIZE, (i / SIZE) | 0];
      [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
      n++;
      for (const [j, ok] of [[i - 1, x > 0], [i + 1, x < SIZE - 1], [i - SIZE, y > 0], [i + SIZE, y < SIZE - 1]]) if (ok && !seen[j] && mask[j] >= 128) { seen[j] = 1; stack.push(j); }
    }
    if (n > 4000) found.push([x0, x1, y0, y1]);
  }
  const mean = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] > 200) { n++; for (let c = 0; c < 3; c++) mean[c] += colour[i * 3 + c]; }
  const gain = tone.map((t, c) => t / (mean[c] / n));
  return found.map(([x0, x1, y0, y1]) => ({ colour, normal, mask, gain, turn, x: (x0 + x1) / 2, y: (y0 + y1) / 2, halfX: (x1 - x0) / 2 + 2, halfY: (y1 - y0) / 2 + 2, long: turn ? x1 - x0 : y1 - y0 }));
}

const tile = () => ({ rgb: new Float32Array(512 * 512 * 3), slope: new Float32Array(512 * 512 * 2), a: new Float32Array(512 * 512) });

/** Lay one leaf with its stalk at (x, y), pointing towards `angle` (0 = up, clockwise); `squash` leans it away from the eye */
function lay(t, leaf, x, y, angle, long, squash, light) {
  const k = leaf.long / long;
  const [s, c] = [Math.sin(angle), Math.cos(angle)];
  const [cx, cy] = [x + s * long * 0.48, y - c * long * 0.48];
  const reach = Math.ceil(long * 0.75);
  const sub = k > 2 ? 3 : 2;
  for (let py = Math.max(0, Math.floor(cy - reach)); py < Math.min(512, cy + reach); py++) for (let px = Math.max(0, Math.floor(cx - reach)); px < Math.min(512, cx + reach); px++) {
    let [r, g, b, nx, ny, a] = [0, 0, 0, 0, 0, 0];
    for (let j = 0; j < sub; j++) for (let i = 0; i < sub; i++) {
      const [dx, dy] = [px + (i + 0.5) / sub - cx, py + (j + 0.5) / sub - cy];
      let u = ((dx * c + dy * s) / squash) * k, v = (-dx * s + dy * c) * k;
      if (leaf.turn) [u, v] = [-v, u];
      const q = Math.round(leaf.y + v) * SIZE + Math.round(leaf.x + u);
      if (Math.abs(u) > leaf.halfX || Math.abs(v) > leaf.halfY || !(leaf.mask[q] > 127)) continue;
      a++;
      r += leaf.colour[q * 3]; g += leaf.colour[q * 3 + 1]; b += leaf.colour[q * 3 + 2];
      nx += leaf.normal[q * 3] / 127.5 - 1; ny += leaf.normal[q * 3 + 1] / 127.5 - 1;
    }
    if (!a) continue;
    const o = py * 512 + px;
    const cover = a / (sub * sub);
    const mix = (arr, at, v) => { arr[at] = arr[at] * (1 - cover) + v * cover; };
    [r, g, b].forEach((v, ch) => mix(t.rgb, o * 3 + ch, Math.min(255, (v / a) * leaf.gain[ch] * light)));
    // Each leaf leans its own way, on top of its veins
    const [tx, ty] = leaf.turn ? [-ny / a, nx / a] : [nx / a, ny / a];
    mix(t.slope, o * 2, (tx * c + ty * s) * 0.7 + s * (1 - squash) * 0.9);
    mix(t.slope, o * 2 + 1, (-tx * s + ty * c) * 0.7 + c * (1 - squash) * 0.9);
    t.a[o] = 1 - (1 - t.a[o]) * (1 - cover);
  }
}

function stick(t, x0, y0, x1, y1, wide, shade) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2);
  for (let i = 0; i <= steps; i++) {
    const [x, y, w] = [x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, wide * (1 - (0.5 * i) / steps)];
    for (let py = Math.floor(y - w); py <= y + w; py++) for (let px = Math.floor(x - w); px <= x + w; px++) {
      if (px < 0 || py < 0 || px > 511 || py > 511 || Math.hypot(px - x, py - y) > w) continue;
      const o = py * 512 + px;
      [96, 82, 60].forEach((v, c) => { t.rgb[o * 3 + c] = v * shade * (0.85 + random() * 0.3); });
      t.a[o] = 1;
    }
  }
}

/** A twig growing from (x, y): side shoots left and right, leaves along all of them */
function twig(t, leaves, x, y, angle, length, long, light, shoots = 6) {
  const pick = () => leaves[Math.floor(random() * leaves.length)];
  const lines = [];
  const grow = (x0, y0, a, l, w, depth) => {
    const parts = 5;
    let [px, py, dir] = [x0, y0, a];
    for (let i = 0; i < parts; i++) {
      const [qx, qy] = [px + (Math.sin(dir) * l) / parts, py - (Math.cos(dir) * l) / parts];
      lines.push({ at: [px, py, qx, qy], w: w * (1 - i / parts / 1.5), dir, depth, end: i === parts - 1 });
      [px, py] = [qx, qy];
      dir += (random() - 0.5) * 0.28;
    }
  };
  grow(x, y, angle, length, Math.max(1.4, length * 0.011), 0);
  for (let i = 0; i < shoots; i++) {
    const f = 0.12 + (0.78 * i) / shoots;
    const l = lines[Math.min(4, Math.floor(f * 5))].at;
    grow(l[0], l[1], angle + (i % 2 ? 1 : -1) * (0.75 + random() * 0.35), length * (0.62 - f * 0.4) * (0.85 + random() * 0.3), Math.max(1, length * 0.006), 1);
  }
  for (const layer of [0, 1]) {
    if (layer) for (const l of lines) stick(t, ...l.at, l.w, light);
    for (const l of lines) for (const side of l.end ? [-1, 1, 0] : [-1, 1]) {
      const f = random();
      const [lx, ly] = [l.at[0] + (l.at[2] - l.at[0]) * f, l.at[1] + (l.at[3] - l.at[1]) * f];
      lay(t, pick(), side ? lx : l.at[2], side ? ly : l.at[3], l.dir + side * (0.6 + random() * 0.6) + (random() - 0.5) * 0.3, long * (0.72 + random() * 0.4), 0.55 + random() * 0.45, light * (layer ? 0.92 + random() * 0.24 : 0.62 + random() * 0.18));
    }
  }
}

/** A palm frond from stalk to tip, squeezed into a square: in the game it is three times as long as it is wide */
function frond(t, leaves, light, gaps) {
  for (const layer of [0, 1]) {
    for (let i = 0; i < 74; i++) for (const side of [-1, 1]) {
      const f = 0.07 + (0.92 * (i + random() * 0.7)) / 74;
      if (random() < gaps) continue;
      const y = 508 - f * 470;
      const long = 238 * Math.sin(Math.PI * (0.12 + 0.86 * f) ** 0.75) ** 0.6 * (0.86 + random() * 0.18);
      lay(t, leaves[Math.floor(random() * leaves.length)], 256 + side * 2, y, side * (1.32 - 0.5 * f ** 3 + (random() - 0.5) * 0.16), long, 0.075 + random() * 0.03, light * (layer ? 0.9 + random() * 0.3 : 0.6 + random() * 0.2));
    }
    if (layer) stick(t, 256, 511, 256, 34, 5, 1.35 * light);
  }
}

const wide = 2560;
const [rgb, nr] = [Buffer.alloc(wide * SIZE * 3), Buffer.alloc(wide * SIZE * 3)];
[...KINDS, { set: 'LeafSet014', turn: 0, long: 0, tone: [98, 116, 58] }].forEach((kind, i) => {
  const leaves = leavesOf(kind);
  console.log(kind.set, leaves.length, 'leaves');
  const one = tile();
  const many = tile();
  if (!kind.long) {
    frond(one, leaves, 1, 0.04);
    frond(many, leaves, 0.86, 0.3);
  } else twig(one, leaves, 256, 510, 0, 410, kind.long * 512, 1, 11);
  // From the back to the front, each layer lighter and nearer the middle
  if (kind.long) for (let layer = 0; layer < 3; layer++) {
    const n = [9, 8, 6][layer];
    for (let k = 0; k < n; k++) {
      const a = (k / n) * 6.283 + layer * 0.4 + random() * 0.3;
      const out = [30, 40, 0][layer] + random() * [95, 85, 70][layer];
      twig(many, leaves, 256 + Math.sin(a) * out, 262 - Math.cos(a) * out, a + (random() - 0.5) * 1.5, [112, 108, 100][layer] * (0.8 + random() * 0.4), kind.long * 512 * 0.5, [0.74, 0.88, 1][layer], 6);
    }
  }
  [one, many].forEach((t, row) => {
    const mean = [0, 0, 0];
    let n = 0;
    for (let o = 0; o < t.a.length; o++) if (t.a[o] > 0.5) { n++; for (let c = 0; c < 3; c++) mean[c] += t.rgb[o * 3 + c]; }
    let cover = 0;
    for (let o = 0; o < t.a.length; o++) {
      const [x, y] = [o % 512, (o / 512) | 0];
      // Never up to the rim, or the neighbour would show
      const a = x < 4 || x > 507 || y < 4 || y > 507 ? 0 : t.a[o];
      cover += a;
      const at = ((row * 512 + y) * wide + i * 512 + x) * 3;
      for (let c = 0; c < 3; c++) rgb[at + c] = t.a[o] * t.rgb[o * 3 + c] + (1 - t.a[o]) * (mean[c] / n);
      nr[at] = 127.5 + 127.5 * Math.max(-1, Math.min(1, t.slope[o * 2] * t.a[o]));
      nr[at + 1] = a * 255;
      nr[at + 2] = 127.5 + 127.5 * Math.max(-1, Math.min(1, t.slope[o * 2 + 1] * t.a[o]));
    }
    console.log(['twig', 'clump'][row], `${Math.round((cover / t.a.length) * 100)}% covered`);
  });
});

const tmp = mkdtempSync(join(tmpdir(), 'leaves-'));
writeFileSync(join(tmp, 'c.rgb'), rgb);
writeFileSync(join(tmp, 'n.rgb'), nr);
for (const size of [1024, 512]) {
  mkdirSync(join(to, `${size}`), { recursive: true });
  for (const [name, ext, quality, chroma] of [['c', '', 50, '420'], ['n', '.nr', 34, '444']]) {
    const png = join(tmp, `${name}${size}.png`);
    execFileSync('magick', ['-size', `${wide}x${SIZE}`, '-depth', '8', join(tmp, `${name}.rgb`), '-resize', `${size * 2.5}x${size}!`, '-strip', png]);
    execFileSync('avifenc', ['-q', `${quality}`, '-s', '4', '-y', chroma, ...(name === 'n' ? ['--cicp', '1/13/0'] : []), png, join(to, `${size}`, `leaves${ext}.avif`)], { stdio: 'ignore' });
  }
}
rmSync(tmp, { recursive: true });
