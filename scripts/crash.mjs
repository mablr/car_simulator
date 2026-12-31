/**
 * Looks for hitches while the car crashes: drives it into whatever stands there, picture by picture, and tells how long
 * the processor takes for each, what is sent to the graphics chip and which shaders are built only then.
 *
 *   npm run crash -- [map=spa] [car=rb19] [kmh=220] [turns=0.35,-0.6] [frames=110] [quality=high] [profile] [who] [late] [out=result.json]
 *
 * who: tells what the uploads of the worst pictures belong to. profile: where the time goes, over all pictures and, on its
 * own, in those right after the first hit. late: as after minutes of driving, when the browser has thrown away the code that
 * has not been run for a while.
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
  // What was sent, by the array it came from, since the last time it was emptied
  const sent = (window.__sent = new Map());
  const note = (data, kb, what) => { const e = sent.get(data) ?? { kb: 0, times: 0, what }; e.kb += kb; e.times++; sent.set(data, e); };
  const gl = WebGL2RenderingContext.prototype;
  const on = (name, f) => { const was = gl[name]; gl[name] = function (...a) { f(a, this); return was.apply(this, a); }; };
  // Without a name it goes by its kind and what has been switched on for it
  const title = (source) => /#define SHADER_NAME (\S+)/.exec(source)?.[1] ?? `${/#define SHADER_TYPE (\S+)/.exec(source)?.[1] ?? '?'}[${[...source.matchAll(/^#define ((?:USE|HAS|FLAT|DOUBLE|FLIP|OPAQUE|INSTANC|ALPHA)\w*)/gm)].map((m) => m[1]).join(' ')}]${source.length}`;
  on('linkProgram', ([p], g) => { c.links++; c.names.push(title(g.getShaderSource((g.getAttachedShaders(p) ?? [])[1]) ?? '')); });
  on('createBuffer', () => c.buffers++);
  for (const n of ['bufferData', 'bufferSubData']) on(n, (a) => {
    const data = a.find((x) => ArrayBuffer.isView(x)), length = n === 'bufferSubData' ? a[4] : a[3];
    if (!data) return;
    const kb = ((length || data.length) * data.BYTES_PER_ELEMENT) / 1024;
    c.kb += kb;
    note(data, kb, n);
  });
  for (const n of ['texImage2D', 'texSubImage2D', 'texStorage2D', 'texSubImage3D']) on(n, (a) => {
    c.textures++;
    const data = a.find((x) => x && typeof x === 'object');
    if (data) note(data, (data.byteLength ?? data.width * data.height * 4) / 1024, `${n} ${n === 'texImage2D' ? `${a[3]}x${a[4]}` : a.slice(2, 6).join(' ')}`);
  });
  for (const n of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) on(n, () => c.draws++);
  const ask = window.requestAnimationFrame.bind(window);
  let next = [], clock = 0, held = false;
  window.requestAnimationFrame = (f) => { if (held) return next.push(f); return ask(f); };
  window.__hold = () => { held = true; clock = performance.now(); };
  window.__step = () => { const now = next; next = []; clock += 1000 / 60; for (const f of now) f(clock); };
}

/** Runs in the page: names for the arrays that were sent */
function owners(sent) {
  const name = new Map(), path = (o) => { const p = []; for (let x = o; x && p.length < 4; x = x.parent) p.unshift(x.name || x.type); return p.join('/'); };
  window.game.scene.traverse((o) => {
    const g = o.geometry;
    if (g) for (const [k, a] of [...Object.entries(g.attributes), ['index', g.index], ['instanceMatrix', o.instanceMatrix], ['instanceColor', o.instanceColor]]) {
      const array = a?.array ?? a?.data?.array;
      if (array && !name.has(array)) name.set(array, `${path(o)} .${k} ${o.isBatchedMesh ? 'batched' : o.isInstancedMesh ? 'instanced' : ''} v${g.attributes.position?.count}`);
    }
    for (const k of ['_matricesTexture', '_indirectTexture', '_colorsTexture']) if (o[k]) name.set(o[k].image.data, `${path(o)} ${k}`);
    for (const m of [o.material].flat()) for (const u of [...Object.values(m ?? {}), ...Object.values(m?.uniforms ?? {}).map((x) => x?.value)]) if (u?.isTexture && u.image) name.set(u.image.data ?? u.image, `texture ${u.name || path(o)}`);
  });
  return [...sent].map(([data, e]) => ({ ...e, who: name.get(data) ?? `? ${data.constructor.name} ${data.length ?? `${data.width}x${data.height}`}` }));
}

