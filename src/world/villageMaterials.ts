import * as THREE from 'three';
import { type Photo, photo, type PhotoOptions } from '../render/photo';
import { enhanceTerrainMaterial, enhanceWaterMaterial } from '../render/shaders';
import type { Finish } from './cityGround';
import { noiseTexture } from './kit';
import { ashlar, GLASS, IRON, Painter, pick, sash } from './painter';

/** Village fronts: tinted render or bare rubble, louvred shutters, stone frames. */
export const V = { bay: 2.7, floor: 2.8, ground: 3, attic: 1.5, variants: 4, church: { width: 5, height: 10 }, hall: { bay: 2.9, floor: 4 } };

const FRAME = '#d3c8b0';
const { bay: B, floor: F, ground: G, variants: N } = V;

/** Render, light enough to take any colour */
function render(p: Painter) {
  p.part = 1;
  p.rect(0, 0, p.width, p.height, '#efece6', 0.96, 0.7);
  for (let i = 0; i < p.width * p.height * 2.2; i++) {
    const v = 226 + Math.random() * 22;
    const [x, y] = [Math.random() * p.width, Math.random() * p.height];
    p.shape(`rgb(${v} ${v - 1} ${v - 4} / 0.35)`, 0.96, 0.68 + Math.random() * 0.05, (c) => c.ellipse(x, y, 0.2 + Math.random() * 0.5, 0.1 + Math.random() * 0.4, Math.random() * 3, 0, 7));
  }
}

