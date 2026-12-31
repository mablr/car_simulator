import * as THREE from 'three';
import { beforeEach, expect, it, vi } from 'vitest';
import { StillScene } from '../src/render/stillScene';
import { grown } from '../src/world/scatter';

let a = 7;
const luck = () => { a = (a * 16807) % 2147483647; return a / 2147483647; };
beforeEach(() => { a = 7; });

const settle = <T extends THREE.Object3D>(o: T) => { o.updateMatrix(); o.matrixAutoUpdate = false; return o; };
/** A map as in the game: ground right in it, scenery that changes with the distance, trees, a thing that moves, and one that has just broken off */
function map() {
  let count = 0;
  const scene = settle(new THREE.Scene()), group = settle(new THREE.Group()), scenery = settle(new THREE.Group()), trees = settle(new THREE.Group()), broken = settle(new THREE.Group());
  const box = () => new THREE.BoxGeometry(4 + 40 * luck(), 2 + 9 * luck(), 4 + 40 * luck());
  const named = <T extends THREE.Object3D>(o: T) => { o.name = `${count++}`; return o; };
  const somewhere = () => new THREE.Vector3(1200 * (luck() - 0.5), 4 * luck(), 1200 * (luck() - 0.5));
  const ground = () => {
    const m = named(new THREE.Mesh(box().translate(20 * luck(), 0, 0)));
    m.position.copy(somewhere());
    m.rotation.y = 6 * luck();
    m.scale.setScalar(0.5 + luck());
    return settle(m);
  };
  for (let k = 0; k < 300; k++) group.add(ground());
  const flock = () => {
    const m = named(new THREE.InstancedMesh(box(), undefined, 5));
    for (let i = 0; i < 5; i++) m.setMatrixAt(i, new THREE.Matrix4().setPosition(somewhere().multiplyScalar(0.05)));
    m.computeBoundingSphere();
    return settle(m);
  };
  for (let k = 0; k < 150; k++) {
    const lod = named(new THREE.LOD());
    lod.position.copy(somewhere());
    lod.addLevel(flock(), 0);
    if (k % 2) lod.addLevel(flock(), 60 + 200 * luck());
    if (k % 3) lod.addLevel(settle(new THREE.Object3D()), 270 + 300 * luck());
    scenery.add(settle(lod));
  }
  for (let k = 0; k < 40; k++) { const f = flock(); f.position.copy(somewhere()); trees.add(settle(f)); }
  const wheel = named(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2))), moves = new THREE.Group().add(wheel);
  for (let k = 0; k < 20; k++) broken.add(settle(named(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2)))));
  group.add(scenery, trees, broken, moves);
  scene.add(group);
  scene.updateMatrixWorld();
  return { scene, group, scenery, trees, broken, wheel, moves, ground };
}

/** What three.js finds, in this order, and how often it has to look */
function found(scene: THREE.Object3D, camera: THREE.Camera, sun = false) {
  const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)), names: string[] = [];
  let looks = 0;
  const visit = (o: THREE.Object3D) => {
    looks++;
    if (!o.visible) return;
    if ((o as THREE.LOD).isLOD && !sun && (o as THREE.LOD).autoUpdate) (o as THREE.LOD).update(camera as THREE.PerspectiveCamera);
    if ((o as THREE.Mesh).isMesh && view.intersectsObject(o)) names.push(o.name);
    o.children.forEach(visit);
  };
  visit(scene);
  return { names, looks };
}

it('shows three.js all of a map that can be seen, as near as it is, and little else', () => {
  const real = map();
  a = 7;
  const ours = map(), still = new StillScene(ours.group, [ours.trees]), camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 900), sun = new THREE.OrthographicCamera(-60, 60, 60, -60, -400, 400);
  const looks = [0, 0, 0, 0];
  for (let k = 0; k < 300; k++) {
    if (k === 150) for (const m of [real, ours]) { a = 99; m.group.add(m.ground()); m.group.remove(m.group.children[3]); m.scene.updateMatrixWorld(); }
    // Sometimes far on at once, mostly step by step
    if (k % 10 === 0) camera.position.set(900 * (luck() - 0.5), 2 + 60 * luck(), 900 * (luck() - 0.5));
    camera.position.x += 5;
    camera.rotation.set(luck() - 0.5, 6.3 * luck(), 0, 'YXZ');
    camera.zoom = 1 + luck();
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    // One edge of the picture pushed aside, as it is when pictures are added up
    camera.projectionMatrix.elements[8] = 0.3 * (luck() - 0.5);
    sun.position.copy(camera.position);
    sun.rotation.set(-1, luck(), 0, 'YXZ');
    sun.updateMatrixWorld(true);
    const seen = found(real.scene, camera), shade = found(real.scene, sun, true);
    still.look(camera);
    const here = found(ours.scene, camera);
    expect(here.names).toEqual(seen.names);
    // Also of what lies behind the eye: it is there in the maps of shadows
    still.look(sun, true);
    const dark = found(ours.scene, sun, true);
    expect(dark.names).toEqual(shade.names);
    still.back();
    [seen, here, shade, dark].forEach((f, i) => { looks[i] += f.looks; });
  }
  expect(looks[1]).toBeLessThan(0.35 * looks[0]);
  expect(looks[3]).toBeLessThan(0.15 * looks[2]);
});

it('finds what has got away from where it stood, if it is told', () => {
  const { group, trees } = map(), still = new StillScene(group, [trees]), camera = new THREE.PerspectiveCamera(20, 1, 0.1, 50);
  camera.position.set(5000, 0, 0);
  camera.updateMatrixWorld(true);
  const [flock] = trees.children as THREE.InstancedMesh[];
  still.look(camera);
  expect(trees.children).not.toContain(flock);
  still.back();
  flock.boundingSphere!.radius += 9000;
  grown.times++;
  still.look(camera);
  expect(trees.children).toContain(flock);
});

it('moves what moves, and all of it when the map itself is moved', () => {
  const { scene, group, broken, moves, wheel, ground } = map(), still = new StillScene(group), camera = new THREE.PerspectiveCamera();
  const [first] = group.children, whole = vi.spyOn(first, 'updateMatrixWorld'), [bit] = broken.children;
  const at = (o: THREE.Object3D) => new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).x;
  const go = () => { scene.updateMatrixWorld(); still.look(camera); still.back(); };
  go();
  whole.mockClear();
  moves.position.x = 3;
  wheel.position.x = 4;
  // Whatever has broken off is told by hand where it is
  bit.matrix.setPosition(6, 0, 0);
  bit.matrixWorldNeedsUpdate = true;
  go();
  expect([at(wheel), at(bit)]).toEqual([7, 6]);
  expect(whole).not.toHaveBeenCalled();
  // What comes later gets its place as well
  const late = ground();
  late.matrix.setPosition(50, 0, 0);
  group.add(late);
  go();
  expect(at(late)).toBe(50);
  const was = at(first);
  group.position.x = 10;
  group.updateMatrix();
  go();
  expect([at(first), at(wheel), at(late)]).toEqual([was + 10, 17, 60]);
});
