import { describe, expect, it } from 'vitest';
import { Driver } from '../src/input';
import { Abs, StabilityControl, TractionControl } from '../src/physics/assists';
import { AutoShifter } from '../src/physics/automatic';
import { ALPINE_A110, AUDI_QUATTRO, RED_BULL_RB19 } from '../src/physics/carSpec';
import {
  createGroundSample,
  FLAT,
  SURFACE_ASPHALT,
  SURFACE_COBBLES,
  SURFACE_DIRT,
  SURFACE_GRASS,
  surfaceCode,
  type Ground,
  type GroundKind,
  type GroundSample,
} from '../src/physics/ground';
import { roughnessAt } from '../src/physics/roughness';
import { Tire } from '../src/physics/tire';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import type { Touch } from '../src/ui/touch';

const DT = 0.001;
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

function makeUniformGround(kind: GroundKind, grip: number, drag: number): Ground {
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

const FLAT_DIRT = makeUniformGround('dirt', 0.72, 2.1);
const DIRT_GRIP_ASPHALT = makeUniformGround('asphalt', 0.72, 2.1);

function runCar(
  car: Vehicle,
  seconds: number,
  input: (t: number) => Partial<Controls>,
  each?: (t: number) => boolean | void,
) {
  const auto = new AutoShifter();
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    const c = { ...idle, ...input(i * DT) };
    auto.update(car, c.throttle, c.brake, DT);
    car.step(c, DT);
    if (each?.(i * DT)) return i * DT;
  }
  return seconds;
}

function launchTo(car: Vehicle, kmh: number) {
  return runCar(car, 30, () => ({ throttle: 1 }), () => car.speed * 3.6 >= kmh);
}

function bodySlipDeg(car: Vehicle) {
  const local = car.velocity.clone().applyQuaternion(car.orientation.clone().invert());
  return (Math.abs(Math.atan2(local.x, Math.max(Math.abs(local.z), 0.1))) * 180) / Math.PI;
}

function stepTireSteady(
  tire: Tire,
  {
    load = 3000,
    vx = 18,
    vy = 0,
    omega = 18 / tire.spec.radius,
    camber = 0,
    grip = 0.72,
    drag = 2.1,
    surface = SURFACE_ASPHALT,
    steps = 400,
  }: {
    load?: number;
    vx?: number;
    vy?: number;
    omega?: number;
    camber?: number;
    grip?: number;
    drag?: number;
    surface?: number;
    steps?: number;
  },
) {
  const buf = new Float64Array(12);
  for (let i = 0; i < steps; i++) {
    buf[0] = load;
    buf[1] = vx;
    buf[2] = vy;
    buf[3] = omega;
    buf[4] = camber;
    buf[5] = grip;
    buf[6] = drag;
    buf[7] = 1;
    buf[8] = 0.42;
    buf[9] = DT;
    buf[11] = surface;
    tire.stepPacked(buf);
  }
  return buf[10]; // roadTorque
}

describe('ground surface kind & numeric surfaceCode', () => {
  it('exports all four ground kinds and zero-alloc surfaceCode mapping', () => {
    expect(SURFACE_ASPHALT).toBe(0);
    expect(SURFACE_COBBLES).toBe(1);
    expect(SURFACE_GRASS).toBe(2);
    expect(SURFACE_DIRT).toBe(3);
    expect(surfaceCode('asphalt')).toBe(0);
    expect(surfaceCode('cobbles')).toBe(1);
    expect(surfaceCode('grass')).toBe(2);
    expect(surfaceCode('dirt')).toBe(3);
    expect(FLAT.sample(0, 0).kind).toBe('asphalt');
  });
});

