import { Quaternion, Vector3 } from 'three';
import { createGroundSample, levelOf, type Ground } from '../physics/ground';
import type { Obstacle, ObstacleSet } from '../physics/obstacles';
import { Contact, type CarShape } from './carShape';
import type { Hull } from './fracture';

/**
 * Small solid pieces that nobody but themselves feels: they fall, tumble, knock against the ground, walls, the car and each other, and come to
 * rest on the very points they are drawn with. Contacts are solved as impulses, so what lies still really does, and then costs nothing.
 */

export interface Stuff {
  /** kg/m³ */
  density: number;
  /** Share of its speed it hops back up with from a hard road, and friction */
  bounce: number;
  grip: number;
  /** A wheel that rolls over it breaks it */
  brittle?: boolean;
  /** A sheet: the air holds it up flat on, and turns it over */
  sheet?: boolean;
}

/** One moves this far at most between two looks at what is in its way, as a share of its size, and in this many steps */
const STRIDE = 0.9;
const MOST = 5;
const STEP = 1 / 120;
const ROUNDS = 5;
/** Contacts of one piece at once */
const TOUCHES = 24;
/** What it may sink in, m: it keeps contacts alive from one step to the next */
const SLOP = 0.0008;
/** Slower than this it does not bounce, m/s */
const SOFTLY = 0.35;
/** Deeper in the car than this there is no way out for it, m */
const BURIED = 0.025;
/** So slow for so long, and it lies: m/s, rad/s, s */
const [IDLE, IDLE_SPIN, RESTS] = [0.06, 0.7, 0.22];
const ROCKS = 3;
const AIR = 1.2;
/** Share of their friction that is left on smooth bodywork. Nothing lies on it for long unless it is level. */
const SLICK = 0.3;

/** One contact: normal, arm, how deep, speed of what it touches, gives back, grip, share of the mass, push so far, friction so far (3) */
const SIZE = 18;
const _c = new Float64Array(TOUCHES * SIZE);
const _r = new Float64Array(9);
/** Nearer than this to the car it touches it, m */
const TOUCHING = 0.001;
const _p = new Vector3(), _n = new Vector3(), _v = new Vector3(), _was = new Vector3(), _on = new Vector3(), _before = new Vector3(), _q = new Quaternion();
/** Of a car that stands; not 0, which is the ground */
const STILL = new Vector3(0, 1e-9, 0);
const _ground = createGroundSample(), _scratch = createGroundSample();
const _contact = new Contact();

export class Piece {
  readonly position = new Vector3();
  readonly rotation = new Quaternion();
  readonly velocity = new Vector3();
  /** World axes, rad/s */
  readonly spin = new Vector3();
  /** How it is stretched from the way it is drawn */
  readonly scale = new Vector3(1, 1, 1);
  hull!: Hull;
  stuff!: Stuff;
  mass = 1;
  /** 1 / inertia about its own axes */
  readonly eases = new Vector3();
  /** Farthest point from its middle, m, and its thinnest */
  reach = 0;
  thin = 0;
  awake = false;
  used = false;
  still = 0;
  rocks = 0;
  /** Rolled over: whoever owns it makes it smaller */
  crushed = false;
  /** The car has come down on it so far that it is inside: whoever owns it takes it away */
  buried = false;
  /** Touched something in the last step, and the ground under it is soft */
  rests = false;
  soft = false;
  /** How far something heavy has pressed it into that, m */
  sunk = 0;
  /** What it lies on or against, as that may go away */
  on?: Obstacle;
  /** Height of the ground under its middle */
  floor = 0;
  /** Which way that faces */
  readonly up = new Vector3(0, 1, 0);
  readonly near: Obstacle[] = [];

