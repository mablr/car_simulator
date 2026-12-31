import * as THREE from 'three';
import { grown } from '../world/scatter';

/** Balls are taken this much larger than they are: which of them are in sight in the end is for three.js to say */
const MORE = 1.02, ROOM = 0.5;
/** A group with fewer of them is not worth it */
const FEW = 8;

/** Many things in one group, of which three.js is shown but some */
interface Shelf {
  readonly group: THREE.Object3D;
  readonly all: THREE.Object3D[];
  readonly some: THREE.Object3D[];
  /** What may move, or is made up of more */
  readonly rest: THREE.Object3D[];
  /** Where in the row its first is */
  from: number;
}

const { updateMatrixWorld } = THREE.Object3D.prototype;

/**
 * Hundreds of pieces of a map that never move, and of which some twenty are in sight. three.js goes to see each of them two times in
 * every picture, for where it stands and whether it is in view, and once more for each map of shadows. Each lies somewhere else in
 * memory, and has been pushed out of the cache since the last time. Here all that it takes lies in one row, and three.js is
 * only shown those that may be seen, and whatever moves.
 *
 * Still are: meshes right in the map itself, whatever changes with the distance (`THREE.LOD`), and the flocks in the groups it is told of.
 */
export class StillScene {
  private readonly shelves: Shelf[] = [];
  /** Middle and radius of each. Infinite: it is always shown */
  private balls = new Float32Array(0);
  /** For those that change with the distance: squares of from where to where they stay as they are, m², and whether there is nothing of them there */
  private ranges = new Float64Array(0);
  private stale = true;
  private grown = 0;
  private readonly turn = new THREE.Matrix4();
  private readonly planes = new Float64Array(24);

  constructor(private readonly map: THREE.Group, private readonly flocks: readonly THREE.Object3D[] = []) {}

  private still(o: THREE.Object3D, group: THREE.Object3D) {
    if (o.matrixAutoUpdate) return false;
    if ((o as THREE.LOD).isLOD) return true;
    const { isMesh, isInstancedMesh } = o as THREE.InstancedMesh;
    return isMesh && o.frustumCulled && !o.children.length && (isInstancedMesh ? this.flocks.includes(group) && !!(o as THREE.InstancedMesh).boundingSphere : group === this.map);
  }

  /** See what there is, once and whenever something was put in or taken out */
  private list() {
    this.back();
    for (const { group } of this.shelves) {
      delete (group as { updateMatrixWorld?: unknown }).updateMatrixWorld;
      group.removeEventListener('childadded', this.again);
      group.removeEventListener('childremoved', this.again);
    }
    this.shelves.length = 0;
    this.stale = false;
    this.grown = grown.times;
    let count = 0;
    const visit = (group: THREE.Object3D) => {
      const all = group.children;
      if (!group.matrixAutoUpdate && all.filter((o) => this.still(o, group)).length >= FEW) {
        this.shelves.push({ group, all, some: [], rest: all.filter((o) => !this.still(o, group)), from: count });
        count += all.length;
      }
      for (const o of all) if (!(o as THREE.LOD).isLOD) visit(o);
    };
    visit(this.map);
    this.balls = new Float32Array(count * 4).fill(Infinity);
    this.ranges = new Float64Array(count * 3);
    const one = new THREE.Sphere(), middle = new THREE.Vector3();
    for (const shelf of this.shelves) {
      const { group, all, from } = shelf;
      group.updateWorldMatrix(true, true);
      all.forEach((o, i) => {
        if (!this.still(o, group)) return;
        const levels = (o as THREE.LOD).isLOD ? (o as THREE.LOD).levels : undefined;
        let reach = 0;
        // Around its own middle, which is where it is taken to be: from there three.js measures how far away it is
        if (levels) {
          middle.setFromMatrixPosition(o.matrixWorld);
          o.traverse((c) => { if (this.ball(c, one)) reach = Math.max(reach, one.center.distanceTo(middle) + one.radius); });
          (o as THREE.LOD).autoUpdate = false;
          // Not known yet
          this.ranges[(from + i) * 3] = Infinity;
        } else if (this.ball(o, one)) {
          middle.copy(one.center);
          reach = one.radius;
        } else return;
        if (Number.isFinite(middle.x + middle.y + middle.z + reach)) this.balls.set([middle.x, middle.y, middle.z, reach * MORE + ROOM], (from + i) * 4);
      });
      group.updateMatrixWorld = (force) => {
        if (force || group.matrixWorldNeedsUpdate) { this.stale = true; updateMatrixWorld.call(group, force); return; }
        const { rest } = shelf;
        for (let i = 0; i < rest.length; i++) rest[i].updateMatrixWorld();
      };
      group.addEventListener('childadded', this.again);
      group.addEventListener('childremoved', this.again);
    }
  }

