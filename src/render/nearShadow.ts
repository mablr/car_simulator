import * as THREE from 'three';

/**
 * A second, much finer shadow around the car. One wide shadow map has to cover two hundred metres,
 * which leaves about ten centimetres to a dot. This one covers a few metres, at one or two centimetres.
 * It hangs on a lamp that gives no light itself; the sun's shader reads it where it reaches.
 */
const REACH = 15;

/**
 * The car throws its shadow into the fine map only. The wide one is renewed every few metres, so there the
 * car's shadow would stay behind on the road, and the car would be drawn for nothing.
 */
export const CAR_LAYER = 1;
/** Nothing is on this one: three.js only heeds the layers of a lamp that has more than the first */
const SPARE_LAYER = 2;

const CALL = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';

export function installNearShadow() {
  const stock = THREE.ShaderChunk.lights_fragment_begin;
  if (stock.includes('nearEdge')) return;
  if (!stock.includes(CALL)) throw new Error('three.js changed how it reads shadows');
  const patched = stock.replace(CALL, /* glsl */ `
		#if NUM_DIR_LIGHT_SHADOWS > 1
		#if UNROLLED_LOOP_INDEX == 0
		// What faces away from the sun is dark anyway
		if ( receiveShadow && dot( geometryNormal, directLight.direction ) > 0.0 ) {
			vec3 nearAt = vDirectionalShadowCoord[ 1 ].xyz;
			vec2 nearOff = abs( nearAt.xy - 0.5 );
			float nearEdge = 1.0 - smoothstep( 0.42, 0.5, max( nearOff.x, nearOff.y ) );
			float lit = 1.0;
			if ( nearEdge < 1.0 ) lit = getShadow( directionalShadowMap[ 0 ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ 0 ] );
			if ( nearEdge > 0.0 ) {
				DirectionalLightShadow nearShadow = directionalLightShadows[ 1 ];
				lit = mix( lit, getShadow( directionalShadowMap[ 1 ], nearShadow.shadowMapSize, nearShadow.shadowIntensity, nearShadow.shadowBias, nearShadow.shadowRadius, vDirectionalShadowCoord[ 1 ] ), nearEdge );
			}
			directLight.color *= lit;
		}
		#endif
		#else
		${CALL}
		#endif`);
  // The second lamp only carries the shadow: no light to work out
  const at = patched.indexOf('RE_Direct(', patched.indexOf('nearEdge'));
  const end = patched.indexOf(';', at) + 1;
  THREE.ShaderChunk.lights_fragment_begin = `${patched.slice(0, at)}
		#if NUM_DIR_LIGHT_SHADOWS < 2 || UNROLLED_LOOP_INDEX == 0
		${patched.slice(at, end)}
		#endif
${patched.slice(end)}`;
}

export class NearShadow {
  readonly light = new THREE.DirectionalLight(0x000000, 0);
  private readonly turn = new THREE.Quaternion();
  private readonly back = new THREE.Quaternion();
  private readonly nextAt = new THREE.Vector3();
  private readonly prevAt = new THREE.Vector3(NaN, NaN, NaN);
  private readonly texel: number;
  private readonly reachDist: number;

  constructor(sun: THREE.DirectionalLight, private readonly direction: THREE.Vector3, distance: number, size: number) {
    this.texel = (2 * REACH) / size;
    // Keep the near shadow camera close along the sun ray (<= 110 m sunward = 70 m+ vertical clearance)
    // so far drops from 480 m -> 150 m: 3x tighter frustum culling & 3x higher depth precision!
    this.reachDist = Math.min(distance, 110);
    sun.shadow.camera.layers.enable(SPARE_LAYER);
    const { shadow } = this.light;
    shadow.camera.layers.enable(CAR_LAYER);
    this.light.castShadow = true;
    shadow.mapSize.setScalar(size);
    shadow.intensity = sun.shadow.intensity;
    shadow.radius = 1.6;
    shadow.bias = -0.0001;
    shadow.normalBias = 0.018;
    const c = shadow.camera;
    c.left = c.bottom = -REACH;
    c.right = c.top = REACH;
    c.near = 1;
    c.far = Math.min(distance * 2, this.reachDist + 40);
    c.updateProjectionMatrix();
    this.aim();
  }

  /** The sun has moved */
  aim() {
    this.turn.setFromRotationMatrix(new THREE.Matrix4().lookAt(this.direction, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)));
    this.back.copy(this.turn).invert();
    this.prevAt.setScalar(NaN);
  }

  /**
   * Around the car and a little ahead of it, moving in whole dots so edges do not crawl.
   * @returns true if the texel-snapped target position changed (zero allocations).
   */
  update(car: THREE.Vector3, ahead?: THREE.Vector3): boolean {
    const at = this.nextAt.copy(car);
    if (ahead) at.addScaledVector(ahead, REACH * 0.45);
    at.applyQuaternion(this.back);
    at.x = Math.round(at.x / this.texel) * this.texel;
    at.y = Math.round(at.y / this.texel) * this.texel;
    at.applyQuaternion(this.turn);
    if (at.distanceToSquared(this.prevAt) <= 1e-8) return false;
    this.prevAt.copy(at);
    this.light.target.position.copy(at);
    this.light.position.copy(at).addScaledVector(this.direction, this.reachDist);
    return true;
  }
}
