import {
  SPA_GRID_SLOTS,
  advanceCheckpoint,
  trackProgress,
} from './spaTrack.mjs';

export const MAX_PLAYERS_PER_ROOM = 16;
export const HIT_COOLDOWN_MS = 120;
export const MAX_HIT_IMPULSE = 14;
export const STATE_TUPLE_LENGTH = 15;

export const F1_CARS = Object.freeze(['rb19', 'w14', 'sf23', 'mcl60', 'amr23']);
export const VALID_CARS = new Set(F1_CARS);

export const PALETTE = [
  '#39c5ff',
  '#35d07f',
  '#ffd13b',
  '#ff5b9a',
  '#b47cff',
  '#ff8a3d',
  '#4ce6d4',
  '#a3e635',
  '#f87171',
  '#60a5fa',
  '#facc15',
  '#e879f9',
];

const ROOM_RE = /^[A-Z0-9]{4,8}$/;
// Strip ASCII C0/DEL and C1 control characters
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F]/g;

export function sanitizeMap(_raw) {
  return 'spa';
}

export function normalizeRoom(raw) {
  if (typeof raw !== 'string') return 'public';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'public') return 'public';
  const upper = trimmed.toUpperCase();
  return ROOM_RE.test(upper) ? upper : 'public';
}

export function sanitizeName(raw, fallbackId) {
  const fallback =
    fallbackId !== undefined && fallbackId !== null ? `Driver-${fallbackId}` : 'Driver';
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, 18).trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

export function sanitizeCar(raw) {
  return typeof raw === 'string' && VALID_CARS.has(raw) ? raw : 'rb19';
}

export class RoomManager {
  constructor(options = {}) {
    this._now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.store = options.store ?? null;
    this.launchDelayMs =
      typeof options.launchDelayMs === 'number' ? options.launchDelayMs : 3000;
    this.gridReadyTimeoutMs =
      typeof options.gridReadyTimeoutMs === 'number' ? options.gridReadyTimeoutMs : 120_000;
    this.gridReadyGraceMs =
      typeof options.gridReadyGraceMs === 'number'
        ? options.gridReadyGraceMs
        : Math.min(25_000, this.gridReadyTimeoutMs);
    this.lightStepMs =
      typeof options.lightStepMs === 'number' ? options.lightStepMs : 900;
    this.lightsOutHoldMs =
      typeof options.lightsOutHoldMs === 'number' ? options.lightsOutHoldMs : null;
    this.cutoffMs =
      typeof options.cutoffMs === 'number' ? options.cutoffMs : 60_000;
    this.standingsIntervalMs =
      typeof options.standingsIntervalMs === 'number' ? options.standingsIntervalMs : 250;

    this.openLobbies = new Map(); // roomCode -> Room (phase === 'lobby')
    this.lockedRooms = new Map(); // raceId -> Room (phase === 'countdown' | 'racing' | 'results')
    this.knownRaceIds = new Set(); // tracks all locked raceIds forever to forbid rejoining
    this.connections = new Map(); // connId -> Connection

    this._nextConnId = 1;
    this._nextPeerId = 1;
    this._nextRaceSeq = 1;
  }

  attach(sendFn) {
    if (typeof sendFn !== 'function') {
      throw new TypeError('RoomManager.attach requires a send function');
    }
    const connId = this._nextConnId++;
    this.connections.set(connId, {
      connId,
      send: sendFn,
      room: null,
      peerId: null,
    });
    return connId;
  }

  detach(connId, now = this._now()) {
    const conn = this.connections.get(connId);
    if (!conn) return;
    this._leaveRoom(conn, now);
    this.connections.delete(connId);
  }

