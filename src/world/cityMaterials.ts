import * as THREE from 'three';
import type { Front } from '../render/facade';
import { photo, type PhotoOptions } from '../render/photo';
import { chainOnBeforeCompile, enhanceWaterMaterial } from '../render/shaders';
import { drawn } from '../render/texture';
import type { Finish } from './cityGround';
import { noiseTexture } from './kit';
import { ashlar, GLASS, IRON, Painter, pick, roll, sash, seedPaint } from './painter';
import { drawShops, SHOP_BAYS, SHOP_ENDS, SHOP_PAINTS } from './shopfront';
import { type Tongue, trimmings } from './trimmings';
import { villageMaterials } from './villageMaterials';

/** Everything here is drawn at start-up. Photographed grain and relief are laid over it later, see render/photo. */
export const BAY = 2.6;
export const FLOOR = 3.15;
export const GROUND_FLOOR = 4.2;
/** Bays (and floors) drawn on each facade texture, so neighbours differ */
export const VARIANTS = 4;
export const LANCET = { width: 4, height: 9 };

function upper(style: 'haussmann' | 'old' | 'civic') {
  const p = new Painter(BAY * VARIANTS, FLOOR * VARIANTS);
  if (style === 'old') p.part = 1;
  if (style === 'old') p.rect(0, 0, p.width, p.height, '#ece6d8', 0.95, 0.7);
  else ashlar(p, FLOOR / 9, 0.9);
  for (let j = 0; j < VARIANTS; j++) {
    for (let i = 0; i < VARIANTS; i++) {
      const cx = (i + 0.5) * BAY;
      const y = j * FLOOR;
      if (style === 'haussmann') {
        p.rect(cx - 0.79, y + 0.32, 1.58, 2.5, '#f6efe0', 0.9, 0.85);
        p.rect(cx - 0.9, y + 2.72, 1.8, 0.14, '#f8f2e4', 0.9, 1);
        p.rect(cx - 0.9, y + 2.66, 1.8, 0.06, '#b8ae99', 0.9, 0.5);
        sash(p, cx - 0.6, y + 0.32, 1.2, 2.25, 4);
        p.rect(0 + i * BAY, y, BAY, 0.1, '#faf4e6', 0.9, 0.95);
      } else if (style === 'old') {
        const w = 1.05;
        const shut = roll() < 0.14;
        p.part = 1;
        p.rect(cx - w / 2 - 0.1, y + 0.7, w + 0.2, 1.95, '#f4efe3', 0.92, 0.85);
        p.rect(cx - w / 2 - 0.16, y + 0.62, w + 0.32, 0.09, '#f8f3e8', 0.9, 1);
        p.part = 0;
        sash(p, cx - w / 2, y + 0.75, w, 1.8, 3);
        p.part = 2;
        const paint = pick(['#f6f6f4', '#ececea', '#e2e3e1', '#f6f6f4']);
        for (const side of [-1, 1]) {
          const sx = shut ? cx + (side < 0 ? -w / 2 : 0) : cx + side * (w / 2 + 0.27) - 0.26;
          p.rect(sx, y + 0.73, 0.52, 1.84, paint, 0.75, 0.95);
          for (let k = 0.08; k < 1.75; k += 0.07) p.rect(sx + 0.06, y + 0.73 + k, 0.4, 0.02, '#a8a9a3', 0.8, 0.75);
        }
      } else {
        p.rect(cx - 0.95, y + 0.4, 1.9, 2.35, '#f7f0e0', 0.9, 0.9);
        sash(p, cx - 0.65, y + 0.45, 1.3, 2.1, 4);
        p.rect(cx - 1.05, y + 2.66, 2.1, 0.18, '#fbf5e7', 0.9, 1);
        p.rect(cx - 1.05, y + 2.6, 2.1, 0.06, '#aca28d', 0.9, 0.45);
        p.rect(cx - 1.0, y + 0.3, 2.0, 0.12, '#fbf5e7', 0.9, 1);
      }
    }
  }
  p.grain(14);
  if (style === 'old') p.paints = SHUTTERS;
  return p.material({}, 3, true);
}

/** Paint on the shutters of Paris: white once, or nearly */
const SHUTTERS = ['#e6e5df', '#d9dad6', '#cfd2cf', '#e6e5df', '#8f9a98', '#b9b4a6', '#e6e5df', '#7b8a90', '#dcd8cc', '#a5aaa5'];

/** Shops, whose fronts are dyed by the paint of the house */
function shopStreet() {
  const p = new Painter(BAY * SHOP_BAYS, GROUND_FLOOR);
  p.part = 1;
  ashlar(p, GROUND_FLOOR / 10, 1.1, '#bfb49d');
  drawShops(p, BAY, GROUND_FLOOR);
  p.part = 1;
  p.rect(0, GROUND_FLOOR - 0.22, p.width, 0.22, '#fbf5e8', 0.9, 1);
  p.rect(0, GROUND_FLOOR - 0.27, p.width, 0.05, '#aaa18d', 0.9, 0.5);
  p.paints = SHOP_PAINTS;
  p.grain(12);
  return p.material({}, 3, true);
}

function street(style: 'old' | 'civic') {
  const p = new Painter(BAY * VARIANTS, GROUND_FLOOR);
  ashlar(p, GROUND_FLOOR / 10, 1.1, '#bfb49d');
  for (let i = 0; i < VARIANTS; i++) {
    const x = i * BAY;
    const cx = x + BAY / 2;
    if (style === 'old') {
      if (i === 1) {
        p.arch(cx - 0.85, 0, 1.7, 3.3, 0.45, '#f5eedd', 0.9, 0.9);
        p.arch(cx - 0.68, 0, 1.36, 3.1, 0.4, pick(['#24392f', '#2b2420', '#5a2023']), 0.4, 0.35);
        p.rect(cx - 0.02, 0, 0.04, 2.9, '#0f1312', 0.6, 0.1);
        for (const u of [-0.52, 0.16]) for (const v of [0.35, 1.55]) p.rect(cx + u, v, 0.36, 0.9, 'rgb(255 255 255 / 0.08)', 0.4, 0.55);
      } else {
        p.rect(cx - 0.72, 0.95, 1.44, 2.1, '#f5eedd', 0.9, 0.9);
        sash(p, cx - 0.58, 1.05, 1.16, 1.9, 3);
        for (let u = -0.5; u < 0.55; u += 0.14) p.rect(cx + u, 1.05, 0.03, 1.9, IRON, 0.5, 0.36);
      }
    } else {
      p.arch(cx - 1.0, 0.5, 2.0, 3.3, 1.0, '#f8f1e1', 0.9, 1);
      p.arch(cx - 0.78, 0.55, 1.56, 3.0, 0.78, '#e7e6df', 0.6, 0.35);
      for (const u of [-0.7, 0.05]) p.rect(cx + u, 0.6, 0.65, 1.95, pick(GLASS), 0.08, 0.2);
      p.arch(cx - 0.68, 2.65, 1.36, 0.78, 0.68, pick(GLASS), 0.08, 0.2);
      p.rect(cx - 0.03, 2.65, 0.06, 0.75, '#e7e6df', 0.6, 0.35);
    }
  }
  p.rect(0, 0, p.width, 0.45, '#b9b2a2', 0.95, 0.95);
  p.rect(0, GROUND_FLOOR - 0.22, p.width, 0.22, '#fbf5e8', 0.9, 1);
  p.rect(0, GROUND_FLOOR - 0.27, p.width, 0.05, '#aaa18d', 0.9, 0.5);
  p.grain(14);
  return p.material({}, 3, true);
}

