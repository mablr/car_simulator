/**
 * The air behind a moving car, for whatever is fine enough to go with it: dragged along behind the tail, less so the further back
 * and the wider the wake has become, and thrown upwards by a car whose wings and floor push it onto the road. The two whirls that
 * leaves turn it out to the sides at the top and back in along the road, which is what makes the rooster tail of a racing car.
 */

/** Tail behind the middle of the car, m, and how far back anything is left of its wake */
const TAIL = 2;
export const WAKE = 45;

export interface Draught {
  /** Share of the car's speed the air has, and how much of it is this air, 0..1 */
  along: number;
  much: number;
  /** m/s */
  up: number;
  across: number;
}

/**
 * @param x to the left of the car's middle, `y` over the road, `z` ahead of its middle the way it goes, m
 * @param fast its speed, m/s @param rises how fast the air goes up right behind it, m/s: `upwash`
 */
export function wakeAt(x: number, y: number, z: number, fast: number, rises: number, out: Draught) {
  const back = -TAIL - z;
  out.along = out.much = out.up = out.across = 0;
  if (back <= 0 || back > WAKE) return out;
  // It widens as the third root of the way, and what goes up takes the whole of it along
  const root = Math.cbrt(1 + back / 1.5), wide = 0.85 * root, climbed = rises > 0.5 ? (rises / Math.max(fast, 1)) * 6 * (1 - Math.exp(-back / 6)) : 0;
  const middle = 0.55 + climbed, high = 0.75 * root + 0.35 * climbed;
  const beside = x / wide, over = Math.max(0, y - middle) / high;
  const inside = Math.exp(-0.7 * beside * beside - over * over);
  out.much = inside * (1 - back / WAKE);
  out.along = 0.62 / (root * root);
  // As the whirls grow they turn slower
  out.up = rises * (Math.exp(-back / 6) + 0.06) * (1 - 0.55 * beside * beside);
  out.across = Math.sign(x) * Math.min(Math.abs(beside), 1.2) * (y > middle ? 0.5 : -0.25) * rises * Math.exp(-back / 9);
  return out;
}
