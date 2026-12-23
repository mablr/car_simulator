import * as THREE from 'three';
import { enhanceCitySkirtMaterial, enhanceRoadMaterial, enhanceWaterMaterial } from '../render/shaders';
import { drawn } from '../render/texture';
import { noiseTexture } from './kit';
import { IRON, Painter } from './painter';
import { CYBER_GLASS, cyberConcrete, cyberSash, EmissivePainter, makeRng, pickRng, villageMaterials } from './villageMaterials';

/** Everything here is drawn at start-up; no image files are used. */
export const BAY = 2.6;
export const FLOOR = 3.15;
export const GROUND_FLOOR = 4.2;
/** Bays (and floors) drawn on each facade texture, so neighbours differ */
export const VARIANTS = 4;
export const LANCET = { width: 4, height: 9 };

function railing(p: Painter, x: number, y: number, w: number, h: number) {
  p.rect(x, y + h - 0.05, w, 0.05, '#2b3444', 0.36, 1);
  p.rect(x, y + 0.03, w, 0.04, '#2b3444', 0.36, 1);
  for (let u = 0.03; u < w; u += 0.12) p.rect(x + u, y, 0.028, h, IRON, 0.38, 1);
  for (let u = 0.03; u < w - 0.1; u += 0.24) p.shape('#242b38', 0.4, 1, (c) => c.arc(x + u + 0.12, y + h * 0.5, 0.07, 0, 7));
}

/** Cohesive 4x4 room clusters (~50-56% dark glass) so adjacent panes in the same apartment/suite share natural lamp tone. */
const CITY_ROOMS: Record<'haussmann' | 'old' | 'civic', readonly (readonly number[])[]> = {
  haussmann: [
    [1, 1, 0, 0], // floor 0: 2-bay cozy warm tungsten apartment
    [0, 0, 2, 0], // floor 1: 1-bay soft neutral warm-white room
    [0, 3, 3, 0], // floor 2: 2-bay dimmer warm amber bedroom/lounge
    [4, 0, 0, 5], // floor 3: solo warm penthouse + solo muted pale cool-blue TV glow
  ],
  old: [
    [0, 1, 1, 0], // floor 0: 2-bay warm tungsten apartment
    [2, 0, 0, 0], // floor 1: 1-bay dim cozy table lamp
    [0, 0, 3, 3], // floor 2: 2-bay soft neutral warm-white flat
    [4, 4, 0, 0], // floor 3: 2-bay warm incandescent apartment
  ],
  civic: [
    [1, 1, 0, 2], // floor 0: 2-bay grand warm tungsten hotel suite + solo subtle cool-blue monitor office
    [0, 0, 3, 3], // floor 1: 2-bay clean neutral office white suite
    [4, 0, 0, 0], // floor 2: 1-bay dim amber hotel room
    [0, 5, 5, 0], // floor 3: 2-bay warm gold hotel suite
  ],
};

const CITY_ROOM_TONES: Record<'haussmann' | 'old' | 'civic', Record<number, readonly [string, number]>> = {
  haussmann: {
    1: ['#ffdca8', 0.84], // warm tungsten living room
    2: ['#f4ecd8', 0.72], // soft neutral warm-white
    3: ['#e6b36e', 0.56], // dimmer cozy tungsten
    4: ['#f7cf92', 0.82], // warm gold-cream
    5: ['#aac6e0', 0.56], // very subtle pale cool-blue TV/monitor glow
  },
  old: {
    1: ['#f7cf92', 0.82], // warm tungsten
    2: ['#9c7344', 0.52], // dim cozy lamp
    3: ['#e8edf2', 0.70], // soft neutral office/apartment white
    4: ['#d49a55', 0.64], // warm amber incandescent
  },
  civic: {
    1: ['#ffdfb5', 0.88], // grand warm hotel tungsten
    2: ['#9ab8d6', 0.58], // muted pale cool-blue monitor/office glow
    3: ['#e8edf2', 0.76], // clean office white
    4: ['#9c7344', 0.50], // dim cozy evening suite
    5: ['#f7cf92', 0.80], // warm tungsten suite
  },
};

function upper(style: 'haussmann' | 'old' | 'civic') {
  const rng = makeRng(style === 'haussmann' ? 1001 : style === 'old' ? 2002 : 3003);
  const p = new Painter(BAY * VARIANTS, FLOOR * VARIANTS);
  const em = new EmissivePainter(BAY * VARIANTS, FLOOR * VARIANTS);
  if (style === 'old') {
    cyberConcrete(p, FLOOR / 6, 1.3, 76, rng);
  } else if (style === 'civic') {
    cyberConcrete(p, FLOOR / 8, 1.15, 84, rng);
  } else {
    cyberConcrete(p, FLOOR / 9, 0.95, 78, rng);
  }
  const rooms = CITY_ROOMS[style];
  const tones = CITY_ROOM_TONES[style];
  for (let j = 0; j < VARIANTS; j++) {
    for (let i = 0; i < VARIANTS; i++) {
      const cx = (i + 0.5) * BAY;
      const y = j * FLOOR;
      const roomId = rooms[j][i];
      const lit = roomId > 0;
      const spec = lit ? tones[roomId] : undefined;
      const intensity = spec ? Math.min(1, Math.max(0.38, spec[1] + (rng() - 0.5) * 0.12)) : undefined;
      if (style === 'haussmann') {
        p.rect(cx - 0.82, y + 0.3, 1.64, 2.54, '#545e72', 0.62, 0.86);
        p.rect(cx - 0.92, y + 2.74, 1.84, 0.14, '#626e84', 0.52, 1);
        p.rect(cx - 0.92, y + 2.68, 1.84, 0.06, '#232a36', 0.82, 0.45);
        cyberSash(p, em, cx - 0.64, y + 0.34, 1.28, 2.26, 4, lit, rng, 'residential', '#252d3c', spec?.[0], intensity);
        railing(p, cx - 0.7, y + 0.34, 1.4, 0.84);
        p.rect(i * BAY, y, BAY, 0.11, '#5d687e', 0.58, 0.95);
        // Subtle warm architectural stone cornice graze on select penthouse sills (no neon bars)
        if (j === VARIANTS - 1 && i % 2 === 0) {
          em.gradRect(cx - 0.84, y + 2.78, 1.68, 0.14, '#000000', '#e6b36e', 0.22);
        }
      } else if (style === 'old') {
        const w = 1.1;
        const shut = !lit && rng() < 0.14;
        p.rect(cx - w / 2 - 0.11, y + 0.68, w + 0.22, 1.98, '#525b6e', 0.68, 0.85);
        cyberSash(p, em, cx - w / 2, y + 0.74, w, 1.82, 3, !shut && lit, rng, 'residential', '#262e3d', spec?.[0], intensity);
        railing(p, cx - w / 2, y + 0.74, w, 0.45);
        const shutterCol = pickRng(['#364052', '#2f3848', '#3c4354', '#2c3645'], rng);
        for (const side of [-1, 1]) {
          const sx = shut ? cx + (side < 0 ? -w / 2 : 0) : cx + side * (w / 2 + 0.28) - 0.26;
          p.rect(sx, y + 0.72, 0.52, 1.86, shutterCol, 0.48, 0.95);
          for (let k = 0.08; k < 1.76; k += 0.075) p.rect(sx + 0.06, y + 0.72 + k, 0.4, 0.02, '#1f2532', 0.65, 0.72);
        }
      } else {
        // Grand hotel & civic landmark facade (e.g. Copacabana Palace & monumental avenues)
        // Warm-gold architectural pilaster uplighting rising cleanly between window bays
        em.gradRect(i * BAY - 0.28, y + 0.26, 0.56, 2.38, '#e8ae52', '#000000', 0.38);
        if (i === 0) em.gradRect(VARIANTS * BAY - 0.28, y + 0.26, 0.56, 2.38, '#e8ae52', '#000000', 0.38);
        p.rect(cx - 0.96, y + 0.38, 1.92, 2.38, '#5a6478', 0.56, 0.9);
        cyberSash(p, em, cx - 0.7, y + 0.44, 1.4, 2.12, 4, lit, rng, 'corporate', '#273142', spec?.[0], intensity);
        p.rect(cx - 1.06, y + 2.68, 2.12, 0.18, '#69758c', 0.48, 1);
        p.rect(cx - 1.06, y + 2.62, 2.12, 0.06, '#232a36', 0.82, 0.42);
        p.rect(cx - 1.02, y + 0.28, 2.04, 0.12, '#647086', 0.52, 1);
        // Subtle warm architectural sill & entablature uplight graze (zero cyan strips)
        em.gradRect(cx - 0.92, y + 0.38, 1.84, 0.22, '#f0be6a', '#000000', 0.22);
        if (j === VARIANTS - 1) {
          em.rect(cx - 1.04, y + 2.84, 2.08, 0.045, '#f2c478', 0.34);
        }
      }
    }
  }
  p.grain(10);
  return p.material({
    emissive: 0xffffff,
    emissiveMap: em.texture(),
    emissiveIntensity: style === 'civic' ? 1.62 : 1.56,
  });
}

