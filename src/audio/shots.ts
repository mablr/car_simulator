import { Filter, noise, TWO_PI } from './voice';

/** Sounds that happen once and are drawn up before the drive begins. Each returns one take, at most 1 loud. */

/** One crash: a heavy structural thump, crisp contact crack, buckling sheet-metal/carbon crunch and dry debris scatter */
export function crash(rate: number) {
  const dur = 0.85;
  const out = new Float32Array(Math.round(rate * dur));
  const thumpLp = new Filter(rate, 135, 0.7);
  const dcBlock = new Filter(rate, 30, 0.7);
  const crackLo = new Filter(rate, 1150, 0.8);
  const crackHi = new Filter(rate, 2500, 0.7);

  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const n = noise();
    const rise = Math.min(1, t * 2200);

    // Pitch-dropping structural body thump (88 -> 34 Hz) + heavy low-passed impact punch
    const freq = 34 + 54 * Math.exp(-t / 0.042);
    phase += (TWO_PI * freq) / rate;
    const thumpBody = Math.sin(phase) * Math.exp(-t / 0.075) * 0.78;
    thumpLp.run(n);
    const thumpNoise = thumpLp.low * Math.exp(-t / 0.095) * 2.1;

    // Sharp broadband contact crack transient
    const crackEnv = Math.exp(-t / 0.0085);
    const crack = (crackLo.run(n) * 0.95 + crackHi.run(n) * 0.65) * crackEnv;

    let sample = rise * (thumpBody + thumpNoise + crack);
    dcBlock.run(sample);
    sample -= dcBlock.low;
    out[i] = sample;
  }

  // Waveshaped broadband sheet-metal / carbon-fibre crumple bursts (zero pure sine beeps)
  const crumples = 5;
  for (let c = 0; c < crumples; c++) {
    const start = c === 0 ? 0.004 : 0.012 + (c - 1) * 0.042 + Math.random() * 0.028;
    const decay = 0.024 + 0.036 * Math.random();
    const from = Math.floor(start * rate);
    const len = Math.min(Math.floor(decay * 6 * rate), out.length - from);
    if (len <= 0) continue;
    const mid = new Filter(rate, 360 + 180 * Math.random(), 1.05);
    const bite = new Filter(rate, 1180 + 520 * Math.random(), 0.9);
    const amp = (0.55 + 0.35 * Math.random()) * Math.exp(-start / 0.14);
    for (let i = 0; i < len; i++) {
      const lt = i / rate;
      const n = noise();
      const env = Math.min(1, lt * 900) * Math.exp(-lt / decay);
      const crunch = Math.tanh((mid.run(n) * 1.3 + bite.run(n) * 0.95) * (1.8 + 1.4 * env));
      out[from + i] += amp * env * crunch;
    }
  }

  // Dry pitchless debris clatter (plastic trim, gravel, loosened parts settling on asphalt)
  ticks(
    out,
    rate,
    80,
    () => 0.018 + Math.random() ** 1.7 * 0.66,
    (t) => 0.55 * Math.exp(-t / 0.24),
  );

  // Clean 45 ms fade-out at tail so nothing clicks
  const fade = Math.min(out.length, Math.round(rate * 0.045));
  for (let i = 0; i < fade; i++) {
    const k = out.length - fade + i;
    out[k] *= (fade - 1 - i) / fade;
  }
  return loudest(out);
}

/** Glass going to pieces: a hard crack, then hundreds of crumbs ringing as they land */
export function shatter(rate: number) {
  const out = new Float32Array(Math.round(rate * 1.1));
  for (let i = 0; i < rate * 0.05; i++) out[i] += noise() * Math.exp(-i / rate / 0.008) * 0.9;
  for (let n = 0; n < 150; n++) {
    const start = n < 50 ? Math.random() * 0.05 : 0.12 + -Math.log(1 - Math.random() * 0.97) * 0.16;
    const pitch = 2600 + 7000 * Math.random() ** 1.4;
    const [from, ring, level] = [Math.floor(start * rate), 0.004 + 0.02 * Math.random(), (0.05 + 0.2 * Math.random()) * Math.exp(-start * 2)];
    const len = Math.min(Math.floor(ring * 5 * rate), out.length - from);
    for (let i = 0; i < len; i++) out[from + i] += level * Math.exp(-i / rate / ring) * (Math.sin((TWO_PI * pitch * i) / rate) + 0.5 * Math.sin((TWO_PI * pitch * 1.71 * i) / rate));
  }
  return loudest(out);
}

