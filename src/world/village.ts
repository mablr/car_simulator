import * as THREE from 'three';
import type { Mesher, Point } from './city';
import { randomFrom } from './city';
import { type Building, type CityGround, type Finish, pairs, type Roof, type VillageStyle } from './cityGround';
import type { CityMaterial } from './cityMaterials';
import { chance, chanceAt, hash } from '../random';
import { paintByte, PAINTS, repaint } from './painter';
import { clutterRoof, dressShop, SHOP_BAYS, SHOPS, shopRow } from './shopfront';
import { V } from './villageMaterials';

type VillageBuilding = Building & { s: VillageStyle };
const STYLES = new Set<string>(['village', 'shop', 'rubble', 'villa', 'shed', 'church', 'hall', 'wall'] satisfies VillageStyle[]);
export const isVillage = (b: Building): b is VillageBuilding => STYLES.has(b.s);

const RENDERS = ['#efe4cc', '#e6d3ae', '#dcc096', '#e8c9ad', '#d9a585', '#f1ece0', '#cfc3ae', '#e2b98f', '#c9ad8a', '#eadbc0'];
const COVER: Record<Roof, CityMaterial> = { canal: 'canal', slate: 'slate', metal: 'zinc', gravel: 'render', tile: 'tile' };
/** The same wall in another finish */
const dressed = (mat: CityMaterial, f?: Finish) => (f ? (`${mat}:${f}` as CityMaterial) : mat);
const WHITE = new THREE.Color(1, 1, 1);
const CLAY = new THREE.Color(0xb5694a);
const STONE = new THREE.Color(0xd8ccb4);
const IRON_FOOT = new THREE.Color(0x8f9490);

/**
 * A house on a slope: its doors follow the street, its windows line up under the eaves.
 * @param town whether there are town houses too: the sheet of small things is out then anyway, and aerials cost no draw of their own
 */
