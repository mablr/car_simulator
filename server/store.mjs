import Redis from 'ioredis';

export const LEADERBOARD_KEY = 'mp:spa:leaderboard';
export const RACES_KEY = 'mp:spa:races';
export const MAX_LEADERBOARD = 20;
export const MAX_RACES = 30;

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
    close,
  };
}
