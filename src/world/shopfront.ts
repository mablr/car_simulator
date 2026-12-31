import type { Mesher, Point } from './city';
import * as THREE from 'three';
import { chosenQuality, effectiveCost, isHandheld } from '../render/quality';
import { chance } from '../random';
import { GLASS, Painter, pick, roll } from './painter';
import { awningUv, kindsOf, shapeOf, trimming, type Trimming } from './trimmings';

/** Bays in the picture of shop fronts, and the shops among them: where each begins and how many bays it takes */
export const SHOP_BAYS = 8;
export const SHOPS: readonly (readonly [from: number, bays: number])[] = [[0, 2], [2, 1], [3, 3], [6, 2]];
/** After how many bays each of them ends, for the rooms behind (render/facade.ts) */
export const SHOP_ENDS = SHOPS.map(([from, bays]) => from + bays) as [number, number, number, number];
/** Paint on timber fronts. The same digit of a corner's fourth colour byte picks one as on shutters elsewhere. */
export const SHOP_PAINTS = ['#1f2c3a', '#5b1e22', '#22372c', '#1b1c1e', '#6b4a2a', '#2f5560', '#d8d2c2', '#3a2433', '#8a6a1f', '#74807a'];

/** Which shops stand along so many bays: picked one by one, so that hardly two streets have the same row */
export function shopRow(bays: number, seed: number): { shop: number; at: number; bays: number }[] {
  const row: { shop: number; at: number; bays: number }[] = [];
  for (let at = 0, last = -1; at < bays; ) {
    const fits = SHOPS.map(([, n], k) => [n, k]).filter(([n, k]) => n <= bays - at && k !== last);
    const [n, shop] = fits[Math.floor(chance(seed, at, 91) * fits.length)] ?? [1, 1];
    row.push({ shop, at, bays: n });
    at += n;
    last = shop;
  }
  return row;
}

/** Timber fronts between pilasters: panels below, big panes with small ones above, a board for the name, and a cornice */
export function drawShops(p: Painter, bay: number, high: number) {
  // Where no room shows behind the glass, goods are painted on it
  const flat = !effectiveCost(chosenQuality(), isHandheld()).rooms;
  const [board, top] = [high - 1.35, high - 0.7];
  for (const [from, n] of SHOPS) {
    const [x, w] = [from * bay + 0.07, n * bay - 0.14];
    p.part = 2;
    p.rect(x, 0, w, top, '#dcdcdc', 0.45, 0.84);
    const door = n > 1 ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const [l, r] = [x + (i ? i * bay - 0.07 : 0.2), x + (i < n - 1 ? (i + 1) * bay - 0.07 : w - 0.2)];
      const opening = i === door && (n > 1 || from % 2 === 0);
      const sill = 0.52;
      if (opening) {
        const middle = n === 1 ? r - 0.55 : (l + r) / 2;
        p.part = 0;
        p.rect(middle - 0.52, 0, 1.04, board - 0.1, '#17181a', 0.6, 0.22);
        p.part = 2;
        p.rect(middle - 0.48, 0.04, 0.96, 2.2, '#cfcfcf', 0.45, 0.34);
        p.part = 0;
        p.rect(middle - 0.36, 0.5, 0.72, 1.66, pick(GLASS), 0.06, 0.24);
        p.rect(middle + 0.38, 0.95, 0.035, 0.36, '#b99b52', 0.3, 0.5);
        p.rect(middle - 0.44, 2.32, 0.88, board - 2.5, pick(GLASS), 0.06, 0.28);
        for (const [a, b] of [[l, middle - 0.58], [middle + 0.58, r]]) if (b - a > 0.3) pane(p, a, b, sill, board, flat);
      } else pane(p, l, r, sill, board, flat);
    }
    // Pilasters at both ends
    p.part = 2;
    for (const e of [x, x + w - 0.19]) {
      p.rect(e, 0, 0.19, board + 0.05, '#f0f0f0', 0.42, 0.97);
      p.rect(e + 0.05, 0.62, 0.09, board - 0.85, '#b9b9b9', 0.45, 0.88);
      p.rect(e - 0.01, 0.45, 0.21, 0.05, '#fafafa', 0.42, 1);
    }
    // The board. Its name is put on later, see trimmings.ts
    p.rect(x, board, w, top - board, '#e6e6e6', 0.4, 0.93);
    p.rect(x + 0.1, board + 0.07, w - 0.2, top - board - 0.14, '#f4f4f4', 0.38, 0.9);
    p.rect(x, board - 0.03, w, 0.04, '#9c9c9c', 0.5, 0.7);
    p.rect(x - 0.03, top, w + 0.06, 0.06, '#fafafa', 0.4, 1);
    p.rect(x - 0.05, top + 0.06, w + 0.1, 0.05, '#ffffff', 0.4, 1);
    p.part = 0;
    p.rect(x, 0, w, 0.09, '#6f6b64', 0.9, 0.95);
  }
}

