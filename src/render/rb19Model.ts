import * as THREE from 'three';
import { RB19_PANELS } from '../physics/parts';
import type { TireSpec } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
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

const PANEL = Object.fromEntries(RB19_PANELS.map((p, i) => [p.name, i]));

/** Open-cockpit wind-deflector / coaming outlines for `makeInteriorShell()`. */
const RB19_SCREEN: Point[] = [
  [0, 0.56], [0.16, 0.52], [0.24, 0.40], [0.22, 0.24],
  [0, 0.22], [-0.22, 0.24], [-0.24, 0.40], [-0.16, 0.52],
];

const RB19_REAR: Point[] = [
  [0, -0.26], [0.20, -0.28], [0.22, -0.36], [0.14, -0.44],
  [0, -0.46], [-0.14, -0.44], [-0.22, -0.36], [-0.20, -0.28],
];

const RB19_SIDE: Point[] = [
  [0.44, 0.58], [0.06, 0.60], [-0.28, 0.64], [-0.30, 0.72],
  [0.05, 0.70], [0.40, 0.65],
];

/**
 * Marks exterior driver helmet, Halo, and cockpit surround pieces hidden in Cockpit view
 * so `Rb19Interior` cleanly takes over without overlapping geometry.
 */
export function rb19Encloses(x: number, y: number, z: number): boolean {
  return y > 0.42 && Math.abs(x) < 0.38 && z > -0.55 && z < 0.55;
}

/**
 * Maps any point on the 2023 Red Bull RB19 exterior (y = 0 on road, +Z forward, +X left)
 * to `PANELS` indices so crashes can cleanly shear wings, nosecone, sidepods, floor edges, and engine cover.
 */
export function rb19PanelAt(x: number, y: number, z: number): number {
  const side = x >= 0 ? 'left' : 'right';
  const wide = Math.abs(x);
  if (z > NOSE_OFF) return PANEL.bonnet; // The nose, bolted to the bulkhead of the survival cell
  if (z < -1.85) return y > 0.34 ? PANEL['engine lid'] : -1; // Gearbox casing stays, its cover goes
  if (z < -0.55 && wide < 0.42 && y > 0.34) return PANEL['engine lid']; // Engine cover & dorsal shark fin
  if (y < 0.24 && wide > 0.40 && z >= -1.85 && z <= 1.35) return PANEL[`${side} wing`]; // Venturi floor edges & bargeboards
  if (wide > 0.34 && y >= 0.20 && y < 0.68 && z >= -1.55 && z <= 0.68) return PANEL[`${side} door`]; // Deeply undercut downwash sidepods
  return -1; // Carbon monocoque safety cell, Halo & roll-hoop structure
}

/** Where the nose ends and the survival cell begins, just ahead of the front axle */
const NOSE_OFF = 2.03;
/** Outer ends of the front wing break off by themselves */
const wingPanelAt = (x: number) => (Math.abs(x) < 0.46 ? PANEL['front bumper'] : PANEL[x > 0 ? 'left tip' : 'right tip']);

export interface Rb19ExteriorParams {
  car: Vehicle;
  shell: THREE.Group;
  windows: readonly THREE.MeshPhysicalMaterial[];
  brakeLights: readonly THREE.MeshStandardMaterial[];
  headlights: readonly THREE.MeshStandardMaterial[];
  reverseLights: THREE.MeshStandardMaterial | readonly THREE.MeshStandardMaterial[];
}

export interface Rb19WheelMaterials {
  rubber: THREE.MeshStandardMaterial;
  alloy: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  caliper: THREE.MeshStandardMaterial;
}

export interface Rb19ExteriorResult {
  makeInteriorShell: () => Shell;
  /** Everything that holds the wheels */
  arms: Arm[];
  armMaterial: THREE.Material;
  wheelMaterials: Rb19WheelMaterials;
  buildWheel: (
    spin: THREE.Group,
    hub: THREE.Group,
    tire: TireSpec,
    side: 1 | -1,
    discR: number,
  ) => THREE.MeshStandardMaterial;
}

// ---------------------------------------------------------------------------
// 2023 Oracle Red Bull Racing RB19 Livery Constants & Node-Safe Texture Helpers
// ---------------------------------------------------------------------------

const RB_NAVY = '#0c1630';
const RB_NAVY_DEEP = '#081024';
const RB_YELLOW = '#fcd700';
const RB_CRIMSON = '#dc143c';
const RB_WHITE = '#f4f6fa';
const PIRELLI_RED = '#e61919';

const ATLAS = 2048;
const Z_MIN = -2.35;
const Z_MAX = 2.78;
const Y_MIN = 0.05;
const Y_MAX = 1.02;
const X_MAX = 0.86;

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
  navy: [0.02, 0.01, 0.23, 0.05] as const,
  yellow: [0.27, 0.01, 0.48, 0.05] as const,
  crimson: [0.52, 0.01, 0.73, 0.05] as const,
  white: [0.77, 0.01, 0.98, 0.05] as const,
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

/** Node-safe procedural CanvasTexture helper (falls back to a valid DataTexture in headless/Node). */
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

/**
 * Draws the iconic charging crimson Red Bull silhouette in normalized local coordinates
 * centered at (0, 0), facing +X when `facingRight = true` (or -X when false).
 */
function drawChargingBull(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  facingRight: boolean,
  withSun = true,
) {
  ctx.save();
  ctx.translate(cx, cy);
  if (!facingRight) ctx.scale(-1, 1);
  ctx.scale(scale, scale);

  if (withSun) {
    const sunGrad = ctx.createRadialGradient(8, -14, 12, 6, -12, 74);
    sunGrad.addColorStop(0, '#ffe442');
    sunGrad.addColorStop(0.75, RB_YELLOW);
    sunGrad.addColorStop(1, '#e8b800');
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(6, -10, 68, 0, Math.PI * 2);
    ctx.fill();
  }

  // Stylized aerodynamic charging Red Bull silhouette (hunched shoulders, horns lowered, flying hooves, whipped tail)
  ctx.fillStyle = RB_CRIMSON;
  ctx.strokeStyle = '#ffdf4d';
  ctx.lineWidth = 2.6;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  // Start at nose/muzzle (rightmost lowered charging head)
  ctx.moveTo(86, 12);
  // Lower jaw & throat
  ctx.quadraticCurveTo(72, 22, 58, 16);
  // Muscular chest plunging down to front right hoof
  ctx.quadraticCurveTo(46, 28, 36, 36);
  ctx.lineTo(54, 52);
  ctx.lineTo(44, 58);
  ctx.lineTo(24, 42);
  // Tucked front left knee
  ctx.lineTo(14, 54);
  ctx.lineTo(4, 48);
  ctx.lineTo(12, 30);
  // Slim muscular belly sweeping back
  ctx.quadraticCurveTo(-18, 22, -46, 18);
  // Extended driving hind legs
  ctx.lineTo(-78, 42);
  ctx.lineTo(-88, 36);
  ctx.lineTo(-56, 8);
  ctx.lineTo(-82, 16);
  ctx.lineTo(-88, 8);
  ctx.lineTo(-54, -8);
  // Arched hindquarters & back
  ctx.quadraticCurveTo(-34, -26, -4, -28);
  // Massive muscular bull shoulder hump
  ctx.quadraticCurveTo(28, -42, 58, -22);
  // Crown of head & sweeping forward horns
  ctx.lineTo(74, -28);
  ctx.quadraticCurveTo(88, -32, 96, -20);
  ctx.quadraticCurveTo(86, -20, 76, -14);
  ctx.lineTo(84, -4);
  ctx.quadraticCurveTo(90, 4, 86, 12);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Dynamic whipped S-curve tail streaming behind the hindquarters
  ctx.strokeStyle = RB_CRIMSON;
  ctx.lineWidth = 6.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-54, -10);
  ctx.bezierCurveTo(-76, -28, -96, -12, -108, -30);
  ctx.stroke();
  // Tail tuft
  ctx.fillStyle = RB_CRIMSON;
  ctx.beginPath();
  ctx.ellipse(-110, -32, 8, 4.5, -0.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function createRb19LiveryAtlas(): THREE.Texture {
  const tex = safeCanvasTexture(ATLAS, ATLAS, 0x0c1630, (ctx) => {
    // Matte midnight navy base across full atlas
    ctx.fillStyle = RB_NAVY;
    ctx.fillRect(0, 0, ATLAS, ATLAS);

    // Bottom solid swatch strip (py 1920..2048)
    ctx.fillStyle = RB_NAVY;
    ctx.fillRect(0, 1920, 512, 128);
    ctx.fillStyle = RB_YELLOW;
    ctx.fillRect(512, 1920, 512, 128);
    ctx.fillStyle = RB_CRIMSON;
    ctx.fillRect(1024, 1920, 512, 128);
    ctx.fillStyle = RB_WHITE;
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

      // Deep matte satin navy vertical tone gradient
      const bg = ctx.createLinearGradient(0, yToY(1.0), 0, yToY(0.06));
      bg.addColorStop(0, '#122147');
      bg.addColorStop(0.55, RB_NAVY);
      bg.addColorStop(1, RB_NAVY_DEEP);
      ctx.fillStyle = bg;
      ctx.fillRect(0, clipTop, ATLAS, clipH);

      // Lower raw-carbon floor & sidepod undercut shadow transition
      fillPoly([[2.78, 0.05], [-2.35, 0.05], [-2.35, 0.16], [2.78, 0.16]], '#11141c');

      // --- Vibrant Red Bull Yellow Nose Tip Cap (z > 2.24) ---
      fillPoly(
        [[2.78, 0.05], [2.16, 0.05], [2.25, 0.34], [2.78, 0.34]],
        RB_YELLOW,
      );
      // Crisp crimson accent stripe bordering the yellow nose cone
      fillPoly(
        [[2.16, 0.05], [2.11, 0.05], [2.20, 0.34], [2.25, 0.34]],
        RB_CRIMSON,
      );

      // --- Iconic Vibrant Yellow Airbox Collar / Roll-Hoop Intake Surround ---
      fillPoly(
        [[-0.26, 0.72], [-0.56, 0.74], [-0.62, 0.99], [-0.26, 0.99]],
        RB_YELLOW,
      );

      // --- Large Charging Crimson Red Bull + Golden Sun on Engine Cover & Shark Fin ---
      const bullX = zToX(-0.98);
      const bullY = yToY(0.735);
      drawChargingBull(ctx, bullX, bullY, 1.48, !isLeft, true);

      // --- Signature Crisp White "#1" World Champion Number on Dorsal Shark Fin ---
      const finNumX = zToX(-1.58);
      const finNumY = yToY(0.815);
      ctx.save();
      ctx.translate(finNumX, finNumY);
      ctx.transform(1, 0, isLeft ? 0.18 : -0.18, 1, 0, 0);
      drawText(ctx, '1', '900 72px', RB_CRIMSON, 4, 3);
      drawText(ctx, '1', '900 72px', RB_WHITE, 0, 0);
      ctx.restore();

      // --- Iconic Sidepod "ORACLE" Branding + Crimson Under-Swoosh ---
      const spFront = zToX(0.42);
      const spRear = zToX(-0.88);
      const spMidX = (spFront + spRear) * 0.5;
      const spMidY = yToY(0.475);
      // Subtle sculpted crimson racing swoosh along lower sidepod ridge
      fillPoly(
        [[0.52, 0.365], [-1.18, 0.255], [-1.22, 0.278], [0.50, 0.388]],
        RB_CRIMSON,
      );
      // Bold crisp white ORACLE wordmark
      ctx.save();
      ctx.translate(spMidX, spMidY);
      ctx.rotate(isLeft ? 0.085 : -0.085);
      ctx.letterSpacing = '10px';
      drawText(ctx, 'ORACLE', '800 58px', RB_WHITE, 0, 0, 440);
      ctx.restore();

      // Secondary authentic RB19 side sponsors: HONDA (rear engine cover), Mobil 1 (monocoque flank), TAG Heuer (nose side)
      ctx.save();
      ctx.letterSpacing = '4px';
      drawText(ctx, 'HONDA', '800 26px', RB_WHITE, zToX(-1.52), yToY(0.49), 150);
      drawText(ctx, 'HRC', 'italic 900 22px', RB_CRIMSON, zToX(-1.14), yToY(0.49), 80);
      drawText(ctx, 'BYBIT', '800 22px', RB_WHITE, zToX(0.84), yToY(0.44), 130);
      drawText(ctx, 'Mobil 1', 'italic 700 20px', RB_WHITE, zToX(1.36), yToY(0.39), 120);
      drawText(ctx, 'TAG', '800 18px', RB_WHITE, zToX(1.82), yToY(0.34), 80);
      ctx.restore();

      // Subtle yellow & crimson cockpit shoulder trim accent
      fillPoly([[0.58, 0.60], [-0.36, 0.63], [-0.36, 0.65], [0.58, 0.62]], RB_CRIMSON);

      ctx.restore();
    };

    drawSide(leftPx, leftPy, 0, 676, true);
    drawSide(rightPx, rightPy, 680, 676, false);

    // --- Top Plan View (py 1360..1916) ---
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 1360, ATLAS, 556);
    ctx.clip();

    ctx.fillStyle = RB_NAVY;
    ctx.fillRect(0, 1360, ATLAS, 556);

    const fillTopPoly = (pts: [number, number][], color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(topPx(pts[0][1]), topPy(pts[0][0]));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(topPx(pts[i][1]), topPy(pts[i][0]));
      ctx.closePath();
      ctx.fill();
    };

    // Vibrant Yellow Nose Cone Tip (z > 2.24)
    fillTopPoly([[0.32, 2.78], [-0.32, 2.78], [-0.32, 2.24], [0.32, 2.24]], RB_YELLOW);
    // Crisp crimson band behind yellow nose tip
    fillTopPoly([[0.32, 2.24], [-0.32, 2.24], [-0.32, 2.19], [0.32, 2.19]], RB_CRIMSON);

    // Twin Head-to-Head Charging Crimson Red Bulls + Golden Sun on Yellow Nose Cone (readable from front!)
    ctx.save();
    ctx.translate(topPx(2.47), topPy(0));
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = '#ffdf20';
    ctx.beginPath();
    ctx.arc(0, 0, 26, 0, Math.PI * 2);
    ctx.fill();
    drawChargingBull(ctx, -20, 0, 0.24, true, false);
    drawChargingBull(ctx, 20, 0, 0.24, false, false);
    ctx.restore();

    // Bold World Champion "#1" on Upper Nose Deck (z = 1.76, readable from front!)
    ctx.save();
    ctx.translate(topPx(1.76), topPy(0));
    ctx.rotate(-Math.PI / 2);
    ctx.transform(1, 0, -0.16, 1, 0, 0);
    drawText(ctx, '1', '900 74px', RB_CRIMSON, 4, 3);
    drawText(ctx, '1', '900 74px', RB_WHITE, 0, 0);
    ctx.restore();

    // Subtle "ORACLE" & "BYBIT" nose/chassis top lettering
    ctx.save();
    ctx.translate(topPx(1.22), topPy(0));
    ctx.rotate(-Math.PI / 2);
    ctx.letterSpacing = '4px';
    drawText(ctx, 'ORACLE', '800 22px', RB_WHITE, 0, 0, 140);
    ctx.restore();

    // Vibrant Yellow Airbox Top Crown (z in [-0.56, -0.26])
    fillTopPoly([[0.20, -0.26], [-0.20, -0.26], [-0.18, -0.58], [0.18, -0.58]], RB_YELLOW);

    // Subtle crimson aero pinstripes tracing the downwash sidepod upper crests
    for (const s of [-1, 1]) {
      fillTopPoly(
        [[s * 0.78, 0.44], [s * 0.74, 0.44], [s * 0.34, -1.28], [s * 0.38, -1.28]],
        RB_CRIMSON,
      );
      // Subtle top-deck ORACLE / Red Bull accent on wide sidepod shoulder
      ctx.save();
      ctx.translate(topPx(-0.18), topPy(s * 0.56));
      ctx.rotate(s > 0 ? Math.PI : 0);
      ctx.letterSpacing = '6px';
      drawText(ctx, 'Red Bull', 'italic 800 26px', RB_WHITE, 0, 0, 210);
      ctx.restore();
    }

    ctx.restore();
  }, 16);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Clones a cached texture handle with independent tiling so shared `pbrTextures` cache stays pristine. */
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