describe('loose-gravel tire physics', () => {
  it('produces a much wider, forgiving lateral slip plateau on dirt vs equal-grip asphalt', () => {
    const spec = ALPINE_A110.rear.tire;
    const vx = 20;
    const sweep = (surface: number) => {
      let peakFy = 0;
      let peakTan = 0;
      const curve = new Map<number, number>();
      for (let tan = 0.04; tan <= 0.72; tan += 0.02) {
        const t = new Tire(spec);
        stepTireSteady(t, { vx, vy: vx * tan, omega: vx / spec.radius, grip: 0.72, drag: 1, surface });
        const fy = Math.abs(t.fy);
        curve.set(Math.round(tan * 100), fy);
        if (fy > peakFy) {
          peakFy = fy;
          peakTan = tan;
        }
      }
      return { peakFy, peakTan, curve };
    };

    const asphalt = sweep(SURFACE_ASPHALT);
    const dirt = sweep(SURFACE_DIRT);

    // Dirt lateral peak occurs at a much wider slip angle than asphalt's ~8° peak
    expect(asphalt.peakTan).toBeLessThan(0.2);
    expect(dirt.peakTan).toBeGreaterThan(asphalt.peakTan * 1.7);

    // At 25°-32° drift angles (tan ~0.46-0.62), dirt holds a wide progressive plateau (>88% peak)
    // whereas asphalt has fallen off substantially past its sharp peak.
    const dirt30 = dirt.curve.get(58)! / dirt.peakFy;
    const asphalt30 = asphalt.curve.get(58)! / asphalt.peakFy;
    expect(dirt30).toBeGreaterThan(0.88);
    expect(dirt30).toBeGreaterThan(asphalt30 + 0.14);

    // Singularity safety: even a softer tire shape (1.2 -> dirtShape = 0.864) stays finite and positive
    const softTire = new Tire({ ...spec, shape: 1.2 });
    stepTireSteady(softTire, { vx: 18, vy: 6, omega: 18 / spec.radius, surface: SURFACE_DIRT });
    expect(Number.isFinite(softTire.fy)).toBe(true);
    expect(Math.abs(softTire.fy)).toBeGreaterThan(500);
  });

  it('uses 1.45x longer relaxation length on dirt for authentic loose-marble initial turn-in', () => {
    const spec = ALPINE_A110.front.tire;
    const asphalt = new Tire(spec);
    const dirt = new Tire(spec);
    const vx = 15;
    const vy = 2.2;
    // Short rolled distance (~0.22 m) where relaxation lag dominates
    stepTireSteady(asphalt, { vx, vy, omega: vx / spec.radius, surface: SURFACE_ASPHALT, steps: 15 });
    stepTireSteady(dirt, { vx, vy, omega: vx / spec.radius, surface: SURFACE_DIRT, steps: 15 });

    expect(Math.abs(dirt.slipY)).toBeGreaterThan(0.01);
    expect(Math.abs(dirt.slipY)).toBeLessThan(Math.abs(asphalt.slipY) * 0.85);
  });

  it('builds sidewall plowingDrag past |slipY| > 0.22 and decelerates without falsely spinning the wheel forward', () => {
    const spec = ALPINE_A110.front.tire;
    const vx = 18;

    // Below threshold (|slipY| ~ 0.15): zero plowingDrag
    const gentle = new Tire(spec);
    stepTireSteady(gentle, { vx, vy: vx * 0.15, omega: vx / spec.radius, surface: SURFACE_DIRT });
    expect(gentle.plowingDrag).toBe(0);

    // High sideways slide (|slipY| ~ 0.55): strong plowing wedge on dirt, zero on asphalt
    const dirtSlide = new Tire(spec);
    const dirtTorque = stepTireSteady(dirtSlide, {
      vx,
      vy: vx * 0.55,
      omega: vx / spec.radius,
      grip: 0.72,
      drag: 2.1,
      surface: SURFACE_DIRT,
    });
    const asphaltSlide = new Tire(spec);
    stepTireSteady(asphaltSlide, {
      vx,
      vy: vx * 0.55,
      omega: vx / spec.radius,
      grip: 0.72,
      drag: 2.1,
      surface: SURFACE_ASPHALT,
    });

    expect(dirtSlide.plowingDrag).toBeGreaterThan(2.5);
    expect(asphaltSlide.plowingDrag).toBe(0);
    // Plowing creates strong backward deceleration force on the car body
    expect(dirtSlide.fx).toBeLessThan(asphaltSlide.fx - 250);
    // Decoupled from wheel spin torque: plowing resists wheel rotation, never accelerates it forward!
    expect(dirtTorque).toBeLessThan(0);
  });

  it('gives +8% low-speed longitudinal dig-in traction bite on dirt under throttle', () => {
    const spec = ALPINE_A110.rear.tire;
    const lowSpeed = new Tire(spec);
    const highSpeed = new Tire(spec);
    // Same small positive longitudinal slip ratio (~10%), zero lateral slip
    stepTireSteady(lowSpeed, {
      vx: 4,
      vy: 0,
      omega: (4 * 1.1) / spec.radius,
      grip: 0.72,
      drag: 1,
      surface: SURFACE_DIRT,
      steps: 600,
    });
    stepTireSteady(highSpeed, {
      vx: 28,
      vy: 0,
      omega: (28 * 1.1) / spec.radius,
      grip: 0.72,
      drag: 1,
      surface: SURFACE_DIRT,
      steps: 600,
    });

    // Low speed gets the +8% gravel dig-in boost while high speed (>26 m/s) has phased it out
    expect(lowSpeed.fx).toBeGreaterThan(highSpeed.fx * 1.05);
  });

  it('keeps 11-slot buffers and non-dirt surfaces bit-for-bit identical to asphalt', () => {
    const spec = ALPINE_A110.rear.tire;
    const runWith = (len: number, surface?: number) => {
      const t = new Tire(spec);
      const buf = new Float64Array(len);
      for (let i = 0; i < 200; i++) {
        buf[0] = 3200;
        buf[1] = 20;
        buf[2] = 2.4;
        buf[3] = 21 / spec.radius;
        buf[4] = -0.02;
        buf[5] = 0.9;
        buf[6] = 1.2;
        buf[7] = 1;
        buf[8] = 0.9;
        buf[9] = DT;
        if (len > 11 && surface !== undefined) buf[11] = surface;
        t.stepPacked(buf);
      }
      return { t, torque: buf[10] };
    };

    const legacy = runWith(11);
    for (const code of [SURFACE_ASPHALT, SURFACE_COBBLES, SURFACE_GRASS]) {
      const res = runWith(12, code);
      expect(res.t.fx).toBe(legacy.t.fx);
      expect(res.t.fy).toBe(legacy.t.fy);
      expect(res.t.rho).toBe(legacy.t.rho);
      expect(res.t.plowingDrag).toBe(0);
      expect(res.torque).toBe(legacy.torque);
    }
  });
});

