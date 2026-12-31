import * as THREE from 'three';
import { asset } from '../assets';
import { stream } from '../random';
import { CLIMATE } from '../render/climate';
import { TREE_FOCUS, WIND_TIME } from '../render/foliage';
import { chosenQuality, COST, isHandheld } from '../render/quality';
import { chainOnBeforeCompile } from '../render/shaders';

/**
 * People in the stands. Each is a card that turns towards the eye, with somebody on it who was modelled in the round and
 * drawn beforehand from the front and from the side (scripts/spectators.py): two triangles instead of hundreds, and still
 * faces, folds and hands. One draw call a stand. They get up, wave, and wrap up against the rain on the graphics card.
 */

/** In the picture: twenty who sit, and ten in taller cards, each from the front and then from the side */
export const SITTERS = 20, TALL = 10;
/** Of those who sit, one is a child, one wears a rucksack, and the last three wear capes. In the tall cards: whoever carries a flag, a cape, and the first of two under umbrellas */
const CHILD = 11, BRACES = 13, CAPE = 17, FLAG = SITTERS + 5, CAPE_UP = SITTERS + 7, UMBRELLA = SITTERS + 8;
/** How far each reaches to the left, right and up, dots: scripts/spectators.py says so when it is done */
const REACH = [
  19, 84, 134, 19, 84, 134, 20, 83, 135, 20, 81, 135, 21, 81, 135, 24, 80, 134, 19, 83, 135, 23, 81, 134, 20, 82, 134, 8, 84, 142,
  20, 82, 138, 26, 77, 107, 11, 90, 148, 22, 81, 136, 20, 82, 134, 18, 83, 134, 20, 82, 135, 15, 87, 136, 16, 86, 135, 15, 87, 135,
  6, 83, 134, 6, 86, 134, 8, 82, 135, 3, 79, 135, 10, 81, 135, 3, 78, 134, 4, 84, 135, 9, 83, 134, 12, 77, 134, 4, 83, 142,
  4, 82, 138, 15, 76, 107, 8, 86, 148, 9, 81, 136, 4, 84, 134, 6, 78, 134, 4, 88, 135, 7, 86, 136, 5, 86, 135, 6, 82, 135,
  11, 90, 205, 4, 100, 193, 9, 82, 196, 20, 83, 176, 20, 82, 176, 13, 83, 210, 8, 83, 177, 17, 88, 177, 2, 100, 168, 2, 100, 168,
  20, 74, 205, 14, 78, 193, 9, 68, 196, 13, 71, 176, 17, 67, 176, 19, 76, 210, 27, 75, 177, 23, 79, 177, 2, 100, 168, 2, 100, 168,
];
/** Bare heads, by who it is; everybody else wears a hat */
const BARE = new Set([0, 2, 3, 4, 9, 13, 15, 16, SITTERS + 1, SITTERS + 2, SITTERS + 4, UMBRELLA, UMBRELLA + 1]);
/** Long hair hides the shirt where it ends */
const LONG = new Set([2, 8, SITTERS + 2, UMBRELLA + 1]);

/** Somebody's seat: where the feet are, which way it looks, m and radians */
export interface Seat {
  x: number; y: number; z: number; yaw: number;
  /** No rain gets there */
  dry: boolean;
  /** Friends share a number, and often a team */
  party: number;
  /** Nobody sits before them: their legs show */
  clear?: boolean;
}

