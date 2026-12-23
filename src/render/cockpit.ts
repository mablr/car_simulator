import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { CarId } from '../physics/carSpec';
import { clamp, G, RPM, smoothstep } from '../physics/util';
import type { Vehicle } from '../physics/vehicle';

const MAX_WHEEL_RAD = 5.65; // ±324° lock-to-lock around the inclined steering column
const MAX_YOKE_RAD = 2.45; // ±140° responsive futuristic steer-by-wire Cyber-Yoke throw
const SHIFT_LED_COUNT = 10;

// Pre-cached speed, altitude & percent strings for zero-allocation per-frame canvas updates
const SPEED_STRINGS: readonly string[] = Array.from({ length: 500 }, (_, i) => String(i));
const ALT_STRINGS: readonly string[] = Array.from({ length: 400 }, (_, i) => `ALT ${String(i).padStart(3, '0')}m`);
const PCT_STRINGS: readonly string[] = Array.from({ length: 101 }, (_, i) => `${i}%`);
const GEAR_STRINGS: Record<number, string> = {
  [-1]: 'R',
  0: 'N',
  1: '1',
  2: '2',
  3: '3',
  4: '4',
  5: '5',
  6: '6',
  7: '7',
  8: '8',
};

export interface CockpitLayout {
  readonly carId: CarId;
  readonly isUrus: boolean;
  readonly isCybercab: boolean;
  /** Driver-eye position in road-level shell coordinates (`y = 0` on road). */
  readonly eyeShell: readonly [number, number, number];
  /** Steering wheel hub center in shell coordinates. */
  readonly wheelCenter: readonly [number, number, number];
  /** Steering column rake angle tilting wheel face upward toward driver, rad. */
  readonly wheelRake: number;
  readonly wheelRadius: number;
  readonly wheelFlatY: number;
  readonly wheelTubeR: number;
  /** Instrument cluster center in shell coordinates. */
  readonly clusterPos: readonly [number, number, number];
  readonly clusterWidth: number;
  readonly clusterHeight: number;
  readonly clusterTiltX: number;
  /** Center console cyber screen in shell coordinates. */
  readonly centerScreenPos: readonly [number, number, number];
  readonly centerScreenWidth: number;
  readonly centerScreenHeight: number;
  readonly centerScreenRot: readonly [number, number];
  /** Translucent windshield HUD projection in shell coordinates. */
  readonly hudPos: readonly [number, number, number];
  readonly hudWidth: number;
  readonly hudHeight: number;
  /** Cabin structural bounds in shell coordinates. */
  readonly halfWidth: number;
  readonly dashTopY: number;
  readonly dashFrontZ: number;
  readonly dashRearZ: number;
  readonly binnacleTopY: number;
  readonly roofHeaderY: number;
  readonly roofHeaderZ: number;
  readonly mirrorY: number;
  readonly mirrorZ: number;
  readonly defaultAccentHex: number;
  readonly topMarkerHex: number;
  readonly carTag: string;
}

const ALPINE_LAYOUT: CockpitLayout = {
  carId: 'alpine',
  isUrus: false,
  isCybercab: false,
  eyeShell: [0.28, 1.11, 0.08],
  wheelCenter: [0.28, 0.858, 0.565],
  wheelRake: 0.34,
  wheelRadius: 0.162,
  wheelFlatY: -0.136,
  wheelTubeR: 0.0145,
  clusterPos: [0.28, 0.878, 0.82],
  clusterWidth: 0.242,
  clusterHeight: 0.112,
  clusterTiltX: 0.26,
  centerScreenPos: [-0.06, 0.862, 0.82],
  centerScreenWidth: 0.168,
  centerScreenHeight: 0.105,
  centerScreenRot: [0.24, -0.34],
  hudPos: [0.28, 1.032, 0.90],
  hudWidth: 0.19,
  hudHeight: 0.068,
  halfWidth: 0.77,
  dashTopY: 0.916,
  dashFrontZ: 1.02,
  dashRearZ: 0.68,
  binnacleTopY: 0.974,
  roofHeaderY: 1.285,
  roofHeaderZ: 0.50,
  mirrorY: 1.256,
  mirrorZ: 0.53,
  defaultAccentHex: 0x00f0ff,
  topMarkerHex: 0x00f0ff,
  carTag: 'A110-2077',
};

const URUS_LAYOUT: CockpitLayout = {
  carId: 'urus',
  isUrus: true,
  isCybercab: false,
  eyeShell: [0.35, 1.445, 0.10],
  wheelCenter: [0.35, 1.180, 0.605],
  wheelRake: 0.34,
  wheelRadius: 0.172,
  wheelFlatY: -0.144,
  wheelTubeR: 0.016,
  clusterPos: [0.35, 1.196, 0.86],
  clusterWidth: 0.262,
  clusterHeight: 0.118,
  clusterTiltX: 0.26,
  centerScreenPos: [-0.05, 1.182, 0.86],
  centerScreenWidth: 0.195,
  centerScreenHeight: 0.122,
  centerScreenRot: [0.24, -0.36],
  hudPos: [0.35, 1.352, 0.96],
  hudWidth: 0.21,
  hudHeight: 0.074,
  halfWidth: 0.87,
  dashTopY: 1.158,
  dashFrontZ: 1.09,
  dashRearZ: 0.71,
  binnacleTopY: 1.296,
  roofHeaderY: 1.645,
  roofHeaderZ: 0.54,
  mirrorY: 1.616,
  mirrorZ: 0.57,
  defaultAccentHex: 0x00f0ff,
  topMarkerHex: 0xfcee0a,
  carTag: 'URUS-2077',
};

const CYBERCAB_LAYOUT: CockpitLayout = {
  carId: 'cybercab',
  isUrus: false,
  isCybercab: true,
  eyeShell: [0.30, 1.195, 0.08],
  wheelCenter: [0.30, 0.922, 0.56],
  wheelRake: 0.34,
  wheelRadius: 0.148,
  wheelFlatY: -0.102,
  wheelTubeR: 0.0155,
  clusterPos: [0.30, 0.946, 0.85],
  clusterWidth: 0.215,
  clusterHeight: 0.068,
  clusterTiltX: 0.24,
  centerScreenPos: [-0.065, 0.978, 0.80],
  centerScreenWidth: 0.365,
  centerScreenHeight: 0.184,
  centerScreenRot: [0.16, -0.34],
  hudPos: [0.30, 1.115, 0.92],
  hudWidth: 0.22,
  hudHeight: 0.080,
  halfWidth: 0.82,
  dashTopY: 0.955,
  dashFrontZ: 1.08,
  dashRearZ: 0.70,
  binnacleTopY: 0.992,
  roofHeaderY: 1.385,
  roofHeaderZ: 0.50,
  mirrorY: 1.354,
  mirrorZ: 0.53,
  defaultAccentHex: 0x00f0ff,
  topMarkerHex: 0xffd666,
  carTag: 'CYBERCAB-2077',
};

export function getCockpitLayout(carId: CarId): CockpitLayout {
  if (carId === 'urus') return URUS_LAYOUT;
  if (carId === 'cybercab') return CYBERCAB_LAYOUT;
  return ALPINE_LAYOUT;
}

// ---------------------------------------------------------------------------
// Indexed Geometry Builders (zero NaN, guaranteed outward normals, merge-ready)
// ---------------------------------------------------------------------------

