import * as THREE from 'three';
import { SPARE_LAYER } from './nearShadow';

/**
 * Materials that only show once something breaks. Preparing one takes the graphics card several
 * milliseconds, which would be felt in the middle of a crash, so each waits here for the loading screen.
 */
const waiting = new Map<THREE.Material, THREE.Mesh>();
const shape = new THREE.BufferGeometry();
for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2], ['color', 3]] as const) shape.setAttribute(name, new THREE.BufferAttribute(new Float32Array(3 * size), size));

export function late(material: THREE.Material, shaded = true) {
  if (waiting.has(material)) return;
  const mesh = new THREE.Mesh(shape, material);
  mesh.receiveShadow = shaded;
  mesh.castShadow = true;
  waiting.set(material, mesh);
}

/** Things that only show once something breaks, whose shape the graphics card is to have before that */
const things: THREE.Object3D[] = [];

/** The same for a whole object: what it is made of is sent while the map loads. Whoever needs it takes it from there. */
export function lateThing(...objects: THREE.Object3D[]) {
  things.push(...objects);
}

/** Everything handed in so far, to be drawn once out of sight */
export function takeLate() {
  const group = new THREE.Group();
  group.add(...waiting.values(), ...things);
  // It is nowhere to be seen, but has to be drawn all the same, or nothing of it would be sent
  group.traverse((o) => { o.frustumCulled = false; });
  waiting.clear();
  things.length = 0;
  return group;
}

type Drawn = THREE.Mesh & Partial<Pick<THREE.InstancedMesh, 'isInstancedMesh' | 'count' | 'instanceColor' | 'instanceMatrix'>>;

/**
 * Sees to it that one picture shows at least one thing of every kind there is: what lies out of sight, and what has none to show so far.
 *
 * Asking for a program is only half of it. The card, or its driver, does the rest when something is first drawn with it, and with nothing to draw
 * it does not: the first crash, the first rain, the first mud and the first tree run down each waited for that, up to a third of a second in software.
 * Where nothing has been thrown yet the first of them has no size, or stands at the origin, so that nothing of it can be seen.
 * @returns what puts everything back
 */
export function rouse(root: THREE.Object3D, renderer?: THREE.WebGLRenderer): () => void {
  const kinds = new Map<string, { o: Drawn; size: number }>();
  root.traverse((o) => {
    const mesh = o as Drawn, { geometry: g, material } = mesh;
    if (!g?.attributes.position || !material || (mesh.isInstancedMesh && !mesh.instanceMatrix!.count)) return;
    const layout = Object.entries(g.attributes).map(([name, { itemSize, normalized, array }]) => `${name}${itemSize}${array.constructor.name}${normalized}`).sort().join();
    const size = (g.index ?? g.attributes.position).count * (mesh.isInstancedMesh ? mesh.count || 1 : 1);
    for (const mat of [material].flat()) {
      const programs = (renderer?.properties.get(mat) as { programs?: Map<string, { id: number }> } | undefined)?.programs;
      const kind = `${programs ? [...programs.values()].map((p) => p.id) : mat.uuid} ${mat.side} ${!!mesh.isInstancedMesh} ${!!mesh.instanceColor} ${mesh.castShadow} ${mesh.layers.mask} ${layout}`;
      const known = kinds.get(kind);
      if (!known || size < known.size) kinds.set(kind, { o: mesh, size });
    }
  });
  const back: (() => void)[] = [];
  for (const o of new Set([...kinds.values()].map((k) => k.o))) {
    const g = o.geometry as THREE.InstancedBufferGeometry, { frustumCulled, count } = o, { instanceCount } = g, { drawRange } = g, range = drawRange.count;
    o.frustumCulled = false;
    if (o.isInstancedMesh && !count) o.count = 1;
    if (g.isInstancedBufferGeometry && !instanceCount) g.instanceCount = 1;
    if (!range) drawRange.count = 3;
    const empty = g.groups.filter((group) => !group.count);
    for (const group of empty) group.count = 3;
    back.push(() => {
      o.frustumCulled = frustumCulled;
      if (o.isInstancedMesh) o.count = count;
      if (g.isInstancedBufferGeometry) g.instanceCount = instanceCount;
      drawRange.count = range;
      for (const group of empty) group.count = 0;
    });
  }
  // Some share a shape
  return () => { for (const one of back.reverse()) one(); };
}

/**
 * One of every kind of solid thing that throws a shadow, for the shadow maps only. three.js draws them all with one material,
 * and looks for its shader again when copies or tints come in, but not when another side or a texture is: which ones the loading
 * screen would make by itself depends on what happens to stand next to what. To be added after the scene was compiled.
 */
export function shadowKinds() {
  const kinds = new THREE.Group();
  const add = (material: THREE.Material, copies: boolean, tinted: boolean) => {
    const mesh = copies ? new THREE.InstancedMesh(shape, material, 1) : new THREE.Mesh(shape, material);
    if (tinted) (mesh as THREE.InstancedMesh).setColorAt(0, new THREE.Color());
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    // One that the lamp sees, but no camera
    mesh.layers.set(SPARE_LAYER);
    kinds.add(mesh);
  };
  // What is painted has a shader of its own there too, whatever the picture
  const paint = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  paint.needsUpdate = true;
  const sides = [null, paint].flatMap((map) => [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide].map((side) => new THREE.MeshBasicMaterial({ side, map })));
  // From each to the next something changes that it looks for
  add(sides[0], false, false);
  for (const side of sides) {
    add(side, true, true);
    add(side, true, false);
    add(side, false, false);
  }
  return kinds;
}
