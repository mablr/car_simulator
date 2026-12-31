import { Vector2, Vector3 } from 'three';
import { smoothstep } from '../physics/util';
import { isF1Car } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { ARCH, type CarShape, Contact, Flights, FLOOR, GLASS, GROUND, NOTHING, TYRE } from './carShape';
import { flownAt, flownTo, landing, LANDED, rebound } from './flight';
import { Known, SOON } from './known';
import { fanned, FEELERS, Sheets, type Throw } from './sheets';
import { NearGround } from './nearGround';
import type { Smoke } from './smoke';
import { Spray } from './spray';
import { BOW, covers, dropOf, eased, FILM, floats, jet, largest, shareOut, SIDE, together, TREAD, upwash, WAYS } from './tyreWater';

/** A film on a road in the heaviest rain, m, as in physics/standing.ts */
const RAIN = 0.0012;
/** Handfuls of drops a wheel throws in one second by each way at most, next to how many there can be at once; and kg/s at which it comes near that */
const OFTEN = [0.2, 0.36, 0.2, 0.06];
const PLENTY = [0.12, 0.5, 12, 6];
/** The same for either side of the body that ploughs through water */
const HULLS = [0.17, 60] as const;
/** The body rides up on water at this speed, m/s, and is about this wide to the water that turns aside under it, m */
const PLANES = 26;
const NOSE = 0.3;
/** Water gets out of the way of something new within this much of its way, m: until then it is hit harder */
const YIELDS = 3;
/** Half the room a handful needs, for whatever it meets, m */
const SIZE = 0.012;
/** Deeper than this, m, and faster, m/s, it is pressed out as a connected sheet */
const SHEET = 0.0032;
const PACE = 3;
/** Times one of them may hit the car and go on */
const HOPS = 3;
/** Half of what hangs in a wheel arch has dripped off after this, s */
const DRIPS = 0.35;

/** Whatever of a wing passes the car by does so for this many steps more */
const LOOKS = 3;

/** How long drops fly at most, s: the finer ones are gone sooner */
const lasts = (mm: number) => 0.24 + 2.1 * smoothstep(0.2, 3, mm);

/** Share of the drops that go on in a wheel arch */
const UNSEEN = 0.25;

const luck = () => Math.random();
/** About 0, seldom more than 1 */
const about = () => luck() + luck() - 1;

