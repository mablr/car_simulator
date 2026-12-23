/**
 * Plants the coconut palms of Copacabana: along the avenue in place of some of the trees, and in small groups
 * where the sand begins. Run once on a map without palms:
 *   node scripts/palms.mjs public/maps/copacabana.bin
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createServer } from 'vite';

const file = process.argv[2];
const data = JSON.parse(gunzipSync(readFileSync(file)));
if (data.palms) throw new Error('It has its palms already');
let s = 4711;
const random = () => (s = (s * 48271) % 2147483647) / 2147483647;
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
try {
  const { cityFrom, encode } = await server.ssrLoadModule('/src/world/cityFile.ts');
  const { CityGround } = await server.ssrLoadModule('/src/world/cityGround.ts');
  const map = cityFrom(data);
  const before = JSON.stringify(map);
  const ground = new CityGround(map);
  const avenue = map.streets.filter((r) => r.n === 'Avenida Atlântica').map((r) => r.p);
  const away = (x, z) => {
    let best = Infinity;
    for (const p of avenue) for (let i = 0; i + 3 < p.length; i += 2) {
      const [ax, az, dx, dz] = [p[i], p[i + 1], p[i + 2] - p[i], p[i + 3] - p[i + 1]];
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
    }
    return best;
  };
  const palms = [];
  const round = (v) => Math.round(v * 100) / 100;
  const plant = (x, z) => palms.push([round(x), round(z), round(8 + random() * 5.5)]);
  const trees = map.trees.filter(([x, y, z, h]) => {
    if (y || h < 3.5 || away(x, z) > 45 || random() > 0.5) return true;
    plant(x, z);
    return false;
  });
  const swapped = palms.length;
  // Sand is what the map leaves bare, and it ends in the sea
  const [SAND, SEA] = [7, 8];
  const [x0, z0, x1, z1] = map.bounds;
  const groups = [];
  for (const p of avenue) for (let i = 0; i + 3 < p.length; i += 2) {
    const [ax, az, dx, dz] = [p[i], p[i + 1], p[i + 2] - p[i], p[i + 3] - p[i + 1]];
    const long = Math.hypot(dx, dz);
    for (let d = 0; d < long; d += 6) for (const side of [-1, 1]) {
      const [nx, nz] = [(-dz / long) * side, (dx / long) * side];
      const [bx, bz] = [ax + (dx * d) / long, az + (dz * d) / long];
      let sand = 0, sea = 0;
      for (let k = 4; k < 260 && !sea; k += 2) {
        const kind = ground.kindAt(bx + nx * k, bz + nz * k);
        if (kind === SEA) sea = k;
        else if (kind === SAND) sand ||= k;
        else sand = 0;
      }
      if (!sea || !sand || sea - sand < 25) continue;
      const [cx, cz] = [bx + nx * (sand + 7), bz + nz * (sand + 7)];
      if (groups.some(([gx, gz]) => Math.hypot(gx - cx, gz - cz) < 24)) continue;
      groups.push([cx, cz]);
      for (let k = 2 + Math.floor(random() * 3); k > 0; k--) {
        const [x, z] = [cx + (random() - 0.5) * 13, cz + (random() - 0.5) * 13];
        if (x < x0 || x > x1 || z < z0 || z > z1 || ground.kindAt(x, z) !== SAND) continue;
        if (palms.some(([a, b]) => Math.hypot(a - x, b - z) < 3.2) || trees.some(([a, , b]) => Math.hypot(a - x, b - z) < 3)) continue;
        plant(x, z);
      }
    }
  }
  const out = encode({ ...map, trees, palms });
  const back = cityFrom(JSON.parse(JSON.stringify(out)));
  const { palms: _, trees: kept, ...rest } = back;
  const { trees: old, ...was } = JSON.parse(before);
  if (JSON.stringify(rest) !== JSON.stringify(was)) throw new Error('The rest of the map would change');
  writeFileSync(file, gzipSync(JSON.stringify(out), { level: 9 }));
  console.log(`${palms.length} palms (${swapped} along the avenue, ${groups.length} groups on the sand), ${kept.length} of ${old.length} other trees`);
} finally {
  await server.close();
}
