import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT, type Ground, type GroundSample } from '../src/physics/ground';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import { stream } from '../src/random';
import { Debris } from '../src/render/debris';
import { lining } from '../src/render/deform';
import { GRAVEL, SkidMarks } from '../src/render/skidMarks';
import { DUST, GRAVEL_DUST, Smoke } from '../src/render/smoke';

const FLAT_DIRT: Ground = {
  sample(_x: number, _z: number, out?: GroundSample): GroundSample {
    if (out) {
      out.height = 0;
      out.normal.set(0, 1, 0);
      out.grip = 0.72;
      out.drag = 2.1;
      out.kind = 'dirt';
      out.kerb = undefined;
      return out;
    }
    return { height: 0, normal: new THREE.Vector3(0, 1, 0), grip: 0.72, drag: 2.1, kind: 'dirt' };
  },
};

const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
function rolling(kmh: number, ground: Ground = FLAT) {
  const car = new Vehicle(ALPINE_A110, ground);
  car.reset(0, 0, 0);
  car.velocity.set(0, 0, kmh / 3.6);
  for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: number[] }).wheelSpeeds[i] = kmh / 3.6 / 0.317;
  car.drivetrain.gear = car.drivetrain.targetGear = 0;
  return car;
}
const step = (car: Vehicle, controls: Partial<Controls> = {}) => { for (let i = 0; i < 16; i++) car.step({ ...idle, ...controls }, 0.001); };
const quads = (marks: SkidMarks) => marks.mesh.geometry.drawRange.count / 6;
const eye = new THREE.Vector3(0, 2, -6);

describe('skid marks', () => {
  it('come from sliding, not rolling, and are as wide as the tyre', () => {
    const [car, marks] = [rolling(80), new SkidMarks()];
    for (let i = 0; i < 40; i++) { step(car); marks.update(car, 0.016); }
    expect(quads(marks)).toBe(0);
    for (let i = 0; i < 60; i++) { step(car, { handbrake: 1 }); marks.update(car, 0.016); }
    expect(quads(marks)).toBeGreaterThan(20);
    const { position } = marks.mesh.geometry.attributes;
    const at = (i: number) => new THREE.Vector3().fromBufferAttribute(position, i);
    expect(at(42).distanceTo(at(43))).toBeCloseTo(ALPINE_A110.rear.tire.width, 1);
  });

  it('stay as broad when the car slides sideways', () => {
    const [car, marks] = [rolling(0), new SkidMarks()];
    car.velocity.set(12, 0, 0);
    for (let i = 0; i < 25; i++) { step(car); marks.update(car, 0.016); }
    expect(quads(marks)).toBeGreaterThan(8);
    const { position } = marks.mesh.geometry.attributes;
    const at = (i: number) => new THREE.Vector3().fromBufferAttribute(position, i);
    expect(at(18).distanceTo(at(19))).toBeGreaterThan(0.12);
  });

  it('make room for new ones once the buffer is full', () => {
    const [car, marks] = [rolling(80), new SkidMarks(12)];
    for (let i = 0; i < 60; i++) { step(car, { handbrake: 1 }); marks.update(car, 0.016); }
    expect(quads(marks)).toBe(12);
    const { position } = marks.mesh.geometry.attributes;
    const newest = Math.max(...Array.from({ length: 48 }, (_, i) => position.getZ(i)));
    expect(newest).toBeGreaterThan(car.position.z - 3);
  });

  it('carves warm gravel ruts on dirt instead of black asphalt rubber streaks', () => {
    const [parked, parkedMarks] = [rolling(0, FLAT_DIRT), new SkidMarks()];
    for (let i = 0; i < 20; i++) { step(parked); parkedMarks.update(parked, 0.016); }
    expect(quads(parkedMarks)).toBe(0);

    const [car, marks] = [rolling(55, FLAT_DIRT), new SkidMarks()];
    for (let i = 0; i < 45; i++) { step(car, { steer: 0.45, throttle: 0.4 }); marks.update(car, 0.016); }
    const count = quads(marks);
    expect(count).toBeGreaterThan(15);
    const markAttr = marks.mesh.geometry.attributes.mark;
    for (let i = 0; i < count * 4; i++) {
      expect(markAttr.getW(i)).toBe(GRAVEL);
    }
  });

  it('scores a hard road bright where a wheel is gone, but ploughs up turf', () => {
    for (const [kind, mark] of [['asphalt', 1], ['grass', 2], ['dirt', GRAVEL]] as const) {
      const [car, marks] = [rolling(50, { sample: (x, z, out) => Object.assign(FLAT.sample(x, z, out), { kind }) }), new SkidMarks()];
      car.damage.wheels[0].lost = true;
      for (let i = 0; i < 40; i++) { step(car); car.wheels[0].scrape && marks.update(car, 0.016); }
      const { mark: look } = marks.mesh.geometry.attributes, seen = new Set<number>();
      for (let i = 0; i < quads(marks) * 4; i++) seen.add(look.getW(i));
      expect(seen).toContain(mark);
      if (mark !== 1) expect(seen).not.toContain(1);
    }
  });
});

