import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CarInterpolator,
  INTERP_DELAY_MS,
  MAX_EXTRAP_MS,
} from '../src/multiplayer/interpolator';
import {
  createEmptyNetState,
  F1_CAR_IDS,
  FLAG_DIRT,
  FLAG_LAMPS,
  FLAG_REV,
  FLAG_SLIP,
  isF1CarId,
  normalizeRoomCode,
  packState,
  randomRoomCode,
  readSavedPlayerName,
  resolveMultiplayerUrl,
  sanitizePlayerName,
  savePlayerName,
  unpackState,
  type CarNetState,
  type CutoffInfo,
  type HitEvent,
  type LobbyState,
  type PlayerInfo,
  type RacePhase,
  type RaceResults,
} from '../src/multiplayer/protocol';
import {
  MultiplayerClient,
  type CountdownInfo,
  type GridLoadingInfo,
  type GridReadyStatus,
  type RacerFinishedInfo,
  type StandingsInfo,
} from '../src/multiplayer/client';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = 0; // CONNECTING
  sent: Record<string, unknown>[] = [];
  closed = false;

  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3; // CLOSED
  }

  simulateOpen(): void {
    this.readyState = 1; // OPEN
    this.onopen?.({} as Event);
  }

  simulateMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  simulateRawMessage(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }

  simulateClose(code = 1006): void {
    this.readyState = 3; // CLOSED
    this.onclose?.({ code } as CloseEvent);
  }

  simulateErrorAndClose(): void {
    this.onerror?.({} as Event);
    this.simulateClose();
  }
}

function makeState(overrides: Partial<CarNetState> = {}): CarNetState {
  return { ...createEmptyNetState(), ...overrides };
}

