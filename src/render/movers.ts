import * as THREE from 'three';
import { rouse } from './late';
import { Runs } from './runs';
import { solid, Suit } from './suit';

/** Things that can move by themselves at once, with the scenery as number 0 */
const MOST = 48;
/** Dots in the table for each: how it moved, how much of that the shutter sees, and for a wheel how far it turned, where its spokes are and the way to its hub and back */
const ROW = 16;
/** Number of whatever is too small for a line in the table, and writes its own way into the picture */
const OWN = MOST * 8;
/** Other cars further away than this, m, hardly move otherwise than the road around them */
const FAR = 60;
const runs = new Runs();
/** Radians between two pictures up to which one can follow a spot on a wheel; faster, it only looks smeared */
export const FOLLOWED = 0.12;
/** Share of the sharpness lost to movement that the own car gets: it is what one looks at */
const HERO = 0.15;
/** The most a small thing can say it has moved, as a share of the picture */
const STRIDE = 0.25;

/** Who is in each dot, and where that was a moment ago */
export const MOVED = /* glsl */ `
uniform sampler2D uWho, uMoves;
uniform mat4 uBack;
/** What the picture says about a dot. Red: the number of the thing. Green, with a number from the table: the spokes of a fast wheel, or a gap between them */
vec4 tagAt( ivec2 at ) { return texelFetch( uWho, at, 0 ); }
/**
 * The same without cracks. The depth was looked up beside the middle of the dot, where a neighbouring part may be nearer:
 * between two parts of a thing that leaves dots which neither of them claims. A dot with the same thing on opposite sides belongs to it.
 */
vec4 tagHere( ivec2 at ) {
	// One look between four dots tells of all of them: far from everything that moves, that is all it takes
	vec2 o = 1.0 / vec2( textureSize( uWho, 0 ) ), mid = ( vec2( at ) + 0.5 ) * o;
	if ( textureLod( uWho, mid + o * 0.5, 0.0 ).r == 0.0 ) return vec4( 0.0 );
	vec4 tag = tagAt( at );
	if ( tag.r > 0.0 || textureLod( uWho, mid - o * 0.5, 0.0 ).r == 0.0 ) return tag;
	vec4 l = tagAt( at - ivec2( 1, 0 ) ), r = tagAt( at + ivec2( 1, 0 ) ), d = tagAt( at - ivec2( 0, 1 ) ), u = tagAt( at + ivec2( 0, 1 ) );
	return l.r > 0.0 && r.r > 0.0 ? l : d.r > 0.0 && u.r > 0.0 ? d : tag;
}
int whoIn( vec4 tag ) { return int( tag.r * 255.0 + 0.5 ); }
vec4 noted( int who, int i ) { return texelFetch( uMoves, ivec2( i, who ), 0 ); }
/** The same point of the same thing in the picture of a moment ago */
vec4 before( vec4 clip, vec4 tag ) {
	int who = whoIn( tag );
	if ( who == 0 ) return uBack * clip;
	if ( who < ${MOST} ) return mat4( noted( who, 0 ), noted( who, 1 ), noted( who, 2 ), noted( who, 3 ) ) * clip;
	// Twelve bits each way
	ivec3 b = ivec3( tag.gba * 255.0 + 0.5 );
	vec2 way = ( vec2( b.x * 16 + ( b.y >> 4 ), ( b.y & 15 ) * 256 + b.z ) / 2047.0 - 1.0 ) * ${STRIDE.toFixed(2)};
	return vec4( clip.xy - way * 2.0, clip.zw );
}
`;

