/**
 * Authoritative Circuit de Spa-Francorchamps geometry for server-side
 * F1 Grand Prix starting grid, checkpoint anti-cheat, and lap progress.
 * Coordinates match src/world/spaSceneryData.ts exactly.
 */

export const SPA_START_FINISH = Object.freeze({
  x: 251.56,
  z: 810.97,
  heading: 0.515,
  width: 13.5,
});

export const SPA_GRID_SLOTS = Object.freeze([
  Object.freeze({ x: 245.27, z: 805.34, heading: 0.515 }),
  Object.freeze({ x: 246.03, z: 795.72, heading: 0.515 }),
  Object.freeze({ x: 237.39, z: 791.42, heading: 0.515 }),
  Object.freeze({ x: 238.12, z: 781.79, heading: 0.522 }),
  Object.freeze({ x: 229.44, z: 777.56, heading: 0.524 }),
  Object.freeze({ x: 230.11, z: 767.93, heading: 0.524 }),
  Object.freeze({ x: 221.43, z: 763.71, heading: 0.524 }),
  Object.freeze({ x: 222.1, z: 754.08, heading: 0.524 }),
  Object.freeze({ x: 213.42, z: 749.85, heading: 0.524 }),
  Object.freeze({ x: 214.1, z: 740.23, heading: 0.524 }),
  Object.freeze({ x: 205.42, z: 736, heading: 0.524 }),
  Object.freeze({ x: 206.09, z: 726.37, heading: 0.524 }),
  Object.freeze({ x: 197.41, z: 722.15, heading: 0.524 }),
  Object.freeze({ x: 198.08, z: 712.52, heading: 0.524 }),
  Object.freeze({ x: 189.41, z: 708.3, heading: 0.524 }),
  Object.freeze({ x: 190.08, z: 698.67, heading: 0.524 }),
  Object.freeze({ x: 181.4, z: 694.44, heading: 0.524 }),
  Object.freeze({ x: 182.07, z: 684.81, heading: 0.524 }),
  Object.freeze({ x: 173.39, z: 680.58, heading: 0.521 }),
  Object.freeze({ x: 174.13, z: 670.95, heading: 0.516 }),
]);

/**
 * 9 ordered checkpoints sampled forward along SPA_SCENERY_DATA.trackLoop (280 pts)
 * starting from Start/Finish at idx = 15:
 *   24 (La Source) -> 50 (Eau Rouge/Raidillon) -> 85 (Kemmel) -> 120 (Les Combes)
 *   -> 155 (Bruxelles) -> 190 (Pouhon) -> 225 (Campus) -> 255 (Stavelot/Blanchimont)
 *   -> 275 (Bus Stop) -> Start/Finish (idx = 15)
 */
export const SPA_CHECKPOINTS = Object.freeze([
  Object.freeze({ index: 24, name: 'La Source', x: 361.17, z: 1004.02 }),
  Object.freeze({ index: 50, name: 'Eau Rouge', x: -112.67, z: 642.56 }),
  Object.freeze({ index: 85, name: 'Kemmel', x: -501.93, z: -116.1 }),
  Object.freeze({ index: 120, name: 'Les Combes', x: -520.11, z: -903.13 }),
  Object.freeze({ index: 155, name: 'Bruxelles', x: -332.7, z: -524.38 }),
  Object.freeze({ index: 190, name: 'Pouhon', x: 140.42, z: -730.74 }),
  Object.freeze({ index: 225, name: 'Campus', x: 558.57, z: -587.67 }),
  Object.freeze({ index: 255, name: 'Blanchimont', x: 40.84, z: -77.7 }),
  Object.freeze({ index: 275, name: 'Bus Stop', x: 141.49, z: 403.37 }),
]);

export const CHECKPOINT_RADIUS = 48;
export const FINISH_RADIUS = 28;
export const MIN_CHECKPOINTS_FOR_FINISH = 7;

export function advanceCheckpoint(x, z, currentCp = 0) {
  let cp = Math.max(0, Math.min(SPA_CHECKPOINTS.length, Math.floor(Number(currentCp) || 0)));
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return { checkpoint: cp, finished: false };
  }

  if (cp < SPA_CHECKPOINTS.length) {
    const target = SPA_CHECKPOINTS[cp];
    if (Math.hypot(x - target.x, z - target.z) <= CHECKPOINT_RADIUS) {
      cp += 1;
    }
  }

  if (cp >= MIN_CHECKPOINTS_FOR_FINISH) {
    const distToFinish = Math.hypot(x - SPA_START_FINISH.x, z - SPA_START_FINISH.z);
    if (distToFinish <= FINISH_RADIUS) {
      return { checkpoint: SPA_CHECKPOINTS.length, finished: true };
    }
  }

  return { checkpoint: cp, finished: false };
}

export function trackProgress(x, z, currentCp = 0) {
  const totalSegments = SPA_CHECKPOINTS.length + 1;
  const cp = Math.max(0, Math.min(totalSegments, Math.floor(Number(currentCp) || 0)));
  if (cp >= totalSegments) return 1;

  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return Math.min(0.9999, cp / totalSegments);
  }

  // On segment 0 (grid -> La Source), anchor origin at back of the 20-car grid so every
  // staggered grid slot P1..P20 has strictly decreasing positive progress toward La Source.
  const prev =
    cp === 0 ? SPA_GRID_SLOTS[SPA_GRID_SLOTS.length - 1] : SPA_CHECKPOINTS[cp - 1];
  const next = cp < SPA_CHECKPOINTS.length ? SPA_CHECKPOINTS[cp] : SPA_START_FINISH;
  const segLen = Math.hypot(next.x - prev.x, next.z - prev.z);
  const distToNext = Math.hypot(next.x - x, next.z - z);

  const frac = segLen > 1e-6 ? Math.max(0, Math.min(0.999, 1 - distToNext / segLen)) : 0;
  return Math.max(0, Math.min(0.9999, (cp + frac) / totalSegments));
}