  handleMessage(connId, msg, now = this._now()) {
    const conn = this.connections.get(connId);
    if (!conn || !msg || typeof msg !== 'object' || typeof msg.t !== 'string') {
      return;
    }

    switch (msg.t) {
      case 'ping': {
        const ts = typeof msg.ts === 'number' && Number.isFinite(msg.ts) ? msg.ts : 0;
        this._send(conn, { t: 'pong', ts, st: now });
        return;
      }

      case 'join': {
        this._handleJoin(conn, msg, now);
        return;
      }

      case 'ready': {
        this._handleReady(conn, msg, now);
        return;
      }

      case 'grid_ready': {
        this._handleGridReady(conn, now);
        return;
      }

      case 's': {
        this._handleState(conn, msg, now);
        return;
      }

      case 'meta': {
        this._handleMeta(conn, msg);
        return;
      }

      case 'cfg': {
        this._handleConfig(conn, msg);
        return;
      }

      case 'hit': {
        this._handleHit(conn, msg, now);
        return;
      }

      default:
        return;
    }
  }

  flushTick(now = this._now()) {
    // 1. Check open lobbies ready to launch into synced loading phase
    for (const room of Array.from(this.openLobbies.values())) {
      if (room.launchingAt !== null && now >= room.launchingAt) {
        this._startLoading(room, now);
      }
    }

    // 2. Advance locked rooms (loading timeout, 5-lights countdown & 4 Hz standings / 60s cutoff)
    for (const room of Array.from(this.lockedRooms.values())) {
      if (room.phase === 'loading') {
        if (room.gridReadyDeadlineAt !== null && now >= room.gridReadyDeadlineAt) {
          this._startCountdown(room, now);
        }
      } else if (room.phase === 'countdown') {
        this._tickCountdown(room, now);
      } else if (room.phase === 'racing') {
        this._tickRacing(room, now);
      }
    }

    // 3. Flush dirty 25 Hz state snapshots across all rooms (zero self-echo)
    for (const room of this._allRooms()) {
      if (room.dirty.size === 0) continue;

      const dirtyEntries = [];
      for (const peerId of room.dirty) {
        const peer = room.peers.get(peerId);
        if (!peer || !peer.state) continue;
        dirtyEntries.push({
          id: peer.id,
          tuple: [peer.id, ...peer.state],
        });
      }
      room.dirty.clear();

      if (dirtyEntries.length === 0) continue;

      for (const recipient of room.peers.values()) {
        const payload = [];
        for (let i = 0; i < dirtyEntries.length; i++) {
          const entry = dirtyEntries[i];
          if (entry.id === recipient.id) continue;
          payload.push(entry.tuple);
        }
        if (payload.length === 0) continue;
        this._sendToPeer(recipient, { t: 'snap', st: now, p: payload });
      }
    }
  }

  getSummary() {
    let players = 0;
    let activeRaces = 0;

    for (const room of this.openLobbies.values()) {
      players += room.peers.size;
    }
    for (const room of this.lockedRooms.values()) {
      players += room.peers.size;
      if (room.phase === 'loading' || room.phase === 'countdown' || room.phase === 'racing') {
        activeRaces += 1;
      }
    }

    const lobbies = this.openLobbies.size;
    const rooms = lobbies + this.lockedRooms.size;
    return {
      rooms,
      lobbies,
      activeRaces,
      players,
      byMap: players > 0 ? { spa: players } : {},
    };
  }

  _allRooms() {
    return [...this.openLobbies.values(), ...this.lockedRooms.values()];
  }

