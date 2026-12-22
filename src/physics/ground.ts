import { Vector3 } from 'three';

export interface GroundSample {
  height: number;
  normal: Vector3;
  /** Friction multiplier, 1 = dry asphalt */
  grip: number;
  /** Rolling resistance multiplier */
  drag: number;
  kind: 'asphalt' | 'cobbles' | 'grass';
}

/** The only thing the car knows about the world. Any future map just implements this. */
export interface Ground {
  sample(x: number, z: number): GroundSample;
}

export const FLAT: Ground = {
  sample: () => ({ height: 0, normal: new Vector3(0, 1, 0), grip: 1, drag: 1, kind: 'asphalt' }),
};
