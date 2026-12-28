import type { Vehicle } from '../physics/vehicle';
import { clamp } from '../physics/util';
import type { ChartRoute } from '../world/kit';

export type PaceKind = 'left' | 'right' | 'hairpin-left' | 'hairpin-right' | 'jump' | 'finish' | 'straight';

export interface PaceNote {
  /** Stage distance along route where this callout apex / feature occurs, m */
  readonly atM: number;
  readonly kind: PaceKind;
  /** 1 = tightest / hairpin, 6 = flat-out */
  readonly severity: 1 | 2 | 3 | 4 | 5 | 6;
  readonly label: string;
}

export interface ActivePaceNote {
  distM: number;
  kind: PaceKind;
  severity: 1 | 2 | 3 | 4 | 5 | 6;
  label: string;
}

export interface RallyNavState {
  progressM: number;
  totalM: number;
  remainingM: number;
  pct: number;
  offRouteM: number;
  offRoute: boolean;
  /** Signed relative angle (rad) from car forward to return point on stage (+ = left, - = right) */
  returnAngleRad: number;
  wrongWay: boolean;
  started: boolean;
  finished: boolean;
  justFinished: boolean;
  elapsedS: number;
  nextNote: ActivePaceNote;
  thenNote: ActivePaceNote | null;
  nextWaypoint: { x: number; z: number };
}

const OFF_ROUTE_M = 26;
const WAYPOINT_LOOKAHEAD_M = 110;
const RETURN_LOOKAHEAD_M = 60;
const FINISH_MARGIN_M = 35;

