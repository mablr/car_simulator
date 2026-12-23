import type { Obstacle } from '../physics/obstacles';
import type { Vehicle } from '../physics/vehicle';

export type StuntKind = 'drift' | 'speed' | 'airtime' | 'nearmiss' | 'smash' | 'sideflip';

type FlightVehicle = Vehicle & {
  flying?: boolean;
  altitude?: number;
  sideflipCount?: number;
};

export interface ScorePopup {
  /** Monotonically increasing id so HUD can diff without allocations */
  id: number;
  kind: StuntKind | 'bank' | 'break';
  label: string;
  points: number;
  age: number;
  duration: number;
}

export interface ScoreSnapshot {
  /** Banked Cyberpunk Edds (€$), persisted in localStorage */
  totalEdds: number;
  /** Highest single banked combo (€$), persisted in localStorage */
  bestCombo: number;
  /** Unbanked combo base points (before multiplier) */
  comboPoints: number;
  /** Active multiplier: 1, 2, 3, 4, 5, or 8 */
  multiplier: number;
  /** Tier index 0..5 */
  multiplierTier: number;
  /** Seconds remaining before current combo banks (0 when idle) */
  comboTimer: number;
  /** Normalized 0..1 remaining combo hold bar */
  comboTimerRatio: number;
  /** Current live combo value = Math.round(comboPoints * multiplier) */
  liveTotal: number;
  /** Active primary stunt label ('' when idle) */
  activeLabel: string;
  /** Active primary stunt kind (null when idle) */
  activeKind: StuntKind | null;
  /** True on the exact update frame a combo banked */
  justBanked: boolean;
  /** Amount banked on this frame (0 if !justBanked) */
  lastBankedAmount: number;
  /** True on the exact update frame a hard crash broke the active combo */
  justBroken: boolean;
  /** True on the exact update frame a multiplier tier or major stunt milestone fired */
  justMilestone: boolean;
  /** Pre-allocated popup ring entries; read indices 0 .. popupCount - 1 */
  readonly popups: readonly ScorePopup[];
  popupCount: number;
}

const STORAGE_EDDS_KEY = 'cyber2077_total_edds_v1';
const STORAGE_BEST_KEY = 'cyber2077_best_combo_v1';

const COMBO_HOLD_TIME = 2.2;
const HARD_CRASH_G = 14;
const SMASH_MIN_G = 1.6;

const MULTIPLIERS = [1, 2, 3, 4, 5, 8] as const;
const TIER_THRESHOLDS = [0, 500, 1500, 3200, 5500, 9000] as const;

const MAX_POPUPS = 6;
const POPUP_DURATION = 1.65;
const RECENT_OBS_CAP = 8;

function readStorageNumber(key: string): number {
  try {
    if (typeof localStorage === 'undefined') return 0;
    const raw = localStorage.getItem(key);
    if (!raw) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function writeStorageNumber(key: string, value: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, String(Math.floor(value)));
  } catch {
    // Ignore quota/private-mode errors
  }
}

/** Shortest XZ clearance from car center to obstacle surface, metres (zero-alloc) */
function obstacleSurfaceDistXZ(o: Obstacle, px: number, pz: number): number {
  const dx = px - o.position.x;
  const dz = pz - o.position.z;
  if (!o.isBox) {
    return Math.hypot(dx, dz) - o.hx;
  }
  const q = o.rotation;
  const yy = 2 * q.y * q.y;
  const wy = 2 * q.w * q.y;
  const c = 1 - yy;
  // Project (dx, dz) into obstacle local XZ
  const lx = c * dx - wy * dz;
  const lz = wy * dx + c * dz;
  const ex = Math.abs(lx) - o.hx;
  const ez = Math.abs(lz) - o.hz;
  const ox = ex > 0 ? ex : 0;
  const oz = ez > 0 ? ez : 0;
  return Math.hypot(ox, oz);
}

