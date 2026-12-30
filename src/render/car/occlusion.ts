import * as THREE from 'three';
import { chosenQuality, isHandheld } from '../quality';

/** How many cells away a ray looks for something in its way */
const STEPS = 25;
/** Directions a point looks in. They lie evenly over the half sphere, denser where more light comes from. */
const directions = (rays: number) => Array.from({ length: rays }, (_, i) => {
  const r = Math.sqrt((i + 0.5) / rays), a = i * 2.399963;
  return [r * Math.cos(a), r * Math.sin(a), Math.sqrt(1 - r * r)] as const;
});

/** A wheel in its arch: middle, radius and half its width, m. Its axle runs across the car. */
export interface Wheel { x: number; y: number; z: number; radius: number; half: number }

/**
 * How much of the sky the car hides from each point of itself, worked out once: in wheel arches, under sills, round
 * the lamps, behind the number plate. The car is filled into a grid of cells, and from each point some rays run through it.
 * Stored as what is missing, `aShade`, so that a shape without it is simply in the open.
 * @param parts lie in the same axes. @param wheels missing: this is a wheel; else y = 0 is the road. @param cell its width, m
 */
export function bakeShade(parts: readonly THREE.BufferGeometry[], wheels: readonly Wheel[] | undefined, cell: number, rays = chosenQuality() === 'low' || isHandheld() ? 9 : 20) {
  const DIRECTIONS = directions(rays);
  const box = new THREE.Box3();
  for (const g of parts) {
    g.computeBoundingBox();
    box.union(g.boundingBox!);
  }
  if (box.isEmpty()) return;
  const [x0, y0, z0] = [box.min.x - cell * 2, box.min.y - cell * 2, box.min.z - cell * 2];
  const [nx, ny, nz] = [box.max.x - x0, box.max.y - y0, box.max.z - z0].map((s) => Math.ceil(s / cell) + 3);
  const full = new Uint8Array(nx * ny * nz);
  const fill = (x: number, y: number, z: number) => { full[(((z - z0) / cell) | 0) * nx * ny + (((y - y0) / cell) | 0) * nx + (((x - x0) / cell) | 0)] = 1; };
  for (const { attributes: { position }, index } of parts) {
    const at = position.array, order = index!.array;
    for (let t = 0; t < order.length; t += 3) {
      const a = order[t] * 3, b = order[t + 1] * 3, c = order[t + 2] * 3;
      const [ux, uy, uz, vx, vy, vz] = [at[b] - at[a], at[b + 1] - at[a + 1], at[b + 2] - at[a + 2], at[c] - at[a], at[c + 1] - at[a + 1], at[c + 2] - at[a + 2]];
      const n = Math.max(1, Math.ceil(Math.sqrt(Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz)) / (cell * 0.8)));
      for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) fill(at[a] + (ux * i + vx * j) / n, at[a + 1] + (uy * i + vy * j) / n, at[a + 2] + (uz * i + vz * j) / n);
    }
  }
  for (const { x, y, z, radius, half } of wheels ?? []) {
    for (let a = -half; a <= half; a += cell) for (let b = -radius; b <= radius; b += cell) for (let c = -radius; c <= radius; c += cell) {
      if (b * b + c * c > radius * radius) continue;
      const [px, py, pz] = [x + a, y + b, z + c];
      if (px > x0 && py > y0 && pz > z0 && px < x0 + nx * cell && py < y0 + ny * cell && pz < z0 + nz * cell) fill(px, py, pz);
    }
  }
  const road = wheels ? -y0 / cell : -Infinity;
  for (const g of parts) {
    const at = g.attributes.position.array, normal = g.attributes.normal.array;
    const shade = new Float32Array(at.length / 3);
    for (let v = 0, o = 0; o < at.length; v++, o += 3) {
      const [a, b, c] = [normal[o], normal[o + 1], normal[o + 2]];
      // Two ways across the normal, after Duff and others, "Building an Orthonormal Basis, Revisited" (2017)
      const s = c >= 0 ? 1 : -1, k = -1 / (s + c), m = a * b * k;
      const [tx, ty, tz, bx, by, bz] = [1 + s * a * a * k, s * m, -s * a, m, s + b * b * k, -b];
      // In cells from here on
      const px = (at[o] - x0) / cell + a * 1.5, py = (at[o + 1] - y0) / cell + b * 1.5, pz = (at[o + 2] - z0) / cell + c * 1.5;
      let hidden = 0;
      for (const [dx, dy, dz] of DIRECTIONS) {
        const wx = tx * dx + bx * dy + a * dz, wy = ty * dx + by * dy + b * dz, wz = tz * dx + bz * dy + c * dz;
        for (let i = 1; i <= STEPS; i++) {
          const x = px + wx * i, y = py + wy * i, z = pz + wz * i;
          // The road under the car is in its shade
          if (y < road) { hidden += 0.75 * (1 - i / STEPS); break; }
          if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) break;
          if (full[(z | 0) * nx * ny + (y | 0) * nx + (x | 0)]) { hidden += 1 - (i / STEPS) ** 2; break; }
        }
      }
      shade[v] = Math.min(0.94, hidden / rays);
    }
    g.setAttribute('aShade', new THREE.BufferAttribute(shade, 1));
  }
}
