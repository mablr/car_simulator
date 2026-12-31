import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { CameraRig } from '../src/render/cameras';
import { Lens } from '../src/render/lens';
import { Movers, spins } from '../src/render/movers';
import { Ballistic } from '../src/render/ballistic';
import type { Vehicle } from '../src/physics/vehicle';

const DT = 1 / 60;
const solid = () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());

/** A car of a body, a pane of glass and one wheel, on a road, with a camera behind it */
function setUp() {
  const sheet = new THREE.WebGLRenderTarget(64, 36, { depthTexture: new THREE.DepthTexture(64, 36) });
  const movers = new Movers(sheet);
  movers.setSize(64, 36);
  const world = new THREE.Scene(), car = new THREE.Group(), hub = new THREE.Group(), spin = new THREE.Group(), loose = new THREE.Group(), others = new THREE.Group();
  const body = solid(), wheel = solid(), caliper = solid(), glass = solid();
  glass.material.transparent = true;
  glass.material.depthWrite = false;
  hub.position.set(0.8, -0.2, 1.7);
  spin.add(wheel);
  hub.add(spin, caliper);
  car.add(body, glass, hub);
  world.add(car, loose, others);
  spins(spin, 100);
  movers.car = car;
  movers.heaps.push(loose);
  movers.others.push(others);
  const camera = new THREE.PerspectiveCamera(58, 16 / 9, 0.1, 10000);
  const look = (jumped = false) => {
    world.updateMatrixWorld();
    camera.updateMatrixWorld();
    return movers.follow(camera, DT, jumped);
  };
  type Worn = { parts: Map<THREE.Mesh, { shown: boolean; place: { row: number } }>; mesh: THREE.Mesh };
  const inside = movers as unknown as { table: Float32Array; rows: number; used: number; twins: (THREE.Mesh & { row: number })[]; suits: Map<THREE.Object3D, Worn> };
  /** In the one draw of its car, or by itself */
  const rowOf = (mesh: THREE.Mesh) => {
    for (const suit of inside.suits.values()) {
      const part = suit.parts.get(mesh);
      if (part?.shown && suit.mesh.visible) return part.place.row;
    }
    return inside.twins.slice(0, inside.used).find((t) => t.geometry === mesh.geometry)?.row;
  };
  /** Where the point of a thing seen at `p` now was in the picture before, worked out as the shader does it */
  const before = (row: number, p: THREE.Vector3) => {
    const m = row ? new THREE.Matrix4().fromArray(inside.table, row * 64) : movers.uniforms.uBack.value;
    return p.clone().project(camera).applyMatrix4(m);
  };
  return { movers, world, car, hub, spin, loose, others, body, wheel, caliper, glass, camera, look, inside, rowOf, before, sheet };
}

it('tells the car from the road under it: each was somewhere else a moment ago', () => {
  const { car, camera, look, rowOf, before, body } = setUp();
  camera.position.set(0, 2, -6);
  camera.lookAt(0, 0.3, 2);
  look(true);
  const old = camera.clone();
  car.position.z += 1;
  car.rotation.y = 0.02;
  camera.position.z += 1;
  look();
  const p = new THREE.Vector3(0.4, 0.3, 0.2), onRoad = new THREE.Vector3(0.5, 0, 1);
  const seen = p.clone().applyMatrix4(car.matrixWorld);
  const was = p.clone().project(old); // the car stood at the origin
  expect(before(rowOf(body)!, seen).distanceTo(was)).toBeLessThan(1e-5);
  expect(before(0, onRoad).distanceTo(onRoad.clone().project(old))).toBeLessThan(1e-5);
  // The road runs through under a car that hardly moves in the picture
  expect(Math.abs(onRoad.clone().project(camera).y - onRoad.clone().project(old).y)).toBeGreaterThan(0.02);
});

it('stays exact far from the middle of the map', () => {
  const { car, camera, look, rowOf, before, body } = setUp();
  car.position.set(6210.3, 412.7, -3911.2);
  camera.position.set(6210.3, 414.7, -3917.2);
  camera.lookAt(car.position);
  look(true);
  const old = camera.clone();
  const v = new THREE.Vector3(0.8, 0.01, 1.1);
  car.position.add(v);
  camera.position.add(v);
  look();
  const p = new THREE.Vector3(0.4, 0.3, 0.2);
  const was = p.clone().add(car.position).sub(v).project(old);
  expect(before(rowOf(body)!, p.clone().add(car.position)).distanceTo(was)).toBeLessThan(2e-5);
});

