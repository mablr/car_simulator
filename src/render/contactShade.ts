import * as THREE from 'three';
import { chainOnBeforeCompile } from './shaders';

const _u = new THREE.Vector3(), _w = new THREE.Vector3(), _n = new THREE.Vector3(), _m = new THREE.Matrix4(), _none = new THREE.Matrix4().makeScale(0, 0, 0);

/** When the spots are drawn; whatever casts them comes after */
export const UNDER = 1;

/** Soft dark spots right under small things, which shadow maps are too coarse for: without them everything seems to hover. One draw call. */
export class ContactShade {
  readonly mesh: THREE.InstancedMesh;

  constructor(private readonly max: number) {
    const geometry = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    const material = chainOnBeforeCompile(new THREE.MeshBasicMaterial({
      // Drawn right after the ground and before the pieces, so that it lies under even the thinnest of them
      blending: THREE.MultiplyBlending, premultipliedAlpha: true, depthWrite: false, fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    }), 'contact-shade', (shader) => {
      shader.vertexShader = `varying vec3 vSpot;\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\n	vSpot = vec3( position.xz, length( instanceMatrix[ 1 ].xyz ) );');
      shader.fragmentShader = `varying vec3 vSpot;\n${shader.fragmentShader}`.replace('#include <color_fragment>', /* glsl */ `
	float spotOut = min( dot( vSpot.xy, vSpot.xy ), 1.0 );
	diffuseColor = vec4( vec3( 1.0 - vSpot.z * pow( 1.0 - spotOut, 1.5 ) ), 1.0 );`);
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = UNDER;
    this.clear();
  }

  clear() {
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.instanceMatrix.clearUpdateRanges();
  }

  private write(slot: number, m: THREE.Matrix4) {
    const { mesh } = this;
    if (slot >= this.max || (m === _none && slot >= mesh.count)) return;
    for (; mesh.count < slot; mesh.count++) mesh.setMatrixAt(mesh.count, _none);
    mesh.count = Math.max(mesh.count, slot + 1);
    mesh.setMatrixAt(slot, m);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.visible = true;
  }

  hide(slot: number) { this.write(slot, _none); }

  /**
   * @param at the middle of the thing, and `floor` the ground under it. @param n the way the ground faces there
   * @param half its size along its own axes, m
   */
  put(slot: number, at: THREE.Vector3, floor: number, n: THREE.Vector3, turn: THREE.Quaternion, half: THREE.Vector3, reach: number) {
    const gap = Math.max(0, at.y - floor - reach * 0.6);
    const dark = 0.62 * Math.max(0, 1 - gap / (0.03 + 1.6 * reach)) ** 2;
    if (dark < 0.02) return this.hide(slot);
    // The outline of its box on the ground, as an ellipse
    _u.set(half.x, 0, 0).applyQuaternion(turn);
    _w.set(0, 0, half.z).applyQuaternion(turn);
    // What lies flat darkens next to nothing around it, what stands up more
    const tall = Math.abs(_u.dot(n)) + Math.abs(_w.dot(n)) + Math.abs(_n.set(0, half.y, 0).applyQuaternion(turn).dot(n));
    _u.addScaledVector(n, -_u.dot(n));
    _w.addScaledVector(n, -_w.dot(n));
    if (_w.lengthSq() > _u.lengthSq()) _u.copy(_w);
    const long = Math.max(_u.length(), 1e-4), wide = Math.min(long, Math.max(Math.min(half.x, half.z), half.y) + 0.004);
    _u.divideScalar(long);
    _w.crossVectors(_u, n);
    // Higher up it gets wider and fainter
    const more = 0.004 + 1.1 * tall + gap;
    _m.makeBasis(_u.multiplyScalar(long + more), _n.copy(n).multiplyScalar(dark), _w.multiplyScalar(wide + more));
    _m.setPosition(at.x, floor + 0.003, at.z);
    this.write(slot, _m);
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
