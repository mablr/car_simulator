import { Quaternion, Vector3 } from 'three';
import { createGroundSample, type Ground, levelOf } from './ground';
import { clamp, G } from './util';

export type Shape = { kind: 'box'; half: Vector3 } | { kind: 'cylinder'; radius: number; half: number };

/** What a thing is made of, for the ears: `soft` is hay, rubber and plastic, `leaf` is hedges */
export type Matter = 'stone' | 'wood' | 'metal' | 'soft' | 'leaf';

const UP = new Vector3(0, 1, 0);
const _tmpQuat = new Quaternion();

// Module-level scratch buffers for Obstacle.step() (never called reentrantly)
const _stepCorners: Vector3[] = Array.from({ length: 8 }, () => new Vector3());
const _stepInner = new Vector3();
const _stepNormal = new Vector3();
const _stepVel = new Vector3();
const _stepOtherVel = new Vector3();
const _stepGround = createGroundSample();
const _stepOthers: Obstacle[] = [];

/** Something solid the car can hit. Immovable unless it has a mass. */
export class Obstacle {
  readonly position: Vector3;
  readonly rotation: Quaternion;
  readonly velocity = new Vector3();
  /** World axes */
  readonly spin = new Vector3();
  readonly mass: number;
  matter: Matter;
  readonly movable: boolean;
  /** Force at which it snaps off its mounting, N */
  readonly breakForce: number;
  /** Set once snapped off: the velocity of whatever hit it. It no longer collides. */
  broken: Vector3 | null = null;
  /** Hardest push since somebody last looked, N; for things that shake without giving way */
  jolt = 0;
  /** Fastest it has run into the ground or another thing since somebody last looked, m/s */
  knock = 0;
  /** How firm it feels to the car, in kg */
  heft: number;
  /** Fixed, but wants to hear of every push through `pushScalar`, as it bends or crumbles */
  readonly yields: boolean = false;
  /** How high the masonry that is seen stands, world; 0 = not of stone */
  stone = 0;
  /** How far outside its box it can still be touched along its own x axis, m; for things that bend */
  protected slack = 0;
  /** What earlier blows have taken from its strength, 0 to 1 */
  wear = 0;
  /** Has shop windows */
  glazed = false;
  private _awake = false;
  private quiet = 0;
  protected readonly maxSpin: number = 40;
  /** Steady loss of spin, rad/s² */
  protected readonly rollingLoss: number = 0;
  /** Air drag per metre travelled: 0.5 x density x area / mass */
  airDrag = 0;
  readonly extent: Vector3;
  readonly reach: number;
  readonly isBox: boolean;
  readonly hx: number;
  readonly hy: number;
  readonly hz: number;
  readonly radiusSq: number;
  /** @internal Home pose for reset() */
  readonly _homePos: Vector3;
  private readonly _homeRot: Quaternion;
  private readonly inertia: number;

  /** @internal Cached world rotation matrix columns & world AABB half-extents */
  _aabbHX = 0;
  _aabbHY = 0;
  _aabbHZ = 0;
  private _qx = NaN;
  private _qy = 0;
  private _qz = 0;
  private _qw = 0;
  private _ux = 1;
  private _uy = 0;
  private _uz = 0;
  private _vx = 0;
  private _vy = 1;
  private _vz = 0;
  private _wx = 0;
  private _wy = 0;
  private _wz = 1;
  private _yawOnly = true;

  /** @internal Bookkeeping for ObstacleSet active-movable tracking */
  _owner: ObstacleSet | null = null;
  _moved = false;
  _inAwakeList = false;
  _neighbours: Obstacle[] | null = null;
  _neighbourEpoch = 0;
  /** @internal One of many that fall in a heap: with a crowd of them about it goes in steps twice as long, every other time. How much it still has to go, s */
  readonly coarse: boolean = false;
  _owed = 0;

  constructor(readonly shape: Shape, position: Vector3, options: { heading?: number; mass?: number; breakForce?: number; up?: Vector3; matter?: Matter } = {}) {
    this.position = position.clone();
    const heading = options.heading ?? 0;
    const h2 = heading * 0.5;
    this.rotation = new Quaternion(0, Math.sin(h2), 0, Math.cos(h2));
    if (options.up) this.rotation.premultiply(_tmpQuat.setFromUnitVectors(UP, options.up));
    this.mass = options.mass ?? Infinity;
    this.movable = Number.isFinite(this.mass);
    // Houses and rocks stay where they are; most of what can be pushed around is a car or a part of one
    this.matter = options.matter ?? (this.movable ? 'metal' : 'stone');
    this.heft = this.mass;
    this.breakForce = options.breakForce ?? Infinity;
    this._homePos = this.movable ? this.position.clone() : this.position;
    this._homeRot = this.movable ? this.rotation.clone() : this.rotation;

    if (shape.kind === 'box') {
      this.isBox = true;
      this.extent = shape.half;
      this.hx = shape.half.x;
      this.hy = shape.half.y;
      this.hz = shape.half.z;
      this.radiusSq = 0;
    } else {
      this.isBox = false;
      this.extent = new Vector3(shape.radius, shape.half, shape.radius);
      this.hx = shape.radius;
      this.hy = shape.half;
      this.hz = shape.radius;
      this.radiusSq = shape.radius * shape.radius;
    }
    const hx = this.hx;
    const hy = this.hy;
    const hz = this.hz;
    this.reach = Math.sqrt(hx * hx + hy * hy + hz * hz);
    this.inertia = (this.mass * (hx * hx + hy * hy + hz * hz) * 2) / 9;
    this.syncTransform();
  }

