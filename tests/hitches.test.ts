import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CAR_SPECS } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Post } from '../src/physics/post';
import { Rail } from '../src/physics/rail';
import { Vehicle } from '../src/physics/vehicle';
import { Wall } from '../src/physics/wall';
import { loadCarKit } from '../src/render/car/kits';
import { CarModel } from '../src/render/carModel';
import { CarShape } from '../src/render/carShape';
import { limpness } from '../src/render/deform';
import { Debris, Sparks } from '../src/render/debris';
import { takeLate } from '../src/render/late';
import { rehearse } from '../src/render/rehearsal';
import { Runs } from '../src/render/runs';
import { Breakage, Lump } from '../src/world/breakage';

/** Something for the car to paint its textures on, which nobody looks at here */
beforeAll(() => {
  const paint: unknown = new Proxy(() => {}, {
    get: (_, k) => (k === Symbol.toPrimitive ? () => 1 : k === 'data' ? new Uint8ClampedArray(4096 * 4096 * 4) : k === 'width' ? 10 : paint),
    apply: () => paint,
    set: () => true,
  });
  vi.stubGlobal('document', { createElement: () => ({ width: 1, height: 1, getContext: () => paint, style: {} }) });
});
afterAll(() => { vi.unstubAllGlobals(); });

/** The mean distance of some vertices from their middle */
function girth(at: ArrayLike<number>, ring: number[]) {
  const middle = [0, 1, 2].map((c) => ring.reduce((sum, v) => sum + at[v * 3 + c], 0) / ring.length);
  return ring.reduce((sum, v) => sum + Math.hypot(...middle.map((m, c) => at[v * 3 + c] - m)), 0) / ring.length;
}

/** Does what a renderer has to: counts what is sent to the graphics card for what is visible, and what of it is new to that */
function counter(scene: THREE.Object3D) {
  const known = new Map<THREE.BufferAttribute, number>(), card = new Map<THREE.BufferAttribute, THREE.TypedArray>();
  const count = () => {
    let fresh = 0, bytes = 0;
    const look = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null | undefined) => {
      if (!a) return;
      const buffer = ((a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute).data : a) as THREE.BufferAttribute;
      const was = known.get(buffer), { array, updateRanges } = buffer;
      if (was === buffer.version) return;
      if (was === undefined) fresh++;
      const there = card.get(buffer);
      if (!there || !updateRanges.length) {
        bytes += array.byteLength;
        card.set(buffer, array.slice());
      } else for (const { start, count: many } of updateRanges) {
        bytes += many * array.BYTES_PER_ELEMENT;
        there.set(array.subarray(start, start + many), start);
      }
      buffer.clearUpdateRanges();
      known.set(buffer, buffer.version);
    };
    scene.traverseVisible((o) => {
      const { geometry, instanceMatrix, instanceColor } = o as THREE.InstancedMesh;
      if (!geometry) return;
      Object.values(geometry.attributes).forEach(look);
      [geometry.index, instanceMatrix, instanceColor].forEach(look);
    });
    return { fresh, bytes };
  };
  /** How many corners of what is drawn are not on the card as they are here */
  const stale = () => {
    let wrong = 0;
    scene.traverseVisible((o) => {
      const { geometry } = o as THREE.Mesh;
      if (!geometry) return;
      const { index, attributes, drawRange: { start, count: many } } = geometry, all = Object.values(attributes).filter((a) => card.has(a as THREE.BufferAttribute)) as THREE.BufferAttribute[];
      for (let k = start; k < Math.min(index?.count ?? attributes.position.count, start + many); k++) {
        const v = index ? index.array[k] : k;
        let ok = !index || card.get(index)![k] === v;
        for (const a of all) for (let c = v * a.itemSize; c < (v + 1) * a.itemSize && ok; c++) ok = card.get(a)![c] === a.array[c];
        wrong += +!ok;
      }
    });
    return wrong;
  };
  return { count, stale };
}

