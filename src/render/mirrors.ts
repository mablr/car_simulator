import * as THREE from 'three';
import { CABIN, THROUGH } from './cabin';
import { CLIMATE } from './climate';
import { asSheet } from './grade';
import { CAR_LAYER } from './nearShadow';
import { PLANAR_UNIFORMS } from './planarReflection';
import { isHeavyShadowFrame, markMirrorFrame } from './quality';

/** Frames from one picture to the next. A mirror this small does not show the difference. */
const EVERY = 3;
/** Beyond this nothing is drawn in a mirror, m */
const FAR = 320;
/** What is mirrored is taken to be about this far off, m: as wrong for a wall beside the car as a mirror ever gets */
const AWAY = 30;
/** The mirrors on the doors are cut from a ball this large, m */
const BALL = 1.3;
const WIDTH = 512, HEIGHT = 144;

/** A piece of mirror as the page knows it, in the axes of the car: its middle and corners, and which way each of them faces */
interface Glass { spots: THREE.Vector3[]; faces: THREE.Vector3[] }

/** Water is laid out anew for whoever looks at it, see water.ts */
export interface Sea { readonly mesh: THREE.Object3D; view(camera: THREE.PerspectiveCamera): void }

/** Shared by all mirrors: one picture of what lies behind the car */
const SEEN = {
  uBehind: { value: null as THREE.Texture | null },
  uBehindSight: { value: new THREE.Matrix4() },
  /** Without a picture: a road, a dark row of whatever stands along it, and the sky */
  uBehindOn: { value: 0 },
};

