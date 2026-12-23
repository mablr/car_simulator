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

export interface BodySpec {
  scaleX: number;
  scaleY: number;
  scaleZFront: number;
  scaleZRear: number;
  /** Minimum underside height above road, m */
  floorY: number;
  /** Crush strength multiplier relative to the aluminium A110 */
  strengthScale: number;
}

export interface FlightSpec {
  /** Hover energy drain per second (fraction of 0..1 tank) */
  drainRate: number;
  /** Fast recharge rate per second while on wheels (fraction of 0..1 tank) */
  rechargeRate: number;
  /** Maximum cruise speed in VTOL flight, m/s */
  maxSpeed: number;
  /** Maximum vertical climb rate in VTOL flight, m/s */
  climbSpeed: number;
  /** Whether the 4 wheels fold horizontally into downward VTOL thruster pods */
  foldingWheels?: boolean;
}

/** Default VTOL flight profile for vehicles without a custom `flight` spec (Alpine & Urus). */
export const DEFAULT_FLIGHT_SPEC: Readonly<Required<FlightSpec>> = {
  drainRate: 0.105,
  rechargeRate: 0.32,
  maxSpeed: 84,
  climbSpeed: 19,
  foldingWheels: false,
};

export interface CarSpec {
  /** Kerb mass plus driver */
  mass: number;
  cgHeight: number;
  /** Sprung-body inertia about pitch (x), yaw (y), roll (z) */
  inertia: { x: number; y: number; z: number };
  /** Optional crush-shell dimensions (defaults to Alpine A110 when omitted) */
  body?: BodySpec;
  /** Optional VTOL flight profile (defaults to `DEFAULT_FLIGHT_SPEC` when omitted) */
  flight?: FlightSpec;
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
    /** Pure electric motor: direct-drive zero-RPM torque without dry launch-clutch slip */
    electric?: boolean;
  };
  drivetrain: {
    /** Driven axles: rear-wheel drive (default) or torque-splitting all-wheel drive */
    drive?: 'rwd' | 'awd';
    /** Share of axle torque routed to the front axle when `drive === 'awd'` (default 0.4) */
    frontSplit?: number;
    /** Center differential preload torque when `drive === 'awd'`, Nm */
    centerPreload?: number;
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
    // An open differential: only its own friction. Stability control brakes a spinning wheel.
    lsdPreload: 20,
    lsdRampPower: 0.06,
    lsdRampCoast: 0.06,
  },
};

/**
 * Lamborghini Urus Performante Cyber-SUV (2077), 666 PS / 850 Nm 4.0L Twin-Turbo V8, AWD.
 *
 * 2,150 kg kerb+driver, 3.00 m wheelbase, wide muscular track, 23" staggered performance tyres,
 * 8-speed lightning dual-clutch/ZF transmission, 38/62 rear-biased Torsen AWD, compliant long-travel
 * suspension built to devour Copacabana kerbs and cyber stunt-ramp landings.
 */