it('gives wheels a number of their own, but neither calipers nor glass', () => {
  const { camera, look, inside, rowOf, body, wheel, caliper, glass, spin } = setUp();
  camera.position.set(0, 2, -6);
  look(true);
  look();
  expect(rowOf(body)).toBe(1);
  expect(rowOf(caliper)).toBe(1);
  expect(rowOf(glass)).toBeUndefined();
  const row = rowOf(wheel)!;
  expect(row).toBe(2);
  // How far it turned, to blur it round its hub
  expect(inside.table[row * 64 + 17]).toBeCloseTo(100 * DT, 6);
  expect(inside.table[64 + 17]).toBe(0);
  // Wheels are as much looked at as the rest of the car
  expect(inside.table[row * 64 + 16]).toBe(inside.table[64 + 16]);
  // A locked one does not turn, however fast the car slides
  spins(spin, 0);
  look();
  expect(inside.table[row * 64 + 17]).toBe(0);
});

it('leads from the picture to the hub of a wheel and back', () => {
  const { camera, car, hub, look, inside, rowOf, wheel } = setUp();
  camera.position.set(3, 1, -5);
  camera.lookAt(0, 0, 0);
  car.position.set(4, 0, 2);
  car.rotation.y = 0.7;
  look(true);
  look();
  const o = rowOf(wheel)! * 64, p = new THREE.Vector3(0.1, 0.3, 0.05), seen = p.clone().applyMatrix4(hub.matrixWorld).project(camera);
  expect(seen.clone().applyMatrix4(new THREE.Matrix4().fromArray(inside.table, o + 20)).distanceTo(p)).toBeLessThan(1e-4);
  expect(p.clone().applyMatrix4(new THREE.Matrix4().fromArray(inside.table, o + 36)).distanceTo(seen)).toBeLessThan(1e-6);
});

it('follows a spot on a slow wheel, and takes a fast one to stand still', () => {
  const { camera, hub, look, rowOf, before, wheel, spin } = setUp();
  camera.position.set(3, 1, 1.7);
  camera.lookAt(0, 0, 1.7);
  look(true);
  const p = new THREE.Vector3(0.1, 0.3, 0), place = (by: number) => p.clone().applyAxisAngle(new THREE.Vector3(1, 0, 0), by).applyMatrix4(hub.matrixWorld);
  spins(spin, 3);
  look();
  expect(before(rowOf(wheel)!, place(0)).distanceTo(place(-3 * DT).project(camera))).toBeLessThan(1e-5);
  spins(spin, 250);
  look();
  expect(before(rowOf(wheel)!, place(0)).distanceTo(place(0).project(camera))).toBeLessThan(1e-5);
});

it('covers the spokes of a fast wheel with one sheet, and those of no other', () => {
  const { camera, hub, look, inside, rowOf, wheel, spin } = setUp();
  const { gaps } = inside as unknown as { gaps: (THREE.Mesh & { row: number })[] };
  camera.position.set(3, 1, 1.7);
  camera.lookAt(0, 0, 1.7);
  look(true);
  // Without gaps in it there is nothing to cover
  spins(spin, 100);
  look();
  expect(gaps).toHaveLength(0);
  // A slow one is followed, spoke by spoke
  spins(spin, 5, 0.2, 0.09);
  look();
  expect(gaps).toHaveLength(0);
  spins(spin, -100, 0.2, 0.09);
  look();
  expect(gaps.map((g) => g.visible)).toEqual([true]);
  const [sheet] = gaps, row = rowOf(wheel)!;
  expect(sheet.row).toBe(row);
  expect(sheet.renderOrder).toBeGreaterThan(Math.max(...[...inside.twins, ...[...inside.suits.values()].map((x) => x.mesh)].map((t) => t.renderOrder)));
  expect(inside.table[row * 64 + 18]).toBeCloseTo(0.09, 6);
  // As wide as the gaps reach, upright on the axle
  const corner = new THREE.Vector3(), { position } = sheet.geometry.attributes;
  let far = 0;
  for (let i = 0; i < position.count; i++) {
    corner.fromBufferAttribute(position as THREE.BufferAttribute, i).applyMatrix4(sheet.matrixWorld).applyMatrix4(hub.matrixWorld.clone().invert());
    expect(corner.x).toBeCloseTo(0.09, 6);
    far = Math.max(far, Math.hypot(corner.y, corner.z));
  }
  expect(far).toBeCloseTo(0.2, 6);
  spins(spin, 0, 0.2, 0.09);
  look();
  expect(sheet.visible).toBe(false);
});

