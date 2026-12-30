/**
 * Weighs what the game keeps on the graphics card, map by map: every texture, drawing sheet and buffer, by who made it.
 * The sizes are what the calls ask for; a real card adds its own padding.
 *
 *   node scripts/memory.mjs [maps=cite,spa] [quality=high] [car=...] [top=25] [pack=never] [out=memory.json] [cache=folder for vite, where several checkouts share node_modules]
 */
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const maps = (arg.maps ?? 'cite,copacabana,portugal,spa,test').split(',');
const { chromium } = createRequire(import.meta.url)('playwright');

/** Runs in the page before the game: keeps account of what is asked of the card */
function account() {
  const gl = WebGL2RenderingContext.prototype;
  const bound = new WeakMap(); // context -> what is bound where
  const at = (g) => { let b = bound.get(g); if (!b) bound.set(g, (b = { unit: 0, tex: {}, buf: {} })); return b; };
  const kept = { textures: new Map(), buffers: new Map(), sheets: new Map() };
  window.__kept = kept;
  window.__started = performance.now();
  const hook = (name, f) => { const was = gl[name]; if (was) gl[name] = function (...a) { f.call(this, a); return was.apply(this, a); }; };
  hook('activeTexture', function (a) { at(this).unit = a[0]; });
  hook('bindTexture', function (a) { at(this).tex[`${at(this).unit}:${a[0]}`] = a[1]; });
  hook('bindBuffer', function (a) { at(this).buf[a[0]] = a[1]; });
  hook('bindRenderbuffer', function (a) { at(this).sheet = a[1]; });
  const BYTES = { // by internal format
    [0x8058]: 4, [0x8C43]: 4, [0x8229]: 1, [0x822B]: 2, [0x881A]: 8, [0x822D]: 2, [0x822F]: 4, [0x8814]: 16, [0x822E]: 4, [0x8230]: 8, [0x8C3A]: 4, [0x8059]: 4,
    [0x81A6]: 4, [0x81A5]: 2, [0x8CAC]: 4, [0x88F0]: 4, [0x1908]: 4, [0x1907]: 4, [0x8D70]: 16, [0x8236]: 4, [0x8051]: 4, [0x8C41]: 4, [0x8C3D]: 4, [0x1903]: 1, [0x8227]: 2,
    [0x8E8C]: 1, [0x8E8D]: 1, [0x93B0]: 1, [0x93D0]: 1, [0x8E8F]: 1, [0x83F1]: 0.5, [0x8C4D]: 0.5, [0x83F3]: 1, [0x8C4F]: 1,
  };
  const unknown = new Set();
  window.__unknown = unknown;
  const size = (f) => { if (BYTES[f] === undefined) unknown.add(f.toString(16)); return BYTES[f] ?? 4; };
  const target = (t) => (t >= 0x8515 && t <= 0x851A ? 0x8513 : t);
  const current = (g, t) => at(g).tex[`${at(g).unit}:${target(t)}`];
  const store = (g, a, deep) => {
    const [t, levels, format, w, h, d = 1] = a;
    let texels = 0;
    for (let i = 0; i < levels; i++) texels += Math.max(1, w >> i) * Math.max(1, h >> i) * (deep && t === g.TEXTURE_3D ? Math.max(1, d >> i) : d);
    if (t === g.TEXTURE_CUBE_MAP) texels *= 6;
    kept.textures.set(current(g, t), { w, h, d, levels, format: format.toString(16), bytes: texels * size(format) });
  };
  hook('texStorage2D', function (a) { store(this, a); });
  hook('texStorage3D', function (a) { store(this, a, true); });
  const image = (g, t, level, format, w, h) => {
    const key = current(g, t);
    const was = kept.textures.get(key) ?? { w: 0, h: 0, d: 1, levels: 0, format: format.toString(16), bytes: 0, parts: {} };
    if (!was.parts) return;
    was.parts[`${t}:${level}`] = w * h * size(format);
    if (level === 0) Object.assign(was, { w, h });
    was.bytes = Object.values(was.parts).reduce((x, y) => x + y, 0);
    was.levels = Math.max(was.levels, level + 1);
    kept.textures.set(key, was);
  };
  hook('texImage2D', function (a) { if (a.length >= 9) image(this, a[0], a[1], a[2], a[3], a[4]); else image(this, a[0], a[1], a[2], a[5].width, a[5].height); });
  hook('compressedTexImage2D', function (a) { image(this, a[0], a[1], a[2], a[3], a[4]); });
  hook('generateMipmap', function (a) { const k = kept.textures.get(current(this, a[0])); if (k?.parts && k.levels === 1) { k.bytes *= 4 / 3; k.levels = 99; } });
  hook('bufferData', function (a) { kept.buffers.set(at(this).buf[a[0]], typeof a[1] === 'number' ? a[1] : a[1].byteLength); });
  hook('renderbufferStorage', function (a) { kept.sheets.set(at(this).sheet, { w: a[2], h: a[3], samples: 1, bytes: a[2] * a[3] * size(a[1]) }); });
  hook('renderbufferStorageMultisample', function (a) { kept.sheets.set(at(this).sheet, { w: a[3], h: a[4], samples: a[1], bytes: a[3] * a[4] * size(a[2]) * Math.max(1, a[1]) }); });
  hook('deleteTexture', function (a) { kept.textures.delete(a[0]); });
  hook('deleteBuffer', function (a) { kept.buffers.delete(a[0]); });
  hook('deleteRenderbuffer', function (a) { kept.sheets.delete(a[0]); });
  // Who made each canvas
  const make = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, ...rest) {
    const e = make.call(this, tag, ...rest);
    if (String(tag).toLowerCase() === 'canvas') e.__maker = new Error().stack.split('\n').slice(2, 7).map((l) => l.trim().replace(/^at /, '').replace(/https?:\/\/[^/]+\//, '').replace(/\?[^:]*/, '')).join(' < ');
    return e;
  };
}

/** Runs in the page: puts names to the sizes */
async function weigh() {
  const { renderer, scene, lens } = window.game;
  const kept = window.__kept;
  const of = new Map();
  const seen = new Set();
  const note = (t, who) => {
    if (!t?.isTexture) return;
    const gl = renderer.properties.get(t).__webglTexture;
    if (!gl) return;
    let e = of.get(gl);
    if (!e) of.set(gl, (e = { users: new Set(), image: t.image }));
    e.users.add(who);
  };
  const material = (m, mesh) => {
    if (!m || seen.has(m)) return;
    seen.add(m);
    const who = m.name || mesh.name || m.type;
    for (const [k, v] of Object.entries(m)) note(v, `${who}.${k}`);
    const u = renderer.properties.get(m).uniforms ?? m.uniforms ?? {};
    for (const [k, v] of Object.entries(u)) for (const x of [v?.value].flat()) note(x, `${who}:${k}`);
  };
  const buffers = {};
  const byGeometry = [];
  const counted = new Set();
  const weighed = new Set(); // several shapes may share one array
  scene.traverse((o) => {
    for (const m of [o.material, o.customDepthMaterial].flat()) material(m, o);
    if (!o.geometry || counted.has(o.geometry)) return;
    counted.add(o.geometry);
    let sum = 0;
    const list = [...Object.entries(o.geometry.attributes), ['index', o.geometry.index], ['instanceMatrix', o.instanceMatrix], ['instanceColor', o.instanceColor]];
    for (const [name, a] of list) {
      if (!a) continue;
      const array = a.isInterleavedBufferAttribute ? a.data.array : a.array;
      if (!array || weighed.has(array)) continue;
      weighed.add(array);
      const key = `${a.isInterleavedBufferAttribute ? 'interleaved' : name} ${array.constructor.name}x${a.itemSize}`;
      buffers[key] = (buffers[key] ?? 0) + array.byteLength;
      sum += array.byteLength;
    }
    byGeometry.push({ name: o.name || [o.material].flat()[0]?.name || o.type, vertices: o.geometry.attributes.position?.count, indexed: !!o.geometry.index, bytes: sum, attributes: list.filter((l) => l[1]).map(([n, a]) => `${n}:${(a.isInterleavedBufferAttribute ? a.data.array : a.array)?.constructor.name.replace('Array', '')}x${a.itemSize}`).join(' ') });
  });
  const pixels = (i) => {
    try {
      if (i?.getContext) return i.getContext('2d').getImageData(0, 0, i.width, i.height).data;
      if (ArrayBuffer.isView(i?.data)) return i.data;
    } catch { /* a canvas drawn by other means */ }
  };
  const textures = [];
  for (const [gl, t] of kept.textures) {
    const n = of.get(gl);
    const p = n && pixels(n.image);
    let hash = 0;
    if (p) for (let i = 0; i < p.length; i += 7) hash = (Math.imul(hash, 31) + p[i]) | 0;
    textures.push({ ...t, parts: undefined, users: n ? [...n.users].slice(0, 4) : [], shared: n?.users.size ?? 0, maker: n?.image?.__maker, source: n?.image?.src?.split('/').slice(-2).join('/'), hash: p ? `${p.length}:${hash}` : undefined });
  }
  return {
    textures, sheets: [...kept.sheets.values()], buffers: [...kept.buffers.values()].reduce((a, b) => a + b, 0), bufferKinds: buffers,
    geometries: byGeometry.sort((a, b) => b.bytes - a.bytes).slice(0, 40), unknown: [...window.__unknown], heap: performance.memory?.usedJSHeapSize,
  };
}

const server = await createServer({ cacheDir: arg.cache, server: { port: 0, hmr: false, watch: null }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const results = {};
const mb = (n) => (n / 1048576).toFixed(1).padStart(8);
try {
  for (const map of maps) {
    const page = await browser.newPage({ viewport: { width: 320, height: 180 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => console.log('!', String(e)));
    page.on('console', (m) => { if (/warning|error/.test(m.type()) && !/WebSocket|ERR_|404|Canvas2D|GPU stall|GL Driver/.test(m.text())) console.log('!', m.text().slice(0, 600)); });
    await page.addInitScript((q) => localStorage.setItem('car-simulator-graphics', q), arg.quality ?? 'high');
    if (arg.pack !== 'never') await page.addInitScript(() => localStorage.setItem('car-simulator-pack', 'always'));
    await page.addInitScript(account);
    // Once the game has started there is no need to draw it any further
    await page.addInitScript(() => { const ask = requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => (window.__held ? 0 : ask(f)); });
    await page.goto(`http://localhost:${server.httpServer.address().port}/?map=${map}${arg.car ? `&car=${arg.car}` : ''}`, { waitUntil: 'commit' });
    await page.waitForFunction(() => window.game && !document.getElementById('loading'), null, { timeout: 600000, polling: 250 });
    await page.evaluate(() => { window.__held = true; });
    const t0 = Date.now();
    await page.evaluate(() => window.game.texturesSettled?.());
    console.log(`\n${map}: textures there ${((Date.now() - t0) / 1000).toFixed(0)} s after the first picture`);
    // Until nothing new has come for a while
    await page.evaluate(async () => { let still = 0, was = 0; while (still < 16) { await new Promise((r) => setTimeout(r, 500)); const n = [...window.__kept.textures.values()].reduce((a, t) => a + t.bytes, 0); still = n === was ? still + 1 : 0; was = n; } });
    const r = (results[map] = await page.evaluate(weigh));
    const sum = (l) => l.reduce((a, t) => a + t.bytes, 0);
    r.total = { textures: sum(r.textures), sheets: sum(r.sheets), buffers: r.buffers };
    console.log(`\n${map}: textures ${mb(r.total.textures)} MB (${r.textures.length}), multisampled sheets ${mb(r.total.sheets)} MB, buffers ${mb(r.buffers)} MB`);
    for (const t of r.textures.sort((a, b) => b.bytes - a.bytes).slice(0, Number(arg.top ?? 25))) console.log(`${mb(t.bytes)} MB ${`${t.w}x${t.h}${t.d > 1 ? `x${t.d}` : ''}`.padEnd(12)} ${t.format.padEnd(5)} ${t.source ?? t.users.join(' ') ?? ''}  ${t.maker ? t.maker.split(' < ').slice(0, 4).join(' < ') : ''}`);
    const same = Object.groupBy(r.textures.filter((t) => t.hash), (t) => t.hash);
    for (const l of Object.values(same)) if (l.length > 1 && l[0].bytes > 20000) console.log(`  same picture ${l.length} times, ${mb(sum(l.slice(1)))} MB wasted: ${l[0].w}x${l[0].h} ${l.map((t) => t.users[0]).slice(0, 4).join(', ')}`);
    for (const [k, v] of Object.entries(r.bufferKinds).sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`${mb(v)} MB ${k}`);
    for (const g of r.geometries.slice(0, 8)) console.log(`${mb(g.bytes)} MB ${g.name} ${g.vertices} vertices${g.indexed ? '' : ', not indexed'} ${g.attributes}`);
    if (r.unknown.length) console.log('  formats counted as 4 bytes:', r.unknown.join(' '));
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
if (arg.out) writeFileSync(arg.out, JSON.stringify(results, null, 1));
