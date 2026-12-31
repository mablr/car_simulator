import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { Suit } from '../src/render/suit';

const box = (w = 1, side: THREE.Side = THREE.FrontSide) => new THREE.Mesh(new THREE.BoxGeometry(w, 1, 1), new THREE.MeshBasicMaterial({ side }));
const VIEW = new THREE.Matrix4().makeRotationY(0.4).setPosition(1, -2, -9);

/** What the shader makes of it: each corner, its number and side, as text; triangles without a face are not there */
function painted({ mesh }: Suit) {
  const { position, aKind } = mesh.geometry.attributes, index = mesh.geometry.index!.array, { uFrom, uNumbers } = mesh.material.uniforms, out: string[] = [], v = new THREE.Vector3();
  if (!mesh.visible) return out;
  for (let k = 0; k < index.length; k += 3) {
    if (index[k] === index[k + 1]) continue;
    out.push([0, 1, 2].map((c) => {
      const i = index[k + c], at = aKind.getX(i);
      v.fromBufferAttribute(position as THREE.BufferAttribute, i).applyMatrix4(uFrom.value[at]);
      return `${v.toArray().map((x) => x.toFixed(4))} ${Math.round(uNumbers.value[at] * 255)} ${aKind.getY(i)}`;
    }).join(' / '));
  }
  return out;
}
/** What it comes to when each part is drawn by itself */
function oneByOne(parts: [THREE.Mesh, number, number?][]) {
  return parts.flatMap(([m, row, side = (m.material as THREE.Material).side]) => {
    const { index, attributes: { position } } = m.geometry, out: string[] = [], v = new THREE.Vector3(), n = index?.count ?? position.count, at = (i: number) => (index ? index.getX(i) : i);
    for (let k = 0; k < n; k += 3) {
      if (at(k) === at(k + 1)) continue;
      out.push([0, 1, 2].map((c) => `${v.fromBufferAttribute(position as THREE.BufferAttribute, at(k + c)).applyMatrix4(m.matrixWorld).applyMatrix4(VIEW).toArray().map((x) => x.toFixed(4))} ${row} ${side}`).join(' / '));
    }
    return out;
  });
}

