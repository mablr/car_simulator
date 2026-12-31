import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';
import { type Cabin, CABIN, lightCabin, touchMap } from './cabin';
import type { Daylight } from './climate';
import type { CarModel } from './carModel';
import { Mirrors, type Sea } from './mirrors';
import type { Cost } from './quality';
import { visorPane, WetScreen } from './wipers';

/** No camera looks at this one */
const NOWHERE = 30;

/** All that is only there for whoever sits in the car: the light in the cabin, the glass in front and the mirrors */
export class Cockpit {
  readonly screen: WetScreen;
  readonly mirrors: Mirrors;
  private readonly cabin?: Cabin;
  private readonly parts: THREE.Mesh[] = [];
  /** Bodywork below the windows that casts no shadow of its own: lamps, liners and trim nobody can see from the seat */
  private readonly below: { part: THREE.Object3D; layers: number }[] = [];
  private seated = false;
  /** No roof: rain falls on the visor */
  private readonly open: boolean;
  /** How long until water on the glass is looked after again, while nobody looks through it, s */
  private rest = 0;

  /** @param sheet the picture before it is developed. None on Low. */
  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly car: Vehicle, private readonly model: CarModel, private readonly sun: THREE.DirectionalLight, cost: Pick<Cost, 'reflections' | 'fineSurroundings' | 'nearShadow'>, private readonly sheet?: THREE.WebGLRenderTarget) {
    const { group } = model.interior;
    this.cabin = group.userData.cabin as Cabin | undefined;
    this.open = !!this.cabin && !this.cabin.panes.length;
    this.screen = new WetScreen(this.open ? visorPane() : model.glazing.panes[0], renderer, sheet?.texture, cost.nearShadow >= 1024 && !this.open ? 1024 : 512, this.open);
    if (this.open && this.screen.mesh) {
      const { mesh } = this.screen;
      mesh.frustumCulled = false;
      mesh.matrixWorldAutoUpdate = false;
      mesh.material.depthTest = false;
      mesh.renderOrder = 60;
      model.interior.group.add(mesh);
    }
    this.mirrors = new Mirrors(renderer, model.root, group, model.eye, !!this.cabin?.panes.length, touchMap(), !!sheet && cost.reflections > 0);
    // The visor stays the last of all
    group.traverse((o) => { if ((o as THREE.Mesh).isMesh && o !== this.screen.mesh) this.parts.push(o as THREE.Mesh); });
    if (this.open || !this.cabin) return;
    const { sill } = this.cabin.plan, into = new THREE.Matrix4(), box = new THREE.Box3();
    model.root.updateMatrixWorld(true);
    into.copy(group.matrixWorld).invert();
    const look = (o: THREE.Object3D) => {
      if (o === group) return;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && !mesh.castShadow && !(mesh as THREE.InstancedMesh).isInstancedMesh && box.setFromObject(mesh).applyMatrix4(into).max.y < sill + 0.1) this.below.push({ part: mesh, layers: mesh.layers.mask });
      o.children.forEach(look);
    };
    look(model.body);
  }

  /** With each frame, once the car and the camera stand where they will be seen. @param rain what comes down or is thrown at the car, 0 to 1 */
  update(dt: number, rain: number, inside: boolean, light: Daylight, camera: THREE.Camera) {
    const { cabin, model, renderer, screen, sheet } = this;
    if (this.seated !== inside) {
      this.seated = inside;
      // First of all: then nothing is worked out for the road under the dashboard or the sky behind the roof
      for (const m of this.parts) m.renderOrder = inside ? -5 : 0;
      for (const { part, layers } of this.below) {
        if (inside) part.layers.set(NOWHERE);
        else part.layers.mask = layers;
      }
    }
    model.interior.group.updateWorldMatrix(true, false);
    if (cabin) lightCabin(cabin, model.interior.group, this.sun, light, renderer.toneMappingExposure);
    screen.light(light.sun, light.power);
    if (this.open && screen.mesh) {
      camera.updateMatrixWorld();
      screen.mesh.matrixWorld.copy(camera.matrixWorld);
    }
    if (sheet) screen.size(sheet.width, sheet.height);
    screen.swing(dt, rain);
    this.rest += dt;
    if (!inside && this.rest < 0.05) return;
    screen.update(Math.min(this.rest, 0.1), rain, this.car, inside);
    this.rest = 0;
  }

  /** Before the picture. @param without what is of no use in a mirror. @param level see `Thrift`. @param water shows in a mirror all the same */
  reflect(scene: THREE.Scene, camera: THREE.PerspectiveCamera, without: readonly THREE.Object3D[], level: number, water?: Sea) {
    this.mirrors.update(scene, camera, this.seated, level < 1, without, water);
  }

  dispose() {
    this.screen.dispose();
    this.mirrors.dispose();
    CABIN.uCabinShade.value = null;
  }
}
