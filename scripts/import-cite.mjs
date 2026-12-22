/**
 * Turns raw OpenStreetMap data (data/cite.osm.json.gz) into the game map public/maps/cite.bin.
 * Run with: npm run map
 *
 * Game axes: +X is west, +Z is north, +Y up. Street level is y = 0.
 * Map data (c) OpenStreetMap contributors, ODbL.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import ClipperLib from 'clipper-lib';
import { encode, wallThickness } from '../src/world/cityFile.ts';

const LAT = 48.8549;
const LON = 2.347;
const REACH = 190; // metres of river and opposite bank kept around the island
const LEVEL = { lowerQuay: -5.5, water: -8 };

// --- Read elements. The file lists some twice, the second time without tags.
const elements = new Map();
for (const e of JSON.parse(gunzipSync(readFileSync(new URL('../data/cite.osm.json.gz', import.meta.url)))).elements) {
  const key = e.type + e.id;
  if (!elements.has(key) || (e.tags && !elements.get(key).tags)) elements.set(key, e);
}
const all = [...elements.values()];
const node = (id) => elements.get('node' + id);
const way = (id) => elements.get('way' + id);
const project = (n) => [-(n.lon - LON) * 111320 * Math.cos((LAT * Math.PI) / 180), (n.lat - LAT) * 111220];
const line = (w) => w.nodes.map(node).filter(Boolean).map(project);
const east = ([e, n]) => [-e, n]; // for coordinates written as [east, north]

// --- Clipper helpers. Polygons are arrays of rings; ring 0 is the outside.
const S = 1000;
const { Clipper, ClipperOffset, ClipType: CT, PolyType: PT, PolyFillType: PF, JoinType: JT, EndType: ET, PolyTree, JS } = ClipperLib;
const toC = (ring) => ring.map(([x, z]) => ({ X: Math.round(x * S), Y: Math.round(z * S) }));
const fromC = (path) => path.map((p) => [p.X / S, p.Y / S]);
function clip(type, subject, other = []) {
  const c = new Clipper();
  c.AddPaths(subject, PT.ptSubject, true);
  if (other.length) c.AddPaths(other, PT.ptClip, true);
  const out = [];
  c.Execute(type, out, PF.pftNonZero, PF.pftNonZero);
  return Clipper.CleanPolygons(out, 0.02 * S).filter((p) => p.length > 2);
}
const union = (a, b = []) => clip(CT.ctUnion, a, b);
const minus = (a, b) => (a.length ? clip(CT.ctDifference, a, b) : []);
const inter = (a, b) => (a.length && b.length ? clip(CT.ctIntersection, a, b) : []);
function grow(paths, d, join = JT.jtRound) {
  const o = new ClipperOffset(3, 0.03 * S);
  o.AddPaths(paths, join, ET.etClosedPolygon);
  const out = [];
  o.Execute(out, d * S);
  return out;
}
function thick(lines, width, end = ET.etOpenRound) {
  const o = new ClipperOffset(2, 0.05 * S);
  o.AddPaths(lines.map(toC), JT.jtRound, end);
  const out = [];
  o.Execute(out, (width / 2) * S);
  return out;
}
function polygons(paths) {
  const c = new Clipper();
  c.AddPaths(paths, PT.ptSubject, true);
  const tree = new PolyTree();
  c.Execute(CT.ctUnion, tree, PF.pftNonZero, PF.pftNonZero);
  return JS.PolyTreeToExPolygons(tree).map((p) => [fromC(p.outer), ...p.holes.map(fromC)]).filter((p) => p[0].length > 2);
}
const orient = (ring) => (Clipper.Orientation(toC(ring)) ? ring : [...ring].reverse());
const area = (ring) => Math.abs(Clipper.Area(toC(ring))) / S / S;
const open = (ring) => {
  const [a, b] = [ring[0], ring[ring.length - 1]];
  return Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.01 ? ring.slice(0, -1) : ring;
};
const inside = ([x, z], ring) => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i], ring[j]];
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
};
/** Edges sorted into rows, so a point is only tested against the few edges level with it. */
const rows = new WeakMap();
const ROW = 4;
function insideAny([x, z], paths) {
  let index = rows.get(paths);
  if (!index) {
    rows.set(paths, (index = new Map()));
    for (const ring of paths.map(fromC)) {
      ring.forEach((a, i) => {
        const e = [...a, ...ring[(i + 1) % ring.length]];
        for (let k = Math.floor(Math.min(e[1], e[3]) / ROW); k <= Math.floor(Math.max(e[1], e[3]) / ROW); k++) {
          if (!index.has(k)) index.set(k, []);
          index.get(k).push(e);
        }
      });
    }
  }
  let c = false;
  for (const [ax, az, bx, bz] of index.get(Math.floor(z / ROW)) ?? []) {
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) c = !c;
  }
  return c;
}