  get awake() {
    return this._awake;
  }

  set awake(v: boolean) {
    if (this._awake === v) return;
    this._awake = v;
    if (this._owner) this._owner._onAwakeChange(this, v);
  }

  /** Keep cached orthonormal basis and world AABB half-extents synced with `this.rotation`. */
  syncTransform() {
    const q = this.rotation;
    const qx = q.x;
    const qy = q.y;
    const qz = q.z;
    const qw = q.w;
    if (qx === this._qx && qy === this._qy && qz === this._qz && qw === this._qw) return;
    this._qx = qx;
    this._qy = qy;
    this._qz = qz;
    this._qw = qw;
    const yawOnly = qx === 0 && qz === 0;
    this._yawOnly = yawOnly;

    if (yawOnly) {
      const yy = 2 * qy * qy;
      const wy = 2 * qw * qy;
      const c = 1 - yy;
      this._ux = c;
      this._uy = 0;
      this._uz = -wy;
      this._vx = 0;
      this._vy = 1;
      this._vz = 0;
      this._wx = wy;
      this._wy = 0;
      this._wz = c;
      if (this.isBox) {
        const ac = c < 0 ? -c : c;
        const as = wy < 0 ? -wy : wy;
        this._aabbHX = ac * this.hx + as * this.hz;
        this._aabbHY = this.hy;
        this._aabbHZ = as * this.hx + ac * this.hz;
      } else {
        this._aabbHX = this.hx;
        this._aabbHY = this.hy;
        this._aabbHZ = this.hx;
      }
      return;
    }

    const x2 = qx + qx;
    const y2 = qy + qy;
    const z2 = qz + qz;
    const xx = qx * x2;
    const xy = qx * y2;
    const xz = qx * z2;
    const yy = qy * y2;
    const yz = qy * z2;
    const zz = qz * z2;
    const wx = qw * x2;
    const wy = qw * y2;
    const wz = qw * z2;

    const ux = 1 - (yy + zz);
    const uy = xy + wz;
    const uz = xz - wy;
    const vx = xy - wz;
    const vy = 1 - (xx + zz);
    const vz = yz + wx;
    const wX = xz + wy;
    const wY = yz - wx;
    const wZ = 1 - (xx + yy);

    this._ux = ux;
    this._uy = uy;
    this._uz = uz;
    this._vx = vx;
    this._vy = vy;
    this._vz = vz;
    this._wx = wX;
    this._wy = wY;
    this._wz = wZ;

    if (this.isBox) {
      const hx = this.hx;
      const hy = this.hy;
      const hz = this.hz;
      this._aabbHX = Math.abs(ux) * hx + Math.abs(vx) * hy + Math.abs(wX) * hz;
      this._aabbHY = Math.abs(uy) * hx + Math.abs(vy) * hy + Math.abs(wY) * hz;
      this._aabbHZ = Math.abs(uz) * hx + Math.abs(vz) * hy + Math.abs(wZ) * hz;
    } else {
      const r = this.hx;
      const h = this.hy;
      const rx = Math.abs(vx) * h + r * Math.sqrt(Math.max(0, 1 - vx * vx));
      const ry = Math.abs(vy) * h + r * Math.sqrt(Math.max(0, 1 - vy * vy));
      const rz = Math.abs(vz) * h + r * Math.sqrt(Math.max(0, 1 - vz * vz));
      this._aabbHX = rx > r ? rx : r;
      this._aabbHY = ry > h ? ry : h;
      this._aabbHZ = rz > r ? rz : r;
    }
  }

  reset() {
    if (this.movable) {
      this.position.copy(this._homePos);
      this.rotation.copy(this._homeRot);
      this.syncTransform();
    }
    this.velocity.set(0, 0, 0);
    this.spin.set(0, 0, 0);
    this.broken = null;
    this.wear = 0;
    this.jolt = 0;
    this.knock = 0;
    this.quiet = 0;
    this.awake = false;
  }

  /**
   * @internal Its box as the car sees it, so that a point can be ruled out without a call. Writes three rows of
   * [x, y, z, offset, half size] at `at`: a point p in car axes can only touch where |row . p + offset| < half for all of them.
   * @param pose the car's axes in the world, then its position
   */
  seenFrom(pose: Float64Array, out: Float64Array, at: number) {
    const dx = pose[9] - this.position.x;
    const dy = pose[10] - this.position.y;
    const dz = pose[11] - this.position.z;
    // `probeCar` takes a pole as upright whatever its rotation, so for those the world axes serve
    const box = this.isBox;
    for (let k = 0; k < 3; k++, at += 5) {
      const x = box ? (k === 0 ? this._ux : k === 1 ? this._wx : this._vx) : k === 0 ? 1 : 0;
      const y = box ? (k === 0 ? this._uy : k === 1 ? this._wy : this._vy) : k === 2 ? 1 : 0;
      const z = box ? (k === 0 ? this._uz : k === 1 ? this._wz : this._vz) : k === 1 ? 1 : 0;
      out[at] = pose[0] * x + pose[1] * y + pose[2] * z;
      out[at + 1] = pose[3] * x + pose[4] * y + pose[5] * z;
      out[at + 2] = pose[6] * x + pose[7] * y + pose[8] * z;
      out[at + 3] = x * dx + y * dy + z * dz;
      out[at + 4] = (k === 0 ? this.slack : 0) + 1e-6 + (box ? (k === 0 ? this.hx : k === 1 ? this.hz : this.hy) : k === 0 ? this._aabbHX : k === 1 ? this._aabbHZ : this._aabbHY);
    }
  }

