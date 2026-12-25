import * as THREE from 'three';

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

/** Everything handed in so far, to be drawn once out of sight */
export function takeLate() {
  const group = new THREE.Group();
  group.add(...waiting.values());
  waiting.clear();
  return group;
}
