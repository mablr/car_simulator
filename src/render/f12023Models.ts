import * as THREE from 'three';
import { RB19_PANELS } from '../physics/parts';
import type { F1CarId, TireSpec } from '../physics/carSpec';
import { smoothstep } from '../physics/util';
import type { Shell } from './interior';
import { mirrorStreet } from './reflections';
import {
  bakeNormalFromCanvas,
  brakeRotorPbr,
  brushedMetalPbr,
  carbonTwillPbr,
  meshGrillePbr,
  microFlakeNormal,
} from './pbrTextures';
import { enhanceCarPaint } from './shaders';
import type { Arm } from './suspensionArms';
import { curve, loft, type Point, range } from './surface';
import {
  buildRb19Exterior,
  type Rb19ExteriorParams,
  type Rb19ExteriorResult,
  type Rb19WheelMaterials,
} from './rb19Model';

type RivalF1Id = Exclude<F1CarId, 'rb19'>;

const PANEL = Object.fromEntries(RB19_PANELS.map((p, i) => [p.name, i]));
const NOSE_OFF = 2.03;
const wingPanelAt = (x: number) =>
  Math.abs(x) < 0.46 ? PANEL['front bumper'] : PANEL[x > 0 ? 'left tip' : 'right tip'];

const F1_SCREEN: Point[] = [
  [0, 0.56], [0.16, 0.52], [0.24, 0.40], [0.22, 0.24],
  [0, 0.22], [-0.22, 0.24], [-0.24, 0.40], [-0.16, 0.52],
];

const F1_REAR: Point[] = [
  [0, -0.26], [0.20, -0.28], [0.22, -0.36], [0.14, -0.44],
  [0, -0.46], [-0.14, -0.44], [-0.22, -0.36], [-0.20, -0.28],
];

const F1_SIDE: Point[] = [
  [0.44, 0.58], [0.06, 0.60], [-0.28, 0.64], [-0.30, 0.72],
  [0.05, 0.70], [0.40, 0.65],
];

// ---------------------------------------------------------------------------
// Atlas Projection & Node-Safe Procedural Texture Helpers
// ---------------------------------------------------------------------------

const ATLAS = 2048;
const Z_MIN = -2.35;
const Z_MAX = 2.78;
const Y_MIN = 0.05;
const Y_MAX = 1.02;
const X_MAX = 0.86;
const PIRELLI_RED = '#e61919';

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

const leftPx = (z: number) => 32 + clamp01((Z_MAX - z) / (Z_MAX - Z_MIN)) * 1984;
const leftPy = (y: number) => 656 - clamp01((y - Y_MIN) / (Y_MAX - Y_MIN)) * 640;

const rightPx = (z: number) => 32 + clamp01((z - Z_MIN) / (Z_MAX - Z_MIN)) * 1984;
const rightPy = (y: number) => 1336 - clamp01((y - Y_MIN) / (Y_MAX - Y_MIN)) * 640;

const topPx = (z: number) => 32 + clamp01((z - Z_MIN) / (Z_MAX - Z_MIN)) * 1984;
const topPy = (x: number) => 1376 + clamp01((X_MAX - x) / (2 * X_MAX)) * 520;

const pxToU = (px: number) => px / ATLAS;
const pyToV = (py: number) => 1 - py / ATLAS;

/** Bottom solid swatch strip (py 1920..2048, v in [0..0.0625]). */
const SWATCH = {
  primary: [0.02, 0.01, 0.23, 0.05] as const,
  accent: [0.27, 0.01, 0.48, 0.05] as const,
  secondary: [0.52, 0.01, 0.73, 0.05] as const,
  highlight: [0.77, 0.01, 0.98, 0.05] as const,
};

interface TeamVisualConfig {
  readonly primaryCss: string;
  readonly primaryDarkCss: string;
  readonly primaryLightCss: string;
  readonly accentCss: string;
  readonly secondaryCss: string;
  readonly highlightCss: string;
  readonly fallbackHex: number;
  readonly paintMetalness: number;
  readonly paintClearcoat: number;
  readonly paintClearcoatRoughness: number;
  readonly paintFlopStrength: number;
  readonly paintRoughnessByte: number;
  readonly graphicRoughnessByte: number;
  readonly caliperHex: number;
  readonly wheelNutHex: number;
  readonly rimRingHex: number;
  readonly tCamHex: number;
  readonly tCamEmissiveHex: number;
  readonly visorHex: number;
  readonly airboxSwatch: keyof typeof SWATCH;
  readonly edgeTrimSwatch: keyof typeof SWATCH;
  readonly fwFlashSwatch: keyof typeof SWATCH;
}

const TEAM_VISUALS: Record<RivalF1Id, TeamVisualConfig> = {
  w14: {
    primaryCss: '#111317',
    primaryDarkCss: '#0b0d10',
    primaryLightCss: '#1d2229',
    accentCss: '#00d2be',
    secondaryCss: '#c8102e',
    highlightCss: '#e4eaf0',
    fallbackHex: 0x111317,
    paintMetalness: 0.26,
    paintClearcoat: 0.38,
    paintClearcoatRoughness: 0.22,
    paintFlopStrength: 0.34,
    paintRoughnessByte: 96,
    graphicRoughnessByte: 76,
    caliperHex: 0x9aa2ad,
    wheelNutHex: 0xd0d6de,
    rimRingHex: 0x00d2be,
    tCamHex: 0xeaff00,
    tCamEmissiveHex: 0x262c00,
    visorHex: 0x1a0e2e,
    airboxSwatch: 'secondary',
    edgeTrimSwatch: 'accent',
    fwFlashSwatch: 'accent',
  },
  sf23: {
    primaryCss: '#dc0000',
    primaryDarkCss: '#9e0000',
    primaryLightCss: '#ee1212',
    accentCss: '#ffeb00',
    secondaryCss: '#14161a',
    highlightCss: '#f5f7fa',
    fallbackHex: 0xdc0000,
    paintMetalness: 0.16,
    paintClearcoat: 0.28,
    paintClearcoatRoughness: 0.26,
    paintFlopStrength: 0.26,
    paintRoughnessByte: 100,
    graphicRoughnessByte: 82,
    caliperHex: 0xdc1428,
    wheelNutHex: 0xf5c818,
    rimRingHex: 0xdc0000,
    tCamHex: 0x14161a,
    tCamEmissiveHex: 0x000000,
    visorHex: 0x3a080c,
    airboxSwatch: 'primary',
    edgeTrimSwatch: 'accent',
    fwFlashSwatch: 'accent',
  },
  mcl60: {
    primaryCss: '#ff8000',
    primaryDarkCss: '#d96400',
    primaryLightCss: '#ff9824',
    accentCss: '#47c7fc',
    secondaryCss: '#14161a',
    highlightCss: '#f5f7fa',
    fallbackHex: 0xff8000,
    paintMetalness: 0.18,
    paintClearcoat: 0.34,
    paintClearcoatRoughness: 0.22,
    paintFlopStrength: 0.28,
    paintRoughnessByte: 94,
    graphicRoughnessByte: 78,
    caliperHex: 0xff7000,
    wheelNutHex: 0x47c7fc,
    rimRingHex: 0x47c7fc,
    tCamHex: 0x14161a,
    tCamEmissiveHex: 0x000000,
    visorHex: 0x101824,
    airboxSwatch: 'primary',
    edgeTrimSwatch: 'accent',
    fwFlashSwatch: 'accent',
  },
  amr23: {
    primaryCss: '#00594f',
    primaryDarkCss: '#003830',
    primaryLightCss: '#007d6f',
    accentCss: '#cedc00',
    secondaryCss: '#101516',
    highlightCss: '#e6eff0',
    fallbackHex: 0x00594f,
    paintMetalness: 0.48,
    paintClearcoat: 0.84,
    paintClearcoatRoughness: 0.12,
    paintFlopStrength: 0.44,
    paintRoughnessByte: 68,
    graphicRoughnessByte: 62,
    caliperHex: 0x2a2e2c,
    wheelNutHex: 0xcedc00,
    rimRingHex: 0xcedc00,
    tCamHex: 0xeaff00,
    tCamEmissiveHex: 0x262c00,
    visorHex: 0x221b08,
    airboxSwatch: 'primary',
    edgeTrimSwatch: 'accent',
    fwFlashSwatch: 'accent',
  },
};

