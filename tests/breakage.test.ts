import { Tempered } from '../src/physics/tempered';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { loosened, Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Post } from '../src/physics/post';
import { Rail } from '../src/physics/rail';
import { Vehicle } from '../src/physics/vehicle';
import { Wall } from '../src/physics/wall';

const idle = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

/** Drives into what stands at the origin */
function crash(items: Obstacle[], kmh: number, seconds = 1.5) {
  const car = new Vehicle(ALPINE_A110, FLAT, new ObstacleSet(items));
  car.reset(0, -4.5, 0);
  car.velocity.set(0, 0, kmh / 3.6);
  let top = 0;
  for (let i = 0; i < seconds * 1000; i++) {
    car.step(idle, 0.001);
    top = Math.max(top, car.speed);
  }
  expect(top * 3.6).toBeLessThan(kmh + 1);
  return car;
}
const post = () => new Post(0.13, 6, new Vector3(), 40000, 95);
const wall = () => new Wall([-2, 0], [2, 0], 0.34, [0, 0], 1.4, 4500);
const box = (half: [number, number, number], heading = 0, z = 0) => new Obstacle({ kind: 'box', half: new Vector3(...half) }, new Vector3(0, half[1], z), { heading });

describe('lamp posts', () => {
  it('bend further the harder they are hit, and stop a slow car', () => {
    const [slow, fast] = [post(), post()];
    crash([slow], 20);
    const car = crash([fast], 30);
    expect(slow.angle).toBeGreaterThan(0.02);
    expect(fast.angle).toBeGreaterThan(slow.angle * 2);
    expect(fast.broken).toBeFalsy();
    expect(Math.abs(car.velocity.z)).toBeLessThan(2);
  });

  it('are torn off by a fast car, which drives on slower', () => {
    const p = post();
    const car = crash([p], 80);
    expect(p.broken).toBeTruthy();
    expect(car.velocity.z * 3.6).toBeGreaterThan(30);
    expect(car.velocity.z * 3.6).toBeLessThan(78);
    p.reset();
    expect(p.broken).toBeFalsy();
    expect(p.angle).toBe(0);
  });
});

describe('concrete walls', () => {
  const gone = (w: Wall) => w.harm.reduce((n, h) => n + (h >= 1 ? 1 : 0), 0);
  it('hold at parking speed and lose more lumps the harder the blow', () => {
    const lost = [8, 30, 100].map((kmh) => {
      const w = wall();
      crash([w], kmh);
      return gone(w);
    });
    expect(lost[0]).toBe(0);
    expect(lost[1]).toBeGreaterThan(0);
    expect(lost[2]).toBeGreaterThan(lost[1] * 2);
  });

  it('wear down under small blows', () => {
    const w = wall();
    const worn = [1, 2, 3, 4].map(() => {
      crash([w], 15);
      return Math.max(...w.harm);
    });
    expect(worn[0]).toBeGreaterThan(0.2);
    expect(worn[0]).toBeLessThan(1);
    expect(worn[1]).toBeGreaterThan(worn[0]);
    expect(worn[3]).toBe(1);
  });

  it('are whole again after a reset', () => {
    const w = wall();
    crash([w], 100);
    w.reset();
    expect(gone(w)).toBe(0);
  });
});

