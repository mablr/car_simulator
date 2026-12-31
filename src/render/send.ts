import type * as THREE from 'three';

/** The part of three.js's WebGLTextures that hands out places for textures */
interface Places { setTextureUnits(next: number): void }
/** One line of three.js's list of what a program is told, see WebGLUniforms.js */
interface Slot {
  id: string; seq?: Slot[]; size?: number; type: number; addr?: WebGLUniformLocation;
  setValue(gl: WebGL2RenderingContext, value: unknown, textures?: Places): void;
  /** Ours: what the program has been told, where its texture goes, and how three.js puts it there */
  there?: Float32Array; place?: number; look?: Slot['setValue'];
}
interface Program { getUniforms(): { seq: Slot[] } }
type Sends = 'uniform1fv' | 'uniform2fv' | 'uniform3fv' | 'uniform4fv' | 'uniformMatrix3fv' | 'uniformMatrix4fv';

/** Numbers in each and how they are sent, by what WebGL calls the type */
const KINDS: Record<number, [number, Sends] | undefined> = {
  0x1406: [1, 'uniform1fv'], 0x8b50: [2, 'uniform2fv'], 0x8b51: [3, 'uniform3fv'], 0x8b52: [4, 'uniform4fv'],
  0x8b5b: [9, 'uniformMatrix3fv'], 0x8b5c: [16, 'uniformMatrix4fv'],
};
const SAMPLERS = new Set([0x8b5e, 0x8b5f, 0x8b60, 0x8b62, 0x8dc1, 0x8dc4, 0x8dc5, 0x8dca, 0x8dcb, 0x8dcc, 0x8dcf, 0x8dd2, 0x8dd3, 0x8dd4, 0x8dd7]);
/** A fragment shader has no more places for textures than this, whatever the graphics chip */
const PLACES = 16;
/** What most programs look into keeps a place of its own, so that it can stay where it is from one draw to the next. The one list of maps there is are the shadows of the sun. */
const USUAL = [
  'a list', 'uLampMap', 'envMap', 'uCloudField', 'uBounceField', 'dfgLUT', 'uNoise', 'uStreet',
  'map', 'uRipple', 'normalMap', 'roughnessMap', 'uPhoto', 'uPhotoNr', 'uGrimeGrain', 'uGrimeMap',
];

interface Packs { isVector2?: boolean; isVector3?: boolean; isVector4?: boolean; isColor?: boolean; x: number; y: number; z: number; w: number; r: number; g: number; b: number; toArray(into: Float32Array, at: number): unknown; elements?: ArrayLike<number> }
const scratch = new Float32Array(1024);

/** @returns whether this is news, and notes it */
function news(there: Float32Array, now: Float32Array, n: number) {
  let i = 0;
  while (i < n && there[i] === now[i]) i++;
  if (i === n) return false;
  for (; i < n; i++) there[i] = now[i];
  return true;
}

/*
 * One of these for each kind, and what each slot remembers is on the slot. A function made for every slot would be the
 * neater way, but there are thousands of slots, and none would ever be called often enough to be made fast.
 */
type Setter = (this: Slot, gl: WebGL2RenderingContext, value: unknown, textures?: Places) => void;

/** A list, told only what is not already there */
const setList: Setter = function (gl, value) {
  const there = this.there!, { length } = there, many = this.size!;
  let now: Float32Array = scratch, n = length;
  if (value instanceof Float32Array) {
    now = value;
    n = Math.min(n, value.length);
  } else {
    // Rounded to what the graphics chip gets, so that the same is the same. All at once: number by number each would be a scrap of garbage.
    const list = value as Packs[], elements = typeof list[0] === 'number' ? value as number[] : many === 1 ? list[0].elements : undefined;
    if (elements) {
      n = Math.min(n, elements.length);
      scratch.set(elements);
    } else {
      const each = (length / many) | 0;
      for (let i = 0, at = 0; i < many; i++, at += each) {
        const v = list[i];
        // By hand: the way they all have to do this has seen too many kinds of lists to be quick
        if (v.isVector4) { scratch[at] = v.x; scratch[at + 1] = v.y; scratch[at + 2] = v.z; scratch[at + 3] = v.w; }
        else if (v.isVector3) { scratch[at] = v.x; scratch[at + 1] = v.y; scratch[at + 2] = v.z; }
        else v.toArray(scratch, at);
      }
    }
  }
  // A short list: the rest is nothing, as in a new program
  if (n < length && there[n] !== there[n]) there.fill(0, n);
  if (!news(there, now, n)) return;
  const send = KINDS[this.type]![1];
  if (send === 'uniformMatrix3fv' || send === 'uniformMatrix4fv') gl[send](this.addr!, false, there);
  else gl[send](this.addr!, there);
};

/*
 * One number, vector or colour. three.js does remember these, but reads x, y and z of a dozen kinds of things in one place,
 * and each number read so is a scrap of garbage: tens of kilobytes a picture. Here each kind is read on its own.
 */
