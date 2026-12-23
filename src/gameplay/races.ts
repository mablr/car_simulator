import * as THREE from 'three';
import { createGroundSample, type Ground } from '../physics/ground';
import type { Vehicle } from '../physics/vehicle';

export interface RaceGate {
  readonly x: number;
  readonly z: number;
  /** Direction through the gate, rad (0 = +Z, atan2(dx, dz)) */
  readonly heading: number;
  /** Trigger radius in metres (defaults to 10.5) */
  readonly radius?: number;
  /** Visual gate pylon span width in metres (defaults to 9.2) */
  readonly width?: number;
}

export interface RaceRoute {
  readonly id: string;
  readonly mapId: string;
  readonly name: string;
  readonly subtitle: string;
  readonly start: { readonly x: number; readonly z: number; readonly heading: number };
  readonly gates: readonly RaceGate[];
  readonly distanceM: number;
}

export interface RaceState {
  active: boolean;
  routeId: string | null;
  routeName: string;
  gateIndex: number;
  gateCount: number;
  elapsed: number;
  bestTime: number | null;
  finished: boolean;
  isNewRecord: boolean;
  justPassedGate: boolean;
  justFinished: boolean;
  nextGateX: number;
  nextGateZ: number;
  nextGateHeading: number;
  previewGateX: number;
  previewGateZ: number;
  hasPreviewGate: boolean;
  distanceToGate: number;
}

export interface MinimapGateMarker {
  x: number;
  z: number;
  active: boolean;
  index: number;
}

const BEST_TIME_PREFIX = 'cyber2077_race_best_v1_';
const DEFAULT_GATE_RADIUS = 10.5;
const TWO_PI = Math.PI * 2;

function readBestTime(routeId: string): number | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(BEST_TIME_PREFIX + routeId);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function writeBestTime(routeId: string, seconds: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(BEST_TIME_PREFIX + routeId, seconds.toFixed(3));
  } catch {
    // Ignore storage errors
  }
}

function routeLength(start: { x: number; z: number }, gates: readonly RaceGate[]): number {
  let total = 0;
  let px = start.x;
  let pz = start.z;
  for (let i = 0; i < gates.length; i++) {
    total += Math.hypot(gates[i].x - px, gates[i].z - pz);
    px = gates[i].x;
    pz = gates[i].z;
  }
  return Math.round(total);
}

