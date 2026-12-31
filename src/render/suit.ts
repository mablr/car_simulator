import * as THREE from 'three';
import { whole } from './runs';

/** Parts that move by themselves, each with all that hangs on it: body, hubs, wheels, steering wheel, needles */
const PLACES = 48;
/** So many scattered changes wait at most for somebody to draw */
const WAITING = 48;

interface Part {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  side: THREE.Side;
  place: Place;
  /** Where its vertices and its corners begin in the one large buffer */
  base: number;
  from: number;
  corners: number;
  /** Which state of the original is in there */
  at: number;
  index: number;
  /** Which of its corners are drawn: from the driver's seat not all of the body is */
  first: number;
  end: number;
  shown: boolean;
  turn: number;
}
interface Place { number: number; turn: number; world: THREE.Matrix4; row: number }

/** A mesh that is only there to be drawn with a number, see movers.ts */
export const solid = ({ material }: THREE.Mesh) => (Array.isArray(material) ? material.some((m) => m.depthWrite && m.visible) : material.depthWrite && material.visible);
const sideOf = ({ material }: THREE.Mesh) => (Array.isArray(material) ? material[0] : material).side;

function* meshes(o: THREE.Object3D, spins = false): Generator<[THREE.Mesh, boolean]> {
  const turns = spins || o.userData.spins !== undefined, mesh = o as THREE.Mesh;
  if (mesh.isMesh && !(mesh as THREE.InstancedMesh).isInstancedMesh && mesh.geometry.attributes.position) yield [mesh, turns];
  for (const child of o.children) yield* meshes(child, turns);
}

/**
 * A whole car in one draw, with nothing but a number for each part: dozens of parts drawn one by one would only tell the graphics
 * card dozens of times over where the same car is. It has the very same corners as the car itself, so that not a dot of the outline
 * is missing. Where one bends, is swapped or goes missing, this is kept in step; what does not fit any more is not worn, and
 * whoever asks has to draw that by itself.
 */
export class Suit {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly parts = new Map<THREE.Mesh, Part>();
  private readonly places: Place[] = [];
  private readonly position: THREE.BufferAttribute;
  private readonly index: THREE.BufferAttribute;
  private readonly from: THREE.Matrix4[];
  private readonly numbers: Float32Array;
  private turn = 0;
  private any = false;

