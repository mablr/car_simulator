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
