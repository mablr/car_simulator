import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Obstacle, ObstacleSet } from '../physics/obstacles';
import { readCity } from './cityFile';
import { BREAK, type Bridge, type Building, CityGround, type CityMap, cityWalls, isShrub, KERB, pairs, PARAPET, solidBox } from './cityGround';
import { BAY, cityMaterials, type CityMaterial, FLOOR, GROUND_FLOOR, LANCET, type Materials, PAINT, VARIANTS, WEST_FRONT } from './cityMaterials';
import { CHART, type Chart, type World } from './kit';
import type { Spot, Terrain } from './relief';
import { addVillageBuilding, isVillage } from './village';

export type Point = [x: number, y: number, z: number];
const UP = new THREE.Vector3(0, 1, 0);

function larger<T extends Float32Array | Int8Array | Uint8Array>(old: T): T {
  const next = new (old.constructor as new (n: number) => T)(old.length * 2);
  next.set(old);
  return next;
}

/** One mesh in the making. Typed arrays that double when full: ordinary ones are too heavy for a whole city. */
class Part {
  private size = 512;
  private count = 0;
  private position = new Float32Array(this.size * 3);
  private uv = new Float32Array(this.size * 2);
  /** Normals and colours are bytes, four to a corner as graphics cards want it */
  private normal = new Int8Array(this.size * 4);
  private color = new Uint8Array(this.size * 4);
  readonly index: number[] = [];
  constructor(readonly material: CityMaterial) {}

  /** Returns the corner's number */
  corner(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, tint: THREE.Color, shade = 1, paint = 255) {
    if (this.count === this.size) {
      this.size *= 2;
      this.position = larger(this.position);
      this.uv = larger(this.uv);
      this.normal = larger(this.normal);
      this.color = larger(this.color);
    }
    const { position, uv, normal, color } = this;
    const i = this.count++;
    position[i * 3] = x;
    position[i * 3 + 1] = y;
    position[i * 3 + 2] = z;
    uv[i * 2] = u;
    uv[i * 2 + 1] = v;
    normal[i * 4] = Math.round(nx * 127);
    normal[i * 4 + 1] = Math.round(ny * 127);
    normal[i * 4 + 2] = Math.round(nz * 127);
    color[i * 4] = Math.round(tint.r * shade * 255);
    color[i * 4 + 1] = Math.round(tint.g * shade * 255);
    color[i * 4 + 2] = Math.round(tint.b * shade * 255);
    color[i * 4 + 3] = paint;
    return i;
  }

  geometry(tinted: boolean) {
    const g = new THREE.BufferGeometry();
    const n = this.count;
    g.setAttribute('position', new THREE.BufferAttribute(this.position.slice(0, n * 3), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(this.normal.slice(0, n * 4), 4, true));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(0, n * 2), 2));
    if (tinted) g.setAttribute('color', new THREE.BufferAttribute(this.color.slice(0, n * 4), 4, true));
    g.setIndex(this.index);
    return g;
  }
}

/** Collects triangles by material and by map square, so squares out of view are skipped. */
export class Mesher {
  private readonly parts = new Map<string, Part>();

  private part(material: CityMaterial, x: number, z: number) {
    const key = `${material}/${Math.floor(x / 200)}/${Math.floor(z / 200)}`;
    let p = this.parts.get(key);
    if (!p) this.parts.set(key, (p = new Part(material)));
    return p;
  }

  /** Corners anticlockwise as seen from outside, starting bottom left. `paint` picks the colour of shutters and doors. */
  quad(material: CityMaterial, corners: Point[], uv: number[], tint: THREE.Color, foot = 1, paint = 255) {
    const [a, b, , d] = corners;
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    [nx, ny, nz] = [nx / l, ny / l, nz / l];
    const p = this.part(material, a[0], a[2]);
    // The lower two corners get a little grime and shade
    let i = 0;
    for (let k = 3; k >= 0; k--) i = p.corner(corners[k][0], corners[k][1], corners[k][2], nx, ny, nz, uv[k * 2], uv[k * 2 + 1], tint, k < 2 ? foot : 1, paint);
    p.index.push(i, i - 1, i - 2, i, i - 2, i - 3); // the first corner went in last
  }

  /** Any face seen from above, holes allowed. UVs run along and up the slope, in metres. */
  face(material: CityMaterial, rings: Point[][], tint: THREE.Color) {
    const flat = rings.map((r) => r.map((v) => new THREE.Vector2(v[0], v[2])));
    const points = rings.flat().map((v) => new THREE.Vector3(...v));
    let triangles: number[][];
    try {
      triangles = THREE.ShapeUtils.triangulateShape(flat[0], flat.slice(1));
    } catch {
      return;
    }
    const p = this.part(material, points[0].x, points[0].z);
    // Level faces share their corners; on slopes every triangle gets its own light
    const level = points.every((v) => v.y === points[0].y);
    const shared: number[] = [];
    const [n, side, along, up] = [0, 1, 2, 3].map(() => new THREE.Vector3());
    for (const t of triangles) {
      n.subVectors(points[t[1]], points[t[0]]).cross(side.subVectors(points[t[2]], points[t[0]]));
      if (n.lengthSq() < 1e-10) continue;
      const order = n.y < 0 ? [t[0], t[2], t[1]] : t;
      if (n.y < 0) n.negate();
      n.normalize();
      if (n.y > 0.999) along.set(1, 0, 0);
      else along.crossVectors(UP, n).normalize();
      up.crossVectors(n, along);
      const corner = (i: number) => {
        const v = points[i];
        return p.corner(v.x, v.y, v.z, n.x, n.y, n.z, v.dot(along), v.dot(up), tint);
      };
      p.index.push(...order.map((i) => (level ? (shared[i] ??= corner(i)) : corner(i))));
    }
  }

  /** A flat shape laid over hills, `height` above them */
  drape(material: CityMaterial, rings: Spot[][], terrain: Terrain, height: number, tint: THREE.Color) {
    const flat = rings.map((r) => r.map((v) => new THREE.Vector2(...v)));
    let triangles: number[][];
    try {
      triangles = THREE.ShapeUtils.triangulateShape(flat[0], flat.slice(1));
    } catch {
      return;
    }
    const points = rings.flat();
    const corners = new Map<Part, Map<string, number>>();
    const onRoad = height < KERB;
    for (const t of triangles) {
      terrain.cut(t.map((i) => points[i]), (piece) => {
        const [gx, gz] = terrain.gradient((piece[0][0] + piece[1][0] + piece[2][0]) / 3, (piece[0][1] + piece[1][1] + piece[2][1]) / 3);
        const steep = !onRoad && 1 / Math.hypot(gx, 1, gz) < WALL;
        const part = this.part(steep ? 'rubble' : material, ...piece[0]);
        let known = corners.get(part);
        if (!known) corners.set(part, (known = new Map()));
        const at = piece.map(([x, z]) => {
          const key = `${Math.round(x * 200)},${Math.round(z * 200)}`;
          let i = known.get(key);
          if (i === undefined) known.set(key, (i = this.lay(part, x, z, terrain, height, steep ? ROCK : tint, steep)));
          return i;
        });
        let turn = 0;
        piece.forEach((a, i) => {
          const b = piece[(i + 1) % piece.length];
          turn += a[0] * b[1] - b[0] * a[1];
        });
        for (let i = 2; i < at.length; i++) {
          if (at[0] === at[i - 1] || at[i - 1] === at[i] || at[0] === at[i]) continue;
          if (turn > 0) part.index.push(at[0], at[i], at[i - 1]);
          else part.index.push(at[0], at[i - 1], at[i]);
        }
      });
    }
  }