/**
 * Cyberpunk 2077 Style Combo & Rep Engine.
 * Tracks Drift, Hyper Speed / Overdrive, Airtime / Mega Jump, Near Miss, and Cyber Smash
 * with 100% zero per-frame heap allocations, nitro refills, crash-break risk/reward, and localStorage persistence.
 */
export class ScoreSystem {
  readonly snapshot: ScoreSnapshot;

  private readonly _popupPool: ScorePopup[];
  private readonly _activePopups: ScorePopup[] = [];
  private _nextPopupId = 1;

  // Zero-alloc obstacle query & deduplication ring buffers
  private readonly _nearBuf: Obstacle[] = [];
  private readonly _recentNear: (Obstacle | null)[] = new Array<Obstacle | null>(RECENT_OBS_CAP).fill(null);
  private _recentNearCursor = 0;
  private readonly _recentSmash: (Obstacle | null)[] = new Array<Obstacle | null>(RECENT_OBS_CAP).fill(null);
  private _recentSmashCursor = 0;

  // Live stunt accumulators & cooldowns
  private _driftAccum = 0;
  private _driftWasGravel = false;
  private _speedStreakTime = 0;
  private _peakAirTime = 0;
  private _nearMissCooldown = 0;
  private _smashCooldown = 0;
  private _crashGrace = 0;
  private _prevSpeed = 0;
  private _lastPeakG = 0;
  private _lastCrashX = NaN;
  private _lastCrashZ = NaN;
  private _lastSideflipCount = 0;
  private _syncSideflip = false;
  private _initialized = false;

  constructor(loadPersisted = true) {
    this._popupPool = Array.from({ length: MAX_POPUPS }, () => ({
      id: 0,
      kind: 'drift',
      label: '',
      points: 0,
      age: 0,
      duration: POPUP_DURATION,
    }));

    const totalEdds = loadPersisted ? readStorageNumber(STORAGE_EDDS_KEY) : 0;
    const bestCombo = loadPersisted ? readStorageNumber(STORAGE_BEST_KEY) : 0;

    this.snapshot = {
      totalEdds,
      bestCombo,
      comboPoints: 0,
      multiplier: 1,
      multiplierTier: 0,
      comboTimer: 0,
      comboTimerRatio: 0,
      liveTotal: 0,
      activeLabel: '',
      activeKind: null,
      justBanked: false,
      lastBankedAmount: 0,
      justBroken: false,
      justMilestone: false,
      popups: this._activePopups,
      popupCount: 0,
    };
  }

  getSnapshot(): ScoreSnapshot {
    return this.snapshot;
  }

  /** Clear unbanked combo & transient timers (e.g. on car teleport or restart) while keeping banked €$. */
  resetCombo(): void {
    const s = this.snapshot;
    s.comboPoints = 0;
    s.multiplier = 1;
    s.multiplierTier = 0;
    s.comboTimer = 0;
    s.comboTimerRatio = 0;
    s.liveTotal = 0;
    s.activeLabel = '';
    s.activeKind = null;
    s.justBanked = false;
    s.lastBankedAmount = 0;
    s.justBroken = false;
    s.justMilestone = false;
    this._driftAccum = 0;
    this._driftWasGravel = false;
    this._speedStreakTime = 0;
    this._peakAirTime = 0;
    this._nearMissCooldown = 0;
    this._smashCooldown = 0;
    this._crashGrace = 0;
    this._syncSideflip = true;
    this._initialized = false;
  }