describe('multiplayer protocol (Spa F1 GP)', () => {
  it('exposes the 5 F1 2023 car IDs and validates them', () => {
    expect(F1_CAR_IDS).toEqual(['rb19', 'w14', 'sf23', 'mcl60', 'amr23']);
    for (const id of F1_CAR_IDS) expect(isF1CarId(id)).toBe(true);
    expect(isF1CarId('a110')).toBe(false);
    expect(isF1CarId('quattro')).toBe(false);
    expect(isF1CarId(null)).toBe(false);
  });

  it('packs and unpacks CarNetState with fixed rounding and flag bitmask', () => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 3);
    const input = makeState({
      t: 1000,
      x: 12.34567,
      y: -0.45678,
      z: 99.9994,
      qx: q.x,
      qy: q.y,
      qz: q.z,
      qw: q.w,
      vx: 15.678,
      vy: -1.234,
      vz: 42.119,
      steer: -0.3456,
      spin: 4.5678,
      speed: 45.236,
      brake: 0.7894,
      rev: true,
      lamps: true,
      onDirt: true,
      slip: 0.8,
    });

    const tuple = packState(input);
    expect(tuple).toHaveLength(15);
    expect(tuple[0]).toBe(12.346);
    expect(tuple[1]).toBe(-0.457);
    expect(tuple[2]).toBe(99.999);
    expect(tuple[7]).toBe(15.68);
    expect(tuple[8]).toBe(-1.23);
    expect(tuple[9]).toBe(42.12);
    expect(tuple[10]).toBe(-0.346);
    expect(tuple[11]).toBe(4.568);
    expect(tuple[12]).toBe(45.24);
    expect(tuple[13]).toBe(0.789);
    expect(tuple[14]).toBe(FLAG_REV | FLAG_LAMPS | FLAG_DIRT | FLAG_SLIP);

    const out = createEmptyNetState();
    const decoded = unpackState(2000, tuple, out);
    expect(decoded).toBe(out);
    expect(out.t).toBe(2000);
    expect(out.x).toBeCloseTo(12.346, 5);
    expect(out.y).toBeCloseTo(-0.457, 5);
    expect(out.z).toBeCloseTo(99.999, 5);
    expect(Math.hypot(out.qx, out.qy, out.qz, out.qw)).toBeCloseTo(1, 6);
    expect(out.qx).toBeCloseTo(q.x, 3);
    expect(out.qy).toBeCloseTo(q.y, 3);
    expect(out.qz).toBeCloseTo(q.z, 3);
    expect(out.qw).toBeCloseTo(q.w, 3);
    expect(out.vx).toBe(15.68);
    expect(out.steer).toBe(-0.346);
    expect(out.rev).toBe(true);
    expect(out.lamps).toBe(true);
    expect(out.onDirt).toBe(true);
    expect(out.slip).toBeGreaterThan(0.45);
  });

  it('sets FLAG_SLIP only when slip > 0.45', () => {
    const below = packState(makeState({ slip: 0.45 }));
    const above = packState(makeState({ slip: 0.46 }));
    expect(below[14] & FLAG_SLIP).toBe(0);
    expect(above[14] & FLAG_SLIP).toBe(FLAG_SLIP);
  });

  it('rejects malformed tuples (bad length, NaN, Infinity) and normalizes degenerate quaternions', () => {
    expect(unpackState(100, [1, 2, 3])).toBeNull();
    expect(unpackState(Number.NaN, packState(makeState()))).toBeNull();

    const withNaN = [...packState(makeState())];
    withNaN[5] = Number.NaN;
    expect(unpackState(100, withNaN)).toBeNull();

    const withInf = [...packState(makeState())];
    withInf[0] = Number.POSITIVE_INFINITY;
    expect(unpackState(100, withInf)).toBeNull();

    const zeroQuat = [...packState(makeState())];
    zeroQuat[3] = 0;
    zeroQuat[4] = 0;
    zeroQuat[5] = 0;
    zeroQuat[6] = 0;
    const res = unpackState(500, zeroQuat);
    expect(res).not.toBeNull();
    expect([res!.qx, res!.qy, res!.qz, res!.qw]).toEqual([0, 0, 0, 1]);

    const scaledQuat = [...packState(makeState())];
    scaledQuat[3] = 0;
    scaledQuat[4] = 3;
    scaledQuat[5] = 0;
    scaledQuat[6] = 4;
    const norm = unpackState(500, scaledQuat);
    expect(norm!.qy).toBeCloseTo(0.6, 6);
    expect(norm!.qw).toBeCloseTo(0.8, 6);
  });

  it('sanitizes player names cleanly', () => {
    expect(sanitizePlayerName('  Max\x00\x1f Verstappen  ')).toBe('Max Verstappen');
    expect(sanitizePlayerName('   \t\n\x07  ')).toBe('Driver');
    expect(sanitizePlayerName('A Very Long Racing Driver Name 12345')).toBe('A Very Long Racing');
    expect(sanitizePlayerName('A Very Long Racing Driver Name 12345').length).toBeLessThanOrEqual(18);
  });

  it('normalizes and generates room codes', () => {
    expect(normalizeRoomCode()).toBe('public');
    expect(normalizeRoomCode(null)).toBe('public');
    expect(normalizeRoomCode('')).toBe('public');
    expect(normalizeRoomCode('   ')).toBe('public');
    expect(normalizeRoomCode('public')).toBe('public');
    expect(normalizeRoomCode('PUBLIC')).toBe('public');
    expect(normalizeRoomCode('ab12')).toBe('AB12');
    expect(normalizeRoomCode('  spa2026  ')).toBe('SPA2026');
    expect(normalizeRoomCode('abc')).toBe('public');
    expect(normalizeRoomCode('ABCDEFGHI')).toBe('public');
    expect(normalizeRoomCode('AB-12')).toBe('public');

    const allowed = new Set('ABCDEFGHJKLMNPQRSTUVWXYZ23456789'.split(''));
    for (let i = 0; i < 40; i++) {
      const code = randomRoomCode();
      expect(code).toHaveLength(4);
      for (const ch of code) expect(allowed.has(ch)).toBe(true);
      expect(normalizeRoomCode(code)).toBe(code);
    }
  });

  it('reads and saves player names safely in Node and with localStorage', () => {
    const generated = readSavedPlayerName();
    expect(generated).toMatch(/^Driver-\d{3}$/);
    expect(() => savePlayerName('Senna')).not.toThrow();

    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });
    try {
      savePlayerName('  Charles\x00Leclerc  ');
      expect(store.get('car-simulator-name')).toBe('CharlesLeclerc');
      expect(readSavedPlayerName()).toBe('CharlesLeclerc');

      store.clear();
      const autoName = readSavedPlayerName();
      expect(autoName).toMatch(/^Driver-\d{3}$/);
      expect(store.get('car-simulator-name')).toBe(autoName);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resolves multiplayer WebSocket URLs across query params, env, GitHub Pages, and hosts', () => {
    expect(
      resolveMultiplayerUrl(
        { protocol: 'https:', host: 'play.example.com', hostname: 'play.example.com', search: '?solo=1' },
        'wss://env.example.com/ws',
      ),
    ).toBeNull();

    expect(
      resolveMultiplayerUrl(
        { protocol: 'https:', host: 'mablr.github.io', hostname: 'mablr.github.io', search: '?mp=wss://custom.host/ws' },
        '',
      ),
    ).toBe('wss://custom.host/ws');

    expect(
      resolveMultiplayerUrl(
        { protocol: 'https:', host: 'play.example.com', hostname: 'play.example.com', search: '?mp=http://bad.host' },
        'wss://env.example.com/ws',
      ),
    ).toBe('wss://env.example.com/ws');

    expect(resolveMultiplayerUrl(undefined, '')).toBeNull();
    expect(resolveMultiplayerUrl(undefined, 'ws://localhost:3000/ws')).toBe('ws://localhost:3000/ws');

    expect(
      resolveMultiplayerUrl(
        { protocol: 'https:', host: 'mablr.github.io', hostname: 'mablr.github.io', search: '' },
        '',
      ),
    ).toBeNull();

    expect(
      resolveMultiplayerUrl(
        { protocol: 'https:', host: 'sim.up.railway.app', hostname: 'sim.up.railway.app', search: '' },
        '',
      ),
    ).toBe('wss://sim.up.railway.app/ws');

    expect(
      resolveMultiplayerUrl(
        { protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', search: '' },
        '',
      ),
    ).toBe('ws://localhost:3000/ws');
  });
});

