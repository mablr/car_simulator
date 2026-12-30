// @ts-expect-error node types are not installed; tests run in node
import fs from 'node:fs/promises';
// @ts-expect-error node types are not installed; tests run in node
import http from 'node:http';
// @ts-expect-error node types are not installed; tests run in node
import os from 'node:os';
// @ts-expect-error node types are not installed; tests run in node
import path from 'node:path';
// @ts-expect-error node types are not installed; tests run in node
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error ws types pull in @types/node which breaks DOM tsconfig
import WebSocket from 'ws';
// @ts-expect-error pure ESM JS server module
import { createAppServer } from '../server/index.mjs';
import {
  F1_CARS,
  MAX_HIT_IMPULSE,
  MAX_PLAYERS_PER_ROOM,
  PALETTE,
  RoomManager,
  VALID_CARS,
  normalizeRoom,
  sanitizeCar,
  sanitizeMap,
  sanitizeName,
  // @ts-expect-error pure ESM JS server module
} from '../server/rooms.mjs';
import {
  MIN_CHECKPOINTS_FOR_FINISH,
  SPA_CHECKPOINTS,
  SPA_GRID_SLOTS,
  SPA_START_FINISH,
  advanceCheckpoint,
  trackProgress,
  // @ts-expect-error pure ESM JS server module
} from '../server/spaTrack.mjs';
// @ts-expect-error pure ESM JS server module
import { createStore } from '../server/store.mjs';

type Msg = Record<string, unknown>;

function makeState(x = 245.27, y = 0.5, z = 805.34): number[] {
  return [x, y, z, 0, 0, 0, 1, 30, 0, 0, 0, 0.5, 40, 0, 2];
}

function createHarness(opts: Record<string, unknown> = {}) {
  let clock = 10_000;
  const store = createStore('');
  const manager = new RoomManager({
    now: () => clock,
    store,
    launchDelayMs: 3000,
    preStartDelayMs: 0,
    lightStepMs: 900,
    lightsOutHoldMs: 600,
    cutoffMs: 60_000,
    standingsIntervalMs: 250,
    ...opts,
  });

  function connect() {
    const inbox: Msg[] = [];
    const connId: number = manager.attach((msg: Msg) => inbox.push(msg));
    return {
      id: connId,
      inbox,
      clear() {
        inbox.length = 0;
      },
      last(type: string): Msg | undefined {
        for (let i = inbox.length - 1; i >= 0; i--) {
          if (inbox[i].t === type) return inbox[i];
        }
        return undefined;
      },
    };
  }

  function advance(ms: number) {
    clock += ms;
    return clock;
  }

  function tick(ms = 0) {
    if (ms > 0) clock += ms;
    manager.flushTick(clock);
    return clock;
  }

  return { manager, store, connect, advance, tick, now: () => clock };
}

function driveFullLap(
  h: ReturnType<typeof createHarness>,
  connId: number,
  stepMs = 1000,
) {
  for (const cp of SPA_CHECKPOINTS) {
    h.advance(stepMs);
    h.manager.handleMessage(connId, { t: 's', d: makeState(cp.x, 0.5, cp.z) });
  }
  h.advance(stepMs);
  h.manager.handleMessage(connId, {
    t: 's',
    d: makeState(SPA_START_FINISH.x, 0.5, SPA_START_FINISH.z),
  });
}

function launchToRacing(
  h: ReturnType<typeof createHarness>,
  clients: Array<{ id: number; inbox: Msg[]; clear: () => void }>,
) {
  for (const c of clients) {
    h.manager.handleMessage(c.id, { t: 'ready', ready: true });
  }
  h.tick(3000); // launch -> race_loading
  for (const c of clients) {
    h.manager.handleMessage(c.id, { t: 'grid_ready' });
  }
  // All grid_ready -> immediate race_countdown (lights = 0)
  for (let i = 1; i <= 5; i++) {
    h.tick(900); // lights 1..5
  }
  h.tick(600); // lights out -> race_go
}

