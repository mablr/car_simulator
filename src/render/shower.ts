import { Vector2, Vector3 } from 'three';
import { smoothstep } from '../physics/util';
import { isF1Car } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { ARCH, type CarShape, Contact, Flights, FLOOR, GROUND, NOTHING, TYRE } from './carShape';
import { flownAt, flownTo, landing, rebound } from './flight';
import { fanned, FEELERS, Sheets, type Throw } from './sheets';
import type { Smoke } from './smoke';
import { Spray } from './spray';
import { BOW, covers, dropOf, eased, FILM, largest, shareOut, SIDE, TREAD, upwash, WAYS } from './tyreWater';

/** A film on a road in the heaviest rain, m, as in physics/standing.ts */
const RAIN = 0.0012;
/** Handfuls of drops a wheel throws in one second by each way at most, next to how many there can be at once; and kg/s at which it comes near that */
const OFTEN = [0.2, 0.36, 0.26, 0.05];
const PLENTY = [0.12, 0.5, 5, 2.5];
/** Half the room a handful needs, for whatever it meets, m */
const SIZE = 0.012;
/** Deeper than this, m, and faster, m/s, it is pressed out as a connected sheet */
const SHEET = 0.0032;
const PACE = 4;
/** Times one of them may hit the car and go on */
const HOPS = 3;
/** Half of what hangs in a wheel arch has dripped off after this, s */
const DRIPS = 0.35;

/** Share of the drops that go on in a wheel arch */
const UNSEEN = 0.25;

const luck = Math.random;
/** About 0, seldom more than 1 */
const about = () => luck() + luck() - 1;

/**
 * Water that a car stirs up: from the tyres by the four ways of tyreWater.ts, off the body it hits, and what drips out of the arches
 * again. Everything starts with the speed of the tread point that throws it, and flies until it meets the ground or the car,
 * which is foreseen as it leaves; whatever proves wrong because the driver does something else is put right in the air.
 */
export class Shower {
  readonly spray: Spray;
  readonly sheets: Sheets;
  /** Where the wind goes near the ground, m/s */
  readonly wind = new Vector2();
  private readonly flights: Flights;
  private readonly feelers: Flights;
  /** Those that are going to hit the car: number, when (s on the clock of `spray`), what and how fast that is */
  private readonly due: Float64Array;
  private readonly hops: Uint8Array;
  private readonly kilos: Float32Array;
  private readonly meets: Int8Array;
  private readonly where: Int8Array;
  private readonly normals: Float32Array;
  private readonly pending: Int32Array;
  private waiting = 0;
  /** Handfuls owed by each wheel, by each way */
  private readonly owed = new Float64Array(4 * WAYS);
  private readonly flow = new Float64Array(WAYS);
  /** What still sticks to a tyre in the air, and what has collected in its arch, kg/s and kg; and on the body as a whole */
  private readonly sticks = new Float64Array(4);
  private readonly held = new Float64Array(4);
  private onBody = 0;
  private readonly dripping = new Float64Array(5);
  /** For each wing of water: s since its last column, where that is and the one before, and whether the wing is still there */
  private readonly since = new Float64Array(8);
  private readonly head = Array.from({ length: 8 }, () => new Vector3());
  private readonly was = Array.from({ length: 8 }, () => new Vector3());
  private readonly on = new Uint8Array(8);
  private readonly surge = new Float64Array(8);
  private readonly fog = new Float64Array(4);
  /** Which side of each wheel was the outer one */
  private readonly faced = Array.from({ length: 4 }, () => new Vector3());
  /** Whether it is seen as drops and sheets. Without them only the mist is left, for devices that cannot keep up */
  fine = true;
  private readonly open: boolean;
  /** Water that has left the tyres in all, kg: for tests */
  thrown = 0;

  private readonly c = new Contact();
  private readonly struck = new Contact();
  private readonly p = new Vector3();
  private readonly v = new Vector3();
  private readonly q = new Vector3();
  private readonly u = new Vector3();
  private readonly gust = new Vector3();
  private readonly air = new Vector3();
  private readonly way = new Vector3();
  private readonly side = new Vector3();
  private readonly column: Throw = { from: new Vector3(), foot: new Vector3(), rim: new Vector3() };
  private readonly hits = new Float64Array(FEELERS);
  private readonly flying = new Vector3();