describe('smoke', () => {
  it('rises from sliding tyres only, and clears', () => {
    const [car, smoke] = [rolling(90), new Smoke(() => 0, 200, false)];
    for (let i = 0; i < 30; i++) { step(car); smoke.update(car, eye, 0.016); }
    expect(smoke.count).toBe(0);
    for (let i = 0; i < 80; i++) { step(car, { handbrake: 1 }); smoke.update(car, eye, 0.016); }
    expect(smoke.count).toBeGreaterThan(15);
    car.reset(300, 0, 0);
    for (let i = 0; i < 600; i++) { step(car, { brake: 1 }); smoke.update(car, eye, 0.016); }
    expect(smoke.count).toBe(0);
    expect(smoke.mesh.visible).toBe(false);
  });

  it('hangs where a fast slide made it, instead of spreading sideways', () => {
    const [car, smoke] = [rolling(130), new Smoke(() => 0, 420, false)];
    for (let i = 0; i < 70; i++) {
      step(car, { handbrake: 1 });
      smoke.update(car, eye, 0.016);
    }
    const at = smoke.mesh.geometry.attributes.puffAt as THREE.BufferAttribute;
    const all = Array.from({ length: smoke.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(at, i));
    expect(all.length).toBeGreaterThan(40);
    // A trail as long as the slide and hardly wider than the car
    const z = all.map((p) => p.z);
    expect(Math.min(...z)).toBeLessThan(car.position.z - 15);
    const wide = all.map((p) => Math.abs(p.x - car.position.x)).sort((a, b) => a - b);
    expect(wide[Math.floor(wide.length * 0.9)]).toBeLessThan(1.9);
  });

  it('is swept aside and dragged along when the car drives through', () => {
    const cloud = (kmh: number) => {
      // The same cloud both times
      let n = 1;
      const random = vi.spyOn(Math, 'random').mockImplementation(() => (n = (n * 16807) % 2147483647) / 2147483647);
      const [car, smoke] = [rolling(kmh), new Smoke(() => 0, 200, false)];
      car.position.z = -6;
      if (!kmh) car.position.z = -60;
      for (let i = 0; i < 4; i++) smoke.burst(new THREE.Vector3(0, 0.2, 0), new THREE.Vector3(), DUST, 0.5);
      for (let i = 0; i < 45; i++) {
        car.position.addScaledVector(car.velocity, 0.016);
        smoke.update(car, eye, 0.016);
      }
      random.mockRestore();
      const at = (smoke.mesh.geometry.attributes.puffAt as THREE.BufferAttribute);
      const all = Array.from({ length: smoke.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(at, i));
      const mean = (f: (p: THREE.Vector3) => number) => all.reduce((sum, p) => sum + f(p), 0) / all.length;
      return { ahead: mean((p) => p.z), high: mean((p) => p.y) };
    };
    const [still, stirred] = [cloud(0), cloud(60)];
    expect(stirred.ahead).toBeGreaterThan(still.ahead + 1);
    expect(stirred.high).toBeGreaterThan(still.high);
  });

  it('billows sunlit golden-ochre dust clouds when rolling fast or sliding on dirt', () => {
    let n = 17;
    const random = vi.spyOn(Math, 'random').mockImplementation(() => (n = (n * 16807) % 2147483647) / 2147483647);
    try {
      // Crawling slowly without slip produces no dust
      const [slow, slowSmoke] = [rolling(12, FLAT_DIRT), new Smoke(() => 0, 200, false)];
      for (let i = 0; i < 20; i++) { step(slow); slowSmoke.update(slow, eye, 0.016); }
      expect(slowSmoke.count).toBe(0);

      // Rolling above 6 m/s on dirt raises a trailing golden-ochre dust plume
      const [fast, rollSmoke] = [rolling(60, FLAT_DIRT), new Smoke(() => 0, 420, false)];
      for (let i = 0; i < 40; i++) { step(fast); rollSmoke.update(fast, eye, 0.016); }
      expect(rollSmoke.count).toBeGreaterThan(12);

      // Sliding sideways on dirt builds a denser trailing warm-ochre plume
      const [drifter, driftSmoke] = [rolling(75, FLAT_DIRT), new Smoke(() => 0, 420, false)];
      for (let i = 0; i < 55; i++) { step(drifter, { steer: 0.7, throttle: 0.9 }); driftSmoke.update(drifter, eye, 0.016); }
      expect(driftSmoke.count).toBeGreaterThan(rollSmoke.count);

      const tint = driftSmoke.mesh.geometry.attributes.puffTint as THREE.BufferAttribute;
      const at = driftSmoke.mesh.geometry.attributes.puffAt as THREE.BufferAttribute;
      let trailing = 0;
      for (let i = 0; i < driftSmoke.count; i++) {
        const r = tint.getX(i);
        const g = tint.getY(i);
        const b = tint.getZ(i);
        // Warm sunlit golden-ochre (R > G > B), distinct from neutral grey rubber smoke
        expect(r).toBeGreaterThan(g * 1.3);
        expect(g).toBeGreaterThan(b * 1.5);
        expect(r).toBeLessThanOrEqual(GRAVEL_DUST[0] + 1e-4);
        if (at.getZ(i) < drifter.position.z - 2) trailing++;
      }
      expect(trailing).toBeGreaterThan(driftSmoke.count * 0.4);
    } finally {
      random.mockRestore();
    }
  });
});

describe('debris', () => {
  it('breaks off with the force of the crash, then lies still on the road', () => {
    const broken = (strength: number) => {
      const [car, debris] = [rolling(20), new Debris(FLAT, new ObstacleSet([]), 30, false)];
      debris.crash(car.position.clone().add(new THREE.Vector3(0, 0, 2)), car, strength);
      car.reset(200, 0, 0);
      for (let i = 0; i < 400; i++) debris.update(car, 0.016);
      const all = (debris as unknown as { shards: { bits: ({ body: { position: THREE.Vector3; reach: number } } | undefined)[] }[] }).shards.flatMap((s) => s.bits.filter((b) => !!b));
      for (const { body } of all) {
        expect(body.position.y).toBeGreaterThan(-0.01);
        expect(body.position.y).toBeLessThan(body.reach + 0.01);
      }
      expect(debris.moving).toBe(false);
      return all.length;
    };
    // A piece that finds no room five times over is left out, in 1 of 2600 crashes: with loaded dice that is no matter of luck
    const random = vi.spyOn(Math, 'random');
    try {
      for (let seed = 0; seed < 8; seed++) {
        random.mockImplementation(stream(`debris ${seed}`));
        expect(broken(0.1)).toBe(0);
        expect(broken(0.4)).toBeGreaterThan(3);
        expect(broken(1)).toBe(30);
      }
    } finally {
      random.mockRestore();
    }
  });

  it('gives a torn-off panel a closed back', () => {
    const skin = new THREE.PlaneGeometry(1, 0.6, 12, 8);
    const back = lining(skin, 0.1);
    back.computeBoundingBox();
    const deep = back.boundingBox!;
    expect(deep.max.z - deep.min.z).toBeGreaterThan(0.08);
    expect(deep.max.z - deep.min.z).toBeLessThan(0.105);
    // Together with the skin, every edge has a face on both sides
    const uses = new Map<string, number>();
    for (const g of [skin, back]) {
      const at = (i: number) => [0, 1, 2].map((c) => Math.round(g.attributes.position.getComponent(i, c) * 1e4)).join();
      for (let t = 0; t < g.index!.count; t += 3) for (let k = 0; k < 3; k++) {
        const edge = [at(g.index!.getX(t + k)), at(g.index!.getX(t + ((k + 1) % 3)))].sort().join('/');
        uses.set(edge, (uses.get(edge) ?? 0) + 1);
      }
    }
    expect([...uses.values()].every((n) => n === 2)).toBe(true);
  });

  it('kicks up flying ochre/granite gravel pebbles during dirt slides, and costs no draw call while none lie about', () => {
    let n = 99;
    const random = vi.spyOn(Math, 'random').mockImplementation(() => (n = (n * 16807) % 2147483647) / 2147483647);
    try {
      const debris = new Debris(FLAT_DIRT, new ObstacleSet([]), 30, false);
      // 4 shards + strips + chips + splinters + dice, the earth, then lumps, grit, the shade under all of them and the curtain of fine earth: at most one draw call each
      expect(debris.group.children.length).toBe(13);
      expect(debris.group.children.filter((o) => o !== debris.group.children[8] && o.visible).length).toBe(0);
      const curtain = debris.group.children[12];
      const runs = debris.group.children[8].children as THREE.Mesh<THREE.InstancedBufferGeometry>[];
      const drawnRuns = () => runs.filter((r) => r.visible).length;

      // No gravel pebbles on asphalt
      const asphaltCar = rolling(75, FLAT);
      for (let i = 0; i < 30; i++) {
        step(asphaltCar, { handbrake: 1 });
        debris.gravel(asphaltCar, 0.016);
        debris.update(asphaltCar, 0.016);
      }
      expect(debris.gravelCount).toBe(0);
      expect(drawnRuns()).toBe(0);
      expect(curtain.visible).toBe(false);

      // Hard slide on dirt raises gravelSpray > 0.12 and sprays solid pebbles, all in a draw call or two
      const dirtCar = rolling(70, FLAT_DIRT);
      let maxSpray = 0;
      let maxPebbles = 0;
      for (let i = 0; i < 45; i++) {
        step(dirtCar, { steer: 0.75, throttle: 1 });
        maxSpray = Math.max(maxSpray, dirtCar.gravelSpray);
        debris.gravel(dirtCar, 0.016);
        debris.update(dirtCar, 0.016);
        maxPebbles = Math.max(maxPebbles, debris.gravelCount);
      }
      expect(maxSpray).toBeGreaterThan(0.12);
      expect(maxPebbles).toBeGreaterThan(10);
      const chipsMesh = debris.group.children[5] as THREE.InstancedMesh;
      expect(drawnRuns()).toBeGreaterThan(0);
      expect(drawnRuns()).toBeLessThanOrEqual(2);
      expect(runs.reduce((sum, r) => sum + r.geometry.instanceCount, 0)).toBeGreaterThanOrEqual(debris.gravelCount);

      // Coexists cleanly with stone wall crumble chunks and expires cleanly after stopping
      debris.crumble(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0), 0.3);
      dirtCar.reset(200, 0, 0);
      for (let i = 0; i < 120; i++) debris.update(dirtCar, 0.016);
      expect(debris.gravelCount).toBe(0);
      expect(curtain.visible).toBe(false);
      expect(chipsMesh.count).toBeGreaterThan(0); // wall chunks still preserved

      debris.clear();
      expect(debris.gravelCount).toBe(0);
      expect(chipsMesh.count).toBe(0);
      expect(chipsMesh.visible).toBe(false);
      expect(drawnRuns()).toBe(0);
    } finally {
      random.mockRestore();
    }
  });
});
