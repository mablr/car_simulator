import type * as THREE from 'three';

/** The part of three.js's WebGLTextures that hands out places for textures */
interface Places { setTextureUnits(next: number): void }
/** One line of three.js's list of what a program is told, see WebGLUniforms.js */
interface Slot {
  id: string; seq?: Slot[]; size?: number; type: number; addr?: WebGLUniformLocation;
  setValue(gl: WebGL2RenderingContext, value: unknown, textures?: Places): void;
  /** Ours: what the program has been told, where its texture goes, and how three.js puts it there */
  there?: Float32Array; place?: number; look?: Slot['setValue'];
  /** Ours, for lamps and textures: what was handed in last, and in which picture. For a texture also whether the program knows its place */
  from?: unknown; when?: number; knows?: boolean; tell?: Slot['setValue'];
  /** Ours, for what all share: see Common */
  told?: Told;
}
interface Program { getUniforms(): { seq: Slot[] }; id: number; told?: Told }
/** What three.js keeps for a material: what its program is told, in turn, and where to read it */
interface Kept { uniformsList?: Slot[] & { known?: number }; uniforms?: Record<string, THREE.IUniform>; currentProgram?: Program }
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
/** What lies at each place for textures right now, as far as we know: which one, which state of it, and since which picture */
const lies = Array.from({ length: PLACES }, () => ({ texture: null as unknown, version: -1, when: -1 }));
const setPlaced: Setter = function (gl, value, textures) {
  const place = this.place!, it = (this.size === 1 && Array.isArray(value) ? value[0] : value) as THREE.Texture | null, at = lies[place];
  // three.js would look up three lists to find the same
  if (this.knows && inside && at.texture === it && at.when === picture && it && at.version === it.version) return;
  textures!.setTextureUnits(place);
  this.look!(gl, value, textures);
  this.knows = true;
  if (!(this.size! > 1)) { at.texture = it; at.when = picture; at.version = it?.version ?? -1; }
};

/** Counts pictures: a new one begins with every call of render(), and once more when that is over */
let picture = 0;
/** How many calls of render() are under way. Between them anything may change at any time. */
let inside = 0;

/** What three.js tells every program about sun and sky. Within a picture that is the same for all, down to the object. */
const LAMPS = /^(ambientLightColor|lightProbe|(directional|hemisphere|point|spot)(Lights|LightShadows|ShadowMatrix))$/;
const setLamp: Setter = function (gl, value, textures) {
  if (inside && this.when === picture && this.from === value) return;
  this.when = picture;
  this.from = value;
  this.tell!(gl, value, textures);
};

/** Values that nobody changes while a picture is drawn, and what holds them. three.js makes new holders for its own materials, but leaves lists of numbers as they are. */
const steady = new WeakSet<object>();
const isSteady = (u: THREE.IUniform) => steady.has(u) || (ArrayBuffer.isView(u.value) && steady.has(u.value));

/**
 * These are the same for everything in a picture, and change only between two of them. A program that has been told once is
 * not told again when its next material comes up: that alone was a third of all that is looked at.
 */
export function sameForAll(...uniforms: Record<string, THREE.IUniform>[]) {
  for (const all of uniforms) for (const u of Object.values(all)) { steady.add(u); if (ArrayBuffer.isView(u.value)) steady.add(u.value); }
}

/** Which of its Commons a program has heard last, and in which picture */
interface Told { by?: Common; when: number }
/** Stands in the list of a material for all it shares with the others. It goes by the name of one of them: three.js asks for a value before it calls. */
class Common implements Slot {
  readonly type = 0;
  constructor(readonly id: string, private readonly slots: Slot[], private readonly holders: THREE.IUniform[], readonly told: Told) {}

  setValue(gl: WebGL2RenderingContext, _: unknown, textures?: Places) {
    const { told, slots, holders } = this;
    if (inside && told.when === picture && told.by === this) return;
    told.when = picture;
    told.by = this;
    for (let i = 0; i < slots.length; i++) slots[i].setValue(gl, holders[i].value, textures);
  }

