import { Vector3 } from 'three';
import type { Obstacle, ObstacleSet } from '../physics/obstacles';

/** Half the length of the pieces in which a line is looked at, m */
const PIECE = 6;

/** Whether houses and walls leave the line between two points free. Trees, posts and cars let light past them. */
export function sightline(obstacles: ObstacleSet) {
  const near: Obstacle[] = [], turned = new Vector3(), way = new Vector3();
  const cuts = (o: Obstacle, from: Vector3, to: Vector3) => {
    const { x, y, z, w } = o.rotation;
    turned.subVectors(from, o.position);
    way.subVectors(to, from);
    // Into the axes of the box: turned back
    for (const v of [turned, way]) {
      const a = 2 * (z * v.y - y * v.z), b = 2 * (x * v.z - z * v.x), c = 2 * (y * v.x - x * v.y);
      v.set(v.x + w * a + (z * b - y * c), v.y + w * b + (x * c - z * a), v.z + w * c + (y * a - x * b));
    }
    let enter = 0, leave = 1;
    for (let i = 0; i < 3; i++) {
      const p = turned.getComponent(i), d = way.getComponent(i), half = i === 0 ? o.hx : i === 1 ? o.hy : o.hz;
      if (Math.abs(d) < 1e-9) {
        if (Math.abs(p) > half) return false;
        continue;
      }
      const a = (-half - p) / d, b = (half - p) / d;
      enter = Math.max(enter, Math.min(a, b));
      leave = Math.min(leave, Math.max(a, b));
      if (enter >= leave) return false;
    }
    return true;
  };
  return (from: Vector3, to: Vector3) => {
    const dx = to.x - from.x, dz = to.z - from.z, pieces = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (2 * PIECE)));
    for (let k = 0; k < pieces; k++) {
      const t = (k + 0.5) / pieces;
      obstacles.nearInto(from.x + dx * t, from.z + dz * t, PIECE, near);
      for (const o of near) if (o.isBox && !o.movable && cuts(o, from, to)) return false;
    }
    return true;
  };
}
