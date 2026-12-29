import * as THREE from 'three';
import { PANELS } from '../physics/parts';
import type { TireSpec } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { smoothstep } from '../physics/util';
import type { Shell } from './interior';
import { clearCabin, cutOpenings } from './openings';
import {
  bakeNormalFromCanvas,
  bakeNormalMap,
  brakeRotorPbr,
  brushedMetalPbr,
  kevlarWeavePbr,
  meshGrillePbr,
  microFlakeNormal,
  type PbrSet,
} from './pbrTextures';
import { mirrorStreet } from './reflections';
import { enhanceCarPaint } from './shaders';
import { curve, loft, type Point, Projector, range, type View } from './surface';
import { lettering } from './texture';

function safeCanvasTexture(
  width: number,
  height: number,
  fallbackRgba: readonly [number, number, number, number],
  draw: (ctx: CanvasRenderingContext2D) => void,
  options?: { linear?: boolean; anisotropy?: number },
): THREE.Texture {
  const linear = options?.linear ?? false;
  if (typeof document === 'undefined') {
    const data = new Uint8Array([
      ...fallbackRgba, ...fallbackRgba,
      ...fallbackRgba, ...fallbackRgba,
    ]);
    const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
    tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const data = new Uint8Array([
      ...fallbackRgba, ...fallbackRgba,
      ...fallbackRgba, ...fallbackRgba,
    ]);
    const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
    tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  draw(ctx);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.anisotropy = options?.anisotropy ?? 8;
  return tex;
}

const PANEL = Object.fromEntries(PANELS.map((p, i) => [p.name, i]));

/**
 * 1985 Audi Sport Quattro S1 (E2 / Rallye de Portugal) window outlines.
 * Screens are seen from above (x, z); side windows from the side (z, y).
 * Coordinates match the exact glasshouse envelope shared with QuattroInterior.
 */
export const QUATTRO_SCREEN: Point[] = [
  [0, 0.76], [0.35, 0.745], [0.58, 0.70], [0.63, 0.64],
  [0.59, 0.45], [0.54, 0.29], [0.46, 0.265], [0, 0.27],
  [-0.46, 0.265], [-0.54, 0.29], [-0.59, 0.45], [-0.63, 0.64],
  [-0.58, 0.70], [-0.35, 0.745],
];

export const QUATTRO_REAR: Point[] = [
  [0, -0.84], [0.36, -0.845], [0.49, -0.87], [0.54, -0.96],
  [0.57, -1.24], [0.53, -1.35], [0.36, -1.40], [0, -1.42],
  [-0.36, -1.40], [-0.53, -1.35], [-0.57, -1.24], [-0.54, -0.96],
  [-0.49, -0.87], [-0.36, -0.845],
];

export const QUATTRO_SIDE: Point[] = [
  [0.57, 0.935], [0.15, 0.935], [-0.42, 0.938], [-0.96, 0.945],
  [-1.02, 0.97], [-0.94, 1.12], [-0.80, 1.265], [-0.72, 1.28],
  [-0.25, 1.285], [0.18, 1.278], [0.27, 1.25], [0.46, 1.07],
];

/** Bodywork surrounding the Quattro driver; hidden in cockpit view while keeping the louvered bonnet visible. */
export const quattroEncloses = (x: number, y: number, z: number) =>
  y > 0.885 && Math.abs(x) < 0.79 && z < 0.785 - 0.15 * x * x && z > -1.48;

/** Which removable panel a point of the Sport Quattro S1 outer skin belongs to, or -1. y = 0 on the road. */
export function quattroPanelAt(x: number, y: number, z: number): number {
  const side = x > 0 ? 'left' : 'right';
  const wide = Math.abs(x);
  if (y < 0.52 && z > 1.88) return PANEL['front bumper'];
  if (y < 0.56 && z < -1.86) return PANEL['rear bumper'];
  if (y > 0.70 && z > 0.82 && z < 1.96 && wide < 0.68) return PANEL.bonnet;
  if (y > 0.76 && z < -1.46 && z > -1.98 && wide < 0.66) return PANEL['engine lid'];
  if (wide > 0.72 && y > 0.22 && y < 0.91 && z > -0.54 && z < 0.56) return PANEL[`${side} door`];
  if (y > 0.22 && z > 0.56 && z < 1.94 && wide > 0.62) return PANEL[`${side} wing`];
  return -1;
}

// ---------------------------------------------------------------------------
// 1985 Audi Sport HB Works Rallye de Portugal Livery Atlas (2048x2048)
// ---------------------------------------------------------------------------

const ATLAS = 2048;
const Z_MIN = -2.14;
const Z_MAX = 2.16;
const Y_MIN = 0.14;
const Y_MAX = 1.44;
const X_MAX = 0.96;

const ALPINE_WHITE = '#f2f1eb';
const RALLY_YELLOW = '#e8b81a';
const TECH_GREY = '#8c8d8a';
const CHARCOAL = '#1e2022';
const AUDI_RED = '#d42129';

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Shared coordinate transforms between car metres and livery atlas pixels (guaranteed 1:1 parity). */
const leftPx = (z: number) => 32 + clamp01((Z_MAX - z) / (Z_MAX - Z_MIN)) * 1984;
const leftPy = (y: number) => 656 - clamp01((y - Y_MIN) / (Y_MAX - Y_MIN)) * 640;

const rightPx = (z: number) => 32 + clamp01((z - Z_MIN) / (Z_MAX - Z_MIN)) * 1984;
const rightPy = (y: number) => 1336 - clamp01((y - Y_MIN) / (Y_MAX - Y_MIN)) * 640;

const topPx = (z: number) => 32 + clamp01((z - Z_MIN) / (Z_MAX - Z_MIN)) * 1984;
const topPy = (x: number) => 1376 + clamp01((X_MAX - x) / (2 * X_MAX)) * 520;

const pxToU = (px: number) => px / ATLAS;
const pyToV = (py: number) => 1 - py / ATLAS;

/** Swatch centers on the bottom strip (py in [1920..2048], v in [0..0.0625]). Note (0, 0) lies inside Alpine White! */
const SWATCH = {
  white: [0.02, 0.01, 0.23, 0.05] as const,
  yellow: [0.27, 0.01, 0.48, 0.05] as const,
  grey: [0.52, 0.01, 0.73, 0.05] as const,
  charcoal: [0.77, 0.01, 0.98, 0.05] as const,
};

function createQuattroLivery(): THREE.Texture {
  const tex = safeCanvasTexture(ATLAS, ATLAS, [242, 241, 235, 255], (ctx) => {
    // Base Alpine White across entire atlas so bleed/padding and (0,0) are pure Alpine White
    ctx.fillStyle = ALPINE_WHITE;
    ctx.fillRect(0, 0, ATLAS, ATLAS);

    // Bottom solid swatch strip (py 1920..2048)
    ctx.fillStyle = ALPINE_WHITE;
    ctx.fillRect(0, 1920, 512, 128);
    ctx.fillStyle = RALLY_YELLOW;
    ctx.fillRect(512, 1920, 512, 128);
    ctx.fillStyle = TECH_GREY;
    ctx.fillRect(1024, 1920, 512, 128);
    ctx.fillStyle = CHARCOAL;
    ctx.fillRect(1536, 1920, 512, 128);

    const drawSide = (zToX: (z: number) => number, yToY: (y: number) => number, clipTop: number, clipH: number) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, clipTop, ATLAS, clipH);
      ctx.clip();

      const fillQuad = (pts: [number, number][], color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(zToX(pts[0][0]), yToY(pts[0][1]));
        for (let i = 1; i < pts.length; i++) ctx.lineTo(zToX(pts[i][0]), yToY(pts[i][1]));
        ctx.closePath();
        ctx.fill();
      };

      // Helper for slanted diagonal Audi Sport parallelogram stripes in (z, y) car coordinates
      const slash = (zFrontAtBot: number, width: number, yBot: number, yTop: number, slant: number, color: string) => {
        const dz = slant * (yTop - yBot);
        fillQuad(
          [
            [zFrontAtBot, yBot],
            [zFrontAtBot - width, yBot],
            [zFrontAtBot - width + dz, yTop],
            [zFrontAtBot + dz, yTop],
          ],
          color,
        );
      };

      // Subtle glossy panel tone gradient (very gentle daylight contour)
      const grad = ctx.createLinearGradient(0, yToY(1.4), 0, yToY(0.18));
      grad.addColorStop(0, '#f7f6f1');
      grad.addColorStop(0.55, ALPINE_WHITE);
      grad.addColorStop(1, '#e8e7df');
      ctx.fillStyle = grad;
      ctx.fillRect(0, clipTop, ATLAS, clipH);

      // Matte charcoal-black lower rocker/sill band
      fillQuad([[2.14, 0.14], [-2.12, 0.14], [-2.12, 0.278], [2.14, 0.278]], CHARCOAL);
      // Crisp rally gold pinstripe along door rocker top
      fillQuad([[0.58, 0.278], [-0.58, 0.278], [-0.58, 0.298], [0.58, 0.298]], RALLY_YELLOW);

      // --- Iconic 1985 Audi Sport HB Works Rear-Quarter & C-Pillar Diagonal Stripes ---
      // Sweeps boldly from lower door / rear sill upward & rearward across the wide rear box arch & C-pillar!
      const slant = -0.68;
      slash(0.06, 0.34, 0.24, 1.44, slant, RALLY_YELLOW);
      slash(-0.28, 0.25, 0.24, 1.44, slant, TECH_GREY);
      slash(-0.53, 0.31, 0.24, 1.44, slant, CHARCOAL);
      // Signature subtle Audi Sport red tilted rhombus accent beside charcoal stripe
      slash(-0.87, 0.085, 0.36, 0.78, slant, AUDI_RED);

      // --- Tall Group B Bi-Plane Rear Wing Endplate Livery (z in [-2.06, -1.50], y in [0.90, 1.40]) ---
      // Clean white forward leading face + bold rally gold-yellow rear field + grey/black lower diagonal
      fillQuad([[-1.48, 0.90], [-2.08, 0.90], [-2.08, 1.42], [-1.48, 1.42]], ALPINE_WHITE);
      slash(-1.54, 0.56, 0.92, 1.42, -0.58, RALLY_YELLOW);
      slash(-1.46, 0.08, 0.90, 1.42, -0.58, TECH_GREY);
      slash(-1.38, 0.08, 0.90, 1.42, -0.58, CHARCOAL);
      // Small red Audi Sport rhombus & crisp "audi sport" centered cleanly in open yellow endplate zone
      const wingCenterX = zToX(-1.82);
      const wingCenterY = yToY(1.17);
      lettering(ctx, 'audi sport', 'italic 700 22px', '#1a1c1f', wingCenterX, wingCenterY);
      const rhX = wingCenterX + 60;
      ctx.fillStyle = AUDI_RED;
      ctx.beginPath();
      ctx.moveTo(rhX - 6, wingCenterY + 8);
      ctx.lineTo(rhX + 4, wingCenterY + 8);
      ctx.lineTo(rhX + 10, wingCenterY - 8);
      ctx.lineTo(rhX, wingCenterY - 8);
      ctx.closePath();
      ctx.fill();

      // --- Front Box-Fender & Air Dam Diagonal Accent Stripes ---
      slash(2.04, 0.22, 0.20, 0.86, -0.55, RALLY_YELLOW);
      slash(1.82, 0.14, 0.20, 0.86, -0.55, TECH_GREY);
      slash(1.68, 0.16, 0.20, 0.86, -0.55, CHARCOAL);
      // Clean white corner cap on very nose tip & headlight corner
      fillQuad([[2.14, 0.50], [1.86, 0.50], [1.86, 0.88], [2.14, 0.88]], ALPINE_WHITE);

      // Front fender "audi sport" wordmark + red rhombus cleanly centered on vertical upper fender flank
      const fX = zToX(1.06);
      const fY = yToY(0.845);
      lettering(ctx, 'audi sport', 'italic 700 18px', '#1c1e22', fX, fY);
      ctx.fillStyle = AUDI_RED;
      ctx.beginPath();
      const frX = fX + 52;
      ctx.moveTo(frX - 5, fY + 6);
      ctx.lineTo(frX + 3, fY + 6);
      ctx.lineTo(frX + 9, fY - 6);
      ctx.lineTo(frX + 1, fY - 6);
      ctx.closePath();
      ctx.fill();

      // --- Classic White Rallye de Portugal Door Number Square "5" ---
      const x0 = Math.min(zToX(0.34), zToX(-0.24));
      const x1 = Math.max(zToX(0.34), zToX(-0.24));
      const yTopPlate = yToY(0.835);
      const yBotPlate = yToY(0.395);
      const pw = x1 - x0;
      const ph = yBotPlate - yTopPlate;

      // White plate backing + crisp dark border
      ctx.fillStyle = '#fbfbf8';
      ctx.fillRect(x0, yTopPlate, pw, ph);
      ctx.strokeStyle = '#1e2022';
      ctx.lineWidth = 4;
      ctx.strokeRect(x0 + 2, yTopPlate + 2, pw - 4, ph - 4);

      // Classic Rallye de Portugal header banner
      const hdrH = ph * 0.23;
      ctx.fillStyle = '#163a70';
      ctx.fillRect(x0 + 4, yTopPlate + 4, pw - 8, hdrH);
      // Subtle Portuguese rally green & red thin divider strip
      ctx.fillStyle = '#1b7236';
      ctx.fillRect(x0 + 4, yTopPlate + 4 + hdrH, (pw - 8) * 0.42, 5);
      ctx.fillStyle = '#cc2226';
      ctx.fillRect(x0 + 4 + (pw - 8) * 0.42, yTopPlate + 4 + hdrH, (pw - 8) * 0.58, 5);
      lettering(ctx, 'RALLYE DE PORTUGAL', '700 20px', '#f8f9fc', (x0 + x1) / 2, yTopPlate + 4 + hdrH * 0.52, undefined, pw - 16);

      // Huge iconic race number "5" (Walter Röhrl / Christian Geistdörfer 1985)
      lettering(ctx, '5', '900 132px', '#111316', (x0 + x1) / 2, yTopPlate + hdrH + (ph - hdrH) * 0.54);

      // Period "quattro" script along lower door just below plate
      lettering(ctx, 'quattro', 'italic 700 26px', '#1c1e22', (x0 + x1) / 2, yToY(0.345));

      // Subtle crisp dark panel accent line along the Ur-Quattro beltline trim strip
      fillQuad([[0.56, 0.888], [-0.56, 0.888], [-0.56, 0.905], [0.56, 0.905]], '#1d1f22');

      // Subtle dark rear-quarter louver shadow accents behind rear quarter glass
      for (let i = 0; i < 4; i++) {
        const ly = 0.97 + i * 0.044;
        fillQuad([[-1.04, ly], [-1.20, ly], [-1.20, ly + 0.022], [-1.04, ly + 0.022]], '#15171a');
      }

      ctx.restore();
    };

    drawSide(leftPx, leftPy, 0, 676);
    drawSide(rightPx, rightPy, 680, 676);

    // --- Top Plan View (py in [1360..1916]) ---
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 1360, ATLAS, 556);
    ctx.clip();

    ctx.fillStyle = ALPINE_WHITE;
    ctx.fillRect(0, 1360, ATLAS, 556);

    const fillTopQuad = (pts: [number, number][], color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(topPx(pts[0][1]), topPy(pts[0][0]));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(topPx(pts[i][1]), topPy(pts[i][0]));
      ctx.closePath();
      ctx.fill();
    };

    // Bold Audi Sport HB diagonal stripes sweeping dynamically across the bonnet & front blister shoulders
    // Symmetrical V-chevron / bold offset diagonal rally nose treatment
    const topBand = (zAtRight: number, width: number, slantX: number, color: string) => {
      fillTopQuad(
        [
          [-0.96, zAtRight],
          [-0.96, zAtRight - width],
          [0.96, zAtRight - width + slantX],
          [0.96, zAtRight + slantX],
        ],
        color,
      );
    };
    topBand(1.94, 0.25, -0.46, RALLY_YELLOW);
    topBand(1.69, 0.17, -0.46, TECH_GREY);
    topBand(1.52, 0.20, -0.46, CHARCOAL);
    // Crisp red Audi Sport rhombus accent on left front bonnet corner
    fillTopQuad(
      [
        [0.46, 1.32],
        [0.46, 1.24],
        [0.64, 1.19],
        [0.64, 1.27],
      ],
      AUDI_RED,
    );

    // Matching diagonal stripes continuing seamlessly across rear widebody box fender top shelves (exact y = 0.82 parity with side slash!)
    for (const s of [-1, 1]) {
      const xIn = s * 0.72;
      const xOut = s * 0.96;
      fillTopQuad([[xIn, -0.34], [xOut, -0.34], [xOut, -0.68], [xIn, -0.68]], RALLY_YELLOW);
      fillTopQuad([[xIn, -0.68], [xOut, -0.68], [xOut, -0.93], [xIn, -0.93]], TECH_GREY);
      fillTopQuad([[xIn, -0.93], [xOut, -0.93], [xOut, -1.24], [xIn, -1.24]], CHARCOAL);
      // Matching front fender shelf stripe continuation ahead of front arch
      fillTopQuad([[xIn, 1.72], [xOut, 1.72], [xOut, 1.50], [xIn, 1.50]], RALLY_YELLOW);
      fillTopQuad([[xIn, 1.50], [xOut, 1.50], [xOut, 1.36], [xIn, 1.36]], TECH_GREY);
      fillTopQuad([[xIn, 1.36], [xOut, 1.36], [xOut, 1.20], [xIn, 1.20]], CHARCOAL);
    }

    // Crisp yellow/grey/black accent pinstripes running cleanly down roof edges
    for (const s of [-1, 1]) {
      fillTopQuad([[s * 0.44, 0.24], [s * 0.50, 0.24], [s * 0.50, -0.84], [s * 0.44, -0.84]], RALLY_YELLOW);
      fillTopQuad([[s * 0.50, 0.24], [s * 0.55, 0.24], [s * 0.55, -0.84], [s * 0.50, -0.84]], TECH_GREY);
      fillTopQuad([[s * 0.55, 0.24], [s * 0.60, 0.24], [s * 0.60, -0.84], [s * 0.55, -0.84]], CHARCOAL);
    }

    // Classic White Rallye de Portugal Bonnet Competition Plate ("5"), readable from front!
    const bx0 = topPx(0.95);
    const bx1 = topPx(1.37);
    const by0 = topPy(0.24);
    const by1 = topPy(-0.24);
    ctx.save();
    ctx.translate((bx0 + bx1) / 2, (by0 + by1) / 2);
    ctx.rotate(-Math.PI / 2);
    const bpw = by1 - by0;
    const bph = bx1 - bx0;
    ctx.fillStyle = '#fbfbf8';
    ctx.fillRect(-bpw / 2, -bph / 2, bpw, bph);
    ctx.strokeStyle = '#1e2022';
    ctx.lineWidth = 4;
    ctx.strokeRect(-bpw / 2 + 2, -bph / 2 + 2, bpw - 4, bph - 4);
    const bhdr = bph * 0.24;
    ctx.fillStyle = '#163a70';
    ctx.fillRect(-bpw / 2 + 4, -bph / 2 + 4, bpw - 8, bhdr);
    lettering(ctx, 'RALLYE DE PORTUGAL', '700 11px', '#f8f9fc', 0, -bph / 2 + 4 + bhdr * 0.52, undefined, bpw - 12);
    lettering(ctx, '5', '900 84px', '#111316', 0, -bph / 2 + bhdr + (bph - bhdr) * 0.55);
    ctx.restore();

    ctx.restore();
  }, { anisotropy: 16 });
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Paired linear PBR finish map for the 1985 Sport Quattro S1 livery atlas:
 * - R channel (`clearcoatMap`): 1.0 on glossy Alpine White & Rally Yellow body paint panels,
 *   ~0.28 on satin vinyl rally stripes/decals/number plates, ~0.04 on matte Kevlar rocker sill & louvers.
 * - G channel (`roughnessMap`): ~0.20 on glossy body panels, ~0.50 on satin rally decals, ~0.88 on matte rocker trim.
 */
