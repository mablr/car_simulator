import * as THREE from 'three';
import { isHeavyShadowFrame } from '../render/quality';

export interface ThinTask { id: number; index: Uint32Array; position: Float32Array; color?: Float32Array; errors: readonly number[] }
export interface ThinReply { id: number; levels: Uint32Array[] }

/** From this distance on, m, and how far the surface may then be from where it was, m: less than a dot of the picture */
const STEPS = [[260, 0.22], [620, 0.6], [1400, 1.6]] as const;
/** Fewer triangles than this are not worth it */
const LEAST = 700;

/** One mesh in several degrees of detail. They share their corners, and their lists of triangles lie one after the other. */
interface Thinned { mesh: THREE.Mesh; box: { x0: number; x1: number; z0: number; z1: number }; from: number[]; count: number[]; level: number }

/**
 * Hills and houses far away are drawn from fewer triangles. A worker finds out which, after the map has opened,
 * so nobody waits for it; until it is done everything is drawn in full.
 */
export class Thin {
  readonly meshes: Thinned[] = [];
  private worker?: Worker;
  private readonly waiting: Omit<Thinned, 'from' | 'count' | 'level'>[] = [];
  private next = 0;

  add(mesh: THREE.Mesh, box: Thinned['box']) {
    if (mesh.geometry.index && mesh.geometry.index.count >= LEAST * 3) this.waiting.push({ mesh, box });
  }

  /** @param x where the car is: what gains most comes first */
  start(x: number, z: number) {
    if (typeof Worker === 'undefined' || !this.waiting.length) return;
    const gain = (t: { mesh: THREE.Mesh; box: Thinned['box'] }) => t.mesh.geometry.index!.count * Math.min(1, far(t.box, x, z) / 600);
    this.waiting.sort((a, b) => gain(b) - gain(a));
    try {
      this.worker = new Worker(new URL('./thin.worker.ts', import.meta.url), { type: 'module' });
    } catch { return; }
    this.worker.onerror = () => this.stop();
    this.worker.onmessage = ({ data }: { data: ThinReply }) => {
      const target = this.waiting[data.id];
      const apply = () => {
        if (!target) return;
        this.take(target, data.levels);
        // Space out GPU index-buffer uploads so LOD thinning never causes mid-drive frame hitches
        setTimeout(() => this.ask(), 90);
      };
      if (isHeavyShadowFrame() && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(apply);
      } else {
        apply();
      }
    };
    this.ask();
  }

  private ask() {
    const w = this.waiting[this.next];
    if (!w || !this.worker) { this.stop(); return; }
    const { index, attributes } = w.mesh.geometry;
    const position = new Float32Array(attributes.position.array);
    const task: ThinTask = { id: this.next++, index: new Uint32Array(index!.array), position, errors: STEPS.map((s) => s[1]) };
    const { color } = attributes;
    if (color) {
      const c = (task.color = new Float32Array(color.count * 3));
      for (let i = 0; i < color.count; i++) for (let k = 0; k < 3; k++) c[i * 3 + k] = color.array[i * color.itemSize + k] / 255;
    }
    this.worker.postMessage(task, [task.index.buffer, position.buffer, ...(task.color ? [task.color.buffer] : [])] as Transferable[]);
  }

  /** Put the shorter lists behind the full one */
  take({ mesh, box }: Omit<Thinned, 'from' | 'count' | 'level'>, levels: Uint32Array[]) {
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
    this.meshes.push({ mesh, box, from, count, level: 0 });
    this.settled = false;
  }

  /** Whether everything is as detailed as `look` last wanted it */
  settled = true;

  look(x: number, z: number) {
    this.settled = true;
    for (const t of this.meshes) {
      const d = far(t.box, x, z);
      let level = 0;
      while (level < STEPS.length && d > STEPS[level][0]) level++;
      if (level === t.level) continue;
      t.level = level;
      t.mesh.geometry.setDrawRange(t.from[level], t.count[level]);
    }
  }

  stop() {
    this.worker?.terminate();
    this.worker = undefined;
    this.waiting.length = 0;
  }
}

function far({ x0, x1, z0, z1 }: Thinned['box'], x: number, z: number) {
  return Math.hypot(Math.max(x0 - x, x - x1, 0), Math.max(z0 - z, z - z1, 0));
}
