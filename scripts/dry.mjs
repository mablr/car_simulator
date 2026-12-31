/**
 * Runs the whole game in Node, with a graphics chip that draws nothing: a minute instead of five, and without a browser. What the
 * processor has to do for a picture is all there but the browser's own share of each call. It tells where the time goes, what makes
 * garbage, and how much the chip is told.
 *
 *   node scripts/dry.mjs [map=cite] [car=a110] [pictures=600] [quality=high] [top=60] [root=folder of another version] [out=file.cpuprofile] [hour=night] [weather=rain] [trace=file] [census=yes] [check=yes] [say="JS with game in scope"]
 *
 * `trace` writes down each draw of six pictures with all its program knows and looks at, for comparing two versions. `check` compares after each draw what the program knows with what the material holds. `census` says of each picture what is drawn, and which materials ask for
 * their program anew.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { makePage } from './dryChip.mjs';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
const root = resolve(arg.root ?? '.'), pictures = Number(arg.pictures ?? 600), top = Number(arg.top ?? 60), map = arg.map ?? 'cite';
const tally = { on: false, listens: false, calls: 0, triangles: 0, uniforms: 0, programs: 0, binds: 0, bytes: 0 };

if (arg.check) tally.listens = true;
if (arg.trace) {
  // Chance that is the same every time
  let n = 99;
  tally.listens = true;
  Math.random = () => (n = (n * 16807) % 2147483647) / 2147483647;
}
const folder = join(tmpdir(), `dry-${process.pid}`), began = performance.now();
await build({
  root, configFile: false, logLevel: 'error', mode: 'development', define: { 'import.meta.env.DEV': 'true', 'import.meta.env.BASE_URL': '"/"' }, worker: { format: 'es' }, publicDir: false,
  build: { outDir: folder, emptyOutDir: true, minify: false, target: 'esnext', ssr: join(root, 'src/start.ts'), rolldownOptions: { output: { entryFileNames: 'start.mjs', chunkFileNames: '[name].mjs' } } }, ssr: { noExternal: true },
});
// Those that thin out hills and work out the light all around do their work, as threads
for (const name of ['thin', 'bounce']) await build({
  root, configFile: false, logLevel: 'error', publicDir: false, ssr: { noExternal: true },
  build: { outDir: folder, emptyOutDir: false, minify: false, target: 'esnext', ssr: join(root, `src/${name === 'thin' ? 'world' : 'render'}/${name}.worker.ts`), rolldownOptions: { output: { entryFileNames: `${name}.worker.mjs`, chunkFileNames: `${name}-[name].mjs` } } },
});
const page = makePage({ root, tally, workers: folder, address: `http://dry/?map=${map}&car=${arg.car ?? 'a110'}`, stored: { 'car-simulator-graphics': arg.quality ?? 'high' } });
const error = console.error;
console.error = (...a) => error(...a.map((x) => (typeof x === 'string' ? x.slice(0, 600) : x)));
try {
  const { start } = await import(pathToFileURL(join(folder, 'start.mjs')).href);
  await start();
  // They are done by then
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 200));
  page.hold();
} finally { rmSync(folder, { recursive: true, force: true }); }
const { game } = globalThis, { car, driver, lighting, world } = game;
console.log(`${map}: ready after ${((performance.now() - began) / 1000).toFixed(0)} s`);
if (arg.hour) lighting.climate.setMoment(arg.hour);
if (arg.weather) lighting.climate.setWeather(arg.weather);
if (arg.say) { console.log(await Function('game', `return (${arg.say})`)(game)); process.exit(0); }
driver.automatic = true;
let t = 0;
driver.update = () => { t += 1 / 60; Object.assign(driver.controls, { throttle: 0.5, steer: Math.sin(t / 0.9) * 0.05, brake: 0, handbrake: 0 }); };
/** Back to the start every 200 pictures: all of them see the same */
const drive = (many) => { for (let i = 0; i < many; i++) { if (i % 200 === 0) game.restart(); page.step(); } };
drive(400);

if (arg.trace) {
  const lines = [], text = (v) => (typeof v === 'number' ? v.toPrecision(6) : String(v)), { SAMPLER_2D, FLOAT_MAT4 } = page.chip();
  tally.on = true;
  tally.drawn = ({ program, frame, textures }, ...a) => {
    // Pictures by their number, whatever the place they lie at
    const kinds = new Map(program.uniforms.map((u) => [u.name, u.type])), seen = (name, v) => (kinds.get(name) >= SAMPLER_2D && kinds.get(name) > FLOAT_MAT4 && kinds.get(name) < 0x8dc6 + 0x20 && !(kinds.get(name) >= 0x8dc6 && kinds.get(name) <= 0x8dc8) ? v.map((at) => `picture ${textures[at]?.number}`) : v.map(text));
    lines.push(`${program.label} ${a.join(' ')} into ${frame?.number ?? 'screen'}: ${[...program.told].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, v]) => `${k}=${seen(k, v)}`).join(' ')}`);
  };
  drive(6);
  writeFileSync(arg.trace, lines.join('\n'));
  process.exit(0);
}

