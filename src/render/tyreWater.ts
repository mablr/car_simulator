/**
 * What a rolling tyre does with the water on a road, in numbers and without anything to draw.
 *
 * Four things happen to it (Weir, Strange and Heffley, FHWA, 1978; angles and speeds after the tyre model of the FHWA splash and
 * spray tool, Flintsch et al., HRT-15-062, and Viner et al., SURF 2012). A film sticks to the rubber and is flung off all round
 * the wheel; the grooves carry water up behind it; what fits into neither is pushed out to the sides and on ahead.
 * As in that tool each takes its share in this order until nothing is left.
 */

const WATER = 1000;
const AIR = 1.2;
/** Kinematic viscosity of air, m²/s, and surface tension of water, N/m */
const VISCOSITY = 1.5e-5;
const TENSION = 0.0728;
const G = 9.81;

/** Thickness of what sticks to rubber, m */
const STICKS = 0.0001;
/** Share of a tread that is groove, and share of the water in them that goes up with the rubber instead of staying on the road, which grows with the speed */
const VOID = 0.3;
const LIFTS = 0.4;
/** Drops break up in the air where that pushes harder on them than their skin can hold: at this ratio of the two */
const WEBER = 12;
/** Larger ones do not last in falling, m */
const LARGEST = 0.0055;

/** The four of them, in the order they take their share */
export const FILM = 0;
export const TREAD = 1;
export const SIDE = 2;
export const BOW = 3;
export const WAYS = 4;

/**
 * Water that leaves a tyre by each of the four, kg/s.
 * @param film depth of the water it meets, m @param width of the tyre, m @param grooves their depth, mm
 * @param speed of the hub over the ground, and `spin` of the tread round it, m/s
 */
export function shareOut(film: number, width: number, grooves: number, speed: number, spin: number, out: Float64Array) {
  const ground = Math.abs(speed), tread = Math.abs(spin);
  // A wheel that spins on the spot soon has dug itself dry: water comes back no faster than it can run under it
  const met = film * width * Math.max(ground, Math.min(tread * 0.12, 1.5)) * WATER;
  // Below some 25 km/h rubber keeps what sticks to it
  const flings = Math.min(1, Math.max(0, (tread - 5) / 9));
  let left = met;
  out[FILM] = Math.min(left, STICKS * width * tread * WATER) * flings;
  left -= out[FILM];
  // Grooves take in what they can hold, and slicks have none
  const holds = VOID * grooves * 0.001 * width * WATER, taken = Math.min(left, holds * Math.max(ground, tread * 0.12));
  // A wheel that does not turn lifts nothing
  out[TREAD] = taken * Math.min(0.85, LIFTS + 0.006 * Math.max(0, tread - 12)) * Math.min(1, tread / Math.max(ground, 0.1)) * Math.min(1, tread / 4);
  // What finds no room is pressed out. The slower, the more of it runs ahead of the tyre
  left -= taken;
  // One that spins paddles as well: its shoulders and blocks throw up behind them what comes back under it
  const churns = tread > ground ? 0.6 * (1 - ground / tread) * left * Math.min(1, tread / 8) : 0;
  out[TREAD] += churns;
  left -= churns;
  const ahead = 0.3 / (1 + ground / 9);
  out[BOW] = left * ahead;
  out[SIDE] = left * (1 - ahead);
  return out;
}

/** Where the water goes that something pushes aside, seen from the road; `jet` fills it in */
export const JET = { fast: 0, steep: 0, on: 0, out: 0 };

/**
 * Water that something runs into turns aside along it and keeps most of its speed as seen from there: turned by an angle, it
 * leaves over the road at twice the sine of half of that angle times the speed. So a splash is as fast as what makes it, and a deep
 * one next to its width is turned further, because it finds no way out below. It goes up at 40 degrees slowly and at 20 where a tyre
 * floats (Maltby and Slatter, in Gooden, NLR-TP-2001-204), and past that speed the tyre rides on the water and shoves it aside less.
 * @param deep of the water next to how wide the thing is @param blunt 0 for a rolling tyre, 1 for a wall across the way
 * @param speed m/s @param floats speed at which it would, m/s
 */
export function jet(deep: number, blunt: number, speed: number, floats: number) {
  const full = 1 - Math.exp(-deep / 0.3), turned = 0.36 + 0.46 * full + 1.05 * blunt, half = Math.sin(turned / 2);
  const fast = (2 * half * speed * (1 - 0.32 * blunt)) / (1 + (speed / (1.25 * floats)) ** 2) ** 0.25;
  const steep = 0.35 + 0.35 * Math.exp(-speed / (0.5 * floats)) + 0.21 * (1 - Math.exp(-deep / 0.35)) + 0.08 * blunt;
  JET.fast = fast;
  JET.steep = steep;
  // It leaves at right angles to the front along which it is turned
  JET.on = half;
  JET.out = Math.sqrt(1 - half * half);
  return JET;
}

/** Speed at which a tyre floats, m/s (AMJ 25X1591). @param pressure Pa */
export const floats = (pressure: number) => 17.6 * Math.sqrt(pressure / 1e5);

/**
 * How fast air slows many drops that fly together, 1/s: the first of them set it going, and the rest fly in their lee (Gooden, ICAS
 * 2012). But as a whole they push against
 * the air as well, with the square of their speed. @param alone what a single drop of them would feel @param kg thrown out over every metre of the way @param speed m/s
 */