function street(style: 'shops' | 'old' | 'civic') {
  const rng = makeRng(style === 'shops' ? 4010 : style === 'old' ? 4020 : 4030);
  const p = new Painter(BAY * VARIANTS, GROUND_FLOOR);
  const em = new EmissivePainter(BAY * VARIANTS, GROUND_FLOOR);
  cyberConcrete(p, GROUND_FLOOR / 10, 1.1, 74, rng);
  const claddings = ['#232a36', '#2a262c', '#202b32', '#262932', '#27252d', '#1f2c30'];
  // Subtle restrained warm/cool awning & fascia accent strips (no neon pink/green/rainbow blocks!)
  const awningAccents = ['#f5c878', '#f2e7d0', '#b8d4e8', '#e6b36e'];
  const interiorColors = ['#ffdfa8', '#f2e7d0', '#ffdca8', '#dce8f2'];
  for (let i = 0; i < VARIANTS; i++) {
    const x = i * BAY;
    const cx = x + BAY / 2;
    if (style === 'shops') {
      const clad = claddings[(i * 3 + 1) % claddings.length];
      const awningCol = awningAccents[i % awningAccents.length];
      const intCol = interiorColors[i % interiorColors.length];
      p.rect(x + 0.1, 0, BAY - 0.2, 3.6, clad, 0.34, 0.95);
      p.rect(x + 0.1, 2.94, BAY - 0.2, 0.66, '#141922', 0.28, 1);
      // Clean dark storefront fascia with subtle restrained warm/cool awning hairline & backlit lettering
      em.rect(x + 0.16, 2.96, BAY - 0.32, 0.04, awningCol, 0.58);
      em.rect(x + 0.16, 3.51, BAY - 0.32, 0.025, awningCol, 0.36);
      for (let u = 0.28; u < BAY - 0.36; u += 0.17) {
        if (rng() < 0.78) {
          const gh = 0.15 + rng() * 0.14;
          em.rect(x + u, 3.10 + (0.30 - gh) * 0.5, 0.095, gh, awningCol, 0.66);
        }
      }
      // Gentle warm downlight wash beneath the storefront awning
      em.gradRect(x + 0.16, 2.66, BAY - 0.32, 0.28, '#000000', '#f7cf92', 0.30);
      const door = i === 2;
      const wy = door ? 0.06 : 0.62;
      const wh = door ? 2.74 : 2.18;
      p.rect(x + 0.28, wy, BAY - 0.56, wh, '#141c26', 0.06, 0.28);
      // Realistic warm backlit retail interior gradient (warm dark floor up to bright ceiling spots)
      em.gradRect(x + 0.30, wy + 0.04, BAY - 0.60, wh - 0.08, '#1e1812', intCol, 0.88);
      em.rect(x + 0.30, wy + wh - 0.11, BAY - 0.60, 0.07, '#fff6e4', 0.80);
      // Subtle warm display shelf lighting & clean dark mullions
      for (const u of door ? [0.9, 1.7] : [0.95, 1.6]) {
        p.rect(x + u, 0.28, 0.05, 2.52, '#222a3a', 0.36, 0.8);
        em.rect(x + u, 0.28, 0.05, 2.52, '#000000', 0.9);
      }
      if (!door) {
        for (let k = 0; k < 5; k++) {
          em.rect(x + 0.42 + k * 0.36, 0.66, 0.18, 0.32 + rng() * 0.60, '#000000', 0.58);
        }
      }
      // Very subtle warm ambient spill onto lower storefront plinth
      em.rect(x + 0.22, 0.14, BAY - 0.44, 0.03, '#d49a55', 0.18);
      p.rect(x + 0.1, 3.6, BAY - 0.2, 0.1, '#58647a', 0.52, 1);
    } else if (style === 'old') {
      if (i === 1) {
        p.arch(cx - 0.85, 0, 1.7, 3.3, 0.45, '#545e72', 0.65, 0.9);
        p.arch(cx - 0.68, 0, 1.36, 3.1, 0.4, '#242d3d', 0.38, 0.35);
        p.rect(cx - 0.02, 0, 0.04, 2.9, '#12161f', 0.55, 0.1);
        for (const u of [-0.52, 0.16]) {
          for (const v of [0.35, 1.55]) {
            p.rect(cx + u, v, 0.36, 0.9, '#2e3a4d', 0.35, 0.55);
          }
        }
        // Warm tungsten carriage entry lamp over archway
        em.rect(cx - 0.36, 3.16, 0.72, 0.055, '#ffdca8', 0.78);
        em.gradRect(cx - 0.52, 2.68, 1.04, 0.46, '#000000', '#e6b36e', 0.28);
      } else {
        const lit = i === 2 || i === 3;
        const groundCol = i === 2 ? '#f7cf92' : '#f4ecd8';
        const groundInt = i === 2 ? 0.78 : 0.62;
        p.rect(cx - 0.74, 0.92, 1.48, 2.14, '#545e72', 0.65, 0.9);
        cyberSash(p, em, cx - 0.6, 1.02, 1.2, 1.92, 3, lit, rng, 'residential', '#252d3c', groundCol, groundInt);
        for (let u = -0.5; u < 0.55; u += 0.15) p.rect(cx + u, 1.02, 0.028, 1.92, IRON, 0.36, 1);
      }
    } else {
      // Warm-gold architectural flood-uplighting rising along colonnade piers & arch reveals (Copacabana Palace, civic halls)
      em.gradRect(i * BAY - 0.30, 0.44, 0.60, 3.32, '#eba948', '#000000', 0.52);
      if (i === 0) em.gradRect(VARIANTS * BAY - 0.30, 0.44, 0.60, 3.32, '#eba948', '#000000', 0.52);
      em.arch(cx - 0.94, 0.50, 1.88, 3.24, 0.94, '#e6a64a', false, 0.20);
      p.arch(cx - 1.0, 0.48, 2.0, 3.32, 1.0, '#5a6478', 0.62, 1);
      p.arch(cx - 0.78, 0.54, 1.56, 3.02, 0.78, '#364054', 0.45, 0.35);
      const lit = i !== 2;
      const col = i === 0 ? '#ffdca8' : i === 1 ? '#f4ecd8' : '#f7cf92';
      const winInt = i === 1 ? 0.74 : 0.84;
      for (const u of [-0.7, 0.05]) {
        p.rect(cx + u, 0.6, 0.65, 1.95, lit ? '#1e242d' : pickRng(CYBER_GLASS, rng), 0.06, 0.2);
        if (lit) em.glowWindow(cx + u + 0.02, 0.62, 0.61, 1.9, col, 3, rng, winInt);
        else em.rect(cx + u + 0.02, 0.62, 0.61, 1.9, '#000000', 0.75);
      }
      p.arch(cx - 0.68, 2.65, 1.36, 0.78, 0.68, lit ? '#1e242d' : pickRng(CYBER_GLASS, rng), 0.06, 0.2);
      if (lit) em.arch(cx - 0.64, 2.67, 1.28, 0.74, 0.64, col, false, winInt);
      else em.arch(cx - 0.64, 2.67, 1.28, 0.74, 0.64, '#000000', false, 0.75);
      p.rect(cx - 0.03, 2.65, 0.06, 0.75, '#364054', 0.45, 0.35);
      em.rect(cx - 0.035, 2.65, 0.07, 0.75, '#000000', 0.92);
    }
  }
  p.rect(0, 0, p.width, style === 'shops' ? 0.12 : 0.45, '#363f50', 0.72, 0.95);
  p.rect(0, GROUND_FLOOR - 0.22, p.width, 0.22, '#626e84', 0.55, 1);
  p.rect(0, GROUND_FLOOR - 0.27, p.width, 0.05, '#232a36', 0.82, 0.45);
  if (style === 'civic') {
    em.gradRect(0, 0.45, p.width, 0.24, '#eba948', '#000000', 0.28);
    em.rect(0, GROUND_FLOOR - 0.30, p.width, 0.045, '#f0be6a', 0.34);
  }
  p.grain(10);
  return p.material({
    emissive: 0xffffff,
    emissiveMap: em.texture(),
    emissiveIntensity: style === 'shops' ? 1.60 : style === 'civic' ? 1.58 : 1.52,
  });
}

