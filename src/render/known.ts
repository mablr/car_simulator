import { Quaternion, Vector3 } from 'three';
import type { Vehicle } from '../physics/vehicle';
import { Contact, NOTHING } from './carShape';

/** Rolls of the dice that each remembers, and what else: how it was then, what it met, how long it took, whether that was near the car; normal and speed of that, seen from the car */
const DICE = 16;
const FACTS = 11;
/** How many each group remembers, and how often one is worked out anew all the same */
const EACH = 32;
const ANEW = 1 / 12;
const UNKNOWN = -1;
/** Numbers that tell how a wheel throws */
const STATE = 6;
/** Things that hit the car sooner than this, s, hit it at the same place whatever the driver does in between */
export const SOON = 0.1;

const _v = new Vector3();

/**
 * A wheel that rolls on throws its water as it did a moment ago: nearly all of what goes up into the arch ends there, after the
 * same few hundredths of a second. So each group of throws remembers the last ones, by the rolls of the dice that they were made of, and what became of them.
 * Whoever throws the next one rolls the same dice as one of them, and need not ask again what that meets. How it leaves is
 * always worked out for the moment it does.
 */
export class Known {
  private readonly dice: Float32Array;
  private readonly facts: Float64Array;
  /** Where from and how fast, seen from the car, and how large, for those that no dice tell that of */
  private readonly starts: Float64Array;
  private readonly states: Float64Array;
  private readonly version: Int32Array;
  /** How often each has rolled its dice */
  private readonly rolled: Int32Array;
  private readonly all: number;
  /** Which one is being thrown, and the next of its dice */
  private one = -1;
  private die = 0;
  private shaped = 0;
  private readonly turn = new Quaternion();
  private readonly back = new Quaternion();

  constructor(groups: number, private readonly car: Vehicle) {
    this.dice = new Float32Array(groups * EACH * DICE);
    // And as many again for what comes back off the car
    const all = this.all = groups * EACH;
    this.facts = new Float64Array(2 * all * FACTS);
    this.starts = new Float64Array(2 * all * 7);
    this.rolled = new Int32Array(all);
    this.states = new Float64Array(groups * STATE).fill(NaN);
    this.version = new Int32Array(groups).fill(1);
  }

  /** Once in each step. @param shaped `CarShape.shaped`: when that has changed nothing holds that is known, nor of those in the air how they come back off the car */
  follow(shaped = 0) {
    if (shaped !== this.shaped) {
      this.shaped = shaped;
      for (let g = 0; g < this.version.length; g++) this.version[g]++;
      for (let k = 0; k < this.all; k++) this.rolled[k]++;
    }
    this.turn.copy(this.car.orientation);
    this.back.copy(this.turn).conjugate();
  }

  /** How a group throws now, each number divided by how much it may change. When it has, all that is known about it is worth nothing. */
  state(group: number, a: number, b: number, c: number, d: number, e: number, f = 0) {
    const { states: s } = this, o = group * STATE;
    if (Math.abs(a - s[o]) < 1 && Math.abs(b - s[o + 1]) < 1 && Math.abs(c - s[o + 2]) < 1 && Math.abs(d - s[o + 3]) < 1 && Math.abs(e - s[o + 4]) < 1 && Math.abs(f - s[o + 5]) < 1) return;
    s[o] = a; s[o + 1] = b; s[o + 2] = c; s[o + 3] = d; s[o + 4] = e; s[o + 5] = f;
    this.version[group]++;
  }

  /** The next one of a group is about to be thrown: `roll` gives its dice until `over`. */
  next(group: number) {
    const one = group * EACH + Math.floor(Math.random() * EACH), o = one * FACTS;
    this.one = one;
    this.die = 0;
    if (this.facts[o] === this.version[group] && Math.random() >= ANEW) return;
    // All of its dice at once, and they stay whatever becomes of it: or those would be thrown too seldom that are asked about every time, or not seen
    this.facts[o] = this.version[group];
    this.facts[o + 1] = UNKNOWN;
    this.rolled[one]++;
    for (let k = one * DICE, end = k + DICE; k < end; k++) this.dice[k] = Math.random();
  }

