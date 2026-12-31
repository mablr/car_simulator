import * as THREE from 'three';
import { smoothstep } from '../physics/util';
import { WATER_LIGHT, waterUniforms } from './spray';

/** Strips across the sheet, from its foot to its rim */
const ROWS = 12;
const FLOATS = 20;
/** A wing runs out over this much of its way where the water begins and where it ends, m; and into how many steps that is divided */
const HEAD = 1.8;
const TAIL = 3;
const WHOLE = 63;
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
 * the further it is drawn out: glassy where it is still whole, white where it is torn, then threads, lumps and falling drops. How much of the
 * light it takes follows from the water in it, kg for every metre of the way, over the area that has spread to by then.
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
  /** Whether the last column is also the first of a new piece of it, where it begins with nothing */
  private readonly begins: Uint8Array;
  /** m since then: it does not begin like a wall */
  private readonly run: Float64Array;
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
    this.begins = new Uint8Array(wings);
    this.run = new Float64Array(wings);
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: 'Sheets', transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      uniforms: { uNow: { value: 0 }, ...waterUniforms() },
      vertexShader: /* glsl */ `
// Where and when it left the tyre; speed at the foot, and how fast the air slows it, 1/s; speed at the rim, and s it lasts; when four places of it meet the car;
// its number, m along the wing, water in every metre of that, kg, and how far it is from either end of the wing, with half of how brown it is after the point
attribute vec4 aFrom, aFoot, aRim, aHits, aLook, bFrom, bFoot, bRim, bHits, bLook;
uniform float uNow;
${WATER_LIGHT}
varying vec4 vAt, vHow;
varying vec3 vLight, vSeen;
varying vec2 vOld;
vec3 flown( vec4 from, vec4 foot, vec4 rim, float along, float s, out float age ) {
	age = max( uNow - from.w, 0.0 );
	// It billows: neighbouring parts of it do not leave equally fast
	float gust = sin( along * 2.3 + s * 3.0 ) * 0.5 + sin( along * 5.9 - s * 5.0 ) * 0.32 + sin( along * 13.1 + s * 9.0 ) * 0.18;
	vec3 go = mix( foot.xyz, rim.xyz, s ) * ( 1.0 + 0.5 * s * ( 1.0 - s ) ) * ( 1.0 + 0.13 * s * gust ), sinks = vec3( 0.0, - 9.81 / foot.w, 0.0 );
	return from.xyz + sinks * age + ( go - sinks ) * ( 1.0 - exp( - foot.w * age ) ) / foot.w;
}
void main() {
	gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
	// Only what left one after the other hangs together
	if ( bLook.x != aLook.x + 1.0 || aLook.x < 0.0 || uNow - aFrom.w > aRim.w ) return;
	float s = position.y, x = position.x, ageA, ageB;
	vec3 a = flown( aFrom, aFoot, aRim, aLook.y, s, ageA ), b = flown( bFrom, bFoot, bRim, bLook.y, s, ageB );
	vec3 p = mix( a, b, x );
	float age = mix( ageA, ageB, x );
	vec4 hits = mix( aHits, bHits, x );
	float k = s * ${(FEELERS - 1).toFixed(1)};
	float hit = k < 1.0 ? mix( hits.x, hits.y, k ) : k < 2.0 ? mix( hits.y, hits.z, k - 1.0 ) : mix( hits.z, hits.w, k - 2.0 );
	// How far it is drawn out by now, across from foot to rim and along: the same water over more and more of an area
	float come = ( 1.0 - exp( - aFoot.w * age ) ) / aFoot.w, fan = length( aRim.xyz - aFoot.xyz ) * come * 1.15 + 0.10;
	float wider = max( distance( a, b ) / max( distance( aFrom.xyz, bFrom.xyz ), 0.02 ), 0.7 );
	float much = mix( aLook.z, bLook.z, x ) / ( fan * wider );
	float ground = mix( aFrom.y, bFrom.y, x ) - 0.05;
	float far = distance( p, cameraPosition );
	// Along the wing, and from foot to rim as far as that gets, both m and in the water itself: holes open in it and fly with it
	vAt = vec4( mix( aLook.y, bLook.y, x ), s * ( 0.4 + 0.5 * length( aRim.xyz - aFoot.xyz ) ), s, age / mix( aRim.w, bRim.w, x ) );
	vHow = vec4( much, ( p.y - ground ) * 2.6 + smoothstep( 0.16, 0.0, age ), 1.0 - smoothstep( hit - 0.025, hit, age ), smoothstep( 0.5, 2.0, far ) );
	// The faster it goes through the air the sooner that tears it
	vOld = vec2( age * clamp( length( aFoot.xyz ) * 0.12, 0.4, 3.0 ), mix( floor( aLook.w ), floor( bLook.w ), x ) * ${(1 / WHOLE).toFixed(6)} );
	vLight = waterLight( p, fract( aLook.w ) * 2.0 );
	vSeen = p;
	gl_Position = projectionMatrix * viewMatrix * vec4( p, 1.0 );
}`,
      fragmentShader: /* glsl */ `
uniform sampler2D uWater;
varying vec4 vAt, vHow;
varying vec3 vLight, vSeen;
varying vec2 vOld;
void main() {
	float through = vAt.w;
	if ( vHow.z <= 0.0 || vHow.y <= 0.0 || through >= 1.0 ) discard;
	// Lumps, the net of threads between them, and the drops that both turn into, a little longer the way they fly
	vec2 at = vAt.xy * vec2( 1.0, 0.62 );
	vec3 lumps = texture2D( uWater, at * 0.17 ).rgb, coarse = texture2D( uWater, at * 0.41 + 0.21 ).rgb, fine = texture2D( uWater, at * 1.15 + 0.37 ).rgb;
	float billow = lumps.b * 0.6 + coarse.b * 0.4, grit = texture2D( uWater, at * 3.1 ).r * 0.55 + fine.r * 0.45;
	// s until it is torn: soon, and the thinner the sooner
	float torn = smoothstep( 0.02, 0.10 + 0.04 * min( vHow.x, 4.0 ), vOld.x * ( 0.55 + 0.9 * vAt.z ) ), late = smoothstep( 0.2, 0.9, through );
	// The rim runs ahead in spikes and fingers, and comes apart into drops
	float finger = 0.6 * texture2D( uWater, vec2( vAt.x * 0.31 + 0.13, vAt.y * 0.06 + 0.5 ) ).b + 0.4 * coarse.b;
	float reach = mix( 1.2, 0.3 + 1.35 * finger, smoothstep( 0.0, 0.3, max( vOld.x, 0.8 * through ) ) ), rim = smoothstep( 0.0, 1.0, ( reach - vAt.z ) / mix( 0.12, 0.5, torn ) + 1.1 * ( grit - 0.5 ) * torn );
	// Where next to nothing is left of it those are patches; and it comes down here and there, not along a line
	rim *= smoothstep( 0.0, 0.35, vHow.x * 2.2 + 0.25 - 0.8 * billow ) * clamp( vHow.y - 0.8 * coarse.b, 0.0, 1.0 ) * vHow.z * vHow.w * smoothstep( 1.0, 0.6, through );
	// Both ends of it run out in tongues, shorter the higher up
	rim *= smoothstep( 0.0, 0.3, vOld.y * 1.75 - 0.5 * lumps.b - 0.35 * coarse.b - 0.55 * vAt.z );
	// Nor does its foot draw a line over the road
	rim *= mix( 1.0, smoothstep( 0.0, 0.2, vAt.z + 0.22 * ( grit * 0.5 + coarse.b * 0.5 ) - 0.06 ), torn );
	if ( rim < 0.008 ) discard;
	// It leaves the tyre in jets: strands that run all along the wall, side by side from its foot to its rim, and lose themselves as it falls apart
	float jets = texture2D( uWater, vec2( vAt.x * 0.09, vAt.y * 0.42 + 0.2 * lumps.b ), 0.5 ).b * 0.5 + texture2D( uWater, vec2( vAt.x * 0.21 + 0.4, vAt.y * 1.2 + 0.12 * coarse.b ), 0.5 ).b * 0.5;
	float strands = torn * ( 1.0 - 0.75 * late );
	// Holes open where it is thin and in the end everywhere, first in a net and then between drops. As the picture is spread evenly, so much of it is left; too far off to see, it is a veil
	float open = 0.8 * torn * max( max( 0.85 * late, vAt.z * vAt.z * vAt.z ) * exp( - 0.22 * vHow.x ), exp( - 1.3 * vHow.x ) );
	float web = mix( mix( coarse.g * 0.4 + fine.g * 0.6, jets, 0.4 * ( 1.0 - late ) ), grit, 0.45 + 0.45 * late );
	vec2 dots = fwidth( at ) * ${(1.15 * 256).toFixed(1)};
	float veil = smoothstep( 1.5, 6.0, max( dots.x, dots.y ) );
	float grain = mix( smoothstep( open - 0.2, open + 0.2, web ) / ( 1.04 - open ), 1.0, max( veil, 0.3 ) );
	vec3 n = cross( dFdx( vSeen ), dFdy( vSeen ) ), view = normalize( vSeen - cameraPosition );
	n *= inversesqrt( max( dot( n, n ), 1e-20 ) );
	float edge = abs( dot( n, view ) ), mirror = 1.0 - edge;
	mirror *= mirror * mirror;
	// Seen along it there is more water in the way. Whole it is as clear as glass, torn into drops of a millimetre or two white
	float deep = vHow.x * mix( 0.35, 1.25, torn ) / max( edge, 0.3 );
	// However much there is, it hangs together in lumps and strands with less between them
	deep = 3.4 * deep / ( 3.4 + deep ) * mix( 1.0, ( 0.35 + 1.1 * billow * billow + 0.55 * billow ) * mix( 1.0, 0.5 + jets, strands ), torn );
	float a = ( 1.0 - exp( - deep * grain ) ) * mix( 0.30 + 0.6 * mirror, 0.95, torn ) * rim;
	// Nor is it smooth where it turns away from the eye
	a *= mix( 1.0, smoothstep( 0.0, 0.16, edge + 0.3 * ( web - 0.62 ) ), torn );
	if ( a < 0.008 ) discard;
	// Thick water lies in its own shade, below, where it is hollow and between its strands
	float hollow = ( lumps.b - texture2D( uWater, at * 0.17 + vec2( 0.0, 0.05 ), 1.0 ).b ) * 0.9;
	float shade = ( 0.78 + 0.22 * exp( - 0.5 * deep ) ) * ( 0.80 + 0.25 * vAt.z ) + clamp( hollow, - 0.2, 0.16 ) + ( 0.34 * ( jets - 0.5 ) * strands + 0.10 * ( coarse.g - 0.5 ) + 0.22 * ( grit - 0.5 ) * ( 1.0 - veil ) ) * torn;
	// Water that carries earth is brown where it is thick, and pale where little of it is left; single drops flash
	float white = dot( vLight, vec3( 0.3, 0.55, 0.15 ) ), flash1 = smoothstep( 0.90, 0.99, grit ) * torn * ( 1.0 - veil );
	vec3 light = mix( vLight, vec3( white * 1.12 ), 0.45 * exp( - 0.9 * deep * grain ) );
	gl_FragColor = vec4( light * ( mix( 0.8, 1.1, torn ) * shade + 0.35 * mirror * ( 1.0 - torn ) ) + white * 0.45 * flash1, a );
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
   * @param thick kg of water in every metre along it @param on whether it hangs together with the last one @param moved m since then
   * @param again whether it takes the place of the last one
   */
  add(wing: number, { from, foot, rim }: Throw, air: number, after: number, life: number, hits: ArrayLike<number>, thick: number, mud: number, on: boolean, moved: number, again = false) {
    const { data, columns, step } = this, first = wing * (columns + 1), k = this.place(wing, again) - first;
    if (again) this.along[wing] += moved - step[wing];
    else {
      this.serial[wing] += on ? 1 : 2;
      this.along[wing] = (this.along[wing] + (on ? moved : 0.7)) % 400;
    }
    if (!again) this.begins[wing] = on ? 0 : 1;
    this.run[wing] = this.begins[wing] ? 0 : this.run[wing] + moved - (again ? step[wing] : 0);
    step[wing] = on || again ? moved : 0;
    // Not one place along the wings of two wheels looks the same
    const o = (first + k) * FLOATS;
    from.toArray(data as unknown as number[], o); data[o + 3] = this.now + after;
    foot.toArray(data as unknown as number[], o + 4); data[o + 7] = air;
    rim.toArray(data as unknown as number[], o + 8); data[o + 11] = life;
    for (let i = 0; i < FEELERS; i++) data[o + 12 + i] = hits[i];
    data[o + 16] = (this.serial[wing] % 65536) + wing * 65536; data[o + 17] = this.along[wing] + wing * 3.7; data[o + 18] = this.begins[wing] ? 0 : thick * smoothstep(-0.1, 1.3, this.run[wing]);
    // How much of the wing stands here, and after the point how brown it is
    data[o + 19] = Math.floor(WHOLE * Math.min(1, this.run[wing] / HEAD)) + 0.499 * Math.min(1, Math.max(0, mud));
    this.next[wing] = (k + 1) % columns;
    this.send(o, first, k);
    this.until = Math.max(this.until, this.now + after + life);
    this.mesh.geometry.instanceCount = this.wings * (columns + 1);
  }

  /** No more water comes: it runs out towards its last column, over a metre or so */
  shut(wing: number) {
    if (this.serial[wing] === 0) return;
    const { data, columns } = this, first = wing * (columns + 1), last = this.place(wing, true) - first, end = (first + last) * FLOATS, serial = data[end + 16], along = data[end + 17];
    // Not all of a short one
    const tail = Math.max(0.01, Math.min(TAIL, 0.6 * this.run[wing]));
    for (let n = 0; n < Math.min(columns, 48); n++) {
      const k = (last + columns - n) % columns, o = (first + k) * FLOATS, far = along - data[o + 17];
      if (data[o + 16] !== serial - n || far < 0 || far > tail) break;
      data[o + 18] *= smoothstep(0, tail, far);
      const own = data[o + 19];
      data[o + 19] = Math.floor((Math.floor(own) * far) / tail) + (own % 1);
      this.send(o, first, k);
    }
  }

  /** The number the next column of a wing will have, or the last one has, for `meets` */
  place(wing: number, last = false) { return wing * (this.columns + 1) + (last ? (this.next[wing] + this.columns - 1) % this.columns : this.next[wing]); }

  /** Whether nothing is seen any more of the column that the next one takes the place of */
  spare(wing: number) {
    const o = this.place(wing) * FLOATS, { data } = this;
    return data[o + 16] < 0 || this.now - data[o + 3] > 0.93 * data[o + 11];
  }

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
    this.begins.fill(0);
    this.run.fill(0);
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
