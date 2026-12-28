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
}

export type CarId = 'a110' | 'quattro' | 'rb19';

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
  aero: {
    dragArea: number;
    /** Lift areas (positive = lift) at each axle */
    liftAreaFront: number;
    liftAreaRear: number;
    height: number;
  };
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
    },
    tire: {
      radius: 0.311,
      rimRadius: 0.236,
      width: 0.205,
      verticalStiffness: 215000,
      verticalDamping: 450,
      muX: 1.25,
      muY: 1.02,
      nominalLoad: 2540,
      loadSensitivity: 0.09,
      peakSlipX: 0.1,
      peakSlipY: 0.14,
      shape: 1.45,
      relaxationX: 0.2,
      relaxationY: 0.4,
      rollingResistance: 0.012,
      pneumaticTrail: 0.032,
    },
    brakeTorque: 1800,
    handbrakeTorque: 0,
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
    },
    tire: {
      radius: 0.323,
      rimRadius: 0.236,
      width: 0.235,
      verticalStiffness: 240000,
      verticalDamping: 450,
      muX: 1.28,
      muY: 1.08,
      nominalLoad: 3240,
      loadSensitivity: 0.08,
      peakSlipX: 0.1,
      peakSlipY: 0.13,
      shape: 1.45,
      relaxationX: 0.2,
      relaxationY: 0.42,
      rollingResistance: 0.012,
      pneumaticTrail: 0.034,
    },
    brakeTorque: 1300,
    handbrakeTorque: 1900,
  },
  steering: { maxAngle: 34 * deg },
  topSpeed: 250 / 3.6,
  aero: { dragArea: 0.62, liftAreaFront: 0.05, liftAreaRear: 0.02, height: 0.5 },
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
    },
    brakeTorque: 2150,
    handbrakeTorque: 0,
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
      antiRollRate: 9600,
      bumpTravel: 0.14,
      droopTravel: 0.15,
      rollCentreHeight: 0.12,
      antiPitch: -0.08,
      camber: -1.4 * deg,
      camberGain: -0.4,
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
    },
    brakeTorque: 1550,
    handbrakeTorque: 2750,
  },
  steering: { maxAngle: 39 * deg },
  topSpeed: 225 / 3.6,
  aero: { dragArea: 0.88, liftAreaFront: -0.22, liftAreaRear: -0.34, height: 0.58 },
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
    },
    brakeTorque: 3600,
    handbrakeTorque: 0,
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
    },
    brakeTorque: 2400,
    handbrakeTorque: 2400,
  },
  steering: { maxAngle: 23 * deg },
  topSpeed: 355 / 3.6,
  aero: { dragArea: 1.18, liftAreaFront: -1.55, liftAreaRear: -2.05, height: 0.36 },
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

export const CAR_SPECS: Record<CarId, CarSpec> = {
  a110: ALPINE_A110,
  quattro: AUDI_QUATTRO,
  rb19: RED_BULL_RB19,
};

export const CARS: readonly { id: CarId; name: string }[] = [
  { id: 'a110', name: 'Alpine A110' },
  { id: 'quattro', name: 'Audi Sport Quattro S1' },
  { id: 'rb19', name: 'Red Bull RB19 (F1)' },
];
