import type { GroundKind } from './ground';
import { clamp } from './util';

/**
 * Water between tyre and road.
 *
 * Three things happen at once. Any water at all takes away part of the adhesion. What rubber still touches rubs worse the
 * faster it slides, exp(-S / Sp), more so on smooth stone (International Friction Index, ISO 13473: Sp = 14.2 + 89.7 MPD km/h).
 * And where more water lies than texture and tread can swallow, it wedges under the tyre and carries part of the load,
 * with the square of the speed up to the speed where it carries all of it (Horne and Dreher, NASA TN D-2056).
 */

/** Share of the grip lost at walking pace on a tyre with tread, and depth of the texture, mm */
const SURFACES: Record<GroundKind, readonly [loss: number, texture: number]> = {
  asphalt: [0.17, 0.8],
  cobbles: [0.33, 0.4],
  // Loose ground drains, and what mud does is the business of the soil
  dirt: [0.13, 3],
  grass: [0.15, 3],
};
/** The same for bare slicks: nothing breaks the film */
const SLICK_LOSS = 0.42;
/** Water on a road in the heaviest rain, away from puddles, m */
const RAIN = 0.0012;
/** Share of the depth the front tyre leaves for the rear one behind it */
const CLEARED = 0.55;
/** Fluid drag of a tyre wading, Horne and Dreher */
const WADING = 0.7;
const WATER = 1000;

/**
 * Speed at which a tyre floats off the road entirely, m/s, on water `depth` m deep. After Gallaway et al. (FHWA-RD-79-31), for
 * the ten per cent spin-down that marks it. For deep water it comes close to Horne's 6.35 sqrt(kPa) km/h.
 * @param tread depth of the grooves, mm @param texture of the road, mm
 */
export function floatSpeed(depth: number, pressure: number, tread: number, texture: number) {
  const film = Math.max(depth, 1e-4) / 0.0254;
  const thin = film ** 0.06;
  const a = Math.max(10.409 / thin + 3.507, (28.952 / thin - 7.817) * (texture / 25.4) ** 0.14);
  // Ten per cent spin-down; psi; 32nds of an inch; mph
  return 10 ** 0.04 * (pressure / 6895) ** 0.3 * (tread / 0.794 + 1) ** 0.06 * a * 0.44704;
}

/** Fluid drag of the underside of a body that skims through water, next to a wall across the way */
const SKIMS = 0.25;
/**
 * Share of its speed a car keeps in `dt` s whose body dips into the water, with the square of the speed.
 * @param dips how far, m @param width of the body, m
 */
export const ploughs = (dips: number, width: number, mass: number, speed: number, dt: number) =>
  1 / (1 + (dt * 0.5 * WATER * SKIMS * width * Math.max(0, dips) * speed) / mass);

/** What `soak` works out for one wheel */
export interface Soaked {
  /** Grip left, as a share of the dry one, before sliding */
  grip: number;
  /** Share of the load the water carries, 0..1 */
  lift: number;
  /** How fast grip falls with sliding, s/m */
  fade: number;
  /** Force against the motion, N */
  drag: number;
  /** Water pushed aside, m³/s */
  splash: number;
}

/**
 * @param wet   of the road, 0..1 @param depth of the puddle here, m @param speed of the hub over the ground, m/s
 * @param tread depth of the grooves left, mm @param behind another wheel has just been through
 */
export function soak(kind: GroundKind, wet: number, depth: number, speed: number, tread: number, pressure: number, width: number, behind: boolean, out: Soaked) {
  const [loss, texture] = SURFACES[kind];
  const paved = kind === 'asphalt' || kind === 'cobbles';
  const slick = 1 - clamp(tread / 1.6, 0, 1);
  const share = clamp(wet + depth / 0.002, 0, 1);
  out.grip = 1 - share * (loss + (Math.max(SLICK_LOSS, loss) - loss) * slick);
  out.fade = paved ? (share * 3.6) / (14.2 + 89.7 * texture) : 0;
  const film = (depth + (paved ? RAIN * wet * wet : 0)) * (behind ? CLEARED : 1);
  // Texture and grooves take up some of it
  const left = film - 0.001 * (0.25 * Math.min(texture, 1.5) + 0.25 * tread);
  out.lift = 0;
  if (left > 0 && speed > 3) {
    const v = speed / floatSpeed(film, pressure, tread, texture);
    out.lift = Math.min(1, v * v) * (1 - Math.exp(-left / 0.002));
    out.grip *= 1 - 0.97 * out.lift;
  }
  out.drag = 0.5 * WATER * WADING * width * Math.min(film, 0.12) * (1 - 0.5 * out.lift) * speed * speed;
  out.splash = width * film * speed;
}
