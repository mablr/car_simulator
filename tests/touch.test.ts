import { afterEach, describe, expect, it, vi } from 'vitest';
import { CarAudio } from '../src/audio/carAudio';
import { Driver } from '../src/input';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import {
  HINTS,
  OneEuroFilter,
  STEERING,
  slideSteer,
  tiltSteer,
  Touch,
  touchPedalLevel,
  wheelAngle,
} from '../src/ui/touch';

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type Listener = (e: Record<string, unknown>) => void;

class MockElement {
  id = '';
  dataset: Record<string, string> = {};
  children: MockElement[] = [];
  parent: MockElement | null = null;
  attributes: Record<string, string> = {};
  rect: Rect = { left: 0, top: 0, width: 0, height: 0 };
  readonly classes = new Set<string>();
  readonly styleValues = new Map<string, string>();
  readonly styleWrites: Array<[string, string]> = [];
  readonly listeners = new Map<string, Array<{ fn: Listener; options?: AddEventListenerOptions | boolean }>>();
  private _innerHTML = '';

  readonly classList = {
    toggle: (cls: string, force?: boolean) => {
      const next = force === undefined ? !this.classes.has(cls) : force;
      if (next) this.classes.add(cls);
      else this.classes.delete(cls);
      return next;
    },
    contains: (cls: string) => this.classes.has(cls),
  };

  readonly style = {
    setProperty: (k: string, v: string) => {
      this.styleValues.set(k, v);
      this.styleWrites.push([k, v]);
    },
    getPropertyValue: (k: string) => this.styleValues.get(k) ?? '',
  };

  constructor(readonly tag: string) {}

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(html: string) {
    this._innerHTML = html;
    this.children = [];
    // Minimal parser sufficient for Touch's static markup structure
    const stack: MockElement[] = [this];
    const tokenRe = /<\/([a-zA-Z0-9-]+)>|<([a-zA-Z0-9-]+)([^>]*)>/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(html))) {
      if (match[1]) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const tag = match[2].toLowerCase();
      const attrStr = match[3];
      const selfClosing = attrStr.trimEnd().endsWith('/');
      const el = new MockElement(tag);
      const attrRe = /([a-zA-Z0-9-]+)="([^"]*)"/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrStr))) {
        const [, k, v] = am;
        el.attributes[k] = v;
        if (k === 'id') el.id = v;
        else if (k === 'class') {
          for (const c of v.split(/\s+/)) if (c) el.classes.add(c);
        } else if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
          el.dataset[camel] = v;
        }
      }
      const parent = stack[stack.length - 1];
      el.parent = parent;
      parent.children.push(el);
      if (!selfClosing) stack.push(el);
    }
  }

  before(_node: MockElement) {
    // No-op insertion hook for #hud
  }

  getBoundingClientRect(): Rect {
    return this.rect;
  }

  addEventListener(type: string, fn: Listener, options?: AddEventListenerOptions | boolean) {
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, options });
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const { fn } of this.listeners.get(type) ?? []) fn(event);
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    const walk = (node: MockElement) => {
      for (const child of node.children) {
        if (selector === '[id]' && child.id) out.push(child);
        else if (selector === '.t-fill' && child.classes.has('t-fill')) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  findById(id: string): MockElement | undefined {
    if (this.id === id) return this;
    for (const c of this.children) {
      const hit = c.findById(id);
      if (hit) return hit;
    }
    return undefined;
  }

  findByAttr(attr: string, value?: string): MockElement | undefined {
    if (attr in this.attributes && (value === undefined || this.attributes[attr] === value)) return this;
    for (const c of this.children) {
      const hit = c.findByAttr(attr, value);
      if (hit) return hit;
    }
    return undefined;
  }

  closest(selector: string): MockElement | null {
    const selectors = selector.split(',').map((s) => s.trim());
    let cur: MockElement | null = this;
    while (cur) {
      for (const sel of selectors) {
        const m = /^\[([a-zA-Z0-9-]+)\]$/.exec(sel);
        if (m && m[1] in cur.attributes) return cur;
      }
      cur = cur.parent;
    }
    return null;
  }
}

interface TouchHarness {
  touch: Touch;
  root: MockElement;
  body: MockElement;
  byId: (id: string) => MockElement;
  emitWindow: (type: string, event?: Record<string, unknown>) => void;
  emitDocument: (type: string, event?: Record<string, unknown>) => void;
  setHidden: (hidden: boolean) => void;
  setScreenAngle: (angle: number | undefined, legacyAngle?: number) => void;
  vibrate: ReturnType<typeof vi.fn>;
  cleanup: () => void;
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.restoreAllMocks();
});

