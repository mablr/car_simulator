import { describe, expect, it } from 'vitest';
import { Driver } from '../src/input';
import { AutoShifter } from '../src/physics/automatic';
import { ALPINE_A110, CAR_CATALOG, getCarEntry, URUS_2077 } from '../src/physics/carSpec';
import { FLAT, type Ground, type GroundSample } from '../src/physics/ground';
import { G, RPM } from '../src/physics/util';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import type { Touch } from '../src/ui/touch';

const DT = 0.001;
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0 };

function run(
  car: Vehicle,
  seconds: number,
  input: (t: number) => Partial<Controls>,
  each?: (t: number) => boolean | void,
) {
  const auto = new AutoShifter();
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    const t = i * DT;
    const c = { ...idle, ...input(t) };
    auto.update(car, c.throttle, c.brake, DT);
    car.step(c, DT);
    if (each?.(t)) return t;
  }
  return seconds;
}

describe('CAR_CATALOG and URUS_2077 spec', () => {
  it('exposes alpine and urus catalog entries via CAR_CATALOG and getCarEntry', () => {
    expect(CAR_CATALOG.map((c) => c.id)).toEqual(['alpine', 'urus', 'cybercab']);
    const alpine = getCarEntry('alpine');
    const urus = getCarEntry('urus');
    expect(alpine.spec).toBe(ALPINE_A110);
    expect(alpine.audioProfile).toBe('alpine');
    expect(urus.spec).toBe(URUS_2077);
    expect(urus.audioProfile).toBe('v8');
    expect(urus.drivetrain).toBe('AWD');
    expect(urus.spec.drivetrain.drive).toBe('awd');
    expect(urus.spec.drivetrain.frontSplit).toBeCloseTo(0.38, 2);
  });

  it('produces ~666 PS (490 kW) and 850 Nm from the 4.0L Twin-Turbo V8', () => {
    const car = new Vehicle(URUS_2077, FLAT);
    const e = car.drivetrain.engine;
    let peakKw = 0;
    let peakNm = 0;
    for (let r = 800; r <= 7200; r += 50) {
      const tq = e.fullThrottleTorque(r);
      peakNm = Math.max(peakNm, tq);
      peakKw = Math.max(peakKw, (tq * r) / RPM / 1000);
    }
    expect(peakNm).toBeCloseTo(850, 0);
    expect(peakKw).toBeGreaterThan(482);
    expect(peakKw).toBeLessThan(498);
  });

  it('settles cleanly at ride height with 2150 kg load and survives a big stunt drop', () => {
    const car = new Vehicle(URUS_2077, FLAT);
    run(car, 4, () => ({}));
    expect(car.speed).toBeLessThan(0.01);
    expect(car.position.y).toBeCloseTo(URUS_2077.cgHeight, 2);
    const totalLoad = car.wheels.reduce((s, w) => s + w.load, 0);
    expect(totalLoad / (URUS_2077.mass * G)).toBeCloseTo(1, 2);

    // Big 2.0 m stunt drop: tracks airtime, records landing impact, survives with zero bodywork damage
    car.position.y += 2.0;
    let peakAir = 0;
    let peakLanding = 0;
    run(car, 5.0, () => ({}), () => {
      if (car.airborneTime > peakAir) peakAir = car.airborneTime;
      if (car.lastLandingImpact > peakLanding) peakLanding = car.lastLandingImpact;
    });
    expect(peakAir).toBeGreaterThan(0.4);
    expect(peakLanding).toBeGreaterThan(4.5);
    expect(car.airborneTime).toBe(0);
    expect(car.lastLandingImpact).toBeLessThan(0.1);
    expect(Math.abs(car.position.y - URUS_2077.cgHeight)).toBeLessThan(0.015);
    expect(car.bodywork.maxCrush()).toBeLessThan(0.05);
    expect(car.damage.engine).toBe(1);
    expect(car.damage.leak).toBe(0);
    expect(car.damage.wheels.every((w) => !w.lost && !w.punctured)).toBe(true);
  });
});