  over() { this.one = -1; }

  /** To know the one that is being thrown by later on, or -1: see `rebounds` */
  get tag() { return this.one < 0 || this.one >= this.all ? -1 : this.one + this.all * this.rolled[this.one]; }

  /** The one with this tag has hit the car, and comes back off it much as it did the last time. Again until `over`. */
  rebounds(tag: number) {
    const { all, facts: f } = this, one = tag % all, times = Math.floor(tag / all), o = (all + one) * FACTS;
    if (tag < 0 || times !== this.rolled[one]) { this.one = -1; return; }
    this.one = all + one;
    if (f[o] === times) return;
    f[o] = times;
    f[o + 1] = UNKNOWN;
    this.starts[this.one * 7 + 6] = 0;
  }

  /** Let it start as it did the last time, `after` s from now. @returns the size of its drops, or 0 if it never has: then tell where it starts, by `starting` */
  again(at: Vector3, v: Vector3, after: number) {
    const { starts: s, car } = this, o = this.one * 7;
    if (this.one < 0 || s[o + 6] === 0) return 0;
    at.set(s[o], s[o + 1], s[o + 2]).applyQuaternion(this.turn).add(car.position).addScaledVector(car.velocity, after);
    v.set(s[o + 3], s[o + 4], s[o + 5]).applyQuaternion(this.turn).add(car.velocity);
    return s[o + 6];
  }
  starting(at: Vector3, v: Vector3, after: number, size: number) {
    const { starts: s, car } = this, o = this.one * 7;
    if (o < 0) return;
    _v.copy(at).addScaledVector(car.velocity, -after).sub(car.position).applyQuaternion(this.back);
    s[o] = _v.x; s[o + 1] = _v.y; s[o + 2] = _v.z;
    _v.copy(v).sub(car.velocity).applyQuaternion(this.back);
    s[o + 3] = _v.x; s[o + 4] = _v.y; s[o + 5] = _v.z;
    s[o + 6] = size;
  }

  readonly roll = () => (this.one < 0 ? Math.random() : this.dice[this.one * DICE + this.die++]);

  /** About 0, seldom more than 1 */
  readonly about = () => this.roll() + this.roll() - 1;

  /** What the one that is thrown is going to meet, if that is known: `out.t` is from when it leaves. Not where, nor how fast it arrives */
  recall(out: Contact) {
    const { facts: f, one, car } = this, o = one * FACTS;
    if (one < 0 || f[o + 1] === UNKNOWN) return false;
    out.part = f[o + 1];
    out.wheel = f[o + 2];
    out.t = f[o + 3];
    out.close = f[o + 4] > 0;
    out.late = f[o + 4] > 1;
    if (out.part === NOTHING) return true;
    out.normal.set(f[o + 5], f[o + 6], f[o + 7]).applyQuaternion(this.turn);
    out.velocity.set(f[o + 8], f[o + 9], f[o + 10]).applyQuaternion(this.turn).add(car.velocity);
    return true;
  }

  /** That was the answer. @param t s after it has left @param hits whether that is the car. Those that hit it late are asked about every time. */
  learn({ part, wheel, close, late, normal, velocity }: Contact, t: number, hits: boolean) {
    const { facts: f, one } = this, o = one * FACTS;
    if (one < 0) return;
    f[o + 1] = !hits ? NOTHING : t > SOON ? UNKNOWN : part;
    f[o + 2] = wheel;
    f[o + 3] = t;
    f[o + 4] = late ? 2 : close ? 1 : 0;
    if (!hits) return;
    _v.copy(normal).applyQuaternion(this.back);
    f[o + 5] = _v.x; f[o + 6] = _v.y; f[o + 7] = _v.z;
    _v.copy(velocity).sub(this.car.velocity).applyQuaternion(this.back);
    f[o + 8] = _v.x; f[o + 9] = _v.y; f[o + 10] = _v.z;
  }

  clear() {
    this.facts.fill(0);
    this.rolled.fill(0);
    this.one = -1;
  }
}