/** Runs in the page: one crash */
async function crash({ kmh, turn, frames, who }) {
  const { game, __count: c } = window, { car, driver, renderer } = game, gl = renderer.getContext(), px = new Uint8Array(4);
  game.restart();
  driver.automatic = true;
  driver.update = () => Object.assign(driver.controls, { throttle: 0.4, steer: 0, brake: 0, handbrake: 0 });
  const rows = [];
  for (let i = 0; i < frames + 12; i++) {
    if (i === 12) {
      const v = kmh / 3.6, h = turn / 2;
      car.orientation.multiply(car.orientation.clone().set(0, Math.sin(h), 0, Math.cos(h)));
      car.velocity.set(0, 0, v).applyQuaternion(car.orientation);
      car.wheels.forEach((w, k) => { car.wheelSpeeds[k] = v / w.tire.radius; });
    }
    window.__sent.clear();
    const was = { ...c }, speed = car.speed, t = performance.now();
    window.__step();
    const ms = performance.now() - t;
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    if (i > 12) rows.push({ ms, hit: +((speed - car.speed) * 3.6).toFixed(0), links: c.links - was.links, kb: Math.round(c.kb - was.kb), textures: c.textures - was.textures, draws: c.draws - was.draws, buffers: c.buffers - was.buffers, at: t, sent: who ? window.__owners(window.__sent) : undefined });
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
  await page.addInitScript(`window.__owners = ${owners}`);
  await page.goto(`http://localhost:${server.httpServer.address().port}/?map=${arg.map ?? 'spa'}&car=${arg.car ?? 'rb19'}`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.game && !document.getElementById('loading'), null, { timeout: 900000, polling: 250 });
  await page.evaluate(() => window.__hold());
  console.log(`${arg.map ?? 'spa'} ready after ${(performance.now() / 1000).toFixed(0)} s`);
  await page.evaluate(() => window.game.texturesSettled?.());
  const cdp = await page.context().newCDPSession(page), all = [];
  if ('late' in arg) for (let i = 0; i < 12; i++) await cdp.send('HeapProfiler.collectGarbage');
  let zero = 0;
  if ('profile' in arg) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start'); zero = await page.evaluate(() => { const t = performance.now(); (function __mark() { while (performance.now() < t + 12); })(); return t; }); }
  for (const turn of (arg.turns ?? '0.35,-0.6').split(',').map(Number)) {
    const from = await page.evaluate(() => window.__count.names.length);
    const rows = await page.evaluate(crash, { kmh: Number(arg.kmh ?? 220), turn, frames: Number(arg.frames ?? 110), who: 'who' in arg });
    const names = await page.evaluate((n) => window.__count.names.slice(n), from);
    const ms = rows.map((r) => r.ms).sort((a, b) => a - b), at = rows.findIndex((r) => r.hit > 6);
    all.push({ turn, rows });
    console.log(`turn ${turn}: first hit at picture ${at}; ms median ${ms[ms.length >> 1].toFixed(1)}, 95 % ${ms[Math.floor(ms.length * 0.95)].toFixed(1)}, worst ${ms[ms.length - 1].toFixed(1)}; shaders built ${names.length} ${names.join(' ')}; new buffers ${rows.reduce((n, r) => n + r.buffers, 0)}; most sent in one ${Math.max(...rows.map((r) => r.kb))} KB`);
    rows.map((r, i) => ({ i, ...r })).sort((a, b) => b.ms - a.ms).slice(0, 6).forEach((r) => console.log(`   #${r.i} ${r.ms.toFixed(1)} ms  -${r.hit} km/h  ${r.links} shaders  ${r.kb} KB  ${r.textures} textures  ${r.buffers} new buffers  ${r.draws} draws`));
    if ('who' in arg) rows.forEach((r, i) => r.sent.filter((e) => e.what === 'bufferData').forEach((e) => console.log(`   new in picture ${i}: ${e.kb.toFixed(1)} KB ${e.who}`)));
    if ('who' in arg) for (const i of [...new Set([at - 2, at, at + 1, at + 4])].filter((i) => rows[i])) {
      console.log(`   sent in picture ${i}, ${rows[i].ms.toFixed(0)} ms:`);
      rows[i].sent.sort((a, b) => b.kb - a.kb).slice(0, 25).forEach((e) => console.log(`${e.kb.toFixed(0).padStart(9)} KB ${String(e.times).padStart(3)} x ${e.what}  ${e.who}`));
    }
  }
  if ('profile' in arg) {
    const { profile } = await cdp.send('Profiler.stop'), node = new Map(profile.nodes.map((n) => [n.id, n]));
    // Moments of the samples on the clock of the page
    const when = []; let t = profile.startTime / 1000;
    profile.samples.forEach((_, i) => when.push(t += profile.timeDeltas[i] / 1000));
    const shift = zero - when[profile.samples.findIndex((id) => node.get(id).callFrame.functionName === '__mark')];
    const parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const label = (id) => { const { functionName: f, url, lineNumber } = node.get(id).callFrame; return `${f || '-'} ${url.split('/').pop().split('?')[0]}:${lineNumber + 1}`; };
    const table = (title, spans) => {
      const own = new Map(), whole = new Map(); let sum = 0;
      profile.samples.forEach((id, i) => {
        const at = when[i] + shift, ms = profile.timeDeltas[i] / 1000;
        if (spans && !spans.some(([a, b]) => at >= a && at <= b)) return;
        sum += ms;
        own.set(label(id), (own.get(label(id)) ?? 0) + ms);
        const seen = new Set();
        for (let x = id; x !== undefined; x = parent.get(x)) { const k = label(x); if (!seen.has(k)) { seen.add(k); whole.set(k, (whole.get(k) ?? 0) + ms); } }
      });
      console.log(`${title}: ${sum.toFixed(0)} ms`);
      const mine = [...whole].filter(([k]) => !/chunk|three|webgl|:0$|program\)|root\)|-:|crash\.mjs/i.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 60);
      const best = [...own].sort((a, b) => b[1] - a[1]).slice(0, 45);
      for (let i = 0; i < Math.max(mine.length, best.length); i++) console.log(`${(best[i]?.[1] ?? 0).toFixed(1).padStart(8)} ${(best[i]?.[0] ?? '').padEnd(52).slice(0, 52)} | ${(mine[i]?.[1] ?? 0).toFixed(1).padStart(8)} ${mine[i]?.[0] ?? ''}`);
    };
    const span = (rows, from, to) => rows.slice(Math.max(0, from), Math.max(0, to)).map((r) => [r.at, r.at + r.ms]);
    console.log('own time (left), with what it calls (right)');
    table('all', undefined);
    for (const { turn, rows } of all) {
      const at = rows.findIndex((r) => r.hit > 6);
      if (at < 0) continue;
      table(`turn ${turn}, 8 pictures before`, span(rows, at - 9, at - 1));
      table(`turn ${turn}, the hit and 7 pictures after`, span(rows, at, at + 8));
    }
  }
  if (arg.out) writeFileSync(arg.out, JSON.stringify(all));
} finally { await browser.close(); await server.close(); }
