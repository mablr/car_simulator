/**
 * Measures what a frame costs, map by map: draw calls and triangles of every pass, milliseconds on the processor,
 * and milliseconds of drawing. Without a graphics card the browser draws in software: those last numbers then say
 * nothing about a real card in themselves, but two versions of the game can be compared with them.
 *
 *   npm run bench -- [maps=cite,spa] [size=960x540] [frames=40] [pairs=6] [weather=clear,rain] [time=morning] [out=before.json] [against=before.json] [shots=folder] [pack=always] [profile=folder]
 *
 * With `profile=folder` it also tells which functions the milliseconds go to and which make garbage, and leaves the whole
 * recording there, for the browser's own tools to open.
 *
 * The software that draws works beside the script and slows it down, and one version more than the other. So the milliseconds
 * on the processor are taken without it: every call is made, but with nothing in it to draw. The car follows a road at six places.
 *
 * With `against=folder`, another copy of the game with its node_modules, both are open at once and take turns, `pairs` times:
 * a machine that gets slower for a while slows down both. That says far more than numbers out of a file from an hour ago.
 *
 * `weather` is clear, mist, rain or storm, and `time` morning, golden, dusk or night. Several of them share a page, one after the other.
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const maps = (arg.maps ?? 'cite,copacabana,portugal,spa,test').split(',');
const [width, height] = (arg.size ?? '960x540').split('x').map(Number);
const frames = Number(arg.frames ?? 40);
const quality = arg.quality ?? 'high';
const skies = (arg.weather ?? 'clear').split(',').flatMap((weather) => (arg.time ?? 'morning').split(',').map((time) => ({ weather, time })));
const pairs = Math.max(1, Number(arg.pairs ?? 6));
/** Another version of the game to take turns with, or what was measured before */
const rival = arg.against && statSync(arg.against).isDirectory() ? resolve(arg.against) : undefined;
const file = arg.against && !rival ? JSON.parse(readFileSync(arg.against, 'utf8')) : undefined;

const load = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = load('playwright')); } catch {
  console.error('This needs Playwright: npm install --no-save playwright && npx playwright install chromium');
  process.exit(1);
}