  /** Directly award a discrete bonus (e.g. race completion payout) straight into the active combo or bank. */
  awardBonus(label: string, points: number, kind: StuntKind | 'bank' = 'speed', directBank = false): void {
    if (points <= 0) return;
    const s = this.snapshot;
    if (directBank) {
      const rounded = Math.round(points);
      s.totalEdds += rounded;
      if (rounded > s.bestCombo) s.bestCombo = rounded;
      writeStorageNumber(STORAGE_EDDS_KEY, s.totalEdds);
      writeStorageNumber(STORAGE_BEST_KEY, s.bestCombo);
      s.justBanked = true;
      s.lastBankedAmount = rounded;
      this.pushPopup('bank', label, rounded, 2.0);
      return;
    }
    this.addComboPoints(points, kind === 'bank' ? 'speed' : kind, label);
    this.pushPopup(kind, label, Math.round(points), POPUP_DURATION);
  }

  /**
   * Advance style scoring for this frame. Zero heap allocations.
   * Call BEFORE zeroing `car.crash.frameG`, or pass `frameG` explicitly as the 3rd argument.
   */
  update(car: Vehicle, dt: number, impactG?: number): ScoreSnapshot {
    const s = this.snapshot;
    s.justBanked = false;
    s.lastBankedAmount = 0;
    s.justBroken = false;
    s.justMilestone = false;

    if (dt <= 0) return s;

    // 1. Age and prune active popups in-place (zero allocations)
    const active = this._activePopups;
    let write = 0;
    for (let i = 0; i < active.length; i++) {
      const p = active[i];
      p.age += dt;
      if (p.age < p.duration) active[write++] = p;
    }
    active.length = write;
    s.popupCount = write;

    // 2. Cooldowns
    if (this._nearMissCooldown > 0) this._nearMissCooldown = Math.max(0, this._nearMissCooldown - dt);
    if (this._smashCooldown > 0) this._smashCooldown = Math.max(0, this._smashCooldown - dt);
    if (this._crashGrace > 0) this._crashGrace = Math.max(0, this._crashGrace - dt);

    const speed = car.speed;
    const fcar = car as FlightVehicle;
    const sideflipCount = fcar.sideflipCount ?? 0;
    if (!this._initialized) {
      this._prevSpeed = speed;
      this._lastPeakG = car.crash.peakG;
      this._lastCrashX = car.crash.point.x;
      this._lastCrashZ = car.crash.point.z;
      this._initialized = true;
    }
    if (this._syncSideflip || sideflipCount < this._lastSideflipCount) {
      this._lastSideflipCount = sideflipCount;
      this._syncSideflip = false;
    }

    // 3. Detect frame impact G (supports either explicit impactG, live frameG, or peakG edge change)
    let frameG = impactG !== undefined ? impactG : car.crash.frameG;
    if (frameG <= 0) {
      const peakG = car.crash.peakG;
      const cx = car.crash.point.x;
      const cz = car.crash.point.z;
      if (peakG > 0 && (peakG !== this._lastPeakG || cx !== this._lastCrashX || cz !== this._lastCrashZ)) {
        frameG = peakG;
      }
    }
    this._lastPeakG = car.crash.peakG;
    this._lastCrashX = car.crash.point.x;
    this._lastCrashZ = car.crash.point.z;

    const speedLoss = this._prevSpeed - speed;
    this._prevSpeed = speed;

    // 4. Hard crash check — breaks unbanked combo!
    if (frameG > HARD_CRASH_G) {
      this._crashGrace = 0.85;
      this._driftAccum = 0;
      this._driftWasGravel = false;
      this._speedStreakTime = 0;
      this._peakAirTime = 0;
      if (s.comboPoints > 0) {
        const lost = Math.round(s.comboPoints * s.multiplier);
        s.comboPoints = 0;
        s.multiplier = 1;
        s.multiplierTier = 0;
        s.comboTimer = 0;
        s.comboTimerRatio = 0;
        s.liveTotal = 0;
        s.activeLabel = '';
        s.activeKind = null;
        s.justBroken = true;
        this.pushPopup('break', 'COMBO BROKEN', -lost, 1.85);
      }
      return s;
    }

    // 5. Compute grounded / airborne state & 360° SIDEFLIP / AERIAL ROLL scoring
    const isFlying = Boolean(fcar.flying);
    const airTime = isFlying ? 0 : car.airborneTime;
    if (isFlying) this._peakAirTime = 0;
    let stuntActiveThisFrame = false;

    if (sideflipCount > this._lastSideflipCount) {
      const flips = sideflipCount - this._lastSideflipCount;
      this._lastSideflipCount = sideflipCount;
      const isAerial = isFlying || car.airborneTime > 0.35 || (fcar.altitude ?? 0) > 2.5;
      const pts = (isAerial ? 800 : 600) * flips;
      const label = isAerial ? 'AERIAL ROLL' : 'SIDEFLIP';
      const prevTier = s.multiplierTier;
      this.addComboPoints(pts, 'sideflip', label);
      if (s.multiplierTier === prevTier && s.multiplierTier + 1 < MULTIPLIERS.length) {
        s.multiplierTier++;
        s.multiplier = MULTIPLIERS[s.multiplierTier];
        s.liveTotal = Math.round(s.comboPoints * s.multiplier);
      }
      s.justMilestone = true;
      stuntActiveThisFrame = true;
      this.pushPopup('sideflip', label, pts, 1.8);
      car.addNitro(0.18 * flips);
    }

    // 6. AIRTIME / MEGA JUMP
    if (airTime > 0) {
      if (airTime > this._peakAirTime) this._peakAirTime = airTime;
      if (airTime > 0.22) {
        stuntActiveThisFrame = true;
        this.addComboPoints(95 * dt, 'airtime', airTime >= 0.95 ? 'MEGA JUMP' : 'AIRTIME');
        car.addNitro(0.055 * dt);
      }
    } else if (this._peakAirTime > 0) {
      const landedAir = this._peakAirTime;
      this._peakAirTime = 0;
      if (landedAir > 0.35 && this._crashGrace <= 0) {
        stuntActiveThisFrame = true;
        if (landedAir >= 0.95) {
          const pts = Math.round(1200 + (landedAir - 0.95) * 600);
          this.addComboPoints(pts, 'airtime', 'MEGA JUMP');
          this.pushPopup('airtime', 'MEGA JUMP', pts, 1.9);
          car.addNitro(0.30);
          s.justMilestone = true;
        } else {
          const pts = Math.round(450 + (landedAir - 0.35) * 550);
          this.addComboPoints(pts, 'airtime', 'AIRTIME');
          this.pushPopup('airtime', 'AIRTIME', pts, POPUP_DURATION);
          car.addNitro(0.18);
          s.justMilestone = true;
        }
      }
    }

    // 7. DRIFT (with ×1.25 WRC GRAVEL DRIFT score & extra nitro bonus on loose dirt/gravel)
    const driftIntensity = car.driftIntensity;
    if (airTime === 0 && driftIntensity > 0.22 && speed > 7) {
      stuntActiveThisFrame = true;
      const onDirt = car.surfaceKind === 'dirt';
      if (onDirt) this._driftWasGravel = true;
      const driftLabel = onDirt ? 'GRAVEL DRIFT' : 'DRIFT';
      const gravelBonus = onDirt ? 1.25 : 1;
      const speedScale = 0.72 + 0.35 * Math.min(speed / 32, 1.6);
      const pts = (145 + 275 * driftIntensity) * speedScale * gravelBonus * dt;
      this.addComboPoints(pts, 'drift', driftLabel);
      car.addNitro((onDirt ? 0.125 : 0.09) * driftIntensity * dt);
      this._driftAccum += pts;
      if (this._driftAccum >= 420) {
        const chunk = Math.round(this._driftAccum);
        this._driftAccum = 0;
        const popLabel = this._driftWasGravel ? 'GRAVEL DRIFT' : 'DRIFT';
        this._driftWasGravel = onDirt;
        this.pushPopup('drift', popLabel, chunk, 1.35);
      }
    } else if (this._driftAccum > 0) {
      if (this._driftAccum >= 180) {
        this.pushPopup('drift', this._driftWasGravel ? 'GRAVEL DRIFT' : 'DRIFT', Math.round(this._driftAccum), 1.3);
      }
      this._driftAccum = 0;
      this._driftWasGravel = false;
    }

    // 8. HYPER SPEED (>150 km/h = 41.7 m/s) & OVERDRIVE (>220 km/h = 61.1 m/s)
    if (airTime === 0 && speed > 41.7) {
      stuntActiveThisFrame = true;
      const isOverdrive = speed > 61.1;
      const rate = isOverdrive ? 185 : 90;
      const label = isOverdrive ? 'OVERDRIVE' : 'HYPER SPEED';
      this.addComboPoints(rate * dt, 'speed', label);
      if (!car.boosting) {
        car.addNitro((isOverdrive ? 0.04 : 0.022) * dt);
      }
      this._speedStreakTime += dt;
      if (this._speedStreakTime >= 2.4) {
        this._speedStreakTime = 0;
        this.pushPopup('speed', label, isOverdrive ? 450 : 220, 1.4);
      }
    } else {
      this._speedStreakTime = 0;
    }

    // 9. CYBER SMASH (light prop smash via low-speed-loss impact or freshly awakened movable prop)
    let smashedThisFrame = false;
    if (
      this._smashCooldown <= 0 &&
      this._crashGrace <= 0 &&
      frameG >= SMASH_MIN_G &&
      frameG <= HARD_CRASH_G &&
      speed > 5.5 &&
      speedLoss < 5.0
    ) {
      smashedThisFrame = true;
      stuntActiveThisFrame = true;
      this._smashCooldown = 0.55;
      this.addComboPoints(150, 'smash', 'CYBER SMASH');
      this.pushPopup('smash', 'CYBER SMASH', 150, POPUP_DURATION);
      car.addNitro(0.08);
    }

    // 10. NEAR MISS & movable SMASH scan via zero-alloc obstacles.nearInto()
    if (this._crashGrace <= 0 && speed > 6 && car.obstacles.items.length > 0) {
      const px = car.position.x;
      const py = car.position.y;
      const pz = car.position.z;
      const near = car.obstacles.nearInto(px, pz, 4.8, this._nearBuf);
      const canNearMiss = speed > 18 && frameG < 1.5 && this._nearMissCooldown <= 0;
      const canMovableSmash = !smashedThisFrame && this._smashCooldown <= 0;

      for (let i = 0; i < near.length; i++) {
        const o = near[i];
        if (o.broken) continue;
        if (Math.abs(o.position.y - py) > o.hy + 1.8) continue;

        if (o.movable && o.awake) {
          if (canMovableSmash && !this.hasRecent(this._recentSmash, o)) {
            const dist = obstacleSurfaceDistXZ(o, px, pz);
            if (dist < 3.6) {
              this.remember(this._recentSmash, o, true);
              smashedThisFrame = true;
              stuntActiveThisFrame = true;
              this._smashCooldown = 0.55;
              this.addComboPoints(150, 'smash', 'CYBER SMASH');
              this.pushPopup('smash', 'CYBER SMASH', 150, POPUP_DURATION);
              car.addNitro(0.08);
            }
          }
          continue;
        }

        if (canNearMiss && !this.hasRecent(this._recentNear, o)) {
          // Subtract approximate lateral car half-width (~1.05 m) from surface distance
          const clearance = obstacleSurfaceDistXZ(o, px, pz) - 1.05;
          if (clearance > 0.05 && clearance < 2.6) {
            this.remember(this._recentNear, o, false);
            stuntActiveThisFrame = true;
            this._nearMissCooldown = 0.55;
            const pts = speed > 38 ? 350 : 250;
            this.addComboPoints(pts, 'nearmiss', 'NEAR MISS');
            this.pushPopup('nearmiss', 'NEAR MISS', pts, POPUP_DURATION);
            car.addNitro(0.12);
            break;
          }
        }
      }
    }

    // 11. Combo timer countdown & clean banking
    if (s.comboPoints > 0) {
      if (stuntActiveThisFrame) {
        s.comboTimer = COMBO_HOLD_TIME;
      } else {
        s.comboTimer -= dt;
        if (s.comboTimer <= 0) {
          const banked = Math.round(s.comboPoints * s.multiplier);
          s.totalEdds += banked;
          if (banked > s.bestCombo) s.bestCombo = banked;
          writeStorageNumber(STORAGE_EDDS_KEY, s.totalEdds);
          writeStorageNumber(STORAGE_BEST_KEY, s.bestCombo);
          s.justBanked = true;
          s.lastBankedAmount = banked;
          s.comboPoints = 0;
          s.multiplier = 1;
          s.multiplierTier = 0;
          s.comboTimer = 0;
          s.comboTimerRatio = 0;
          s.liveTotal = 0;
          s.activeLabel = '';
          s.activeKind = null;
          this.pushPopup('bank', 'BANKED', banked, 1.85);
          return s;
        }
      }
      s.comboTimerRatio = s.comboTimer / COMBO_HOLD_TIME;
      s.liveTotal = Math.round(s.comboPoints * s.multiplier);
    } else {
      s.comboTimer = 0;
      s.comboTimerRatio = 0;
      s.liveTotal = 0;
    }

    return s;
  }

