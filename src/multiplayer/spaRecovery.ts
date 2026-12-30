import { SPA_SCENERY_DATA } from '../world/spaSceneryData';

export interface SpaTrackPose {
  x: number;
  z: number;
  heading: number;
  distSq: number;
  loopIndex: number;
}

/**
 * Loop indices matching server/spaTrack.mjs (280-point closed Spa trackLoop):
 * Start/Finish (15) -> La Source (24) -> Eau Rouge (50) -> Kemmel (85) ->
 * Les Combes (120) -> Bruxelles (155) -> Pouhon (190) -> Campus (225) ->
 * Blanchimont (255) -> Bus Stop (275) -> Start/Finish (15).
 */
export const SPA_CP_LOOP_INDICES = [
  15, 24, 50, 85, 120, 155, 190, 225, 255, 275, 15,
] as const;

export const SPA_TRACK_MAP = {
  loop: SPA_SCENERY_DATA.trackLoop,
  startFinish: SPA_SCENERY_DATA.startFinish,
} as const;

const LEG_PAD_BACK = 20;
const LEG_PAD_AHEAD = 15;
const MAX_LEG_DIST_SQ = 250 * 250;

function projectOnSegment(
  x: number,
  z: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  loopIndex: number,
): SpaTrackPose {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  let t = 0;
  if (lenSq > 1e-8) {
    t = ((x - ax) * dx + (z - az) * dz) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const px = ax + dx * t;
  const pz = az + dz * t;
  const rx = x - px;
  const rz = z - pz;
  return {
    x: px,
    z: pz,
    heading: Math.atan2(dx, dz),
    distSq: rx * rx + rz * rz,
    loopIndex,
  };
}

/**
 * Finds the nearest forward-facing centerline pose on Circuit de Spa-Francorchamps.
 * When `checkpoint` (0..9) is provided, searches the player's current track leg first
 * so hairpins (La Source, Bus Stop, Bruxelles) never snap across to an adjacent leg.
 */
export function findNearestSpaTrackPose(
  x: number,
  z: number,
  checkpoint?: number,
  trackLoop: readonly [number, number][] = SPA_SCENERY_DATA.trackLoop,
): SpaTrackPose {
  const sf = SPA_SCENERY_DATA.startFinish;
  const n = trackLoop.length;
  if (!Number.isFinite(x) || !Number.isFinite(z) || n < 2) {
    return {
      x: sf.x,
      z: sf.z,
      heading: sf.heading,
      distSq: 0,
      loopIndex: SPA_CP_LOOP_INDICES[0],
    };
  }

  // 1. Constrained search on the player's active checkpoint leg (anti-hairpin jump)
  if (
    typeof checkpoint === 'number' &&
    Number.isFinite(checkpoint) &&
    n >= 280
  ) {
    const cp = Math.max(0, Math.min(SPA_CP_LOOP_INDICES.length - 2, Math.floor(checkpoint)));
    const startIdx = SPA_CP_LOOP_INDICES[cp];
    const endIdx = SPA_CP_LOOP_INDICES[cp + 1];
    const legLen = (endIdx - startIdx + n) % n;
    const totalSpan = Math.min(n, legLen + LEG_PAD_BACK + LEG_PAD_AHEAD);
    const windowStart = (startIdx - LEG_PAD_BACK + n) % n;

    let bestLeg: SpaTrackPose | null = null;
    for (let step = 0; step < totalSpan; step++) {
      const i = (windowStart + step) % n;
      const a = trackLoop[i];
      const b = trackLoop[(i + 1) % n];
      const cand = projectOnSegment(x, z, a[0], a[1], b[0], b[1], i);
      if (!bestLeg || cand.distSq < bestLeg.distSq) {
        bestLeg = cand;
      }
    }

    if (bestLeg && bestLeg.distSq <= MAX_LEG_DIST_SQ) {
      return bestLeg;
    }
  }

  // 2. Global fallback across all closed trackLoop segments
  let best: SpaTrackPose | null = null;
  for (let i = 0; i < n; i++) {
    const a = trackLoop[i];
    const b = trackLoop[(i + 1) % n];
    const cand = projectOnSegment(x, z, a[0], a[1], b[0], b[1], i);
    if (!best || cand.distSq < best.distSq) {
      best = cand;
    }
  }

  return (
    best ?? {
      x: sf.x,
      z: sf.z,
      heading: sf.heading,
      distSq: 0,
      loopIndex: SPA_CP_LOOP_INDICES[0],
    }
  );
}
