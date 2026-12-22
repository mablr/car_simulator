import { Vector3 } from 'three';
import type { Obstacle } from '../physics/obstacles';
import type { World } from './kit';

export interface Pose { x: number; z: number; heading: number }

type Place = Pick<World, 'ground' | 'obstacles' | 'chart' | 'streets' | 'open'>;

/** Half the car's length and width, with room to spare, m */
const [LONG, WIDE] = [2.35, 1.15];
/** Closer than this to a street, the car is lined up with it */
const SNAP = 8;

/** Whether the outline of the car at a pose overlaps an obstacle, seen from above and at the car's height */
function overlaps(o: Obstacle, { x, z, heading }: Pose, floor: number) {
  const h = o.extent;
  if (Math.abs(o.position.y - floor - 0.8) > h.y + 0.7) return false;
  const [s, c] = [Math.sin(heading), Math.cos(heading)];
  const [dx, dz] = [o.position.x - x, o.position.z - z];
  const [along, across] = [dx * s + dz * c, dx * c - dz * s];
  if (o.shape.kind === 'cylinder') {
    return Math.hypot(Math.max(Math.abs(along) - LONG, 0), Math.max(Math.abs(across) - WIDE, 0)) < o.shape.radius;
  }
  // Two rectangles are apart if one of their four sides' directions shows a gap between them
  const a = new Vector3(1, 0, 0).applyQuaternion(o.rotation).setY(0).normalize();
  const b = new Vector3(a.z, 0, -a.x);
  return [[s, c], [c, -s], [a.x, a.z], [b.x, b.z]].every(([nx, nz]) => {
    const own = LONG * Math.abs(s * nx + c * nz) + WIDE * Math.abs(c * nx - s * nz);
    const other = h.x * Math.abs(a.x * nx + a.z * nz) + h.z * Math.abs(b.x * nx + b.z * nz);
    return Math.abs(dx * nx + dz * nz) < own + other;
  });
}

/** Whether the car fits at a pose, with firm ground under all of it */
export function fits(world: Place, pose: Pose, country = false) {
  const { x, z, heading } = pose;
  const [x0, z0, x1, z1] = world.chart.bounds;
  const [s, c] = [Math.sin(heading), Math.cos(heading)];
  for (const l of [-LONG, 0, LONG]) {
    for (const w of [-WIDE, WIDE]) {
      const [px, pz] = [x + s * l + c * w, z + c * l - s * w];
      if (px < x0 || px > x1 || pz < z0 || pz > z1 || (world.open && !world.open(px, pz, country))) return false;
    }
  }
  const at = new Vector3(x, 0, z);
  const floor = world.ground.sample(x, z).height;
  return !world.obstacles.near(at, Math.hypot(LONG, WIDE)).some((o) => overlaps(o, pose, floor));
}

/** Whether the car can get well away from a spot, rather than being shut in a yard. `shut` collects the yards found. */
function leadsOut(world: Place, from: Pose, shut: Set<string>) {
  const [step, enough] = [2, 1500]; // squares of 2 m
  const seen = new Set<string>();
  const queue = [Math.floor, Math.ceil].flatMap((a) => [Math.floor, Math.ceil].map((b) => [a(from.x / step), b(from.z / step)]));
  while (queue.length && seen.size < enough) {
    const [i, j] = queue.pop()!;
    const key = `${i},${j}`;
    if (shut.has(key)) return false;
    const room = () => [0, 1, 2, 3].some((k) => fits(world, { x: i * step, z: j * step, heading: (k * Math.PI) / 4 }, true));
    if (seen.has(key) || !room()) continue;
    seen.add(key);
    queue.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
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
        const pose = { x: x + Math.sin(a) * r, z: z + Math.cos(a) * r, heading: 0 };
        if (fits(world, pose)) return pose;
      }
    }
    return null;
  }

  // The closest point of every piece of street, then further points along it in case that one is taken
  const spots: (Pose & { d: number })[] = [];
  for (const { p } of world.streets) {
    for (let i = 2; i < p.length; i += 2) {
      const [ax, az] = [p[i - 2], p[i - 1]];
      const [ux, uz] = [p[i] - ax, p[i + 1] - az];
      const length = Math.hypot(ux, uz);
      if (!length) continue;
      const heading = Math.atan2(ux, uz);
      const nearest = Math.min(Math.max(((x - ax) * ux + (z - az) * uz) / length, 0), length);
      const add = (l: number) => {
        const at = { x: ax + (ux * l) / length, z: az + (uz * l) / length, heading };
        spots.push({ ...at, d: Math.hypot(at.x - x, at.z - z) });
      };
      add(nearest);
      for (let l = nearest % 3; l < length; l += 3) add(l);
    }
  }
  spots.sort((a, b) => a.d - b.d);
  const shut = new Set<string>();
  let spare: (typeof spots)[number] | undefined; // on a very small map nowhere leads far
  const street = spots.find((s) => {
    if (!fits(world, s)) return false;
    spare ??= s;
    return leadsOut(world, s, shut);
  }) ?? spare;
  if (!street) return null;
  const { d, ...pose } = street;
  // Squares and car parks: fine if nothing stands between the point and the street, as around a courtyard
  if (d > SNAP && d < 60) {
    const heading = Math.atan2(pose.x - x, pose.z - z);
    let clear = true;
    for (let l = 0; clear && l < d; l += 1) clear = fits(world, { x: x + Math.sin(heading) * l, z: z + Math.cos(heading) * l, heading });
    if (clear) return { x, z, heading };
  }
  return pose;
}