  /** @param max handfuls of drops in the air at once */
  constructor(private readonly car: Vehicle, private readonly shape: CarShape, max: number, private readonly heightAt: (x: number, z: number) => number, private readonly smoke?: Smoke) {
    const open = (this.open = isF1Car(car.spec));
    this.spray = new Spray(max);
    this.sheets = new Sheets(open && max > 600 ? 8 : 4, max > 1500 ? 44 : max > 600 ? 30 : 18);
    this.flights = new Flights(shape, max, heightAt);
    this.flights.ends = 2;
    this.feelers = new Flights(shape, this.sheets.wings * (this.sheets.columns + 1) * FEELERS);
    this.feelers.ends = 1.2;
    this.due = new Float64Array(max);
    this.hops = new Uint8Array(max);
    this.kilos = new Float32Array(max);
    this.meets = new Int8Array(max);
    this.where = new Int8Array(max);
    this.normals = new Float32Array(max * 6);
    this.pending = new Int32Array(max);
    // Its table takes a while to work out: not in the middle of a drive
    eased(0.001, 1);
  }

  /**
   * After the car has moved and its shape has followed.
   * @param depth of the puddle under each wheel, m @param wet 0..1 @param mud how brown the water of each wheel is, 0..1
   */
  tick(dt: number, depth: ArrayLike<number>, wet: number, mud: ArrayLike<number>) {
    if (dt <= 0) return;
    const { spray, sheets, flights, feelers, car } = this;
    // Their clocks start again when nothing is left in the air
    if (spray.update(dt)) { flights.clear(); this.waiting = 0; }
    if (sheets.update(dt)) feelers.clear();
    flights.update(dt, this.again);
    feelers.update(dt, this.feelAgain);
    this.land();
    const drenched = wet > 0.12 || depth[0] + depth[1] + depth[2] + depth[3] > 0;
    if (!drenched && !this.busy) return;
    const lift = car.spec.aero.liftAreaFront + car.spec.aero.liftAreaRear;
    for (let i = 0; i < 4; i++) this.wheel(i, dt, depth[i], wet, mud[i], lift);
    this.drip(dt, mud);
  }

  /** Whether water still hangs anywhere */
  private get busy() {
    const { held, sticks } = this;
    return this.onBody + held[0] + held[1] + held[2] + held[3] + sticks[0] + sticks[1] + sticks[2] + sticks[3] > 1e-4;
  }