function gothic() {
  const { width, height } = LANCET;
  const p = new Painter(width, height, 160);
  ashlar(p, 0.36, 0.8, '#c4b99f');
  const cx = width / 2;
  p.arch(cx - 1.25, 1.1, 2.5, 7.1, 2.1, '#fbf4e4', 0.9, 1, true);
  p.arch(cx - 1.05, 1.2, 2.1, 6.75, 1.9, '#8d8370', 0.9, 0.4, true);
  p.arch(cx - 0.92, 1.3, 1.84, 6.5, 1.75, '#252b36', 0.15, 0.2, true);
  for (const u of [-0.48, 0.04]) p.arch(cx + u - 0.36, 1.3, 0.8, 4.9, 0.7, '#2d3340', 0.15, 0.25, true);
  for (const u of [-0.94, -0.05, 0.84]) p.rect(cx + u, 1.3, 0.1, 4.6, '#d9cfba', 0.9, 0.8);
  p.shape('#d9cfba', 0.9, 0.8, (c) => { c.arc(cx, 6.45, 0.52, 0, 7); });
  p.shape('#2a2f45', 0.15, 0.25, (c) => { c.arc(cx, 6.45, 0.4, 0, 7); });
  for (let a = 0; a < 6; a++) p.shape('#d9cfba', 0.9, 0.8, (c) => c.arc(cx + Math.cos(a * 1.047) * 0.3, 6.45 + Math.sin(a * 1.047) * 0.3, 0.06, 0, 7));
  p.rect(0, 0.75, width, 0.16, '#fbf4e4', 0.9, 1);
  p.rect(0, height - 0.45, width, 0.45, '#f6efdf', 0.9, 0.95);
  for (let u = 0.1; u < width; u += 0.4) p.arch(u, height - 0.4, 0.24, 0.3, 0.12, '#a0967f', 0.9, 0.35, true);
  p.rect(0, 0, 0.35, height, '#f4ecdb', 0.9, 1);
  p.rect(0.35, 0, 0.05, height, '#a79c86', 0.9, 0.4);
  p.grain(16);
  return p.material();
}

export const WEST_FRONT = { width: 43, height: 69, shoulder: 45 };

/** The cathedral's west front: portals, gallery of kings, rose window and the two belfries */
function westFront() {
  const { width: W, height: H, shoulder } = WEST_FRONT;
  const p = new Painter(W, H, 36);
  ashlar(p, 0.6, 1.4, '#cbbfa6');
  const [light, dark, glass] = ['#fbf3e2', '#7f7563', '#20242e'];
  const mid = W / 2;
  const centres = [W * 0.19, mid, W * 0.81];

  // Portals, each a nest of pointed arches around a pair of doors
  centres.forEach((c, k) => {
    const [w, h] = k === 1 ? [10.6, 15.6] : [8.8, 14.2];
    for (let i = 0; i < 7; i++) {
      const s = 1 - i * 0.075;
      p.arch(c - (w * s) / 2, 0, w * s, h - i * 0.75, (h - 6.4) * s, i % 2 ? '#a89c84' : light, 0.9, 1 - i * 0.12, true);
    }
    const iw = w * 0.5;
    p.arch(c - iw / 2, 5.6, iw, h * 0.32, h * 0.26, '#c9bda4', 0.9, 0.3, true);
    for (let i = 0; i < 7; i++) p.rect(c - iw * 0.4 + (i * iw * 0.8) / 7, 5.8, iw * 0.07, 1.1, dark, 0.9, 0.25);
    p.rect(c - iw / 2, 0, iw, 5.4, '#4a2f22', 0.6, 0.1);
    p.rect(c - 0.22, 0, 0.44, 5.5, light, 0.9, 0.6);
    for (const u of [-0.25, 0.25]) p.shape('#1c1a19', 0.5, 0.2, (x) => { for (let y = 1; y < 5; y += 1.3) x.rect(c + u * iw - iw * 0.18, y, iw * 0.36, 0.1); });
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) p.rect(c + s * (iw / 2 + 0.35 + i * 0.5) - 0.15, 2.4, 0.3, 2.9, dark, 0.9, 0.35);
  });

  // Gallery of kings
  p.rect(0, 17.2, W, 0.5, light, 0.9, 1);
  const kings = 28;
  for (let i = 0; i < kings; i++) {
    const x = 1 + (i * (W - 2)) / kings;
    p.arch(x + 0.12, 17.9, 1.22, 4.3, 0.6, dark, 0.95, 0.2);
    p.rect(x + 0.45, 18, 0.56, 2.9, '#d8ccb3', 0.9, 0.7);
    p.shape('#d8ccb3', 0.9, 0.75, (c) => c.arc(x + 0.73, 21.15, 0.26, 0, 7));
  }
  const balustrade = (x: number, y: number, w: number) => {
    p.rect(x, y, w, 0.3, light, 0.9, 1);
    p.rect(x, y + 0.3, w, 1.0, dark, 0.95, 0.3);
    for (let u = 0.1; u < w; u += 0.55) p.rect(x + u, y + 0.3, 0.2, 1.0, light, 0.9, 0.9);
    p.rect(x, y + 1.3, w, 0.25, light, 0.9, 1);
  };
  balustrade(0, 22.8, W);

  // Rose window and the twin lights either side
  const [ry, rr] = [31, 5.2];
  const disc = (r: number, color: string, rough: number, relief: number) => p.shape(color, rough, relief, (c) => c.arc(mid, ry, r, 0, 7));
  p.arch(mid - 6.4, 25, 12.8, 12.2, 6.1, '#e9dec6', 0.9, 0.85);
  disc(rr + 0.5, light, 0.9, 1);
  disc(rr, glass, 0.12, 0.2);
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    p.shape(light, 0.9, 0.8, (c) => {
      const [x, y, u, v] = [Math.cos(a), Math.sin(a), -Math.sin(a) * 0.09, Math.cos(a) * 0.09];
      const r0 = i % 2 ? 2.7 : 0.8;
      c.moveTo(mid + x * r0 + u, ry + y * r0 + v);
      c.lineTo(mid + x * rr + u, ry + y * rr + v);
      c.lineTo(mid + x * rr - u, ry + y * rr - v);
      c.lineTo(mid + x * r0 - u, ry + y * r0 - v);
    });
    p.shape(['#34507f', '#5b2d4d', '#2f4a63'][i % 3], 0.12, 0.2, (c) => c.arc(mid + Math.cos(a + 0.13) * 4.5, ry + Math.sin(a + 0.13) * 4.5, 0.36, 0, 7));
  }
  for (const r of [2.7, 0.8]) {
    disc(r + 0.1, light, 0.9, 0.8);
    disc(r - 0.1, r > 1 ? glass : '#5b2d4d', 0.12, 0.2);
  }
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    p.shape(light, 0.9, 0.8, (c) => c.ellipse(mid + Math.cos(a) * 1.7, ry + Math.sin(a) * 1.7, 0.95, 0.07, a, 0, 7));
  }
  for (const c of [centres[0], centres[2]]) {
    p.arch(c - 4.1, 25, 8.2, 11.6, 4.4, light, 0.9, 1, true);
    p.arch(c - 3.7, 25, 7.4, 11, 4.1, '#c3b79e', 0.9, 0.5, true);
    for (const u of [-3.2, 0.3]) p.arch(c + u, 25, 2.9, 7.4, 2.1, glass, 0.2, 0.15, true);
    p.shape(glass, 0.2, 0.15, (x) => x.arc(c, 33.4, 0.95, 0, 7));
  }

  // Open arcade below the towers
  p.rect(0, 37.6, W, 0.45, light, 0.9, 1);
  p.rect(0, 38.05, W, 5.3, '#6f6757', 0.95, 0.2);
  for (let i = 0; i < 26; i++) {
    const x = (i * W) / 26;
    p.arch(x + 0.22, 38.05, W / 26 - 0.44, 5.0, 0.9, '#3c3a38', 0.95, 0.1, true);
    p.rect(x - 0.13, 38.05, 0.26, 4.4, light, 0.9, 1);
  }
  p.rect(0, 42.6, W, 0.7, '#eadfc8', 0.9, 0.9);
  balustrade(0, 43.3, W);

  // Belfries
  for (const c of [centres[0], centres[2]]) {
    for (const u of [-4.2, 0.35]) {
      for (let i = 0; i < 4; i++) p.arch(c + u + i * 0.32, shoulder + 2 + i * 0.2, 3.85 - i * 0.64, 17.6 - i * 0.7, 3.4 - i * 0.4, i % 2 ? '#b3a78e' : light, 0.9, 1 - i * 0.2, true);
      p.arch(c + u + 1.05, shoulder + 2.8, 1.75, 14.7, 2, '#17181c', 0.8, 0, true);
      for (let y = shoulder + 4; y < shoulder + 15; y += 1.1) p.rect(c + u + 1.05, y, 1.75, 0.3, '#3d4144', 0.8, 0.2);
    }
    p.rect(c - 8.2, H - 4, 16.4, 0.5, light, 0.9, 1);
    balustrade(c - 8.2, H - 1.6, 16.4);
  }
  // Buttresses run the full height
  for (const x of [0, W * 0.335 - 1.3, W * 0.665 - 1.3, W - 2.6]) {
    for (const [y0, y1] of [[0, 17.2], [24.4, 37.6], [shoulder, H - 4]]) {
      p.rect(x, y0, 2.6, y1 - y0, '#f1e8d5', 0.92, 1);
      p.rect(x + 2.6, y0, 0.12, y1 - y0, '#9c917b', 0.92, 0.3);
      for (let y = y0 + 0.6; y < y1; y += 0.6) p.rect(x, y, 2.6, 0.04, '#cbbfa6', 0.95, 0.8);
      p.arch(x + 0.7, y0 + (y1 - y0) * 0.45, 1.2, 3.4, 0.9, '#a2977f', 0.9, 0.5, true);
    }
  }
  p.grain(12);
  return p.material({}, 5);
}

