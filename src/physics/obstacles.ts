import { Quaternion, Vector3 } from 'three';
import type { Ground } from './ground';
import { clamp, G } from './util';

export type Shape = { kind: 'box'; half: Vector3 } | { kind: 'cylinder'; radius: number; half: number };

/** Something solid the car can hit. Immovable unless it has a mass. */
export class Obstacle {
  readonly position: Vector3;
  readonly rotation: Quaternion;
  readonly velocity = new Vector3();
  /** World axes */
  readonly spin = new Vector3();
  readonly mass: number;
  /** Force at which it snaps off its mounting, N */
  readonly breakForce: number;
  /** Set once snapped off: the velocity of whatever hit it. It no longer collides. */
  broken: Vector3 | null = null;
  awake = false;
  private quiet = 0;
  protected readonly maxSpin: number = 40;
  /** Steady loss of spin, rad/s² */
  protected readonly rollingLoss: number = 0;
  /** Air drag per metre travelled: 0.5 x density x area / mass */
  airDrag = 0;
  private readonly home: { position: Vector3; rotation: Quaternion };
  private readonly inertia: number;

  constructor(readonly shape: Shape, position: Vector3, options: { heading?: number; mass?: number; breakForce?: number; up?: Vector3 } = {}) {
    this.position = position.clone();
    this.rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), options.heading ?? 0);
    if (options.up) this.rotation.premultiply(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), options.up));
    this.mass = options.mass ?? Infinity;
    this.breakForce = options.breakForce ?? Infinity;
    this.home = { position: this.position.clone(), rotation: this.rotation.clone() };
    const h = this.extent;
    this.inertia = (this.mass * (h.x * h.x + h.y * h.y + h.z * h.z) * 2) / 9;
  }

  get extent() {
    const s = this.shape;
    return s.kind === 'box' ? s.half : new Vector3(s.radius, s.half, s.radius);
  }

  get movable() {
    return Number.isFinite(this.mass);
  }

  /** Radius of a sphere around the whole thing */
  get reach() {
    return this.extent.length();
  }

  reset() {
    this.position.copy(this.home.position);
    this.rotation.copy(this.home.rotation);
    this.velocity.set(0, 0, 0);
    this.spin.set(0, 0, 0);
    this.broken = null;
    this.awake = false;
  }

  /** Penetration depth of a world point (0 = outside); writes the outward surface normal. */
  probe(point: Vector3, normal: Vector3) {
    const p = point.clone().sub(this.position).applyQuaternion(this.rotation.clone().invert());
    const s = this.shape;
    let depth: number;
    if (s.kind === 'box') {
      const dx = s.half.x - Math.abs(p.x);
      const dy = s.half.y - Math.abs(p.y);
      const dz = s.half.z - Math.abs(p.z);
      depth = Math.min(dx, dy, dz);
      if (depth <= 0) return 0;
      if (depth === dx) normal.set(Math.sign(p.x) || 1, 0, 0);
      else if (depth === dz) normal.set(0, 0, Math.sign(p.z) || 1);
      else normal.set(0, Math.sign(p.y) || 1, 0);
    } else {
      const r = Math.hypot(p.x, p.z);
      const radial = s.radius - r;
      const axial = s.half - Math.abs(p.y);
      depth = Math.min(radial, axial);
      if (depth <= 0) return 0;
      if (radial <= axial) normal.set(r > 1e-6 ? p.x / r : 1, 0, r > 1e-6 ? p.z / r : 0);
      else normal.set(0, Math.sign(p.y) || 1, 0);
    }
    normal.applyQuaternion(this.rotation);
    return depth;
  }

  /**
   * Like `probe`, for the car: a pole pushes towards the middle of the car rather than
   * straight out from its own axis, which would part the metal and let the pole through.
   * @param centre nearest point on the car's centre line, world
   */
  probeCar(point: Vector3, centre: Vector3, normal: Vector3) {
    const s = this.shape;
    if (s.kind === 'box') return this.probe(point, normal);
    if (Math.abs(point.y - this.position.y) >= s.half) return 0;
    const px = point.x - this.position.x;
    const pz = point.z - this.position.z;
    if (px * px + pz * pz >= s.radius * s.radius) return 0;
    normal.set(centre.x - this.position.x, 0, centre.z - this.position.z);
    if (normal.lengthSq() < 0.01) return this.probe(point, normal);
    normal.normalize();
    const along = px * normal.x + pz * normal.z;
    const across = px * normal.z - pz * normal.x;
    return Math.sqrt(s.radius * s.radius - across * across) - along;
  }

  /** Like `probe`, but always pushes out through the face that `centre` is on. */
  probeFrom(point: Vector3, centre: Vector3, normal: Vector3) {
    const s = this.shape;
    if (s.kind !== 'box' || this.probe(point, normal) === 0) return this.probe(point, normal);
    const inverse = this.rotation.clone().invert();
    const c = centre.clone().sub(this.position).applyQuaternion(inverse);
    const p = point.clone().sub(this.position).applyQuaternion(inverse);
    const axis = (['x', 'y', 'z'] as const).reduce((a, b) => (Math.abs(c[b]) - s.half[b] > Math.abs(c[a]) - s.half[a] ? b : a));
    const sign = Math.sign(c[axis]) || 1;
    normal.set(0, 0, 0);
    normal[axis] = sign;
    normal.applyQuaternion(this.rotation);
    return s.half[axis] - sign * p[axis];
  }

  velocityAt(point: Vector3) {
    return this.spin.clone().cross(point.clone().sub(this.position)).add(this.velocity);
  }

  push(force: Vector3, point: Vector3, dt: number) {
    if (!this.movable) return;
    this.awake = true;
    this.quiet = 0;
    this.velocity.addScaledVector(force, dt / this.mass);
    this.spin.addScaledVector(point.clone().sub(this.position).cross(force), dt / this.inertia);
  }

  /** Points that touch the ground and other things, world */
  protected corners() {
    const h = this.extent;
    return Array.from({ length: 8 }, (_, i) =>
      new Vector3(i & 1 ? h.x : -h.x, i & 2 ? h.y : -h.y, i & 4 ? h.z : -h.z).applyQuaternion(this.rotation).add(this.position),
    );
  }

  /** Tumble under gravity, resting on its corners and bumping into `others`. */
  step(ground: Ground, others: Obstacle[], dt: number) {
    if (!this.awake) return;
    this.velocity.y -= G * dt;
    const k = this.mass * 1500;
    const c = this.mass * 14;
    const normal = new Vector3();
    const quiet = this.quiet;
    for (const p of this.corners()) {
      // Slightly inside the corner, so faces that line up exactly still meet
      const inner = p.clone().lerp(this.position, 0.04);
      for (const o of others) {
        if (o.broken) continue;
        const depth = o.probeFrom(inner, this.position, normal);
        if (depth <= 0) continue;
        const light = Math.min(this.mass, o.mass);
        const vn = this.velocityAt(p).sub(o.velocityAt(p)).dot(normal);
        const f = normal.clone().multiplyScalar(clamp(light * (1500 * depth - 14 * vn), 0, light * 400));
        this.push(f, p, dt);
        // Do not let two objects at rest against each other keep waking up
        if (o.awake || vn < -0.2) o.push(f.negate(), p, dt);
      }
      const g = ground.sample(p.x, p.z);
      const depth = g.height - p.y;
      if (depth <= 0) continue;
      const v = this.velocityAt(p);
      const push = clamp(k * depth - c * v.y, 0, this.mass * 400);
      const slide = Math.max(Math.hypot(v.x, v.z), 0.3);
      const drag = (-0.55 * push) / slide;
      const f = new Vector3(v.x * drag, push, v.z * drag);
      this.velocity.addScaledVector(f, dt / this.mass);
      this.spin.addScaledVector(p.sub(this.position).cross(f), dt / this.inertia);
    }
    this.spin.multiplyScalar(1 - 0.4 * dt).clampLength(0, this.maxSpin);
    if (this.rollingLoss) this.spin.setLength(Math.max(0, this.spin.length() - this.rollingLoss * dt));
    this.velocity.divideScalar(1 + this.airDrag * this.velocity.length() * dt);
    this.position.addScaledVector(this.velocity, dt);
    const w = this.spin;
    const q = this.rotation;
    q.premultiply(new Quaternion(w.x * dt * 0.5, w.y * dt * 0.5, w.z * dt * 0.5, 1)).normalize();

    this.quiet = this.velocity.length() + w.length() * 0.5 < 0.12 ? quiet + dt : 0;
    if (this.quiet > 0.6) {
      this.awake = false;
      this.velocity.set(0, 0, 0);
      w.set(0, 0, 0);
    }
  }
}