describe('Spa track checkpoints & sanitization helpers', () => {
  it('enforces Spa map and 5 F1 cars, sanitizes room/name', () => {
    expect(sanitizeMap('cite')).toBe('spa');
    expect(sanitizeMap('spa')).toBe('spa');
    expect(F1_CARS).toEqual(['rb19', 'w14', 'sf23', 'mcl60', 'amr23']);
    for (const c of F1_CARS) {
      expect(VALID_CARS.has(c)).toBe(true);
      expect(sanitizeCar(c)).toBe(c);
    }
    expect(sanitizeCar('a110')).toBe('rb19');
    expect(sanitizeCar('unknown')).toBe('rb19');

    expect(normalizeRoom('')).toBe('public');
    expect(normalizeRoom('public')).toBe('public');
    expect(normalizeRoom('spa1')).toBe('SPA1');
    expect(normalizeRoom('AB')).toBe('public');

    expect(sanitizeName('  Max\u0000Verstappen  ', 1)).toBe('MaxVerstappen');
    expect(sanitizeName('', 44)).toBe('Driver-44');
  });

  it('exports 20 staggered Spa grid slots, 9 ordered checkpoints (La Source first), and prevents reverse-cheating', () => {
    expect(SPA_START_FINISH).toEqual({ x: 251.56, z: 810.97, heading: 0.515, width: 13.5 });
    expect(SPA_GRID_SLOTS).toHaveLength(20);
    expect(SPA_CHECKPOINTS).toHaveLength(9);
    expect(SPA_CHECKPOINTS[0]).toEqual({ index: 24, name: 'La Source', x: 361.17, z: 1004.02 });
    expect(MIN_CHECKPOINTS_FOR_FINISH).toBe(7);

    // P1 grid slot starts strictly ahead of P2 toward La Source
    expect(trackProgress(SPA_GRID_SLOTS[0].x, SPA_GRID_SLOTS[0].z, 0)).toBeGreaterThan(
      trackProgress(SPA_GRID_SLOTS[1].x, SPA_GRID_SLOTS[1].z, 0),
    );

    // Sitting or reversing directly over Start/Finish at cp=0 must NEVER finish
    expect(advanceCheckpoint(SPA_START_FINISH.x, SPA_START_FINISH.z, 0)).toEqual({
      checkpoint: 0,
      finished: false,
    });

    // Reversing to Bus Stop (CP 8) from start (cp=0) does NOT advance checkpoint
    const busStop = SPA_CHECKPOINTS[SPA_CHECKPOINTS.length - 1];
    expect(advanceCheckpoint(busStop.x, busStop.z, 0)).toEqual({
      checkpoint: 0,
      finished: false,
    });

    // Even after 6 checkpoints (cp=6 < 7), crossing Start/Finish does NOT finish
    expect(advanceCheckpoint(SPA_START_FINISH.x, SPA_START_FINISH.z, 6)).toEqual({
      checkpoint: 6,
      finished: false,
    });

    // Forward progression through all 9 checkpoints + Start/Finish succeeds cleanly
    let cp = 0;
    let prevProg = -1;
    for (const target of SPA_CHECKPOINTS) {
      const progBefore = trackProgress(target.x, target.z, cp);
      expect(progBefore).toBeGreaterThan(prevProg);
      prevProg = progBefore;
      const res = advanceCheckpoint(target.x, target.z, cp);
      expect(res.finished).toBe(false);
      expect(res.checkpoint).toBe(cp + 1);
      cp = res.checkpoint;
    }

    const fin = advanceCheckpoint(SPA_START_FINISH.x, SPA_START_FINISH.z, cp);
    expect(fin).toEqual({ checkpoint: 9, finished: true });
  });
});

