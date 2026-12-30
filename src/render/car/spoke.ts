import * as THREE from 'three';

/** Points around a section, on a rectangle with well rounded corners */
const AROUND = 12;
const ALONG = 7;

/**
 * One spoke of a cast wheel, from hub to rim in the plane of the wheel. Rounded edges catch the light, which a box never does.
 * @param at angle around the axle, face of the wheel along it (x), width and depth, for 0 at the hub to 1 at the rim, all m
 */
export function spokeGeometry(from: number, to: number, at: (t: number) => { angle: number; x: number; width: number; depth: number }, side: number): THREE.BufferGeometry {
  const position: number[] = [], index: number[] = [];
  for (let i = 0; i <= ALONG; i++) {
    const t = i / ALONG, r = from + (to - from) * t, { angle, x, width, depth } = at(t);
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    for (let k = 0; k < AROUND; k++) {
      const a = ((k + 0.5) / AROUND) * Math.PI * 2;
      const round = (v: number) => Math.sign(v) * Math.abs(v) ** 0.45;
      const across = round(Math.cos(a)) * width * 0.5, out = x - depth * 0.5 + round(Math.sin(a)) * depth * 0.5;
      position.push(side * out, c * r - s * across, s * r + c * across);
      if (i === ALONG) continue;
      const a0 = i * AROUND + k, a1 = i * AROUND + ((k + 1) % AROUND);
      const quad = [a0, a1, a0 + AROUND, a1, a1 + AROUND, a0 + AROUND];
      index.push(...(side > 0 ? quad : quad.reverse()));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}
