/**
 * Compiles the shaders of the final picture, of the sky and of the water in a tiny scene of their own, without a map: half a
 * minute instead of some, so that it can run after every change to them. Ends with 1 if any fails.
 *
 *   npm run shaders
 */
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const server = await createServer({ server: { port: 0, hmr: false, watch: null }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const wrong = [];
try {
  const page = await browser.newPage({ viewport: { width: 256, height: 144 } });
  page.on('console', (m) => { if (m.type() === 'error') wrong.push(m.text()); });
  page.on('pageerror', (e) => wrong.push(String(e.stack ?? e)));
  await page.route('**/blank.html', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><canvas id="c" width="256" height="144"></canvas>' }));
  await page.goto(`http://localhost:${server.httpServer.address().port}/blank.html`);
  for (const fine of [false, true]) {
    // three.js keeps what was set up for the last quality
    await page.reload();
    const { programs, most, error } = await page.evaluate(async (f) => (await import('/scripts/shaders.page.ts')).run(f), fine);
    if (error) wrong.push(`WebGL error ${error}`);
    if (most > 16) wrong.push(`a program reads ${most} textures, 16 at most`);
    console.log(`${fine ? 'high' : 'low'}: ${programs} programs, at most ${most} textures in one`);
  }
} finally {
  await browser.close();
  await server.close();
}
for (const w of new Set(wrong)) console.error(w.slice(0, 2500));
process.exit(wrong.length ? 1 : 0);
