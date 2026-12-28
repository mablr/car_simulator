/**
 * Build the complete 11.2 km WRC Rally de Portugal — SS Fafe stage:
 *   - Reads cached OSM & Terrarium elevation tiles from SCRATCH_DIR (or fetches them if absent)
 *   - Traces the full real-world connected 11.2 km WRC SS Fafe stage:
 *     Vila Pouca Start -> Salto da Pedreira -> Confurco -> Varzea Cova / Lameirinha
 *     -> Pedra Sentada / Salto de Fafe -> Alto do Malhadouro Finish
 *   - Writes scratch/portugal/portugal.carmap (valid carmap v1 JSON)
 *   - Compiles public/maps/portugal.bin via src/world/carmap.ts + src/world/cityFile.ts
 *   - Exports compact src/world/fafeSceneryData.ts (< 40 KB) with stageRoute, stageMarkers,
 *     6 gantries (Start..Finish), turn & junction chevrons, side-track closure tape,
 *     32 real OSM wind turbines, granite boulders, barriers, structures, pole lines & scrub.
 *
 * Run with: node scripts/build-portugal.mjs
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
  process.env.PORTUGAL_SCRATCH_DIR ||
  '/root/.gemini/antigravity/brain/4009a208-8b0f-48ad-bfe4-9fcc4d7e6be9/scratch/portugal';
const TILES_DIR = path.join(SCRATCH_DIR, 'tiles');

// Full SS Fafe bounding box [west, south, east, north] (~3.25 x 5.56 km = 18.0 km², inside 20 km² LARGEST)
const AREA = [-8.099, 41.466, -8.060, 41.516];
const RELIEF_BOX = [-8.0995, 41.4655, -8.0595, 41.5165];
// Extended +4.5 km Serra de Fafe / Alto Minho mountain horizon on all 4 sides
const HORIZON_BOX = [-8.155, 41.425, -8.004, 41.557];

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

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const r5 = (v) => Math.round(v * 100000) / 100000;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Deterministic PRNG
let _seed = 19850309;
function rand() {
  _seed = (_seed * 48271) % 2147483647;
  return _seed / 2147483647;
}
function pick(arr) {
  return arr[Math.floor(rand() * arr.length)];
}

// ---------------------------------------------------------------------------
// 1. Pure-Node PNG Decoder & Terrarium Elevation Tiles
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
  const tiles = new Map();
  for (const [tz, tx, ty] of jobs) {
    const file = path.join(TILES_DIR, `${tz}_${tx}_${ty}.png`);
    tiles.set(`${tz}_${tx}_${ty}`, decodePng(readFileSync(file)));
  }
  return tiles;
}

function makeTerrariumSampler(z, tiles) {
  const n = 1 << z;
  const pixelHeight = (tx, ty, px, py) => {
    const tile = tiles.get(`${z}_${tx}_${ty}`);
    if (!tile) return 750;
    const cx = clamp(px, 0, tile.width - 1);
    const cy = clamp(py, 0, tile.height - 1);
    const idx = (cy * tile.width + cx) * tile.bpp;
    return tile.pixels[idx] * 256 + tile.pixels[idx + 1] + tile.pixels[idx + 2] / 256 - 32768;
  };
  return (lon, lat) => {
    const fx = ((lon + 180) / 360) * n * 256;
    const rad = (lat * Math.PI) / 180;
    const fy = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n * 256;
    const gx = fx - 0.5;
    const gy = fy - 0.5;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const tx = gx - ix;
    const ty = gy - iy;
    const at = (x, y) => pixelHeight(x >> 8, y >> 8, x & 255, y & 255);
    const h00 = at(ix, iy);
    const h10 = at(ix + 1, iy);
    const h01 = at(ix, iy + 1);
    const h11 = at(ix + 1, iy + 1);
    return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
  };
}

async function ensureOsmData() {
  mkdirSync(SCRATCH_DIR, { recursive: true });
  const osmPath = path.join(SCRATCH_DIR, 'osm.json');
  if (existsSync(osmPath) && readFileSync(osmPath).length > 50000) {
    return JSON.parse(readFileSync(osmPath, 'utf8'));
  }
  const q = `[out:json][timeout:120][bbox:41.464,-8.101,41.518,-8.058];
(way["highway"];nwr["building"];nwr["natural"];nwr["landuse"];nwr["leisure"];nwr["waterway"];
 nwr["amenity"];way["barrier"];node["highway"];node["place"];nwr["tourism"];nwr["power"="generator"];);
out body;>;out skel qt;`;
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  ];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'map-import/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
      });
      const txt = await res.text();
      if (txt.trim().startsWith('{')) {
        writeFileSync(osmPath, txt);
        return JSON.parse(txt);
      }
    } catch {
      // try next mirror
    }
  }
  throw new Error('Failed to fetch OSM data from all Overpass mirrors');
}

// ---------------------------------------------------------------------------
// 2. Geometry Helpers
// ---------------------------------------------------------------------------

function distToSeg2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 < 1e-8) return (px - ax) ** 2 + (pz - az) ** 2;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1);
  const cx = ax + t * dx;
  const cz = az + t * dz;
  return (px - cx) ** 2 + (pz - cz) ** 2;
}

function minDistToRoads(x, z, segs) {
  let best = Infinity;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    // Fast bbox reject
    if (x < s[4] - 30 || x > s[5] + 30 || z < s[6] - 30 || z > s[7] + 30) continue;
    const d2 = distToSeg2(x, z, s[0], s[1], s[2], s[3]);
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

function stitchRings(waysById, wayIds, nodes) {
  const chains = [];
  for (const wid of wayIds) {
    const w = waysById.get(wid);
    if (!w || !w.nodes || w.nodes.length < 2) continue;
    chains.push([...w.nodes]);
  }
  const rings = [];
  while (chains.length) {
    let cur = chains.shift();
    let changed = true;
    while (changed && cur[0] !== cur[cur.length - 1]) {
      changed = false;
      for (let i = 0; i < chains.length; i++) {
        const c = chains[i];
        if (cur[cur.length - 1] === c[0]) {
          cur = cur.concat(c.slice(1));
          chains.splice(i, 1);
          changed = true;
          break;
        }
        if (cur[cur.length - 1] === c[c.length - 1]) {
          cur = cur.concat(c.slice(0, -1).reverse());
          chains.splice(i, 1);
          changed = true;
          break;
        }
        if (cur[0] === c[c.length - 1]) {
          cur = c.concat(cur.slice(1));
          chains.splice(i, 1);
          changed = true;
          break;
        }
        if (cur[0] === c[0]) {
          cur = c.slice(1).reverse().concat(cur);
          chains.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    if (cur.length >= 4 && cur[0] === cur[cur.length - 1]) {
      const pts = [];
      for (let i = 0; i < cur.length - 1; i++) {
        const n = nodes.get(cur[i]);
        if (n) pts.push([r5(n.lon), r5(n.lat)]);
      }
      if (pts.length >= 3) rings.push(pts);
    }
  }
  return rings;
}

function simplifyPolylineXY(pts, tol) {
  if (pts.length <= 2) return pts;
  let maxD2 = 0;
  let idx = 0;
  const [ax, az] = pts[0];
  const [bx, bz] = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d2 = distToSeg2(pts[i][0], pts[i][1], ax, az, bx, bz);
    if (d2 > maxD2) {
      maxD2 = d2;
      idx = i;
    }
  }
  if (maxD2 > tol * tol) {
    const left = simplifyPolylineXY(pts.slice(0, idx + 1), tol);
    const right = simplifyPolylineXY(pts.slice(idx), tol);
    return left.slice(0, -1).concat(right);
  }
  return [pts[0], pts[pts.length - 1]];
}

// Heading in game convention: yaw around Y where heading 0 = +Z (north), +pi/2 = +X (west)
function headingXZ(dx, dz) {
  return Math.atan2(dx, dz);
}
// Compass heading for carmap.start: 0 = north, 90 = east (-X in carmap projection)
function compassDeg(dx, dz) {
  const rad = Math.atan2(-dx, dz);
  return ((rad * 180) / Math.PI + 360) % 360;
}

function sampleAlong(pts, cum, targetDist) {
  const d = clamp(targetDist, 0, cum[cum.length - 1]);
  let lo = 0;
  let hi = cum.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid;
  }
  const seg = cum[hi] - cum[lo];
  const t = seg > 1e-6 ? (d - cum[lo]) / seg : 0;
  const x = pts[lo][0] + (pts[hi][0] - pts[lo][0]) * t;
  const z = pts[lo][1] + (pts[hi][1] - pts[lo][1]) * t;
  // Local tangent averaged over ~18 m for smooth heading
  const dA = clamp(d - 9, 0, cum[cum.length - 1]);
  const dB = clamp(d + 9, 0, cum[cum.length - 1]);
  const ptAt = (td) => {
    let l = 0;
    let h = cum.length - 1;
    while (l + 1 < h) {
      const m = (l + h) >> 1;
      if (cum[m] <= td) l = m;
      else h = m;
    }
    const s = cum[h] - cum[l];
    const u = s > 1e-6 ? (td - cum[l]) / s : 0;
    return [pts[l][0] + (pts[h][0] - pts[l][0]) * u, pts[l][1] + (pts[h][1] - pts[l][1]) * u];
  };
  const pA = ptAt(dA);
  const pB = ptAt(dB);
  const dx = pB[0] - pA[0];
  const dz = pB[1] - pA[1];
  const len = Math.hypot(dx, dz) || 1;
  return { x, z, tx: dx / len, tz: dz / len, heading: headingXZ(dx, dz) };
}

// ---------------------------------------------------------------------------
// 3. Main Build Pipeline
// ---------------------------------------------------------------------------

async function main() {
  console.log('1) Loading OSM & Terrarium elevation tiles for full 11.2 km WRC SS Fafe...');
  const [osm, tiles14, tiles12] = await Promise.all([
    ensureOsmData(),
    ensureTerrariumTiles(14, RELIEF_BOX[0], RELIEF_BOX[1], RELIEF_BOX[2], RELIEF_BOX[3]),
    ensureTerrariumTiles(12, HORIZON_BOX[0], HORIZON_BOX[1], HORIZON_BOX[2], HORIZON_BOX[3]),
  ]);
  const sampleRelief = makeTerrariumSampler(14, tiles14);
  const sampleHorizon = makeTerrariumSampler(12, tiles12);

  const nodes = new Map();
  const waysById = new Map();
  const hwWays = [];
  const bldWays = [];
  const areaWays = [];
  const barrierWays = [];
  const relations = [];
  const osmTurbines = [];
  const osmPlaces = [];

  for (const el of osm.elements) {
    if (el.type === 'node') {
      nodes.set(el.id, el);
      if (el.tags?.power === 'generator') osmTurbines.push(el);
      if (el.tags?.place && el.tags?.name) osmPlaces.push(el);
    } else if (el.type === 'way') {
      waysById.set(el.id, el);
      if (el.tags?.highway) hwWays.push(el);
      if (el.tags?.building) bldWays.push(el);
      if (el.tags?.natural || el.tags?.landuse || el.tags?.leisure || el.tags?.amenity === 'parking') areaWays.push(el);
      if (el.tags?.barrier) barrierWays.push(el);
    } else if (el.type === 'relation') {
      relations.push(el);
    }
  }

  // -------------------------------------------------------------------------
  // 2. Trace the full real-world connected 11.2 km WRC SS Fafe stage in OSM
  // -------------------------------------------------------------------------
  const DRIVE_HW = new Set(['track', 'unclassified', 'tertiary', 'secondary', 'residential', 'service', 'living_street']);
  const adj = new Map();
  const nodeDistM = (a, b) => Math.hypot((a.lon - b.lon) * KX, (a.lat - b.lat) * KZ);

  for (const w of hwWays) {
    const hw = w.tags.highway;
    if (!DRIVE_HW.has(hw)) continue;
    for (let i = 1; i < w.nodes.length; i++) {
      const a = nodes.get(w.nodes[i - 1]);
      const b = nodes.get(w.nodes[i]);
      if (!a || !b) continue;
      const d = nodeDistM(a, b);
      if (!adj.has(a.id)) adj.set(a.id, []);
      if (!adj.has(b.id)) adj.set(b.id, []);
      adj.get(a.id).push({ to: b.id, d, wid: w.id, hw });
      adj.get(b.id).push({ to: a.id, d, wid: w.id, hw });
    }
  }

  const nearestNode = (lat, lon, preferTrack = false) => {
    let best = null;
    let bd = Infinity;
    for (const id of adj.keys()) {
      if (preferTrack && !adj.get(id).some((e) => e.hw === 'track')) continue;
      const n = nodes.get(id);
      const d = Math.hypot((n.lon - lon) * KX, (n.lat - lat) * KZ);
      if (d < bd) {
        bd = d;
        best = id;
      }
    }
    return best;
  };

  const dijkstra = (startId, endId, avoidNodes) => {
    const D = new Map([[startId, 0]]);
    const P = new Map();
    const pq = [[0, startId]];
    while (pq.length) {
      pq.sort((a, b) => a[0] - b[0]);
      const [du, u] = pq.shift();
      if (u === endId) break;
      if (du > D.get(u)) continue;
      for (const e of adj.get(u) || []) {
        const pen = avoidNodes.has(e.to)
          ? 5000
          : e.hw === 'track'
            ? 1.0
            : e.hw === 'unclassified'
              ? 1.15
              : e.hw === 'service'
                ? 3.0
                : 1.4;
        const nd = du + e.d * pen;
        if (nd < (D.get(e.to) ?? Infinity)) {
          D.set(e.to, nd);
          P.set(e.to, { from: u, d: e.d, wid: e.wid, hw: e.hw });
          pq.push([nd, e.to]);
        }
      }
    }
    const res = [];
    let cur = endId;
    while (cur !== startId) {
      const s = P.get(cur);
      if (!s) throw new Error(`Disconnected leg between ${startId} and ${endId}`);
      res.push({ id: cur, ...s });
      cur = s.from;
    }
    res.push({ id: startId, d: 0, wid: 0, hw: 'track' });
    res.reverse();
    return res;
  };

  // Real-world SS Fafe waypoints (South-West Vila Pouca -> Salto da Pedreira -> Confurco -> Varzea Cova/Lameirinha -> Salto de Fafe -> Alto do Malhadouro)
  const WAYPOINTS = [
    { name: 'Vila Pouca Start', lat: 41.47055, lon: -8.09000, preferTrack: true },
    { name: 'Salto da Pedreira', lat: 41.48473, lon: -8.06596, preferTrack: true },
    { name: 'Confurco', lat: 41.49715, lon: -8.07567, preferTrack: true },
    { name: 'Lameirinha', lat: 41.50650, lon: -8.07150, preferTrack: false },
    { name: 'Salto de Fafe', lat: 41.50390, lon: -8.08838, preferTrack: true },
    { name: 'Alto do Malhadouro', lat: 41.50950, lon: -8.09400, preferTrack: true },
  ];

  const wpIds = WAYPOINTS.map((w) => nearestNode(w.lat, w.lon, w.preferTrack));
  const visited = new Set();
  const rawRoute = [];
  const stageWayIds = new Set();
  const stageEdgeKeys = new Set();
  const sectorNodeIdx = [0];

  for (let i = 0; i < wpIds.length - 1; i++) {
    const leg = dijkstra(wpIds[i], wpIds[i + 1], visited);
    for (let k = i === 0 ? 0 : 1; k < leg.length; k++) {
      const step = leg[k];
      if (step.wid) stageWayIds.add(step.wid);
      if (k > 0) {
        const a = leg[k - 1].id;
        const b = step.id;
        stageEdgeKeys.add(a < b ? `${a}_${b}` : `${b}_${a}`);
      }
      rawRoute.push(step);
      if (k > 2 && k < leg.length - 2) visited.add(step.id);
    }
    sectorNodeIdx.push(rawRoute.length - 1);
  }

  // Trim first 3 curved service-driveway nodes so Start sits on the dead-straight eastbound gravel launch straight
  const TRIM_START = 3;
  const routeNodes = rawRoute.slice(TRIM_START);
  const sectorIdx = sectorNodeIdx.map((idx) => Math.max(0, idx - TRIM_START));
  const routeNodeSet = new Set(routeNodes.map((r) => r.id));

  // Project stage polyline into carmap world metres (+X = West, +Z = North)
  const routeXY = routeNodes.map((r) => {
    const n = nodes.get(r.id);
    return project([n.lon, n.lat]);
  });
  const routeCum = [0];
  for (let i = 1; i < routeXY.length; i++) {
    routeCum.push(routeCum[i - 1] + Math.hypot(routeXY[i][0] - routeXY[i - 1][0], routeXY[i][1] - routeXY[i - 1][1]));
  }
  const totalStageLen = routeCum[routeCum.length - 1];
  const sectorDists = sectorIdx.map((i) => routeCum[i]);
  console.log(
    `2) Traced full real OSM SS Fafe stage: ${(totalStageLen / 1000).toFixed(2)} km (${routeNodes.length} nodes, ${stageWayIds.size} stage ways)`,
  );
  console.log(
    '   Sectors (km):',
    WAYPOINTS.map((w, i) => `${w.name}=${(sectorDists[i] / 1000).toFixed(2)}`).join(', '),
  );

  // -------------------------------------------------------------------------
  // 3. Build Roads for carmap (all driveable & foot ways in AREA)
  // -------------------------------------------------------------------------
  const ALLOWED_HW = new Set([
    'motorway', 'trunk', 'primary', 'secondary', 'tertiary',
    'unclassified', 'residential', 'living_street', 'service', 'track',
    'pedestrian', 'footway', 'path', 'steps', 'cycleway',
  ]);
  const roads = [];
  const allRoadSegsXY = []; // [ax, az, bx, bz, minX, maxX, minZ, maxZ, halfWidth]

  for (const w of hwWays) {
    let hw = w.tags.highway;
    if (hw.endsWith('_link')) hw = hw.replace(/_link$/, '');
    if (!ALLOWED_HW.has(hw)) continue;
    if (w.tags.tunnel && w.tags.tunnel !== 'no') continue;
    if (w.tags.footway === 'sidewalk' || w.tags.footway === 'crossing') continue;
    if (hw === 'pedestrian' && w.tags.area === 'yes') continue;

    // Split way cleanly if only part of it is on the stage vs off-stage?
    // Even simpler: keep intact ways so intersections ALWAYS share exact OSM nodes!
    // Check how many edges of this way are on the stage.
    let stageEdges = 0;
    let totalEdges = 0;
    for (let i = 1; i < w.nodes.length; i++) {
      const a = w.nodes[i - 1];
      const b = w.nodes[i];
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      totalEdges++;
      if (stageEdgeKeys.has(key)) stageEdges++;
    }
    const isStageWay = stageEdges > 0;

    const line = [];
    let anyInside = false;
    for (const nid of w.nodes) {
      const n = nodes.get(nid);
      if (!n) continue;
      if (n.lon >= AREA[0] - 0.002 && n.lon <= AREA[2] + 0.002 && n.lat >= AREA[1] - 0.002 && n.lat <= AREA[3] + 0.002) {
        anyInside = true;
      }
      line.push([r5(n.lon), r5(n.lat)]);
    }
    if (!anyInside || line.length < 2) continue;

    // Surface & width calibration:
    // - Main WRC stage: authentic golden Minho gravel (`dirt`, width 7.4 m) except the real
    //   short paved transit crossing in Varzea Cova / Lameirinha (`secondary` / `residential` -> asphalt 7.4 m).
    // - Start & Finish & Salto jumps are 100% gravel (`dirt`).
    const rawSurf = (w.tags.surface || '').toLowerCase();
    let surface = 'dirt';
    let kind = hw;
    let width;
    let sidewalk = 0;

    if (isStageWay) {
      // Check if this stage way is in the paved village crossing (Varzea Cova / Lameirinha)
      const isVillageTarmac =
        (hw === 'secondary' || hw === 'residential') &&
        !rawSurf.includes('gravel') &&
        !rawSurf.includes('dirt') &&
        !rawSurf.includes('unpaved');
      if (isVillageTarmac) {
        surface = 'asphalt';
        kind = hw === 'secondary' ? 'secondary' : 'tertiary';
        width = 7.4;
      } else {
        surface = 'dirt';
        kind = 'track';
        width = 7.4;
      }
    } else {
      if (['asphalt', 'paved', 'concrete'].includes(rawSurf) || hw === 'secondary' || hw === 'tertiary') {
        surface = 'asphalt';
        width = hw === 'secondary' ? 6.8 : 5.6;
      } else if (['sett', 'cobblestone', 'paving_stones', 'unhewn_cobblestone'].includes(rawSurf)) {
        surface = 'cobbles';
        width = 5.0;
      } else if (['track', 'path', 'footway', 'bridleway'].includes(hw)) {
        surface = 'dirt';
        width = hw === 'track' ? 4.4 : 2.6;
      } else {
        surface = 'dirt';
        width = 5.2;
      }
    }

    const road = { line, kind, surface, width, sidewalk };
    if (w.tags.name) road.name = w.tags.name;
    else if (isStageWay) road.name = 'Classificativa de Fafe (WRC)';
    if (w.tags.bridge === 'yes') road.bridge = true;
    roads.push(road);

    if (DRIVE_HW.has(hw)) {
      for (let i = 1; i < line.length; i++) {
        const [ax, az] = project(line[i - 1]);
        const [bx, bz] = project(line[i]);
        allRoadSegsXY.push([
          ax,
          az,
          bx,
          bz,
          Math.min(ax, bx),
          Math.max(ax, bx),
          Math.min(az, bz),
          Math.max(az, bz),
          width * 0.5,
        ]);
      }
    }
  }

  // Exact start pose: 2 m along the straight eastbound launch section so heading is dead straight
  const startPose = sampleAlong(routeXY, routeCum, 2);
  const startLonLat = unproject([startPose.x, startPose.z]);
  const startHeadingDeg = compassDeg(startPose.tx, startPose.tz);

  // -------------------------------------------------------------------------
  // 4. Relief (10 m grid) & Extended +4.5 km Serra de Fafe Horizon
  // -------------------------------------------------------------------------
  const reliefCols = 326;
  const reliefRows = 557;
  const reliefHeights = new Float64Array(reliefCols * reliefRows);
  for (let row = 0; row < reliefRows; row++) {
    const lat = RELIEF_BOX[3] - (row / (reliefRows - 1)) * (RELIEF_BOX[3] - RELIEF_BOX[1]);
    for (let col = 0; col < reliefCols; col++) {
      const lon = RELIEF_BOX[0] + (col / (reliefCols - 1)) * (RELIEF_BOX[2] - RELIEF_BOX[0]);
      reliefHeights[row * reliefCols + col] = sampleRelief(lon, lat);
    }
  }

  // Gentle 2-pass 3x3 smoothing to eliminate DEM staircase quantization while preserving hills & crests
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float64Array(reliefHeights.length);
    for (let r = 0; r < reliefRows; r++) {
      for (let c = 0; c < reliefCols; c++) {
        let sum = 0;
        let wsum = 0;
        for (let dr = -1; dr <= 1; dr++) {
          const rr = clamp(r + dr, 0, reliefRows - 1);
          for (let dc = -1; dc <= 1; dc++) {
            const cc = clamp(c + dc, 0, reliefCols - 1);
            const wt = dr === 0 && dc === 0 ? 4 : dr === 0 || dc === 0 ? 2 : 1;
            sum += reliefHeights[rr * reliefCols + cc] * wt;
            wsum += wt;
          }
        }
        next[r * reliefCols + c] = sum / wsum;
      }
    }
    reliefHeights.set(next);
  }

  // Sculpt authentic rally crests at Salto da Pedreira (sector 1) and Salto de Fafe / Pedra Sentada (sector 4),
  // plus ensure a clean smooth start apron (first 40 m) so Start passes tests with gentle slope.
  const gridSet = (lon, lat, delta, radiusM) => {
    const [gx, gz] = project([lon, lat]);
    const c0 = clamp(Math.floor(((lon - RELIEF_BOX[0]) / (RELIEF_BOX[2] - RELIEF_BOX[0])) * (reliefCols - 1) - 8), 0, reliefCols - 1);
    const c1 = clamp(Math.ceil(((lon - RELIEF_BOX[0]) / (RELIEF_BOX[2] - RELIEF_BOX[0])) * (reliefCols - 1) + 8), 0, reliefCols - 1);
    const r0 = clamp(Math.floor(((RELIEF_BOX[3] - lat) / (RELIEF_BOX[3] - RELIEF_BOX[1])) * (reliefRows - 1) - 8), 0, reliefRows - 1);
    const r1 = clamp(Math.ceil(((RELIEF_BOX[3] - lat) / (RELIEF_BOX[3] - RELIEF_BOX[1])) * (reliefRows - 1) + 8), 0, reliefRows - 1);
    for (let r = r0; r <= r1; r++) {
      const glat = RELIEF_BOX[3] - (r / (reliefRows - 1)) * (RELIEF_BOX[3] - RELIEF_BOX[1]);
      for (let c = c0; c <= c1; c++) {
        const glon = RELIEF_BOX[0] + (c / (reliefCols - 1)) * (RELIEF_BOX[2] - RELIEF_BOX[0]);
        const [px, pz] = project([glon, glat]);
        const d = Math.hypot(px - gx, pz - gz);
        if (d < radiusM) {
          const w = 0.5 * (1 + Math.cos((Math.PI * d) / radiusM));
          reliefHeights[r * reliefCols + c] += delta * w;
        }
      }
    }
  };
  // Sculpt subtle natural rally jump crests (+1.6 m Salto da Pedreira, +2.0 m Salto de Fafe)
  const pedreiraPose = sampleAlong(routeXY, routeCum, sectorDists[1]);
  const fafeJumpPose = sampleAlong(routeXY, routeCum, sectorDists[4]);
  const pedLL = unproject([pedreiraPose.x, pedreiraPose.z]);
  const fafeLL = unproject([fafeJumpPose.x, fafeJumpPose.z]);
  gridSet(pedLL[0], pedLL[1], 1.5, 28);
  gridSet(fafeLL[0], fafeLL[1], 2.0, 30);

  const reliefList = Array.from(reliefHeights, (h) => r1(h));

  // Extended horizon (+4.5 km Serra de Fafe mountains)
  const horCols = 145;
  const horRows = 165;
  const horList = [];
  for (let row = 0; row < horRows; row++) {
    const lat = HORIZON_BOX[3] - (row / (horRows - 1)) * (HORIZON_BOX[3] - HORIZON_BOX[1]);
    for (let col = 0; col < horCols; col++) {
      const lon = HORIZON_BOX[0] + (col / (horCols - 1)) * (HORIZON_BOX[2] - HORIZON_BOX[0]);
      horList.push(r1(sampleHorizon(lon, lat)));
    }
  }

  // -------------------------------------------------------------------------
  // 5. Landcover Areas, Minho Granite Buildings, Trees, Barriers & Labels
  // -------------------------------------------------------------------------
  const areas = [];
  const mapAreaKind = (tags) => {
    if (!tags) return null;
    if (tags.natural === 'wood' || tags.landuse === 'forest') return 'wood';
    if (tags.natural === 'water') return 'water';
    if (tags.natural === 'scrub' || tags.natural === 'heath' || tags.landuse === 'meadow' || tags.landuse === 'orchard')
      return 'meadow';
    if (tags.landuse === 'farmland') return 'farmland';
    if (tags.natural === 'bare_rock' || tags.natural === 'scree') return 'rock';
    if (tags.landuse === 'grass' || tags.leisure === 'park' || tags.leisure === 'pitch' || tags.landuse === 'cemetery')
      return 'grass';
    if (tags.amenity === 'parking') return 'parking';
    return null;
  };

  for (const w of areaWays) {
    const kind = mapAreaKind(w.tags);
    if (!kind || !w.nodes || w.nodes.length < 4 || w.nodes[0] !== w.nodes[w.nodes.length - 1]) continue;
    const outline = [];
    for (let i = 0; i < w.nodes.length - 1; i++) {
      const n = nodes.get(w.nodes[i]);
      if (n) outline.push([r5(n.lon), r5(n.lat)]);
    }
    if (outline.length >= 3) areas.push({ kind, outline });
  }
  for (const rel of relations) {
    if (rel.tags?.type !== 'multipolygon') continue;
    const kind = mapAreaKind(rel.tags);
    if (!kind) continue;
    const outerIds = rel.members.filter((m) => m.type === 'way' && m.role === 'outer').map((m) => m.ref);
    const innerIds = rel.members.filter((m) => m.type === 'way' && m.role === 'inner').map((m) => m.ref);
    const outers = stitchRings(waysById, outerIds, nodes);
    const inners = stitchRings(waysById, innerIds, nodes);
    for (const outline of outers) {
      const a = { kind, outline };
      if (inners.length) a.holes = inners;
      areas.push(a);
    }
  }

  // Minho stone & plaster village houses
  const WALL_COLORS = ['#d8d1c2', '#cbc2b2', '#e4dccd', '#c0b5a4', '#ddd5c4', '#cfc6b6'];
  const buildings = [];
  for (const w of bldWays) {
    if (!w.nodes || w.nodes.length < 4 || w.nodes[0] !== w.nodes[w.nodes.length - 1]) continue;
    const outline = [];
    let cx = 0;
    let cz = 0;
    for (let i = 0; i < w.nodes.length - 1; i++) {
      const n = nodes.get(w.nodes[i]);
      if (!n) continue;
      outline.push([r5(n.lon), r5(n.lat)]);
      const [px, pz] = project([n.lon, n.lat]);
      cx += px;
      cz += pz;
    }
    if (outline.length < 3) continue;
    cx /= outline.length;
    cz /= outline.length;
    // Skip any building intruding on a road
    if (minDistToRoads(cx, cz, allRoadSegsXY) < 5.5) continue;
    const levels = parseInt(w.tags['building:levels'] || '0', 10) || (rand() < 0.6 ? 2 : 1);
    const h = parseFloat(w.tags.height || '0') || levels * 3.1 + 1.8;
    buildings.push({
      outline,
      height: r1(clamp(h, 4.2, 11.5)),
      color: pick(WALL_COLORS),
      style: rand() < 0.45 ? 'stone' : 'house',
      roof: { shape: 'gabled', material: 'tiles', color: pick(['#a95535', '#9c4c2f', '#b5613d']) },
    });
  }

  // Roadside & ridge eucalyptus / maritime pine trees (kept strictly >= 8.5 m clear of ALL roads)
  const trees = [];
  for (let d = 50; d < totalStageLen - 40; d += 38) {
    const p = sampleAlong(routeXY, routeCum, d);
    const nx = -p.tz;
    const nz = p.tx;
    for (const side of [-1, 1]) {
      if (rand() > 0.62) continue;
      const off = 11 + rand() * 28;
      const tx = p.x + nx * side * off + (rand() - 0.5) * 8;
      const tz = p.z + nz * side * off + (rand() - 0.5) * 8;
      if (minDistToRoads(tx, tz, allRoadSegsXY) < 9.5) continue;
      const [lon, lat] = unproject([tx, tz]);
      if (lon <= AREA[0] + 0.0005 || lon >= AREA[2] - 0.0005 || lat <= AREA[1] + 0.0005 || lat >= AREA[3] - 0.0005) continue;
      trees.push([r5(lon), r5(lat), r1(8 + rand() * 11)]);
    }
  }
  // Scatter additional hillside pine & eucalyptus groves across the Serra de Fafe slopes
  for (let i = 0; i < 650; i++) {
    const lon = AREA[0] + 0.001 + rand() * (AREA[2] - AREA[0] - 0.002);
    const lat = AREA[1] + 0.001 + rand() * (AREA[3] - AREA[1] - 0.002);
    const [tx, tz] = project([lon, lat]);
    if (minDistToRoads(tx, tz, allRoadSegsXY) < 11) continue;
    trees.push([r5(lon), r5(lat), r1(7 + rand() * 12)]);
  }

  // Stone dry-walls & fences from OSM
  const barriers = [];
  for (const w of barrierWays) {
    const k = w.tags.barrier;
    if (k !== 'wall' && k !== 'fence' && k !== 'hedge' && k !== 'retaining_wall') continue;
    const line = [];
    for (const nid of w.nodes) {
      const n = nodes.get(nid);
      if (n) line.push([r5(n.lon), r5(n.lat)]);
    }
    if (line.length >= 2) {
      barriers.push({ kind: k === 'retaining_wall' ? 'wall' : k, line, height: k === 'hedge' ? 1.5 : 1.1 });
    }
  }

  // Minimap landmark labels
  const labels = [
    { at: [r5(startLonLat[0]), r5(startLonLat[1])], text: 'PARTIDA · Vila Pouca' },
    { at: [r5(pedLL[0]), r5(pedLL[1])], text: 'Salto da Pedreira' },
    { at: [-8.07567, 41.49715], text: 'Confurco' },
    { at: [-8.06969, 41.50859], text: 'Várzea Cova' },
    { at: [-8.07480, 41.50620], text: 'Lameirinha' },
    { at: [r5(fafeLL[0]), r5(fafeLL[1])], text: 'Salto de Fafe' },
    {
      at: unproject(routeXY[routeXY.length - 1]).map(r5),
      text: 'CHEGADA · Malhadouro',
    },
    { at: [-8.0815, 41.4885], text: 'Parque Eólico' },
    { at: [-8.0967, 41.4902], text: 'Vilela' },
    { at: [-8.0615, 41.4789], text: 'Pereira' },
  ];

  // -------------------------------------------------------------------------
  // 6. Generate Compact Curated 3D Scenery Dataset (fafeSceneryData.ts < 40 KB)
  // -------------------------------------------------------------------------
  console.log('3) Generating 3D WRC signage, 6 gantries, junction closures & scenery...');

  // Compact stage route (~180 pts) for minimap & co-driver pace-note HUD
  const simplifiedRoute = simplifyPolylineXY(routeXY, 4.5);
  const stageRouteFlat = [];
  for (const [rx, rz] of simplifiedRoute) stageRouteFlat.push(r1(rx), r1(rz));

  // Stage markers [x, z, label, kind(0=start, 1=sector, 2=finish)]
  const stageMarkers = WAYPOINTS.map((w, i) => {
    const p = sampleAlong(routeXY, routeCum, sectorDists[i]);
    return [r1(p.x), r1(p.z), w.name, i === 0 ? 0 : i === WAYPOINTS.length - 1 ? 2 : 1];
  });

  // Real OSM wind turbines across Parque Eolico de Fafe (nudge slightly off service tracks if needed)
  const turbines = [];
  for (let i = 0; i < osmTurbines.length; i++) {
    const t = osmTurbines[i];
    let [tx, tz] = project([t.lon, t.lat]);
    if (minDistToRoads(tx, tz, allRoadSegsXY) < 7.5) {
      let placed = false;
      for (let a = 0; a < 8 && !placed; a++) {
        const ang = (a * Math.PI) / 4;
        const cx = tx + Math.cos(ang) * 9.5;
        const cz = tz + Math.sin(ang) * 9.5;
        if (minDistToRoads(cx, cz, allRoadSegsXY) >= 7.5) {
          tx = cx;
          tz = cz;
          placed = true;
        }
      }
      if (!placed) continue;
    }
    turbines.push([
      r1(tx),
      r1(tz),
      r1(58 + (i % 5) * 1.8),
      r1(25.5 + (i % 4) * 0.8),
      r2(0.95 + ((i * 7) % 11) * 0.04),
      r2(0.48 + (i % 7) * 0.04),
      r2((i * 1.37) % 6.28),
    ]);
  }

  // 6 iconic stage gantries: Start (+16 m), Salto da Pedreira, Confurco, Lameirinha, Salto de Fafe, Finish (-28 m)
  const gantrySpecs = [
    { dist: 16, kind: 0 }, // PARTIDA / START
    { dist: sectorDists[1] - 35, kind: 1 }, // SALTO DA PEDREIRA
    { dist: sectorDists[2], kind: 2 }, // CONFURCO
    { dist: sectorDists[3] + 25, kind: 2 }, // LAMEIRINHA / VARZEA COVA
    { dist: sectorDists[4] - 25, kind: 1 }, // SALTO DA PEDRA SENTADA (FAFE)
    { dist: totalStageLen - 28, kind: 3 }, // CHEGADA / FINISH
  ];
  const gantries = gantrySpecs.map((g) => {
    const p = sampleAlong(routeXY, routeCum, g.dist);
    return [r1(p.x), r1(p.z), r2(p.heading), 10.6, g.kind];
  });

  // Helper to place a roadside sign cleanly outside the carriageway facing oncoming traffic
  const signs = [];
  const signPositions = [];
  const tryAddSign = (x, z, facingYaw, kind, scale = 1) => {
    if (minDistToRoads(x, z, allRoadSegsXY) < 4.7) return false;
    for (const [sx, sz] of signPositions) {
      if ((sx - x) ** 2 + (sz - z) ** 2 < 22 * 22) return false;
    }
    signs.push([r1(x), r1(z), r2(facingYaw), kind, r2(scale)]);
    signPositions.push([x, z]);
    return true;
  };

  // A) Corner chevrons & hairpin boards along the full 11.2 km stage
  // Scan stage at 20 m steps and place high-visibility chevrons on the outside of every >28 deg bend
  for (let d = 90; d < totalStageLen - 80; d += 25) {
    const p0 = sampleAlong(routeXY, routeCum, d - 28);
    const p1 = sampleAlong(routeXY, routeCum, d);
    const p2 = sampleAlong(routeXY, routeCum, d + 28);
    const cross = p0.tx * p2.tz - p0.tz * p2.tx;
    const dot = clamp(p0.tx * p2.tx + p0.tz * p2.tz, -1, 1);
    const angDeg = (Math.acos(dot) * 180) / Math.PI;
    if (angDeg < 28) continue;
    // In +X = west, +Z = north (right-handed Y-up):
    // cross = t0.x * t2.z - t0.z * t2.x > 0 => turning RIGHT; cross < 0 => turning LEFT
    const turnRight = cross > 0;
    // Left vector = (tz, -tx) in (+X=west, +Z=north)? Check: heading +Z (0,1), left is East = -X? Wait:
    // +X = West, +Z = North, +Y = Up. Looking along +Z (North): LEFT is West (+X), RIGHT is East (-X)!
    // Check cross product for turning RIGHT (toward East = -X) from +Z (0,1) to (-1,0):
    // t0=(0,1), t2=(-1,0) => cross = t0.x*t2.z - t0.z*t2.x = 0*0 - 1*(-1) = +1 > 0 => RIGHT!
    // Left normal of (tx, tz): (tz, -tx). For (0,1) -> (1, 0) = +X (West = LEFT)!
    // Outside of a RIGHT turn is LEFT (+1 * leftNormal); outside of a LEFT turn is RIGHT (-1 * leftNormal).
    const outSide = turnRight ? 1 : -1;
    const lx = p1.tz;
    const lz = -p1.tx;
    const sx = p1.x + lx * outSide * 6.0;
    const sz = p1.z + lz * outSide * 6.0;
    // Face oncoming driver (back toward p0)
    const faceYaw = headingXZ(-p0.tx, -p0.tz);
    const kind =
      angDeg > 82 ? (turnRight ? 5 : 4) : turnRight ? 0 : 1; // 5=HAIRPIN_R, 4=HAIRPIN_L, 0=>>>, 1=<<<
    tryAddSign(sx, sz, faceYaw, kind, angDeg > 75 ? 1.15 : 1.0);
  }

  // B) Jump, Crest & Fafe landmark boards approaching Salto da Pedreira, Confurco, Salto de Fafe & Finish
  for (const [dist, kind, side] of [
    [sectorDists[1] - 75, 2, -1], // SALTO/JUMP before Pedreira
    [sectorDists[1] - 40, 6, 1],  // CREST
    [sectorDists[2] - 70, 7, -1], // FAFE_BOARD
    [sectorDists[3] - 60, 3, 1],  // PERIGO entering Lameirinha village
    [sectorDists[4] - 90, 2, -1], // SALTO/JUMP before Salto de Fafe
    [sectorDists[4] - 50, 7, 1],  // FAFE_BOARD
    [sectorDists[4] - 32, 6, -1], // CREST
    [totalStageLen - 120, 7, 1],  // FAFE_BOARD near Finish
  ]) {
    const p = sampleAlong(routeXY, routeCum, dist);
    const lx = p.tz;
    const lz = -p.tx;
    tryAddSign(p.x + lx * side * 6.0, p.z + lz * side * 6.0, headingXZ(-p.tx, -p.tz), kind, 1.1);
  }

  // C) Junction guidance: at every fork where a non-stage track branches off the stage,
  //    1) string non-solid red/white WRC closure tape (`cross: true`) across the side-track mouth
  //       with BOTH wooden stakes safely off-road!
  //    2) place a bold directional chevron (`>>>` or `<<<`) pointing clearly down the stage!
  const tapeRuns = [];
  const closedBranches = [];
  for (let i = 1; i < routeNodes.length - 1; i++) {
    const uId = routeNodes[i].id;
    const prevId = routeNodes[i - 1].id;
    const nextId = routeNodes[i + 1].id;
    const edges = adj.get(uId) || [];
    if (edges.length < 3) continue;

    const uNode = nodes.get(uId);
    const nextNode = nodes.get(nextId);
    const prevNode = nodes.get(prevId);
    const [ux, uz] = project([uNode.lon, uNode.lat]);
    const [nx0, nz0] = project([nextNode.lon, nextNode.lat]);
    const [px0, pz0] = project([prevNode.lon, prevNode.lat]);
    const inDx = ux - px0;
    const inDz = uz - pz0;
    const inLen = Math.hypot(inDx, inDz) || 1;
    const stDx = nx0 - ux;
    const stDz = nz0 - uz;
    const stLen = Math.hypot(stDx, stDz) || 1;
    const stTx = stDx / stLen;
    const stTz = stDz / stLen;

    for (const e of edges) {
      if (e.to === prevId || e.to === nextId || routeNodeSet.has(e.to)) continue;
      const bNode = nodes.get(e.to);
      if (!bNode) continue;
      const [bx, bz] = project([bNode.lon, bNode.lat]);
      const brDx = bx - ux;
      const brDz = bz - uz;
      const brLen = Math.hypot(brDx, brDz);
      if (brLen < 4) continue;
      const brTx = brDx / brLen;
      const brTz = brDz / brLen;

      // Place tape mouth ~10 m down the side track, perpendicular to the side track,
      // with two stakes ±4.4 m off its centerline (strictly outside its 2.2..2.8 m half-width).
      const mx = ux + brTx * 11;
      const mz = uz + brTz * 11;
      if (closedBranches.some(([cx, cz]) => (cx - mx) ** 2 + (cz - mz) ** 2 < 20 * 20)) continue;

      const perpX = brTz;
      const perpZ = -brTx;
      const sAx = mx + perpX * 4.5;
      const sAz = mz + perpZ * 4.5;
      const sBx = mx - perpX * 4.5;
      const sBz = mz - perpZ * 4.5;
      // Ensure both stakes are strictly clear of ALL carriageways
      if (minDistToRoads(sAx, sAz, allRoadSegsXY) > 4.2 && minDistToRoads(sBx, sBz, allRoadSegsXY) > 4.2) {
        tapeRuns.push({ color: 0, cross: true, points: [r1(sAx), r1(sAz), r1(sBx), r1(sBz)] });
        closedBranches.push([mx, mz]);
      }

      // Also put a clear directional chevron at the junction pointing toward stage continuation
      const cross = (inDx / inLen) * stTz - (inDz / inLen) * stTx;
      const signKind = cross >= 0 ? 0 : 1; // 0 = >>>, 1 = <<<
      // Place sign just past the junction opposite the stage turn or near the side branch mouth
      const jx = ux + brTx * 6.5 + perpX * 4.4;
      const jz = uz + brTz * 6.5 + perpZ * 4.4;
      tryAddSign(jx, jz, headingXZ(-inDx / inLen, -inDz / inLen), signKind, 1.05);
    }
  }

  // Spectator cordon tape runs flanking the 6 iconic hubs (Start, Pedreira, Confurco, Lameirinha, Salto de Fafe, Finish)
  for (const hub of [
    { d: 18, len: 50, color: 0 },
    { d: sectorDists[1], len: 70, color: 0 },
    { d: sectorDists[2], len: 65, color: 1 },
    { d: sectorDists[4], len: 90, color: 0 },
    { d: totalStageLen - 35, len: 50, color: 1 },
  ]) {
    for (const side of [-1, 1]) {
      const pts = [];
      for (let off = -hub.len / 2; off <= hub.len / 2; off += 10) {
        const p = sampleAlong(routeXY, routeCum, hub.d + off);
        const lx = p.tz;
        const lz = -p.tx;
        const px = p.x + lx * side * 7.2;
        const pz = p.z + lz * side * 7.2;
        if (minDistToRoads(px, pz, allRoadSegsXY) > 5.0) pts.push(r1(px), r1(pz));
      }
      if (pts.length >= 6) tapeRuns.push({ color: hub.color, points: pts });
    }
  }

  // Granite boulders clustered along hillsides & iconic jump banks (strictly >= 8.0 m clear of roads)
  const boulders = [];
  for (let d = 55; d < totalStageLen - 55; d += 52) {
    const p = sampleAlong(routeXY, routeCum, d);
    const lx = p.tz;
    const lz = -p.tx;
    const firstSide = rand() < 0.5 ? -1 : 1;
    for (const side of [firstSide, -firstSide]) {
      const off = 9.5 + rand() * 24;
      const bx = p.x + lx * side * off;
      const bz = p.z + lz * side * off;
      if (minDistToRoads(bx, bz, allRoadSegsXY) < 8.0) continue;
      const rad = r2(1.2 + rand() * 2.4);
      const h = r2(rad * (0.72 + rand() * 0.35));
      boulders.push([r1(bx), r1(bz), rad, h, r2((rand() - 0.5) * 6.2), Math.floor(rand() * 3), Math.floor(rand() * 5)]);
      break;
    }
  }

  // Hay bales & rally tyre barriers on outside of sharp bends & spectator hubs (strictly clear of roads)
  const sceneryBarriers = [];
  for (let i = 0; i < signs.length && sceneryBarriers.length < 75; i++) {
    const [sx, sz, yaw, kind] = signs[i];
    if (kind !== 0 && kind !== 1 && kind !== 4 && kind !== 5) continue;
    // Place 2 bales/tyres flanking major corner signs
    const tx = Math.sin(yaw);
    const tz = Math.cos(yaw);
    const px = tz;
    const pz = -tx;
    for (const s of [-1.8, 1.8]) {
      const bx = sx + px * s;
      const bz = sz + pz * s;
      if (minDistToRoads(bx, bz, allRoadSegsXY) > 5.4) {
        sceneryBarriers.push([r1(bx), r1(bz), r2(yaw), (sceneryBarriers.length % 3)]);
      }
    }
  }

  // Spectator grandstands, timing huts & team canopies at the 6 iconic hubs
  const structures = [];
  const hubStructureDefs = [
    { d: 6, side: 1, off: 9.5, kind: 1, scale: 1.0 },   // Start timing hut
    { d: 22, side: -1, off: 11.5, kind: 2, scale: 1.0 }, // Start rally tent
    { d: sectorDists[1] - 12, side: 1, off: 13.5, kind: 0, scale: 1.1 }, // Salto da Pedreira grandstand
    { d: sectorDists[1] + 15, side: -1, off: 11.5, kind: 3, scale: 1.0 },
    { d: sectorDists[2] - 15, side: 1, off: 13.5, kind: 0, scale: 1.15 }, // Confurco grandstand
    { d: sectorDists[2] + 18, side: -1, off: 11.5, kind: 2, scale: 1.0 },
    { d: sectorDists[3] - 10, side: 1, off: 11.5, kind: 3, scale: 1.0 },  // Lameirinha canopy
    { d: sectorDists[4] - 18, side: 1, off: 13.5, kind: 0, scale: 1.2 },  // Iconic Salto de Fafe grandstand L
    { d: sectorDists[4] + 8, side: -1, off: 13.5, kind: 0, scale: 1.15 }, // Iconic Salto de Fafe grandstand R
    { d: sectorDists[4] + 30, side: 1, off: 11.5, kind: 2, scale: 1.0 },
    { d: totalStageLen - 22, side: 1, off: 9.5, kind: 1, scale: 1.0 },   // Finish timing hut
    { d: totalStageLen - 40, side: -1, off: 12.0, kind: 3, scale: 1.0 }, // Finish canopy
    { d: totalStageLen - 12, side: -1, off: 13.0, kind: 0, scale: 1.0 }, // Finish grandstand
  ];
  for (const s of hubStructureDefs) {
    const p = sampleAlong(routeXY, routeCum, s.d);
    const lx = p.tz;
    const lz = -p.tx;
    // Try slightly wider offset if needed to clear road cleanly
    for (let extra = 0; extra <= 8; extra += 2) {
      const sx = p.x + lx * s.side * (s.off + extra);
      const sz = p.z + lz * s.side * (s.off + extra);
      if (minDistToRoads(sx, sz, allRoadSegsXY) > 8.5) {
        // Face road centerline
        const faceYaw = headingXZ(-lx * s.side, -lz * s.side);
        structures.push([r1(sx), r1(sz), r2(faceYaw), s.kind, s.scale]);
        break;
      }
    }
  }

  // Rural timber utility pole lines flanking open ridge sectors
  const poleLines = [];
  for (const [d0, d1, side] of [
    [180, 560, 1],
    [1200, 1650, -1],
    [2400, 2850, 1],
    [4100, 4550, -1],
    [6900, 7400, 1],
    [8700, 9200, -1],
  ]) {
    const line = [];
    for (let d = d0; d <= d1; d += 55) {
      const p = sampleAlong(routeXY, routeCum, d);
      const lx = p.tz;
      const lz = -p.tx;
      const px = p.x + lx * side * 12.5;
      const pz = p.z + lz * side * 12.5;
      if (minDistToRoads(px, pz, allRoadSegsXY) > 7.0) line.push(r1(px), r1(pz));
    }
    if (line.length >= 6) poleLines.push(line);
  }

  // Low gorse & broom scrub flanking the mountain tracks
  const scrub = [];
  for (let d = 40; d < totalStageLen - 40; d += 72) {
    const p = sampleAlong(routeXY, routeCum, d);
    const lx = p.tz;
    const lz = -p.tx;
    for (const side of [-1, 1]) {
      const sx = p.x + lx * side * (6.8 + rand() * 8);
      const sz = p.z + lz * side * (6.8 + rand() * 8);
      if (minDistToRoads(sx, sz, allRoadSegsXY) < 6.0) continue;
      scrub.push([r1(sx), r1(sz), r2(0.8 + rand() * 0.9), r2(0.55 + rand() * 0.6), r2(rand() * 6.2), Math.floor(rand() * 4)]);
    }
  }

  // Write compact src/world/fafeSceneryData.ts (< 40 KB)
  const fmtGrid = (arr, perLine = 4) => {
    const lines = [];
    for (let i = 0; i < arr.length; i += perLine) {
      lines.push('    ' + arr.slice(i, i + perLine).map((x) => JSON.stringify(x)).join(',') + ',');
    }
    return lines.join('\n');
  };
  const fmtFlatNums = (arr, perLine = 16) => {
    const lines = [];
    for (let i = 0; i < arr.length; i += perLine) {
      lines.push('    ' + arr.slice(i, i + perLine).join(',') + ',');
    }
    return lines.join('\n');
  };

  const tsOut = `/**
 * Curated real-world 3D scenery & stage navigation dataset for Rally de Portugal — Fafe.
 * Generated by scripts/build-portugal.mjs for the complete ${(totalStageLen / 1000).toFixed(2)} km WRC SS Fafe stage
 * (Vila Pouca -> Salto da Pedreira -> Confurco -> Lameirinha -> Salto de Fafe -> Malhadouro)
 * in portugal.bin projected world metres (+X = West, +Z = North, origin = [${r5(LON0)}, ${r5(LAT0)}]).
 */

