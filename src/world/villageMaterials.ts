import * as THREE from 'three';
import { enhanceRoadMaterial, enhanceRoofDeckMaterial, enhanceTerrainMaterial, enhanceWaterMaterial } from '../render/shaders';
import { noiseTexture } from './kit';
import { IRON, Painter } from './painter';

/** Village fronts: nocturnal architectural stonework & concrete with photorealistic warm tungsten/office windows. */
export const V = { bay: 2.7, floor: 2.8, ground: 3, attic: 1.5, variants: 4, church: { width: 5, height: 10 }, hall: { bay: 2.9, floor: 4 } };

const FRAME = '#495264';
const LEDGE = '#5b6578';
const SHADOW_LINE = '#212734';
const { bay: B, floor: F, ground: G, variants: N } = V;

/** Fast deterministic PRNG so Night City textures are balanced and repeatable on every load. */
export function makeRng(seed: number): () => number {
  let s = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => ((s = (s * 48271) % 2147483647) - 1) / 2147483646;
}

export function pickRng<T>(list: readonly T[], rng: () => number): T {
  return list[Math.floor(rng() * list.length)];
}

export const CYBER_GLASS = ['#0f1622', '#131d2d', '#0c131f', '#162133'] as const;

export const CYBER_SIGN_COLORS = ['#f4c87a', '#f4ecd8', '#e6b36e', '#b8d0e2', '#d99e56', '#dce8f2'] as const;

/** Natural photographic interior color-temperature palettes (zero disco/rainbow neon). */
const WARM_TUNGSTEN = ['#f7cf92', '#ffdca8', '#e6b36e', '#ffdfb5', '#d49a55'] as const;
const WARM_DIM_LAMPS = ['#b88446', '#9c7344', '#785834'] as const;
const NEUTRAL_WHITE = ['#f4ecd8', '#ece6d8', '#e8edf2', '#d5e1ee'] as const;
const SUBTLE_COOL_TV = ['#aac6e0', '#9ab8d6'] as const;
const STOREFRONT_WARM = ['#ffdfa8', '#f7ca88', '#ffdba3', '#f2e7d0', '#dce8f2'] as const;

export function pickWindowColor(rng: () => number, kind: 'residential' | 'corporate' | 'market' = 'residential'): string {
  const r = rng();
  if (kind === 'corporate') {
    // Hotels & offices: ~56% warm suite tungsten, ~36% clean neutral/office white, ~8% muted pale cool monitor glow
    if (r < 0.44) return pickRng(WARM_TUNGSTEN, rng);
    if (r < 0.56) return pickRng(WARM_DIM_LAMPS, rng);
    if (r < 0.92) return pickRng(NEUTRAL_WHITE, rng);
    return pickRng(SUBTLE_COOL_TV, rng);
  }
  if (kind === 'market') {
    // Warm inviting retail interiors (cream/amber/boutique white)
    if (r < 0.72) return pickRng(STOREFRONT_WARM.slice(0, 4), rng);
    return pickRng(['#f4ecd8', '#e8edf2', '#dce8f2'] as const, rng);
  }
  // Residential: ~65% warm tungsten (incandescent gold-cream + dimmer cozy lamps), ~28% soft neutral/office white, ~7% muted pale cool-blue TV glow
  if (r < 0.48) return pickRng(WARM_TUNGSTEN, rng);
  if (r < 0.65) return pickRng(WARM_DIM_LAMPS, rng);
  if (r < 0.93) return pickRng(NEUTRAL_WHITE, rng);
  return pickRng(SUBTLE_COOL_TV, rng);
}

/** Organic dim / medium / warm-bright interior intensity multiplier for realistic facade depth. */
export function pickWindowIntensity(rng: () => number): number {
  const r = rng();
  if (r < 0.28) return 0.44 + rng() * 0.16; // dim bedside/table lamp
  if (r < 0.74) return 0.66 + rng() * 0.18; // lived-in medium room
  return 0.86 + rng() * 0.14; // bright evening room
}

/** Companion emissive canvas sharing the exact world-metre (y-up) coordinate space of `Painter`. */
export class EmissivePainter {
  readonly ctx: CanvasRenderingContext2D;
  constructor(readonly width: number, readonly height: number, scale = 52, maxDim = 512) {
    const c = document.createElement('canvas');
    c.width = Math.min(maxDim, THREE.MathUtils.ceilPowerOfTwo(Math.max(64, width * scale)));
    c.height = Math.min(maxDim, THREE.MathUtils.ceilPowerOfTwo(Math.max(64, height * scale)));
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.setTransform(c.width / width, 0, 0, -c.height / height, 0, c.height);
    this.ctx = ctx;
  }

  rect(x: number, y: number, w: number, h: number, color: string, alpha = 1) {
    const c = this.ctx;
    if (alpha < 1) c.globalAlpha = alpha;
    c.fillStyle = color;
    c.fillRect(x, y, w, h);
    if (alpha < 1) c.globalAlpha = 1;
  }

