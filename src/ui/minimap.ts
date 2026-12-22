import type { Vehicle } from '../physics/vehicle';
import { clamp, lerp } from '../physics/util';
import type { Chart } from '../world/kit';

const LARGEST = 4096; // px, more than that is too much for phones
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

/** Small map that turns with the car; opened up, the whole area with north at the top. */
export class Minimap {
  private readonly picture = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly pxPerM: number;
  private readonly labelHalfSmall: Float32Array;
  private readonly labelHalfLarge: Float32Array;
  private readonly takenX: Float32Array;
  private readonly takenY: Float32Array;
  private readonly takenD: Float32Array;
  private scale = 0.9;
  private cssW = 0;
  private cssH = 0;
  private dirty = true;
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

  constructor(private readonly canvas: HTMLCanvasElement, private readonly chart: Chart, private readonly car: Vehicle) {
    this.ctx = canvas.getContext('2d')!;
    const [x0, z0, x1, z1] = chart.bounds;
    const px = (this.pxPerM = Math.min(2, LARGEST / Math.max(x1 - x0, z1 - z0)));
    this.picture.width = Math.ceil((x1 - x0) * px);
    this.picture.height = Math.ceil((z1 - z0) * px);
    const p = this.picture.getContext('2d')!;
    p.fillStyle = chart.background;
    p.fillRect(0, 0, this.picture.width, this.picture.height);
    // Seen from above, +X points left and +Z up
    p.setTransform(-px, 0, 0, -px, x1 * px, z1 * px);
    chart.paint(p);

    // Pre-measure every label once so draw() never invokes font shaping per frame
    const n = chart.labels.length;
    this.labelHalfSmall = new Float32Array(n);
    this.labelHalfLarge = new Float32Array(n);
    this.takenX = new Float32Array(n);
    this.takenY = new Float32Array(n);
    this.takenD = new Float32Array(n);
    this.ctx.font = `500 10.5px ${FONT}`;
    for (let i = 0; i < n; i++) this.labelHalfSmall[i] = this.ctx.measureText(chart.labels[i].text).width * 0.5 + 3;
    this.ctx.font = `500 12px ${FONT}`;
    for (let i = 0; i < n; i++) this.labelHalfLarge[i] = this.ctx.measureText(chart.labels[i].text).width * 0.5 + 3;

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
    const scale = large ? Math.min(w / (x1 - x0), h / (z1 - z0)) : this.scale;
    const carX = car.position.x;
    const carZ = car.position.z;
    const pin = this.pin;
    const hasPin = large && pin !== null;
    const pinX = hasPin ? pin.x : 0;
    const pinZ = hasPin ? pin.z : 0;

    // Skip repainting the 2D canvas when the car, zoom, size, and pin are visually unchanged
    if (
      !this.dirty &&
      large === this.lastLarge &&
      w === this.lastW &&
      h === this.lastH &&
      hasPin === this.lastHasPin &&
      (!hasPin || (pinX === this.lastPinX && pinZ === this.lastPinZ))
    ) {
      const movePx = Math.hypot(carX - this.lastX, carZ - this.lastZ) * scale;
      const turnDiff = Math.abs(heading - this.lastHeading);
      const scaleDiff = Math.abs(scale - this.lastScale);
      if (movePx < 0.15 && turnDiff < 0.002 && scaleDiff < 0.0005) return;
    }
    this.dirty = false;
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
    ctx.fillStyle = chart.background;
    ctx.fillRect(0, 0, w, h);

    const turn = large ? 0 : heading;
    const cx = w * 0.5;
    const cy = large ? h * 0.5 : h * 0.62;
    const mx = large ? (x0 + x1) * 0.5 : carX;
    const mz = large ? (z0 + z1) * 0.5 : carZ;
    const s = Math.sin(turn);
    const c = Math.cos(turn);

    // Blit only the visible crop of the cached static map canvas
    const pic = this.picture;
    const picCx = (x1 - mx) * pxPerM;
    const picCy = (z1 - mz) * pxPerM;
    const maxR = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));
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

    const labels = chart.labels;
    if (labels.length > 0) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `500 ${large ? 12 : 10.5}px ${FONT}`;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgb(15 18 22 / 0.85)';
      ctx.lineWidth = 3;
      ctx.fillStyle = '#eef0f2';
      const halves = large ? this.labelHalfLarge : this.labelHalfSmall;
      const { takenX, takenY, takenD } = this;
      let takenCount = 0;
      for (let i = 0; i < labels.length; i++) {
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
        ctx.strokeText(l.text, x, y);
        ctx.fillText(l.text, x, y);
      }
    }

    // North, on the rim
    if (chart.north) {
      const dx = s;
      const dy = -c;
      const reach = Math.min(Math.abs(dx) > 1e-3 ? (w * 0.5 - 13) / Math.abs(dx) : 1e9, Math.abs(dy) > 1e-3 ? (h * 0.5 - 13) / Math.abs(dy) : 1e9);
      const nx = w * 0.5 + dx * reach;
      const ny = h * 0.5 + dy * reach;
      ctx.beginPath();
      ctx.arc(nx, ny, 9, 0, 7);
      ctx.fillStyle = 'rgb(15 18 22 / 0.85)';
      ctx.fill();
      ctx.fillStyle = '#ff8a5c';
      ctx.font = `700 11px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('N', nx, ny + 0.5);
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