function createTouchHarness(coarse = true): TouchHarness {
  const winListeners = new Map<string, Listener[]>();
  const docListeners = new Map<string, Listener[]>();
  const body = new MockElement('body');
  const hud = new MockElement('div');
  hud.id = 'hud';
  let createdRoot: MockElement | null = null;
  let hidden = false;
  let screenAngle: number | undefined = 0;
  let legacyOrientation: number | undefined = 0;
  const storage = new Map<string, string>();
  const vibrate = vi.fn(() => true);

  const orig = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    screen: Object.getOwnPropertyDescriptor(globalThis, 'screen'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
    addEventListener: Object.getOwnPropertyDescriptor(globalThis, 'addEventListener'),
    matchMedia: Object.getOwnPropertyDescriptor(globalThis, 'matchMedia'),
    DeviceOrientationEvent: Object.getOwnPropertyDescriptor(globalThis, 'DeviceOrientationEvent'),
    visualViewport: Object.getOwnPropertyDescriptor(globalThis, 'visualViewport'),
  };

  const defineGlobal = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };

  const docMock = {
    body,
    get hidden() {
      return hidden;
    },
    createElement: (tag: string) => {
      const el = new MockElement(tag);
      if (!createdRoot) createdRoot = el;
      return el;
    },
    getElementById: (id: string) => (id === 'hud' ? hud : null),
    addEventListener: (type: string, fn: Listener) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
  };

  const winMock = {
    get orientation() {
      return legacyOrientation;
    },
  };

  const screenMock = {
    get orientation() {
      return screenAngle === undefined ? undefined : { angle: screenAngle };
    },
  };

  defineGlobal('document', docMock);
  defineGlobal('window', winMock);
  defineGlobal('screen', screenMock);
  defineGlobal('navigator', { vibrate });
  defineGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
  });
  defineGlobal('addEventListener', (type: string, fn: Listener) => {
    const list = winListeners.get(type) ?? [];
    list.push(fn);
    winListeners.set(type, list);
  });
  defineGlobal('matchMedia', () => ({ matches: coarse }));
  defineGlobal('DeviceOrientationEvent', {});
  defineGlobal('visualViewport', undefined);

  const touch = new Touch();
  const root = createdRoot!;

  // Realistic landscape phone rects
  const steer = root.findById('t-steer')!;
  const brake = root.findById('t-brake')!;
  const gas = root.findById('t-gas')!;
  steer.rect = { left: 16, top: 260, width: 148, height: 70 };
  brake.rect = { left: 500, top: 240, width: 70, height: 100 };
  gas.rect = { left: 580, top: 240, width: 70, height: 100 };

  const cleanup = () => {
    for (const [key, desc] of Object.entries(orig)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  };
  cleanups.push(cleanup);

  return {
    touch,
    root,
    body,
    byId: (id: string) => {
      const el = root.findById(id);
      if (!el) throw new Error(`Missing #${id}`);
      return el;
    },
    emitWindow: (type: string, event: Record<string, unknown> = {}) => {
      for (const fn of winListeners.get(type) ?? []) fn(event);
    },
    emitDocument: (type: string, event: Record<string, unknown> = {}) => {
      for (const fn of docListeners.get(type) ?? []) fn(event);
    },
    setHidden: (v: boolean) => {
      hidden = v;
    },
    setScreenAngle: (angle: number | undefined, legacy?: number) => {
      screenAngle = angle;
      if (legacy !== undefined) legacyOrientation = legacy;
    },
    vibrate,
    cleanup,
  };
}