/** One version of the game, in a browser of its own */
async function host(root, cache) {
  // Set apart from other pages, the browser's clock counts in 5 µs instead of 100
  const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' };
  const server = await createServer({ root, cacheDir: resolve(cache), server: { port: 0, hmr: false, watch: null, headers }, logLevel: 'error' });
  await server.listen();
  const browser = await chromium.launch({ args: arg.gpu ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  return { address: `http://localhost:${server.httpServer.address().port}/`, browser, close: async () => { await browser.close(); await server.close(); } };
}

/** Runs in the page before the game: counts every draw, and stops the game's own clock */
function spy() {
  const tally = { on: false, dry: false, passes: {}, stack: ['other'], uploads: 0, uniforms: 0, programs: 0 };
  window.__tally = tally;
  const gl = WebGL2RenderingContext.prototype;
  /** @param many which argument says how many corners to draw */
  const count = (name, vertices, many) => {
    const was = gl[name];
    gl[name] = function (...a) {
      if (tally.on) {
        const p = (tally.passes[tally.stack.at(-1)] ??= { calls: 0, triangles: 0 });
        p.calls++;
        if (a[0] === this.TRIANGLES) p.triangles += vertices(a) / 3;
      }
      if (tally.dry) a[many] = 0;
      return was.apply(this, a);
    };
  };
  count('drawArrays', (a) => a[2], 2);
  count('drawElements', (a) => a[1], 1);
  count('drawArraysInstanced', (a) => a[2] * a[3], 2);
  count('drawElementsInstanced', (a) => a[1] * a[4], 1);
  // Many draws in one call
  const extension = gl.getExtension;
  gl.getExtension = function (name) {
    const e = extension.call(this, name);
    if (name !== 'WEBGL_multi_draw' || !e || e.counted) return e;
    const was = e.multiDrawElementsWEBGL, none = new Int32Array(1024);
    e.counted = true;
    e.multiDrawElementsWEBGL = function (mode, counts, from, type, offsets, at, many) {
      if (tally.on) {
        const p = (tally.passes[tally.stack.at(-1)] ??= { calls: 0, triangles: 0 });
        p.calls++;
        for (let i = 0; i < many; i++) p.triangles += counts[from + i] / 3;
      }
      if (tally.dry) was.call(e, mode, none, 0, type, none, 0, many);
      else was.call(e, mode, counts, from, type, offsets, at, many);
    };
    return e;
  };
  // These keep the software busy even when there is nothing in the picture
  for (const n of ['clear', 'clearBufferfv', 'clearBufferfi', 'blitFramebuffer', 'generateMipmap']) {
    const was = gl[n];
    gl[n] = function (...a) { if (!tally.dry) was.apply(this, a); };
  }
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

/** Runs in the page: drives, frame by frame, and measures what is drawn */
async function drive({ frames, warm }) {
  window.game.restart();
  const { game, __tally: tally } = window;
  const { renderer, car, driver, lens, living, world } = game;
  const gl = renderer.getContext();
  const ctx = window.__step;
  const wrap = (object, name, tag) => {
    if (!object?.[name] || tally.wrapped) return;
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
  tally.wrapped = true;
  Object.assign(tally, { passes: {}, uploads: 0, uniforms: 0, programs: 0 });
  const px = new Uint8Array(4);
  const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  driver.automatic = true;
  driver.update = () => { driver.controls.throttle = 0.55; driver.controls.steer = Math.sin(performance.now() / 900) * 0.05; driver.controls.brake = 0; driver.controls.handbrake = 0; };
  const gpu = [];
  const step = () => { ctx(); const m = performance.now(); finish(); return performance.now() - m; };
  for (let i = 0; i < warm; i++) step();
  tally.on = true;
  for (let i = 0; i < frames; i++) {
    gpu.push(step());
    // The graphics chip only answers questions between two frames
    await new Promise((r) => setTimeout(r));
  }
  tally.on = false;
  const mid = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  const passes = {};
  for (const [k, p] of Object.entries(tally.passes)) passes[k] = { calls: p.calls / frames, triangles: Math.round(p.triangles / frames) };
  let objects = 0, casters = 0;
  game.scene.traverse((o) => { objects++; if (o.isMesh && o.castShadow) casters++; });
  return {
    draw: mid(gpu), passes, objects, casters,
    uploadsKB: tally.uploads / frames / 1024, uniforms: tally.uniforms / frames, switches: tally.programs / frames,
    programs: renderer.info.programs.length, geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures,
    speed: car.speed * 3.6, trees: !!world.trees,
  };
}

/** Runs in the page: another weather and hour, and all that takes its time to follow, such as roads that get wet */
async function sky({ weather, time }) {
  const { game: { lighting: { climate } }, __tally: tally } = window;
  climate.setWeather(weather);
  climate.setMoment(time);
  tally.dry = true;
  for (let i = 0; i < 600; i++) {
    window.__step();
    if (i % 8 === 7) await new Promise((r) => setTimeout(r));
  }
  tally.dry = false;
}

/**
 * Runs in the page: finds six places with a road ahead, unless it is given those another version has found, and makes
 * `window.__round`, which drives past them all with nothing to draw, and `window.__look`, which draws them. @returns the places
 */
async function route(given) {
  const { game, __tally: tally } = window;
  const { car, driver, rig, world, renderer } = game;
  const gl = renderer.getContext(), px = new Uint8Array(4);
  const STEP = 5, AHEAD = 12;
  /** A point every `STEP` metres */
  const evenly = (p) => {
    const out = [];
    let left = 0;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1], long = Math.hypot(dx, dz);
      for (; left < long; left += STEP) out.push([p[i] + (dx * left) / long, p[i + 1] + (dz * left) / long]);
      left -= long;
    }
    return out;
  };
  const { x, z, heading } = world.start;
  const roads = (world.streets ?? []).map((s) => ({ name: s.n || 'road', line: evenly(s.p) })).filter((r) => r.line.length > 2 * AHEAD).sort((a, b) => b.line.length - a.line.length);
  const course = roads.find((r) => r.line.length * STEP > 2500 && r.line.some(([a, b]) => Math.hypot(a - x, b - z) < 40));
  /** How fast the bends ahead can be taken, m/s */
  const pace = (line, from) => {
    let v = (course ? 100 : 50) / 3.6;
    // Over 5 m on both sides, for a road is drawn with corners, and over 10 m
    for (const step of [1, 2]) for (let i = from; i + 2 * step < Math.min(line.length, from + 20); i++) {
      const [a, b, c] = [line[i], line[i + step], line[i + 2 * step]];
      const [ax, az, bx, bz] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
      v = Math.min(v, Math.sqrt((6 * step * STEP) / Math.max(Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz)), 1e-3)));
    }
    return v;
  };
  let place, at, off;
  function steer() {
    const c = driver.controls, p = car.position, v = car.speed, { line } = place;
    let best = Infinity, next = at;
    for (let i = Math.max(0, at - 4); i < Math.min(line.length, at + 12); i++) {
      const d = Math.hypot(line[i][0] - p.x, line[i][1] - p.z);
      if (d < best) { best = d; next = i; }
    }
    at = next;
    const [a, b] = [line[Math.max(0, at - 1)], line[Math.min(line.length - 1, at + 1)]];
    off = Math.max(off, Math.abs((p.x - a[0]) * (b[1] - a[1]) - (p.z - a[1]) * (b[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]));
    const aim = line[Math.min(line.length - 1, at + 2 + Math.round(v * 0.09))], o = car.orientation;
    const fx = 2 * (o.x * o.z + o.w * o.y), fz = 1 - 2 * (o.x * o.x + o.y * o.y), dx = aim[0] - p.x, dz = aim[1] - p.z;
    c.steer = Math.max(-1, Math.min(1, Math.atan2(dx * fz - dz * fx, dx * fx + dz * fz) * 2.2));
    c.throttle = v < place.speed ? 0.6 : 0;
    c.brake = v > place.speed + 4 ? 0.3 : 0;
    c.handbrake = 0;
  }
  function put(p) {
    game.restart();
    car.repair?.();
    place = p;
    at = p.at;
    off = 0;
    const [a, b] = [p.line[at], p.line[at + 3]];
    car.reset(a[0], a[1], Math.atan2(b[0] - a[0], b[1] - a[1]));
    rig.snap?.(car);
    car.velocity.set(0, 0, p.speed).applyQuaternion(car.orientation);
    car.wheels.forEach((w, i) => { car.wheelSpeeds[i] = p.speed / w.tire.radius; });
  }
  const take = () => { driver.automatic = true; driver.update = steer; };
  const wait = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  /**
   * After a leap all the light that houses throw about is worked out anew, beside the game, and hung up piece by piece. Nobody leaps
   * while driving, so that is waited for.
   */
  const settle = async () => {
    const { bounce } = game;
    for (let i = 0; i < 600 && bounce && !bounce.broken && (i < 3 || !bounce.settled || bounce.arrived.length); i++) {
      window.__step(0);
      wait();
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  take();
  /** Whether one gets through: something may stand in the road, or the drawing of it be off by a metre or two */
  const passable = (p) => {
    put(p);
    for (let i = 0; i < 240; i++) game.tick(1 / 60);
    return off < 2.5 && car.speed > p.speed * 0.8;
  };
  const places = given ?? [];
  const add = async ({ name, line }, part) => {
    for (let i = Math.floor(line.length * part), tries = 0; i + AHEAD < line.length && tries < 30; i += 2) {
      const speed = pace(line, i);
      if (speed < 9 || !(world.open?.(...line[i], !!course) ?? true)) continue;
      const p = { name: course ? `at ${((i * STEP) / 1000).toFixed(1)} km` : places.some((q) => q.name === name) ? `${places.length + 1} ${name}` : name, line, at: i, speed };
      if (passable(p)) return places.push(p);
      tries++;
      await new Promise((r) => setTimeout(r));
    }
  };
  if (!given) {
    if (course) for (let k = 0; k < 6; k++) await add(course, (k + 0.5) / 6);
    else for (const r of roads) if (places.length < 6) await add(r, 0.2);
    // Open ground: straight on from the start
    if (!places.length) places.push({ name: 'start', at: 0, line: evenly([x, z, x + Math.sin(heading) * 300, z + Math.cos(heading) * 300]), speed: 50 / 3.6 });
  }
  window.__round = async (pictures = 100) => {
    const out = {};
    take();
    tally.dry = true;
    try {
      for (const p of places) {
        put(p);
        await settle();
        let cpu = 0;
        for (let i = -20; i < pictures; i++) {
          const t = performance.now();
          window.__step();
          if (i >= 0) cpu += performance.now() - t;
          // Whatever is left for the other side to do is not to run into the next picture
          wait();
          if (i % 4 === 3) await new Promise((r) => setTimeout(r));
        }
        const t = performance.now();
        for (let i = 0; i < 60; i++) game.tick(1 / 60);
        out[p.name] = { cpu: cpu / pictures, tick: (performance.now() - t) / 60, off };
      }
    } finally { tally.dry = false; }
    return { places: out };
  };
  /** Milliseconds of drawing at each place, the best of a few pictures */
  window.__look = async (pictures = 3) => {
    const out = {};
    take();
    for (const p of places) {
      put(p);
      tally.dry = true;
      await settle();
      // Until the clouds, which hurry after such a jump, go at their usual pace
      for (let i = 0; i < 130; i++) { window.__step(); wait(); }
      tally.dry = false;
      out[p.name] = Infinity;
      for (let i = -1; i < pictures; i++) {
        window.__step();
        const t = performance.now();
        wait();
        if (i >= 0) out[p.name] = Math.min(out[p.name], performance.now() - t);
        await new Promise((r) => setTimeout(r));
      }
    }
    return out;
  };
  return places;
}

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const middle = (a) => { const b = [...a].sort((x, y) => x - y), k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; };
/** Milliseconds of one round, all places alike */
const whole = (round, k) => mean(Object.values(round.places).map((p) => p[k]));

async function open({ browser, address }, map) {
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
    window.__step = (ms = 1000 / 60) => { const now = next; next = []; clock += ms; for (const f of now) f(clock); return now.length; };
  });
  const began = Date.now();
  await page.goto(`${address}?map=${map}${arg.car ? `&car=${arg.car}` : ''}`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.game && !document.getElementById('loading'), null, { timeout: 240000, polling: 250 });
  const loaded = (Date.now() - began) / 1000;
  await page.evaluate(() => window.__hold());
  await page.evaluate(() => window.game.texturesSettled?.());
  await page.waitForTimeout(1500);
  return { page, problems, loaded };
}

/** What is written of a function in a recording */
const called = ({ functionName, url, lineNumber }) => `${functionName || '(nameless)'}  ${url.split('/').at(-1).split('?')[0]}:${lineNumber + 1}`;

/** Records some rounds, and prints where the time went and what made garbage, for each picture */
async function profile(page, map, folder) {
  const client = await page.context().newCDPSession(page);
  await client.send('Profiler.enable');
  await client.send('Profiler.setSamplingInterval', { interval: 200 });
  const PICTURES = 100, ROUNDS = 2, places = Object.keys((await page.evaluate(() => window.__round(1))).places).length;
  /** 20 before each place is counted are recorded as well */
  const pictures = ROUNDS * places * (PICTURES + 20);
  await client.send('Profiler.start');
  for (let i = 0; i < ROUNDS; i++) await page.evaluate((n) => window.__round(n), PICTURES);
  const { profile: r } = await client.send('Profiler.stop');
  mkdirSync(folder, { recursive: true });
  writeFileSync(`${folder}/${map}.cpuprofile`, JSON.stringify(r));
  const nodes = new Map(r.nodes.map((n) => [n.id, { ...n, own: 0 }])), alone = {}, within = {};
  r.samples.forEach((id, i) => { nodes.get(id).own += r.timeDeltas[i] / 1000; });
  const step = r.nodes.filter((n) => n.callFrame.functionName === 'window.__step').map((n) => n.id);
  const walk = (id, above) => {
    const n = nodes.get(id), name = called(n.callFrame), again = above.has(name);
    alone[name] = (alone[name] ?? 0) + n.own;
    if (!again) above.add(name);
    let sum = n.own;
    for (const c of n.children ?? []) sum += walk(c, above);
    if (!again) { above.delete(name); within[name] = (within[name] ?? 0) + sum; }
    return sum;
  };
  for (const id of step) walk(id, new Set());
  const top = (o, many, unit) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, many).forEach(([k, v]) => console.log(`${(v / pictures).toFixed(3).padStart(10)} ${unit}  ${k}`));
  console.log(`\n${map}: milliseconds a picture, with all that is called`);
  top(within, 90, 'ms');
  console.log(`\n${map}: milliseconds a picture, on its own`);
  top(alone, 60, 'ms');
  await client.send('HeapProfiler.enable');
  await client.send('HeapProfiler.startSampling', { samplingInterval: 4096, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  await page.evaluate((n) => window.__round(n), PICTURES);
  const { profile: heap } = await client.send('HeapProfiler.stopSampling');
  const made = {};
  const sum = (n, at) => { at += ` < ${n.callFrame.functionName || '?'}`; if (n.selfSize) made[called(n.callFrame)] = (made[called(n.callFrame)] ?? 0) + n.selfSize / 1024 * ROUNDS; n.children.forEach((c) => sum(c, at)); };
  sum(heap.head, '');
  console.log(`\n${map}: garbage a picture, in all ${(Object.values(made).reduce((a, b) => a + b, 0) / pictures).toFixed(1)} KB`);
  top(made, 40, 'KB');
  await client.detach();
}

const results = {}, others = {};
const hosts = [];
try {
  hosts.push({ ...(await host(process.cwd(), 'node_modules/.vite')), results });
  // They may share their node_modules: each keeps what it prepares out of them to itself
  if (rival) hosts.push({ ...(await host(rival, 'node_modules/.vite-rival')), results: others });
  for (const map of maps) {
    const pages = await Promise.all(hosts.map(async (h) => ({ h, ...(await open(h, map)) })));
    let places;
    for (const [n, state] of skies.entries()) {
      const name = [map, state.weather === 'clear' ? '' : state.weather, state.time === 'morning' ? '' : state.time].filter(Boolean).join(' ');
      for (const p of pages) {
        const { page, h, problems, loaded } = p;
        await page.evaluate(sky, state);
        const r = await page.evaluate(drive, { frames, warm: n ? 4 : 12 });
        if (arg.shots && h === hosts[0]) {
          mkdirSync(arg.shots, { recursive: true });
          await page.screenshot({ path: `${arg.shots}/${name.replaceAll(' ', '-')}.png` });
        }
        if (!n) places = await page.evaluate(route, places);
        p.result = h.results[name] = { ...r, loaded, problems, looks: await page.evaluate(() => window.__look()), rounds: [] };
      }
      // The browser takes its time to make fast code of what is called often: the first rounds say nothing
      for (let i = 0; i < (n ? 1 : 3); i++) for (const { page } of pages) await page.evaluate(() => window.__round());
      if (arg.profile) for (const [i, { page }] of pages.entries()) await profile(page, i ? `${name}-other` : name, arg.profile);
      for (let i = 0; i < pairs; i++) for (const p of i % 2 ? [...pages].reverse() : pages) p.result.rounds.push(await p.page.evaluate(() => window.__round()));
      for (const { result } of pages) {
        result.cpu = middle(result.rounds.map((r) => whole(r, 'cpu')));
        result.tick = middle(result.rounds.map((r) => whole(r, 'tick')));
        for (const k of Object.keys(result.rounds[0].places)) {
          const off = Math.max(...result.rounds.map((r) => r.places[k].off));
          if (off > 4) result.problems.push(`${k}: the car went ${off.toFixed(0)} m off the road, and what it hits falsifies the milliseconds on the processor`);
        }
      }
    }
    for (const { page } of pages) await page.close();
  }
} finally {
  for (const h of hosts) await h.close();
}

const before = rival ? others : file;
const sum = (r, k) => Object.values(r.passes).reduce((s, p) => s + p[k], 0);
for (const [map, r] of Object.entries(results)) {
  const b = before?.[map];
  const line = (name, now, was, digits = 1) => console.log(`  ${name.padEnd(20)}${now.toFixed(digits).padStart(12)}${was === undefined ? '' : `${was.toFixed(digits).padStart(12)}   x${(was / Math.max(now, 1e-6)).toFixed(2)}`}`);
  console.log(`\n${map}: ready in ${r.loaded.toFixed(1)} s, ${r.speed.toFixed(0)} km/h, ${r.programs} programs, ${r.textures} textures, ${r.objects} objects`);
  // Files from before the drawing was taken out of it cannot be compared
  const like = b?.rounds ? b : undefined;
  line('processor, ms', r.cpu, like?.cpu, 2);
  line('  simulation, ms', r.tick, like?.tick, 3);
  if (rival) {
    const gain = r.rounds.map((x, i) => whole(b.rounds[i], 'cpu') / whole(x, 'cpu'));
    console.log(`    in pairs          x${middle(gain).toFixed(2)} (${Math.min(...gain).toFixed(2)} to ${Math.max(...gain).toFixed(2)}), faster in ${gain.filter((g) => g > 1).length} of ${gain.length}`);
  }
  for (const k of Object.keys(r.rounds[0].places)) line(`    ${k.slice(0, 15)}`, middle(r.rounds.map((x) => x.places[k].cpu)), like?.rounds[0].places[k] && middle(like.rounds.map((x) => x.places[k].cpu)), 2);
  line('drawing, ms', r.draw, b?.draw, 1);
  line('  at the places, ms', mean(Object.values(r.looks)), b?.looks && mean(Object.values(b.looks)), 1);
  line('draw calls', sum(r, 'calls'), b && sum(b, 'calls'));
  line('triangles', sum(r, 'triangles'), b && sum(b, 'triangles'), 0);
  line('uniforms set', r.uniforms, b?.uniforms, 0);
  line('sent to card, KB', r.uploadsKB, b?.uploadsKB);
  for (const [k, p] of Object.entries(r.passes)) console.log(`    ${k.padEnd(16)}${p.calls.toFixed(1).padStart(8)} calls${String(p.triangles).padStart(12)} triangles`);
  for (const p of new Set(r.problems)) console.log(`  ! ${p}`);
  if (rival) for (const p of new Set(b.problems)) console.log(`  ! the other one: ${p}`);
}
if (arg.out) writeFileSync(arg.out, JSON.stringify(results, null, 1));
if (arg.out && rival) writeFileSync(arg.out.replace(/(\.json)?$/, '.rival.json'), JSON.stringify(others, null, 1));