describe('a car in one draw', () => {
  let turn: number, car: THREE.Group, hub: THREE.Group, body: THREE.Mesh, wing: THREE.Mesh, wheel: THREE.Mesh, inside: THREE.Mesh, glass: THREE.Mesh, suit: Suit;
  /** As movers.ts asks. @returns what it has to draw by itself */
  const wear = (parts: [THREE.Mesh, number][]) => {
    car.updateMatrixWorld();
    suit.begin(++turn);
    const left = parts.filter(([m, row]) => !suit.wear(m, row, VIEW)).map(([m]) => m);
    suit.end();
    return left;
  };

  beforeEach(() => {
    turn = 0;
    car = new THREE.Group(); hub = new THREE.Group();
    [body, wing, wheel, inside, glass] = [box(2), box(3, THREE.DoubleSide), box(0.3), box(0.5, THREE.BackSide), box()];
    glass.material = new THREE.MeshBasicMaterial({ depthWrite: false });
    hub.position.set(1, 0, 2);
    hub.userData.spins = 50;
    hub.add(wheel);
    inside.visible = false;
    // The wheel first: it must come last all the same
    car.add(hub, body, wing, inside, glass);
    car.updateMatrixWorld();
    suit = new Suit(car, {});
  });

  it('has the very same triangles as its parts, the wheels after the body, and no glass', () => {
    expect(wear([[body, 1], [wing, 1], [wheel, 2]])).toEqual([]);
    expect(painted(suit)).toEqual(oneByOne([[body, 1], [wing, 1], [wheel, 2]]));
    expect(wear([[glass, 1]])).toEqual([glass]);
    expect(suit.mesh.visible).toBe(false);
  });

  it('goes along with a car and a hub that move', () => {
    wear([[body, 1], [wheel, 2]]);
    car.position.set(5, 1, 3);
    hub.rotation.set(0.7, 0.2, 0);
    expect(wear([[body, 3], [wheel, 4]])).toEqual([]);
    expect(painted(suit)).toEqual(oneByOne([[body, 3], [wheel, 4]]));
  });

  it('shows what comes into sight, and not what has gone out of it', () => {
    wear([[body, 1], [wing, 1]]);
    expect(wear([[wing, 1], [inside, 1]])).toEqual([]);
    expect(painted(suit)).toEqual(oneByOne([[wing, 1], [inside, 1]]));
    wear([[body, 1], [wing, 1]]);
    expect(painted(suit)).toEqual(oneByOne([[body, 1], [wing, 1]]));
  });

  it('bends with sheet metal and has a hole where a panel was, and sends only that part', () => {
    wear([[body, 1], [wing, 1]]);
    const { attributes: { position }, index } = suit.mesh.geometry as THREE.BufferGeometry & { index: THREE.BufferAttribute };
    (position as THREE.BufferAttribute).clearUpdateRanges(); index.clearUpdateRanges();
    wing.geometry.attributes.position.setXYZ(3, 9, 8, 7);
    wing.geometry.attributes.position.needsUpdate = true;
    const cut = wing.geometry.index!;
    for (let i = 0; i < 6; i++) cut.setX(i, 0);
    cut.needsUpdate = true;
    wear([[body, 1], [wing, 1]]);
    const now = painted(suit);
    expect(now).toEqual(oneByOne([[body, 1], [wing, 1]]));
    expect(now).toHaveLength(22);
    expect((position as THREE.BufferAttribute).updateRanges).toEqual([{ start: 24 * 3, count: 24 * 3 }]);
    expect(index.updateRanges).toEqual([{ start: 36, count: 36 }]);
    // And nothing more once it is still
    const { version } = position as THREE.BufferAttribute;
    wear([[body, 1], [wing, 1]]);
    expect((position as THREE.BufferAttribute).version).toBe(version);
  });

  it('leaves out what the car itself does not draw: from the driver\'s seat, or of a tyre in shreds', () => {
    wear([[body, 1], [wing, 1]]);
    body.geometry.setDrawRange(0, 12);
    wing.geometry.setDrawRange(6, 9);
    wear([[body, 1], [wing, 1]]);
    const all = oneByOne([[body, 1], [wing, 1]]);
    expect(painted(suit)).toEqual([...all.slice(0, 4), ...all.slice(14, 17)]);
    body.geometry.setDrawRange(0, Infinity);
    wing.geometry.setDrawRange(0, Infinity);
    wear([[body, 1], [wing, 1]]);
    expect(painted(suit)).toEqual(all);
  });

  it('leaves what does not fit any more to be drawn by itself, and takes it back', () => {
    const whole = wheel.geometry;
    wheel.geometry = new THREE.SphereGeometry(0.3);
    expect(wear([[body, 1], [wheel, 2]])).toEqual([wheel]);
    expect(painted(suit)).toEqual(oneByOne([[body, 1]]));
    wheel.geometry = whole;
    // One that hung on the body has been moved alone
    wing.position.y = 2;
    expect(wear([[body, 1], [wing, 1], [wheel, 2]])).toEqual([wing]);
    expect(painted(suit)).toEqual(oneByOne([[body, 1], [wheel, 2]]));
    wing.position.y = 0;
    expect(wear([[body, 1], [wing, 1], [box(), 1]])).toHaveLength(1);
    expect(painted(suit)).toEqual(oneByOne([[body, 1], [wing, 1]]));
  });

  it('turns front into back in a mirror', () => {
    wing.scale.x = body.scale.x = -1;
    car.updateMatrixWorld();
    suit = new Suit(car, {});
    wear([[body, 1], [wing, 1]]);
    expect(painted(suit)).toEqual(oneByOne([[body, 1, THREE.BackSide], [wing, 1, THREE.DoubleSide]]));
  });

  it('does not pile up what is to be sent while nobody draws', () => {
    for (let i = 0; i < 400; i++) wear(i % 2 ? [[body, 1]] : [[body, 1], [wing, 1]]);
    expect(suit.mesh.geometry.index!.updateRanges.length).toBeLessThan(60);
    expect(painted(suit)).toEqual(oneByOne([[body, 1]]));
  });
});
