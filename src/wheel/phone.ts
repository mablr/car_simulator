import { clamp } from '../physics/util';
import { wheelAngle } from '../ui/touch';
import { WheelController, type WheelPhoneStatus, type WheelTelemetry } from './link';
import './phone.css';
import { said, t } from '../ui/i18n';

const DEADZONE_DEG = 1.2;
const LOCK_OPTIONS = [30, 45, 65] as const;
const FLIP_STORE = 'car-simulator-wheel-flip';

export type LandscapeRot = 0 | 90 | -90;

export interface BoxRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Effective screen orientation angle (degrees) for gravity-based wheel steering.
 * When a portrait-locked phone is CSS-rotated ±90° to stay horizontal, use that
 * physical landscape angle instead of the portrait-locked OS angle (0°).
 */
export function effectiveScreenAngle(nativeAngle: number, cssRot: LandscapeRot): number {
  return cssRot !== 0 ? cssRot : nativeAngle;
}

/** Map a viewport pointer coordinate onto a pedal's visual bottom (0.2) .. top (1.0) axis. */
export function pedalLevelFromPoint(rect: BoxRect, clientX: number, clientY: number, cssRot: LandscapeRot): number {
  let rel: number;
  if (cssRot === 90) {
    if (rect.width <= 0) return 1;
    rel = (clientX - rect.left) / rect.width;
  } else if (cssRot === -90) {
    if (rect.width <= 0) return 1;
    rel = (rect.right - clientX) / rect.width;
  } else {
    if (rect.height <= 0) return 1;
    rel = (rect.bottom - clientY) / rect.height;
  }
  return clamp(0.2 + rel * 0.9, 0.15, 1);
}

/** Map a viewport pointer coordinate onto the fallback steering slider's visual left (-1) .. right (+1) axis. */
export function sliderNormFromPoint(rect: BoxRect, clientX: number, clientY: number, cssRot: LandscapeRot): number {
  let frac: number;
  if (cssRot === 90) {
    if (rect.height <= 0) return 0;
    frac = (clientY - rect.top) / rect.height;
  } else if (cssRot === -90) {
    if (rect.height <= 0) return 0;
    frac = (rect.bottom - clientY) / rect.height;
  } else {
    if (rect.width <= 0) return 0;
    frac = (clientX - rect.left) / rect.width;
  }
  return clamp(frac * 2 - 1, -1, 1);
}

/**
 * Map a raw phone steering angle (degrees, clockwise positive from `wheelAngle`)
 * to normalized car steering (-1 right .. +1 left) with center deadzone & gentle curve.
 */
export function shapeWheelSteer(rawDeg: number, zeroDeg: number, lockDeg: number): number {
  const delta = rawDeg - zeroDeg;
  const abs = Math.abs(delta);
  if (abs <= DEADZONE_DEG) return 0;
  const span = Math.max(1, lockDeg - DEADZONE_DEG);
  const norm = clamp((abs - DEADZONE_DEG) / span, 0, 1);
  return -Math.sign(delta) * norm ** 1.15;
}

function smoothingFactor(dt: number, cutoffHz: number): number {
  const r = 2 * Math.PI * cutoffHz * dt;
  return r / (r + 1);
}

/**
 * 1 Euro Filter (Casiez et al., CHI 2012): adaptive low-pass filter that suppresses
 * hand tremor & IMU jitter during steady or fine steering while opening cutoff
 * frequency on rapid turns for minimal latency.
 */
export class OneEuroFilter {
  private x: number | null = null;
  private dx = 0;

  constructor(
    private readonly minCutoff = 2.4,
    private readonly beta = 4.0,
    private readonly dCutoff = 1.0,
  ) {}

  reset(value?: number): void {
    this.x = value ?? null;
    this.dx = 0;
  }