  _handleJoin(conn, msg, now) {
    this._leaveRoom(conn, now);

    // Forbid rejoining any locked / already-started / finished race
    if (
      typeof msg.raceId === 'string' &&
      msg.raceId.length > 0 &&
      (this.lockedRooms.has(msg.raceId) || this.knownRaceIds.has(msg.raceId))
    ) {
      this._send(conn, { t: 'locked', reason: 'race_in_progress' });
    }

    const roomCode = normalizeRoom(msg.room);
    let room = this.openLobbies.get(roomCode);

    if (room && room.peers.size >= MAX_PLAYERS_PER_ROOM) {
      this._send(conn, {
        t: 'error',
        code: 'room_full',
        message: 'Room is full',
      });
      return;
    }

    if (!room) {
      room = {
        room: roomCode,
        map: 'spa',
        phase: 'lobby',
        raceId: null,
        collisions: typeof msg.collisions === 'boolean' ? msg.collisions : true,
        peers: new Map(),
        dirty: new Set(),
        launchingAt: null,
        gridReadyDeadlineAt: null,
        lights: 0,
        nextLightAt: null,
        lightsOutAt: null,
        grid: [],
        raceStartAt: null,
        lastStandingsAt: 0,
        cutoffAt: null,
        winnerId: null,
        winnerName: null,
        winnerCar: null,
        winnerMs: null,
        finishedCount: 0,
        resultsSent: false,
      };
      this.openLobbies.set(roomCode, room);
    }

    const id = this._allocPeerId(room);
    const color = this._pickColor(room);
    const name = sanitizeName(msg.name, id);
    const car = sanitizeCar(msg.car);

    const existingPlayers = [];
    for (const existing of room.peers.values()) {
      const info = {
        id: existing.id,
        name: existing.name,
        car: existing.car,
        color: existing.color,
        ready: existing.ready,
      };
      if (existing.state) {
        info.d = existing.state.slice();
      }
      existingPlayers.push(info);
    }

    const peer = {
      id,
      connId: conn.connId,
      name,
      car,
      color,
      ready: false,
      gridReady: false,
      slot: null,
      state: null,
      lastHitAt: -Infinity,
      checkpoint: 0,
      progress: 0,
      finished: false,
      finishMs: null,
      finishOrder: null,
      dnf: false,
    };

    room.peers.set(id, peer);
    conn.room = room;
    conn.peerId = id;

    this._recomputeLobbyLaunch(room, now);

    this._send(conn, {
      t: 'welcome',
      id,
      color,
      room: room.room,
      map: 'spa',
      collisions: room.collisions,
      players: existingPlayers,
    });

    const joinEvent = {
      t: 'join',
      player: { id, name, car, color },
    };
    for (const other of room.peers.values()) {
      if (other.id === id) continue;
      this._sendToPeer(other, joinEvent);
    }

    this._broadcastLobby(room);
  }

  _handleReady(conn, msg, now) {
    const context = this._getPeerContext(conn);
    if (!context) return;
    const { room, peer } = context;
    if (room.phase !== 'lobby') return;

    peer.ready = Boolean(msg.ready);
    this._recomputeLobbyLaunch(room, now);
    this._broadcastLobby(room);
  }

  _handleGridReady(conn, now) {
    const context = this._getPeerContext(conn);
    if (!context) return;
    const { room, peer } = context;
    if (room.phase !== 'loading' || peer.gridReady) return;

    peer.gridReady = true;
    const readyCount = this._countGridReady(room);
    const totalCount = room.peers.size;
    const statusMsg = { t: 'grid_ready_status', readyCount, totalCount };
    for (const p of room.peers.values()) {
      this._sendToPeer(p, statusMsg);
    }

    if (readyCount >= totalCount) {
      this._startCountdown(room, now);
    } else if (readyCount === 1 && room.gridReadyDeadlineAt !== null) {
      room.gridReadyDeadlineAt = Math.min(room.gridReadyDeadlineAt, now + this.gridReadyGraceMs);
    }
  }

  _countGridReady(room) {
    let count = 0;
    for (const p of room.peers.values()) {
      if (p.gridReady) count += 1;
    }
    return count;
  }

  _recomputeLobbyLaunch(room, now) {
    if (room.phase !== 'lobby') return;
    const total = room.peers.size;
    if (total < 1) {
      room.launchingAt = null;
      return;
    }

    const neededCount = Math.ceil(total * 0.5);
    let readyCount = 0;
    for (const p of room.peers.values()) {
      if (p.ready) readyCount += 1;
    }

    if (readyCount >= neededCount) {
      if (room.launchingAt === null) {
        room.launchingAt = now + this.launchDelayMs;
      }
    } else {
      room.launchingAt = null;
    }
  }