const linear = (hex: number) => new THREE.Color(hex);
/** What people wear to a race on a cool day: mostly dark, some light, few of them bright, and nothing that passes for skin */
const PLAIN = [0x1b2130, 0x15171b, 0x22262c, 0x2e3a4e, 0x34373b, 0x4a4f55, 0x6f7478, 0x9a9c9b, 0xc9c8c2, 0xe2e1dc, 0x3c4636, 0x59604a, 0x57584a, 0x84806c, 0x5d2e33, 0x7a3b3a, 0x3f5f7d, 0x7290a8, 0x8d6f86, 0xa3a89a].map(linear);
const TEAMS = [0x16223f, 0x1a2745, 0x1a2745, 0xc9712a, 0xc2662a, 0xb8703a, 0x9a2428, 0x8a2226, 0x2a7672, 0x1d4f38, 0x30558c, 0xb8963a].map(linear);
const TROUSERS = [0x222c40, 0x222c40, 0x2f3d57, 0x4a5a74, 0x17181b, 0x17181b, 0x2b2d30, 0x55524b, 0x877860, 0xa39a86].map(linear);
const HAIR = [0x17110d, 0x231812, 0x35241a, 0x4b3422, 0x6b4d31, 0x94734a, 0xb99c6b, 0x7d7a77, 0xb9b6b1].map(linear);
const CAPES = [0xb9bfc0, 0xa8b2b8, 0x34496a, 0xa08c48, 0x74383a, 0x3c5749, 0x8b9ca4, 0x3a4048, 0xaeb6ba, 0x7d8a90].map(linear);

/** One of each kind for everybody: cloth and skin; hair or hat, and who they are sitting down; trousers, and who they are standing up; second colour (0: none), how soon they get up, what they do in the rain (eight more: their legs show), and chance */
interface Looks { cloth: Uint8Array; head: Uint8Array; legs: Uint8Array; mood: Uint8Array }

/** Once on their feet, a few have their arms up, and most clap, film or just stand: cards 0 to 6 of the tall ones, those with a hat and those without */
const [HATTED, BARED] = [[0, 0, 3, 3, 3, 6, 6, 6], [1, 2, 2, 4, 4, 4]];

/** Of a few draws, the one whose double sits furthest off. @param of who the others are, in the last of four */
function apart(seats: readonly Seat[], i: number, of: Uint8Array, draw: () => number): number {
  const { x, y, z } = seats[i];
  let best = 0, far = -1;
  for (let tries = 0; tries < 6 && far < 4; tries++) {
    const who = draw();
    let gap = 4;
    // Two rows back, at most
    for (let j = i - 1; j >= 0 && j > i - 260; j--) if (of[j * 4 + 3] === who) gap = Math.min(gap, (seats[j].x - x) ** 2 + (seats[j].y - y) ** 2 + (seats[j].z - z) ** 2);
    if (gap > far) { far = gap; best = who; }
  }
  return best;
}

/** Who sits there, and in what. The same every time. */
function dress(seats: readonly Seat[], random: () => number): Looks {
  const looks: Looks = { cloth: new Uint8Array(seats.length * 4), head: new Uint8Array(seats.length * 4), legs: new Uint8Array(seats.length * 4), mood: new Uint8Array(seats.length * 4) };
  const pick = <T>(of: readonly T[]) => of[Math.floor(random() * of.length)];
  const c = new THREE.Color();
  /** The root of a colour, as eight bits are too few for dark ones */
  const put = (to: Uint8Array, i: number, colour: THREE.Color, vary: number, w: number) => {
    const tone = 1 + (random() - 0.5) * vary;
    to.set([c.copy(colour).r, c.g, c.b].map((v) => Math.min(255, Math.round(Math.sqrt(v * tone) * 255))), i * 4);
    to[i * 4 + 3] = w;
  };
  let party = -1, team: THREE.Color | undefined, keen = 0;
  seats.forEach((seat, i) => {
    if (seat.party !== party) {
      party = seat.party;
      team = random() < 0.4 ? pick(TEAMS) : undefined;
      keen = random() * 0.35;
    }
    const sit = apart(seats, i, looks.head, () => Math.floor(random() * CAPE));
    const bare = BARE.has(sit);
    // Hats stay on, and nobody's hair takes the colour of a hat as they get up
    const stand = apart(seats, i, looks.legs, () => bare ? SITTERS + pick(BARED) : random() < 0.065 ? FLAG : SITTERS + pick(HATTED));
    const cloth = team && random() < 0.5 ? team : random() < 0.07 ? pick(TEAMS) : pick(PLAIN);
    const dark = cloth.r + cloth.g + cloth.b < 0.7;
    const skin = random() ** 3;
    const hair = bare ? pick(HAIR) : random() < 0.45 ? cloth : random() < 0.3 && team ? team : pick(PLAIN);
    put(looks.cloth, i, cloth, 0.8, Math.round(skin * 255));
    put(looks.head, i, hair, 0.4, sit);
    put(looks.legs, i, pick(TROUSERS), 0.5, stand);
    // Not everybody has something printed on them: 0 is as the rest of the cloth
    const second = LONG.has(sit) ? 40 : sit !== BRACES && random() < 0.5 ? 0 : dark ? 150 + random() * 90 : 30 + random() * 90;
    // Under a roof most stay as they are
    const wrap = random() < (seat.dry ? 0.12 : 0.62) ? 1 + Math.floor(random() * 3) : !seat.dry && random() < 0.72 ? 4 + (bare ? Math.floor(random() * 2) : 0) : 0;
    // On its feet the child would be a grown-up: it stays where it is
    const rises = keen + random() * 0.65;
    looks.mood.set([second, sit === CHILD ? 255 : Math.min(255, rises * 255), wrap + (seat.clear ? 8 : 0), random() * 255], i * 4);
  });
  return looks;
}