const setNumber: Setter = function (gl, value) {
  const there = this.there!, v = Math.fround(value as number);
  if (there[0] === v) return;
  there[0] = v;
  gl.uniform1f(this.addr!, v);
};
const setPair: Setter = function (gl, value) {
  const there = this.there!, v = value as Packs, l = value as number[];
  let x: number, y: number;
  if (v.isVector2) { x = Math.fround(v.x); y = Math.fround(v.y); }
  else { x = Math.fround(l[0]); y = Math.fround(l[1]); }
  if (there[0] === x && there[1] === y) return;
  there[0] = x; there[1] = y;
  gl.uniform2f(this.addr!, x, y);
};
const setThree: Setter = function (gl, value) {
  const there = this.there!, v = value as Packs, l = value as number[];
  let x: number, y: number, z: number;
  if (v.isVector3) { x = Math.fround(v.x); y = Math.fround(v.y); z = Math.fround(v.z); }
  else if (v.isColor) { x = Math.fround(v.r); y = Math.fround(v.g); z = Math.fround(v.b); }
  else { x = Math.fround(l[0]); y = Math.fround(l[1]); z = Math.fround(l[2]); }
  if (there[0] === x && there[1] === y && there[2] === z) return;
  there[0] = x; there[1] = y; there[2] = z;
  gl.uniform3f(this.addr!, x, y, z);
};
const setFour: Setter = function (gl, value) {
  const there = this.there!, v = value as Packs, l = value as number[];
  let x: number, y: number, z: number, w: number;
  if (v.x !== undefined) { x = Math.fround(v.x); y = Math.fround(v.y); z = Math.fround(v.z); w = Math.fround(v.w); }
  else { x = Math.fround(l[0]); y = Math.fround(l[1]); z = Math.fround(l[2]); w = Math.fround(l[3]); }
  if (there[0] === x && there[1] === y && there[2] === z && there[3] === w) return;
  there[0] = x; there[1] = y; there[2] = z; there[3] = w;
  gl.uniform4f(this.addr!, x, y, z, w);
};
const setPlaced: Setter = function (gl, value, textures) {
  textures!.setTextureUnits(this.place!);
  this.look!(gl, value, textures);
};
const SINGLE = [setNumber, setPair, setThree, setFour];

function teach(slots: Slot[]) {
  for (const slot of slots) {
    // A lamp has parts with names, and is a list of its own
    if (slot.seq) { teach(slot.seq); continue; }
    const kind = KINDS[slot.type], many = slot.size ?? 1;
    if (!kind || many * kind[0] > scratch.length) continue;
    if (slot.size === undefined && kind[0] > 4) continue;
    // Nothing is equal to these
    slot.there = new Float32Array(many * kind[0]).fill(NaN);
    slot.setValue = slot.size === undefined ? SINGLE[kind[0] - 1] : setList;
  }
}

/** The same place for the same texture in every program. three.js counts from zero in each, and has to bind them all over again. */
function settle(slots: Slot[]) {
  const samplers = slots.filter((s) => SAMPLERS.has(s.type)), taken = new Set<number>(), place = new Map<Slot, number>();
  if (samplers.reduce((n, s) => n + (s.size ?? 1), 0) > PLACES) return;
  const fits = (at: number, size: number) => { for (let i = 0; i < size; i++) if (taken.has(at + i) || at + i >= PLACES) return false; return true; };
  const take = (s: Slot, at: number) => { place.set(s, at); for (let i = 0; i < (s.size ?? 1); i++) taken.add(at + i); };
  for (const s of samplers) { const at = USUAL.indexOf(s.size ? 'a list' : s.id); if (at >= 0 && fits(at, s.size ?? 1)) take(s, at); }
  for (const s of samplers) {
    if (place.has(s)) continue;
    // From the end, where the places of the least usual ones are
    let at = PLACES - (s.size ?? 1);
    while (at >= 0 && !fits(at, s.size ?? 1)) at--;
    // Lists that no longer fit in one piece: leave it all to three.js
    if (at < 0) return;
    take(s, at);
  }
  for (const [s, at] of place) {
    s.place = at;
    s.look = s.setValue;
    s.setValue = setPlaced;
  }
}

/**
 * Compiled is not ready: three.js asks a program for its inputs at its first use, and reads what the driver has to say about it.
 * Those that nothing in view has used yet would be asked in the middle of the drive. This asks them all. @returns how many
 */
export function meetPrograms(renderer: THREE.WebGLRenderer) {
  const programs = (renderer.info.programs ?? []) as unknown as (Program & { getAttributes(): unknown })[];
  for (const p of programs) { p.getUniforms(); p.getAttributes(); }
  return programs.length;
}

/**
 * three.js remembers what it has told a program, but not where that is a list: those it sends again, vector by vector,
 * each time another material comes up, though nothing in them has changed. The plan of the shadows, the light field, the
 * lamps and the shape of the car are such lists, in nearly every program. This makes it remember them as well,
 * and leaves the textures all programs share where they are.
 *
 * Call it before the first shader is made, and again once the graphics chip has lost everything.
 */
export function sendLess(renderer: THREE.WebGLRenderer) {
  const programs = renderer.info.programs as unknown as Program[] & { thrifty?: boolean };
  if (!programs || programs.thrifty) return;
  programs.thrifty = true;
  programs.push = (...made) => {
    for (const p of made) {
      const ask = p.getUniforms;
      // It looks its uniforms up at the first use, and that waits for the program: not before
      p.getUniforms = function () {
        const uniforms = ask.call(this);
        p.getUniforms = ask;
        teach(uniforms.seq);
        settle(uniforms.seq);
        return uniforms;
      };
    }
    return Array.prototype.push.apply(programs, made);
  };
}
