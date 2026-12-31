/** A hit on the windscreen, in its own plane */
export interface Star { u: number; v: number; force: number; frame: boolean; seed: number }

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
function dice(seed: number) {
  let s = (seed * 7919 + 13) % 2147483647;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** Size in dots of what the cracks are drawn on. @param box the pane: from, and how wide and tall, m */
export const sheetSize = (box: readonly number[], width: number): [number, number] => [width, Math.max(8, Math.round((box[3] * width) / box[2]))];

/** Draws every crack of a windscreen. Radial ones come first and run far; the rings between them follow, and close up towards the hit. */
class Cracks {
  /** Pixels per metre */
  private readonly k: number;

  constructor(private readonly ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, private readonly box: readonly [number, number, number, number], private readonly width: number, private readonly height: number) {
    this.k = width / box[2];
  }

  draw(stars: Star[]) {
    this.ctx.globalCompositeOperation = 'source-over';
    this.ctx.fillStyle = 'rgb(128,128,0)';
    this.ctx.fillRect(0, 0, this.width, this.height);
    const webs = stars.map((s) => (s.frame ? undefined : this.web(s)));
    for (const [i, s] of stars.entries()) if (!s.frame) this.facets(webs[i]!, dice(s.seed + 5));
    this.ctx.globalCompositeOperation = 'lighter';
    for (const [i, s] of stars.entries()) {
      if (s.frame) this.edge(s);
      else this.cracks(webs[i]!, s);
    }
    this.ctx.globalCompositeOperation = 'destination-out';
    for (const s of stars) this.tear(s);
    this.ctx.globalCompositeOperation = 'source-over';
  }

  private to(u: number, v: number): [number, number] {
    return [(u - this.box[0]) * this.k, this.height - (v - this.box[1]) * this.k];
  }

  private stroke(points: [number, number][], wide: number, bright: number) {
    const { ctx } = this;
    ctx.lineWidth = Math.max(0.6, wide * this.k);
    ctx.strokeStyle = `rgb(0,0,${Math.round(255 * clamp(bright, 0, 1))})`;
    ctx.beginPath();
    points.forEach(([u, v], i) => (i ? ctx.lineTo(...this.to(u, v)) : ctx.moveTo(...this.to(u, v))));
    ctx.stroke();
  }

  /** Points along each ray, on common rings: `web[ray][ring]`; a ray that has stopped has no more points */
  private web(s: Star) {
    const random = dice(s.seed);
    const hard = clamp((s.force - 1) / 9, 0, 1);
    const rays = Math.round(13 + 15 * hard);
    const reach = 0.16 + 0.85 * hard ** 0.7;
    const radii = [0.008];
    while (radii[radii.length - 1] < 1.5) radii.push(radii[radii.length - 1] * 1.2 + 0.012);
    return Array.from({ length: rays }, (_, r) => {
      let angle = ((r + 0.7 * random()) / rays) * Math.PI * 2;
      const end = reach * (random() < 0.3 ? 1.3 + random() : 0.35 + 0.8 * random());
      const points: [number, number][] = [];
      for (const radius of radii) {
        if (radius > end && points.length > 2) break;
        const wobble = radius * (0.97 + 0.06 * random());
        points.push([s.u + Math.cos(angle) * wobble, s.v + Math.sin(angle) * wobble]);
        angle += (random() - 0.5) * 0.09;
      }
      return points;
    });
  }

  /** Every splinter leans its own way and so catches another part of the sky */
  private facets(web: [number, number][][], random: () => number) {
    const { ctx } = this;
    web.forEach((ray, r) => {
      const next = web[(r + 1) % web.length];
      const last = Math.min(ray.length, next.length);
      for (let k = 1; k < last; k++) {
        const lean = 70 * Math.exp(-k / 9);
        const c = () => Math.round(128 + (random() - 0.5) * 2 * lean);
        ctx.fillStyle = `rgb(${c()},${c()},${Math.round(20 * Math.exp(-k / 6))})`;
        ctx.beginPath();
        ctx.moveTo(...this.to(...ray[k - 1]));
        for (const p of [ray[k], next[k], next[k - 1]]) ctx.lineTo(...this.to(...p));
        ctx.fill();
      }
    });
  }

  private cracks(web: [number, number][][], s: Star) {
    const random = dice(s.seed + 11);
    const hard = clamp((s.force - 1) / 9, 0, 1);
    web.forEach((ray, r) => {
      const next = web[(r + 1) % web.length];
      const half = Math.ceil(ray.length / 2);
      this.stroke(ray.slice(0, half), 0.0021, 0.8);
      this.stroke(ray.slice(half - 1), 0.0014, 0.55);
      // Some split on their way
      if (ray.length > 9 && random() < 0.45) {
        const from = 5 + Math.floor(random() * (ray.length - 7));
        const [p, q] = [ray[from], ray[from - 1]];
        let angle = Math.atan2(p[1] - q[1], p[0] - q[0]) + (random() < 0.5 ? -1 : 1) * (0.25 + 0.3 * random());
        const twig: [number, number][] = [p];
        for (let n = 2 + random() * 5; n > 0; n--) {
          const [a, b] = twig[twig.length - 1];
          twig.push([a + Math.cos(angle) * 0.04, b + Math.sin(angle) * 0.04]);
          angle += (random() - 0.5) * 0.25;
        }
        this.stroke(twig, 0.0012, 0.45);
      }
      for (let k = 1; k < Math.min(ray.length, next.length); k++) {
        // Close together at the hit, further out only here and there
        if (random() > (0.55 + 0.5 * hard) * Math.exp(-k / (5 + 8 * hard)) + 0.05) continue;
        const [a, b] = [ray[k], next[Math.min(next.length - 1, k + (random() < 0.2 ? 1 : 0))]];
        const pull = 0.94 + 0.04 * random();
        const middle: [number, number] = [s.u + ((a[0] + b[0]) / 2 - s.u) * pull, s.v + ((a[1] + b[1]) / 2 - s.v) * pull];
        this.stroke([a, middle, b], 0.0016, 0.65 * Math.exp(-k / 20));
      }
    });
    // The glass in the middle is ground to powder
    const powder = 0.008 + 0.034 * hard;
    for (let n = 60 + 220 * hard; n > 0; n--) {
      const [far, a, turn] = [powder * random() ** 0.7, random() * 6.283, random() * 6.283];
      const [u, v] = [s.u + Math.cos(a) * far, s.v + Math.sin(a) * far];
      const l = 0.003 + 0.004 * random();
      this.stroke([[u, v], [u + Math.cos(turn) * l, v + Math.sin(turn) * l]], 0.0015, 0.5);
    }
  }

  /** The frame has given way: long cracks wander in from its edge, more or less side by side */
  private edge(s: Star) {
    const random = dice(s.seed);
    const hard = clamp((s.force - 1) / 9, 0, 1);
    const [u0, v0, wide, tall] = this.box;
    const inward = Math.atan2(v0 + tall / 2 - s.v, u0 + wide / 2 - s.u);
    const run = (u: number, v: number, angle: number, long: number, level: number) => {
      const line: [number, number][] = [[u, v]];
      const bend = (random() - 0.5) * 0.12;
      for (let l = 0; l < long; l += 0.03) {
        angle += bend + (random() - 0.5) * 0.22;
        u += Math.cos(angle) * 0.03;
        v += Math.sin(angle) * 0.03;
        line.push([u, v]);
        if (level < 2 && random() < 0.05 + 0.07 * hard) run(u, v, angle + (random() < 0.5 ? -1 : 1) * (0.35 + 0.5 * random()), (long - l) * 0.7, level + 1);
      }
      this.stroke(line, 0.0021 - 0.0004 * level, 0.75 - 0.12 * level);
    };
    const n = Math.round(2 + 6 * hard);
    for (let i = 0; i < n; i++) run(s.u + (random() - 0.5) * 0.12, s.v + (random() - 0.5) * 0.08, inward + (random() - 0.5) * 1.9, 0.2 + (0.35 + 1.1 * hard) * random(), 0);
  }

  /** Only the hardest blows tear the film */
  private tear(s: Star) {
    if (s.frame || s.force < 9) return;
    const { ctx } = this;
    const random = dice(s.seed + 3);
    const size = Math.min(0.13, 0.012 * (s.force - 8));
    let angle = random() * 3;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    for (let i = 0; i < 11; i++, angle += 0.571) {
      const r = size * (i % 2 ? 0.25 + 0.3 * random() : 0.7 + 0.5 * random());
      const p = this.to(s.u + Math.cos(angle) * r, s.v + Math.sin(angle) * r);
      if (i) ctx.lineTo(...p);
      else ctx.moveTo(...p);
    }
    ctx.fill();
  }
}

/** All of them as numbers, the lowest row first as in a texture */
export function drawnCracks(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, box: readonly [number, number, number, number], width: number, height: number, stars: Star[]) {
  new Cracks(ctx, box, width, height).draw(stars);
  const data = new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer), row = width * 4, kept = new Uint8Array(row);
  for (let low = 0, high = (height - 1) * row; low < high; low += row, high -= row) {
    kept.set(data.subarray(low, low + row));
    data.copyWithin(low, high, high + row);
    data.set(kept, high);
  }
  return data;
}
