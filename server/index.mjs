import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import { RoomManager } from './rooms.mjs';
import { createStore } from './store.mjs';

const gzip = promisify(zlib.gzip);

const DEFAULT_DIST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.avif': 'image/avif',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.wasm': 'application/wasm',
};

const COMPRESSIBLE_EXTS = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.svg',
  '.md',
  '.webmanifest',
  '.bin',
]);

const GZIP_MIN_BYTES = 1024;
const TICK_INTERVAL_MS = 20; // 50 Hz relay tick for low-jitter car sync
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 30_000;
const MAX_WS_PAYLOAD = 8192;
const GRACEFUL_CLOSE_CODE = 4012;
const GRACEFUL_PERSIST_TIMEOUT_MS = 3000;
const GRACEFUL_FLUSH_WAIT_MS = 350;

function hasPathEscape(rawPath) {
  if (rawPath.includes('\0') || rawPath.includes('\\')) return true;
  const segments = rawPath.split('/');
  for (const segment of segments) {
    if (segment === '..') return true;
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    if (decoded === '..' || decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) {
      return true;
    }
  }
  return false;
}

function cacheControlFor(urlPath, ext) {
  if (ext === '.html') return 'no-cache';
  if (
    urlPath.startsWith('/assets/') ||
    urlPath.startsWith('/textures/') ||
    urlPath.startsWith('/home/')
  ) {
    return 'public, max-age=31536000, immutable';
  }
  return 'public, max-age=3600';
}

function sendJson(res, statusCode, payload, extraHeaders, isHead) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    ...extraHeaders,
  });
  res.end(isHead ? undefined : body);
}

function sendText(res, statusCode, text, isHead, extraHeaders = {}) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    ...extraHeaders,
  });
  res.end(isHead ? undefined : body);
}

