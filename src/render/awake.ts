import * as THREE from 'three';

/** Share of homes with a light on, and of shops that are open, hour by hour */
const HOMES = [[0, 0.24], [1, 0.12], [3, 0.04], [5, 0.05], [6.5, 0.3], [8, 0.26], [9.5, 0.08], [16, 0.08], [18, 0.2], [19.5, 0.42], [21, 0.6], [22.3, 0.55], [24, 0.24]];
const SHOPS = [[0, 0.1], [2, 0.03], [6, 0.06], [7.5, 0.4], [9.5, 0.94], [18.8, 0.92], [20, 0.7], [21.5, 0.42], [23, 0.24], [24, 0.1]];
function through(points: number[][], hour: number) {
  const i = Math.max(1, points.findIndex(([h]) => h >= hour));
  const [[h0, a], [h1, b]] = [points[i - 1], points[i]];
  return a + ((b - a) * (hour - h0)) / (h1 - h0);
}

/** x: homes with a light on, y: shops that are open. Each window has a number, and is lit while that is below the share. */
export const AWAKE = { value: new THREE.Vector2(0.1, 0.9) };
export const wake = (hour: number) => void AWAKE.value.set(through(HOMES, ((hour % 24) + 24) % 24), through(SHOPS, ((hour % 24) + 24) % 24));
