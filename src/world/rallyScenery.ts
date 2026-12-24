import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Obstacle } from '../physics/obstacles';
import { photo } from '../render/photo';
import { drawn, lettering } from '../render/texture';
import { FAFE_SCENERY_DATA, type FafeSceneryData } from './fafeSceneryData';
import { noiseTexture } from './kit';

/**
 * Dedicated 3D daylight WRC Rally de Portugal (Fafe) scenery layer.
 *
 * Grounded directly onto `CityGround` / `Terrain`, rendered in ~12–18 draw calls
 * via `InstancedMesh` and merged static geometry, with strict road-clearance
 * verification so zero solid props can ever block a driveable carriageway.
 */
export interface RallySceneryHost {
  groundAt(x: number, z: number): number;
  normalAt?(x: number, z: number): [number, number, number];
  addObstacle?(obstacle: Obstacle): void;
  /** Optional road clearance guard so no prop can ever spawn inside a road */
  kindAt?(x: number, z: number): number;
}

/** True when a map name / id refers to the Rally de Portugal — Fafe stage. */
export function isPortugalMap(name?: string): boolean {
  if (!name) return false;
  const s = name.toLowerCase();
  return s.includes('portugal') || s.includes('fafe');
}

// ---------------------------------------------------------------------------
// Geometry & Texture Helpers (strictly non-NaN, Node-safe, zero leaks)
// ---------------------------------------------------------------------------

function safeDrawn(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  anisotropy = 8,
): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([210, 204, 192, 255]), 1, 1);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  return drawn(width, height, draw, anisotropy);
}

function safeNoiseTexture(
  base: [number, number, number],
  spread: number,
  blotch: number,
  repeat: number,
  tileSize: number,
): THREE.Texture {
  const tex =
    typeof document === 'undefined'
      ? (() => {
          const t = new THREE.DataTexture(new Uint8Array([base[0], base[1], base[2], 255]), 1, 1);
          t.colorSpace = THREE.SRGBColorSpace;
          t.wrapS = t.wrapT = THREE.RepeatWrapping;
          t.repeat.set(repeat, repeat);
          t.needsUpdate = true;
          return t;
        })()
      : noiseTexture(base, spread, blotch, repeat);
  tex.userData.tile = [tileSize, tileSize];
  return tex;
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
  if (!merged) throw new Error('RallyScenery: failed to merge BufferGeometries');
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

/** Fast flat-list triangle/quad builder for merged static meshes (gantries, banners, signs, tape, grandstands). */
class MeshBuilder {
  private readonly pos: number[] = [];
  private readonly norm: number[] = [];
  private readonly uv: number[] = [];
  private readonly col: number[] = [];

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

    // tri 1: a, b, c; tri 2: a, c, d
    this.vert(ax, ay, az, nx, ny, nz, u0, v0, r, g, b);
    this.vert(bx, by, bz, nx, ny, nz, u1, v0, r, g, b);
    this.vert(cx, cy, cz, nx, ny, nz, u1, v1, r, g, b);
    this.vert(ax, ay, az, nx, ny, nz, u0, v0, r, g, b);
    this.vert(cx, cy, cz, nx, ny, nz, u1, v1, r, g, b);
    this.vert(dx, dy, dz, nx, ny, nz, u0, v1, r, g, b);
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
    this.vert(ax, ay, az, nx, ny, nz, 0, 0, r, g, b);
    this.vert(bx, by, bz, nx, ny, nz, 1, 0, r, g, b);
    this.vert(cx, cy, cz, nx, ny, nz, 0.5, 1, r, g, b);
  }

  /** Append an axis-aligned box transformed by yaw around (ox, oy, oz). */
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

  /** Append a slender structural strut between two local points (ax,ay,az) and (bx,by,bz). */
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
    // Choose a reference vector not parallel to tangent
    let rx = 0, ry = 1, rz = 0;
    if (Math.abs(ty) > 0.9) { rx = 1; ry = 0; rz = 0; }
    // u = normalize(cross(t, ref))
    let ux = ty * rz - tz * ry;
    let uy = tz * rx - tx * rz;
    let uz = tx * ry - ty * rx;
    const ulen = Math.hypot(ux, uy, uz) || 1;
    ux = (ux / ulen) * thick * 0.5;
    uy = (uy / ulen) * thick * 0.5;
    uz = (uz / ulen) * thick * 0.5;
    // v = cross(t, u)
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

  private vert(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, r: number, g: number, b: number): void {
    this.pos.push(x, y, z);
    this.norm.push(nx, ny, nz);
    this.uv.push(u, v);
    if (this.colored) this.col.push(r, g, b);
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.colored) {
      geo.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(this.col), 3, true));
    }
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}

// ---------------------------------------------------------------------------
// Road Clearance Guard (strictly guarantees zero props inside carriageways 1..5)
// ---------------------------------------------------------------------------

/** Carriageway / paved road / dirt stage kinds in `CityGround`: 1..5. */
function isRoadKind(k: number): boolean {
  return k >= 1 && k <= 5;
}

/** Check whether `(x, z)` and a ring of `radius` around it are completely off carriageway kinds 1..5 and rivers (8). */
function isClearOfRoad(host: RallySceneryHost, x: number, z: number, radius: number): boolean {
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
  if (radius > 1.6) {
    const mid = radius * 0.5;
    for (let i = 0; i < 4; i++) {
      const a = i * (Math.PI * 0.5) + 0.39;
      const k = kindAt(x + Math.cos(a) * mid, z + Math.sin(a) * mid);
      if (isRoadKind(k) || k === 8) return false;
    }
  }
  return true;
}

/**
 * Validate a candidate prop position `(x, z)`. If it intrudes on a carriageway (kind 1..5),
 * attempt a gentle outward nudge up to `maxNudge` metres to find clear hillside ground;
 * returns `null` if no safe spot is nearby (skipping the prop cleanly).
 */