function gothic() {
  const rng = makeRng(501);
  const { width, height } = LANCET;
  const p = new Painter(width, height, 160);
  const em = new EmissivePainter(width, height, 64, 512);
  cyberConcrete(p, 0.36, 0.8, 76, rng);
  const cx = width / 2;
  // Warm-gold architectural flood-uplighting rising up gothic piers & lower plinth
  em.gradRect(0, 0.05, 0.76, 4.2, '#eda848', '#000000', 0.50);
  em.gradRect(width - 0.52, 0.05, 0.52, 4.2, '#eda848', '#000000', 0.38);
  em.gradRect(cx - 1.2, 0.85, 2.4, 1.35, '#e6a446', '#000000', 0.28);
  p.arch(cx - 1.25, 1.1, 2.5, 7.1, 2.1, '#60697d', 0.68, 1, true);
  p.arch(cx - 1.05, 1.2, 2.1, 6.75, 1.9, '#363e4e', 0.78, 0.4, true);
  p.arch(cx - 0.92, 1.3, 1.84, 6.5, 1.75, '#162238', 0.1, 0.2, true);
  // Refined classic candlelit stained glass (warm amber-gold + deep royal sapphire & muted crimson accents)
  em.arch(cx - 0.88, 1.34, 1.76, 6.42, 1.7, '#284a8c', true, 0.78);
  for (const u of [-0.48, 0.04]) {
    p.arch(cx + u - 0.36, 1.3, 0.8, 4.9, 0.7, '#1b2640', 0.1, 0.25, true);
    em.arch(cx + u - 0.34, 1.36, 0.76, 4.78, 0.66, u < 0 ? '#2f589e' : '#8f2c3a', true, 0.84);
    em.rect(cx + u - 0.28, 2.05, 0.64, 2.75, '#f5c260', 0.68);
  }
  for (const u of [-0.94, -0.05, 0.84]) {
    p.rect(cx + u, 1.3, 0.1, 4.6, '#50596c', 0.72, 0.8);
    em.rect(cx + u, 1.3, 0.1, 4.6, '#000000', 0.95);
  }
  p.shape('#545e72', 0.7, 0.8, (c) => { c.arc(cx, 6.45, 0.52, 0, 7); });
  p.shape('#1a223a', 0.1, 0.25, (c) => { c.arc(cx, 6.45, 0.4, 0, 7); });
  em.shape('#962e3c', (c) => { c.arc(cx, 6.45, 0.40, 0, 7); }, 0.92);
  em.shape('#2c549c', (c) => { c.arc(cx, 6.45, 0.23, 0, 7); }, 0.90);
  em.shape('#ffd678', (c) => { c.arc(cx, 6.45, 0.10, 0, 7); }, 0.96);
  for (let a = 0; a < 6; a++) {
    p.shape('#545e72', 0.72, 0.8, (c) => c.arc(cx + Math.cos(a * 1.047) * 0.3, 6.45 + Math.sin(a * 1.047) * 0.3, 0.06, 0, 7));
  }
  p.rect(0, 0.75, width, 0.16, '#626c80', 0.66, 1);
  p.rect(0, height - 0.45, width, 0.45, '#5b6578', 0.66, 0.95);
  em.rect(0, height - 0.50, width, 0.065, '#e8ae52', 0.30);
  for (let u = 0.1; u < width; u += 0.4) p.arch(u, height - 0.4, 0.24, 0.3, 0.12, '#343c4c', 0.76, 0.35, true);
  p.rect(0, 0, 0.35, height, '#586276', 0.68, 1);
  p.rect(0.35, 0, 0.05, height, '#2d3442', 0.78, 0.4);
  p.grain(12);
  return p.material({ emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.58 });
}

export const WEST_FRONT = { width: 43, height: 69, shoulder: 45 };