/** [x, z, hubHeightM, bladeRadiusM, yawRad, omegaRadPerSec, initialPhaseRad] */
export type TurbineTuple = readonly [number, number, number, number, number, number, number];

/** [x, z, radiusM, heightM, yawRad, variant(0=dome|1=crag|2=outcrop), tintIdx(0..4)] */
export type BoulderTuple = readonly [number, number, number, number, number, 0 | 1 | 2, 0 | 1 | 2 | 3 | 4];

/** [x, z, roadHeadingRad, clearSpanM, bannerKind(0=START|1=SALTO|2=CONFURCO|3=FINISH)] */
export type GantryTuple = readonly [number, number, number, number, 0 | 1 | 2 | 3];

/**
 * [x, z, facingYawRad, kind, scale]
 * kind: 0=>>>, 1=<<<, 2=SALTO/JUMP, 3=PERIGO, 4=HAIRPIN_L, 5=HAIRPIN_R, 6=CREST, 7=FAFE_BOARD
 */
export type SignTuple = readonly [number, number, number, 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7, number];

/** color: 0 = classic WRC red/white, 1 = hazard yellow/black; cross = side-track closure tape */
export interface TapeRun {
  readonly color: 0 | 1;
  readonly points: readonly number[];
  readonly cross?: boolean;
}