describe('Spa F1 GP RoomManager state machine', () => {
  it('enforces 50% ready launch rule (1/2 launches, 1/3 waits, 2/3 launches, unready cancels)', () => {
    const h = createHarness();
    const p1 = h.connect();
    const p2 = h.connect();

    h.manager.handleMessage(p1.id, { t: 'join', room: 'public', car: 'rb19', name: 'Max' });
    h.manager.handleMessage(p2.id, { t: 'join', room: 'public', car: 'w14', name: 'Lewis' });

    // 1/2 ready -> neededCount = ceil(1.0) = 1 -> launches!
    p1.clear();
    h.manager.handleMessage(p1.id, { t: 'ready', ready: true });
    let lobby = p1.last('lobby')!;
    expect(lobby.readyCount).toBe(1);
    expect(lobby.neededCount).toBe(1);
    expect(lobby.launchingAt).toBe(h.now() + 3000);

    // 3rd player joins unready -> 1/3 (neededCount = ceil(1.5) = 2) -> cancels launch!
    const p3 = h.connect();
    p1.clear();
    h.manager.handleMessage(p3.id, { t: 'join', room: 'public', car: 'sf23', name: 'Charles' });
    lobby = p1.last('lobby')!;
    expect(lobby.readyCount).toBe(1);
    expect(lobby.neededCount).toBe(2);
    expect(lobby.launchingAt).toBeNull();

    // 2/3 ready -> launches!
    p1.clear();
    h.manager.handleMessage(p2.id, { t: 'ready', ready: true });
    lobby = p1.last('lobby')!;
    expect(lobby.readyCount).toBe(2);
    expect(lobby.neededCount).toBe(2);
    expect(lobby.launchingAt).toBe(h.now() + 3000);

    // Unready drops to 1/3 before launch -> cancels!
    p1.clear();
    h.advance(1500);
    h.manager.handleMessage(p2.id, { t: 'ready', ready: false });
    lobby = p1.last('lobby')!;
    expect(lobby.readyCount).toBe(1);
    expect(lobby.launchingAt).toBeNull();

    // Advancing past original launch time must NOT start loading or countdown
    h.tick(5000);
    expect(p1.last('race_loading')).toBeUndefined();
    expect(p1.last('race_countdown')).toBeUndefined();
  });

  it('locks launched race permanently on loading, prevents rejoining locked raceId, and routes newcomers to fresh open lobby', () => {
    const h = createHarness();
    const p1 = h.connect();
    const p2 = h.connect();

    h.manager.handleMessage(p1.id, { t: 'join', room: 'GP01', car: 'rb19', name: 'Max' });
    h.manager.handleMessage(p2.id, { t: 'join', room: 'GP01', car: 'mcl60', name: 'Lando' });

    h.manager.handleMessage(p1.id, { t: 'ready', ready: true });
    h.tick(3000);

    const loading = p1.last('race_loading')!;
    expect(loading).toBeDefined();
    expect(loading.readyCount).toBe(0);
    expect(loading.totalCount).toBe(2);
    const raceId = loading.raceId as string;
    const grid = loading.grid as Array<{ slot: number; x: number; z: number; heading: number; car: string }>;
    expect(grid).toHaveLength(2);
    expect(grid[0]).toMatchObject({ slot: 0, ...SPA_GRID_SLOTS[0], car: 'rb19' });
    expect(grid[1]).toMatchObject({ slot: 1, ...SPA_GRID_SLOTS[1], car: 'mcl60' });

    // Newcomer joining GP01 gets a fresh open lobby (not the locked loading race)
    const p3 = h.connect();
    h.manager.handleMessage(p3.id, { t: 'join', room: 'GP01', car: 'amr23', name: 'Fernando' });
    expect(p3.last('welcome')?.players).toEqual([]);
    expect(h.manager.getSummary()).toMatchObject({ lobbies: 1, activeRaces: 1, players: 3 });

    // P2 leaves during loading and attempts to rejoin with locked raceId -> gets locked notice + placed in open lobby
    h.manager.detach(p2.id);
    const p2Rejoin = h.connect();
    h.manager.handleMessage(p2Rejoin.id, {
      t: 'join',
      room: 'GP01',
      car: 'mcl60',
      name: 'Lando',
      raceId,
    });
    expect(p2Rejoin.last('locked')).toEqual({ t: 'locked', reason: 'race_in_progress' });
    const lobby = p2Rejoin.last('lobby')!;
    expect((lobby.players as unknown[]).length).toBe(2); // p3 + p2Rejoin in fresh open lobby
  });

  it('waits in loading until all racers send grid_ready, handles gridReadyTimeoutMs, and advances when an unready peer disconnects', () => {
    // (i) Wait until all peers send grid_ready
    const h = createHarness({ gridReadyTimeoutMs: 25_000 });
    const p1 = h.connect();
    const p2 = h.connect();
    h.manager.handleMessage(p1.id, { t: 'join', room: 'SYNC', car: 'rb19', name: 'Max' });
    h.manager.handleMessage(p2.id, { t: 'join', room: 'SYNC', car: 'w14', name: 'Lewis' });
    h.manager.handleMessage(p1.id, { t: 'ready', ready: true });
    h.tick(3000);

    expect(p1.last('race_loading')).toMatchObject({ readyCount: 0, totalCount: 2 });
    expect(p1.last('race_countdown')).toBeUndefined();

    // Hits are blocked during loading
    p2.clear();
    const id2 = p2.inbox.length === 0 ? (p1.last('race_loading')!.grid as Array<{ id: number }>)[1].id : 0;
    h.manager.handleMessage(p1.id, { t: 'hit', to: id2, ix: 5, iy: 0, iz: 0 });
    expect(p2.last('hit')).toBeUndefined();

    // Only P1 sends grid_ready -> 1/2, countdown still waits
    p1.clear();
    p2.clear();
    h.manager.handleMessage(p1.id, { t: 'grid_ready' });
    expect(p1.last('grid_ready_status')).toEqual({ t: 'grid_ready_status', readyCount: 1, totalCount: 2 });
    expect(p2.last('grid_ready_status')).toEqual({ t: 'grid_ready_status', readyCount: 1, totalCount: 2 });
    expect(p1.last('race_countdown')).toBeUndefined();

    // Duplicate grid_ready from P1 is ignored
    p1.clear();
    h.manager.handleMessage(p1.id, { t: 'grid_ready' });
    expect(p1.inbox).toEqual([]);

    // P2 sends grid_ready -> 2/2 and immediate race_countdown!
    h.manager.handleMessage(p2.id, { t: 'grid_ready' });
    expect(p1.last('grid_ready_status')).toEqual({ t: 'grid_ready_status', readyCount: 2, totalCount: 2 });
    expect(p1.last('race_countdown')).toBeDefined();
    expect(p2.last('race_countdown')).toBeDefined();

    // (ii) gridReadyTimeoutMs forces countdown if a client stalls
    const hTimeout = createHarness({ gridReadyTimeoutMs: 5000 });
    const t1 = hTimeout.connect();
    const t2 = hTimeout.connect();
    hTimeout.manager.handleMessage(t1.id, { t: 'join', room: 'TIME', car: 'sf23', name: 'Charles' });
    hTimeout.manager.handleMessage(t2.id, { t: 'join', room: 'TIME', car: 'mcl60', name: 'Lando' });
    hTimeout.manager.handleMessage(t1.id, { t: 'ready', ready: true });
    hTimeout.tick(3000);
    hTimeout.manager.handleMessage(t1.id, { t: 'grid_ready' });
    hTimeout.tick(4999);
    expect(t1.last('race_countdown')).toBeUndefined();
    hTimeout.tick(1);
    expect(t1.last('race_countdown')).toBeDefined();
    expect(t2.last('race_countdown')).toBeDefined();

    // (iii) Disconnecting unready peer during loading immediately lets remaining ready peer start countdown
    const hDrop = createHarness({ gridReadyTimeoutMs: 25_000 });
    const d1 = hDrop.connect();
    const d2 = hDrop.connect();
    hDrop.manager.handleMessage(d1.id, { t: 'join', room: 'DROP', car: 'rb19', name: 'Max' });
    hDrop.manager.handleMessage(d2.id, { t: 'join', room: 'DROP', car: 'amr23', name: 'Fernando' });
    hDrop.manager.handleMessage(d1.id, { t: 'ready', ready: true });
    hDrop.tick(3000);
    hDrop.manager.handleMessage(d1.id, { t: 'grid_ready' });
    expect(d1.last('race_countdown')).toBeUndefined();

    d1.clear();
    hDrop.manager.detach(d2.id);
    expect(d1.last('leave')).toBeDefined();
    expect(d1.last('grid_ready_status')).toEqual({ t: 'grid_ready_status', readyCount: 1, totalCount: 1 });
    const cd = d1.last('race_countdown')!;
    expect(cd).toBeDefined();
    expect((cd.grid as unknown[]).length).toBe(1);
  });

  it('steps 5 F1 red lights -> race_go, enforces 60s cutoff -> DNF, and persists leaderboard', async () => {
    const h = createHarness();
    const p1 = h.connect();
    const p2 = h.connect();

    h.manager.handleMessage(p1.id, { t: 'join', room: 'public', car: 'rb19', name: 'Max' });
    h.manager.handleMessage(p2.id, { t: 'join', room: 'public', car: 'sf23', name: 'Charles' });
    const id1 = p1.last('welcome')!.id as number;
    const id2 = p2.last('welcome')!.id as number;

    p1.clear();
    p2.clear();
    h.manager.handleMessage(p1.id, { t: 'ready', ready: true });
    h.tick(3000);
    expect(p1.last('race_loading')).toBeDefined();
    h.manager.handleMessage(p1.id, { t: 'grid_ready' });
    h.manager.handleMessage(p2.id, { t: 'grid_ready' });
    expect(p1.last('race_countdown')).toBeDefined();

    // Verify 5 sequential light steps
    const seenLights: number[] = [];
    for (let i = 1; i <= 5; i++) {
      h.tick(900);
      seenLights.push(p1.last('lights')!.lights as number);
    }
    expect(seenLights).toEqual([1, 2, 3, 4, 5]);

    // Lights out -> race_go
    h.tick(600);
    const raceGo = p1.last('race_go')!;
    expect(raceGo).toEqual({ t: 'race_go', raceStartAt: h.now() });

    // P2 tries to cheat by driving straight to Start/Finish -> ignored
    h.manager.handleMessage(p2.id, {
      t: 's',
      d: makeState(SPA_START_FINISH.x, 0.5, SPA_START_FINISH.z),
    });
    expect(p2.last('racer_finished')).toBeUndefined();

    // P1 completes full 9-checkpoint lap -> finishes & triggers 60s cutoff
    p1.clear();
    p2.clear();
    driveFullLap(h, p1.id, 1000);
    const finished = p1.last('racer_finished')!;
    expect(finished).toMatchObject({
      t: 'racer_finished',
      id: id1,
      name: 'Max',
      car: 'rb19',
      position: 1,
      finishMs: 10_000,
    });
    const cutoff = p2.last('cutoff')!;
    expect(cutoff).toMatchObject({
      t: 'cutoff',
      winnerId: id1,
      winnerName: 'Max',
      winnerCar: 'rb19',
      winnerMs: 10_000,
      cutoffAt: h.now() + 60_000,
    });

    // 4 Hz standings emitted while P2 is still racing
    h.tick(250);
    const st = p2.last('standings')!;
    expect(st).toBeDefined();
    expect((st.list as Array<{ id: number; pos: number; finished: boolean }>)[0]).toMatchObject({
      id: id1,
      pos: 1,
      finished: true,
    });

    // 60s cutoff expires -> race_results with P2 marked DNF + leaderboard persisted
    h.tick(60_000);
    const results = p1.last('race_results')!;
    expect(results).toBeDefined();
    expect(results.winnerId).toBe(id1);
    const standings = results.standings as Array<{ id: number; finished: boolean; dnf: boolean; gapMs: number | null }>;
    expect(standings[0]).toMatchObject({ id: id1, finished: true, dnf: false, gapMs: 0 });
    expect(standings[1]).toMatchObject({ id: id2, finished: false, dnf: true, gapMs: null });

    const lb = await h.store.getLeaderboard(10);
    expect(lb).toHaveLength(1);
    expect(lb[0]).toMatchObject({ name: 'Max', car: 'rb19', lapMs: 10_000 });
  });

  it('ends race immediately if the only unfinished racer leaves mid-race', () => {
    const h = createHarness();
    const p1 = h.connect();
    const p2 = h.connect();

    h.manager.handleMessage(p1.id, { t: 'join', room: 'QUIT', car: 'w14', name: 'Lewis' });
    h.manager.handleMessage(p2.id, { t: 'join', room: 'QUIT', car: 'amr23', name: 'Fernando' });
    launchToRacing(h, [p1, p2]);

    p1.clear();
    driveFullLap(h, p1.id, 1000);
    expect(p1.last('race_results')).toBeUndefined(); // waiting for P2

    h.manager.detach(p2.id);
    expect(p1.last('leave')).toBeDefined();
    expect(p1.last('race_results')).toBeDefined();
  });

  it('enforces MAX_PLAYERS_PER_ROOM, palette uniqueness, meta/cfg, hit clamp & cooldown, and zero self-echo snaps', () => {
    const h = createHarness();
    const colors = new Set<string>();
    const peers = [];
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) {
      const c = h.connect();
      h.manager.handleMessage(c.id, { t: 'join', room: 'FULL', car: 'rb19', name: `D${i}` });
      colors.add(c.last('welcome')!.color as string);
      peers.push(c);
    }
    expect(colors.size).toBe(PALETTE.length);

    const overflow = h.connect();
    h.manager.handleMessage(overflow.id, { t: 'join', room: 'FULL', car: 'rb19', name: 'Extra' });
    expect(overflow.last('error')).toEqual({
      t: 'error',
      code: 'room_full',
      message: 'Room is full',
    });

    // Meta + cfg + hit clamp/rate-limit + snap without self-echo on a clean 2-player room
    const a = h.connect();
    const b = h.connect();
    h.manager.handleMessage(a.id, { t: 'join', room: 'TEST', car: 'rb19', name: 'A' });
    h.manager.handleMessage(b.id, { t: 'join', room: 'TEST', car: 'w14', name: 'B' });
    const aId = a.last('welcome')!.id as number;
    const bId = b.last('welcome')!.id as number;
    a.clear();
    b.clear();

    h.manager.handleMessage(a.id, { t: 'meta', name: 'Alpha', car: 'sf23' });
    expect(b.last('meta')).toEqual({ t: 'meta', id: aId, name: 'Alpha', car: 'sf23' });

    // Oversized hit clamped <= 14 & 120 ms cooldown
    h.manager.handleMessage(a.id, { t: 'hit', to: bId, ix: 30, iy: 40, iz: 0 });
    const hit1 = b.last('hit')!;
    expect(Math.hypot(hit1.ix as number, hit1.iy as number, hit1.iz as number)).toBeCloseTo(MAX_HIT_IMPULSE, 6);

    b.clear();
    h.advance(100);
    h.manager.handleMessage(a.id, { t: 'hit', to: bId, ix: 2, iy: 0, iz: 0 });
    expect(b.last('hit')).toBeUndefined();

    h.advance(20);
    h.manager.handleMessage(a.id, { t: 'hit', to: bId, ix: 2, iy: 0, iz: 0 });
    expect(b.last('hit')).toEqual({ t: 'hit', from: aId, ix: 2, iy: 0, iz: 0 });

    // Collisions off blocks hit
    h.manager.handleMessage(a.id, { t: 'cfg', collisions: false });
    expect(a.last('cfg')).toEqual({ t: 'cfg', collisions: false });
    expect(b.last('cfg')).toEqual({ t: 'cfg', collisions: false });
    b.clear();
    h.advance(200);
    h.manager.handleMessage(a.id, { t: 'hit', to: bId, ix: 2, iy: 0, iz: 0 });
    expect(b.last('hit')).toBeUndefined();

    // NaN state rejected, valid state relayed without self-echo
    a.clear();
    b.clear();
    const bad = makeState();
    bad[2] = Number.NaN;
    h.manager.handleMessage(a.id, { t: 's', d: bad });
    h.tick(40);
    expect(b.last('snap')).toBeUndefined();

    const good = makeState(10, 0.5, 20);
    h.manager.handleMessage(a.id, { t: 's', d: good });
    h.tick(40);
    expect(a.last('snap')).toBeUndefined();
    expect(b.last('snap')).toEqual({ t: 'snap', st: h.now(), p: [[aId, ...good]] });
  });
});

