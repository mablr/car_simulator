import * as THREE from 'three';

/** Side of the smallest patch, m, and how many cells it has along a side */
const [SIDE, CELLS] = [2, 4];
/** Steps by which patches double. The largest is 8 km wide. */
const STEPS = 12;
/** Up to how many times its side a patch may be away */
const REACH = 5;
export const HORIZON = 9500;
const MOST = 1024;

/** Where there is water at all, on a grid; any rectangle of it is looked up at once */
export class Wetness {
  private readonly sums: Uint32Array;

  /** @param wet for the middle of each cell */
  constructor(private readonly x0: number, private readonly z0: number, private readonly step: number, private readonly columns: number, private readonly rows: number, wet: (i: number, j: number) => boolean) {
    const w = columns + 1;
    this.sums = new Uint32Array(w * (rows + 1));
    for (let j = 0; j < rows; j++) for (let i = 0, line = 0; i < columns; i++) {
      line += wet(i, j) ? 1 : 0;
      this.sums[(j + 1) * w + i + 1] = this.sums[j * w + i + 1] + line;
    }
  }

  /** Whether any of a square is wet. Nothing is known beyond the grid: there it may be. */
  any(x: number, z: number, side: number) {
    const { step, columns, rows, sums } = this;
    // One cell more on every side: the edge of the water runs somewhere between two of them
    const i0 = Math.floor((x - this.x0) / step) - 1, j0 = Math.floor((z - this.z0) / step) - 1;
    const i1 = Math.ceil((x + side - this.x0) / step) + 1, j1 = Math.ceil((z + side - this.z0) / step) + 1;
    if (i0 < 0 || j0 < 0 || i1 > columns || j1 > rows) return true;
    const w = columns + 1;
    return sums[j1 * w + i1] - sums[j0 * w + i1] - sums[j1 * w + i0] + sums[j0 * w + i0] > 0;
  }
}

/**
 * The surface as square patches that lie still in the world, small ones near the eye and ever larger ones further off.
 * Only those in the picture and over water are drawn. Between two sizes the finer points slide onto the coarser grid,
 * so there is neither a gap nor a jump.
 */
export class Patches {
  readonly geometry = new THREE.InstancedBufferGeometry();
  /** The part of the picture that the water lies in, as x0 y0 x1 y1 from -1 to 1 */
  readonly span = new THREE.Vector4();
  private readonly at = new Float32Array(MOST * 4);
  private readonly attribute = new THREE.InstancedBufferAttribute(this.at, 4);
  private readonly frustum = new THREE.Frustum();
  private readonly matrix = new THREE.Matrix4();
  private readonly box = new THREE.Box3();
  private readonly eye = new THREE.Vector3();
  private readonly corners = Array.from({ length: 4 }, () => new THREE.Vector4());
  private count = 0;
  /** The triangles as seen from above, and from below */
  private readonly sides: THREE.BufferAttribute[];