function stone() {
  const p = new Painter(4, 4, 170);
  ashlar(p, 0.5, 1.2, '#bdb39d');
  p.grain(18);
  return p.material();
}

function slate() {
  const p = new Painter(2, 2, 256);
  p.rect(0, 0, 2, 2, '#5c636b', 0.55, 0.4);
  for (let k = 0; k < 16; k++) {
    for (let i = 0; i < 9; i++) {
      const v = 92 + roll() * 26;
      p.rect(i * 0.25 - (k % 2) * 0.125, k * 0.125 + 0.012, 0.24, 0.113, `rgb(${v} ${v + 6} ${v + 14})`, 0.42 + roll() * 0.2, 0.7);
    }
  }
  return p.material({}, 2);
}

function zinc() {
  const p = new Painter(4, 4, 128);
  p.rect(0, 0, 4, 4, '#a3abb1', 0.45, 0.5);
  for (let i = 0; i < 7; i++) {
    const v = 158 + roll() * 16;
    p.rect((i * 4) / 7, 0, 4 / 7, 4, `rgb(${v} ${v + 6} ${v + 11})`, 0.4, 0.5);
    p.rect((i * 4) / 7, 0, 0.05, 4, '#c2c9ce', 0.4, 1);
    p.rect((i * 4) / 7 + 0.05, 0, 0.03, 4, '#7b838a', 0.5, 0.4);
  }
  p.grain(10);
  return p.material({ metalness: 0.15 }, 2);
}

function tiles() {
  const p = new Painter(2, 2, 256);
  p.rect(0, 0, 2, 2, '#6d4a38', 0.95, 0.4);
  for (let k = 0; k < 16; k++) {
    for (let i = 0; i < 12; i++) {
      const v = roll();
      p.rect((i * 2) / 11 - (k % 2) * 0.09, k * 0.125 + 0.012, 0.17, 0.113, `rgb(${122 + v * 40} ${84 + v * 26} ${66 + v * 18})`, 0.95, 0.7);
    }
  }
  return p.material({}, 2);
}

/** Paris "queen's" setts: rows of roughly square granite blocks */
function setts() {
  const p = new Painter(2.4, 2.4, 256);
  p.rect(0, 0, 2.4, 2.4, '#4d4a45', 0.95, 0.2);
  for (let k = 0; k < 16; k++) {
    let x = -roll() * 0.1;
    const first = x;
    while (x < 2.4) {
      const w = 0.13 + roll() * 0.07;
      const v = 98 + roll() * 42;
      const y = k * 0.15 + 0.012;
      const block = (at: number) => p.shape(`rgb(${v + 5} ${v} ${v - 7})`, 0.75, 0.6 + roll() * 0.25, (c) => c.roundRect(at, y, w - 0.018, 0.128, 0.03));
      block(x);
      if (x < 0 || x === first) block(x + 2.4);
      x += w;
    }
  }
  p.grain(26);
  return p.material({ vertexColors: false }, 4);
}

/** Pavement slabs */
function slabs(w: number, h: number, tone: number, warm: number) {
  const p = new Painter(w * 4, h * 4, 200);
  p.rect(0, 0, w * 4, h * 4, '#77736b', 0.95, 0.3);
  for (let k = 0; k < 4; k++) {
    for (let i = -1; i < 4; i++) {
      const v = tone + roll() * 14;
      p.rect((i + (k % 2) * 0.5) * w + 0.006, k * h + 0.006, w - 0.012, h - 0.012, `rgb(${v + warm} ${v} ${v - warm * 1.4})`, 0.88, 0.7);
    }
  }
  p.grain(22);
  return p.material({ vertexColors: false }, 1);
}

