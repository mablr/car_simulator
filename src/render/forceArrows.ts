import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle';

/** Tyre force arrows, 1 m = 4 kN. */
export class ForceArrows {
  readonly group = new THREE.Group();
  private readonly arrows: THREE.ArrowHelper[][] = [];
  private readonly vert = new THREE.Vector3();
  private readonly inPlane = new THREE.Vector3();

  constructor() {
    this.group.visible = false;
    for (let i = 0; i < 4; i++) {
      const pair = [0x3fa7ff, 0xffb020].map((c) => {
        const a = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 1, c, 0.15, 0.09);
        for (const part of [a.line, a.cone]) {
          const mat = part.material as THREE.Material;
          mat.depthTest = false;
          part.renderOrder = 10;
        }
        this.group.add(a);
        return a;
      });
      this.arrows.push(pair);
    }
  }

  update(car: Vehicle) {
    if (!this.group.visible) return;
    const wheels = car.wheels;
    const vert = this.vert;
    const inPlane = this.inPlane;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      vert.copy(w.normal).multiplyScalar(w.load);
      inPlane.copy(w.force).sub(vert);
      for (let k = 0; k < 2; k++) {
        const f = k === 0 ? vert : inPlane;
        const a = this.arrows[i][k];
        const len = f.length() / 4000;
        a.visible = len > 0.03;
        if (!a.visible) continue;
        a.position.copy(w.contact);
        a.setDirection(f.normalize());
        a.setLength(len, Math.min(0.15, len * 0.4), 0.09);
      }
    }
  }
}