  /** What it is a copy of, what it is made of and how it is stretched */
  form(hull: Hull, stuff: Stuff, scale: Vector3) {
    this.hull = hull;
    this.stuff = stuff;
    this.scale.copy(scale);
    const { x, y, z } = scale, m = hull.moments;
    this.mass = Math.max(1e-6, stuff.density * hull.volume * x * y * z);
    const [a, b, c] = [m[0] * x * x, m[1] * y * y, m[2] * z * z], all = (a + b + c) * 0.08;
    // Needles would spin about their length at any touch
    this.eases.set(1 / (this.mass * (b + c + all)), 1 / (this.mass * (a + c + all)), 1 / (this.mass * (a + b + all)));
    let far = 0, low = Infinity, high = -Infinity;
    for (let i = 0; i < hull.points.length; i += 3) {
      const [px, py, pz] = [hull.points[i] * x, hull.points[i + 1] * y, hull.points[i + 2] * z];
      far = Math.max(far, px * px + py * py + pz * pz);
      low = Math.min(low, py);
      high = Math.max(high, py);
    }
    this.reach = Math.sqrt(far);
    this.thin = high - low;
  }

  /** Lowest of its points, world */
  lowest() {
    const { points } = this.hull, { scale, rotation } = this;
    let low = Infinity;
    for (let i = 0; i < points.length; i += 3) low = Math.min(low, _p.set(points[i] * scale.x, points[i + 1] * scale.y, points[i + 2] * scale.z).applyQuaternion(rotation).y);
    return this.position.y + low;
  }
}

/** Everything the pieces of one kind of place may run into, and the solver they share */
export class Rigid {
  /** All there are, and those with an inside, which others can lie on */
  private readonly pieces: Piece[] = [];
  private readonly solid: Piece[] = [];
  private count = 0;
  private h = STEP;
  shape?: CarShape;

  constructor(private readonly ground: Ground, private readonly obstacles: ObstacleSet) {}

  add(o: Piece, solid: boolean) {
    this.pieces.push(o);
    if (solid) this.solid.push(o);
  }

  /**
   * Where something new starts there may already be something: out of the ground, of walls and of the car with it. Where the car is pressed
   * against a wall there is no room between the two: it comes out where it is squeezed to, along the wall.
   * @returns whether there is a place for it
   */
  settle(o: Piece) {
    const { position: p, velocity: v, reach } = o, { shape } = this;
    this.obstacles.nearInto(p.x, p.z, reach + 3, o.near);
    for (let round = 0; round < 12; round++) {
      const g = this.ground.sample(p.x, p.z, _ground);
      o.floor = g.height;
      o.up.copy(g.normal);
      if (p.y < g.height + reach) p.y = g.height + reach;
      let wall = false;
      for (const b of o.near) {
        // Back to the side the car is on, not through to the other one
        const deep = shape ? b.probeFrom(p, shape.car.position, _n) : b.probe(p, _n);
        if (deep > 0) { p.addScaledVector(_n, deep + o.thin); _was.copy(_n); wall = true; }
      }
      const car = shape !== undefined && shape.free(p, reach * 0.8) > 0;
      if (!wall && !car) {
        // The nose of the car may already be through a thin wall, but nothing comes out behind that
        if (!shape || p.distanceToSquared(shape.car.position) > (shape.reach + 0.5) ** 2 || !this.barred(o, shape.car.position, p)) return true;
        p.copy(_on);
      }
      if (!wall || !car || round < 1) continue;
      _v.copy(v).addScaledVector(_was, -v.dot(_was));
      if (_v.y < 0) _v.y = 0;
      if (_v.lengthSq() < 0.01) _v.copy(o.up);
      p.addScaledVector(_v.normalize(), 0.15);
    }
    return false;
  }

  /** Whether something fixed stands between two points, at most the last metre of the way. Then `_on` is where it stops, on the side of `from`. */
  private barred(o: Piece, from: Vector3, to: Vector3) {
    const x = to.x - from.x, y = to.y - from.y, z = to.z - from.z, far = Math.sqrt(x * x + y * y + z * z);
    const steps = Math.ceil(far / 0.1), low = o.floor + 0.01;
    for (let k = Math.max(0, steps - 10); k <= steps; k++) {
      const s = steps ? k / steps : 1;
      _on.set(from.x + x * s, Math.max(from.y + y * s, low), from.z + z * s);
      for (let i = 0; i < o.near.length; i++) {
        const b = o.near[i];
        if (b.movable || b.broken) continue;
        const deep = b.probeFrom(_on, from, _n);
        if (deep > 0) { _on.addScaledVector(_n, deep + SLOP); return true; }
      }
    }
    return false;
  }

