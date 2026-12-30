import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { clamp } from '../physics/util';
import { MUD, MUD_CELLS } from './mud';
import { chainOnBeforeCompile } from './shaders';

/** What a wheel leaves behind. A blot is a tyre spinning on the spot. */
const RUBBER = 0;
const METAL = 1;
const EARTH = 2;
const BLOT = 3;
export const GRAVEL = 4;

const LOOK = /* glsl */ `
	// Under ruts, or worn away: nothing to work out
	if ( vFresh * vMark.z < 0.004 ) discard;
	float across = vMark.x;
	float along = vMark.y;
	float strength = vMark.z;
	int kind = int( vMark.w + 0.5 );
	float rim = abs( across );
	// Smooth C1 sign across the centerline so analytical derivatives stay continuous at across == 0
	float sgn = across / sqrt( across * across + 0.0025 );
	float camDist = length( vViewPosition );
	float macroFade = 1.0 - smoothstep( 28.0, 56.0, camDist );
	float microFade = 1.0 - smoothstep( 10.0, 28.0, camDist );
	vec3 streakD = markNoiseD( vec2( across * 11.0, along * 0.9 ) );
	vec3 grainD = markNoiseD( vec2( across * 34.0, along * 70.0 ) );
	float streaks = streakD.x;
	float grain = grainD.x;
	float ink;
	float markRough = 0.91;
	float markMetal = 0.0;
	vec2 markSlope = vec2( 0.0 );
	if ( kind == ${METAL} ) {
		// Bare metal ploughs crisp narrow grooves with bright micro-bevels and metallic glint
		vec3 cutD = markNoiseD( vec2( across * 13.0, along * 0.5 ) );
		vec2 cutS = markStepD( 0.52, 0.72, cutD.x );
		float cuts = cutS.x * ( 0.55 + 0.45 * grain );
		ink = cuts * strength;
		diffuseColor.rgb = mix( vec3( 0.38, 0.37, 0.35 ), vec3( 0.66, 0.65, 0.63 ), cuts );
		markRough = mix( 0.29, 0.22, cuts );
		markMetal = 0.78;
		vec2 bevel = - cutS.y * cutD.yz * vec2( 13.0, 0.5 ) * 0.018;
		float scoreDu = cos( across * 42.0 + cutD.x * 6.0 ) * 0.30 * cuts * microFade;
		markSlope = ( bevel + vec2( scoreDu, 0.0 ) + grainD.yz * vec2( 0.14, 0.06 ) * microFade ) * ( 0.5 + 0.5 * strength );
	} else if ( kind == ${EARTH} ) {
		// Torn turf: carved soil trough with ragged displaced clods and bruised grass edges
		vec3 ragD = markNoiseD( vec2( across * 3.0, along * 9.0 ) );
		float ragRim = rim + 0.42 * ( ragD.x - 0.5 );
		float ragged = 1.0 - smoothstep( 0.55, 1.0, rim + 0.5 * ( ragD.x - 0.5 ) );
		ink = ragged * strength * ( 0.55 + 0.6 * grain );
		vec2 wall = markStepD( 0.24, 0.68, ragRim );
		float xb = ( ragRim - 0.76 ) / 0.17;
		float bermH = exp( - xb * xb );
		float dBerm = - 2.0 * xb / 0.17 * bermH;
		vec3 soil = mix( vec3( 0.045, 0.028, 0.015 ), vec3( 0.13, 0.088, 0.05 ), streaks );
		soil *= mix( 0.78, 1.05, wall.x );
		vec3 bruised = vec3( 0.085, 0.10, 0.036 );
		diffuseColor.rgb = mix( soil, bruised, bermH * 0.42 );
		markRough = 0.92 + 0.04 * grain;
		vec2 dRagRim = vec2( sgn + 0.38 * ragD.y * 3.0, 0.45 * ragD.z );
		float profileD = wall.y * 0.36 + dBerm * 0.075;
		vec3 clodD = markNoiseD( vec2( across * 11.0, along * 14.0 ) );
		vec2 clodSlope = clodD.yz * vec2( 0.26, 0.22 ) * microFade;
		vec2 gritSlope = grainD.yz * vec2( 0.12, 0.10 ) * microFade;
		float reliefAmt = smoothstep( 0.05, 0.45, strength );
		markSlope = ( dRagRim * profileD + clodSlope + gritSlope ) * reliefAmt;
	} else if ( kind == ${GRAVEL} ) {
		// Deep recessed rally rut with raised displaced gravel side-berms and transverse chevron lugs
		vec3 edgeD = markNoiseD( vec2( across * 4.0, along * 7.0 ) );
		float edgeRim = rim + 0.28 * ( edgeD.x - 0.5 );
		float edge = 1.0 - smoothstep( 0.62, 1.0, rim + 0.32 * ( edgeD.x - 0.5 ) );
		float tread = 0.8 + 0.2 * smoothstep( 0.04, 0.12, abs( rim - 0.44 ) );
		float shoulder = smoothstep( 0.58, 0.9, rim );
		vec2 wall = markStepD( 0.26, 0.62, edgeRim );
		float inRut = 1.0 - wall.x;
		float xb = ( edgeRim - 0.76 ) / 0.17;
		float bermH = exp( - xb * xb );
		float dBerm = - 2.0 * xb / 0.17 * bermH;
		float chevPhase = along * 32.0 + rim * 4.2;
		float chev = sin( chevPhase ) + 0.22 * sin( 3.0 * chevPhase );
		float dChev = cos( chevPhase ) + 0.66 * cos( 3.0 * chevPhase );
		vec3 pebD = markNoiseD( vec2( across * 16.0, along * 26.0 ) );
		ink = edge * strength * tread * ( 0.68 + 0.42 * grain );
		vec3 packed = mix( vec3( 0.095, 0.058, 0.025 ), vec3( 0.185, 0.12, 0.054 ), streaks * 0.6 + grain * 0.4 );
		packed *= mix( 0.76 + 0.09 * chev * microFade, 1.04, wall.x );
		vec3 bermCol = vec3( 0.31, 0.205, 0.098 ) * ( 0.9 + 0.2 * pebD.x );
		diffuseColor.rgb = mix( packed, bermCol, clamp( shoulder * 0.48 + bermH * 0.32, 0.0, 0.72 ) );
		markRough = mix( 0.89, 0.96, bermH * 0.55 + grain * 0.45 );
		vec2 dEdgeRim = vec2( sgn + 0.28 * edgeD.y * 4.0, 0.26 * edgeD.z );
		float profileD = wall.y * 0.34 + dBerm * 0.11;
		vec2 chevSlope = vec2( 0.30 * sgn, 0.28 ) * dChev * inRut * microFade;
		vec2 pebSlope = ( pebD.yz * vec2( 0.36, 0.32 ) * ( 0.65 + 0.75 * bermH ) + grainD.yz * vec2( 0.16, 0.14 ) ) * microFade;
		float reliefAmt = smoothstep( 0.03, 0.34, strength );
		markSlope = ( dEdgeRim * profileD + chevSlope + pebSlope ) * reliefAmt;
	} else {
		// Vulcanized rubber skids: raised twin shoulder beads, fine tread-rib grooves, ultra-matte rubber
		float g1 = abs( rim - 0.46 );
		vec2 grOuter = markStepD( 0.03, 0.09, g1 );
		vec2 grCenter = markStepD( 0.02, 0.07, rim );
		float grooves = grOuter.x * grCenter.x;
		float fill = smoothstep( 0.3, 0.75, strength ) * 0.8;
		float print = mix( grooves, 1.0, fill );
		float sides = 1.0 - smoothstep( 0.9, 1.0, rim + 0.12 * ( grain - 0.5 ) );
		ink = strength * print * sides * ( 0.8 + 0.3 * smoothstep( 0.5, 0.85, rim ) ) * ( 0.75 + 0.3 * streaks + 0.3 * grain );
		diffuseColor.rgb = vec3( 0.011, 0.011, 0.012 ) * ( 0.88 + 0.12 * grooves );
		markRough = 0.88 + 0.06 * grain;
		if ( kind == ${BLOT} ) {
			float br = length( vMark.xy );
			ink = strength * ( 0.6 + 0.5 * grain ) * ( 1.0 - smoothstep( 0.45, 1.0, br + 0.25 * ( streaks - 0.5 ) ) );
			float xb = br / 0.68;
			float moundD = - 2.0 * xb / 0.68 * exp( - xb * xb ) * 0.24;
			vec2 bDir = vMark.xy / max( br, 0.05 );
			markSlope = bDir * moundD + ( streakD.yz * vec2( 0.14, 0.06 ) + grainD.yz * vec2( 0.18, 0.18 ) ) * microFade;
		} else {
			float xs = ( rim - 0.74 ) / 0.16;
			float beadH = exp( - xs * xs );
			float dBeadDu = - 2.0 * xs / 0.16 * beadH * sgn * 0.085;
			float g1Sgn = ( rim - 0.46 ) / sqrt( g1 * g1 + 0.0004 );
			float dGrooveDu = ( grOuter.y * g1Sgn * grCenter.x + grCenter.y * grOuter.x ) * sgn * 0.022 * ( 1.0 - fill * 0.55 );
			float dFineRibDu = cos( across * 32.0 ) * 0.14 * ( 1.0 - fill * 0.5 ) * microFade;
			vec2 rubberMicro = ( streakD.yz * vec2( 0.18, 0.05 ) + grainD.yz * vec2( 0.14, 0.10 ) ) * microFade;
			float reliefAmt = smoothstep( 0.05, 0.55, strength ) * sides;
			markSlope = ( vec2( dBeadDu + dGrooveDu + dFineRibDu, 0.0 ) + rubberMicro ) * reliefAmt;
		}
	}
	diffuseColor.a = clamp( ink, 0.0, 0.93 ) * vFresh;
	markSlope = clamp( markSlope * macroFade * vFresh, vec2( - 1.55 ), vec2( 1.55 ) );
`;

