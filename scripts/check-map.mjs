/**
 * Try a .carmap file without opening the game:
 *   npm run check-map -- my-town.carmap
 * Lists what is wrong or odd, and draws the finished map seen from above into my-town.svg.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const file = process.argv[2];
if (!file) {
  console.error('Usage: npm run check-map -- my-town.carmap');
  process.exit(1);
}
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
try {
  const { build } = await server.ssrLoadModule('/src/world/carmap.ts');
  const odd = [];
  const map = build(JSON.parse(readFileSync(file, 'utf8')), (text) => odd.push(text));
  for (const text of odd) console.log(`Odd: ${text}`);
  const [x0, z0, x1, z1] = map.bounds;
  const size = (l) => l.length;
  console.log(`Fine. ${Math.round(x1 - x0)} x ${Math.round(z1 - z0)} m, ${size(map.streets)} roads for cars, ${map.buildings.filter((b) => b.s !== 'wall').length} buildings, ${size(map.trees)} trees, ${size(map.cars)} parked cars, ${size(map.lamps)} lamps`);
  const source = JSON.parse(readFileSync(file, 'utf8'));
  if (source.relief) {
    const { area: [w, s, e, n], columns, rows, heights } = source.relief;
    const spot = (h) => {
      const k = heights.indexOf(h);
      const digits = source.units === 'metres' ? 0 : 5;
      return `${h} m at [${(w + ((k % columns) * (e - w)) / (columns - 1)).toFixed(digits)}, ${(n - (Math.floor(k / columns) * (n - s)) / (rows - 1)).toFixed(digits)}]`;
    };
    const [low, high] = heights.reduce(([a, b], h) => [Math.min(a, h), Math.max(b, h)], [Infinity, -Infinity]);
    console.log(`Relief: lowest ${spot(low)}, highest ${spot(high)}. Is that right?`);
  }
  // +X is west in the game, so it points left here
  const path = (rings) => rings.map((r) => `M${r.map((v, i) => (i & 1 ? (z1 - v).toFixed(1) : (x1 - v).toFixed(1))).join(' ')}Z`).join('');
  const color = { asphalt: '#777', sett: '#998', fan: '#998', stream: '#59b', park: '#ba8', plaza: '#ddc', walk: '#ccc', kerb: '#eee' };
  const draw = (list, fill) => `<path fill="${fill}" fill-rule="evenodd" d="${list.map((s) => path(s.p)).join('')}"/>`;
  const dots = (list, r, fill, z = 1) => `<g fill="${fill}">${list.map((p) => `<circle cx="${(x1 - p[0]).toFixed(1)}" cy="${(z1 - p[z]).toFixed(1)}" r="${r}"/>`).join('')}</g>`;
  // Hills lit from the north-west, in squares of about 8 m
  const { x0: rx, z0: rz, step, columns, heights } = map.relief;
  const every = Math.max(1, Math.round(8 / step));
  const at = (i, j) => heights[j * columns + i];
  const rows = heights.length / columns;
  const shade = [];
  for (let j = 0; j + every < rows; j += every) for (let i = 0; i + every < columns; i += every) {
    const light = (at(i, j) - at(i + every, j) + at(i, j) - at(i, j + every)) / (every * step);
    if (Math.abs(light) < 0.04) continue;
    const d = every * step;
    shade.push(`<path fill="${light > 0 ? '#fff' : '#000'}" opacity="${Math.min(0.5, Math.abs(light)).toFixed(2)}" d="M${(x1 - rx - i * step - d).toFixed(0)} ${(z1 - rz - j * step - d).toFixed(0)}h${d}v${d}h-${d}z"/>`);
  }
  const svg = file.replace(/(\.\w+)?$/, '.svg');
  writeFileSync(svg, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${x1 - x0} ${z1 - z0}"><rect width="100%" height="100%" fill="#bcd0a0"/>${shade.join('')}${
    Object.entries(color).map(([k, fill]) => draw(map.surfaces.filter((s) => s.k === k), fill)).join('')}${
    draw(map.buildings, '#a54')}${draw(map.buildings.filter((b) => ['church', 'gothic', 'hall', 'civic'].includes(b.s)), '#739')}${dots(map.trees, 1.6, '#3835', 2)}${dots(map.cars, 1.2, '#22c')}${dots([[map.start.x, map.start.z]], 6, '#f0f')}</svg>`);
  console.log(`Drawn in ${svg}: north is up and hills are lit from the north-west. The start is the pink dot, churches and public buildings are purple.`);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await server.close();
}
