import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { takeLate } from '../src/render/late';
import { hides, UNDERLAY, Underlay } from '../src/render/underlay';

/** A wall `z` metres ahead, 4 m wide */
const wall = (z: number, more: THREE.MeshStandardMaterialParameters = {}, marked = true) => {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshStandardMaterial(more));
  mesh.geometry.computeBoundingSphere();
  mesh.position.z = -z;
  mesh.updateMatrixWorld();
  hides(mesh, marked);
  return mesh;
};

/** Which of them it draws, and with what */
function laid(list: THREE.Mesh[], seen?: THREE.Camera) {
  const camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene(), drawn: { object: THREE.Object3D; name: string; side: THREE.Side; offset: number[]; at: number }[] = [];
  camera.updateMatrixWorld();
  const { mesh } = new Underlay(camera);
  const renderer = {
    renderLists: { get: () => ({ opaque: [mesh, ...list].map((object) => ({ object, geometry: object.geometry, material: object.material, group: null })) }) },
    renderBufferDirect: (_c: unknown, _s: unknown, _g: unknown, m: THREE.Material, object: THREE.Object3D) => drawn.push({ object, name: m.name, side: m.side, offset: [m.polygonOffsetFactor, m.polygonOffsetUnits], at: object.modelViewMatrix.elements[14] }),
  } as unknown as THREE.WebGLRenderer;
  mesh.onBeforeRender(renderer, scene, seen ?? camera, mesh.geometry, mesh.material as THREE.Material, null as never);
  return drawn;
}

describe('what hides others', () => {
  it('has its distance written down before anything is painted, if it is near and marked', () => {
    const near = wall(10), plain = wall(10, {}, false), far = wall(UNDERLAY.reach + 10);
    expect(laid([near, plain, far]).map((d) => d.object)).toEqual([near]);
    expect(laid(Array.from({ length: UNDERLAY.most + 5 }, () => wall(8)))).toHaveLength(UNDERLAY.most);
  });

  it('comes before all else, and paints nothing', () => {
    const { mesh } = new Underlay(new THREE.PerspectiveCamera()), flat = mesh.material as THREE.ShaderMaterial;
    expect(mesh.renderOrder).toBeLessThan(-1e4);
    expect(mesh.frustumCulled).toBe(false);
    expect([flat.colorWrite, flat.depthWrite, flat.transparent]).toEqual([false, true, false]);
    // Step by step what three.js does with a corner: a last digit apart, and walls would be full of holes
    for (const step of ['modelViewMatrix *', 'gl_Position = projectionMatrix * mvPosition;']) {
      expect(THREE.ShaderChunk.project_vertex).toContain(step);
      expect(flat.vertexShader).toContain(step);
    }
  });

  it('lies a little behind where it is painted afterwards, also where that was pushed back itself', () => {
    const [plain, pushed, both] = laid([wall(5), wall(5, { polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 12 }), wall(5, { side: THREE.DoubleSide })]);
    expect(plain.offset).toEqual([1, 2]);
    expect(pushed.offset).toEqual([3, 14]);
    expect([plain.side, both.side]).toEqual([THREE.FrontSide, THREE.DoubleSide]);
    // In its place already, though nobody has drawn it in this picture so far
    expect(plain.at).toBe(-5);
  });

  it('is left alone by mirrors, and has its shader made while the map loads', () => {
    expect(laid([wall(5)], new THREE.PerspectiveCamera())).toHaveLength(0);
    takeLate();
    const { mesh } = new Underlay(new THREE.PerspectiveCamera());
    expect(takeLate().children.map((o) => (o as THREE.Mesh).material)).toContain(mesh.material);
  });
});
