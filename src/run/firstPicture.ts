import * as THREE from 'three';
import type { CarModel } from '../render/carModel';
import { rouse, shadowKinds, takeLate } from '../render/late';
import type { Lens } from '../render/lens';
import type { Living } from '../render/living';
import { drawFresh } from '../render/pass';
import { meetPrograms } from '../render/send';

/**
 * Pre-compile all shader programs behind the loading screen (including initially hidden effects & LOD chunks)
 * so driving, skidding, crashing, or approaching distant groves never triggers mid-drive shader stalls.
 *
 * @param thrown what flies about once something breaks
 * @param gone whether the graphics are lost by now
 */
export async function drawFirst(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, { thrown, living, model, lens, gone }: {
  thrown: THREE.Object3D[]; living: Living; model: CarModel; lens?: Lens; gone: () => boolean;
}) {
  const hiddenDuringCompile: THREE.Object3D[] = [];
  scene.traverse((obj) => {
    if (!obj.visible) {
      hiddenDuringCompile.push(obj);
      obj.visible = true;
    }
  });
  // Nothing has been thrown yet, so there is nowhere for it to be in sight, and none of its buffers would be made
  const nowhere: THREE.Object3D[] = [];
  for (const thing of thrown) thing.traverse((o) => { if (o.frustumCulled) nowhere.push(o); });
  for (const o of nowhere) o.frustumCulled = false;
  const backstage = takeLate();
  scene.add(backstage);
  living.settle();
  if (!gone()) {
    model.glazing.warm(renderer);
    // Made for the target they will be used on
    lens?.warm();
    if (lens) renderer.setRenderTarget(lens.prepare());
    // Drivers that can, build the programs side by side while the page stays alive. Asking for one too early waits for it alone
    if (renderer.extensions.has('KHR_parallel_shader_compile')) await Promise.race([renderer.compileAsync(scene, camera), new Promise((r) => setTimeout(r, 20000))]);
    else renderer.compile(scene, camera);
    if (lens) renderer.setRenderTarget(lens.prepare());
    // Shadows have programs of their own, made at the first drawing. Not before this, or some would be made for looking at them as well
    backstage.add(shadowKinds());
    const rest = rouse(scene, renderer);
    renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
    rest();
    renderer.setRenderTarget(null);
    lens?.compile(camera);
    drawFresh(renderer);
    meetPrograms(renderer);
  }
  scene.remove(backstage);
  backstage.traverse((o) => { o.frustumCulled = true; });
  for (const o of nowhere) o.frustumCulled = true;
  for (let i = 0; i < hiddenDuringCompile.length; i++) hiddenDuringCompile[i].visible = false;
}
