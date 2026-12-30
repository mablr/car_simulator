import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { F1CarId } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { stepWheelSpring, type Shell, type WheelSpring } from './interior';
import { alcantaraPbr, brushedMetalPbr, carbonTwillPbr } from './pbrTextures';
import { lettering } from './texture';

type Spot = [x: number, y: number, z: number];

/** Centered 2023 Formula 1 RB19 driver eye position (car axes: +X left, +Y up, +Z forward, y = 0 on road). */
export const RB19_EYE: [number, number, number] = [0, 0.72, -0.02];

/** Authentic fast Formula 1 steering rack ratio (~180° lock-to-lock at 23° road wheel angle). */
const STEERING_RATIO = 5.2;

// 2023 Oracle Red Bull Racing RB19 cockpit palette
// Note: PBR-textured carbon/alcantara/titanium materials carry calibrated dark/metallic albedo maps,
// so vertex tints stay neutral-bright to avoid crushing the weave/nap/brushed grain.
const RB_NAVY = 0x0c1630;
const RB_YELLOW = 0xfcd700;
const RB_CRIMSON = 0xdc143c;

interface CockpitTheme {
  readonly primary: number;
  readonly accent: number;
  readonly secondary: number;
  readonly noseTip: number;
  readonly primaryCss: string;
  readonly accentCss: string;
  readonly secondaryCss: string;
  readonly noseTipCss: string;
  readonly paintRoughness: number;
  readonly paintMetalness: number;
  readonly paintClearcoat: number;
  readonly paintClearcoatRoughness: number;
  readonly oledHeader: string;
  readonly numberText: string;
  readonly numberOutlineCss: string;
  readonly numberFillCss: string;
  readonly noseBrand: string;
  readonly fallbackRgba: [number, number, number, number];
}

const COCKPIT_THEMES: Record<F1CarId, CockpitTheme> = {
  rb19: {
    primary: RB_NAVY,
    accent: RB_YELLOW,
    secondary: RB_CRIMSON,
    noseTip: RB_YELLOW,
    primaryCss: '#0c1630',
    accentCss: '#fcd700',
    secondaryCss: '#dc143c',
    noseTipCss: '#fcd700',
    paintRoughness: 0.50,
    paintMetalness: 0.18,
    paintClearcoat: 0.22,
    paintClearcoatRoughness: 0.38,
    oledHeader: 'RB19 · RACE',
    numberText: '1',
    numberOutlineCss: '#dc143c',
    numberFillCss: '#f5f7fb',
    noseBrand: 'ORACLE',
    fallbackRgba: [12, 22, 48, 255],
  },
  w14: {
    primary: 0x111317,
    accent: 0x00d2be,
    secondary: 0xc8102e,
    noseTip: 0x111317,
    primaryCss: '#111317',
    accentCss: '#00d2be',
    secondaryCss: '#c8102e',
    noseTipCss: '#111317',
    paintRoughness: 0.42,
    paintMetalness: 0.22,
    paintClearcoat: 0.34,
    paintClearcoatRoughness: 0.26,
    oledHeader: 'W14 · PETRONAS',
    numberText: '44',
    numberOutlineCss: '#00d2be',
    numberFillCss: '#e8ff00',
    noseBrand: 'PETRONAS',
    fallbackRgba: [17, 19, 23, 255],
  },
  sf23: {
    primary: 0xdc0000,
    accent: 0xffeb00,
    secondary: 0x14161a,
    noseTip: 0xdc0000,
    primaryCss: '#dc0000',
    accentCss: '#ffeb00',
    secondaryCss: '#14161a',
    noseTipCss: '#dc0000',
    paintRoughness: 0.44,
    paintMetalness: 0.16,
    paintClearcoat: 0.26,
    paintClearcoatRoughness: 0.34,
    oledHeader: 'SF-23 · SCUDERIA',
    numberText: '16',
    numberOutlineCss: '#14161a',
    numberFillCss: '#ffffff',
    noseBrand: 'Santander',
    fallbackRgba: [220, 0, 0, 255],
  },
  mcl60: {
    primary: 0xff8000,
    accent: 0x47c7fc,
    secondary: 0x14161a,
    noseTip: 0xff8000,
    primaryCss: '#ff8000',
    accentCss: '#47c7fc',
    secondaryCss: '#14161a',
    noseTipCss: '#ff8000',
    paintRoughness: 0.42,
    paintMetalness: 0.16,
    paintClearcoat: 0.30,
    paintClearcoatRoughness: 0.30,
    oledHeader: 'MCL60 · PAPAYA',
    numberText: '4',
    numberOutlineCss: '#14161a',
    numberFillCss: '#d8ff00',
    noseBrand: 'OKX',
    fallbackRgba: [255, 128, 0, 255],
  },
  amr23: {
    primary: 0x00594f,
    accent: 0xcedc00,
    secondary: 0xdce4e2,
    noseTip: 0x00594f,
    primaryCss: '#00594f',
    accentCss: '#cedc00',
    secondaryCss: '#dce4e2',
    noseTipCss: '#00594f',
    paintRoughness: 0.24,
    paintMetalness: 0.48,
    paintClearcoat: 0.80,
    paintClearcoatRoughness: 0.14,
    oledHeader: 'AMR23 · ARAMCO',
    numberText: '14',
    numberOutlineCss: '#003830',
    numberFillCss: '#cedc00',
    noseBrand: 'aramco',
    fallbackRgba: [0, 89, 79, 255],
  },
};
const CARBON_DARK = 0x9aa2b0;
const CARBON_MID = 0xd8dfe8;
const ALCANTARA = 0xc8ccd4;
const FOAM_BLACK = 0x868a94;
const TITANIUM = 0xd8dce4;
const ALU_BRIGHT = 0xf2f6fc;
const DIAL_CYAN = 0x26c6da;
const DIAL_ORANGE = 0xff7043;
const DIAL_GREEN = 0x2ecc71;
const DIAL_BLUE = 0x2979ff;
const DIAL_WHITE = 0xe8ecf2;

const LED_GREEN_ON = 0x20f462;
const LED_GREEN_OFF = 0x081c0e;
const LED_RED_ON = 0xff2222;
const LED_RED_OFF = 0x220808;
const LED_MAG_ON = 0xd838ff;
const LED_MAG_OFF = 0x1a0924;
const LED_FLASH_ON = 0x66e6ff;
const LED_FLASH_OFF = 0x120820;

const SIDE_AMBER_ON = 0xffb300;
const SIDE_CYAN_ON = 0x26e6ff;
const SIDE_RED_ON = 0xff2626;
const SIDE_LED_OFF = 0x12141a;

/** HDR multipliers so lit RPM shift LEDs and marshal indicators catch crisp bloom in cockpit view. */
const LED_BLOOM_BOOST = 1.75;
const LED_FLASH_BLOOM_BOOST = 2.15;
const SIDE_LED_BLOOM_BOOST = 1.55;

const OLED_W = 512;
const OLED_H = 320;
const LED_COUNT = 15;
const SHIFT_FLASH_RPM = 13000;

/** Precomputed RPM fraction thresholds for the 15 brow shift-light LEDs: 5 green, 5 red, 5 blue/magenta. */
const LED_THRESHOLDS = new Float32Array([
  // 5 Green (75% .. 86% redline)
  0.75, 0.772, 0.794, 0.816, 0.838,
  // 5 Red (86% .. 94% redline)
  0.86, 0.876, 0.892, 0.908, 0.924,
  // 5 Blue/Magenta (94% .. 100% redline)
  0.94, 0.952, 0.964, 0.976, 0.988,
]);

// ---------------------------------------------------------------------------
// Node-safe CanvasTexture & Geometry Builders
// ---------------------------------------------------------------------------

function safeDrawn(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  anisotropy = 8,
  fallbackRgba: [number, number, number, number] = [24, 26, 32, 255],
): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array(fallbackRgba), 1, 1);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) draw(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function makeDynamicTexture(
  width: number,
  height: number,
  init: (ctx: CanvasRenderingContext2D) => void,
): { texture: THREE.Texture; ctx: CanvasRenderingContext2D | null } {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([6, 8, 12, 255]), 1, 1);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return { texture: tex, ctx: null };
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) init(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return { texture: tex, ctx };
}

