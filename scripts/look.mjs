/**
 * Takes pictures of the game at several hours, in several weathers and from several cameras, to compare two versions by eye.
 *
 *   node scripts/look.mjs map=cite scenes=morning-clear-chase,night-rain-cockpit [out=folder] [size=960x540] [car=...] [quality=high] [drive=60] [before="car.reset(1,2,0)"] [pack=always: packed textures, in software too]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { createServer } from 'vite';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
const [width, height] = (arg.size ?? '960x540').split('x').map(Number);
const out = arg.out ?? 'shots';
const { chromium } = createRequire(import.meta.url)('playwright');
const server = await createServer({ server: { port: 0, hmr: false, watch: null }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.log('!', String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|ERR_|404/.test(m.text())) console.log('!', m.text().slice(0, 1500)); });
  await page.addInitScript((q) => {
    localStorage.setItem('car-simulator-graphics', q);
    const ask = window.requestAnimationFrame.bind(window);
    let next = [], clock = 0, held = false;
    window.requestAnimationFrame = (f) => { if (held) return next.push(f); return ask(f); };
    window.__hold = () => { held = true; clock = performance.now(); };
    window.__step = (ms = 1000 / 60) => { const now = next; next = []; clock += ms; for (const f of now) f(clock); };
  }, arg.quality ?? 'high');
  if (arg.pack) await page.addInitScript((v) => localStorage.setItem('car-simulator-pack', v), arg.pack);
  await page.goto(`http://localhost:${server.httpServer.address().port}/?map=${arg.map ?? 'cite'}${arg.car ? `&car=${arg.car}` : ''}`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.game && !document.getElementById('loading'), null, { timeout: Number(arg.wait ?? 240) * 1000, polling: 250 });
  await page.evaluate(() => window.__hold());
  await page.evaluate(() => window.game.texturesSettled?.());
  await page.addStyleTag({ content: 'body > *:not(canvas) { display: none !important; }' });
  await page.waitForTimeout(1500);
  mkdirSync(out, { recursive: true });
  for (const scene of (arg.scenes ?? 'morning-clear-chase').split(',')) {
    const [moment, weather, view] = scene.split('-');
    await page.evaluate(async ({ moment, weather, view, drive, before }) => {
      const { game } = window;
      const { climate } = game.lighting;
      climate.setMoment(moment);
      climate.setWeather(weather);
      if (view) game.rig.show(view);
      // Hours and weathers glide into each other; no need to draw all of that
      for (let i = 0; i < 9; i++) climate.update(0.3);
      for (let i = 0; i < 4; i++) game.lighting.update(0.3, game.car.position, game.rig.camera, game.car.orientation);
      game.lighting.settle?.(game.rig.camera.position);
      if (before) new Function('game', 'car', before)(game, game.car);
      game.driver.automatic = true;
      const { controls } = game.driver;
      if (drive) game.driver.update = () => Object.assign(controls, { throttle: 0.6, steer: 0, brake: 0, handbrake: 0 });
      for (let i = 0; i < drive * 3; i++) game.tick(1 / 60);
      for (let i = 0; i < 14; i++) { window.__step(); await new Promise((r) => setTimeout(r)); }
    }, { moment, weather, view, drive: Number(arg.drive ?? 0), before: arg.before });
    await page.screenshot({ path: `${out}/${arg.map ?? 'cite'}-${scene}.png` });
  }
} finally {
  await browser.close();
  await server.close();
}
