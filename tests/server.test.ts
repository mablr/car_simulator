import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error Node modules are not part of the game's types
import fs from 'node:fs/promises';
// @ts-expect-error Node modules are not part of the game's types
import http from 'node:http';
// @ts-expect-error Node modules are not part of the game's types
import os from 'node:os';
// @ts-expect-error Node modules are not part of the game's types
import path from 'node:path';
// @ts-expect-error Node modules are not part of the game's types
import zlib from 'node:zlib';
// @ts-expect-error pure ESM JS server module
import { createAppServer } from '../server/index.mjs';
// @ts-expect-error pure ESM JS server module
import { RoomManager } from '../server/rooms.mjs';
// @ts-expect-error pure ESM JS server module
import { SPA_CHECKPOINTS } from '../server/spaTrack.mjs';
// @ts-expect-error pure ESM JS server module
import { fileVersion } from '../server/version.mjs';

type Msg = Record<string, unknown>;
const cleanups: (() => unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

describe('files from the server', () => {
  type Answer = { status: number; headers: Record<string, string>; body: Uint8Array };
  const get = (url: string, headers: Record<string, string> = {}) => new Promise<Answer>((done, fail) => {
    http.get(url, { headers }, (r: any) => {
      const parts: Uint8Array[] = [];
      r.on('data', (c: Uint8Array) => parts.push(c));
      r.on('end', () => {
        const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { body.set(p, at); at += p.length; }
        done({ status: r.statusCode, headers: r.headers, body });
      });
    }).on('error', fail);
  });
  const text = (b: Uint8Array) => new TextDecoder().decode(b);
  const script = `export const x = "${'abc'.repeat(900)}";\n`;

  async function serve() {
    const dir: string = await fs.mkdtemp(path.join(os.tmpdir(), 'car-sim-files-'));
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
    for (const d of ['assets', 'home', 'maps']) await fs.mkdir(path.join(dir, d));
    await fs.writeFile(path.join(dir, 'index.html'), '<!doctype html>');
    await fs.writeFile(path.join(dir, 'assets/a.js'), script);
    await fs.writeFile(path.join(dir, 'home/spa.avif'), 'picture');
    await fs.writeFile(path.join(dir, 'maps/spa.bin'), 'm'.repeat(5000));
    const app = createAppServer({ port: 0, host: '127.0.0.1', distDir: dir, redisUrl: '' });
    cleanups.push(() => app.close());
    const { url } = await app.start();
    return { dir, url: url as string };
  }

  it('lets browsers keep for ever only what has its content in its address', async () => {
    const { url } = await serve();
    const cache = async (p: string) => (await get(url + p)).headers['cache-control'];
    expect(await cache('/assets/a.js')).toContain('immutable');
    expect(await cache(`/home/spa.avif?v=${fileVersion('picture')}`)).toContain('immutable');
    // Asked for by a newer or older release than the one that is here
    expect(await cache('/home/spa.avif?v=0123456789')).toBe('no-cache');
    expect(await cache('/home/spa.avif')).toBe('no-cache');
    expect(await cache('/')).toBe('no-cache');
  });

  it('answers "not modified" until the file changes', async () => {
    const { url, dir } = await serve();
    const first = await get(`${url}/home/spa.avif`);
    const again = await get(`${url}/home/spa.avif`, { 'If-None-Match': first.headers.etag });
    expect([again.status, again.body.length]).toEqual([304, 0]);
    await fs.writeFile(path.join(dir, 'home/spa.avif'), 'another picture');
    const changed = await get(`${url}/home/spa.avif`, { 'If-None-Match': first.headers.etag });
    expect([changed.status, text(changed.body)]).toEqual([200, 'another picture']);
  });

  it('sends the copies the build has compressed, in what the browser takes', async () => {
    const { url, dir } = await serve();
    const file = path.join(dir, 'assets/a.js');
    // Marked, to tell them from what the server compresses itself
    await fs.writeFile(`${file}.br`, zlib.brotliCompressSync(`${script}//br`));
    const br = await get(`${url}/assets/a.js`, { 'Accept-Encoding': 'gzip, deflate, br' });
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers.vary).toBe('Accept-Encoding');
    expect(text(zlib.brotliDecompressSync(br.body))).toBe(`${script}//br`);
    const refused = await get(`${url}/assets/a.js`, { 'Accept-Encoding': 'br;q=0, gzip' });
    expect(refused.headers['content-encoding']).toBe('gzip');
    expect(text(zlib.gunzipSync(refused.body))).toBe(script);
    expect(refused.headers.etag).not.toBe(br.headers.etag);
    const plain = await get(`${url}/assets/a.js`);
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(text(plain.body)).toBe(script);
    // Maps are packed already
    const map = await get(`${url}/maps/spa.bin`, { 'Accept-Encoding': 'gzip, br' });
    expect([map.headers['content-encoding'], map.body.length]).toEqual([undefined, 5000]);
  });
});