/** [x, z, yawRad, kind(0=hay bale|1=dark tyres|2=white-banded tyres)] */
export type BarrierTuple = readonly [number, number, number, 0 | 1 | 2];

/** [x, z, yawRad, kind(0=grandstand|1=timing hut|2=red/white tent|3=yellow/blue tent), scale] */
export type StructureTuple = readonly [number, number, number, 0 | 1 | 2 | 3, number];

/** Connected polyline of rural timber utility poles: flat [x0, z0, x1, z1, ...] */
export type PoleLine = readonly number[];

/** [x, z, radiusM, heightM, yawRad, tintIdx(0..3)] */
export type ScrubTuple = readonly [number, number, number, number, number, 0 | 1 | 2 | 3];

/** [x, z, label, kind(0=start|1=sector|2=finish)] */
export type StageMarkerTuple = readonly [number, number, string, 0 | 1 | 2];

export interface FafeSceneryData {
  readonly turbines: readonly TurbineTuple[];
  readonly boulders: readonly BoulderTuple[];
  readonly gantries: readonly GantryTuple[];
  readonly signs: readonly SignTuple[];
  readonly tapeRuns: readonly TapeRun[];
  readonly barriers: readonly BarrierTuple[];
  readonly structures: readonly StructureTuple[];
  readonly poleLines: readonly PoleLine[];
  readonly scrub: readonly ScrubTuple[];
  readonly stageRoute?: readonly number[];
  readonly stageMarkers?: readonly StageMarkerTuple[];
}