  covers(slots: Slot[], holders: THREE.IUniform[]) {
    return this.slots.length === slots.length && this.slots.every((s, i) => s === slots[i] && (this.holders[i] === holders[i] || (steady.has(holders[i].value) && this.holders[i].value === holders[i].value)));
  }
}
const commons = new WeakMap<Program, Common[]>();

/** Puts what a material shares with the others into one line of its list. Textures stay: their places are not the program's own. */
function sort(kept: Kept) {
  const list = kept.uniformsList!, uniforms = kept.uniforms!, program = kept.currentProgram!;
  const slots: Slot[] = [], holders: THREE.IUniform[] = [], own: Slot[] = [];
  for (const s of list) {
    if (s.place === undefined && !SAMPLERS.has(s.type) && isSteady(uniforms[s.id])) { slots.push(s); holders.push(uniforms[s.id]); } else own.push(s);
  }
  let all = commons.get(program);
  if (!all) commons.set(program, (all = []));
  let common = all.find((c) => c.covers(slots, holders));
  // Also one that shares nothing needs its line, or the next one would not notice that something was told in between
  if (!common) all.push((common = new Common(list[0].id, slots, holders, all[0]?.told ?? { when: -1 })));
  const next: Kept['uniformsList'] = [common, ...own];
  next.known = 2;
  kept.uniformsList = next;
}
const SINGLE = [setNumber, setPair, setThree, setFour];

function teach(slots: Slot[]) {
  for (const slot of slots) {
    // A lamp has parts with names, and is a list of its own
    if (slot.seq) teach(slot.seq);
    if (LAMPS.test(slot.id) && !slot.tell) {
      if (!slot.seq) learn(slot);
      slot.tell = slot.setValue;
      slot.setValue = setLamp;
    } else if (!slot.seq) learn(slot);
  }
}

/** Has a slot remember what it has been told */
function learn(slot: Slot) {
  const kind = KINDS[slot.type], many = slot.size ?? 1;
  if (!kind || many * kind[0] > scratch.length || (slot.size === undefined && kind[0] > 4)) return;
  // Nothing is equal to these
  slot.there = new Float32Array(many * kind[0]).fill(NaN);
  slot.setValue = slot.size === undefined ? SINGLE[kind[0] - 1] : setList;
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
  remember(renderer);
}

/** Whatever is said once in a picture for all: when a picture begins, and what has been put in the places for textures */
function remember(renderer: THREE.WebGLRenderer) {
  const { render, renderBufferDirect: draw } = renderer, state = renderer.state as unknown as { bindTexture(kind: number, texture: unknown, at?: number): void };
  picture++;
  if (state) {
    const bind = state.bindTexture;
    // Somebody else is about to put something there
    state.bindTexture = function (kind, texture, at) {
      if (at === undefined) for (const l of lies) l.when = -1;
      else if (at >= 0x84c0 && at < 0x84c0 + PLACES) lies[at - 0x84c0].when = -1;
      bind.call(this, kind, texture, at);
    };
  }
  if (!render || (render as { ours?: boolean }).ours) return;
  renderer.render = Object.assign(function (this: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera) {
    inside++;
    picture++;
    try { render.call(this, scene, camera); } finally { inside--; picture++; }
  }, { ours: true });
  renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    draw.call(this, camera, scene, geometry, material, object, group);
    const kept = renderer.properties.get(material) as Kept, list = kept.uniformsList;
    if (!list || list.known === 2 || !list.length) return;
    // Not at the first sight: some change their program back and forth, and with it their list
    if (list.known) sort(kept); else list.known = 1;
    (material as Ranked).rank = kept.currentProgram!.id * 65536 + material.id;
  };
}
/** Of the same program next to one another, and then of the same material: see order.ts */
export interface Ranked { id: number; rank?: number }
