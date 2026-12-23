import type { Vehicle } from '../physics/vehicle';
import { clamp, lerp } from '../physics/util';
import type { Chart } from '../world/kit';

const LARGEST = 4096; // px, more than that is too much for phones
const FONT = '"JetBrains Mono", "Inter", "SF Mono", ui-monospace, monospace';

const CYBER_BG: Record<string, string> = {
  '#2a3037': '#060912', // CHART.land -> obsidian void
  '#1d3d56': '#081d33', // CHART.water -> nocturnal ocean / river
  '#31503c': '#0b191d', // CHART.green -> muted nocturnal hills / track grass
};

const CYBER_FILL: Record<string, string> = {
  '#2a3037': '#0a0f1d', // urban ground
  '#1d3d56': '#081d33', // nocturnal ocean / stream
  '#31503c': '#0b191d', // deep muted forest / hills
  '#24292f': '#0d1a2c', // lower roads / quays
  '#363d45': '#102438', // plazas / calçadão
  '#8b939c': '#00c4e6', // glowing electric cyan roads
  '#434b55': '#181b2e', // dark-violet/slate building footprints
  '#8a7748': '#2a1632', // landmark buildings (Copacabana Palace, Gothic, Hall)
  '#5b636c': '#0d2e46', // proving ground tarmac
  '#c9ced4': '#ff2a6d', // proving ground obstacles
};

function mapBackground(bg: string): string {
  return CYBER_BG[bg.toLowerCase()] ?? '#060912';
}

/**
 * One-time startup proxy around the offscreen static map Canvas2D context.
 * Remaps default Chart colors into the Cyberpunk 2077 Night City GPS Radar palette
 * without touching `src/world/*` and with zero per-frame cost.
 */
function paintCyberChart(p: CanvasRenderingContext2D, chart: Chart, px: number) {
  let rawFill = '';
  let rawStroke = '';
  const invPx = 1 / px;

  const proxy = new Proxy(p, {
    set(target, prop, value) {
      if (prop === 'fillStyle' && typeof value === 'string') {
        rawFill = value.toLowerCase();
        target.fillStyle = CYBER_FILL[rawFill] ?? value;
        return true;
      }
      if (prop === 'strokeStyle' && typeof value === 'string') {
        rawStroke = value.toLowerCase();
        target.strokeStyle = rawStroke === '#8b939c' ? '#00f0ff' : value;
        return true;
      }
      (target as unknown as Record<PropertyKey, unknown>)[prop] = value;
      return true;
    },
    get(target, prop) {
      if (prop === 'fill') {
        return (fillRule?: CanvasFillRule) => {
          const rf = rawFill;
          if (rf === '#8b939c') {
            // Glowing electric cyan road network: soft outer aura + bright road fill + sharp kerb edge
            target.strokeStyle = 'rgba(0, 240, 255, 0.24)';
            target.lineWidth = 2.6 * invPx;
            target.lineJoin = 'round';
            target.stroke();
            target.fillStyle = '#00c4e6';
            if (fillRule) target.fill(fillRule);
            else target.fill();
            target.strokeStyle = 'rgba(130, 252, 255, 0.52)';
            target.lineWidth = 0.8 * invPx;
            target.stroke();
            return;
          }
          if (fillRule) target.fill(fillRule);
          else target.fill();
          if (rf === '#434b55') {
            target.strokeStyle = '#303a5e';
            target.lineWidth = 0.9 * invPx;
            target.lineJoin = 'miter';
            target.stroke();
          } else if (rf === '#8a7748') {
            target.strokeStyle = '#ff2a6d';
            target.lineWidth = 1.6 * invPx;
            target.lineJoin = 'miter';
            target.stroke();
          } else if (rf === '#1d3d56') {
            target.strokeStyle = 'rgba(0, 224, 255, 0.34)';
            target.lineWidth = 1.6 * invPx;
            target.stroke();
          } else if (rf === '#363d45') {
            target.strokeStyle = 'rgba(0, 240, 255, 0.24)';
            target.lineWidth = 0.9 * invPx;
            target.stroke();
          } else if (rf === '#31503c') {
            target.strokeStyle = 'rgba(0, 210, 175, 0.14)';
            target.lineWidth = 1.0 * invPx;
            target.stroke();
          } else if (rf === '#5b636c') {
            target.strokeStyle = '#00c8e8';
            target.lineWidth = 1.5 * invPx;
            target.stroke();
          }
        };
      }
      if (prop === 'fillRect') {
        return (x: number, y: number, w: number, h: number) => {
          target.fillRect(x, y, w, h);
          if (rawFill === '#5b636c') {
            target.strokeStyle = '#00c8e8';
            target.lineWidth = 1.5 * invPx;
            target.strokeRect(x, y, w, h);
          }
        };
      }
      if (prop === 'stroke') {
        return () => {
          if (rawStroke === '#8b939c') {
            target.strokeStyle = '#00f0ff';
            target.lineWidth = 1.5 * invPx;
          }
          target.stroke();
        };
      }
      const val = (target as unknown as Record<PropertyKey, unknown>)[prop];
      return typeof val === 'function' ? (val as (...a: unknown[]) => unknown).bind(target) : val;
    },
  });

  chart.paint(proxy);

  // Subtle Night City tactical 100 m coordinate grid baked once into the static picture
  const [x0, z0, x1, z1] = chart.bounds;
  const step = 100;
  p.strokeStyle = 'rgba(0, 240, 255, 0.065)';
  p.lineWidth = invPx;
  p.beginPath();
  for (let gx = Math.ceil(x0 / step) * step; gx <= x1; gx += step) {
    p.moveTo(gx, z0);
    p.lineTo(gx, z1);
  }
  for (let gz = Math.ceil(z0 / step) * step; gz <= z1; gz += step) {
    p.moveTo(x0, gz);
    p.lineTo(x1, gz);
  }
  p.stroke();
}

