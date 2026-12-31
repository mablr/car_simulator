import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { type Matter, Obstacle } from '../physics/obstacles';
import {
  armcoMetalPbr,
  asphaltTrackPbr,
  brushedMetalPbr,
  concreteBarrierPbr,
  meshGrillePbr,
  paintedKerbPbr,
} from '../render/pbrTextures';
import { drawn, lettering } from '../render/texture';
import { place } from '../render/place';
import { isHandheld } from '../render/quality';
import type { Fixture } from './fixtures';
import { KERB_PROFILE, kerbWidth } from './kerbs';
import { Audience, type Seat } from './spectators';
import { awningPosts, booths, brakingBoards, flags, guardrails, lightPanels, type Stand, type Stretch, tecpro, tyreWalls } from './trackside';
import {
  SPA_SCENERY_DATA,
  type SpaBarrierRun,
  type SpaBrakeBoard,
  type SpaBridge,
  type SpaGrandstand,
  type SpaKerb,
  type SpaSceneryData,
  type SpaSpot,
} from './spaSceneryData';
import { still } from './scatter';

/**
 * Dedicated 3D daylight Formula 1 Belgian Grand Prix (Circuit de Spa-Francorchamps)
 * scenery layer.
 *
 * Grounded directly onto `CityGround` / `Terrain`, cut into map squares that are skipped
 * when out of view or too far to be made out, with strict road- and track-clearance
 * verification so zero solid obstacles can ever intrude on the 13 m GP circuit or
 * pit lane.
 */
export interface SpaSceneryHost {
  groundAt(x: number, z: number): number;
  normalAt?(x: number, z: number): [number, number, number];
  addObstacle?(obstacle: Obstacle): void;
  /** Optional road clearance guard so no solid prop can ever spawn inside a road */
  kindAt?(x: number, z: number): number;
}

/** Steel, or concrete that shows marks up to `top`, turned like the thing it belongs to: from `low` up to `high` above its foot */
function block(at: { x: number; y: number; z: number; heading: number }, lx: number, lz: number, hx: number, hz: number, low: number, high: number, matter: Matter = 'metal'): Obstacle {
  const [cos, sin] = [Math.cos(at.heading), Math.sin(at.heading)];
  const o = new Obstacle({ kind: 'box', half: new THREE.Vector3(hx, (high - low) / 2, hz) }, new THREE.Vector3(at.x + lx * cos + lz * sin, at.y + (low + high) / 2, at.z - lx * sin + lz * cos), { heading: at.heading, matter });
  if (matter === 'stone') o.stone = at.y + high;
  return o;
}

// ---------------------------------------------------------------------------
// Node-safe Texture & Geometry Helpers (zero NaN, zero GPU leaks)
// ---------------------------------------------------------------------------

function safeDrawn(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  anisotropy = 8,
): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([220, 218, 212, 255]), 1, 1);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  return drawn(width, height, draw, anisotropy);
}

function hexCss(hex: number): string {
  return `#${(hex & 0xffffff).toString(16).padStart(6, '0')}`;
}

function isLightHex(hex: number): boolean {
  const r = (hex >> 16) & 0xff;
  const g = (hex >> 8) & 0xff;
  const b = hex & 0xff;
  return r * 0.299 + g * 0.587 + b * 0.114 > 158;
}

const _tmpColor = new THREE.Color();

/** Convert geometry to non-indexed with uniform attributes (position, normal, uv[, color]). */
function prepGeo(src: THREE.BufferGeometry, colorHex?: number): THREE.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src;
  if (g !== src) src.dispose();
  if (!g.attributes.normal) g.computeVertexNormals();
  const pos = g.attributes.position;
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
  }
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv' && key !== 'color') {
      g.deleteAttribute(key);
    }
  }
  if (colorHex !== undefined) {
    _tmpColor.setHex(colorHex);
    const r = Math.round(_tmpColor.r * 255);
    const gr = Math.round(_tmpColor.g * 255);
    const b = Math.round(_tmpColor.b * 255);
    const bytes = new Uint8Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const o = i * 3;
      bytes[o] = r;
      bytes[o + 1] = gr;
      bytes[o + 2] = b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(bytes, 3, true));
  } else if (g.attributes.color) {
    g.deleteAttribute('color');
  }
  return g;
}

/** Merge geometries, dispose temporary pieces, and compute finite bounds. */
function safeMerge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i++) parts[i].dispose();
  if (!merged) throw new Error('SpaScenery: failed to merge BufferGeometries');
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function finalizeInstanced(mesh: THREE.InstancedMesh, inflateRadius = 0): void {
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  if (inflateRadius > 0 && mesh.boundingSphere) mesh.boundingSphere.radius += inflateRadius;
  mesh.frustumCulled = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
}

/** Deterministic fast PRNG (Mulberry32) for consistent crowds & forest clusters. */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fast flat-list triangle/quad builder for merged static Spa circuit meshes. */
class MeshBuilder {
  private readonly pos: number[] = [];
  private readonly norm: number[] = [];
  private readonly uv: number[] = [];
  private readonly col: number[] = [];
  private readonly idx: number[] = [];

  constructor(private readonly colored: boolean) {}

  get empty(): boolean {
    return this.pos.length === 0;
  }

  /** Push a single quad (a, b, c, d in CCW order as seen from the front). */
  quad(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    u0: number, v0: number, u1: number, v1: number,
    r = 255, g = 255, b = 255,
  ): void {
    const ux = cx - ax, uy = cy - ay, uz = cz - az;
    const vx = dx - bx, vy = dy - by, vz = dz - bz;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) return;
    const inv = 1 / len;
    nx *= inv;
    ny *= inv;
    nz *= inv;

    const o = this.pos.length / 3;
    this.vert(ax, ay, az, nx, ny, nz, u0, v0, r, g, b);
    this.vert(bx, by, bz, nx, ny, nz, u1, v0, r, g, b);
    this.vert(cx, cy, cz, nx, ny, nz, u1, v1, r, g, b);
    this.vert(dx, dy, dz, nx, ny, nz, u0, v1, r, g, b);
    this.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }

  /** A level piece of floor between two rows of corners, front and back, each corner as light as it says (0 to 1) */
  floor(front: readonly [number, number, number][], back: readonly [number, number, number][], uv: (row: 0 | 1, i: number) => [number, number], light: (row: 0 | 1, i: number) => number, colorHex: number): void {
    _tmpColor.setHex(colorHex);
    const o = this.pos.length / 3;
    ([front, back] as const).forEach((row, k) => row.forEach((p, i) => {
      const [u, v] = uv(k as 0 | 1, i), l = light(k as 0 | 1, i) * 255;
      this.vert(p[0], p[1], p[2], 0, 1, 0, u, v, Math.round(_tmpColor.r * l), Math.round(_tmpColor.g * l), Math.round(_tmpColor.b * l));
    }));
    const n = front.length;
    for (let i = 0; i < n - 1; i++) this.idx.push(o + i, o + i + 1, o + n + i + 1, o + i, o + n + i + 1, o + n + i);
  }

  /** Push a single triangle (a, b, c in CCW order). */
  tri(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    r = 255, g = 255, b = 255,
  ): void {
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) return;
    const inv = 1 / len;
    nx *= inv;
    ny *= inv;
    nz *= inv;
    const o = this.pos.length / 3;
    this.idx.push(o, o + 1, o + 2);
    this.vert(ax, ay, az, nx, ny, nz, 0, 0, r, g, b);
    this.vert(bx, by, bz, nx, ny, nz, 1, 0, r, g, b);
    this.vert(cx, cy, cz, nx, ny, nz, 0.5, 1, r, g, b);
  }

  /** Push a yaw-oriented box around world origin `(ox, oy, oz)`. */
  box(
    ox: number, oy: number, oz: number,
    cosY: number, sinY: number,
    lx: number, ly: number, lz: number,
    w: number, h: number, d: number,
    colorHex: number,
    uvScale = 1,
  ): void {
    _tmpColor.setHex(colorHex);
    const r = Math.round(_tmpColor.r * 255);
    const g = Math.round(_tmpColor.g * 255);
    const b = Math.round(_tmpColor.b * 255);
    const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5;
    const x0 = lx - hw, x1 = lx + hw;
    const y0 = ly - hh, y1 = ly + hh;
    const z0 = lz - hd, z1 = lz + hd;

    const wx = (x: number, z: number) => ox + x * cosY + z * sinY;
    const wz = (x: number, z: number) => oz - x * sinY + z * cosY;

    const p000x = wx(x0, z0), p000z = wz(x0, z0);
    const p100x = wx(x1, z0), p100z = wz(x1, z0);
    const p001x = wx(x0, z1), p001z = wz(x0, z1);
    const p101x = wx(x1, z1), p101z = wz(x1, z1);
    const wy0 = oy + y0, wy1 = oy + y1;

    // +Z front
    this.quad(p001x, wy0, p001z, p101x, wy0, p101z, p101x, wy1, p101z, p001x, wy1, p001z, 0, 0, w * uvScale, h * uvScale, r, g, b);
    // -Z back
    this.quad(p100x, wy0, p100z, p000x, wy0, p000z, p000x, wy1, p000z, p100x, wy1, p100z, 0, 0, w * uvScale, h * uvScale, r, g, b);
    // +X left
    this.quad(p101x, wy0, p101z, p100x, wy0, p100z, p100x, wy1, p100z, p101x, wy1, p101z, 0, 0, d * uvScale, h * uvScale, r, g, b);
    // -X right
    this.quad(p000x, wy0, p000z, p001x, wy0, p001z, p001x, wy1, p001z, p000x, wy1, p000z, 0, 0, d * uvScale, h * uvScale, r, g, b);
    // +Y top
    this.quad(p001x, wy1, p001z, p101x, wy1, p101z, p100x, wy1, p100z, p000x, wy1, p000z, 0, 0, w * uvScale, d * uvScale, r, g, b);
    // -Y bottom
    this.quad(p000x, wy0, p000z, p100x, wy0, p100z, p101x, wy0, p101z, p001x, wy0, p001z, 0, 0, w * uvScale, d * uvScale, r, g, b);
  }

  /** Push a slender structural strut between two local points `(ax,ay,az)` and `(bx,by,bz)`. */
  strut(
    ox: number, oy: number, oz: number,
    cosY: number, sinY: number,
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    thick: number,
    colorHex: number,
  ): void {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return;
    _tmpColor.setHex(colorHex);
    const r = Math.round(_tmpColor.r * 255);
    const g = Math.round(_tmpColor.g * 255);
    const b = Math.round(_tmpColor.b * 255);

    const tx = dx / len, ty = dy / len, tz = dz / len;
    let rx = 0, ry = 1, rz = 0;
    if (Math.abs(ty) > 0.9) { rx = 1; ry = 0; rz = 0; }
    let ux = ty * rz - tz * ry;
    let uy = tz * rx - tx * rz;
    let uz = tx * ry - ty * rx;
    const ulen = Math.hypot(ux, uy, uz) || 1;
    ux = (ux / ulen) * thick * 0.5;
    uy = (uy / ulen) * thick * 0.5;
    uz = (uz / ulen) * thick * 0.5;
    const vx = ty * uz - tz * uy;
    const vy = tz * ux - tx * uz;
    const vz = tx * uy - ty * ux;

    const toW = (x: number, y: number, z: number): [number, number, number] => [
      ox + x * cosY + z * sinY,
      oy + y,
      oz - x * sinY + z * cosY,
    ];

    const a0 = toW(ax - ux - vx, ay - uy - vy, az - uz - vz);
    const a1 = toW(ax + ux - vx, ay + uy - vy, az + uz - vz);
    const a2 = toW(ax + ux + vx, ay + uy + vy, az + uz + vz);
    const a3 = toW(ax - ux + vx, ay - uy + vy, az - uz + vz);
    const b0 = toW(bx - ux - vx, by - uy - vy, bz - uz - vz);
    const b1 = toW(bx + ux - vx, by + uy - vy, bz + uz - vz);
    const b2 = toW(bx + ux + vx, by + uy + vy, bz + uz + vz);
    const b3 = toW(bx - ux + vx, by - uy + vy, bz - uz + vz);

    this.quad(a0[0], a0[1], a0[2], a1[0], a1[1], a1[2], b1[0], b1[1], b1[2], b0[0], b0[1], b0[2], 0, 0, 1, len, r, g, b);
    this.quad(a1[0], a1[1], a1[2], a2[0], a2[1], a2[2], b2[0], b2[1], b2[2], b1[0], b1[1], b1[2], 0, 0, 1, len, r, g, b);
    this.quad(a2[0], a2[1], a2[2], a3[0], a3[1], a3[2], b3[0], b3[1], b3[2], b2[0], b2[1], b2[2], 0, 0, 1, len, r, g, b);
    this.quad(a3[0], a3[1], a3[2], a0[0], a0[1], a0[2], b0[0], b0[1], b0[2], b3[0], b3[1], b3[2], 0, 0, 1, len, r, g, b);
  }

  /** Push a vertical tapered cylinder prism (6 or 8 sides) around world `(cx, y0..y1, cz)`. */
  cylinder(
    cx: number, y0: number, y1: number, cz: number,
    rBot: number, rTop: number,
    sides: number,
    colorHex: number,
  ): void {
    _tmpColor.setHex(colorHex);
    const r = Math.round(_tmpColor.r * 255);
    const g = Math.round(_tmpColor.g * 255);
    const b = Math.round(_tmpColor.b * 255);
    const step = (Math.PI * 2) / sides;
    for (let i = 0; i < sides; i++) {
      const a0 = i * step;
      const a1 = (i + 1) * step;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      this.quad(
        cx + c1 * rBot, y0, cz + s1 * rBot,
        cx + c0 * rBot, y0, cz + s0 * rBot,
        cx + c0 * rTop, y1, cz + s0 * rTop,
        cx + c1 * rTop, y1, cz + s1 * rTop,
        0, 0, 1, 1, r, g, b,
      );
    }
  }

  private vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, r: number, g: number, b: number): void {
    this.pos.push(x, y, z);
    this.norm.push(nx, ny, nz);
    this.uv.push(u, v);
    if (this.colored) this.col.push(r, g, b);
  }

  /** All of it in one piece */
  build(): THREE.BufferGeometry {
    return this.pick(this.idx);
  }

  /** One piece for each map square of `side` metres, so that those out of view cost nothing */
  cells(side: number): THREE.BufferGeometry[] {
    const { pos, idx } = this;
    const found = new Map<string, number[]>();
    for (let i = 0; i < idx.length; i += 3) {
      // Both halves of a quad begin at the same corner, and so stay together
      const a = idx[i] * 3;
      const key = `${Math.floor(pos[a] / side)}/${Math.floor(pos[a + 2] / side)}`;
      let list = found.get(key);
      if (!list) found.set(key, (list = []));
      list.push(idx[i], idx[i + 1], idx[i + 2]);
    }
    return [...found.values()].map((list) => this.pick(list));
  }

  private pick(idx: number[]): THREE.BufferGeometry {
    const seen = new Map<number, number>();
    const old: number[] = [];
    const index = idx.map((i) => {
      let k = seen.get(i);
      if (k === undefined) seen.set(i, (k = old.push(i) - 1));
      return k;
    });
    const n = old.length;
    const pos = new Float32Array(n * 3), uv = new Float32Array(n * 2), norm = new Int8Array(n * 4), col = new Uint8Array(this.colored ? n * 4 : 0);
    old.forEach((from, k) => {
      for (let c = 0; c < 3; c++) {
        pos[k * 3 + c] = this.pos[from * 3 + c];
        norm[k * 4 + c] = Math.round(this.norm[from * 3 + c] * 127);
        if (this.colored) col[k * 4 + c] = this.col[from * 3 + c];
      }
      uv[k * 2] = this.uv[from * 2];
      uv[k * 2 + 1] = this.uv[from * 2 + 1];
      if (this.colored) col[k * 4 + 3] = 255;
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(norm, 4, true));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    if (this.colored) geo.setAttribute('color', new THREE.BufferAttribute(col, 4, true));
    geo.setIndex(new THREE.BufferAttribute(new (n > 65535 ? Uint32Array : Uint16Array)(index), 1));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}

// ---------------------------------------------------------------------------
// Road & 13 m Track Clearance Guards (ZERO solid obstacles on track / pit lane)
// ---------------------------------------------------------------------------

/** Carriageway / asphalt / pit / paved road kinds in `CityGround`: 1..5. */
function isRoadKind(k: number): boolean {
  return k >= 1 && k <= 5;
}

/** Precomputed flat segment list for fast exact distance queries to the 7 km GP circuit centerline. */
class TrackLoopIndex {
  private readonly ax: Float64Array;
  private readonly az: Float64Array;
  private readonly dx: Float64Array;
  private readonly dz: Float64Array;
  private readonly invLenSq: Float64Array;
  readonly count: number;

  constructor(loop: readonly [number, number][]) {
    const n = loop.length;
    if (n < 2) {
      this.count = 0;
      this.ax = new Float64Array(0);
      this.az = new Float64Array(0);
      this.dx = new Float64Array(0);
      this.dz = new Float64Array(0);
      this.invLenSq = new Float64Array(0);
      return;
    }
    const segs = n;
    this.count = segs;
    this.ax = new Float64Array(segs);
    this.az = new Float64Array(segs);
    this.dx = new Float64Array(segs);
    this.dz = new Float64Array(segs);
    this.invLenSq = new Float64Array(segs);
    for (let i = 0; i < segs; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % n];
      const ddx = b[0] - a[0];
      const ddz = b[1] - a[1];
      const lenSq = ddx * ddx + ddz * ddz;
      this.ax[i] = a[0];
      this.az[i] = a[1];
      this.dx[i] = ddx;
      this.dz[i] = ddz;
      this.invLenSq[i] = lenSq > 1e-9 ? 1 / lenSq : 0;
    }
  }

  /** Minimum horizontal distance from `(x, z)` to the GP track centerline (Infinity if empty). */
  dist(x: number, z: number): number {
    const n = this.count;
    if (n === 0) return Infinity;
    let bestSq = Infinity;
    const ax = this.ax, az = this.az, dx = this.dx, dz = this.dz, inv = this.invLenSq;
    for (let i = 0; i < n; i++) {
      const px = x - ax[i];
      const pz = z - az[i];
      let t = (px * dx[i] + pz * dz[i]) * inv[i];
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const rx = px - dx[i] * t;
      const rz = pz - dz[i] * t;
      const dSq = rx * rx + rz * rz;
      if (dSq < bestSq) bestSq = dSq;
    }
    return Math.sqrt(bestSq);
  }
}

