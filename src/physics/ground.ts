import { Vector3 } from 'three';

export type GroundKind = 'asphalt' | 'cobbles' | 'grass' | 'dirt';

/** Ground that gives way: a rolled road of earth and gravel, a meadow, a bed of sand or pebbles */
export type SoilKind = 'track' | 'turf' | 'sand';

export const SURFACE_ASPHALT = 0;
export const SURFACE_COBBLES = 1;
export const SURFACE_GRASS = 2;
export const SURFACE_DIRT = 3;

/** Zero-alloc surface kind to numeric code mapping for packed physics buffers. */
export function surfaceCode(kind: GroundKind): number {
  switch (kind) {
    case 'dirt':
      return SURFACE_DIRT;
    case 'grass':
      return SURFACE_GRASS;
    case 'cobbles':
      return SURFACE_COBBLES;
    default:
      return SURFACE_ASPHALT;
  }
}

export interface GroundSample {
  height: number;
  normal: Vector3;
  /** Friction multiplier, 1 = dry asphalt */
  grip: number;
  /** Rolling resistance multiplier */
  drag: number;
  kind: GroundKind;
  /** Unevenness that `height` leaves out, as a multiple of a class A road (roughness.ts). Smooth if missing. */
  rough?: number;
  /** What it is made of where wheels sink in. Hard if missing. */
  soil?: SoilKind;
  /** On hills, kerbs apart from the slope they stand on: how high, and how steep here */
  kerb?: { height: number; slope: number };
}

/** Allocate a reusable GroundSample buffer for zero-GC sampling via `ground.sample(x, z, out)`. */
export function createGroundSample(): GroundSample {
  return { height: 0, normal: new Vector3(0, 1, 0), grip: 1, drag: 1, kind: 'asphalt', rough: undefined, soil: undefined, kerb: undefined };
}

/** The only thing the car knows about the world. Any future map just implements this. */
export interface Ground {
  sample(x: number, z: number, out?: GroundSample): GroundSample;
  /**
   * For those who only ask whether something at height `above` touches the ground: exactly the height `sample` gives
   * if that is higher, otherwise anything that is not.
   */
  level?(x: number, z: number, above: number): number;
}

/** `Ground.level` for any ground. @param scratch overwritten by grounds that only know `sample` */
export const levelOf = (ground: Ground, x: number, z: number, above: number, scratch: GroundSample) =>
  ground.level !== undefined ? ground.level(x, z, above) : ground.sample(x, z, scratch).height;

export const FLAT: Ground = {
  sample(_x: number, _z: number, out?: GroundSample): GroundSample {
    if (out) {
      out.height = 0;
      out.normal.set(0, 1, 0);
      out.grip = 1;
      out.drag = 1;
      out.kind = 'asphalt';
      out.kerb = undefined;
      out.rough = undefined;
      out.soil = undefined;
      return out;
    }
    return { height: 0, normal: new Vector3(0, 1, 0), grip: 1, drag: 1, kind: 'asphalt' };
  },
  level: () => 0,
};
