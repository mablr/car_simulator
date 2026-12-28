import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { TractionControl } from '../src/physics/assists';
import { AutoShifter } from '../src/physics/automatic';
import { Bodywork } from '../src/physics/bodywork';
import { ALPINE_A110, AUDI_QUATTRO, CARS, CAR_SPECS, type CarSpec } from '../src/physics/carSpec';
import { Drivetrain } from '../src/physics/drivetrain';
import { FLAT, createGroundSample, type Ground } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { PANELS, QUATTRO_PANELS, panelsFor } from '../src/physics/parts';
import { Tire } from '../src/physics/tire';
import { clamp, G, RPM, smoothstep } from '../src/physics/util';
import { Vehicle, type Controls } from '../src/physics/vehicle';

const DT = 0.001;
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

const FLAT_DIRT: Ground = {
  sample(_x, _z, out = createGroundSample()) {
    out.height = 0;
    out.normal.set(0, 1, 0);
    out.grip = 0.72;
    out.drag = 3.0;
    out.kind = 'dirt';
    out.kerb = undefined;
    return out;
  },
};

function run(car: Vehicle, seconds: number, input: (t: number) => Partial<Controls>, each?: (t: number) => boolean | void) {
  const auto = new AutoShifter();
  for (let i = 0; i < seconds / DT; i++) {
    const c = { ...idle, ...input(i * DT) };
    auto.update(car, c.throttle, c.brake, DT);
    car.step(c, DT);
    if (each?.(i * DT)) return i * DT;
  }
  return seconds;
}

const makeQuattro = (ground: Ground = FLAT, obstacles?: ObstacleSet) => new Vehicle(AUDI_QUATTRO, ground, obstacles);
const launchTo = (car: Vehicle, kmh: number, maxSeconds = 40) =>
  run(car, maxSeconds, () => ({ throttle: 1 }), () => car.speed * 3.6 >= kmh);

describe('AUDI_QUATTRO specification and registry', () => {
  it('exports CAR_SPECS, CARS, and authentic Group B geometry & engine power', () => {
    expect(CAR_SPECS.a110).toBe(ALPINE_A110);
    expect(CAR_SPECS.quattro).toBe(AUDI_QUATTRO);
    expect(CARS.map((c) => c.id)).toEqual(['a110', 'quattro', 'rb19']);
    expect(ALPINE_A110.id).toBe('a110');
    expect(ALPINE_A110.drive).toBe('rwd');
    expect(ALPINE_A110.engineSound).toBe('i4');
    expect(ALPINE_A110.bodyProfile).toBe('a110');

    expect(AUDI_QUATTRO.id).toBe('quattro');
    expect(AUDI_QUATTRO.drive).toBe('awd');
    expect(AUDI_QUATTRO.engineSound).toBe('i5-turbo');
    expect(AUDI_QUATTRO.bodyProfile).toBe('quattro');
    expect(AUDI_QUATTRO.mass).toBe(1165);
    expect(AUDI_QUATTRO.front.z - AUDI_QUATTRO.rear.z).toBeCloseTo(2.224, 3);
    // ~54% front / 46% rear static weight split
    const frontShareWeight = -AUDI_QUATTRO.rear.z / (AUDI_QUATTRO.front.z - AUDI_QUATTRO.rear.z);
    expect(frontShareWeight).toBeCloseTo(0.54, 2);

    const e = makeQuattro().drivetrain.engine;
    let peakKw = 0;
    let peakKwRpm = 0;
    let peakNm = 0;
    for (let r = 1000; r <= 8000; r += 50) {
      const t = e.fullThrottleTorque(r);
      const kw = (t * r) / RPM / 1000;
      if (kw > peakKw) {
        peakKw = kw;
        peakKwRpm = r;
      }
      if (t > peakNm) peakNm = t;
    }
    expect(peakKw).toBeGreaterThan(345);
    expect(peakKw).toBeLessThan(355);
    expect(peakKwRpm).toBeGreaterThanOrEqual(7300);
    expect(peakKwRpm).toBeLessThanOrEqual(7600);
    expect(peakNm).toBeCloseTo(480, 0);
    // Moderate torque below 3200 rpm vs explosive boost at 5500 rpm
    expect(e.fullThrottleTorque(2500)).toBeLessThan(220);
    expect(e.fullThrottleTorque(5500)).toBeGreaterThan(475);
  });

  it('settles at rally ride height with ~54/46 corner loads and zero creep at idle', () => {
    const car = makeQuattro();
    run(car, 4, () => ({}));
    expect(car.speed).toBeLessThan(0.005);
    expect(car.position.y).toBeCloseTo(AUDI_QUATTRO.cgHeight, 2);
    const frontLoad = car.wheels[0].load + car.wheels[1].load;
    const rearLoad = car.wheels[2].load + car.wheels[3].load;
    const total = frontLoad + rearLoad;
    expect(total / (AUDI_QUATTRO.mass * G)).toBeCloseTo(1, 2);
    expect(frontLoad / total).toBeGreaterThan(0.52);
    expect(frontLoad / total).toBeLessThan(0.56);
    expect(car.drivetrain.engine.rpm).toBeGreaterThan(950);
    expect(car.drivetrain.engine.rpm).toBeLessThan(1150);
  });
});