/** Check whether `(x, z)` and a ring of `radius` are completely off roads (kinds 1..5), water (8), and track centerline. */
function isClearOfRoad(
  host: SpaSceneryHost,
  track: TrackLoopIndex,
  x: number,
  z: number,
  radius: number,
  trackHalfClear = 7.0,
): boolean {
  if (track.count > 0 && track.dist(x, z) < trackHalfClear + radius) return false;
  const kindAt = host.kindAt;
  if (!kindAt) return true;
  const center = kindAt(x, z);
  if (isRoadKind(center) || center === 8) return false;
  if (radius <= 0.05) return true;
  for (let i = 0; i < 8; i++) {
    const a = i * (Math.PI * 0.25);
    const k = kindAt(x + Math.cos(a) * radius, z + Math.sin(a) * radius);
    if (isRoadKind(k) || k === 8) return false;
  }
  if (radius > 1.8) {
    const mid = radius * 0.5;
    for (let i = 0; i < 4; i++) {
      const a = i * (Math.PI * 0.5) + 0.39;
      const k = kindAt(x + Math.cos(a) * mid, z + Math.sin(a) * mid);
      if (isRoadKind(k) || k === 8) return false;
    }
  }
  return true;
}

/** Validate a candidate prop position `(x, z)`; nudge outward if needed, or return `null`. */
function findSafeSpot(
  host: SpaSceneryHost,
  track: TrackLoopIndex,
  x: number,
  z: number,
  radius: number,
  maxNudge = 3.5,
  trackHalfClear = 7.0,
): [number, number] | null {
  if (isClearOfRoad(host, track, x, z, radius, trackHalfClear)) return [x, z];
  if (maxNudge <= 0) return null;
  const steps = [1.4, 2.6, maxNudge];
  for (let si = 0; si < steps.length; si++) {
    const dist = steps[si];
    if (dist > maxNudge + 1e-4) continue;
    for (let di = 0; di < 8; di++) {
      const a = di * (Math.PI * 0.25);
      const nx = x + Math.cos(a) * dist;
      const nz = z + Math.sin(a) * dist;
      if (isClearOfRoad(host, track, nx, nz, radius, trackHalfClear)) return [nx, nz];
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Procedural Node-Safe CanvasTextures (Bridges, Brake Boards, Flags, Catchfence)
// ---------------------------------------------------------------------------

interface BridgeBandSpec {
  label: string;
  subtitle: string;
  primaryHex: number;
  accentHex: number;
  belgianFlag?: boolean;
}

/** 1024×1024 stacked horizontal strip atlas for Start/Finish gantry + up to 7 sponsor bridges. */
function makeBridgeBannerAtlas(bands: readonly BridgeBandSpec[]): THREE.Texture {
  const count = Math.max(1, Math.min(8, bands.length));
  const tex = safeDrawn(1024, 1024, (ctx) => {
    const bandH = 1024 / count;
    for (let i = 0; i < count; i++) {
      const b = bands[i];
      const y = i * bandH;
      const bg = hexCss(b.primaryHex);
      const acc = hexCss(b.accentHex);
      const textCol = isLightHex(b.primaryHex) ? '#14171d' : '#f7f5ee';

      // Base composite aluminum panel
      ctx.fillStyle = bg;
      ctx.fillRect(0, y, 1024, bandH);

      // Subtle architectural vertical panel seams
      ctx.fillStyle = 'rgba(0,0,0,0.06)';
      for (let sx = 0; sx < 1024; sx += 64) ctx.fillRect(sx, y, 2, bandH);

      // Sleek diagonal motorsport end-flashes
      const drawFlash = (left: boolean) => {
        ctx.save();
        ctx.beginPath();
        if (left) {
          ctx.moveTo(0, y);
          ctx.lineTo(136, y);
          ctx.lineTo(96, y + bandH);
          ctx.lineTo(0, y + bandH);
        } else {
          ctx.moveTo(1024, y);
          ctx.lineTo(888, y);
          ctx.lineTo(928, y + bandH);
          ctx.lineTo(1024, y + bandH);
        }
        ctx.closePath();
        ctx.fillStyle = acc;
        ctx.fill();

        // Thin secondary racing stripe
        ctx.beginPath();
        if (left) {
          ctx.moveTo(148, y);
          ctx.lineTo(170, y);
          ctx.lineTo(130, y + bandH);
          ctx.lineTo(108, y + bandH);
        } else {
          ctx.moveTo(876, y);
          ctx.lineTo(854, y);
          ctx.lineTo(894, y + bandH);
          ctx.lineTo(916, y + bandH);
        }
        ctx.closePath();
        ctx.fillStyle = b.belgianFlag ? '#f5c818' : textCol;
        ctx.globalAlpha = 0.85;
        ctx.fill();
        ctx.restore();
      };
      drawFlash(true);
      drawFlash(false);

      // Optional Belgian tricolore corner stripes (Start/Finish & Belgian GP bridges)
      if (b.belgianFlag) {
        const stripeW = 24;
        const colors = ['#18191c', '#f5c818', '#d42020'];
        for (let c = 0; c < 3; c++) {
          ctx.fillStyle = colors[c];
          ctx.fillRect(14 + c * stripeW, y + 14, stripeW, bandH - 28);
          ctx.fillRect(1010 - (3 - c) * stripeW, y + 14, stripeW, bandH - 28);
        }
      } else {
        // FIA chequered end accents
        const sq = Math.max(8, Math.floor(bandH / 10));
        for (let c = 0; c < 4; c++) {
          for (let r = 0; r < 2; r++) {
            ctx.fillStyle = (c + r) % 2 === 0 ? '#16181c' : '#f4f2ea';
            ctx.fillRect(16 + c * sq, y + 14 + r * sq, sq, sq);
            ctx.fillRect(1008 - (c + 1) * sq, y + 14 + r * sq, sq, sq);
          }
        }
      }

      // Top & bottom trim rails
      ctx.fillStyle = acc;
      ctx.fillRect(0, y, 1024, Math.max(6, bandH * 0.065));
      ctx.fillRect(0, y + bandH - Math.max(6, bandH * 0.065), 1024, Math.max(6, bandH * 0.065));

      // Crisp motorsport typography
      const titlePx = Math.round(Math.min(54, bandH * 0.42));
      const subPx = Math.round(Math.min(20, bandH * 0.16));
      lettering(ctx, b.label.toUpperCase(), `900 ${titlePx}px`, textCol, 512, y + bandH * 0.44, undefined, 680);
      lettering(ctx, b.subtitle.toUpperCase(), `700 ${subPx}px`, acc === bg ? textCol : acc, 512, y + bandH * 0.77, undefined, 660);
    }
  }, 8);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** 768×256 3-panel FIA braking distance board atlas (`150`, `100`, `50` metres). */
function makeBrakeBoardTexture(): THREE.Texture {
  const tex = safeDrawn(768, 256, (ctx) => {
    const labels: readonly (150 | 100 | 50)[] = [150, 100, 50];
    const cellW = 256;
    for (let i = 0; i < 3; i++) {
      const x = i * cellW;
      // Crisp high-visibility FIA white board
      ctx.fillStyle = '#f6f5ef';
      ctx.fillRect(x, 0, cellW, 256);

      // Outer black border
      ctx.strokeStyle = '#181a1e';
      ctx.lineWidth = 14;
      ctx.strokeRect(x + 7, 7, cellW - 14, 242);

      // Spa Belgian red/yellow header stripe
      ctx.fillStyle = '#d42020';
      ctx.fillRect(x + 14, 14, (cellW - 28) * 0.5, 22);
      ctx.fillStyle = '#f5c818';
      ctx.fillRect(x + 14 + (cellW - 28) * 0.5, 14, (cellW - 28) * 0.5, 22);

      // Bold FIA distance numeral
      lettering(ctx, String(labels[i]), '900 118px', '#14161a', x + cellW * 0.5, 142, undefined, 214);
      lettering(ctx, 'METRES', '800 22px', '#b81e20', x + cellW * 0.5, 218, undefined, 190);
    }
  }, 8);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** 512×256 2-row flag atlas (top row: Belgian Tricolore, bottom row: FIA Checkered). */
function makeFlagTexture(): THREE.Texture {
  const tex = safeDrawn(512, 256, (ctx) => {
    // Top half (v = 0.5..1.0): Belgian Tricolore (Black | Yellow | Red vertical bands)
    ctx.fillStyle = '#17181c';
    ctx.fillRect(0, 0, 171, 128);
    ctx.fillStyle = '#f5c818';
    ctx.fillRect(171, 0, 170, 128);
    ctx.fillStyle = '#d42020';
    ctx.fillRect(341, 0, 171, 128);

    // Subtle fabric fold shading
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    for (let x = 0; x < 512; x += 32) ctx.fillRect(x, 0, 8, 128);

    // Bottom half (v = 0.0..0.5): Crisp FIA Checkered racing flag
    const cols = 12;
    const rows = 4;
    const cw = 512 / cols;
    const ch = 128 / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#16181c' : '#f4f4ef';
        ctx.fillRect(c * cw, 128 + r * ch, Math.ceil(cw), Math.ceil(ch));
      }
    }
  }, 4);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** 256×256 galvanized diamond wire FIA debris catch-fencing: how much of each dot is wire. Its colour is the same all over, and gaps have none that could bleed into it from afar. */
function makeCatchfenceTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([165, 170, 174, 180]), 1, 1);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  }
  const tex = safeDrawn(256, 256, (ctx) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 256, 256);
    // Horizontal tension steel cables (FIA debris catch cables)
    ctx.fillStyle = '#fff';
    for (const cy of [12, 86, 170, 244]) {
      ctx.fillRect(0, cy - 3, 256, 6);
    }
    // Fine diagonal chainlink diamond wire mesh
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 3.2;
    const step = 32;
    for (let i = -256; i <= 512; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + 256, 256);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(i, 256);
      ctx.lineTo(i + 256, 0);
      ctx.stroke();
    }
  }, 4);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