export const FAFE_SCENERY_DATA: FafeSceneryData = {
  stageRoute: [
${fmtFlatNums(stageRouteFlat, 16)}
  ],
  stageMarkers: [
${fmtGrid(stageMarkers, 2)}
  ],
  turbines: [
${fmtGrid(turbines, 3)}
  ],
  boulders: [
${fmtGrid(boulders, 4)}
  ],
  gantries: [
${fmtGrid(gantries, 3)}
  ],
  signs: [
${fmtGrid(signs, 4)}
  ],
  tapeRuns: [
${tapeRuns.map((t) => `    ${JSON.stringify(t)},`).join('\n')}
  ],
  barriers: [
${fmtGrid(sceneryBarriers, 4)}
  ],
  structures: [
${fmtGrid(structures, 3)}
  ],
  poleLines: [
${poleLines.map((l) => `    ${JSON.stringify(l)},`).join('\n')}
  ],
  scrub: [
${fmtGrid(scrub, 4)}
  ],
};
`;

  const tsPath = path.join(ROOT, 'src/world/fafeSceneryData.ts');
  writeFileSync(tsPath, tsOut);
  console.log(
    `   Wrote ${tsPath}: ${(Buffer.byteLength(tsOut) / 1024).toFixed(1)} KB (limit 40 KB) | routePts=${simplifiedRoute.length}, turbines=${turbines.length}, boulders=${boulders.length}, gantries=${gantries.length}, signs=${signs.length}, tapeRuns=${tapeRuns.length}, barriers=${sceneryBarriers.length}, structures=${structures.length}, poleLines=${poleLines.length}, scrub=${scrub.length}`,
  );

  // -------------------------------------------------------------------------
  // 7. Write carmap JSON & Compile public/maps/portugal.bin
  // -------------------------------------------------------------------------
  const carmap = {
    format: 'carmap',
    version: 1,
    name: 'Rally de Portugal — Fafe',
    credit: 'OpenStreetMap (ODbL) · AWS Terrarium · WRC SS Fafe 11.2 km',
    look: 'village',
    area: AREA,
    start: { at: [r5(startLonLat[0]), r5(startLonLat[1])], heading: r1(startHeadingDeg) },
    roads,
    areas,
    buildings,
    trees,
    barriers,
    labels,
    relief: { area: RELIEF_BOX, columns: reliefCols, rows: reliefRows, heights: reliefList },
    horizon: { area: HORIZON_BOX, columns: horCols, rows: horRows, heights: horList },
  };

  const carmapPath = path.join(SCRATCH_DIR, 'portugal.carmap');
  writeFileSync(carmapPath, JSON.stringify(carmap));
  console.log(`4) Wrote ${carmapPath} (${(readFileSync(carmapPath).length / 1e6).toFixed(2)} MB)`);

  console.log('5) Compiling public/maps/portugal.bin via carmap.ts build() + cityFile.ts encode()...');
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
    const { Terrain } = await server.ssrLoadModule('/src/world/relief.ts');
    const warnings = [];
    const t0 = Date.now();
    const cityMap = build(carmap, (w) => warnings.push(w));

    // Add 750 scenic Minho village backdrop houses grounded directly on cityMap.horizon world Y
    const horTerrain = cityMap.horizon ? new Terrain(cityMap.horizon) : null;
    const [bx0, bz0, bx1, bz1] = cityMap.bounds;
    const backdrop = [];
    const VILLAGE_CENTERS = [
      [bx1 + 1400, bz0 - 900, 140],   // Fafe town (SW)
      [bx0 - 900, bz0 - 800, 90],     // Moreira do Rei (SE)
      [bx0 - 1100, bz1 + 700, 90],    // Aboim (NE)
      [bx1 + 950, bz1 + 950, 95],     // Queimadela / Lagoa (NW)
      [bx1 + 1200, 200, 80],          // Seidoes (W)
      [bx0 - 1000, -100, 80],         // Montelongo (E)
      [0, bz1 + 1200, 80],            // Pedraido (N)
      [0, bz0 - 1100, 80],            // Revelhe (S)
    ];
    for (const [vx, vz, count] of VILLAGE_CENTERS) {
      for (let i = 0; i < count; i++) {
        const ang = rand() * Math.PI * 2;
        const rad = 60 + Math.sqrt(rand()) * 650;
        const x = vx + Math.cos(ang) * rad;
        const z = vz + Math.sin(ang) * rad;
        if (x >= bx0 - 150 && x <= bx1 + 150 && z >= bz0 - 150 && z <= bz1 + 150) continue;
        if (!horTerrain || x <= horTerrain.x0 + 40 || x >= horTerrain.x1 - 40 || z <= horTerrain.z0 + 40 || z >= horTerrain.z1 - 40) continue;
        const y = horTerrain.at(x, z);
        const w = r1(8 + rand() * 12);
        const d = r1(7 + rand() * 10);
        const h = r1(5 + rand() * 7);
        backdrop.push({
          x: r1(x),
          y0: r1(y - 2.5),
          y1: r1(y + h),
          z: r1(z),
          w,
          d,
          a: r2(rand() * Math.PI),
          c: pick(WALL_COLORS),
          r: pick(['#a95535', '#9c4c2f', '#b5613d']),
        });
      }
    }
    cityMap.backdrop = backdrop;

    const dt = ((Date.now() - t0) / 1000).toFixed(2);
    for (const w of warnings) console.log('   Warn:', w);
    const encoded = encode(cityMap);
    const jsonBytes = Buffer.from(JSON.stringify(encoded));
    const gzBytes = gzipSync(jsonBytes, { level: 9 });
    const binPath = path.join(ROOT, 'public/maps/portugal.bin');
    writeFileSync(binPath, gzBytes);
    console.log(
      `6) Compiled ${binPath} in ${dt}s: ${(gzBytes.length / 1e6).toFixed(2)} MB gzipped (${(jsonBytes.length / 1e6).toFixed(2)} MB raw JSON)`,
    );
    console.log(
      `   Summary: bounds=[${cityMap.bounds.join(', ')}], start=(${cityMap.start.x}, ${cityMap.start.z}, h=${cityMap.start.heading.toFixed(3)}), streets=${cityMap.streets.length}, buildings=${cityMap.buildings.filter((b) => b.s !== 'wall').length}, trees=${cityMap.trees.length}, backdrop=${cityMap.backdrop?.length ?? 0}`,
    );
  } finally {
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
