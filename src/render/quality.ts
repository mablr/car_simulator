/** How much the picture may cost. Read once at start; changing it opens the page again. */
export const QUALITIES = { low: 'Low', medium: 'Medium', high: 'High' };
export type Quality = keyof typeof QUALITIES;

const STORE = 'car-simulator-graphics';
const handheld = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

export function chosenQuality(): Quality {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved && saved in QUALITIES) return saved as Quality;
  } catch { /* private window */ }
  return handheld() ? 'medium' : 'high';
}

export function saveQuality(quality: Quality) {
  try { localStorage.setItem(STORE, quality); } catch { /* private window */ }
}

/** What each step pays for. A piece of tyre mark takes 184 bytes. */
export const COST = {
  low: {
    photos: 0, nearShadow: 0, farShadow: 1024, farShadowStep: 0,
    reflections: 0, reflectionInterval: 0, photoUploadsPerFrame: 0,
    rooms: false, smoke: 130, debris: 7, rubble: 12, dice: 120, marks: 5000,
  },
  medium: {
    photos: 512, nearShadow: 512, farShadow: 1536, farShadowStep: 0.12,
    reflections: 64, reflectionInterval: 3, photoUploadsPerFrame: 1,
    rooms: true, smoke: 240, debris: 16, rubble: 24, dice: 350, marks: 10000,
  },
  high: {
    photos: 1024, nearShadow: 1024, farShadow: 2048, farShadowStep: 0.08,
    reflections: 128, reflectionInterval: 2, photoUploadsPerFrame: 1,
    rooms: true, smoke: 420, debris: 30, rubble: 40, dice: 900, marks: 15000,
  },
} satisfies Record<Quality, {
  photos: number;
  nearShadow: number;
  farShadow: number;
  farShadowStep: number;
  reflections: number;
  reflectionInterval: number;
  photoUploadsPerFrame: number;
  rooms: boolean;
  smoke: number;
  debris: number;
  rubble: number;
  dice: number;
  marks: number;
}>;

/**
 * Lightweight same-frame GPU pacing flags shared across lighting, reflections and progressive
 * texture streaming so wide shadow rebuilds, cubemap faces and texture uploads never stack on
 * the same frame. Zero allocations, refresh-rate independent.
 */
let heavyShadowThisFrame = false;
let photoUploadPending = false;

export function beginGpuFrame(): void {
  heavyShadowThisFrame = false;
}

export function markHeavyShadowFrame(): void {
  heavyShadowThisFrame = true;
}

export function isHeavyShadowFrame(): boolean {
  return heavyShadowThisFrame;
}

export function markPhotoUpload(): void {
  photoUploadPending = true;
}

export function consumeGpuBusyForReflection(): boolean {
  const busy = heavyShadowThisFrame || photoUploadPending;
  photoUploadPending = false;
  return busy;
}

/** Slower than this for a while and the picture gets coarser, ms per frame */
const TOO_SLOW = 19;
/** Seconds after a change before the next one */
const PAUSE = 2;
/** Seconds without trouble before a sharper picture gets another try, at first and at most */
const [RETRY, RETRY_MOST] = [10, 240];

/**
 * Trades sharpness for speed. Whether there is time to spare cannot be seen on a screen that waits for its next
 * refresh, so a sharper picture is simply tried now and then, and more rarely each time it proves too much.
 */
export class Sharpness {
  private average = 1000 / 60;
  private since = 0;
  private retry = RETRY;
  private tried = false;

  constructor(public ratio: number, private readonly least: number, private readonly most: number) {}

  /** @param ms since the frame before. @returns whether `ratio` has changed */
  frame(ms: number) {
    if (this.most <= this.least || ms <= 0 || ms >= 250) return false;
    this.average += (ms - this.average) * 0.1;
    this.since += ms / 1000;
    if (this.since < PAUSE) return false;
    if (this.average > TOO_SLOW) {
      if (this.ratio <= this.least) return false;
      // The last try was too much
      if (this.tried && this.since < RETRY) this.retry = Math.min(RETRY_MOST, this.retry * 2);
      return this.change(-0.25);
    }
    // Clearly fast, or fast enough for long
    if (this.ratio < this.most && (this.average < 12 || (this.average < 18 && this.since > this.retry))) return this.change(0.25);
    return false;
  }

  private change(by: number) {
    this.ratio = Math.min(this.most, Math.max(this.least, Math.round((this.ratio + by) * 20) / 20));
    this.since = 0;
    this.tried = by > 0;
    return true;
  }
}
