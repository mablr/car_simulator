import * as THREE from 'three';
import { chance, chanceAt, hash } from '../random';
import type { Mesher, Point } from './city';
import { randomFrom } from './city';
import { type Building, type CityGround, pairs } from './cityGround';
import { BAY, type CityMaterial, FLOOR, GROUND_FLOOR, LANCET, VARIANTS } from './cityMaterials';
import { paintByte, repaint } from './painter';
import { clutterRoof, dressShop, SHOP_BAYS, SHOPS, shopRow, stick } from './shopfront';
import { railingUv } from './trimmings';

const WHITE = new THREE.Color(1, 1, 1);

export type CityStyle = 'haussmann' | 'old' | 'civic' | 'gothic';
export const TINTS: Record<CityStyle, number[]> = {
  haussmann: [0xfff4df, 0xf7ead2, 0xefe0c4, 0xfffaf0, 0xe9dcc6],
  old: [0xffffff, 0xf6efe0, 0xeadfca, 0xf4e6cf, 0xe6e2d8, 0xf0dcc0],
  civic: [0xf6e6c6, 0xeedcb8],
  gothic: [0xe6d9bd, 0xe0d2b4],
};

const _lerpCream = new THREE.Color(0xfff6e6);
const _clayColor = new THREE.Color(0xb5694a);
const _gothicRoofColor = new THREE.Color(0xc3cbc4);

/** Clay pot on a chimney, open at the top as they are. Narrower there, which tells it from a brick */
function pot(m: Mesher, x: number, y: number, z: number, heading: number) {
  const [s, c] = [Math.sin(heading), Math.cos(heading)];
  const at = (u: number, v: number, r: number, h: number): Point => [x + (c * u + s * v) * r, y + h, z + (c * v - s * u) * r];
  for (const [a, b, e, f] of [[-1, 1, 1, 1], [1, 1, 1, -1], [1, -1, -1, -1], [-1, -1, -1, 1]]) {
    m.quad('stone', [at(a, b, 0.12, 0), at(e, f, 0.12, 0), at(e, f, 0.085, 0.6), at(a, b, 0.085, 0.6)], [0, 0, 0.24, 0, 0.24, 0.6, 0, 0.6], _clayColor);
  }
}

/** Whether a street or a square runs before a wall. Shops and long balconies face those; yards get plain windows */
function facesStreet(ground: CityGround, x: number, z: number, ox: number, oz: number) {
  for (let o = 1.5; o < 15; o += 2.2) {
    const kind = ground.kindAt(x + ox * o, z + oz * o);
    if (kind === 1 || kind === 2 || kind === 4) return true;
    // Another house, or the river
    if (kind === 0 && o > 3) return false;
  }
  return false;
}

