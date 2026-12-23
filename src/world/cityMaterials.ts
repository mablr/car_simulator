import * as THREE from 'three';
import { photo, type PhotoOptions } from '../render/photo';
import { enhanceWaterMaterial, translucent } from '../render/shaders';
import { drawn } from '../render/texture';
import type { Finish } from './cityGround';
import { noiseTexture } from './kit';
import { ashlar, GLASS, IRON, Painter, pick, sash } from './painter';
import { villageMaterials } from './villageMaterials';

/** Everything here is drawn at start-up. Photographed grain and relief are laid over it later, see render/photo. */
export const BAY = 2.6;
export const FLOOR = 3.15;
export const GROUND_FLOOR = 4.2;
/** Bays (and floors) drawn on each facade texture, so neighbours differ */
export const VARIANTS = 4;
export const LANCET = { width: 4, height: 9 };

function railing(p: Painter, x: number, y: number, w: number, h: number) {
  p.rect(x, y + h - 0.05, w, 0.05, IRON, 0.5, 1);
  p.rect(x, y + 0.03, w, 0.04, IRON, 0.5, 1);
  for (let u = 0.03; u < w; u += 0.11) p.rect(x + u, y, 0.03, h, IRON, 0.5, 1);
  for (let u = 0.03; u < w - 0.1; u += 0.22) p.shape(IRON, 0.5, 1, (c) => c.arc(x + u + 0.11, y + h * 0.5, 0.075, 0, 7));
}

function upper(style: 'haussmann' | 'old' | 'civic') {
  const p = new Painter(BAY * VARIANTS, FLOOR * VARIANTS);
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
        railing(p, cx - 0.68, y + 0.32, 1.36, 0.85);
        p.rect(0 + i * BAY, y, BAY, 0.1, '#faf4e6', 0.9, 0.95);
      } else if (style === 'old') {
        const w = 1.05;
        const shut = Math.random() < 0.14;
        p.rect(cx - w / 2 - 0.1, y + 0.7, w + 0.2, 1.95, '#f4efe3', 0.92, 0.85);
        sash(p, cx - w / 2, y + 0.75, w, 1.8, 3);
        railing(p, cx - w / 2, y + 0.75, w, 0.45);
        const paint = pick(['#e6e5df', '#d9dad6', '#cfd2cf', '#e6e5df']);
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
  return p.material();
}