function pane(p: Painter, l: number, r: number, sill: number, board: number, flat: boolean) {
  const w = r - l;
  p.part = 2;
  const panels = Math.max(1, Math.round(w / 0.9));
  for (let k = 0; k < panels; k++) {
    p.rect(l + (k * w) / panels + 0.05, 0.14, w / panels - 0.1, sill - 0.24, '#bdbdbd', 0.45, 0.76);
    p.rect(l + (k * w) / panels + 0.09, 0.18, w / panels - 0.18, sill - 0.32, '#eeeeee', 0.45, 0.84);
  }
  p.rect(l - 0.02, sill - 0.05, w + 0.04, 0.05, '#fbfbfb', 0.4, 1);
  p.part = 0;
  p.rect(l + 0.04, sill, w - 0.08, board - sill - 0.08, pick(GLASS), 0.06, 0.3);
  if (flat) for (let u = 0.1; u < w - 0.3; u += 0.3) p.rect(l + u, sill + 0.03, 0.16, 0.3 + roll() * 0.7, pick(['#8a7a5c', '#a05a42', '#c9c2ae', '#59685a']), 0.3, 0.3);
  p.part = 2;
  p.rect(l + 0.04, board - 0.58, w - 0.08, 0.055, '#d9d9d9', 0.42, 0.72);
  for (let k = 1; k < panels; k++) p.rect(l + (k * w) / panels - 0.022, sill, 0.044, board - sill - 0.08, '#d9d9d9', 0.42, 0.68);
}

const CLOTH = [0x7a1f1f, 0x1f4a37, 0x23365c, 0xc9b98f, 0x8a3b1c, 0x35393c, 0xb08a2c].map((c) => new THREE.Color(c));
const INK = [0xf3ead2, 0xffffff, 0xd9b964, 0xf3ead2].map((c) => new THREE.Color(c));
const DARK_INK = [0x1d1f22, 0x5a1a1a, 0x17352a].map((c) => new THREE.Color(c));
/** On which paint light letters would be lost */
const pale = (byte: number) => new THREE.Color(SHOP_PAINTS[byte % SHOP_PAINTS.length]).getHSL({ h: 0, s: 0, l: 0 }).l > 0.3;
const WHITE = new THREE.Color(1, 1, 1);

/**
 * What hangs on the front of one shop: its name, an awning over some, a sign that stands out into the street.
 * @param paint what the front is painted with, see `repaint`
 * @param out a spot `s` metres along the wall from its left end, `o` before it
 */
