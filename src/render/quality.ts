/** How much the picture may cost. Read once at start; changing it opens the page again. */
export const QUALITIES = { low: 'Low', high: 'High' };
export type Quality = keyof typeof QUALITIES;

const STORE = 'car-simulator-graphics';

/** Detects mobile phones and tablets cleanly. SSR/Node-safe (returns `false` when browser globals are absent). */
export function isHandheld(): boolean {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      if (window.matchMedia('(pointer: coarse)').matches) return true;
    } else if (typeof matchMedia === 'function') {
      if (matchMedia('(pointer: coarse)').matches) return true;
    }
  } catch { /* unsupported media query */ }
  try {
    const scr = typeof screen !== 'undefined' ? screen : (typeof window !== 'undefined' ? window.screen : undefined);
    if (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0 && scr && Math.min(scr.width, scr.height) <= 900) {
      return true;
    }
  } catch { /* restricted environment */ }
  return false;
}

export function chosenQuality(): Quality {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved && saved in QUALITIES) return saved as Quality;
    // There used to be a step in between
    if (saved === 'medium') return 'low';
  } catch { /* private window */ }
  if (isHandheld()) return 'low';
  // Few phones tell how much memory they have. Those that do and have little are the slow ones.
  const memory = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return memory !== undefined && memory <= 3 ? 'low' : 'high';
}

export function saveQuality(quality: Quality) {
  try { localStorage.setItem(STORE, quality); } catch { /* private window */ }
}

/** What each mode pays for. High is everything there is; Low has lighter textures, and crashes that leave less behind. */
export interface Cost {
  /** Width of the photographed surfaces, px */
  photos: 512 | 1024;
  /** Rooms seen through the windows of buildings */
  rooms: boolean;
  /** Width of the drawn cracks in the car's glass, px */
  cracks: number;
  /** Shadow maps, px. 0: none of its own around the car */
  nearShadow: number;
  /** Whether that one also shows what stands around the car */
  fineSurroundings: boolean;
  farShadow: number;
  farShadowStep: number;
  /** The street mirrored in the car: px a side, and frames between two updates */
  reflections: number;
  reflectionInterval: number;
  /** Real-time planar mirror reflections on water, px. 0: sky/cubemap fallback */
  planarReflection: number;
  /** Selective quarter-res HDR bloom/halation in Lens (Desktop High only) */
  bloom: boolean;
  /** Width of the map of street light, px */
  lampMap: number;
  /** Drops in the air, tufts of grass around the car, and points across the simulated water */
  drops: number;
  tufts: number;
  waves: number;
  /** Dots across the square in which puddles move */
  puddles: number;
  /** Dots across the ground that remembers ruts, 2.5 cm each. 0: tyre marks are flat */
  mud: number;
  /** Light that hangs in the air: steps along each line of sight. And looks along the way of what is blurred. 0: neither */
  air: number;
  blur: number;
  birds: number;
  /** Puffs of smoke, pieces of the car, lumps of masonry, dice of glass and pieces of tyre mark (184 bytes each) */
  smoke: number;
  debris: number;
  rubble: number;
  dice: number;
  marks: number;
  /** Knocked down or broken at once, before the oldest is cleared away */
  trees: number;
  limbs: number;
  poles: number;
  posts: number;
  stakes: number;
  /** Tufts of straw in the air and on the ground, and electric arcs at once */
  straw: number;
  arcs: number;
  railings: number;
  /** Wounds in bark, and leaves in the air */
  gashes: number;
  leaves: number;
}
export const COST: Record<Quality, Cost> = {
  low: {
    photos: 512, rooms: false, cracks: 512,
    nearShadow: 512, fineSurroundings: false, farShadow: 1024, farShadowStep: 0.08, reflections: 0, reflectionInterval: 3, planarReflection: 0, bloom: false,
    lampMap: 512, drops: 700, tufts: 2600, waves: 128, puddles: 112, mud: 0, air: 0, blur: 0, birds: 18,
    smoke: 130, debris: 7, rubble: 12, dice: 120, marks: 5000,
    trees: 5, limbs: 8, poles: 4, posts: 5, stakes: 10, straw: 420, arcs: 3, railings: 16, gashes: 8, leaves: 50,
  },
  high: {
    photos: 1024, rooms: true, cracks: 1024,
    nearShadow: 1024, fineSurroundings: true, farShadow: 2048, farShadowStep: 0.08, reflections: 128, reflectionInterval: 3, planarReflection: 512, bloom: true,
    lampMap: 1024, drops: 2200, tufts: 9000, waves: 256, puddles: 192, mud: 2048, air: 12, blur: 8, birds: 46,
    smoke: 420, debris: 30, rubble: 40, dice: 900, marks: 15000,
    trees: 12, limbs: 40, poles: 10, posts: 10, stakes: 26, straw: 1800, arcs: 7, railings: 40, gashes: 24, leaves: 170,
  },
};

