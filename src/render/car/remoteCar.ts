import * as THREE from 'three';
import { CAR_SPECS, type F1CarId } from '../../physics/carSpec';
import { FLAT } from '../../physics/ground';
import { Vehicle } from '../../physics/vehicle';
import { CarModel } from '../carModel';
import type { SuspensionArms } from '../suspensionArms';
import { copyMaterial } from '../shaders';
import { spins } from '../movers';
import { BrakeGlow, ContactShade, f1Lights } from './motion';

/** Beyond this far away, m, a car is drawn from fewer pieces and triangles; it gets them back a little closer */
const FAR = 75;
const NEAR = 65;
/** Points of the distant shape are gathered on a grid this wide, m: less than a pixel at that distance */
const CELL = 0.06;
/** Pieces smaller than this radius, m, are left out of the distant shape */
const SPECK = 0.17;

/**
 * The same surface with far fewer triangles: every point moves to the first one found in its cell that faces the
 * same way and wears the same part of the picture and the same colour, and triangles that lose their area go.
 */
export function coarser(geometry: THREE.BufferGeometry, cell = CELL): THREE.BufferGeometry {
  const { position, normal, uv, color } = geometry.attributes;
  const index = geometry.index!;
  const first = new Map<string, number>();
  const to = new Uint32Array(position.count);
  for (let i = 0; i < position.count; i++) {
    const key = [position.getX(i), position.getY(i), position.getZ(i)].map((v) => Math.round(v / cell)).join()
      + (normal ? `/${[normal.getX(i), normal.getY(i), normal.getZ(i)].map((v) => Math.round(v * 1.4)).join()}` : '')
      + (uv ? `/${Math.round(uv.getX(i) * 8)},${Math.round(uv.getY(i) * 8)}` : '')
      + (color ? `/${color.getX(i)},${color.getY(i)},${color.getZ(i)}` : '');
    const known = first.get(key);
    if (known === undefined) first.set(key, i);
    to[i] = known ?? i;
  }
  const seen = new Set<string>();
  const faces: number[] = [];
  for (let t = 0; t < index.count; t += 3) {
    const [a, b, c] = [to[index.getX(t)], to[index.getX(t + 1)], to[index.getX(t + 2)]];
    if (a === b || b === c || c === a) continue;
    const key = a < b && a < c ? `${a},${b},${c}` : b < c ? `${b},${c},${a}` : `${c},${a},${b}`;
    if (seen.has(key)) continue;
    seen.add(key);
    faces.push(a, b, c);
  }
  // Only the points still in use, so that the graphics card does not carry the others along
  const place = new Map<number, number>();
  for (const i of faces) if (!place.has(i)) place.set(i, place.size);
  const less = new THREE.BufferGeometry();
  for (const [name, from] of Object.entries(geometry.attributes) as [string, THREE.BufferAttribute][]) {
    const size = from.itemSize;
    const array = new Float32Array(place.size * size);
    for (const [i, at] of place) for (let k = 0; k < size; k++) array[at * size + k] = from.getComponent(i, k);
    less.setAttribute(name, new THREE.BufferAttribute(array, size));
  }
  less.setIndex(faces.map((i) => place.get(i)!));
  return less;
}

/** The body and wheels of one kind of car, made once and worn by everyone who drives it */
class Mold {
  readonly made: CarModel;
  /** The distant shape of each piece. Without one, it is not drawn from afar. */
  readonly far = new Map<THREE.BufferGeometry, THREE.BufferGeometry | undefined>();

  constructor(readonly id: F1CarId) {
    this.made = new CarModel(new Vehicle(CAR_SPECS[id], FLAT), { remote: true });
    const { body, brakeLights } = this.made.mold;
    // Nuts, callipers and discs lie behind the covers of the wheels
    const { stuff, steel } = this.made.wheelMaterials;
    body.traverse((o) => {
      o.userData = {}; // which panel each triangle leaves with: copies would carry it along for nothing
      if (!(o instanceof THREE.Mesh) || this.far.has(o.geometry)) return;
      o.geometry.computeBoundingSphere();
      const lamp = brakeLights.includes(o.material as THREE.MeshStandardMaterial);
      this.far.set(o.geometry, lamp ? o.geometry : o.geometry.boundingSphere!.radius < SPECK || o.material === stuff || o.material === steel ? undefined : coarser(o.geometry));
    });
  }

  dispose() {
    for (const [near, far] of this.far) if (far !== near) far?.dispose();
    this.made.dispose();
  }
}

/** Another player's car: geometry and pictures are those of its kind, only lamps, discs and suspension are its own. */
export class RemoteCar {
  readonly root = new THREE.Group();
  lampsOn = false;
  private readonly wheels: { hub: THREE.Group; spin: THREE.Group }[] = [];
  private readonly arms?: SuspensionArms;
  private readonly contact: ContactShade;
  private readonly glow: BrakeGlow;
  private readonly brakeLights: THREE.MeshStandardMaterial[];
  private readonly headlights: THREE.MeshStandardMaterial[];
  private readonly reverseLights: THREE.MeshStandardMaterial;
  private readonly headlight: number;
  private readonly own: THREE.Material[] = [];
  private readonly pieces: { mesh: THREE.Mesh; near: THREE.BufferGeometry; far?: THREE.BufferGeometry }[] = [];
  private distant = false;

