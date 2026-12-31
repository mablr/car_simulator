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
  /** Spots along a side of the two grids of light from sky and ground (bounce.ts), and rays that leave from each: the work of a second processor. The memory of the graphics chip: 7 MB with 128, 2 with 64 */
  bounceSpots: 64 | 128;
  bounceRays: number;
  /** Drops in the air, tufts of grass around the car, and points across the simulated water */
  drops: number;
  tufts: number;
  waves: number;
  /** Dots across the square in which puddles move */
  puddles: number;
  /** Dots across the ground that remembers ruts, 2.5 cm each. 0: tyre marks are flat */
  mud: number;
  /** Darker corners, from the depth of the picture */
  shade: boolean;
  /** The picture adds up over several frames, so half the dots do. Off: as good as all dots when standing still, but softer in motion */
  steady: boolean;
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
    lampMap: 512, bounceSpots: 64, bounceRays: 32, drops: 700, tufts: 2600, waves: 128, puddles: 112, mud: 0, shade: false, steady: false, air: 0, blur: 0, birds: 18,
    smoke: 130, debris: 7, rubble: 12, dice: 120, marks: 5000,
    trees: 5, limbs: 8, poles: 4, posts: 5, stakes: 10, straw: 420, arcs: 3, railings: 16, gashes: 8, leaves: 50,
  },
  high: {
    photos: 1024, rooms: true, cracks: 1024,
    nearShadow: 1024, fineSurroundings: true, farShadow: 2048, farShadowStep: 0.18, reflections: 256, reflectionInterval: 3, planarReflection: 512, bloom: true,
    lampMap: 1024, bounceSpots: 128, bounceRays: 48, drops: 2200, tufts: 9000, waves: 256, puddles: 192, mud: 2048, shade: true, steady: false, air: 12, blur: 8, birds: 46,
    smoke: 420, debris: 30, rubble: 40, dice: 900, marks: 15000,
    trees: 12, limbs: 40, poles: 10, posts: 10, stakes: 26, straw: 1800, arcs: 7, railings: 40, gashes: 24, leaves: 170,
  },
};

const HANDHELD_COST: Record<Quality, Cost> = {
  low: {
    photos: 512, rooms: false, cracks: 256,
    nearShadow: 0, fineSurroundings: false, farShadow: 1024, farShadowStep: 0.16, reflections: 0, reflectionInterval: 6, planarReflection: 0, bloom: false,
    lampMap: 256, bounceSpots: 64, bounceRays: 24, drops: 320, tufts: 600, waves: 64, puddles: 64, mud: 0, shade: false, steady: false, air: 0, blur: 0, birds: 10,
    smoke: 80, debris: 6, rubble: 10, dice: 80, marks: 2500,
    trees: 4, limbs: 6, poles: 4, posts: 4, stakes: 8, straw: 240, arcs: 2, railings: 12, gashes: 6, leaves: 30,
  },
  high: {
    ...COST.high,
    photos: 512,
    mud: 0,
    shade: false,
    steady: false,
    air: 6,
    blur: 4,
    tufts: 2400,
    farShadow: 1024,
    nearShadow: 512,
    bounceSpots: 64,
    bounceRays: 32,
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

/** The view behind the car was drawn in this frame, see mirrors.ts: a side of the mirrored street can wait for the next one */
export function markMirrorFrame(): void {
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
/** What screens can do, pictures a second */
const SCREENS = [60, 75, 90, 100, 120, 144, 165, 240];
/** Share of the time between two refreshes the graphics chip may take */
const FILL = 0.85;
/** More than 60 pictures a second are worth this much of the sharpness, and no more */
const FOR_SPEED = 0.72;

/**
 * Trades sharpness for speed. Where the browser tells how long the graphics chip worked, the right sharpness is simply
 * worked out, for whatever the screen can show. Elsewhere, whether there is time to spare cannot be seen on a screen
 * that waits for its next refresh, so a sharper picture is tried now and then, and more rarely each time it proves too much.
 */
export class Sharpness {
  private average = 1000 / 60;
  private chip = 0;
  private since = 0;
  private retry = RETRY;
  private tried = false;
  private readonly hits = SCREENS.map(() => 0);
  private screen = 0;

  constructor(
    public ratio: number,
    private readonly least: number,
    private readonly most: number,
    private readonly handheld = false,
  ) {}

  /** Whether fewer dots would not help any more */
  get spent() { return this.ratio <= this.least || (this.chip > 0 && this.chip < this.average * 0.6); }
  /** Pictures a second the screen was seen to show */
  get refresh() { return SCREENS[this.screen]; }

  /** @param ms since the frame before. @param chip ms the graphics chip worked, if known. @returns whether `ratio` has changed */
  frame(ms: number, chip = 0) {
    if (ms <= 0 || ms >= 250) return false;
    this.learn(ms);
    if (this.most <= this.least) return false;
    this.average += (ms - this.average) * 0.1;
    if (chip > 0) this.chip = this.chip ? this.chip + (chip - this.chip) * 0.12 : chip;
    this.since += ms / 1000;
    if (this.chip > 0) return this.work();
    const crawling = this.average > FAR_TOO_SLOW;
    const pause = this.handheld ? 1 : PAUSE;
    if (this.since < (crawling ? pause / 2 : pause)) return false;
    const slow = this.ratio > this.most * FOR_SPEED ? Math.min(TOO_SLOW, 1150 / this.refresh) : TOO_SLOW;
    if (this.average > slow) {
      if (this.ratio <= this.least) return false;
      // The last try was too much
      if (this.tried && this.since < RETRY) this.retry = Math.min(RETRY_MOST, this.retry * 2);
      return this.change(crawling ? -0.5 : -0.25);
    }
    // Clearly fast, or fast enough for long
    if (this.ratio < this.most && (this.average < slow * 0.63 || (this.average < slow * 0.95 && this.since > this.retry))) return this.change(0.25);
    return false;
  }

  /** The time between refreshes of the screen, measured while nothing was drawn, ms */
  watch(ms: number) {
    const rate = 1000 / ms;
    for (let i = 0; i < SCREENS.length; i++) if (rate > SCREENS[i] * 0.94) this.screen = i;
  }

  /** A few frames as short as that only come from a screen that fast */
  private learn(ms: number) {
    for (let i = this.screen + 1; i < SCREENS.length; i++) {
      if (Math.abs(ms * SCREENS[i] / 1000 - 1) < 0.04 && ++this.hits[i] >= 12) this.screen = i;
    }
  }

  private work() {
    if (this.since < 0.8) return false;
    const fits = (rate: number) => this.ratio * Math.sqrt((1000 / rate) * FILL / this.chip);
    let want = fits(this.refresh);
    const enough = this.most * FOR_SPEED;
    if (want < enough) want = Math.max(Math.min(enough, fits(60)), want);
    want = Math.min(this.most, Math.max(this.least, want));
    // Down at once, up slowly: a picture that keeps changing is worse than one a little too coarse
    if (want < this.ratio * 0.95 || (this.since > 3 && want > this.ratio * 1.06)) {
      const before = this.ratio;
      this.change((want > before ? (want - before) * 0.6 : want - before) || 0);
      this.chip *= (this.ratio / before) ** 2;
      return this.ratio !== before;
    }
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
  /** 0: everything there is. 1: no blades of grass, no light in the air, no darker corners. 2: nothing new mirrored in the car. 3: neither birds nor spray */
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