export function together(alone: number, kg: number, speed: number) {
  const whole = 0.5 + 0.05 * speed;
  return Math.min(alone, whole + Math.max(0, alone - whole) / (1 + kg / 0.5));
}

/** Drag coefficient of a drop: a sphere (Schiller and Naumann) that air presses flat once it is large */
function dragOf(size: number, speed: number) {
  const re = Math.max((speed * size) / VISCOSITY, 1e-3);
  const flat = 1 + 1.1 * (size / 0.0055) ** 2;
  return (re < 1000 ? (24 / re) * (1 + 0.15 * re ** 0.687) : 0.44) * flat;
}

/** How fast air slows a drop at that speed through it, 1/s. @param size its diameter, m */
export const slowing = (size: number, speed: number) => (0.75 * dragOf(size, speed) * AIR * speed) / (WATER * size);

/** The speed it falls at in the end, m/s */
export function terminal(size: number) {
  let v = Math.min(9, 4000 * size);
  for (let i = 0; i < 12; i++) v = 0.5 * (v + Math.sqrt((4 * G * size * WATER) / (3 * AIR * dragOf(size, v))));
  return v;
}

/**
 * Drag in proportion to speed has an exact solution, the real one has not: the rate for which the drop has come just as far after
 * `t` s as with the square of its speed.
 */
export function evenly(size: number, speed: number, t = 0.3) {
  // What drag there is falls into a part that goes with the speed, as in honey, and one with its square
  const v = Math.max(speed, 0.5 * terminal(size)), honey = (18 * VISCOSITY * AIR) / (WATER * size * size), square = Math.max(slowing(size, v / 2) - honey, 1e-4) / (v / 2);
  const far = Math.log(1 + ((square * v) / honey) * (1 - Math.exp(-honey * t))) / (square * v * t);
  // (1 - exp(-y)) / y = far
  let y = Math.max(2 * (1 - far), far < 0.5 ? 1 / far : 0);
  for (let i = 0; i < 6; i++) {
    const e = Math.exp(-y);
    y = Math.max(1e-3, y - ((1 - e) / y - far) / ((e * (y + 1) - 1) / (y * y)));
  }
  // And it must not sink faster than it can
  return Math.max(y / t, 0.6 * (G / terminal(size)));
}

/** Places of the table below along the logarithm of size and of speed, for sizes of 0.02 mm to 7 mm and up to 110 m/s */
const [SIZES, SPEEDS, FINEST, PER_SIZE, PER_SPEED] = [44, 36, Math.log(2e-5), 43 / Math.log(350), 35 / Math.log(111)];
let slow: Float32Array | undefined;

/** `evenly` looked up, as hundreds of drops ask for it in every picture. Three hundredths off at the most */
export function eased(size: number, speed: number) {
  if (!slow) {
    slow = new Float32Array(SIZES * SPEEDS);
    for (let i = 0; i < SIZES; i++) for (let j = 0; j < SPEEDS; j++) slow[i * SPEEDS + j] = Math.log(evenly(Math.exp(FINEST + i / PER_SIZE), Math.exp(j / PER_SPEED) - 1));
  }
  const x = Math.min(SIZES - 1.001, Math.max(0, (Math.log(size) - FINEST) * PER_SIZE)), y = Math.min(SPEEDS - 1.001, Math.log(1 + speed) * PER_SPEED);
  const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, k = i * SPEEDS + j;
  return Math.exp((slow[k] * (1 - g) + slow[k + 1] * g) * (1 - f) + (slow[k + SPEEDS] * (1 - g) + slow[k + SPEEDS + 1] * g) * f);
}

/** The largest that hold together at that speed through the air, m */
export const largest = (speed: number) => Math.min(LARGEST, (WEBER * TENSION) / (AIR * Math.max(speed, 1) ** 2));

/** What a wheel flings off its skin: threads as thick as its turning can pull them, which goes with one over the speed (as in rotary atomisers), m */
export const threads = (spin: number, radius: number) => Math.min(2.6 * Math.sqrt((TENSION * radius) / WATER) / Math.max(Math.abs(spin), 2), LARGEST);

/** Diameter that stands for the drops of each way, m. @param u 0..1, by chance: half of the water is in drops smaller than at 0.5 */
export function dropOf(way: number, spin: number, speed: number, radius: number, u: number) {
  const tread = Math.abs(spin);
  // Sheets pushed out come apart late, when they have already slowed down
  const middle = way === FILM ? Math.min(threads(tread, radius), largest(tread)) : way === TREAD ? Math.min(largest(tread * 0.8), 0.0032) : largest(4 + 0.42 * Math.abs(speed));
  // Spread evenly in the logarithm, about as wide as measured sprays (standard deviation 0.45)
  return Math.min(LARGEST, middle * Math.exp(1.55 * (u - 0.5)));
}

/**
 * Area that this much water in drops of about that size takes out of the light, m². Their shadows, 1.5 times the volume over the
 * diameter; a third more for the finer half among them (Sauter mean), and as much again of what they bend aside instead of hiding.
 */
export const covers = (kg: number, size: number) => (2.8 * kg) / (WATER * size);

/**
 * How fast the air goes up behind a car whose wings push it down, m/s: what it is pressed onto the road with is what it throws
 * up behind it every second. @param lift areas of lift, m², less than 0 for downforce
 */
export const upwash = (speed: number, lift: number, span = 1.9) => Math.min(0.34, Math.max(0, -lift) / (Math.PI * 0.5 * span * span * 2)) * Math.abs(speed);