/** The cathedral's west front in nocturnal floodlit stone with refined classic stained-glass rose window */
function westFront() {
  const rng = makeRng(502);
  const { width: W, height: H, shoulder } = WEST_FRONT;
  const p = new Painter(W, H, 36);
  const em = new EmissivePainter(W, H, 12, 512);
  cyberConcrete(p, 0.6, 1.4, 78, rng);
  const [light, dark, glass] = ['#636d82', '#303746', '#141c2c'];
  const mid = W / 2;
  const centres = [W * 0.19, mid, W * 0.81];

  // Portals bathed in monumental warm-gold architectural flood-uplighting
  centres.forEach((c, k) => {
    const [w, h] = k === 1 ? [10.6, 15.6] : [8.8, 14.2];
    em.arch(c - w * 0.49, 0.1, w * 0.98, h * 0.94, (h - 6.4) * 0.95, '#f0a944', true, 0.32);
    em.gradRect(c - w * 0.46, 0.1, w * 0.92, h * 0.78, '#f5b44c', '#000000', 0.52);
    for (let i = 0; i < 7; i++) {
      const s = 1 - i * 0.075;
      p.arch(c - (w * s) / 2, 0, w * s, h - i * 0.75, (h - 6.4) * s, i % 2 ? '#3d4658' : light, 0.7, 1 - i * 0.12, true);
    }
    const iw = w * 0.5;
    p.arch(c - iw / 2, 5.6, iw, h * 0.32, h * 0.26, '#4c566a', 0.72, 0.3, true);
    for (let i = 0; i < 7; i++) p.rect(c - iw * 0.4 + (i * iw * 0.8) / 7, 5.8, iw * 0.07, 1.1, dark, 0.78, 0.25);
    p.rect(c - iw / 2, 0, iw, 5.4, '#241e26', 0.55, 0.1);
    p.rect(c - 0.22, 0, 0.44, 5.5, light, 0.7, 0.6);
    // Warm golden candlelit uplight inside cathedral portals
    em.gradRect(c - iw * 0.46, 0.15, iw * 0.92, 5.2, '#f8be5c', '#1a0e06', 0.74);
    em.rect(c - 0.22, 0, 0.44, 5.5, '#000000', 0.55);
    for (const u of [-0.25, 0.25]) {
      p.shape('#14171f', 0.45, 0.2, (x) => {
        for (let y = 1; y < 5; y += 1.3) x.rect(c + u * iw - iw * 0.18, y, iw * 0.36, 0.1);
      });
    }
    for (const s of [-1, 1]) {
      for (let i = 0; i < 4; i++) p.rect(c + s * (iw / 2 + 0.35 + i * 0.5) - 0.15, 2.4, 0.3, 2.9, dark, 0.78, 0.35);
    }
  });

  // Gallery of kings: warm architectural stone ledge graze & warm-gold backlit statue niches
  p.rect(0, 17.2, W, 0.5, light, 0.68, 1);
  em.rect(0.8, 17.68, W - 1.6, 0.28, '#f0b95c', 0.42);
  const kings = 28;
  for (let i = 0; i < kings; i++) {
    const x = 1 + (i * (W - 2)) / kings;
    p.arch(x + 0.12, 17.9, 1.22, 4.3, 0.6, dark, 0.8, 0.2);
    em.gradRect(x + 0.16, 17.95, 1.14, 4.1, '#f2b04c', '#1c120a', 0.54);
    p.rect(x + 0.45, 18, 0.56, 2.9, '#555f74', 0.72, 0.7);
    p.shape('#555f74', 0.72, 0.75, (c) => c.arc(x + 0.73, 21.15, 0.26, 0, 7));
    em.rect(x + 0.48, 18.0, 0.50, 2.85, '#000000', 0.62);
  }
  const balustrade = (x: number, y: number, w: number) => {
    p.rect(x, y, w, 0.3, light, 0.68, 1);
    p.rect(x, y + 0.3, w, 1.0, dark, 0.8, 0.3);
    for (let u = 0.1; u < w; u += 0.55) p.rect(x + u, y + 0.3, 0.2, 1.0, light, 0.68, 0.9);
    p.rect(x, y + 1.3, w, 0.25, light, 0.68, 1);
  };
  balustrade(0, 22.8, W);

  // Iconic classic Notre-Dame rose window & twin stained-glass lancets (candlelit gold, deep sapphire, muted crimson)
  const [ry, rr] = [31, 5.2];
  const disc = (r: number, color: string, rough: number, relief: number) => p.shape(color, rough, relief, (c) => c.arc(mid, ry, r, 0, 7));
  p.arch(mid - 6.4, 25, 12.8, 12.2, 6.1, '#586276', 0.7, 0.85);
  disc(rr + 0.5, light, 0.68, 1);
  disc(rr, glass, 0.1, 0.2);
  em.shape('#284a8c', (c) => c.arc(mid, ry, rr - 0.08, 0, 7), 0.84);
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    p.shape(light, 0.7, 0.8, (c) => {
      const [x, y, u, v] = [Math.cos(a), Math.sin(a), -Math.sin(a) * 0.09, Math.cos(a) * 0.09];
      const r0 = i % 2 ? 2.7 : 0.8;
      c.moveTo(mid + x * r0 + u, ry + y * r0 + v);
      c.lineTo(mid + x * rr + u, ry + y * rr + v);
      c.lineTo(mid + x * rr - u, ry + y * rr - v);
      c.lineTo(mid + x * r0 - u, ry + y * r0 - v);
    });
    const petalCol = ['#2e58a4', '#9c303e', '#f4c05c'][i % 3];
    p.shape(petalCol, 0.12, 0.2, (c) => c.arc(mid + Math.cos(a + 0.13) * 4.4, ry + Math.sin(a + 0.13) * 4.4, 0.42, 0, 7));
    em.shape(petalCol, (c) => c.arc(mid + Math.cos(a + 0.13) * 4.4, ry + Math.sin(a + 0.13) * 4.4, 0.52, 0, 7), 0.92);
  }
  for (const r of [2.7, 0.8]) {
    disc(r + 0.1, light, 0.7, 0.8);
    disc(r - 0.1, r > 1 ? glass : '#8f2b38', 0.1, 0.2);
  }
  em.shape('#96303d', (c) => c.arc(mid, ry, 2.55, 0, 7), 0.84);
  em.shape('#e8ad4a', (c) => c.arc(mid, ry, 1.65, 0, 7), 0.72);
  em.shape('#ffd678', (c) => c.arc(mid, ry, 0.90, 0, 7), 0.96);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    p.shape(light, 0.7, 0.8, (c) => c.ellipse(mid + Math.cos(a) * 1.7, ry + Math.sin(a) * 1.7, 0.95, 0.07, a, 0, 7));
    em.shape('#000000', (c) => c.ellipse(mid + Math.cos(a) * 1.7, ry + Math.sin(a) * 1.7, 0.95, 0.09, a, 0, 7), 0.88);
  }
  for (const c of [centres[0], centres[2]]) {
    p.arch(c - 4.1, 25, 8.2, 11.6, 4.4, light, 0.7, 1, true);
    p.arch(c - 3.7, 25, 7.4, 11, 4.1, '#4a5468', 0.72, 0.5, true);
    for (const u of [-3.2, 0.3]) {
      p.arch(c + u, 25, 2.9, 7.4, 2.1, glass, 0.14, 0.15, true);
      em.arch(c + u + 0.15, 25.15, 2.6, 7.1, 1.95, u < 0 ? '#2c5398' : '#942e3c', true, 0.84);
      em.rect(c + u + 0.4, 26.2, 2.1, 3.4, '#f5c25e', 0.58);
    }
    p.shape(glass, 0.14, 0.15, (x) => x.arc(c, 33.4, 0.95, 0, 7));
    em.shape('#ffd272', (x) => x.arc(c, 33.4, 0.94, 0, 7), 0.94);
  }

  // Open arcade with classic warm golden-amber architectural backlighting
  p.rect(0, 37.6, W, 0.45, light, 0.68, 1);
  p.rect(0, 38.05, W, 5.3, '#2c3342', 0.8, 0.2);
  for (let i = 0; i < 26; i++) {
    const x = (i * W) / 26;
    p.arch(x + 0.22, 38.05, W / 26 - 0.44, 5.0, 0.9, '#1a202c', 0.82, 0.1, true);
    em.arch(x + 0.24, 38.12, W / 26 - 0.48, 4.85, 0.86, i % 2 === 0 ? '#eba84a' : '#d6943c', true, 0.44);
    p.rect(x - 0.13, 38.05, 0.26, 4.4, light, 0.68, 1);
  }
  p.rect(0, 42.6, W, 0.7, '#586276', 0.7, 0.9);
  balustrade(0, 43.3, W);

  // Belfries with dramatic golden-amber architectural interior glow & warm crown flood-graze
  for (const c of [centres[0], centres[2]]) {
    for (const u of [-4.2, 0.35]) {
      for (let i = 0; i < 4; i++) {
        p.arch(c + u + i * 0.32, shoulder + 2 + i * 0.2, 3.85 - i * 0.64, 17.6 - i * 0.7, 3.4 - i * 0.4, i % 2 ? '#434d60' : light, 0.7, 1 - i * 0.2, true);
      }
      p.arch(c + u + 1.05, shoulder + 2.8, 1.75, 14.7, 2, '#10141c', 0.65, 0, true);
      em.gradRect(c + u + 1.12, shoulder + 3.0, 1.61, 13.6, '#f2a944', '#22140a', 0.58);
      for (let y = shoulder + 4; y < shoulder + 15; y += 1.1) {
        p.rect(c + u + 1.05, y, 1.75, 0.3, '#2d3544', 0.65, 0.2);
        em.rect(c + u + 1.05, y, 1.75, 0.28, '#000000', 0.76);
      }
    }
    p.rect(c - 8.2, H - 4, 16.4, 0.5, light, 0.68, 1);
    em.rect(c - 8.0, H - 4.05, 16.0, 0.28, '#f0bc62', 0.40);
    balustrade(c - 8.2, H - 1.6, 16.4);
  }
  // Buttresses with warm-gold architectural flood-uplighting rising up all 4 vertical piers
  for (const x of [0, W * 0.335 - 1.3, W * 0.665 - 1.3, W - 2.6]) {
    for (const [y0, y1] of [[0, 17.2], [24.4, 37.6], [shoulder, H - 4]]) {
      p.rect(x, y0, 2.6, y1 - y0, '#5a6478', 0.72, 1);
      p.rect(x + 2.6, y0, 0.12, y1 - y0, '#2c3342', 0.78, 0.3);
      for (let y = y0 + 0.6; y < y1; y += 0.6) p.rect(x, y, 2.6, 0.04, '#3c4456', 0.8, 0.8);
      p.arch(x + 0.7, y0 + (y1 - y0) * 0.45, 1.2, 3.4, 0.9, '#3e4758', 0.74, 0.5, true);
      em.gradRect(x + 0.18, y0, 2.24, Math.min(11.5, (y1 - y0) * 0.72), '#f0b04c', '#000000', 0.44);
    }
  }
  p.grain(10);
  return p.material({ emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.68 }, 5);
}

