import type * as THREE from 'three';
import type { F1CarId, TireSpec } from '../../physics/carSpec';
import { RB19_PANELS } from '../../physics/parts';
import type { Vehicle } from '../../physics/vehicle';
import type { Shell } from '../interior';
import type { Point } from '../surface';
import type { Arm } from '../suspensionArms';

export const PANEL = Object.fromEntries(RB19_PANELS.map((p, i) => [p.name, i]));

/** Open-cockpit wind-deflector / coaming outlines for `makeInteriorShell()`. */
export const F1_SCREEN: Point[] = [
  [0, 0.56], [0.16, 0.52], [0.24, 0.40], [0.22, 0.24],
  [0, 0.22], [-0.22, 0.24], [-0.24, 0.40], [-0.16, 0.52],
];

export const F1_REAR: Point[] = [
  [0, -0.26], [0.20, -0.28], [0.22, -0.36], [0.14, -0.44],
  [0, -0.46], [-0.14, -0.44], [-0.22, -0.36], [-0.20, -0.28],
];

export const F1_SIDE: Point[] = [
  [0.44, 0.58], [0.06, 0.60], [-0.28, 0.64], [-0.30, 0.72],
  [0.05, 0.70], [0.40, 0.65],
];

/**
 * Marks exterior driver helmet, Halo, and cockpit surround pieces hidden in Cockpit view
 * so `Rb19Interior` cleanly takes over without overlapping geometry.
 */
export function f1Encloses(x: number, y: number, z: number): boolean {
  return y > 0.42 && Math.abs(x) < 0.38 && z > -0.55 && z < 0.55;
}

/** Where the nose ends and the survival cell begins, just ahead of the front axle */
export const NOSE_OFF = 2.03;

/**
 * Maps any point on the 2023 Formula 1 exterior (y = 0 on road, +Z forward, +X left)
 * to `PANELS` indices so crashes can cleanly shear wings, nosecone, sidepods, floor edges, and engine cover.
 */
export function f1PanelAt(x: number, y: number, z: number): number {
  const side = x >= 0 ? 'left' : 'right';
  const wide = Math.abs(x);
  if (z > NOSE_OFF) return PANEL.bonnet; // The nose, bolted to the bulkhead of the survival cell
  if (z < -1.85) return y > 0.34 ? PANEL['engine lid'] : -1; // Gearbox casing stays, its cover goes
  if (z < -0.55 && wide < 0.42 && y > 0.34) return PANEL['engine lid']; // Engine cover & dorsal shark fin
  if (y < 0.24 && wide > 0.40 && z >= -1.85 && z <= 1.35) return PANEL[`${side} wing`]; // Venturi floor edges & bargeboards
  if (wide > 0.34 && y >= 0.20 && y < 0.68 && z >= -1.55 && z <= 0.68) return PANEL[`${side} door`]; // Deeply undercut downwash sidepods
  return -1; // Carbon monocoque safety cell, Halo & roll-hoop structure
}

/** Outer ends of the front wing break off by themselves */
export const wingPanelAt = (x: number) => (Math.abs(x) < 0.46 ? PANEL['front bumper'] : PANEL[x > 0 ? 'left tip' : 'right tip']);

/** The rivals of the RB19 */
export type RivalF1Id = Exclude<F1CarId, 'rb19'>;

export interface F1ExteriorParams {
  car: Vehicle;
  shell: THREE.Group;
  windows: readonly THREE.MeshPhysicalMaterial[];
  brakeLights: readonly THREE.MeshStandardMaterial[];
  headlights: readonly THREE.MeshStandardMaterial[];
  reverseLights: THREE.MeshStandardMaterial | readonly THREE.MeshStandardMaterial[];
}

export interface F1WheelMaterials {
  rubber: THREE.MeshStandardMaterial;
  alloy: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  caliper: THREE.MeshStandardMaterial;
}

export interface F1ExteriorResult {
  makeInteriorShell: () => Shell;
  /** Everything that holds the wheels */
  arms: Arm[];
  armMaterial: THREE.Material;
  wheelMaterials: F1WheelMaterials;
  buildWheel: (
    spin: THREE.Group,
    hub: THREE.Group,
    tire: TireSpec,
    side: 1 | -1,
    discR: number,
  ) => THREE.MeshStandardMaterial;
}
