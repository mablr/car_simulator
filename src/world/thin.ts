import * as THREE from 'three';
import { isHeavyShadowFrame } from '../render/quality';

export interface ThinTask { id: number; index: Uint32Array; position: Float32Array; color?: Float32Array; errors: readonly number[] }
export interface ThinReply { id: number; levels: Uint32Array[] }

/** From this distance on, m, and how far the surface may then be from where it was, m: less than a dot of the picture */
type Steps = readonly (readonly [from: number, error: number])[];
const STEPS: Steps = [[260, 0.22], [620, 0.6], [1400, 1.6]];
/** Streets and hills lie at the same height: thinned close by, a road sinks a hand below the grass here and there, and the grass shows as triangles on it */
const GROUND: Steps = [[110, 0.05], ...STEPS];
/** Fewer triangles than this are not worth it */
const LEAST = 700;
/** So many meshes at a time are with the worker */
const IN_HAND = 32;

type Waiting = Omit<Thinned, 'from' | 'count' | 'level'>;

/** One mesh in several degrees of detail. They share their corners, and their lists of triangles lie one after the other. */
interface Thinned { mesh: THREE.Mesh; box: { x0: number; x1: number; z0: number; z1: number }; steps: Steps; from: number[]; count: number[]; level: number }

let called: Worker | undefined;
const call = () => {
  try {
    return new Worker(new URL('./thin.worker.ts', import.meta.url), { type: 'module' });
  } catch { return undefined; }
};

/** Have the worker come while a map is still being read, so that it can begin at once */
export function callThinner() {
  if (typeof Worker !== 'undefined') called ??= call();
}

/**
 * Hills and houses far away are drawn from fewer triangles. A worker finds out which, while the map opens or, on a phone, after that,
 * so nobody waits for it; until it is done everything is drawn in full.
 */
export class Thin {
  readonly meshes: Thinned[] = [];
  private worker?: Worker;
  private readonly waiting: Waiting[] = [];
  private next = 0;
  private done = 0;
  private readonly ready: ThinReply[] = [];
  /** Whether the map is on the screen already */
  shown = false;

  /** @param ground whether it is something to drive on */
  add(mesh: THREE.Mesh, box: Thinned['box'], ground = false) {
    if (mesh.geometry.index && mesh.geometry.index.count >= LEAST * 3) this.waiting.push({ mesh, box, steps: ground ? GROUND : STEPS });
  }

  /** Whether shorter lists are still to come for it */
  takes(mesh: THREE.Mesh) { return this.waiting.some((w) => w.mesh === mesh); }

  /** @param x where the car is: what gains most comes first */
  start(x: number, z: number) {
    if (this.worker) return;
    if (typeof Worker === 'undefined' || !this.waiting.length) {
      // Nothing to do for the one that was called ahead
      called?.terminate();
      called = undefined;
      return;
    }
    const gain = (t: Waiting) => t.mesh.geometry.index!.count * Math.min(1, (t.steps === GROUND ? 0.5 : 0) + far(t.box, x, z) / 600);
    this.waiting.sort((a, b) => gain(b) - gain(a));
    this.worker = called ?? call();
    called = undefined;
    if (!this.worker) return;
    this.worker.onerror = () => this.stop();
    this.worker.onmessage = ({ data }: { data: ThinReply }) => {
      if (!this.shown) this.finish(data);
      // Not all at once: each new list has to go to the graphics chip
      else if (this.ready.push(data) === 1) setTimeout(this.takeNext, 30);
    };
    // Plenty in hand: while a map opens nobody may be here to hand out more for seconds on end
    for (let i = 0; i < IN_HAND; i++) this.ask();
  }

  private readonly takeNext = () => {
    // A picture that renews wide shadows has enough to do
    if (!isHeavyShadowFrame()) for (const reply of this.ready.splice(0, 6)) if (this.worker) this.finish(reply);
    if (this.ready.length) setTimeout(this.takeNext, 30);
  };

  private finish({ id, levels }: ThinReply) {
    this.done++;
    this.take(this.waiting[id], levels);
    this.ask();
  }

  private ask() {
    const w = this.waiting[this.next];
    if (!w || !this.worker) { if (this.done >= this.waiting.length) this.stop(); return; }
    const { index, attributes } = w.mesh.geometry;
    const position = new Float32Array(attributes.position.array);
    const task: ThinTask = { id: this.next++, index: new Uint32Array(index!.array), position, errors: w.steps.map((s) => s[1]) };
    const { color, aBare } = attributes;
    if (color || aBare) {
      const c = (task.color = new Float32Array(attributes.position.count * 3));
      if (color) for (let i = 0; i < color.count; i++) for (let k = 0; k < 3; k++) c[i * 3 + k] = color.array[i * color.itemSize + k] / 255;
      // The line along which one kind of ground gives way to another has to stay: beyond it there is nothing underneath
      if (aBare) for (let i = 0; i < aBare.count; i++) c[i * 3] += 20 * aBare.getX(i);
    }
    this.worker.postMessage(task, [task.index.buffer, position.buffer, ...(task.color ? [task.color.buffer] : [])] as Transferable[]);
  }

  /** Put the shorter lists behind the full one */
  take({ mesh, box, steps = STEPS }: Omit<Waiting, 'steps'> & { steps?: Steps }, levels: Uint32Array[]) {
    const { geometry } = mesh;
    const full = geometry.index!.array;
    if (levels[levels.length - 1].length > full.length * 0.8) return;
    const from = [0], count = [full.length];
    let total = full.length;
    for (const l of levels) { from.push(total); count.push(l.length); total += l.length; }
    const all = new (full.constructor as Uint32ArrayConstructor)(total);
    all.set(full);
    levels.forEach((l, i) => all.set(l, from[i + 1]));
    geometry.setIndex(new THREE.BufferAttribute(all, 1));
    geometry.setDrawRange(0, full.length);
    this.meshes.push({ mesh, box, steps, from, count, level: 0 });
    this.settled = false;
  }

  /** Whether everything is as detailed as `look` last wanted it */
  settled = true;

  look(x: number, z: number) {
    this.settled = true;
    for (const t of this.meshes) {
      const d = far(t.box, x, z);
      let level = 0;
      while (level < t.steps.length && d > t.steps[level][0]) level++;
      if (level === t.level) continue;
      t.level = level;
      t.mesh.geometry.setDrawRange(t.from[level], t.count[level]);
    }
  }

  stop() {
    this.worker?.terminate();
    this.worker = undefined;
    this.waiting.length = this.ready.length = 0;
  }
}

function far({ x0, x1, z0, z1 }: Thinned['box'], x: number, z: number) {
  const dx = Math.max(x0 - x, x - x1, 0), dz = Math.max(z0 - z, z - z1, 0);
  return Math.sqrt(dx * dx + dz * dz);
}