function stone() {
  const rng = makeRng(611);
  const p = new Painter(4, 4, 170);
  cyberConcrete(p, 0.5, 1.2, 74, rng);
  p.grain(14);
  return p.material();
}

/** Rain-slicked nocturnal French slate roof with lead flashing seams, wetness variation & attic skylights */
function slate() {
  const rng = makeRng(612);
  const W = 6, H = 6;
  const p = new Painter(W, H, 85);
  const em = new EmissivePainter(W, H, 42, 256);
  p.rect(0, 0, W, H, '#1b2130', 0.34, 0.35);
  const rows = 24;
  const cols = 16;
  const rh = H / rows;
  const cw = W / cols;
  for (let k = 0; k < rows; k++) {
    const off = (k % 2) * cw * 0.5;
    for (let i = -1; i <= cols; i++) {
      const wet = rng();
      const v = 36 + rng() * 22;
      const r = wet < 0.32 ? 0.16 + rng() * 0.08 : 0.28 + rng() * 0.16;
      p.rect(i * cw + off + 0.01, k * rh + 0.012, cw - 0.02, rh - 0.018, `rgb(${v} ${v + 6} ${v + 18})`, r, 0.65 + rng() * 0.12);
    }
  }
  // Subtle zinc lead-flashing rib bands every 3 m so pitched mansards read crisply from 150 m altitude
  for (const fx of [0, 3]) {
    p.rect(fx, 0, 0.08, H, '#485468', 0.22, 0.92);
    p.rect(fx + 0.08, 0, 0.04, H, '#171c28', 0.48, 0.35);
  }
  // Occasional tasteful mansard attic skylight window panes (natural warm tungsten & soft warm-white glow)
  for (const [sx, sy, col] of [[1.15, 2.2, '#f5c782'], [4.25, 4.4, '#ece6d8']] as const) {
    p.rect(sx - 0.08, sy - 0.08, 0.78, 0.66, '#394356', 0.30, 0.92);
    p.rect(sx, sy, 0.62, 0.50, '#132034', 0.08, 0.25);
    em.rect(sx + 0.03, sy + 0.03, 0.56, 0.44, col, 0.72);
    em.rect(sx + 0.29, sy + 0.03, 0.04, 0.44, '#000000', 0.85);
    em.rect(sx + 0.03, sy + 0.23, 0.56, 0.035, '#000000', 0.85);
  }
  p.grain(8);
  return p.material({ metalness: 0.26, emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 0.78 }, 2.2);
}

/** High-altitude Night City flat/standing-seam architectural roof deck (12x12 m macro tile):
 * concrete/zinc deck modules, border parapet ribs, dark HVAC/vent silhouettes, wet puddles & penthouse skylights. */
function zinc() {
  const rng = makeRng(613);
  const W = 12, H = 12;
  const p = new Painter(W, H, 42);
  const em = new EmissivePainter(W, H, 22, 256);
  p.rect(0, 0, W, H, '#283040', 0.42, 0.45);

  // Standing-seam zinc / architectural roof deck panels (2 m bays x 3 m slabs) with nocturnal wet variation
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 6; col++) {
      const x = col * 2;
      const y = row * 3;
      const wet = rng() < 0.35;
      const v = 42 + rng() * 18 - (wet ? 8 : 0);
      const rough = wet ? 0.14 + rng() * 0.08 : 0.34 + rng() * 0.18;
      p.rect(x + 0.05, y + 0.05, 1.9, 2.9, `rgb(${v} ${v + 6} ${v + 16})`, rough, 0.52);
      // Standing-seam rib highlight + shadow trough
      p.rect(x, y, 0.06, 3, '#525f76', 0.24, 0.95);
      p.rect(x + 0.06, y, 0.04, 3, '#1a202c', 0.55, 0.32);
    }
    p.rect(0, row * 3, W, 0.07, '#1b2230', 0.62, 0.28);
    p.rect(0, row * 3 + 0.07, W, 0.04, '#4b576d', 0.28, 0.82);
  }

  // Subtle architectural border parapet & drainage gutter channel across the macro tile
  p.rect(0, 0, W, 0.28, '#4a556a', 0.48, 0.92);
  p.rect(0, 0.28, W, 0.10, '#161b26', 0.65, 0.25);
  p.rect(0, 0, 0.26, H, '#465166', 0.48, 0.90);

  // Dark rooftop HVAC mechanical silhouettes, louvered chillers & twin circular exhaust vents
  const drawHvac = (hx: number, hy: number, hw: number, hh: number) => {
    p.rect(hx + 0.12, hy - 0.10, hw, hh, '#121620', 0.72, 0.22); // crisp drop shadow
    p.rect(hx, hy, hw, hh, '#2f3848', 0.38, 0.96);
    p.rect(hx + 0.10, hy + 0.10, hw - 0.20, hh - 0.20, '#222938', 0.44, 0.85);
    for (let u = hx + 0.22; u < hx + hw - 0.22; u += 0.24) {
      p.rect(u, hy + 0.16, 0.09, hh - 0.32, '#141924', 0.60, 0.55);
    }
  };
  drawHvac(1.2, 1.4, 2.2, 1.4);
  drawHvac(7.4, 7.6, 2.4, 1.5);
  // Twin circular exhaust fan ducts
  for (const [vx, vy] of [[4.6, 2.1], [5.5, 2.1], [2.4, 8.6]] as const) {
    p.shape('#3b4558', 0.34, 0.95, (c) => c.arc(vx, vy, 0.38, 0, Math.PI * 2));
    p.shape('#151a24', 0.52, 0.35, (c) => c.arc(vx, vy, 0.24, 0, Math.PI * 2));
  }
  // Conduit pipe run connecting mechanical pods
  p.rect(3.4, 2.0, 1.0, 0.12, '#4c586e', 0.28, 0.88);
  p.rect(6.2, 4.2, 0.12, 3.4, '#4c586e', 0.28, 0.88);

  // Tasteful glowing penthouse skylight squares (natural warm tungsten & soft neutral white with dark mullions)
  const skylights: readonly [number, number, number, number, string][] = [
    [6.6, 1.6, 1.8, 1.2, '#f5c782'],
    [1.6, 5.2, 1.5, 1.3, '#e4ebf2'],
    [8.8, 4.6, 1.6, 1.1, '#ffdca8'],
  ];
  for (const [sx, sy, sw, sh, col] of skylights) {
    p.rect(sx - 0.12, sy - 0.12, sw + 0.24, sh + 0.24, '#48546a', 0.36, 0.95);
    p.rect(sx, sy, sw, sh, '#121d30', 0.08, 0.28);
    em.rect(sx + 0.05, sy + 0.05, sw - 0.10, sh - 0.10, col, 0.82);
    // Dark structural skylight mullions
    em.rect(sx + sw * 0.5 - 0.03, sy, 0.06, sh, '#000000', 0.88);
    em.rect(sx, sy + sh * 0.5 - 0.03, sw, 0.06, '#000000', 0.88);
  }

  p.grain(8);
  return p.material({ metalness: 0.38, emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 0.92 }, 2.4);
}

