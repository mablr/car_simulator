/**
 * All the numbers that define a car. SI units (m, kg, N, Nm, rad) unless the name says otherwise.
 * Car axes: +X left, +Y up, +Z forward.
 */
export interface SuspensionSpec {
  /** Wheel rate (spring rate seen at the wheel), N/m */
  springRate: number;
  /** Damper coefficients at the wheel, Ns/m. Digressive: `slow` below the knee, `fast` above. */
  bumpSlow: number;
  bumpFast: number;
  reboundSlow: number;
  reboundFast: number;
  kneeVelocity: number;
  /** Anti-roll bar rate at the wheel, N per m of left/right travel difference */
  antiRollRate: number;
  /** Travel available from static ride height before the stops, m */
  bumpTravel: number;
  droopTravel: number;
  /** Roll centre height above ground, m */
  rollCentreHeight: number;
  /** Longitudinal link angle (tan). Front > 0 = anti-dive, rear < 0 = anti-squat / anti-lift */
  antiPitch: number;
  /** Static camber (negative = top leaning in), rad, and change per metre of bump, rad/m */
  camber: number;
  camberGain: number;
  /** Static toe of each wheel, rad, + = pointing inwards, and how much of it a metre of bump adds, rad/m */
  toe: number;
  bumpToe: number;
  /** What the rubber bushes give under load: steering away from a side force, and toe-out from braking, rad/N */
  sideCompliance: number;
  brakeCompliance: number;
  /** Lean of the steering axis, rad: on lock the outer wheel leans into the bend, the inner one out of it */
  caster: number;
}

export interface TireSpec {
  radius: number;
  /** Out to the lip of the rim, which is what is left without a tyre */
  rimRadius: number;
  width: number;
  verticalStiffness: number;
  verticalDamping: number;
  /** Peak friction at `nominalLoad`, longitudinal and lateral */
  muX: number;
  muY: number;
  nominalLoad: number;
  /** Fractional grip lost per 100% load above nominal */
  loadSensitivity: number;
  /** Slip ratio / tan(slip angle) at which grip peaks */
  peakSlipX: number;
  peakSlipY: number;
  /** Magic Formula shape factor: how sharply grip falls off past the peak */
  shape: number;
  /** Distance rolled before a slip change turns into force, m */
  relaxationX: number;
  relaxationY: number;
  rollingResistance: number;
  pneumaticTrail: number;
  /** Air inside, Pa */
  pressure: number;
  /** Depth of the grooves when new, mm; 0 for a slick */
  tread: number;
  rubber: RubberSpec;
  /** What goes on instead when it rains */
  rain?: { tread: number; grip: number; rubber: RubberSpec };
}

/** How a compound likes its heat, °C */
export interface RubberSpec {
  /** Grip at air temperature, where 1 is what muX and muY say. At its best it has a tenth more. */
  cold: number;
  /** Grip is best between these two, */
  low: number;
  high: number;
  /** and gone by `fade` here, greasy or blistered */
  burnt: number;
  fade: number;
  /** Heat made by flexing, as a share of what rolling costs */
  flex: number;
  /** Out of the garage: from the air, or from heated blankets */
  start: number;
}

export interface BrakeSpec {
  /** Heat capacity of one disc, J/K, and its surface that glows, m² */
  heat: number;
  area: number;
  /** Cooling standing still, W/K, and what each m/s of speed adds, W/K per m/s */
  airStill: number;
  airFlow: number;
  /** °C: pads are cold below the first, best between the next two, and have lost `fade` of their friction at the last */
  window: [cold: number, warm: number, hot: number, faded: number];
  coldBite: number;
  fade: number;
  start: number;
  carbon: boolean;
}

export interface AeroSpec {
  dragArea: number;
  /** Lift areas (positive = lift) at each axle */
  liftAreaFront: number;
  liftAreaRear: number;
  height: number;
  /** Side force: area seen from the side times its coefficient, m², and how far ahead of the centre of gravity it acts, m */
  sideArea: number;
  sideCentre: number;
  /** A floor that sucks the car down, and depends on its height for that */
  floor?: {
    /** Share of the downforce at each axle that it makes */
    share: number;
    length: number;
    /** Height at rest, the height at which it works best front and rear, and the one at speed that the lift areas are given for, m */
    static: number;
    best: [number, number];
    design: [number, number];
  };
}

export interface AxleSpec {
  /** Distance from the centre of gravity along Z (front positive) */
  z: number;
  halfTrack: number;
  /** Mass of one wheel, tyre, brake and hub */
  unsprungMass: number;
  /** Spin inertia of one wheel */
  wheelInertia: number;
  suspension: SuspensionSpec;
  tire: TireSpec;
  /** Maximum brake torque per wheel at full pedal */
  brakeTorque: number;
  handbrakeTorque: number;
  brake: BrakeSpec;
}

