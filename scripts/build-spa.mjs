/**
 * Build the complete 7.004 km Circuit de Spa-Francorchamps (Belgium) map:
 *   - Reads cached OSM & Terrarium elevation tiles from SCRATCH_DIR (or fetches them if absent)
 *   - Writes scratch/spa/spa.carmap (valid carmap v1 JSON)
 *   - Compiles public/maps/spa.bin via src/world/carmap.ts + src/world/cityFile.ts
 *   - Exports src/world/spaSceneryData.ts with exact projected coordinates for SpaScenery
 *
 * Run with: node scripts/build-spa.mjs
 * Map data (c) OpenStreetMap contributors (ODbL); Elevation (c) Mapzen / AWS Open Data Terrarium.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, inflateSync } from 'node:zlib';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCRATCH_DIR =
  process.env.SPA_SCRATCH_DIR ||
  '/root/.gemini/antigravity/brain/4009a208-8b0f-48ad-bfe4-9fcc4d7e6be9/scratch/spa';
const TILES_DIR = path.join(SCRATCH_DIR, 'tiles');

// Exact bounding box [west, south, east, north] (~2.06 x 2.89 km = 5.95 km², well inside 9 km² LARGEST)
const AREA = [5.954, 50.424, 5.983, 50.450];
const RELIEF_BOX = [5.9535, 50.4235, 5.9835, 50.4505];
// Extended 5+ km horizon on all 4 sides (~12.5 x 13.3 km of rolling Belgian Ardennes hills)
const HORIZON_BOX = [5.880, 50.377, 6.057, 50.497];

const LON0 = (AREA[0] + AREA[2]) / 2;
const LAT0 = (AREA[1] + AREA[3]) / 2;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KZ = 111180;

/** Exact carmap.ts projection: +X is west, +Z is north, origin = center of AREA */
function project([lon, lat]) {
  return [-(lon - LON0) * KX, (lat - LAT0) * KZ];
}
function unproject([x, z]) {
  return [LON0 - x / KX, LAT0 + z / KZ];
}
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const r5 = (v) => Math.round(v * 100000) / 100000;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Ordered 30 OSM ways forming the exact 7.004 km closed Spa-Francorchamps GP circuit
const GP_WAY_ORDER = [
  613486590, 126807099, 175178443, 175178448, 126807110, 126835639, 126835637,
  126835638, 1430527230, 24449918, 126807113, 175195997, 126807111, 126807112,
  1359025268, 126807106, 1359025267, 126807103, 126807101, 126807109, 126807116,
  175371353, 175371365, 126807100, 176133746, 126807114, 176133745, 178964809,
  126807105, 637268672,
];
const GP_WAY_SET = new Set(GP_WAY_ORDER);
const F1_PIT_WAY = 323851541;
const SUPPORT_PIT_WAY = 126807525;
const KART_WAYS = new Set([34403881, 175688514]);
const SKIP_RACEWAYS = new Set([1134119259]); // Moto layout bypass at Speaker's Corner

// Deterministic PRNG
let _seed = 20230730;
function rand() {
  _seed = (_seed * 48271) % 2147483647;
  return _seed / 2147483647;
}
function pick(arr) {
  return arr[Math.floor(rand() * arr.length)];
}

// ---------------------------------------------------------------------------
// 1. Pure-Node PNG Decoder (for AWS Terrarium RGB elevation tiles)
// ---------------------------------------------------------------------------

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function decodePng(buf) {
  if (buf[0] !== 137 || buf[1] !== 80 || buf[2] !== 78 || buf[3] !== 71) {
    throw new Error('Invalid PNG signature');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let pos = 8;
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const dataStart = pos + 8;
    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataStart + len));
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const pixels = new Uint8Array(width * height * bpp);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const rowOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[src++];
      const a = x >= bpp ? pixels[rowOff + x - bpp] : 0;
      const b = y > 0 ? pixels[rowOff - stride + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[rowOff - stride + x - bpp] : 0;
      let out = val;
      if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paeth(a, b, c)) & 0xff;
      pixels[rowOff + x] = out;
    }
  }
  return { width, height, bpp, pixels };
}

function lon2x(lon, z) {
  return Math.floor(((lon + 180) / 360) * (1 << z));
}
function lat2y(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * (1 << z));
}