const NORMAL_RELIEF = /* glsl */ `
	// Both sides of a quad face the sky; perturb along the orthonormal (across, along, normal) frame
	normal = normalize( vNormal );
	nonPerturbedNormal = normal;
	vec3 markTraw = vTrackSide - normal * dot( vTrackSide, normal );
	float markTlen = length( markTraw );
	vec3 markT = markTlen > 1e-4 ? markTraw / markTlen : normalize( cross( abs( normal.y ) < 0.99 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 ), normal ) );
	vec3 markB = cross( markT, normal );
	normal = normalize( normal - markT * markSlope.x - markB * markSlope.y );
`;

/** Half the length of the patch a tyre stands on, m */
const PATCH = 0.075;
const STEP = 0.12;
const FLOATS = 3 + 3 + 4 + 3;
/** Marks are drawn in runs of this many, about 30 m of a slide on four wheels: only those in view */
const RUN = 1000;

interface Run {
  mesh: THREE.Mesh;
  /** Around all marks in it, and around those laid since it was last begun: the rest are about to be replaced */
  all: THREE.Box3;
  fresh: THREE.Box3;
}

/**
 * Rubber laid on the road, scratches from bare rims and furrows in the grass.
 * A ring buffer of quads; the shader draws the tread, so one quad does for each step.
 * Once it is full the oldest marks make room for new ones, fading out over the last stretch.
 */
