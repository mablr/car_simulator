import * as THREE from 'three';
import type { CarAudio } from '../audio/carAudio';
import type { Obstacle } from '../physics/obstacles';
import { Timber } from '../physics/timber';
import type { Vehicle } from '../physics/vehicle';
import type { Arcs } from '../render/arcs';
import type { Debris, Sparks } from '../render/debris';
import { shatter } from '../render/photo';
import { CHAFF, DUST, type Smoke } from '../render/smoke';
import type { Straw } from '../render/straw';
import type { Break } from '../world/breakage';
import type { World } from '../world/kit';

/** What flies, burns and drifts about */
export interface Effects { debris: Debris; sparks: Sparks; arcs: Arcs; smoke: Smoke; straw?: Straw }

/** Whatever hits, breaks or falls is heard here, and throws splinters, sparks and dust */
export class Impacts {
  private readonly breaking: { events: Break[] }[];
  private sinceDust = 1;
  private sinceScar = 1;
  private readonly still = new THREE.Vector3();
  private readonly chaff = new THREE.Vector3();

  constructor(private readonly car: Vehicle, private readonly world: World, private readonly audio: CarAudio, private readonly fx: Effects) {
    // Everything on the map that breaks, falls or rustles, and tells of it
    this.breaking = [world.breakage, ...(world.trees ? [world.trees] : []), ...(world.lines ?? [])];
  }

  /** The car itself. @returns how hard it was hit, 0..1. That stays noted for whoever asks after this. */
  crash(dt: number) {
    const { car, world, audio, still, fx: { debris, sparks, smoke } } = this, { crash } = car;
    let strength = 0;
    if (crash.frameG > 2) {
      strength = Math.min(crash.frameG / 35, 1);
      const { on, point } = crash;
      audio.impact(strength, on?.matter);
      // Another car is sheet metal, like this one: it does not ring
      if (on?.movable && on.mass < 500) audio.strike(on.matter, strength, on.hy * 2);
      debris.crash(point, car, strength);
      const hard = on?.matter ?? 'stone';
      if (strength > 0.3 && hard === 'stone') {
        if (this.sinceDust > 0.5) smoke.burst(point, car.velocity, DUST, strength);
        this.sinceDust = 0;
      }
      if (strength > 0.3 && (hard === 'stone' || hard === 'metal')) sparks.crash(point, car, strength);
      if (on?.glazed && this.sinceScar > 0.35 && strength > 0.1) {
        shatter(point, 0.9 + 2.2 * strength);
        debris.glass(point.clone().setY(point.y + 0.7), still, 0.4 + 0.6 * strength, 0.5, 0.6);
        audio.play('glass', 0.4 + strength);
        this.sinceScar = 0;
      }
    }
    for (const b of car.blows) {
      const { on } = b;
      if (on.matter === 'stone' || on.matter === 'metal') audio.rub(b.rub / dt);
      sparks.grind(b, car, dt);
      if (b.work > 40 && car.speed > 0.15) audio.strike(on.matter, Math.min(1, Math.cbrt(b.work / 1000) / 4), on.hy * 2);
      if (!world.trees?.bruise(b) && !world.lines?.some((l) => l.bruise(b))) world.breakage.feed(b);
    }
    car.blows.length = 0;
    this.sinceScar += dt;
    this.sinceDust += dt;
    return strength;
  }

  /** What stands about, once the world has moved on */
  settle() {
    const { car, world, breaking } = this;
    for (const o of world.obstacles.moving) this.land(o);
    for (const p of car.parts.loose) this.land(p.body);
    for (const { events } of breaking) {
      for (const b of events) this.notice(b);
      events.length = 0;
    }
  }

  private notice({ kind, at, v, size, to }: Break) {
    const { audio, still, chaff, fx: { debris, sparks, arcs, smoke, straw } } = this;
    const how = { away: at.distanceTo(this.car.position) };
    switch (kind) {
      case 'metal':
        audio.play('metal', size, how);
        break;
      case 'window':
        audio.play('tempered', size, how);
        audio.pour(0.6);
        debris.glass(at, v, size);
        break;
      case 'glass':
        audio.play('glass', size, how);
        debris.glass(at, v, size);
        break;
      case 'concrete':
        audio.play('concrete', size, how);
        debris.crumble(at, v, size);
        if (size < 0.2) break;
        if (this.sinceDust > 0.12) smoke.burst(at, v, DUST, 0.4 + 0.8 * size);
        this.sinceDust = 0;
        break;
      case 'timber':
        // A branch cracks higher than a trunk
        audio.play('timber', size, { ...how, pitch: 1.6 - 0.75 * size });
        debris.crumble(at, v, size, true);
        break;
      case 'wood':
        // The knock itself has been heard already
        debris.crumble(at, v, size, true);
        break;
      case 'thump':
        audio.play('knock', size, { ...how, pitch: 0.72 });
        break;
      case 'wire':
        audio.play('wire', size, how);
        for (let i = 0; i < 14; i++) sparks.emit(at, still, 5);
        break;
      case 'arc':
        audio.play('arc', size, how);
        arcs.strike(at, to ?? at, size);
        for (let i = 0; i < 10 * size; i++) sparks.emit(at, still, 6);
        break;
      case 'straw':
        audio.play('straw', size, { ...how, pitch: size < 0.5 ? 1.35 : 1 });
        straw?.burst(at, v, size);
        if (size < 0.5) break;
        // Fine chaff, some of it left behind and some drawn along
        smoke.burst(at, v, CHAFF, 0.25 + 0.2 * size);
        smoke.burst(at, chaff.copy(v).multiplyScalar(2.6), CHAFF, 0.15 + 0.2 * size);
        break;
      default:
        audio.play(kind, size, how);
    }
  }

  /** Whatever has been knocked loose is heard when it hits the ground. Trees and poles speak for themselves. */
  private land(o: Obstacle) {
    if (o instanceof Timber) return;
    const { knock, matter, mass } = o, { audio } = this;
    o.knock = 0;
    if (knock < 1.5 || mass > 500) return;
    const size = Math.min(1, knock / 10) * Math.min(1, 0.35 + mass / 60);
    const how = { away: o.position.distanceTo(this.car.position), pitch: Math.min(1.7, Math.max(0.9, (40 / mass) ** 0.25)) };
    if (matter === 'metal') audio.play('metal', size * 0.6, how);
    else if (matter === 'wood') audio.play('knock', size * 0.7, how);
    else if (matter === 'stone') audio.play('concrete', size * 0.4, how);
  }
}