/** The ragged edge of a road without a kerb: tufts and grit, denser away from the tarmac. u runs along it, v towards the road. */
function verge() {
  const map = drawn(1024, 128, (ctx) => {
    ctx.lineCap = 'round';
    const wrapped = (x: number, draw: (x: number) => void) => { draw(x); if (x < 40) draw(x + 1024); if (x > 984) draw(x - 1024); };
    // How far the grass reaches, never the same for long
    const reach = (x: number) => 0.42 + 0.16 * Math.sin((x / 1024) * 2 * Math.PI * 3) + 0.13 * Math.sin((x / 1024) * 2 * Math.PI * 7 + 1) + 0.08 * Math.sin((x / 1024) * 2 * Math.PI * 17 + 2);
    for (let i = 0; i < 2600; i++) {
      const [x, t] = [roll() * 1024, roll()];
      const v = 120 + roll() * 90;
      ctx.fillStyle = `rgb(${v} ${v * 0.93} ${v * 0.8} / ${0.75 * (1 - t)})`;
      wrapped(x, (at) => { ctx.beginPath(); ctx.arc(at, 128 - t * (reach(x) + 0.3) * 128, 0.6 + roll() * 1.6, 0, 7); ctx.fill(); });
    }
    for (let i = 0; i < 9000; i++) {
      const x = roll() * 1024;
      const y = 128 - roll() ** 1.3 * reach(x) * 118;
      const v = 150 + roll() * 100;
      const [lean, tall] = [(roll() - 0.5) * 12, 4 + roll() * 11];
      ctx.strokeStyle = `rgb(${v} ${v} ${v * 0.93})`;
      ctx.lineWidth = 0.8 + roll() * 1.3;
      wrapped(x, (at) => { ctx.beginPath(); ctx.moveTo(at, y); ctx.lineTo(at + lean, y - tall); ctx.stroke(); });
    }
  }, 8);
  map.wrapS = THREE.RepeatWrapping;
  map.userData.tile = [4, 0.67];
  return new THREE.MeshStandardMaterial({ map, transparent: true, depthWrite: false, roughness: 1, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
}

/** Ragged gravel-and-grass verge strip tinted warm dusty earth + dry grass tufts for mountain dirt tracks. */
function dirtVerge() {
  const map = drawn(1024, 128, (ctx) => {
    ctx.lineCap = 'round';
    const wrapped = (x: number, draw: (x: number) => void) => { draw(x); if (x < 48) draw(x + 1024); if (x > 976) draw(x - 1024); };
    const tau = 2 * Math.PI;
    const reach = (x: number) => {
      const a = (x / 1024) * tau;
      return 0.48 + 0.17 * Math.sin(a * 3 + 0.4) + 0.13 * Math.sin(a * 7 + 1.5) + 0.09 * Math.sin(a * 13 + 2.6) + 0.06 * Math.sin(a * 23 + 0.8);
    };
    let s = 0x51f29a3b;
    const rand = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };

    // Soft warm dusty-ochre earth shoulder feathering into the track
    for (let x = 0; x < 1024; x += 2) {
      const h = reach(x) * 62;
      const g = ctx.createLinearGradient(0, 128, 0, 128 - h);
      g.addColorStop(0, 'rgb(232 204 156 / 0.82)');
      g.addColorStop(0.45, 'rgb(224 192 142 / 0.44)');
      g.addColorStop(1, 'rgb(218 184 134 / 0)');
      ctx.fillStyle = g;
      ctx.fillRect(x, 128 - h, 2, h);
    }

    // Scattered loose ochre-granite grit & pebbles spilling across the shoulder
    for (let i = 0; i < 3600; i++) {
      const x = rand() * 1024;
      const t = rand();
      const v = 135 + rand() * 98;
      const warm = rand() < 0.65 ? 1 : 0.88;
      const a = (0.82 * (1 - t * 0.88)) * (0.45 + 0.55 * rand());
      ctx.fillStyle = `rgb(${Math.min(255, v * 1.08)} ${v * 0.94 * warm} ${v * 0.72 * warm} / ${a.toFixed(3)})`;
      const rad = 0.65 + rand() ** 1.5 * 2.1;
      wrapped(x, (at) => { ctx.beginPath(); ctx.arc(at, 128 - t * (reach(x) + 0.38) * 124, rad, 0, 7); ctx.fill(); });
    }

    // Irregular clumped dry mountain grass tufts & golden straw wisps
    for (let i = 0; i < 9800; i++) {
      const x = rand() * 1024;
      const r = reach(x);
      const t = rand() ** 1.45;
      const y = 128 - t * r * 116;
      const dry = rand() < 0.42;
      const v = 138 + rand() * 108;
      const cr = dry ? Math.min(255, v * 1.1) : v * 0.96;
      const cg = dry ? v * 0.98 : Math.min(255, v * 1.03);
      const cb = dry ? v * 0.7 : v * 0.78;
      const lean = (rand() - 0.5) * 15;
      const tall = (4.5 + rand() * 12.5) * (1 - t * 0.35);
      ctx.strokeStyle = `rgb(${cr | 0} ${cg | 0} ${cb | 0} / ${(0.92 - t * 0.35).toFixed(2)})`;
      ctx.lineWidth = 0.8 + rand() * 1.45;
      wrapped(x, (at) => { ctx.beginPath(); ctx.moveTo(at, y); ctx.lineTo(at + lean, y - tall); ctx.stroke(); });
    }
    // Towards the open country it runs out, instead of ending along a line
    const fade = ctx.createLinearGradient(0, 128, 0, 100);
    fade.addColorStop(0, 'rgb(0 0 0 / 1)');
    fade.addColorStop(1, 'rgb(0 0 0 / 0)');
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = fade;
    ctx.fillRect(0, 100, 1024, 28);
  }, 8);
  map.wrapS = THREE.RepeatWrapping;
  map.userData.tile = [4, 0.67];
  return new THREE.MeshStandardMaterial({ map, transparent: true, depthWrite: false, roughness: 1, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
}

interface SurfaceSpec {
  seed: number;
  tile: number;
  /** Low, mid, high organic patch colours (RGB 0..255) */
  low: [number, number, number];
  mid: [number, number, number];
  high: [number, number, number];
  /** Optional secondary accent tint (e.g. mossy lichen pockets) */
  accent?: { color: [number, number, number]; strength: number; threshold: number };
  /** Anisotropic streak amplitude (0 = isotropic, >0 = raked gravel / strata) */
  streak: number;
  /** Per-pixel fine mineral grain amplitude */
  grain: number;
  /** Base roughness range [firm/stone, loose/dust] */
  rough: [number, number];
  /** Bump scale for macro relief */
  bumpScale: number;
  /** Wrapped speckles/pebbles/flecks */
  speckles: { count: number; palette: readonly { rgb: [number, number, number]; bump: number; weight: number }[]; maxRadius: number };
}

/** Seamless multi-scale procedural PBR surface (map + bumpMap). How rough it is the photo tells: a third picture would never be looked at. */
function seamlessSurface(spec: SurfaceSpec) {
  const size = 512;
  const mask = size - 1;
  const k = (2 * Math.PI) / size;
  const wave = (f: (v: number) => number) => Float32Array.from({ length: size }, (_, i) => f(i * k));
  // Whole harmonics guarantee seamless tiling on [0, size)
  const [s1, c1] = [wave((v) => Math.sin(v)), wave((v) => Math.cos(v))];
  const [s2, c2] = [wave((v) => Math.sin(2 * v)), wave((v) => Math.cos(2 * v))];
  const [s3, c3] = [wave((v) => Math.sin(3 * v)), wave((v) => Math.cos(3 * v))];
  const [s5, c5] = [wave((v) => Math.sin(5 * v)), wave((v) => Math.cos(5 * v))];
  const [s7, c7] = [wave((v) => Math.sin(7 * v)), wave((v) => Math.cos(7 * v))];

  const colCanvas = document.createElement('canvas');
  colCanvas.width = colCanvas.height = size;
  const colCtx = colCanvas.getContext('2d')!;
  const colImg = colCtx.createImageData(size, size);
  const col = colImg.data;

  const bmpCanvas = document.createElement('canvas');
  bmpCanvas.width = bmpCanvas.height = size;
  const bmpCtx = bmpCanvas.getContext('2d')!;
  const bmpImg = bmpCtx.createImageData(size, size);
  const bmp = bmpImg.data;

  let s = spec.seed | 0 || 1;
  const nextRand = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };

  const [lr, lg, lb] = spec.low;
  const [mr, mg, mb] = spec.mid;
  const [hr, hg, hb] = spec.high;
  const [rFirm, rLoose] = spec.rough;
  const acc = spec.accent;
  const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

  for (let y = 0, idx = 0; y < size; y++) {
    const sy1 = s1[y], cy1 = c1[y], sy2 = s2[y], cy2 = c2[y], sy3 = s3[y], cy3 = c3[y], sy5 = s5[y], cy5 = c5[y], sy7 = s7[y], cy7 = c7[y];
    for (let x = 0; x < size; x++, idx += 4) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      const rnd = (s >>> 0) * (1 / 4294967296) - 0.5;
      // Macro organic patch field (tileable sum of asymmetric cross-coupled harmonics)
      const w1 = s1[x] * cy2 + c2[x] * sy1;
      const w2 = s3[x] * cy1 - c1[x] * sy3;
      const w3 = s2[x] * sy5 + c5[x] * cy2;
      const w4 = c3[x] * cy5 - s5[x] * sy2;
      const pRaw = w1 * 0.36 + w2 * 0.28 + w3 * 0.21 + w4 * 0.15;
      const t = Math.max(0, Math.min(1, 0.5 + pRaw * 0.32));
      // Piecewise blend low -> mid -> high
      let r: number, g: number, b: number;
      if (t < 0.5) {
        const u = t * 2;
        r = lr + (mr - lr) * u;
        g = lg + (mg - lg) * u;
        b = lb + (mb - lb) * u;
      } else {
        const u = (t - 0.5) * 2;
        r = mr + (hr - mr) * u;
        g = mg + (hg - mg) * u;
        b = mb + (hb - mb) * u;
      }
      if (acc) {
        const mField = (c2[x] * cy3 + s3[x] * sy2) * 0.55 + (s5[x] * cy7 - c7[x] * sy5) * 0.25;
        const mMask = Math.max(0, Math.min(1, (mField - acc.threshold) * 2.2)) * acc.strength;
        r += (acc.color[0] - r) * mMask;
        g += (acc.color[1] - g) * mMask;
        b += (acc.color[2] - b) * mMask;
      }
      // Subtle directional raked gravel / rock cleavage / needle-mat grain
      const str = ((s7[x] * cy2 + c5[x] * sy3) * 0.6 + (s3[x] * cy5 - c2[x] * sy7) * 0.4) * spec.streak;
      const delta = str + rnd * spec.grain;
      col[idx] = clamp255(r + delta);
      col[idx + 1] = clamp255(g + delta * 0.94);
      col[idx + 2] = clamp255(b + delta * 0.86);
      col[idx + 3] = 255;

      const hVal = clamp255(128 + pRaw * 32 + str * 2.1 + rnd * 24);
      bmp[idx] = bmp[idx + 1] = bmp[idx + 2] = hVal;
      bmp[idx + 3] = 255;

    }
  }

  // Stamp wrapped aggregate stones / mineral crystals / pine needles directly into buffers
  const { count, palette, maxRadius } = spec.speckles;
  const totalW = palette.reduce((a, p) => a + p.weight, 0);
  for (let i = 0; i < count; i++) {
    const cx = (nextRand() * size) | 0;
    const cy = (nextRand() * size) | 0;
    let pickW = nextRand() * totalW;
    let item = palette[0];
    for (const p of palette) { if ((pickW -= p.weight) <= 0) { item = p; break; } }
    const rad = nextRand() < 0.65 ? 0 : Math.min(maxRadius, 1 + ((nextRand() ** 2) * maxRadius) | 0);
    const shade = 0.88 + nextRand() * 0.24;
    const alpha = 0.55 + nextRand() * 0.4;
    const [sr, sg, sb] = [item.rgb[0] * shade, item.rgb[1] * shade, item.rgb[2] * shade];
    for (let dy = -rad; dy <= rad; dy++) {
      const py = (cy + dy) & mask;
      for (let dx = -rad; dx <= rad; dx++) {
        if (rad > 0 && dx * dx + dy * dy > rad * rad + 0.5) continue;
        const px = (cx + dx) & mask;
        const o = (py * size + px) * 4;
        const f = rad > 0 && (dx !== 0 || dy !== 0) ? alpha * 0.68 : alpha;
        col[o] = clamp255(col[o] + (sr - col[o]) * f);
        col[o + 1] = clamp255(col[o + 1] + (sg - col[o + 1]) * f);
        col[o + 2] = clamp255(col[o + 2] + (sb - col[o + 2]) * f);
        const bv = clamp255(bmp[o] + item.bump * f);
        bmp[o] = bmp[o + 1] = bmp[o + 2] = bv;
      }
    }
  }

  colCtx.putImageData(colImg, 0, 0);
  bmpCtx.putImageData(bmpImg, 0, 0);
  const setup = (canvas: HTMLCanvasElement, color: boolean) => {
    const t = new THREE.CanvasTexture(canvas);
    if (color) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1 / spec.tile, 1 / spec.tile);
    t.anisotropy = 8;
    return t;
  };
  const map = setup(colCanvas, true);
  map.userData.tile = [spec.tile, spec.tile];
  const bumpMap = setup(bmpCanvas, false);
  return new THREE.MeshStandardMaterial({
    map,
    bumpMap,
    bumpScale: spec.bumpScale,
    roughness: (rFirm + rLoose) * 0.5,
  });
}