/** As game.ts does it: everything that can break is made, drawn once out of sight, and then the car is let go at what stands in its way */
async function crashes(id: 'a110' | 'quattro' | 'rb19', speeds: number[]) {
  await loadCarKit(id);
  const obstacles = new ObstacleSet([new Obstacle({ kind: 'box', half: new THREE.Vector3(6, 2, 0.5) }, new THREE.Vector3(2, 1, 22))]);
  const breakage = new Breakage(obstacles, true), steel = new THREE.MeshStandardMaterial(), skin = new THREE.MeshStandardMaterial();
  const pole = new THREE.CylinderGeometry(0.1, 0.13, 6, 12, 24).translate(0, 3, 0), bars = new THREE.BoxGeometry(0.05, 1, 3, 2, 8, 24).translate(0, 0.5, 0);
  const things = [new Post(0.13, 6, new THREE.Vector3(-0.6, 0, 9), 40000, 95), new Post(0.13, 6, new THREE.Vector3(0.6, 0, 11), 40000, 95)];
  for (const p of things) breakage.post(p, [{ geometry: pole, material: steel }], new THREE.Matrix4().makeTranslation(p.position.x, 0, p.position.z), () => {});
  const wall = new Wall([-2, 16], [2, 16], 0.34, [0, 0], 1.4, 4500);
  breakage.wall(wall, { skin }, () => {});
  const rail = new Rail(new THREE.Vector3(0, 0, 13), Math.PI / 2, 3, 1, 30000, 60);
  breakage.rail(rail, bars, steel, new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(0, 0, 13), () => {});
  for (const o of [...things, wall, rail]) obstacles.add(o);

  const car = new Vehicle(CAR_SPECS[id], FLAT, obstacles), model = new CarModel(car), height = () => 0;
  const debris = new Debris(FLAT, obstacles, 30, true, 300), sparks = new Sparks(height, 150), shape = new CarShape(car);
  car.reset(0, 0, 0);
  shape.follow(car, 0);
  debris.shape = sparks.shape = shape;
  rehearse(car, model, height, 30, 300, 25);
  model.prepare(300);
  const scene = new THREE.Scene().add(model.root, model.loose, debris.group, sparks.mesh, breakage.group), { count, stale } = counter(scene);
  model.update(0);
  const hidden: THREE.Object3D[] = [], backstage = takeLate();
  scene.add(backstage);
  scene.traverse((o) => { if (!o.visible) { hidden.push(o); o.visible = true; } });
  const all = count().bytes;
  scene.remove(backstage);
  for (const o of hidden) o.visible = false;

  const told = speeds.map((speed) => {
    car.repair();
    car.reset(0, 0, 0);
    for (const o of [...things, wall, rail]) o.reset();
    breakage.reset();
    debris.clear();
    model.update(0);
    count();
    car.velocity.set(0.5, 0, speed);
    car.wheelSpeeds.fill(speed / 0.33);
    let fresh = 0, most = 0, calm = Infinity, behind = 0, wrong = 0;
    for (let i = 0; i < 120; i++) {
      car.update({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }, 1 / 60);
      shape.follow(car, 1 / 60);
      const { frameG, point } = car.crash;
      if (frameG > 2) debris.crash(point, car, Math.min(frameG / 35, 1));
      car.crash.frameG = 0;
      for (const b of car.blows) breakage.feed(b);
      car.blows.length = 0;
      model.glaze(1 / 60, 300, debris);
      debris.shed(car);
      debris.update(car, 1 / 60);
      breakage.update(1 / 60);
      breakage.events.length = 0;
      model.update(0);
      behind = Math.max(behind, car.parts.loose.length - (model as unknown as { shown: Map<unknown, unknown> }).shown.size);
      const sent = count();
      fresh += sent.fresh;
      if (i % 20 === 19) wrong += stale();
      most = Math.max(most, sent.bytes);
      // Some of the bodywork may still swing by then, but not in every picture
      if (i >= 90) calm = Math.min(calm, sent.bytes);
    }
    return { fresh, most, calm, behind, wrong, loose: car.parts.loose.length, broken: things.filter((p) => p.broken).length, crumbled: wall.version, folded: rail.version };
  });
  return { all, told };
}