  /** @param dt s since the last picture. @param search whether to look anew for what stands around. @returns whether it has moved */
  move(o: Piece, dt: number, search: boolean) {
    const { shape } = this;
    if (!o.awake) {
      const { on } = o;
      if (!(on && (on.awake || on.broken)) && !(shape && this.disturbed(o, dt))) return false;
      // The next contact tells whether it still lies on that
      o.on = undefined;
      this.rouse(o.position, o.reach);
      search = true;
    }
    if (search) this.obstacles.nearInto(o.position.x, o.position.z, o.reach + 2, o.near);
    const fast = o.velocity.length();
    // Small ones are off again before a coarse step has seen what they hit
    const steps = Math.min(MOST, Math.max(1, Math.ceil(dt / STEP - 0.01), Math.ceil((fast * dt) / Math.max(STRIDE * o.reach, 0.05))));
    const h = dt / steps;
    for (let s = 0; s < steps && o.awake; s++) this.step(o, h, s * h - dt);
    return true;
  }

  /** Whatever may have been lying on something here has to find out whether it still does */
  rouse(at: Vector3, reach: number) {
    for (const o of this.pieces) if (o.used && !o.awake && o.position.distanceToSquared(at) < (o.reach + reach) ** 2) {
      o.awake = true;
      o.still = o.rocks = 0;
    }
  }

  /** The car comes near something that lies */
  private disturbed(o: Piece, dt: number) {
    const { car, reach, stands } = this.shape!;
    const far = reach + o.reach + 0.05;
    if (stands || o.position.distanceToSquared(car.position) > far * far) return false;
    _was.copy(o.position);
    const hits = this.shape!.hit(_was, o.position, -dt, 0, _contact, o.reach * 0.7);
    return hits || this.shape!.near(o.position, _contact) < o.reach;
  }