describe('CarInterpolator', () => {
  it('returns false when empty and holds first snapshot before render window', () => {
    const interp = new CarInterpolator();
    const out = createEmptyNetState();
    expect(interp.sample(1000, out)).toBe(false);

    interp.push(makeState({ x: 5, z: 10 }), 1000);
    expect(interp.sample(1000, out)).toBe(true);
    expect(out.x).toBe(5);
    expect(out.z).toBe(10);
  });

  it('interpolates position with cubic Hermite spline using velocities', () => {
    const interp = new CarInterpolator();
    const out = createEmptyNetState();

    // Accelerating motion: x(t) = 0.5 * a * t^2 with a = 20 m/s^2 over 0.2 s
    interp.push(makeState({ x: 0, vx: 0, steer: 0, brake: 0, lamps: false }), 1000);
    interp.push(makeState({ x: 0.4, vx: 4, steer: 0.4, brake: 0.6, lamps: true }), 1200);

    expect(interp.sample(1100 + INTERP_DELAY_MS, out)).toBe(true);
    expect(out.x).toBeCloseTo(0.1, 5);
    expect(out.vx).toBeCloseTo(2.0, 5);
    expect(out.steer).toBeCloseTo(0.2, 5);
    expect(out.brake).toBeCloseTo(0.3, 5);
    expect(out.lamps).toBe(true);
  });

  it('slerps quaternions along the shortest arc (including antipodal sign flip) and unwraps spin', () => {
    const interp = new CarInterpolator();
    const out = createEmptyNetState();

    const qStart = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0);
    const qEnd = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    interp.push(makeState({ qx: qStart.x, qy: qStart.y, qz: qStart.z, qw: qStart.w, spin: 6.1 }), 1000);
    interp.push(makeState({ qx: -qEnd.x, qy: -qEnd.y, qz: -qEnd.z, qw: -qEnd.w, spin: 0.2 }), 1100);

    expect(interp.sample(1050 + INTERP_DELAY_MS, out)).toBe(true);

    const qExpected = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4);
    const dot = Math.abs(
      out.qx * qExpected.x + out.qy * qExpected.y + out.qz * qExpected.z + out.qw * qExpected.w,
    );
    expect(dot).toBeCloseTo(1, 5);

    const expectedMidSpin = 6.1 + (0.2 - 6.1 + Math.PI * 2) * 0.5;
    expect(out.spin).toBeCloseTo(expectedMidSpin, 4);
  });

  it('snaps cleanly on teleports (> 18 m) without rubber-banding', () => {
    const interp = new CarInterpolator();
    const out = createEmptyNetState();

    interp.push(makeState({ x: 0, z: 0 }), 1000);
    interp.push(makeState({ x: 2, z: 0 }), 1040);
    interp.push(makeState({ x: 52, z: 0 }), 1080);

    expect(interp.sample(1050 + INTERP_DELAY_MS, out)).toBe(true);
    expect(out.x).toBe(52);
  });

  it('dead-reckons with exponential damping and clamps at MAX_EXTRAP_MS', () => {
    const interp = new CarInterpolator();
    const out = createEmptyNetState();

    interp.push(makeState({ x: 10, vx: 20, speed: 20 }), 1000);

    expect(interp.sample(1100 + INTERP_DELAY_MS, out)).toBe(true);
    const damp100 = Math.exp(-3 * 0.1);
    expect(out.x).toBeCloseTo(10 + 20 * ((1 - damp100) / 3), 4);
    expect(out.vx).toBeCloseTo(20 * damp100, 4);
    expect(out.x).toBeGreaterThan(10);
    expect(out.x).toBeLessThan(12);

    const outAtMax = createEmptyNetState();
    const outFar = createEmptyNetState();
    interp.sample(1000 + MAX_EXTRAP_MS + INTERP_DELAY_MS, outAtMax);
    interp.sample(1000 + 2000 + INTERP_DELAY_MS, outFar);
    expect(outFar.x).toBeCloseTo(outAtMax.x, 6);
    expect(outFar.vx).toBeCloseTo(outAtMax.vx, 6);

    interp.reset();
    expect(interp.sample(2000, out)).toBe(false);
  });

  it('handles ring buffer wraparound beyond 12 snapshots', () => {
    const interp = new CarInterpolator();
    const out = createEmptyNetState();

    for (let i = 0; i < 20; i++) {
      interp.push(makeState({ x: i * 1.0, vx: 25 }), 1000 + i * 40);
    }

    expect(interp.sample(1740 + INTERP_DELAY_MS, out)).toBe(true);
    expect(out.x).toBeCloseTo(18.5, 4);
  });

  it('de-jitters bursty Wi-Fi arrivals using sender sourceTimeMs without velocity spikes', () => {
    const interp = new CarInterpolator();
    const out = createEmptyNetState();
    // F1 car cruising at 80 m/s (288 km/h) sending every 33 ms:
    // Packet 2 hits a 45 ms Wi-Fi stall, Packet 3 arrives only 5 ms after Packet 2
    interp.push(makeState({ x: 0, vx: 80, speed: 80 }), 1000, 5000);
    interp.push(makeState({ x: 2.64, vx: 80, speed: 80 }), 1078, 5033);
    interp.push(makeState({ x: 5.28, vx: 80, speed: 80 }), 1083, 5066);
    interp.push(makeState({ x: 7.92, vx: 80, speed: 80 }), 1100, 5099);

    let prevX = -Infinity;
    for (let t = 1100; t <= 1185; t += 10) {
      expect(interp.sample(t, out)).toBe(true);
      if (prevX > -Infinity) {
        const dx = out.x - prevX;
        expect(dx).toBeGreaterThanOrEqual(-0.01);
        expect(dx).toBeLessThan(1.4); // never spikes to 1700 km/h!
      }
      prevX = out.x;
    }
  });

  it('does not falsely teleport a 340 km/h F1 car across a 220 ms packet gap', () => {
    const interp = new CarInterpolator();
    const out = createEmptyNetState();
    // 95 m/s over 220 ms = 20.9 m (> 18 m legacy constant, but valid for 340 km/h)
    interp.push(makeState({ x: 0, vx: 95, speed: 95 }), 1000, 1000);
    interp.push(makeState({ x: 20.9, vx: 95, speed: 95 }), 1220, 1220);

    // Midpoint at 1110 + INTERP_DELAY_MS should smoothly interpolate ~10.45 m instead of wiping buffer to 20.9 m
    expect(interp.sample(1110 + INTERP_DELAY_MS, out)).toBe(true);
    expect(out.x).toBeGreaterThan(8.0);
    expect(out.x).toBeLessThan(13.0);
  });

  it('rotates yaw smoothly along corners during short extrapolation when >= 2 snapshots exist', () => {
    const interp = new CarInterpolator();
    const out = createEmptyNetState();
    const q0 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0);
    const q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.1);
    interp.push(makeState({ x: 0, z: 0, vx: 0, vz: 50, qx: q0.x, qy: q0.y, qz: q0.z, qw: q0.w, speed: 50 }), 1000);
    interp.push(makeState({ x: 0.25, z: 5, vx: 5, vz: 49.7, qx: q1.x, qy: q1.y, qz: q1.z, qw: q1.w, speed: 50 }), 1100);

    // Extrapolate 100 ms past latest snapshot
    expect(interp.sample(1200 + INTERP_DELAY_MS, out)).toBe(true);
    const yawOut = Math.atan2(
      2 * (out.qx * out.qz + out.qw * out.qy),
      1 - 2 * (out.qx * out.qx + out.qy * out.qy),
    );
    expect(yawOut).toBeGreaterThan(0.14); // continued turning instead of freezing at 0.10
  });
});

