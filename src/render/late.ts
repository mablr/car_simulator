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
 * Every kind of thing that throws a plain shadow, for the sun to see once while the map loads.
 *
 * three.js draws all of them with one material and gives it the sides and the picture of each in turn, but only looks for the
 * program that goes with these when a single thing follows a flock, or the other way round. So which programs there are depends
 * on what happens to follow what: a wheel that came off had one built in the middle of the crash. Here each kind follows its opposite.
 */
export function shadowKinds(): THREE.Group {
  const group = new THREE.Group(), picture = new THREE.Texture();
  for (const map of [null, picture]) for (const side of [THREE.FrontSide, THREE.DoubleSide]) {
    const material = new THREE.MeshBasicMaterial({ map, side });
    const [flock, dyed] = [0, 1].map(() => new THREE.InstancedMesh(shape, material, 1));
    dyed.setColorAt(0, new THREE.Color());
    group.add(new THREE.Mesh(shape, material), flock, new THREE.Mesh(shape, material), dyed);
  }
  for (const o of group.children) {
    o.castShadow = true;
    o.frustumCulled = false;
    o.layers.set(SPARE_LAYER);
  }
  return group;
}