/** Pre-render the translucent electric-cyan heading scanner cone once (zero per-frame gradient allocs). */
function createHeadingCone(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 92;
  c.height = 92;
  const ctx = c.getContext('2d')!;
  const cx = 46;
  const cy = 54;
  const r = 46;
  const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
  grad.addColorStop(0, 'rgba(0, 240, 255, 0.42)');
  grad.addColorStop(0.55, 'rgba(0, 240, 255, 0.14)');
  grad.addColorStop(1, 'rgba(0, 240, 255, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, r, -Math.PI * 0.5 - 0.44, -Math.PI * 0.5 + 0.44);
  ctx.closePath();
  ctx.fill();

  // Crisp Kiroshi scanner rim arc
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.28)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.68, -Math.PI * 0.5 - 0.4, -Math.PI * 0.5 + 0.4);
  ctx.stroke();
  return c;
}

export interface MinimapRampMarker {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
}

export interface MinimapGateMarker {
  readonly x: number;
  readonly z: number;
  readonly active?: boolean;
}

/** Small tactical GPS radar that turns with the car; opened up, the whole sector with north at the top. */
export class Minimap {
  private readonly picture = document.createElement('canvas');
  private readonly coneSprite: HTMLCanvasElement;
  private readonly bgColor: string;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly pxPerM: number;
  private readonly labelHalfSmall: Float32Array;
  private readonly labelHalfLarge: Float32Array;
  private readonly takenX: Float32Array;
  private readonly takenY: Float32Array;
  private readonly takenD: Float32Array;
  private ramps: readonly MinimapRampMarker[] = [];
  private raceGates: readonly MinimapGateMarker[] = [];
  private raceActiveGate = -1;
  private raceGateLen = 0;
  private lastGate0X = NaN;
  private lastGate0Z = NaN;
  private pulsePhase = 0;
  private lastPulseStep = -1;
  private scale = 0.95;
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
  private lastRaceGate = -2;
  private lastRaceCount = 0;
  private lastFlying = false;
  large = false;
  /** Point picked on the large map */
  pin: { x: number; z: number } | null = null;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly chart: Chart, private car: Vehicle) {
    this.ctx = canvas.getContext('2d')!;
    this.bgColor = mapBackground(chart.background);
    this.coneSprite = createHeadingCone();
    const [x0, z0, x1, z1] = chart.bounds;
    const px = (this.pxPerM = Math.min(2, LARGEST / Math.max(x1 - x0, z1 - z0)));
    this.picture.width = Math.ceil((x1 - x0) * px);
    this.picture.height = Math.ceil((z1 - z0) * px);
    const p = this.picture.getContext('2d')!;
    p.fillStyle = this.bgColor;
    p.fillRect(0, 0, this.picture.width, this.picture.height);
    // Seen from above, +X points left and +Z up
    p.setTransform(-px, 0, 0, -px, x1 * px, z1 * px);
    paintCyberChart(p, chart, px);

    // Pre-measure every label once so draw() never invokes font shaping per frame
    const n = chart.labels.length;
    this.labelHalfSmall = new Float32Array(n);
    this.labelHalfLarge = new Float32Array(n);
    this.takenX = new Float32Array(n);
    this.takenY = new Float32Array(n);
    this.takenD = new Float32Array(n);
    this.ctx.font = `600 10px ${FONT}`;
    for (let i = 0; i < n; i++) this.labelHalfSmall[i] = this.ctx.measureText(chart.labels[i].text).width * 0.5 + 4;
    this.ctx.font = `600 11.5px ${FONT}`;
    for (let i = 0; i < n; i++) this.labelHalfLarge[i] = this.ctx.measureText(chart.labels[i].text).width * 0.5 + 4;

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

  /** Rebind the tracked vehicle on live car swaps. */
  setCar(car: Vehicle) {
    this.car = car;
    this.dirty = true;
  }

  /** Set static stunt ramp markers to render on the tactical radar. */
  setRamps(ramps: readonly MinimapRampMarker[]) {
    this.ramps = ramps;
    this.dirty = true;
  }

  /** Set active street-race checkpoint markers (pass empty array or negative gate index when idle). */
  setRaceGates(gates: readonly MinimapGateMarker[], activeGate: number) {
    const ag = activeGate >= 0 && activeGate < gates.length ? gates[activeGate] : null;
    const gx = ag ? ag.x : NaN;
    const gz = ag ? ag.z : NaN;
    if (
      gates !== this.raceGates ||
      activeGate !== this.raceActiveGate ||
      gates.length !== this.raceGateLen ||
      gx !== this.lastGate0X ||
      gz !== this.lastGate0Z
    ) {
      this.raceGates = gates;
      this.raceActiveGate = activeGate;
      this.raceGateLen = gates.length;
      this.lastGate0X = gx;
      this.lastGate0Z = gz;
      this.dirty = true;
    }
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
    const fcar = car as Vehicle & { flying?: boolean; altitude?: number };
    const flying = Boolean(fcar.flying);
    const altZoom = flying ? clamp((fcar.altitude ?? 0) / 140, 0, 1) * 0.16 : 0;
    // See further ahead at speed and when soaring above the skyline
    const targetScale = lerp(0.95, 0.5, clamp(car.speed / 45, 0, 1)) - altZoom;
    this.scale += (targetScale - this.scale) * (1 - Math.exp(-1.5 * dt));
    const scale = large ? Math.min(w / (x1 - x0), h / (z1 - z0)) : this.scale;
    const carX = car.position.x;
    const carZ = car.position.z;
    const pin = this.pin;
    const hasPin = large && pin !== null;
    const pinX = hasPin ? pin.x : 0;
    const pinZ = hasPin ? pin.z : 0;
    const raceActive = this.raceGates.length > 0 && this.raceActiveGate >= 0 && this.raceActiveGate < this.raceGates.length;
    if (raceActive) this.pulsePhase += dt * 4.5;
    const pulseStep = raceActive ? Math.floor(this.pulsePhase * 4) : -1;

    // Skip repainting the 2D canvas when the car, zoom, size, pin, and race state are visually unchanged
    if (
      !this.dirty &&
      large === this.lastLarge &&
      w === this.lastW &&
      h === this.lastH &&
      hasPin === this.lastHasPin &&
      (!hasPin || (pinX === this.lastPinX && pinZ === this.lastPinZ)) &&
      this.raceActiveGate === this.lastRaceGate &&
      this.raceGates.length === this.lastRaceCount &&
      pulseStep === this.lastPulseStep &&
      flying === this.lastFlying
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
    this.lastRaceGate = this.raceActiveGate;
    this.lastRaceCount = this.raceGates.length;
    this.lastPulseStep = pulseStep;
    this.lastFlying = flying;

    const dpr = Math.min(devicePixelRatio || 1, 2);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = this.bgColor;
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

    // Street & landmark labels in crisp cyber-cyan with obsidian halo
    const labels = chart.labels;
    if (labels.length > 0) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${large ? 11.5 : 10}px ${FONT}`;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(4, 7, 15, 0.94)';
      ctx.lineWidth = 3.4;
      ctx.fillStyle = '#c4f9ff';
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
        if (x < half || x > w - half || y < 10 || y > h - 10) continue;
        if (!large) {
          const dx = x - cx;
          const dy = y - cy;
          if (dx * dx + dy * dy < 576) continue;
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

    // Stunt ramp chevron icons on tactical radar
    const ramps = this.ramps;
    for (let i = 0; i < ramps.length; i++) {
      const r = ramps[i];
      const ru = -(r.x - mx) * scale;
      const rv = -(r.z - mz) * scale;
      const rx = cx + ru * c - rv * s;
      const ry = cy + ru * s + rv * c;
      if (rx < -14 || rx > w + 14 || ry < -14 || ry > h + 14) continue;
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(turn - r.heading);
      ctx.fillStyle = 'rgba(6, 9, 18, 0.9)';
      ctx.strokeStyle = '#00f0ff';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(6.5, 5);
      ctx.lineTo(0, 2.5);
      ctx.lineTo(-6.5, 5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#fcee0a';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-3.2, 0.5);
      ctx.lineTo(0, -3.5);
      ctx.lineTo(3.2, 0.5);
      ctx.stroke();
      ctx.restore();
    }

    // Active street race checkpoint gates, upcoming route trace & pulsing target reticle
    if (raceActive) {
      const gates = this.raceGates;
      const activeIdx = this.raceActiveGate;
      const pulse = 0.5 + 0.5 * Math.sin(this.pulsePhase);

      // Subtle glowing route guide polyline from current gate through remaining gates
      ctx.save();
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
      ctx.lineWidth = large ? 2.2 : 1.7;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      for (let i = activeIdx; i < gates.length; i++) {
        const g = gates[i];
        const gu = -(g.x - mx) * scale;
        const gv = -(g.z - mz) * scale;
        const gx = cx + gu * c - gv * s;
        const gy = cy + gu * s + gv * c;
        if (i === activeIdx) ctx.moveTo(gx, gy);
        else ctx.lineTo(gx, gy);
      }
      ctx.stroke();
      ctx.restore();

      // Upcoming checkpoints
      for (let i = activeIdx + 1; i < gates.length; i++) {
        const g = gates[i];
        const gu = -(g.x - mx) * scale;
        const gv = -(g.z - mz) * scale;
        const gx = cx + gu * c - gv * s;
        const gy = cy + gu * s + gv * c;
        if (gx < -14 || gx > w + 14 || gy < -14 || gy > h + 14) continue;
        const isNext = i === activeIdx + 1;
        const isFinish = i === gates.length - 1;
        ctx.beginPath();
        ctx.arc(gx, gy, isNext ? 5.5 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = isNext ? 'rgba(255, 42, 109, 0.25)' : 'rgba(0, 240, 255, 0.16)';
        ctx.fill();
        ctx.strokeStyle = isFinish ? '#fcee0a' : isNext ? '#ff2a6d' : 'rgba(0, 240, 255, 0.55)';
        ctx.lineWidth = isNext ? 1.8 : 1.2;
        ctx.stroke();
      }

      // Active target gate — pulsing electric cyan + cyber yellow concentric rings
      const ag = gates[activeIdx];
      const agu = -(ag.x - mx) * scale;
      const agv = -(ag.z - mz) * scale;
      const agx = cx + agu * c - agv * s;
      const agy = cy + agu * s + agv * c;
      const inView = agx >= 8 && agx <= w - 8 && agy >= 8 && agy <= h - 8;
      if (inView) {
        ctx.beginPath();
        ctx.arc(agx, agy, 8 + pulse * 5, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(0, 240, 255, ${(0.85 - pulse * 0.45).toFixed(2)})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(agx, agy, 6, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(252, 238, 10, 0.28)';
        ctx.fill();
        ctx.strokeStyle = '#fcee0a';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(agx, agy, 2.3, 0, Math.PI * 2);
        ctx.fillStyle = '#00f0ff';
        ctx.fill();
      } else {
        // Clamp pulsing directional rim beacon when active gate is beyond radar view
        const dx = agx - cx;
        const dy = agy - cy;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const pad = 12;
        const tx = ux > 1e-4 ? (w - pad - cx) / ux : ux < -1e-4 ? (pad - cx) / ux : 1e9;
        const ty = uy > 1e-4 ? (h - pad - cy) / uy : uy < -1e-4 ? (pad - cy) / uy : 1e9;
        const t = Math.min(tx, ty);
        const bx = cx + ux * t;
        const by = cy + uy * t;
        ctx.save();
        ctx.translate(bx, by);
        ctx.rotate(Math.atan2(uy, ux) + Math.PI * 0.5);
        ctx.beginPath();
        ctx.moveTo(0, -7 - pulse * 2);
        ctx.lineTo(5.5, 5);
        ctx.lineTo(0, 2.5);
        ctx.lineTo(-5.5, 5);
        ctx.closePath();
        ctx.fillStyle = '#fcee0a';
        ctx.fill();
        ctx.strokeStyle = '#00f0ff';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();
      }
    }

    // North compass tag on the rim — chamfered obsidian + crimson/yellow glyph
    if (chart.north) {
      const dx = s;
      const dy = -c;
      const reach = Math.min(Math.abs(dx) > 1e-3 ? (w * 0.5 - 14) / Math.abs(dx) : 1e9, Math.abs(dy) > 1e-3 ? (h * 0.5 - 14) / Math.abs(dy) : 1e9);
      const nx = w * 0.5 + dx * reach;
      const ny = h * 0.5 + dy * reach;
      ctx.beginPath();
      ctx.moveTo(nx - 6, ny - 9);
      ctx.lineTo(nx + 9, ny - 9);
      ctx.lineTo(nx + 9, ny + 6);
      ctx.lineTo(nx + 6, ny + 9);
      ctx.lineTo(nx - 9, ny + 9);
      ctx.lineTo(nx - 9, ny - 6);
      ctx.closePath();
      ctx.fillStyle = 'rgba(6, 9, 18, 0.94)';
      ctx.fill();
      ctx.strokeStyle = '#ff2a6d';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#fcee0a';
      ctx.font = `700 10.5px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('N', nx, ny + 0.5);
    }

    // Waypoint reticle on the enlarged map
    if (hasPin) {
      const pu = -(pinX - mx) * scale;
      const pv = -(pinZ - mz) * scale;
      const px = cx + pu * c - pv * s;
      const py = cy + pu * s + pv * c;
      ctx.beginPath();
      ctx.arc(px, py, 10, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(252, 238, 10, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px - 14, py);
      ctx.lineTo(px - 7, py);
      ctx.moveTo(px + 7, py);
      ctx.lineTo(px + 14, py);
      ctx.moveTo(px, py - 14);
      ctx.lineTo(px, py - 7);
      ctx.moveTo(px, py + 7);
      ctx.lineTo(px, py + 14);
      ctx.strokeStyle = '#ff2a6d';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#fcee0a';
      ctx.fill();
      ctx.strokeStyle = '#060912';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Player tactical chevron + translucent electric-cyan heading cone
    const au = -(carX - mx) * scale;
    const av = -(carZ - mz) * scale;
    const ax = cx + au * c - av * s;
    const ay = cy + au * s + av * c;
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(turn - heading);
    if (large) {
      ctx.drawImage(this.coneSprite, -26, -31, 52, 52);
    } else {
      ctx.drawImage(this.coneSprite, -46, -54);
    }
    ctx.beginPath();
    ctx.moveTo(0, -10.5);
    ctx.lineTo(7.5, 8);
    ctx.lineTo(0, 3.8);
    ctx.lineTo(-7.5, 8);
    ctx.closePath();
    ctx.strokeStyle = flying ? '#00f0ff' : '#060912';
    ctx.lineWidth = flying ? 2.4 : 3.2;
    ctx.lineJoin = 'miter';
    ctx.stroke();
    ctx.fillStyle = flying ? '#fcee0a' : '#fcee0a';
    ctx.fill();
    ctx.restore();
  }
}
