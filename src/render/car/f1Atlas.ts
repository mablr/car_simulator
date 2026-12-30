import { carAtlas } from './atlas';

/** Plain colours along the bottom of every Formula 1 livery sheet (v from 0 to 0.0625) */
export const SWATCH = {
  primary: [0.02, 0.01, 0.23, 0.05],
  accent: [0.27, 0.01, 0.48, 0.05],
  secondary: [0.52, 0.01, 0.73, 0.05],
  highlight: [0.77, 0.01, 0.98, 0.05],
} as const;

/** Where a Formula 1 car lies on its livery sheet. The tip of the nose is painted from above, whichever way it faces. */
export const F1_ATLAS = carAtlas({ z: [-2.35, 2.78], y: [0.05, 1.02], x: 0.86 }, SWATCH.primary, (n, z) => {
  if (n.y > 0.68) return 0;
  if (n.y < -0.58) return 3;
  if (Math.abs(n.x) >= Math.abs(n.z) * 0.35) return n.x >= 0 ? 1 : 2;
  return z > 2.15 ? 0 : 3;
});