  /** Penetration depth of a world point (0 = outside); writes the outward surface normal. */
  probe(point: Vector3, normal: Vector3): number {
    return this.within(point, normal);
  }

  /** The same for the bare shape, whatever a subclass has bent it into */
  private within(point: Vector3, normal: Vector3): number {
    if (this.movable) this.syncTransform();
    const dx = point.x - this.position.x;
    const dy = point.y - this.position.y;
    const dz = point.z - this.position.z;
    if (
      Math.abs(dx) > this._aabbHX + 1e-9 ||
      Math.abs(dy) > this._aabbHY + 1e-9 ||
      Math.abs(dz) > this._aabbHZ + 1e-9
    ) {
      return 0;
    }

    let px: number;
    let py: number;
    let pz: number;
    if (this._yawOnly) {
      px = this._ux * dx + this._uz * dz;
      py = dy;
      pz = this._wx * dx + this._wz * dz;
    } else {
      px = this._ux * dx + this._uy * dy + this._uz * dz;
      py = this._vx * dx + this._vy * dy + this._vz * dz;
      pz = this._wx * dx + this._wy * dy + this._wz * dz;
    }

    if (this.isBox) {
      const ox = this.hx - Math.abs(px);
      if (ox <= 0) return 0;
      const oy = this.hy - Math.abs(py);
      if (oy <= 0) return 0;
      const oz = this.hz - Math.abs(pz);
      if (oz <= 0) return 0;
      if (ox <= oy && ox <= oz) {
        const s = px < 0 ? -1 : 1;
        normal.set(s * this._ux, s * this._uy, s * this._uz);
        return ox;
      }
      if (oz <= oy) {
        const s = pz < 0 ? -1 : 1;
        normal.set(s * this._wx, s * this._wy, s * this._wz);
        return oz;
      }
      const s = py < 0 ? -1 : 1;
      normal.set(s * this._vx, s * this._vy, s * this._vz);
      return oy;
    }

    const rSq = px * px + pz * pz;
    if (rSq >= this.radiusSq) return 0;
    const axial = this.hy - Math.abs(py);
    if (axial <= 0) return 0;
    const r = Math.sqrt(rSq);
    const radial = this.hx - r;
    if (radial <= axial) {
      const lx = r > 1e-6 ? px / r : 1;
      const lz = r > 1e-6 ? pz / r : 0;
      normal.set(
        this._ux * lx + this._wx * lz,
        this._uy * lx + this._wy * lz,
        this._uz * lx + this._wz * lz,
      );
      return radial;
    }
    const s = py < 0 ? -1 : 1;
    normal.set(s * this._vx, s * this._vy, s * this._vz);
    return axial;
  }

  /**
   * Like `probe`, for the car: a pole pushes towards the middle of the car rather than
   * straight out from its own axis, which would part the metal and let the pole through.
   * @param centre nearest point on the car's centre line, world
   */
  probeCar(point: Vector3, centre: Vector3, normal: Vector3): number {
    if (this.isBox) {
      const depth = this.within(point, normal);
      return depth > 0 && this.hx < 0.35 && !this.movable && this._yawOnly ? this.sameSide(point, centre, normal, depth) : depth;
    }
    const dy = point.y - this.position.y;
    if (Math.abs(dy) >= this.hy) return 0;
    const px = point.x - this.position.x;
    const pz = point.z - this.position.z;
    if (px * px + pz * pz >= this.radiusSq) return 0;
    const nx = centre.x - this.position.x;
    const nz = centre.z - this.position.z;
    const lenSq = nx * nx + nz * nz;
    if (lenSq < 0.01) return this.probe(point, normal);
    const invLen = 1 / Math.sqrt(lenSq);
    const ux = nx * invLen;
    const uz = nz * invLen;
    normal.set(ux, 0, uz);
    const along = px * ux + pz * uz;
    const across = px * uz - pz * ux;
    return Math.sqrt(this.radiusSq - across * across) - along;
  }

  /** A fast car gets past the middle of a thin wall, and still has to go back to the side it came from */
  private sameSide(point: Vector3, centre: Vector3, normal: Vector3, depth: number) {
    const side = this._ux * (centre.x - this.position.x) + this._uz * (centre.z - this.position.z);
    // End on, or through one of its ends or over the top
    if (Math.abs(side) < this.hx || Math.abs(normal.x * this._ux + normal.z * this._uz) < 0.5) return depth;
    const s = side < 0 ? -1 : 1;
    normal.set(s * this._ux, 0, s * this._uz);
    return this.hx - s * (this._ux * (point.x - this.position.x) + this._uz * (point.z - this.position.z));
  }

