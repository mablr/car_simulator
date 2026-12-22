import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { PANELS } from '../src/physics/parts';
import { Vehicle, type Controls } from '../src/physics/vehicle';

const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
const wall = (x = 0, half = 4) => new Obstacle({ kind: 'box', half: new Vector3(half, 0.75, 0.4) }, new Vector3(x, 0.75, 10));
const pole = () => new Obstacle({ kind: 'cylinder', radius: 0.18, half: 2 }, new Vector3(0, 2, 10));

function coast(car: Vehicle, kmh: number) {
  car.velocity.set(0, 0, kmh / 3.6);
  for (let i = 0; i < 4; i++) (car as any).wheelSpeeds[i] = kmh / 3.6 / 0.33;
  car.drivetrain.gear = car.drivetrain.targetGear = 0;
}
function crash(kmh: number, obstacle: Obstacle, setup?: (car: Vehicle) => unknown) {
  const car = new Vehicle(ALPINE_A110, FLAT, new ObstacleSet([obstacle]));
  coast(car, kmh);
  setup?.(car);
  let rebound = 0;
  let maxSpeed = 0;
  for (let i = 0; i < 3000; i++) {
    car.step(idle, 0.001);
    rebound = Math.min(rebound, car.velocity.z);
    maxSpeed = Math.max(maxSpeed, car.speed);
  }
  const result = {
    kmh, crush: car.bodywork.maxCrush(), peakG: car.crash.peakG, rebound, maxSpeed, yaw: 2 * Math.asin(car.orientation.y),
    engine: car.damage.engine, leak: car.damage.leak, toe: car.damage.wheels.map((w) => +w.toe.toFixed(3)),
    flat: car.damage.wheels.map((w) => w.punctured),
  };
  console.log(JSON.stringify(result));
  return { car, ...result };
}

