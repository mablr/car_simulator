/**
 * Opens every map with a real browser, in Low and in High, drives a few pictures far and says what is wrong: errors
 * of the page, shaders that do not compile, files that are missing, and programs that read more than 16 textures,
 * which many phones and the software renderer refuse. Ends with 1 if anything is.
 *
 *   npm run smoke -- [maps=cite,spa] [quality=low,high] [size=480x270] [frames=6] [dist] [shots=folder] [wait=seconds to start]
 *
 * With `dist` it opens what `npm run build` made, over the server of the game, instead of the sources.
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';

const MAX_SAMPLERS = 16;
const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const maps = (arg.maps ?? 'cite,copacabana,portugal,spa,test').split(',');
const qualities = (arg.quality ?? 'low,high').split(',');
const [width, height] = (arg.size ?? '480x270').split('x').map(Number);
const frames = Number(arg.frames ?? 6);

const load = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = load('playwright')); } catch {
  console.error('This needs Playwright: npm install --no-save playwright && npx playwright install chromium');
  process.exit(1);
}

/** Serves the sources or the finished build, and says where */
async function serve() {
  if ('dist' in arg) {
    if (!existsSync('dist/index.html')) throw new Error('There is no dist folder: npm run build first');
    const { createAppServer } = await import('../server/index.mjs');
    const app = createAppServer({ port: 0, host: '127.0.0.1' });
    const { port } = await app.start();
    return { port, close: () => app.close() };
  }
  const { createServer } = await import('vite');
  const server = await createServer({ server: { port: 0, hmr: false, watch: null }, logLevel: 'error' });
  await server.listen();
  return { port: server.httpServer.address().port, close: () => server.close() };
}

/** Runs in the page before the game: remembers every program it makes. That works with the finished build as well. */
function spy() {
  const made = (window.__programs = []);
  const gl = WebGL2RenderingContext.prototype;
  const link = gl.linkProgram;
  gl.linkProgram = function (program) { made.push({ gl: this, program }); return link.call(this, program); };
}

/** Runs in the page: looks at each program that is still there */
function look(limit) {
  const problems = [];
  let programs = 0, most = 0, mostName = '';
  for (const { gl, program } of window.__programs) {
    if (!gl.isProgram(program)) continue;
    programs++;
    const source = (gl.getAttachedShaders(program) ?? []).map((s) => gl.getShaderSource(s) ?? '').join('\n');
    const name = /#define SHADER_NAME (.+)/.exec(source)?.[1] ?? 'unnamed';
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { problems.push(`${name} does not link: ${gl.getProgramInfoLog(program)}`); continue; }
    const kinds = new Set(Object.getOwnPropertyNames(WebGL2RenderingContext).filter((n) => /SAMPLER_(2D|3D|CUBE)/.test(n)).map((n) => gl[n]));
    const textures = [];
    let samplers = 0;
    for (let i = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) {
      const u = gl.getActiveUniform(program, i);
      if (kinds.has(u.type)) { samplers += u.size; textures.push(u.name); }
    }
    if (samplers > most) { most = samplers; mostName = `${name}: ${textures.join(' ')}`; }
    if (samplers > limit) problems.push(`${name} reads ${samplers} textures, ${limit} is the most: ${textures.join(' ')}`);
  }
  return { problems, programs, most, mostName };
}

/** Runs in the page: waits for so many pictures */
async function pictures(count) {
  for (let i = 0; i < count; i++) await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
}

const site = await serve();
const browser = await chromium.launch({ args: arg.gpu ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let failed = 0;
if (arg.shots) mkdirSync(arg.shots, { recursive: true });
try {
  for (const map of maps) for (const quality of qualities) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const problems = new Set();
    page.on('pageerror', (e) => problems.add(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|Failed to load resource/.test(m.text())) problems.add(m.text().slice(0, 1500)); });
    // The race server and the icon are not part of what is tried here
    page.on('response', (r) => { if (r.status() >= 400 && !/favicon|\/api\//.test(r.url())) problems.add(`${r.status()} ${r.url()}`); });
    await page.addInitScript(spy);
    await page.addInitScript((q) => { localStorage.setItem('car-simulator-graphics', q); }, quality);
    const began = Date.now();
    let seen;
    try {
      await page.goto(`http://localhost:${site.port}/?map=${map}`, { waitUntil: 'commit' });
      await page.waitForFunction(() => document.querySelector('#hud #speed') && !document.getElementById('loading'), null, { timeout: Number(arg.wait ?? 240) * 1000, polling: 250 });
      await page.evaluate(pictures, frames);
      const picture = await page.screenshot({ timeout: 120000, path: arg.shots && `${arg.shots}/${map}-${quality}.png` });
      // The cockpit has materials of its own
      await page.keyboard.press('KeyC');
      await page.evaluate(pictures, frames);
      seen = await page.evaluate(look, MAX_SAMPLERS);
      for (const p of seen.problems) problems.add(p);
      // A picture of nothing packs to next to nothing
      if (picture.length < width * height / 8) problems.add(`There is hardly anything in the picture (${picture.length} bytes)`);
    } catch (e) {
      problems.add(String(e));
    }
    const facts = seen ? `${seen.programs} programs, at most ${seen.most} textures in one` : 'did not start';
    console.log(`${problems.size ? 'FAIL' : 'ok  '} ${map} ${quality}: ${facts}, ${((Date.now() - began) / 1000).toFixed(0)} s`);
    if (seen?.most >= MAX_SAMPLERS) console.log(`     ${seen.mostName}`);
    for (const p of problems) console.log(`  ! ${p}`);
    failed += problems.size ? 1 : 0;
    await page.close();
  }
} finally {
  await browser.close();
  await site.close();
}
process.exit(failed ? 1 : 0);