  gradRect(x: number, y: number, w: number, h: number, bottomColor: string, topColor: string, alpha = 1) {
    const c = this.ctx;
    const g = c.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, bottomColor);
    g.addColorStop(1, topColor);
    if (alpha < 1) c.globalAlpha = alpha;
    c.fillStyle = g;
    c.fillRect(x, y, w, h);
    if (alpha < 1) c.globalAlpha = 1;
  }

  shape(color: string, path: (ctx: CanvasRenderingContext2D) => void, alpha = 1) {
    const c = this.ctx;
    if (alpha < 1) c.globalAlpha = alpha;
    c.fillStyle = color;
    c.beginPath();
    path(c);
    c.fill();
    if (alpha < 1) c.globalAlpha = 1;
  }

  arch(x: number, y: number, w: number, h: number, rise: number, color: string, pointed = false, alpha = 1) {
    this.shape(color, (c) => {
      c.moveTo(x, y);
      c.lineTo(x + w, y);
      c.lineTo(x + w, y + h - rise);
      if (pointed) {
        c.quadraticCurveTo(x + w, y + h - rise * 0.35, x + w / 2, y + h);
        c.quadraticCurveTo(x, y + h - rise * 0.35, x, y + h - rise);
      } else {
        c.ellipse(x + w / 2, y + h - rise, w / 2, rise, 0, 0, Math.PI);
      }
    }, alpha);
  }

  /** Draws a lived-in photorealistic apartment/office window with lamp falloff, curtains, blinds & mullions. */
  glowWindow(x: number, y: number, w: number, h: number, color: string, panes: number, rng: () => number, intensity = 1) {
    // Soft warm spill onto the window reveal/sill so illuminated glass sits naturally inside masonry
    this.rect(x - 0.04, y - 0.04, w + 0.08, h + 0.08, color, 0.11 * intensity);
    // Interior lighting gradient: warm dark umber shadow -> ceiling pendant or lower table-lamp glow
    const topLit = rng() < 0.68;
    const dim = '#1b1510';
    this.gradRect(x, y, w, h, topLit ? dim : color, topLit ? color : dim, 0.88 * intensity);
    if (topLit) {
      // Soft ceiling fixture falloff in upper half + subtle ceiling bounce
      this.gradRect(x, y + h * 0.36, w, h * 0.62, dim, color, 0.44 * intensity);
      this.rect(x + w * 0.18, y + h * 0.85, w * 0.64, h * 0.09, '#fff7e6', 0.18 * intensity);
    } else {
      // Cozy lower table/floor lamp pool offset slightly to one side of the room
      const lampLeft = rng() < 0.5;
      const lx = lampLeft ? x + w * 0.04 : x + w * 0.38;
      this.gradRect(lx, y + h * 0.04, w * 0.58, h * 0.54, color, dim, 0.42 * intensity);
    }
    // Gentle room-corner shadow on one side for genuine 3D interior depth
    const darkLeft = rng() < 0.5;
    this.rect(darkLeft ? x : x + w * 0.68, y, w * 0.32, h, '#000000', 0.18 + rng() * 0.12);
    // Natural curtains / semi-translucent drapes framing the room (~54% of lit windows)
    if (rng() < 0.54) {
      if (rng() < 0.52) {
        const cw = w * (0.14 + rng() * 0.10);
        const drapeAlpha = 0.44 + rng() * 0.18;
        this.rect(x, y, cw, h, '#000000', drapeAlpha);
        this.rect(x + w - cw, y, cw, h, '#000000', drapeAlpha);
      } else {
        const sw = w * (0.20 + rng() * 0.22);
        const sx = rng() < 0.5 ? x : x + w - sw;
        this.rect(sx, y, sw, h, '#000000', 0.48 + rng() * 0.18);
      }
    }
    // Subtle upper venetian blinds / pulled roller shade (~36% of lit windows)
    if (rng() < 0.36) {
      const drop = h * (0.22 + rng() * 0.30);
      this.rect(x, y + h - drop, w, drop, '#000000', 0.22);
      for (let by = y + h - drop; by < y + h - 0.025; by += 0.075) {
        this.rect(x, by, w, 0.026, '#000000', 0.48);
      }
    }
    // Subtle lower interior silhouette (sofa/desk/plant) for inhabited realism
    if (rng() < 0.34) {
      const fw = w * (0.22 + rng() * 0.26);
      const fx = x + rng() * (w - fw);
      this.rect(fx, y, fw, h * (0.16 + rng() * 0.18), '#000000', 0.42);
    }
    // Crisp dark structural mullions & central transom bar
    this.rect(x + w * 0.5 - 0.025, y, 0.05, h, '#000000', 0.86);
    for (let k = 1; k < panes; k++) {
      this.rect(x, y + (h * k) / panes - 0.018, w, 0.036, '#000000', 0.82);
    }
  }

  texture() {
    const t = new THREE.CanvasTexture(this.ctx.canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    return t;
  }
}

/** Sleek dark brutalist neo-concrete architectural panelling with subtle rain streaks & expansion joints. */
export function cyberConcrete(p: Painter, course: number, block: number, baseL = 74, rng = makeRng(17)) {
  const joint = `rgb(${Math.max(20, baseL - 28)} ${Math.max(24, baseL - 24)} ${Math.max(32, baseL - 16)})`;
  const hi = `rgb(${baseL + 16} ${baseL + 20} ${baseL + 30})`;
  p.rect(0, 0, p.width, p.height, `rgb(${baseL} ${baseL + 5} ${baseL + 15})`, 0.72, 0.7);
  for (let y = 0, k = 0; y < p.height; y += course, k++) {
    for (let x = (k % 2) * block * 0.5; x < p.width; x += block) {
      const v = baseL - 6 + rng() * 14;
      p.rect(x, y, block, course, `rgb(${v} ${v + 5} ${v + 15})`, 0.68 + rng() * 0.14, 0.68 + rng() * 0.08);
      p.rect(x, y, 0.016, course, joint, 0.85, 0.5);
    }
    p.rect(0, y, p.width, 0.018, joint, 0.85, 0.48);
    if (k % 3 === 0) p.rect(0, y + 0.018, p.width, 0.016, hi, 0.52, 0.82);
  }
  // Subtle vertical rain-weathering streaks
  const streaks = Math.round(p.width * 2.5);
  for (let i = 0; i < streaks; i++) {
    const sx = rng() * p.width;
    const sy = rng() * p.height * 0.7;
    const sh = 0.6 + rng() * (p.height * 0.45);
    p.rect(sx, sy, 0.04 + rng() * 0.08, sh, 'rgb(16 20 30 / 0.18)', 0.46, 0.62);
  }
}