describe('crashes', () => {
  it('56 km/h into a rigid wall looks like a crash test', () => {
    const r = crash(56, wall());
    expect(r.crush).toBeGreaterThan(0.4);
    expect(r.crush).toBeLessThan(0.75);
    expect(r.peakG).toBeGreaterThan(20);
    expect(r.peakG).toBeLessThan(55);
    expect(r.rebound).toBeGreaterThan(-3.5);
    expect(r.maxSpeed).toBeLessThan(56 / 3.6 + 0.1);
    expect(r.leak).toBeGreaterThan(0.5);
  });

  it('damage grows with speed, and a parking bump is only cosmetic', () => {
    const bump = crash(8, wall(), (car) => (car.position.z = 6.5));
    const town = crash(30, wall());
    const fast = crash(100, wall());
    expect(bump.peakG).toBeGreaterThan(1);
    expect(bump.crush).toBeLessThan(0.1);
    expect(bump.leak).toBe(0);
    expect(bump.toe.every((t) => t === 0 || Math.abs(t) < 0.005)).toBe(true);
    expect(town.crush).toBeGreaterThan(bump.crush);
    expect(town.engine).toBe(1);
    expect(fast.crush).toBeGreaterThan(town.crush);
    expect(fast.crush).toBeLessThan(1.3);
    expect(fast.leak).toBe(1);
    expect(fast.engine).toBe(1); // it sits behind the seats
    expect(fast.maxSpeed).toBeLessThan(28);
  });

  it('a hard hit from behind reaches the mid-mounted engine, and spares the radiator', () => {
    const r = crash(90, wall(), (car) => {
      car.reset(0, 6, Math.PI);
      car.velocity.set(0, 0, 25);
    });
    expect(r.engine).toBeLessThan(0.5);
    expect(r.leak).toBe(0);
  });

  it('a pole cuts deeper than a wall', () => {
    expect(crash(45, pole()).crush).toBeGreaterThan(crash(45, wall()).crush);
  });

  it('stops at a pole instead of letting it through, wherever and however fast it hits', () => {
    for (const kmh of [30, 45, 60, 90, 130, 200, 270]) {
      for (const x of [-0.7, -0.45, -0.2, 0, 0.001, 0.03, 0.1, 0.3, 0.6]) {
        const p = new Obstacle({ kind: 'cylinder', radius: 0.18, half: 2 }, new Vector3(x, 2, 10));
        const car = new Vehicle(ALPINE_A110, FLAT, new ObstacleSet([p]));
        coast(car, kmh);
        let deepest = 9; // how close to the middle of the car the pole gets, along its length
        for (let i = 0; i < 3000; i++) {
          car.step(idle, 0.001);
          const local = p.position.clone().sub(car.position).applyQuaternion(car.orientation.clone().invert());
          if (Math.abs(local.x) < 0.42 && Math.abs(local.z) < 1.9) deepest = Math.min(deepest, local.z);
        }
        const ok = deepest > (kmh <= 60 ? 0.9 : 0.4);
        expect({ kmh, x, deepest, ok }).toEqual({ kmh, x, deepest, ok: true });
        // Faster off-centre hits may rightly spin the car around the pole and past it
        if (Math.abs(x) < 0.25 && kmh <= 90) expect(car.position.z).toBeLessThan(10);
        expect(car.speed).toBeLessThan(kmh / 3.6);
      }
    }
  });

  it('scrapes along an angled barrier and carries on', () => {
    const rail = new Obstacle({ kind: 'box', half: new Vector3(0.3, 0.5, 13) }, new Vector3(0.6, 0.5, 20), { heading: 0.2 });
    const r = crash(60, rail);
    expect(r.peakG).toBeGreaterThan(1.5);
    expect(r.crush).toBeGreaterThan(0.02);
    expect(r.crush).toBeLessThan(0.4);
    expect(r.car.speed * 3.6).toBeGreaterThan(20);
    expect(r.engine).toBe(1);
  });

  it('loose objects push each other instead of overlapping', () => {
    const make = (z: number) => new Obstacle({ kind: 'box', half: new Vector3(0.45, 0.45, 0.45) }, new Vector3(0, 0.45, z), { mass: 70 });
    const [a, b] = [make(10), make(11.2)];
    const car = new Vehicle(ALPINE_A110, FLAT, new ObstacleSet([a, b]));
    coast(car, 30);
    for (let i = 0; i < 6000; i++) car.step({ ...idle, brake: i > 1200 ? 1 : 0 }, 0.001);
    expect(b.position.z).toBeGreaterThan(12);
    expect(a.position.distanceTo(b.position)).toBeGreaterThan(0.8);
    expect(a.awake || b.awake).toBe(false);
  });

  it('an offset hit spins the car and damages one side more', () => {
    const r = crash(50, wall(1.6, 1.4)); // overlaps the left half
    expect(Math.abs(r.yaw)).toBeGreaterThan(0.2);
    expect(Math.abs(r.toe[0])).toBeGreaterThan(Math.abs(r.toe[1]));
  });

  it('a side impact crushes the flank', () => {
    const r = crash(35, pole(), (car) => {
      car.reset(0, 8, Math.PI / 2);
      car.velocity.set(0, 0, 35 / 3.6);
    });
    expect(r.crush).toBeGreaterThan(0.12);
    expect(r.crush).toBeLessThan(0.65);
    expect(r.engine).toBe(1);
  });

  it('knocks light objects away and keeps going', () => {
    const barrel = new Obstacle({ kind: 'box', half: new Vector3(0.29, 0.44, 0.29) }, new Vector3(0.1, 0.44, 10), { mass: 25 });
    const r = crash(60, barrel);
    expect(barrel.position.z).toBeGreaterThan(20);
    expect(barrel.position.y).toBeGreaterThan(0.1);
    expect(barrel.velocity.length()).toBeLessThan(30);
    expect(r.car.position.z).toBeGreaterThan(30);
    expect(r.crush).toBeLessThan(0.1);
  });

  it('snaps breakable posts', () => {
    const post = new Obstacle({ kind: 'cylinder', radius: 0.12, half: 1 }, new Vector3(0, 1, 10), { breakForce: 6000 });
    const r = crash(50, post);
    expect(post.broken).not.toBeNull();
    expect(r.car.position.z).toBeGreaterThan(20);
  });

  it('lands on its roof and crushes it, without blowing up', () => {
    const car = new Vehicle(ALPINE_A110, FLAT);
    car.position.y = 2.5;
    car.orientation.set(0, 0, 1, 0);
    for (let i = 0; i < 5000; i++) car.step(idle, 0.001);
    expect(car.speed).toBeLessThan(0.1);
    expect(car.position.y).toBeGreaterThan(0.4);
    expect(car.bodywork.maxCrush()).toBeGreaterThan(0.02);
    expect(car.bodywork.maxCrush()).toBeLessThan(0.5);
  });
});

