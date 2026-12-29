import * as THREE from 'three';

/**
 * Shared GPU uniforms for real-time planar mirror reflections on water.
 * Bound by `Water` (`src/render/water.ts`) and driven by `PlanarReflection.update()`.
 * When `uPlanarOn` is 0 (Low quality, mobile, or before first capture), the water shader
 * falls back to zero-cost sky + cubemap reflections without sampling `uPlanarMap`.
 */
export const PLANAR_UNIFORMS = {
  uPlanarMap: { value: null as THREE.Texture | null },
  uPlanarMatrix: { value: new THREE.Matrix4() },
  uPlanarOn: { value: 0 },
};

function pickRenderTargetType(renderer: THREE.WebGLRenderer): THREE.TextureDataType {
  const ext = renderer.extensions;
  const hasHalfFloatRender = Boolean(
    ext?.has?.('EXT_color_buffer_half_float')
    || ext?.has?.('EXT_color_buffer_float')
    || ext?.has?.('OES_texture_half_float')
    || (renderer.capabilities?.isWebGL2 && !ext?.has),
  );
  return hasHalfFloatRender ? THREE.HalfFloatType : THREE.UnsignedByteType;
}

/**
 * Real-time planar mirror reflections across a horizontal water plane (`y = waterLevel`).
 * Mirrors the active perspective camera, applies Eric Lengyel's oblique near-plane clipping
 * so underwater geometry never pollutes the reflection, skips shadow-map re-renders during
 * the reflection pass, and performs zero per-frame heap allocations.
 */
export class PlanarReflection {
  readonly target: THREE.WebGLRenderTarget;
  waterLevel: number;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly mirrorCam: THREE.PerspectiveCamera;
  private readonly biasMatrix = new THREE.Matrix4().set(
    0.5, 0.0, 0.0, 0.5,
    0.0, 0.5, 0.0, 0.5,
    0.0, 0.0, 0.5, 0.5,
    0.0, 0.0, 0.0, 1.0,
  );

  // Reusable scratch math objects (zero per-frame allocations)
  private readonly camPos = new THREE.Vector3();
  private readonly camRight = new THREE.Vector3();
  private readonly camUp = new THREE.Vector3();
  private readonly camBack = new THREE.Vector3();
  private readonly mirrorPos = new THREE.Vector3();
  private readonly mirrorTarget = new THREE.Vector3();
  private readonly mirrorUp = new THREE.Vector3();
  private readonly planePoint = new THREE.Vector3();
  private readonly planeNormal = new THREE.Vector3();
  private readonly worldPlane = new THREE.Plane();
  private readonly clipPlane = new THREE.Vector4();
  private readonly clipQ = new THREE.Vector4();
  private readonly normalMatrix = new THREE.Matrix3();
  private hasRendered = false;

  constructor(renderer: THREE.WebGLRenderer, waterLevel: number, size = 512) {
    this.renderer = renderer;
    this.waterLevel = waterLevel;

    const clampedSize = Math.max(64, Math.round(size));
    const type = pickRenderTargetType(renderer);
    this.target = new THREE.WebGLRenderTarget(clampedSize, clampedSize, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      type,
      depthBuffer: true,
      stencilBuffer: false,
    });