describe('players on a bad line', () => {
  const state = (x: number, z: number) => [x, 0.5, z, 0, 0, 0, 1, 30, 0, 0, 0, 0.5, 40, 0, 2];

  function room(names: string[]) {
    let clock = 10_000;
    const manager = new RoomManager({ now: () => clock, launchDelayMs: 0, preStartDelayMs: 0, lightStepMs: 100, lightsOutHoldMs: 100 });
    const tick = (ms = 0) => { clock += ms; manager.flushTick(clock); };
    const connect = () => {
      const inbox: Msg[] = [];
      const id: number = manager.attach((m: Msg) => inbox.push(m));
      return { id, say: (m: Msg) => manager.handleMessage(id, m), last: (t: string) => inbox.filter((m) => m.t === t).pop(), clear: () => { inbox.length = 0; } };
    };
    const players = names.map((name) => { const c = connect(); c.say({ t: 'join', room: 'LINE', car: 'rb19', name }); return c; });
    for (const p of players) p.say({ t: 'ready', ready: true });
    tick();
    const race = () => { for (const p of players) p.say({ t: 'grid_ready' }); for (let i = 0; i < 7; i++) tick(100); };
    return { manager, tick, connect, players, race };
  }

  it('keeps the seat during a race, and gives it back with the progress made', async () => {
    const { manager, tick, connect, players: [a, b], race } = room(['Max', 'Lewis']);
    race();
    const { x, z } = SPA_CHECKPOINTS[0];
    b.say({ t: 's', d: state(x, z) });
    const { resumeToken, id } = b.last('welcome') as { resumeToken: string; id: number };
    a.clear();
    manager.drop(b.id);
    tick(20_000);
    expect(a.last('leave')).toBeUndefined();
    expect(a.last('standings')!.list).toHaveLength(2);

    const back = connect();
    back.say({ t: 'resume', token: resumeToken, raceId: (b.last('race_loading') as Msg).raceId });
    await Promise.resolve();
    const resumed = back.last('resumed') as { phase: string; id: number; standings: { id: number; checkpoint: number }[] };
    expect(resumed).toMatchObject({ phase: 'racing', id });
    expect(resumed.standings.find((s) => s.id === id)!.checkpoint).toBe(1);
    tick(60_000);
    expect(a.last('leave')).toBeUndefined();
  });

  it('lets go of the seat after the grace time, and at once after a goodbye', () => {
    const { manager, tick, players: [a, b, c], race } = room(['Max', 'Lewis', 'Lando']);
    race();
    manager.drop(b.id);
    tick(29_900);
    expect(a.last('leave')).toBeUndefined();
    tick(200);
    expect(a.last('leave')).toBeDefined();
    a.clear();
    manager.detach(c.id);
    expect(a.last('leave')).toBeDefined();
  });

  it('does not keep the grid waiting for them, nor start for nobody', async () => {
    const { manager, tick, connect, players: [a, b] } = room(['Max', 'Lewis']);
    a.say({ t: 'grid_ready' });
    const { resumeToken } = b.last('welcome') as { resumeToken: string };
    manager.drop(b.id);
    expect(a.last('grid_ready_status')).toMatchObject({ readyCount: 1, totalCount: 1 });
    expect(a.last('race_countdown')!.grid).toHaveLength(2);
    const back = connect();
    back.say({ t: 'resume', token: resumeToken });
    await Promise.resolve();
    expect(back.last('resumed')).toMatchObject({ phase: 'countdown' });

    const alone = room(['Max']);
    alone.manager.drop(alone.players[0].id);
    tick();
    expect([...alone.manager.lockedRooms.values()][0].phase).toBe('loading');
  });

  it('leaves a lobby at once', () => {
    const manager = new RoomManager({});
    const id = manager.attach(() => {});
    manager.handleMessage(id, { t: 'join', room: 'GONE', car: 'rb19', name: 'Max' });
    manager.drop(id);
    expect(manager.getSummary().players).toBe(0);
  });

  it('sends fewer positions down a slow line, but everything else, and hangs up when nothing gets through', () => {
    const app = createAppServer({ port: 0, redisUrl: '', slowClientBytes: 1000, stuckClientBytes: 5000 });
    cleanups.push(() => app.close());
    const sent: string[] = [];
    let ended = 0;
    const ws = { readyState: 1, bufferedAmount: 0, on: () => {}, send: (m: string) => sent.push(JSON.parse(m).t), terminate: () => { ended++; }, ping: () => {} };
    app.wss.emit('connection', ws, {});
    const [{ send }] = [...app.manager.connections.values()];
    send({ t: 'snap' });
    ws.bufferedAmount = 2000;
    send({ t: 'snap' });
    send({ t: 'standings' });
    expect(sent).toEqual(['snap', 'standings']);
    ws.bufferedAmount = 6000;
    send({ t: 'lights' });
    expect([sent.length, ended]).toEqual([2, 1]);
  });
});
