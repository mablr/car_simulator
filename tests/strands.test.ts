import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SPARE_LAYER } from '../src/render/nearShadow';
import { Strands } from '../src/render/strands';
import { hides, Underlay } from '../src/render/underlay';

const stone = new THREE.MeshStandardMaterial(), glass = new THREE.MeshStandardMaterial({ transparent: true });

/** A block of a town, with its corners where they are in the world */
function block(x: number, z: number, material: THREE.Material = stone, receives = true) {
  const geometry = new THREE.BoxGeometry(10, 10, 10).translate(x, 5, z);
  geometry.clearGroups();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = receives;
  mesh.castShadow = true;
  return mesh;
}
type Strand = THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
interface Call { from: number; count: number; bytes: number }

/** What the graphics chip is told to draw for a strand, going through it as three.js does: middles of the triangles, in turn */
function drawn(strand: Strand, multi = true) {
  const calls: Call[] = [];
  const gl = { TRIANGLES: 4, UNSIGNED_SHORT: 0x1403, UNSIGNED_INT: 0x1405, drawElements: (_: number, count: number, type: number, from: number) => { calls.push({ from, count, bytes: type === 0x1403 ? 2 : 4 }); } };
  const extension = { multiDrawElementsWEBGL: (_: number, counts: Int32Array, a: number, type: number, offsets: Int32Array, b: number, many: number) => { for (let i = 0; i < many; i++) gl.drawElements(4, counts[a + i], type, offsets[b + i]); } };
  const renderer = { getContext: () => gl, extensions: { get: () => (multi ? extension : null) } };
  const index = strand.geometry.index!, bytes = index.array.BYTES_PER_ELEMENT;
  (strand.onBeforeRender as unknown as (r: unknown) => void)(renderer);
  calls.push({ from: strand.geometry.drawRange.start * bytes, count: strand.geometry.drawRange.count, bytes });
  (strand.onAfterRender as unknown as (r: unknown) => void)(renderer);
  const found: string[] = [], position = strand.geometry.attributes.position;
  for (const { from, count, bytes: size } of calls) {
    expect(size).toBe(bytes);
    for (let i = from / bytes; i < from / bytes + count; i += 3) {
      const m = [0, 1, 2].map((k) => [0, 1, 2].reduce((sum, c) => sum + position.getComponent(index.getX(i + c), k), 0) / 3);
      found.push(m.map((v) => v.toFixed(2)).join(' '));
    }
  }
  return { found, calls: calls.length };
}
const middles = (mesh: THREE.Mesh, many = mesh.geometry.index!.count, from = 0) => {
  const { index, attributes: { position } } = mesh.geometry, found: string[] = [];
  for (let i = from; i < from + many; i += 3) found.push([0, 1, 2].map((k) => ([0, 1, 2].reduce((sum, c) => sum + position.getComponent(index!.getX(i + c), k), 0) / 3).toFixed(2)).join(' '));
  return found;
};
const eye = (x: number, z: number, toX: number, toZ: number) => {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
  camera.position.set(x, 5, z);
  camera.lookAt(toX, 5, toZ);
  camera.updateMatrixWorld();
  return camera;
};
const seen = (all: Strands) => (all.group.children as Strand[]).filter((s) => s.visible && !s.layers.isEnabled(SPARE_LAYER));
const none = () => false;