  private lay(part: Part, x: number, z: number, terrain: Terrain, height: number, tint: THREE.Color, wall = false) {
    const [gx, gz] = terrain.gradient(x, z);
    const l = Math.hypot(gx, 1, gz);
    const y = terrain.at(x, z) + height;
    // Stones on a wall lie level: along it, and up
    const s = Math.hypot(gx, gz) || 1;
    return part.corner(x, y, z, -gx / l, 1 / l, -gz / l, wall ? (z * gx - x * gz) / s : x, wall ? y : -z, tint);
  }

  /** The hills themselves, except where `hidden` holds all over a triangle */
  hills(terrain: Terrain, hidden: (x: number, z: number) => boolean) {
    const { x0, z0, step, columns, tints, palette } = terrain.relief;
    const colors = palette.map((c) => new THREE.Color(c));
    const corners = new Map<Part, Map<number, number>>();
    terrain.cells((cell) => {
      const spots = cell.map(([i, j]): Spot => [x0 + i * step, z0 + j * step]);
      const middle = [0, 1].map((k) => (spots[0][k] + spots[1][k] + spots[2][k]) / 3);
      // Tried every half step: a large triangle may reach from one side of a street to beyond the other
      const [[a, b], [c, d], [e, f]] = spots;
      const n2 = 2 * Math.max(...cell.map(([i, j]) => Math.max(Math.abs(i - cell[0][0]), Math.abs(j - cell[0][1]))));
      let covered = true;
      for (let i = 0; covered && i <= n2; i++) {
        for (let j = 0; covered && i + j <= n2; j++) covered = hidden(a + ((c - a) * i + (e - a) * j) / n2, b + ((d - b) * i + (f - b) * j) / n2);
      }
      if (covered) return;
      const h = spots.map(([x, z]) => terrain.at(x, z));
      const [ux, uy, uz] = [spots[1][0] - spots[0][0], h[1] - h[0], spots[1][1] - spots[0][1]];
      const [vx, vy, vz] = [spots[2][0] - spots[0][0], h[2] - h[0], spots[2][1] - spots[0][1]];
      const n = new THREE.Vector3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx).normalize();
      if (step < 10 && n.y < WALL) {
        // Too steep for earth: the retaining walls of the terraces
        const l = Math.hypot(n.x, n.z);
        const part = this.part('rubble', middle[0], middle[1]);
        part.index.push(...spots.map(([x, z], i) => part.corner(x, h[i], z, n.x, n.y, n.z, (x * n.z - z * n.x) / l, h[i], ROCK)));
        return;
      }
      const part = this.part('field', middle[0], middle[1]);
      let known = corners.get(part);
      if (!known) corners.set(part, (known = new Map()));
      part.index.push(...cell.map(([i, j], n) => {
        const key = j * columns + i;
        let at = known.get(key);
        if (at === undefined) known.set(key, (at = this.lay(part, ...spots[n], terrain, 0, colors[tints[key]])));
        return at;
      }));
    });
  }

  /** Upright box standing on y0. `w` runs along `heading`'s right, `d` along `heading`. */
  box(material: CityMaterial, x: number, y0: number, z: number, w: number, h: number, d: number, heading: number, tint: THREE.Color) {
    const [s, c] = [Math.sin(heading), Math.cos(heading)];
    const at = (u: number, y: number, v: number): Point => [x + c * u * w / 2 + s * v * d / 2, y, z - s * u * w / 2 + c * v * d / 2];
    const y1 = y0 + h;
    for (const [[u0, v0], [u1, v1], l] of [[[-1, 1], [1, 1], w], [[1, 1], [1, -1], d], [[1, -1], [-1, -1], w], [[-1, -1], [-1, 1], d]] as const) {
      this.quad(material, [at(u0, y0, v0), at(u1, y0, v1), at(u1, y1, v1), at(u0, y1, v0)], [0, 0, l, 0, l, h, 0, h], tint);
    }
    this.quad(material, [at(-1, y1, 1), at(1, y1, 1), at(1, y1, -1), at(-1, y1, -1)], [0, 0, w, 0, w, d, 0, d], tint);
  }

  build(materials: Materials, group: THREE.Group) {
    const flat = new Set<CityMaterial>(['asphalt', 'sett', 'fan', 'walk', 'plaza', 'park', 'grass', 'lower', 'backdrop', 'base', 'kerb', 'field', 'stream', 'paint']);
    for (const p of this.parts.values()) {
      const mesh = new THREE.Mesh(p.geometry(materials(p.material).vertexColors), materials(p.material));
      mesh.receiveShadow = true;
      mesh.castShadow = !flat.has(p.material) && p.material !== 'rail';
      group.add(mesh);
    }
    this.parts.clear();
  }
}

const WHITE = new THREE.Color(1, 1, 1);
const QUAY = new THREE.Color(0.86, 0.79, 0.66);
type CityStyle = 'haussmann' | 'old' | 'civic' | 'gothic';
const TINTS: Record<CityStyle, number[]> = {
  haussmann: [0xfff4df, 0xf7ead2, 0xefe0c4, 0xfffaf0, 0xe9dcc6],
  old: [0xffffff, 0xf6efe0, 0xeadfca, 0xf4e6cf, 0xe6e2d8, 0xf0dcc0],
  civic: [0xf6e6c6, 0xeedcb8],
  gothic: [0xe6d9bd, 0xe0d2b4],
};