interface WsSocket {
  readyState: number;
  send: (data: string) => void;
  close: () => void;
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  once: (event: string, listener: (...args: unknown[]) => void) => void;
}

interface WsHelper {
  ws: WsSocket;
  send: (msg: Msg) => void;
  nextMsg: (predicate?: (m: Msg) => boolean, timeoutMs?: number) => Promise<Msg>;
  close: () => Promise<void>;
}

function openWsClient(url: string): Promise<WsHelper> {
  return new Promise((resolve, reject) => {
    const ws: WsSocket = new WebSocket(url);
    const queue: Msg[] = [];
    const waiters: Array<{ predicate: (m: Msg) => boolean; resolve: (m: Msg) => void }> = [];

    ws.on('message', (raw: unknown) => {
      const msg = JSON.parse(String(raw)) as Msg;
      const idx = waiters.findIndex((w) => w.predicate(msg));
      if (idx !== -1) {
        const [waiter] = waiters.splice(idx, 1);
        waiter.resolve(msg);
      } else {
        queue.push(msg);
      }
    });

    ws.once('error', reject);
    ws.once('open', () => {
      resolve({
        ws,
        send(msg: Msg) {
          ws.send(JSON.stringify(msg));
        },
        nextMsg(predicate = () => true, timeoutMs = 4000) {
          const queuedIdx = queue.findIndex(predicate);
          if (queuedIdx !== -1) {
            const [hit] = queue.splice(queuedIdx, 1);
            return Promise.resolve(hit);
          }
          return new Promise<Msg>((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.indexOf(entry);
              if (i !== -1) waiters.splice(i, 1);
              rej(new Error('Timed out waiting for WebSocket message'));
            }, timeoutMs);
            const entry = {
              predicate,
              resolve(m: Msg) {
                clearTimeout(timer);
                res(m);
              },
            };
            waiters.push(entry);
          });
        },
        close() {
          return new Promise<void>((res) => {
            if (ws.readyState === 3) {
              res();
              return;
            }
            ws.once('close', () => res());
            ws.close();
          });
        },
      });
    });
  });
}