export type F1CarId = 'rb19' | 'w14' | 'sf23' | 'mcl60' | 'amr23';

export type CarId = 'a110' | 'quattro' | F1CarId;

export const isF1Car = (spec: Pick<CarSpec, 'bodyProfile'>): boolean => spec.bodyProfile === 'rb19';

export interface F1TeamMeta {
  id: F1CarId;
  name: string;
  team: string;
  driver: string;
  number: number;
  rank: 1 | 2 | 3 | 4 | 5;
  primaryHex: string;
  accentHex: string;
  stats: { speed: number; aero: number; traction: number };
}

export interface CarSpec {
  id?: CarId;
  name?: string;
  drive?: 'rwd' | 'awd';
  /** AWD static torque share to the front axle (0..1, e.g. 0.45) */
  frontTorqueShare?: number;
  /** Center differential preload torque, Nm */
  centerDiffPreload?: number;
  /** Center differential lock ratio per Nm of total driveline torque */
  centerDiffRamp?: number;
  engineSound?: 'i4' | 'i5-turbo' | 'f1-v6';
  bodyProfile?: 'a110' | 'quattro' | 'rb19';
  /** Kerb mass plus driver */
  mass: number;
  cgHeight: number;
  /** Sprung-body inertia about pitch (x), yaw (y), roll (z) */
  inertia: { x: number; y: number; z: number };
  front: AxleSpec;
  rear: AxleSpec;
  steering: { maxAngle: number };
  /** Electronically limited top speed, m/s */
  topSpeed?: number;
  aero: AeroSpec;
  engine: {
    /** Full-throttle crank torque: [rpm, Nm] */
    torqueCurve: [number, number][];
    idleRpm: number;
    redlineRpm: number;
    limiterRpm: number;
    inertia: number;
    /** Friction + pumping torque with closed throttle: a + b * rpm */
    frictionBase: number;
    frictionPerRpm: number;
    /** Intake response time constant, s */
    response: number;
    /** Share of full charge available without boost, and how long the turbo takes to add the rest, s */
    turbo?: { offBoost: number; lag: number };
    /** Crank lies across the car instead of along it */
    transverse?: boolean;
  };
  drivetrain: {
    drive?: 'rwd' | 'awd';
    frontTorqueShare?: number;
    centerDiffPreload?: number;
    centerDiffRamp?: number;
    gears: number[];
    reverse: number;
    finalDrive: number;
    efficiency: number;
    clutchCapacity: number;
    shiftTime: number;
    /** The next gear is already engaged on a second clutch, so upshifts keep pulling */
    dualClutch?: boolean;
    /** Limited-slip differential: preload (Nm) and lock per Nm of axle torque */
    lsdPreload: number;
    lsdRampPower: number;
    lsdRampCoast: number;
  };
}

const deg = Math.PI / 180;

/** Some 55 % of the downforce of a 2022-23 car comes from below. Heights estimated from the 60 mm this car stands off the ground. */
const F1_FLOOR: NonNullable<AeroSpec['floor']> = { share: 0.55, length: 3.2, static: 0.06, best: [0.026, 0.032], design: [0.04, 0.04] };

/** About the vertical through the centre of gravity, wheels included: they go round with the body, kg m² */
export const yawInertia = ({ inertia, front, rear }: Pick<CarSpec, 'inertia' | 'front' | 'rear'>) =>
  inertia.y +
  2 * front.unsprungMass * (front.z ** 2 + front.halfTrack ** 2) +
  2 * rear.unsprungMass * (rear.z ** 2 + rear.halfTrack ** 2);

/** Road and rally rubber works from the first metre and only dislikes being cooked */
const ROAD_RUBBER: RubberSpec = { cold: 1, low: 80, high: 115, burnt: 230, fade: 0.35, flex: 0.6, start: 30 };
/** Pirelli's soft slick of 2023: works at 85 to 115 °C (its published window), blankets at 70 °C, slippery when cold */
const F1_SOFT: RubberSpec = { cold: 0.78, low: 92, high: 122, burnt: 190, fade: 0.4, flex: 1.6, start: 70 };
/** Its intermediate: softer, and at home in cooler water */
const F1_INTER: RubberSpec = { cold: 0.88, low: 60, high: 95, burnt: 160, fade: 0.45, flex: 1.6, start: 60 };

/** Grooves of 3 mm or so, on a car that would float off on slicks */
const F1_RAIN = { tread: 3.5, grip: 0.93, rubber: F1_INTER };