/** Repeatable per-building randomness, so the city looks the same every time */
export function randomFrom(seed: number) {
  let s = (Math.abs(Math.floor(seed * 7919)) % 2147483646) + 1;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

function addBuilding(m: Mesher, b: Building & { s: CityStyle }, detailed: boolean, terrain?: Terrain) {
  const random = randomFrom(b.p[0][0] * 3.1 + b.p[0][1]);
  const tint = new THREE.Color(b.c && /^(#|[a-z]+$)/i.test(b.c) ? b.c : TINTS[b.s][Math.floor(random() * TINTS[b.s].length)]);
  if (b.c) tint.lerp(new THREE.Color(0xfff6e6), 0.5);
  const blank = tint.clone().multiplyScalar(0.82);
  const top = Math.max(b.y1, ...b.r.flatMap((f) => f[0].filter((_, i) => i % 3 === 1)));
  const shops = b.s === 'haussmann' ? random() < 0.85 : random() < 0.5;
  // On hills the ground floor starts level with the middle of the slope, on a plain stone base
  const corners = pairs(b.p[0]);
  const foot = terrain ? corners.reduce((s, q) => s + terrain.at(...q), 0) / corners.length : 0;
  const base = terrain && b.y0 < foot + 1 ? Math.max(foot, b.y0) : b.y0;

  b.p.forEach((flat, k) => {
    const ring = pairs(flat);
    ring.forEach((a, i) => {
      const j = (i + 1) % ring.length;
      const c = ring[j];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (len < 0.02) return;
      const d = [(c[0] - a[0]) / len, (c[1] - a[1]) / len];
      const heading = Math.atan2(d[0], d[1]);
      const [ta, tc] = [b.t?.[k][i] ?? b.y1, b.t?.[k][j] ?? b.y1];
      const shared = b.w[k][i] === '1';
      // Seen from outside, the wall runs from c (left) to a (right)
      const wall = (mat: CityMaterial, y0: number, ya: number, yc: number, uv: (s: number, y: number) => number[], color = tint) =>
        m.quad(mat, [[c[0], y0, c[1]], [a[0], y0, a[1]], [a[0], ya, a[1]], [c[0], yc, c[1]]], [...uv(0, y0), ...uv(1, y0), ...uv(1, ya), ...uv(0, yc)], color, y0 < 0.5 ? 0.8 : 1);
      const metres = (s: number, y: number) => [s * len, y];
      const out = (u: number, o: number, y: number): Point => [a[0] + d[0] * u + d[1] * o, y, a[1] + d[1] * u - d[0] * o];

      if (b.s === 'gothic') {
        const bays = Math.round(len / LANCET.width);
        const rows = Math.max(1, Math.round((b.y1 - b.y0) / LANCET.height));
        if (bays < 1 || len < 2.6 || b.y1 - b.y0 < 5) wall('stone', b.y0, ta, tc, metres);
        else wall('gothic', b.y0, ta, tc, (s, y) => [s * bays, ((y - b.y0) / (b.y1 - b.y0)) * rows]);
        return;
      }
      if (len < 1.5 || (shared && b.s !== 'civic') || b.y1 - b.y0 < 2.4) {
        wall('stone', b.y0, ta, tc, metres, shared ? blank : tint);
      } else {
        const bays = Math.max(1, Math.round(len / BAY));
        const shift = Math.floor(random() * VARIANTS);
        const u = (s: number) => (shift + s * bays) / VARIANTS;
        let y = b.y0;
        if (base < foot + 1 && b.y1 > foot + GROUND_FLOOR + 2) {
          y = foot + GROUND_FLOOR;
          if (base > b.y0) wall('stone', b.y0, base, base, metres);
          wall(b.s === 'civic' ? 'civic-ground' : shops && k === 0 ? 'shops' : 'old-ground', base, y, y, (s, v) => [u(s), (v - base) / (y - base)]);
        }
        const floors = Math.max(1, Math.round((b.y1 - y) / FLOOR));
        const from = Math.floor(random() * VARIANTS);
        const v = (h: number) => (from + ((h - y) / (b.y1 - y)) * floors) / VARIANTS;
        wall(`${b.s}-upper`, y, ta, tc, (s, h) => [u(s), v(h)]);

        if (!detailed || shared || len < 3) return;
        // Cornice under the roof
        const ledge = (y0: number, h: number, o: number) => {
          m.quad('stone', [out(len + o, o, y0), out(-o, o, y0), out(-o, o, y0 + h), out(len + o, o, y0 + h)], [0, 0, len, 0, len, h, 0, h], tint);
          m.quad('stone', [out(len + o, o, y0 + h), out(-o, o, y0 + h), out(0, 0, y0 + h), out(len, 0, y0 + h)], [0, 0, len, 0, len, o, 0, o], tint);
          m.quad('stone', [out(len, 0, y0), out(0, 0, y0), out(-o, o, y0), out(len + o, o, y0)], [0, 0, len, 0, len, o, 0, o], blank);
        };
        if (!b.t) ledge(b.y1 - 0.35, 0.4, b.s === 'old' ? 0.22 : 0.4);
        // Running balconies on the second and fifth floors
        if (b.s === 'haussmann' && k === 0 && len > 5) {
          const h = (b.y1 - y) / floors;
          for (const f of [1, floors - 1]) {
            if (f < 1 || (f === 1 && floors < 4)) continue;
            const at = y + f * h;
            ledge(at - 0.12, 0.18, 0.7);
            m.quad('rail', [out(len, 0.66, at + 0.06), out(0, 0.66, at + 0.06), out(0, 0.66, at + 1.0), out(len, 0.66, at + 1.0)], [0, 0, len, 0, len, 1, 0, 1], WHITE);
          }
        }
        if (b.m && b.s !== 'civic') {
          for (let n = 0; n < bays; n += 1) {
            if (bays > 2 && n % 2 !== shift % 2) continue;
            const [mid, y0, w, h] = [((n + 0.5) * len) / bays, b.y1 + 0.45, 0.62, 1.75];
            // Window cut from the facade texture, stone cheeks, zinc lid
            const [cu, cv] = [(n % VARIANTS) / VARIANTS, (shift % VARIANTS) / VARIANTS];
            const [u0, u1, v0, v1] = [cu + 0.32 / VARIANTS, cu + 0.68 / VARIANTS, cv + 0.42 / VARIANTS, cv + 0.86 / VARIANTS];
            m.quad(`${b.s}-upper`, [out(mid + w, -0.35, y0), out(mid - w, -0.35, y0), out(mid - w, -0.35, y0 + h), out(mid + w, -0.35, y0 + h)], [u0, v0, u1, v0, u1, v1, u0, v1], tint);
            m.quad('slate', [out(mid - w, -0.35, y0), out(mid - w, -2, y0), out(mid - w, -2, y0 + h), out(mid - w, -0.35, y0 + h)], [0, 0, 1.6, 0, 1.6, h, 0, h], WHITE);
            m.quad('slate', [out(mid + w, -2, y0), out(mid + w, -0.35, y0), out(mid + w, -0.35, y0 + h), out(mid + w, -2, y0 + h)], [0, 0, 1.6, 0, 1.6, h, 0, h], WHITE);
            m.quad('zinc', [out(mid + w + 0.1, -0.2, y0 + h), out(mid - w - 0.1, -0.2, y0 + h), out(mid - w - 0.1, -2.6, y0 + h + 0.35), out(mid + w + 0.1, -2.6, y0 + h + 0.35)], [0, 0, 1.4, 0, 1.4, 2.4, 0, 2.4], WHITE);
          }
        }
      }
      // Chimney stacks stand on the walls between neighbours
      if (detailed && shared && b.m && len > 6 && random() < 0.55) {
        const p = out(len * (0.35 + random() * 0.3), -0.35, 0);
        const w = 1.4 + random() * 1.8;
        const base = b.y1;
        const h = top - base + 1.3;
        m.box('stone', p[0], base, p[2], 0.55, h, w, heading, blank);
        const clay = new THREE.Color(0xb5694a);
        for (let q = -w / 2 + 0.25; q < w / 2 - 0.1; q += 0.42) m.box('stone', p[0] + d[0] * q, base + h, p[2] + d[1] * q, 0.2, 0.55, 0.2, heading, clay);
      }
    });
  });

  const tiled = b.s === 'old' && random() < 0.4;
  for (const f of b.r) {
    const rings = f.map((r) => {
      const out: Point[] = [];
      for (let i = 0; i < r.length; i += 3) out.push([r[i], r[i + 1], r[i + 2]]);
      return out;
    });
    const ys = rings.flat().map((p) => p[1]);
    const pitched = Math.max(...ys) - Math.min(...ys) > 0.3;
    const mat: CityMaterial = b.s === 'gothic' ? (pitched ? 'zinc' : 'stone') : tiled && pitched ? 'tiles' : pitched ? 'slate' : 'zinc';
    m.face(mat, rings, b.s === 'gothic' && pitched ? new THREE.Color(0xc3cbc4) : WHITE);
  }
}

function addBridge(b: Bridge, water: number, material: THREE.Material, group: THREE.Group) {
  const length = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
  const top = (t: number) => b.rise * Math.sin(Math.PI * t) ** 2 - 0.12;
  const bottom = water - 1;
  const pier = b.arches > 1 ? 3 : 0;
  const bay = (length - 6) / b.arches;
  const s = new THREE.Shape();
  s.moveTo(0, bottom);
  for (let k = 0; k < b.arches; k++) {
    const [x0, x1] = [3 + k * bay + pier / 2, 3 + (k + 1) * bay - pier / 2];
    const crown = top((x0 + x1) / 2 / length) - 1.1;
    const spring = Math.max(water + 0.8, crown - (x1 - x0) * 0.42);
    s.lineTo(x0, bottom);
    for (let i = 0; i <= 24; i++) {
      const a = Math.PI * (1 - i / 24);
      s.lineTo((x0 + x1) / 2 + (Math.cos(a) * (x1 - x0)) / 2, spring + Math.sin(a) * (crown - spring));
    }
    s.lineTo(x1, bottom);
  }
  s.lineTo(length, bottom);
  for (let i = 0; i <= 30; i++) s.lineTo(length * (1 - i / 30), top(1 - i / 30));
  const g = new THREE.ExtrudeGeometry(s, { depth: b.width, bevelEnabled: false });
  const dir = new THREE.Vector3((b.b[0] - b.a[0]) / length, 0, (b.b[1] - b.a[1]) / length);
  const side = dir.clone().cross(UP);
  g.applyMatrix4(new THREE.Matrix4().makeBasis(dir, UP, side).setPosition(b.a[0] - (side.x * b.width) / 2, 0, b.a[1] - (side.z * b.width) / 2));
  const color = [...QUAY.toArray().map((v) => Math.round(v * 255)), 255];
  g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(g.attributes.position.count * 4).map((_, i) => color[i % 4]), 4, true));
  const mesh = new THREE.Mesh(g, material);
  mesh.receiveShadow = mesh.castShadow = true;
  group.add(mesh);
}

/** Upward part of a normal below which a slope is a wall */
const WALL = 0.62;
const ROCK = new THREE.Color(0xc4b49a);

/** Side of the squares trees are drawn in, m */
const GROVE = 90;

/** Leaf cards spread through a ball of radius 1, lit as if it were solid */
function crown(cards: number, scale: number) {
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const random = randomFrom(5);
  for (let i = 0; i < cards; i++) {
    const y = 1 - (2 * (i + 0.5)) / cards;
    const a = i * 2.39996;
    const r = Math.sqrt(1 - y * y);
    const centre = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).multiplyScalar(0.45 + 0.37 * random());
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(random() * 6, random() * 6, random() * 6));
    const size = (0.36 + random() * 0.14) * scale;
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([u, v]) => {
      const p = new THREE.Vector3(u * size, v * size, 0).applyQuaternion(q).add(centre);
      const n = p.clone().normalize();
      position.push(p.x, p.y, p.z);
      normal.push(n.x, n.y + 0.25, n.z);
      uv.push((u + 1) / 2, (v + 1) / 2);
    });
    const o = i * 4;
    index.push(o, o + 1, o + 2, o, o + 2, o + 3, o, o + 2, o + 1, o, o + 3, o + 2); // both sides, same light
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

