/**
 * Measures what a frame costs, map by map: draw calls and triangles of every pass, milliseconds on the processor,
 * and milliseconds of drawing. Without a graphics card the browser draws in software: those last numbers then say
 * nothing about a real card in themselves, but two versions of the game can be compared with them.
 *
 *   npm run bench -- [maps=cite,spa] [size=960x540] [frames=40] [out=before.json] [against=before.json] [shots=folder] [pack=always]
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const maps = (arg.maps ?? 'cite,copacabana,portugal,spa,test').split(',');
const [width, height] = (arg.size ?? '960x540').split('x').map(Number);
const frames = Number(arg.frames ?? 40);
const quality = arg.quality ?? 'high';

const load = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = load('playwright')); } catch {
  console.error('This needs Playwright: npm install --no-save playwright && npx playwright install chromium');
  process.exit(1);
}

const server = await createServer({ server: { port: 0, hmr: false, watch: null }, logLevel: 'error' });
await server.listen();
const address = `http://localhost:${server.httpServer.address().port}/`;
const browser = await chromium.launch({ args: arg.gpu ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

/** Runs in the page before the game: counts every draw, and stops the game's own clock */
function spy() {
  const tally = { on: false, passes: {}, stack: ['other'], uploads: 0, uniforms: 0, programs: 0 };
  window.__tally = tally;
  const gl = WebGL2RenderingContext.prototype;
  const count = (name, vertices) => {
    const was = gl[name];
    gl[name] = function (...a) {
      if (tally.on) {
        const p = (tally.passes[tally.stack.at(-1)] ??= { calls: 0, triangles: 0 });
        p.calls++;
        if (a[0] === this.TRIANGLES) p.triangles += vertices(a) / 3;
      }
      return was.apply(this, a);
    };
  };
  count('drawArrays', (a) => a[2]);
  count('drawElements', (a) => a[1]);
  count('drawArraysInstanced', (a) => a[2] * a[3]);
  count('drawElementsInstanced', (a) => a[1] * a[4]);
  for (const n of ['bufferData', 'bufferSubData']) {
    const was = gl[n];
    gl[n] = function (...a) {
      if (tally.on) {
        const data = a.find((x) => ArrayBuffer.isView(x));
        const length = n === 'bufferSubData' ? a[4] : a[3];
        if (data) tally.uploads += (length || data.length) * data.BYTES_PER_ELEMENT;
      }
      return was.apply(this, a);
    };
  }
  for (const n of Object.getOwnPropertyNames(gl)) {
    if (!/^uniform\d|^uniformMatrix/.test(n)) continue;
    const was = gl[n];
    gl[n] = function (...a) { if (tally.on) tally.uniforms++; return was.apply(this, a); };
  }
  const use = gl.useProgram;
  gl.useProgram = function (p) { if (tally.on) tally.programs++; return use.call(this, p); };
}

/** Runs in the page: drives, frame by frame, and measures */
async function drive({ frames, warm }) {
  const { game, __tally: tally } = window;
  const { renderer, car, driver, lens, living, world } = game;
  const gl = renderer.getContext();
  const ctx = window.__step;
  const wrap = (object, name, tag) => {
    if (!object?.[name]) return;
    const was = object[name];
    object[name] = function (...a) {
      tally.stack.push(typeof tag === 'function' ? tag(a) : tag);
      try { return was.apply(this, a); } finally { tally.stack.pop(); }
    };
  };
  wrap(renderer.shadowMap, 'render', 'shadows');
  wrap(renderer, 'render', () => (tally.stack.at(-1) === 'other' ? 'picture' : tally.stack.at(-1)));
  wrap(game.mirror, 'update', 'cube mirror');
  wrap(living, 'updateReflections', 'water mirror');
  if (lens) for (const p of ['gather', 'smooth', 'occlude', 'occludeSmooth', 'shrinkFirst', 'shrink', 'spread', 'meter', 'show', 'enlarge', 'bloomExtract', 'bloomDown', 'bloomBlur']) if (lens[p]) wrap(lens[p], 'run', 'lens');
  const px = new Uint8Array(4);
  const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  driver.automatic = true;
  driver.update = () => { driver.controls.throttle = 0.55; driver.controls.steer = Math.sin(performance.now() / 900) * 0.05; driver.controls.brake = 0; driver.controls.handbrake = 0; };
  const cpu = [], gpu = [], ticks = [];
  const tick = game.tick;
  const step = () => { const t = performance.now(); ctx(); const m = performance.now(); finish(); return [m - t, performance.now() - m]; };
  for (let i = 0; i < warm; i++) step();
  tally.on = true;
  for (let i = 0; i < frames; i++) {
    const [c, g] = step();
    cpu.push(c); gpu.push(g);
    // The graphics chip only answers questions between two frames
    await new Promise((r) => setTimeout(r));
  }
  tally.on = false;
  for (let i = 0; i < 60; i++) { const t = performance.now(); tick(1 / 60); ticks.push(performance.now() - t); }
  const mid = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  const passes = {};
  for (const [k, p] of Object.entries(tally.passes)) passes[k] = { calls: p.calls / frames, triangles: Math.round(p.triangles / frames) };
  let objects = 0, casters = 0;
  game.scene.traverse((o) => { objects++; if (o.isMesh && o.castShadow) casters++; });
  return {
    cpu: mid(cpu), draw: mid(gpu), tick: mid(ticks), passes, objects, casters,
    uploadsKB: tally.uploads / frames / 1024, uniforms: tally.uniforms / frames, switches: tally.programs / frames,
    programs: renderer.info.programs.length, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures,
    speed: car.speed * 3.6, trees: !!world.trees,
  };
}