if (arg.check) {
  const { renderer } = game, direct = renderer.renderBufferDirect, chip = page.chip(), wrong = {}, now = [];
  let looks = 0, draws = 0;
  tally.on = true;
  tally.drawn = (bound) => { draws++; now[0] = bound; };
  /** All numbers in a value, as the chip gets them */
  const flat = (v) => (v === true || v === false ? [Number(v)] : typeof v === 'number' ? [Math.fround(v)] : ArrayBuffer.isView(v) ? Array.from(v) : Array.isArray(v) ? v.flatMap(flat) : v?.elements ? Array.from(v.elements, Math.fround) : v?.isColor ? [v.r, v.g, v.b].map(Math.fround) : v?.toArray ? v.toArray().map(Math.fround) : undefined);
  const compare = (program, name, value) => {
    const told = program.told.get(name) ?? program.told.get(`${name}[0]`), kind = program.uniforms.find((u) => u.name === name || u.name === `${name}[0]`)?.type;
    if (!kind || value === undefined) return;
    looks++;
    const say = (what) => { const k = `${program.label} ${name}: ${what}`; wrong[k] = (wrong[k] ?? 0) + 1; };
    const list = Array.isArray(value) ? value : [value];
    if (value === null || list[0]?.isTexture) {
      list.forEach((t, i) => { if (t && renderer.properties.get(t).__webglTexture && now[0].textures[told?.[i]] !== renderer.properties.get(t).__webglTexture) say(`another picture at ${told?.[i]}`); });
      return;
    }
    const want = flat(value);
    if (want?.length && (told ?? want.map(() => 0)).some((x, i) => i < want.length && !Object.is(Math.fround(x) + 0, want[i] + 0))) say(`${told} for ${want}`.slice(0, 200));
  };
  renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const before = draws;
    direct.call(this, camera, scene, geometry, material, object, group);
    const kept = renderer.properties.get(material);
    if (draws === before || !kept.uniforms) return;
    const { program } = now[0];
    for (const slot of kept.currentProgram.getUniforms().seq) {
      const u = kept.uniforms[slot.id];
      if (!u) continue;
      if (slot.seq && Array.isArray(u.value)) u.value.forEach((lamp, i) => { for (const k in lamp) compare(program, `${slot.id}[${i}].${k}`, lamp[k]); });
      else if (!slot.seq) compare(program, slot.id, u.value);
    }
    compare(program, 'viewMatrix', camera.matrixWorldInverse);
    compare(program, 'projectionMatrix', camera.projectionMatrix);
    compare(program, 'modelMatrix', object.matrixWorld);
  };
  drive(120);
  console.log(`${draws} draws, ${looks} values looked at, ${Object.keys(wrong).length} of them wrong`);
  Object.entries(wrong).slice(0, top).forEach(([k, n]) => console.log(`${n}  ${k}`));
  process.exit(Object.keys(wrong).length ? 1 : 0);
}