function createQuattroFinishMap(): THREE.Texture {
  const GLOSS_PAINT = 'rgb(255, 50, 0)';
  const SATIN_DECAL = 'rgb(72, 128, 0)';
  const MATTE_TRIM = 'rgb(12, 224, 0)';

  const tex = safeCanvasTexture(ATLAS, ATLAS, [255, 50, 0, 255], (ctx) => {
    // Base glossy automotive clearcoat across Alpine White & Rally Yellow painted body panels
    ctx.fillStyle = GLOSS_PAINT;
    ctx.fillRect(0, 0, ATLAS, ATLAS);

    // Bottom swatch strip (py 1920..2048): white & yellow glossy; grey satin; charcoal matte
    ctx.fillStyle = GLOSS_PAINT;
    ctx.fillRect(0, 1920, 1024, 128);
    ctx.fillStyle = SATIN_DECAL;
    ctx.fillRect(1024, 1920, 512, 128);
    ctx.fillStyle = MATTE_TRIM;
    ctx.fillRect(1536, 1920, 512, 128);

    const drawSide = (zToX: (z: number) => number, yToY: (y: number) => number, clipTop: number, clipH: number) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, clipTop, ATLAS, clipH);
      ctx.clip();

      const fillQuad = (pts: [number, number][], color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(zToX(pts[0][0]), yToY(pts[0][1]));
        for (let i = 1; i < pts.length; i++) ctx.lineTo(zToX(pts[i][0]), yToY(pts[i][1]));
        ctx.closePath();
        ctx.fill();
      };

      const slash = (zFrontAtBot: number, width: number, yBot: number, yTop: number, slant: number, color: string) => {
        const dz = slant * (yTop - yBot);
        fillQuad(
          [
            [zFrontAtBot, yBot],
            [zFrontAtBot - width, yBot],
            [zFrontAtBot - width + dz, yTop],
            [zFrontAtBot + dz, yTop],
          ],
          color,
        );
      };

      // Matte charcoal-black protective lower Kevlar rocker/sill band
      fillQuad([[2.14, 0.14], [-2.12, 0.14], [-2.12, 0.278], [2.14, 0.278]], MATTE_TRIM);

      // Satin vinyl rally stripes (tech grey, charcoal & red rhombus) contrasting against glossy white/yellow panels
      const slant = -0.68;
      slash(-0.28, 0.25, 0.24, 1.44, slant, SATIN_DECAL);
      slash(-0.53, 0.31, 0.24, 1.44, slant, SATIN_DECAL);
      slash(-0.87, 0.085, 0.36, 0.78, slant, SATIN_DECAL);

      // Rear wing endplate grey/charcoal lower diagonal vinyl & wordmark
      slash(-1.46, 0.08, 0.90, 1.42, -0.58, SATIN_DECAL);
      slash(-1.38, 0.08, 0.90, 1.42, -0.58, SATIN_DECAL);

      // Front box-fender grey/charcoal vinyl stripes
      slash(1.82, 0.14, 0.20, 0.86, -0.55, SATIN_DECAL);
      slash(1.68, 0.16, 0.20, 0.86, -0.55, SATIN_DECAL);
      fillQuad([[2.14, 0.50], [1.86, 0.50], [1.86, 0.88], [2.14, 0.88]], GLOSS_PAINT);

      // Satin vinyl door competition number plate "5"
      const x0 = Math.min(zToX(0.34), zToX(-0.24));
      const x1 = Math.max(zToX(0.34), zToX(-0.24));
      const yTopPlate = yToY(0.835);
      const yBotPlate = yToY(0.395);
      ctx.fillStyle = SATIN_DECAL;
      ctx.fillRect(x0, yTopPlate, x1 - x0, yBotPlate - yTopPlate);

      // Matte beltline trim & rear-quarter louver shadow vents
      fillQuad([[0.56, 0.888], [-0.56, 0.888], [-0.56, 0.905], [0.56, 0.905]], MATTE_TRIM);
      for (let i = 0; i < 4; i++) {
        const ly = 0.97 + i * 0.044;
        fillQuad([[-1.04, ly], [-1.20, ly], [-1.20, ly + 0.022], [-1.04, ly + 0.022]], MATTE_TRIM);
      }
      ctx.restore();
    };

    drawSide(leftPx, leftPy, 0, 676);
    drawSide(rightPx, rightPy, 680, 676);

    // Top Plan View: satin vinyl bonnet stripes, roof pinstripes & bonnet competition plate "5"
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 1360, ATLAS, 556);
    ctx.clip();

    const fillTopQuad = (pts: [number, number][], color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(topPx(pts[0][1]), topPy(pts[0][0]));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(topPx(pts[i][1]), topPy(pts[i][0]));
      ctx.closePath();
      ctx.fill();
    };

    const topBand = (zAtRight: number, width: number, slantX: number, color: string) => {
      fillTopQuad(
        [
          [-0.96, zAtRight],
          [-0.96, zAtRight - width],
          [0.96, zAtRight - width + slantX],
          [0.96, zAtRight + slantX],
        ],
        color,
      );
    };
    topBand(1.69, 0.17, -0.46, SATIN_DECAL);
    topBand(1.52, 0.20, -0.46, SATIN_DECAL);
    fillTopQuad([[0.46, 1.32], [0.46, 1.24], [0.64, 1.19], [0.64, 1.27]], SATIN_DECAL);

    for (const s of [-1, 1]) {
      const xIn = s * 0.72;
      const xOut = s * 0.96;
      fillTopQuad([[xIn, -0.68], [xOut, -0.68], [xOut, -0.93], [xIn, -0.93]], SATIN_DECAL);
      fillTopQuad([[xIn, -0.93], [xOut, -0.93], [xOut, -1.24], [xIn, -1.24]], SATIN_DECAL);
      fillTopQuad([[xIn, 1.50], [xOut, 1.50], [xOut, 1.36], [xIn, 1.36]], SATIN_DECAL);
      fillTopQuad([[xIn, 1.36], [xOut, 1.36], [xOut, 1.20], [xIn, 1.20]], SATIN_DECAL);
      fillTopQuad([[s * 0.50, 0.24], [s * 0.55, 0.24], [s * 0.55, -0.84], [s * 0.50, -0.84]], SATIN_DECAL);
      fillTopQuad([[s * 0.55, 0.24], [s * 0.60, 0.24], [s * 0.60, -0.84], [s * 0.55, -0.84]], SATIN_DECAL);
    }

    // Bonnet satin competition number plate "5"
    const bx0 = topPx(0.95);
    const bx1 = topPx(1.37);
    const by0 = topPy(0.24);
    const by1 = topPy(-0.24);
    ctx.fillStyle = SATIN_DECAL;
    ctx.fillRect(Math.min(bx0, bx1), Math.min(by0, by1), Math.abs(bx1 - bx0), Math.abs(by1 - by0));

    ctx.restore();
  }, { linear: true, anisotropy: 16 });
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function neutralNormalTex(wrap = false): THREE.DataTexture {
  const data = new Uint8Array([
    128, 128, 255, 255, 128, 128, 255, 255,
    128, 128, 255, 255, 128, 128, 255, 255,
  ]);
  const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function cloneTex(src: THREE.Texture, repeatX: number, repeatY: number): THREE.Texture {
  const c = src.clone();
  c.colorSpace = src.colorSpace;
  c.wrapS = src.wrapS;
  c.wrapT = src.wrapT;
  c.minFilter = src.minFilter;
  c.magFilter = src.magFilter;
  c.generateMipmaps = src.generateMipmaps;
  c.anisotropy = src.anisotropy;
  c.repeat.set(repeatX, repeatY);
  c.needsUpdate = true;
  return c;
}

function clonePbr(set: PbrSet, repeatX: number, repeatY: number): PbrSet {
  return {
    map: cloneTex(set.map, repeatX, repeatY),
    normalMap: cloneTex(set.normalMap, repeatX, repeatY),
    roughnessMap: cloneTex(set.roughnessMap, repeatX, repeatY),
    ...(set.metalnessMap ? { metalnessMap: cloneTex(set.metalnessMap, repeatX, repeatY) } : {}),
  };
}

/**
 * Paired 2048x2048 tangent-space bodywork normal map for the 1985 Audi Sport Quattro S1 E2:
 * - Exact 1:1 coordinate parity with `createQuattroLivery()` via leftPx/leftPy/rightPx/rightPy/topPx/topPy
 * - Recessed panel seam bevels (doors, bonnet, boot, bumper joins, beltline trim, C-pillar louvers)
 * - Group B Kevlar box-fender arch-flare rivet/bolt dimples along front & rear widebody flares
 * - Subtle Kevlar basket-weave relief along lower charcoal sills & front air dam
 * - Bonnet cooling louver recessed slots & Dzus quick-release fastener rings
 */
function createQuattroNormalMap(): THREE.Texture {
  if (typeof document === 'undefined') return neutralNormalTex(false);
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS;
  canvas.height = ATLAS;
  const ctx = canvas.getContext('2d');
  if (!ctx) return neutralNormalTex(false);

  // Neutral mid-height base (128 = flat)
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, ATLAS, ATLAS);

  // Subtle woven Kevlar relief tile pattern helper
  const fillKevlarRelief = (x: number, y: number, w: number, h: number) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    const cell = 6;
    const x0 = Math.floor(x / cell) * cell;
    const y0 = Math.floor(y / cell) * cell;
    for (let py = y0; py < y + h; py += cell) {
      const row = (py / cell) | 0;
      for (let px = x0; px < x + w; px += cell) {
        const col = (px / cell) | 0;
        const warp = (((col >> 1) + (row >> 1)) & 1) === 0;
        ctx.fillStyle = warp ? '#8f8f8f' : '#707070';
        ctx.fillRect(px, py, cell - 1, cell - 1);
      }
    }
    ctx.restore();
  };

  // Subtle Kevlar relief on charcoal swatch strip (py 1920..2048, px 1536..2048)
  fillKevlarRelief(1536, 1920, 512, 128);

  const drawRivet = (cx: number, cy: number, r = 4.2) => {
    // Recessed pocket bevel
    ctx.fillStyle = '#383838';
    ctx.beginPath();
    ctx.arc(cx, cy, r + 1.6, 0, Math.PI * 2);
    ctx.fill();
    // Raised domed rivet/bolt head
    ctx.fillStyle = '#b4b4b4';
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2);
    ctx.fill();
  };

  const drawDzus = (cx: number, cy: number, r = 9) => {
    // Recessed circular Dzus mounting cup
    ctx.fillStyle = '#404040';
    ctx.beginPath();
    ctx.arc(cx, cy, r + 2, 0, Math.PI * 2);
    ctx.fill();
    // Raised circular washer collar
    ctx.strokeStyle = '#b6b6b6';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 1.5, 0, Math.PI * 2);
    ctx.stroke();
    // Center fastener button + screwdriver slot
    ctx.fillStyle = '#a4a4a4';
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.48, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#242424';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.38, cy - r * 0.16);
    ctx.lineTo(cx + r * 0.38, cy + r * 0.16);
    ctx.stroke();
  };

  const strokeBevelSeam = (pts: [number, number][], width = 3.2) => {
    if (pts.length < 2) return;
    // Soft raised metallic sheet edge lip around seam
    ctx.strokeStyle = '#969696';
    ctx.lineWidth = width + 5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
    // Deep recessed shut-line groove
    ctx.strokeStyle = '#262626';
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
  };

  const drawSide = (zToX: (z: number) => number, yToY: (y: number) => number, clipTop: number, clipH: number) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, clipTop, ATLAS, clipH);
    ctx.clip();

    // 1. Subtle Kevlar weave relief along lower charcoal sills & front air dam
    const sillX0 = Math.min(zToX(2.14), zToX(-2.12));
    const sillX1 = Math.max(zToX(2.14), zToX(-2.12));
    fillKevlarRelief(sillX0, yToY(0.278), sillX1 - sillX0, yToY(0.14) - yToY(0.278));

    const damX0 = Math.min(zToX(2.14), zToX(1.74));
    const damX1 = Math.max(zToX(2.14), zToX(1.74));
    fillKevlarRelief(damX0, yToY(0.50), damX1 - damX0, yToY(0.18) - yToY(0.50));

    // 2. Recessed panel seam bevels (door, front/rear bumper joins, beltline trim, C-pillar louvers)
    strokeBevelSeam(
      [
        [zToX(0.54), yToY(0.89)],
        [zToX(0.54), yToY(0.285)],
        [zToX(-0.52), yToY(0.285)],
        [zToX(-0.52), yToY(0.89)],
      ],
      3.4,
    );
    // Front bumper / air-dam join seam & front fender nose join
    strokeBevelSeam(
      [
        [zToX(1.88), yToY(0.28)],
        [zToX(1.88), yToY(0.515)],
        [zToX(1.98), yToY(0.515)],
      ],
      3.0,
    );
    // Rear bumper join seam
    strokeBevelSeam(
      [
        [zToX(-1.86), yToY(0.28)],
        [zToX(-1.86), yToY(0.52)],
        [zToX(-2.06), yToY(0.52)],
      ],
      3.0,
    );
    // Ur-Quattro beltline trim molding crease
    strokeBevelSeam(
      [
        [zToX(0.56), yToY(0.896)],
        [zToX(-0.56), yToY(0.896)],
      ],
      2.6,
    );
    // Subtle raised door number plate edge step ("5")
    const px0 = Math.min(zToX(0.34), zToX(-0.24));
    const px1 = Math.max(zToX(0.34), zToX(-0.24));
    const py0 = yToY(0.835);
    const py1 = yToY(0.395);
    ctx.strokeStyle = '#909090';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(px0, py0, px1 - px0, py1 - py0);

    // Recessed C-pillar louver extraction slots
    for (let i = 0; i < 4; i++) {
      const ly = 0.97 + i * 0.044;
      const lx0 = Math.min(zToX(-1.04), zToX(-1.20));
      const lx1 = Math.max(zToX(-1.04), zToX(-1.20));
      const topY = yToY(ly + 0.022);
      const botY = yToY(ly);
      ctx.fillStyle = '#323232';
      ctx.fillRect(lx0, topY, lx1 - lx0, botY - topY);
      ctx.fillStyle = '#a2a2a2';
      ctx.fillRect(lx0, topY - 2, lx1 - lx0, 2);
    }

    // 3. Group B Kevlar box-fender arch-flare rivet/bolt dimples (front & rear widebody flares)
    // Front box-arch upper shoulder crease + rivets
    strokeBevelSeam(
      [
        [zToX(0.61), yToY(0.768)],
        [zToX(1.78), yToY(0.752)],
      ],
      2.2,
    );
    for (let i = 0; i <= 7; i++) {
      const z = 0.66 + (i / 7) * 1.08;
      drawRivet(zToX(z), yToY(0.742 - i * 0.002), 3.8);
    }
    // Front wheel-arch perimeter flare bolts (centered around front axle z ≈ 1.19, y ≈ 0.36)
    for (let i = 0; i <= 8; i++) {
      const ang = (i / 8) * Math.PI;
      const z = 1.19 + Math.cos(ang) * 0.445;
      const y = 0.36 + Math.sin(ang) * 0.435;
      if (y > 0.28 && y < 0.78) drawRivet(zToX(z), yToY(y), 3.6);
    }

    // Rear box-arch upper shoulder crease + rivets
    strokeBevelSeam(
      [
        [zToX(-0.60), yToY(0.782)],
        [zToX(-1.88), yToY(0.788)],
      ],
      2.2,
    );
    for (let i = 0; i <= 8; i++) {
      const z = -0.64 - (i / 8) * 1.20;
      drawRivet(zToX(z), yToY(0.756 + i * 0.001), 3.8);
    }
    // Rear wheel-arch perimeter flare bolts (centered around rear axle z ≈ -1.034, y ≈ 0.36)
    for (let i = 0; i <= 8; i++) {
      const ang = (i / 8) * Math.PI;
      const z = -1.034 + Math.cos(ang) * 0.445;
      const y = 0.36 + Math.sin(ang) * 0.435;
      if (y > 0.28 && y < 0.79) drawRivet(zToX(z), yToY(y), 3.6);
    }

    // Rear bi-plane wing endplate mounting bolts & leading bevel
    for (const [wz, wy] of [
      [-1.78, 1.33], [-1.92, 1.345], [-2.01, 1.355],
      [-1.72, 1.085], [-1.85, 1.095], [-1.93, 1.102],
      [-1.58, 0.945], [-1.82, 0.945], [-2.01, 0.945],
    ]) {
      drawRivet(zToX(wz), yToY(wy), 3.5);
    }

    ctx.restore();
  };

  drawSide(leftPx, leftPy, 0, 676);
  drawSide(rightPx, rightPy, 680, 676);

  // --- Top Plan View (py in [1360..1916]) ---
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 1360, ATLAS, 556);
  ctx.clip();

  // Bonnet shut-line perimeter bevel
  strokeBevelSeam(
    [
      [topPx(0.84), topPy(0.66)],
      [topPx(1.88), topPy(0.66)],
      [topPx(1.94), topPy(0.58)],
      [topPx(1.95), topPy(0)],
      [topPx(1.94), topPy(-0.58)],
      [topPx(1.88), topPy(-0.66)],
      [topPx(0.84), topPy(-0.66)],
    ],
    3.4,
  );
  // Rear boot / engine lid shut-line bevel
  strokeBevelSeam(
    [
      [topPx(-1.46), topPy(0.64)],
      [topPx(-1.94), topPy(0.64)],
      [topPx(-1.94), topPy(-0.64)],
      [topPx(-1.46), topPy(-0.64)],
    ],
    3.2,
  );

  // Roof rain gutter channels
  for (const s of [-1, 1]) {
    strokeBevelSeam(
      [
        [topPx(0.24), topPy(s * 0.48)],
        [topPx(-0.84), topPy(s * 0.48)],
      ],
      2.4,
    );
  }

  // Bonnet cooling louver recessed slots (3 banks × 5 angled slots)
  for (const bx of [-0.36, 0, 0.36]) {
    const halfW = bx === 0 ? 0.115 : 0.095;
    const x0 = topPx(1.54);
    const x1 = topPx(1.82);
    const y0 = topPy(bx + halfW);
    const y1 = topPy(bx - halfW);
    // Outer louver frame recess
    ctx.fillStyle = '#525252';
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeStyle = '#9c9c9c';
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    // 5 crisp recessed louver slot channels + raised leading lips
    for (let k = 0; k < 5; k++) {
      const lz = 1.57 + k * 0.055;
      const sx = topPx(lz);
      ctx.fillStyle = '#1e1e1e';
      ctx.fillRect(sx - 5, y0 + 4, 9, y1 - y0 - 8);
      ctx.fillStyle = '#b8b8b8';
      ctx.fillRect(sx + 4, y0 + 4, 4, y1 - y0 - 8);
    }
  }

  // Twin rear bonnet NACA duct recessed pockets
  for (const s of [-1, 1]) {
    const nx = s * 0.43;
    ctx.fillStyle = '#404040';
    ctx.beginPath();
    ctx.moveTo(topPx(1.37), topPy(nx + 0.045));
    ctx.lineTo(topPx(1.37), topPy(nx - 0.045));
    ctx.lineTo(topPx(1.07), topPy(nx - 0.095));
    ctx.lineTo(topPx(1.07), topPy(nx + 0.095));
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#a4a4a4';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  // Dzus quick-release fastener rings (4 bonnet corners + 2 rear boot corners)
  for (const s of [-1, 1]) {
    drawDzus(topPx(1.85), topPy(s * 0.54), 8.5);
    drawDzus(topPx(0.94), topPy(s * 0.58), 7.5);
    drawDzus(topPx(-1.86), topPy(s * 0.52), 7.5);
  }

  // Top-shelf Kevlar box-fender rivet rows (front & rear widebody shelves)
  for (const s of [-1, 1]) {
    for (let i = 0; i <= 6; i++) {
      drawRivet(topPx(0.66 + (i / 6) * 1.04), topPy(s * 0.77), 3.6);
      drawRivet(topPx(-0.64 - (i / 6) * 1.18), topPy(s * 0.77), 3.6);
    }
  }

  ctx.restore();

  const normalMap = bakeNormalFromCanvas(canvas, 2.2, false);
  normalMap.wrapS = normalMap.wrapT = THREE.ClampToEdgeWrapping;
  return normalMap;
}