describe('permanent 4WD drivetrain solver', () => {
  it('matches update() and updatePacked() identically on AWD', () => {
    const d1 = new Drivetrain(AUDI_QUATTRO.drivetrain, AUDI_QUATTRO.engine, AUDI_QUATTRO);
    const d2 = new Drivetrain(AUDI_QUATTRO.drivetrain, AUDI_QUATTRO.engine, AUDI_QUATTRO);
    const w1 = [8, 8.5, 7.5, 8.2];
    const w2 = [...w1];
    const inertia = new Float64Array([1.05, 1.05, 1.05, 1.05]);
    const road = new Float64Array([-120, -140, -160, -150]);
    const brake = new Float64Array([0, 0, 0, 0]);
    const buf = new Float64Array(2);

    for (let i = 0; i < 400; i++) {
      const th = i < 250 ? 1 : 0.2;
      d1.update(th, w1, inertia, road, brake, DT);
      buf[0] = th;
      buf[1] = DT;
      d2.updatePacked(buf, w2, inertia, road, brake);
    }

    for (let i = 0; i < 4; i++) expect(w1[i]).toBeCloseTo(w2[i], 10);
    expect(d1.engine.omega).toBeCloseTo(d2.engine.omega, 10);
    expect(d1.clutchTorque).toBeCloseTo(d2.clutchTorque, 8);
  });

  it('splits torque in frontTorqueShare : rearShare with an open center diff and locks axles with center diff preload/ramp', () => {
    const openSpec: CarSpec = {
      ...AUDI_QUATTRO,
      centerDiffPreload: 0,
      centerDiffRamp: 0,
      drivetrain: { ...AUDI_QUATTRO.drivetrain, centerDiffPreload: 0, centerDiffRamp: 0 },
    };
    const dOpen = new Drivetrain(openSpec.drivetrain, openSpec.engine, openSpec);
    dOpen.engine.omega = 5000 / RPM;
    dOpen.engine.charge = 1;
    dOpen.engine.boost = 1;
    dOpen.clutchEngagement = 1;
    const wOpen = [0, 0, 0, 0];
    const inertia = new Float64Array([1, 1, 1, 1]);
    const zero = new Float64Array([0, 0, 0, 0]);

    for (let i = 0; i < 150; i++) dOpen.update(1, wOpen, inertia, zero, zero, DT);
    const frontAvg = (wOpen[0] + wOpen[1]) * 0.5;
    const rearAvg = (wOpen[2] + wOpen[3]) * 0.5;
    expect(frontAvg).toBeGreaterThan(20);
    expect(rearAvg).toBeGreaterThan(20);
    // Exact 40% : 60% playful rally static split
    expect(frontAvg / (frontAvg + rearAvg)).toBeCloseTo(0.4, 2);

    // With Quattro's center diff preload & ramp engaged on boost, unequal road resistance stays tightly coupled
    const dLocked = new Drivetrain(AUDI_QUATTRO.drivetrain, AUDI_QUATTRO.engine, AUDI_QUATTRO);
    dLocked.engine.omega = 5000 / RPM;
    dLocked.engine.charge = 1;
    dLocked.engine.boost = 1;
    dLocked.clutchEngagement = 1;
    dLocked.clutchTorque = 400;
    const wLocked = [40, 40, 40, 40];
    const slipRoad = new Float64Array([0, 0, -450, -450]); // front axle unloaded, rear heavily loaded
    for (let i = 0; i < 120; i++) dLocked.update(1, wLocked, inertia, slipRoad, zero, DT);
    const lockedFront = (wLocked[0] + wLocked[1]) * 0.5;
    const lockedRear = (wLocked[2] + wLocked[3]) * 0.5;
    // Center diff prevents front axle from running away while transferring drive to the loaded rear
    expect(Math.abs(lockedFront - lockedRear)).toBeLessThan(1.0);
    expect(lockedRear).toBeGreaterThan(42);
  });

  it('drives and spins all 4 wheels under full throttle on loose gravel (unlike RWD A110)', () => {
    const q = makeQuattro(FLAT_DIRT);
    const a = new Vehicle(ALPINE_A110, FLAT_DIRT);
    q.tcEnabled = false;
    a.tcEnabled = false;

    let qFrontPeakSlip = 0;
    let qRearPeakSlip = 0;
    let aFrontPeakSlip = 0;
    run(q, 1.8, () => ({ throttle: 1 }), (t) => {
      if (t > 0.25) {
        qFrontPeakSlip = Math.max(qFrontPeakSlip, q.wheels[0].tire.slipX);
        qRearPeakSlip = Math.max(qRearPeakSlip, q.wheels[2].tire.slipX);
      }
    });
    run(a, 1.8, () => ({ throttle: 1 }), (t) => {
      if (t > 0.25) {
        aFrontPeakSlip = Math.max(aFrontPeakSlip, a.wheels[0].tire.slipX);
      }
    });

    // Quattro puts power to ALL 4 wheels (front & rear both pull with positive slip)
    expect(qFrontPeakSlip).toBeGreaterThan(0.15);
    expect(qRearPeakSlip).toBeGreaterThan(0.15);
    expect(q.wheels[0].tire.fx).toBeGreaterThan(500);
    expect(q.wheels[2].tire.fx).toBeGreaterThan(500);
    // RWD A110 front wheels are undriven
    expect(aFrontPeakSlip).toBeLessThan(0.02);
  });

  it('AWD TractionControl detects front-axle spin as well as rear-axle spin', () => {
    const tc = new TractionControl(AUDI_QUATTRO);
    const tires = [0, 1, 2, 3].map((i) => new Tire(i < 2 ? AUDI_QUATTRO.front.tire : AUDI_QUATTRO.rear.tire));
    // Front axle spinning hard while rear axle has grip
    tires[0].gripX = tires[1].gripX = 1.9;
    tires[2].gripX = tires[3].gripX = 0.2;
    tires[0].fx = tires[1].fx = 900;
    tires[2].fx = tires[3].fx = 1200;
    const buf = new Float64Array([14, DT]);
    for (let i = 0; i < 200; i++) {
      tc.update(true, 1, tires, 12.4, 480, 1, buf, false);
    }
    expect(tc.active).toBe(true);
    expect(tc.limit).toBeLessThan(0.85);
  });
});