/** For small things: `uIs` leads from where they are into this picture, `uWas` from where they were into the last. `uStep` s lie between. */
export const OWN_WAY = /* glsl */ `
uniform mat4 uIs, uWas;
uniform float uStep;
varying vec4 vIs, vWas;
`;
const OWN_FRAGMENT = /* glsl */ `
varying vec4 vIs, vWas;
void main() {
	vec2 way = ( vIs.xy / vIs.w - vWas.xy / vWas.w ) * 0.5;
	ivec2 b = ivec2( clamp( way / ${STRIDE.toFixed(2)} + 1.0, 0.0, 2.0 ) * 2047.0 + 0.5 );
	gl_FragColor = vec4( 255.0, vec3( b.x >> 4, ( ( b.x & 15 ) << 4 ) | ( b.y >> 8 ), b.y & 255 ) ) / 255.0;
}`;

/** Nearer by one step of its own slope: the depth it is held against was looked up elsewhere in the dot */
const HELD = { depthTest: true, depthWrite: false, depthFunc: THREE.LessEqualDepth, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4, blending: THREE.NoBlending, toneMapped: false } as const;

const own = { uIs: { value: new THREE.Matrix4() }, uWas: { value: new THREE.Matrix4() }, uStep: { value: 0 } };

/** Draws the way of small things, each its own. The vertex shader sets `vIs`, `vWas` and `gl_Position`. */
export const ownWay = (name: string, uniforms: Record<string, THREE.IUniform>, vertexShader: string) =>
  new THREE.ShaderMaterial({ name, ...HELD, side: THREE.DoubleSide, uniforms: { ...own, ...uniforms }, vertexShader, fragmentShader: OWN_FRAGMENT });

/** Copies of one shape, each with a place of its own a moment ago. One put down just now has none yet. */
const FLOCK = /* glsl */ `
${OWN_WAY}
attribute mat4 aWas;
void main() {
	vec4 at = instanceMatrix * vec4( position, 1.0 ), was = aWas * vec4( position, 1.0 );
	if ( distance( at, was ) > 1.0 + 150.0 * uStep ) was = at;
	vIs = uIs * at;
	vWas = uWas * was;
	vec4 mvPosition = modelViewMatrix * at;
	gl_Position = projectionMatrix * mvPosition;
	// Those that lie still are scenery
	if ( instanceMatrix == aWas ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
}`;

interface Spin { spins?: number; gap?: number; face?: number }
/**
 * A wheel of a car: `object` turns about its own x axis.
 * @param speed rad/s
 * @param gap how far out one can look through between its spokes, m. 0: nowhere
 * @param face where along the axle the outer side of the spokes is, m
 */
export function spins(object: THREE.Object3D, speed: number, gap = 0, face = 0) {
  const data = object.userData as Spin;
  data.spins = speed;
  data.gap = gap;
  data.face = face;
}

interface Track { before: THREE.Matrix4; seen: number }
type Twin = THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> & { row: number };

/**
 * Which dots of the picture show something that moves by itself, and how it moved.
 *
 * The depth of the picture tells where a dot was a moment ago only if one knows what it belongs to. So the cars and
 * their torn-off parts are drawn once more, against the finished depth and with nothing but a number for each: the
 * graphics chip drops all that is hidden before it paints anything. How each number has moved stands in a small table.
 * All of a car goes in one draw, see suit.ts; only what has changed so much that it does not fit any more is drawn by itself.
 * Grass between the wheels, stones under a wreck and the post in front of it have no number: they are scenery.
 */