/** Vented iron disc, by its mass. Iron takes 500 J/kg K when warm. Loses half its heat in some three minutes at 100 km/h. */
const iron = (mass: number, pads: Pick<BrakeSpec, 'window' | 'coldBite' | 'fade'>, ducts = 1): BrakeSpec =>
  ({ heat: 500 * mass, area: 0.11, airStill: 3, airFlow: 0.55 * ducts, start: 25, carbon: false, ...pads });
/** Road pads are at their best from the start and fade past some 350 °C; rally pads want warmth and stand more */
const ROAD_PADS = { window: [0, 60, 340, 680] as BrakeSpec['window'], coldBite: 0.94, fade: 0.5 };
const RALLY_PADS = { window: [20, 180, 520, 820] as BrakeSpec['window'], coldBite: 0.9, fade: 0.4 };
/** Carbon disc and pads: light (the part that takes the heat of one stop is counted, not the whole disc), bites from 350 °C on and lives up to 1000 °C, burning away above that (Brembo). Big ducts. */
const carbon = (mass: number): BrakeSpec =>
  ({ heat: 1700 * mass, area: 0.07, airStill: 8, airFlow: 1.5, window: [80, 400, 950, 1300], coldBite: 0.6, fade: 0.3, start: 350, carbon: true });

/**
 * Alpine A110 (2017), 252 hp, with driver.
 *
 * Published: size, wheelbase, tracks, 1103 kg kerb weight, 18-inch tyres, Cd 0.32, 320 Nm at
 * 2000-5000 rpm, 185 kW at 6000 rpm, 7-speed dual clutch, 0-100 km/h in 4.5 s, 250 km/h limit.
 * Estimated: weight split, centre of gravity, springs and dampers, gear ratios, redline, inertias.
 */
export const ALPINE_A110: CarSpec = {
  id: 'a110',
  name: 'Alpine A110',
  drive: 'rwd',
  engineSound: 'i4',
  bodyProfile: 'a110',
  mass: 1178,
  cgHeight: 0.45,
  inertia: { x: 1250, y: 1400, z: 360 },
  front: {
    z: 1.355,
    halfTrack: 0.778,
    unsprungMass: 33,
    wheelInertia: 0.95,
    suspension: {
      springRate: 23500,
      bumpSlow: 1600,
      bumpFast: 800,
      reboundSlow: 2700,
      reboundFast: 1350,
      kneeVelocity: 0.12,
      antiRollRate: 13500,
      bumpTravel: 0.075,
      droopTravel: 0.09,
      rollCentreHeight: 0.06,
      antiPitch: 0.07,
      camber: -1.0 * deg,
      camberGain: -0.5,
      // Alignment and elastokinematics: estimated, typical of double wishbones (Milliken, Race Car Vehicle Dynamics, ch. 17 and 23)
      toe: 0.05 * deg,
      bumpToe: -0.06,
      sideCompliance: 1.2e-6,
      brakeCompliance: 0.4e-6,
      caster: 7 * deg,
    },
    tire: {
      radius: 0.311,
      rimRadius: 0.236,
      width: 0.205,
      verticalStiffness: 215000,
      verticalDamping: 450,
      muX: 1.25,
      muY: 1.05,
      nominalLoad: 2540,
      loadSensitivity: 0.09,
      peakSlipX: 0.1,
      peakSlipY: 0.14,
      shape: 1.45,
      relaxationX: 0.2,
      relaxationY: 0.4,
      rollingResistance: 0.012,
      pneumaticTrail: 0.032,
      pressure: 215e3,
      tread: 7,
      rubber: ROAD_RUBBER,
    },
    brakeTorque: 1800,
    handbrakeTorque: 0,
    brake: iron(8.6, ROAD_PADS),
  },
  rear: {
    z: -1.064,
    halfTrack: 0.7765,
    unsprungMass: 35,
    wheelInertia: 1.15,
    suspension: {
      springRate: 28000,
      bumpSlow: 2000,
      bumpFast: 1000,
      reboundSlow: 3300,
      reboundFast: 1650,
      kneeVelocity: 0.12,
      antiRollRate: 6500,
      bumpTravel: 0.085,
      droopTravel: 0.095,
      rollCentreHeight: 0.09,
      antiPitch: -0.07,
      camber: -1.6 * deg,
      camberGain: -0.45,
      toe: 0.12 * deg,
      bumpToe: 0.04,
      sideCompliance: -0.4e-6,
      brakeCompliance: -0.3e-6,
      caster: 0,
    },
    tire: {
      radius: 0.323,
      rimRadius: 0.236,
      width: 0.235,
      verticalStiffness: 240000,
      verticalDamping: 450,
      muX: 1.28,
      muY: 1.11,
      nominalLoad: 3240,
      loadSensitivity: 0.08,
      peakSlipX: 0.1,
      peakSlipY: 0.13,
      shape: 1.45,
      relaxationX: 0.2,
      relaxationY: 0.42,
      rollingResistance: 0.012,
      pneumaticTrail: 0.034,
      pressure: 225e3,
      tread: 7,
      rubber: ROAD_RUBBER,
    },
    brakeTorque: 1300,
    handbrakeTorque: 1900,
    brake: iron(7.6, ROAD_PADS),
  },
  steering: { maxAngle: 34 * deg },
  topSpeed: 250 / 3.6,
  aero: { dragArea: 0.62, liftAreaFront: 0.05, liftAreaRear: 0.02, height: 0.5, sideArea: 3.6, sideCentre: 0.35 },
  engine: {
    torqueCurve: [
      [0, 80], [1000, 165], [1500, 250], [2000, 320], [5000, 320],
      [5500, 309], [6000, 294.5], [6500, 265], [7000, 215], [7600, 110],
    ],
    idleRpm: 850,
    redlineRpm: 6600,
    limiterRpm: 6800,
    inertia: 0.14,
    frictionBase: 18,
    frictionPerRpm: 0.006,
    response: 0.05,
    turbo: { offBoost: 0.5, lag: 0.28 },
    transverse: true,
  },
  drivetrain: {
    gears: [3.75, 2.27, 1.55, 1.17, 0.95, 0.79, 0.64],
    reverse: -3.5,
    finalDrive: 3.95,
    efficiency: 0.91,
    clutchCapacity: 520,
    shiftTime: 0.1,
    dualClutch: true,
    // An open differential: only its own friction. Traction control brakes a spinning wheel.
    lsdPreload: 20,
    lsdRampPower: 0.06,
    lsdRampCoast: 0.06,
  },
};