describe('pure touch helpers', () => {
  it('exports STEERING and HINTS contracts', () => {
    expect(STEERING).toEqual({ buttons: 'Buttons', slide: 'Slide', tilt: 'Tilt' });
    expect(Object.keys(HINTS)).toEqual(['buttons', 'slide', 'tilt']);
  });

  it('touchPedalLevel maps bottom->top to 0.28..1.0 with instant 1.0 in top 30%', () => {
    const top = 200;
    const height = 100;

    // Bottom edge and below -> 0.28
    expect(touchPedalLevel(top, height, 300)).toBeCloseTo(0.28, 6);
    expect(touchPedalLevel(top, height, 340)).toBeCloseTo(0.28, 6);

    // Lower 70% (y from 300 down to 230) modulates smoothly from 0.28 to 1.0
    expect(touchPedalLevel(top, height, 265)).toBeCloseTo(0.64, 6);
    const samples = [300, 290, 280, 265, 250, 240, 230].map((y) => touchPedalLevel(top, height, y));
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]).toBeGreaterThan(samples[i - 1]);
    }

    // Top 30% (y <= 230) and above -> instant 1.0
    expect(touchPedalLevel(top, height, 230)).toBeCloseTo(1.0, 6);
    expect(touchPedalLevel(top, height, 215)).toBe(1);
    expect(touchPedalLevel(top, height, 200)).toBe(1);
    expect(touchPedalLevel(top, height, 150)).toBe(1);

    // Safe fallback for unlaid-out / invalid rects
    expect(touchPedalLevel(0, 0, 100)).toBe(1);
    expect(touchPedalLevel(100, -10, 100)).toBe(1);
    expect(touchPedalLevel(100, 100, Number.NaN)).toBe(1);
  });

  it('slideSteer tracks analog thumb steering and drags centre past full lock', () => {
    expect(slideSteer(100, 100)).toEqual({ centre: 100, steer: 0 });

    const leftHalf = slideSteer(68, 100);
    expect(leftHalf.centre).toBe(100);
    expect(leftHalf.steer).toBeGreaterThan(0);
    expect(leftHalf.steer).toBeLessThan(0.5); // gentle around centre

    const rightFull = slideSteer(164, 100);
    expect(rightFull.centre).toBe(100);
    expect(rightFull.steer).toBeCloseTo(-1, 6);

    // Sliding further right drags centre along so turning back acts immediately
    const pastLock = slideSteer(210, 100);
    expect(pastLock.centre).toBe(146);
    expect(pastLock.steer).toBeCloseTo(-1, 6);
    const turnBack = slideSteer(190, pastLock.centre);
    expect(turnBack.steer).toBeGreaterThan(-1);
  });

  it('tiltSteer applies deadzone, left-positive sign, and full lock at 28 deg', () => {
    expect(tiltSteer(0)).toBe(0);
    expect(tiltSteer(1.4)).toBe(0);
    expect(tiltSteer(-1.4)).toBe(0);

    // Clockwise positive angle -> steer right (negative); counter-clockwise -> steer left (positive)
    expect(tiltSteer(28)).toBeCloseTo(-1, 6);
    expect(tiltSteer(-28)).toBeCloseTo(1, 6);
    expect(tiltSteer(-45)).toBe(1);
    expect(tiltSteer(14)).toBeCloseTo(-tiltSteer(-14), 6);
  });

  it('wheelAngle computes gravity-based clockwise angle across portrait and landscape orientations', () => {
    // Portrait upright (screenAngle = 0): gamma tilts clockwise/counter-clockwise
    expect(wheelAngle(0, 0, 0)).toBeCloseTo(0, 5);
    expect(wheelAngle(0, 30, 0)).toBeCloseTo(30, 2);
    expect(wheelAngle(0, -30, 0)).toBeCloseTo(-30, 2);

    // Landscape-left (90 deg): beta drives wheel rotation
    expect(wheelAngle(25, -70, 90)).toBeCloseTo(25, 2);
    expect(wheelAngle(-25, -70, 90)).toBeCloseTo(-25, 2);

    // Landscape-right: modern 270 deg equals legacy -90 deg
    expect(wheelAngle(-20, 70, 270)).toBeCloseTo(wheelAngle(-20, 70, -90), 6);
    expect(wheelAngle(-20, 70, 270)).toBeCloseTo(20, 2);
  });

  it('OneEuroFilter suppresses high-frequency tremor while tracking fast flicks with low lag', () => {
    const f = new OneEuroFilter(2.4, 4.0, 1.0);
    const dt = 1 / 60;

    let rawSq = 0;
    let filtSq = 0;
    f.filter(0.25, dt);
    for (let i = 1; i <= 120; i++) {
      const noise = Math.sin(2 * Math.PI * 15 * i * dt) * 0.03;
      const out = f.filter(0.25 + noise, dt);
      if (i > 20) {
        rawSq += noise * noise;
        filtSq += (out - 0.25) * (out - 0.25);
      }
    }
    expect(Math.sqrt(filtSq / 100)).toBeLessThan(Math.sqrt(rawSq / 100) * 0.4);

    f.reset(0);
    let last = 0;
    for (let i = 1; i <= 9; i++) last = f.filter(i / 9, dt);
    expect(last).toBeGreaterThan(0.92);
    expect(last).toBeLessThanOrEqual(1);
  });
});