/**
 * Water that a car stirs up: from the tyres by the four ways of tyreWater.ts, from the body where it lies deeper than that is high, off the body it hits, and what drips out of the arches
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
  /** Whether each is among those */
  private readonly awaited: Uint8Array;
  /** All that `spray` has written down, and how many numbers for each */
  private readonly notes: Float32Array;
  private readonly each: number;
  /** What becomes of what a wheel throws, by the ways that it does, and of what drips out of each arch and off the body */
  private readonly known: Known;
  /** Which of those each is */
  private readonly tags: Float64Array;
  /** Height of the ground where the next one is thrown, m, if that is known well enough for one that does not come down on it */
  private floor = NaN;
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
  private readonly since = new Float64Array(10);
  private readonly head = Array.from({ length: 10 }, () => new Vector3());
  private readonly was = Array.from({ length: 10 }, () => new Vector3());
  private readonly on = new Uint8Array(10);
  private readonly surge = new Float64Array(10);
  /** Wings at the tyres; two more at the body come after them */
  private readonly tyreWings: number;
  /** Depth of the water each wheel meets, m, how much of the last bit of its way was shallower, 0..1, and how it meets it: 0 rolling, 1 sideways */
  private readonly film = new Float64Array(6);
  private readonly calm = new Float64Array(6);
  private readonly burst = new Float64Array(6);
  private readonly blunt = new Float64Array(4);
  /** Half the length of the foot across the way it goes, m */
  private readonly broad = new Float64Array(4);
  private readonly sheds = new Float64Array(2);
  /** Outline of the body where it meets water: half width, half length and its middle, and how high over the road that is, m */
  readonly outline = { half: 0.9, long: 2, middle: 0, low: 0.15 };
  /** Height of the open water the car wades in, m */
  private level = -Infinity;
  private readonly heightAt: (x: number, z: number) => number;
  /** How much of it has just gone over the windscreen, 0..1 */
  glass = 0;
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
  private readonly near: NearGround;
  private readonly air = new Vector3();
  private readonly way = new Vector3();
  private readonly side = new Vector3();
  private readonly column: Throw = { from: new Vector3(), foot: new Vector3(), rim: new Vector3() };
  private readonly hits = new Float64Array(FEELERS);
  /** For each place along the rim of each wing: steps in which it need not be looked where it goes, as it met nothing the last time, and whether that was near the car */
  private readonly passed = new Int8Array(10 * FEELERS);
  private readonly nearly = new Uint8Array(10 * FEELERS);
  /** The shape of the car that all this holds for */
  private shaped = 0;
  private readonly flying = new Vector3();

  /** @param max handfuls of drops in the air at once */
  constructor(private readonly car: Vehicle, private readonly shape: CarShape, max: number, private readonly ground: (x: number, z: number) => number, private readonly smoke?: Smoke) {
    this.open = isF1Car(car.spec);
    this.spray = new Spray(max);
    // Near enough for drops, which ask it hundreds of times in every picture
    const near = this.near = new NearGround(ground);
    this.heightAt = (x, z) => Math.max(near.at(x, z), this.level);
    this.tyreWings = max > 600 ? 8 : 4;
    this.sheets = new Sheets(this.tyreWings + 2, max > 1500 ? 96 : max > 600 ? 56 : 34);
    this.flights = new Flights(shape, max, this.heightAt, 56);
    this.flights.ends = 2.4;
    // Most of it is thrown away from the car, and is soon out of its reach
    this.flights.parts = true;
    this.feelers = new Flights(shape, this.sheets.wings * (this.sheets.columns + 1) * FEELERS, undefined, 56);
    this.feelers.ends = 1.4;
    this.feelers.parts = true;
    this.due = new Float64Array(max);
    this.hops = new Uint8Array(max);
    this.kilos = new Float32Array(max);
    this.meets = new Int8Array(max);
    this.where = new Int8Array(max);
    this.normals = new Float32Array(max * 6);
    this.pending = new Int32Array(max);
    this.awaited = new Uint8Array(max);
    this.tags = new Float64Array(max);
    this.each = this.spray.read(0).length;
    this.notes = new Float32Array(this.spray.read(0).buffer);
    this.known = new Known(4 * WAYS + 5, car);
    // Its table takes a while to work out: not in the middle of a drive
    eased(0.001, 1);
    this.feelOutline();
  }

  /** Where the body ends ahead, behind and below, felt out once */
  private feelOutline() {
    const { car, shape, c, p, outline } = this, road = -car.spec.cgHeight;
    const inside = (x: number, y: number, z: number) => shape.near(shape.outside(p.set(x, road + y, z), p), c, 0, 15) < 0;
    const end = (way: number) => {
      for (let z = 3; z > 1; z -= 0.02) for (let y = 0.1; y < 0.6; y += 0.07) if (inside(0.4, y, z * way)) return z;
      return 2;
    };
    const ahead = end(1), back = end(-1);
    outline.half = Math.max(car.spec.front.halfTrack + car.spec.front.tire.width / 2, 0.8);
    outline.long = (ahead + back) / 2;
    outline.middle = (ahead - back) / 2;
    // Its lowest edge anywhere but at the wheels
    outline.low = 0.3;
    for (let k = 0; k < 9; k++) for (let y = 0.02; y < outline.low; y += 0.01) if (inside(0.2 + 0.2 * (k % 3), y, [ahead - 0.3, 0.2, 0.5 - back][Math.floor(k / 3)])) outline.low = y;
  }

  /**
   * After the car has moved and its shape has followed.
   * @param depth of the water each wheel dips into, on the ground or a little above it, m @param wet 0..1 @param mud how brown the water of each wheel is, 0..1
   * @param level height of the open water the car stands in, if it does, m
   */
  tick(dt: number, depth: ArrayLike<number>, wet: number, mud: ArrayLike<number>, level = -Infinity) {
    if (dt <= 0) return;
    this.level = level;
    this.glass *= Math.exp(-dt / 0.8);
    const { spray, sheets, flights, feelers, car } = this;
    // Their clocks start again when nothing is left in the air
    if (this.shaped !== this.shape.shaped) this.passed.fill(0);
    this.known.follow(this.shaped = this.shape.shaped);
    this.near.follow(this.car.position.x, this.car.position.z);
    if (spray.update(dt)) { flights.clear(); this.forgo(); }
    if (sheets.update(dt)) feelers.clear();
    flights.update(dt, this.again);
    feelers.update(dt, this.feelAgain);
    this.land();
    // The finest of it stays in the air and goes where that goes
    this.smoke?.spray(car, dt, depth, wet, mud);
    const drenched = wet > 0.12 || level > -Infinity || depth[0] + depth[1] + depth[2] + depth[3] > 0;
    if (!drenched && !this.busy) { for (let n = 0; n < this.on.length; n++) this.shut(n); this.calm.fill(0); return; }
    const lift = car.spec.aero.liftAreaFront + car.spec.aero.liftAreaRear;
    for (let i = 0; i < 4; i++) this.wheel(i, dt, depth[i], wet, mud[i], lift);
    this.hull(dt, depth, mud);
    this.drip(dt, mud);
  }

  /** None of those in the air is going to hit the car */
  private forgo() {
    this.waiting = 0;
    this.awaited.fill(0);
  }

  /** Whether water still hangs anywhere */
  private get busy() {
    const { held, sticks } = this;
    return this.onBody + held[0] + held[1] + held[2] + held[3] + sticks[0] + sticks[1] + sticks[2] + sticks[3] > 1e-4;
  }

  private wheel(i: number, dt: number, depth: number, wet: number, mud: number, lift: number) {
    const { car, flow, sticks, owed, spray, shape, way, side } = this;
    const w = car.wheels[i], { width } = w.axle.tire, { radius } = w.tire;
    if (car.damage.wheels[i].lost) { sticks[i] = 0; this.shutWheel(i); return; }
    const spin = car.wheelSpeed(i) * radius;
    // How the foot of the wheel goes over the ground, whichever way it points
    shape.velocityAt(w.contact, way);
    way.y = 0;
    const speed = way.length();
    // Where it goes and where it points: sliding sideways the whole length of its foot pushes, as far as that is under water
    this.q.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation).setY(0).normalize();
    const across = speed > 0.3 ? Math.min(1, Math.abs(this.q.dot(way)) / speed) : 0, along = Math.sqrt(1 - across * across);
    const rests = w.onGround && w.load > 0;
    // On rough ground a fast wheel is in the air half of the time, a hand's breadth over the bottom and still deep in the water
    if (rests || depth > 0) {
      const soft = w.surface === 'grass' ? 0.4 : w.surface === 'dirt' ? 0.55 : 1;
      const film = Math.min(depth + (rests ? RAIN * wet * wet * soft : 0), 1.5 * radius) * (i > 1 && Math.abs(car.forwardSpeed) > 0.7 * car.speed ? 0.55 : 1);
      const under = Math.min(film + 0.012, radius), foot = 2 * Math.sqrt(under * (2 * radius - under));
      this.meet(i, film, speed, dt);
      this.broad[i] = (along * width + across * foot) / 2;
      this.blunt[i] = Math.min(1, across + 0.25 * along * Math.max(0, 1 - Math.abs(spin) / Math.max(speed, 1)));
      shareOut(film, 2 * this.broad[i], w.tire.grooves, speed, spin, flow);
      // Under a lot of water it stirs that, and little gets out
      flow[SIDE] *= Math.exp(-((film / 0.55) ** 2)) * (1 + 0.6 * this.burst[i]);
      // Pressed harder onto the road it closes tighter, and less slips through under it
      flow[TREAD] *= Math.min(1.15, 0.7 + 0.3 * (w.load / w.sprungLoad));
      sticks[i] = flow[FILM];
    } else {
      this.film[i] = this.calm[i] = this.burst[i] = 0;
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
    if (this.faced[i].dot(side) < 0) this.shutWheel(i);
    this.faced[i].copy(side);

    const wings = this.fine && this.wing(i, dt, flow[SIDE], speed, mud);
    const up = i > 1 ? upwash(car.speed, lift) : 0;
    // Air behind the wheels is dragged along, and jets out beside them
    const drag = i > 1 ? 0.4 : 0.22;
    this.gust.set(this.wind.x + car.velocity.x * drag, 0.42 * up, this.wind.y + car.velocity.z * drag);
    const { known } = this, a = Math.log(1 + speed) * 14, b = Math.log(1 + Math.abs(spin)) * 14 * Math.sign(spin), c = w.steerAngle * 20, d = w.travel * 25, e = this.blunt[i] * 7 + across * 7;
    known.state(i * WAYS + FILM, a, b, c, d, e);
    known.state(i * WAYS + TREAD, a, b, c, d, e);
    known.state(i * WAYS + SIDE, a, b, c, d, e, Math.log(0.002 + this.film[i]) * 4);
    let kilos = 0;
    for (let k = 0; k < WAYS; k++) {
      const kg = flow[k];
      kilos += kg * dt;
      if (kg < 1e-3 || !this.fine) { owed[i * WAYS + k] = 0; continue; }
      let often = OFTEN[k] * spray.max * (1 - Math.exp(-kg / PLENTY[k]));
      // As fine as mist it is no longer seen as drops: that part is left to `Smoke.spray`
      if (k === FILM || k === TREAD) often *= 0.18 + 0.82 * smoothstep(0.0001, 0.0005, dropOf(k, spin, speed, radius, 0.5));
      // The sheet shows most of it already
      if (k === SIDE) often *= (wings ? 0.8 : 1) * (0.3 + 0.7 * smoothstep(3, 12, speed));
      const o = i * WAYS + k;
      // Never more in one picture than there is room for on a slow device
      owed[o] = Math.min(owed[o] + often * dt, 1 + spray.max * 0.02);
      for (; owed[o] >= 1; owed[o]--) this.fling(k, i, (kg / often) * (k === SIDE && wings ? 0.35 : 1), -dt * luck(), spin, speed, radius, mud);
    }
    this.thrown += kilos;
  }

  /** One handful of drops by one of the four ways */
  private fling(k: number, i: number, kg: number, after: number, spin: number, speed: number, radius: number, mud: number) {
    const { car, shape, p, v, way, side, air, gust, q } = this;
    const forth = spin < 0 ? -1 : 1, tread = Math.abs(spin);
    const { known } = this, { roll, about } = known;
    if (k !== BOW) { known.next(i * WAYS + k); this.floor = car.wheels[i].contact.y; }
    const size = dropOf(k, spin, speed, radius, roll());
    air.copy(gust);
    let wide = 0.03, spreads = 0.3;
    if (k === FILM || k === TREAD) {
      // Torn off a little behind the road, less and less of it further round. What sticks as a film holds on longer
      let far = Math.min(3.6, 0.16 - (k === FILM ? 0.85 : 0.3) * Math.log(1 - 0.985 * roll()));
      // Over the front wheels of a Formula 1 car small wings keep it low, and the wash of the big one takes it outwards
      const washed = this.open && i < 2;
      if (washed) far = 1.2 * (1 - Math.exp(-far / 1.2));
      // It goes straight up into the arch
      if (far > 1 && !this.open) {
        if (luck() > UNSEEN) { known.over(); return; }
        kg /= UNSEEN;
      }
      const round = forth * far;
      const across = about() * 0.95;
      shape.tread(i, round, across, p, v, after);
      // The thread it hangs on holds it back a little, and pulls it to the sides
      q.copy(car.velocity);
      v.sub(q).multiplyScalar(0.86 + 0.12 * roll()).add(q);
      v.addScaledVector(side, (0.10 * about() + 0.05 * across) * tread);
      v.x += about() * 0.03 * tread; v.y += about() * 0.03 * tread; v.z += about() * 0.03 * tread;
      if (washed) {
        v.y *= 0.55;
        v.addScaledVector(side, 0.1 * speed * (0.4 + roll()));
        air.addScaledVector(side, 0.22 * speed);
      }
      spreads = 0.25 + (k === FILM ? 0.045 : 0.03) * tread;
      // As much as comes off while the tread runs on to where the next handful does
      wide = 0.05 + 0.03 * luck() + 0.1 * (1 - smoothstep(0.0002, 0.0007, size)) + 0.1 * (1 - Math.exp(-kg / 0.25));
      // It does not come off as one: what is flung off while the wheel turns a hand's breadth on is drawn out behind it
      air.addScaledVector(side, 0.05 * Math.min(speed, 30) * luck());
    } else if (k === SIDE) {
      const out = roll() < 0.62 ? 1 : -1;
      this.pressed(i, out, speed, after);
      this.spatter(this.q.set(kg, this.flow[SIDE] / Math.max(speed, 1) / 2, 1), size, mud, after);
      known.over();
      return;
    } else {
      // Heaped up in front of the tyre and thrown on ahead, a little faster than that comes after it
      const across = about(), w = car.wheels[i];
      // Where the tyre goes, not where it points or which way it turns: it may slide sideways or be locked
      const along = Math.abs(q.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation).dot(side)), half = w.axle.tire.width * 0.5;
      p.copy(w.contact).addScaledVector(way, speed * after + along * radius * (0.3 + 0.22 * luck()) + (1 - along) * (half + 0.02)).addScaledVector(side, across * (along * half + (1 - along) * 0.1));
      const lean = 0.35 + 0.6 * luck(), deep = 1 - Math.exp(-this.film[i] / 0.06);
      v.copy(way).multiplyScalar(speed * (1 + 0.2 * Math.cos(lean) * (0.6 + 0.6 * luck())));
      v.addScaledVector(side, across * 0.14 * speed);
      v.y = (0.16 + 0.2 * deep) * speed * Math.sin(lean) + 0.25;
      p.y = Math.max(p.y, this.heightAt(p.x, p.z)) + 0.02 + 0.03 * luck();
      spreads = 0.2 + 0.03 * speed;
      wide = 0.05 + 0.12 * (1 - Math.exp(-kg / 0.4));
      air.set(this.wind.x, 0, this.wind.y);
    }
    const pressed = k === SIDE || k === BOW;
    // The tyre comes after what it has pushed ahead, and may catch it, sooner still when a landing slams it up
    if (pressed) shape.free(p, SIZE + 0.03, after);
    this.send(p, v, air, size, kg, wide, spreads, mud, after, pressed ? 0 : 1 << i, 0);
    known.over();
  }

  /** How deep it is where wheel or side of the body `i` goes now, and how new that is to it */
  private meet(i: number, film: number, speed: number, dt: number) {
    const { calm, burst } = this;
    this.film[i] = film;
    calm[i] = Math.min(film, calm[i] + (film - calm[i]) * (1 - Math.exp((-speed * dt) / YIELDS)));
    burst[i] = film > 0.002 ? (1 - calm[i] / film) * smoothstep(0.002, 0.012, film) : 0;
  }

  /** How the water leaves the side of a tyre it is pressed out from: `column`. @param out 1 away from the car, -1 under it */
  private pressed(i: number, out: number, speed: number, after: number) {
    const { car, way, side, column: { from, foot, rim } } = this;
    const w = car.wheels[i], half = this.broad[i], blunt = this.blunt[i], more = 1 + 0.25 * this.burst[i];
    from.copy(w.contact).addScaledVector(side, out * (half + 0.012)).addScaledVector(way, speed * after + 0.05 + 0.2 * blunt);
    from.y = Math.max(from.y + Math.min(0.6 * this.film[i], 0.2), this.heightAt(from.x, from.z)) + 0.02;
    const { fast, steep, on, out: beside } = jet(this.film[i] / (2 * half), blunt, speed, floats(w.axle.tire.pressure));
    // A wall across the way slams it on ahead, faster than it comes after it itself
    const slams = 1 + 0.5 * blunt;
    this.fan(foot, fast * more, 0.3 * steep, on * slams + 0.06, out * beside);
    this.fan(rim, fast * more, (1.45 - 0.4 * blunt) * steep, on * slams + 0.12, out * beside * 0.8);
  }

  /** Speed of water that leaves at an angle to the ground, so much of it along the way and to the side */
  private fan(to: Vector3, fast: number, steep: number, on: number, beside: number) {
    const { way, side } = this, flat = fast * Math.cos(steep);
    to.set(way.x * on * flat + side.x * beside * flat, fast * Math.sin(steep) + 0.25, way.z * on * flat + side.z * beside * flat);
  }

  /** @returns whether there is a sheet on this wheel */
  private wing(i: number, dt: number, kg: number, speed: number, mud: number) {
    const film = kg / (2000 * this.broad[i] * Math.max(speed, 0.5));
    const enough = film > SHEET && speed > PACE, thick = (kg / Math.max(speed, 1) / 2) * smoothstep(PACE, 7, speed) * smoothstep(SHEET, 2 * SHEET, film);
    for (let out = 1, n = i; n < this.tyreWings; out -= 2, n += 4) {
      this.since[n] += dt;
      // Under the floor of a car that rolls nobody sees it. Of one that slides sideways both ends of the foot throw a wall
      if (!enough || (out < 0 && !this.open && this.blunt[i] < 0.35)) { this.shut(n); continue; }
      this.pressed(i, out, speed, 0);
      this.lay(n, thick, 1 << i, mud);
    }
    return enough;
  }

  /** No more water comes to this wing */
  private shut(n: number) {
    if (!this.on[n]) return;
    this.on[n] = 0;
    this.sheets.shut(n);
  }
  private shutWheel(i: number) {
    this.shut(i);
    if (this.tyreWings > 4) this.shut(i + 4);
  }

  /** Write down the next piece of a wing: how it leaves is in `column`. @param thick kg for every metre of the way @param skip the wheel it comes from */
  private lay(n: number, thick: number, skip: number, mud: number) {
    const { sheets, since, head, was, on, hits, shape, c, flying, feelers } = this;
    const { from, foot, rim } = this.column;
    const life = Math.min(2.4, 0.4 + (1.9 * rim.y) / 9.81);
    // Until the next column is due the last one stays where the water comes from
    // Nor before there is room for it: a car that brakes throws water that is soon down, while all that it threw before still flies
    const pace = Math.max(life / (sheets.columns - 3), 0.012), joins = on[n] === 1 && from.distanceTo(head[n]) < 3, again = joins && (since[n] < pace || !sheets.spare(n));
    if (!again) {
      // Water does not come evenly
      this.surge[n] += (about() - this.surge[n]) * Math.min(1, since[n] * 11);
      // What is over counts for the next one: there are as many as there is room for, however long a picture takes
      since[n] = joins ? Math.min(since[n] - pace, pace) : 0;
    }
    rim.multiplyScalar(1 + 0.3 * this.surge[n]);
    const air = together(eased(0.003, rim.length()), thick, rim.length());
    const id = sheets.place(n, again);
    for (let k = 0; k < FEELERS; k++) {
      fanned(foot, rim, k / (FEELERS - 1), flying);
      const o = n * FEELERS + k;
      if (joins && this.passed[o] > 0) {
        this.passed[o]--;
        c.part = NOTHING;
        c.t = life;
        c.close = this.nearly[o] > 0;
        c.late = this.nearly[o] > 1;
      } else {
        shape.fly(from, flying, air, SIZE, c, 0, skip, undefined, life);
        // Not all four in the same step
        this.passed[o] = c.part === NOTHING ? (joins ? LOOKS : k) : 0;
        this.nearly[o] = c.late ? 2 : c.close ? 1 : 0;
      }
      hits[k] = c.part === NOTHING ? 9 : c.t;
      feelers.note(id * FEELERS + k, from, flying, air, SIZE, c);
    }
    if (!again) was[n].copy(joins ? head[n] : from);
    sheets.add(n, this.column, air, 0, life, hits, thick, mud, joins, from.distanceTo(was[n]), again);
    head[n].copy(from);
    on[n] = 1;
  }

  /** A lump of a wing that has torn off its rim and flies by itself. @param much kg of it, kg for every metre of the way it flies among, and how far from the middle of the bow it was thrown, 0..1, or 1 */
  private spatter({ x: kg, y: thick, z: beside }: Vector3, size: number, mud: number, after: number) {
    const { p, v, air, side, column: { from, foot, rim }, known: { roll, about } } = this;
    fanned(foot, rim, 0.2 + 0.95 * Math.sqrt(roll()), v);
    p.copy(from);
    v.multiplyScalar(0.8 + 0.32 * roll());
    // Before the middle of a bow it finds no way to the side, and not all of it gets over the car
    if (beside < 1) {
      v.addScaledVector(side, (beside - 1) * v.dot(side));
      v.y *= 0.2 + 0.8 * luck();
    }
    const fast = v.length(), stray = 0.07 * fast;
    v.x += about() * stray; v.y += about() * stray; v.z += about() * stray;
    air.set(this.wind.x, 0, this.wind.y).multiplyScalar(0.3);
    this.shape.free(p, SIZE + 0.03, after);
    const lump = 1 - Math.exp(-kg / 0.35);
    this.send(p, v, air, size, kg, 0.05 + 0.13 * lump, 0.22 + (0.02 + 0.016 * lump) * fast, mud, after, 0, 0, thick);
  }

  /** The body where it meets water: that lies deeper than it is high, or is heaped up before it. It is thrown aside at both ends of its bow, and up over that */
  private hull(dt: number, depth: ArrayLike<number>, mud: ArrayLike<number>) {
    const { car, shape, q, u, way, side, outline, sheds, column: { from, foot, rim }, tyreWings } = this;
    const speed = Math.hypot(car.velocity.x, car.velocity.z);
    if (!this.fine || speed < 1) { this.shut(tyreWings); this.shut(tyreWings + 1); return; }
    way.set(car.velocity.x / speed, 0, car.velocity.z / speed);
    side.set(way.z, 0, -way.x);
    u.set(1, 0, 0).applyQuaternion(car.orientation);
    const ax = way.x * u.x + way.z * u.z, az = car.forwardSpeed / Math.max(car.speed, 0.1);
    for (let k = 0; k < 2; k++) {
      const n = tyreWings + k, out = k ? -1 : 1;
      this.since[n] += dt;
      // The corner of the bow on this side, and how far the body reaches to it
      const cx = az * out, cz = -ax * out;
      this.rounded(ax + cx * 0.75, az + cz * 0.75, q);
      const x = q.x, z = q.z, wide = Math.abs(this.rounded(cx, cz, q).x * cx + (q.z - outline.middle) * cz);
      let near = 0, least = Infinity;
      for (let i = 0; i < 4; i++) {
        const w = car.wheels[i], far = (w.side * w.axle.halfTrack - x) ** 2 + (w.axle.z - z) ** 2;
        if (far < least) { least = far; near = i; }
      }
      shape.outside(q.set(x, outline.low - car.spec.cgHeight, z), from);
      // Afloat there is no road under it, but the water has a level
      const open = this.level > -Infinity, road = open ? Math.min(this.level, from.y - outline.low) : car.wheels[near].contact.y, gap = from.y - road;
      const deep = open ? this.level - road : depth[near];
      this.meet(4 + k, deep, speed, dt);
      const over = 0.01 * Math.log(1 + Math.exp((deep * (1 + 0.5 * (1 - Math.exp(-speed / 6))) - gap) / 0.01));
      if (deep < 0.004 || over < 0.002) { this.shut(n); continue; }
      const sinks = Math.min(over, 0.5), thick = 600 * wide * sinks * (1 + 0.6 * this.burst[4 + k]), kg = thick * speed;
      const blunt = 0.6 + 0.4 * Math.abs(ax), more = 1 + 0.2 * this.burst[4 + k];
      const { fast, steep, on, out: beside } = jet(sinks / NOSE, blunt, speed, PLANES);
      from.y = Math.max(road + deep, this.heightAt(from.x, from.z)) + 0.03;
      shape.free(from, SIZE + 0.02);
      // Slammed on ahead as fast as it comes itself: it drives under its rim, and into what falls back
      from.addScaledVector(way, 0.08);
      this.fan(foot, fast * more, 0.35 * steep, on * 1.5, out * beside);
      this.fan(rim, fast * more, 1.3 * steep, on * 1.45, out * beside * 0.45);
      if (speed > PACE) this.lay(n, thick * smoothstep(PACE, 7, speed), 0, mud[near]); else this.shut(n);
      const often = HULLS[0] * this.spray.max * (1 - Math.exp(-kg / HULLS[1]));
      sheds[k] = Math.min(sheds[k] + often * dt, 1 + this.spray.max * 0.02);
      for (; sheds[k] >= 1; sheds[k]--) {
        // Anywhere between the middle of the bow and this corner of it
        const t = luck();
        this.rounded(ax + cx * t, az + cz * t, q);
        shape.outside(u.set(q.x, outline.low - car.spec.cgHeight, q.z), from);
        from.y = Math.max(from.y, road + deep) + 0.03;
        this.spatter(u.set((0.5 * kg) / often, thick, t), dropOf(SIDE, 0, speed, 0.3, luck()), mud[near], -dt * luck());
      }
      this.thrown += kg * dt;
    }
  }

  /** The point of the body's outline that faces most that way, in car axes: a rectangle with round corners */
  private rounded(x: number, z: number, out: Vector3) {
    const { half, long, middle } = this.outline;
    const a = Math.abs(half * x) ** (1 / 3), b = Math.abs(long * z) ** (1 / 3), all = Math.sqrt(Math.sqrt(a ** 4 + b ** 4)) || 1;
    return out.set((Math.sign(x) * half * a) / all, 0, middle + (Math.sign(z) * long * b) / all);
  }

  private readonly feelAgain = (slot: number, _at: Vector3, _v: Vector3, meets: Contact) => {
    const { sheets } = this, column = Math.floor(slot / FEELERS);
    sheets.meets(column, slot % FEELERS, meets.part === NOTHING || meets.part === GROUND ? 9 : sheets.now + meets.t - sheets.read(column)[3]);
  };

  /** Let it fly: where it ends is worked out here and now. @param hop how often it has hit the car already @param among kg for every metre of the way that fly with it */
  private send(at: Vector3, v: Vector3, wind: Vector3, size: number, kg: number, wide: number, spreads: number, mud: number, after: number, skip: number, hop: number, among = 0) {
    const { spray, shape, flights, c, heightAt, flying } = this;
    if (!spray.room || kg <= 0) return;
    const mm = size * 1000;
    const fast = flying.subVectors(v, wind).length(), alone = eased(size, fast), air = among > 0 ? together(alone, among, fast) : alone;
    const life = lasts(mm), { known } = this;
    let sure = known.recall(c);
    const under = sure && c.part !== NOTHING && this.floor === this.floor ? this.floor : heightAt(at.x, at.z);
    this.floor = NaN;
    // The foot of a tyre that is pressed flat reaches a little under the road
    at.y = Math.max(at.y, under + SIZE * 0.6);
    if (sure && c.part === NOTHING) {
      // Only nearly the way of the other one: these are seen
      const stray = 0.02 * v.distanceTo(this.car.velocity);
      v.x += about() * stray; v.y += about() * stray; v.z += about() * stray;
      this.passes(at, v, air, after, life, wind);
    } else if (sure) {
      flownTo(at, v, air, c.t, c.point, wind);
      flownAt(v, air, c.t, c.arrives, wind);
      c.t += after;
      // Unless the road is in its way this time, as when a wheel comes down hard
      sure = c.point.y > under + SIZE * 0.5;
    }
    if (!sure) {
      shape.fly(at, v, air, SIZE, c, after, skip, heightAt, life, wind);
      known.learn(c, c.t - after, c.part !== NOTHING && c.part !== GROUND);
    }
    const { tag } = known;
    known.over();
    const { part, t, close } = c, ends = Math.min(life, t - after);
    const hits = part !== NOTHING && part !== GROUND;
    if (hits && t <= 0) {
      // Before anybody has seen it
      this.p.copy(c.point);
      this.v.copy(c.arrives);
      this.struck.normal.copy(c.normal);
      this.struck.velocity.copy(c.velocity);
      this.strike(this.p, this.v, part, c.wheel, size, kg, mud, Math.min(t, 0), hop, tag);
      return;
    }
    const slot = spray.launch(at, v, air, wind, after, Math.max(ends, 0.001), wide, spreads, Math.min(covers(kg, size), 0.02 + (hop ? 1.4 : 2.4) * wide * wide), part === GROUND ? c.point.y : hits && ends < SOON ? under : heightAt(at.x + v.x * 0.15, at.z + v.z * 0.15), size, mud);
    if (slot < 0) return;
    this.kilos[slot] = kg;
    this.hops[slot] = hop;
    this.tags[slot] = tag;
    this.meets[slot] = hits ? part : NOTHING;
    // It is there before the car can get anywhere else
    if (hits && ends < SOON) flights.forget(slot); else flights.note(slot, at, v, air, SIZE, c, after, wind);
    if (hits) this.expect(slot, c, spray.now + t);
    else if (part === GROUND && !close && mm > 0.8 && luck() < 0.3 && t < life + after) this.crown(c, size, kg, mud, t);
  }

  /** It is known to miss the car: where it comes down, as `CarShape.fly` says it */
  private passes(at: Vector3, v: Vector3, air: number, after: number, life: number, wind: Vector3) {
    const { c } = this, down = landing(at, v, air, SIZE, this.heightAt, wind), end = Math.min(down, life);
    c.t = after + end;
    c.velocity.set(0, 0, 0);
    flownAt(v, air, end, c.arrives, wind);
    if (down > life) { flownTo(at, v, air, end, c.point, wind); return; }
    c.part = GROUND;
    c.point.set(LANDED.x, LANDED.ground, LANDED.z);
    c.normal.set(-LANDED.slopeX, 1, -LANDED.slopeZ).normalize();
  }

  private expect(slot: number, { part, wheel, normal, velocity }: Contact, when: number) {
    this.due[slot] = when;
    this.meets[slot] = part;
    this.where[slot] = wheel;
    const n = this.normals, o = slot * 6;
    n[o] = normal.x; n[o + 1] = normal.y; n[o + 2] = normal.z;
    n[o + 3] = velocity.x; n[o + 4] = velocity.y; n[o + 5] = velocity.z;
    if (this.awaited[slot]) return;
    this.awaited[slot] = 1;
    this.pending[this.waiting++] = slot;
  }

  /** The car did not go where it was going to: what is still in the air meets something else */
  private readonly again = (slot: number, at: Vector3, v: Vector3, meets: Contact) => {
    const { spray } = this;
    const d = spray.read(slot);
    const age = spray.now - d[3], left = d[11] - age, whole = lasts(d[17]);
    const more = this.meets[slot] === NOTHING ? left : whole - age;
    if (more <= 0) return;
    this.tags[slot] = -1;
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
    const { pending, due, spray, normals: n, struck, p, v, q, u, flying, notes: d, each } = this;
    // From the end, where new ones are put
    for (let k = this.waiting - 1; k >= 0; k--) {
      const slot = pending[k], part = this.meets[slot];
      if (part !== NOTHING && due[slot] > spray.now) continue;
      pending[k] = pending[--this.waiting];
      this.awaited[slot] = 0;
      if (part === NOTHING) continue;
      this.meets[slot] = NOTHING;
      const o = slot * each, e = slot * 6, t = Math.max(0, due[slot] - d[o + 3]);
      p.set(d[o], d[o + 1], d[o + 2]);
      v.set(d[o + 4], d[o + 5], d[o + 6]);
      u.set(d[o + 8], d[o + 9], d[o + 10]);
      flownTo(p, v, d[o + 7], t, q, u);
      flownAt(v, d[o + 7], t, flying, u);
      struck.normal.set(n[e], n[e + 1], n[e + 2]);
      struck.velocity.set(n[e + 3], n[e + 4], n[e + 5]);
      this.strike(p.copy(q), v.copy(flying), part, this.where[slot], d[o + 17] / 1000, this.kilos[slot], d[o + 18], due[slot] - spray.now, this.hops[slot], this.tags[slot]);
    }
  }

  /** It hits the car: most of it stays there and runs down, the rest bursts into finer drops that go on along the surface */
  private strike(at: Vector3, v: Vector3, part: number, wheel: number, size: number, kg: number, mud: number, after: number, hop: number, tag: number) {
    const { struck, shape, known } = this;
    const { normal: n, velocity: s } = struck;
    const hard = rebound(v, struck, part === TYRE ? 0.08 : 0.1, part === TYRE ? 0.8 : 0.25);
    // The faster it comes in, the more of it bounces off as fine spray
    const off = part === TYRE ? 0.5 : 0.12 + 0.33 * smoothstep(4, 25, hard);
    const stays = kg * (1 - off);
    if (part === ARCH && wheel >= 0) this.held[wheel] = Math.min(this.held[wheel] + stays, 2);
    // The rest of what hits the body runs off under it, where nobody sees it
    else if (part !== TYRE) this.onBody = Math.min(this.onBody + stays * 0.35, 3);
    if (part === GLASS) this.glass = Math.min(1, this.glass + 3 * kg);
    if (hop >= HOPS || hard < 0.8) return;
    // Under a closed wing or the floor nobody sees it go to and fro: a few go on for all
    const go = part === ARCH && !this.open ? UNSEEN : part === FLOOR ? 0.35 : hop > 1 ? 0.5 : 1;
    if (go < 1) {
      if (luck() > go) return;
      kg /= go;
    }
    const finer = Math.min(size * 0.45, largest(hard));
    this.air.set(this.wind.x + 0.5 * s.x, 0, this.wind.y + 0.5 * s.z);
    known.rebounds(tag);
    this.floor = NaN;
    const last = known.again(this.q, this.u, after);
    if (last > 0) {
      this.send(this.q, this.u, this.flown.copy(this.air), last, kg * off, 0.045, 0.25 + 0.12 * hard, mud, after, 0, hop + 1);
      known.over();
      return;
    }
    // It leaves as a crown: across the surface to all sides, and a little off it
    const fan = 0.16 * hard;
    v.x += about() * fan + n.x * 0.06 * hard; v.y += about() * fan + n.y * 0.06 * hard; v.z += about() * fan + n.z * 0.06 * hard;
    const into = (v.x - s.x) * n.x + (v.y - s.y) * n.y + (v.z - s.z) * n.z;
    if (into < 0.15) v.addScaledVector(n, 0.15 - into);
    at.addScaledVector(n, SIZE * 0.5);
    shape.free(at, SIZE, after);
    known.starting(at, v, after, finer);
    this.send(this.q.copy(at), this.u.copy(v), this.flown.copy(this.air), finer, kg * off, 0.045, 0.25 + 0.12 * hard, mud, after, 0, hop + 1);
    known.over();
  }
  private readonly flown = new Vector3();

  /** Heavy drops on wet ground: a ring that runs outwards, and out of its middle a few drops thrown up again */
  private crown({ point, normal, arrives }: Contact, size: number, kg: number, mud: number, after: number) {
    const { spray, u, q } = this;
    const hard = Math.abs(arrives.y), { x, y, z } = point, { x: vx, z: vz } = arrives;
    const share = Math.min(1, size / 0.004);
    q.set(x + about() * 0.05, 0, z + about() * 0.05);
    // It lies on the ground, and would be hidden by it a centimetre further down
    q.y = Math.max(this.ground(q.x, q.z), this.level) + 0.008;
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
      const each = leaves / Math.floor(dripping[i]), { known } = this, { roll, about } = known, group = 4 * WAYS + i;
      known.state(group, Math.log(1 + car.speed) * 14, back, i < 4 ? car.wheels[i].steerAngle * 20 : 0, i < 4 ? car.wheels[i].travel * 25 : 0, 0);
      for (; dripping[i] >= 1; dripping[i]--) {
        const road = 0.02 - car.spec.cgHeight;
        known.next(group);
        if (i < 4) {
          const w = car.wheels[i];
          q.set(w.side * (w.axle.halfTrack + about() * w.axle.tire.width * 0.5), road + 0.2 + 0.1 * roll(), w.axle.z + back * (w.tire.radius + 0.07 + 0.05 * roll()));
        } else q.set(about() * 0.75, road + 0.16 + 0.12 * roll(), back * (car.spec.rear.z * -1 + 0.75 + 0.2 * roll()));
        const after = -dt * luck();
        shape.outside(q, q, after);
        shape.free(q, SIZE, after);
        shape.velocityAt(q, u, -1, after);
        u.x += about() * (0.25 + 0.03 * car.speed); u.y += about() * (0.2 + 0.02 * car.speed); u.z += about() * (0.25 + 0.06 * car.speed);
        flown.set(this.wind.x + car.velocity.x * 0.5, 0, this.wind.y + car.velocity.z * 0.5);
        this.send(q, u, flown, Math.min(0.0042, largest(0.7 * car.speed)) * (0.7 + 0.5 * roll()), each, 0.04 + 0.0025 * car.speed, 0.45 + 0.05 * car.speed, mud[i & 3], after, 0, HOPS - 1);
        known.over();
      }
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
    this.known.clear();
    this.forgo();
    this.onBody = 0;
    for (const a of [this.owed, this.sticks, this.held, this.dripping, this.surge, this.film, this.calm, this.burst, this.sheds]) a.fill(0);
    this.glass = 0;
    this.on.fill(0);
  }

  dispose() {
    this.spray.dispose();
    this.sheets.dispose();
  }
}