/** A house in a row along a city street: a stone base, shops or doors below, floors of windows, and what sits on the roof */
export function addTownhouse(m: Mesher, b: Building & { s: CityStyle }, detailed: boolean, ground?: CityGround) {
  const terrain = ground?.terrain;
  const random = randomFrom(b.p[0][0] * 3.1 + b.p[0][1]);
  const tint = new THREE.Color(b.c && /^(#|[a-z]+$)/i.test(b.c) ? b.c : TINTS[b.s][Math.floor(random() * TINTS[b.s].length)]);
  if (b.c) tint.lerp(_lerpCream, 0.5);
  const blank = tint.clone().multiplyScalar(0.82);
  const seed = hash(Math.round(b.p[0][0] * 10), Math.round(b.p[0][1] * 10));
  // What it is painted with, and the number that sets it apart
  const paint = paintByte(Math.floor(chance(seed, 1) * 10), chanceAt(b.p[0][0], b.p[0][1], 0.1));
  const scrawled = chance(seed, 2) < 0.3, billed = chance(seed, 3) < 0.35;
  let top = b.y1;
  for (let fi = 0; fi < b.r.length; fi++) {
    const r0 = b.r[fi][0];
    for (let k = 1; k < r0.length; k += 3) if (r0[k] > top) top = r0[k];
  }
  const shops = b.s === 'haussmann' ? random() < 0.85 : random() < 0.5;
  b.glazed = shops && b.s !== 'civic';
  // On hills the ground floor starts level with the middle of the slope, on a plain stone base
  const corners = pairs(b.p[0]);
  const foot = terrain ? corners.reduce((s, q) => s + terrain.at(q[0], q[1]), 0) / corners.length : 0;
  const base = terrain && b.y0 < foot + 1 ? Math.max(foot, b.y0) : b.y0;

  b.p.forEach((flat, k) => {
    const ring = pairs(flat);
    ring.forEach((a, i) => {
      const j = (i + 1) % ring.length;
      const c = ring[j];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (len < 0.02) return;
      const d = [(c[0] - a[0]) / len, (c[1] - a[1]) / len];
      const heading = Math.atan2(d[0], d[1]);
      const [ta, tc] = [b.t?.[k][i] ?? b.y1, b.t?.[k][j] ?? b.y1];
      const shared = b.w[k][i] === '1';
      // Seen from outside, the wall runs from c (left) to a (right)
      const wall = (mat: CityMaterial, y0: number, ya: number, yc: number, uv: (s: number, y: number) => number[], color = tint) =>
        m.quad(mat, [[c[0], y0, c[1]], [a[0], y0, a[1]], [a[0], ya, a[1]], [c[0], yc, c[1]]], [...uv(0, y0), ...uv(1, y0), ...uv(1, ya), ...uv(0, yc)], color, y0 < 0.5 ? 0.8 : 1, paint);
      const metres = (s: number, y: number) => [s * len, y];
      const street = k === 0 && !shared && (!ground || facesStreet(ground, (a[0] + c[0]) / 2, (a[1] + c[1]) / 2, d[1], -d[0]));
      const out = (u: number, o: number, y: number): Point => [a[0] + d[0] * u + d[1] * o, y, a[1] + d[1] * u - d[0] * o];

      if (b.s === 'gothic') {
        const bays = Math.round(len / LANCET.width);
        const rows = Math.max(1, Math.round((b.y1 - b.y0) / LANCET.height));
        if (bays < 1 || len < 2.6 || b.y1 - b.y0 < 5) wall('stone', b.y0, ta, tc, metres);
        else wall('gothic', b.y0, ta, tc, (s, y) => [s * bays, ((y - b.y0) / (b.y1 - b.y0)) * rows]);
        return;
      }
      if (len < 1.5 || (shared && b.s !== 'civic') || b.y1 - b.y0 < 2.4) {
        wall('stone', b.y0, ta, tc, metres, shared ? blank : tint);
      } else {
        const bays = Math.max(1, Math.round(len / BAY));
        const shift = Math.floor(random() * VARIANTS);
        const u = (s: number) => (shift + s * bays) / VARIANTS;
        let y = b.y0;
        if (base < foot + 1 && b.y1 > foot + GROUND_FLOOR + 2) {
          y = foot + GROUND_FLOOR;
          if (base > b.y0) wall('stone', b.y0, base, base, metres);
          const spot = (s: number, o: number, h: number) => out(len - s, o, h);
          const wide = len / bays;
          if (shops && street && b.s !== 'civic') {
            for (const { shop, at, bays: n } of shopRow(bays, hash(seed, k, i))) {
              const own = repaint(paint, chance(seed, i, at));
              // A whole picture further on for each, so that no two have the same room behind them
              const [s0, s1, from] = [at / bays, (at + n) / bays, SHOPS[shop][0] + SHOP_BAYS * (at % 16)];
              const [l, r] = [spot(s0 * len, 0, base), spot(s1 * len, 0, base)];
              m.quad('shops', [l, r, [r[0], y, r[2]], [l[0], y, l[2]]], [from / SHOP_BAYS, 0, (from + n) / SHOP_BAYS, 0, (from + n) / SHOP_BAYS, 1, from / SHOP_BAYS, 1], tint, 1, own);
              if (!detailed) continue;
              m.trim = true;
              dressShop(m, spot, at * wide, (at + n) * wide, base, GROUND_FLOOR, (y - base) / GROUND_FLOOR, hash(seed, i, at), own);
              m.trim = false;
            }
          } else {
            wall(b.s === 'civic' ? 'civic-ground' : 'old-ground', base, y, y, (s, v) => [u(s), (v - base) / (y - base)]);
            if (detailed && street && b.s !== 'civic' && (scrawled || billed)) {
              // Bills and scribbles where there is wall between two windows
              m.trim = true;
              for (let q = 1; q < bays; q++) {
                const luck = (n: number) => chance(hash(seed, i, q), n);
                if (billed && luck(1) < 0.4) for (let c = 0; c < (luck(2) < 0.4 ? 2 : 1); c++) stick(m, spot, 'bill', luck(3 + c), q * wide - 0.02 + c * 0.1, base + 1 + c * 0.75, 0.78);
                else if (scrawled && luck(6) < 0.45) stick(m, spot, 'scribble', luck(7), q * wide, base + 0.75 + luck(8) * 0.5, 0.5 + 0.25 * luck(9));
              }
              m.trim = false;
            }
          }
        }
        const floors = Math.max(1, Math.round((b.y1 - y) / FLOOR));
        const from = Math.floor(random() * VARIANTS);
        const v = (h: number) => (from + ((h - y) / (b.y1 - y)) * floors) / VARIANTS;
        wall(`${b.s}-upper`, y, ta, tc, (s, h) => [u(s), v(h)]);

        if (!detailed || shared || len < 3) return;
        // Cornice under the roof
        const ledge = (y0: number, h: number, o: number) => {
          m.quad('stone', [out(len + o, o, y0), out(-o, o, y0), out(-o, o, y0 + h), out(len + o, o, y0 + h)], [0, 0, len, 0, len, h, 0, h], tint);
          m.quad('stone', [out(len + o, o, y0 + h), out(-o, o, y0 + h), out(0, 0, y0 + h), out(len, 0, y0 + h)], [0, 0, len, 0, len, o, 0, o], tint);
          // Nobody stands in a yard and looks up
          if (street) m.quad('stone', [out(len, 0, y0), out(0, 0, y0), out(-o, o, y0), out(len + o, o, y0)], [0, 0, len, 0, len, o, 0, o], blank);
        };
        m.trim = true;
        if (!b.t) ledge(b.y1 - 0.35, 0.4, b.s === 'old' ? 0.22 : 0.4);
        // Running balconies on the second and fifth floors
        if (b.s === 'haussmann' && street && len > 5) {
          const h = (b.y1 - y) / floors;
          for (const f of [1, floors - 1]) {
            if (f < 1 || (f === 1 && floors < 4)) continue;
            const at = y + f * h;
            ledge(at - 0.12, 0.18, 0.7);
            m.quad('trimmings', [out(len, 0.66, at + 0.06), out(0, 0.66, at + 0.06), out(0, 0.66, at + 1.0), out(len, 0.66, at + 1.0)], railingUv(len), WHITE);
          }
        }
        m.trim = false;
        if (b.m && b.s !== 'civic') {
          for (let n = 0; n < bays; n += 1) {
            if (bays > 2 && n % 2 !== shift % 2) continue;
            const [mid, y0, w, h] = [((n + 0.5) * len) / bays, b.y1 + 0.45, 0.62, 1.75];
            // Window cut from the facade texture, stone cheeks, zinc lid
            const [cu, cv] = [(n % VARIANTS) / VARIANTS, (shift % VARIANTS) / VARIANTS];
            const [u0, u1, v0, v1] = [cu + 0.32 / VARIANTS, cu + 0.68 / VARIANTS, cv + 0.42 / VARIANTS, cv + 0.86 / VARIANTS];
            m.quad(`${b.s}-upper`, [out(mid + w, -0.35, y0), out(mid - w, -0.35, y0), out(mid - w, -0.35, y0 + h), out(mid + w, -0.35, y0 + h)], [u0, v0, u1, v0, u1, v1, u0, v1], tint);
            m.quad('slate', [out(mid - w, -0.35, y0), out(mid - w, -2, y0), out(mid - w, -2, y0 + h), out(mid - w, -0.35, y0 + h)], [0, 0, 1.6, 0, 1.6, h, 0, h], WHITE);
            m.quad('slate', [out(mid + w, -2, y0), out(mid + w, -0.35, y0), out(mid + w, -0.35, y0 + h), out(mid + w, -2, y0 + h)], [0, 0, 1.6, 0, 1.6, h, 0, h], WHITE);
            m.quad('zinc', [out(mid + w + 0.1, -0.2, y0 + h), out(mid - w - 0.1, -0.2, y0 + h), out(mid - w - 0.1, -2.6, y0 + h + 0.35), out(mid + w + 0.1, -2.6, y0 + h + 0.35)], [0, 0, 1.4, 0, 1.4, 2.4, 0, 2.4], WHITE);
          }
        }
      }
      // Chimney stacks stand on the walls between neighbours
      if (detailed && shared && b.m && len > 6 && random() < 0.55) {
        const p = out(len * (0.35 + random() * 0.3), -0.35, 0);
        const w = 1.4 + random() * 1.8;
        const baseY = b.y1;
        const h = top - baseY + 1.3;
        m.box('stone', p[0], baseY, p[2], 0.55, h, w, heading, blank);
        m.trim = true;
        for (let q = -w / 2 + 0.25; q < w / 2 - 0.1; q += 0.42) pot(m, p[0] + d[0] * q, baseY + h, p[2] + d[1] * q, heading);
        m.trim = false;
      }
    });
  });

  const tiled = b.s === 'old' && random() < 0.4;
  const faces: Point[][][] = [];
  for (const f of b.r) {
    const rings = f.map((r) => {
      const out: Point[] = [];
      for (let i = 0; i < r.length; i += 3) out.push([r[i], r[i + 1], r[i + 2]]);
      return out;
    });
    faces.push(rings);
    let minY = Infinity, maxY = -Infinity;
    for (let ri = 0; ri < rings.length; ri++) {
      for (let pi = 0; pi < rings[ri].length; pi++) {
        const y = rings[ri][pi][1];
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const pitched = maxY - minY > 0.3;
    const mat: CityMaterial = b.s === 'gothic' ? (pitched ? 'zinc' : 'stone') : tiled && pitched ? 'tiles' : pitched ? 'slate' : 'zinc';
    m.face(mat, rings, b.s === 'gothic' && pitched ? _gothicRoofColor : WHITE);
  }
  if (!detailed || b.s === 'gothic' || b.s === 'civic') return;
  m.trim = true;
  clutterRoof(m, faces, seed, !tiled || chance(seed, 6) < 0.5);
  m.trim = false;
}