/** Join a relation's member ways into closed rings. */
function rings(members, role) {
  const parts = members.filter((m) => m.type === 'way' && (m.role || 'outer') === role && way(m.ref)).map((m) => [...way(m.ref).nodes]);
  const done = [];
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
    if (ring.length > 3) done.push(open(ring.map(node).filter(Boolean).map(project)));
  }
  return done;
}
/** Any area element as clipper paths (holes reversed). */
function areaOf(e) {
  if (e.type === 'way') {
    if (e.nodes.length < 4 || e.nodes[0] !== e.nodes[e.nodes.length - 1]) return [];
    return [toC(orient(open(line(e))))];
  }
  const outer = rings(e.members, 'outer').map((r) => toC(orient(r)));
  const inner = rings(e.members, 'inner').map((r) => toC(orient(r)));
  return inner.length ? minus(outer, inner) : union(outer);
}
const areas = all.filter((e) => e.type !== 'node' && e.tags);
const areasWith = (test) => areas.filter((e) => test(e.tags) && (e.type === 'way' || e.tags.type === 'multipolygon')).flatMap(areaOf);

// --- Extent, water and land levels
const box = (x0, z0, x1, z1) => [toC([[x0, z0], [x1, z0], [x1, z1], [x0, z1]])];
const bbox = box(-620, -540, 700, 520); // what the downloaded data covers
const horizon = box(-1700, -1700, 1700, 1700); // plain ground beyond it
const island = areaOf(way(55693529));
const region = inter(grow(island, REACH), bbox);
const river = inter(areaOf(elements.get('relation2191006')), horizon);

const bridges = [
  // id, name, rise in the middle, arches
  [53574149, 'Pont Neuf', 1.0, 5], [53574164, 'Pont Neuf', 1.2, 7], [53582123, 'Pont au Change', 0.6, 3],
  [78327541, 'Pont Notre-Dame', 0.6, 3], [78327546, "Pont d'Arcole", 0.7, 1], [78328158, 'Pont Saint-Michel', 0.6, 3],
  [78328159, 'Petit-Pont', 0.4, 1], [78329744, 'Pont au Double', 0.6, 1], [78329745, "Pont de l'Archevêché", 0.5, 3],
  [78329825, 'Pont Saint-Louis', 0.3, 1], [145298932, 'Pont Louis-Philippe', 0.6, 3], [176396893, 'Pont des Arts', 0.3, 7],
  [183595692, 'Pont de la Tournelle', 0.5, 3],
].map(([id, name, rise, arches]) => {
  const paths = areaOf(way(id));
  const ring = fromC(paths[0]);
  // Main axis from the second moments of the outline
  const n = ring.length;
  const cx = ring.reduce((s, p) => s + p[0], 0) / n;
  const cz = ring.reduce((s, p) => s + p[1], 0) / n;
  // Follow the longest way that crosses it
  let best = [0, 0];
  for (const w of all) {
    if (w.type !== 'way' || !w.tags?.highway || !w.tags.bridge) continue;
    const pts = line(w);
    if (!inside(pts[Math.floor(pts.length / 2)], ring) && !inside([(pts[0][0] + pts.at(-1)[0]) / 2, (pts[0][1] + pts.at(-1)[1]) / 2], ring)) continue;
    const d = [pts.at(-1)[0] - pts[0][0], pts.at(-1)[1] - pts[0][1]];
    if (Math.hypot(...d) > best[1]) best = [Math.atan2(d[1], d[0]), Math.hypot(...d)];
  }
  const dir = [Math.cos(best[0]), Math.sin(best[0])];
  const along = ring.map(([x, z]) => (x - cx) * dir[0] + (z - cz) * dir[1]);
  const across = ring.map(([x, z]) => (x - cx) * dir[1] - (z - cz) * dir[0]);
  const mid = (Math.max(...across) + Math.min(...across)) / 2;
  const at = (t) => [cx + dir[0] * t + dir[1] * mid, cz + dir[1] * t - dir[0] * mid];
  const [t0, t1] = [Math.min(...along), Math.max(...along)];
  let [left, right] = [-1e9, 1e9];
  for (let k = 0.25; k <= 0.76; k += 0.05) {
    const c = at(t0 + (t1 - t0) * k);
    const cut = inter(paths, [toC(orient([[-1, -60], [1, -60], [1, 60], [-1, 60]].map(([u, v]) => [c[0] + dir[0] * u * 0.2 + dir[1] * v, c[1] + dir[1] * u * 0.2 - dir[0] * v])))]).flatMap(fromC);
    const v = cut.map(([x, z]) => (x - c[0]) * dir[1] - (z - c[1]) * dir[0]);
    left = Math.max(left, Math.min(...v));
    right = Math.min(right, Math.max(...v));
  }
  const shift = (left + right) / 2;
  const end = (t) => { const c = at(t); return [c[0] + dir[1] * shift, c[1] - dir[0] * shift]; };
  return { name, rise, arches, paths, dir, a: end(t0), b: end(t1), width: right - left };
});
const decks = union(bridges.flatMap((b) => b.paths));