const results = {};
try {
  for (const map of maps) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const problems = [];
    page.on('pageerror', (e) => problems.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|ERR_|404/.test(m.text())) problems.push(m.text().slice(0, 1500)); });
    await page.addInitScript((q) => { localStorage.setItem('car-simulator-graphics', q); }, quality);
    if (arg.pack) await page.addInitScript((v) => localStorage.setItem('car-simulator-pack', v), arg.pack);
    await page.addInitScript(spy);
    // The game asks for its frames; from here on it gets them when we say so, 1/60 s apart
    await page.addInitScript(() => {
      const ask = window.requestAnimationFrame.bind(window);
      let next = [], clock = 0, held = false;
      window.requestAnimationFrame = (f) => { if (held) return next.push(f); return ask(f); };
      window.__hold = () => { held = true; clock = performance.now(); };
      window.__step = () => { const now = next; next = []; clock += 1000 / 60; for (const f of now) f(clock); return now.length; };
    });
    const began = Date.now();
    await page.goto(`${address}?map=${map}${arg.car ? `&car=${arg.car}` : ''}`, { waitUntil: 'commit' });
    await page.waitForFunction(() => window.game && !document.getElementById('loading'), null, { timeout: 240000, polling: 250 });
    const loaded = (Date.now() - began) / 1000;
    await page.evaluate(() => window.__hold());
    await page.evaluate(() => window.game.texturesSettled?.());
    await page.waitForTimeout(1500);
    const r = await page.evaluate(drive, { frames, warm: 12 });
    results[map] = { ...r, loaded, problems };
    if (arg.shots) {
      mkdirSync(arg.shots, { recursive: true });
      await page.screenshot({ path: `${arg.shots}/${map}.png` });
    }
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}

const before = arg.against ? JSON.parse(readFileSync(arg.against, 'utf8')) : undefined;
const sum = (r, k) => Object.values(r.passes).reduce((s, p) => s + p[k], 0);
for (const [map, r] of Object.entries(results)) {
  const b = before?.[map];
  const line = (name, now, was, digits = 1) => console.log(`  ${name.padEnd(20)}${now.toFixed(digits).padStart(12)}${was === undefined ? '' : `${was.toFixed(digits).padStart(12)}   x${(was / Math.max(now, 1e-6)).toFixed(2)}`}`);
  console.log(`\n${map}: ready in ${r.loaded.toFixed(1)} s, ${r.speed.toFixed(0)} km/h, ${r.programs} programs, ${r.textures} textures, ${r.objects} objects`);
  line('processor, ms', r.cpu, b?.cpu, 2);
  line('  simulation, ms', r.tick, b?.tick, 2);
  line('drawing, ms', r.draw, b?.draw, 1);
  line('draw calls', sum(r, 'calls'), b && sum(b, 'calls'));
  line('triangles', sum(r, 'triangles'), b && sum(b, 'triangles'), 0);
  line('uniforms set', r.uniforms, b?.uniforms, 0);
  line('sent to card, KB', r.uploadsKB, b?.uploadsKB);
  for (const [k, p] of Object.entries(r.passes)) console.log(`    ${k.padEnd(16)}${p.calls.toFixed(1).padStart(8)} calls${String(p.triangles).padStart(12)} triangles`);
  for (const p of new Set(r.problems)) console.log(`  ! ${p}`);
}
if (arg.out) writeFileSync(arg.out, JSON.stringify(results, null, 1));