describe('strands of a town', () => {
  it('draw exactly the blocks in view, with few calls, near ones first and apart from the far ones', () => {
    const blocks = [block(0, -20), block(5, -60), block(0, -400), block(-5, -80), block(0, 100)], all = new Strands(blocks, none, true);
    const before = blocks.map((b) => middles(b));
    all.view(eye(0, 0, 0, -1));
    const strands = seen(all);
    expect(strands).toHaveLength(3);
    const [near, middle, far] = strands.map((s) => drawn(s));
    expect(near.found).toEqual(before[0]);
    expect(middle.found.sort()).toEqual([...before[1], ...before[3]].sort());
    expect(far.found).toEqual(before[2]);
    // three.js puts them in their order by this
    expect(strands.map((s) => Math.round(-(s as unknown as { boundingSphere: THREE.Sphere }).boundingSphere.center.z))).toEqual([20, 60, 400]);
    // The meshes are there for whoever asks, but no camera sees them
    for (const b of blocks) for (let l = 0; l < 32; l++) expect(b.layers.isEnabled(l)).toBe(false);
  });

  it('heed what is hidden, and do without the extension', () => {
    const blocks = Array.from({ length: 6 }, (_, i) => block(i * 12 - 30, -200)), all = new Strands(blocks, none, true);
    all.view(eye(0, 0, 0, -1));
    // Neighbours in memory are one piece
    expect(drawn(seen(all)[0], false).calls).toBeLessThan(6);
    blocks[2].visible = blocks[4].visible = false;
    all.view(eye(0, 0, 0, -1));
    const [strand] = seen(all), want = [0, 1, 3, 5].flatMap((i) => middles(blocks[i])).sort();
    for (const multi of [true, false]) expect(drawn(strand, multi).found.sort()).toEqual(want);
    for (const b of blocks) b.visible = false;
    all.view(eye(0, 0, 0, -1));
    expect(seen(all)).toEqual([]);
  });

  it('keep materials and shaded ground apart, and draw what shows through from the back', () => {
    const all = new Strands([block(0, -200), block(20, -200, stone, false), block(-20, -200, glass), block(-20, -300, glass)], none, true);
    all.view(eye(0, 0, 0, -1));
    const strands = seen(all);
    expect(strands).toHaveLength(3);
    expect(strands.map((s) => s.receiveShadow).sort()).toEqual([false, true, true]);
    const panes = drawn(strands.find((s) => s.material === glass)!).found.map((m) => Number(m.split(' ')[2]));
    expect(Math.max(...panes.slice(0, 12))).toBeLessThan(Math.min(...panes.slice(12)));
  });

  it('take the shorter lists once they come, where there is room', () => {
    for (const grows of [true, false]) {
      const [one, other] = [block(0, -200), block(20, -200)], all = new Strands([one, other], () => grows, true), camera = eye(0, 0, 0, -1);
      all.view(camera);
      // As thin.ts does it: shorter lists behind the full one
      const full = one.geometry.index!, list = new THREE.BufferAttribute(new Uint16Array([...full.array, ...full.array.slice(0, 12), ...full.array.slice(6, 12)]), 1);
      one.geometry.setIndex(list);
      one.geometry.setDrawRange(full.count + 12, 6);
      all.view(camera);
      const want = grows ? middles(one, 6, full.count + 12) : middles(one, full.count);
      expect(drawn(seen(all)[0]).found.sort()).toEqual([...want, ...middles(other)].sort());
      one.geometry.setDrawRange(0, full.count);
      all.view(camera);
      expect(drawn(seen(all)[0]).found.sort()).toEqual([...middles(one, full.count), ...middles(other)].sort());
    }
  });

  it('send corners that have moved, and nothing else', () => {
    const [one, other] = [block(0, -200), block(20, -200)], all = new Strands([one, other], none, true), camera = eye(0, 0, 0, -1);
    all.view(camera);
    const position = other.geometry.attributes.position as THREE.BufferAttribute;
    position.setY(3, 9);
    position.addUpdateRange(9, 3);
    position.needsUpdate = true;
    all.view(camera);
    const page = seen(all)[0].geometry.attributes.position as THREE.BufferAttribute;
    expect(page.version).toBe(1);
    expect(page.updateRanges).toHaveLength(1);
    const { start, count } = page.updateRanges[0];
    expect(count).toBe(3);
    expect(page.array[start + 1]).toBe(9);
    expect(drawn(seen(all)[0]).found.sort()).toEqual([...middles(one), ...middles(other)].sort());
  });

  it('throw the shadows of those that may, as the sun sees them', () => {
    const blocks = [block(0, -20), block(0, 30), block(900, 0), block(0, 60)], all = new Strands(blocks, none, true);
    blocks[3].castShadow = false;
    const shades = (all.group.children as Strand[]).filter((s) => s.castShadow), sun = eye(-100, 0, 0, 0), frustum = new THREE.Frustum();
    expect(shades).toHaveLength(1);
    frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(sun.projectionMatrix, sun.matrixWorldInverse));
    expect(shades[0].intersectsFrustum(frustum)).toBe(true);
    expect(drawn(shades[0]).found.sort()).toEqual([0, 1, 2].flatMap((i) => middles(blocks[i])).sort());
    for (const b of blocks) b.castShadow = false;
    expect(shades[0].intersectsFrustum(frustum)).toBe(false);
  });

  it('go to the graphics card a page at a time, before anyone turns their way, but not on a phone', () => {
    const behind = () => [block(0, 100), block(0, 100, glass)], camera = eye(0, 0, 0, -1);
    const drive = (handheld: boolean) => { const all = new Strands(behind(), none, handheld); return Array.from({ length: 40 }, () => { all.view(camera); return seen(all).map((s) => drawn(s).found.length); }).filter((s) => s.length); };
    expect(drive(false)).toEqual([[0], [0]]);
    expect(drive(true)).toEqual([]);
  });

  it('keep lists of 16 bits where there are many corners', () => {
    const many = () => { const g = new THREE.PlaneGeometry(20, 20, 150, 150).translate(0, 5, -200); return new THREE.Mesh(g, stone); };
    const small = new Strands([many(), many()], none, true), large = new Strands(Array.from({ length: 14 }, many), none, true);
    const lists = (s: Strands) => [...new Set((s.group.children as Strand[]).map((c) => c.geometry))].map((g) => g.index!.array.BYTES_PER_ELEMENT);
    expect(lists(small)).toEqual([2]);
    expect(lists(large)).toEqual(Array(7).fill(2));
    expect(lists(new Strands([many(), many(), many()], none, true))).toEqual([4]);
  });

  it('write down how far away the near blocks are before they are painted, and only those', () => {
    const blocks = [block(0, -20), block(0, -24), block(0, -90), block(0, 100)], camera = eye(0, 0, 0, -1), glazed = block(0, -20, glass);
    for (const b of blocks) hides(b);
    const all = new Strands([...blocks, glazed], none, true), { mesh } = new Underlay(camera), before = blocks.map((b) => middles(b));
    all.view(camera);
    const painted: string[] = [];
    let laid = 0;
    const strands = seen(all), renderer = {
      renderLists: { get: () => ({ opaque: strands.map((object) => ({ object, geometry: object.geometry, material: object.material, group: null })) }) },
      renderBufferDirect: (_c: unknown, _s: unknown, geometry: THREE.BufferGeometry) => {
        laid++;
        const { start, count } = geometry.drawRange, all = middles({ geometry } as THREE.Mesh, count, start);
        painted.push(...all);
      },
      getContext: () => ({ drawElements: () => { throw new Error('one piece is enough for what lies side by side'); } }),
      extensions: { get: () => null },
    } as unknown as THREE.WebGLRenderer;
    mesh.onBeforeRender(renderer, new THREE.Scene(), camera, mesh.geometry, mesh.material as THREE.Material, null as never);
    expect(laid).toBe(1);
    expect(painted.sort()).toEqual([...before[0], ...before[1]].sort());
  });

  it('are known by the blocks they are made of, so that a shape is sent once and not twice', () => {
    const blocks = [block(0, -20), block(0, -40)], all = new Strands(blocks, none, true);
    const shapes = new Set(blocks.map((b) => (b.userData.page as THREE.Mesh).geometry));
    expect([...shapes]).toEqual([(all.group.children[0] as THREE.Mesh).geometry]);
  });
});
