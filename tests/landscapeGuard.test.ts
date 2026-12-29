import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isPortraitViewport,
  LandscapeGuard,
  shouldBlockPortrait,
  supportsLandscapeLock,
  tryLockLandscape,
} from '../src/ui/landscapeGuard';

afterEach(() => {
  vi.unstubAllGlobals();
});

function createFakeDom(opts: {
  width: number;
  height: number;
  lock?: (orientation: string) => Promise<void>;
  requestFullscreen?: () => Promise<void>;
}) {
  const classes = new Set<string>();
  const winListeners = new Map<string, Set<() => void>>();
  const vvListeners = new Map<string, Set<() => void>>();
  const oriListeners = new Map<string, Set<() => void>>();
  const appended: Record<string, unknown>[] = [];

  const makeEl = (tag: string) => {
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Set<(e: unknown) => void>>();
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      id: '',
      hidden: false,
      innerHTML: '',
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (e: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
      querySelector: () => null,
      remove: () => {
        const idx = appended.indexOf(el);
        if (idx >= 0) appended.splice(idx, 1);
      },
    };
    return el;
  };

  const doc = {
    fullscreenElement: null,
    documentElement: {
      clientWidth: opts.width,
      clientHeight: opts.height,
      requestFullscreen: opts.requestFullscreen,
      classList: {
        toggle: (name: string, force?: boolean) => {
          const on = force === undefined ? !classes.has(name) : force;
          if (on) classes.add(name);
          else classes.delete(name);
          return on;
        },
        remove: (name: string) => classes.delete(name),
        contains: (name: string) => classes.has(name),
      },
    },
    body: {
      append: (...nodes: Record<string, unknown>[]) => appended.push(...nodes),
    },
    createElement: makeEl,
    getElementById: (id: string) => appended.find((n) => n.id === id) ?? null,
  };

  const win = {
    innerWidth: opts.width,
    innerHeight: opts.height,
    addEventListener: (type: string, fn: () => void) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      winListeners.get(type)?.delete(fn);
    },
  };

  const vv = {
    width: opts.width,
    height: opts.height,
    addEventListener: (type: string, fn: () => void) => {
      if (!vvListeners.has(type)) vvListeners.set(type, new Set());
      vvListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      vvListeners.get(type)?.delete(fn);
    },
  };

  const ori = {
    angle: opts.height > opts.width ? 0 : 90,
    ...(opts.lock ? { lock: opts.lock } : {}),
    addEventListener: (type: string, fn: () => void) => {
      if (!oriListeners.has(type)) oriListeners.set(type, new Set());
      oriListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      oriListeners.get(type)?.delete(fn);
    },
  };

  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('visualViewport', vv);
  vi.stubGlobal('screen', { orientation: ori });

  return {
    classes,
    appended,
    setViewport(w: number, h: number) {
      win.innerWidth = w;
      win.innerHeight = h;
      vv.width = w;
      vv.height = h;
      doc.documentElement.clientWidth = w;
      doc.documentElement.clientHeight = h;
      for (const fn of winListeners.get('resize') ?? []) fn();
    },
  };
}

describe('isPortraitViewport & shouldBlockPortrait', () => {
  it('distinguishes portrait, landscape, and square dimensions', () => {
    expect(isPortraitViewport(390, 844)).toBe(true);
    expect(isPortraitViewport(844, 390)).toBe(false);
    expect(isPortraitViewport(800, 800)).toBe(false);
  });

  it('blocks portrait on handheld devices only, never on desktop', () => {
    expect(shouldBlockPortrait(true, 390, 844)).toBe(true);
    expect(shouldBlockPortrait(true, 844, 390)).toBe(false);
    expect(shouldBlockPortrait(false, 390, 844)).toBe(false);
    expect(shouldBlockPortrait(false, 400, 900)).toBe(false);
  });
});

describe('tryLockLandscape', () => {
  it('requests fullscreen and locks orientation when supported', async () => {
    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    const lock = vi.fn().mockResolvedValue(undefined);
    createFakeDom({ width: 390, height: 844, lock, requestFullscreen });

    expect(supportsLandscapeLock()).toBe(true);
    await expect(tryLockLandscape(true)).resolves.toBe(true);
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledWith('landscape');
  });

  it('degrades gracefully without throwing when lock is unsupported (iOS Safari) or rejects', async () => {
    createFakeDom({ width: 390, height: 844 });
    expect(supportsLandscapeLock()).toBe(false);
    await expect(tryLockLandscape(true)).resolves.toBe(false);

    const rejectingLock = vi.fn().mockRejectedValue(new Error('NotSupportedError'));
    createFakeDom({ width: 390, height: 844, lock: rejectingLock });
    expect(supportsLandscapeLock()).toBe(true);
    await expect(tryLockLandscape(false)).resolves.toBe(false);
  });
});

describe('LandscapeGuard lifecycle', () => {
  it('does not touch the DOM and never blocks on desktop (handheld = false)', () => {
    const dom = createFakeDom({ width: 390, height: 844 });
    const onChange = vi.fn();
    const guard = new LandscapeGuard(onChange, false);

    expect(guard.blocked).toBe(false);
    expect(dom.appended).toHaveLength(0);
    expect(dom.classes.has('portrait-blocked')).toBe(false);
    dom.setViewport(320, 900);
    expect(onChange).not.toHaveBeenCalled();
    guard.dispose();
  });

  it('blocks portrait on handheld, unblocks on rotation to landscape, re-blocks on portrait, and cleans up on dispose', () => {
    const dom = createFakeDom({ width: 390, height: 844 });
    const onChange = vi.fn();
    const guard = new LandscapeGuard(onChange, true);

    expect(guard.blocked).toBe(true);
    expect(dom.appended).toHaveLength(1);
    expect(dom.appended[0].id).toBe('landscape-gate');
    expect(dom.appended[0].hidden).toBe(false);
    expect(dom.classes.has('portrait-blocked')).toBe(true);
    expect(onChange).not.toHaveBeenCalled();

    // Rotate to landscape
    dom.setViewport(844, 390);
    expect(guard.blocked).toBe(false);
    expect(dom.appended[0].hidden).toBe(true);
    expect(dom.classes.has('portrait-blocked')).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(false);

    // Rotate back to portrait
    dom.setViewport(390, 844);
    expect(guard.blocked).toBe(true);
    expect(dom.appended[0].hidden).toBe(false);
    expect(dom.classes.has('portrait-blocked')).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith(true);

    // Clean teardown
    guard.dispose();
    expect(dom.appended).toHaveLength(0);
    expect(dom.classes.has('portrait-blocked')).toBe(false);
  });
});
