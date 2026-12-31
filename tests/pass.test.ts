import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Pass } from '../src/render/pass';

describe('a pass over a texture', () => {
  it('has nothing worked out anew that never moves', () => {
    const drawn: [THREE.Scene, THREE.Camera][] = [];
    const renderer = {
      autoClear: true, shadowMap: { autoUpdate: false, needsUpdate: false }, getRenderTarget: () => null, setRenderTarget() {},
      render: (scene: THREE.Scene, camera: THREE.Camera) => drawn.push([scene, camera]),
    };
    const pass = new Pass(new THREE.ShaderMaterial());
    pass.run(renderer as unknown as THREE.WebGLRenderer, null);
    const [[scene, camera]] = drawn, all: THREE.Object3D[] = [camera];
    scene.traverse((o) => all.push(o));
    expect(all).toHaveLength(3);
    for (const o of all) {
      expect([o.matrixAutoUpdate, o.matrixWorldAutoUpdate]).toEqual([false, false]);
      // And it is where it should be all the same
      expect(o.matrixWorld.equals(new THREE.Matrix4())).toBe(true);
    }
    pass.dispose();
  });
});