/** Node-safe grayscale relief canvas -> OpenGL tangent-space normal map via `bakeNormalFromCanvas`. */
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

/** Subtle paired roughness map for RB19 matte-satin racing navy (~0.40) vs crisp vinyl decals (~0.34). */
function createRb19RoughnessMap(): THREE.Texture {
  const MATTE_NAVY = 'rgb(102, 102, 102)'; // ~0.40 matte-satin Red Bull F1 paint
  const SATIN_GRAPHIC = 'rgb(86, 86, 86)'; // ~0.34 slightly sleeker vinyl yellow/crimson/white graphics
  const tex = safeCanvasTexture(1024, 1024, 0x666666, (ctx) => {
    ctx.fillStyle = MATTE_NAVY;
    ctx.fillRect(0, 0, 1024, 1024);
    // Bottom swatch strip (py 960..1024): navy matte-satin; yellow/crimson/white satin graphics
    ctx.fillStyle = MATTE_NAVY;
    ctx.fillRect(0, 960, 256, 64);
    ctx.fillStyle = SATIN_GRAPHIC;
    ctx.fillRect(256, 960, 768, 64);

    // Side & top yellow nose tip, yellow airbox collar, and bull/ORACLE zones
    const half = (fn: (v: number) => number, v: number) => fn(v) * 0.5;
    for (const [xFn, yFn] of [[leftPx, leftPy], [rightPx, rightPy]] as const) {
      // Yellow nose & airbox collar
      ctx.fillStyle = SATIN_GRAPHIC;
      ctx.fillRect(Math.min(half(xFn, 2.78), half(xFn, 2.16)), half(yFn, 0.34), Math.abs(half(xFn, 2.78) - half(xFn, 2.16)), Math.abs(half(yFn, 0.05) - half(yFn, 0.34)));
      ctx.fillRect(Math.min(half(xFn, -0.26), half(xFn, -0.62)), half(yFn, 0.99), Math.abs(half(xFn, -0.26) - half(xFn, -0.62)), Math.abs(half(yFn, 0.72) - half(yFn, 0.99)));
      // Engine cover sun & charging bull emblem
      ctx.beginPath();
      ctx.arc(half(xFn, -0.98), half(yFn, 0.735), 54, 0, Math.PI * 2);
      ctx.fill();
    }
    // Top yellow nose & airbox crown
    ctx.fillStyle = SATIN_GRAPHIC;
    ctx.fillRect(Math.min(half(topPx, 2.20), half(topPx, 2.78)), half(topPy, 0.32), Math.abs(half(topPx, 2.78) - half(topPx, 2.20)), Math.abs(half(topPy, -0.32) - half(topPy, 0.32)));
    ctx.fillRect(Math.min(half(topPx, -0.58), half(topPx, -0.26)), half(topPy, 0.20), Math.abs(half(topPx, -0.26) - half(topPx, -0.58)), Math.abs(half(topPy, -0.20) - half(topPy, 0.20)));
  }, 8, true);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Baked tangent-space normal map for the 18-inch 2023 F1 carbon aero wheel cover dish:
 * concentric aerodynamic step rings, 10 radial cooling louver flutes, and central nut recess.
 */
function createWheelCoverNormalMap(): THREE.Texture {
  return safeNormalFromCanvas(512, 512, (ctx) => {
    const cx = 256;
    const cy = 256;
    const R = 236;

    // Neutral recessed base dish height
    ctx.fillStyle = '#787878';
    ctx.fillRect(0, 0, 512, 512);

    // Smooth dished radial crown with outer rim bead step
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

    // 10 radial aerodynamic louver flutes & beveled cooling vanes
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a);

      // Recessed louver channel beside each raised vane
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

    // Concentric molded aerodynamic trim rings & center-lock socket bevel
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

/**
 * Combined 1024×512 wing & endplate livery texture:
 * - Upper half (v in [0.5..1.0]): Matte navy + bold white "ORACLE" + crimson accent stripe (DRS rear flap & front upper flap)
 * - Lower half (v in [0.0..0.5]): Matte carbon/navy + bold white "HONDA" + Red Bull yellow/crimson slash (rear wing endplates)
 */
function createWingDecalTexture(): THREE.Texture {
  const tex = safeCanvasTexture(1024, 512, 0x0c1630, (ctx) => {
    // Upper half (py 0..256 -> v 0.5..1.0): Rear DRS Flap / Front Wing Upper Flap
    ctx.fillStyle = RB_NAVY;
    ctx.fillRect(0, 0, 1024, 256);
    ctx.fillStyle = RB_CRIMSON;
    ctx.fillRect(0, 224, 1024, 18);
    ctx.fillStyle = RB_YELLOW;
    ctx.fillRect(0, 242, 1024, 14);
    ctx.save();
    ctx.letterSpacing = '24px';
    drawText(ctx, 'ORACLE', '800 118px', RB_WHITE, 512, 118, 920);
    ctx.restore();

    // Lower half (py 256..512 -> v 0.0..0.5): Curved Rear Wing Endplate Outer Graphics
    ctx.fillStyle = '#141822';
    ctx.fillRect(0, 256, 1024, 256);
    // Bold angled Red Bull yellow + crimson graphic slash at top/rear of endplate
    ctx.fillStyle = RB_YELLOW;
    ctx.beginPath();
    ctx.moveTo(0, 256);
    ctx.lineTo(310, 256);
    ctx.lineTo(185, 512);
    ctx.lineTo(0, 512);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = RB_CRIMSON;
    ctx.beginPath();
    ctx.moveTo(275, 256);
    ctx.lineTo(385, 256);
    ctx.lineTo(260, 512);
    ctx.lineTo(150, 512);
    ctx.closePath();
    ctx.fill();
    ctx.save();
    ctx.letterSpacing = '12px';
    drawText(ctx, 'HONDA', '800 84px', RB_WHITE, 645, 378, 520);
    ctx.restore();
    drawText(ctx, 'ORACLE RED BULL RACING', '700 28px', RB_YELLOW, 645, 456, 540);
  }, 16);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** 2023 Max Verstappen #1 white / gold / crimson racing helmet procedural livery texture. */
function createHelmetTexture(): THREE.Texture {
  const tex = safeCanvasTexture(512, 256, 0xf2f4f8, (ctx) => {
    ctx.fillStyle = '#f4f6fa';
    ctx.fillRect(0, 0, 512, 256);
    // Iconic gold crown & lion-crest accents
    const g = ctx.createLinearGradient(0, 0, 0, 86);
    g.addColorStop(0, '#f7c932');
    g.addColorStop(1, '#d89b12');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 72);
    // Midnight navy lower chin & Red Bull flank stripes
    ctx.fillStyle = RB_NAVY;
    ctx.fillRect(0, 174, 512, 82);
    // Dynamic crimson speed chevrons on both sides
    ctx.fillStyle = RB_CRIMSON;
    ctx.fillRect(0, 148, 512, 28);
    // Gold & crimson Red Bull visor brow strip
    ctx.fillStyle = RB_YELLOW;
    ctx.fillRect(0, 72, 512, 12);
    drawText(ctx, 'Red Bull', 'italic 900 28px', RB_CRIMSON, 128, 118);
    drawText(ctx, 'Red Bull', 'italic 900 28px', RB_CRIMSON, 384, 118);
  }, 8);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * 1024×1024 18-inch Pirelli P Zero Soft tyre texture:
 * - Main circular area (center 512,512, radius 450): radial sidewall with crisp `#e61919` Pirelli Soft ring + curved PIRELLI / P ZERO lettering!
 * - Corner margin (u,v in [0.01..0.06]): dark matte satin-black slick tread rubber (zero red bleed onto tread).
 */
function createPirelliSoftTexture(): THREE.Texture {
  const tex = safeCanvasTexture(1024, 1024, 0x16171a, (ctx) => {
    const cx = 512;
    const cy = 512;
    const R = 450; // maps to tyre outer radius

    // Ultra-matte scrubbed slick tread rubber base (#151619) with subtle longitudinal tire-graining bands
    ctx.fillStyle = '#151619';
    ctx.fillRect(0, 0, 1024, 1024);
    ctx.fillStyle = '#1a1b1f';
    for (let tx = 8; tx < 110; tx += 14) ctx.fillRect(tx, 0, 5, 110);

    // Subtle concentric vulcanized charcoal-black sidewall moulding ribs (#18191c)
    const grad = ctx.createRadialGradient(cx, cy, R * 0.62, cx, cy, R);
    grad.addColorStop(0, '#121316');
    grad.addColorStop(0.45, '#1a1b1f');
    grad.addColorStop(0.82, '#17181c');
    grad.addColorStop(1, '#141518');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    // Helper to draw curved radial text cleanly along sidewall radius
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

    // Iconic 18" Pirelli P Zero Soft RED sidewall ring (broken cleanly around text blocks)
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

    // Crisp outer pinstripe accents inside the red ring
    ctx.strokeStyle = '#ff3838';
    ctx.lineWidth = 3;
    for (const [a0, a1] of arcs) {
      ctx.beginPath();
      ctx.arc(cx, cy, ringR + 10, a0, a1);
      ctx.stroke();
    }

    // Curved "PIRELLI" (top & bottom) and "P ZERO" (left & right) sidewall branding
    drawArcText('PIRELLI', ringR, -Math.PI / 2, 0.088, PIRELLI_RED, 34);
    drawArcText('PIRELLI', ringR, Math.PI / 2, 0.088, PIRELLI_RED, 34);
    drawArcText('P ZERO', ringR, 0, 0.082, '#f2f4f8', 30);
    drawArcText('P ZERO', ringR, Math.PI, 0.082, '#f2f4f8', 30);
  }, 16);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Paired linear roughness map for Pirelli P Zero Soft tyres (ultra-matte 0.94 tread vs 0.90 sidewall vs 0.78 ink). */
function createPirelliRoughnessMap(): THREE.Texture {
  const tex = safeCanvasTexture(512, 512, 0xeeeeee, (ctx) => {
    const cx = 256;
    const cy = 256;
    const R = 225;

    // Wide scrubbed F1 slick tread: ultra-matte vulcanized rubber (~0.94)
    ctx.fillStyle = 'rgb(240,240,240)';
    ctx.fillRect(0, 0, 512, 512);

    // Molded sidewall rubber: ~0.90 with matte shoulder transition
    const grad = ctx.createRadialGradient(cx, cy, R * 0.60, cx, cy, R);
    grad.addColorStop(0, 'rgb(230,230,230)');
    grad.addColorStop(0.65, 'rgb(228,228,228)');
    grad.addColorStop(1, 'rgb(238,238,238)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    // Subtle satin painted ink contrast along Pirelli red sidewall ring (~0.78)
    ctx.strokeStyle = 'rgb(198,198,198)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.785, 0, Math.PI * 2);
    ctx.stroke();
  }, 8, true);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Baked tangent-space normal map aligned pixel-for-pixel with `createPirelliSoftTexture()`:
 * molded shoulder contour bevel, central tread mold seam, concentric vulcanized sidewall ribs,
 * and subtly embossed `PIRELLI` / `P ZERO` sidewall lettering + ring.
 */
function createPirelliNormalMap(): THREE.Texture {
  return safeNormalFromCanvas(512, 512, (ctx) => {
    const cx = 256;
    const cy = 256;
    const R = 225;

    // Neutral tread rubber base with subtle central vulcanization mold seam & faint scrubbed graining
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 512, 512);
    ctx.fillStyle = '#8e8e8e';
    ctx.fillRect(26, 0, 3, 72);
    ctx.fillStyle = '#767676';
    for (let tx = 4; tx < 64; tx += 7) ctx.fillRect(tx, 0, 2, 72);

    // Molded sidewall contour profile: subtle bead lip -> concave lower sidewall -> crowned outer shoulder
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

    // Concentric molded sidewall reinforcement ribs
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

    // Subtly embossed Pirelli Soft sidewall ring + lettering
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

    const drawEmbossedArcText = (text: string, radius: number, centerAngle: number, stepRad: number, sizePx: number) => {
      ctx.save();
      ctx.fillStyle = '#c8c8c8';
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
    drawEmbossedArcText('PIRELLI', ringR, -Math.PI / 2, 0.088, 17);
    drawEmbossedArcText('PIRELLI', ringR, Math.PI / 2, 0.088, 17);
    drawEmbossedArcText('P ZERO', ringR, 0, 0.082, 15);
    drawEmbossedArcText('P ZERO', ringR, Math.PI, 0.082, 15);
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

/** Stamps clean box/triplanar world-space UVs so tiled carbon weave renders with uniform scale on any mesh. */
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

/** Projects crisp distortion-free tri-zone RB19 livery atlas UVs onto any indexed BufferGeometry in car coordinates. */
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

  const navyU = (SWATCH.navy[0] + SWATCH.navy[2]) * 0.5;
  const navyV = (SWATCH.navy[1] + SWATCH.navy[3]) * 0.5;

  const uvForZone = (zone: number, x: number, y: number, z: number): [number, number] => {
    if (zone === 0) return [pxToU(topPx(z)), pyToV(topPy(x))];
    if (zone === 1) return [pxToU(leftPx(z)), pyToV(leftPy(y))];
    if (zone === 2) return [pxToU(rightPx(z)), pyToV(rightPy(y))];
    return [navyU, navyV];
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
        // Front/rear facing tips near the yellow nose still project cleanly from top!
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

/**
 * Builds a sleek, wind-tunnel-profiled oval carbon suspension arm / wishbone leg / pushrod
 * bridging exact 3D points `from` and `to`.
 */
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
  pitchRad: number; // positive pitches trailing edge upward (downforce angle of attack)
  thickness: number;
  camber: number;
}

/**
 * Builds a true 3D swept, cambered, twisted F1 airfoil wing element across `spanSamples` (ordered from -X to +X)
 * with smooth outward normals, closed endcaps, and clean [uMin..uMax, vMin..vMax] UV coordinates.
 */
function buildSweptAirfoil(
  samples: AirfoilSpanSample[],
  uvRect: readonly [number, number, number, number] = [0, 0, 1, 1],
): THREE.BufferGeometry {
  // Split upper surface (t: 0 -> 1) and lower surface (t: 0 -> 1) cleanly so BOTH front-facing upper
  // and rear-facing lower surfaces get upright, non-mirrored UVs for ORACLE wing branding!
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
  // Ring order: upper LE->TE (0..halfSteps), then lower TE->LE (halfSteps+1..2*halfSteps+1)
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

      // Upper/front surface: viewed from +Z (-X is left, +X is right -> uFrac);
      // Lower/rear surface: viewed from -Z (+X is left, -X is right -> 1 - uFrac).
      // On both surfaces, t=1 is higher trailing edge -> v1 (top of text)!
      const u = u0 + (u1 - u0) * (isUpper ? uFrac : 1 - uFrac);
      const v = v0 + (v1 - v0) * t;
      uvs.push(u, v);
    }
  }

  for (let i = 0; i < spanCount - 1; i++) {
    // Upper surface quads
    for (let j = 0; j < halfSteps; j++) {
      const a = i * ringCount + j;
      const b = (i + 1) * ringCount + j;
      const c = i * ringCount + j + 1;
      const d = (i + 1) * ringCount + j + 1;
      idx.push(a, b, c, b, d, c);
    }
    // Lower surface quads
    const loStart = halfSteps + 1;
    for (let j = loStart; j < ringCount - 1; j++) {
      const a = i * ringCount + j;
      const b = (i + 1) * ringCount + j;
      const c = i * ringCount + j + 1;
      const d = (i + 1) * ringCount + j + 1;
      idx.push(a, b, c, b, d, c);
    }
  }

  // Cap both wingtips cleanly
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

/**
 * Lofts a closed cross-section loop `(x, y)` along `zs` (ascending Z) for asymmetric side volumes
 * (like the deeply undercut left/right Adrian Newey downwash sidepods), automatically mirroring cleanly for `side = -1`.
 */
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

  // Watertight front & rear endcaps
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

/**
 * Builds an 18-inch F1 slick tyre `BufferGeometry` with 56 radial segments (exact 4×14 multiple for `tattered()`)
 * and zero-seam planar sidewall UVs so the Pirelli P Zero Soft red ring + lettering render razor-sharp
 * on both sidewalls while the wide slick tread stays pure satin-black rubber.
 */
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

  const sideScale = 450 / 1024; // matches R = 450 in 1024×1024 Pirelli texture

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
    // Zone 1 = sidewall (planar radial disc UV), Zone 0 = wide slick tread (clean dark rubber corner swatch)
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
          const u = 0.5 + (pz / r) * sideScale * sign;
          const v = 0.5 + (py / r) * sideScale;
          outUv.push(u, v);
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
// Complete 2023 Formula 1 Oracle Red Bull Racing RB19 Exterior Builder
// ---------------------------------------------------------------------------

export function buildRb19Exterior(params: Rb19ExteriorParams): Rb19ExteriorResult {
  const { car, shell, windows, brakeLights } = params;
  const { spec } = car;

  // Axle anchors matched to Vehicle spec (defaults to exact RB19 3.60 m wheelbase)
  const frontZ = spec.front.z;
  const rearZ = spec.rear.z;
  const frontAxleY = spec.front.tire.radius;
  const rearAxleY = spec.rear.tire.radius;
  const frontInX = Math.max(0.50, spec.front.halfTrack - spec.front.tire.width * 0.5 - 0.012);
  const rearInX = Math.max(0.46, spec.rear.halfTrack - spec.rear.tire.width * 0.5 - 0.012);

  // --- Authentic 2023 RB19 Matte-Satin Racing Navy, Raw 2×2 Twill Carbon & Racing PBR Materials ---
  const liveryMap = createRb19LiveryAtlas();
  const liveryRoughnessMap = createRb19RoughnessMap();
  const paintFlakeNormal = cloneTiledTexture(microFlakeNormal(), 22, 22);
  const carbonPbr = carbonTwillPbr(2, 2);
  const tiPbr = brushedMetalPbr('titanium');
  const grilleBase = meshGrillePbr();
  const radiatorMap = cloneTiledTexture(grilleBase.map, 3, 2);
  const radiatorNormal = cloneTiledTexture(grilleBase.normalMap, 3, 2);
  const radiatorRough = cloneTiledTexture(grilleBase.roughnessMap, 3, 2);
  const wingDecalMap = createWingDecalTexture();
  const helmetMap = createHelmetTexture();

  const paint = mirrorStreet(
    enhanceCarPaint(
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: liveryMap,
        roughnessMap: liveryRoughnessMap,
        side: THREE.DoubleSide,
      }),
      { metalness: 0.24, roughness: 1.0, clearcoatRoughness: 0.24, envMapIntensity: 1.48, flopStrength: 0.30 },
    ),
  );
  // Authentic RB19 matte-satin metallic finish with subtle clearcoat micro-flake depth
  paint.clearcoat = 0.28;
  paint.clearcoatNormalMap = paintFlakeNormal;
  paint.clearcoatNormalScale = new THREE.Vector2(0.04, 0.04);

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
      metalness: 0.18,
      roughness: 0.34,
      clearcoat: 0.26,
      clearcoatRoughness: 0.24,
      clearcoatNormalMap: paintFlakeNormal,
      clearcoatNormalScale: new THREE.Vector2(0.03, 0.03),
      envMapIntensity: 1.42,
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

  const tCamFluoMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xeaff00,
      emissive: 0x262c00,
      emissiveIntensity: 0.45,
      metalness: 0.08,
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
      color: 0x0e182a,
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
      if (mat === paint) stampSwatchUV(geo, SWATCH.navy);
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
  // 1. MONOCOQUE SURVIVAL CELL, DROOPING NOSECONE & SCULPTED ENGINE COVER
  // =========================================================================
  const zTail = -2.26;
  const zNose = 2.74;

  // Spine top height along Z (airbox crown reaches 0.96 m at z = -0.36; nose droops cleanly to 0.215 m at z = +2.74)
  const spineTop = curve([
    [zTail, 0.425],
    [-2.02, 0.485],
    [-1.72, 0.625],
    [-1.30, 0.775],
    [-0.86, 0.890],
    [-0.48, 0.952],
    [-0.35, 0.960], // Top of triangular F1 airbox roll-hoop!
    [-0.24, 0.650], // Drops steeply behind driver headrest into open cockpit
    [0.44, 0.628], // Front cockpit coaming lip
    [0.72, 0.618],
    [1.22, 0.578],
    [1.68, 0.518],
    [1.96, 0.468], // Front axle bulkhead
    [2.32, 0.355],
    [2.58, 0.268],
    [zNose, 0.215], // Sleek yellow RB19 nose tip
  ]);

  // Monocoque lower keel height along Z (high nose ahead of T-tray, flush floor keel from z = 1.05 back to -2.15)
  const keelBot = curve([
    [zTail, 0.255],
    [-1.96, 0.165],
    [-1.60, 0.088],
    [0.95, 0.088],
    [1.36, 0.168],
    [1.76, 0.252],
    [1.96, 0.272],
    [2.35, 0.220],
    [2.60, 0.185],
    [zNose, 0.165],
  ]);

  // Central monocoque / engine-cover half-width along Z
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
    [1.96, 0.162], // Slender front suspension bulkhead
    [2.34, 0.120],
    [2.60, 0.086],
    [zNose, 0.056],
  ]);

  // Upper airbox / cannon shoulder width (narrows sharply around the triangular airbox at z = -0.35, widens into RB19 cooling cannons!)
  const upperHalfW = curve([
    [zTail, 0.075],
    [-1.90, 0.105],
    [-1.45, 0.175],
    [-0.96, 0.215],
    [-0.52, 0.185],
    [-0.35, 0.138], // Triangular airbox intake crown
    [-0.22, 0.265], // Cockpit coaming rim
    [0.44, 0.255],
    [0.85, 0.225],
    [1.45, 0.180],
    [1.96, 0.138],
    [2.40, 0.098],
    [zNose, 0.044],
  ]);

  const fuseZs = [
    ...range(zTail, -0.44, 34),
    ...range(-0.43, -0.22, 12), // Dense transition at airbox face & cockpit rear bulkhead
    ...range(-0.20, 0.48, 16), // Cockpit tub opening
    ...range(0.50, 2.52, 36), // Forward monocoque & slender drooping nosecone
    ...range(2.55, zNose, 8), // Rounded yellow nose tip
  ].filter((z, i, arr) => i === 0 || z - arr[i - 1] > 0.004);

  const fuselageSection = (z: number): Point[] => {
    const bot = keelBot(z);
    const top = spineTop(z);
    const hw = monoHalfW(z);
    const uw = Math.min(hw * 0.96, upperHalfW(z));
    const h = Math.max(0.035, top - bot);

    // Smooth open cockpit recess between z = -0.22 and z = +0.42
    const cockpitOpen = smoothstep(-0.26, -0.14, z) * (1 - smoothstep(0.36, 0.48, z));
    // RB19 engine-cover cannon shoulder bulge along z = -1.65..-0.45
    const cannon = smoothstep(-1.72, -1.25, z) * (1 - smoothstep(-0.55, -0.35, z));

    // Tip nose rounding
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
    const x3 = (hw * 0.94 + cannon * 0.032) * wScale;
    const x4 = (uw * 0.96 + cannon * 0.025) * wScale;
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

  // --- What only a crash lays bare ---
  // Bulkhead at the end of the survival cell, with the four studs of the nose, dampers and brake cylinders
  const ahead = fuselageSection(NOSE_OFF - 0.035).map(([x, y]) => new THREE.Vector2(x * 0.985, y));
  const face = new THREE.Shape([...ahead, ...[...ahead].reverse().slice(1).map((p) => new THREE.Vector2(-p.x, p.y))]);
  add(new THREE.ExtrudeGeometry(face, { depth: 0.02, bevelEnabled: false }), darkCarbon, 0, 0, NOSE_OFF - 0.045, { panel: -1, cabin: false });
  const plate = NOSE_OFF - 0.02;
  for (const s of [-1, 1] as const) {
    for (const y of [0.3, 0.41]) add(new THREE.CylinderGeometry(0.011, 0.011, 0.045, 8).rotateX(Math.PI / 2), titanium, s * 0.115, y, plate, { panel: -1, cabin: false });
    add(new THREE.CylinderGeometry(0.02, 0.02, 0.05, 12).rotateX(Math.PI / 2), titanium, s * 0.045, 0.36, plate, { panel: -1, cabin: false });
    add(new THREE.CylinderGeometry(0.014, 0.014, 0.13, 10).rotateZ(Math.PI / 2 + s * 0.25), titanium, s * 0.05, 0.305, plate, { panel: -1, cabin: false });
    // Radiator at a slant in each sidepod, the tubes that take a hit from the side, and a coolant pipe
    add(new THREE.BoxGeometry(0.035, 0.25, 0.66).rotateZ(-s * 0.4), radiatorCoreMat, s * 0.4, 0.37, 0.02, { panel: -1, cabin: false });
    for (let k = 0; k < 9; k++) add(new THREE.BoxGeometry(0.012, 0.235, 0.01).rotateZ(-s * 0.4), darkCarbon, s * 0.42, 0.367, -0.28 + k * 0.075, { panel: -1, cabin: false, castShadow: false });
    for (const y of [0.2, 0.47]) add(new THREE.CylinderGeometry(0.035, 0.045, 0.26, 10).rotateZ(-s * Math.PI / 2), darkCarbon, s * 0.4, y, 0.43, { panel: -1, cabin: false });
    add(new THREE.CylinderGeometry(0.018, 0.018, 0.62, 8).rotateX(Math.PI / 2 - 0.12), titanium, s * 0.37, 0.4, -0.62, { panel: -1, cabin: false });
    // Cylinder bank, and exhaust pipes that come together towards the turbocharger
    add(new THREE.BoxGeometry(0.1, 0.13, 0.42).rotateZ(-s * 0.7), titanium, s * 0.135, 0.5, -0.92, { panel: -1, cabin: false });
    for (let k = 0; k < 3; k++) {
      const pipe = new THREE.CatmullRomCurve3([new THREE.Vector3(s * 0.19, 0.47, -0.79 - k * 0.13), new THREE.Vector3(s * 0.225, 0.42, -0.86 - k * 0.12), new THREE.Vector3(s * 0.16, 0.46, -1.2), new THREE.Vector3(s * 0.05, 0.55, -1.27)]);
      add(new THREE.TubeGeometry(pipe, 10, 0.017, 6), titanium, 0, 0, 0, { panel: -1, cabin: false });
    }
  }
  // Fuel cell wall, engine block, plenum, turbocharger and gearbox
  add(new THREE.BoxGeometry(0.42, 0.4, 0.05), darkCarbon, 0, 0.45, -0.6, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.24, 0.26, 0.5), darkCarbon, 0, 0.32, -0.92, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.07, 0.085, 0.4, 14).rotateX(Math.PI / 2), darkCarbon, 0, 0.625, -0.9, { panel: -1, cabin: false });
  add(new THREE.TorusGeometry(0.06, 0.032, 8, 16), titanium, 0, 0.56, -1.3, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.1, 0.13, 0.72, 10).rotateX(Math.PI / 2), darkCarbon, 0, 0.33, -1.55, { panel: -1, cabin: false });

  // Matte dark carbon cockpit tub floor & inner walls (so exterior views see a clean deep dark cockpit!)
  add(new THREE.BoxGeometry(0.36, 0.14, 0.72), darkCarbon, 0, 0.34, 0.08, { panel: -1, cabin: false });
  // Padded black FIA headrest foam surround (tagged cabin: true so Cockpit cam uses Rb19Interior's headrest!)
  add(new THREE.BoxGeometry(0.42, 0.13, 0.18), darkCarbon, 0, 0.625, -0.24, { panel: -1, cabin: true });
  for (const s of [-1, 1]) {
    add(new THREE.BoxGeometry(0.055, 0.11, 0.34), darkCarbon, s * 0.215, 0.615, -0.04, { panel: -1, cabin: true });
  }

  // --- Triangular F1 Airbox Intake Opening, Yellow Collar & Roll-Hoop Divider ---
  const airboxFaceZ = -0.352;
  // Dark recessed triangular-oval intake cavity
  const intakeShape = new THREE.Shape();
  intakeShape.moveTo(0, 0.935);
  intakeShape.quadraticCurveTo(0.118, 0.918, 0.098, 0.805);
  intakeShape.quadraticCurveTo(0, 0.778, -0.098, 0.805);
  intakeShape.quadraticCurveTo(-0.118, 0.918, 0, 0.935);
  const intakeGeo = ensureIndexed(new THREE.ExtrudeGeometry(intakeShape, { depth: 0.08, bevelEnabled: false }));
  add(intakeGeo, darkCarbon, 0, 0, airboxFaceZ - 0.072, { panel: -1, cabin: false });
  // Vibrant yellow sculpted outer airbox intake lip frame
  const collarShape = new THREE.Shape();
  collarShape.moveTo(0, 0.958);
  collarShape.quadraticCurveTo(0.145, 0.935, 0.122, 0.785);
  collarShape.quadraticCurveTo(0, 0.758, -0.122, 0.785);
  collarShape.quadraticCurveTo(-0.145, 0.935, 0, 0.958);
  const collarHole = new THREE.Path();
  collarHole.moveTo(0, 0.934);
  collarHole.quadraticCurveTo(0.115, 0.916, 0.096, 0.804);
  collarHole.quadraticCurveTo(0, 0.780, -0.096, 0.804);
  collarHole.quadraticCurveTo(-0.115, 0.916, 0, 0.934);
  collarShape.holes.push(collarHole);
  const collarGeo = ensureIndexed(
    new THREE.ExtrudeGeometry(collarShape, { depth: 0.045, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2 }),
  );
  stampSwatchUV(collarGeo, SWATCH.yellow);
  add(collarGeo, paint, 0, 0, airboxFaceZ - 0.025, { panel: -1, cabin: false });
  // Central vertical carbon structural roll-hoop divider vane inside airbox mouth
  add(new THREE.BoxGeometry(0.016, 0.135, 0.09), darkCarbon, 0, 0.865, airboxFaceZ - 0.025, { panel: -1, cabin: false });

  // --- Dorsal Shark Fin (flows seamlessly from airbox crown down the engine cover spine!) ---
  const finShape = new THREE.Shape();
  finShape.moveTo(-0.46, 0.942);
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

  // --- FIA Onboard T-Cam Pod (Black Carbon + Fluorescent-Yellow Wings, Dual Front & Rear Wide-Angle Lenses) ---
  // Slim swept carbon mounting stalk rising cleanly atop the airbox roll-hoop (y ~ 0.96..1.00, z ~ -0.34)
  const tCamStalk = baked(new THREE.BoxGeometry(0.022, 0.068, 0.072), 0, 0.976, -0.345, -0.16, 0, 0);
  stampCarbonUV(tCamStalk, 2.4);
  add(tCamStalk, carbon, 0, 0, 0, { panel: -1, cabin: true });
  // Carbon collar base fillet on roll-hoop crown
  const tCamBase = baked(new THREE.BoxGeometry(0.044, 0.018, 0.088), 0, 0.952, -0.348);
  stampCarbonUV(tCamBase, 2.6);
  add(tCamBase, carbon, 0, 0, 0, { panel: -1, cabin: true });
  // Signature fluorescent-yellow FIA onboard T-Cam horizontal aero bar at y = 1.004, z = -0.338
  const tCamBar = baked(new THREE.BoxGeometry(0.242, 0.026, 0.056), 0, 1.004, -0.338);
  add(tCamBar, tCamFluoMat, 0, 0, 0, { panel: -1, cabin: true });
  // Sculpted black carbon central T-Cam housing + beveled endcap fairings
  const tCamCenter = baked(new THREE.BoxGeometry(0.068, 0.031, 0.062), 0, 1.004, -0.338);
  stampCarbonUV(tCamCenter, 2.8);
  add(tCamCenter, carbon, 0, 0, 0, { panel: -1, cabin: true });
  for (const s of [-1, 1] as const) {
    // Black carbon camera pod tips
    const podTip = baked(new THREE.BoxGeometry(0.032, 0.029, 0.060), s * 0.106, 1.004, -0.338);
    stampCarbonUV(podTip, 3.0);
    add(podTip, carbon, 0, 0, 0, { panel: -1, cabin: true });
    // Dual wide-angle glossy glass camera lenses facing BOTH forward (+Z) and rearward (-Z) + titanium lens bezels
    for (const dir of [-1, 1] as const) {
      const lz = -0.338 + dir * 0.031;
      add(new THREE.TorusGeometry(0.0085, 0.0018, 8, 16), titanium, s * 0.104, 1.004, lz, { panel: -1, cabin: true, castShadow: false });
      add(new THREE.SphereGeometry(0.0078, 12, 8).scale(1, 1, 0.55), visorMat, s * 0.104, 1.004, lz + dir * 0.0015, { panel: -1, cabin: true, castShadow: false });
    }
  }

  // --- Nosecone L-Shaped Pitot-Tube & Kiel-Probe Rake Sensor (centrally ahead of cockpit, panel: -1) ---
  const pitotZ = 1.66;
  const pitotBaseY = spineTop(pitotZ);
  // Slender swept carbon aero blade mast
  const pitotMast = baked(new THREE.BoxGeometry(0.006, 0.072, 0.018), 0, pitotBaseY + 0.034, pitotZ, 0.14, 0, 0);
  stampCarbonUV(pitotMast, 3.5);
  add(pitotMast, carbon, 0, 0, 0, { panel: -1, cabin: false });
  // Titanium mounting boss on upper nosecone deck
  add(new THREE.CylinderGeometry(0.009, 0.011, 0.008, 10), titanium, 0, pitotBaseY + 0.002, pitotZ, { panel: -1, cabin: false });
  // Slender horizontal brushed-titanium forward pitot tube (L-shaped main sensor + twin micro pressure ports)
  add(new THREE.CylinderGeometry(0.0028, 0.0034, 0.115, 8).rotateX(Math.PI / 2), titanium, 0, pitotBaseY + 0.068, pitotZ + 0.048, { panel: -1, cabin: false });
  add(new THREE.CylinderGeometry(0.0018, 0.0018, 0.048, 6).rotateX(Math.PI / 2), titanium, 0, pitotBaseY + 0.052, pitotZ + 0.022, { panel: -1, cabin: false });
  for (const s of [-1, 1] as const) {
    add(new THREE.CylinderGeometry(0.0016, 0.0016, 0.042, 6).rotateX(Math.PI / 2), titanium, s * 0.014, pitotBaseY + 0.064, pitotZ + 0.024, { panel: -1, cabin: false });
    add(new THREE.BoxGeometry(0.028, 0.003, 0.006), titanium, 0, pitotBaseY + 0.064, pitotZ + 0.006, { panel: -1, cabin: false });
  }

  // --- Nosecone Dzus Quick-Release Cam-Locks along the Bulkhead Seam (panel: PANEL.bonnet) ---
  for (const s of [-1, 1] as const) {
    for (const [dx, dz] of [[0.105, 2.06], [0.052, 2.09], [0.082, 2.24]] as const) {
      const dy = spineTop(dz) - (dx * dx) * 0.85;
      add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.004, 10), titanium, s * dx, dy + 0.001, dz, { panel: PANEL.bonnet, cabin: false, castShadow: false });
      add(new THREE.BoxGeometry(0.008, 0.003, 0.0018), darkCarbon, s * dx, dy + 0.003, dz, { panel: PANEL.bonnet, cabin: false, castShadow: false });
    }
    // Twin inner carbon vortex-generator strakes beneath the nosecone channeling flow to the T-tray
    const noseStrake = baked(new THREE.BoxGeometry(0.009, 0.044, 0.30), s * 0.092, 0.172, 2.30, 0.16, -s * 0.06, 0);
    stampCarbonUV(noseStrake, 3.0);
    add(noseStrake, carbon, 0, 0, 0, { panel: PANEL.bonnet, cabin: false });
  }

  // =========================================================================
  // 2. SIGNATURE ADRIAN NEWEY DEEPLY UNDERCUT DOWNWASH SIDEPODS
  // =========================================================================
  const spZs = [
    ...range(-1.58, -0.85, 16),
    ...range(-0.82, 0.42, 22),
    ...range(0.45, 0.58, 6),
  ];

  // Outer shoulder width along Z (classic RB19 wide front shoulder tapering aggressively into tight coke-bottle rear!)
  const spOuterW = curve([
    [-1.58, 0.25],
    [-1.30, 0.36],
    [-0.95, 0.55],
    [-0.50, 0.72],
    [0.05, 0.795],
    [0.36, 0.785],
    [0.52, 0.735],
    [0.58, 0.680],
  ]);

  // Top shoulder height along Z (steep Adrian Newey downwash water-slide ramp toward rear beam wing!)
  const spTopY = curve([
    [-1.58, 0.235],
    [-1.25, 0.305],
    [-0.85, 0.405],
    [-0.40, 0.505],
    [0.10, 0.585],
    [0.42, 0.602],
    [0.54, 0.595],
    [0.58, 0.578],
  ]);
  // Beneath the sidepods the survival cell is bare carbon, cut along a clean line a little below their top
  {
    const names = ['position', 'normal', 'uv'] as const;
    const data = names.map((n) => Array.from(fuselageGeo.attributes[n].array as Float32Array));
    const above = (v: number) => {
      const [, y, z] = data[0].slice(v * 3, v * 3 + 3);
      return Math.max(y - spTopY(z) + 0.05, z - 0.55, -1.5 - z);
    };
    const cuts = new Map<string, number>();
    const cut = (a: number, b: number) => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      let v = cuts.get(key);
      if (v === undefined) {
        v = data[0].length / 3;
        cuts.set(key, v);
        const t = above(a) / (above(a) - above(b));
        for (const list of data) {
          const size = list === data[2] ? 2 : 3;
          for (let c = 0; c < size; c++) list.push(list[a * size + c] + (list[b * size + c] - list[a * size + c]) * t);
        }
      }
      return v;
    };
    const painted: number[] = [];
    const bare: number[] = [];
    const { array } = fuselageGeo.index!;
    for (let t = 0; t < array.length; t += 3) {
      for (const [side, list] of [[1, painted], [-1, bare]] as const) {
        const shape: number[] = [];
        for (let k = 0; k < 3; k++) {
          const [a, b] = [array[t + k], array[t + ((k + 1) % 3)]];
          const [inA, inB] = [above(a) >= 0, above(b) >= 0].map((up) => up === side > 0);
          if (inA) shape.push(a);
          if (inA !== inB) shape.push(cut(a, b));
        }
        for (let k = 2; k < shape.length; k++) list.push(shape[0], shape[k - 1], shape[k]);
      }
    }
    names.forEach((n, k) => fuselageGeo.setAttribute(n, new THREE.Float32BufferAttribute(data[k], k === 2 ? 2 : 3)));
    const flank = fuselageGeo.clone();
    flank.setIndex(bare);
    fuselageGeo.setIndex(painted);
    add(flank, darkCarbon, 0, 0, 0, { panel: 'skin', cabin: false });
  }


  // Deep undercut inner waist X along Z (carved sharply inward underneath the high inlet shoulder!)
  const spUndercutX = curve([
    [-1.58, 0.20],
    [-1.15, 0.30],
    [-0.65, 0.39],
    [-0.10, 0.41],
    [0.32, 0.39],
    [0.58, 0.42],
  ]);

  const sidepodSection = (z: number): Point[] => {
    const ow = spOuterW(z);
    const ty = spTopY(z);
    const uc = Math.min(ow * 0.88, spUndercutX(z));
    const rootX = Math.max(0.14, Math.min(0.27, monoHalfW(z) * 0.78));
    const botY = 0.095 + 0.03 * smoothstep(-1.1, -1.58, z);
    const spanY = Math.max(0.08, ty - botY);
    // Dramatic RB19 forward undercut overhang rises as we approach the front radiator mouth (z = +0.15..+0.58)
    const frontLift = smoothstep(-0.25, 0.46, z);
    const lipY = botY + spanY * (0.58 + 0.17 * frontLift);
    const gulleyDip = 0.022 * smoothstep(-1.2, 0.15, z) * (1 - smoothstep(0.35, 0.56, z));

    // Clockwise in (x, y) viewed from +Z for outward normals in buildSidepodLoft!
    return [
      [rootX, ty - 0.02], // Inner top root
      [rootX + (ow - rootX) * 0.45, ty - gulleyDip], // Water-slide top channel
      [rootX + (ow - rootX) * 0.86, ty + 0.012], // High crisp outer shoulder crest
      [ow, ty - 0.028], // Outer sidepod flank upper
      [ow * 0.985, lipY], // Crisp RB19 sidepod undercut crease
      [uc + (ow - uc) * 0.58, lipY - spanY * 0.16], // Dramatic concave undercut upper sweep
      [uc + (ow - uc) * 0.18, botY + spanY * 0.30], // Deep undercut hollow
      [uc, botY + spanY * 0.10], // Tight lower waist
      [rootX + (uc - rootX) * 0.45, botY], // Floor junction
      [rootX, botY + 0.015], // Inner floor root
    ];
  };

  for (const s of [-1, 1] as const) {
    const spPanel = PANEL[s > 0 ? 'left door' : 'right door'];
    const rawPod = buildSidepodLoft(spZs, sidepodSection, s);
    const podGeo = projectAtlasUVs(rawPod);
    add(podGeo, paint, 0, 0, 0, { panel: spPanel, cabin: false });

    // Signature RB19 extended lower carbon/navy inlet tray lip ("shark-mouth overbite" at z = +0.58..+0.67)
    const trayGeo = baked(new THREE.BoxGeometry(0.41, 0.022, 0.145), s * 0.545, 0.452, 0.598, 0.04, -s * 0.08, s * 0.04);
    stampCarbonUV(trayGeo);
    add(trayGeo, carbon, 0, 0, 0, { panel: spPanel, cabin: false });

    // High recessed horizontal letterbox radiator mouth (dark intake tunnel + angled PBR mesh radiator matrix core!)
    const mouth = add(new THREE.BoxGeometry(0.38, 0.115, 0.045), darkCarbon, s * 0.545, 0.520, 0.562, { panel: spPanel, cabin: false });
    if (mouth) mouth.rotation.y = -s * 0.08;
    // Recessed angled metallic radiator matrix core (`meshGrillePbr`) clearly catching directional light inside the mail-slot
    const radCore = baked(new THREE.PlaneGeometry(0.355, 0.102), s * 0.545, 0.520, 0.574, -0.26, -s * 0.08, 0);
    add(radCore, radiatorCoreMat, 0, 0, 0, { panel: spPanel, cabin: false, castShadow: false });
    // Horizontal carbon splitter vane + twin vertical radiator intake guide fences inside sidepod mouth
    const vane = add(new THREE.BoxGeometry(0.36, 0.010, 0.068), carbon, s * 0.545, 0.520, 0.586, { panel: spPanel, cabin: false });
    if (vane) {
      vane.rotation.y = -s * 0.08;
      stampCarbonUV(vane.geometry);
    }
    for (const fx of [0.44, 0.65]) {
      const intakeFence = baked(new THREE.BoxGeometry(0.008, 0.108, 0.056), s * fx, 0.520, 0.580, 0, -s * 0.08, 0);
      stampCarbonUV(intakeFence, 3.0);
      add(intakeFence, carbon, 0, 0, 0, { panel: spPanel, cabin: false });
    }

    // Authentic 2023 RB19 Engine Cover Shoulder Cooling Louvers (recessed vent bed + 10 sculpted dark carbon gill fins!)
    const louverBed = baked(new THREE.BoxGeometry(0.062, 0.012, 0.96), s * 0.258, 0.592, -0.90, -0.22, -s * 0.11, s * 0.42);
    add(louverBed, darkCarbon, 0, 0, 0, { panel: PANEL['engine lid'], cabin: false, castShadow: false });
    for (let k = 0; k < 10; k++) {
      const t = k / 9;
      const lz = -0.45 - t * 0.88;
      const ly = 0.688 - t * 0.195;
      const lx = s * (0.292 - t * 0.072);
      const gill = baked(new THREE.BoxGeometry(0.058, 0.009, 0.034), lx, ly, lz, -0.34, -s * 0.10, s * 0.44);
      stampCarbonUV(gill, 3.2);
      add(gill, carbon, 0, 0, 0, { panel: PANEL['engine lid'], cabin: false });
    }
  }

  // =========================================================================
  // 3. FULL GROUND-EFFECT VENTURI CARBON FLOOR, EDGE WINGS & REAR DIFFUSER
  // =========================================================================
  // Main Venturi floor slab (wide forward-to-mid, narrowing cleanly ahead of massive rear slicks!)
  const floorShape = new THREE.Shape();
  floorShape.moveTo(0, 1.24); // Forward T-tray / bib splitter tip
  floorShape.lineTo(0.165, 1.22);
  floorShape.lineTo(0.22, 0.96);
  floorShape.lineTo(0.79, 0.88); // Wide Venturi tunnel inlet leading edge
  floorShape.lineTo(0.825, 0.62);
  floorShape.lineTo(0.815, -1.06); // Full mid-floor width
  floorShape.lineTo(0.74, -1.20); // Rear tyre-squirt cutout ahead of 405 mm rear slicks
  floorShape.lineTo(0.51, -1.28);
  floorShape.lineTo(0.495, -2.18); // Rear diffuser floor envelope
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
  // Extrude is in XY -> map shape X -> car X, shape Y -> car Z, extrusion depth -> car Y
  floorGeo.rotateX(Math.PI / 2).translate(0, 0.094, 0);
  stampCarbonUV(floorGeo, 1.2);
  add(floorGeo, carbon, 0, 0, 0, { panel: 'skin', cabin: false });

  // Underfloor reference skid plank + rear brushed-titanium spark-generating skid-block plate
  add(new THREE.BoxGeometry(0.30, 0.012, 3.05), darkCarbon, 0, 0.062, -0.35, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.26, 0.010, 0.44), titanium, 0, 0.059, -1.78, { panel: -1, cabin: false });
  for (const s of [-1, 1] as const) {
    for (const sz of [-1.64, -1.92]) {
      add(new THREE.CylinderGeometry(0.008, 0.008, 0.004, 8), darkCarbon, s * 0.092, 0.054, sz, { panel: -1, cabin: false, castShadow: false });
    }
  }

  // Sculpted Venturi Tunnel Inlet Fences, 3D Curled Floor Edge-Wing Scroll & Titanium Stay Rods
  const edgeZs = range(-1.06, 0.52, 18);
  for (const s of [-1, 1] as const) {
    const edgePanel = PANEL[s > 0 ? 'left wing' : 'right wing'];

    // 4 vertical curved carbon Venturi tunnel fences at the front floor mouth (z = +0.58..+0.96)
    const fenceXs = [0.32, 0.48, 0.64, 0.785];
    for (let k = 0; k < fenceXs.length; k++) {
      const fx = fenceXs[k];
      const fHeight = k === 3 ? 0.165 : 0.115 + k * 0.012;
      const fZ = 0.78 + (3 - k) * 0.035;
      const fence = baked(
        new THREE.BoxGeometry(0.014, fHeight, 0.34),
        s * fx,
        0.075 + fHeight * 0.5,
        fZ,
        0,
        -s * (0.14 + k * 0.05),
        0,
      );
      stampCarbonUV(fence);
      add(fence, carbon, 0, 0, 0, { panel: edgePanel, cabin: false });
    }

    // Sculpted 3D Venturi Floor Edge-Wing Scroll along outer floor rim (z = +0.52..-1.06)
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

    // Subtle crisp yellow trim pinstripe tracing the upper edge-wing scroll crest
    const edgeTrim = baked(new THREE.BoxGeometry(0.010, 0.009, 1.50), s * 0.872, 0.128, -0.27, 0, 0, s * 0.18);
    stampSwatchUV(edgeTrim, SWATCH.yellow);
    add(edgeTrim, paint, 0, 0, 0, { panel: edgePanel, cabin: false });

    // 5 slender brushed-titanium floor edge-wing stay rods bridging main floor to outer scroll + rear kick vane
    for (const bz of [0.42, 0.08, -0.26, -0.60, -0.92]) {
      const stay = aeroRod([s * 0.775, 0.098, bz], [s * 0.848, 0.118, bz - 0.02], 0.006, 0.009);
      stampCarbonUV(stay, 4.0);
      add(stay, titanium, 0, 0, 0, { panel: edgePanel, cabin: false });
    }
    const kickVane = baked(new THREE.BoxGeometry(0.014, 0.092, 0.25), s * 0.72, 0.128, -1.14, 0, s * 0.28, 0);
    stampCarbonUV(kickVane);
    add(kickVane, carbon, 0, 0, 0, { panel: edgePanel, cabin: false });
  }

  // --- Rear Venturi Diffuser Ramp, Trailing Gurney Lip & 6 Sculpted Carbon Diffuser Strakes (z = -1.74..-2.26) ---
  const diffPanel = PANEL['rear bumper'];
  const diffRoof = baked(new THREE.BoxGeometry(0.98, 0.022, 0.55), 0, 0.195, -2.02, 0.42, 0, 0);
  stampCarbonUV(diffRoof);
  add(diffRoof, carbon, 0, 0, 0, { panel: diffPanel, cabin: false });
  // Crisp carbon upper diffuser trailing gurney lip framing the central exit beneath the beam wing
  const diffGurney = baked(new THREE.BoxGeometry(0.98, 0.016, 0.022), 0, 0.288, -2.255, 0.15, 0, 0);
  stampCarbonUV(diffGurney, 2.4);
  add(diffGurney, carbon, 0, 0, 0, { panel: diffPanel, cabin: false });
  // 6 sculpted carbon rear diffuser tunnel expansion strakes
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
  // 4. SWEEPING 4-ELEMENT 2023 GROUND-EFFECT FRONT WING (z = +2.38..+2.82)
  // =========================================================================
  const fwSpan = 0.975; // 1.95 m full F1 wing span (+ endplates = 1.99 m!)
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

  // Element 1: Mainplane (sweeping low central spoon up to outer endplate foot!)
  buildFrontElement(2.825, 0.21, 0.102, 0.128, 0.165, 0.135, 7, 0.018, 0.008, carbon);
  // Element 2: Secondary front wing flap
  buildFrontElement(2.695, 0.20, 0.134, 0.168, 0.128, 0.108, 14, 0.015, 0.007, carbon);
  // Element 3: Tertiary flap (midnight navy painted!)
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
  stampSwatchUV(el3Geo, SWATCH.navy);
  add(el3Geo, paint, 0, 0, 0, { panel: wingPanelAt, cabin: false });

  // Element 4: Upper trailing flap carrying bold ORACLE wing graphics + crimson/yellow edge stripe!
  buildFrontElement(2.495, 0.15, 0.206, 0.258, 0.105, 0.088, 28, 0.013, 0.006, wingDecalMat, [0.06, 0.52, 0.94, 0.98]);

  // Sculpted carbon nose-to-front-wing mounting pylons & metallic slot-gap separator brackets
  for (const s of [-1, 1] as const) {
    const pylon = baked(new THREE.BoxGeometry(0.016, 0.095, 0.22), s * 0.072, 0.145, 2.61, 0.08, 0, 0);
    stampCarbonUV(pylon);
    add(pylon, carbon, 0, 0, 0, { panel: wingPanelAt, cabin: false });

    // Slot-gap separator brackets across the 4 elements
    for (const sx of [0.28, 0.54, 0.78]) {
      add(new THREE.BoxGeometry(0.007, 0.085, 0.018), titanium, s * sx, 0.195, 2.53 - sx * 0.17, { panel: wingPanelAt, cabin: false });
    }
    // Sculpted brushed-titanium front-wing flap adjuster turnbuckles on upper trailing flaps
    for (const ax of [0.34, 0.64]) {
      const tz = 2.475 - ax * 0.165;
      const ty = 0.215 + ax * 0.052;
      const turnbuckle = aeroRod([s * ax, ty - 0.018, tz + 0.048], [s * ax, ty + 0.032, tz - 0.022], 0.007, 0.009);
      stampCarbonUV(turnbuckle, 4.0);
      add(turnbuckle, titanium, 0, 0, 0, { panel: wingPanelAt, cabin: false });
      // Central hexagonal adjuster barrel sleeve & clevis pivot ears
      add(new THREE.CylinderGeometry(0.0065, 0.0065, 0.022, 6).rotateX(0.92), titanium, s * ax, ty + 0.007, tz + 0.013, { panel: wingPanelAt, cabin: false });
      add(new THREE.BoxGeometry(0.012, 0.014, 0.014), titanium, s * ax, ty + 0.032, tz - 0.022, { panel: wingPanelAt, cabin: false });
    }

    // 2023 Regulation Curved Blended Front Wing Endplates + Outer Aero Diveplanes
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
    // Slight 2023 regulation inward upper curve tilt
    epGeo.translate(-s * fwSpan, -0.10, 0);
    epGeo.rotateZ(s * 0.09);
    epGeo.translate(s * fwSpan, 0.10, 0);
    stampCarbonUV(epGeo);
    add(epGeo, carbon, 0, 0, 0, { panel: wingPanelAt, cabin: false });

    // Outer front wing endplate diveplane / outwash canard + red/yellow accent flash
    const diveplane = baked(new THREE.BoxGeometry(0.048, 0.012, 0.22), s * (fwSpan + 0.022), 0.185, 2.40, 0.22, 0, s * 0.12);
    stampCarbonUV(diveplane);
    add(diveplane, carbon, 0, 0, 0, { panel: wingPanelAt, cabin: false });
    const fwFlash = baked(new THREE.BoxGeometry(0.008, 0.042, 0.16), s * (fwSpan + 0.016), 0.268, 2.38, -0.12, 0, s * 0.09);
    stampSwatchUV(fwFlash, SWATCH.crimson);
    add(fwFlash, paint, 0, 0, 0, { panel: wingPanelAt, cabin: false });
  }

  // =========================================================================
  // 5. SWAN-NECK REAR WING, DRS FLAP + ACTUATOR, BEAM WING & FIA RAIN LIGHT
  // =========================================================================
  const rwPanel = PANEL['rear bumper'];
  const rwSpan = 0.51;
  const rwXs = range(-rwSpan, rwSpan, 18);

  // Rear Wing Mainplane (subtle Spa-spec curved center spoon, blending cleanly upward into curved endplates!)
  const rwMainSamples: AirfoilSpanSample[] = rwXs.map((x) => {
    const t = Math.abs(x) / rwSpan;
    const spoon = -0.028 * (1 - smoothstep(0.0, 0.65, t));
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

  // Rear Wing DRS Upper Flap (steep cambered upper flap with crisp white "ORACLE" facing rear!)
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

  // Single Central RB19 Swan-Neck Rear Wing Pylon (arching cleanly over the mainplane into the DRS actuator pod!)
  const swanShape = new THREE.Shape();
  swanShape.moveTo(-1.86, 0.445);
  swanShape.lineTo(-2.14, 0.445);
  swanShape.quadraticCurveTo(-2.16, 0.72, -2.23, 0.815);
  swanShape.lineTo(-2.39, 0.845);
  swanShape.lineTo(-2.39, 0.885);
  swanShape.quadraticCurveTo(-2.14, 0.885, -2.06, 0.765);
  swanShape.quadraticCurveTo(-2.01, 0.62, -1.86, 0.495);
  swanShape.closePath();
  const swanGeo = ensureIndexed(new THREE.ExtrudeGeometry(swanShape, { depth: 0.022, bevelEnabled: false }));
  swanGeo.rotateY(-Math.PI / 2).translate(0.011, 0, 0);
  stampCarbonUV(swanGeo);
  add(swanGeo, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });

  // Sleek Carbon DRS Actuator Pod + Sculpted Brushed-Titanium Hydraulic Clevis Linkage & Actuator Rods
  const drsPod = baked(new THREE.BoxGeometry(0.056, 0.072, 0.24), 0, 0.862, -2.30, 0.14, 0, 0);
  stampCarbonUV(drsPod);
  add(drsPod, carbon, 0, 0, 0, { panel: rwPanel, cabin: false });
  // Machined titanium DRS hydraulic push-rod + twin upper flap clevis forks + transverse pivot pin
  add(new THREE.CylinderGeometry(0.0075, 0.0075, 0.102, 10).rotateX(Math.PI / 2 - 0.22), titanium, 0, 0.905, -2.412, { panel: rwPanel, cabin: false });
  add(new THREE.CylinderGeometry(0.0055, 0.0055, 0.036, 8).rotateZ(Math.PI / 2), titanium, 0, 0.922, -2.456, { panel: rwPanel, cabin: false });
  for (const s of [-1, 1] as const) {
    const clevisArm = aeroRod([s * 0.014, 0.888, -2.375], [s * 0.016, 0.924, -2.456], 0.006, 0.010);
    stampCarbonUV(clevisArm, 4.0);
    add(clevisArm, titanium, 0, 0, 0, { panel: rwPanel, cabin: false });
    add(new THREE.BoxGeometry(0.008, 0.024, 0.024), titanium, s * 0.016, 0.932, -2.458, { panel: rwPanel, cabin: false });
  }

  // Dual-Element Lower Beam Wing (signature 2023 ground-effect rear aero linkage!)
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

  // Curved 2023 Regulation Rear Wing Endplates with crisp "HONDA" + Red Bull slash outer graphics!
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

    // Outer decal panel on each rear wing endplate (clean HONDA + Red Bull yellow/crimson slash, readable from side!)
    const decalPlane = ensureIndexed(new THREE.PlaneGeometry(0.42, 0.25));
    // Map to lower half of wingDecalMap (v in [0.04..0.46])
    const uvAttr = decalPlane.attributes.uv;
    for (let i = 0; i < uvAttr.count; i++) {
      uvAttr.setXY(i, uvAttr.getX(i), 0.04 + uvAttr.getY(i) * 0.42);
    }
    decalPlane.rotateY(s > 0 ? Math.PI / 2 : -Math.PI / 2);
    add(decalPlane, wingDecalMat, s * (rwSpan + 0.022), 0.745, -2.355, { panel: rwPanel, cabin: false, castShadow: false });

    // Authentic 2023 F1 vertical red LED rear wing endplate rain-light strips + translucent ruby lens covers!
    add(
      new THREE.BoxGeometry(0.014, 0.145, 0.016),
      s > 0 ? rainLightSide : rainLightMain,
      s * (rwSpan + 0.005),
      0.585,
      -2.555,
      { panel: rwPanel, cabin: false, castShadow: false },
    );
    add(
      new THREE.BoxGeometry(0.016, 0.150, 0.008),
      rainLensCover,
      s * (rwSpan + 0.005),
      0.585,
      -2.564,
      { panel: rwPanel, cabin: false, castShadow: false },
    );
  }

  // Central Single-Exit Heat-Blued Inconel V6 Turbo Exhaust Tailpipe + Twin Brushed-Titanium Wastegate Micro-Pipes
  add(
    new THREE.CylinderGeometry(0.044, 0.048, 0.22, 24, 1, true).rotateX(Math.PI / 2),
    exhaustMat,
    0,
    0.435,
    -2.26,
    { panel: -1, cabin: false },
  );
  add(
    new THREE.CylinderGeometry(0.039, 0.039, 0.02, 20).rotateX(Math.PI / 2),
    darkCarbon,
    0,
    0.435,
    -2.345,
    { panel: -1, cabin: false },
  );
  // Twin tiny brushed-titanium wastegate micro-pipes flanking the main exhaust
  for (const s of [-1, 1] as const) {
    add(
      new THREE.CylinderGeometry(0.0155, 0.0165, 0.19, 14, 1, true).rotateX(Math.PI / 2),
      titanium,
      s * 0.068,
      0.422,
      -2.255,
      { panel: -1, cabin: false },
    );
    add(
      new THREE.CylinderGeometry(0.013, 0.013, 0.016, 12).rotateX(Math.PI / 2),
      darkCarbon,
      s * 0.068,
      0.422,
      -2.338,
      { panel: -1, cabin: false },
    );
  }

  // Rear Carbon Impact Structure Box + Recessed Bezel + Backlit Translucent FIA Rear Rain Light (`brakeLights[0]`)!
  const crashBox = baked(new THREE.BoxGeometry(0.115, 0.125, 0.24), 0, 0.295, -2.31);
  stampCarbonUV(crashBox);
  add(crashBox, carbon, 0, 0, 0, { panel: -1, cabin: false });
  add(new THREE.BoxGeometry(0.068, 0.096, 0.014), darkCarbon, 0, 0.295, -2.432, {
    panel: -1,
    cabin: false,
  });
  // FIA central vertical LED matrix rain light (brightens dramatically under braking / ERS harvest!)
  add(new THREE.BoxGeometry(0.056, 0.084, 0.018), rainLightMain, 0, 0.295, -2.436, {
    panel: -1,
    cabin: false,
    castShadow: false,
  });
  // Outer translucent ruby polycarbonate prism lens cover diffusing LED glow across the FIA rain-light housing
  add(new THREE.BoxGeometry(0.060, 0.088, 0.008), rainLensCover, 0, 0.295, -2.446, {
    panel: -1,
    cabin: false,
    castShadow: false,
  });

  // =========================================================================
  // 6. EXPOSED CARBON DOUBLE-WISHBONE SUSPENSION, PULLRODS/PUSHRODS & BROWS
  // =========================================================================
  const arms: Arm[] = [];
  const addCarbonRod = (a: [number, number, number], b: [number, number, number], h = 0.015, c = 0.036) => {
    // The end nearer the middle of the car is the one on the chassis
    const [inner, outer] = Math.abs(a[0]) < Math.abs(b[0]) ? [a, b] : [b, a];
    const front = outer[2] > 0;
    const left = outer[0] > 0;
    const hub = new THREE.Vector3((left ? 1 : -1) * (front ? spec.front : spec.rear).halfTrack, front ? frontAxleY : rearAxleY, front ? frontZ : rearZ);
    arms.push({ wheel: (front ? 0 : 2) + (left ? 0 : 1), inner: new THREE.Vector3(...inner), outer: new THREE.Vector3(...outer).sub(hub), height: h, chord: c });
  };

  for (const s of [-1, 1] as const) {
    // --- FRONT DOUBLE-WISHBONE + RB19 SIGNATURE PULLROD + STEERING TRACK ROD ---
    const fUpOut: [number, number, number] = [s * frontInX, frontAxleY + 0.105, frontZ];
    const fLoOut: [number, number, number] = [s * frontInX, frontAxleY - 0.115, frontZ];
    const fStrOut: [number, number, number] = [s * frontInX, frontAxleY - 0.02, frontZ - 0.075];

    // Upper wishbone (high anti-dive sweep!)
    addCarbonRod([s * 0.155, 0.455, frontZ + 0.12], fUpOut, 0.014, 0.044);
    addCarbonRod([s * 0.195, 0.412, frontZ - 0.30], fUpOut, 0.014, 0.044);
    // Lower wishbone
    addCarbonRod([s * 0.140, 0.255, frontZ + 0.08], fLoOut, 0.015, 0.048);
    addCarbonRod([s * 0.185, 0.242, frontZ - 0.34], fLoOut, 0.015, 0.048);
    // RB19 Signature Front Pullrod (high outboard upright down to low inboard chassis keel!)
    addCarbonRod([s * (frontInX - 0.015), frontAxleY + 0.085, frontZ - 0.02], [s * 0.165, 0.235, frontZ - 0.24], 0.013, 0.026);
    // Steering track rod
    addCarbonRod([s * 0.155, 0.335, frontZ - 0.08], fStrOut, 0.012, 0.028);

    // --- REAR DOUBLE-WISHBONE + RB19 SIGNATURE PUSHROD + DRIVESHAFT SHROUD ---
    const rUpOut: [number, number, number] = [s * rearInX, rearAxleY + 0.105, rearZ];
    const rLoOut: [number, number, number] = [s * rearInX, rearAxleY - 0.115, rearZ];

    // Upper wishbone
    addCarbonRod([s * 0.195, 0.455, rearZ + 0.24], rUpOut, 0.014, 0.044);
    addCarbonRod([s * 0.145, 0.442, rearZ - 0.24], rUpOut, 0.014, 0.044);
    // Lower wishbone
    addCarbonRod([s * 0.180, 0.235, rearZ + 0.26], rLoOut, 0.015, 0.048);
    addCarbonRod([s * 0.140, 0.232, rearZ - 0.24], rLoOut, 0.015, 0.048);
    // Central aero-shrouded rear driveshaft
    addCarbonRod([s * 0.165, 0.352, rearZ], [s * rearInX, rearAxleY, rearZ], 0.018, 0.042);
    // RB19 Signature Rear Pushrod (low outboard upright up to high inboard gearbox torsion housing!)
    addCarbonRod([s * (rearInX - 0.015), rearAxleY - 0.095, rearZ + 0.02], [s * 0.185, 0.492, rearZ + 0.22], 0.013, 0.026);
  }

  // =========================================================================
  // 7. TITANIUM/CARBON HALO, SCULPTED DRIVER HELMET & AERO SIDE MIRRORS
  //    (All tagged `cabin: true` so Cockpit cam swaps cleanly to Rb19Interior!)
  // =========================================================================
  // Curved FIA Titanium/Carbon Halo Upper Hoop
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
  stampCarbonUV(haloHoopGeo, 2.5);
  add(haloHoopGeo, carbon, 0, 0, 0, { panel: -1, cabin: true });

  // Slender Front Central Halo Pylon descending cleanly to monocoque deck at z = +0.62
  const haloPylonCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.878, 0.525),
    new THREE.Vector3(0, 0.755, 0.585),
    new THREE.Vector3(0, 0.618, 0.625),
  ]);
  const haloPylonGeo = ensureIndexed(new THREE.TubeGeometry(haloPylonCurve, 12, 0.020, 8, false));
  // Deeper than wide, about its own middle
  haloPylonGeo.translate(0, 0, -0.575).scale(0.82, 1, 1.25).translate(0, 0, 0.575);
  stampCarbonUV(haloPylonGeo, 3.0);
  add(haloPylonGeo, carbon, 0, 0, 0, { panel: -1, cabin: true });

  // Small translucent polycarbonate cockpit wind-deflector strip right ahead of Halo pylon (`windows[0]`)
  const windDeflector = baked(new THREE.BoxGeometry(0.26, 0.032, 0.012), 0, 0.638, 0.635, -0.52, 0, 0);
  add(windDeflector, deflectorMat, 0, 0, 0, { panel: -1, cabin: true, castShadow: false });

  // --- Sculpted Racing Driver (#1 Bell HP77 Helmet, Iridescent Visor, HANS Collar & Shoulders) ---
  // Racing suit shoulders tucked inside the carbon cockpit tub
  const shoulders = baked(new THREE.CylinderGeometry(0.165, 0.21, 0.20, 16), 0, 0.515, -0.04);
  shoulders.scale(1.15, 1, 0.72);
  stampSwatchUV(shoulders, SWATCH.navy);
  add(shoulders, paint, 0, 0, 0, { panel: -1, cabin: true });
  // Carbon HANS collar
  const hans = baked(new THREE.TorusGeometry(0.105, 0.018, 8, 20, Math.PI * 1.25), 0, 0.605, -0.055, Math.PI / 2, 0, -Math.PI * 0.125);
  stampCarbonUV(hans);
  add(hans, carbon, 0, 0, 0, { panel: -1, cabin: true });
  // Sculpted Bell HP77 F1 Helmet Shell (crown at y = 0.835, driver eye height ~0.72)
  const helmetShell = ensureIndexed(new THREE.SphereGeometry(0.124, 24, 18));
  helmetShell.scale(0.95, 1.02, 1.14);
  add(helmetShell, helmetMat, 0, 0.718, -0.052, { panel: -1, cabin: true });
  // Dark Reflective Iridium Visor band wrapping cleanly across front (+Z) of helmet
  const visorGeo = ensureIndexed(
    new THREE.SphereGeometry(0.128, 20, 10, Math.PI * 0.14, Math.PI * 0.72, Math.PI * 0.34, Math.PI * 0.22),
  );
  visorGeo.scale(0.95, 1.02, 1.14);
  add(visorGeo, visorMat, 0, 0.718, -0.052, { panel: -1, cabin: true, castShadow: false });
  // Rear carbon helmet aero spoiler winglet
  const helmetSpoiler = baked(new THREE.BoxGeometry(0.145, 0.032, 0.055), 0, 0.755, -0.175, -0.22, 0, 0);
  stampCarbonUV(helmetSpoiler);
  add(helmetSpoiler, carbon, 0, 0, 0, { panel: -1, cabin: true });
  // Bell HP77 top transparent/carbon helmet intake scoop vents + crown exhaust ducts
  for (const vx of [-0.036, 0, 0.036]) {
    const scoop = baked(new THREE.BoxGeometry(0.022, 0.014, 0.038), vx, 0.836 - Math.abs(vx) * 0.22, 0.008 - Math.abs(vx) * 0.15, 0.28, 0, 0);
    add(scoop, deflectorMat, 0, 0, 0, { panel: -1, cabin: true, castShadow: false });
    const ventMouth = baked(new THREE.BoxGeometry(0.016, 0.007, 0.010), vx, 0.834 - Math.abs(vx) * 0.22, 0.026 - Math.abs(vx) * 0.15, 0.28, 0, 0);
    add(ventMouth, darkCarbon, 0, 0, 0, { panel: -1, cabin: true, castShadow: false });
  }
  for (const s of [-1, 1] as const) {
    // Rear crown carbon exhaust vent pods
    const crownVent = baked(new THREE.BoxGeometry(0.024, 0.011, 0.044), s * 0.042, 0.822, -0.098, -0.32, 0, -s * 0.18);
    stampCarbonUV(crownVent, 3.2);
    add(crownVent, carbon, 0, 0, 0, { panel: -1, cabin: true });
    // Tiny titanium visor tear-off posts + visor pivot hinge discs
    add(new THREE.CylinderGeometry(0.0032, 0.0032, 0.009, 8).rotateX(Math.PI / 2), titanium, s * 0.082, 0.728, 0.064, { panel: -1, cabin: true, castShadow: false });
    add(new THREE.CylinderGeometry(0.0085, 0.0085, 0.006, 10).rotateZ(Math.PI / 2), titanium, s * 0.118, 0.724, -0.022, { panel: -1, cabin: true, castShadow: false });
  }
  // Sculpted carbon Bell HP77 chin aero lip spoiler (gurney strip under chin bar)
  const chinLip = baked(new THREE.TorusGeometry(0.104, 0.0095, 6, 18, Math.PI * 0.72), 0, 0.654, -0.012, Math.PI / 2, 0, Math.PI * 0.14);
  stampCarbonUV(chinLip, 3.2);
  add(chinLip, carbon, 0, 0, 0, { panel: -1, cabin: true });

  // --- Sculpted F1 Aero Side Mirrors (`x = ±0.46, y = 0.67, z = 0.42`, matches Rb19Interior!) ---
  for (const s of [-1, 1] as const) {
    const mPanel = PANEL[s > 0 ? 'left mirror' : 'right mirror'];
    const mirrorPod = baked(new THREE.BoxGeometry(0.145, 0.044, 0.072), s * 0.46, 0.672, 0.42, 0, -s * 0.16, 0);
    stampSwatchUV(mirrorPod, SWATCH.navy);
    add(mirrorPod, paint, 0, 0, 0, { panel: mPanel, cabin: true });
    // Reflective mirror glass facing rearward (-Z)
    const mGlass = baked(new THREE.PlaneGeometry(0.122, 0.032).rotateY(Math.PI), s * 0.46, 0.672, 0.382, 0, -s * 0.16, 0);
    add(mGlass, visorMat, 0, 0, 0, { panel: mPanel, cabin: true, castShadow: false });
    // Twin slim carbon aero mirror stalks (inboard to cockpit coaming + outboard down to sidepod upper crest)
    const inStalk = aeroRod([s * 0.29, 0.625, 0.43], [s * 0.41, 0.665, 0.42], 0.010, 0.026);
    stampCarbonUV(inStalk);
    add(inStalk, carbon, 0, 0, 0, { panel: mPanel, cabin: true });
    const outStalk = aeroRod([s * 0.49, 0.592, 0.41], [s * 0.49, 0.658, 0.42], 0.010, 0.024);
    stampCarbonUV(outStalk);
    add(outStalk, carbon, 0, 0, 0, { panel: mPanel, cabin: true });
  }

  // =========================================================================
  // 8. INTERIOR SHELL FACTORY (Non-empty valid indexed BufferGeometry for Deformer)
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
      screen: RB19_SCREEN,
      rear: RB19_REAR,
      side: RB19_SIDE,
    };
  };

  // =========================================================================
  // 9. 18-INCH PIRELLI P ZERO SOFT WHEELS, CARBON AERO COVERS & BREMBO BRAKES
  // =========================================================================
  const pirelliMap = createPirelliSoftTexture();
  const pirelliRoughnessMap = createPirelliRoughnessMap();
  const pirelliNormalMap = createPirelliNormalMap();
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
        color: 0xc8ccd6, // Sintered carbon-carbon F1 brake disc rotor (glows incandescent orange under braking!)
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
        color: 0xdc143c, // Iconic Crimson Red Brembo 6-piston monobloc caliper + center-lock ring!
        metalness: 0.48,
        roughness: 0.24,
        clearcoat: 0.78,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.45,
      }),
    ),
  };

  // Dedicated 2023 F1 carbon aero wheel cover material combining carbon twill albedo/roughness with baked radial louver normal relief
  const wheelCoverMat = mirrorStreet(
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      map: carbonPbr.map,
      normalMap: wheelCoverNormalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: carbonPbr.roughnessMap,
      metalness: 0.26,
      roughness: 1.0,
      clearcoat: 0.42,
      clearcoatRoughness: 0.18,
      sheen: 0.22,
      sheenRoughness: 0.42,
      sheenColor: new THREE.Color(0x3a4254),
      envMapIntensity: 1.52,
      side: THREE.DoubleSide,
    }),
  );

  const rimLipMat = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0xbec4ce, // Machined alloy 18" rim bead lip catching sunset glints beside ultra-matte rubber
      normalMap: tiPbr.normalMap,
      normalScale: new THREE.Vector2(0.28, 0.28),
      roughnessMap: tiPbr.roughnessMap,
      metalness: 0.94,
      roughness: 0.82,
      envMapIntensity: 1.72,
    }),
  );

  const wheelNutGold = mirrorStreet(
    new THREE.MeshStandardMaterial({
      color: 0xf5c410, // Signature anodized gold F1 center-lock wheel nut
      normalMap: tiPbr.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: tiPbr.roughnessMap,
      metalness: 0.93,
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

    // 1. Wide low-profile 18" Pirelli P Zero Soft slick tyre with baked normal relief + crisp red sidewall ring
    addPart(buildPirelliTyreGeometry(r, rim, width), rubber, spin);

    // 2. 18" Rim Barrel + 2023 Regulation Matte Carbon Aero Wheel Cover Dish
    const lathe = (pts: Point[]) =>
      ensureIndexed(new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 48).rotateZ(-Math.PI / 2));

    // Inner & outer rim barrel + machined alloy outer bead ring
    const barrelGeo = lathe([
      [rim, -h * 0.88],
      [rim * 0.935, -h * 0.78],
      [rim * 0.935, h * 0.72],
      [rim * 0.965, h * 0.84],
      [rim, h * 0.90],
    ]);
    stampCarbonUV(barrelGeo, 2.4);
    addPart(barrelGeo, alloy, spin);
    const outerRimLip = addPart(new THREE.TorusGeometry(rim * 0.985, 0.006, 8, 42).rotateY(Math.PI / 2), rimLipMat, spin);
    outerRimLip.position.x = side * h * 0.88;

    // Sculpted dished matte-carbon 2023 aero wheel cover plate with planar radial UVs for baked louver normal relief!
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

    // 10 crisp radial aero cooling ribs molded into the carbon wheel cover face
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const midR = rim * 0.56;
      const ribLen = rim * 0.60;
      const rib = baked(new THREE.BoxGeometry(0.011, ribLen, 0.015), side * h * 0.806, Math.cos(a) * midR, Math.sin(a) * midR, a, 0, 0);
      stampCarbonUV(rib, 3.0);
      addPart(rib, alloy, spin);
    }

    // 3. Signature Anodized Gold Center-Lock Hex Wheel Nut + Crimson Retaining Collar + Spline Pins
    const nut = addPart(
      new THREE.CylinderGeometry(0.032, 0.038, 0.048, 6).rotateZ(-side * Math.PI / 2),
      wheelNutGold,
      spin,
    );
    nut.position.x = side * h * 0.74;
    // Inner recessed socket ring inside center-lock hex nut
    const nutBore = addPart(
      new THREE.CylinderGeometry(0.016, 0.016, 0.014, 14).rotateZ(-side * Math.PI / 2),
      darkCarbon,
      spin,
    );
    nutBore.position.x = side * (h * 0.74 + 0.022);

    const nutCollar = addPart(
      new THREE.TorusGeometry(0.048, 0.0085, 8, 22).rotateY(Math.PI / 2),
      caliperMat,
      spin,
    );
    nutCollar.position.x = side * h * 0.75;

    for (let p = 0; p < 6; p++) {
      const pa = (p / 6) * Math.PI * 2 + Math.PI / 6;
      const pin = addPart(new THREE.CylinderGeometry(0.0038, 0.0038, 0.012, 8).rotateZ(-side * Math.PI / 2), titanium, spin);
      pin.position.set(side * h * 0.755, Math.cos(pa) * 0.048, Math.sin(pa) * 0.048);
    }

    // 4. Vented Sintered Carbon-Carbon Brake Disc Rotor (`brakeRotorPbr('carbon')`; glows hot under 5G braking!)
    const rotorR = Math.max(0.155, Math.min(discR, rim * 0.82));
    const rotor = addPart(new THREE.CylinderGeometry(rotorR, rotorR, 0.030, 36).rotateZ(Math.PI / 2), steel, spin);
    rotor.position.x = -side * 0.018;

    // 5. Sculpted Low-CG Crimson Red Brembo 6-Piston Monobloc Caliper (non-spinning `hub`)
    const calX = -side * 0.020;
    const calY = -rotorR * 0.74;
    // Main curved 6-piston monobloc body hugging the lower rotor arc
    addPart(baked(new THREE.BoxGeometry(0.080, 0.078, 0.172), calX, calY, -0.012), caliperMat, hub);
    addPart(baked(new THREE.BoxGeometry(0.072, 0.056, 0.068), calX, calY + 0.028, 0.078, 0.42, 0, 0), caliperMat, hub);
    addPart(baked(new THREE.BoxGeometry(0.072, 0.056, 0.068), calX, calY + 0.028, -0.102, -0.42, 0, 0), caliperMat, hub);
    // 3 stiffening cooling bridge ribs + titanium mounting bolts & bleed nipples
    for (const cz of [-0.064, -0.012, 0.040]) {
      addPart(baked(new THREE.BoxGeometry(0.086, 0.022, 0.016), calX, calY - 0.034, cz), caliperMat, hub);
      addPart(baked(new THREE.CylinderGeometry(0.005, 0.005, 0.088, 8).rotateZ(Math.PI / 2), calX, calY - 0.018, cz), titanium, hub);
    }
    addPart(baked(new THREE.CylinderGeometry(0.0045, 0.0045, 0.018, 8), calX + side * 0.028, calY - 0.044, -0.048), titanium, hub);

    // 6. Upright, 3D Carbon Brake-Cooling Duct Scoops & Over-Wheel Wake Deflector Winglets (non-spinning `hub`)
    addPart(baked(new THREE.BoxGeometry(0.052, 0.27, 0.086), -side * (h * 0.94), -0.005, 0), titanium, hub);
    // Inner carbon cake-tin brake drum backing shroud
    const cakeTin = baked(new THREE.CylinderGeometry(rotorR * 0.96, rotorR * 0.96, 0.026, 28).rotateZ(Math.PI / 2), -side * (h * 0.80), 0, 0);
    stampCarbonUV(cakeTin, 2.8);
    addPart(cakeTin, alloy, hub);

    if (width < 0.35) {
      // --- FRONT WHEEL: 3D Carbon Brake-Cooling Intake Scoop + Sculpted 2023 Airfoil Over-Wheel Wake Deflector (Wheel Brow) ---
      const scoopX = -side * (h * 0.96);
      const scoopHousing = baked(new THREE.BoxGeometry(0.058, 0.168, 0.195), scoopX, 0.018, 0.068, 0, side * 0.08, 0);
      stampCarbonUV(scoopHousing, 2.8);
      addPart(scoopHousing, alloy, hub);
      // Recessed dark forward air-intake throat + horizontal carbon splitter vane
      addPart(baked(new THREE.BoxGeometry(0.046, 0.142, 0.022), scoopX - side * 0.004, 0.018, 0.160, 0, side * 0.08, 0), darkCarbon, hub);
      const scoopVane = baked(new THREE.BoxGeometry(0.048, 0.009, 0.065), scoopX - side * 0.004, 0.020, 0.145, 0, side * 0.08, 0);
      stampCarbonUV(scoopVane, 3.2);
      addPart(scoopVane, alloy, hub);

      // Sculpted 2023 F1 Carbon Over-Wheel Wake Deflector Winglet (curved airfoil blade arcing tightly over front tyre!)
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
      const upVec = new THREE.Vector3();
      const tanVec = new THREE.Vector3();
      const radVec = new THREE.Vector3();
      for (let i = 0; i < browPts.length; i++) {
        const t = i / (browPts.length - 1);
        const p = browPts[i];
        browCurve.getTangent(t, tanVec).normalize();
        radVec.set(0, p.y, p.z).normalize();
        // Flatten winglet blade neatly along X (inboard-outboard) and thin radially
        upVec.copy(radVec);
        const wSpan = bladeW * (0.68 + 0.38 * Math.sin(t * Math.PI));
        const ringVerts: [number, number, number][] = [
          [p.x - side * wSpan * 0.35, p.y + upVec.y * bladeT * 0.5, p.z + upVec.z * bladeT * 0.5],
          [p.x + side * wSpan * 0.65, p.y + upVec.y * bladeT * 0.35, p.z + upVec.z * bladeT * 0.35],
          [p.x + side * wSpan * 0.65, p.y - upVec.y * bladeT * 0.35, p.z - upVec.z * bladeT * 0.35],
          [p.x - side * wSpan * 0.35, p.y - upVec.y * bladeT * 0.5, p.z - upVec.z * bladeT * 0.5],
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

      // Dual carbon mounting stays anchoring the over-wheel wake deflector cleanly to the titanium upright
      for (const [sy, sz] of [[0.145, 0.295], [0.245, 0.165]] as const) {
        const stay = aeroRod([-side * (h * 0.94), 0.085, 0.02], [bx + side * 0.012, sy, sz], 0.008, 0.018);
        stampCarbonUV(stay, 3.0);
        addPart(stay, alloy, hub);
      }
    } else {
      // --- REAR WHEEL: Compact 3D Carbon Cake-Tin Brake Duct + Stacked Rear Upright Aero Winglets ---
      const rearDuct = baked(new THREE.BoxGeometry(0.044, 0.148, 0.165), -side * (h * 0.92), 0.010, 0.045);
      stampCarbonUV(rearDuct, 2.8);
      addPart(rearDuct, alloy, hub);
      addPart(baked(new THREE.BoxGeometry(0.034, 0.116, 0.018), -side * (h * 0.93), 0.010, 0.124), darkCarbon, hub);
      // Twin stacked carbon rear brake-duct cascade winglets (iconic 2023 F1 rear upright aero detail)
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