export class Movers {
  /** The own car */
  car?: THREE.Object3D;
  /** Groups whose children each move by themselves: parts torn off */
  readonly heaps: THREE.Object3D[] = [];
  /** Groups of other cars */
  readonly others: THREE.Object3D[] = [];
  readonly sheet: THREE.WebGLRenderTarget;
  private readonly nobody = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  private readonly table = new Float32Array(MOST * ROW * 4);
  private readonly moves = new THREE.DataTexture(this.table, ROW, MOST, THREE.RGBAFormat, THREE.FloatType);
  readonly uniforms = { uWho: { value: this.nobody as THREE.Texture }, uMoves: { value: this.moves }, uBack: { value: new THREE.Matrix4() } };
  private readonly scene = new THREE.Scene();
  private readonly twins: Twin[] = [];
  /** One for each car */
  private readonly suits = new Map<THREE.Object3D, Suit>();
  private readonly small: { of: THREE.Mesh; twin: THREE.Mesh }[] = [];
  private readonly flocks: { of: THREE.InstancedMesh; twin: THREE.InstancedMesh; was: THREE.InstancedBufferAttribute; seen: number }[] = [];
  private flockWay?: THREE.ShaderMaterial;
  private readonly sides: THREE.ShaderMaterial[];
  /** A sheet right before the spokes of each fast wheel, and all that is seen between them */
  private readonly gaps: (THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial> & { row: number })[] = [];
  private gapShape?: THREE.CircleGeometry;
  private readonly gapWay: THREE.ShaderMaterial;
  private open = 0;
  private readonly tracks = new WeakMap<THREE.Object3D, Track>();
  private used = 0;
  private rows = 1;
  private jumped = true;
  /** Counts pictures */
  private turn = 0;
  private dt = 0;
  private readonly view = new THREE.Matrix4();
  private readonly viewBefore = new THREE.Matrix4();
  private readonly unview = new THREE.Matrix4();
  private readonly m = new THREE.Matrix4();
  private readonly n = new THREE.Matrix4();
  /** The own car: from now to a moment ago */
  private readonly carBack = new THREE.Matrix4();
  private readonly at = new THREE.Vector3();
  private camera!: THREE.Camera;