/** Dry ticks with no pitch: a bright click each, shaped by how fast it dies away */
function ticks(out: Float32Array, rate: number, count: number, when: () => number, level: (at: number) => number) {
  for (let n = 0; n < count; n++) {
    const start = when();
    const from = Math.floor(start * rate);
    const decay = 0.0004 + 0.0016 * Math.random() ** 2;
    const loud = level(start) * (0.15 + 0.85 * Math.random() ** 3);
    // Bright, but nothing up where only tiny bells would be
    const keep = 0.14 + 0.24 * Math.random();
    let [low, slow] = [0, 0];
    const len = Math.min(Math.floor(decay * 7 * rate), out.length - from);
    for (let i = 0; i < len; i++) {
      low += (noise() - low) * keep;
      slow += (low - slow) * 0.1;
      out[from + i] += loud * Math.exp(-i / rate / decay) * (low - slow);
    }
  }
}

/**
 * A side window letting go: the tension in the pane goes off all at once, a dull bang with a dense crunch on top.
 * Its dice are far too small to ring at a pitch anyone could hear, unlike the shards of a jar.
 */
export function temperedBurst(rate: number) {
  const out = new Float32Array(Math.round(rate * 0.45));
  let [low, slow] = [0, 0];
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const hiss = noise();
    low += (hiss - low) * 0.09;
    slow += (hiss - slow) * 0.45;
    const rise = Math.min(1, t * 4000);
    out[i] = rise * (
      1.0 * Math.sin(TWO_PI * (190 * t + 5 * (1 - Math.exp(-t / 0.012)))) * Math.exp(-t / 0.022) // the thump of the whole pane
      + 2.6 * low * Math.exp(-t / 0.03)
      + 0.75 * (hiss - slow) * Math.exp(-t / 0.007)
      + 0.2 * (hiss - slow) * Math.exp(-t / 0.05)
    );
  }
  // Dice grinding against each other in the frame
  ticks(out, rate, 420, () => 0.004 - Math.log(1 - Math.random() * 0.98) * 0.05, (t) => 0.75 * Math.exp(-t / 0.12));
  return loudest(out);
}

/** A windscreen cracking: a thud, as the film deadens it, and a few dry snaps as cracks run on */
export function laminatedCrack(rate: number) {
  const out = new Float32Array(Math.round(rate * 0.5));
  let low = 0;
  for (let i = 0; i < rate * 0.2; i++) {
    const t = i / rate;
    low += (noise() - low) * 0.06;
    out[i] = Math.min(1, t * 3000) * (0.8 * Math.sin(TWO_PI * 120 * t) * Math.exp(-t / 0.03) + 3 * low * Math.exp(-t / 0.022));
  }
  ticks(out, rate, 26, () => 0.002 - Math.log(1 - Math.random() * 0.97) * 0.07, (t) => 1.5 * Math.exp(-t / 0.15));
  ticks(out, rate, 130, () => Math.random() * 0.05, () => 0.45);
  return loudest(out);
}

/** A pane's worth of dice pouring onto the road, like a bucket of gravel but lighter and brighter */
export function dicePour(rate: number) {
  const out = new Float32Array(Math.round(rate * 1.3));
  // Thickest a moment after the first ones land, then a few stragglers hopping about
  ticks(out, rate, 1100, () => 0.42 * (Math.random() + Math.random()) * 0.75 + 0.02, () => 0.5);
  ticks(out, rate, 140, () => 0.3 - Math.log(1 - Math.random() * 0.97) * 0.2, (t) => 0.55 * Math.exp(-t / 0.7));
  return loudest(out);
}