function findSafeSpot(
  host: RallySceneryHost,
  x: number,
  z: number,
  radius: number,
  maxNudge = 3.2,
): [number, number] | null {
  if (isClearOfRoad(host, x, z, radius)) return [x, z];
  if (!host.kindAt || maxNudge <= 0) return null;
  const steps = [1.2, 2.2, maxNudge];
  for (let si = 0; si < steps.length; si++) {
    const dist = steps[si];
    if (dist > maxNudge + 1e-4) continue;
    for (let di = 0; di < 8; di++) {
      const a = di * (Math.PI * 0.25);
      const nx = x + Math.cos(a) * dist;
      const nz = z + Math.sin(a) * dist;
      if (isClearOfRoad(host, nx, nz, radius)) return [nx, nz];
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Parque Eólico de Fafe Wind Turbine Geometry Builders
// ---------------------------------------------------------------------------

const TURBINE_REF_HEIGHT = 58.0;
const TURBINE_HUB_FORWARD = 3.65;
const TURBINE_REF_BLADE = 26.0;

/** Tapered matte-white tubular tower + octagonal concrete foundation + streamlined nacelle + red aviation beacon. */
function buildTurbineTowerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Deep octagonal concrete plinth (sunk -4.6 m so steep mountain ridges never float a foundation)
  parts.push(prepGeo(new THREE.CylinderGeometry(3.25, 3.65, 5.2, 8).translate(0, -2.0, 0), 0x8e8c84));
  // Concrete plinth bevel cap
  parts.push(prepGeo(new THREE.CylinderGeometry(2.35, 3.25, 0.35, 8).translate(0, 0.77, 0), 0x9c9a92));

  // Recessed steel entrance door & small landing at base (+Z side)
  parts.push(prepGeo(new THREE.BoxGeometry(0.95, 2.1, 0.38).translate(0, 1.85, 1.82), 0x4b5156));
  parts.push(prepGeo(new THREE.BoxGeometry(1.3, 0.16, 0.75).translate(0, 0.88, 2.08), 0x767a7d));

  // Tapered 3-section painted tubular steel tower (y = 0.7..57.6 m)
  parts.push(prepGeo(new THREE.CylinderGeometry(1.62, 1.96, 19.3, 10).translate(0, 10.35, 0), 0xeaece7));
  parts.push(prepGeo(new THREE.CylinderGeometry(1.36, 1.62, 19.0, 10).translate(0, 29.5, 0), 0xeef0ec));
  parts.push(prepGeo(new THREE.CylinderGeometry(1.12, 1.36, 18.6, 10).translate(0, 48.3, 0), 0xf1f3ef));

  // Subtle tower section flange collars
  parts.push(prepGeo(new THREE.CylinderGeometry(1.66, 1.66, 0.22, 10).translate(0, 20.0, 0), 0xcfd3ce));
  parts.push(prepGeo(new THREE.CylinderGeometry(1.40, 1.40, 0.22, 10).translate(0, 39.0, 0), 0xcfd3ce));
  // Yaw bearing collar
  parts.push(prepGeo(new THREE.CylinderGeometry(1.26, 1.22, 0.75, 10).translate(0, 57.5, 0), 0xc4c8c3));

  // Streamlined fiberglass nacelle housing
  parts.push(prepGeo(new THREE.BoxGeometry(2.85, 2.75, 6.7).translate(0, 58.35, -0.65), 0xf0f2ee));
  // Rounded upper fairing crown
  parts.push(prepGeo(new THREE.CylinderGeometry(1.36, 1.36, 6.4, 10).rotateX(Math.PI / 2).scale(1.04, 0.52, 1).translate(0, 59.65, -0.65), 0xf3f5f1));
  // Aft tapered cooler housing & dark radiator louvers
  parts.push(prepGeo(new THREE.BoxGeometry(2.45, 2.35, 1.6).translate(0, 58.3, -4.65), 0xe3e6e2));
  parts.push(prepGeo(new THREE.BoxGeometry(2.55, 1.25, 1.15).translate(0, 58.4, -4.75), 0x4c5258));
  // Forward rotor shaft collar
  parts.push(prepGeo(new THREE.CylinderGeometry(1.16, 1.28, 1.1, 12).rotateX(Math.PI / 2).translate(0, 58.2, 2.95), 0xd8dcd7));

  // Meteo mast + daytime red aviation obstruction beacon atop rear nacelle
  parts.push(prepGeo(new THREE.CylinderGeometry(0.06, 0.08, 1.5, 6).translate(0, 60.6, -3.5), 0x6c7276));
  parts.push(prepGeo(new THREE.IcosahedronGeometry(0.32, 1).translate(0, 61.45, -3.5), 0xcf261e));

  return safeMerge(parts);
}

/** Single lofted aerodynamic tapered wind turbine blade along +Y (0..26 m) with red Iberian warning tip band. */
function buildSingleTurbineBlade(angleZ: number): THREE.BufferGeometry {
  // Stations: [radiusM, chordM, thicknessM, pitchRad, leadOffsetM, redBand]
  const stations: readonly [number, number, number, number, number, boolean][] = [
    [0.9, 0.92, 0.88, 0.28, 0.0, false],
    [2.6, 1.28, 0.72, 0.26, -0.10, false],
    [5.2, 2.18, 0.56, 0.22, -0.22, false],
    [9.8, 1.78, 0.40, 0.16, -0.18, false],
    [14.8, 1.32, 0.27, 0.11, -0.13, false],
    [19.6, 0.92, 0.18, 0.07, -0.09, false],
    [21.6, 0.76, 0.15, 0.055, -0.07, true],
    [24.2, 0.52, 0.10, 0.04, -0.05, true],
    [TURBINE_REF_BLADE, 0.26, 0.055, 0.03, -0.02, true],
  ];

  // 6-point streamlined cambered airfoil loop in local (x=chord, z=thickness)
  const profile: readonly [number, number][] = [
    [0.32, 0.0],     // leading edge
    [0.08, 0.50],    // suction peak
    [-0.36, 0.30],   // upper mid
    [-0.68, 0.0],    // trailing edge
    [-0.32, -0.26],  // lower mid
    [0.08, -0.44],   // lower front
  ];
  const P = profile.length;
  const mb = new MeshBuilder(true);
  const cosA = Math.cos(angleZ);
  const sinA = Math.sin(angleZ);

  const ringPoint = (si: number, pi: number): [number, number, number] => {
    const [r, chord, thick, pitch, offset] = stations[si];
    const lx = profile[pi][0] * chord + offset;
    const lz = profile[pi][1] * thick;
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    // Twist around radial +Y axis
    const bx = lx * cp - lz * sp;
    const bz = lx * sp + lz * cp;
    // Rotate blade around rotor axis (+Z)
    return [bx * cosA - r * sinA, bx * sinA + r * cosA, bz];
  };

  for (let si = 0; si < stations.length - 1; si++) {
    const isRed = stations[si][5] && stations[si + 1][5];
    const [cr, cg, cb] = isRed ? [202, 38, 30] : [242, 244, 239];
    for (let pi = 0; pi < P; pi++) {
      const pn = (pi + 1) % P;
      const a = ringPoint(si, pi);
      const b = ringPoint(si, pn);
      const c = ringPoint(si + 1, pn);
      const d = ringPoint(si + 1, pi);
      // Slight subtle shading on trailing/lower faces for crisp daylight volume
      const shade = pi >= 3 ? 0.94 : 1.0;
      mb.quad(
        a[0], a[1], a[2],
        b[0], b[1], b[2],
        c[0], c[1], c[2],
        d[0], d[1], d[2],
        0, 0, 1, 1,
        Math.round(cr * shade),
        Math.round(cg * shade),
        Math.round(cb * shade),
      );
    }
  }
  // Tip cap
  const last = stations.length - 1;
  const t0 = ringPoint(last, 0);
  for (let pi = 1; pi < P - 1; pi++) {
    const t1 = ringPoint(last, pi);
    const t2 = ringPoint(last, pi + 1);
    mb.tri(t0[0], t0[1], t0[2], t1[0], t1[1], t1[2], t2[0], t2[1], t2[2], 195, 35, 28);
  }
  return mb.build();
}

/** 3-blade rotor assembly centered at hub origin `(0, 0, 0)` spinning around local `+Z`. */
function buildTurbineRotorGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Ogive nosecone spinner facing +Z
  const conePts = [
    new THREE.Vector2(0.0, -0.45),
    new THREE.Vector2(1.24, -0.45),
    new THREE.Vector2(1.28, 0.15),
    new THREE.Vector2(1.12, 0.95),
    new THREE.Vector2(0.76, 1.75),
    new THREE.Vector2(0.32, 2.35),
    new THREE.Vector2(0.0, 2.65),
  ];
  parts.push(prepGeo(new THREE.LatheGeometry(conePts, 12).rotateX(Math.PI / 2), 0xf2f4ef));
  for (let b = 0; b < 3; b++) {
    parts.push(buildSingleTurbineBlade((b * Math.PI * 2) / 3));
  }
  return safeMerge(parts);
}

// ---------------------------------------------------------------------------
// 2. Iberian Granite Boulder Geometry Builders (3 distinct organic variants)
// ---------------------------------------------------------------------------

function graniteNoise(x: number, y: number, z: number, seed: number): number {
  const n1 = Math.sin(x * 2.25 + seed) * Math.cos(y * 2.15 - seed * 0.7) * Math.sin(z * 2.45 + seed * 1.3);
  const n2 = Math.sin((x + z) * 4.6 - seed * 1.15) * Math.cos((y - x) * 4.15 + seed * 0.55);
  const n3 = Math.cos(x * 7.8 + y * 6.9 - z * 7.2 + seed * 2.05);
  return n1 * 0.25 + (1 - Math.abs(n2)) * 0.14 - 0.07 + n3 * 0.045;
}

/** Organically displaced Iberian granite boulder with flattened resting skirt, UVs, and normals. */
function buildBoulderGeometry(variant: 0 | 1 | 2): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1.0, 2);
  const g = variant === 0 ? mergeVertices(base) : base;
  if (g !== base) base.dispose();

  const aspects: readonly [number, number, number][] = [
    [1.26, 0.82, 1.10], // 0: rounded Minho granite dome
    [1.04, 1.06, 0.94], // 1: angular fractured granite tor/crag
    [1.46, 0.68, 0.92], // 2: elongated layered hillside outcrop
  ];
  const seeds = [1.3, 4.7, 8.9];
  const [ax, ay, az] = aspects[variant];
  const seed = seeds[variant];

  const pos = g.attributes.position as THREE.BufferAttribute;
  const uvArr = new Float32Array(pos.count * 2);

  for (let i = 0; i < pos.count; i++) {
    const ox = pos.getX(i);
    const oy = pos.getY(i);
    const oz = pos.getZ(i);
    const len = Math.hypot(ox, oy, oz) || 1;
    const nx = ox / len;
    const ny = oy / len;
    const nz = oz / len;

    let disp = 1.0 + graniteNoise(nx, ny, nz, seed);
    if (variant === 1) {
      // Slightly sharper granite cleavage planes on crag variant
      disp += Math.abs(Math.sin(nx * 3.4 - nz * 2.7 + seed)) * 0.10 - 0.05;
    }

    let vx = nx * disp * ax;
    let vy = ny * disp * ay;
    let vz = nz * disp * az;

    // Flatten resting underside into a stable skirt buried into sloping banks
    if (vy < -0.22 * ay) {
      const under = (-0.22 * ay - vy) / (0.8 * ay);
      vy = -0.22 * ay - Math.min(0.28 * ay, under * 0.24 * ay);
      vx *= 1.0 + Math.min(0.14, under * 0.12);
      vz *= 1.0 + Math.min(0.14, under * 0.12);
    }

    pos.setXYZ(i, vx, vy, vz);
    // Natural arc-length spherical UV mapping in ~1 m units so photographed granite tiles crisply
    const angle = Math.atan2(vz, vx);
    uvArr[i * 2] = (angle / (Math.PI * 2) + 0.5) * 3.2;
    uvArr[i * 2 + 1] = (vy * 0.75 + 0.5) * 2.2;
  }

  g.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

// ---------------------------------------------------------------------------
// 3. Crisp Vintage 1980s WRC Canvas Textures (Gantries, Signs, Tape, Straw)
// ---------------------------------------------------------------------------