/**
 * Audi Sport Quattro S1 (1985 Group B Rally), ~476 hp / 350 kW, with driver.
 *
 * Published: 1090 kg dry homologation weight (+75 kg driver = 1165 kg), shortened 2.224 m wheelbase,
 * permanent 4WD with mechanical LSDs and center diff, 2.1L 20V turbocharged inline-5 (350 kW @ 7500 rpm,
 * 480 Nm @ 5500 rpm), 5-speed close-ratio rally gearbox, 15-inch gravel rally tyres, high-downforce
 * Group B front air dam and bi-plane rear wing.
 */
export const AUDI_QUATTRO: CarSpec = {
  id: 'quattro',
  name: 'Audi Sport Quattro S1',
  drive: 'awd',
  frontTorqueShare: 0.4,
  centerDiffPreload: 95,
  centerDiffRamp: 0.38,
  engineSound: 'i5-turbo',
  bodyProfile: 'quattro',
  mass: 1165,
  cgHeight: 0.52,
  inertia: { x: 1180, y: 1360, z: 390 },
  front: {
    z: 1.023,
    halfTrack: 0.785,
    unsprungMass: 36,
    wheelInertia: 1.05,
    suspension: {
      springRate: 22000,
      bumpSlow: 2150,
      bumpFast: 1850,
      reboundSlow: 3700,
      reboundFast: 2800,
      kneeVelocity: 0.18,
      antiRollRate: 8400,
      bumpTravel: 0.14,
      droopTravel: 0.15,
      rollCentreHeight: 0.1,
      antiPitch: 0.06,
      camber: -1.5 * deg,
      camberGain: -0.45,
      // Rally set-up on struts: a little toe-out to turn in on gravel, stiff joints instead of rubber
      toe: -0.1 * deg,
      bumpToe: -0.05,
      sideCompliance: 0.8e-6,
      brakeCompliance: 0.3e-6,
      caster: 3 * deg,
    },
    tire: {
      radius: 0.325,
      rimRadius: 0.195,
      width: 0.215,
      verticalStiffness: 185000,
      verticalDamping: 520,
      muX: 1.24,
      muY: 1.11,
      nominalLoad: 3060,
      loadSensitivity: 0.08,
      peakSlipX: 0.13,
      peakSlipY: 0.17,
      shape: 1.32,
      relaxationX: 0.24,
      relaxationY: 0.36,
      rollingResistance: 0.015,
      pneumaticTrail: 0.036,
      pressure: 180e3,
      tread: 9,
      rubber: ROAD_RUBBER,
    },
    brakeTorque: 2150,
    handbrakeTorque: 0,
    brake: iron(8.2, RALLY_PADS, 1.6),
  },
  rear: {
    z: -1.201,
    halfTrack: 0.785,
    unsprungMass: 35,
    wheelInertia: 1.05,
    suspension: {
      springRate: 20500,
      bumpSlow: 2000,
      bumpFast: 1750,
      reboundSlow: 3450,
      reboundFast: 2600,
      kneeVelocity: 0.18,
      antiRollRate: 9100,
      bumpTravel: 0.14,
      droopTravel: 0.15,
      rollCentreHeight: 0.12,
      antiPitch: -0.08,
      camber: -1.4 * deg,
      camberGain: -0.4,
      toe: 0.25 * deg,
      bumpToe: 0.03,
      sideCompliance: -0.6e-6,
      brakeCompliance: -0.2e-6,
      caster: 0,
    },
    tire: {
      radius: 0.325,
      rimRadius: 0.195,
      width: 0.215,
      verticalStiffness: 185000,
      verticalDamping: 520,
      muX: 1.24,
      muY: 1.04,
      nominalLoad: 2650,
      loadSensitivity: 0.08,
      peakSlipX: 0.13,
      peakSlipY: 0.17,
      shape: 1.32,
      relaxationX: 0.24,
      relaxationY: 0.48,
      rollingResistance: 0.015,
      pneumaticTrail: 0.036,
      pressure: 180e3,
      tread: 9,
      rubber: ROAD_RUBBER,
    },
    brakeTorque: 1550,
    handbrakeTorque: 2750,
    brake: iron(7, RALLY_PADS, 1.4),
  },
  steering: { maxAngle: 39 * deg },
  topSpeed: 225 / 3.6,
  aero: { dragArea: 0.88, liftAreaFront: -0.22, liftAreaRear: -0.34, height: 0.58, sideArea: 4.2, sideCentre: 0.12 },
  engine: {
    // 2.1L 20V Inline-5 KKK K27 Turbo: modest off-boost low end, ferocious surge 3500-5500 rpm (480 Nm),
    // holding hard to 7500 rpm (~350 kW / 476 PS).
    torqueCurve: [
      [0, 75], [1000, 125], [2000, 175], [3000, 230], [3500, 290], [4200, 395],
      [5000, 468], [5500, 480], [6200, 474], [7000, 460], [7500, 445], [7800, 415], [8200, 320],
    ],
    idleRpm: 1050,
    redlineRpm: 7800,
    limiterRpm: 8000,
    inertia: 0.16,
    frictionBase: 22,
    frictionPerRpm: 0.007,
    response: 0.045,
    turbo: { offBoost: 0.38, lag: 0.36 },
    transverse: false,
  },
  drivetrain: {
    drive: 'awd',
    frontTorqueShare: 0.4,
    centerDiffPreload: 95,
    centerDiffRamp: 0.38,
    gears: [2.85, 2.02, 1.5, 1.16, 0.92],
    reverse: -3.2,
    finalDrive: 4.35,
    efficiency: 0.88,
    clutchCapacity: 780,
    shiftTime: 0.13,
    dualClutch: false,
    lsdPreload: 90,
    lsdRampPower: 0.45,
    lsdRampCoast: 0.3,
  },
};

