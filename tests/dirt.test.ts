import { describe, expect, it } from 'vitest';
import { Driver } from '../src/input';
import { StabilityControl, TractionControl } from '../src/physics/assists';
import { AutoShifter } from '../src/physics/automatic';
import { ALPINE_A110, CYBERCAB_2077, URUS_2077 } from '../src/physics/carSpec';
import {
  FLAT,
  SURFACE_ASPHALT,
  SURFACE_COBBLES,
  SURFACE_DIRT,
  SURFACE_GRASS,
  createGroundSample,
  surfaceCode,
  type Ground,
  type GroundSample,
} from '../src/physics/ground';
import { Tire } from '../src/physics/tire';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import type { Touch } from '../src/ui/touch';

const DT = 0.001;
const IDLE: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

/** Authentic Portuguese gravel rally surface matching CityGround FEEL[5]. */
const FLAT_DIRT: Ground = {
  sample(_x: number, _z: number, out?: GroundSample): GroundSample {
    const res = out ?? createGroundSample();
    res.height = 0;
    res.normal.set(0, 1, 0);
    res.grip = 0.72;
    res.drag = 2.1;
    res.kind = 'dirt';
    res.kerb = undefined;
    return res;
  },
};

function makeUniformGround(kind: GroundSample['kind'], grip: number, drag: number): Ground {
  return {
    sample(_x: number, _z: number, out?: GroundSample): GroundSample {
      const res = out ?? createGroundSample();
      res.height = 0;
      res.normal.set(0, 1, 0);
      res.grip = grip;
      res.drag = drag;
      res.kind = kind;
      res.kerb = undefined;
      return res;
    },
  };
}

function runCar(
  car: Vehicle,
  seconds: number,
  input: (t: number) => Partial<Controls>,
  each?: (t: number) => boolean | void,
) {
  const auto = new AutoShifter();
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    const t = i * DT;
    const c = { ...IDLE, ...input(t) };
    auto.update(car, c.throttle, c.brake, DT);
    car.step(c, DT);
    if (each?.(t)) return t;
  }
  return seconds;
}

/** Measure steady-state lateral tire force at a given slip angle (tan(alpha) = vy / vx). */
function steadyLateralForce(
  surface: GroundSample['kind'],
  slipAngleDeg: number,
  grip = 0.72,
  speed = 20,
): { fy: number; fx: number; rho: number; plowingDrag: number; roadTorque: number } {
  const tire = new Tire(ALPINE_A110.rear.tire);
  const rad = (slipAngleDeg * Math.PI) / 180;
  const vx = speed * Math.cos(rad);
  const vy = speed * Math.sin(rad);
  const omega = vx / tire.radius;
  const load = ALPINE_A110.rear.tire.nominalLoad;
  const buf = new Float64Array(12);
  buf[0] = load;
  buf[1] = vx;
  buf[2] = vy;
  buf[3] = omega;
  buf[4] = 0;
  buf[5] = grip;
  buf[6] = surface === 'dirt' ? 2.1 : 1.0;
  buf[7] = 1;
  buf[8] = 0.42;
  buf[9] = DT;
  buf[11] = surfaceCode(surface);

  for (let i = 0; i < 400; i++) {
    tire.stepPacked(buf);
  }
  return {
    fy: Math.abs(tire.fy),
    fx: tire.fx,
    rho: tire.rho,
    plowingDrag: tire.plowingDrag,
    roadTorque: buf[10],
  };
}

describe('ground surface codes', () => {
  it('maps asphalt, cobbles, grass, and dirt to distinct zero-alloc codes', () => {
    expect(SURFACE_ASPHALT).toBe(0);
    expect(SURFACE_COBBLES).toBe(1);
    expect(SURFACE_GRASS).toBe(2);
    expect(SURFACE_DIRT).toBe(3);
    expect(surfaceCode('asphalt')).toBe(SURFACE_ASPHALT);
    expect(surfaceCode('cobbles')).toBe(SURFACE_COBBLES);
    expect(surfaceCode('grass')).toBe(SURFACE_GRASS);
    expect(surfaceCode('dirt')).toBe(SURFACE_DIRT);
  });
});