  _broadcastLobby(room) {
    if (room.phase !== 'lobby') return;
    const players = [];
    let readyCount = 0;
    for (const p of room.peers.values()) {
      if (p.ready) readyCount += 1;
      players.push({
        id: p.id,
        name: p.name,
        car: p.car,
        color: p.color,
        ready: p.ready,
      });
    }
    const neededCount = Math.ceil(players.length * 0.5);

    for (const recipient of room.peers.values()) {
      this._sendToPeer(recipient, {
        t: 'lobby',
        room: room.room,
        players,
        readyCount,
        neededCount,
        launchingAt: room.launchingAt,
        collisions: room.collisions,
        selfId: recipient.id,
      });
    }
  }

  _startLoading(room, now) {
    if (room.phase !== 'lobby') return;

    // Permanently detach from openLobbies so future joiners get a brand-new lobby
    if (this.openLobbies.get(room.room) === room) {
      this.openLobbies.delete(room.room);
    }

    const raceId = `race-${this._nextRaceSeq++}`;
    this.knownRaceIds.add(raceId);

    room.phase = 'loading';
    room.raceId = raceId;
    room.launchingAt = null;
    room.gridReadyDeadlineAt = now + this.gridReadyTimeoutMs;
    room.lights = 0;
    room.nextLightAt = null;
    room.lightsOutAt = null;
    room.dirty.clear();

    const grid = [];
    let slot = 0;
    for (const peer of room.peers.values()) {
      const g = SPA_GRID_SLOTS[slot % SPA_GRID_SLOTS.length];
      peer.slot = slot;
      peer.gridReady = false;
      peer.checkpoint = 0;
      peer.progress = 0;
      peer.finished = false;
      peer.finishMs = null;
      peer.finishOrder = null;
      peer.dnf = false;
      grid.push({
        id: peer.id,
        slot,
        x: g.x,
        z: g.z,
        heading: g.heading,
        name: peer.name,
        car: peer.car,
        color: peer.color,
      });
      slot += 1;
    }
    room.grid = grid;

    this.lockedRooms.set(raceId, room);

    const loadingMsg = {
      t: 'race_loading',
      raceId,
      grid,
      collisions: room.collisions,
      readyCount: 0,
      totalCount: room.peers.size,
    };
    for (const peer of room.peers.values()) {
      this._sendToPeer(peer, loadingMsg);
    }
  }

  _startCountdown(room, now) {
    if (room.phase !== 'loading' && room.phase !== 'lobby') return;

    if (room.phase === 'lobby') {
      if (this.openLobbies.get(room.room) === room) {
        this.openLobbies.delete(room.room);
      }
      const raceId = `race-${this._nextRaceSeq++}`;
      this.knownRaceIds.add(raceId);
      room.raceId = raceId;

      const grid = [];
      let slot = 0;
      for (const peer of room.peers.values()) {
        const g = SPA_GRID_SLOTS[slot % SPA_GRID_SLOTS.length];
        peer.slot = slot;
        peer.checkpoint = 0;
        peer.progress = 0;
        peer.finished = false;
        peer.finishMs = null;
        peer.finishOrder = null;
        peer.dnf = false;
        grid.push({
          id: peer.id,
          slot,
          x: g.x,
          z: g.z,
          heading: g.heading,
          name: peer.name,
          car: peer.car,
          color: peer.color,
        });
        slot += 1;
      }
      room.grid = grid;
      this.lockedRooms.set(raceId, room);
    } else {
      // Ensure any peer who disconnected during loading is absent from grid
      room.grid = room.grid.filter((g) => room.peers.has(g.id));
    }

    room.phase = 'countdown';
    room.launchingAt = null;
    room.gridReadyDeadlineAt = null;
    room.lights = 0;
    room.nextLightAt = now + this.lightStepMs;
    room.lightsOutAt = null;
    room.dirty.clear();

    const countdownMsg = {
      t: 'race_countdown',
      raceId: room.raceId,
      grid: room.grid,
      lights: 0,
      collisions: room.collisions,
    };
    for (const peer of room.peers.values()) {
      this._sendToPeer(peer, countdownMsg);
    }
  }