describe('repair', () => {
  it('restores everything, even wedged against the wall, and drives normally again', () => {
    const { car } = crash(100, wall());
    car.repair();
    for (let i = 0; i < 500; i++) car.step({ ...idle, brake: 1 }, 0.001);
    expect(car.bodywork.maxCrush()).toBe(0);
    expect(car.damage.power).toBe(1);
    expect(car.damage.wheels.every((w) => !w.punctured && w.toe === 0 && w.rub === 0)).toBe(true);
    car.reset(0, 20);
    for (let i = 0; i < 6500; i++) {
      if (car.drivetrain.engine.rpm > ALPINE_A110.engine.redlineRpm) car.drivetrain.shiftTo(car.drivetrain.gear + 1);
      car.step({ ...idle, throttle: 1 }, 0.001);
    }
    expect(car.speed * 3.6).toBeGreaterThan(95);
  });
});

describe('parts tearing off', () => {
  const names = (car: Vehicle) => car.parts.loose.map((p) => (p.kind === 'wheel' ? `wheel ${p.index}` : PANELS[p.index].name));

  it('takes harder hits to lose bigger parts', () => {
    expect(names(crash(30, wall()).car)).toEqual([]);
    expect(names(crash(56, wall()).car)).toEqual(['front bumper']);
    const fast = names(crash(100, wall()).car);
    expect(fast).toContain('bonnet');
    expect(fast.some((n) => n.startsWith('wheel'))).toBe(false);
    const wreck = names(crash(150, wall()).car);
    expect(wreck).toEqual(expect.arrayContaining(['wheel 0', 'wheel 1', 'left wing']));
    expect(wreck).not.toContain('wheel 2');
  });

  it('an offset hit tears off the wheel on that side only', () => {
    expect(crash(110, wall(1.6, 1.4)).car.damage.wheels.map((w) => w.lost)).toEqual([true, false, false, false]);
  });

  it('leaves the car on its brake discs, and every part ends up asleep on the road', () => {
    const { car } = crash(180, wall());
    for (let i = 0; i < 40000 && car.parts.loose.some((p) => p.body.awake); i++) car.step(idle, 0.001);
    for (const { body } of car.parts.loose) {
      expect(body.awake).toBe(false);
      expect(body.position.y).toBeGreaterThan(0);
      expect(body.position.y).toBeLessThan(0.5);
      expect(body.position.distanceTo(car.position)).toBeLessThan(150);
    }
    expect(car.speed).toBeLessThan(0.1);
    expect(car.position.y).toBeGreaterThan(0.2);
    expect(car.position.y).toBeLessThan(0.45);
  });

  it('a wall lifts the tail, more so at speed, without somersaults', () => {
    const lift = (kmh: number) => {
      const car = new Vehicle(ALPINE_A110, FLAT, new ObstacleSet([wall()]));
      coast(car, kmh);
      let top = 0;
      let lean = 1;
      for (let i = 0; i < 3000; i++) {
        car.step(idle, 0.001);
        top = Math.max(top, car.hubPosition(car.wheels[2]).applyQuaternion(car.orientation).add(car.position).y - 0.323);
        lean = Math.min(lean, new Vector3(0, 1, 0).applyQuaternion(car.orientation).y);
      }
      expect(lean).toBeGreaterThan(0.7);
      return top;
    };
    const [town, road, motorway] = [30, 100, 180].map(lift);
    expect(town).toBeLessThan(0.05);
    expect(road).toBeGreaterThan(0.05);
    expect(motorway).toBeGreaterThan(road);
    expect(motorway).toBeLessThan(0.7);
  });

  it('repair puts everything back, standing on the road', () => {
    const { car } = crash(180, wall());
    car.repair();
    expect(car.parts.loose).toEqual([]);
    expect(car.damage.wheels.some((w) => w.lost)).toBe(false);
    let top = 0;
    for (let i = 0; i < 2000; i++) {
      car.step({ ...idle, brake: 1 }, 0.001);
      top = Math.max(top, car.position.y);
    }
    expect(top).toBeLessThan(0.6);
    expect(car.wheels.every((w) => w.onGround)).toBe(true);
    expect(car.speed).toBeLessThan(0.1);
  });
});
