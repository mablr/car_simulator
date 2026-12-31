import * as THREE from 'three';

/** One way to draw a thing, and how far from the camera it will do, m */
export interface Look { geometry: THREE.BufferGeometry; upTo: number }
/** Where to find one thing of a layer */
export interface Place { mesh: THREE.InstancedMesh; index: number }

export interface Layer {
  name: string;
  material: THREE.Material;
  /** Nearest first. Beyond the last one nothing is drawn. */
  looks: Look[];
  /** Things in the same square of this side are drawn and left out together, m */
  side: number;
  casts: boolean;
  /** Whether shadows fall on it; yes if missing */
  receives?: boolean;
}

export const squareOf = (x: number, z: number, side: number) => `${Math.floor(x / side)}/${Math.floor(z / side)}`;

/**
 * This stays where it is. For a group that matters even more than for a mesh: three.js works out anew where everything in a
 * group is that may have moved. What does move in there, and says so, is still followed.
 */
export function still<T extends THREE.Object3D>(o: T) {
  o.updateMatrix();
  o.matrixAutoUpdate = false;
  return o;
}

/** Whoever makes the ball around something still larger, as one of its pieces got away, counts up here: others have made a note of it */
export const grown = { times: 0 };

/** Show each mesh, in world coordinates, until the camera is further than `upTo` from all that is in it, then the next one, then nothing */
export function byDistance(looks: { mesh: THREE.Mesh; upTo: number }[]) {
  const first = looks[0].mesh;
  const { center, radius } = (first as THREE.InstancedMesh).boundingSphere ?? first.geometry.boundingSphere!;
  const lod = new THREE.LOD();
  lod.position.copy(center);
  still(lod);
  let from = 0;
  for (const { mesh, upTo } of looks) {
    mesh.position.copy(center).negate();
    still(mesh);
    lod.addLevel(mesh, from);
    from = upTo + radius;
  }
  if (Number.isFinite(from)) lod.addLevel(still(new THREE.Object3D()), from);
  return lod;
}

/** Many equal things, cut into squares so that those out of sight cost nothing. @returns one place for each of `at` */
export function scatter(group: THREE.Group, layer: Layer, at: THREE.Matrix4[], tints?: number[]): Place[] {
  const squares = new Map<string, number[]>();
  at.forEach(({ elements: e }, i) => {
    const key = squareOf(e[12], e[14], layer.side);
    const list = squares.get(key);
    if (list) list.push(i);
    else squares.set(key, [i]);
  });
  const places: Place[] = new Array(at.length);
  const color = new THREE.Color();
  for (const list of squares.values()) {
    const near = new THREE.InstancedMesh(layer.looks[0].geometry, layer.material, list.length);
    list.forEach((i, index) => {
      near.setMatrixAt(index, at[i]);
      if (tints) near.setColorAt(index, color.setHex(tints[i]));
      places[i] = { mesh: near, index };
    });
    group.add(byDistance(layer.looks.map(({ geometry, upTo }, k) => {
      const mesh = k ? new THREE.InstancedMesh(geometry, layer.material, list.length) : near;
      mesh.name = k ? `${layer.name}-far` : layer.name;
      // All looks stand in the same places, also when those move
      mesh.instanceMatrix = near.instanceMatrix;
      mesh.instanceColor = near.instanceColor;
      mesh.castShadow = layer.casts;
      mesh.receiveShadow = layer.receives ?? true;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
      return { mesh, upTo };
    })));
  }
  return places;
}