/** Architectural sash window with optional photorealistic warm/neutral emissive interior. */
export function cyberSash(
  p: Painter,
  em: EmissivePainter,
  x: number,
  y: number,
  w: number,
  h: number,
  panes: number,
  lit: boolean,
  rng: () => number,
  kind: 'residential' | 'corporate' | 'market' = 'residential',
  frame = '#2b3342',
  litColorOverride?: string,
  litIntensity?: number,
) {
  p.rect(x, y, w, h, frame, 0.36, 0.42);
  const gap = 0.048;
  const leaf = (w - gap * 3) / 2;
  const glass = pickRng(CYBER_GLASS, rng);
  const litColor = lit ? (litColorOverride ?? pickWindowColor(rng, kind)) : '';
  const intensity = lit ? (litIntensity ?? pickWindowIntensity(rng)) : 0;
  for (const side of [0, 1]) {
    const lx = x + gap + side * (leaf + gap);
    p.rect(lx, y + gap, leaf, h - gap * 2, lit ? '#22262e' : glass, 0.06, 0.18);
    if (!lit && rng() < 0.35) {
      // Subtle cool metallic blind/reflection inside dark glass
      p.rect(lx, y + h * 0.55, leaf, h * 0.4, '#182233', 0.12, 0.2);
    }
    for (let k = 1; k < panes; k++) p.rect(lx, y + (h * k) / panes, leaf, 0.032, frame, 0.4, 0.38);
  }
  if (lit) {
    em.glowWindow(x + gap, y + gap, w - gap * 2, h - gap * 2, litColor, panes, rng, intensity);
  }
}

/** Neo-concrete tinted render (part=1 accepts cool Night City building tints cleanly). */
function render(p: Painter, rng = makeRng(41)) {
  p.part = 1;
  p.rect(0, 0, p.width, p.height, '#525b6e', 0.72, 0.7);
  // Subtle concrete architectural form-tie panels & rain staining
  for (let y = 0; y < p.height; y += 1.4) {
    p.rect(0, y, p.width, 0.022, '#3a4252', 0.82, 0.52);
  }
  for (let x = 0; x < p.width; x += 2.7) {
    p.rect(x, 0, 0.02, p.height, '#3c4454', 0.82, 0.54);
  }
  for (let i = 0; i < p.width * p.height * 1.6; i++) {
    const v = 74 + rng() * 20;
    const [x, y] = [rng() * p.width, rng() * p.height];
    p.shape(`rgb(${v} ${v + 5} ${v + 15} / 0.28)`, 0.76, 0.68 + rng() * 0.05, (c) =>
      c.ellipse(x, y, 0.2 + rng() * 0.5, 0.1 + rng() * 0.4, rng() * 3, 0, 7));
  }
  for (let i = 0; i < Math.round(p.width * 2); i++) {
    p.rect(rng() * p.width, rng() * p.height * 0.6, 0.05 + rng() * 0.07, 0.8 + rng() * 1.8, 'rgb(18 22 34 / 0.2)', 0.48, 0.62);
  }
}

/** Wet dark Rio granite & basalt stonework for hillside walls & retaining embankments (high night legibility). */
function rubble(p: Painter, tone = 0, rng = makeRng(73 + tone)) {
  p.part = 0;
  p.rect(0, 0, p.width, p.height, '#262b35', 0.84, 0.35);
  for (let y = 0; y < p.height - 0.02; ) {
    const h = Math.min(0.14 + rng() * 0.12, p.height - y);
    for (let x = -rng() * 0.2; x < p.width; ) {
      const w = 0.17 + rng() * 0.28;
      const v = 64 + tone + rng() * 28;
      const cool = pickRng([4, 8, 12, 16], rng);
      const j = () => (rng() - 0.5) * 0.04;
      p.shape(`rgb(${v} ${v + cool * 0.5} ${v + cool})`, 0.58 + rng() * 0.22, 0.62 + rng() * 0.3, (c) => {
        c.moveTo(x + 0.03 + j(), y + 0.015);
        c.quadraticCurveTo(x + w / 2, y + j() * 0.6, x + w - 0.035 + j(), y + 0.02);
        c.quadraticCurveTo(x + w + 0.01, y + h / 2, x + w - 0.03 + j(), y + h - 0.02);
        c.quadraticCurveTo(x + w / 2, y + h + j() * 0.6, x + 0.03 + j(), y + h - 0.015);
        c.quadraticCurveTo(x - 0.01, y + h / 2, x + 0.03 + j(), y + 0.015);
      });
      x += w;
    }
    y += h;
  }
}

function louvres(p: Painter, x: number, y: number, w: number, h: number) {
  p.part = 2;
  p.rect(x, y, w, h, '#465062', 0.42, 0.92);
  for (let k = 0.09; k < h - 0.08; k += 0.065) {
    if (Math.abs(k - h / 2) > 0.06) p.rect(x + 0.05, y + k, w - 0.1, 0.022, '#282f3c', 0.55, 0.72);
  }
  p.part = 0;
  p.rect(x - 0.01, y, 0.016, h, '#1a1f29', 0.75, 0.55);
}

function stoneFrame(p: Painter, x: number, y: number, w: number, h: number) {
  p.part = 0;
  p.rect(x - 0.13, y - 0.04, w + 0.26, h + 0.2, FRAME, 0.66, 0.85);
  p.rect(x - 0.2, y - 0.13, w + 0.4, 0.11, LEDGE, 0.56, 1);
  p.rect(x - 0.2, y - 0.16, w + 0.4, 0.03, SHADOW_LINE, 0.85, 0.45);
}