describe('vehicle Scandinavian Flick, gravel drift stability & washboard feel', () => {
  it('decelerates harder on a Scandinavian Flick corner entry on dirt than equal-grip asphalt', () => {
    const flick = (ground: Ground) => {
      const car = new Vehicle(ALPINE_A110, ground);
      car.tcEnabled = false;
      car.velocity.z = 22;
      car.drivetrain.gear = car.drivetrain.targetGear = 0;
      for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 22 / car.wheels[i].axle.tire.radius;
      let peakPlow = 0;
      for (let i = 0; i < 1400; i++) {
        const steer = i < 280 ? -0.45 : 0.75;
        car.step({ throttle: 0, brake: 0, steer, handbrake: 0 }, DT);
        for (const w of car.wheels) peakPlow = Math.max(peakPlow, w.tire.plowingDrag);
      }
      return { endSpeed: car.speed, peakPlow };
    };

    const dirt = flick(FLAT_DIRT);
    const asphalt = flick(DIRT_GRIP_ASPHALT);

    expect(dirt.peakPlow).toBeGreaterThan(1.5);
    expect(asphalt.peakPlow).toBe(0);
    expect(dirt.endSpeed).toBeLessThan(asphalt.endSpeed - 1.0);
  });

  it('allows lively controllable gravel drifts with aids ON without bogging or spinning out', () => {
    const driftRun = (ground: Ground) => {
      const car = new Vehicle(ALPINE_A110, ground);
      launchTo(car, 72);
      let peakSlide = 0;
      let minSpeed = Infinity;
      runCar(
        car,
        2.6,
        (t) => ({ throttle: 1, steer: t < 1.1 ? 0.55 : t < 1.8 ? -0.15 : 0 }),
        () => {
          peakSlide = Math.max(peakSlide, bodySlipDeg(car));
          minSpeed = Math.min(minSpeed, car.speed * 3.6);
        },
      );
      return { peakSlide, minSpeed, endSlide: bodySlipDeg(car), endSpeed: car.speed * 3.6 };
    };

    const dirt = driftRun(FLAT_DIRT);
    const asphalt = driftRun(FLAT);

    // On dirt, aids allow a proper rally slide (>15° peak, wider than asphalt) while catching spinouts (<48°)
    expect(dirt.peakSlide).toBeGreaterThan(15);
    expect(dirt.peakSlide).toBeLessThan(48);
    expect(dirt.peakSlide).toBeGreaterThan(asphalt.peakSlide + 5);
    // Recovers cleanly when steering straightens and maintains healthy speed
    expect(dirt.endSlide).toBeLessThan(18);
    expect(dirt.minSpeed).toBeGreaterThan(45);
  });

  /** Uneven gravel, or its mirror image */
  const uneven = (side: 1 | -1): Ground => {
    const bump = new Float64Array(3);
    return {
      sample(x, z, out = createGroundSample()) {
        FLAT_DIRT.sample(x, z, out);
        roughnessAt(x * side, z, bump);
        out.height = 4 * bump[0];
        out.normal.set(-4 * bump[1] * side, 1, -4 * bump[2]).normalize();
        return out;
      },
    };
  };

  it('works the suspension on uneven gravel, the same way round on its mirror image', () => {
    const cruise = (ground: Ground) => {
      const car = new Vehicle(ALPINE_A110, ground);
      car.velocity.z = 16;
      car.drivetrain.gear = car.drivetrain.targetGear = 0;
      for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 16 / car.wheels[i].axle.tire.radius;
      let maxTravelRate = 0;
      let sum = 0;
      let allGrounded = true;
      for (let i = 0; i < 1000; i++) {
        car.step(idle, DT);
        if (i > 200) {
          for (const w of car.wheels) {
            maxTravelRate = Math.max(maxTravelRate, Math.abs(w.travelRate));
            sum += w.travelRate ** 2 / 4 / 799;
            if (!w.onGround) allGrounded = false;
          }
        }
      }
      return { maxTravelRate, usual: Math.sqrt(sum), allGrounded };
    };

    const dirt = cruise(uneven(1));
    const asphalt = cruise(FLAT);
    expect(dirt.allGrounded).toBe(true);
    expect(dirt.maxTravelRate).toBeGreaterThan(0.01);
    // Real gravel has a rare big bump among many small ones, so a bound on the usual speed as well as on the highest
    expect(dirt.usual).toBeLessThan(0.25);
    expect(dirt.maxTravelRate).toBeLessThan(0.8);
    expect(dirt.maxTravelRate).toBeGreaterThan(asphalt.maxTravelRate * 5);

    // Left and right turns stay symmetric
    const turn = (sign: 1 | -1) => {
      const car = new Vehicle(ALPINE_A110, uneven(sign));
      car.velocity.z = 18;
      car.drivetrain.gear = car.drivetrain.targetGear = 0;
      for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 18 / car.wheels[i].axle.tire.radius;
      for (let i = 0; i < 2000; i++) car.step({ throttle: 0, brake: 0, steer: sign * 0.25, handbrake: 0 }, DT);
      return car;
    };
    const left = turn(1);
    const right = turn(-1);
    expect(left.position.x).toBeGreaterThan(3);
    expect(left.position.x + right.position.x).toBeCloseTo(0, 1);
    expect(left.position.z - right.position.z).toBeCloseTo(0, 1);
  });
});

