import * as THREE from 'three';
import { SPARE_LAYER } from './nearShadow';
import { UNDERLAY } from './underlay';

/** Corners on one page: as many as a list of 16 bits can name */
const ROOM = 65535;
/** With so few triangles in all, lists of 32 bits cost little memory, and everything of one material goes on one page */
const FEW = 5e5;
/** Room on a page for the shorter lists of triangles that come later, see world/thin.ts, as a share of the full ones */
const LATER = 1.4;
/** Distances, m, at which one strand ends and the next begins. They follow the bands of order.ts, or near things would no longer hide far ones. */
const ENDS = [30, 100];
const STRANDS = ENDS.length + 1;

/** One mesh on a page. It stays what it was for everyone else: they show and hide it, and choose how much of its list is drawn. */
interface Member {
  mesh: THREE.Mesh;
  /** The list as it is on the page, where it begins there, and how long it was when it was put there */
  list: THREE.BufferAttribute;
  from: number;
  full: number;
  /** Where the shorter lists have gone, or -1 */
  more: number;
  /** Its first corner on the page, and which state of its corners is there */
  corner: number;
  version: number;
}

interface MultiDraw { multiDrawElementsWEBGL(mode: number, counts: Int32Array, countsFrom: number, type: number, offsets: Int32Array, offsetsFrom: number, many: number): void }

/** Pieces of one page that are drawn in one go */
class Strand extends THREE.Mesh<THREE.BufferGeometry, THREE.Material> {
  /** For three.js to see how far away it is: it goes by the middle of this */
  readonly boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
  private readonly offsets: Int32Array;
  private readonly counts: Int32Array;
  private readonly away: Float32Array;
  many = 0;
  /** Number of the mesh that is drawn first */
  leader = 0;

  constructor(private readonly page: Page, most: number) {
    super(page.geometry, page.material);
    this.receiveShadow = page.receives;
    this.offsets = new Int32Array(most);
    this.counts = new Int32Array(most);
    this.away = new Float32Array(most);
    this.matrixAutoUpdate = this.matrixWorldAutoUpdate = this.frustumCulled = this.visible = false;
    this.onBeforeRender = this.onBeforeShadow = this.first;
    this.onAfterRender = this.onAfterShadow = this.rest;
  }

  begin() { this.many = 0; }

  /** @param away the smaller, the earlier it is drawn */
  piece(from: number, count: number, away: number, which: number) {
    const { offsets, counts, away: far } = this;
    let i = this.many++;
    for (; i > 0 && far[i - 1] > away; i--) { offsets[i] = offsets[i - 1]; counts[i] = counts[i - 1]; far[i] = far[i - 1]; }
    offsets[i] = from;
    counts[i] = count;
    far[i] = away;
    if (!i) this.leader = which;
  }

  /** What lies one behind the other on the page is one piece */
  end() {
    const { offsets, counts, many } = this, { bytes } = this.page;
    let last = 0;
    for (let i = 1; i < many; i++) {
      if (offsets[i] === offsets[last] + counts[last]) counts[last] += counts[i];
      else { last++; offsets[last] = offsets[i]; counts[last] = counts[i]; }
    }
    this.many = many && last + 1;
    // From here on in bytes. The first goes by way of three.js, which counts in corners
    for (let i = 1; i < this.many; i++) offsets[i] *= bytes;
    return many > 0;
  }

  private readonly first = () => {
    const { drawRange } = this.geometry;
    drawRange.start = this.many ? this.offsets[0] : 0;
    drawRange.count = this.many ? this.counts[0] : 0;
  };

  /** Everything three.js has set up for the first piece is still in place */
  private readonly rest = (renderer: THREE.WebGLRenderer) => {
    const { many, offsets, counts, page: { bytes } } = this;
    if (many < 2) return;
    const gl = renderer.getContext() as WebGL2RenderingContext, type = bytes === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
    const multi = renderer.extensions.get('WEBGL_multi_draw') as unknown as MultiDraw | null;
    if (multi) multi.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 1, type, offsets, 1, many - 1);
    else for (let i = 1; i < many; i++) gl.drawElements(gl.TRIANGLES, counts[i], type, offsets[i]);
  };

  /** Only asked for shadows: the sun has not said before what it is about to look at */
  intersectsFrustum(frustum: THREE.Frustum) { return this.page.shade(frustum); }
}