// The lower quays lie outside this line of retaining walls [east, north]
const retaining = [
  [2, -175], [-8.4, -152.8], [-75, -115], [-142.1, -78.9], [-172.9, -62.5], [-187, -52.9], [-230, -20], [-291.3, 34], [-350, 112], [-416.7, 201.7],
  [-446, 216], [-462, 247], [-452, 262], [-425, 262], [-385.4, 252.3], [-330, 241], [-273.5, 229.9], [-262, 245],
].map(east);
const pieces = polygons(minus(island, thick([retaining], 0.1)));
const upperPiece = pieces.reduce((a, b) => (area(b[0]) > area(a[0]) ? b : a));
const lower = minus(pieces.filter((p) => p !== upperPiece).flatMap((p) => p.map((r) => toC(r))), []);
const dry = minus(minus(horizon, river), island);
const land = union([...upperPiece.map(toC), ...dry]);
const seal = (paths) => grow(grow(paths, 2.5, JT.jtMiter), -2.5, JT.jtMiter); // hairline gaps between bridges and quays
const street = inter(seal(union(land, decks)), region);
const backdrop = minus(land, region);

// --- Buildings
const num = (v) => (v === undefined ? undefined : Number.parseFloat(v));
const usable = (t) => !(num(t.layer) < 0 || t.location === 'underground' || t['building:part'] === 'no' || t.demolished);
const centre = (ring) => [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
let seed = 11;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

const outlines = [];
const parts = [];
for (const e of areas) {
  const t = e.tags;
  if (!usable(t)) continue;
  if (e.type === 'relation' && t.type !== 'multipolygon') continue;
  if (!(t.building && t.building !== 'no') && !t['building:part']) continue;
  for (const p of polygons(areaOf(e))) {
    if (area(p[0]) < 0.3 || !insideAny(p[0][0], bbox)) continue;
    (t.building && t.building !== 'no' ? outlines : parts).push({ id: e.type[0] + e.id, t, p, area: area(p[0]) });
  }
}
const CIVIC = new Set(['government', 'civic', 'hospital', 'office', 'public', 'school', 'university', 'townhall', 'guardhouse', 'museum', 'theatre']);
for (const o of outlines) {
  const t = o.t;
  const gothic = o.id === 'w201611261' || /Sainte-Chapelle/.test(t.name ?? '') || ['church', 'cathedral', 'chapel'].includes(t.building);
  const e = -centre(o.p[0])[0];
  o.style = gothic ? 'gothic' : CIVIC.has(t.building) || o.area > 2600 || /Palais|Préfecture|Tribunal|Hôtel de ville/i.test(t.name ?? '') ? 'civic' : e > 140 && insideAny(centre(o.p[0]), island) ? 'old' : random() < 0.35 ? 'old' : 'haussmann';
  o.levels = num(t['building:levels']);
  o.tint = t['building:colour'];
}
for (const part of parts) {
  const c = centre(part.p[0]);
  part.parent = outlines.find((o) => inside(c, o.p[0])) ?? outlines.find((o) => part.p[0].some((q) => inside(q, o.p[0])));
  if (part.parent) (part.parent.parts ??= []).push(part);
  part.style = part.parent?.style ?? 'civic';
  part.tint = part.t['building:colour'] ?? part.parent?.tint;
}
// The cathedral's own outline is a low plinth; its parts carry the shape.
const drawn = [
  ...outlines.filter((o) => !o.parts || o.parts.reduce((s, q) => s + (num(q.t.min_height) > 3 ? 0 : q.area), 0) < o.area * 0.45),
  ...parts,
];

/** Largest inward offset that leaves something. */
function inradius(paths) {
  let lo = 0;
  let hi = 40;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    if (grow(paths, -mid, JT.jtMiter).some((p) => Math.abs(Clipper.Area(p)) > 0.05 * S * S)) lo = mid;
    else hi = mid;
  }
  return lo;
}
const r2 = (v) => Math.round(v * 100) / 100;
/** Roof as flat-in-plan faces: rings of [x, y, z]. */
function roofFaces(p, y0, shape, h, t) {
  const paths = p.map(toC);
  const outer = p[0];
  const flat = (rings, y) => [rings.map((r) => r.map(([x, z]) => [x, y, z]))];
  if (h < 0.15 || shape === 'flat') return { faces: flat(p, y0) };
  // Sloped in steps: each step is the ring between one outline and the next smaller one
  const stepped = (levels) => {
    const faces = [];
    let from = paths;
    let y = y0;
    for (const [inset, top] of levels) {
      const to = grow(paths, -inset, JT.jtMiter);
      if (!to.length) break;
      const high = new Set(to.flat().map((q) => q.X + ',' + q.Y));
      const c = new Clipper();
      c.AddPaths(from, PT.ptSubject, true);
      c.AddPaths(to, PT.ptClip, true);
      const tree = new PolyTree();
      c.Execute(CT.ctDifference, tree, PF.pftNonZero, PF.pftNonZero);
      for (const q of JS.PolyTreeToExPolygons(tree)) {
        faces.push([q.outer, ...q.holes].map((r) => r.map((v) => [v.X / S, high.has(v.X + ',' + v.Y) ? top : y, v.Y / S])));
      }
      from = to;
      y = top;
    }
    for (const q of polygons(from)) faces.push(...flat(q, y));
    return { faces };
  };
  const [cx, cz] = centre(outer);
  if (['pyramidal', 'cone', 'spire', 'onion'].includes(shape) && p.length === 1) {
    return { faces: outer.map((a, i) => { const b = outer[(i + 1) % outer.length]; return [[[a[0], y0, a[1]], [b[0], y0, b[1]], [cx, y0 + h, cz]]]; }), solid: true };
  }
  if (shape === 'dome' && p.length === 1) {
    const faces = [];
    const N = 5;
    const ring = (k) => outer.map(([x, z]) => { const a = (k / N) * Math.PI * 0.5; const c = Math.cos(a); return [cx + (x - cx) * c, y0 + h * Math.sin(a), cz + (z - cz) * c]; });
    for (let k = 0; k < N; k++) {
      const [lo, hi] = [ring(k), ring(k + 1)];
      lo.forEach((a, i) => { const j = (i + 1) % lo.length; faces.push(k === N - 1 ? [[a, lo[j], hi[i]]] : [[a, lo[j], hi[j], hi[i]]]); });
    }
    return { faces, solid: true };
  }
  if (['gabled', 'round', 'skillion', 'half-hipped'].includes(shape)) {
    // Direction along the ridge
    let dir = [1, 0];
    let longest = 0;
    outer.forEach((a, i) => {
      const b = outer[(i + 1) % outer.length];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l > longest) { longest = l; dir = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; }
    });
    const bearing = num(t['roof:direction']);
    if (Number.isFinite(bearing)) {
      const a = (bearing * Math.PI) / 180; // downhill compass direction
      dir = [Math.cos(a), Math.sin(a)]; // perpendicular to downhill (-sin, cos)
    } else {
      const span = (d) => { const v = outer.map(([x, z]) => x * d[0] + z * d[1]); return Math.max(...v) - Math.min(...v); };
      const other = [-dir[1], dir[0]];
      if ((span(other) > span(dir)) !== (t['roof:orientation'] === 'across')) dir = other;
    }
    const off = ([x, z]) => x * -dir[1] + z * dir[0];
    const v = outer.map(off);
    const [lo, hi] = [Math.min(...v), Math.max(...v)];
    const steps = shape === 'round' ? 6 : shape === 'skillion' ? 1 : 2;
    const height = (q) => {
      const s = (off(q) - lo) / (hi - lo || 1);
      if (shape === 'skillion') return y0 + h * (Number.isFinite(bearing) ? 1 - s : s);
      const e = Math.abs(2 * s - 1);
      return y0 + h * (shape === 'round' ? Math.sqrt(Math.max(0, 1 - e * e)) : 1 - e);
    };
    const faces = [];
    const cuts = [];
    for (let k = 0; k < steps; k++) {
      const [a, b] = [lo + ((hi - lo) * k) / steps, lo + ((hi - lo) * (k + 1)) / steps];
      if (k) cuts.push(a);
      const corner = (s, u) => [dir[0] * s - dir[1] * u, dir[1] * s + dir[0] * u];
      const far = 5000;
      for (const q of polygons(inter(paths, [toC(orient([corner(-far, a), corner(far, a), corner(far, b), corner(-far, b)]))]))) {
        faces.push(q.map((r) => r.map((c) => [c[0], height(c), c[1]])));
      }
    }
    // Walls must follow the slope, so they need a point wherever a fold crosses them
    const wall = p.map((r) => r.flatMap((a, i) => {
      const b = r[(i + 1) % r.length];
      const [oa, ob] = [off(a), off(b)];
      const extra = cuts.filter((c) => (c - oa) * (c - ob) < -1e-6).map((c) => (c - oa) / (ob - oa)).sort((m, n) => m - n);
      return [a, ...extra.map((s) => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s])];
    }));
    return { faces, wall, tops: wall.map((r) => r.map(height)) };
  }
  const inner = inradius(paths);
  if (shape === 'hipped' || shape === 'half-hipped') return stepped([[inner * 0.95, y0 + h]]);
  // Mansard and the like: steep slate, then a shallow zinc cap
  const inset = Math.min(1.5, inner * 0.45);
  return stepped([[inset, y0 + h * 0.8], [Math.min(inner * 0.9, 6), y0 + h]]);
}

