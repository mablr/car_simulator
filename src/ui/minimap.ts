import type { Vehicle } from '../physics/vehicle';
import { clamp, lerp } from '../physics/util';
import type { Chart } from '../world/kit';

const LARGEST = 4096; // px, more than that is too much for phones
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const FONT_SMALL = `500 10.5px ${FONT}`;
const FONT_LARGE = `500 12px ${FONT}`;
const FONT_NORTH = `700 11px ${FONT}`;
const LABEL_PAD_X = 5;
const LABEL_H_SMALL = 18;
const LABEL_H_LARGE = 20;
const NORTH_SIZE = 22;
const ATLAS_SCALE = 2;
/** Cap smooth-cruising minimap repaints to ~30 Hz (zero-latency repaint on dirty/resize/toggle/pin). */
const MIN_DRAW_INTERVAL = 1 / 30;
const TWO_PI = Math.PI * 2;

/** Small map that turns with the car; opened up, the whole area with north at the top. */
export class Minimap {
  private readonly picture = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly pxPerM: number;
  private readonly labelHalfSmall: Float32Array;
  private readonly labelHalfLarge: Float32Array;
  private readonly labelAtlas: HTMLCanvasElement | null = null;
  private readonly smallSrcY: Int16Array;
  private readonly smallSrcW: Int16Array;
  private readonly smallCssW: Float32Array;
  private readonly largeSrcY: Int16Array;
  private readonly largeSrcW: Int16Array;
  private readonly largeCssW: Float32Array;
  private readonly northSprite: HTMLCanvasElement | null = null;
  private readonly largeCache = document.createElement('canvas');
  private largeCacheW = 0;
  private largeCacheH = 0;
  private largeCacheDpr = 0;
  private readonly takenX: Float32Array;
  private readonly takenY: Float32Array;
  private readonly takenD: Float32Array;
  private scale = 0.9;
  private cssW = 0;
  private cssH = 0;
  private dirty = true;
  private elapsed = Infinity;
  private lastX = NaN;
  private lastZ = NaN;
  private lastHeading = NaN;
  private lastScale = NaN;
  private lastLarge = false;
  private lastW = 0;
  private lastH = 0;
  private lastHasPin = false;
  private lastPinX = NaN;
  private lastPinZ = NaN;
  large = false;
  /** Point picked on the large map */
  pin: { x: number; z: number } | null = null;
  /** Live next stage waypoint (e.g. ~110 m ahead on rally stage) */
  waypoint: { x: number; z: number } | null = null;
  private route = false;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly chart: Chart, private readonly car: Vehicle) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    const [x0, z0, x1, z1] = chart.bounds;
    const px = (this.pxPerM = Math.min(2, LARGEST / Math.max(x1 - x0, z1 - z0)));
    this.picture.width = Math.ceil((x1 - x0) * px);
    this.picture.height = Math.ceil((z1 - z0) * px);
    this.paint();

    // Pre-measure and pre-rasterize every label once into an offscreen sprite atlas so draw()
    // never invokes font parsing, glyph shaping, strokeText, or fillText per frame.
    const n = chart.labels.length;
    this.labelHalfSmall = new Float32Array(n);
    this.labelHalfLarge = new Float32Array(n);
    this.smallSrcY = new Int16Array(n);
    this.smallSrcW = new Int16Array(n);
    this.smallCssW = new Float32Array(n);
    this.largeSrcY = new Int16Array(n);
    this.largeSrcW = new Int16Array(n);
    this.largeCssW = new Float32Array(n);
    this.takenX = new Float32Array(n);
    this.takenY = new Float32Array(n);
    this.takenD = new Float32Array(n);

    if (n > 0) {
      let maxCssW = 1;
      this.ctx.font = FONT_SMALL;
      for (let i = 0; i < n; i++) {
        const w = this.ctx.measureText(chart.labels[i].text).width;
        this.labelHalfSmall[i] = w * 0.5 + 3;
        const cw = Math.ceil(w) + LABEL_PAD_X * 2;
        this.smallCssW[i] = cw;
        this.smallSrcW[i] = cw * ATLAS_SCALE;
        if (cw > maxCssW) maxCssW = cw;
      }
      this.ctx.font = FONT_LARGE;
      for (let i = 0; i < n; i++) {
        const w = this.ctx.measureText(chart.labels[i].text).width;
        this.labelHalfLarge[i] = w * 0.5 + 3;
        const cw = Math.ceil(w) + LABEL_PAD_X * 2;
        this.largeCssW[i] = cw;
        this.largeSrcW[i] = cw * ATLAS_SCALE;
        if (cw > maxCssW) maxCssW = cw;
      }
      const atlas = document.createElement('canvas');
      atlas.width = maxCssW * ATLAS_SCALE;
      atlas.height = n * (LABEL_H_SMALL + LABEL_H_LARGE) * ATLAS_SCALE;
      const aCtx = atlas.getContext('2d');
      if (aCtx) {
        aCtx.scale(ATLAS_SCALE, ATLAS_SCALE);
        aCtx.textAlign = 'center';
        aCtx.textBaseline = 'middle';
        aCtx.lineJoin = 'round';
        aCtx.strokeStyle = 'rgb(15 18 22 / 0.85)';
        aCtx.lineWidth = 3;
        aCtx.fillStyle = '#eef0f2';
        let yCursor = 0;
        aCtx.font = FONT_SMALL;
        for (let i = 0; i < n; i++) {
          this.smallSrcY[i] = yCursor * ATLAS_SCALE;
          const cx = this.smallCssW[i] * 0.5;
          const cy = yCursor + LABEL_H_SMALL * 0.5;
          aCtx.strokeText(chart.labels[i].text, cx, cy);
          aCtx.fillText(chart.labels[i].text, cx, cy);
          yCursor += LABEL_H_SMALL;
        }
        aCtx.font = FONT_LARGE;
        for (let i = 0; i < n; i++) {
          this.largeSrcY[i] = yCursor * ATLAS_SCALE;
          const cx = this.largeCssW[i] * 0.5;
          const cy = yCursor + LABEL_H_LARGE * 0.5;
          aCtx.strokeText(chart.labels[i].text, cx, cy);
          aCtx.fillText(chart.labels[i].text, cx, cy);
          yCursor += LABEL_H_LARGE;
        }
        this.labelAtlas = atlas;
      }
    }

    if (chart.north) {
      const sprite = document.createElement('canvas');
      sprite.width = NORTH_SIZE * ATLAS_SCALE;
      sprite.height = NORTH_SIZE * ATLAS_SCALE;
      const nCtx = sprite.getContext('2d');
      if (nCtx) {
        nCtx.scale(ATLAS_SCALE, ATLAS_SCALE);
        const half = NORTH_SIZE * 0.5;
        nCtx.beginPath();
        nCtx.arc(half, half, 9, 0, 7);
        nCtx.fillStyle = 'rgb(15 18 22 / 0.85)';
        nCtx.fill();
        nCtx.fillStyle = '#ff8a5c';
        nCtx.font = FONT_NORTH;
        nCtx.textAlign = 'center';
        nCtx.textBaseline = 'middle';
        nCtx.fillText('N', half, half + 0.5);
        this.northSprite = sprite;
      }
    }

    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver((entries) => {
        const box = entries[0]?.contentRect;
        if (!box) return;
        const w = Math.round(box.width);
        const h = Math.round(box.height);
        if (w !== this.cssW || h !== this.cssH) {
          this.cssW = w;
          this.cssH = h;
          this.dirty = true;
        }
      }).observe(canvas);
    }
    this.resize();
  }

  /** Everything that stands still, once */
  private paint() {
    const { chart, pxPerM: px } = this;
    const p = this.picture.getContext('2d', { alpha: false })!;
    p.resetTransform();
    p.fillStyle = chart.background;
    p.fillRect(0, 0, this.picture.width, this.picture.height);
    // Seen from above, +X points left and +Z up
    p.setTransform(-px, 0, 0, -px, chart.bounds[2] * px, chart.bounds[3] * px);
    chart.paint(p);
    if (this.route && chart.route && chart.route.points.length >= 4) this.paintRoute(p, chart.route, px);
  }

  /** Whether the course of the stage is drawn onto the map */
  showRoute(on: boolean) {
    if (on === this.route) return;
    this.route = on;
    if (!on) this.waypoint = null;
    this.paint();
    this.largeCacheW = 0;
    this.dirty = true;
  }

  /** Bake glowing WRC stage route, arrowheads & start/sector/finish pins onto static map canvas. */
  private paintRoute(p: CanvasRenderingContext2D, route: NonNullable<Chart['route']>, px: number) {
    const pts = route.points;
    const trace = () => {
      p.beginPath();
      p.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
    };
    p.save();
    p.lineCap = 'round';
    p.lineJoin = 'round';
    // Dark contrast casing
    trace();
    p.strokeStyle = 'rgba(14, 16, 20, 0.92)';
    p.lineWidth = Math.max(18, 12 / px);
    p.stroke();
    // Glowing WRC orange stage line
    trace();
    p.strokeStyle = '#ff6d1f';
    p.lineWidth = Math.max(10.5, 6.8 / px);
    p.stroke();
    // Bright golden core
    trace();
    p.strokeStyle = '#ffd591';
    p.lineWidth = Math.max(3.6, 2.2 / px);
    p.stroke();

    // Directional arrowheads every ~320 m along the stage
    const arrowLen = Math.max(14, 9.5 / px);
    const arrowHalfW = arrowLen * 0.62;
    let sinceArrow = 160;
    p.fillStyle = '#ffffff';
    p.strokeStyle = 'rgba(14, 16, 20, 0.9)';
    p.lineWidth = Math.max(2.5, 1.8 / px);
    for (let i = 2; i < pts.length; i += 2) {
      const ax = pts[i - 2], az = pts[i - 1];
      const bx = pts[i], bz = pts[i + 1];
      const dx = bx - ax, dz = bz - az;
      const seg = Math.hypot(dx, dz);
      if (seg < 1e-3) continue;
      const tx = dx / seg, tz = dz / seg;
      let cursor = 320 - sinceArrow;
      while (cursor <= seg) {
        const cx = ax + tx * cursor;
        const cz = az + tz * cursor;
        const nx = -tz, nz = tx;
        p.beginPath();
        p.moveTo(cx + tx * arrowLen * 0.65, cz + tz * arrowLen * 0.65);
        p.lineTo(cx - tx * arrowLen * 0.45 + nx * arrowHalfW, cz - tz * arrowLen * 0.45 + nz * arrowHalfW);
        p.lineTo(cx - tx * arrowLen * 0.15, cz - tz * arrowLen * 0.15);
        p.lineTo(cx - tx * arrowLen * 0.45 - nx * arrowHalfW, cz - tz * arrowLen * 0.45 - nz * arrowHalfW);
        p.closePath();
        p.stroke();
        p.fill();
        cursor += 320;
      }
      sinceArrow = (sinceArrow + seg) % 320;
    }

    // Start, sector & finish markers
    if (route.markers) {
      for (const m of route.markers) {
        const r = m.kind === 'sector' ? Math.max(11, 7.5 / px) : Math.max(17, 11.5 / px);
        p.beginPath();
        p.arc(m.x, m.z, r, 0, TWO_PI);
        p.fillStyle = m.kind === 'start' ? '#22c55e' : m.kind === 'finish' ? '#ef4444' : '#f5b82e';
        p.fill();
        p.strokeStyle = '#ffffff';
        p.lineWidth = Math.max(3.5, 2.5 / px);
        p.stroke();
      }
    }
    p.restore();
  }

  /** Crisp screen-space route overlay baked once into largeCache so the full 11 km stage pops cleanly. */
  private drawLargeRoute(ctx: CanvasRenderingContext2D, route: NonNullable<Chart['route']>, cx: number, cy: number, mx: number, mz: number, scale: number) {
    const pts = route.points;
    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(cx - (pts[0] - mx) * scale, cy - (pts[1] - mz) * scale);
      for (let i = 2; i < pts.length; i += 2) {
        ctx.lineTo(cx - (pts[i] - mx) * scale, cy - (pts[i + 1] - mz) * scale);
      }
    };
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    trace();
    ctx.strokeStyle = 'rgba(14, 16, 20, 0.9)';
    ctx.lineWidth = 6.5;
    ctx.stroke();
    trace();
    ctx.strokeStyle = '#ff6d1f';
    ctx.lineWidth = 3.6;
    ctx.stroke();
    trace();
    ctx.strokeStyle = '#ffd591';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    if (route.markers) {
      for (const m of route.markers) {
        const x = cx - (m.x - mx) * scale;
        const y = cy - (m.z - mz) * scale;
        const r = m.kind === 'sector' ? 3.5 : 6;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TWO_PI);
        ctx.fillStyle = m.kind === 'start' ? '#22c55e' : m.kind === 'finish' ? '#ef4444' : '#f5b82e';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /** Refresh cached CSS size without causing per-frame forced layout inside draw(). */
  resize() {
    this.cssW = this.canvas.clientWidth;
    this.cssH = this.canvas.clientHeight;
    this.dirty = true;
  }

  invalidate() {
    this.dirty = true;
  }

  /** Size of the large map that keeps the area's proportions within the given space */
  fit(width: number, height: number): [number, number] {
    const [x0, z0, x1, z1] = this.chart.bounds;
    const s = Math.min(width / (x1 - x0), height / (z1 - z0));
    return [Math.round((x1 - x0) * s), Math.round((z1 - z0) * s)];
  }

  /** The large map's scale and middle, px */
  private get view() {
    const w = this.cssW || this.canvas.clientWidth;
    const h = this.cssH || this.canvas.clientHeight;
    const [x0, z0, x1, z1] = this.chart.bounds;
    return { w, h, scale: Math.min(w / (x1 - x0), h / (z1 - z0)), mx: (x0 + x1) / 2, mz: (z0 + z1) / 2 };
  }

  /** World position of a point on the large map */
  worldAt(px: number, py: number) {
    const { w, h, scale, mx, mz } = this.view;
    return { x: mx - (px - w / 2) / scale, z: mz - (py - h / 2) / scale };
  }

  /** Where a world position is on the large map */
  screenAt(x: number, z: number) {
    const { w, h, scale, mx, mz } = this.view;
    return { x: w / 2 - (x - mx) * scale, y: h / 2 - (z - mz) * scale, w, h };
  }

  private drawLabels(ctx: CanvasRenderingContext2D, w: number, h: number, cx: number, cy: number, mx: number, mz: number, scale: number, c: number, s: number, large: boolean) {
    const labels = this.chart.labels;
    const n = labels.length;
    if (n === 0) return;
    const halves = large ? this.labelHalfLarge : this.labelHalfSmall;
    const atlas = this.labelAtlas;
    const srcY = large ? this.largeSrcY : this.smallSrcY;
    const srcW = large ? this.largeSrcW : this.smallSrcW;
    const cssWArr = large ? this.largeCssW : this.smallCssW;
    const cssH = large ? LABEL_H_LARGE : LABEL_H_SMALL;
    const srcH = cssH * ATLAS_SCALE;
    const halfH = cssH * 0.5;
    if (!atlas) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = large ? FONT_LARGE : FONT_SMALL;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgb(15 18 22 / 0.85)';
      ctx.lineWidth = 3;
      ctx.fillStyle = '#eef0f2';
    }
    const { takenX, takenY, takenD } = this;
    let takenCount = 0;
    for (let i = 0; i < n; i++) {
      const l = labels[i];
      const u = -(l.x - mx) * scale;
      const v = -(l.z - mz) * scale;
      const x = cx + u * c - v * s;
      const y = cy + u * s + v * c;
      const half = halves[i];
      if (x < half || x > w - half || y < 9 || y > h - 9) continue;
      if (!large) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy < 484) continue;
      }
      let overlap = false;
      for (let k = 0; k < takenCount; k++) {
        if (Math.abs(takenX[k] - x) < takenD[k] + half && Math.abs(takenY[k] - y) < 14) {
          overlap = true;
          break;
        }
      }
      if (overlap) continue;
      takenX[takenCount] = x;
      takenY[takenCount] = y;
      takenD[takenCount] = half;
      takenCount++;
      if (atlas) {
        const cw = cssWArr[i];
        ctx.drawImage(atlas, 0, srcY[i], srcW[i], srcH, x - cw * 0.5, y - halfH, cw, cssH);
      } else {
        ctx.strokeText(l.text, x, y);
        ctx.fillText(l.text, x, y);
      }
    }
  }

  private drawNorth(ctx: CanvasRenderingContext2D, w: number, h: number, s: number, c: number) {
    if (!this.chart.north) return;
    const dx = s;
    const dy = -c;
    const absDx = dx < 0 ? -dx : dx;
    const absDy = dy < 0 ? -dy : dy;
    const rx = absDx > 1e-3 ? (w * 0.5 - 13) / absDx : 1e9;
    const ry = absDy > 1e-3 ? (h * 0.5 - 13) / absDy : 1e9;
    const reach = rx < ry ? rx : ry;
    const nx = w * 0.5 + dx * reach;
    const ny = h * 0.5 + dy * reach;
    if (this.northSprite) {
      const half = NORTH_SIZE * 0.5;
      ctx.drawImage(this.northSprite, nx - half, ny - half, NORTH_SIZE, NORTH_SIZE);
    } else {
      ctx.beginPath();
      ctx.arc(nx, ny, 9, 0, 7);
      ctx.fillStyle = 'rgb(15 18 22 / 0.85)';
      ctx.fill();
      ctx.fillStyle = '#ff8a5c';
      ctx.font = FONT_NORTH;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('N', nx, ny + 0.5);
    }
  }

  draw(dt: number) {
    const { canvas, ctx, car, chart, large, pxPerM } = this;
    let w = this.cssW;
    let h = this.cssH;
    if (!w || !h) {
      w = this.cssW = canvas.clientWidth;
      h = this.cssH = canvas.clientHeight;
      if (!w || !h) return;
    }

    const bounds = chart.bounds;
    const x0 = bounds[0];
    const z0 = bounds[1];
    const x1 = bounds[2];
    const z1 = bounds[3];
    const q = car.orientation;
    const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    // See further ahead at speed
    this.scale += (lerp(0.95, 0.5, clamp(car.speed / 45, 0, 1)) - this.scale) * (1 - Math.exp(-1.5 * dt));
    this.elapsed += dt;
    const scale = large ? Math.min(w / (x1 - x0), h / (z1 - z0)) : this.scale;
    const carX = car.position.x;
    const carZ = car.position.z;
    const pin = this.pin;
    const hasPin = large && pin !== null;
    const pinX = hasPin ? pin.x : 0;
    const pinZ = hasPin ? pin.z : 0;

    // Skip repainting the 2D canvas when unchanged or within smooth-cruising ~30 Hz budget
    const force =
      this.dirty ||
      large !== this.lastLarge ||
      w !== this.lastW ||
      h !== this.lastH ||
      hasPin !== this.lastHasPin ||
      (hasPin && (pinX !== this.lastPinX || pinZ !== this.lastPinZ));
    if (!force) {
      const dx = carX - this.lastX;
      const dz = carZ - this.lastZ;
      const movePxSq = (dx * dx + dz * dz) * scale * scale;
      let turnDiff = Math.abs(heading - this.lastHeading);
      if (turnDiff > Math.PI) turnDiff = Math.abs(turnDiff - TWO_PI);
      const scaleDiff = Math.abs(scale - this.lastScale);
      if (movePxSq < 0.0625 && turnDiff < 0.003 && scaleDiff < 0.001) return;
      if (this.elapsed < MIN_DRAW_INTERVAL) return;
    }
    this.dirty = false;
    this.elapsed = 0;
    this.lastX = carX;
    this.lastZ = carZ;
    this.lastHeading = heading;
    this.lastScale = scale;
    this.lastLarge = large;
    this.lastW = w;
    this.lastH = h;
    this.lastHasPin = hasPin;
    this.lastPinX = pinX;
    this.lastPinZ = pinZ;

    const dpr = Math.min(devicePixelRatio || 1, 2);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const turn = large ? 0 : heading;
    const cx = w * 0.5;
    const cy = large ? h * 0.5 : h * 0.62;
    const mx = large ? (x0 + x1) * 0.5 : carX;
    const mz = large ? (z0 + z1) * 0.5 : carZ;
    const s = large ? 0 : Math.sin(turn);
    const c = large ? 1 : Math.cos(turn);

    if (large) {
      // Static full-map view: cache map + labels + north badge at exact display pixel size
      if (this.largeCacheW !== pw || this.largeCacheH !== ph || this.largeCacheDpr !== dpr) {
        this.largeCacheW = pw;
        this.largeCacheH = ph;
        this.largeCacheDpr = dpr;
        this.largeCache.width = pw;
        this.largeCache.height = ph;
        const lCtx = this.largeCache.getContext('2d', { alpha: false })!;
        lCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        lCtx.fillStyle = chart.background;
        lCtx.fillRect(0, 0, w, h);
        const pic = this.picture;
        const picCx = (x1 - mx) * pxPerM;
        const picCy = (z1 - mz) * pxPerM;
        const ratio = scale / pxPerM;
        lCtx.save();
        lCtx.translate(cx, cy);
        lCtx.scale(ratio, ratio);
        lCtx.drawImage(pic, -picCx, -picCy);
        lCtx.restore();
        if (this.route && chart.route && chart.route.points.length >= 4) {
          this.drawLargeRoute(lCtx, chart.route, cx, cy, mx, mz, scale);
        }
        this.drawLabels(lCtx, w, h, cx, cy, mx, mz, scale, 1, 0, true);
        this.drawNorth(lCtx, w, h, 0, 1);
      }
      ctx.drawImage(this.largeCache, 0, 0, w, h);
    } else {
      ctx.fillStyle = chart.background;
      ctx.fillRect(0, 0, w, h);

      // Blit only the visible crop of the cached static map canvas
      const pic = this.picture;
      const picCx = (x1 - mx) * pxPerM;
      const picCy = (z1 - mz) * pxPerM;
      const maxX = cx > w - cx ? cx : w - cx;
      const maxY = cy > h - cy ? cy : h - cy;
      const maxR = Math.sqrt(maxX * maxX + maxY * maxY);
      const picR = (maxR * pxPerM) / scale + 2;
      const sx = Math.max(0, Math.floor(picCx - picR));
      const sy = Math.max(0, Math.floor(picCy - picR));
      const ex = Math.min(pic.width, Math.ceil(picCx + picR));
      const ey = Math.min(pic.height, Math.ceil(picCy + picR));
      const sw = ex - sx;
      const sh = ey - sy;
      if (sw > 0 && sh > 0) {
        ctx.save();
        ctx.translate(cx, cy);
        if (turn !== 0) ctx.rotate(turn);
        const ratio = scale / pxPerM;
        ctx.scale(ratio, ratio);
        ctx.drawImage(pic, sx, sy, sw, sh, sx - picCx, sy - picCy, sw, sh);
        ctx.restore();
      }
      this.drawLabels(ctx, w, h, cx, cy, mx, mz, scale, c, s, false);
      this.drawNorth(ctx, w, h, s, c);
    }

    if (this.waypoint) {
      const wu = -(this.waypoint.x - mx) * scale;
      const wv = -(this.waypoint.z - mz) * scale;
      const wx = cx + wu * c - wv * s;
      const wy = cy + wu * s + wv * c;
      if (wx >= -12 && wx <= w + 12 && wy >= -12 && wy <= h + 12) {
        ctx.beginPath();
        ctx.arc(wx, wy, large ? 6 : 5.5, 0, TWO_PI);
        ctx.fillStyle = '#ffe14d';
        ctx.fill();
        ctx.strokeStyle = '#11161d';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
    }

    if (hasPin) {
      const pu = -(pinX - mx) * scale;
      const pv = -(pinZ - mz) * scale;
      const px = cx + pu * c - pv * s;
      const py = cy + pu * s + pv * c;
      ctx.beginPath();
      ctx.arc(px, py, 7, 0, 7);
      ctx.fillStyle = '#ff6a3d';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    const au = -(carX - mx) * scale;
    const av = -(carZ - mz) * scale;
    const ax = cx + au * c - av * s;
    const ay = cy + au * s + av * c;
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(turn - heading);
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#ff6a3d';
    ctx.fill();
    ctx.restore();
  }
}
