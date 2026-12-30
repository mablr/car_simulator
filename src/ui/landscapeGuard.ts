import { isHandheld } from '../render/quality';
import { t } from './i18n';

type LockableOrientation = ScreenOrientation & {
  lock?: (orientation: string) => Promise<void>;
};

export function viewportSize(): { width: number; height: number } {
  const vv = globalThis.visualViewport;
  if (vv && Number.isFinite(vv.width) && Number.isFinite(vv.height) && vv.width > 0 && vv.height > 0) {
    return { width: vv.width, height: vv.height };
  }
  const win = globalThis.window as Window | undefined;
  if (win && Number.isFinite(win.innerWidth) && Number.isFinite(win.innerHeight) && win.innerWidth > 0 && win.innerHeight > 0) {
    return { width: win.innerWidth, height: win.innerHeight };
  }
  const doc = globalThis.document?.documentElement;
  if (doc && doc.clientWidth > 0 && doc.clientHeight > 0) {
    return { width: doc.clientWidth, height: doc.clientHeight };
  }
  return { width: 0, height: 0 };
}

export function isPortraitViewport(width?: number, height?: number): boolean {
  if (
    width !== undefined &&
    height !== undefined &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  ) {
    return height > width;
  }
  const size = viewportSize();
  return size.height > size.width;
}

export function shouldBlockPortrait(handheld = isHandheld(), width?: number, height?: number): boolean {
  return handheld && isPortraitViewport(width, height);
}

export function supportsLandscapeLock(): boolean {
  const ori = globalThis.screen?.orientation as LockableOrientation | undefined;
  return typeof ori?.lock === 'function';
}

export async function tryLockLandscape(enterFullscreen = true): Promise<boolean> {
  if (enterFullscreen && typeof document !== 'undefined') {
    const el = document.documentElement as (HTMLElement & {
      requestFullscreen?: (options?: FullscreenOptions) => Promise<void>;
    }) | null;
    if (el?.requestFullscreen && !document.fullscreenElement) {
      try {
        await el.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
      } catch {
        /* unsupported, denied, or not inside a user gesture */
      }
    }
  }
  const ori = globalThis.screen?.orientation as LockableOrientation | undefined;
  if (typeof ori?.lock !== 'function') return false;
  try {
    await ori.lock('landscape');
    return true;
  } catch {
    return false;
  }
}

const PHONE_SVG = `
<svg class="lg-icon" viewBox="0 0 96 96" aria-hidden="true">
  <path class="lg-arc" d="M 60 18 A 32 32 0 0 1 78 52" />
  <path class="lg-arrow" d="M 72 47 L 78 54 L 84 46" />
  <g class="lg-phone">
    <rect x="31" y="20" width="34" height="56" rx="6" />
    <line x1="43" y1="26" x2="53" y2="26" />
    <circle cx="48" cy="69" r="2.2" />
  </g>
</svg>`;

/**
 * Enforces landscape-only play on handheld touch devices.
 * On desktop browsers (`handheld === false`) it mounts nothing and never blocks.
 */
export class LandscapeGuard {
  private blockedState = false;
  private gate?: HTMLDivElement;
  private readonly cleanups: (() => void)[] = [];

  get blocked(): boolean {
    return this.blockedState;
  }

  constructor(
    private readonly onChange?: (blocked: boolean) => void,
    private readonly handheld = isHandheld(),
  ) {
    if (!this.handheld || typeof document === 'undefined') return;

    document.getElementById('landscape-gate')?.remove();
    const gate = document.createElement('div');
    gate.id = 'landscape-gate';
    gate.setAttribute('role', 'dialog');
    gate.setAttribute('aria-modal', 'true');
    gate.setAttribute('aria-live', 'polite');

    const lockBtnHtml = supportsLandscapeLock()
      ? `<button type="button" id="landscape-lock-btn" class="solid">${t('Go landscape')}</button>`
      : '';
    gate.innerHTML = `
      ${PHONE_SVG}
      <h2>${t('Turn your phone')}</h2>
      <p class="lg-sub">${t('This game is played sideways only.')}</p>
      <p class="lg-tip">${t('If the screen stays upright, switch off the rotation lock.')}</p>
      ${lockBtnHtml}`;

    const lockBtn = gate.querySelector<HTMLButtonElement>('#landscape-lock-btn');
    if (lockBtn) {
      const onLockClick = () => {
        void tryLockLandscape(true).then(() => this.sync());
      };
      lockBtn.addEventListener('click', onLockClick);
      this.cleanups.push(() => lockBtn.removeEventListener('click', onLockClick));
    }

    const blockTouch = (e: Event) => {
      const target = e.target as Element | null;
      if (target?.closest('#landscape-lock-btn')) return;
      e.preventDefault();
    };
    gate.addEventListener('touchstart', blockTouch, { passive: false });
    gate.addEventListener('touchmove', blockTouch, { passive: false });
    this.cleanups.push(() => {
      gate.removeEventListener('touchstart', blockTouch);
      gate.removeEventListener('touchmove', blockTouch);
    });

    document.body.append(gate);
    this.gate = gate;

    const handleChange = () => {
      this.sync(true);
    };
    const win = globalThis.window;
    if (win?.addEventListener) {
      win.addEventListener('resize', handleChange);
      win.addEventListener('orientationchange', handleChange);
      this.cleanups.push(() => {
        win.removeEventListener('resize', handleChange);
        win.removeEventListener('orientationchange', handleChange);
      });
    }
    const vv = globalThis.visualViewport;
    if (vv?.addEventListener) {
      vv.addEventListener('resize', handleChange);
      this.cleanups.push(() => vv.removeEventListener('resize', handleChange));
    }
    const ori = globalThis.screen?.orientation;
    if (ori?.addEventListener) {
      ori.addEventListener('change', handleChange);
      this.cleanups.push(() => ori.removeEventListener('change', handleChange));
    }

    this.sync(false);
  }

  sync(notify = true): boolean {
    if (!this.handheld) return false;
    const next = shouldBlockPortrait(this.handheld);
    if (this.gate) this.gate.hidden = !next;
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('portrait-blocked', next);
    }
    const changed = next !== this.blockedState;
    this.blockedState = next;
    if (changed && notify) this.onChange?.(next);
    return next;
  }

  dispose(): void {
    for (let i = 0; i < this.cleanups.length; i++) this.cleanups[i]();
    this.cleanups.length = 0;
    this.gate?.remove();
    this.gate = undefined;
    this.blockedState = false;
    if (typeof document !== 'undefined') {
      document.documentElement.classList.remove('portrait-blocked');
    }
  }
}