  private addComboPoints(points: number, kind: StuntKind, label: string): void {
    const s = this.snapshot;
    s.comboPoints += points;
    s.comboTimer = COMBO_HOLD_TIME;
    s.activeKind = kind;
    s.activeLabel = label;

    let tier = s.multiplierTier;
    while (tier + 1 < TIER_THRESHOLDS.length && s.comboPoints >= TIER_THRESHOLDS[tier + 1]) {
      tier++;
    }
    if (tier > s.multiplierTier) {
      s.multiplierTier = tier;
      s.multiplier = MULTIPLIERS[tier];
      s.justMilestone = true;
    }
    s.liveTotal = Math.round(s.comboPoints * s.multiplier);
  }

  private pushPopup(kind: ScorePopup['kind'], label: string, points: number, duration: number): void {
    const active = this._activePopups;
    let slot: ScorePopup | undefined;

    // Pick a free pool entry not currently in activePopups
    for (let i = 0; i < MAX_POPUPS; i++) {
      const candidate = this._popupPool[i];
      let inUse = false;
      for (let j = 0; j < active.length; j++) {
        if (active[j] === candidate) {
          inUse = true;
          break;
        }
      }
      if (!inUse) {
        slot = candidate;
        break;
      }
    }

    // If full, evict oldest (index 0) and shift references in-place
    if (!slot) {
      slot = active[0];
      for (let i = 1; i < active.length; i++) active[i - 1] = active[i];
      active.length = active.length - 1;
    }

    slot.id = this._nextPopupId++;
    slot.kind = kind;
    slot.label = label;
    slot.points = points;
    slot.age = 0;
    slot.duration = duration;
    active[active.length] = slot;
    this.snapshot.popupCount = active.length;
  }

  private hasRecent(ring: (Obstacle | null)[], obs: Obstacle): boolean {
    for (let i = 0; i < ring.length; i++) {
      if (ring[i] === obs) return true;
    }
    return false;
  }

  private remember(ring: (Obstacle | null)[], obs: Obstacle, isSmash: boolean): void {
    if (isSmash) {
      ring[this._recentSmashCursor] = obs;
      this._recentSmashCursor = (this._recentSmashCursor + 1) % ring.length;
    } else {
      ring[this._recentNearCursor] = obs;
      this._recentNearCursor = (this._recentNearCursor + 1) % ring.length;
    }
  }
}