function street(style: 'shops' | 'old' | 'civic') {
  const p = new Painter(BAY * VARIANTS, GROUND_FLOOR);
  ashlar(p, GROUND_FLOOR / 10, 1.1, '#bfb49d');
  const paints = ['#1f2c3a', '#5b1e22', '#22372c', '#1b1c1e', '#6b4a2a', '#2f5560', '#e4dfd2'];
  for (let i = 0; i < VARIANTS; i++) {
    const x = i * BAY;
    const cx = x + BAY / 2;
    if (style === 'shops') {
      const paint = paints[(i * 3 + 1) % paints.length];
      p.rect(x + 0.12, 0, BAY - 0.24, 3.55, paint, 0.45, 0.95);
      p.rect(x + 0.12, 2.95, BAY - 0.24, 0.6, paint, 0.45, 1);
      p.rect(x + 0.4, 3.18, BAY - 1.0 - Math.random() * 0.5, 0.14, paint === '#e4dfd2' ? '#6b1f1f' : '#d9c896', 0.5, 1);
      const door = i === 2;
      p.rect(x + 0.32, door ? 0.05 : 0.65, BAY - 0.64, door ? 2.75 : 2.15, pick(GLASS), 0.06, 0.3);
      for (const u of door ? [0.9, 1.7] : [0.95, 1.6]) p.rect(x + u, 0.3, 0.05, 2.5, paint, 0.45, 0.8);
      if (!door) for (let k = 0; k < 6; k++) p.rect(x + 0.4 + k * 0.3, 0.68, 0.16, 0.3 + Math.random() * 0.7, pick(['#8a7a5c', '#a05a42', '#c9c2ae', '#59685a']), 0.3, 0.3);
      p.rect(x + 0.12, 3.55, BAY - 0.24, 0.1, '#f4eddc', 0.9, 1);
    } else if (style === 'old') {
      if (i === 1) {
        p.arch(cx - 0.85, 0, 1.7, 3.3, 0.45, '#f5eedd', 0.9, 0.9);
        p.arch(cx - 0.68, 0, 1.36, 3.1, 0.4, pick(['#24392f', '#2b2420', '#5a2023']), 0.4, 0.35);
        p.rect(cx - 0.02, 0, 0.04, 2.9, '#0f1312', 0.6, 0.1);
        for (const u of [-0.52, 0.16]) for (const v of [0.35, 1.55]) p.rect(cx + u, v, 0.36, 0.9, 'rgb(255 255 255 / 0.08)', 0.4, 0.55);
      } else {
        p.rect(cx - 0.72, 0.95, 1.44, 2.1, '#f5eedd', 0.9, 0.9);
        sash(p, cx - 0.58, 1.05, 1.16, 1.9, 3);
        for (let u = -0.5; u < 0.55; u += 0.14) p.rect(cx + u, 1.05, 0.03, 1.9, IRON, 0.5, 1);
      }
    } else {
      p.arch(cx - 1.0, 0.5, 2.0, 3.3, 1.0, '#f8f1e1', 0.9, 1);
      p.arch(cx - 0.78, 0.55, 1.56, 3.0, 0.78, '#e7e6df', 0.6, 0.35);
      for (const u of [-0.7, 0.05]) p.rect(cx + u, 0.6, 0.65, 1.95, pick(GLASS), 0.08, 0.2);
      p.arch(cx - 0.68, 2.65, 1.36, 0.78, 0.68, pick(GLASS), 0.08, 0.2);
      p.rect(cx - 0.03, 2.65, 0.06, 0.75, '#e7e6df', 0.6, 0.35);
    }
  }
  p.rect(0, 0, p.width, style === 'shops' ? 0.12 : 0.45, '#b9b2a2', 0.95, 0.95);
  p.rect(0, GROUND_FLOOR - 0.22, p.width, 0.22, '#fbf5e8', 0.9, 1);
  p.rect(0, GROUND_FLOOR - 0.27, p.width, 0.05, '#aaa18d', 0.9, 0.5);
  p.grain(14);
  return p.material();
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
      const v = 92 + Math.random() * 26;
      p.rect(i * 0.25 - (k % 2) * 0.125, k * 0.125 + 0.012, 0.24, 0.113, `rgb(${v} ${v + 6} ${v + 14})`, 0.42 + Math.random() * 0.2, 0.7);
    }
  }
  return p.material({}, 2);
}

function zinc() {
  const p = new Painter(4, 4, 128);
  p.rect(0, 0, 4, 4, '#a3abb1', 0.45, 0.5);
  for (let i = 0; i < 7; i++) {
    const v = 158 + Math.random() * 16;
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
      const v = Math.random();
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
    let x = -Math.random() * 0.1;
    const first = x;
    while (x < 2.4) {
      const w = 0.13 + Math.random() * 0.07;
      const v = 98 + Math.random() * 42;
      const y = k * 0.15 + 0.012;
      const block = (at: number) => p.shape(`rgb(${v + 5} ${v} ${v - 7})`, 0.75, 0.6 + Math.random() * 0.25, (c) => c.roundRect(at, y, w - 0.018, 0.128, 0.03));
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
      const v = tone + Math.random() * 14;
      p.rect((i + (k % 2) * 0.5) * w + 0.006, k * h + 0.006, w - 0.012, h - 0.012, `rgb(${v + warm} ${v} ${v - warm * 1.4})`, 0.88, 0.7);
    }
  }
  p.grain(22);
  return p.material({ vertexColors: false }, 1);
}