  _tickCountdown(room, now) {
    if (room.lights < 5 && room.nextLightAt !== null && now >= room.nextLightAt) {
      room.lights += 1;
      const lightsMsg = { t: 'lights', lights: room.lights };
      for (const peer of room.peers.values()) {
        this._sendToPeer(peer, lightsMsg);
      }

      if (room.lights < 5) {
        room.nextLightAt = now + this.lightStepMs;
      } else {
        room.nextLightAt = null;
        const holdMs =
          this.lightsOutHoldMs !== null
            ? this.lightsOutHoldMs
            : 500 + Math.floor(Math.random() * 401);
        room.lightsOutAt = now + holdMs;
      }
      return;
    }

    if (room.lights === 5 && room.lightsOutAt !== null && now >= room.lightsOutAt) {
      room.phase = 'racing';
      room.raceStartAt = now;
      room.lastStandingsAt = now;
      room.lightsOutAt = null;

      const goMsg = { t: 'race_go', raceStartAt: now };
      for (const peer of room.peers.values()) {
        this._sendToPeer(peer, goMsg);
      }
    }
  }

  _tickRacing(room, now) {
    if (room.cutoffAt !== null && now >= room.cutoffAt) {
      this._finishRace(room, now);
      return;
    }

    if (now - room.lastStandingsAt >= this.standingsIntervalMs) {
      room.lastStandingsAt = now;
      const standingsMsg = {
        t: 'standings',
        raceMs: Math.max(0, now - room.raceStartAt),
        cutoffAt: room.cutoffAt,
        list: this._computeStandings(room),
      };
      for (const peer of room.peers.values()) {
        this._sendToPeer(peer, standingsMsg);
      }
    }
  }

  _handleState(conn, msg, now) {
    const context = this._getPeerContext(conn);
    if (!context) return;

    const { room, peer } = context;
    const { d } = msg;
    if (!Array.isArray(d) || d.length !== STATE_TUPLE_LENGTH) return;
    for (let i = 0; i < STATE_TUPLE_LENGTH; i++) {
      const v = d[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) return;
    }

    peer.state = d.slice();
    room.dirty.add(peer.id);

    if (room.phase === 'racing' && !peer.finished) {
      const x = d[0];
      const z = d[2];
      const res = advanceCheckpoint(x, z, peer.checkpoint);
      peer.checkpoint = res.checkpoint;
      if (res.finished) {
        this._handleRacerFinish(room, peer, now);
      } else {
        peer.progress = trackProgress(x, z, peer.checkpoint);
      }
    }
  }

  _handleRacerFinish(room, peer, now) {
    if (peer.finished || room.phase !== 'racing') return;

    peer.finished = true;
    peer.progress = 1;
    peer.finishMs = Math.max(1, Math.round(now - room.raceStartAt));
    room.finishedCount += 1;
    peer.finishOrder = room.finishedCount;

    const finishMsg = {
      t: 'racer_finished',
      id: peer.id,
      name: peer.name,
      car: peer.car,
      position: peer.finishOrder,
      finishMs: peer.finishMs,
    };
    for (const p of room.peers.values()) {
      this._sendToPeer(p, finishMsg);
    }

    if (room.winnerId === null) {
      room.winnerId = peer.id;
      room.winnerName = peer.name;
      room.winnerCar = peer.car;
      room.winnerMs = peer.finishMs;
      room.cutoffAt = now + this.cutoffMs;

      const cutoffMsg = {
        t: 'cutoff',
        winnerId: peer.id,
        winnerName: peer.name,
        winnerCar: peer.car,
        winnerMs: peer.finishMs,
        cutoffAt: room.cutoffAt,
      };
      for (const p of room.peers.values()) {
        this._sendToPeer(p, cutoffMsg);
      }
    }

    const allFinished = Array.from(room.peers.values()).every((p) => p.finished);
    if (allFinished) {
      this._finishRace(room, now);
    }
  }