  constructor(car: THREE.Object3D, held: THREE.ShaderMaterialParameters) {
    const list = [...meshes(car)].filter(([m]) => solid(m));
    // One after the other within the draw: where two of them nearly touch, the wheel is in front of the body
    list.sort((a, b) => +a[1] - +b[1]);
    const count = ({ geometry: g }: THREE.Mesh) => g.index?.count ?? g.attributes.position.count;
    let vertices = 0, corners = 0;
    for (const [m] of list) { vertices += m.geometry.attributes.position.count; corners += count(m); }
    // Where it is and which of its sides are seen: four bytes, as graphics cards like it
    const kind = new Uint8Array(vertices * 4), known = new Map<string, Place>();
    this.position = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.index = new THREE.BufferAttribute(new Uint32Array(corners), 1).setUsage(THREE.DynamicDrawUsage);
    let base = 0, from = 0;
    for (const [mesh] of list) {
      const { geometry } = mesh, n = geometry.attributes.position.count, many = count(mesh), side = sideOf(mesh);
      const key = `${mesh.parent?.id} ${mesh.matrix.elements}`;
      let place = known.get(key);
      if (!place && this.places.length < PLACES) {
        known.set(key, place = { number: this.places.length, turn: -1, world: mesh.matrixWorld, row: 0 });
        this.places.push(place);
      }
      if (place) {
        // In a mirror front is back
        const seen = side === THREE.DoubleSide || mesh.matrixWorld.determinant() > 0 ? side : 1 - side;
        for (let i = base; i < base + n; i++) { kind[i * 4] = place.number; kind[i * 4 + 1] = seen; }
        this.parts.set(mesh, { mesh, geometry, side, place, base, from, corners: many, at: -1, index: -1, first: 0, end: 0, shown: false, turn: -1 });
      }
      base += n;
      from += many;
    }
    this.from = this.places.map(() => new THREE.Matrix4());
    this.numbers = new Float32Array(this.places.length);
    const geometry = new THREE.BufferGeometry().setAttribute('position', this.position).setAttribute('aKind', new THREE.BufferAttribute(kind, 4)).setIndex(this.index);
    const most = Math.max(1, this.places.length);
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      ...held, name: 'Suit', side: THREE.DoubleSide, defines: { MOST: most }, uniforms: { uFrom: { value: this.from }, uNumbers: { value: this.numbers } },
      vertexShader: /* glsl */ `
uniform mat4 uFrom[ MOST ];
uniform float uNumbers[ MOST ];
attribute vec4 aKind;
flat varying vec2 vKind;
void main() {
	int at = int( aKind.x + 0.5 );
	vKind = vec2( uNumbers[ at ], aKind.y );
	vec4 mvPosition = uFrom[ at ] * vec4( position, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
}`,
      fragmentShader: /* glsl */ `
flat varying vec2 vKind;
void main() {
	if ( vKind.y < 1.5 && gl_FrontFacing != ( vKind.y < 0.5 ) ) discard;
	gl_FragColor = vec4( vKind.x, 0.0, 0.0, 0.0 );
}`,
    }));
    this.mesh.frustumCulled = this.mesh.matrixAutoUpdate = this.mesh.matrixWorldAutoUpdate = false;
    this.mesh.visible = false;
  }

  begin(turn: number) {
    this.turn = turn;
    this.any = this.mesh.visible = false;
  }

  /** @param view from the world to the camera. @returns whether this part, as it is now, is drawn with the rest */
  wear(mesh: THREE.Mesh, row: number, view: THREE.Matrix4) {
    const part = this.parts.get(mesh);
    if (!part || part.geometry !== mesh.geometry || part.side !== sideOf(mesh)) return false;
    const { place, geometry } = part;
    if (place.turn !== this.turn) {
      place.turn = this.turn;
      place.world = mesh.matrixWorld;
      place.row = row;
      this.from[place.number].multiplyMatrices(view, mesh.matrixWorld);
      this.numbers[place.number] = row / 255;
      // Somebody has moved this one alone
    } else if (place.row !== row || (place.world !== mesh.matrixWorld && !place.world.equals(mesh.matrixWorld))) return false;
    part.turn = this.turn;
    const { position } = geometry.attributes as { position: THREE.BufferAttribute }, { index } = geometry;
    if (part.at !== position.version) {
      part.at = position.version;
      (this.position.array as Float32Array).set(position.array as Float32Array, part.base * 3);
      this.send(this.position, part.base * 3, position.count * 3);
    }
    const now = index ? index.version : 0, { start, count } = geometry.drawRange, end = Math.min(part.corners, start + count);
    if (!part.shown || part.index !== now || part.first !== start || part.end !== end) {
      part.index = now;
      part.first = start;
      part.end = end;
      part.shown = true;
      const to = this.index.array as Uint32Array, { base, from, corners } = part;
      // Three times the same corner is no triangle
      to.fill(0, from, from + corners);
      if (index) { const { array } = index; for (let i = start; i < end; i++) to[from + i] = array[i] + base; }
      else for (let i = start; i < end; i++) to[from + i] = base + i;
      this.send(this.index, from, corners);
    }
    return this.any = true;
  }

  /** What nobody asked for this time is not there. @returns whether there is anything to draw */
  end() {
    for (const part of this.parts.values()) {
      if (!part.shown || part.turn === this.turn) continue;
      part.shown = false;
      (this.index.array as Uint32Array).fill(0, part.from, part.from + part.corners);
      this.send(this.index, part.from, part.corners);
    }
    return this.mesh.visible = this.any;
  }

  private send(buffer: THREE.BufferAttribute, from: number, count: number) {
    if (buffer.updateRanges.length > WAITING) whole(buffer);
    else buffer.addUpdateRange(from, count);
    buffer.needsUpdate = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
