/** Bridges over real relief: a level deck, the valley left open below it. */
export interface Deck {
  /** Middle line, x and z in turn, with the height of the road at each point */
  p: number[];
  h: number[];
  /** Between the outer faces of the parapets, m */
  w: number;
  /** Stone arches; none for beams on piers */
  arches: number;
  /** Paint of the metal railing on a stone bridge, in place of its stone parapet */
  rail?: string;
  /** Where along the line the ground falls away and where it is back, m */
  gap: [number, number];
}

type Spot = [x: number, z: number];
/** How far a deck reaches onto firm ground at either end, m */
export const BEARING = 2.5;

/**
 * Pull a string tight over the ground from bank to bank: that is where the road runs. `s` are the
 * distances along the road, `ground` the heights there. Nothing if there is no real gap to cross.
 */
export function tighten(s: number[], ground: number[], deep = 1.1): { h: number[]; gap: [number, number] } | null {
  const hull: number[] = [];
  for (let i = 0; i < s.length; i++) {
    while (hull.length > 1) {
      const [a, b] = [hull[hull.length - 2], hull[hull.length - 1]];
      if ((ground[b] - ground[a]) * (s[i] - s[a]) > (ground[i] - ground[a]) * (s[b] - s[a])) break;
      hull.pop();
    }
    hull.push(i);
  }
  const h = s.slice();
  for (let k = 1; k < hull.length; k++) {
    const [a, b] = [hull[k - 1], hull[k]];
    for (let i = a; i <= b; i++) h[i] = ground[a] + ((ground[b] - ground[a]) * (s[i] - s[a])) / (s[b] - s[a] || 1);
  }
  let worst = 0;
  for (let i = 1; i < s.length; i++) if (h[i] - ground[i] > h[worst] - ground[worst]) worst = i;
  if (h[worst] - ground[worst] < deep) return null;
  let [from, to] = [worst, worst];
  while (from > 0 && h[from] - ground[from] > 0.3) from--;
  while (to < s.length - 1 && h[to] - ground[to] > 0.3) to++;
  return { h, gap: [s[from], s[to]] };
}

interface Span { x: number; z: number; dx: number; dz: number; length: number; from: number; h0: number; h1: number; first: boolean; last: boolean }
interface Laid { deck: Deck; spans: Span[]; length: number; half: number; box: [number, number, number, number] }

/** Finds the deck at a spot */
export class Decks {
  readonly all: Laid[];
  /** Height of whoever asks: below a deck they are on the ground under it */
  eye = Infinity;

  constructor(decks: Deck[]) {
    this.all = decks.map((deck) => {
      const spans: Span[] = [];
      let from = 0;
      const n = deck.h.length;
      for (let i = 1; i < n; i++) {
        const [x, z] = [deck.p[i * 2 - 2], deck.p[i * 2 - 1]];
        const [ex, ez] = [deck.p[i * 2] - x, deck.p[i * 2 + 1] - z];
        const length = Math.hypot(ex, ez);
        if (length < 1e-6) continue;
        spans.push({ x, z, dx: ex / length, dz: ez / length, length, from, h0: deck.h[i - 1], h1: deck.h[i], first: i === 1, last: i === n - 1 });
        from += length;
      }
      const half = deck.w / 2;
      const xs = deck.p.filter((_, i) => !(i & 1));
      const zs = deck.p.filter((_, i) => i & 1);
      return { deck, spans, length: from, half, box: [Math.min(...xs) - half, Math.min(...zs) - half, Math.max(...xs) + half, Math.max(...zs) + half] };
    });
  }

  private find(x: number, z: number): Span | null {
    for (let k = 0; k < this.all.length; k++) {
      const { box, spans, half } = this.all[k];
      if (x < box[0] || z < box[1] || x > box[2] || z > box[3]) continue;
      for (let i = 0; i < spans.length; i++) {
        const s = spans[i];
        const [px, pz] = [x - s.x, z - s.z];
        const t = px * s.dx + pz * s.dz;
        // Bends are closed by letting inner spans run on a little
        const [low, high] = [s.first ? 0 : -half * 0.3, s.last ? s.length : s.length + half * 0.3];
        if (t < low || t > high || Math.abs(px * s.dz - pz * s.dx) > half) continue;
        return s;
      }
    }
    return null;
  }