const buildings = [];
for (const b of drawn) {
  const { t, p } = b;
  const kind = t['building:part'] ?? t.building;
  const levels = num(t['building:levels']) ?? b.levels ?? b.parent?.levels;
  const boat = insideAny(centre(p[0]), river) && !insideAny(centre(p[0]), island) && !insideAny(centre(p[0]), decks);
  const roofLevels = num(t['roof:levels']) ?? 0;
  const inner = inradius(p.map(toC));
  const plain = b.area > 45 && inner > 2.5;
  let shape = t['roof:shape'] ?? (b.t.building && plain && !['roof', 'kiosk', 'service', 'bandstand'].includes(kind) ? 'mansard' : 'flat');
  if (['many', 'gambrel', 'saltbox'].includes(shape)) shape = 'mansard';
  let roof = num(t['roof:height']);
  let y1 = num(t.height);
  if (roof === undefined) {
    roof = shape === 'flat' ? 0 : shape === 'dome' ? inner : shape === 'skillion' ? Math.min(inner, 2) : shape === 'mansard' ? 3.4 + 2.6 * Math.max(0, roofLevels - 1) : Math.min(inner * 1.1, 8);
    if (y1 !== undefined) roof = Math.min(roof, y1 * 0.5);
  }
  if (y1 === undefined) {
    if (levels) y1 = levels * 3.15 + 0.8 + roof;
    else if (['roof', 'kiosk', 'service', 'bandstand', 'toilets'].includes(kind) || (b.area < 45 && !b.parent)) y1 = 3.2 + roof;
    else y1 = (b.style === 'civic' ? 17 : 15) + roof;
  }
  let y0 = num(t.min_height) ?? (num(t['building:min_level']) ?? 0) * 3.15;
  if (kind === 'roof' && !y0) y0 = Math.max(2.6, y1 - 0.4);
  if (boat) [y0, y1, roof, shape] = [LEVEL.water, LEVEL.water + 4.2, 0, 'flat'];
  if (y1 - y0 < 0.2) continue;
  const eaves = Math.max(y0, y1 - roof);
  // Merge nearly straight corners; it saves triangles and makes clean collision walls
  const simple = p.map((r) => fromC(Clipper.CleanPolygon(toC(r), 0.12 * S))).filter((r) => r.length > 2);
  if (!simple.length) continue;
  const made = roofFaces(simple, eaves, shape, y1 - eaves, t);
  const wall = made.wall ?? simple;
  const round = (r) => r.flat().map(r2);
  buildings.push({
    s: b.style, y0: r2(y0), y1: r2(eaves), p: wall.map(round),
    ...(made.tops && { t: made.tops.map((r) => r.map(r2)) }),
    r: made.faces.map((f) => f.map(round)),
    ...(shape === 'mansard' && { m: 1 }),
    ...(b.tint && { c: b.tint }),
    ...(y0 < 2 && !boat && { solid: 1 }),
  });
}