/** 1024×512 multi-band atlas for the 3 iconic Rally de Portugal — Fafe gantry banners. */
function makeGantryBannerTexture(): THREE.Texture {
  const tex = safeDrawn(1024, 512, (ctx) => {
    const drawBand = (
      y: number,
      h: number,
      bg: string,
      stripeA: string,
      stripeB: string,
      accent: string,
      textColor: string,
      title: string,
      subtitle: string,
    ) => {
      // Base weathered tarpaulin
      ctx.fillStyle = bg;
      ctx.fillRect(0, y, 1024, h);

      // Subtle vertical canvas weave lines
      ctx.fillStyle = 'rgba(0,0,0,0.045)';
      for (let x = 0; x < 1024; x += 8) ctx.fillRect(x, y, 2, h);

      // Diagonal 1980s rally end-flashes on left & right ends
      const drawEnd = (left: boolean) => {
        ctx.save();
        ctx.beginPath();
        if (left) {
          ctx.moveTo(0, y);
          ctx.lineTo(132, y);
          ctx.lineTo(92, y + h);
          ctx.lineTo(0, y + h);
        } else {
          ctx.moveTo(1024, y);
          ctx.lineTo(892, y);
          ctx.lineTo(932, y + h);
          ctx.lineTo(1024, y + h);
        }
        ctx.closePath();
        ctx.fillStyle = stripeA;
        ctx.fill();

        ctx.beginPath();
        if (left) {
          ctx.moveTo(132, y);
          ctx.lineTo(168, y);
          ctx.lineTo(128, y + h);
          ctx.lineTo(92, y + h);
        } else {
          ctx.moveTo(892, y);
          ctx.lineTo(856, y);
          ctx.lineTo(896, y + h);
          ctx.lineTo(932, y + h);
        }
        ctx.closePath();
        ctx.fillStyle = stripeB;
        ctx.fill();
        ctx.restore();
      };
      drawEnd(true);
      drawEnd(false);

      // Classic top & bottom border bands + subtle vintage checkered corners
      ctx.fillStyle = accent;
      ctx.fillRect(0, y, 1024, 11);
      ctx.fillRect(0, y + h - 11, 1024, 11);

      for (let c = 0; c < 6; c++) {
        for (let r = 0; r < 2; r++) {
          ctx.fillStyle = (c + r) % 2 === 0 ? '#181a1c' : '#f4f0e4';
          ctx.fillRect(14 + c * 11, y + 16 + r * 11, 11, 11);
          ctx.fillRect(1010 - (c + 1) * 11, y + 16 + r * 11, 11, 11);
        }
      }

      // Main crisp lettering
      lettering(ctx, title, '900 50px', textColor, 512, y + h * 0.44, undefined, 700);
      // Sub-bar
      ctx.fillStyle = stripeA;
      ctx.fillRect(210, y + h * 0.67, 604, 34);
      lettering(ctx, subtitle, '700 21px', '#faf6ec', 512, y + h * 0.67 + 18, undefined, 580);
    };

    // Band 0 (top, v = 2/3..1): START — Portuguese green, crimson, gold
    drawBand(
      0, 170,
      '#155b33', '#b32024', '#e0b228', '#e0b228', '#f7f3e8',
      'RALLY DE PORTUGAL · FAFE',
      'PARTIDA · CLASSIFICATIVA DE FAFE · WRC',
    );
    // Band 1 (middle, v = 1/3..2/3): SALTO — 1980s cream/white, rally gold, royal blue, motorsport red
    drawBand(
      171, 170,
      '#f2eee2', '#1b4182', '#e4b41c', '#bc2224', '#17202b',
      'SALTO DA PEDRA SENTADA',
      'FAFE · RALLY DE PORTUGAL · 1985',
    );
    // Band 2 (bottom, v = 0..1/3): CONFURCO — classic crimson, green, gold
    drawBand(
      342, 170,
      '#a82124', '#155b33', '#e0b228', '#f3eee0', '#faf6eb',
      'FAFE — CONFURCO',
      'RALLY DE PORTUGAL · BANCADA DO CONFURCO',
    );
  }, 8);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** 1024×512 4×2 sprite atlas for FIA corner chevrons & classic 1980s rally warning signs. */
function makeSignAtlasTexture(): THREE.Texture {
  const tex = safeDrawn(1024, 512, (ctx) => {
    const cellW = 256;
    const cellH = 256;
    ctx.fillStyle = '#8b8f91';
    ctx.fillRect(0, 0, 1024, 512);

    const drawChevron = (col: number, row: number, right: boolean) => {
      const x = col * cellW, y = row * cellH;
      ctx.fillStyle = '#e7bd1c';
      ctx.fillRect(x, y, cellW, cellH);
      ctx.strokeStyle = '#1b1d1f';
      ctx.lineWidth = 10;
      ctx.strokeRect(x + 7, y + 7, cellW - 14, cellH - 14);
      ctx.fillStyle = '#191b1d';
      for (let i = 0; i < 3; i++) {
        const cx = x + 46 + i * 74;
        ctx.beginPath();
        if (right) {
          ctx.moveTo(cx - 24, y + 34);
          ctx.lineTo(cx + 12, y + 34);
          ctx.lineTo(cx + 46, y + 128);
          ctx.lineTo(cx + 12, y + 222);
          ctx.lineTo(cx - 24, y + 222);
          ctx.lineTo(cx + 10, y + 128);
        } else {
          ctx.moveTo(cx + 38, y + 34);
          ctx.lineTo(cx + 2, y + 34);
          ctx.lineTo(cx - 32, y + 128);
          ctx.lineTo(cx + 2, y + 222);
          ctx.lineTo(cx + 38, y + 222);
          ctx.lineTo(cx + 4, y + 128);
        }
        ctx.closePath();
        ctx.fill();
      }
    };

    const drawWarningFrame = (col: number, row: number) => {
      const x = col * cellW, y = row * cellH;
      ctx.fillStyle = '#f2ede0';
      ctx.fillRect(x, y, cellW, cellH);
      ctx.strokeStyle = '#be2222';
      ctx.lineWidth = 18;
      ctx.strokeRect(x + 12, y + 12, cellW - 24, cellH - 24);
      ctx.fillStyle = '#e9c024';
      ctx.fillRect(x + 22, y + 22, cellW - 44, cellH - 44);
      return [x, y] as const;
    };

    // Row 0 (top of canvas -> v = 0.5..1.0):
    // 0: >>> right chevron
    drawChevron(0, 0, true);
    // 1: <<< left chevron
    drawChevron(1, 0, false);

    // 2: JUMP / SALTO
    {
      const [x, y] = drawWarningFrame(2, 0);
      // Hump profile
      ctx.fillStyle = '#1b1d1f';
      ctx.beginPath();
      ctx.moveTo(x + 34, y + 172);
      ctx.quadraticCurveTo(x + 110, y + 114, x + 150, y + 172);
      ctx.lineTo(x + 222, y + 172);
      ctx.lineTo(x + 222, y + 188);
      ctx.lineTo(x + 34, y + 188);
      ctx.closePath();
      ctx.fill();
      // Airborne rally car silhouette tilted nose-up
      ctx.save();
      ctx.translate(x + 132, y + 114);
      ctx.rotate(-0.24);
      ctx.fillRect(-38, -14, 76, 22);
      ctx.beginPath();
      ctx.moveTo(-24, -14);
      ctx.lineTo(-10, -28);
      ctx.lineTo(18, -28);
      ctx.lineTo(30, -14);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-22, 10, 9, 0, Math.PI * 2);
      ctx.arc(22, 10, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      lettering(ctx, 'SALTO', '900 38px', '#b81e20', x + 128, y + 214);
    }

    // 3: PERIGO / DANGER (!)
    {
      const [x, y] = drawWarningFrame(3, 0);
      ctx.fillStyle = '#1a1c1e';
      ctx.fillRect(x + 114, y + 46, 28, 86);
      ctx.beginPath();
      ctx.arc(x + 128, y + 156, 15, 0, Math.PI * 2);
      ctx.fill();
      lettering(ctx, 'PERIGO', '900 36px', '#b81e20', x + 128, y + 210);
    }

    // Row 1 (bottom of canvas -> v = 0.0..0.5):
    // 4 & 5: HAIRPIN LEFT / HAIRPIN RIGHT
    for (const [col, left] of [[0, true], [1, false]] as const) {
      const [x, y] = drawWarningFrame(col, 1);
      ctx.save();
      ctx.translate(x + 128, y + 116);
      if (!left) ctx.scale(-1, 1);
      ctx.strokeStyle = '#181a1c';
      ctx.lineWidth = 22;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(32, 54);
      ctx.lineTo(32, -24);
      ctx.arc(0, -24, 32, 0, Math.PI, true);
      ctx.lineTo(-32, 32);
      ctx.stroke();
      // Arrowhead
      ctx.fillStyle = '#181a1c';
      ctx.beginPath();
      ctx.moveTo(-54, 18);
      ctx.lineTo(-10, 18);
      ctx.lineTo(-32, 58);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      lettering(ctx, left ? 'GANCHO' : 'GANCHO', '900 32px', '#181a1c', x + 128, y + 212);
    }

    // 6: CREST / LOMBA
    {
      const [x, y] = drawWarningFrame(2, 1);
      ctx.strokeStyle = '#181a1c';
      ctx.lineWidth = 18;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x + 42, y + 152);
      ctx.quadraticCurveTo(x + 128, y + 48, x + 214, y + 152);
      ctx.stroke();
      lettering(ctx, 'LOMBA', '900 36px', '#181a1c', x + 128, y + 210);
    }

    // 7: FAFE · PEC Stage Marker Board
    {
      const x = 3 * cellW, y = cellH;
      ctx.fillStyle = '#f3efe3';
      ctx.fillRect(x, y, cellW, cellH);
      ctx.fillStyle = '#155b33';
      ctx.fillRect(x, y, cellW, 64);
      ctx.fillStyle = '#b62124';
      ctx.fillRect(x, y + cellH - 52, cellW, 52);
      ctx.fillStyle = '#e0b228';
      ctx.fillRect(x, y + 64, cellW, 10);
      lettering(ctx, 'WRC · PORTUGAL', '800 24px', '#f7f3e8', x + 128, y + 34);
      lettering(ctx, 'FAFE', '900 62px', '#181c20', x + 128, y + 142);
      lettering(ctx, 'PEC · GRAVEL', '800 22px', '#f7f3e8', x + 128, y + 230);
    }
  }, 8);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** 256×128 repeating spectator safety tape texture (top: red/white, bottom: yellow/black). */
function makeSafetyTapeTexture(): THREE.Texture {
  const tex = safeDrawn(256, 128, (ctx) => {
    const drawStripes = (y0: number, h: number, colA: string, colB: string) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, y0, 256, h);
      ctx.clip();
      ctx.fillStyle = colA;
      ctx.fillRect(0, y0, 256, h);
      ctx.fillStyle = colB;
      for (let x = -128; x < 384; x += 64) {
        ctx.beginPath();
        ctx.moveTo(x, y0);
        ctx.lineTo(x + 32, y0);
        ctx.lineTo(x + 32 + h * 0.75, y0 + h);
        ctx.lineTo(x + h * 0.75, y0 + h);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    };
    // Top half (v = 0.5..1.0): classic FIA red & white rally tape
    drawStripes(0, 64, '#f2eee4', '#c92320');
    // Bottom half (v = 0.0..0.5): hazard yellow & charcoal tape
    drawStripes(64, 64, '#e4ba1e', '#1c1e20');
  }, 4);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** 512×512 fibrous weathered golden straw texture for protective farm hay bales. */
function makeStrawTexture(): THREE.Texture {
  const tex = safeDrawn(512, 512, (ctx) => {
    ctx.fillStyle = '#b99345';
    ctx.fillRect(0, 0, 512, 512);
    let s = 0x51a7c3d1;
    const rand = () => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return (s >>> 0) / 4294967296;
    };
    const palette = ['#cfb05f', '#dfc477', '#a88138', '#8d6a2b', '#c6a250', '#e6cf88'];
    ctx.lineCap = 'round';
    for (let i = 0; i < 4200; i++) {
      const x = rand() * 512;
      const y = rand() * 512;
      const len = 14 + rand() * 34;
      const ang = (rand() - 0.5) * 0.42; // mostly horizontal compressed straw layers
      ctx.strokeStyle = palette[Math.floor(rand() * palette.length)];
      ctx.lineWidth = 1.2 + rand() * 2.2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      ctx.stroke();
    }
    // Two weathered sisal twine bindings across the bale
    ctx.fillStyle = '#5a4326';
    ctx.fillRect(128, 0, 12, 512);
    ctx.fillRect(372, 0, 12, 512);
  }, 8);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

// ---------------------------------------------------------------------------
// 4. Prop Instanced Geometries (Hay Bales, Tyres, Utility Poles, Gorse Scrub)
// ---------------------------------------------------------------------------

/** Chamfered farm hay bale (1.36 × 0.72 × 0.86 m) resting cleanly on y = 0. */
function buildHayBaleGeometry(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1.36, 0.72, 0.86, 4, 2, 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    // Subtle compressed-bale pillow rounding on corners
    const nx = x / 0.68, ny = y / 0.36, nz = z / 0.43;
    const corner = Math.max(0, Math.abs(nx) + Math.abs(ny) + Math.abs(nz) - 2.1);
    const shrink = 1 - corner * 0.08;
    x *= shrink;
    y = y * shrink + 0.36;
    z *= shrink;
    pos.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** 3 stacked rally tyres (0.84 m tall, r = 0.35 m) with dusty ochre lower tread tint. */
function buildTyreStackGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const profile = [
    new THREE.Vector2(0.18, 0.00),
    new THREE.Vector2(0.32, 0.00),
    new THREE.Vector2(0.355, 0.055),
    new THREE.Vector2(0.355, 0.225),
    new THREE.Vector2(0.32, 0.28),
    new THREE.Vector2(0.18, 0.28),
    new THREE.Vector2(0.20, 0.14),
    new THREE.Vector2(0.18, 0.00),
  ];
  const offsets: readonly [number, number, number, number][] = [
    [0.0, 0.0, 0.0, 0x3b352e],     // bottom tyre dusted with Portuguese ochre dirt
    [0.02, 0.275, -0.015, 0x25272a],
    [-0.015, 0.55, 0.018, 0x222427],
  ];
  for (const [ox, oy, oz, col] of offsets) {
    parts.push(prepGeo(new THREE.LatheGeometry(profile, 10).translate(ox, oy, oz), col));
  }
  return safeMerge(parts);
}

/** Northern Portugal weathered pine utility pole (8.4 m tall) + crossarm + steel braces + 3 ceramic insulators. */
function buildUtilityPoleGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Tapered creosoted pine pole (sunk -1.4 m below terrain)
  parts.push(prepGeo(new THREE.CylinderGeometry(0.088, 0.145, 9.6, 6).translate(0, 3.4, 0), 0x5c4a38));
  // Timber crossarm at y = 7.75 m (runs along local X)
  parts.push(prepGeo(new THREE.BoxGeometry(1.62, 0.11, 0.11).translate(0, 7.72, 0.09), 0x675440));
  // Galvanized diagonal crossarm braces
  parts.push(prepGeo(new THREE.BoxGeometry(0.035, 0.85, 0.035).rotateZ(0.62).translate(-0.28, 7.38, 0.08), 0x7b8186));
  parts.push(prepGeo(new THREE.BoxGeometry(0.035, 0.85, 0.035).rotateZ(-0.62).translate(0.28, 7.38, 0.08), 0x7b8186));
  // 3 white ceramic bell insulators + iron pins
  for (const ix of [-0.66, 0.0, 0.66]) {
    parts.push(prepGeo(new THREE.BoxGeometry(0.03, 0.14, 0.03).translate(ix, 7.82, 0.09), 0x62676b));
    parts.push(prepGeo(new THREE.CylinderGeometry(0.055, 0.075, 0.11, 6).translate(ix, 7.92, 0.09), 0xe9e6dc));
  }
  return safeMerge(parts);
}