  /** @param at s from now, less than 0, when the step begins */
  private step(o: Piece, h: number, at: number) {
    const { position: p, velocity: v, spin: w, rotation: q, scale, hull } = o;
    this.h = h;
    v.y -= 9.81 * h;
    this.blow(o, h);
    const { x, y, z, w: s } = q, r = _r;
    r[0] = 1 - 2 * (y * y + z * z); r[1] = 2 * (x * y + s * z); r[2] = 2 * (x * z - s * y);
    r[3] = 2 * (x * y - s * z); r[4] = 1 - 2 * (x * x + z * z); r[5] = 2 * (y * z + s * x);
    r[6] = 2 * (x * z + s * y); r[7] = 2 * (y * z - s * x); r[8] = 1 - 2 * (x * x + y * y);

    this.count = 0;
    const pace = v.length() * h + w.length() * o.reach * h, reach = o.reach + pace;
    const g = this.ground.sample(p.x, p.z, _ground);
    o.floor = g.height;
    o.up.copy(g.normal);
    const low = p.y - g.height < reach + 0.35 * o.reach + 0.02;
    if (low) o.soft = g.kind === 'grass' || g.kind === 'dirt' || g.soil !== undefined;
    const lean = low ? 1 / g.normal.y : 1, slopeX = g.normal.x * lean, slopeZ = g.normal.z * lean;
    const { near } = o, { shape } = this;
    let others = 0;
    for (let i = 0; i < near.length; i++) {
      const b = near[i];
      if (!b.broken && b.position.distanceToSquared(p) < (b.reach + reach) ** 2) others++;
    }
    const stands = shape !== undefined && shape.stands, from = stands ? 0 : at, to = stands ? 0 : at + h;
    let car = false, clear = 0;
    _before.copy(p);
    if (shape && p.distanceToSquared(shape.car.position) < (shape.reach + reach + 0.3) ** 2) {
      // What the car runs into at speed is hit at its front and not found somewhere inside later
      _was.copy(p);
      _p.copy(p).addScaledVector(v, h);
      // but what merely lies on it is held by its own corners
      if (shape.hit(_was, _p, from, to, _contact, o.thin * 0.5) && _v.subVectors(v, _contact.velocity).dot(_contact.normal) < -SOFTLY) {
        p.copy(_contact.point);
        this.touch(o, _contact.normal, -_contact.normal.x * o.thin * 0.5, -_contact.normal.y * o.thin * 0.5, -_contact.normal.z * o.thin * 0.5, 0, _contact.velocity, 0.6, 1);
      }
      clear = shape.near(p, _contact, to) - TOUCHING;
      car = clear < reach;
    }
    const wide = scale, points = hull.points;
    let ceiling = false, floor = false, steep = false;
    for (let i = 0; i < points.length; i += 3) {
      const a = points[i] * wide.x, b = points[i + 1] * wide.y, c = points[i + 2] * wide.z;
      const rx = r[0] * a + r[3] * b + r[6] * c, ry = r[1] * a + r[4] * b + r[7] * c, rz = r[2] * a + r[5] * b + r[8] * c;
      _p.set(p.x + rx, p.y + ry, p.z + rz);
      if (low) {
        const gap = _p.y - levelOf(this.ground, _p.x, _p.z, _p.y + o.sunk, _scratch) + o.sunk;
        // How fast it nears the ground along its slope
        const down = -(v.y + w.z * rx - w.x * rz) + (v.x * slopeX + v.z * slopeZ) * -1;
        if (gap < Math.max(0.002, down * h * 1.2)) {
          floor = true;
          this.touch(o, g.normal, rx, ry, rz, -gap, undefined, o.soft ? 0.25 : 1, g.grip);
        }
      }
      const y0 = _p.y;
      if (others) {
        // Walls may end where the ground begins, and nothing is to be pushed out at the bottom
        const lowest = low ? o.floor + 0.01 : -Infinity;
        _p.y = Math.max(y0, lowest);
        _was.set(p.x, Math.max(p.y, lowest), p.z);
      }
      if (others) for (let k = 0; k < near.length; k++) {
        const b2 = near[k];
        if (b2.broken || b2.position.distanceToSquared(p) > (b2.reach + reach) ** 2) continue;
        let deep = b2.probeFrom(_p, _was, _n);
        if (deep <= 0) continue;
        // Pressed into a wall by the car it still has to go back to the side it came from
        if (car && !b2.movable && b2.probe(_was, _v) > 0) deep = b2.probeFrom(_p, shape!.car.position, _n);
        o.on = b2;
        this.touch(o, _n, rx, ry, rz, Math.min(deep, 0.2), b2.movable && b2.awake ? b2.velocityAt(_p, _v) : undefined, 1, 1);
      }
      _p.y = y0;
      // No corner is nearer to the car than the middle is, less how far out it lies
      if (car && (clear <= 0 || rx * rx + ry * ry + rz * rz >= clear * clear)) {
        const gap = shape!.near(_p, _contact, to);
        if (gap < TOUCHING) {
          if (_contact.normal.y < -0.4) ceiling = true;
          this.touch(o, _contact.normal, rx, ry, rz, -gap, stands ? STILL : _contact.velocity, 0.6, SLICK);
          if (_contact.normal.y < 0.95) steep = true;
        }
      }
    }
    this.mingle(o);
    // Between the car and the road there is no room for it
    if (ceiling && floor) this.squash(o);
    this.solve(o);

    p.addScaledVector(v, h);
    _q.set(w.x * h * 0.5, w.y * h * 0.5, w.z * h * 0.5, 0).multiply(q);
    q.set(q.x + _q.x, q.y + _q.y, q.z + _q.z, q.w + _q.w).normalize();
    this.part(o);
    if (shape && others && this.barred(o, _before, p)) {
      // The car would shove it right through a wall: whatever has no room between the two is ground to dust
      p.copy(_on);
      if (shape!.near(p, _contact, to) < -BURIED) {
        o.buried = true;
        o.awake = false;
        return;
      }
    }
    // A wheel may have struck it down faster than it was going when this step looked for the ground
    const held = p.y - o.floor < o.reach + 0.02 && this.lift(o);
    if (car && this.count) {
      if (shape!.near(p, _contact, to) < -BURIED && (held || floor || (shape!.free(p, 0, to) > 0 && shape!.near(p, _contact, to) < -BURIED))) {
        o.buried = true;
        o.awake = false;
        return;
      }
    }
    o.rests = this.count > 0;
    if (!this.count) { o.still = 0; o.rocks = Math.max(0, o.rocks - h); if (!low) { o.sunk = 0; o.on = undefined; } return; }
    // Rolling and grinding take their share, on soft ground more
    const drag = Math.exp(-h * (o.soft ? 9 : 3.5));
    w.multiplyScalar(drag);
    const slow = v.lengthSq() < IDLE * IDLE && w.lengthSq() < IDLE_SPIN * IDLE_SPIN;
    o.still = slow ? o.still + h : Math.max(0, o.still - 2 * h);
    // Balanced on an edge, or caught between two things, it could go on rocking for ever
    o.rocks = v.lengthSq() < 0.04 && w.lengthSq() < 150 ? o.rocks + h : 0;
    if (o.still < RESTS && o.rocks < ROCKS) return;
    // On a car that still moves it goes on with it, and from a slope it may yet slip off
    if (car && (!shape!.stands || (steep && !floor && o.still < 5 * RESTS && o.rocks < ROCKS))) return;
    v.set(0, 0, 0);
    w.set(0, 0, 0);
    o.awake = false;
  }