  /** @param rise how far waves lift the surface and lower it, m */
  constructor(private readonly level: number, private readonly wet: Wetness | undefined, private readonly rise: number) {
    const n = CELLS + 1;
    const position = new Float32Array(n * n * 3);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) position.set([i / CELLS, 0, j / CELLS], (j * n + i) * 3);
    const index: number[] = [];
    for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) {
      const a = j * n + i;
      // Diagonals meet at every other point, so that halving the grid folds no triangle over
      if ((i + j) % 2) index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
      else index.push(a, a + n, a + n + 1, a, a + n + 1, a + 1);
    }
    this.geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    this.geometry.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from({ length: position.length }, (_, k) => (k % 3 === 1 ? 1 : 0)), 3));
    this.geometry.setAttribute('aPatch', this.attribute);
    this.attribute.setUsage(THREE.DynamicDrawUsage);
    // From below it is seen as well, by whoever sinks
    this.sides = [index, index.map((_, k) => index[k - (k % 3) + 2 - (k % 3)])].map((side) => new THREE.BufferAttribute(new Uint16Array(side), 1));
    this.geometry.setIndex(this.sides[0]);
    this.geometry.instanceCount = 0;
  }

  /** Lays them out for a camera. @param under whether it is below the surface. @returns whether any water can be in the picture */
  select(camera: THREE.PerspectiveCamera, under = false) {
    this.geometry.index = this.sides[under ? 1 : 0];
    const { span, matrix, eye } = this;
    camera.updateMatrixWorld();
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(matrix, camera.coordinateSystem);
    eye.setFromMatrixPosition(camera.matrixWorld);
    eye.y -= this.level;
    span.set(1, 1, -1, -1);
    this.count = 0;
    const side = SIDE * 2 ** STEPS;
    const i0 = Math.floor((eye.x - HORIZON) / side), i1 = Math.floor((eye.x + HORIZON) / side), j0 = Math.floor((eye.z - HORIZON) / side), j1 = Math.floor((eye.z + HORIZON) / side);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.split(i * side, j * side, STEPS);
    this.geometry.instanceCount = this.count;
    if (this.count) {
      this.attribute.clearUpdateRanges();
      this.attribute.addUpdateRange(0, this.count * 4);
      this.attribute.needsUpdate = true;
    }
    return this.count > 0;
  }

  private split(x: number, z: number, step: number) {
    const side = SIDE * 2 ** step;
    const dx = Math.max(x - this.eye.x, 0, this.eye.x - x - side), dz = Math.max(z - this.eye.z, 0, this.eye.z - z - side);
    const away = Math.sqrt(dx * dx + dz * dz + this.eye.y * this.eye.y);
    if (away > HORIZON) return;
    const { box, level, rise } = this;
    box.min.set(x - rise, level - rise, z - rise);
    box.max.set(x + side + rise, level + rise, z + side + rise);
    if (!this.frustum.intersectsBox(box) || (this.wet && !this.wet.any(x, z, side))) return;
    if (step > 0 && away < (REACH * side) / 2) {
      const half = side / 2;
      this.split(x, z, step - 1);
      this.split(x + half, z, step - 1);
      this.split(x, z + half, step - 1);
      this.split(x + half, z + half, step - 1);
      return;
    }
    if (this.count >= MOST) return;
    const k = this.count++ * 4;
    this.at[k] = x;
    this.at[k + 1] = z;
    this.at[k + 2] = side;
    this.at[k + 3] = side * REACH;
    this.cover(x, z, side);
  }

  /** Widens `span` by a patch, less whatever of it lies behind the eye */
  private cover(x: number, z: number, side: number) {
    const { corners, matrix } = this;
    for (let i = 0; i < 4; i++) corners[i].set(x + (i === 1 || i === 2 ? side : 0), this.level, z + (i > 1 ? side : 0), 1).applyMatrix4(matrix);
    const near = 0.05;
    for (let i = 0; i < 4; i++) {
      const a = corners[i], b = corners[(i + 1) % 4];
      if (a.w > near) this.reach(a.x / a.w, a.y / a.w);
      if (a.w > near !== b.w > near) {
        const t = (near - a.w) / (b.w - a.w);
        this.reach((a.x + (b.x - a.x) * t) / near, (a.y + (b.y - a.y) * t) / near);
      }
    }
  }

  private reach(x: number, y: number) {
    const s = this.span;
    x = Math.min(1, Math.max(-1, x));
    y = Math.min(1, Math.max(-1, y));
    s.x = Math.min(s.x, x);
    s.y = Math.min(s.y, y);
    s.z = Math.max(s.z, x);
    s.w = Math.max(s.w, y);
  }

  dispose() { this.geometry.dispose(); }
}

/** Where a corner of a patch lies in the world. Gives `flat`, and `cell`, how far it is to the next one, m */
export const PATCH = /* glsl */ `
attribute vec4 aPatch;
vec2 patchAt( vec2 corner, float level, out float cell ) {
	float side = aPatch.z / ${CELLS.toFixed(1)};
	vec2 at = aPatch.xy + corner * aPatch.z;
	float away = length( vec3( at.x, level, at.y ) - cameraPosition );
	// Before the next size begins, every other point moves onto its neighbour. Not sooner, or it would leave smaller ones beside it
	float melt = clamp( ( away / aPatch.w - 0.8 ) / 0.18, 0.0, 1.0 );
	vec2 odd = fract( corner * ${(CELLS / 2).toFixed(1)} ) * 2.0 * side;
	cell = side * ( 1.0 + melt );
	return at - odd * melt;
}
`;
