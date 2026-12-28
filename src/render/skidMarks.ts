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
	float across = vMark.x;
	float along = vMark.y;
	float strength = vMark.z;
	int kind = int( vMark.w + 0.5 );
	float rim = abs( across );
	float streaks = markNoise( vec2( across * 11.0, along * 0.9 ) );
	float grain = markNoise( vec2( across * 34.0, along * 70.0 ) );
	float ink;
	if ( kind == ${METAL} ) {
		// Bare metal ploughs a few bright, uneven grooves
		float cuts = smoothstep( 0.52, 0.72, markNoise( vec2( across * 13.0, along * 0.5 ) ) ) * ( 0.55 + 0.45 * grain );
		ink = cuts * strength;
		diffuseColor.rgb = vec3( 0.42, 0.41, 0.39 );
	} else if ( kind == ${EARTH} ) {
		// Torn turf, with ragged sides
		float ragged = 1.0 - smoothstep( 0.55, 1.0, rim + 0.5 * ( markNoise( vec2( across * 3.0, along * 9.0 ) ) - 0.5 ) );
		ink = ragged * strength * ( 0.55 + 0.6 * grain );
		diffuseColor.rgb = mix( vec3( 0.05, 0.032, 0.018 ), vec3( 0.13, 0.088, 0.05 ), streaks );
	} else if ( kind == ${GRAVEL} ) {
		// Compacted dark-ochre gravel rut with coarse pebble grain and soft displaced shoulders
		float edge = 1.0 - smoothstep( 0.62, 1.0, rim + 0.32 * ( markNoise( vec2( across * 4.0, along * 7.0 ) ) - 0.5 ) );
		float tread = 0.8 + 0.2 * smoothstep( 0.04, 0.12, abs( rim - 0.44 ) );
		float shoulder = smoothstep( 0.58, 0.9, rim );
		ink = edge * strength * tread * ( 0.68 + 0.42 * grain );
		vec3 packed = mix( vec3( 0.11, 0.068, 0.030 ), vec3( 0.19, 0.125, 0.058 ), streaks * 0.65 + grain * 0.35 );
		vec3 berm = vec3( 0.29, 0.19, 0.092 );
		diffuseColor.rgb = mix( packed, berm, shoulder * 0.45 );
	} else {
		// The ribs of the tread print first, and fill in as the tyre slides harder. The shoulders press most.
		float grooves = smoothstep( 0.03, 0.09, abs( rim - 0.46 ) ) * smoothstep( 0.02, 0.07, rim );
		float print = mix( grooves, 1.0, smoothstep( 0.3, 0.75, strength ) * 0.8 );
		float sides = 1.0 - smoothstep( 0.9, 1.0, rim + 0.12 * ( grain - 0.5 ) );
		ink = strength * print * sides * ( 0.8 + 0.3 * smoothstep( 0.5, 0.85, rim ) ) * ( 0.75 + 0.3 * streaks + 0.3 * grain );
		if ( kind == ${BLOT} ) ink = strength * ( 0.6 + 0.5 * grain ) * ( 1.0 - smoothstep( 0.45, 1.0, length( vMark.xy ) + 0.25 * ( streaks - 0.5 ) ) );
		diffuseColor.rgb = vec3( 0.011, 0.011, 0.012 );
	}
	diffuseColor.a = clamp( ink, 0.0, 0.93 ) * vFresh;
`;

/** Half the length of the patch a tyre stands on, m */
const PATCH = 0.075;
const STEP = 0.12;
const FLOATS = 3 + 3 + 4;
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
      transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: 0.85,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -12,
    });
    chainOnBeforeCompile(material, 'skidMarks', (shader) => {
      Object.assign(shader.uniforms, { ring: this.ring, uMudCells: MUD.uMudCells, uMudAt: MUD.uMudAt });
      shader.vertexShader = `attribute vec4 mark;\nuniform vec2 ring;\nvarying vec4 vMark;\nvarying float vFresh;\n${MUD_CELLS}\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\n	vMark = mark;\n	float age = mod( ring.x - 1.0 - float( gl_VertexID / 4 ) + ring.y, ring.y ) / ring.y;\n	vFresh = 1.0 - smoothstep( 0.8, 1.0, age );\n	// Where the ruts themselves are seen, nothing needs to be drawn over them\n	if ( uMudAt.z > 0.0 && ( mark.w == ' + EARTH.toFixed(1) + ' || mark.w == ' + GRAVEL.toFixed(1) + ' ) ) vFresh *= 1.0 - mudShown( position.xz );');
      shader.fragmentShader = /* glsl */ `varying vec4 vMark;
varying float vFresh;
float markHash( vec2 p ) { p = fract( p * vec2( 0.1031, 0.103 ) ); p += dot( p, p.yx + 33.33 ); return fract( ( p.x + p.y ) * p.x ); }
float markNoise( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( markHash( i ), markHash( i + vec2( 1, 0 ) ), f.x ), mix( markHash( i + vec2( 0, 1 ) ), markHash( i + 1.0 ), f.x ), f.y );
}
${shader.fragmentShader}`
        .replace('#include <color_fragment>', `#include <color_fragment>\n${LOOK}`)
        // Both sides of a quad face the sky
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n	normal = normalize( vNormal );');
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
        kind = METAL;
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