  private wheel(i: number, dt: number, depth: number, wet: number, mud: number, lift: number) {
    const { car, flow, sticks, owed, spray, shape, way, side } = this;
    const w = car.wheels[i], { width } = w.axle.tire, { radius } = w.tire;
    if (car.damage.wheels[i].lost) { sticks[i] = 0; this.on[i] = this.on[i + 4] = 0; return; }
    const spin = car.wheelSpeed(i) * radius;
    // How the foot of the wheel goes over the ground, whichever way it points
    shape.velocityAt(w.contact, way);
    way.y = 0;
    const speed = way.length();
    if (w.onGround && w.load > 0) {
      const soft = w.surface === 'grass' ? 0.4 : w.surface === 'dirt' ? 0.55 : 1;
      const film = (depth + RAIN * wet * wet * soft) * (i > 1 && Math.abs(car.forwardSpeed) > 0.7 * car.speed ? 0.55 : 1);
      shareOut(film, width, w.tire.grooves, speed, spin, flow);
      // Pressed harder onto the road it closes tighter, and less slips through under it
      flow[TREAD] *= Math.min(1.15, 0.7 + 0.3 * (w.load / w.sprungLoad));
      sticks[i] = flow[FILM];
    } else {
      // In the air it soon has flung off what it has
      sticks[i] *= Math.exp(-dt / 0.13);
      if (sticks[i] < 1e-3) sticks[i] = 0;
      flow.fill(0);
      flow[FILM] = sticks[i];
    }
    if (speed > 0.3) way.divideScalar(speed); else way.set(0, 0, 1).applyQuaternion(car.orientation).setY(0).normalize();
    side.set(way.z, 0, -way.x);
    if (side.dot(this.q.set(w.side, 0, 0).applyQuaternion(car.orientation)) < 0) side.negate();
    // A car that turns through broadside changes over from one side to the other: no wing hangs together across the tyre
    if (this.faced[i].dot(side) < 0) this.on[i] = this.on[i + 4] = 0;
    this.faced[i].copy(side);

    const deep = Math.min(1, depth / 0.03);
    const wings = this.fine && this.wing(i, dt, w.onGround ? flow[SIDE] : 0, speed, deep, w, mud);
    const up = i > 1 ? upwash(car.speed, lift) : 0;
    // Air behind the wheels is dragged along, and jets out beside them
    const drag = i > 1 ? 0.4 : 0.22;
    this.gust.set(this.wind.x + car.velocity.x * drag, 0.42 * up, this.wind.y + car.velocity.z * drag);
    let kilos = 0;
    for (let k = 0; k < WAYS; k++) {
      const kg = flow[k];
      kilos += kg * dt;
      if (kg < 1e-3 || !this.fine) { owed[i * WAYS + k] = 0; continue; }
      let often = OFTEN[k] * spray.max * (1 - Math.exp(-kg / PLENTY[k]));
      // As fine as mist it is no longer seen as drops: that part is left to `mist`
      if (k === FILM || k === TREAD) often *= 0.18 + 0.82 * smoothstep(0.0001, 0.0005, dropOf(k, spin, speed, radius, 0.5));
      // The sheet shows most of it already
      if (k === SIDE && wings) often *= 0.7;
      const o = i * WAYS + k;
      // Never more in one picture than there is room for on a slow device
      owed[o] = Math.min(owed[o] + often * dt, 1 + spray.max * 0.02);
      for (; owed[o] >= 1; owed[o]--) this.fling(k, i, (kg / often) * (k === SIDE && wings ? 0.35 : 1), -dt * luck(), spin, speed, radius, deep, mud);
    }
    this.thrown += kilos;
    this.mist(i, dt, spin, speed, radius, up, mud);
  }

