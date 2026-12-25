import * as THREE from 'three';
import { type Point, Projector } from './surface';

/** Window outlines: the screens seen from above (x, z), a side window from the side (z, y) */
export interface Openings {
  screen: Point[];
  rear: Point[];
  side: Point[];
}

/** The same outline as a patch on the skin draws */
export const smooth = (outline: Point[]) =>
  new THREE.CatmullRomCurve3(outline.map(([a, b]) => new THREE.Vector3(a, b, 0)), true, 'centripetal').getSpacedPoints(120).map((p): Point => [p.x, p.y]);

/** How far a point is outside a ring; negative inside */
function outside(a: number, b: number, ring: Point[]) {
  let inside = false;
  let near = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [px, py] = ring[i];
    const [dx, dy] = [ring[j][0] - px, ring[j][1] - py];
    if (py > b !== py + dy > b && a < (dx * (b - py)) / dy + px) inside = !inside;
    const t = Math.min(1, Math.max(0, ((a - px) * dx + (b - py) * dy) / (dx * dx + dy * dy || 1)));
    near = Math.min(near, Math.hypot(a - px - t * dx, b - py - t * dy));
  }
  return inside ? -near : near;
}

/** Leave out the part of a skin where `depth` is negative, cutting triangles along the line and not just dropping whole ones */
function trim(shell: THREE.BufferGeometry, depth: (x: number, y: number, z: number) => number) {
  const attributes = Object.entries(shell.attributes) as [string, THREE.BufferAttribute][];
  const values = attributes.map(([, a]) => Array.from(a.array));
  const { position } = shell.attributes;
  const far: number[] = [];
  for (let i = 0; i < position.count; i++) {
    far.push(depth(position.getX(i), position.getY(i), position.getZ(i)));
  }
  const cuts = new Map<string, number>();
  /** Where the edge from `a`, which stays, to `b`, which goes, meets the outline */
  const cut = (a: number, b: number) => {
    const key = `${Math.min(a, b)}/${Math.max(a, b)}`;
    let at = cuts.get(key);
    if (at === undefined) {
      cuts.set(key, (at = far.length));
      const t = far[a] / (far[a] - far[b]);
      attributes.forEach(([, { itemSize }], k) => {
        for (let c = 0; c < itemSize; c++) values[k].push(values[k][a * itemSize + c] * (1 - t) + values[k][b * itemSize + c] * t);
      });
      far.push(0);
    }
    return at;
  };
  const from = shell.index!;
  const kept: number[] = [];
  for (let i = 0; i < from.count; i += 3) {
    const corners = [from.getX(i), from.getX(i + 1), from.getX(i + 2)];
    const ring: number[] = [];
    corners.forEach((a, k) => {
      const b = corners[(k + 1) % 3];
      if (far[a] >= 0) ring.push(a);
      if (far[a] >= 0 !== far[b] >= 0) ring.push(far[a] >= 0 ? cut(a, b) : cut(b, a));
    });
    for (let k = 2; k < ring.length; k++) kept.push(ring[0], ring[k - 1], ring[k]);
  }
  const open = new THREE.BufferGeometry();
  attributes.forEach(([name, { itemSize }], k) => open.setAttribute(name, new THREE.Float32BufferAttribute(values[k], itemSize)));
  return open.setIndex(kept);
}

/**
 * Cut the windows out of a body shell.
 * @param rim how far the shell reaches in under the glass, m
 */
export function cutOpenings(shell: THREE.BufferGeometry, { screen, rear, side }: Openings, rim = 0.004) {
  const above = [smooth(screen), smooth(rear)];
  const beside = smooth(side);
  return trim(shell, (x, y, z) => Math.min(outside(x, z, above[0]), outside(x, z, above[1]), outside(z, y, beside)) + rim);
}

/** Leave out the bodywork that runs right through the cabin, below its `glasshouse` */
export function clearCabin(skin: THREE.BufferGeometry, glasshouse: THREE.BufferGeometry) {
  const above = new Projector([glasshouse], 'top');
  return trim(skin, (x, y, z) => {
    const roof = above.at(x, z);
    return roof ? Math.min(0.05, Math.max(y - roof.p.y + 0.025, 0.72 - y)) : 0.05;
  });
}

/** Move a skin inwards along its normals, m */
export function inset(skin: THREE.BufferGeometry, depth: number) {
  const { position, normal } = skin.attributes;
  for (let i = 0; i < position.count; i++) position.setXYZ(i, position.getX(i) - normal.getX(i) * depth, position.getY(i) - normal.getY(i) * depth, position.getZ(i) - normal.getZ(i) * depth);
  return skin;
}

/** Pull whatever sticks out of the cabin back in: from the driver's seat nobody saw it, from outside it shows */
export function contain(meshes: THREE.Object3D[], skin: THREE.BufferGeometry) {
  const [beside, above] = [new Projector([skin], 'left'), new Projector([skin], 'top')];
  for (const mesh of meshes) {
    if (!(mesh instanceof THREE.Mesh)) continue;
    const { position } = (mesh.geometry as THREE.BufferGeometry).attributes;
    for (let i = 0; i < position.count; i++) {
      const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
      if (y < 0.8 || (Math.abs(x) < 0.4 && y < 0.9)) continue;
      const wide = beside.at(z, y);
      const within = wide ? Math.sign(x) * Math.min(Math.abs(x), wide.p.x - 0.004) : x;
      const roof = above.at(within, z);
      position.setXYZ(i, within, roof ? Math.min(y, roof.p.y - 0.004) : y, z);
    }
  }
}