  /** Like `probe`, but always pushes out through the face that `centre` is on. */
  probeFrom(point: Vector3, centre: Vector3, normal: Vector3): number {
    if (!this.isBox) return this.probe(point, normal);
    if (this.movable) this.syncTransform();
    const dx = point.x - this.position.x;
    const dy = point.y - this.position.y;
    const dz = point.z - this.position.z;
    if (
      Math.abs(dx) > this._aabbHX + 1e-9 ||
      Math.abs(dy) > this._aabbHY + 1e-9 ||
      Math.abs(dz) > this._aabbHZ + 1e-9
    ) {
      return 0;
    }

    let px: number;
    let py: number;
    let pz: number;
    let cx: number;
    let cy: number;
    let cz: number;
    const cdx = centre.x - this.position.x;
    const cdy = centre.y - this.position.y;
    const cdz = centre.z - this.position.z;
    if (this._yawOnly) {
      px = this._ux * dx + this._uz * dz;
      py = dy;
      pz = this._wx * dx + this._wz * dz;
      if (Math.abs(px) >= this.hx || Math.abs(py) >= this.hy || Math.abs(pz) >= this.hz) return 0;
      cx = this._ux * cdx + this._uz * cdz;
      cy = cdy;
      cz = this._wx * cdx + this._wz * cdz;
    } else {
      px = this._ux * dx + this._uy * dy + this._uz * dz;
      py = this._vx * dx + this._vy * dy + this._vz * dz;
      pz = this._wx * dx + this._wy * dy + this._wz * dz;
      if (Math.abs(px) >= this.hx || Math.abs(py) >= this.hy || Math.abs(pz) >= this.hz) return 0;
      cx = this._ux * cdx + this._uy * cdy + this._uz * cdz;
      cy = this._vx * cdx + this._vy * cdy + this._vz * cdz;
      cz = this._wx * cdx + this._wy * cdy + this._wz * cdz;
    }

    const mx = Math.abs(cx) - this.hx;
    const my = Math.abs(cy) - this.hy;
    const mz = Math.abs(cz) - this.hz;
    if (my > mx && my >= mz) {
      const s = cy < 0 ? -1 : 1;
      normal.set(s * this._vx, s * this._vy, s * this._vz);
      return this.hy - s * py;
    }
    if (mz > mx && mz > my) {
      const s = cz < 0 ? -1 : 1;
      normal.set(s * this._wx, s * this._wy, s * this._wz);
      return this.hz - s * pz;
    }
    const s = cx < 0 ? -1 : 1;
    normal.set(s * this._ux, s * this._uy, s * this._uz);
    return this.hx - s * px;
  }

  /**
   * All that the car pushed with in one step has been added up.
   * @param load N
   * @returns kg that the car has just set in motion
   */
  struck(load: number, by: Vector3, _dt: number): number {
    if (load > this.jolt) this.jolt = load;
    if (load > this.breakForce * (1 - this.wear)) this.broken = by.clone();
    return 0;
  }

  velocityAt(point: Vector3, out?: Vector3) {
    const res = out ?? new Vector3();
    const rx = point.x - this.position.x;
    const ry = point.y - this.position.y;
    const rz = point.z - this.position.z;
    const sx = this.spin.x;
    const sy = this.spin.y;
    const sz = this.spin.z;
    return res.set(
      sy * rz - sz * ry + this.velocity.x,
      sz * rx - sx * rz + this.velocity.y,
      sx * ry - sy * rx + this.velocity.z,
    );
  }

  /** The energy of the push that comes next, J. Only for things that crumble. */
  take(_joules: number) {}

  pushScalar(fx: number, fy: number, fz: number, px: number, py: number, pz: number, dt: number) {
    if (!this.movable) return;
    this.awake = true;
    this.quiet = 0;
    const invM = dt / this.mass;
    this.velocity.x += fx * invM;
    this.velocity.y += fy * invM;
    this.velocity.z += fz * invM;
    const rx = px - this.position.x;
    const ry = py - this.position.y;
    const rz = pz - this.position.z;
    const invI = dt / this.inertia;
    this.spin.x += (ry * fz - rz * fy) * invI;
    this.spin.y += (rz * fx - rx * fz) * invI;
    this.spin.z += (rx * fy - ry * fx) * invI;
  }

  /** Points that touch the ground and other things, world; returns how many */
  protected fillCorners(out: Vector3[]): number {
    this.syncTransform();
    const ux = this._ux * this.hx;
    const uy = this._uy * this.hx;
    const uz = this._uz * this.hx;
    const vx = this._vx * this.hy;
    const vy = this._vy * this.hy;
    const vz = this._vz * this.hy;
    const wx = this._wx * this.hz;
    const wy = this._wy * this.hz;
    const wz = this._wz * this.hz;
    const px = this.position.x;
    const py = this.position.y;
    const pz = this.position.z;
    for (let i = 0; i < 8; i++) {
      const sx = i & 1 ? 1 : -1;
      const sy = i & 2 ? 1 : -1;
      const sz = i & 4 ? 1 : -1;
      out[i].set(
        px + sx * ux + sy * vx + sz * wx,
        py + sx * uy + sy * vy + sz * wy,
        pz + sx * uz + sy * vz + sz * wz,
      );
    }
    return 8;
  }