// ---------------------------------------------------------------------------
// Instanced Prop Geometries (Spectators, Ferris Wheel & Gondolas)
// ---------------------------------------------------------------------------

/** Rotating Spa Ferris wheel twin steel rims, radial tension spokes, and hub (centered at 0,0,0, spinning around +Z). */
function buildFerrisWheelGeometry(radius: number, spokes: number): THREE.BufferGeometry {
  const mb = new MeshBuilder(true);
  const rimHalfZ = 1.05;
  const innerR = radius * 0.62;
  const hubR = Math.max(1.4, radius * 0.10);
  const whiteSteel = 0xeef1f4;
  const redAccent = 0xd42020;
  const goldAccent = 0xf5c818;
  const darkSteel = 0x5c646e;

  // Central steel hub drum
  const segs = 12;
  for (let i = 0; i < segs; i++) {
    const a0 = (i * Math.PI * 2) / segs;
    const a1 = ((i + 1) * Math.PI * 2) / segs;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    mb.quad(
      c0 * hubR, s0 * hubR, -rimHalfZ - 0.35,
      c1 * hubR, s1 * hubR, -rimHalfZ - 0.35,
      c1 * hubR, s1 * hubR, rimHalfZ + 0.35,
      c0 * hubR, s0 * hubR, rimHalfZ + 0.35,
      0, 0, 1, 1, 212, 32, 32,
    );
    // Front & back hub face caps
    mb.tri(0, 0, rimHalfZ + 0.35, c0 * hubR, s0 * hubR, rimHalfZ + 0.35, c1 * hubR, s1 * hubR, rimHalfZ + 0.35, 245, 200, 24);
    mb.tri(0, 0, -rimHalfZ - 0.35, c1 * hubR, s1 * hubR, -rimHalfZ - 0.35, c0 * hubR, s0 * hubR, -rimHalfZ - 0.35, 245, 200, 24);
  }

  for (let i = 0; i < spokes; i++) {
    const a0 = (i * Math.PI * 2) / spokes;
    const a1 = ((i + 1) * Math.PI * 2) / spokes;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);

    // Outer twin rims & inner structural rings
    for (const zSide of [-rimHalfZ, rimHalfZ]) {
      mb.strut(0, 0, 0, 1, 0, c0 * radius, s0 * radius, zSide, c1 * radius, s1 * radius, zSide, 0.34, whiteSteel);
      mb.strut(0, 0, 0, 1, 0, c0 * innerR, s0 * innerR, zSide * 0.85, c1 * innerR, s1 * innerR, zSide * 0.85, 0.22, i % 2 === 0 ? redAccent : goldAccent);
      // Primary radial spoke
      mb.strut(0, 0, 0, 1, 0, c0 * hubR, s0 * hubR, zSide * 0.65, c0 * radius, s0 * radius, zSide, 0.18, whiteSteel);
    }
    // Crossbar axle for gondola hanger at outer rim
    mb.strut(0, 0, 0, 1, 0, c0 * radius, s0 * radius, -rimHalfZ, c0 * radius, s0 * radius, rimHalfZ, 0.16, darkSteel);
    // Diagonal rim brace
    mb.strut(0, 0, 0, 1, 0, c0 * radius, s0 * radius, -rimHalfZ, c1 * innerR, s1 * innerR, rimHalfZ * 0.85, 0.11, darkSteel);
  }

  return mb.build();
}

/** Enclosed Spa Ferris wheel observation gondola hanging cleanly below local origin `(0, 0, 0)`. */
function buildFerrisGondolaGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Suspension hanger rods
  parts.push(prepGeo(new THREE.BoxGeometry(0.10, 1.15, 0.10).translate(0, -0.58, -0.58), 0x8e959c));
  parts.push(prepGeo(new THREE.BoxGeometry(0.10, 1.15, 0.10).translate(0, -0.58, 0.58), 0x8e959c));
  // Gondola roof cap
  parts.push(prepGeo(new THREE.CylinderGeometry(0.75, 1.05, 0.35, 8).translate(0, -1.25, 0), 0xf4f5f6));
  // Tinted panoramic cabin glass midsection
  parts.push(prepGeo(new THREE.CylinderGeometry(1.02, 0.96, 0.95, 8).translate(0, -1.88, 0), 0x263242));
  // Painted lower gondola tub (white base -> tinted vibrantly via instanceColor)
  parts.push(prepGeo(new THREE.CylinderGeometry(0.98, 0.68, 0.92, 8).translate(0, -2.76, 0), 0xffffff));
  return safeMerge(parts);
}

// ---------------------------------------------------------------------------
// Main SpaScenery Class
// ---------------------------------------------------------------------------

/** Oriented box & circular exclusion zones so Ardennes spruces never clip through grandstands, bridges, or props. */
class SpruceExclusions {
  private readonly obbs: { cx: number; cz: number; cosY: number; sinY: number; halfW: number; halfD: number }[] = [];
  private readonly circles: { x: number; z: number; rSq: number }[] = [];

  addObb(cx: number, cz: number, cosY: number, sinY: number, halfW: number, halfD: number): void {
    this.obbs.push({ cx, cz, cosY, sinY, halfW, halfD });
  }

  addCircle(x: number, z: number, radius: number): void {
    this.circles.push({ x, z, rSq: radius * radius });
  }

  hits(x: number, z: number): boolean {
    for (let i = 0; i < this.circles.length; i++) {
      const c = this.circles[i];
      const dx = x - c.x;
      const dz = z - c.z;
      if (dx * dx + dz * dz <= c.rSq) return true;
    }
    for (let i = 0; i < this.obbs.length; i++) {
      const b = this.obbs[i];
      const dx = x - b.cx;
      const dz = z - b.cz;
      const lx = dx * b.cosY - dz * b.sinY;
      const lz = dx * b.sinY + dz * b.cosY;
      if (Math.abs(lx) <= b.halfW && Math.abs(lz) <= b.halfD) return true;
    }
    return false;
  }
}

/** Side of the map squares that are skipped when out of view, m */
const CELL = 240;
/** Beyond this a kerb is thinner than a dot on the screen, m */
const KERBS_SEEN = 520;

export class SpaScenery {
  readonly group = still(new THREE.Group());
  /** Where spruces grow. The map plants them among its other trees. */
  readonly spruces: { x: number; y: number; z: number; height: number }[] = [];
  /** What gives way to a car. The map puts it up among everything else that does. */
  readonly fixtures: Fixture[] = [];
  /** What stands still, square by square, with where it is, whether it throws a shadow, and how far off it shows, m */
  readonly pieces: { mesh: THREE.Mesh; x0: number; x1: number; z0: number; z1: number; casts: boolean; seen: number }[] = [];
  /** People in the stands */
  audience?: Audience;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  // Animated Ferris wheel state
  private ferrisWheelMesh: THREE.Mesh | null = null;
  private ferrisGondolaMesh: THREE.InstancedMesh | null = null;
  private ferrisHubX = 0;
  private ferrisHubY = 0;
  private ferrisHubZ = 0;
  private ferrisCosY = 1;
  private ferrisSinY = 0;
  private ferrisHeading = 0;
  private ferrisRadius = 0;
  private ferrisGondolaCount = 0;
  private ferrisAngle = 0;

  private elapsed = 0;

  // Zero-GC per-frame scratch math objects
  private readonly _mat = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _scale = new THREE.Vector3(1, 1, 1);
  private readonly _qYaw = new THREE.Quaternion();
  private readonly _qTilt = new THREE.Quaternion();
  private readonly _qComb = new THREE.Quaternion();
  private readonly _axisY = new THREE.Vector3(0, 1, 0);
  private readonly _axisZ = new THREE.Vector3(0, 0, 1);