/**
 * Pure-JS baked tangent-space Fresnel glass fluting normal map for 1980s H4/Cibie headlights
 * and period fluted polycarbonate Audi taillight lenses.
 */
function createFlutedLensNormalMap(kind: 'headlight' | 'taillight'): THREE.DataTexture {
  const size = 128;
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    const dy = v - 0.5;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const dx = u - 0.5;
      const r = Math.hypot(dx, dy);
      if (kind === 'headlight') {
        // Crisp vertical halogen prism flutes + subtle central Fresnel bullseye rings
        const verticalFlutes = 0.5 + 0.5 * Math.sin(u * Math.PI * 30);
        const fresnelMask = 1 - smoothstep(0.18, 0.36, r);
        const fresnelRings = 0.5 + 0.5 * Math.sin(r * Math.PI * 26);
        const horizSplit = Math.abs(v - 0.5) < 0.025 ? -0.22 : 0;
        height[y * size + x] = clamp01(0.52 + (verticalFlutes - 0.5) * 0.58 + (fresnelRings - 0.5) * 0.34 * fresnelMask + horizSplit);
      } else {
        // 1980s Audi horizontal ribbed + fine vertical prismatic diffuser lens
        const horizRibs = 0.5 + 0.5 * Math.sin(v * Math.PI * 24);
        const vertPrisms = 0.5 + 0.5 * Math.sin(u * Math.PI * 44);
        height[y * size + x] = clamp01(0.5 + (horizRibs - 0.5) * 0.56 + (vertPrisms - 0.5) * 0.28);
      }
    }
  }
  const tex = bakeNormalMap(height, size, size, kind === 'headlight' ? 2.4 : 2.1, true);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * Procedural 1985 Group B Michelin gravel rally tyre maps (1024x512 atlas):
 * - Left half [0..512]: vulcanized sidewall disc with shoulder buttresses, curb ribs & embossed stencil lettering
 * - Right half [512..1024]: full-circumference chunky directional chevron gravel tread blocks
 * Includes paired albedo, roughnessMap, and baked tangent-space normalMap!
 */
function createRallyTyreMaps(): { map: THREE.Texture; roughnessMap: THREE.Texture; normalMap: THREE.Texture } {
  const W = 1024;
  const H = 512;
  const cx = 256;
  const cy = 256;
  const R = 226;

  const drawArcText = (
    ctx: CanvasRenderingContext2D,
    text: string,
    radius: number,
    centerAngle: number,
    stepRad: number,
    color: string,
    sizePx: number,
  ) => {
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

  // Shared chunky directional gravel tread block geometry drawn across right half [512..1024] × [0..512]
  const drawGravelTread = (
    ctx: CanvasRenderingContext2D,
    grooveColor: string,
    blockColor: string,
    lugHighlight: string,
  ) => {
    ctx.fillStyle = grooveColor;
    ctx.fillRect(512, 0, 512, H);

    const rows = 20;
    const rowH = H / rows;
    const midX = 768;

    for (let r = -1; r <= rows; r++) {
      const y0 = r * rowH;
      // Left & right staggered directional chevron gravel blocks
      for (const s of [-1, 1]) {
        const yOff = s > 0 ? rowH * 0.45 : 0;
        // Outer shoulder chunky gravel lug
        ctx.fillStyle = blockColor;
        ctx.beginPath();
        ctx.moveTo(midX + s * 228, y0 + yOff + 2);
        ctx.lineTo(midX + s * 116, y0 + yOff + rowH * 0.28);
        ctx.lineTo(midX + s * 116, y0 + yOff + rowH * 0.88);
        ctx.lineTo(midX + s * 228, y0 + yOff + rowH * 0.72);
        ctx.closePath();
        ctx.fill();

        // Inner center directional block
        ctx.beginPath();
        ctx.moveTo(midX + s * 96, y0 + yOff + rowH * 0.22);
        ctx.lineTo(midX + s * 14, y0 + yOff + rowH * 0.46);
        ctx.lineTo(midX + s * 14, y0 + yOff + rowH * 1.02);
        ctx.lineTo(midX + s * 96, y0 + yOff + rowH * 0.84);
        ctx.closePath();
        ctx.fill();

        // Subtle crowned top edge on each tread block + diagonal gravel sipe cut
        ctx.strokeStyle = lugHighlight;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(midX + s * 212, y0 + yOff + rowH * 0.36);
        ctx.lineTo(midX + s * 130, y0 + yOff + rowH * 0.56);
        ctx.stroke();

        ctx.strokeStyle = grooveColor;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(midX + s * 184, y0 + yOff + rowH * 0.26);
        ctx.lineTo(midX + s * 158, y0 + yOff + rowH * 0.74);
        ctx.stroke();
      }
    }
  };

  const map = safeCanvasTexture(W, H, [24, 25, 28, 255], (ctx) => {
    ctx.fillStyle = '#151619';
    ctx.fillRect(0, 0, W, H);

    // Warm vulcanized rubber sidewall disc (#18191c)
    const grad = ctx.createRadialGradient(cx, cy, R * 0.56, cx, cy, R);
    grad.addColorStop(0, '#131417');
    grad.addColorStop(0.35, '#191a1d');
    grad.addColorStop(0.78, '#17181b');
    grad.addColorStop(1, '#141518');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    // Molded concentric sidewall protection ribs
    ctx.strokeStyle = '#202226';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.87, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#111215';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.67, 0, Math.PI * 2);
    ctx.stroke();

    // Rugged Group B shoulder buttress blocks along outer sidewall edge
    ctx.strokeStyle = '#101114';
    ctx.lineWidth = 5;
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * R * 0.89, cy + Math.sin(a) * R * 0.89);
      ctx.lineTo(cx + Math.cos(a) * R * 0.995, cy + Math.sin(a) * R * 0.995);
      ctx.stroke();
    }

    // Classic period white stencil "MICHELIN" & "TRX RALLY" sidewall lettering
    drawArcText(ctx, 'MICHELIN', R * 0.77, -Math.PI / 2, 0.105, '#d8d7d0', 22);
    drawArcText(ctx, 'MICHELIN', R * 0.77, Math.PI / 2, 0.105, '#d8d7d0', 22);
    drawArcText(ctx, 'TRX RALLY', R * 0.77, 0, 0.082, '#9a9b9e', 15);
    drawArcText(ctx, 'TRX RALLY', R * 0.77, Math.PI, 0.082, '#9a9b9e', 15);

    // Chunky gravel tread right half
    drawGravelTread(ctx, '#0e0f12', '#1f1f21', '#292826');
  }, { anisotropy: 12 });
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;

  const roughnessMap = safeCanvasTexture(W, H, [238, 238, 238, 255], (ctx) => {
    // Ultra-matte gravel tread (~0.95)
    ctx.fillStyle = 'rgb(242,242,242)';
    ctx.fillRect(0, 0, W, H);
    // Molded sidewall rubber (~0.90)
    const grad = ctx.createRadialGradient(cx, cy, 128, cx, cy, R);
    grad.addColorStop(0, 'rgb(232,232,232)');
    grad.addColorStop(0.65, 'rgb(228,228,228)');
    grad.addColorStop(1, 'rgb(242,242,242)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();
    // Deep gravel tread channels slightly rougher than scrubbed rubber block crowns
    drawGravelTread(ctx, 'rgb(250,250,250)', 'rgb(236,236,236)', 'rgb(226,226,226)');
  }, { linear: true, anisotropy: 8 });
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.ClampToEdgeWrapping;

  let normalMap: THREE.Texture = neutralNormalTex(false);
  if (typeof document !== 'undefined') {
    const hCanvas = document.createElement('canvas');
    hCanvas.width = W;
    hCanvas.height = H;
    const hctx = hCanvas.getContext('2d');
    if (hctx) {
      hctx.fillStyle = '#747474';
      hctx.fillRect(0, 0, W, H);
      // Raised vulcanized sidewall bulge
      const sGrad = hctx.createRadialGradient(cx, cy, R * 0.54, cx, cy, R);
      sGrad.addColorStop(0, '#5a5a5a');
      sGrad.addColorStop(0.45, '#8a8a8a');
      sGrad.addColorStop(0.84, '#7d7d7d');
      sGrad.addColorStop(1, '#4c4c4c');
      hctx.fillStyle = sGrad;
      hctx.beginPath();
      hctx.arc(cx, cy, R, 0, Math.PI * 2);
      hctx.fill();

      // Molded raised concentric sidewall ribs
      hctx.strokeStyle = '#bcbcbc';
      hctx.lineWidth = 4;
      hctx.beginPath();
      hctx.arc(cx, cy, R * 0.87, 0, Math.PI * 2);
      hctx.stroke();
      hctx.strokeStyle = '#a8a8a8';
      hctx.lineWidth = 3;
      hctx.beginPath();
      hctx.arc(cx, cy, R * 0.67, 0, Math.PI * 2);
      hctx.stroke();

      // Chunky raised shoulder buttress ribs around outer sidewall
      for (let i = 0; i < 36; i++) {
        const a = (i / 36) * Math.PI * 2;
        const aMid = ((i + 0.5) / 36) * Math.PI * 2;
        hctx.strokeStyle = '#242424';
        hctx.lineWidth = 5;
        hctx.beginPath();
        hctx.moveTo(cx + Math.cos(a) * R * 0.89, cy + Math.sin(a) * R * 0.89);
        hctx.lineTo(cx + Math.cos(a) * R * 0.995, cy + Math.sin(a) * R * 0.995);
        hctx.stroke();

        hctx.strokeStyle = '#c4c4c4';
        hctx.lineWidth = 7;
        hctx.beginPath();
        hctx.moveTo(cx + Math.cos(aMid) * R * 0.90, cy + Math.sin(aMid) * R * 0.90);
        hctx.lineTo(cx + Math.cos(aMid) * R * 0.985, cy + Math.sin(aMid) * R * 0.985);
        hctx.stroke();
      }

      // Embossed raised sidewall lettering matching albedo
      drawArcText(hctx, 'MICHELIN', R * 0.77, -Math.PI / 2, 0.105, '#dedede', 22);
      drawArcText(hctx, 'MICHELIN', R * 0.77, Math.PI / 2, 0.105, '#dedede', 22);
      drawArcText(hctx, 'TRX RALLY', R * 0.77, 0, 0.082, '#c8c8c8', 15);
      drawArcText(hctx, 'TRX RALLY', R * 0.77, Math.PI, 0.082, '#c8c8c8', 15);

      // Deep chunky directional gravel tread relief on right half
      drawGravelTread(hctx, '#141414', '#dcdcdc', '#f5f5f5');

      normalMap = bakeNormalFromCanvas(hCanvas, 2.8, false);
      normalMap.wrapS = normalMap.wrapT = THREE.ClampToEdgeWrapping;
    }
  }

  return { map, roughnessMap, normalMap };
}