describe('MultiplayerClient (Spa F1 GP)', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs complete Spa F1 GP lifecycle: lobby -> ready -> countdown -> lights -> racing -> standings/snap/hit/cutoff -> results -> leaveRaceToLobby', () => {
    const phases: RacePhase[] = [];
    const lobbies: LobbyState[] = [];
    const countdowns: CountdownInfo[] = [];
    const lightSteps: number[] = [];
    const raceStarts: number[] = [];
    const standingsList: StandingsInfo[] = [];
    const finishes: RacerFinishedInfo[] = [];
    const cutoffs: CutoffInfo[] = [];
    const resultsList: RaceResults[] = [];
    const lockedReasons: string[] = [];
    const joined: PlayerInfo[] = [];
    const left: number[] = [];
    const metas: PlayerInfo[] = [];
    const snaps: { id: number; x: number; arrivalMs: number }[] = [];
    const hits: HitEvent[] = [];
    const collisionChanges: boolean[] = [];

    const client = new MultiplayerClient({
      room: 'spa1',
      car: 'rb19',
      name: '  Max\x00  ',
      raceId: 'old-race-99',
      url: 'wss://sim.example/ws',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
      callbacks: {
        onPhase: (p) => phases.push(p),
        onLobby: (l) => lobbies.push(l),
        onCountdown: (c) => countdowns.push(c),
        onLights: (n) => lightSteps.push(n),
        onRaceGo: (t) => raceStarts.push(t),
        onStandings: (s) => standingsList.push(s),
        onRacerFinished: (f) => finishes.push(f),
        onCutoff: (c) => cutoffs.push(c),
        onResults: (r) => resultsList.push(r),
        onLocked: (r) => lockedReasons.push(r),
        onPeerJoin: (p) => joined.push(p),
        onPeerLeave: (id) => left.push(id),
        onPeerMeta: (p) => metas.push(p),
        onPeerState: (id, st, arrivalMs) => snaps.push({ id, x: st.x, arrivalMs }),
        onHit: (h) => hits.push(h),
        onCollisionsChange: (c) => collisionChanges.push(c),
      },
    });

    client.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0];
    expect(client.getPhase()).toBe('connecting');

    // WS open sends join (with optional raceId once)
    ws.simulateOpen();
    expect(ws.sent).toEqual([
      { t: 'join', room: 'SPA1', car: 'rb19', name: 'Max', raceId: 'old-race-99' },
    ]);

    // Server notifies old raceId was locked and places us in a fresh open lobby
    ws.simulateMessage({ t: 'locked', reason: 'race_in_progress' });
    expect(lockedReasons).toEqual(['race_in_progress']);

    ws.simulateMessage({
      t: 'lobby',
      room: 'SPA1',
      selfId: 7,
      players: [
        { id: 7, name: 'Max', car: 'rb19', color: '#39c5ff', ready: false },
        { id: 2, name: 'Lewis', car: 'w14', color: '#35d07f', ready: false },
      ],
      readyCount: 0,
      neededCount: 1,
      launchingAt: null,
      collisions: true,
    });

    expect(client.getPhase()).toBe('lobby');
    expect(client.getLobbyState()).toMatchObject({
      room: 'SPA1',
      readyCount: 0,
      neededCount: 1,
      launchingAt: null,
      collisions: true,
      selfId: 7,
      selfColor: '#39c5ff',
      selfName: 'Max',
      selfCar: 'rb19',
      selfReady: false,
    });
    expect(joined).toEqual([{ id: 2, name: 'Lewis', car: 'w14', color: '#35d07f' }]);

    // Update car, name, collisions, ready in lobby
    ws.sent = [];
    client.setCar('sf23');
    client.setName('Charles');
    client.setCollisions(true);
    client.setReady(true);
    expect(ws.sent).toEqual([
      { t: 'meta', car: 'sf23' },
      { t: 'meta', name: 'Charles' },
      { t: 'cfg', collisions: true },
      { t: 'ready', ready: true },
    ]);
    expect(client.getLobbyState().selfReady).toBe(true);

    // Server broadcasts updated lobby with 3s launch countdown
    ws.simulateMessage({
      t: 'lobby',
      room: 'SPA1',
      selfId: 7,
      players: [
        { id: 7, name: 'Charles', car: 'sf23', color: '#39c5ff', ready: true },
        { id: 2, name: 'Lewis', car: 'w14', color: '#35d07f', ready: false },
      ],
      readyCount: 1,
      neededCount: 1,
      launchingAt: Date.now() + 3000,
      collisions: true,
    });
    expect(client.getLobbyState().launchingAt).toBe(Date.now() + 3000);

    // Peer meta update
    ws.simulateMessage({ t: 'meta', id: 2, name: 'Hamilton', car: 'mcl60' });
    expect(metas).toEqual([{ id: 2, name: 'Hamilton', car: 'mcl60', color: '#35d07f' }]);

    // Countdown begins (15s pre-start wait + 5 F1 red lights)
    ws.simulateMessage({
      t: 'race_countdown',
      raceId: 'race-42',
      lights: 0,
      preStartMs: 15_000,
      collisions: true,
      grid: [
        { id: 7, slot: 0, x: 251.5, z: 810.9, heading: 0.515, name: 'Charles', car: 'sf23', color: '#39c5ff' },
        { id: 2, slot: 1, x: 245.2, z: 804.1, heading: 0.515, name: 'Hamilton', car: 'mcl60', color: '#35d07f' },
      ],
    });
    expect(client.getPhase()).toBe('countdown');
    expect(countdowns).toHaveLength(1);
    expect(countdowns[0]).toMatchObject({ raceId: 'race-42', lights: 0, preStartMs: 15_000, collisions: true, selfId: 7 });
    expect(countdowns[0].grid).toHaveLength(2);

    // Lights 1..5
    for (let l = 1; l <= 5; l++) {
      ws.simulateMessage({ t: 'lights', lights: l });
    }
    expect(lightSteps).toEqual([1, 2, 3, 4, 5]);

    // Lights out -> racing!
    ws.simulateMessage({ t: 'race_go', raceStartAt: 123456 });
    expect(client.getPhase()).toBe('racing');
    expect(raceStarts).toEqual([123456]);

    // Outgoing state rate-limited at 30 Hz (>= 33 ms) with sender simulation clock ct
    ws.sent = [];
    client.sendState(makeState({ x: 10 }), 1000);
    client.sendState(makeState({ x: 11 }), 1015);
    client.sendState(makeState({ x: 12 }), 1032);
    client.sendState(makeState({ x: 13 }), 1033);
    expect(ws.sent).toHaveLength(2);
    expect(ws.sent[0].t).toBe('s');
    expect(ws.sent[0].ct).toBe(1000);
    expect((ws.sent[0].d as number[])[0]).toBe(10);
    expect(ws.sent[1].ct).toBe(1033);
    expect((ws.sent[1].d as number[])[0]).toBe(13);

    // Incoming snap: decodes peer 2, skips self 7 and malformed entries
    const d2 = packState(makeState({ x: 300.5, z: 820.25 }));
    const d7 = packState(makeState({ x: 999 }));
    ws.simulateMessage({
      t: 'snap',
      st: Date.now(),
      p: [
        [2, ...d2],
        [7, ...d7],
        [99, 1, 2],
      ],
    });
    expect(snaps).toHaveLength(1);
    expect(snaps[0].id).toBe(2);
    expect(snaps[0].x).toBeCloseTo(300.5, 3);

    // Outgoing hit: impulse clamped <= 14 & 150 ms per-target cooldown
    ws.sent = [];
    client.sendHit(2, 28, 0, 0, 2000);
    client.sendHit(2, 5, 0, 0, 2100);
    client.sendHit(2, 5, 0, 0, 2150);
    expect(ws.sent).toEqual([
      { t: 'hit', to: 2, ix: 14, iy: 0, iz: 0 },
      { t: 'hit', to: 2, ix: 5, iy: 0, iz: 0 },
    ]);

    // Incoming hit (clamped defensively to <= 14)
    ws.simulateMessage({ t: 'hit', from: 2, ix: -20, iy: 0, iz: 0 });
    expect(hits).toEqual([{ from: 2, ix: -14, iy: 0, iz: 0 }]);

    // Live standings
    ws.simulateMessage({
      t: 'standings',
      raceMs: 52_100,
      cutoffAt: null,
      list: [
        { pos: 1, id: 7, name: 'Charles', car: 'sf23', color: '#39c5ff', checkpoint: 5, progress: 0.68, finished: false, finishMs: null, gapMs: 0, dnf: false },
        { pos: 2, id: 2, name: 'Hamilton', car: 'mcl60', color: '#35d07f', checkpoint: 5, progress: 0.64, finished: false, finishMs: null, gapMs: 1400, dnf: false },
      ],
    });
    expect(standingsList).toHaveLength(1);
    expect(standingsList[0].list[0].pos).toBe(1);

    // 1st finisher + 60s cutoff
    ws.simulateMessage({
      t: 'racer_finished',
      id: 7,
      name: 'Charles',
      car: 'sf23',
      position: 1,
      finishMs: 103_450,
    });
    expect(finishes).toEqual([
      { id: 7, name: 'Charles', car: 'sf23', position: 1, finishMs: 103_450 },
    ]);

    ws.simulateMessage({
      t: 'cutoff',
      winnerId: 7,
      winnerName: 'Charles',
      winnerCar: 'sf23',
      winnerMs: 103_450,
      cutoffAt: Date.now() + 60_000,
    });
    expect(cutoffs).toHaveLength(1);
    expect(cutoffs[0].winnerId).toBe(7);

    // Final results + leaderboard
    ws.simulateMessage({
      t: 'race_results',
      winnerId: 7,
      standings: [
        { pos: 1, id: 7, name: 'Charles', car: 'sf23', color: '#39c5ff', checkpoint: 8, progress: 1, finished: true, finishMs: 103_450, gapMs: 0, dnf: false },
        { pos: 2, id: 2, name: 'Hamilton', car: 'mcl60', color: '#35d07f', checkpoint: 7, progress: 0.91, finished: false, finishMs: null, gapMs: null, dnf: true },
      ],
      leaderboard: [
        { name: 'Charles', car: 'sf23', lapMs: 103_450, finishedAt: Date.now() },
      ],
    });
    expect(client.getPhase()).toBe('results');
    expect(resultsList).toHaveLength(1);
    expect(resultsList[0].standings[1].dnf).toBe(true);
    expect(resultsList[0].leaderboard[0].lapMs).toBe(103_450);

    // Ping every 3000 ms & pong RTT smoothing
    ws.sent = [];
    vi.advanceTimersByTime(3000);
    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0].t).toBe('ping');
    const pingTs = ws.sent[0].ts as number;
    vi.advanceTimersByTime(38);
    ws.simulateMessage({ t: 'pong', ts: pingTs, st: Date.now() });
    expect(client.getLobbyState().pingMs).toBe(38);

    // Leave race/results to fresh open lobby (never passes old raceId!)
    ws.sent = [];
    client.leaveRaceToLobby();
    expect(left).toEqual([2]);
    expect(client.getPhase()).toBe('connecting');
    expect(ws.sent).toEqual([
      { t: 'join', room: 'SPA1', car: 'sf23', name: 'Charles' },
    ]);

    // Room switch & invite URLs
    ws.sent = [];
    client.setRoom('f1gp');
    expect(ws.sent).toEqual([
      { t: 'join', room: 'F1GP', car: 'sf23', name: 'Charles' },
    ]);
    expect(
      client.getInviteUrl({
        origin: 'https://car.up.railway.app',
        pathname: '/',
        search: '?solo=1&mp=wss://custom/ws',
      }),
    ).toBe('https://car.up.railway.app/?mp=wss%3A%2F%2Fcustom%2Fws&map=spa&room=F1GP');

    client.setRoom('public');
    expect(
      client.getInviteUrl({ origin: 'https://car.up.railway.app', pathname: '/', search: '' }),
    ).toBe('https://car.up.railway.app/?map=spa');

    // Malformed payloads ignored safely
    ws.simulateRawMessage('not-json{{{');
    ws.simulateMessage({ t: 'cfg', collisions: false });
    expect(collisionChanges).toEqual([false]);

    // Disconnect cleans up cleanly
    client.disconnect();
    expect(ws.closed).toBe(true);
    expect(client.getPhase()).toBe('offline');
    expect(phases).toEqual([
      'connecting',
      'lobby',
      'countdown',
      'racing',
      'results',
      'connecting',
      'offline',
    ]);
    expect(lobbies.length).toBeGreaterThan(0);
  });

  it('handles synced loading phase -> sendGridReady() -> grid_ready_status -> race_countdown -> race_go and allows sendState during loading', () => {
    const phases: RacePhase[] = [];
    const loadings: GridLoadingInfo[] = [];
    const readyStatuses: GridReadyStatus[] = [];
    const countdowns: CountdownInfo[] = [];
    const raceStarts: number[] = [];
    const joined: PlayerInfo[] = [];
    const collisionChanges: boolean[] = [];

    const client = new MultiplayerClient({
      room: 'public',
      car: 'rb19',
      name: 'Max',
      url: 'wss://sim.example/ws',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
      callbacks: {
        onPhase: (p) => phases.push(p),
        onLoading: (info) => loadings.push(info),
        onGridReadyStatus: (status) => readyStatuses.push(status),
        onCountdown: (info) => countdowns.push(info),
        onRaceGo: (t) => raceStarts.push(t),
        onPeerJoin: (p) => joined.push(p),
        onCollisionsChange: (c) => collisionChanges.push(c),
      },
    });

    client.connect();
    const ws = FakeWebSocket.instances[0];
    ws.simulateOpen();

    ws.simulateMessage({
      t: 'lobby',
      room: 'public',
      selfId: 1,
      players: [
        { id: 1, name: 'Max', car: 'rb19', color: '#39c5ff', ready: true },
        { id: 2, name: 'Lewis', car: 'w14', color: '#35d07f', ready: false },
      ],
      readyCount: 1,
      neededCount: 1,
      launchingAt: Date.now() + 3000,
      collisions: true,
    });
    expect(client.getPhase()).toBe('lobby');

    const grid = [
      { id: 1, slot: 0, x: 251.56, z: 810.97, heading: 0.515, name: 'Max', car: 'rb19', color: '#39c5ff' },
      { id: 2, slot: 1, x: 245.2, z: 804.1, heading: 0.515, name: 'Lewis', car: 'w14', color: '#35d07f' },
    ];

    // Transition into synced loading phase
    ws.simulateMessage({
      t: 'race_loading',
      raceId: 'race-loading-1',
      grid,
      collisions: false,
      readyCount: 0,
      totalCount: 2,
    });

    expect(client.getPhase()).toBe('loading');
    expect(client.getLobbyState().launchingAt).toBeNull();
    expect(collisionChanges).toEqual([false]);
    expect(joined).toEqual([{ id: 2, name: 'Lewis', car: 'w14', color: '#35d07f' }]);
    expect(loadings).toEqual([
      {
        raceId: 'race-loading-1',
        grid,
        collisions: false,
        selfId: 1,
        readyCount: 0,
        totalCount: 2,
      },
    ]);

    // Client sends grid_ready AND sendState is permitted during loading
    ws.sent = [];
    client.sendGridReady();
    client.sendState(makeState({ x: 251.56, z: 810.97 }), 5000);
    expect(ws.sent).toHaveLength(2);
    expect(ws.sent[0]).toEqual({ t: 'grid_ready' });
    expect(ws.sent[1].t).toBe('s');
    expect((ws.sent[1].d as number[])[0]).toBe(251.56);

    // Server broadcasts grid_ready_status updates
    ws.simulateMessage({ t: 'grid_ready_status', readyCount: 1, totalCount: 2 });
    ws.simulateMessage({ t: 'grid_ready_status', readyCount: 2, totalCount: 2 });
    expect(readyStatuses).toEqual([
      { readyCount: 1, totalCount: 2 },
      { readyCount: 2, totalCount: 2 },
    ]);

    // Countdown then race_go follow cleanly
    ws.simulateMessage({
      t: 'race_countdown',
      raceId: 'race-loading-1',
      grid,
      lights: 0,
      collisions: false,
    });
    expect(client.getPhase()).toBe('countdown');
    expect(countdowns).toHaveLength(1);
    expect(countdowns[0].raceId).toBe('race-loading-1');

    ws.simulateMessage({ t: 'race_go', raceStartAt: 77777 });
    expect(client.getPhase()).toBe('racing');
    expect(raceStarts).toEqual([77777]);
    expect(phases).toEqual(['connecting', 'lobby', 'loading', 'countdown', 'racing']);
  });

  it('uses bounded silent reconnect backoff (1.5s, 3s, 6s) then transitions cleanly to offline', () => {
    const client = new MultiplayerClient({
      car: 'amr23',
      name: 'Alonso',
      url: 'wss://down.example/ws',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
    });

    client.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(client.getPhase()).toBe('connecting');

    FakeWebSocket.instances[0].simulateErrorAndClose();
    expect(client.getPhase()).toBe('connecting');
    vi.advanceTimersByTime(1499);
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    FakeWebSocket.instances[1].simulateErrorAndClose();
    vi.advanceTimersByTime(2999);
    expect(FakeWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(3);

    FakeWebSocket.instances[2].simulateErrorAndClose();
    vi.advanceTimersByTime(5999);
    expect(FakeWebSocket.instances).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(4);

    FakeWebSocket.instances[3].simulateErrorAndClose();
    expect(client.getPhase()).toBe('offline');
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(4);
  });

  it('resumes an active race seamlessly across a graceful server_restarting handover without dropping rival peers', () => {
    const left: number[] = [];
    const resumed: unknown[] = [];
    const client = new MultiplayerClient({
      room: 'public',
      car: 'rb19',
      name: 'Max',
      url: 'wss://sim.example/ws',
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
      callbacks: {
        onPeerLeave: (id) => left.push(id),
        onResumed: (info) => resumed.push(info),
      },
    });

    client.connect();
    const ws1 = FakeWebSocket.instances[0];
    ws1.simulateOpen();
    ws1.simulateMessage({
      t: 'welcome',
      id: 1,
      color: '#39c5ff',
      room: 'public',
      map: 'spa',
      collisions: true,
      resumeToken: 'tok-abcdef123456',
      players: [{ id: 2, name: 'Lewis', car: 'w14', color: '#35d07f', ready: true }],
    });
    ws1.simulateMessage({
      t: 'race_countdown',
      raceId: 'race-live-99',
      lights: 5,
      collisions: true,
      grid: [
        { id: 1, slot: 0, x: 251.5, z: 810.9, heading: 0.515, name: 'Max', car: 'rb19', color: '#39c5ff' },
        { id: 2, slot: 1, x: 245.2, z: 804.1, heading: 0.515, name: 'Lewis', car: 'w14', color: '#35d07f' },
      ],
    });
    ws1.simulateMessage({ t: 'race_go', raceStartAt: 50000 });
    expect(client.getPhase()).toBe('racing');

    // Backend triggers graceful deploy restart
    ws1.simulateMessage({ t: 'server_restarting', reconnectMs: 300 });
    ws1.simulateClose(4012);

    // Rival car must NOT be wiped and phase stays racing during the brief handover
    expect(left).toEqual([]);
    expect(client.getPhase()).toBe('racing');

    // Fast reconnect fires at 300 ms
    vi.advanceTimersByTime(300);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const ws2 = FakeWebSocket.instances[1];
    ws2.simulateOpen();
    expect(ws2.sent).toEqual([
      {
        t: 'resume',
        token: 'tok-abcdef123456',
        raceId: 'race-live-99',
        room: 'public',
        car: 'rb19',
        name: 'Max',
      },
    ]);

    ws2.simulateMessage({
      t: 'resumed',
      phase: 'racing',
      id: 1,
      selfId: 1,
      color: '#39c5ff',
      room: 'public',
      raceId: 'race-live-99',
      resumeToken: 'tok-abcdef123456',
      collisions: true,
      raceStartAt: 50000,
      raceMs: 25000,
      cutoffAt: null,
      lights: 5,
      readyCount: 2,
      totalCount: 2,
      grid: [
        { id: 1, slot: 0, x: 251.5, z: 810.9, heading: 0.515, name: 'Max', car: 'rb19', color: '#39c5ff' },
        { id: 2, slot: 1, x: 245.2, z: 804.1, heading: 0.515, name: 'Lewis', car: 'w14', color: '#35d07f' },
      ],
      players: [
        { id: 1, name: 'Max', car: 'rb19', color: '#39c5ff', ready: true },
        { id: 2, name: 'Lewis', car: 'w14', color: '#35d07f', ready: true },
      ],
      standings: [
        { pos: 1, id: 1, name: 'Max', car: 'rb19', color: '#39c5ff', checkpoint: 3, progress: 0.4, finished: false, finishMs: null, gapMs: null, dnf: false },
        { pos: 2, id: 2, name: 'Lewis', car: 'w14', color: '#35d07f', checkpoint: 3, progress: 0.38, finished: false, finishMs: null, gapMs: null, dnf: false },
      ],
    });

    expect(left).toEqual([]);
    expect(client.getPhase()).toBe('racing');
    expect(resumed).toHaveLength(1);
    client.disconnect();
  });

  describe('a line that breaks during a race', () => {
    const grid = [
      { id: 1, slot: 0, x: 251.5, z: 810.9, heading: 0.515, name: 'Max', car: 'rb19', color: '#39c5ff' },
      { id: 2, slot: 1, x: 245.2, z: 804.1, heading: 0.515, name: 'Lewis', car: 'w14', color: '#35d07f' },
    ];
    const race = () => {
      const seen = { links: [] as string[], left: [] as number[], failed: [] as string[] };
      const client = new MultiplayerClient({
        car: 'rb19',
        name: 'Max',
        url: 'wss://sim.example/ws',
        WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
        callbacks: {
          onLinkState: (s) => seen.links.push(s),
          onPeerLeave: (id) => seen.left.push(id),
          onResumeFailed: (r) => seen.failed.push(r),
        },
      });
      client.connect();
      const ws = FakeWebSocket.instances[0];
      ws.simulateOpen();
      ws.simulateMessage({ t: 'welcome', id: 1, color: '#39c5ff', room: 'public', map: 'spa', collisions: true, resumeToken: 'tok-abcdef123456', players: [] });
      ws.simulateMessage({ t: 'race_countdown', raceId: 'race-7', lights: 5, collisions: true, grid });
      ws.simulateMessage({ t: 'race_go', raceStartAt: 50000 });
      return { client, ws, seen };
    };
    const last = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];

    it('comes back to the same seat, with rivals and phase as they were', () => {
      const { client, ws, seen } = race();
      ws.simulateClose(1006);
      expect(seen.links).toEqual(['lost']);
      expect(client.getPhase()).toBe('racing');
      vi.advanceTimersByTime(300);
      // No luck the first time
      last().simulateClose(1006);
      vi.advanceTimersByTime(600);
      last().simulateOpen();
      expect(last().sent[0]).toMatchObject({ t: 'resume', token: 'tok-abcdef123456', raceId: 'race-7' });
      last().simulateMessage({ t: 'resumed', phase: 'racing', id: 1, room: 'public', raceId: 'race-7', resumeToken: 'tok-abcdef123456', grid, players: grid, raceMs: 900 });
      expect(seen).toEqual({ links: ['lost', 'restored'], left: [], failed: [] });
      client.disconnect();
    });

    it('gives up once the server has let go of the seat, and does not slip into a lobby', () => {
      const { client, ws, seen } = race();
      ws.simulateClose(1006);
      vi.advanceTimersByTime(300);
      last().simulateOpen();
      last().simulateMessage({ t: 'resume_failed', reason: 'session_expired' });
      expect(seen.links).toEqual(['lost', 'failed']);
      expect(seen.failed).toEqual(['session_expired']);
      expect(client.getPhase()).toBe('offline');
      const count = FakeWebSocket.instances.length;
      vi.advanceTimersByTime(60_000);
      expect(FakeWebSocket.instances).toHaveLength(count);
    });

    it('stops trying after about as long as the seat is kept', () => {
      const { client, ws, seen } = race();
      ws.simulateClose(1006);
      let waited = 0;
      while (client.getPhase() === 'racing' && waited < 60_000) {
        const count = FakeWebSocket.instances.length;
        vi.advanceTimersByTime(100);
        waited += 100;
        if (FakeWebSocket.instances.length > count) last().simulateClose(1006);
      }
      expect(waited).toBeGreaterThan(20_000);
      expect(waited).toBeLessThan(31_000);
      expect(seen.links).toEqual(['lost', 'failed']);
    });

    it('notices a line that is dead although nobody has closed it', () => {
      const { client, ws, seen } = race();
      for (let i = 0; i < 6; i++) {
        vi.advanceTimersByTime(3000);
        ws.simulateMessage({ t: 'pong', ts: 0 });
      }
      expect(seen.links).toEqual([]);
      vi.advanceTimersByTime(3000 * 5 + 300);
      expect(seen.links).toEqual(['lost']);
      expect(FakeWebSocket.instances).toHaveLength(2);
      client.disconnect();
    });
  });

  it('stays offline without creating a WebSocket when url is explicitly null', () => {
    const onLobby = vi.fn();
    const client = new MultiplayerClient({
      car: 'w14',
      name: 'OfflineDriver',
      url: null,
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
      callbacks: { onLobby },
    });

    client.connect();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(client.getPhase()).toBe('offline');
    expect(onLobby).toHaveBeenCalled();
  });
});