/** Dark rain-wet nocturnal clay/charcoal tiles with subtle ridge variation & attic skylight glint */
function tiles() {
  const rng = makeRng(614);
  const W = 4, H = 4;
  const p = new Painter(W, H, 128);
  const em = new EmissivePainter(W, H, 48, 256);
  p.rect(0, 0, W, H, '#241e26', 0.48, 0.38);
  for (let k = 0; k < 24; k++) {
    for (let i = 0; i < 16; i++) {
      const v = rng();
      const wet = rng() < 0.30;
      p.rect(
        (i * W) / 15 - (k % 2) * 0.13,
        (k * H) / 24 + 0.012,
        0.24,
        H / 24 - 0.018,
        `rgb(${52 + v * 26} ${38 + v * 18} ${42 + v * 16})`,
        wet ? 0.20 + v * 0.10 : 0.38 + v * 0.16,
        0.7,
      );
    }
  }
  // Subtle warm loft skylight square
  p.rect(1.55, 1.65, 0.72, 0.56, '#363e4e', 0.34, 0.92);
  p.rect(1.63, 1.72, 0.56, 0.42, '#141e30', 0.08, 0.25);
  em.rect(1.66, 1.75, 0.50, 0.36, '#f2c278', 0.62);
  em.rect(1.89, 1.75, 0.04, 0.36, '#000000', 0.86);
  p.grain(8);
  return p.material({ metalness: 0.14, emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 0.72 }, 2.2);
}

/** Batched 3D rooftop mechanical penthouse / AC chiller / stairwell bulkhead architectural material */
function rooftop() {
  const rng = makeRng(619);
  const W = 4, H = 4;
  const p = new Painter(W, H, 128);
  const em = new EmissivePainter(W, H, 48, 256);
  cyberConcrete(p, 0.5, 1.0, 56, rng);
  // Crisp louvered industrial chiller vents & dark mechanical maintenance bays
  for (const lx of [0.35, 2.25]) {
    p.rect(lx, 0.45, 1.35, 1.45, '#1d2432', 0.42, 0.38);
    for (let ly = 0.58; ly < 1.82; ly += 0.14) {
      p.rect(lx + 0.08, ly, 1.19, 0.055, '#3b465b', 0.36, 0.78);
    }
  }
  // Subtle mechanical penthouse clerestory vent / stairwell window glow (warm tungsten & clean utility white)
  p.rect(0.35, 2.55, 3.3, 0.42, '#141e2e', 0.12, 0.25);
  em.rect(0.42, 2.60, 1.45, 0.30, '#f5c47a', 0.66);
  em.rect(2.10, 2.60, 1.48, 0.30, '#dce6f0', 0.58);
  for (let mx = 0.75; mx < 3.5; mx += 0.36) em.rect(mx, 2.60, 0.045, 0.30, '#000000', 0.85);
  // Cap parapet trim at top
  p.rect(0, 3.72, W, 0.28, '#546078', 0.36, 0.98);
  p.grain(8);
  return p.material({ metalness: 0.32, emissive: 0xffffff, emissiveMap: em.texture(), emissiveIntensity: 1.05 }, 2.2);
}

/** Rain-wet obsidian-granite street setts */
function setts() {
  const rng = makeRng(615);
  const p = new Painter(2.4, 2.4, 256);
  p.rect(0, 0, 2.4, 2.4, '#1b1f28', 0.52, 0.2);
  for (let k = 0; k < 16; k++) {
    let x = -rng() * 0.1;
    const first = x;
    while (x < 2.4) {
      const w = 0.13 + rng() * 0.07;
      const v = 42 + rng() * 26;
      const y = k * 0.15 + 0.012;
      const block = (at: number) =>
        p.shape(`rgb(${v} ${v + 4} ${v + 12})`, 0.42, 0.6 + rng() * 0.25, (c) => c.roundRect(at, y, w - 0.018, 0.128, 0.03));
      block(x);
      if (x < 0 || x === first) block(x + 2.4);
      x += w;
    }
  }
  p.grain(18);
  return p.material({ vertexColors: false }, 4);
}

/** Wet dark cyber-granite promenade slabs (Calçadão & plazas) */
function slabs(w: number, h: number, tone: number, cool: number) {
  const rng = makeRng(616);
  const p = new Painter(w * 4, h * 4, 200);
  p.rect(0, 0, w * 4, h * 4, '#161a24', 0.62, 0.28);
  for (let k = 0; k < 4; k++) {
    for (let i = -1; i < 4; i++) {
      // Subtle alternating light/dark mosaic stone rhythm reminiscent of Copacabana's iconic Calçadão!
      const alt = ((i + k) & 1) === 0 ? 10 : -3;
      const v = tone + alt + rng() * 8;
      p.rect((i + (k % 2) * 0.5) * w + 0.008, k * h + 0.008, w - 0.016, h - 0.016, `rgb(${v} ${v + 3} ${v + cool})`, 0.58, 0.72);
    }
  }
  p.grain(12);
  return p.material({ vertexColors: false }, 1.2);
}

