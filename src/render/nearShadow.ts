import * as THREE from 'three';

/**
 * A second, much finer shadow around the car. One wide shadow map has to cover two hundred metres,
 * which leaves about ten centimetres to a dot. This one covers a few metres, at one or two centimetres.
 * It hangs on a lamp that gives no light itself; the sun's shader reads it where it reaches.
 */
const REACH = 15;

const CALL = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';

export function installNearShadow() {
  const stock = THREE.ShaderChunk.lights_fragment_begin;
  if (stock.includes('nearEdge')) return;
  if (!stock.includes(CALL)) throw new Error('three.js changed how it reads shadows');
  const patched = stock.replace(CALL, /* glsl */ `
		#if NUM_DIR_LIGHT_SHADOWS > 1
		#if UNROLLED_LOOP_INDEX == 0
		if ( receiveShadow ) {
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
  private readonly texel: number;

  constructor(sun: THREE.DirectionalLight, private readonly direction: THREE.Vector3, private readonly distance: number, size: number) {
    this.texel = (2 * REACH) / size;
    const { shadow } = this.light;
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
    c.far = distance * 2;
    c.updateProjectionMatrix();
    this.turn.setFromRotationMatrix(new THREE.Matrix4().lookAt(direction, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)));
    this.back.copy(this.turn).invert();
  }

  /** Around the car and a little ahead of it, moving in whole dots so edges do not crawl */
  update(car: THREE.Vector3, ahead?: THREE.Vector3) {
    const at = this.light.target.position.copy(car);
    if (ahead) at.addScaledVector(ahead, REACH * 0.45);
    at.applyQuaternion(this.back);
    at.x = Math.round(at.x / this.texel) * this.texel;
    at.y = Math.round(at.y / this.texel) * this.texel;
    at.applyQuaternion(this.turn);
    this.light.position.copy(at).addScaledVector(this.direction, this.distance);
  }
}