describe('Group B rally pace, gravel traction & hairpin handling', () => {
  it('delivers authentic Group B 0-100 km/h pace and ~225 km/h top speed on asphalt', () => {
    const car = makeQuattro(FLAT);
    const t100 = launchTo(car, 100);
    const drift = Math.abs(car.position.x);
    run(car, 40, () => ({ throttle: 1 }));
    const top = car.speed * 3.6;
    console.log({ quattroAsphalt: { t100: +t100.toFixed(2), top: +top.toFixed(1), drift: +drift.toFixed(2), gear: car.drivetrain.gear } });

    expect(t100).toBeGreaterThan(2.5);
    expect(t100).toBeLessThan(4.2);
    expect(top).toBeGreaterThan(218);
    expect(top).toBeLessThan(230);
    expect(drift).toBeLessThan(1.0);
  });

  it('launches dramatically faster than RWD Alpine A110 on loose Portuguese gravel', () => {
    const gravelTime = (spec: CarSpec, tc: boolean, targetKmh: number) => {
      const car = new Vehicle(spec, FLAT_DIRT);
      car.tcEnabled = tc;
      return launchTo(car, targetKmh, 20);
    };
    const q100 = gravelTime(AUDI_QUATTRO, true, 100);
    const a100 = gravelTime(ALPINE_A110, true, 100);
    const q100NoTc = gravelTime(AUDI_QUATTRO, false, 100);
    const q60NoTc = gravelTime(AUDI_QUATTRO, false, 60);
    const a60NoTc = gravelTime(ALPINE_A110, false, 60);
    console.log({ gravelLaunch: { q100: +q100.toFixed(2), q100NoTc: +q100NoTc.toFixed(2), a100: +a100.toFixed(2), q60NoTc: +q60NoTc.toFixed(2), a60NoTc: +a60NoTc.toFixed(2) } });

    expect(q100).toBeLessThan(a100 - 1.2);
    expect(q100).toBeLessThan(4.6);
    expect(q60NoTc).toBeLessThan(a60NoTc - 0.7);
  });

  it('relaxes center diff under hydraulic handbrake to pivot effortlessly into gravel hairpins', () => {
    const hairpin = (useHandbrake: boolean) => {
      const car = makeQuattro(FLAT_DIRT);
      car.tcEnabled = false;
      launchTo(car, 60);
      const heading0 = Math.atan2(
        2 * (car.orientation.x * car.orientation.z + car.orientation.w * car.orientation.y),
        1 - 2 * (car.orientation.x ** 2 + car.orientation.y ** 2),
      );
      let peakYaw = 0;
      let minRearWheelRatio = 1;
      let minFrontWheelRatio = 1;
      run(car, 1.0, (t) => ({
        throttle: t < 0.5 ? 0 : 0.7,
        steer: 0.75,
        handbrake: useHandbrake && t < 0.5 ? 1 : 0,
      }), (t) => {
        peakYaw = Math.max(peakYaw, Math.abs(car.angularVelocity.y));
        if (t > 0.15 && t < 0.48 && car.speed > 5) {
          const roadW = car.speed / AUDI_QUATTRO.front.tire.radius;
          const frontW = (car.wheelSpeed(0) + car.wheelSpeed(1)) * 0.5;
          const rearW = (car.wheelSpeed(2) + car.wheelSpeed(3)) * 0.5;
          minFrontWheelRatio = Math.min(minFrontWheelRatio, frontW / roadW);
          minRearWheelRatio = Math.min(minRearWheelRatio, rearW / roadW);
        }
      });
      const heading1 = Math.atan2(
        2 * (car.orientation.x * car.orientation.z + car.orientation.w * car.orientation.y),
        1 - 2 * (car.orientation.x ** 2 + car.orientation.y ** 2),
      );
      let turned = heading1 - heading0;
      while (turned > Math.PI) turned -= Math.PI * 2;
      while (turned < -Math.PI) turned += Math.PI * 2;
      return { peakYaw, turnedDeg: (Math.abs(turned) * 180) / Math.PI, minFrontWheelRatio, minRearWheelRatio };
    };

    const withHb = hairpin(true);
    const noHb = hairpin(false);
    console.log({ hairpin: { withHb, noHb } });

    // Rear wheels lock under hydraulic handbrake while front wheels stay free to roll & steer
    expect(withHb.minRearWheelRatio).toBeLessThan(0.2);
    expect(withHb.minFrontWheelRatio).toBeGreaterThan(0.55);
    // Crisp hairpin rotation significantly tighter than turning without handbrake
    expect(withHb.peakYaw).toBeGreaterThan(noHb.peakYaw * 1.25);
    expect(withHb.turnedDeg).toBeGreaterThan(noHb.turnedDeg + 8);
  });

  it('sticks a huge Salto de Fafe jump landing cleanly with long-travel Bilstein suspension', () => {
    const jump = (spec: CarSpec, dropHeight: number) => {
      const car = new Vehicle(spec, FLAT_DIRT);
      car.position.set(0, spec.cgHeight + dropHeight, 0);
      car.velocity.set(0, 1.0, 32); // cresting Salto de Fafe at ~115 km/h
      for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 32 / spec.front.tire.radius;
      car.drivetrain.gear = car.drivetrain.targetGear = 3;

      let landed = false;
      let lowestY = Infinity;
      let postLandBounceY = 0;
      let peakG = 0;

      run(car, 3.0, () => ({ throttle: 0.5 }), () => {
        if (!Number.isFinite(car.position.y + car.velocity.y + car.wheels[0].travel)) {
          throw new Error('jump landing diverged');
        }
        if (!landed && car.wheels.some((w) => w.onGround)) landed = true;
        if (landed) {
          if (car.position.y < lowestY) lowestY = car.position.y;
          if (car.position.y > postLandBounceY && lowestY < spec.cgHeight + 0.05) {
            postLandBounceY = car.position.y;
          }
          peakG = Math.max(peakG, car.crash.frameG);
        }
      });
      return {
        car,
        landed,
        lowestY,
        bounceHeight: postLandBounceY - spec.cgHeight,
        crush: car.bodywork.maxCrush(),
        peakG,
      };
    };

    const q = jump(AUDI_QUATTRO, 1.15);
    const a = jump(ALPINE_A110, 1.15);
    console.log({
      fafeJump: {
        quattro: { lowestY: +q.lowestY.toFixed(3), bounce: +q.bounceHeight.toFixed(3), crush: +q.crush.toFixed(4), peakG: +q.peakG.toFixed(2) },
        a110: { lowestY: +a.lowestY.toFixed(3), bounce: +a.bounceHeight.toFixed(3), crush: +a.crush.toFixed(4), peakG: +a.peakG.toFixed(2) },
      },
    });

    expect(q.landed).toBe(true);
    expect(q.car.wheels.every((w) => w.onGround)).toBe(true);
    expect(q.car.position.y).toBeCloseTo(AUDI_QUATTRO.cgHeight, 1);
    expect(q.car.forwardSpeed).toBeGreaterThan(22);
    // Digressive rally Bilstein dampers soak up the landing with < half the rebound bounce of the road A110
    expect(q.bounceHeight).toBeLessThan(0.25);
    expect(q.bounceHeight).toBeLessThan(a.bounceHeight * 0.55);
    // High 0.27 m rally underside + 0.14 m bump travel keeps the car intact on touchdown
    expect(q.crush).toBeLessThan(0.015);
    expect(q.peakG).toBeLessThan(1.5);
  });

  it('brakes shorter & stays steerable with ABS on asphalt and gravel, and mirrors left/right turns symmetrically', () => {
    const stop = (ground: Ground, abs: boolean, steer = 0) => {
      const car = makeQuattro(ground);
      launchTo(car, 90);
      car.absEnabled = abs;
      const x0 = car.position.x;
      const z0 = car.position.z;
      run(car, 12, () => ({ brake: 1, steer }), () => car.speed < 0.2);
      return { dist: Math.hypot(car.position.x - x0, car.position.z - z0), aside: Math.abs(car.position.x - x0) };
    };
    const asphaltAbs = stop(FLAT, true, 0);
    const asphaltLocked = stop(FLAT, false, 0);
    const asphaltSteerAbs = stop(FLAT, true, 0.2);
    const asphaltSteerLocked = stop(FLAT, false, 0.2);
    const dirtAbs = stop(FLAT_DIRT, true, 0);
    const dirtLocked = stop(FLAT_DIRT, false, 0);
    const dirtSteerAbs = stop(FLAT_DIRT, true, 0.25);
    const dirtSteerLocked = stop(FLAT_DIRT, false, 0.25);
    console.log({
      braking: {
        asphaltAbs: +asphaltAbs.dist.toFixed(1),
        asphaltLocked: +asphaltLocked.dist.toFixed(1),
        asphaltSteerAside: [+asphaltSteerAbs.aside.toFixed(2), +asphaltSteerLocked.aside.toFixed(2)],
        dirtAbs: +dirtAbs.dist.toFixed(1),
        dirtLocked: +dirtLocked.dist.toFixed(1),
        dirtSteerAside: [+dirtSteerAbs.aside.toFixed(2), +dirtSteerLocked.aside.toFixed(2)],
      },
    });
    expect(asphaltAbs.dist).toBeGreaterThan(22);
    expect(asphaltAbs.dist).toBeLessThan(asphaltLocked.dist * 0.88);
    expect(asphaltSteerAbs.aside).toBeGreaterThan(3.0);
    expect(asphaltSteerLocked.aside).toBeLessThan(asphaltSteerAbs.aside * 0.4);
    expect(dirtAbs.dist).toBeLessThan(dirtLocked.dist);
    expect(dirtSteerAbs.aside).toBeGreaterThan(dirtSteerLocked.aside * 1.35);

    const turn = (sign: number) => {
      const car = makeQuattro(FLAT_DIRT);
      car.velocity.z = 18;
      car.drivetrain.gear = car.drivetrain.targetGear = 0;
      for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 18 / AUDI_QUATTRO.front.tire.radius;
      run(car, 2.0, () => ({ steer: sign * 0.25 }));
      return car;
    };
    const left = turn(1);
    const right = turn(-1);
    expect(left.position.x).toBeGreaterThan(3);
    expect(left.position.x + right.position.x).toBeCloseTo(0, 1);
    expect(left.position.z - right.position.z).toBeCloseTo(0, 1);
  });

  it('accelerates and turns crisply under full throttle on dirt with TC/ESC enabled (never chokes or stalls)', () => {
    const cornerDrive = (startKmh: number, input: number, durationMs: number) => {
      const car = makeQuattro(FLAT_DIRT);
      car.tcEnabled = true;
      const auto = new AutoShifter();
      if (startKmh > 0) {
        car.velocity.set(0, 0, startKmh / 3.6);
        car.drivetrain.gear = car.drivetrain.targetGear = startKmh > 50 ? 2 : 1;
        car.drivetrain.engine.omega = 400;
        for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = (startKmh / 3.6) / car.wheels[i].axle.tire.radius;
      }
      let minTcLim = 1;
      let minEscTh = 1;
      let peakKmh = startKmh;
      let maxYaw = 0;
      let minYawAfterTurn = Infinity;
      const wb = AUDI_QUATTRO.front.z - AUDI_QUATTRO.rear.z;
      const local = new Vector3();
      const invQ = new Quaternion();
      let steer = 0;
      for (let ms = 0; ms < durationMs; ms++) {
        local.copy(car.velocity).applyQuaternion(invQ.copy(car.orientation).invert());
        const v = Math.hypot(local.x, Math.max(local.z, 0));
        const limit = Math.min(AUDI_QUATTRO.steering.maxAngle, Math.atan((wb * 6.2) / Math.max(v * v, 1)) + AUDI_QUATTRO.front.tire.peakSlipY * 1.05 * 1.65);
        const slide = smoothstep(2.5, 6, v) * clamp(Math.atan2(local.x, Math.max(local.z, 0.5)), -0.78, 0.78);
        const target = clamp((input * limit + slide * 0.92) / AUDI_QUATTRO.steering.maxAngle, -1, 1);
        const returning = Math.abs(target) < Math.abs(steer) || target * steer < 0;
        const rate = (returning ? 4.0 : 2.35) / (1 + v * 0.018);
        steer += clamp(target - steer, -rate * DT, rate * DT);
        const c: Controls = { throttle: 1, brake: 0, steer, handbrake: 0 };
        auto.update(car, c.throttle, c.brake, DT);
        car.step(c, DT);
        const kmh = car.speed * 3.6;
        if (kmh > peakKmh) peakKmh = kmh;
        if (ms >= 500) {
          minTcLim = Math.min(minTcLim, car.tc.limit);
          minEscTh = Math.min(minEscTh, car.esc.throttle);
          maxYaw = Math.max(maxYaw, car.angularVelocity.y);
          minYawAfterTurn = Math.min(minYawAfterTurn, car.angularVelocity.y);
        }
      }
      return { endKmh: car.speed * 3.6, peakKmh, minTcLim, minEscTh, maxYaw, minYawAfterTurn };
    };

    const launch = cornerDrive(0, 1, 3000);
    expect(launch.endKmh).toBeGreaterThan(30);
    expect(launch.peakKmh).toBeGreaterThan(35);
    expect(launch.minTcLim).toBeGreaterThanOrEqual(0.55);
    expect(launch.minEscTh).toBeGreaterThanOrEqual(0.7);
    expect(launch.maxYaw).toBeGreaterThan(1.2);

    const mid = cornerDrive(50, 1, 2000);
    expect(mid.endKmh).toBeGreaterThan(65);
    expect(mid.minTcLim).toBeGreaterThanOrEqual(0.55);
    expect(mid.minEscTh).toBeGreaterThanOrEqual(0.7);
    expect(mid.maxYaw).toBeGreaterThan(0.75);
    expect(mid.minYawAfterTurn).toBeGreaterThan(0.25);

    const fast = cornerDrive(80, 1, 2000);
    expect(fast.endKmh).toBeGreaterThan(82);
    expect(fast.minTcLim).toBeGreaterThanOrEqual(0.55);
    expect(fast.minEscTh).toBeGreaterThanOrEqual(0.7);
    expect(fast.maxYaw).toBeGreaterThan(0.65);
    expect(fast.minYawAfterTurn).toBeGreaterThan(0.25);
  });
});