/** 100% isotropic fine-grained compacted golden-ochre Portuguese rally gravel/earth (zero directional stripes, zero large coins) */
function gravel() {
  const size = 512;
  const mask = size - 1;
  const rng = makeRng(621);

  // Seamless periodic sin lookup table (exact integer harmonics -> zero tile seams, zero trig in pixel loop)
  const sinT = new Float32Array(size);
  for (let i = 0; i < size; i++) sinT[i] = Math.sin((i * Math.PI * 2) / size);

  // 8 evenly-angled integer wave vectors (isotropic across all road headings) + random phase offsets
  const waves: readonly [number, number, number, number][] = [
    [2, 1, 0.24, Math.floor(rng() * size)],
    [-1, 2, 0.24, Math.floor(rng() * size)],
    [3, -2, 0.16, Math.floor(rng() * size)],
    [2, 4, 0.16, Math.floor(rng() * size)],
    [-5, 3, 0.10, Math.floor(rng() * size)],
    [4, 6, 0.10, Math.floor(rng() * size)],
    [-9, -5, 0.06, Math.floor(rng() * size)],
    [7, -10, 0.06, Math.floor(rng() * size)],
  ];

  const albedo = new Uint8ClampedArray(size * size * 4);
  const rough = new Uint8ClampedArray(size * size * 4);
  const bump = new Uint8ClampedArray(size * size * 4);

  let s = 0x51a7c3d9;
  for (let y = 0, idx = 0; y < size; y++) {
    const wy0 = waves[0][1] * y + waves[0][3];
    const wy1 = waves[1][1] * y + waves[1][3];
    const wy2 = waves[2][1] * y + waves[2][3];
    const wy3 = waves[3][1] * y + waves[3][3];
    const wy4 = waves[4][1] * y + waves[4][3];
    const wy5 = waves[5][1] * y + waves[5][3];
    const wy6 = waves[6][1] * y + waves[6][3];
    const wy7 = waves[7][1] * y + waves[7][3];
    for (let x = 0; x < size; x++, idx += 4) {
      // Smooth isotropic multi-octave earth mottling (~0.4..2.2 m organic ochre & damp clay patches)
      const macro =
        sinT[(waves[0][0] * x + wy0) & mask] * waves[0][2] +
        sinT[(waves[1][0] * x + wy1) & mask] * waves[1][2] +
        sinT[(waves[2][0] * x + wy2) & mask] * waves[2][2] +
        sinT[(waves[3][0] * x + wy3) & mask] * waves[3][2];
      const mid =
        sinT[(waves[4][0] * x + wy4) & mask] * waves[4][2] +
        sinT[(waves[5][0] * x + wy5) & mask] * waves[5][2] +
        sinT[(waves[6][0] * x + wy6) & mask] * waves[6][2] +
        sinT[(waves[7][0] * x + wy7) & mask] * waves[7][2];

      // Crisp fine sand/silt micro-grain per pixel (~9 mm/px on 4.5 m tile)
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      const g1 = ((s >>> 0) * (1 / 4294967296) - 0.5) * 2;
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      const g2 = ((s >>> 0) * (1 / 4294967296) - 0.5) * 2;

      // Blend rich Portuguese terracotta-ochre earth (#785a3a damp -> #94724c compacted -> #a68156 dry dust)
      const t = Math.max(0, Math.min(1, 0.52 + macro * 0.58 + mid * 0.48));
      const grain = g1 * 11;
      albedo[idx] = 120 + t * 46 + grain;
      albedo[idx + 1] = 90 + t * 39 + grain * 0.86;
      albedo[idx + 2] = 58 + t * 28 + grain * 0.72;
      albedo[idx + 3] = 255;

      // Matte nocturnal gravel roughness (0.78..0.96 -> 199..245)
      const rv = Math.max(199, Math.min(245, Math.round(202 + t * 38 + g2 * 7)));
      rough[idx] = rough[idx + 1] = rough[idx + 2] = rv;
      rough[idx + 3] = 255;

      // Smooth continuous micro-relief (no hard ellipse cliffs!)
      const bv = Math.max(24, Math.min(232, Math.round(124 + macro * 26 + mid * 38 + g2 * 18)));
      bump[idx] = bump[idx + 1] = bump[idx + 2] = bv;
      bump[idx + 3] = 255;
    }
  }

  // Scatter ~3,800 fine crushed Minho granite, quartz & terracotta grit chips (0.006..0.022 m = 0.7..2.5 px radius)
  const chips: readonly [number, number, number, number][] = [
    [194, 162, 118, 224], // warm golden quartz speck
    [174, 139, 95, 232],  // bright ochre gravel chip
    [152, 116, 76, 228],  // terracotta-ochre grit
    [140, 128, 112, 214], // pale Minho granite fleck
    [116, 104, 90, 210],  // weathered granite chip
    [94, 70, 46, 206],    // deep damp umber grit
  ];
  for (let i = 0; i < 3800; i++) {
    const cx = rng() * size;
    const cy = rng() * size;
    // Radius 0.68..2.45 px -> 0.006..0.0215 m real crushed road aggregate
    const rad = 0.68 + rng() * rng() * 1.77;
    const [cr, cg, cb, cRough] = chips[i % chips.length];
    const jit = (rng() - 0.5) * 18;
    const tr = Math.max(0, Math.min(255, cr + jit));
    const tg = Math.max(0, Math.min(255, cg + jit * 0.88));
    const tb = Math.max(0, Math.min(255, cb + jit * 0.75));
    const bLift = 14 + rng() * 24;
    const rCeil = Math.ceil(rad);
    const ix0 = Math.floor(cx);
    const iy0 = Math.floor(cy);
    const invR2 = 1 / (rad * rad);
    for (let dy = -rCeil; dy <= rCeil; dy++) {
      const py = (iy0 + dy) & mask;
      const row = py * size;
      const ddy = iy0 + dy + 0.5 - cy;
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        const ddx = ix0 + dx + 0.5 - cx;
        const d2 = (ddx * ddx + ddy * ddy) * invR2;
        if (d2 >= 1) continue;
        const w = (1 - d2) * 0.78;
        const invW = 1 - w;
        const o = (row + ((ix0 + dx) & mask)) * 4;
        albedo[o] = albedo[o] * invW + tr * w;
        albedo[o + 1] = albedo[o + 1] * invW + tg * w;
        albedo[o + 2] = albedo[o + 2] * invW + tb * w;
        const nr = rough[o] * invW + cRough * w;
        rough[o] = rough[o + 1] = rough[o + 2] = nr;
        const nb = Math.min(248, bump[o] + bLift * (1 - d2));
        bump[o] = bump[o + 1] = bump[o + 2] = nb;
      }
    }
  }

  const makeTex = (pixels: Uint8ClampedArray, srgb: boolean) => {
    const t = drawn(size, size, (ctx) => {
      const img = ctx.createImageData(size, size);
      img.data.set(pixels);
      ctx.putImageData(img, 0, 0);
    }, 8);
    if (!srgb) t.colorSpace = THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  };

  const mat = new THREE.MeshStandardMaterial({
    map: makeTex(albedo, true),
    roughnessMap: makeTex(rough, false),
    bumpMap: makeTex(bump, false),
    roughness: 1,
    bumpScale: 1.35,
    vertexColors: false,
    envMapIntensity: 0.42,
  });

  // Lightweight isotropic world-space macro breakup (~8 ALU ops, 0 extra textures) prevents far aerial tiling
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGravelWorldPos;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vec4 gravelWp = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
	gravelWp = batchingMatrix * gravelWp;
#endif
#ifdef USE_INSTANCING
	gravelWp = instanceMatrix * gravelWp;
