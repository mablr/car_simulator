import * as THREE from 'three';
import type { F1CarId } from '../../physics/carSpec';
import { clamp } from '../../physics/util';
import { ATLAS } from './atlas';
import { drawText, safeCanvasTexture } from './canvas';
import { F1_ATLAS, SWATCH } from './f1Atlas';
import type { RivalF1Id } from './f1Panels';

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

export const TEAM_VISUALS: Record<F1CarId, TeamVisualConfig> = {
  rb19: {
    primaryCss: '#0c1630',
    primaryDarkCss: '#081024',
    primaryLightCss: '#0c1630',
    accentCss: '#fcd700',
    secondaryCss: '#dc143c',
    highlightCss: '#f4f6fa',
    fallbackHex: 0x0c1630,
    paintMetalness: 0.24,
    paintClearcoat: 0.28,
    paintClearcoatRoughness: 0.24,
    paintFlopStrength: 0.30,
    paintRoughnessByte: 100,
    graphicRoughnessByte: 82,
    caliperHex: 0xdc143c,
    wheelNutHex: 0xf5c410,
    rimRingHex: 0xbec4ce,
    tCamHex: 0xeaff00,
    tCamEmissiveHex: 0x262c00,
    visorHex: 0x0e182a,
    airboxSwatch: 'accent',
    edgeTrimSwatch: 'accent',
    fwFlashSwatch: 'secondary',
  },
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

export function createTeamLiveryAtlas(carId: RivalF1Id): THREE.Texture {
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
            const alpha = clamp(0.45 - col * 0.06 + row * 0.05, 0, 1);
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

    drawSide(F1_ATLAS.leftPx, F1_ATLAS.leftPy, 0, 676, true);
    drawSide(F1_ATLAS.rightPx, F1_ATLAS.rightPy, 680, 676, false);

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
      ctx.moveTo(F1_ATLAS.topPx(pts[0][1]), F1_ATLAS.topPy(pts[0][0]));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(F1_ATLAS.topPx(pts[i][1]), F1_ATLAS.topPy(pts[i][0]));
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
        ctx.translate(F1_ATLAS.topPx(-0.18), F1_ATLAS.topPy(s * 0.57));
        ctx.rotate(s > 0 ? Math.PI : 0);
        ctx.letterSpacing = '6px';
        drawText(ctx, 'PETRONAS', '800 24px', '#00d2be', 0, 0, 220);
        ctx.restore();
      }
      // Silver 3-pointed Mercedes star on nose tip
      ctx.save();
      ctx.translate(F1_ATLAS.topPx(2.44), F1_ATLAS.topPy(0));
      ctx.rotate(-Math.PI / 2);
      drawMercedesStar(ctx, 0, 0, 28, '#e8eff6', true);
      ctx.restore();
      // Fluo-yellow #44 on upper nose deck
      ctx.save();
      ctx.translate(F1_ATLAS.topPx(1.76), F1_ATLAS.topPy(0));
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
        ctx.translate(F1_ATLAS.topPx(-0.22), F1_ATLAS.topPy(s * 0.72));
        ctx.rotate(s > 0 ? Math.PI : 0);
        drawText(ctx, 'Shell', 'italic 900 24px', '#ffeb00', 0, 0, 160);
        ctx.restore();
      }
      // Yellow Scuderia Ferrari shield on nose tip
      ctx.save();
      ctx.translate(F1_ATLAS.topPx(2.42), F1_ATLAS.topPy(0));
      ctx.rotate(-Math.PI / 2);
      drawFerrariShield(ctx, 0, 0, 0.82);
      ctx.restore();
      // Bold white #16 on upper nose deck
      ctx.save();
      ctx.translate(F1_ATLAS.topPx(1.76), F1_ATLAS.topPy(0));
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
        ctx.translate(F1_ATLAS.topPx(-0.18), F1_ATLAS.topPy(s * 0.56));
        ctx.rotate(s > 0 ? Math.PI : 0);
        ctx.letterSpacing = '8px';
        drawText(ctx, 'OKX', '900 28px', '#14161a', 0, 0, 190);
        ctx.restore();
      }
      // McLaren speedmark on nose tip
      ctx.save();
      ctx.translate(F1_ATLAS.topPx(2.44), F1_ATLAS.topPy(0));
      ctx.rotate(-Math.PI / 2);
      drawMcLarenSpeedmark(ctx, 0, 0, 0.75, '#14161a');
      ctx.restore();
      // Fluo-yellow #4 on upper nose deck
      ctx.save();
      ctx.translate(F1_ATLAS.topPx(1.76), F1_ATLAS.topPy(0));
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
        ctx.translate(F1_ATLAS.topPx(-0.18), F1_ATLAS.topPy(s * 0.57));
        ctx.rotate(s > 0 ? Math.PI : 0);
        drawText(ctx, 'aramco', '800 26px', '#f2f7f6', 0, 0, 210);
        ctx.restore();
      }
      ctx.save();
      ctx.translate(F1_ATLAS.topPx(2.44), F1_ATLAS.topPy(0));
      ctx.rotate(-Math.PI / 2);
      drawAstonWings(ctx, 0, 0, 68);
      ctx.restore();
      ctx.save();
      ctx.translate(F1_ATLAS.topPx(1.76), F1_ATLAS.topPy(0));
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

export function createTeamRoughnessMap(carId: RivalF1Id): THREE.Texture {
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
export function createTeamWingDecalTexture(carId: RivalF1Id): THREE.Texture {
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
export function createTeamHelmetTexture(carId: RivalF1Id): THREE.Texture {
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
export function createTeamWheelCoverMap(carId: RivalF1Id): THREE.Texture {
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
