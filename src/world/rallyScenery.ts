import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { loosened, Obstacle, type ObstacleSet, type Shape } from '../physics/obstacles';
import {
  armcoMetalPbr,
  asphaltTrackPbr,
  brushedMetalPbr,
  concreteBarrierPbr,
  graniteWallPbr,
  woodPlankPbr,
} from '../render/pbrTextures';
import { photo } from '../render/photo';
import { chosenQuality, COST } from '../render/quality';
import { drawn, lettering, paintStraw } from '../render/texture';
import type { Break } from './breakage';
import { type Fixture, standing } from './fixtures';
import { Cordon, type Ram, type Run } from './cordon';
import { FAFE_SCENERY_DATA, type FafeSceneryData } from './fafeSceneryData';
import { noiseTexture } from './kit';
import { type Pole, PowerLines } from './powerLines';
import { byDistance, type Place, scatter, squareOf, still } from './scatter';
import { Tents } from './tents';

/**
 * Dedicated 3D daylight WRC Rally de Portugal (Fafe) scenery layer.
 *
 * Grounded directly onto `CityGround` / `Terrain`, rendered via `InstancedMesh` and
 * merged static geometry, cut into squares so that what is out of sight costs nothing,
 * with strict road-clearance verification so zero solid props can ever block a
 * driveable carriageway.
 */
export interface RallySceneryHost {
  groundAt(x: number, z: number): number;
  addObstacle?(obstacle: Obstacle): void;
  /** Where poles and signs go once they have been knocked down */
  obstacles?: ObstacleSet;
  /** Where to tell of what breaks */
  events?: Break[];
  /** Optional road clearance guard so no prop can ever spawn inside a road */
  kindAt?(x: number, z: number): number;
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

/** Paint a geometry in one colour while preserving UVs so PBR normal/roughness maps sample cleanly. */
function prepGeo(src: THREE.BufferGeometry, colorHex: number): THREE.BufferGeometry {
  for (const key of Object.keys(src.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') src.deleteAttribute(key);
  }
  if (!src.attributes.uv) {
    src.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(src.attributes.position.count * 2), 2));
  }
  const g = mergeVertices(src);
  src.dispose();
  const { count } = g.attributes.position;
  _tmpColor.setHex(colorHex);
  const [r, gr, b] = [Math.round(_tmpColor.r * 255), Math.round(_tmpColor.g * 255), Math.round(_tmpColor.b * 255)];
  const bytes = new Uint8Array(count * 3);
  for (let i = 0; i < bytes.length; i += 3) {
    bytes[i] = r;
    bytes[i + 1] = gr;
    bytes[i + 2] = b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(bytes, 3, true));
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

/** Fast flat-list triangle/quad builder for merged static meshes (gantries, banners, signs, tape, grandstands). */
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