/** Clones a cached `pbrTextures` handle with custom tiling so module-level caches are never mutated or disposed. */
function cloneTiled(src: THREE.Texture, repeatX: number, repeatY = repeatX): THREE.Texture {
  const tex = src.clone();
  tex.colorSpace = src.colorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = src.minFilter;
  tex.magFilter = src.magFilter;
  tex.generateMipmaps = src.generateMipmaps;
  tex.anisotropy = src.anisotropy;
  tex.repeat.set(repeatX, repeatY);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural 2023 F1 forward nose deck & nose cone livery texture tailored per team.
 * UV convention: u in [0, 1] across width (+X left to -X right), v in [0, 1] from rear cockpit lip (z=0.56) to nose tip (z=2.52).
 */
function drawNoseLivery(ctx: CanvasRenderingContext2D, carId: F1CarId = 'rb19') {
  const W = 512;
  const H = 1024;
  const theme = COCKPIT_THEMES[carId];
  ctx.fillStyle = theme.primaryCss;
  ctx.fillRect(0, 0, W, H);

  // Subtle longitudinal aero shading along outer shoulders
  const sideShade = ctx.createLinearGradient(0, 0, W, 0);
  sideShade.addColorStop(0, 'rgba(0,0,0,0.30)');
  sideShade.addColorStop(0.16, 'rgba(0,0,0,0)');
  sideShade.addColorStop(0.5, 'rgba(255,255,255,0.05)');
  sideShade.addColorStop(0.84, 'rgba(0,0,0,0)');
  sideShade.addColorStop(1, 'rgba(0,0,0,0.30)');
  ctx.fillStyle = sideShade;
  ctx.fillRect(0, 0, W, H);

  if (carId === 'rb19') {
    const yellowEnd = Math.round(H * 0.28);
    ctx.fillStyle = '#fcd700';
    ctx.fillRect(0, 0, W, yellowEnd);
    ctx.beginPath();
    ctx.moveTo(0, yellowEnd - 24);
    ctx.quadraticCurveTo(W * 0.5, yellowEnd + 54, W, yellowEnd - 24);
    ctx.lineTo(W, yellowEnd - 44);
    ctx.lineTo(0, yellowEnd - 44);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#dc143c';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(0, yellowEnd - 22);
    ctx.quadraticCurveTo(W * 0.5, yellowEnd + 56, W, yellowEnd - 22);
    ctx.stroke();

    const emblemY = Math.round(H * 0.38);
    ctx.fillStyle = '#fcd700';
    ctx.beginPath();
    ctx.arc(W * 0.5, emblemY, 44, 0, Math.PI * 2);
    ctx.fill();
    for (const s of [-1, 1]) {
      ctx.save();
      ctx.translate(W * 0.5, emblemY);
      ctx.scale(s, 1);
      ctx.fillStyle = '#dc143c';
      ctx.beginPath();
      ctx.moveTo(8, -14);
      ctx.quadraticCurveTo(46, -28, 92, -16);
      ctx.quadraticCurveTo(118, -8, 128, 14);
      ctx.lineTo(106, 22);
      ctx.quadraticCurveTo(72, 12, 42, 22);
      ctx.lineTo(18, 12);
      ctx.quadraticCurveTo(4, 2, 8, -14);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#dc143c';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(14, -12);
      ctx.quadraticCurveTo(2, -26, 12, -32);
      ctx.stroke();
      ctx.restore();
    }
  } else if (carId === 'w14') {
    // Sweeping Petronas teal flank pinstripes converging down the exposed carbon nose
    ctx.strokeStyle = '#00d2be';
    ctx.lineWidth = 16;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(W * 0.5 + s * 220, H);
      ctx.quadraticCurveTo(W * 0.5 + s * 170, H * 0.48, W * 0.5 + s * 90, 0);
      ctx.stroke();
    }
    // Silver 3-pointed Mercedes-Benz star on nose tip
    const sy = Math.round(H * 0.24);
    ctx.save();
    ctx.translate(W * 0.5, sy);
    ctx.strokeStyle = '#dce2ea';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(0, 0, 56, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#eef3fa';
    for (let i = 0; i < 3; i++) {
      const a = -Math.PI / 2 + (i * Math.PI * 2) / 3;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a - 0.16) * 14, Math.sin(a - 0.16) * 14);
      ctx.lineTo(Math.cos(a) * 52, Math.sin(a) * 52);
      ctx.lineTo(Math.cos(a + 0.16) * 14, Math.sin(a + 0.16) * 14);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  } else if (carId === 'sf23') {
    // Subtle Italian tricolore accent near nose tip + yellow Scuderia Ferrari shield
    ctx.fillStyle = '#009246';
    ctx.fillRect(W * 0.34, H * 0.12, W * 0.32, 9);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(W * 0.34, H * 0.13, W * 0.32, 9);
    ctx.fillStyle = '#ce2b37';
    ctx.fillRect(W * 0.34, H * 0.14, W * 0.32, 9);
    // Yellow Scuderia Ferrari shield crest
    const sy = Math.round(H * 0.30);
    ctx.save();
    ctx.translate(W * 0.5, sy);
    ctx.fillStyle = '#ffeb00';
    ctx.strokeStyle = '#14161a';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-42, -52);
    ctx.lineTo(42, -52);
    ctx.lineTo(38, 12);
    ctx.quadraticCurveTo(22, 48, 0, 58);
    ctx.quadraticCurveTo(-22, 48, -38, 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#14161a';
    ctx.beginPath();
    ctx.arc(0, 2, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else if (carId === 'mcl60') {
    // Exposed carbon flank triangles + vibrant Cerulean Blue geometric accent chevrons on Papaya nose
    ctx.fillStyle = '#14161a';
    ctx.beginPath();
    ctx.moveTo(0, H * 0.24);
    ctx.lineTo(W * 0.24, H * 0.52);
    ctx.lineTo(0, H * 0.92);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(W, H * 0.24);
    ctx.lineTo(W * 0.76, H * 0.52);
    ctx.lineTo(W, H * 0.92);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#47c7fc';
    ctx.fillRect(W * 0.18, H * 0.16, W * 0.64, 24);
    // McLaren speedmark swoosh near tip
    ctx.fillStyle = '#14161a';
    ctx.beginPath();
    ctx.moveTo(W * 0.34, H * 0.34);
    ctx.quadraticCurveTo(W * 0.54, H * 0.27, W * 0.68, H * 0.31);
    ctx.quadraticCurveTo(W * 0.54, H * 0.33, W * 0.38, H * 0.38);
    ctx.closePath();
    ctx.fill();
  } else {
    // Aston Martin AMR23: neon lime-yellow pinstripes tracing the metallic British Racing Green nose + silver wings
    ctx.strokeStyle = '#cedc00';
    ctx.lineWidth = 14;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(W * 0.5 + s * 224, H);
      ctx.quadraticCurveTo(W * 0.5 + s * 176, H * 0.50, W * 0.5 + s * 86, 0);
      ctx.stroke();
    }
    const wy = Math.round(H * 0.28);
    ctx.fillStyle = '#e8eff2';
    ctx.beginPath();
    ctx.moveTo(W * 0.5 - 88, wy - 14);
    ctx.lineTo(W * 0.5 + 88, wy - 14);
    ctx.lineTo(W * 0.5 + 56, wy + 16);
    ctx.lineTo(W * 0.5 - 56, wy + 16);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#00594f';
    ctx.fillRect(W * 0.5 - 52, wy - 4, 104, 8);
  }

  // Forward racing number (upright looking forward along +Z)
  const numY = Math.round(H * 0.59);
  ctx.save();
  ctx.translate(W * 0.5, numY);
  ctx.transform(1, 0, -0.14, 1, 0, 0);
  if (carId === 'rb19') {
    ctx.fillStyle = '#dc143c';
    ctx.beginPath();
    ctx.moveTo(-28, -96);
    ctx.lineTo(44, -96);
    ctx.lineTo(44, 98);
    ctx.lineTo(-14, 98);
    ctx.lineTo(-14, -44);
    ctx.lineTo(-56, -24);
    ctx.lineTo(-56, -64);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#f5f7fb';
    ctx.beginPath();
    ctx.moveTo(-22, -88);
    ctx.lineTo(34, -88);
    ctx.lineTo(34, 88);
    ctx.lineTo(-6, 88);
    ctx.lineTo(-6, -50);
    ctx.lineTo(-48, -32);
    ctx.lineTo(-48, -60);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fcd700';
    ctx.fillRect(-52, 108, 108, 10);
  } else {
    ctx.font = '900 176px "Helvetica Neue", Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 14;
    ctx.strokeStyle = theme.numberOutlineCss;
    ctx.strokeText(theme.numberText, 0, 0);
    ctx.fillStyle = theme.numberFillCss;
    ctx.fillText(theme.numberText, 0, 0);
    ctx.fillStyle = theme.accentCss;
    ctx.fillRect(-76, 98, 152, 10);
  }
  ctx.restore();

  // Subtle panel-line seams & carbon inspection hatch ahead of cockpit
  ctx.strokeStyle = 'rgba(255,255,255,0.09)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(W * 0.24, H * 0.78);
  ctx.lineTo(W * 0.76, H * 0.78);
  ctx.moveTo(W * 0.14, H * 0.48);
  ctx.lineTo(W * 0.86, H * 0.48);
  ctx.stroke();

  lettering(ctx, theme.noseBrand, '800 34px', '#f0f4fa', W * 0.5, Math.round(H * 0.86));
}

/** Parametric indexed quad-strip surface through at(u, v) for u, v in [0, 1]. */
function sheet(at: (u: number, v: number) => Spot, nu: number, nv: number, scale: [number, number] = [1, 1]) {
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      pos.push(...at(i / nu, j / nv));
      uv.push((i / nu) * scale[0], (j / nv) * scale[1]);
      if (i < nu && j < nv) {
        const a = j * (nu + 1) + i;
        index.push(a, a + 1, a + nu + 1, a + 1, a + nu + 2, a + nu + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

const path = (points: Spot[], closed = false) =>
  new THREE.CatmullRomCurve3(
    points.map((p) => new THREE.Vector3(...p)),
    closed,
    'centripetal',
  );

const tube = (points: Spot[], radius: number, steps = 20, sides = 10, closed = false) =>
  new THREE.TubeGeometry(path(points, closed), steps, radius, sides, closed);

/**
 * Sweep an aerodynamic oval / beveled cross-section along a 3D Catmull-Rom curve.
 * Uses a singularity-free reference up vector so vertical pylons never produce NaN normals.
 */
function sweptProfile(
  points: Spot[],
  profileAt: (t: number) => [halfSide: number, halfUp: number, bevel?: number],
  steps = 36,
  sides = 14,
  refUp: Spot = [0, 1, 0],
): THREE.BufferGeometry {
  const curve = path(points, false);
  const upRef = new THREE.Vector3(...refUp).normalize();
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];

  const tangent = new THREE.Vector3();
  const side = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const pt = new THREE.Vector3();
  const altUp = new THREE.Vector3(0, 0, 1);

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    curve.getPoint(t, pt);
    curve.getTangent(t, tangent).normalize();

    const ref = Math.abs(tangent.dot(upRef)) > 0.94 ? altUp : upRef;
    side.crossVectors(tangent, ref).normalize();
    normal.crossVectors(side, tangent).normalize();

    const [hs, hu, bevel = 0.22] = profileAt(t);
    for (let j = 0; j <= sides; j++) {
      const a = (j / sides) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Slight superellipse flattening for sculpted beveled F1 carbon appearance
      const sx = Math.sign(ca) * Math.pow(Math.abs(ca), 1 - bevel * 0.35) * hs;
      const sy = Math.sign(sa) * Math.pow(Math.abs(sa), 1 - bevel * 0.35) * hu;
      pos.push(
        pt.x + side.x * sx + normal.x * sy,
        pt.y + side.y * sx + normal.y * sy,
        pt.z + side.z * sx + normal.z * sy,
      );
      uv.push(t * 6, j / sides);
    }
  }

  const ring = sides + 1;
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < sides; j++) {
      const a = i * ring + j;
      const b = a + ring;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

const block = (w: number, h: number, d: number, round = 0.004) =>
  new RoundedBoxGeometry(w, h, d, 2, Math.min(round, w / 2.01, h / 2.01, d / 2.01));

const disc = (r: number, depth: number, steps = 20) =>
  new THREE.CylinderGeometry(r, r, depth, steps).rotateX(Math.PI / 2);

const move = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);

/** Merge static geometries sharing a material into a single draw call with per-vertex color tinting. */
class Kit {
  private readonly parts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  add(material: THREE.Material, g: THREE.BufferGeometry, color = 0xffffff) {
    const flat = g.index ? g.toNonIndexed() : g;
    if (flat !== g) g.dispose();
    if (!flat.attributes.normal) flat.computeVertexNormals();
    const n = flat.attributes.position.count;
    const c = new THREE.Color(color);
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(colors, i * 3);
    flat.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    if (!flat.attributes.uv) flat.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    for (const key of Object.keys(flat.attributes)) {
      if (key !== 'position' && key !== 'normal' && key !== 'uv' && key !== 'color') {
        flat.deleteAttribute(key);
      }
    }
    const list = this.parts.get(material);
    if (list) list.push(flat);
    else this.parts.set(material, [flat]);
    return this;
  }

  build(into: THREE.Object3D, trackedGeos: THREE.BufferGeometry[]) {
    for (const [material, list] of this.parts) {
      const merged = mergeGeometries(list, false);
      for (const g of list) g.dispose();
      if (!merged) continue;
      trackedGeos.push(merged);
      const mesh = new THREE.Mesh(merged, material);
      mesh.receiveShadow = !(material instanceof THREE.MeshBasicMaterial);
      into.add(mesh);
    }
  }
}

// ---------------------------------------------------------------------------
// PCU-8D Live OLED Telemetry Canvas Renderer
// ---------------------------------------------------------------------------

function drawPcu8dOled(
  ctx: CanvasRenderingContext2D,
  gear: number,
  speedKmh: number,
  rpm: number,
  redline: number,
  ersFrac: number,
  gx: number,
  gz: number,
  limiting: boolean,
  theme: CockpitTheme = COCKPIT_THEMES.rb19,
) {
  // Deep high-contrast OLED black
  ctx.fillStyle = '#04060b';
  ctx.fillRect(0, 0, OLED_W, OLED_H);

  // Subtle dark-navy telemetry bezel border
  ctx.strokeStyle = '#1d2940';
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, OLED_W - 4, OLED_H - 4);

  // --- Top Header Strip (Mode + Live RPM + Limiter Alert)
  ctx.fillStyle = '#0b1224';
  ctx.fillRect(6, 6, OLED_W - 12, 34);

  // Team accent corner pips
  ctx.fillStyle = theme.accentCss;
  ctx.fillRect(10, 11, 5, 24);
  ctx.fillStyle = theme.secondaryCss;
  ctx.fillRect(17, 11, 5, 24);

  ctx.font = '800 17px "Helvetica Neue", Helvetica, Arial, sans-serif';
  ctx.fillStyle = '#b9c6dc';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(theme.oledHeader, 30, 23);

  const rpmText = `${Math.round(rpm)} RPM`;
  ctx.textAlign = 'right';
  ctx.fillStyle = limiting ? '#ff4444' : '#eef3fa';
  ctx.fillText(rpmText, OLED_W - 16, 23);

  if (limiting) {
    ctx.fillStyle = '#dc143c';
    ctx.fillRect(212, 10, 88, 26);
    lettering(ctx, 'SHIFT', '900 16px', '#ffffff', 256, 23);
  } else {
    lettering(ctx, 'STRAT 5', '700 15px', '#fcd700', 256, 23);
  }

  // --- Segmented Live Horizontal RPM Bar (y = 46..68)
  const barX = 12;
  const barY = 46;
  const barW = OLED_W - 24;
  const barH = 22;
  const segments = 28;
  const gap = 3;
  const segW = (barW - gap * (segments - 1)) / segments;
  const rpmNorm = THREE.MathUtils.clamp(rpm / Math.max(1000, redline), 0, 1);
  const litSegs = Math.round(rpmNorm * segments);

  for (let i = 0; i < segments; i++) {
    const f = i / segments;
    const x = barX + i * (segW + gap);
    if (i < litSegs) {
      if (f < 0.65) ctx.fillStyle = '#22e65c';
      else if (f < 0.82) ctx.fillStyle = '#fcd700';
      else if (f < 0.93) ctx.fillStyle = '#ff2a2a';
      else ctx.fillStyle = '#e040ff';
    } else {
      ctx.fillStyle = '#151b29';
    }
    ctx.fillRect(x, barY, segW, barH);
  }

  // Divider below RPM bar
  ctx.fillStyle = '#1c263b';
  ctx.fillRect(10, 76, OLED_W - 20, 2);

  // --- Center Giant Crisp GEAR Panel (x = 178..334, y = 84..252)
  ctx.fillStyle = limiting ? '#240914' : '#0a101e';
  ctx.fillRect(178, 84, 156, 168);
  ctx.strokeStyle = limiting ? '#ff3860' : '#253554';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(178, 84, 156, 168);

  const gearLabel = gear < 0 ? 'R' : gear === 0 ? 'N' : `${Math.min(gear, 8)}`;
  const gearColor =
    gear < 0 ? '#ff4646' : gear === 0 ? '#fcd700' : limiting ? '#66f0ff' : '#ffffff';
  lettering(ctx, gearLabel, '900 144px', gearColor, 256, 166);
  lettering(ctx, 'GEAR', '700 14px', '#7c8ca8', 256, 238);

  // --- Left Column: KM/H Speed + Live 2D G-Force Indicator (x = 12..168)
  ctx.fillStyle = '#080d18';
  ctx.fillRect(12, 84, 156, 78);
  ctx.strokeStyle = '#1b263c';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(12, 84, 156, 78);

  lettering(ctx, `${speedKmh}`, '900 54px', '#f5f8fc', 90, 117);
  lettering(ctx, 'KM/H', '700 14px', '#7d8fab', 90, 149);

  // Live 2D G-Force Meter (F1 4.5G scale!)
  const gBoxY = 170;
  const gBoxH = 138;
  ctx.fillStyle = '#080d18';
  ctx.fillRect(12, gBoxY, 156, gBoxH);
  ctx.strokeStyle = '#1b263c';
  ctx.strokeRect(12, gBoxY, 156, gBoxH);

  const gcx = 90;
  const gcy = gBoxY + 66;
  const gr = 44;

  // Concentric 2G and 4G target rings + crosshairs
  ctx.strokeStyle = '#243452';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(gcx, gcy, gr, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(gcx, gcy, gr * 0.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(gcx - gr - 4, gcy);
  ctx.lineTo(gcx + gr + 4, gcy);
  ctx.moveTo(gcx, gcy - gr - 4);
  ctx.lineTo(gcx, gcy + gr + 4);
  ctx.stroke();

  // Live G vector dot (clamped cleanly to 4.5 G radius)
  const gMag = Math.hypot(gx, gz);
  const gMax = 4.5;
  const scale = gMag > gMax ? gMax / gMag : 1;
  const dotX = gcx + (gx * scale / gMax) * (gr - 4);
  const dotY = gcy + (gz * scale / gMax) * (gr - 4);

  // Subtle vector line from center to live G dot
  ctx.strokeStyle = gMag > 2.8 ? '#ff4646' : '#fcd700';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(gcx, gcy);
  ctx.lineTo(dotX, dotY);
  ctx.stroke();

  ctx.fillStyle = gMag > 2.8 ? '#ff3344' : '#fcd700';
  ctx.beginPath();
  ctx.arc(dotX, dotY, 6.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = '700 12px "Helvetica Neue", Helvetica, Arial, sans-serif';
  ctx.fillStyle = '#8b9cb8';
  ctx.textAlign = 'left';
  ctx.fillText('G-FORCE', 20, gBoxY + 14);
  ctx.textAlign = 'right';
  ctx.fillStyle = gMag > 2.8 ? '#ff5252' : '#fcd700';
  ctx.fillText(`${gMag.toFixed(1)}G`, 160, gBoxY + 14);
  lettering(ctx, '4G', '600 11px', '#5a6c8c', gcx + gr - 4, gcy - gr + 8);

  // --- Right Column: ERS / BOOST Bar + F1 Strategy Status (x = 344..500)
  ctx.fillStyle = '#080d18';
  ctx.fillRect(344, 84, 156, 168);
  ctx.strokeStyle = '#1b263c';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(344, 84, 156, 168);

  lettering(ctx, 'ERS / BOOST', '800 14px', '#26c6da', 422, 102);

  // High-contrast vertical segmented ERS/Boost bar
  const ersBarX = 362;
  const ersBarY = 118;
  const ersBarW = 46;
  const ersBarH = 120;
  const ersSegs = 12;
  const ersGap = 3;
  const ersSegH = (ersBarH - ersGap * (ersSegs - 1)) / ersSegs;
  const litErs = Math.round(THREE.MathUtils.clamp(ersFrac, 0, 1) * ersSegs);

  for (let i = 0; i < ersSegs; i++) {
    const sy = ersBarY + ersBarH - (i + 1) * ersSegH - i * ersGap;
    if (i < litErs) {
      ctx.fillStyle = i >= 9 ? '#fcd700' : '#26c6da';
    } else {
      ctx.fillStyle = '#141e30';
    }
    ctx.fillRect(ersBarX, sy, ersBarW, ersSegH);
  }

  const ersPct = Math.round(THREE.MathUtils.clamp(ersFrac, 0, 1) * 100);
  lettering(ctx, `${ersPct}%`, '800 28px', ersPct >= 80 ? '#fcd700' : '#4ce6ff', 454, 152);
  lettering(ctx, ersPct >= 65 ? 'DEPLOY' : 'HARVEST', '800 13px', ersPct >= 65 ? '#2ecc71' : '#899bb8', 454, 184);
  lettering(ctx, 'MGU-K', '700 12px', '#6e80a0', 454, 212);
  lettering(ctx, '120 kW', '700 13px', '#c8d4e8', 454, 229);

  // --- Bottom Telemetry Strip (Center + Right: BBAL / DIFF / TYRE TEMP)
  ctx.fillStyle = '#0a1120';
  ctx.fillRect(178, 260, 322, 48);
  ctx.strokeStyle = '#1c2840';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(178, 260, 322, 48);

  lettering(ctx, 'BBAL', '700 12px', '#7d8fab', 228, 274);
  lettering(ctx, '56.5%', '800 19px', '#fcd700', 228, 294);

  lettering(ctx, 'DIFF', '700 12px', '#7d8fab', 338, 274);
  lettering(ctx, 'ENTRY 6', '800 18px', '#ff7043', 338, 294);

  lettering(ctx, 'P ZERO', '700 12px', '#ff3b3b', 446, 274);
  lettering(ctx, 'SOFT', '800 18px', '#f5f8fc', 446, 294);
}

// ---------------------------------------------------------------------------
// Rb19Interior Class
// ---------------------------------------------------------------------------

/**
 * Authentic 1st-person 2023 Formula 1 Oracle Red Bull Racing RB19 cockpit:
 * - Sculpted Titanium/Carbon F1 Halo with curved upper hoop & slender beveled central pylon
 * - Matte midnight-navy (#0c1630) & woven carbon-fiber monocoque tub, FIA black headrest padding,
 *   compact sculpted F1 aero mirrors on double carbon stalks, visible tapering nose deck & yellow nose cone (#1)
 * - 2023 Red Bull F1 carbon butterfly steering wheel with Alcantara grips, upper/lower cutouts,
 *   color-coded rotary dials/thumbwheels, rear carbon shift & clutch paddles,
 *   15 live RGB shift-light LEDs (5 green -> 5 red -> 5 flashing blue/magenta),
 *   and live high-contrast PCU-8D OLED telemetry display (Gear, km/h, RPM bar, ERS/Boost bar, G-force).
 */
export class Rb19Interior {
  readonly group = new THREE.Group();
  /** Indexed carbon/team-painted monocoque cockpit coaming frame bound to `CarModel`'s `Deformer`. */
  readonly frame: THREE.Mesh;

  private readonly theme: CockpitTheme;
  private readonly wheel = new THREE.Group();
  private readonly shiftLedMats: THREE.MeshBasicMaterial[] = [];
  private readonly sideLedMats: THREE.MeshBasicMaterial[] = [];
  private readonly oledTex: THREE.Texture;
  private readonly oledCtx: CanvasRenderingContext2D | null;

  private readonly ownedGeos: THREE.BufferGeometry[] = [];
  private readonly ownedMats: THREE.Material[] = [];
  private readonly ownedTexs: THREE.Texture[] = [];

  // Smooth spring & throttled telemetry state (zero per-frame allocations)
  private lastTime = -1;
  private readonly wheelSpring: WheelSpring = { angle: 0, vel: 0 };
  private oledAt = -1;
  private lastOledGear = 99;
  private lastOledSpeed = -1;
  private lastOledRpmBin = -1;
  private lastOledErsBin = -1;
  private lastOledGxBin = 999;
  private lastOledGzBin = 999;
  private lastOledLimit = -1;

  constructor(_shell?: Shell, carId: F1CarId = 'rb19') {
    const theme = COCKPIT_THEMES[carId] ?? COCKPIT_THEMES.rb19;
    this.theme = theme;

    // --- Shared procedural PBR texture sets (clones owned locally so shared `pbrTextures` cache is never disposed)
    const carbonPbr = carbonTwillPbr(10, 10);
    const tubCarbonPbr = carbonTwillPbr(14, 14);
    const alcBase = alcantaraPbr();
    const alcMap = cloneTiled(alcBase.map, 8, 8);
    const alcNormal = cloneTiled(alcBase.normalMap, 8, 8);
    const alcRough = cloneTiled(alcBase.roughnessMap, 8, 8);
    const tiBase = brushedMetalPbr('titanium');
    const tiMap = cloneTiled(tiBase.map, 3, 3);
    const tiNormal = cloneTiled(tiBase.normalMap, 3, 3);
    const tiRough = cloneTiled(tiBase.roughnessMap, 3, 3);

    const noseLiveryTex = safeDrawn(512, 1024, (ctx) => drawNoseLivery(ctx, carId), 8, theme.fallbackRgba);
    const oled = makeDynamicTexture(OLED_W, OLED_H, (ctx) =>
      drawPcu8dOled(ctx, 1, 0, 4200, 13200, 0.35, 0, 0, false, theme),
    );
    this.oledTex = oled.texture;
    this.oledCtx = oled.ctx;
    this.ownedTexs.push(
      alcMap,
      alcNormal,
      alcRough,
      tiMap,
      tiNormal,
      tiRough,
      noseLiveryTex,
      this.oledTex,
    );

    // --- Shared PBR materials (low draw calls via Kit batching)
    const navyPaint = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      roughness: theme.paintRoughness,
      metalness: theme.paintMetalness,
      clearcoat: theme.paintClearcoat,
      clearcoatRoughness: theme.paintClearcoatRoughness,
      side: THREE.DoubleSide,
      envMapIntensity: 0.78,
    });
    const carbonMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      map: carbonPbr.map,
      normalMap: carbonPbr.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: carbonPbr.roughnessMap,
      roughness: 1.0,
      metalness: 0.22,
      clearcoat: 0.38,
      clearcoatRoughness: 0.22,
      sheen: 0.24,
      sheenRoughness: 0.42,
      sheenColor: new THREE.Color(0x3a4458),
      side: THREE.DoubleSide,
      envMapIntensity: 0.85,
    });
    const tubCarbonMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: tubCarbonPbr.map,
      normalMap: tubCarbonPbr.normalMap,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughnessMap: tubCarbonPbr.roughnessMap,
      roughness: 1.0,
      metalness: 0.16,
      side: THREE.FrontSide,
      envMapIntensity: 0.62,
    });
    const matteMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: alcMap,
      normalMap: alcNormal,
      normalScale: new THREE.Vector2(0.70, 0.70),
      roughnessMap: alcRough,
      roughness: 1.0,
      metalness: 0.02,
      emissive: 0x050507,
      side: THREE.DoubleSide,
      envMapIntensity: 0.36,
    });
    const metalMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: tiMap,
      normalMap: tiNormal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: tiRough,
      metalness: 0.90,
      roughness: 1.0,
      side: THREE.DoubleSide,
      envMapIntensity: 1.15,
    });
    const dialMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.34,
      metalness: 0.25,
      side: THREE.DoubleSide,
      envMapIntensity: 0.6,
    });
    const mirrorGlassMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.96,
      roughness: 0.06,
      envMapIntensity: 1.25,
    });
    const noseDeckMat = new THREE.MeshPhysicalMaterial({
      map: noseLiveryTex,
      roughness: theme.paintRoughness,
      metalness: theme.paintMetalness,
      clearcoat: theme.paintClearcoat,
      clearcoatRoughness: theme.paintClearcoatRoughness,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      envMapIntensity: 0.78,
    });
    const oledMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.24, 1.26, 1.30),
      map: this.oledTex,
      toneMapped: false,
      fog: false,
    });
    const frameMat = new THREE.MeshPhysicalMaterial({
      color: theme.primary,
      roughness: theme.paintRoughness,
      metalness: theme.paintMetalness,
      clearcoat: theme.paintClearcoat,
      clearcoatRoughness: theme.paintClearcoatRoughness,
      side: THREE.DoubleSide,
      envMapIntensity: 0.72,
    });

    this.ownedMats.push(
      navyPaint,
      carbonMat,
      tubCarbonMat,
      matteMat,
      metalMat,
      dialMat,
      mirrorGlassMat,
      noseDeckMat,
      oledMat,
      frameMat,
    );

    // --- 1. Deformable indexed cockpit coaming frame (`this.frame` for Deformer.bind)
    const frameGeo = this.buildCoamingFrameGeometry();
    this.ownedGeos.push(frameGeo);
    this.frame = new THREE.Mesh(frameGeo, frameMat);
    this.frame.castShadow = true;
    this.frame.receiveShadow = true;
    this.group.add(this.frame);

    // --- 2. Merged static cockpit assemblies (Halo, monocoque tub, headrest, aero mirrors, forward nose deck)
    const kit = new Kit();
    this.buildHalo(kit, carbonMat, navyPaint, metalMat);
    this.buildCockpitTubAndHeadrest(kit, carbonMat, tubCarbonMat, matteMat, navyPaint, metalMat);
    this.buildAeroMirrors(kit, carbonMat, navyPaint, mirrorGlassMat);
    this.buildForwardNoseDeck(kit, noseDeckMat, carbonMat, navyPaint);
    kit.build(this.group, this.ownedGeos);

    // --- 3. Live animated 2023 Red Bull F1 Carbon Butterfly Steering Wheel + 15 RGB Shift LEDs + PCU-8D OLED
    this.buildSteeringWheel(carbonMat, matteMat, metalMat, dialMat, oledMat);
  }

  /**
   * Build the indexed monocoque cockpit coaming collar (`z = -0.48 .. +0.66`).
   * Untransformed in shell coordinates with valid `position`, `normal`, and `index` so `Deformer.bind()` works cleanly.
   */
  private buildCoamingFrameGeometry(): THREE.BufferGeometry {
    // Sculpted horseshoe cockpit upper coaming rim wrapping around the driver from rear roll-hoop to front bulkhead
    return sheet(
      (u, v) => {
        // u in [0, 1] wraps from left rear (+X) -> front nose lip -> right rear (-X) so vertex normals point +Y
        const angle = (0.5 - u) * Math.PI * 1.48; // +133° .. -133°
        const sa = Math.sin(angle);
        const ca = Math.cos(angle);

        // Cockpit opening center at z = 0.06; elongated fore-aft ellipse aligned cleanly with inset inner tub
        const rxInner = 0.232;
        const rzInner = ca > 0 ? 0.545 : 0.47;
        const rxOuter = 0.318;
        const rzOuter = ca > 0 ? 0.625 : 0.55;

        // v in [0, 1]: 0 = inner folded lip, 0.35 = crest, 1 = outer monocoque shoulder
        const radial = THREE.MathUtils.smoothstep(v, 0.08, 1);
        const rx = THREE.MathUtils.lerp(rxInner, rxOuter, radial);
        const rz = THREE.MathUtils.lerp(rzInner, rzOuter, radial);

        const x = sa * rx;
        const z = 0.06 + ca * rz;

        // Authentic F1 cockpit shoulder profile: slightly higher beside driver's helmet, tapering cleanly forward to z=0.62
        const foreRise = ca > 0 ? -0.025 * ca * ca : 0.045 * (-ca);
        const crestY = 0.625 + foreRise;
        const lipDrop = v < 0.25 ? -0.028 * (1 - v / 0.25) : -0.042 * ((v - 0.25) / 0.75) ** 1.3;
        const y = crestY + lipDrop;

        return [x, y, z];
      },
      36,
      8,
      [2.4, 0.4],
    );
  }

  /**
   * Authentic 2023 Titanium/Carbon F1 Halo:
   * - Curved aerodynamic hoop (y ≈ 0.86..0.90) sweeping from rear roll-hoop mounts to front apex (z ≈ +0.62)
   * - Slender beveled central vertical pylon (width ≈ 0.036 m) preserving clear sightline up Raidillon!
   */
  private buildHalo(
    kit: Kit,
    carbonMat: THREE.Material,
    navyPaint: THREE.Material,
    metalMat: THREE.Material,
  ) {
    // 1. Main curved upper titanium/carbon hoop (continuous symmetric sweep)
    const hoopPoints: Spot[] = [
      [0.275, 0.728, -0.34],
      [0.312, 0.798, -0.10],
      [0.304, 0.848, 0.16],
      [0.256, 0.874, 0.39],
      [0.162, 0.884, 0.545],
      [0.066, 0.888, 0.614],
      [0.0, 0.890, 0.628],
      [-0.066, 0.888, 0.614],
      [-0.162, 0.884, 0.545],
      [-0.256, 0.874, 0.39],
      [-0.304, 0.848, 0.16],
      [-0.312, 0.798, -0.10],
      [-0.275, 0.728, -0.34],
    ];

    // Aerodynamic flattened oval carbon profile (slightly thicker at rear mounts, sleeker at front brow)
    kit.add(
      carbonMat,
      sweptProfile(
        hoopPoints,
        (t) => {
          const mid = 1 - Math.abs(t * 2 - 1); // 1 at front apex, 0 at rear mounts
          const halfSide = THREE.MathUtils.lerp(0.025, 0.021, mid);
          const halfUp = THREE.MathUtils.lerp(0.024, 0.0175, mid);
          return [halfSide, halfUp, 0.3];
        },
        56,
        14,
      ),
      CARBON_DARK,
    );

    // Subtle team-painted upper aero fairing cap riding along the top half of the Halo hoop
    const fairingPoints: Spot[] = hoopPoints.map(([x, y, z]) => [x * 1.01, y + 0.014, z]);
    kit.add(
      navyPaint,
      sweptProfile(
        fairingPoints,
        (t) => {
          const mid = 1 - Math.abs(t * 2 - 1);
          return [THREE.MathUtils.lerp(0.021, 0.016, mid), 0.0085, 0.45];
        },
        44,
        10,
      ),
      this.theme.primary,
    );

    // Team accent collar bands near the side-rear Halo shoulders
    for (const s of [-1, 1]) {
      const bandPts: Spot[] = [
        [s * 0.306, 0.822, 0.02],
        [s * 0.302, 0.842, 0.12],
        [s * 0.286, 0.858, 0.24],
      ];
      kit.add(
        navyPaint,
        sweptProfile(bandPts, () => [0.0245, 0.0205, 0.3], 10, 10),
        this.theme.accent,
      );
      // Machined titanium rear chassis mounting clevis
      kit.add(metalMat, move(block(0.056, 0.048, 0.075, 0.008), s * 0.275, 0.72, -0.35), TITANIUM);
    }

    // 2. Slender Central Vertical Halo Pylon (width ≈ 0.036 m -> halfWidth = 0.018 m, cleanly beveled carbon!)
    const pylonPoints: Spot[] = [
      [0, 0.585, 0.648],
      [0, 0.665, 0.644],
      [0, 0.765, 0.635],
      [0, 0.855, 0.626],
      [0, 0.892, 0.625],
    ];
    kit.add(
      carbonMat,
      sweptProfile(
        pylonPoints,
        (t) => {
          // Slight flare only right at base (t < 0.14) and top hoop fillet (t > 0.88); middle span strictly ~0.036 m wide!
          const baseFlare = Math.max(0, 1 - t / 0.14);
          const topFlare = Math.max(0, (t - 0.86) / 0.14);
          const halfWidth = 0.0175 + baseFlare * 0.006 + topFlare * 0.0055; // ~0.035–0.036 m width across sightline!
          const halfDepth = 0.027 + baseFlare * 0.008 + topFlare * 0.006;
          return [halfWidth, halfDepth, 0.42];
        },
        22,
        14,
        [0, 0, 1],
      ),
      CARBON_MID,
    );

    // Sculpted base fairing boot where the central pylon anchors into the forward monocoque bulkhead
    kit.add(
      carbonMat,
      move(block(0.068, 0.032, 0.115, 0.012).rotateX(0.14), 0, 0.598, 0.645),
      CARBON_DARK,
    );

    // Tiny RB19 side Halo aero boomerang winglets (visible at top-left & top-right edge of hoop!)
    for (const s of [-1, 1]) {
      kit.add(
        carbonMat,
        sheet(
          (u, v) => {
            const x = s * (0.295 + 0.048 * u - 0.012 * v);
            const y = 0.862 - 0.018 * u - 0.012 * v;
            const z = 0.22 - 0.18 * v;
            return [x, y, z];
          },
          4,
          4,
          [0.15, 0.25],
        ),
        CARBON_DARK,
      );
    }
  }

  /**
   * Carbon-fiber monocoque tub interior, high-density black FIA headrest & side surround padding,
   * steering column shaft, pedal bulkhead, and rear airbox surround.
   */
  private buildCockpitTubAndHeadrest(
    kit: Kit,
    carbonMat: THREE.Material,
    tubCarbonMat: THREE.Material,
    matteMat: THREE.Material,
    navyPaint: THREE.Material,
    metalMat: THREE.Material,
  ) {
    // 1. Inner woven carbon-fiber survival-cell tub walls cleanly inset inside the exterior monocoque
    //    (rb19Model upperHalfW = 0.265..-0.22 / 0.255..0.44 / 0.225..0.85, x5 ≈ 0.184 at z=0.58)
    //    Strict inward-facing FrontSide normals & 2–5 cm clearance prevent any Z-fighting with exterior skin!
    for (const s of [-1, 1]) {
      kit.add(
        tubCarbonMat,
        sheet(
          (u, v) => {
            // Parameterize u so (∂p/∂u) × (∂p/∂v) always points inward toward x = 0:
            // s = +1 (left wall): u runs -Z -> +Z (+Z × +Y = -X inward)
            // s = -1 (right wall): u runs +Z -> -Z (-Z × +Y = +X inward)
            const z = s > 0 ? -0.38 + 0.98 * u : 0.60 - 0.98 * u;
            const y = 0.255 + 0.34 * v; // 0.255 .. 0.595
            const fwdTaper = THREE.MathUtils.smoothstep(z, 0.20, 0.60);
            const widthAtZ = 0.232 - 0.036 * fwdTaper; // 0.232 beside driver -> 0.196 at front bulkhead
            // Slight lower trough curve + gentle upper-forward inward tumblehome staying strictly inside exterior x5
            const lowerInset = 0.018 * (1 - v) * (1 - v);
            const upperFwdInset = 0.024 * THREE.MathUtils.smoothstep(v, 0.65, 1.0) * fwdTaper;
            const x = s * (widthAtZ - lowerInset - upperFwdInset);
            return [x, y, z];
          },
          16,
          10,
          [1.2, 0.45],
        ),
        CARBON_DARK,
      );

      // Subtle inner carbon cockpit lip trim framing the opening right along the inset tub top
      kit.add(
        carbonMat,
        tube(
          [
            [s * 0.232, 0.616, -0.34],
            [s * 0.236, 0.612, 0.04],
            [s * 0.226, 0.604, 0.36],
            [s * 0.168, 0.598, 0.54],
            [0, 0.596, 0.595],
          ],
          0.011,
          24,
          8,
        ),
        CARBON_MID,
      );
    }

    // Monocoque tub floor & recessed front pedal bulkhead (strictly enclosed inside the inset inner tub walls)
    kit.add(carbonMat, move(block(0.42, 0.022, 0.98, 0.005), 0, 0.25, 0.11), CARBON_DARK);
    kit.add(carbonMat, move(block(0.35, 0.33, 0.026, 0.006), 0, 0.42, 0.605), CARBON_DARK);
    // Front cockpit upper inner cowl beneath nose deck (seals gap behind steering wheel inside monocoque)
    kit.add(
      carbonMat,
      sheet(
        (u, v) => {
          const s = u * 2 - 1;
          const x = s * (0.205 - 0.035 * v);
          const arch = 1 - s * s * 0.18;
          const y = 0.584 * arch - 0.022 * v;
          const z = 0.46 + 0.16 * v;
          return [x, y, z];
        },
        14,
        6,
        [0.5, 0.3],
      ),
      CARBON_DARK,
    );

    // 2. High-density matte-black FIA headrest & side head-surround padding
    // Safely behind RB19_EYE (z = -0.02) so camera near-plane (0.1 m) never clips it!
    kit.add(
      matteMat,
      move(block(0.32, 0.20, 0.095, 0.035).rotateX(-0.18), 0, 0.675, -0.245),
      FOAM_BLACK,
    );
    // Left & right removable FIA foam side cockpit surround pads extending cleanly alongside shoulders
    for (const s of [-1, 1]) {
      kit.add(
        matteMat,
        sweptProfile(
          [
            [s * 0.178, 0.672, -0.24],
            [s * 0.226, 0.648, -0.06],
            [s * 0.232, 0.628, 0.14],
            [s * 0.222, 0.612, 0.30],
          ],
          (t) => [0.026 - 0.007 * t, 0.040 - 0.012 * t, 0.35],
          18,
          10,
        ),
        FOAM_BLACK,
      );
      // Carbon pad retention lip + team-colored headrest accent & FIA extraction tab
      kit.add(carbonMat, move(block(0.016, 0.012, 0.045, 0.003), s * 0.244, 0.634, 0.12), CARBON_MID);
      kit.add(matteMat, move(block(0.012, 0.008, 0.028, 0.002), s * 0.240, 0.640, -0.04), this.theme.accent);
    }

    // 3. Subtle FIA overhead airbox / roll-hoop surround behind the headrest (for rear/side camera pans)
    kit.add(navyPaint, move(block(0.34, 0.24, 0.18, 0.04), 0, 0.78, -0.44), this.theme.primary);
    kit.add(carbonMat, move(block(0.22, 0.15, 0.05, 0.02), 0, 0.87, -0.35), CARBON_DARK);
    kit.add(navyPaint, move(block(0.26, 0.022, 0.06, 0.008), 0, 0.948, -0.36), this.theme.accent);

    // 4. Subtle cockpit steering column shaft & titanium quick-release coupling
    // Connects front bulkhead (0, 0.505, 0.66) straight to steering wheel hub (0, 0.57, 0.38)
    const shaftLen = 0.31;
    const shaftGeo = new THREE.CylinderGeometry(0.014, 0.016, shaftLen, 14)
      .rotateX(Math.PI / 2 - 0.244)
      .translate(0, 0.533, 0.515);
    kit.add(carbonMat, shaftGeo, CARBON_MID);

    // Machined titanium quick-release collar + anodized team-accent release ring right behind the wheel
    const collarGeo = new THREE.CylinderGeometry(0.026, 0.024, 0.044, 18)
      .rotateX(Math.PI / 2 - 0.244)
      .translate(0, 0.562, 0.394);
    kit.add(metalMat, collarGeo, TITANIUM);
    const ringGeo = new THREE.TorusGeometry(0.0275, 0.0035, 8, 24)
      .rotateX(-0.244)
      .translate(0, 0.564, 0.386);
    kit.add(metalMat, ringGeo, this.theme.accent);

    // Subtle cockpit bulkhead cable looms & drink tube on inner carbon flanks
    for (const s of [-1, 1]) {
      kit.add(
        matteMat,
        tube(
          [
            [s * 0.194, 0.45, 0.56],
            [s * 0.214, 0.435, 0.38],
            [s * 0.220, 0.455, 0.14],
          ],
          0.0055,
          12,
          6,
        ),
        FOAM_BLACK,
      );
    }

    // Compact twin F1 carbon pedals deep in the footwell (brake + throttle)
    kit.add(metalMat, move(block(0.068, 0.088, 0.01, 0.003).rotateX(0.32), 0.062, 0.34, 0.58), ALU_BRIGHT);
    kit.add(metalMat, move(block(0.052, 0.12, 0.01, 0.003).rotateX(0.32), -0.062, 0.35, 0.58), ALU_BRIGHT);
  }

  /**
   * Compact sculpted 2023 RB19 F1 aero mirrors on double carbon stalks at x = ±0.46, y = 0.67, z = 0.42.
   */
  private buildAeroMirrors(
    kit: Kit,
    carbonMat: THREE.Material,
    navyPaint: THREE.Material,
    mirrorGlassMat: THREE.Material,
  ) {
    for (const s of [-1, 1]) {
      // Primary horizontal carbon-fiber aero mirror stalk from cockpit flank to mirror pod
      kit.add(
        carbonMat,
        sweptProfile(
          [
            [s * 0.295, 0.612, 0.435],
            [s * 0.375, 0.635, 0.428],
            [s * 0.445, 0.662, 0.422],
          ],
          () => [0.006, 0.016, 0.4],
          12,
          8,
          [0, 1, 0],
        ),
        CARBON_DARK,
      );

      // Secondary lower vertical carbon aero stay (signature RB19 twin-stay mirror mount!)
      kit.add(
        carbonMat,
        sweptProfile(
          [
            [s * 0.435, 0.545, 0.425],
            [s * 0.448, 0.605, 0.423],
            [s * 0.455, 0.652, 0.421],
          ],
          () => [0.0045, 0.014, 0.4],
          8,
          8,
          [0, 0, 1],
        ),
        CARBON_DARK,
      );

      // Compact sculpted aero mirror housing at [s * 0.46, 0.67, 0.42] (inward yaw toward driver)
      const yaw = s * 0.22;
      const body = block(0.118, 0.044, 0.072, 0.014)
        .rotateY(yaw)
        .translate(s * 0.46, 0.67, 0.42);
      kit.add(navyPaint, body, this.theme.primary);

      // Sleek carbon upper aero vortex generator brow over mirror housing
      const brow = block(0.126, 0.006, 0.056, 0.002)
        .rotateY(yaw)
        .translate(s * 0.462, 0.695, 0.424);
      kit.add(carbonMat, brow, CARBON_MID);

      // Team accent stripe on outer mirror cap lip
      const accent = block(0.012, 0.036, 0.052, 0.004)
        .rotateY(yaw)
        .translate(s * 0.516, 0.67, 0.428);
      kit.add(navyPaint, accent, this.theme.accent);

      // Recessed metallic reflective mirror glass facing driver (-Z local)
      const glass = new THREE.PlaneGeometry(0.098, 0.031)
        .rotateY(Math.PI + yaw)
        .translate(s * 0.454, 0.67, 0.382);
      kit.add(mirrorGlassMat, glass, 0x9aaec4);
    }
  }

  /**
   * Visible forward monocoque nose deck tapering smoothly into the iconic yellow nose cone (#fcd700)
   * with the `#1` champion nose decal and slender F1 pitot tube mast.
   */
  private buildForwardNoseDeck(
    kit: Kit,
    noseDeckMat: THREE.Material,
    carbonMat: THREE.Material,
    navyPaint: THREE.Material,
  ) {
    // Tapered upper nose deck surface (z = 0.56 .. 2.52)
    // Carefully sculpted to rise subtly into the driver's forward sightline above the steering wheel top!
    kit.add(
      noseDeckMat,
      sheet(
        (u, v) => {
          const s = 1 - u * 2; // +1 (+X left) .. -1 (-X right)
          const z = 0.56 + v * 1.96; // 0.56 .. 2.52
          // Smooth F1 nose width taper: 0.255 m half-width at cockpit -> 0.125 m at front axle -> 0.055 m rounded tip
          const halfW =
            0.255 * (1 - v) ** 1.15 + 0.058 * v + 0.03 * Math.sin(v * Math.PI) * (1 - v);
          const x = s * halfW;

          // Centerline spine profile: 0.602 at cockpit -> 0.565 at z=1.25 -> 0.485 at front axle -> 0.375 at nose tip
          const spineY = 0.602 - 0.055 * v - 0.175 * v * v;
          // Crown camber across width (subtle flat-top F1 monocoque with rolled shoulders)
          const shoulderDrop = Math.pow(Math.abs(s), 2.4) * (0.048 * (1 - v * 0.55));
          const tipRound = v > 0.94 ? -0.028 * ((v - 0.94) / 0.06) ** 2 : 0;

          return [x, spineY - shoulderDrop + tipRound, z];
        },
        20,
        28,
        [1, 1],
      ),
    );

    // Rounded team-colored nose-tip end cap closing the very front edge cleanly
    const noseCap = new THREE.SphereGeometry(0.058, 14, 10)
      .scale(1.05, 0.52, 1.35)
      .translate(0, 0.352, 2.52);
    kit.add(navyPaint, noseCap, this.theme.noseTip);

    // Authentic slender F1 pitot tube / aero sensor mast on the forward deck (z = 0.92, offset barely left)
    kit.add(
      carbonMat,
      new THREE.CylinderGeometry(0.0022, 0.0032, 0.062, 8).translate(0.0, 0.616, 0.92),
      CARBON_MID,
    );
    kit.add(
      carbonMat,
      new THREE.CylinderGeometry(0.0014, 0.0014, 0.036, 8)
        .rotateX(Math.PI / 2)
        .translate(0.0, 0.646, 0.938),
      ALU_BRIGHT,
    );
  }

  /**
   * 2023 Oracle Red Bull F1 Carbon Butterfly Steering Wheel:
   * - Positioned at [0, 0.57, 0.36], tilted ~14° (0.244 rad) toward the driver
   * - Sculpted butterfly carbon faceplate with real upper & lower cutouts
   * - Ergonomic Alcantara-wrapped side grips
   * - Color-coded rotary dials & thumbwheels (Red Bull yellow, crimson, cyan, orange)
   * - Rear carbon shift & clutch paddles
   * - 15 live RGB shift-light LEDs across the upper brow + 6 side marshal/warning LEDs
   * - Live high-contrast PCU-8D OLED telemetry display
   */
  private buildSteeringWheel(
    carbonMat: THREE.Material,
    matteMat: THREE.Material,
    metalMat: THREE.Material,
    dialMat: THREE.Material,
    oledMat: THREE.Material,
  ) {
    const column = new THREE.Group();
    column.position.set(0, 0.57, 0.36);
    // Tilt ~14° (0.244 rad) upward toward driver's eye (local +Z faces driver, +X is driver's right)
    column.rotation.set(-0.244, Math.PI, 0, 'YXZ');

    const wKit = new Kit();

    // --- 1. Sculpted Butterfly Carbon Faceplate with real upper & lower grip cutouts
    const plateShape = new THREE.Shape();
    plateShape.moveTo(-0.072, 0.074);
    plateShape.lineTo(0.072, 0.074);
    plateShape.quadraticCurveTo(0.088, 0.074, 0.098, 0.062);
    plateShape.quadraticCurveTo(0.118, 0.066, 0.136, 0.056);
    plateShape.quadraticCurveTo(0.146, 0.044, 0.142, 0.022);
    plateShape.lineTo(0.138, -0.022);
    plateShape.quadraticCurveTo(0.144, -0.048, 0.132, -0.064);
    plateShape.quadraticCurveTo(0.112, -0.076, 0.088, -0.068);
    plateShape.quadraticCurveTo(0.068, -0.078, 0.044, -0.076);
    plateShape.lineTo(-0.044, -0.076);
    plateShape.quadraticCurveTo(-0.068, -0.078, -0.088, -0.068);
    plateShape.quadraticCurveTo(-0.112, -0.076, -0.132, -0.064);
    plateShape.quadraticCurveTo(-0.144, -0.048, -0.138, -0.022);
    plateShape.lineTo(-0.142, 0.022);
    plateShape.quadraticCurveTo(-0.146, 0.044, -0.136, 0.056);
    plateShape.quadraticCurveTo(-0.118, 0.066, -0.098, 0.062);
    plateShape.quadraticCurveTo(-0.088, 0.074, -0.072, 0.074);

    // Real butterfly finger cutouts (left & right upper + lower ergonomic thumb/finger apertures)
    const addCutout = (cx: number, cy: number, rx: number, ry: number) => {
      const hole = new THREE.Path();
      hole.absellipse(cx, cy, rx, ry, 0, Math.PI * 2, true, 0);
      plateShape.holes.push(hole);
    };
    addCutout(-0.104, 0.030, 0.015, 0.016);
    addCutout(0.104, 0.030, 0.015, 0.016);
    addCutout(-0.102, -0.032, 0.014, 0.018);
    addCutout(0.102, -0.032, 0.014, 0.018);

    const plateGeo = new THREE.ExtrudeGeometry(plateShape, {
      depth: 0.016,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.0028,
      bevelSegments: 2,
      curveSegments: 14,
    }).translate(0, 0, -0.008);
    wKit.add(carbonMat, plateGeo, CARBON_MID);

    // Sculpted rear carbon electronics pod behind central OLED + rotary bank
    wKit.add(carbonMat, move(block(0.135, 0.112, 0.026, 0.010), 0, -0.004, -0.019), CARBON_DARK);
    // Raised carbon brow bezel housing the 15 shift LEDs across the top
    wKit.add(carbonMat, move(block(0.136, 0.020, 0.014, 0.004), 0, 0.063, 0.009), CARBON_DARK);
    // Dark recessed OLED screen surround bezel
    wKit.add(matteMat, move(block(0.106, 0.069, 0.006, 0.003), 0, 0.014, 0.0105), FOAM_BLACK);

    // --- 2. Ergonomic Alcantara-Wrapped Side Grips
    for (const s of [-1, 1]) {
      const gripPts: Spot[] = [
        [s * 0.118, 0.056, 0.002],
        [s * 0.132, 0.036, 0.006],
        [s * 0.128, 0.006, 0.009],
        [s * 0.126, -0.026, 0.007],
        [s * 0.129, -0.052, 0.003],
        [s * 0.114, -0.065, 0.0],
      ];
      wKit.add(
        matteMat,
        sweptProfile(
          gripPts,
          (t) => {
            // Ergonomic palm swell in middle, tapered neatly into carbon horns at top & bottom
            const swell = Math.sin(t * Math.PI);
            return [0.0145 + swell * 0.0035, 0.0165 + swell * 0.004, 0.25];
          },
          20,
          12,
        ),
        ALCANTARA,
      );
      // Team accent grip collar bands
      wKit.add(dialMat, move(block(0.024, 0.0045, 0.024, 0.002), s * 0.123, 0.050, 0.003), this.theme.secondary);
      wKit.add(dialMat, move(block(0.024, 0.0045, 0.024, 0.002), s * 0.121, -0.056, 0.002), this.theme.accent);
    }

    // Center steering wheel team emblem medallion just below the OLED bezel
    wKit.add(metalMat, disc(0.0095, 0.004, 18).translate(0, -0.0285, 0.0135), TITANIUM);
    wKit.add(dialMat, disc(0.0076, 0.0042, 18).translate(0, -0.0285, 0.0142), this.theme.primary);
    wKit.add(dialMat, move(block(0.010, 0.0026, 0.002, 0.0008), 0, -0.0285, 0.0168), this.theme.accent);

    // --- 3. Color-Coded Center Rotary Dials (team accent + secondary + cyan) below the OLED screen
    const centerDials: [x: number, y: number, color: number][] = [
      [-0.038, -0.046, this.theme.accent],
      [0.0, -0.049, this.theme.secondary === 0x14161a ? this.theme.primary : this.theme.secondary],
      [0.038, -0.046, DIAL_CYAN],
    ];
    for (const [dx, dy, col] of centerDials) {
      // Base anodized collar ring
      wKit.add(metalMat, new THREE.TorusGeometry(0.0135, 0.0022, 8, 22).translate(dx, dy, 0.0125), TITANIUM);
      // Color-coded knurled rotary dial body
      wKit.add(dialMat, disc(0.0115, 0.011, 18).translate(dx, dy, 0.0155), col);
      // Dark textured top cap + crisp white pointer bar
      wKit.add(matteMat, disc(0.0082, 0.003, 16).translate(dx, dy, 0.0212), FOAM_BLACK);
      wKit.add(dialMat, move(block(0.0026, 0.013, 0.003, 0.001), dx, dy + 0.001, 0.023), DIAL_WHITE);
    }

    // --- 4. Color-Coded Rotary Thumbwheels integrated along inner grip edges
    const thumbwheels: [x: number, y: number, color: number][] = [
      [-0.086, 0.016, DIAL_ORANGE], // DIFF ENTRY
      [0.086, 0.016, RB_YELLOW],    // BBAL
      [-0.082, -0.036, DIAL_CYAN],  // DIFF MID
      [0.082, -0.036, RB_CRIMSON],  // ERS DEPLOY
    ];
    for (const [tx, ty, col] of thumbwheels) {
      // Recessed thumbwheel barrel (rotated horizontally for thumb roll)
      const roller = new THREE.CylinderGeometry(0.0085, 0.0085, 0.019, 14)
        .rotateZ(Math.PI / 2)
        .translate(tx, ty, 0.0115);
      wKit.add(dialMat, roller, col);
      // Dark knurled center notch band
      const notch = new THREE.CylinderGeometry(0.0091, 0.0091, 0.004, 14)
        .rotateZ(Math.PI / 2)
        .translate(tx, ty, 0.0115);
      wKit.add(matteMat, notch, FOAM_BLACK);
    }

    // --- 5. Tactile Color-Coded F1 Pushbuttons flanking the OLED screen
    const buttons: [x: number, y: number, color: number][] = [
      [-0.074, 0.044, RB_YELLOW],   // PIT
      [-0.074, -0.006, DIAL_BLUE],  // RADIO
      [-0.068, -0.056, DIAL_GREEN], // CONF / ACK
      [0.074, 0.044, RB_CRIMSON],   // OVTK
      [0.074, -0.006, DIAL_CYAN],   // DRS
      [0.068, -0.056, DIAL_ORANGE], // NEUT
    ];
    for (const [bx, by, col] of buttons) {
      // Protective raised carbon button guard shroud
      wKit.add(carbonMat, new THREE.TorusGeometry(0.0072, 0.0018, 6, 16).translate(bx, by, 0.0125), CARBON_DARK);
      // Bright concave tactile button cap
      wKit.add(dialMat, disc(0.0056, 0.0065, 14).translate(bx, by, 0.014), col);
    }

    // Twin metallic micro-toggle switches flanking the lower center dials
    for (const s of [-1, 1]) {
      wKit.add(metalMat, disc(0.0045, 0.006, 12).translate(s * 0.020, -0.066, 0.012), TITANIUM);
      wKit.add(
        metalMat,
        new THREE.CylinderGeometry(0.0018, 0.0022, 0.012, 8)
          .rotateX(Math.PI / 2 + 0.25)
          .translate(s * 0.020, -0.066, 0.017),
        ALU_BRIGHT,
      );
    }

    // --- 6. Rear Carbon Rocker Shift Paddles & Dual-Clutch Bite-Point Paddles with Brushed Titanium Hardware
    for (const s of [-1, 1]) {
      // Upper carbon shift paddle (left = downshift, right = upshift) + machined brushed-titanium hinge & outer edge blade
      wKit.add(
        carbonMat,
        move(block(0.054, 0.024, 0.005, 0.002).rotateY(s * 0.14), s * 0.088, 0.016, -0.022),
        CARBON_MID,
      );
      wKit.add(metalMat, move(block(0.028, 0.016, 0.009, 0.002), s * 0.056, 0.016, -0.019), TITANIUM);
      wKit.add(metalMat, move(block(0.010, 0.022, 0.006, 0.002).rotateY(s * 0.14), s * 0.112, 0.016, -0.025), ALU_BRIGHT);

      // Lower dual-clutch paddle with curved finger scoop & brushed-titanium pivot arm
      wKit.add(
        carbonMat,
        move(block(0.048, 0.020, 0.005, 0.002).rotateY(s * 0.18), s * 0.082, -0.026, -0.026),
        CARBON_DARK,
      );
      wKit.add(metalMat, move(block(0.024, 0.014, 0.008, 0.002), s * 0.052, -0.026, -0.022), TITANIUM);
      wKit.add(metalMat, move(block(0.009, 0.018, 0.006, 0.002).rotateY(s * 0.18), s * 0.104, -0.026, -0.029), TITANIUM);
    }

    // Crisp brushed-titanium chamfered bezel framing the OLED telemetry window
    wKit.add(metalMat, move(block(0.104, 0.0032, 0.004, 0.001), 0, 0.0465, 0.0135), TITANIUM);
    wKit.add(metalMat, move(block(0.104, 0.0032, 0.004, 0.001), 0, -0.0185, 0.0135), TITANIUM);
    wKit.add(metalMat, move(block(0.0032, 0.068, 0.004, 0.001), -0.0505, 0.014, 0.0135), TITANIUM);
    wKit.add(metalMat, move(block(0.0032, 0.068, 0.004, 0.001), 0.0505, 0.014, 0.0135), TITANIUM);

    wKit.build(this.wheel, this.ownedGeos);

    // --- 7. Live High-Contrast PCU-8D OLED Telemetry Display Mesh
    const oledGeo = new THREE.PlaneGeometry(0.098, 0.061);
    this.ownedGeos.push(oledGeo);
    const oledMesh = new THREE.Mesh(oledGeo, oledMat);
    oledMesh.position.set(0, 0.014, 0.0142);
    this.wheel.add(oledMesh);

    // --- 8. 15 Live RGB Shift-Light LEDs across the upper brow (5 green -> 5 red -> 5 blue/magenta)
    const ledGeo = new THREE.BoxGeometry(0.0058, 0.0070, 0.0034);
    this.ownedGeos.push(ledGeo);
    for (let i = 0; i < LED_COUNT; i++) {
      const offHex = i < 5 ? LED_GREEN_OFF : i < 10 ? LED_RED_OFF : LED_MAG_OFF;
      const mat = new THREE.MeshBasicMaterial({ color: offHex, toneMapped: false, fog: false });
      this.ownedMats.push(mat);
      this.shiftLedMats.push(mat);
      const led = new THREE.Mesh(ledGeo, mat);
      const x = -0.056 + (i / (LED_COUNT - 1)) * 0.112;
      // Subtle sporty brow arch across the 15 LEDs
      const arch = (1 - Math.abs(x / 0.056) ** 2) * 0.0022;
      led.position.set(x, 0.0625 + arch, 0.0170);
      this.wheel.add(led);
    }

    // --- 9. 6 Side Marshal / Telemetry Status LEDs flanking the OLED screen (3 left, 3 right)
    const sideLedGeo = new THREE.BoxGeometry(0.0044, 0.0064, 0.0026);
    this.ownedGeos.push(sideLedGeo);
    const sideYs = [0.036, 0.018, 0.0];
    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const sx = sIdx === 0 ? -0.0575 : 0.0575;
      for (let r = 0; r < 3; r++) {
        const mat = new THREE.MeshBasicMaterial({ color: SIDE_LED_OFF, toneMapped: false, fog: false });
        this.ownedMats.push(mat);
        this.sideLedMats.push(mat);
        const led = new THREE.Mesh(sideLedGeo, mat);
        led.position.set(sx, sideYs[r], 0.0145);
        this.wheel.add(led);
      }
    }

    column.add(this.wheel);
    this.group.add(column);
  }

  /**
   * Animate the F1 butterfly steering wheel spring, 15 RGB shift LEDs, side telemetry LEDs,
   * and throttled ~20 Hz PCU-8D OLED telemetry display. Zero runtime allocations.
   */
  update(car: Vehicle, time: number, broken = false): void {
    // 1. Critically damped F1 butterfly steering wheel rotation (STEERING_RATIO = 5.2)
    const targetWheel = (car.wheels[0].steerAngle + car.wheels[1].steerAngle) * 0.5 * STEERING_RATIO;
    const rawDt = this.lastTime < 0 ? -1 : time - this.lastTime;
    this.lastTime = time;
    if (rawDt < 0 || rawDt > 0.15) {
      this.wheelSpring.angle = targetWheel;
      this.wheelSpring.vel = 0;
    } else if (rawDt > 0) {
      stepWheelSpring(this.wheelSpring, targetWheel, Math.min(rawDt, 0.05));
    }
    this.wheel.rotation.z = this.wheelSpring.angle;

    // 2. Live 15 RGB Shift-Light LEDs (5 green 75..86% -> 5 red 86..94% -> 5 blue/magenta 94..100%)
    const { engine, gear } = car.drivetrain;
    const redline = Math.max(1000, car.spec.engine.redlineRpm);
    const rpm = Math.max(0, engine.rpm);
    const rpmFrac = rpm / redline;
    const atShiftFlash = engine.limiting || rpm >= SHIFT_FLASH_RPM || rpmFrac >= 0.985;

    if (atShiftFlash) {
      const flashOn = Math.sin(time * 52) > 0;
      const shiftMats = this.shiftLedMats;
      for (let i = 0; i < LED_COUNT; i++) {
        const hex = flashOn ? (i >= 10 ? LED_FLASH_ON : LED_MAG_ON) : LED_FLASH_OFF;
        shiftMats[i].color.setHex(hex);
        if (flashOn) shiftMats[i].color.multiplyScalar(LED_FLASH_BLOOM_BOOST);
      }
    } else {
      const shiftMats = this.shiftLedMats;
      for (let i = 0; i < LED_COUNT; i++) {
        const lit = rpmFrac >= LED_THRESHOLDS[i];
        let hex: number;
        if (i < 5) hex = lit ? LED_GREEN_ON : LED_GREEN_OFF;
        else if (i < 10) hex = lit ? LED_RED_ON : LED_RED_OFF;
        else hex = lit ? LED_MAG_ON : LED_MAG_OFF;
        shiftMats[i].color.setHex(hex);
        if (lit) shiftMats[i].color.multiplyScalar(LED_BLOOM_BOOST);
      }
    }

    // 3. Side marshal / telemetry warning LEDs (3 left [0..2], 3 right [3..5])
    const ersFrac = THREE.MathUtils.clamp(engine.boost * 0.7 + engine.charge * 0.3, 0, 1);
    const highBrake = car.acceleration.z < -18;
    const alertFlash = broken && Math.sin(time * 18) > 0;
    const topLit = alertFlash || highBrake;
    const midLit = ersFrac >= 0.65;
    const botLit = atShiftFlash;
    const topHex = topLit ? SIDE_RED_ON : SIDE_LED_OFF;
    const midHex = midLit ? SIDE_CYAN_ON : SIDE_LED_OFF;
    const botHex = botLit ? SIDE_AMBER_ON : SIDE_LED_OFF;
    this.sideLedMats[0].color.setHex(topHex);
    this.sideLedMats[3].color.setHex(topHex);
    this.sideLedMats[1].color.setHex(midHex);
    this.sideLedMats[4].color.setHex(midHex);
    this.sideLedMats[2].color.setHex(botHex);
    this.sideLedMats[5].color.setHex(botHex);
    if (topLit) {
      this.sideLedMats[0].color.multiplyScalar(SIDE_LED_BLOOM_BOOST);
      this.sideLedMats[3].color.multiplyScalar(SIDE_LED_BLOOM_BOOST);
    }
    if (midLit) {
      this.sideLedMats[1].color.multiplyScalar(SIDE_LED_BLOOM_BOOST);
      this.sideLedMats[4].color.multiplyScalar(SIDE_LED_BLOOM_BOOST);
    }
    if (botLit) {
      this.sideLedMats[2].color.multiplyScalar(SIDE_LED_BLOOM_BOOST);
      this.sideLedMats[5].color.multiplyScalar(SIDE_LED_BLOOM_BOOST);
    }

    // 4. Live PCU-8D OLED Telemetry Display (throttled ~20 Hz, Node-safe, zero allocations)
    if (!this.oledCtx) return;
    if (this.oledAt >= 0 && time - this.oledAt < 0.05 && time >= this.oledAt) return;
    this.oledAt = time;

    const speedKmh = Math.min(399, Math.round(Math.abs(car.forwardSpeed) * 3.6));
    const rpmBin = Math.round(rpm / 50);
    const ersBin = Math.round(ersFrac * 24);
    const gx = THREE.MathUtils.clamp(car.acceleration.x / 9.81, -4.5, 4.5);
    const gz = THREE.MathUtils.clamp(car.acceleration.z / 9.81, -4.5, 4.5);
    const gxBin = Math.round(gx * 10);
    const gzBin = Math.round(gz * 10);
    const limitFlag = atShiftFlash ? 1 : 0;

    if (
      gear === this.lastOledGear &&
      speedKmh === this.lastOledSpeed &&
      rpmBin === this.lastOledRpmBin &&
      ersBin === this.lastOledErsBin &&
      gxBin === this.lastOledGxBin &&
      gzBin === this.lastOledGzBin &&
      limitFlag === this.lastOledLimit
    ) {
      return;
    }

    this.lastOledGear = gear;
    this.lastOledSpeed = speedKmh;
    this.lastOledRpmBin = rpmBin;
    this.lastOledErsBin = ersBin;
    this.lastOledGxBin = gxBin;
    this.lastOledGzBin = gzBin;
    this.lastOledLimit = limitFlag;

    drawPcu8dOled(
      this.oledCtx,
      gear,
      speedKmh,
      rpmBin * 50,
      redline,
      ersFrac,
      gx,
      gz,
      atShiftFlash,
      this.theme,
    );
    this.oledTex.needsUpdate = true;
  }

  /** Cleanly dispose all owned GPU geometries, materials, and procedural textures. */
  dispose(): void {
    for (let i = 0; i < this.ownedGeos.length; i++) this.ownedGeos[i].dispose();
    for (let i = 0; i < this.ownedMats.length; i++) this.ownedMats[i].dispose();
    for (let i = 0; i < this.ownedTexs.length; i++) this.ownedTexs[i].dispose();
  }
}