function prepareForMerge(geo: THREE.BufferGeometry, keepColor: boolean): THREE.BufferGeometry {
  let g = geo;
  if (!g.index) {
    const count = g.attributes.position.count;
    const idx = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
    for (let i = 0; i < count; i++) idx[i] = i;
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  if (g.attributes.uv) g.deleteAttribute('uv');
  if (keepColor && !g.attributes.color) {
    const c = new Float32Array(g.attributes.position.count * 3);
    c.fill(1);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  } else if (!keepColor && g.attributes.color) {
    g.deleteAttribute('color');
  }
  return g;
}

function paintVertexColor(geo: THREE.BufferGeometry, r: number, g: number, b: number): THREE.BufferGeometry {
  const count = geo.attributes.position.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = r;
    arr[i * 3 + 1] = g;
    arr[i * 3 + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function paintVertexHex(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const col = new THREE.Color(hex);
  return paintVertexColor(geo, col.r, col.g, col.b);
}

function mergeParts(parts: THREE.BufferGeometry[], keepColor = false): THREE.BufferGeometry {
  const prepped = parts.map((p) => prepareForMerge(p, keepColor));
  const merged = mergeGeometries(prepped, false);
  for (const p of prepped) p.dispose();
  if (!merged) throw new Error('Cockpit mergeGeometries failed');
  return merged;
}

function boxAt(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

/** Smooth swept tube along a 3D polyline with elliptical cross-section (for A-pillars, neon strips, roof bow). */
function createTubePath(
  pts: readonly [number, number, number][],
  rx: number,
  ry: number,
  radialSegs = 8,
): THREE.BufferGeometry {
  const n = pts.length;
  const pos: number[] = [];
  const idx: number[] = [];
  const pPrev = new THREE.Vector3();
  const pNext = new THREE.Vector3();
  const tang = new THREE.Vector3();
  const upRef = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();

  for (let i = 0; i < n; i++) {
    const [px, py, pz] = pts[i];
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(n - 1, i + 1);
    pPrev.set(pts[i0][0], pts[i0][1], pts[i0][2]);
    pNext.set(pts[i1][0], pts[i1][1], pts[i1][2]);
    tang.subVectors(pNext, pPrev);
    if (tang.lengthSq() < 1e-10) tang.set(0, 0, 1);
    else tang.normalize();

    if (Math.abs(tang.y) > 0.92) upRef.set(0, 0, 1);
    else upRef.set(0, 1, 0);
    side.crossVectors(upRef, tang).normalize();
    up.crossVectors(tang, side).normalize();

    for (let j = 0; j < radialSegs; j++) {
      const a = (j / radialSegs) * Math.PI * 2;
      const ca = Math.cos(a) * rx;
      const sa = Math.sin(a) * ry;
      pos.push(
        px + side.x * ca + up.x * sa,
        py + side.y * ca + up.y * sa,
        pz + side.z * ca + up.z * sa,
      );
    }
  }

  for (let i = 0; i < n - 1; i++) {
    const r0 = i * radialSegs;
    const r1 = (i + 1) * radialSegs;
    for (let j = 0; j < radialSegs; j++) {
      const jn = (j + 1) % radialSegs;
      idx.push(r0 + j, r1 + j, r0 + jn, r0 + jn, r1 + j, r1 + jn);
    }
  }

  // End caps
  const startCenter = pos.length / 3;
  pos.push(pts[0][0], pts[0][1], pts[0][2]);
  const endCenter = pos.length / 3;
  pos.push(pts[n - 1][0], pts[n - 1][1], pts[n - 1][2]);
  const lastRing = (n - 1) * radialSegs;
  for (let j = 0; j < radialSegs; j++) {
    const jn = (j + 1) % radialSegs;
    idx.push(startCenter, jn, j);
    idx.push(endCenter, lastRing + j, lastRing + jn);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Sample steering wheel rim centerline point (x, y) in wheel-local plane for angle `a` (0 = 12-o'clock top). */
function sampleRimXY(angleFromTop: number, radius: number, flatY: number, isHex: boolean): [number, number] {
  const s = Math.sin(angleFromTop);
  const c = Math.cos(angleFromTop);
  let r = radius;
  if (isHex) {
    // Lamborghini hexagonal/octagonal flat-shoulder contour: subtle faceted ridges at ±52° and ±128°
    const hexMod = 1 + 0.042 * Math.cos(angleFromTop * 6);
    r *= hexMod;
  }
  let x = s * r;
  let y = c * r;
  if (y < flatY) {
    // Smooth D-shape / flat-bottom transition
    const blend = smoothstep(flatY - 0.04, flatY, y);
    y = flatY + (y - flatY) * blend * 0.25;
  }
  return [x, y];
}

/** Sculpted closed flat-bottom steering wheel rim with ergonomic 9-and-3 thumb swells. */
function createSteeringRim(
  radius: number,
  flatY: number,
  tubeR: number,
  isHex: boolean,
  segs = 44,
  radialSegs = 10,
): THREE.BufferGeometry {
  const ringPts: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    ringPts.push(sampleRimXY(a, radius, flatY, isHex));
  }

  const pos: number[] = [];
  const idx: number[] = [];

  for (let i = 0; i < segs; i++) {
    const [px, py] = ringPts[i];
    const [ax, ay] = ringPts[(i - 1 + segs) % segs];
    const [bx, by] = ringPts[(i + 1) % segs];
    let tx = bx - ax;
    let ty = by - ay;
    const tLen = Math.hypot(tx, ty) || 1;
    tx /= tLen;
    ty /= tLen;
    // Outward radial normal in XY plane (since i advances clockwise from +Y toward +X, outward is (-ty, tx))
    let nx = ty;
    let ny = -tx;
    if (nx * px + ny * py < 0) {
      nx = -nx;
      ny = -ny;
    }

    // Ergonomic thumb swell near 10-and-2 / 9-and-3 positions
    const a = (i / segs) * Math.PI * 2;
    const horiz = Math.abs(Math.sin(a));
    const upperMid = Math.max(0, Math.cos(a) + 0.15);
    const gripScale = 1 + 0.18 * horiz * horiz * Math.min(1, upperMid * 1.4);
    const rx = tubeR * gripScale;
    const rz = tubeR * (0.94 + 0.12 * horiz * horiz);

    for (let j = 0; j < radialSegs; j++) {
      const phi = (j / radialSegs) * Math.PI * 2;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      pos.push(px + nx * cp * rx, py + ny * cp * rx, sp * rz);
    }
  }

  for (let i = 0; i < segs; i++) {
    const iNext = (i + 1) % segs;
    const r0 = i * radialSegs;
    const r1 = iNext * radialSegs;
    for (let j = 0; j < radialSegs; j++) {
      const jn = (j + 1) % radialSegs;
      idx.push(r0 + j, r0 + jn, r1 + j, r0 + jn, r1 + jn, r1 + j);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Sculpted dashboard instrument binnacle hood arching cleanly over the digital cluster. */
function createBinnacleArch(
  cx: number,
  baseY: number,
  topY: number,
  zRear: number,
  zFront: number,
  halfW: number,
  isHex: boolean,
): THREE.BufferGeometry {
  // Profile points from left skirt up over brow to right skirt
  const profile: [number, number][] = isHex
    ? [
        [halfW * 1.08, baseY],
        [halfW * 0.96, baseY + (topY - baseY) * 0.58],
        [halfW * 0.64, topY],
        [0, topY + 0.008],
        [-halfW * 0.64, topY],
        [-halfW * 0.96, baseY + (topY - baseY) * 0.58],
        [-halfW * 1.08, baseY],
      ]
    : [
        [halfW * 1.04, baseY],
        [halfW * 0.98, baseY + (topY - baseY) * 0.48],
        [halfW * 0.78, baseY + (topY - baseY) * 0.84],
        [halfW * 0.42, topY],
        [0, topY + 0.010],
        [-halfW * 0.42, topY],
        [-halfW * 0.78, baseY + (topY - baseY) * 0.84],
        [-halfW * 0.98, baseY + (topY - baseY) * 0.48],
        [-halfW * 1.04, baseY],
      ];

  const thick = 0.018;
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < profile.length - 1; i++) {
    const [x0, y0] = profile[i];
    const [x1, y1] = profile[i + 1];
    const segLen = Math.hypot(x1 - x0, y1 - y0);
    const angle = Math.atan2(y1 - y0, x1 - x0);
    const depth = zFront - zRear;
    const mx = cx + (x0 + x1) * 0.5;
    const my = (y0 + y1) * 0.5;
    const mz = (zRear + zFront) * 0.5;
    const seg = new THREE.BoxGeometry(segLen + 0.012, thick, depth);
    seg.rotateZ(angle);
    seg.translate(mx, my, mz);
    parts.push(seg);
  }
  return mergeParts(parts, false);
}

/** Build the glowing 12-o'clock marker + center hub emblem + 10 dynamic F1 shift-light / VTOL flight LED jewels in ONE mesh. */
function createWheelEmissiveAssembly(layout: CockpitLayout): {
  geometry: THREE.BufferGeometry;
  ledRanges: { start: number; count: number }[];
} {
  const parts: THREE.BufferGeometry[] = [];
  const { wheelRadius: R, wheelFlatY: flatY, wheelTubeR: tR, isUrus, isCybercab, topMarkerHex } = layout;

  if (isCybercab) {
    // 1. Sleek glowing gold/cyan lower Cyber-Yoke accent bar & horn tip markers
    const lowerBar = createTubePath(
      [
        [0.095, flatY + 0.004, -tR * 0.92],
        [0.045, flatY - 0.002, -tR * 0.96],
        [0, flatY - 0.003, -tR * 0.98],
        [-0.045, flatY - 0.002, -tR * 0.96],
        [-0.095, flatY + 0.004, -tR * 0.92],
      ],
      0.0036,
      0.0036,
      6,
    );
    paintVertexHex(lowerBar, 0x00f0ff);
    parts.push(lowerBar);

    for (const s of [-1, 1]) {
      const tipAccent = boxAt(0.016, 0.0045, 0.005, s * 0.140, 0.062, -tR * 0.85, 0, 0, s * 0.25);
      paintVertexHex(tipAccent, topMarkerHex);
      parts.push(tipAccent);
    }

    // 2. Center Cyber-Yoke brushed-gold delta chevron emblem on hub face
    const hubFaceZ = -0.024;
    const barTop = boxAt(0.032, 0.0042, 0.003, 0, 0.011, hubFaceZ);
    const stem = boxAt(0.0052, 0.024, 0.003, 0, -0.003, hubFaceZ);
    const wingL = boxAt(0.015, 0.0032, 0.003, 0.010, 0.005, hubFaceZ, 0, 0, -0.35);
    const wingR = boxAt(0.015, 0.0032, 0.003, -0.010, 0.005, hubFaceZ, 0, 0, 0.35);
    for (const p of [barTop, stem, wingL, wingR]) {
      paintVertexHex(p, 0xffd666);
      parts.push(p);
    }

    // 3. 10 dynamic VTOL Flight / Speed LED jewels across the upper chamfer brow of the Cyber-Yoke hub
    let vertexCursor = 0;
    for (const p of parts) vertexCursor += p.attributes.position.count;
    const ledRanges: { start: number; count: number }[] = [];
    for (let i = 0; i < SHIFT_LED_COUNT; i++) {
      const t = i / (SHIFT_LED_COUNT - 1);
      const lx = (0.5 - t) * 0.104; // +0.052 (driver left) .. -0.052 (driver right)
      const ly = 0.033 - Math.abs(t - 0.5) * 0.006;
      const led = new THREE.BoxGeometry(0.0082, 0.0046, 0.005);
      led.translate(lx, ly, -0.024);
      paintVertexColor(led, 0.05, 0.08, 0.12);
      const vCount = led.attributes.position.count;
      ledRanges.push({ start: vertexCursor, count: vCount });
      vertexCursor += vCount;
      parts.push(led);
    }

    const geometry = mergeParts(parts, true);
    (geometry.attributes.color as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
    return { geometry, ledRanges };
  }

  // 1. Glowing 12-o'clock racing top marker stripe hugging the rim
  const markerPts: [number, number, number][] = [];
  for (let i = -3; i <= 3; i++) {
    const a = (i / 3) * 0.095;
    const [mx, my] = sampleRimXY(a, R, flatY, isUrus);
    markerPts.push([mx, my, 0]);
  }
  const topMarker = createTubePath(markerPts, tR * 1.09, tR * 1.09, 10);
  paintVertexHex(topMarker, topMarkerHex);
  parts.push(topMarker);

  // 2. Glowing center hub cyber emblem (strictly proud of hubTrim on driver-facing -Z side)
  const hubFaceZ = isUrus ? -0.026 : -0.024;
  if (isUrus) {
    // Lamborghini cyber-yellow hexagonal shield outline + V-chevron core
    const shieldRing = new THREE.RingGeometry(0.017, 0.0225, 6);
    shieldRing.rotateY(Math.PI);
    shieldRing.rotateZ(Math.PI / 6);
    shieldRing.translate(0, 0.002, hubFaceZ);
    paintVertexHex(shieldRing, 0xfcee0a);
    parts.push(shieldRing);

    const vLeft = boxAt(0.014, 0.0036, 0.003, 0.0045, 0.001, hubFaceZ, 0, 0, -0.78);
    const vRight = boxAt(0.014, 0.0036, 0.003, -0.0045, 0.001, hubFaceZ, 0, 0, 0.78);
    paintVertexHex(vLeft, 0xfcee0a);
    paintVertexHex(vRight, 0xfcee0a);
    parts.push(vLeft, vRight);
  } else {
    // Alpine cyber-cyan glowing ring + stylized 'A' chevron
    const ring = new THREE.RingGeometry(0.016, 0.0205, 24);
    ring.rotateY(Math.PI);
    ring.translate(0, 0, hubFaceZ);
    paintVertexHex(ring, 0x00f0ff);
    parts.push(ring);

    // Upright glowing Alpine 'A' (+X is driver-left: left leg slants up-right with rz=-1.08, right leg up-left with rz=+1.08)
    const aLeft = boxAt(0.018, 0.0034, 0.003, 0.0045, 0.0005, hubFaceZ, 0, 0, -1.08);
    const aRight = boxAt(0.018, 0.0034, 0.003, -0.0045, 0.0005, hubFaceZ, 0, 0, 1.08);
    const aBar = boxAt(0.014, 0.003, 0.003, 0, -0.0025, hubFaceZ);
    paintVertexHex(aLeft, 0x00f0ff);
    paintVertexHex(aRight, 0x00f0ff);
    paintVertexHex(aBar, 0x00f0ff);
    parts.push(aLeft, aRight, aBar);
  }

  // 3. 10 integrated F1/Cyberpunk shift-light LED jewels arrayed across top rim (left -> right from driver POV: +X -> -X)
  let vertexCursor = 0;
  for (const p of parts) vertexCursor += p.attributes.position.count;

  const ledRanges: { start: number; count: number }[] = [];
  for (let i = 0; i < SHIFT_LED_COUNT; i++) {
    // Angle from +0.44 rad (driver left, +X) to -0.44 rad (driver right, -X), skipping tiny center gap at 12h stripe
    const t = i / (SHIFT_LED_COUNT - 1); // 0..1
    const rawAngle = (0.5 - t) * 0.88; // +0.44 .. -0.44
    const angle = rawAngle >= 0 ? rawAngle + 0.065 : rawAngle - 0.065;
    const [lx, ly] = sampleRimXY(angle, R - tR * 0.12, flatY, isUrus);
    const led = new THREE.BoxGeometry(0.0085, 0.0048, 0.005);
    led.rotateZ(-angle);
    led.translate(lx, ly, -(tR * 1.04));
    paintVertexColor(led, 0.05, 0.08, 0.12);
    const vCount = led.attributes.position.count;
    ledRanges.push({ start: vertexCursor, count: vCount });
    vertexCursor += vCount;
    parts.push(led);
  }

  const geometry = mergeParts(parts, true);
  (geometry.attributes.color as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
  return { geometry, ledRanges };
}

/** Build the sculpted steering wheel / Cyber-Yoke grip + spokes + hub (vertex-colored for alcantara + titanium/gold contrast). */
function createSteeringWheelGrip(layout: CockpitLayout): THREE.BufferGeometry {
  const { wheelRadius: R, wheelFlatY: flatY, wheelTubeR: tR, isUrus, isCybercab } = layout;
  const parts: THREE.BufferGeometry[] = [];

  if (isCybercab) {
    // Sleek futuristic open-top flat-bottom Tesla Cyber-Yoke (zero gauge/windshield obstruction!)
    const yokeRim = createTubePath(
      [
        [0.136, 0.066, 0.002],
        [0.149, 0.042, -0.002],
        [0.153, 0.006, -0.004],
        [0.148, -0.040, -0.002],
        [0.126, -0.084, 0.0],
        [0.084, flatY + 0.002, 0.0],
        [0.0, flatY, 0.0],
        [-0.084, flatY + 0.002, 0.0],
        [-0.126, -0.084, 0.0],
        [-0.148, -0.040, -0.002],
        [-0.153, 0.006, -0.004],
        [-0.149, 0.042, -0.002],
        [-0.136, 0.066, 0.002],
      ],
      tR * 1.05,
      tR * 0.96,
      10,
    );
    paintVertexColor(yokeRim, 0.13, 0.15, 0.20);
    parts.push(yokeRim);

    // Sculpted chamfered matte-obsidian trapezoidal yoke center boss
    const boss = boxAt(0.118, 0.072, 0.038, 0, -0.002, 0.002);
    paintVertexColor(boss, 0.11, 0.13, 0.18);
    parts.push(boss);

    // Brushed metallic Champagne-Gold center bezel brow & horizontal yoke wing spokes
    const brow = boxAt(0.122, 0.011, 0.042, 0, 0.036, 0.001);
    paintVertexColor(brow, 0.78, 0.67, 0.42);
    parts.push(brow);

    for (const s of [-1, 1]) {
      const spoke = boxAt(0.095, 0.024, 0.014, s * 0.096, -0.008, 0.003, 0, 0, s * -0.08);
      paintVertexColor(spoke, 0.78, 0.67, 0.42);
      parts.push(spoke);

      // Matte-black capacitive thumb scroll wheel pod
      const pod = boxAt(0.026, 0.028, 0.018, s * 0.082, -0.006, -0.004, 0, 0, s * -0.08);
      paintVertexColor(pod, 0.08, 0.10, 0.15);
      parts.push(pod);

      // Lower chamfered gold bridge strut into flat bottom bar
      const strut = boxAt(0.016, 0.062, 0.014, s * 0.034, -0.068, 0.002, 0, 0, s * 0.18);
      paintVertexColor(strut, 0.76, 0.65, 0.40);
      parts.push(strut);
    }

    return mergeParts(parts, true);
  }

  // Perforated dark alcantara/carbon grip rim
  const rim = createSteeringRim(R, flatY, tR, isUrus, 44, 10);
  paintVertexColor(rim, 0.14, 0.16, 0.21);
  parts.push(rim);

  // Sculpted dark center hub boss
  const hub = isUrus
    ? new THREE.CylinderGeometry(0.044, 0.052, 0.044, 6).rotateX(Math.PI / 2).rotateZ(Math.PI / 6)
    : new THREE.CylinderGeometry(0.042, 0.048, 0.040, 24).rotateX(Math.PI / 2);
  paintVertexColor(hub, 0.13, 0.16, 0.22);
  parts.push(hub);

  // Metallic center bezel ring
  const hubTrim = isUrus
    ? new THREE.CylinderGeometry(0.036, 0.039, 0.046, 6).rotateX(Math.PI / 2).rotateZ(Math.PI / 6)
    : new THREE.CylinderGeometry(0.033, 0.036, 0.042, 24).rotateX(Math.PI / 2);
  paintVertexColor(hubTrim, 0.42, 0.48, 0.56);
  parts.push(hubTrim);

  // Horizontal side spokes (9h & 3h) — brushed titanium + dark thumb control pods
  const spokeSpan = R - 0.048;
  for (const s of [-1, 1]) {
    const spoke = boxAt(spokeSpan, isUrus ? 0.028 : 0.022, 0.015, s * (0.042 + spokeSpan * 0.5), -0.004, 0.002, 0, 0, s * -0.08);
    paintVertexColor(spoke, 0.48, 0.55, 0.65);
    parts.push(spoke);

    const pod = boxAt(0.028, 0.032, 0.019, s * (0.068), -0.004, -0.004, 0, 0, s * -0.08);
    paintVertexColor(pod, 0.10, 0.13, 0.18);
    parts.push(pod);
  }

  // Sculpted split 6-o'clock lower sport spoke (leaving the entire upper half 100% open!)
  const lowerLen = Math.abs(flatY) - 0.038;
  for (const s of [-1, 1]) {
    const strut = boxAt(0.015, lowerLen, 0.014, s * 0.020, -(0.038 + lowerLen * 0.5), 0.002, 0, 0, s * 0.12);
    paintVertexColor(strut, 0.46, 0.53, 0.62);
    parts.push(strut);
  }

  return mergeParts(parts, true);
}

/** Build rocker-style twin metallic shift / flight-trim paddles (1 draw call, pivots smoothly left/right on shifts!). */
function createShiftPaddles(layout: CockpitLayout): THREE.BufferGeometry {
  const { isUrus, isCybercab } = layout;
  const parts: THREE.BufferGeometry[] = [];
  const pH = isUrus ? 0.098 : isCybercab ? 0.068 : 0.082;
  const pW = isUrus ? 0.030 : isCybercab ? 0.022 : 0.024;
  const px = isUrus ? 0.104 : isCybercab ? 0.092 : 0.096;
  const py = isCybercab ? 0.002 : 0.022;
  const pz = 0.032; // cleanly behind steering wheel spokes

  for (const s of [-1, 1]) {
    const blade = boxAt(pW, pH, 0.0055, s * px, py, pz, 0.08, s * -0.18, s * -0.10);
    parts.push(blade);
    const arm = boxAt(px * 0.62, 0.016, 0.006, s * (px * 0.55), py - 0.014, pz + 0.008);
    parts.push(arm);
  }
  return mergeParts(parts, false);
}

/** Transform a local geometry by exact Euler(rx, ry, 0, 'YXZ') + translation (used for display housings/bezels). */
function placeLocal(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0): THREE.BufferGeometry {
  if (rx) geo.rotateX(rx);
  if (ry) geo.rotateY(ry);
  geo.translate(x, y, z);
  return geo;
}

/** Build the sculpted matte-carbon dashboard, binnacle cowl, A-pillars, roof header, center bridge, doors & mirror housing. */
function buildCabinCarbonShell(layout: CockpitLayout): THREE.BufferGeometry {
  const {
    isUrus,
    isCybercab,
    halfWidth: W,
    dashTopY,
    dashFrontZ,
    dashRearZ,
    binnacleTopY,
    roofHeaderY,
    roofHeaderZ,
    mirrorY,
    mirrorZ,
    wheelCenter: [wx, wy, wz],
    clusterPos: [cx, cy, cz],
    centerScreenPos: [sx, sy, sz],
  } = layout;

  const parts: THREE.BufferGeometry[] = [];
  const dashBackStartZ = isCybercab ? Math.max(cz + 0.045, sz + 0.092) : cz + 0.036; // strictly behind all 3D display planes!
  const topDeckDepth = Math.max(0.08, dashFrontZ - dashBackStartZ);
  const topDeckMidZ = (dashFrontZ + dashBackStartZ) * 0.5;
  const fullDepth = dashFrontZ - dashRearZ;
  const fullMidZ = (dashFrontZ + dashRearZ) * 0.5;
  const screenBottomY = Math.min(cy - layout.clusterHeight * 0.5, sy - layout.centerScreenHeight * 0.5) - 0.018;

  if (isCybercab) {
    // Ultra-clean futuristic Tesla Cybercab floating obsidian dash wing (100% panoramic view, 0 screen occlusion!)
    // (a) Forward upper cowl deck running cleanly behind screens to panoramic windshield base
    parts.push(boxAt(W * 1.96, 0.040, topDeckDepth, 0, dashTopY - 0.028, topDeckMidZ, 0.05));
    // (b) Sleek full-width cantilevered lower dash wing strictly BELOW both screens
    parts.push(boxAt(W * 1.94, 0.058, fullDepth * 0.90, 0, screenBottomY - 0.028, fullMidZ + 0.02, 0.02));
    // (c) Lower knee-bolster fascia & solid footwell baffle (zero light/road bleed!)
    parts.push(boxAt(W * 1.88, 0.22, fullDepth * 0.72, 0, screenBottomY - 0.145, fullMidZ + 0.06, -0.06));
    parts.push(boxAt(W * 1.86, 0.36, 0.04, 0, screenBottomY - 0.28, dashFrontZ - 0.02));
    parts.push(boxAt(W * 1.80, 0.04, 0.92, 0, screenBottomY - 0.42, dashRearZ - 0.38));

    // Recessed minimal display backings strictly behind display planes (+Z)
    const clusterBack = new THREE.BoxGeometry(layout.clusterWidth + 0.024, layout.clusterHeight + 0.022, 0.022);
    clusterBack.translate(0, 0, 0.018);
    parts.push(placeLocal(clusterBack, cx, cy, cz, layout.clusterTiltX, 0));

    // Sleek cantilevered pedestal behind giant panoramic center touchscreen
    parts.push(boxAt(0.085, 0.14, 0.075, sx + 0.015, sy - 0.095, sz + 0.055));
  } else {
    // 1. Wrap-around Upper Dashboard Deck (3 non-overlapping zones so cluster & center screen are 100% unobstructed!)
    // (a) Forward cowl shelf behind screens running cleanly to the windshield base
    parts.push(boxAt(W * 1.96, 0.044, topDeckDepth, 0, dashTopY - 0.022, topDeckMidZ, 0.06));
    // (b) Left outer driver-side dash shoulder (outside cluster binnacle)
    const leftEdgeIn = cx + layout.clusterWidth * 0.54;
    const leftSpan = Math.max(0.08, W - leftEdgeIn);
    parts.push(boxAt(leftSpan, 0.055, fullDepth, leftEdgeIn + leftSpan * 0.5, dashTopY - 0.028, fullMidZ, 0.05));
    // (c) Right passenger-side dash wing (to the right of center screen)
    const rightEdgeIn = sx - layout.centerScreenWidth * 0.56;
    const rightSpan = Math.max(0.12, W + rightEdgeIn);
    parts.push(boxAt(rightSpan, 0.055, fullDepth, -W + rightSpan * 0.5, dashTopY - 0.028, fullMidZ, 0.05));
    // (d) Lower knee-bolster dashboard fascia strictly BELOW both screens
    parts.push(boxAt(W * 1.88, 0.22, fullDepth * 0.82, 0, screenBottomY - 0.11, fullMidZ + 0.02, -0.08));

    // Dark cowl bulkhead & footwell baffle (prevents any road/light bleed underneath dash)
    parts.push(boxAt(W * 1.86, 0.36, 0.04, 0, screenBottomY - 0.26, dashFrontZ - 0.02));
    parts.push(boxAt(W * 1.80, 0.04, 0.90, 0, screenBottomY - 0.40, dashRearZ - 0.38));

    // 2. Sculpted Instrument Cluster Binnacle Cowl (curved Alpine / hexagonal Lamborghini Urus!)
    parts.push(
      createBinnacleArch(
        cx,
        screenBottomY - 0.01,
        binnacleTopY,
        cz - 0.065,
        cz + 0.065,
        layout.clusterWidth * 0.64,
        isUrus,
      ),
    );
    // Dark recessed cluster backing plate strictly behind cluster plane (+0.020 local Z)
    const clusterBack = new THREE.BoxGeometry(layout.clusterWidth + 0.032, layout.clusterHeight + 0.028, 0.026);
    clusterBack.translate(0, 0, 0.020);
    parts.push(placeLocal(clusterBack, cx, cy, cz, layout.clusterTiltX, 0));
  }

  // 3. Steering column shroud aligned cleanly along the exact wheel rake axis (sloping down-forward below cluster!)
  const colLen = Math.max(0.16, cz - wz + 0.02);
  const col = new THREE.CylinderGeometry(0.032, 0.038, colLen, 14);
  col.rotateX(Math.PI / 2 + layout.wheelRake);
  const colStartZ = wz + 0.028;
  col.translate(
    wx,
    wy - 0.010 - Math.sin(layout.wheelRake) * colLen * 0.5,
    colStartZ + Math.cos(layout.wheelRake) * colLen * 0.5,
  );
  parts.push(col);

  // 4. Sculpted Center Bridge Console (sloped Alpine floating bridge / muscular Lamborghini jet-fighter tunnel)
  const consoleW = isUrus ? 0.28 : 0.21;
  const consoleTopY = screenBottomY - 0.05;
  // Center-screen housing strictly behind screen plane (+0.024 local Z)
  const screenBack = new THREE.BoxGeometry(layout.centerScreenWidth + 0.036, layout.centerScreenHeight + 0.036, 0.036);
  screenBack.translate(0, 0, 0.024);
  parts.push(placeLocal(screenBack, sx, sy, sz, layout.centerScreenRot[0], layout.centerScreenRot[1]));
  // Sloping bridge spine running from dash back between the seats
  parts.push(boxAt(consoleW, 0.16, 0.94, -0.02, consoleTopY - 0.08, dashRearZ - 0.36, 0.16));
  // Lower side knee bolsters hugging center tunnel
  for (const s of [-1, 1]) {
    parts.push(boxAt(0.042, 0.14, 0.56, -0.02 + s * (consoleW * 0.52), consoleTopY - 0.06, dashRearZ - 0.18, 0.14));
  }

  // Urus signature Tamburo / ANIMA drive-mode selector plinth on the center console!
  if (isUrus) {
    parts.push(boxAt(0.19, 0.052, 0.22, -0.02, consoleTopY + 0.015, dashRearZ - 0.12, 0.22));
  }

  // 5. Sleek Contoured Interior A-Pillars (bases plunged solidly into dash/door sills, tops joined flush into roof header!)
  const pillarRx = isUrus ? 0.026 : 0.022;
  const pillarRy = isUrus ? 0.030 : 0.025;
  const topW = W - 0.155;
  for (const s of [-1, 1]) {
    const xBase = s * (W - 0.012);
    const xMid = s * (W - 0.062);
    const xTop = s * topW;
    const yBase = dashTopY - 0.08;
    const yMid = (dashTopY + roofHeaderY) * 0.51;
    const yTop = roofHeaderY - 0.022;
    const zBase = dashFrontZ - 0.05;
    const zMid = (zBase + roofHeaderZ) * 0.52;
    const zTop = roofHeaderZ + 0.02;
    parts.push(
      createTubePath(
        [
          [xBase, yBase, zBase],
          [xBase, dashTopY + 0.01, zBase - 0.01],
          [xMid, yMid, zMid],
          [xTop, yTop, zTop],
          [xTop * 0.96, roofHeaderY + 0.012, roofHeaderZ - 0.02],
        ],
        pillarRx,
        pillarRy,
        8,
      ),
    );
    // Upper roof side cant-rail running cleanly back behind driver's head
    parts.push(
      createTubePath(
        [
          [xTop, yTop, zTop],
          [xTop * 0.99, roofHeaderY + 0.005, 0.06],
          [xTop * 0.98, roofHeaderY - 0.010, -0.52],
        ],
        pillarRx * 1.15,
        pillarRy * 1.1,
        8,
      ),
    );
    // Solid angled side cant-rail skirt sealing outer roof corner (0 sky bleed when free-looking!)
    parts.push(boxAt(0.18, 0.048, 1.12, s * (topW + 0.025), roofHeaderY + 0.002, roofHeaderZ - 0.50, 0, 0, s * -0.22));
  }

  // 6. Contoured Roof Header + Fully Sealed Dark Headliner Canopy (ZERO gap/slit above windshield!)
  parts.push(
    createTubePath(
      [
        [topW + 0.01, roofHeaderY - 0.024, roofHeaderZ + 0.025],
        [topW * 0.52, roofHeaderY - 0.004, roofHeaderZ + 0.008],
        [0, roofHeaderY + 0.002, roofHeaderZ],
        [-topW * 0.52, roofHeaderY - 0.004, roofHeaderZ + 0.008],
        [-(topW + 0.01), roofHeaderY - 0.024, roofHeaderZ + 0.025],
      ],
      0.032,
      0.024,
      8,
    ),
  );
  // Continuous solid dark interior headliner canopy overlapping flush into the front roof header (z = roofHeaderZ + 0.03 -> -0.58)
  const canopyFrontZ = roofHeaderZ + 0.032;
  const canopyBackZ = -0.58;
  const canopyDepth = canopyFrontZ - canopyBackZ;
  parts.push(boxAt(W * 2.18, 0.044, canopyDepth, 0, roofHeaderY + 0.016, (canopyFrontZ + canopyBackZ) * 0.5));
  // Front sloped visor valence sealing the arch curve down onto the curved header tube
  parts.push(boxAt(topW * 2.04, 0.038, 0.10, 0, roofHeaderY + 0.004, roofHeaderZ - 0.015));

  // 7. Overhead Cyber Rearview Mirror solidly mounted via continuous stalk INTO the roof header (0 gap!)
  parts.push(boxAt(0.165, 0.032, 0.022, 0, mirrorY, mirrorZ, 0.06));
  const stalkTopY = roofHeaderY + 0.018;
  const stalkBotY = mirrorY + 0.008;
  const stalkH = stalkTopY - stalkBotY;
  parts.push(boxAt(0.018, stalkH + 0.012, 0.024, 0, (stalkTopY + stalkBotY) * 0.5, (mirrorZ + roofHeaderZ) * 0.5, -0.32));
  // Ceiling mount boss anchoring stalk flush into roof header
  parts.push(boxAt(0.056, 0.026, 0.064, 0, roofHeaderY - 0.002, roofHeaderZ + 0.006));

  // 8. Left & Right Interior Door Waist Cards & Angled Armrests (immersive 110° side free-look!)
  for (const s of [-1, 1]) {
    const dx = s * (W + 0.015);
    parts.push(boxAt(0.065, 0.24, 1.24, dx, dashTopY - 0.12, 0.28, 0, 0, s * 0.08));
    parts.push(boxAt(0.085, 0.045, 0.78, dx - s * 0.025, dashTopY - 0.19, 0.22));
  }

  return mergeParts(parts, false);
}

/** Build brushed metallic gunmetal/titanium/gold interior trims, vent rings, struts & mirror face (1 draw call). */
function buildCabinMetallicTrim(layout: CockpitLayout): THREE.BufferGeometry {
  const {
    isUrus,
    isCybercab,
    halfWidth: W,
    dashTopY,
    dashRearZ,
    binnacleTopY,
    mirrorY,
    mirrorZ,
    clusterPos: [cx, cy, cz],
    centerScreenPos: [sx, sy, sz],
  } = layout;

  const parts: THREE.BufferGeometry[] = [];

  // 1. Metallic instrument cluster outer bezel frame (in exact cluster-local plane, zero overlap!)
  const bw = layout.clusterWidth + 0.014;
  const bh = layout.clusterHeight + 0.014;
  for (const syOff of [bh * 0.5, -bh * 0.5]) {
    const bar = new THREE.BoxGeometry(bw, 0.007, 0.010);
    bar.translate(0, syOff, 0.002);
    parts.push(placeLocal(bar, cx, cy, cz, layout.clusterTiltX, 0));
  }
  for (const sxOff of [bw * 0.5, -bw * 0.5]) {
    const side = new THREE.BoxGeometry(0.007, bh, 0.010);
    side.translate(sxOff, 0, 0.002);
    parts.push(placeLocal(side, cx, cy, cz, layout.clusterTiltX, 0));
  }

  // 2. Center screen metallic chamfer bezel & console structural bridge rails (in exact screen-local plane!)
  const sw = layout.centerScreenWidth + 0.014;
  const sh = layout.centerScreenHeight + 0.014;
  for (const syOff of [sh * 0.5, -sh * 0.5]) {
    const bar = new THREE.BoxGeometry(sw, 0.007, 0.010);
    bar.translate(0, syOff, 0.002);
    parts.push(placeLocal(bar, sx, sy, sz, layout.centerScreenRot[0], layout.centerScreenRot[1]));
  }
  for (const sxOff of [sw * 0.5, -sw * 0.5]) {
    const side = new THREE.BoxGeometry(0.007, sh, 0.010);
    side.translate(sxOff, 0, 0.002);
    parts.push(placeLocal(side, sx, sy, sz, layout.centerScreenRot[0], layout.centerScreenRot[1]));
  }

  // Twin side metallic rails framing the center bridge console
  const railW = isUrus ? 0.145 : isCybercab ? 0.115 : 0.11;
  const railY = isUrus ? dashTopY - 0.155 : isCybercab ? dashTopY - 0.175 : dashTopY - 0.165;
  for (const s of [-1, 1]) {
    parts.push(boxAt(0.012, 0.020, 0.84, -0.02 + s * railW, railY, dashRearZ - 0.34, 0.16));
  }

  if (isCybercab) {
    // Sweeping full-width brushed Champagne-Gold floating dash wing accent bar (strictly below screens!)
    const wingY = Math.min(cy - layout.clusterHeight * 0.5, sy - layout.centerScreenHeight * 0.5) - 0.026;
    parts.push(boxAt(W * 1.90, 0.014, 0.022, 0, wingY, dashRearZ + 0.02));
    // Sculpted brushed-gold butterfly door blades
    for (const s of [-1, 1]) {
      parts.push(boxAt(0.014, 0.022, 0.72, s * (W - 0.028), dashTopY - 0.115, 0.24));
    }
  } else {
    // 3. Sculpted Side Air Vent Bezels (round turbine rings on Alpine / hexagonal Lamborghini vents on Urus!)
    for (const s of [-1, 1]) {
      const vx = s * (W - 0.11);
      const vy = dashTopY - 0.068;
      const vz = dashRearZ + 0.06;
      const vent = isUrus
        ? new THREE.CylinderGeometry(0.036, 0.036, 0.016, 6).rotateX(Math.PI / 2).rotateZ(Math.PI / 6)
        : new THREE.CylinderGeometry(0.032, 0.032, 0.016, 16).rotateX(Math.PI / 2);
      vent.translate(vx, vy, vz);
      parts.push(vent);
    }

    // Urus twin hexagonal passenger-wing vents (strictly outside centerScreen rect -> 100% unobstructed!) + ANIMA bezel
    if (isUrus) {
      for (const vx of [-0.29, -0.42]) {
        const hv = new THREE.CylinderGeometry(0.030, 0.030, 0.014, 6).rotateX(Math.PI / 2).rotateZ(Math.PI / 6);
        hv.translate(vx, dashTopY - 0.058, dashRearZ + 0.055);
        parts.push(hv);
      }
      // Metallic ANIMA Tamburo center toggle bezel
      parts.push(boxAt(0.048, 0.018, 0.065, -0.02, dashTopY - 0.118, dashRearZ - 0.09, 0.22));
    }

    // Subtle binnacle metallic eyebrow accent
    parts.push(boxAt(layout.clusterWidth * 0.55, 0.004, 0.010, cx, binnacleTopY - 0.004, cz - 0.068));
  }

  // 4. Overhead Rearview Mirror dark metallic reflective face (facing -Z toward driver)
  parts.push(boxAt(0.154, 0.026, 0.004, 0, mirrorY, mirrorZ - 0.011, 0.06));

  // 5. Sleek door pull metallic accents
  for (const s of [-1, 1]) {
    parts.push(boxAt(0.012, 0.014, 0.24, s * (W - 0.032), dashTopY - 0.155, 0.36));
  }

  return mergeParts(parts, false);
}

/** Build livery-reactive ambient cabin neon accent strips (dash contour, door sills, console & Urus ANIMA glow). */
function buildCabinNeonTrim(layout: CockpitLayout): {
  geometry: THREE.BufferGeometry;
  liveryVertexEnd: number;
} {
  const {
    isUrus,
    isCybercab,
    halfWidth: W,
    dashTopY,
    dashRearZ,
    binnacleTopY,
    mirrorY,
    mirrorZ,
    clusterPos: [cx, cy, cz],
    centerScreenPos: [, sy],
  } = layout;

  const liveryParts: THREE.BufferGeometry[] = [];
  const staticParts: THREE.BufferGeometry[] = [];

  if (isCybercab) {
    // Sleek wraparound Cybercab floating dash wing ambient light-pipe strictly BELOW both screens!
    const wingY = Math.min(cy - layout.clusterHeight * 0.5, sy - layout.centerScreenHeight * 0.5) - 0.014;
    liveryParts.push(
      createTubePath(
        [
          [W - 0.025, wingY + 0.012, dashRearZ + 0.04],
          [W * 0.52, wingY, dashRearZ + 0.012],
          [0, wingY - 0.004, dashRearZ + 0.008],
          [-W * 0.52, wingY, dashRearZ + 0.012],
          [-(W - 0.025), wingY + 0.012, dashRearZ + 0.04],
        ],
        0.0044,
        0.0038,
        6,
      ),
    );
  } else {
    // 1. Continuous dashboard contour ambient neon light-pipes (left shoulder -> binnacle brow -> right wing, NEVER crossing screens!)
    const zLine = dashRearZ + 0.008;
    const yLine = dashTopY - 0.012;
    const leftStart = cx + layout.clusterWidth * 0.56;
    const rightEnd = layout.centerScreenPos[0] - layout.centerScreenWidth * 0.58;
    // Driver binnacle brow contour
    liveryParts.push(
      createTubePath(
        [
          [W - 0.03, yLine - 0.006, zLine + 0.02],
          [leftStart + 0.02, yLine, zLine],
          [cx + layout.clusterWidth * 0.42, binnacleTopY - 0.006, cz - 0.065],
          [cx, binnacleTopY + 0.002, cz - 0.068],
          [cx - layout.clusterWidth * 0.42, binnacleTopY - 0.006, cz - 0.065],
          [cx - layout.clusterWidth * 0.62, yLine + 0.008, cz - 0.02],
        ],
        0.0042,
        0.0036,
        6,
      ),
    );
    // Passenger dash wing accent strip
    liveryParts.push(
      createTubePath(
        [
          [rightEnd, yLine, zLine],
          [-(W - 0.03), yLine - 0.006, zLine + 0.02],
        ],
        0.0042,
        0.0036,
        6,
      ),
    );
  }

  // 2. Left & right door-sill ambient neon accent blades
  for (const s of [-1, 1]) {
    const dx = s * (W - 0.026);
    liveryParts.push(
      createTubePath(
        [
          [dx, dashTopY - 0.055, dashRearZ + 0.06],
          [dx, dashTopY - 0.068, 0.30],
          [dx, dashTopY - 0.082, -0.22],
        ],
        0.0038,
        0.0038,
        6,
      ),
    );
  }

  // 3. Center console glowing edge accent rails
  const railW = isUrus ? 0.136 : 0.102;
  const railY = isUrus ? dashTopY - 0.145 : dashTopY - 0.155;
  for (const s of [-1, 1]) {
    liveryParts.push(
      createTubePath(
        [
          [-0.02 + s * railW, railY + 0.055, dashRearZ + 0.02],
          [-0.02 + s * railW, railY - 0.015, dashRearZ - 0.28],
          [-0.02 + s * railW, railY - 0.075, dashRearZ - 0.62],
        ],
        0.0036,
        0.0036,
        6,
      ),
    );
  }

  // 4. Subtle slim top accent edge on overhead cyber rearview mirror
  liveryParts.push(boxAt(0.148, 0.0035, 0.0035, 0, mirrorY - 0.016, mirrorZ - 0.012, 0.06));

  for (const p of liveryParts) paintVertexHex(p, layout.defaultAccentHex);

  let liveryVertexEnd = 0;
  for (const p of liveryParts) liveryVertexEnd += p.attributes.position.count;

  // 5. Urus iconic bold Crimson START flip-cover + Cyber-Yellow ANIMA drive-mode lever (stays vibrant red/yellow!)
  if (isUrus) {
    const startFlip = boxAt(0.032, 0.016, 0.044, -0.02, dashTopY - 0.108, dashRearZ - 0.095, 0.24);
    paintVertexHex(startFlip, 0xff1e42);
    staticParts.push(startFlip);

    const animaLever = boxAt(0.024, 0.022, 0.052, 0.048, dashTopY - 0.104, dashRearZ - 0.095, 0.24);
    paintVertexHex(animaLever, 0xfcee0a);
    staticParts.push(animaLever);

    // Secondary lower console mode status strip
    const lowerStrip = boxAt(0.145, 0.007, 0.007, -0.04, dashTopY - 0.092, dashRearZ + 0.08, 0.24, -0.36);
    paintVertexHex(lowerStrip, 0xfcee0a);
    staticParts.push(lowerStrip);
  }

  const geometry = mergeParts([...liveryParts, ...staticParts], true);
  (geometry.attributes.color as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
  return { geometry, liveryVertexEnd };
}

// ---------------------------------------------------------------------------
// Canvas Helpers (headless-safe for Vitest / Node!)
// ---------------------------------------------------------------------------

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null } {
  if (typeof document === 'undefined') {
    return { canvas: { width: w, height: h } as unknown as HTMLCanvasElement, ctx: null };
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return { canvas, ctx: canvas.getContext('2d') };
}

function makeDisplayTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Pre-render static ticks, bezels, arcs & labels ONCE onto the 512×256 instrument cluster background. */
function renderClusterStatic(
  ctx: CanvasRenderingContext2D,
  layout: CockpitLayout,
  redlineRpm: number,
  maxScaleRpm: number,
): void {
  const W = 512;
  const H = 256;
  const isUrus = layout.isUrus;
  const primary = isUrus ? '#fcee0a' : '#00f0ff';

  // Deep obsidian cyber dial backing
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#070c18');
  bg.addColorStop(0.55, '#050811');
  bg.addColorStop(1, '#091020');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle cyber scanlines
  ctx.fillStyle = 'rgba(0, 240, 255, 0.035)';
  for (let y = 4; y < H; y += 6) ctx.fillRect(8, y, W - 16, 1);

  // Outer chamfered or hexagonal bezel frame
  ctx.strokeStyle = isUrus ? 'rgba(252, 238, 10, 0.55)' : 'rgba(0, 240, 255, 0.50)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  if (isUrus) {
    ctx.moveTo(32, 8);
    ctx.lineTo(W - 32, 8);
    ctx.lineTo(W - 8, 42);
    ctx.lineTo(W - 8, H - 34);
    ctx.lineTo(W - 32, H - 8);
    ctx.lineTo(32, H - 8);
    ctx.lineTo(8, H - 34);
    ctx.lineTo(8, 42);
  } else {
    ctx.moveTo(22, 8);
    ctx.lineTo(W - 22, 8);
    ctx.lineTo(W - 8, 22);
    ctx.lineTo(W - 8, H - 22);
    ctx.lineTo(W - 22, H - 8);
    ctx.lineTo(22, H - 8);
    ctx.lineTo(8, H - 22);
    ctx.lineTo(8, 22);
  }
  ctx.closePath();
  ctx.stroke();

  // Corner highlight brackets
  ctx.fillStyle = primary;
  ctx.fillRect(28, 6, 46, 4);
  ctx.fillRect(W - 74, 6, 46, 4);
  ctx.fillStyle = '#ff2a6d';
  ctx.fillRect(28, H - 10, 46, 4);
  ctx.fillRect(W - 74, H - 10, 46, 4);

  // Central sweeping Tachometer track (220° arc: 160° -> 380° in canvas angles)
  const cx = 256;
  const cy = 148;
  const rOuter = 112;
  const rInner = 90;
  const startA = (160 * Math.PI) / 180;
  const sweepA = (220 * Math.PI) / 180;
  const redNorm = clamp(redlineRpm / maxScaleRpm, 0.72, 0.96);

  // Inactive dark track arc
  ctx.strokeStyle = 'rgba(130, 170, 210, 0.16)';
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.arc(cx, cy, (rOuter + rInner) * 0.5, startA, startA + sweepA);
  ctx.stroke();

  // Static crimson redline band outline
  ctx.strokeStyle = 'rgba(255, 42, 109, 0.42)';
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.arc(cx, cy, (rOuter + rInner) * 0.5, startA + sweepA * redNorm, startA + sweepA);
  ctx.stroke();

  // Crisp RPM tick marks & numerals (0..maxK)
  const maxK = Math.round(maxScaleRpm / 1000);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let k = 0; k <= maxK * 2; k++) {
    const frac = k / (maxK * 2);
    const ang = startA + sweepA * frac;
    const isMajor = k % 2 === 0;
    const isRed = frac >= redNorm - 0.01;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const r0 = isMajor ? rInner - 5 : rInner + 2;
    const r1 = rOuter + 2;
    ctx.strokeStyle = isRed ? '#ff2a6d' : isMajor ? '#d8f6ff' : 'rgba(140, 200, 225, 0.45)';
    ctx.lineWidth = isMajor ? 2.6 : 1.3;
    ctx.beginPath();
    ctx.moveTo(cx + ca * r0, cy + sa * r0);
    ctx.lineTo(cx + ca * r1, cy + sa * r1);
    ctx.stroke();

    if (isMajor) {
      const rTxt = rInner - 17;
      ctx.font = '700 13px "JetBrains Mono", monospace';
      ctx.fillStyle = isRed ? '#ff4d84' : '#94c4db';
      ctx.fillText(String(k / 2), cx + ca * rTxt, cy + sa * rTxt);
    }
  }

  // Left Flank: TURBO BOOST bar frame + THR / BRK vertical pedal bar frames
  ctx.textAlign = 'left';
  ctx.font = '700 11px "JetBrains Mono", monospace';
  ctx.fillStyle = '#7bb4cf';
  ctx.fillText('TURBO', 24, 34);
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(24, 46, 22, 138);

  ctx.fillStyle = '#00f0ff';
  ctx.fillText('THR', 58, 34);
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.30)';
  ctx.strokeRect(60, 46, 12, 138);

  ctx.fillStyle = '#ff2a6d';
  ctx.fillText('BRK', 86, 34);
  ctx.strokeStyle = 'rgba(255, 42, 109, 0.32)';
  ctx.strokeRect(88, 46, 12, 138);

  // Right Flank: NITRO OVERDRIVE bar frame + DRIVE MODE frame
  ctx.textAlign = 'right';
  ctx.fillStyle = '#fcee0a';
  ctx.fillText('NITRO', W - 24, 34);
  ctx.strokeStyle = 'rgba(252, 238, 10, 0.42)';
  ctx.strokeRect(W - 50, 46, 24, 138);

  ctx.fillStyle = '#7bb4cf';
  ctx.fillText('MODE', W - 64, 34);

  // Bottom bar divider & static car model header
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(24, 212);
  ctx.lineTo(W - 24, 212);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.font = '700 11px "JetBrains Mono", monospace';
  ctx.fillStyle = 'rgba(180, 230, 255, 0.65)';
  ctx.fillText(layout.carTag, cx, 26);

  // Static KM/H label under central digital speed
  ctx.font = '700 12px "JetBrains Mono", monospace';
  ctx.fillStyle = '#7bb4cf';
  ctx.fillText('KM/H', cx, 180);
}

/** Pre-render static G-Force radar rings, Drift header & waveform grid onto the 256×160 center screen. */
function renderCenterStatic(ctx: CanvasRenderingContext2D, layout: CockpitLayout): void {
  const W = 256;
  const H = 160;
  ctx.fillStyle = '#060a14';
  ctx.fillRect(0, 0, W, H);

  // Subtle scanlines
  ctx.fillStyle = 'rgba(0, 240, 255, 0.03)';
  for (let y = 26; y < H - 6; y += 5) ctx.fillRect(6, y, W - 12, 1);

  // Chamfered border
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.45)';
  ctx.lineWidth = 2;
  ctx.strokeRect(4, 4, W - 8, H - 8);

  // Top header bar background
  ctx.fillStyle = 'rgba(0, 240, 255, 0.10)';
  ctx.fillRect(6, 6, W - 12, 22);
  ctx.font = '800 11px "JetBrains Mono", monospace';
  ctx.fillStyle = '#e6f8ff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${layout.carTag} // TELEM`, 14, 17);

  // Left half: G-Force radar target rings (center 66, 94, radius 46)
  const gx = 66;
  const gy = 94;
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.28)';
  ctx.lineWidth = 1.2;
  for (const r of [15, 31, 46]) {
    ctx.beginPath();
    ctx.arc(gx, gy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(gx - 50, gy);
  ctx.lineTo(gx + 50, gy);
  ctx.moveTo(gx, gy - 50);
  ctx.lineTo(gx, gy + 50);
  ctx.stroke();

  ctx.font = '700 9px "JetBrains Mono", monospace';
  ctx.fillStyle = '#7bb4cf';
  ctx.textAlign = 'center';
  ctx.fillText('G-FORCE RADAR', gx, 38);

  // Right top: DRIFT ANGLE meter frame
  ctx.textAlign = 'left';
  ctx.fillText('DRIFT ANGLE', 132, 38);
  ctx.strokeStyle = 'rgba(255, 42, 109, 0.38)';
  ctx.strokeRect(132, 48, 110, 16);
  // Center zero tick
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.beginPath();
  ctx.moveTo(187, 46);
  ctx.lineTo(187, 66);
  ctx.stroke();

  // Right bottom: Cyber Equalizer / Telemetry Waveform frame
  ctx.fillStyle = '#7bb4cf';
  ctx.fillText('DRIVE PULSE', 132, 92);
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
  ctx.strokeRect(132, 102, 110, 44);
}

/** Pre-render static Cybercab minimalist behind-yoke micro-telemetry strip (512×160). */
function renderCybercabStripStatic(ctx: CanvasRenderingContext2D): void {
  const W = 512;
  const H = 160;
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#070c16');
  bg.addColorStop(1, '#050811');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(201, 173, 106, 0.58)';
  ctx.lineWidth = 3;
  ctx.strokeRect(6, 6, W - 12, H - 12);

  // Subtle top gold micro accents
  ctx.fillStyle = '#c9ad6a';
  ctx.fillRect(22, 4, 58, 4);
  ctx.fillRect(W - 80, 4, 58, 4);

  ctx.textBaseline = 'middle';
  ctx.font = '700 13px "JetBrains Mono", monospace';
  ctx.fillStyle = '#c9ad6a';
  ctx.textAlign = 'left';
  ctx.fillText('PWR / THR', 24, 30);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#00f0ff';
  ctx.fillText('VTOL / FLT', W - 24, 30);

  // Left power bar frame & right flight-energy bar frame
  ctx.strokeStyle = 'rgba(201, 173, 106, 0.38)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(24, 46, 132, 22);
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.40)';
  ctx.strokeRect(W - 156, 46, 132, 22);

  ctx.textAlign = 'center';
  ctx.font = '700 12px "JetBrains Mono", monospace';
  ctx.fillStyle = '#8cb4c8';
  ctx.fillText('KM/H', 256, 132);
}

/** Pre-render static Giant Center Panoramic Tesla/Cyberpunk Flight & Drive Screen (512×256). */
function renderCybercabCenterStatic(ctx: CanvasRenderingContext2D): void {
  const W = 512;
  const H = 256;

  // Deep obsidian cyber avionics glass backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#070b15');
  bg.addColorStop(0.55, '#050810');
  bg.addColorStop(1, '#090e1c');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle horizontal scanlines
  ctx.fillStyle = 'rgba(0, 240, 255, 0.028)';
  for (let y = 34; y < H - 8; y += 6) ctx.fillRect(8, y, W - 16, 1);

  // Brushed Champagne-Gold & Electric-Cyan outer panoramic bezel
  ctx.strokeStyle = 'rgba(201, 173, 106, 0.62)';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(4, 4, W - 8, H - 8);

  // Top header ribbon
  ctx.fillStyle = 'rgba(201, 173, 106, 0.12)';
  ctx.fillRect(6, 6, W - 12, 26);

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = '800 12px "JetBrains Mono", monospace';
  ctx.fillStyle = '#ebd294';
  ctx.fillText('CYBERCAB-2077 // AVIONICS', 14, 19);

  // Vertical column dividers separating [Speed/FLT/N2O] | [Artificial Horizon] | [G-Radar/VTOL]
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.20)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(160, 38);
  ctx.lineTo(160, H - 12);
  ctx.moveTo(366, 38);
  ctx.lineTo(366, H - 12);
  ctx.stroke();

  // Left column static bar frames (FLT Energy & NITRO)
  ctx.textAlign = 'left';
  ctx.font = '700 10px "JetBrains Mono", monospace';
  ctx.fillStyle = '#00f0ff';
  ctx.fillText('FLT ENERGY', 14, 152);
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.42)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(14, 162, 136, 16);

  ctx.fillStyle = '#fcee0a';
  ctx.fillText('NITRO OVRDRV', 14, 200);
  ctx.strokeStyle = 'rgba(252, 238, 10, 0.42)';
  ctx.strokeRect(14, 210, 136, 16);

  // Right column: Circular G-Force Radar static rings (center 439, 102, radius 42)
  const gx = 439;
  const gy = 102;
  ctx.textAlign = 'center';
  ctx.font = '700 10px "JetBrains Mono", monospace';
  ctx.fillStyle = '#9ac0d4';
  ctx.fillText('G-FORCE RADAR', gx, 48);

  ctx.strokeStyle = 'rgba(0, 240, 255, 0.28)';
  ctx.lineWidth = 1.2;
  for (const r of [14, 28, 42]) {
    ctx.beginPath();
    ctx.arc(gx, gy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(gx - 46, gy);
  ctx.lineTo(gx + 46, gy);
  ctx.moveTo(gx, gy - 46);
  ctx.lineTo(gx, gy + 46);
  ctx.stroke();

  // Right bottom: VTOL Hover Pod / Wheel Mode status frame
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ebd294';
  ctx.fillText('HOVER PODS', gx, 178);
  ctx.strokeStyle = 'rgba(201, 173, 106, 0.40)';
  ctx.strokeRect(378, 190, 122, 48);
}

// ---------------------------------------------------------------------------
// Main Sculpted 3D Animated Cockpit Class (9 draw calls in 1st-person, 0 in 3rd!)
// ---------------------------------------------------------------------------

export class Cockpit {
  readonly group = new THREE.Group();
  readonly steeringWheel = new THREE.Group();
  readonly layout: CockpitLayout;
  readonly driverEyeShell: readonly [number, number, number];
  readonly meshCount = 9;

  private readonly steeringColumn = new THREE.Group();
  private readonly paddlesMesh: THREE.Mesh;
  private readonly wheelLedGeo: THREE.BufferGeometry;
  private readonly wheelLedAttr: THREE.BufferAttribute;
  private readonly wheelLedRanges: readonly { start: number; count: number }[];
  private readonly cabinNeonGeo: THREE.BufferGeometry;
  private readonly cabinNeonAttr: THREE.BufferAttribute;
  private readonly cabinNeonLiveryEnd: number;

  // Dynamic canvas displays (updated ONLY while visible!)
  private readonly clusterCtx: CanvasRenderingContext2D | null;
  private readonly clusterStatic: HTMLCanvasElement;
  private readonly clusterTex: THREE.CanvasTexture;
  private readonly centerCtx: CanvasRenderingContext2D | null;
  private readonly centerStatic: HTMLCanvasElement;
  private readonly centerTex: THREE.CanvasTexture;
  private readonly hudCtx: CanvasRenderingContext2D | null;
  private readonly hudTex: THREE.CanvasTexture;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];

  // Smooth zero-alloc runtime animation state
  private readonly maxScaleRpm: number;
  private readonly redlineRpm: number;
  private readonly baseAccentColor = new THREE.Color();
  private readonly liveAccentColor = new THREE.Color();
  private readonly tmpDriftColor = new THREE.Color(0xff1e8a);
  private readonly tmpBoostColor = new THREE.Color(0xfcee0a);
  private readonly tmpHyperCyan = new THREE.Color(0x40ffff);
  private readonly tmpFlightCyan = new THREE.Color(0x00f5ff);
  private accentHexStr = '#00f0ff';

  private steerSmooth = 0;
  private paddleAnim = 0;
  private paddleDir = 0;
  private prevGear = 1;
  private prevTargetGear = 1;
  private phase = 0;
  private driftSmooth = 0;
  private boostSmooth = 0;
  private flightSmooth = 0;
  private neonMoodActive = false;

  // Pre-allocated 6-point G-force trail ring buffer (zero GC!)
  private readonly gTrailX = new Float32Array(6);
  private readonly gTrailY = new Float32Array(6);
  private gTrailHead = 0;
  private gTrailAccum = 0;

  private disposed = false;

  constructor(car: Vehicle, carId: CarId) {
    this.layout = getCockpitLayout(carId);
    this.driverEyeShell = this.layout.eyeShell;
    this.redlineRpm = car.spec.engine.redlineRpm;
    this.maxScaleRpm = Math.ceil((car.spec.engine.limiterRpm + 400) / 1000) * 1000;
    this.baseAccentColor.setHex(this.layout.defaultAccentHex);
    this.liveAccentColor.copy(this.baseAccentColor);

    this.group.name = `Cockpit_${carId}`;
    this.group.visible = false; // 0 draw calls & 0 CPU in 3rd-person!

    // --- 1. Static Merged Matte-Carbon / Obsidian Interior Shell (1 draw call)
    const carbonGeo = buildCabinCarbonShell(this.layout);
    const carbonMat = new THREE.MeshStandardMaterial({
      color: this.layout.isCybercab ? 0x0c0f16 : 0x0b0f18,
      roughness: this.layout.isCybercab ? 0.68 : 0.74,
      metalness: this.layout.isCybercab ? 0.18 : 0.14,
    });
    const carbonMesh = this.makeStaticMesh(carbonGeo, carbonMat, 'CockpitCarbon');
    this.group.add(carbonMesh);

    // --- 2. Static Merged Brushed Metallic Trim (Champagne-Gold on Cybercab, Gunmetal/Titanium on Alpine & Urus)
    const trimGeo = buildCabinMetallicTrim(this.layout);
    const trimMat = new THREE.MeshStandardMaterial({
      color: this.layout.isCybercab ? 0xc9ad6a : 0x455266,
      roughness: this.layout.isCybercab ? 0.25 : 0.28,
      metalness: this.layout.isCybercab ? 0.84 : 0.86,
    });
    const trimMesh = this.makeStaticMesh(trimGeo, trimMat, 'CockpitTrim');
    this.group.add(trimMesh);

    // --- 3. Ambient Cabin Neon Trim (livery-reactive + drift/nitro mood shift, 1 draw call)
    const neonBuilt = buildCabinNeonTrim(this.layout);
    this.cabinNeonGeo = neonBuilt.geometry;
    this.cabinNeonAttr = neonBuilt.geometry.attributes.color as THREE.BufferAttribute;
    this.cabinNeonLiveryEnd = neonBuilt.liveryVertexEnd;
    const neonMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      toneMapped: false,
      fog: false,
    });
    const neonMesh = this.makeStaticMesh(this.cabinNeonGeo, neonMat, 'CockpitNeon');
    this.group.add(neonMesh);

    // --- 4, 5, 6. Animated Steering Column + Steering Wheel Grip + Shift LEDs + Rocker Paddles (3 draw calls)
    const [wx, wy, wz] = this.layout.wheelCenter;
    this.steeringColumn.position.set(wx, wy, wz);
    this.steeringColumn.rotation.set(this.layout.wheelRake, 0, 0);
    this.steeringColumn.add(this.steeringWheel);
    this.group.add(this.steeringColumn);

    const gripGeo = createSteeringWheelGrip(this.layout);
    const gripMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.56,
      metalness: 0.34,
    });
    const gripMesh = this.makeDynamicMesh(gripGeo, gripMat, 'SteeringWheelGrip');
    this.steeringWheel.add(gripMesh);

    const ledBuilt = createWheelEmissiveAssembly(this.layout);
    this.wheelLedGeo = ledBuilt.geometry;
    this.wheelLedAttr = ledBuilt.geometry.attributes.color as THREE.BufferAttribute;
    this.wheelLedRanges = ledBuilt.ledRanges;
    const ledMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      toneMapped: false,
      fog: false,
    });
    const ledMesh = this.makeDynamicMesh(this.wheelLedGeo, ledMat, 'SteeringWheelLEDs');
    this.steeringWheel.add(ledMesh);

    const paddlesGeo = createShiftPaddles(this.layout);
    const paddlesMat = new THREE.MeshStandardMaterial({
      color: this.layout.isCybercab ? 0xbca05e : this.layout.isUrus ? 0x8594a8 : 0x76869c,
      roughness: 0.24,
      metalness: 0.9,
    });
    this.paddlesMesh = this.makeDynamicMesh(paddlesGeo, paddlesMat, 'ShiftPaddles');
    this.steeringWheel.add(this.paddlesMesh);

    // --- 7. Live Animated 3D Instrument Cluster (512×256 Alpine/Urus, 512×160 Cybercab flush micro-strip, 1 draw call)
    const clusterH = this.layout.isCybercab ? 160 : 256;
    const clusterStatic = makeCanvas(512, clusterH);
    this.clusterStatic = clusterStatic.canvas;
    if (clusterStatic.ctx) {
      if (this.layout.isCybercab) renderCybercabStripStatic(clusterStatic.ctx);
      else renderClusterStatic(clusterStatic.ctx, this.layout, this.redlineRpm, this.maxScaleRpm);
    }

    const clusterLive = makeCanvas(512, clusterH);
    this.clusterCtx = clusterLive.ctx;
    if (this.clusterCtx) this.clusterCtx.drawImage(this.clusterStatic, 0, 0);
    this.clusterTex = makeDisplayTexture(clusterLive.canvas);
    this.ownedTextures.push(this.clusterTex);

    const clusterGeo = new THREE.PlaneGeometry(this.layout.clusterWidth, this.layout.clusterHeight);
    clusterGeo.rotateY(Math.PI); // face -Z toward driver eye with left = +X
    const clusterMat = new THREE.MeshBasicMaterial({
      map: this.clusterTex,
      toneMapped: false,
      fog: false,
    });
    const clusterMesh = this.makeStaticMesh(clusterGeo, clusterMat, 'InstrumentCluster');
    clusterMesh.position.set(...this.layout.clusterPos);
    clusterMesh.rotation.set(this.layout.clusterTiltX, 0, 0);
    clusterMesh.updateMatrix();
    this.group.add(clusterMesh);

    // --- 8. Live Center Console Screen (512×256 Giant Panoramic Flight & Drive Screen on Cybercab, 256×160 on Alpine/Urus)
    const centerW = this.layout.isCybercab ? 512 : 256;
    const centerH = this.layout.isCybercab ? 256 : 160;
    const centerStatic = makeCanvas(centerW, centerH);
    this.centerStatic = centerStatic.canvas;
    if (centerStatic.ctx) {
      if (this.layout.isCybercab) renderCybercabCenterStatic(centerStatic.ctx);
      else renderCenterStatic(centerStatic.ctx, this.layout);
    }

    const centerLive = makeCanvas(centerW, centerH);
    this.centerCtx = centerLive.ctx;
    if (this.centerCtx) this.centerCtx.drawImage(this.centerStatic, 0, 0);
    this.centerTex = makeDisplayTexture(centerLive.canvas);
    this.ownedTextures.push(this.centerTex);

    const centerGeo = new THREE.PlaneGeometry(this.layout.centerScreenWidth, this.layout.centerScreenHeight);
    centerGeo.rotateY(Math.PI);
    const centerMat = new THREE.MeshBasicMaterial({
      map: this.centerTex,
      toneMapped: false,
      fog: false,
    });
    const centerMesh = this.makeStaticMesh(centerGeo, centerMat, 'CenterScreen');
    centerMesh.position.set(...this.layout.centerScreenPos);
    centerMesh.rotation.set(this.layout.centerScreenRot[0], this.layout.centerScreenRot[1], 0, 'YXZ');
    centerMesh.updateMatrix();
    this.group.add(centerMesh);

    // --- 9. Translucent Additive Windshield Head-Up Display (HUD projection, 1 draw call)
    const hudLive = makeCanvas(256, 96);
    this.hudCtx = hudLive.ctx;
    this.hudTex = makeDisplayTexture(hudLive.canvas);
    this.ownedTextures.push(this.hudTex);

    const hudGeo = new THREE.PlaneGeometry(this.layout.hudWidth, this.layout.hudHeight);
    hudGeo.rotateY(Math.PI);
    const hudMat = new THREE.MeshBasicMaterial({
      map: this.hudTex,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      toneMapped: false,
      fog: false,
    });
    const hudMesh = this.makeStaticMesh(hudGeo, hudMat, 'WindshieldHUD');
    hudMesh.position.set(...this.layout.hudPos);
    hudMesh.rotation.set(0.18, 0, 0);
    hudMesh.renderOrder = 2;
    hudMesh.updateMatrix();
    this.group.add(hudMesh);
  }

  private makeStaticMesh(geo: THREE.BufferGeometry, mat: THREE.Material, name: string): THREE.Mesh {
    this.ownedGeometries.push(geo);
    this.ownedMaterials.push(mat);
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    m.castShadow = false;
    m.receiveShadow = false;
    m.matrixAutoUpdate = false;
    m.updateMatrix();
    return m;
  }

  private makeDynamicMesh(geo: THREE.BufferGeometry, mat: THREE.Material, name: string): THREE.Mesh {
    this.ownedGeometries.push(geo);
    this.ownedMaterials.push(mat);
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    m.castShadow = false;
    m.receiveShadow = false;
    return m;
  }

  setVisible(active: boolean): void {
    this.group.visible = active;
  }

  /** Sync ambient cabin neon trim to the car's active Cyber Livery accent color (zero allocations). */
  setLiveryAccent(hex: number): void {
    this.baseAccentColor.setHex(hex);
    this.accentHexStr = `#${hex.toString(16).padStart(6, '0')}`;
    this.writeCabinNeonColor(this.baseAccentColor.r, this.baseAccentColor.g, this.baseAccentColor.b);
  }

  private writeCabinNeonColor(r: number, g: number, b: number): void {
    const arr = this.cabinNeonAttr.array as Float32Array;
    const end = this.cabinNeonLiveryEnd;
    for (let i = 0; i < end; i++) {
      const o = i * 3;
      arr[o] = r;
      arr[o + 1] = g;
      arr[o + 2] = b;
    }
    this.cabinNeonAttr.needsUpdate = true;
  }

  /**
   * Zero-allocation per-frame cockpit animation & live gauge update.
   * Immediately exits in 3rd-person (`!this.group.visible`) -> 0.00 ms CPU/GPU cost outside cockpit!
   */
  update(car: Vehicle, brake: number, dt: number): void {
    if (!this.group.visible || this.disposed) return;

    const flying = car.flying;
    const flightBlend = clamp(car.flightBlend, 0, 1);
    const flightThrust = clamp(car.flightThrust, 0, 1);
    const flightEnergy = clamp(car.flightEnergy, 0, 1);
    const altitude = Math.max(0, car.altitude);
    const sideflipActive = car.sideflipActive;

    const safeDt = dt > 0 ? Math.min(dt, 0.1) : 0;
    if (safeDt > 0) this.phase = (this.phase + safeDt) % 62.83185;

    // 1. Smooth responsive steering wheel / Cyber-Yoke rotation around the inclined steering column
    const maxSteer = car.spec.steering.maxAngle || 0.6;
    const meanFrontSteer = (car.wheels[0].steerAngle + car.wheels[1].steerAngle) * 0.5;
    const steerNorm = clamp(meanFrontSteer / maxSteer, -1.15, 1.15);
    if (safeDt > 0) {
      const alpha = 1 - Math.exp(-safeDt * 26);
      this.steerSmooth += (steerNorm - this.steerSmooth) * alpha;
    } else {
      this.steerSmooth = steerNorm;
    }
    // Right-hand rule: +steerAngle = turn LEFT (+X) => rotate top rim (+Y) toward +X => negative Z rotation!
    const wheelThrow = this.layout.isCybercab ? MAX_YOKE_RAD : MAX_WHEEL_RAD;
    this.steeringWheel.rotation.z = -this.steerSmooth * wheelThrow;

    // 2. Shift paddle pull-back animation (right paddle pulls back on upshift, left on downshift!)
    const gear = car.drivetrain.gear;
    const targetGear = car.drivetrain.targetGear;
    if (targetGear !== this.prevTargetGear) {
      if (targetGear > this.prevTargetGear) this.paddleDir = -1; // right paddle (-X) pulls toward driver (-Z)
      else if (targetGear < this.prevTargetGear) this.paddleDir = 1; // left paddle (+X) pulls toward driver (-Z)
      this.paddleAnim = 1.0;
    } else if (car.drivetrain.shifting && this.paddleAnim < 0.75) {
      this.paddleDir = targetGear >= this.prevGear ? -1 : 1;
      this.paddleAnim = 0.85;
    }
    this.prevGear = gear;
    this.prevTargetGear = targetGear;

    if (safeDt > 0 && this.paddleAnim > 0) {
      this.paddleAnim = Math.max(0, this.paddleAnim - safeDt * 6.5);
    }
    this.paddlesMesh.rotation.y = this.paddleDir * this.paddleAnim * 0.17;

    // 3. Top-rim / Cyber-Yoke 10-LED shift-light & VTOL flight-energy LED strip
    const rpm = car.drivetrain.engine.omega * RPM;
    const rpmFrac = clamp(rpm / this.redlineRpm, 0, 1.12);
    const flashOn = Math.sin(this.phase * 28) >= 0;
    const nearLimiter = !flying && (rpmFrac >= 0.94 || car.drivetrain.engine.limiting);
    const speedFrac = clamp(car.speed / 82, 0, 1);
    const litCount = flying
      ? Math.round(flightEnergy * SHIFT_LED_COUNT)
      : this.layout.isCybercab
        ? Math.min(SHIFT_LED_COUNT, Math.ceil(Math.max(speedFrac, rpmFrac * 0.85) * SHIFT_LED_COUNT))
        : rpmFrac <= 0.62
          ? 0
          : Math.min(SHIFT_LED_COUNT, Math.ceil(((rpmFrac - 0.62) / 0.34) * SHIFT_LED_COUNT));
    const ledArr = this.wheelLedAttr.array as Float32Array;
    for (let i = 0; i < SHIFT_LED_COUNT; i++) {
      let r = 0.05;
      let g = 0.07;
      let b = 0.11;
      if (flying) {
        if (flightEnergy < 0.18 && flashOn) {
          r = 1.0;
          g = 0.16;
          b = 0.36;
        } else if (i < litCount) {
          if (i < 6) {
            // Blazing VTOL Electric Cyan
            r = 0.04;
            g = 0.96;
            b = 1.0;
          } else {
            // Warm Cybercab Gold peak reserve
            r = 1.0;
            g = 0.84;
            b = 0.32;
          }
        }
      } else if (nearLimiter) {
        if (flashOn) {
          r = 1.0;
          g = 0.14;
          b = 0.38;
        }
      } else if (i < litCount) {
        if (i < 4) {
          // Electric Cyan
          r = 0.0;
          g = 0.94;
          b = 1.0;
        } else if (i < 7) {
          // Cyber Yellow / Gold
          r = 0.99;
          g = 0.90;
          b = this.layout.isCybercab ? 0.34 : 0.04;
        } else {
          // Hot Crimson
          r = 1.0;
          g = 0.16;
          b = 0.43;
        }
      }
      const range = this.wheelLedRanges[i];
      const end = range.start + range.count;
      for (let v = range.start; v < end; v++) {
        const o = v * 3;
        ledArr[o] = r;
        ledArr[o + 1] = g;
        ledArr[o + 2] = b;
      }
    }
    this.wheelLedAttr.needsUpdate = true;

    // 4. Ambient cabin neon mood shift (active livery -> Flight Mode bright electric-cyan pulse / drift magenta / nitro overdrive)
    const rate = safeDt > 0 ? 1 - Math.exp(-safeDt * 8.5) : 1;
    const dTarget = clamp(car.driftIntensity, 0, 1);
    const bTarget = car.boosting ? 1 : 0;
    this.driftSmooth += (dTarget - this.driftSmooth) * rate;
    this.boostSmooth += (bTarget - this.boostSmooth) * rate;
    this.flightSmooth += (flightBlend - this.flightSmooth) * rate;

    if (this.driftSmooth > 0.005 || this.boostSmooth > 0.005 || this.flightSmooth > 0.005) {
      this.neonMoodActive = true;
      const col = this.liveAccentColor.copy(this.baseAccentColor);
      if (this.driftSmooth > 0.005) col.lerp(this.tmpDriftColor, this.driftSmooth * 0.72);
      if (this.flightSmooth > 0.005) {
        const fPulse = 0.78 + 0.22 * Math.sin(this.phase * (10 + flightThrust * 8));
        const fcR = this.tmpFlightCyan.r * fPulse;
        const fcG = this.tmpFlightCyan.g * fPulse;
        const fcB = this.tmpFlightCyan.b * fPulse;
        col.r += (fcR - col.r) * this.flightSmooth * 0.92;
        col.g += (fcG - col.g) * this.flightSmooth * 0.92;
        col.b += (fcB - col.b) * this.flightSmooth * 0.92;
      }
      if (this.boostSmooth > 0.005) {
        const pulse = 0.5 + 0.5 * Math.sin(this.phase * 20);
        const br = this.tmpBoostColor.r * (1 - pulse * 0.45) + this.tmpHyperCyan.r * (pulse * 0.45);
        const bg = this.tmpBoostColor.g * (1 - pulse * 0.45) + this.tmpHyperCyan.g * (pulse * 0.45);
        const bb = this.tmpBoostColor.b * (1 - pulse * 0.45) + this.tmpHyperCyan.b * (pulse * 0.45);
        col.r += (br - col.r) * this.boostSmooth * 0.85;
        col.g += (bg - col.g) * this.boostSmooth * 0.85;
        col.b += (bb - col.b) * this.boostSmooth * 0.85;
      }
      this.writeCabinNeonColor(col.r, col.g, col.b);
    } else if (this.neonMoodActive) {
      this.neonMoodActive = false;
      this.writeCabinNeonColor(this.baseAccentColor.r, this.baseAccentColor.g, this.baseAccentColor.b);
    }

    // 5. Update the 3 live CanvasTexture displays (only in browser with 2D context)
    if (this.clusterCtx) {
      if (this.layout.isCybercab) {
        this.drawCybercabStrip(car, brake, flying, flightEnergy, altitude, flightThrust, flashOn);
      } else {
        this.drawCluster(car, brake, rpm, rpmFrac, flashOn, flying, flightBlend, flightEnergy, altitude);
      }
    }
    if (this.centerCtx) {
      if (this.layout.isCybercab) {
        this.drawCybercabCenterScreen(car, safeDt, flying, flightBlend, flightThrust, flightEnergy, altitude, sideflipActive, flashOn);
      } else {
        this.drawCenterScreen(car, safeDt, rpmFrac);
      }
    }
    if (this.hudCtx) {
      this.drawWindshieldHud(car, rpmFrac, flashOn, flying, flightBlend, flightEnergy, altitude, sideflipActive);
    }
  }

  private drawCluster(
    car: Vehicle,
    brake: number,
    rpm: number,
    rpmFrac: number,
    flashOn: boolean,
    flying: boolean,
    flightBlend: number,
    flightEnergy: number,
    altitude: number,
  ): void {
    const ctx = this.clusterCtx!;
    const W = 512;
    const cx = 256;
    const cy = 148;
    const rMid = 101;
    const startA = (160 * Math.PI) / 180;
    const sweepA = (220 * Math.PI) / 180;

    // 1. Blit pre-rendered static dial background
    ctx.drawImage(this.clusterStatic, 0, 0);

    // 2. Sweeping animated tachometer arc + glowing rotating needle
    const scaleNorm = clamp(rpm / this.maxScaleRpm, 0, 1);
    const endA = startA + sweepA * scaleNorm;
    const redStartNorm = clamp(this.redlineRpm / this.maxScaleRpm, 0.72, 0.96);
    const yellowStartNorm = redStartNorm * 0.76;

    // Cyan segment
    if (scaleNorm > 0.005) {
      const cEnd = startA + sweepA * Math.min(scaleNorm, yellowStartNorm);
      ctx.strokeStyle = '#00f0ff';
      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.arc(cx, cy, rMid, startA, cEnd);
      ctx.stroke();
    }
    // Cyber-Yellow mid-high segment
    if (scaleNorm > yellowStartNorm) {
      const yStart = startA + sweepA * yellowStartNorm;
      const yEnd = startA + sweepA * Math.min(scaleNorm, redStartNorm);
      ctx.strokeStyle = '#fcee0a';
      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.arc(cx, cy, rMid, yStart, yEnd);
      ctx.stroke();
    }
    // Flashing Crimson redline segment
    if (scaleNorm > redStartNorm) {
      const rStart = startA + sweepA * redStartNorm;
      ctx.strokeStyle = flashOn ? '#ff2a6d' : '#ff7aa8';
      ctx.lineWidth = 16;
      ctx.beginPath();
      ctx.arc(cx, cy, rMid, rStart, endA);
      ctx.stroke();
    }

    // Glowing rotating tachometer needle
    const ca = Math.cos(endA);
    const sa = Math.sin(endA);
    ctx.strokeStyle = rpmFrac > 0.92 ? '#ff2a6d' : '#00f0ff';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cx + ca * 56, cy + sa * 56);
    ctx.lineTo(cx + ca * 114, cy + sa * 114);
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx + ca * 58, cy + sa * 58);
    ctx.lineTo(cx + ca * 113, cy + sa * 113);
    ctx.stroke();

    // 3. Large razor-sharp digital speed (KM/H) & bold gear badge in center
    const kmh = clamp(Math.round(car.speed * 3.6), 0, 499);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 58px "JetBrains Mono", monospace';
    ctx.fillStyle = car.boosting ? '#fcee0a' : '#f2fbff';
    ctx.fillText(SPEED_STRINGS[kmh], cx, 144);

    // Bold chamfered Gear readout above speed
    const gear = car.drivetrain.gear;
    const gearLabel = GEAR_STRINGS[gear] ?? '1';
    const isRedGear = rpmFrac > 0.94 || car.drivetrain.engine.limiting;
    ctx.fillStyle = isRedGear && flashOn ? '#ff2a6d' : car.boosting ? '#00f0ff' : '#fcee0a';
    ctx.fillRect(cx - 21, 76, 42, 32);
    ctx.font = '900 26px "JetBrains Mono", monospace';
    ctx.fillStyle = '#060a14';
    ctx.fillText(gearLabel, cx, 93);

    // 4. Left flank: Live Turbo Boost bar + numeric BAR readout
    const boostRaw = clamp(car.drivetrain.engine.boost, 0, 1);
    const maxBar = this.layout.isUrus ? 1.9 : 1.5;
    const barVal = boostRaw * maxBar + (car.boosting ? 0.55 : 0);
    const barFrac = clamp(barVal / (maxBar + 0.55), 0, 1);
    const barH = Math.round(barFrac * 134);
    if (barH > 0) {
      ctx.fillStyle = car.boosting ? '#fcee0a' : barFrac > 0.72 ? '#ff2a6d' : '#00f0ff';
      ctx.fillRect(26, 182 - barH, 18, barH);
    }
    ctx.textAlign = 'left';
    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#d8f6ff';
    ctx.fillText(`${barVal.toFixed(1)}B`, 22, 198);

    // Throttle (intake charge) & Brake vertical pedal bars
    const thrFrac = clamp(car.drivetrain.engine.charge, 0, 1);
    const thrH = Math.round(thrFrac * 134);
    if (thrH > 0) {
      ctx.fillStyle = '#00f0a8';
      ctx.fillRect(62, 182 - thrH, 8, thrH);
    }
    const brkFrac = clamp(brake, 0, 1);
    const brkH = Math.round(brkFrac * 134);
    if (brkH > 0) {
      ctx.fillStyle = '#ff2a6d';
      ctx.fillRect(90, 182 - brkH, 8, brkH);
    }

    // 5. Right flank: Live NITRO Bar + OVERDRIVE flash + Drive Mode badge
    const nitroFrac = clamp(car.nitro, 0, 1);
    const nitroH = Math.round(nitroFrac * 134);
    if (nitroH > 0) {
      ctx.fillStyle = car.boosting ? (flashOn ? '#fcee0a' : '#40ffff') : '#00f0ff';
      ctx.fillRect(W - 48, 182 - nitroH, 20, nitroH);
    }
    ctx.textAlign = 'right';
    ctx.font = '800 11px "JetBrains Mono", monospace';
    if (car.boosting) {
      ctx.fillStyle = flashOn ? '#fcee0a' : '#40ffff';
      ctx.fillText('OVRDRV', W - 20, 198);
    } else {
      ctx.fillStyle = '#fcee0a';
      ctx.fillText(`${Math.round(nitroFrac * 100)}%`, W - 22, 198);
    }

    // Drive mode badge (or blazing VTOL badge + compact FLT/ALT telemetry on Alpine & Urus during Flight Mode!)
    const mode = car.driveMode;
    const modeColor = flying ? '#00f5ff' : mode === 'drift' ? '#ff2a9d' : mode === 'pro' ? '#ff2a6d' : '#00f0ff';
    ctx.fillStyle = flying ? 'rgba(0, 62, 82, 0.92)' : 'rgba(10, 18, 34, 0.9)';
    ctx.fillRect(W - 118, 46, 56, 22);
    ctx.strokeStyle = modeColor;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(W - 118, 46, 56, 22);
    ctx.textAlign = 'center';
    ctx.font = '800 11px "JetBrains Mono", monospace';
    ctx.fillStyle = modeColor;
    ctx.fillText(flying ? 'VTOL' : mode === 'drift' ? 'DRIFT' : mode === 'pro' ? 'PRO' : 'SPORT', W - 90, 58);

    // Live compact FLT & ALT telemetry badges on Alpine & Urus clusters when flying!
    if (flying || flightBlend > 0.05) {
      const altInt = clamp(Math.round(altitude), 0, 399);
      const fltPct = clamp(Math.round(flightEnergy * 100), 0, 100);
      // ALT badge right beneath MODE box
      ctx.fillStyle = 'rgba(6, 20, 36, 0.92)';
      ctx.fillRect(W - 126, 74, 68, 22);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.72)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(W - 126, 74, 68, 22);
      ctx.textAlign = 'center';
      ctx.font = '800 10px "JetBrains Mono", monospace';
      ctx.fillStyle = '#00f5ff';
      ctx.fillText(ALT_STRINGS[altInt], W - 92, 86);

      // FLT energy badge + micro progress bar below ALT
      ctx.fillStyle = 'rgba(6, 20, 36, 0.92)';
      ctx.fillRect(W - 126, 102, 68, 28);
      ctx.strokeStyle = flightEnergy < 0.2 ? '#ff2a6d' : 'rgba(255, 214, 102, 0.75)';
      ctx.strokeRect(W - 126, 102, 68, 28);
      ctx.fillStyle = flightEnergy < 0.2 && flashOn ? '#ff2a6d' : '#ffd666';
      ctx.fillText(`FLT ${PCT_STRINGS[fltPct]}`, W - 92, 112);
      ctx.fillStyle = 'rgba(0, 240, 255, 0.18)';
      ctx.fillRect(W - 121, 121, 58, 5);
      ctx.fillStyle = flightEnergy < 0.2 ? '#ff2a6d' : '#00f0ff';
      ctx.fillRect(W - 121, 121, Math.round(flightEnergy * 58), 5);
    }

    // 6. Bottom strip: 5 Live Warning / Assist LEDs (ABS, TC, ESC, BRK, LIM)
    const ledY = 232;
    this.drawClusterLed(ctx, 108, ledY, 'ABS', car.abs.active ? '#fcee0a' : !car.absEnabled ? '#6a2335' : '#253549');
    this.drawClusterLed(ctx, 182, ledY, 'TC', car.tc.active ? '#fcee0a' : !car.tcEnabled ? '#6a2335' : '#253549');
    this.drawClusterLed(ctx, 256, ledY, 'ESC', car.esc.active ? '#ff2a6d' : !car.tcEnabled ? '#6a2335' : '#253549');
    this.drawClusterLed(ctx, 330, ledY, 'BRK', brake > 0.08 ? '#ff2a6d' : '#253549');
    this.drawClusterLed(ctx, 404, ledY, 'LIM', (car.drivetrain.engine.limiting || rpmFrac > 0.96) && flashOn ? '#ff2a6d' : '#253549');

    this.clusterTex.needsUpdate = true;
  }

  private drawClusterLed(ctx: CanvasRenderingContext2D, x: number, y: number, label: string, color: string): void {
    const lit = color !== '#253549';
    ctx.fillStyle = lit ? color : 'rgba(20, 32, 48, 0.7)';
    ctx.fillRect(x - 24, y - 10, 48, 20);
    ctx.font = '800 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = lit ? '#050811' : '#536b84';
    ctx.fillText(label, x, y + 1);
  }

  private drawCenterScreen(car: Vehicle, dt: number, rpmFrac: number): void {
    const ctx = this.centerCtx!;
    ctx.drawImage(this.centerStatic, 0, 0);

    // Header active livery accent bar
    const headerCol = car.boosting ? '#fcee0a' : car.driftIntensity > 0.2 ? '#ff2a9d' : this.accentHexStr;
    ctx.fillStyle = headerCol;
    ctx.fillRect(6, 26, 244, 2);

    // 1. Live G-Force Radar Dot + 6-point glowing trail
    const gx = 66;
    const gy = 94;
    const latG = clamp(-car.acceleration.x / G, -1.6, 1.6);
    const lonG = clamp(car.acceleration.z / G, -1.6, 1.6);
    const dotX = gx + (latG / 1.5) * 44;
    const dotY = gy - (lonG / 1.5) * 44;

    this.gTrailAccum += dt;
    if (this.gTrailAccum >= 0.032 || dt === 0) {
      this.gTrailAccum = 0;
      this.gTrailX[this.gTrailHead] = dotX;
      this.gTrailY[this.gTrailHead] = dotY;
      this.gTrailHead = (this.gTrailHead + 1) % 6;
    }

    for (let i = 0; i < 6; i++) {
      const idx = (this.gTrailHead + i) % 6;
      const tx = this.gTrailX[idx];
      const ty = this.gTrailY[idx];
      if (tx === 0 && ty === 0) continue;
      const a = ((i + 1) / 6) * 0.42;
      ctx.fillStyle = `rgba(0, 240, 255, ${a.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(tx, ty, 2.2 + i * 0.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Glowing live G dot
    ctx.fillStyle = car.boosting ? '#fcee0a' : car.driftIntensity > 0.2 ? '#ff2a9d' : '#00f0ff';
    ctx.beginPath();
    ctx.arc(dotX, dotY, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(dotX, dotY, 2.2, 0, Math.PI * 2);
    ctx.fill();

    const totalG = Math.hypot(latG, lonG);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#d4f4ff';
    ctx.fillText(`${totalG.toFixed(2)} G`, gx, 148);

    // 2. Live Drift Angle Meter
    const driftDeg = clamp((car.driftAngle * 180) / Math.PI, -65, 65);
    const barW = (driftDeg / 50) * 52;
    const isDrifting = car.driftIntensity > 0.14;
    if (Math.abs(barW) > 1) {
      ctx.fillStyle = isDrifting ? '#ff2a9d' : '#00f0ff';
      const xStart = barW >= 0 ? 187 : 187 + barW;
      ctx.fillRect(xStart, 50, Math.abs(barW), 12);
    }
    ctx.textAlign = 'right';
    ctx.font = '800 12px "JetBrains Mono", monospace';
    ctx.fillStyle = isDrifting ? '#ff4da6' : '#a8d8ee';
    ctx.fillText(`${Math.round(Math.abs(driftDeg))}°`, 242, 76);
    ctx.textAlign = 'left';
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.fillStyle = isDrifting ? '#fcee0a' : '#5f7e96';
    ctx.fillText(isDrifting ? 'SLIDE' : 'GRIP', 132, 76);

    // 3. Glowing Equalizer / Telemetry Waveform (12 bars dancing with RPM, speed & Nitro)
    const speedNorm = clamp(car.speed / 75, 0, 1);
    const energy = 0.22 + rpmFrac * 0.52 + speedNorm * 0.26 + (car.boosting ? 0.24 : 0);
    for (let i = 0; i < 12; i++) {
      const wave = 0.5 + 0.5 * Math.sin(this.phase * (9 + i * 1.1) + i * 0.9);
      const h = clamp(Math.round((0.2 + 0.8 * wave) * energy * 38), 3, 38);
      ctx.fillStyle = car.boosting ? '#fcee0a' : i > 8 ? '#ff2a6d' : '#00f0ff';
      ctx.fillRect(136 + i * 8.6, 143 - h, 6, h);
    }

    this.centerTex.needsUpdate = true;
  }

  /** Render Cybercab's sleek minimalist behind-yoke micro-telemetry bar (512×160). */
  private drawCybercabStrip(
    car: Vehicle,
    brake: number,
    flying: boolean,
    flightEnergy: number,
    altitude: number,
    flightThrust: number,
    flashOn: boolean,
  ): void {
    const ctx = this.clusterCtx!;
    const W = 512;
    ctx.drawImage(this.clusterStatic, 0, 0);

    // Center digital speed + mode chip
    const kmh = clamp(Math.round(car.speed * 3.6), 0, 499);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 66px "JetBrains Mono", monospace';
    ctx.fillStyle = car.boosting ? '#fcee0a' : flying ? '#00f5ff' : '#f4fbff';
    ctx.fillText(SPEED_STRINGS[kmh], 256, 78);

    // Top mode pill (VTOL / D / R)
    const gearLabel = flying ? 'VTOL' : car.drivetrain.gear < 0 ? 'R' : car.drivetrain.gear === 0 ? 'N' : 'D';
    ctx.fillStyle = flying ? '#00f5ff' : '#c9ad6a';
    ctx.fillRect(216, 16, 80, 24);
    ctx.font = '900 16px "JetBrains Mono", monospace';
    ctx.fillStyle = '#060a12';
    ctx.fillText(gearLabel, 256, 29);

    // Left bar: electric drive power / VTOL thrust output
    const pwr = flying ? clamp(0.25 + flightThrust * 0.75, 0, 1) : clamp(car.drivetrain.engine.charge, 0, 1);
    const pwrW = Math.round(pwr * 128);
    if (pwrW > 0) {
      ctx.fillStyle = car.boosting ? '#fcee0a' : flying ? '#00f5ff' : '#ffd666';
      ctx.fillRect(26, 48, pwrW, 18);
    }
    // Lower-left brake/regen indicator
    const brkW = Math.round(clamp(brake, 0, 1) * 128);
    ctx.fillStyle = 'rgba(255, 42, 109, 0.16)';
    ctx.fillRect(24, 84, 132, 12);
    if (brkW > 0) {
      ctx.fillStyle = '#ff2a6d';
      ctx.fillRect(26, 86, brkW, 8);
    }
    ctx.textAlign = 'left';
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.fillStyle = brake > 0.08 ? '#ff4a82' : '#7b9cb2';
    ctx.fillText(brake > 0.08 ? 'REGEN BRK' : 'AWD EV', 24, 118);

    // Right bar: live FLT energy + ALT readout
    const fltW = Math.round(flightEnergy * 128);
    if (fltW > 0) {
      ctx.fillStyle = flightEnergy < 0.2 && flashOn ? '#ff2a6d' : '#00f5ff';
      ctx.fillRect(W - 154, 48, fltW, 18);
    }
    const fltPct = clamp(Math.round(flightEnergy * 100), 0, 100);
    const altInt = clamp(Math.round(altitude), 0, 399);
    ctx.textAlign = 'right';
    ctx.font = '800 14px "JetBrains Mono", monospace';
    ctx.fillStyle = flying ? '#00f5ff' : '#ebd294';
    ctx.fillText(ALT_STRINGS[altInt], W - 24, 96);
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.fillStyle = flightEnergy < 0.2 ? '#ff4a82' : '#9fefff';
    ctx.fillText(`FLT ${PCT_STRINGS[fltPct]}`, W - 24, 120);

    this.clusterTex.needsUpdate = true;
  }

  /**
   * Render Cybercab's GIANT 512×256 Center Panoramic Tesla/Cyberpunk Flight & Drive Screen:
   * - Crisp digital KM/H, MODE (`FLIGHT VTOL` / `DRIVE`), ALT (`ALT 084m`), FLT energy bar (`FLT 86%`)
   * - Live Artificial Horizon pitch/roll attitude indicator (tilts, pitches & barrel-rolls dynamically!)
   * - Live G-Force Radar with 6-point glowing trail, NITRO bar & Folding Hover-Pod telemetry
   */
  private drawCybercabCenterScreen(
    car: Vehicle,
    dt: number,
    flying: boolean,
    flightBlend: number,
    flightThrust: number,
    flightEnergy: number,
    altitude: number,
    sideflipActive: boolean,
    flashOn: boolean,
  ): void {
    const ctx = this.centerCtx!;
    const W = 512;
    ctx.drawImage(this.centerStatic, 0, 0);

    // Live header accent line & bold MODE pill
    const headerCol = sideflipActive
      ? (flashOn ? '#ff2a9d' : '#00f5ff')
      : car.boosting
        ? '#fcee0a'
        : flying
          ? '#00f5ff'
          : '#c9ad6a';
    ctx.fillStyle = headerCol;
    ctx.fillRect(6, 32, W - 12, 2);

    // Center-top MODE pill (`FLIGHT VTOL` / `DRIVE` / `360° FLIP`)
    const pillX = 216;
    ctx.fillStyle = sideflipActive ? '#ff2a9d' : flying ? '#00f5ff' : '#c9ad6a';
    ctx.fillRect(pillX, 9, 118, 20);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#050811';
    ctx.fillText(sideflipActive ? '360° SIDEFLIP' : flying ? 'FLIGHT VTOL' : 'DRIVE AWD', pillX + 59, 19);

    // Top-right Drive Mode badge
    const mode = car.driveMode;
    const modeCol = mode === 'drift' ? '#ff2a9d' : mode === 'pro' ? '#ff4a6e' : '#00f0ff';
    ctx.textAlign = 'right';
    ctx.font = '800 11px "JetBrains Mono", monospace';
    ctx.fillStyle = modeCol;
    ctx.fillText(mode === 'drift' ? 'DRIFT' : mode === 'pro' ? 'PRO' : 'SPORT', W - 14, 19);

    // --- LEFT COLUMN: Digital KM/H, ALT, FLT Energy Bar & NITRO Bar ---
    const kmh = clamp(Math.round(car.speed * 3.6), 0, 499);
    ctx.textAlign = 'left';
    ctx.font = '800 54px "JetBrains Mono", monospace';
    ctx.fillStyle = car.boosting ? '#fcee0a' : flying ? '#e8fdff' : '#ffffff';
    ctx.fillText(SPEED_STRINGS[kmh], 14, 76);

    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#8cb4c8';
    ctx.fillText('KM/H', 118, 88);

    // Prominent ALTITUDE box (`ALT 084m`)
    const altInt = clamp(Math.round(altitude), 0, 399);
    ctx.fillStyle = flying ? 'rgba(0, 74, 96, 0.72)' : 'rgba(18, 24, 38, 0.85)';
    ctx.fillRect(14, 106, 136, 30);
    ctx.strokeStyle = flying ? '#00f5ff' : 'rgba(201, 173, 106, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(14, 106, 136, 30);
    ctx.textAlign = 'center';
    ctx.font = '800 16px "JetBrains Mono", monospace';
    ctx.fillStyle = flying || altitude > 1.5 ? '#00f5ff' : '#ebd294';
    ctx.fillText(ALT_STRINGS[altInt], 82, 122);

    // Live FLT Energy bar (`FLT 86%`)
    const fltPct = clamp(Math.round(flightEnergy * 100), 0, 100);
    const fltBarW = Math.round(flightEnergy * 132);
    if (fltBarW > 0) {
      ctx.fillStyle = flightEnergy < 0.2 && flashOn ? '#ff2a6d' : flying ? '#00f5ff' : '#40d8ff';
      ctx.fillRect(16, 164, fltBarW, 12);
    }
    ctx.textAlign = 'right';
    ctx.font = '800 11px "JetBrains Mono", monospace';
    ctx.fillStyle = flightEnergy < 0.2 ? '#ff4a82' : '#00f5ff';
    ctx.fillText(PCT_STRINGS[fltPct], 150, 152);

    // Live NITRO bar
    const nitroFrac = clamp(car.nitro, 0, 1);
    const nitroPct = clamp(Math.round(nitroFrac * 100), 0, 100);
    const nitroBarW = Math.round(nitroFrac * 132);
    if (nitroBarW > 0) {
      ctx.fillStyle = car.boosting ? (flashOn ? '#fcee0a' : '#40ffff') : '#ffd666';
      ctx.fillRect(16, 212, nitroBarW, 12);
    }
    ctx.fillStyle = car.boosting ? (flashOn ? '#fcee0a' : '#40ffff') : '#fcee0a';
    ctx.fillText(car.boosting ? 'OVRDRV' : PCT_STRINGS[nitroPct], 150, 200);

    // --- CENTER COLUMN: LIVE ARTIFICIAL HORIZON (Attitude Pitch & Roll Indicator!) ---
    const hx = 263;
    const hy = 136;
    const hr = 82;

    // Extract exact pitch & roll from car.orientation quaternion (zero allocations!)
    const q = car.orientation;
    const qx = q.x;
    const qy = q.y;
    const qz = q.z;
    const qw = q.w;
    const fy = clamp(2 * (qy * qz - qw * qx), -1, 1);
    const ry = 2 * (qx * qy + qw * qz);
    const uy = 1 - 2 * (qx * qx + qz * qz);
    const pitch = Math.asin(fy); // + = nose up
    const roll = Math.atan2(ry, uy); // + = right bank (left side up)
    const pitchPx = clamp(pitch * 125, -hr * 0.92, hr * 0.92);

    ctx.save();
    ctx.beginPath();
    ctx.arc(hx, hy, hr, 0, Math.PI * 2);
    ctx.clip();

    // Rotate horizon opposite car roll (-roll) and shift vertically with pitch (+pitchPx)
    ctx.translate(hx, hy);
    ctx.rotate(-roll);

    // Sky hemisphere (deep cyber night-blue -> electric horizon cyan)
    const skyGrad = ctx.createLinearGradient(0, pitchPx - hr * 1.5, 0, pitchPx);
    skyGrad.addColorStop(0, '#041226');
    skyGrad.addColorStop(0.68, '#083354');
    skyGrad.addColorStop(1, '#0c6b8e');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(-hr * 1.6, pitchPx - hr * 2.2, hr * 3.2, hr * 2.2);

    // Ground hemisphere (obsidian cyber-magenta -> dark indigo grid)
    const gndGrad = ctx.createLinearGradient(0, pitchPx, 0, pitchPx + hr * 1.5);
    gndGrad.addColorStop(0, '#2a1336');
    gndGrad.addColorStop(0.45, '#130c1f');
    gndGrad.addColorStop(1, '#07060d');
    ctx.fillStyle = gndGrad;
    ctx.fillRect(-hr * 1.6, pitchPx, hr * 3.2, hr * 2.2);

    // Glowing electric-cyan artificial horizon line
    ctx.strokeStyle = '#00f5ff';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(-hr * 1.3, pitchPx);
    ctx.lineTo(hr * 1.3, pitchPx);
    ctx.stroke();

    // Avionics pitch ladder ticks (+20°, +10°, -10°, -20°)
    ctx.strokeStyle = 'rgba(220, 250, 255, 0.72)';
    ctx.lineWidth = 1.4;
    for (const deg of [-20, -10, 10, 20]) {
      const ly = pitchPx - (deg * Math.PI / 180) * 125;
      const halfW = Math.abs(deg) === 10 ? 22 : 34;
      ctx.beginPath();
      ctx.moveTo(-halfW, ly);
      ctx.lineTo(-8, ly);
      ctx.moveTo(8, ly);
      ctx.lineTo(halfW, ly);
      ctx.stroke();
    }
    ctx.restore();

    // Outer circular avionics bezel & top bank-angle tick marks
    ctx.strokeStyle = flying ? '#00f5ff' : '#c9ad6a';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(hx, hy, hr, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(235, 210, 148, 0.65)';
    ctx.lineWidth = 1.5;
    for (const aDeg of [-45, -30, -15, 0, 15, 30, 45]) {
      const a = (-90 + aDeg) * (Math.PI / 180);
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const rIn = aDeg === 0 ? hr - 9 : hr - 6;
      ctx.beginPath();
      ctx.moveTo(hx + ca * rIn, hy + sa * rIn);
      ctx.lineTo(hx + ca * hr, hy + sa * hr);
      ctx.stroke();
    }

    // Fixed Champagne-Gold Cybercab Center Boresight Wings (— v —)
    ctx.strokeStyle = '#ffd666';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(hx - 34, hy);
    ctx.lineTo(hx - 12, hy);
    ctx.lineTo(hx - 6, hy + 7);
    ctx.moveTo(hx + 34, hy);
    ctx.lineTo(hx + 12, hy);
    ctx.lineTo(hx + 6, hy + 7);
    ctx.stroke();
    ctx.fillStyle = '#00f5ff';
    ctx.beginPath();
    ctx.arc(hx, hy, 2.8, 0, Math.PI * 2);
    ctx.fill();

    // Live numeric Pitch & Roll degrees under the Artificial Horizon
    const pitchDeg = Math.round((pitch * 180) / Math.PI);
    const rollDeg = Math.round((roll * 180) / Math.PI);
    ctx.textAlign = 'center';
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#9fefff';
    ctx.fillText(`PITCH ${pitchDeg >= 0 ? '+' : ''}${pitchDeg}°  ROLL ${rollDeg >= 0 ? '+' : ''}${rollDeg}°`, hx, 236);

    // --- RIGHT COLUMN: Live G-Force Radar + Hover-Pod Status ---
    const gx = 439;
    const gy = 102;
    const latG = clamp(-car.acceleration.x / G, -1.6, 1.6);
    const lonG = clamp(car.acceleration.z / G, -1.6, 1.6);
    const dotX = gx + (latG / 1.5) * 40;
    const dotY = gy - (lonG / 1.5) * 40;

    this.gTrailAccum += dt;
    if (this.gTrailAccum >= 0.032 || dt === 0) {
      this.gTrailAccum = 0;
      this.gTrailX[this.gTrailHead] = dotX;
      this.gTrailY[this.gTrailHead] = dotY;
      this.gTrailHead = (this.gTrailHead + 1) % 6;
    }

    for (let i = 0; i < 6; i++) {
      const idx = (this.gTrailHead + i) % 6;
      const tx = this.gTrailX[idx];
      const ty = this.gTrailY[idx];
      if (tx === 0 && ty === 0) continue;
      const a = ((i + 1) / 6) * 0.45;
      ctx.fillStyle = `rgba(0, 240, 255, ${a.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(tx, ty, 2.0 + i * 0.3, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = car.boosting ? '#fcee0a' : flying ? '#00f5ff' : '#ffd666';
    ctx.beginPath();
    ctx.arc(dotX, dotY, 4.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(dotX, dotY, 2.0, 0, Math.PI * 2);
    ctx.fill();

    const totalG = Math.hypot(latG, lonG);
    ctx.textAlign = 'center';
    ctx.font = '700 10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#d4f4ff';
    ctx.fillText(`${totalG.toFixed(2)} G`, gx, 156);

    // Folding Hover-Pod angle + live VTOL Thrust output bars
    const foldDeg = Math.round(smoothstep(0, 1, flightBlend) * 90);
    ctx.font = '800 11px "JetBrains Mono", monospace';
    ctx.fillStyle = flying ? '#00f5ff' : '#ebd294';
    ctx.fillText(flying ? `VTOL ${foldDeg}° LOCK` : `ROAD ${foldDeg}°`, gx, 204);

    // 8 crisp thruster output bars
    const thrustLevel = flying ? clamp(0.28 + flightThrust * 0.72, 0, 1) : clamp(car.speed / 80, 0, 1);
    for (let i = 0; i < 8; i++) {
      const lit = (i + 1) / 8 <= thrustLevel + 0.05;
      ctx.fillStyle = !lit
        ? 'rgba(0, 240, 255, 0.14)'
        : car.boosting
          ? '#fcee0a'
          : flying
            ? '#00f5ff'
            : '#c9ad6a';
      ctx.fillRect(386 + i * 13.5, 217, 10, 14);
    }

    this.centerTex.needsUpdate = true;
  }

  private drawWindshieldHud(
    car: Vehicle,
    rpmFrac: number,
    flashOn: boolean,
    flying: boolean,
    flightBlend: number,
    flightEnergy: number,
    altitude: number,
    sideflipActive: boolean,
  ): void {
    const ctx = this.hudCtx!;
    const W = 256;
    const H = 96;
    ctx.clearRect(0, 0, W, H);

    const accent = car.boosting ? '#fcee0a' : '#00f5ff';
    const flightHud = flying || flightBlend > 0.15;

    // Subtle glowing HUD corner brackets
    ctx.strokeStyle = car.boosting ? 'rgba(252, 238, 10, 0.72)' : 'rgba(0, 240, 255, 0.64)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(20, 12);
    ctx.lineTo(10, 12);
    ctx.lineTo(10, 78);
    ctx.lineTo(20, 78);
    ctx.moveTo(W - 20, 12);
    ctx.lineTo(W - 10, 12);
    ctx.lineTo(W - 10, 78);
    ctx.lineTo(W - 20, 78);
    ctx.stroke();

    const kmh = clamp(Math.round(car.speed * 3.6), 0, 499);
    ctx.textBaseline = 'middle';

    if (flightHud) {
      // --- FLIGHT MODE WINDSHIELD AVIONICS PROJECTION ---
      // Dynamic glowing flight attitude chevrons tilting smoothly with live car roll & pitch!
      const q = car.orientation;
      const fy = clamp(2 * (q.y * q.z - q.w * q.x), -1, 1);
      const ry = 2 * (q.x * q.y + q.w * q.z);
      const uy = 1 - 2 * (q.x * q.x + q.z * q.z);
      const pitchOff = clamp(Math.asin(fy) * 26, -12, 12);
      const roll = Math.atan2(ry, uy);

      ctx.save();
      ctx.translate(128, 42 + pitchOff);
      ctx.rotate(-roll);
      ctx.strokeStyle = sideflipActive ? '#ff2a9d' : 'rgba(0, 245, 255, 0.85)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      // Left & right attitude wing bars + center flight-path chevron
      ctx.moveTo(-48, 0);
      ctx.lineTo(-20, 0);
      ctx.lineTo(-14, 6);
      ctx.moveTo(48, 0);
      ctx.lineTo(20, 0);
      ctx.lineTo(14, 6);
      // Outer glowing chevrons (<   >)
      ctx.moveTo(-58, -7);
      ctx.lineTo(-65, 0);
      ctx.lineTo(-58, 7);
      ctx.moveTo(58, -7);
      ctx.lineTo(65, 0);
      ctx.lineTo(58, 7);
      ctx.stroke();
      ctx.restore();

      // Left speed readout
      ctx.textAlign = 'left';
      ctx.font = '800 28px "JetBrains Mono", monospace';
      ctx.fillStyle = accent;
      ctx.fillText(SPEED_STRINGS[kmh], 18, 36);
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(180, 245, 255, 0.85)';
      ctx.fillText('KM/H', 18, 56);

      // Right live ALTITUDE readout (`ALT 084m`)
      const altInt = clamp(Math.round(altitude), 0, 399);
      ctx.textAlign = 'right';
      ctx.font = '800 18px "JetBrains Mono", monospace';
      ctx.fillStyle = '#00f5ff';
      ctx.fillText(ALT_STRINGS[altInt], W - 18, 34);

      const fltPct = clamp(Math.round(flightEnergy * 100), 0, 100);
      ctx.font = '700 11px "JetBrains Mono", monospace';
      ctx.fillStyle = flightEnergy < 0.2 && flashOn ? '#ff2a6d' : '#ffd666';
      ctx.fillText(`FLT ${PCT_STRINGS[fltPct]}`, W - 18, 54);

      // Bottom FLT energy projection bar
      const barX = 24;
      const barY = 74;
      const barW = 208;
      ctx.fillStyle = 'rgba(0, 240, 255, 0.16)';
      ctx.fillRect(barX, barY, barW, 6);
      const fillW = Math.round(flightEnergy * barW);
      if (fillW > 0) {
        ctx.fillStyle = flightEnergy < 0.2 ? (flashOn ? '#ff2a6d' : '#ffffff') : car.boosting ? '#fcee0a' : '#00f5ff';
        ctx.fillRect(barX, barY, fillW, 6);
      }

      if (sideflipActive || car.boosting) {
        ctx.textAlign = 'center';
        ctx.font = '800 11px "JetBrains Mono", monospace';
        ctx.fillStyle = sideflipActive ? (flashOn ? '#ff2a9d' : '#00f5ff') : (flashOn ? '#fcee0a' : '#40ffff');
        ctx.fillText(sideflipActive ? '>> 360° SIDEFLIP <<' : '>> AFTERBURNER <<', 128, 13);
      }
    } else {
      // --- ROAD DRIVE WINDSHIELD HUD PROJECTION ---
      const gearLabel = GEAR_STRINGS[car.drivetrain.gear] ?? '1';
      ctx.textAlign = 'right';
      ctx.font = '800 44px "JetBrains Mono", monospace';
      ctx.fillStyle = accent;
      ctx.fillText(SPEED_STRINGS[kmh], 154, 41);

      ctx.textAlign = 'left';
      ctx.font = '700 12px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(180, 245, 255, 0.85)';
      ctx.fillText('KM/H', 160, 50);

      // Gear glyph
      ctx.textAlign = 'center';
      ctx.font = '900 30px "JetBrains Mono", monospace';
      ctx.fillStyle = rpmFrac > 0.94 && flashOn ? '#ff2a6d' : this.layout.isCybercab ? '#ffd666' : '#fcee0a';
      ctx.fillText(this.layout.isCybercab ? (car.drivetrain.gear < 0 ? 'R' : 'D') : gearLabel, 220, 41);

      // Micro RPM / Electric Power bar underneath
      const barX = 24;
      const barY = 72;
      const barW = 208;
      ctx.fillStyle = 'rgba(0, 240, 255, 0.16)';
      ctx.fillRect(barX, barY, barW, 6);
      const fillFrac = this.layout.isCybercab ? clamp(car.speed / 82, 0, 1) : clamp(rpmFrac, 0, 1);
      const fillW = Math.round(fillFrac * barW);
      if (fillW > 0) {
        ctx.fillStyle = fillFrac > 0.93 ? (flashOn ? '#ff2a6d' : '#ffffff') : fillFrac > 0.74 ? '#fcee0a' : '#00f0ff';
        ctx.fillRect(barX, barY, fillW, 6);
      }

      if (sideflipActive || car.boosting) {
        ctx.textAlign = 'center';
        ctx.font = '800 11px "JetBrains Mono", monospace';
        ctx.fillStyle = sideflipActive ? (flashOn ? '#ff2a9d' : '#00f5ff') : (flashOn ? '#fcee0a' : '#40ffff');
        ctx.fillText(sideflipActive ? '>> 360° SIDEFLIP <<' : '>> OVERDRIVE <<', 128, 15);
      }
    }

    this.hudTex.needsUpdate = true;
  }

  /** Cleanly release all cockpit GPU geometries, materials, and CanvasTextures. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const g of this.ownedGeometries) g.dispose();
    this.ownedGeometries.length = 0;
    for (const m of this.ownedMaterials) m.dispose();
    this.ownedMaterials.length = 0;
    for (const t of this.ownedTextures) t.dispose();
    this.ownedTextures.length = 0;
    this.group.clear();
  }
}