const material = () => new THREE.ShaderMaterial({
  name: 'Mirror', side: THREE.FrontSide,
  uniforms: { ...SEEN, uCabin: CABIN.uCabin, uCabinPanes: CABIN.uCabinPanes, uCabinWarm: CABIN.uCabinWarm, uSkyHorizon: CLIMATE.uSkyHorizon, uSkyZenith: CLIMATE.uSkyZenith, uCabinTouch: { value: null as THREE.Texture | null } },
  vertexShader: /* glsl */ `
attribute vec4 aOut;
varying vec3 vAt, vFace, vOwn;
varying float vInside;
void main() {
	vec4 at = modelMatrix * vec4( position, 1.0 );
	vAt = at.xyz;
	vOwn = position;
	vFace = ( vec4( normalMatrix * ( normal + aOut.xyz ), 0.0 ) * viewMatrix ).xyz;
	vInside = aOut.w;
	gl_Position = projectionMatrix * viewMatrix * at;
}`,
  fragmentShader: /* glsl */ `
varying vec3 vAt, vFace, vOwn;
varying float vInside;
uniform sampler2D uBehind, uCabinTouch;
uniform mat4 uBehindSight, uCabin;
uniform vec3 uCabinWarm, uSkyHorizon, uSkyZenith;
uniform float uBehindOn;
${THROUGH}
void main() {
	vec3 look = normalize( vAt - cameraPosition );
	vec3 way = reflect( look, normalize( vFace ) );
	// Houses and trees hide the sky down there: without them a mirror would outshine everything around it
	vec3 light = uSkyHorizon * mix( 0.2, 0.13, smoothstep( - 0.03, 0.01, way.y ) );
	light = mix( light, mix( uSkyHorizon, uSkyZenith, sqrt( max( way.y, 0.0 ) ) ) * 0.8, smoothstep( 0.05, 0.13, way.y + 0.012 * sin( way.x * 41.0 ) + 0.008 * sin( way.x * 97.0 ) ) );
	if ( uBehindOn > 0.5 ) {
		vec4 on = uBehindSight * vec4( vAt + way * ${AWAY.toFixed(1)}, 1.0 );
		light = textureLod( uBehind, clamp( on.xy / on.w * 0.5 + 0.5, 0.004, 0.996 ), 0.0 ).rgb;
	}
	if ( vInside > 0.5 ) {
		// The rear window bulges a little above the flat piece it is taken for
		float open = cabinThrough( ( uCabin * vec4( vAt, 1.0 ) ).xyz - vec3( 0.0, 0.055, 0.0 ), normalize( mat3( uCabin ) * way ), 0.004 );
		// The rear window is dusty and leans away: it takes some of it
		light = mix( uCabinWarm * 0.02 + uSkyHorizon * 0.012, light * 0.82, open );
	}
	vec4 marks = texture2D( uCabinTouch, vOwn.xy * 3.1 + 0.4 );
	light = mix( light * vec3( 0.83, 0.87, 0.86 ), uSkyHorizon * 0.35 + uCabinWarm * 0.03, 0.05 * smoothstep( 0.45, 0.9, marks.a ) + 0.03 * smoothstep( 0.5, 0.9, marks.b ) );
	gl_FragColor = vec4( light, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
});

/**
 * The mirrors of the car one sits in. What lies behind is drawn once for all of them, only as wide as they show it, a few
 * times less often than the road ahead; each dot of a mirror then looks up the way it throws the eye. Where that way ends
 * in the cabin it is dark. From outside they are as they were.
 */
export class Mirrors {
  private readonly target?: THREE.WebGLRenderTarget;
  private readonly own: THREE.ShaderMaterial;
  private readonly camera = new THREE.PerspectiveCamera(40, WIDTH / HEIGHT, 1, FAR);
  /** @see Mirrors.show */
  private readonly meshes: { mesh: THREE.Mesh; before: THREE.Material | THREE.Material[]; lent: boolean }[] = [];
  private readonly glasses: Glass[] = [];
  private readonly spot = new THREE.Vector3();
  private readonly way = new THREE.Vector3();
  private readonly eye = new THREE.Vector3();
  private readonly toCar = new THREE.Matrix4();
  private readonly place = new THREE.Matrix4();
  private readonly hidden: boolean[] = [];
  private wait = 0;
  private drawn = false;
  private on = false;

  /** @param cabin holds the mirrors. Those on the doors bulge, and are set for this driver. @param seat where the eyes are, in its axes */
  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly car: THREE.Object3D, cabin: THREE.Object3D, seat: readonly [number, number, number], roofed: boolean, touch: THREE.Texture, picture: boolean) {
    if (picture) this.target = asSheet(new THREE.WebGLRenderTarget(WIDTH, HEIGHT, { type: THREE.HalfFloatType, samples: 4, generateMipmaps: false, minFilter: THREE.LinearFilter }));
    this.own = material();
    this.own.uniforms.uCabinTouch.value = touch;
    this.camera.layers.enable(CAR_LAYER);
    this.early();
    car.updateMatrixWorld(true);
    const back = new THREE.Matrix4().copy(car.matrixWorld).invert(), at = new THREE.Matrix4(), turn = new THREE.Matrix3();
    this.eye.fromArray(seat).applyMatrix4(cabin.matrixWorld).applyMatrix4(back);
    cabin.traverse((o) => {
      const mesh = o as THREE.Mesh, { name, userData } = (mesh.material ?? {}) as Partial<THREE.Material>;
      if (name !== 'mirrorGlass') return;
      const aimed = !!userData!.aimed;
      this.meshes.push({ mesh, before: mesh.material, lent: aimed && roofed });
      at.multiplyMatrices(back, mesh.matrixWorld);
      turn.getNormalMatrix(at);
      this.bend(mesh, at, turn, aimed);
    });
  }

  /** Has the shader made with all the others behind the loading screen, and not on taking the seat */
  private early() {
    const m = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(9, 3)), this.own);
    m.visible = false;
    this.car.add(m);
  }

  /** Works out which way each corner of a mirror faces. One mesh may hold one on either side of the car. */
  private bend(mesh: THREE.Mesh, at: THREE.Matrix4, turn: THREE.Matrix3, aimed: boolean) {
    const { position, normal } = mesh.geometry.attributes;
    const out = new Float32Array(position.count * 4), p = new THREE.Vector3(), n = new THREE.Vector3(), undo = turn.clone().invert(), linear = new THREE.Matrix3().setFromMatrix4(at);
    const side = (i: number): number => (p.fromBufferAttribute(position, i).applyMatrix4(at).x < 0 ? 0 : 1);
    for (const s of aimed ? [0, 1] : [-1]) {
      const list = Array.from({ length: position.count }, (_, i) => i).filter((i) => s < 0 || side(i) === s);
      const box = new THREE.Box3();
      for (const i of list) box.expandByPoint(p.fromBufferAttribute(position, i));
      const mid = box.getCenter(new THREE.Vector3());
      const glass: Glass = { spots: [], faces: [] };
      // Turned in its housing until the driver sees what comes up behind, and a little of what is beside
      const look = this.way.copy(mid).applyMatrix4(at), left = Math.sign(look.x);
      look.sub(this.eye).normalize();
      const set = new THREE.Vector3(left * 0.2, -0.035, -1).normalize().sub(look).normalize();
      const far = Math.max(...list.map((i) => p.fromBufferAttribute(position, i).distanceTo(mid)));
      for (const i of list) {
        p.fromBufferAttribute(position, i).sub(mid);
        n.fromBufferAttribute(normal, i);
        if (aimed) {
          // As if on a ball: turned by as much as it is off the middle. Meshes may be stretched, and that is undone.
          p.addScaledVector(n, -p.dot(n)).applyMatrix3(linear).multiplyScalar(1 / BALL).add(set).applyMatrix3(undo).sub(n);
        } else p.set(0, 0, 0);
        out.set([p.x, p.y, p.z, aimed ? 0 : 1], i * 4);
        // Those at the rim say enough
        if (p.fromBufferAttribute(position, i).distanceTo(mid) < far * 0.7) continue;
        glass.spots.push(p.clone().applyMatrix4(at));
        glass.faces.push(n.add(new THREE.Vector3().fromArray(out, i * 4)).applyMatrix3(turn).normalize().clone());
      }
      this.glasses.push(glass);
    }
    mesh.geometry.setAttribute('aOut', new THREE.BufferAttribute(out, 4));
  }

  /** From outside they show the sky like anything that shines. Those lent to the doors go, and the glass of the body is back. */
  private show(on: boolean) {
    if (this.on === on) return;
    this.on = on;
    for (const { mesh, before, lent } of this.meshes) {
      mesh.material = on ? this.own : before;
      if (lent) mesh.visible = on;
    }
  }

  /**
   * Before the picture.
   * @param inside whether somebody sits in the car. @param rich on a device that has time for a second look at the world
   * @param without what is of no use in a mirror. @param water is drawn even if it is among that
   */
  update(scene: THREE.Scene, eye: THREE.PerspectiveCamera, inside: boolean, rich: boolean, without: readonly THREE.Object3D[] = [], water?: Sea) {
    this.show(inside);
    if (!inside || !rich || !this.target) { SEEN.uBehindOn.value = 0; this.drawn = false; this.wait = 0; return; }
    if (this.wait-- > 0) return;
    // Not on top of other heavy work, but not put off for ever either
    if (this.drawn && this.wait > -4 && isHeavyShadowFrame()) return;
    const { camera, car, renderer } = this;
    eye.updateMatrixWorld();
    car.updateWorldMatrix(true, false);
    this.toCar.copy(car.matrixWorld).invert();
    this.eye.setFromMatrixPosition(eye.matrixWorld).applyMatrix4(this.toCar);
    // How far apart the ways are that the mirrors in view throw the eye
    let [x0, x1, y0, y1, n] = [Infinity, -Infinity, Infinity, -Infinity, 0];
    const middle = camera.position.set(0, 0, 0);
    for (const { spots, faces } of this.glasses) {
      let seen = false;
      for (let i = 0; i < spots.length && !seen; i++) {
        this.spot.copy(spots[i]).applyMatrix4(car.matrixWorld).project(eye);
        seen = this.spot.z < 1 && Math.abs(this.spot.x) < 1.02 && Math.abs(this.spot.y) < 1.02;
      }
      if (!seen) continue;
      for (let i = 0; i < spots.length; i++) {
        const { x, y, z } = this.way.copy(spots[i]).sub(this.eye).normalize().reflect(faces[i]);
        middle.add(spots[i]);
        n++;
        // The other way: into the road or the sky, or not back at all
        const deep = Math.max(-z, 0.3);
        x0 = Math.min(x0, x / deep); x1 = Math.max(x1, x / deep);
        y0 = Math.min(y0, y / deep); y1 = Math.max(y1, y / deep);
      }
    }
    if (!n) return;
    this.wait = this.drawn ? EVERY - 1 : 0;
    middle.multiplyScalar(1 / n);
    const spare = 0.05, near = 0.8;
    x0 = Math.max(x0, -2.2); x1 = Math.min(x1, 2.2);
    y0 = Math.max(y0, -0.6); y1 = Math.min(y1, 0.6);
    // It looks backwards, as cameras do by themselves, so left stays left
    camera.matrixAutoUpdate = false;
    camera.matrix.copy(car.matrixWorld).multiply(this.place.makeTranslation(middle.x, middle.y, middle.z));
    camera.matrixWorldNeedsUpdate = true;
    camera.updateMatrixWorld(true);
    camera.position.setFromMatrixPosition(camera.matrixWorld);
    camera.projectionMatrix.makePerspective((x0 - spare) * near, (x1 + spare) * near, (y1 + spare) * near, (y0 - spare) * near, near, FAR, renderer.coordinateSystem);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

    const { shadowMap, toneMappingExposure } = renderer, { autoUpdate, needsUpdate } = shadowMap;
    const before = renderer.getRenderTarget(), shown = car.visible, auto = scene.matrixWorldAutoUpdate;
    for (let i = 0; i < without.length; i++) { this.hidden[i] = without[i].visible; without[i].visible = false; }
    const { uPlanarOn } = PLANAR_UNIFORMS, planar = uPlanarOn.value;
    SEEN.uBehind.value = null;
    SEEN.uBehindOn.value = 0;
    try {
      // What it mirrors was drawn for the road ahead
      uPlanarOn.value = 0;
      water?.view(camera);
      car.visible = false;
      shadowMap.autoUpdate = shadowMap.needsUpdate = false;
      renderer.toneMappingExposure = -1;
      renderer.setRenderTarget(this.target);
      renderer.clear();
      renderer.render(scene, camera);
    } finally {
      uPlanarOn.value = planar;
      water?.view(eye);
      car.visible = shown;
      for (let i = 0; i < without.length; i++) without[i].visible = this.hidden[i];
      shadowMap.autoUpdate = autoUpdate;
      shadowMap.needsUpdate = needsUpdate;
      renderer.toneMappingExposure = toneMappingExposure;
      scene.matrixWorldAutoUpdate = auto;
      renderer.setRenderTarget(before);
    }
    SEEN.uBehind.value = this.target.texture;
    SEEN.uBehindSight.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    SEEN.uBehindOn.value = 1;
    this.drawn = true;
    markMirrorFrame();
  }

  dispose() {
    this.show(false);
    SEEN.uBehind.value = null;
    SEEN.uBehindOn.value = 0;
    this.target?.dispose();
    this.own.dispose();
  }
}
