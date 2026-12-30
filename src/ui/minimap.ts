import type { Vehicle } from '../physics/vehicle';
import { clamp, lerp } from '../physics/util';
import type { Chart } from '../world/kit';

const LARGEST_DESKTOP = 4096; // px, more than that is too much for phones
const LARGEST_HANDHELD = 2048;
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const FONT_SMALL = `500 10.5px ${FONT}`;
const FONT_LARGE = `500 12px ${FONT}`;
const FONT_NORTH = `700 11px ${FONT}`;
const LABEL_PAD_X = 5;
const LABEL_H_SMALL = 18;
const LABEL_H_LARGE = 20;
const NORTH_SIZE = 22;
const ATLAS_SCALE = 2;
/** Cap smooth-cruising minimap repaints to ~30 Hz on desktop and ~18 Hz on handheld (zero-latency repaint on dirty/resize/toggle/pin). */
const MIN_DRAW_INTERVAL_DESKTOP = 1 / 30;
const MIN_DRAW_INTERVAL_HANDHELD = 1 / 18;
const TWO_PI = Math.PI * 2;
const isCoarsePointer = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

export interface MinimapPeer {
  x: number;
  z: number;
  heading: number;
  color: string;
  name: string;
}

export interface RaceTrackMapConfig {
  loop: readonly [number, number][];
  startFinish: { x: number; z: number; heading: number };
  selfColor?: string;
}

export interface TrackMapTransform {
  cx: number;
  cy: number;
  mx: number;
  mz: number;
  scale: number;
}

/** Computes a north-up uniform transform fitting a closed track loop inside width x height with padding. */
export function computeTrackMapTransform(
  loop: readonly [number, number][],
  width: number,
  height: number,
  paddingFrac = 0.12,
): TrackMapTransform {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < loop.length; i++) {
    const x = loop[i][0];
    const z = loop[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    return { cx: width * 0.5, cy: height * 0.5, mx: 0, mz: 0, scale: 1 };
  }
  const pad = Math.max(0, Math.min(0.4, paddingFrac));
  const spanX = Math.max(1, maxX - minX);
  const spanZ = Math.max(1, maxZ - minZ);
  const scale = Math.min(
    (width * (1 - 2 * pad)) / spanX,
    (height * (1 - 2 * pad)) / spanZ,
  );
  return {
    cx: width * 0.5,
    cy: height * 0.5,
    mx: (minX + maxX) * 0.5,
    mz: (minZ + maxZ) * 0.5,
    scale,
  };
}

/** Projects a world (x, z) point onto the north-up track map canvas (+X = west/left, +Z = north/up). */
export function projectTrackPoint(
  x: number,
  z: number,
  tr: TrackMapTransform,
): { x: number; y: number } {
  return {
    x: tr.cx - (x - tr.mx) * tr.scale,
    y: tr.cy - (z - tr.mz) * tr.scale,
  };
}