  _finishRace(room, now) {
    if (room.resultsSent) return;
    room.resultsSent = true;
    room.phase = 'results';

    for (const peer of room.peers.values()) {
      if (!peer.finished) {
        peer.dnf = true;
      }
    }

    const standings = this._computeStandings(room);
    const payload = {
      room: room.room,
      winnerName: room.winnerName,
      winnerCar: room.winnerCar,
      winnerMs: room.winnerMs,
      standings,
      finishedAt: now,
    };

    const broadcastResults = (leaderboard) => {
      const msg = {
        t: 'race_results',
        winnerId: room.winnerId,
        standings,
        leaderboard,
      };
      for (const peer of room.peers.values()) {
        this._sendToPeer(peer, msg);
      }
    };

    if (this.store && typeof this.store.recordRaceResult === 'function') {
      const useAsyncRedis =
        typeof this.store.isRedisConnected === 'function' && this.store.isRedisConnected();

      if (useAsyncRedis) {
        Promise.resolve(this.store.recordRaceResult(payload))
          .then(() => this.store.getLeaderboard(10))
          .then((lb) => broadcastResults(lb))
          .catch(() => {
            const fallback =
              typeof this.store.getLeaderboardSync === 'function'
                ? this.store.getLeaderboardSync(10)
                : [];
            broadcastResults(fallback);
          });
        return;
      }

      // Local / in-memory store updates synchronously before first await
      Promise.resolve(this.store.recordRaceResult(payload)).catch(() => {});
      const leaderboard =
        typeof this.store.getLeaderboardSync === 'function'
          ? this.store.getLeaderboardSync(10)
          : [];
      broadcastResults(leaderboard);
      return;
    }

    broadcastResults([]);
  }

  _computeStandings(room) {
    const sorted = Array.from(room.peers.values()).sort((a, b) => {
      if (a.finished && b.finished) {
        return (a.finishMs ?? Infinity) - (b.finishMs ?? Infinity) ||
          (a.finishOrder ?? Infinity) - (b.finishOrder ?? Infinity);
      }
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.checkpoint !== b.checkpoint) return b.checkpoint - a.checkpoint;
      if (a.progress !== b.progress) return b.progress - a.progress;
      return (a.slot ?? 0) - (b.slot ?? 0);
    });