describe('loose-gravel tire physics', () => {
  it('exhibits a wide progressive lateral slip plateau on dirt vs a sharp narrow peak on asphalt', () => {
    const asphalt8 = steadyLateralForce('asphalt', 8);
    const asphalt25 = steadyLateralForce('asphalt', 25);
    const asphalt35 = steadyLateralForce('asphalt', 35);

    const dirt6 = steadyLateralForce('dirt', 6);
    const asphalt6 = steadyLateralForce('asphalt', 6);
    const dirt8 = steadyLateralForce('dirt', 8);
    const dirt22 = steadyLateralForce('dirt', 22);
    const dirt30 = steadyLateralForce('dirt', 30);
    const dirt35 = steadyLateralForce('dirt', 35);

    // Asphalt peaks sharply near 8 deg and falls off at high slip angles
    expect(asphalt8.fy).toBeGreaterThan(asphalt25.fy);
    expect(asphalt35.fy).toBeLessThan(asphalt8.fy * 0.92);

    // Dirt builds more progressively at small slip angles (wide forgiving turn-in)
    expect(dirt6.fy).toBeLessThan(asphalt6.fy * 0.8);
    expect(dirt8.fy).toBeLessThan(asphalt8.fy * 0.85);

    // Dirt climbs into a wide, forgiving rally drift plateau across 20-35 deg with zero snap drop-off
    expect(dirt22.fy).toBeGreaterThan(dirt8.fy * 1.15);
    expect(dirt30.fy).toBeGreaterThan(dirt22.fy);
    expect(dirt35.fy).toBeGreaterThan(dirt22.fy);
    expect(dirt35.fy / dirt30.fy).toBeGreaterThan(0.98);
  });

  it('matches update(..., surface) and stepPacked(buf), and stays 100% backwards-compatible when buf[11] is omitted', () => {
    const spec = ALPINE_A110.front.tire;
    const tPacked = new Tire(spec);
    const tDirect = new Tire(spec);
    const buf = new Float64Array(12);
    buf[0] = spec.nominalLoad;
    buf[1] = 16;
    buf[2] = 6.5;
    buf[3] = 16 / spec.radius;
    buf[4] = -0.02;
    buf[5] = 0.72;
    buf[6] = 2.1;
    buf[7] = 1;
    buf[8] = 0.42;
    buf[9] = DT;
    buf[11] = SURFACE_DIRT;

    for (let i = 0; i < 120; i++) {
      tPacked.stepPacked(buf);
      tDirect.update(spec.nominalLoad, 16, 6.5, 16 / spec.radius, -0.02, 0.72, DT, 'dirt');
    }
    expect(tPacked.fx).toBeCloseTo(tDirect.fx, 1);
    expect(tPacked.fy).toBeCloseTo(tDirect.fy, 1);
    expect(tPacked.plowingDrag).toBeCloseTo(tDirect.plowingDrag, 4);

    // Legacy 11-slot buffer (no buf[11]) defaults strictly to asphalt
    const tLegacy = new Tire(spec);
    const tAsphalt = new Tire(spec);
    const legacyBuf = new Float64Array(11);
    const asphaltBuf = new Float64Array(12);
    legacyBuf.set([spec.nominalLoad, 18, 3.0, 18 / spec.radius, 0, 1, 1, 1, 1, DT, 0]);
    asphaltBuf.set([spec.nominalLoad, 18, 3.0, 18 / spec.radius, 0, 1, 1, 1, 1, DT, 0, SURFACE_ASPHALT]);
    for (let i = 0; i < 60; i++) {
      tLegacy.stepPacked(legacyBuf);
      tAsphalt.stepPacked(asphaltBuf);
    }
    expect(tLegacy.fx).toBe(tAsphalt.fx);
    expect(tLegacy.fy).toBe(tAsphalt.fy);
    expect(tLegacy.rho).toBe(tAsphalt.rho);
    expect(legacyBuf[10]).toBe(asphaltBuf[10]);
  });

  it('has softer gravel relaxation length (x1.45) and low-speed longitudinal dig-in bite (+8% under throttle)', () => {
    const spec = ALPINE_A110.front.tire;
    const tAsphalt = new Tire(spec);
    const tDirt = new Tire(spec);

    // Step lateral slip over short rolled distance (~0.16 m): dirt relaxes noticeably slower
    for (let i = 0; i < 8; i++) {
      tAsphalt.update(spec.nominalLoad, 20, 4, 20 / spec.radius, 0, 1, DT, 'asphalt');
      tDirt.update(spec.nominalLoad, 20, 4, 20 / spec.radius, 0, 1, DT, 'dirt');
    }
    expect(Math.abs(tDirt.slipY)).toBeLessThan(Math.abs(tAsphalt.slipY) * 0.85);

    // Low-speed longitudinal dig-in under throttle vs braking at equal normalized slip (0.12)
    const tDrive = new Tire(spec);
    const tBrake = new Tire(spec);
    const vx = 4; // low launch speed
    const slipRatio = 0.12;
    // Equal |slideX / vRef| = 0.12 for both drive (vRef = omega*r) and brake (vRef = vx)
    const omegaDrive = vx / (1 - slipRatio) / spec.radius;
    const omegaBrake = (vx * (1 - slipRatio)) / spec.radius;
    for (let i = 0; i < 600; i++) {
      tDrive.update(spec.nominalLoad, vx, 0, omegaDrive, 0, 0.72, DT, 'dirt');
      tBrake.update(spec.nominalLoad, vx, 0, omegaBrake, 0, 0.72, DT, 'dirt');
    }
    expect(tDrive.fx / Math.abs(tBrake.fx)).toBeGreaterThan(1.07);
    expect(tDrive.fx / Math.abs(tBrake.fx)).toBeLessThan(1.09);
  });
});