export class SkidMarks {
  /** Holds all marks, but its runs do the drawing */
  readonly mesh: THREE.Mesh;
  private readonly runs: Run[] = [];
  private readonly spot = new THREE.Vector3();
  private readonly data: Float32Array;
  private readonly buffer: THREE.InterleavedBuffer;
  private next = 0;
  private used = 0;
  /** Where the next quad goes, and how many there are */
  private readonly ring = { value: new THREE.Vector2() };
  private readonly last = Array.from({ length: 4 }, () => ({
    active: false, begun: false, at: new THREE.Vector3(), side: new THREE.Vector3(), normal: new THREE.Vector3(), strength: 0, kind: RUBBER, along: 0, spun: 0, blots: 0,
  }));
  private readonly way = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly axle = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private readonly back = new THREE.Vector3();

  constructor(private readonly max = 6000) {
    this.data = new Float32Array(max * 4 * FLOATS);
    this.buffer = new THREE.InterleavedBuffer(this.data, FLOATS).setUsage(THREE.DynamicDrawUsage);
    this.ring.value.set(0, max);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.InterleavedBufferAttribute(this.buffer, 3, 0));
    geo.setAttribute('normal', new THREE.InterleavedBufferAttribute(this.buffer, 3, 3));
    geo.setAttribute('mark', new THREE.InterleavedBufferAttribute(this.buffer, 4, 6));
    geo.setAttribute('markSide', new THREE.InterleavedBufferAttribute(this.buffer, 3, 10));
    const index = max * 4 <= 65535 ? new Uint16Array(max * 6) : new Uint32Array(max * 6);
    for (let i = 0; i < max; i++) {
      const v = i * 4;
      const o = i * 6;
      index[o] = v;
      index[o + 1] = v + 1;
      index[o + 2] = v + 2;
      index[o + 3] = v + 1;
      index[o + 4] = v + 3;
      index[o + 5] = v + 2;
    }
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.setDrawRange(0, 0);
    const material = new THREE.MeshStandardMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, roughness: 0.9,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -12,
    });
    chainOnBeforeCompile(material, 'skidMarks', (shader) => {
      Object.assign(shader.uniforms, { ring: this.ring, uMudCells: MUD.uMudCells, uMudAt: MUD.uMudAt });
      shader.vertexShader = `attribute vec4 mark;\nattribute vec3 markSide;\nuniform vec2 ring;\nvarying vec4 vMark;\nvarying vec3 vTrackSide;\nvarying float vFresh;\n${MUD_CELLS}\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\n	vMark = mark;\n	float markSideLen = length( markSide );\n	vTrackSide = markSideLen > 1e-4 ? normalize( normalMatrix * markSide ) : vec3( 1.0, 0.0, 0.0 );\n	float age = mod( ring.x - 1.0 - float( gl_VertexID / 4 ) + ring.y, ring.y ) / ring.y;\n	vFresh = 1.0 - smoothstep( 0.8, 1.0, age );\n	// Where the ruts themselves are seen, nothing needs to be drawn over them\n	if ( uMudAt.z > 0.0 && ( mark.w == ' + EARTH.toFixed(1) + ' || mark.w == ' + GRAVEL.toFixed(1) + ' ) ) vFresh *= 1.0 - mudShown( position.xz );');
      shader.fragmentShader = /* glsl */ `varying vec4 vMark;
varying vec3 vTrackSide;
varying float vFresh;
float markHash( vec2 p ) { p = fract( p * vec2( 0.1031, 0.103 ) ); p += dot( p, p.yx + 33.33 ); return fract( ( p.x + p.y ) * p.x ); }
vec3 markNoiseD( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	vec2 u = f * f * ( 3.0 - 2.0 * f );
	vec2 du = 6.0 * f * ( 1.0 - f );
	float a = markHash( i );
	float b = markHash( i + vec2( 1.0, 0.0 ) );
	float c = markHash( i + vec2( 0.0, 1.0 ) );
	float d = markHash( i + vec2( 1.0, 1.0 ) );
	float k1 = b - a, k2 = c - a, k3 = a - b - c + d;
	return vec3( a + k1 * u.x + k2 * u.y + k3 * u.x * u.y, du.x * ( k1 + k3 * u.y ), du.y * ( k2 + k3 * u.x ) );
}
vec2 markStepD( float a, float b, float x ) {
	float t = clamp( ( x - a ) / ( b - a ), 0.0, 1.0 );
	return vec2( t * t * ( 3.0 - 2.0 * t ), 6.0 * t * ( 1.0 - t ) / ( b - a ) );
}
${shader.fragmentShader}`
        .replace('#include <color_fragment>', `#include <color_fragment>\n${LOOK}`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n	roughnessFactor = markRough;')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n	metalnessFactor = markMetal;')
        .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>\n${NORMAL_RELIEF}`);
    });
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    this.mesh.layers.disableAll();
    for (let from = 0; from < max; from += RUN) {
      const part = new THREE.BufferGeometry();
      part.attributes = geo.attributes;
      part.setIndex(geo.index);
      part.setDrawRange(from * 6, 0);
      part.boundingSphere = new THREE.Sphere();
      const mesh = new THREE.Mesh(part, material);
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      this.mesh.add(mesh);
      this.runs.push({ mesh, all: new THREE.Box3(), fresh: new THREE.Box3() });
    }
  }

  clear() {
    this.next = this.used = this.ring.value.x = 0;
    this.mesh.visible = false;
    this.mesh.geometry.setDrawRange(0, 0);
    this.buffer.clearUpdateRanges();
    for (const r of this.runs) {
      r.mesh.visible = false;
      r.mesh.geometry.drawRange.count = 0;
      r.all.makeEmpty();
      r.fresh.makeEmpty();
    }
    for (const l of this.last) {
      l.active = false;
      l.spun = l.blots = 0;
    }
  }

  private corner(k: number, at: THREE.Vector3, side: THREE.Vector3, s: number, n: THREE.Vector3, along: number, strength: number, kind: number) {
    const d = this.data;
    const o = (this.next * 4 + k) * FLOATS;
    const sideLen = Math.hypot(side.x, side.y, side.z);
    const invSide = sideLen > 1e-6 ? 1 / sideLen : 0;
    d[o] = at.x + side.x * s + n.x * 0.006;
    d[o + 1] = at.y + side.y * s + n.y * 0.006;
    d[o + 2] = at.z + side.z * s + n.z * 0.006;
    d[o + 3] = n.x;
    d[o + 4] = n.y;
    d[o + 5] = n.z;
    d[o + 6] = s;
    d[o + 7] = along;
    d[o + 8] = strength;
    d[o + 9] = kind;
    d[o + 10] = side.x * invSide;
    d[o + 11] = side.y * invSide;
    d[o + 12] = side.z * invSide;
  }

  private pushRange(startQuad: number, quadCount: number) {
    const start = startQuad * 4 * FLOATS;
    const count = quadCount * 4 * FLOATS;
    const ranges = this.buffer.updateRanges;
    if (ranges.length >= 32) {
      // Coalesce into one tight bounding range instead of clearing (which would upload the full 4.3 MB buffer!)
      let minStart = start;
      let maxEnd = start + count;
      for (let i = 0; i < ranges.length; i++) {
        const r = ranges[i];
        if (r.start < minStart) minStart = r.start;
        if (r.start + r.count > maxEnd) maxEnd = r.start + r.count;
      }
      ranges[0].start = minStart;
      ranges[0].count = maxEnd - minStart;
      ranges.length = 1;
    } else {
      this.buffer.addUpdateRange(start, count);
    }
  }

  private advanceQuad() {
    const n = Math.floor(this.next / RUN);
    const { mesh, all, fresh } = this.runs[n];
    const { geometry } = mesh;
    for (let k = 0; k < 4; k++) fresh.expandByPoint(this.spot.fromArray(this.data, (this.next * 4 + k) * FLOATS));
    const last = Math.min((n + 1) * RUN, this.max) - 1;
    if (this.next === last) {
      all.copy(fresh);
      fresh.makeEmpty();
    } else all.union(fresh);
    all.getBoundingSphere(geometry.boundingSphere!);
    geometry.drawRange.count = Math.max(geometry.drawRange.count, (this.next - n * RUN + 1) * 6);
    mesh.visible = true;
    this.next = (this.next + 1) % this.max;
    this.ring.value.x = this.next;
    this.used = Math.min(this.used + 1, this.max);
  }

  update(car: Vehicle, dt: number) {
    const { way, side, axle, ahead, back } = this;
    const startQuad = this.next;
    let wrote = 0;
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      const harm = car.damage.wheels[i];
      const l = this.last[i];
      const bare = harm.lost || (harm.punctured && harm.carcass === 0);
      const { slideSpeed, rho } = w.tire;
      let kind = RUBBER;
      let strength = 0;
      if (bare) {
        // Turf and gravel are ploughed up; only a hard road is scored bright
        kind = w.surface === 'grass' ? EARTH : w.surface === 'dirt' ? GRAVEL : METAL;
        strength = w.scrape > 0.5 ? 0.85 : 0;
      } else if (w.onGround) {
        const pressed = clamp(w.load / 3600, 0.25, 1.35);
        if (w.surface === 'grass') {
          kind = EARTH;
          strength = clamp(slideSpeed / 3 - 0.2, 0, 0.85) * pressed;
        } else if (w.groundKind === 'dirt') {
          kind = GRAVEL;
          const roll = 0.22 * clamp((car.speed - 2.5) / 14, 0, 1);
          const slip = clamp(slideSpeed / 2.2, 0, 0.9) * 0.78 + clamp((rho - 0.5) * 0.75, 0, 0.45);
          strength = clamp(Math.max(roll, slip), 0, 0.92) * pressed * 0.55;
        } else strength = clamp((rho - 1.05) * 1.1, 0, 0.9) * clamp(slideSpeed / 2.2, 0, 1) * pressed;
      }
      if (l.active && l.kind !== kind) l.active = false;
      if (strength < 0.02 && !l.active) continue;
      if (!l.active) {
        l.active = true;
        l.begun = false;
        l.strength = 0;
        l.kind = kind;
        l.spun = 0;
        l.blots = 0;
        l.at.copy(w.contact);
        continue;
      }

      way.subVectors(w.contact, l.at);
      const moved = way.length();
      if (moved < STEP) {
        // Spinning on the spot burns a patch into the road
        if (kind === RUBBER && strength > 0.1) l.spun += slideSpeed * dt;
        if (l.spun > 2.5 && l.blots < 7) {
          l.spun = 0;
          l.blots++;
          axle.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation);
          ahead.crossVectors(axle, w.normal).multiplyScalar(0.17);
          axle.multiplyScalar(w.axle.tire.width * 0.62);
          this.corner(0, back.copy(w.contact).addScaledVector(ahead, -1), axle, 1, w.normal, -1, 0.3, BLOT);
          this.corner(1, back, axle, -1, w.normal, -1, 0.3, BLOT);
          this.corner(2, back.copy(w.contact).addScaledVector(ahead, 1), axle, 1, w.normal, 1, 0.3, BLOT);
          this.corner(3, back, axle, -1, w.normal, 1, 0.3, BLOT);
          this.advanceQuad();
          wrote++;
        }
        continue;
      }
      if (moved > 5) { // carried elsewhere
        l.active = false;
        continue;
      }
      way.divideScalar(moved);
      // As wide as the patch looks from the direction it slides in: a tyre going sideways smears its length
      axle.set(Math.cos(w.steerAngle), 0, -Math.sin(w.steerAngle)).applyQuaternion(car.orientation);
      const straight = Math.min(1, Math.abs(axle.dot(way)));
      const wide = (w.axle.tire.width / 2) * Math.sqrt(1 - straight * straight) + PATCH * straight;
      side.crossVectors(w.normal, way).normalize().multiplyScalar(wide);
      if (l.begun && l.side.dot(side) < 0) l.begun = false; // turned back
      if (!l.begun) {
        l.side.copy(side);
        l.normal.copy(w.normal);
        l.begun = true;
      }
      const along = l.along + moved;
      this.corner(0, l.at, l.side, 1, l.normal, l.along, l.strength, kind);
      this.corner(1, l.at, l.side, -1, l.normal, l.along, l.strength, kind);
      this.corner(2, w.contact, side, 1, w.normal, along, strength, kind);
      this.corner(3, w.contact, side, -1, w.normal, along, strength, kind);
      this.advanceQuad();
      wrote++;
      l.at.copy(w.contact);
      l.side.copy(side);
      l.normal.copy(w.normal);
      l.strength = strength;
      l.along = along % 4096;
      l.spun = l.blots = 0;
      if (strength < 0.02) l.active = false; // it has faded out
    }

    if (wrote > 0) {
      // Flush at most 1 contiguous GPU sub-buffer upload (or 2 on ring wrap-around)
      if (wrote >= this.max) {
        this.pushRange(0, this.max);
      } else {
        const tail = Math.min(wrote, this.max - startQuad);
        this.pushRange(startQuad, tail);
        if (wrote > tail) this.pushRange(0, wrote - tail);
      }
      this.buffer.needsUpdate = true;
      this.mesh.visible = true;
      this.mesh.geometry.setDrawRange(0, this.used * 6);
    }
  }
}
