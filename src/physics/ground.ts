import { Vector3 } from 'three';

export interface GroundSample {
  height: number;
  normal: Vector3;
  /** Friction multiplier, 1 = dry asphalt */
  grip: number;
  /** Rolling resistance multiplier */
  drag: number;
  kind: 'asphalt' | 'cobbles' | 'grass';
  /** On hills, kerbs apart from the slope they stand on: how high, and how steep here */
  kerb?: { height: number; slope: number };
}

/** Allocate a reusable GroundSample buffer for zero-GC sampling via `ground.sample(x, z, out)`. */
export function createGroundSample(): GroundSample {
  return { height: 0, normal: new Vector3(0, 1, 0), grip: 1, drag: 1, kind: 'asphalt', kerb: undefined };
}

/** The only thing the car knows about the world. Any future map just implements this. */
export interface Ground {
  sample(x: number, z: number, out?: GroundSample): GroundSample;
}

export const FLAT: Ground = {
  sample(_x: number, _z: number, out?: GroundSample): GroundSample {
    if (out) {
      out.height = 0;
      out.normal.set(0, 1, 0);
      out.grip = 1;
      out.drag = 1;
      out.kind = 'asphalt';
      out.kerb = undefined;
      return out;
    }
    return { height: 0, normal: new Vector3(0, 1, 0), grip: 1, drag: 1, kind: 'asphalt' };
  },
};