/** Compacted Serra de Fafe terracotta-ochre & decomposed granite rally gravel road surface. */
function dirtRoad() {
  return seamlessSurface({
    seed: 0x3a91c4d7,
    tile: 10,
    low: [144, 106, 68],
    mid: [171, 136, 94],
    high: [191, 161, 122],
    streak: 6,
    grain: 30,
    rough: [0.87, 0.97],
    bumpScale: 1.2,
    speckles: {
      count: 5400,
      maxRadius: 2,
      palette: [
        { rgb: [204, 192, 170], bump: 38, weight: 0.36 }, // pale quartz-granite grit
        { rgb: [154, 102, 62], bump: 32, weight: 0.28 },   // terracotta-ochre pebble
        { rgb: [126, 120, 110], bump: 30, weight: 0.22 }, // weathered grey granite
        { rgb: [92, 74, 54], bump: -36, weight: 0.14 },   // dark stone hollow / mica
      ],
    },
  });
}

/** Weathered Iberian grey-golden granite with mossy-ochre lichen & quartz-mica mineral grain. */
function graniteRockBase() {
  return seamlessSurface({
    seed: 0x6f2d8b13,
    tile: 6,
    low: [112, 110, 104],
    mid: [134, 128, 114],
    high: [154, 142, 118],
    accent: { color: [110, 116, 78], strength: 0.42, threshold: 0.18 },
    streak: 13,
    grain: 26,
    rough: [0.88, 0.96],
    bumpScale: 1.45,
    speckles: {
      count: 3400,
      maxRadius: 2,
      palette: [
        { rgb: [182, 178, 168], bump: 32, weight: 0.34 }, // pale quartz feldspar
        { rgb: [156, 134, 92], bump: 24, weight: 0.26 },  // iron-ochre patina
        { rgb: [108, 116, 72], bump: 18, weight: 0.16 },  // alpine olive lichen
        { rgb: [72, 70, 66], bump: -38, weight: 0.24 },   // biotite mica / fissure
      ],
    },
  });
}

