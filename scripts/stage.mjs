/**
 * Takes staged pictures of the game: weather, hour, speed, controls and camera as a list of scenes says.
 *
 *   npm run stage -- <folder for pictures> <map> <car> <scenes.json> [low|high]
 *
 * A scene: { "name": "rain", "moment": "night", "weather": "rain", "kmh": 160, "controls": { "throttle": 0.7 }, "ticks": 60,
 * "view": "cockpit", "yaw": 0.6, "pitch": 0.1 }. TREE names another copy of the game to take them of.
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'vite';

const root = process.env.TREE ?? process.cwd();
const [out, map, car, file, quality = 'high'] = process.argv.slice(2);
const scenes = JSON.parse(readFileSync(file, 'utf8'));
const { chromium } = createRequire(import.meta.url)('playwright');
const server = await createServer({ root, server: { port: 0, hmr: false, watch: null }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const t0 = Date.now(), say = (m) => console.log(((Date.now() - t0) / 1000).toFixed(0) + 's', m);
try {
  const page = await browser.newPage({ viewport: { width: 768, height: 432 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => say('! ' + e));
  page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|ERR_|404/.test(m.text())) say('! ' + m.text().slice(0, 1500)); });
  await page.addInitScript((q) => {
    localStorage.setItem('car-simulator-graphics', q);
    const ask = window.requestAnimationFrame.bind(window);
    let next = [], clock = 0, held = false;
    window.requestAnimationFrame = (f) => { if (held) return next.push(f); return ask(f); };
    window.__hold = () => { held = true; clock = performance.now(); };
    window.__step = (ms = 1000 / 60) => { const now = next; next = []; clock += ms; for (const f of now) f(clock); };
  }, quality);
  await page.goto(`http://localhost:${server.httpServer.address().port}/?map=${map}&car=${car}`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.game && !document.getElementById('loading'), null, { timeout: 800000, polling: 250 });
  say('loaded');
  await page.evaluate(() => window.__hold());
  await page.evaluate(() => window.game.texturesSettled?.());
  await page.addStyleTag({ content: 'body > *:not(canvas) { display: none !important; }' });
  mkdirSync(out, { recursive: true });
  for (const s of scenes) {
    const facts = await page.evaluate(async (s) => {
      const { game } = window, { car, rig, driver } = game, { climate } = game.lighting;
      game.restart?.(); game.smoke.clear(); game.debris.clear();
      climate.setMoment(s.moment); climate.setWeather(s.weather);
      rig.show(s.view ?? 'chase');
      for (let i = 0; i < 9; i++) climate.update(0.3);
      driver.automatic = true;
      const c = driver.controls;
      let phase = s.controls ?? {};
      driver.update = () => Object.assign(c, { throttle: 0, steer: 0, brake: 0, handbrake: 0 }, phase);
      if (s.at) { car.reset(...s.at); }
      if (s.kmh) { const v = s.kmh / 3.6; car.velocity.set(0, 0, v).applyQuaternion(car.orientation); car.wheels.forEach((w, i) => { car.wheelSpeeds[i] = v / w.tire.radius; }); }
      if (s.run) new Function('game', 'car', s.run)(game, car);
      for (let i = 0; i < 4; i++) game.lighting.update(0.3, car.position, rig.camera, car.orientation);
      game.lighting.settle?.(rig.camera.position);
      for (let i = 0; i < s.ticks; i++) { if (s.later && i === s.later[0]) phase = s.later[1]; if (s.yaw !== undefined) { rig.look.yaw = s.yaw; rig.look.pitch = s.pitch ?? 0; } game.tick(1 / 60); }
      for (let i = 0; i < 10; i++) { if (s.yaw !== undefined) { rig.look.yaw = s.yaw; rig.look.pitch = s.pitch ?? 0; } window.__step(); await new Promise((r) => setTimeout(r)); }
      return { kmh: (car.speed * 3.6).toFixed(0), at: car.position.toArray().map((x) => x.toFixed(1)).join(' '), ground: car.wheels.map((w) => w.groundKind + '/' + w.surface).join(' '), thrown: game.debris.gravelCount, wet: car.wet?.toFixed?.(2) };
    }, s);
    await page.screenshot({ path: `${out}/${s.name}.png`, timeout: 200000 });
    say(s.name + ' ' + JSON.stringify(facts));
  }
} finally { await browser.close(); await server.close(); }
