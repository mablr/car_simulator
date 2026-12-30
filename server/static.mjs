import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { fileVersion } from './version.mjs';

const gzip = promisify(zlib.gzip);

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

/** Pictures and maps (.bin) are packed already */
export const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.md', '.webmanifest']);
export const COMPRESS_MIN_BYTES = 1024;
/** What the build leaves next to a file, best first */
const PACKED = [['br', '.br'], ['gzip', '.gz']];
/** Room for what had to be compressed here, bytes */
const MEMORY_LIMIT = 32 * 1024 * 1024;

const FOREVER = 'public, max-age=31536000, immutable';

/** Encodings the browser takes: named, and not refused with q=0 */
function accepted(header) {
  const names = new Set();
  for (const part of String(header || '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((s) => s.trim());
    if (name && !params.some((p) => /^q=0(\.0*)?$/.test(p))) names.add(name);
  }
  return names;
}

/** Whether `If-None-Match` names what we have. Weak comparison, as caches on the way may weaken the tag. */
const matches = (header, tag) =>
  String(header || '').split(',').some((t) => t.trim() === '*' || t.trim().replace(/^W\//, '') === tag.replace(/^W\//, ''));

/**
 * Serves files so that a new release shows at once and nothing is fetched twice: addresses that contain what is in
 * the file are kept for ever, everything else is asked about again and answered with "still the same".
 */
export function createFileServer() {
  /** By path: { mtimeMs, size } and what was found out about that state of the file */
  const known = new Map();
  let packedBytes = 0;

  function about(file, stat) {
    let entry = known.get(file);
    if (!entry || entry.mtimeMs !== stat.mtimeMs || entry.size !== stat.size) {
      if (entry?.gzipped) packedBytes -= entry.gzipped.length;
      known.set(file, entry = { mtimeMs: stat.mtimeMs, size: stat.size });
    }
    return entry;
  }

  /** The address promises a version: kept for ever only if that is what is here. During a release two servers answer. */
  async function cacheControl(file, stat, urlPath, ext, version) {
    if (ext === '.html') return 'no-cache';
    // Vite names these after their content
    if (urlPath.startsWith('/assets/')) return FOREVER;
    if (!version) return 'no-cache';
    const entry = about(file, stat);
    entry.version ??= fs.readFile(file).then(fileVersion);
    return (await entry.version) === version ? FOREVER : 'no-cache';
  }

  /** The smallest form of the file the browser takes: { encoding, file, size } or { encoding, data } */
  async function form(file, stat, ext, accept) {
    if (!COMPRESSIBLE_EXTS.has(ext) || stat.size <= COMPRESS_MIN_BYTES) return { file, size: stat.size };
    const takes = accepted(accept);
    for (const [encoding, ending] of PACKED) {
      if (!takes.has(encoding)) continue;
      const packed = await fs.stat(file + ending).catch(() => null);
      // Left over from another build, it would be the wrong file
      if (packed?.isFile() && packed.mtimeMs >= stat.mtimeMs) return { encoding, file: file + ending, size: packed.size };
    }
    if (!takes.has('gzip')) return { file, size: stat.size };
    const entry = about(file, stat);
    let data = entry.gzipped;
    if (!data) {
      data = await gzip(await fs.readFile(file));
      if (!entry.gzipped && packedBytes + data.length <= MEMORY_LIMIT) {
        entry.gzipped = data;
        packedBytes += data.length;
      }
    }
    return { encoding: 'gzip', data, size: data.length };
  }

  /** @param stat of `file`, which exists and may be served. @param version from the address, if it names one */
  return async function serve(req, res, { file, stat, urlPath, version, isHead }) {
    const ext = path.extname(file).toLowerCase();
    const { encoding, data, size, file: from } = await form(file, stat, ext, req.headers['accept-encoding']);
    const etag = `W/"${stat.size.toString(36)}-${Math.round(stat.mtimeMs).toString(36)}${encoding ? `-${encoding}` : ''}"`;
    const headers = {
      'Cache-Control': await cacheControl(file, stat, urlPath, ext, version),
      ETag: etag,
      ...(COMPRESSIBLE_EXTS.has(ext) && { Vary: 'Accept-Encoding' }),
    };
    if (matches(req.headers['if-none-match'], etag)) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    headers['Content-Type'] = MIME_TYPES[ext] || 'application/octet-stream';
    headers['Content-Length'] = size;
    if (encoding) headers['Content-Encoding'] = encoding;
    if (isHead || data) {
      res.writeHead(200, headers);
      res.end(isHead ? undefined : data);
      return;
    }
    // Piece by piece, as fast as the other end takes it
    const stream = createReadStream(from);
    await new Promise((resolve, reject) => stream.once('open', resolve).once('error', reject));
    res.writeHead(200, headers);
    await pipeline(stream, res);
  };
}