  /** One handful of drops by one of the four ways */
  private fling(k: number, i: number, kg: number, after: number, spin: number, speed: number, radius: number, deep: number, mud: number) {
    const { car, shape, p, v, way, side, air, gust, q } = this;
    const forth = spin < 0 ? -1 : 1, tread = Math.abs(spin);
    const size = dropOf(k, spin, speed, radius, luck());
    air.copy(gust);
    let wide = 0.03, spreads = 0.3;
    if (k === FILM || k === TREAD) {
      // Torn off a little behind the road, less and less of it further round. What sticks as a film holds on longer
      const far = Math.min(3.6, 0.16 - (k === FILM ? 0.85 : 0.3) * Math.log(1 - 0.985 * luck()));
      // It goes straight up into the arch
      if (far > 1 && !this.open) {
        if (luck() > UNSEEN) return;
        kg /= UNSEEN;
      }
      const round = forth * far;
      const across = about() * 0.95;
      shape.tread(i, round, across, p, v, after);
      // The thread it hangs on holds it back a little, and pulls it to the sides
      q.copy(car.velocity);
      v.sub(q).multiplyScalar(0.86 + 0.12 * luck()).add(q);
      v.addScaledVector(side, (0.10 * about() + 0.05 * across) * tread);
      v.x += about() * 0.03 * tread; v.y += about() * 0.03 * tread; v.z += about() * 0.03 * tread;
      spreads = 0.25 + (k === FILM ? 0.045 : 0.03) * tread;
      // As much as comes off while the tread runs on to where the next handful does
      wide = 0.05 + 0.03 * luck() + 0.1 * (1 - smoothstep(0.0002, 0.0007, size));
      // It does not come off as one: what is flung off while the wheel turns a hand's breadth on is drawn out behind it
      air.addScaledVector(side, 0.05 * Math.min(speed, 30) * luck());
    } else if (k === SIDE) {
      const out = luck() < 0.62 ? 1 : -1, s = 0.15 + 0.95 * luck();
      this.pressed(i, out, speed, deep, after);
      fanned(this.column.foot, this.column.rim, s, v);
      p.copy(this.column.from);
      v.multiplyScalar(0.86 + 0.24 * luck());
      v.x += about() * 0.06 * speed; v.y += about() * 0.05 * speed; v.z += about() * 0.06 * speed;
      spreads = 0.25 + 0.05 * speed;
      wide = 0.06 + 0.05 * deep;
      air.multiplyScalar(0.3);
    } else {
      // Heaped up in front of the tyre and thrown on ahead, a little faster than that comes after it
      const across = about(), w = car.wheels[i];
      // Where the tyre goes, not where it points or which way it turns: it may slide sideways or be locked
      const along = Math.abs(q.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation).dot(side)), half = w.axle.tire.width * 0.5;
      p.copy(w.contact).addScaledVector(way, speed * after + along * radius * (0.3 + 0.22 * luck()) + (1 - along) * (half + 0.02)).addScaledVector(side, across * (along * half + (1 - along) * 0.1));
      const lean = 0.35 + 0.6 * luck();
      v.copy(way).multiplyScalar(speed * (1 + 0.2 * Math.cos(lean) * (0.6 + 0.6 * luck())));
      v.addScaledVector(side, across * 0.14 * speed);
      v.y = 0.2 * speed * Math.sin(lean) + 0.25;
      p.y = Math.max(p.y, this.heightAt(p.x, p.z)) + 0.02 + 0.03 * luck();
      spreads = 0.2 + 0.03 * speed;
      wide = 0.05;
      air.set(this.wind.x, 0, this.wind.y);
    }
    const pressed = k === SIDE || k === BOW;
    // The tyre comes after what it has pushed ahead, and may catch it, sooner still when a landing slams it up
    if (pressed) shape.free(p, SIZE + 0.03, after);
    this.send(p, v, air, size, kg, wide, spreads, mud, after, pressed ? 0 : 1 << i, 0);
  }

  /** How the water leaves the side of a tyre it is pressed out from: `column`. @param out 1 away from the car, -1 under it */
  private pressed(i: number, out: number, speed: number, deep: number, after: number) {
    const { car, way, side, column: { from, foot, rim } } = this;
    const w = car.wheels[i];
    // The wheel may point elsewhere than it goes: sideways the whole length of its foot pushes
    this.q.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation);
    const half = Math.abs(this.q.dot(side)) * w.axle.tire.width * 0.5 + (1 - Math.abs(this.q.dot(side))) * 0.1;
    from.copy(w.contact).addScaledVector(side, out * (half + 0.012)).addScaledVector(way, speed * after + 0.05);
    from.y = Math.max(from.y, this.heightAt(from.x, from.z)) + 0.02;
    // 15 to 20 degrees out and 10 to 15 up, seen from the car, and steeper from deeper water that has nowhere else to go
    const steep = Math.min(speed * (0.17 + 0.2 * deep), 6.2), flat = Math.min(speed * (0.27 + 0.13 * deep), 8.5);
    const on = 0.08 + 0.3 / (1 + speed / 6);
    foot.copy(way).multiplyScalar(speed * on).addScaledVector(side, out * flat);
    foot.y = 0.25 + 0.05 * speed;
    rim.copy(way).multiplyScalar(speed * (on + 0.1)).addScaledVector(side, out * flat * 0.62);
    rim.y = 0.3 + steep;
  }

  /** @returns whether there is a sheet on this wheel */
  private wing(i: number, dt: number, kg: number, speed: number, deep: number, w: Vehicle['wheels'][number], mud: number) {
    const { sheets, since, head, was, on, hits, shape, c, flying, feelers } = this;
    const film = kg / (1000 * w.axle.tire.width * Math.max(speed, 0.5));
    const enough = film > SHEET && speed > PACE;
    for (let out = 1, n = i; n < sheets.wings; out -= 2, n += 4) {
      since[n] += dt;
      if (!enough) { on[n] = 0; continue; }
      this.pressed(i, out, speed, deep, 0);
      const { from, foot, rim } = this.column;
      const life = Math.min(0.95, 0.28 + 0.15 * rim.y);
      // Until the next column is due the last one stays at the tyre
      const joins = on[n] === 1 && from.distanceTo(head[n]) < 2.5, again = joins && since[n] < life / (sheets.columns - 3);
      if (!again) {
        // Water does not come evenly
        this.surge[n] += (about() * 0.5 - this.surge[n]) * Math.min(1, since[n] * 14);
        since[n] = 0;
      }
      rim.multiplyScalar(1 + 0.3 * this.surge[n]);
      const air = 1.1 + 0.02 * speed;
      const id = sheets.place(n, again);
      for (let k = 0; k < FEELERS; k++) {
        fanned(foot, rim, k / (FEELERS - 1), flying);
        shape.fly(from, flying, air, SIZE, c, 0, 1 << i, undefined, life);
        hits[k] = c.part === NOTHING ? 9 : c.t;
        feelers.note(id * FEELERS + k, from, flying, air, SIZE, c);
      }
      if (!again) was[n].copy(joins ? head[n] : from);
      sheets.add(n, this.column, air, 0, life, hits, (film * 1000 * w.axle.tire.width * 0.5) / 0.12, mud, joins, from.distanceTo(was[n]), again);
      head[n].copy(from);
      on[n] = 1;
    }
    return enough;
  }
  private readonly feelAgain = (slot: number, _at: Vector3, _v: Vector3, meets: Contact) => {
    const { sheets } = this, column = Math.floor(slot / FEELERS);
    sheets.meets(column, slot % FEELERS, meets.part === NOTHING || meets.part === GROUND ? 9 : sheets.now + meets.t - sheets.read(column)[3]);
  };

  /** Let it fly: where it ends is worked out here and now. @param hop how often it has hit the car already */
  private send(at: Vector3, v: Vector3, wind: Vector3, size: number, kg: number, wide: number, spreads: number, mud: number, after: number, skip: number, hop: number) {
    const { spray, shape, flights, c, heightAt, flying } = this;
    if (!spray.room || kg <= 0) return;
    const mm = size * 1000;
    const air = eased(size, flying.subVectors(v, wind).length());
    const life = 0.24 + 1.3 * smoothstep(0.2, 2.6, mm);
    // The foot of a tyre that is pressed flat reaches a little under the road
    at.y = Math.max(at.y, heightAt(at.x, at.z) + SIZE * 0.6);
    shape.fly(at, v, air, SIZE, c, after, skip, heightAt, life, wind);
    const { part, t, close } = c, ends = Math.min(life, t - after);
    const hits = part !== NOTHING && part !== GROUND;
    if (hits && t <= 0) {
      // Before anybody has seen it
      this.p.copy(c.point);
      this.v.copy(c.arrives);
      this.struck.normal.copy(c.normal);
      this.struck.velocity.copy(c.velocity);
      this.strike(this.p, this.v, part, c.wheel, size, kg, mud, Math.min(t, 0), hop);
      return;
    }
    const slot = spray.launch(at, v, air, wind, after, Math.max(ends, 0.001), wide, spreads, Math.min(covers(kg, size), 0.02 + (hop ? 1.4 : 2.4) * wide * wide), part === GROUND ? c.point.y : heightAt(at.x + v.x * 0.15, at.z + v.z * 0.15), size, mud);
    if (slot < 0) return;
    this.kilos[slot] = kg;
    this.hops[slot] = hop;
    this.meets[slot] = hits ? part : NOTHING;
    flights.note(slot, at, v, air, SIZE, c, after, wind);
    if (hits) this.expect(slot, c, spray.now + t);
    else if (part === GROUND && !close && mm > 0.8 && luck() < 0.3 && t < life + after) this.crown(c, size, kg, mud, t);
  }

  private expect(slot: number, { part, wheel, normal, velocity }: Contact, when: number) {
    this.due[slot] = when;
    this.meets[slot] = part;
    this.where[slot] = wheel;
    normal.toArray(this.normals, slot * 6);
    velocity.toArray(this.normals, slot * 6 + 3);
    for (let k = 0; k < this.waiting; k++) if (this.pending[k] === slot) return;
    this.pending[this.waiting++] = slot;
  }

  /** The car did not go where it was going to: what is still in the air meets something else */
  private readonly again = (slot: number, at: Vector3, v: Vector3, meets: Contact) => {
    const { spray } = this;
    const d = spray.read(slot);
    const age = spray.now - d[3], left = d[11] - age, whole = 0.24 + 1.3 * smoothstep(0.2, 2.6, d[17]);
    const more = this.meets[slot] === NOTHING ? left : whole - age;
    if (more <= 0) return;
    const come = (1 - Math.exp(-d[7] * age)) / d[7];
    const hits = meets.part !== NOTHING && meets.part !== GROUND;
    at.y = Math.max(at.y, this.heightAt(at.x, at.z) + SIZE * 0.6);
    this.gust.set(d[8], d[9], d[10]);
    spray.write(slot, at, v, d[7], this.gust, 0, Math.max(0.001, Math.min(more, meets.t)), d[12] + d[13] * come, d[13] * Math.exp(-d[7] * age), d[14]);
    if (hits && meets.t < more) this.expect(slot, meets, spray.now + meets.t);
    else {
      this.meets[slot] = NOTHING;
      this.due[slot] = Infinity;
    }
  };

  /** See to those that have reached the car */
  private land() {
    const { pending, due, spray, normals, struck, p, v, q, u, flying } = this;
    // From the end, where new ones are put
    for (let k = this.waiting - 1; k >= 0; k--) {
      const slot = pending[k], part = this.meets[slot];
      if (part !== NOTHING && due[slot] > spray.now) continue;
      pending[k] = pending[--this.waiting];
      if (part === NOTHING) continue;
      this.meets[slot] = NOTHING;
      const d = spray.read(slot), t = Math.max(0, due[slot] - d[3]);
      p.set(d[0], d[1], d[2]);
      v.set(d[4], d[5], d[6]);
      u.set(d[8], d[9], d[10]);
      flownTo(p, v, d[7], t, q, u);
      flownAt(v, d[7], t, flying, u);
      struck.normal.fromArray(normals, slot * 6);
      struck.velocity.fromArray(normals, slot * 6 + 3);
      this.strike(p.copy(q), v.copy(flying), part, this.where[slot], d[17] / 1000, this.kilos[slot], d[18], due[slot] - spray.now, this.hops[slot]);
    }
  }

  /** It hits the car: most of it stays there and runs down, the rest bursts into finer drops that go on along the surface */
  private strike(at: Vector3, v: Vector3, part: number, wheel: number, size: number, kg: number, mud: number, after: number, hop: number) {
    const { struck, shape } = this;
    const { normal: n, velocity: s } = struck;
    const hard = rebound(v, struck, part === TYRE ? 0.08 : 0.1, part === TYRE ? 0.8 : 0.25);
    // The faster it comes in, the more of it bounces off as fine spray
    const off = part === TYRE ? 0.5 : 0.12 + 0.33 * smoothstep(4, 25, hard);
    const stays = kg * (1 - off);
    if (part === ARCH && wheel >= 0) this.held[wheel] = Math.min(this.held[wheel] + stays, 2);
    // The rest of what hits the body runs off under it, where nobody sees it
    else if (part !== TYRE) this.onBody = Math.min(this.onBody + stays * 0.35, 3);
    if (hop >= HOPS || hard < 0.8) return;
    // Under a closed wing or the floor nobody sees it go to and fro: a few go on for all
    const go = part === ARCH && !this.open ? UNSEEN : part === FLOOR ? 0.35 : hop > 1 ? 0.5 : 1;
    if (go < 1) {
      if (luck() > go) return;
      kg /= go;
    }
    // It leaves as a crown: across the surface to all sides, and a little off it
    const fan = 0.16 * hard;
    v.x += about() * fan + n.x * 0.06 * hard; v.y += about() * fan + n.y * 0.06 * hard; v.z += about() * fan + n.z * 0.06 * hard;
    const into = (v.x - s.x) * n.x + (v.y - s.y) * n.y + (v.z - s.z) * n.z;
    if (into < 0.15) v.addScaledVector(n, 0.15 - into);
    at.addScaledVector(n, SIZE * 0.5);
    shape.free(at, SIZE, after);
    this.air.set(this.wind.x + 0.5 * s.x, 0, this.wind.y + 0.5 * s.z);
    this.send(this.q.copy(at), this.u.copy(v), this.flown.copy(this.air), Math.min(size * 0.45, largest(hard)), kg * off, 0.045, 0.25 + 0.12 * hard, mud, after, 0, hop + 1);
  }
  private readonly flown = new Vector3();

  /** Heavy drops on wet ground: a ring that runs outwards, and out of its middle a few drops thrown up again */
  private crown({ point, normal, arrives }: Contact, size: number, kg: number, mud: number, after: number) {
    const { spray, u, q } = this;
    const hard = Math.abs(arrives.y), { x, y, z } = point, { x: vx, z: vz } = arrives;
    const share = Math.min(1, size / 0.004);
    q.set(x + about() * 0.05, y + 0.008, z + about() * 0.05);
    u.set(0, 0, 0);
    spray.launch(q, normal, 1, u, after, 0.22 + 0.2 * share, 0.012, 0.09 + 0.1 * share, 0.5, y, size, mud, 1);
    if (hard < 1.5 || size < 0.0015) return;
    // Straight up it goes back with a fifth of its speed
    const up = hard * (0.12 + 0.16 * luck());
    this.flown.set(vx * 0.18 + about() * 0.3, up, vz * 0.18 + about() * 0.3);
    const air = eased(size * 0.4, up);
    spray.launch(q, this.flown, air, u, after, Math.min(0.4, landing(q, this.flown, air, 0, this.heightAt)), 0.015, 0.35 * up, covers(kg * 0.2, size * 0.4), y, size * 0.5, mud);
  }

  /** What has gathered under the arches and on the body leaves at their lowest edges, in drops as large as their skin holds */
  private drip(dt: number, mud: ArrayLike<number>) {
    const { car, held, dripping, shape, q, u, flown, spray } = this;
    const back = car.forwardSpeed < -1 ? 1 : -1, much = 1 - Math.exp((-Math.LN2 * dt) / DRIPS);
    for (let i = 0; i < 5; i++) {
      const kg = i < 4 ? held[i] : this.onBody;
      if (kg < 2e-4) { if (i < 4) held[i] = 0; else this.onBody = 0; dripping[i] = 0; continue; }
      const leaves = kg * much;
      dripping[i] += dt * spray.max * 0.05 * (1 - Math.exp(-kg / 0.05));
      if (dripping[i] < 1) { if (i < 4) held[i] = kg - leaves * 0.2; else this.onBody = kg - leaves * 0.2; continue; }
      if (i < 4) held[i] = kg - leaves; else this.onBody = kg - leaves;
      const each = leaves / Math.floor(dripping[i]);
      for (; dripping[i] >= 1; dripping[i]--) {
        const road = 0.02 - car.spec.cgHeight;
        if (i < 4) {
          const w = car.wheels[i];
          q.set(w.side * (w.axle.halfTrack + about() * w.axle.tire.width * 0.5), road + 0.2 + 0.1 * luck(), w.axle.z + back * (w.tire.radius + 0.07 + 0.05 * luck()));
        } else q.set(about() * 0.75, road + 0.16 + 0.12 * luck(), back * (car.spec.rear.z * -1 + 0.75 + 0.2 * luck()));
        const after = -dt * luck();
        shape.outside(q, q, after);
        shape.free(q, SIZE, after);
        shape.velocityAt(q, u, -1, after);
        u.x += about() * (0.25 + 0.03 * car.speed); u.y += about() * (0.2 + 0.02 * car.speed); u.z += about() * (0.25 + 0.06 * car.speed);
        flown.set(this.wind.x + car.velocity.x * 0.5, 0, this.wind.y + car.velocity.z * 0.5);
        this.send(q, u, flown, Math.min(0.0042, largest(0.7 * car.speed)) * (0.7 + 0.5 * luck()), each, 0.04 + 0.0025 * car.speed, 0.45 + 0.05 * car.speed, mud[i & 3], after, 0, HOPS - 1);
      }
    }
  }

  /** The finest of it stays in the air and goes where that goes */
  private mist(i: number, dt: number, spin: number, speed: number, radius: number, up: number, mud: number) {
    const { car, smoke, flow, fog, p, v, side } = this;
    if (!smoke) return;
    const film = dropOf(FILM, spin, speed, radius, 0.4), tread = dropOf(TREAD, spin, speed, radius, 0.35), wing = dropOf(SIDE, spin, speed, radius, 0.1);
    // Of the coarser sorts only what is fine enough to hang about
    const hangs = (size: number) => Math.min(1, (0.0006 / size) ** 2);
    const cover = (covers(flow[FILM], film) * hangs(film) + covers(flow[TREAD], tread) * hangs(tread)) + 0.12 * covers(flow[SIDE] + flow[BOW], wing) * hangs(wing);
    if (cover < 0.02) { fog[i] = 0; return; }
    const often = smoke.plenty * (i > 1 ? 70 : 42) * (1 - Math.exp(-cover / 0.8)) * (0.5 + 0.5 * Math.min(1, speed / 30));
    fog[i] = Math.min(fog[i] + often * dt, 3);
    for (; fog[i] >= 1; fog[i]--) {
      const after = -dt * luck();
      const high = this.open ? 0.35 + 0.9 * luck() : 0.18 + 0.4 * luck();
      this.shape.tread(i, Math.sign(spin || 1) * high * 1.4, about() * 0.8, p, v, after);
      v.multiplyScalar(0.1).addScaledVector(car.velocity, i > 1 ? 0.5 : 0.36).addScaledVector(side, (0.04 + 0.1 * luck()) * Math.min(speed, 30));
      v.y += 0.4 + 0.6 * up * luck();
      // As wide as the gap to the next one, or they are seen one by one
      smoke.fog(p, v, cover / often, film, 0.13 + 0.45 * Math.min(1, speed / often), mud, up, speed);
      smoke.leaves(cover / often);
    }
  }

  /** Water that comes from nowhere near a tyre: it starts outside the car as well, and ends where it meets it */
  private loft(at: Vector3, v: Vector3, air: number, life: number, wide: number, spreads: number, cover: number, level: number, size: number) {
    const { spray, shape, c, flown } = this;
    if (!spray.room) return;
    shape.free(at, SIZE);
    if (shape.fly(at, v, air, SIZE, c, 0, 0, undefined, Math.min(life, 0.6), flown) !== NOTHING) life = c.t;
    if (life > 0.03) spray.launch(at, v, air, flown, 0, life, wide, spreads, cover, level, size, 0);
  }

  /** The car falls into open water: a crown around its outline. @param speed m/s */
  plunge(level: number, speed: number) {
    const { q, u, flown, spray, car: { position: at, orientation, velocity } } = this;
    if (!this.fine) return;
    const count = Math.min(spray.max * 0.35, 50 + speed * 45);
    flown.set(this.wind.x, 0, this.wind.y);
    for (let i = 0; i < count; i++) {
      const a = luck() * 6.283, out = luck(), x = Math.sin(a), z = Math.cos(a);
      // Half a car wide and half a car long
      const r = (1.06 + 0.3 * out) / Math.max(Math.abs(x), Math.abs(z));
      q.set(x * r * 0.97, 0, z * r * 2.2).applyQuaternion(orientation);
      const up = speed * (0.35 + 0.75 * luck()) * (1 - 0.45 * out), beside = speed * (0.12 + 0.5 * out);
      u.set(x * beside, 0, z * beside).applyQuaternion(orientation);
      u.y = up;
      // Hundreds at once: only those it moves towards can still meet it
      const ahead = q.x * velocity.x + q.z * velocity.z > 0;
      q.set(at.x + q.x, level + 0.04, at.z + q.z);
      const size = largest(speed) * (0.4 + 0.6 * luck()), air = eased(size, u.length());
      const life = Math.min(2.4, 0.15 + (2 * up) / 9.8), wide = 0.07 + 0.1 * luck(), spreads = 0.3 + 0.12 * speed, cover = covers(0.05 + 0.02 * speed, size);
      if (ahead) this.loft(q, u, air, life, wide, spreads, cover, level, size);
      else spray.launch(q, u, air, flown, 0, life, wide, spreads, cover, level, size, 0);
    }
  }

  /** A gush beside a car that wades or floats. @param at on the water @param v m/s */
  gush(at: Vector3, v: Vector3, kg: number) {
    if (!this.fine) return;
    const size = largest(Math.max(v.length(), 4)) * (0.5 + 0.5 * luck());
    this.flown.set(this.wind.x, 0, this.wind.y);
    this.loft(at, v, eased(size, v.length()), Math.min(1.4, 0.2 + Math.max(0, v.y) * 0.22), 0.05, 0.3 + 0.1 * v.length(), covers(kg, size), at.y - 0.04, size);
  }

  clear() {
    this.spray.clear();
    this.sheets.clear();
    this.flights.clear();
    this.feelers.clear();
    this.waiting = 0;
    this.onBody = 0;
    for (const a of [this.owed, this.sticks, this.held, this.dripping, this.fog, this.surge]) a.fill(0);
    this.on.fill(0);
  }

  dispose() {
    this.spray.dispose();
    this.sheets.dispose();
  }
}