function makeFallbackTexture(hex: number, linear = false): THREE.DataTexture {
  const r = (hex >> 16) & 0xff;
  const g = (hex >> 8) & 0xff;
  const b = hex & 0xff;
  const data = new Uint8Array([
    r, g, b, 255, r, g, b, 255,
    r, g, b, 255, r, g, b, 255,
  ]);
  const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function safeCanvasTexture(
  width: number,
  height: number,
  fallbackHex: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  anisotropy = 8,
  linear = false,
): THREE.Texture {
  if (typeof document === 'undefined') return makeFallbackTexture(fallbackHex, linear);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return makeFallbackTexture(fallbackHex, linear);
  draw(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function safeNormalFromCanvas(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  strength = 2.4,
  wrap = false,
): THREE.Texture {
  if (typeof document === 'undefined') {
    return bakeNormalFromCanvas(null as unknown as HTMLCanvasElement, strength, wrap);
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return bakeNormalFromCanvas(canvas, strength, wrap);
  draw(ctx);
  return bakeNormalFromCanvas(canvas, strength, wrap);
}

function cloneTiledTexture(src: THREE.Texture, repeatX: number, repeatY: number): THREE.Texture {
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

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  font: string,
  color: string,
  x: number,
  y: number,
  maxWidth?: number,
) {
  ctx.fillStyle = color;
  ctx.font = `${font} "Helvetica Neue", Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y, maxWidth);
}

// ---------------------------------------------------------------------------
// Authentic Team Emblems & 2048×2048 Team Livery Atlases
// ---------------------------------------------------------------------------

function drawMercedesStar(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, color = '#e4ebf2', withRing = true) {
  ctx.save();
  ctx.translate(cx, cy);
  if (withRing) {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, radius * 0.12);
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = color;
  for (let i = 0; i < 3; i++) {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / 3;
    const rTip = radius * (withRing ? 0.92 : 1.0);
    const rHub = radius * 0.22;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a - 0.34) * rHub, Math.sin(a - 0.34) * rHub);
    ctx.lineTo(Math.cos(a) * rTip, Math.sin(a) * rTip);
    ctx.lineTo(Math.cos(a + 0.34) * rHub, Math.sin(a + 0.34) * rHub);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawFerrariShield(ctx: CanvasRenderingContext2D, cx: number, cy: number, scale: number) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  // Iconic yellow Scuderia crest
  ctx.fillStyle = '#ffeb00';
  ctx.strokeStyle = '#14161a';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(-26, -34);
  ctx.lineTo(26, -34);
  ctx.lineTo(24, 6);
  ctx.quadraticCurveTo(14, 28, 0, 36);
  ctx.quadraticCurveTo(-14, 28, -24, 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Italian tricolore top header bar
  ctx.fillStyle = '#009246';
  ctx.fillRect(-24, -32, 48, 4.5);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(-24, -27.5, 48, 4.5);
  ctx.fillStyle = '#ce2b37';
  ctx.fillRect(-24, -23, 48, 4.5);

  // Stylized rearing black Cavallino Rampante silhouette
  ctx.fillStyle = '#121317';
  ctx.beginPath();
  ctx.moveTo(-4, 20);
  ctx.lineTo(-10, 6);
  ctx.quadraticCurveTo(-14, -6, -4, -14);
  ctx.lineTo(6, -18);
  ctx.lineTo(12, -13);
  ctx.lineTo(5, -8);
  ctx.lineTo(14, -2);
  ctx.lineTo(8, 3);
  ctx.lineTo(2, -1);
  ctx.quadraticCurveTo(6, 10, 10, 20);
  ctx.lineTo(3, 20);
  ctx.lineTo(-1, 10);
  ctx.lineTo(-4, 20);
  ctx.closePath();
  ctx.fill();

  drawText(ctx, 'S   F', '900 10px', '#121317', 0, 25);
  ctx.restore();
}

function drawAstonWings(ctx: CanvasRenderingContext2D, cx: number, cy: number, width: number) {
  ctx.save();
  ctx.translate(cx, cy);
  const hw = width * 0.5;
  const hh = width * 0.16;
  ctx.fillStyle = '#e8eff2';
  ctx.strokeStyle = '#0d1a18';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(-hw, -hh);
  ctx.lineTo(hw, -hh);
  ctx.lineTo(hw * 0.66, hh);
  ctx.lineTo(-hw * 0.66, hh);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Horizontal feather line detailing + British Racing Green center crest bar
  ctx.strokeStyle = '#8b9999';
  ctx.lineWidth = 1.6;
  for (const fy of [-hh * 0.35, hh * 0.35]) {
    ctx.beginPath();
    ctx.moveTo(-hw * 0.86, fy);
    ctx.lineTo(hw * 0.86, fy);
    ctx.stroke();
  }
  ctx.fillStyle = '#00594f';
  ctx.fillRect(-hw * 0.52, -hh * 0.52, width * 0.52, hh * 0.96);
  drawText(ctx, 'ASTON MARTIN', `800 ${Math.max(8, Math.round(hh * 0.72))}px`, '#f2f7f6', 0, 0, hw * 0.96);
  ctx.restore();
}

function drawMcLarenSpeedmark(ctx: CanvasRenderingContext2D, cx: number, cy: number, scale: number, color = '#ff8000') {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-36, 10);
  ctx.quadraticCurveTo(4, -22, 42, -8);
  ctx.quadraticCurveTo(22, -2, -24, 18);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function createTeamLiveryAtlas(carId: RivalF1Id): THREE.Texture {
  const vis = TEAM_VISUALS[carId];
  const tex = safeCanvasTexture(ATLAS, ATLAS, vis.fallbackHex, (ctx) => {
    ctx.fillStyle = vis.primaryCss;
    ctx.fillRect(0, 0, ATLAS, ATLAS);

    // Bottom solid swatch strip (py 1920..2048)
    ctx.fillStyle = vis.primaryCss;
    ctx.fillRect(0, 1920, 512, 128);
    ctx.fillStyle = vis.accentCss;
    ctx.fillRect(512, 1920, 512, 128);
    ctx.fillStyle = vis.secondaryCss;
    ctx.fillRect(1024, 1920, 512, 128);
    ctx.fillStyle = vis.highlightCss;
    ctx.fillRect(1536, 1920, 512, 128);

    const drawSide = (
      zToX: (z: number) => number,
      yToY: (y: number) => number,
      clipTop: number,
      clipH: number,
      isLeft: boolean,
    ) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, clipTop, ATLAS, clipH);
      ctx.clip();

      const fillPoly = (pts: [number, number][], color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(zToX(pts[0][0]), yToY(pts[0][1]));
        for (let i = 1; i < pts.length; i++) ctx.lineTo(zToX(pts[i][0]), yToY(pts[i][1]));
        ctx.closePath();
        ctx.fill();
      };

      // Base vertical bodywork tone gradient
      const bg = ctx.createLinearGradient(0, yToY(1.0), 0, yToY(0.06));
      bg.addColorStop(0, vis.primaryLightCss);
      bg.addColorStop(0.55, vis.primaryCss);
      bg.addColorStop(1, vis.primaryDarkCss);
      ctx.fillStyle = bg;
      ctx.fillRect(0, clipTop, ATLAS, clipH);

      // Lower raw-carbon floor shadow transition
      fillPoly([[2.78, 0.05], [-2.35, 0.05], [-2.35, 0.16], [2.78, 0.16]], '#101216');

      if (carId === 'w14') {
        // Subtle woven carbon diagonal micro-texture across exposed black W14 chassis
        ctx.strokeStyle = 'rgba(255,255,255,0.035)';
        ctx.lineWidth = 4;
        for (let sx = -clipH; sx < ATLAS + clipH; sx += 18) {
          ctx.beginPath();
          ctx.moveTo(sx, clipTop);
          ctx.lineTo(sx + clipH * 0.7, clipTop + clipH);
          ctx.stroke();
        }
        // Iconic INEOS Crimson airbox roll-hoop intake collar (z = -0.24..-0.72)
        fillPoly(
          [[-0.24, 0.70], [-0.74, 0.72], [-0.82, 0.99], [-0.24, 0.99]],
          '#c8102e',
        );
        drawText(ctx, 'INEOS', '900 34px', '#f5f7fa', zToX(-0.52), yToY(0.87), 160);

        // Sweeping Petronas Teal (#00d2be) chevron ribbon along nose, cockpit & sidepod shoulder!
        fillPoly(
          [
            [2.68, 0.21], [1.45, 0.34], [0.55, 0.45], [-0.55, 0.42], [-1.70, 0.26],
            [-1.70, 0.215], [-0.55, 0.365], [0.55, 0.405], [1.45, 0.30], [2.68, 0.185],
          ],
          '#00d2be',
        );
        // Secondary crisp white highlight pinstripe hugging the Petronas teal sweep
        fillPoly(
          [
            [2.45, 0.228], [0.55, 0.464], [-0.55, 0.432], [-1.55, 0.28],
            [-1.55, 0.270], [-0.55, 0.422], [0.55, 0.452], [2.45, 0.220],
          ],
          '#d8eef0',
        );

        // Patterned silver 3-pointed Mercedes star field on rear engine cover & shark fin!
        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 5; col++) {
            const sz = -0.78 - col * 0.21 - (row % 2) * 0.08;
            const sy = 0.56 + row * 0.082;
            const alpha = clamp01(0.45 - col * 0.06 + row * 0.05);
            drawMercedesStar(ctx, zToX(sz), yToY(sy), 13, `rgba(220,228,236,${alpha.toFixed(2)})`, false);
          }
        }
        // Signature single crimson star honoring Niki Lauda on engine cover!
        drawMercedesStar(ctx, zToX(-0.84), yToY(0.78), 16, '#dc143c', false);

        // Bold crisp PETRONAS sidepod wordmark + authentic Mercedes partners
        const spMidX = (zToX(0.42) + zToX(-0.86)) * 0.5;
        ctx.save();
        ctx.translate(spMidX, yToY(0.485));
        ctx.rotate(isLeft ? 0.05 : -0.05);
        ctx.letterSpacing = '9px';
        drawText(ctx, 'PETRONAS', '800 50px', '#f2f7fa', 0, 0, 440);
        ctx.restore();

        drawText(ctx, 'TeamViewer', '700 22px', '#d8e0e8', zToX(0.88), yToY(0.45), 140);
        drawText(ctx, 'UBS', '800 22px', '#d8e0e8', zToX(1.42), yToY(0.39), 90);
        drawText(ctx, 'IWC', '800 20px', '#d8e0e8', zToX(1.86), yToY(0.34), 80);

        // Fluorescent neon-yellow #44 Hamilton number on dorsal shark fin!
        ctx.save();
        ctx.translate(zToX(-1.54), yToY(0.805));
        ctx.transform(1, 0, isLeft ? 0.16 : -0.16, 1, 0, 0);
        drawText(ctx, '44', '900 66px', '#00d2be', 4, 3);
        drawText(ctx, '44', '900 66px', '#e8ff00', 0, 0);
        ctx.restore();
      } else if (carId === 'sf23') {
        // Exposed raw carbon lower sidepod undercut & rear diffuser flank sweep
        fillPoly(
          [[0.58, 0.05], [-2.20, 0.05], [-2.20, 0.34], [-0.95, 0.31], [0.58, 0.31]],
          '#14161a',
        );
        // Subtle carbon shark-fin rear slash
        fillPoly(
          [[-1.35, 0.52], [-2.05, 0.50], [-2.05, 0.84], [-1.62, 0.84]],
          '#14161a',
        );
        // Italian tricolore racing stripe along upper cockpit/engine cover seam
        fillPoly([[0.58, 0.618], [-1.35, 0.728], [-1.35, 0.742], [0.58, 0.632]], '#009246');
        fillPoly([[0.58, 0.606], [-1.35, 0.716], [-1.35, 0.728], [0.58, 0.618]], '#ffffff');
        fillPoly([[0.58, 0.594], [-1.35, 0.704], [-1.35, 0.716], [0.58, 0.606]], '#ce2b37');

        // Iconic Yellow Scuderia Ferrari Shield on monocoque flank & nose side
        drawFerrariShield(ctx, zToX(0.92), yToY(0.47), 1.35);
        drawFerrariShield(ctx, zToX(-0.92), yToY(0.75), 1.55);

        // Iconic Shell red/yellow emblem + Santander & VGW Play sidepod sponsors
        const spMidX = (zToX(0.36) + zToX(-0.78)) * 0.5;
        ctx.save();
        ctx.translate(spMidX, yToY(0.475));
        ctx.rotate(isLeft ? 0.06 : -0.06);
        ctx.letterSpacing = '7px';
        drawText(ctx, 'Santander', '800 48px', '#ffffff', 0, 0, 420);
        ctx.restore();

        // Yellow Shell emblem badge on lower flank
        ctx.fillStyle = '#ffeb00';
        ctx.beginPath();
        ctx.arc(zToX(-0.95), yToY(0.42), 26, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#dc0000';
        ctx.lineWidth = 5;
        ctx.stroke();

        drawText(ctx, 'CEVA', '800 26px', '#ffffff', zToX(-1.42), yToY(0.46), 120);
        drawText(ctx, 'PIRELLI', '900 20px', '#ffeb00', zToX(1.68), yToY(0.35), 120);
        drawText(ctx, 'Ray-Ban', 'italic 700 22px', '#ffffff', zToX(0.45), yToY(0.56), 110);

        // Bold white #16 Leclerc number on dorsal shark fin!
        ctx.save();
        ctx.translate(zToX(-1.54), yToY(0.805));
        ctx.transform(1, 0, isLeft ? 0.16 : -0.16, 1, 0, 0);
        drawText(ctx, '16', '900 68px', '#14161a', 4, 3);
        drawText(ctx, '16', '900 68px', '#ffffff', 0, 0);
        ctx.restore();
      } else if (carId === 'mcl60') {
        // Large dramatic exposed raw carbon weight-saving angular wedges on lower & rear flanks
        fillPoly(
          [[2.78, 0.05], [-2.35, 0.05], [-2.35, 0.68], [-1.05, 0.62], [-0.45, 0.34], [0.55, 0.32], [1.45, 0.25], [2.78, 0.21]],
          '#14161a',
        );
        // Iconic Cerulean Blue (#47c7fc) McLaren geometric slashes along sidepod crest & nose flank
        fillPoly(
          [[0.58, 0.56], [-0.62, 0.44], [-0.92, 0.44], [0.46, 0.60]],
          '#47c7fc',
        );
        fillPoly(
          [[1.75, 0.34], [1.18, 0.40], [1.12, 0.35], [1.68, 0.29]],
          '#47c7fc',
        );
        // Papaya orange dorsal fin highlight wedge
        fillPoly(
          [[-0.32, 0.72], [-1.42, 0.84], [-1.52, 0.72], [-0.44, 0.62]],
          '#ff8000',
        );

        // Bold crisp OKX wordmark on Austria-spec downwash sidepod
        const spMidX = (zToX(0.36) + zToX(-0.78)) * 0.5;
        ctx.save();
        ctx.translate(spMidX, yToY(0.455));
        ctx.rotate(isLeft ? 0.09 : -0.09);
        ctx.letterSpacing = '14px';
        drawText(ctx, 'OKX', '900 66px', '#ffffff', 0, 0, 380);
        ctx.restore();

        drawText(ctx, 'VELO', '900 28px', '#47c7fc', zToX(0.84), yToY(0.45), 140);
        drawText(ctx, 'DP WORLD', '800 22px', '#ffffff', zToX(-1.35), yToY(0.44), 160);
        drawText(ctx, 'CISCO', '800 22px', '#47c7fc', zToX(1.48), yToY(0.37), 120);
        drawMcLarenSpeedmark(ctx, zToX(-0.92), yToY(0.75), 1.4, '#ff8000');

        // Fluorescent yellow #4 Norris number on dorsal shark fin!
        ctx.save();
        ctx.translate(zToX(-1.54), yToY(0.805));
        ctx.transform(1, 0, isLeft ? 0.16 : -0.16, 1, 0, 0);
        drawText(ctx, '4', '900 72px', '#14161a', 4, 3);
        drawText(ctx, '4', '900 72px', '#d8ff00', 0, 0);
        ctx.restore();
      } else {
        // Aston Martin AMR23: rich metallic British Racing Green + razor-sharp neon lime-yellow (#cedc00) pinstripes!
        fillPoly(
          [[2.65, 0.22], [1.20, 0.36], [0.56, 0.585], [-1.30, 0.33], [-1.30, 0.305], [0.56, 0.56], [1.20, 0.34], [2.65, 0.20]],
          '#cedc00',
        );
        // Second crisp lime-yellow pinstripe along upper engine cover / dorsal spine
        fillPoly(
          [[-0.32, 0.94], [-1.80, 0.78], [-1.80, 0.755], [-0.32, 0.915]],
          '#cedc00',
        );
        // Dark carbon lower undercut trough contrast
        fillPoly(
          [[0.52, 0.05], [-2.10, 0.05], [-2.10, 0.25], [0.52, 0.22]],
          '#0d1514',
        );

        // Bold white "aramco" & "Cognizant" typography on AMR23 sidepods & engine cover
        const spMidX = (zToX(0.36) + zToX(-0.78)) * 0.5;
        ctx.save();
        ctx.translate(spMidX, yToY(0.465));
        ctx.rotate(isLeft ? 0.08 : -0.08);
        ctx.letterSpacing = '6px';
        drawText(ctx, 'Cognizant', '800 46px', '#f2f7f6', 0, 0, 420);
        ctx.restore();

        drawText(ctx, 'aramco', '800 40px', '#f2f7f6', zToX(-0.92), yToY(0.73), 260);
        drawText(ctx, 'BOSS', '900 22px', '#f2f7f6', zToX(0.90), yToY(0.45), 110);
        drawText(ctx, 'JCB', '900 22px', '#cedc00', zToX(1.42), yToY(0.38), 90);
        drawText(ctx, 'PERONI', '800 20px', '#f2f7f6', zToX(1.86), yToY(0.33), 110);

        // Crisp neon lime-yellow #14 Alonso number on dorsal shark fin!
        ctx.save();
        ctx.translate(zToX(-1.54), yToY(0.805));
        ctx.transform(1, 0, isLeft ? 0.16 : -0.16, 1, 0, 0);
        drawText(ctx, '14', '900 66px', '#002c26', 4, 3);
        drawText(ctx, '14', '900 66px', '#cedc00', 0, 0);
        ctx.restore();
      }

      ctx.restore();
    };

    drawSide(leftPx, leftPy, 0, 676, true);
    drawSide(rightPx, rightPy, 680, 676, false);

    // --- Top Plan View (py 1360..1916) ---
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 1360, ATLAS, 556);
    ctx.clip();

    ctx.fillStyle = vis.primaryCss;
    ctx.fillRect(0, 1360, ATLAS, 556);

    const fillTopPoly = (pts: [number, number][], color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(topPx(pts[0][1]), topPy(pts[0][0]));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(topPx(pts[i][1]), topPy(pts[i][0]));
      ctx.closePath();
      ctx.fill();
    };

    if (carId === 'w14') {
      // INEOS crimson airbox crown
      fillTopPoly([[0.20, -0.24], [-0.20, -0.24], [-0.18, -0.68], [0.18, -0.68]], '#c8102e');
      // Petronas teal sweeping top pinstripes along stepped W14 shoulder channels
      for (const s of [-1, 1]) {
        fillTopPoly([[s * 0.78, 0.44], [s * 0.73, 0.44], [s * 0.36, -1.35], [s * 0.41, -1.35]], '#00d2be');
        fillTopPoly([[s * 0.14, 2.68], [s * 0.11, 2.68], [s * 0.27, 0.56], [s * 0.30, 0.56]], '#00d2be');
        ctx.save();
        ctx.translate(topPx(-0.18), topPy(s * 0.57));
        ctx.rotate(s > 0 ? Math.PI : 0);
        ctx.letterSpacing = '6px';
        drawText(ctx, 'PETRONAS', '800 24px', '#00d2be', 0, 0, 220);
        ctx.restore();
      }
      // Silver 3-pointed Mercedes star on nose tip
      ctx.save();
      ctx.translate(topPx(2.44), topPy(0));
      ctx.rotate(-Math.PI / 2);
      drawMercedesStar(ctx, 0, 0, 28, '#e8eff6', true);
      ctx.restore();
      // Fluo-yellow #44 on upper nose deck
      ctx.save();
      ctx.translate(topPx(1.76), topPy(0));
      ctx.rotate(-Math.PI / 2);
      ctx.transform(1, 0, -0.14, 1, 0, 0);
      drawText(ctx, '44', '900 66px', '#00d2be', 3, 3);
      drawText(ctx, '44', '900 66px', '#e8ff00', 0, 0);
      ctx.restore();
    } else if (carId === 'sf23') {
      // Dark carbon recessed bathtub louver beds inside top sidepod channels
      for (const s of [-1, 1]) {
        fillTopPoly([[s * 0.66, 0.26], [s * 0.42, 0.26], [s * 0.36, -0.82], [s * 0.58, -0.82]], '#17191e');
        ctx.save();
        ctx.translate(topPx(-0.22), topPy(s * 0.72));
        ctx.rotate(s > 0 ? Math.PI : 0);
        drawText(ctx, 'Shell', 'italic 900 24px', '#ffeb00', 0, 0, 160);
        ctx.restore();
      }
      // Yellow Scuderia Ferrari shield on nose tip
      ctx.save();
      ctx.translate(topPx(2.42), topPy(0));
      ctx.rotate(-Math.PI / 2);
      drawFerrariShield(ctx, 0, 0, 0.82);
      ctx.restore();
      // Bold white #16 on upper nose deck
      ctx.save();
      ctx.translate(topPx(1.76), topPy(0));
      ctx.rotate(-Math.PI / 2);
      ctx.transform(1, 0, -0.14, 1, 0, 0);
      drawText(ctx, '16', '900 66px', '#14161a', 3, 3);
      drawText(ctx, '16', '900 66px', '#ffffff', 0, 0);
      ctx.restore();
    } else if (carId === 'mcl60') {
      // Exposed carbon weight-saving rear engine cover & sidepod center wedges + Cerulean Blue accents
      fillTopPoly([[0.36, -0.45], [-0.36, -0.45], [-0.22, -1.95], [0.22, -1.95]], '#14161a');
      fillTopPoly([[0.22, 2.24], [-0.22, 2.24], [-0.22, 2.15], [0.22, 2.15]], '#47c7fc');
      for (const s of [-1, 1]) {
        fillTopPoly([[s * 0.78, 0.44], [s * 0.72, 0.44], [s * 0.36, -1.10], [s * 0.42, -1.10]], '#47c7fc');
        ctx.save();
        ctx.translate(topPx(-0.18), topPy(s * 0.56));
        ctx.rotate(s > 0 ? Math.PI : 0);
        ctx.letterSpacing = '8px';
        drawText(ctx, 'OKX', '900 28px', '#14161a', 0, 0, 190);
        ctx.restore();
      }
      // McLaren speedmark on nose tip
      ctx.save();
      ctx.translate(topPx(2.44), topPy(0));
      ctx.rotate(-Math.PI / 2);
      drawMcLarenSpeedmark(ctx, 0, 0, 0.75, '#14161a');
      ctx.restore();
      // Fluo-yellow #4 on upper nose deck
      ctx.save();
      ctx.translate(topPx(1.76), topPy(0));
      ctx.rotate(-Math.PI / 2);
      ctx.transform(1, 0, -0.14, 1, 0, 0);
      drawText(ctx, '4', '900 72px', '#14161a', 3, 3);
      drawText(ctx, '4', '900 72px', '#d8ff00', 0, 0);
      ctx.restore();
    } else {
      // Aston Martin AMR23: neon lime-yellow pinstripes outlining the waterslide canyons + silver Aston wings!
      for (const s of [-1, 1]) {
        fillTopPoly([[s * 0.80, 0.48], [s * 0.75, 0.48], [s * 0.38, -1.32], [s * 0.43, -1.32]], '#cedc00');
        fillTopPoly([[s * 0.14, 2.66], [s * 0.11, 2.66], [s * 0.27, 0.56], [s * 0.30, 0.56]], '#cedc00');
        ctx.save();
        ctx.translate(topPx(-0.18), topPy(s * 0.57));
        ctx.rotate(s > 0 ? Math.PI : 0);
        drawText(ctx, 'aramco', '800 26px', '#f2f7f6', 0, 0, 210);
        ctx.restore();
      }
      ctx.save();
      ctx.translate(topPx(2.44), topPy(0));
      ctx.rotate(-Math.PI / 2);
      drawAstonWings(ctx, 0, 0, 68);
      ctx.restore();
      ctx.save();
      ctx.translate(topPx(1.76), topPy(0));
      ctx.rotate(-Math.PI / 2);
      ctx.transform(1, 0, -0.14, 1, 0, 0);
      drawText(ctx, '14', '900 66px', '#002c26', 3, 3);
      drawText(ctx, '14', '900 66px', '#cedc00', 0, 0);
      ctx.restore();
    }

    ctx.restore();
  }, 16);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function createTeamRoughnessMap(carId: RivalF1Id): THREE.Texture {
  const vis = TEAM_VISUALS[carId];
  const base = `rgb(${vis.paintRoughnessByte}, ${vis.paintRoughnessByte}, ${vis.paintRoughnessByte})`;
  const graphic = `rgb(${vis.graphicRoughnessByte}, ${vis.graphicRoughnessByte}, ${vis.graphicRoughnessByte})`;
  const hex = (vis.paintRoughnessByte << 16) | (vis.paintRoughnessByte << 8) | vis.paintRoughnessByte;
  const tex = safeCanvasTexture(1024, 1024, hex, (ctx) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 1024, 1024);
    ctx.fillStyle = base;
    ctx.fillRect(0, 960, 256, 64);
    ctx.fillStyle = graphic;
    ctx.fillRect(256, 960, 768, 64);
  }, 8, true);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Combined 1024×512 wing & endplate livery texture per 2023 F1 team:
 * - Upper half (v in [0.5..1.0]): Rear DRS Flap & Front Wing Upper Flap graphics
 * - Lower half (v in [0.0..0.5]): Rear Wing Endplate outer graphics
 */
function createTeamWingDecalTexture(carId: RivalF1Id): THREE.Texture {
  const vis = TEAM_VISUALS[carId];
  const tex = safeCanvasTexture(1024, 512, vis.fallbackHex, (ctx) => {
    if (carId === 'w14') {
      // Upper half: Exposed satin carbon + bold PETRONAS + bright teal trailing stripe
      ctx.fillStyle = '#111317';
      ctx.fillRect(0, 0, 1024, 256);
      ctx.fillStyle = '#00d2be';
      ctx.fillRect(0, 224, 1024, 20);
      ctx.fillStyle = '#e8eff6';
      ctx.fillRect(0, 244, 1024, 12);
      ctx.save();
      ctx.letterSpacing = '18px';
      drawText(ctx, 'PETRONAS', '800 108px', '#f2f7fa', 512, 114, 920);
      ctx.restore();

      // Lower half: Endplate carbon + INEOS crimson slash + Petronas teal stripe
      ctx.fillStyle = '#111317';
      ctx.fillRect(0, 256, 1024, 256);
      ctx.fillStyle = '#c8102e';
      ctx.beginPath();
      ctx.moveTo(0, 256);
      ctx.lineTo(310, 256);
      ctx.lineTo(190, 512);
      ctx.lineTo(0, 512);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#00d2be';
      ctx.beginPath();
      ctx.moveTo(285, 256);
      ctx.lineTo(355, 256);
      ctx.lineTo(235, 512);
      ctx.lineTo(165, 512);
      ctx.closePath();
      ctx.fill();
      ctx.save();
      ctx.letterSpacing = '12px';
      drawText(ctx, 'INEOS', '900 84px', '#f5f7fa', 660, 376, 520);
      ctx.restore();
      drawText(ctx, 'MERCEDES-AMG PETRONAS', '700 26px', '#00d2be', 660, 456, 560);
    } else if (carId === 'sf23') {
      // Upper half: Iconic 2023 SF-23 black carbon rear wing with bold yellow FERRARI wordmark!
      ctx.fillStyle = '#121418';
      ctx.fillRect(0, 0, 1024, 256);
      ctx.fillStyle = '#dc0000';
      ctx.fillRect(0, 232, 1024, 24);
      ctx.save();
      ctx.letterSpacing = '26px';
      drawText(ctx, 'FERRARI', '900 124px', '#ffeb00', 512, 118, 940);
      ctx.restore();

      // Lower half: Endplate Rosso Corsa + carbon + Shell / Santander graphics
      ctx.fillStyle = '#14161a';
      ctx.fillRect(0, 256, 1024, 256);
      ctx.fillStyle = '#dc0000';
      ctx.fillRect(0, 256, 360, 256);
      ctx.fillStyle = '#ffeb00';
      ctx.fillRect(345, 256, 22, 256);
      drawFerrariShield(ctx, 175, 384, 2.2);
      ctx.save();
      ctx.letterSpacing = '8px';
      drawText(ctx, 'Santander', '800 72px', '#ffffff', 680, 376, 520);
      ctx.restore();
      drawText(ctx, 'SCUDERIA FERRARI', '700 28px', '#ffeb00', 680, 456, 520);
    } else if (carId === 'mcl60') {
      // Upper half: Carbon black + bold OKX / MCL60 + Papaya & Cerulean Blue stripe
      ctx.fillStyle = '#14161a';
      ctx.fillRect(0, 0, 1024, 256);
      ctx.fillStyle = '#ff8000';
      ctx.fillRect(0, 220, 1024, 20);
      ctx.fillStyle = '#47c7fc';
      ctx.fillRect(0, 240, 1024, 16);
      ctx.save();
      ctx.letterSpacing = '28px';
      drawText(ctx, 'OKX', '900 132px', '#ffffff', 512, 112, 900);
      ctx.restore();

      // Lower half: Papaya Orange + Carbon + Cerulean Blue endplate graphic
      ctx.fillStyle = '#14161a';
      ctx.fillRect(0, 256, 1024, 256);
      ctx.fillStyle = '#ff8000';
      ctx.beginPath();
      ctx.moveTo(0, 256);
      ctx.lineTo(350, 256);
      ctx.lineTo(220, 512);
      ctx.lineTo(0, 512);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#47c7fc';
      ctx.beginPath();
      ctx.moveTo(320, 256);
      ctx.lineTo(395, 256);
      ctx.lineTo(265, 512);
      ctx.lineTo(190, 512);
      ctx.closePath();
      ctx.fill();
      ctx.save();
      ctx.letterSpacing = '14px';
      drawText(ctx, 'MCL60', '900 84px', '#ffffff', 670, 376, 500);
      ctx.restore();
      drawText(ctx, 'McLAREN FORMULA 1', '700 28px', '#ff8000', 670, 456, 520);
    } else {
      // Aston Martin AMR23: British Racing Green + bold white aramco + neon lime-yellow stripe
      ctx.fillStyle = '#00594f';
      ctx.fillRect(0, 0, 1024, 256);
      ctx.fillStyle = '#cedc00';
      ctx.fillRect(0, 226, 1024, 22);
      ctx.save();
      ctx.letterSpacing = '16px';
      drawText(ctx, 'aramco', '800 124px', '#f4f9f8', 512, 114, 920);
      ctx.restore();

      // Lower half: British Racing Green + neon lime slash + Cognizant
      ctx.fillStyle = '#004840';
      ctx.fillRect(0, 256, 1024, 256);
      ctx.fillStyle = '#cedc00';
      ctx.beginPath();
      ctx.moveTo(0, 256);
      ctx.lineTo(240, 256);
      ctx.lineTo(145, 512);
      ctx.lineTo(0, 512);
      ctx.closePath();
      ctx.fill();
      ctx.save();
      ctx.letterSpacing = '8px';
      drawText(ctx, 'Cognizant', '800 72px', '#f2f7f6', 630, 376, 540);
      ctx.restore();
      drawText(ctx, 'ASTON MARTIN ARAMCO', '700 26px', '#cedc00', 630, 456, 540);
    }
  }, 16);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Authentic 2023 driver helmet procedural textures (#44 Hamilton, #16 Leclerc, #4 Norris, #14 Alonso). */
function createTeamHelmetTexture(carId: RivalF1Id): THREE.Texture {
  if (carId === 'w14') {
    // #44 Lewis Hamilton: unmistakable neon-yellow upper shell + metallic deep purple lower & chevrons!
    const tex = safeCanvasTexture(512, 256, 0xe8ff00, (ctx) => {
      ctx.fillStyle = '#e8ff00';
      ctx.fillRect(0, 0, 512, 256);
      const purp = ctx.createLinearGradient(0, 128, 0, 256);
      purp.addColorStop(0, '#6c1fb8');
      purp.addColorStop(1, '#2c0b4e');
      ctx.fillStyle = purp;
      ctx.fillRect(0, 146, 512, 110);
      // Dynamic purple & black speed chevrons across flanks
      ctx.fillStyle = '#4c1488';
      ctx.beginPath();
      ctx.moveTo(0, 115);
      ctx.lineTo(160, 146);
      ctx.lineTo(352, 146);
      ctx.lineTo(512, 115);
      ctx.lineTo(512, 152);
      ctx.lineTo(0, 152);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#111317';
      ctx.fillRect(0, 74, 512, 14);
      drawText(ctx, '44', '900 32px', '#e8ff00', 128, 198);
      drawText(ctx, '44', '900 32px', '#e8ff00', 384, 198);
    }, 8);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }
  if (carId === 'sf23') {
    // #16 Charles Leclerc: deep Scuderia crimson red + crisp Monaco white crown & flank bands!
    const tex = safeCanvasTexture(512, 256, 0xb80012, (ctx) => {
      ctx.fillStyle = '#b80012';
      ctx.fillRect(0, 0, 512, 256);
      ctx.fillStyle = '#f4f6fa';
      ctx.fillRect(0, 0, 512, 62);
      ctx.fillRect(0, 142, 512, 34);
      ctx.fillStyle = '#14161a';
      ctx.fillRect(0, 176, 512, 14);
      ctx.fillStyle = '#dc0000';
      ctx.fillRect(0, 62, 512, 16);
      drawText(ctx, '16', '900 30px', '#b80012', 128, 159);
      drawText(ctx, '16', '900 30px', '#b80012', 384, 159);
    }, 8);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }
  if (carId === 'mcl60') {
    // #4 Lando Norris: unmistakable fluo-yellow/chartreuse base with glossy black organic graphic splashes!
    const tex = safeCanvasTexture(512, 256, 0xd8ff00, (ctx) => {
      ctx.fillStyle = '#d8ff00';
      ctx.fillRect(0, 0, 512, 256);
      ctx.fillStyle = '#111317';
      const blobs: [number, number, number, number, number][] = [
        [68, 42, 56, 26, 0.3],
        [210, 58, 68, 30, -0.4],
        [368, 38, 62, 28, 0.25],
        [124, 168, 72, 34, -0.2],
        [296, 184, 78, 38, 0.35],
        [456, 156, 58, 32, -0.3],
        [36, 210, 48, 28, 0.15],
      ];
      for (const [bx, by, rx, ry, rot] of blobs) {
        ctx.save();
        ctx.translate(bx, by);
        ctx.rotate(rot);
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = '#111317';
      ctx.fillRect(0, 224, 512, 32);
      drawText(ctx, 'LN4', '900 26px', '#d8ff00', 128, 168);
      drawText(ctx, 'LN4', '900 26px', '#d8ff00', 384, 168);
    }, 8);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }
  // #14 Fernando Alonso: iconic Asturias sky-blue + Spanish yellow & crimson red racing bands!
  const tex = safeCanvasTexture(512, 256, 0x00a2e8, (ctx) => {
    ctx.fillStyle = '#00a2e8';
    ctx.fillRect(0, 0, 512, 256);
    // Twin bold Spanish red-yellow-red horizontal speed bands wrapping lower half
    ctx.fillStyle = '#d61f26';
    ctx.fillRect(0, 140, 512, 22);
    ctx.fillStyle = '#ffd100';
    ctx.fillRect(0, 162, 512, 34);
    ctx.fillStyle = '#d61f26';
    ctx.fillRect(0, 196, 512, 24);
    ctx.fillStyle = '#00594f';
    ctx.fillRect(0, 220, 512, 36);
    // Asturias cross & crown accent
    ctx.fillStyle = '#ffd100';
    ctx.fillRect(0, 68, 512, 10);
    drawText(ctx, '14', '900 30px', '#003830', 128, 179);
    drawText(ctx, '14', '900 30px', '#003830', 384, 179);
  }, 8);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Custom 512×512 team wheel-cover albedo texture:
 * - `mcl60`: Unmistakable 4-color Google Chrome wheel covers (Red/Yellow/Green/Blue quarters around dark carbon dish + blue Chrome center ring!)
 * - `w14` / `sf23` / `amr23`: Satin woven carbon aero dish + signature team rim accent ring!
 */
function createTeamWheelCoverMap(carId: RivalF1Id): THREE.Texture {
  const vis = TEAM_VISUALS[carId];
  const tex = safeCanvasTexture(512, 512, 0x181a20, (ctx) => {
    const cx = 256;
    const cy = 256;
    const R = 236;

    // Base dark carbon dish
    ctx.fillStyle = '#15171c';
    ctx.fillRect(0, 0, 512, 512);

    // Subtle radial carbon gradient
    const dishGrad = ctx.createRadialGradient(cx, cy, R * 0.14, cx, cy, R);
    dishGrad.addColorStop(0.0, '#101216');
    dishGrad.addColorStop(0.55, '#1d2027');
    dishGrad.addColorStop(0.88, '#171920');
    dishGrad.addColorStop(1.0, '#12141a');
    ctx.fillStyle = dishGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    if (carId === 'mcl60') {
      // Iconic 2023 McLaren MCL60 4-Color Google Chrome Wheel Covers!
      const segments: [number, number, string][] = [
        [-Math.PI * 0.75, -Math.PI * 0.25, '#ea4335'], // Google Red
        [-Math.PI * 0.25, Math.PI * 0.25, '#fbbc05'],  // Google Yellow
        [Math.PI * 0.25, Math.PI * 0.75, '#34a853'],   // Google Green
        [Math.PI * 0.75, Math.PI * 1.25, '#4285f4'],   // Google Blue
      ];
      ctx.lineWidth = 54;
      ctx.lineCap = 'butt';
      for (const [a0, a1, col] of segments) {
        ctx.strokeStyle = col;
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.64, a0 + 0.05, a1 - 0.05);
        ctx.stroke();
      }
      // Crisp dark carbon separator spokes between the 4 Chrome quadrants
      ctx.strokeStyle = '#14161a';
      ctx.lineWidth = 10;
      for (let i = 0; i < 4; i++) {
        const a = -Math.PI * 0.75 + i * Math.PI * 0.5;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * R * 0.34, cy + Math.sin(a) * R * 0.34);
        ctx.lineTo(cx + Math.cos(a) * R * 0.90, cy + Math.sin(a) * R * 0.90);
        ctx.stroke();
      }
      // Iconic Chrome Blue central hub halo ring + white trim
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.34, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#4285f4';
      ctx.lineWidth = 18;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.26, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      // Crisp team-signature outer rim accent ring + subtle radial aero vane highlights
      ctx.strokeStyle = vis.accentCss;
      if (carId === 'sf23') ctx.strokeStyle = '#dc0000';
      ctx.lineWidth = 16;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.88, 0, Math.PI * 2);
      ctx.stroke();

      // Secondary inner accent ring
      ctx.strokeStyle = vis.accentCss;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.30, 0, Math.PI * 2);
      ctx.stroke();
    }
  }, 16);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function createWheelCoverNormalMap(): THREE.Texture {
  return safeNormalFromCanvas(512, 512, (ctx) => {
    const cx = 256;
    const cy = 256;
    const R = 236;
    ctx.fillStyle = '#787878';
    ctx.fillRect(0, 0, 512, 512);
    const dishGrad = ctx.createRadialGradient(cx, cy, R * 0.14, cx, cy, R);
    dishGrad.addColorStop(0.0, '#444444');
    dishGrad.addColorStop(0.20, '#888888');
    dishGrad.addColorStop(0.58, '#969696');
    dishGrad.addColorStop(0.86, '#a4a4a4');
    dishGrad.addColorStop(0.95, '#c4c4c4');
    dishGrad.addColorStop(1.0, '#707070');
    ctx.fillStyle = dishGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a);
      const flute = ctx.createLinearGradient(0, -14, 0, 14);
      flute.addColorStop(0.0, '#5a5a5a');
      flute.addColorStop(0.32, '#404040');
      flute.addColorStop(0.62, '#c8c8c8');
      flute.addColorStop(0.82, '#e2e2e2');
      flute.addColorStop(1.0, '#8e8e8e');
      ctx.fillStyle = flute;
      ctx.beginPath();
      ctx.moveTo(R * 0.25, -7);
      ctx.lineTo(R * 0.87, -14);
      ctx.lineTo(R * 0.87, 13);
      ctx.lineTo(R * 0.25, 6);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.strokeStyle = '#d6d6d6';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.89, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#525252';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.24, 0, Math.PI * 2);
    ctx.stroke();
  }, 2.6, false);
}

function createPirelliSoftTexture(): THREE.Texture {
  const tex = safeCanvasTexture(1024, 1024, 0x16171a, (ctx) => {
    const cx = 512;
    const cy = 512;
    const R = 450;
    ctx.fillStyle = '#151619';
    ctx.fillRect(0, 0, 1024, 1024);
    ctx.fillStyle = '#1a1b1f';
    for (let tx = 8; tx < 110; tx += 14) ctx.fillRect(tx, 0, 5, 110);

    const grad = ctx.createRadialGradient(cx, cy, R * 0.62, cx, cy, R);
    grad.addColorStop(0, '#121316');
    grad.addColorStop(0.45, '#1a1b1f');
    grad.addColorStop(0.82, '#17181c');
    grad.addColorStop(1, '#141518');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    const drawArcText = (text: string, radius: number, centerAngle: number, stepRad: number, color: string, sizePx: number) => {
      ctx.save();
      ctx.fillStyle = color;
      ctx.font = `900 ${sizePx}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const start = centerAngle - ((text.length - 1) * stepRad) / 2;
      for (let i = 0; i < text.length; i++) {
        const a = start + i * stepRad;
        ctx.save();
        ctx.translate(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
        ctx.rotate(a + Math.PI / 2);
        ctx.fillText(text[i], 0, 0);
        ctx.restore();
      }
      ctx.restore();
    };

    const ringR = R * 0.785;
    ctx.strokeStyle = PIRELLI_RED;
    ctx.lineWidth = 17;
    ctx.lineCap = 'butt';
    const gaps: [number, number][] = [
      [-Math.PI / 2 - 0.36, -Math.PI / 2 + 0.36],
      [Math.PI / 2 - 0.36, Math.PI / 2 + 0.36],
      [-0.30, 0.30],
      [Math.PI - 0.30, Math.PI + 0.30],
    ];
    const arcs: [number, number][] = [
      [gaps[0][1], gaps[2][0]],
      [gaps[2][1], gaps[1][0]],
      [gaps[1][1], gaps[3][0]],
      [gaps[3][1], gaps[0][0] + Math.PI * 2],
    ];
    for (const [a0, a1] of arcs) {
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, a0, a1);
      ctx.stroke();
    }
    ctx.strokeStyle = '#ff3838';
    ctx.lineWidth = 3;
    for (const [a0, a1] of arcs) {
      ctx.beginPath();
      ctx.arc(cx, cy, ringR + 10, a0, a1);
      ctx.stroke();
    }
    drawArcText('PIRELLI', ringR, -Math.PI / 2, 0.088, PIRELLI_RED, 34);
    drawArcText('PIRELLI', ringR, Math.PI / 2, 0.088, PIRELLI_RED, 34);
    drawArcText('P ZERO', ringR, 0, 0.082, '#f2f4f8', 30);
    drawArcText('P ZERO', ringR, Math.PI, 0.082, '#f2f4f8', 30);
  }, 16);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function createPirelliRoughnessMap(): THREE.Texture {
  const tex = safeCanvasTexture(512, 512, 0xeeeeee, (ctx) => {
    const cx = 256;
    const cy = 256;
    const R = 225;
    ctx.fillStyle = 'rgb(240,240,240)';
    ctx.fillRect(0, 0, 512, 512);
    const grad = ctx.createRadialGradient(cx, cy, R * 0.60, cx, cy, R);
    grad.addColorStop(0, 'rgb(230,230,230)');
    grad.addColorStop(0.65, 'rgb(228,228,228)');
    grad.addColorStop(1, 'rgb(238,238,238)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgb(198,198,198)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.785, 0, Math.PI * 2);
    ctx.stroke();
  }, 8, true);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function createPirelliNormalMap(): THREE.Texture {
  return safeNormalFromCanvas(512, 512, (ctx) => {
    const cx = 256;
    const cy = 256;
    const R = 225;
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 512, 512);
    ctx.fillStyle = '#8e8e8e';
    ctx.fillRect(26, 0, 3, 72);
    ctx.fillStyle = '#767676';
    for (let tx = 4; tx < 64; tx += 7) ctx.fillRect(tx, 0, 2, 72);

    const grad = ctx.createRadialGradient(cx, cy, R * 0.56, cx, cy, R);
    grad.addColorStop(0.0, '#626262');
    grad.addColorStop(0.22, '#7c7c7c');
    grad.addColorStop(0.62, '#8c8c8c');
    grad.addColorStop(0.88, '#9e9e9e');
    grad.addColorStop(0.96, '#7a7a7a');
    grad.addColorStop(1.0, '#646464');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#a8a8a8';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.90, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#6a6a6a';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.855, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#9e9e9e';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.70, 0, Math.PI * 2);
    ctx.stroke();

    const ringR = R * 0.785;
    const gaps: [number, number][] = [
      [-Math.PI / 2 - 0.36, -Math.PI / 2 + 0.36],
      [Math.PI / 2 - 0.36, Math.PI / 2 + 0.36],
      [-0.30, 0.30],
      [Math.PI - 0.30, Math.PI + 0.30],
    ];
    const arcs: [number, number][] = [
      [gaps[0][1], gaps[2][0]],
      [gaps[2][1], gaps[1][0]],
      [gaps[1][1], gaps[3][0]],
      [gaps[3][1], gaps[0][0] + Math.PI * 2],
    ];
    ctx.strokeStyle = '#a6a6a6';
    ctx.lineWidth = 8.5;
    ctx.lineCap = 'butt';
    for (const [a0, a1] of arcs) {
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, a0, a1);
      ctx.stroke();
    }
  }, 2.4, false);
}

// ---------------------------------------------------------------------------
// Indexed-Safe Geometry Builders & Distortion-Free Atlas UV Projection
// ---------------------------------------------------------------------------

function ensureIndexed(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geo.index) {
    const count = geo.attributes.position.count;
    const idx = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
    for (let i = 0; i < count; i++) idx[i] = i;
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  if (!geo.attributes.normal) geo.computeVertexNormals();
  return geo;
}

function stampSwatchUV(geo: THREE.BufferGeometry, swatch: readonly [number, number, number, number]): THREE.BufferGeometry {
  ensureIndexed(geo);
  const count = geo.attributes.position.count;
  const uvs = new Float32Array(count * 2);
  const u = (swatch[0] + swatch[2]) * 0.5;
  const v = (swatch[1] + swatch[3]) * 0.5;
  for (let i = 0; i < count; i++) {
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geo;
}

function stampCarbonUV(geo: THREE.BufferGeometry, scale = 1.6): THREE.BufferGeometry {
  ensureIndexed(geo);
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(nor.getX(i));
    const ay = Math.abs(nor.getY(i));
    const az = Math.abs(nor.getZ(i));
    if (ay >= ax && ay >= az) {
      uvs[i * 2] = x * scale;
      uvs[i * 2 + 1] = z * scale;
    } else if (ax >= az) {
      uvs[i * 2] = z * scale;
      uvs[i * 2 + 1] = y * scale;
    } else {
      uvs[i * 2] = x * scale;
      uvs[i * 2 + 1] = y * scale;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geo;
}

function projectAtlasUVs(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  ensureIndexed(geo);
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const idx = geo.index!;

  const outPos: number[] = [];
  const outNor: number[] = [];
  const outUv: number[] = [];
  const outIdx: number[] = [];
  const remap = new Map<number, number>();

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const fn = new THREE.Vector3();

  const primU = (SWATCH.primary[0] + SWATCH.primary[2]) * 0.5;
  const primV = (SWATCH.primary[1] + SWATCH.primary[3]) * 0.5;

  const uvForZone = (zone: number, x: number, y: number, z: number): [number, number] => {
    if (zone === 0) return [pxToU(topPx(z)), pyToV(topPy(x))];
    if (zone === 1) return [pxToU(leftPx(z)), pyToV(leftPy(y))];
    if (zone === 2) return [pxToU(rightPx(z)), pyToV(rightPy(y))];
    return [primU, primV];
  };

  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t);
    const b = idx.getX(t + 1);
    const c = idx.getX(t + 2);
    v0.fromBufferAttribute(pos, a);
    v1.fromBufferAttribute(pos, b);
    v2.fromBufferAttribute(pos, c);
    e1.subVectors(v1, v0);
    e2.subVectors(v2, v0);
    fn.crossVectors(e1, e2);
    const lenSq = fn.lengthSq();
    let zone = 3;
    if (lenSq > 1e-14) {
      fn.divideScalar(Math.sqrt(lenSq));
      if (fn.y > 0.68) zone = 0;
      else if (fn.y < -0.58) zone = 3;
      else if (Math.abs(fn.x) >= Math.abs(fn.z) * 0.35) zone = fn.x >= 0 ? 1 : 2;
      else {
        const cz = (v0.z + v1.z + v2.z) / 3;
        zone = cz > 2.15 ? 0 : 3;
      }
    }

    for (const orig of [a, b, c]) {
      const key = orig * 4 + zone;
      let next = remap.get(key);
      if (next === undefined) {
        next = outPos.length / 3;
        remap.set(key, next);
        const px = pos.getX(orig);
        const py = pos.getY(orig);
        const pz = pos.getZ(orig);
        outPos.push(px, py, pz);
        outNor.push(nor.getX(orig), nor.getY(orig), nor.getZ(orig));
        const [u, v] = uvForZone(zone, px, py, pz);
        outUv.push(u, v);
      }
      outIdx.push(next);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(outNor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  out.setIndex(outIdx);
  return out;
}

function baked(
  geo: THREE.BufferGeometry,
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  ensureIndexed(geo);
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')),
    new THREE.Vector3(1, 1, 1),
  );
  geo.applyMatrix4(m);
  return geo;
}

function aeroRod(from: [number, number, number], to: [number, number, number], height = 0.015, chord = 0.036): THREE.BufferGeometry {
  const p0 = new THREE.Vector3(...from);
  const p1 = new THREE.Vector3(...to);
  const dir = p1.clone().sub(p0);
  const len = dir.length();
  if (len < 1e-4) return ensureIndexed(new THREE.BoxGeometry(0.01, 0.01, 0.01));
  const geo = ensureIndexed(new THREE.CylinderGeometry(0.5, 0.5, len, 10, 1));
  geo.scale(chord, 1, height);
  const mid = p0.clone().add(p1).multiplyScalar(0.5);
  const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.divideScalar(len));
  const m = new THREE.Matrix4().compose(mid, quat, new THREE.Vector3(1, 1, 1));
  geo.applyMatrix4(m);
  return geo;
}

interface AirfoilSpanSample {
  x: number;
  y: number;
  zLead: number;
  chord: number;
  pitchRad: number;
  thickness: number;
  camber: number;
}

function buildSweptAirfoil(
  samples: AirfoilSpanSample[],
  uvRect: readonly [number, number, number, number] = [0, 0, 1, 1],
): THREE.BufferGeometry {
  const halfSteps = 8;
  const upperPts: [number, number][] = [];
  const lowerPts: [number, number][] = [];
  for (let k = 0; k <= halfSteps; k++) {
    const t = k / halfSteps;
    const thick = Math.sin(Math.pow(t, 0.65) * Math.PI) * (1 - 0.35 * t);
    const camb = Math.sin(t * Math.PI);
    upperPts.push([t, thick * 0.55 + camb]);
    lowerPts.push([t, -thick * 0.45 + camb * 0.85]);
  }
  const profPts: { t: number; yNorm: number; isUpper: boolean }[] = [
    ...upperPts.map(([t, yNorm]) => ({ t, yNorm, isUpper: true })),
    ...[...lowerPts].reverse().map(([t, yNorm]) => ({ t, yNorm, isUpper: false })),
  ];

  const ringCount = profPts.length;
  const spanCount = samples.length;
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const [u0, v0, u1, v1] = uvRect;

  for (let i = 0; i < spanCount; i++) {
    const s = samples[i];
    const uFrac = spanCount > 1 ? i / (spanCount - 1) : 0.5;
    const cosP = Math.cos(s.pitchRad);
    const sinP = Math.sin(s.pitchRad);
    for (let j = 0; j < ringCount; j++) {
      const { t, yNorm, isUpper } = profPts[j];
      const dzLocal = -t * s.chord;
      const dyLocal = yNorm * s.thickness + Math.sin(t * Math.PI) * s.camber;
      const z = s.zLead + dzLocal * cosP - dyLocal * sinP;
      const y = s.y - dzLocal * sinP + dyLocal * cosP;
      pos.push(s.x, y, z);
      const u = u0 + (u1 - u0) * (isUpper ? uFrac : 1 - uFrac);
      const v = v0 + (v1 - v0) * t;
      uvs.push(u, v);
    }
  }

  for (let i = 0; i < spanCount - 1; i++) {
    for (let j = 0; j < halfSteps; j++) {
      const a = i * ringCount + j;
      const b = (i + 1) * ringCount + j;
      const c = i * ringCount + j + 1;
      const d = (i + 1) * ringCount + j + 1;
      idx.push(a, b, c, b, d, c);
    }
    const loStart = halfSteps + 1;
    for (let j = loStart; j < ringCount - 1; j++) {
      const a = i * ringCount + j;
      const b = (i + 1) * ringCount + j;
      const c = i * ringCount + j + 1;
      const d = (i + 1) * ringCount + j + 1;
      idx.push(a, b, c, b, d, c);
    }
  }

  for (const [spanIdx, flip] of [[0, true], [spanCount - 1, false]] as const) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    const base = spanIdx * ringCount;
    for (let j = 0; j < ringCount; j++) {
      cx += pos[(base + j) * 3];
      cy += pos[(base + j) * 3 + 1];
      cz += pos[(base + j) * 3 + 2];
    }
    const centerId = pos.length / 3;
    pos.push(cx / ringCount, cy / ringCount, cz / ringCount);
    uvs.push((u0 + u1) * 0.5, (v0 + v1) * 0.5);
    for (let j = 0; j < ringCount; j++) {
      const a = base + j;
      const b = base + ((j + 1) % ringCount);
      if (flip) idx.push(centerId, b, a);
      else idx.push(centerId, a, b);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function buildSidepodLoft(
  zs: number[],
  sectionAt: (z: number) => Point[],
  side: 1 | -1,
): THREE.BufferGeometry {
  const ringPts = sectionAt(zs[0]).length;
  const pos: number[] = [];
  const idx: number[] = [];

  for (const z of zs) {
    const ring = sectionAt(z);
    for (let j = 0; j < ringPts; j++) {
      pos.push(ring[j][0] * side, ring[j][1], z);
    }
  }

  for (let i = 0; i < zs.length - 1; i++) {
    for (let j = 0; j < ringPts; j++) {
      const jn = (j + 1) % ringPts;
      const a = i * ringPts + j;
      const b = (i + 1) * ringPts + j;
      const c = i * ringPts + jn;
      const d = (i + 1) * ringPts + jn;
      if (side > 0) idx.push(a, b, c, b, d, c);
      else idx.push(a, c, b, b, c, d);
    }
  }

  for (const [ringIdx, isFront] of [[0, false], [zs.length - 1, true]] as const) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    const base = ringIdx * ringPts;
    for (let j = 0; j < ringPts; j++) {
      cx += pos[(base + j) * 3];
      cy += pos[(base + j) * 3 + 1];
      cz += pos[(base + j) * 3 + 2];
    }
    const centerId = pos.length / 3;
    pos.push(cx / ringPts, cy / ringPts, cz / ringPts);
    const flip = (side > 0) !== isFront;
    for (let j = 0; j < ringPts; j++) {
      const a = base + j;
      const b = base + ((j + 1) % ringPts);
      if (flip) idx.push(centerId, a, b);
      else idx.push(centerId, b, a);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function buildPirelliTyreGeometry(r: number, rim: number, width: number): THREE.BufferGeometry {
  const h = width * 0.5;
  const profile: Point[] = [
    [rim, -h * 0.90],
    [rim + (r - rim) * 0.28, -h * 1.00],
    [r * 0.935, -h * 0.99],
    [r * 0.985, -h * 0.91],
    [r, -h * 0.80],
    [r, 0],
    [r, h * 0.80],
    [r * 0.985, h * 0.91],
    [r * 0.935, h * 0.99],
    [rim + (r - rim) * 0.28, h * 1.00],
    [rim, h * 0.90],
  ];
  const raw = ensureIndexed(
    new THREE.LatheGeometry(profile.map(([px, py]) => new THREE.Vector2(px, py)), 56).rotateZ(-Math.PI / 2),
  );
  const pos = raw.attributes.position;
  const nor = raw.attributes.normal;
  const srcIdx = raw.index!;

  const outPos: number[] = [];
  const outNor: number[] = [];
  const outUv: number[] = [];
  const outIdx: number[] = [];
  const remap = new Map<number, number>();
  const sideScale = 450 / 1024;

  for (let t = 0; t < srcIdx.count; t += 3) {
    const a = srcIdx.getX(t);
    const b = srcIdx.getX(t + 1);
    const c = srcIdx.getX(t + 2);
    const avgAbsX = (Math.abs(pos.getX(a)) + Math.abs(pos.getX(b)) + Math.abs(pos.getX(c))) / 3;
    const avgR = (
      Math.hypot(pos.getY(a), pos.getZ(a)) +
      Math.hypot(pos.getY(b), pos.getZ(b)) +
      Math.hypot(pos.getY(c), pos.getZ(c))
    ) / 3;
    const isSidewall = avgAbsX > h * 0.85 && avgR < r * 0.992 ? 1 : 0;

    for (const orig of [a, b, c]) {
      const key = orig * 2 + isSidewall;
      let next = remap.get(key);
      if (next === undefined) {
        next = outPos.length / 3;
        remap.set(key, next);
        const px = pos.getX(orig);
        const py = pos.getY(orig);
        const pz = pos.getZ(orig);
        outPos.push(px, py, pz);
        outNor.push(nor.getX(orig), nor.getY(orig), nor.getZ(orig));
        if (isSidewall) {
          const sign = px >= 0 ? 1 : -1;
          outUv.push(0.5 + (pz / r) * sideScale * sign, 0.5 + (py / r) * sideScale);
        } else {
          outUv.push(0.03, 0.03);
        }
      }
      outIdx.push(next);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(outNor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  out.setIndex(outIdx);
  return out;
}

// ---------------------------------------------------------------------------
// Per-Team 3D Sidepod & Engine Cover Silhouette Curves
// ---------------------------------------------------------------------------

interface TeamAeroGeometry {
  readonly spOuterW: (z: number) => number;
  readonly spTopY: (z: number) => number;
  readonly spUndercutX: (z: number) => number;
  readonly sidepodSection: (z: number, monoHalfW: (z: number) => number) => Point[];
  readonly airboxHalfW: number;
  readonly airboxPeakY: number;
  readonly engineCannonBulge: number;
  readonly noseTipY: number;
  readonly twinRearPylon: boolean;
}

function makeTeamAeroGeometry(carId: RivalF1Id): TeamAeroGeometry {
  if (carId === 'w14') {
    // Mercedes-AMG W14 Monaco/Spa B-spec: stepped shoulder-channel sidepods + broad oval airbox + parallel cannons
    const spOuterW = curve([
      [-1.58, 0.25], [-1.28, 0.40], [-0.90, 0.60], [-0.45, 0.74],
      [0.08, 0.785], [0.38, 0.775], [0.54, 0.720], [0.58, 0.665],
    ]);
    const spTopY = curve([
      [-1.58, 0.245], [-1.22, 0.335], [-0.82, 0.445], [-0.36, 0.540],
      [0.12, 0.608], [0.42, 0.618], [0.54, 0.602], [0.58, 0.582],
    ]);
    const spUndercutX = curve([
      [-1.58, 0.22], [-1.12, 0.34], [-0.62, 0.45], [-0.08, 0.48], [0.34, 0.46], [0.58, 0.47],
    ]);
    return {
      spOuterW,
      spTopY,
      spUndercutX,
      airboxHalfW: 0.156,
      airboxPeakY: 0.954,
      engineCannonBulge: 0.056,
      noseTipY: 0.218,
      twinRearPylon: false,
      sidepodSection: (z, monoHalfW) => {
        const ow = spOuterW(z);
        const ty = spTopY(z);
        const uc = Math.min(ow * 0.88, spUndercutX(z));
        const rootX = Math.max(0.14, Math.min(0.27, monoHalfW(z) * 0.78));
        const botY = 0.095 + 0.03 * smoothstep(-1.1, -1.58, z);
        const spanY = Math.max(0.08, ty - botY);
        const channel = 0.052 * smoothstep(-1.35, -0.35, z) * (1 - smoothstep(0.22, 0.54, z));
        const lipY = botY + spanY * (0.52 + 0.14 * smoothstep(-0.2, 0.45, z));
        // Stepped inboard gully channel -> tall flat W14 B-spec outer shoulder ridge!
        return [
          [rootX, ty - 0.015],
          [rootX + (ow - rootX) * 0.34, ty - channel],
          [rootX + (ow - rootX) * 0.62, ty - channel * 0.68],
          [rootX + (ow - rootX) * 0.86, ty + 0.024], // High stepped outer shoulder wall
          [ow, ty - 0.012],
          [ow * 0.985, lipY],
          [uc + (ow - uc) * 0.48, lipY - spanY * 0.15],
          [uc, botY + spanY * 0.14],
          [rootX + (uc - rootX) * 0.45, botY],
          [rootX, botY + 0.015],
        ];
      },
    };
  }

  if (carId === 'sf23') {
    // Scuderia Ferrari SF-23: voluptuous wide sculpted recessed "bathtub" top-deck sidepods + narrow triangular V airbox!
    const spOuterW = curve([
      [-1.58, 0.27], [-1.25, 0.42], [-0.88, 0.64], [-0.42, 0.77],
      [0.08, 0.812], [0.40, 0.798], [0.54, 0.752], [0.58, 0.700],
    ]);
    const spTopY = curve([
      [-1.58, 0.255], [-1.20, 0.365], [-0.80, 0.485], [-0.32, 0.568],
      [0.14, 0.614], [0.44, 0.618], [0.54, 0.602], [0.58, 0.585],
    ]);
    const spUndercutX = curve([
      [-1.58, 0.22], [-1.10, 0.36], [-0.58, 0.49], [-0.04, 0.52], [0.36, 0.50], [0.58, 0.50],
    ]);
    return {
      spOuterW,
      spTopY,
      spUndercutX,
      airboxHalfW: 0.118,
      airboxPeakY: 0.972,
      engineCannonBulge: 0.018,
      noseTipY: 0.205,
      twinRearPylon: true,
      sidepodSection: (z, monoHalfW) => {
        const ow = spOuterW(z);
        const ty = spTopY(z);
        const uc = Math.min(ow * 0.90, spUndercutX(z));
        const rootX = Math.max(0.14, Math.min(0.27, monoHalfW(z) * 0.78));
        const botY = 0.095 + 0.028 * smoothstep(-1.1, -1.58, z);
        const spanY = Math.max(0.08, ty - botY);
        // Deep sculpted Ferrari "bathtub" concave bowl on top deck!
        const bathtub = 0.072 * smoothstep(-1.12, -0.35, z) * (1 - smoothstep(0.18, 0.52, z));
        const lipY = botY + spanY * (0.48 + 0.12 * smoothstep(-0.2, 0.45, z));
        return [
          [rootX, ty - 0.008],
          [rootX + (ow - rootX) * 0.30, ty - bathtub * 0.88],
          [rootX + (ow - rootX) * 0.56, ty - bathtub], // Deepest recessed bathtub basin floor
          [rootX + (ow - rootX) * 0.84, ty + 0.022], // High sculpted Rosso Corsa outer rim lip
          [ow, ty - 0.018],
          [ow * 0.992, lipY],
          [uc + (ow - uc) * 0.55, botY + spanY * 0.30],
          [uc, botY + spanY * 0.12],
          [rootX + (uc - rootX) * 0.45, botY],
          [rootX, botY + 0.015],
        ];
      },
    };
  }

  if (carId === 'mcl60') {
    // McLaren MCL60 Austria/Spa Upgrade Spec: aggressive high-lip downwash undercut sidepods!
    const spOuterW = curve([
      [-1.58, 0.23], [-1.30, 0.34], [-0.95, 0.53], [-0.48, 0.71],
      [0.08, 0.790], [0.38, 0.785], [0.54, 0.742], [0.58, 0.695],
    ]);
    const spTopY = curve([
      [-1.58, 0.222], [-1.24, 0.292], [-0.84, 0.392], [-0.38, 0.498],
      [0.10, 0.588], [0.44, 0.614], [0.54, 0.608], [0.58, 0.592],
    ]);
    const spUndercutX = curve([
      [-1.58, 0.19], [-1.14, 0.27], [-0.62, 0.35], [-0.08, 0.355], [0.34, 0.350], [0.58, 0.385],
    ]);
    return {
      spOuterW,
      spTopY,
      spUndercutX,
      airboxHalfW: 0.136,
      airboxPeakY: 0.958,
      engineCannonBulge: 0.036,
      noseTipY: 0.210,
      twinRearPylon: false,
      sidepodSection: (z, monoHalfW) => {
        const ow = spOuterW(z);
        const ty = spTopY(z);
        const uc = Math.min(ow * 0.84, spUndercutX(z));
        const rootX = Math.max(0.14, Math.min(0.27, monoHalfW(z) * 0.78));
        const botY = 0.095 + 0.03 * smoothstep(-1.1, -1.58, z);
        const spanY = Math.max(0.08, ty - botY);
        const frontLift = smoothstep(-0.22, 0.48, z);
        const lipY = botY + spanY * (0.64 + 0.17 * frontLift);
        const rampDip = 0.034 * smoothstep(-1.25, 0.10, z) * (1 - smoothstep(0.32, 0.56, z));
        return [
          [rootX, ty - 0.018],
          [rootX + (ow - rootX) * 0.46, ty - rampDip],
          [rootX + (ow - rootX) * 0.88, ty + 0.016], // Crisp square-cut papaya upper shoulder
          [ow, ty - 0.022],
          [ow * 0.985, lipY], // High Austria-spec undercut crease
          [uc + (ow - uc) * 0.42, lipY - spanY * 0.18], // Cavernous concave lower undercut
          [uc + (ow - uc) * 0.12, botY + spanY * 0.28],
          [uc, botY + spanY * 0.09],
          [rootX + (uc - rootX) * 0.45, botY],
          [rootX, botY + 0.015],
        ];
      },
    };
  }

  // Aston Martin AMR23: dramatic deep double-walled "waterslide" gully canyon sidepods + tall outer canyon rim!
  const spOuterW = curve([
    [-1.58, 0.26], [-1.26, 0.40], [-0.90, 0.59], [-0.45, 0.75],
    [0.08, 0.802], [0.40, 0.794], [0.54, 0.745], [0.58, 0.692],
  ]);
  const spTopY = curve([
    [-1.58, 0.240], [-1.22, 0.320], [-0.82, 0.435], [-0.36, 0.535],
    [0.10, 0.602], [0.44, 0.620], [0.54, 0.610], [0.58, 0.590],
  ]);
  const spUndercutX = curve([
    [-1.58, 0.20], [-1.14, 0.30], [-0.64, 0.39], [-0.10, 0.40], [0.34, 0.39], [0.58, 0.42],
  ]);
  return {
    spOuterW,
    spTopY,
    spUndercutX,
    airboxHalfW: 0.144,
    airboxPeakY: 0.962,
    engineCannonBulge: 0.052,
    noseTipY: 0.214,
    twinRearPylon: false,
    sidepodSection: (z, monoHalfW) => {
      const ow = spOuterW(z);
      const ty = spTopY(z);
      const uc = Math.min(ow * 0.86, spUndercutX(z));
      const rootX = Math.max(0.14, Math.min(0.27, monoHalfW(z) * 0.78));
      const botY = 0.095 + 0.03 * smoothstep(-1.1, -1.58, z);
      const spanY = Math.max(0.08, ty - botY);
      // Iconic Dan Fallows deep double-walled "waterslide" canyon plunging cleanly toward the diffuser!
      const canyon = 0.092 * smoothstep(-1.42, -0.30, z) * (1 - smoothstep(0.20, 0.54, z));
      const rimWall = 0.044 * smoothstep(-1.25, -0.25, z) * (1 - smoothstep(0.32, 0.56, z));
      const lipY = botY + spanY * (0.56 + 0.16 * smoothstep(-0.22, 0.46, z));
      return [
        [rootX, ty - 0.012],
        [rootX + (ow - rootX) * 0.36, ty - canyon], // Deep waterslide canyon floor!
        [rootX + (ow - rootX) * 0.64, ty - canyon * 0.82],
        [rootX + (ow - rootX) * 0.86, ty + rimWall], // Dramatic tall double-walled outer canyon rim!
        [ow, ty + rimWall * 0.48],
        [ow * 0.985, lipY],
        [uc + (ow - uc) * 0.48, lipY - spanY * 0.17],
        [uc, botY + spanY * 0.12],
        [rootX + (uc - rootX) * 0.45, botY],
        [rootX, botY + 0.015],
      ];
    },
  };
}

// ---------------------------------------------------------------------------
// Complete 2023 Formula 1 Top-5 Cars Exterior Factory
// ---------------------------------------------------------------------------

export function buildF12023Exterior(carId: F1CarId, params: Rb19ExteriorParams): Rb19ExteriorResult {
  if (carId === 'rb19') return buildRb19Exterior(params);

  const { car, shell, windows, brakeLights } = params;
  const { spec } = car;
  const vis = TEAM_VISUALS[carId];
  const aero = makeTeamAeroGeometry(carId);

  const frontZ = spec.front.z;
  const rearZ = spec.rear.z;
  const frontAxleY = spec.front.tire.radius;
  const rearAxleY = spec.rear.tire.radius;
  const frontInX = Math.max(0.50, spec.front.halfTrack - spec.front.tire.width * 0.5 - 0.012);
  const rearInX = Math.max(0.46, spec.rear.halfTrack - spec.rear.tire.width * 0.5 - 0.012);

  // --- Shared PBR Material Suite (`pbrTextures.ts` + `enhanceCarPaint` + `mirrorStreet`) ---
  const liveryMap = createTeamLiveryAtlas(carId);
  const liveryRoughnessMap = createTeamRoughnessMap(carId);
  const paintFlakeNormal = cloneTiledTexture(microFlakeNormal(), 22, 22);
  const carbonPbr = carbonTwillPbr(2, 2);
  const tiPbr = brushedMetalPbr('titanium');
  const grilleBase = meshGrillePbr();
  const radiatorMap = cloneTiledTexture(grilleBase.map, 3, 2);
  const radiatorNormal = cloneTiledTexture(grilleBase.normalMap, 3, 2);
  const radiatorRough = cloneTiledTexture(grilleBase.roughnessMap, 3, 2);
  const wingDecalMap = createTeamWingDecalTexture(carId);
  const helmetMap = createTeamHelmetTexture(carId);

  const paint = mirrorStreet(
    enhanceCarPaint(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: liveryMap,
        roughnessMap: liveryRoughnessMap,
        side: THREE.DoubleSide,
      }),
      {
        metalness: vis.paintMetalness,
        roughness: 1.0,
        clearcoatRoughness: vis.paintClearcoatRoughness,
        envMapIntensity: carId === 'amr23' ? 1.85 : 1.50,
        flopStrength: vis.paintFlopStrength,
      },
    ),
  );
  paint.clearcoat = vis.paintClearcoat;
  paint.clearcoatNormalMap = paintFlakeNormal;
  paint.clearcoatNormalScale = new THREE.Vector2(carId === 'amr23' ? 0.06 : 0.04, carId === 'amr23' ? 0.06 : 0.04);

  const carbon = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: carbonPbr.map,
      normalMap: carbonPbr.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: carbonPbr.roughnessMap,
      metalness: 0.20,
      roughness: 1.0,
      clearcoat: 0.44,
      clearcoatRoughness: 0.18,
      sheen: 0.28,
      sheenRoughness: 0.40,
      sheenColor: new THREE.Color(0x3b465c),
      envMapIntensity: 1.56,
      side: THREE.DoubleSide,
    }),
  );

  const wingDecalMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: wingDecalMap,
      metalness: vis.paintMetalness * 0.75,
      roughness: 0.34,
      clearcoat: Math.min(0.65, vis.paintClearcoat + 0.04),
      clearcoatRoughness: 0.22,
      clearcoatNormalMap: paintFlakeNormal,
      clearcoatNormalScale: new THREE.Vector2(0.03, 0.03),
      envMapIntensity: 1.46,
      side: THREE.DoubleSide,
    }),
  );

  const darkCarbon = new THREE.MeshStandardMaterial({
    color: 0x0f1115,
    roughness: 0.88,
    metalness: 0.04,
    envMapIntensity: 0.36,
    side: THREE.DoubleSide,
  });

  const titanium = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0xd8d5ce,
      map: tiPbr.map,
      normalMap: tiPbr.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: tiPbr.roughnessMap,
      metalness: 0.94,
      roughness: 1.0,
      envMapIntensity: 1.72,
    }),
  );

  const radiatorCoreMat = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0xd6dce6,
      map: radiatorMap,
      normalMap: radiatorNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: radiatorRough,
      metalness: 0.72,
      roughness: 1.0,
      envMapIntensity: 1.25,
      side: THREE.DoubleSide,
    }),
  );

  const tCamBarMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: vis.tCamHex,
      emissive: vis.tCamEmissiveHex,
      emissiveIntensity: vis.tCamEmissiveHex ? 0.45 : 0,
      metalness: 0.12,
      roughness: 0.24,
      clearcoat: 0.65,
      clearcoatRoughness: 0.14,
      envMapIntensity: 1.38,
    }),
  );

  const exhaustMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0x645b68,
      normalMap: tiPbr.normalMap,
      normalScale: new THREE.Vector2(0.35, 0.35),
      roughnessMap: tiPbr.roughnessMap,
      metalness: 0.94,
      roughness: 0.92,
      iridescence: 0.45,
      iridescenceIOR: 1.6,
      iridescenceThicknessMinimum: 240,
      iridescenceThicknessMaximum: 480,
      envMapIntensity: 1.65,
    }),
  );

  const helmetMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: helmetMap,
      metalness: 0.16,
      roughness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.82,
    }),
  );

  const visorMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: vis.visorHex,
      metalness: 0.95,
      roughness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      iridescence: 1.0,
      iridescenceIOR: 1.52,
      iridescenceThicknessMinimum: 200,
      iridescenceThicknessMaximum: 460,
      envMapIntensity: 2.35,
    }),
  );

  const rainLensCover = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0x5c0508,
      roughness: 0.05,
      metalness: 0.04,
      ior: 1.52,
      reflectivity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.95,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    }),
  );

  const rainLightMain = brakeLights[0] ?? new THREE.MeshStandardMaterial({
    color: 0x900808,
    emissive: 0xff1208,
    emissiveIntensity: 0.8,
    roughness: 0.2,
  });
  const rainLightSide = brakeLights[1] ?? rainLightMain;
  const deflectorMat = windows[0] ?? visorMat;

  const add = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x = 0,
    y = 0,
    z = 0,
    opts?: { panel?: number | 'skin' | ((x: number) => number); cabin?: boolean; castShadow?: boolean },
  ): THREE.Mesh | null => {
    ensureIndexed(geo);
    if (!geo.attributes.position || geo.attributes.position.count === 0 || !geo.index || geo.index.count === 0) {
      return null;
    }
    const stdMat = mat as THREE.MeshStandardMaterial;
    if ((stdMat.map || stdMat.normalMap || stdMat.roughnessMap) && !geo.attributes.uv) {
      if (mat === paint) stampSwatchUV(geo, SWATCH.primary);
      else if (mat === carbon) stampCarbonUV(geo);
      else if (mat === titanium || mat === radiatorCoreMat || mat === exhaustMat) stampCarbonUV(geo, 3.0);
      else stampSwatchUV(geo, [0.1, 0.1, 0.2, 0.2]);
    }
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = opts?.castShadow ?? true;
    if (opts?.panel !== undefined) m.userData.panel = opts.panel;
    if (opts?.cabin !== undefined) m.userData.cabin = opts.cabin;
    shell.add(m);
    return m;
  };

  // =========================================================================
  // 1. MONOCOQUE SURVIVAL CELL, PER-TEAM NOSECONE & ENGINE COVER CANNONS
  // =========================================================================
  const zTail = -2.26;
  const zNose = 2.74;

  const spineTop = curve([
    [zTail, 0.425],
    [-2.02, 0.485],
    [-1.72, 0.625],
    [-1.30, 0.775],
    [-0.86, 0.892],
    [-0.48, aero.airboxPeakY - 0.008],
    [-0.35, aero.airboxPeakY],
    [-0.24, 0.650],
    [0.44, 0.628],
    [0.72, 0.618],
    [1.22, 0.578],
    [1.68, 0.518],
    [1.96, 0.468],
    [2.32, 0.355],
    [2.58, 0.266],
    [zNose, aero.noseTipY],
  ]);

  const keelBot = curve([
    [zTail, 0.255],
    [-1.96, 0.165],
    [-1.60, 0.088],
    [0.95, 0.088],
    [1.36, 0.168],
    [1.76, 0.252],
    [1.96, 0.272],
    [2.35, 0.218],
    [2.60, 0.184],
    [zNose, 0.164],
  ]);

  const monoHalfW = curve([
    [zTail, 0.115],
    [-1.92, 0.155],
    [-1.50, 0.245],
    [-1.02, 0.315],
    [-0.55, 0.335],
    [-0.10, 0.330],
    [0.45, 0.312],
    [0.92, 0.265],
    [1.42, 0.215],
    [1.96, 0.162],
    [2.34, 0.120],
    [2.60, 0.088],
    [zNose, carId === 'w14' ? 0.064 : 0.054],
  ]);

  const upperHalfW = curve([
    [zTail, 0.075],
    [-1.90, 0.108],
    [-1.45, 0.175 + aero.engineCannonBulge * 0.4],
    [-0.96, 0.215 + aero.engineCannonBulge * 0.6],
    [-0.52, 0.185 + aero.engineCannonBulge * 0.3],
    [-0.35, aero.airboxHalfW],
    [-0.22, 0.265],
    [0.44, 0.255],
    [0.85, 0.225],
    [1.45, 0.180],
    [1.96, 0.138],
    [2.40, 0.098],
    [zNose, carId === 'w14' ? 0.052 : 0.042],
  ]);

  const fuseZs = [
    ...range(zTail, -0.44, 34),
    ...range(-0.43, -0.22, 12),
    ...range(-0.20, 0.48, 16),
    ...range(0.50, 2.52, 36),
    ...range(2.55, zNose, 8),
  ].filter((z, i, arr) => i === 0 || z - arr[i - 1] > 0.004);

  const fuselageSection = (z: number): Point[] => {
    const bot = keelBot(z);
    const top = spineTop(z);
    const hw = monoHalfW(z);
    const uw = Math.min(hw * 0.96, upperHalfW(z));
    const h = Math.max(0.035, top - bot);

    const cockpitOpen = smoothstep(-0.26, -0.14, z) * (1 - smoothstep(0.36, 0.48, z));
    const cannon = smoothstep(-1.72, -1.25, z) * (1 - smoothstep(-0.55, -0.35, z));
    const tipRound = smoothstep(2.60, zNose, z);
    const wScale = 1 - 0.18 * tipRound;

    const y1 = bot + h * 0.15;
    const y2 = bot + h * 0.36;
    const y3 = bot + h * 0.58;
    const y4 = bot + h * 0.78;
    const y5 = bot + h * 0.92;

    const x0 = hw * 0.72 * wScale;
    const x1 = hw * 0.95 * wScale;
    const x2 = hw * 1.00 * wScale;
    const x3 = (hw * 0.94 + cannon * aero.engineCannonBulge) * wScale;
    const x4 = (uw * 0.96 + cannon * aero.engineCannonBulge * 0.85) * wScale;
    const x5 = uw * 0.74 * wScale;

    if (cockpitOpen > 0.02) {
      const dipY = top - cockpitOpen * 0.29;
      const rimX = Math.max(0.08, x5);
      const innerX = Math.max(0.04, rimX - 0.055 * cockpitOpen);
      return [
        [x0, bot],
        [x1, y1],
        [x2, y2],
        [x3, y3],
        [x4, y4],
        [rimX, top],
        [innerX, top - cockpitOpen * 0.04],
        [innerX * 0.78, dipY + 0.03],
        [innerX * 0.35, dipY + 0.006],
        [0, dipY],
      ];
    }

    return [
      [x0, bot],
      [x1, y1],
      [x2, y2],
      [x3, y3],
      [x4, y4],
      [x5, y5],
      [uw * 0.48 * wScale, top - h * 0.025],
      [uw * 0.24 * wScale, top - h * 0.006],
      [uw * 0.10 * wScale, top - h * 0.001],
      [0, top],
    ];
  };

  const noseBow = (x: number, z: number) => {
    const k = Math.min(1, Math.abs(x) / 0.10);
    return -0.045 * k * k * smoothstep(2.45, zNose, z);
  };

  const rawFuselage = loft(fuseZs, fuselageSection, noseBow);
  const fuselageGeo = projectAtlasUVs(rawFuselage);
  add(fuselageGeo, paint, 0, 0, 0, { panel: 'skin', cabin: false });

  // Internal crash structure (bulkhead, radiators, V6 hybrid PU, gearbox)
  const ahead = fuselageSection(NOSE_OFF - 0.035).map(([x, y]) => new THREE.Vector2(x * 0.985, y));
  const face = new THREE.Shape([...ahead, ...[...ahead].reverse().slice(1).map((p) => new THREE.Vector2(-p.x, p.y))]);
  add(new THREE.ExtrudeGeometry(face, { depth: 0.02, bevelEnabled: false }), darkCarbon, 0, 0, NOSE_OFF - 0.045, { panel: -1, cabin: false });
  const plate = NOSE_OFF - 0.02;
  for (const s of [-1, 1] as const) {
    for (const y of [0.3, 0.41]) add(new THREE.CylinderGeometry(0.011, 0.011, 0.045, 8).rotateX(Math.PI / 2), titanium, s * 0.115, y, plate, { panel: -1, cabin: false });
    add(new THREE.CylinderGeometry(0.02, 0.02, 0.05, 12).rotateX(Math.PI / 2), titanium, s * 0.045, 0.36, plate, { panel: -1, cabin: false });
    add(new THREE.BoxGeometry(0.035, 0.25, 0.66).rotateZ(-s * 0.4), radiatorCoreMat, s * 0.4, 0.37, 0.02, { panel: -1, cabin: false });
    for (const y of [0.2, 0.47]) add(new THREE.CylinderGeometry(0.035, 0.045, 0.26, 10).rotateZ(-s * Math.PI / 2), darkCarbon, s * 0.4, y, 0.43, { panel: -1, cabin: false });
    add(new THREE.BoxGeometry(0.1, 0.13, 0.42).rotateZ(-s * 0.7), titanium, s * 0.135, 0.5, -0.92, { panel: -1, cabin: false });
  }
  add(new THREE.BoxGeometry(0.42, 0.4, 0.05), darkCarbon, 0, 0.45, -0.6, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.24, 0.26, 0.5), darkCarbon, 0, 0.32, -0.92, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.1, 0.13, 0.72, 10).rotateX(Math.PI / 2), darkCarbon, 0, 0.33, -1.55, { panel: -1, cabin: false });

  // Cockpit tub floor & FIA headrest surround
  add(new THREE.BoxGeometry(0.36, 0.14, 0.72), darkCarbon, 0, 0.34, 0.08, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.42, 0.13, 0.18), darkCarbon, 0, 0.625, -0.24, { panel: -1, cabin: true });
  for (const s of [-1, 1]) {
    add(new THREE.BoxGeometry(0.055, 0.11, 0.34), darkCarbon, s * 0.215, 0.615, -0.04, { panel: -1, cabin: true });
  }

  // --- Team-Shaped F1 Airbox Intake Opening & Roll-Hoop Collar ---
  const airboxFaceZ = -0.352;
  const aw = aero.airboxHalfW;
  const ayPeak = aero.airboxPeakY;
  const intakeShape = new THREE.Shape();
  intakeShape.moveTo(0, ayPeak - 0.025);
  intakeShape.quadraticCurveTo(aw * 0.86, ayPeak - 0.042, aw * 0.72, 0.805);
  intakeShape.quadraticCurveTo(0, 0.778, -aw * 0.72, 0.805);
  intakeShape.quadraticCurveTo(-aw * 0.86, ayPeak - 0.042, 0, ayPeak - 0.025);
  add(ensureIndexed(new THREE.ExtrudeGeometry(intakeShape, { depth: 0.08, bevelEnabled: false })), darkCarbon, 0, 0, airboxFaceZ - 0.072, { panel: -1, cabin: false });

  const collarShape = new THREE.Shape();
  collarShape.moveTo(0, ayPeak);
  collarShape.quadraticCurveTo(aw * 1.05, ayPeak - 0.024, aw * 0.89, 0.785);
  collarShape.quadraticCurveTo(0, 0.758, -aw * 0.89, 0.785);
  collarShape.quadraticCurveTo(-aw * 1.05, ayPeak - 0.024, 0, ayPeak);
  const collarHole = new THREE.Path();
  collarHole.moveTo(0, ayPeak - 0.026);
  collarHole.quadraticCurveTo(aw * 0.84, ayPeak - 0.044, aw * 0.70, 0.804);
  collarHole.quadraticCurveTo(0, 0.780, -aw * 0.70, 0.804);
  collarHole.quadraticCurveTo(-aw * 0.84, ayPeak - 0.044, 0, ayPeak - 0.026);
  collarShape.holes.push(collarHole);
  const collarGeo = ensureIndexed(
    new THREE.ExtrudeGeometry(collarShape, { depth: 0.045, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2 }),
  );
  stampSwatchUV(collarGeo, SWATCH[vis.airboxSwatch]);
  add(collarGeo, paint, 0, 0, airboxFaceZ - 0.025, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.016, 0.135, 0.09), darkCarbon, 0, 0.865, airboxFaceZ - 0.025, { panel: -1, cabin: false });

  // Ferrari SF-23 signature twin "viking horn" airbox mini-winglets!
  if (carId === 'sf23') {
    for (const s of [-1, 1] as const) {
      const horn = baked(new THREE.BoxGeometry(0.010, 0.072, 0.056), s * 0.125, 0.878, -0.39, -0.20, 0, -s * 0.16);
      stampSwatchUV(horn, SWATCH.primary);
      add(horn, paint, 0, 0, 0, { panel: -1, cabin: false });
    }
  }

  // --- Dorsal Shark Fin ---
  const finShape = new THREE.Shape();
  finShape.moveTo(-0.46, ayPeak - 0.016);
  finShape.lineTo(-1.82, 0.785);
  finShape.lineTo(-1.90, 0.560);
  finShape.lineTo(-1.55, 0.620);
  finShape.lineTo(-0.46, 0.855);
  finShape.closePath();
  const finGeo = ensureIndexed(
    new THREE.ExtrudeGeometry(finShape, { depth: 0.018, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.003, bevelSegments: 1 }),
  );
  finGeo.rotateY(-Math.PI / 2).translate(0.009, 0, 0);
  add(projectAtlasUVs(finGeo), paint, 0, 0, 0, { panel: PANEL['engine lid'], cabin: false });

  // --- FIA Onboard T-Cam Pod (Team Driver-Accurate Color + Dual Wide-Angle Lenses) ---
  const tCamStalk = baked(new THREE.BoxGeometry(0.022, 0.068, 0.072), 0, ayPeak + 0.018, -0.345, -0.16, 0, 0);
  stampCarbonUV(tCamStalk, 2.4);
  add(tCamStalk, carbon, 0, 0, 0, { panel: -1, cabin: true });
  const tCamBase = baked(new THREE.BoxGeometry(0.044, 0.018, 0.088), 0, ayPeak - 0.006, -0.348);
  stampCarbonUV(tCamBase, 2.6);
  add(tCamBase, carbon, 0, 0, 0, { panel: -1, cabin: true });
  const tCamBar = baked(new THREE.BoxGeometry(0.242, 0.026, 0.056), 0, ayPeak + 0.046, -0.338);
  add(tCamBar, tCamBarMat, 0, 0, 0, { panel: -1, cabin: true });
  // Subtle red/papaya accent stripe on black T-cams (Leclerc #16 / Norris #4)
  if (carId === 'sf23' || carId === 'mcl60') {
    const tStripe = baked(new THREE.BoxGeometry(0.18, 0.008, 0.058), 0, ayPeak + 0.056, -0.338);
    stampSwatchUV(tStripe, SWATCH.primary);
    add(tStripe, paint, 0, 0, 0, { panel: -1, cabin: true });
  }
  const tCamCenter = baked(new THREE.BoxGeometry(0.068, 0.031, 0.062), 0, ayPeak + 0.046, -0.338);
  stampCarbonUV(tCamCenter, 2.8);
  add(tCamCenter, carbon, 0, 0, 0, { panel: -1, cabin: true });
  for (const s of [-1, 1] as const) {
    const podTip = baked(new THREE.BoxGeometry(0.032, 0.029, 0.060), s * 0.106, ayPeak + 0.046, -0.338);
    stampCarbonUV(podTip, 3.0);
    add(podTip, carbon, 0, 0, 0, { panel: -1, cabin: true });
    for (const dir of [-1, 1] as const) {
      const lz = -0.338 + dir * 0.031;
      add(new THREE.TorusGeometry(0.0085, 0.0018, 8, 16), titanium, s * 0.104, ayPeak + 0.046, lz, { panel: -1, cabin: true, castShadow: false });
      add(new THREE.SphereGeometry(0.0078, 12, 8).scale(1, 1, 0.55), visorMat, s * 0.104, ayPeak + 0.046, lz + dir * 0.0015, { panel: -1, cabin: true, castShadow: false });
    }
  }

  // --- Nosecone L-Shaped Pitot-Tube & Kiel-Probe Rake Sensor ---
  const pitotZ = 1.66;
  const pitotBaseY = spineTop(pitotZ);
  const pitotMast = baked(new THREE.BoxGeometry(0.006, 0.072, 0.018), 0, pitotBaseY + 0.034, pitotZ, 0.14, 0, 0);
  stampCarbonUV(pitotMast, 3.5);
  add(pitotMast, carbon, 0, 0, 0, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.009, 0.011, 0.008, 10), titanium, 0, pitotBaseY + 0.002, pitotZ, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.0028, 0.0034, 0.115, 8).rotateX(Math.PI / 2), titanium, 0, pitotBaseY + 0.068, pitotZ + 0.048, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.0018, 0.0018, 0.048, 6).rotateX(Math.PI / 2), titanium, 0, pitotBaseY + 0.052, pitotZ + 0.022, { panel: -1, cabin: false });
  for (const s of [-1, 1] as const) {
    add(new THREE.CylinderGeometry(0.0016, 0.0016, 0.042, 6).rotateX(Math.PI / 2), titanium, s * 0.014, pitotBaseY + 0.064, pitotZ + 0.024, { panel: -1, cabin: false });
    add(new THREE.BoxGeometry(0.028, 0.003, 0.006), titanium, 0, pitotBaseY + 0.064, pitotZ + 0.006, { panel: -1, cabin: false });
  }

  // --- Nosecone Dzus Cam-Locks & Under-Nose Strakes ---
  for (const s of [-1, 1] as const) {
    for (const [dx, dz] of [[0.105, 2.06], [0.052, 2.09], [0.082, 2.24]] as const) {
      const dy = spineTop(dz) - (dx * dx) * 0.85;
      add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.004, 10), titanium, s * dx, dy + 0.001, dz, { panel: PANEL.bonnet, cabin: false, castShadow: false });
    }
    const noseStrake = baked(new THREE.BoxGeometry(0.009, 0.044, 0.30), s * 0.092, 0.172, 2.30, 0.16, -s * 0.06, 0);
    stampCarbonUV(noseStrake, 3.0);
    add(noseStrake, carbon, 0, 0, 0, { panel: PANEL.bonnet, cabin: false });
  }

  // =========================================================================
  // 2. AUTHENTIC PER-TEAM 3D AERODYNAMIC SIDEPODS, INLETS & COOLING LOUVERS
  // =========================================================================
  const spZs = [
    ...range(-1.58, -0.85, 16),
    ...range(-0.82, 0.42, 22),
    ...range(0.45, 0.58, 6),
  ];

  for (const s of [-1, 1] as const) {
    const spPanel = PANEL[s > 0 ? 'left door' : 'right door'];
    const rawPod = buildSidepodLoft(spZs, (z) => aero.sidepodSection(z, monoHalfW), s);
    const podGeo = projectAtlasUVs(rawPod);
    add(podGeo, paint, 0, 0, 0, { panel: spPanel, cabin: false });

    // Per-team radiator mouth geometry & bespoke sidepod aero appendages!
    if (carId === 'w14') {
      // W14 B-spec: tall narrow oval-rectangular inlet + distinctive projecting horizontal SIS winglet ahead of mouth!
      const mouth = add(new THREE.BoxGeometry(0.28, 0.155, 0.045), darkCarbon, s * 0.525, 0.505, 0.564, { panel: spPanel, cabin: false });
      if (mouth) mouth.rotation.y = -s * 0.08;
      add(baked(new THREE.PlaneGeometry(0.26, 0.14), s * 0.525, 0.505, 0.576, -0.22, -s * 0.08, 0), radiatorCoreMat, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
      // Signature W14 horizontal SIS sidepod mid-winglet + Petronas teal trim lip
      const sisWing = baked(new THREE.BoxGeometry(0.32, 0.022, 0.13), s * 0.515, 0.565, 0.635, 0.06, -s * 0.10, -s * 0.04);
      stampCarbonUV(sisWing, 2.4);
      add(sisWing, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      const sisTrim = baked(new THREE.BoxGeometry(0.30, 0.008, 0.024), s * 0.515, 0.574, 0.695, 0.06, -s * 0.10, -s * 0.04);
      stampSwatchUV(sisTrim, SWATCH.accent);
      add(sisTrim, paint, 0, 0, 0, { panel: spPanel, cabin: false });
    } else if (carId === 'sf23') {
      // Ferrari SF-23: wide sculpted horizontal mouth + twin S-duct bypass outlet slots + recessed bathtub top-deck louver trays!
      const mouth = add(new THREE.BoxGeometry(0.38, 0.118, 0.045), darkCarbon, s * 0.555, 0.522, 0.564, { panel: spPanel, cabin: false });
      if (mouth) mouth.rotation.y = -s * 0.08;
      add(baked(new THREE.PlaneGeometry(0.35, 0.104), s * 0.555, 0.522, 0.576, -0.24, -s * 0.08, 0), radiatorCoreMat, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
      // Recessed bathtub top-deck cooling gill louver tray sitting directly inside the SF-23 bathtub bowl!
      const tubTray = baked(new THREE.BoxGeometry(0.145, 0.012, 0.88), s * 0.51, 0.498, -0.32, -0.18, -s * 0.06, s * 0.08);
      add(tubTray, darkCarbon, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
      for (let k = 0; k < 12; k++) {
        const t = k / 11;
        const gz = 0.08 - t * 0.82;
        const gy = 0.542 - t * 0.135;
        const gx = s * (0.535 - t * 0.065);
        const gill = baked(new THREE.BoxGeometry(0.132, 0.008, 0.028), gx, gy, gz, -0.28, -s * 0.06, s * 0.06);
        stampCarbonUV(gill, 3.2);
        add(gill, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      }
      // S-duct bypass outlet fairing beside cockpit shoulder
      const sDuct = baked(new THREE.BoxGeometry(0.055, 0.026, 0.16), s * 0.34, 0.618, 0.24, -0.12, 0, 0);
      add(sDuct, darkCarbon, 0, 0, 0, { panel: spPanel, cabin: false });
    } else if (carId === 'mcl60') {
      // McLaren MCL60 Austria-spec: sharp overhanging upper eyebrow lip + wide letterbox radiator mouth + cerulean accent!
      const upperBrow = baked(new THREE.BoxGeometry(0.42, 0.020, 0.145), s * 0.548, 0.588, 0.605, -0.04, -s * 0.08, -s * 0.03);
      stampCarbonUV(upperBrow);
      add(upperBrow, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      const lowerTray = baked(new THREE.BoxGeometry(0.40, 0.018, 0.115), s * 0.545, 0.464, 0.585, 0.04, -s * 0.08, s * 0.04);
      stampCarbonUV(lowerTray);
      add(lowerTray, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      const mouth = add(new THREE.BoxGeometry(0.38, 0.106, 0.045), darkCarbon, s * 0.545, 0.526, 0.562, { panel: spPanel, cabin: false });
      if (mouth) mouth.rotation.y = -s * 0.08;
      add(baked(new THREE.PlaneGeometry(0.355, 0.094), s * 0.545, 0.526, 0.574, -0.26, -s * 0.08, 0), radiatorCoreMat, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
    } else {
      // Aston Martin AMR23: wide high radiator mouth + neon lime-yellow canyon rim accent + raised central cooling gill spine!
      const trayGeo = baked(new THREE.BoxGeometry(0.41, 0.020, 0.135), s * 0.550, 0.462, 0.592, 0.04, -s * 0.08, s * 0.04);
      stampCarbonUV(trayGeo);
      add(trayGeo, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
      const mouth = add(new THREE.BoxGeometry(0.38, 0.118, 0.045), darkCarbon, s * 0.550, 0.528, 0.564, { panel: spPanel, cabin: false });
      if (mouth) mouth.rotation.y = -s * 0.08;
      add(baked(new THREE.PlaneGeometry(0.355, 0.102), s * 0.550, 0.528, 0.576, -0.26, -s * 0.08, 0), radiatorCoreMat, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
      // Crisp neon lime-yellow waterslide canyon outer lip pinstripe
      const rimStripe = baked(new THREE.BoxGeometry(0.012, 0.014, 1.38), s * 0.72, 0.515, -0.22, -0.18, -s * 0.22, 0);
      stampSwatchUV(rimStripe, SWATCH.accent);
      add(rimStripe, paint, 0, 0, 0, { panel: spPanel, cabin: false });
    }

    // Engine cover shoulder cooling louvers (prominent wide spine gills on AMR23 / W14 / MCL60)
    const louverCount = carId === 'amr23' ? 12 : 10;
    const louverW = carId === 'amr23' ? 0.088 : 0.062;
    const louverBed = baked(new THREE.BoxGeometry(louverW, 0.012, 0.98), s * 0.268, 0.596, -0.90, -0.22, -s * 0.11, s * 0.40);
    add(louverBed, darkCarbon, 0, 0, 0, { panel: PANEL['engine lid'], cabin: false, castShadow: false });
    for (let k = 0; k < louverCount; k++) {
      const t = k / (louverCount - 1);
      const lz = -0.44 - t * 0.90;
      const ly = 0.692 - t * 0.198;
      const lx = s * (0.296 - t * 0.072);
      const gill = baked(new THREE.BoxGeometry(louverW * 0.94, 0.009, 0.032), lx, ly, lz, -0.34, -s * 0.10, s * 0.42);
      stampCarbonUV(gill, 3.2);
      add(gill, carbon, 0, 0, 0, { panel: PANEL['engine lid'], cabin: false });
    }
  }

  // =========================================================================
  // 3. GROUND-EFFECT VENTURI CARBON FLOOR, EDGE WINGS & 6-CHANNEL DIFFUSER
  // =========================================================================
  const floorShape = new THREE.Shape();
  floorShape.moveTo(0, 1.24);
  floorShape.lineTo(0.165, 1.22);
  floorShape.lineTo(0.22, 0.96);
  floorShape.lineTo(0.79, 0.88);
  floorShape.lineTo(0.825, 0.62);
  floorShape.lineTo(0.815, -1.06);
  floorShape.lineTo(0.74, -1.20);
  floorShape.lineTo(0.51, -1.28);
  floorShape.lineTo(0.495, -2.18);
  floorShape.lineTo(-0.495, -2.18);
  floorShape.lineTo(-0.51, -1.28);
  floorShape.lineTo(-0.74, -1.20);
  floorShape.lineTo(-0.815, -1.06);
  floorShape.lineTo(-0.825, 0.62);
  floorShape.lineTo(-0.79, 0.88);
  floorShape.lineTo(-0.22, 0.96);
  floorShape.lineTo(-0.165, 1.22);
  floorShape.closePath();

  const floorGeo = ensureIndexed(
    new THREE.ExtrudeGeometry(floorShape, { depth: 0.024, bevelEnabled: true, bevelSize: 0.005, bevelThickness: 0.004, bevelSegments: 1 }),
  );
  floorGeo.rotateX(Math.PI / 2).translate(0, 0.094, 0);
  stampCarbonUV(floorGeo, 1.2);
  add(floorGeo, carbon, 0, 0, 0, { panel: 'skin', cabin: false });

  add(new THREE.BoxGeometry(0.30, 0.012, 3.05), darkCarbon, 0, 0.062, -0.35, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.26, 0.010, 0.44), titanium, 0, 0.059, -1.78, { panel: -1, cabin: false });

  const edgeZs = range(-1.06, 0.52, 18);
  for (const s of [-1, 1] as const) {
    const edgePanel = PANEL[s > 0 ? 'left wing' : 'right wing'];
    const fenceXs = [0.32, 0.48, 0.64, 0.785];
    for (let k = 0; k < fenceXs.length; k++) {
      const fx = fenceXs[k];
      const fHeight = k === 3 ? 0.165 : 0.115 + k * 0.012;
      const fZ = 0.78 + (3 - k) * 0.035;
      const fence = baked(new THREE.BoxGeometry(0.014, fHeight, 0.34), s * fx, 0.075 + fHeight * 0.5, fZ, 0, -s * (0.14 + k * 0.05), 0);
      stampCarbonUV(fence);
      add(fence, carbon, 0, 0, 0, { panel: edgePanel, cabin: false });
    }

    const edgeScrollGeo = buildSidepodLoft(
      edgeZs,
      (z) => {
        const fwdScroll = smoothstep(-0.15, 0.46, z);
        const rearKick = smoothstep(-0.72, -1.06, z);
        const innerX = 0.812 - rearKick * 0.032;
        const outerX = 0.878 - rearKick * 0.038;
        const baseY = 0.086 + rearKick * 0.014;
        const curlH = 0.036 + fwdScroll * 0.024 + rearKick * 0.016;
        return [
          [innerX, baseY + 0.010],
          [innerX + 0.032, baseY + 0.016 + fwdScroll * 0.008],
          [outerX - 0.008, baseY + curlH],
          [outerX, baseY + curlH - 0.006],
          [outerX - 0.005, baseY + 0.006],
          [innerX + 0.025, baseY],
          [innerX, baseY - 0.002],
        ];
      },
      s,
    );
    stampCarbonUV(edgeScrollGeo, 2.2);
    add(edgeScrollGeo, carbon, 0, 0, 0, { panel: edgePanel, cabin: false });

    // Signature team accent pinstripe along the Venturi floor edge wing!
    const edgeTrim = baked(new THREE.BoxGeometry(0.010, 0.010, 1.50), s * 0.872, 0.128, -0.27, 0, 0, s * 0.18);
    stampSwatchUV(edgeTrim, SWATCH[vis.edgeTrimSwatch]);
    add(edgeTrim, paint, 0, 0, 0, { panel: edgePanel, cabin: false });

    for (const bz of [0.42, 0.08, -0.26, -0.60, -0.92]) {
      const stay = aeroRod([s * 0.775, 0.098, bz], [s * 0.848, 0.118, bz - 0.02], 0.006, 0.009);
      stampCarbonUV(stay, 4.0);
      add(stay, titanium, 0, 0, 0, { panel: edgePanel, cabin: false });
    }
    const kickVane = baked(new THREE.BoxGeometry(0.014, 0.092, 0.25), s * 0.72, 0.128, -1.14, 0, s * 0.28, 0);
    stampCarbonUV(kickVane);
    add(kickVane, carbon, 0, 0, 0, { panel: edgePanel, cabin: false });
  }

  // Rear Venturi Diffuser Ramp, Trailing Gurney Lip & 6 Sculpted Carbon Diffuser Strakes
  const diffPanel = PANEL['rear bumper'];
  const diffRoof = baked(new THREE.BoxGeometry(0.98, 0.022, 0.55), 0, 0.195, -2.02, 0.42, 0, 0);
  stampCarbonUV(diffRoof);
  add(diffRoof, carbon, 0, 0, 0, { panel: diffPanel, cabin: false });
  const diffGurney = baked(new THREE.BoxGeometry(0.98, 0.016, 0.022), 0, 0.288, -2.255, 0.15, 0, 0);
  stampCarbonUV(diffGurney, 2.4);
  add(diffGurney, carbon, 0, 0, 0, { panel: diffPanel, cabin: false });
  for (const dx of [-0.485, -0.34, -0.185, 0.185, 0.34, 0.485]) {
    const isOuter = Math.abs(dx) > 0.45;
    const strakeShape = new THREE.Shape();
    strakeShape.moveTo(-1.74, 0.068);
    strakeShape.lineTo(-2.25, 0.068);
    strakeShape.lineTo(-2.26, isOuter ? 0.305 : 0.288);
    strakeShape.lineTo(-2.12, isOuter ? 0.255 : 0.238);
    strakeShape.lineTo(-1.74, 0.118);
    strakeShape.closePath();
    const sGeo = ensureIndexed(
      new THREE.ExtrudeGeometry(strakeShape, { depth: 0.012, bevelEnabled: true, bevelSize: 0.002, bevelThickness: 0.002, bevelSegments: 1 }),
    );
    sGeo.rotateY(-Math.PI / 2).translate(dx + 0.006, 0, 0);
    stampCarbonUV(sGeo, 2.2);
    add(sGeo, carbon, 0, 0, 0, { panel: diffPanel, cabin: false });
  }

  // =========================================================================
  // 4. SWEEPING 4-ELEMENT 2023 GROUND-EFFECT FRONT WING
  // =========================================================================
  const fwSpan = 0.975;
  const fwXs = range(-fwSpan, fwSpan, 24);

  const buildFrontElement = (
    zCenter: number,
    sweepBack: number,
    yCenter: number,
    yOutboard: number,
    chordCenter: number,
    chordOutboard: number,
    pitchDeg: number,
    thick: number,
    camber: number,
    mat: THREE.Material,
    uvRect: readonly [number, number, number, number] = [0, 0, 1, 1],
  ) => {
    const samples: AirfoilSpanSample[] = fwXs.map((x) => {
      const t = Math.abs(x) / fwSpan;
      const t2 = t * t;
      const spoonDip = -0.014 * (1 - smoothstep(0.0, 0.32, t));
      return {
        x,
        y: yCenter + (yOutboard - yCenter) * Math.pow(t, 1.35) + spoonDip,
        zLead: zCenter - sweepBack * Math.pow(t, 1.25),
        chord: chordCenter + (chordOutboard - chordCenter) * t2,
        pitchRad: THREE.MathUtils.degToRad(pitchDeg * (0.62 + 0.45 * smoothstep(0.15, 0.72, t) * (1 - 0.35 * smoothstep(0.75, 1, t)))),
        thickness: thick,
        camber,
      };
    });
    const geo = buildSweptAirfoil(samples, uvRect);
    if (mat === carbon) stampCarbonUV(geo, 2.0);
    add(geo, mat, 0, 0, 0, { panel: wingPanelAt, cabin: false });
  };

  buildFrontElement(2.825, 0.21, 0.102, 0.128, 0.165, 0.135, 7, 0.018, 0.008, carbon);
  buildFrontElement(2.695, 0.20, 0.134, 0.168, 0.128, 0.108, 14, 0.015, 0.007, carbon);
  const el3Samples: AirfoilSpanSample[] = fwXs.map((x) => {
    const t = Math.abs(x) / fwSpan;
    return {
      x,
      y: 0.168 + 0.042 * Math.pow(t, 1.3),
      zLead: 2.585 - 0.18 * Math.pow(t, 1.2),
      chord: 0.112 - 0.022 * t * t,
      pitchRad: THREE.MathUtils.degToRad(21 * (0.65 + 0.4 * Math.sin(t * Math.PI))),
      thickness: 0.014,
      camber: 0.006,
    };
  });
  const el3Geo = buildSweptAirfoil(el3Samples);
  stampSwatchUV(el3Geo, SWATCH.primary);
  add(el3Geo, paint, 0, 0, 0, { panel: wingPanelAt, cabin: false });
  buildFrontElement(2.495, 0.15, 0.206, 0.258, 0.105, 0.088, 28, 0.013, 0.006, wingDecalMat, [0.06, 0.52, 0.94, 0.98]);

  for (const s of [-1, 1] as const) {
    const pylon = baked(new THREE.BoxGeometry(0.016, 0.095, 0.22), s * 0.072, 0.145, 2.61, 0.08, 0, 0);
    stampCarbonUV(pylon);
    add(pylon, carbon, 0, 0, 0, { panel: wingPanelAt, cabin: false });

    for (const sx of [0.28, 0.54, 0.78]) {
      add(new THREE.BoxGeometry(0.007, 0.085, 0.018), titanium, s * sx, 0.195, 2.53 - sx * 0.17, { panel: wingPanelAt, cabin: false });
    }
    for (const ax of [0.34, 0.64]) {
      const tz = 2.475 - ax * 0.165;
      const ty = 0.215 + ax * 0.052;
      const turnbuckle = aeroRod([s * ax, ty - 0.018, tz + 0.048], [s * ax, ty + 0.032, tz - 0.022], 0.007, 0.009);
      stampCarbonUV(turnbuckle, 4.0);
      add(turnbuckle, titanium, 0, 0, 0, { panel: wingPanelAt, cabin: false });
    }

    const epShape = new THREE.Shape();
    epShape.moveTo(2.65, 0.102);
    epShape.lineTo(2.26, 0.108);
    epShape.lineTo(2.22, 0.345);
    epShape.quadraticCurveTo(2.38, 0.355, 2.58, 0.265);
    epShape.quadraticCurveTo(2.68, 0.195, 2.65, 0.102);
    epShape.closePath();
    const epGeo = ensureIndexed(
      new THREE.ExtrudeGeometry(epShape, { depth: 0.018, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 2 }),
    );
    epGeo.rotateY(-Math.PI / 2).translate(s > 0 ? fwSpan + 0.012 : -fwSpan + 0.006, 0, 0);
    epGeo.translate(-s * fwSpan, -0.10, 0);
    epGeo.rotateZ(s * 0.09);
    epGeo.translate(s * fwSpan, 0.10, 0);
    stampCarbonUV(epGeo);
    add(epGeo, carbon, 0, 0, 0, { panel: wingPanelAt, cabin: false });

    const diveplane = baked(new THREE.BoxGeometry(0.048, 0.012, 0.22), s * (fwSpan + 0.022), 0.185, 2.40, 0.22, 0, s * 0.12);
    stampCarbonUV(diveplane);
    add(diveplane, carbon, 0, 0, 0, { panel: wingPanelAt, cabin: false });
    const fwFlash = baked(new THREE.BoxGeometry(0.009, 0.044, 0.18), s * (fwSpan + 0.016), 0.268, 2.38, -0.12, 0, s * 0.09);
    stampSwatchUV(fwFlash, SWATCH[vis.fwFlashSwatch]);
    add(fwFlash, paint, 0, 0, 0, { panel: wingPanelAt, cabin: false });
  }

  // =========================================================================
  // 5. REAR WING, TEAM PYLON(S), DRS ACTUATOR, BEAM WING & FIA RAIN LIGHT
  // =========================================================================
  const rwPanel = PANEL['rear bumper'];
  const rwSpan = 0.51;
  const rwXs = range(-rwSpan, rwSpan, 18);

  const rwMainSamples: AirfoilSpanSample[] = rwXs.map((x) => {
    const t = Math.abs(x) / rwSpan;
    const spoon = (carId === 'sf23' ? -0.036 : -0.026) * (1 - smoothstep(0.0, 0.65, t));
    const tipCurve = 0.032 * smoothstep(0.75, 1.0, t);
    return {
      x,
      y: 0.775 + spoon + tipCurve,
      zLead: -2.185 - 0.025 * t * t,
      chord: 0.295 - 0.035 * t * t,
      pitchRad: THREE.MathUtils.degToRad(14 - 4 * t),
      thickness: 0.024,
      camber: 0.016,
    };
  });
  const rwMainGeo = buildSweptAirfoil(rwMainSamples);
  stampCarbonUV(rwMainGeo, 1.8);
  add(rwMainGeo, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });

  const rwDrsSamples: AirfoilSpanSample[] = rwXs.map((x) => {
    const t = Math.abs(x) / rwSpan;
    const tipCurve = 0.018 * smoothstep(0.78, 1.0, t);
    return {
      x,
      y: 0.875 + tipCurve,
      zLead: -2.355 - 0.018 * t * t,
      chord: 0.225 - 0.018 * t * t,
      pitchRad: THREE.MathUtils.degToRad(34),
      thickness: 0.016,
      camber: 0.010,
    };
  });
  const rwDrsGeo = buildSweptAirfoil(rwDrsSamples, [0.04, 0.52, 0.96, 0.98]);
  add(rwDrsGeo, wingDecalMat, 0, 0, 0, { panel: rwPanel, cabin: false });

  // Single central swan-neck pylon (W14 / MCL60 / AMR23) or Twin sculpted swan-neck pylons (SF-23)!
  const pylonXs = aero.twinRearPylon ? [-0.072, 0.072] : [0];
  for (const px of pylonXs) {
    const swanShape = new THREE.Shape();
    swanShape.moveTo(-1.86, 0.445);
    swanShape.lineTo(-2.14, 0.445);
    swanShape.quadraticCurveTo(-2.16, 0.72, -2.23, 0.815);
    swanShape.lineTo(-2.39, 0.845);
    swanShape.lineTo(-2.39, 0.885);
    swanShape.quadraticCurveTo(-2.14, 0.885, -2.06, 0.765);
    swanShape.quadraticCurveTo(-2.01, 0.62, -1.86, 0.495);
    swanShape.closePath();
    const thickness = aero.twinRearPylon ? 0.014 : 0.022;
    const swanGeo = ensureIndexed(new THREE.ExtrudeGeometry(swanShape, { depth: thickness, bevelEnabled: false }));
    swanGeo.rotateY(-Math.PI / 2).translate(px + thickness * 0.5, 0, 0);
    stampCarbonUV(swanGeo);
    add(swanGeo, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });
  }

  // DRS Actuator Pod & Brushed-Titanium Hydraulic Linkage
  const drsPod = baked(new THREE.BoxGeometry(0.056, 0.072, 0.24), 0, 0.862, -2.30, 0.14, 0, 0);
  stampCarbonUV(drsPod);
  add(drsPod, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });
  add(new THREE.CylinderGeometry(0.0075, 0.0075, 0.102, 10).rotateX(Math.PI / 2 - 0.22), titanium, 0, 0.905, -2.412, { panel: rwPanel, cabin: false });
  for (const s of [-1, 1] as const) {
    const clevisArm = aeroRod([s * 0.014, 0.888, -2.375], [s * 0.016, 0.924, -2.456], 0.006, 0.010);
    stampCarbonUV(clevisArm, 4.0);
    add(clevisArm, titanium, 0, 0, 0, { panel: rwPanel, cabin: false });
  }

  // Dual-Element Lower Beam Wing
  const beamXs = range(-0.485, 0.485, 14);
  for (const [bz, by, pitch] of [[-2.08, 0.345, 16], [-2.22, 0.415, 22]] as const) {
    const beamSamples: AirfoilSpanSample[] = beamXs.map((x) => {
      const t = Math.abs(x) / 0.485;
      return {
        x,
        y: by + 0.018 * t * t,
        zLead: bz - 0.02 * t * t,
        chord: 0.155,
        pitchRad: THREE.MathUtils.degToRad(pitch),
        thickness: 0.014,
        camber: 0.008,
      };
    });
    const beamGeo = buildSweptAirfoil(beamSamples);
    stampCarbonUV(beamGeo, 2.0);
    add(beamGeo, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });
  }

  // Curved 2023 Rear Wing Endplates + Team Outer Graphics + FIA LED Rain Strips
  for (const s of [-1, 1] as const) {
    const rwEpShape = new THREE.Shape();
    rwEpShape.moveTo(-2.06, 0.325);
    rwEpShape.lineTo(-2.45, 0.325);
    rwEpShape.lineTo(-2.55, 0.56);
    rwEpShape.lineTo(-2.58, 0.945);
    rwEpShape.quadraticCurveTo(-2.40, 0.975, -2.18, 0.925);
    rwEpShape.quadraticCurveTo(-2.12, 0.72, -2.06, 0.325);
    rwEpShape.closePath();
    const rwEpGeo = ensureIndexed(
      new THREE.ExtrudeGeometry(rwEpShape, { depth: 0.018, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 2 }),
    );
    rwEpGeo.rotateY(-Math.PI / 2).translate(s > 0 ? rwSpan + 0.014 : -rwSpan + 0.004, 0, 0);
    stampCarbonUV(rwEpGeo);
    add(rwEpGeo, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });

    const decalPlane = ensureIndexed(new THREE.PlaneGeometry(0.42, 0.25));
    const uvAttr = decalPlane.attributes.uv;
    for (let i = 0; i < uvAttr.count; i++) {
      uvAttr.setXY(i, uvAttr.getX(i), 0.04 + uvAttr.getY(i) * 0.42);
    }
    decalPlane.rotateY(s > 0 ? Math.PI / 2 : -Math.PI / 2);
    add(decalPlane, wingDecalMat, s * (rwSpan + 0.022), 0.745, -2.355, { panel: rwPanel, cabin: false, castShadow: false });

    add(new THREE.BoxGeometry(0.014, 0.145, 0.016), s > 0 ? rainLightSide : rainLightMain, s * (rwSpan + 0.005), 0.585, -2.555, { panel: rwPanel, cabin: false, castShadow: false });
    add(new THREE.BoxGeometry(0.016, 0.150, 0.008), rainLensCover, s * (rwSpan + 0.005), 0.585, -2.564, { panel: rwPanel, cabin: false, castShadow: false });
  }

  // Central Heat-Blued Inconel V6 Exhaust + Twin Brushed-Titanium Wastegate Micro-Pipes
  add(new THREE.CylinderGeometry(0.044, 0.048, 0.22, 24, 1, true).rotateX(Math.PI / 2), exhaustMat, 0, 0.435, -2.26, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.039, 0.039, 0.02, 20).rotateX(Math.PI / 2), darkCarbon, 0, 0.435, -2.345, { panel: -1, cabin: false });
  for (const s of [-1, 1] as const) {
    add(new THREE.CylinderGeometry(0.0155, 0.0165, 0.19, 14, 1, true).rotateX(Math.PI / 2), titanium, s * 0.068, 0.422, -2.255, { panel: -1, cabin: false });
    add(new THREE.CylinderGeometry(0.013, 0.013, 0.016, 12).rotateX(Math.PI / 2), darkCarbon, s * 0.068, 0.422, -2.338, { panel: -1, cabin: false });
  }

  // Rear Carbon Impact Structure Box + Backlit FIA Rear Rain Light
  const crashBox = baked(new THREE.BoxGeometry(0.115, 0.125, 0.24), 0, 0.295, -2.31);
  stampCarbonUV(crashBox);
  add(crashBox, carbon, 0, 0, 0, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.068, 0.096, 0.014), darkCarbon, 0, 0.295, -2.432, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.056, 0.084, 0.018), rainLightMain, 0, 0.295, -2.436, { panel: -1, cabin: false, castShadow: false });
  add(new THREE.BoxGeometry(0.060, 0.088, 0.008), rainLensCover, 0, 0.295, -2.446, { panel: -1, cabin: false, castShadow: false });

  // =========================================================================
  // 6. EXPOSED CARBON DOUBLE-WISHBONE SUSPENSION (24 ARMS — 6 PER WHEEL!)
  // =========================================================================
  const arms: Arm[] = [];
  const addCarbonRod = (a: [number, number, number], b: [number, number, number], h = 0.015, c = 0.036) => {
    const [inner, outer] = Math.abs(a[0]) < Math.abs(b[0]) ? [a, b] : [b, a];
    const front = outer[2] > 0;
    const left = outer[0] > 0;
    const hub = new THREE.Vector3((left ? 1 : -1) * (front ? spec.front : spec.rear).halfTrack, front ? frontAxleY : rearAxleY, front ? frontZ : rearZ);
    arms.push({ wheel: (front ? 0 : 2) + (left ? 0 : 1), inner: new THREE.Vector3(...inner), outer: new THREE.Vector3(...outer).sub(hub), height: h, chord: c });
  };

  for (const s of [-1, 1] as const) {
    const fUpOut: [number, number, number] = [s * frontInX, frontAxleY + 0.105, frontZ];
    const fLoOut: [number, number, number] = [s * frontInX, frontAxleY - 0.115, frontZ];
    const fStrOut: [number, number, number] = [s * frontInX, frontAxleY - 0.02, frontZ - 0.075];

    addCarbonRod([s * 0.155, 0.455, frontZ + 0.12], fUpOut, 0.014, 0.044);
    addCarbonRod([s * 0.195, 0.412, frontZ - 0.30], fUpOut, 0.014, 0.044);
    addCarbonRod([s * 0.140, 0.255, frontZ + 0.08], fLoOut, 0.015, 0.048);
    addCarbonRod([s * 0.185, 0.242, frontZ - 0.34], fLoOut, 0.015, 0.048);
    // MCL60 ran front pullrod (like RB19); W14/SF-23/AMR23 ran front pushrod!
    if (carId === 'mcl60') {
      addCarbonRod([s * (frontInX - 0.015), frontAxleY + 0.085, frontZ - 0.02], [s * 0.165, 0.235, frontZ - 0.24], 0.013, 0.026);
    } else {
      addCarbonRod([s * (frontInX - 0.015), frontAxleY - 0.095, frontZ - 0.02], [s * 0.162, 0.470, frontZ - 0.14], 0.013, 0.026);
    }
    addCarbonRod([s * 0.155, 0.335, frontZ - 0.08], fStrOut, 0.012, 0.028);

    const rUpOut: [number, number, number] = [s * rearInX, rearAxleY + 0.105, rearZ];
    const rLoOut: [number, number, number] = [s * rearInX, rearAxleY - 0.115, rearZ];

    addCarbonRod([s * 0.195, 0.455, rearZ + 0.24], rUpOut, 0.014, 0.044);
    addCarbonRod([s * 0.145, 0.442, rearZ - 0.24], rUpOut, 0.014, 0.044);
    addCarbonRod([s * 0.180, 0.235, rearZ + 0.26], rLoOut, 0.015, 0.048);
    addCarbonRod([s * 0.140, 0.232, rearZ - 0.24], rLoOut, 0.015, 0.048);
    addCarbonRod([s * 0.165, 0.352, rearZ], [s * rearInX, rearAxleY, rearZ], 0.018, 0.042);
    // W14/SF-23/AMR23 ran rear pullrod; MCL60 ran rear pushrod!
    if (carId === 'mcl60') {
      addCarbonRod([s * (rearInX - 0.015), rearAxleY - 0.095, rearZ + 0.02], [s * 0.185, 0.492, rearZ + 0.22], 0.013, 0.026);
    } else {
      addCarbonRod([s * (rearInX - 0.015), rearAxleY + 0.085, rearZ + 0.02], [s * 0.165, 0.235, rearZ + 0.18], 0.013, 0.026);
    }
  }

  // =========================================================================
  // 7. TITANIUM/CARBON HALO (TEAM ACCENTS), DRIVER HELMET & AERO SIDE MIRRORS
  // =========================================================================
  const haloHoopCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.285, 0.722, -0.34),
    new THREE.Vector3(0.292, 0.835, -0.02),
    new THREE.Vector3(0.215, 0.880, 0.33),
    new THREE.Vector3(0.0, 0.878, 0.525),
    new THREE.Vector3(-0.215, 0.880, 0.33),
    new THREE.Vector3(-0.292, 0.835, -0.02),
    new THREE.Vector3(-0.285, 0.722, -0.34),
  ]);
  const haloHoopGeo = ensureIndexed(new THREE.TubeGeometry(haloHoopCurve, 44, 0.026, 10, false));
  if (carId === 'sf23' || carId === 'amr23') {
    stampSwatchUV(haloHoopGeo, SWATCH.primary);
    add(haloHoopGeo, paint, 0, 0, 0, { panel: -1, cabin: true });
  } else {
    stampCarbonUV(haloHoopGeo, 2.5);
    add(haloHoopGeo, carbon, 0, 0, 0, { panel: -1, cabin: true });
  }

  // Team accent stripe along upper Halo shoulders (Cerulean Blue on MCL60, Neon Lime on AMR23, Petronas Teal on W14!)
  for (const s of [-1, 1] as const) {
    const haloAccentCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * 0.295, 0.848, -0.02),
      new THREE.Vector3(s * 0.222, 0.892, 0.32),
      new THREE.Vector3(s * 0.08, 0.892, 0.48),
    ]);
    const accentGeo = ensureIndexed(new THREE.TubeGeometry(haloAccentCurve, 16, 0.0085, 8, false));
    stampSwatchUV(accentGeo, SWATCH.accent);
    add(accentGeo, paint, 0, 0, 0, { panel: -1, cabin: true });
  }

  const haloPylonCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.878, 0.525),
    new THREE.Vector3(0, 0.755, 0.585),
    new THREE.Vector3(0, 0.618, 0.625),
  ]);
  const haloPylonGeo = ensureIndexed(new THREE.TubeGeometry(haloPylonCurve, 12, 0.020, 8, false));
  haloPylonGeo.translate(0, 0, -0.575).scale(0.82, 1, 1.25).translate(0, 0, 0.575);
  stampCarbonUV(haloPylonGeo, 3.0);
  add(haloPylonGeo, carbon, 0, 0, 0, { panel: -1, cabin: true });

  const windDeflector = baked(new THREE.BoxGeometry(0.26, 0.032, 0.012), 0, 0.638, 0.635, -0.52, 0, 0);
  add(windDeflector, deflectorMat, 0, 0, 0, { panel: -1, cabin: true, castShadow: false });

  // Sculpted Driver + Team-Specific 2023 Helmet
  const shoulders = baked(new THREE.CylinderGeometry(0.165, 0.21, 0.20, 16), 0, 0.515, -0.04);
  shoulders.scale(1.15, 1, 0.72);
  stampSwatchUV(shoulders, SWATCH.primary);
  add(shoulders, paint, 0, 0, 0, { panel: -1, cabin: true });

  const hans = baked(new THREE.TorusGeometry(0.105, 0.018, 8, 20, Math.PI * 1.25), 0, 0.605, -0.055, Math.PI / 2, 0, -Math.PI * 0.125);
  stampCarbonUV(hans);
  add(hans, carbon, 0, 0, 0, { panel: -1, cabin: true });

  const helmetShell = ensureIndexed(new THREE.SphereGeometry(0.124, 24, 18));
  helmetShell.scale(0.95, 1.02, 1.14);
  add(helmetShell, helmetMat, 0, 0.718, -0.052, { panel: -1, cabin: true });

  const visorGeo = ensureIndexed(
    new THREE.SphereGeometry(0.128, 20, 10, Math.PI * 0.14, Math.PI * 0.72, Math.PI * 0.34, Math.PI * 0.22),
  );
  visorGeo.scale(0.95, 1.02, 1.14);
  add(visorGeo, visorMat, 0, 0.718, -0.052, { panel: -1, cabin: true, castShadow: false });

  const helmetSpoiler = baked(new THREE.BoxGeometry(0.145, 0.032, 0.055), 0, 0.755, -0.175, -0.22, 0, 0);
  stampCarbonUV(helmetSpoiler);
  add(helmetSpoiler, carbon, 0, 0, 0, { panel: -1, cabin: true });

  // Sculpted F1 Aero Side Mirrors
  for (const s of [-1, 1] as const) {
    const mPanel = PANEL[s > 0 ? 'left mirror' : 'right mirror'];
    const mirrorPod = baked(new THREE.BoxGeometry(0.145, 0.044, 0.072), s * 0.46, 0.672, 0.42, 0, -s * 0.16, 0);
    stampSwatchUV(mirrorPod, SWATCH.primary);
    add(mirrorPod, paint, 0, 0, 0, { panel: mPanel, cabin: true });
    const mGlass = baked(new THREE.PlaneGeometry(0.122, 0.032).rotateY(Math.PI), s * 0.46, 0.672, 0.382, 0, -s * 0.16, 0);
    add(mGlass, visorMat, 0, 0, 0, { panel: mPanel, cabin: true, castShadow: false });
    const inStalk = aeroRod([s * 0.29, 0.625, 0.43], [s * 0.41, 0.665, 0.42], 0.010, 0.026);
    stampCarbonUV(inStalk);
    add(inStalk, carbon, 0, 0, 0, { panel: mPanel, cabin: true });
    const outStalk = aeroRod([s * 0.49, 0.592, 0.41], [s * 0.49, 0.658, 0.42], 0.010, 0.024);
    stampCarbonUV(outStalk);
    add(outStalk, carbon, 0, 0, 0, { panel: mPanel, cabin: true });
  }

  // =========================================================================
  // 8. INTERIOR SHELL FACTORY (Deformer-Compatible Indexed BufferGeometry)
  // =========================================================================
  const makeInteriorShell = (): Shell => {
    const coamingZs = range(-0.46, 0.64, 28);
    const coamingGeo = loft(
      coamingZs,
      (z) => {
        const w = 0.28 + 0.03 * smoothstep(0.64, -0.35, z);
        const y0 = 0.48;
        const y1 = 0.63 + 0.03 * smoothstep(0.50, -0.35, z);
        return [
          [w, y0],
          [w * 0.98, y0 + (y1 - y0) * 0.5],
          [w * 0.90, y1],
          [w * 0.62, y1 + 0.01],
          [0, y1 + 0.012],
        ];
      },
      () => 0,
    );
    return {
      glasshouse: projectAtlasUVs(coamingGeo),
      paint,
      screen: F1_SCREEN,
      rear: F1_REAR,
      side: F1_SIDE,
    };
  };

  // =========================================================================
  // 9. 18-INCH PIRELLI P ZERO WHEELS, TEAM WHEEL COVERS & BREMBO BRAKES
  // =========================================================================
  const pirelliMap = createPirelliSoftTexture();
  const pirelliRoughnessMap = createPirelliRoughnessMap();
  const pirelliNormalMap = createPirelliNormalMap();
  const wheelCoverMap = createTeamWheelCoverMap(carId);
  const wheelCoverNormalMap = createWheelCoverNormalMap();
  const carbonRotorPbr = brakeRotorPbr('carbon');

  const wheelMaterials: Rb19WheelMaterials = {
    rubber: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: pirelliMap,
      normalMap: pirelliNormalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: pirelliRoughnessMap,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.34,
      side: THREE.DoubleSide,
    }),
    alloy: mirrorStreet(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: carbonPbr.map,
        normalMap: carbonPbr.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: carbonPbr.roughnessMap,
        metalness: 0.24,
        roughness: 1.0,
        clearcoat: 0.38,
        clearcoatRoughness: 0.20,
        sheen: 0.24,
        sheenRoughness: 0.42,
        sheenColor: new THREE.Color(0x3a4254),
        envMapIntensity: 1.50,
        side: THREE.DoubleSide,
      }),
    ),
    steel: mirrorStreet(
      new THREE.MeshStandardMaterial({
        color: 0xc8ccd6,
        map: carbonRotorPbr.map,
        normalMap: carbonRotorPbr.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: carbonRotorPbr.roughnessMap,
        metalness: 0.56,
        roughness: 1.0,
        envMapIntensity: 1.35,
      }),
    ),
    caliper: mirrorStreet(
      new THREE.MeshPhysicalMaterial({
        color: vis.caliperHex,
        metalness: 0.48,
        roughness: 0.24,
        clearcoat: 0.78,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.45,
      }),
    ),
  };

  const wheelCoverMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: wheelCoverMap,
      normalMap: wheelCoverNormalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: carbonPbr.roughnessMap,
      metalness: carId === 'mcl60' ? 0.16 : 0.24,
      roughness: 0.92,
      clearcoat: carId === 'mcl60' ? 0.58 : 0.42,
      clearcoatRoughness: 0.18,
      envMapIntensity: 1.52,
      side: THREE.DoubleSide,
    }),
  );

  const rimAccentMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: vis.rimRingHex,
      metalness: 0.42,
      roughness: 0.24,
      clearcoat: 0.72,
      clearcoatRoughness: 0.12,
      envMapIntensity: 1.65,
    }),
  );

  const wheelNutMat = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: vis.wheelNutHex,
      normalMap: tiPbr.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: tiPbr.roughnessMap,
      metalness: 0.92,
      roughness: 0.78,
      envMapIntensity: 1.80,
    }),
  );

  const buildWheel = (
    spin: THREE.Group,
    hub: THREE.Group,
    { radius: r, rimRadius: rim, width }: TireSpec,
    side: 1 | -1,
    discR: number,
  ): THREE.MeshStandardMaterial => {
    const { rubber, alloy, steel, caliper: caliperMat } = wheelMaterials;
    const h = width * 0.5;

    const addPart = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D) => {
      ensureIndexed(geo);
      const stdMat = mat as THREE.MeshStandardMaterial;
      if ((stdMat.map || stdMat.normalMap || stdMat.roughnessMap) && !geo.attributes.uv) stampCarbonUV(geo, 2.6);
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    // 1. 18" Pirelli P Zero Soft slick tyre with baked normal map + red sidewall ring
    addPart(buildPirelliTyreGeometry(r, rim, width), rubber, spin);

    // 2. 18" Rim Barrel + Team-Customized Aero Wheel Cover Dish (incl. McLaren 4-color Google Chrome!)
    const lathe = (pts: Point[]) =>
      ensureIndexed(new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 48).rotateZ(-Math.PI / 2));

    const barrelGeo = lathe([
      [rim, -h * 0.88],
      [rim * 0.935, -h * 0.78],
      [rim * 0.935, h * 0.72],
      [rim * 0.965, h * 0.84],
      [rim, h * 0.90],
    ]);
    stampCarbonUV(barrelGeo, 2.4);
    addPart(barrelGeo, alloy, spin);

    // Team-signature outer rim lip ring (Petronas Teal / Rosso Corsa / Cerulean / Neon Lime)
    const outerRimLip = addPart(new THREE.TorusGeometry(rim * 0.985, 0.0068, 8, 42).rotateY(Math.PI / 2), rimAccentMat, spin);
    outerRimLip.position.x = side * h * 0.88;

    const dishProfile: Point[] = [
      [0.052, side * h * 0.64],
      [0.088, side * h * 0.73],
      [rim * 0.58, side * h * 0.79],
      [rim * 0.88, side * h * 0.81],
      [rim * 0.96, side * h * 0.84],
    ];
    const dishGeo = lathe(side > 0 ? dishProfile : [...dishProfile].reverse());
    const dishPos = dishGeo.attributes.position;
    const dishUvs = new Float32Array(dishPos.count * 2);
    const coverScale = 236 / 512;
    for (let i = 0; i < dishPos.count; i++) {
      const py = dishPos.getY(i);
      const pz = dishPos.getZ(i);
      dishUvs[i * 2] = 0.5 + (pz / rim) * coverScale * side;
      dishUvs[i * 2 + 1] = 0.5 + (py / rim) * coverScale;
    }
    dishGeo.setAttribute('uv', new THREE.BufferAttribute(dishUvs, 2));
    addPart(dishGeo, wheelCoverMat, spin);

    // Radial aero ribs (omitted on smooth Google Chrome cover face so 4-color Chrome ring stays razor-clean!)
    if (carId !== 'mcl60') {
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        const midR = rim * 0.56;
        const ribLen = rim * 0.56;
        const rib = baked(new THREE.BoxGeometry(0.010, ribLen, 0.014), side * h * 0.806, Math.cos(a) * midR, Math.sin(a) * midR, a, 0, 0);
        stampCarbonUV(rib, 3.0);
        addPart(rib, alloy, spin);
      }
    }

    // 3. Center-Lock Hex Wheel Nut + Team Retaining Collar
    const nut = addPart(new THREE.CylinderGeometry(0.032, 0.038, 0.048, 6).rotateZ(-side * Math.PI / 2), wheelNutMat, spin);
    nut.position.x = side * h * 0.74;
    const nutBore = addPart(new THREE.CylinderGeometry(0.016, 0.016, 0.014, 14).rotateZ(-side * Math.PI / 2), darkCarbon, spin);
    nutBore.position.x = side * (h * 0.74 + 0.022);
    const nutCollar = addPart(new THREE.TorusGeometry(0.048, 0.0085, 8, 22).rotateY(Math.PI / 2), rimAccentMat, spin);
    nutCollar.position.x = side * h * 0.75;

    // 4. Vented Sintered Carbon-Carbon Brake Disc Rotor
    const rotorR = Math.max(0.155, Math.min(discR, rim * 0.82));
    const rotor = addPart(new THREE.CylinderGeometry(rotorR, rotorR, 0.030, 36).rotateZ(Math.PI / 2), steel, spin);
    rotor.position.x = -side * 0.018;

    // 5. Low-CG 6-Piston Monobloc Brembo Caliper (non-spinning `hub`)
    const calX = -side * 0.020;
    const calY = -rotorR * 0.74;
    addPart(baked(new THREE.BoxGeometry(0.080, 0.078, 0.172), calX, calY, -0.012), caliperMat, hub);
    addPart(baked(new THREE.BoxGeometry(0.072, 0.056, 0.068), calX, calY + 0.028, 0.078, 0.42, 0, 0), caliperMat, hub);
    addPart(baked(new THREE.BoxGeometry(0.072, 0.056, 0.068), calX, calY + 0.028, -0.102, -0.42, 0, 0), caliperMat, hub);

    // 6. Titanium Upright, Carbon Cake-Tin Brake Duct & Over-Wheel Wake Deflectors (non-spinning `hub`)
    addPart(baked(new THREE.BoxGeometry(0.052, 0.27, 0.086), -side * (h * 0.94), -0.005, 0), titanium, hub);
    const cakeTin = baked(new THREE.CylinderGeometry(rotorR * 0.96, rotorR * 0.96, 0.026, 28).rotateZ(Math.PI / 2), -side * (h * 0.80), 0, 0);
    stampCarbonUV(cakeTin, 2.8);
    addPart(cakeTin, alloy, hub);

    if (width < 0.35) {
      const scoopX = -side * (h * 0.96);
      const scoopHousing = baked(new THREE.BoxGeometry(0.058, 0.168, 0.195), scoopX, 0.018, 0.068, 0, side * 0.08, 0);
      stampCarbonUV(scoopHousing, 2.8);
      addPart(scoopHousing, alloy, hub);
      addPart(baked(new THREE.BoxGeometry(0.046, 0.142, 0.022), scoopX - side * 0.004, 0.018, 0.160, 0, side * 0.08, 0), darkCarbon, hub);

      // 2023 F1 Carbon Over-Wheel Wake Deflector Winglet (Wheel Brow)
      const bx = side * (frontInX - spec.front.halfTrack);
      const browCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(bx + side * 0.014, 0.065, 0.345),
        new THREE.Vector3(bx + side * 0.026, 0.255, 0.275),
        new THREE.Vector3(bx + side * 0.032, 0.372, 0.105),
        new THREE.Vector3(bx + side * 0.024, 0.388, -0.055),
        new THREE.Vector3(bx + side * 0.010, 0.352, -0.175),
      ]);
      const browPts = browCurve.getPoints(20);
      const browPos: number[] = [];
      const browUv: number[] = [];
      const browIdx: number[] = [];
      const bladeW = 0.064;
      const bladeT = 0.010;
      const radVec = new THREE.Vector3();
      for (let i = 0; i < browPts.length; i++) {
        const t = i / (browPts.length - 1);
        const p = browPts[i];
        radVec.set(0, p.y, p.z).normalize();
        const wSpan = bladeW * (0.68 + 0.38 * Math.sin(t * Math.PI));
        const ringVerts: [number, number, number][] = [
          [p.x - side * wSpan * 0.35, p.y + radVec.y * bladeT * 0.5, p.z + radVec.z * bladeT * 0.5],
          [p.x + side * wSpan * 0.65, p.y + radVec.y * bladeT * 0.35, p.z + radVec.z * bladeT * 0.35],
          [p.x + side * wSpan * 0.65, p.y - radVec.y * bladeT * 0.35, p.z - radVec.z * bladeT * 0.35],
          [p.x - side * wSpan * 0.35, p.y - radVec.y * bladeT * 0.5, p.z - radVec.z * bladeT * 0.5],
        ];
        for (let j = 0; j < 4; j++) {
          browPos.push(...ringVerts[j]);
          browUv.push(t * 2.4, j / 4);
        }
      }
      for (let i = 0; i < browPts.length - 1; i++) {
        const a0 = i * 4;
        const b0 = (i + 1) * 4;
        for (let j = 0; j < 4; j++) {
          const jn = (j + 1) % 4;
          browIdx.push(a0 + j, b0 + j, a0 + jn, a0 + jn, b0 + j, b0 + jn);
        }
      }
      const browGeo = new THREE.BufferGeometry();
      browGeo.setAttribute('position', new THREE.Float32BufferAttribute(browPos, 3));
      browGeo.setAttribute('uv', new THREE.Float32BufferAttribute(browUv, 2));
      browGeo.setIndex(browIdx);
      browGeo.computeVertexNormals();
      addPart(browGeo, alloy, hub);

      for (const [sy, sz] of [[0.145, 0.295], [0.245, 0.165]] as const) {
        const stay = aeroRod([-side * (h * 0.94), 0.085, 0.02], [bx + side * 0.012, sy, sz], 0.008, 0.018);
        stampCarbonUV(stay, 3.0);
        addPart(stay, alloy, hub);
      }
    } else {
      const rearDuct = baked(new THREE.BoxGeometry(0.044, 0.148, 0.165), -side * (h * 0.92), 0.010, 0.045);
      stampCarbonUV(rearDuct, 2.8);
      addPart(rearDuct, alloy, hub);
      addPart(baked(new THREE.BoxGeometry(0.034, 0.116, 0.018), -side * (h * 0.93), 0.010, 0.124), darkCarbon, hub);
      for (const wy of [-0.075, -0.025, 0.025]) {
        const rWing = baked(new THREE.BoxGeometry(0.068, 0.009, 0.155), -side * (h * 0.96), wy, -0.125, 0.20, 0, 0);
        stampCarbonUV(rWing, 3.0);
        addPart(rWing, alloy, hub);
      }
    }

    return rubber;
  };

  return { makeInteriorShell, wheelMaterials, buildWheel, arms, armMaterial: carbon };
}
