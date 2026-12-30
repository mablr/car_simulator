import * as THREE from 'three';

/** One pass over a texture */
export class Pass {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  constructor(readonly material: THREE.ShaderMaterial) {
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  run(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null) {
    const before = renderer.getRenderTarget();
    const { autoUpdate, needsUpdate } = renderer.shadowMap;
    renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false;
    // What is laid over something must find it still there
    const { autoClear } = renderer;
    renderer.autoClear = !this.material.transparent;
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(before);
    renderer.shadowMap.autoUpdate = autoUpdate;
    renderer.shadowMap.needsUpdate = needsUpdate;
  }

  dispose() {
    this.quad.geometry.dispose();
    this.material.dispose();
  }
}
