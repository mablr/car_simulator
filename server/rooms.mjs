import crypto from 'node:crypto';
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
    this.preStartDelayMs =
      typeof options.preStartDelayMs === 'number'
        ? Math.max(0, options.preStartDelayMs)
        : 15_000;
    this.lightStepMs =
      typeof options.lightStepMs === 'number' ? options.lightStepMs : 900;
    this.lightsOutHoldMs =
      typeof options.lightsOutHoldMs === 'number' ? options.lightsOutHoldMs : null;
    this.cutoffMs =
      typeof options.cutoffMs === 'number' ? options.cutoffMs : 60_000;
    this.standingsIntervalMs =
      typeof options.standingsIntervalMs === 'number' ? options.standingsIntervalMs : 250;
    this.reconnectGraceMs =
      typeof options.reconnectGraceMs === 'number' ? options.reconnectGraceMs : 30_000;
    this.persistIntervalMs =
      typeof options.persistIntervalMs === 'number' ? options.persistIntervalMs : 2000;

    this.openLobbies = new Map(); // roomCode -> Room (phase === 'lobby')
    this.lockedRooms = new Map(); // raceId -> Room (phase === 'loading' | 'countdown' | 'racing' | 'results')
    this.knownRaceIds = new Set(); // tracks all locked raceIds forever to forbid rejoining
    this.connections = new Map(); // connId -> Connection

    this._nextConnId = 1;
    this._nextPeerId = 1;
    this._nextRaceSeq = 1;
    this._migrating = false;
    this._lastPersistAt = 0;
    this._snapshotRev = 0;
  }

  beginShutdown() {
    this._migrating = true;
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
    if (this._migrating) {
      this._vacateSeat(conn, now);
      this.connections.delete(connId);
      return;
    }
    this._leaveRoom(conn, now);
    this.connections.delete(connId);
  }

  /**
   * The line went dead without a goodbye. During a race the seat stays free for whoever comes back with its token
   * within the grace time; the others race on, and nobody waits for it on the grid. A lobby lets go at once.
   */
  drop(connId, now = this._now()) {
    const conn = this.connections.get(connId);
    if (!conn) return;
    const { room } = conn;
    if (this._migrating || !room || room.phase === 'lobby') {
      this.detach(connId, now);
      return;
    }
    const peer = this._vacateSeat(conn, now);
    this.connections.delete(connId);
    if (!peer) return;
    peer.dropped = true;
    room.dirty.delete(peer.id);
    if (room.phase === 'loading') this._reviewGrid(room, now);
    this._persistRoom(room, now);
  }

  /** Take the connection off its seat, and keep the seat for a while. @returns whose it is */
  _vacateSeat(conn, now) {
    const { room, peerId, connId } = conn;
    conn.room = null;
    conn.peerId = null;
    const peer = room && peerId !== null ? room.peers.get(peerId) : undefined;
    if (!peer || peer.connId !== connId) return null;
    peer.connId = null;
    peer.reconnectDeadlineAt = now + this.reconnectGraceMs;
    return peer;
  }

  /** Tell everyone how many are ready on the grid, and go once all who are there are */
  _reviewGrid(room, now) {
    const readyCount = this._countGridReady(room);
    const totalCount = this._countGrid(room);
    const statusMsg = { t: 'grid_ready_status', readyCount, totalCount };
    for (const p of room.peers.values()) {
      this._sendToPeer(p, statusMsg);
    }
    if (totalCount === 0 || readyCount < totalCount) return false;
    this._startCountdown(room, now);
    return true;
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

      case 'resume': {
        void this._handleResume(conn, msg, now).catch(() => {});
        return;
      }

      case 'leave_race': {
        this._leaveRoom(conn, now);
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
    // 0. Expire hydrated peers that never reconnected within the migration grace window
    this._expireDisconnectedPeers(now);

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

    // 3. Flush dirty state snapshots across all rooms (zero self-echo)
    for (const room of this._allRooms()) {
      if (room.dirty.size === 0) continue;

      const dirtyEntries = [];
      for (const peerId of room.dirty) {
        const peer = room.peers.get(peerId);
        if (!peer || !peer.state) continue;
        dirtyEntries.push({
          id: peer.id,
          tuple: [peer.id, ...peer.state],
          ct: peer.clientTime,
        });
      }
      room.dirty.clear();

      if (dirtyEntries.length === 0) continue;

      for (const recipient of room.peers.values()) {
        if (recipient.connId === null) continue;
        const payload = [];
        const ctPayload = [];
        let hasClientTime = false;
        for (let i = 0; i < dirtyEntries.length; i++) {
          const entry = dirtyEntries[i];
          if (entry.id === recipient.id) continue;
          payload.push(entry.tuple);
          if (entry.ct !== null && entry.ct !== undefined) {
            hasClientTime = true;
            ctPayload.push(entry.ct);
          } else {
            ctPayload.push(now);
          }
        }
        if (payload.length === 0) continue;
        const snapMsg = hasClientTime
          ? { t: 'snap', st: now, p: payload, ct: ctPayload }
          : { t: 'snap', st: now, p: payload };
        this._sendToPeer(recipient, snapMsg);
      }
    }

    // 4. Periodically persist active locked races to Redis so backend deploys never break them
    if (
      this.store &&
      typeof this.store.saveLiveRoom === 'function' &&
      this.lockedRooms.size > 0 &&
      now - this._lastPersistAt >= this.persistIntervalMs
    ) {
      this._lastPersistAt = now;
      for (const room of this.lockedRooms.values()) {
        if (room.peers.size > 0) {
          this._persistRoom(room, now);
        }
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
        preStartEndsAt: null,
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
        resultsLeaderboard: [],
      };
      this.openLobbies.set(roomCode, room);
    }

    const id = this._allocPeerId(room);
    const color = this._pickColor(room);
    const name = sanitizeName(msg.name, id);
    const car = sanitizeCar(msg.car);
    const resumeToken = this._allocResumeToken();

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
      resumeToken,
      name,
      car,
      color,
      ready: false,
      gridReady: false,
      slot: null,
      state: null,
      clientTime: null,
      lastHitAt: -Infinity,
      checkpoint: 0,
      progress: 0,
      finished: false,
      finishMs: null,
      finishOrder: null,
      dnf: false,
      reconnectDeadlineAt: null,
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
      resumeToken,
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
    this._persistRoom(room, now);
  }

  _handleReady(conn, msg, now) {
    const context = this._getPeerContext(conn);
    if (!context) return;
    const { room, peer } = context;
    if (room.phase !== 'lobby') return;

    peer.ready = Boolean(msg.ready);
    this._recomputeLobbyLaunch(room, now);
    this._broadcastLobby(room);
    this._persistRoom(room, now);
  }

  _handleGridReady(conn, now) {
    const context = this._getPeerContext(conn);
    if (!context) return;
    const { room, peer } = context;
    if (room.phase !== 'loading' || peer.gridReady) return;

    peer.gridReady = true;
    if (!this._reviewGrid(room, now)) {
      if (this._countGridReady(room) === 1 && room.gridReadyDeadlineAt !== null) {
        room.gridReadyDeadlineAt = Math.min(room.gridReadyDeadlineAt, now + this.gridReadyGraceMs);
      }
      this._persistRoom(room, now);
    }
  }

  _countGridReady(room) {
    let count = 0;
    for (const p of room.peers.values()) {
      if (p.gridReady && !p.dropped) count += 1;
    }
    return count;
  }

  /** How many the grid waits for: not for those whose line is dead */
  _countGrid(room) {
    let count = 0;
    for (const p of room.peers.values()) {
      if (!p.dropped) count += 1;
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
      this._deletePersistedRoom('lobby', room.room);
    }

    const raceId = this._allocRaceId(now);
    this.knownRaceIds.add(raceId);
    this._persistKnownRace(raceId);

    room.phase = 'loading';
    room.raceId = raceId;
    room.launchingAt = null;
    room.gridReadyDeadlineAt = now + this.gridReadyTimeoutMs;
    room.preStartEndsAt = null;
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
    this._persistRoom(room, now);
  }

  _startCountdown(room, now) {
    if (room.phase !== 'loading' && room.phase !== 'lobby') return;

    if (room.phase === 'lobby') {
      if (this.openLobbies.get(room.room) === room) {
        this.openLobbies.delete(room.room);
        this._deletePersistedRoom('lobby', room.room);
      }
      const raceId = this._allocRaceId(now);
      this.knownRaceIds.add(raceId);
      this._persistKnownRace(raceId);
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
    room.preStartEndsAt = this.preStartDelayMs > 0 ? now + this.preStartDelayMs : null;
    room.lights = 0;
    room.nextLightAt =
      room.preStartEndsAt !== null ? room.preStartEndsAt : now + this.lightStepMs;
    room.lightsOutAt = null;
    room.dirty.clear();

    const preStartMs =
      room.preStartEndsAt !== null ? Math.max(0, room.preStartEndsAt - now) : 0;
    const countdownMsg = {
      t: 'race_countdown',
      raceId: room.raceId,
      grid: room.grid,
      lights: 0,
      preStartMs,
      preStartEndsAt: room.preStartEndsAt,
      collisions: room.collisions,
    };
    for (const peer of room.peers.values()) {
      this._sendToPeer(peer, countdownMsg);
    }
    this._persistRoom(room, now);
  }

  _tickCountdown(room, now) {
    if (room.lights < 5 && room.nextLightAt !== null && now >= room.nextLightAt) {
      room.lights += 1;
      room.preStartEndsAt = null;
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
      this._persistRoom(room, now);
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
      this._persistRoom(room, now);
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
    peer.clientTime =
      typeof msg.ct === 'number' && Number.isFinite(msg.ct) ? msg.ct : null;
    room.dirty.add(peer.id);

    if (room.phase === 'racing' && !peer.finished) {
      const x = d[0];
      const z = d[2];
      const prevCp = peer.checkpoint;
      const res = advanceCheckpoint(x, z, peer.checkpoint);
      peer.checkpoint = res.checkpoint;
      if (res.finished) {
        this._handleRacerFinish(room, peer, now);
      } else {
        peer.progress = trackProgress(x, z, peer.checkpoint);
        if (peer.checkpoint !== prevCp) {
          this._persistRoom(room, now);
        }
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
    } else {
      this._persistRoom(room, now);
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
      room.resultsLeaderboard = leaderboard;
      const msg = {
        t: 'race_results',
        winnerId: room.winnerId,
        standings,
        leaderboard,
      };
      for (const peer of room.peers.values()) {
        this._sendToPeer(peer, msg);
      }
      this._persistRoom(room, now);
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
      this._persistRoom(room, this._now());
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
      this._persistRoom(room, this._now());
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
    this._removePeerFromRoom(room, peerId, now);
  }

  _removePeerFromRoom(room, peerId, now) {
    room.peers.delete(peerId);
    room.dirty.delete(peerId);

    if (room.peers.size === 0) {
      if (room.phase === 'lobby') {
        if (this.openLobbies.get(room.room) === room) {
          this.openLobbies.delete(room.room);
          this._deletePersistedRoom('lobby', room.room);
        }
      } else if (room.raceId) {
        this.lockedRooms.delete(room.raceId);
        this._deletePersistedRoom('race', room.raceId);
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
      this._persistRoom(room, now);
      return;
    }

    if (room.phase === 'loading') {
      room.grid = room.grid.filter((g) => g.id !== peerId);
      if (!this._reviewGrid(room, now)) this._persistRoom(room, now);
      return;
    }

    if (room.phase === 'racing') {
      const allFinished = Array.from(room.peers.values()).every((p) => p.finished);
      if (allFinished && room.finishedCount > 0) {
        this._finishRace(room, now);
        return;
      }
    }

    this._persistRoom(room, now);
  }

  _expireDisconnectedPeers(now) {
    for (const room of this._allRooms()) {
      const expired = [];
      for (const peer of room.peers.values()) {
        if (
          peer.connId === null &&
          peer.reconnectDeadlineAt !== null &&
          now >= peer.reconnectDeadlineAt
        ) {
          expired.push(peer.id);
        }
      }
      for (const peerId of expired) {
        this._removePeerFromRoom(room, peerId, now);
      }
    }
  }

  exportRoomSnapshot(room, now = this._now()) {
    const isLobby = room.phase === 'lobby';
    const peers = [];
    for (const peer of room.peers.values()) {
      peers.push({
        id: peer.id,
        resumeToken: peer.resumeToken,
        name: peer.name,
        car: peer.car,
        color: peer.color,
        ready: peer.ready,
        gridReady: peer.gridReady,
        slot: peer.slot,
        state: peer.state ? peer.state.slice() : null,
        clientTime: peer.clientTime ?? null,
        checkpoint: peer.checkpoint,
        progress: peer.progress,
        finished: peer.finished,
        finishMs: peer.finishMs,
        finishOrder: peer.finishOrder,
        dnf: peer.dnf,
      });
    }
    return {
      kind: isLobby ? 'lobby' : 'race',
      savedAt: now,
      migratedAt: this._migrating ? now : null,
      rev: ++this._snapshotRev,
      room: room.room,
      map: 'spa',
      phase: room.phase,
      raceId: room.raceId,
      collisions: room.collisions,
      launchingAt: room.launchingAt,
      gridReadyDeadlineAt: room.gridReadyDeadlineAt,
      preStartEndsAt: room.preStartEndsAt ?? null,
      lights: room.lights,
      nextLightAt: room.nextLightAt,
      lightsOutAt: room.lightsOutAt,
      grid: Array.isArray(room.grid) ? room.grid.map((g) => ({ ...g })) : [],
      raceStartAt: room.raceStartAt,
      lastStandingsAt: room.lastStandingsAt,
      cutoffAt: room.cutoffAt,
      winnerId: room.winnerId,
      winnerName: room.winnerName,
      winnerCar: room.winnerCar,
      winnerMs: room.winnerMs,
      finishedCount: room.finishedCount,
      resultsSent: room.resultsSent,
      resultsLeaderboard: Array.isArray(room.resultsLeaderboard)
        ? room.resultsLeaderboard.map((e) => ({ ...e }))
        : [],
      peers,
    };
  }

  importRoomSnapshot(snapshot, now = this._now()) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    const savedAt = Number(snapshot.savedAt);
    if (!Number.isFinite(savedAt) || now - savedAt > 600_000) return null;
    if (!Array.isArray(snapshot.peers) || snapshot.peers.length === 0) return null;

    const isLobby = snapshot.phase === 'lobby';
    const roomCode = normalizeRoom(snapshot.room);
    const raceId = typeof snapshot.raceId === 'string' && snapshot.raceId ? snapshot.raceId : null;
    if (!isLobby && !raceId) return null;

    const buildPeer = (raw, overrideId) => {
      const id = overrideId ?? Number(raw.id);
      if (id >= this._nextPeerId) {
        this._nextPeerId = id >= 65535 ? 1 : id + 1;
      }
      const token =
        typeof raw.resumeToken === 'string' && raw.resumeToken.length >= 8
          ? raw.resumeToken
          : this._allocResumeToken();
      return {
        id,
        connId: null,
        resumeToken: token,
        name: sanitizeName(raw.name, id),
        car: sanitizeCar(raw.car),
        color: typeof raw.color === 'string' && raw.color ? raw.color : PALETTE[0],
        ready: Boolean(raw.ready),
        gridReady: Boolean(raw.gridReady),
        slot: typeof raw.slot === 'number' && Number.isFinite(raw.slot) ? raw.slot : null,
        state: Array.isArray(raw.state) && raw.state.length === STATE_TUPLE_LENGTH
          ? raw.state.slice()
          : null,
        clientTime:
          typeof raw.clientTime === 'number' && Number.isFinite(raw.clientTime)
            ? raw.clientTime
            : null,
        lastHitAt: -Infinity,
        checkpoint: typeof raw.checkpoint === 'number' && Number.isFinite(raw.checkpoint) ? raw.checkpoint : 0,
        progress: typeof raw.progress === 'number' && Number.isFinite(raw.progress) ? raw.progress : 0,
        finished: Boolean(raw.finished),
        finishMs: typeof raw.finishMs === 'number' && Number.isFinite(raw.finishMs) ? raw.finishMs : null,
        finishOrder: typeof raw.finishOrder === 'number' && Number.isFinite(raw.finishOrder) ? raw.finishOrder : null,
        dnf: Boolean(raw.dnf),
        reconnectDeadlineAt: now + this.reconnectGraceMs,
      };
    };

    const countConnected = (room) => {
      let n = 0;
      for (const p of room.peers.values()) {
        if (p.connId !== null) n += 1;
      }
      return n;
    };

    if (!isLobby) {
      this.knownRaceIds.add(raceId);
      const existing = this.lockedRooms.get(raceId);
      if (existing) {
        // A race that began here is never older than what was saved of it, even with nobody on the line
        if (countConnected(existing) > 0 || existing._hydratedSavedAt === undefined) return existing;
        if (savedAt <= (existing._hydratedSavedAt ?? 0)) return existing;
      }

      const peers = new Map();
      for (const raw of snapshot.peers) {
        if (!raw || typeof raw.id !== 'number' || !Number.isFinite(raw.id)) continue;
        const peer = buildPeer(raw);
        peers.set(peer.id, peer);
      }
      if (peers.size === 0) return null;

      const room = {
        room: roomCode,
        map: 'spa',
        phase: snapshot.phase,
        raceId,
        collisions: Boolean(snapshot.collisions),
        peers,
        dirty: new Set(),
        launchingAt: null,
        gridReadyDeadlineAt:
          typeof snapshot.gridReadyDeadlineAt === 'number' ? snapshot.gridReadyDeadlineAt : null,
        preStartEndsAt:
          typeof snapshot.preStartEndsAt === 'number' ? snapshot.preStartEndsAt : null,
        lights: typeof snapshot.lights === 'number' ? snapshot.lights : 0,
        nextLightAt: typeof snapshot.nextLightAt === 'number' ? snapshot.nextLightAt : null,
        lightsOutAt: typeof snapshot.lightsOutAt === 'number' ? snapshot.lightsOutAt : null,
        grid: Array.isArray(snapshot.grid) ? snapshot.grid.map((g) => ({ ...g })) : [],
        raceStartAt: typeof snapshot.raceStartAt === 'number' ? snapshot.raceStartAt : null,
        lastStandingsAt: typeof snapshot.lastStandingsAt === 'number' ? snapshot.lastStandingsAt : now,
        cutoffAt: typeof snapshot.cutoffAt === 'number' ? snapshot.cutoffAt : null,
        winnerId: typeof snapshot.winnerId === 'number' ? snapshot.winnerId : null,
        winnerName: typeof snapshot.winnerName === 'string' ? snapshot.winnerName : null,
        winnerCar: typeof snapshot.winnerCar === 'string' ? snapshot.winnerCar : null,
        winnerMs: typeof snapshot.winnerMs === 'number' ? snapshot.winnerMs : null,
        finishedCount: typeof snapshot.finishedCount === 'number' ? snapshot.finishedCount : 0,
        resultsSent: Boolean(snapshot.resultsSent),
        resultsLeaderboard: Array.isArray(snapshot.resultsLeaderboard)
          ? snapshot.resultsLeaderboard.map((e) => ({ ...e }))
          : [],
        _hydratedSavedAt: savedAt,
      };
      this.lockedRooms.set(raceId, room);
      return room;
    }

    // Lobby room import / merge
    const existingLobby = this.openLobbies.get(roomCode);
    if (existingLobby && countConnected(existingLobby) > 0) {
      const existingTokens = new Set();
      for (const p of existingLobby.peers.values()) existingTokens.add(p.resumeToken);
      for (const raw of snapshot.peers) {
        if (!raw || typeof raw.resumeToken !== 'string') continue;
        if (existingTokens.has(raw.resumeToken)) continue;
        if (existingLobby.peers.size >= MAX_PLAYERS_PER_ROOM) break;
        const id = existingLobby.peers.has(raw.id) ? this._allocPeerId(existingLobby) : raw.id;
        const peer = buildPeer(raw, id);
        existingLobby.peers.set(peer.id, peer);
        existingTokens.add(peer.resumeToken);
      }
      this._recomputeLobbyLaunch(existingLobby, now);
      return existingLobby;
    }

    if (existingLobby && savedAt <= (existingLobby._hydratedSavedAt ?? 0)) {
      return existingLobby;
    }

    const peers = new Map();
    for (const raw of snapshot.peers) {
      if (!raw || typeof raw.id !== 'number' || !Number.isFinite(raw.id)) continue;
      const peer = buildPeer(raw);
      peers.set(peer.id, peer);
    }
    if (peers.size === 0) return null;

    const lobby = {
      room: roomCode,
      map: 'spa',
      phase: 'lobby',
      raceId: null,
      collisions: Boolean(snapshot.collisions),
      peers,
      dirty: new Set(),
      launchingAt: typeof snapshot.launchingAt === 'number' ? snapshot.launchingAt : null,
      gridReadyDeadlineAt: null,
      preStartEndsAt: null,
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
      resultsLeaderboard: [],
      _hydratedSavedAt: savedAt,
    };
    this.openLobbies.set(roomCode, lobby);
    return lobby;
  }

  async persistNow(now = this._now()) {
    if (!this.store || typeof this.store.saveLiveRoom !== 'function') return;
    const tasks = [];
    for (const room of this.openLobbies.values()) {
      if (room.peers.size > 0) {
        tasks.push(this.store.saveLiveRoom('lobby', room.room, this.exportRoomSnapshot(room, now), 300));
      }
    }
    for (const room of this.lockedRooms.values()) {
      if (room.peers.size > 0 && room.raceId) {
        tasks.push(this.store.saveLiveRoom('race', room.raceId, this.exportRoomSnapshot(room, now), 600));
      }
    }
    if (typeof this.store.addKnownRace === 'function') {
      for (const raceId of this.knownRaceIds) {
        tasks.push(this.store.addKnownRace(raceId));
      }
    }
    await Promise.allSettled(tasks);
  }

  async hydrate(now = this._now()) {
    if (!this.store) return;
    if (typeof this.store.listKnownRaces === 'function') {
      try {
        const known = await this.store.listKnownRaces();
        for (const raceId of known) {
          if (typeof raceId === 'string' && raceId) this.knownRaceIds.add(raceId);
        }
      } catch {
        // Ignore Redis hiccup on startup
      }
    }
    if (typeof this.store.listLiveRooms === 'function') {
      try {
        const [lobbies, races] = await Promise.all([
          this.store.listLiveRooms('lobby'),
          this.store.listLiveRooms('race'),
        ]);
        for (const snap of lobbies) this.importRoomSnapshot(snap, now);
        for (const snap of races) this.importRoomSnapshot(snap, now);
      } catch {
        // Ignore Redis hiccup on startup
      }
    }
  }

  async _handleResume(conn, msg, now) {
    const token =
      typeof msg.token === 'string' && msg.token.length >= 8 ? msg.token : null;
    if (!token) {
      this._send(conn, { t: 'resume_failed', reason: 'invalid_token' });
      return;
    }

    if (conn.room) {
      this._leaveRoom(conn, now);
    }

    const raceId = typeof msg.raceId === 'string' && msg.raceId ? msg.raceId : null;
    const roomCode = normalizeRoom(msg.room);

    const findLocal = () => {
      if (raceId) {
        const r = this.lockedRooms.get(raceId);
        if (r) {
          for (const p of r.peers.values()) {
            if (p.resumeToken === token) return { room: r, peer: p };
          }
        }
      }
      for (const r of this.lockedRooms.values()) {
        for (const p of r.peers.values()) {
          if (p.resumeToken === token) return { room: r, peer: p };
        }
      }
      const lob = this.openLobbies.get(roomCode);
      if (lob) {
        for (const p of lob.peers.values()) {
          if (p.resumeToken === token) return { room: lob, peer: p };
        }
      }
      for (const r of this.openLobbies.values()) {
        for (const p of r.peers.values()) {
          if (p.resumeToken === token) return { room: r, peer: p };
        }
      }
      return null;
    };

    const hasConnectedSockets = (room) => {
      for (const p of room.peers.values()) {
        if (p.connId !== null) return true;
      }
      return false;
    };

    let match = findLocal();

    // Lazy-load fresher snapshot from Redis when container just took over after old container's SIGTERM flush
    if (
      this.store &&
      typeof this.store.loadLiveRoom === 'function' &&
      (!match || !hasConnectedSockets(match.room))
    ) {
      try {
        if (raceId) {
          const snap = await this.store.loadLiveRoom('race', raceId);
          if (snap) this.importRoomSnapshot(snap, now);
        } else {
          const snap = await this.store.loadLiveRoom('lobby', roomCode);
          if (snap) this.importRoomSnapshot(snap, now);
        }
      } catch {
        // Ignore Redis blip
      }
      if (!this.connections.has(conn.connId)) return;
      match = findLocal();
    }

    if (!match) {
      this._send(conn, { t: 'resume_failed', reason: 'session_expired' });
      return;
    }

    const { room, peer } = match;
    if (peer.connId !== null && peer.connId !== conn.connId) {
      // Detach stale duplicate socket for same token if still lingering
      const oldConn = this.connections.get(peer.connId);
      if (oldConn) {
        oldConn.room = null;
        oldConn.peerId = null;
      }
    }

    const wasDropped = peer.dropped;
    peer.connId = conn.connId;
    peer.dropped = false;
    peer.reconnectDeadlineAt = null;
    conn.room = room;
    conn.peerId = peer.id;

    const players = [];
    let readyCount = 0;
    for (const p of room.peers.values()) {
      if (p.ready) readyCount += 1;
      const entry = {
        id: p.id,
        name: p.name,
        car: p.car,
        color: p.color,
        ready: p.ready,
      };
      if (p.state) entry.d = p.state.slice();
      players.push(entry);
    }

    const payload = {
      t: 'resumed',
      phase: room.phase,
      id: peer.id,
      selfId: peer.id,
      color: peer.color,
      room: room.room,
      raceId: room.raceId,
      resumeToken: peer.resumeToken,
      collisions: room.collisions,
      players,
    };

    if (room.phase === 'lobby') {
      payload.readyCount = readyCount;
      payload.neededCount = Math.max(1, Math.ceil(players.length * 0.5));
      payload.launchingAt = room.launchingAt;
    } else {
      payload.grid = room.grid;
      payload.lights = room.lights;
      payload.preStartEndsAt = room.preStartEndsAt ?? null;
      payload.preStartMs =
        room.phase === 'countdown' && room.lights === 0 && room.preStartEndsAt !== null
          ? Math.max(0, room.preStartEndsAt - now)
          : 0;
      payload.readyCount = this._countGridReady(room);
      payload.totalCount = this._countGrid(room);
      payload.raceStartAt = room.raceStartAt;
      payload.raceMs = room.raceStartAt !== null ? Math.max(0, now - room.raceStartAt) : 0;
      payload.cutoffAt = room.cutoffAt;
      payload.winnerId = room.winnerId;
      payload.winnerName = room.winnerName;
      payload.winnerCar = room.winnerCar;
      payload.winnerMs = room.winnerMs;
      payload.standings = this._computeStandings(room);
      payload.selfFinished = peer.finished
        ? {
            id: peer.id,
            name: peer.name,
            car: peer.car,
            position: peer.finishOrder,
            finishMs: peer.finishMs,
          }
        : null;
      payload.results =
        room.phase === 'results'
          ? {
              winnerId: room.winnerId,
              standings: payload.standings,
              leaderboard: room.resultsLeaderboard ?? [],
            }
          : null;
    }

    this._send(conn, payload);

    if (room.phase === 'lobby') {
      this._broadcastLobby(room);
    } else if (room.phase === 'loading' && wasDropped) {
      this._reviewGrid(room, now);
    }
    this._persistRoom(room, now);
  }

  _persistRoom(room, now) {
    if (!this.store || typeof this.store.saveLiveRoom !== 'function') return;
    if (room.peers.size === 0) return;
    const isLobby = room.phase === 'lobby';
    const key = isLobby ? room.room : room.raceId;
    if (!key) return;
    const ttl = isLobby ? 300 : 600;
    Promise.resolve(
      this.store.saveLiveRoom(isLobby ? 'lobby' : 'race', key, this.exportRoomSnapshot(room, now), ttl),
    ).catch(() => {});
  }

  _deletePersistedRoom(kind, key) {
    if (!this.store || typeof this.store.deleteLiveRoom !== 'function' || !key) return;
    Promise.resolve(this.store.deleteLiveRoom(kind, key)).catch(() => {});
  }

  _persistKnownRace(raceId) {
    if (!this.store || typeof this.store.addKnownRace !== 'function' || !raceId) return;
    Promise.resolve(this.store.addKnownRace(raceId)).catch(() => {});
  }

  _allocRaceId(now) {
    return `race-${now.toString(36)}-${this._nextRaceSeq++}-${crypto.randomBytes(2).toString('hex')}`;
  }

  _allocResumeToken() {
    return crypto.randomBytes(12).toString('hex');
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