/**
 * Oracle Red Bull Racing RB19 (2023 Formula 1), ~1000 hp / 735 kW combined Honda RBPT 1.6L V6
 * Turbo-Hybrid + 120 kW MGU-K ERS, with driver (FIA minimum 798 kg).
 *
 * Published / Spa-spec: 798 kg mass, 3.60 m wheelbase, 18-inch Pirelli P Zero Soft slicks,
 * high-efficiency Venturi ground-effect floor & Spa-spec wings, 8-speed seamless gearbox,
 * carbon-ceramic brakes.
 */
export const RED_BULL_RB19: CarSpec = {
  id: 'rb19',
  name: 'Red Bull RB19 (F1)',
  drive: 'rwd',
  engineSound: 'f1-v6',
  bodyProfile: 'rb19',
  mass: 798,
  cgHeight: 0.29,
  inertia: { x: 520, y: 690, z: 165 },
  front: {
    z: 1.96,
    halfTrack: 0.845,
    unsprungMass: 21,
    wheelInertia: 0.72,
    suspension: {
      springRate: 145000,
      bumpSlow: 5800,
      bumpFast: 3400,
      reboundSlow: 7400,
      reboundFast: 4400,
      kneeVelocity: 0.14,
      antiRollRate: 48000,
      bumpTravel: 0.065,
      droopTravel: 0.055,
      rollCentreHeight: 0.03,
      antiPitch: 0.09,
      camber: -3.0 * deg,
      camberGain: -0.35,
      // Rigid arms, no rubber. Toe-out in front and toe-in behind, as Pirelli's camber and toe sheets show for every team
      toe: -0.1 * deg,
      bumpToe: -0.01,
      sideCompliance: 0.12e-6,
      brakeCompliance: 0.05e-6,
      caster: 9 * deg,
    },
    tire: {
      radius: 0.36,
      rimRadius: 0.229,
      width: 0.305,
      verticalStiffness: 340000,
      verticalDamping: 720,
      muX: 1.72,
      muY: 1.78,
      nominalLoad: 3200,
      loadSensitivity: 0.06,
      peakSlipX: 0.09,
      peakSlipY: 0.115,
      shape: 1.48,
      relaxationX: 0.14,
      relaxationY: 0.26,
      rollingResistance: 0.011,
      pneumaticTrail: 0.028,
      pressure: 160e3,
      tread: 0,
      rubber: F1_SOFT,
      rain: F1_RAIN,
    },
    brakeTorque: 3600,
    handbrakeTorque: 0,
    brake: carbon(1.1),
  },
  rear: {
    z: -1.64,
    halfTrack: 0.805,
    unsprungMass: 23,
    wheelInertia: 0.88,
    suspension: {
      springRate: 175000,
      bumpSlow: 5800,
      bumpFast: 3400,
      reboundSlow: 7400,
      reboundFast: 4400,
      kneeVelocity: 0.14,
      antiRollRate: 42000,
      bumpTravel: 0.065,
      droopTravel: 0.055,
      rollCentreHeight: 0.03,
      antiPitch: -0.09,
      camber: -1.8 * deg,
      camberGain: -0.35,
      toe: 0.15 * deg,
      bumpToe: 0.01,
      sideCompliance: -0.05e-6,
      brakeCompliance: -0.05e-6,
      caster: 0,
    },
    tire: {
      radius: 0.36,
      rimRadius: 0.229,
      width: 0.405,
      verticalStiffness: 340000,
      verticalDamping: 720,
      muX: 1.72,
      muY: 1.84,
      nominalLoad: 3800,
      loadSensitivity: 0.06,
      peakSlipX: 0.09,
      peakSlipY: 0.115,
      shape: 1.48,
      relaxationX: 0.14,
      relaxationY: 0.26,
      rollingResistance: 0.011,
      pneumaticTrail: 0.028,
      pressure: 145e3,
      tread: 0,
      rubber: F1_SOFT,
      rain: F1_RAIN,
    },
    brakeTorque: 2400,
    handbrakeTorque: 2400,
    brake: carbon(0.8),
  },
  steering: { maxAngle: 23 * deg },
  topSpeed: 355 / 3.6,
  aero: {
    dragArea: 1.18, liftAreaFront: -1.55, liftAreaRear: -2.05, height: 0.36, sideArea: 3, sideCentre: -0.2,
    floor: F1_FLOOR,
  },
  engine: {
    // Honda RBPT 1.6L V6 Turbo-Hybrid + 120 kW MGU-K ERS:
    // ~640 Nm mid-range torque peak, ~540-580 Nm at 11,500-13,000 rpm (~735 kW / 1000 hp).
    torqueCurve: [
      [0, 120], [3000, 310], [4200, 410], [5500, 520], [7000, 600], [8500, 640],
      [9500, 635], [10500, 615], [11500, 585], [12000, 580], [12500, 562],
      [13000, 540], [13500, 495], [14200, 380],
    ],
    idleRpm: 4200,
    redlineRpm: 13200,
    limiterRpm: 13800,
    inertia: 0.085,
    frictionBase: 20,
    frictionPerRpm: 0.004,
    response: 0.025,
    turbo: { offBoost: 0.78, lag: 0.08 },
    transverse: false,
  },
  drivetrain: {
    gears: [3.2, 2.5, 2.02, 1.66, 1.39, 1.19, 1.03, 0.9],
    reverse: -3.2,
    finalDrive: 5.3,
    efficiency: 0.94,
    clutchCapacity: 980,
    shiftTime: 0.025,
    dualClutch: true,
    lsdPreload: 110,
    lsdRampPower: 0.55,
    lsdRampCoast: 0.35,
  },
};

