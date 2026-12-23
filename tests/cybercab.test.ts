import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Driver } from '../src/input';
import { AutoShifter } from '../src/physics/automatic';
import { ALPINE_A110, CAR_CATALOG, CYBERCAB_2077, DEFAULT_FLIGHT_SPEC, getCarEntry, URUS_2077 } from '../src/physics/carSpec';
import { FLAT, type Ground, type GroundSample } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { G, RPM } from '../src/physics/util';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import { CameraRig } from '../src/render/cameras';
import type { Touch } from '../src/ui/touch';

const DT = 0.001;
const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0, ascend: 0, descend: 0 };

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

describe('CAR_CATALOG and CYBERCAB_2077 spec', () => {
  it('registers cybercab in CAR_CATALOG with electric audio profile and VTOL flight spec', () => {
    expect(CAR_CATALOG.map((c) => c.id)).toEqual(['alpine', 'urus', 'cybercab']);
    const entry = getCarEntry('cybercab');
    expect(entry.spec).toBe(CYBERCAB_2077);
    expect(entry.audioProfile).toBe('electric');
    expect(entry.drivetrain).toBe('AWD');

    expect(CYBERCAB_2077.mass).toBe(1580);
    expect(CYBERCAB_2077.cgHeight).toBeCloseTo(0.48, 3);
    expect(CYBERCAB_2077.aero.dragArea).toBeCloseTo(0.44, 3);
    expect(CYBERCAB_2077.front.z - CYBERCAB_2077.rear.z).toBeCloseTo(2.76, 2);
    expect(CYBERCAB_2077.front.halfTrack).toBeCloseTo(0.8, 2);
    expect(CYBERCAB_2077.drivetrain.drive).toBe('awd');
    expect(CYBERCAB_2077.drivetrain.frontSplit).toBeCloseTo(0.44, 2);
    expect(CYBERCAB_2077.drivetrain.gears).toEqual([2.6, 1.45]);
    expect(CYBERCAB_2077.drivetrain.finalDrive).toBeCloseTo(3.4, 2);
    expect(CYBERCAB_2077.drivetrain.dualClutch).toBe(true);
    expect(CYBERCAB_2077.topSpeed).toBe(81);

    expect(CYBERCAB_2077.flight).toEqual({
      drainRate: 0.072,
      rechargeRate: 0.4,
      maxSpeed: 96,
      climbSpeed: 24,
      foldingWheels: true,
    });
    expect(DEFAULT_FLIGHT_SPEC).toEqual({
      drainRate: 0.105,
      rechargeRate: 0.32,
      maxSpeed: 84,
      climbSpeed: 19,
      foldingWheels: false,
    });
  });

  it('delivers flat 750 Nm electric torque 0-5200 RPM tapering smoothly to 11000 RPM and matches ~4.42x1.94x1.38 m shell', () => {
    const car = new Vehicle(CYBERCAB_2077, FLAT);
    const e = car.drivetrain.engine;
    expect(e.fullThrottleTorque(0)).toBeCloseTo(750, 0);
    expect(e.fullThrottleTorque(2500)).toBeCloseTo(750, 0);
    expect(e.fullThrottleTorque(5200)).toBeCloseTo(750, 0);
    expect(e.fullThrottleTorque(8000)).toBeLessThan(750);
    expect(e.fullThrottleTorque(8000)).toBeGreaterThan(450);
    expect(e.fullThrottleTorque(11000)).toBeGreaterThan(300);
    expect(e.fullThrottleTorque(11000)).toBeLessThan(420);

    // Check crush-shell dimensions
    car.bodywork.ensureBounds();
    const length = car.bodywork.maxZ - car.bodywork.minZ;
    const width = car.bodywork.maxX - car.bodywork.minX;
    const height = car.bodywork.maxY + CYBERCAB_2077.cgHeight;
    expect(length).toBeGreaterThan(4.25);
    expect(length).toBeLessThan(4.6);
    expect(width).toBeGreaterThan(1.85);
    expect(width).toBeLessThan(2.05);
    expect(height).toBeGreaterThan(1.3);
    expect(height).toBeLessThan(1.46);

    // Static settle at ride height with 0 creep
    run(car, 2.5, () => ({}));
    expect(car.speed).toBeLessThan(0.01);
    expect(car.position.y).toBeCloseTo(CYBERCAB_2077.cgHeight, 2);
    const totalLoad = car.wheels.reduce((s, w) => s + w.load, 0);
    expect(totalLoad / (CYBERCAB_2077.mass * G)).toBeCloseTo(1, 2);
  });

  it('launches blisteringly fast (~2.8 s 0-100 km/h AWD), hits ~292 km/h ground limit, and tracks straight', () => {
    const car = new Vehicle(CYBERCAB_2077, FLAT);
    let maxFrontFx = 0;
    let maxRearFx = 0;
    const t100 = run(
      car,
      10,
      () => ({ throttle: 1 }),
      () => {
        maxFrontFx = Math.max(maxFrontFx, car.wheels[0].tire.fx, car.wheels[1].tire.fx);
        maxRearFx = Math.max(maxRearFx, car.wheels[2].tire.fx, car.wheels[3].tire.fx);
        return car.speed * 3.6 >= 100;
      },
    );
    const driftX = Math.abs(car.position.x);
    run(car, 28, () => ({ throttle: 1 }));
    const topKmh = car.speed * 3.6;

    // All 4 wheels pull hard on electric AWD launch
    expect(maxFrontFx).toBeGreaterThan(2400);
    expect(maxRearFx).toBeGreaterThan(3000);
    expect(t100).toBeGreaterThan(2.2);
    expect(t100).toBeLessThan(3.3);
    expect(driftX).toBeLessThan(0.5);
    expect(car.drivetrain.gear).toBe(2);
    expect(topKmh).toBeGreaterThan(286);
    expect(topKmh).toBeLessThan(298);

    // Peak electric power check (~410 kW)
    const peakKw = (car.drivetrain.engine.fullThrottleTorque(5200) * 5200) / RPM / 1000;
    expect(peakKw).toBeGreaterThan(390);
  });
});