  /** Tumble under gravity, resting on its corners and bumping into `others`. */
  step(ground: Ground, others: Obstacle[], dt: number) {
    if (!this._awake) return;
    this.velocity.y -= G * dt;
    const mass = this.mass;
    const k = mass * 1500;
    const c = mass * 14;
    const maxPush = mass * 400;
    const invM = dt / mass;
    const invI = dt / this.inertia;
    const quiet = this.quiet;
    const count = this.fillCorners(_stepCorners);
    const pos = this.position;
    // Most neighbours are out of reach of all corners
    let otherLen = 0;
    for (let i = 0; i < others.length; i++) {
      const o = others[i];
      const room = o.slack + 1e-6;
      if (o.movable) o.syncTransform();
      if (
        !o.broken &&
        Math.abs(o.position.x - pos.x) < o._aabbHX + this._aabbHX + room &&
        Math.abs(o.position.y - pos.y) < o._aabbHY + this._aabbHY + room &&
        Math.abs(o.position.z - pos.z) < o._aabbHZ + this._aabbHZ + room
      ) _stepOthers[otherLen++] = o;
    }

    for (let ci = 0; ci < count; ci++) {
      const p = _stepCorners[ci];
      // Slightly inside the corner, so faces that line up exactly still meet
      _stepInner.set(
        p.x + (pos.x - p.x) * 0.04,
        p.y + (pos.y - p.y) * 0.04,
        p.z + (pos.z - p.z) * 0.04,
      );
      for (let oi = 0; oi < otherLen; oi++) {
        const o = _stepOthers[oi];
        const depth = o.probeFrom(_stepInner, pos, _stepNormal);
        if (depth <= 0) continue;
        const light = mass < o.mass ? mass : o.mass;
        this.velocityAt(p, _stepVel);
        o.velocityAt(p, _stepOtherVel);
        const vn =
          (_stepVel.x - _stepOtherVel.x) * _stepNormal.x +
          (_stepVel.y - _stepOtherVel.y) * _stepNormal.y +
          (_stepVel.z - _stepOtherVel.z) * _stepNormal.z;
        if (-vn > this.knock) this.knock = -vn;
        const mag = clamp(light * (1500 * depth - 14 * vn), 0, light * 400);
        const fx = _stepNormal.x * mag;
        const fy = _stepNormal.y * mag;
        const fz = _stepNormal.z * mag;
        this.pushScalar(fx, fy, fz, p.x, p.y, p.z, dt);
        // Do not let two objects at rest against each other keep waking up
        if (o._awake || vn < -0.2) o.pushScalar(-fx, -fy, -fz, p.x, p.y, p.z, dt);
      }

      const depth = levelOf(ground, p.x, p.z, p.y, _stepGround) - p.y;
      if (depth <= 0) continue;
      this.velocityAt(p, _stepVel);
      if (-_stepVel.y > this.knock) this.knock = -_stepVel.y;
      const push = clamp(k * depth - c * _stepVel.y, 0, maxPush);
      const hSpeed = Math.sqrt(_stepVel.x * _stepVel.x + _stepVel.z * _stepVel.z);
      const slide = hSpeed > 0.3 ? hSpeed : 0.3;
      const drag = (-0.55 * push) / slide;
      const fx = _stepVel.x * drag;
      const fz = _stepVel.z * drag;
      this.velocity.x += fx * invM;
      this.velocity.y += push * invM;
      this.velocity.z += fz * invM;
      const rx = p.x - pos.x;
      const ry = p.y - pos.y;
      const rz = p.z - pos.z;
      this.spin.x += (ry * fz - rz * push) * invI;
      this.spin.y += (rz * fx - rx * fz) * invI;
      this.spin.z += (rx * push - ry * fx) * invI;
    }

    const w = this.spin;
    w.multiplyScalar(1 - 0.4 * dt).clampLength(0, this.maxSpin);
    if (this.rollingLoss) {
      const len = w.length();
      if (len > 0) {
        const nextLen = len - this.rollingLoss * dt;
        w.multiplyScalar(nextLen > 0 ? nextLen / len : 0);
      }
    }
    if (this.airDrag) {
      this.velocity.divideScalar(1 + this.airDrag * this.velocity.length() * dt);
    }
    pos.x += this.velocity.x * dt;
    pos.y += this.velocity.y * dt;
    pos.z += this.velocity.z * dt;

    const q = this.rotation;
    const ax = w.x * dt * 0.5;
    const ay = w.y * dt * 0.5;
    const az = w.z * dt * 0.5;
    const qx = q.x;
    const qy = q.y;
    const qz = q.z;
    const qw = q.w;
    const nqx = ax * qw + qx + ay * qz - az * qy;
    const nqy = ay * qw + qy + az * qx - ax * qz;
    const nqz = az * qw + qz + ax * qy - ay * qx;
    const nqw = qw - ax * qx - ay * qy - az * qz;
    const qLen = Math.sqrt(nqx * nqx + nqy * nqy + nqz * nqz + nqw * nqw);
    const invQ = qLen > 0 ? 1 / qLen : 1;
    q.set(nqx * invQ, nqy * invQ, nqz * invQ, nqw * invQ);
    this.syncTransform();

    this.quiet = this.velocity.length() + w.length() * 0.5 < 0.12 ? quiet + dt : 0;
    if (this.quiet > 0.6) {
      this.awake = false;
      this.velocity.set(0, 0, 0);
      w.set(0, 0, 0);
    }
  }
}

/** What was fixed at `at` until something hit it: from now on it lies about, as solid as before */
export function loosened(at: Vector3, heading: number, half: Vector3, mass: number, hit: Vector3, matter: Matter = 'metal') {
  const body = new Obstacle({ kind: 'box', half }, at, { heading, mass, matter });
  const speed = Math.sqrt(hit.x * hit.x + hit.z * hit.z);
  body.velocity.set(hit.x * 0.8, Math.min(2, 0.4 + speed * 0.05), hit.z * 0.8);
  // Hit low down, it goes over backwards
  body.spin.set(hit.z, 0, -hit.x).multiplyScalar(-0.12);
  body.heft = mass * 0.6;
  body.awake = true;
  return body;
}

/** More than this many on the move at once are a crowd */
const CROWD = 8;
const REMOVED_SENTINEL = new Vector3();
const MAX_DENSE_CELLS = 262_144;
const SPARSE_BIAS = 0x2000000;
const SPARSE_STRIDE = 0x4000000;

/** All obstacles of a map. Like `Ground`, this is what the car sees of the world. */
export class ObstacleSet {
  private sinceSearch = 0;
  private searchEpoch = 1;
  private indexedCount = 0;

