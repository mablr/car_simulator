import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Driver } from '../src/input';
import { ALPINE_A110, CYBERCAB_2077, URUS_2077 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { CameraRig, VIEWS, type View } from '../src/render/cameras';
import type { Touch } from '../src/ui/touch';

const DT = 1 / 60;
const setup = (heading = 0, obstacles: Obstacle[] = [], spec = ALPINE_A110) => {
  const car = new Vehicle(spec, FLAT, new ObstacleSet(obstacles));
  car.reset(0, 0, heading);
  const rig = new CameraRig({ addEventListener: () => {}, setPointerCapture: () => {} });
  rig.snap(car);
  const run = (seconds: number, driverEyeLocal?: readonly [number, number, number]) => {
    for (let t = 0; t < seconds; t += DT) rig.update(car, DT, driverEyeLocal);
  };
  /** Degrees between the camera and the spot directly behind the car */
  const offset = () => {
    const back = new Vector3(0, 0, -1).applyQuaternion(car.orientation);
    const c = rig.camera.position.clone().sub(car.position).setY(0);
    return (c.angleTo(back.setY(0)) * 180) / Math.PI;
  };
  return { car, rig, run, offset };
};

describe('chase camera', () => {
  it('sits behind the car whichever way it faces', () => {
    for (const heading of [0, 1.5, 3.1, -2.4]) {
      const { run, offset } = setup(heading);
      run(0.5);
      expect(offset()).toBeLessThan(0.5);
    }
  });

  it('swings smoothly behind after a turn', () => {
    const { car, run, offset } = setup();
    car.reset(0, 0, Math.PI / 2);
    run(DT);
    expect(offset()).toBeGreaterThan(80); // no jump
    run(1);
    expect(offset()).toBeLessThan(2);
  });

  it('keeps a dragged view while parked, and returns once driving', () => {
    const { car, rig, run, offset } = setup();
    rig.hold(true);
    rig.drag(200, 0);
    rig.hold(false);
    run(5);
    expect(offset()).toBeGreaterThan(60);
    expect(rig.away).toBe(true);
    car.velocity.set(0, 0, 10);
    run(1);
    expect(offset()).toBeGreaterThan(60); // a moment to look around
    run(3);
    expect(offset()).toBeLessThan(1);
    expect(rig.away).toBe(false);
  });

  it('never swings back while the mouse button is held', () => {
    const { car, rig, run, offset } = setup();
    car.velocity.set(0, 0, 10);
    rig.hold(true);
    rig.drag(-200, 0);
    run(5);
    expect(offset()).toBeGreaterThan(60);
    rig.recentre();
    run(2);
    expect(offset()).toBeLessThan(1);
  });

  it('stays in front of a wall behind the car', () => {
    const wall = new Obstacle({ kind: 'box', half: new Vector3(10, 5, 0.5) }, new Vector3(0, 5, -4));
    const { rig, run } = setup(0, [wall]);
    run(1);
    expect(rig.camera.position.z).toBeGreaterThan(-3.5);
  });
});

describe('camera loop, 1st/3rd toggle & cockpit driver-head camera', () => {
  it('cycles VIEWS cleanly in exact order chase -> cockpit -> hood -> wheel -> chase', () => {
    expect(Object.keys(VIEWS)).toEqual(['chase', 'cockpit', 'hood', 'wheel']);
    expect(VIEWS).toEqual({ chase: 'Behind', cockpit: 'Cockpit', hood: 'Bonnet', wheel: 'Front wheel' });

    const { rig } = setup();
    const seen: View[] = [];
    rig.onViewChange = (v) => seen.push(v);

    expect(rig.view).toBe('chase');
    expect(rig.next()).toBe('cockpit');
    expect(rig.next()).toBe('hood');
    expect(rig.next()).toBe('wheel');
    expect(rig.next()).toBe('chase');
    expect(seen).toEqual(['cockpit', 'hood', 'wheel', 'chase']);
  });

  it('toggleFirstPerson flips chase <-> cockpit and jumps from hood/wheel directly to cockpit', () => {
    const { rig } = setup();
    expect(rig.view).toBe('chase');
    expect(rig.toggleFirstPerson()).toBe('cockpit');
    expect(rig.toggleFirstPerson()).toBe('chase');

    rig.show('hood');
    expect(rig.toggleFirstPerson()).toBe('cockpit');
    expect(rig.toggleFirstPerson()).toBe('chase');

    rig.show('wheel');
    expect(rig.toggleFirstPerson()).toBe('cockpit');
  });

  it('adjusts camera.near dynamically (0.055 in cockpit, 0.15 outside) without redundant rebuilds', () => {
    const { car, rig } = setup();
    expect(rig.camera.near).toBeCloseTo(0.15, 4);

    rig.show('cockpit');
    rig.update(car, 0);
    expect(rig.camera.near).toBeCloseTo(0.055, 4);

    // Once settled, steady updates do NOT rebuild projection matrix
    let projCalls = 0;
    const origUpdateProj = rig.camera.updateProjectionMatrix.bind(rig.camera);
    rig.camera.updateProjectionMatrix = () => {
      projCalls++;
      origUpdateProj();
    };
    for (let i = 0; i < 30; i++) rig.update(car, DT);
    expect(projCalls).toBe(0);

    rig.toggleFirstPerson();
    expect(rig.view).toBe('chase');
    expect(rig.camera.near).toBeCloseTo(0.15, 4);
    expect(projCalls).toBe(1);
  });

  it('frames cockpit at explicit driverEyeLocal and falls back cleanly for Alpine and Urus', () => {
    const alpine = setup(0, [], ALPINE_A110);
    alpine.rig.show('cockpit');
    alpine.rig.update(alpine.car, 0, [0.35, 0.64, -0.10]);
    expect(alpine.rig.camera.position.x).toBeCloseTo(alpine.car.position.x + 0.35, 3);
    expect(alpine.rig.camera.position.y).toBeCloseTo(alpine.car.position.y + 0.64, 3);
    expect(alpine.rig.camera.position.z).toBeCloseTo(alpine.car.position.z - 0.10, 3);

    // Camera looks forward along car +Z (with slight downward driver sightline)
    const lookDir = new Vector3(0, 0, -1).applyQuaternion(alpine.rig.camera.quaternion);
    expect(lookDir.z).toBeGreaterThan(0.98);
    expect(lookDir.y).toBeLessThan(0);
    expect(lookDir.y).toBeGreaterThan(-0.15);

    // Fallback when driverEyeLocal is omitted (Alpine coupe vs Cybercab vs Urus SUV)
    alpine.rig.update(alpine.car, 0);
    expect(alpine.rig.camera.position.x).toBeGreaterThan(0.25); // left-hand drive (+X)
    const cyber = setup(0, [], CYBERCAB_2077);
    cyber.rig.show('cockpit');
    cyber.rig.update(cyber.car, 0);
    expect(cyber.rig.camera.position.x).toBeCloseTo(0.34, 2);
    expect(cyber.rig.camera.position.y).toBeGreaterThan(alpine.rig.camera.position.y);
    const urus = setup(0, [], URUS_2077);
    urus.rig.show('cockpit');
    urus.rig.update(urus.car, 0);
    expect(urus.rig.camera.position.y).toBeGreaterThan(cyber.rig.camera.position.y + 0.15);
    expect(urus.rig.camera.position.y).toBeGreaterThan(alpine.rig.camera.position.y + 0.25);
  });

  it('scales cockpit FOV from 64 deg idle -> 72 deg high speed -> 77 deg Nitro Boost', () => {
    const { car, rig, run } = setup();
    rig.show('cockpit');
    rig.update(car, 0);
    expect(rig.camera.fov).toBeCloseTo(64, 1);

    car.velocity.set(0, 0, 68); // ~245 km/h
    run(1.5);
    expect(rig.camera.fov).toBeCloseTo(72, 0.6);

    car.boosting = true;
    run(1.5);
    expect(rig.camera.fov).toBeCloseTo(77, 0.6);
  });

  it('applies bounded lateral G lean, longitudinal surge/nod, and look-into-corner glance', () => {
    const eye: readonly [number, number, number] = [0.35, 0.64, -0.08];
    const { car, rig, run } = setup();
    rig.show('cockpit');

    // Left cornering (car accelerates +X) leans driver head outward (-X) and clamps inside cabin
    car.acceleration.set(25, 0, 0);
    run(1.0, eye);
    const dxLeftTurn = rig.camera.position.x - (car.position.x + eye[0]);
    expect(dxLeftTurn).toBeLessThan(-0.02);
    expect(dxLeftTurn).toBeGreaterThanOrEqual(-0.06);

    // Extreme right cornering (car accelerates -X) leans toward +X but stays tightly clamped away from A-pillar
    car.acceleration.set(-30, 0, 0);
    run(1.0, eye);
    const dxRightTurn = rig.camera.position.x - (car.position.x + eye[0]);
    expect(dxRightTurn).toBeGreaterThan(0.015);
    expect(dxRightTurn).toBeLessThanOrEqual(0.042);

    // Hard acceleration pushes head back (-Z); hard braking leans forward (+Z)
    car.acceleration.set(0, 0, 14);
    run(1.0, eye);
    expect(rig.camera.position.z - (car.position.z + eye[2])).toBeLessThan(-0.015);

    car.acceleration.set(0, 0, -16);
    run(1.0, eye);
    expect(rig.camera.position.z - (car.position.z + eye[2])).toBeGreaterThan(0.015);

    // Look-into-corner glance when steering left while moving forward
    car.acceleration.set(0, 0, 0);
    car.velocity.set(0, 0, 22);
    car.wheels[0].steerAngle = car.spec.steering.maxAngle * 0.8;
    car.wheels[1].steerAngle = car.spec.steering.maxAngle * 0.8;
    run(1.0, eye);
    const glanceDir = new Vector3(0, 0, -1).applyQuaternion(rig.camera.quaternion);
    expect(glanceDir.x).toBeGreaterThan(0.07); // glances left (+X) into the corner (~6-10 deg)
    expect(glanceDir.x).toBeLessThan(0.2);
  });

  it('supports clamped cockpit free-look (+/-110 deg yaw, +/-35 deg pitch) and smooth auto-recenter', () => {
    const { car, rig, run } = setup();
    rig.show('cockpit');
    rig.hold(true);
    rig.drag(-1000, 1000); // extreme drag left + down
    const maxYawRad = (110 * Math.PI) / 180;
    const maxPitchRad = (35 * Math.PI) / 180;
    expect(rig.look.yaw).toBeCloseTo(maxYawRad, 4);
    expect(rig.look.pitch).toBeCloseTo(maxPitchRad, 4);
    expect(rig.away).toBe(true);

    rig.drag(2000, -2000); // extreme drag right + up
    expect(rig.look.yaw).toBeCloseTo(-maxYawRad, 4);
    expect(rig.look.pitch).toBeCloseTo(-maxPitchRad, 4);

    // Releasing while driving smoothly auto-recenters
    rig.hold(false);
    car.velocity.set(0, 0, 12);
    run(3.5);
    expect(rig.away).toBe(false);
    expect(Math.abs(rig.look.yaw)).toBeLessThan(0.01);
    expect(Math.abs(rig.look.pitch)).toBeLessThan(0.01);
  });
});

describe('Driver Space button-focus trap guard & form input safety', () => {
  it('engages handbrake and blurs focused HUD buttons on Space without breaking form inputs', () => {
    const listeners = new Map<string, ((e: unknown) => void)[]>();
    const origAdd = globalThis.addEventListener;
    const origHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
    const origHtmlInput = (globalThis as Record<string, unknown>).HTMLInputElement;

    class FakeElement {
      tagName: string;
      isContentEditable = false;
      blurred = false;
      constructor(tagName: string) { this.tagName = tagName; }
      blur() { this.blurred = true; }
    }
    class FakeInput extends FakeElement {
      constructor() { super('INPUT'); }
    }

    (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
    (globalThis as Record<string, unknown>).HTMLInputElement = FakeInput;
    globalThis.addEventListener = ((type: string, fn: (e: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    }) as typeof addEventListener;

    try {
      const car = new Vehicle(ALPINE_A110, FLAT);
      const touch = {
        state: { gas: 0, brake: 0, handbrake: 0, steer: 0, analog: false, boost: 0 },
        onShift: () => {},
      } as unknown as Touch;
      const seenKeys: string[] = [];
      const driver = new Driver(car, touch, (code) => seenKeys.push(code));

      const fire = (type: string, code: string, target: unknown) => {
        let prevented = false;
        const evt = {
          code,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          repeat: false,
          target,
          preventDefault() { prevented = true; },
        };
        for (const fn of listeners.get(type) ?? []) fn(evt);
        return prevented;
      };

      // 1. Focused HUD <button> + Space -> prevents button re-click, blurs button, engages handbrake!
      const hudBtn = new FakeElement('BUTTON');
      const preventedBtn = fire('keydown', 'Space', hudBtn);
      expect(preventedBtn).toBe(true);
      expect(hudBtn.blurred).toBe(true);
      for (let i = 0; i < 12; i++) driver.update(DT);
      expect(driver.controls.handbrake).toBeGreaterThan(0.9);
      fire('keyup', 'Space', hudBtn);
      for (let i = 0; i < 12; i++) driver.update(DT);
      expect(driver.controls.handbrake).toBeLessThan(0.05);

      // 2. Focused <input> (#ai-place) + Space/KeyW -> ignored by game controls so user can type freely!
      const inputEl = new FakeInput();
      const preventedInput = fire('keydown', 'Space', inputEl);
      expect(preventedInput).toBe(false);
      expect(inputEl.blurred).toBe(false);
      fire('keydown', 'KeyW', inputEl);
      for (let i = 0; i < 12; i++) driver.update(DT);
      expect(driver.controls.handbrake).toBeLessThan(0.05);
      expect(driver.controls.throttle).toBeLessThan(0.05);

      // 3. Focused <input> + Escape -> still delivered to close overlay cleanly!
      fire('keydown', 'Escape', inputEl);
      expect(seenKeys).toContain('Escape');
    } finally {
      globalThis.addEventListener = origAdd;
      if (origHtmlEl === undefined) delete (globalThis as Record<string, unknown>).HTMLElement;
      else (globalThis as Record<string, unknown>).HTMLElement = origHtmlEl;
      if (origHtmlInput === undefined) delete (globalThis as Record<string, unknown>).HTMLInputElement;
      else (globalThis as Record<string, unknown>).HTMLInputElement = origHtmlInput;
    }
  });
});