const PALETTE = (name: string, of: readonly THREE.Color[]) => `const vec3 ${name}[ ${of.length} ] = vec3[ ${of.length} ]( ${of.map((k) => `vec3( ${k.r.toFixed(4)}, ${k.g.toFixed(4)}, ${k.b.toFixed(4)} )`).join(', ')} );`;

const VARYINGS = /* glsl */ `
flat varying vec4 vFanCloth, vFanHead, vFanLegs, vFanZones;
flat varying vec3 vFanTop, vFanSkin;
varying vec4 vFanAt;`;

const POSE = /* glsl */ `
attribute vec4 aCloth, aHead, aLegs, aMood;
uniform float uFanClock, uFanRain;
uniform vec4 uFanCar;
uniform vec3 uFanReach[ ${REACH.length / 3} ];
${PALETTE('FAN_CAPES', CAPES)}
${VARYINGS}`;

/** Before anything else in the vertex shader: who it is right now, where the card stands, and which part of the picture is on it */
const STAND_UP = /* glsl */ `
vec3 fanAt, fanFace;
vec2 fanUv;
{
	vec3 home = instanceMatrix[ 3 ].xyz;
	float own = aMood.y / 255.0, other = aMood.w / 256.0;
	float cheer = 1.0 - smoothstep( 16.0, 95.0, distance( home.xz, uFanCar.xy ) );
	float up = smoothstep( own - 0.05, own + 0.05, 0.05 + 0.45 * cheer );
	float clock = uFanClock + other * 40.0;
	int who = int( aHead.w );
	float lift = 0.0;
	int wrap = int( aMood.z ) & 7;
	bool wrapped = wrap > 0 && uFanRain > 0.1 + 0.3 * other;
	if ( wrapped && wrap > 3 ) who = ${UMBRELLA} - 4 + wrap;
	else if ( up > 0.0 ) {
		// The head starts where it was: whoever gets up rises out of the row before them
		who = wrapped ? ${CAPE_UP} : int( aLegs.w );
		lift = ( up - 1.0 ) * 0.42;
	} else if ( wrapped ) who = ${CAPE - 1} + wrap;
	bool tall = who >= ${SITTERS}, brolly = who >= ${UMBRELLA}, sits = ! tall || brolly;

	vec3 toEye = cameraPosition - home;
	vec3 seen = toEye * mat3( instanceMatrix );
	float flat2 = max( length( toEye.xz ), 0.01 );
	// Everyone turns at an angle of their own, so that a stand never turns as one
	bool aside = abs( atan( seen.x, seen.z ) ) > 0.44 + ( other - 0.5 ) * 0.24;
	float turned = aside ? ( seen.x < 0.0 ? - 1.0 : 1.0 ) : ( fract( other * 7.0 ) < 0.5 ? - 1.0 : 1.0 );
	int cell = tall ? ${SITTERS * 2 - SITTERS} + who + ( aside ? ${TALL} : 0 ) : who + ( aside ? ${SITTERS} : 0 );
	vec3 reach = uFanReach[ cell ];
	// Those in front, or the wall before the first row, hide the legs of those behind, but not from above, and near by there are gaps
	float low = aMood.z > 7.5 || flat2 < 45.0 || seen.y > 0.4 * flat2 ? 0.0 : seen.y > 0.05 * flat2 ? 25.0 : 42.0;
	// Where trousers end, hair begins, and what is held overhead
	vFanZones = sits ? vec4( 0.63, 1.05, brolly ? 1.385 : 9.0, 1.12 ) : vec4( 1.05, 1.42, who == ${FLAG} ? 1.83 : 9.0, 1.56 );
	// The child is smaller
	if ( who == ${CHILD} ) vFanZones.xy = vec2( 0.54, 0.88 );
	bool cheers = who == 9 || who == 12 || ( who >= ${SITTERS} && who < ${SITTERS + 3} ) || who == ${FLAG};
	// Arms that wave need more of the card than those that are still
	float wave = cheers ? 0.1 + 0.25 * cheer : 0.0;
	reach.xy += vec2( - 1.0, 1.0 ) * wave * max( reach.z - vFanZones.w * 100.0, 0.0 );
	// Mirrored, a card would show its back: its corners change sides as well
	vec2 dots = vec2( mix( reach.x, reach.y, turned < 0.0 ? 1.0 - position.x : position.x ), mix( low, reach.z, position.y ) );
	int row = tall ? ( cell - ${SITTERS * 2} ) / 10 + 4 : cell / 10;
	float top = tall ? 600.0 + 212.0 * float( row - 4 ) : 150.0 * float( row ), high = tall ? 212.0 : 150.0;
	fanUv = vec2( float( cell % 10 ) * 102.4 + dots.x, 1024.0 - top - high + dots.y ) / 1024.0;

	vec2 at = vec2( dots.x - 51.2, dots.y ) * 0.01;
	float swing = sin( clock * ( 1.0 + other * 0.7 ) ) * ( 0.012 + 0.03 * cheer * up );
	// Whoever sits shows no shirt between their legs
	vFanAt = vec4( at, sin( clock * ( 5.0 + 3.0 * other ) ) * wave, sits && ( ! wrapped || brolly ) ? 0.56 : - 1.0 );
	at.x = at.x * turned + max( at.y - 0.4, 0.0 ) * swing;
	at.y += lift + ( sits ? 0.0 : 0.045 * cheer * abs( sin( clock * ( 3.5 + 2.0 * other ) ) ) );
	fanFace = vec3( toEye.x, 0.0, toEye.z ) / flat2;
	// A little before the bench, or that would cut through their knees
	vec3 world = home + ( fanFace.zyx * vec3( 1.0, 0.0, - 1.0 ) * at.x + vec3( 0.0, at.y, 0.0 ) ) * length( instanceMatrix[ 1 ].xyz ) + fanFace * 0.24;
	float size2 = dot( instanceMatrix[ 1 ].xyz, instanceMatrix[ 1 ].xyz );
	fanAt = ( world - home ) * mat3( instanceMatrix ) / size2;

	// Too far off to be told apart, they become one mass and do not flicker
	float mass = smoothstep( 170.0, 520.0, flat2 ) * 0.72;
	vec3 cloth = aCloth.rgb / 255.0, head = aHead.rgb / 255.0, legs = aLegs.rgb / 255.0;
	cloth *= cloth;
	vec3 cape = FAN_CAPES[ int( own * ${CAPES.length}.0 + other * 3.0 ) % ${CAPES.length} ] * ( 0.7 + 0.3 * other );
	if ( wrapped && ! brolly ) cloth = cape;
	vFanTop = brolly ? ( other < 0.45 ? vec3( 0.012, 0.013, 0.018 ) : cape * 0.8 ) : cloth;
	vFanCloth = vec4( mix( cloth, vec3( 0.13, 0.115, 0.115 ), mass ), aMood.x * aMood.x / 65025.0 );
	// A thin cape is smoother than cloth
	vFanHead = vec4( mix( head * head, vec3( 0.12, 0.1, 0.09 ), mass ), who == ${CAPE_UP} ? turned * 0.55 : turned );
	vFanLegs = vec4( legs * legs, who == ${FLAG} ? 1.0 + step( 0.45, other ) + step( 0.7, other ) + ( aside ? 0.5 : 0.0 ) : 0.0 );
	vFanSkin = mix( vec3( 0.6, 0.345, 0.24 ), vec3( 0.12, 0.052, 0.03 ), aCloth.w / 255.0 );
}`;