describe('the pictures of a crash', () => {
  for (const [id, limit] of [['rb19', 6e5], ['a110', 1.25e6], ['quattro', 1.35e6]] as const) it(`make nothing new for the graphics card, the first time and after a repair: ${id}`, { timeout: 60000 }, async () => {
    let n = 99;
    vi.spyOn(Math, 'random').mockImplementation(() => (n = (n * 16807) % 2147483647) / 2147483647);
    const { all, told } = await crashes(id, [38, 38, 20]);
    vi.mocked(Math.random).mockRestore();
    // Crashes worth the name: the car loses parts, and everything in its way gives
    expect(Math.min(...told.slice(0, 2).map((t) => t.loose))).toBeGreaterThan(0);
    for (const what of ['broken', 'crumbled', 'folded'] as const) expect(Math.max(...told.map((t) => t[what]))).toBeGreaterThan(0);
    for (const { fresh, most, calm, behind, wrong } of told) {
      // A part is cut out as it is at that moment: a picture later it would have another shape
      expect(behind).toBe(0);
      expect(fresh).toBe(0);
      expect(wrong).toBe(0);
      // Only what moves is sent, not all that might
      expect(most).toBeLessThan(limit);
      expect(most).toBeLessThan(all / 5);
      // and little once only the last bits are falling
      expect(calm).toBeLessThan(1e5);
    }
  });

  it('leave no hole in the bodywork once it is repaired, also where carbon splintered but nothing came off', { timeout: 60000 }, async () => {
    await loadCarKit('rb19');
    const obstacles = new ObstacleSet([new Obstacle({ kind: 'box', half: new THREE.Vector3(6, 2, 0.5) }, new THREE.Vector3(2, 1, 9))]);
    const car = new Vehicle(CAR_SPECS.rb19, FLAT, obstacles), model = new CarModel(car);
    const shapes = new Set<THREE.BufferGeometry>();
    model.root.traverse((o) => { const { geometry } = o as THREE.Mesh; if (geometry?.index) shapes.add(geometry); });
    car.reset(0, 0, 0);
    model.update(0);
    const now = () => [...shapes].map((g) => [g.index!.array.slice(), g.attributes.position.array.slice()]);
    // The arms of the wheels lie a little differently each time
    const sound = now(), other = (k: 0 | 1) => now().filter((g, i) => g[k].some((v, j) => Math.abs(v - sound[i][k][j]) > 0.02)).length;
    let holes = 0;
    for (let speed = 6; speed < 40; speed += 1) {
      car.repair();
      car.reset(0, 0, 0);
      model.update(0);
      car.velocity.set(0, 0, speed);
      car.wheelSpeeds.fill(speed / 0.33);
      for (let i = 0; i < 90; i++) { car.update({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }, 1 / 60); model.update(0); }
      if (car.parts.loose.length) break;
      if (other(0)) holes++;
      car.repair();
      car.reset(0, 0, 0);
      model.update(0);
      expect([other(0), other(1)]).toEqual([0, 0]);
    }
    expect(holes).toBeGreaterThan(0);
  });

  it('fold bodywork, but do not blow up a wiper or whatever else is thin', { timeout: 60000 }, async () => {
    for (const id of ['a110', 'quattro'] as const) {
      await loadCarKit(id);
      const obstacles = new ObstacleSet([new Obstacle({ kind: 'box', half: new THREE.Vector3(6, 2, 0.5) }, new THREE.Vector3(0, 1, 9))]);
      const car = new Vehicle(CAR_SPECS[id], FLAT, obstacles), model = new CarModel(car);
      // Rings of vertices next to each other along a rod, and how far they are from their own middle
      const rods: { at: ArrayLike<number>; ring: number[] }[] = [];
      model.root.traverse((o) => {
        const { geometry } = o as THREE.Mesh;
        if (!geometry?.index || !(o as THREE.Mesh).userData.owners) return;
        const at = geometry.attributes.position.array, limp = limpness(at, geometry.index.array);
        for (let v = 0; v + 6 < limp.length; v++) {
          const ring = [0, 1, 2, 3, 4, 5].map((k) => v + k);
          if (ring.every((r) => limp[r] < 0.2 && limp[r] === limp[v]) && girth(at, ring) < 0.012) rods.push({ at, ring });
        }
      });
      expect(rods.length).toBeGreaterThan(30);
      const before = rods.map((r) => girth(r.at, r.ring));
      car.reset(0, 0, 0);
      car.velocity.set(0, 0, 30);
      for (let i = 0; i < 60; i++) { car.update({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }, 1 / 60); model.update(0); }
      const swollen = Math.max(...rods.map((r, i) => girth(r.at, r.ring) - before[i]));
      expect(swollen).toBeLessThan(0.012);
    }
  });

  it('tear off panels with the back looked over beforehand, made in the picture after', { timeout: 60000 }, async () => {
    await loadCarKit('quattro');
    const car = new Vehicle(CAR_SPECS.quattro, FLAT), model = new CarModel(car);
    model.prepare(300);
    interface Made { group: THREE.Group; back?: THREE.Mesh; owed?: object; usual?: boolean; sound?: { corners: number } }
    const deformer = (model as unknown as { deformer: { panels: Map<number, Made>; cut(i: number, at: THREE.Vector3, shift: THREE.Vector3, depth: number, spring: number): THREE.Group; finish(): boolean; mend(): void } }).deformer;
    let backs = 0;
    for (const [i, made] of deformer.panels) {
      if (!made.back) continue;
      const at = new THREE.Vector3(), index = made.back.geometry.index!, { version } = index, before = index.array.slice();
      expect(deformer.cut(i, at, at, 0.03, 0.5)).toBe(made.group);
      expect(made.back.visible).toBe(false);
      expect(deformer.finish()).toBe(true);
      expect(deformer.finish()).toBe(false);
      expect(made.back.visible).toBe(true);
      // The triangles found while the map loaded, and no need to send them again
      expect(made.usual).toBe(true);
      expect(index.version).toBe(version);
      expect(index.array).toEqual(before);
      expect(made.back.geometry.drawRange.count).toBe(made.sound!.corners);
      made.back.geometry.computeBoundingBox();
      expect(made.back.geometry.boundingBox!.getSize(at).length()).toBeGreaterThan(0.1);
      deformer.mend();
      backs++;
    }
    expect(backs).toBeGreaterThan(5);
  });

  it.each(['a110', 'quattro'] as const)('have an interior whose materials share their programs: the %s', { timeout: 60000 }, async (id) => {
    await loadCarKit(id);
    const model = new CarModel(new Vehicle(CAR_SPECS[id], FLAT)), kinds = new Map<string, Set<THREE.Material>>(), shining = new Set<string>();
    model.interior.group.traverse((o) => {
      const { material, geometry } = o as THREE.Mesh;
      for (const m of [material ?? []].flat() as THREE.MeshStandardMaterial[]) {
        if (m.type !== 'MeshStandardMaterial' || m.transparent) continue;
        if (m.vertexColors) expect(geometry.attributes.color, m.name).toBeDefined();
        // What three.js goes by
        const kind = [m.customProgramCacheKey(), !!m.map, !!m.normalMap, !!m.bumpMap, !!m.roughnessMap, !!m.metalnessMap, !!m.emissiveMap, m.vertexColors, m.side, m.flatShading, m.alphaTest > 0].join();
        if (m.emissiveMap) shining.add(kind); else kinds.set(kind, (kinds.get(kind) ?? new Set()).add(m));
      }
    });
    const counts = [...kinds.values()].map((k) => k.size).sort((x, y) => y - x);
    // With relief, without, and two of one material each: what every further one costs is felt while the map loads
    expect(counts.length, [...kinds.keys()].join(' | ')).toBeLessThanOrEqual(4);
    // Displays, and dials with bulbs behind them
    expect(shining.size).toBeLessThanOrEqual(2);
    expect(counts[0] + counts[1]).toBeGreaterThanOrEqual(8);
  });

  it('draw a broken wall as it was drawn while the map loaded', { timeout: 60000 }, () => {
    takeLate();
    const breakage = new Breakage(new ObstacleSet()), looks = [0, 1].map(() => ({ skin: new THREE.MeshStandardMaterial(), cap: new THREE.MeshStandardMaterial() }));
    const walls = looks.map((look, i) => { const w = new Wall([-2, i * 30], [2, i * 30], 0.34, [0, 0], 1.4, 4500); breakage.wall(w, look, () => {}); return w; });
    /** What three.js chooses a program by, of all that differs between things with the same material */
    const kinds = (root: THREE.Object3D) => {
      const found = new Set<string>();
      root.traverse((o) => {
        const { geometry, material, receiveShadow, castShadow } = o as THREE.Mesh;
        if (!geometry) return;
        const list = [material].flat(), parts = Array.isArray(material) ? geometry.groups.map((g) => g.materialIndex!) : [0];
        for (const p of parts) if (list[p]) found.add([list[p].uuid, receiveShadow, castShadow, ...Object.entries(geometry.attributes).map(([n, a]) => n + a.itemSize).sort()].join());
      });
      return found;
    };
    const ready = kinds(takeLate());
    for (const w of walls) {
      const car = new Vehicle(CAR_SPECS.quattro, FLAT, new ObstacleSet([w]));
      car.reset(0, w.a[1] - 5, 0);
      car.velocity.set(0, 0, 25);
      for (let i = 0; i < 60; i++) { car.update({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }, 1 / 60); breakage.update(1 / 60); }
      expect(w.version).toBeGreaterThan(0);
    }
    const used = [...kinds(breakage.group)].filter((k) => looks.some((l) => k.startsWith(l.skin.uuid) || k.startsWith(l.cap.uuid)));
    expect(used.length).toBeGreaterThanOrEqual(4);
    for (const k of used) expect(ready).toContain(k);
  });

  it('leave no trace when they are only rehearsed', { timeout: 60000 }, async () => {
    await loadCarKit('rb19');
    const car = new Vehicle(CAR_SPECS.rb19, FLAT, new ObstacleSet([])), model = new CarModel(car);
    model.update(0);
    const shape = () => {
      const all: THREE.TypedArray[] = [];
      model.root.traverse((o) => { const g = (o as THREE.Mesh).geometry; if (g) all.push(...[g.attributes.position, g.attributes.normal, g.index].flatMap((a) => (a ? [a.array.slice()] : []))); });
      return all;
    };
    const was = shape();
    rehearse(car, model, () => 0, 30, 300);
    model.update(0);
    shape().forEach((a, i) => expect(a.every((x, k) => x === was[i][k])).toBe(true));
    expect(model.loose.children).toHaveLength(0);
  });

  it('leave no holes in carbon after a repair, whether or not a panel has come off', { timeout: 60000 }, async () => {
    await loadCarKit('rb19');
    const car = new Vehicle(CAR_SPECS.rb19, FLAT, new ObstacleSet([new Obstacle({ kind: 'box', half: new THREE.Vector3(6, 2, 0.5) }, new THREE.Vector3(2, 1, 12))])), model = new CarModel(car);
    const holes = () => {
      let n = 0;
      model.root.traverse((o) => { const i = (o as THREE.Mesh).geometry?.index?.array; if (i) for (let t = 0; t < i.length; t += 3) n += +(i[t] === i[t + 1]); });
      return n;
    };
    const sound = holes();
    // Backwards at a moderate speed everything holds but the skin itself
    for (const [speed, lost] of [[9, 0], [25, 1]]) {
      car.reset(0, 4, Math.PI);
      car.velocity.set(0, 0, speed);
      for (let i = 0; i < 60; i++) { car.update({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }, 1 / 60); model.update(0); }
      expect(Math.min(car.parts.loose.length, 1)).toBe(lost);
      expect(holes()).toBeGreaterThan(sound + 100);
      car.repair();
      model.update(0);
      expect(holes()).toBe(sound);
    }
  });

  it('dent the windscreen and throw crumbs with every blow, however soon after the last', { timeout: 60000 }, async () => {
    await loadCarKit('a110');
    const car = new Vehicle(CAR_SPECS.a110, FLAT), model = new CarModel(car), { damage } = car, { panes } = model.glazing;
    let crumbs = 0;
    const debris = { crumb: () => crumbs++ } as unknown as Debris;
    damage.glass[0] = 1;
    for (let k = 0; k < 4; k++) {
      damage.hits.push({ pane: 0, at: new THREE.Vector3(0.2 * k, 0.5, 0.5), force: 6, frame: false, version: 1, time: 0 });
      const was = crumbs;
      model.glaze(1 / 120, 300, debris);
      expect(crumbs).toBeGreaterThan(was);
      expect(panes[0].uniforms.uDents.value[k].w).toBeGreaterThan(0);
    }
  });

  it('have the shaders of every paint a post may come in', () => {
    const breakage = new Breakage(new ObstacleSet([])), shape = new THREE.BoxGeometry(0.1, 5, 0.1), paints = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()];
    takeLate();
    for (const material of paints) breakage.post(new Post(0.1, 5, new THREE.Vector3(), 40000, 95), [{ geometry: shape, material }], new THREE.Matrix4(), () => {});
    const seen = new Set<unknown>();
    takeLate().traverse((o) => seen.add((o as THREE.Mesh).material));
    for (const material of paints) expect(seen).toContain(material);
  });

  it('send the few parts of a buffer that have changed', () => {
    const buffer = new THREE.BufferAttribute(new Float32Array(30000), 3), runs = new Runs();
    const send = (changed: number[]) => {
      buffer.clearUpdateRanges();
      runs.begin();
      for (const i of changed) runs.add(i);
      runs.send(buffer);
      return buffer.updateRanges.map(({ start, count }) => [start / 3, (start + count) / 3]);
    };
    const { version } = buffer;
    expect(send([])).toEqual([]);
    expect(buffer.version).toBe(version);
    expect(send([5, 6, 9, 4000])).toEqual([[5, 10], [4000, 4001]]);
    // However many there are, all of them are in it, in a few runs
    const many = Array.from({ length: 100 }, (_, i) => i * 97), sent = send(many);
    expect(sent.length).toBeLessThanOrEqual(16);
    for (const i of many) expect(sent.some(([from, to]) => i >= from && i < to)).toBe(true);
    // Never drawn, it is not to grow for ever
    for (let k = 0; k < 100; k++) { runs.begin(); runs.add(k * 90); runs.send(buffer); }
    expect(buffer.updateRanges.length).toBeLessThan(80);
  });
});

