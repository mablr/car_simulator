import * as THREE from 'three';
import { late } from './late';

/** How far off the ball around a thing may be, m, and how many of them there are at most: each is a draw call more */
export const UNDERLAY = { reach: 20, most: 40 };

/** Whether whatever is behind this mesh is out of sight: it is large, has no holes, and stands where its corners say */
export function hides(mesh: THREE.Object3D, yes = true) {
  if (yes) mesh.userData.hides = true;
}

/** What `renderer.renderLists` holds once a scene is sorted */
interface Item { object: THREE.Object3D; geometry: THREE.BufferGeometry | null; material: THREE.Material | null; group: THREE.Group | null }

/**
 * Writes down how far away the large things near the eye are, before any of them is painted.
 *
 * Whatever is painted first and then hidden has been lit, weathered and mirrored for nothing, and in a street that was up to four
 * tenths of the work. No order cures it: a house, a road and the car are each one mesh, and every one hides a part of the others.
 * With the distances there to begin with, each dot is painted once. It costs next to nothing: no colours, and one program for all.
 */
export class Underlay {
  /** Comes before everything else, so that it is called with the list all sorted. Draws nothing itself. */
  readonly mesh: THREE.Mesh;
  private readonly flat: THREE.ShaderMaterial;
  private readonly ball = new THREE.Sphere();
  private readonly eye = new THREE.Vector3();

  /** @param camera of the picture. Mirrors are small, and see other things. */
  constructor(camera: THREE.Camera) {
    // To the bit what three.js does with a corner, as in movers.ts
    this.flat = new THREE.ShaderMaterial({
      name: 'Underlay', colorWrite: false, polygonOffset: true,
      vertexShader: 'void main() { vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 ); gl_Position = projectionMatrix * mvPosition; }',
      fragmentShader: 'void main() { gl_FragColor = vec4( 0.0 ); }',
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(9, 3)), this.flat);
    late(this.flat, false);
    this.mesh.name = 'underlay';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1e5;
    this.mesh.onBeforeRender = (renderer, scene, seen) => { if (seen === camera) this.lay(renderer, scene as THREE.Scene, camera); };
  }

  private lay(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    const { opaque } = renderer.renderLists.get(scene, 0) as unknown as { opaque: Item[] }, { flat, ball, eye } = this;
    eye.setFromMatrixPosition(camera.matrixWorld);
    let left = UNDERLAY.most;
    for (let i = 0; i < opaque.length && left; i++) {
      const { object, geometry, material, group } = opaque[i], { hides, under } = object.userData;
      if (!hides && !under) continue;
      if (!under) {
        ball.copy(geometry!.boundingSphere!).applyMatrix4(object.matrixWorld);
        if (ball.center.distanceTo(eye) - ball.radius > UNDERLAY.reach) continue;
      }
      left--;
      // A little further away than it will be painted, whatever that is
      flat.polygonOffsetFactor = (material!.polygonOffset ? material!.polygonOffsetFactor : 0) + 1;
      flat.polygonOffsetUnits = (material!.polygonOffset ? material!.polygonOffsetUnits : 0) + 2;
      flat.side = material!.side;
      object.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld);
      // Of blocks drawn in one go the near ones alone, which takes the same three steps as when three.js draws them: see strands.ts
      if (under) under.onBeforeRender(renderer, scene, camera, geometry, flat, group);
      renderer.renderBufferDirect(camera, scene, geometry!, flat, object, group as never);
      if (under) under.onAfterRender(renderer, scene, camera, geometry, flat, group);
    }
  }
}