describe('VTOL Flight Mode physics & fast-recharging flight gauge', () => {
  it('lifts off smoothly on toggle, climbs, hovers stably, flies forward + nitro, and turns banked', () => {
    const car = new Vehicle(CYBERCAB_2077, FLAT);
    expect(car.flying).toBe(false);
    expect(car.flightEnergy).toBe(1);
    expect(car.flightBlend).toBe(0);

    // 1. Toggle flight on ground -> automatic smooth levitation to ~2.5 m & flightBlend -> 1 in ~0.35 s
    expect(car.toggleFlight()).toBe(true);
    run(car, 0.4, () => ({}));
    expect(car.flightBlend).toBeGreaterThan(0.99);
    expect(car.flightThrust).toBeGreaterThan(0.2);

    run(car, 0.8, () => ({}));
    expect(car.altitude).toBeGreaterThan(1.6);
    expect(car.altitude).toBeLessThan(3.8);
    expect(Math.abs(car.velocity.y)).toBeLessThan(1.5);

    // 2. Responsive climb to high altitude
    run(car, 2.5, () => ({ ascend: 1 }));
    expect(car.altitude).toBeGreaterThan(42);
    expect(car.velocity.y).toBeGreaterThan(18);

    // Release ascend -> smoothly settles into crisp hover
    run(car, 1.2, () => ({}));
    expect(Math.abs(car.velocity.y)).toBeLessThan(0.5);
    const hoverAlt = car.altitude;

    // 3. Forward cruise flight & Nitro afterburner (+20% max speed!)
    car.addFlightEnergy(1);
    run(car, 5.5, () => ({ throttle: 1 }));
    expect(car.speed).toBeGreaterThan(80);
    expect(car.speed).toBeLessThan(100);
    expect(Math.abs(car.altitude - hoverAlt)).toBeLessThan(3.5);

    car.addFlightEnergy(1);
    car.addNitro(1);
    run(car, 3.0, () => ({ throttle: 1, nitro: 1 }));
    expect(car.speed).toBeGreaterThan(102);

    // 4. Banked aerial turning: left steer yaws left & dips left wing (u.y < 0)
    car.addFlightEnergy(1);
    const headingBefore = Math.atan2(
      2 * (car.orientation.x * car.orientation.z + car.orientation.w * car.orientation.y),
      1 - 2 * (car.orientation.x * car.orientation.x + car.orientation.y * car.orientation.y),
    );
    let minLeftWingY = 0;
    run(
      car,
      1.0,
      () => ({ throttle: 0.7, steer: 1 }),
      () => {
        const leftWing = new Vector3(1, 0, 0).applyQuaternion(car.orientation);
        if (leftWing.y < minLeftWingY) minLeftWingY = leftWing.y;
      },
    );
    const headingAfter = Math.atan2(
      2 * (car.orientation.x * car.orientation.z + car.orientation.w * car.orientation.y),
      1 - 2 * (car.orientation.x * car.orientation.x + car.orientation.y * car.orientation.y),
    );
    const yawDelta = Math.atan2(Math.sin(headingAfter - headingBefore), Math.cos(headingAfter - headingBefore));
    expect(yawDelta).toBeGreaterThan(1.0); // turned left cleanly (~1.65 rad/s)
    expect(minLeftWingY).toBeLessThan(-0.2); // visibly banked into left turn (~24 deg)
    expect(minLeftWingY).toBeGreaterThan(-0.55); // cleanly bounded bank
  });

  it('enforces soft altitude ceiling above 240 m AGL without snapping or NaN', () => {
    const car = new Vehicle(CYBERCAB_2077, FLAT);
    car.position.y = 235 + CYBERCAB_2077.cgHeight;
    car.setFlying(true);
    run(car, 5.0, () => {
      car.addFlightEnergy(1);
      return { ascend: 1 };
    });
    expect(Number.isFinite(car.position.y)).toBe(true);
    expect(car.altitude).toBeGreaterThan(240);
    expect(car.altitude).toBeLessThan(280);
  });

  it('drains energy smoothly while hovering/climbing, regens while descending, and recharges fast on ground (~2.5 s Cybercab, ~3.1 s Alpine)', () => {
    const cyber = new Vehicle(CYBERCAB_2077, FLAT);
    cyber.setFlying(true);
    run(cyber, 2.0, () => ({}));
    // ~0.072/s * 2 s = 0.144 drained -> ~0.856 remaining
    expect(cyber.flightEnergy).toBeGreaterThan(0.8);
    expect(cyber.flightEnergy).toBeLessThan(0.89);

    // Climbing drains faster (1.3x)
    const beforeClimb = cyber.flightEnergy;
    run(cyber, 2.0, () => ({ ascend: 1 }));
    const climbDrain = beforeClimb - cyber.flightEnergy;
    expect(climbDrain).toBeGreaterThan(0.16);
    expect(climbDrain).toBeLessThan(0.22);

    // Descending / gliding gently regenerates (+0.045/s)
    const beforeGlide = cyber.flightEnergy;
    run(cyber, 1.0, () => ({ descend: 1 }));
    expect(cyber.flightEnergy).toBeGreaterThan(beforeGlide + 0.03);

    // Descend all the way to ground -> smoothly disengages flight and lands cleanly!
    run(cyber, 4.5, () => ({ descend: 1 }));
    run(cyber, 0.5, () => ({}));
    expect(cyber.flying).toBe(false);
    expect(cyber.altitude).toBeLessThan(0.15);

    // Fast ground recharge: Cybercab 0 -> 1 in ~2.5 s (0.40/s)
    cyber.flightEnergy = 0;
    run(cyber, 2.6, () => ({}));
    expect(cyber.flightEnergy).toBeCloseTo(1, 2);

    // Alpine fallback: 0 -> 1 in ~3.13 s (0.32/s)
    const alpine = new Vehicle(ALPINE_A110, FLAT);
    alpine.flightEnergy = 0;
    run(alpine, 1.5, () => ({}));
    expect(alpine.flightEnergy).toBeCloseTo(0.48, 1);
    run(alpine, 1.8, () => ({}));
    expect(alpine.flightEnergy).toBeCloseTo(1, 2);
  });

  it('auto-disengages flight on empty energy and glides upright onto all 4 wheels safely', () => {
    const car = new Vehicle(CYBERCAB_2077, FLAT);
    car.position.y = 30 + CYBERCAB_2077.cgHeight;
    car.setFlying(true);
    car.flightEnergy = 0.08;
    run(car, 2.0, () => ({ throttle: 0.4 }));
    expect(car.flying).toBe(false);
    expect(car.flightEnergy).toBeGreaterThanOrEqual(0);

    // Let it touch down safely
    run(car, 6.0, () => ({}));
    const up = new Vector3(0, 1, 0).applyQuaternion(car.orientation);
    expect(up.y).toBeGreaterThan(0.95);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    expect(car.damage.immobilised).toBe(false);
  });

  it('supports optional ground.sampleAt() for landing solidly on skyscraper rooftops', () => {
    const ROOF_Y = 40;
    const rooftopGround: Ground & {
      sampleAt: (x: number, y: number, z: number, out?: GroundSample) => GroundSample;
    } = {
      sample(x, z, out) {
        return FLAT.sample(x, z, out);
      },
      sampleAt(x, y, z, out) {
        const res = FLAT.sample(x, z, out);
        if (Math.abs(x) <= 12 && Math.abs(z) <= 12 && y >= ROOF_Y - 1.35) {
          res.height = ROOF_Y;
          res.normal.set(0, 1, 0);
          res.grip = 0.95;
          res.drag = 0.015;
          res.kind = 'asphalt';
        }
        return res;
      },
    };

    const car = new Vehicle(CYBERCAB_2077, rooftopGround);
    // At street level under building footprint, height is 0
    run(car, 0.5, () => ({}));
    expect(car.position.y).toBeCloseTo(CYBERCAB_2077.cgHeight, 2);

    // Fly above skyscraper rooftop and descend onto it
    car.position.set(0, ROOF_Y + 6, 0);
    car.setFlying(true);
    run(car, 2.5, () => ({ descend: 1 }));
    // Should auto-disengage flight and settle solidly ON the 40 m rooftop!
    run(car, 1.5, () => ({}));
    expect(car.flying).toBe(false);
    expect(car.position.y).toBeCloseTo(ROOF_Y + CYBERCAB_2077.cgHeight, 1);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    expect(car.altitude).toBeLessThan(0.2);
  });
});

