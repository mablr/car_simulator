import { readdirSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { defineConfig } from 'vite';
import { COMPRESSIBLE_EXTS, COMPRESS_MIN_BYTES } from './server/static.mjs';
import { fileVersion } from './server/version.mjs';

const [brotli, gzip] = [promisify(zlib.brotliCompress), promisify(zlib.gzip)];

/** Every file below a folder, as paths from there with forward slashes */
const filesIn = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => path.relative(folder, path.join(f.parentPath, f.name)).split(path.sep).join('/'));

/** Tell the game what is in each file of public/, so that addresses change with it: see src/assets.ts */
function versionedFiles() {
  let versions = {};
  return {
    name: 'versioned-files',
    apply: 'build',
    config: ({ root = process.cwd() }) => {
      const folder = path.join(root, 'public');
      versions = Object.fromEntries(filesIn(folder).filter((f) => /\.(avif|bin)$/.test(f)).map((f) => [f, fileVersion(readFileSync(path.join(folder, f)))]));
      return { define: { __FILES__: JSON.stringify(versions) } };
    },
    // The page itself fetches one map before the game is there: at the same address, or it would come twice
    transformIndexHtml: (html) => html.replace(/maps\/[\w-]+\.bin/g, (file) => (versions[file] ? `${file}?v=${versions[file]}` : file)),
  };
}

/** Leave a compressed copy next to every file that gains by it: made once, and smaller than a server has time for */
function packed() {
  let out = '';
  return {
    name: 'packed-files',
    apply: 'build',
    configResolved: (config) => { out = path.resolve(config.root, config.build.outDir); },
    async closeBundle() {
      await Promise.all(filesIn(out).filter((f) => COMPRESSIBLE_EXTS.has(path.extname(f))).map(async (f) => {
        const file = path.join(out, f);
        const raw = await fs.readFile(file);
        if (raw.length <= COMPRESS_MIN_BYTES) return;
        const { constants: c } = zlib;
        const [br, gz] = await Promise.all([
          brotli(raw, { params: { [c.BROTLI_PARAM_QUALITY]: c.BROTLI_MAX_QUALITY, [c.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
          gzip(raw, { level: 9 }),
        ]);
        await Promise.all([fs.writeFile(`${file}.br`, br), fs.writeFile(`${file}.gz`, gz)]);
      }));
    },
  };
}

export default defineConfig({
  plugins: [versionedFiles(), packed()],
  build: {
    rolldownOptions: {
      output: {
        // The library changes far less often than the game: apart, browsers keep it from one release to the next
        codeSplitting: { groups: [{ name: 'three', test: /node_modules[\\/]three[\\/]/ }] },
      },
    },
    // three.js alone is larger than the default limit
    chunkSizeWarningLimit: 800,
  },
});