function lathe(profile: number[][], segments = 10) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments).toNonIndexed();
}

/** Small hatchback, 4.1 m: paint, glass and black parts. Nose towards +Z, wheels on y = 0. */
function parkedCar() {
  const slab = (outline: number[][], width: number, bevel: number) => {
    const s = new THREE.Shape(outline.map(([z, y]) => new THREE.Vector2(z, y)));
    return new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3 })
      .translate(0, 0, -(width - bevel * 2) / 2)
      .rotateY(-Math.PI / 2);
  };
  const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z);
  const body = slab([[-1.95, 0.32], [-1.98, 0.7], [-1.9, 0.92], [0.85, 0.95], [1.75, 0.8], [1.95, 0.62], [1.95, 0.32]], 1.76, 0.07);
  const cabin = slab([[-1.82, 0.9], [-1.55, 1.36], [-0.1, 1.42], [0.95, 0.92]], 1.5, 0.06);
  const roof = slab([[-1.6, 1.38], [-1.5, 1.45], [-0.2, 1.5], [0.02, 1.44], [-0.1, 1.4]], 1.4, 0.04);
  const pillars = [-1, 1].flatMap((s) => [box(0.05, 0.5, 0.09, s * 0.77, 1.17, -0.62), box(0.05, 0.5, 0.2, s * 0.76, 1.15, -1.55)]);
  const wheels = [-1, 1].flatMap((s) => [-1.25, 1.27].map((z) => new THREE.CylinderGeometry(0.31, 0.31, 0.2, 18).toNonIndexed().rotateZ(Math.PI / 2).translate(s * 0.79, 0.31, z)));
  return {
    paint: mergeGeometries([body, roof, ...pillars])!,
    glass: mergeGeometries([cabin])!,
    dark: mergeGeometries([...wheels, box(1.7, 0.16, 3.7, 0, 0.27, 0), box(1.2, 0.14, 0.06, 0, 0.5, 2.0)])!,
    lights: mergeGeometries([-1, 1].map((s) => box(0.34, 0.12, 0.08, s * 0.62, 0.72, 1.95)))!,
    rear: mergeGeometries([-1, 1].map((s) => box(0.2, 0.26, 0.06, s * 0.74, 0.8, -2.0)))!,
  };
}