/** So many lumps of a wall let go over flat ground, a second and a half long. What they did, and how often they were asked to */
function heap(n: number, fine = false) {
  const corners = new Float32Array(24).map((_, i) => ((i % 3 === 0 ? (i / 3) & 1 : i % 3 === 1 ? (i / 3) & 2 : (i / 3) & 4) ? 0.45 : -0.45));
  const steps = vi.spyOn(Lump.prototype, 'step'), lumps = Array.from({ length: n }, (_, i) => {
    const lump = new Lump(corners, new THREE.Vector3(0.12, 0.12, 0.13), new THREE.Vector3((i % 4) * 0.9, 0.6 + 0.35 * Math.floor(i / 4), 0), i, 20);
    lump.velocity.set(0, 0, 6);
    lump.awake = true;
    if (fine) (lump as { coarse: boolean }).coarse = false;
    return lump;
  });
  const set = new ObstacleSet(lumps);
  let low = Infinity, fastest = 0;
  for (let i = 0; i < 360; i++) {
    set.step(FLAT, 1 / 240);
    for (const { position: p, velocity: v } of lumps) {
      low = Math.min(low, p.y);
      fastest = Math.max(fastest, v.length());
    }
  }
  const told = { calls: steps.mock.calls.filter(([, , dt]) => dt > 0).length, time: steps.mock.calls.reduce((sum, [, , dt]) => sum + dt, 0) / n, far: lumps.reduce((sum, l) => sum + l.position.z, 0) / n, top: Math.max(...lumps.map((l) => l.position.y)), low, fastest };
  steps.mockRestore();
  return told;
}

it('a crowd of lumps goes in half as many steps, and does much the same', () => {
  const few = heap(6), many = heap(24), fine = heap(24, true);
  // A few are not worth it
  expect(few.calls / 6).toBeGreaterThan((fine.calls / 24) * 0.7);
  expect(many.calls).toBeLessThan(fine.calls * 0.65);
  expect(many.time).toBeGreaterThan(fine.time * 0.8);
  expect(Math.abs(many.far - fine.far)).toBeLessThan(fine.far * 0.15);
  // Through nothing, and nothing thrown about by it
  expect(many.low).toBeGreaterThan(0.05);
  expect(many.fastest).toBeLessThan(fine.fastest * 1.2);
});
