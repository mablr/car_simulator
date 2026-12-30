import Redis from 'ioredis';

export const LEADERBOARD_KEY = 'mp:spa:leaderboard';
export const RACES_KEY = 'mp:spa:races';
export const LIVE_ROOM_PREFIX = 'mp:spa:live:';
export const KNOWN_RACES_KEY = 'mp:spa:known_races';
export const MAX_LEADERBOARD = 20;
export const MAX_RACES = 30;
const MAX_KNOWN_RACES = 250;

function normalizeEntry(raw, fallbackFinishedAt) {
  if (!raw || typeof raw !== 'object') return null;
  const lapMs = Number(raw.lapMs ?? raw.finishMs);
  if (!Number.isFinite(lapMs) || lapMs <= 0) return null;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 18) : 'Driver';
  const car = typeof raw.car === 'string' && raw.car.trim() ? raw.car.trim() : 'rb19';
  const finishedAt = Number.isFinite(Number(raw.finishedAt))
    ? Number(raw.finishedAt)
    : fallbackFinishedAt;
  return {
    name,
    car,
    lapMs: Math.round(lapMs),
    finishedAt,
  };
}

export function createStore(redisUrl = process.env.REDIS_URL) {
  const memLeaderboard = [];
  const memRaces = [];
  const memLiveRooms = new Map(); // `${kind}:${key}` -> { data, expiresAt }
  const memKnownRaces = new Set();

  let redis = null;
  let connected = false;

  if (typeof redisUrl === 'string' && redisUrl.trim().length > 0) {
    redis = new Redis(redisUrl.trim(), {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy(times) {
        return Math.min(times * 500, 5000);
      },
    });

    redis.on('ready', () => {
      connected = true;
    });
    redis.on('close', () => {
      connected = false;
    });
    redis.on('end', () => {
      connected = false;
    });
    redis.on('error', () => {
      connected = false;
    });

    redis.connect().catch(() => {
      connected = false;
    });
  }

  function isRedisConnected() {
    return Boolean(redis && connected && redis.status === 'ready');
  }

  function pushMemoryEntry(entry) {
    memLeaderboard.push(entry);
    memLeaderboard.sort((a, b) => a.lapMs - b.lapMs || a.finishedAt - b.finishedAt);
    if (memLeaderboard.length > MAX_LEADERBOARD) {
      memLeaderboard.length = MAX_LEADERBOARD;
    }
  }

  function getLeaderboardSync(limit = 10) {
    const n = Math.max(1, Math.min(MAX_LEADERBOARD, Number(limit) || 10));
    return memLeaderboard.slice(0, n).map((entry) => ({ ...entry }));
  }

  async function recordRaceResult({
    room = 'public',
    winnerName = null,
    winnerCar = null,
    winnerMs = null,
    standings = [],
    finishedAt = Date.now(),
  } = {}) {
    const ts = Number.isFinite(Number(finishedAt)) ? Number(finishedAt) : Date.now();
    const entries = [];

    if (Array.isArray(standings) && standings.length > 0) {
      for (const s of standings) {
        if (!s || !s.finished) continue;
        const entry = normalizeEntry(
          { name: s.name, car: s.car, lapMs: s.finishMs, finishedAt: ts },
          ts,
        );
        if (entry) entries.push(entry);
      }
    }

    if (entries.length === 0 && winnerName && Number.isFinite(Number(winnerMs)) && Number(winnerMs) > 0) {
      const entry = normalizeEntry(
        { name: winnerName, car: winnerCar || 'rb19', lapMs: winnerMs, finishedAt: ts },
        ts,
      );
      if (entry) entries.push(entry);
    }

    for (const entry of entries) {
      pushMemoryEntry(entry);
    }

    const raceSummary = {
      room,
      winnerName,
      winnerCar,
      winnerMs: Number.isFinite(Number(winnerMs)) ? Math.round(Number(winnerMs)) : null,
      standings: Array.isArray(standings) ? standings : [],
      finishedAt: ts,
    };

    memRaces.unshift(raceSummary);
    if (memRaces.length > MAX_RACES) {
      memRaces.length = MAX_RACES;
    }

    if (!isRedisConnected()) {
      return;
    }

    try {
      const pipe = redis.pipeline();
      for (const entry of entries) {
        pipe.zadd(LEADERBOARD_KEY, entry.lapMs, JSON.stringify(entry));
      }
      if (entries.length > 0) {
        pipe.zremrangebyrank(LEADERBOARD_KEY, MAX_LEADERBOARD, -1);
      }
      pipe.lpush(RACES_KEY, JSON.stringify(raceSummary));
      pipe.ltrim(RACES_KEY, 0, MAX_RACES - 1);
      await pipe.exec();
    } catch {
      // In-memory store already updated; keep serving gracefully if Redis blips
    }
  }

  async function getLeaderboard(limit = 10) {
    const n = Math.max(1, Math.min(MAX_LEADERBOARD, Number(limit) || 10));
    if (isRedisConnected()) {
      try {
        const rawRows = await redis.zrange(LEADERBOARD_KEY, 0, n - 1);
        const parsed = [];
        for (const row of rawRows) {
          try {
            const obj = JSON.parse(row);
            const entry = normalizeEntry(obj, Date.now());
            if (entry) parsed.push(entry);
          } catch {
            // Skip malformed row
          }
        }
        return parsed;
      } catch {
        // Fall back to in-memory leaderboard
      }
    }
    return getLeaderboardSync(n);
  }

  async function getRecentRaces(limit = 10) {
    const n = Math.max(1, Math.min(MAX_RACES, Number(limit) || 10));
    if (isRedisConnected()) {
      try {
        const rawRows = await redis.lrange(RACES_KEY, 0, n - 1);
        const parsed = [];
        for (const row of rawRows) {
          try {
            parsed.push(JSON.parse(row));
          } catch {
            // Skip malformed row
          }
        }
        return parsed;
      } catch {
        // Fall back to in-memory races
      }
    }
    return memRaces.slice(0, n).map((r) => ({ ...r }));
  }

  function liveKey(kind, key) {
    return `${LIVE_ROOM_PREFIX}${kind}:${key}`;
  }

  function memKey(kind, key) {
    return `${kind}:${key}`;
  }

  function cloneJson(value) {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return null;
    }
  }

  async function saveLiveRoom(kind, key, data, ttlSec = 600) {
    if (!kind || !key || !data || typeof data !== 'object') return;
    const ttl = Math.max(10, Math.round(Number(ttlSec) || 600));
    const cloned = cloneJson(data);
    if (!cloned) return;
    memLiveRooms.set(memKey(kind, key), {
      data: cloned,
      expiresAt: Date.now() + ttl * 1000,
    });
    if (!isRedisConnected()) return;
    try {
      await redis.set(liveKey(kind, key), JSON.stringify(cloned), 'EX', ttl);
    } catch {
      // Keep serving from in-memory mirror if Redis blips
    }
  }

  async function loadLiveRoom(kind, key) {
    if (!kind || !key) return null;
    if (isRedisConnected()) {
      try {
        const raw = await redis.get(liveKey(kind, key));
        if (typeof raw === 'string' && raw.length > 0) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') return parsed;
        }
      } catch {
        // Fall through to in-memory mirror
      }
    }
    const entry = memLiveRooms.get(memKey(kind, key));
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      memLiveRooms.delete(memKey(kind, key));
      return null;
    }
    return cloneJson(entry.data);
  }

  async function deleteLiveRoom(kind, key) {
    if (!kind || !key) return;
    memLiveRooms.delete(memKey(kind, key));
    if (!isRedisConnected()) return;
    try {
      await redis.del(liveKey(kind, key));
    } catch {
      // Ignore Redis cleanup failure
    }
  }

  async function listLiveRooms(kind) {
    if (!kind) return [];
    if (isRedisConnected()) {
      try {
        const pattern = `${LIVE_ROOM_PREFIX}${kind}:*`;
        const keys = [];
        let cursor = '0';
        for (let iter = 0; iter < 50; iter++) {
          const [nextCursor, batch] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
          if (Array.isArray(batch)) {
            for (const k of batch) keys.push(k);
          }
          cursor = String(nextCursor);
          if (cursor === '0') break;
        }
        if (keys.length === 0) return [];
        const rows = await redis.mget(...keys);
        const parsed = [];
        for (const raw of rows) {
          if (typeof raw !== 'string' || !raw.length) continue;
          try {
            const obj = JSON.parse(raw);
            if (obj && typeof obj === 'object') parsed.push(obj);
          } catch {
            // Skip malformed snapshot
          }
        }
        return parsed;
      } catch {
        // Fall back to in-memory mirror
      }
    }

    const now = Date.now();
    const prefix = `${kind}:`;
    const out = [];
    for (const [k, entry] of memLiveRooms.entries()) {
      if (!k.startsWith(prefix)) continue;
      if (now > entry.expiresAt) {
        memLiveRooms.delete(k);
        continue;
      }
      const cloned = cloneJson(entry.data);
      if (cloned) out.push(cloned);
    }
    return out;
  }

  async function addKnownRace(raceId) {
    if (typeof raceId !== 'string' || !raceId) return;
    memKnownRaces.add(raceId);
    if (memKnownRaces.size > MAX_KNOWN_RACES) {
      const oldest = memKnownRaces.values().next().value;
      if (oldest !== undefined) memKnownRaces.delete(oldest);
    }
    if (!isRedisConnected()) return;
    try {
      const pipe = redis.pipeline();
      pipe.sadd(KNOWN_RACES_KEY, raceId);
      pipe.expire(KNOWN_RACES_KEY, 3600);
      await pipe.exec();
    } catch {
      // Ignore Redis blip
    }
  }

  async function listKnownRaces() {
    if (isRedisConnected()) {
      try {
        const members = await redis.smembers(KNOWN_RACES_KEY);
        if (Array.isArray(members)) return members;
      } catch {
        // Fall back to in-memory set
      }
    }
    return Array.from(memKnownRaces);
  }

  async function close() {
    connected = false;
    if (!redis) return;
    const client = redis;
    redis = null;
    try {
      await client.quit();
    } catch {
      client.disconnect();
    }
  }

  return {
    isRedisConnected,
    recordRaceResult,
    getLeaderboard,
    getLeaderboardSync,
    getRecentRaces,
    saveLiveRoom,
    loadLiveRoom,
    deleteLiveRoom,
    listLiveRooms,
    addKnownRace,
    listKnownRaces,
    close,
  };
}