// --- Streets
const WIDTH = { primary: 7, secondary: 7, tertiary: 6.5, residential: 6, living_street: 4.6, service: 3.8, unclassified: 6 };
const roads = [];
for (const w of all) {
  const t = w.tags;
  if (w.type !== 'way' || !t || !WIDTH[t.highway] || t.area === 'yes') continue;
  if (t.tunnel || num(t.layer) < 0 || /Parc Rives de Seine/.test(t.name ?? '') || /Parking/.test(t.name ?? '')) continue;
  const lanes = num(t.lanes);
  const oneway = t.oneway === 'yes';
  let width = num(t.width);
  if (!(width > 2.8)) width = Math.max(WIDTH[t.highway], (lanes ?? 0) * 3.1 + (t.highway === 'residential' ? 2 : 0.4));
  if (!oneway && !lanes) width = Math.max(width, 5.5);
  roads.push({ name: t.name, kind: t.highway, sett: ['sett', 'cobblestone', 'unhewn_cobblestone'].includes(t.surface), lanes, oneway, width, pts: line(w), nodes: w.nodes, bridge: !!t.bridge });
}
const footprint = union(buildings.filter((b) => b.solid).map((b) => { const r = []; for (let i = 0; i < b.p[0].length; i += 2) r.push([b.p[0][i], b.p[0][i + 1]]); return toC(orient(r)); }));
const kept = inter(street, grow(street, -0.9)); // leave room for the parapets
const lay = (list) => {
  const raw = union(list.flatMap((r) => thick([r.pts], r.width)));
  const closed = grow(grow(raw, 1.4), -1.4); // swallow slivers between twin carriageways
  return inter(minus(closed, grow(footprint, 1.1)), kept);
};
const opened = (paths, d) => grow(grow(paths, -d), d);
const asphalt = opened(lay(roads.filter((r) => !r.sett)), 0.5);
const sett = opened(minus(lay(roads.filter((r) => r.sett)), asphalt), 0.4);
const carriage = union(asphalt, sett);
const kerb = inter(minus(grow(carriage, 0.28), carriage), street);
const free = minus(street, union(carriage, kerb));
const grass = inter(areasWith((t) => t.landuse === 'grass' || t.landuse === 'flowerbed' || t.natural === 'scrub' || t.natural === 'wood'), free);
const park = minus(inter(areasWith((t) => t.leisure === 'park' || t.leisure === 'garden'), free), grass);
const plaza = minus(inter(areasWith((t) => (t.highway === 'pedestrian' && (t.area === 'yes' || t.type === 'multipolygon')) || t.place === 'square'), free), union(grass, park));
const walk = opened(minus(free, union(union(grass, park), plaza)), 0.05);