  constructor(host: SpaSceneryHost, data: SpaSceneryData = SPA_SCENERY_DATA) {
    this.group.name = 'SpaScenery';

    const track = new TrackLoopIndex(data.trackLoop);
    const exclusions = new SpruceExclusions();
    // Shared builders to keep draw calls tightly batched (~18 total)
    const steelBuilder = new MeshBuilder(true);
    const concreteBuilder = new MeshBuilder(true);
    const emissiveBuilder = new MeshBuilder(true);
    const bannerBuilder = new MeshBuilder(false);
    const paddockBuilder = new MeshBuilder(true);

    // Prepare bridge & start/finish banner texture atlas bands up front
    const bannerBands: BridgeBandSpec[] = [
      {
        label: 'SPA-FRANCORCHAMPS',
        subtitle: 'BELGIAN GRAND PRIX · FIA FORMULA 1',
        primaryHex: 0x161c28,
        accentHex: 0xd42020,
        belgianFlag: true,
      },
    ];
    for (let i = 0; i < data.bridges.length && bannerBands.length < 8; i++) {
      const br = data.bridges[i];
      bannerBands.push({
        label: br.label || 'SPA-FRANCORCHAMPS',
        subtitle: 'CIRCUIT DE SPA-FRANCORCHAMPS · ARDENNES',
        primaryHex: br.primaryHex,
        accentHex: br.accentHex,
        belgianFlag: br.label.toUpperCase().includes('BELGIAN') || br.label.toUpperCase().includes('SPA'),
      });
    }

    // 1. Iconic Red & Yellow Belgian FIA Kerbs (1 draw call)
    this.buildKerbs(host, data.kerbs);

    // 2. Start/Finish Gantry + 5 Red Lights + Chequered Line + 20 Grid Boxes (1 markings draw call + shared steel/concrete/banners/emissives)
    this.buildStartFinishAndGrid(host, track, data.startFinish, data.gridSlots, steelBuilder, concreteBuilder, bannerBuilder, emissiveBuilder, bannerBands.length, exclusions);

    // 3. Overhead Motorsport Sponsor Bridges (shared steel + concrete + banners)
    this.buildBridges(host, track, data.bridges, steelBuilder, concreteBuilder, bannerBuilder, bannerBands.length, exclusions);

    // 4. Tiered Covered & Open Grandstands, and the people in them (a draw call for each stand in view)
    this.buildGrandstands(host, track, data.grandstands, exclusions);

    // 5. Iconic Spa Fan-Zone Ferris Wheel (2 animated draw calls + shared steel A-frame + concrete feet + emissive hub lights)
    this.buildFerrisWheel(host, track, data.ferrisWheel, steelBuilder, concreteBuilder, emissiveBuilder, exclusions);

    // 6. Trackside Safety Systems: Armco, TecPro, Tyre Walls, FIA Catch-Fencing 
    this.buildBarriers(host, track, data.barriers, steelBuilder, concreteBuilder);

    // 7. 150 / 100 / 50 m Braking Boards 
    this.buildBrakeBoards(host, track, data.brakeBoards, exclusions);

    // 8. Marshal Posts with Glowing Green/Yellow LED Flag Panels
    this.buildMarshalPosts(host, track, data.marshalPosts, concreteBuilder, exclusions);

    // 9. F1 Paddock Team Trucks & Hospitality Canopies (shared paddock)
    this.buildPaddockTrucks(host, track, data.paddockTrucks, paddockBuilder, exclusions);

    // 10. Animated Belgian Tricolore & Checkered Flags (they fly in the wind of the trees)
    this.buildFlags(host, track, data.flags, exclusions);

    // 11. Ardennes spruces: only where they stand
    this.placeSpruces(host, track, data.spruceClusters, exclusions);

    // Flush shared batched meshes (shared cached PBR textures are intentionally NOT tracked in `this.textures`)
    if (!steelBuilder.empty) {
      const steelPbr = armcoMetalPbr();
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          normalMap: steelPbr.normalMap,
          normalScale: new THREE.Vector2(0.65, 0.65),
          roughnessMap: steelPbr.roughnessMap,
          roughness: 0.85,
          metalnessMap: steelPbr.metalnessMap,
          metalness: 0.85,
        }),
      );
      this.put('spa-steel-structures', steelBuilder.cells(CELL), mat, true);
    }

    if (!concreteBuilder.empty) {
      const concretePbr = concreteBarrierPbr();
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          map: concretePbr.map,
          normalMap: concretePbr.normalMap,
          normalScale: new THREE.Vector2(0.85, 0.85),
          roughnessMap: concretePbr.roughnessMap,
          roughness: 1.0,
          metalness: 0.04,
        }),
      );
      this.put('spa-concrete-walls', concreteBuilder.cells(CELL * 3), mat, true);
    }

    if (!bannerBuilder.empty) {
      const metalPbr = brushedMetalPbr('aluminum');
      const tex = this.trackTex(makeBridgeBannerAtlas(bannerBands));
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          map: tex,
          normalMap: metalPbr.normalMap,
          normalScale: new THREE.Vector2(0.32, 0.32),
          roughnessMap: metalPbr.roughnessMap,
          roughness: 1.0,
          metalness: 0.22,
          // 4 cm in front of the girder: from the far end of a straight the depth buffer cannot tell them apart
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -4,
        }),
      );
      this.put('spa-bridge-banners', bannerBuilder.cells(CELL * 2), mat, true);
    }

    if (!emissiveBuilder.empty) {
      const mat = this.trackMat(
        new THREE.MeshBasicMaterial({
          vertexColors: true,
        }),
      );
      this.put('spa-emissives', emissiveBuilder.cells(CELL * 2), mat, false, false);
    }

    if (!paddockBuilder.empty) {
      const metalPbr = brushedMetalPbr('aluminum');
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          normalMap: metalPbr.normalMap,
          normalScale: new THREE.Vector2(0.35, 0.35),
          roughnessMap: metalPbr.roughnessMap,
          roughness: 1.0,
          metalness: 0.34,
        }),
      );
      this.put('spa-paddock-props', paddockBuilder.cells(CELL), mat, true);
    }
  }

  /** Pieces of one kind. `seen` is how far away they still show, m */
  private put(name: string, pieces: THREE.BufferGeometry[], mat: THREE.Material, casts: boolean, receives = true, seen = Infinity): void {
    for (const geo of pieces) {
      const mesh = new THREE.Mesh(this.trackGeo(geo), mat);
      mesh.name = name;
      mesh.castShadow = casts;
      mesh.receiveShadow = receives;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
      const { min, max } = geo.boundingBox!;
      this.pieces.push({ mesh, x0: min.x, x1: max.x, z0: min.z, z1: max.z, casts, seen });
    }
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private trackTex<T extends THREE.Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  // ---- 1. Iconic Red & Yellow Belgian FIA Kerbs (1 draw call) ----

  private buildKerbs(host: SpaSceneryHost, kerbs: readonly SpaKerb[]): void {
    if (!kerbs.length) return;
    const mb = new MeshBuilder(true);
    const stripeLen = 1.05;

    // Spa-Francorchamps signature FIA kerb colors: bold crimson red & racing yellow
    const RED: readonly [number, number, number] = [212, 32, 32];
    const YELLOW: readonly [number, number, number] = [245, 200, 24];

    for (let ki = 0; ki < kerbs.length; ki++) {
      const kerb = kerbs[ki];
      const pts = kerb.points;
      if (pts.length < 2) continue;

      const width = kerbWidth(kerb);
      const side = kerb.side >= 0 ? 1 : -1;

      // Resample kerb polyline into crisp ~1.05 m stations with smooth perpendiculars
      const samples: { x: number; z: number; nx: number; nz: number }[] = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i][0], az = pts[i][1];
        const bx = pts[i + 1][0], bz = pts[i + 1][1];
        const dx = bx - ax, dz = bz - az;
        const segLen = Math.hypot(dx, dz);
        if (segLen < 0.05) continue;
        const tx = dx / segLen, tz = dz / segLen;
        // Left perpendicular to (tx, tz) is (tz, -tx)
        const nx = tz * side;
        const nz = -tx * side;
        const steps = Math.max(1, Math.round(segLen / stripeLen));
        for (let s = 0; s < steps; s++) {
          const t = s / steps;
          samples.push({ x: ax + dx * t, z: az + dz * t, nx, nz });
        }
        if (i === pts.length - 2) {
          samples.push({ x: bx, z: bz, nx, nz });
        }
      }
      if (samples.length < 2) continue;

      // Smooth adjacent normals slightly so curved apex kerbs have zero kinks
      for (let i = 1; i < samples.length - 1; i++) {
        const ax = samples[i - 1].nx + samples[i].nx + samples[i + 1].nx;
        const az = samples[i - 1].nz + samples[i].nz + samples[i + 1].nz;
        const len = Math.hypot(ax, az);
        if (len > 1e-5) {
          samples[i].nx = ax / len;
          samples[i].nz = az / len;
        }
      }

      // Compute 4 bevelled cross-section profiles at each station:
      // [0] trackside lip (+0.038 m), [1] inner crown (+0.095 m), [2] outer crown (+0.075 m), [3] outer skirt (-0.055 m)
      const stations: { x: [number, number, number, number]; y: [number, number, number, number]; z: [number, number, number, number] }[] = [];
      const offsets = KERB_PROFILE.map(([across, high]) => [across * width, high]);

      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        const xs: [number, number, number, number] = [0, 0, 0, 0];
        const ys: [number, number, number, number] = [0, 0, 0, 0];
        const zs: [number, number, number, number] = [0, 0, 0, 0];
        let valid = true;
        for (let c = 0; c < 4; c++) {
          const px = s.x + s.nx * offsets[c][0];
          const pz = s.z + s.nz * offsets[c][0];
          const gy = host.groundAt(px, pz);
          if (!Number.isFinite(gy)) {
            valid = false;
            break;
          }
          xs[c] = px;
          ys[c] = gy + offsets[c][1];
          zs[c] = pz;
        }
        if (valid) stations.push({ x: xs, y: ys, z: zs });
      }

      for (let i = 0; i < stations.length - 1; i++) {
        const a = stations[i];
        const b = stations[i + 1];
        const col = i % 2 === 0 ? RED : YELLOW;
        const sideShade = 0.84;

        // Ensure outward/upward winding regardless of side (+1 vs -1) with v running along track for transverse kerb ribs
        for (let c = 0; c < 3; c++) {
          const shade = c === 1 ? 1.0 : sideShade;
          const r = Math.round(col[0] * shade);
          const g = Math.round(col[1] * shade);
          const bl = Math.round(col[2] * shade);
          const u0 = c / 3;
          const u1 = (c + 1) / 3;
          if (side > 0) {
            mb.quad(
              a.x[c + 1], a.y[c + 1], a.z[c + 1],
              a.x[c], a.y[c], a.z[c],
              b.x[c], b.y[c], b.z[c],
              b.x[c + 1], b.y[c + 1], b.z[c + 1],
              u1, 0, u0, 1, r, g, bl,
            );
          } else {
            mb.quad(
              a.x[c], a.y[c], a.z[c],
              a.x[c + 1], a.y[c + 1], a.z[c + 1],
              b.x[c + 1], b.y[c + 1], b.z[c + 1],
              b.x[c], b.y[c], b.z[c],
              u0, 0, u1, 1, r, g, bl,
            );
          }
        }
      }
    }

    if (mb.empty) return;
    const kerbPbr = paintedKerbPbr();
    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        map: kerbPbr.map,
        normalMap: kerbPbr.normalMap,
        normalScale: new THREE.Vector2(0.95, 0.95),
        roughnessMap: kerbPbr.roughnessMap,
        roughness: 1.0,
        metalness: 0.02,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    this.put('spa-kerbs', mb.cells(CELL), mat, false, true, KERBS_SEEN);
  }

  // ---- 2. Start/Finish Gantry + 5 Red Lights + Chequered Line + 20 Grid Boxes ----

  private buildStartFinishAndGrid(
    host: SpaSceneryHost,
    track: TrackLoopIndex,
    sf: SpaSpot & { width: number },
    gridSlots: readonly SpaSpot[],
    steel: MeshBuilder,
    concrete: MeshBuilder,
    banners: MeshBuilder,
    emissives: MeshBuilder,
    bandCount: number,
    exclusions: SpruceExclusions,
  ): void {
    const markings = new MeshBuilder(true);

    // Helper: append a ground-conformed painted quad in local (lx, lz) around (ox, oz, heading)
    const paintQuad = (
      ox: number, oz: number, cosY: number, sinY: number,
      x0: number, z0: number, x1: number, z1: number,
      r: number, g: number, b: number, yBias = 0.036,
    ) => {
      const wx = (lx: number, lz: number) => ox + lx * cosY + lz * sinY;
      const wz = (lx: number, lz: number) => oz - lx * sinY + lz * cosY;
      const ax = wx(x0, z0), az = wz(x0, z0), ay = host.groundAt(ax, az);
      const bx = wx(x1, z0), bz = wz(x1, z0), by = host.groundAt(bx, bz);
      const cx = wx(x1, z1), cz = wz(x1, z1), cy = host.groundAt(cx, cz);
      const dx = wx(x0, z1), dz = wz(x0, z1), dy = host.groundAt(dx, dz);
      if (!Number.isFinite(ay) || !Number.isFinite(by) || !Number.isFinite(cy) || !Number.isFinite(dy)) return;
      // Upward-facing (+Y) CCW winding with world-scaled UVs for subtle tarmac aggregate relief
      const u1 = Math.abs(x1 - x0) * 0.5;
      const v1 = Math.abs(z1 - z0) * 0.5;
      markings.quad(
        ax, ay + yBias, az,
        dx, dy + yBias, dz,
        cx, cy + yBias, cz,
        bx, by + yBias, bz,
        0, 0, u1, v1, r, g, b,
      );
    };

    // 2A. Painted Chequered Start/Finish Line + White Timing Sensor Strip
    {
      const cosY = Math.cos(sf.heading);
      const sinY = Math.sin(sf.heading);
      const w = Math.max(10.5, Math.min(18, sf.width || 13));
      const cols = 16;
      const rows = 2;
      const sqW = w / cols;
      const sqD = 0.72;
      for (let row = 0; row < rows; row++) {
        const z0 = (row - 1) * sqD;
        const z1 = z0 + sqD;
        for (let col = 0; col < cols; col++) {
          const x0 = -w * 0.5 + col * sqW;
          const x1 = x0 + sqW;
          const white = (row + col) % 2 === 0;
          const c = white ? 242 : 24;
          paintQuad(sf.x, sf.z, cosY, sinY, x0, z0, x1, z1, c, c, c, 0.040);
        }
      }
      // Crisp white FIA timing line just ahead & behind chequers
      paintQuad(sf.x, sf.z, cosY, sinY, -w * 0.5, sqD + 0.08, w * 0.5, sqD + 0.28, 245, 245, 242, 0.041);
      paintQuad(sf.x, sf.z, cosY, sinY, -w * 0.5, -sqD - 0.28, w * 0.5, -sqD - 0.08, 245, 245, 242, 0.041);
    }

    // 2B. 20 F1 Starting Grid Boxes (U-brackets + Yellow Driver Alignment Marks)
    for (let i = 0; i < gridSlots.length; i++) {
      const slot = gridSlots[i];
      const cosY = Math.cos(slot.heading);
      const sinY = Math.sin(slot.heading);
      const halfW = 1.12;
      const frontZ = 1.45;
      const sideLen = 1.85;
      const lineT = 0.16;

      // Front white stop line
      paintQuad(slot.x, slot.z, cosY, sinY, -halfW, frontZ - lineT, halfW, frontZ, 244, 244, 240, 0.036);
      // Left & right longitudinal side rails
      paintQuad(slot.x, slot.z, cosY, sinY, -halfW, frontZ - sideLen, -halfW + lineT, frontZ - lineT, 244, 244, 240, 0.036);
      paintQuad(slot.x, slot.z, cosY, sinY, halfW - lineT, frontZ - sideLen, halfW, frontZ - lineT, 244, 244, 240, 0.036);
      // Iconic FIA bright yellow lateral eye-line reference mark
      const sideSign = i % 2 === 0 ? 1 : -1;
      const yx0 = sideSign > 0 ? halfW + 0.10 : -halfW - 0.92;
      const yx1 = sideSign > 0 ? halfW + 0.92 : -halfW - 0.10;
      paintQuad(slot.x, slot.z, cosY, sinY, yx0, frontZ - 0.20, yx1, frontZ, 245, 200, 24, 0.038);
    }

    if (!markings.empty) {
      const tarmacPbr = asphaltTrackPbr();
      const geo = this.trackGeo(markings.build());
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          normalMap: tarmacPbr.normalMap,
          normalScale: new THREE.Vector2(0.55, 0.55),
          roughnessMap: tarmacPbr.roughnessMap,
          roughness: 0.92,
          metalness: 0.02,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
      );
      const mesh = new THREE.Mesh(geo, mat);
      mat.userData.retro = 1;
      mesh.name = 'spa-grid-markings';
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }

    // 2C. Overhead F1 Start/Finish Gantry + 5 Glowing Red FIA Starting Light Pods
    {
      const cosY = Math.cos(sf.heading);
      const sinY = Math.sin(sf.heading);
      let clearSpan = Math.max(15.2, (sf.width || 13) + 2.4);
      let legOffset = clearSpan * 0.5 + 0.65;
      let lx = 0, lz = 0, rx = 0, rz = 0;
      let ok = false;

      for (let attempt = 0; attempt < 12; attempt++) {
        legOffset = clearSpan * 0.5 + 0.65;
        lx = sf.x + legOffset * cosY;
        lz = sf.z - legOffset * sinY;
        rx = sf.x - legOffset * cosY;
        rz = sf.z + legOffset * sinY;
        if (isClearOfRoad(host, track, lx, lz, 0.65, 6.9) && isClearOfRoad(host, track, rx, rz, 0.65, 6.9)) {
          ok = true;
          break;
        }
        clearSpan += 1.0;
      }

      const gyC = host.groundAt(sf.x, sf.z);
      const gyL = host.groundAt(lx, lz);
      const gyR = host.groundAt(rx, rz);
      if (ok && Number.isFinite(gyC) && Number.isFinite(gyL) && Number.isFinite(gyR)) {
        const deckY = Math.max(gyC, gyL, gyR);
        const beamBotY = deckY + 6.45;
        const beamH = 1.95;
        const beamTopY = beamBotY + beamH;
        const footBotY = Math.min(gyL, gyR) - 3.0;
        const legHalf = 0.34;
        const silver = 0xb8bec4;
        const darkSteel = 0x353b44;
        const concreteHex = 0xe0e2e4;

        for (const side of [-1, 1] as const) {
          const sx = side * legOffset;
          const gySide = side > 0 ? gyL : gyR;
          const colBase = gySide - 0.15;
          const colH = beamTopY - colBase;

          // Concrete foundation plinth
          concrete.box(sf.x, 0, sf.z, cosY, sinY, sx, (footBotY + colBase + 0.55) * 0.5, 0, 1.32, colBase + 0.55 - footBotY, 1.32, concreteHex, 0.5);

          // 4 vertical steel corner chords + diagonal cross bracing
          for (const cxOff of [-legHalf, legHalf]) {
            for (const czOff of [-legHalf, legHalf]) {
              steel.box(sf.x, 0, sf.z, cosY, sinY, sx + cxOff, colBase + colH * 0.5, czOff, 0.09, colH, 0.09, silver);
            }
          }
          const bays = Math.max(5, Math.round(colH / 1.3));
          const bayH = colH / bays;
          for (let b = 0; b < bays; b++) {
            const y0 = colBase + b * bayH;
            const y1 = y0 + bayH;
            const flip = b % 2 === 0 ? 1 : -1;
            steel.box(sf.x, 0, sf.z, cosY, sinY, sx, y1, legHalf, legHalf * 2, 0.06, 0.06, darkSteel);
            steel.box(sf.x, 0, sf.z, cosY, sinY, sx, y1, -legHalf, legHalf * 2, 0.06, 0.06, darkSteel);
            steel.strut(sf.x, 0, sf.z, cosY, sinY, sx - flip * legHalf, y0, -legHalf, sx + flip * legHalf, y1, -legHalf, 0.05, silver);
            steel.strut(sf.x, 0, sf.z, cosY, sinY, sx + flip * legHalf, y0, legHalf, sx - flip * legHalf, y1, legHalf, 0.05, silver);
          }

          // Belgian vertical column trim stripes
          steel.box(sf.x, 0, sf.z, cosY, sinY, sx, gySide + 2.8, -legHalf - 0.06, 0.22, 3.0, 0.05, 0x181a1e);
          steel.box(sf.x, 0, sf.z, cosY, sinY, sx + 0.22 * side, gySide + 2.8, -legHalf - 0.06, 0.22, 3.0, 0.05, 0xf5c818);
          steel.box(sf.x, 0, sf.z, cosY, sinY, sx - 0.22 * side, gySide + 2.8, -legHalf - 0.06, 0.22, 3.0, 0.05, 0xd42020);

          const legWX = side > 0 ? lx : rx;
          const legWZ = side > 0 ? lz : rz;
          exclusions.addCircle(legWX, legWZ, 6.8);
          const foot = { x: legWX, y: gySide, z: legWZ, heading: sf.heading };
          host.addObstacle?.(block(foot, 0, 0, 0.66, 0.66, -3, 0.4, 'stone'));
          host.addObstacle?.(block(foot, 0, 0, legHalf + 0.05, legHalf + 0.05, 0.4, beamTopY - gySide));
        }
        exclusions.addObb(sf.x, sf.z, cosY, sinY, legOffset + 6.5, 6.5);

        // Overhead main steel box truss + elevated FIA timing tower pod
        const spanLen = legOffset * 2 + legHalf * 2;
        steel.box(sf.x, 0, sf.z, cosY, sinY, 0, beamBotY + beamH * 0.5, 0, spanLen, beamH, 0.92, darkSteel);
        steel.box(sf.x, 0, sf.z, cosY, sinY, 0, beamTopY + 0.10, 0, spanLen + 0.2, 0.16, 1.15, silver);
        steel.box(sf.x, 0, sf.z, cosY, sinY, 0, beamBotY - 0.08, 0, spanLen + 0.2, 0.14, 1.12, silver);
        // Central FIA digital race control timing box on top
        steel.box(sf.x, 0, sf.z, cosY, sinY, 0, beamTopY + 0.85, 0, 4.6, 1.25, 0.95, 0x1d222b);
        emissives.box(sf.x, 0, sf.z, cosY, sinY, 0, beamTopY + 0.85, -0.50, 3.8, 0.62, 0.04, 0xf5c818);

        // 5 Iconic FIA Red Starting Light Pods hanging cleanly beneath the front face
        const podSpacing = 2.05;
        for (let p = -2; p <= 2; p++) {
          const px = p * podSpacing;
          const podY = beamBotY - 0.62;
          const podZ = -0.78;
          // Mounting strut
          steel.box(sf.x, 0, sf.z, cosY, sinY, px, beamBotY - 0.14, podZ, 0.12, 0.32, 0.12, silver);
          // Matte carbon light pod housing
          steel.box(sf.x, 0, sf.z, cosY, sinY, px, podY, podZ, 0.64, 0.96, 0.28, 0x181b20);
          // Sun-hood visor
          steel.box(sf.x, 0, sf.z, cosY, sinY, px, podY + 0.48, podZ - 0.18, 0.68, 0.05, 0.28, 0x262a32);
          // 2 pairs of glowing crimson red starting lights (lower 2 rows lit) + unlit dark upper lenses
          for (const lxOff of [-0.15, 0.15]) {
            // Unlit upper row (abort/yellow housing)
            steel.box(sf.x, 0, sf.z, cosY, sinY, px + lxOff, podY + 0.26, podZ - 0.15, 0.18, 0.18, 0.03, 0x2e1c1c);
            // Lit bright FIA red starting lamps (middle + bottom rows)
            emissives.box(sf.x, 0, sf.z, cosY, sinY, px + lxOff, podY + 0.00, podZ - 0.155, 0.19, 0.19, 0.03, 0xff2222);
            emissives.box(sf.x, 0, sf.z, cosY, sinY, px + lxOff, podY - 0.26, podZ - 0.155, 0.19, 0.19, 0.03, 0xff2222);
            // Rear-facing repeaters so players see them looking back too
            emissives.box(sf.x, 0, sf.z, cosY, sinY, px + lxOff, podY - 0.13, podZ + 0.155, 0.16, 0.16, 0.03, 0xff2222);
          }
        }

        // Front & Rear Start/Finish Banner Quads (Band 0 = top of atlas)
        const v1 = 1.0 - 0.004;
        const v0 = 1.0 - 1 / bandCount + 0.004;
        const bw = legOffset - legHalf - 0.06;
        const by0 = beamBotY + 0.08;
        const by1 = beamTopY - 0.08;
        const zFront = -0.50;
        const zRear = 0.50;
        const wx = (x: number, z: number) => sf.x + x * cosY + z * sinY;
        const wz = (x: number, z: number) => sf.z - x * sinY + z * cosY;

        banners.quad(
          wx(bw, zFront), by0, wz(bw, zFront),
          wx(-bw, zFront), by0, wz(-bw, zFront),
          wx(-bw, zFront), by1, wz(-bw, zFront),
          wx(bw, zFront), by1, wz(bw, zFront),
          0.004, v0, 0.996, v1,
        );
        banners.quad(
          wx(-bw, zRear), by0, wz(-bw, zRear),
          wx(bw, zRear), by0, wz(bw, zRear),
          wx(bw, zRear), by1, wz(bw, zRear),
          wx(-bw, zRear), by1, wz(-bw, zRear),
          0.004, v0, 0.996, v1,
        );
      }
    }
  }

  // ---- 3. Overhead Motorsport Sponsor Bridges ----

  private buildBridges(
    host: SpaSceneryHost,
    track: TrackLoopIndex,
    bridges: readonly SpaBridge[],
    steel: MeshBuilder,
    concrete: MeshBuilder,
    banners: MeshBuilder,
    bandCount: number,
    exclusions: SpruceExclusions,
  ): void {
    if (!bridges.length) return;
    const silver = 0xb4bac0;
    const darkSteel = 0x3b424c;
    const concreteHex = 0xdfe2e5;

    for (let i = 0; i < bridges.length; i++) {
      const br = bridges[i];
      const cosY = Math.cos(br.heading);
      const sinY = Math.sin(br.heading);

      let clearSpan = Math.max(15.2, br.span + 1.8);
      let legOffset = clearSpan * 0.5 + 0.85;
      let lx = 0, lz = 0, rx = 0, rz = 0;
      let ok = false;

      for (let attempt = 0; attempt < 20; attempt++) {
        legOffset = clearSpan * 0.5 + 0.85;
        lx = br.x + legOffset * cosY;
        lz = br.z - legOffset * sinY;
        rx = br.x - legOffset * cosY;
        rz = br.z + legOffset * sinY;
        if (isClearOfRoad(host, track, lx, lz, 0.70, 7.0) && isClearOfRoad(host, track, rx, rz, 0.70, 7.0)) {
          ok = true;
          break;
        }
        clearSpan += 1.15;
      }
      if (!ok) continue;

      const gyC = host.groundAt(br.x, br.z);
      const gyL = host.groundAt(lx, lz);
      const gyR = host.groundAt(rx, rz);
      if (!Number.isFinite(gyC) || !Number.isFinite(gyL) || !Number.isFinite(gyR)) continue;

      const deckMaxY = Math.max(gyC, gyL, gyR);
      const beamBotY = deckMaxY + 6.15;
      const beamH = 2.25;
      const beamTopY = beamBotY + beamH;
      const bridgeDepth = 2.45;
      const footBotY = Math.min(gyL, gyR) - 3.4;
      const pierHalfX = 0.52;
      const pierHalfZ = 1.05;

      // Left & right steel truss support piers strictly outside the track
      for (const side of [-1, 1] as const) {
        const sx = side * legOffset;
        const gySide = side > 0 ? gyL : gyR;
        const colBase = gySide - 0.2;
        const colH = beamTopY - colBase;

        // Concrete ballast foundation sunk deeply into Ardennes slopes
        concrete.box(br.x, 0, br.z, cosY, sinY, sx, (footBotY + colBase + 0.65) * 0.5, 0, 1.65, colBase + 0.65 - footBotY, 2.75, concreteHex, 0.48);

        // 4 main vertical H-columns + horizontal ties & X-bracing
        for (const cxOff of [-pierHalfX, pierHalfX]) {
          for (const czOff of [-pierHalfZ, pierHalfZ]) {
            steel.box(br.x, 0, br.z, cosY, sinY, sx + cxOff, colBase + colH * 0.5, czOff, 0.14, colH, 0.14, silver);
          }
        }
        const bays = Math.max(4, Math.round(colH / 1.6));
        const bayH = colH / bays;
        for (let b = 0; b < bays; b++) {
          const y0 = colBase + b * bayH;
          const y1 = y0 + bayH;
          const flip = b % 2 === 0 ? 1 : -1;
          steel.box(br.x, 0, br.z, cosY, sinY, sx, y1, -pierHalfZ, pierHalfX * 2, 0.08, 0.08, darkSteel);
          steel.box(br.x, 0, br.z, cosY, sinY, sx, y1, pierHalfZ, pierHalfX * 2, 0.08, 0.08, darkSteel);
          steel.strut(br.x, 0, br.z, cosY, sinY, sx - flip * pierHalfX, y0, -pierHalfZ, sx + flip * pierHalfX, y1, -pierHalfZ, 0.06, darkSteel);
          steel.strut(br.x, 0, br.z, cosY, sinY, sx + flip * pierHalfX, y0, pierHalfZ, sx - flip * pierHalfX, y1, pierHalfZ, 0.06, darkSteel);
          steel.strut(br.x, 0, br.z, cosY, sinY, sx + side * pierHalfX, y0, -flip * pierHalfZ, sx + side * pierHalfX, y1, flip * pierHalfZ, 0.06, silver);
        }

        // Colored pier sponsor end-panel
        steel.box(br.x, 0, br.z, cosY, sinY, sx, gySide + 3.0, -pierHalfZ - 0.08, 1.15, 2.8, 0.08, br.primaryHex);
        steel.box(br.x, 0, br.z, cosY, sinY, sx, gySide + 3.0, pierHalfZ + 0.08, 1.15, 2.8, 0.08, br.primaryHex);

        const legWX = side > 0 ? lx : rx;
        const legWZ = side > 0 ? lz : rz;
        exclusions.addCircle(legWX, legWZ, 6.8);
        const foot = { x: legWX, y: gySide, z: legWZ, heading: br.heading };
        host.addObstacle?.(block(foot, 0, 0, 0.825, 1.375, -3, 0.45, 'stone'));
        host.addObstacle?.(block(foot, 0, 0, pierHalfX + 0.07, pierHalfZ + 0.07, 0.45, beamTopY - gySide));
      }
      exclusions.addObb(br.x, br.z, cosY, sinY, legOffset + 6.5, 6.8);

      // Enclosed pedestrian / sponsor bridge deck spanning between piers
      const fullSpan = legOffset * 2 + pierHalfX * 2 + 0.4;
      steel.box(br.x, 0, br.z, cosY, sinY, 0, beamBotY + beamH * 0.5, 0, fullSpan, beamH, bridgeDepth, br.primaryHex);
      // Underside structural soffit + upper parapet trim in accentHex
      steel.box(br.x, 0, br.z, cosY, sinY, 0, beamBotY - 0.12, 0, fullSpan + 0.2, 0.22, bridgeDepth + 0.18, darkSteel);
      steel.box(br.x, 0, br.z, cosY, sinY, 0, beamTopY + 0.12, 0, fullSpan + 0.2, 0.20, bridgeDepth + 0.18, br.accentHex);

      // Front & rear crisp procedural CanvasTexture signage panels
      const bandIdx = Math.min(bandCount - 1, i + 1);
      const v1 = 1 - bandIdx / bandCount - 0.004;
      const v0 = 1 - (bandIdx + 1) / bandCount + 0.004;
      const bw = legOffset - pierHalfX * 0.5;
      const by0 = beamBotY + 0.06;
      const by1 = beamTopY - 0.06;
      const zFront = -bridgeDepth * 0.5 - 0.04;
      const zRear = bridgeDepth * 0.5 + 0.04;
      const wx = (x: number, z: number) => br.x + x * cosY + z * sinY;
      const wz = (x: number, z: number) => br.z - x * sinY + z * cosY;

      banners.quad(
        wx(bw, zFront), by0, wz(bw, zFront),
        wx(-bw, zFront), by0, wz(-bw, zFront),
        wx(-bw, zFront), by1, wz(-bw, zFront),
        wx(bw, zFront), by1, wz(bw, zFront),
        0.004, v0, 0.996, v1,
      );
      banners.quad(
        wx(-bw, zRear), by0, wz(-bw, zRear),
        wx(bw, zRear), by0, wz(bw, zRear),
        wx(bw, zRear), by1, wz(bw, zRear),
        wx(-bw, zRear), by1, wz(-bw, zRear),
        0.004, v0, 0.996, v1,
      );
    }
  }

  // ---- 4. Tiered Covered & Open Spectator Grandstands ----

  private buildGrandstands(
    host: SpaSceneryHost,
    track: TrackLoopIndex,
    grandstands: readonly SpaGrandstand[],
    exclusions: SpruceExclusions,
  ): void {
    if (!grandstands.length) return;
    const struct = new MeshBuilder(true);
    const rng = makeRng(0x5ba7f123);

    const stands: Seat[][] = [];
    let party = 0;

    const concreteLight = 0xa8acb0;
    const concreteDark = 0x74787d;
    const railSteel = 0xc6ccd2;
    const roofSoffit = 0xebedf0;
    const roofTop = 0x3f4650;
    // The rows themselves lie in the shade of those who sit there
    const tread = [0x7c8085, 0x74787c];
    const benches = [0x33475f, 0x5e2628, 0x565b61, 0x2f4a4c];
    /** The straight, La Source and Raidillon are sold out; elsewhere there is room */
    const sold = [0.96, 0.95, 0.9, 0.93, 0.8, 0.84, 0.97, 0.88, 0.7, 0.8, 0.9];

    for (let gi = 0; gi < grandstands.length; gi++) {
      const gs = grandstands[gi];
      const tiers = Math.max(3, Math.min(14, Math.round(gs.tiers || 6)));
      const length = Math.max(12, Math.min(125, gs.length || 30));
      const tierD = 0.88;
      const tierH = 0.52;
      const totalD = tiers * tierD + 1.4;
      const checkR = Math.min(5.5, totalD * 0.42);

      // Verify grandstand center & front lip are cleanly off the track & roads
      const cosY = Math.cos(gs.heading);
      const sinY = Math.sin(gs.heading);
      let gx = gs.x, gz = gs.z;

      const frontSafe = (cx: number, cz: number): boolean => {
        // Check center, front lip (+Z), and both ends along X
        const fz = totalD * 0.5 + 0.6;
        const pts: [number, number][] = [
          [cx, cz],
          [cx + fz * sinY, cz + fz * cosY],
          [cx + length * 0.44 * cosY + fz * sinY, cz - length * 0.44 * sinY + fz * cosY],
          [cx - length * 0.44 * cosY + fz * sinY, cz + length * 0.44 * sinY + fz * cosY],
        ];
        for (let pi = 0; pi < pts.length; pi++) {
          if (!isClearOfRoad(host, track, pts[pi][0], pts[pi][1], 1.1, 7.4)) return false;
        }
        return true;
      };

      if (!frontSafe(gx, gz)) {
        // Try nudging backward along -Z (away from track)
        let nudged = false;
        for (const shift of [2.5, 5.0, 8.0, 11.5]) {
          const tx = gs.x - shift * sinY;
          const tz = gs.z - shift * cosY;
          if (frontSafe(tx, tz)) {
            gx = tx;
            gz = tz;
            nudged = true;
            break;
          }
        }
        if (!nudged) {
          const spot = findSafeSpot(host, track, gs.x, gs.z, checkR, 6.0, 7.6);
          if (!spot) continue;
          gx = spot[0];
          gz = spot[1];
        }
      }

      const gy = host.groundAt(gx, gz);
      if (!Number.isFinite(gy)) continue;

      const frontZ = totalD * 0.5;
      const backZ = -totalD * 0.5;
      const topDeckY = tiers * tierH + 0.9;
      const baseSink = -4.8;

      // Solid concrete foundation podium & rear retaining wall (buried deep for Spa slopes!)
      struct.box(gx, gy, gz, cosY, sinY, 0, (baseSink + 0.95) * 0.5, 0, length, 0.95 - baseSink, totalD, concreteDark, 0.45);
      struct.box(gx, gy, gz, cosY, sinY, 0, (baseSink + topDeckY + 1.1) * 0.5, backZ + 0.25, length, topDeckY + 1.1 - baseSink, 0.5, concreteDark, 0.45);

      // Front trackside concrete parapet + Belgian GP red/yellow/black racing fascia
      struct.box(gx, gy, gz, cosY, sinY, 0, 1.05, frontZ - 0.14, length, 1.15, 0.28, concreteLight, 0.45);
      struct.box(gx, gy, gz, cosY, sinY, 0, 1.38, frontZ + 0.02, length, 0.24, 0.05, 0xd42020);
      struct.box(gx, gy, gz, cosY, sinY, 0, 1.12, frontZ + 0.02, length, 0.24, 0.05, 0xf5c818);
      struct.box(gx, gy, gz, cosY, sinY, 0, 0.86, frontZ + 0.02, length, 0.24, 0.05, 0x1a1c20);

      // Side end walls
      for (const side of [-1, 1] as const) {
        const sx = side * (length * 0.5 - 0.16);
        struct.box(gx, gy, gz, cosY, sinY, sx, (topDeckY * 0.55), 0, 0.32, topDeckY * 1.05, totalD, concreteDark, 0.45);
      }

      // Stepped concrete, a bench on each step, and people on the benches
      const seats: Seat[] = [];
      stands.push(seats);
      const full = sold[gi % sold.length];
      const pitch = 0.55, bay = 9.6, aisle = 1.15;
      const at = (x: number, y: number, z: number): [number, number, number] => [gx + x * cosY + z * sinY, gy + y, gz - x * sinY + z * cosY];
      /** Where people sit in the row before */
      let before: number[] = [];
      for (let t = 0; t < tiers; t++) {
        const ty = 0.92 + t * tierH;
        const tz = frontZ - 0.85 - t * tierD;
        // Between the blocks a stair leads up, two steps a row, the upper one over the bench
        for (let x1 = -length * 0.5 + bay - 0.1; x1 < length * 0.5 - 2; x1 += bay) {
          const x0 = x1 - aisle + 0.3;
          for (const [z, y0, y1] of [[tz + 0.4, ty + 0.12, ty + 0.36], [tz - 0.04, ty + 0.36, ty + 0.64]]) {
            struct.quad(...at(x0, y0, z), ...at(x1, y0, z), ...at(x1, y1, z), ...at(x0, y1, z), 0, 0, 0.4, 0.12, 30, 32, 34);
            struct.quad(...at(x0, y1, z), ...at(x1, y1, z), ...at(x1, y1, z - 0.44), ...at(x0, y1, z - 0.44), 0, 0, 0.4, 0.2, 48, 50, 52);
          }
        }
        struct.box(gx, gy, gz, cosY, sinY, 0, ty - 0.15, tz, length - 0.5, tierH + 0.1, tierD + 0.04, tread[t % 2], 0.45);
        struct.box(gx, gy, gz, cosY, sinY, 0, ty + 0.38, tz - 0.24, length - 1.0, 0.44, 0.36, benches[gi % benches.length]);

        // Friends sit side by side, then there may be a gap; the far ends and the back fill up last
        let left = 0;
        const here: number[] = [];
        for (let lx = -length * 0.5 + 0.95; lx < length * 0.5 - 0.95; lx += pitch) {
          const along = (lx + length * 0.5) % bay;
          if (along > bay - aisle) { left = 0; continue; }
          if (left <= 0) {
            left = 1 + Math.floor(rng() ** 1.6 * 7);
            party++;
            const edge = Math.max(0, Math.abs(lx) / (length * 0.5) - 0.7) * 0.5 + (t / tiers) * 0.12;
            // Whole patches stay thinner than others
            const patch = 0.5 + 0.5 * Math.sin(lx * 0.31 + gi * 2.1) * Math.sin(t * 0.9 + lx * 0.13 + gi);
            let empty = 0;
            while (empty < 7 && rng() > full - edge * (1 - full) * 6 - patch * (1 - full) * 1.6) empty++;
            if (empty) { lx += (empty - 1) * pitch; continue; }
          }
          left--;
          const px = lx + (rng() - 0.5) * 0.12, pz = tz - 0.07 + (rng() - 0.5) * 0.05;
          seats.push({
            x: gx + px * cosY + pz * sinY, y: gy + ty + 0.16, z: gz - px * sinY + pz * cosY,
            yaw: gs.heading + (rng() - 0.5) * 0.5, dry: gs.roofed && t > 1, party,
            // The wall hides the legs of the first row, and whoever sits before them those of the others
            clear: t > 0 && before.filter((x) => Math.abs(x - px) < 1.05).length < 3,
          });
          here.push(px);
        }
        before = here;

        // Little light gets to the floor between their feet
        for (let i = 0, j = 0; i < here.length; i = j) {
          for (j = i + 1; j < here.length && here[j] - here[j - 1] < 0.8; j++);
          const xs = [here[i] - 0.45, here[i] - 0.15, here[j - 1] + 0.15, here[j - 1] + 0.45];
          const zs = [tz + 0.455, tz + 0.3, tz - 0.06];
          for (const k of [0, 1]) {
            const row = (z: number) => xs.map((x) => at(x, ty + 0.172, z));
            struct.floor(row(zs[k]), row(zs[k + 1]),
              (r, c) => [(xs[c] + (length - 0.5) * 0.5) * 0.45, (tz + (tierD + 0.04) * 0.5 - zs[k + r]) * 0.45],
              (r, c) => (c === 0 || c === 3 ? 1 : k + r === 0 ? 0.7 : 0.3), tread[t % 2]);
          }
        }
      }

      // Cantilevered Steel & Corrugated Roof Canopy when roofed === true
      if (gs.roofed) {
        const roofRearY = topDeckY + 2.85;
        const roofFrontY = topDeckY + 3.65;
        const roofDepth = totalD + 1.6;
        const numCols = Math.max(3, Math.round(length / 7.5) + 1);
        for (let ci = 0; ci < numCols; ci++) {
          const cx = -length * 0.48 + (length * 0.96 * ci) / (numCols - 1);
          // Tall rear steel roof column
          struct.box(gx, gy, gz, cosY, sinY, cx, (topDeckY + roofRearY) * 0.5, backZ + 0.28, 0.26, roofRearY - topDeckY + 0.6, 0.26, railSteel);
          // Angled cantilever roof truss beam sweeping out over spectators
          struct.strut(gx, gy, gz, cosY, sinY, cx, roofRearY, backZ + 0.28, cx, roofFrontY, frontZ + 0.85, 0.24, railSteel);
          struct.strut(gx, gy, gz, cosY, sinY, cx, roofRearY - 0.95, backZ + 0.28, cx, roofFrontY - 0.18, frontZ + 0.25, 0.14, 0x626a74);
        }
        // Main roof deck slab (white soffit underside + dark slate upper sheet)
        const midY = (roofRearY + roofFrontY) * 0.5 + 0.16;
        const midZ = (backZ + 0.28 + frontZ + 0.95) * 0.5;
        struct.box(gx, gy, gz, cosY, sinY, 0, midY - 0.08, midZ, length + 0.6, 0.14, roofDepth, roofSoffit);
        struct.box(gx, gy, gz, cosY, sinY, 0, midY + 0.08, midZ, length + 0.6, 0.14, roofDepth, roofTop);
        // Front grandstand fascia lip (Belgian crimson/gold stripe)
        struct.box(gx, gy, gz, cosY, sinY, 0, roofFrontY + 0.14, frontZ + 0.95, length + 0.6, 0.52, 0.14, 0xd42020);
        struct.box(gx, gy, gz, cosY, sinY, 0, roofFrontY - 0.16, frontZ + 0.95, length + 0.6, 0.14, 0.16, 0xf5c818);
      } else {
        // Rear safety handrail on open bleachers
        struct.box(gx, gy, gz, cosY, sinY, 0, topDeckY + 1.0, backZ + 0.25, length, 0.09, 0.09, railSteel);
      }

      // Keep Ardennes spruces well outside the grandstand footprint, seating tiers, cantilevered roof & trackside sightline
      exclusions.addObb(gx, gz, cosY, sinY, length * 0.5 + 6.5, totalD * 0.5 + 7.2);
      exclusions.addObb(gs.x, gs.z, cosY, sinY, length * 0.5 + 6.5, totalD * 0.5 + 10.0);

      // As deep as its foundation, which shows where the ground falls away
      const stand = block({ x: gx, y: gy, z: gz, heading: gs.heading }, 0, 0, length * 0.5, totalD * 0.5 + 0.05, baseSink, topDeckY + 1.1, 'stone');
      stand.stone = gy + 1.6;
      host.addObstacle?.(stand);
    }

    if (!struct.empty) {
      const concretePbr = concreteBarrierPbr();
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          normalMap: concretePbr.normalMap,
          normalScale: new THREE.Vector2(0.8, 0.8),
          roughnessMap: concretePbr.roughnessMap,
          roughness: 1.0,
          metalness: 0.08,
        }),
      );
      this.put('spa-grandstands', struct.cells(CELL), mat, true);
    }

    this.audience = new Audience(stands, 1100 * (isHandheld() ? 0.6 : 1));
    this.group.add(this.audience.group);
  }

  // ---- 5. Iconic Spa Fan-Zone Ferris Wheel (2 animated draw calls + shared A-frame) ----

  private buildFerrisWheel(
    host: SpaSceneryHost,
    track: TrackLoopIndex,
    fw: SpaSceneryData['ferrisWheel'],
    steel: MeshBuilder,
    concrete: MeshBuilder,
    emissives: MeshBuilder,
    exclusions: SpruceExclusions,
  ): void {
    const radius = Math.max(11, Math.min(34, fw.radius || 20));
    const spot = findSafeSpot(host, track, fw.x, fw.z, Math.min(7.5, radius * 0.35), 10, 9.0);
    if (!spot) return;
    const [fx, fz] = spot;
    const fy = host.groundAt(fx, fz);
    if (!Number.isFinite(fy)) return;

    const heading = fw.heading;
    const cosY = Math.cos(heading);
    const sinY = Math.sin(heading);
    const hubH = radius + 4.8;
    const frameHalfZ = 2.15;
    const legSpreadX = radius * 0.46;
    const whiteSteel = 0xe8ecf0;
    const darkSteel = 0x4b535e;
    const concreteHex = 0xdce0e4;

    // Twin massive splayed steel A-frame towers straddling the wheel hub (sunk -4.2 m)
    for (const zSide of [-frameHalfZ, frameHalfZ]) {
      for (const xSign of [-1, 1]) {
        const footX = xSign * legSpreadX;
        concrete.box(fx, fy, fz, cosY, sinY, footX, -1.8, zSide, 1.85, 4.4, 1.65, concreteHex, 0.5);
        steel.strut(fx, fy, fz, cosY, sinY, footX, 0.2, zSide, 0, hubH, zSide * 0.85, 0.56, whiteSteel);
        // Secondary diagonal brace up to mid-height
        steel.strut(fx, fy, fz, cosY, sinY, footX * 0.55, hubH * 0.45, zSide * 0.92, -footX * 0.55, hubH * 0.45, zSide * 0.92, 0.28, darkSteel);
      }
      // Hub bearing housing block
      steel.box(fx, fy, fz, cosY, sinY, 0, hubH, zSide * 0.85, 1.6, 1.6, 0.9, 0xd42020);
    }
    // Central main steel axle & boarding platform deck
    steel.box(fx, fy, fz, cosY, sinY, 0, hubH, 0, 0.85, 0.85, frameHalfZ * 2.1, darkSteel);
    steel.box(fx, fy, fz, cosY, sinY, 0, 1.35, 0, legSpreadX * 1.4, 0.45, frameHalfZ * 2.5, 0x6c737c);
    // Warm golden hub center accent beacon on both faces
    emissives.box(fx, fy, fz, cosY, sinY, 0, hubH, frameHalfZ + 0.1, 1.25, 1.25, 0.14, 0xffd24d);
    emissives.box(fx, fy, fz, cosY, sinY, 0, hubH, -frameHalfZ - 0.1, 1.25, 1.25, 0.14, 0xffd24d);

    exclusions.addCircle(fx, fz, radius + 7.5);

    // Its four feet with the legs that lean in from them, and the platform between
    const wheelBase = { x: fx, y: fy, z: fz, heading };
    for (const zSide of [-frameHalfZ, frameHalfZ]) for (const xSign of [-1, 1]) {
      host.addObstacle?.(block(wheelBase, xSign * legSpreadX, zSide, 0.925, 0.825, -4, 0.4, 'stone'));
      const leg = xSign * legSpreadX * (1 - 1.4 / hubH);
      host.addObstacle?.(block(wheelBase, leg, zSide * 0.99, 0.4, 0.3, 0.4, 3));
    }
    host.addObstacle?.(block(wheelBase, 0, 0, legSpreadX * 0.7, frameHalfZ * 1.25, -0.5, 1.575));

    // Rotating spoked wheel mesh centered at hub
    const spokes = 18;
    const metalPbr = brushedMetalPbr('aluminum');
    const wheelGeo = this.trackGeo(buildFerrisWheelGeometry(radius, spokes));
    const wheelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        normalMap: metalPbr.normalMap,
        normalScale: new THREE.Vector2(0.5, 0.5),
        roughnessMap: metalPbr.roughnessMap,
        roughness: 1.0,
        metalness: 0.62,
      }),
    );
    const wheelMesh = new THREE.Mesh(wheelGeo, wheelMat);
    wheelMesh.name = 'spa-ferris-wheel';
    wheelMesh.position.set(fx, fy + hubH, fz);
    wheelMesh.rotation.order = 'YXZ';
    wheelMesh.rotation.y = heading;
    wheelMesh.castShadow = true;
    wheelMesh.receiveShadow = true;
    this.group.add(wheelMesh);

    // 18 colorful upright orbiting gondolas (1 instanced draw call)
    const gondolaGeo = this.trackGeo(buildFerrisGondolaGeometry());
    const gondolaMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        normalMap: metalPbr.normalMap,
        normalScale: new THREE.Vector2(0.35, 0.35),
        roughnessMap: metalPbr.roughnessMap,
        roughness: 1.0,
        metalness: 0.25,
      }),
    );
    const gondolaMesh = new THREE.InstancedMesh(gondolaGeo, gondolaMat, spokes);
    gondolaMesh.name = 'spa-ferris-gondolas';
    gondolaMesh.castShadow = true;
    gondolaMesh.receiveShadow = true;

    const gondolaPalette = [0xd42020, 0xf5c818, 0xf2f4f6, 0x1d4fa8, 0xf47a1f, 0x1f8e56];
    const col = new THREE.Color();
    for (let i = 0; i < spokes; i++) {
      gondolaMesh.setColorAt(i, col.setHex(gondolaPalette[i % gondolaPalette.length]));
    }
    this.ferrisWheelMesh = wheelMesh;
    this.ferrisGondolaMesh = gondolaMesh;
    this.ferrisHubX = fx;
    this.ferrisHubY = fy + hubH;
    this.ferrisHubZ = fz;
    this.ferrisCosY = cosY;
    this.ferrisSinY = sinY;
    this.ferrisHeading = heading;
    this.ferrisRadius = radius;
    this.ferrisGondolaCount = spokes;
    this.ferrisAngle = 0;

    this.syncFerrisWheel();
    finalizeInstanced(gondolaMesh, radius + 4);
    this.group.add(gondolaMesh);
  }

  private syncFerrisWheel(): void {
    const wheel = this.ferrisWheelMesh;
    const gondolas = this.ferrisGondolaMesh;
    if (!wheel || !gondolas) return;
    wheel.rotation.z = this.ferrisAngle;

    const n = this.ferrisGondolaCount;
    const r = this.ferrisRadius;
    const cosY = this.ferrisCosY;
    const sinY = this.ferrisSinY;
    const hx = this.ferrisHubX;
    const hy = this.ferrisHubY;
    const hz = this.ferrisHubZ;
    const step = (Math.PI * 2) / n;

    this._qYaw.setFromAxisAngle(this._axisY, this.ferrisHeading);
    this._scale.set(1, 1, 1);

    for (let i = 0; i < n; i++) {
      const a = this.ferrisAngle + i * step;
      const lx = Math.cos(a) * r;
      const ly = Math.sin(a) * r;
      // Local (lx, ly, 0) rotated around Y by heading
      this._pos.set(hx + lx * cosY, hy + ly, hz - lx * sinY);
      // Gentle natural pendulum sway while staying upright
      const sway = Math.sin(this.elapsed * 1.15 + i * 0.9) * 0.035;
      this._qTilt.setFromAxisAngle(this._axisZ, sway);
      this._qComb.copy(this._qYaw).multiply(this._qTilt);
      this._mat.compose(this._pos, this._qComb, this._scale);
      place(gondolas.instanceMatrix, i, this._mat);
    }
    gondolas.instanceMatrix.needsUpdate = true;
  }

  // ---- 6. Trackside Safety Systems: Armco, TecPro, Tyre Walls, Catch-Fencing (3 draw calls) ----

  private buildBarriers(
    host: SpaSceneryHost,
    track: TrackLoopIndex,
    barriers: readonly SpaBarrierRun[],
    steel: MeshBuilder,
    concrete: MeshBuilder,
  ): void {
    if (!barriers.length) return;
    const stretches = { armco: [] as Stretch[], tecpro: [] as Stretch[], tyrewall: [] as Stretch[] };
    const catchWire = new MeshBuilder(false);

    for (let bi = 0; bi < barriers.length; bi++) {
      const run = barriers[bi];
      const pts = run.points;
      if (pts.length < 2) continue;

      const stepLen = run.kind === 'tecpro' || run.kind === 'tyrewall' ? 1.85 : run.kind === 'armco' ? 5.4 : 4.0;
      const clearanceR = run.kind === 'tecpro' || run.kind === 'tyrewall' ? 0.85 : 0.65;

      // Subdivide run into safe, road-clear stations; break cleanly across any road/pit entrance!
      const nodes: ([number, number, number] | null)[] = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i][0], az = pts[i][1];
        const bx = pts[i + 1][0], bz = pts[i + 1][1];
        const segLen = Math.hypot(bx - ax, bz - az);
        if (segLen < 0.08) continue;
        const steps = Math.max(1, Math.round(segLen / stepLen));
        for (let s = 0; s < steps; s++) {
          const t = s / steps;
          const px = ax + (bx - ax) * t;
          const pz = az + (bz - az) * t;
          if (isClearOfRoad(host, track, px, pz, clearanceR, 7.0)) {
            const py = host.groundAt(px, pz);
            nodes.push(Number.isFinite(py) ? [px, py, pz] : null);
          } else {
            nodes.push(null);
          }
        }
        if (i === pts.length - 2) {
          if (isClearOfRoad(host, track, bx, bz, clearanceR, 7.0)) {
            const py = host.groundAt(bx, bz);
            nodes.push(Number.isFinite(py) ? [bx, py, bz] : null);
          } else {
            nodes.push(null);
          }
        }
      }

      for (let ni = 1; ni < nodes.length; ni++) {
        const a = nodes[ni - 1];
        const b = nodes[ni];
        if (!a || !b) continue;
        const dx = b[0] - a[0];
        const dz = b[2] - a[2];
        const len = Math.hypot(dx, dz);
        if (len < 0.15 || len > 8.5) continue;

        const mx = (a[0] + b[0]) * 0.5;
        const my = (a[1] + b[1]) * 0.5;
        const mz = (a[2] + b[2]) * 0.5;
        // Double-check midpoint is strictly off road & 13 m track
        if (!isClearOfRoad(host, track, mx, mz, clearanceR, 7.0)) continue;

        const heading = Math.atan2(dx, dz);
        const cosY = Math.cos(heading);
        const sinY = Math.sin(heading);

        if (run.kind !== 'catchfence') {
          stretches[run.kind].push([a, b]);
        } else {
          // FIA Concrete Debris Wall Base + Tall Galvanized Catch-Fence Stanchions + Diamond Wire Mesh
          concrete.box(mx, my, mz, cosY, sinY, 0, 0.25, 0, 0.44, 1.40, len + 0.04, 0xe4e6e8, 0.45);
          // Tall vertical galvanized debris-fence stanchion post every segment
          steel.box(a[0], a[1], a[2], cosY, sinY, 0, 2.15, 0, 0.11, 3.65, 0.11, 0xb8c0c8);
          // Upper inward-angled catch overhang arm
          steel.strut(a[0], a[1], a[2], cosY, sinY, 0, 3.85, 0, 0.55, 4.35, 0, 0.08, 0xb8c0c8);

          // Continuous diamond wire catch-fencing ribbon (y = 0.95..3.88 m)
          const u1 = len / 1.4;
          catchWire.quad(
            a[0], a[1] + 0.95, a[2],
            b[0], b[1] + 0.95, b[2],
            b[0], b[1] + 3.88, b[2],
            a[0], a[1] + 3.88, a[2],
            0, 0, u1, 2.2,
          );

          const wall = block({ x: mx, y: my, z: mz, heading }, 0, 0, 0.23, len * 0.5, -0.45, 1.8, 'stone');
          wall.stone = my + 0.95;
          host.addObstacle?.(wall);
        }
      }
    }

    const up = (x: number, z: number) => new THREE.Vector3(...(host.normalAt?.(x, z) ?? [0, 1, 0]));
    this.fixtures.push(guardrails(stretches.armco), tecpro(stretches.tecpro, up), tyreWalls(stretches.tyrewall, up));

    if (!catchWire.empty) {
      const grillePbr = meshGrillePbr();
      const tex = this.trackTex(makeCatchfenceTexture());
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x9ea5ab,
          alphaMap: tex,
          normalMap: grillePbr.normalMap,
          normalScale: new THREE.Vector2(0.85, 0.85),
          roughnessMap: grillePbr.roughnessMap,
          roughness: 0.85,
          // Wires thinner than a dot cover part of it: from afar they fade instead of flickering
          alphaToCoverage: true,
          metalness: 0.78,
          side: THREE.DoubleSide,
        }),
      );
      mat.userData.wire = true;
      this.put('spa-catchfence-wire', catchWire.cells(CELL * 2), mat, false, false, CELL * 4);
    }
  }

  // ---- 7. 150 / 100 / 50 m Braking Boards  ----

  private buildBrakeBoards(
    host: SpaSceneryHost,
    track: TrackLoopIndex,
    boards: readonly SpaBrakeBoard[],
    exclusions: SpruceExclusions,
  ): void {
    if (!boards.length) return;
    const stands = new Map<SpaBrakeBoard['meters'], Stand[]>([[150, []], [100, []], [50, []]]);

    for (let i = 0; i < boards.length; i++) {
      const b = boards[i];
      const spot = findSafeSpot(host, track, b.x, b.z, 0.85, 2.8, 7.1);
      if (!spot) continue;
      const [bx, bz] = spot;
      const by = host.groundAt(bx, bz);
      if (!Number.isFinite(by)) continue;
      exclusions.addCircle(bx, bz, 4.5);
      stands.get(b.meters)!.push({ x: bx, y: by, z: bz, heading: b.heading });
    }

    const tex = this.trackTex(makeBrakeBoardTexture());
    [...stands.values()].forEach((at, col) => {
      if (at.length) this.fixtures.push(brakingBoards(at, tex, [col / 3 + 0.003, (col + 1) / 3 - 0.003]));
    });
  }

  // ---- 8. FIA Marshal Posts with Glowing Green/Yellow LED Flag Panels ----

  private buildMarshalPosts(
    host: SpaSceneryHost,
    track: TrackLoopIndex,
    posts: readonly SpaSpot[],
    concrete: MeshBuilder,
    exclusions: SpruceExclusions,
  ): void {
    const shelters: Stand[] = [], panels: [Stand[], Stand[]] = [[], []];
    for (let i = 0; i < posts.length; i++) {
      const p = posts[i];
      const spot = findSafeSpot(host, track, p.x, p.z, 1.35, 3.5, 7.6);
      if (!spot) continue;
      const [px, pz] = spot;
      const py = host.groundAt(px, pz);
      if (!Number.isFinite(py)) continue;
      exclusions.addCircle(px, pz, 5.2);

      const cosY = Math.cos(p.heading);
      const sinY = Math.sin(p.heading);

      // A block of concrete, the shelter on it, and a mast with a panel of lamps beside it
      const low = 0.45;
      concrete.box(px, py, pz, cosY, sinY, 0, (low - 1.2) / 2, 0, 1.8, low + 1.2, 1.4, 0xdde0e4, 0.5);
      host.addObstacle?.(block({ x: px, y: py, z: pz, heading: p.heading }, 0, 0, 0.9, 0.7, -1.2, low, 'stone'));
      shelters.push({ x: px, y: py + low, z: pz, heading: p.heading });
      const [mx, mz] = [px + 1.2 * cosY + 0.1 * sinY, pz - 1.2 * sinY + 0.1 * cosY];
      panels[i % 3 === 1 ? 1 : 0].push({ x: mx, y: host.groundAt(mx, mz), z: mz, heading: p.heading });
    }
    if (shelters.length) this.fixtures.push(booths(shelters));
    panels.forEach((at, k) => { if (at.length) this.fixtures.push(lightPanels(at, k ? 0xffd60a : 0x18f058)); });
  }

  // ---- 9. F1 Paddock Team Trucks & Hospitality Canopies ----

  private buildPaddockTrucks(
    host: SpaSceneryHost,
    track: TrackLoopIndex,
    trucks: readonly (SpaSpot & { colorHex: number })[],
    paddock: MeshBuilder,
    exclusions: SpruceExclusions,
  ): void {
    const awnings: Stand[] = [];
    for (let i = 0; i < trucks.length; i++) {
      const tr = trucks[i];
      // Strictly keep far clear of the 13 m GP circuit centerline (15 m+) and never block pit/roads
      if (track.count > 0 && track.dist(tr.x, tr.z) < 15.0) continue;
      const spot = findSafeSpot(host, track, tr.x, tr.z, 2.4, 5.0, 15.0);
      // Allow paddock trucks parked on dedicated paddock asphalt aprons if they are well clear of track (>= 24 m)
      const [tx, tz] = spot ?? (track.count > 0 && track.dist(tr.x, tr.z) >= 24.0 ? [tr.x, tr.z] : [NaN, NaN]);
      if (!Number.isFinite(tx) || !Number.isFinite(tz)) continue;
      const ty = host.groundAt(tx, tz);
      if (!Number.isFinite(ty)) continue;

      const cosY = Math.cos(tr.heading);
      const sinY = Math.sin(tr.heading);
      exclusions.addObb(tx, tz, cosY, sinY, 8.5, 13.0);
      const bodyCol = tr.colorHex || 0x142246;
      const stripeCol = isLightHex(bodyCol) ? 0xd42020 : 0xf5c818;

      // Ground skirt foundation pad (-0.8 m sink for sloped paddock)
      paddock.box(tx, ty, tz, cosY, sinY, 0, -0.35, 0, 2.55, 0.8, 15.6, 0x353940);

      // European F1 Tractor Cab (front +Z: z = +5.1..+7.6 m)
      paddock.box(tx, ty, tz, cosY, sinY, 0, 2.05, 6.25, 2.52, 2.85, 2.65, bodyCol);
      // Tinted wraparound windshield + radiator grille + chrome bumper
      paddock.box(tx, ty, tz, cosY, sinY, 0, 2.62, 7.59, 2.26, 0.96, 0.06, 0x1a222c);
      paddock.box(tx, ty, tz, cosY, sinY, 0, 1.38, 7.59, 1.95, 0.85, 0.08, 0x242830);
      paddock.box(tx, ty, tz, cosY, sinY, 0, 0.72, 7.62, 2.54, 0.36, 0.14, 0xd8dce0);

      // 13 m F1 Articulated Race Transporter Trailer (z = -7.6..+4.7 m)
      paddock.box(tx, ty, tz, cosY, sinY, 0, 2.48, -1.45, 2.60, 3.15, 12.4, bodyCol);
      // Sleek longitudinal team livery stripe on both flanks
      paddock.box(tx, ty, tz, cosY, sinY, 1.32, 2.35, -1.45, 0.04, 0.42, 12.2, stripeCol);
      paddock.box(tx, ty, tz, cosY, sinY, -1.32, 2.35, -1.45, 0.04, 0.42, 12.2, stripeCol);
      paddock.box(tx, ty, tz, cosY, sinY, 1.32, 2.88, -1.45, 0.04, 0.16, 12.2, 0xf4f5f6);
      paddock.box(tx, ty, tz, cosY, sinY, -1.32, 2.88, -1.45, 0.04, 0.16, 12.2, 0xf4f5f6);
      // Dark underbody locker skirts & roof HVAC units
      paddock.box(tx, ty, tz, cosY, sinY, 0, 0.72, -1.45, 2.46, 0.78, 12.0, 0x262a32);
      paddock.box(tx, ty, tz, cosY, sinY, 0, 4.18, 2.6, 1.85, 0.34, 1.65, 0xd4d8dc);
      paddock.box(tx, ty, tz, cosY, sinY, 0, 4.18, -3.5, 1.85, 0.34, 1.65, 0xd4d8dc);

      // Wheels (front cab axle + triple trailer rear axles)
      for (const wz of [6.4, 4.2, -4.4, -5.6, -6.8]) {
        for (const wx of [-1.22, 1.22]) {
          paddock.box(tx, ty, tz, cosY, sinY, wx, 0.52, wz, 0.36, 1.02, 1.02, 0x1b1d21);
        }
      }

      // Sleek F1 Paddock Hospitality Awning Canopy adjacent to alternating team trucks
      if (i % 2 === 0) {
        const awX = 3.65;
        const awW = 4.4;
        const awL = 8.4;
        const awH = 3.35;
        paddock.box(tx, ty, tz, cosY, sinY, awX, awH, -1.2, awW, 0.16, awL, 0xf4f5f6);
        paddock.box(tx, ty, tz, cosY, sinY, awX + awW * 0.5, awH - 0.18, -1.2, 0.08, 0.42, awL, bodyCol);
        for (const pz of [-5.2, -1.2, 2.8]) {
          const lx = awX + awW * 0.46;
          awnings.push({ x: tx + lx * cosY + pz * sinY, y: ty, z: tz - lx * sinY + pz * cosY, heading: tr.heading });
        }
      }

      host.addObstacle?.(block({ x: tx, y: ty, z: tz, heading: tr.heading }, 0, -0.03, 1.36, 7.72, -0.75, 4.1));
    }
    if (awnings.length) this.fixtures.push(awningPosts(awnings, 3.27));
  }

  // ---- 10. Animated Belgian Tricolore & Checkered Flags  ----

  private buildFlags(
    host: SpaSceneryHost,
    track: TrackLoopIndex,
    poles: readonly SpaSpot[],
    exclusions: SpruceExclusions,
  ): void {
    if (!poles.length) return;
    const [national, checkered]: Stand[][] = [[], []];

    for (let i = 0; i < poles.length; i++) {
      const f = poles[i];
      const spot = findSafeSpot(host, track, f.x, f.z, 0.75, 2.5, 7.2);
      if (!spot) continue;
      const [fx, fz] = spot;
      const fy = host.groundAt(fx, fz);
      if (!Number.isFinite(fy)) continue;
      exclusions.addCircle(fx, fz, 4.2);
      // Every fourth is chequered
      (i % 4 === 3 ? checkered : national).push({ x: fx, y: fy, z: fz, heading: f.heading });
    }
    const tex = this.trackTex(makeFlagTexture());
    if (national.length) this.fixtures.push(flags(national, tex, [0.52, 0.98]));
    if (checkered.length) this.fixtures.push(flags(checkered, tex, [0.02, 0.48]));
  }

  // ---- 11. Ardennes Spruce Groves (grown, felled and drawn by the same code as every other tree) ----

  private placeSpruces(
    host: SpaSceneryHost,
    track: TrackLoopIndex,
    clusters: readonly [number, number, number][],
    exclusions: SpruceExclusions,
  ): void {
    const rng = makeRng(0x4a7de911);
    const stand = (x: number, z: number, height: number) => {
      if (exclusions.hits(x, z) || !isClearOfRoad(host, track, x, z, 2.2, 10.5)) return;
      const y = host.groundAt(x, z);
      if (Number.isFinite(y)) this.spruces.push({ x, y, z, height });
    };
    // Expand [cx, cz, radiusM] cluster centers into staggered Ardennes spruce groves
    const treatAsClusters = clusters.length <= 600;
    for (const [cx, cz, third] of clusters) {
      if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;
      if (treatAsClusters && third >= 3.5) {
        const rad = Math.min(32, third);
        const count = Math.max(3, Math.min(6, Math.round(rad * 0.28)));
        for (let k = 0; k < count; k++) {
          const ang = rng() * Math.PI * 2;
          const dist = Math.sqrt(rng()) * rad;
          stand(cx + Math.cos(ang) * dist, cz + Math.sin(ang) * dist, 10.5 + rng() * 11);
        }
      } else {
        // Individual spruce entry [x, z, heightOrScale]
        stand(cx, cz, 14 * (third > 3.5 ? Math.max(0.6, Math.min(1.6, third / 14)) : Math.max(0.65, Math.min(1.6, third || 1))));
      }
    }
  }

  // ---- Per-frame Zero-GC Animation (Ferris Wheel) ----

  update(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const stepDt = dt > 0.25 ? 0.25 : dt;
    this.elapsed += stepDt;

    if (this.ferrisWheelMesh && this.ferrisGondolaMesh) {
      this.ferrisAngle = (this.ferrisAngle + 0.11 * stepDt) % (Math.PI * 2);
      this.syncFerrisWheel();
    }
  }

  /** Cleanly release all GPU geometries, materials, and textures owned by this scenery layer. */
  dispose(): void {
    for (let i = 0; i < this.geometries.length; i++) this.geometries[i].dispose();
    for (let i = 0; i < this.materials.length; i++) this.materials[i].dispose();
    for (let i = 0; i < this.textures.length; i++) this.textures[i].dispose();
    this.audience?.dispose();
    this.pieces.length = 0;
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
    this.ferrisWheelMesh = null;
    this.ferrisGondolaMesh = null;
    this.ferrisGondolaCount = 0;
    this.group.clear();
  }
}