describe('Quattro bodywork envelope, roll cage & detachable panels', () => {
  it('builds boxy Group B crush envelope and matching panel table', () => {
    const bw = new Bodywork(AUDI_QUATTRO.cgHeight, 'quattro');
    expect(bw.profile).toBe('quattro');
    expect(bw.maxZ).toBeCloseTo(2.1, 2);
    expect(bw.minZ).toBeCloseTo(-2.06, 2);
    expect(bw.maxX).toBeCloseTo(0.91, 2);
    expect(bw.maxY + AUDI_QUATTRO.cgHeight).toBeCloseTo(1.35, 2);
    expect(bw.minY + AUDI_QUATTRO.cgHeight).toBeCloseTo(0.27, 2);
    expect(bw.undersideNodes.length).toBe(4);
    expect(bw.noseNodes.length).toBeGreaterThan(4);
    expect(bw.tailNodes.length).toBeGreaterThan(4);

    // Exact same 10 panel names & indices as A110 PANELS so CarModel & Hud stay 100% compatible
    const qPanels = panelsFor('quattro');
    const aPanels = panelsFor('a110');
    expect(aPanels).toBe(PANELS);
    expect(qPanels).toBe(QUATTRO_PANELS);
    expect(qPanels.map((p) => p.name)).toEqual(PANELS.map((p) => p.name));
  });

  it('detaches panels in a rigid-wall impact, protects the roll-caged roof, and repairs cleanly', () => {
    const wall = new Obstacle({ kind: 'box', half: new Vector3(4, 0.75, 0.4) }, new Vector3(0, 0.75, 10));
    const car = makeQuattro(FLAT, new ObstacleSet([wall]));
    car.velocity.set(0, 0, 85 / 3.6);
    for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 85 / 3.6 / 0.325;
    car.drivetrain.gear = car.drivetrain.targetGear = 0;
    for (let i = 0; i < 3000; i++) car.step(idle, DT);

    const looseNames = car.parts.loose.map((p) => (p.kind === 'wheel' ? `wheel ${p.index}` : car.parts.panels[p.index].name));
    expect(car.bodywork.maxCrush()).toBeGreaterThan(0.35);
    expect(looseNames).toContain('front bumper');

    car.repair();
    expect(car.bodywork.maxCrush()).toBe(0);
    expect(car.parts.loose).toEqual([]);

    // Rollover protection: Quattro's roll-caged steel roof crushes less than the aluminium A110
    const roofDrop = (spec: CarSpec) => {
      const c = new Vehicle(spec, FLAT);
      c.position.y = 2.6;
      c.orientation.set(0, 0, 1, 0);
      for (let i = 0; i < 4000; i++) c.step(idle, DT);
      return c.bodywork.maxCrush();
    };
    const qRoofCrush = roofDrop(AUDI_QUATTRO);
    const aRoofCrush = roofDrop(ALPINE_A110);
    expect(qRoofCrush).toBeGreaterThan(0.01);
    expect(qRoofCrush).toBeLessThan(aRoofCrush);
  });
});