interface Fallen {
  meshes: THREE.InstancedMesh[];
  index: number;
  obstacle: Obstacle;
  home: THREE.Matrix4;
  angle: number;
  rate: number;
  slid: THREE.Vector3;
}

function cityChart(map: CityMap): Chart {
  return {
    bounds: map.bounds,
    background: map.relief ? CHART.land : CHART.water,
    north: true,
    labels: map.labels,
    paint: (ctx) => {
      const fill = (rings: number[][], color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const ring of rings) {
          pairs(ring).forEach(([x, z], i) => (i ? ctx.lineTo(x, z) : ctx.moveTo(x, z)));
          ctx.closePath();
        }
        ctx.fill('evenodd');
      };
      const color: Partial<Record<CityMap['surfaces'][number]['k'], string>> = {
        asphalt: CHART.road, sett: CHART.road, fan: CHART.road, stream: CHART.water, grass: CHART.green, park: CHART.green, lower: '#24292f', plaza: '#363d45',
      };
      // Land first, streets after, so no seams show between the pieces
      for (const s of map.surfaces) if (!color[s.k]) fill(s.p, CHART.land);
      for (const s of map.surfaces) if (color[s.k]) fill(s.p, color[s.k]!);
      for (const b of map.buildings) if (b.solid) fill(b.p, ['gothic', 'church', 'hall'].includes(b.s) ? '#8a7748' : CHART.building);
    },
  };
}

/** A town drawn from a map file: Île de la Cité, or one of the player's own. */
export class City implements World {
  readonly group = new THREE.Group();
  readonly ground: CityGround;
  readonly obstacles = new ObstacleSet();
  readonly start: World['start'];
  readonly shadowReach = 110;
  readonly haze: World['haze'];
  readonly credit: string;
  readonly chart: Chart;
  private readonly water?: THREE.MeshStandardMaterial;
  /** Trees by map square: near ones have all their leaves */
  private readonly groves: { x: number; z: number; near: THREE.Object3D; far: THREE.Object3D }[] = [];
  private readonly fragile: Fallen[] = [];
  private readonly falling = new Set<Fallen>();
  private readonly cars: { obstacle: Obstacle; index: number }[] = [];
  private carMeshes: THREE.InstancedMesh[] = [];

  static async open(file: Blob, name: string) {
    const map = await readCity(file);
    return new City(map, map.name || name);
  }

  private constructor(private readonly map: CityMap, readonly name: string) {
    this.credit = map.credit;
    this.ground = new CityGround(map);
    this.start = map.start;
    this.haze = map.horizon ? [400, 4200] : [180, 1250];
    this.chart = cityChart(map);
    const materials = cityMaterials();
    const m = new Mesher();
    this.surfaces(m);
    this.quays(m);
    const [x0, z0, x1, z1] = map.bounds;
    for (const b of map.buildings) {
      const [x, z] = b.p[0];
      if (isVillage(b)) addVillageBuilding(m, b, this.ground);
      else addBuilding(m, b as Building & { s: CityStyle }, x > x0 && x < x1 && z > z0 && z < z1, this.ground.terrain);
    }
    this.westFront(m);
    for (const line of map.hedge) this.hedge(m, line);
    this.markings(m);
    m.build(materials, this.group);
    for (const b of map.bridges) addBridge(b, map.level.water, materials('stone'), this.group);

    if (!map.relief) {
      this.water = materials('water');
      const river = new THREE.Mesh(new THREE.PlaneGeometry(3400, 3400).rotateX(-Math.PI / 2).translate(0, map.level.water, 0), this.water);
      this.water.normalMap!.repeat.set(180, 180);
      river.receiveShadow = true;
      this.group.add(river);
    }

    this.obstacles.items.push(...cityWalls(map, this.ground));
    this.trees(materials('leaves'));
    this.furniture(materials);
    this.parked();
  }

  private surfaces(m: Mesher) {
    const { map, ground } = this;
    const { terrain, horizon } = ground;
    if (terrain) {
      // Leave out what streets hide
      m.hills(terrain, (x, z) => ground.paved(x, z));
      if (horizon) m.hills(horizon, (x, z) => terrain.covers(x, z));
    }
    const levels: Partial<Record<CityMap['surfaces'][number]['k'], number>> = { asphalt: 0, sett: 0, base: -0.06, backdrop: 0.05, lower: map.level.lowerQuay };
    for (const s of map.surfaces) {
      const y = levels[s.k] ?? (s.k === 'fan' || s.k === 'stream' ? 0 : KERB);
      const raised = (x: number, z: number) => (s.k === 'lower' || s.k === 'backdrop' ? y : y + ground.hump(x, z));
      if (terrain) m.drape(s.k, s.p.map(pairs), terrain, y, WHITE);
      else m.face(s.k, s.p.map((r) => pairs(r).map(([x, z]): Point => [x, raised(x, z), z])), WHITE);
      if (s.k !== 'kerb') continue;
      for (const ring of s.p) {
        const corners = pairs(ring);
        const p = terrain ? corners.flatMap((a, i) => terrain.along(a, corners[(i + 1) % corners.length]).slice(0, -1)) : corners;
        p.forEach((a, i) => {
          const c = p[(i + 1) % p.length];
          const [ya, yc] = [raised(...a), raised(...c)];
          const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
          m.quad('kerb', [[c[0], yc - KERB, c[1]], [a[0], ya - KERB, a[1]], [a[0], ya, a[1]], [c[0], yc, c[1]]], [0, 0, l, 0, l, KERB, 0, KERB], WHITE);
        });
      }
    }
  }

