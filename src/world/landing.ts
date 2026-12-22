import { Vector3 } from 'three';
import type { GroundSample } from '../physics/ground';
import type { Obstacle, ObstacleSet } from '../physics/obstacles';
import type { World } from './kit';

export interface Pose { x: number; z: number; heading: number }

type Place = Pick<World, 'ground' | 'obstacles' | 'chart' | 'streets' | 'open'>;
type FastObstacles = ObstacleSet & { nearInto?(x: number, z: number, range: number, out: Obstacle[]): Obstacle[] };
type FastGround = World['ground'] & { sample(x: number, z: number, out?: GroundSample): GroundSample };

/** Half the car's length and width, with room to spare, m */
const [LONG, WIDE] = [2.35, 1.15];
const CAR_REACH = Math.hypot(LONG, WIDE);
/** Closer than this to a street, the car is lined up with it */
const SNAP = 8;

const _at = new Vector3();
const _sample: GroundSample = { height: 0, normal: new Vector3(0, 1, 0), grip: 1, drag: 1, kind: 'asphalt' };
const _near: Obstacle[] = [];

/** Whether the outline of the car at a pose overlaps an obstacle, seen from above and at the car's height */
function overlaps(o: Obstacle, x: number, z: number, s: number, c: number, floor: number) {
  const shape = o.shape;
  const hx = shape.kind === 'box' ? shape.half.x : shape.radius;
  const hy = shape.half instanceof Vector3 ? shape.half.y : shape.half;
  const hz = shape.kind === 'box' ? shape.half.z : shape.radius;
  if (Math.abs(o.position.y - floor - 0.8) > hy + 0.7) return false;
  const dx = o.position.x - x;
  const dz = o.position.z - z;
  if (shape.kind === 'cylinder') {
    const along = Math.abs(dx * s + dz * c) - LONG;
    const across = Math.abs(dx * c - dz * s) - WIDE;
    const ax = along > 0 ? along : 0;
    const az = across > 0 ? across : 0;
    return ax * ax + az * az < shape.radius * shape.radius;
  }
  // Rotated local X axis of obstacle projected onto XZ plane: applyQuaternion(q) to (1, 0, 0)
  const q = o.rotation;
  const qy = q.y, qz = q.z, qw = q.w, qx = q.x;
  let ax = 1 - 2 * (qy * qy + qz * qz);
  let az = 2 * (qx * qz - qw * qy);
  const inv = 1 / (Math.hypot(ax, az) || 1);
  ax *= inv;
  az *= inv;
  const bx = az;
  const bz = -ax;

  // SAT over the 4 separating axes: (s, c), (c, -s), (ax, az), (bx, bz)
  if (Math.abs(dx * s + dz * c) >= LONG + hx * Math.abs(ax * s + az * c) + hz * Math.abs(bx * s + bz * c)) return false;
  if (Math.abs(dx * c - dz * s) >= WIDE + hx * Math.abs(ax * c - az * s) + hz * Math.abs(bx * c - bz * s)) return false;
  if (Math.abs(dx * ax + dz * az) >= LONG * Math.abs(s * ax + c * az) + WIDE * Math.abs(c * ax - s * az) + hx) return false;
  if (Math.abs(dx * bx + dz * bz) >= LONG * Math.abs(s * bx + c * bz) + WIDE * Math.abs(c * bx - s * bz) + hz) return false;
  return true;
}

/** Whether the car fits at a pose, with firm ground under all of it */
export function fits(world: Place, pose: Pose, country = false) {
  return fitsXY(world, pose.x, pose.z, pose.heading, country);
}

function fitsXY(world: Place, x: number, z: number, heading: number, country = false) {
  const bounds = world.chart.bounds;
  const x0 = bounds[0], z0 = bounds[1], x1 = bounds[2], z1 = bounds[3];
  const s = Math.sin(heading), c = Math.cos(heading);
  const hasOpen = typeof world.open === 'function';
  for (let li = -1; li <= 1; li++) {
    const l = li * LONG;
    const sl = s * l, cl = c * l;
    for (let wi = -1; wi <= 1; wi += 2) {
      const w = wi * WIDE;
      const px = x + sl + c * w;
      const pz = z + cl - s * w;
      if (px < x0 || px > x1 || pz < z0 || pz > z1 || (hasOpen && !world.open!(px, pz, country))) return false;
    }
  }
  const floor = (world.ground as FastGround).sample(x, z, _sample).height;
  const obs = world.obstacles as FastObstacles;
  let nearby: Obstacle[];
  if (obs.nearInto) {
    _near.length = 0;
    nearby = obs.nearInto(x, z, CAR_REACH, _near);
  } else {
    _at.set(x, 0, z);
    nearby = obs.near(_at, CAR_REACH);
  }
  for (let i = 0; i < nearby.length; i++) {
    if (overlaps(nearby[i], x, z, s, c, floor)) return false;
  }
  return true;
}