// Bridge decks are humped, so their surfaces are cut into strips that can bend
const strips = bridges.flatMap((b) => {
  const L = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
  const n = Math.ceil(L / 3);
  const side = [b.dir[1] * 60, -b.dir[0] * 60];
  return Array.from({ length: n }, (_, i) => {
    const at = (k) => [b.a[0] + ((b.b[0] - b.a[0]) * k) / n, b.a[1] + ((b.b[1] - b.a[1]) * k) / n];
    const [p, q] = [at(i), at(i + 1)];
    return inter([toC(orient([[p[0] - side[0], p[1] - side[1]], [q[0] - side[0], q[1] - side[1]], [q[0] + side[0], q[1] + side[1]], [p[0] + side[0], p[1] + side[1]]]))], b.paths);
  });
});
const flatten = (p) => p.map((r) => r.flat().map(r2));
const surfaces = [];
for (const [k, paths] of Object.entries({ asphalt, sett, kerb, grass, park, plaza, walk })) {
  for (const p of polygons(minus(paths, decks))) surfaces.push({ k, p: flatten(p) });
  const onDeck = inter(paths, decks);
  for (const s of strips) for (const p of polygons(inter(onDeck, s))) surfaces.push({ k, p: flatten(p) });
}
for (const p of polygons(lower)) surfaces.push({ k: 'lower', p: flatten(p) });
for (const p of polygons(backdrop)) surfaces.push({ k: 'backdrop', p: flatten(p) });
// A sheet just below everything, so no light shows through between pieces
for (const p of polygons(minus(street, decks))) surfaces.push({ k: 'base', p: flatten(p) });

// --- Edges: parapets wherever street level drops away, and the quay walls below them
const nearDeck = grow(decks, 0.4);
const landOnly = grow(land, 0.05);
const edges = [];
for (const ring of polygons(street).flat()) {
  let run = null;
  const flush = () => { if (run && run.pts.length > 1) edges.push({ bridge: run.bridge, pts: run.pts.flat().map(r2) }); run = null; };
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.02) continue;
    const n = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len]; // outward for counter-clockwise rings
    const out = [mid[0] + n[0] * 0.6, mid[1] + n[1] * 0.6];
    // Not an edge if there is street or backdrop ground on the other side
    if (insideAny(out, land) || !insideAny(out, horizon)) { flush(); continue; }
    const bridge = insideAny(mid, nearDeck) && !insideAny([mid[0] + n[0] * -1, mid[1] + n[1] * -1], landOnly) ? 1 : 0;
    // Split long bridge edges so they follow the hump
    const steps = insideAny(mid, nearDeck) ? Math.ceil(len / 3) : 1;
    if (!run || run.bridge !== bridge) { flush(); run = { bridge, pts: [a] }; }
    for (let s = 1; s <= steps; s++) run.pts.push([a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps]);
  }
  flush();
}
const lowerEdges = polygons(lower).flat().map((r) => [...r, r[0]].flat().map(r2));

// --- Street furniture
const onStreet = (p) => insideAny(p, street);
const points = (test) => all.filter((e) => e.type === 'node' && e.tags && test(e.tags)).map(project);
const clear = (p) => !insideAny(p, footprint) && !insideAny(p, carriage);
const trees = [];
for (const e of all) {
  if (e.type === 'node' && e.tags?.natural === 'tree') trees.push([...project(e), num(e.tags.height) ?? 0]);
  if (e.type === 'way' && e.tags?.natural === 'tree_row') {
    const pts = line(e);
    for (let i = 1; i < pts.length; i++) {
      const [a, b] = [pts[i - 1], pts[i]];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let s = 0; s < l; s += 8) trees.push([a[0] + ((b[0] - a[0]) * s) / l, a[1] + ((b[1] - a[1]) * s) / l, 0]);
    }
  }
}
const lowerRing = polygons(lower);
const level = (p) => (onStreet(p) ? (clear(p) ? 0 : null) : lowerRing.some((q) => inside(p, q[0])) ? LEVEL.lowerQuay : null);
const treesOut = trees.map(([x, z, h]) => ({ x, z, h, y: level([x, z]) })).filter((q) => q.y !== null).map((q) => [r2(q.x), r2(q.y), r2(q.z), q.h || r2(8 + random() * 5)]);
const lamps = points((t) => t.highway === 'street_lamp').filter((p) => onStreet(p) && clear(p));
const benches = points((t) => t.amenity === 'bench').filter((p) => onStreet(p) && clear(p));
const bollards = points((t) => t.barrier === 'bollard').filter((p) => onStreet(p) && clear(p));
const barriers = { fence: [], hedge: [] };
for (const w of all) {
  if (w.type !== 'way' || !barriers[w.tags?.barrier]) continue;
  const pts = line(w);
  if (pts.every((p) => onStreet(p) && !insideAny(p, carriage))) barriers[w.tags.barrier].push(pts.flat().map(r2));
}