export const URUS_2077: CarSpec = {
  mass: 2150,
  cgHeight: 0.63,
  inertia: { x: 3400, y: 3750, z: 860 },
  body: {
    scaleX: 1.13,
    scaleY: 1.3,
    scaleZFront: 1.14,
    scaleZRear: 1.24,
    floorY: 0.33,
    strengthScale: 1.65,
  },
  front: {
    z: 1.52,
    halfTrack: 0.86,
    unsprungMass: 48,
    wheelInertia: 1.75,
    suspension: {
      springRate: 48000,
      bumpSlow: 3400,
      bumpFast: 1350,
      reboundSlow: 5200,
      reboundFast: 2100,
      kneeVelocity: 0.14,
      antiRollRate: 32000,
      bumpTravel: 0.135,
      droopTravel: 0.125,
      rollCentreHeight: 0.13,
      antiPitch: 0.1,
      camber: -1.1 * deg,
      camberGain: -0.45,
    },
    tire: {
      radius: 0.372,
      rimRadius: 0.292,
      width: 0.285,
      verticalStiffness: 285000,
      verticalDamping: 650,
      muX: 1.32,
      muY: 1.12,
      nominalLoad: 5200,
      loadSensitivity: 0.08,
      peakSlipX: 0.11,
      peakSlipY: 0.145,
      shape: 1.42,
      relaxationX: 0.22,
      relaxationY: 0.42,
      rollingResistance: 0.013,
      pneumaticTrail: 0.036,
    },
    brakeTorque: 4200,
    handbrakeTorque: 0,
  },
  rear: {
    z: -1.48,
    halfTrack: 0.87,
    unsprungMass: 50,
    wheelInertia: 1.95,
    suspension: {
      springRate: 52000,
      bumpSlow: 3700,
      bumpFast: 1450,
      reboundSlow: 5600,
      reboundFast: 2300,
      kneeVelocity: 0.14,
      antiRollRate: 22000,
      bumpTravel: 0.135,
      droopTravel: 0.125,
      rollCentreHeight: 0.16,
      antiPitch: -0.1,
      camber: -1.5 * deg,
      camberGain: -0.4,
    },
    tire: {
      radius: 0.376,
      rimRadius: 0.292,
      width: 0.325,
      verticalStiffness: 300000,
      verticalDamping: 650,
      muX: 1.35,
      muY: 1.16,
      nominalLoad: 5350,
      loadSensitivity: 0.075,
      peakSlipX: 0.11,
      peakSlipY: 0.14,
      shape: 1.42,
      relaxationX: 0.22,
      relaxationY: 0.44,
      rollingResistance: 0.013,
      pneumaticTrail: 0.038,
    },
    brakeTorque: 3000,
    handbrakeTorque: 3800,
  },
  steering: { maxAngle: 35 * deg },
  topSpeed: 85,
  aero: { dragArea: 0.94, liftAreaFront: -0.06, liftAreaRear: -0.12, height: 0.72 },
  engine: {
    torqueCurve: [
      [0, 260],
      [800, 420],
      [1400, 680],
      [1800, 850],
      [4500, 850],
      [5500, 850],
      [6000, 780],
      [6500, 710],
      [6800, 650],
      [7400, 380],
    ],
    idleRpm: 800,
    redlineRpm: 6800,
    limiterRpm: 7000,
    inertia: 0.24,
    frictionBase: 32,
    frictionPerRpm: 0.011,
    response: 0.045,
    turbo: { offBoost: 0.72, lag: 0.16 },
    transverse: false,
  },
  drivetrain: {
    drive: 'awd',
    frontSplit: 0.38,
    centerPreload: 55,
    gears: [4.45, 2.95, 2.1, 1.62, 1.28, 1.02, 0.84, 0.68],
    reverse: -3.5,
    finalDrive: 3.25,
    efficiency: 0.9,
    clutchCapacity: 1350,
    shiftTime: 0.08,
    dualClutch: true,
    lsdPreload: 65,
    lsdRampPower: 0.28,
    lsdRampCoast: 0.14,
  },
};

/**
 * Tesla Cybercab-2077, 575 PS / 750 Nm Dual-Motor Electric AWD VTOL Coupe.
 *
 * 1,580 kg kerb+driver, ultra-low 0.48 m underfloor battery CG, 2.76 m wheelbase, 0.44 m² CdA
 * teardrop aero wedge, instant 750 Nm electric torque with 2-speed lightning DCT (0-100 km/h ~2.8 s,
 * 292 km/h ground limit), and flagship folding-wheel VTOL antigrav flight mode.
 */
