import * as THREE from 'three';
import { WATER_LIGHT, waterUniforms } from './spray';

/** Strips across the sheet, from its foot to its rim */
const ROWS = 9;
const FLOATS = 20;
/** Places along the rim, from the foot up, for which it is known when they meet the car */
export const FEELERS = 4;

/** How a wing of water leaves the tyre at the moment of a column: how it goes in between follows from these */
export interface Throw {
  /** The edge of the tyre it comes from, m */
  from: THREE.Vector3;
  /** Speed there of what goes out lowest, and of what is thrown up steepest, m/s */
  foot: THREE.Vector3;
  rim: THREE.Vector3;
}

/** Speed of the water at a share `s` of the way from foot to rim: it fans out evenly, fastest in between */
export const fanned = (foot: THREE.Vector3, rim: THREE.Vector3, s: number, out: THREE.Vector3) => out.lerpVectors(foot, rim, s).multiplyScalar(1 + 0.5 * s * (1 - s));

/**
 * The wings of water a tyre presses out of a puddle. Each is one connected skin: every few centimetres on the way of the wheel a
 * column of it is written down, and its points fly on by themselves. The picture spans it between neighbouring columns, thinner
 * the further it is drawn out, until holes open in it, and it goes over into threads and is gone; drops take its place (`Shower`).
 */
export class Sheets {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly data: Float32Array;
  private readonly next: Int32Array;
  /** Number of the last column of each, and way along it so far, m */
  private readonly serial: Float64Array;
  private readonly along: Float64Array;
  /** m between the last two columns of each */
  private readonly step: Float64Array;
  private until = 0;
  now = 0;