// Walk along each street for crossings, lane lines, parked cars and bollards
const crossings = [];
const dashes = [];
const cars = [];
const isIsland = (p) => insideAny(p, island);
const signals = new Set(all.filter((e) => e.type === 'node' && e.tags?.highway === 'crossing').map((e) => e.id));
const NARROW = /Chanoinesse|Ursins|Colombe|Chantres|Massillon|Cloître/;
for (const r of roads) {
  const L = [];
  for (let i = 1; i < r.pts.length; i++) {
    const [a, b] = [r.pts[i - 1], r.pts[i]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > 0.01) L.push({ a, b, len, d: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] });
  }
  const stops = [];
  r.nodes.forEach((id, i) => {
    if (!signals.has(id) || !node(id) || r.kind === 'service') return;
    const p = project(node(id));
    if (!onStreet(p) || !insideAny(p, asphalt)) return;
    stops.push(p);
    const q = r.pts[Math.min(i + 1, r.pts.length - 1)];
    const o = r.pts[Math.max(i - 1, 0)];
    if (!crossings.some((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) < 2.5)) crossings.push([...p, Math.atan2(q[0] - o[0], q[1] - o[1]), r.width]);
  });
  const free = (p, d) => stops.every((s) => Math.hypot(s[0] - p[0], s[1] - p[1]) > d);
  let next = 5;
  let run = 0;
  for (const s of L) {
    const heading = Math.atan2(s.d[0], s.d[1]);
    const right = [-s.d[1], s.d[0]]; // +X is west, so this is the right-hand side
    if ((r.lanes ?? 1) >= 2 && !r.sett && r.kind !== 'service') {
      for (let k = 1; k < r.lanes; k++) {
        const o = (k / r.lanes - 0.5) * r.width;
        for (let u = 1.5; u < s.len - 1.5; u += 6) {
          const p = [s.a[0] + s.d[0] * u + right[0] * o, s.a[1] + s.d[1] * u + right[1] * o];
          if (free(p, 6) && insideAny(p, asphalt)) dashes.push([...p, heading]);
        }
      }
    }
    for (; next < run + s.len; next += 5.9 + random()) {
      const u = next - run;
      const at = (o) => [s.a[0] + s.d[0] * u + right[0] * o, s.a[1] + s.d[1] * u + right[1] * o];
      const p = at(r.width / 2 - 1.05);
      if (r.kind === 'residential' && r.width >= 5.8 && !r.bridge && random() < 0.42 && isIsland(p) && free(p, 9)) {
        const corners = [[-0.95, -2.3], [0.95, -2.3], [0.95, 2.3], [-0.95, 2.3]].map(([x, z]) => [p[0] + right[0] * x + s.d[0] * z, p[1] + right[1] * x + s.d[1] * z]);
        if (corners.every((c) => insideAny(c, asphalt)) && roads.every((o) => o === r || o.pts.every((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) > 6)) && cars.every((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) > 5.4)) cars.push([...p, heading]);
      }
    }
    if (NARROW.test(r.name ?? '')) {
      for (let u = 2; u < s.len - 2; u += 3) {
        for (let o = 1.5; o < 5; o += 0.1) {
          const p = [s.a[0] + s.d[0] * u + right[0] * o, s.a[1] + s.d[1] * u + right[1] * o];
          if (insideAny(p, carriage)) continue;
          const post = [p[0] + right[0] * 0.35, p[1] + right[1] * 0.35];
          if (clear(post) && onStreet(post) && free(post, 4)) bollards.push(post);
          break;
        }
      }
    }
    run += s.len;
  }
}

// Hoardings where the modelled area ends on dry land
const hoardings = [];
for (const [ring] of polygons(region)) {
  let left = 0;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; left < len; left += 2.4) {
      const d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      const p = [a[0] + d[0] * left - d[1] * 1.2, a[1] + d[1] * left + d[0] * 1.2]; // a step inside
      if (onStreet(p) && !insideAny(p, footprint)) hoardings.push([...p, Math.atan2(d[0], d[1])]);
    }
    left -= len;
  }
}