const PAINT = /* glsl */ `
vec2 fanSpot = vMapUv;
float fanWave = vFanAt.z * max( vFanAt.y - vFanZones.w, 0.0 );
fanSpot.x += fanWave * 0.0977;
vec3 fanKinds = texture2D( map, fanSpot ).rgb;
// Not the hands of whoever is next in the picture
float fanCover = abs( vFanAt.x + fanWave ) > 0.505 ? 0.0 : fanKinds.r + fanKinds.g + fanKinds.b;
float fanEdge = fwidth( fanCover );
if ( fanCover < 0.06 ) discard;
{
	float y = vFanAt.y;
	vec3 other = y < vFanZones.x ? vFanLegs.rgb : y < vFanZones.y ? ( vFanCloth.w > 0.0 ? vec3( vFanCloth.w ) : vFanCloth.rgb ) : vFanHead.rgb;
	vec3 cloth = y < vFanAt.w ? vFanLegs.rgb : y < vFanZones.z ? vFanCloth.rgb : vFanTop;
	if ( vFanLegs.w > 0.5 && y > vFanZones.z ) {
		// Belgian, Dutch, or a team's
		float along = ( vFanAt.x + 0.22 ) / ( fract( vFanLegs.w ) > 0.25 ? 0.33 : 0.48 );
		if ( vFanLegs.w < 2.0 ) cloth = along < 0.333 ? vec3( 0.012 ) : along < 0.667 ? vec3( 0.82, 0.55, 0.03 ) : vec3( 0.6, 0.02, 0.03 );
		else if ( vFanLegs.w < 3.0 ) cloth = y > 2.0 ? vec3( 0.42, 0.02, 0.03 ) : y > 1.92 ? vec3( 0.75 ) : vec3( 0.02, 0.06, 0.25 );
	}
	diffuseColor.rgb *= ( fanKinds.r * cloth + fanKinds.g * other + fanKinds.b * vFanSkin ) / fanCover;
}
vec3 fanShape = texture2D( alphaMap, fanSpot ).rgb;
// Folds, faces, and the dark between people: worked out in the round, among others
diffuseColor.rgb *= fanShape.b * 1.25;`;