/** The corners of some meshes, one after the other, and their lists of triangles */
class Page {
  readonly geometry = new THREE.BufferGeometry();
  readonly strands: Strand[];
  readonly shadow: Strand;
  /** Those near the eye that hide what is behind them, see underlay.ts. It is never in the picture itself. */
  private readonly near?: Strand;
  readonly bytes: number;
  sent = false;
  /** Around each mesh: least and greatest x, y and z */
  private readonly boxes: Float32Array;
  private readonly members: Member[] = [];
  private readonly list: THREE.BufferAttribute;
  /** Where its list of triangles ends */
  private end = 0;

  constructor(meshes: THREE.Mesh[], readonly material: THREE.Material, readonly receives: boolean, grows: (mesh: THREE.Mesh) => boolean) {
    const corners = meshes.reduce((n, m) => n + m.geometry.attributes.position.count, 0);
    const triangles = meshes.reduce((n, m) => n + Math.ceil((m.geometry.index!.count * (grows(m) ? 1 + LATER : 1)) / 3), 0);
    this.bytes = corners > ROOM ? 4 : 2;
    this.list = new THREE.BufferAttribute(new (corners > ROOM ? Uint32Array : Uint16Array)(triangles * 3), 1);
    this.boxes = new Float32Array(meshes.length * 6);
    this.gather(meshes, corners);
    let corner = 0;
    for (const mesh of meshes) {
      const { index, attributes: { position }, boundingBox } = mesh.geometry;
      if (!boundingBox) mesh.geometry.computeBoundingBox();
      const { min, max } = mesh.geometry.boundingBox!;
      this.boxes.set([min.x, min.y, min.z, max.x, max.y, max.z], this.members.length * 6);
      const member: Member = { mesh, list: index!, from: this.end, full: index!.count, more: -1, corner, version: (position as THREE.BufferAttribute).version };
      this.write(index!.array, 0, corner);
      this.members.push(member);
      corner += position.count;
    }
    this.geometry.setIndex(this.list);
    this.strands = Array.from({ length: STRANDS }, () => new Strand(this, meshes.length));
    for (const mesh of meshes) mesh.userData.page = this.strands[0];
    this.shadow = new Strand(this, meshes.length);
    if (meshes[0].userData.hides) this.near = new Strand(this, meshes.length);
    this.shadow.castShadow = this.shadow.frustumCulled = this.shadow.visible = true;
    this.shadow.layers.set(SPARE_LAYER);
  }

  /** The corners of all of them in one piece. What each of them holds from now on is its part of that: nothing is kept twice. */
  private gather(meshes: THREE.Mesh[], corners: number) {
    const [first] = meshes, joint = new Map<THREE.InterleavedBuffer, THREE.InterleavedBuffer>();
    type Numbers = Float32Array;
    const join = (of: (m: THREE.Mesh) => { array: THREE.TypedArray }, size: number) => {
      const all = new ((of(first).array as Numbers).constructor as Float32ArrayConstructor)(corners * size);
      let at = 0;
      for (const m of meshes) {
        const one = of(m), long = m.geometry.attributes.position.count * size;
        all.set((one.array as Numbers).subarray(0, long), at);
        one.array = all.subarray(at, (at += long));
      }
      return all;
    };
    for (const [name, a] of Object.entries(first.geometry.attributes)) {
      if ((a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) {
        const { data, itemSize, offset, normalized } = a as THREE.InterleavedBufferAttribute;
        let both = joint.get(data);
        if (!both) joint.set(data, (both = new THREE.InterleavedBuffer(join((m) => (m.geometry.attributes[name] as THREE.InterleavedBufferAttribute).data, data.stride), data.stride)));
        this.geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(both, itemSize, offset, normalized));
      } else this.geometry.setAttribute(name, new THREE.BufferAttribute(join((m) => m.geometry.attributes[name] as THREE.BufferAttribute, a.itemSize), a.itemSize, a.normalized));
    }
  }

  private write(from: ArrayLike<number>, start: number, corner: number) {
    const to = this.list.array;
    let { end } = this;
    for (let i = start; i < from.length; i++) to[end++] = from[i] + corner;
    this.end = end;
  }

  /** Shorter lists have come for one of them, or some of its corners have moved */
  private renew(m: Member) {
    const { geometry } = m.mesh, index = geometry.index!, position = geometry.attributes.position as THREE.BufferAttribute;
    if (index !== m.list) {
      m.list = index;
      const start = this.end, long = index.count - m.full;
      // Without room for them it is drawn in full
      if (long > 0 && start + long <= this.list.count) {
        this.write(index.array, m.full, m.corner);
        m.more = start;
        this.list.addUpdateRange(start, long);
        this.list.needsUpdate = true;
      }
    }
    if (position.version !== m.version) {
      m.version = position.version;
      const to = this.geometry.attributes.position as THREE.BufferAttribute;
      // It is the same memory already, and only has to be sent
      if (!position.updateRanges.length) to.addUpdateRange(m.corner * 3, position.array.length);
      for (const { start, count } of position.updateRanges) to.addUpdateRange(m.corner * 3 + start, count);
      position.clearUpdateRanges();
      to.needsUpdate = true;
    }
  }