const HANDHELD_COST: Record<Quality, Cost> = {
  low: {
    photos: 512, rooms: false, cracks: 256,
    nearShadow: 0, fineSurroundings: false, farShadow: 1024, farShadowStep: 0.16, reflections: 0, reflectionInterval: 6, planarReflection: 0, bloom: false,
    lampMap: 256, drops: 320, tufts: 600, waves: 64, puddles: 64, mud: 0, air: 0, blur: 0, birds: 10,
    smoke: 80, debris: 6, rubble: 10, dice: 80, marks: 2500,
    trees: 4, limbs: 6, poles: 4, posts: 4, stakes: 8, straw: 240, arcs: 2, railings: 12, gashes: 6, leaves: 30,
  },
  high: {
    ...COST.high,
    photos: 512,
    mud: 0,
    air: 6,
    blur: 4,
    tufts: 2400,
    farShadow: 1024,
    nearShadow: 512,
    reflections: 0,
    planarReflection: 0,
    bloom: false,
    marks: 5000,
  },
};

/** Returns the effective GPU/scene budget for the given quality and device class (desktop unchanged). */
export function effectiveCost(quality: Quality = chosenQuality(), handheld: boolean = isHandheld()): Cost {
  return handheld ? HANDHELD_COST[quality] : COST[quality];
}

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
/** Slower than this and it gets coarser sooner, by twice as much, ms per frame */
const FAR_TOO_SLOW = 28;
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

  constructor(
    public ratio: number,
    private readonly least: number,
    private readonly most: number,
    private readonly handheld = false,
  ) {}

  /** Whether the picture cannot get any coarser */
  get spent() { return this.ratio <= this.least; }

  /** @param ms since the frame before. @returns whether `ratio` has changed */
  frame(ms: number) {
    if (this.most <= this.least || ms <= 0 || ms >= 250) return false;
    this.average += (ms - this.average) * 0.1;
    this.since += ms / 1000;
    const crawling = this.average > FAR_TOO_SLOW;
    const pause = this.handheld ? 1 : PAUSE;
    if (this.since < (crawling ? pause / 2 : pause)) return false;
    if (this.average > TOO_SLOW) {
      if (this.ratio <= this.least) return false;
      // The last try was too much
      if (this.tried && this.since < RETRY) this.retry = Math.min(RETRY_MOST, this.retry * 2);
      return this.change(crawling ? -0.5 : -0.25);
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

/**
 * The next thing to go when the coarsest picture is still too slow: what is nice to have is left out, a step at a
 * time, dearest first. It never goes back up: things that come and go are worse than things that are not there.
 */
export class Thrift {
  /** 0: everything there is. 1: no blades of grass, no light in the air and no blur. 2: nothing new mirrored in the car. 3: neither birds nor spray */
  level = 0;
  private average = 1000 / 60;
  private slow = 0;

  constructor(private readonly handheld = false) {}

  /** @param ms since the frame before. @param coarse whether the picture cannot get any coarser. @returns whether `level` has changed */
  frame(ms: number, coarse: boolean) {
    if (ms <= 0 || ms >= 250 || this.level >= 3) return false;
    this.average += (ms - this.average) * 0.05;
    this.slow = coarse && this.average > 21 ? this.slow + ms / 1000 : 0;
    if (this.slow < (this.handheld ? 2 : 4)) return false;
    this.slow = 0;
    this.level++;
    return true;
  }
}
