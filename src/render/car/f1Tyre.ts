import * as THREE from 'three';
import { ensureIndexed } from './atlas';
import { safeCanvasTexture, safeNormalFromCanvas } from './canvas';
import type { Point } from '../surface';

export const PIRELLI_RED = '#e61919';

/**
 * Baked tangent-space normal map for the 18-inch 2023 F1 carbon aero wheel cover dish:
 * concentric aerodynamic step rings, 10 radial cooling louver flutes, and central nut recess.
 */
export function createWheelCoverNormalMap(): THREE.Texture {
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
 * 1024×1024 18-inch Pirelli P Zero Soft tyre texture:
 * - Main circular area (center 512,512, radius 450): radial sidewall with crisp `#e61919` Pirelli Soft ring + curved PIRELLI / P ZERO lettering!
 * - Corner margin (u,v in [0.01..0.06]): dark matte satin-black slick tread rubber (zero red bleed onto tread).
 */
export function createPirelliSoftTexture(): THREE.Texture {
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
export function createPirelliRoughnessMap(): THREE.Texture {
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
export function createPirelliNormalMap(lettered = true): THREE.Texture {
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

    if (!lettered) return;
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

/**
 * Builds an 18-inch F1 slick tyre `BufferGeometry` with 56 radial segments (exact 4×14 multiple for `tattered()`)
 * and zero-seam planar sidewall UVs so the Pirelli P Zero Soft red ring + lettering render razor-sharp
 * on both sidewalls while the wide slick tread stays pure satin-black rubber.
 */
export function buildPirelliTyreGeometry(r: number, rim: number, width: number): THREE.BufferGeometry {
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
          const u = 0.5 + (pz / r) * sideScale * -sign;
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