  private put(i: number, into: Strand, away: number) {
    const m = this.members[i], { geometry } = m.mesh, { start, count } = geometry.drawRange;
    if (geometry.index !== m.list || (geometry.attributes.position as THREE.BufferAttribute).version !== m.version) this.renew(m);
    if (start < m.full || m.more < 0) into.piece(m.from, m.full, away, i);
    else into.piece(m.more + start - m.full, Math.min(count, m.list.count - start), away, i);
  }

  /** @param planes the six sides of what the camera sees, four numbers each. @returns whether a box is in it at least in part */
  private inside(i: number, planes: Float64Array) {
    const { boxes } = this, b = i * 6;
    for (let p = 0; p < 24; p += 4) {
      const x = planes[p], y = planes[p + 1], z = planes[p + 2];
      if (x * boxes[x > 0 ? b + 3 : b] + y * boxes[y > 0 ? b + 4 : b + 1] + z * boxes[z > 0 ? b + 5 : b + 2] + planes[p + 3] < 0) return false;
    }
    return true;
  }

  /** How far a mesh is from the eye, m² */
  private away(i: number, eye: THREE.Vector3) {
    const { boxes } = this, b = i * 6;
    return Math.max(boxes[b] - eye.x, eye.x - boxes[b + 3], 0) ** 2 + Math.max(boxes[b + 1] - eye.y, eye.y - boxes[b + 4], 0) ** 2 + Math.max(boxes[b + 2] - eye.z, eye.z - boxes[b + 5], 0) ** 2;
  }

  /** @param ahead x, y, z and w of how far in front of the camera a spot is, m. @param send whether it may go to the graphics card without being in view */
  view(planes: Float64Array, ahead: THREE.Vector4, eye: THREE.Vector3, send: boolean) {
    const { members, strands, boxes, near, material: { transparent } } = this;
    for (const s of strands) s.begin();
    near?.begin();
    for (let i = 0; i < members.length; i++) {
      const m = members[i];
      if (!m.mesh.visible || !this.inside(i, planes)) continue;
      const b = i * 6, x = (boxes[b] + boxes[b + 3]) / 2, y = (boxes[b + 1] + boxes[b + 4]) / 2, z = (boxes[b + 2] + boxes[b + 5]) / 2;
      const deep = Math.abs(ahead.x * x + ahead.y * y + ahead.z * z + ahead.w);
      let k = 0;
      while (k < STRANDS - 1 && deep > ENDS[k]) k++;
      const s = strands[k];
      // Near ones first, but not to the metre: what lies together on the page is one piece then
      this.put(i, s, transparent ? -deep : Math.round(deep / 8));
      if (near && this.away(i, eye) < UNDERLAY.reach ** 2) this.put(i, near, i);
    }
    let any = false, under = near?.end() ? near : undefined;
    for (const s of strands) {
      s.visible = s.many > 0;
      if (!s.many) continue;
      any = true;
      // One of them is enough to tell of it
      s.userData.under = under;
      under = undefined;
      // Its place among the others is that of the piece that comes first
      const b = s.leader * 6;
      s.boundingSphere.center.set((boxes[b] + boxes[b + 3]) / 2, (boxes[b + 1] + boxes[b + 4]) / 2, (boxes[b + 2] + boxes[b + 5]) / 2);
      s.end();
    }
    if (any) this.sent = true;
    else if (send && !this.sent) strands[0].visible = this.sent = true;
  }

  shade(frustum: THREE.Frustum) {
    const { members, shadow } = this;
    for (let i = 0; i < 6; i++) {
      const { normal, constant } = frustum.planes[i];
      lampPlanes[i * 4] = normal.x; lampPlanes[i * 4 + 1] = normal.y; lampPlanes[i * 4 + 2] = normal.z; lampPlanes[i * 4 + 3] = constant;
    }
    shadow.begin();
    for (let i = 0; i < members.length; i++) {
      const { mesh } = members[i];
      if (mesh.castShadow && mesh.visible && this.inside(i, lampPlanes)) this.put(i, shadow, i);
    }
    return shadow.end();
  }
}
const lampPlanes = new Float64Array(24), eyePlanes = new Float64Array(24);
const sight = new THREE.Matrix4(), frustum = new THREE.Frustum();