/** The floors of the five teams differ in how low they like to run and how badly they take leaving that height. All estimated. */
const floorOf = (front: number, rear: number, share: number): AeroSpec['floor'] => ({ ...F1_FLOOR, share, best: [front, rear] });

function deriveF1Spec(
  base: CarSpec,
  overrides: {
    id: F1CarId;
    name: string;
    topSpeed: number;
    aero: Omit<AeroSpec, 'sideArea' | 'sideCentre'>;
    torqueCurve: [number, number][];
    redlineRpm?: number;
    limiterRpm?: number;
    response?: number;
    frontSpringRate?: number;
    frontAntiRollRate?: number;
    frontBrakeTorque?: number;
    rearSpringRate?: number;
    rearAntiRollRate?: number;
    rearBrakeTorque?: number;
    lsdPreload?: number;
    lsdRampPower?: number;
  },
): CarSpec {
  return {
    ...base,
    id: overrides.id,
    name: overrides.name,
    inertia: { ...base.inertia },
    front: {
      ...base.front,
      brakeTorque: overrides.frontBrakeTorque ?? base.front.brakeTorque,
      suspension: {
        ...base.front.suspension,
        springRate: overrides.frontSpringRate ?? base.front.suspension.springRate,
        antiRollRate: overrides.frontAntiRollRate ?? base.front.suspension.antiRollRate,
      },
      tire: { ...base.front.tire },
    },
    rear: {
      ...base.rear,
      brakeTorque: overrides.rearBrakeTorque ?? base.rear.brakeTorque,
      handbrakeTorque: overrides.rearBrakeTorque ?? base.rear.handbrakeTorque,
      suspension: {
        ...base.rear.suspension,
        springRate: overrides.rearSpringRate ?? base.rear.suspension.springRate,
        antiRollRate: overrides.rearAntiRollRate ?? base.rear.suspension.antiRollRate,
      },
      tire: { ...base.rear.tire },
    },
    steering: { ...base.steering },
    topSpeed: overrides.topSpeed,
    aero: { ...base.aero, ...overrides.aero },
    engine: {
      ...base.engine,
      torqueCurve: overrides.torqueCurve,
      redlineRpm: overrides.redlineRpm ?? base.engine.redlineRpm,
      limiterRpm: overrides.limiterRpm ?? base.engine.limiterRpm,
      response: overrides.response ?? base.engine.response,
      turbo: base.engine.turbo ? { ...base.engine.turbo } : undefined,
    },
    drivetrain: {
      ...base.drivetrain,
      gears: [...base.drivetrain.gears],
      lsdPreload: overrides.lsdPreload ?? base.drivetrain.lsdPreload,
      lsdRampPower: overrides.lsdRampPower ?? base.drivetrain.lsdRampPower,
    },
  };
}