describe('rally-calibrated layered assists (dirt leeway vs untouched asphalt)', () => {
  it('ESC gives +0.20 rad rally drift leeway on dirt while still catching extreme spins and leaving asphalt untouched', () => {
    const escAsphalt = new StabilityControl(ALPINE_A110);
    const escAsphaltDefault = new StabilityControl(ALPINE_A110);
    const escDirt = new StabilityControl(ALPINE_A110);

    // Moderate rally slide: turning left (yawRate = 0.55) with tail out 12° (slide = -0.21 rad)
    const buf = new Float64Array([18, DT, 0.55, -0.21, 0.08, 0.72]);
    for (let i = 0; i < 250; i++) {
      escAsphalt.update(true, buf, false);
      escAsphaltDefault.update(true, buf);
      escDirt.update(true, buf, true);
    }

    // Default (omitted onDirt) is bit-for-bit identical to onDirt=false
    expect(escAsphalt.throttle).toBe(escAsphaltDefault.throttle);
    expect(escAsphalt.brakes).toEqual(escAsphaltDefault.brakes);

    // Asphalt ESC clamps down on a 12° slide; dirt ESC lets the driver rally-slide cleanly
    expect(escAsphalt.active).toBe(true);
    expect(escAsphalt.brakes[1]).toBeGreaterThan(200);
    expect(escDirt.active).toBe(false);
    expect(escDirt.brakes[1]).toBe(0);
    expect(escDirt.throttle).toBe(1);

    // Extreme spinout threat (34° slide, high yaw rate): dirt ESC DOES intervene to prevent spinout
    const spinBuf = new Float64Array([18, DT, 1.2, -0.6, 0.05, 0.72]);
    for (let i = 0; i < 200; i++) escDirt.update(true, spinBuf, true);
    expect(escDirt.active).toBe(true);
    expect(escDirt.brakes[1]).toBeGreaterThan(500);
    expect(escDirt.throttle).toBeLessThan(0.5);
  });

  it('TC allows livelier rally wheelspin on dirt (1.75x leeway) while curbing runaway spin', () => {
    const tcAsphalt = new TractionControl(ALPINE_A110);
    const tcDirt = new TractionControl(ALPINE_A110);
    const tires = [0, 1, 2, 3].map((i) => new Tire(i < 2 ? ALPINE_A110.front.tire : ALPINE_A110.rear.tire));
    // Simulate lively rear slip (gripX = 1.35 on both rears — past asphalt 0.95 target, below dirt 1.66 target)
    tires[2].gripX = tires[3].gripX = 1.35;
    tires[2].fx = tires[3].fx = 1800;
    const buf = new Float64Array([12, DT]);
    for (let i = 0; i < 200; i++) {
      tcAsphalt.update(true, 1, tires, 14.8, 320, 1, buf, false);
      tcDirt.update(true, 1, tires, 14.8, 320, 1, buf, true);
    }
    expect(tcAsphalt.active).toBe(true);
    expect(tcDirt.limit).toBeGreaterThan(tcAsphalt.limit + 0.15);

    // Full-car gravel launch: TC allows lively wheelspin (>0.16) while taming sustained spin vs TC off
    const launchSpin = (tc: boolean, ground: Ground = FLAT_DIRT) => {
      const car = new Vehicle(ALPINE_A110, ground);
      car.tcEnabled = tc;
      let peakRearSlip = 0;
      let sustainedSum = 0;
      let sustainedN = 0;
      let t60 = -1;
      runCar(car, 3.5, () => ({ throttle: 1 }), (t) => {
        const sx = car.wheels[2].tire.slipX;
        if (t > 0.35) peakRearSlip = Math.max(peakRearSlip, sx);
        if (t > 0.4 && t < 2.0) {
          sustainedSum += sx;
          sustainedN++;
        }
        if (t60 < 0 && car.speed * 3.6 >= 60) t60 = t;
      });
      return { peakRearSlip, avgSlip: sustainedSum / sustainedN, t60, kmh: car.speed * 3.6 };
    };
    const withTc = launchSpin(true);
    const noTc = launchSpin(false);
    const asphaltTc = launchSpin(true, DIRT_GRIP_ASPHALT);
    expect(withTc.avgSlip).toBeGreaterThan(asphaltTc.avgSlip * 1.4); // livelier gravel wheelspin than asphalt TC
    expect(withTc.avgSlip).toBeLessThan(noTc.avgSlip * 0.75); // still tamed vs runaway spin
    expect(withTc.t60).toBeLessThan(noTc.t60); // faster 0-60 km/h gravel launch than wild spin
  });

  it('ABS uses 1.45x gravel slip tolerance and still stops shorter & steerable vs locked wheels on dirt', () => {
    // Direct unit comparison at gripX = -1.25 (past asphalt target 1.0, inside dirt 1.45 target)
    const absAsphalt = new Abs(ALPINE_A110);
    const absDirt = new Abs(ALPINE_A110);
    const esc = new StabilityControl(ALPINE_A110);
    const tc = new TractionControl(ALPINE_A110);
    const tires = [0, 1, 2, 3].map((i) => new Tire(i < 2 ? ALPINE_A110.front.tire : ALPINE_A110.rear.tire));
    for (const t of tires) {
      t.gripX = -1.25;
      t.fx = -1800;
    }
    const buf = new Float64Array([20, DT]);
    for (let i = 0; i < 100; i++) {
      absAsphalt.update(true, 1, tires, esc, tc, 0, buf, false);
      absDirt.update(true, 1, tires, esc, tc, 0, buf, true);
    }
    // Asphalt ABS cuts torque below road push (active=true); dirt ABS still permits higher gravel braking torque
    expect(absAsphalt.active).toBe(true);
    expect(absDirt.torque[0]).toBeGreaterThan(absAsphalt.torque[0] + 60);

    // Full-car 90 km/h stop on FLAT_DIRT: ABS beats locked wheels and keeps car steerable
    const stopOnDirt = (abs: boolean, steer = 0) => {
      const car = new Vehicle(ALPINE_A110, FLAT_DIRT);
      launchTo(car, 90);
      car.absEnabled = abs;
      const startX = car.position.x;
      const startZ = car.position.z;
      let absEngaged = false;
      let minSlip = 0;
      runCar(car, 12, () => ({ brake: 1, steer }), () => {
        if (car.abs.active) absEngaged = true;
        if (car.speed > 5) minSlip = Math.min(minSlip, car.wheels[0].tire.slipX);
        return car.speed < 0.2;
      });
      return {
        dist: Math.hypot(car.position.x - startX, car.position.z - startZ),
        aside: Math.abs(car.position.x - startX),
        absEngaged,
        minSlip,
      };
    };

    const absStop = stopOnDirt(true);
    const lockedStop = stopOnDirt(false);
    expect(absStop.absEngaged).toBe(true);
    expect(absStop.dist).toBeLessThan(lockedStop.dist);

    const steerAbs = stopOnDirt(true, 0.25);
    const steerLocked = stopOnDirt(false, 0.25);
    expect(steerAbs.aside).toBeGreaterThan(steerLocked.aside + 1.5);
  });
});