  get corners(): number {
    return this.pos.length / 3;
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

    const n = this.pos.length / 3;
    this.idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
    this.vert(ax, ay, az, nx, ny, nz, u0, v0, r, g, b);
    this.vert(bx, by, bz, nx, ny, nz, u1, v0, r, g, b);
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
    const n = this.pos.length / 3;
    this.idx.push(n, n + 1, n + 2);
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
    const geo = new THREE.BufferGeometry().setIndex(this.idx);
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

/** One builder for each square of the map, so that what is out of sight is left out */
class Patches {
  private readonly squares = new Map<string, MeshBuilder>();

  constructor(private readonly side: number, private readonly colored: boolean) {}

  at(x: number, z: number): MeshBuilder {
    const key = squareOf(x, z, this.side);
    let square = this.squares.get(key);
    if (!square) this.squares.set(key, (square = new MeshBuilder(this.colored)));
    return square;
  }

  /** Which of the built ones comes from this builder */
  indexOf(square: MeshBuilder): number {
    return [...this.squares.values()].filter((b) => !b.empty).indexOf(square);
  }

  build(): THREE.BufferGeometry[] {
    return [...this.squares.values()].filter((b) => !b.empty).map((b) => b.build());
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

/** The same tower where its smaller parts are thinner than a pixel */
function buildFarTowerGeometry(): THREE.BufferGeometry {
  return safeMerge([
    prepGeo(new THREE.CylinderGeometry(3.25, 3.65, 5.2, 8).translate(0, -2.0, 0), 0x8e8c84),
    prepGeo(new THREE.BoxGeometry(0.95, 2.1, 0.38).translate(0, 1.85, 1.82), 0x4b5156),
    prepGeo(new THREE.CylinderGeometry(1.12, 1.96, 56.9, 10, 1, true).translate(0, 29.15, 0), 0xeef0ec),
    prepGeo(new THREE.BoxGeometry(2.85, 2.75, 6.7).translate(0, 58.35, -0.65), 0xf0f2ee),
    prepGeo(new THREE.CylinderGeometry(1.36, 1.36, 6.4, 10).rotateX(Math.PI / 2).scale(1.04, 0.52, 1).translate(0, 59.65, -0.65), 0xf3f5f1),
    prepGeo(new THREE.BoxGeometry(2.45, 2.35, 1.6).translate(0, 58.3, -4.65), 0xe3e6e2),
    prepGeo(new THREE.CylinderGeometry(1.16, 1.28, 1.1, 8).rotateX(Math.PI / 2).translate(0, 58.2, 2.95), 0xd8dcd7),
  ]);
}

/** Single lofted aerodynamic tapered wind turbine blade along +Y (0..26 m) with red Iberian warning tip band. */
function buildSingleTurbineBlade(angleZ: number, far: boolean): THREE.BufferGeometry {
  // Stations: [radiusM, chordM, thicknessM, pitchRad, leadOffsetM, redBand]
  const allStations: readonly [number, number, number, number, number, boolean][] = [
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
  const stations = far ? [0, 2, 3, 5, 6, 8].map((i) => allStations[i]) : allStations;

  // 6-point streamlined cambered airfoil loop in local (x=chord, z=thickness)
  const allProfile: readonly [number, number][] = [
    [0.32, 0.0],     // leading edge
    [0.08, 0.50],    // suction peak
    [-0.36, 0.30],   // upper mid
    [-0.68, 0.0],    // trailing edge
    [-0.32, -0.26],  // lower mid
    [0.08, -0.44],   // lower front
  ];
  const profile = far ? [0, 1, 3, 5].map((i) => allProfile[i]) : allProfile;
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
      const shade = pi >= P / 2 ? 0.94 : 1.0;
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
function buildTurbineRotorGeometry(far: boolean): THREE.BufferGeometry {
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
  parts.push(prepGeo(new THREE.LatheGeometry(far ? conePts.filter((_, i) => i !== 2 && i !== 5) : conePts, far ? 8 : 12).rotateX(Math.PI / 2), 0xf2f4ef));
  for (let b = 0; b < 3; b++) {
    const blade = buildSingleTurbineBlade((b * Math.PI * 2) / 3, far);
    parts.push(blade);
  }
  const g = safeMerge(parts);
  // Around the hub, so that it holds however far the rotor has turned
  g.boundingSphere!.radius += g.boundingSphere!.center.length();
  g.boundingSphere!.center.set(0, 0, 0);
  return g;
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
  // Only places count: variants 1 and 2 get their flat faces from the material
  base.deleteAttribute('normal');
  base.deleteAttribute('uv');
  const g = mergeVertices(base);
  base.dispose();

  const aspects: readonly [number, number, number][] = [
    [1.26, 0.82, 1.10], // 0: rounded Minho granite dome
    [1.04, 1.06, 0.94], // 1: angular fractured granite tor/crag
    [1.46, 0.68, 0.92], // 2: elongated layered hillside outcrop
  ];
  const seeds = [1.3, 4.7, 8.9];
  const [ax, ay, az] = aspects[variant];
  const seed = seeds[variant];

  const pos = g.attributes.position as THREE.BufferAttribute;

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
  }
  g.computeVertexNormals();
  return facetUv(g);
}

/** The picture is laid on each facet from the side it faces, so that it is stretched nowhere */
function facetUv(rounded: THREE.BufferGeometry) {
  const g = rounded.toNonIndexed();
  rounded.dispose();
  const pos = g.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  const [a, b, c, n] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    n.copy(b).sub(a).cross(c.sub(a));
    const [x, y, z] = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)];
    const [across, up] = y >= x && y >= z ? [0, 2] : x >= z ? [2, 1] : [0, 1];
    for (let k = i; k < i + 3; k++) uv.set([pos.getComponent(k, across), pos.getComponent(k, up)], k * 2);
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** Highest point of each variant, for a radius of 1 */
const BOULDER_TOP = [0.8, 1.0, 0.64];
/** Slabs laid crosswise, whose ends are the twelve sides of what a car can run into */
const SLABS = 6;
const SLAB = Math.tan(Math.PI / (2 * SLABS));

/** How far a rock scaled by (sx, sy, sz) reaches both ways along each slab, and half the width it takes there. Only what lies between two heights counts. */
function boulderSlabs(shape: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, sx: number, sy: number, sz: number, from: number, to: number) {
  const slabs = Array.from({ length: SLABS }, (_, k) => ({ angle: (k * Math.PI) / SLABS, back: 0, front: 0, half: 0 }));
  for (const slab of slabs) {
    const [cos, sin] = [Math.cos(slab.angle), Math.sin(slab.angle)];
    for (let i = 0; i < shape.count; i++) {
      const y = shape.getY(i) * sy;
      if (y < from || y > to) continue;
      const [x, z] = [shape.getX(i) * sx, shape.getZ(i) * sz];
      const along = x * sin + z * cos;
      if (Math.abs(x * cos - z * sin) > Math.abs(along) * SLAB * 1.3) continue;
      slab.front = Math.max(slab.front, along);
      slab.back = Math.min(slab.back, along);
    }
    slab.half = ((slab.front - slab.back) / 2) * SLAB;
  }
  return slabs;
}

// ---------------------------------------------------------------------------
// 3. Crisp Vintage 1980s WRC Canvas Textures (Gantries, Signs, Tape, Straw)
// ---------------------------------------------------------------------------

/** 1024×512 4-band atlas for the Rally de Portugal — Fafe gantry banners (Start, Salto, Confurco, Finish). */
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
      checkered = false,
    ) => {
      // Base weathered tarpaulin
      ctx.fillStyle = bg;
      ctx.fillRect(0, y, 1024, h);

      // Subtle vertical canvas weave lines
      ctx.fillStyle = 'rgba(0,0,0,0.045)';
      for (let x = 0; x < 1024; x += 8) ctx.fillRect(x, y, 2, h);

      if (checkered) {
        // Bold FIA chequered finish panels at both ends
        const sq = 16;
        for (let col = 0; col < 10; col++) {
          for (let row = 0; row < Math.ceil(h / sq); row++) {
            const dark = (col + row) % 2 === 0;
            ctx.fillStyle = dark ? '#141619' : '#f7f4ec';
            ctx.fillRect(col * sq, y + row * sq, sq, Math.min(sq, y + h - (y + row * sq)));
            ctx.fillRect(1024 - (col + 1) * sq, y + row * sq, sq, Math.min(sq, y + h - (y + row * sq)));
          }
        }
      } else {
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
      }

      // Classic top & bottom border bands + subtle vintage checkered corners
      ctx.fillStyle = accent;
      ctx.fillRect(0, y, 1024, 9);
      ctx.fillRect(0, y + h - 9, 1024, 9);

      if (!checkered) {
        for (let c = 0; c < 6; c++) {
          for (let r = 0; r < 2; r++) {
            ctx.fillStyle = (c + r) % 2 === 0 ? '#181a1c' : '#f4f0e4';
            ctx.fillRect(14 + c * 10, y + 12 + r * 10, 10, 10);
            ctx.fillRect(1010 - (c + 1) * 10, y + 12 + r * 10, 10, 10);
          }
        }
      }

      // Main crisp lettering
      lettering(ctx, title, '900 42px', textColor, 512, y + h * 0.43, undefined, 680);
      // Sub-bar
      ctx.fillStyle = stripeA;
      ctx.fillRect(210, y + h * 0.66, 604, 28);
      lettering(ctx, subtitle, '700 18px', '#faf6ec', 512, y + h * 0.66 + 15, undefined, 580);
    };

    // Band 0 (v = 3/4..1): START — Portuguese green, crimson, gold
    drawBand(
      0, 128,
      '#155b33', '#b32024', '#e0b228', '#e0b228', '#f7f3e8',
      'RALLY DE PORTUGAL · FAFE',
      'PARTIDA · CLASSIFICATIVA DE FAFE · 11.2 KM',
    );
    // Band 1 (v = 2/4..3/4): SALTO — 1980s cream/white, rally gold, royal blue, motorsport red
    drawBand(
      128, 128,
      '#f2eee2', '#1b4182', '#e4b41c', '#bc2224', '#17202b',
      'SALTO DA PEDRA SENTADA',
      'FAFE · RALLY DE PORTUGAL · WRC',
    );
    // Band 2 (v = 1/4..2/4): CONFURCO — classic crimson, green, gold
    drawBand(
      256, 128,
      '#a82124', '#155b33', '#e0b228', '#f3eee0', '#faf6eb',
      'FAFE — CONFURCO',
      'RALLY DE PORTUGAL · BANCADA DO CONFURCO',
    );
    // Band 3 (v = 0..1/4): FINISH — iconic FIA chequered finish gantry
    drawBand(
      384, 128,
      '#181b20', '#c42426', '#f0b820', '#f0b820', '#fbf8f0',
      'CHEGADA · FINISH',
      'FIM DE CLASSIFICATIVA · SS FAFE · WRC',
      true,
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

function makeStrawTexture(): THREE.Texture {
  const tex = safeDrawn(512, 512, paintStraw, 8);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** A box that stands in the ground, without the face at its foot */
function withoutUnderside(box: THREE.BoxGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  // Four corners to a face, the underside fourth
  const faces = [0, 1, 2, 4, 5];
  for (const key of ['position', 'normal', 'uv']) {
    const { array, itemSize } = box.attributes[key];
    g.setAttribute(key, new THREE.Float32BufferAttribute(faces.flatMap((f) => [...array.slice(f * 4 * itemSize, (f + 1) * 4 * itemSize)]), itemSize));
  }
  g.setIndex(faces.flatMap((_, i) => [0, 2, 1, 2, 3, 1].map((k) => i * 4 + k)));
  box.dispose();
  return g;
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

// ---------------------------------------------------------------------------
// Movable Barrier Tracking (Hay Bales & Stacked Rally Tyres)
// ---------------------------------------------------------------------------

/** Thin things are wider for the car than they look, so that they cannot slip between the points at which it feels what it touches, m */
const FELT = 0.12;
/** How suddenly a bale of straw has to gain or lose speed to burst, and to lose some straw, m/s */
const BURSTS = 8;
const SHEDS = 2.5;

interface MovableProp {
  place: Place;
  obstacle: Obstacle;
  halfH: number;
  /** A bale of straw: it bursts */
  bale: boolean;
  /** Its speed a moment ago */
  pace: THREE.Vector3;
  gone: boolean;
  /** Where it was last drawn */
  at: THREE.Vector3;
  turn: THREE.Quaternion;
}

interface Corners { of: MeshBuilder; first: number; count: number }

interface Sign {
  obstacle: Obstacle;
  yaw: number;
  /** Half its size with the board, once it flies */
  half: THREE.Vector3;
  posts: { home: THREE.Matrix4; place: Place }[];
  /** First of the 8 corners of its board */
  first: number;
  body?: Obstacle;
}

// ---------------------------------------------------------------------------
// Main RallyScenery Class
// ---------------------------------------------------------------------------

export class RallyScenery {
  readonly group = still(new THREE.Group());
  readonly lines?: PowerLines;
  /** Whether there are bales of straw that may burst */
  bales = false;
  /** Where gorse grows. The map plants it among its trees. */
  readonly gorse: { x: number; y: number; z: number; height: number }[] = [];
  /** What gives way to a car, and is put up by the map */
  readonly fixtures: Fixture[] = [];
  private cordon?: Cordon;
  private tents?: Tents;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  // Wind turbine animation state (flat zero-GC typed arrays)
  private rotors: Place[] = [];
  private rotorHubX = new Float32Array(0);
  private rotorHubY = new Float32Array(0);
  private rotorHubZ = new Float32Array(0);
  private rotorYaw = new Float32Array(0);
  private rotorScale = new Float32Array(0);
  private rotorOmega = new Float32Array(0);
  private rotorPhase = new Float32Array(0);

  // Movable soft barriers (hay bales & stacked tyres)
  private readonly movables: MovableProp[] = [];
  private readonly movedMeshes = new Set<THREE.InstancedMesh>();

  private readonly signs: Sign[] = [];
  private readonly ram: Ram = { at: new THREE.Vector3(), turn: new THREE.Quaternion(), v: new THREE.Vector3() };
  private boards?: THREE.BufferGeometry;
  private boardsHome?: { position: Float32Array; normal: Float32Array };

  // Zero-GC per-frame scratch math objects
  private readonly _mat = new THREE.Matrix4();
  private readonly _home = new THREE.Matrix4();
  private readonly _post = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _scale = new THREE.Vector3();
  private readonly _qYaw = new THREE.Quaternion();
  private readonly _qSpin = new THREE.Quaternion();
  private readonly _axisY = new THREE.Vector3(0, 1, 0);
  private readonly _axisZ = new THREE.Vector3(0, 0, 1);

  constructor(private readonly host: RallySceneryHost, data: FafeSceneryData = FAFE_SCENERY_DATA) {
    this.group.name = 'RallyScenery';
    this.buildTurbines(host, data);
    this.buildBoulders(host, data);
    this.buildGantries(host, data);
    this.buildSigns(host, data);
    this.buildTapeRuns(host, data);
    this.buildBarriers(host, data);
    this.buildStructures(host, data);
    this.lines = this.buildUtilityPoles(host, data);
    this.placeGorse(host, data);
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

  // ---- 1. Animated Parque Eólico de Fafe Wind Turbines ----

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

      // The tower, and the concrete it stands on: wider, but no higher than a bumper
      host.addObstacle?.(
        new Obstacle(
          { kind: 'cylinder', radius: 1.92 * scale, half: 12 },
          new THREE.Vector3(x, y + 12, z),
          { matter: 'metal' },
        ),
      );
      host.addObstacle?.(
        new Obstacle(
          { kind: 'cylinder', radius: 3.2 * scale, half: 1.5 * scale },
          new THREE.Vector3(x, y - 0.8 * scale, z),
        ),
      );
    }

    if (!placed.length) return;

    const metalPbr = brushedMetalPbr('aluminum');
    const turbineMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        normalMap: metalPbr.normalMap,
        normalScale: new THREE.Vector2(0.35, 0.35),
        roughnessMap: metalPbr.roughnessMap,
        roughness: 1.0,
        metalness: 0.22,
      }),
    );

    const n = placed.length;
    this.rotorHubX = new Float32Array(n);
    this.rotorHubY = new Float32Array(n);
    this.rotorHubZ = new Float32Array(n);
    this.rotorYaw = new Float32Array(n);
    this.rotorScale = new Float32Array(n);
    this.rotorOmega = new Float32Array(n);
    this.rotorPhase = new Float32Array(n);

    const towers: THREE.Matrix4[] = [];
    for (let i = 0; i < n; i++) {
      const t = placed[i];
      towers.push(this.pose(t.x, t.y, t.z, t.yaw, t.scale));

      const fwd = TURBINE_HUB_FORWARD * t.scale;
      this.rotorHubX[i] = t.x + Math.sin(t.yaw) * fwd;
      this.rotorHubY[i] = t.y + 58.2 * t.scale;
      this.rotorHubZ[i] = t.z + Math.cos(t.yaw) * fwd;
      this.rotorYaw[i] = t.yaw;
      this.rotorScale[i] = t.bladeScale;
      this.rotorOmega[i] = t.omega;
      this.rotorPhase[i] = t.phase;
    }

    const common = { material: turbineMat, side: 500, casts: true };
    scatter(this.group, {
      ...common,
      name: 'fafe-turbine-towers',
      looks: [{ geometry: this.trackGeo(buildTurbineTowerGeometry()), upTo: 600 }, { geometry: this.trackGeo(buildFarTowerGeometry()), upTo: Infinity }],
    }, towers);
    this.rotors = scatter(this.group, {
      ...common,
      name: 'fafe-turbine-rotors',
      looks: [{ geometry: this.trackGeo(buildTurbineRotorGeometry(false)), upTo: 600 }, { geometry: this.trackGeo(buildTurbineRotorGeometry(true)), upTo: Infinity }],
      receives: false,
    }, placed.map((_, i) => this.rotorPose(i, new THREE.Matrix4())));
  }

  /** Upright, turned by `yaw` */
  private pose(x: number, y: number, z: number, yaw: number, sx = 1, sy = sx, sz = sx): THREE.Matrix4 {
    return new THREE.Matrix4().compose(this._pos.set(x, y, z), this._qYaw.setFromAxisAngle(this._axisY, yaw), this._scale.set(sx, sy, sz));
  }

  private rotorPose(i: number, out: THREE.Matrix4): THREE.Matrix4 {
    this._qYaw.setFromAxisAngle(this._axisY, this.rotorYaw[i]);
    this._qSpin.setFromAxisAngle(this._axisZ, this.rotorPhase[i]);
    this._qYaw.multiply(this._qSpin);
    this._pos.set(this.rotorHubX[i], this.rotorHubY[i], this.rotorHubZ[i]);
    this._scale.setScalar(this.rotorScale[i]);
    return out.compose(this._pos, this._qYaw, this._scale);
  }

  // ---- 2. Iberian Granite Boulders & Pedra Sentada Outcrops ----

  private buildBoulders(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.boulders.length) return;
    const granitePalette = [
      0xc7c3ba, // warm silvery Iberian granite
      0xd0c49f, // golden lichen-dusted granite
      0xc7b597, // sun-warmed ochre granite
      0xa9a8a0, // cool shadow granite
      0xb4b59c, // mossy olive-grey granite
    ];

    const shapes = ([0, 1, 2] as const).map((v) => this.trackGeo(buildBoulderGeometry(v)));
    const buckets: { at: THREE.Matrix4[]; tints: number[] }[] = [0, 1, 2].map(() => ({ at: [], tints: [] }));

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
      const lift = y + h * 0.34 - sink;
      const [sy, sz] = [h * 0.72, r * (0.88 + ((i * 37) % 25) * 0.01)];
      buckets[v].at.push(this.pose(x, lift, z, yaw, r, sy, sz));
      buckets[v].tints.push(granitePalette[tintIdx % granitePalette.length]);

      const high = lift + sy * BOULDER_TOP[v] - y;
      if (high < 0.35) continue;
      // On a slope it shows further down on one side
      const deep = 1 + r;
      for (const { angle, back, front, half } of boulderSlabs(shapes[v].attributes.position, r, sy, sz, y - lift - 0.3, y - lift + 1.2)) {
        const mid = (back + front) / 2;
        if (front - back < 0.2) continue;
        host.addObstacle?.(
          new Obstacle(
            { kind: 'box', half: new THREE.Vector3(half, (high + deep) / 2, (front - back) / 2) },
            new THREE.Vector3(x + mid * Math.sin(yaw + angle), y + (high - deep) / 2, z + mid * Math.cos(yaw + angle)),
            { heading: yaw + angle },
          ),
        );
      }
    }

    if (!buckets.some((b) => b.at.length > 0)) return;

    const baseMap = this.trackTex(safeNoiseTexture([172, 166, 154], 32, 2.2, 1 / 2.2, 2.2));
    const granitePbr = graniteWallPbr();
    const granite = (flatShading: boolean) => this.trackMat(
      photo(
        new THREE.MeshStandardMaterial({
          map: baseMap,
          normalMap: granitePbr.normalMap,
          normalScale: new THREE.Vector2(0.75, 0.75),
          roughnessMap: granitePbr.roughnessMap,
          roughness: 1.0,
          metalness: 0.02,
          flatShading,
        }),
        'worn',
        { replace: true, loose: true, relief: 1.35 },
      ),
    );
    const [smooth, fractured] = [granite(false), granite(true)];

    for (const v of [0, 1, 2] as const) {
      const { at, tints } = buckets[v];
      if (!at.length) continue;
      scatter(this.group, {
        name: `fafe-boulders-${v}`,
        material: v ? fractured : smooth,
        looks: [{ geometry: shapes[v], upTo: Infinity }],
        side: 800,
        casts: true,
      }, at, tints);
    }
  }