it('lets a torn-off part move by itself, and be scenery once it lies', () => {
  const { car, loose, camera, look, rowOf, before } = setUp();
  camera.position.set(0, 2, -6);
  look(true);
  const wing = new THREE.Group(), panel = solid();
  wing.add(panel);
  car.position.z = 0.5;
  // It has just come off, a hand's breadth from where it was fixed
  wing.position.set(0, 0.4, 2.5);
  loose.add(wing);
  look();
  // So it was half a metre further back a moment ago, like the car
  expect(before(rowOf(panel)!, new THREE.Vector3(0, 0.4, 2.5)).distanceTo(new THREE.Vector3(0, 0.4, 2).project(camera))).toBeLessThan(1e-5);
  wing.position.x = 0.3;
  look();
  expect(before(rowOf(panel)!, wing.position).distanceTo(new THREE.Vector3(0, 0.4, 2.5).project(camera))).toBeLessThan(1e-5);
  look();
  expect(rowOf(panel)).toBeUndefined();
});

it('knows other cars while they are near, and no streak when one is put somewhere else', () => {
  const { others, camera, look, rowOf, before } = setUp();
  const rival = new THREE.Group(), body = solid();
  rival.add(body);
  others.add(rival, new THREE.Group());
  camera.position.set(0, 2, -6);
  rival.position.set(3, 0, 5);
  look(true);
  rival.position.z += 1;
  look();
  expect(before(rowOf(body)!, rival.position).distanceTo(new THREE.Vector3(3, 0, 5).project(camera))).toBeLessThan(1e-5);
  // Set right after a gap in the net
  rival.position.z += 20;
  look();
  expect(before(rowOf(body)!, rival.position).distanceTo(rival.position.clone().project(camera))).toBeLessThan(1e-5);
  rival.position.z = 200;
  look();
  expect(rowOf(body)).toBeUndefined();
  // Back again after a while: nothing to go by
  rival.position.z = 5;
  look();
  expect(before(rowOf(body)!, rival.position).distanceTo(rival.position.clone().project(camera))).toBeLessThan(1e-5);
});

it('knows of no movement after a cut', () => {
  const { car, camera, look, rowOf, before, body } = setUp();
  look(true);
  car.position.set(1, 0, 1);
  camera.position.set(0, 2, -6);
  look(true);
  const p = car.position.clone();
  expect(before(rowOf(body)!, p).distanceTo(p.clone().project(camera))).toBeLessThan(1e-5);
  expect(before(0, p).distanceTo(p.clone().project(camera))).toBeLessThan(1e-5);
});

it('draws a car at once, however many parts it has, and lets go of one that has left', () => {
  const { others, look, inside, rowOf } = setUp();
  const rival = new THREE.Group(), panels = Array.from({ length: 40 }, () => solid());
  rival.add(...panels);
  rival.position.z = 5;
  others.add(rival);
  look(true);
  look();
  expect(inside.used).toBe(0);
  expect(inside.suits.size).toBe(2);
  expect(new Set(panels.map(rowOf))).toEqual(new Set([3]));
  // The one with the higher number comes later, with all its wheels
  expect([...inside.suits.values()].map((s) => s.mesh.renderOrder)).toEqual([4, 12]);
  const { mesh } = [...inside.suits.values()][1], gone = vi.fn();
  mesh.geometry.addEventListener('dispose', gone);
  others.remove(rival);
  look();
  expect(inside.suits.size).toBe(1);
  expect(gone).toHaveBeenCalledTimes(1);
  expect(mesh.parent).toBeNull();
});

it('draws nothing where nothing can move, and gives the depth back to its owner', () => {
  const { movers, car, look, camera, sheet } = setUp();
  const render = vi.fn(), renderer = { shadowMap: { autoUpdate: true, needsUpdate: true }, autoClearDepth: true, setRenderTarget: vi.fn(), render } as unknown as THREE.WebGLRenderer;
  expect(movers.sheet.depthTexture).toBe(sheet.depthTexture);
  expect(sheet.depthTexture!.renderTarget).toBe(sheet);
  movers.draw(renderer, camera, look());
  expect(render).toHaveBeenCalledTimes(1);
  expect(renderer.autoClearDepth).toBe(true);
  expect(renderer.shadowMap.autoUpdate).toBe(true);
  expect(movers.uniforms.uWho.value).toBe(movers.sheet.texture);
  car.visible = false;
  movers.draw(renderer, camera, look());
  expect(render).toHaveBeenCalledTimes(1);
  // Whoever asks is told that nobody is there
  expect(movers.uniforms.uWho.value).not.toBe(movers.sheet.texture);
});