export function dressShop(m: Mesher, out: (s: number, o: number, y: number) => Point, from: number, to: number, foot: number, high: number, scale: number, seed: number, paint = 0) {
  const luck = (n: number) => chance(seed, Math.round(from * 10), n);
  const [board, middle, wide] = [foot + (high - 1.02) * scale, (from + to) / 2, to - from];
  const tall = 0.34 * scale, half = Math.min(tall * shapeOf('name'), wide - 0.5) / 2;
  m.quad('trimmings', [out(middle - half, 0.075, board - tall / 2), out(middle + half, 0.075, board - tall / 2), out(middle + half, 0.075, board + tall / 2), out(middle - half, 0.075, board + tall / 2)], trimming('name', luck(1) * kindsOf('name')), pale(paint) ? DARK_INK[Math.floor(luck(2) * DARK_INK.length)] : INK[Math.floor(luck(2) * INK.length)]);
  if (luck(3) < 0.38) {
    // The cloth, and what hangs down from its edge
    const [y, deep, drop] = [foot + (high - 1.4) * scale, 1.15, 0.55];
    const which = luck(4) < 0.45 ? 1 : 0, cloth = CLOTH[Math.floor(luck(5) * CLOTH.length)];
    const uv = awningUv(which, wide - 0.4);
    const [low, up] = [uv[1], uv[5]], line = low + (up - low) * 0.42;
    m.quad('trimmings', [out(from + 0.2, deep, y - drop), out(to - 0.2, deep, y - drop), out(to - 0.2, 0.08, y), out(from + 0.2, 0.08, y)], [uv[0], line, uv[2], line, uv[2], up, uv[0], up], cloth);
    m.quad('trimmings', [out(from + 0.2, deep, y - drop - 0.2), out(to - 0.2, deep, y - drop - 0.2), out(to - 0.2, deep, y - drop), out(from + 0.2, deep, y - drop)], [uv[0], low, uv[2], low, uv[2], line, uv[0], line], cloth);
  } else if (luck(6) < 0.45) {
    const [s, y] = [from + 0.12, foot + high * scale - 0.45];
    m.quad('trimmings', [out(s, 0.1, y), out(s, 0.74, y), out(s, 0.74, y + 0.64), out(s, 0.1, y + 0.64)], trimming('sign', luck(7) * kindsOf('sign')), WHITE);
  }
}

/** Something flat stuck on a wall */
export function stick(m: Mesher, out: (s: number, o: number, y: number) => Point, what: Trimming, which: number, s: number, y: number, tall: number, tint = WHITE) {
  const half = (tall * shapeOf(what)) / 2;
  m.quad('trimmings', [out(s - half, 0.02, y), out(s + half, 0.02, y), out(s + half, 0.02, y + tall), out(s - half, 0.02, y + tall)], trimming(what, which * kindsOf(what)), tint);
}

/** Aerials and roof windows, seeded by the roof they stand on */
export function clutterRoof(m: Mesher, faces: Point[][][], seed: number, windows: boolean) {
  let highest: Point | undefined;
  const [n, a, b, along, up, at, corner] = Array.from({ length: 7 }, () => new THREE.Vector3());
  faces.forEach(([ring], k) => {
    n.set(0, 0, 0); at.set(0, 0, 0);
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length];
      n.add(a.set(...p).cross(b.set(...q)));
      at.add(a);
      if (!highest || p[1] > highest[1]) highest = p;
    });
    at.set(0, 0, 0);
    for (const p of ring) at.add(a.set(...p));
    at.divideScalar(ring.length);
    const area = n.length() / 2;
    if (area < 14) return;
    n.normalize();
    if (n.y < 0) n.negate();
    if (!windows || n.y > 0.97 || n.y < 0.45 || chance(seed, k, 1) > 0.5) return;
    along.set(n.z, 0, -n.x).normalize();
    up.crossVectors(n, along);
    // Only where the roof is wide enough on all sides of the middle
    if (up.y < 0) up.negate();
    along.crossVectors(up, n);
    const shift = (chance(seed, k, 2) - 0.5) * Math.sqrt(area) * 0.4;
    const spot = (s: number, t: number): Point => corner.copy(at).addScaledVector(along, shift + s).addScaledVector(up, t).addScaledVector(n, 0.05).toArray() as Point;
    m.quad('trimmings', [spot(-0.42, -0.6), spot(0.42, -0.6), spot(0.42, 0.6), spot(-0.42, 0.6)], trimming('skylight', 0), WHITE);
  });
  if (!highest || chance(seed, 3) > 0.42) return;
  const [x, y, z] = highest, turn = chance(seed, 4) * 6.28, dish = chance(seed, 5) < 0.3 ? 1 : 0;
  const [half, tall] = dish ? [0.4, 0.8] : [0.75, 1.5];
  const [dx, dz] = [Math.cos(turn) * half, Math.sin(turn) * half];
  m.quad('trimmings', [[x - dx, y - 0.05, z - dz], [x + dx, y - 0.05, z + dz], [x + dx, y + tall, z + dz], [x - dx, y + tall, z - dz]], trimming('aerial', dish), WHITE);
}