  /** Air: it holds a sheet up flat on and lets it slip edgewise, and pushes near its leading edge, so it flutters or tumbles down */
  private blow({ velocity: v, spin: w, scale, rotation: q, mass, stuff, reach, thin, eases }: Piece, h: number) {
    const fast = v.length();
    if (fast < 0.3) return;
    if (!stuff.sheet) {
      const k = (0.5 * AIR * 0.9 * 1.6 * reach * Math.max(thin, reach * 0.4) * fast * h) / mass;
      v.multiplyScalar(1 / (1 + k));
      return;
    }
    const n = _n.set(0, 1, 0).applyQuaternion(q), across = v.dot(n);
    const area = scale.x * scale.z * 0.45, k = (0.5 * AIR * area * h) / mass;
    // Normal force of a plate: grows with the angle and is nearly full from 40 degrees up
    const push = -k * 1.9 * fast * across;
    const most = Math.abs(across) * 0.8, dv = Math.max(-most, Math.min(most, push));
    v.addScaledVector(n, dv);
    v.multiplyScalar(1 / (1 + k * 0.06 * fast));
    // Where that force acts: ahead of the middle, the more so the flatter it flies
    _v.copy(v).addScaledVector(n, -v.dot(n));
    const slip = _v.length();
    if (slip > 1e-3) {
      const arm = (0.22 * scale.z * slip) / fast;
      _v.multiplyScalar(arm / slip).cross(n).multiplyScalar(dv * mass);
      const ease = (eases.x + eases.z) * 0.5;
      const turn = Math.min(1, 30 / (1e-6 + _v.length() * ease));
      w.addScaledVector(_v, ease * turn);
    }
    w.multiplyScalar(1 / (1 + h * (0.8 + k / h * 0.5 * reach * w.length())));
  }

  /** Note a contact. @param soft share of its bounce that is left there */
  private touch(o: Piece, n: Vector3, rx: number, ry: number, rz: number, deep: number, goes: Vector3 | undefined, soft: number, grip: number) {
    if (this.count === TOUCHES) return;
    const c = _c, k = this.count++ * SIZE;
    const { velocity: v, spin: w } = o;
    c[k] = n.x; c[k + 1] = n.y; c[k + 2] = n.z;
    c[k + 3] = rx; c[k + 4] = ry; c[k + 5] = rz;
    c[k + 6] = deep;
    c[k + 7] = goes ? goes.x : 0; c[k + 8] = goes ? goes.y : 0; c[k + 9] = goes ? goes.z : 0;
    const into = (v.x + w.y * rz - w.z * ry - c[k + 7]) * n.x + (v.y + w.z * rx - w.x * rz - c[k + 8]) * n.y + (v.z + w.x * ry - w.y * rx - c[k + 9]) * n.z;
    c[k + 10] = into < -SOFTLY ? -into * o.stuff.bounce * soft : 0;
    c[k + 11] = Math.min(1.1, o.stuff.grip * grip * (o.soft && !goes ? 1.3 : 1));
    c[k + 12] = this.gives(o, n.x, n.y, n.z, rx, ry, rz);
    c[k + 13] = 0; c[k + 14] = 0; c[k + 15] = 0; c[k + 16] = 0;
  }