    this.mirrorCam = new THREE.PerspectiveCamera();
    if (renderer.coordinateSystem !== undefined) {
      this.mirrorCam.coordinateSystem = renderer.coordinateSystem;
    }
  }

  /**
   * Renders the mirrored scene into `this.target` and updates `PLANAR_UNIFORMS`.
   * Pass `skip = true` on throttled frames to reuse the previous valid reflection at zero GPU cost.
   */
  update(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    waterMesh: THREE.Object3D | null,
    skip = false,
  ): void {
    if (skip || !waterMesh) {
      if (!this.hasRendered) {
        PLANAR_UNIFORMS.uPlanarOn.value = 0;
      }
      return;
    }

    camera.updateMatrixWorld();
    this.camPos.setFromMatrixPosition(camera.matrixWorld);

    if (this.camPos.y <= this.waterLevel + 0.05) {
      if (!this.hasRendered) {
        PLANAR_UNIFORMS.uPlanarOn.value = 0;
      }
      return;
    }

    const { mirrorCam, camPos, camRight, camUp, camBack, mirrorPos, mirrorTarget, mirrorUp } = this;
    const h = this.waterLevel;

    // Extract orthonormal world-space basis from the active camera.
    // Reflecting position, target, and up across y = h keeps a right-handed basis (det = +1)
    // so front-face winding & backface culling stay intact while covering 100% of visible water pixels.
    camera.matrixWorld.extractBasis(camRight, camUp, camBack);
    // Camera forward is -camBack
    mirrorPos.set(camPos.x, 2 * h - camPos.y, camPos.z);
    mirrorTarget.set(
      camPos.x - camBack.x,
      2 * h - (camPos.y - camBack.y),
      camPos.z - camBack.z,
    );
    mirrorUp.set(camUp.x, -camUp.y, camUp.z);

    mirrorCam.position.copy(mirrorPos);
    mirrorCam.up.copy(mirrorUp);
    mirrorCam.lookAt(mirrorTarget);
    mirrorCam.fov = camera.fov;
    mirrorCam.aspect = camera.aspect;
    mirrorCam.near = camera.near;
    mirrorCam.far = camera.far;
    mirrorCam.zoom = camera.zoom;
    mirrorCam.updateMatrixWorld(true);
    mirrorCam.updateProjectionMatrix();

    // Lengyel oblique near-plane clipping: clip everything below y = waterLevel - clipBias.
    // Small bias avoids hairline gaps where quays, bridges, or waves meet the water surface
    // while keeping the plane strictly in front of mirrorCam.
    const clipBias = Math.min(0.02, (camPos.y - h) * 0.25);
    this.worldPlane.setComponents(0, 1, 0, -(h - clipBias));
    this.planePoint.set(0, h - clipBias, 0).applyMatrix4(mirrorCam.matrixWorldInverse);
    this.normalMatrix.getNormalMatrix(mirrorCam.matrixWorldInverse);
    this.planeNormal.copy(this.worldPlane.normal).applyMatrix3(this.normalMatrix).normalize();

    const clipD = -this.planePoint.dot(this.planeNormal);
    this.clipPlane.set(this.planeNormal.x, this.planeNormal.y, this.planeNormal.z, clipD);

    const e = mirrorCam.projectionMatrix.elements;
    const cp = this.clipPlane;
    const q = this.clipQ;
    q.x = (Math.sign(cp.x) + e[8]) / e[0];
    q.y = (Math.sign(cp.y) + e[9]) / e[5];
    q.z = -1.0;
    q.w = (1.0 + e[10]) / e[14];

    const dot = cp.dot(q);
    if (dot > 1e-5) {
      const scale = 2.0 / dot;
      e[2] = cp.x * scale;
      e[6] = cp.y * scale;
      e[10] = cp.z * scale + 1.0;
      e[14] = cp.w * scale;
    }

    // Projective texture matrix: worldPos -> [0, 1] reflection texture coordinates
    PLANAR_UNIFORMS.uPlanarMatrix.value
      .copy(this.biasMatrix)
      .multiply(mirrorCam.projectionMatrix)
      .multiply(mirrorCam.matrixWorldInverse);

    const { renderer } = this;
    const prevTarget = renderer.getRenderTarget();
    const prevXrEnabled = renderer.xr?.enabled ?? false;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevShadowNeeds = renderer.shadowMap.needsUpdate;
    const prevWaterVisible = waterMesh.visible;

    // Avoid WebGL sampler/render-target feedback while rendering the reflection pass
    PLANAR_UNIFORMS.uPlanarMap.value = null;
    PLANAR_UNIFORMS.uPlanarOn.value = 0;

    try {
      waterMesh.visible = false;
      if (renderer.xr) renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;

      renderer.setRenderTarget(this.target);
      renderer.clear();
      renderer.render(scene, mirrorCam);
    } finally {
      waterMesh.visible = prevWaterVisible;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      renderer.shadowMap.needsUpdate = prevShadowNeeds;
      if (renderer.xr) renderer.xr.enabled = prevXrEnabled;
      renderer.setRenderTarget(prevTarget);
    }

    this.hasRendered = true;
    PLANAR_UNIFORMS.uPlanarMap.value = this.target.texture;
    PLANAR_UNIFORMS.uPlanarOn.value = 1;
  }

  /** Cleanly resizes the reflection target when graphics quality changes. */
  resize(size: number): void {
    const clampedSize = Math.max(64, Math.round(size));
    if (this.target.width === clampedSize && this.target.height === clampedSize) return;
    this.target.setSize(clampedSize, clampedSize);
    this.hasRendered = false;
    PLANAR_UNIFORMS.uPlanarOn.value = 0;
  }

  dispose(): void {
    PLANAR_UNIFORMS.uPlanarMap.value = null;
    PLANAR_UNIFORMS.uPlanarOn.value = 0;
    this.hasRendered = false;
    this.target.dispose();
  }
}
