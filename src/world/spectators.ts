import * as THREE from 'three';
import { HASH_GLSL } from '../random';
import { TREE_FOCUS, WIND_TIME } from '../render/foliage';
import { chainOnBeforeCompile } from '../render/shaders';

/** What a corner belongs to: it takes its colour from there */
const TROUSERS = 0, JACKET = 1, SKIN = 2, HEAD = 3;
type Vec = [x: number, y: number, z: number];

/** Somebody sitting on a step, looking along +z. @param detail 2 close by, 1 across the track, 0 a few dots high */
export function spectator(detail: 0 | 1 | 2) {
  const position: number[] = [], normal: number[] = [], body: number[] = [], index: number[] = [];
  const at = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), way = new THREE.Vector3(), n = new THREE.Vector3();
  const corner = (p: THREE.Vector3, m: THREE.Vector3, part: number, lift: number) => {
    position.push(p.x, p.y, p.z);
    normal.push(m.x, m.y, m.z);
    body.push(part, lift);
    return position.length / 3 - 1;
  };
  /** A limb, or a trunk: rings of so many corners around a path. `lift` is how much of a raised arm it is. */
  const tube = (rings: { at: Vec; x: number; z?: number; lift?: number }[], sides: number, part: number, closed = false) => {
    let before = -1;
    rings.forEach((r, i) => {
      const [a, b] = [rings[Math.max(0, i - 1)].at, rings[Math.min(rings.length - 1, i + 1)].at];
      way.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
      side.set(1, 0, 0).addScaledVector(way, -way.x).normalize();
      up.crossVectors(way, side);
      const first = position.length / 3;
      for (let k = 0; k < sides; k++) {
        const t = ((k + 0.5) / sides) * Math.PI * 2;
        n.copy(side).multiplyScalar(Math.cos(t)).addScaledVector(up, Math.sin(t));
        at.set(...r.at).addScaledVector(side, Math.cos(t) * r.x).addScaledVector(up, Math.sin(t) * (r.z ?? r.x));
        corner(at, n, part, r.lift ?? 0);
      }
      if (i) for (let k = 0; k < sides; k++) {
        const l = (k + 1) % sides;
        index.push(before + k, before + l, first + l, before + k, first + l, first + k);
      }
      before = first;
    });
    if (closed) for (let k = 2; k < sides; k++) index.push(before, before + k - 1, before + k);
  };
  if (!detail) {
    n.set(0, 0.5, 0.86);
    for (const [y0, y1, z0, z1, w0, w1, part] of [[0.14, 0.8, 0.13, 0.08, 0.24, 0.2, JACKET], [-0.16, 0.26, 0.5, 0.12, 0.17, 0.2, TROUSERS], [0.78, 0.96, 0.1, 0.1, 0.09, 0.1, SKIN], [0.95, 1.05, 0.11, 0.05, 0.11, 0.08, HEAD]]) {
      const [a, b, c, d] = [[-w0, y0, z0], [w0, y0, z0], [w1, y1, z1], [-w1, y1, z1]].map(([x, y, z]) => corner(at.set(x, y, z), n, part, 0));
      index.push(a, b, c, a, c, d);
    }
  } else {
    const fine = detail === 2;
    tube([{ at: [0, 0.16, -0.02], x: 0.19, z: 0.14 }, ...(fine ? [{ at: [0, 0.45, 0] as Vec, x: 0.2, z: 0.13 }] : []), { at: [0, 0.68, -0.01], x: 0.23, z: 0.12 }, { at: [0, 0.8, 0], x: 0.08, z: 0.07 }], fine ? 8 : 4, JACKET, !fine);
    for (const s of [-1, 1]) {
      const [thigh, shin] = [0.085, 0.055], legs = fine ? 5 : 3;
      tube([{ at: [s * 0.1, 0.17, 0], x: thigh }, { at: [s * 0.13, 0.2, 0.44], x: thigh * 0.8 }, { at: [s * 0.13, -0.2, 0.49], x: shin }], legs, TROUSERS);
      // Hands lie in the lap until there is something to cheer
      tube([{ at: [s * 0.22, 0.7, 0], x: 0.06 }, { at: [s * 0.28, 0.44, 0.07], x: 0.048, lift: 0.5 }, { at: [s * 0.13, 0.32, 0.3], x: 0.036, lift: 1 }], fine ? 5 : 3, JACKET);
      if (fine) tube([{ at: [s * 0.13, 0.32, 0.3], x: 0.034, lift: 1 }, { at: [s * 0.1, 0.32, 0.4], x: 0.02, lift: 1.12 }], 4, SKIN, true);
    }
    const sides = fine ? 8 : 4;
    tube([{ at: [0, 0.77, 0], x: 0.05 }, { at: [0, 0.83, 0.02], x: 0.075, z: 0.085 }, { at: [0, 0.93, 0.01], x: 0.092, z: 0.11 }, ...(fine ? [{ at: [0, 1, 0] as Vec, x: 0.085, z: 0.1 }] : [])], sides, SKIN, true);
    // Hair or a cap, whichever its colour makes of it
    tube([{ at: [0, 0.93, -0.02], x: 0.105, z: 0.118 }, { at: [0, 1.01, -0.015], x: 0.095, z: 0.11 }, ...(fine ? [{ at: [0, 1.05, -0.01] as Vec, x: 0.05, z: 0.06 }] : [])], sides, HEAD, true);
    if (fine) tube([{ at: [0, 0.965, 0.08], x: 0.075, z: 0.012 }, { at: [0, 0.95, 0.19], x: 0.05, z: 0.008 }], 4, HEAD, true);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute('aBody', new THREE.Float32BufferAttribute(body, 2));
  g.setIndex(index);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/**
 * Nobody looks like their neighbour: build, clothes, skin and hair come from the seat they sit in, and so does whether
 * they are on their feet or have their arms up. More of them are when the car comes by.
 */
export function spectatorMaterial() {
  return chainOnBeforeCompile(new THREE.MeshStandardMaterial({ roughness: 0.9 }), 'spectators', (shader) => {
    shader.uniforms.uFanClock = WIND_TIME;
    shader.uniforms.uFanCar = TREE_FOCUS;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec2 aBody;
uniform float uFanClock;
uniform vec4 uFanCar;
${HASH_GLSL}`)
      .replace('#include <color_vertex>', /* glsl */ `
#include <color_vertex>
{
	ivec3 seat = ivec3( floor( instanceMatrix[ 3 ].xyz * 32.0 ) );
	float a = luck( seat + ivec3( 0, 977, 0 ) ), b = luck( seat + ivec3( 0, 1777, 0 ) );
	vec3 cloth = vColor.rgb * ( 0.72 + 0.45 * a );
	if ( aBody.x < 0.5 ) vColor.rgb = b < 0.45 ? vec3( 0.035, 0.05, 0.1 ) * ( 0.7 + a ) : b < 0.75 ? vec3( 0.02 ) : vec3( 0.25, 0.19, 0.12 ) * ( 0.6 + 0.6 * a );
	else if ( aBody.x < 1.5 ) vColor.rgb = b > 0.72 && position.y > 0.55 ? mix( cloth, vec3( 0.62 ), 0.75 ) : cloth;
	else if ( aBody.x < 2.5 ) vColor.rgb = mix( vec3( 0.78, 0.5, 0.36 ), vec3( 0.13, 0.055, 0.03 ), a * a * a );
	else vColor.rgb = b < 0.4 ? mix( cloth, vec3( 0.7 ), step( 0.7, a ) ) : mix( vec3( 0.018, 0.012, 0.009 ), vec3( 0.3, 0.17, 0.07 ), a * a );
}`)
      .replace('#include <begin_vertex>', /* glsl */ `
#include <begin_vertex>
{
	ivec3 fan = ivec3( floor( instanceMatrix[ 3 ].xyz * 32.0 ) );
	float own = luck( fan ), other = luck( fan + ivec3( 0, 311, 0 ) );
	float cheer = 1.0 - smoothstep( 18.0, 95.0, distance( instanceMatrix[ 3 ].xz, uFanCar.xy ) );
	float t = uFanClock + own * 40.0;
	float stands = smoothstep( own - 0.04, own + 0.04, 0.1 + 0.5 * cheer );
	float up = smoothstep( other - 0.05, other + 0.05, 0.05 + 0.55 * cheer ) * ( 0.8 + 0.2 * sin( t * ( 5.0 + 3.0 * other ) ) );
	transformed.x *= 0.9 + 0.28 * other;
	transformed += aBody.y * up * vec3( sign( position.x ) * 0.14, 0.68, -0.14 );
	if ( aBody.x < 0.5 ) {
		// Knees straighten
		transformed.z = mix( transformed.z, 0.06, stands * 0.85 * step( 0.2, position.z ) );
		transformed.y += stands * mix( 0.34, 0.06, smoothstep( 0.0, 0.4, position.z ) );
	} else transformed.y += stands * ( 0.34 + 0.03 * cheer * abs( sin( t * 4.0 ) ) );
	transformed.x += max( position.y, 0.0 ) * ( 0.02 + 0.06 * cheer ) * sin( t * ( 1.1 + other ) );
}`);
  });
}
