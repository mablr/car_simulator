import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { AutoShifter } from '../src/physics/automatic';
import { Bodywork } from '../src/physics/bodywork';
import { ALPINE_A110, AUDI_QUATTRO, CARS, CAR_SPECS, RED_BULL_RB19 } from '../src/physics/carSpec';
import { FLAT, createGroundSample, type Ground } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { PANELS, RB19_PANELS, panelsFor } from '../src/physics/parts';
import { G, RPM } from '../src/physics/util';
import { Vehicle, type Controls } from '../src/physics/vehicle';

const DT = 0.001;
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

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

const makeRb19 = (ground: Ground = FLAT, obstacles?: ObstacleSet) => new Vehicle(RED_BULL_RB19, ground, obstacles);
const launchTo = (car: Vehicle, kmh: number, maxSeconds = 40) =>
  run(car, maxSeconds, () => ({ throttle: 1 }), () => car.speed * 3.6 >= kmh);

/** Synthetic Eau Rouge / Raidillon vertical dip + asphalt ripples for 330 km/h compression testing */
const EAU_ROUGE_COMPRESSION: Ground = {
  sample(_x, z, out = createGroundSample()) {
    // Smooth valley dip centered at z = 250 m (~340 m curvature radius -> ~2.5 G vertical compression at 330 km/h)
    // plus realistic FIA asphalt undulations
    const u = (z - 250) / 85;
    const dip = 2.6 * Math.exp(-u * u);
    const dDipDz = dip * (-2 * u / 85);
    const ripple = 0.008 * Math.sin(z * 0.75) + 0.004 * Math.sin(z * 2.1);
    const dRippleDz = 0.008 * 0.75 * Math.cos(z * 0.75) + 0.004 * 2.1 * Math.cos(z * 2.1);
    const height = -dip + ripple;
    const slope = -dDipDz + dRippleDz;
    const inv = 1 / Math.hypot(1, slope);
    out.height = height;
    out.normal.set(0, inv, -slope * inv);
    out.grip = 1;
    out.drag = 1;
    out.kind = 'asphalt';
    out.kerb = undefined;
    return out;
  },
};

describe('RED_BULL_RB19 specification and registry', () => {
  it('registers rb19 in CAR_SPECS & CARS with authentic 2023 F1 geometry and ~735 kW hybrid power', () => {
    expect(CAR_SPECS.a110).toBe(ALPINE_A110);
    expect(CAR_SPECS.quattro).toBe(AUDI_QUATTRO);
    expect(CAR_SPECS.rb19).toBe(RED_BULL_RB19);
    expect(CARS.map((c) => c.id)).toContain('rb19');
    expect(CARS.find((c) => c.id === 'rb19')?.name).toBe('Red Bull RB19 (F1)');

    expect(RED_BULL_RB19.id).toBe('rb19');
    expect(RED_BULL_RB19.drive).toBe('rwd');
    expect(RED_BULL_RB19.engineSound).toBe('f1-v6');
    expect(RED_BULL_RB19.bodyProfile).toBe('rb19');
    expect(RED_BULL_RB19.mass).toBe(798);
    expect(RED_BULL_RB19.cgHeight).toBe(0.29);
    expect(RED_BULL_RB19.front.z - RED_BULL_RB19.rear.z).toBeCloseTo(3.6, 3);
    expect(RED_BULL_RB19.drivetrain.gears.length).toBe(8);

    const e = makeRb19().drivetrain.engine;
    let peakKw = 0;
    let peakNm = 0;
    for (let r = 4200; r <= 13500; r += 50) {
      const t = e.fullThrottleTorque(r);
      const kw = (t * r) / RPM / 1000;
      if (kw > peakKw) peakKw = kw;
      if (t > peakNm) peakNm = t;
    }
    expect(peakKw).toBeGreaterThan(725);
    expect(peakKw).toBeLessThan(750);
    expect(peakNm).toBeGreaterThan(625);
    expect(peakNm).toBeLessThan(655);
  });

  it('builds F1 bodywork envelope, 0.06 m plank underside, and 10 matching panel entries', () => {
    const bw = new Bodywork(RED_BULL_RB19.cgHeight, 'rb19');
    expect(bw.profile).toBe('rb19');
    expect(bw.maxZ).toBeCloseTo(2.82, 2);
    expect(bw.minZ).toBeCloseTo(-2.55, 2);
    expect(bw.maxX).toBeCloseTo(1.007, 2); // outer face of the rear tyres
    expect(bw.minY + RED_BULL_RB19.cgHeight).toBeCloseTo(0.06, 2);
    expect(bw.undersideNodes.length).toBe(4);
    expect(bw.noseNodes.length).toBeGreaterThan(4);
    expect(bw.tailNodes.length).toBeGreaterThan(4);

    const rbPanels = panelsFor('rb19');
    expect(rbPanels).toBe(RB19_PANELS);
    expect(rbPanels.slice(0, PANELS.length).map((p) => p.name)).toEqual(PANELS.map((p) => p.name));
  });
});