const cellKey = (i: number, j: number) => (i + 1048576) * 2097152 + (j + 1048576);

/** Whether the car can get well away from a spot, rather than being shut in a yard. `shut` collects the yards found. */
function leadsOut(world: Place, from: Pose, shut: Set<number>) {
  const step = 2, enough = 1500;
  const seen = new Set<number>();
  const qI: number[] = [];
  const qJ: number[] = [];
  const fi = Math.floor(from.x / step), ci = Math.ceil(from.x / step);
  const fj = Math.floor(from.z / step), cj = Math.ceil(from.z / step);
  qI.push(fi, fi, ci, ci);
  qJ.push(fj, cj, fj, cj);
  const pi4 = Math.PI * 0.25;
  while (qI.length && seen.size < enough) {
    const i = qI.pop()!;
    const j = qJ.pop()!;
    const key = cellKey(i, j);
    if (shut.has(key)) return false;
    if (seen.has(key)) continue;
    const x = i * step, z = j * step;
    if (
      !fitsXY(world, x, z, 0, true) &&
      !fitsXY(world, x, z, pi4, true) &&
      !fitsXY(world, x, z, pi4 * 2, true) &&
      !fitsXY(world, x, z, pi4 * 3, true)
    ) continue;
    seen.add(key);
    qI.push(i + 1, i - 1, i, i);
    qJ.push(j, j, j + 1, j - 1);
  }
  if (seen.size >= enough) return true;
  for (const key of seen) shut.add(key);
  return false;
}

/**
 * Where to put the car for a point picked on the map: right there if it can drive away from there,
 * otherwise the closest spot on a street. Null if there is no room anywhere.
 */
export function landing(world: Place, x: number, z: number): Pose | null {
  if (!world.streets) {
    // Open ground: the point itself, or the first free spot around it
    for (let r = 0; r <= 40; r += 2) {
      for (let i = 0, n = Math.max(1, r * 3); i < n; i++) {
        const a = (i / n) * 2 * Math.PI;
        const px = x + Math.sin(a) * r, pz = z + Math.cos(a) * r;
        if (fitsXY(world, px, pz, 0)) return { x: px, z: pz, heading: 0 };
      }
    }
    return null;
  }

  // The closest point of every piece of street, then further points along it in case that one is taken
  const spots: (Pose & { d: number })[] = [];
  for (const { p } of world.streets) {
    for (let i = 2; i < p.length; i += 2) {
      const ax = p[i - 2], az = p[i - 1];
      const ux = p[i] - ax, uz = p[i + 1] - az;
      const length = Math.hypot(ux, uz);
      if (!length) continue;
      const invLen = 1 / length;
      const heading = Math.atan2(ux, uz);
      let nearest = ((x - ax) * ux + (z - az) * uz) * invLen;
      if (nearest < 0) nearest = 0;
      else if (nearest > length) nearest = length;
      const add = (l: number) => {
        const sx = ax + ux * l * invLen;
        const sz = az + uz * l * invLen;
        spots.push({ x: sx, z: sz, heading, d: Math.hypot(sx - x, sz - z) });
      };
      add(nearest);
      for (let l = nearest % 3; l < length; l += 3) add(l);
    }
  }
  spots.sort((a, b) => a.d - b.d);
  const shut = new Set<number>();
  let spare: (typeof spots)[number] | undefined; // on a very small map nowhere leads far
  let street: (typeof spots)[number] | undefined;
  for (let i = 0; i < spots.length; i++) {
    const s = spots[i];
    if (!fitsXY(world, s.x, s.z, s.heading)) continue;
    spare ??= s;
    if (leadsOut(world, s, shut)) {
      street = s;
      break;
    }
  }
  street ??= spare;
  if (!street) return null;
  const { d, ...pose } = street;
  // Squares and car parks: fine if nothing stands between the point and the street, as around a courtyard
  if (d > SNAP && d < 60) {
    const heading = Math.atan2(pose.x - x, pose.z - z);
    const sh = Math.sin(heading), ch = Math.cos(heading);
    let clear = true;
    for (let l = 0; clear && l < d; l += 1) clear = fitsXY(world, x + sh * l, z + ch * l, heading);
    if (clear) return { x, z, heading };
  }
  return pose;
}