describe('URUS_2077 true AWD drivetrain', () => {
  it('drives all 4 wheels on launch (unlike RWD Alpine)', () => {
    const urus = new Vehicle(URUS_2077, FLAT);
    let maxFrontFx = 0;
    let maxRearFx = 0;
    run(urus, 1.0, () => ({ throttle: 1 }), () => {
      maxFrontFx = Math.max(maxFrontFx, urus.wheels[0].tire.fx, urus.wheels[1].tire.fx);
      maxRearFx = Math.max(maxRearFx, urus.wheels[2].tire.fx, urus.wheels[3].tire.fx);
    });
    expect(maxFrontFx).toBeGreaterThan(2200);
    expect(maxRearFx).toBeGreaterThan(3200);
    // Front/rear traction split matches 38/62 bias (rear pushes harder than front)
    expect(maxRearFx).toBeGreaterThan(maxFrontFx);

    // Confirm RWD Alpine does NOT drive front wheels (tiny transient squat ripple only)
    const alpine = new Vehicle(ALPINE_A110, FLAT);
    let alpineMaxFrontFx = -Infinity;
    run(alpine, 1.0, () => ({ throttle: 1 }), () => {
      alpineMaxFrontFx = Math.max(alpineMaxFrontFx, alpine.wheels[0].tire.fx, alpine.wheels[1].tire.fx);
    });
    expect(alpineMaxFrontFx).toBeLessThan(250);
    expect(maxFrontFx).toBeGreaterThan(alpineMaxFrontFx * 10);
  });

  it('launches blisteringly fast, hits ~306 km/h top speed, and tracks straight', () => {
    const car = new Vehicle(URUS_2077, FLAT);
    const t100 = run(car, 20, () => ({ throttle: 1 }), () => car.speed * 3.6 >= 100);
    const driftX = Math.abs(car.position.x);
    run(car, 55, () => ({ throttle: 1 }));
    const topKmh = car.speed * 3.6;
    console.log({ urus_t100: t100, urus_topKmh: topKmh, urus_gear: car.drivetrain.gear, urus_driftX: driftX });
    expect(t100).toBeGreaterThan(2.5);
    expect(t100).toBeLessThan(4.2);
    expect(topKmh).toBeGreaterThan(298);
    expect(topKmh).toBeLessThan(314);
    expect(driftX).toBeLessThan(0.5);
  });

  it('maintains left/right cornering symmetry and handles split-friction surfaces cleanly', () => {
    const turn = (sign: number) => {
      const car = new Vehicle(URUS_2077, FLAT);
      car.velocity.z = 22;
      car.drivetrain.gear = car.drivetrain.targetGear = 0;
      for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = 22 / 0.374;
      for (let i = 0; i < 3000; i++) car.step({ ...idle, steer: sign * 0.16 }, DT);
      return car;
    };
    const left = turn(1);
    const right = turn(-1);
    expect(left.position.x).toBeGreaterThan(5);
    expect(left.position.x + right.position.x).toBeCloseTo(0, 1);
    expect(left.position.z - right.position.z).toBeCloseTo(0, 1);

    // Split-grip surface (left wheels on ice, right wheels on dry asphalt): AWD stays finite & pulls hard
    const splitGrip: Ground = {
      sample(x: number, z: number, out?: GroundSample): GroundSample {
        const s = FLAT.sample(x, z, out);
        s.grip = x > 0 ? 0.25 : 1.0;
        return s;
      },
    };
    const car = new Vehicle(URUS_2077, splitGrip);
    run(car, 2.0, () => ({ throttle: 1 }));
    expect(Number.isFinite(car.speed)).toBe(true);
    expect(car.speed).toBeGreaterThan(10);

    // Direct non-packed Drivetrain.update() AWD sanity check
    const omega = [0, 0, 0, 0];
    const inertia = [1.75, 1.75, 1.95, 1.95];
    const roadTorque = [0, 0, 0, 0];
    const brakeTorque = [0, 0, 0, 0];
    const dtDrivetrain = new Vehicle(URUS_2077, FLAT).drivetrain;
    for (let i = 0; i < 600; i++) dtDrivetrain.update(1, omega, inertia, roadTorque, brakeTorque, DT);
    expect(omega[0]).toBeGreaterThan(10);
    expect(omega[1]).toBeGreaterThan(10);
    expect(omega[2]).toBeGreaterThan(10);
    expect(omega[3]).toBeGreaterThan(10);
  });
});