/** Natural mottled olive-umber Maritime Pine needle carpet & dry bracken forest floor. */
function pineFloorBase() {
  return seamlessSurface({
    seed: 0x9c4e17a5,
    tile: 9,
    low: [78, 75, 45],
    mid: [104, 96, 56],
    high: [126, 114, 66],
    accent: { color: [94, 106, 54], strength: 0.36, threshold: 0.14 },
    streak: 8,
    grain: 26,
    rough: [0.94, 0.99],
    bumpScale: 0.95,
    speckles: {
      count: 3600,
      maxRadius: 2,
      palette: [
        { rgb: [124, 98, 56], bump: 26, weight: 0.32 },  // weathered umber pine needles
        { rgb: [132, 120, 68], bump: 22, weight: 0.28 }, // dry olive-gold bracken
        { rgb: [70, 62, 40], bump: -30, weight: 0.24 },  // damp humus / bark
        { rgb: [106, 106, 80], bump: 18, weight: 0.16 }, // lichen-flecked granite grit
      ],
    },
  });
}

/** Sunlit Iberian mountain grass & dry olive-gold Serra de Fafe heath. */
function mountainMeadowBase() {
  return seamlessSurface({
    seed: 0x2b7e51c9,
    tile: 11,
    low: [88, 104, 50],
    mid: [118, 128, 64],
    high: [150, 138, 76],
    accent: { color: [134, 112, 74], strength: 0.3, threshold: 0.26 },
    streak: 7,
    grain: 22,
    rough: [0.93, 0.99],
    bumpScale: 0.85,
    speckles: {
      count: 3200,
      maxRadius: 2,
      palette: [
        { rgb: [166, 152, 92], bump: 22, weight: 0.34 }, // sun-dried golden straw
        { rgb: [98, 118, 54], bump: 24, weight: 0.34 },  // olive-green tuft
        { rgb: [136, 114, 76], bump: -18, weight: 0.18 },// rocky soil fleck
        { rgb: [72, 86, 42], bump: -24, weight: 0.14 },  // deep heath shade
      ],
    },
  });
}

/** Weathered rustic Iberian pine/oak planking aligned with planks.avif (14 boards per 2 m = 2× photo SPAN). */
function rallyTimberBase() {
  const tile = 2;
  const size = 512;
  let s = 0x7d3a4b91;
  const rand = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
  const tones: [number, number, number][] = [
    [144, 118, 86], [132, 106, 76], [154, 132, 102], [118, 92, 66], [148, 124, 94], [126, 102, 74],
  ];
  const map = drawn(size, size, (ctx) => {
    const boards = 14;
    const bw = size / boards;
    for (let i = 0; i < boards; i++) {
      const [br, bg, bb] = tones[Math.floor(rand() * tones.length)];
      const shift = (rand() - 0.5) * 16;
      ctx.fillStyle = `rgb(${(br + shift) | 0} ${(bg + shift * 0.9) | 0} ${(bb + shift * 0.8) | 0})`;
      ctx.fillRect(i * bw, 0, bw + 0.5, size);
      // Soft lengthwise woodgrain fibers
      for (let g = 0; g < 18; g++) {
        const gx = i * bw + rand() * bw;
        const dark = rand() < 0.55;
        ctx.fillStyle = dark ? 'rgb(62 46 30 / 0.13)' : 'rgb(205 186 154 / 0.10)';
        ctx.fillRect(gx, 0, 0.8 + rand() * 1.8, size);
      }
      // Subtle warm knot or weathered patch
      if (rand() < 0.45) {
        const kx = i * bw + (0.25 + rand() * 0.5) * bw;
        const ky = rand() * size;
        ctx.fillStyle = 'rgb(74 54 36 / 0.28)';
        ctx.beginPath();
        ctx.ellipse(kx, ky, 2.5 + rand() * 3, 6 + rand() * 9, 0, 0, 7);
        ctx.fill();
      }
      // Gentle board joint tint (planks.avif supplies sharp deep crevices)
      ctx.fillStyle = 'rgb(68 52 38 / 0.25)';
      ctx.fillRect(i * bw, 0, 1.5, size);
    }
  }, 8);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1 / tile, 1 / tile);
  map.userData.tile = [tile, tile];
  return new THREE.MeshStandardMaterial({ map, roughness: 0.9 });
}

/** Iron railings with see-through gaps; u and v in metres */
function fence() {
  const map = drawn(256, 256, (ctx) => {
    ctx.fillStyle = IRON;
    ctx.fillRect(0, 10, 256, 14);
    ctx.fillRect(0, 226, 256, 12);
    for (let i = 0; i < 8; i++) ctx.fillRect(i * 32 + 12, 0, 8, 246);
  }, 1);
  map.wrapS = THREE.RepeatWrapping;
  return new THREE.MeshStandardMaterial({ map, transparent: true, alphaTest: 0.03, depthWrite: false, roughness: 0.5, metalness: 0.3, side: THREE.DoubleSide, forceSinglePass: true });
}