function windowAt(
  p: Painter,
  em: EmissivePainter,
  cx: number,
  y: number,
  w: number,
  h: number,
  rng: () => number,
  lit: boolean,
  bars = false,
  litColor?: string,
  litIntensity?: number,
) {
  stoneFrame(p, cx - w / 2, y, w, h);
  if (!lit && rng() < 0.12) {
    for (const s of [0, 1]) louvres(p, cx - w / 2 + (s * w) / 2, y, w / 2, h);
    return;
  }
  cyberSash(p, em, cx - w / 2, y, w, h, 3, lit, rng, 'residential', '#2c3444', litColor, litIntensity);
  if (bars) {
    for (let u = 0.1; u < w; u += 0.13) p.rect(cx - w / 2 + u, y, 0.025, h, IRON, 0.35, 1);
  } else {
    for (const s of [-1, 1]) louvres(p, cx + s * (w / 2 + 0.1 + w / 4) - w / 4, y - 0.02, w / 2, h + 0.04);
  }
  if (!bars && rng() > 0.72) {
    p.part = 0;
    p.rect(cx - w / 2, y + 0.42, w, 0.035, IRON, 0.38, 1);
    for (let u = 0.04; u < w; u += 0.12) p.rect(cx - w / 2 + u, y, 0.02, 0.42, IRON, 0.38, 1);
  }
}

/** Cohesive 4x4 residential room clusters (~56% dark glass) for village & hillside homes. */
const VILLAGE_ROOM_MAPS: Record<number, readonly (readonly number[])[]> = {
  101: [
    [1, 1, 0, 0],
    [0, 0, 2, 0],
    [0, 3, 3, 0],
    [4, 0, 0, 5],
  ],
  201: [
    [0, 1, 1, 0],
    [2, 0, 0, 0],
    [0, 0, 3, 3],
    [4, 0, 0, 5],
  ],
};

const VILLAGE_ROOM_TONES: Record<number, Record<number, readonly [string, number]>> = {
  101: {
    1: ['#f7ca88', 0.84], // warm tungsten living room
    2: ['#ece6d8', 0.70], // soft neutral warm-white room
    3: ['#dfaa62', 0.62], // cozy incandescent apartment
    4: ['#ffdba3', 0.86], // warm bright room
    5: ['#b88446', 0.50], // dim cozy lamp
  },
  201: {
    1: ['#ffdba3', 0.82], // warm favela/hillside tungsten
    2: ['#b88446', 0.52], // dim amber lamp
    3: ['#d6e2ec', 0.68], // soft neutral white room
    4: ['#f7ca88', 0.80], // warm tungsten
    5: ['#dfaa62', 0.60], // warm incandescent
  },
};

function upper(wall: (p: Painter, rng: () => number) => void, seed: number) {
  const rng = makeRng(seed);
  const p = new Painter(B * N, F * N);
  const em = new EmissivePainter(B * N, F * N);
  wall(p, rng);
  const rooms = VILLAGE_ROOM_MAPS[seed] ?? VILLAGE_ROOM_MAPS[101];
  const tones = VILLAGE_ROOM_TONES[seed] ?? VILLAGE_ROOM_TONES[101];
  // Realistic ~56% dark glass with cohesive warm tungsten & soft neutral room clusters
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const roomId = rooms[j][i];
      const lit = roomId > 0;
      const spec = lit ? tones[roomId] : undefined;
      const intensity = spec ? Math.min(1, Math.max(0.38, spec[1] + (rng() - 0.5) * 0.12)) : undefined;
      windowAt(p, em, (i + 0.5) * B, j * F + 0.72, 0.96, 1.56, rng, lit, false, spec?.[0], intensity);
    }
  }
  p.grain(10);
  return p.material({ emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.58 });
}

/** Low storey under the eaves, with warm natural loft windows */
function attic(wall: (p: Painter, rng: () => number) => void, seed: number) {
  const rng = makeRng(seed);
  const p = new Painter(B * N, V.attic);
  const em = new EmissivePainter(B * N, V.attic);
  wall(p, rng);
  for (let i = 0; i < N; i++) {
    const cx = (i + 0.5) * B;
    stoneFrame(p, cx - 0.3, 0.48, 0.6, 0.56);
    const lit = i === 0 || i === 2;
    p.rect(cx - 0.3, 0.48, 0.6, 0.56, lit ? '#22242a' : pickRng(CYBER_GLASS, rng), 0.08, 0.2);
    p.rect(cx - 0.02, 0.48, 0.04, 0.56, '#364054', 0.45, 0.4);
    if (lit) {
      const col = i === 0 ? '#f7ca88' : '#ece6d8';
      const intensity = i === 0 ? 0.74 : 0.54;
      em.glowWindow(cx - 0.28, 0.5, 0.56, 0.52, col, 1, rng, intensity);
    }
  }
  p.grain(10);
  return p.material({ emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.42 });
}

const boards = (p: Painter, x: number, y: number, w: number, h: number, size: number) => {
  for (let u = 0; u < w - 0.01; u += size) p.rect(x + u, y, 0.018, h, '#28303e', 0.5, 0.35);
};