describe('Touch DOM, progressive pedals, action pills, tilt recentering & multi-touch cleanup', () => {
  it('renders required DOM IDs, .t-fill spans, action pills, and passive:false touch guards', () => {
    const h = createTouchHarness(true);

    for (const id of ['t-steer', 't-gears', 't-handbrake', 't-brake', 't-gas', 't-actions', 't-cam', 't-reset', 't-center']) {
      expect(h.byId(id)).toBeDefined();
    }
    expect(h.byId('t-gas').querySelectorAll('.t-fill')).toHaveLength(1);
    expect(h.byId('t-brake').querySelectorAll('.t-fill')).toHaveLength(1);

    // Passive:false touchstart & touchmove preventDefault guards on #touch
    for (const evType of ['touchstart', 'touchmove']) {
      const entries = h.root.listeners.get(evType) ?? [];
      expect(entries.length).toBeGreaterThanOrEqual(1);
      expect(entries.some((e) => typeof e.options === 'object' && e.options?.passive === false)).toBe(true);
      const preventDefault = vi.fn();
      h.root.dispatch(evType, { preventDefault });
      expect(preventDefault).toHaveBeenCalledTimes(1);
    }
  });

  it('wires quick-access action pills (Cam, Reset, Center) and gear shifts with subtle haptics', () => {
    const h = createTouchHarness(true);
    const onCamera = vi.fn();
    const onRestart = vi.fn();
    const onShift = vi.fn();
    h.touch.onCamera = onCamera;
    h.touch.onRestart = onRestart;
    h.touch.onShift = onShift;

    h.root.dispatch('pointerdown', { pointerId: 1, target: h.byId('t-cam'), clientX: 0, clientY: 0 });
    expect(onCamera).toHaveBeenCalledTimes(1);
    expect(h.vibrate).toHaveBeenCalledWith(8);

    h.root.dispatch('pointerdown', { pointerId: 2, target: h.byId('t-reset'), clientX: 0, clientY: 0 });
    expect(onRestart).toHaveBeenCalledTimes(1);

    const shiftUp = h.byId('t-gears').findByAttr('data-shift', '1')!;
    h.root.dispatch('pointerdown', { pointerId: 3, target: shiftUp, clientX: 0, clientY: 0 });
    expect(onShift).toHaveBeenCalledWith(1);
  });

  it('modulates analog pedals, caches --lvl writes, and supports rolling thumb between gas and brake', () => {
    const h = createTouchHarness(true);
    const gasEl = h.byId('t-gas');
    const brakeEl = h.byId('t-brake');

    // Initial constructor release initialized --lvl to 0
    expect(gasEl.style.getPropertyValue('--lvl')).toBe('0');
    expect(brakeEl.style.getPropertyValue('--lvl')).toBe('0');
    const initialGasWrites = gasEl.styleWrites.length;

    // Touch near bottom of gas (top=240, height=100, bottom=340 -> y=305 is 35px above bottom => 0.64)
    h.root.dispatch('pointerdown', { pointerId: 10, target: gasEl, clientX: 615, clientY: 305 });
    expect(h.touch.state.gas).toBeCloseTo(0.64, 5);
    expect(h.touch.state.brake).toBe(0);
    expect(gasEl.classList.contains('on')).toBe(true);
    expect(gasEl.style.getPropertyValue('--lvl')).toBe('0.64');
    const writesAfterFirst = gasEl.styleWrites.length;
    expect(writesAfterFirst).toBe(initialGasWrites + 1);

    // Moving horizontally without changing Y/level must NOT perform redundant --lvl DOM writes
    h.emitWindow('pointermove', { pointerId: 10, clientX: 618, clientY: 305 });
    expect(gasEl.styleWrites.length).toBe(writesAfterFirst);

    // Slide up into top 30% (y=260) -> instant 1.0 full throttle
    h.emitWindow('pointermove', { pointerId: 10, clientX: 618, clientY: 260 });
    expect(h.touch.state.gas).toBe(1);
    expect(gasEl.style.getPropertyValue('--lvl')).toBe('1');

    // Roll thumb left onto brake (x=535, y=340 bottom edge -> 0.28 brake, 0 gas) without lifting
    h.emitWindow('pointermove', { pointerId: 10, clientX: 535, clientY: 340 });
    expect(h.touch.state.gas).toBe(0);
    expect(h.touch.state.brake).toBeCloseTo(0.28, 5);
    expect(gasEl.classList.contains('on')).toBe(false);
    expect(gasEl.style.getPropertyValue('--lvl')).toBe('0');
    expect(brakeEl.classList.contains('on')).toBe(true);
    expect(brakeEl.style.getPropertyValue('--lvl')).toBe('0.28');

    // Lift finger -> both pedals zero cleanly
    h.emitWindow('pointerup', { pointerId: 10 });
    expect(h.touch.state.gas).toBe(0);
    expect(h.touch.state.brake).toBe(0);
    expect(brakeEl.style.getPropertyValue('--lvl')).toBe('0');
  });

  it('smooths tilt steering with OneEuroFilter, uses modern screen.orientation.angle, and recenters via #t-center', async () => {
    const h = createTouchHarness(true);
    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);

    h.setScreenAngle(90, 0); // modern screen.orientation.angle=90 takes precedence over legacy window.orientation=0
    h.touch.choose('tilt');
    // Trigger sense() via touchend (non-quiet)
    h.emitWindow('touchend', {});
    await Promise.resolve();

    // Hold phone at +14 deg clockwise (beta=14, gamma=-70 at screenAngle=90 -> wheelAngle ~= +14 deg -> steer right < 0)
    for (let i = 0; i < 12; i++) {
      nowMs += 16.67;
      h.emitWindow('deviceorientation', { beta: 14, gamma: -70 });
    }
    expect(h.touch.state.analog).toBe(true);
    expect(h.touch.state.steer).toBeLessThan(-0.3);

    // Small ±0.6 deg jitter around 14 deg is smoothed relative to raw tiltSteer swings
    nowMs += 16.67;
    const before = h.touch.state.steer;
    h.emitWindow('deviceorientation', { beta: 16, gamma: -70 });
    const rawStep = Math.abs(tiltSteer(16) - tiltSteer(14));
    const filteredStep = Math.abs(h.touch.state.steer - before);
    expect(filteredStep).toBeLessThan(rawStep);

    // Tap #t-center pill -> recalibrates current tilt (~16 deg) as straight ahead (0)
    h.root.dispatch('pointerdown', { pointerId: 20, target: h.byId('t-center'), clientX: 0, clientY: 0 });
    expect(h.touch.state.steer).toBe(0);

    // Staying at beta=16 remains centered at 0
    nowMs += 16.67;
    h.emitWindow('deviceorientation', { beta: 16, gamma: -70 });
    expect(h.touch.state.steer).toBe(0);

    // Tilting -12 deg relative to new zero (beta=4) steers LEFT (> 0)
    for (let i = 0; i < 12; i++) {
      nowMs += 16.67;
      h.emitWindow('deviceorientation', { beta: 4, gamma: -70 });
    }
    expect(h.touch.state.steer).toBeGreaterThan(0.25);
  });

  it('releases all multi-touch fingers cleanly on blur, pagehide, and hidden visibilitychange', () => {
    const h = createTouchHarness(true);
    const gasEl = h.byId('t-gas');
    const hbEl = h.byId('t-handbrake');
    const steerEl = h.byId('t-steer');

    const pressMultiTouch = () => {
      h.root.dispatch('pointerdown', { pointerId: 1, target: steerEl, clientX: 30, clientY: 290 });
      h.root.dispatch('pointerdown', { pointerId: 2, target: gasEl, clientX: 615, clientY: 250 });
      h.root.dispatch('pointerdown', { pointerId: 3, target: hbEl, clientX: 615, clientY: 200 });
      expect(h.touch.state.steer).toBe(1);
      expect(h.touch.state.gas).toBe(1);
      expect(h.touch.state.handbrake).toBe(1);
    };

    // 1. blur releases everything
    pressMultiTouch();
    h.emitWindow('blur');
    expect(h.touch.state).toEqual({ gas: 0, brake: 0, handbrake: 0, steer: 0, analog: false });
    expect(gasEl.style.getPropertyValue('--lvl')).toBe('0');

    // 2. pagehide releases everything
    pressMultiTouch();
    h.emitWindow('pagehide');
    expect(h.touch.state).toEqual({ gas: 0, brake: 0, handbrake: 0, steer: 0, analog: false });

    // 3. visibilitychange only releases when document.hidden === true
    pressMultiTouch();
    h.setHidden(false);
    h.emitDocument('visibilitychange');
    expect(h.touch.state.gas).toBe(1);

    h.setHidden(true);
    h.emitDocument('visibilitychange');
    expect(h.touch.state).toEqual({ gas: 0, brake: 0, handbrake: 0, steer: 0, analog: false });
    expect(gasEl.classList.contains('on')).toBe(false);
    expect(hbEl.classList.contains('on')).toBe(false);
  });
});