/** As much of a dot is covered as the person covers: no crawling edges near by, no thinning out far off */
const COVER = /* glsl */ `
#ifdef ALPHA_TO_COVERAGE
	diffuseColor.a = clamp( ( fanCover - 0.5 ) / max( fanEdge, 0.02 ) + 0.5, 0.0, 1.0 );
	if ( diffuseColor.a < 0.03 ) discard;
#else
	if ( fanCover * ( 1.0 + 0.5 * min( fanEdge, 1.0 ) ) < 0.45 ) discard;
	diffuseColor.a = 1.0;
#endif`;

const ROUND = /* glsl */ `
{
	vec2 slope = fanShape.rg * 2.0 - 1.0;
	vec3 upward = viewMatrix[ 1 ].xyz;
	normal = normalize( cross( upward, normal ) * slope.x * vFanHead.w + upward * slope.y + normal * sqrt( max( 1.0 - dot( slope, slope ), 0.02 ) ) );
}`;

/** Two pictures for everybody, there from the start and filled in once they have arrived */
function pictures() {
  const size = COST[chosenQuality()].photos;
  const [map, relief] = ['people.avif', 'people.nr.avif'].map((file) => {
    const t = new THREE.Texture();
    t.colorSpace = THREE.NoColorSpace;
    t.anisotropy = 4;
    if (typeof Image !== 'undefined') {
      const image = new Image();
      image.src = asset(`textures/${size}/${file}`);
      // Without it the benches stay empty
      image.decode?.().then(() => { t.image = image; t.needsUpdate = true; }, () => {});
    }
    return t;
  });
  return { map, relief };
}