  /** Height of the deck, or NaN where there is none */
  at(x: number, z: number): number {
    const s = this.find(x, z);
    if (!s) return NaN;
    const t = Math.min(1, Math.max(0, ((x - s.x) * s.dx + (z - s.z) * s.dz) / s.length));
    const h = s.h0 + (s.h1 - s.h0) * t;
    return this.eye < h - 0.9 ? NaN : h;
  }

  slope(x: number, z: number): Spot | null {
    const s = this.find(x, z);
    if (!s) return null;
    const g = (s.h1 - s.h0) / s.length;
    if (this.eye < Math.min(s.h0, s.h1) - 0.9) return null;
    return [s.dx * g, s.dz * g];
  }

  /** The car is somewhere around here: only near a bridge does its height matter */
  follow(x: number, y: number, z: number) {
    this.eye = this.all.some(({ box: b }) => x > b[0] - 4 && z > b[1] - 4 && x < b[2] + 4 && z < b[3] + 4) ? y : Infinity;
  }

  covers(x: number, z: number) {
    return !!this.find(x, z);
  }

  /** Whether whoever asks is underneath one */
  under(x: number, z: number) {
    return this.eye !== Infinity && this.covers(x, z) && Number.isNaN(this.at(x, z));
  }
}

export interface Station { s: number; at: Spot; side: Spot; top: number; low: number; bed: number }

/** Outline of a deck seen from the side: the road on top, arches or beams below, piers down to the ground */
export function outline({ deck, spans, length, half }: Laid, ground: (x: number, z: number) => number): Station[] {
  const [g0, g1] = deck.gap;
  const bays = deck.arches || Math.max(1, Math.round((g1 - g0) / 21));
  const bay = (g1 - g0) / bays;
  const thick = deck.arches ? Math.min(2, bay * 0.22) : 0.9;
  const piers = Array.from({ length: bays - 1 }, (_, i) => ({ s: g0 + (i + 1) * bay, long: thick }));
  const cuts = new Set<number>([0, length, g0, g1]);
  for (let s = 1; s < length; s += deck.arches ? 0.7 : 2.5) cuts.add(s);
  for (const s of spans) cuts.add(s.from);
  const edges = piers.flatMap((p) => [p.s - p.long / 2, p.s + p.long / 2]);
  const place = (s: number, pier: boolean): Station => {
    const at = spans.find((q) => s <= q.from + q.length) ?? spans[spans.length - 1];
    const t = s - at.from;
    const [x, z] = [at.x + at.dx * t, at.z + at.dz * t];
    const side: Spot = [-at.dz, at.dx];
    const top = at.h0 + ((at.h1 - at.h0) * t) / at.length;
    const bed = Math.min(...[-1, 0, 1].map((o) => ground(x + side[0] * half * o, z + side[1] * half * o))) - 0.7;
    let low = bed;
    if (!pier && s >= g0 && s <= g1) {
      low = top - 0.95;
      if (deck.arches) {
        const k = Math.min(bays - 1, Math.floor((s - g0) / bay));
        const [a, b] = [g0 + k * bay + (k ? thick / 2 : 0), g0 + (k + 1) * bay - (k < bays - 1 ? thick / 2 : 0)];
        const u = Math.min(1, Math.abs((s - (a + b) / 2) / ((b - a) / 2)));
        const crown = top - 0.7;
        low = crown - Math.min((b - a) * 0.45, crown - bed - 0.4) * (1 - Math.sqrt(1 - u * u));
      }
      low = Math.max(low, bed);
    }
    return { s, at: [x, z], side, top, low, bed };
  };
  const stations = [...cuts].sort((a, b) => a - b).filter((s) => !edges.some((e) => Math.abs(e - s) < 0.05))
    .map((s) => place(s, piers.some((p) => Math.abs(p.s - s) < p.long / 2)));
  for (const p of piers) for (const [s, inner] of [[p.s - p.long / 2, 1], [p.s + p.long / 2, -1]]) {
    stations.push({ ...place(s, false), s: s - inner * 1e-4 }, { ...place(s, true), s: s + inner * 1e-4 });
  }
  return stations.sort((a, b) => a.s - b.s);
}