/** Stone giving way: a dull blow, a hoarse grinding as it breaks up, then lumps thudding down. Nothing in it rings. */
export function rubble(rate: number) {
  const out = new Float32Array(Math.round(rate * 1.5));
  const [grit, lid] = [new Filter(rate, 480, 0.8), new Filter(rate, 1700, 0.6)];
  let [at, length, hold] = [1, 1, 0];
  for (let i = 0; i < rate * 0.9; i++) {
    const t = i / rate;
    // Block grates over block, in jerks that get slower
    if (++at >= length) [at, length, hold] = [0, (rate * (0.4 + 1.2 * Math.random())) / (70 - 45 * Math.min(1, t * 1.5)), 0.2 + 0.8 * Math.random()];
    const jerk = hold * (1 - at / length) * Math.min(1, (at / length) * 10);
    if (i % 32 === 0) grit.tune(620 - 260 * Math.min(1, t * 2));
    lid.run(Math.tanh(grit.run(noise()) * (0.25 + 3.2 * jerk)));
    out[i] = 0.75 * lid.low * Math.min(1, t * 400) * Math.exp(-t / 0.2);
  }
  for (let n = 0; n < 34; n++) {
    const start = n ? -Math.log(1 - Math.random() * 0.96) * 0.3 : 0;
    const heavy = n ? 0.1 + 0.45 * Math.random() ** 2 : 1;
    const [from, decay] = [Math.floor(start * rate), 0.014 + 0.05 * heavy];
    const smooth = 0.03 + 0.09 * (1 - heavy) * Math.random();
    let low = 0;
    const len = Math.min(Math.floor(decay * 6 * rate), out.length - from);
    for (let i = 0; i < len; i++) {
      const t = i / rate;
      low += (noise() - low) * smooth;
      out[from + i] += heavy * Math.exp(-t / decay - start) * Math.min(1, t * 900) * (low * 3 + 0.5 * Math.sin(TWO_PI * (55 + 70 * (1 - heavy)) * t));
    }
  }
  return loudest(out);
}

function loudest(out: Float32Array<ArrayBuffer>) {
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-6);
  return out.map((v) => v / peak);
}

