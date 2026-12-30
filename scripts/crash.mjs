/**
 * Looks for hitches while the car crashes: drives it into whatever stands there, picture by picture, and tells how long
 * the processor takes for each, what is sent to the graphics chip and which shaders are built only then.
 *
 *   node scripts/crash.mjs [map=spa] [car=rb19] [kmh=220] [turns=0.35,-0.6] [frames=110] [quality=high] [profile] [out=result.json]
 *
 * The first crash after loading counts most: whatever is made only once is made then. A shared machine makes single
 * numbers jump; what is counted (shaders, KB, draws) does not.
 */
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const { chromium } = createRequire(import.meta.url)('playwright');
const server = await createServer({ server: { port: 0, hmr: false, watch: null }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

function spy() {
  const c = (window.__count = { links: 0, kb: 0, textures: 0, draws: 0, buffers: 0, names: [] });
  const gl = WebGL2RenderingContext.prototype;
  const on = (name, f) => { const was = gl[name]; gl[name] = function (...a) { f(a, this); return was.apply(this, a); }; };
  on('linkProgram', ([p], g) => { c.links++; c.names.push((g.getAttachedShaders(p) ?? []).map((s) => /#define SHADER_NAME (.+)/.exec(g.getShaderSource(s) ?? '')?.[1]).filter(Boolean)[0] ?? '?'); });
  on('createBuffer', () => c.buffers++);
  for (const n of ['bufferData', 'bufferSubData']) on(n, (a) => {
    const data = a.find((x) => ArrayBuffer.isView(x)), length = n === 'bufferSubData' ? a[4] : a[3];
    if (data) c.kb += ((length || data.length) * data.BYTES_PER_ELEMENT) / 1024;
  });
  for (const n of ['texImage2D', 'texSubImage2D', 'texStorage2D', 'texSubImage3D']) on(n, () => c.textures++);
  for (const n of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) on(n, () => c.draws++);
  const ask = window.requestAnimationFrame.bind(window);
  let next = [], clock = 0, held = false;
  window.requestAnimationFrame = (f) => { if (held) return next.push(f); return ask(f); };
  window.__hold = () => { held = true; clock = performance.now(); };
  window.__step = () => { const now = next; next = []; clock += 1000 / 60; for (const f of now) f(clock); };
}

/** Runs in the page: one crash */
async function crash({ kmh, turn, frames }) {
  const { game, __count: c } = window, { car, driver, renderer } = game, gl = renderer.getContext(), px = new Uint8Array(4);
  game.restart();
  driver.automatic = true;
  driver.update = () => Object.assign(driver.controls, { throttle: 0.4, steer: 0, brake: 0, handbrake: 0 });
  const rows = [];
  for (let i = 0; i < frames + 12; i++) {
    if (i === 12) {
      const v = kmh / 3.6, h = turn / 2;
      car.orientation.multiply({ x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) });
      car.velocity.set(0, 0, v).applyQuaternion(car.orientation);
      car.wheels.forEach((w, k) => { car.wheelSpeeds[k] = v / w.tire.radius; });
    }
    const was = { ...c }, speed = car.speed, t = performance.now();
    window.__step();
    const ms = performance.now() - t;
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    if (i > 12) rows.push({ ms, hit: +((speed - car.speed) * 3.6).toFixed(0), links: c.links - was.links, kb: Math.round(c.kb - was.kb), textures: c.textures - was.textures, draws: c.draws - was.draws, buffers: c.buffers - was.buffers });
    // Workers and streams get a turn, as they do between two real pictures
    await new Promise((r) => setTimeout(r));
  }
  return rows;
}

try {
  const page = await browser.newPage({ viewport: { width: 320, height: 180 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.log('!', String(e)));
  await page.addInitScript((q) => localStorage.setItem('car-simulator-graphics', q), arg.quality ?? 'high');
  await page.addInitScript(spy);
  await page.goto(`http://localhost:${server.httpServer.address().port}/?map=${arg.map ?? 'spa'}&car=${arg.car ?? 'rb19'}`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.game && !document.getElementById('loading'), null, { timeout: 900000, polling: 250 });
  await page.evaluate(() => window.__hold());
  await page.evaluate(() => window.game.texturesSettled?.());
  const cdp = await page.context().newCDPSession(page), all = [];
  if ('profile' in arg) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start'); }
  for (const turn of (arg.turns ?? '0.35,-0.6').split(',').map(Number)) {
    const from = await page.evaluate(() => window.__count.names.length);
    const rows = await page.evaluate(crash, { kmh: Number(arg.kmh ?? 220), turn, frames: Number(arg.frames ?? 110) });
    const names = await page.evaluate((n) => window.__count.names.slice(n), from);
    const ms = rows.map((r) => r.ms).sort((a, b) => a - b), at = rows.findIndex((r) => r.hit > 6);
    all.push({ turn, rows });
    console.log(`turn ${turn}: first hit at picture ${at}; ms median ${ms[ms.length >> 1].toFixed(1)}, 95 % ${ms[Math.floor(ms.length * 0.95)].toFixed(1)}, worst ${ms[ms.length - 1].toFixed(1)}; shaders built ${names.length} ${names.join(' ')}`);
    rows.map((r, i) => ({ i, ...r })).sort((a, b) => b.ms - a.ms).slice(0, 6).forEach((r) => console.log(`   #${r.i} ${r.ms.toFixed(1)} ms  -${r.hit} km/h  ${r.links} shaders  ${r.kb} KB  ${r.textures} textures  ${r.buffers} new buffers  ${r.draws} draws`));
  }
  if ('profile' in arg) {
    const { profile } = await cdp.send('Profiler.stop'), own = new Map(), node = new Map(profile.nodes.map((n) => [n.id, n]));
    profile.samples.forEach((id, i) => { const { functionName: f, url, lineNumber } = node.get(id).callFrame, k = `${f || '-'} ${url.split('/').pop().split('?')[0]}:${lineNumber + 1}`; own.set(k, (own.get(k) ?? 0) + profile.timeDeltas[i] / 1000); });
    [...own].sort((a, b) => b[1] - a[1]).slice(0, 30).forEach(([k, ms]) => console.log(`${ms.toFixed(0).padStart(7)} ms  ${k}`));
  }
  if (arg.out) writeFileSync(arg.out, JSON.stringify(all));
} finally { await browser.close(); await server.close(); }