describe('Nitro Overdrive, Backfire, BOV, Brake Heat & Drift Telemetry', () => {
  it('boosts acceleration & top speed on Nitro, drains/regens reserve, and stops when empty or immobilised', () => {
    const base = new Vehicle(URUS_2077, FLAT);
    run(base, 3.0, () => ({ throttle: 1 }));
    const baseSpeed = base.speed;

    const boosted = new Vehicle(URUS_2077, FLAT);
    let sawBoosting = false;
    let ignitionBackfire = 0;
    run(boosted, 3.0, () => ({ throttle: 1, nitro: 1 }), (t) => {
      if (boosted.boosting) sawBoosting = true;
      if (t < 0.05) ignitionBackfire = Math.max(ignitionBackfire, boosted.backfire);
    });
    expect(sawBoosting).toBe(true);
    expect(ignitionBackfire).toBeGreaterThan(0.7);
    expect(boosted.speed).toBeGreaterThan(baseSpeed * 1.18);
    expect(boosted.nitro).toBeLessThan(0.25);

    // Passive regen when not boosting + addNitro clamp
    const afterDrain = boosted.nitro;
    run(boosted, 2.0, () => ({ throttle: 0, nitro: 0 }));
    expect(boosted.boosting).toBe(false);
    expect(boosted.nitro).toBeGreaterThan(afterDrain + 0.07);
    boosted.addNitro(0.5);
    expect(boosted.nitro).toBeGreaterThan(afterDrain + 0.55);
    boosted.addNitro(5);
    expect(boosted.nitro).toBe(1);

    // Boosted top speed beats standard topSpeed (85 m/s)
    const runner = new Vehicle(URUS_2077, FLAT);
    run(runner, 25, () => {
      runner.addNitro(1);
      return { throttle: 1, nitro: 1 };
    });
    expect(runner.speed).toBeGreaterThan(URUS_2077.topSpeed! * 1.08);

    // Immobilised car cannot boost
    runner.damage.engine = 0;
    expect(runner.damage.immobilised).toBe(true);
    runner.step({ ...idle, throttle: 1, nitro: 1 }, DT);
    expect(runner.boosting).toBe(false);
  });

  it('triggers exhaust backfire & turbo BOV on high-RPM throttle lift-off and heats brake discs under hard braking', () => {
    const car = new Vehicle(URUS_2077, FLAT);
    // Run hard up past 150 km/h
    run(car, 5.5, () => ({ throttle: 1 }));
    expect(car.speed * 3.6).toBeGreaterThan(140);

    // Lift off abruptly at high RPM -> triggers backfire and BOV flutter
    // Force high RPM in 2nd/3rd if needed by ensuring we're >4800 RPM
    if (car.drivetrain.engine.rpm < 4800) {
      car.drivetrain.gear = car.drivetrain.targetGear = 3;
      run(car, 0.3, () => ({ throttle: 1 }));
    }
    let peakBackfire = 0;
    let peakBov = 0;
    run(car, 0.25, () => ({ throttle: 0 }), () => {
      peakBackfire = Math.max(peakBackfire, car.backfire);
      peakBov = Math.max(peakBov, car.bovPulse);
    });
    expect(peakBackfire).toBeGreaterThan(0.5);
    expect(peakBov).toBeGreaterThan(0.3);

    // Decay cleanly
    run(car, 1.5, () => ({ throttle: 0 }));
    expect(car.backfire).toBeLessThan(0.02);
    expect(car.bovPulse).toBeLessThan(0.02);

    // Hard braking from speed heats brake discs, then cooling lowers them
    run(car, 4.0, () => ({ throttle: 1 }));
    run(car, 1.8, () => ({ brake: 1 }));
    expect(car.brakeHeat[0]).toBeGreaterThan(0.35);
    expect(car.brakeHeat[1]).toBeGreaterThan(0.35);
    expect(car.brakeHeat[2]).toBeGreaterThan(0.2);
    const hotFront = car.brakeHeat[0];
    run(car, 3.0, () => ({ throttle: 0, brake: 0 }));
    expect(car.brakeHeat[0]).toBeLessThan(hotFront);

    // Reset clears telemetry cleanly
    car.reset();
    expect(car.nitro).toBe(1);
    expect(car.boosting).toBe(false);
    expect(car.backfire).toBe(0);
    expect(car.bovPulse).toBe(0);
    expect(car.driftAngle).toBe(0);
    expect(car.driftIntensity).toBe(0);
    expect(car.airborneTime).toBe(0);
    expect(car.lastLandingImpact).toBe(0);
    expect(Array.from(car.brakeHeat)).toEqual([0, 0, 0, 0]);
  });

  it('tracks drift telemetry and differentiates sport, drift, and pro drive modes', () => {
    const testMode = (mode: 'sport' | 'drift' | 'pro') => {
      const car = new Vehicle(ALPINE_A110, FLAT);
      run(car, 3.0, () => ({ throttle: 1 })); // ~70 km/h
      car.driveMode = mode;
      let peakDeg = 0;
      let peakIntensity = 0;
      run(
        car,
        2.5,
        (t) => ({ throttle: 1, steer: t < 0.7 ? 0.5 : -0.1, handbrake: t < 0.25 ? 1 : 0 }),
        () => {
          peakDeg = Math.max(peakDeg, (Math.abs(car.driftAngle) * 180) / Math.PI);
          peakIntensity = Math.max(peakIntensity, car.driftIntensity);
        },
      );
      return { car, peakDeg, peakIntensity };
    };

    const sport = testMode('sport');
    const drift = testMode('drift');
    const pro = testMode('pro');
    console.log({
      sportDeg: +sport.peakDeg.toFixed(1),
      driftDeg: +drift.peakDeg.toFixed(1),
      proDeg: +pro.peakDeg.toFixed(1),
      driftInt: +drift.peakIntensity.toFixed(2),
      proInt: +pro.peakIntensity.toFixed(2),
    });

    expect(sport.car.tcEnabled).toBe(true);
    expect(drift.car.tcEnabled).toBe(true);
    expect(pro.car.tcEnabled).toBe(false);
    expect(pro.car.absEnabled).toBe(false);
    // Drift mode allows meaningfully wider slides than sport mode!
    expect(drift.peakDeg).toBeGreaterThan(sport.peakDeg + 4);
    expect(drift.peakIntensity).toBeGreaterThan(0.35);
    expect(pro.peakIntensity).toBeGreaterThan(0.35);
  });
});