  filter(raw: number, dtSec: number): number {
    if (this.x === null || !(dtSec > 0)) {
      this.x = raw;
      this.dx = 0;
      return raw;
    }
    const dt = clamp(dtSec, 1 / 240, 0.1);
    const alphaD = smoothingFactor(dt, this.dCutoff);
    const dRaw = (raw - this.x) / dt;
    this.dx += (dRaw - this.dx) * alphaD;
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    const alpha = smoothingFactor(dt, cutoff);
    this.x += (raw - this.x) * alpha;
    return this.x;
  }
}

const WHEEL_SVG = `
  <svg id="pw-wheel-svg" viewBox="0 0 200 200" aria-hidden="true">
    <defs>
      <linearGradient id="pw-rim" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#3a424d"/>
        <stop offset="50%" stop-color="#1b2027"/>
        <stop offset="100%" stop-color="#0e1116"/>
      </linearGradient>
      <linearGradient id="pw-spoke" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#5d6673"/>
        <stop offset="100%" stop-color="#222830"/>
      </linearGradient>
    </defs>
    <!-- 3 metallic rally spokes -->
    <path fill="url(#pw-spoke)" d="M22 92h54v16H22zM124 92h54v16h-54zM90 120h20v58H90z"/>
    <!-- Outer suede rim -->
    <circle cx="100" cy="100" r="84" fill="none" stroke="url(#pw-rim)" stroke-width="20"/>
    <circle cx="100" cy="100" r="84" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="1.5"/>
    <!-- Iconic yellow 12-o'clock rally center stripe -->
    <rect x="94" y="6" width="12" height="20" rx="3" fill="#f5c352"/>
    <!-- Center hub -->
    <circle cx="100" cy="100" r="36" fill="#12161c" stroke="rgba(255,255,255,0.16)" stroke-width="2"/>
  </svg>`;

const GATE_ICON_SVG = `
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="32" r="24" fill="none" stroke="#f4f5f6" stroke-width="6"/>
    <rect x="29" y="5" width="6" height="6" rx="1.5" fill="#f5c352"/>
    <path d="M11 32h14M39 32h14M32 39v14" stroke="#9aa5b4" stroke-width="5" stroke-linecap="round"/>
    <circle cx="32" cy="32" r="7" fill="#ff6a3d"/>
  </svg>`;