  // ---- 3. Classic 1980s WRC Rally Stage Gantry Arches ----

  private buildGantries(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.gantries.length) return;
    const trusses: MeshBuilder[] = [];
    const lattices: MeshBuilder[] = [];
    const plinths = new MeshBuilder(true);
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

      const trussBuilder = new MeshBuilder(true);
      // Rungs and braces, too thin to be seen from afar
      const lattice = new MeshBuilder(true);
      trusses.push(trussBuilder);
      lattices.push(lattice);

      const deckMaxY = Math.max(gyC, gyL, gyR);
      const beamBotY = deckMaxY + minVerticalClear;
      const beamH = 1.38;
      const beamTopY = beamBotY + beamH;
      const footBotY = Math.min(gyL, gyR) - 2.4;

      const steelHex = 0x9aa0a4;
      const darkSteelHex = 0x5c6368;
      const concreteHex = 0xdcdad2;

      // Left & right open galvanized steel box truss columns + concrete ballast footings
      for (const side of [-1, 1] as const) {
        const sx = side * legOffset;
        const groundSide = side > 0 ? gyL : gyR;
        const colBase = groundSide - 0.1;
        const colH = beamTopY - colBase;

        // Sunk concrete plinth
        plinths.box(cx, 0, cz, cosY, sinY, sx, (footBotY + colBase + 0.45) * 0.5, 0, 0.96, (colBase + 0.45) - footBotY, 0.96, concreteHex, 0.5);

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
          lattice.box(cx, 0, cz, cosY, sinY, sx, y1, legHalf, legHalf * 2, 0.045, 0.045, darkSteelHex);
          lattice.box(cx, 0, cz, cosY, sinY, sx, y1, -legHalf, legHalf * 2, 0.045, 0.045, darkSteelHex);
          lattice.box(cx, 0, cz, cosY, sinY, sx - legHalf, y1, 0, 0.045, 0.045, legHalf * 2, darkSteelHex);
          lattice.box(cx, 0, cz, cosY, sinY, sx + legHalf, y1, 0, 0.045, 0.045, legHalf * 2, darkSteelHex);
          const flip = b % 2 === 0 ? 1 : -1;
          lattice.strut(cx, 0, cz, cosY, sinY, sx - flip * legHalf, y0, -legHalf, sx + flip * legHalf, y1, -legHalf, 0.04, steelHex);
          lattice.strut(cx, 0, cz, cosY, sinY, sx + flip * legHalf, y0, legHalf, sx - flip * legHalf, y1, legHalf, 0.04, steelHex);
          lattice.strut(cx, 0, cz, cosY, sinY, sx + side * legHalf, y0, -flip * legHalf, sx + side * legHalf, y1, flip * legHalf, 0.04, steelHex);
        }

