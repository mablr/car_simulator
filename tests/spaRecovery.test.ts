import { describe, expect, it } from 'vitest';
import { SPA_SCENERY_DATA } from '../src/world/spaSceneryData';
import {
  findNearestSpaTrackPose,
  SPA_CP_LOOP_INDICES,
  SPA_TRACK_MAP,
} from '../src/multiplayer/spaRecovery';
import {
  computeTrackMapTransform,
  projectTrackPoint,
} from '../src/ui/minimap';

function angleDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

describe('Spa multiplayer track recovery', () => {
  it('recovers off-track cars across all Spa sectors onto the centerline facing forward', () => {
    const loop = SPA_SCENERY_DATA.trackLoop;
    const sampleIndices = [15, 24, 50, 85, 120, 155, 190, 225, 255, 275];

    for (let cp = 0; cp < sampleIndices.length; cp++) {
      const idx = sampleIndices[cp];
      const [ax, az] = loop[idx];
      const [bx, bz] = loop[(idx + 1) % loop.length];
      const segHeading = Math.atan2(bx - ax, bz - az);
      // Offset 14 m laterally into the gravel/grass beside the track
      const nx = Math.cos(segHeading);
      const nz = -Math.sin(segHeading);
      const offX = (ax + bx) * 0.5 + nx * 14;
      const offZ = (az + bz) * 0.5 + nz * 14;

      const pose = findNearestSpaTrackPose(offX, offZ, Math.min(cp, 9));
      expect(Math.hypot(pose.x - (ax + bx) * 0.5, pose.z - (az + bz) * 0.5)).toBeLessThan(8);
      expect(angleDiff(pose.heading, segHeading)).toBeLessThan(0.35);
    }
  });

  it('constrains recovery to the active checkpoint leg near hairpins so players cannot skip ahead', () => {
    const loop = SPA_SCENERY_DATA.trackLoop;
    // Near Start/Finish & La Source (cp = 0, indices ~15..24): even if offset toward the exit leg (~32),
    // checkpoint 0 keeps the car inside the cp=0 leg window rather than jumping to Bus Stop (idx 275) or Pouhon.
    const [sx, sz] = loop[SPA_CP_LOOP_INDICES[0]];
    const pose = findNearestSpaTrackPose(sx - 18, sz + 12, 0);
    // Must stay near Start/Finish / La Source (within ~35 indices of 15)
    const distIdx = Math.min(
      Math.abs(pose.loopIndex - 15),
      loop.length - Math.abs(pose.loopIndex - 15),
    );
    expect(distIdx).toBeLessThanOrEqual(35);
  });

  it('falls back safely to Start/Finish on non-finite coordinates', () => {
    const sf = SPA_SCENERY_DATA.startFinish;
    const pose = findNearestSpaTrackPose(Number.NaN, Number.POSITIVE_INFINITY, 2);
    expect(pose.x).toBe(sf.x);
    expect(pose.z).toBe(sf.z);
    expect(pose.heading).toBe(sf.heading);
  });

  it('fits the entire 7 km Spa track loop and all player positions inside both desktop and mobile minimaps', () => {
    for (const size of [208, 110]) {
      const tr = computeTrackMapTransform(SPA_TRACK_MAP.loop, size, size, 0.12);
      expect(tr.scale).toBeGreaterThan(0);

      for (const [x, z] of SPA_TRACK_MAP.loop) {
        const pt = projectTrackPoint(x, z, tr);
        expect(pt.x).toBeGreaterThanOrEqual(8);
        expect(pt.x).toBeLessThanOrEqual(size - 8);
        expect(pt.y).toBeGreaterThanOrEqual(8);
        expect(pt.y).toBeLessThanOrEqual(size - 8);
      }

      // North-up orientation: +Z maps toward top (smaller y), +X maps toward left (smaller x)
      const south = projectTrackPoint(tr.mx, tr.mz - 200, tr);
      const north = projectTrackPoint(tr.mx, tr.mz + 200, tr);
      const east = projectTrackPoint(tr.mx - 200, tr.mz, tr);
      const west = projectTrackPoint(tr.mx + 200, tr.mz, tr);
      expect(north.y).toBeLessThan(south.y);
      expect(west.x).toBeLessThan(east.x);
    }
  });
});