  /** How much a push of 1 N s along n at r changes the speed there along n */
  private gives({ mass, eases }: Piece, nx: number, ny: number, nz: number, rx: number, ry: number, rz: number) {
    const r = _r, tx = ry * nz - rz * ny, ty = rz * nx - rx * nz, tz = rx * ny - ry * nx;
    const a = r[0] * tx + r[1] * ty + r[2] * tz, b = r[3] * tx + r[4] * ty + r[5] * tz, c = r[6] * tx + r[7] * ty + r[8] * tz;
    return 1 / mass + a * a * eases.x + b * b * eases.y + c * c * eases.z;
  }

  private push({ velocity: v, spin: w, mass, eases }: Piece, x: number, y: number, z: number, rx: number, ry: number, rz: number) {
    v.x += x / mass; v.y += y / mass; v.z += z / mass;
    const r = _r, tx = ry * z - rz * y, ty = rz * x - rx * z, tz = rx * y - ry * x;
    const a = (r[0] * tx + r[1] * ty + r[2] * tz) * eases.x, b = (r[3] * tx + r[4] * ty + r[5] * tz) * eases.y, c = (r[6] * tx + r[7] * ty + r[8] * tz) * eases.z;
    w.x += r[0] * a + r[3] * b + r[6] * c; w.y += r[1] * a + r[4] * b + r[7] * c; w.z += r[2] * a + r[5] * b + r[8] * c;
  }

  private solve(o: Piece) {
    const { velocity: v, spin: w } = o, c = _c;
    for (let round = 0; round < ROUNDS; round++) for (let i = 0; i < this.count; i++) {
      const k = i * SIZE, nx = c[k], ny = c[k + 1], nz = c[k + 2], rx = c[k + 3], ry = c[k + 4], rz = c[k + 5];
      let x = v.x + w.y * rz - w.z * ry - c[k + 7], y = v.y + w.z * rx - w.x * rz - c[k + 8], z = v.z + w.x * ry - w.y * rx - c[k + 9];
      const into = x * nx + y * ny + z * nz;
      // Not touching yet: it may still come as near as that
      const may = c[k + 10] > 0 ? c[k + 10] : c[k + 6] < 0 ? c[k + 6] / this.h : 0;
      const before = c[k + 13], now = Math.max(0, before - (into - may) / c[k + 12]), more = now - before;
      c[k + 13] = now;
      if (more) this.push(o, nx * more, ny * more, nz * more, rx, ry, rz);
      x = v.x + w.y * rz - w.z * ry - c[k + 7]; y = v.y + w.z * rx - w.x * rz - c[k + 8]; z = v.z + w.x * ry - w.y * rx - c[k + 9];
      const out = x * nx + y * ny + z * nz;
      x -= nx * out; y -= ny * out; z -= nz * out;
      const slip = Math.sqrt(x * x + y * y + z * z);
      if (slip < 1e-7) continue;
      const share = 1 / this.gives(o, x / slip, y / slip, z / slip, rx, ry, rz);
      const ax = c[k + 14] - x * share, ay = c[k + 15] - y * share, az = c[k + 16] - z * share;
      const all = Math.sqrt(ax * ax + ay * ay + az * az), most = c[k + 11] * now, keep = all > most ? most / all : 1;
      this.push(o, ax * keep - c[k + 14], ay * keep - c[k + 15], az * keep - c[k + 16], rx, ry, rz);
      c[k + 14] = ax * keep; c[k + 15] = ay * keep; c[k + 16] = az * keep;
    }
  }