/** All obstacles of a map. Like `Ground`, this is what the car sees of the world. */
export class ObstacleSet {
  private readonly neighbours = new Map<Obstacle, Obstacle[]>();
  private sinceSearch = 0;

  /** Immovable obstacles by map square; a city has thousands. */
  private readonly grid = new Map<string, Obstacle[]>();
  private readonly movable: Obstacle[] = [];
  private sorted = 0;

  constructor(readonly items: Obstacle[] = []) {}

  /** File anything added since the last call. */
  private sort() {
    for (; this.sorted < this.items.length; this.sorted++) {
      const o = this.items[this.sorted];
      if (o.movable) {
        this.movable.push(o);
        continue;
      }
      this.squares(o.position, o.reach, (key) => {
        const square = this.grid.get(key);
        if (square) square.push(o);
        else this.grid.set(key, [o]);
      });
    }
  }

  private squares(p: Vector3, range: number, visit: (key: string) => void) {
    const size = 24;
    for (let i = Math.floor((p.x - range) / size); i <= Math.floor((p.x + range) / size); i++) {
      for (let j = Math.floor((p.z - range) / size); j <= Math.floor((p.z + range) / size); j++) visit(`${i},${j}`);
    }
  }

  near(p: Vector3, range: number) {
    this.sort();
    const found = new Set<Obstacle>();
    const check = (o: Obstacle) => {
      if (!o.broken && Math.hypot(o.position.x - p.x, o.position.z - p.z) < range + o.reach) found.add(o);
    };
    this.squares(p, range, (key) => this.grid.get(key)?.forEach(check));
    this.movable.forEach(check);
    return [...found];
  }

  step(ground: Ground, dt: number) {
    if (this.sinceSearch-- <= 0) {
      this.sinceSearch = 25;
      this.neighbours.clear();
    }
    this.sort();
    for (const o of this.movable) {
      if (!o.awake) continue;
      let others = this.neighbours.get(o);
      if (!others) this.neighbours.set(o, (others = this.near(o.position, o.reach + 1.5).filter((n) => n !== o)));
      o.step(ground, others, dt);
    }
  }

  reset() {
    for (const o of this.items) o.reset();
    this.neighbours.clear();
  }
}
