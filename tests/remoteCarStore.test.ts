import * as THREE from 'three';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadCarKit } from '../src/render/car/kits';
import { CAR_SPECS } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import { coarser, RemoteCarStore } from '../src/render/car/remoteCar';
import { BrakeGlow, discGlow } from '../src/render/car/motion';
import { carbonTwillPbr, isSharedTexture } from '../src/render/pbrTextures';

const meshes = (root: THREE.Object3D) => {
  const list: THREE.Mesh[] = [];
  root.traverse((o) => { if (o instanceof THREE.Mesh) list.push(o); });
  return list;
};
const triangles = (root: THREE.Object3D) => meshes(root).filter((m) => m.visible).reduce((n, m) => n + m.geometry.index!.count / 3, 0);
const stand = (id: 'sf23' | 'w14') => {
  const car = new Vehicle(CAR_SPECS[id], FLAT);
  for (const w of car.wheels) w.onGround = true;
  return car;
};

beforeAll(() => loadCarKit('rb19'));

describe('cars of other players', () => {
  it('builds each kind once, and shares its geometry and pictures but not its lamps or suspension', () => {
    const store = new RemoteCarStore();
    const [a, b] = [store.make(stand('sf23'), 'sf23'), store.make(stand('sf23'), 'sf23')];
    store.make(stand('w14'), 'w14');
    expect(store.kinds).toBe(2);

    const [ma, mb] = [meshes(a.root), meshes(b.root)];
    expect(ma).toHaveLength(mb.length);
    const geometries = new Set(ma.map((m) => m.geometry));
    expect(mb.filter((m) => !geometries.has(m.geometry))).toHaveLength(1); // the wishbones
    const materials = new Set(ma.map((m) => m.material));
    const apart = new Set(mb.map((m) => m.material).filter((m) => !materials.has(m)));
    expect(apart.size).toBeGreaterThanOrEqual(4);
    expect(apart.size).toBeLessThan(10);

    // One brakes, the other does not
    a.update(1);
    b.update(0);
    const brightest = (list: THREE.Mesh[]) => Math.max(...list.map((m) => m.material as THREE.MeshStandardMaterial).filter((m) => m.emissive?.getHex() === 0xff1608).map((m) => m.emissiveIntensity));
    expect(brightest(ma)).toBeGreaterThan(brightest(mb) * 3);
    store.dispose();
  });

  it('keeps what others still wear when one of them leaves, and lets go of everything at the end', () => {
    const store = new RemoteCarStore();
    const [a, b] = [store.make(stand('sf23'), 'sf23'), store.make(stand('sf23'), 'sf23')];
    const shared = meshes(b.root)[0].geometry;
    const gone = vi.fn();
    shared.addEventListener('dispose', gone);
    const pictures = new Set<THREE.Texture>();
    for (const m of meshes(b.root)) for (const v of Object.values(m.material)) if (v instanceof THREE.Texture) pictures.add(v);
    const lost = new Set<THREE.Texture>();
    for (const t of pictures) t.addEventListener('dispose', () => lost.add(t));

    a.dispose();
    expect(gone).not.toHaveBeenCalled();
    expect(lost.size).toBe(0);
    b.dispose();
    store.dispose();
    expect(gone).toHaveBeenCalledTimes(1);
    for (const t of pictures) expect(lost.has(t)).toBe(!isSharedTexture(t));
    expect(lost.size).toBeGreaterThan(3);
    expect(isSharedTexture(carbonTwillPbr(1, 1).map)).toBe(true);
  });

  it('is drawn from fewer pieces and triangles far away, and whole again up close', () => {
    const store = new RemoteCarStore();
    const car = store.make(stand('sf23'), 'sf23');
    const seen = () => meshes(car.root).filter((m) => m.visible).length;
    const size = () => new THREE.Box3().setFromObject(car.root, true).getSize(new THREE.Vector3());
    car.update(0);
    const [all, faces, near] = [seen(), triangles(car.root), size()];
    car.seenFrom(120);
    car.update(0);
    expect(seen()).toBeLessThan(all * 0.75);
    expect(triangles(car.root)).toBeLessThan(faces * 0.62);
    expect(size().distanceTo(near)).toBeLessThan(0.12);
    car.seenFrom(70); // no flicker around the border
    expect(seen()).toBeLessThan(all);
    car.seenFrom(30);
    expect([seen(), triangles(car.root)]).toEqual([all, faces]);
    store.dispose();
  });

  it('gathers points without turning the surface over', () => {
    const ball = new THREE.SphereGeometry(1, 48, 32);
    const less = coarser(ball, 0.2);
    expect(less.index!.count).toBeLessThan(ball.index!.count / 2);
    const p = less.attributes.position;
    let [out, back] = [0, 0];
    const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < less.index!.count; i += 3) {
      a.fromBufferAttribute(p, less.index!.getX(i));
      b.fromBufferAttribute(p, less.index!.getX(i + 1)).sub(a);
      c.fromBufferAttribute(p, less.index!.getX(i + 2)).sub(a);
      const area = b.cross(c).dot(a);
      if (area > 0) out += area;
      else back -= area;
    }
    // Hardly any sliver turns over
    expect(back).toBeLessThan(out * 0.01);
    expect(out).toBeGreaterThan(4 * Math.PI * 0.9);
  });
});

describe('glowing brake discs', () => {
  const setup = (guess?: boolean) => {
    const steel = new THREE.MeshStandardMaterial({ emissive: 0xff5212, emissiveIntensity: 0 });
    const discs = [0, 1, 2, 3].map(() => new THREE.Mesh(new THREE.BufferGeometry(), steel));
    const strength = () => discs.map((d) => (d.material as THREE.MeshStandardMaterial).emissiveIntensity);
    return { discs, strength, glow: new BrakeGlow(discs, steel, 3, 55, guess) };
  };

  it('shows nothing when warm, then a dull red, then orange', () => {
    expect(discGlow(20)).toBe(0);
    expect(discGlow(450)).toBe(0);
    expect(discGlow(650)).toBeGreaterThan(0);
    expect(discGlow(900)).toBeGreaterThan(discGlow(650) * 3);
    expect(discGlow(3000)).toBe(1);
  });

  it('lights each disc by its own temperature', () => {
    const { glow, strength, discs } = setup();
    const car = Object.assign(stand('sf23'), { brakes: { temperature: [900, 700, 300, NaN] } });
    glow.update(car, 0);
    const [fl, fr, rl, rr] = strength();
    expect(fl).toBeGreaterThan(fr);
    expect(fr).toBeGreaterThan(0);
    expect([rl, rr]).toEqual([0, 0]);
    const colour = (i: number) => (discs[i].material as THREE.MeshStandardMaterial).emissive.g;
    expect(colour(0)).toBeGreaterThan(colour(1));
  });

  it('makes do without temperatures', () => {
    const car = stand('sf23');
    car.velocity.set(0, 0, 70);
    Object.assign(car, { brakes: undefined });
    const { glow, strength } = setup();
    for (let i = 0; i < 60; i++) glow.update(car, 1);
    expect(Math.min(...strength())).toBeGreaterThan(1);
    const never = setup(false);
    for (let i = 0; i < 60; i++) never.glow.update(car, 1);
    expect(never.strength()).toEqual([0, 0, 0, 0]);
  });
});
