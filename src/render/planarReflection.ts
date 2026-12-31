import * as THREE from 'three';
import { asSheet } from './grade';
import { CAR_LAYER } from './nearShadow';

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

/** Beyond this the air and the waves leave little of a reflection, m */
const FAR = 650;
/** A little more than the picture shows, for the frames until it is drawn anew */
const WIDER = 1.07;
/** The same around the part of it that has water in it, and what waves show from above and below that. Shares of half the picture. */
const [BESIDE, ABOVE, BELOW] = [0.14, 0.32, 0.14];
/** How far below the level things are still mirrored: in the troughs of the waves their feet can be seen, m */
const DIP = 0.3;
/** Smallest side, px, and the step sides change by */
const STEP = 64;
/** Whole seconds are not known here: pictures drawn before it may shrink again */
const PATIENCE = 30;

/** Dots along a side for a share of the picture: enough for that share, in steps, never beyond `most` */
export function dotsFor(share: number, whole: number, most: number) {
  return Math.min(most, Math.max(STEP, Math.ceil((share * whole) / STEP) * STEP));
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
  private readonly lastAt = new THREE.Vector3(Infinity, 0, 0);
  private readonly lastWay = new THREE.Vector3();
  private readonly mirrorPos = new THREE.Vector3();
  private readonly mirrorTarget = new THREE.Vector3();
  private readonly mirrorUp = new THREE.Vector3();
  private readonly planePoint = new THREE.Vector3();
  private readonly planeNormal = new THREE.Vector3();
  private readonly worldPlane = new THREE.Plane();
  private readonly clipPlane = new THREE.Vector4();
  private readonly clipQ = new THREE.Vector4();
  private readonly normalMatrix = new THREE.Matrix3();
  private readonly tilt: THREE.Mesh;
  private readonly tilted = new THREE.Matrix4();
  private readonly sight = new THREE.Matrix4();
  private readonly hidden: boolean[] = [];
  private hasRendered = false;
  private wait = 0;
  private size: number;
  /** A thing that moves, and how far it reaches from its middle, m: left out while it stands where the mirror does not look */
  mover?: { root: THREE.Object3D; reach: number };
  private readonly frustum = new THREE.Frustum();
  private readonly ball = new THREE.Sphere();
  /** Times it was larger than need be */
  private spare = 0;

  constructor(renderer: THREE.WebGLRenderer, waterLevel: number, size = 512) {
    this.renderer = renderer;
    this.waterLevel = waterLevel;

    const clampedSize = (this.size = Math.max(64, Math.round(size)));
    const type = pickRenderTargetType(renderer);
    this.target = asSheet(new THREE.WebGLRenderTarget(clampedSize, clampedSize, {
      // Rough water looks up a smaller, blurred picture
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: true,
      type,
      depthBuffer: true,
      stencilBuffer: false,
    }));

    this.mirrorCam = new THREE.PerspectiveCamera();
    this.mirrorCam.layers.enable(CAR_LAYER);
    // The tilted near plane spoils the far one, and three.js would leave out nothing however far away. So it sorts with
    // the plain frustum, and the first thing drawn, which nobody sees, tilts it.
    this.tilt = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(9, 3)), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false }));
    this.tilt.frustumCulled = false;
    this.tilt.renderOrder = -1e6;
    this.tilt.onBeforeRender = (_r, _s, camera) => { camera.projectionMatrix.copy(this.tilted); };
    if (renderer.coordinateSystem !== undefined) {
      this.mirrorCam.coordinateSystem = renderer.coordinateSystem;
    }
  }

  /** Have the shader made that `tilt` is drawn with, long before any water comes into view */
  warm(scene: THREE.Scene) {
    const { renderer } = this, was = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.compile(this.tilt, this.mirrorCam, scene);
    renderer.setRenderTarget(was);
  }

  /**
   * Renders the mirrored scene into `this.target` and updates `PLANAR_UNIFORMS`.
   * Pass `skip = true` on throttled frames to reuse the previous valid reflection at zero GPU cost: it hangs on the
   * world and not on the picture, so it stays in place. Otherwise it is drawn for every other frame, or more seldom.
   * @param without what the water has no use for
   * @param span the part of the picture that has water in it, as x0 y0 x1 y1 from -1 to 1. Only what that mirrors is
   * drawn, and the less of the picture it is, the fewer dots it gets.
   */
  update(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    waterMesh: THREE.Object3D | null,
    skip = false,
    without: readonly THREE.Object3D[] = [],
    span?: THREE.Vector4,
  ): void {
    if (this.wait > 0) this.wait--;
    if (skip || !waterMesh || this.wait > 0) {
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
    mirrorCam.fov = 2 * THREE.MathUtils.RAD2DEG * Math.atan(Math.tan((camera.fov * THREE.MathUtils.DEG2RAD) / 2) * WIDER);
    mirrorCam.aspect = camera.aspect;
    mirrorCam.near = camera.near;
    mirrorCam.far = Math.min(camera.far, FAR);
    mirrorCam.zoom = camera.zoom;
    mirrorCam.updateMatrixWorld(true);
    mirrorCam.updateProjectionMatrix();

    if (span) this.crop(span);

    // Lengyel oblique near-plane clipping: clip everything below y = waterLevel - clipBias.
    // The bias keeps the feet of quays, bridges and beaches in the mirror where waves dip below the level,
    // while the plane stays strictly in front of mirrorCam.
    const clipBias = Math.min(DIP, (camPos.y - h) * 0.25);
    this.worldPlane.setComponents(0, 1, 0, -(h - clipBias));
    this.planePoint.set(0, h - clipBias, 0).applyMatrix4(mirrorCam.matrixWorldInverse);
    this.normalMatrix.getNormalMatrix(mirrorCam.matrixWorldInverse);
    this.planeNormal.copy(this.worldPlane.normal).applyMatrix3(this.normalMatrix).normalize();

    const clipD = -this.planePoint.dot(this.planeNormal);
    this.clipPlane.set(this.planeNormal.x, this.planeNormal.y, this.planeNormal.z, clipD);

    const e = this.tilted.copy(mirrorCam.projectionMatrix).elements;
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
      .multiply(this.tilted)
      .multiply(mirrorCam.matrixWorldInverse);

    const { renderer, mover } = this;
    const moverSeen = mover?.root.visible ?? false;
    const prevTarget = renderer.getRenderTarget();
    const prevXrEnabled = renderer.xr?.enabled ?? false;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevShadowNeeds = renderer.shadowMap.needsUpdate;
    const prevWaterVisible = waterMesh.visible;

    // Avoid WebGL sampler/render-target feedback while rendering the reflection pass
    PLANAR_UNIFORMS.uPlanarMap.value = null;
    PLANAR_UNIFORMS.uPlanarOn.value = 0;

    const prevMatrixAuto = scene.matrixWorldAutoUpdate;
    const prevExposure = renderer.toneMappingExposure;
    for (let i = 0; i < without.length; i++) {
      this.hidden[i] = without[i].visible;
      without[i].visible = false;
    }

    try {
      waterMesh.visible = false;
      if (renderer.xr) renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;

      renderer.setRenderTarget(this.target);
      renderer.clear();
      // Whoever has moved since the last frame has to be told once, and that is here, before the picture
      scene.updateMatrixWorld();
      scene.matrixWorldAutoUpdate = false;
      // As it is, not as on the sheet: blurred by the waves, a small bright lamp must still light up a long streak
      renderer.toneMappingExposure = -1;
      if (mover) {
        this.frustum.setFromProjectionMatrix(this.sight.multiplyMatrices(mirrorCam.projectionMatrix, mirrorCam.matrixWorldInverse), mirrorCam.coordinateSystem);
        this.ball.center.setFromMatrixPosition(mover.root.matrixWorld);
        this.ball.radius = mover.reach;
        mover.root.visible &&= this.frustum.intersectsSphere(this.ball);
      }
      scene.add(this.tilt);
      renderer.render(scene, mirrorCam);
    } finally {
      scene.remove(this.tilt);
      if (mover) mover.root.visible = moverSeen;
      for (let i = 0; i < without.length; i++) without[i].visible = this.hidden[i];
      scene.matrixWorldAutoUpdate = prevMatrixAuto;
      renderer.toneMappingExposure = prevExposure;
      waterMesh.visible = prevWaterVisible;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      renderer.shadowMap.needsUpdate = prevShadowNeeds;
      if (renderer.xr) renderer.xr.enabled = prevXrEnabled;
      renderer.setRenderTarget(prevTarget);
    }

    this.hasRendered = true;
    // Boats and trees sway slowly. Only a camera that moves needs a new one soon, and less so for a strip of water far off.
    const still = camPos.distanceToSquared(this.lastAt) < 0.0025 && this.lastWay.angleTo(camBack) < 0.004;
    this.lastAt.copy(camPos);
    this.lastWay.copy(camBack);
    this.wait = still ? 6 : span && (span.z - span.x) * (span.w - span.y) < 0.5 ? 3 : 2;
    PLANAR_UNIFORMS.uPlanarMap.value = this.target.texture;
    PLANAR_UNIFORMS.uPlanarOn.value = 1;
  }

  /** Narrows the mirrored picture to where there is water, and fits its size to that */
  private crop(span: THREE.Vector4) {
    // The mirrored picture has left and right changed over,
    // and stands on its head: what is higher up in the world is further down. It may reach beyond the picture itself.
    const x0 = -span.z / WIDER - BESIDE, x1 = -span.x / WIDER + BESIDE;
    const y0 = span.y / WIDER - ABOVE, y1 = span.w / WIDER + BELOW;
    if (x1 - x0 < 0.02 || y1 - y0 < 0.02) return;
    const e = this.mirrorCam.projectionMatrix.elements;
    // Third column first: it moves the picture, by shares of what is left
    const [sx, sy] = [2 / (x1 - x0), 2 / (y1 - y0)];
    e[0] *= sx;
    e[8] = (e[8] + (x0 + x1) / 2) * sx;
    e[5] *= sy;
    e[9] = (e[9] + (y0 + y1) / 2) * sy;
    this.mirrorCam.projectionMatrixInverse.copy(this.mirrorCam.projectionMatrix).invert();
    // Up and down it is smeared by the waves anyway
    const w = dotsFor(1 / sx, this.size * 1.75, this.size * 1.25), t = dotsFor(1 / sy, this.size, this.size * 0.625);
    const { width, height } = this.target;
    this.spare = w < width || t < height ? this.spare + 1 : 0;
    if (w > width || t > height || this.spare > PATIENCE || !this.hasRendered) {
      this.spare = 0;
      if (w !== width || t !== height) this.target.setSize(w, t);
    }
  }

  /** Cleanly resizes the reflection target when graphics quality changes. */
  resize(size: number): void {
    const clampedSize = (this.size = Math.max(64, Math.round(size)));
    if (this.target.width === clampedSize && this.target.height === clampedSize) return;
    this.target.setSize(clampedSize, clampedSize);
    this.hasRendered = false;
    this.wait = 0;
    PLANAR_UNIFORMS.uPlanarOn.value = 0;
  }

  dispose(): void {
    PLANAR_UNIFORMS.uPlanarMap.value = null;
    PLANAR_UNIFORMS.uPlanarOn.value = 0;
    this.hasRendered = false;
    this.tilt.geometry.dispose();
    (this.tilt.material as THREE.Material).dispose();
    this.target.dispose();
  }
}