  private readonly again = () => { this.stale = true; };

  private ball(o: THREE.Object3D, out: THREE.Sphere) {
    const { isMesh, isInstancedMesh, geometry, boundingSphere } = o as THREE.InstancedMesh;
    if (!isMesh) return false;
    if (!isInstancedMesh && !geometry.boundingSphere) geometry.computeBoundingSphere();
    out.copy((isInstancedMesh ? boundingSphere : geometry.boundingSphere)!).applyMatrix4(o.matrixWorld);
    return true;
  }

  /**
   * Just before three.js looks what is in sight.
   * @param sun whether it is for a map of shadows: how far away things are is still as the eye sees it then
   */
  look(camera: THREE.Camera, sun = false) {
    if (this.stale || this.grown !== grown.times) this.list();
    const { planes, balls, ranges } = this, e = this.turn.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    for (let k = 0; k < 6; k++) {
      const row = k >> 1, way = k & 1 ? -1 : 1, x = e[3] + way * e[row], y = e[7] + way * e[4 + row], z = e[11] + way * e[8 + row], l = Math.hypot(x, y, z);
      planes[k * 4] = x / l; planes[k * 4 + 1] = y / l; planes[k * 4 + 2] = z / l; planes[k * 4 + 3] = (e[15] + way * e[12 + row]) / l;
    }
    const { elements: at } = camera.matrixWorld, zoom = (camera as THREE.PerspectiveCamera).zoom ?? 1, near = 1 / (zoom * zoom);
    for (const { group, all, some, from } of this.shelves) {
      let many = 0;
      for (let i = 0, n = from, o = from * 4; i < all.length; i++, n++, o += 4) {
        const x = balls[o], y = balls[o + 1], z = balls[o + 2], r = balls[o + 3];
        if (r < Infinity) {
          const w = n * 3;
          if (ranges[w + 1] || ranges[w]) {
            // Out of sight as well: its shadow may be seen
            if (!sun) {
              const away = ((x - at[12]) ** 2 + (y - at[13]) ** 2 + (z - at[14]) ** 2) * near;
              if (away < ranges[w] || away >= ranges[w + 1]) this.choose(all[i] as THREE.LOD, camera, w);
            }
            if (ranges[w + 2]) continue;
          }
          let out = false;
          for (let k = 0; k < 24 && !out; k += 4) out = planes[k] * x + planes[k + 1] * y + planes[k + 2] * z + planes[k + 3] < -r;
          if (out) continue;
        }
        some[many++] = all[i];
      }
      some.length = many;
      group.children = some;
    }
  }

  /** It is near or far enough to look different */
  private choose(o: THREE.LOD, camera: THREE.Camera, w: number) {
    o.update(camera as THREE.PerspectiveCamera);
    const { levels } = o, now = o.getCurrentLevel(), next = levels[now + 1]?.distance ?? Infinity;
    // Numbers in a row of `balls` are a little rounded: ask three.js again just before
    this.ranges[w] = now ? (levels[now].distance * 1.0001) ** 2 : 0;
    this.ranges[w + 1] = (next * 0.9999) ** 2;
    const { isMesh, children } = levels[now].object as THREE.Mesh;
    this.ranges[w + 2] = isMesh || children.length ? 0 : 1;
  }

  /** All of it is there again */
  back() { for (const { group, all } of this.shelves) group.children = all; }
}