/** Road-verified Cyberpunk 2077 street race routes per map */
const RAW_ROUTES: Omit<RaceRoute, 'distanceM'>[] = [
  {
    id: 'copacabana-neon-run',
    mapId: 'copacabana',
    name: 'COPACABANA NEON RUN',
    subtitle: 'Beachfront & Neon Avenue Circuit · 12 Gates',
    start: { x: -227.8, z: -146.9, heading: -0.958 },
    gates: [
      { x: -318.1, z: -84.0, heading: -0.984, radius: 11.0, width: 9.2 },
      { x: -494.6, z: 29.7, heading: -1.019, radius: 11.0, width: 9.2 },
      { x: -684.4, z: 141.0, heading: -1.046, radius: 11.0, width: 9.2 },
      { x: -861.1, z: 234.5, heading: -1.104, radius: 11.0, width: 9.2 },
      { x: -887.0, z: 403.0, heading: 0.43, radius: 10.5, width: 7.4 },
      { x: -807.0, z: 575.1, heading: 0.43, radius: 11.0, width: 9.6 },
      { x: -701.3, z: 601.7, heading: 2.162, radius: 11.5, width: 10.8 },
      { x: -481.2, z: 445.6, heading: 2.19, radius: 11.5, width: 10.8 },
      { x: -219.3, z: 259.5, heading: 2.205, radius: 11.5, width: 10.8 },
      { x: 43.5, z: 72.5, heading: 2.187, radius: 11.5, width: 10.8 },
      { x: 101.2, z: -152.6, heading: -2.503, radius: 10.5, width: 8.8 },
      { x: -118.0, z: -228.0, heading: -0.91, radius: 12.0, width: 9.4 },
    ],
  },
  {
    id: 'tabajaras-night-climb',
    mapId: 'copacabana',
    name: 'TABAJARAS NIGHT CLIMB',
    subtitle: 'Hillside Favela Drift Sprint · 10 Gates',
    start: { x: 332.7, z: 150.7, heading: 0.46 },
    gates: [
      { x: 376.8, z: 230.8, heading: 0.648, radius: 8.5, width: 6.2 },
      { x: 447.4, z: 312.2, heading: 0.904, radius: 8.5, width: 6.0 },
      { x: 525.3, z: 338.7, heading: 1.129, radius: 8.5, width: 5.8 },
      { x: 610.7, z: 380.9, heading: 1.066, radius: 8.5, width: 6.0 },
      { x: 690.5, z: 468.7, heading: 0.633, radius: 8.5, width: 6.2 },
      { x: 748.1, z: 503.2, heading: 0.834, radius: 8.5, width: 6.0 },
      { x: 786.7, z: 588.2, heading: 0.351, radius: 8.5, width: 6.0 },
      { x: 758.0, z: 625.4, heading: -2.124, radius: 8.0, width: 5.0 },
      { x: 674.2, z: 578.8, heading: -1.35, radius: 8.0, width: 4.8 },
      { x: 583.3, z: 604.3, heading: -1.199, radius: 9.0, width: 5.2 },
    ],
  },
  {
    id: 'fafe-wrc-stage',
    mapId: 'portugal',
    name: 'FAFE WRC STAGE',
    subtitle: 'Salto de Fafe & Lameirinha Gravel Loop · 12 Gates',
    start: { x: 329.3, z: -102.7, heading: 1.063 },
    gates: [
      { x: 569.0, z: -12.7, heading: 1.084, radius: 11.0, width: 9.0 },
      { x: 804.2, z: 267.8, heading: 0.224, radius: 11.0, width: 9.0 },
      { x: 563.4, z: 395.7, heading: -2.023, radius: 11.0, width: 9.0 },
      { x: 249.1, z: 392.6, heading: -2.945, radius: 11.0, width: 9.0 },
      { x: 191.2, z: 106.0, heading: -2.251, radius: 11.0, width: 9.0 },
      { x: -179.7, z: 16.7, heading: -1.409, radius: 11.0, width: 9.0 },
      { x: -311.0, z: -97.1, heading: 1.918, radius: 11.0, width: 9.0 },
      { x: -358.3, z: -337.1, heading: -2.477, radius: 11.0, width: 9.0 },
      { x: -326.0, z: -673.6, heading: 2.154, radius: 11.0, width: 8.2 },
      { x: -254.5, z: -527.1, heading: 2.163, radius: 11.0, width: 9.0 },
      { x: -35.4, z: -311.6, heading: 0.961, radius: 11.0, width: 9.0 },
      { x: 275.3, z: -132.8, heading: 1.126, radius: 11.0, width: 9.0 },
    ],
  },
  {
    id: 'pedra-sentada-sprint',
    mapId: 'portugal',
    name: 'PEDRA SENTADA SPRINT',
    subtitle: 'Serra de Fafe Ridge & Várzea Cova Run · 10 Gates',
    start: { x: 811.6, z: 679.1, heading: -2.918 },
    gates: [
      { x: 705.1, z: 725.4, heading: -0.743, radius: 11.0, width: 9.0 },
      { x: 398.5, z: 833.4, heading: -0.139, radius: 11.0, width: 9.0 },
      { x: 89.9, z: 909.4, heading: -2.149, radius: 11.0, width: 9.0 },
      { x: -175.4, z: 718.4, heading: -1.651, radius: 11.0, width: 9.0 },
      { x: -402.2, z: 442.5, heading: -2.447, radius: 11.0, width: 9.0 },
      { x: -571.2, z: 142.0, heading: -2.766, radius: 11.0, width: 9.0 },
      { x: -743.0, z: 44.8, heading: -0.515, radius: 11.0, width: 8.2 },
      { x: -759.0, z: -205.4, heading: -2.309, radius: 11.0, width: 8.2 },
      { x: -706.8, z: -488.9, heading: 2.138, radius: 11.0, width: 8.2 },
      { x: -391.4, z: -641.8, heading: 1.105, radius: 11.0, width: 8.2 },
    ],
  },
  {
    id: 'cite-midnight-sprint',
    mapId: 'cite',
    name: 'CITE MIDNIGHT SPRINT',
    subtitle: 'Seine Quays & Island Circuit · 8 Gates',
    start: { x: 13.3, z: -136.1, heading: 1.09 },
    gates: [
      { x: 120.0, z: -79.5, heading: 1.09, radius: 9.0, width: 7.8 },
      { x: 229.7, z: -13.5, heading: 0.85, radius: 8.5, width: 6.4 },
      { x: 344.0, z: 118.2, heading: 0.63, radius: 8.5, width: 6.4 },
      { x: 413.3, z: 248.8, heading: -1.75, radius: 10.5, width: 9.6 },
      { x: 247.2, z: 223.8, heading: -1.78, radius: 8.5, width: 6.4 },
      { x: 117.6, z: 186.1, heading: -1.9, radius: 8.5, width: 6.4 },
      { x: -54.7, z: 103.7, heading: -1.98, radius: 8.5, width: 6.4 },
      { x: -55.5, z: -23.0, heading: 2.767, radius: 9.5, width: 7.2 },
    ],
  },
  {
    id: 'hyper-oval-time-attack',
    mapId: 'test',
    name: 'HYPER-OVAL TIME ATTACK',
    subtitle: 'Mega Ramp & Skidpad Drift Circuit · 8 Gates',
    start: { x: 0, z: -40, heading: 0 },
    gates: [
      { x: 0, z: 120, heading: 0, radius: 12.5, width: 12.5 },
      { x: 0, z: 360, heading: 0, radius: 13.5, width: 12.5 },
      { x: -36, z: 520, heading: -Math.PI / 2, radius: 13.5, width: 12.5 },
      { x: -36, z: 220, heading: Math.PI, radius: 13.5, width: 12.5 },
      { x: 0, z: 10, heading: Math.PI * 0.75, radius: 13.5, width: 12.5 },
      { x: 170, z: -45, heading: Math.PI / 2, radius: 14.5, width: 13.5 },
      { x: 255, z: 40, heading: 0, radius: 14.5, width: 13.5 },
      { x: 0, z: 105, heading: -Math.PI / 2, radius: 14.0, width: 12.5 },
    ],
  },
];