  /** @param wings how many at once: two for each wheel @param columns that each of them remembers */
  constructor(readonly wings: number, readonly columns: number) {
    const geometry = new THREE.InstancedBufferGeometry(), at: number[] = [], index: number[] = [];
    for (let r = 0; r <= ROWS; r++) {
      at.push(0, r / ROWS, 0, 1, r / ROWS, 0);
      if (r) { const k = r * 2; index.push(k - 2, k - 1, k + 1, k - 2, k + 1, k); }
    }
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
    geometry.setIndex(index);
    // One more column for each wing, that says again what the first one does, and one after the last
    const all = wings * (columns + 1);
    this.data = new Float32Array((all + 1) * FLOATS).fill(-1);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, FLOATS).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedInterleavedBuffer;
    ['From', 'Foot', 'Rim', 'Hits', 'Look'].forEach((name, i) => {
      geometry.setAttribute(`a${name}`, new THREE.InterleavedBufferAttribute(this.buffer, 4, i * 4));
      // Its neighbour is the next one in the same buffer
      geometry.setAttribute(`b${name}`, new THREE.InterleavedBufferAttribute(this.buffer, 4, FLOATS + i * 4));
    });
    geometry.instanceCount = 0;
    this.next = new Int32Array(wings);
    this.serial = new Float64Array(wings);
    this.along = new Float64Array(wings);
    this.step = new Float64Array(wings);
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: 'Sheets', transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      uniforms: { uNow: { value: 0 }, ...waterUniforms() },
      vertexShader: /* glsl */ `
// Where and when it left the tyre; speed at the foot, and how fast the air slows it, 1/s; speed at the rim, and s it lasts; when four places of it meet the car;
// its number, m along the wing, how thick it is there, mm, and how brown
attribute vec4 aFrom, aFoot, aRim, aHits, aLook, bFrom, bFoot, bRim, bHits, bLook;
uniform float uNow;
${WATER_LIGHT}
varying vec4 vAt, vHow;
varying vec3 vLight, vSeen;
vec3 flown( vec4 from, vec4 foot, vec4 rim, float s, out float age ) {
	age = max( uNow - from.w, 0.0 );
	vec3 go = mix( foot.xyz, rim.xyz, s ) * ( 1.0 + 0.5 * s * ( 1.0 - s ) ), sinks = vec3( 0.0, - 9.81 / foot.w, 0.0 );
	return from.xyz + sinks * age + ( go - sinks ) * ( 1.0 - exp( - foot.w * age ) ) / foot.w;
}
void main() {
	gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
	// Only what left one after the other hangs together
	if ( bLook.x != aLook.x + 1.0 || aLook.x < 0.0 || uNow - aFrom.w > aRim.w ) return;
	float s = position.y, x = position.x, ageA, ageB;
	vec3 a = flown( aFrom, aFoot, aRim, s, ageA ), b = flown( bFrom, bFoot, bRim, s, ageB );
	vec3 p = mix( a, b, x );
	float age = mix( ageA, ageB, x );
	vec4 hits = mix( aHits, bHits, x );
	float k = s * ${(FEELERS - 1).toFixed(1)};
	float hit = k < 1.0 ? mix( hits.x, hits.y, k ) : k < 2.0 ? mix( hits.y, hits.z, k - 1.0 ) : mix( hits.z, hits.w, k - 2.0 );
	// How far it is drawn out by now: across from foot to rim, and along, each of which makes it thinner
	float fan = length( aRim.xyz - aFoot.xyz ) * ( 1.0 - exp( - aFoot.w * age ) ) / aFoot.w;
	float thick = mix( aLook.z, bLook.z, x ) * 0.12 / ( 0.12 + fan );
	float ground = mix( aFrom.y, bFrom.y, x ) - 0.03;
	float far = distance( p, cameraPosition );
	// Along the wing, and from foot to rim, both in the water itself: holes open in it and fly with it
	vAt = vec4( mix( aLook.y, bLook.y, x ), s * ( 0.5 + 0.35 * length( aRim.xyz - aFoot.xyz ) * 0.3 ), s, age / mix( aRim.w, bRim.w, x ) );
	vHow = vec4( thick, ( p.y - ground ) * 14.0 + smoothstep( 0.05, 0.0, age ), 1.0 - smoothstep( hit - 0.025, hit, age ), smoothstep( 0.4, 1.6, far ) );
	vLight = waterLight( p, aLook.w );
	vSeen = p;
	gl_Position = projectionMatrix * viewMatrix * vec4( p, 1.0 );
}`,
      fragmentShader: /* glsl */ `
uniform sampler2D uWater;
varying vec4 vAt, vHow;
varying vec3 vLight, vSeen;
void main() {
	float through = vAt.w;
	if ( vHow.z <= 0.0 || vHow.y <= 0.0 || through >= 1.0 ) discard;
	// Threads run the way it flies, from the foot to the rim
	vec3 coarse = texture2D( uWater, vec2( vAt.x * 0.42, vAt.y * 0.16 ) ).rgb, fine = texture2D( uWater, vec2( vAt.x * 1.35, vAt.y * 0.55 ) + 0.37 ).rgb;
	float web = coarse.g * 0.6 + fine.g * 0.4;
	// The rim runs ahead in fingers, thicker than what lies behind it
	float rim = 1.0 - smoothstep( 0.72 + 0.26 * coarse.b, 0.8 + 0.26 * coarse.b, vAt.z );
	// Holes: none while it is thick, then everywhere, first near the rim
	float open = clamp( ( through * 1.7 + 0.35 * vAt.z - 0.22 ) * ( 0.7 + 0.5 / ( 0.5 + vHow.x ) ), 0.0, 1.06 );
	float edge = 0.10 + 0.10 * open;
	float holds = smoothstep( open - edge, open + edge, web + 0.02 );
	// A smooth skin lets nearly all light through; what is torn and full of air is white
	float froth = clamp( 0.16 + 0.75 * through + 0.5 * vAt.z * coarse.b + 0.55 * smoothstep( open + 0.3, open, web ), 0.0, 1.0 );
	vec3 n = cross( dFdx( vSeen ), dFdy( vSeen ) );
	n *= inversesqrt( max( dot( n, n ), 1e-20 ) );
	float edgeOn = 1.0 - abs( dot( n, normalize( vSeen - cameraPosition ) ) ), mirror = edgeOn * edgeOn * edgeOn;
	// Drawn out thin there is less and less of it to see
	float a = holds * rim * min( 1.0, 0.3 + vHow.x * 0.9 ) * clamp( 0.2 + 0.72 * froth + 0.6 * mirror, 0.0, 0.94 );
	a *= clamp( vHow.y, 0.0, 1.0 ) * vHow.z * vHow.w * smoothstep( 1.0, 0.7, through ) * smoothstep( - 0.02, 0.05 + 0.5 * through, vAt.z + 0.1 * through );
	// Once it tears it is a cloud of drops, which has no outline: where it curls over and is seen along its skin it must not end in a line
	a *= mix( 1.0, smoothstep( 0.05, 0.6, 1.0 - edgeOn ), smoothstep( 0.0, 0.22, through ) ) * ( 1.0 - 0.3 * smoothstep( 0.1, 0.5, through ) );
	if ( a < 0.01 ) discard;
	gl_FragColor = vec4( vLight * ( 0.7 + 0.35 * web + 0.25 * mirror ), a );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
  }

  /**
   * The next column of a wing, or the last one once more: that goes along with the tyre until the next is due, or the wing would come off it.
   * @param after s from now until it leaves; less than 0 since the last picture @param life s it lasts
   * @param hits when it meets the car, s after it has left, for `FEELERS` places from the foot to the rim
   * @param thick mm @param on whether it hangs together with the last one @param moved m since then
   * @param again whether it takes the place of the last one
   */
  add(wing: number, { from, foot, rim }: Throw, air: number, after: number, life: number, hits: ArrayLike<number>, thick: number, mud: number, on: boolean, moved: number, again = false) {
    const { data, columns, step } = this, first = wing * (columns + 1), k = this.place(wing, again) - first;
    if (again) this.along[wing] += moved - step[wing];
    else {
      this.serial[wing] += on ? 1 : 2;
      this.along[wing] = (this.along[wing] + (on ? moved : 0.7)) % 400;
    }
    step[wing] = on || again ? moved : 0;
    // Not one place along the wings of two wheels looks the same
    const o = (first + k) * FLOATS;
    from.toArray(data as unknown as number[], o); data[o + 3] = this.now + after;
    foot.toArray(data as unknown as number[], o + 4); data[o + 7] = air;
    rim.toArray(data as unknown as number[], o + 8); data[o + 11] = life;
    for (let i = 0; i < FEELERS; i++) data[o + 12 + i] = hits[i];
    data[o + 16] = (this.serial[wing] % 65536) + wing * 65536; data[o + 17] = this.along[wing] + wing * 3.7; data[o + 18] = thick; data[o + 19] = mud;
    this.next[wing] = (k + 1) % columns;
    this.send(o, first, k);
    this.until = Math.max(this.until, this.now + after + life);
    this.mesh.geometry.instanceCount = this.wings * (columns + 1);
  }

  /** The number the next column of a wing will have, or the last one has, for `meets` */
  place(wing: number, last = false) { return wing * (this.columns + 1) + (last ? (this.next[wing] + this.columns - 1) % this.columns : this.next[wing]); }

  /** That column meets the car at another moment, s after it has left */
  meets(column: number, place: number, t: number) {
    const o = column * FLOATS, k = column % (this.columns + 1);
    this.data[o + 12 + place] = t;
    this.send(o, column - k, k);
  }

  /** Everything written down about a column, for tests */
  read(column: number) { return this.data.subarray(column * FLOATS, (column + 1) * FLOATS); }

  private send(o: number, first: number, k: number) {
    const { buffer, data } = this;
    if (buffer.updateRanges.length > 60) { buffer.clearUpdateRanges(); buffer.addUpdateRange(0, data.length); }
    buffer.addUpdateRange(o, FLOATS);
    if (k === 0) {
      const again = (first + this.columns) * FLOATS;
      data.copyWithin(again, o, o + FLOATS);
      buffer.addUpdateRange(again, FLOATS);
    }
    buffer.needsUpdate = true;
  }

  /** @returns whether the clock has started again: see `Spray` */
  update(dt: number) {
    this.now += dt;
    this.mesh.visible = this.now < this.until;
    const again = !this.mesh.visible && this.now > 60;
    if (again) this.clear();
    this.mesh.material.uniforms.uNow.value = this.now;
    return again;
  }

  clear() {
    this.now = this.until = 0;
    this.data.fill(-1);
    this.next.fill(0);
    this.serial.fill(0);
    this.along.fill(0);
    this.step.fill(0);
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, this.data.length);
    this.buffer.needsUpdate = true;
    this.mesh.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