/** Indexed 56-segment Group B gravel rally tyre geometry with planar sidewall (left half) vs circumferential tread (right half) UVs. */
function buildRallyTyreGeometry(r: number, rim: number, width: number): THREE.BufferGeometry {
  const h = width / 2;
  const profile: Point[] = [
    [rim, -h * 0.90],
    [rim + (r - rim) * 0.35, -h * 1.05],
    [r * 0.91, -h * 1.04],
    [r * 0.975, -h * 0.93],
    [r, -h * 0.78],
    [r, 0],
    [r, h * 0.78],
    [r * 0.975, h * 0.93],
    [r * 0.91, h * 1.04],
    [rim + (r - rim) * 0.35, h * 1.05],
    [rim, h * 0.90],
  ];
  const raw = ensureIndexed(
    new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), 56).rotateZ(-Math.PI / 2),
  );
  const pos = raw.attributes.position;
  const nor = raw.attributes.normal;
  const rawUv = raw.attributes.uv;
  const srcIdx = raw.index!;

  const outPos: number[] = [];
  const outNor: number[] = [];
  const outUv: number[] = [];
  const outIdx: number[] = [];
  const remap = new Map<number, number>();
  const sideScaleU = 226 / 1024;
  const sideScaleV = 226 / 512;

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
    const isSidewall = avgAbsX > h * 0.84 && avgR < r * 0.992 ? 1 : 0;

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
          outUv.push(0.25 + (pz / r) * sideScaleU * sign, 0.5 + (py / r) * sideScaleV);
        } else {
          const tx = clamp01(px / (2 * h) + 0.5);
          const circum = rawUv ? clamp01(rawUv.getX(orig)) : 0.5;
          outUv.push(0.53 + tx * 0.44, 0.01 + circum * 0.98);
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

function createRearPlateTexture(): THREE.Texture {
  return safeCanvasTexture(512, 128, [246, 246, 240, 255], (ctx) => {
    ctx.fillStyle = '#f6f6f0';
    ctx.fillRect(0, 0, 512, 128);
    ctx.strokeStyle = '#191b1e';
    ctx.lineWidth = 8;
    ctx.strokeRect(6, 6, 500, 116);
    // Small classic top rally strip
    ctx.fillStyle = '#163a70';
    ctx.fillRect(10, 10, 492, 22);
    lettering(ctx, 'AUDI SPORT · RALLYE DE PORTUGAL', '700 14px', '#f8f9fc', 256, 21);
    lettering(ctx, 'IN - NL 5', '800 72px', '#121417', 256, 78);
  }, { anisotropy: 8 });
}

// ---------------------------------------------------------------------------
// Geometry utilities (indexed-safe & zero-smear tri-zone atlas UV projection)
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

/**
 * Projects clean, distortion-free livery atlas UVs onto any indexed BufferGeometry in car coordinates.
 * Splits shared crease vertices ONLY across projection zone boundaries while preserving smooth normals.
 */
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

  const uvForZone = (zone: number, x: number, y: number, z: number): [number, number] => {
    if (zone === 0) return [pxToU(topPx(z)), pyToV(topPy(x))];
    if (zone === 1) return [pxToU(leftPx(z)), pyToV(leftPy(y))];
    if (zone === 2) return [pxToU(rightPx(z)), pyToV(rightPy(y))];
    return [(SWATCH.white[0] + SWATCH.white[2]) * 0.5, (SWATCH.white[1] + SWATCH.white[3]) * 0.5];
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
      if (fn.y > 0.72) zone = 0;
      else if (fn.y < -0.56) zone = 3;
      else if (Math.abs(fn.x) >= Math.abs(fn.z) * 0.42) zone = fn.x >= 0 ? 1 : 2;
      else zone = 3;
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

/** Bake a local position/rotation/scale into geometry before projecting world-car atlas UVs. */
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

export interface QuattroBuildContext {
  car: Vehicle;
  shell: THREE.Group;
  windows: readonly THREE.MeshPhysicalMaterial[];
  brakeLights: readonly THREE.MeshStandardMaterial[];
  headlights: readonly THREE.MeshStandardMaterial[];
  reverseLights: THREE.MeshStandardMaterial;
}

export interface QuattroWheelMaterials {
  rubber: THREE.MeshStandardMaterial;
  alloy: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  caliper: THREE.MeshStandardMaterial;
  hubNut: THREE.MeshStandardMaterial;
}

export interface QuattroBuildResult {
  interiorShell: Shell;
  wheelMaterials: QuattroWheelMaterials;
  buildWheel: (
    spin: THREE.Group,
    hub: THREE.Group,
    tire: TireSpec,
    side: number,
    discR: number,
  ) => THREE.MeshStandardMaterial;
}

/**
 * Builds the complete 1985 Audi Sport Quattro S1 (E2 / Rallye de Portugal) exterior into `ctx.shell`
 * (y = 0 on the road, +Z forward, +X left), ready for `merged()` and `Deformer`.
 */
export function buildQuattroExterior(ctx: QuattroBuildContext): QuattroBuildResult {
  const { car, shell, windows, brakeLights, headlights, reverseLights } = ctx;
  const { spec } = car;

  // --- Materials (photorealistic 1985 Group B rally contrast: glossy body vs satin decals vs matte Kevlar & PBR hardware) ---
  const liveryMap = createQuattroLivery();
  const finishMap = createQuattroFinishMap();
  const bodyNormalMap = createQuattroNormalMap();
  const paintFlakeNormal = cloneTex(microFlakeNormal(), 14, 14);
  const paint = mirrorStreet(
    enhanceCarPaint(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: liveryMap,
        normalMap: bodyNormalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        clearcoatNormalMap: paintFlakeNormal,
        clearcoatNormalScale: new THREE.Vector2(0.11, 0.11),
        roughnessMap: finishMap,
        clearcoatMap: finishMap,
        side: THREE.DoubleSide,
      }),
      { metalness: 0.12, roughness: 1.0, clearcoatRoughness: 0.055, envMapIntensity: 1.72, flopStrength: 0.35 },
    ),
  );

  // Shared PBR texture sets (cloned handles so cached module-level repeats stay untouched)
  const kevlarPbr = clonePbr(kevlarWeavePbr(), 5, 2);
  const kevlarMat = new THREE.MeshStandardMaterial({
    color: 0xa2a49e,
    map: kevlarPbr.map,
    normalMap: kevlarPbr.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: kevlarPbr.roughnessMap,
    roughness: 1.0,
    metalness: 0.06,
    envMapIntensity: 0.52,
  });

  const grillePbr = clonePbr(meshGrillePbr(), 3.5, 2.2);
  const meshMat = new THREE.MeshStandardMaterial({
    color: 0xcad0d8,
    map: grillePbr.map,
    normalMap: grillePbr.normalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: grillePbr.roughnessMap,
    roughness: 1.0,
    metalness: 0.56,
    envMapIntensity: 0.9,
  });

  const corePbr = clonePbr(meshGrillePbr(), 6.5, 2.4);
  const intercoolerCoreMat = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0xdce2ea,
      map: corePbr.map,
      normalMap: corePbr.normalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: corePbr.roughnessMap,
      roughness: 0.78,
      metalness: 0.82,
      envMapIntensity: 1.45,
    }),
  );

  const aluPbr = clonePbr(brushedMetalPbr('aluminum'), 2.5, 2.5);
  const brushedAluMat = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0xeaf0f6,
      map: aluPbr.map,
      normalMap: aluPbr.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughnessMap: aluPbr.roughnessMap,
      roughness: 1.0,
      metalness: 0.88,
      envMapIntensity: 1.58,
    }),
  );

  const titaniumPbr = clonePbr(brushedMetalPbr('titanium'), 2, 2);
  const siliconeBlueMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0x1552cc,
      roughness: 0.26,
      metalness: 0.04,
      clearcoat: 0.78,
      clearcoatRoughness: 0.10,
      envMapIntensity: 1.38,
    }),
  );

  const flutedHeadlightNormal = createFlutedLensNormalMap('headlight');
  const flutedTaillightNormal = createFlutedLensNormalMap('taillight');
  for (const hMat of headlights) {
    hMat.emissive.setHex(0xffe4a0);
    hMat.normalMap = flutedHeadlightNormal;
    hMat.normalScale = new THREE.Vector2(0.45, 0.45);
    hMat.needsUpdate = true;
  }
  for (const bMat of brakeLights) {
    bMat.normalMap = flutedTaillightNormal;
    bMat.normalScale = new THREE.Vector2(0.65, 0.65);
    bMat.needsUpdate = true;
  }

  const black = new THREE.MeshStandardMaterial({ color: 0x131518, roughness: 0.88, metalness: 0.02, envMapIntensity: 0.42 });
  const satinTrim = new THREE.MeshStandardMaterial({ color: 0x1c1e23, roughness: 0.52, metalness: 0.10, envMapIntensity: 0.72 });
  const liner = new THREE.MeshStandardMaterial({ color: 0x08090b, roughness: 0.96, metalness: 0.0, envMapIntensity: 0.22, side: THREE.DoubleSide });
  const gap = new THREE.MeshStandardMaterial({ color: 0x08090c, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.2 });
  const chrome = mirrorStreet(new THREE.MeshStandardMaterial({ color: 0xe2e5ea, metalness: 0.96, roughness: 0.14, envMapIntensity: 1.8 }));
  const exhaustMat = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0x9c948d,
      map: titaniumPbr.map,
      normalMap: titaniumPbr.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: titaniumPbr.roughnessMap,
      metalness: 0.91,
      roughness: 1.0,
      envMapIntensity: 1.5,
    }),
  );
  const exhaustBlueMat = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0x3b5896,
      emissive: 0x0a1530,
      emissiveIntensity: 0.16,
      metalness: 0.94,
      roughness: 0.16,
      envMapIntensity: 1.75,
    }),
  );
  const mirrorGlass = mirrorStreet(new THREE.MeshPhysicalMaterial({ color: 0xcfd6de, metalness: 0.95, roughness: 0.05, clearcoat: 1.0, clearcoatRoughness: 0.03, envMapIntensity: 1.95 }));
  const metal = new THREE.MeshStandardMaterial({ color: 0x8f949b, metalness: 0.86, roughness: 0.34, envMapIntensity: 1.25 });
  const mudflapRed = new THREE.MeshStandardMaterial({ color: 0xc81c1c, roughness: 0.80, metalness: 0.0, envMapIntensity: 0.42, side: THREE.DoubleSide });
  const amber = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xde6e0a,
      emissive: 0x6a2600,
      emissiveIntensity: 0.22,
      normalMap: flutedTaillightNormal,
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughness: 0.07,
      metalness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.8,
    }),
  );
  const smokedRear = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0x46080b,
      emissive: 0x260202,
      emissiveIntensity: 0.08,
      normalMap: flutedTaillightNormal,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughness: 0.06,
      metalness: 0.06,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.9,
    }),
  );
  const lampGlassClear = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xfff8eb,
      normalMap: flutedHeadlightNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.045,
      metalness: 0.03,
      ior: 1.52,
      reflectivity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 2.05,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
    }),
  );
  const tailGlassRuby = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0x5c080b,
      normalMap: flutedTaillightNormal,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughness: 0.055,
      metalness: 0.04,
      ior: 1.52,
      reflectivity: 1.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.9,
      transparent: true,
      opacity: 0.30,
      depthWrite: false,
    }),
  );
  const rearPlateMat = new THREE.MeshStandardMaterial({ map: createRearPlateTexture(), roughness: 0.42, metalness: 0.08 });

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
    ensureIndexed(geo);
    if (mat === paint && !geo.attributes.uv) stampSwatchUV(geo, SWATCH.white);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    shell.add(m);
    return m;
  };

  /** Straight cylindrical rod / tie-rod / chain link between two exact 3D points in car space. */
  const addRod = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    radius: number,
    mat: THREE.Material,
    panel: number,
    sides = 8,
  ) => {
    const va = new THREE.Vector3(a[0], a[1], a[2]);
    const vb = new THREE.Vector3(b[0], b[1], b[2]);
    const dir = vb.clone().sub(va);
    const len = dir.length();
    const geo = new THREE.CylinderGeometry(radius, radius, len, sides);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    const mid = va.add(vb).multiplyScalar(0.5);
    geo.applyMatrix4(new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)));
    const m = add(geo, mat);
    m.userData.panel = panel;
    return m;
  };

  // =========================================================================
  // 1. LOWER BODY LOFT (Boxy 1980s Sport Quattro wedge + Kevlar blister arches)
  // =========================================================================
  const front = 1.98;
  const back = -1.98;

  const deck = curve([
    [back, 0.905], [-1.72, 0.932], [-1.46, 0.955], [-0.85, 0.945], [0.78, 0.915],
    [1.10, 0.885], [1.45, 0.848], [1.75, 0.802], [1.92, 0.772], [front, 0.742],
  ]);
  const crest = curve([
    [back, 0.885], [-1.50, 0.915], [-0.60, 0.910], [0.55, 0.900],
    [0.95, 0.875], [1.40, 0.835], [1.78, 0.788], [front, 0.735],
  ]);
  const sill = curve([
    [back, 0.30], [-1.62, 0.245], [-1.20, 0.235], [1.02, 0.235], [1.56, 0.245], [front, 0.265],
  ]);
  // Signature boxy Kevlar blister wheel-arch flare profile (0 along flat doors, 1 across wide front/rear box arches)
  const flare = (z: number) => {
    const frontBox = smoothstep(0.55, 0.62, z) * (1 - 0.68 * smoothstep(1.78, front, z));
    const rearBox = smoothstep(-0.55, -0.62, z) * (1 - 0.14 * smoothstep(-1.86, back, z));
    return Math.max(frontBox, rearBox);
  };
  // Base Ur-Quattro waist width (0.812 m half-width along slab doors, tapering very slightly at nose/tail)
  const baseWidth = (z: number) => 0.812 - 0.028 * smoothstep(1.70, front, z) - 0.022 * smoothstep(-1.72, back, z);

  // Tall rally wheel-arch cutouts (ample gravel travel clearance for 0.325 m tyres + 0.14 m bump travel)
  const arches = [spec.front, spec.rear].map((a) => ({
    z: a.z,
    axle: a.tire.radius + 0.035,
    r: a.tire.radius + 0.072,
  }));
  const arch = (z: number) => {
    let y = 0;
    for (const a of arches) {
      const dz = Math.abs(z - a.z);
      if (dz < a.r) {
        // Subtle squared-off rally arch shoulder (slight superellipse crown)
        const u = dz / a.r;
        y = Math.max(y, a.axle + a.r * Math.pow(Math.max(0, 1 - Math.pow(u, 2.25)), 1 / 2.25));
      }
    }
    return y;
  };

  // Sharp 1980s German corner bevel rounding (tight 2.8 cm corner radius instead of bulbous curve)
  const rounding = (z: number) => {
    const t = Math.max(0, 1 - Math.min(front - z, z - back) / 0.028);
    return 0.028 * (1 - Math.sqrt(Math.max(0, 1 - t * t)));
  };

  // Longitudinal Z rings: dense around box-flare steps and wheel-arch cutouts
  let zs = [
    ...range(back, front, 136),
    ...[0.004, 0.012, 0.024].flatMap((d) => [back + d, front - d]),
    // Crisp Kevlar blister transition rings ahead of rear arch & behind front arch
    ...range(0.54, 0.64, 10),
    ...range(-0.64, -0.54, 10),
  ];
  const edges = arches.flatMap((a) => [a.z - a.r, a.z + a.r]);
  for (const a of arches) {
    for (let i = 0; i <= 28; i++) zs.push(a.z - Math.cos((i / 28) * Math.PI) * a.r);
    zs.push(a.z - a.r - 0.006, a.z + a.r + 0.006);
  }
  zs.sort((a, b) => a - b);
  zs = zs.filter(
    (z) =>
      edges.some((e) => Math.abs(z - e) < 1e-9 || Math.abs(Math.abs(z - e) - 0.006) < 1e-9) ||
      !edges.some((e) => Math.abs(z - e) < 0.011),
  );
  zs = zs.filter((z, i) => i === 0 || z - zs[i - 1] > (z > front - 0.04 || z < back + 0.04 ? 0.002 : 0.005));

  const lower = (z: number, cut = true): Point[] => {
    const r = rounding(z);
    const bw = baseWidth(z) - r;
    const f = flare(z);
    const fw = bw + 0.103 * f; // 0.915 m half-width across Group B box arches!
    const top = deck(z) - r;
    const c = crest(z) - r;
    const rise = Math.max(0.005, top - c);
    const shelfY = Math.min(c - 0.055, 0.775 + 0.025 * smoothstep(0.4, -1.4, z)) - r * 0.5;
    const bottom = Math.max(sill(z) + r, cut ? arch(z) : 0);

    // Side profile from bottom up to shelfY (crisp flat-slab 1980s German bodywork)
    const low = sill(z) + r;
    const span = Math.max(0.02, shelfY - low);
    const yAt = (t: number) => bottom + (shelfY - bottom) * t;
    const sideWidthAt = (y: number) => {
      const t = clamp01((y - low) / span);
      // Slight crisp rocker tuck at bottom, flat vertical box-arch wall, tight top corner
      const tuck = 1 - 0.032 * (1 - smoothstep(0, 0.16, t));
      const bevel = 1 - 0.006 * smoothstep(0.90, 1.0, t);
      return fw * tuck * bevel;
    };

    const y0 = yAt(0);
    const y1 = yAt(0.14);
    const y2 = yAt(0.32);
    const y3 = yAt(0.55);
    const y4 = yAt(0.78);
    const y5 = yAt(0.93);
    const y6 = shelfY;

    // Horizontal Kevlar blister shelf stepping crisply back in from fw to bw
    const sh1Y = shelfY + 0.011;
    const sh2Y = shelfY + 0.020;
    const sh3Y = shelfY + 0.030;
    const sh3X = bw + (fw - bw) * 0.04;

    // Upper body shoulder from shelf up to crisp beltline crest
    const midUpperY = (sh3Y + c) * 0.5;

    return [
      [sideWidthAt(y0), y0],
      [sideWidthAt(y1), y1],
      [sideWidthAt(y2), y2],
      [sideWidthAt(y3), y3],
      [sideWidthAt(y4), y4],
      [sideWidthAt(y5), y5],
      [fw * 0.992, y6],
      // Box blister flat top shelf
      [bw + (fw - bw) * 0.82, sh1Y],
      [bw + (fw - bw) * 0.44, sh2Y],
      [sh3X, sh3Y],
      // Crisp vertical upper flank to beltline crest
      [bw * 0.996, midUpperY],
      [bw * 0.978, c],
      // Flat-ish 1980s wedge bonnet / rear deck across to centerline
      [bw * 0.84, c + rise * 0.34],
      [bw * 0.64, c + rise * 0.60],
      [bw * 0.42, c + rise * 0.82],
      [bw * 0.20, c + rise * 0.95],
      [0, top],
    ];
  };

  // Very subtle crisp 1980s nose/tail plan chamfer (boxy Audi, not curved coupe)
  const bow = (x: number, z: number) => {
    const k = Math.min(1, Math.abs(x) / 0.9);
    return -0.055 * k ** 2.8 * smoothstep(1.74, front, z) + 0.04 * k ** 2.8 * smoothstep(-1.76, back, z);
  };

  const rawSkin = loft(zs, (z) => lower(z), bow);
  // Smooth arch-edge shading from un-cut body loft
  const whole = loft(zs, (z) => lower(z, false), bow);
  for (const [view, s] of [['left', 1], ['right', -1]] as const) {
    const plain = new Projector([whole], view);
    const { position, normal } = rawSkin.attributes;
    for (let i = 0; i < position.count; i++) {
      const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
      if (x * s < 0.72 || y > 0.77 || !arches.some((a) => Math.abs(z - a.z) < a.r + 0.045)) continue;
      const hit = plain.at(z, y);
      if (hit) normal.setXYZ(i, hit.n.x, hit.n.y, hit.n.z);
    }
  }
  const skin = projectAtlasUVs(rawSkin);

  // =========================================================================
  // 2. GLASSHOUSE LOFT (Steep Audi 80 windscreen, flat rally roof, Ur-Quattro C-pillars)
  // =========================================================================
  const roof = curve([
    [-1.52, 0.89], [-1.44, 0.96], [-1.18, 1.13], [-0.86, 1.315], [-0.72, 1.342],
    [-0.25, 1.348], [0.22, 1.335], [0.32, 1.295], [0.54, 1.115], [0.78, 0.915], [0.86, 0.85],
  ]);
  const cabin = (z: number): Point[] => {
    const base = 0.84;
    const h = Math.max(0.015, roof(z) - base);
    const taper = 1 - 0.055 * smoothstep(0.25, 0.86, z) - 0.065 * smoothstep(-0.75, -1.52, z);
    const xAt = (y: number) => (0.785 - 0.42 * Math.max(0, y - 0.88)) * taper;
    const side = (t: number, inset = 0): Point => {
      const y = base + h * t;
      return [Math.max(0.02, xAt(y) - inset), y];
    };
    const topX = Math.max(0.08, xAt(base + h));
    return [
      side(0),
      side(0.25),
      side(0.52),
      side(0.74),
      side(0.86, 0.008),
      side(0.93, 0.024),
      side(0.975, 0.062),
      [topX * 0.72, base + h * 0.990],
      [topX * 0.40, base + h * 0.997],
      [0, base + h],
    ];
  };
  const wrap = (x: number, z: number) => {
    const k = Math.min(1, Math.abs(x) / 0.78);
    return -0.11 * k * k * smoothstep(0.18, 0.86, z) + 0.10 * k * k * smoothstep(-0.70, -1.52, z);
  };

  const rawGlasshouse = loft(range(-1.52, 0.86, 108), cabin, wrap);
  add(clearCabin(skin, rawGlasshouse), paint).userData = { panel: 'skin', cabin: false };
  // The cabin's skin in finer steps, for close looks and clean edges round the windows
  const fine = (steps: number) => {
    const lining = (z: number) =>
      cabin(z).flatMap(([x, y], i, all): Point[] => {
        const [a, b] = all[i + 1] ?? [x, y];
        return i === all.length - 1 ? [[x, y]] : [0, 1 / 3, 2 / 3].map((t): Point => [x + (a - x) * t, y + (b - y) * t]);
      });
    return loft(range(-1.52, 0.86, steps), lining, wrap);
  };
  const openings = { screen: QUATTRO_SCREEN, rear: QUATTRO_REAR, side: QUATTRO_SIDE };
  add(cutOpenings(projectAtlasUVs(fine(108)), openings), paint).userData = { panel: 'skin', cabin: true };
  const interiorShell: Shell = { glasshouse: fine(180), paint, ...openings };

  // =========================================================================
  // 3. WINDOWS, BLACK RUBBER SEALS, B-PILLARS & WHITE RALLY ROOF SCOOP
  // =========================================================================
  const views = new Map<View, Projector>();
  const on = (view: View) => {
    if (!views.has(view)) views.set(view, new Projector([rawSkin, rawGlasshouse], view));
    return views.get(view)!;
  };
  const cabinSide = new Map((['top', 'left', 'right'] as const).map((v) => [v as View, new Projector([rawGlasshouse], v)]));

  const flat = (geo: THREE.BufferGeometry, mat: THREE.Material, panelOverride?: number, isCabin = false) => {
    if (!geo.index || geo.index.count === 0 || geo.attributes.position.count === 0) return;
    const m = add(geo, mat);
    m.castShadow = false;
    if (panelOverride !== undefined) {
      m.userData.panel = panelOverride;
    } else {
      const at = geo.boundingBox ?? (geo.computeBoundingBox(), geo.boundingBox!);
      const c = at.getCenter(new THREE.Vector3());
      m.userData.panel = quattroPanelAt(c.x, c.y, c.z);
    }
    if (isCabin) m.userData.cabin = true;
  };

  const [screenMat, rearGlassMat, leftGlassMat, rightGlassMat] = windows;
  const closed = (ring: Point[]) => [...ring, ring[0], ring[1]];

  flat(cabinSide.get('top')!.patch(QUATTRO_SCREEN, 0.004, { rings: 9, steps: 76 }), screenMat, -1, true);
  flat(cabinSide.get('top')!.patch(QUATTRO_REAR, 0.004, { rings: 9, steps: 76 }), rearGlassMat, -1, true);
  flat(cabinSide.get('top')!.ribbon(closed(QUATTRO_SCREEN), 0.026, 0.006, true), black, -1, true);
  flat(cabinSide.get('top')!.ribbon(closed(QUATTRO_REAR), 0.028, 0.006, true), black, -1, true);

  for (const s of [-1, 1]) {
    const view: View = s > 0 ? 'left' : 'right';
    const proj = cabinSide.get(view)!;
    flat(proj.patch(QUATTRO_SIDE, 0.004, { rings: 8, steps: 76 }), s > 0 ? leftGlassMat : rightGlassMat, -1, true);
    flat(proj.ribbon(closed(QUATTRO_SIDE), 0.024, 0.006, true), black, -1, true);
    // Flush matte-black B-pillar separating main door glass & rear quarter window
    flat(proj.ribbon([[-0.43, 0.932], [-0.43, 1.288]], 0.062, 0.007, false), black, -1, true);

    // Side-Window Polycarbonate Sliding Rally Vent Frame (projected flush on glass, hidden in cockpit!)
    const ventFrame: Point[] = [
      [0.14, 0.975],
      [-0.33, 0.975],
      [-0.33, 1.155],
      [0.14, 1.155],
      [0.14, 0.975],
      [-0.33, 0.975],
    ];
    flat(proj.ribbon(ventFrame, 0.014, 0.007, true), black, -1, true);
    // Vertical sliding panel divider rail
    flat(proj.ribbon([[-0.06, 0.975], [-0.06, 1.155]], 0.012, 0.008, false), black, -1, true);
    // Small polycarbonate thumb latch & rail handle proud of glass
    const latchHit = proj.at(-0.02, 1.065);
    if (latchHit) {
      const latch = add(
        new THREE.BoxGeometry(0.016, 0.044, 0.024),
        satinTrim,
        latchHit.p.x + s * 0.010,
        latchHit.p.y,
        latchHit.p.z,
      );
      latch.castShadow = false;
      latch.userData = { panel: -1, cabin: true };
    }
  }

  // Iconic White Rally Roof Air Scoop (mounted on front roof crown, hidden in cockpit)
  const scoopShape = new THREE.Shape();
  scoopShape.moveTo(0.24, 1.332);
  scoopShape.lineTo(0.24, 1.388);
  scoopShape.quadraticCurveTo(0.10, 1.402, -0.08, 1.365);
  scoopShape.lineTo(-0.20, 1.345);
  scoopShape.lineTo(0.24, 1.332);
  const scoopGeo = ensureIndexed(
    new THREE.ExtrudeGeometry(scoopShape, { depth: 0.24, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 2 }),
  );
  scoopGeo.rotateY(-Math.PI / 2).translate(0.12, 0, 0);
  stampSwatchUV(scoopGeo, SWATCH.white);
  add(scoopGeo, paint).userData = { panel: -1, cabin: true };
  // Dark front intake mouth of roof scoop
  add(new THREE.BoxGeometry(0.21, 0.036, 0.02), black, 0, 1.362, 0.242).userData = { panel: -1, cabin: true };

  // Twin Group B Rally Roof Antennas (slender whip rally radio antenna + stubby co-driver intercom aerial, cabin: true)
  const mainAntHit = cabinSide.get('top')!.at(0.14, -0.66);
  const mainAntY = mainAntHit ? mainAntHit.p.y : 1.345;
  add(new THREE.CylinderGeometry(0.016, 0.022, 0.016, 12), black, 0.14, mainAntY + 0.004, -0.66).userData = { panel: -1, cabin: true };
  add(new THREE.CylinderGeometry(0.009, 0.011, 0.032, 10), chrome, 0.14, mainAntY + 0.022, -0.666).userData = { panel: -1, cabin: true };
  const mainWhip = add(
    new THREE.CylinderGeometry(0.0018, 0.0042, 0.56, 8).translate(0, 0.28, 0),
    black,
    0.14,
    mainAntY + 0.028,
    -0.668,
  );
  mainWhip.rotation.x = -0.34;
  mainWhip.castShadow = false;
  mainWhip.userData = { panel: -1, cabin: true };

  const stubAntHit = cabinSide.get('top')!.at(-0.16, -0.58);
  const stubAntY = stubAntHit ? stubAntHit.p.y : 1.346;
  add(new THREE.CylinderGeometry(0.014, 0.019, 0.015, 12), black, -0.16, stubAntY + 0.004, -0.58).userData = { panel: -1, cabin: true };
  const stubWhip = add(
    new THREE.CylinderGeometry(0.0032, 0.0055, 0.19, 8).translate(0, 0.095, 0),
    satinTrim,
    -0.16,
    stubAntY + 0.012,
    -0.584,
  );
  stubWhip.rotation.x = -0.22;
  stubWhip.castShadow = false;
  stubWhip.userData = { panel: -1, cabin: true };

  // Twin black rally windscreen wipers resting on cowl
  for (const x of [-0.22, 0.26]) {
    const arm = add(new THREE.BoxGeometry(0.42, 0.012, 0.016), black, x, 0.935, 0.745);
    arm.rotation.y = 0.14;
    arm.userData = { panel: -1, cabin: true };
  }

  // =========================================================================
  // 4. BONNET COOLING LOUVERS, NACA INTAKE VENTS, SHUT LINES & HOOD PINS
  // =========================================================================
  // Bonnet shut lines
  flat(
    on('top').ribbon(
      [[0.66, 0.84], [0.66, 1.88], [0.58, 1.94], [0, 1.95], [-0.58, 1.94], [-0.66, 1.88], [-0.66, 0.84]],
      0.006,
      0.002,
      false,
    ),
    gap,
    PANEL.bonnet,
  );

  // 3 signature longitudinal front bonnet cooling louver boxes (center + left + right)
  for (const bx of [-0.36, 0, 0.36]) {
    const bw = bx === 0 ? 0.24 : 0.20;
    const hit = on('top').at(bx, 1.68);
    const by = hit ? hit.p.y : 0.812;
    const ventBase = add(new THREE.BoxGeometry(bw, 0.014, 0.27), black, bx, by + 0.002, 1.68);
    ventBase.rotation.x = 0.14;
    ventBase.userData.panel = PANEL.bonnet;
    for (let k = 0; k < 5; k++) {
      const lz = 1.57 + k * 0.055;
      const lHit = on('top').at(bx, lz);
      const slat = add(new THREE.BoxGeometry(bw - 0.018, 0.012, 0.022), satinTrim, bx, (lHit ? lHit.p.y : by) + 0.007, lz);
      slat.rotation.x = 0.38;
      slat.userData.panel = PANEL.bonnet;
    }
  }

  // Twin rear bonnet NACA / extractor ducts
  for (const s of [-1, 1]) {
    const nx = s * 0.43;
    const nacaOutline: Point[] = [
      [nx - 0.045, 1.37],
      [nx + 0.045, 1.37],
      [nx + 0.095, 1.07],
      [nx - 0.095, 1.07],
    ];
    flat(on('top').patch(nacaOutline, 0.004, { round: false, rings: 2, steps: 16 }), black, PANEL.bonnet);
    // Subtle dark extractor vanes inside NACA opening
    for (const vz of [1.14, 1.22, 1.30]) {
      flat(on('top').ribbon([[nx - 0.06, vz], [nx + 0.06, vz]], 0.016, 0.006, false), satinTrim, PANEL.bonnet);
    }
    // Chrome rally bonnet latch pins
    const pinHit = on('top').at(s * 0.54, 1.85);
    add(new THREE.CylinderGeometry(0.017, 0.017, 0.008, 16), chrome, s * 0.54, (pinHit ? pinHit.p.y : 0.785) + 0.005, 1.85).userData.panel = PANEL.bonnet;
  }

  // =========================================================================
  // 5. FRONT GRILLE, 4-RING CHROME AUDI BADGE, MAIN HEADLIGHTS & 4-LAMP CIBIE POD
  // =========================================================================
  // Recessed matte-black horizontal slatted grille (spans between twin headlights)
  add(new THREE.BoxGeometry(0.98, 0.21, 0.045), black, 0, 0.635, 1.972).userData.panel = -1;
  for (let i = 0; i < 5; i++) {
    add(new THREE.BoxGeometry(0.96, 0.011, 0.032), satinTrim, 0, 0.555 + i * 0.04, 1.988).userData.panel = -1;
  }
  // Thin chrome upper & lower Audi grille trim strips
  add(new THREE.BoxGeometry(1.0, 0.008, 0.022), chrome, 0, 0.738, 1.988).userData.panel = -1;
  add(new THREE.BoxGeometry(1.0, 0.008, 0.022), chrome, 0, 0.532, 1.988).userData.panel = -1;

  // Crisp 3D Silver Four-Ring Audi Emblem centered proudly on the black slatted grille!
  for (const rx of [-0.081, -0.027, 0.027, 0.081]) {
    add(new THREE.TorusGeometry(0.036, 0.0055, 10, 24), chrome, rx, 0.642, 2.004).userData.panel = -1;
  }

  // Twin recessed rectangular main headlights + translucent glass lenses + wrap-around amber corner turn signals
  for (const s of [-1, 1]) {
    const lampMat = headlights[s > 0 ? 1 : 0];
    // Dark recessed headlamp housing
    add(new THREE.BoxGeometry(0.25, 0.175, 0.05), black, s * 0.625, 0.635, 1.968).userData.panel = -1;
    // Internal chrome parabolic reflector surround
    add(new THREE.BoxGeometry(0.236, 0.160, 0.022), chrome, s * 0.625, 0.635, 1.976).userData.panel = -1;
    // Warm halogen backlit reflector emitter core + bright H4 halogen bulb center catching multi-mip bloom
    add(new THREE.BoxGeometry(0.222, 0.145, 0.026), lampMat, s * 0.625, 0.635, 1.984).userData.panel = -1;
    add(new THREE.SphereGeometry(0.028, 14, 10).scale(1.15, 0.85, 0.45), lampMat, s * 0.625, 0.635, 1.992).userData.panel = -1;
    // Outer translucent fluted glass headlamp lens cover
    const outerGlass = add(new THREE.BoxGeometry(0.234, 0.156, 0.012), lampGlassClear, s * 0.625, 0.635, 1.998);
    outerGlass.castShadow = false;
    outerGlass.userData.panel = -1;
    // Chrome divider trim
    add(new THREE.BoxGeometry(0.235, 0.008, 0.02), chrome, s * 0.625, 0.715, 1.988).userData.panel = -1;
    // Wrap-around amber turn-signal lens tucked cleanly flush into outer front fender corner
    add(new THREE.BoxGeometry(0.056, 0.148, 0.088), amber, s * 0.768, 0.634, 1.940).userData.panel = PANEL[s > 0 ? 'left wing' : 'right wing'];
  }

  // ICONIC 4-LAMP AUXILIARY ROUND CIBIE RALLY LIGHT POD across front bumper!
  // Sleek matte-black Kevlar/steel mounting bar sitting cleanly below the four-ring badge
  add(new THREE.BoxGeometry(0.96, 0.034, 0.085), kevlarMat, 0, 0.462, 2.020).userData.panel = PANEL['front bumper'];

  for (const cx of [-0.375, -0.138, 0.138, 0.375]) {
    const lampMat = headlights[cx > 0 ? 1 : 0];
    const outerTilt = cx * -0.13; // outer pair aims subtly into hairpins
    // Lower brushed-aluminum mounting stanchion bolting each Cibie bucket to the light bar
    add(new THREE.BoxGeometry(0.026, 0.036, 0.028), brushedAluMat, cx, 0.440, 2.024).userData.panel = PANEL['front bumper'];
    add(new THREE.CylinderGeometry(0.007, 0.007, 0.034, 8).rotateZ(Math.PI / 2), chrome, cx, 0.438, 2.024).userData.panel = PANEL['front bumper'];

    // All lamp sub-parts share the exact same pivot (cx, 0.502, 2.028) so outerTilt stays concentric
    const bucket = add(new THREE.CylinderGeometry(0.088, 0.072, 0.098, 24).rotateX(Math.PI / 2), black, cx, 0.502, 2.028);
    bucket.rotation.y = outerTilt;
    bucket.userData.panel = PANEL['front bumper'];
    const rearCap = add(
      new THREE.SphereGeometry(0.072, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(-Math.PI / 2).translate(0, 0, -0.046),
      black,
      cx,
      0.502,
      2.028,
    );
    rearCap.rotation.y = outerTilt;
    rearCap.userData.panel = PANEL['front bumper'];
    // Chrome bezel ring & inner parabolic reflector rim
    const bezel = add(new THREE.TorusGeometry(0.086, 0.0075, 10, 26).translate(0, 0, 0.052), chrome, cx, 0.502, 2.028);
    bezel.rotation.y = outerTilt;
    bezel.userData.panel = PANEL['front bumper'];
    // 4 Chrome Cibie stone-guard perimeter retention clips (12/3/6/9 o'clock around lens rim)
    for (let k = 0; k < 4; k++) {
      const ca = (k * Math.PI) / 2;
      const clipGeo = new THREE.BoxGeometry(0.011, 0.018, 0.020)
        .rotateZ(ca)
        .translate(Math.cos(ca) * 0.088, Math.sin(ca) * 0.088, 0.054);
      const clip = add(clipGeo, chrome, cx, 0.502, 2.028);
      clip.rotation.y = outerTilt;
      clip.userData.panel = PANEL['front bumper'];
    }
    // Warm halogen glass spotlight reflector core + glowing halogen center bulb capsule
    const lens = add(
      new THREE.CylinderGeometry(0.081, 0.081, 0.014, 24).rotateX(Math.PI / 2).translate(0, 0, 0.046),
      lampMat,
      cx,
      0.502,
      2.028,
    );
    lens.rotation.y = outerTilt;
    lens.userData.panel = PANEL['front bumper'];
    const bulbCore = add(
      new THREE.SphereGeometry(0.024, 12, 10).scale(1, 1, 0.55).translate(0, 0, 0.050),
      lampMat,
      cx,
      0.502,
      2.028,
    );
    bulbCore.rotation.y = outerTilt;
    bulbCore.userData.panel = PANEL['front bumper'];
    // Convex translucent fluted glass Cibie lens dome catching crisp specular sky reflections
    const domeGeo = ensureIndexed(
      new THREE.SphereGeometry(0.083, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.42).rotateX(Math.PI / 2).scale(1, 1, 0.34).translate(0, 0, 0.036),
    );
    const dome = add(domeGeo, lampGlassClear, cx, 0.502, 2.028);
    dome.castShadow = false;
    dome.rotation.y = outerTilt;
    dome.userData.panel = PANEL['front bumper'];
  }

  // Twin angled stainless upper hood-brace tie-rods bracing the 4-lamp Cibie bar cleanly back to front bonnet edge!
  for (const s of [-1, 1]) {
    addRod([s * 0.255, 0.586, 2.036], [s * 0.315, 0.752, 1.932], 0.0042, chrome, PANEL['front bumper'], 8);
    // Lower pod clevis tab & upper bonnet-edge anchor bracket
    add(new THREE.BoxGeometry(0.020, 0.014, 0.024), brushedAluMat, s * 0.255, 0.584, 2.036).userData.panel = PANEL['front bumper'];
    add(new THREE.BoxGeometry(0.022, 0.010, 0.024), brushedAluMat, s * 0.315, 0.754, 1.932).userData.panel = PANEL['front bumper'];
  }

  // =========================================================================
  // 6. DEEP GROUP B S1 E2 FRONT AIR DAM / SPLITTER, INTERCOOLER, TURNBUCKLES & RED TOW LOOP
  // =========================================================================
  // Sculpted sloped Group B Kevlar front snowplow air dam (unified wedge profile sweeping seamlessly from grille to splitter!)
  const damShape = new THREE.Shape();
  damShape.moveTo(1.76, 0.228);
  damShape.lineTo(2.095, 0.228);
  damShape.lineTo(2.075, 0.345);
  damShape.lineTo(2.045, 0.455);
  damShape.lineTo(1.995, 0.515);
  damShape.lineTo(1.76, 0.515);
  damShape.closePath();
  const damGeo = ensureIndexed(
    new THREE.ExtrudeGeometry(damShape, { depth: 1.78, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 2 }),
  );
  damGeo.rotateY(-Math.PI / 2).translate(0.89, 0, 0);
  add(projectAtlasUVs(damGeo), paint).userData.panel = PANEL['front bumper'];

  // Matte-black woven Kevlar lower front splitter lip protruding to z = +2.115
  add(new THREE.BoxGeometry(1.82, 0.038, 0.26, 6, 1, 2), kevlarMat, 0, 0.212, 1.985).userData.panel = PANEL['front bumper'];

  // Large recessed rectangular lower radiator/intercooler intake cavity
  add(new THREE.BoxGeometry(0.98, 0.172, 0.034), liner, 0, 0.33, 2.042).userData.panel = PANEL['front bumper'];
  // Exposed finned aluminum intercooler core visible behind lower grille mouth (meshGrillePbr)
  add(new THREE.BoxGeometry(0.70, 0.136, 0.022), intercoolerCoreMat, 0, 0.33, 2.054).userData.panel = PANEL['front bumper'];
  // Twin brushed-aluminum intercooler side end-tanks + bold Audi Sport blue silicone boost couplers & clamps!
  for (const s of [-1, 1]) {
    add(new THREE.BoxGeometry(0.082, 0.140, 0.038), brushedAluMat, s * 0.390, 0.33, 2.050).userData.panel = PANEL['front bumper'];
    // Upper & lower blue silicone boost hose couplers sweeping cleanly into end-tank ports
    for (const hy of [0.292, 0.368]) {
      add(
        new THREE.CylinderGeometry(0.021, 0.021, 0.068, 14).rotateZ(Math.PI / 2),
        siliconeBlueMat,
        s * 0.455,
        hy,
        2.050,
      ).userData.panel = PANEL['front bumper'];
      // Stainless worm-drive hose clamp ring
      add(
        new THREE.TorusGeometry(0.0225, 0.0032, 8, 18).rotateY(Math.PI / 2),
        chrome,
        s * 0.432,
        hy,
        2.050,
      ).userData.panel = PANEL['front bumper'];
    }
  }
  // Motorsport honeycomb protective mesh screen & horizontal guard bars over front intercooler mouth
  add(new THREE.BoxGeometry(0.96, 0.162, 0.008), meshMat, 0, 0.33, 2.068).userData.panel = PANEL['front bumper'];
  for (let i = 0; i < 3; i++) {
    add(new THREE.BoxGeometry(0.94, 0.010, 0.022), kevlarMat, 0, 0.28 + i * 0.048, 2.078).userData.panel = PANEL['front bumper'];
  }

  // Twin stainless adjustable front splitter support struts / turnbuckles connecting Kevlar splitter lip to bumper face!
  for (const s of [-1, 1]) {
    addRod([s * 0.455, 0.228, 2.104], [s * 0.445, 0.395, 2.060], 0.0046, chrome, PANEL['front bumper'], 8);
    // Central brushed-aluminum hex turnbuckle adjustment sleeve
    const sleeve = add(
      new THREE.CylinderGeometry(0.0082, 0.0082, 0.056, 6),
      brushedAluMat,
      s * 0.450,
      0.312,
      2.082,
    );
    sleeve.rotation.x = -0.26;
    sleeve.userData.panel = PANEL['front bumper'];
    // Top & bottom mounting clevis brackets
    add(new THREE.BoxGeometry(0.018, 0.012, 0.022), chrome, s * 0.455, 0.232, 2.102).userData.panel = PANEL['front bumper'];
    add(new THREE.BoxGeometry(0.018, 0.014, 0.018), chrome, s * 0.445, 0.398, 2.060).userData.panel = PANEL['front bumper'];
  }

  // Outer brake-cooling ducts (meshGrillePbr), vertical Group B E2 endplate strakes & Kevlar corner dive planes
  for (const s of [-1, 1]) {
    // Dark recessed brake-cooling intake with honeycomb mesh grille in outer air-dam cheek
    add(new THREE.BoxGeometry(0.24, 0.125, 0.024), meshMat, s * 0.67, 0.325, 2.064).userData.panel = PANEL['front bumper'];
    add(new THREE.BoxGeometry(0.22, 0.011, 0.022), kevlarMat, s * 0.67, 0.325, 2.075).userData.panel = PANEL['front bumper'];

    // Vertical Kevlar endplate strake framing the wide front splitter seamlessly into front box fender
    const strakeShape = new THREE.Shape();
    strakeShape.moveTo(1.74, 0.200);
    strakeShape.lineTo(2.11, 0.200);
    strakeShape.lineTo(2.08, 0.445);
    strakeShape.lineTo(1.98, 0.515);
    strakeShape.lineTo(1.74, 0.525);
    strakeShape.closePath();
    const strakeGeo = ensureIndexed(new THREE.ExtrudeGeometry(strakeShape, { depth: 0.022, bevelEnabled: false }));
    strakeGeo.rotateY(-Math.PI / 2).translate(s > 0 ? 0.918 : -0.896, 0, 0);
    add(projectAtlasUVs(strakeGeo), paint).userData.panel = PANEL['front bumper'];

    // Signature Group B S1 E2 upper bumper corner aero dive-plane canard (woven Kevlar)
    const canard = add(new THREE.BoxGeometry(0.075, 0.014, 0.17), kevlarMat, s * 0.915, 0.445, 1.97);
    canard.rotation.x = 0.18;
    canard.rotation.z = s * 0.12;
    canard.userData.panel = PANEL['front bumper'];
  }

  // Bright Red Rally Front Tow Loop
  const frontTow = add(new THREE.TorusGeometry(0.036, 0.0085, 8, 20), mudflapRed, -0.36, 0.265, 2.095);
  frontTow.rotation.x = Math.PI / 2;
  frontTow.userData.panel = PANEL['front bumper'];

  // =========================================================================
  // 7. MASSIVE SIGNATURE GROUP B BI-PLANE REAR WING (PANEL['engine lid'])
  // =========================================================================
  const wingPanel = PANEL['engine lid'];

  // Tall boxy trapezoidal Group B side endplates (carrying bold yellow/white/black livery!)
  for (const s of [-1, 1]) {
    const epShape = new THREE.Shape();
    epShape.moveTo(-1.50, 0.915);
    epShape.lineTo(-2.03, 0.895);
    epShape.lineTo(-2.055, 0.935);
    epShape.lineTo(-2.055, 1.385);
    epShape.lineTo(-1.775, 1.385);
    epShape.lineTo(-1.50, 0.915);
    const epGeo = ensureIndexed(
      new THREE.ExtrudeGeometry(epShape, { depth: 0.024, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 1 }),
    );
    epGeo.rotateY(-Math.PI / 2).translate(s > 0 ? 0.80 : -0.776, 0, 0);
    add(projectAtlasUVs(epGeo), paint).userData.panel = wingPanel;
  }

  // Upper main Group B airfoil wing plane (sculpted cambered airfoil profile, clean Alpine White + bold yellow trailing accent!)
  const upperFoil = new THREE.Shape();
  upperFoil.moveTo(-1.745, 1.295);
  upperFoil.quadraticCurveTo(-1.89, 1.320, -2.052, 1.368);
  upperFoil.lineTo(-2.052, 1.350);
  upperFoil.quadraticCurveTo(-1.89, 1.285, -1.745, 1.280);
  upperFoil.closePath();
  const upperWingGeo = ensureIndexed(new THREE.ExtrudeGeometry(upperFoil, { depth: 1.56, bevelEnabled: false }));
  upperWingGeo.rotateY(-Math.PI / 2).translate(0.78, 0, 0);
  stampSwatchUV(upperWingGeo, SWATCH.white);
  add(upperWingGeo, paint).userData.panel = wingPanel;
  // Crisp gold-yellow trailing top accent strip & black Gurney flap on upper wing
  const wingYellowStrip = baked(new THREE.BoxGeometry(1.56, 0.012, 0.085), 0, 1.352, -2.008, 0.22, 0, 0);
  stampSwatchUV(wingYellowStrip, SWATCH.yellow);
  add(wingYellowStrip, paint).userData.panel = wingPanel;
  add(new THREE.BoxGeometry(1.56, 0.024, 0.012), black, 0, 1.374, -2.052).userData.panel = wingPanel;

  // Lower mid-deck bi-plane wing element (matte woven motorsport Kevlar airfoil!)
  const lowerFoil = new THREE.Shape();
  lowerFoil.moveTo(-1.67, 1.072);
  lowerFoil.quadraticCurveTo(-1.80, 1.092, -1.94, 1.115);
  lowerFoil.lineTo(-1.94, 1.098);
  lowerFoil.quadraticCurveTo(-1.80, 1.064, -1.67, 1.058);
  lowerFoil.closePath();
  const lowerWingGeo = ensureIndexed(new THREE.ExtrudeGeometry(lowerFoil, { depth: 1.56, bevelEnabled: false }));
  lowerWingGeo.rotateY(-Math.PI / 2).translate(0.78, 0, 0);
  add(lowerWingGeo, kevlarMat).userData.panel = wingPanel;

  // Billet aluminum bi-plane wing side adjustment brackets with exposed chrome bolt heads on both endplates!
  for (const s of [-1, 1]) {
    const outerX = s * 0.806;
    // Upper airfoil pitch adjustment plate + 3 exposed hex bolts
    const upBracket = add(new THREE.BoxGeometry(0.008, 0.064, 0.24), brushedAluMat, outerX, 1.326, -1.915);
    upBracket.rotation.x = 0.18;
    upBracket.userData.panel = wingPanel;
    for (const [bz, by] of [[-1.825, 1.308], [-1.915, 1.326], [-2.005, 1.344]]) {
      add(
        new THREE.CylinderGeometry(0.0065, 0.0065, 0.012, 6).rotateZ(Math.PI / 2),
        chrome,
        outerX + s * 0.004,
        by,
        bz,
      ).userData.panel = wingPanel;
    }
    // Lower airfoil adjustment plate + 2 exposed hex bolts
    const loBracket = add(new THREE.BoxGeometry(0.008, 0.048, 0.18), brushedAluMat, outerX, 1.090, -1.815);
    loBracket.rotation.x = 0.12;
    loBracket.userData.panel = wingPanel;
    for (const [bz, by] of [[-1.755, 1.082], [-1.875, 1.098]]) {
      add(
        new THREE.CylinderGeometry(0.006, 0.006, 0.012, 6).rotateZ(Math.PI / 2),
        chrome,
        outerX + s * 0.004,
        by,
        bz,
      ).userData.panel = wingPanel;
    }
  }

  // Twin swept aerodynamic center wing stanchions supporting both bi-plane elements cleanly from beneath
  for (const sx of [-0.27, 0.27]) {
    const stShape = new THREE.Shape();
    stShape.moveTo(-1.62, 0.915);
    stShape.lineTo(-1.84, 0.915);
    stShape.lineTo(-1.95, 1.318);
    stShape.lineTo(-1.80, 1.298);
    stShape.closePath();
    const stGeo = ensureIndexed(new THREE.ExtrudeGeometry(stShape, { depth: 0.020, bevelEnabled: false }));
    stGeo.rotateY(-Math.PI / 2).translate(sx + 0.010, 0, 0);
    add(stGeo, kevlarMat).userData.panel = wingPanel;
  }

  // =========================================================================
  // 8. FULL-WIDTH 1980s REAR TAILLIGHT BAR, REAR COOLING FANS, BUMPER & TWIN EXHAUSTS
  // =========================================================================
  // Full-width dark recessed taillight fascia bar
  add(new THREE.BoxGeometry(1.58, 0.155, 0.036), black, 0, 0.695, -1.982).userData.panel = -1;
  // Central dark-smoked burgundy Audi reflector band (fluted Fresnel normalMap)
  add(new THREE.BoxGeometry(0.84, 0.132, 0.022), smokedRear, 0, 0.695, -1.996).userData.panel = -1;

  for (const s of [-1, 1]) {
    const stopMat = brakeLights[s > 0 ? 1 : 0];
    // Rectangular glowing red brake/tail light blocks (lower full width + inner upper)
    add(new THREE.BoxGeometry(0.35, 0.072, 0.024), stopMat, s * 0.595, 0.662, -1.996).userData.panel = -1;
    add(new THREE.BoxGeometry(0.21, 0.064, 0.024), stopMat, s * 0.525, 0.728, -1.996).userData.panel = -1;
    // Translucent ruby outer polycarbonate lens cover with fluted 1980s Fresnel normalMap
    const tailCover = add(new THREE.BoxGeometry(0.36, 0.140, 0.010), tailGlassRuby, s * 0.595, 0.695, -2.011);
    tailCover.castShadow = false;
    tailCover.userData.panel = -1;
    // Outer rectangular amber turn-signal block
    add(new THREE.BoxGeometry(0.135, 0.064, 0.024), amber, s * 0.702, 0.728, -1.998).userData.panel = -1;
    // White reverse light square inside smoked reflector band
    add(new THREE.BoxGeometry(0.095, 0.062, 0.024), reverseLights, s * 0.34, 0.665, -2.002).userData.panel = -1;
  }
  // Thin black horizontal lens divider bars across taillight bar (authentic 1980s Audi fluted lens look!)
  for (const ly of [0.696, 0.662, 0.730]) {
    add(new THREE.BoxGeometry(1.56, 0.006, 0.008), black, 0, ly, -2.018).userData.panel = -1;
  }

  // Recessed rear rally license plate pocket ("IN - NL 5")
  add(new THREE.BoxGeometry(0.46, 0.135, 0.02), black, 0, 0.515, -1.986).userData.panel = -1;
  const plateMesh = add(new THREE.PlaneGeometry(0.42, 0.11).rotateY(Math.PI), rearPlateMat, 0, 0.515, -1.998);
  plateMesh.castShadow = false;
  plateMesh.userData.panel = -1;

  // Twin recessed circular Group B rear-mounted radiator cooling fan shrouds flanking the rear plate!
  for (const s of [-1, 1]) {
    const fx = s * 0.49;
    const fy = 0.525;
    const fz = -1.986;
    // Deep matte-black fan recess housing
    add(new THREE.CylinderGeometry(0.074, 0.074, 0.020, 24).rotateX(Math.PI / 2), liner, fx, fy, fz + 0.002).userData.panel = -1;
    // Central electric fan motor hub + 5 subtle fan blades behind the protective mesh
    add(new THREE.CylinderGeometry(0.021, 0.023, 0.016, 16).rotateX(Math.PI / 2), satinTrim, fx, fy, fz - 0.005).userData.panel = -1;
    for (let b = 0; b < 5; b++) {
      const ba = (b / 5) * Math.PI * 2;
      const blade = add(
        new THREE.BoxGeometry(0.018, 0.048, 0.004).translate(0, 0.042, 0).rotateZ(ba),
        black,
        fx,
        fy,
        fz - 0.004,
      );
      blade.userData.panel = -1;
    }
    // Protective honeycomb mesh grille disc (`meshGrillePbr()`) over fan opening
    add(new THREE.CylinderGeometry(0.070, 0.070, 0.004, 24).rotateX(Math.PI / 2), meshMat, fx, fy, fz - 0.011).userData.panel = -1;
    // Brushed-aluminum circular mounting shroud bezel + 4 chrome socket bolts
    add(new THREE.TorusGeometry(0.074, 0.0065, 8, 28), brushedAluMat, fx, fy, fz - 0.013).userData.panel = -1;
    for (let k = 0; k < 4; k++) {
      const ba = (k * Math.PI) / 2 + Math.PI / 4;
      add(
        new THREE.CylinderGeometry(0.0045, 0.0045, 0.008, 6).rotateX(Math.PI / 2),
        chrome,
        fx + Math.cos(ba) * 0.076,
        fy + Math.sin(ba) * 0.076,
        fz - 0.016,
      ).userData.panel = -1;
    }
  }

  // Chunky Group B boxy rear bumper & woven Kevlar lower valance (extends tail cleanly to z = -2.06)
  const rearBumper = projectAtlasUVs(baked(new THREE.BoxGeometry(1.80, 0.185, 0.12, 8, 2, 2), 0, 0.38, -2.00));
  add(rearBumper, paint).userData.panel = PANEL['rear bumper'];
  add(new THREE.BoxGeometry(1.82, 0.048, 0.13, 6, 1, 2), kevlarMat, 0, 0.295, -2.005).userData.panel = PANEL['rear bumper'];
  // Rear bumper Kevlar rubbing strip & mesh corner extractor vents
  add(new THREE.BoxGeometry(1.78, 0.032, 0.022), kevlarMat, 0, 0.435, -2.062).userData.panel = PANEL['rear bumper'];
  for (const s of [-1, 1]) {
    add(new THREE.BoxGeometry(0.22, 0.085, 0.024), meshMat, s * 0.72, 0.355, -2.058).userData.panel = PANEL['rear bumper'];
  }

  // Twin side-by-side heat-cycled stainless rally exhaust tailpipes with TIG weld-collar ring & heat-blued inner lip!
  for (const ex of [0.34, 0.445]) {
    add(new THREE.CylinderGeometry(0.038, 0.038, 0.20, 20, 1, true).rotateX(Math.PI / 2), exhaustMat, ex, 0.245, -2.01).userData.panel = -1;
    // Raised stainless TIG weld-collar ring near tip
    add(new THREE.TorusGeometry(0.0395, 0.0042, 8, 22), brushedAluMat, ex, 0.245, -2.065).userData.panel = -1;
    // Iridescent heat-blued inner exhaust tip bevel lip
    add(new THREE.TorusGeometry(0.0355, 0.0048, 10, 22), exhaustBlueMat, ex, 0.245, -2.108).userData.panel = -1;
    add(new THREE.CylinderGeometry(0.033, 0.033, 0.02, 20).rotateX(Math.PI / 2), liner, ex, 0.245, -2.085).userData.panel = -1;
  }
  // Rear red rally tow hook
  const rearTow = add(new THREE.TorusGeometry(0.034, 0.008, 8, 18), mudflapRed, -0.38, 0.275, -2.062);
  rearTow.rotation.x = Math.PI / 2;
  rearTow.userData.panel = PANEL['rear bumper'];

  // =========================================================================
  // 9. FLANKS: COOLING DUCTS, C-PILLAR RACE FUEL CAP, MUDFLAP BRACKETS/CHAINS, MIRRORS & LINERS
  // =========================================================================
  // C-Pillar Quick-Fill Aluminum Race Fuel Cap (flush on left rear flank shoulder!)
  const fuelHit = on('left').at(-1.26, 0.878);
  const fuelX = fuelHit ? fuelHit.p.x : 0.806;
  const fuelY = fuelHit ? fuelHit.p.y : 0.878;
  // Recessed dark fuel pocket
  add(new THREE.CylinderGeometry(0.046, 0.046, 0.012, 24).rotateZ(Math.PI / 2), black, fuelX - 0.002, fuelY, -1.26).userData.panel = -1;
  // Billet brushed-aluminum outer flange ring + central quick-fill neck cap
  add(new THREE.TorusGeometry(0.044, 0.0065, 8, 24).rotateY(Math.PI / 2), brushedAluMat, fuelX + 0.004, fuelY, -1.26).userData.panel = -1;
  add(new THREE.CylinderGeometry(0.030, 0.032, 0.014, 20).rotateZ(Math.PI / 2), brushedAluMat, fuelX + 0.003, fuelY, -1.26).userData.panel = -1;
  // Central chrome flip-tab latch across billet cap
  add(new THREE.BoxGeometry(0.012, 0.011, 0.044), chrome, fuelX + 0.010, fuelY, -1.26).userData.panel = -1;
  // 6 stainless socket bolts evenly spaced around the billet fuel filler flange
  for (let i = 0; i < 6; i++) {
    const fa = (i / 6) * Math.PI * 2;
    add(
      new THREE.CylinderGeometry(0.0038, 0.0038, 0.008, 6).rotateZ(Math.PI / 2),
      chrome,
      fuelX + 0.008,
      fuelY + Math.sin(fa) * 0.042,
      -1.26 + Math.cos(fa) * 0.042,
    ).userData.panel = -1;
  }

  for (const s of [-1, 1]) {
    const flank = on(s > 0 ? 'left' : 'right');
    const wingPanel = PANEL[s > 0 ? 'left wing' : 'right wing'];
    const doorPanel = PANEL[s > 0 ? 'left door' : 'right door'];
    const mirrorPanel = PANEL[s > 0 ? 'left mirror' : 'right mirror'];

    // Crisp door shut lines
    flat(flank.ribbon([[0.54, 0.89], [0.54, 0.28], [-0.52, 0.28], [-0.52, 0.89]], 0.006, 0.002, false), gap, doorPanel);

    // Classic 1980s flush matte-black Audi door handle
    add(new THREE.BoxGeometry(0.026, 0.042, 0.145), black, s * 0.816, 0.815, -0.33).userData.panel = doorPanel;
    add(new THREE.BoxGeometry(0.018, 0.018, 0.11), satinTrim, s * 0.824, 0.818, -0.33).userData.panel = doorPanel;

    // Dark recessed forward-facing brake/oil-cooler air intake on the REAR widebody box arch step (meshGrillePbr!)
    add(new THREE.BoxGeometry(0.095, 0.42, 0.032), meshMat, s * 0.858, 0.515, -0.592).userData.panel = -1;
    for (let k = 0; k < 3; k++) {
      add(new THREE.BoxGeometry(0.088, 0.012, 0.042), kevlarMat, s * 0.858, 0.39 + k * 0.12, -0.586).userData.panel = -1;
    }

    // Dark recessed trailing hot-air extractor vent on the FRONT widebody box arch step (meshGrillePbr!)
    add(new THREE.BoxGeometry(0.092, 0.36, 0.030), meshMat, s * 0.856, 0.485, 0.588).userData.panel = wingPanel;
    for (let k = 0; k < 3; k++) {
      add(new THREE.BoxGeometry(0.084, 0.012, 0.038), kevlarMat, s * 0.856, 0.39 + k * 0.095, 0.584).userData.panel = wingPanel;
    }

    // Matte woven Kevlar lower rocker side-skirt rail between front and rear wide arches
    add(new THREE.BoxGeometry(0.055, 0.072, 1.16), kevlarMat, s * 0.805, 0.245, 0).userData.panel = -1;

    // 4 BRIGHT RED RALLY MUDFLAPS with brushed-aluminum bolted retention brackets & twin rear support chains/straps!
    // Front mudflap (behind front wheel arch, z = +0.602)
    const fFlap = add(new THREE.BoxGeometry(0.27, 0.235, 0.012), mudflapRed, s * 0.765, 0.245, 0.602);
    fFlap.rotation.x = 0.14;
    fFlap.userData.panel = wingPanel;
    // Brushed aluminum top retention strip + 4 exposed chrome bolt heads
    add(new THREE.BoxGeometry(0.26, 0.026, 0.022), brushedAluMat, s * 0.765, 0.358, 0.618).userData.panel = wingPanel;
    for (const bx of [-0.098, -0.033, 0.033, 0.098]) {
      add(new THREE.CylinderGeometry(0.005, 0.005, 0.028, 6).rotateX(Math.PI / 2), chrome, s * 0.765 + bx, 0.358, 0.618).userData.panel = wingPanel;
    }
    // Twin subtle stainless retention chains/straps behind front mudflap
    for (const cx of [-0.085, 0.085]) {
      addRod([s * 0.765 + cx, 0.175, 0.588], [s * 0.755 + cx * 0.75, 0.245, 0.485], 0.0032, chrome, wingPanel, 6);
      add(new THREE.TorusGeometry(0.0065, 0.0022, 6, 12), chrome, s * 0.765 + cx, 0.175, 0.588).userData.panel = wingPanel;
    }

    // Rear mudflap (behind rear wheel arch, z = -1.615)
    const rFlap = add(new THREE.BoxGeometry(0.27, 0.235, 0.012), mudflapRed, s * 0.765, 0.245, -1.615);
    rFlap.rotation.x = 0.14;
    rFlap.userData.panel = PANEL['rear bumper'];
    // Brushed aluminum top retention strip + 4 exposed chrome bolt heads
    add(new THREE.BoxGeometry(0.26, 0.026, 0.022), brushedAluMat, s * 0.765, 0.358, -1.600).userData.panel = PANEL['rear bumper'];
    for (const bx of [-0.098, -0.033, 0.033, 0.098]) {
      add(new THREE.CylinderGeometry(0.005, 0.005, 0.028, 6).rotateX(Math.PI / 2), chrome, s * 0.765 + bx, 0.358, -1.600).userData.panel = PANEL['rear bumper'];
    }
    // Twin subtle stainless retention chains/straps behind rear mudflap to rear valance
    for (const cx of [-0.085, 0.085]) {
      addRod([s * 0.765 + cx, 0.175, -1.630], [s * 0.755 + cx * 0.75, 0.268, -1.785], 0.0032, chrome, PANEL['rear bumper'], 6);
      add(new THREE.TorusGeometry(0.0065, 0.0022, 6, 12), chrome, s * 0.765 + cx, 0.175, -1.630).userData.panel = PANEL['rear bumper'];
    }

    // Boxy 1980s Audi Sport Wing Mirrors (sleek beveled housing anchored solidly to front window corner gusset!)
    const mShell = baked(new THREE.BoxGeometry(0.145, 0.082, 0.086), 0, 0, 0);
    stampSwatchUV(mShell, SWATCH.white);
    const mirrorBox = add(mShell, paint, s * 0.875, 0.99, 0.44);
    mirrorBox.rotation.y = -s * 0.14;
    mirrorBox.userData.panel = mirrorPanel;
    const mGlass = add(new THREE.PlaneGeometry(0.128, 0.066).rotateY(Math.PI).translate(0, 0, -0.044), mirrorGlass, s * 0.875, 0.99, 0.44);
    mGlass.rotation.y = -s * 0.14;
    mGlass.userData.panel = mirrorPanel;
    // Solid matte-black corner gusset & stalk anchored cleanly outside cabin hide volume (zero gap in cockpit view!)
    add(new THREE.BoxGeometry(0.048, 0.088, 0.082), black, s * 0.798, 0.955, 0.46).userData.panel = mirrorPanel;
    const mStalk = add(new THREE.BoxGeometry(0.11, 0.036, 0.056), black, s * 0.835, 0.972, 0.45);
    mStalk.rotation.z = s * 0.20;
    mStalk.userData.panel = mirrorPanel;

    // Dark wheelhouse inner liners around all 4 rally arches
    for (const a of arches) {
      add(
        new THREE.CylinderGeometry(a.r + 0.004, a.r + 0.004, 0.39, 40, 1, true, 0, Math.PI).rotateZ(Math.PI / 2),
        liner,
        s * 0.68,
        a.axle,
        a.z,
      ).userData.panel = -1;
    }
  }

  // =========================================================================
  // 10. UNDERBODY, GRAVEL SUMP GUARD & CRASH-EXPOSED GROUP B MECHANICALS
  // =========================================================================
  for (const a of arches) add(new THREE.BoxGeometry(1.06, 0.44, 0.78, 6, 1, 6), black, 0, 0.48, a.z).userData.cabin = true;
  // Below the cabin only a flat floor: the windows let you look in
  for (const [from, to] of [[-1.755, -1.15], [0.73, 1.795]]) add(new THREE.BoxGeometry(1.12, 0.36, to - from, 6, 1, 6), black, 0, 0.42, (from + to) / 2).userData.cabin = true;
  add(new THREE.BoxGeometry(1.12, 0.02, 1.9, 6, 1, 10), black, 0, 0.248, -0.2).userData.cabin = true;
  add(new THREE.BoxGeometry(1.52, 0.02, 1.4, 6, 1, 10), black, 0, 0.246, -0.02).userData.cabin = true;
  // Brushed aluminum gravel skid plate / sump guard (`brushedMetalPbr('aluminum')`) visible underneath on Salto de Fafe jumps!
  const sumpGuard = add(new THREE.BoxGeometry(0.92, 0.025, 1.08), brushedAluMat, 0, 0.245, 1.38);
  sumpGuard.rotation.x = -0.06;
  sumpGuard.userData.cabin = true;

  // Crash-exposed internals (front tubular beam, longitudinal 2.1L 20V I5 engine block tucked cleanly below bonnet, intercooler, rear radiator)
  const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number) =>
    add(new THREE.BoxGeometry(w, h, d, 4, 2, 2), mat, x, y, z);
  box(1.32, 0.11, 0.06, metal, 0, 0.44, 1.88);
  box(0.86, 0.30, 0.06, black, 0, 0.42, 1.78);
  // Longitudinal 2.1L 20V Inline-5 engine block + aluminum valve cover tucked strictly beneath the sloped bonnet!
  box(0.36, 0.28, 0.64, metal, 0, 0.56, 1.28);
  box(0.18, 0.075, 0.56, satinTrim, 0, 0.71, 1.26);
  // Rear bumper beam & S1 E2 rear-mounted radiator/cooling box under rear deck!
  box(1.24, 0.11, 0.06, metal, 0, 0.46, -1.86);
  box(0.76, 0.24, 0.36, metal, 0, 0.74, -1.58);
  for (const s of [-1, 1]) {
    box(0.09, 0.11, 0.62, metal, s * 0.44, 0.44, 1.56);
    box(0.09, 0.11, 0.54, metal, s * 0.44, 0.46, -1.62);
    box(0.035, 0.08, 1.06, metal, s * 0.76, 0.50, 0.02);
  }

  // =========================================================================
  // 11. 15" WHITE SPEEDLINE 5-SPOKE GROUP B RALLY WHEELS, TURBOFANS & 4-POT BRAKES
  // =========================================================================
  const rallyTyreMaps = createRallyTyreMaps();
  const rotorPbr = brakeRotorPbr('steel');
  const rimLipMat = brushedAluMat;
  const turbofanMat = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0xd8dce2,
      map: aluPbr.map,
      normalMap: aluPbr.normalMap,
      normalScale: new THREE.Vector2(0.5, 0.5),
      roughnessMap: aluPbr.roughnessMap,
      metalness: 0.55,
      roughness: 0.65,
      envMapIntensity: 1.25,
    }),
  );

  const wheelMaterials: QuattroWheelMaterials = {
    rubber: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: rallyTyreMaps.map,
      normalMap: rallyTyreMaps.normalMap,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: rallyTyreMaps.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.32,
      side: THREE.DoubleSide,
    }),
    alloy: mirrorStreet(
      new THREE.MeshPhysicalMaterial({
        color: 0xf1f2ec,
        metalness: 0.16,
        roughness: 0.22,
        clearcoat: 0.85,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.5,
        side: THREE.DoubleSide,
      }),
    ),
    steel: mirrorStreet(
      new THREE.MeshStandardMaterial({
        color: 0xd4d8de,
        map: rotorPbr.map,
        normalMap: rotorPbr.normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: rotorPbr.roughnessMap,
        metalness: 0.90,
        roughness: 1.0,
        envMapIntensity: 1.48,
      }),
    ),
    caliper: mirrorStreet(
      new THREE.MeshPhysicalMaterial({
        color: 0xd41c14,
        metalness: 0.44,
        roughness: 0.24,
        clearcoat: 0.78,
        clearcoatRoughness: 0.09,
        envMapIntensity: 1.38,
      }),
    ),
    hubNut: mirrorStreet(
      new THREE.MeshStandardMaterial({
        color: 0x262930,
        metalness: 0.90,
        roughness: 0.22,
        envMapIntensity: 1.55,
      }),
    ),
  };

  const buildWheel = (spin: THREE.Group, hub: THREE.Group, { radius: r, rimRadius: rim, width }: TireSpec, side: number, discR: number) => {
    const { rubber, alloy, steel, caliper: caliperMat, hubNut } = wheelMaterials;
    const h = width / 2;
    const lathe = (pts: Point[]) => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 56).rotateZ(-Math.PI / 2);
    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D) => {
      ensureIndexed(geo);
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    // Chunky tall-sidewall 15" Michelin gravel rally tyre with tangent-space gravel tread & embossed sidewall normalMap
    mesh(buildRallyTyreGeometry(r, rim, width), rubber, spin);

    // Classic white 15" Speedline Group B deep-lip rally rim barrel + machined brushed-alloy outer bead lip
    mesh(
      lathe([
        [rim, -h * 0.88],
        [rim * 0.92, -h * 0.74],
        [rim * 0.92, h * 0.68],
        [rim * 0.96, h * 0.84],
        [rim, h * 0.92],
      ]),
      alloy,
      spin,
    );
    const outerLip = mesh(new THREE.TorusGeometry(rim * 0.978, 0.0095, 10, 44).rotateY(Math.PI / 2), rimLipMat, spin);
    outerLip.position.x = side * h * 0.89;
    const innerStepLip = mesh(new THREE.TorusGeometry(rim * 0.935, 0.0055, 8, 40).rotateY(Math.PI / 2), rimLipMat, spin);
    innerStepLip.position.x = side * h * 0.82;

    // Recessed white Speedline dish center bowl
    const bowl = mesh(new THREE.CylinderGeometry(0.068, 0.078, 0.036, 24).rotateZ(-side * Math.PI / 2), alloy, spin);
    bowl.position.x = side * h * 0.60;

    // Classic Speedline White 5-Spoke Group B Rally Star (5 bold sculpted tapered spokes + reinforcing side ribs)
    const spokeCount = 5;
    const spokeLen = rim * 0.935 - 0.056;
    const spokeMidR = 0.056 + spokeLen * 0.5;
    for (let i = 0; i < spokeCount; i++) {
      const a = (i / spokeCount) * Math.PI * 2;
      // Primary wide white Speedline spoke blade
      const spoke = mesh(new THREE.BoxGeometry(0.025, spokeLen, 0.044), alloy, spin);
      spoke.position.set(side * h * 0.72, Math.cos(a) * spokeMidR, Math.sin(a) * spokeMidR);
      spoke.rotation.x = a;
      // Subtle sculpted front ridge spine down the middle of each spoke
      const ridge = mesh(new THREE.BoxGeometry(0.012, spokeLen * 0.90, 0.018), alloy, spin);
      ridge.position.set(side * (h * 0.72 + 0.012), Math.cos(a) * spokeMidR, Math.sin(a) * spokeMidR);
      ridge.rotation.x = a;
    }

    // Group B Brake-Cooling Turbofan Fin Ring tucked neatly inside the 5 spokes!
    const fanX = side * h * 0.48;
    const fanOuterR = rim * 0.84;
    const fanInnerR = 0.070;
    const fanOuterRing = mesh(new THREE.TorusGeometry(fanOuterR, 0.006, 8, 36).rotateY(Math.PI / 2), turbofanMat, spin);
    fanOuterRing.position.x = fanX;
    const fanInnerRing = mesh(new THREE.TorusGeometry(fanInnerR, 0.005, 8, 24).rotateY(Math.PI / 2), turbofanMat, spin);
    fanInnerRing.position.x = fanX;
    const vaneCount = 20;
    const vaneLen = fanOuterR - fanInnerR - 0.006;
    const vaneMidR = fanInnerR + vaneLen * 0.5 + 0.003;
    for (let v = 0; v < vaneCount; v++) {
      const va = (v / vaneCount) * Math.PI * 2;
      const vane = mesh(new THREE.BoxGeometry(0.022, vaneLen, 0.0055), turbofanMat, spin);
      vane.position.set(fanX, Math.cos(va) * vaneMidR, Math.sin(va) * vaneMidR);
      vane.rotation.x = va;
      vane.rotation.y = side * 0.42; // pitched extraction turbofan angle
    }

    // 5 Recessed Lug Studs + Dark Anodized Center-Lock Hex Nut!
    for (let i = 0; i < 5; i++) {
      const la = (i / 5) * Math.PI * 2 + Math.PI / 5;
      const ly = Math.cos(la) * 0.047;
      const lz = Math.sin(la) * 0.047;
      // Dark recessed lug pocket ring
      const pocket = mesh(new THREE.TorusGeometry(0.0075, 0.0022, 6, 12).rotateY(Math.PI / 2), hubNut, spin);
      pocket.position.set(side * h * 0.725, ly, lz);
      // Exposed steel lug stud & hex lug nut
      const stud = mesh(new THREE.CylinderGeometry(0.0058, 0.0062, 0.026, 6).rotateZ(-side * Math.PI / 2), chrome, spin);
      stud.position.set(side * h * 0.745, ly, lz);
    }
    const nut = mesh(new THREE.CylinderGeometry(0.025, 0.030, 0.046, 6).rotateZ(-side * Math.PI / 2), hubNut, spin);
    nut.position.x = side * h * 0.75;
    const ring = mesh(new THREE.TorusGeometry(0.060, 0.0055, 8, 22).rotateY(Math.PI / 2), hubNut, spin);
    ring.position.x = side * h * 0.72;

    // Cross-drilled steel brake rotor (`brakeRotorPbr('steel')`) & chunky red-anodized 4-piston rally caliper with silver bridge pins!
    mesh(new THREE.CylinderGeometry(discR, discR, 0.026, 36).rotateZ(Math.PI / 2), steel, spin);
    // Main 4-pot caliper body (outer twin-piston housing + inner housing + pad spine)
    const caliperOuter = mesh(new THREE.BoxGeometry(0.034, 0.152, 0.084), caliperMat, hub);
    caliperOuter.position.set(side * 0.032, 0.02, -discR * 0.84);
    const caliperInner = mesh(new THREE.BoxGeometry(0.028, 0.146, 0.080), caliperMat, hub);
    caliperInner.position.set(-side * 0.014, 0.02, -discR * 0.84);
    // Sculpted upper & lower bridge shoulders joining the halves across the rotor periphery
    for (const cy of [-0.046, 0.086]) {
      const bridge = mesh(new THREE.BoxGeometry(0.072, 0.026, 0.068), caliperMat, hub);
      bridge.position.set(side * 0.010, cy, -discR * 0.86);
    }
    // Twin machined piston bosses on outer caliper face
    for (const py of [-0.016, 0.056]) {
      const boss = mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.012, 16).rotateZ(Math.PI / 2), caliperMat, hub);
      boss.position.set(side * 0.050, py, -discR * 0.84);
    }
    // Twin silver bridge retention pins spanning cleanly across the open center pad window
    for (const py of [-0.008, 0.048]) {
      const pin = mesh(new THREE.CylinderGeometry(0.0048, 0.0048, 0.082, 8).rotateZ(Math.PI / 2), chrome, hub);
      pin.position.set(side * 0.012, py, -discR * 0.90);
    }

    return rubber;
  };

  return { interiorShell, wheelMaterials, buildWheel };
}