/** Multi-lobed low Iberian gorse / mountain heather scrub cushion (no collision). */
function buildGorseScrubGeometry(): THREE.BufferGeometry {
  const lobes: readonly [number, number, number, number, number, number, number][] = [
    [0.0, 0.25, 0.0, 0.88, 0.62, 0.84, 0xd8d6c4],
    [0.42, 0.18, 0.24, 0.62, 0.48, 0.58, 0xede6b4], // golden flowering crown accent
    [-0.38, 0.16, 0.22, 0.64, 0.44, 0.60, 0xc9ccb8],
    [0.10, 0.14, -0.40, 0.66, 0.46, 0.56, 0xdfe0b8],
  ];
  const parts: THREE.BufferGeometry[] = [];
  for (let li = 0; li < lobes.length; li++) {
    const [lx, ly, lz, sx, sy, sz, col] = lobes[li];
    const g = new THREE.IcosahedronGeometry(1.0, 0);
    const pos = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const bump = 1.0 + 0.18 * Math.sin(vx * 5.2 + li * 2.1) * Math.cos(vz * 4.9 - vy * 3.8);
      pos.setXYZ(i, vx * sx * bump + lx, vy * sy * bump + ly, vz * sz * bump + lz);
    }
    g.computeVertexNormals();
    parts.push(prepGeo(g, col));
  }
  return safeMerge(parts);
}

// ---------------------------------------------------------------------------
// Movable Barrier Tracking (Hay Bales & Stacked Rally Tyres)
// ---------------------------------------------------------------------------

interface MovableProp {
  mesh: THREE.InstancedMesh;
  index: number;
  obstacle: Obstacle;
  halfH: number;
  displaced: boolean;
}

// ---------------------------------------------------------------------------
// Main RallyScenery Class
// ---------------------------------------------------------------------------

export class RallyScenery {
  readonly group = new THREE.Group();

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  // Wind turbine animation state (flat zero-GC typed arrays)
  private rotorMesh: THREE.InstancedMesh | null = null;
  private turbineCount = 0;
  private rotorHubX = new Float32Array(0);
  private rotorHubY = new Float32Array(0);
  private rotorHubZ = new Float32Array(0);
  private rotorYaw = new Float32Array(0);
  private rotorScale = new Float32Array(0);
  private rotorOmega = new Float32Array(0);
  private rotorPhase = new Float32Array(0);

  // Movable soft barriers (hay bales & stacked tyres)
  private readonly movables: MovableProp[] = [];
  private readonly movableMeshes = new Set<THREE.InstancedMesh>();

  // Zero-GC per-frame scratch math objects
  private readonly _mat = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _scale = new THREE.Vector3();
  private readonly _qYaw = new THREE.Quaternion();
  private readonly _qSpin = new THREE.Quaternion();
  private readonly _qComb = new THREE.Quaternion();
  private readonly _axisY = new THREE.Vector3(0, 1, 0);
  private readonly _axisZ = new THREE.Vector3(0, 0, 1);

