import * as THREE from 'three';
import { CLIMATE } from './climate';
import type { Sparks } from './debris';

/** Bends in a bolt, and in each of its side branches */
const BENDS = 12;
const TWIGS = 3;
const TWIG = 4;
const PIECES = BENDS + TWIGS * TWIG + 2;
/** Pulled out longer than this an arc goes out, m */
const REACH = 3.2;
const about = (spread: number) => (Math.random() - 0.5) * spread;

interface Arc {
  /** Both ends, wherever they get to */
  a: THREE.Vector3;
  b: THREE.Vector3;
  size: number;
  /** s to go, and until it takes another way through the air */
  left: number;
  next: number;
  bright: number;
}

/**
 * Electric arcs between torn cables, broken lamps and the ground. Air that has let current through once does so again
 * close by, so a bolt dances about, dies and strikes anew, a few dozen times a second. All of them are one draw call,
 * and the brightest one lights up everything around it.
 */
export class Arcs {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly arcs: Arc[];
  private readonly from: THREE.InstancedBufferAttribute;
  private readonly to: THREE.InstancedBufferAttribute;
  private readonly path = new Float32Array((BENDS + 1) * 3);
  private readonly v = new THREE.Vector3();
  private readonly still = new THREE.Vector3();
  private on = false;