/** A tyre letting go: a sharp crack, a boom from the wheel arch and the rest of the air rushing out */
export function burst(rate: number) {
  let low = 0;
  const len = Math.round(rate * 0.6);
  const out = new Float32Array(len);
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / rate;
    const hiss = noise();
    low += (hiss - low) * 0.25;
    const v = hiss * Math.exp(-t / 0.006) + 1.6 * low * Math.exp(-t / 0.045) + 0.7 * Math.sin(TWO_PI * 85 * t) * Math.exp(-t / 0.05) + 0.1 * hiss * Math.exp(-t / 0.18);
    out[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const inv = 1 / peak;
  for (let i = 0; i < len; i++) out[i] *= inv;
  return out;
}

/** One thing struck: a few tones that die away, each `[pitch Hz, loudness, seconds]` */
function ring(out: Float32Array, rate: number, start: number, tones: readonly (readonly [number, number, number])[], level: number) {
  const from = Math.floor(start * rate);
  for (const [pitch, loud, decay] of tones) {
    const len = Math.min(Math.floor(decay * 7 * rate), out.length - from);
    const step = (TWO_PI * pitch) / rate;
    const fall = Math.exp(-1 / (rate * decay));
    let now = level * loud;
    for (let i = 0; i < len; i++, now *= fall) out[from + i] += now * Math.min(1, i / (rate * 0.0004)) * Math.sin(step * i);
  }
}

/** Fibres giving way: short, dry, and coloured by the hollow of the split */
function snap(out: Float32Array, rate: number, start: number, level: number, pitch: number, decay: number) {
  const from = Math.floor(start * rate);
  const [low, high] = [new Filter(rate, pitch, 2.2), new Filter(rate, pitch * 2.3, 1.6)];
  const len = Math.min(Math.floor(decay * 7 * rate), out.length - from);
  for (let i = 0; i < len; i++) {
    const t = i / rate;
    const hiss = noise() * Math.exp(-t / decay);
    out[from + i] += level * (low.run(hiss) * 1.5 + high.run(hiss) * 0.8 + 0.25 * hiss * Math.exp(-t / 0.0015));
  }
}

/** A trunk or a wooden pole struck: a full, short knock, and bark crunching */
export function woodKnock(rate: number) {
  const out = new Float32Array(Math.round(rate * 0.5));
  // Rooted wood is well damped: the tones are gone before they sing
  ring(out, rate, 0, [[82, 1, 0.045], [148, 0.8, 0.032], [263, 0.6, 0.022], [417, 0.4, 0.014], [690, 0.25, 0.009]], 0.8);
  for (let n = 0; n < 26; n++) {
    const t = -Math.log(1 - Math.random() * 0.96) * 0.05;
    snap(out, rate, t, 0.55 * Math.random() * Math.exp(-t / 0.09), 420 + 900 * Math.random(), 0.002 + 0.006 * Math.random());
  }
  return loudest(out);
}

/** A trunk breaking through: the big crack, splinters after it, and the groan of what still holds as it goes over */
export function woodCrack(rate: number) {
  const out = new Float32Array(Math.round(rate * 2));
  ring(out, rate, 0, [[64, 1, 0.07], [121, 0.6, 0.05]], 0.7);
  for (const [t, loud] of [[0, 1], [0.028, 0.75], [0.075, 0.9], [0.16, 0.5]]) snap(out, rate, t, loud * 1.3, 480 + 260 * Math.random(), 0.011);
  for (let n = 0; n < 70; n++) {
    const t = -Math.log(1 - Math.random() * 0.98) * 0.26;
    snap(out, rate, t, 0.75 * Math.random() ** 1.5 * Math.exp(-t / 0.5), 520 + 1300 * Math.random(), 0.0015 + 0.006 * Math.random());
  }
  // The groan is itself a row of tiny snaps, ever closer together
  let at = 0.3;
  let hollow = 330;
  while (at < 1.55) {
    const t = (at - 0.3) / 1.25;
    hollow += (Math.random() - 0.5) * 26;
    snap(out, rate, at, 0.3 * Math.sin(Math.PI * Math.min(1, t * 1.05)) * (0.4 + 0.6 * Math.random()), hollow, 0.0045);
    at += (0.034 - 0.018 * t) * (0.6 + 0.8 * Math.random());
  }
  return loudest(out);
}

/** A crown comes down: a soft heavy blow, branches breaking under it, leaves settling */
export function treeFall(rate: number) {
  const out = new Float32Array(Math.round(rate * 1.7));
  let low = 0;
  for (let i = 0; i < rate * 0.6; i++) {
    const t = i / rate;
    low += (noise() - low) * 0.035;
    out[i] = Math.min(1, t * 300) * (Math.sin(TWO_PI * (62 * t - 9 * t * t)) * Math.exp(-t / 0.1) + 4.5 * low * Math.exp(-t / 0.13));
  }
  for (let n = 0; n < 34; n++) {
    const t = -Math.log(1 - Math.random() * 0.96) * 0.2;
    snap(out, rate, t, 0.7 * Math.random() * Math.exp(-t / 0.5), 380 + 1100 * Math.random(), 0.003 + 0.007 * Math.random());
  }
  const soft = leaves(rate);
  for (let i = 0; i < soft.length && i < out.length; i++) out[i] += 0.45 * soft[i];
  return loudest(out);
}

/** Foliage brushed or shaken: thousands of leaves sliding over each other. Every one starts softly, so nothing clicks. */
export function leaves(rate: number) {
  const out = new Float32Array(Math.round(rate * 1.4));
  for (let n = 0; n < 420; n++) {
    const start = Math.random() ** 1.7 * 1.2;
    const long = 0.012 + 0.05 * Math.random();
    const from = Math.floor(start * rate);
    const len = Math.min(Math.floor(long * rate), out.length - from);
    const band = new Filter(rate, 1300 + 2600 * Math.random(), 0.7);
    const loud = (0.25 + 0.75 * Math.random() ** 2) * Math.exp(-start / 0.55);
    for (let i = 0; i < len; i++) out[from + i] += loud * Math.sin((Math.PI * i) / len) ** 2 * band.run(noise());
  }
  return loudest(out);
}

/** A steel post or an iron column struck: the clang of a long tube, held at one end */
export function metalClang(rate: number) {
  const out = new Float32Array(Math.round(rate * 1.6));
  // Bending tones of a rod stand 1 : 2.76 : 5.4 : 8.9 apart. No seam is perfect: every tone is a close pair that beats.
  const root = 178;
  const tones: [number, number, number][] = [];
  for (const [ratio, loud, decay] of [[1, 0.55, 0.3], [2.76, 1, 0.34], [5.4, 0.8, 0.22], [8.93, 0.45, 0.13], [13.3, 0.22, 0.07], [18.6, 0.1, 0.04]]) {
    tones.push([root * ratio, loud, decay], [root * ratio * (1.004 + 0.006 * Math.random()), loud * 0.6, decay * 0.8]);
  }
  ring(out, rate, 0, tones, 0.5);
  // The blow itself, and the tube shivering on its foot plate
  snap(out, rate, 0, 1.1, 900, 0.006);
  ring(out, rate, 0, [[70, 1, 0.05]], 0.7);
  for (let n = 1; n < 9; n++) snap(out, rate, 0.02 + n * 0.021 * (0.8 + 0.4 * Math.random()), 0.35 * Math.exp(-n / 3), 1500, 0.003);
  return loudest(out);
}

/** A cable parting or torn off its insulator: a whip, the hum of what is left of it, and an arc spitting */
export function wireSnap(rate: number) {
  const out = new Float32Array(Math.round(rate * 0.9));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    phase += (260 + 2400 * Math.exp(-t / 0.035)) / rate;
    const whip = Math.sin(TWO_PI * phase) * Math.exp(-t / 0.09) * 0.5;
    // Mains hum, chopped by the spark a hundred times a second
    const spit = noise() * Math.max(0, Math.sin(TWO_PI * 100 * t)) ** 6 * Math.exp(-t / 0.16) * (Math.sin(t * 90) > -0.3 ? 0.7 : 0.1);
    out[i] = Math.min(1, t * 3000) * (whip + spit);
  }
  snap(out, rate, 0, 1, 1100, 0.004);
  return loudest(out);
}

