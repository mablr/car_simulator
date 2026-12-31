import * as THREE from 'three';

/**
 * What is in sight at the start is asked for as soon as it stands, while the car and everything else is still being built.
 *
 * Programs take longer than anything else of the loading, and they are made elsewhere: by the driver, or by another process.
 * Asked for last, the page would wait for them with nothing left to do. Most drivers finish a program only once something is
 * drawn with it, so the map is drawn as well, but not before every program is there: asking for one too early waits for it.
 */
export class Early {
  private programs?: THREE.WebGLProgram[];

  /** @param target where the pictures will go later, as programs and pipelines are made for it */
  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly scene: THREE.Scene, private readonly camera: THREE.Camera, private readonly target: () => THREE.WebGLRenderTarget | null) {
    this.on(() => { renderer.compile(scene, camera); });
    this.programs = [...(renderer.info.programs ?? [])] as THREE.WebGLProgram[];
  }

  /** Between two pieces of work. Asks the driver no more than whether it is done. */
  look(): boolean {
    const { renderer, scene, camera, programs } = this;
    if (!programs || !programs.every((p) => (p as THREE.WebGLProgram & { isReady(): boolean }).isReady())) return false;
    this.programs = undefined;
    // Without the car there is no use in shadows
    const { shadowMap } = renderer, { autoUpdate, needsUpdate } = shadowMap;
    shadowMap.autoUpdate = shadowMap.needsUpdate = false;
    this.on(() => { renderer.render(scene, camera); });
    Object.assign(shadowMap, { autoUpdate, needsUpdate });
    return true;
  }

  private on(what: () => void) {
    const { renderer } = this, before = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target());
    what();
    renderer.setRenderTarget(before);
  }
}

/** Some way behind whoever stands there, as a rule */
export function seenFrom({ x, z, heading }: { x: number; z: number; heading: number }, high = 0): THREE.PerspectiveCamera {
  const eye = new THREE.PerspectiveCamera(58, 16 / 9, 0.1, 10000);
  const [ahead, aside] = [Math.cos(heading), Math.sin(heading)];
  eye.position.set(x - aside * 6, high + 2.2, z - ahead * 6);
  eye.lookAt(x + aside * 20, high + 1, z + ahead * 20);
  eye.updateMatrixWorld();
  return eye;
}