        // Classic 1980s painted vertical leg sponsor boards (facing traffic)
        const boardCol = bannerKind === 1 ? 0xe0b21e : bannerKind === 3 ? 0x181b20 : side < 0 ? 0x165c34 : 0xb52124;
        trussBuilder.box(cx, 0, cz, cosY, sinY, sx, groundSide + 2.35, -legHalf - 0.05, 0.56, 2.2, 0.05, boardCol);
        trussBuilder.box(cx, 0, cz, cosY, sinY, sx, groundSide + 2.35, legHalf + 0.05, 0.56, 2.2, 0.05, boardCol);

        // Register solid obstacle ONLY on the two off-road gantry legs!
        const legWorldX = side > 0 ? lx : rx;
        const legWorldZ = side > 0 ? lz : rz;
        host.addObstacle?.(
          new Obstacle(
            { kind: 'box', half: new THREE.Vector3(legHalf + 0.04, colH / 2, legHalf + 0.04) },
            new THREE.Vector3(legWorldX, colBase + colH / 2, legWorldZ),
            { heading, matter: 'metal' },
          ),
        );
        // The plinth is wider than the column, but low
        host.addObstacle?.(
          new Obstacle(
            { kind: 'box', half: new THREE.Vector3(0.48, 0.6, 0.48) },
            new THREE.Vector3(legWorldX, colBase - 0.15, legWorldZ),
            { heading },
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
        lattice.strut(cx, 0, cz, cosY, sinY, x0, up ? beamBotY : beamTopY, -legHalf, x1, up ? beamTopY : beamBotY, -legHalf, 0.045, darkSteelHex);
        lattice.strut(cx, 0, cz, cosY, sinY, x0, up ? beamBotY : beamTopY, legHalf, x1, up ? beamTopY : beamBotY, legHalf, 0.045, darkSteelHex);
        lattice.box(cx, 0, cz, cosY, sinY, x0, beamTopY, 0, 0.045, 0.045, legHalf * 2, darkSteelHex);
      }

      // Vintage 1980s daylight pennant bunting row atop the gantry
      const flagColors = [0x155b33, 0xb82224, 0xe0b228, 0xf2eee2];
      const numFlags = 14;
      for (let f = 0; f < numFlags; f++) {
        const fx = -legOffset + 0.6 + ((legOffset * 2 - 1.2) * (f + 0.5)) / numFlags;
        trussBuilder.box(cx, 0, cz, cosY, sinY, fx, beamTopY + 0.24, 0, 0.36, 0.34, 0.03, flagColors[f % flagColors.length]);
      }

      // Double-sided high-contrast canvas banner mounted on front (-Z) & rear (+Z) of overhead truss
      // 4 bands: 0=START [3/4..1], 1=SALTO [2/4..3/4], 2=CONFURCO [1/4..2/4], 3=FINISH [0..1/4]
      const bandIdx = bannerKind >= 0 && bannerKind <= 3 ? bannerKind : 0;
      const v1 = 1 - bandIdx / 4;
      const v0 = 1 - (bandIdx + 1) / 4;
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

    if (trusses.length) {
      const steelPbr = armcoMetalPbr();
      const trussMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          normalMap: steelPbr.normalMap,
          normalScale: new THREE.Vector2(0.7, 0.7),
          roughnessMap: steelPbr.roughnessMap,
          roughness: 0.9,
          metalnessMap: steelPbr.metalnessMap,
          metalness: 0.78,
        }),
      );
      this.addStatic('fafe-gantry-trusses', trusses.map((b) => b.build()), trussMat);
      this.addStatic('fafe-gantry-lattice', lattices.map((b) => b.build()), trussMat, { upTo: 450 });
    }

    if (!plinths.empty) {
      const concretePbr = concreteBarrierPbr();
      const plinthMat = this.trackMat(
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
      this.addStatic('fafe-gantry-plinths', [plinths.build()], plinthMat);
    }

    if (!bannerBuilder.empty) {
      const bannerTex = this.trackTex(makeGantryBannerTexture());
      const bannerGeo = bannerBuilder.build();
      const bannerMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          map: bannerTex,
          roughness: 0.72,
          metalness: 0.02,
        }),
      );
      this.addStatic('fafe-gantry-banners', [bannerGeo], bannerMat);
    }
  }

  /** Meshes that stay where they are, in world coordinates */
  private addStatic(name: string, geometries: THREE.BufferGeometry[], material: THREE.Material, { upTo = Infinity, casts = true } = {}): THREE.Mesh[] {
    return geometries.map((g) => {
      const mesh = new THREE.Mesh(this.trackGeo(g), material);
      mesh.name = name;
      mesh.castShadow = casts;
      mesh.receiveShadow = true;
      this.group.add(byDistance([{ mesh, upTo }]));
      return mesh;
    });
  }

  // ---- 4. FIA Corner Warning Chevrons & Classic Rally Signs ----

  private buildSigns(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.signs.length) return;
    const boardBuilder = new MeshBuilder(false);
    const posts: THREE.Matrix4[] = [];
    const setPost = (x: number, y: number, z: number, yaw: number, high: number) => posts.push(this.pose(x, y, z, yaw, 1, high + 0.5, 1));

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

      const firstPost = posts.length;
      // Post(s): wide chevrons get twin timber stakes, square signs get single central stake
      if (isChevron) {
        for (const px of [-w * 0.34, w * 0.34]) {
          setPost(x + px * cosY, y, z - px * sinY, yaw, postH + 0.15);
        }
      } else {
        setPost(x, y, z, yaw, postH + 0.2);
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

      // Light, and only stuck in the ground: a car snaps it off and it goes flying
      const high = (postH + h * 0.5) / 2;
      const obstacle = new Obstacle(
        { kind: 'box', half: new THREE.Vector3(Math.max(FELT, isChevron ? w * 0.34 + 0.05 : 0), high, FELT) },
        new THREE.Vector3(x, y + high, z),
        { heading: yaw, breakForce: 9000, matter: 'wood' },
      );
      host.addObstacle?.(obstacle);
      this.signs.push({ obstacle, yaw, half: new THREE.Vector3(hw, high, 0.06), posts: posts.slice(firstPost).map((home) => ({ home, place: undefined! })), first: this.signs.length * 8 });
    }

    if (posts.length) {
      // Nobody sees the end in the ground
      const postGeo = this.trackGeo(withoutUnderside(new THREE.BoxGeometry(0.085, 1.0, 0.085)).translate(0, 0.22, 0));
      const woodTex = this.trackTex(safeNoiseTexture([126, 108, 86], 24, 1.5, 1, 1));
      const woodPbr = woodPlankPbr();
      const postMat = this.trackMat(
        photo(
          new THREE.MeshStandardMaterial({
            map: woodTex,
            normalMap: woodPbr.normalMap,
            normalScale: new THREE.Vector2(0.85, 0.85),
            roughnessMap: woodPbr.roughnessMap,
            roughness: 1.0,
            metalness: 0.02,
          }),
          'planks',
          { replace: true },
        ),
      );
      const places = scatter(this.group, { name: 'fafe-sign-posts', material: postMat, looks: [{ geometry: postGeo, upTo: 500 }], side: 450, casts: false }, posts);
      let next = 0;
      for (const sign of this.signs) for (const post of sign.posts) post.place = places[next++];
    }

    if (!boardBuilder.empty) {
      const metalPbr = brushedMetalPbr('aluminum');
      const atlas = this.trackTex(makeSignAtlasTexture());
      const geo = boardBuilder.build();
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          map: atlas,
          normalMap: metalPbr.normalMap,
          normalScale: new THREE.Vector2(0.28, 0.28),
          roughnessMap: metalPbr.roughnessMap,
          roughness: 1.0,
          metalness: 0.28,
        }),
      );
      mat.userData.retro = 2;
      const [mesh] = this.addStatic('fafe-rally-signs', [geo], mat, { casts: false });
      this.boards = mesh.geometry;
      const { position, normal } = geo.attributes;
      this.boardsHome = { position: position.array.slice() as Float32Array, normal: normal.array.slice() as Float32Array };
    }
  }

  // ---- 5. Spectator Safety Tape & Timber Stakes ----

  private buildTapeRuns(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.tapeRuns.length) return;
    const stakes: [number, number, number][] = [];
    const tape: Run[] = [];
    const maxSpan = 3.6;

    for (let ri = 0; ri < data.tapeRuns.length; ri++) {
      const run = data.tapeRuns[ri];
      const pts = run.points;
      if (pts.length < 4) continue;

      // Side-track closure tape (`cross: true`): two off-road stakes flanking a non-stage fork
      // with breakable fluttering ribbon stretched cleanly between them (never solid).
      if (run.cross && pts.length >= 4) {
        const ax = pts[0], az = pts[1], bx = pts[2], bz = pts[3];
        if (isClearOfRoad(host, ax, az, 1.55) && isClearOfRoad(host, bx, bz, 1.55)) {
          const ay = host.groundAt(ax, az);
          const by = host.groundAt(bx, bz);
          const dist = Math.hypot(bx - ax, bz - az);
          if (Number.isFinite(ay) && Number.isFinite(by) && dist >= 1.5 && dist <= 13) {
            const v0 = run.color === 0 ? 0.54 : 0.04;
            const v1 = run.color === 0 ? 0.96 : 0.46;
            const i0 = stakes.length;
            stakes.push([ax, ay, az], [bx, by, bz]);
            tape.push({ a: i0, b: i0 + 1, u0: 0, v0, u1: dist / 0.55, v1 });
          }
        }
        continue;
      }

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
      let u = 0;

      for (let ni = 0; ni < nodes.length; ni++) {
        const cur = nodes[ni];
        if (cur) stakes.push(cur);
        const prev = ni ? nodes[ni - 1] : null;
        if (!cur || !prev) continue;
        const dist = Math.hypot(cur[0] - prev[0], cur[2] - prev[2]);
        if (dist < 0.2 || dist > 7.5) continue;
        // Never string tape across a road carriageway
        if (!isClearOfRoad(host, (prev[0] + cur[0]) * 0.5, (prev[2] + cur[2]) * 0.5, 1.4)) continue;
        tape.push({ a: stakes.length - 2, b: stakes.length - 1, u0: u, v0, u1: (u += dist / 0.55), v1 });
      }
    }
    if (!stakes.length) return;
    const woodPbr = woodPlankPbr();
    const wood = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xb8a084,
        map: woodPbr.map,
        normalMap: woodPbr.normalMap,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughnessMap: woodPbr.roughnessMap,
        roughness: 1.0,
        metalness: 0.02,
      }),
    );
    const ribbon = this.trackMat(new THREE.MeshStandardMaterial({ map: this.trackTex(makeSafetyTapeTexture()), roughness: 0.62, metalness: 0.02, side: THREE.DoubleSide }));
    this.cordon = new Cordon(this.group, stakes, tape, wood, ribbon, host, COST[chosenQuality()].stakes);
  }

  // ---- 6. Protective Hay Bales & Stacked Rally Tyre Barriers ----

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
      const hayTints = [0xffffff, 0xf2e6c8, 0xe8d9b2, 0xf7edd5];
      const places = scatter(this.group, { name: 'fafe-hay-bales', material: hayMat, looks: [{ geometry: hayGeo, upTo: 900 }], side: 450, casts: true },
        hays.map(([x, y, z, yaw]) => this.pose(x, y, z, yaw)), hays.map((_, i) => hayTints[i % hayTints.length]));
      this.movable(host, hays, places, { kind: 'box', half: new THREE.Vector3(0.68, 0.36, 0.43) }, 0.36, 100, 70, true);
      this.bales = true;
    }

    if (tyres.length) {
      const tarmacPbr = asphaltTrackPbr();
      const tyreGeo = this.trackGeo(buildTyreStackGeometry());
      const tyreMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          normalMap: tarmacPbr.normalMap,
          normalScale: new THREE.Vector2(0.45, 0.45),
          roughnessMap: tarmacPbr.roughnessMap,
          roughness: 1.0,
          metalness: 0.04,
        }),
      );
      const places = scatter(this.group, { name: 'fafe-tyre-barriers', material: tyreMat, looks: [{ geometry: tyreGeo, upTo: 900 }], side: 450, casts: true },
        tyres.map(([x, y, z, yaw]) => this.pose(x, y, z, yaw)), tyres.map(([, , , , whiteCap]) => (whiteCap ? 0xdcdad2 : 0xffffff)));
      this.movable(host, tyres, places, { kind: 'cylinder', radius: 0.36, half: 0.42 }, 0.42, 46, 34);
    }
  }

  /** Things that stand loose on the ground: the car pushes them about */
  private movable(host: RallySceneryHost, at: readonly (readonly [number, number, number, number, ...unknown[]])[], places: Place[], shape: Shape, halfH: number, mass: number, heft: number, bale = false): void {
    if (!host.addObstacle) return;
    at.forEach(([x, y, z, heading], i) => {
      const obstacle = new Obstacle(shape, new THREE.Vector3(x, y + halfH, z), { heading, mass, matter: 'soft' });
      obstacle.heft = heft;
      host.addObstacle!(obstacle);
      this.movables.push({ place: places[i], obstacle, halfH, bale, pace: new THREE.Vector3(), gone: false, at: obstacle.position.clone(), turn: obstacle.rotation.clone() });
    });
  }

  // ---- 7. Spectator Terraces (Bancada do Confurco & Salto), Marshal Huts & Tents ----

  private buildStructures(host: RallySceneryHost, data: FafeSceneryData): void {
    if (!data.structures.length) return;
    const timbers = new Patches(400, true);
    const canopies = new Patches(400, true);
    const huts: { planks: THREE.BufferGeometry; board: THREE.BufferGeometry; home: THREE.Matrix4; half: THREE.Vector3; mass: number; obstacle: Obstacle }[] = [];
    const tents: { poles: Obstacle[]; table: Obstacle; floor: number; cloth: Corners; boards: Corners }[] = [];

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
      const timber = timbers.at(x, z);
      const canopy = canopies.at(x, z);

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
            // Down to where its piers meet a falling slope
            { kind: 'box', half: new THREE.Vector3(width * 0.5, 1.4 * sc + 1.5, tiers * tierD * 0.5 + 0.1) },
            new THREE.Vector3(x, y + 1.4 * sc - 1.5, z),
            { heading: yaw, matter: 'wood' },
          ),
        );
      } else if (kind === 1) {
        // Wooden marshal timing hut + classic stage timing board
        const w = 2.6 * sc, d = 2.0 * sc, h = 2.35 * sc;
        const wood = 0x8c7050;
        const darkWood = 0x614c35;
        const roof = 0x5c4b3c;

        // The platform, sunk into the slope, stays; the hut on it is only nailed together
        timber.box(x, y, z, cosY, sinY, 0, -0.55, 0, w, 1.3, d, darkWood, 0.5);
        const [planks, board] = [new MeshBuilder(true), new MeshBuilder(true)];
        // 4 corner posts
        for (const sx of [-w * 0.46, w * 0.46]) {
          for (const sz of [-d * 0.46, d * 0.46]) {
            planks.box(0, 0, 0, 1, 0, sx, h * 0.5, sz, 0.12 * sc, h, 0.12 * sc, darkWood);
          }
        }
        // Back wall, side walls, front half-height timing counter
        planks.box(0, 0, 0, 1, 0, 0, h * 0.5, -d * 0.46, w, h, 0.1, wood, 0.5);
        planks.box(0, 0, 0, 1, 0, -w * 0.46, h * 0.5, 0, 0.1, h, d, wood, 0.5);
        planks.box(0, 0, 0, 1, 0, w * 0.46, h * 0.5, 0, 0.1, h, d, wood, 0.5);
        planks.box(0, 0, 0, 1, 0, 0, 0.55 * sc, d * 0.46, w, 1.0 * sc, 0.12, wood, 0.5);
        planks.box(0, 0, 0, 1, 0, 0, 1.08 * sc, d * 0.5, w * 1.04, 0.08, 0.36 * sc, darkWood, 0.5);
        // Overhanging pitched timber roof
        planks.box(0, 0, 0, 1, 0, 0, h + 0.12 * sc, 0.08 * sc, w * 1.18, 0.14 * sc, d * 1.24, roof, 0.5);
        // Vintage green/gold marshal timing board above front opening
        board.box(0, 0, 0, 1, 0, 0, h - 0.18 * sc, d * 0.52, w * 0.92, 0.42 * sc, 0.06, 0x155b33);

        huts.push({
          planks: planks.build(), board: board.build(), home: standing(x, y, z, yaw),
          half: new THREE.Vector3(w / 2, h / 2, d / 2), mass: 420 * sc ** 3,
          obstacle: new Obstacle(
            { kind: 'box', half: new THREE.Vector3(w * 0.5, h * 0.5, d * 0.5) },
            new THREE.Vector3(x, y + h * 0.5, z),
            { heading: yaw, breakForce: 45000, matter: 'wood' },
          ),
        });
      } else {
        // Classic WRC marshal / service canvas tent (kind 2 = red/white, kind 3 = yellow/blue)
        const s = 3.6 * sc;
        const hs = s * 0.5;
        const eaveY = 2.25 * sc;
        const peakY = 3.25 * sc;
        const colA = kind === 2 ? 0xbd2224 : 0xe0b21e;
        const colB = kind === 2 ? 0xf2eee4 : 0x1e4484;
        const poleCol = 0xc8ccce;

        // 4 slender steel tent poles sunk -1.2 m into slope: the whole frame goes over with the first of them
        const canopyFrom = canopy.corners, timberFrom = timber.corners;
        const poles: Obstacle[] = [];
        for (const px of [-hs + 0.08, hs - 0.08]) {
          for (const pz of [-hs + 0.08, hs - 0.08]) {
            canopy.box(x, y, z, cosY, sinY, px, (eaveY - 1.2) * 0.5, pz, 0.06, eaveY + 1.2, 0.06, poleCol);
            const pole = new Obstacle(
              { kind: 'box', half: new THREE.Vector3(FELT, (eaveY + 1.2) / 2, FELT) },
              new THREE.Vector3(x + px * cosY + pz * sinY, y + (eaveY - 1.2) / 2, z - px * sinY + pz * cosY),
              { heading: yaw, breakForce: 8000, matter: 'metal' },
            );
            host.addObstacle?.(pole);
            poles.push(pole);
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
        const table = new Obstacle(
          { kind: 'box', half: new THREE.Vector3(0.75 * sc, 0.41, 0.36 * sc) },
          new THREE.Vector3(x - 0.35 * sc * sinY, y + 0.41, z - 0.35 * sc * cosY),
          { heading: yaw, breakForce: 9000, matter: 'wood' },
        );
        host.addObstacle?.(table);
        tents.push({ poles, table, floor: y, cloth: { of: canopy, first: canopyFrom, count: canopy.corners - canopyFrom }, boards: { of: timber, first: timberFrom, count: timber.corners - timberFrom } });
      }
    }

    const wood = timbers.build(), cloth = canopies.build();
    if (wood.length) {
      const tex = this.trackTex(safeNoiseTexture([154, 132, 102], 24, 1.6, 1 / 1.4, 1.4));
      const woodPbr = woodPlankPbr();
      const metalPbr = brushedMetalPbr('aluminum');
      const mat = this.trackMat(
        photo(
          new THREE.MeshStandardMaterial({
            map: tex,
            normalMap: woodPbr.normalMap,
            normalScale: new THREE.Vector2(0.9, 0.9),
            roughnessMap: woodPbr.roughnessMap,
            roughness: 1.0,
            vertexColors: true,
            metalness: 0.02,
          }),
          'planks',
          { replace: true, loose: true, relief: 1.0 },
        ),
      );
      this.addStatic('fafe-spectator-timber', wood, mat);
      const paint = new THREE.MeshStandardMaterial({
        vertexColors: true,
        normalMap: metalPbr.normalMap,
        normalScale: new THREE.Vector2(0.3, 0.3),
        roughnessMap: metalPbr.roughnessMap,
        roughness: 1.0,
        metalness: 0.18,
      });
      for (const { planks, board, home, half, mass, obstacle } of huts) {
        this.fixtures.push({ levels: [{ upTo: 1200, pieces: [{ geometry: planks, material: mat, casts: true }, { geometry: board, material: paint, casts: true }] }], homes: [home], obstacles: [obstacle], loose: { half, mass } });
      }
    }

    if (cloth.length) {
      const mat = this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.86,
          metalness: 0.04,
          side: THREE.DoubleSide,
        }),
      );
      this.addStatic('fafe-rally-canopies', cloth, mat);
      const part = ({ of, first, count }: Corners, patches: Patches, built: THREE.BufferGeometry[]) => ({ geometry: built[patches.indexOf(of)], first, count });
      this.tents = new Tents(tents.map((t) => ({ ...t, cloth: part(t.cloth, canopies, cloth), boards: part(t.boards, timbers, wood) })), host);
    }
  }

  // ---- 8. Northern Portugal Rural Timber Utility Poles & Cables ----

  private buildUtilityPoles(host: RallySceneryHost, data: FafeSceneryData): PowerLines | undefined {
    const { obstacles, addObstacle } = host;
    if (!data.poleLines.length || !obstacles || !addObstacle) return undefined;
    const lines: Pole[][] = [];
    for (const line of data.poleLines) {
      let run: Pole[] = [];
      const count = line.length >> 1;
      for (let i = 0; i < count; i++) {
        const [x0, z0] = [line[i * 2], line[i * 2 + 1]];
        const spot = findSafeSpot(host, x0, z0, 0.75, 2.5);
        const y = spot ? host.groundAt(spot[0], spot[1]) : NaN;
        if (!spot || !Number.isFinite(y)) {
          // A gap in the line: the cables start over behind it
          if (run.length) lines.push(run);
          run = [];
          continue;
        }
        const before = run[run.length - 1];
        if (before) {
          const span = Math.hypot(spot[0] - before.x, spot[1] - before.z);
          if (span < 2 || span > 75) {
            lines.push(run);
            run = [];
          }
        }
        // The crossarm stands across the line
        const [a, b] = i + 1 < count ? [i, i + 1] : [Math.max(0, i - 1), i];
        run.push({ x: spot[0], y, z: spot[1], yaw: Math.atan2(line[b * 2] - line[a * 2], line[b * 2 + 1] - line[a * 2 + 1]) });
      }
      if (run.length) lines.push(run);
    }
    if (!lines.length) return undefined;
    const woodPbr = woodPlankPbr();
    const power = new PowerLines(lines, {
      geometry: this.trackGeo(buildUtilityPoleGeometry()),
      material: this.trackMat(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          normalMap: woodPbr.normalMap,
          normalScale: new THREE.Vector2(0.85, 0.85),
          roughnessMap: woodPbr.roughnessMap,
          roughness: 1.0,
          metalness: 0.06,
        }),
      ),
      radius: 0.145,
      height: 8.2,
      arms: [[-0.66, 7.95, 0.09], [0, 7.95, 0.09], [0.66, 7.95, 0.09]],
      sag: (span) => Math.min(1.15, (span * span) / 1350),
      cable: { color: 0x323538, opacity: 0.34 },
      names: ['fafe-utility-poles', 'fafe-utility-wires'],
      casts: false,
      seen: 900,
    }, obstacles, host.groundAt, addObstacle);
    this.group.add(power.group);
    return power;
  }

  // ---- 9. Iberian Gorse & Mountain Heather Scrub Cushions (grown and drawn by the same code as every other shrub) ----

  private placeGorse(host: RallySceneryHost, data: FafeSceneryData): void {
    for (const [x, z, radius, height] of data.scrub) {
      if (!isClearOfRoad(host, x, z, Math.max(0.8, radius * 0.7))) continue;
      const y = host.groundAt(x, z);
      if (Number.isFinite(y)) this.gorse.push({ x, y, z, height: Math.max(0.6, height, radius) });
    }
  }

  // ---- Per-frame Zero-GC Animation & Movable Barrier Sync ----

  /** @param at where the car is, how it is turned and how fast it goes */
  update(dt: number, at?: THREE.Vector3, turn?: THREE.Quaternion, v?: THREE.Vector3): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const stepDt = dt > 0.25 ? 0.25 : dt;

    // Smoothly rotate all Parque Eólico wind turbine rotors
    const twoPi = Math.PI * 2;
    for (let i = 0; i < this.rotors.length; i++) {
      this.rotorPhase[i] = (this.rotorPhase[i] + this.rotorOmega[i] * stepDt) % twoPi;
      const { mesh, index } = this.rotors[i];
      // Only two of its axes turn, where it stands and how large it is stay as they were
      const m = mesh.instanceMatrix.array, o = index * 16, size = this.rotorScale[i], yaw = this.rotorYaw[i];
      const c = Math.cos(this.rotorPhase[i]) * size, s = Math.sin(this.rotorPhase[i]) * size, cy = Math.cos(yaw), sy = Math.sin(yaw);
      m[o] = cy * c; m[o + 1] = s; m[o + 2] = -sy * c;
      m[o + 4] = -cy * s; m[o + 5] = c; m[o + 6] = sy * s;
      // Uploaded only when it is drawn
      mesh.instanceMatrix.needsUpdate = true;
    }

    for (const sign of this.signs) {
      if (sign.obstacle.broken && !sign.body) this.knockOff(sign);
      if (sign.body?.awake) this.carry(sign, this._mat.compose(sign.body.position, sign.body.rotation, this._scale.set(1, 1, 1)));
    }
    if (at && turn && v) Object.assign(this.ram, { at, turn, v });
    this.cordon?.update(stepDt, at && this.ram);
    this.tents?.update(stepDt);
    this.syncMovables(stepDt);
  }

  /** Put everything that was knocked about back, once the obstacles themselves are */
  reset(): void {
    for (const sign of this.signs) {
      if (!sign.body) continue;
      sign.body = undefined;
      this.carry(sign);
    }
    this.cordon?.reset();
    this.tents?.reset();
    for (const m of this.movables) {
      m.pace.set(0, 0, 0);
      if (!m.gone) continue;
      m.gone = false;
      m.at.set(NaN, 0, 0);
    }
    this.syncMovables();
  }

  /** Draw hay bales and tyre stacks where they are now (zero work when untouched) */
  private syncMovables(dt = 0): void {
    for (let i = 0; i < this.movables.length; i++) {
      const m = this.movables[i];
      if (m.gone) continue;
      const { place, obstacle: o, halfH, at, turn } = m;
      if (m.bale && dt > 0 && (o.awake || m.pace.x || m.pace.z)) {
        // What counts is how suddenly its speed changes, whoever is to blame
        const jerk = m.pace.distanceTo(o.velocity);
        if (jerk > BURSTS && this.host.events) {
          this.burst(m, jerk);
          continue;
        }
        if (jerk > SHEDS && m.obstacle.jolt > 0) this.host.events?.push({ kind: 'straw', at: o.position.clone(), v: o.velocity.clone(), size: Math.min(0.45, jerk / 18) });
        o.jolt = 0;
        if (o.awake) m.pace.lerp(o.velocity, 1 - Math.exp(-dt / 0.12));
        else m.pace.set(0, 0, 0);
      }
      if (at.equals(o.position) && turn.equals(o.rotation)) continue;
      at.copy(o.position);
      turn.copy(o.rotation);
      this._pos.set(0, -halfH, 0).applyQuaternion(turn).add(at);
      place.mesh.setMatrixAt(place.index, this._mat.compose(this._pos, turn, this._scale.set(1, 1, 1)));
      this.movedMeshes.add(place.mesh);
    }
    this.redraw();
  }

  /** Its strings snap, and nothing is left but loose straw */
  private burst(m: MovableProp, jerk: number): void {
    const { obstacle: o, place } = m;
    m.gone = true;
    this.host.events!.push({ kind: 'straw', at: o.position.clone(), v: o.velocity.clone(), size: Math.min(1, 0.5 + (jerk - BURSTS) / 24) });
    o.broken = o.velocity.clone();
    o.awake = false;
    place.mesh.setMatrixAt(place.index, this._mat.makeScale(0, 0, 0).setPosition(o.position));
    this.movedMeshes.add(place.mesh);
  }

  /** What has moved must also be found in its new place */
  private redraw(): void {
    if (!this.movedMeshes.size) return;
    for (const mesh of this.movedMeshes) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
    this.movedMeshes.clear();
  }

  /** From now on it tumbles about, and the car and other things feel it */
  private knockOff(sign: Sign): void {
    const { obstacles } = this.host;
    if (!obstacles) return;
    const { obstacle: o, yaw, half } = sign;
    sign.body = loosened(o.position, yaw, half, 16, o.broken!, o.matter);
    obstacles.add(sign.body);
    this.host.events?.push({ kind: 'wood', at: o.position, v: o.broken!, size: 0.35 });
  }

  /** Draw a sign with its middle at `to`, or back in the ground */
  private carry(sign: Sign, to?: THREE.Matrix4): void {
    const { obstacle: o, yaw, posts, first } = sign;
    const out = this._home.compose(o.position, this._qYaw.setFromAxisAngle(this._axisY, yaw), this._scale.set(1, 1, 1)).invert();
    if (to) out.premultiply(to);
    else out.identity();
    for (const { home, place } of posts) {
      this._post.copy(home);
      if (to) {
        // Snapped at the ground: what was below it stays there
        this._post.scale(this._scale.set(1, 0.72, 1));
        this._post.elements[13] += 0.28 * this._post.elements[5];
      }
      place.mesh.setMatrixAt(place.index, this._post.premultiply(out));
      this.movedMeshes.add(place.mesh);
    }
    this.redraw();
    if (!this.boards || !this.boardsHome) return;
    const { position, normal } = this.boards.attributes;
    for (let i = first; i < first + 8; i++) {
      this._pos.fromArray(this.boardsHome.position, i * 3).applyMatrix4(out).toArray(position.array, i * 3);
      this._pos.fromArray(this.boardsHome.normal, i * 3).transformDirection(out).toArray(normal.array, i * 3);
    }
    position.needsUpdate = normal.needsUpdate = true;
    this.boards.computeBoundingSphere();
  }

  /** Cleanly release all GPU geometries, materials, and textures owned by this scenery layer. */
  dispose(): void {
    for (let i = 0; i < this.geometries.length; i++) this.geometries[i].dispose();
    for (let i = 0; i < this.materials.length; i++) this.materials[i].dispose();
    for (let i = 0; i < this.textures.length; i++) this.textures[i].dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
    this.cordon?.dispose();
    this.movables.length = 0;
    this.signs.length = 0;
    this.rotors.length = 0;
    this.boards = undefined;
    // Where the instances stand is theirs, not their geometry's
    this.group.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose(); });
    this.group.clear();
  }
}