describe('input rally countersteer assist on dirt', () => {
  it('boosts helpful countersteer (+0.12) on dirt slides and smooths initial keyboard turn-in', () => {
    const origAdd = globalThis.addEventListener;
    (globalThis as unknown as { addEventListener: () => void }).addEventListener = () => {};
    try {
      const makeDriver = (ground: Ground) => {
        const car = new Vehicle(ALPINE_A110, ground);
        car.reset(0, 0, 0);
        const touch = { state: { gas: 0, brake: 0, steer: 0, handbrake: 0, analog: false }, onShift: undefined } as unknown as Touch;
        const driver = new Driver(car, touch, () => {});
        return { car, driver };
      };

      // 1. Sliding left-hand drift: nose left of velocity -> local.x < 0 -> negative (right) countersteer
      const asphalt = makeDriver(FLAT);
      const dirt = makeDriver(FLAT_DIRT);
      asphalt.car.velocity.set(-5.5, 0, 17);
      dirt.car.velocity.set(-5.5, 0, 17);
      for (let i = 0; i < 80; i++) {
        asphalt.driver.update(0.016);
        dirt.driver.update(0.016);
      }
      expect(dirt.driver.controls.steer).toBeLessThan(asphalt.driver.controls.steer - 0.04);

      // 2. Smooth keyboard turn-in from straight motion on dirt
      const aTurn = makeDriver(FLAT);
      const dTurn = makeDriver(FLAT_DIRT);
      aTurn.car.velocity.set(0, 0, 18);
      dTurn.car.velocity.set(0, 0, 18);
      (aTurn.driver as unknown as { keys: Set<string> }).keys.add('ArrowLeft');
      (dTurn.driver as unknown as { keys: Set<string> }).keys.add('ArrowLeft');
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

    // Straddling x = 0: left wheels (x > 0) on dirt, right wheels (x < 0) on asphalt -> 2 dirt => 'dirt'
    const car = new Vehicle(ALPINE_A110, splitGround);
    car.reset(0, 0, 0);
    runCar(car, 0.2, () => ({}));
    expect(car.wheels[0].groundKind).toBe('dirt');
    expect(car.wheels[2].groundKind).toBe('dirt');
    expect(car.wheels[1].groundKind).toBe('asphalt');
    expect(car.wheels[3].groundKind).toBe('asphalt');
    expect(car.wheels[0].surface).toBe('dirt');
    expect(car.surfaceKind).toBe('dirt');

    // Fully on asphalt -> 'asphalt', zero dirt telemetry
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

    // Full gravel launch & slide: drives dirtIntensity and gravelSpray cleanly in [0, 1]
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

describe('grass / lawn recovery (accelerates and steers back cleanly without bogging)', () => {
  const FLAT_GRASS = makeUniformGround('grass', 0.72, 1.7);

  it('allows brisk acceleration and responsive turn-back on dry and wet grass for A110, Quattro, and RB19', () => {
    for (const [spec, minLaunchKmh] of [
      [ALPINE_A110, 40],
      [AUDI_QUATTRO, 50],
      [RED_BULL_RB19, 36],
    ] as const) {
      for (const wet of [0, 0.8]) {
        const car = new Vehicle(spec, FLAT_GRASS);
        car.wet = wet;
        runCar(car, 3.0, () => ({ throttle: 1 }));
        expect(car.surfaceKind).toBe('grass');
        expect(car.speed * 3.6).toBeGreaterThan(minLaunchKmh);
        expect(car.esc.throttle).toBeGreaterThan(0.5);

        // Rolling recovery turn at 80 km/h: car steers cleanly back onto road without ESC locking throttle to 0
        car.reset(0, 0, 0);
        car.wet = wet;
        const v0 = 80 / 3.6;
        car.velocity.z = v0;
        car.drivetrain.gear = car.drivetrain.targetGear = 2;
        for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = v0 / car.wheels[i].axle.tire.radius;
        let minEsc = 1;
        runCar(
          car,
          2.0,
          () => ({ throttle: 1, steer: 0.22 }),
          () => {
            if (car.esc.throttle < minEsc) minEsc = car.esc.throttle;
          },
        );
        expect(minEsc).toBeGreaterThanOrEqual(0.55);
        expect(car.position.x).toBeGreaterThan(7);
        expect(car.speed * 3.6).toBeGreaterThan(50);
      }
    }
  });
});