/** A clump of twigs. Leaves further back are darker, which gives the crown its depth. */
function leaves() {
  const map = drawn(512, 512, (ctx) => {
    const twigs = Array.from({ length: 62 }, () => {
      const a = Math.random() * 6.3;
      const r = Math.sqrt(Math.random()) * 185;
      return [256 + Math.cos(a) * r, 256 + Math.sin(a) * r, Math.random() * 6.3];
    });
    for (let layer = 0; layer < 3; layer++) {
      for (const [x, y, lean] of twigs) {
        for (let k = 0; k < 11; k++) {
          const a = lean + layer * 2.1 + (Math.random() - 0.5) * 2.6;
          const out = 7 + k * 4;
          const v = 0.42 + layer * 0.24 + Math.random() * 0.22;
          ctx.save();
          ctx.translate(x + Math.cos(a) * out, y + Math.sin(a) * out);
          ctx.rotate(a + (Math.random() - 0.5) * 1.6);
          ctx.scale(0.55 + Math.random() * 0.2, 0.45 + Math.random() * 0.25);
          ctx.fillStyle = `rgb(${96 * v + Math.random() * 14} ${128 * v + 6} ${46 * v})`;
          ctx.beginPath();
          ctx.moveTo(-15, 0);
          ctx.quadraticCurveTo(-3, -11, 17, 0);
          ctx.quadraticCurveTo(-3, 11, -15, 0);
          ctx.fill();
          ctx.strokeStyle = `rgb(${150 * v} ${172 * v} ${84 * v} / 0.7)`;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(-15, 0);
          ctx.lineTo(14, 0);
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  }, 4);
  return translucent(new THREE.MeshStandardMaterial({ map, alphaTest: 0.42, roughness: 0.78 }));
}

/** The ragged edge of a road without a kerb: tufts and grit, denser away from the tarmac. u runs along it, v towards the road. */
function verge() {
  const map = drawn(1024, 128, (ctx) => {
    ctx.lineCap = 'round';
    const wrapped = (x: number, draw: (x: number) => void) => { draw(x); if (x < 40) draw(x + 1024); if (x > 984) draw(x - 1024); };
    // How far the grass reaches, never the same for long
    const reach = (x: number) => 0.42 + 0.16 * Math.sin((x / 1024) * 2 * Math.PI * 3) + 0.13 * Math.sin((x / 1024) * 2 * Math.PI * 7 + 1) + 0.08 * Math.sin((x / 1024) * 2 * Math.PI * 17 + 2);
    for (let i = 0; i < 2600; i++) {
      const [x, t] = [Math.random() * 1024, Math.random()];
      const v = 120 + Math.random() * 90;
      ctx.fillStyle = `rgb(${v} ${v * 0.93} ${v * 0.8} / ${0.75 * (1 - t)})`;
      wrapped(x, (at) => { ctx.beginPath(); ctx.arc(at, 128 - t * (reach(x) + 0.3) * 128, 0.6 + Math.random() * 1.6, 0, 7); ctx.fill(); });
    }
    for (let i = 0; i < 9000; i++) {
      const x = Math.random() * 1024;
      const y = 128 - Math.random() ** 1.3 * reach(x) * 118;
      const v = 150 + Math.random() * 100;
      const [lean, tall] = [(Math.random() - 0.5) * 12, 4 + Math.random() * 11];
      ctx.strokeStyle = `rgb(${v} ${v} ${v * 0.93})`;
      ctx.lineWidth = 0.8 + Math.random() * 1.3;
      wrapped(x, (at) => { ctx.beginPath(); ctx.moveTo(at, y); ctx.lineTo(at + lean, y - tall); ctx.stroke(); });
    }
  }, 8);
  map.wrapS = THREE.RepeatWrapping;
  map.userData.tile = [4, 0.67];
  return new THREE.MeshStandardMaterial({ map, transparent: true, depthWrite: false, roughness: 1, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
}

/** Balcony railing with see-through gaps; u and v in metres */
function rail(spikes: boolean) {
  const map = drawn(256, 256, (ctx) => {
    ctx.fillStyle = ctx.strokeStyle = IRON;
    ctx.fillRect(0, 10, 256, 14);
    ctx.fillRect(0, 226, 256, 12);
    for (let i = 0; i < 8; i++) ctx.fillRect(i * 32 + 12, spikes ? 0 : 10, 8, 246);
    if (spikes) return;
    ctx.lineWidth = 6;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(i * 64 + 32, 120, 24, 0, 7);
      ctx.stroke();
    }
  }, 1);
  map.wrapS = THREE.RepeatWrapping;
  return new THREE.MeshStandardMaterial({ map, transparent: true, alphaTest: 0.03, depthWrite: false, roughness: 0.5, metalness: 0.3, side: THREE.DoubleSide });
}

function ripples() {
  const size = 256;
  const mask = size - 1;
  const heights = new Float32Array(size * size);
  const k = (2 * Math.PI) / size;
  for (const [a, b, s] of WAVES) {
    const phase = Math.random() * 6;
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

export function cityMaterials() {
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
  const front = (h: number): PhotoOptions => ({ bay: [BAY, h], colour: 0.7, relief: 0.7 });
  const { dressed, ...village } = villageMaterials();
  const make = {
    'haussmann-upper': () => photo(upper('haussmann'), 'stone', front(FLOOR)),
    'old-upper': () => photo(upper('old'), 'plaster', front(FLOOR)),
    'civic-upper': () => photo(upper('civic'), 'stone', front(FLOOR)),
    shops: () => photo(street('shops'), 'stone', front(GROUND_FLOOR)),
    'old-ground': () => photo(street('old'), 'stone', front(GROUND_FLOOR)),
    'civic-ground': () => photo(street('civic'), 'stone', front(GROUND_FLOOR)),
    gothic: () => photo(gothic(), 'stone'),
    'west-front': () => photo(westFront(), 'stone'),
    stone: () => photo(scaled(stone(), 4), 'stone', { ground: true }),
    slate: () => photo(scaled(slate(), 2), 'slate', { replace: true }),
    zinc: () => scaled(zinc(), 4),
    tiles: () => photo(scaled(tiles(), 2), 'slate', { replace: true }),
    rail: () => rail(false),
    fence: () => rail(true),
    asphalt: () => photo(ground([74, 73, 73], 20, 0.8, 5), 'asphalt', { ...floor, road: true }),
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
    verge: () => verge(),
    park: () => photo(ground([196, 180, 146], 26, 2.5, 9), 'sand', floor),
    grass: () => photo(ground([88, 112, 54], 40, 3, 12), 'grass', floor),
    lower: cobbles,
    backdrop: () => ground([120, 118, 113], 20, 1, 9),
    base: () => new THREE.MeshStandardMaterial({ color: 0x6b6862, roughness: 1 }),
    leaves: () => leaves(),
    water: () => enhanceWaterMaterial(new THREE.MeshStandardMaterial({ color: 0x3f4a37, roughness: 0.12, metalness: 0, normalMap: ripples(), normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.6 })),
    bark: () => photo(ground([112, 99, 82], 30, 2, 1.4), 'bark', { replace: true, relief: 1.4 }),
    pole: () => photo(ground([128, 112, 92], 26, 1.5, 1), 'planks', { replace: true }),
    paint: () => new THREE.MeshStandardMaterial(PAINT),
    hedge: () => photo(ground([70, 92, 48], 60, 2, 3), 'grass', { replace: true, loose: true, relief: 1.6 }),
    ...village,
  };
  const made: Record<string, THREE.MeshStandardMaterial> = {};
  /** Drawn when first asked for: no map needs them all */
  const get = ((name: string) => (made[name] ??= name.includes(':') ? dressed(name) : make[name as keyof typeof make]())) as ((name: keyof typeof make | `${keyof typeof make}:${Finish}`) => THREE.MeshStandardMaterial) & { dispose(): void };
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
export type Materials = ReturnType<typeof cityMaterials>;
export type CityMaterial = Parameters<Materials>[0];