export const CYBERCAB_2077: CarSpec = {
  mass: 1580,
  cgHeight: 0.48,
  inertia: { x: 2050, y: 2280, z: 540 },
  body: {
    scaleX: 1.1,
    scaleY: 1.11,
    scaleZFront: 1.02,
    scaleZRear: 1.1,
    floorY: 0.21,
    strengthScale: 1.38,
  },
  flight: {
    drainRate: 0.072,
    rechargeRate: 0.4,
    maxSpeed: 96,
    climbSpeed: 24,
    foldingWheels: true,
  },
  front: {
    z: 1.4,
    halfTrack: 0.8,
    unsprungMass: 38,
    wheelInertia: 1.25,
    suspension: {
      springRate: 34000,
      bumpSlow: 2400,
      bumpFast: 1050,
      reboundSlow: 3800,
      reboundFast: 1650,
      kneeVelocity: 0.13,
      antiRollRate: 21000,
      bumpTravel: 0.095,
      droopTravel: 0.105,
      rollCentreHeight: 0.08,
      antiPitch: 0.08,
      camber: -1.1 * deg,
      camberGain: -0.48,
    },
    tire: {
      radius: 0.342,
      rimRadius: 0.258,
      width: 0.245,
      verticalStiffness: 245000,
      verticalDamping: 520,
      muX: 1.34,
      muY: 1.15,
      nominalLoad: 3820,
      loadSensitivity: 0.08,
      peakSlipX: 0.105,
      peakSlipY: 0.135,
      shape: 1.44,
      relaxationX: 0.2,
      relaxationY: 0.4,
      rollingResistance: 0.01,
      pneumaticTrail: 0.034,
    },
    brakeTorque: 3100,
    handbrakeTorque: 0,
  },
  rear: {
    z: -1.36,
    halfTrack: 0.8,
    unsprungMass: 40,
    wheelInertia: 1.35,
    suspension: {
      springRate: 36500,
      bumpSlow: 2600,
      bumpFast: 1150,
      reboundSlow: 4100,
      reboundFast: 1800,
      kneeVelocity: 0.13,
      antiRollRate: 14500,
      bumpTravel: 0.1,
      droopTravel: 0.105,
      rollCentreHeight: 0.1,
      antiPitch: -0.08,
      camber: -1.5 * deg,
      camberGain: -0.44,
    },
    tire: {
      radius: 0.348,
      rimRadius: 0.258,
      width: 0.265,
      verticalStiffness: 255000,
      verticalDamping: 520,
      muX: 1.38,
      muY: 1.19,
      nominalLoad: 3940,
      loadSensitivity: 0.075,
      peakSlipX: 0.105,
      peakSlipY: 0.135,
      shape: 1.44,
      relaxationX: 0.2,
      relaxationY: 0.42,
      rollingResistance: 0.01,
      pneumaticTrail: 0.036,
    },
    brakeTorque: 2200,
    handbrakeTorque: 2800,
  },
  steering: { maxAngle: 35 * deg },
  topSpeed: 81,
  aero: { dragArea: 0.44, liftAreaFront: -0.05, liftAreaRear: -0.1, height: 0.54 },
  engine: {
    torqueCurve: [
      [0, 750],
      [2500, 750],
      [5200, 750],
      [6500, 620],
      [8000, 505],
      [9500, 420],
      [11000, 355],
      [12500, 290],
      [13500, 210],
    ],
    idleRpm: 0,
    redlineRpm: 11000,
    limiterRpm: 13200,
    inertia: 0.12,
    frictionBase: 10,
    frictionPerRpm: 0.0025,
    response: 0.015,
    transverse: true,
    electric: true,
  },
  drivetrain: {
    drive: 'awd',
    frontSplit: 0.44,
    centerPreload: 65,
    gears: [2.6, 1.45],
    reverse: -2.6,
    finalDrive: 3.4,
    efficiency: 0.95,
    clutchCapacity: 1200,
    shiftTime: 0.05,
    dualClutch: true,
    lsdPreload: 55,
    lsdRampPower: 0.24,
    lsdRampCoast: 0.12,
  },
};

export type CarId = 'alpine' | 'urus' | 'cybercab';

export interface CarCatalogEntry {
  id: CarId;
  name: string;
  subtitle: string;
  spec: CarSpec;
  drivetrain: string;
  power: string;
  weight: string;
  audioProfile: 'alpine' | 'v8' | 'electric';
}

export const CAR_CATALOG: readonly CarCatalogEntry[] = [
  {
    id: 'alpine',
    name: 'Alpine A110-2077',
    subtitle: 'Mid-Engine Drift Coupe',
    spec: ALPINE_A110,
    drivetrain: 'RWD',
    power: '252 PS',
    weight: '1,103 kg',
    audioProfile: 'alpine',
  },
  {
    id: 'urus',
    name: 'Lamborghini Urus-2077',
    subtitle: 'Twin-Turbo V8 Cyber-SUV',
    spec: URUS_2077,
    drivetrain: 'AWD',
    power: '666 PS',
    weight: '2,150 kg',
    audioProfile: 'v8',
  },
  {
    id: 'cybercab',
    name: 'Tesla Cybercab-2077',
    subtitle: 'Dual-Motor Electric VTOL',
    spec: CYBERCAB_2077,
    drivetrain: 'AWD',
    power: '575 PS',
    weight: '1,580 kg',
    audioProfile: 'electric',
  },
];

export function getCarEntry(id: CarId): CarCatalogEntry {
  for (let i = 0; i < CAR_CATALOG.length; i++) {
    if (CAR_CATALOG[i].id === id) return CAR_CATALOG[i];
  }
  return CAR_CATALOG[0];
}