export function spectatorMaterial() {
  const { map, relief } = pictures();
  // On a phone nothing is looked at more than once a dot, and what is half covered would have to be blended
  const material = new THREE.MeshStandardMaterial({ map, alphaMap: relief, roughness: 0.88, alphaTest: 0.45, alphaToCoverage: !isHandheld() });
  const reach = { value: Array.from({ length: REACH.length / 3 }, (_, i) => new THREE.Vector3().fromArray(REACH, i * 3)) };
  return chainOnBeforeCompile(material, 'spectators', (shader) => {
    shader.uniforms.uFanClock = WIND_TIME;
    shader.uniforms.uFanCar = TREE_FOCUS;
    shader.uniforms.uFanRain = CLIMATE.uRain;
    shader.uniforms.uFanReach = reach;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${POSE}`)
      .replace('#include <uv_vertex>', `${STAND_UP}\nvMapUv = fanUv;\nvAlphaMapUv = fanUv;`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = fanFace * mat3( instanceMatrix );')
      .replace('#include <begin_vertex>', 'vec3 transformed = fanAt;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${VARYINGS}`)
      .replace('#include <map_fragment>', PAINT)
      .replace('#include <alphamap_fragment>', '')
      .replace('#include <alphatest_fragment>', COVER)
      .replace('#include <normal_fragment_maps>', ROUND);
  });
}

/** Everybody in the stands: a draw call for each stand in view, and no work for the processor from one picture to the next */
export class Audience {
  readonly group = new THREE.Group();
  readonly material = spectatorMaterial();
  private readonly card = new THREE.PlaneGeometry(1, 1).translate(0.5, 0.5, 0);
  private readonly stands: { mesh: THREE.InstancedMesh; at: THREE.Vector3; radius: number }[] = [];

  /** @param stands the seats taken in each, from the front row up: whoever is hidden is then not drawn first. @param seen from how far, m */
  constructor(stands: readonly (readonly Seat[])[], private readonly seen: number) {
    const random = stream('spectators');
    this.card.computeBoundingBox();
    this.card.computeBoundingSphere();
    const place = new THREE.Matrix4(), at = new THREE.Vector3(), turn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), size = new THREE.Vector3(), box = new THREE.Box3();
    for (const seats of stands) {
      if (!seats.length) continue;
      const geometry = new THREE.BufferGeometry().setIndex(this.card.index);
      for (const [name, a] of Object.entries(this.card.attributes)) geometry.setAttribute(name, a);
      geometry.boundingBox = this.card.boundingBox;
      geometry.boundingSphere = this.card.boundingSphere;
      const { cloth, head, legs, mood } = dress(seats, random);
      for (const [name, array] of [['aCloth', cloth], ['aHead', head], ['aLegs', legs], ['aMood', mood]] as const) geometry.setAttribute(name, new THREE.InstancedBufferAttribute(array, 4));
      const mesh = new THREE.InstancedMesh(geometry, this.material, seats.length);
      mesh.name = 'spa-crowd';
      box.makeEmpty();
      seats.forEach((s, i) => {
        const tall = 0.94 + random() * 0.11;
        mesh.setMatrixAt(i, place.compose(at.set(s.x, s.y, s.z), turn.setFromAxisAngle(up, s.yaw), size.setScalar(tall)));
        box.expandByPoint(at);
      });
      box.min.y -= 0.5;
      box.max.y += 2.4;
      mesh.boundingSphere = box.expandByScalar(0.8).getBoundingSphere(new THREE.Sphere());
      mesh.boundingBox = box.clone();
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.stands.push({ mesh, at: mesh.boundingSphere.center, radius: mesh.boundingSphere.radius });
    }
  }

  /** The car is here */
  look(x: number, z: number) {
    for (const { mesh, at, radius } of this.stands) mesh.visible = (at.x - x) ** 2 + (at.z - z) ** 2 < (this.seen + radius) ** 2;
  }

  dispose() {
    for (const { mesh } of this.stands) { mesh.geometry.dispose(); mesh.dispose(); }
    this.card.dispose();
    this.material.map?.dispose();
    this.material.alphaMap?.dispose();
    this.material.dispose();
  }
}