describe('360° Sideflip Barrel-Roll (ground & aerial)', () => {
  it('executes a clean 360° ground barrel-roll and sticks an upright 4-wheel landing across all 3 cars', () => {
    for (const spec of [CYBERCAB_2077, ALPINE_A110, URUS_2077]) {
      const car = new Vehicle(spec, FLAT);
      // Roll forward at ~72 km/h
      car.velocity.set(0, 0, 20);
      run(car, 0.05, () => ({ throttle: 0.4 }));

      expect(car.sideflipCount).toBe(0);
      expect(car.triggerSideflip(1)).toBe(true);
      expect(car.sideflipActive).toBe(true);
      expect(car.justSideflipped).toBe(true);
      expect(car.sideflipDir).toBe(1);
      expect(car.sideflipCount).toBe(1);
      expect(car.sideflipCooldown).toBeCloseTo(1.15, 2);
      // Cooldown blocks double-trigger
      expect(car.triggerSideflip(-1)).toBe(false);

      let minUpY = 1;
      let peakY = car.position.y;
      run(
        car,
        0.76,
        () => ({}),
        () => {
          const up = new Vector3(0, 1, 0).applyQuaternion(car.orientation);
          if (up.y < minUpY) minUpY = up.y;
          if (car.position.y > peakY) peakY = car.position.y;
        },
      );

      // Passed cleanly through full 180 deg inversion and hopped > 2.8 m
      expect(minUpY).toBeLessThan(-0.92);
      expect(peakY).toBeGreaterThan(spec.cgHeight + 2.8);
      // Finished exact 360 deg upright with zero residual spin
      expect(car.sideflipActive).toBe(false);
      const upAfterRoll = new Vector3(0, 1, 0).applyQuaternion(car.orientation);
      expect(upAfterRoll.y).toBeGreaterThan(0.99);
      expect(car.velocity.z).toBeGreaterThan(15);

      // Stick the landing cleanly on all 4 wheels with zero damage!
      run(car, 1.8, () => ({}));
      const upLanded = new Vector3(0, 1, 0).applyQuaternion(car.orientation);
      expect(upLanded.y).toBeGreaterThan(0.98);
      expect(car.wheels.every((w) => w.onGround)).toBe(true);
      expect(car.bodywork.maxCrush()).toBeLessThan(0.02);
      expect(car.damage.wheels.every((w) => !w.lost && !w.punctured)).toBe(true);
      expect(car.sideflipCooldown).toBe(0);
    }
  });

  it('executes a crisp 0.56 s aerial barrel-roll in Flight Mode while preserving altitude & momentum', () => {
    const car = new Vehicle(CYBERCAB_2077, FLAT);
    car.position.set(0, 60 + CYBERCAB_2077.cgHeight, 0);
    car.velocity.set(0, 0, 45);
    car.setFlying(true);
    run(car, 0.2, () => ({ throttle: 0.6 }));
    const altBefore = car.altitude;

    expect(car.triggerSideflip(-1)).toBe(true);
    expect(car.sideflipDir).toBe(-1);

    let minUpY = 1;
    run(
      car,
      0.6,
      () => ({ throttle: 0.6 }),
      () => {
        const up = new Vector3(0, 1, 0).applyQuaternion(car.orientation);
        if (up.y < minUpY) minUpY = up.y;
      },
    );

    expect(minUpY).toBeLessThan(-0.92);
    expect(car.sideflipActive).toBe(false);
    const up = new Vector3(0, 1, 0).applyQuaternion(car.orientation);
    expect(up.y).toBeGreaterThan(0.98);
    expect(Math.abs(car.altitude - altBefore)).toBeLessThan(3.5);
    expect(car.velocity.z).toBeGreaterThan(35);
    expect(car.flying).toBe(true);
  });
});