  constructor(private readonly car: Vehicle, mold: Mold) {
    const from = mold.made.mold;
    const copies = new Map<THREE.Material, THREE.Material>();
    const copyOf = <T extends THREE.Material>(m: T) => {
      let copy = copies.get(m) as T | undefined;
      if (!copy) {
        copies.set(m, copy = copyMaterial(m));
        this.own.push(copy);
      }
      return copy;
    };
    this.brakeLights = from.brakeLights.map(copyOf);
    this.headlights = from.headlights.map(copyOf);
    this.reverseLights = copyOf(from.reverseLights);
    this.headlight = from.headlightIntensity;
    const steel = copyOf(from.steel);
    copyOf(from.contact.mesh.material);

    // Arms are bent anew for every car, so they and what is left of them on a torn wheel are not taken over
    const left = new Set<THREE.Object3D>(from.arms ? [from.arms.mesh, ...from.arms.stumps] : []);
    const twin = new Map<THREE.Object3D, THREE.Object3D>();
    const copy = (o: THREE.Object3D): THREE.Object3D => {
      const c = o.clone(false);
      twin.set(o, c);
      if (c instanceof THREE.Mesh) {
        c.material = copies.get(c.material as THREE.Material) ?? c.material;
        // Nothing dents it, so its bounds hold
        c.frustumCulled = true;
        this.pieces.push({ mesh: c, near: c.geometry, far: mold.far.get(c.geometry) });
      }
      for (const child of o.children) if (!left.has(child)) c.add(copy(child));
      return c;
    };
    const body = copy(from.body);
    this.root.add(body);
    for (const w of from.wheels) this.wheels.push({ hub: twin.get(w.hub) as THREE.Group, spin: twin.get(w.spin) as THREE.Group });
    if (from.arms) {
      this.arms = from.arms.twin();
      this.arms.mesh.layers.mask = from.arms.mesh.layers.mask;
      body.add(this.arms.mesh);
    }
    const shade = twin.get(from.contact.mesh) as typeof from.contact.mesh;
    this.contact = new ContactShade(shade, from.contact.lift, from.contact.maxY, from.contact.base);
    this.glow = new BrakeGlow(this.wheels.map((w) => w.spin.children.find((c) => (c as THREE.Mesh).material === steel) as THREE.Mesh), steel, 3.2, 55);
  }

  /** Choose how finely it is drawn. @param away from whoever is looking, m */
  seenFrom(away: number) {
    const distant = this.distant ? away > NEAR : away > FAR;
    if (distant === this.distant) return;
    this.distant = distant;
    for (const { mesh, near, far } of this.pieces) {
      mesh.geometry = distant && far ? far : near;
      // The shade below sets its own
      if (mesh !== this.contact.mesh) mesh.visible = !distant || !!far;
    }
    if (this.arms) this.arms.mesh.castShadow = !distant;
  }

  update(brake: number) {
    const { car } = this;
    this.root.position.copy(car.position);
    this.root.quaternion.copy(car.orientation);
    let bottom = 0;
    let grounded = 0;
    const ahead = car.forwardSpeed;
    for (let i = 0; i < 4; i++) {
      const w = car.wheels[i];
      const { hub, spin } = this.wheels[i];
      car.hubPosition(w, hub.position);
      hub.rotation.set(0, w.steerAngle, -w.side * w.camber, 'YXZ');
      spin.rotation.set(w.spinAngle, 0, 0);
      spins(spin, ahead / w.axle.tire.radius);
      bottom += hub.position.y - w.axle.tire.radius;
      if (w.onGround) grounded++;
      if (!this.distant) this.arms?.follow(i, hub, false);
    }
    this.contact.follow(car, bottom / 4, grounded);
    const [rain, sides] = f1Lights(car, brake, this.lampsOn);
    this.brakeLights[0].emissiveIntensity = rain;
    this.brakeLights[1].emissiveIntensity = sides;
    for (const lamp of this.headlights) lamp.emissiveIntensity = this.headlight * (this.lampsOn ? 7 : 1);
    this.reverseLights.emissiveIntensity = car.drivetrain.gear < 0 ? 1.5 : 0;
    this.glow.update(car, brake);
  }

  /** What is its own goes; what it shares with its kind stays */
  dispose() {
    this.root.removeFromParent();
    this.arms?.dispose();
    this.glow.dispose();
    for (const m of this.own) m.dispose();
    this.root.clear();
  }
}

/** Makes other players' cars, each kind from scratch only once */
export class RemoteCarStore {
  private readonly molds = new Map<F1CarId, Mold>();

  make(car: Vehicle, id: F1CarId) {
    let mold = this.molds.get(id);
    if (!mold) this.molds.set(id, mold = new Mold(id));
    return new RemoteCar(car, mold);
  }

  /** How many kinds have been built */
  get kinds() {
    return this.molds.size;
  }

  dispose() {
    for (const mold of this.molds.values()) mold.dispose();
    this.molds.clear();
  }
}