export function createAppServer({
  port,
  host,
  distDir = DEFAULT_DIST_DIR,
  redisUrl,
  store,
  roomOptions = {},
  heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
  heartbeatTimeoutMs = DEFAULT_HEARTBEAT_TIMEOUT_MS,
} = {}) {
  const resolvedDistDir = path.resolve(distDir);
  const listenHost = host ?? (process.env.HOST || '0.0.0.0');
  const listenPort = port !== undefined ? Number(port) : Number(process.env.PORT || 3000);
  const startedAt = Date.now();

  const ownsStore = !store;
  const dataStore = store ?? createStore(redisUrl);
  const manager = new RoomManager({
    ...roomOptions,
    store: dataStore,
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD,
  });

  let draining = false;
  const lastSeen = new WeakMap();

  wss.on('connection', (ws) => {
    lastSeen.set(ws, Date.now());

    const connId = manager.attach((msg) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
      }
    });

    ws.on('pong', () => {
      lastSeen.set(ws, Date.now());
    });

    ws.on('message', (data) => {
      lastSeen.set(ws, Date.now());
      let parsed;
      try {
        const text = typeof data === 'string' ? data : data.toString('utf8');
        parsed = JSON.parse(text);
      } catch {
        return;
      }
      manager.handleMessage(connId, parsed);
    });

    ws.on('close', () => {
      manager.detach(connId);
    });

    ws.on('error', () => {
      manager.detach(connId);
    });
  });

  async function handleStatic(req, res, rawPath, isHead) {
    if (hasPathEscape(rawPath)) {
      sendText(res, 403, 'Forbidden', isHead);
      return;
    }

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      sendText(res, 400, 'Bad Request', isHead);
      return;
    }

    if (decodedPath === '/' || decodedPath.endsWith('/')) {
      decodedPath += 'index.html';
    }

    const relativePath = decodedPath.replace(/^\/+/, '');
    const candidatePath = path.resolve(resolvedDistDir, relativePath);
    if (
      candidatePath !== resolvedDistDir &&
      !candidatePath.startsWith(resolvedDistDir + path.sep)
    ) {
      sendText(res, 403, 'Forbidden', isHead);
      return;
    }

    let filePath = candidatePath;
    let stat;
    try {
      stat = await fs.stat(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
        stat = await fs.stat(filePath);
      }
    } catch {
      sendText(res, 404, 'Not Found', isHead);
      return;
    }

    if (!stat.isFile()) {
      sendText(res, 404, 'Not Found', isHead);
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl = cacheControlFor(decodedPath, ext);
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const compressible = COMPRESSIBLE_EXTS.has(ext);
    const shouldGzip =
      compressible &&
      stat.size > GZIP_MIN_BYTES &&
      /\bgzip\b/i.test(acceptEncoding);

    const headers = {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    };
    if (compressible) {
      headers.Vary = 'Accept-Encoding';
    }

    if (shouldGzip) {
      const raw = await fs.readFile(filePath);
      const compressed = await gzip(raw);
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = compressed.length;
      res.writeHead(200, headers);
      res.end(isHead ? undefined : compressed);
      return;
    }

    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    if (isHead) {
      res.end();
      return;
    }
    const data = await fs.readFile(filePath);
    res.end(data);
  }

  const server = http.createServer((req, res) => {
    const method = req.method || 'GET';
    const isHead = method === 'HEAD';
    if (method !== 'GET' && !isHead) {
      sendText(res, 405, 'Method Not Allowed', false, { Allow: 'GET, HEAD' });
      return;
    }

    const rawUrl = req.url || '/';
    const queryIdx = rawUrl.indexOf('?');
    const rawPath = queryIdx === -1 ? rawUrl : rawUrl.slice(0, queryIdx);

    if (rawPath === '/api/health') {
      const summary = manager.getSummary();
      sendJson(
        res,
        draining ? 503 : 200,
        {
          ok: !draining,
          draining,
          redis: dataStore.isRedisConnected(),
          lobbies: summary.lobbies,
          activeRaces: summary.activeRaces,
          rooms: summary.rooms,
          players: summary.players,
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        },
        { 'Cache-Control': 'no-store' },
        isHead,
      );
      return;
    }

    if (rawPath === '/api/rooms') {
      const summary = manager.getSummary();
      sendJson(
        res,
        200,
        {
          redis: dataStore.isRedisConnected(),
          ...summary,
        },
        {
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        },
        isHead,
      );
      return;
    }

    if (rawPath === '/api/leaderboard') {
      let limit = 10;
      if (queryIdx !== -1) {
        const params = new URLSearchParams(rawUrl.slice(queryIdx + 1));
        const rawLimit = Number(params.get('limit'));
        if (Number.isFinite(rawLimit) && rawLimit > 0) {
          limit = rawLimit;
        }
      }
      dataStore
        .getLeaderboard(limit)
        .then((leaderboard) => {
          sendJson(
            res,
            200,
            { leaderboard },
            {
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'no-store',
            },
            isHead,
          );
        })
        .catch(() => {
          if (!res.headersSent) {
            sendText(res, 500, 'Internal Server Error', isHead);
          } else {
            res.end();
          }
        });
      return;
    }

    handleStatic(req, res, rawPath, isHead).catch(() => {
      if (!res.headersSent) {
        sendText(res, 500, 'Internal Server Error', isHead);
      } else {
        res.end();
      }
    });
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (draining) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    socket.setNoDelay?.(true);
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  const tickTimer = setInterval(() => {
    manager.flushTick();
  }, TICK_INTERVAL_MS);
  tickTimer.unref?.();

  const heartbeatTimer = setInterval(() => {
    const now = Date.now();
    for (const ws of wss.clients) {
      const seenAt = lastSeen.get(ws) ?? 0;
      if (now - seenAt > heartbeatTimeoutMs) {
        ws.terminate();
        continue;
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  let closingPromise = null;

  async function start() {
    try {
      await manager.hydrate();
    } catch {
      // Never block startup if Redis hydration fails
    }
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : listenPort;
        const boundHost =
          typeof addr === 'object' && addr && addr.address !== '::' && addr.address !== '0.0.0.0'
            ? addr.address
            : '127.0.0.1';
        resolve({
          port: boundPort,
          host: listenHost,
          url: `http://${boundHost}:${boundPort}`,
          wsUrl: `ws://${boundHost}:${boundPort}/ws`,
        });
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(listenPort, listenHost);
    });
  }

  function close({ graceful = false } = {}) {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      clearInterval(tickTimer);
      clearInterval(heartbeatTimer);

      if (graceful) {
        draining = true;
        manager.beginShutdown();
        await Promise.race([
          manager.persistNow().catch(() => {}),
          new Promise((r) => setTimeout(r, GRACEFUL_PERSIST_TIMEOUT_MS)),
        ]);

        const notice = JSON.stringify({ t: 'server_restarting', reconnectMs: 300 });
        for (const ws of wss.clients) {
          try {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(notice);
              ws.close(GRACEFUL_CLOSE_CODE, 'server_restarting');
            } else {
              ws.terminate();
            }
          } catch {
            ws.terminate();
          }
        }

        if (wss.clients.size > 0) {
          await new Promise((resolve) => {
            const deadline = setTimeout(resolve, GRACEFUL_FLUSH_WAIT_MS);
            const checkDone = () => {
              if (wss.clients.size === 0) {
                clearTimeout(deadline);
                resolve();
              }
            };
            for (const ws of wss.clients) {
              ws.once('close', checkDone);
            }
          });
        }
      }

      for (const ws of wss.clients) {
        ws.terminate();
      }

      await new Promise((resolve) => {
        wss.close(() => {
          const finish = () => {
            if (ownsStore) {
              dataStore.close().finally(resolve);
            } else {
              resolve();
            }
          };
          if (!server.listening) {
            finish();
            return;
          }
          server.close(finish);
        });
      });
    })();
    return closingPromise;
  }

  return {
    server,
    wss,
    manager,
    store: dataStore,
    start,
    close,
  };
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const app = createAppServer();
  app
    .start()
    .then(({ host, port }) => {
      console.log(`Car Simulator Spa F1 GP server listening on http://${host}:${port}`);
    })
    .catch((err) => {
      console.error('Failed to start multiplayer server:', err);
      process.exit(1);
    });

  const shutdown = () => {
    app.close({ graceful: true }).finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