describe('createAppServer live HTTP + WebSocket Spa F1 GP E2E', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('serves health, rooms, leaderboard, gzip static assets, 403 traversal, and completes a live 2-WS Spa race E2E', async () => {
    const tmpDir: string = await fs.mkdtemp(path.join(os.tmpdir(), 'car-sim-spa-'));
    cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

    await fs.mkdir(path.join(tmpDir, 'assets'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><title>Spa F1 GP</title>');
    const bigJs = `export const payload = ${JSON.stringify('x'.repeat(2500))};\n`;
    await fs.writeFile(path.join(tmpDir, 'assets', 'app.js'), bigJs);

    const app = createAppServer({
      port: 0,
      host: '127.0.0.1',
      distDir: tmpDir,
      redisUrl: '',
      roomOptions: {
        launchDelayMs: 60,
        preStartDelayMs: 0,
        lightStepMs: 30,
        lightsOutHoldMs: 30,
        cutoffMs: 2000,
        standingsIntervalMs: 80,
      },
    });
    cleanups.push(() => app.close());
    const { port, url, wsUrl } = await app.start();

    // 1. Health, rooms, and empty leaderboard
    const health = (await (await fetch(`${url}/api/health`)).json()) as Record<string, unknown>;
    expect(health).toMatchObject({ ok: true, redis: false, lobbies: 0, activeRaces: 0, players: 0 });

    const roomsRes = await fetch(`${url}/api/rooms`);
    expect(roomsRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(await roomsRes.json()).toMatchObject({ redis: false, lobbies: 0, activeRaces: 0, players: 0 });

    const lbRes = await fetch(`${url}/api/leaderboard`);
    expect(lbRes.status).toBe(200);
    expect(lbRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(await lbRes.json()).toEqual({ leaderboard: [] });

    // 2. Static gzip + cache + 403 traversal
    type RawHttpRes = {
      statusCode?: number;
      headers: Record<string, string | string[] | undefined>;
      on: (ev: string, cb: (chunk?: Uint8Array) => void) => void;
      resume: () => void;
    };
    const gz = await new Promise<{ status: number; encoding: string | undefined; chunks: Uint8Array[] }>((res, rej) => {
      const req = http.get(`${url}/assets/app.js`, { headers: { 'Accept-Encoding': 'gzip' } }, (r: RawHttpRes) => {
        const chunks: Uint8Array[] = [];
        r.on('data', (c?: Uint8Array) => { if (c) chunks.push(c); });
        r.on('end', () => res({
          status: r.statusCode ?? 0,
          encoding: typeof r.headers['content-encoding'] === 'string' ? r.headers['content-encoding'] : undefined,
          chunks,
        }));
      });
      req.on('error', rej);
    });
    expect(gz.status).toBe(200);
    expect(gz.encoding).toBe('gzip');
    const total = gz.chunks.reduce((acc, c) => acc + c.byteLength, 0);
    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of gz.chunks) {
      merged.set(c, off);
      off += c.byteLength;
    }
    expect(zlib.gunzipSync(merged).toString('utf8')).toBe(bigJs);

    const escapeStatus = await new Promise<number>((res, rej) => {
      const req = http.get({ hostname: '127.0.0.1', port, path: '/../package.json' }, (r: RawHttpRes) => {
        r.resume();
        res(r.statusCode ?? 0);
      });
      req.on('error', rej);
    });
    expect(escapeStatus).toBe(403);

    // 3. Full live 2-WS Spa F1 GP race from lobby -> countdown -> 5 lights -> race_go -> finish -> race_results -> /api/leaderboard
    const c1 = await openWsClient(`${wsUrl}?v=2`);
    const c2 = await openWsClient(wsUrl);
    cleanups.push(() => c1.close());
    cleanups.push(() => c2.close());

    c1.send({ t: 'join', room: 'SPA1', car: 'rb19', name: 'Max' });
    const w1 = await c1.nextMsg((m) => m.t === 'welcome');
    const id1 = w1.id as number;

    c2.send({ t: 'join', room: 'SPA1', car: 'sf23', name: 'Charles' });
    const w2 = await c2.nextMsg((m) => m.t === 'welcome');
    const id2 = w2.id as number;

    // 1/2 ready launches synced loading phase!
    c1.send({ t: 'ready', ready: true });
    const [load1, load2] = await Promise.all([
      c1.nextMsg((m) => m.t === 'race_loading'),
      c2.nextMsg((m) => m.t === 'race_loading'),
    ]);
    expect(load1.raceId).toBe(load2.raceId);
    expect((load1.grid as unknown[]).length).toBe(2);

    // Both clients confirm grid_ready -> immediate race_countdown
    c1.send({ t: 'grid_ready' });
    c2.send({ t: 'grid_ready' });
    const [cd1, cd2] = await Promise.all([
      c1.nextMsg((m) => m.t === 'race_countdown'),
      c2.nextMsg((m) => m.t === 'race_countdown'),
    ]);
    expect(cd1.raceId).toBe(load1.raceId);
    expect(cd1.raceId).toBe(cd2.raceId);
    expect((cd1.grid as unknown[]).length).toBe(2);

    // Wait for light 5 and race_go
    await c1.nextMsg((m) => m.t === 'lights' && m.lights === 5);
    const [go1, go2] = await Promise.all([
      c1.nextMsg((m) => m.t === 'race_go'),
      c2.nextMsg((m) => m.t === 'race_go'),
    ]);
    expect(go1.raceStartAt).toBe(go2.raceStartAt);

    // Rooms API reflects 1 active race and 0 lobbies
    const activeSummary = (await (await fetch(`${url}/api/rooms`)).json()) as Record<string, unknown>;
    expect(activeSummary).toMatchObject({ lobbies: 0, activeRaces: 1, players: 2 });

    // Both cars drive all 8 checkpoints and cross Start/Finish
    for (const cp of SPA_CHECKPOINTS) {
      c1.send({ t: 's', d: makeState(cp.x, 0.5, cp.z) });
      c2.send({ t: 's', d: makeState(cp.x, 0.5, cp.z) });
    }
    c1.send({ t: 's', d: makeState(SPA_START_FINISH.x, 0.5, SPA_START_FINISH.z) });
    await c2.nextMsg((m) => m.t === 'cutoff' && m.winnerId === id1);

    c2.send({ t: 's', d: makeState(SPA_START_FINISH.x, 0.5, SPA_START_FINISH.z) });
    const [res1, res2] = await Promise.all([
      c1.nextMsg((m) => m.t === 'race_results'),
      c2.nextMsg((m) => m.t === 'race_results'),
    ]);
    expect(res1.winnerId).toBe(id1);
    expect(res2.winnerId).toBe(id1);
    expect((res1.standings as Array<{ id: number }>).map((s) => s.id)).toEqual([id1, id2]);

    // /api/leaderboard now contains both finishers sorted fastest first
    const lbAfter = (await (await fetch(`${url}/api/leaderboard`)).json()) as {
      leaderboard: Array<{ name: string; car: string; lapMs: number }>;
    };
    expect(lbAfter.leaderboard).toHaveLength(2);
    expect(lbAfter.leaderboard[0].name).toBe('Max');
    expect(lbAfter.leaderboard[0].car).toBe('rb19');
    expect(lbAfter.leaderboard[0].lapMs).toBeGreaterThan(0);

    await Promise.all([c1.close(), c2.close()]);
  });

  it('migrates an active mid-lap Spa race seamlessly across a graceful server restart without breaking checkpoints or standings', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'car-sim-migrate-'));
    cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));
    await fs.writeFile(path.join(tmpDir, 'index.html'), '<!doctype html><html></html>');

    // Shared store simulates Railway Redis persisting across container restart
    const sharedStore = createStore('');
    cleanups.push(() => sharedStore.close());

    const roomOptions = {
      launchDelayMs: 40,
      preStartDelayMs: 0,
      lightStepMs: 20,
      lightsOutHoldMs: 20,
      cutoffMs: 4000,
      standingsIntervalMs: 80,
      reconnectGraceMs: 15_000,
    };

    const server1 = createAppServer({
      port: 0,
      host: '127.0.0.1',
      distDir: tmpDir,
      store: sharedStore,
      roomOptions,
    });
    const s1 = await server1.start();

    const c1 = await openWsClient(s1.wsUrl);
    const c2 = await openWsClient(s1.wsUrl);

    c1.send({ t: 'join', room: 'MIG1', car: 'rb19', name: 'Max' });
    const w1 = await c1.nextMsg((m) => m.t === 'welcome');
    const id1 = w1.id as number;
    const tok1 = w1.resumeToken as string;
    expect(typeof tok1).toBe('string');

    c2.send({ t: 'join', room: 'MIG1', car: 'sf23', name: 'Charles' });
    const w2 = await c2.nextMsg((m) => m.t === 'welcome');
    const id2 = w2.id as number;
    const tok2 = w2.resumeToken as string;

    c1.send({ t: 'ready', ready: true });
    const [load1] = await Promise.all([
      c1.nextMsg((m) => m.t === 'race_loading'),
      c2.nextMsg((m) => m.t === 'race_loading'),
    ]);
    const raceId = load1.raceId as string;

    c1.send({ t: 'grid_ready' });
    c2.send({ t: 'grid_ready' });
    const [go1] = await Promise.all([
      c1.nextMsg((m) => m.t === 'race_go'),
      c2.nextMsg((m) => m.t === 'race_go'),
    ]);
    const origStartAt = go1.raceStartAt as number;

    // Drive through first 4 Spa checkpoints on Server 1 (including sender timestamp ct)
    for (let i = 0; i < 4; i++) {
      const cp = SPA_CHECKPOINTS[i];
      c1.send({ t: 's', d: makeState(cp.x, 0.5, cp.z), ct: 1000 + i * 33 });
      c2.send({ t: 's', d: makeState(cp.x, 0.5, cp.z), ct: 2000 + i * 33 });
    }
    // Confirm Server 1 relays ct cleanly alongside snap
    const snapOnS1 = await c2.nextMsg((m) => m.t === 'snap');
    expect(Array.isArray(snapOnS1.ct)).toBe(true);

    // Track close codes on graceful Server 1 restart
    const c1Closed = new Promise<number>((res) => c1.ws.once('close', (code: unknown) => res(Number(code))));
    const c2Closed = new Promise<number>((res) => c2.ws.once('close', (code: unknown) => res(Number(code))));

    await server1.close({ graceful: true });

    const [restart1, restart2, code1, code2] = await Promise.all([
      c1.nextMsg((m) => m.t === 'server_restarting'),
      c2.nextMsg((m) => m.t === 'server_restarting'),
      c1Closed,
      c2Closed,
    ]);
    expect(restart1.t).toBe('server_restarting');
    expect(restart2.t).toBe('server_restarting');
    expect(code1).toBe(4012);
    expect(code2).toBe(4012);

    // Boot Server 2 using the same Redis-backed store
    const server2 = createAppServer({
      port: 0,
      host: '127.0.0.1',
      distDir: tmpDir,
      store: sharedStore,
      roomOptions,
    });
    cleanups.push(() => server2.close());
    const s2 = await server2.start();

    const r1 = await openWsClient(s2.wsUrl);
    const r2 = await openWsClient(s2.wsUrl);
    cleanups.push(() => r1.close());
    cleanups.push(() => r2.close());

    r1.send({ t: 'resume', token: tok1, raceId, room: 'MIG1', car: 'rb19', name: 'Max' });
    r2.send({ t: 'resume', token: tok2, raceId, room: 'MIG1', car: 'sf23', name: 'Charles' });

    const [resumed1, resumed2] = await Promise.all([
      r1.nextMsg((m) => m.t === 'resumed'),
      r2.nextMsg((m) => m.t === 'resumed'),
    ]);

    expect(resumed1.phase).toBe('racing');
    expect(resumed1.id).toBe(id1);
    expect(resumed1.raceId).toBe(raceId);
    expect(resumed1.raceStartAt).toBe(origStartAt);
    expect(resumed2.phase).toBe('racing');
    expect(resumed2.id).toBe(id2);
    expect(resumed2.raceStartAt).toBe(origStartAt);

    // Standings preserved checkpoints 0..3 (checkpoint === 4)
    const standings1 = resumed1.standings as Array<{ id: number; checkpoint: number }>;
    expect(standings1.find((s) => s.id === id1)?.checkpoint).toBe(4);
    expect(standings1.find((s) => s.id === id2)?.checkpoint).toBe(4);

    // Drive remaining Spa checkpoints (4..8) and cross Start/Finish on Server 2!
    for (let i = 4; i < SPA_CHECKPOINTS.length; i++) {
      const cp = SPA_CHECKPOINTS[i];
      r1.send({ t: 's', d: makeState(cp.x, 0.5, cp.z), ct: 3000 + i * 33 });
      r2.send({ t: 's', d: makeState(cp.x, 0.5, cp.z), ct: 4000 + i * 33 });
    }
    r1.send({ t: 's', d: makeState(SPA_START_FINISH.x, 0.5, SPA_START_FINISH.z), ct: 5000 });
    await r2.nextMsg((m) => m.t === 'cutoff' && m.winnerId === id1);

    r2.send({ t: 's', d: makeState(SPA_START_FINISH.x, 0.5, SPA_START_FINISH.z), ct: 5100 });
    const [fin1, fin2] = await Promise.all([
      r1.nextMsg((m) => m.t === 'race_results'),
      r2.nextMsg((m) => m.t === 'race_results'),
    ]);
    expect(fin1.winnerId).toBe(id1);
    expect(fin2.winnerId).toBe(id1);
    expect((fin1.standings as Array<{ id: number; finished: boolean }>).every((s) => s.finished)).toBe(true);

    // Voluntary quit still forbids resuming/rejoining!
    const quitter = await openWsClient(s2.wsUrl);
    cleanups.push(() => quitter.close());
    quitter.send({ t: 'join', room: 'QUIT1', car: 'w14', name: 'George' });
    const qw = await quitter.nextMsg((m) => m.t === 'welcome');
    const qTok = qw.resumeToken as string;
    quitter.send({ t: 'ready', ready: true });
    const qLoad = await quitter.nextMsg((m) => m.t === 'race_loading');
    const qRaceId = qLoad.raceId as string;
    // Voluntary quit via leave_race
    quitter.send({ t: 'leave_race' });
    quitter.send({ t: 'resume', token: qTok, raceId: qRaceId, room: 'QUIT1' });
    const failed = await quitter.nextMsg((m) => m.t === 'resume_failed');
    expect(failed.t).toBe('resume_failed');

    await Promise.all([r1.close(), r2.close(), quitter.close()]);
  });

  it('holds on the starting grid for 15 seconds by default so players can connect a phone wheel before light 1', () => {
    let clock = 50_000;
    const manager = new RoomManager({ now: () => clock, lightsOutHoldMs: 600 });
    expect(manager.preStartDelayMs).toBe(15_000);

    const inbox: Msg[] = [];
    const c1 = manager.attach((m: Msg) => inbox.push(m));
    manager.handleMessage(c1, { t: 'join', room: 'WAIT1', car: 'rb19', name: 'Max' }, clock);
    manager.handleMessage(c1, { t: 'ready', ready: true }, clock);

    clock += 3000;
    manager.flushTick(clock);
    expect(inbox.some((m) => m.t === 'race_loading')).toBe(true);

    inbox.length = 0;
    manager.handleMessage(c1, { t: 'grid_ready' }, clock);
    const cd = inbox.find((m) => m.t === 'race_countdown');
    expect(cd).toBeDefined();
    expect(cd!.lights).toBe(0);
    expect(cd!.preStartMs).toBe(15_000);
    expect(cd!.preStartEndsAt).toBe(clock + 15_000);

    // Still 0 lights after 14,999 ms
    clock += 14_999;
    manager.flushTick(clock);
    expect(inbox.filter((m) => m.t === 'lights')).toHaveLength(0);

    // Exactly at 15,000 ms, Light 1 illuminates
    clock += 1;
    manager.flushTick(clock);
    expect(inbox.filter((m) => m.t === 'lights').map((m) => m.lights)).toEqual([1]);

    // Lights 2..5 and race_go follow on standard 900 ms cadence
    for (let i = 2; i <= 5; i++) {
      clock += 900;
      manager.flushTick(clock);
    }
    expect(inbox.filter((m) => m.t === 'lights').map((m) => m.lights)).toEqual([1, 2, 3, 4, 5]);
    clock += 600;
    manager.flushTick(clock);
    expect(inbox.some((m) => m.t === 'race_go')).toBe(true);
  });
});