/** How near two spots are on a line that fills the plane: those next to each other on it lie next to each other on the map as well */
function along(x: number, z: number) {
  let n = 0;
  for (let bit = 12; bit >= 0; bit--) n = n * 4 + ((x >> bit) & 1) * 2 + ((z >> bit) & 1);
  return n;
}

/**
 * Ground and houses are cut into squares, so that those out of view cost nothing, and into kinds. Drawn one by one, dozens of
 * them are told to the graphics card with the same material, the same place and other corners, and telling costs the
 * processor more than drawing. Here those of one material share their corners' memory, and all in view are drawn in one go, near
 * ones and far ones apart. The meshes themselves stay in the scene for whoever wants to know what stands where, and to hide them,
 * but no camera sees them any more.
 *
 * What it costs: the lists of triangles are there twice, once for the graphics card, 2 bytes a corner, or 4 where there are few.
 */
export class Strands {
  /** What is drawn, and the meshes as they were, for everyone else. Both belong into the scene. */
  readonly group = new THREE.Group();
  readonly stock = new THREE.Group();
  private readonly pages: Page[] = [];
  private readonly ahead = new THREE.Vector4();
  private readonly eye = new THREE.Vector3();
  private turn = 0;

  /**
   * @param meshes stand still, with corners where they are in the world. @param grows whether shorter lists of triangles are still to come.
   * @param handheld has little memory: what is never seen is not to go to the graphics card
   */
  constructor(meshes: THREE.Mesh[], grows: (mesh: THREE.Mesh) => boolean, private readonly handheld: boolean) {
    const kinds = new Map<string, THREE.Mesh[]>();
    for (const m of meshes) {
      const key = `${(m.material as THREE.Material).id}/${m.receiveShadow}/${!!m.userData.hides}/${Object.keys(m.geometry.attributes)}`;
      const there = kinds.get(key);
      if (there) there.push(m); else kinds.set(key, [m]);
    }
    const where = (m: THREE.Mesh) => {
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const { min, max } = m.geometry.boundingBox!;
      return along((min.x + max.x) / 64 + 4096, (min.z + max.z) / 64 + 4096);
    };
    for (const all of kinds.values()) {
      const order = all.map((m) => ({ m, at: where(m) })).sort((a, b) => a.at - b.at);
      const few = all.reduce((n, m) => n + m.geometry.index!.count, 0) < FEW * 3;
      let page: THREE.Mesh[] = [], corners = 0;
      const turnOver = () => { if (page.length) this.pages.push(new Page(page, page[0].material as THREE.Material, page[0].receiveShadow, grows)); page = []; corners = 0; };
      for (const { m } of order) {
        const { count } = m.geometry.attributes.position;
        if (!few && corners + count > ROOM) turnOver();
        page.push(m);
        corners += count;
      }
      turnOver();
    }
    for (const m of meshes) m.layers.disableAll();
    // Nor does three.js have to ask each of them in every picture
    this.stock.add(...meshes);
    this.stock.visible = false;
    this.stock.matrixAutoUpdate = this.stock.matrixWorldAutoUpdate = false;
    this.stock.updateMatrixWorld = () => {};
    for (const p of this.pages) this.group.add(...p.strands, p.shadow);
    this.group.matrixAutoUpdate = this.group.matrixWorldAutoUpdate = false;
    // Whoever goes through the scene has met all of this already, as the meshes it is made of
    this.group.traverse = () => {};
    this.group.updateMatrixWorld = () => {};
  }

  /** What this camera sees. Call it for each picture, before three.js looks what is in it. */
  view(camera: THREE.Camera) {
    sight.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(sight, camera.coordinateSystem, camera.reversedDepth);
    for (let i = 0; i < 6; i++) {
      const { normal, constant } = frustum.planes[i];
      eyePlanes[i * 4] = normal.x; eyePlanes[i * 4 + 1] = normal.y; eyePlanes[i * 4 + 2] = normal.z; eyePlanes[i * 4 + 3] = constant;
    }
    const e = sight.elements;
    this.ahead.set(e[2], e[6], e[10], e[14]);
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    // What has never been in view goes to the graphics card now and then, one page at a time, and not all of it round one corner
    let send = !this.handheld && ++this.turn % 8 === 0;
    for (const p of this.pages) {
      const { sent } = p;
      p.view(eyePlanes, this.ahead, this.eye, send);
      if (p.sent !== sent) send = false;
    }
  }

  dispose() { for (const p of this.pages) p.geometry.dispose(); }
}