describe('Driver analog touch pedals & CarAudio suspend/resume', () => {
  it('Driver passes analog touch.state.gas and touch.state.brake cleanly to controls', () => {
    const origAdd = globalThis.addEventListener;
    (globalThis as unknown as { addEventListener: () => void }).addEventListener = () => {};
    try {
      const car = new Vehicle(ALPINE_A110, FLAT);
      car.reset(0, 0, 0);
      const touch = {
        shown: true,
        state: { gas: 0.45, brake: 0, handbrake: 0, steer: 0, analog: false },
        onShift: () => {},
      } as unknown as Touch;
      const driver = new Driver(car, touch, () => {});

      // Converges crisply to fractional 0.45 throttle
      for (let i = 0; i < 6; i++) driver.update(1 / 60);
      expect(driver.controls.throttle).toBeCloseTo(0.45, 4);
      expect(driver.controls.brake).toBe(0);

      // Switch to progressive 0.62 brake
      touch.state.gas = 0;
      touch.state.brake = 0.62;
      for (let i = 0; i < 6; i++) driver.update(1 / 60);
      expect(driver.controls.throttle).toBe(0);
      expect(driver.controls.brake).toBeCloseTo(0.62, 4);
    } finally {
      (globalThis as unknown as { addEventListener: typeof origAdd }).addEventListener = origAdd;
    }
  });

  it('CarAudio.suspend and resume safely guard missing context, muted state, and rejections', () => {
    const audio = new CarAudio();

    // Safe no-op before start()
    expect(() => audio.suspend()).not.toThrow();
    expect(() => audio.resume()).not.toThrow();

    const suspend = vi.fn(() => Promise.reject(new Error('suspended')));
    const resume = vi.fn(() => Promise.resolve());
    (audio as unknown as { ctx: { suspend: () => Promise<void>; resume: () => Promise<void>; state: string } }).ctx = {
      suspend,
      resume,
      state: 'suspended',
    };

    audio.suspend();
    expect(suspend).toHaveBeenCalledTimes(1);

    // Resumes when unmuted
    audio.muted = false;
    audio.resume();
    expect(resume).toHaveBeenCalledTimes(1);

    // Does NOT resume when muted
    audio.muted = true;
    audio.resume();
    expect(resume).toHaveBeenCalledTimes(1);
  });
});