function ground(wall: (p: Painter, rng: () => number) => void, seed: number) {
  const rng = makeRng(seed);
  const p = new Painter(B * N, G);
  const em = new EmissivePainter(B * N, G);
  wall(p, rng);
  p.part = 0;
  p.rect(0, 0, p.width, 0.38, '#363e4d', 0.78, 0.8);
  const at = (i: number) => (i + 0.5) * B;
  // Cyber garage shutter, illuminated security doorway, roller bay and glowing barred window
  p.arch(at(0) - 1.12, 0, 2.24, 2.85, 0.95, FRAME, 0.72, 0.95);
  p.part = 2;
  p.arch(at(0) - 0.9, 0, 1.8, 2.6, 0.75, '#424b5c', 0.45, 0.35);
  boards(p, at(0) - 0.9, 0, 1.8, 2.1, 0.18);
  p.part = 0;
  p.rect(at(0) - 0.015, 0, 0.03, 2.55, '#12161e', 0.65, 0.08);
  // Warm tungsten exterior entry light over garage archway
  em.rect(at(0) - 0.42, 2.56, 0.84, 0.05, '#f7ca88', 0.68);
  em.gradRect(at(0) - 0.58, 2.16, 1.16, 0.38, '#000000', '#dfaa62', 0.24);

  stoneFrame(p, at(1) - 0.48, 0.02, 0.96, 2.35);
  p.part = 2;
  p.rect(at(1) - 0.46, 0, 0.92, 2.02, '#3d4658', 0.42, 0.38);
  for (const y of [0.25, 1.1]) p.rect(at(1) - 0.32, y, 0.64, 0.65, '#303848', 0.48, 0.5);
  p.part = 0;
  p.rect(at(1) - 0.42, 2.06, 0.84, 0.26, '#18202c', 0.08, 0.25);
  em.gradRect(at(1) - 0.4, 2.08, 0.8, 0.22, '#b88446', '#ffdba3', 0.86);
  em.rect(at(1) + 0.32, 1.0, 0.07, 0.12, '#f4ecd8', 0.46); // subtle warm doorway intercom

  p.rect(at(2) - 1.2, 0, 2.4, 2.35, FRAME, 0.72, 0.85);
  p.part = 2;
  p.rect(at(2) - 1.08, 0, 2.16, 2.18, '#444e60', 0.42, 0.38);
  boards(p, at(2) - 1.08, 0, 2.16, 2.18, 0.16);
  em.rect(at(2) - 0.52, 2.22, 1.04, 0.045, '#ffdba3', 0.62);
  em.gradRect(at(2) - 0.72, 1.84, 1.44, 0.36, '#000000', '#dfaa62', 0.22);

  windowAt(p, em, at(3), 0.95, 0.88, 1.26, rng, true, true, '#f7ca88', 0.78);
  p.part = 0;
  p.rect(at(3) + 0.72, 1.0, 0.3, 0.42, '#2e3646', 0.45, 0.95);
  em.rect(at(3) + 0.76, 1.32, 0.08, 0.045, '#dfaa62', 0.42); // warm utility meter lamp
  p.grain(10);
  return p.material({ emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.45 });
}

/** Photorealistic nocturnal village storefronts & Copacabana beachfront quiosques (warm inviting interiors, sleek restrained trim). */
function shops() {
  const rng = makeRng(2077);
  const p = new Painter(B * N, G + 0.3);
  const em = new EmissivePainter(B * N, G + 0.3);
  render(p, rng);
  // Restrained architectural signage accent trim (warm brass-gold, warm white, subtle coastal mist)
  const trimColors = ['#f4c87a', '#f4ecd8', '#b8d4e4', '#e8b36e'];
  // Warm inviting interior cafe/quiosque lighting (amber-cream, tungsten, boutique white)
  const interiorColors = ['#ffdfa8', '#f2e7d0', '#ffdba3', '#f7ca88'];
  for (let i = 0; i < N; i++) {
    const x = i * B + 0.08;
    const w = B - 0.16;
    const trimCol = trimColors[i % trimColors.length];
    const intCol = interiorColors[i % interiorColors.length];
    p.part = 2;
    p.rect(x, 0, w, 3.0, '#323a48', 0.38, 0.9);
    p.rect(x, 2.42, w, 0.58, '#1e2430', 0.32, 1);
    p.part = 0;
    // Sleek dark fascia canopy with restrained backlit lettering & thin accent hairline (no rainbow cubes!)
    p.rect(x + 0.06, 2.46, w - 0.12, 0.48, '#121720', 0.28, 0.98);
    em.rect(x + 0.10, 2.46, w - 0.20, 0.035, trimCol, 0.62);
    em.rect(x + 0.10, 2.90, w - 0.20, 0.025, trimCol, 0.42);
    // Clean backlit shop/quiosque sign lettering
    for (let u = 0.26; u < w - 0.36; u += 0.17) {
      if (rng() < 0.78) {
        const gh = 0.13 + rng() * 0.11;
        em.rect(x + u, 2.60 + (0.24 - gh) * 0.5, 0.09, gh, trimCol, 0.68);
      }
    }
    // Warm recessed under-awning downlight wash illuminating the quiosque counter front
    em.gradRect(x + 0.08, 2.08, w - 0.16, 0.36, '#000000', '#f7ca88', 0.42);
    // Warm inviting backlit beachfront quiosque / shop counter windows
    const hasDoor = i % 2 === 1;
    if (hasDoor) {
      p.rect(x + 0.12, 0.06, 0.84, 2.22, '#161e2a', 0.06, 0.28);
      em.gradRect(x + 0.14, 0.08, 0.8, 2.16, '#1c1610', intCol, 0.74);
      em.rect(x + 0.14, 2.16, 0.8, 0.055, '#fff4dc', 0.72);
      em.rect(x + 0.14, 1.10, 0.8, 0.05, '#000000', 0.86);
    }
    const wx = x + (hasDoor ? 1.06 : 0.14);
    const ww = hasDoor ? w - 1.18 : w - 0.28;
    p.rect(wx, 0.52, ww, 1.78, '#171f2b', 0.06, 0.26);
    em.gradRect(wx + 0.03, 0.55, ww - 0.06, 1.72, '#1f1811', intCol, 0.88);
    // Warm interior recessed ceiling light strip & subtle warm counter glow
    em.rect(wx + 0.03, 2.19, ww - 0.06, 0.065, '#fff5e0', 0.82);
    em.gradRect(wx + 0.03, 0.55, ww - 0.06, 0.26, '#d49a55', '#000000', 0.24);
    // Crisp dark interior silhouettes & counter mullions for authentic nocturnal depth
    em.rect(wx + ww * 0.5 - 0.022, 0.55, 0.044, 1.72, '#000000', 0.86);
    for (let k = 0; k < 4; k++) {
      const bx = wx + 0.12 + k * ((ww - 0.24) / 4);
      const bh = 0.26 + rng() * 0.48;
      em.rect(bx, 0.58, 0.16, bh, '#000000', 0.62);
    }
    // Subtle warm low step-light wash along the base plinth
    em.rect(x + 0.14, 0.14, w - 0.28, 0.03, '#dfaa62', 0.24);
  }
  p.part = 0;
  p.rect(0, 0, p.width, 0.14, '#2a3140', 0.72, 0.9);
  p.grain(8);
  return p.material({ emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.56 });
}

