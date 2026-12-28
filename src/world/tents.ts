import * as THREE from 'three';
import { loosened, Obstacle, type ObstacleSet } from '../physics/obstacles';
import type { Break } from './breakage';

/** Some corners of a larger mesh, in world coordinates */
interface Part { geometry: THREE.BufferGeometry; first: number; count: number }
export interface TentPlan { poles: Obstacle[]; table: Obstacle; /** Height of the ground, m */ floor: number; cloth: Part; boards: Part }
interface Tent extends TentPlan {
  homes: { part: Part; position: Float32Array; normal: Float32Array }[];
  /** How far it has gone over, rad, how fast, and which way */
  lean: number;
  pace: number;
  way: THREE.Vector3;
  body?: Obstacle;
}

/** As far as the frame goes over: the poles and the roof have some thickness, rad */
const FLAT = 1.5;

/** Tents of thin poles and canvas. Hit one pole, and the frame folds over sideways, all four at once, with the roof on top. */
export class Tents {
  private readonly tents: Tent[];
  private readonly v = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly home = new THREE.Matrix4();
  private readonly one = new THREE.Vector3(1, 1, 1);

  constructor(plans: TentPlan[], private readonly host: { obstacles?: ObstacleSet; events?: Break[]; groundAt(x: number, z: number): number }) {
    this.tents = plans.map((p) => ({
      ...p, lean: 0, pace: 0, way: new THREE.Vector3(),
      homes: [p.cloth, p.boards].map((part) => {
        const cut = (name: string) => (part.geometry.attributes[name].array as Float32Array).slice(part.first * 3, (part.first + part.count) * 3);
        return { part, position: cut('position'), normal: cut('normal') };
      }),
    }));
  }

  update(dt: number) {
    for (const t of this.tents) {
      if (!t.pace && !t.lean) {
        const hit = t.poles.find((p) => p.broken);
        if (hit) this.fold(t, hit);
      }
      if (t.pace) this.fall(t, dt);
      if (t.table.broken && !t.body && this.host.obstacles) {
        const { table } = t;
        t.body = loosened(table.position, 2 * Math.atan2(table.rotation.y, table.rotation.w), new THREE.Vector3(table.hx, table.hy, table.hz), 22, table.broken!, 'wood');
        this.host.obstacles.add(t.body);
      }
      if (t.body?.awake) this.carry(t);
    }
  }

  private fold(t: Tent, { broken, position }: Obstacle) {
    t.way.copy(broken!).setY(0);
    const speed = t.way.length();
    t.way.divideScalar(speed || 1);
    t.pace = Math.max(1.2, Math.min(6, speed * 0.22));
    // The sentinel only tells the car that there is nothing here any more
    for (const p of t.poles) p.broken ??= broken!.clone();
    this.host.events?.push({ kind: 'metal', at: position.clone(), v: broken!.clone(), size: 0.45 }, { kind: 'rip', at: position.clone(), v: broken!.clone(), size: 0.9 });
  }

  /** Each point of the frame swings about the foot below it, and the roof keeps its shape on top of it */
  private fall(t: Tent, dt: number) {
    t.pace += Math.sin(t.lean) * 5 * dt;
    t.lean += t.pace * dt;
    if (t.lean >= FLAT) {
      t.lean = FLAT;
      t.pace = 0;
    }
    const [sin, cos] = [Math.sin(t.lean), Math.cos(t.lean)];
    const { part, position: home } = t.homes[0];
    const { position, normal } = part.geometry.attributes;
    for (let i = 0; i < part.count; i++) {
      const [x, y, z] = [home[i * 3], home[i * 3 + 1], home[i * 3 + 2]];
      const high = Math.max(0, y - t.floor);
      const [nx, nz] = [x + t.way.x * high * sin, z + t.way.z * high * sin];
      const floor = this.host.groundAt(nx, nz);
      // Canvas billows a little on its way down, and creases where it lies
      const crease = sin * sin * 0.07 * (1 + Math.sin(x * 5.1 + z * 3.7));
      position.setXYZ(part.first + i, nx, high ? Math.max(y - high * (1 - cos) + (floor - t.floor) * sin, floor + 0.02 + crease) : y, nz);
    }
    const n = t.homes[0].normal;
    for (let i = 0; i < part.count; i++) {
      this.v.fromArray(n, i * 3);
      this.v.addScaledVector(t.way, -this.v.y * sin * 0.3).normalize();
      normal.setXYZ(part.first + i, this.v.x, this.v.y, this.v.z);
    }
    position.needsUpdate = normal.needsUpdate = true;
  }

  private carry(t: Tent) {
    const { part, position: p, normal: n } = t.homes[1];
    const { position, normal } = part.geometry.attributes;
    this.home.compose(t.table.position, t.table.rotation, this.one).invert();
    this.m.compose(t.body!.position, t.body!.rotation, this.one).multiply(this.home);
    for (let i = 0; i < part.count; i++) {
      this.v.fromArray(p, i * 3).applyMatrix4(this.m).toArray(position.array, (part.first + i) * 3);
      this.v.fromArray(n, i * 3).transformDirection(this.m).toArray(normal.array, (part.first + i) * 3);
    }
    position.needsUpdate = normal.needsUpdate = true;
  }

  /** Call after the obstacles themselves have been set back */
  reset() {
    for (const t of this.tents) {
      if (!t.lean && !t.pace && !t.body) continue;
      t.lean = t.pace = 0;
      t.body = undefined;
      for (const { part, position, normal } of t.homes) {
        (part.geometry.attributes.position.array as Float32Array).set(position, part.first * 3);
        (part.geometry.attributes.normal.array as Float32Array).set(normal, part.first * 3);
        part.geometry.attributes.position.needsUpdate = part.geometry.attributes.normal.needsUpdate = true;
      }
    }
  }
}