describe('Driver controls, WASD/Arrows/Shift, crisp steering & setCar', () => {
  function setupDriver(car: Vehicle) {
    const listeners = new Map<string, ((e: unknown) => void)[]>();
    const origAdd = globalThis.addEventListener;
    globalThis.addEventListener = ((type: string, fn: (e: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    }) as typeof addEventListener;

    const touch = {
      state: { gas: 0, brake: 0, handbrake: 0, steer: 0, analog: false, boost: 0 },
      onShift: () => {},
    } as unknown as Touch;
    const seenKeys: string[] = [];
    const driver = new Driver(car, touch, (code) => seenKeys.push(code));
    globalThis.addEventListener = origAdd;

    const fire = (type: string, code: string) => {
      const evt = { code, metaKey: false, ctrlKey: false, altKey: false, repeat: false, target: null, preventDefault() {} };
      for (const fn of listeners.get(type) ?? []) fn(evt);
    };
    return { driver, fire, touch, seenKeys };
  }

  it('supports both WASD and Arrow keys, Shift nitro, non-clashing manual shifts, crisp steering & setCar', () => {
    const alpine = new Vehicle(ALPINE_A110, FLAT);
    const { driver, fire } = setupDriver(alpine);

    // KeyW + ShiftLeft drives throttle & nitro
    fire('keydown', 'KeyW');
    fire('keydown', 'ShiftLeft');
    for (let i = 0; i < 12; i++) driver.update(1 / 60);
    expect(driver.controls.throttle).toBeGreaterThan(0.9);
    expect(driver.controls.nitro).toBeGreaterThan(0.9);
    fire('keyup', 'KeyW');
    fire('keyup', 'ShiftLeft');
    for (let i = 0; i < 12; i++) driver.update(1 / 60);
    expect(driver.controls.throttle).toBeLessThan(0.05);
    expect(driver.controls.nitro).toBeLessThan(0.05);

    // KeyE / KeyQ do NOT shift while automatic === true (prevents AZERTY ZQSD clash!), Brackets work anytime
    expect(alpine.drivetrain.targetGear).toBe(1);
    fire('keydown', 'KeyE');
    fire('keyup', 'KeyE');
    expect(alpine.drivetrain.targetGear).toBe(1);
    fire('keydown', 'BracketRight');
    fire('keyup', 'BracketRight');
    expect(alpine.drivetrain.targetGear).toBe(2);

    // In manual mode, KeyE / KeyQ shift cleanly
    driver.automatic = false;
    fire('keydown', 'KeyQ');
    fire('keyup', 'KeyQ');
    // Step past shift timer
    for (let i = 0; i < 150; i++) alpine.step(idle, DT);
    fire('keydown', 'KeyQ');
    fire('keyup', 'KeyQ');
    expect(alpine.drivetrain.targetGear).toBe(1);
    driver.automatic = true;

    // Crisp keyboard steering turn-in & fast center return at 100 km/h
    const urus = new Vehicle(URUS_2077, FLAT);
    driver.setCar(urus);
    urus.velocity.z = 28; // ~100 km/h
    fire('keydown', 'KeyA');
    for (let i = 0; i < 15; i++) driver.update(1 / 60); // 0.25 s
    const turned = driver.controls.steer;
    expect(turned).toBeGreaterThan(0.32); // snappy turn-in (was sluggish before!)
    fire('keyup', 'KeyA');
    for (let i = 0; i < 12; i++) driver.update(1 / 60); // 0.20 s
    expect(Math.abs(driver.controls.steer)).toBeLessThan(0.08); // rapid center-return!

    // ArrowRight steers right
    fire('keydown', 'ArrowRight');
    for (let i = 0; i < 10; i++) driver.update(1 / 60);
    expect(driver.controls.steer).toBeLessThan(-0.2);
    fire('keyup', 'ArrowRight');
  });
});