/** Launch the lightweight standalone iPhone steering wheel controller. */
export function runPhoneWheel(room: string, brokerIdx?: number): void {
  document.title = `Car Simulator — ${t('Wheel')}`;
  document.body.classList.add('phone-wheel');
  document.getElementById('loading')?.remove();

  const root = document.createElement('div');
  root.id = 'pw-root';
  root.innerHTML = `
    <div id="pw-gate">
      <div class="pw-card">
        ${GATE_ICON_SVG}
        <h1>${t('iPhone Steering Wheel')}</h1>
        <p>${t('Hold your phone sideways like a steering wheel. Tip: keep iPhone Portrait Lock ON so the screen never flips while steering.')}</p>
        <button type="button" id="pw-start">${t('Tap to start steering')}</button>
      </div>
    </div>

    <div id="pw-leds" aria-hidden="true">
      ${Array.from({ length: 12 }, (_, i) => {
        const cls = i < 5 ? 'g' : i < 9 ? 'y' : 'r';
        return `<i class="${cls}"></i>`;
      }).join('')}
    </div>

    <div id="pw-cockpit">
      <div class="pw-side" id="pw-left">
        <div class="pw-top-row">
          <button type="button" class="pw-btn pw-paddle" id="pw-down" aria-label="${t('Shift down')}">−</button>
          <button type="button" class="pw-btn" id="pw-hb" aria-label="${t('Handbrake')}">HB</button>
        </div>
        <div class="pw-pedal" id="pw-brake" role="slider" aria-label="Brake" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div class="pw-fill"></div>
          <span class="pw-pct" id="pw-brake-pct">0%</span>
          <div class="pw-treads"><i></i><i></i><i></i><i></i></div>
          <span class="pw-label">${t('BRAKE')}</span>
        </div>
      </div>

      <div id="pw-center">
        <div class="pw-header">
          <span id="pw-status" data-state="waiting">${t('Connecting…')}</span>
          <span id="pw-car"></span>
          <button type="button" class="pw-flip" id="pw-flip-btn" aria-label="Flip 180°" title="Flip 180°">↻</button>
        </div>

        <div class="pw-stage">
          ${WHEEL_SVG}
          <div class="pw-readout">
            <div class="pw-gear-row"><b id="pw-gear">1</b><span id="pw-mode">${t('AUTO')}</span></div>
            <div class="pw-speed-row"><b id="pw-speed">0</b><small>km/h</small></div>
          </div>
        </div>

        <div id="pw-bar" aria-hidden="true"><i></i></div>

        <div id="pw-slider-wrap" hidden>
          <div id="pw-slider-label">${t('Drag to steer (tilt sensor unavailable)')}</div>
          <div id="pw-slider" role="slider" aria-label="${t('Steering slider')}" aria-valuemin="-100" aria-valuemax="100" aria-valuenow="0"><i></i></div>
        </div>

        <div class="pw-pills">
          <button type="button" class="pw-pill" id="pw-center-btn">${t('Center')}</button>
          <button type="button" class="pw-pill" id="pw-lock-btn">45°</button>
          <button type="button" class="pw-pill" id="pw-cam-btn">${t('Cam')}</button>
          <button type="button" class="pw-pill" id="pw-reset-btn">${t('Reset')}</button>
        </div>
      </div>

      <div class="pw-side" id="pw-right">
        <div class="pw-top-row">
          <button type="button" class="pw-btn pw-paddle" id="pw-up" aria-label="${t('Shift up')}">+</button>
        </div>
        <div class="pw-pedal" id="pw-gas" role="slider" aria-label="Gas" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div class="pw-fill"></div>
          <span class="pw-pct" id="pw-gas-pct">0%</span>
          <div class="pw-treads"><i></i><i></i><i></i><i></i></div>
          <span class="pw-label">${t('GAS')}</span>
        </div>
      </div>
    </div>`;

  document.body.append(root);

  const $ = <T extends Element>(id: string) => document.getElementById(id) as unknown as T;
  const elGate = $<HTMLElement>('pw-gate');
  const elStart = $<HTMLButtonElement>('pw-start');
  const elStatus = $<HTMLElement>('pw-status');
  const elCar = $<HTMLElement>('pw-car');
  const elGear = $<HTMLElement>('pw-gear');
  const elMode = $<HTMLElement>('pw-mode');
  const elSpeed = $<HTMLElement>('pw-speed');
  const elWheelSvg = $<SVGSVGElement>('pw-wheel-svg');
  const elBarNeedle = $<HTMLElement>('pw-bar').querySelector<HTMLElement>('i')!;
  const elLedsWrap = $<HTMLElement>('pw-leds');
  const elLeds = [...elLedsWrap.querySelectorAll<HTMLElement>('i')];
  const elGas = $<HTMLElement>('pw-gas');
  const elGasPct = $<HTMLElement>('pw-gas-pct');
  const elBrake = $<HTMLElement>('pw-brake');
  const elBrakePct = $<HTMLElement>('pw-brake-pct');
  const elHb = $<HTMLButtonElement>('pw-hb');
  const elUp = $<HTMLButtonElement>('pw-up');
  const elDown = $<HTMLButtonElement>('pw-down');
  const elCenterBtn = $<HTMLButtonElement>('pw-center-btn');
  const elLockBtn = $<HTMLButtonElement>('pw-lock-btn');
  const elCamBtn = $<HTMLButtonElement>('pw-cam-btn');
  const elResetBtn = $<HTMLButtonElement>('pw-reset-btn');
  const elSliderWrap = $<HTMLElement>('pw-slider-wrap');
  const elSlider = $<HTMLElement>('pw-slider');
  const elSliderKnob = elSlider.querySelector<HTMLElement>('i')!;
  const elFlipBtn = $<HTMLButtonElement>('pw-flip-btn');

  // Always-horizontal layout: when viewport is portrait (e.g. iOS Portrait Lock ON),
  // CSS-rotate #pw-root ±90° and align both gravity steering and touch hit-testing.
  let cssRot: LandscapeRot = 0;
  let flipped = false;
  try {
    flipped = localStorage.getItem(FLIP_STORE) === '1';
  } catch { /* private window */ }

  const syncOrientation = () => {
    const vw = window.visualViewport?.width ?? window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    if (vh > vw) {
      cssRot = flipped ? -90 : 90;
      document.body.classList.add('force-landscape');
      document.body.classList.toggle('flip-landscape', flipped);
      root.style.width = `${Math.round(vh)}px`;
      root.style.height = `${Math.round(vw)}px`;
    } else {
      cssRot = 0;
      document.body.classList.remove('force-landscape', 'flip-landscape');
      root.style.width = '';
      root.style.height = '';
    }
  };
  syncOrientation();
  addEventListener('resize', syncOrientation);
  addEventListener('orientationchange', syncOrientation);
  window.visualViewport?.addEventListener('resize', syncOrientation);

  // Control state
  let lockIdx = 1; // 45 deg default
  let zeroDeg = 0;
  let lastRawDeg = 0;
  let smoothTiltSteer = 0;
  const steerFilter = new OneEuroFilter(4.2, 12.0, 1.0);
  let lastGyroAt = 0;
  let sliderSteer = 0;
  let gyroSeen = false;
  let gasVal = 0;
  let brakeVal = 0;
  let hbHeld = false;
  let controller: WheelController | null = null;
  let wakeLock: { release(): Promise<void> } | null = null;
  let visualRaf = 0;

  const currentSteer = () => (gyroSeen ? smoothTiltSteer : sliderSteer);

  const flushVisuals = () => {
    visualRaf = 0;
    const steer = currentSteer();
    // Visual wheel rotation: left (+1) rotates counter-clockwise (-deg)
    elWheelSvg.style.transform = `rotate(${(-steer * 105).toFixed(1)}deg)`;
    elBarNeedle.style.transform = `translateX(${(-steer * 96).toFixed(1)}px)`;

    elGas.style.setProperty('--lvl', gasVal.toFixed(3));
    elGas.classList.toggle('on', gasVal > 0.02);
    elGasPct.textContent = `${Math.round(gasVal * 100)}%`;

    elBrake.style.setProperty('--lvl', brakeVal.toFixed(3));
    elBrake.classList.toggle('on', brakeVal > 0.02);
    elBrakePct.textContent = `${Math.round(brakeVal * 100)}%`;

    elHb.classList.toggle('on', hbHeld);
  };

  const syncVisualsAndSend = () => {
    const steer = currentSteer();
    controller?.setControls(steer, gasVal, brakeVal, hbHeld);
    if (!visualRaf) {
      visualRaf = requestAnimationFrame(flushVisuals);
    }
  };

  // Window-tracked multi-touch pedals & controls (avoids iOS Safari setPointerCapture bugs)
  const preventTouch = (el: Element) => {
    el.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    el.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
  };
  for (const el of [elGas, elBrake, elHb, elUp, elDown, elSlider]) preventTouch(el);

  let gasPointer: number | null = null;
  let brakePointer: number | null = null;
  let hbPointer: number | null = null;
  let sliderPointer: number | null = null;

  const readPedalLevel = (el: HTMLElement, clientX: number, clientY: number) =>
    pedalLevelFromPoint(el.getBoundingClientRect(), clientX, clientY, cssRot);

  const updateSlider = (clientX: number, clientY: number) => {
    const rect = elSlider.getBoundingClientRect();
    const norm = sliderNormFromPoint(rect, clientX, clientY, cssRot);
    // Left on screen (norm < 0) => positive steer (+1)
    sliderSteer = -norm;
    const axisLen = cssRot === 0 ? rect.width : rect.height;
    const travel = Math.max(10, axisLen / 2 - 24);
    elSliderKnob.style.transform = `translateX(${(norm * travel).toFixed(1)}px)`;
    syncVisualsAndSend();
  };

  elGas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    gasPointer = e.pointerId;
    gasVal = readPedalLevel(elGas, e.clientX, e.clientY);
    syncVisualsAndSend();
  });
  elBrake.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    brakePointer = e.pointerId;
    brakeVal = readPedalLevel(elBrake, e.clientX, e.clientY);
    syncVisualsAndSend();
  });
  elHb.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    hbPointer = e.pointerId;
    hbHeld = true;
    syncVisualsAndSend();
  });
  elSlider.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sliderPointer = e.pointerId;
    updateSlider(e.clientX, e.clientY);
  });

  addEventListener('pointermove', (e) => {
    if (e.pointerId === gasPointer) {
      gasVal = readPedalLevel(elGas, e.clientX, e.clientY);
      syncVisualsAndSend();
    } else if (e.pointerId === brakePointer) {
      brakeVal = readPedalLevel(elBrake, e.clientX, e.clientY);
      syncVisualsAndSend();
    } else if (e.pointerId === sliderPointer) {
      updateSlider(e.clientX, e.clientY);
    }
  });

  const endPointer = (e: PointerEvent) => {
    let changed = false;
    if (e.pointerId === gasPointer) { gasPointer = null; gasVal = 0; changed = true; }
    if (e.pointerId === brakePointer) { brakePointer = null; brakeVal = 0; changed = true; }
    if (e.pointerId === hbPointer) { hbPointer = null; hbHeld = false; changed = true; }
    if (e.pointerId === sliderPointer) {
      sliderPointer = null;
      sliderSteer = 0;
      elSliderKnob.style.transform = 'translateX(0px)';
      changed = true;
    }
    if (changed) syncVisualsAndSend();
  };
  addEventListener('pointerup', endPointer);
  addEventListener('pointercancel', endPointer);

  const releaseAll = () => {
    gasPointer = brakePointer = hbPointer = sliderPointer = null;
    gasVal = 0;
    brakeVal = 0;
    hbHeld = false;
    sliderSteer = 0;
    elSliderKnob.style.transform = 'translateX(0px)';
    syncVisualsAndSend();
  };
  addEventListener('blur', releaseAll);

  // Action paddles & pills
  elUp.addEventListener('pointerdown', (e) => { e.preventDefault(); controller?.shiftUp(); });
  elDown.addEventListener('pointerdown', (e) => { e.preventDefault(); controller?.shiftDown(); });
  elCamBtn.addEventListener('click', () => controller?.cycleCamera());
  elResetBtn.addEventListener('click', () => controller?.restart());
  elCenterBtn.addEventListener('click', () => {
    zeroDeg = lastRawDeg;
    smoothTiltSteer = 0;
    steerFilter.reset(0);
    lastGyroAt = 0;
    syncVisualsAndSend();
  });
  elLockBtn.addEventListener('click', () => {
    lockIdx = (lockIdx + 1) % LOCK_OPTIONS.length;
    elLockBtn.textContent = `${LOCK_OPTIONS[lockIdx]}°`;
  });
  elFlipBtn.addEventListener('click', () => {
    flipped = !flipped;
    try {
      localStorage.setItem(FLIP_STORE, flipped ? '1' : '0');
    } catch { /* private window */ }
    zeroDeg = 0;
    smoothTiltSteer = 0;
    steerFilter.reset(0);
    lastGyroAt = 0;
    syncOrientation();
    syncVisualsAndSend();
  });

  // Telemetry rendering
  const renderTelemetry = (now: WheelTelemetry) => {
    elSpeed.textContent = String(Math.max(0, Math.round(now.speed)));
    elGear.textContent = now.gear || '1';
    elMode.textContent = t(now.auto ? 'AUTO' : 'MANUAL');
    if (now.car) elCar.textContent = now.car;

    const minRpm = now.redline * 0.35;
    const span = Math.max(1000, now.limiter - minRpm);
    const frac = clamp((now.rpm - minRpm) / span, 0, 1);
    const lit = Math.round(frac * elLeds.length);
    for (let i = 0; i < elLeds.length; i++) {
      elLeds[i].classList.toggle('on', i < lit);
    }
    elLedsWrap.classList.toggle('flash', now.rpm >= now.redline * 0.98);
  };

  const renderStatus = (s: WheelPhoneStatus) => {
    switch (s.state) {
      case 'connecting':
        elStatus.dataset.state = 'waiting';
        elStatus.textContent = t('Connecting…');
        break;
      case 'waiting':
        elStatus.dataset.state = 'waiting';
        elStatus.textContent = said(s.reason || 'Pairing with desktop…');
        break;
      case 'connected': {
        elStatus.dataset.state = s.mode;
        const label = t(s.mode === 'direct' ? 'Direct' : 'Relay');
        elStatus.textContent = s.rttMs > 0 ? `${label} · ${s.rttMs} ms` : label;
        break;
      }
      case 'disconnected':
        elStatus.dataset.state = 'disconnected';
        elStatus.textContent = t('{why} — tap to retry', { why: said(s.reason || 'Disconnected') });
        break;
    }
  };

  const startLink = () => {
    controller?.close();
    controller = new WheelController(room, brokerIdx, {
      onStatus: renderStatus,
      onTelemetry: renderTelemetry,
    });
    syncVisualsAndSend();
    void controller.start();
  };

  elStatus.addEventListener('click', () => {
    if (elStatus.dataset.state === 'disconnected') startLink();
  });

  // Wake Lock helper
  const requestWakeLock = async () => {
    try {
      const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
      if (wl) wakeLock = await wl.request('screen');
    } catch {
      /* Not supported or denied */
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releaseAll();
    else if (controller) void requestWakeLock();
  });

  // Single-tap start gate: requests iOS motion permission + wake lock + starts link
  elStart.addEventListener('click', async () => {
    elStart.disabled = true;
    elStart.textContent = t('Starting…');

    const events = globalThis.DeviceOrientationEvent as
      | (typeof DeviceOrientationEvent & { requestPermission?(): Promise<string> })
      | undefined;
    let tiltAllowed = true;
    if (events?.requestPermission) {
      try {
        tiltAllowed = (await events.requestPermission()) === 'granted';
      } catch {
        tiltAllowed = false;
      }
    }

    void requestWakeLock();
    elGate.hidden = true;

    if (tiltAllowed) {
      let firstSample = true;
      addEventListener('deviceorientation', (e) => {
        if (e.beta === null || e.gamma === null) return;
        const nativeAngle = (window.orientation as number | undefined) ?? screen.orientation?.angle ?? 0;
        const screenAngle = effectiveScreenAngle(nativeAngle, cssRot);
        const raw = wheelAngle(e.beta, e.gamma, screenAngle);
        if (!Number.isFinite(raw)) return;
        lastRawDeg = raw;
        if (firstSample) {
          firstSample = false;
          gyroSeen = true;
          elSliderWrap.hidden = true;
        }
        const now = performance.now();
        const dtSec = lastGyroAt > 0 ? (now - lastGyroAt) * 0.001 : 1 / 60;
        lastGyroAt = now;
        const target = shapeWheelSteer(raw, zeroDeg, LOCK_OPTIONS[lockIdx]);
        smoothTiltSteer = steerFilter.filter(target, dtSec);
        if (target === 0 && Math.abs(smoothTiltSteer) < 0.0015) {
          smoothTiltSteer = 0;
          steerFilter.reset(0);
        }
        syncVisualsAndSend();
      });
    }

    // Automatically reveal touch slider fallback if no gyroscope events arrive within 1.5 s
    setTimeout(() => {
      if (!gyroSeen) elSliderWrap.hidden = false;
    }, tiltAllowed ? 1500 : 0);

    startLink();
  });

  addEventListener('beforeunload', () => {
    controller?.close();
    void wakeLock?.release().catch(() => {});
  });
  addEventListener('contextmenu', (e) => e.preventDefault());
}