export function addVillageBuilding(m: Mesher, b: VillageBuilding, ground: CityGround, town = false) {
  const random = randomFrom(b.p[0][0] * 3.1 + b.p[0][1]);
  const tint = new THREE.Color(b.c ?? (b.s === 'rubble' || b.s === 'church' || b.s === 'wall' || b.s === 'hall' ? '#ffffff' : RENDERS[Math.floor(random() * RENDERS.length)]));
  const roofColor = b.rc ? new THREE.Color(b.rc) : WHITE;
  const some = Math.floor(random() * PAINTS.length);
  const seed = hash(Math.round(b.p[0][0] * 10), Math.round(b.p[0][1] * 10));
  const paint = paintByte(b.sh ?? some, chanceAt(b.p[0][0], b.p[0][1], 0.1));
  const bare: CityMaterial = b.s === 'rubble' || b.s === 'church' || b.s === 'wall' ? 'rubble' : b.s === 'shed' ? 'shed' : b.s === 'hall' ? 'stone' : dressed('render', b.f);
  const stone = b.s === 'rubble';
  const raised = b.y0 > ground.hump(b.p[0][0], b.p[0][1]) + 2;

  b.p.forEach((flat, k) => {
    const ring = pairs(flat);
    const n = ring.length;
    const shared = (i: number) => b.w[k][i] === '1';
    const open = (i: number) => {
      const [a, c] = [ring[i], ring[(i + 1) % n]];
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;
      return [(c[1] - a[1]) / l, -(c[0] - a[0]) / l];
    };
    /** Corner of the eaves: where the edges of the two overhangs meet */
    const eave = (i: number, own: number, o: number) => {
      const other = own === i ? (i + n - 1) % n : i;
      const [p, q] = [open(own), open(other)];
      const reach = shared(other) ? 0 : o;
      const det = p[0] * q[1] - p[1] * q[0];
      if (Math.abs(det) < 0.25) return [ring[i][0] + p[0] * o, ring[i][1] + p[1] * o];
      return [ring[i][0] + (o * q[1] - reach * p[1]) / det, ring[i][1] + (p[0] * reach - q[0] * o) / det];
    };

    ring.forEach((a, i) => {
      const j = (i + 1) % n;
      const c = ring[j];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (len < 0.05) return;
      const [ta, tc] = [b.t?.[k][i] ?? b.y1, b.t?.[k][j] ?? b.y1];
      const at = (s: number, y: number): Point => [c[0] + (a[0] - c[0]) * s, y, c[1] + (a[1] - c[1]) * s];
      const top = (s: number) => tc + (ta - tc) * s;
      // Seen from outside, s runs from the left end of the wall to its right end
      const strip = (mat: CityMaterial, s0: number, s1: number, low: number, high: number | null, uv: (s: number, y: number) => number[], foot = 1, own = paint) => {
        const [h0, h1] = [high ?? top(s0), high ?? top(s1)];
        if (Math.max(h0, h1) - low > 0.01) m.quad(mat, [at(s0, low), at(s1, low), at(s1, h1), at(s0, h0)], [...uv(s0, low), ...uv(s1, low), ...uv(s1, h1), ...uv(s0, h0)], tint, foot, own);
      };
      const metres = (s: number, y: number) => [s * len, y];
      const floor = (s: number) => (raised ? b.y0 : ground.hump(c[0] + (a[0] - c[0]) * s, c[1] + (a[1] - c[1]) * s));

      const eaves = Math.min(ta, tc, b.y1);
      const [ga, gc, gm] = [floor(1), floor(0), floor(0.5)];
      const edgeMin = Math.min(ga, gc, gm);
      const slopeDrop = Math.max(ga, gc, gm) - edgeMin;
      // Extend wall skirts into steep hillsides so no building, shed or stone wall ever floats on 20° slopes
      const skirt = ground.terrain && !raised
        ? Math.min(b.y0, edgeMin - (b.s === 'wall' ? Math.min(0.95, 0.3 + slopeDrop * 0.45) : Math.min(1.8, 0.4 + slopeDrop * 0.55)))
        : b.y0;
      if (b.s === 'wall') {
        strip(b.f ? dressed('render', b.f) : 'rubble', 0, 1, skirt, null, metres, 0.72);
        return;
      }
      if (b.s === 'church') {
        const { width, height } = V.church;
        const bays = Math.round(len / width);
        // Windows high up, plain walls below them
        const low = Math.max(Math.min(ga, gc), eaves - height * 1.25);
        if (shared(i) || !bays || eaves - low < 6) return strip('rubble', 0, 1, skirt, null, metres, 0.8);
        strip('rubble', 0, 1, skirt, low, metres, 0.8);
        strip('church', 0, 1, low, eaves, (s, y) => [s * bays, (y - low) / (eaves - low)]);
        strip('rubble', 0, 1, eaves, null, metres);
        return;
      }
      if (shared(i) || len < 1.7 || eaves - Math.min(ga, gc) < 2.3) {
        strip(bare, 0, 1, skirt, null, metres, 0.8);
      } else if (b.s === 'shed') {
        // Ground rural sheds on steep mountain slopes with a weathered granite/rubble foundation plinth
        const plinth = ground.terrain && !raised && eaves - edgeMin > 2.2 ? Math.min(Math.max(ga, gc) + 0.32, eaves - 1.6) : skirt;
        if (plinth > skirt + 0.18) {
          strip('rubble', 0, 1, skirt, plinth, metres, 0.74);
          strip('shed', 0, 1, plinth, null, metres, 0.92);
        } else {
          strip('shed', 0, 1, skirt, null, metres, 0.82);
        }
      } else {
        const hall = b.s === 'hall';
        const width = hall ? V.hall.bay : b.s === 'villa' ? 3.2 : V.bay;
        const bays = Math.max(1, Math.round(len / width));
        const N = V.variants;
        const shift = Math.floor(random() * N);
        const from = Math.floor(random() * N);
        const u = (s: number) => (shift + s * bays) / N;
        const mid = at(0.5, 0);
        const out = open(i);
        const street = b.s !== 'villa' && !raised && [1.2, 3].some((o) => {
          const kind = ground.kindAt(mid[0] + out[0] * o, mid[2] + out[1] * o);
          return kind >= 1 && kind <= 4;
        });
        const G = hall ? V.hall.floor : b.s === 'shop' ? V.ground + 0.3 : V.ground;
        const usual = hall ? V.hall.floor : V.floor;
        // Floors are counted down from the eaves, so they agree on every side of the house
        const base = (ga + gc) / 2;
        const upper = Math.max(0, eaves - base - (street ? G : 0));
        const spare = upper - Math.floor(upper / usual + 0.12) * usual;
        const loft = !hall && b.s !== 'villa' && spare > 0.8 && upper > usual ? Math.min(spare, V.attic + 0.4) : 0;
        const floors = Math.max(1, Math.round((upper - loft) / usual));
        const F = Math.min(Math.max((upper - loft) / floors, usual * 0.88), usual * 1.2);
        const lines = eaves - loft;
        const kind: CityMaterial = hall ? 'hall-upper' : b.s === 'villa' ? dressed('villa', b.f) : stone ? 'rubble-upper' : dressed('village-upper', b.f);
        const rows = hall || b.s === 'villa' ? 2 : N;
        if (loft) strip(stone ? 'rubble-attic' : dressed('village-attic', b.f), 0, 1, lines, eaves, (s, y) => [u(s), (y - lines) / loft]);
        // Long fronts step down with the street, a whole number of bays at a time
        const pieces = Math.min(bays, Math.max(1, Math.ceil(Math.abs(ga - gc) / 0.8)));
        for (let q = 0; q < pieces; q++) {
          const [s0, s1] = [Math.round((q * bays) / pieces) / bays, Math.round(((q + 1) * bays) / pieces) / bays];
          const [low, high] = [Math.min(floor(s0), floor(s1)), Math.max(floor(s0), floor(s1))];
          const door = low + (high - low) * 0.4 + 0.1;
          const clear = street ? Math.min(door + G, lines) : high;
          const line = lines - Math.max(0, Math.floor((lines - clear) / F + 0.13)) * F;
          strip(kind, s0, s1, line, lines, (s, y) => [u(s), (from + (y - lines) / F) / rows]);
          const head = Math.min(clear, line);
          if (street && head - door > 2) {
            const mat: CityMaterial = hall ? 'hall-ground' : b.s === 'shop' && k === 0 ? 'village-shops' : stone ? 'rubble-ground' : dressed('village-ground', b.f);
            if (mat === 'village-shops') {
              for (const row of shopRow(Math.max(1, Math.round((s1 - s0) * bays)), hash(seed, k * 100 + i, q))) {
                const own = repaint(paint, chance(seed, i, row.at + q));
                const [r0, r1, from] = [s0 + row.at / bays, s0 + (row.at + row.bays) / bays, SHOPS[row.shop][0] + SHOP_BAYS * ((q + row.at) % 16)];
                strip(mat, r0, r1, door, head, (s, y) => [(from + (s - r0) * bays) / SHOP_BAYS, 0.004 + ((y - door) / G) * 0.99], 0.85, own);
                if (head - door < G * 0.9) continue;
                m.trim = true;
                dressShop(m, (s, o, y) => { const p = at(s / len, y); return [p[0] + out[0] * o, y, p[2] + out[1] * o]; }, r0 * len, r1 * len, door, G, 1, hash(seed, i, row.at), own);
                m.trim = false;
              }
            } else strip(mat, s0, s1, door, head, (s, y) => [u(s), 0.004 + ((y - door) / G) * 0.99], 0.85);
            strip(bare, s0, s1, head, line, metres);
            strip(bare, s0, s1, skirt, door, metres, 0.76);
          } else strip(bare, s0, s1, skirt, line, metres, 0.76);
        }
        if (ta > eaves + 0.01 || tc > eaves + 0.01) strip(bare, 0, 1, eaves, null, metres);
        if (street && k === 0 && len > 4 && b.rm !== 'gravel') {
          // Zinc downpipe at one end of the front, with a cast-iron foot
          const [px, , pz] = at(0.16 / len, 0);
          const [foot, heading] = [ground.hump(px, pz), Math.atan2(out[0], out[1])];
          m.box('zinc', px + out[0] * 0.07, foot + 1.6, pz + out[1] * 0.07, 0.075, eaves - foot - 1.6, 0.075, heading, WHITE);
          m.box('steel', px + out[0] * 0.07, foot - 0.1, pz + out[1] * 0.07, 0.085, 1.7, 0.085, heading, IRON_FOOT);
        }
      }

      if (shared(i) || b.s === 'shed' || len < 0.8 || !b.rm || b.rm === 'gravel') return;
      // Eaves on dark rafters, and tiles hanging a little over gables
      const gable = Math.abs(ta - tc) > 0.05;
      const o = gable ? 0.14 : b.rm === 'canal' ? 0.5 : 0.28;
      const drop = gable ? 0 : o * 0.36;
      const [l, r] = [eave(j, i, o), eave(i, i, o)];
      const roof = roofColor;
      const edge = (p: number[], y: number): Point => [p[0], y, p[1]];
      m.quad(COVER[b.rm], [edge(l, tc - drop + 0.06), edge(r, ta - drop + 0.06), edge(a, ta + 0.06), edge(c, tc + 0.06)], [0, 0, len, 0, len, o, 0, o], roof);
      m.quad('wood', [edge(c, tc - 0.08), edge(a, ta - 0.08), edge(r, ta - drop - 0.06), edge(l, tc - drop - 0.06)], [0, 0, len, 0, len, o, 0, o], WHITE);
      m.quad(gable || b.rm === 'canal' ? COVER[b.rm] : 'zinc', [edge(l, tc - drop - 0.06), edge(r, ta - drop - 0.06), edge(r, ta - drop + 0.06), edge(l, tc - drop + 0.06)], [0, 0, len, 0, len, 0.12, 0, 0.12], roof);
    });
  });

  const cover: CityMaterial = b.s === 'wall' ? 'stone' : COVER[b.rm ?? 'canal'];
  const roofTint = b.s === 'wall' ? STONE : roofColor;
  let ridge: number[] | null = null;
  const faces: Point[][][] = [];
  for (let fi = 0; fi < b.r.length; fi++) {
    const f = b.r[fi];
    const rings: Point[][] = new Array(f.length);
    for (let ri = 0; ri < f.length; ri++) {
      const r = f[ri];
      const nPts = r.length / 3;
      const pts = new Array<Point>(nPts);
      for (let i = 0; i < nPts; i++) pts[i] = [r[i * 3], r[i * 3 + 1], r[i * 3 + 2]];
      rings[ri] = pts;
    }
    m.face(cover, rings, roofTint);
    faces.push(rings);
    const r0 = rings[0];
    for (let i = 0; i < r0.length; i++) if (!ridge || r0[i][1] > ridge[1]) ridge = r0[i];
  }
  if (town && b.rm && b.solid && (b.s === 'village' || b.s === 'shop')) {
    m.trim = true;
    clutterRoof(m, faces, seed, b.rm !== 'gravel');
    m.trim = false;
  }
  if (raised) {
    const under = pairs(b.p[0]);
    for (let i = 1; i + 1 < under.length; i++) {
      const [p, q, r] = [under[0], under[i], under[i + 1]].map(([x, z]): Point => [x, b.y0, z]);
      m.quad('wood', [p, r, q, p], [0, 0, 1, 0, 1, 1, 0, 0], WHITE);
      m.quad('wood', [p, q, r, p], [0, 0, 1, 0, 1, 1, 0, 0], WHITE);
    }
  }
  if (ridge && ['village', 'shop', 'rubble', 'villa'].includes(b.s) && b.solid && b.rm !== 'gravel' && b.y1 - b.y0 > 4) {
    // Chimneys stand near the ridge, aligned with the house walls and crowned with dressed stone caps / cowls
    const outer = pairs(b.p[0]);
    const [cx, cz] = outer.reduce((s, p, _, all) => [s[0] + p[0] / all.length, s[1] + p[1] / all.length], [0, 0]);
    let heading = 0;
    let bestLen = 0;
    for (let i = 0; i < outer.length; i++) {
      const p0 = outer[i], p1 = outer[(i + 1) % outer.length];
      const l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      if (l > bestLen) { bestLen = l; heading = Math.atan2(p1[0] - p0[0], p1[1] - p0[1]); }
    }
    const pots = random() < 0.35 ? 2 : 1;
    const stackMat: CityMaterial = stone ? 'rubble' : dressed('render', b.f);
    for (let q = 0; q < pots; q++) {
      const t = 0.25 + random() * 0.4 - q * 0.15;
      const [x, z] = [ridge[0] + (cx - ridge[0]) * t, ridge[2] + (cz - ridge[2]) * t];
      const stackH = Math.max(0.9, ridge[1] - b.y1 + 1.15);
      const capY = b.y1 - 0.3 + stackH;
      m.box(stackMat, x, b.y1 - 0.3, z, 0.58, stackH, 0.78, heading, tint);
      // Projecting dressed stone cap ledge
      m.box('stone', x, capY, z, 0.72, 0.11, 0.92, heading, STONE);
      if ((stone || b.rm === 'canal') && random() < 0.62) {
        // Traditional Minho / southern European stone rain-hood cowl over flue
        const sH = Math.sin(heading), cH = Math.cos(heading);
        for (const side of [-0.24, 0.24]) {
          m.box('stone', x + sH * side, capY + 0.11, z + cH * side, 0.42, 0.24, 0.14, heading, STONE);
        }
        m.box(b.rm === 'canal' ? 'canal' : 'stone', x, capY + 0.35, z, 0.76, 0.09, 0.94, heading, b.rm === 'canal' ? roofColor : STONE);
      } else {
        m.box('stone', x, capY + 0.11, z, 0.28, 0.38, 0.28, heading, CLAY);
      }
    }
  }
}