  /** Quay walls, bridge sides and the stone parapets on top of them */
  private quays(m: Mesher) {
    const { map, ground } = this;
    const wall = (a: number[], c: number[], o: number, y0: number, ya: number, yc: number) => {
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const n = [(c[1] - a[1]) / l, -(c[0] - a[0]) / l];
      const p = (q: number[], y: number): Point => [q[0] + n[0] * o, y, q[1] + n[1] * o];
      m.quad('stone', [p(c, y0), p(a, y0), p(a, ya), p(c, yc)], [0, y0, l, y0, l, ya, 0, yc], QUAY);
    };
    const T = PARAPET.thickness;
    for (const e of map.edges) {
      const p = pairs(e.pts);
      for (let i = 1; i < p.length; i++) {
        const [a, c] = [p[i - 1], p[i]];
        const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
        if (l < 0.03) continue;
        const n = [(c[1] - a[1]) / l, -(c[0] - a[0]) / l];
        const [ya, yc] = [ground.hump(...a) + KERB, ground.hump(...c) + KERB];
        const high = PARAPET.height;
        wall(a, c, 0, e.bridge ? Math.min(ya, yc) - 1.1 : map.level.water - 1, ya + high, yc + high);
        const inner = (q: number[]): [number, number] => [q[0] - n[0] * T, q[1] - n[1] * T];
        wall(inner(c), inner(a), 0, Math.min(ya, yc) - 0.05, yc + high, ya + high);
        const [ia, ic] = [inner(a), inner(c)];
        m.quad('stone', [[c[0], yc + high, c[1]], [a[0], ya + high, a[1]], [ia[0], ya + high, ia[1]], [ic[0], yc + high, ic[1]]], [0, 0, l, 0, l, T, 0, T], QUAY);
      }
    }
    for (const e of map.lowerEdges) {
      const p = pairs(e);
      for (let i = 1; i < p.length; i++) if (Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]) > 0.03) wall(p[i - 1], p[i], 0, map.level.water - 1, map.level.lowerQuay, map.level.lowerQuay);
    }
  }

  /** A carved face in front of the cathedral's two towers */
  private westFront(m: Mesher) {
    const towers = this.map.buildings.filter((b) => b.s === 'gothic' && b.y0 === 0 && b.y1 === WEST_FRONT.height);
    if (towers.length !== 2) return;
    const corners = towers.flatMap((b) => pairs(b.p[0]));
    // South to north along the front, and outwards to the square (+X is west)
    const centre = (b: Building) => pairs(b.p[0]).reduce((s, q, _, all) => [s[0] + q[0] / all.length, s[1] + q[1] / all.length], [0, 0]);
    const [south, north] = towers.map(centre).sort((a, b) => a[1] - b[1]);
    const l = Math.hypot(north[0] - south[0], north[1] - south[1]);
    const d = [(north[0] - south[0]) / l, (north[1] - south[1]) / l];
    const n = [d[1], -d[0]];
    const along = corners.map((c) => c[0] * d[0] + c[1] * d[1]);
    const face = Math.max(...corners.map((c) => c[0] * n[0] + c[1] * n[1])) + 0.15;
    const [s0, s1] = [Math.min(...along), Math.max(...along)];
    const at = (s: number, o: number, y: number): Point => [d[0] * s + n[0] * o, y, d[1] * s + n[1] * o];
    const tint = new THREE.Color(TINTS.gothic[0]);
    const block = (from: number, to: number, y0: number, y1: number) => {
      const [a, b] = [s0 + (s1 - s0) * from, s0 + (s1 - s0) * to]; // seen from the square, north is on the left
      const [v0, v1, w, h] = [y0 / WEST_FRONT.height, y1 / WEST_FRONT.height, b - a, y1 - y0];
      m.quad('west-front', [at(b, face, y0), at(a, face, y0), at(a, face, y1), at(b, face, y1)], [1 - to, v0, 1 - from, v0, 1 - from, v1, 1 - to, v1], tint);
      m.quad('stone', [at(a, face, y0), at(a, face - 3, y0), at(a, face - 3, y1), at(a, face, y1)], [0, 0, 3, 0, 3, h, 0, h], tint);
      m.quad('stone', [at(b, face - 3, y0), at(b, face, y0), at(b, face, y1), at(b, face - 3, y1)], [0, 0, 3, 0, 3, h, 0, h], tint);
      m.quad('stone', [at(b, face, y1), at(a, face, y1), at(a, face - 3, y1), at(b, face - 3, y1)], [0, 0, w, 0, w, 3, 0, 3], tint);
    };
    block(0, 1, 0, WEST_FRONT.shoulder);
    block(0, 0.4, WEST_FRONT.shoulder, WEST_FRONT.height + 0.05);
    block(0.6, 1, WEST_FRONT.shoulder, WEST_FRONT.height + 0.05);
    const middle = at((s0 + s1) / 2, face - 1.5, 0);
    this.obstacles.items.push(solidBox(middle[0], middle[2], Math.atan2(d[0], d[1]), 1.5, (s1 - s0) / 2, 12));
  }

  private hedge(m: Mesher, line: number[]) {
    const p = pairs(line);
    const green = new THREE.Color(0.9, 1, 0.75);
    for (let i = 1; i < p.length; i++) {
      const [a, c] = [p[i - 1], p[i]];
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (l < 0.2) continue;
      const [x, z, heading] = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2, Math.atan2(c[0] - a[0], c[1] - a[1])];
      const { terrain } = this.ground;
      if (!terrain) {
        m.box('grass', x, KERB, z, 0.6, 0.8, l, heading, green);
        this.obstacles.items.push(solidBox(x, z, heading, 0.3, l / 2, 0.9));
        continue;
      }
      // Stepped down the slope, and taller: these stand round gardens
      const n = Math.ceil(l / 3);
      for (let k = 0; k < n; k++) {
        const [u, v] = [a[0] + ((c[0] - a[0]) * (k + 0.5)) / n, a[1] + ((c[1] - a[1]) * (k + 0.5)) / n];
        const low = terrain.at(u, v);
        m.box('hedge', u, low - 0.5, v, 0.8, 2.1, l / n + 0.02, heading, green);
        this.obstacles.items.push(solidBox(u, v, heading, 0.4, l / n / 2, 1.6, low));
      }
    }
  }

  private markings(m: Mesher) {
    const { map, ground } = this;
    const marks: { x: number; z: number; heading: number; w: number; l: number }[] = [];
    for (const [x, z, heading, width] of map.crossings) {
      const n = Math.floor(width + 1);
      for (let i = 0; i <= n; i++) {
        const o = i - n / 2;
        marks.push({ x: x + Math.cos(heading) * o, z: z - Math.sin(heading) * o, heading, w: 0.5, l: 3 });
      }
    }
    for (const [x, z, heading] of map.dashes) marks.push({ x, z, heading, w: 0.12, l: 3 });
    const kept = marks.filter((k) => [-1, 1].every((s) => ground.kindAt(k.x + (Math.sin(k.heading) * k.l * s) / 2, k.z + (Math.cos(k.heading) * k.l * s) / 2) === 1));
    if (ground.terrain) {
      for (const k of kept) {
        const [s, c] = [Math.sin(k.heading) * k.l / 2, Math.cos(k.heading) * k.l / 2];
        const [u, v] = [Math.cos(k.heading) * k.w / 2, -Math.sin(k.heading) * k.w / 2];
        m.drape('paint', [[[k.x - s - u, k.z - c - v], [k.x - s + u, k.z - c + v], [k.x + s + u, k.z + c + v], [k.x + s - u, k.z + c - v]]], ground.terrain, 0.012, WHITE);
      }
      return;
    }
    const paint = new THREE.MeshStandardMaterial(PAINT);
    const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), paint, kept.length);
    const q = new THREE.Quaternion();
    kept.forEach((k, i) => {
      // Tilt with the bridge humps
      const f = new THREE.Vector3(Math.sin(k.heading), 0, Math.cos(k.heading));
      const e = k.l / 2;
      f.y = (ground.hump(k.x + f.x * e, k.z + f.z * e) - ground.hump(k.x - f.x * e, k.z - f.z * e)) / k.l;
      const side = UP.clone().cross(f).normalize();
      q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, f.clone().normalize().cross(side), f.normalize()));
      mesh.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(k.x, ground.hump(k.x, k.z) + 0.012, k.z), q, new THREE.Vector3(k.w, 1, k.l)));
    });
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private trees(leaves: THREE.Material) {
    const { trees } = this.map;
    const random = randomFrom(3);
    const bark = new THREE.MeshStandardMaterial({ color: 0x6d6152, roughness: 1 });
    const stem = lathe([[0.2, 0], [0.15, 0.4], [0.11, 1], [0.03, 1.5]], 8);
    const m = new THREE.Matrix4();
    const placed = trees.map(([x, y, z, h]) => {
      const base = y || KERB + this.ground.hump(x, z);
      const r = Math.min(h * 0.3, isShrub(h) ? 1.5 : this.map.relief ? 5 : 3.4) * (0.9 + random() * 0.25);
      const tall = h * (isShrub(h) ? 0.55 : 0.36);
      return {
        x, z,
        trunk: m.makeScale(1 + h / 30, h * 0.5, 1 + h / 30).setPosition(x, base - 0.05, z).clone(),
        top: m.compose(new THREE.Vector3(x, base + h - tall, z), new THREE.Quaternion().setFromAxisAngle(UP, random() * 6), new THREE.Vector3(r, tall, r)).clone(),
        color: new THREE.Color().setHSL(0.2 + random() * 0.08, 0.25, 0.72 + random() * 0.2),
      };
    });
    const plant = (list: typeof placed, leafy: THREE.BufferGeometry) => {
      const trunk = new THREE.InstancedMesh(stem, bark, list.length);
      const top = new THREE.InstancedMesh(leafy, leaves, list.length);
      list.forEach((t, i) => {
        trunk.setMatrixAt(i, t.trunk);
        top.setMatrixAt(i, t.top);
        top.setColorAt(i, t.color);
      });
      const grove = new THREE.Group();
      for (const mesh of [trunk, top]) {
        mesh.castShadow = mesh.receiveShadow = true;
        grove.add(mesh);
      }
      this.group.add(grove);
      return grove;
    };
    const squares = new Map<string, typeof placed>();
    for (const t of placed) {
      const key = `${Math.floor(t.x / GROVE)}/${Math.floor(t.z / GROVE)}`;
      squares.set(key, [...(squares.get(key) ?? []), t]);
    }
    const [full, sparse] = [crown(64, 1), crown(18, 1.75)];
    // A small map draws every leaf everywhere
    const many = trees.length > 1500;
    for (const list of squares.values()) {
      const near = plant(list, full);
      if (!many) continue;
      const far = plant(list, sparse);
      this.groves.push({ x: (Math.floor(list[0].x / GROVE) + 0.5) * GROVE, z: (Math.floor(list[0].z / GROVE) + 0.5) * GROVE, near, far });
    }
  }

  /** Lamps, bollards, benches, railings and hoardings */
  private furniture(materials: Materials) {
    const { map, ground } = this;
    const iron = new THREE.MeshStandardMaterial({ color: 0x20302a, roughness: 0.5, metalness: 0.4 });
    const wood = new THREE.MeshStandardMaterial({ color: 0x2f4a38, roughness: 0.7 });
    const place = (geometries: [THREE.BufferGeometry, THREE.Material][], at: number[][], make: (x: number, y: number, z: number, heading: number) => Obstacle) => {
      const meshes = geometries.map(([g, mat]) => new THREE.InstancedMesh(g, mat, at.length));
      at.forEach(([x, z, heading = 0], index) => {
        const y = ground.hump(x, z) + KERB;
        const home = new THREE.Matrix4().makeRotationY(heading).setPosition(x, y, z);
        const obstacle = make(x, y, z, heading);
        this.obstacles.items.push(obstacle);
        for (const mesh of meshes) mesh.setMatrixAt(index, home);
        this.fragile.push({ meshes, index, obstacle, home, angle: 0, rate: 0, slid: new THREE.Vector3() });
      });
      for (const mesh of meshes) {
        mesh.castShadow = !(mesh.material as THREE.Material).transparent;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        this.group.add(mesh);
      }
    };
    const post = (radius: number, height: number, breakForce: number) => (x: number, y: number, z: number) =>
      new Obstacle({ kind: 'cylinder', radius, half: height / 2 }, new THREE.Vector3(x, y + height / 2, z), { breakForce });
    const box = (w: number, h: number, d: number, breakForce: number) => (x: number, y: number, z: number, heading: number) =>
      new Obstacle({ kind: 'box', half: new THREE.Vector3(w / 2, h / 2, d / 2) }, new THREE.Vector3(x, y + h / 2, z), { heading, breakForce });

    const lamp = lathe([[0.2, 0], [0.2, 0.25], [0.13, 0.35], [0.11, 0.9], [0.14, 0.95], [0.06, 1.05], [0.045, 3.2], [0.09, 3.25], [0.05, 3.3], [0.14, 3.42]]);
    const cap = lathe([[0.24, 3.95], [0.26, 3.98], [0.12, 4.12], [0.03, 4.25], [0, 4.32]], 6);
    const lantern = new THREE.MeshStandardMaterial({ color: 0xf3ecd8, roughness: 0.25, transparent: true, opacity: 0.7 });
    place([[mergeGeometries([lamp, cap])!, iron], [lathe([[0.14, 3.42], [0.23, 3.95]], 6), lantern]], map.lamps, post(0.16, 3.6, BREAK.lamp));
    const post2 = lathe([[0.07, 0], [0.06, 0.1], [0.045, 0.14], [0.04, 0.92], [0.055, 0.94]], 8);
    const knob = lathe([[0.03, 0.94], [0.06, 0.98], [0.06, 1.02], [0, 1.07]], 8);
    place([[post2, iron], [knob, new THREE.MeshStandardMaterial({ color: 0xe9e7df, roughness: 0.5 })]], map.bollards, post(0.12, 1.05, BREAK.bollard));

    const plank = (y: number, z: number, h: number, d: number) => new THREE.BoxGeometry(1.9, h, d).toNonIndexed().translate(0, y, z);
    const legs = [-0.75, 0.75].map((x) => new THREE.BoxGeometry(0.06, 0.44, 0.45).toNonIndexed().translate(x, 0.22, 0));
    place([[mergeGeometries([plank(0.45, -0.12, 0.04, 0.2), plank(0.45, 0.12, 0.04, 0.2), plank(0.78, -0.27, 0.22, 0.04)])!, wood], [mergeGeometries(legs)!, iron]], map.benches.map((b, i) => [...b, (i * 1.7) % 3]), box(1.9, 0.85, 0.6, BREAK.bench));

    // Railings come in short panels that can be knocked down one at a time
    const panels: number[][] = [];
    const size = 2;
    for (const line of map.fence) {
      const p = pairs(line);
      for (let i = 1; i < p.length; i++) {
        const l = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        const heading = Math.atan2(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        for (let u = size / 2; u < l + size * 0.4; u += size) panels.push([p[i - 1][0] + Math.sin(heading) * u, p[i - 1][1] + Math.cos(heading) * u, heading]);
      }
    }
    const panel = new THREE.PlaneGeometry(size, 1.1).rotateY(Math.PI / 2).translate(0, 0.55, 0);
    panel.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, size, 1, 0, 0, size, 0], 2));
    place([[panel, materials('fence')]], panels, box(0.35, 1.1, size, BREAK.fence));

    const board = new THREE.BoxGeometry(0.06, 2.1, 2.36).translate(0, 1.05, 0);
    const hoarding = new THREE.InstancedMesh(board, new THREE.MeshStandardMaterial({ color: 0x9aa39c, roughness: 0.7 }), map.hoardings.length);
    map.hoardings.forEach(([x, z, heading], i) => {
      hoarding.setMatrixAt(i, new THREE.Matrix4().makeRotationY(heading).setPosition(x, ground.hump(x, z), z));
    });
    hoarding.castShadow = hoarding.receiveShadow = true;
    hoarding.frustumCulled = false;
    this.group.add(hoarding);
  }

  private parked() {
    const shape = parkedCar();
    const mat = (color: number, roughness: number, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
    const paint = new THREE.MeshPhysicalMaterial({ roughness: 0.45, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.08 });
    const n = this.map.cars.length;
    this.carMeshes = ([[shape.paint, paint], [shape.glass, mat(0x14181b, 0.08)], [shape.dark, mat(0x17181a, 0.8)], [shape.lights, mat(0xe8ecee, 0.15)], [shape.rear, mat(0x8a1512, 0.3)]] as const).map(
      ([g, material]) => new THREE.InstancedMesh(g, material, n),
    );
    const colors = [0xe9e9e6, 0x2a2c2f, 0x8c9196, 0x55595e, 0x27364f, 0x7a1f1f, 0xb9bcbe, 0x1c1d1f];
    this.map.cars.forEach(([x, z, heading], index) => {
      const { terrain } = this.ground;
      const up = new THREE.Vector3(0, 1, 0);
      if (terrain) {
        const [gx, gz] = terrain.gradient(x, z);
        up.set(-gx, 1, -gz).normalize();
      }
      const y = this.ground.hump(x, z);
      const obstacle = new Obstacle({ kind: 'box', half: new THREE.Vector3(0.88, 0.72, 2.0) }, new THREE.Vector3(x, y, z).addScaledVector(up, 0.72), { heading, mass: 1150, up });
      this.obstacles.items.push(obstacle);
      this.cars.push({ obstacle, index });
      this.carMeshes[0].setColorAt(index, new THREE.Color(colors[(index * 5) % colors.length]));
      this.placeCar(obstacle, index);
    });
    for (const mesh of this.carMeshes) {
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
  }

  private placeCar(o: Obstacle, index: number) {
    const m = new THREE.Matrix4().makeRotationFromQuaternion(o.rotation);
    m.setPosition(new THREE.Vector3(0, -0.72, 0).applyQuaternion(o.rotation).add(o.position));
    for (const mesh of this.carMeshes) {
      mesh.setMatrixAt(index, m);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private setFragile(f: Fallen, matrix: THREE.Matrix4) {
    for (const mesh of f.meshes) {
      mesh.setMatrixAt(f.index, matrix);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  update(carPos: THREE.Vector3, _carRot: THREE.Quaternion, _carVel: THREE.Vector3, dt: number) {
    if (this.water) {
      const drift = this.water.normalMap!.offset;
      drift.x = (drift.x + dt * 0.012) % 1;
      drift.y = (drift.y + dt * 0.02) % 1;
    }
    for (const g of this.groves) {
      g.near.visible = Math.hypot(g.x - carPos.x, g.z - carPos.z) < 150;
      g.far.visible = !g.near.visible;
    }
    for (const { obstacle, index } of this.cars) if (obstacle.awake) this.placeCar(obstacle, index);
    for (const f of this.fragile) if (f.obstacle.broken && f.angle === 0) this.falling.add(f);
    for (const f of this.falling) {
      // Topples the way it was hit, sliding a little
      const hit = f.obstacle.broken!;
      const speed = Math.hypot(hit.x, hit.z);
      f.rate += (Math.sin(f.angle) * 5 + 2 + speed * (f.angle === 0 ? 20 : 0) * 0.02) * dt;
      f.angle = Math.min(f.angle + Math.max(f.rate, 0.001) * dt, Math.PI / 2 - 0.03);
      const left = 1 - f.angle / (Math.PI / 2);
      f.slid.addScaledVector(new THREE.Vector3(hit.x, 0, hit.z), dt * 0.7 * left);
      const axis = new THREE.Vector3(hit.z, 0, -hit.x);
      if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0);
      const at = new THREE.Vector3().setFromMatrixPosition(f.home).add(f.slid);
      const m = new THREE.Matrix4().makeRotationAxis(axis.normalize(), f.angle).multiply(new THREE.Matrix4().extractRotation(f.home));
      this.setFragile(f, m.setPosition(at));
      if (left < 0.021) this.falling.delete(f);
    }
  }

  lost(at: THREE.Vector3) {
    return at.y < (this.ground.terrain ? this.ground.hump(at.x, at.z) : 0) - 4;
  }

  reset() {
    this.obstacles.reset();
    this.falling.clear();
    for (const f of this.fragile) {
      if (f.angle === 0) continue;
      f.angle = f.rate = 0;
      f.slid.set(0, 0, 0);
      this.setFragile(f, f.home);
    }
    for (const { obstacle, index } of this.cars) this.placeCar(obstacle, index);
  }

  get streets() {
    return this.map.streets;
  }

  open(x: number, z: number, country = false) {
    return country ? this.ground.kindAt(x, z) > 0 : this.ground.paved(x, z);
  }

  streetAt(x: number, z: number) {
    let best = 13;
    let name = '';
    for (const s of this.map.streets) {
      for (let i = 2; i < s.p.length; i += 2) {
        const [ax, az, bx, bz] = [s.p[i - 2], s.p[i - 1], s.p[i], s.p[i + 1]];
        const l = (bx - ax) ** 2 + (bz - az) ** 2;
        const t = l ? THREE.MathUtils.clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / l, 0, 1) : 0;
        const d = Math.hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t);
        if (d < best) [best, name] = [d, s.n];
      }
    }
    return name;
  }
}