    return sorted.map((peer, idx) => ({
      pos: idx + 1,
      id: peer.id,
      name: peer.name,
      car: peer.car,
      color: peer.color,
      checkpoint: peer.checkpoint,
      progress: Number(peer.progress.toFixed(4)),
      finished: peer.finished,
      finishMs: peer.finishMs,
      gapMs:
        peer.finished && room.winnerMs !== null
          ? peer.id === room.winnerId
            ? 0
            : Math.max(0, peer.finishMs - room.winnerMs)
          : null,
      dnf: peer.dnf,
    }));
  }

  _handleMeta(conn, msg) {
    const context = this._getPeerContext(conn);
    if (!context) return;

    const { room, peer } = context;
    if ('name' in msg && msg.name !== undefined) {
      peer.name = sanitizeName(msg.name, peer.id);
    }
    if ('car' in msg && msg.car !== undefined && room.phase === 'lobby') {
      peer.car = sanitizeCar(msg.car);
    }

    const metaEvent = {
      t: 'meta',
      id: peer.id,
      name: peer.name,
      car: peer.car,
    };
    for (const other of room.peers.values()) {
      if (other.id === peer.id) continue;
      this._sendToPeer(other, metaEvent);
    }

    if (room.phase === 'lobby') {
      this._broadcastLobby(room);
    }
  }

  _handleConfig(conn, msg) {
    const context = this._getPeerContext(conn);
    if (!context) return;

    const { room } = context;
    room.collisions = Boolean(msg.collisions);

    const cfgEvent = {
      t: 'cfg',
      collisions: room.collisions,
    };
    for (const peer of room.peers.values()) {
      this._sendToPeer(peer, cfgEvent);
    }

    if (room.phase === 'lobby') {
      this._broadcastLobby(room);
    }
  }

  _handleHit(conn, msg, now) {
    const context = this._getPeerContext(conn);
    if (!context) return;

    const { room, peer } = context;
    if (!room.collisions || room.phase === 'loading' || room.phase === 'countdown') return;

    const targetId = msg.to;
    if (typeof targetId !== 'number' || !Number.isInteger(targetId) || targetId === peer.id) {
      return;
    }
    const target = room.peers.get(targetId);
    if (!target) return;

    const { ix, iy, iz } = msg;
    if (
      typeof ix !== 'number' || !Number.isFinite(ix) ||
      typeof iy !== 'number' || !Number.isFinite(iy) ||
      typeof iz !== 'number' || !Number.isFinite(iz)
    ) {
      return;
    }

    if (now - peer.lastHitAt < HIT_COOLDOWN_MS) return;
    peer.lastHitAt = now;

    let fx = ix;
    let fy = iy;
    let fz = iz;
    const mag = Math.hypot(fx, fy, fz);
    if (mag > MAX_HIT_IMPULSE) {
      const scale = MAX_HIT_IMPULSE / mag;
      fx *= scale;
      fy *= scale;
      fz *= scale;
    }

    this._sendToPeer(target, {
      t: 'hit',
      from: peer.id,
      ix: fx,
      iy: fy,
      iz: fz,
    });
  }

  _leaveRoom(conn, now) {
    const room = conn.room;
    const peerId = conn.peerId;
    conn.room = null;
    conn.peerId = null;

    if (!room || peerId === null) return;
    room.peers.delete(peerId);
    room.dirty.delete(peerId);

    if (room.peers.size === 0) {
      if (room.phase === 'lobby') {
        if (this.openLobbies.get(room.room) === room) {
          this.openLobbies.delete(room.room);
        }
      } else if (room.raceId) {
        this.lockedRooms.delete(room.raceId);
      }
      return;
    }

    const leaveEvent = { t: 'leave', id: peerId };
    for (const other of room.peers.values()) {
      this._sendToPeer(other, leaveEvent);
    }

    if (room.phase === 'lobby') {
      this._recomputeLobbyLaunch(room, now);
      this._broadcastLobby(room);
      return;
    }

    if (room.phase === 'loading') {
      room.grid = room.grid.filter((g) => g.id !== peerId);
      const readyCount = this._countGridReady(room);
      const totalCount = room.peers.size;
      const statusMsg = { t: 'grid_ready_status', readyCount, totalCount };
      for (const other of room.peers.values()) {
        this._sendToPeer(other, statusMsg);
      }
      if (readyCount >= totalCount) {
        this._startCountdown(room, now);
      }
      return;
    }

    if (room.phase === 'racing') {
      const allFinished = Array.from(room.peers.values()).every((p) => p.finished);
      if (allFinished && room.finishedCount > 0) {
        this._finishRace(room, now);
      }
    }
  }

  _getPeerContext(conn) {
    if (!conn.room || conn.peerId === null) return null;
    const room = conn.room;
    const peer = room.peers.get(conn.peerId);
    if (!peer) return null;
    return { room, peer };
  }

  _allocPeerId(room) {
    for (let attempt = 0; attempt < 65535; attempt++) {
      const candidate = this._nextPeerId;
      this._nextPeerId = candidate >= 65535 ? 1 : candidate + 1;
      if (!room.peers.has(candidate)) {
        return candidate;
      }
    }
    return 1;
  }

  _pickColor(room) {
    const counts = new Map();
    for (const color of PALETTE) {
      counts.set(color, 0);
    }
    for (const peer of room.peers.values()) {
      if (counts.has(peer.color)) {
        counts.set(peer.color, counts.get(peer.color) + 1);
      }
    }
    let bestColor = PALETTE[0];
    let bestCount = Infinity;
    for (const color of PALETTE) {
      const count = counts.get(color);
      if (count === 0) return color;
      if (count < bestCount) {
        bestCount = count;
        bestColor = color;
      }
    }
    return bestColor;
  }

  _sendToPeer(peer, msg) {
    const conn = this.connections.get(peer.connId);
    if (conn) {
      this._send(conn, msg);
    }
  }

  _send(conn, msg) {
    try {
      conn.send(msg);
    } catch {
      // Ignore send failures on closing/broken sockets
    }
  }
}
