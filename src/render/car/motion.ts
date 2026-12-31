import * as THREE from 'three';
import { smoothstep } from '../../physics/util';
import type { Vehicle } from '../../physics/vehicle';
import { chainOnBeforeCompile, copyMaterial } from '../shaders';
import { pick } from '../pick';

/** The shade a car leaves on the road right beneath it */
export class ContactShade {
  private opacity: number;

  /** 1 for each wheel that has gone, and with it the dark spot under it */
  private readonly gone = { value: new THREE.Vector4() };

  /** @param axles half track, place along the shade, and half size of a wheel's spot, front and rear; only for a car that can lose wheels */
  constructor(readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>, readonly lift: number, readonly maxY: number, readonly base: number, axles?: [THREE.Vector4, THREE.Vector4]) {
    this.opacity = base;
    if (!axles) return;
    chainOnBeforeCompile(mesh.material, 'wheel-spots', (shader) => {
      Object.assign(shader.uniforms, { uGoneWheels: this.gone, uWheelSpots: { value: axles } });
      shader.vertexShader = `varying vec2 vShadeAt;\n${shader.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\n	vShadeAt = position.xz;');
      shader.fragmentShader = `uniform vec4 uGoneWheels, uWheelSpots[ 2 ];\nvarying vec2 vShadeAt;\n${shader.fragmentShader}`.replace('#include <map_fragment>', /* glsl */ `#include <map_fragment>
	for ( int i = 0; i < 4; i ++ ) {
		vec4 spot = i < 2 ? uWheelSpots[ 0 ] : uWheelSpots[ 1 ];
		vec2 off = ( vShadeAt - vec2( ( i & 1 ) == 0 ? spot.x : - spot.x, spot.y ) ) / spot.zw;
		diffuseColor.a *= 1.0 - ${pick('uGoneWheels', 'i', 4)} * 0.9 * ( 1.0 - smoothstep( 0.35, 1.1, length( off ) ) );
	}`);
    });
  }

  /** @param bottom height of the wheels' lowest points on the car, m. @param grounded how many wheels stand on something */
  follow(car: Vehicle, bottom: number, grounded: number) {
    const { mesh, base } = this, { wheels } = car.damage;
    this.gone.value.set(+wheels[0].lost, +wheels[1].lost, +wheels[2].lost, +wheels[3].lost);
    mesh.position.y = Math.min(bottom + this.lift, -car.spec.cgHeight + this.maxY);
    const q = car.orientation;
    const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
    const target = smoothstep(0.35, 0.85, upY) * (grounded > 0 ? 0.25 + 0.75 * (grounded / 4) : 0) * base;
    this.opacity += (target - this.opacity) * (target > this.opacity ? 0.28 : 0.16);
    mesh.material.opacity = this.opacity;
    mesh.visible = this.opacity > 0.01;
  }
}

/** Whether the red light at the back of a racing car is lit in this moment, 0..1: four times a second for as long as it rains */
export const rainLight = (car: Vehicle) => (car.wet > 0.3 ? (performance.now() % 250 < 140 ? 1 : 0.15) : 0);

/** Rain light and side lights of a Formula 1 car: they flash in the wet, and while it recovers energy without braking */
export function f1Lights(car: Vehicle, brake: number, lampsOn: boolean): [rain: number, sides: number] {
  const braking = smoothstep(0, 0.1, brake);
  if (braking > 0.05) return [0.8 + 2.8 * braking, 0.6 + 2.4 * braking];
  if (car.speed > 25 && car.acceleration.z < -6) {
    const blink = Math.sin(performance.now() * 0.025) > 0 ? 1 : 0.2;
    return [0.35 + 2.2 * blink, 0.25 + 1.8 * blink];
  }
  const wet = rainLight(car);
  if (wet > 0) return [0.4 + 2.6 * wet, lampsOn ? 1.1 : 0.35];
  return lampsOn ? [1.4, 1.1] : [0.45, 0.35];
}

/** Iron and carbon start to show a dull red here, °C, and are bright orange there */
const GLOWS = 480;
const BRIGHT = 1050;
const DULL = new THREE.Color(0xc01800);
const HOT = new THREE.Color(0xff7a24);

/** How brightly a disc of this many °C glows, 0 to 1. What glows grows much faster than the heat. */
export function discGlow(celsius: number) {
  const t = Math.min(1, Math.max(0, (celsius - GLOWS) / (BRIGHT - GLOWS)));
  return t * t * (0.35 + 0.65 * t);
}

/**
 * Discs that glow. Each by its own temperature where the car knows it (`brakes.temperature`); where it
 * does not, all alike, by how hard the car has been braking.
 */
export class BrakeGlow {
  private heat = 0;
  private own?: THREE.MeshStandardMaterial[];

  /** @param discs of each wheel. @param full emissive strength of a disc as hot as they get. @param guess whether to make it up for a car that has no temperatures */
  constructor(private readonly discs: (THREE.Mesh | undefined)[], private readonly shared: THREE.MeshStandardMaterial, private readonly full: number, private readonly fastAt: number, private readonly guess = true) {}

  update(car: Vehicle, brake: number) {
    const brakeHeat: ArrayLike<number> | undefined = car.brakes?.temperature;
    if (brakeHeat && brakeHeat.length >= this.discs.length) {
      this.own ??= this.discs.map((disc) => {
        const material = copyMaterial(this.shared);
        if (disc) disc.material = material;
        return material;
      });
      for (let i = 0; i < this.own.length; i++) {
        const glow = discGlow(Number.isFinite(brakeHeat[i]) ? brakeHeat[i] : 0);
        this.own[i].emissive.lerpColors(DULL, HOT, glow);
        this.own[i].emissiveIntensity = glow * this.full;
      }
    } else if (this.guess) {
      const load = smoothstep(0.08, 0.9, brake) * smoothstep(4, this.fastAt, car.speed);
      this.heat += (load - this.heat) * (load > this.heat ? (this.fastAt > 40 ? 0.22 : 0.14) : 0.025);
      this.shared.emissiveIntensity = smoothstep(0.14, 0.92, this.heat) * this.full;
    }
  }

  dispose() {
    this.own?.forEach((m) => m.dispose());
  }
}