/** Field stones of all sizes in lime mortar */
function rubble(p: Painter, tone = 0, part: 0 | 1 = 1) {
  p.part = part;
  p.rect(0, 0, p.width, p.height, '#c2b08f', 0.97, 0.45);
  for (let y = 0; y < p.height - 0.02; ) {
    const h = Math.min(0.13 + Math.random() * 0.13, p.height - y);
    for (let x = -Math.random() * 0.2; x < p.width; ) {
      const w = 0.16 + Math.random() * 0.3;
      const v = 128 + tone + Math.random() * 52;
      const warm = pick([4, 12, 22, 30]);
      const j = () => (Math.random() - 0.5) * 0.045;
      p.shape(`rgb(${v + warm} ${v} ${v - warm * 1.1})`, 0.93, 0.62 + Math.random() * 0.3, (c) => {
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
  p.rect(x, y, w, h, '#f4f4f4', 0.7, 0.95);
  for (let k = 0.09; k < h - 0.08; k += 0.065) if (Math.abs(k - h / 2) > 0.06) p.rect(x + 0.05, y + k, w - 0.1, 0.022, '#a6a6a6', 0.8, 0.75);
  p.part = 0;
  p.rect(x - 0.01, y, 0.015, h, '#5a554c', 0.9, 0.6);
}

function stoneFrame(p: Painter, x: number, y: number, w: number, h: number) {
  p.part = 0;
  p.rect(x - 0.13, y - 0.04, w + 0.26, h + 0.2, FRAME, 0.93, 0.85);
  p.rect(x - 0.2, y - 0.13, w + 0.4, 0.11, '#ddd3bd', 0.9, 1);
  p.rect(x - 0.2, y - 0.16, w + 0.4, 0.03, '#8d8472', 0.95, 0.5);
}

function windowAt(p: Painter, cx: number, y: number, w: number, h: number, shut: number, bars = false) {
  stoneFrame(p, cx - w / 2, y, w, h);
  if (shut < 0.12) {
    for (const s of [0, 1]) louvres(p, cx - w / 2 + (s * w) / 2, y, w / 2, h);
    return;
  }
  sash(p, cx - w / 2, y, w, h, 3, pick(['#efeee8', '#efeee8', '#8a6a4c']));
  if (bars) for (let u = 0.1; u < w; u += 0.13) p.rect(cx - w / 2 + u, y, 0.025, h, IRON, 0.5, 1);
  else for (const s of [-1, 1]) louvres(p, cx + s * (w / 2 + 0.1 + w / 4) - w / 4, y - 0.02, w / 2, h + 0.04);
  if (!bars && shut > 0.75) {
    p.part = 0;
    p.rect(cx - w / 2, y + 0.42, w, 0.035, IRON, 0.5, 1);
    for (let u = 0.04; u < w; u += 0.12) p.rect(cx - w / 2 + u, y, 0.02, 0.42, IRON, 0.5, 1);
  }
}

function upper(wall: (p: Painter) => void) {
  const p = new Painter(B * N, F * N);
  wall(p);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) windowAt(p, (i + 0.5) * B, j * F + 0.72, 0.94, 1.55, Math.random());
  p.grain(12);
  return p.material();
}

/** The low storey under the eaves, with small square openings */
function attic(wall: (p: Painter) => void) {
  const p = new Painter(B * N, V.attic);
  wall(p);
  for (let i = 0; i < N; i++) {
    stoneFrame(p, (i + 0.5) * B - 0.28, 0.5, 0.56, 0.56);
    p.rect((i + 0.5) * B - 0.28, 0.5, 0.56, 0.56, pick(GLASS), 0.12, 0.2);
    p.rect((i + 0.5) * B - 0.02, 0.5, 0.04, 0.56, '#d8d6ce', 0.6, 0.4);
  }
  p.grain(12);
  return p.material();
}

const boards = (p: Painter, x: number, y: number, w: number, h: number, size: number) => {
  for (let u = 0; u < w - 0.01; u += size) p.rect(x + u, y, 0.018, h, '#8d8d8d', 0.7, 0.3);
};

function ground(wall: (p: Painter) => void) {
  const p = new Painter(B * N, G);
  wall(p);
  p.part = 0;
  p.rect(0, 0, p.width, 0.38, '#a79f8f', 0.96, 0.8);
  const at = (i: number) => (i + 0.5) * B;
  // An arched carriage door, a house door, a garage and a barred window
  p.arch(at(0) - 1.12, 0, 2.24, 2.85, 0.95, '#cbbfa5', 0.93, 0.95);
  for (let a = 0.2; a < 3; a += 0.36) p.rect(at(0) + Math.cos(a) * 1.04 - 0.01, 1.9 + Math.sin(a) * 0.88, 0.02, 0.12, '#8f856f', 0.95, 0.5);
  p.part = 2;
  p.arch(at(0) - 0.9, 0, 1.8, 2.6, 0.75, '#e6e6e6', 0.7, 0.3);
  boards(p, at(0) - 0.9, 0, 1.8, 2.1, 0.18);
  p.part = 0;
  p.rect(at(0) - 0.015, 0, 0.03, 2.55, '#1a1613', 0.8, 0.05);
  stoneFrame(p, at(1) - 0.48, 0.02, 0.96, 2.35);
  p.part = 2;
  p.rect(at(1) - 0.46, 0, 0.92, 2.02, '#ececec', 0.6, 0.35);
  for (const y of [0.25, 1.1]) p.rect(at(1) - 0.32, y, 0.64, 0.65, '#cfcfcf', 0.6, 0.5);
  p.part = 0;
  p.rect(at(1) - 0.42, 2.06, 0.84, 0.26, pick(GLASS), 0.1, 0.25);
  p.rect(at(1) + 0.3, 1.0, 0.05, 0.05, '#c9b26a', 0.3, 0.8);
  p.rect(at(2) - 1.2, 0, 2.4, 2.35, FRAME, 0.93, 0.85);
  p.part = 2;
  p.rect(at(2) - 1.08, 0, 2.16, 2.18, '#e9e9e9', 0.65, 0.35);
  boards(p, at(2) - 1.08, 0, 2.16, 2.18, 0.15);
  windowAt(p, at(3), 0.95, 0.86, 1.25, 0.5, true);
  p.part = 0;
  p.rect(at(3) + 0.72, 1.0, 0.3, 0.42, '#cfcdc4', 0.6, 0.95); // meter box
  p.grain(12);
  return p.material();
}

function shops() {
  const p = new Painter(B * N, G + 0.3);
  render(p);
  for (let i = 0; i < N; i++) {
    const x = i * B + 0.1;
    const w = B - 0.2;
    p.part = 2;
    p.rect(x, 0, w, 2.95, '#e2e2e2', 0.5, 0.9);
    p.rect(x, 2.4, w, 0.55, '#f6f6f6', 0.45, 1);
    p.part = 0;
    const ink = pick(['#2b2b2b', '#f3f1ea', '#6d1f22', '#d6b65a']);
    for (let u = 0.35; u < w - 0.5; u += 0.17) if (Math.random() < 0.82) p.rect(x + u, 2.56, 0.1, 0.12 + Math.random() * 0.12, ink, 0.5, 1);
    if (i % 2) p.rect(x + 0.12, 0.05, 0.85, 2.2, pick(GLASS), 0.06, 0.3);
    p.rect(x + (i % 2 ? 1.08 : 0.14), 0.5, i % 2 ? w - 1.2 : w - 0.28, 1.78, pick(GLASS), 0.06, 0.3);
    for (let k = 0; k < 5; k++) p.rect(x + (i % 2 ? 1.15 : 0.25) + k * (i % 2 ? 0.24 : 0.4), 0.53, 0.14, 0.2 + Math.random() * 0.6, pick(['#b98b5a', '#c9c2ae', '#8a3f3a', '#6f8a6a', '#e4dcc8']), 0.4, 0.3);
  }
  p.rect(0, 0, p.width, 0.14, '#8f897d', 0.95, 0.9);
  p.grain(10);
  return p.material();
}

/** Houses since the war: smooth render, wide windows with roller shutters */
function villa() {
  const p = new Painter(3.2 * N, F * 2);
  render(p);
  for (let j = 0; j < 2; j++) {
    for (let i = 0; i < N; i++) {
      const cx = (i + 0.5) * 3.2;
      const y = j * F;
      const door = (i + j) % 4 === 2;
      const [w, h, sill] = door ? [1.9, 2.15, 0.06] : [1.3, 1.2, 0.95];
      p.part = 0;
      p.rect(cx - w / 2 - 0.06, y + sill - 0.07, w + 0.12, 0.07, '#e4e0d6', 0.9, 1);
      sash(p, cx - w / 2, y + sill, w, h, 1, '#f5f5f2');
      p.part = 2;
      const down = Math.random() < 0.35 ? 0.4 + Math.random() * 0.5 : 0.14;
      p.rect(cx - w / 2, y + sill + h * (1 - down), w, h * down, '#f7f7f7', 0.6, 0.5);
      for (let k = h * (1 - down); k < h; k += 0.055) p.rect(cx - w / 2, y + sill + k, w, 0.012, '#bdbdbd', 0.7, 0.35);
    }
  }
  p.grain(9);
  return p.material();
}

function shed() {
  const p = new Painter(4, 4, 128);
  p.part = 1;
  p.rect(0, 0, 4, 4, '#dfe1e2', 0.55, 0.6);
  for (let x = 0; x < 4; x += 0.25) {
    p.rect(x, 0, 0.1, 4, '#f3f4f4', 0.5, 0.9);
    p.rect(x + 0.1, 0, 0.025, 4, '#a9adaf', 0.6, 0.3);
  }
  p.grain(6);
  return p.material({ metalness: 0.1 });
}

function church() {
  const { width, height } = V.church;
  const p = new Painter(width, height, 130);
  rubble(p, -6, 0);
  const cx = width / 2;
  const cut = (x: number, y: number, w: number, h: number) => {
    for (let v = 0; v < h; v += 0.42) p.rect(x - (Math.round(v / 0.42) % 2) * 0.16, y + v, w + (Math.round(v / 0.42) % 2) * 0.32, 0.4, `rgb(${198 + Math.random() * 18} ${184 + Math.random() * 12} ${158 + Math.random() * 10})`, 0.92, 0.9);
  };
  cut(cx - 0.95, 2.6, 1.9, 4.6);
  p.arch(cx - 1, 2.6, 2, 5.5, 1.5, '#d2c5aa', 0.92, 0.92, true);
  p.arch(cx - 0.68, 2.9, 1.36, 4.85, 1.2, '#8c8069', 0.92, 0.4, true);
  p.arch(cx - 0.58, 3, 1.16, 4.65, 1.1, '#252932', 0.2, 0.15, true);
  p.rect(cx - 0.05, 3, 0.1, 3.7, '#cdc0a5', 0.92, 0.7);
  for (let y = 3.5; y < 6.6; y += 0.55) p.rect(cx - 0.58, y, 1.16, 0.03, '#4b4a48', 0.6, 0.3);
  p.rect(0, 0, width, 0.7, '#a2967f', 0.95, 0.95);
  p.rect(0, height - 0.4, width, 0.4, '#cbbd9f', 0.92, 1);
  p.grain(14);
  return p.material();
}

/** Neo-Gothic town hall in pale cut stone: cross windows under drip moulds, pointed doors below */
function hall(street: boolean) {
  const { bay, floor } = V.hall;
  const p = new Painter(bay * N, street ? floor : floor * 2, 100);
  p.part = 0;
  ashlar(p, 0.36, 0.85, '#c3b697');
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < (street ? 1 : 2); j++) {
      const cx = (i + 0.5) * bay;
      const y = j * floor;
      if (street) {
        for (let k = 0; k < 4; k++) p.arch(cx - 1.05 + k * 0.1, 0, 2.1 - k * 0.2, 3.35 - k * 0.12, 1.15, k % 2 ? '#a99c80' : '#f1e8d2', 0.9, 1 - k * 0.2, true);
        p.arch(cx - 0.66, 0, 1.32, 2.9, 0.95, i === 1 ? '#4a3425' : '#2a3036', i === 1 ? 0.7 : 0.12, 0.2, true);
        p.rect(cx - 0.03, 0, 0.06, 2.8, '#cbbfa3', 0.9, 0.5);
      } else {
        p.rect(cx - 0.92, y + 0.7, 1.84, 2.75, '#f3ead5', 0.9, 0.9);
        for (const u of [-0.72, 0.06]) for (const [v, h] of [[0.85, 1.35], [2.32, 0.85]]) p.rect(cx + u, y + v, 0.66, h, pick(GLASS), 0.1, 0.15);
        p.rect(cx - 1.08, y + 3.42, 2.16, 0.16, '#f9f1de', 0.9, 1);
        p.rect(cx - 1.08, y + 3.36, 2.16, 0.06, '#8f856d', 0.9, 0.3);
        for (const s of [-1.08, 0.94]) p.rect(cx + s, y + 2.95, 0.14, 0.5, '#f9f1de', 0.9, 1);
        p.rect(cx - 1, y + 0.55, 2, 0.15, '#f9f1de', 0.9, 1);
        for (let u = -0.8; u < 0.8; u += 0.4) p.arch(cx + u + 0.03, y + 0.05, 0.3, 0.42, 0.18, '#aea186', 0.9, 0.45, true);
      }
    }
    p.rect(i * bay - 0.12, 0, 0.24, p.height, '#f4ebd6', 0.9, 1);
  }
  p.rect(0, p.height - 0.2, p.width, 0.2, '#f7efdc', 0.9, 1);
  p.grain(12);
  return p.material();
}

/** Half-round clay tiles, light enough to take the roof's own colour */
function canal() {
  const p = new Painter(1.6, 1.6, 300);
  p.rect(0, 0, 1.6, 1.6, '#7d6a5e', 0.95, 0.05);
  for (let k = 0; k < 4; k++) {
    for (let i = 0; i < 8; i++) {
      const [x, y, v] = [i * 0.2, k * 0.4, 196 + Math.random() * 52];
      for (let s = 0; s < 6; s++) {
        const lit = Math.sin(((s + 0.5) / 6) * Math.PI);
        const c = v * (0.72 + 0.28 * lit);
        p.rect(x + 0.02 + s * 0.026, y + 0.03, 0.027, 0.37, `rgb(${c} ${c * 0.93} ${c * 0.88})`, 0.93, 0.25 + 0.7 * lit);
      }
      p.rect(x + 0.02, y, 0.16, 0.035, '#5b4a40', 0.95, 0.1);
    }
  }
  p.grain(26);
  return p.material({}, 3);
}

/** Interlocking clay tiles, as made since 1850 */
function tile() {
  const p = new Painter(2, 2, 256);
  p.rect(0, 0, 2, 2, '#6d5a50', 0.95, 0.1);
  for (let k = 0; k < 6; k++) for (let i = 0; i < 9; i++) {
    const [x, y, v] = [(i * 2) / 9, k / 3, 200 + Math.random() * 46];
    p.rect(x + 0.006, y + 0.012, 0.21, 0.32, `rgb(${v} ${v * 0.94} ${v * 0.9})`, 0.92, 0.55);
    for (const u of [0.03, 0.12]) p.rect(x + u, y + 0.03, 0.05, 0.3, `rgb(${v * 1.03} ${v * 0.97} ${v * 0.93})`, 0.92, 0.95);
  }
  p.grain(22);
  return p.material({}, 3);
}

/** What a wall can be made of, besides smooth render */
const FINISH: Record<Finish, [Photo, PhotoOptions]> = {
  roughcast: ['roughcast', { loose: true, colour: 0.45, relief: 0.9 }],
  limewash: ['limewash', { loose: true, colour: 0.7, relief: 0.6 }],
  worn: ['worn', { loose: true, colour: 0.7, relief: 0.8 }],
  granite: ['granite', {}],
  ashlar: ['ashlar', {}],
  brick: ['brick', {}],
  planks: ['planks', {}],
};

/** Setts laid in overlapping fans */
function fan() {
  const p = new Painter(3, 3, 230);
  p.rect(0, 0, 3, 3, '#4c4a47', 0.95, 0.2);
  for (let row = 5; row >= -2; row--) {
    for (let col = -1; col <= 2; col++) {
      const [cx, cy] = [(col + (row & 1 ? 0.5 : 0)) * 1.5, row * 0.75];
      p.shape('#4c4a47', 0.95, 0.2, (c) => c.arc(cx, cy, 1.06, 0, Math.PI));
      for (let r = 1; r > 0.1; r -= 0.125) {
        const n = Math.max(2, Math.round((Math.PI * r) / 0.125));
        for (let i = 0; i < n; i++) {
          // The same stone wherever the pattern repeats
          const seed = Math.sin(((row + 8) % 4) * 91.7 + ((col + 4) % 2) * 37.3 + r * 611 + i * 12.9) * 43758.5;
          const v = 104 + (seed - Math.floor(seed)) * 46;
          const [a0, a1] = [(i / n) * Math.PI + 0.02 / r, ((i + 1) / n) * Math.PI - 0.0];
          p.shape(`rgb(${v + 4} ${v} ${v - 5})`, 0.8, 0.6 + (v - 104) / 160, (c) => {
            c.arc(cx, cy, r, a0, a1);
            c.arc(cx, cy, r - 0.107, a1, a0, true);
          });
        }
      }
    }
  }
  p.grain(22);
  return p.material({ vertexColors: false }, 4);
}

function plain(size: number, draw: (p: Painter) => void) {
  const p = new Painter(size, size, 200);
  draw(p);
  p.grain(12);
  return p.material();
}

export function villageMaterials() {
  const per = (m: THREE.MeshStandardMaterial, size: number) => {
    for (const t of [m.map, m.roughnessMap, m.bumpMap]) t?.repeat.set(1 / size, 1 / size);
    if (m.map) m.map.userData.tile = [size, size];
    return m;
  };
  const front = (h: number): PhotoOptions => ({ bay: [B, h], relief: 0.8 });
  const stones = (h: number): PhotoOptions => ({ bay: [B, h], wall: true, replace: true });
  // Drawn once each; every finish is another look at the same drawing
  const drawings = {
    'village-upper': { draw: () => upper(render), bay: [B, F] },
    'village-attic': { draw: () => attic(render), bay: [B, V.attic] },
    'village-ground': { draw: () => ground(render), bay: [B, G] },
    villa: { draw: villa, bay: [3.2, F] },
    render: { draw: () => per(plain(4, render), 4), bay: undefined },
  } satisfies Record<string, { draw: () => THREE.MeshStandardMaterial; bay?: [number, number] }>;
  const drawn = new Map<string, THREE.MeshStandardMaterial>();
  const dressed = (name: string) => {
    const [what, finish] = name.split(':') as [keyof typeof drawings, Finish | undefined];
    let base = drawn.get(what);
    if (!base) drawn.set(what, (base = drawings[what].draw()));
    const mat = base.clone();
    mat.onBeforeCompile = base.onBeforeCompile;
    const bay = drawings[what].bay as [number, number] | undefined;
    if (!finish) return photo(mat, 'plaster', bay ? { bay, relief: 0.8 } : {});
    const [shot, options] = FINISH[finish];
    return photo(mat, shot, { bay, wall: true, ...options });
  };
  return {
    dressed,
    'village-upper': () => dressed('village-upper'),
    'village-attic': () => dressed('village-attic'),
    'village-ground': () => dressed('village-ground'),
    'village-shops': () => photo(shops(), 'plaster', front(G + 0.3)),
    'rubble-upper': () => photo(upper(rubble), 'granite', stones(F)),
    'rubble-attic': () => photo(attic(rubble), 'granite', stones(V.attic)),
    'rubble-ground': () => photo(ground(rubble), 'granite', stones(G)),
    villa: () => dressed('villa'),
    render: () => dressed('render'),
    rubble: () => photo(per(plain(4, (p) => rubble(p, 0, 0)), 4), 'granite', { replace: true }),
    shed: () => photo(per(shed(), 4), 'metal', { replace: true, colour: 0.6, relief: 0.25 }),
    church: () => photo(church(), 'stone'),
    'hall-upper': () => photo(hall(false), 'stone', { bay: [V.hall.bay, V.hall.floor], colour: 0.7 }),
    'hall-ground': () => photo(hall(true), 'stone', { bay: [V.hall.bay, V.hall.floor], colour: 0.7 }),
    canal: () => photo(per(canal(), 1.6), 'tiles', { replace: true, colour: 0.8 }),
    tile: () => photo(per(tile(), 2), 'flat-tile', { replace: true }),
    fan: () => photo(per(fan(), 3), 'concrete', { ground: true }),
    wood: () => new THREE.MeshStandardMaterial({ color: 0x5a4231, roughness: 0.9 }),
    field: () => photo(enhanceTerrainMaterial(new THREE.MeshStandardMaterial({ map: noiseTexture([232, 234, 226], 46, 1, 1 / 7), roughness: 1, vertexColors: true, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 12 })), 'meadow', { loose: true, ground: true, colour: 0.55, shade: 'litter' }),
    stream: () => enhanceWaterMaterial(new THREE.MeshStandardMaterial({ color: 0x3a4436, roughness: 0.15, envMapIntensity: 1.3 })),
  };
}