  /** @param most how many can burn at once */
  constructor(most: number, private readonly sparks: Sparks) {
    this.arcs = Array.from({ length: most }, () => ({ a: new THREE.Vector3(), b: new THREE.Vector3(), size: 0, left: 0, next: 0, bright: 0 }));
    const geometry = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 1).translate(0, 0.5, 0);
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.attributes.position);
    const attribute = (name: string) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(most * PIECES * 4), 4).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(name, a);
      return a;
    };
    this.from = attribute('aFrom');
    this.to = attribute('aTo');
    geometry.instanceCount = 0;
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: 'Arcs', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
// Where a piece begins and how wide it glows, m; where it ends and how bright it is
attribute vec4 aFrom, aTo;
varying vec2 vAcross;
varying float vBright, vThin;
void main() {
	vec4 a = viewMatrix * vec4( aFrom.xyz, 1.0 ), b = viewMatrix * vec4( aTo.xyz, 1.0 );
	vec2 way = b.xy - a.xy;
	float far = length( way );
	way = far > 1e-4 ? way / far : vec2( 0.0, 1.0 );
	// From afar it stays wide enough to be seen
	float wide = max( aFrom.w, - a.z * 0.004 );
	vec4 mv = mix( a, b, position.y );
	mv.xy += vec2( way.y, - way.x ) * position.x * wide + way * ( position.y * 2.0 - 1.0 ) * wide * ( far > 1e-4 ? 0.12 : 1.0 );
	// Off whatever it plays on
	mv.xyz *= 1.0 - min( 0.12 / max( - mv.z, 1.0 ), 0.1 );
	vAcross = vec2( position.x, far > 1e-4 ? 0.0 : position.y * 2.0 - 1.0 );
	vThin = far > 1e-4 ? 1.0 : 0.0;
	vBright = aTo.w;
	gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: /* glsl */ `
varying vec2 vAcross;
varying float vBright, vThin;
void main() {
	float r = length( vAcross );
	if ( r > 1.0 ) discard;
	float soft = ( 1.0 - r ) * ( 1.0 - r );
	float core = vThin * smoothstep( 0.2, 0.06, r );
	gl_FragColor = vec4( ( vec3( 0.85, 0.93, 1.0 ) * core * 9.0 + vec3( 0.3, 0.48, 1.0 ) * soft * mix( 0.55, 1.1, vThin ) ) * vBright, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 7;
    this.mesh.visible = false;
  }

  /** Current jumps from `a` to `b`. Both may be moved on afterwards. @param size 0 to 1 */
  strike(a: THREE.Vector3, b: THREE.Vector3, size: number) {
    let arc = this.arcs[0];
    for (const o of this.arcs) if (o.left < arc.left) arc = o;
    arc.a = a;
    arc.b = b;
    arc.size = size;
    arc.left = 0.16 + (0.3 + 0.3 * Math.random()) * size;
    arc.next = 0;
    this.on = true;
  }

  clear() {
    for (const o of this.arcs) o.left = 0;
    this.on = false;
    this.mesh.visible = false;
    CLIMATE.uArc.value.w = 0;
  }

  update(dt: number) {
    if (!this.on) return;
    const flash = CLIMATE.uArc.value;
    flash.w = 0;
    let n = 0;
    let any = false;
    for (const o of this.arcs) {
      if (o.left <= 0) continue;
      o.left -= dt;
      const far = o.a.distanceTo(o.b);
      if (o.left <= 0 || !(far < REACH)) { o.left = 0; continue; }
      any = true;
      o.next -= dt;
      if (o.next <= 0) {
        o.next = 0.018 + 0.035 * Math.random();
        // Every so often it is out for a moment
        o.bright = Math.random() < 0.16 ? 0 : (0.45 + 0.55 * Math.random()) * (0.5 + 0.5 * o.size);
      }
      if (o.bright <= 0) continue;
      n = this.trace(o, n, far);
      for (let k = dt * 90 * o.size; k > Math.random(); k--) this.sparks.emit(Math.random() < 0.5 ? o.a : o.b, this.still, 4.5);
      const w = 26 * o.bright;
      if (w > flash.w) flash.set((o.a.x + o.b.x) / 2, (o.a.y + o.b.y) / 2 + 0.12, (o.a.z + o.b.z) / 2, w);
    }
    this.on = any;
    this.mesh.geometry.instanceCount = n;
    this.mesh.visible = n > 0;
    if (!n) return;
    for (const a of [this.from, this.to]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * 4);
      a.needsUpdate = true;
    }
  }

  private piece(n: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, wide: number, bright: number) {
    this.from.setXYZW(n, x0, y0, z0, wide);
    this.to.setXYZW(n, x1, y1, z1, bright);
    return n + 1;
  }

  /** One way through the air: halved again and again, each half pushed aside by as much as it is long */
  private trace(o: Arc, n: number, far: number) {
    const { path: p } = this;
    const last = BENDS * 3;
    // Hot air rises, and the arc with it
    const bow = Math.min(0.5, far * 0.3);
    const rough = Math.max(0.05, far * 0.16);
    o.a.toArray(p, 0);
    o.b.toArray(p, last);
    for (let i = 1; i < BENDS; i++) {
      const t = i / BENDS;
      const k = i * 3;
      const loose = rough * Math.sin(Math.PI * t);
      p[k] = o.a.x + (o.b.x - o.a.x) * t + about(loose * 1.5);
      p[k + 1] = o.a.y + (o.b.y - o.a.y) * t + bow * 4 * t * (1 - t) * 0.5 + about(loose * 1.5);
      p[k + 2] = o.a.z + (o.b.z - o.a.z) * t + about(loose * 1.5);
    }
    const wide = 0.05 + 0.05 * o.size;
    for (let k = 0; k < last; k += 3) n = this.piece(n, p[k], p[k + 1], p[k + 2], p[k + 3], p[k + 4], p[k + 5], wide, o.bright);
    for (let t = 0; t < TWIGS; t++) {
      if (Math.random() < 0.4) continue;
      const k = (1 + Math.floor(Math.random() * (BENDS - 1))) * 3;
      let [x, y, z] = [p[k], p[k + 1], p[k + 2]];
      const way = this.v.set(about(1), about(1), about(1)).normalize().multiplyScalar(0.05 + rough * 0.5);
      for (let s = 0; s < TWIG; s++) {
        const [x1, y1, z1] = [x + way.x + about(rough * 0.5), y + way.y + about(rough * 0.5), z + way.z + about(rough * 0.5)];
        n = this.piece(n, x, y, z, x1, y1, z1, wide * 0.55, o.bright * 0.5 * (1 - s / TWIG));
        [x, y, z] = [x1, y1, z1];
      }
    }
    // A glow at both ends
    for (const e of [o.a, o.b]) n = this.piece(n, e.x, e.y, e.z, e.x, e.y, e.z, 0.3 + 0.5 * o.size, o.bright);
    return n;
  }
}
