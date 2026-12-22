import * as THREE from 'three';
import type { Ground } from '../physics/ground';
import type { ObstacleSet } from '../physics/obstacles';
import { drawn } from '../render/texture';

/** What the minimap shows */
export interface Chart {
  /** x0, z0, x1, z1 */
  bounds: [number, number, number, number];
  background: string;
  /** Draw in world metres: x and z are the canvas axes */
  paint(ctx: CanvasRenderingContext2D): void;
  labels: { x: number; z: number; text: string }[];
  /** Whether +Z is north */
  north: boolean;
}

export const CHART = { land: '#2a3037', road: '#8b939c', building: '#434b55', green: '#31503c', water: '#1d3d56' };

/** A map: what the car drives on and hits, and what it looks like. */
export interface World {
  readonly name: string;
  /** Who the map data comes from, always on screen */
  readonly credit?: string;
  /** Where haze begins and where it hides everything, m */
  readonly haze: [near: number, far: number];
  readonly group: THREE.Group;
  readonly ground: Ground;
  readonly obstacles: ObstacleSet;
  readonly start: { x: number; z: number; heading: number };
  /** Half the width of the area with shadows, m */
  readonly shadowReach: number;
  update(carPos: THREE.Vector3, carRot: THREE.Quaternion, carVel: THREE.Vector3, dt: number): void;
  reset(): void;
  readonly chart: Chart;
  /** Whether the car has fallen out of the world */
  lost(at: THREE.Vector3): boolean;
  /** Centre lines, x and z in turn. A map without any is open ground. */
  readonly streets?: { n: string; p: number[] }[];
  /** Whether the car may be put down at a point, or with `country` at least drive there; anywhere if missing */
  open?(x: number, z: number, country?: boolean): boolean;
  /** Street name at a point, if the map has any */
  streetAt?(x: number, z: number): string;
}

export function noiseTexture(base: [number, number, number], spread: number, blotch: number, repeat: number) {
  const size = 512;
  const k = (2 * Math.PI) / size;
  const wave = (f: (v: number) => number) => Float32Array.from({ length: size }, (_, i) => f(i * k));
  // sin(3x + 2 sin 2y) + sin(4y + 2 sin 3x), split into parts that depend on x or y alone
  const [ax, bx] = [wave((x) => Math.sin(3 * x)), wave((x) => Math.cos(3 * x))];
  const [ay, by] = [wave((y) => Math.cos(2 * Math.sin(2 * y))), wave((y) => Math.sin(2 * Math.sin(2 * y)))];
  const [cy, dy] = [wave((y) => Math.sin(4 * y)), wave((y) => Math.cos(4 * y))];
  const [cx, dx] = [wave((x) => Math.cos(2 * Math.sin(3 * x))), wave((x) => Math.sin(2 * Math.sin(3 * x)))];
  const t = drawn(size, size, (ctx) => {
    const img = ctx.createImageData(size, size);
    for (let y = 0, i = 0; y < size; y++) {
      for (let x = 0; x < size; x++, i += 4) {
        const b = blotch * (ax[x] * ay[y] + bx[x] * by[y] + cy[y] * cx[x] + dy[y] * dx[x]);
        const n = 1 + ((Math.random() - 0.5) * spread + b) / 90;
        for (let c = 0; c < 3; c++) img.data[i + c] = base[c] * n; // clamps by itself
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, 16);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  return t;
}

/** Use world coordinates as UVs so the texture lines up across every tarmac mesh. */
export function worldUv(geo: THREE.BufferGeometry) {
  const p = geo.attributes.position;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = p.getX(i);
    uv[i * 2 + 1] = p.getZ(i);
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

export interface Loose {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  rotation: THREE.Euler;
  spin: THREE.Vector3;
  hit: boolean;
}

/** Throw something light: ballistic, bouncing and sliding to a stop. */
export function tumble(c: Loose, floorAt: (x: number, z: number) => number, dt: number) {
  c.velocity.y -= 9.81 * dt;
  c.position.addScaledVector(c.velocity, dt);
  c.rotation.x += c.spin.x * dt;
  c.rotation.y += c.spin.y * dt;
  c.rotation.z += c.spin.z * dt;
  const floor = floorAt(c.position.x, c.position.z) + 0.12;
  if (c.position.y < floor) {
    c.position.y = floor;
    c.velocity.y *= -0.35;
    const drag = Math.exp(-5 * dt);
    c.velocity.x *= drag;
    c.velocity.z *= drag;
    c.spin.multiplyScalar(drag);
  }
}