describe('Scandinavian Flick plowing deceleration', () => {
  it('activates progressive lateral plowing drag above |slipY| > 0.22 on dirt only', () => {
    const mildDirt = steadyLateralForce('dirt', 8); // |slipY| ~ 0.14 < 0.22
    const flickDirt = steadyLateralForce('dirt', 30); // |slipY| ~ 0.58 > 0.22
    const flickAsphalt = steadyLateralForce('asphalt', 30);

    expect(mildDirt.plowingDrag).toBe(0);
    expect(flickDirt.plowingDrag).toBeGreaterThan(2.0);
    expect(flickAsphalt.plowingDrag).toBe(0);
    // Longitudinal plowing resistance actively opposes forward wheel velocity on dirt
    expect(flickDirt.fx).toBeLessThan(-200);
  });

  it('bleeds significantly more speed when pitched sideways into a Scandinavian Flick on dirt vs straight dirt and vs asphalt', () => {
    const runFlickCoast = (ground: Ground, slipAngleDeg: number) => {
      const car = new Vehicle(ALPINE_A110, ground);
      car.tcEnabled = false;
      car.reset(0, 0, 0);
      const speed0 = 24;
      const rad = (slipAngleDeg * Math.PI) / 180;
      car.velocity.set(Math.sin(rad) * speed0, 0, Math.cos(rad) * speed0);
      car.drivetrain.gear = car.drivetrain.targetGear = 0; // neutral coast
      for (let i = 0; i < 4; i++) {
        (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = (Math.cos(rad) * speed0) / car.wheels[i].tire.radius;
      }
      // Hold counter-angle slightly so the car plows sideways for 0.65 s
      for (let i = 0; i < 650; i++) {
        car.step({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }, DT);
      }
      return speed0 - car.speed;
    };

    const straightDirtLoss = runFlickCoast(FLAT_DIRT, 0);
    const flickDirtLoss = runFlickCoast(FLAT_DIRT, 32);
    const flickSameGripAsphaltLoss = runFlickCoast(makeUniformGround('asphalt', 0.72, 1.0), 32);
    const flickDryAsphaltLoss = runFlickCoast(FLAT, 32);

    // Plowing sideways on dirt decelerates dramatically harder than rolling straight on dirt
    expect(flickDirtLoss).toBeGreaterThan(straightDirtLoss * 3);
    // Plowing wedge on dirt decelerates harder than an equivalent asphalt slide (even vs dry asphalt!)
    expect(flickDirtLoss).toBeGreaterThan(flickSameGripAsphaltLoss * 1.25);
    expect(flickDirtLoss).toBeGreaterThan(flickDryAsphaltLoss);
  });
});

describe('AWD vs RWD gravel acceleration, washboard feel & controllable gravel drifting', () => {
  it('launches AWD Urus & Cybercab stronger than RWD Alpine on loose gravel while tracking straight over washboard', () => {
    const launch = (spec: typeof ALPINE_A110) => {
      const car = new Vehicle(spec, FLAT_DIRT);
      let travelSpread = 0;
      let minTravel = Infinity;
      let maxTravel = -Infinity;
      const t60 = runCar(
        car,
        12,
        () => ({ throttle: 1 }),
        () => {
          if (car.speed > 8) {
            const tr = car.wheels[0].travel;
            if (tr < minTravel) minTravel = tr;
            if (tr > maxTravel) maxTravel = tr;
          }
          return car.speed * 3.6 >= 60;
        },
      );
      travelSpread = maxTravel - minTravel;
      return { t60, lateralDrift: Math.abs(car.position.x), travelSpread, speedKmh: car.speed * 3.6 };
    };

    const alpine = launch(ALPINE_A110);
    const urus = launch(URUS_2077);
    const cybercab = launch(CYBERCAB_2077);

    // AWD gravel traction beats RWD cleanly on loose dirt
    expect(urus.t60).toBeLessThan(alpine.t60);
    expect(cybercab.t60).toBeLessThan(alpine.t60);
    // All cars track straight without destabilization from gravel washboard
    expect(alpine.lateralDrift).toBeLessThan(1.0);
    expect(urus.lateralDrift).toBeLessThan(1.0);
    expect(cybercab.lateralDrift).toBeLessThan(1.0);

    // Washboard vibration produces subtle measurable suspension travel micro-oscillation on flat dirt vs flat asphalt
    const measureCruiseWashboard = (ground: Ground) => {
      const car = new Vehicle(ALPINE_A110, ground);
      car.velocity.set(0, 0, 20);
      car.drivetrain.gear = car.drivetrain.targetGear = 0; // neutral coast so pitch stays steady
      for (let i = 0; i < 4; i++) {
        (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 20 / car.wheels[i].tire.radius;
      }
      // Settle initial transient for 0.8 s, then measure travelRate RMS over 1.0 s
      for (let i = 0; i < 800; i++) car.step(IDLE, DT);
      let rateSqSum = 0;
      for (let i = 0; i < 1000; i++) {
        car.step(IDLE, DT);
        const r = car.wheels[0].travelRate;
        rateSqSum += r * r;
      }
      return Math.sqrt(rateSqSum / 1000);
    };
    const dirtRms = measureCruiseWashboard(FLAT_DIRT);
    const asphaltRms = measureCruiseWashboard(FLAT);
    expect(dirtRms).toBeGreaterThan(asphaltRms * 5 + 0.01);
    expect(dirtRms).toBeLessThan(0.25); // subtle, never bouncy or unstable
  });

  it('holds controllable rally gravel power-slides in both RWD Alpine and AWD Urus without spinning out', () => {
    const testGravelDrift = (spec: typeof ALPINE_A110, mode: 'sport' | 'drift') => {
      const car = new Vehicle(spec, FLAT_DIRT);
      car.setDriveMode(mode);
      // Launch to ~70 km/h on gravel
      runCar(car, 6, () => ({ throttle: 1 }), () => car.speed * 3.6 >= 70);
      let peakDeg = 0;
      let sustainedSamples = 0;
      // Pitch into a gravel bend with throttle, then countersteer smoothly to catch & recover
      runCar(
        car,
        3.2,
        (t) => {
          if (t < 0.75) return { throttle: 0.9, steer: 0.72 };
          if (t < 1.8) return { throttle: 0.85, steer: -0.25 * Math.sign(car.driftAngle || 1) + 0.22 };
          return { throttle: 0.6, steer: 0 };
        },
        () => {
          const deg = (Math.abs(car.driftAngle) * 180) / Math.PI;
          if (deg > peakDeg) peakDeg = deg;
          if (deg > 10 && deg < 48) sustainedSamples++;
          expect(Number.isFinite(car.position.x + car.velocity.z + car.driftAngle)).toBe(true);
        },
      );
      return {
        peakDeg,
        sustainedSamples,
        endForwardSpeed: car.forwardSpeed,
        endDriftDeg: (Math.abs(car.driftAngle) * 180) / Math.PI,
      };
    };

    const alpineSport = testGravelDrift(ALPINE_A110, 'sport');
    const alpineDrift = testGravelDrift(ALPINE_A110, 'drift');
    const urusSport = testGravelDrift(URUS_2077, 'sport');
    const urusDrift = testGravelDrift(URUS_2077, 'drift');
    const cybercabDrift = testGravelDrift(CYBERCAB_2077, 'drift');

    for (const res of [alpineSport, alpineDrift, urusSport, urusDrift, cybercabDrift]) {
      expect(res.peakDeg).toBeGreaterThan(12);
      expect(res.peakDeg).toBeLessThan(65);
      expect(res.sustainedSamples).toBeGreaterThan(200);
      expect(res.endForwardSpeed).toBeGreaterThan(8);
    }
  });

  it('preserves left/right mirror symmetry and stays strictly finite under violent rally inputs on dirt', () => {
    const turn = (sign: number) => {
      const car = new Vehicle(ALPINE_A110, FLAT_DIRT);
      car.velocity.z = 22;
      car.drivetrain.gear = car.drivetrain.targetGear = 0;
      for (let i = 0; i < 4; i++) {
        (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 22 / car.wheels[i].tire.radius;
      }
      for (let i = 0; i < 3000; i++) {
        car.step({ throttle: 0, brake: 0, steer: sign * 0.35, handbrake: 0 }, DT);
      }
      return car;
    };
    const left = turn(1);
    const right = turn(-1);
    expect(left.position.x).toBeGreaterThan(5);
    expect(left.position.x + right.position.x).toBeCloseTo(0, 1);
    expect(left.position.z - right.position.z).toBeCloseTo(0, 1);

    // Violent random rally inputs on dirt (Pro mode, all assists off) stay finite and settle cleanly
    const car = new Vehicle(URUS_2077, FLAT_DIRT);
    car.setDriveMode('pro');
    let seed = 1337;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let ctrl: Controls = { ...IDLE };
    runCar(
      car,
      12,
      (t) => {
        if (Math.round(t * 1000) % 250 === 0) {
          ctrl = {
            throttle: rnd() > 0.3 ? 1 : 0,
            brake: rnd() > 0.8 ? 1 : 0,
            steer: rnd() * 2 - 1,
            handbrake: rnd() > 0.8 ? 1 : 0,
          };
        }
        return ctrl;
      },
      () => {
        if (
          !Number.isFinite(
            car.position.x +
              car.position.y +
              car.velocity.z +
              car.dirtIntensity +
              car.gravelSpray +
              car.wheels[0].tire.plowingDrag,
          )
        ) {
          throw new Error('dirt simulation diverged');
        }
      },
    );
    expect(car.position.y).toBeGreaterThan(0.2);
    expect(car.position.y).toBeLessThan(1.4);
  });
});

describe('rally-tuned assists & steering on dirt', () => {
  it('widens TractionControl wheelspin threshold by x1.75 on dirt', () => {
    const tires = [0, 1, 2, 3].map(() => new Tire(ALPINE_A110.rear.tire));
    // Set rear wheel slip to 1.5x peakSlipX: above asphalt sport threshold (1.1), below dirt sport threshold (1.925)
    tires[2].slipX = ALPINE_A110.rear.tire.peakSlipX * 1.5;
    tires[3].slipX = ALPINE_A110.rear.tire.peakSlipX * 1.5;

    const tcAsphalt = new TractionControl();
    const tcDirt = new TractionControl();
    for (let i = 0; i < 200; i++) {
      tcAsphalt.update(true, tires, DT, 'sport', false, false);
      tcDirt.update(true, tires, DT, 'sport', false, true);
    }
    expect(tcAsphalt.active).toBe(true);
    expect(tcAsphalt.factor).toBeLessThan(0.75);
    expect(tcDirt.active).toBe(false);
    expect(tcDirt.factor).toBe(1);
  });

  it('grants +0.20 rad extra rally slide leeway in StabilityControl sport mode on dirt while still catching spinouts', () => {
    const escAsphalt = new StabilityControl();
    const escDirt = new StabilityControl();
    const speed = 20;
    const roadWheel = 0.08;
    const wb = 2.42;
    const wanted = (speed * roadWheel) / (wb * (1 + (speed / 32) ** 2));
    // Moderate rally slide: 0.24 rad (~13.8 deg) tail out, slight yaw over wanted
    for (let i = 0; i < 200; i++) {
      escAsphalt.update(true, speed, wanted + 0.05, -0.24, roadWheel, wb, DT, 'sport', false);
      escDirt.update(true, speed, wanted + 0.05, -0.24, roadWheel, wb, DT, 'sport', true);
    }
    expect(escAsphalt.active).toBe(true);
    expect(escAsphalt.brakes[1]).toBeGreaterThan(200);
    expect(escDirt.active).toBe(false);
    expect(escDirt.brakes[1]).toBe(0);

    // Severe spinout slide (0.55 rad ~31.5 deg + strong yaw): dirt ESC still intervenes to prevent spinout!
    for (let i = 0; i < 200; i++) {
      escDirt.update(true, speed, wanted + 0.5, -0.55, roadWheel, wb, DT, 'sport', true);
    }
    expect(escDirt.active).toBe(true);
    expect(escDirt.brakes[1]).toBeGreaterThan(500);
  });

  it('boosts rally countersteer assist and smooths keyboard turn-in in Driver.steer() on dirt', () => {
    const stubTouch = {
      state: { gas: 0, brake: 0, steer: 0, handbrake: 0, analog: false },
    } as unknown as Touch;
    const origAdd = globalThis.addEventListener;
    (globalThis as unknown as { addEventListener: () => void }).addEventListener = () => {};
    try {
      const makeDriver = (ground: Ground) => {
        const car = new Vehicle(ALPINE_A110, ground);
        car.reset(0, 0, 0);
        car.surfaceKind = ground === FLAT_DIRT ? 'dirt' : 'asphalt';
        const driver = new Driver(car, stubTouch, () => {});
        return { car, driver };
      };

      // 1. Countersteer assist test: sliding sideways at 18 m/s with zero steer input
      const a = makeDriver(FLAT);
      const d = makeDriver(FLAT_DIRT);
      a.car.velocity.set(-5.5, 0, 17); // nose pointing left of travel -> needs negative (right) countersteer
      d.car.velocity.set(-5.5, 0, 17);
      for (let i = 0; i < 60; i++) {
        a.driver.update(0.016);
        d.driver.update(0.016);
      }
      expect(d.driver.controls.steer).toBeLessThan(a.driver.controls.steer - 0.03);

      // 2. Smooth turn-in test: stepping keyboard left from 0 on straight motion
      const aTurn = makeDriver(FLAT);
      const dTurn = makeDriver(FLAT_DIRT);
      aTurn.car.velocity.set(0, 0, 18);
      dTurn.car.velocity.set(0, 0, 18);
      (aTurn.driver as unknown as { keys: Set<string> }).keys.add('KeyA');
      (dTurn.driver as unknown as { keys: Set<string> }).keys.add('KeyA');
      aTurn.driver.update(0.05);
      dTurn.driver.update(0.05);
      expect(dTurn.driver.controls.steer).toBeGreaterThan(0);
      expect(dTurn.driver.controls.steer).toBeLessThan(aTurn.driver.controls.steer);
    } finally {
      (globalThis as unknown as { addEventListener: typeof origAdd }).addEventListener = origAdd;
    }
  });
});

describe('vehicle dirt telemetry & surface tracking', () => {
  it('tracks per-wheel groundKind, dominant surfaceKind (>=2 dirt), dirtIntensity, gravelSpray, and resets cleanly', () => {
    // Split ground: x >= 0 is dirt, x < 0 is asphalt
    const splitGround: Ground = {
      sample(x: number, _z: number, out?: GroundSample): GroundSample {
        const res = out ?? createGroundSample();
        res.height = 0;
        res.normal.set(0, 1, 0);
        if (x >= 0) {
          res.grip = 0.72;
          res.drag = 2.1;
          res.kind = 'dirt';
        } else {
          res.grip = 1;
          res.drag = 1;
          res.kind = 'asphalt';
        }
        res.kerb = undefined;
        return res;
      },
    };

    // Straddling x = 0: left wheels (x > 0) on dirt, right wheels (x < 0) on asphalt -> 2 dirt wheels => surfaceKind === 'dirt'
    const car = new Vehicle(ALPINE_A110, splitGround);
    car.reset(0, 0, 0);
    runCar(car, 0.2, () => ({}));
    expect(car.wheels[0].groundKind).toBe('dirt');
    expect(car.wheels[2].groundKind).toBe('dirt');
    expect(car.wheels[1].groundKind).toBe('asphalt');
    expect(car.wheels[3].groundKind).toBe('asphalt');
    expect(car.wheels[0].surface).toBe('dirt');
    expect(car.surfaceKind).toBe('dirt');

    // Only 1 wheel on dirt? Place car fully on asphalt (x = -5) -> surfaceKind === 'asphalt'
    car.reset(-5, 0, 0);
    runCar(car, 0.2, () => ({ throttle: 0.5 }));
    expect(car.surfaceKind).toBe('asphalt');
    expect(car.dirtIntensity).toBe(0);
    expect(car.gravelSpray).toBe(0);

    // Cobbles & grass majority surfaces
    const cobbleCar = new Vehicle(ALPINE_A110, makeUniformGround('cobbles', 0.86, 1.3));
    runCar(cobbleCar, 0.1, () => ({}));
    expect(cobbleCar.surfaceKind).toBe('cobbles');
    expect(cobbleCar.dirtIntensity).toBe(0);

    const grassCar = new Vehicle(ALPINE_A110, makeUniformGround('grass', 0.5, 5));
    runCar(grassCar, 0.1, () => ({}));
    expect(grassCar.surfaceKind).toBe('grass');
    expect(grassCar.dirtIntensity).toBe(0);

    // Full gravel launch & slide: drives dirtIntensity and gravelSpray cleanly in [0, 1] with zero NaNs
    const dirtCar = new Vehicle(ALPINE_A110, FLAT_DIRT);
    dirtCar.tcEnabled = false;
    let peakDirt = 0;
    let peakSpray = 0;
    runCar(
      dirtCar,
      2.5,
      (t) => ({ throttle: 1, steer: t > 1.0 ? 0.6 : 0 }),
      () => {
        expect(Number.isFinite(dirtCar.dirtIntensity)).toBe(true);
        expect(Number.isFinite(dirtCar.gravelSpray)).toBe(true);
        expect(dirtCar.dirtIntensity).toBeGreaterThanOrEqual(0);
        expect(dirtCar.dirtIntensity).toBeLessThanOrEqual(1);
        expect(dirtCar.gravelSpray).toBeGreaterThanOrEqual(0);
        expect(dirtCar.gravelSpray).toBeLessThanOrEqual(1);
        if (dirtCar.dirtIntensity > peakDirt) peakDirt = dirtCar.dirtIntensity;
        if (dirtCar.gravelSpray > peakSpray) peakSpray = dirtCar.gravelSpray;
      },
    );
    expect(dirtCar.surfaceKind).toBe('dirt');
    expect(dirtCar.wheels.every((w) => w.groundKind === 'dirt')).toBe(true);
    expect(peakDirt).toBeGreaterThan(0.4);
    expect(peakSpray).toBeGreaterThan(0.4);

    // Reset clears transient intensities cleanly and syncs surfaceKind to reset ground
    dirtCar.reset(0, 0, 0);
    expect(dirtCar.dirtIntensity).toBe(0);
    expect(dirtCar.gravelSpray).toBe(0);
    expect(dirtCar.surfaceKind).toBe('dirt');

    dirtCar.ground = FLAT;
    dirtCar.reset(0, 0, 0);
    expect(dirtCar.surfaceKind).toBe('asphalt');
    expect(dirtCar.wheels.every((w) => w.groundKind === 'asphalt')).toBe(true);
    expect(dirtCar.dirtIntensity).toBe(0);
    expect(dirtCar.gravelSpray).toBe(0);
  });
});
