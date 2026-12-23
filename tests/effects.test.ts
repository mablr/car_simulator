import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ALPINE_A110 } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { ObstacleSet } from '../src/physics/obstacles';
import { Vehicle, type Controls } from '../src/physics/vehicle';
import { Debris } from '../src/render/debris';
import { lining } from '../src/render/deform';
import { SkidMarks } from '../src/render/skidMarks';
import { DUST, Smoke } from '../src/render/smoke';

const idle: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
function rolling(kmh: number) {
  const car = new Vehicle(ALPINE_A110, FLAT);
  car.reset(0, 0, 0);
  car.velocity.set(0, 0, kmh / 3.6);
  for (let i = 0; i < 4; i++) (car as unknown as { wheelSpeeds: Float64Array }).wheelSpeeds[i] = kmh / 3.6 / 0.317;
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
    expect(broken(0.1)).toBe(0);
    expect(broken(0.4)).toBeGreaterThan(3);
    expect(broken(1)).toBe(30);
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
});