it('takes pieces along that write down their own way, as long as one of them moves', () => {
  const { movers, car, camera, look } = setUp();
  car.visible = false;
  const pieces = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 3);
  movers.flock(pieces);
  const stones = new Ballistic(8, () => 0, 'stones');
  stones.tell(movers);
  const renderer = { shadowMap: {}, setRenderTarget: vi.fn(), render: vi.fn() } as unknown as THREE.WebGLRenderer;
  const step = () => { const any = look(); movers.draw(renderer, camera, any); return any; };
  step();
  expect(step()).toBe(false);
  pieces.setMatrixAt(1, new THREE.Matrix4().makeTranslation(1, 2, 3));
  pieces.instanceMatrix.needsUpdate = true;
  expect(step()).toBe(true);
  // Now it lies
  expect(step()).toBe(false);
  stones.launch(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 2, 3), 0.02, 0.2, 0.3, 5);
  expect(step()).toBe(true);
});

it('does not take a quick look around for a cut, but does take a new take for one', () => {
  const car = { position: new THREE.Vector3(), speed: 0 } as unknown as Vehicle;
  const renderer = { extensions: { has: () => true } } as unknown as THREE.WebGLRenderer;
  const lens = new Lens(renderer, new THREE.DirectionalLight(), 3, 12, 8);
  const follow = (lens as unknown as { follow(c: THREE.Camera, car: Vehicle, take: number, dt: number): boolean }).follow.bind(lens);
  const camera = new THREE.PerspectiveCamera();
  // As far out as it goes, dragged by 44 dots from one picture to the next, on a slow machine
  for (const far of [3.6, 5.5, 27]) {
    follow(camera, car, -far, 1 / 30);
    let jumps = 0;
    for (let i = 0; i < 20; i++) {
      camera.position.set(Math.sin(i * 0.264) * far, 1, Math.cos(i * 0.264) * far);
      if (follow(camera, car, far, 1 / 30) && i) jumps++;
    }
    expect(jumps).toBe(0);
  }
  expect(follow(camera, car, 99, 1 / 60)).toBe(true);
  camera.position.x += 200;
  expect(follow(camera, car, 99, 1 / 60)).toBe(true);
});

it('begins a new take with each view, and wherever the camera is put behind the car', () => {
  const rig = new CameraRig({ addEventListener() {}, setPointerCapture() {} } as unknown as HTMLElement);
  const car = { position: new THREE.Vector3(), orientation: new THREE.Quaternion(), spec: { id: 'a110' } } as unknown as Vehicle;
  const seen = [rig.take];
  rig.next(); seen.push(rig.take);
  rig.snap(car); seen.push(rig.take);
  rig.show('wheel'); seen.push(rig.take);
  // Dragging leaves the view of the wheel
  rig.drag(5, 0); seen.push(rig.take);
  expect(new Set(seen).size).toBe(5);
  rig.drag(5, 0);
  expect(rig.take).toBe(seen[4]);
});

it('has the shaders for what comes off a car made beforehand: whole, it needs none of them', () => {
  const { movers, camera, look, inside } = setUp(), sides = new Set<THREE.Side>();
  let alone = 0;
  const renderer = {
    shadowMap: { autoUpdate: false, needsUpdate: false }, autoClearDepth: true, setRenderTarget() {},
    render(scene: THREE.Scene) { scene.traverseVisible((o) => { const m = (o as THREE.Mesh).material as THREE.Material; if (m?.name === 'Who' && !o.frustumCulled) { sides.add(m.side); alone++; expect((o as THREE.Mesh).geometry.attributes.normal).toBeDefined(); } }); },
  } as unknown as THREE.WebGLRenderer;
  look(true);
  expect(inside.used).toBe(0);
  movers.warm(renderer, camera);
  expect(sides).toEqual(new Set([THREE.FrontSide, THREE.BackSide, THREE.DoubleSide]));
  // They are gone again when one drives
  alone = 0;
  movers.draw(renderer, camera, look());
  expect(alone).toBe(0);
});