/**
 * Mercedes-AMG F1 W14 E Performance (2023 P2 Constructors, #44 Hamilton).
 * Planted rear downforce and smooth Mercedes-AMG M14 E Performance hybrid delivery.
 */
export const MERCEDES_W14: CarSpec = deriveF1Spec(RED_BULL_RB19, {
  id: 'w14',
  name: 'Mercedes-AMG W14 (F1)',
  topSpeed: 353 / 3.6,
  aero: { dragArea: 1.20, liftAreaFront: -1.56, liftAreaRear: -2.09, height: 0.36, floor: floorOf(0.027, 0.036, 0.52) },
  torqueCurve: [
    [0, 120], [3000, 315], [4200, 418], [5500, 526], [7000, 606], [8500, 642],
    [9500, 636], [10500, 618], [11500, 588], [12000, 580], [12500, 560],
    [13000, 536], [13500, 492], [14200, 378],
  ],
  rearAntiRollRate: 43500,
  lsdPreload: 112,
});

/**
 * Scuderia Ferrari SF-23 (2023 P3 Constructors, #16 Leclerc).
 * Low-drag Kemmel Straight rocket with punchy Ferrari 066/10 top-end power.
 */
export const FERRARI_SF23: CarSpec = deriveF1Spec(RED_BULL_RB19, {
  id: 'sf23',
  name: 'Ferrari SF-23 (F1)',
  topSpeed: 358 / 3.6,
  aero: { dragArea: 1.155, liftAreaFront: -1.52, liftAreaRear: -2.00, height: 0.36, floor: floorOf(0.024, 0.03, 0.57) },
  torqueCurve: [
    [0, 120], [3000, 308], [4200, 408], [5500, 518], [7000, 598], [8500, 638],
    [9500, 638], [10500, 622], [11500, 594], [12000, 588], [12500, 570],
    [13000, 548], [13500, 505], [14200, 390],
  ],
  redlineRpm: 13300,
  limiterRpm: 13900,
  frontAntiRollRate: 47000,
  lsdPreload: 115,
});

/**
 * McLaren MCL60 (2023 P4 Constructors, #4 Norris — Austria/Spa upgrade spec).
 * Razor-sharp Eau Rouge / Pouhon high-speed downforce and crisp aero balance.
 */