  /** Out of whatever it has got into, without giving it any speed */
  private part({ position: p }: Piece) {
    const c = _c;
    let x = 0, y = 0, z = 0;
    for (let round = 0; round < 2; round++) for (let i = 0; i < this.count; i++) {
      const k = i * SIZE, left = c[k + 6] - SLOP - (x * c[k] + y * c[k + 1] + z * c[k + 2]);
      if (left <= 0) continue;
      // Deep in it, all the way out at once: nobody shall see it there
      const by = left > 0.02 ? left : left * 0.35;
      x += c[k] * by; y += c[k + 1] * by; z += c[k + 2] * by;
    }
    p.x += x; p.y += y; p.z += z;
  }

  /** The ground has the last word on whatever the car presses down. @returns whether it had to say it */
  private lift(o: Piece) {
    const { points } = o.hull, { scale, rotation, position: p, up, sunk } = o;
    let low = 0;
    for (let i = 0; i < points.length; i += 3) {
      _p.set(points[i] * scale.x, points[i + 1] * scale.y, points[i + 2] * scale.z).applyQuaternion(rotation);
      low = Math.min(low, p.y + _p.y + sunk - o.floor + (up.x * _p.x + up.z * _p.z) / up.y);
    }
    if (low > -0.004) return false;
    p.y -= low;
    return true;
  }

  /** Pieces lie on and against each other */
  private mingle(o: Piece) {
    const { solid } = this, { position: p, scale, hull } = o, r = _r;
    for (let i = 0; i < solid.length && this.count < TOUCHES; i++) {
      const b = solid[i];
      if (b === o || !b.used || b.position.distanceToSquared(p) > (b.reach + o.reach) ** 2) continue;
      const { planes } = b.hull;
      _q.copy(b.rotation).conjugate();
      for (let k = 0; k < hull.points.length && this.count < TOUCHES; k += 3) {
        const u = hull.points[k] * scale.x, v = hull.points[k + 1] * scale.y, w = hull.points[k + 2] * scale.z;
        const rx = r[0] * u + r[3] * v + r[6] * w, ry = r[1] * u + r[4] * v + r[7] * w, rz = r[2] * u + r[5] * v + r[8] * w;
        _p.set(p.x + rx - b.position.x, p.y + ry - b.position.y, p.z + rz - b.position.z).applyQuaternion(_q);
        let best = -Infinity, at = 0;
        for (let f = 0; f < planes.length; f += 4) {
          const nx = planes[f] / b.scale.x, ny = planes[f + 1] / b.scale.y, nz = planes[f + 2] / b.scale.z;
          const d = (nx * _p.x + ny * _p.y + nz * _p.z - planes[f + 3]) / Math.sqrt(nx * nx + ny * ny + nz * nz);
          if (d > best) { best = d; at = f; }
          if (d >= 0) break;
        }
        if (best >= 0) continue;
        _n.set(planes[at] / b.scale.x, planes[at + 1] / b.scale.y, planes[at + 2] / b.scale.z).normalize().applyQuaternion(b.rotation);
        this.touch(o, _n, rx, ry, rz, Math.min(-best, 0.02), b.awake ? b.velocity : undefined, 0.6, 1);
        if (!b.awake && o.velocity.lengthSq() > 1 && o.mass > b.mass * 0.3) { b.awake = true; b.still = b.rocks = 0; }
      }
    }
  }

  /** The car stands on it, or drives over it */
  private squash(o: Piece) {
    if (o.stuff.brittle && !o.soft && o.thin > 0.008) o.crushed = true;
    // Pressed into the ground, or flat on it: nothing pushes it down any further
    const c = _c;
    let write = 0;
    for (let i = 0; i < this.count; i++) {
      const k = i * SIZE;
      // Downwards the car wins, sideways neither does
      const ground = c[k + 1] > 0.5 && c[k + 7] === 0 && c[k + 8] === 0 && c[k + 9] === 0;
      if (ground && o.soft) { o.sunk = Math.min(0.12, Math.max(o.sunk, o.sunk + c[k + 6])); continue; }
      if (!ground && !o.soft && c[k + 1] < -0.4) continue;
      if (write !== i) for (let j = 0; j < SIZE; j++) c[write * SIZE + j] = c[k + j];
      write++;
    }
    this.count = write;
  }
}