#endif
vGravelWorldPos = ( modelMatrix * gravelWp ).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGravelWorldPos;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
float gravelDamp = 0.0;
{
	vec2 gp = vGravelWorldPos.xz;
	float gMacro = sin( gp.x * 0.041 + cos( gp.y * 0.037 ) * 1.4 ) * cos( gp.y * 0.047 - sin( gp.x * 0.031 ) * 1.3 );
	float gMid = sin( gp.x * 0.14 - gp.y * 0.12 + gMacro * 1.5 ) * cos( gp.y * 0.15 + gp.x * 0.11 );
	gravelDamp = smoothstep( -0.20, 0.55, gMacro * 0.66 + gMid * 0.34 );
	// Subtle dry golden-ochre dust crests vs slightly deeper damp nocturnal compacted earth
	vec3 gTone = mix( vec3( 1.09, 1.04, 0.96 ), vec3( 0.84, 0.79, 0.72 ), gravelDamp );
	diffuseColor.rgb *= gTone;
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = clamp( mix( roughnessFactor + 0.03, roughnessFactor * 0.88, gravelDamp ), 0.78, 0.96 );`,
      );
  };
  mat.customProgramCacheKey = () => 'rally-gravel-v1';
  return mat;
}

/** Lush nocturnal coastal foliage & palms (deep matte leaves so moonlight never frosts crowns white) */
function leaves() {
  const rng = makeRng(617);
  const map = drawn(256, 256, (ctx) => {
    for (let i = 0; i < 230; i++) {
      const a = rng() * 7;
      const r = Math.sqrt(rng()) * 108;
      const v = rng();
      ctx.fillStyle = `rgb(${18 + v * 20} ${44 + v * 30} ${28 + v * 20})`;
      ctx.beginPath();
      ctx.ellipse(128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 13, 7, rng() * 3.2, 0, 7);
      ctx.fill();
    }
  }, 1);
  return new THREE.MeshStandardMaterial({ map, alphaTest: 0.5, roughness: 0.92, envMapIntensity: 0.4 });
}

/** Cyber gunmetal balcony railing & security fence; u and v in metres */
function rail(spikes: boolean) {
  const map = drawn(256, 256, (ctx) => {
    ctx.fillStyle = ctx.strokeStyle = '#252d3c';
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
  return new THREE.MeshStandardMaterial({ map, transparent: true, alphaTest: 0.03, depthWrite: false, roughness: 0.35, metalness: 0.58, side: THREE.DoubleSide });
}

function ripples() {
  const rng = makeRng(618);
  const size = 256;
  const mask = size - 1;
  const heights = new Float32Array(size * size);
  const k = (2 * Math.PI) / size;
  for (const [a, b, s] of WAVES) {
    const phase = rng() * 6;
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

/** Crisp high-contrast cyber-white/pale-cyan road markings readable at night */
export const PAINT: THREE.MeshStandardMaterialParameters = {
  color: 0xdcf6ff,
  emissive: 0x3ad2f0,
  emissiveIntensity: 0.46,
  roughness: 0.48,
  polygonOffset: true,
  polygonOffsetFactor: -3,
  polygonOffsetUnits: -12,
};

export function cityMaterials() {
  const ground = (base: [number, number, number], spread: number, blotch: number, size: number, roughness = 0.82) =>
    new THREE.MeshStandardMaterial({ map: noiseTexture(base, spread, blotch, 1 / size), roughness });
  const scaled = (m: THREE.MeshStandardMaterial, w: number, h = w) => {
    for (const t of [m.map, m.roughnessMap, m.bumpMap, m.emissiveMap]) t?.repeat.set(1 / w, 1 / h);
    return m;
  };
  const tinted = (m: THREE.MeshStandardMaterial, color: number) => {
    m.color.set(color);
    return m;
  };
  const cobbles = () => enhanceRoadMaterial(tinted(scaled(setts(), 2.4), 0x7c8698), { wetness: 0.85, puddleRoughness: 0.11, dampRoughness: 0.64, neonReflection: 0.75, envMapIntensity: 1.08 });
  const make = {
    'haussmann-upper': () => upper('haussmann'),
    'old-upper': () => upper('old'),
    'civic-upper': () => upper('civic'),
    shops: () => street('shops'),
    'old-ground': () => street('old'),
    'civic-ground': () => street('civic'),
    gothic: () => gothic(),
    'west-front': () => westFront(),
    stone: () => scaled(stone(), 4),
    slate: () => scaled(slate(), 6),
    zinc: () => scaled(zinc(), 12),
    tiles: () => scaled(tiles(), 4),
    rooftop: () => scaled(rooftop(), 4),
    rail: () => rail(false),
    fence: () => rail(true),
    asphalt: () => enhanceRoadMaterial(ground([26, 29, 36], 15, 0.8, 5, 0.6), { wetness: 0.95, puddleRoughness: 0.09, dampRoughness: 0.62, neonReflection: 0.85, envMapIntensity: 1.15 }),
    sett: cobbles,
    kerb: () => ground([62, 68, 80], 18, 1, 3, 0.74),
    walk: () => enhanceRoadMaterial(ground([28, 32, 42], 14, 0.6, 6, 0.72), { wetness: 0.65, puddleRoughness: 0.16, dampRoughness: 0.72, neonReflection: 0.45, envMapIntensity: 0.95 }),
    plaza: () => enhanceRoadMaterial(scaled(slabs(1.1, 0.7, 34, 8), 4.4, 2.8), { wetness: 0.72, puddleRoughness: 0.14, dampRoughness: 0.68, neonReflection: 0.55, envMapIntensity: 1.05 }),
    park: () => scaled(gravel(), 4.5),
    grass: () => ground([24, 46, 34], 28, 3, 12, 0.92),
    lower: cobbles,
    backdrop: () => enhanceCitySkirtMaterial(ground([44, 48, 58], 16, 1, 9, 0.78)),
    base: () => new THREE.MeshStandardMaterial({ color: 0x262b36, roughness: 0.92 }),
    leaves: () => leaves(),
    water: () => enhanceWaterMaterial(new THREE.MeshStandardMaterial({ color: 0x0b1a2d, roughness: 0.11, metalness: 0.05, normalMap: ripples(), normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 1.8 })),
    paint: () => new THREE.MeshStandardMaterial(PAINT),
    hedge: () => ground([26, 52, 38], 45, 2, 3, 0.86),
    ...villageMaterials(),
  };
  const made: { [K in keyof typeof make]?: THREE.MeshStandardMaterial } = {};
  const baseEmissive = new Map<THREE.MeshStandardMaterial, number>();
  let emissiveScale = 1;
  /** Drawn when first asked for: no map needs them all */
  const get = ((name: keyof typeof make) => {
    let mat = made[name];
    if (!mat) {
      mat = made[name] = make[name]();
      if (mat.emissiveMap || name === 'paint') {
        baseEmissive.set(mat, mat.emissiveIntensity);
        if (emissiveScale !== 1) mat.emissiveIntensity = mat.emissiveIntensity * emissiveScale;
      }
    }
    return mat;
  }) as ((name: keyof typeof make) => THREE.MeshStandardMaterial) & {
    setEmissiveScale(scale: number): void;
    dispose(): void;
  };
  get.setEmissiveScale = (scale: number) => {
    emissiveScale = scale;
    for (const [mat, base] of baseEmissive) mat.emissiveIntensity = base * scale;
  };
  get.dispose = () => {
    const textures = new Set<THREE.Texture>();
    for (const mat of Object.values(made)) {
      if (!mat) continue;
      if (mat.map) textures.add(mat.map);
      if (mat.roughnessMap) textures.add(mat.roughnessMap);
      if (mat.bumpMap) textures.add(mat.bumpMap);
      if (mat.normalMap) textures.add(mat.normalMap);
      if (mat.emissiveMap) textures.add(mat.emissiveMap);
      mat.dispose();
    }
    baseEmissive.clear();
    for (const t of textures) t.dispose();
  };
  return get;
}
export type Materials = ReturnType<typeof cityMaterials>;
export type CityMaterial = Parameters<Materials>[0];