export const MCLAREN_MCL60: CarSpec = deriveF1Spec(RED_BULL_RB19, {
  id: 'mcl60',
  name: 'McLaren MCL60 (F1)',
  topSpeed: 352 / 3.6,
  aero: { dragArea: 1.21, liftAreaFront: -1.61, liftAreaRear: -2.11, height: 0.36, floor: floorOf(0.025, 0.031, 0.58) },
  torqueCurve: [
    [0, 120], [3000, 312], [4200, 414], [5500, 524], [7000, 604], [8500, 640],
    [9500, 636], [10500, 617], [11500, 587], [12000, 581], [12500, 562],
    [13000, 538], [13500, 494], [14200, 380],
  ],
  response: 0.023,
  frontSpringRate: 149000,
  rearSpringRate: 179000,
});

/**
 * Aston Martin Aramco AMR23 (2023 P5 Constructors, #14 Alonso).
 * Strong La Source / Bus Stop low-speed mechanical traction, braking confidence, and firmer LSD lock.
 */
export const ASTON_AMR23: CarSpec = deriveF1Spec(RED_BULL_RB19, {
  id: 'amr23',
  name: 'Aston Martin AMR23 (F1)',
  topSpeed: 352 / 3.6,
  aero: { dragArea: 1.20, liftAreaFront: -1.58, liftAreaRear: -2.07, height: 0.36, floor: floorOf(0.028, 0.034, 0.53) },
  torqueCurve: [
    [0, 122], [3000, 320], [4200, 424], [5500, 532], [7000, 610], [8500, 646],
    [9500, 637], [10500, 615], [11500, 584], [12000, 578], [12500, 558],
    [13000, 535], [13500, 490], [14200, 376],
  ],
  frontSpringRate: 141000,
  rearSpringRate: 171000,
  frontBrakeTorque: 3680,
  rearBrakeTorque: 2460,
  lsdPreload: 125,
  lsdRampPower: 0.58,
});

export const CAR_SPECS: Record<CarId, CarSpec> = {
  a110: ALPINE_A110,
  quattro: AUDI_QUATTRO,
  rb19: RED_BULL_RB19,
  w14: MERCEDES_W14,
  sf23: FERRARI_SF23,
  mcl60: MCLAREN_MCL60,
  amr23: ASTON_AMR23,
};

/** Solo-mode car selector list (strictly untouched: Alpine A110, Audi Quattro S1, Red Bull RB19). */
export const CARS: readonly { id: CarId; name: string }[] = [
  { id: 'a110', name: 'Alpine A110' },
  { id: 'quattro', name: 'Audi Sport Quattro S1' },
  { id: 'rb19', name: 'Red Bull RB19 (F1)' },
];

/** Top 5 2023 Formula 1 Constructors' Championship cars selectable in Spa Multiplayer. */
export const F1_2023_CARS: readonly F1TeamMeta[] = [
  {
    id: 'rb19',
    name: 'Red Bull RB19',
    team: 'Oracle Red Bull Racing',
    driver: 'M. Verstappen',
    number: 1,
    rank: 1,
    primaryHex: '#0c1630',
    accentHex: '#fcd700',
    stats: { speed: 95, aero: 97, traction: 94 },
  },
  {
    id: 'w14',
    name: 'Mercedes-AMG W14',
    team: 'Mercedes-AMG PETRONAS F1',
    driver: 'L. Hamilton',
    number: 44,
    rank: 2,
    primaryHex: '#111317',
    accentHex: '#00d2be',
    stats: { speed: 92, aero: 95, traction: 95 },
  },
  {
    id: 'sf23',
    name: 'Ferrari SF-23',
    team: 'Scuderia Ferrari',
    driver: 'C. Leclerc',
    number: 16,
    rank: 3,
    primaryHex: '#dc0000',
    accentHex: '#ffeb00',
    stats: { speed: 99, aero: 91, traction: 93 },
  },
  {
    id: 'mcl60',
    name: 'McLaren MCL60',
    team: 'McLaren Formula 1 Team',
    driver: 'L. Norris',
    number: 4,
    rank: 4,
    primaryHex: '#ff8000',
    accentHex: '#47c7fc',
    stats: { speed: 91, aero: 99, traction: 92 },
  },
  {
    id: 'amr23',
    name: 'Aston Martin AMR23',
    team: 'Aston Martin Aramco Cognizant',
    driver: 'F. Alonso',
    number: 14,
    rank: 5,
    primaryHex: '#00594f',
    accentHex: '#cedc00',
    stats: { speed: 92, aero: 94, traction: 98 },
  },
];
