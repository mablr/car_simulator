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
  private scale = 0.9;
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
  }

  /** Size of the large map that keeps the area's proportions within the given space */
  fit(width: number, height: number): [number, number] {
    const [x0, z0, x1, z1] = this.chart.bounds;
    const s = Math.min(width / (x1 - x0), height / (z1 - z0));
    return [Math.round((x1 - x0) * s), Math.round((z1 - z0) * s)];
  }

  /** The large map's scale and middle, px */
  private get view() {
    const [w, h] = [this.canvas.clientWidth, this.canvas.clientHeight];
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
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    if (!w || !h) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = chart.background;
    ctx.fillRect(0, 0, w, h);

    const [x0, z0, x1, z1] = chart.bounds;
    const q = car.orientation;
    const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    // See further ahead at speed
    this.scale += (lerp(0.95, 0.5, clamp(car.speed / 45, 0, 1)) - this.scale) * (1 - Math.exp(-1.5 * dt));
    const scale = large ? Math.min(w / (x1 - x0), h / (z1 - z0)) : this.scale;
    const turn = large ? 0 : heading;
    const [cx, cy] = large ? [w / 2, h / 2] : [w / 2, h * 0.62];
    const [mx, mz] = large ? [(x0 + x1) / 2, (z0 + z1) / 2] : [car.position.x, car.position.z];
    const [s, c] = [Math.sin(turn), Math.cos(turn)];
    /** World position to screen */
    const at = (x: number, z: number): [number, number] => {
      const [u, v] = [-(x - mx) * scale, -(z - mz) * scale];
      return [cx + u * c - v * s, cy + u * s + v * c];
    };

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(turn);
    ctx.scale(scale / pxPerM, scale / pxPerM);
    ctx.drawImage(this.picture, -(x1 - mx) * pxPerM, -(z1 - mz) * pxPerM);
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `500 ${large ? 12 : 10.5}px ${FONT}`;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgb(15 18 22 / 0.85)';
    ctx.lineWidth = 3;
    ctx.fillStyle = '#eef0f2';
    const taken: [number, number, number][] = [];
    for (const l of chart.labels) {
      const [x, y] = at(l.x, l.z);
      const half = ctx.measureText(l.text).width / 2 + 3;
      if (x < half || x > w - half || y < 9 || y > h - 9) continue;
      if (!large && Math.hypot(x - cx, y - cy) < 22) continue;
      if (taken.some(([a, b, d]) => Math.abs(a - x) < d + half && Math.abs(b - y) < 14)) continue;
      taken.push([x, y, half]);
      ctx.strokeText(l.text, x, y);
      ctx.fillText(l.text, x, y);
    }

    // North, on the rim
    if (chart.north) {
      const [dx, dy] = [s, -c];
      const reach = Math.min(Math.abs(dx) > 1e-3 ? (w / 2 - 13) / Math.abs(dx) : 1e9, Math.abs(dy) > 1e-3 ? (h / 2 - 13) / Math.abs(dy) : 1e9);
      const [nx, ny] = [w / 2 + dx * reach, h / 2 + dy * reach];
      ctx.beginPath();
      ctx.arc(nx, ny, 9, 0, 7);
      ctx.fillStyle = 'rgb(15 18 22 / 0.85)';
      ctx.fill();
      ctx.fillStyle = '#ff8a5c';
      ctx.font = `700 11px ${FONT}`;
      ctx.fillText('N', nx, ny + 0.5);
    }

    if (large && this.pin) {
      const [px, py] = at(this.pin.x, this.pin.z);
      ctx.beginPath();
      ctx.arc(px, py, 7, 0, 7);
      ctx.fillStyle = '#ff6a3d';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    const [ax, ay] = at(car.position.x, car.position.z);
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