/** Small map that turns with the car; opened up, the whole area with north at the top. */
export class Minimap {
  private readonly picture = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly pxPerM: number;
  private readonly minDrawInterval: number;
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
  private readonly raceCache = document.createElement('canvas');
  private raceCacheW = 0;
  private raceCacheH = 0;
  private raceCacheDpr = 0;
  private raceCacheLarge = false;
  private raceTrack: RaceTrackMapConfig | null = null;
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
  private remotePlayers: readonly MinimapPeer[] = [];
  large = false;
  /** Point picked on the large map */
  pin: { x: number; z: number } | null = null;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly chart: Chart, private readonly car: Vehicle) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    const handheld = isCoarsePointer();
    const largest = handheld ? LARGEST_HANDHELD : LARGEST_DESKTOP;
    this.minDrawInterval = handheld ? MIN_DRAW_INTERVAL_HANDHELD : MIN_DRAW_INTERVAL_DESKTOP;
    const [x0, z0, x1, z1] = chart.bounds;
    const px = (this.pxPerM = Math.min(2, largest / Math.max(x1 - x0, z1 - z0)));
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

  /** Optional remote multiplayer peers to display on both small and large minimaps. */
  setRemotePlayers(peers: readonly { x: number; z: number; heading: number; color: string; name: string }[]): void {
    const had = this.remotePlayers.length > 0;
    const has = peers.length > 0;
    this.remotePlayers = peers;
    if (had !== has) this.dirty = true;
  }

  /** Switch the minimap into full-circuit multiplayer overview showing every player's live dot. */
  setRaceTrackMap(config: RaceTrackMapConfig | null): void {
    this.raceTrack = config;
    this.raceCacheW = 0;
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

  /** Full-circuit multiplayer track overview showing every player as a colored dot. */
  private drawRaceTrackMap(dt: number, w: number, h: number) {
    const track = this.raceTrack!;
    const { canvas, ctx, car, chart, large, pxPerM } = this;
    const q = car.orientation;
    const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    const carX = car.position.x;
    const carZ = car.position.z;

    this.elapsed += dt;
    const force =
      this.dirty ||
      large !== this.lastLarge ||
      w !== this.lastW ||
      h !== this.lastH;
    if (!force) {
      if (this.remotePlayers.length === 0) {
        const dx = carX - this.lastX;
        const dz = carZ - this.lastZ;
        let turnDiff = Math.abs(heading - this.lastHeading);
        if (turnDiff > Math.PI) turnDiff = Math.abs(turnDiff - TWO_PI);
        if (dx * dx + dz * dz < 0.04 && turnDiff < 0.01) return;
      }
      if (this.elapsed < this.minDrawInterval) return;
    }

    this.dirty = false;
    this.elapsed = 0;
    this.lastX = carX;
    this.lastZ = carZ;
    this.lastHeading = heading;
    this.lastLarge = large;
    this.lastW = w;
    this.lastH = h;

    const dpr = Math.min(devicePixelRatio || 1, 2);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const tr = computeTrackMapTransform(track.loop, w, h, large ? 0.08 : 0.12);

    // Pre-render & cache the full Spa circuit backdrop once per size/DPR
    if (
      this.raceCacheW !== pw ||
      this.raceCacheH !== ph ||
      this.raceCacheDpr !== dpr ||
      this.raceCacheLarge !== large
    ) {
      this.raceCacheW = pw;
      this.raceCacheH = ph;
      this.raceCacheDpr = dpr;
      this.raceCacheLarge = large;
      this.raceCache.width = pw;
      this.raceCache.height = ph;
      const rCtx = this.raceCache.getContext('2d', { alpha: false })!;
      rCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      rCtx.fillStyle = '#0c1018';
      rCtx.fillRect(0, 0, w, h);

      // Subtle geography context aligned pixel-for-pixel behind the circuit outline
      const pic = this.picture;
      const picCx = (chart.bounds[2] - tr.mx) * pxPerM;
      const picCy = (chart.bounds[3] - tr.mz) * pxPerM;
      const ratio = tr.scale / pxPerM;
      rCtx.save();
      rCtx.globalAlpha = 0.22;
      rCtx.translate(tr.cx, tr.cy);
      rCtx.scale(ratio, ratio);
      rCtx.drawImage(pic, -picCx, -picCy);
      rCtx.restore();

      // Full closed Spa circuit outline (dark casing + crisp broadcast ribbon)
      const loop = track.loop;
      if (loop.length >= 2) {
        rCtx.beginPath();
        for (let i = 0; i < loop.length; i++) {
          const p = projectTrackPoint(loop[i][0], loop[i][1], tr);
          if (i === 0) rCtx.moveTo(p.x, p.y);
          else rCtx.lineTo(p.x, p.y);
        }
        rCtx.closePath();
        rCtx.lineJoin = 'round';
        rCtx.lineCap = 'round';
        rCtx.strokeStyle = 'rgba(0, 0, 0, 0.82)';
        rCtx.lineWidth = large ? 9 : 6;
        rCtx.stroke();
        rCtx.strokeStyle = 'rgba(226, 234, 244, 0.92)';
        rCtx.lineWidth = large ? 5.2 : 3.2;
        rCtx.stroke();
      }

      // Start / Finish chequered tick perpendicular to track heading
      const sf = track.startFinish;
      const sfPt = projectTrackPoint(sf.x, sf.z, tr);
      const perpX = -Math.cos(sf.heading);
      const perpY = Math.sin(sf.heading);
      const halfTick = large ? 8 : 5.5;
      rCtx.beginPath();
      rCtx.moveTo(sfPt.x - perpX * halfTick, sfPt.y - perpY * halfTick);
      rCtx.lineTo(sfPt.x + perpX * halfTick, sfPt.y + perpY * halfTick);
      rCtx.strokeStyle = '#ffffff';
      rCtx.lineWidth = large ? 4 : 3;
      rCtx.stroke();
      rCtx.strokeStyle = '#e10600';
      rCtx.lineWidth = large ? 2 : 1.5;
      rCtx.stroke();

      this.drawNorth(rCtx, w, h, 0, 1);
    }

    ctx.drawImage(this.raceCache, 0, 0, w, h);

    // Draw ALL rival players as crisp colored dots anywhere on the circuit
    const peers = this.remotePlayers;
    const peerR = large ? 6.5 : 4.5;
    if (peers.length > 0) {
      if (large) {
        ctx.font = FONT_SMALL;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
      }
      for (let i = 0; i < peers.length; i++) {
        const peer = peers[i];
        const pt = projectTrackPoint(peer.x, peer.z, tr);
        // Dark halo for contrast against the white track ribbon
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, peerR + 1.6, 0, TWO_PI);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.fill();
        // Colored player dot + crisp white border
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, peerR, 0, TWO_PI);
        ctx.fillStyle = peer.color || '#39c5ff';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = large ? 2 : 1.6;
        ctx.stroke();

        if (large && peer.name) {
          const lx = pt.x + peerR + 5;
          const ly = pt.y;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = 'rgba(10, 14, 20, 0.88)';
          ctx.lineWidth = 3;
          ctx.strokeText(peer.name, lx, ly);
          ctx.fillStyle = '#f3f6fb';
          ctx.fillText(peer.name, lx, ly);
        }
      }
    }

    // Draw local player LAST (always on top) with subtle glow & heading pointer
    const selfPt = projectTrackPoint(carX, carZ, tr);
    const selfR = large ? 7.5 : 5.4;
    const selfColor = track.selfColor || '#ff5a2f';

    ctx.beginPath();
    ctx.arc(selfPt.x, selfPt.y, selfR + 3.2, 0, TWO_PI);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.fill();

    // Directional white nose tick showing heading
    ctx.save();
    ctx.translate(selfPt.x, selfPt.y);
    ctx.rotate(-heading);
    ctx.beginPath();
    ctx.moveTo(0, -(selfR + 4.2));
    ctx.lineTo(3.4, -selfR + 1);
    ctx.lineTo(-3.4, -selfR + 1);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(selfPt.x, selfPt.y, selfR, 0, TWO_PI);
    ctx.fillStyle = selfColor;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = large ? 2.4 : 2;
    ctx.stroke();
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

    if (this.raceTrack) {
      this.drawRaceTrackMap(dt, w, h);
      return;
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
      if (this.remotePlayers.length === 0) {
        const dx = carX - this.lastX;
        const dz = carZ - this.lastZ;
        const movePxSq = (dx * dx + dz * dz) * scale * scale;
        let turnDiff = Math.abs(heading - this.lastHeading);
        if (turnDiff > Math.PI) turnDiff = Math.abs(turnDiff - TWO_PI);
        const scaleDiff = Math.abs(scale - this.lastScale);
        if (movePxSq < 0.0625 && turnDiff < 0.003 && scaleDiff < 0.001) return;
      }
      if (this.elapsed < this.minDrawInterval) return;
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

    const peers = this.remotePlayers;
    if (peers.length > 0) {
      for (let i = 0; i < peers.length; i++) {
        const peer = peers[i];
        const ru = -(peer.x - mx) * scale;
        const rv = -(peer.z - mz) * scale;
        const rx = cx + ru * c - rv * s;
        const ry = cy + ru * s + rv * c;
        if (rx < -14 || rx > w + 14 || ry < -14 || ry > h + 14) continue;
        ctx.save();
        ctx.translate(rx, ry);
        ctx.rotate(turn - peer.heading);
        ctx.beginPath();
        ctx.moveTo(0, -8);
        ctx.lineTo(5.5, 6.5);
        ctx.lineTo(0, 3);
        ctx.lineTo(-5.5, 6.5);
        ctx.closePath();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.fillStyle = peer.color || '#39c5ff';
        ctx.fill();
        ctx.restore();
      }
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