describe('2023 F1 RB19 performance telemetry', () => {
  it('settles cleanly at F1 ride height with zero idle creep at 4,200 RPM', () => {
    const car = makeRb19();
    run(car, 3, () => ({}));
    const totalLoad = car.wheels.reduce((s, w) => s + w.load, 0);
    console.log({
      rb19Idle: {
        kmh: +(car.speed * 3.6).toFixed(3),
        rpm: Math.round(car.drivetrain.engine.rpm),
        clutch: +car.drivetrain.clutchEngagement.toFixed(3),
        y: +car.position.y.toFixed(3),
      },
    });
    expect(car.speed).toBeLessThan(0.01);
    expect(car.position.y).toBeCloseTo(RED_BULL_RB19.cgHeight, 2);
    expect(totalLoad / (RED_BULL_RB19.mass * G)).toBeCloseTo(1, 2);
    expect(car.drivetrain.engine.rpm).toBeGreaterThan(4000);
    expect(car.drivetrain.engine.rpm).toBeLessThan(4400);
  });

  it('delivers F1 acceleration (0-100 < 3.0 s, 0-200 < 5.8 s) and Spa top speed (325-358 km/h) through all 8 gears', () => {
    const car = makeRb19();
    const t100 = launchTo(car, 100, 10);
    const t200 = t100 + launchTo(car, 200, 15);
    const driftAt200 = Math.abs(car.position.x);
    run(car, 25, () => ({ throttle: 1 }));
    const top = car.speed * 3.6;
    console.log({
      rb19Straight: {
        t100: +t100.toFixed(2),
        t200: +t200.toFixed(2),
        top: +top.toFixed(1),
        driftAt200: +driftAt200.toFixed(3),
        gear: car.drivetrain.gear,
        rpm: Math.round(car.drivetrain.engine.rpm),
      },
    });

    expect(t100).toBeLessThan(3.0);
    expect(t200).toBeLessThan(5.8);
    expect(top).toBeGreaterThanOrEqual(325);
    expect(top).toBeLessThanOrEqual(358);
    expect(car.drivetrain.gear).toBe(8);
    expect(driftAt200).toBeLessThan(3.0);
  });

  it('pulls > 3.5 G lateral cornering at 250 km/h with ground-effect downforce', () => {
    const cornerAt250 = (tcEnabled: boolean) => {
      const car = makeRb19();
      car.tcEnabled = tcEnabled;
      const v0 = 250 / 3.6;
      car.velocity.set(0, 0, v0);
      car.drivetrain.gear = car.drivetrain.targetGear = 6;
      car.drivetrain.engine.omega = (v0 / RED_BULL_RB19.rear.tire.radius) * car.drivetrain.ratio(6);
      car.drivetrain.clutchEngagement = 1;
      for (let i = 0; i < 4; i++) {
        (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = v0 / RED_BULL_RB19.front.tire.radius;
      }
      // Settle aero suspension load briefly before turning in
      run(car, 0.35, () => ({ throttle: 0.75 }));
      let peakLatG = 0;
      let minSpeedKmh = Infinity;
      run(car, 3.0, (t) => ({
        throttle: car.speed * 3.6 < 252 ? 1.0 : 0.65,
        steer: Math.min(0.45, t * 0.25),
      }), (t) => {
        if (t > 0.25) {
          const latG = Math.abs(car.angularVelocity.y * car.speed) / G;
          if (latG > peakLatG) peakLatG = latG;
          const kmh = car.speed * 3.6;
          if (kmh < minSpeedKmh) minSpeedKmh = kmh;
        }
      });
      return { peakLatG, endKmh: car.speed * 3.6, minSpeedKmh, escActive: car.esc.active };
    };

    const withEsc = cornerAt250(true);
    const noEsc = cornerAt250(false);
    console.log({ rb19Corner250: { withEsc, noEsc } });

    expect(withEsc.peakLatG).toBeGreaterThan(3.5);
    expect(noEsc.peakLatG).toBeGreaterThan(3.5);
  });

  it('brakes at > 3.5 G from 300 km/h with carbon-ceramic brakes and high downforce', () => {
    const car = makeRb19();
    const v0 = 300 / 3.6;
    car.velocity.set(0, 0, v0);
    car.drivetrain.gear = car.drivetrain.targetGear = 7;
    car.drivetrain.engine.omega = (v0 / RED_BULL_RB19.rear.tire.radius) * car.drivetrain.ratio(7);
    car.drivetrain.clutchEngagement = 1;
    for (let i = 0; i < 4; i++) {
      (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = v0 / RED_BULL_RB19.front.tire.radius;
    }
    run(car, 0.25, () => ({ throttle: 0.8 }));
    const z0 = car.position.z;
    let peakDecelG = 0;
    const stopTime = run(car, 8, () => ({ brake: 1 }), () => {
      const decelG = -car.acceleration.z / G;
      if (decelG > peakDecelG) peakDecelG = decelG;
      return car.speed < 0.5;
    });
    const dist = car.position.z - z0;
    console.log({ rb19Brake300: { peakDecelG: +peakDecelG.toFixed(2), dist: +dist.toFixed(1), stopTime: +stopTime.toFixed(2), endGear: car.drivetrain.gear } });

    expect(peakDecelG).toBeGreaterThan(3.5);
    expect(dist).toBeLessThan(150);
  });

  it('handles 330 km/h Eau Rouge compression & bumps with zero NaN, zero blowup, and no structural crush', () => {
    const car = makeRb19(EAU_ROUGE_COMPRESSION);
    const v0 = 330 / 3.6;
    car.velocity.set(0, 0, v0);
    car.drivetrain.gear = car.drivetrain.targetGear = 8;
    car.drivetrain.engine.omega = (v0 / RED_BULL_RB19.rear.tire.radius) * car.drivetrain.ratio(8);
    car.drivetrain.clutchEngagement = 1;
    for (let i = 0; i < 4; i++) {
      (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = v0 / RED_BULL_RB19.front.tire.radius;
    }

    let maxFrontTravel = 0;
    let maxRearTravel = 0;
    let minPlankClearance = Infinity;
    run(car, 5.0, () => ({ throttle: 1 }), () => {
      if (
        !Number.isFinite(car.position.x) ||
        !Number.isFinite(car.position.y) ||
        !Number.isFinite(car.position.z) ||
        !Number.isFinite(car.velocity.y) ||
        !Number.isFinite(car.wheels[0].travel) ||
        !Number.isFinite(car.wheels[2].travel)
      ) {
        throw new Error('RB19 diverged over compression/bumps');
      }
      maxFrontTravel = Math.max(maxFrontTravel, car.wheels[0].travel, car.wheels[1].travel);
      maxRearTravel = Math.max(maxRearTravel, car.wheels[2].travel, car.wheels[3].travel);
      const g = EAU_ROUGE_COMPRESSION.sample(car.position.x, car.position.z);
      const clearance = car.position.y - g.height - (RED_BULL_RB19.cgHeight - 0.06);
      if (clearance < minPlankClearance) minPlankClearance = clearance;
    });

    console.log({
      rb19EauRouge: {
        endKmh: +(car.speed * 3.6).toFixed(1),
        maxFrontTravelMm: +(maxFrontTravel * 1000).toFixed(1),
        maxRearTravelMm: +(maxRearTravel * 1000).toFixed(1),
        minPlankClearanceMm: +(minPlankClearance * 1000).toFixed(1),
        crush: +car.bodywork.maxCrush().toFixed(4),
      },
    });

    expect(car.speed * 3.6).toBeGreaterThan(290);
    expect(car.bodywork.maxCrush()).toBeLessThan(0.01);
    expect(maxFrontTravel).toBeLessThan(RED_BULL_RB19.front.suspension.bumpTravel + 0.02);
    expect(maxRearTravel).toBeLessThan(RED_BULL_RB19.rear.suspension.bumpTravel + 0.02);
  });

  it('mirrors left and right turns with exact symmetry', () => {
    const turn = (sign: number) => {
      const car = makeRb19();
      const v0 = 50; // 180 km/h coasting in neutral (no crankshaft reaction)
      car.velocity.z = v0;
      car.drivetrain.gear = car.drivetrain.targetGear = 0;
      // A turning crank is a gyroscope that knows left from right, so this one stands still
      car.damage.engine = 0;
      car.drivetrain.engine.omega = 0;
      for (let i = 0; i < 4; i++) {
        (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = v0 / RED_BULL_RB19.front.tire.radius;
      }
      for (let i = 0; i < 3000; i++) {
        car.step({ throttle: 0, brake: 0, steer: sign * 0.14, handbrake: 0 }, DT);
      }
      return car;
    };

    const left = turn(1);
    const right = turn(-1);
    expect(left.position.x).toBeGreaterThan(15);
    expect(left.position.x + right.position.x).toBeCloseTo(0, 2);
    expect(left.position.z - right.position.z).toBeCloseTo(0, 2);
    expect(left.angularVelocity.y + right.angularVelocity.y).toBeCloseTo(0, 4);
  });

  it('detaches front wing on hard barrier hit, protects survival cell, and repairs cleanly', () => {
    const wall = new Obstacle({ kind: 'box', half: new Vector3(4, 0.75, 0.4) }, new Vector3(0, 0.75, 10));
    const car = makeRb19(FLAT, new ObstacleSet([wall]));
    car.velocity.set(0, 0, 95 / 3.6);
    for (let i = 0; i < 4; i++) {
      (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 95 / 3.6 / RED_BULL_RB19.front.tire.radius;
    }
    car.drivetrain.gear = car.drivetrain.targetGear = 0;
    for (let i = 0; i < 2500; i++) car.step(idle, DT);

    const looseNames = car.parts.loose.map((p) => (p.kind === 'wheel' ? `wheel ${p.index}` : car.parts.panels[p.index].name));
    expect(car.bodywork.maxCrush()).toBeGreaterThan(0.25);
    expect(looseNames).toContain('front bumper');

    car.repair();
    expect(car.bodywork.maxCrush()).toBe(0);
    expect(car.parts.loose).toEqual([]);
  });
});
