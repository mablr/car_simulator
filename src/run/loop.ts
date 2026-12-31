import { LandscapeGuard, tryLockLandscape } from '../ui/landscapeGuard';

/** What the loop calls, once there is a game to call */
export interface Turns {
  /** @param ms since the picture before */
  frame(now: number, ms: number): void;
  resize(): void;
  /** Nobody is looking, or nobody can: let go of everything that is held down */
  release(): void;
  /** The sound */
  silence(): void;
  sound(): void;
  /** The graphics are gone, and back */
  lost(): void;
  restored(): void;
}

/** Keeps the screen of a phone from going dark mid-drive */
class Awake {
  private lock: WakeLockSentinel | null = null;
  private asking = false;

  async hold() {
    if (document.hidden || this.lock || this.asking) return;
    const api = navigator.wakeLock as { request(type: 'screen'): Promise<WakeLockSentinel> } | undefined;
    if (!api) return;
    this.asking = true;
    try {
      const sentinel = await api.request('screen');
      if (document.hidden) {
        await sentinel.release().catch(() => {});
        return;
      }
      this.lock = sentinel;
      sentinel.addEventListener('release', () => {
        if (this.lock === sentinel) this.lock = null;
      });
    } catch {
      /* unsupported, low battery, or denied */
    } finally {
      this.asking = false;
    }
  }

  release() {
    const { lock } = this;
    this.lock = null;
    void lock?.release().catch(() => {});
  }
}

/**
 * Calls for one picture after the other, as long as somebody can see them: not while the page is hidden, the graphics
 * are lost, or a phone is held upright. It begins to watch at once, for all of that may happen while the map still loads.
 */
export class Loop {
  contextLost = false;
  private turns?: Turns;
  private portrait: boolean;
  private hidden = document.hidden;
  private started = false;
  /** The time since the last picture says nothing */
  private stale = false;
  /** When the picture before was, ms */
  private last = 0;
  private id = 0;
  private readonly landscape: LandscapeGuard;
  private readonly awake = new Awake();

  constructor(canvas: HTMLCanvasElement, private readonly handheld: boolean) {
    this.landscape = new LandscapeGuard((blocked) => this.turned(blocked), handheld);
    this.portrait = this.landscape.blocked;
    if (handheld) {
      const lockOnce = () => {
        if (!this.landscape.blocked) void tryLockLandscape(false);
      };
      addEventListener('pointerdown', lockOnce, { once: true, passive: true });
      addEventListener('pagehide', () => this.awake.release());
    }
    canvas.addEventListener('webglcontextlost', (e) => {
      // Or it never comes back
      e.preventDefault();
      this.contextLost = true;
      if (!this.turns) return;
      this.stop();
      this.stale = true;
      this.turns.release();
      this.turns.lost();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      if (!this.turns) return;
      this.stale = true;
      this.last = performance.now();
      this.turns.restored();
      this.next();
    });
  }

  get suspended() { return this.hidden || this.portrait || this.contextLost; }

  /** Somebody has touched the screen: only then may it be kept awake */
  touched() { if (this.handheld) void this.awake.hold(); }

  /** From now on it knows what to call. It does not begin yet. */
  meet(turns: Turns) {
    this.turns = turns;
    this.hidden = document.hidden;
    this.last = performance.now();
    document.addEventListener('visibilitychange', () => this.seen(!document.hidden));
  }

  start(now: number) {
    this.started = true;
    this.last = now;
    this.run(now);
  }

  stop() {
    if (this.id) cancelAnimationFrame(this.id);
    this.id = 0;
  }

  /** The game is over, and does not begin again */
  dispose() {
    this.stop();
    this.started = false;
    this.landscape.dispose();
  }

  private readonly run = (now: number) => {
    this.id = 0;
    if (this.suspended) return;
    if (this.stale) {
      this.last = now;
      this.stale = false;
    }
    const ms = Math.max(0, now - this.last);
    this.last = now;
    this.turns!.frame(now, ms);
    this.next();
  };

  private next() {
    if (this.started && !this.id && !this.suspended) this.id = requestAnimationFrame(this.run);
  }

  /** @param blocked whether a phone is held upright */
  private turned(blocked: boolean) {
    this.portrait = blocked;
    if (!this.turns) return;
    this.stale = true;
    if (blocked) {
      this.stop();
      this.turns.release();
      this.turns.silence();
      return;
    }
    this.last = performance.now();
    this.turns.resize();
    this.turns.sound();
    this.touched();
    this.next();
  }

  private seen(on: boolean) {
    this.hidden = !on;
    this.stale = true;
    this.last = performance.now();
    if (!on) {
      this.stop();
      this.turns!.release();
      this.turns!.silence();
      this.awake.release();
      return;
    }
    if (!this.portrait) {
      this.turns!.sound();
      this.touched();
    }
    this.next();
  }
}
