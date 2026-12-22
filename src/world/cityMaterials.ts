import * as THREE from 'three';
import { drawn } from '../render/texture';
import { noiseTexture } from './kit';

/** Everything here is drawn at start-up; no image files are used. */
export const BAY = 2.6;
export const FLOOR = 3.15;
export const GROUND_FLOOR = 4.2;
/** Bays (and floors) drawn on each facade texture, so neighbours differ */
export const VARIANTS = 4;
export const LANCET = { width: 4, height: 9 };

const pick = <T>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)];

/** Paints colour, roughness and relief together. Units are metres, y upwards. */
class Painter {
  private readonly layers: CanvasRenderingContext2D[];
  constructor(readonly width: number, readonly height: number, readonly scale = 100) {
    this.layers = [0, 1, 2].map(() => {
      const c = document.createElement('canvas');
      // Powers of two keep the mipmaps clean
      c.width = THREE.MathUtils.ceilPowerOfTwo(width * scale * 0.75);
      c.height = THREE.MathUtils.ceilPowerOfTwo(height * scale * 0.75);
      const ctx = c.getContext('2d')!;
      ctx.setTransform(c.width / width, 0, 0, -c.height / height, 0, c.height);
      return ctx;
    });
  }

  /** @param rough 0..1, @param relief 0 = deep, 1 = proud */
  shape(color: string, rough: number, relief: number, path: (ctx: CanvasRenderingContext2D) => void) {
    const grey = (v: number) => `rgb(${v * 255} ${v * 255} ${v * 255})`;
    this.layers.forEach((ctx, i) => {
      ctx.fillStyle = [color, grey(rough), grey(relief)][i];
      ctx.beginPath();
      path(ctx);
      ctx.fill();
    });
  }

  rect(x: number, y: number, w: number, h: number, color: string, rough = 0.9, relief = 0.7) {
    this.shape(color, rough, relief, (c) => c.rect(x, y, w, h));
  }

  /** Rectangle with a round (rise = w / 2), segmental or pointed top */
  arch(x: number, y: number, w: number, h: number, rise: number, color: string, rough = 0.9, relief = 0.7, pointed = false) {
    this.shape(color, rough, relief, (c) => {
      c.moveTo(x, y);
      c.lineTo(x + w, y);
      c.lineTo(x + w, y + h - rise);
      if (pointed) {
        c.quadraticCurveTo(x + w, y + h - rise * 0.35, x + w / 2, y + h);
        c.quadraticCurveTo(x, y + h - rise * 0.35, x, y + h - rise);
      } else {
        c.ellipse(x + w / 2, y + h - rise, w / 2, rise, 0, 0, Math.PI);
      }
    });
  }

  grain(amount: number) {
    const ctx = this.layers[0];
    const image = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
    for (let i = 0; i < image.data.length; i += 4) {
      const n = (Math.random() - 0.5) * amount;
      for (let c = 0; c < 3; c++) image.data[i + c] += n;
    }
    ctx.putImageData(image, 0, 0);
  }

  material(options: THREE.MeshStandardMaterialParameters = {}, bump = 3) {
    const [map, roughnessMap, bumpMap] = this.layers.map((ctx, i) => {
      const t = new THREE.CanvasTexture(ctx.canvas);
      if (i === 0) t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 8;
      return t;
    });
    return new THREE.MeshStandardMaterial({ map, roughnessMap, bumpMap, bumpScale: bump, vertexColors: true, ...options });
  }
}

const STONE = '#efe7d6';
const JOINT = '#d3c9b4';
const GLASS = ['#2c363d', '#36424a', '#252d33', '#414e55'];
const IRON = '#1d2022';

/** Courses of cut stone */
function ashlar(p: Painter, course: number, block: number, joint = JOINT) {
  p.rect(0, 0, p.width, p.height, STONE, 0.92, 0.7);
  for (let y = 0, k = 0; y < p.height; y += course, k++) {
    for (let x = (k % 2) * block * 0.5; x < p.width; x += block) {
      const v = 226 + Math.random() * 16;
      p.rect(x, y, block, course, `rgb(${v + 6} ${v - 2} ${v - 20})`, 0.92, 0.7);
      p.rect(x, y, 0.015, course, joint, 0.95, 0.6);
    }
    p.rect(0, y, p.width, 0.018, joint, 0.95, 0.58);
  }
}