/** Modern Copacabana high-rise / mid-rise apartment blocks: dark coastal concrete + photorealistic warm/neutral windows. */
function villa() {
  const rng = makeRng(909);
  const p = new Painter(3.2 * N, F * 2);
  const em = new EmissivePainter(3.2 * N, F * 2);
  render(p, rng);
  // Sleek horizontal concrete floor bands
  p.part = 0;
  for (let j = 0; j < 2; j++) {
    p.rect(0, j * F, p.width, 0.14, '#3d4658', 0.55, 0.92);
    p.rect(0, j * F + 0.14, p.width, 0.03, '#58647a', 0.4, 0.98);
  }
  // 50% dark glass with cohesive 2-bay warm apartment cluster + neutral room + dim cozy bedside lamp (zero checkerboard!)
  const villaRooms: readonly (readonly (readonly [string, number] | null)[])[] = [
    [['#ffdca8', 0.86], ['#f7cf92', 0.74], null, ['#b88446', 0.48]],
    [null, null, ['#ece6d8', 0.74], null],
  ];
  for (let j = 0; j < 2; j++) {
    for (let i = 0; i < N; i++) {
      const cx = (i + 0.5) * 3.2;
      const y = j * F;
      const door = (i + j) % 4 === 2;
      const [w, h, sill] = door ? [2.05, 2.15, 0.14] : [1.65, 1.32, 0.92];
      p.part = 0;
      p.rect(cx - w / 2 - 0.08, y + sill - 0.08, w + 0.16, 0.08, LEDGE, 0.52, 1);
      const spec = villaRooms[j][i];
      const lit = spec !== null;
      cyberSash(p, em, cx - w / 2, y + sill, w, h, 2, lit, rng, 'residential', '#252e3e', spec?.[0], spec?.[1]);
      // Sleek dark metallic roller-shutter housing at top of window
      p.part = 2;
      const down = lit ? 0.12 : rng() < 0.45 ? 0.38 + rng() * 0.35 : 0.14;
      p.rect(cx - w / 2, y + sill + h * (1 - down), w, h * down, '#3e485c', 0.4, 0.58);
      for (let k = h * (1 - down); k < h; k += 0.055) p.rect(cx - w / 2, y + sill + k, w, 0.014, '#232a36', 0.5, 0.38);
      if (lit && down > 0.1) em.rect(cx - w / 2, y + sill + h * (1 - down), w, h * down, '#000000', 0.92);
      // Subtle balcony rail on wide door bays
      if (door) {
        p.part = 0;
        p.rect(cx - w / 2 - 0.05, y + sill + 0.82, w + 0.1, 0.04, '#5a667c', 0.32, 1);
        for (let u = -w / 2; u <= w / 2; u += 0.24) p.rect(cx + u, y + sill, 0.025, 0.82, '#222836', 0.4, 0.95);
      }
    }
  }
  p.grain(8);
  return p.material({ emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.54 });
}

function shed() {
  const p = new Painter(4, 4, 128);
  const em = new EmissivePainter(4, 4, 64, 256);
  p.part = 1;
  p.rect(0, 0, 4, 4, '#414b5c', 0.36, 0.6);
  for (let x = 0; x < 4; x += 0.25) {
    p.rect(x, 0, 0.1, 4, '#525d70', 0.32, 0.9);
    p.rect(x + 0.1, 0, 0.028, 4, '#252c38', 0.48, 0.3);
  }
  p.part = 0;
  p.rect(0, 3.25, 4, 0.32, '#161e2b', 0.1, 0.2);
  // Warm utility/fluorescent clerestory window panes with dark mullions
  em.gradRect(0.15, 3.28, 3.7, 0.24, '#383024', '#ece6d8', 0.64);
  for (let mx = 0.85; mx < 3.6; mx += 0.78) em.rect(mx, 3.28, 0.06, 0.24, '#000000', 0.85);
  p.grain(6);
  return p.material({ metalness: 0.4, emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.32 });
}