describe('Driver flight & sideflip controls + upright aerial/sideflip camera', () => {
  it('binds KeyF flight toggle, KeyX sideflip, Space/KeyE ascend, Ctrl/KeyB descend, UI holds, and unrestricted aerial steer', () => {
    const listeners = new Map<string, ((e: unknown) => void)[]>();
    const origAdd = globalThis.addEventListener;
    globalThis.addEventListener = ((type: string, fn: (e: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    }) as typeof addEventListener;

    try {
      const car = new Vehicle(CYBERCAB_2077, FLAT);
      const touch = {
        state: { gas: 0, brake: 0, handbrake: 0, steer: 0, analog: false, boost: 0 },
        onShift: () => {},
      } as unknown as Touch;
      let flightToggledTo: boolean | null = null;
      let sideflipTriggeredDir = 0;
      const driver = new Driver(car, touch, () => {});
      driver.onFlightToggle = (on) => { flightToggledTo = on; };
      driver.onSideflip = (dir) => { sideflipTriggeredDir = dir; };

      const fire = (type: string, code: string, ctrlKey = false) => {
        const evt = {
          code,
          metaKey: false,
          ctrlKey,
          altKey: false,
          repeat: false,
          target: null,
          preventDefault() {},
        };
        for (const fn of listeners.get(type) ?? []) fn(evt);
      };

      // KeyF toggles Flight Mode
      fire('keydown', 'KeyF');
      fire('keyup', 'KeyF');
      expect(car.flying).toBe(true);
      expect(flightToggledTo).toBe(true);

      // Space climbs while flying and keeps handbrake = 0
      fire('keydown', 'Space');
      for (let i = 0; i < 15; i++) driver.update(1 / 60);
      expect(driver.controls.ascend).toBeGreaterThan(0.9);
      expect(driver.controls.handbrake).toBe(0);
      fire('keyup', 'Space');

      // ControlLeft (with ctrlKey: true!) descends cleanly while flying
      fire('keydown', 'ControlLeft', true);
      for (let i = 0; i < 15; i++) driver.update(1 / 60);
      expect(driver.controls.descend).toBeGreaterThan(0.9);
      fire('keyup', 'ControlLeft', false);
      for (let i = 0; i < 15; i++) driver.update(1 / 60);
      expect(driver.controls.descend).toBeLessThan(0.05);

      // Clickable HUD hold flags uiAscend / uiDescend work
      driver.uiAscend = true;
      for (let i = 0; i < 15; i++) driver.update(1 / 60);
      expect(driver.controls.ascend).toBeGreaterThan(0.9);
      driver.uiAscend = false;
      driver.uiDescend = true;
      for (let i = 0; i < 15; i++) driver.update(1 / 60);
      expect(driver.controls.descend).toBeGreaterThan(0.9);
      driver.uiDescend = false;

      // Aerial steering bypasses road speed-limit curve even at 90 m/s!
      car.velocity.set(0, 0, 90);
      fire('keydown', 'KeyA');
      for (let i = 0; i < 20; i++) driver.update(1 / 60);
      expect(driver.controls.steer).toBeGreaterThan(0.95);
      // KeyX triggers 360° sideflip in active steering direction (+1 left)
      fire('keydown', 'KeyX');
      fire('keyup', 'KeyX');
      expect(car.sideflipActive).toBe(true);
      expect(sideflipTriggeredDir).toBe(1);
      fire('keyup', 'KeyA');
    } finally {
      globalThis.addEventListener = origAdd;
    }
  });

  it('keeps chase camera 100% upright during a full 360° sideflip and widens pullback/FOV smoothly in flight', () => {
    const car = new Vehicle(CYBERCAB_2077, FLAT, new ObstacleSet([
      new Obstacle({ kind: 'box', half: new Vector3(12, 30, 12) }, new Vector3(25, 30, 0)),
    ]));
    const rig = new CameraRig({ addEventListener: () => {}, setPointerCapture: () => {} });
    rig.snap(car);

    // Trigger ground sideflip at speed and step camera at 60 Hz throughout full 360° barrel roll
    car.velocity.set(0, 0, 22);
    expect(car.triggerSideflip(1)).toBe(true);
    let minCamUpY = 1;
    let minCarUpY = 1;
    for (let frame = 0; frame < 60; frame++) {
      car.update({ ...idle }, 1 / 60);
      rig.update(car, 1 / 60);
      const carUp = new Vector3(0, 1, 0).applyQuaternion(car.orientation);
      const camUp = new Vector3(0, 1, 0).applyQuaternion(rig.camera.quaternion);
      if (carUp.y < minCarUpY) minCarUpY = carUp.y;
      if (camUp.y < minCamUpY) minCamUpY = camUp.y;
    }
    expect(minCarUpY).toBeLessThan(-0.9); // Car really flipped 180 deg inverted
    expect(minCamUpY).toBeGreaterThan(0.9); // Chase camera stayed 100% upright!

    // Flight pullback (+1.2 m) and high-speed / afterburner FOV (58 -> 72 -> 78 deg)
    car.reset();
    rig.snap(car);
    for (let i = 0; i < 60; i++) rig.update(car, 1 / 60);
    const groundDist = rig.camera.position.distanceTo(car.position);

    car.position.y = 80;
    car.setFlying(true);
    car.flightBlend = 1;
    car.velocity.set(0, 0, 92);
    for (let i = 0; i < 120; i++) rig.update(car, 1 / 60);
    const flightDist = rig.camera.position.distanceTo(car.position);
    expect(flightDist).toBeGreaterThan(groundDist + 1.1);
    expect(rig.camera.fov).toBeGreaterThan(70.5);
    expect(rig.camera.fov).toBeLessThan(73.5);

    car.boosting = true;
    for (let i = 0; i < 120; i++) rig.update(car, 1 / 60);
    expect(rig.camera.fov).toBeCloseTo(78, 0.8);

    // Cybercab cockpit eye fallback sits between Alpine and Urus
    rig.show('cockpit');
    car.reset();
    rig.update(car, 0);
    expect(rig.camera.position.x).toBeCloseTo(0.34, 2);
    expect(rig.camera.position.y).toBeCloseTo(1.18, 2);
  });
});
