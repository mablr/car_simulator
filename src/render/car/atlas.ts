import * as THREE from 'three';

export type Swatch = readonly [number, number, number, number];

/** Livery sheets are square, this many pixels a side */
export const ATLAS = 2048;
export const pxToU = (px: number) => px / ATLAS;
export const pyToV = (py: number) => 1 - py / ATLAS;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Where the car lies on its livery sheet, in metres. The painter and the projection below must agree, so both take it from here. */
export function carAtlas({ z: [z0, z1], y: [y0, y1], x }: { z: [number, number]; y: [number, number]; x: number }, under: Swatch, zone: (normal: THREE.Vector3, z: number) => number) {
  const forward = (z: number) => 32 + clamp01((z - z0) / (z1 - z0)) * 1984;
  const up = (y: number) => clamp01((y - y0) / (y1 - y0)) * 640;
  return {
    leftPx: (z: number) => 32 + clamp01((z1 - z) / (z1 - z0)) * 1984,
    leftPy: (y: number) => 656 - up(y),
    rightPx: forward,
    rightPy: (y: number) => 1336 - up(y),
    topPx: forward,
    topPy: (across: number) => 1376 + clamp01((x - across) / (2 * x)) * 520,
    /** Colour of what faces the road */
    under,
    /** 0 from above, 1 from the left, 2 from the right, 3 plain, for a face with this normal around this z */
    zone,
  };
}
export type CarAtlas = ReturnType<typeof carAtlas>;

export function ensureIndexed(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geo.index) {
    const count = geo.attributes.position.count;
    const idx = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
    for (let i = 0; i < count; i++) idx[i] = i;
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  if (!geo.attributes.normal) geo.computeVertexNormals();
  return geo;
}

export function stampSwatchUV(geo: THREE.BufferGeometry, swatch: Swatch): THREE.BufferGeometry {
  ensureIndexed(geo);
  const count = geo.attributes.position.count;
  const uvs = new Float32Array(count * 2);
  const u = (swatch[0] + swatch[2]) * 0.5;
  const v = (swatch[1] + swatch[3]) * 0.5;
  for (let i = 0; i < count; i++) {
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geo;
}

/** Stamps clean box/triplanar world-space UVs so tiled carbon weave renders with uniform scale on any mesh. */
export function stampCarbonUV(geo: THREE.BufferGeometry, scale = 1.6): THREE.BufferGeometry {
  ensureIndexed(geo);
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(nor.getX(i));
    const ay = Math.abs(nor.getY(i));
    const az = Math.abs(nor.getZ(i));
    if (ay >= ax && ay >= az) {
      uvs[i * 2] = x * scale;
      uvs[i * 2 + 1] = z * scale;
    } else if (ax >= az) {
      uvs[i * 2] = z * scale;
      uvs[i * 2 + 1] = y * scale;
    } else {
      uvs[i * 2] = x * scale;
      uvs[i * 2 + 1] = y * scale;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geo;
}

/**
 * Lays the livery on a part, in car coordinates: seen from the side, from the other side or from above. Below, one plain colour.
 * Creases shared by two of these views are split there, and only there.
 */
export function projectAtlasUVs(geo: THREE.BufferGeometry, atlas: CarAtlas): THREE.BufferGeometry {
  ensureIndexed(geo);
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const idx = geo.index!;

  const outPos: number[] = [];
  const outNor: number[] = [];
  const outUv: number[] = [];
  const outIdx: number[] = [];
  const remap = new Map<number, number>();

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const fn = new THREE.Vector3();

  const [underU, underV] = [(atlas.under[0] + atlas.under[2]) * 0.5, (atlas.under[1] + atlas.under[3]) * 0.5];

  const uvForZone = (zone: number, x: number, y: number, z: number): [number, number] => {
    if (zone === 0) return [pxToU(atlas.topPx(z)), pyToV(atlas.topPy(x))];
    if (zone === 1) return [pxToU(atlas.leftPx(z)), pyToV(atlas.leftPy(y))];
    if (zone === 2) return [pxToU(atlas.rightPx(z)), pyToV(atlas.rightPy(y))];
    return [underU, underV];
  };

  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t);
    const b = idx.getX(t + 1);
    const c = idx.getX(t + 2);
    v0.fromBufferAttribute(pos, a);
    v1.fromBufferAttribute(pos, b);
    v2.fromBufferAttribute(pos, c);
    e1.subVectors(v1, v0);
    e2.subVectors(v2, v0);
    fn.crossVectors(e1, e2);
    const lenSq = fn.lengthSq();
    let zone = 3;
    if (lenSq > 1e-14) {
      fn.divideScalar(Math.sqrt(lenSq));
      zone = atlas.zone(fn, (v0.z + v1.z + v2.z) / 3);
    }

    for (const orig of [a, b, c]) {
      const key = orig * 4 + zone;
      let next = remap.get(key);
      if (next === undefined) {
        next = outPos.length / 3;
        remap.set(key, next);
        const px = pos.getX(orig);
        const py = pos.getY(orig);
        const pz = pos.getZ(orig);
        outPos.push(px, py, pz);
        outNor.push(nor.getX(orig), nor.getY(orig), nor.getZ(orig));
        const [u, v] = uvForZone(zone, px, py, pz);
        outUv.push(u, v);
      }
      outIdx.push(next);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(outNor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  out.setIndex(outIdx);
  return out;
}

/** Bake a local position/rotation/scale into geometry before projecting world-car atlas UVs. */
export function baked(
  geo: THREE.BufferGeometry,
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  ensureIndexed(geo);
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')),
    new THREE.Vector3(1, 1, 1),
  );
  geo.applyMatrix4(m);
  return geo;
}
