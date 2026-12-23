import * as THREE from 'three';
import { smoothstep } from '../physics/util';
import { createGlowTexture } from './shaders';

const AV_COUNT = 48;
const SEARCHLIGHT_COUNT = 10;

const LANE_SPAN = 1800;
const LANE_HALF_SPAN = LANE_SPAN * 0.5;
const CROSS_SPAN = 1200;
const CROSS_HALF_SPAN = CROSS_SPAN * 0.5;
const BEAM_BASE_HEIGHT = 560;

interface TrafficLane {
  readonly fwdX: number;
  readonly fwdZ: number;
  readonly rightX: number;
  readonly rightZ: number;
  readonly yaw: number;
  readonly altMin: number;
  readonly altMax: number;
  readonly speedMin: number;
  readonly speedMax: number;
}

function makeLane(headingDeg: number, altMin: number, altMax: number, speedMin: number, speedMax: number): TrafficLane {
  const rad = THREE.MathUtils.degToRad(headingDeg);
  const fwdX = Math.sin(rad);
  const fwdZ = Math.cos(rad);
  return {
    fwdX,
    fwdZ,
    rightX: fwdZ,
    rightZ: -fwdX,
    yaw: rad,
    altMin,
    altMax,
    speedMin,
    speedMax,
  };
}

/** 4 criss-crossing elevated Night City sky-highways (95 m–260 m altitude). */
const LANES: readonly TrafficLane[] = [
  makeLane(42, 98, 134, 34, 48),     // Beachfront NE corridor
  makeLane(-138, 136, 174, 36, 52),  // Skyline SW return corridor
  makeLane(-48, 178, 218, 40, 56),   // Cross-city Arasaka NW express
  makeLane(128, 220, 258, 44, 62),   // High corporate SE orbital lane
];

/** Deterministic hash in [0, 1) for reproducible skyline layouts. */
function hash01(seed: number): number {
  const v = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return v - Math.floor(v);
}

/** Wrap signed value into [-half, +half). */
function wrapRange(v: number, span: number, half: number): number {
  const m = ((v + half) % span + span) % span;
  return m - half;
}

/** Push a colored triangle into raw vertex arrays (for compact zero-dep merged geometry). */
function pushTri(
  pos: number[],
  col: number[],
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  r: number, g: number, b: number,
) {
  pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  col.push(r, g, b, r, g, b, r, g, b);
}

/** Push a colored quad (2 triangles, CCW facing outward). */
function pushQuad(
  pos: number[],
  col: number[],
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
  r: number, g: number, b: number,
) {
  pushTri(pos, col, ax, ay, az, bx, by, bz, cx, cy, cz, r, g, b);
  pushTri(pos, col, ax, ay, az, cx, cy, cz, dx, dy, dz, r, g, b);
}

/** Push an angular box prism with shaded top/side/belly faces. */
function pushBox(
  pos: number[],
  col: number[],
  cx: number, cy: number, cz: number,
  hx: number, hy: number, hz: number,
  topR: number, topG: number, topB: number,
  sideR: number, sideG: number, sideB: number,
) {
  const x0 = cx - hx;
  const x1 = cx + hx;
  const y0 = cy - hy;
  const y1 = cy + hy;
  const z0 = cz - hz;
  const z1 = cz + hz;
  // Top (+Y)
  pushQuad(pos, col, x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0, topR, topG, topB);
  // Bottom (-Y)
  pushQuad(pos, col, x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1, sideR * 0.65, sideG * 0.65, sideB * 0.75);
  // Front (+Z)
  pushQuad(pos, col, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, sideR, sideG, sideB);
  // Back (-Z)
  pushQuad(pos, col, x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, sideR * 0.8, sideG * 0.8, sideB * 0.85);
  // Right (+X)
  pushQuad(pos, col, x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1, sideR, sideG, sideB);
  // Left (-X)
  pushQuad(pos, col, x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0, sideR, sideG, sideB);
}

/**
 * Sleek dark angular Cyberpunk AV / Spinner fuselage geometry (+Z forward, ~11 m long × 5.4 m wide).
 * Low triangle count (~64 tris) with metallic armor & subtle cyan cockpit canopy tint.
 */
function buildAvHullGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];

  // Core armored fuselage hull
  pushBox(pos, col, 0, 0.05, -0.2, 1.32, 0.62, 4.1, 0.16, 0.21, 0.34, 0.08, 0.11, 0.18);

  // Tapered stealth nose wedge (+Z)
  const ny0 = -0.48;
  const ny1 = 0.42;
  const nzBase = 3.9;
  const nzTip = 5.95;
  // Upper hood slope
  pushQuad(pos, col, -1.25, 0.62, nzBase, 1.25, 0.62, nzBase, 0.55, 0.12, nzTip, -0.55, 0.12, nzTip, 0.18, 0.24, 0.38);
  // Lower chin slope
  pushQuad(pos, col, -0.55, -0.24, nzTip, 0.55, -0.24, nzTip, 1.25, ny0, nzBase, -1.25, ny0, nzBase, 0.06, 0.08, 0.13);
  // Nose cap
  pushQuad(pos, col, -0.55, -0.24, nzTip, 0.55, -0.24, nzTip, 0.55, 0.12, nzTip, -0.55, 0.12, nzTip, 0.11, 0.15, 0.24);
  // Nose side cheeks
  pushQuad(pos, col, 1.25, ny0, nzBase, 0.55, -0.24, nzTip, 0.55, 0.12, nzTip, 1.25, ny1, nzBase, 0.09, 0.12, 0.20);
  pushQuad(pos, col, -0.55, -0.24, nzTip, -1.25, ny0, nzBase, -1.25, ny1, nzBase, -0.55, 0.12, nzTip, 0.09, 0.12, 0.20);

  // Angled cockpit canopy with subtle cyan-glass specular tint
  pushBox(pos, col, 0, 0.88, 0.85, 0.96, 0.34, 2.05, 0.16, 0.44, 0.62, 0.12, 0.36, 0.52);

  // Twin outboard VTOL thruster nacelles + swept connecting wings
  for (const s of [-1, 1]) {
    pushBox(pos, col, s * 2.25, -0.08, -0.65, 0.56, 0.46, 3.15, 0.15, 0.20, 0.32, 0.08, 0.10, 0.17);
    pushBox(pos, col, s * 1.65, -0.05, -0.6, 0.55, 0.18, 2.1, 0.13, 0.18, 0.29, 0.08, 0.10, 0.16);
    // Splayed dorsal cyber tail fin
    pushQuad(
      pos, col,
      s * 1.45, 0.55, -2.0,
      s * 1.45, 0.55, -4.75,
      s * 2.05, 1.55, -5.05,
      s * 1.85, 1.38, -3.1,
      0.14, 0.19, 0.32,
    );
    pushQuad(
      pos, col,
      s * 1.85, 1.38, -3.1,
      s * 2.05, 1.55, -5.05,
      s * 1.45, 0.55, -4.75,
      s * 1.45, 0.55, -2.0,
      0.11, 0.15, 0.25,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Push a UV-mapped additive glow quad with per-vertex RGB colors (for flares & trails).
 */
function pushGlowQuad(
  pos: number[],
  uv: number[],
  col: number[],
  ax: number, ay: number, az: number, ar: number, ag: number, ab: number, au: number, av: number,
  bx: number, by: number, bz: number, br: number, bg: number, bb: number, bu: number, bv: number,
  cx: number, cy: number, cz: number, cr: number, cg: number, cb: number, cu: number, cv: number,
  dx: number, dy: number, dz: number, dr: number, dg: number, db: number, du: number, dv: number,
) {
  pos.push(
    ax, ay, az, bx, by, bz, cx, cy, cz,
    ax, ay, az, cx, cy, cz, dx, dy, dz,
  );
  uv.push(
    au, av, bu, bv, cu, cv,
    au, av, cu, cv, du, dv,
  );
  col.push(
    ar, ag, ab, br, bg, bb, cr, cg, cb,
    ar, ag, ab, cr, cg, cb, dr, dg, db,
  );
}

/** Push 2 crossed glow quads (XY + XZ) centered at (x, y, z) so flares read crisply from all angles. */
function pushFlareCross(
  pos: number[],
  uv: number[],
  col: number[],
  x: number, y: number, z: number,
  halfW: number, halfH: number,
  r: number, g: number, b: number,
) {
  // Front/back facing quad (XY plane)
  pushGlowQuad(
    pos, uv, col,
    x - halfW, y - halfH, z, r, g, b, 0, 0,
    x + halfW, y - halfH, z, r, g, b, 1, 0,
    x + halfW, y + halfH, z, r, g, b, 1, 1,
    x - halfW, y + halfH, z, r, g, b, 0, 1,
  );
  // Top/bottom facing quad (XZ plane) so visible when looking straight up from the street!
  pushGlowQuad(
    pos, uv, col,
    x - halfW, y, z - halfH, r, g, b, 0, 0,
    x + halfW, y, z - halfH, r, g, b, 1, 0,
    x + halfW, y, z + halfH, r, g, b, 1, 1,
    x - halfW, y, z + halfH, r, g, b, 0, 1,
  );
}

/**
 * Combined additive glow geometry for each AV instance:
 * - Twin electric-cyan headlights (+Z nose)
 * - Twin crimson rear engine thrusters + elongated glowing crimson/magenta light trails (-Z)
 * - Subtle cyan under-nacelle VTOL hover pads visible from Avenida Atlântica below!
 */
function buildAvGlowGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];

  for (const s of [-1, 1]) {
    // Twin bright electric-cyan headlight flares at nose (linear RGB for vivid sRGB cyan)
    pushFlareCross(pos, uv, col, s * 1.15, -0.05, 5.5, 2.2, 1.9, 0.03, 0.88, 1.0);

    // Subtle cyan VTOL hover pad glow under each nacelle (seen looking up from street!)
    pushGlowQuad(
      pos, uv, col,
      s * 2.25 - 1.6, -0.68, -2.2, 0.01, 0.44, 0.78, 0, 0,
      s * 2.25 + 1.6, -0.68, -2.2, 0.01, 0.44, 0.78, 1, 0,
      s * 2.25 + 1.6, -0.68, 1.2, 0.01, 0.44, 0.78, 1, 1,
      s * 2.25 - 1.6, -0.68, 1.2, 0.01, 0.44, 0.78, 0, 1,
    );

    // Twin hot crimson-magenta rear engine nozzle flares
    const ex = s * 1.15;
    const ey = 0.02;
    const ez = -4.6;
    pushFlareCross(pos, uv, col, ex, ey, ez, 2.3, 2.1, 1.0, 0.025, 0.16);

    // Elongated crossed crimson-magenta rear thruster contrail streaks (z = -4.2 to -36.0)
    const zNear = -4.2;
    const zFar = -36.0;
    const wNear = 1.55;
    const wFar = 0.72;
    const r0 = 1.0; const g0 = 0.02; const b0 = 0.15;
    const r1 = 0.36; const g1 = 0.006; const b1 = 0.14;

    // Horizontal ribbon (visible from street below!)
    pushGlowQuad(
      pos, uv, col,
      ex - wNear, ey, zNear, r0, g0, b0, 0, 0.38,
      ex + wNear, ey, zNear, r0, g0, b0, 1, 0.38,
      ex + wFar, ey, zFar, r1, g1, b1, 1, 1.0,
      ex - wFar, ey, zFar, r1, g1, b1, 0, 1.0,
    );
    // Vertical ribbon (visible from side & distant horizon!)
    pushGlowQuad(
      pos, uv, col,
      ex, ey - wNear * 0.85, zNear, r0, g0, b0, 0, 0.38,
      ex, ey + wNear * 0.85, zNear, r0, g0, b0, 1, 0.38,
      ex, ey + wFar * 0.85, zFar, r1, g1, b1, 1, 1.0,
      ex, ey - wFar * 0.85, zFar, r1, g1, b1, 0, 1.0,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return geo;
}

/** Curated Cyberpunk 2077 megacorp searchlight palette: cyan, hot magenta, cyber yellow. */
const SEARCHLIGHT_COLORS: readonly [number, number, number][] = [
  [0.06, 0.94, 1.00], // electric cyan
  [1.00, 0.16, 0.50], // hot neon magenta
  [0.04, 0.88, 1.00], // ice cyan
  [0.99, 0.92, 0.14], // cyber yellow
  [0.12, 0.92, 1.00], // cyan
  [0.95, 0.16, 0.62], // neon pink-magenta
  [0.08, 0.86, 1.00], // deep cyber cyan
  [1.00, 0.84, 0.16], // warm cyber gold-yellow
  [0.98, 0.14, 0.44], // Arasaka crimson-magenta
  [0.06, 0.96, 0.98], // bright aqua cyan
];

export type CyberSkyAtmosphere = 'night' | 'dusk';

/**
 * Living Night City Skyline — TOTAL 3 DRAW CALLS, 0 shadows, 0 per-frame allocations (<0.06 ms GPU):
 * 1. 48 animated flying Cyberpunk AV / Spinner hulls cruising in 4 criss-crossing elevated lanes (95–260 m).
 * 2. 48 additive AV glow rigs (twin cyan headlights, under-nacelle hover glow, crimson thruster trails).
 * 3. 10 tall sweeping volumetric megacorp sky searchlights (450–700 m) cutting into the midnight sky.
 */
export class CyberSky {
  readonly group = new THREE.Group();

  private readonly avHullMesh: THREE.InstancedMesh;
  private readonly avHullMat: THREE.MeshStandardMaterial;
  private readonly avGlowMesh: THREE.InstancedMesh;
  private readonly avGlowMat: THREE.MeshBasicMaterial;
  private readonly searchlightMesh: THREE.InstancedMesh;
  private readonly searchlightUniforms: {
    uTime: { value: number };
    uIntensity: { value: number };
    uNightMix: { value: number };
  };
  private atmosphere: CyberSkyAtmosphere = 'night';

  // Pre-allocated flat SoA arrays for all 48 AVs (zero GC, cache-friendly)
  private readonly avLane = new Uint8Array(AV_COUNT);
  private readonly avS = new Float64Array(AV_COUNT);
  private readonly avU = new Float64Array(AV_COUNT);
  private readonly avY = new Float32Array(AV_COUNT);
  private readonly avSpeed = new Float32Array(AV_COUNT);
  private readonly avScale = new Float32Array(AV_COUNT);
  private readonly avPhase = new Float32Array(AV_COUNT);

  // Pre-allocated flat SoA arrays for all 10 sweeping sky searchlights
  private readonly slX = new Float64Array(SEARCHLIGHT_COUNT);
  private readonly slZ = new Float64Array(SEARCHLIGHT_COUNT);
  private readonly slY = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slWidthScale = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slHeightScale = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slTiltXBase = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slTiltZBase = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slAmpX = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slAmpZ = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slFreqX = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slFreqZ = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slPhase = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slRelX = new Float32Array(SEARCHLIGHT_COUNT);
  private readonly slRelZ = new Float32Array(SEARCHLIGHT_COUNT);

  private time = 0;
  private anchored = false;

  // Reusable scratch objects (0 per-frame allocations)
  private readonly mat = new THREE.Matrix4();
  private readonly pos = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly scl = new THREE.Vector3();

  constructor() {
    this.group.name = 'CyberSky';

    // 1. Flying AV hulls (Draw Call 1)
    const hullGeo = buildAvHullGeometry();
    const hullMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      metalness: 0.72,
      roughness: 0.28,
      fog: true,
    });
    this.avHullMat = hullMat;
    this.avHullMesh = new THREE.InstancedMesh(hullGeo, hullMat, AV_COUNT);
    this.avHullMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.avHullMesh.castShadow = false;
    this.avHullMesh.receiveShadow = false;
    this.avHullMesh.frustumCulled = false;
    this.avHullMesh.matrixAutoUpdate = false;
    this.avHullMesh.updateMatrix();

    // 2. Flying AV headlights & crimson thruster trails (Draw Call 2)
    const glowGeo = buildAvGlowGeometry();
    const glowMat = new THREE.MeshBasicMaterial({
      map: createGlowTexture(),
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    this.avGlowMat = glowMat;
    this.avGlowMesh = new THREE.InstancedMesh(glowGeo, glowMat, AV_COUNT);
    this.avGlowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.avGlowMesh.castShadow = false;
    this.avGlowMesh.receiveShadow = false;
    this.avGlowMesh.frustumCulled = false;
    this.avGlowMesh.matrixAutoUpdate = false;
    this.avGlowMesh.updateMatrix();

    // Populate deterministic AV traffic distribution across the 4 elevated lanes
    const perLane = AV_COUNT / LANES.length;
    for (let i = 0; i < AV_COUNT; i++) {
      const laneIdx = Math.floor(i / perLane) % LANES.length;
      const slot = i % perLane;
      const lane = LANES[laneIdx];
      const h1 = hash01(i * 1.73 + 3.1);
      const h2 = hash01(i * 2.91 + 11.7);
      const h3 = hash01(i * 4.37 + 29.3);
      const h4 = hash01(i * 6.13 + 47.9);

      this.avLane[i] = laneIdx;
      // Evenly stagger along-lane spacing + organic jitter so sky always shows steady traffic streams
      this.avS[i] = ((slot + h1 * 0.72) / perLane - 0.5) * LANE_SPAN;
      this.avU[i] = (h2 - 0.5) * CROSS_SPAN * 0.92;
      this.avY[i] = lane.altMin + h3 * (lane.altMax - lane.altMin);
      this.avSpeed[i] = lane.speedMin + h4 * (lane.speedMax - lane.speedMin);
      this.avScale[i] = 0.88 + h1 * 0.34;
      this.avPhase[i] = h2 * Math.PI * 2;
    }

    // 3. 10 Sweeping Volumetric Megacorp Sky Searchlights (Draw Call 3)
    const beamGeo = new THREE.CylinderGeometry(44, 3.8, BEAM_BASE_HEIGHT, 20, 1, true);
    beamGeo.translate(0, BEAM_BASE_HEIGHT * 0.5, 0);

    const beamColors = new Float32Array(SEARCHLIGHT_COUNT * 3);
    const beamPhases = new Float32Array(SEARCHLIGHT_COUNT);
    for (let i = 0; i < SEARCHLIGHT_COUNT; i++) {
      const c = SEARCHLIGHT_COLORS[i % SEARCHLIGHT_COLORS.length];
      beamColors[i * 3] = c[0];
      beamColors[i * 3 + 1] = c[1];
      beamColors[i * 3 + 2] = c[2];

      const h1 = hash01(i * 5.31 + 101.3);
      const h2 = hash01(i * 7.19 + 211.7);
      const h3 = hash01(i * 9.83 + 307.9);
      const angle = (i / SEARCHLIGHT_COUNT) * Math.PI * 2 + (h1 - 0.5) * 0.32;
      const dist = 340 + h2 * 520;
      this.slRelX[i] = Math.cos(angle) * dist;
      this.slRelZ[i] = Math.sin(angle) * dist;
      this.slX[i] = this.slRelX[i];
      this.slZ[i] = this.slRelZ[i];
      this.slY[i] = 16 + h3 * 44; // rises from megacorp skyscraper rooftops & surrounding hills
      this.slWidthScale[i] = 0.85 + h1 * 0.42;
      // Total shaft heights span 460 m .. 700 m into the twilight clouds
      this.slHeightScale[i] = (460 + h2 * 240) / BEAM_BASE_HEIGHT;

      // Tilt slightly inward/across the city skyline so shafts crisscross cinematically
      const inward = Math.atan2(-this.slRelX[i], -this.slRelZ[i]);
      const baseLean = 0.14 + h3 * 0.14;
      this.slTiltXBase[i] = Math.cos(inward) * baseLean;
      this.slTiltZBase[i] = -Math.sin(inward) * baseLean;
      this.slAmpX[i] = 0.11 + h1 * 0.11;
      this.slAmpZ[i] = 0.11 + h2 * 0.11;
      this.slFreqX[i] = 0.16 + h2 * 0.15;
      this.slFreqZ[i] = 0.14 + h3 * 0.14;
      this.slPhase[i] = h1 * Math.PI * 2;
      beamPhases[i] = this.slPhase[i];
    }
    beamGeo.setAttribute('aColor', new THREE.InstancedBufferAttribute(beamColors, 3));
    beamGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(beamPhases, 1));

    this.searchlightUniforms = {
      uTime: { value: 0 },
      uIntensity: { value: 1.48 },
      uNightMix: { value: 1.0 },
    };
    const beamMat = new THREE.ShaderMaterial({
      uniforms: this.searchlightUniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aPhase;
        varying float vAlong;
        varying float vPhase;
        varying vec3 vColor;
        varying vec3 vNormalView;
        varying vec3 vViewDir;

        void main() {
          vAlong = clamp( position.y / ${BEAM_BASE_HEIGHT.toFixed(1)}, 0.0, 1.0 );
          vPhase = aPhase;
          vColor = aColor;

          vec4 instPos = vec4( position, 1.0 );
          vec3 instNorm = normal;
          #ifdef USE_INSTANCING
            instPos = instanceMatrix * instPos;
            instNorm = mat3( instanceMatrix ) * instNorm;
          #endif
          vec4 mvPos = modelViewMatrix * instPos;
          vNormalView = normalize( normalMatrix * instNorm + vec3( 0.0, 1e-5, 0.0 ) );
          vViewDir = normalize( -mvPos.xyz + vec3( 0.0, 0.0, 1e-5 ) );
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uIntensity;
        uniform float uNightMix;
        varying float vAlong;
        varying float vPhase;
        varying vec3 vColor;
        varying vec3 vNormalView;
        varying vec3 vViewDir;

        void main() {
          float ndv = abs( dot( normalize( vNormalView + vec3( 0.0, 1e-5, 0.0 ) ), normalize( vViewDir + vec3( 0.0, 0.0, 1e-5 ) ) ) );
          float edgeSoft = pow( max( ndv, 1e-4 ), mix( 2.25, 2.05, uNightMix ) );
          float coreBoost = mix( 0.68, 0.76, uNightMix ) + mix( 0.38, 0.56, uNightMix ) * pow( max( ndv, 1e-4 ), mix( 4.5, 3.8, uNightMix ) );
          float bottomFade = smoothstep( 0.0, 0.09, vAlong );
          float topFade = pow( max( 1.0 - vAlong, 1e-4 ), mix( 1.55, 1.42, uNightMix ) );
          float shimmer = 0.88 + 0.12 * sin( vAlong * 8.5 - uTime * 0.65 + vPhase );
          float alpha = edgeSoft * bottomFade * topFade * shimmer * 0.115 * uIntensity;
          gl_FragColor = vec4( vColor * coreBoost, alpha );
        }
      `,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });

    this.searchlightMesh = new THREE.InstancedMesh(beamGeo, beamMat, SEARCHLIGHT_COUNT);
    this.searchlightMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.searchlightMesh.castShadow = false;
    this.searchlightMesh.receiveShadow = false;
    this.searchlightMesh.frustumCulled = false;
    this.searchlightMesh.matrixAutoUpdate = false;
    this.searchlightMesh.updateMatrix();
    this.searchlightMesh.renderOrder = 2;

    this.group.add(this.avHullMesh, this.avGlowMesh, this.searchlightMesh);

    // Default to Deep Night dramatic skyline gleam, then initialize valid matrices
    this.setAtmosphere('night');
    this.update(0, 0, 0);
    this.anchored = false; // snap searchlights to real map start on first caller update()
  }

  get atmosphereMode(): CyberSkyAtmosphere {
    return this.atmosphere;
  }

  /** Instant zero-allocation atmosphere switch for midnight vs dusk skyline luminance. */
  setAtmosphere(mode: CyberSkyAtmosphere): void {
    this.atmosphere = mode;
    const isNight = mode === 'night';

    // Crisp AV headlights & crimson-magenta contrails gleaming against starry midnight sky
    this.avGlowMat.opacity = isNight ? 1.0 : 0.92;
    if (isNight) this.avGlowMat.color.setRGB(1.16, 1.16, 1.24);
    else this.avGlowMat.color.setRGB(1.0, 1.0, 1.0);

    // Subtle midnight ambient silhouette sheen on dark AV armored hulls
    this.avHullMat.emissive.setHex(isNight ? 0x091628 : 0x000000);
    this.avHullMat.emissiveIntensity = isNight ? 0.25 : 0;

    // Dramatic sweeping megacorp searchlights cutting through dark midnight clouds
    this.searchlightUniforms.uIntensity.value = isNight ? 1.48 : 1.0;
    this.searchlightUniforms.uNightMix.value = isNight ? 1.0 : 0.0;
  }

  /** Zero-allocation per-frame update of 48 flying AVs & 10 sweeping sky searchlights. */
  update(dt: number, anchorX: number, anchorZ: number): void {
    const safeDt = dt > 0 ? Math.min(dt, 0.1) : 0;
    this.time += safeDt;
    this.searchlightUniforms.uTime.value = this.time;
    const t = this.time;

    // 1. Advance & place all 48 AVs in 4 criss-crossing lanes around (anchorX, anchorZ)
    for (let i = 0; i < AV_COUNT; i++) {
      const lane = LANES[this.avLane[i]];
      this.avS[i] += this.avSpeed[i] * safeDt;

      const anchorAlong = anchorX * lane.fwdX + anchorZ * lane.fwdZ;
      const anchorAcross = anchorX * lane.rightX + anchorZ * lane.rightZ;
      const relAlong = wrapRange(this.avS[i] - anchorAlong, LANE_SPAN, LANE_HALF_SPAN);
      const relAcross = wrapRange(this.avU[i] - anchorAcross, CROSS_SPAN, CROSS_HALF_SPAN);

      // Gentle scale fade near horizon wrap edges so AVs never pop in/out
      const edgeAlong = smoothstep(LANE_HALF_SPAN, LANE_HALF_SPAN - 150, Math.abs(relAlong));
      const edgeAcross = smoothstep(CROSS_HALF_SPAN, CROSS_HALF_SPAN - 110, Math.abs(relAcross));
      const s = this.avScale[i] * edgeAlong * edgeAcross;

      const ph = this.avPhase[i];
      const bob = Math.sin(t * 0.85 + ph) * 2.2;
      const bank = Math.sin(t * 0.42 + ph * 1.7) * 0.085;
      const pitch = Math.cos(t * 0.85 + ph) * 0.025;

      this.pos.set(
        anchorX + relAlong * lane.fwdX + relAcross * lane.rightX,
        this.avY[i] + bob,
        anchorZ + relAlong * lane.fwdZ + relAcross * lane.rightZ,
      );
      this.euler.set(pitch, lane.yaw, bank);
      this.quat.setFromEuler(this.euler);
      this.scl.setScalar(s);
      this.mat.compose(this.pos, this.quat, this.scl);

      this.avHullMesh.setMatrixAt(i, this.mat);
      this.avGlowMesh.setMatrixAt(i, this.mat);
    }
    this.avHullMesh.instanceMatrix.needsUpdate = true;
    this.avGlowMesh.instanceMatrix.needsUpdate = true;

    // 2. Sweep the 10 megacorp sky searchlights (world-locked for real parallax, lazily wrapped if roaming > 1.3 km)
    if (!this.anchored) {
      for (let i = 0; i < SEARCHLIGHT_COUNT; i++) {
        this.slX[i] = anchorX + this.slRelX[i];
        this.slZ[i] = anchorZ + this.slRelZ[i];
      }
      this.anchored = true;
    }

    for (let i = 0; i < SEARCHLIGHT_COUNT; i++) {
      let dx = this.slX[i] - anchorX;
      let dz = this.slZ[i] - anchorZ;
      let distSq = dx * dx + dz * dz;
      if (distSq > 1320 * 1320) {
        this.slX[i] = anchorX + this.slRelX[i];
        this.slZ[i] = anchorZ + this.slRelZ[i];
        dx = this.slX[i] - anchorX;
        dz = this.slZ[i] - anchorZ;
        distSq = dx * dx + dz * dz;
      }
      const distFade = Math.max(0.01, smoothstep(1320, 1080, Math.sqrt(distSq)));
      const ph = this.slPhase[i];
      const tiltX = this.slTiltXBase[i] + Math.sin(t * this.slFreqX[i] + ph) * this.slAmpX[i];
      const tiltZ = this.slTiltZBase[i] + Math.cos(t * this.slFreqZ[i] + ph * 1.37) * this.slAmpZ[i];

      this.pos.set(this.slX[i], this.slY[i], this.slZ[i]);
      this.euler.set(tiltX, 0, tiltZ);
      this.quat.setFromEuler(this.euler);
      this.scl.set(
        this.slWidthScale[i] * distFade,
        this.slHeightScale[i] * distFade,
        this.slWidthScale[i] * distFade,
      );
      this.mat.compose(this.pos, this.quat, this.scl);
      this.searchlightMesh.setMatrixAt(i, this.mat);
    }
    this.searchlightMesh.instanceMatrix.needsUpdate = true;
  }

  /** Cleanly releases GPU geometries and materials (preserves shared `createGlowTexture()` singleton). */
  dispose(): void {
    this.avHullMesh.geometry.dispose();
    (this.avHullMesh.material as THREE.Material).dispose();
    this.avGlowMesh.geometry.dispose();
    (this.avGlowMesh.material as THREE.Material).dispose();
    this.searchlightMesh.geometry.dispose();
    (this.searchlightMesh.material as THREE.Material).dispose();
  }
}