function ripples() {
  const size = 256;
  const mask = size - 1;
  const heights = new Float32Array(size * size);
  const k = (2 * Math.PI) / size;
  for (const [a, b, s] of WAVES) {
    const phase = roll() * 6;
    for (let y = 0, idx = 0; y < size; y++) {
      const yb = y * b * k + phase;
      const ak = a * k;
      for (let x = 0; x < size; x++, idx++) heights[idx] += Math.sin(x * ak + yb) * s;
    }
  }
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const yPrev = ((y - 1) & mask) * size;
    const yCurr = y * size;
    const yNext = ((y + 1) & mask) * size;
    for (let x = 0; x < size; x++) {
      const xPrev = (x - 1) & mask;
      const xNext = (x + 1) & mask;
      const nx = heights[yCurr + xPrev] - heights[yCurr + xNext];
      const ny = heights[yPrev + x] - heights[yNext + x];
      const nz = 3.2;
      const inv = 127 / Math.hypot(nx, ny, nz);
      const o = (yCurr + x) * 4;
      data[o] = nx * inv + 128;
      data[o + 1] = ny * inv + 128;
      data[o + 2] = nz * inv + 128;
      data[o + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}
// Whole numbers of waves per tile, so it repeats without a seam
const WAVES = [[3, 1, 1], [-2, 5, 0.8], [7, -3, 0.5], [5, 8, 0.4], [-11, 4, 0.25], [13, 9, 0.2], [-8, -15, 0.18]];

/** Road markings, drawn just in front of the road */
export const PAINT = { color: 0xdcdbd4, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 };

/** Road paint that has been driven over: thin along its edges, chipped, scuffed lengthwise. u runs along it, v across: 0.52 m, of which 0.15 are painted. */
function edgeLine() {
  const map = drawn(1024, 64, (ctx) => {
    const [top, wide] = [22.8, 18.4];
    // The same white all over: what lies beside a line must not darken it from afar
    ctx.fillStyle = 'rgb(226 225 217 / 0.004)';
    ctx.fillRect(0, 0, 1024, 64);
    const fade = ctx.createLinearGradient(0, top, 0, top + wide);
    for (const [at, a] of [[0, 0], [0.12, 0.92], [0.88, 0.92], [1, 0]]) fade.addColorStop(at, `rgb(226 225 217 / ${a})`);
    ctx.fillStyle = fade;
    ctx.fillRect(0, top, 1024, wide);
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 1100; i++) {
      const [x, y, r] = [roll() * 1024, top + roll() * wide, 0.4 + roll() ** 4 * 2];
      ctx.fillStyle = `rgb(0 0 0 / ${0.25 + 0.6 * roll()})`;
      ctx.fillRect(x, y, r * (1 + 5 * roll()), r);
    }
    ctx.globalCompositeOperation = 'source-atop';
    for (let i = 0; i < 90; i++) {
      ctx.fillStyle = `rgb(60 58 56 / ${0.05 + 0.13 * roll()})`;
      ctx.fillRect(roll() * 1024, top + roll() * wide, 60 + roll() * 300, 1 + roll() * 3);
    }
  }, 16);
  map.wrapS = THREE.RepeatWrapping;
  return new THREE.MeshStandardMaterial({ ...PAINT, color: 0xffffff, map, vertexColors: true, transparent: true, depthWrite: false, userData: { retro: 1 } });
}

/** Rubber darkens whatever lies below it, wet or dry, so it needs no light of its own. u runs along the track, v across: 7.2 m. */
function rubber() {
  const map = drawn(1024, 256, (ctx) => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1024, 256);
    const wrapped = (x: number, l: number, draw: (x: number) => void) => { draw(x); if (x + l > 1024) draw(x - 1024); };
    const [middle, metre] = [128, 256 / 7.2];
    // Two tracks of tyres, drawn out by hundreds of cars that never quite follow each other
    const band = ctx.createLinearGradient(0, 0, 0, 256);
    for (let k = 0; k <= 64; k++) {
      const v = ((k / 64) * 256 - middle) / metre;
      const deep = 0.27 * Math.exp(-(((Math.abs(v) - 0.72) / 0.62) ** 2)) + 0.1 * Math.exp(-((v / 1.5) ** 4));
      band.addColorStop(k / 64, `rgb(14 13 15 / ${deep.toFixed(3)})`);
    }
    ctx.fillStyle = band;
    ctx.fillRect(0, 0, 1024, 256);
    for (let i = 0; i < 420; i++) {
      const v = (roll() < 0.5 ? -0.75 : 0.75) + (roll() + roll() - 1) * 1.1, l = 120 + roll() * 500, x = roll() * 1024, w = 0.6 + roll() * 3.4;
      const dark = roll() < 0.72, a = (dark ? 0.09 : 0.05) * roll();
      wrapped(x, l, (at) => {
        const g = ctx.createLinearGradient(at, 0, at + l, 0);
        const c = dark ? '12 12 14' : '255 255 255';
        g.addColorStop(0, `rgb(${c} / 0)`); g.addColorStop(0.3, `rgb(${c} / ${a})`); g.addColorStop(0.7, `rgb(${c} / ${a})`); g.addColorStop(1, `rgb(${c} / 0)`);
        ctx.fillStyle = g;
        ctx.fillRect(at, middle + v * metre, l, w);
      });
    }
    // Marbles: crumbs of rubber swept to both sides, thickest just beside the line
    for (let i = 0; i < 5200; i++) {
      const v = (roll() < 0.5 ? -1 : 1) * (2 + 1.4 * roll() ** 1.6), x = roll() * 1024, r = 0.3 + 0.3 * roll() ** 3;
      ctx.fillStyle = `rgb(16 15 16 / ${0.12 + 0.3 * roll()})`;
      wrapped(x, 4, (at) => { ctx.beginPath(); ctx.ellipse(at, middle + v * metre, r * (1 + roll()), r, roll() * 3, 0, 7); ctx.fill(); });
    }
  }, 16);
  map.wrapS = THREE.RepeatWrapping;
  const mat = new THREE.MeshBasicMaterial({ map, vertexColors: true, fog: false, toneMapped: false, transparent: true, premultipliedAlpha: true, depthWrite: false, blending: THREE.MultiplyBlending, polygonOffset: true, polygonOffsetFactor: -1.5, polygonOffsetUnits: -5 });
  chainOnBeforeCompile(mat, 'rubber', (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying float vRubberAway;').replace('#include <project_vertex>', '#include <project_vertex>\n\tvRubberAway = - mvPosition.z;');
    // It multiplies: white leaves things as they are. Far off there is haze in front of it, which it must not darken.
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vRubberAway;')
      .replace('#include <color_fragment>', 'diffuseColor = vec4( mix( vec3( 1.0 ), diffuseColor.rgb, vColor.a * ( 1.0 - smoothstep( 120.0, 420.0, vRubberAway ) ) ), 1.0 );');
  });
  return mat as unknown as THREE.MeshStandardMaterial;
}

/**
 * @param track whether the tarmac is that of a race track: resurfaced as a whole, never mended or left to crack
 * @param tongue what the names over the shops are written in
 */