  // Compact flat CSR 2D uniform grid (adaptive 8 m or 16 m cells for tight candidate counts)
  private dense = true;
  private invCell = 1 / 8;
  private minCx = 0;
  private maxCx = -1;
  private minCz = 0;
  private maxCz = -1;
  private cols = 0;
  private cellOffsets = new Int32Array(0);
  private cellIdx = new Int32Array(0);

  // Contiguous SoA coordinates for L1-friendly distance reject before dereferencing JS Obstacle objects
  private itemX = new Float64Array(0);
  private itemZ = new Float64Array(0);
  private itemReach = new Float64Array(0);
  private itemDynamic = new Uint8Array(0);

  // Sparse integer-keyed fallback if obstacles span extreme coordinates
  private sparseGrid: Map<number, number[]> | null = null;

  // Stamped dedup array (zero Set allocations)
  private stamp = new Uint32Array(0);
  private queryStamp = 0;

  // Active/moved movable tracking: sleeping parked cars live in the CSR grid for O(1) lookup!
  private readonly movedMovables: Obstacle[] = [];
  private readonly awakeMovables: Obstacle[] = [];
  private readonly untrackedMovables: Obstacle[] = [];

  constructor(readonly items: Obstacle[] = []) {}

  /** Whatever was still on the move after the last step. The list itself, not a copy. */
  get moving(): readonly Obstacle[] {
    return this.awakeMovables;
  }

  /** @internal Called when an owned Obstacle changes `awake`. */
  _onAwakeChange(o: Obstacle, awake: boolean) {
    if (!o.movable) return;
    if (awake) {
      if (!o._moved) {
        o._moved = true;
        this.movedMovables.push(o);
      }
      if (!o._inAwakeList) {
        o._inAwakeList = true;
        this.awakeMovables.push(o);
      }
    }
  }

  /** Build flat CSR spatial index for all items. Runs once on first query (or if items changed). */
  private rebuild() {
    const items = this.items;
    const n = items.length;
    this.indexedCount = n;
    this.untrackedMovables.length = 0;

    if (n === 0) {
      this.dense = true;
      this.maxCx = -1;
      this.maxCz = -1;
      this.cols = 0;
      this.cellOffsets = new Int32Array(0);
      this.cellIdx = new Int32Array(0);
      this.sparseGrid = null;
      return;
    }

    if (this.stamp.length < n) {
      this.stamp = new Uint32Array(n);
      this.queryStamp = 0;
    }
    if (this.itemX.length < n) {
      this.itemX = new Float64Array(n);
      this.itemZ = new Float64Array(n);
      this.itemReach = new Float64Array(n);
      this.itemDynamic = new Uint8Array(n);
    }
    const itemX = this.itemX;
    const itemZ = this.itemZ;
    const itemReach = this.itemReach;
    const itemDynamic = this.itemDynamic;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let gridCount = 0;

    for (let i = 0; i < n; i++) {
      const o = items[i];
      if (o.movable) {
        if (o._owner === null) {
          o._owner = this;
          const shifted =
            o.awake ||
            o.position.x !== o._homePos.x ||
            o.position.z !== o._homePos.z;
          if (shifted && !o._moved) {
            o._moved = true;
            this.movedMovables.push(o);
          }
          if (o.awake && !o._inAwakeList) {
            o._inAwakeList = true;
            this.awakeMovables.push(o);
          }
        } else if (o._owner !== this) {
          this.untrackedMovables.push(o);
          itemDynamic[i] = 2; // skipped in grid
          continue;
        }
      }
      const p = o.movable ? o._homePos : o.position;
      const r = o.reach;
      itemX[i] = p.x;
      itemZ[i] = p.z;
      itemReach[i] = r;
      itemDynamic[i] = o.movable || o.yields ? 1 : 0;
      const lx = p.x - r;
      const hx = p.x + r;
      const lz = p.z - r;
      const hz = p.z + r;
      if (lx < minX) minX = lx;
      if (hx > maxX) maxX = hx;
      if (lz < minZ) minZ = lz;
      if (hz > maxZ) maxZ = hz;
      gridCount++;
    }

    if (gridCount === 0) {
      this.dense = true;
      this.maxCx = -1;
      this.maxCz = -1;
      this.cols = 0;
      this.sparseGrid = null;
      return;
    }

    // Choose 8 m cells for normal maps (<= 4 km span -> 4x tighter buckets), else 16 m cells, else sparse
    let invCell = 1 / 8;
    let minCx = Math.floor(minX * invCell);
    let maxCx = Math.floor(maxX * invCell);
    let minCz = Math.floor(minZ * invCell);
    let maxCz = Math.floor(maxZ * invCell);
    let cols = maxCx - minCx + 1;
    let rows = maxCz - minCz + 1;
    let numCells = cols * rows;
    if (numCells <= 0 || numCells > MAX_DENSE_CELLS) {
      invCell = 1 / 16;
      minCx = Math.floor(minX * invCell);
      maxCx = Math.floor(maxX * invCell);
      minCz = Math.floor(minZ * invCell);
      maxCz = Math.floor(maxZ * invCell);
      cols = maxCx - minCx + 1;
      rows = maxCz - minCz + 1;
      numCells = cols * rows;
    }
    this.invCell = invCell;

    if (numCells > 0 && numCells <= MAX_DENSE_CELLS) {
      this.dense = true;
      this.sparseGrid = null;
      this.minCx = minCx;
      this.maxCx = maxCx;
      this.minCz = minCz;
      this.maxCz = maxCz;
      this.cols = cols;

      const offsets = new Int32Array(numCells + 1);
      // Pass 1: count refs per cell
      for (let i = 0; i < n; i++) {
        if (itemDynamic[i] === 2) continue;
        const px = itemX[i];
        const pz = itemZ[i];
        const r = itemReach[i];
        const x0 = Math.floor((px - r) * invCell) - minCx;
        const x1 = Math.floor((px + r) * invCell) - minCx;
        const z0 = Math.floor((pz - r) * invCell) - minCz;
        const z1 = Math.floor((pz + r) * invCell) - minCz;
        for (let cz = z0; cz <= z1; cz++) {
          const rowBase = cz * cols + 1;
          for (let cx = x0; cx <= x1; cx++) {
            offsets[rowBase + cx]++;
          }
        }
      }
      // Prefix sum
      for (let c = 1; c <= numCells; c++) offsets[c] += offsets[c - 1];
      const totalRefs = offsets[numCells];
      const cellIdx = new Int32Array(totalRefs);
      const cursor = offsets.slice(0, numCells);

      // Pass 2: scatter into CSR arrays
      for (let i = 0; i < n; i++) {
        if (itemDynamic[i] === 2) continue;
        const px = itemX[i];
        const pz = itemZ[i];
        const r = itemReach[i];
        const x0 = Math.floor((px - r) * invCell) - minCx;
        const x1 = Math.floor((px + r) * invCell) - minCx;
        const z0 = Math.floor((pz - r) * invCell) - minCz;
        const z1 = Math.floor((pz + r) * invCell) - minCz;
        for (let cz = z0; cz <= z1; cz++) {
          const rowBase = cz * cols;
          for (let cx = x0; cx <= x1; cx++) {
            cellIdx[cursor[rowBase + cx]++] = i;
          }
        }
      }

      this.cellOffsets = offsets;
      this.cellIdx = cellIdx;
    } else {
      // Sparse integer-keyed fallback (no string allocation)
      this.dense = false;
      const grid = new Map<number, number[]>();
      for (let i = 0; i < n; i++) {
        if (itemDynamic[i] === 2) continue;
        const px = itemX[i];
        const pz = itemZ[i];
        const r = itemReach[i];
        const x0 = Math.floor((px - r) * invCell);
        const x1 = Math.floor((px + r) * invCell);
        const z0 = Math.floor((pz - r) * invCell);
        const z1 = Math.floor((pz + r) * invCell);
        for (let cz = z0; cz <= z1; cz++) {
          for (let cx = x0; cx <= x1; cx++) {
            const key = (cx + SPARSE_BIAS) * SPARSE_STRIDE + (cz + SPARSE_BIAS);
            let bucket = grid.get(key);
            if (!bucket) {
              bucket = [];
              grid.set(key, bucket);
            }
            bucket.push(i);
          }
        }
      }
      this.sparseGrid = grid;
    }
  }