describe('car windows', () => {
  it('survive a nudge, shatter in a real knock and come back with a repair', () => {
    expect([...crash([box([4, 3, 0.5])], 4).damage.glass]).toEqual([0, 0, 0, 0]);
    const car = crash([box([4, 3, 0.5])], 40);
    expect(car.damage.glass[0]).toBeGreaterThan(0);
    // Head-on the side windows only go when it is far harder
    expect([...car.damage.glass.slice(2)]).toEqual([0, 0]);
    expect([...crash([box([4, 3, 0.5])], 110).damage.glass.slice(2)]).toEqual([1, 1]);
    car.repair();
    expect([...car.damage.glass]).toEqual([0, 0, 0, 0]);
    expect(car.damage.hits).toHaveLength(0);
  });

  const struck = (g: number, x: number, y: number, z: number) => {
    const { damage, spec } = new Vehicle(ALPINE_A110, FLAT);
    damage.shock(g, x, y - spec.cgHeight, z);
    return [...damage.glass].map((v) => v > 0);
  };
  it('give way on the side that was hit, not on the far one', () => {
    expect(struck(12, 0.85, 0.6, 0.1).slice(1)).toEqual([false, true, false]);
    expect(struck(12, -0.85, 0.6, 0.1).slice(2)).toEqual([false, true]);
    // Only a really hard one gets round to the other side
    expect(struck(200, 0.85, 0.6, 0.1).slice(2)).toEqual([true, true]);
    expect(struck(15, 0, 0.5, -1.9).slice(0, 2)).toEqual([false, true]);
  });

  it('a windscreen keeps every hit apart', () => {
    const { damage, spec } = new Vehicle(ALPINE_A110, FLAT);
    for (const x of [0.4, -0.4]) {
      damage.shock(6, x, 1 - spec.cgHeight, 0.8);
      for (let i = 0; i < 500; i++) damage.update(0, 0.001);
    }
    expect(damage.hits.filter((h) => !h.pane).map((h) => h.at.x)).toEqual([0.4, -0.4]);
    expect(damage.hits.every((h) => h.pane || !h.frame)).toBe(true);
  });
});

describe('tempered glass', () => {
  const ring = [0, 0, 1.2, 0, 1, 0.4, 0.2, 0.4];
  const pane = () => {
    let s = 7;
    return new Tempered(ring, 1, () => (s = (s * 16807) % 2147483647) / 2147483647);
  };
  const there = (t: Tempered) => t.cells.filter((c) => c === 1).length;

  it('cracks all over at once, hangs on for a moment, then comes down in one go but for a few teeth', () => {
    const t = pane();
    const all = there(t);
    t.shatter(0.6, 0.2, 1.1);
    expect(t.broken).toBe(true);
    expect(there(t)).toBe(all);
    let [held, falling, dropped] = [0, 0, 0];
    for (let i = 0; i < 600 && t.left; i++) {
      t.step(1 / 60, 0.2);
      if (t.fallenCount || dropped) falling += 1 / 60;
      else held += 1 / 60;
      dropped += t.fallenCount;
    }
    expect(held).toBeGreaterThan(0.1);
    expect(falling).toBeLessThan(0.9);
    expect(there(t)).toBe(all - dropped);
    expect(there(t)).toBeGreaterThan(0);
    expect(there(t)).toBeLessThan(all * 0.2);
    t.reset();
    expect(there(t)).toBe(all);
  });

  it('is gone almost at once after a hard blow', () => {
    const t = pane();
    const all = there(t);
    t.shatter(0.6, 0.2, 12);
    for (let i = 0; i < 12; i++) t.step(1 / 60, 1);
    expect(there(t)).toBeLessThan(all * 0.15);
  });

  it('leaves in flakes: neighbours together, not one clump here and one there', () => {
    const t = pane();
    t.shatter(0.6, 0.2, 2.5);
    const at = new Map<number, number>();
    for (let i = 0; i < 100; i++) {
      t.step(1 / 60, 0.5);
      for (let k = 0; k < t.fallenCount; k++) {
        const f = t.flake[t.fallen[k]];
        expect(at.get(f) ?? i).toBe(i);
        at.set(f, i);
      }
    }
    expect(at.size).toBeGreaterThan(20);
  });
});

