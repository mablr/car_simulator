import * as THREE from 'three';
import { ATLAS } from './atlas';
import { drawText, safeCanvasTexture } from './canvas';
import { F1_ATLAS } from './f1Atlas';

const RB_NAVY = '#0c1630';
const RB_NAVY_DEEP = '#081024';
const RB_YELLOW = '#fcd700';
const RB_CRIMSON = '#dc143c';
const RB_WHITE = '#f4f6fa';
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

export function createRb19LiveryAtlas(): THREE.Texture {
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

    drawSide(F1_ATLAS.leftPx, F1_ATLAS.leftPy, 0, 676, true);
    drawSide(F1_ATLAS.rightPx, F1_ATLAS.rightPy, 680, 676, false);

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
      ctx.moveTo(F1_ATLAS.topPx(pts[0][1]), F1_ATLAS.topPy(pts[0][0]));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(F1_ATLAS.topPx(pts[i][1]), F1_ATLAS.topPy(pts[i][0]));
      ctx.closePath();
      ctx.fill();
    };

    // Vibrant Yellow Nose Cone Tip (z > 2.24)
    fillTopPoly([[0.32, 2.78], [-0.32, 2.78], [-0.32, 2.24], [0.32, 2.24]], RB_YELLOW);
    // Crisp crimson band behind yellow nose tip
    fillTopPoly([[0.32, 2.24], [-0.32, 2.24], [-0.32, 2.19], [0.32, 2.19]], RB_CRIMSON);

    // Twin Head-to-Head Charging Crimson Red Bulls + Golden Sun on Yellow Nose Cone (readable from front!)
    ctx.save();
    ctx.translate(F1_ATLAS.topPx(2.47), F1_ATLAS.topPy(0));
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
    ctx.translate(F1_ATLAS.topPx(1.76), F1_ATLAS.topPy(0));
    ctx.rotate(-Math.PI / 2);
    ctx.transform(1, 0, -0.16, 1, 0, 0);
    drawText(ctx, '1', '900 74px', RB_CRIMSON, 4, 3);
    drawText(ctx, '1', '900 74px', RB_WHITE, 0, 0);
    ctx.restore();

    // Subtle "ORACLE" & "BYBIT" nose/chassis top lettering
    ctx.save();
    ctx.translate(F1_ATLAS.topPx(1.22), F1_ATLAS.topPy(0));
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
      ctx.translate(F1_ATLAS.topPx(-0.18), F1_ATLAS.topPy(s * 0.56));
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

/** Subtle paired roughness map for RB19 matte-satin racing navy (~0.40) vs crisp vinyl decals (~0.34). */
export function createRb19RoughnessMap(): THREE.Texture {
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
    for (const [xFn, yFn] of [[F1_ATLAS.leftPx, F1_ATLAS.leftPy], [F1_ATLAS.rightPx, F1_ATLAS.rightPy]] as const) {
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
    ctx.fillRect(Math.min(half(F1_ATLAS.topPx, 2.20), half(F1_ATLAS.topPx, 2.78)), half(F1_ATLAS.topPy, 0.32), Math.abs(half(F1_ATLAS.topPx, 2.78) - half(F1_ATLAS.topPx, 2.20)), Math.abs(half(F1_ATLAS.topPy, -0.32) - half(F1_ATLAS.topPy, 0.32)));
    ctx.fillRect(Math.min(half(F1_ATLAS.topPx, -0.58), half(F1_ATLAS.topPx, -0.26)), half(F1_ATLAS.topPy, 0.20), Math.abs(half(F1_ATLAS.topPx, -0.26) - half(F1_ATLAS.topPx, -0.58)), Math.abs(half(F1_ATLAS.topPy, -0.20) - half(F1_ATLAS.topPy, 0.20)));
  }, 8, true);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Combined 1024×512 wing & endplate livery texture:
 * - Upper half (v in [0.5..1.0]): Matte navy + bold white "ORACLE" + crimson accent stripe (DRS rear flap & front upper flap)
 * - Lower half (v in [0.0..0.5]): Matte carbon/navy + bold white "HONDA" + Red Bull yellow/crimson slash (rear wing endplates)
 */
export function createWingDecalTexture(): THREE.Texture {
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
export function createHelmetTexture(): THREE.Texture {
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