  /**
   * Fill `out` with all unbroken obstacles within `range` of `(px, pz)` (excluding `exclude` if given).
   * Zero heap allocations!
   */
  nearInto(px: number, pz: number, range: number, out: Obstacle[], exclude?: Obstacle): Obstacle[] {
    if (this.indexedCount !== this.items.length) this.rebuild();
    let count = 0;
    const n = this.items.length;
    if (n === 0) {
      out.length = 0;
      return out;
    }

    const invCell = this.invCell;
    const qx0 = Math.floor((px - range) * invCell);
    const qx1 = Math.floor((px + range) * invCell);
    const qz0 = Math.floor((pz - range) * invCell);
    const qz1 = Math.floor((pz + range) * invCell);
    const itemX = this.itemX;
    const itemZ = this.itemZ;
    const itemReach = this.itemReach;
    const itemDynamic = this.itemDynamic;
    const items = this.items;

    if (this.dense) {
      const x0 = qx0 > this.minCx ? qx0 : this.minCx;
      const x1 = qx1 < this.maxCx ? qx1 : this.maxCx;
      const z0 = qz0 > this.minCz ? qz0 : this.minCz;
      const z1 = qz1 < this.maxCz ? qz1 : this.maxCz;
      if (x0 <= x1 && z0 <= z1) {
        const minCx = this.minCx;
        const minCz = this.minCz;
        const cols = this.cols;
        const offsets = this.cellOffsets;
        const cellIdx = this.cellIdx;
        if (x0 === x1 && z0 === z1) {
          // Single-cell fast path: each obstacle appears at most once per cell, so skip seenStamp completely!
          const cell = (z0 - minCz) * cols + (x0 - minCx);
          const start = offsets[cell];
          const end = offsets[cell + 1];
          for (let k = start; k < end; k++) {
            const id = cellIdx[k];
            if (itemDynamic[id] === 0) {
              const dx = itemX[id] - px;
              const dz = itemZ[id] - pz;
              const r = range + itemReach[id];
              if (dx * dx + dz * dz >= r * r) continue;
              const o = items[id];
              if (o !== exclude && !o.broken) out[count++] = o;
            } else {
              const o = items[id];
              if (o === exclude || o.broken || o._moved) continue;
              const dx = o.position.x - px;
              const dz = o.position.z - pz;
              const r = range + o.reach;
              if (dx * dx + dz * dz < r * r) out[count++] = o;
            }
          }
        } else {
          let q = (this.queryStamp + 1) >>> 0;
          if (q === 0) {
            this.stamp.fill(0);
            q = 1;
          }
          this.queryStamp = q;
          const stamp = this.stamp;
          for (let cz = z0; cz <= z1; cz++) {
            const rowBase = (cz - minCz) * cols - minCx;
            for (let cx = x0; cx <= x1; cx++) {
              const cell = rowBase + cx;
              const start = offsets[cell];
              const end = offsets[cell + 1];
              for (let k = start; k < end; k++) {
                const id = cellIdx[k];
                if (stamp[id] === q) continue;
                stamp[id] = q;
                if (itemDynamic[id] === 0) {
                  const dx = itemX[id] - px;
                  const dz = itemZ[id] - pz;
                  const r = range + itemReach[id];
                  if (dx * dx + dz * dz >= r * r) continue;
                  const o = items[id];
                  if (o !== exclude && !o.broken) out[count++] = o;
                } else {
                  const o = items[id];
                  if (o === exclude || o.broken || o._moved) continue;
                  const dx = o.position.x - px;
                  const dz = o.position.z - pz;
                  const r = range + o.reach;
                  if (dx * dx + dz * dz < r * r) out[count++] = o;
                }
              }
            }
          }
        }
      }
    } else if (this.sparseGrid) {
      let q = (this.queryStamp + 1) >>> 0;
      if (q === 0) {
        this.stamp.fill(0);
        q = 1;
      }
      this.queryStamp = q;
      const stamp = this.stamp;
      const grid = this.sparseGrid;
      for (let cz = qz0; cz <= qz1; cz++) {
        for (let cx = qx0; cx <= qx1; cx++) {
          const bucket = grid.get((cx + SPARSE_BIAS) * SPARSE_STRIDE + (cz + SPARSE_BIAS));
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const id = bucket[k];
            if (stamp[id] === q) continue;
            stamp[id] = q;
            const o = items[id];
            if (o === exclude || o.broken || o._moved) continue;
            const dx = o.position.x - px;
            const dz = o.position.z - pz;
            const r = range + o.reach;
            if (dx * dx + dz * dz < r * r) out[count++] = o;
          }
        }
      }
    }