/** An electric arc: the bang as it strikes, then a buzz at twice the pace of the mains, in fits and starts */
export function arc(rate: number) {
  const out = new Float32Array(Math.round(rate * 0.75));
  const [bright, body] = [new Filter(rate, 3800, 0.6), new Filter(rate, 900, 0.8)];
  let [on, until] = [1, 0.09];
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    if (t > until) {
      on = on ? 0.04 : 0.4 + 0.6 * Math.random();
      until = t + (on > 0.1 ? 0.02 + 0.07 * Math.random() : 0.008 + 0.03 * Math.random());
    }
    const pulse = Math.max(0, Math.sin(TWO_PI * 100 * t)) ** 4;
    const n = noise();
    out[i] = Math.min(1, t * 6000) * on * Math.exp(-t / 0.3) * (bright.run(n) * (0.25 + pulse) + body.run(n) * pulse * 1.2);
  }
  snap(out, rate, 0, 1.6, 1500, 0.003);
  return loudest(out);
}

/** A bale of straw bursting: a dull, heavy thud, and a long dry rustle as it all comes down */
export function straw(rate: number) {
  const out = new Float32Array(Math.round(rate * 1.5));
  ring(out, rate, 0, [[58, 1, 0.07], [96, 0.7, 0.05], [171, 0.3, 0.03]], 0.9);
  for (let n = 0; n < 520; n++) {
    const start = Math.random() ** 2.2 * 1.3;
    const from = Math.floor(start * rate);
    const len = Math.min(Math.floor((0.006 + 0.03 * Math.random()) * rate), out.length - from);
    const band = new Filter(rate, 2200 + 3600 * Math.random(), 0.8);
    const loud = (0.22 + 0.5 * Math.random() ** 2) * Math.exp(-start / 0.5);
    for (let i = 0; i < len; i++) out[from + i] += loud * Math.sin((Math.PI * i) / len) ** 2 * band.run(noise());
  }
  return loudest(out);
}

/** Plastic tape or canvas tearing: a thousand threads one after the other, faster and higher towards the end */
export function rip(rate: number) {
  const out = new Float32Array(Math.round(rate * 0.32));
  const long = 0.24;
  for (let t = 0, n = 0; t < long; n++) {
    const far = t / long;
    snap(out, rate, t, (0.35 + 0.65 * Math.random()) * Math.sin(Math.PI * Math.min(1, far + 0.12)) ** 0.7, 1500 + 2600 * far, 0.0009);
    t += 0.0009 + 0.0026 * Math.random() * (1.2 - far);
  }
  return loudest(out);
}