  /** @param owner of the depth everything is held against */
  constructor(private readonly owner: THREE.WebGLRenderTarget) {
    this.sheet = new THREE.WebGLRenderTarget(1, 1, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    this.moves.needsUpdate = this.nobody.needsUpdate = true;
    this.scene.matrixWorldAutoUpdate = false;
    const number = (side: THREE.Side, gap: number) => new THREE.ShaderMaterial({
      name: 'Who', ...HELD, side, uniforms: { uNumber: { value: 0 }, uGap: { value: gap } },
      vertexShader: 'void main() { vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 ); gl_Position = projectionMatrix * mvPosition; }',
      fragmentShader: 'uniform float uNumber, uGap; void main() { gl_FragColor = vec4( uNumber, uGap, 0.0, 0.0 ); }',
    });
    this.sides = [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide].map((side) => number(side, 0));
    this.gapWay = number(THREE.DoubleSide, 1);
  }

  setSize(w: number, h: number) {
    const { sheet, owner } = this;
    // Both have to let go of the depth together. It belongs to whoever drew it.
    sheet.depthTexture = owner.depthTexture;
    owner.depthTexture!.renderTarget = owner;
    sheet.setSize(w, h);
  }

  /** Small things that write down their own way with a material from `ownWay` */
  own(of: THREE.Mesh, material: THREE.ShaderMaterial) {
    const twin = new THREE.Mesh(of.geometry, material);
    twin.matrixAutoUpdate = twin.matrixWorldAutoUpdate = false;
    twin.matrixWorld = of.matrixWorld;
    twin.renderOrder = OWN;
    this.scene.add(twin);
    this.small.push({ of, twin });
  }

  /** Pieces that are moved one by one: it remembers for itself where they were */
  flock(of: THREE.InstancedMesh) {
    const shape = new THREE.BufferGeometry(), was = new THREE.InstancedBufferAttribute(new Float32Array(of.instanceMatrix.array), 16);
    was.setUsage(THREE.DynamicDrawUsage);
    shape.index = of.geometry.index;
    shape.setAttribute('position', of.geometry.attributes.position);
    shape.setAttribute('aWas', was);
    const twin = new THREE.InstancedMesh(shape, (this.flockWay ??= ownWay('FlockWay', {}, FLOCK)), 0);
    twin.instanceMatrix = of.instanceMatrix;
    twin.matrixAutoUpdate = twin.matrixWorldAutoUpdate = twin.frustumCulled = false;
    twin.matrixWorld = of.matrixWorld;
    twin.renderOrder = OWN;
    this.scene.add(twin);
    this.flocks.push({ of, twin, was, seen: of.instanceMatrix.version });
  }

  /**
   * After the picture has been drawn: where everything was a moment ago.
   * @param jumped whether what was a moment ago has nothing to do with now
   */
  follow(camera: THREE.PerspectiveCamera, dt: number, jumped: boolean) {
    const { view, viewBefore, unview, uniforms, carBack } = this;
    viewBefore.copy(view);
    view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (jumped) viewBefore.copy(view);
    unview.copy(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
    uniforms.uBack.value.multiplyMatrices(viewBefore, unview);
    this.jumped = jumped;
    this.turn++;
    this.dt = dt;
    this.camera = camera;
    this.used = this.open = 0;
    this.rows = 1;
    for (const [car, suit] of this.suits) {
      suit.begin(this.turn);
      if (car.parent || car === this.car) continue;
      suit.dispose();
      this.suits.delete(car);
    }
    carBack.identity();
    if (this.car) {
      const now = this.car.matrixWorld, { before } = this.track(this.car);
      carBack.multiplyMatrices(before, this.m.copy(now).invert());
      this.dress(this.car, this.enter(now, before, HERO), HERO);
      before.copy(now);
    }
    for (const heap of this.heaps) for (const part of heap.children) this.part(part);
    this.at.setFromMatrixPosition(camera.matrixWorld);
    for (const group of this.others) for (const car of group.children) {
      const e = car.matrixWorld.elements;
      if (!car.visible || !car.children.length) continue;
      const { before } = this.track(car);
      if (Math.hypot(e[12] - this.at.x, e[13] - this.at.y, e[14] - this.at.z) < FAR) this.dress(car, this.enter(car.matrixWorld, before, 1), 1);
      before.copy(car.matrixWorld);
    }
    for (let i = this.used; i < this.twins.length; i++) this.twins[i].visible = false;
    for (let i = this.open; i < this.gaps.length; i++) this.gaps[i].visible = false;
    let any = this.used > 0;
    for (const suit of this.suits.values()) any = suit.end() || any;
    for (const { of, twin } of this.small) {
      twin.visible = of.visible;
      any ||= of.visible;
    }
    for (const f of this.flocks) {
      // Nothing to say while they all lie
      f.twin.visible = f.of.visible && f.seen !== f.of.instanceMatrix.version;
      f.twin.count = f.of.count;
      any ||= f.twin.visible;
    }
    own.uIs.value.copy(view);
    own.uWas.value.copy(viewBefore);
    own.uStep.value = jumped ? 0 : dt;
    if (this.rows > 1) this.moves.needsUpdate = true;
    return any;
  }

  /** A part torn off moves on with the car at first. Once it lies still, it is scenery. */
  private part(part: THREE.Object3D) {
    const { before } = this.track(part, this.carBack), now = part.matrixWorld;
    if (part.visible && !before.equals(now)) this.take(part, this.enter(now, before, 1), 0);
    before.copy(now);
  }

  private track(o: THREE.Object3D, along?: THREE.Matrix4) {
    let t = this.tracks.get(o);
    if (!t) {
      this.tracks.set(o, t = { before: new THREE.Matrix4(), seen: this.turn });
      t.before.copy(o.matrixWorld);
      if (along) t.before.premultiply(along);
    }
    const a = t.before.elements, b = o.matrixWorld.elements;
    // Back after a while, or put somewhere else, by a repair or a correction from the net: nothing drives 150 m/s
    if (this.jumped || this.turn - t.seen > 1 || Math.hypot(a[12] - b[12], a[13] - b[13], a[14] - b[14]) > 1 + 150 * this.dt) t.before.copy(o.matrixWorld);
    t.seen = this.turn;
    return t;
  }

  /** @returns its number, or 0 if there is no room left for it */
  private enter(now: THREE.Matrix4, before: THREE.Matrix4, share: number) {
    if (this.rows >= MOST) return 0;
    const row = this.rows++, o = row * ROW * 4, { table, m, n } = this;
    m.multiplyMatrices(this.viewBefore, before).multiply(n.copy(now).invert()).multiply(this.unview).toArray(table, o);
    table[o + 16] = share;
    table[o + 17] = 0;
    return row;
  }

  private wheel(spin: THREE.Object3D, { spins: speed = 0, gap = 0, face = 0 }: Spin, share: number) {
    const hub = spin.parent!, now = hub.matrixWorld, { before } = this.track(hub);
    const turn = this.jumped ? 0 : speed * this.dt;
    const { m, n, table } = this;
    // A spot that comes round too fast to be followed is best taken to stand still, and to add up over time
    m.makeRotationX(Math.abs(turn) < FOLLOWED ? -turn : 0);
    const row = this.enter(now, m.premultiply(before), share);
    before.copy(now);
    if (!row) return 0;
    const o = row * ROW * 4;
    table[o + 17] = turn;
    table[o + 18] = face;
    n.copy(now).invert().multiply(this.unview).toArray(table, o + 20);
    n.multiplyMatrices(this.view, now).toArray(table, o + 36);
    if (gap && Math.abs(turn) >= FOLLOWED) this.cover(now, gap, face, row);
    return row;
  }

  /** Spokes that rush past are in front of every gap for a part of the time: gaps and spokes are smeared as one disc */
  private cover(hub: THREE.Matrix4, radius: number, face: number, row: number) {
    let gap = this.gaps[this.open];
    if (!gap) {
      gap = Object.assign(new THREE.Mesh((this.gapShape ??= new THREE.CircleGeometry(1, 32).rotateY(Math.PI / 2) as THREE.CircleGeometry), this.gapWay), { row });
      gap.matrixAutoUpdate = gap.matrixWorldAutoUpdate = false;
      gap.onBeforeRender = this.numbered(gap);
      this.gaps.push(gap);
      this.scene.add(gap);
    }
    this.open++;
    gap.visible = true;
    gap.matrixWorld.makeScale(1, radius, radius).setPosition(face, 0, 0).premultiply(hub);
    gap.row = row;
    // Over everything that is seen through the wheel, and over the spokes, which lie right behind it
    gap.renderOrder = (MOST + row) * 4;
  }

  private numbered(it: { row: number }): THREE.Object3D['onBeforeRender'] {
    return (_renderer, _scene, _camera, _geometry, material) => {
      const m = material as THREE.ShaderMaterial, number = it.row / 255;
      if (m.uniforms.uNumber.value === number) return;
      m.uniforms.uNumber.value = number;
      m.uniformsNeedUpdate = true;
    };
  }

  private suit(car: THREE.Object3D) {
    let suit = this.suits.get(car);
    if (!suit) {
      this.suits.set(car, suit = new Suit(car, HELD));
      this.scene.add(suit.mesh);
      suit.begin(this.turn);
    }
    return suit;
  }

  private dress(car: THREE.Object3D, row: number, share: number) {
    const suit = this.suit(car);
    // All its wheels come after it, and within the draw they do as well
    suit.mesh.renderOrder = row * 4;
    this.take(car, row, share, suit);
  }

  /** @param wheels what their hubs share of the movement, or 0 where nothing turns by itself */
  private take(o: THREE.Object3D, row: number, wheels: number, suit?: Suit) {
    if (!o.visible || !row) return;
    if (wheels) {
      const spin = o.userData as Spin;
      if (spin.spins !== undefined) row = this.wheel(o, spin, wheels) || row;
    }
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && this.camera.layers.test(o.layers) && solid(mesh) && !suit?.wear(mesh, row, this.camera.matrixWorldInverse)) this.show(mesh, row);
    for (const child of o.children) this.take(child, row, wheels, suit);
  }

  private show(mesh: THREE.Mesh, row: number) {
    let twin = this.twins[this.used];
    if (!twin) {
      twin = Object.assign(new THREE.Mesh(mesh.geometry, this.sides[0]), { row });
      twin.matrixAutoUpdate = twin.matrixWorldAutoUpdate = false;
      twin.onBeforeRender = this.numbered(twin);
      this.twins.push(twin);
      this.scene.add(twin);
    }
    this.used++;
    const { material } = mesh;
    twin.visible = true;
    twin.geometry = mesh.geometry;
    twin.matrixWorld = mesh.matrixWorld;
    twin.frustumCulled = mesh.frustumCulled;
    const { side } = Array.isArray(material) ? material[0] : material;
    twin.material = this.sides[side];
    // Where two of them nearly touch, the wheel is in front of the body. All of one number are the same, so those of one shader go together.
    twin.row = row;
    twin.renderOrder = row * 4 + side;
  }

  /** Have all shaders made, and all buffers sent, that are only needed once something flies about */
  warm(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    for (const { twin } of [...this.small, ...this.flocks]) twin.visible = true;
    // All of the car, so that nothing of it has to be sent while driving
    if (this.car) {
      const row = this.rows;
      this.camera = camera;
      this.dress(this.car, row, 0);
      this.suit(this.car).end();
    }
    // Nothing has been thrown yet, so there is nowhere for it to be in sight
    for (const { twin } of this.small) twin.frustumCulled = false;
    // The car is one piece as long as it is whole. Whatever comes off is drawn by itself, with shaders that nothing has asked for so far
    // (With normals, as all parts have them: three.js makes another program for shapes without)
    const none = new THREE.BufferAttribute(new Float32Array(9), 3), dot = new THREE.BufferGeometry().setAttribute('position', none).setAttribute('normal', none);
    const alone = this.sides.map((material) => new THREE.Mesh(dot, material));
    for (const mesh of alone) { mesh.frustumCulled = false; this.scene.add(mesh); }
    const rest = rouse(this.scene);
    this.paint(renderer, camera);
    rest();
    this.scene.remove(...alone);
    dot.dispose();
    for (const { twin } of this.small) twin.frustumCulled = true;
  }

  /** @param any whether there is anything to draw: what `follow` has said */
  draw(renderer: THREE.WebGLRenderer, camera: THREE.Camera, any: boolean) {
    this.uniforms.uWho.value = any ? this.sheet.texture : this.nobody;
    if (any) this.paint(renderer, camera);
    for (const f of this.flocks) {
      const { instanceMatrix } = f.of;
      if (f.seen === instanceMatrix.version) continue;
      f.seen = instanceMatrix.version;
      // Of thousands only a few have moved
      const was = f.was.array as Float32Array, now = instanceMatrix.array, end = f.of.count * 16;
      runs.begin();
      for (let i = 0; i < end; i++) if (was[i] !== now[i]) {
        const one = i >> 4;
        runs.add(one);
        i = one * 16;
        for (let k = 0; k < 16; k++) was[i + k] = now[i + k];
        i += 15;
      }
      runs.send(f.was);
    }
  }

  private paint(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
    const { shadowMap, autoClearDepth } = renderer, { autoUpdate, needsUpdate } = shadowMap;
    shadowMap.autoUpdate = shadowMap.needsUpdate = renderer.autoClearDepth = false;
    renderer.setRenderTarget(this.sheet);
    renderer.render(this.scene, camera);
    renderer.setRenderTarget(null);
    renderer.autoClearDepth = autoClearDepth;
    shadowMap.autoUpdate = autoUpdate;
    shadowMap.needsUpdate = needsUpdate;
  }

  dispose() {
    this.sheet.dispose();
    this.moves.dispose();
    this.nobody.dispose();
    for (const m of [...this.sides, this.gapWay]) m.dispose();
    this.gapShape?.dispose();
    for (const suit of this.suits.values()) suit.dispose();
    this.suits.clear();
    for (const { twin } of this.small) (twin.material as THREE.Material).dispose();
    for (const { twin } of this.flocks) twin.geometry.dispose();
    this.flockWay?.dispose();
  }
}