    const moved = this.movedMovables;
    for (let i = 0; i < moved.length; i++) {
      const o = moved[i];
      if (o === exclude || o.broken) continue;
      const dx = o.position.x - px;
      const dz = o.position.z - pz;
      const r = range + o.reach;
      if (dx * dx + dz * dz < r * r) out[count++] = o;
    }

    const untracked = this.untrackedMovables;
    for (let i = 0; i < untracked.length; i++) {
      const o = untracked[i];
      if (o === exclude || o.broken) continue;
      const dx = o.position.x - px;
      const dz = o.position.z - pz;
      const r = range + o.reach;
      if (dx * dx + dz * dz < r * r) out[count++] = o;
    }

    out.length = count;
    return out;
  }

  /** Something new that moves, until it is removed or the map starts over. Cheaper than adding to `items`. */
  add(o: Obstacle) {
    o._owner = this;
    o._moved = true;
    this.movedMovables.push(o);
    if (o.awake) this._onAwakeChange(o, true);
    else o.awake = true;
  }

  remove(o: Obstacle) {
    o._owner = null;
    o.awake = false;
    const mi = this.movedMovables.indexOf(o);
    if (mi >= 0) this.movedMovables.splice(mi, 1);
    const ai = this.awakeMovables.indexOf(o);
    if (ai >= 0) this.awakeMovables.splice(ai, 1);
    o.broken = REMOVED_SENTINEL; // for whoever still has it on a list
  }

  near(p: Vector3, range: number): Obstacle[] {
    return this.nearInto(p.x, p.z, range, []);
  }

  step(ground: Ground, dt: number) {
    if (this.indexedCount !== this.items.length) this.rebuild();
    if (this.sinceSearch-- <= 0) {
      this.sinceSearch = 25;
      this.searchEpoch++;
    }

    const awake = this.awakeMovables;
    const untracked = this.untrackedMovables;
    if (awake.length === 0 && untracked.length === 0) return;

    const epoch = this.searchEpoch, crowded = awake.length > CROWD;
    let write = 0;
    for (let i = 0; i < awake.length; i++) {
      const o = awake[i];
      if (!o.awake) {
        o._inAwakeList = false;
        continue;
      }
      let time = dt;
      if (o.coarse) {
        time += o._owed;
        o._owed = 0;
        if (crowded && time < 1.5 * dt) {
          o._owed = time;
          awake[write++] = o;
          continue;
        }
      }
      let others = o._neighbours;
      if (!others) {
        others = [];
        o._neighbours = others;
      }
      if (o._neighbourEpoch !== epoch) {
        o._neighbourEpoch = epoch;
        this.nearInto(o.position.x, o.position.z, o.reach + 1.5, others, o);
      }
      o.step(ground, others, time);
      if (o.awake) {
        awake[write++] = o;
      } else {
        o._inAwakeList = false;
      }
    }
    awake.length = write;

    for (let i = 0; i < untracked.length; i++) {
      const o = untracked[i];
      if (!o.awake) continue;
      let others = o._neighbours;
      if (!others) {
        others = [];
        o._neighbours = others;
      }
      if (o._neighbourEpoch !== epoch) {
        o._neighbourEpoch = epoch;
        this.nearInto(o.position.x, o.position.z, o.reach + 1.5, others, o);
      }
      o.step(ground, others, dt);
    }
  }

  reset() {
    const items = this.items;
    for (let i = 0; i < items.length; i++) {
      const o = items[i];
      o.reset();
      o._moved = false;
      o._inAwakeList = false;
      o._neighbourEpoch = 0;
    }
    this.awakeMovables.length = 0;
    this.movedMovables.length = 0;
    this.searchEpoch++;
  }
}