export function cityMaterials(track = false, tongue: Tongue = 'fr') {
  const ground = (base: [number, number, number], spread: number, blotch: number, size: number) =>
    new THREE.MeshStandardMaterial({ map: noiseTexture(base, spread, blotch, 1 / size), roughness: 0.95 });
  const scaled = (m: THREE.MeshStandardMaterial, w: number, h = w) => {
    for (const t of [m.map, m.roughnessMap, m.bumpMap]) t?.repeat.set(1 / w, 1 / h);
    if (m.map) m.map.userData.tile = [w, h];
    return m;
  };
  const tinted = (m: THREE.MeshStandardMaterial, color: number) => {
    m.color.set(color);
    return m;
  };
  const cobbles = () => photo(tinted(scaled(setts(), 2.4), 0xb8b4ae), 'setts', { replace: true, ground: true });
  const floor: PhotoOptions = { replace: true, loose: true, ground: true };
  const front = (h: number, front: Front): PhotoOptions => ({ bay: [BAY, h], front, colour: 0.7, relief: 0.7 });
  const { dressed, ...village } = villageMaterials();
  const make = {
    'haussmann-upper': () => photo(upper('haussmann'), 'stone', front(FLOOR, { hole: [0.6, 0.32, 2.57], rail: [0.68, 0.32, 1.17], rings: true, drips: true })),
    'old-upper': () => photo(upper('old'), 'plaster', front(FLOOR, { hole: [0.525, 0.75, 2.55], rail: [0.525, 0.75, 1.2], drips: true, flakes: 0.5 })),
    'civic-upper': () => photo(upper('civic'), 'stone', front(FLOOR, { hole: [0.65, 0.45, 2.55], drips: true })),
    shops: () => photo(shopStreet(), 'stone', front(GROUND_FLOOR, { hole: [1.3, 0.05, 2.9], shops: SHOP_ENDS })),
    'old-ground': () => photo(street('old'), 'stone', front(GROUND_FLOOR, { hole: [0.85, 0, 3.3] })),
    'civic-ground': () => photo(street('civic'), 'stone', front(GROUND_FLOOR, { hole: [1, 0.55, 3.55] })),
    gothic: () => photo(gothic(), 'stone'),
    'west-front': () => photo(westFront(), 'stone'),
    stone: () => photo(scaled(stone(), 4), 'stone', { ground: true }),
    slate: () => photo(scaled(slate(), 2), 'slate', { replace: true }),
    zinc: () => scaled(zinc(), 4),
    tiles: () => photo(scaled(tiles(), 2), 'slate', { replace: true }),
    trimmings: () => trimmings(tongue),
    fence: () => fence(),
    asphalt: () => photo(ground([74, 73, 73], 20, 0.8, 5), 'asphalt', { ...floor, road: !track }),
    sett: cobbles,
    kerb: () => photo(ground([150, 146, 138], 26, 1, 3), 'concrete', floor),
    concrete: () => photo(ground([164, 161, 153], 22, 2.5, 4), 'concrete', { replace: true, loose: true }),
    steel: () => new THREE.MeshStandardMaterial({ color: 0x8d9496, roughness: 0.45, metalness: 0.7, vertexColors: true }),
    walk: () => photo(ground([106, 103, 98], 18, 0.5, 6), 'asphalt', { ...floor, colour: 0.75, relief: 0.6 }),
    plaza: () => photo(scaled(slabs(1.1, 0.7, 150, 8), 4.4, 2.8), 'concrete', { loose: true, ground: true }),
    river: () => enhanceWaterMaterial(new THREE.MeshStandardMaterial({ color: 0x4a4a38, roughness: 0.2, envMapIntensity: 0.7 }), undefined, undefined, { shallowColor: 0x4d4c36, deepColor: 0x2f3629, waveStrength: 0.45, sparkleIntensity: 0.35 }),
    chippings: () => photo(ground([112, 109, 104], 30, 1.4, 5), 'chippings', { ...floor, road: true, colour: 0.7 }),
    flags: () => photo(ground([158, 149, 132], 18, 1.6, 5), 'flags', { replace: true, ground: true, relief: 0.45 }),
    cobble: () => photo(ground([128, 122, 112], 18, 1.4, 5), 'cobble', { replace: true, ground: true, relief: 0.8 }),
    gravel: () => photo(ground([172, 162, 142], 26, 2, 6), 'gravel', floor),
    earth: () => photo(ground([140, 118, 88], 26, 2.5, 7), 'earth', floor),
    dirt: () => photo(dirtRoad(), 'earth', { replace: true, loose: true, ground: true, colour: 1.15, relief: 1.38 }),
    graniteRock: () => photo(graniteRockBase(), 'worn', { loose: true, ground: true, colour: 0.95, relief: 1.35 }),
    pineFloor: () => photo(pineFloorBase(), 'litter', { replace: true, loose: true, ground: true, colour: 0.92, relief: 1.18 }),
    mountainMeadow: () => photo(mountainMeadowBase(), 'meadow', { replace: true, loose: true, ground: true, colour: 0.82, relief: 1.12 }),
    dirtVerge: () => dirtVerge(),
    rallyTimber: () => photo(rallyTimberBase(), 'planks', { colour: 1, relief: 1.25 }),
    verge: () => verge(),
    park: () => photo(ground([196, 180, 146], 26, 2.5, 9), 'sand', floor),
    grass: () => photo(ground([88, 112, 54], 40, 3, 12), 'grass', floor),
    lower: cobbles,
    backdrop: () => ground([120, 118, 113], 20, 1, 9),
    base: () => new THREE.MeshStandardMaterial({ color: 0x6b6862, roughness: 1 }),
    water: () => enhanceWaterMaterial(new THREE.MeshStandardMaterial({ color: 0x3f4a37, roughness: 0.12, metalness: 0, normalMap: ripples(), normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.6 })),
    pole: () => photo(ground([128, 112, 92], 26, 1.5, 1), 'planks', { replace: true }),
    paint: () => Object.assign(new THREE.MeshStandardMaterial(PAINT), { userData: { retro: 1 } }),
    edgeLine,
    rubber,
    hedge: () => photo(ground([70, 92, 48], 60, 2, 3), 'grass', { replace: true, loose: true, relief: 1.6 }),
    ...village,
  };
  const made: Record<string, THREE.MeshStandardMaterial> = {};
  /** Drawn when first asked for: no map needs them all */
  const draw = (name: string) => {
    // The same drawing every time, whatever was drawn before it
    seedPaint(name.split(':')[0]);
    return yielding(name, name.includes(':') ? dressed(name) : make[name as keyof typeof make]());
  };
  const get = ((name: string) => (made[name] ??= draw(name))) as ((name: keyof typeof make | `${keyof typeof make}:${Finish}`) => THREE.MeshStandardMaterial) & { dispose(): void };
  get.dispose = () => {
    const textures = new Set<THREE.Texture>();
    for (const mat of Object.values(made)) {
      if (!mat) continue;
      if (mat.map) textures.add(mat.map);
      if (mat.roughnessMap) textures.add(mat.roughnessMap);
      if (mat.bumpMap) textures.add(mat.bumpMap);
      if (mat.normalMap) textures.add(mat.normalMap);
      mat.dispose();
    }
    for (const t of textures) t.dispose();
  };
  return get;
}
/** Ground that tyres leave ruts in: bare, or with something growing on it */
const SOFT: Record<string, 'bare' | 'grown'> = {
  dirt: 'bare', earth: 'bare', gravel: 'bare', park: 'bare',
  grass: 'grown', field: 'grown', verge: 'grown', dirtVerge: 'grown', mountainMeadow: 'grown', pineFloor: 'grown',
};
function yielding(name: string, mat: THREE.MeshStandardMaterial) {
  if (SOFT[name]) mat.userData.soft = SOFT[name];
  return mat;
}
export type Materials = ReturnType<typeof cityMaterials>;
export type CityMaterial = Parameters<Materials>[0];