describe('nothing goes through anything', () => {
  const deepest = (car: Vehicle, o: Obstacle) => {
    const [p, n] = [new Vector3(), new Vector3()];
    return Math.max(...car.bodywork.nodes.map((d) => o.probe(p.copy(d.rest).add(d.offset).applyQuaternion(car.orientation).add(car.position), n)));
  };
  it('a thin wall sends a very fast car back to the side it came from', () => {
    for (const heading of [Math.PI / 2, 1]) {
      const w = box([0.15, 3, 4], heading);
      const car = crash([w], 210);
      expect(car.position.z).toBeLessThan(0);
      expect(deepest(car, w)).toBeLessThan(0.05);
    }
  });

  it('furniture knocked off its feet is shoved along, not driven through', () => {
    const o = loosened(new Vector3(0, 0.425, 0), 0, new Vector3(0.95, 0.425, 0.3), 60, new Vector3(0, 0, 8));
    const car = crash([o], 40);
    expect(o.position.length()).toBeGreaterThan(1);
    expect(deepest(car, o)).toBeLessThan(0.1);
  });

  it('low rubble does not end up inside the car', () => {
    const lumps = [-0.6, -0.3, 0, 0.3, 0.6].map((x) => new Obstacle({ kind: 'box', half: new Vector3(0.12, 0.12, 0.12) }, new Vector3(x, 0.12, 0), { mass: 20 }));
    const car = crash(lumps, 40, 2);
    const at = new Vector3();
    for (const o of lumps) {
      at.copy(o.position).sub(car.position).applyQuaternion(car.orientation.clone().conjugate());
      expect(Math.abs(at.x) < 0.65 && Math.abs(at.z) < 1.8 && at.y > -0.15).toBe(false);
    }
  });
});

describe('railings', () => {
  const rail = () => new Rail(new Vector3(), Math.PI / 2, 2, 1.1, 38000, 35);
  it('fold the way they are pushed, more so in a harder blow, then come off', () => {
    const [nudge, knock, crashed] = [8, 15, 50].map((kmh) => {
      const r = rail();
      crash([r], kmh);
      return r;
    });
    expect(Math.abs(nudge.dent)).toBeGreaterThan(0.01);
    expect(Math.abs(knock.dent)).toBeGreaterThan(Math.abs(nudge.dent) * 2);
    expect(knock.broken).toBeFalsy();
    expect(crashed.broken).toBeTruthy();
    // Heading 90 degrees: its own x axis looks to -z, and the car came towards +z
    expect(knock.dent).toBeLessThan(0);
    crashed.reset();
    expect(crashed.dent).toBe(0);
    expect(crashed.broken).toBeFalsy();
  });

  it('give way in one long bow where stiff beams run along them, and stop a car no harder for it', () => {
    const [iron, armco] = [false, true].map((beam) => {
      const r = new Rail(new Vector3(), Math.PI / 2, 5.4, 0.88, 95000, 196, true, beam);
      const car = crash([r], 30);
      return { r, back: car.velocity.z, harm: car.damage.glass[0] };
    });
    const { r } = armco;
    expect(Math.abs(r.dent)).toBeGreaterThan(0.1);
    // Both beams go as far, and what is a metre away comes along
    expect(r.shift(0, 0.36)).toBeCloseTo(r.shift(0, 0.7), 5);
    expect(r.shift(1, 0.7) / r.shift(0, 0.7)).toBeGreaterThan(0.85);
    expect(r.shift(2.7, 0.7) / r.shift(0, 0.7)).toBeLessThan(0.2);
    expect(r.shift(0, 0)).toBeCloseTo(0, 5);
    expect(Math.abs(armco.back - iron.back)).toBeLessThan(1.5);
    expect(Math.abs(armco.r.dent)).toBeLessThan(Math.abs(iron.r.dent) * 1.5);
  });
});

describe('blows', () => {
  it('carry the energy of the crash to whatever stands in the way', () => {
    for (const kmh of [30, 50, 70]) {
      const house = box([4, 3, 0.5]);
      const car = crash([house], kmh);
      const energy = (car.spec.mass * (kmh / 3.6) ** 2) / 2;
      expect(car.blows).toHaveLength(1);
      expect(car.blows[0].on).toBe(house);
      // The tyres have taken some of it on the way
      expect(car.blows[0].work / energy).toBeLessThan(1.2);
      expect(car.blows[0].work / energy).toBeGreaterThan(0.5);
    }
  });
});