/** Format seconds as MM:SS.d */
export function formatStageTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  const whole = Math.floor(rem);
  const tenth = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenth}`;
}

/**
 * Pure, zero-DOM WRC stage navigator & co-driver pace-note computer.
 * World convention: +X = West, +Z = North, heading = 0 faces +Z, +pi/2 faces +X (West / left of +Z).
 */
export class RallyNavigator {
  readonly xs: Float64Array;
  readonly zs: Float64Array;
  readonly cum: Float64Array;
  readonly totalM: number;
  readonly notes: PaceNote[];

  private started = false;
  private finished = false;
  private elapsedS = 0;
  private maxProgressM = 0;
  private wrongWayTimer = 0;
  private lastSeg = 0;

  readonly state: RallyNavState;

  constructor(route: ChartRoute) {
    const pts = route.points;
    const n = Math.floor(pts.length / 2);
    this.xs = new Float64Array(n);
    this.zs = new Float64Array(n);
    this.cum = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      this.xs[i] = pts[i * 2];
      this.zs[i] = pts[i * 2 + 1];
      if (i > 0) {
        this.cum[i] = this.cum[i - 1] + Math.hypot(this.xs[i] - this.xs[i - 1], this.zs[i] - this.zs[i - 1]);
      }
    }
    this.totalM = n > 0 ? this.cum[n - 1] : 0;
    this.notes = this.extractNotes(route);
    const startPt = { x: n > 0 ? this.xs[0] : 0, z: n > 0 ? this.zs[0] : 0 };
    this.state = {
      progressM: 0,
      totalM: this.totalM,
      remainingM: this.totalM,
      pct: 0,
      offRouteM: 0,
      offRoute: false,
      returnAngleRad: 0,
      wrongWay: false,
      started: false,
      finished: false,
      justFinished: false,
      elapsedS: 0,
      nextNote: { distM: 0, kind: 'straight', severity: 6, label: 'À fond' },
      thenNote: null,
      nextWaypoint: startPt,
    };
  }

  reset(): void {
    this.started = false;
    this.finished = false;
    this.elapsedS = 0;
    this.maxProgressM = 0;
    this.wrongWayTimer = 0;
    this.lastSeg = 0;
    this.state.progressM = 0;
    this.state.remainingM = this.totalM;
    this.state.pct = 0;
    this.state.offRouteM = 0;
    this.state.offRoute = false;
    this.state.returnAngleRad = 0;
    this.state.wrongWay = false;
    this.state.started = false;
    this.state.finished = false;
    this.state.justFinished = false;
    this.state.elapsedS = 0;
  }

  /** Sample point and unit tangent along the polyline at stage distance `d` (metres). */
  sampleAt(d: number): { x: number; z: number; tx: number; tz: number } {
    const n = this.xs.length;
    if (n === 0) return { x: 0, z: 0, tx: 0, tz: 1 };
    if (n === 1) return { x: this.xs[0], z: this.zs[0], tx: 0, tz: 1 };
    const clamped = clamp(d, 0, this.totalM);
    let lo = 0;
    let hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] <= clamped) lo = mid;
      else hi = mid;
    }
    const seg = this.cum[hi] - this.cum[lo];
    const t = seg > 1e-6 ? (clamped - this.cum[lo]) / seg : 0;
    const dx = this.xs[hi] - this.xs[lo];
    const dz = this.zs[hi] - this.zs[lo];
    const len = Math.hypot(dx, dz) || 1;
    return {
      x: this.xs[lo] + dx * t,
      z: this.zs[lo] + dz * t,
      tx: dx / len,
      tz: dz / len,
    };
  }

  private tangentAt(d: number): [number, number] {
    const a = this.sampleAt(d - 14);
    const b = this.sampleAt(d + 14);
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-5) return [a.tx, a.tz];
    return [dx / len, dz / len];
  }

  private extractNotes(route: ChartRoute): PaceNote[] {
    const notes: PaceNote[] = [];
    if (this.totalM < 30) return notes;

    // 1. Scan stage at 15 m intervals for peak corner curvature
    const step = 15;
    const samples: { d: number; deg: number; right: boolean }[] = [];
    for (let d = 25; d < this.totalM - 35; d += step) {
      const [t0x, t0z] = this.tangentAt(d - 24);
      const [t1x, t1z] = this.tangentAt(d + 24);
      const dot = clamp(t0x * t1x + t0z * t1z, -1, 1);
      const deg = (Math.acos(dot) * 180) / Math.PI;
      // Right-handed Y-up (+X = West, +Z = North):
      // Facing +Z (0,1), turning RIGHT (East = -X) gives t0=(0,1), t1=(-1,0):
      // cross = t0x * t1z - t0z * t1x = 0 - 1*(-1) = +1 > 0 => RIGHT!
      const cross = t0x * t1z - t0z * t1x;
      samples.push({ d, deg, right: cross > 0 });
    }

    // Group contiguous bends >= 20 deg and pick peak apex in each cluster
    let i = 0;
    while (i < samples.length) {
      if (samples[i].deg < 20) {
        i++;
        continue;
      }
      const right = samples[i].right;
      let peak = samples[i];
      let j = i + 1;
      while (j < samples.length && samples[j].deg >= 18 && samples[j].right === right) {
        if (samples[j].deg > peak.deg) peak = samples[j];
        j++;
      }
      const deg = peak.deg;
      let severity: PaceNote['severity'];
      let kind: PaceKind;
      let label: string;
      if (deg >= 105) {
        severity = 1;
        kind = right ? 'hairpin-right' : 'hairpin-left';
        label = right ? 'Épingle D' : 'Épingle G';
      } else if (deg >= 78) {
        severity = 2;
        kind = right ? 'right' : 'left';
        label = right ? 'Droite 2' : 'Gauche 2';
      } else if (deg >= 52) {
        severity = 3;
        kind = right ? 'right' : 'left';
        label = right ? 'Droite 3' : 'Gauche 3';
      } else if (deg >= 34) {
        severity = 4;
        kind = right ? 'right' : 'left';
        label = right ? 'Droite 4' : 'Gauche 4';
      } else {
        severity = 5;
        kind = right ? 'right' : 'left';
        label = right ? 'Droite 5' : 'Gauche 5';
      }
      // Avoid cramming two same-direction notes within 45 m
      const prev = notes[notes.length - 1];
      if (!prev || peak.d - prev.atM >= 45 || prev.kind !== kind) {
        notes.push({ atM: peak.d, kind, severity, label });
      } else if (severity < prev.severity) {
        notes[notes.length - 1] = { atM: peak.d, kind, severity, label };
      }
      i = j;
    }

    // 2. Inject iconic Jump notes near Salto markers
    if (route.markers) {
      for (const m of route.markers) {
        if (!/salto|jump/i.test(m.label)) continue;
        const proj = this.projectPoint(m.x, m.z, true);
        if (proj.distM < 80) {
          notes.push({ atM: proj.alongM, kind: 'jump', severity: 2, label: `Saut · ${m.label}` });
        }
      }
    }

    // 3. Finish callout
    notes.push({ atM: this.totalM, kind: 'finish', severity: 1, label: 'Arrivée' });
    notes.sort((a, b) => a.atM - b.atM);
    return notes;
  }

  private projectPoint(x: number, z: number, fullScan: boolean): { alongM: number; distM: number; seg: number; tx: number; tz: number } {
    const n = this.xs.length;
    if (n < 2) return { alongM: 0, distM: 0, seg: 0, tx: 0, tz: 1 };
    const startIdx = fullScan ? 0 : Math.max(0, this.lastSeg - 10);
    const endIdx = fullScan ? n - 2 : Math.min(n - 2, this.lastSeg + 20);
    let bestD2 = Infinity;
    let bestAlong = 0;
    let bestSeg = 0;
    let bestTx = 0;
    let bestTz = 1;

    const scan = (from: number, to: number) => {
      for (let i = from; i <= to; i++) {
        const ax = this.xs[i], az = this.zs[i];
        const bx = this.xs[i + 1], bz = this.zs[i + 1];
        const dx = bx - ax, dz = bz - az;
        const l2 = dx * dx + dz * dz;
        const t = l2 > 1e-8 ? clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1) : 0;
        const cx = ax + dx * t;
        const cz = az + dz * t;
        const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
        if (d2 < bestD2) {
          bestD2 = d2;
          const segLen = Math.sqrt(l2);
          bestAlong = this.cum[i] + segLen * t;
          bestSeg = i;
          bestTx = segLen > 1e-6 ? dx / segLen : 0;
          bestTz = segLen > 1e-6 ? dz / segLen : 1;
        }
      }
    };

    scan(startIdx, endIdx);
    // If far from local window (e.g., teleported via map "Go here"), fall back to full scan
    if (!fullScan && bestD2 > 80 * 80) {
      scan(0, n - 2);
    }
    return { alongM: bestAlong, distM: Math.sqrt(bestD2), seg: bestSeg, tx: bestTx, tz: bestTz };
  }

  /**
   * Update navigation state from vehicle pose.
   * @param headingRad car heading around +Y (0 = +Z North, +pi/2 = +X West)
   */
  update(x: number, z: number, headingRad: number, speedMps: number, dt: number): RallyNavState {
    const proj = this.projectPoint(x, z, false);
    this.lastSeg = proj.seg;
    const progressM = proj.alongM;
    const offRouteM = proj.distM;
    const offRoute = offRouteM > OFF_ROUTE_M;

    if (!this.started && (speedMps > 1.5 || progressM > 5)) {
      this.started = true;
    }
    if (progressM > this.maxProgressM) this.maxProgressM = progressM;

    let justFinished = false;
    if (this.started && !this.finished && this.totalM > 100 && progressM >= this.totalM - FINISH_MARGIN_M) {
      this.finished = true;
      justFinished = true;
    }
    if (this.started && !this.finished && dt > 0 && dt < 0.5) {
      this.elapsedS += dt;
    }

    // Car forward vector from Y-heading (matches Vehicle orientation: forward = (sin h, cos h))
    const fwdX = Math.sin(headingRad);
    const fwdZ = Math.cos(headingRad);
    const alignDot = fwdX * proj.tx + fwdZ * proj.tz;
    if (speedMps > 2.0 && alignDot < -0.45 && !this.finished) {
      this.wrongWayTimer += dt;
    } else {
      this.wrongWayTimer = Math.max(0, this.wrongWayTimer - dt * 2);
    }
    const wrongWay = this.wrongWayTimer > 0.4;

    // Relative angle to return point on the stage (~60 m ahead of closest projection)
    const ret = this.sampleAt(progressM + RETURN_LOOKAHEAD_M);
    const toX = ret.x - x;
    const toZ = ret.z - z;
    // Signed angle from car forward (fwdX, fwdZ) to (toX, toZ):
    // In +X=West, +Z=North: localLeft = (fwdZ, -fwdX). Positive returnAngleRad = turn LEFT, negative = turn RIGHT.
    const localFwd = toX * fwdX + toZ * fwdZ;
    const localLeft = toX * fwdZ - toZ * fwdX;
    const returnAngleRad = Math.atan2(localLeft, localFwd);

    // Next waypoint for minimap (~110 m ahead along stage)
    const wp = this.sampleAt(progressM + WAYPOINT_LOOKAHEAD_M);

    // Find next upcoming pace-note ahead of progressM (allow 10 m past apex before advancing)
    let nextIdx = this.notes.length - 1;
    for (let i = 0; i < this.notes.length; i++) {
      if (this.notes[i].atM >= progressM + 10) {
        nextIdx = i;
        break;
      }
    }
    const note = this.notes[nextIdx];
    const thenRaw = nextIdx + 1 < this.notes.length ? this.notes[nextIdx + 1] : null;
    const distToNext = note ? Math.max(0, note.atM - progressM) : 0;

    const st = this.state;
    st.progressM = progressM;
    st.remainingM = Math.max(0, this.totalM - progressM);
    st.pct = this.totalM > 0 ? clamp((progressM / this.totalM) * 100, 0, 100) : 0;
    st.offRouteM = offRouteM;
    st.offRoute = offRoute;
    st.returnAngleRad = returnAngleRad;
    st.wrongWay = wrongWay;
    st.started = this.started;
    st.finished = this.finished;
    st.justFinished = justFinished;
    st.elapsedS = this.elapsedS;
    st.nextWaypoint.x = wp.x;
    st.nextWaypoint.z = wp.z;

    if (note && distToNext <= 380) {
      st.nextNote.distM = distToNext;
      st.nextNote.kind = note.kind;
      st.nextNote.severity = note.severity;
      st.nextNote.label = note.label;
    } else {
      st.nextNote.distM = distToNext;
      st.nextNote.kind = 'straight';
      st.nextNote.severity = 6;
      st.nextNote.label = 'À fond';
    }

    if (thenRaw && thenRaw.atM - progressM <= 550) {
      if (!st.thenNote) {
        st.thenNote = { distM: 0, kind: thenRaw.kind, severity: thenRaw.severity, label: thenRaw.label };
      }
      st.thenNote.distM = Math.max(0, thenRaw.atM - (note?.atM ?? progressM));
      st.thenNote.kind = thenRaw.kind;
      st.thenNote.severity = thenRaw.severity;
      st.thenNote.label = thenRaw.label;
    } else {
      st.thenNote = null;
    }

    return st;
  }
}

// ---------------------------------------------------------------------------
// Live WRC Co-Driver Pace-Note & Stage Chrono HUD Widget
// ---------------------------------------------------------------------------

function arrowSvg(kind: PaceKind): string {
  switch (kind) {
    case 'hairpin-left':
      return '<svg viewBox="0 0 36 36"><path d="M25 30V14a7 7 0 0 0-14 0v9"/><path d="M6 18l5 6 5-6"/></svg>';
    case 'hairpin-right':
      return '<svg viewBox="0 0 36 36"><path d="M11 30V14a7 7 0 0 1 14 0v9"/><path d="M20 18l5 6 5-6"/></svg>';
    case 'left':
      return '<svg viewBox="0 0 36 36"><path d="M24 30V17a5 5 0 0 0-5-5H9"/><path d="M15 6l-6 6 6 6"/></svg>';
    case 'right':
      return '<svg viewBox="0 0 36 36"><path d="M12 30V17a5 5 0 0 1 5-5h10"/><path d="M21 6l6 6-6 6"/></svg>';
    case 'jump':
      return '<svg viewBox="0 0 36 36"><path d="M4 26c6 0 10-12 14-12s8 12 14 12"/><path d="M18 5v6m-4-3 4-3 4 3"/></svg>';
    case 'finish':
      return '<svg viewBox="0 0 36 36"><path d="M9 30V7h18v12H9"/><path d="M15 7v12M21 7v12M9 13h18"/></svg>';
    default:
      return '<svg viewBox="0 0 36 36"><path d="M18 30V8"/><path d="M11 15l7-7 7 7"/></svg>';
  }
}

const RETURN_ARROW_SVG = '<svg viewBox="0 0 36 36"><path d="M18 30V8"/><path d="M10 16l8-8 8 8"/></svg>';

function roundDist(m: number): string {
  if (m < 25) return 'ICI';
  if (m < 100) return `${Math.round(m / 10) * 10} m`;
  return `${Math.round(m / 20) * 20} m`;
}

export class RallyHud {
  readonly nav: RallyNavigator;
  private readonly el: HTMLElement;
  private readonly elIcon: HTMLElement;
  private readonly elCall: HTMLElement;
  private readonly elDist: HTMLElement;
  private readonly elThen: HTMLElement;
  private readonly elBar: HTMLElement;
  private readonly elKm: HTMLElement;
  private readonly elTime: HTMLElement;

  private lastMode = '';
  private lastIconKey = '';
  private lastCall = '';
  private lastDist = '';
  private lastThen = '';
  private lastKm = '';
  private lastTime = '';
  private lastPct = -1;
  private lastRot = NaN;

  constructor(root: HTMLElement, route: ChartRoute, private readonly onToast: (msg: string, seconds?: number) => void) {
    this.nav = new RallyNavigator(route);
    const totalKm = (this.nav.totalM / 1000).toFixed(1);
    const el = document.createElement('div');
    el.id = 'rally-hud';
    el.className = 'glass';
    el.setAttribute('aria-live', 'polite');
    el.innerHTML = `
      <div class="rally-main">
        <div class="rally-icon" aria-hidden="true">${arrowSvg('straight')}</div>
        <div class="rally-note">
          <div class="rally-top">
            <b class="rally-call">SS Fafe</b>
            <span class="rally-dist"></span>
          </div>
          <div class="rally-then">Spéciale complète · ${totalKm} km</div>
        </div>
      </div>
      <div class="rally-prog">
        <div class="rally-track"><i></i></div>
        <div class="rally-meta">
          <span class="rally-km">0.0 / ${totalKm} km</span>
          <span class="rally-time">00:00.0</span>
        </div>
      </div>
    `;
    root.appendChild(el);
    this.el = el;
    this.elIcon = el.querySelector('.rally-icon')!;
    this.elCall = el.querySelector('.rally-call')!;
    this.elDist = el.querySelector('.rally-dist')!;
    this.elThen = el.querySelector('.rally-then')!;
    this.elBar = el.querySelector('.rally-track i')!;
    this.elKm = el.querySelector('.rally-km')!;
    this.elTime = el.querySelector('.rally-time')!;
  }

  get waypoint(): { x: number; z: number } {
    return this.nav.state.nextWaypoint;
  }

  remove(): void {
    this.el.remove();
  }

  reset(): void {
    this.nav.reset();
    this.lastMode = '';
    this.lastIconKey = '';
    this.lastCall = '';
    this.lastDist = '';
    this.lastThen = '';
    this.lastKm = '';
    this.lastTime = '';
    this.lastPct = -1;
    this.lastRot = NaN;
  }

  update(car: Vehicle, dt: number): void {
    const q = car.orientation;
    const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    const st = this.nav.update(car.position.x, car.position.z, heading, car.speed, dt);

    if (st.justFinished) {
      this.onToast(`Spéciale terminée en ${formatStageTime(st.elapsedS)} !`, 4.5);
    }

    let mode: string;
    let iconKey: string;
    let call: string;
    let dist: string;
    let thenText: string;
    let rotDeg = 0;

    if (st.finished) {
      mode = 'finish';
      iconKey = 'finish';
      call = 'ARRIVÉE · FAFE';
      dist = formatStageTime(st.elapsedS);
      thenText = 'Spéciale complète terminée · R pour recommencer';
    } else if (st.wrongWay) {
      mode = 'danger';
      iconKey = 'return';
      call = 'SENS INVERSE !';
      dist = 'DEMI-TOUR';
      thenText = 'Suivez la flèche vers la spéciale';
      // CSS rotate is clockwise, returnAngleRad is +left => negate for CSS
      rotDeg = Math.round((-st.returnAngleRad * 180) / Math.PI);
    } else if (st.offRoute) {
      mode = 'warn';
      iconKey = 'return';
      call = 'REJOINDRE LA PISTE';
      dist = `${Math.round(st.offRouteM)} m`;
      thenText = `Cap vers la piste · ${st.nextNote.label}`;
      rotDeg = Math.round((-st.returnAngleRad * 180) / Math.PI);
    } else {
      const n = st.nextNote;
      mode = n.kind === 'finish' ? 'finish' : n.severity <= 2 ? 'hot' : n.severity <= 4 ? 'turn' : 'fast';
      iconKey = n.kind;
      call = n.label;
      dist = roundDist(n.distM);
      thenText = st.thenNote ? `puis ${st.thenNote.label} (${roundDist(st.thenNote.distM)})` : 'SS Fafe · Suivez la trace orange';
    }

    if (mode !== this.lastMode) {
      this.lastMode = mode;
      this.el.dataset.mode = mode;
    }
    if (iconKey !== this.lastIconKey) {
      this.lastIconKey = iconKey;
      this.elIcon.innerHTML = iconKey === 'return' ? RETURN_ARROW_SVG : arrowSvg(iconKey as PaceKind);
    }
    if (rotDeg !== this.lastRot) {
      this.lastRot = rotDeg;
      this.elIcon.style.transform = rotDeg ? `rotate(${rotDeg}deg)` : '';
    }
    if (call !== this.lastCall) {
      this.lastCall = call;
      this.elCall.textContent = call;
    }
    if (dist !== this.lastDist) {
      this.lastDist = dist;
      this.elDist.textContent = dist;
    }
    if (thenText !== this.lastThen) {
      this.lastThen = thenText;
      this.elThen.textContent = thenText;
    }

    const pct = Math.round(st.pct * 2) / 2;
    if (pct !== this.lastPct) {
      this.lastPct = pct;
      this.elBar.style.transform = `scaleX(${(pct / 100).toFixed(4)})`;
    }
    const kmStr = `${(st.progressM / 1000).toFixed(2)} / ${(st.totalM / 1000).toFixed(1)} km`;
    if (kmStr !== this.lastKm) {
      this.lastKm = kmStr;
      this.elKm.textContent = kmStr;
    }
    const timeStr = formatStageTime(st.elapsedS);
    if (timeStr !== this.lastTime) {
      this.lastTime = timeStr;
      this.elTime.textContent = timeStr;
    }
  }
}