if (arg.census) {
  const { renderer } = game, direct = renderer.renderBufferDirect, seen = {}, anew = {}, told = {};
  let last;
  renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const kept = renderer.properties.get(material), before = kept.currentProgram, uniforms = kept.uniformsList;
    direct.call(this, camera, scene, geometry, material, object, group);
    const named = (m) => m.name || m.map?.name || '', program = kept.currentProgram;
    let from = object;
    while (from && !from.name) from = from.parent;
    const what = `${camera.type === 'OrthographicCamera' ? 'shadow' : renderer.getRenderTarget() ? `into ${renderer.getRenderTarget().width}` : 'screen'} ${object.type} ${program?.name}#${program?.id} m${material.id} ${named(material)} ${object.renderOrder} in ${from?.name ?? '-'} ${object.constructor.name}`;
    seen[what] = (seen[what] ?? 0) + 1;
    if (before !== program || uniforms !== kept.uniformsList) anew[what] = (anew[what] ?? 0) + 1;
    if (last !== program) told[`${program?.name}#${program?.id}`] = (told[`${program?.name}#${program?.id}`] ?? 0) + 1;
    last = program;
  };
  const say = (title, o) => { console.log(`\n${title}`); Object.entries(o).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log(`${(v / 40).toFixed(2).padStart(8)}  ${k}`)); };
  // What the programs are told, by name: how often it is looked at, and how often it is sent
  const looked = {}, sent = {}, teach = (seq, of) => { for (const u of seq) {
    if (u.seq) { teach(u.seq, `${of}${u.id}.`); continue; }
    const set = u.setValue, name = `${of}${u.id}`;
    u.setValue = function (gl, value, textures) {
      const before = tally.uniforms + tally.binds;
      looked[name] = (looked[name] ?? 0) + 1;
      set.call(this, gl, value, textures);
      if (tally.uniforms + tally.binds > before) sent[name] = (sent[name] ?? 0) + 1;
    };
  } };
  for (const p of renderer.info.programs) teach(p.getUniforms().seq, '');
  tally.on = true;
  drive(40);
  const groups = {};
  game.scene.updateMatrixWorld();
  game.scene.traverse((o) => {
    const path = [];
    for (let p = o; p.parent; p = p.parent) path.unshift(`${p.name || p.constructor.name}`);
    const k = `${path.slice(0, 3).join('/')} ${o.matrixAutoUpdate ? 'auto' : ''} ${o.frustumCulled ? '' : 'always'} ${o.visible ? '' : 'hidden'}`;
    groups[k] = (groups[k] ?? 0) + 40;
  });
  say('objects', groups);
  say('drawn', seen); say('asked for their program', anew); say('programs put in place', told); say('looked at', looked); say('sent', sent);
  process.exit(0);
}

// Others use this machine as well: what the quietest stretches took says more than the middle. All start at the same spot.
const rounds = Array.from({ length: 40 }, () => { const from = performance.now(); drive(100); return (performance.now() - from) / 100; }).sort((a, b) => a - b);
console.log(`processor: ${rounds[4].toFixed(2)} ms a picture (${rounds[0].toFixed(2)} at best, ${rounds[20].toFixed(2)} in the middle)`);
tally.on = true;
drive(pictures);
tally.on = false;
console.log(Object.entries(tally).filter(([, v]) => typeof v === 'number').map(([k, v]) => `${k} ${(v / pictures).toFixed(k === 'calls' ? 1 : 0)}`).join(', '));

const session = new Session();
session.connect();
const called = ({ functionName, url, lineNumber }) => `${functionName || '(nameless)'}  ${url.split('/').at(-1)}:${lineNumber + 1}`;
const list = (o, unit) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, top).forEach(([k, v]) => console.log(`${(v / pictures).toFixed(3).padStart(9)} ${unit}  ${k}`));
await session.post('Profiler.enable');
await session.post('Profiler.setSamplingInterval', { interval: 250 });
await session.post('Profiler.start');
drive(pictures);
const { profile } = await session.post('Profiler.stop');
if (arg.out) { mkdirSync(resolve(arg.out, '..'), { recursive: true }); writeFileSync(arg.out, JSON.stringify(profile)); }
const nodes = new Map(profile.nodes.map((n) => [n.id, { ...n, own: 0 }])), alone = {}, within = {};
profile.samples.forEach((id, i) => { nodes.get(id).own += profile.timeDeltas[i] / 1000; });
const walk = (id, above) => {
  const n = nodes.get(id), name = called(n.callFrame), again = above.has(name);
  alone[name] = (alone[name] ?? 0) + n.own;
  if (!again) above.add(name);
  let sum = n.own;
  for (const c of n.children ?? []) sum += walk(c, above);
  if (!again) { above.delete(name); within[name] = (within[name] ?? 0) + sum; }
  return sum;
};
walk(profile.nodes[0].id, new Set());
console.log('\nwith all that is called');
list(within, 'ms');
console.log('\non its own');
list(alone, 'ms');
await session.post('HeapProfiler.enable');
await session.post('HeapProfiler.startSampling', { samplingInterval: 2048, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
drive(pictures);
const { profile: heap } = await session.post('HeapProfiler.stopSampling'), made = {};
const sum = (n) => { if (n.selfSize) made[called(n.callFrame)] = (made[called(n.callFrame)] ?? 0) + n.selfSize / 1024; n.children.forEach(sum); };
sum(heap.head);
console.log(`\ngarbage: ${(Object.values(made).reduce((a, b) => a + b, 0) / pictures).toFixed(1)} KB a picture`);
list(made, 'KB');
const names = {};
page.chip().countAll(names);
drive(pictures);
console.log(`\ncalls to the chip: ${(Object.values(names).reduce((a, b) => a + b, 0) / pictures).toFixed(0)} a picture`);
Object.entries(names).sort((a, b) => b[1] - a[1]).slice(0, top).forEach(([k, v]) => console.log(`${(v / pictures).toFixed(1).padStart(9)}  ${k}`));
process.exit(0);