// Mark each wall: 1 = shared with a neighbour, so blank and in need of no collision box, 0 = out of
// reach, 2 and up = the car can hit it. The box must stay inside the outline, so it may be thin.
const around = grow(region, 1);
for (const b of buildings) {
  b.w = b.p.map((flatRing, k) => {
    const ring = [];
    for (let i = 0; i < flatRing.length; i += 2) ring.push([flatRing[i], flatRing[i + 1]]);
    const near = insideAny(ring[0], around);
    const all = b.p.map((f) => { const q = []; for (let i = 0; i < f.length; i += 2) q.push([f[i], f[i + 1]]); return q; });
    const within = (q) => all.reduce((n, g) => n + (inside(q, g) ? 1 : 0), 0) % 2 === 1;
    let flags = '';
    ring.forEach((a, i) => {
      const c = ring[(i + 1) % ring.length];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (len < 0.05) { flags += '1'; return; }
      const d = [(c[0] - a[0]) / len, (c[1] - a[1]) / len];
      const mid = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
      const shared = insideAny([mid[0] + d[1] * 0.4, mid[1] - d[0] * 0.4], footprint);
      if (shared || !near || !b.solid || k > 0) { flags += shared ? '1' : '0'; return; }
      let kind = 2;
      const corner = (u, v) => [a[0] + d[0] * u - d[1] * v, a[1] + d[1] * u + d[0] * v];
      const fits = (t) => within(corner(0.05, t)) && within(corner(len - 0.05, t));
      while (wallThickness(kind) > 0.3 && !fits(wallThickness(kind))) kind++;
      flags += kind;
    });
    return flags;
  });
}

// Start on the Rue de la Cité, by the cathedral square
const cite = roads.filter((r) => r.name === 'Rue de la Cité');
let start = null;
for (const r of cite) for (let i = 1; i < r.pts.length; i++) {
  const [a, b] = [r.pts[i - 1], r.pts[i]];
  for (let k = 0; k <= 1; k += 0.1) {
    const p = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    const d = Math.hypot(p[0] + 22, p[1] + 128);
    if (!start || d < start.d) start = { d, x: r2(p[0]), z: r2(p[1]), heading: Math.atan2(b[0] - a[0], b[1] - a[1]) };
  }
}
delete start.d;

// Names on the minimap
const LANDMARKS = [
  [-210, -205, 'Notre-Dame'], [145, 40, 'Sainte-Chapelle'], [100, 135, 'Conciergerie'], [205, 110, 'Palais de Justice'],
  [-15, -70, 'Préfecture de police'], [-115, -50, 'Hôtel-Dieu'], [345, 192, 'Place Dauphine'], [-50, 55, 'Marché aux fleurs'],
  [-425, 90, 'Hôtel de Ville'], [470, 275, 'Vert-Galant'], [-100, -160, 'Parvis'], [180, -160, 'Place Saint-Michel'],
];
const crossingRiver = new Map(bridges.filter((b) => b.name !== 'Pont des Arts').map((b) => [b.name, b]));
const labels = [
  ...LANDMARKS.map(([x, z, text]) => ({ x, z, text })),
  ...[...crossingRiver.values()].map((b) => ({ x: r2((b.a[0] + b.b[0]) / 2), z: r2((b.a[1] + b.b[1]) / 2), text: b.name })),
];

const names = roads.filter((r) => r.name && r.pts.some((p) => insideAny(p, region))).map((r) => ({ n: r.name, p: r.pts.flat().map(r2) }));
const spots = (list) => list.map((p) => p.map(r2));
const bounds = Clipper.GetBounds(region);
const map = {
  name: 'Île de la Cité',
  credit: '© OpenStreetMap contributors',
  labels,
  level: LEVEL,
  bounds: [bounds.left, bounds.top, bounds.right, bounds.bottom].map((v) => r2(v / S)),
  surfaces, edges, lowerEdges, buildings,
  bridges: bridges.map(({ paths, dir, ...b }) => ({ ...b, a: b.a.map(r2), b: b.b.map(r2), width: r2(b.width) })),
  trees: treesOut, lamps: spots(lamps), benches: spots(benches), bollards: spots(bollards), ...barriers,
  crossings: spots(crossings), dashes: spots(dashes), cars: spots(cars), hoardings: spots(hoardings), start, streets: names,
};
const file = gzipSync(JSON.stringify(encode(map)), { level: 9 });
writeFileSync(new URL('../public/maps/cite.bin', import.meta.url), file);
const sum = (paths) => Math.round(paths.reduce((s, p) => s + Clipper.Area(p), 0) / S / S);
console.log({
  kB: Math.round(file.length / 1000), bounds: map.bounds, buildings: buildings.length, surfaces: surfaces.length, edges: edges.length,
  trees: treesOut.length, lamps: lamps.length, benches: benches.length, bollards: bollards.length, fences: barriers.fence.length,
  crossings: crossings.length, dashes: dashes.length, cars: cars.length, hoardings: hoardings.length, start,
  m2: { island: sum(island), lower: sum(lower), river: sum(river), asphalt: sum(asphalt), sett: sum(sett), walk: sum(walk), grass: sum(grass), plaza: sum(plaza) },
  pieces: pieces.map((p) => Math.round(area(p[0]))),
  bridges: bridges.map((b) => `${b.name} ${Math.round(Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]))}x${Math.round(b.width)}`),
});