async function ensureTerrariumTiles(z, west, south, east, north) {
  mkdirSync(TILES_DIR, { recursive: true });
  const x0 = lon2x(west, z);
  const x1 = lon2x(east, z);
  const y0 = lat2y(north, z);
  const y1 = lat2y(south, z);
  const jobs = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) jobs.push([z, x, y]);
  }
  await Promise.all(
    jobs.map(async ([tz, tx, ty]) => {
      const file = path.join(TILES_DIR, `${tz}_${tx}_${ty}.png`);
      if (existsSync(file) && readFileSync(file).length > 100) return;
      const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${tz}/${tx}/${ty}.png`;
      const res = await fetch(url, { headers: { 'User-Agent': 'map-import/1.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
      writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    }),
  );
}

const _tileCache = new Map();
function getTile(z, tx, ty) {
  const key = `${z}_${tx}_${ty}`;
  let tile = _tileCache.get(key);
  if (!tile) {
    const file = path.join(TILES_DIR, `${key}.png`);
    if (!existsSync(file)) return null;
    tile = decodePng(readFileSync(file));
    _tileCache.set(key, tile);
  }
  return tile;
}

function sampleTerrarium(lon, lat, z) {
  const n = 1 << z;
  const xf = ((lon + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const yf = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  const tx = Math.floor(xf);
  const ty = Math.floor(yf);
  const tile = getTile(z, tx, ty);
  if (!tile) return null;
  const px = (xf - tx) * tile.width;
  const py = (yf - ty) * tile.height;
  const ix0 = clamp(Math.floor(px), 0, tile.width - 1);
  const iy0 = clamp(Math.floor(py), 0, tile.height - 1);
  const ix1 = Math.min(tile.width - 1, ix0 + 1);
  const iy1 = Math.min(tile.height - 1, iy0 + 1);
  const fx = px - ix0;
  const fy = py - iy0;
  const hAt = (ix, iy) => {
    const o = (iy * tile.width + ix) * tile.bpp;
    return tile.pixels[o] * 256 + tile.pixels[o + 1] + tile.pixels[o + 2] / 256 - 32768;
  };
  const h00 = hAt(ix0, iy0);
  const h10 = hAt(ix1, iy0);
  const h01 = hAt(ix0, iy1);
  const h11 = hAt(ix1, iy1);
  return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
}

// ---------------------------------------------------------------------------
// 2. Overpass OSM Fetch (uses cached scratch JSON if already present)
// ---------------------------------------------------------------------------

async function fetchOverpass(query, outFile) {
  if (existsSync(outFile)) return JSON.parse(readFileSync(outFile, 'utf8'));
  mkdirSync(path.dirname(outFile), { recursive: true });
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'map-import/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
      });
      if (!res.ok) continue;
      const text = await res.text();
      if (!text.trim().startsWith('{')) continue;
      writeFileSync(outFile, text);
      return JSON.parse(text);
    } catch {
      // try next mirror
    }
  }
  throw new Error(`Failed to fetch Overpass data for ${outFile}`);
}

// ---------------------------------------------------------------------------
// 3. Geometry Helpers
// ---------------------------------------------------------------------------

function ptSegDist(px, pz, ax, az, bx, bz) {
  const ux = bx - ax;
  const uz = bz - az;
  const m = ux * ux + uz * uz || 1e-12;
  const t = clamp(((px - ax) * ux + (pz - az) * uz) / m, 0, 1);
  return Math.hypot(px - ax - ux * t, pz - az - uz * t);
}

function minDistToPolyline(px, pz, pts) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const d = ptSegDist(px, pz, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    if (d < best) best = d;
  }
  return best;
}

function polySignedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    a += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1];
  }
  return a * 0.5;
}

function pointInPoly(px, pz, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Resample a closed polyline at uniform arc-length spacing (meters). */
function resampleClosedLoop(pts, stepM) {
  const segLens = [];
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segLens.push(l);
    total += l;
  }
  const n = Math.round(total / stepM);
  const actualStep = total / n;
  const out = [];
  let segIdx = 0;
  let segStart = 0;
  for (let k = 0; k < n; k++) {
    const target = k * actualStep;
    while (segIdx < pts.length - 1 && segStart + segLens[segIdx] < target) {
      segStart += segLens[segIdx];
      segIdx++;
    }
    const a = pts[segIdx];
    const b = pts[(segIdx + 1) % pts.length];
    const l = segLens[segIdx] || 1e-9;
    const t = clamp((target - segStart) / l, 0, 1);
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return { points: out, totalLength: total, step: actualStep };
}

/** Resample an open polyline at uniform spacing (meters). */
function resampleOpenLine(pts, stepM) {
  const out = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < 1e-6) continue;
    let d = stepM - carry;
    while (d <= l) {
      const t = d / l;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      d += stepM;
    }
    carry = l - (d - stepM);
  }
  const last = pts[pts.length - 1];
  const prev = out[out.length - 1];
  if (Math.hypot(last[0] - prev[0], last[1] - prev[1]) > 0.25) out.push(last);
  return out;
}

/** Simplify polygon in degrees by dropping vertices closer than minDistM. */
function simplifyRingDeg(lonLatRing, minDistM) {
  const closed =
    lonLatRing.length > 3 &&
    lonLatRing[0][0] === lonLatRing[lonLatRing.length - 1][0] &&
    lonLatRing[0][1] === lonLatRing[lonLatRing.length - 1][1];
  const raw = closed ? lonLatRing.slice(0, -1) : lonLatRing;
  if (raw.length < 3) return [];
  const out = [raw[0]];
  let lastP = project(raw[0]);
  for (let i = 1; i < raw.length; i++) {
    const p = project(raw[i]);
    if (Math.hypot(p[0] - lastP[0], p[1] - lastP[1]) >= minDistM) {
      out.push(raw[i]);
      lastP = p;
    }
  }
  if (out.length < 3) return [];
  return out.map(([lo, la]) => [r5(lo), r5(la)]);
}

/** Join OSM multipolygon relation member ways into closed rings of node IDs. */
function assembleRelationRings(members, role, wayMap) {
  const parts = members
    .filter((m) => m.type === 'way' && (m.role || 'outer') === role && wayMap.has(m.ref))
    .map((m) => [...wayMap.get(m.ref).nodes]);
  const rings = [];
  while (parts.length) {
    const ring = parts.shift();
    for (let grew = true; grew && ring[0] !== ring[ring.length - 1]; ) {
      grew = false;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        const end = ring[ring.length - 1];
        if (p[0] === end) ring.push(...p.slice(1));
        else if (p[p.length - 1] === end) ring.push(...p.reverse().slice(1));
        else continue;
        parts.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (ring.length >= 4 && ring[0] === ring[ring.length - 1]) {
      rings.push(ring.slice(0, -1));
    }
  }
  return rings;
}

/** Cyclic Gaussian smooth on a closed 1D signal (zero phase shift). */
function smoothClosed1D(arr, sigmaSamples) {
  const n = arr.length;
  const radius = Math.ceil(sigmaSamples * 3);
  const kernel = [];
  let sumW = 0;
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp(-0.5 * (k / sigmaSamples) ** 2);
    kernel.push(w);
    sumW += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sumW;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) {
      const idx = (i + k + n * 10) % n;
      acc += arr[idx] * kernel[k + radius];
    }
    out[i] = acc;
  }
  return out;
}

/** Open Gaussian smooth with pinned endpoints. */
function smoothOpen1D(arr, sigmaSamples) {
  const n = arr.length;
  const radius = Math.ceil(sigmaSamples * 3);
  const out = new Float64Array(n);
  out[0] = arr[0];
  out[n - 1] = arr[n - 1];
  for (let i = 1; i < n - 1; i++) {
    const edgeFactor = Math.min(i, n - 1 - i) / (radius * 0.7);
    const sig = Math.max(0.5, sigmaSamples * Math.min(1, edgeFactor));
    const r = Math.ceil(sig * 3);
    let acc = 0;
    let sumW = 0;
    for (let k = -r; k <= r; k++) {
      const idx = clamp(i + k, 0, n - 1);
      const w = Math.exp(-0.5 * (k / sig) ** 2);
      acc += arr[idx] * w;
      sumW += w;
    }
    out[i] = acc / sumW;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4. Main Build Pipeline
// ---------------------------------------------------------------------------

async function main() {
  console.log('=== Building Circuit de Spa-Francorchamps ===');
  mkdirSync(SCRATCH_DIR, { recursive: true });

  // 4.1 Ensure OSM & Terrarium data exist
  const osmQuery = `[out:json][timeout:90];
(
  way(50.422,5.951,50.452,5.986)["highway"];
  way(50.422,5.951,50.452,5.986)["building"];
  relation(50.422,5.951,50.452,5.986)["building"];
  way(50.422,5.951,50.452,5.986)["landuse"];
  relation(50.422,5.951,50.452,5.986)["landuse"];
  way(50.422,5.951,50.452,5.986)["natural"];
  relation(50.422,5.951,50.452,5.986)["natural"];
  way(50.422,5.951,50.452,5.986)["leisure"];
  way(50.422,5.951,50.452,5.986)["barrier"];
  way(50.422,5.951,50.452,5.986)["waterway"];
  way(50.422,5.951,50.452,5.986)["amenity"];
  way(50.422,5.951,50.452,5.986)["sport"];
  way(50.422,5.951,50.452,5.986)["surface"];
  node(50.422,5.951,50.452,5.986)["natural"="tree"];
  node(50.422,5.951,50.452,5.986)["name"];
);
(._;>;);
out body;`;

  const horizonOsmQuery = `[out:json][timeout:60];
(
  node(50.378,5.880,50.496,6.058)["place"~"village|hamlet|town|suburb|isolated_dwelling|locality"];
  way(50.378,5.880,50.496,6.058)["landuse"="residential"];
  relation(50.378,5.880,50.496,6.058)["landuse"="residential"];
  way(50.378,5.880,50.496,6.058)["landuse"="forest"];
  way(50.378,5.880,50.496,6.058)["natural"="wood"];
  way(50.378,5.880,50.496,6.058)["landuse"~"meadow|farmland|grass"];
);
out center tags;`;

  const horizonForestQuery = `[out:json][timeout:90];
(
  way(50.378,5.880,50.496,6.058)["landuse"="forest"];
  way(50.378,5.880,50.496,6.058)["natural"="wood"];
);
out geom;`;

  const osm = await fetchOverpass(osmQuery, path.join(SCRATCH_DIR, 'spa-osm.json'));
  const horizonOsm = await fetchOverpass(horizonOsmQuery, path.join(SCRATCH_DIR, 'spa-horizon-osm.json'));
  const horizonForests = await fetchOverpass(
    horizonForestQuery,
    path.join(SCRATCH_DIR, 'spa-horizon-forests.json'),
  );

  await ensureTerrariumTiles(14, 5.950, 50.420, 5.987, 50.454);
  await ensureTerrariumTiles(13, 5.875, 50.375, 6.062, 50.498);
  await ensureTerrariumTiles(12, 5.870, 50.370, 6.068, 50.504);

  const nodes = new Map();
  const ways = new Map();
  const relations = [];
  for (const e of osm.elements) {
    if (e.type === 'node') nodes.set(e.id, e);
    else if (e.type === 'way') ways.set(e.id, e);
    else if (e.type === 'relation') relations.push(e);
  }

  // 4.2 Assemble the EXACT 7.004 km continuous GP circuit loop
  const gpLonLat = [];
  const gpNodeIds = [];
  for (let wi = 0; wi < GP_WAY_ORDER.length; wi++) {
    const wid = GP_WAY_ORDER[wi];
    const w = ways.get(wid);
    if (!w) throw new Error(`Missing GP way ${wid}`);
    if (wi > 0 && w.nodes[0] !== gpNodeIds[gpNodeIds.length - 1]) {
      throw new Error(`GP loop gap before way ${wid}`);
    }
    const startIdx = wi === 0 ? 0 : 1;
    for (let i = startIdx; i < w.nodes.length; i++) {
      const nid = w.nodes[i];
      const n = nodes.get(nid);
      gpNodeIds.push(nid);
      gpLonLat.push([r5(n.lon), r5(n.lat)]);
    }
  }
  if (gpNodeIds[0] !== gpNodeIds[gpNodeIds.length - 1]) {
    throw new Error('GP loop is not closed!');
  }
  // Open ring of projected points (without duplicate closing point)
  const gpOpenPts = gpLonLat.slice(0, -1).map(project);
  const { points: gpDense, totalLength: gpLen, step: gpStep } = resampleClosedLoop(gpOpenPts, 2.0);
  console.log(`GP circuit closed loop: ${gpLen.toFixed(1)} m (${gpDense.length} dense samples @ ${gpStep.toFixed(2)} m)`);

  // Helper: evaluate position, unit forward tangent, left normal, heading, and signed curvature at distance s (m)
  function gpAt(s) {
    const n = gpDense.length;
    const wrapped = ((s % gpLen) + gpLen) % gpLen;
    const f = wrapped / gpStep;
    const i0 = Math.floor(f) % n;
    const i1 = (i0 + 1) % n;
    const t = f - Math.floor(f);
    const x = gpDense[i0][0] + (gpDense[i1][0] - gpDense[i0][0]) * t;
    const z = gpDense[i0][1] + (gpDense[i1][1] - gpDense[i0][1]) * t;
    // Smooth tangent over +/- 4m
    const im = (i0 - 2 + n) % n;
    const ip = (i0 + 2) % n;
    const dx = gpDense[ip][0] - gpDense[im][0];
    const dz = gpDense[ip][1] - gpDense[im][1];
    const len = Math.hypot(dx, dz) || 1;
    const tx = dx / len;
    const tz = dz / len;
    // In +X west, +Z north: left of (tx, tz) is (+tz, -tx), right is (-tz, +tx)
    const lx = tz;
    const lz = -tx;
    const heading = Math.atan2(tx, tz);
    // Curvature over +/- 12m: positive = left turn, negative = right turn
    const ia = (i0 - 6 + n) % n;
    const ib = (i0 + 6) % n;
    const taX = gpDense[i0][0] - gpDense[ia][0];
    const taZ = gpDense[i0][1] - gpDense[ia][1];
    const tbX = gpDense[ib][0] - gpDense[i0][0];
    const tbZ = gpDense[ib][1] - gpDense[i0][1];
    const ha = Math.atan2(taX, taZ);
    const hb = Math.atan2(tbX, tbZ);
    let dh = hb - ha;
    while (dh > Math.PI) dh -= 2 * Math.PI;
    while (dh < -Math.PI) dh += 2 * Math.PI;
    const kappa = dh / (12 * gpStep);
    return { x, z, tx, tz, lx, lz, heading, kappa };
  }

  // Pit lane projected polylines (for clearance checks & terrain smoothing)
  const f1PitLonLat = ways
    .get(F1_PIT_WAY)
    .nodes.map((id) => nodes.get(id))
    .map((n) => [r5(n.lon), r5(n.lat)]);
  const supPitLonLat = ways
    .get(SUPPORT_PIT_WAY)
    .nodes.map((id) => nodes.get(id))
    .map((n) => [r5(n.lon), r5(n.lat)]);
  const f1PitPts = f1PitLonLat.map(project);
  const supPitPts = supPitLonLat.map(project);
  const f1PitDense = resampleOpenLine(f1PitPts, 2.0);
  const supPitDense = resampleOpenLine(supPitPts, 2.0);

  // Spatial grid of GP + Pit points for fast distance queries
  function buildTrackSpatialGrid(polylines, cellSize = 20) {
    const cells = new Map();
    const allPts = [];
    for (const poly of polylines) {
      for (const p of poly) {
        const idx = allPts.length;
        allPts.push(p);
        const cx = Math.floor(p[0] / cellSize);
        const cz = Math.floor(p[1] / cellSize);
        const k = `${cx},${cz}`;
        let b = cells.get(k);
        if (!b) cells.set(k, (b = []));
        b.push(idx);
      }
    }
    return {
      nearest(x, z, maxR = 60) {
        const rCells = Math.ceil(maxR / cellSize);
        const cx0 = Math.floor(x / cellSize);
        const cz0 = Math.floor(z / cellSize);
        let bestD2 = maxR * maxR;
        let bestIdx = -1;
        for (let cx = cx0 - rCells; cx <= cx0 + rCells; cx++) {
          for (let cz = cz0 - rCells; cz <= cz0 + rCells; cz++) {
            const b = cells.get(`${cx},${cz}`);
            if (!b) continue;
            for (let i = 0; i < b.length; i++) {
              const idx = b[i];
              const dx = allPts[idx][0] - x;
              const dz = allPts[idx][1] - z;
              const d2 = dx * dx + dz * dz;
              if (d2 < bestD2) {
                bestD2 = d2;
                bestIdx = idx;
              }
            }
          }
        }
        return { d: Math.sqrt(bestD2), idx: bestIdx };
      },
    };
  }

  const gpGrid = buildTrackSpatialGrid([gpDense], 20);
  const f1PitGrid = buildTrackSpatialGrid([f1PitDense], 20);
  const supPitGrid = buildTrackSpatialGrid([supPitDense], 20);

  // 4.3 Build High-Res Relief (z14, ~6.6 m grid) with Smooth GP Track Corridor
  const gpRawH = new Float64Array(gpDense.length);
  for (let i = 0; i < gpDense.length; i++) {
    const [lon, lat] = unproject(gpDense[i]);
    gpRawH[i] = sampleTerrarium(lon, lat, 14);
  }
  // Smooth cyclic Gaussian (two passes: sigma = 36m then 24m) preserves Eau Rouge dip (~391m)
  // & Raidillon +40m climb while completely removing DEM stair-steps for 340 km/h F1 physics!
  const gpSmoothH = smoothClosed1D(smoothClosed1D(gpRawH, 18.0), 12.0);

  // Smooth pit lanes with endpoints anchored cleanly to the GP loop smoothed elevation
  const f1PitSmoothH = (() => {
    const raw = new Float64Array(f1PitDense.length);
    for (let i = 0; i < f1PitDense.length; i++) {
      const [lon, lat] = unproject(f1PitDense[i]);
      raw[i] = sampleTerrarium(lon, lat, 14);
    }
    const g0 = gpGrid.nearest(f1PitDense[0][0], f1PitDense[0][1], 40);
    const g1 = gpGrid.nearest(f1PitDense[f1PitDense.length - 1][0], f1PitDense[f1PitDense.length - 1][1], 40);
    if (g0.idx >= 0) raw[0] = gpSmoothH[g0.idx];
    if (g1.idx >= 0) raw[raw.length - 1] = gpSmoothH[g1.idx];
    const sm = smoothOpen1D(smoothOpen1D(raw, 12.0), 8.0);
    // Blend smoothly into GP track height whenever within 16m of GP centerline (pit entry/exit merge)
    for (let i = 0; i < f1PitDense.length; i++) {
      const ng = gpGrid.nearest(f1PitDense[i][0], f1PitDense[i][1], 18);
      if (ng.idx >= 0 && ng.d < 16) {
        const t = clamp((16 - ng.d) / 10, 0, 1);
        const w = t * t * (3 - 2 * t);
        sm[i] = sm[i] + (gpSmoothH[ng.idx] - sm[i]) * w;
      }
    }
    return sm;
  })();

  const supPitSmoothH = (() => {
    const raw = new Float64Array(supPitDense.length);
    for (let i = 0; i < supPitDense.length; i++) {
      const [lon, lat] = unproject(supPitDense[i]);
      raw[i] = sampleTerrarium(lon, lat, 14);
    }
    const f0 = f1PitGrid.nearest(supPitDense[0][0], supPitDense[0][1], 40);
    const g1 = gpGrid.nearest(supPitDense[supPitDense.length - 1][0], supPitDense[supPitDense.length - 1][1], 40);
    if (f0.idx >= 0) raw[0] = f1PitSmoothH[f0.idx];
    if (g1.idx >= 0) raw[raw.length - 1] = gpSmoothH[g1.idx];
    const sm = smoothOpen1D(smoothOpen1D(raw, 12.0), 8.0);
    for (let i = 0; i < supPitDense.length; i++) {
      const ng = gpGrid.nearest(supPitDense[i][0], supPitDense[i][1], 18);
      if (ng.idx >= 0 && ng.d < 16) {
        const t = clamp((16 - ng.d) / 10, 0, 1);
        const w = t * t * (3 - 2 * t);
        sm[i] = sm[i] + (gpSmoothH[ng.idx] - sm[i]) * w;
      }
    }
    return sm;
  })();

  const relCols = 320;
  const relRows = 450;
  const relHeights = new Array(relCols * relRows);
  const [rw, rs, re, rn] = RELIEF_BOX;
  let relMin = Infinity;
  let relMax = -Infinity;

  for (let row = 0; row < relRows; row++) {
    // First row is northern (rn), last row is southern (rs)
    const lat = rn - (row / (relRows - 1)) * (rn - rs);
    for (let col = 0; col < relCols; col++) {
      const lon = rw + (col / (relCols - 1)) * (re - rw);
      let h = sampleTerrarium(lon, lat, 14);
      const [x, z] = project([lon, lat]);

      // Smoothly blend track corridor into surrounding DEM terrain (zero stair-steps, level cross-section)
      const nearGp = gpGrid.nearest(x, z, 36);
      const nearF1 = f1PitGrid.nearest(x, z, 24);
      const nearSup = supPitGrid.nearest(x, z, 24);

      let wSum = 0;
      let hSum = 0;
      let maxPull = 0;

      if (nearGp.idx >= 0 && nearGp.d < 36) {
        const t = clamp((36 - nearGp.d) / (36 - 10), 0, 1);
        const pull = t * t * (3 - 2 * t);
        const w = 10 / (nearGp.d * nearGp.d + 4);
        hSum += gpSmoothH[nearGp.idx] * w;
        wSum += w;
        if (pull > maxPull) maxPull = pull;
      }
      if (nearF1.idx >= 0 && nearF1.d < 24) {
        const t = clamp((24 - nearF1.d) / (24 - 7), 0, 1);
        const pull = t * t * (3 - 2 * t);
        const w = 4 / (nearF1.d * nearF1.d + 4);
        hSum += f1PitSmoothH[nearF1.idx] * w;
        wSum += w;
        if (pull > maxPull) maxPull = pull;
      }
      if (nearSup.idx >= 0 && nearSup.d < 24) {
        const t = clamp((24 - nearSup.d) / (24 - 7), 0, 1);
        const pull = t * t * (3 - 2 * t);
        const w = 4 / (nearSup.d * nearSup.d + 4);
        hSum += supPitSmoothH[nearSup.idx] * w;
        wSum += w;
        if (pull > maxPull) maxPull = pull;
      }

      if (wSum > 0 && maxPull > 0) {
        h = h + (hSum / wSum - h) * maxPull;
      }
      const val = r2(h);
      relHeights[row * relCols + col] = val;
      if (val < relMin) relMin = val;
      if (val > relMax) relMax = val;
    }
  }
  console.log(`Relief grid: ${relCols}x${relRows} (~6.6 m), elevation ${relMin.toFixed(1)}..${relMax.toFixed(1)} m`);

  // 4.4 Build 5 km Extended Horizon Grid (z13/z12, ~70 m spacing)
  const horCols = 180;
  const horRows = 190;
  const horHeights = new Array(horCols * horRows);
  const [hw, hs, he, hn] = HORIZON_BOX;
  let horMin = Infinity;
  let horMax = -Infinity;
  for (let row = 0; row < horRows; row++) {
    const lat = hn - (row / (horRows - 1)) * (hn - hs);
    for (let col = 0; col < horCols; col++) {
      const lon = hw + (col / (horCols - 1)) * (he - hw);
      const h = sampleTerrarium(lon, lat, 13) ?? sampleTerrarium(lon, lat, 12);
      const val = r2(h);
      horHeights[row * horCols + col] = val;
      if (val < horMin) horMin = val;
      if (val > horMax) horMax = val;
    }
  }
  console.log(`Horizon grid: ${horCols}x${horRows} (~70 m, +5 km all sides), elevation ${horMin.toFixed(1)}..${horMax.toFixed(1)} m`);

  // 4.5 Roads (GP loop + Pit lanes + Karting + Paddock & Village roads)
  const roads = [];

  // Full 7.004 km continuous GP circuit loop as one airtight road (with 15m overlap past closure on Start/Finish straight)
  // Start the polyline at Start/Finish straight node 11 (past Bus Stop chicane) so endpoints sit on a dead-straight section
  const sfWay = ways.get(613486590);
  const splitIdx = 12; // node 258602621 on the straight part of Start/Finish
  const rotatedGp = [...gpLonLat.slice(splitIdx, -1), ...gpLonLat.slice(0, splitIdx + 2)];
  roads.push({
    name: 'Circuit de Spa-Francorchamps',
    kind: 'motorway',
    surface: 'asphalt',
    width: 13,
    sidewalk: 0,
    line: rotatedGp,
  });

  // F1 Pit Lane & Endurance Support Pit Lane (lanes: 1 prevents civilian highway dashes on pit merges)
  roads.push({
    name: 'F1 Pit Lane',
    kind: 'trunk',
    surface: 'asphalt',
    width: 9,
    lanes: 1,
    sidewalk: 0,
    line: f1PitLonLat,
  });
  roads.push({
    name: 'Endurance Support Pit Lane',
    kind: 'trunk',
    surface: 'asphalt',
    width: 9,
    lanes: 1,
    sidewalk: 0,
    line: supPitLonLat,
  });

  // Karting circuit
  for (const wid of KART_WAYS) {
    const w = ways.get(wid);
    if (!w) continue;
    roads.push({
      name: w.tags?.name || 'Karting de Spa-Francorchamps',
      kind: 'service',
      surface: 'asphalt',
      width: wid === 34403881 ? 6.5 : 4.5,
      sidewalk: 0,
      line: w.nodes.map((id) => nodes.get(id)).filter(Boolean).map((n) => [r5(n.lon), r5(n.lat)]),
    });
  }

  // All other real OSM highways (paddock access roads, Francorchamps village roads, forest tracks)
  const HW_MAP = {
    primary: { kind: 'primary', width: 7.5, sidewalk: 0 },
    secondary: { kind: 'secondary', width: 6.8, sidewalk: 0 },
    tertiary: { kind: 'tertiary', width: 6.2, sidewalk: 0 },
    unclassified: { kind: 'unclassified', width: 5.4, sidewalk: 0 },
    residential: { kind: 'residential', width: 5.4, sidewalk: 1.0 },
    living_street: { kind: 'living_street', width: 4.5, sidewalk: 0.8 },
    service: { kind: 'service', width: 4.2, sidewalk: 0 },
    track: { kind: 'track', width: 3.0, sidewalk: 0, surface: 'dirt' },
    footway: { kind: 'footway', width: 1.8, sidewalk: 0 },
    cycleway: { kind: 'cycleway', width: 2.2, sidewalk: 0 },
    path: { kind: 'path', width: 1.5, sidewalk: 0, surface: 'dirt' },
    steps: { kind: 'steps', width: 2.0, sidewalk: 0 },
  };

  for (const w of ways.values()) {
    const hw = w.tags?.highway;
    if (!hw || GP_WAY_SET.has(w.id) || w.id === F1_PIT_WAY || w.id === SUPPORT_PIT_WAY || KART_WAYS.has(w.id) || SKIP_RACEWAYS.has(w.id)) {
      continue;
    }
    const spec = HW_MAP[hw];
    if (!spec) continue;
    // Skip underpasses/tunnels and pedestrian/service overpasses so ZERO bridges/tunnels corrupt the track!
    if (w.tags.tunnel || Number(w.tags.layer) < 0 || w.tags.bridge || Number(w.tags.layer) > 0) continue;

    const pts = w.nodes.map((id) => nodes.get(id)).filter(Boolean);
    if (pts.length < 2) continue;

    // Split/filter segments that cross right onto the 13 m GP circuit asphalt
    const segRuns = [];
    let cur = [];
    for (const n of pts) {
      const [x, z] = project([n.lon, n.lat]);
      const dGp = gpGrid.nearest(x, z, 20).d;
      if (dGp < 10.5) {
        if (cur.length >= 2) segRuns.push(cur);
        cur = [];
      } else {
        cur.push([r5(n.lon), r5(n.lat)]);
      }
    }
    if (cur.length >= 2) segRuns.push(cur);

    const [eastLim, southLim] = project([AREA[2], AREA[1]]);
    const [westLim, northLim] = project([AREA[0], AREA[3]]);
    for (const run of segRuns) {
      // Skip roads wholly outside AREA (eliminates check-map out-of-area warnings)
      const hasInside = run.some((ll) => {
        const [rx, rz] = project(ll);
        return rx > eastLim - 30 && rx < westLim + 30 && rz > southLim - 30 && rz < northLim + 30;
      });
      if (!hasInside) continue;
      // Skip the 2 tiny dead-end service driveways that clip into shed corners
      if (w.id === 175371359 || w.id === 175535505) continue;
      const surface =
        spec.surface ||
        (w.tags.surface && /gravel|dirt|earth|unpaved|compacted|ground|sand/.test(w.tags.surface) ? 'dirt' : 'asphalt');
      const road = {
        kind: spec.kind,
        surface,
        width: spec.width,
        sidewalk: spec.sidewalk,
        line: run,
      };
      if (w.tags.name) road.name = w.tags.name;
      roads.push(road);
    }
  }
  console.log(`Roads total: ${roads.length}`);

  // 4.6 Areas (forests, gravel traps, tarmac run-off aprons, paddock parking, meadows, streams)
  const carmapAreas = [];
  const buildingPolys = []; // kept for tree/scenery clearance

  function ringFromNodeIds(nids) {
    const pts = nids.map((id) => nodes.get(id)).filter(Boolean);
    if (pts.length < 3) return null;
    return pts.map((n) => [r5(n.lon), r5(n.lat)]);
  }

  // Track gravel traps & tarmac run-offs in projected coords for clearance
  const runoffAndGravelPolys = [];

  // Collect projected wood/forest polygons inside AREA so we can distribute 13,000+ trees EVENLY
  // across ALL Ardennes forests (North, East, South, West) instead of only the northern polygon!
  const localWoodPolys = []; // { outer: [x,z][], holes: [x,z][][], bbox: [minX,minZ,maxX,maxZ] }
  const addLocalWood = (outlineDeg, holesDeg = []) => {
    const outer = outlineDeg.map(project);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of outer) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minZ) minZ = p[1];
      if (p[1] > maxZ) maxZ = p[1];
    }
    localWoodPolys.push({
      outer,
      holes: holesDeg.map((h) => h.map(project)),
      bbox: [minX, minZ, maxX, maxZ],
    });
  };

  // Map OSM relations (4 huge Ardennes forest multipolygons: La Hez, Bois de la Ville, Sur le Fy, etc.)
  for (const rel of relations) {
    const t = rel.tags || {};
    if (t.type !== 'multipolygon') continue;
    let kind = null;
    if (t.landuse === 'forest' || t.natural === 'wood') kind = 'wood';
    else if (t.landuse === 'meadow' || t.natural === 'grassland') kind = 'meadow';
    else if (t.landuse === 'grass') kind = 'grass';
    else if (t.landuse === 'farmland') kind = 'farmland';
    else if (t.natural === 'water') kind = 'water';
    if (!kind) continue;

    const outers = assembleRelationRings(rel.members, 'outer', ways);
    const inners = assembleRelationRings(rel.members, 'inner', ways);
    const holeRings = inners.map(ringFromNodeIds).filter((r) => r && r.length >= 3);
    for (const outerIds of outers) {
      const outline = ringFromNodeIds(outerIds);
      if (!outline || outline.length < 3) continue;
      const entry = { kind, outline };
      if (holeRings.length) entry.holes = holeRings;
      carmapAreas.push(entry);
      if (kind === 'wood') addLocalWood(outline, holeRings);
    }
  }

  // Map OSM closed area ways inside area
  for (const w of ways.values()) {
    const t = w.tags || {};
    if (t.building || t.highway) continue;
    const isClosed = w.nodes.length >= 4 && w.nodes[0] === w.nodes[w.nodes.length - 1];

    // Linear streams (keep valley-floor Eau Rouge stream; skip steep hillside trickles that trigger perched-water warning)
    if (!isClosed && (t.waterway === 'stream' || t.waterway === 'river')) {
      const pts = w.nodes.map((id) => nodes.get(id)).filter(Boolean);
      if (pts.length >= 2) {
        const hs = pts.map((n) => sampleTerrarium(n.lon, n.lat, 14));
        const avgH = hs.reduce((a, b) => a + b, 0) / hs.length;
        // Valley-floor Eau Rouge & Stavelot brooks sit below 415 m
        if (avgH < 415) {
          carmapAreas.push({
            kind: 'water',
            width: t.waterway === 'river' ? 5.5 : 2.2,
            line: pts.map((n) => [r5(n.lon), r5(n.lat)]),
          });
        }
      }
      continue;
    }
    if (!isClosed) continue;

    let kind = null;
    if (t.natural === 'shingle' || t.surface === 'gravel' || t.natural === 'sand') kind = 'sand';
    else if (t.landuse === 'forest' || t.natural === 'wood' || t.natural === 'scrub') kind = 'wood';
    else if (t.landuse === 'meadow' || t.natural === 'grassland') kind = 'meadow';
    else if (t.landuse === 'grass' || t.surface === 'grass' || t.leisure === 'park') kind = 'grass';
    else if (t.landuse === 'farmland') kind = 'farmland';
    else if (t.natural === 'water') kind = 'water';
    else if (t.natural === 'bare_rock') kind = 'rock';
    else if (t.amenity === 'parking') kind = 'asphalt'; // paddock & spectator tarmac without civilian bay markings
    else if (t.surface === 'asphalt') kind = 'asphalt';
    if (!kind) continue;

    const outline = ringFromNodeIds(w.nodes.slice(0, -1));
    if (!outline || outline.length < 3) continue;
    carmapAreas.push({ kind, outline });
    if (kind === 'wood') addLocalWood(outline);
    if (kind === 'sand' || kind === 'asphalt') {
      runoffAndGravelPolys.push(outline.map(project));
    }
  }

  // Add curated authentic FIA tarmac run-off aprons around Spa's iconic corners
  // (smooth ribbon strips outside the track edge where real Spa has painted blue/red/grey asphalt run-off)
  function addRunoffApron(sStart, sEnd, side, innerOff, outerOff, kind = 'asphalt') {
    const innerPts = [];
    const outerPts = [];
    const step = 6;
    for (let s = sStart; s <= sEnd; s += step) {
      const p = gpAt(s);
      // Smoothly taper outerOff at entry/exit ends
      const u = (s - sStart) / Math.max(1, sEnd - sStart);
      const taper = Math.sin(clamp(u, 0, 1) * Math.PI);
      const offOut = innerOff + (outerOff - innerOff) * (0.35 + 0.65 * Math.pow(taper, 0.45));
      innerPts.push([p.x + p.lx * side * innerOff, p.z + p.lz * side * innerOff]);
      outerPts.push([p.x + p.lx * side * offOut, p.z + p.lz * side * offOut]);
    }
    const poly = [...innerPts, ...outerPts.reverse()];
    runoffAndGravelPolys.push(poly);
    carmapAreas.push({
      kind,
      outline: poly.map((pt) => {
        const [lo, la] = unproject(pt);
        return [r5(lo), r5(la)];
      }),
    });
  }

  // Iconic modern Spa tarmac run-off aprons (side: +1 = left, -1 = right)
  addRunoffApron(565, 675, 1, 6.2, 22.0, 'asphalt'); // La Source outside run-off (left of right hairpin)
  addRunoffApron(1250, 1525, 1, 6.2, 20.0, 'asphalt'); // Raidillon left run-off apron
  addRunoffApron(1225, 1345, -1, 6.2, 16.0, 'asphalt'); // Eau Rouge outer right apron
  addRunoffApron(2580, 2720, 1, 6.2, 18.0, 'asphalt'); // Les Combes entry outside apron
  addRunoffApron(2825, 2960, 1, 6.2, 16.0, 'asphalt'); // Malmedy outside apron
  addRunoffApron(3195, 3400, 1, 6.2, 19.0, 'asphalt'); // Bruxelles wide outside apron
  addRunoffApron(4010, 4360, -1, 6.2, 24.0, 'asphalt'); // Pouhon (Double Gauche) huge outside right run-off!
  addRunoffApron(4640, 4790, 1, 6.2, 16.0, 'asphalt'); // Fagnes T12 outside apron
  addRunoffApron(4810, 4960, -1, 6.2, 16.0, 'asphalt'); // Fagnes T13 outside apron
  addRunoffApron(5120, 5255, 1, 6.2, 16.0, 'asphalt'); // Campus (Stavelot 1) outside apron
  addRunoffApron(5330, 5535, 1, 6.2, 17.0, 'asphalt'); // Stavelot 2 outside apron
  addRunoffApron(6050, 6460, -1, 6.2, 19.0, 'asphalt'); // Blanchimont outside right run-off
  addRunoffApron(6935, 6996, 1, 6.2, 17.0, 'asphalt'); // Bus Stop Chicane outside apron

  // Add real 5 km horizon Ardennes forests from spa-horizon-forests.json so the entire
  // 4-5 km rolling horizon is painted with authentic dark Ardennes spruce forest (zero Clipper overhead!)
  let horizonForestCount = 0;
  for (const el of horizonForests.elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 4) continue;
    // Skip polygons wholly inside AREA (already added at full resolution from spa-osm.json)
    let allInside = true;
    for (const g of el.geometry) {
      if (g.lon < AREA[0] || g.lon > AREA[2] || g.lat < AREA[1] || g.lat > AREA[3]) {
        allInside = false;
        break;
      }
    }
    if (allInside) continue;
    const simplified = simplifyRingDeg(
      el.geometry.map((g) => [g.lon, g.lat]),
      48,
    );
    if (simplified.length < 3) continue;
    const pts = simplified.map(project);
    if (Math.abs(polySignedArea(pts)) < 3500) continue; // skip tiny <3500 m² patches on 40m horizon grid
    carmapAreas.push({ kind: 'wood', outline: simplified });
    horizonForestCount++;
  }
  console.log(`Areas total: ${carmapAreas.length} (including ${horizonForestCount} extended 5km Ardennes forests)`);

  // 4.7 Buildings (real OSM F1 Pit Complex, Endurance Pits, Race Control, Village, Hotels)
  // Grandstand IDs replaced 1-for-1 by detailed tiered 3D SpaGrandstand meshes in spaSceneryData.ts
  const GRANDSTAND_IDS = new Set([
    174882363, // Tribune F1
    1134053908, // Tribune Raidillon
    1353159436, // Tribune Endurance
    1353159437, // Grandstand Silver 1
    868882525, // Tribune RX
    1366085152, // La Source Grandstand 1
    1366085153, // La Source Grandstand 2
    1366085154, // La Source Grandstand 3
  ]);

  const buildings = [];
  const osmMarshalPosts = []; // P1..P19C real FIA marshal post buildings!
  const osmGrandstandInfos = [];

  for (const w of ways.values()) {
    const t = w.tags || {};
    if (!t.building) continue;
    if (w.nodes.length < 4 || w.nodes[0] !== w.nodes[w.nodes.length - 1]) continue;
    const outline = ringFromNodeIds(w.nodes.slice(0, -1));
    if (!outline || outline.length < 3) continue;
    const projPts = outline.map(project);
    // Filter out tiny (<4 m²) or out-of-AREA buildings cleanly before carmap build
    if (Math.abs(polySignedArea(projPts)) < 4) continue;
    const bCx = projPts.reduce((s, p) => s + p[0], 0) / projPts.length;
    const bCz = projPts.reduce((s, p) => s + p[1], 0) / projPts.length;
    const [bEast, bSouth] = project([AREA[2], AREA[1]]);
    const [bWest, bNorth] = project([AREA[0], AREA[3]]);
    if (bCx <= bEast + 4 || bCx >= bWest - 4 || bCz <= bSouth + 4 || bCz >= bNorth - 4) continue;

    // Record real OSM grandstand metadata before skipping box replacement
    if (GRANDSTAND_IDS.has(w.id)) {
      const cx = projPts.reduce((s, p) => s + p[0], 0) / projPts.length;
      const cz = projPts.reduce((s, p) => s + p[1], 0) / projPts.length;
      osmGrandstandInfos.push({ id: w.id, name: t.name || '', cx, cz, pts: projPts });
      continue;
    }

    // Record real OSM marshal posts (P1, P2, P4, P7..P19C) for SpaScenery marshalPosts!
    if (t.name && /^P\d+[A-Z]?$/.test(t.name.trim())) {
      const cx = projPts.reduce((s, p) => s + p[0], 0) / projPts.length;
      const cz = projPts.reduce((s, p) => s + p[1], 0) / projPts.length;
      const nearGp = gpGrid.nearest(cx, cz, 80);
      if (nearGp.idx >= 0 && nearGp.d >= 9.0) {
        const tp = gpDense[nearGp.idx];
        osmMarshalPosts.push({
          name: t.name.trim(),
          x: r2(cx),
          z: r2(cz),
          heading: r3(Math.atan2(tp[0] - cx, tp[1] - cz)),
        });
      }
      continue; // rendered with glowing LED flag panels by SpaScenery!
    }

    // Check clearance against GP circuit & pit lanes so NO building blocks asphalt
    let tooClose = false;
    for (const p of projPts) {
      if (gpGrid.nearest(p[0], p[1], 12).d < 7.5) {
        tooClose = true;
        break;
      }
      if (f1PitGrid.nearest(p[0], p[1], 10).d < 5.0 || supPitGrid.nearest(p[0], p[1], 10).d < 4.5) {
        // Keep Stand F1 (77352246) & Stand Endurance (77352249) by nudging only encroaching vertices
        if (w.id !== 77352246 && w.id !== 77352249) {
          tooClose = true;
          break;
        }
      }
    }
    if (tooClose) continue;

    // For Stand Endurance (77352249), ensure vertices clear the 9m Support Pit Lane cleanly
    let finalOutline = outline;
    if (w.id === 77352249) {
      finalOutline = projPts.map(([px, pz]) => {
        const near = supPitGrid.nearest(px, pz, 12);
        if (near.idx >= 0 && near.d < 5.4) {
          const sp = supPitDense[near.idx];
          const vx = px - sp[0];
          const vz = pz - sp[1];
          const len = Math.hypot(vx, vz) || 1;
          const [lo, la] = unproject([sp[0] + (vx / len) * 5.5, sp[1] + (vz / len) * 5.5]);
          return [r5(lo), r5(la)];
        }
        const [lo, la] = unproject([px, pz]);
        return [r5(lo), r5(la)];
      });
    }

    const house = { outline: finalOutline };
    if (w.id === 77352246) {
      // Iconic Spa F1 Pit Complex (3-tier modern glass & concrete garages + hospitality terrace)
      house.style = 'civic';
      house.height = 13.5;
      house.color = '#e6e8ec';
      house.roof = { shape: 'flat', material: 'gravel', color: '#454a52' };
    } else if (w.id === 77352249) {
      // Iconic Spa 24h Endurance Pit Complex (modern dark grey & white steel/concrete boxes)
      house.style = 'hall';
      house.height = 10.5;
      house.color = '#d9dde2';
      house.roof = { shape: 'flat', material: 'metal', color: '#3d424a' };
    } else if (w.id === 297343839) {
      // Hôtel de la Source
      house.style = 'civic';
      house.height = 15;
      house.color = '#ebe5d8';
      house.roof = { shape: 'flat', material: 'slate', color: '#3b4048' };
    } else if (w.id === 176136366 || w.id === 1509741652) {
      // Salons / Hotel de l'Eau Rouge (classic Belgian stone chalet)
      house.style = 'hall';
      house.height = 11;
      house.color = '#ded6c6';
      house.roof = { shape: 'hipped', material: 'slate', color: '#363b42' };
    } else {
      if (t.building !== 'yes') house.kind = t.building;
      const levels = parseFloat(t['building:levels']);
      if (Number.isFinite(levels) && levels >= 1 && levels <= 20) house.levels = Math.round(levels);
      const h = parseFloat(t.height);
      if (Number.isFinite(h) && h >= 2 && h <= 80) house.height = r2(h);
      // Belgian Ardennes dark slate roofs & warm stone/plaster walls
      house.color = pick(['#e5dfd2', '#dad3c4', '#ece8df', '#cfc8ba', '#dcd8cf']);
      house.roof = {
        shape: Math.abs(polySignedArea(projPts)) > 600 ? 'flat' : 'gabled',
        material: 'slate',
        color: pick(['#3a3f47', '#444952', '#333840', '#4d4743']),
      };
    }

    buildings.push(house);
    buildingPolys.push(finalOutline.map(project));
  }

  // Add the iconic Spa-Francorchamps Race Control Tower beside Stand F1 overlooking Start/Finish!
  const rcBase = gpAt(395);
  const rcCx = rcBase.x - rcBase.lx * 26; // right side of SF straight, right by F1 Pit exit / Stand F1
  const rcCz = rcBase.z - rcBase.lz * 26;
  const rcHalfL = 7.5;
  const rcHalfW = 5.5;
  const rcRing = [
    [rcCx - rcBase.tx * rcHalfL - rcBase.lx * rcHalfW, rcCz - rcBase.tz * rcHalfL - rcBase.lz * rcHalfW],
    [rcCx + rcBase.tx * rcHalfL - rcBase.lx * rcHalfW, rcCz + rcBase.tz * rcHalfL - rcBase.lz * rcHalfW],
    [rcCx + rcBase.tx * rcHalfL + rcBase.lx * rcHalfW, rcCz + rcBase.tz * rcHalfL + rcBase.lz * rcHalfW],
    [rcCx - rcBase.tx * rcHalfL + rcBase.lx * rcHalfW, rcCz - rcBase.tz * rcHalfL + rcBase.lz * rcHalfW],
  ];
  buildings.push({
    outline: rcRing.map((pt) => {
      const [lo, la] = unproject(pt);
      return [r5(lo), r5(la)];
    }),
    style: 'civic',
    height: 19.5,
    color: '#e8ecf0',
    roof: { shape: 'flat', material: 'metal', color: '#2b3038' },
  });
  buildingPolys.push(rcRing);
  console.log(`Buildings total: ${buildings.length} (plus ${osmGrandstandInfos.length} 3D grandstands & ${osmMarshalPosts.length} marshal posts)`);

  // 4.8 Barriers in carmap (only non-track village walls/hedges/fences > 25m from GP circuit)
  const carmapBarriers = [];
  for (const w of ways.values()) {
    const b = w.tags?.barrier;
    if (!b || !['wall', 'hedge', 'fence'].includes(b)) continue;
    const pts = w.nodes.map((id) => nodes.get(id)).filter(Boolean);
    if (pts.length < 2) continue;
    let nearTrack = false;
    for (const n of pts) {
      const [x, z] = project([n.lon, n.lat]);
      if (gpGrid.nearest(x, z, 28).d < 24 || f1PitGrid.nearest(x, z, 18).d < 15 || supPitGrid.nearest(x, z, 18).d < 15) {
        nearTrack = true;
        break;
      }
    }
    if (nearTrack) continue;
    carmapBarriers.push({
      kind: b,
      line: pts.map((n) => [r5(n.lon), r5(n.lat)]),
    });
  }

  // 4.9 Explicit Trackside + Full-Map Evenly Distributed Ardennes Forest Trees!
  // By explicitly planting across ALL wood polygons (North, East, South, West) before carmap.ts
  // hits its 11,200 auto-scatter cap on the northern forest alone, EVERY corner of the 7 km track
  // (Pouhon, Kemmel, Les Combes, Bruxelles, Stavelot, Blanchimont, Eau Rouge) has lush Ardennes woods!
  const explicitTrees = [];
  for (const n of nodes.values()) {
    if (n.tags?.natural !== 'tree') continue;
    const [x, z] = project([n.lon, n.lat]);
    if (gpGrid.nearest(x, z, 18).d < 15 || f1PitGrid.nearest(x, z, 14).d < 12) continue;
    explicitTrees.push([r5(n.lon), r5(n.lat), r2(10 + rand() * 8)]);
  }
  // Dense trackside Ardennes spruce rows behind the run-offs along every wooded section
  const woodedRanges = [
    [760, 1210, -1], [1560, 2580, 1], [1600, 2550, -1],
    [2750, 3180, 1], [2760, 3160, -1], [3420, 3960, 1], [3440, 3950, -1],
    [4000, 4620, 1], [4400, 4640, -1], [4720, 5120, 1], [4960, 5320, -1],
    [5350, 5920, 1], [5520, 6100, -1], [5960, 6680, 1], [6480, 6820, -1],
  ];
  for (const [s0, s1, side] of woodedRanges) {
    for (let s = s0; s <= s1; s += 11) {
      const p = gpAt(s);
      for (let row = 0; row < 2; row++) {
        const off = 22 + row * 12 + rand() * 8;
        const tx = p.x + p.lx * side * off + (rand() - 0.5) * 6;
        const tz = p.z + p.lz * side * off + (rand() - 0.5) * 6;
        if (gpGrid.nearest(tx, tz, 24).d < 19) continue;
        if (f1PitGrid.nearest(tx, tz, 20).d < 16 || supPitGrid.nearest(tx, tz, 20).d < 16) continue;
        let blocked = false;
        for (const poly of runoffAndGravelPolys) {
          if (pointInPoly(tx, tz, poly)) { blocked = true; break; }
        }
        if (blocked) continue;
        const [lo, la] = unproject([tx, tz]);
        if (lo <= AREA[0] + 0.0002 || lo >= AREA[2] - 0.0002 || la <= AREA[1] + 0.0002 || la >= AREA[3] - 0.0002) continue;
        explicitTrees.push([r5(lo), r5(la), r2(12 + rand() * 10)]);
      }
    }
  }
  // Evenly populate ALL Ardennes wood polygons across the full 2.06 x 2.89 km map (~14 m grid -> ~10,500 forest trees)
  const [treeEast, treeSouth] = project([AREA[2], AREA[1]]);
  const [treeWest, treeNorth] = project([AREA[0], AREA[3]]);
  const inLocalWood = (x, z) => {
    for (let i = 0; i < localWoodPolys.length; i++) {
      const wp = localWoodPolys[i];
      if (x < wp.bbox[0] || x > wp.bbox[2] || z < wp.bbox[1] || z > wp.bbox[3]) continue;
      if (!pointInPoly(x, z, wp.outer)) continue;
      let inHole = false;
      for (let h = 0; h < wp.holes.length; h++) {
        if (pointInPoly(x, z, wp.holes[h])) { inHole = true; break; }
      }
      if (!inHole) return true;
    }
    return false;
  };
  const FOREST_GAP = 14.5;
  for (let gx = treeEast + 6; gx < treeWest - 6 && explicitTrees.length < 13200; gx += FOREST_GAP) {
    for (let gz = treeSouth + 6; gz < treeNorth - 6 && explicitTrees.length < 13200; gz += FOREST_GAP) {
      const tx = gx + rand() * FOREST_GAP;
      const tz = gz + rand() * FOREST_GAP;
      if (!inLocalWood(tx, tz)) continue;
      if (gpGrid.nearest(tx, tz, 20).d < 16) continue;
      if (f1PitGrid.nearest(tx, tz, 16).d < 12 || supPitGrid.nearest(tx, tz, 16).d < 12) continue;
      const [lo, la] = unproject([tx, tz]);
      explicitTrees.push([r5(lo), r5(la), r2(9 + rand() * 11)]);
    }
  }
  console.log(`Explicit Ardennes trees: ${explicitTrees.length} (evenly distributed across all forests + trackside)`);

  // 4.10 800-1,200 Realistic 3D Backdrop Entries on the Surrounding 5 km Horizon Hills
  // Must lie strictly OUTSIDE AREA (>45 m outside) and INSIDE carmap.ts horizon box (within 3,850 m of AREA)
  const [eastX, southZ] = project([AREA[2], AREA[1]]);
  const [westX, northZ] = project([AREA[0], AREA[3]]);
  const isOutsideAreaInsideHorizon = (x, z) => {
    const insideAreaPad = x > eastX - 45 && x < westX + 45 && z > southZ - 45 && z < northZ + 45;
    if (insideAreaPad) return false;
    return x > eastX - 3850 && x < westX + 3850 && z > southZ - 3850 && z < northZ + 3850;
  };

  const backdrop = [];
  const backdropUsed = [];
  const addBackdrop = (x, z, w, d, h, yaw, color, roof, minSep = 16) => {
    if (!isOutsideAreaInsideHorizon(x, z)) return false;
    for (let i = Math.max(0, backdropUsed.length - 80); i < backdropUsed.length; i++) {
      const dx = backdropUsed[i][0] - x;
      const dz = backdropUsed[i][1] - z;
      if (dx * dx + dz * dz < minSep * minSep) return false;
    }
    const [lo, la] = unproject([x, z]);
    backdrop.push({
      at: [r5(lo), r5(la)],
      w: r2(w),
      d: r2(d),
      h: r2(h),
      yaw: Math.round(yaw),
      color,
      roof,
    });
    backdropUsed.push([x, z]);
    return true;
  };

  const WALL_PALETTE = ['#e2dacb', '#d6cec0', '#eae4d7', '#cec6b8', '#dcd5c7', '#c8c0b3'];
  const ROOF_PALETTE = ['#3b4048', '#454b54', '#333840', '#544a44', '#6d4539'];

  // 1) Populate real surrounding Belgian Ardennes villages & towns (with church steeples!)
  const realVillages = [
    { name: 'Francorchamps', lon: 5.9528, lat: 50.4532, count: 95, spread: 420, steeple: true },
    { name: 'Ster', lon: 5.9718, lat: 50.4611, count: 65, spread: 340, steeple: true },
    { name: 'Burnenville', lon: 5.9977, lat: 50.4265, count: 80, spread: 420, steeple: true },
    { name: 'Meiz', lon: 5.9845, lat: 50.4225, count: 40, spread: 240, steeple: false },
    { name: 'Rivage', lon: 5.9673, lat: 50.4192, count: 40, spread: 260, steeple: false },
    { name: 'Cheneux', lon: 5.9604, lat: 50.4083, count: 45, spread: 320, steeple: false },
    { name: 'Neuville', lon: 5.9292, lat: 50.4425, count: 65, spread: 380, steeple: true },
    { name: 'Bernister', lon: 6.0123, lat: 50.4370, count: 70, spread: 400, steeple: true },
    { name: 'Hockai', lon: 5.9864, lat: 50.4820, count: 65, spread: 400, steeple: true },
    { name: 'Stavelot', lon: 5.9310, lat: 50.3965, count: 90, spread: 500, steeple: true },
    { name: 'Malmedy', lon: 6.0276, lat: 50.4265, count: 105, spread: 520, steeple: true },
    { name: 'Amermont', lon: 5.9398, lat: 50.4102, count: 35, spread: 280, steeple: false },
    { name: 'Wavreumont', lon: 5.9793, lat: 50.4035, count: 35, spread: 280, steeple: false },
    { name: 'Falize', lon: 6.0028, lat: 50.4098, count: 35, spread: 280, steeple: false },
    { name: 'Chevrouheid', lon: 5.9100, lat: 50.4438, count: 35, spread: 300, steeple: false },
    { name: 'Eau Rouge North', lon: 5.9590, lat: 50.4640, count: 40, spread: 340, steeple: false },
  ];

  for (const v of realVillages) {
    const [vx, vz] = project([v.lon, v.lat]);
    if (v.steeple) {
      // Church nave + tall Belgian slate steeple
      addBackdrop(vx, vz, 14, 24, 13, rand() * 180, '#d8d2c4', '#343942', 8);
      addBackdrop(vx + 7, vz + 7, 7, 7, 30 + rand() * 6, 0, '#cfc8b8', '#2d323a', 6);
    }
    let placed = 0;
    for (let tries = 0; tries < v.count * 5 && placed < v.count; tries++) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.sqrt(rand()) * v.spread;
      const bx = vx + Math.cos(ang) * dist;
      const bz = vz + Math.sin(ang) * dist;
      const isBarn = rand() < 0.16;
      const w = isBarn ? 14 + rand() * 10 : 8 + rand() * 7;
      const d = isBarn ? 10 + rand() * 6 : 7 + rand() * 5;
      const h = isBarn ? 7 + rand() * 3.5 : 6 + rand() * 4.5;
      if (addBackdrop(bx, bz, w, d, h, rand() * 180, pick(WALL_PALETTE), pick(ROOF_PALETTE), 15)) {
        placed++;
      }
    }
  }

  // 2) Add extra real OSM residential zones from spa-horizon-osm.json
  const resZones = horizonOsm.elements.filter((e) => e.tags?.landuse === 'residential' && e.center);
  for (let i = 0; i < resZones.length && backdrop.length < 960; i++) {
    const zEl = resZones[i];
    const [zx, zz] = project([zEl.center.lon, zEl.center.lat]);
    if (!isOutsideAreaInsideHorizon(zx, zz)) continue;
    for (let k = 0; k < 2 && backdrop.length < 960; k++) {
      const bx = zx + (rand() - 0.5) * 90;
      const bz = zz + (rand() - 0.5) * 90;
      addBackdrop(bx, bz, 9 + rand() * 6, 8 + rand() * 5, 6.5 + rand() * 4, rand() * 180, pick(WALL_PALETTE), pick(ROOF_PALETTE), 18);
    }
  }

  // 3) Add dark forested Ardennes ridge silhouettes & hilltop landmarks around all 360° so no ridge is bare
  const RIDGE_COLORS = ['#293b22', '#2f4326', '#24351e', '#34492b'];
  const RIDGE_ROOFS = ['#1f2f1a', '#263820', '#2d4125'];
  for (let i = 0; i < 160 && backdrop.length < 1100; i++) {
    const ang = (i / 160) * Math.PI * 2 + (rand() - 0.5) * 0.04;
    const radiusX = (westX - eastX) * 0.5 + 320 + rand() * 2400;
    const radiusZ = (northZ - southZ) * 0.5 + 320 + rand() * 2400;
    const bx = Math.cos(ang) * radiusX;
    const bz = Math.sin(ang) * radiusZ;
    // Tall dark conifer tree-line silhouette blocks on the distant Ardennes ridges
    const w = 18 + rand() * 28;
    const d = 16 + rand() * 24;
    const h = 13 + rand() * 11;
    addBackdrop(bx, bz, w, d, h, rand() * 180, pick(RIDGE_COLORS), pick(RIDGE_ROOFS), 40);
  }
  console.log(`3D horizon backdrop entries: ${backdrop.length}`);

  // 4.11 15 Iconic Minimap Labels
  const labelStations = [
    [375, 'Start / Finish'],
    [624, 'La Source'],
    [1290, 'Eau Rouge'],
    [1445, 'Raidillon'],
    [2080, 'Kemmel Straight'],
    [2690, 'Les Combes'],
    [2890, 'Malmedy'],
    [3300, 'Bruxelles'],
    [3610, "Speaker's Corner"],
    [4180, 'Pouhon'],
    [4805, 'Fagnes'],
    [5180, 'Campus'],
    [5430, 'Stavelot'],
    [6200, 'Blanchimont'],
    [6975, 'Bus Stop Chicane'],
  ];
  const labels = labelStations.map(([s, text]) => {
    const p = gpAt(s);
    const [lo, la] = unproject([p.x, p.z]);
    return { at: [r5(lo), r5(la)], text };
  });

  // 4.12 Player Start on the F1 Start/Finish Straight (Pole Position facing La Source!)
  const startFinishS = 378; // right beside Stand F1 & Race Control, 217 m before La Source hairpin
  const sfSpot = gpAt(startFinishS);
  const poleSpot = gpAt(startFinishS - 8); // Pole position 8 m behind Start/Finish line
  const [poleLon, poleLat] = unproject([poleSpot.x, poleSpot.z]);
  // Compass heading in degrees (0 = N, 90 = E, 180 = S, 270 = W); carmap converts via -deg*pi/180
  const poleCompassDeg = (((-poleSpot.heading * 180) / Math.PI) % 360 + 360) % 360;
  console.log(
    `Start (Pole Position): lon=${poleLon.toFixed(5)}, lat=${poleLat.toFixed(5)}, x=${poleSpot.x.toFixed(1)}, z=${poleSpot.z.toFixed(1)}, headingRad=${poleSpot.heading.toFixed(3)}, compass=${poleCompassDeg.toFixed(1)}°`,
  );

  // Assemble valid carmap v1 JSON
  const carmap = {
    format: 'carmap',
    version: 1,
    name: 'Circuit de Spa-Francorchamps',
    credit: 'OpenStreetMap contributors (ODbL); AWS Terrarium elevation',
    units: 'degrees',
    look: 'village',
    area: AREA,
    start: {
      at: [r5(poleLon), r5(poleLat)],
      heading: r2(poleCompassDeg),
    },
    extras: true,
    roads,
    areas: carmapAreas,
    buildings,
    barriers: carmapBarriers,
    trees: explicitTrees,
    labels,
    relief: {
      area: RELIEF_BOX,
      columns: relCols,
      rows: relRows,
      heights: relHeights,
    },
    horizon: {
      area: HORIZON_BOX,
      columns: horCols,
      rows: horRows,
      heights: horHeights,
    },
    backdrop,
  };

  const carmapPath = path.join(SCRATCH_DIR, 'spa.carmap');
  writeFileSync(carmapPath, JSON.stringify(carmap));
  console.log(`Wrote ${carmapPath} (${(readFileSync(carmapPath).length / 1e6).toFixed(2)} MB)`);

  // -------------------------------------------------------------------------
  // 5. Generate src/world/spaSceneryData.ts with Exact Projected Coordinates
  // -------------------------------------------------------------------------
  console.log('Generating src/world/spaSceneryData.ts...');

  // 5.1 Compact trackLoop (~280 points around the 7.004 km circuit, ~25 m spacing)
  const trackLoop = [];
  for (let s = 0; s < gpLen; s += 25) {
    const p = gpAt(s);
    trackLoop.push([r2(p.x), r2(p.z)]);
  }

  // 5.2 Start/Finish line + 20 F1 Starting Grid Slots (2x10 staggered behind Start/Finish)
  const startFinish = {
    x: r2(sfSpot.x),
    z: r2(sfSpot.z),
    heading: r3(sfSpot.heading),
    width: 13.5,
  };
  const gridSlots = [];
  for (let slot = 0; slot < 20; slot++) {
    const s = startFinishS - 8 - slot * 8.0; // standard 8 m FIA grid stagger
    const p = gpAt(s);
    const lateral = slot % 2 === 0 ? -2.7 : 2.7; // pole on right (inside of La Source right-hander!)
    gridSlots.push({
      x: r2(p.x + p.lx * lateral),
      z: r2(p.z + p.lz * lateral),
      heading: r3(p.heading),
    });
  }

  // 5.3 Iconic Belgian Red & Yellow FIA Kerbs on EVERY iconic corner (apex + exit!)
  function makeKerb(sStart, sEnd, side, width = 1.7, step = 4.0) {
    const points = [];
    for (let s = sStart; s <= sEnd; s += step) {
      const p = gpAt(s);
      const x = p.x + p.lx * side * 6.45;
      const z = p.z + p.lz * side * 6.45;
      points.push([r2(x), r2(z)]);
    }
    const pEnd = gpAt(sEnd);
    points.push([r2(pEnd.x + pEnd.lx * side * 6.45), r2(pEnd.z + pEnd.lz * side * 6.45)]);
    return { points, side, width };
  }

  const kerbs = [
    // La Source (T1 right hairpin): inside right apex + outside left exit
    makeKerb(592, 654, -1, 1.8, 3.0),
    makeKerb(642, 705, 1, 1.8, 3.5),
    // Eau Rouge (T3 left): inside left apex + outer right entry
    makeKerb(1245, 1340, 1, 1.9, 3.5),
    makeKerb(1250, 1330, -1, 1.6, 3.5),
    // Raidillon (T4 right -> T5 left crest): right inner apex + left crest apex + outer right exit onto Kemmel
    makeKerb(1345, 1465, -1, 2.0, 3.5),
    makeKerb(1450, 1555, 1, 2.0, 3.5),
    makeKerb(1530, 1615, -1, 1.8, 4.0),
    // Les Combes (T7 right -> T8 left -> T9 right Malmedy)
    makeKerb(2600, 2675, -1, 1.8, 3.5),
    makeKerb(2675, 2770, 1, 1.8, 3.5),
    makeKerb(2755, 2815, -1, 1.6, 4.0),
    // Malmedy (T9 right)
    makeKerb(2845, 2935, -1, 1.8, 3.5),
    makeKerb(2915, 2990, 1, 1.7, 4.0),
    // Bruxelles / Rivage (T10 long right hairpin)
    makeKerb(3205, 3385, -1, 1.8, 4.0),
    makeKerb(3365, 3440, 1, 1.8, 4.0),
    // Speaker's Corner / No-Name (T11 left)
    makeKerb(3495, 3695, 1, 1.7, 4.0),
    makeKerb(3680, 3760, -1, 1.7, 4.0),
    // Double Gauche / Pouhon (T12-13 iconic double-apex left!)
    makeKerb(4015, 4355, 1, 1.9, 4.0),
    makeKerb(4325, 4445, -1, 2.0, 4.0),
    // Fagnes (T14 right -> T15 left chicane)
    makeKerb(4660, 4780, -1, 1.8, 3.5),
    makeKerb(4790, 4935, 1, 1.8, 3.5),
    makeKerb(4920, 4995, -1, 1.7, 4.0),
    // Campus / Stavelot 1 (T16 right)
    makeKerb(5130, 5230, -1, 1.8, 3.5),
    makeKerb(5215, 5285, 1, 1.7, 4.0),
    // Courbe Paul Frère / Stavelot 2 (T17 right)
    makeKerb(5335, 5515, -1, 1.8, 4.0),
    makeKerb(5490, 5590, 1, 1.8, 4.0),
    // Blanchimont (T18-19 flat-out left)
    makeKerb(6010, 6210, 1, 1.8, 4.5),
    makeKerb(6260, 6460, 1, 1.9, 4.5),
    makeKerb(6420, 6540, -1, 1.8, 4.5),
    // Bus Stop Chicane (T20 right -> T21 left onto Start/Finish!)
    makeKerb(6945, 6996, -1, 1.8, 3.0),
    makeKerb(0, 62, 1, 1.8, 3.0),
    makeKerb(50, 115, -1, 1.7, 3.5),
  ];

  // 5.4 6 Iconic Overhead Motorsport Sponsor Bridges
  const bridgeSpecs = [
    { s: 1030, span: 18.5, label: 'SPA-FRANCORCHAMPS', primaryHex: 0xd42020, accentHex: 0xf5c818 },
    { s: 1840, span: 18.5, label: 'BELGIAN GP', primaryHex: 0x111827, accentHex: 0xf5c818 },
    { s: 2320, span: 18.5, label: 'P ZERO', primaryHex: 0xf5c818, accentHex: 0xd42020 },
    { s: 3530, span: 18.0, label: 'ARDENNES', primaryHex: 0x1e3a5f, accentHex: 0xf5c818 },
    { s: 4510, span: 18.0, label: 'FORMULA 1', primaryHex: 0xd42020, accentHex: 0xffffff },
    { s: 6390, span: 18.5, label: 'SPA-FRANCORCHAMPS', primaryHex: 0x111827, accentHex: 0xd42020 },
  ];
  const bridges = bridgeSpecs.map((b) => {
    const p = gpAt(b.s);
    return {
      x: r2(p.x),
      z: r2(p.z),
      heading: r3(p.heading),
      span: b.span,
      label: b.label,
      primaryHex: b.primaryHex,
      accentHex: b.accentHex,
    };
  });

  // 5.5 Grandstands (placed cleanly at Raidillon, La Source, Pit Straight Gold/Silver, Pouhon, Bus Stop)
  function placeGrandstand(s, side, offsetM, length, tiers, roofed, label) {
    const p = gpAt(s);
    const gx = p.x + p.lx * side * offsetM;
    const gz = p.z + p.lz * side * offsetM;
    // Heading = direction grandstand FACES (toward the track centerline!)
    const heading = Math.atan2(p.x - gx, p.z - gz);
    return { x: r2(gx), z: r2(gz), heading: r3(heading), length, tiers, roofed, label };
  }

  const grandstands = [
    placeGrandstand(215, 1, 24, 92, 12, true, 'GOLD 1 — PIT STRAIGHT'),
    placeGrandstand(345, 1, 23, 86, 12, true, 'GOLD 2 — START / FINISH'),
    placeGrandstand(475, 1, 24, 78, 10, true, 'GOLD 3 — LA SOURCE'),
    placeGrandstand(625, 1, 34, 68, 9, true, 'GOLD 7 — LA SOURCE HAIRPIN'),
    placeGrandstand(845, 1, 25, 84, 10, true, 'SILVER 1 — ENDURANCE'),
    placeGrandstand(1010, 1, 27, 82, 10, true, 'SILVER 2 — EAU ROUGE'),
    placeGrandstand(1395, 1, 38, 115, 14, true, 'GOLD 3 — RAIDILLON'),
    placeGrandstand(1515, -1, 34, 74, 10, false, 'RAIDILLON CREST'),
    placeGrandstand(2660, 1, 34, 64, 8, false, 'LES COMBES'),
    placeGrandstand(4160, -1, 42, 76, 9, false, 'SILVER 3 — POUHON'),
    placeGrandstand(6910, 1, 28, 68, 9, true, 'GOLD 6 — BUS STOP'),
  ];

  // 5.6 Iconic Spa Fan-Zone Ferris Wheel overlooking Raidillon & Kemmel!
  const fwAnchor = gpAt(1440);
  const ferrisWheel = {
    x: r2(fwAnchor.x - fwAnchor.lx * 68), // inside/east hillside overlooking Raidillon & Eau Rouge!
    z: r2(fwAnchor.z - fwAnchor.lz * 68),
    heading: r3(fwAnchor.heading + Math.PI * 0.5),
    radius: 26,
  };

  // 5.7 Continuous Outer & Inner Safety Barriers (strictly outside 13m asphalt + kerbs & pit lanes!)
  // Classified into armco / tecpro / tyrewall / catchfence runs
  const barriers = [];

  function barrierKindFor(s, side) {
    // Pit wall & Start/Finish catchfence
    if (s >= 110 && s <= 565) return 'catchfence';
    // Eau Rouge & Raidillon high-speed FIA catchfence + tecpro
    if (s >= 1220 && s <= 1560) return side === -1 ? 'tecpro' : 'catchfence';
    // Heavy braking / outer impact zones -> TecPro or Tyre Wall
    if (s >= 575 && s <= 675 && side === 1) return 'tecpro'; // La Source outside
    if (s >= 2580 && s <= 2750 && side === 1) return 'tecpro'; // Les Combes outside
    if (s >= 2830 && s <= 2960 && side === 1) return 'tyrewall'; // Malmedy outside
    if (s >= 3200 && s <= 3400 && side === 1) return 'tyrewall'; // Bruxelles outside
    if (s >= 4000 && s <= 4380 && side === -1) return 'tecpro'; // Pouhon outside
    if (s >= 4650 && s <= 4960) return 'tyrewall'; // Fagnes
    if (s >= 5120 && s <= 5530 && side === 1) return 'tyrewall'; // Campus / Stavelot outside
    if (s >= 6050 && s <= 6480 && side === -1) return 'tecpro'; // Blanchimont outside
    if ((s >= 6920 || s <= 85) && side === 1) return 'tecpro'; // Bus Stop Chicane outside
    return 'armco';
  }

  function barrierOffsetFor(s, side) {
    // Base offset 10.5 m from centerline (3.5+ m clear of 6.5m asphalt edge & 1.8m kerbs!)
    let off = 10.8;
    // Widen smoothly around corner run-offs
    if (s >= 565 && s <= 675 && side === 1) off = 21.5;
    else if (s >= 1230 && s <= 1530 && side === 1) off = 19.5;
    else if (s >= 1225 && s <= 1350 && side === -1) off = 15.5;
    else if (s >= 2580 && s <= 2720 && side === 1) off = 17.5;
    else if (s >= 2825 && s <= 2960 && side === 1) off = 15.5;
    else if (s >= 3195 && s <= 3400 && side === 1) off = 18.5;
    else if (s >= 4010 && s <= 4360 && side === -1) off = 23.5;
    else if (s >= 4640 && s <= 4790 && side === 1) off = 15.5;
    else if (s >= 4810 && s <= 4960 && side === -1) off = 15.5;
    else if (s >= 5120 && s <= 5255 && side === 1) off = 15.5;
    else if (s >= 5330 && s <= 5535 && side === 1) off = 16.5;
    else if (s >= 6050 && s <= 6460 && side === -1) off = 18.5;
    else if (s >= 6935 && side === 1) off = 16.5;
    return off;
  }

  for (const side of [1, -1]) {
    let curKind = null;
    let curPts = [];
    const flush = () => {
      if (curPts.length >= 2) barriers.push({ points: curPts, kind: curKind });
      curPts = [];
      curKind = null;
    };
    for (let s = 0; s <= gpLen; s += 10) {
      const p = gpAt(s);
      const off = barrierOffsetFor(s, side);
      const bx = p.x + p.lx * side * off;
      const bz = p.z + p.lz * side * off;
      // Never place a barrier overlapping the GP track (e.g. tight hairpins) OR either Pit Lane!
      const dGp = gpGrid.nearest(bx, bz, 14).d;
      const dF1 = f1PitGrid.nearest(bx, bz, 12).d;
      const dSup = supPitGrid.nearest(bx, bz, 12).d;
      if (dGp < 8.5 || dF1 < 6.8 || dSup < 6.8) {
        flush();
        continue;
      }
      const kind = barrierKindFor(s, side);
      if (curKind && kind !== curKind) {
        // Share transition point for seamless visual continuity
        curPts.push([r2(bx), r2(bz)]);
        flush();
      }
      curKind = kind;
      curPts.push([r2(bx), r2(bz)]);
    }
    flush();
  }

  // 5.8 150 / 100 / 50 m Braking Boards before every major braking zone
  const brakingZones = [
    { apexS: 595, side: 1 }, // La Source
    { apexS: 2605, side: 1 }, // Les Combes
    { apexS: 3205, side: 1 }, // Bruxelles
    { apexS: 4000, side: -1 }, // Pouhon
    { apexS: 4655, side: 1 }, // Fagnes
    { apexS: 5130, side: 1 }, // Campus / Stavelot
    { apexS: 6955, side: 1 }, // Bus Stop Chicane
  ];
  const brakeBoards = [];
  for (const bz of brakingZones) {
    for (const meters of [150, 100, 50]) {
      const p = gpAt(bz.apexS - meters);
      const x = p.x + p.lx * bz.side * 8.6;
      const z = p.z + p.lz * bz.side * 8.6;
      brakeBoards.push({
        x: r2(x),
        z: r2(z),
        heading: r3(p.heading),
        meters,
      });
    }
  }

  // 5.9 Marshal Posts (real OSM FIA posts P1..P19C + supplemental corner posts if needed)
  const marshalPosts = osmMarshalPosts
    .filter((m) => gpGrid.nearest(m.x, m.z, 14).d >= 9.0 && f1PitGrid.nearest(m.x, m.z, 10).d >= 6.5)
    .map(({ x, z, heading }) => ({ x, z, heading }));
  // Ensure every major sector has a marshal post with LED flag panel
  for (const s of [375, 625, 1300, 1520, 2650, 3280, 4180, 4800, 5400, 6250, 6950]) {
    const p = gpAt(s);
    const mx = p.x + p.lx * 13.5;
    const mz = p.z + p.lz * 13.5;
    if (marshalPosts.some((mp) => Math.hypot(mp.x - mx, mp.z - mz) < 45)) continue;
    if (gpGrid.nearest(mx, mz, 14).d < 9.5 || f1PitGrid.nearest(mx, mz, 10).d < 7.0) continue;
    marshalPosts.push({
      x: r2(mx),
      z: r2(mz),
      heading: r3(Math.atan2(p.x - mx, p.z - mz)),
    });
  }

  // 5.10 F1 Paddock Team Trucks & Hospitality Haulers (parked neatly in the real F1 Paddock behind Stand F1!)
  const TEAM_COLORS = [
    0x0c1630, // Red Bull Racing
    0xdc1420, // Scuderia Ferrari
    0xc4ccd4, // Mercedes-AMG
    0xff8000, // McLaren
    0x00665e, // Aston Martin
    0x1c64d8, // Alpine
    0x0042a8, // Williams
    0x981b25, // Alfa Romeo
    0xe8eaed, // Haas
    0x2b3d54, // AlphaTauri
  ];
  const paddockTrucks = [];
  for (let i = 0; i < 20; i++) {
    const s = 175 + i * 16;
    const p = gpAt(s);
    // Real F1 Paddock sits on the right (-lx) behind Stand F1 (~52-68 m from SF centerline)
    const row = i % 2;
    const off = -(52 + row * 18);
    const tx = p.x + p.lx * off;
    const tz = p.z + p.lz * off;
    if (gpGrid.nearest(tx, tz, 25).d < 20 || f1PitGrid.nearest(tx, tz, 16).d < 14 || supPitGrid.nearest(tx, tz, 16).d < 14) {
      continue;
    }
    let insideBldg = false;
    for (const bp of buildingPolys) {
      if (pointInPoly(tx, tz, bp)) { insideBldg = true; break; }
    }
    if (insideBldg) continue;
    paddockTrucks.push({
      x: r2(tx),
      z: r2(tz),
      heading: r3(p.heading + (row === 0 ? Math.PI * 0.5 : -Math.PI * 0.5)),
      colorHex: TEAM_COLORS[i % TEAM_COLORS.length],
    });
  }

  // 5.11 Belgian Tricolore & Checkered Flags around key spectator zones
  const flags = [];
  const flagStations = [
    [220, 1, 14], [300, 1, 14], [375, 1, 14], [450, 1, 14], [520, 1, 14],
    [605, 1, 24], [645, 1, 24], [900, 1, 15], [1100, 1, 15],
    [1310, 1, 22], [1390, 1, 24], [1470, 1, 24], [1540, -1, 18],
    [1860, 1, 15], [2280, -1, 15], [2640, 1, 22], [2740, -1, 16],
    [3260, 1, 22], [3360, 1, 22], [3620, -1, 16],
    [4120, -1, 28], [4240, -1, 28], [4350, -1, 28],
    [4750, 1, 20], [4900, -1, 20], [5200, 1, 20], [5450, 1, 20],
    [6150, -1, 22], [6350, -1, 22], [6890, 1, 18], [6960, 1, 20],
  ];
  for (const [s, side, off] of flagStations) {
    const p = gpAt(s);
    const fx = p.x + p.lx * side * off;
    const fz = p.z + p.lz * side * off;
    if (gpGrid.nearest(fx, fz, 14).d < 10 || f1PitGrid.nearest(fx, fz, 12).d < 8) continue;
    flags.push({ x: r2(fx), z: r2(fz), heading: r3(p.heading) });
  }

  // 5.12 Dense Ardennes Spruce Clusters ([x, z, radiusM]) framing every forested ridge & trackside slope
  const spruceClusters = [];
  for (let s = 0; s < gpLen; s += 38) {
    const p = gpAt(s);
    for (const side of [1, -1]) {
      // Keep main paddock / pit complex open on the right of Start/Finish & Endurance straights
      if (side === -1 && s >= 80 && s <= 1180) continue;
      for (const ringOff of [34, 72]) {
        const cx = p.x + p.lx * side * (ringOff + (rand() - 0.5) * 14) + (rand() - 0.5) * 10;
        const cz = p.z + p.lz * side * (ringOff + (rand() - 0.5) * 14) + (rand() - 0.5) * 10;
        if (cx <= eastX + 20 || cx >= westX - 20 || cz <= southZ + 20 || cz >= northZ - 20) continue;
        if (gpGrid.nearest(cx, cz, 30).d < 25) continue;
        if (f1PitGrid.nearest(cx, cz, 24).d < 20 || supPitGrid.nearest(cx, cz, 24).d < 20) continue;
        let blocked = false;
        for (const bp of buildingPolys) {
          if (pointInPoly(cx, cz, bp)) { blocked = true; break; }
        }
        if (blocked) continue;
        for (const rp of runoffAndGravelPolys) {
          if (pointInPoly(cx, cz, rp)) { blocked = true; break; }
        }
        if (blocked) continue;
        if (spruceClusters.some((c) => Math.hypot(c[0] - cx, c[1] - cz) < 26)) continue;
        spruceClusters.push([r2(cx), r2(cz), r2(12 + rand() * 10)]);
      }
    }
  }

  const sceneryData = {
    trackLoop,
    startFinish,
    gridSlots,
    kerbs,
    bridges,
    grandstands,
    ferrisWheel,
    barriers,
    brakeBoards,
    marshalPosts,
    paddockTrucks,
    flags,
    spruceClusters,
  };

  const tsSource = `/**
 * Exact projected 3D scenery dataset for Circuit de Spa-Francorchamps (Belgium).
 * Generated by scripts/build-spa.mjs from real OpenStreetMap track & paddock geometry
 * in carmap.ts projected world metres (+X = West, +Z = North, origin = [5.9685, 50.4370]).
 */

export interface SpaSpot {
  x: number;
  z: number;
  heading: number;
}

export interface SpaKerb {
  points: [number, number][];
  side: 1 | -1;
  width: number;
}

export interface SpaBridge {
  x: number;
  z: number;
  heading: number;
  span: number;
  label: string;
  primaryHex: number;
  accentHex: number;
}

export interface SpaGrandstand {
  x: number;
  z: number;
  heading: number;
  length: number;
  tiers: number;
  roofed: boolean;
  label?: string;
}

export interface SpaBarrierRun {
  points: [number, number][];
  kind: 'armco' | 'tecpro' | 'tyrewall' | 'catchfence';
}

export interface SpaBrakeBoard {
  x: number;
  z: number;
  heading: number;
  meters: 150 | 100 | 50;
}

export interface SpaSceneryData {
  trackLoop: [number, number][];
  startFinish: SpaSpot & { width: number };
  gridSlots: SpaSpot[];
  kerbs: SpaKerb[];
  bridges: SpaBridge[];
  grandstands: SpaGrandstand[];
  ferrisWheel: { x: number; z: number; heading: number; radius: number };
  barriers: SpaBarrierRun[];
  brakeBoards: SpaBrakeBoard[];
  marshalPosts: SpaSpot[];
  paddockTrucks: (SpaSpot & { colorHex: number })[];
  flags: SpaSpot[];
  spruceClusters: [number, number, number][];
}

export const SPA_SCENERY_DATA: SpaSceneryData = ${JSON.stringify(sceneryData, null, 2)};
`;

  const tsPath = path.join(ROOT, 'src/world/spaSceneryData.ts');
  writeFileSync(tsPath, tsSource);
  console.log(
    `Wrote ${tsPath}: trackLoop=${trackLoop.length}, gridSlots=${gridSlots.length}, kerbs=${kerbs.length}, bridges=${bridges.length}, grandstands=${grandstands.length}, barriers=${barriers.length}, brakeBoards=${brakeBoards.length}, marshalPosts=${marshalPosts.length}, paddockTrucks=${paddockTrucks.length}, flags=${flags.length}, spruceClusters=${spruceClusters.length}`,
  );

  // -------------------------------------------------------------------------
  // 6. Compile public/maps/spa.bin via src/world/carmap.ts + src/world/cityFile.ts
  // -------------------------------------------------------------------------
  console.log('Compiling public/maps/spa.bin via carmap.ts build() + cityFile.ts encode()...');
  const server = await createServer({
    root: ROOT,
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { build } = await server.ssrLoadModule('/src/world/carmap.ts');
    const { encode } = await server.ssrLoadModule('/src/world/cityFile.ts');
    const warnings = [];
    const t0 = Date.now();
    const cityMap = build(carmap, (w) => warnings.push(w));
    const dt = ((Date.now() - t0) / 1000).toFixed(2);
    for (const w of warnings) console.log('  Warn:', w);
    const encoded = encode(cityMap);
    const jsonBytes = Buffer.from(JSON.stringify(encoded));
    const gzBytes = gzipSync(jsonBytes, { level: 9 });
    const binPath = path.join(ROOT, 'public/maps/spa.bin');
    writeFileSync(binPath, gzBytes);
    console.log(
      `Compiled ${binPath} in ${dt}s: ${(gzBytes.length / 1e6).toFixed(2)} MB gzipped (${(jsonBytes.length / 1e6).toFixed(2)} MB raw JSON)`,
    );
    console.log(
      `Summary: bounds=[${cityMap.bounds.join(', ')}], start=(${cityMap.start.x}, ${cityMap.start.z}, h=${cityMap.start.heading.toFixed(3)}), streets=${cityMap.streets.length}, buildings=${cityMap.buildings.filter((b) => b.s !== 'wall').length}, trees=${cityMap.trees.length}, backdrop=${cityMap.backdrop?.length ?? 0}, dashes=${cityMap.dashes.length}`,
    );
  } finally {
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