function sash(p: Painter, x: number, y: number, w: number, h: number, panes: number, frame = '#e9e8e3') {
  p.rect(x, y, w, h, frame, 0.6, 0.35);
  const gap = 0.05;
  const leaf = (w - gap * 3) / 2;
  const glass = pick(GLASS);
  const curtain = Math.random();
  for (const side of [0, 1]) {
    const lx = x + gap + side * (leaf + gap);
    p.rect(lx, y + gap, leaf, h - gap * 2, glass, 0.08, 0.2);
    if (curtain < 0.45) p.rect(side ? lx + leaf * 0.35 : lx, y + gap, leaf * 0.65, h - gap * 2, '#a9a99f', 0.3, 0.2);
    for (let k = 1; k < panes; k++) p.rect(lx, y + (h * k) / panes, leaf, 0.035, frame, 0.6, 0.35);
  }
}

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

function leaves() {
  const map = drawn(256, 256, (ctx) => {
    for (let i = 0; i < 230; i++) {
      const a = Math.random() * 7;
      const r = Math.sqrt(Math.random()) * 108;
      const v = Math.random();
      ctx.fillStyle = `rgb(${72 + v * 58} ${104 + v * 58} ${38 + v * 30})`;
      ctx.beginPath();
      ctx.ellipse(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 13, 7, Math.random() * 3.2, 0, 7);
      ctx.fill();
    }
  }, 1);
  return new THREE.MeshStandardMaterial({ map, alphaTest: 0.5, roughness: 0.9 });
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
  const heights = new Float32Array(size * size);
  for (const [a, b, s] of WAVES) {
    const phase = Math.random() * 6;
    for (let i = 0; i < heights.length; i++) heights[i] += Math.sin((((i % size) * a + Math.floor(i / size) * b) * 2 * Math.PI) / size + phase) * s;
  }
  const height = (x: number, y: number) => heights[((y + size) % size) * size + ((x + size) % size)];
  const n = new THREE.Vector3();
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      n.set(height(x - 1, y) - height(x + 1, y), height(x, y - 1) - height(x, y + 1), 3.2).normalize();
      data.set([n.x * 127 + 128, n.y * 127 + 128, n.z * 127 + 128, 255], (y * size + x) * 4);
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

export function cityMaterials() {
  const ground = (base: [number, number, number], spread: number, blotch: number, size: number) =>
    new THREE.MeshStandardMaterial({ map: noiseTexture(base, spread, blotch, 1 / size), roughness: 0.95 });
  const scaled = (m: THREE.MeshStandardMaterial, w: number, h = w) => {
    for (const t of [m.map, m.roughnessMap, m.bumpMap]) t?.repeat.set(1 / w, 1 / h);
    return m;
  };
  const tinted = (m: THREE.MeshStandardMaterial, color: number) => {
    m.color.set(color);
    return m;
  };
  const cobbles = tinted(scaled(setts(), 2.4), 0xb8b4ae);
  return {
    'haussmann-upper': upper('haussmann'),
    'old-upper': upper('old'),
    'civic-upper': upper('civic'),
    shops: street('shops'),
    'old-ground': street('old'),
    'civic-ground': street('civic'),
    gothic: gothic(),
    'west-front': westFront(),
    stone: scaled(stone(), 4),
    slate: scaled(slate(), 2),
    zinc: scaled(zinc(), 4),
    tiles: scaled(tiles(), 2),
    rail: rail(false),
    fence: rail(true),
    asphalt: ground([74, 73, 73], 20, 0.8, 5),
    sett: cobbles,
    kerb: ground([150, 146, 138], 26, 1, 3),
    walk: ground([106, 103, 98], 18, 0.5, 6),
    plaza: scaled(slabs(1.1, 0.7, 150, 8), 4.4, 2.8),
    park: ground([196, 180, 146], 26, 2.5, 9),
    grass: ground([88, 112, 54], 40, 3, 12),
    lower: cobbles,
    backdrop: ground([120, 118, 113], 20, 1, 9),
    base: new THREE.MeshStandardMaterial({ color: 0x6b6862, roughness: 1 }),
    leaves: leaves(),
    water: new THREE.MeshStandardMaterial({ color: 0x3f4a37, roughness: 0.12, metalness: 0, normalMap: ripples(), normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.6 }),
  };
}
export type CityMaterial = keyof ReturnType<typeof cityMaterials>;