function church() {
  const rng = makeRng(314);
  const { width, height } = V.church;
  const p = new Painter(width, height, 130);
  const em = new EmissivePainter(width, height, 64, 512);
  rubble(p, -4, rng);
  const cx = width / 2;
  const cut = (x: number, y: number, w: number, h: number) => {
    for (let v = 0; v < h; v += 0.42) {
      const s = 68 + rng() * 14;
      p.rect(x - (Math.round(v / 0.42) % 2) * 0.16, y + v, w + (Math.round(v / 0.42) % 2) * 0.32, 0.4, `rgb(${s} ${s + 5} ${s + 14})`, 0.74, 0.9);
    }
  };
  cut(cx - 0.95, 2.6, 1.9, 4.6);
  p.arch(cx - 1, 2.6, 2, 5.5, 1.5, FRAME, 0.72, 0.92, true);
  p.arch(cx - 0.68, 2.9, 1.36, 4.85, 1.2, '#2d3342', 0.78, 0.4, true);
  p.arch(cx - 0.58, 3, 1.16, 4.65, 1.1, '#182438', 0.14, 0.15, true);
  // Warm-gold architectural flood-uplighting along the lower stone plinth & flanking piers
  em.gradRect(0.08, 0.65, 1.05, 4.4, '#e8a84a', '#000000', 0.44);
  em.gradRect(width - 1.13, 0.65, 1.05, 4.4, '#e8a84a', '#000000', 0.44);
  em.rect(0.15, height - 0.46, width - 0.3, 0.06, '#d99c46', 0.30);
  // Refined classic candlelit stained-glass lancet (warm amber-gold + deep royal sapphire & muted crimson)
  em.arch(cx - 0.56, 3.02, 1.12, 4.6, 1.08, '#284c8c', true, 0.82);
  em.arch(cx - 0.44, 3.16, 0.88, 3.92, 0.86, '#f2bc60', true, 0.84);
  em.shape('#8f2b38', (c) => c.arc(cx, 6.45, 0.34, 0, 7), 0.90);
  em.shape('#2c559e', (c) => c.arc(cx, 6.45, 0.22, 0, 7), 0.88);
  em.shape('#ffd67a', (c) => c.arc(cx, 6.45, 0.11, 0, 7), 0.94);
  p.rect(cx - 0.05, 3, 0.1, 3.7, FRAME, 0.72, 0.7);
  em.rect(cx - 0.05, 3, 0.1, 3.7, '#000000', 0.92);
  for (let y = 3.5; y < 6.6; y += 0.55) {
    p.rect(cx - 0.58, y, 1.16, 0.035, '#1d222e', 0.55, 0.3);
    em.rect(cx - 0.58, y, 1.16, 0.04, '#000000', 0.88);
  }
  p.rect(0, 0, width, 0.7, '#343c4a', 0.8, 0.95);
  p.rect(0, height - 0.4, width, 0.4, LEDGE, 0.72, 1);
  p.grain(12);
  return p.material({ emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.56 });
}

/** Neo-Gothic civic hall in dark cut stone with warm architectural uplighting & natural illuminated windows */
function hall(street: boolean) {
  const rng = makeRng(street ? 511 : 512);
  const { bay, floor } = V.hall;
  const p = new Painter(bay * N, street ? floor : floor * 2, 100);
  const em = new EmissivePainter(bay * N, street ? floor : floor * 2);
  p.part = 0;
  cyberConcrete(p, 0.36, 0.85, 70, rng);
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < (street ? 1 : 2); j++) {
      const cx = (i + 0.5) * bay;
      const y = j * floor;
      if (street) {
        // Warm-gold architectural uplighting rising along each pointed colonnade pier
        em.gradRect(i * bay - 0.24, 0.08, 0.48, 3.2, '#e8a84a', '#000000', 0.50);
        if (i === 0) em.gradRect(N * bay - 0.24, 0.08, 0.48, 3.2, '#e8a84a', '#000000', 0.50);
        for (let k = 0; k < 4; k++) {
          p.arch(cx - 1.05 + k * 0.1, 0, 2.1 - k * 0.2, 3.35 - k * 0.12, 1.15, k % 2 ? '#343c4c' : LEDGE, 0.7, 1 - k * 0.2, true);
        }
        em.arch(cx - 0.95, 0.05, 1.9, 3.15, 1.05, '#e6a84c', true, 0.20);
        p.arch(cx - 0.66, 0, 1.32, 2.9, 0.95, i === 1 ? '#262028' : '#121b2a', i === 1 ? 0.5 : 0.1, 0.2, true);
        if (i !== 1) {
          const hallCol = i === 0 ? '#f7ca88' : i === 2 ? '#f2e7d0' : '#ffdba3';
          em.arch(cx - 0.62, 0.1, 1.24, 2.75, 0.9, hallCol, true, 0.76);
        } else {
          em.gradRect(cx - 0.56, 0.05, 1.12, 2.4, '#e6a44a', '#000000', 0.36);
        }
        p.rect(cx - 0.03, 0, 0.06, 2.8, FRAME, 0.7, 0.5);
        em.rect(cx - 0.035, 0, 0.07, 2.8, '#000000', 0.92);
      } else {
        // Subtle warm-gold pilaster uplighting between upper civic hall bays
        em.gradRect(i * bay - 0.20, y + 0.45, 0.40, 2.8, '#e6a648', '#000000', 0.34);
        if (i === 0) em.gradRect(N * bay - 0.20, y + 0.45, 0.40, 2.8, '#e6a648', '#000000', 0.34);
        p.rect(cx - 0.92, y + 0.7, 1.84, 2.75, FRAME, 0.7, 0.9);
        const lit = ((i + j) % 2) === 0;
        const col = pickWindowColor(rng, 'corporate');
        const intensity = 0.68 + rng() * 0.24;
        for (const u of [-0.72, 0.06]) {
          for (const [v, h] of [[0.85, 1.35], [2.32, 0.85]]) {
            p.rect(cx + u, y + v, 0.66, h, lit ? '#22262e' : pickRng(CYBER_GLASS, rng), 0.08, 0.15);
            if (lit) em.glowWindow(cx + u + 0.02, y + v + 0.02, 0.62, h - 0.04, col, 2, rng, intensity);
          }
        }
        p.rect(cx - 1.08, y + 3.42, 2.16, 0.16, LEDGE, 0.62, 1);
        p.rect(cx - 1.08, y + 3.36, 2.16, 0.06, SHADOW_LINE, 0.8, 0.3);
        for (const s of [-1.08, 0.94]) p.rect(cx + s, y + 2.95, 0.14, 0.5, LEDGE, 0.62, 1);
        p.rect(cx - 1, y + 0.55, 2, 0.15, LEDGE, 0.62, 1);
      }
    }
    p.rect(i * bay - 0.12, 0, 0.24, p.height, LEDGE, 0.68, 1);
  }
  p.rect(0, p.height - 0.2, p.width, 0.2, LEDGE, 0.65, 1);
  em.rect(0, p.height - 0.24, p.width, 0.045, '#e8b15a', street ? 0.36 : 0.30);
  p.grain(10);
  return p.material({ emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.56 });
}