export const ALL_RACE_ROUTES: readonly RaceRoute[] = RAW_ROUTES.map((r) => ({
  ...r,
  distanceM: routeLength(r.start, r.gates),
}));

export function routesForMap(mapId: string): readonly RaceRoute[] {
  return ALL_RACE_ROUTES.filter((r) => r.mapId === mapId);
}

/** Append a double-sided colored quad to flat geometry builder arrays */
interface GeoArrays {
  pos: number[];
  col: number[];
  idx: number[];
}

function pushQuad(
  g: GeoArrays,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
  r: number, gr: number, b: number,
  rTop = r, grTop = gr, bTop = b,
): void {
  const base = g.pos.length / 3;
  g.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
  g.col.push(r, gr, b, r, gr, b, rTop, grTop, bTop, rTop, grTop, bTop);
  g.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function pushTri(
  g: GeoArrays,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  r: number, gr: number, b: number,
): void {
  const base = g.pos.length / 3;
  g.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  g.col.push(r, gr, b, r, gr, b, r, gr, b);
  g.idx.push(base, base + 1, base + 2);
}

/**
 * Build towering Cyberpunk 2077 holographic checkpoint gate geometry (single mesh for InstancedMesh):
 * - Twin 11.5 m glowing electric-cyan vertical energy pylons (crossed star fins visible from all angles)
 * - Floating cyber-yellow holographic arch bar + 3 downward chevron markers
 * - Subtle glowing horizontal ground ring
 * Colors are slightly lifted so instanceColor tint cleanly transforms preview gate #2 into soft magenta!
 */
function createGateGeometry(): THREE.BufferGeometry {
  const g: GeoArrays = { pos: [], col: [], idx: [] };

  const halfSpan = 5.2;
  const pylonH = 11.5;
  const finHalf = 0.24;

  // Electric cyan (slightly warm R channel so magenta instance tint shines cleanly)
  const cR = 0.36, cG = 0.96, cB = 1.0;
  const cFadeR = 0.14, cFadeG = 0.5, cFadeB = 0.72;
  // Cyber yellow
  const yR = 1.0, yG = 0.94, yB = 0.18;

  // 1. Twin vertical holographic energy pylons (crossed X-blades + core beam)
  for (const side of [-1, 1] as const) {
    const px = side * halfSpan;
    // Blade 1 (along X)
    pushQuad(g, px - finHalf, 0.05, 0, px + finHalf, 0.05, 0, px + finHalf * 0.45, pylonH, 0, px - finHalf * 0.45, pylonH, 0, cR, cG, cB, cFadeR, cFadeG, cFadeB);
    // Blade 2 (along Z)
    pushQuad(g, px, 0.05, -finHalf, px, 0.05, finHalf, px, pylonH, finHalf * 0.45, px, pylonH, -finHalf * 0.45, cR, cG, cB, cFadeR, cFadeG, cFadeB);
    // Bright inner accent collar near base & mid height
    pushQuad(g, px - 0.38, 0.12, 0, px + 0.38, 0.12, 0, px + 0.32, 1.8, 0, px - 0.32, 1.8, 0, yR, yG, yB, cR, cG, cB);
    pushQuad(g, px, 0.12, -0.38, px, 0.12, 0.38, px, 1.8, 0.32, px, 1.8, -0.32, yR, yG, yB, cR, cG, cB);
  }

  // 2. Towering cyber-yellow overhead holographic arch beam (angled shoulder struts + top bar)
  const archY = 7.4;
  const archThick = 0.42;
  pushQuad(g, -halfSpan, archY, 0, halfSpan, archY, 0, halfSpan, archY + archThick, 0, -halfSpan, archY + archThick, 0, yR, yG, yB);
  // Secondary thin cyan holographic energy ribbon above arch
  pushQuad(g, -halfSpan * 0.92, archY + 0.85, 0, halfSpan * 0.92, archY + 0.85, 0, halfSpan * 0.92, archY + 1.05, 0, -halfSpan * 0.92, archY + 1.05, 0, cR, cG, cB);

  // Diagonal cyber corner braces connecting pylons to overhead arch
  for (const side of [-1, 1] as const) {
    const x0 = side * halfSpan;
    const x1 = side * (halfSpan - 1.5);
    pushQuad(g, x0, archY - 1.5, 0, x0, archY - 1.15, 0, x1, archY + 0.05, 0, x1, archY - 0.3, 0, cR, cG, cB);
  }

  // 3. Three floating cyber-yellow downward chevron arrows under the arch
  for (let i = -1; i <= 1; i++) {
    const cx = i * 2.1;
    const cy = archY - 1.15;
    const cw = 0.72;
    const ch = 0.62;
    const band = 0.22;
    // Left arm of V
    pushQuad(g, cx - cw, cy + ch, 0, cx, cy, 0, cx, cy + band, 0, cx - cw, cy + ch + band, 0, yR, yG, yB);
    // Right arm of V
    pushQuad(g, cx, cy, 0, cx + cw, cy + ch, 0, cx + cw, cy + ch + band, 0, cx, cy + band, 0, yR, yG, yB);
  }

  // 4. Subtle glowing horizontal ground ring + road threshold bar
  const segs = 28;
  const rIn = halfSpan - 0.38;
  const rOut = halfSpan + 0.12;
  const gy = 0.08;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * TWO_PI;
    const a1 = ((i + 1) / segs) * TWO_PI;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    pushQuad(
      g,
      c0 * rIn, gy, s0 * rIn,
      c0 * rOut, gy, s0 * rOut,
      c1 * rOut, gy, s1 * rOut,
      c1 * rIn, gy, s1 * rIn,
      cR * 0.75, cG * 0.75, cB * 0.75,
    );
  }
  // Glowing start/checkpoint threshold line across road
  pushQuad(g, -halfSpan, 0.09, -0.22, halfSpan, 0.09, -0.22, halfSpan, 0.09, 0.22, -halfSpan, 0.09, 0.22, yR * 0.85, yG * 0.85, yB * 0.85);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(g.pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(g.col, 3));
  geo.setIndex(g.idx);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Build sleek floating 3D holographic guidance arrow pointing toward +Z.
 * Double-chevron Cyberpunk 2077 cyber-yellow core + electric-cyan outer wing bevel.
 */
function createArrowGeometry(): THREE.BufferGeometry {
  const g: GeoArrays = { pos: [], col: [], idx: [] };

  const yR = 1.0, yG = 0.94, yB = 0.1;
  const cR = 0.0, cG = 0.95, cB = 1.0;

  // Sleek 3D faceted arrowhead pointing +Z (~0.56x crisp holographic scale so it stays well below #race-bar)
  const tipZ = 0.59;
  const midZ = -0.20;
  const notchZ = -0.03;
  const wingX = 0.40;
  const ridgeY = 0.085;

  // Top center yellow arrow prism
  pushTri(g, 0, ridgeY, tipZ, -wingX, 0, midZ, 0, ridgeY * 0.6, notchZ, yR, yG, yB);
  pushTri(g, 0, ridgeY, tipZ, 0, ridgeY * 0.6, notchZ, wingX, 0, midZ, yR, yG, yB);
  // Underside
  pushTri(g, 0, -ridgeY * 0.6, tipZ, 0, -ridgeY * 0.4, notchZ, -wingX, 0, midZ, yR * 0.8, yG * 0.8, yB);
  pushTri(g, 0, -ridgeY * 0.6, tipZ, wingX, 0, midZ, 0, -ridgeY * 0.4, notchZ, yR * 0.8, yG * 0.8, yB);

  // Outer electric-cyan trailing booster chevron behind main head
  const bTipZ = -0.12;
  const bBackZ = -0.38;
  const bWidth = 0.46;
  const bBand = 0.10;
  pushQuad(g, 0, 0.025, bTipZ, -bWidth, 0, bBackZ, -bWidth, 0, bBackZ - bBand, 0, 0.025, bTipZ - bBand, cR, cG, cB);
  pushQuad(g, 0, 0.025, bTipZ, 0, 0.025, bTipZ - bBand, bWidth, 0, bBackZ - bBand, bWidth, 0, bBackZ, cR, cG, cB);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(g.pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(g.col, 3));
  geo.setIndex(g.idx);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Squared distance from point (px, pz) to segment (ax, az)-(bx, bz) in XZ */
function distSqPointToSegmentXZ(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-8) return wx * wx + wz * wz;
  let t = (wx * vx + wz * vz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const dx = ax + t * vx - px;
  const dz = az + t * vz - pz;
  return dx * dx + dz * dz;
}

/** Shortest signed angle difference from `a` to `b` in [-PI, PI] */
function angleDiff(a: number, b: number): number {
  let d = (b - a) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  else if (d < -Math.PI) d += TWO_PI;
  return d;
}

/**
 * Cyberpunk Holographic Street Race Manager.
 * Renders the active neon-cyan/yellow checkpoint gate + next magenta preview gate in 1 InstancedMesh draw call,
 * plus a sleek floating 3D guidance arrow in 1 draw call (2 draw calls total while active, 0 when inactive, 0 shadows).
 */
export class RaceManager {
  readonly group = new THREE.Group();
  readonly routes: readonly RaceRoute[];
  readonly state: RaceState;

  private readonly ground: Ground;
  private readonly gatesGeo: THREE.BufferGeometry;
  private readonly gatesMat: THREE.MeshBasicMaterial;
  private readonly gatesMesh: THREE.InstancedMesh;
  private readonly arrowGeo: THREE.BufferGeometry;
  private readonly arrowMat: THREE.MeshBasicMaterial;
  private readonly arrowMesh: THREE.Mesh;

  private activeRoute: RaceRoute | null = null;
  private readonly groundScratch = createGroundSample();
  private readonly _mat = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _scale = new THREE.Vector3(1, 1, 1);
  private readonly _up = new THREE.Vector3(0, 1, 0);
  private readonly _activeColor = new THREE.Color(1, 1, 1);
  private readonly _previewColor = new THREE.Color(1.0, 0.16, 0.62);
  private readonly _markersBuf: MinimapGateMarker[] = [];

  private _prevCarX = NaN;
  private _prevCarZ = NaN;
  private _arrowYaw = 0;
  private _arrowInit = false;
  private _animTime = 0;
  private _activeGateY = 0;
  private _previewGateY = 0;

  constructor(mapId: string, ground: Ground, customRoutes?: readonly RaceRoute[]) {
    this.ground = ground;
    this.routes = customRoutes ?? routesForMap(mapId);

    this.state = {
      active: false,
      routeId: null,
      routeName: '',
      gateIndex: 0,
      gateCount: 0,
      elapsed: 0,
      bestTime: null,
      finished: false,
      isNewRecord: false,
      justPassedGate: false,
      justFinished: false,
      nextGateX: 0,
      nextGateZ: 0,
      nextGateHeading: 0,
      previewGateX: NaN,
      previewGateZ: NaN,
      hasPreviewGate: false,
      distanceToGate: 0,
    };

    // Draw call 1: Active Gate (instance 0) + Preview Gate (instance 1)
    this.gatesGeo = createGateGeometry();
    this.gatesMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.gatesMesh = new THREE.InstancedMesh(this.gatesGeo, this.gatesMat, 2);
    this.gatesMesh.name = 'RaceCheckpointGates';
    this.gatesMesh.castShadow = false;
    this.gatesMesh.receiveShadow = false;
    this.gatesMesh.frustumCulled = false;
    this.gatesMesh.setColorAt(0, this._activeColor);
    this.gatesMesh.setColorAt(1, this._previewColor);
    if (this.gatesMesh.instanceColor) this.gatesMesh.instanceColor.needsUpdate = true;

    // Draw call 2: Floating 3D holographic guidance arrow hovering above car
    this.arrowGeo = createArrowGeometry();
    this.arrowMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.arrowMesh = new THREE.Mesh(this.arrowGeo, this.arrowMat);
    this.arrowMesh.name = 'RaceGuidanceArrow';
    this.arrowMesh.castShadow = false;
    this.arrowMesh.receiveShadow = false;
    this.arrowMesh.frustumCulled = false;

    this.group.name = 'RaceManager';
    this.group.add(this.gatesMesh, this.arrowMesh);
    this.group.visible = false;
  }

  getState(): RaceState {
    return this.state;
  }

  getBestTime(routeId: string): number | null {
    return readBestTime(routeId);
  }

  /**
   * Launch a street race by route id (defaults to the first route for this map).
   * If `car` is provided and `teleport` is true (default), resets the car cleanly onto the race start line.
   */
  start(routeId?: string, car?: Vehicle, teleport = true): RaceState {
    const route = routeId
      ? this.routes.find((r) => r.id === routeId) ?? this.routes[0]
      : this.routes[0];
    if (!route || route.gates.length === 0) {
      this.stop();
      return this.state;
    }

    this.activeRoute = route;
    const s = this.state;
    s.active = true;
    s.routeId = route.id;
    s.routeName = route.name;
    s.gateIndex = 0;
    s.gateCount = route.gates.length;
    s.elapsed = 0;
    s.bestTime = readBestTime(route.id);
    s.finished = false;
    s.isNewRecord = false;
    s.justPassedGate = false;
    s.justFinished = false;

    if (car && teleport) {
      car.reset(route.start.x, route.start.z, route.start.heading);
    }

    this._prevCarX = car ? car.position.x : route.start.x;
    this._prevCarZ = car ? car.position.z : route.start.z;
    this._arrowInit = false;
    this._animTime = 0;

    this.syncGateStateAndTransforms();
    if (car) {
      s.distanceToGate = Math.hypot(s.nextGateX - car.position.x, s.nextGateZ - car.position.z);
      this.updateArrowTransform(car, 0);
    } else {
      s.distanceToGate = Math.hypot(s.nextGateX - route.start.x, s.nextGateZ - route.start.z);
    }
    this.group.visible = true;
    return s;
  }

  /** Abort the active race and hide holographic visuals. */
  stop(): void {
    this.activeRoute = null;
    const s = this.state;
    s.active = false;
    s.finished = false;
    s.justPassedGate = false;
    s.justFinished = false;
    s.hasPreviewGate = false;
    s.previewGateX = NaN;
    s.previewGateZ = NaN;
    s.distanceToGate = 0;
    this.group.visible = false;
  }

  /** Advance active race timing, checkpoint crossing detection, and 3D hologram animations (zero alloc). */
  update(car: Vehicle, dt: number): RaceState {
    const s = this.state;
    s.justPassedGate = false;
    s.justFinished = false;

    const route = this.activeRoute;
    if (!s.active || !route) return s;

    if (dt > 0) {
      s.elapsed += dt;
      this._animTime += dt;
    }

    const cx = car.position.x;
    const cz = car.position.z;
    const prevX = Number.isFinite(this._prevCarX) ? this._prevCarX : cx;
    const prevZ = Number.isFinite(this._prevCarZ) ? this._prevCarZ : cz;
    this._prevCarX = cx;
    this._prevCarZ = cz;

    const gate = route.gates[s.gateIndex];
    const radius = gate.radius ?? DEFAULT_GATE_RADIUS;
    const distSq = distSqPointToSegmentXZ(gate.x, gate.z, prevX, prevZ, cx, cz);

    if (distSq <= radius * radius) {
      s.justPassedGate = true;
      s.gateIndex++;

      if (s.gateIndex >= route.gates.length) {
        s.active = false;
        s.finished = true;
        s.justFinished = true;
        s.hasPreviewGate = false;
        s.previewGateX = NaN;
        s.previewGateZ = NaN;
        s.distanceToGate = 0;

        if (s.bestTime === null || s.elapsed < s.bestTime) {
          s.bestTime = s.elapsed;
          s.isNewRecord = true;
          writeBestTime(route.id, s.elapsed);
        }
        this.group.visible = false;
        return s;
      }

      this.syncGateStateAndTransforms();
    }

    s.distanceToGate = Math.hypot(s.nextGateX - cx, s.nextGateZ - cz);
    this.updateArrowTransform(car, dt);
    this.animateActiveGate();
    return s;
  }

  /**
   * Return active & upcoming race gate markers for `@hud-2077`'s tactical minimap.
   * Reuses an internal buffer (zero allocations per frame).
   */
  gateMarkers(out?: MinimapGateMarker[]): readonly MinimapGateMarker[] {
    const target = out ?? this._markersBuf;
    const route = this.activeRoute;
    if (!this.state.active || !route) {
      target.length = 0;
      return target;
    }

    let count = 0;
    for (let i = this.state.gateIndex; i < route.gates.length; i++) {
      const g = route.gates[i];
      let m = target[count];
      if (!m) {
        m = { x: g.x, z: g.z, active: i === this.state.gateIndex, index: i };
        target[count] = m;
      } else {
        m.x = g.x;
        m.z = g.z;
        m.active = i === this.state.gateIndex;
        m.index = i;
      }
      count++;
    }
    target.length = count;
    return target;
  }

  private syncGateStateAndTransforms(): void {
    const route = this.activeRoute;
    if (!route) return;
    const s = this.state;
    const active = route.gates[s.gateIndex];
    s.nextGateX = active.x;
    s.nextGateZ = active.z;
    s.nextGateHeading = active.heading;

    this._activeGateY = this.ground.sample(active.x, active.z, this.groundScratch).height;
    const activeWidthScale = (active.width ?? 9.2) / 10.4;
    this.setGateMatrix(0, active.x, this._activeGateY, active.z, active.heading, activeWidthScale, 1.0);

    if (s.gateIndex + 1 < route.gates.length) {
      const next = route.gates[s.gateIndex + 1];
      s.hasPreviewGate = true;
      s.previewGateX = next.x;
      s.previewGateZ = next.z;
      this._previewGateY = this.ground.sample(next.x, next.z, this.groundScratch).height;
      const nextWidthScale = (next.width ?? 9.2) / 10.4;
      this.setGateMatrix(1, next.x, this._previewGateY, next.z, next.heading, nextWidthScale * 0.88, 0.84);
      this.gatesMesh.count = 2;
    } else {
      s.hasPreviewGate = false;
      s.previewGateX = NaN;
      s.previewGateZ = NaN;
      this.gatesMesh.count = 1;
    }
    this.gatesMesh.instanceMatrix.needsUpdate = true;
  }

  private animateActiveGate(): void {
    const route = this.activeRoute;
    if (!route || !this.state.active) return;
    const active = route.gates[this.state.gateIndex];
    const pulse = 1 + 0.03 * Math.sin(this._animTime * 4.5);
    const widthScale = ((active.width ?? 9.2) / 10.4) * pulse;
    this.setGateMatrix(0, active.x, this._activeGateY, active.z, active.heading, widthScale, pulse);
    this.gatesMesh.instanceMatrix.needsUpdate = true;
  }

  private setGateMatrix(idx: number, x: number, y: number, z: number, heading: number, scaleX: number, scaleYZ: number): void {
    this._pos.set(x, y, z);
    this._quat.setFromAxisAngle(this._up, heading);
    this._scale.set(scaleX, scaleYZ, scaleYZ);
    this._mat.compose(this._pos, this._quat, this._scale);
    this.gatesMesh.setMatrixAt(idx, this._mat);
  }

  private updateArrowTransform(car: Vehicle, dt: number): void {
    const s = this.state;
    const dx = s.nextGateX - car.position.x;
    const dz = s.nextGateZ - car.position.z;
    const targetYaw = Math.atan2(dx, dz);

    if (!this._arrowInit || dt <= 0) {
      this._arrowYaw = targetYaw;
      this._arrowInit = true;
    } else {
      const alpha = 1 - Math.exp(-12 * dt);
      this._arrowYaw += angleDiff(this._arrowYaw, targetYaw) * alpha;
    }

    const bob = 0.16 * Math.sin(this._animTime * 4.2) * 0.65;
    const hoverY = car.spec.mass > 1600 ? 1.85 : 1.5;
    const fwdX = Math.sin(this._arrowYaw) * 2.0;
    const fwdZ = Math.cos(this._arrowYaw) * 2.0;
    const closeBoost = s.distanceToGate < 55 ? 1 + 0.12 * Math.sin(this._animTime * 9.0) : 1;
    this.arrowMesh.position.set(car.position.x + fwdX, car.position.y + hoverY + bob, car.position.z + fwdZ);
    this.arrowMesh.quaternion.setFromAxisAngle(this._up, this._arrowYaw);
    this.arrowMesh.scale.set(closeBoost, closeBoost, closeBoost);
  }

  dispose(): void {
    this.gatesGeo.dispose();
    this.gatesMat.dispose();
    this.arrowGeo.dispose();
    this.arrowMat.dispose();
  }
}