  constructor(host: RallySceneryHost, data: FafeSceneryData = FAFE_SCENERY_DATA) {
    this.group.name = 'RallyScenery';
    this.buildTurbines(host, data);
    this.buildBoulders(host, data);
    this.buildGantries(host, data);
    this.buildSigns(host, data);
    this.buildTapeRuns(host, data);
    this.buildBarriers(host, data);
    this.buildStructures(host, data);
    this.buildUtilityPoles(host, data);
    this.buildScrub(host, data);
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

  // ---- 1. Animated Parque Eólico de Fafe Wind Turbines (2 draw calls) ----

  private buildTurbines(host: RallySceneryHost, data: FafeSceneryData): void {
    const placed: {
      x: number; y: number; z: number;
      scale: number; bladeScale: number; yaw: number; omega: number; phase: number;
    }[] = [];

    for (let i = 0; i < data.turbines.length; i++) {
      const [rawX, rawZ, height, bladeRadius, yaw, omega, phase] = data.turbines[i];
      const spot = findSafeSpot(host, rawX, rawZ, 4.0, 5.0);
      if (!spot) continue;
      const [x, z] = spot;
      const y = host.groundAt(x, z);
      if (!Number.isFinite(y)) continue;
      const scale = Math.max(0.75, Math.min(1.35, height / TURBINE_REF_HEIGHT));
      const bladeScale = Math.max(0.75, Math.min(1.35, bladeRadius / TURBINE_REF_BLADE));
      placed.push({ x, y, z, scale, bladeScale, yaw, omega, phase });

      // Solid immovable cylinder base collision
      host.addObstacle?.(
        new Obstacle(
          { kind: 'cylinder', radius: 2.35 * scale, half: 12 },
          new THREE.Vector3(x, y + 12, z),
        ),
      );
    }

    if (!placed.length) return;

    const towerGeo = this.trackGeo(buildTurbineTowerGeometry());
    const rotorGeo = this.trackGeo(buildTurbineRotorGeometry());
    const turbineMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.42,
        metalness: 0.12,
      }),
    );

    const n = placed.length;
    const towerMesh = new THREE.InstancedMesh(towerGeo, turbineMat, n);
    const rotorMesh = new THREE.InstancedMesh(rotorGeo, turbineMat, n);
    towerMesh.name = 'fafe-turbine-towers';
    rotorMesh.name = 'fafe-turbine-rotors';
    towerMesh.castShadow = true;
    towerMesh.receiveShadow = true;
    rotorMesh.castShadow = true;
    rotorMesh.receiveShadow = false;

    this.turbineCount = n;
    this.rotorHubX = new Float32Array(n);
    this.rotorHubY = new Float32Array(n);
    this.rotorHubZ = new Float32Array(n);
    this.rotorYaw = new Float32Array(n);
    this.rotorScale = new Float32Array(n);
    this.rotorOmega = new Float32Array(n);
    this.rotorPhase = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      const t = placed[i];
      this._qYaw.setFromAxisAngle(this._axisY, t.yaw);
      this._pos.set(t.x, t.y, t.z);
      this._scale.setScalar(t.scale);
      this._mat.compose(this._pos, this._qYaw, this._scale);
      towerMesh.setMatrixAt(i, this._mat);

      const fwd = TURBINE_HUB_FORWARD * t.scale;
      this.rotorHubX[i] = t.x + Math.sin(t.yaw) * fwd;
      this.rotorHubY[i] = t.y + 58.2 * t.scale;
      this.rotorHubZ[i] = t.z + Math.cos(t.yaw) * fwd;
      this.rotorYaw[i] = t.yaw;
      this.rotorScale[i] = t.bladeScale;
      this.rotorOmega[i] = t.omega;
      this.rotorPhase[i] = t.phase;
    }

    finalizeInstanced(towerMesh, 4);
    this.rotorMesh = rotorMesh;
    this.syncRotorMatrices();
    finalizeInstanced(rotorMesh, 34);
    this.group.add(towerMesh, rotorMesh);
  }

  private syncRotorMatrices(): void {
    const mesh = this.rotorMesh;
    if (!mesh) return;
    for (let i = 0; i < this.turbineCount; i++) {
      this._qYaw.setFromAxisAngle(this._axisY, this.rotorYaw[i]);
      this._qSpin.setFromAxisAngle(this._axisZ, this.rotorPhase[i]);
      this._qComb.copy(this._qYaw).multiply(this._qSpin);
      this._pos.set(this.rotorHubX[i], this.rotorHubY[i], this.rotorHubZ[i]);
      this._scale.setScalar(this.rotorScale[i]);
      this._mat.compose(this._pos, this._qComb, this._scale);
      mesh.setMatrixAt(i, this._mat);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  // ---- 2. Iberian Granite Boulders & Pedra Sentada Outcrops (3 draw calls) ----

  private buildBoulders(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.boulders.length) return;
    const granitePalette = [
      0xc7c3ba, // warm silvery Iberian granite
      0xd0c49f, // golden lichen-dusted granite
      0xc7b597, // sun-warmed ochre granite
      0xa9a8a0, // cool shadow granite
      0xb4b59c, // mossy olive-grey granite
    ];

    const buckets: {
      x: number; y: number; z: number;
      sx: number; sy: number; sz: number; yaw: number; tint: number;
    }[][] = [[], [], []];

    for (let i = 0; i < data.boulders.length; i++) {
      const [rawX, rawZ, radius, height, yaw, variant, tintIdx] = data.boulders[i];
      const r = Math.max(0.35, radius);
      const h = Math.max(0.3, height);
      const checkR = r + 0.55;
      const spot = findSafeSpot(host, rawX, rawZ, checkR, r >= 1.2 ? 3.5 : 2.2);
      if (!spot) continue;
      const [x, z] = spot;
      const y = host.groundAt(x, z);
      if (!Number.isFinite(y)) continue;

      const v = (variant === 0 || variant === 1 || variant === 2 ? variant : 0) as 0 | 1 | 2;
      // Embed bottom smoothly into mountain slope so boulders never float
      const sink = Math.min(0.45, h * 0.22);
      buckets[v].push({
        x,
        y: y + h * 0.34 - sink,
        z,
        sx: r,
        sy: h * 0.72,
        sz: r * (0.88 + ((i * 37) % 25) * 0.01),
        yaw,
        tint: granitePalette[tintIdx % granitePalette.length],
      });

      // Big boulders (radius >= 1.2 m) register solid immovable collision obstacles cleanly off-road
      if (r >= 1.2) {
        host.addObstacle?.(
          new Obstacle(
            { kind: 'cylinder', radius: r * 0.80, half: h * 0.62 },
            new THREE.Vector3(x, y + h * 0.45, z),
          ),
        );
      }
    }

    if (!buckets.some((b) => b.length > 0)) return;

    const baseMap = this.trackTex(safeNoiseTexture([172, 166, 154], 32, 2.2, 1 / 2.2, 2.2));
    const graniteMat = this.trackMat(
      photo(
        new THREE.MeshStandardMaterial({
          map: baseMap,
          roughness: 0.92,
          metalness: 0.02,
        }),
        'granite',
        { replace: true, loose: true, relief: 1.35 },
      ),
    );

    const col = new THREE.Color();
    for (let v = 0 as 0 | 1 | 2; v < 3; v = (v + 1) as 0 | 1 | 2) {
      const list = buckets[v];
      if (!list.length) continue;
      const geo = this.trackGeo(buildBoulderGeometry(v));
      const mesh = new THREE.InstancedMesh(geo, graniteMat, list.length);
      mesh.name = `fafe-boulders-${v}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        this._qYaw.setFromAxisAngle(this._axisY, b.yaw);
        this._pos.set(b.x, b.y, b.z);
        this._scale.set(b.sx, b.sy, b.sz);
        this._mat.compose(this._pos, this._qYaw, this._scale);
        mesh.setMatrixAt(i, this._mat);
        mesh.setColorAt(i, col.setHex(b.tint));
      }
      finalizeInstanced(mesh, 2);
      this.group.add(mesh);
    }
  }

  // ---- 3. Classic 1980s WRC Rally Stage Gantry Arches (2 draw calls) ----

  private buildGantries(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.gantries.length) return;
    const trussBuilder = new MeshBuilder(true);
    const bannerBuilder = new MeshBuilder(false);
    const legHalf = 0.24; // 0.48 m square steel truss column
    const minClearSpan = 9.6; // strictly >= 9.5 m clear span
    const minVerticalClear = 6.15; // strictly >= 5.5 m vertical clearance (even on Salto jumps)

    for (let i = 0; i < data.gantries.length; i++) {
      const [cx, cz, heading, rawSpan, bannerKind] = data.gantries[i];
      const cosY = Math.cos(heading);
      const sinY = Math.sin(heading);

      // Find clear off-road positions for BOTH legs while enforcing clearSpan >= 9.6 m
      let clearSpan = Math.max(minClearSpan, rawSpan);
      let leftClear = false;
      let rightClear = false;
      let legOffset = clearSpan * 0.5 + legHalf + 0.12;
      let lx = 0, lz = 0, rx = 0, rz = 0;

      for (let attempt = 0; attempt < 9; attempt++) {
        legOffset = clearSpan * 0.5 + 0.46;
        // Local +X -> (+cosY, -sinY), Local -X -> (-cosY, +sinY)
        lx = cx + legOffset * cosY;
        lz = cz - legOffset * sinY;
        rx = cx - legOffset * cosY;
        rz = cz + legOffset * sinY;
        leftClear = isClearOfRoad(host, lx, lz, 0.55);
        rightClear = isClearOfRoad(host, rx, rz, 0.55);
        if (leftClear && rightClear) break;
        clearSpan += 0.8;
      }
      if (!leftClear || !rightClear) continue;

      const gyC = host.groundAt(cx, cz);
      const gyL = host.groundAt(lx, lz);
      const gyR = host.groundAt(rx, rz);
      if (!Number.isFinite(gyC) || !Number.isFinite(gyL) || !Number.isFinite(gyR)) continue;

      const deckMaxY = Math.max(gyC, gyL, gyR);
      const beamBotY = deckMaxY + minVerticalClear;
      const beamH = 1.38;
      const beamTopY = beamBotY + beamH;
      const footBotY = Math.min(gyL, gyR) - 2.4;

      const steelHex = 0x9aa0a4;
      const darkSteelHex = 0x5c6368;
      const concreteHex = 0x8d8a81;

      // Left & right open galvanized steel box truss columns + concrete ballast footings
      for (const side of [-1, 1] as const) {
        const sx = side * legOffset;
        const groundSide = side > 0 ? gyL : gyR;
        const colBase = groundSide - 0.1;
        const colH = beamTopY - colBase;

        // Sunk concrete plinth
        trussBuilder.box(cx, 0, cz, cosY, sinY, sx, (footBotY + colBase + 0.45) * 0.5, 0, 0.96, (colBase + 0.45) - footBotY, 0.96, concreteHex);

        // 4 vertical corner chords
        for (const cxOff of [-legHalf, legHalf]) {
          for (const czOff of [-legHalf, legHalf]) {
            trussBuilder.box(cx, 0, cz, cosY, sinY, sx + cxOff, colBase + colH * 0.5, czOff, 0.065, colH, 0.065, steelHex);
          }
        }
        // Horizontal rungs & diagonal cross-bracing
        const bays = Math.max(4, Math.round(colH / 1.15));
        const bayH = colH / bays;
        for (let b = 0; b < bays; b++) {
          const y0 = colBase + b * bayH;
          const y1 = y0 + bayH;
          trussBuilder.box(cx, 0, cz, cosY, sinY, sx, y1, legHalf, legHalf * 2, 0.045, 0.045, darkSteelHex);
          trussBuilder.box(cx, 0, cz, cosY, sinY, sx, y1, -legHalf, legHalf * 2, 0.045, 0.045, darkSteelHex);
          trussBuilder.box(cx, 0, cz, cosY, sinY, sx - legHalf, y1, 0, 0.045, 0.045, legHalf * 2, darkSteelHex);
          trussBuilder.box(cx, 0, cz, cosY, sinY, sx + legHalf, y1, 0, 0.045, 0.045, legHalf * 2, darkSteelHex);
          const flip = b % 2 === 0 ? 1 : -1;
          trussBuilder.strut(cx, 0, cz, cosY, sinY, sx - flip * legHalf, y0, -legHalf, sx + flip * legHalf, y1, -legHalf, 0.04, steelHex);
          trussBuilder.strut(cx, 0, cz, cosY, sinY, sx + flip * legHalf, y0, legHalf, sx - flip * legHalf, y1, legHalf, 0.04, steelHex);
          trussBuilder.strut(cx, 0, cz, cosY, sinY, sx + side * legHalf, y0, -flip * legHalf, sx + side * legHalf, y1, flip * legHalf, 0.04, steelHex);
        }

        // Classic 1980s painted vertical leg sponsor boards (facing traffic)
        const boardCol = bannerKind === 1 ? 0xe0b21e : (side < 0 ? 0x165c34 : 0xb52124);
        trussBuilder.box(cx, 0, cz, cosY, sinY, sx, groundSide + 2.35, -legHalf - 0.05, 0.56, 2.2, 0.05, boardCol);
        trussBuilder.box(cx, 0, cz, cosY, sinY, sx, groundSide + 2.35, legHalf + 0.05, 0.56, 2.2, 0.05, boardCol);

        // Register solid obstacle ONLY on the two off-road gantry legs!
        const legWorldX = side > 0 ? lx : rx;
        const legWorldZ = side > 0 ? lz : rz;
        host.addObstacle?.(
          new Obstacle(
            { kind: 'cylinder', radius: 0.42, half: 3.0 },
            new THREE.Vector3(legWorldX, groundSide + 3.0, legWorldZ),
          ),
        );
      }

      // Overhead horizontal steel box truss spanning cleanly between the two columns
      const spanLen = legOffset * 2 + legHalf * 2;
      for (const yBeam of [beamBotY, beamTopY]) {
        for (const zBeam of [-legHalf, legHalf]) {
          trussBuilder.box(cx, 0, cz, cosY, sinY, 0, yBeam, zBeam, spanLen, 0.075, 0.075, steelHex);
        }
      }
      const spanBays = Math.max(8, Math.round((legOffset * 2) / 1.25));
      const bayW = (legOffset * 2) / spanBays;
      for (let b = 0; b < spanBays; b++) {
        const x0 = -legOffset + b * bayW;
        const x1 = x0 + bayW;
        const up = b % 2 === 0;
        trussBuilder.strut(cx, 0, cz, cosY, sinY, x0, up ? beamBotY : beamTopY, -legHalf, x1, up ? beamTopY : beamBotY, -legHalf, 0.045, darkSteelHex);
        trussBuilder.strut(cx, 0, cz, cosY, sinY, x0, up ? beamBotY : beamTopY, legHalf, x1, up ? beamTopY : beamBotY, legHalf, 0.045, darkSteelHex);
        trussBuilder.box(cx, 0, cz, cosY, sinY, x0, beamTopY, 0, 0.045, 0.045, legHalf * 2, darkSteelHex);
      }

      // Vintage 1980s daylight pennant bunting row atop the gantry
      const flagColors = [0x155b33, 0xb82224, 0xe0b228, 0xf2eee2];
      const numFlags = 14;
      for (let f = 0; f < numFlags; f++) {
        const fx = -legOffset + 0.6 + ((legOffset * 2 - 1.2) * (f + 0.5)) / numFlags;
        trussBuilder.box(cx, 0, cz, cosY, sinY, fx, beamTopY + 0.24, 0, 0.36, 0.34, 0.03, flagColors[f % flagColors.length]);
      }

      // Double-sided high-contrast canvas banner mounted on front (-Z) & rear (+Z) of overhead truss
      // Band 0 (START) = top of canvas -> v in [2/3..1], Band 1 (SALTO) -> [1/3..2/3], Band 2 (CONFURCO) -> [0..1/3]
      const bandIdx = bannerKind === 0 || bannerKind === 1 || bannerKind === 2 ? bannerKind : 0;
      const v1 = 1 - bandIdx / 3;
      const v0 = 1 - (bandIdx + 1) / 3;
      const bw = legOffset - legHalf - 0.08;
      const by0 = beamBotY + 0.04;
      const by1 = beamTopY - 0.04;
      const zFront = -legHalf - 0.055;
      const zRear = legHalf + 0.055;

      const wx = (x: number, z: number) => cx + x * cosY + z * sinY;
      const wz = (x: number, z: number) => cz - x * sinY + z * cosY;

      // Front face (normal -Z, facing driver moving along +heading): left = +X (u=0), right = -X (u=1)
      bannerBuilder.quad(
        wx(bw, zFront), by0, wz(bw, zFront),
        wx(-bw, zFront), by0, wz(-bw, zFront),
        wx(-bw, zFront), by1, wz(-bw, zFront),
        wx(bw, zFront), by1, wz(bw, zFront),
        0.005, v0 + 0.005, 0.995, v1 - 0.005,
      );
      // Rear face (normal +Z, viewed looking back): left = -X (u=0), right = +X (u=1)
      bannerBuilder.quad(
        wx(-bw, zRear), by0, wz(-bw, zRear),
        wx(bw, zRear), by0, wz(bw, zRear),
        wx(bw, zRear), by1, wz(bw, zRear),
        wx(-bw, zRear), by1, wz(-bw, zRear),
        0.005, v0 + 0.005, 0.995, v1 - 0.005,
      );
    }

    if (!trussBuilder.empty) {
      const trussGeo = this.trackGeo(trussBuilder.build());
      const trussMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.56,
          metalness: 0.42,
        }),
      );
      const trussMesh = new THREE.Mesh(trussGeo, trussMat);
      trussMesh.name = 'fafe-gantry-trusses';
      trussMesh.castShadow = true;
      trussMesh.receiveShadow = true;
      trussMesh.matrixAutoUpdate = false;
      trussMesh.updateMatrix();
      this.group.add(trussMesh);
    }

    if (!bannerBuilder.empty) {
      const bannerTex = this.trackTex(makeGantryBannerTexture());
      const bannerGeo = this.trackGeo(bannerBuilder.build());
      const bannerMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          map: bannerTex,
          roughness: 0.72,
          metalness: 0.02,
        }),
      );
      const bannerMesh = new THREE.Mesh(bannerGeo, bannerMat);
      bannerMesh.name = 'fafe-gantry-banners';
      bannerMesh.castShadow = true;
      bannerMesh.receiveShadow = true;
      bannerMesh.matrixAutoUpdate = false;
      bannerMesh.updateMatrix();
      this.group.add(bannerMesh);
    }
  }

  // ---- 4. FIA Corner Warning Chevrons & Classic Rally Signs (2 draw calls) ----

  private buildSigns(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.signs.length) return;
    const boardBuilder = new MeshBuilder(false);
    const postPositions: [number, number, number, number, number][] = [];

    for (let i = 0; i < data.signs.length; i++) {
      const [rawX, rawZ, yaw, kind, rawScale] = data.signs[i];
      const spot = findSafeSpot(host, rawX, rawZ, 0.9, 2.5);
      if (!spot) continue;
      const [x, z] = spot;
      const y = host.groundAt(x, z);
      if (!Number.isFinite(y)) continue;

      const sc = Math.max(0.75, Math.min(1.5, rawScale || 1.0));
      const isChevron = kind === 0 || kind === 1;
      const isBoard = kind === 7;
      const w = (isChevron ? 1.48 : isBoard ? 1.02 : 0.88) * sc;
      const h = (isChevron ? 0.56 : isBoard ? 0.68 : 0.88) * sc;
      const postH = (isChevron ? 1.25 : 1.55) * sc;
      const centerY = y + postH;

      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      // Post(s): wide chevrons get twin timber stakes, square signs get single central stake
      if (isChevron) {
        for (const px of [-w * 0.34, w * 0.34]) {
          postPositions.push([x + px * cosY, y, z - px * sinY, yaw, postH + 0.15]);
        }
      } else {
        postPositions.push([x, y, z, yaw, postH + 0.2]);
      }

      // Atlas UV cell (4 cols × 2 rows)
      const col = kind % 4;
      const row = Math.floor(kind / 4);
      const u0 = col * 0.25 + 0.004;
      const u1 = (col + 1) * 0.25 - 0.004;
      // Row 0 is top of canvas (v = 0.5..1.0), Row 1 is bottom (v = 0.0..0.5)
      const v0 = row === 0 ? 0.504 : 0.004;
      const v1 = row === 0 ? 0.996 : 0.496;

      const hw = w * 0.5;
      const by0 = centerY - h * 0.5;
      const by1 = centerY + h * 0.5;
      const zFront = 0.06;
      const zBack = 0.025;

      const wx = (lx: number, lz: number) => x + lx * cosY + lz * sinY;
      const wz = (lx: number, lz: number) => z - lx * sinY + lz * cosY;

      // Painted front face (+Z in sign local frame -> faces oncoming driver at yaw)
      boardBuilder.quad(
        wx(-hw, zFront), by0, wz(-hw, zFront),
        wx(hw, zFront), by0, wz(hw, zFront),
        wx(hw, zFront), by1, wz(hw, zFront),
        wx(-hw, zFront), by1, wz(-hw, zFront),
        u0, v0, u1, v1,
      );
      // Weathered galvanized back face (samples neutral border pixel)
      boardBuilder.quad(
        wx(hw, zBack), by0, wz(hw, zBack),
        wx(-hw, zBack), by0, wz(-hw, zBack),
        wx(-hw, zBack), by1, wz(-hw, zBack),
        wx(hw, zBack), by1, wz(hw, zBack),
        0.001, 0.001, 0.003, 0.003,
      );
    }

    if (postPositions.length) {
      const postGeo = this.trackGeo(new THREE.BoxGeometry(0.085, 1.0, 0.085).translate(0, 0.22, 0));
      const woodTex = this.trackTex(safeNoiseTexture([126, 108, 86], 24, 1.5, 1, 1));
      const postMat = this.trackMat(
        photo(new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.92 }), 'planks', { replace: true }),
      );
      const postMesh = new THREE.InstancedMesh(postGeo, postMat, postPositions.length);
      postMesh.name = 'fafe-sign-posts';
      postMesh.castShadow = false;
      postMesh.receiveShadow = true;
      for (let i = 0; i < postPositions.length; i++) {
        const [px, py, pz, pyaw, ph] = postPositions[i];
        this._qYaw.setFromAxisAngle(this._axisY, pyaw);
        this._pos.set(px, py, pz);
        this._scale.set(1, ph + 0.5, 1);
        this._mat.compose(this._pos, this._qYaw, this._scale);
        postMesh.setMatrixAt(i, this._mat);
      }
      finalizeInstanced(postMesh, 1);
      this.group.add(postMesh);
    }

    if (!boardBuilder.empty) {
      const atlas = this.trackTex(makeSignAtlasTexture());
      const geo = this.trackGeo(boardBuilder.build());
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          map: atlas,
          roughness: 0.48,
          metalness: 0.14,
        }),
      );
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'fafe-rally-signs';
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  // ---- 5. Spectator Safety Tape & Timber Stakes (2 draw calls) ----

  private buildTapeRuns(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.tapeRuns.length) return;
    const stakes: [number, number, number][] = [];
    const ribbonBuilder = new MeshBuilder(false);
    const tapeHeight = 0.085;
    const postTop = 0.88;
    const maxSpan = 3.6;

    for (let ri = 0; ri < data.tapeRuns.length; ri++) {
      const run = data.tapeRuns[ri];
      const pts = run.points;
      if (pts.length < 4) continue;

      // Subdivide polyline into ~3.2 m stake intervals and verify strict road clearance
      const nodes: ([number, number, number] | null)[] = [];
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const ax = pts[i], az = pts[i + 1];
        if (i + 3 < pts.length) {
          const bx = pts[i + 2], bz = pts[i + 3];
          const segLen = Math.hypot(bx - ax, bz - az);
          const steps = Math.max(1, Math.ceil(segLen / maxSpan));
          for (let s = 0; s < steps; s++) {
            const t = s / steps;
            const px = ax + (bx - ax) * t;
            const pz = az + (bz - az) * t;
            if (isClearOfRoad(host, px, pz, 1.55)) {
              const py = host.groundAt(px, pz);
              nodes.push(Number.isFinite(py) ? [px, py, pz] : null);
            } else {
              nodes.push(null);
            }
          }
        } else {
          if (isClearOfRoad(host, ax, az, 1.55)) {
            const py = host.groundAt(ax, az);
            nodes.push(Number.isFinite(py) ? [ax, py, az] : null);
          } else {
            nodes.push(null);
          }
        }
      }

      const v0 = run.color === 0 ? 0.54 : 0.04;
      const v1 = run.color === 0 ? 0.96 : 0.46;
      let uCursor = 0;

      for (let ni = 0; ni < nodes.length; ni++) {
        const cur = nodes[ni];
        if (cur) stakes.push(cur);
        if (ni === 0 || !cur || !nodes[ni - 1]) continue;
        const prev = nodes[ni - 1]!;
        const dx = cur[0] - prev[0];
        const dz = cur[2] - prev[2];
        const dist = Math.hypot(dx, dz);
        if (dist < 0.2 || dist > 7.5) continue;
        // Never string tape across a road carriageway
        if (!isClearOfRoad(host, (prev[0] + cur[0]) * 0.5, (prev[2] + cur[2]) * 0.5, 1.4)) continue;

        const sag = Math.min(0.09, dist * 0.018);
        const sub = 3;
        for (let k = 0; k < sub; k++) {
          const t0 = k / sub;
          const t1 = (k + 1) / sub;
          const x0 = prev[0] + dx * t0;
          const z0 = prev[2] + dz * t0;
          const y0 = prev[1] + (cur[1] - prev[1]) * t0 + postTop - sag * 4 * t0 * (1 - t0);
          const x1 = prev[0] + dx * t1;
          const z1 = prev[2] + dz * t1;
          const y1 = prev[1] + (cur[1] - prev[1]) * t1 + postTop - sag * 4 * t1 * (1 - t1);
          const ua = uCursor + (dist * t0) / 0.55;
          const ub = uCursor + (dist * t1) / 0.55;
          ribbonBuilder.quad(
            x0, y0 - tapeHeight * 0.5, z0,
            x1, y1 - tapeHeight * 0.5, z1,
            x1, y1 + tapeHeight * 0.5, z1,
            x0, y0 + tapeHeight * 0.5, z0,
            ua, v0, ub, v1,
          );
        }
        uCursor += dist / 0.55;
      }
    }

    if (stakes.length) {
      const stakeGeo = this.trackGeo(new THREE.BoxGeometry(0.068, 1.35, 0.068).translate(0, 0.36, 0));
      const stakeMat = this.trackMat(
        new THREE.MeshStandardMaterial({ color: 0x7b654a, roughness: 0.94, metalness: 0.02 }),
      );
      const stakeMesh = new THREE.InstancedMesh(stakeGeo, stakeMat, stakes.length);
      stakeMesh.name = 'fafe-tape-stakes';
      stakeMesh.castShadow = false;
      stakeMesh.receiveShadow = true;
      for (let i = 0; i < stakes.length; i++) {
        const [sx, sy, sz] = stakes[i];
        this._qYaw.setFromAxisAngle(this._axisY, (i * 1.9) % (Math.PI * 2));
        this._pos.set(sx, sy, sz);
        this._scale.set(1, 1, 1);
        this._mat.compose(this._pos, this._qYaw, this._scale);
        stakeMesh.setMatrixAt(i, this._mat);
      }
      finalizeInstanced(stakeMesh, 1);
      this.group.add(stakeMesh);
    }

    if (!ribbonBuilder.empty) {
      const tapeTex = this.trackTex(makeSafetyTapeTexture());
      const tapeGeo = this.trackGeo(ribbonBuilder.build());
      const tapeMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          map: tapeTex,
          roughness: 0.62,
          metalness: 0.02,
          side: THREE.DoubleSide,
        }),
      );
      const tapeMesh = new THREE.Mesh(tapeGeo, tapeMat);
      tapeMesh.name = 'fafe-safety-tape';
      tapeMesh.castShadow = false;
      tapeMesh.receiveShadow = true;
      tapeMesh.matrixAutoUpdate = false;
      tapeMesh.updateMatrix();
      this.group.add(tapeMesh);
    }
  }

  // ---- 6. Protective Hay Bales & Stacked Rally Tyre Barriers (2 draw calls) ----

  private buildBarriers(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.barriers.length) return;
    const hays: [number, number, number, number][] = [];
    const tyres: [number, number, number, number, boolean][] = [];

    for (let i = 0; i < data.barriers.length; i++) {
      const [rawX, rawZ, yaw, kind] = data.barriers[i];
      const checkR = kind === 0 ? 0.95 : 0.65;
      const spot = findSafeSpot(host, rawX, rawZ, checkR, 2.5);
      if (!spot) continue;
      const [x, z] = spot;
      const y = host.groundAt(x, z);
      if (!Number.isFinite(y)) continue;
      if (kind === 0) hays.push([x, y, z, yaw]);
      else tyres.push([x, y, z, yaw, kind === 2]);
    }

    const col = new THREE.Color();

    if (hays.length) {
      const hayGeo = this.trackGeo(buildHayBaleGeometry());
      const strawTex = this.trackTex(makeStrawTexture());
      const hayMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          map: strawTex,
          roughness: 0.95,
          metalness: 0.0,
        }),
      );
      const hayMesh = new THREE.InstancedMesh(hayGeo, hayMat, hays.length);
      hayMesh.name = 'fafe-hay-bales';
      hayMesh.castShadow = true;
      hayMesh.receiveShadow = true;
      const hayTints = [0xffffff, 0xf2e6c8, 0xe8d9b2, 0xf7edd5];

      for (let i = 0; i < hays.length; i++) {
        const [x, y, z, yaw] = hays[i];
        this._qYaw.setFromAxisAngle(this._axisY, yaw);
        this._pos.set(x, y, z);
        this._scale.set(1, 1, 1);
        this._mat.compose(this._pos, this._qYaw, this._scale);
        hayMesh.setMatrixAt(i, this._mat);
        hayMesh.setColorAt(i, col.setHex(hayTints[i % hayTints.length]));

        if (host.addObstacle) {
          const obs = new Obstacle(
            { kind: 'box', half: new THREE.Vector3(0.68, 0.36, 0.43) },
            new THREE.Vector3(x, y + 0.36, z),
            { heading: yaw, mass: 34 },
          );
          obs.heft = 24;
          host.addObstacle(obs);
          this.movables.push({ mesh: hayMesh, index: i, obstacle: obs, halfH: 0.36, displaced: false });
        }
      }
      finalizeInstanced(hayMesh, 2);
      this.group.add(hayMesh);
    }

    if (tyres.length) {
      const tyreGeo = this.trackGeo(buildTyreStackGeometry());
      const tyreMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.88,
          metalness: 0.04,
        }),
      );
      const tyreMesh = new THREE.InstancedMesh(tyreGeo, tyreMat, tyres.length);
      tyreMesh.name = 'fafe-tyre-barriers';
      tyreMesh.castShadow = true;
      tyreMesh.receiveShadow = true;

      for (let i = 0; i < tyres.length; i++) {
        const [x, y, z, yaw, whiteCap] = tyres[i];
        this._qYaw.setFromAxisAngle(this._axisY, yaw);
        this._pos.set(x, y, z);
        this._scale.set(1, 1, 1);
        this._mat.compose(this._pos, this._qYaw, this._scale);
        tyreMesh.setMatrixAt(i, this._mat);
        tyreMesh.setColorAt(i, col.setHex(whiteCap ? 0xdcdad2 : 0xffffff));

        if (host.addObstacle) {
          const obs = new Obstacle(
            { kind: 'cylinder', radius: 0.36, half: 0.42 },
            new THREE.Vector3(x, y + 0.42, z),
            { heading: yaw, mass: 46 },
          );
          obs.heft = 34;
          host.addObstacle(obs);
          this.movables.push({ mesh: tyreMesh, index: i, obstacle: obs, halfH: 0.42, displaced: false });
        }
      }
      finalizeInstanced(tyreMesh, 2);
      this.group.add(tyreMesh);
    }
  }

  // ---- 7. Spectator Terraces (Bancada do Confurco & Salto), Marshal Huts & Tents (2 draw calls) ----

  private buildStructures(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.structures.length) return;
    const timber = new MeshBuilder(true);
    const canopy = new MeshBuilder(true);

    for (let i = 0; i < data.structures.length; i++) {
      const [rawX, rawZ, yaw, kind, rawScale] = data.structures[i];
      const sc = Math.max(0.7, Math.min(1.4, rawScale || 1.0));
      const checkR = kind === 0 ? 4.2 * sc : 2.1 * sc;
      const spot = findSafeSpot(host, rawX, rawZ, checkR, 4.0);
      if (!spot) continue;
      const [x, z] = spot;
      const y = host.groundAt(x, z);
      if (!Number.isFinite(y)) continue;

      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      if (kind === 0) {
        // Tiered rustic 4-row timber spectator grandstand (Bancada do Confurco / Salto)
        const width = 10.6 * sc;
        const tiers = 4;
        const tierD = 0.92 * sc;
        const tierH = 0.56 * sc;
        const plankCol = 0x9b7e5c;
        const postCol = 0x6f583e;
        const railCol = 0x866c4e;
        const skirtCol = 0xb52426;

        // 4 rising bench rows + walkway decking stepping back along -Z
        for (let t = 0; t < tiers; t++) {
          const ty = (t + 1) * tierH;
          const tz = (1.5 - t) * tierD;
          // Foot deck & seat plank
          timber.box(x, y, z, cosY, sinY, 0, ty - 0.14, tz + 0.12 * sc, width, 0.08, tierD * 0.95, postCol, 0.5);
          timber.box(x, y, z, cosY, sinY, 0, ty + 0.24, tz - 0.16 * sc, width, 0.09, 0.36 * sc, plankCol, 0.5);
        }

        // Front WRC skirting fascia banner board
        canopy.box(x, y, z, cosY, sinY, 0, 0.42 * sc, 2.02 * tierD, width, 0.65 * sc, 0.08, skirtCol);

        // Sturdy timber support piers anchored deep (-3.2 m) into hillside
        const cols = 5;
        for (let ci = 0; ci < cols; ci++) {
          const px = -width * 0.46 + (width * 0.92 * ci) / (cols - 1);
          for (let t = 0; t < tiers; t++) {
            const topY = (t + 1) * tierH;
            const tz = (1.5 - t) * tierD;
            const pierLen = topY + 3.0;
            timber.box(x, y, z, cosY, sinY, px, (topY - 3.0) * 0.5, tz, 0.16 * sc, pierLen, 0.16 * sc, postCol);
          }
          // Back safety handrail posts
          const backZ = (1.5 - (tiers - 1)) * tierD - 0.42 * sc;
          const backTop = tiers * tierH + 1.15 * sc;
          timber.box(x, y, z, cosY, sinY, px, tiers * tierH + 0.55 * sc, backZ, 0.12 * sc, 1.2 * sc, 0.12 * sc, railCol);
          if (ci === 0 || ci === cols - 1) {
            // Side sloped safety rails
            const frontZ = 1.5 * tierD + 0.36 * sc;
            timber.strut(x, y, z, cosY, sinY, px, tierH + 0.9 * sc, frontZ, px, backTop, backZ, 0.09 * sc, railCol);
          }
        }
        // Rear horizontal guardrails
        const backZ = (1.5 - (tiers - 1)) * tierD - 0.42 * sc;
        timber.box(x, y, z, cosY, sinY, 0, tiers * tierH + 1.05 * sc, backZ, width, 0.09 * sc, 0.09 * sc, railCol);
        timber.box(x, y, z, cosY, sinY, 0, tiers * tierH + 0.65 * sc, backZ, width, 0.08 * sc, 0.08 * sc, railCol);

        host.addObstacle?.(
          new Obstacle(
            { kind: 'box', half: new THREE.Vector3(width * 0.5, 1.4 * sc, tiers * tierD * 0.5) },
            new THREE.Vector3(x, y + 1.4 * sc, z),
            { heading: yaw },
          ),
        );
      } else if (kind === 1) {
        // Wooden marshal timing hut + classic stage timing board
        const w = 2.6 * sc, d = 2.0 * sc, h = 2.35 * sc;
        const wood = 0x8c7050;
        const darkWood = 0x614c35;
        const roof = 0x5c4b3c;

        // Sunk timber platform & 4 corner posts
        timber.box(x, y, z, cosY, sinY, 0, -0.55, 0, w, 1.3, d, darkWood, 0.5);
        for (const sx of [-w * 0.46, w * 0.46]) {
          for (const sz of [-d * 0.46, d * 0.46]) {
            timber.box(x, y, z, cosY, sinY, sx, h * 0.5, sz, 0.12 * sc, h, 0.12 * sc, darkWood);
          }
        }
        // Back wall, side walls, front half-height timing counter
        timber.box(x, y, z, cosY, sinY, 0, h * 0.5, -d * 0.46, w, h, 0.1, wood, 0.5);
        timber.box(x, y, z, cosY, sinY, -w * 0.46, h * 0.5, 0, 0.1, h, d, wood, 0.5);
        timber.box(x, y, z, cosY, sinY, w * 0.46, h * 0.5, 0, 0.1, h, d, wood, 0.5);
        timber.box(x, y, z, cosY, sinY, 0, 0.55 * sc, d * 0.46, w, 1.0 * sc, 0.12, wood, 0.5);
        timber.box(x, y, z, cosY, sinY, 0, 1.08 * sc, d * 0.5, w * 1.04, 0.08, 0.36 * sc, darkWood, 0.5);
        // Overhanging pitched timber roof
        timber.box(x, y, z, cosY, sinY, 0, h + 0.12 * sc, 0.08 * sc, w * 1.18, 0.14 * sc, d * 1.24, roof, 0.5);
        // Vintage green/gold marshal timing board above front opening
        canopy.box(x, y, z, cosY, sinY, 0, h - 0.18 * sc, d * 0.52, w * 0.92, 0.42 * sc, 0.06, 0x155b33);

        host.addObstacle?.(
          new Obstacle(
            { kind: 'box', half: new THREE.Vector3(w * 0.5, h * 0.5, d * 0.5) },
            new THREE.Vector3(x, y + h * 0.5, z),
            { heading: yaw },
          ),
        );
      } else {
        // Classic WRC marshal / service canvas tent (kind 2 = red/white, kind 3 = yellow/blue)
        const s = 3.6 * sc;
        const hs = s * 0.5;
        const eaveY = 2.25 * sc;
        const peakY = 3.25 * sc;
        const colA = kind === 2 ? 0xbd2224 : 0xe0b21e;
        const colB = kind === 2 ? 0xf2eee4 : 0x1e4484;
        const poleCol = 0xc8ccce;

        // 4 slender steel tent poles sunk -1.2 m into slope
        for (const px of [-hs + 0.08, hs - 0.08]) {
          for (const pz of [-hs + 0.08, hs - 0.08]) {
            canopy.box(x, y, z, cosY, sinY, px, (eaveY - 1.2) * 0.5, pz, 0.06, eaveY + 1.2, 0.06, poleCol);
          }
        }
        // Striped perimeter valance around canopy eaves
        canopy.box(x, y, z, cosY, sinY, 0, eaveY - 0.14, hs, s, 0.28, 0.04, colA);
        canopy.box(x, y, z, cosY, sinY, 0, eaveY - 0.14, -hs, s, 0.28, 0.04, colA);
        canopy.box(x, y, z, cosY, sinY, hs, eaveY - 0.14, 0, 0.04, 0.28, s, colB);
        canopy.box(x, y, z, cosY, sinY, -hs, eaveY - 0.14, 0, 0.04, 0.28, s, colB);

        // 4 pitched pyramid roof canvas triangles (alternating colors)
        const wx = (lx: number, lz: number) => x + lx * cosY + lz * sinY;
        const wz = (lx: number, lz: number) => z - lx * sinY + lz * cosY;
        const corners: [number, number][] = [
          [-hs, hs],
          [hs, hs],
          [hs, -hs],
          [-hs, -hs],
        ];
        const peakX = x, peakZ = z;
        for (let ci = 0; ci < 4; ci++) {
          const [ax, az] = corners[ci];
          const [bx, bz] = corners[(ci + 1) % 4];
          _tmpColor.setHex(ci % 2 === 0 ? colA : colB);
          const cr = Math.round(_tmpColor.r * 255);
          const cg = Math.round(_tmpColor.g * 255);
          const cb = Math.round(_tmpColor.b * 255);
          canopy.tri(wx(ax, az), y + eaveY, wz(ax, az), wx(bx, bz), y + eaveY, wz(bx, bz), peakX, y + peakY, peakZ, cr, cg, cb);
        }

        // Small wooden marshal table inside tent
        timber.box(x, y, z, cosY, sinY, 0, 0.78, -0.35 * sc, 1.5 * sc, 0.07, 0.72 * sc, 0x9b7e5c);
        timber.box(x, y, z, cosY, sinY, -0.62 * sc, 0.38, -0.35 * sc, 0.08, 0.76, 0.62 * sc, 0x6f583e);
        timber.box(x, y, z, cosY, sinY, 0.62 * sc, 0.38, -0.35 * sc, 0.08, 0.76, 0.62 * sc, 0x6f583e);
      }
    }

    if (!timber.empty) {
      const geo = this.trackGeo(timber.build());
      const tex = this.trackTex(safeNoiseTexture([154, 132, 102], 24, 1.6, 1 / 1.4, 1.4));
      const mat = this.trackMat(
        photo(
          new THREE.MeshStandardMaterial({
            map: tex,
            vertexColors: true,
            roughness: 0.9,
            metalness: 0.02,
          }),
          'planks',
          { replace: true, loose: true, relief: 1.0 },
        ),
      );
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'fafe-spectator-timber';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }

    if (!canopy.empty) {
      const geo = this.trackGeo(canopy.build());
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.86,
          metalness: 0.04,
          side: THREE.DoubleSide,
        }),
      );
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'fafe-rally-canopies';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  // ---- 8. Northern Portugal Rural Timber Utility Poles & Catenary Wires (2 draw calls) ----

  private buildUtilityPoles(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.poleLines.length) return;
    const poles: [number, number, number, number][] = [];
    const wireVerts: number[] = [];

    for (let li = 0; li < data.poleLines.length; li++) {
      const line = data.poleLines[li];
      const placedLine: ([number, number, number, number] | null)[] = [];
      const count = line.length >> 1;

      for (let pi = 0; pi < count; pi++) {
        const rawX = line[pi * 2];
        const rawZ = line[pi * 2 + 1];
        const spot = findSafeSpot(host, rawX, rawZ, 0.75, 2.5);
        if (!spot) {
          placedLine.push(null);
          continue;
        }
        const [x, z] = spot;
        const y = host.groundAt(x, z);
        if (!Number.isFinite(y)) {
          placedLine.push(null);
          continue;
        }
        // Align pole crossarm perpendicular to the line direction
        let dx = 0, dz = 1;
        if (pi + 1 < count) {
          dx = line[(pi + 1) * 2] - rawX;
          dz = line[(pi + 1) * 2 + 1] - rawZ;
        } else if (pi > 0) {
          dx = rawX - line[(pi - 1) * 2];
          dz = rawZ - line[(pi - 1) * 2 + 1];
        }
        const yaw = Math.atan2(dx, dz);
        const node: [number, number, number, number] = [x, y, z, yaw];
        placedLine.push(node);
        poles.push(node);

        host.addObstacle?.(
          new Obstacle(
            { kind: 'cylinder', radius: 0.16, half: 2.2 },
            new THREE.Vector3(x, y + 2.2, z),
            { breakForce: 42000 },
          ),
        );
      }

      // Connect consecutive poles with 3 sagging catenary wires
      const insulatorOffsets = [-0.66, 0.0, 0.66];
      const wireY = 7.95;
      for (let pi = 1; pi < placedLine.length; pi++) {
        const a = placedLine[pi - 1];
        const b = placedLine[pi];
        if (!a || !b) continue;
        const span = Math.hypot(b[0] - a[0], b[2] - a[2]);
        if (span < 2 || span > 75) continue;
        const cosA = Math.cos(a[3]), sinA = Math.sin(a[3]);
        const cosB = Math.cos(b[3]), sinB = Math.sin(b[3]);
        const sag = Math.min(1.15, (span * span) / 1350);
        const segs = 6;

        for (let oi = 0; oi < insulatorOffsets.length; oi++) {
          const off = insulatorOffsets[oi];
          const ax = a[0] + off * cosA, ay = a[1] + wireY, az = a[2] - off * sinA;
          const bx = b[0] + off * cosB, by = b[1] + wireY, bz = b[2] - off * sinB;
          for (let s = 0; s < segs; s++) {
            const t0 = s / segs;
            const t1 = (s + 1) / segs;
            wireVerts.push(
              ax + (bx - ax) * t0,
              ay + (by - ay) * t0 - sag * 4 * t0 * (1 - t0),
              az + (bz - az) * t0,
              ax + (bx - ax) * t1,
              ay + (by - ay) * t1 - sag * 4 * t1 * (1 - t1),
              az + (bz - az) * t1,
            );
          }
        }
      }
    }

    if (poles.length) {
      const poleGeo = this.trackGeo(buildUtilityPoleGeometry());
      const poleMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.88,
          metalness: 0.08,
        }),
      );
      const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, poles.length);
      poleMesh.name = 'fafe-utility-poles';
      poleMesh.castShadow = false;
      poleMesh.receiveShadow = true;
      for (let i = 0; i < poles.length; i++) {
        const [x, y, z, yaw] = poles[i];
        this._qYaw.setFromAxisAngle(this._axisY, yaw);
        this._pos.set(x, y, z);
        this._scale.set(1, 1, 1);
        this._mat.compose(this._pos, this._qYaw, this._scale);
        poleMesh.setMatrixAt(i, this._mat);
      }
      finalizeInstanced(poleMesh, 2);
      this.group.add(poleMesh);
    }

    if (wireVerts.length) {
      const wireGeo = this.trackGeo(new THREE.BufferGeometry());
      wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wireVerts, 3));
      wireGeo.computeBoundingBox();
      wireGeo.computeBoundingSphere();
      const wireMat = this.trackMat(
        new THREE.LineBasicMaterial({ color: 0x323538, transparent: true, opacity: 0.34, depthWrite: false }),
      );
      const wires = new THREE.LineSegments(wireGeo, wireMat);
      wires.name = 'fafe-utility-wires';
      wires.castShadow = false;
      wires.matrixAutoUpdate = false;
      wires.updateMatrix();
      this.group.add(wires);
    }
  }

  // ---- 9. Iberian Gorse & Mountain Heather Scrub Cushions (1 draw call) ----

  private buildScrub(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.scrub.length) return;
    const scrubPalette = [
      0x998e34, // golden flowering Iberian gorse (Tojo)
      0x586634, // deep mountain heath olive
      0x6f753a, // sunlit Serra de Fafe scrub
      0x83703f, // dry heather bronze-olive
    ];
    const valid: [number, number, number, number, number, number, number][] = [];

    for (let i = 0; i < data.scrub.length; i++) {
      const [rawX, rawZ, radius, height, yaw, tintIdx] = data.scrub[i];
      if (!isClearOfRoad(host, rawX, rawZ, Math.max(0.8, radius * 0.7))) continue;
      const y = host.groundAt(rawX, rawZ);
      if (!Number.isFinite(y)) continue;
      valid.push([rawX, y - 0.14, rawZ, Math.max(0.45, radius), Math.max(0.35, height), yaw, scrubPalette[tintIdx % scrubPalette.length]]);
    }
    if (!valid.length) return;

    const geo = this.trackGeo(buildGorseScrubGeometry());
    const mat = this.trackMat(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.94,
        metalness: 0.0,
      }),
    );
    const mesh = new THREE.InstancedMesh(geo, mat, valid.length);
    mesh.name = 'fafe-gorse-scrub';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    const col = new THREE.Color();
    for (let i = 0; i < valid.length; i++) {
      const [x, y, z, r, h, yaw, tint] = valid[i];
      this._qYaw.setFromAxisAngle(this._axisY, yaw);
      this._pos.set(x, y, z);
      this._scale.set(r, h, r);
      this._mat.compose(this._pos, this._qYaw, this._scale);
      mesh.setMatrixAt(i, this._mat);
      mesh.setColorAt(i, col.setHex(tint));
    }
    finalizeInstanced(mesh, 1);
    this.group.add(mesh);
  }

  // ---- Per-frame Zero-GC Animation & Movable Barrier Sync ----

  update(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const stepDt = dt > 0.25 ? 0.25 : dt;

    // Smoothly rotate all Parque Eólico wind turbine rotors
    if (this.rotorMesh && this.turbineCount > 0) {
      const twoPi = Math.PI * 2;
      for (let i = 0; i < this.turbineCount; i++) {
        this.rotorPhase[i] = (this.rotorPhase[i] + this.rotorOmega[i] * stepDt) % twoPi;
      }
      this.syncRotorMatrices();
    }

    // Sync any knocked/displaced hay bales or tyre stacks (zero work when untouched)
    const movables = this.movables;
    if (movables.length > 0) {
      this.movableMeshes.clear();
      for (let i = 0; i < movables.length; i++) {
        const m = movables[i];
        const o = m.obstacle;
        if (!o.awake && !m.displaced) continue;
        this._pos.set(0, -m.halfH, 0).applyQuaternion(o.rotation).add(o.position);
        this._scale.set(1, 1, 1);
        this._mat.compose(this._pos, o.rotation, this._scale);
        m.mesh.setMatrixAt(m.index, this._mat);
        this.movableMeshes.add(m.mesh);
        if (o.awake) {
          m.displaced = true;
          if (m.mesh.frustumCulled) m.mesh.frustumCulled = false;
        } else if (o.position.distanceToSquared(o._homePos) < 1e-6) {
          m.displaced = false;
        }
      }
      for (const mesh of this.movableMeshes) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Cleanly release all GPU geometries, materials, and textures owned by this scenery layer. */
  dispose(): void {
    for (let i = 0; i < this.geometries.length; i++) this.geometries[i].dispose();
    for (let i = 0; i < this.materials.length; i++) this.materials[i].dispose();
    for (let i = 0; i < this.textures.length; i++) this.textures[i].dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
    this.movables.length = 0;
    this.movableMeshes.clear();
    this.rotorMesh = null;
    this.turbineCount = 0;
    this.group.clear();
  }
}