/** Slick rain-wet nocturnal coastal terracotta barrel tiles with subtle ridge flashing & skylight accents */
function canal() {
  const rng = makeRng(601);
  const W = 4.8, H = 4.8;
  const p = new Painter(W, H, 100);
  const em = new EmissivePainter(W, H, 32, 256);
  p.rect(0, 0, W, H, '#242028', 0.48, 0.08);
  const rows = 12;
  const cols = 20;
  const rh = H / rows;
  const cw = W / cols;
  for (let k = 0; k < rows; k++) {
    for (let i = 0; i < cols; i++) {
      const wet = rng() < 0.34;
      const [x, y, v] = [i * cw, k * rh, 58 + rng() * 26 - (wet ? 8 : 0)];
      for (let s = 0; s < 5; s++) {
        const lit = Math.sin(((s + 0.5) / 5) * Math.PI);
        const c = v * (0.68 + 0.34 * lit);
        const r = wet ? 0.18 + (1 - lit) * 0.10 : 0.34 + (1 - lit) * 0.18;
        p.rect(x + 0.015 + s * (cw * 0.175), y + 0.03, cw * 0.18, rh - 0.03, `rgb(${c + 10} ${c - 2} ${c + 2})`, r, 0.25 + 0.7 * lit);
      }
      p.rect(x + 0.015, y, cw - 0.03, 0.038, '#17151e', 0.62, 0.1);
    }
  }
  // Subtle dark lead-flashing expansion rib & small warm coastal roof skylight
  p.rect(2.34, 0, 0.10, H, '#3c4454', 0.26, 0.90);
  p.rect(0.95, 2.55, 0.88, 0.66, '#363e50', 0.34, 0.92);
  p.rect(1.04, 2.63, 0.70, 0.50, '#131d2e', 0.08, 0.24);
  em.rect(1.08, 2.67, 0.62, 0.42, '#f5c47a', 0.62);
  em.rect(1.37, 2.67, 0.04, 0.42, '#000000', 0.86);
  p.grain(12);
  return p.material({ metalness: 0.16, emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 0.72 }, 2.6);
}

/** Wet dark obsidian-basalt fan setts (ready for enhanceRoadMaterial) */
function fan() {
  const p = new Painter(3, 3, 230);
  p.rect(0, 0, 3, 3, '#1a1e26', 0.52, 0.2);
  for (let row = 5; row >= -2; row--) {
    for (let col = -1; col <= 2; col++) {
      const [cx, cy] = [(col + (row & 1 ? 0.5 : 0)) * 1.5, row * 0.75];
      p.shape('#1a1e26', 0.52, 0.2, (c) => c.arc(cx, cy, 1.06, 0, Math.PI));
      for (let r = 1; r > 0.1; r -= 0.125) {
        const n = Math.max(2, Math.round((Math.PI * r) / 0.125));
        for (let i = 0; i < n; i++) {
          const seed = Math.sin(((row + 8) % 4) * 91.7 + ((col + 4) % 2) * 37.3 + r * 611 + i * 12.9) * 43758.5;
          const v = 42 + (seed - Math.floor(seed)) * 28;
          const [a0, a1] = [(i / n) * Math.PI + 0.02 / r, ((i + 1) / n) * Math.PI];
          p.shape(`rgb(${v} ${v + 4} ${v + 12})`, 0.42, 0.6 + (v - 42) / 100, (c) => {
            c.arc(cx, cy, r, a0, a1);
            c.arc(cx, cy, r - 0.107, a1, a0, true);
          });
        }
      }
    }
  }
  p.grain(16);
  return p.material({ vertexColors: false }, 4);
}

function plain(size: number, draw: (p: Painter) => void) {
  const p = new Painter(size, size, 200);
  draw(p);
  p.grain(10);
  return p.material();
}

export function villageMaterials() {
  const per = (m: THREE.MeshStandardMaterial, size: number) => {
    for (const t of [m.map, m.roughnessMap, m.bumpMap, m.emissiveMap]) t?.repeat.set(1 / size, 1 / size);
    return m;
  };
  return {
    'village-upper': () => upper(render, 101),
    'village-attic': () => attic(render, 102),
    'village-ground': () => ground(render, 103),
    'village-shops': shops,
    'rubble-upper': () => upper((p, rng) => rubble(p, 0, rng), 201),
    'rubble-attic': () => attic((p, rng) => rubble(p, 0, rng), 202),
    'rubble-ground': () => ground((p, rng) => rubble(p, 0, rng), 203),
    villa,
    render: () => enhanceRoofDeckMaterial(per(plain(4, render), 4)),
    rubble: () => per(plain(4, rubble), 4),
    shed: () => per(shed(), 4),
    church,
    'hall-upper': () => hall(false),
    'hall-ground': () => hall(true),
    canal: () => per(canal(), 4.8),
    fan: () => enhanceRoadMaterial(per(fan(), 3), { wetness: 0.82, puddleRoughness: 0.12, dampRoughness: 0.65, neonReflection: 0.72, envMapIntensity: 1.05 }),
    wood: () => new THREE.MeshStandardMaterial({ color: 0x2a262c, roughness: 0.78 }),
    field: () => enhanceTerrainMaterial(new THREE.MeshStandardMaterial({ map: noiseTexture([136, 154, 148], 42, 1, 1 / 7), roughness: 0.94, vertexColors: true, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 12 })),
    stream: () => enhanceWaterMaterial(new THREE.MeshStandardMaterial({ color: 0x0c1d30, roughness: 0.12, envMapIntensity: 1.7 })),
  };
}
