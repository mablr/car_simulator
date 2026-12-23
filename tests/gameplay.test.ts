import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { RaceManager, routesForMap } from '../src/gameplay/races';
import { ScoreSystem } from '../src/gameplay/scoring';
import { MAP_STUNT_RAMPS, StuntRamps, wrapGroundWithRamps } from '../src/gameplay/stunts';
import { ALPINE_A110, URUS_2077 } from '../src/physics/carSpec';
import { createGroundSample, FLAT } from '../src/physics/ground';
import { Obstacle, ObstacleSet } from '../src/physics/obstacles';
import { Vehicle } from '../src/physics/vehicle';
import { readCity } from '../src/world/cityFile';
import { CityGround, cityWalls } from '../src/world/cityGround';
import { provingGround } from '../src/world/provingGround';

// @ts-expect-error node types are not installed; tests run in node
const { readFileSync } = await import('node:fs');

async function loadCityMap(filename: string) {
  const bin = readFileSync(new URL(`../public/maps/${filename}`, import.meta.url));
  const map = await readCity(new Blob([bin]));
  const ground = new CityGround(map);
  const items = cityWalls(map, ground);
  for (const [x, z, heading] of map.cars) {
    items.push(
      new Obstacle(
        { kind: 'box', half: new THREE.Vector3(0.95, 0.75, 2.2) },
        new THREE.Vector3(x, ground.hump(x, z) + 0.75, z),
        { heading },
      ),
    );
  }
  const obstacles = new ObstacleSet(items);
  return { map, ground, obstacles };
}

function pointClearOfObstacles(obstacles: ObstacleSet, ground: CityGround, x: number, z: number, pad = 0.5): boolean {
  const y = ground.hump(x, z) + 0.9;
  const near = obstacles.nearInto(x, z, 3 + pad, []);
  const pt = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  for (const o of near) {
    pt.set(x, y, z);
    if (o.probe(pt, nrm) > 0) return false;
    for (let a = 0; a < 8; a++) {
      const ang = (a * Math.PI) / 4;
      pt.set(x + Math.cos(ang) * pad, y, z + Math.sin(ang) * pad);
      if (o.probe(pt, nrm) > 0) return false;
    }
  }
  return true;
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const originalLocalStorage = globalThis.localStorage;

afterEach(() => {
  if (originalLocalStorage === undefined) {
    // @ts-expect-error restoring undefined localStorage in Node test env
    delete globalThis.localStorage;
  } else {
    Object.defineProperty(globalThis, 'localStorage', { value: originalLocalStorage, configurable: true });
  }
});

describe('Copacabana & multi-map road placement verification', () => {
  it('places every Copacabana stunt ramp and every race gate on real paved streets clear of buildings & ocean', async () => {
    const { map, ground, obstacles } = await loadCityMap('copacabana.bin');

    const copaRamps = MAP_STUNT_RAMPS.copacabana;
    expect(copaRamps.length).toBe(4);

    for (const ramp of copaRamps) {
      // Clear of spawn point
      expect(Math.hypot(ramp.x - map.start.x, ramp.z - map.start.z)).toBeGreaterThan(80);

      // Entire ramp deck must be on real paved carriageway (asphalt=1 or sett=2) and clear of walls/parked cars
      const s = Math.sin(ramp.heading);
      const c = Math.cos(ramp.heading);
      const hw = ramp.width * 0.5;
      const hl = ramp.length * 0.5;
      for (let l = -hl; l <= hl; l += 2) {
        for (let w = -hw; w <= hw; w += 1.25) {
          const px = ramp.x + s * l + c * w;
          const pz = ramp.z + c * l - s * w;
          const kind = ground.kindAt(px, pz);
          expect(ground.paved(px, pz), `Ramp ${ramp.id} at (${px.toFixed(1)}, ${pz.toFixed(1)}) must be paved`).toBe(true);
          expect(kind === 1 || kind === 2, `Ramp ${ramp.id} must be on carriageway (got kind=${kind})`).toBe(true);
          expect(pointClearOfObstacles(obstacles, ground, px, pz, 0.35), `Ramp ${ramp.id} overlaps obstacle`).toBe(true);
        }
      }
    }

    const copaRoutes = routesForMap('copacabana');
    expect(copaRoutes.map((r) => r.id)).toEqual(['copacabana-neon-run', 'tabajaras-night-climb']);

    for (const route of copaRoutes) {
      // Start line on paved street & clear
      expect(ground.paved(route.start.x, route.start.z), `${route.id} start paved`).toBe(true);
      const sk = ground.kindAt(route.start.x, route.start.z);
      expect(sk === 1 || sk === 2, `${route.id} start carriageway`).toBe(true);
      expect(pointClearOfObstacles(obstacles, ground, route.start.x, route.start.z, 1.0), `${route.id} start clear`).toBe(true);

      // Every checkpoint gate on real paved carriageway & clear of buildings/ocean/parked cars
      for (let i = 0; i < route.gates.length; i++) {
        const g = route.gates[i];
        expect(ground.paved(g.x, g.z), `${route.id} gate ${i + 1} must be paved`).toBe(true);
        const gk = ground.kindAt(g.x, g.z);
        expect(gk === 1 || gk === 2, `${route.id} gate ${i + 1} must be on carriageway (got ${gk})`).toBe(true);
        expect(pointClearOfObstacles(obstacles, ground, g.x, g.z, 1.0), `${route.id} gate ${i + 1} clear`).toBe(true);
      }
    }
  });

  it('places every Rally de Portugal — Fafe stunt ramp and race checkpoint cleanly on drivable rally roads', async () => {
    const { map, ground, obstacles } = await loadCityMap('portugal.bin');
    const buf = createGroundSample();

    const fafeRamps = MAP_STUNT_RAMPS.portugal;
    expect(fafeRamps.length).toBe(3);
    expect(fafeRamps[0].name).toBe('SALTO DE FAFE');

    for (const ramp of fafeRamps) {
      // Clear of spawn point
      expect(Math.hypot(ramp.x - map.start.x, ramp.z - map.start.z)).toBeGreaterThan(80);

      // Entire ramp deck must lie on drivable gravel carriageway (kind === 5, sample.kind === 'dirt') and clear of walls/obstacles
      const s = Math.sin(ramp.heading);
      const c = Math.cos(ramp.heading);
      const hw = ramp.width * 0.5;
      const hl = ramp.length * 0.5;
      for (let l = -hl; l <= hl; l += 2) {
        for (let w = -hw; w <= hw; w += 1.25) {
          const px = ramp.x + s * l + c * w;
          const pz = ramp.z + c * l - s * w;
          const kind = ground.kindAt(px, pz);
          expect(ground.paved(px, pz), `Fafe ramp ${ramp.id} at (${px.toFixed(1)}, ${pz.toFixed(1)}) must be paved`).toBe(true);
          expect(kind, `Fafe ramp ${ramp.id} must lie on gravel carriageway (got kind=${kind})`).toBe(5);
          expect(ground.sample(px, pz, buf).kind).toBe('dirt');
          expect(pointClearOfObstacles(obstacles, ground, px, pz, 0.35), `Fafe ramp ${ramp.id} overlaps obstacle`).toBe(true);
        }
      }
    }

    const fafeRoutes = routesForMap('portugal');
    expect(fafeRoutes.map((r) => r.id)).toEqual(['fafe-wrc-stage', 'pedra-sentada-sprint']);
    expect(fafeRoutes[0].name).toBe('FAFE WRC STAGE');
    expect(fafeRoutes[0].gates.length).toBeGreaterThanOrEqual(10);
    expect(fafeRoutes[1].name).toBe('PEDRA SENTADA SPRINT');
    expect(fafeRoutes[1].gates.length).toBeGreaterThanOrEqual(8);

    for (const route of fafeRoutes) {
      expect(ground.paved(route.start.x, route.start.z), `${route.id} start paved`).toBe(true);
      const sk = ground.kindAt(route.start.x, route.start.z);
      expect(sk === 1 || sk === 2 || sk === 5, `${route.id} start carriageway (got ${sk})`).toBe(true);
      expect(pointClearOfObstacles(obstacles, ground, route.start.x, route.start.z, 1.0), `${route.id} start clear`).toBe(true);

      let dirtGates = 0;
      for (let i = 0; i < route.gates.length; i++) {
        const g = route.gates[i];
        expect(ground.paved(g.x, g.z), `${route.id} gate ${i + 1} must be paved`).toBe(true);
        const gk = ground.kindAt(g.x, g.z);
        expect(gk === 1 || gk === 2 || gk === 5, `${route.id} gate ${i + 1} must be on carriageway (got ${gk})`).toBe(true);
        if (gk === 5) dirtGates++;
        expect(pointClearOfObstacles(obstacles, ground, g.x, g.z, 1.0), `${route.id} gate ${i + 1} clear`).toBe(true);
      }
      expect(dirtGates, `${route.id} should feature predominantly dirt gravel gates`).toBeGreaterThanOrEqual(6);
    }
  });

  it('places every Île de la Cité ramp and race gate on real paved streets', async () => {
    const { ground, obstacles } = await loadCityMap('cite.bin');

    const citeRamps = MAP_STUNT_RAMPS.cite;
    expect(citeRamps.length).toBe(2);
    for (const ramp of citeRamps) {
      expect(ground.paved(ramp.x, ramp.z)).toBe(true);
      const k = ground.kindAt(ramp.x, ramp.z);
      expect(k === 1 || k === 2).toBe(true);
      expect(pointClearOfObstacles(obstacles, ground, ramp.x, ramp.z, 0.4)).toBe(true);
    }

    const citeRoutes = routesForMap('cite');
    expect(citeRoutes.length).toBe(1);
    const route = citeRoutes[0];
    expect(ground.paved(route.start.x, route.start.z)).toBe(true);
    for (let i = 0; i < route.gates.length; i++) {
      const g = route.gates[i];
      expect(ground.paved(g.x, g.z), `Cite gate ${i + 1} paved`).toBe(true);
      const k = ground.kindAt(g.x, g.z);
      expect(k === 1 || k === 2).toBe(true);
      expect(pointClearOfObstacles(obstacles, ground, g.x, g.z, 0.9)).toBe(true);
    }
  });

  it('places every Test Track ramp and race gate on asphalt tarmac', () => {
    const buf = createGroundSample();
    expect(MAP_STUNT_RAMPS.test.length).toBe(3);
    for (const ramp of MAP_STUNT_RAMPS.test) {
      const s = provingGround.sample(ramp.x, ramp.z, buf);
      expect(s.kind).toBe('asphalt');
      expect(s.grip).toBe(1);
    }

    const testRoutes = routesForMap('test');
    expect(testRoutes.length).toBe(1);
    const route = testRoutes[0];
    expect(provingGround.sample(route.start.x, route.start.z, buf).kind).toBe('asphalt');
    for (const g of route.gates) {
      expect(provingGround.sample(g.x, g.z, buf).kind).toBe('asphalt');
    }
  });
});

describe('StuntRamps and wrapGroundWithRamps', () => {
  it('merges all ramps into 2 shadow-free draw calls and passes through outside ramp AABBs with zero alloc', () => {
    const ramps = new StuntRamps('copacabana', FLAT);
    expect(ramps.group.children.length).toBe(2);
    for (const child of ramps.group.children) {
      expect(child.castShadow).toBe(false);
      expect(child.matrixAutoUpdate).toBe(false);
      expect(child.frustumCulled).toBe(true);
    }
    expect(ramps.rampMarkers().length).toBe(4);

    const wrapped = wrapGroundWithRamps(FLAT, ramps);
    const out = createGroundSample();

    // Far outside any ramp: exact passthrough returning same `out` buffer
    const outside = wrapped.sample(0, 0, out);
    expect(outside).toBe(out);
    expect(outside.height).toBe(0);
    expect(outside.normal.x).toBe(0);
    expect(outside.normal.y).toBe(1);
    expect(outside.normal.z).toBe(0);
    expect(outside.grip).toBe(1);

    ramps.dispose();
  });

  it('produces exact smooth parabolic height and tilted unit normal inside a ramp', () => {
    const rampDef = {
      id: 'unit-ramp',
      name: 'Unit Ramp',
      x: 0,
      z: 50,
      heading: 0,
      width: 6,
      length: 20,
      height: 2.0,
    };
    const ramps = new StuntRamps('custom', FLAT, [rampDef]);
    const wrapped = wrapGroundWithRamps(FLAT, ramps);
    const out = createGroundSample();

    // Entry (z = 40 -> u = 0): smooth 0 height & flat normal
    wrapped.sample(0, 40.001, out);
    expect(out.height).toBeCloseTo(0, 4);
    expect(out.normal.y).toBeCloseTo(1, 3);

    // Midpoint (z = 50 -> u = 0.5): h = 2.0 * 0.25 = 0.5, slope dh/dz = 2*2*0.5/20 = 0.1
    wrapped.sample(0, 50, out);
    expect(out.height).toBeCloseTo(0.5, 5);
    expect(out.normal.length()).toBeCloseTo(1, 6);
    expect(out.normal.x).toBeCloseTo(0, 6);
    expect(out.normal.z).toBeLessThan(-0.09);
    expect(out.normal.z).toBeCloseTo(-0.1 / Math.hypot(0.1, 1), 5);
    expect(out.grip).toBeGreaterThan(1);
    expect(out.kerb?.slope).toBe(0);

    // Launch lip (z = 60 -> u = 1.0): h = 2.0, slope dh/dz = 2*2/20 = 0.2
    wrapped.sample(0, 60, out);
    expect(out.height).toBeCloseTo(2.0, 5);
    expect(out.normal.length()).toBeCloseTo(1, 6);
    expect(out.normal.z).toBeCloseTo(-0.2 / Math.hypot(0.2, 1), 5);

    ramps.dispose();
  });

  it('launches both Alpine A110 and Lamborghini Urus-2077 smoothly off a stunt ramp and awards airtime scoring + nitro', () => {
    const rampDef = {
      id: 'launch-test',
      name: 'Launch Test',
      x: 0,
      z: 30,
      heading: 0,
      width: 6,
      length: 18,
      height: 1.85,
    };
    const ramps = new StuntRamps('custom', FLAT, [rampDef]);
    const ground = wrapGroundWithRamps(FLAT, ramps);

    for (const spec of [ALPINE_A110, URUS_2077]) {
      const car = new Vehicle(spec, ground);
      car.reset(0, 5, 0);
      car.velocity.set(0, 0, 36); // ~130 km/h straight at ramp
      car.nitro = 0.25;

      const score = new ScoreSystem(false);
      const controls = { throttle: 0.7, brake: 0, steer: 0, handbrake: 0 };
      let peakY = 0;
      let peakAir = 0;
      let landedAfterAir = false;
      let launchZ = 0;
      let landZ = 0;
      let gotAirMilestone = false;

      for (let i = 0; i < 240; i++) {
        car.update(controls, 1 / 60);
        const snap = score.update(car, 1 / 60);
        if (snap.justMilestone) gotAirMilestone = true;
        car.crash.frameG = 0;

        if (car.position.y > peakY) peakY = car.position.y;
        if (car.airborneTime > peakAir) {
          if (peakAir === 0) launchZ = car.position.z;
          peakAir = car.airborneTime;
        } else if (peakAir > 0.35 && car.airborneTime === 0 && !landedAfterAir) {
          landedAfterAir = true;
          landZ = car.position.z;
        }
      }

      expect(peakY).toBeGreaterThan(2.5);
      expect(peakAir).toBeGreaterThan(0.75);
      expect(landedAfterAir).toBe(true);
      expect(landZ - launchZ).toBeGreaterThan(25);
      expect(car.damage.wheels.every((w) => !w.punctured && !w.lost)).toBe(true);
      expect(car.crash.peakG).toBeLessThan(14);
      expect(gotAirMilestone).toBe(true);
      expect(score.getSnapshot().comboPoints + score.getSnapshot().totalEdds).toBeGreaterThan(450);
      expect(car.nitro).toBeGreaterThan(0.4);
    }

    ramps.dispose();
  });
});

describe('ScoreSystem (Cyberpunk Style Combo & Rep Engine)', () => {
  it('accumulates drift combos, refills nitro, ramps multipliers, and banks into localStorage', () => {
    Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true });

    const car = new Vehicle(ALPINE_A110, FLAT);
    car.reset(0, 0, 0);
    car.velocity.set(12, 0, 20); // sliding sideways at > 23 m/s
    car.nitro = 0.2;
    car.driftIntensity = 0.85;
    car.airborneTime = 0;

    const score = new ScoreSystem(true);
    const snapRef = score.getSnapshot();

    // Sustain drift for 2.0 s -> should pass x2 threshold (500 pts) and refill car.nitro directly
    for (let i = 0; i < 120; i++) {
      const s = score.update(car, 1 / 60);
      expect(s).toBe(snapRef); // zero-alloc: same snapshot reference every frame
    }

    expect(snapRef.comboPoints).toBeGreaterThan(500);
    expect(snapRef.multiplier).toBeGreaterThanOrEqual(2);
    expect(snapRef.activeKind).toBe('drift');
    expect(car.nitro).toBeGreaterThan(0.32);
    expect(snapRef.popupCount).toBeGreaterThan(0);

    // Hold clean for 2.3 s -> combo banks into totalEdds & localStorage
    car.driftIntensity = 0;
    car.velocity.set(0, 0, 10);
    let bankedFrame = false;
    let bankedAmount = 0;
    for (let i = 0; i < 150; i++) {
      const s = score.update(car, 1 / 60);
      if (s.justBanked) {
        bankedFrame = true;
        bankedAmount = s.lastBankedAmount;
        break;
      }
    }

    expect(bankedFrame).toBe(true);
    expect(bankedAmount).toBeGreaterThan(1000);
    expect(snapRef.totalEdds).toBe(bankedAmount);
    expect(snapRef.bestCombo).toBe(bankedAmount);
    expect(snapRef.comboPoints).toBe(0);

    // Reloading ScoreSystem restores persisted Edds & bestCombo
    const reloaded = new ScoreSystem(true);
    expect(reloaded.getSnapshot().totalEdds).toBe(bankedAmount);
    expect(reloaded.getSnapshot().bestCombo).toBe(bankedAmount);
  });

  it('awards GRAVEL DRIFT with x1.25 score bonus and extra nitro refill on dirt surfaces', () => {
    const asphaltCar = new Vehicle(ALPINE_A110, FLAT);
    asphaltCar.reset(0, 0, 0);
    asphaltCar.velocity.set(10, 0, 20);
    asphaltCar.nitro = 0.2;
    asphaltCar.driftIntensity = 0.8;
    asphaltCar.airborneTime = 0;
    asphaltCar.surfaceKind = 'asphalt';

    const gravelCar = new Vehicle(ALPINE_A110, FLAT);
    gravelCar.reset(0, 0, 0);
    gravelCar.velocity.set(10, 0, 20);
    gravelCar.nitro = 0.2;
    gravelCar.driftIntensity = 0.8;
    gravelCar.airborneTime = 0;
    gravelCar.surfaceKind = 'dirt';

    const asphaltScore = new ScoreSystem(false);
    const gravelScore = new ScoreSystem(false);

    for (let i = 0; i < 90; i++) {
      asphaltScore.update(asphaltCar, 1 / 60);
      gravelScore.update(gravelCar, 1 / 60);
    }

    const aSnap = asphaltScore.getSnapshot();
    const gSnap = gravelScore.getSnapshot();

    expect(aSnap.activeLabel).toBe('DRIFT');
    expect(gSnap.activeLabel).toBe('GRAVEL DRIFT');
    expect(gSnap.activeKind).toBe('drift');
    expect(gSnap.comboPoints / aSnap.comboPoints).toBeCloseTo(1.25, 3);
    expect(gravelCar.nitro).toBeGreaterThan(asphaltCar.nitro + 0.03);

    // Mid-drift popup chunks should carry the GRAVEL DRIFT label
    const activePopups = gSnap.popups.slice(0, gSnap.popupCount);
    expect(activePopups.some((p) => p.label === 'GRAVEL DRIFT' && p.kind === 'drift')).toBe(true);

    // Ending the gravel drift cleanly flushes remaining chunk as GRAVEL DRIFT even after leaving dirt
    gravelCar.surfaceKind = 'asphalt';
    gravelCar.driftIntensity = 0;
    gravelCar.velocity.set(0, 0, 12);
    const endSnap = gravelScore.update(gravelCar, 1 / 60);
    const endPopups = endSnap.popups.slice(0, endSnap.popupCount);
    expect(endPopups.every((p) => p.kind !== 'drift' || p.label === 'GRAVEL DRIFT')).toBe(true);
  });

  it('awards near miss, airtime / mega jump, hyper speed, smash, and breaks combo on hard crash', () => {
    const parkedCar = new Obstacle(
      { kind: 'box', half: new THREE.Vector3(0.95, 0.75, 2.2) },
      new THREE.Vector3(2.8, 0.75, 0),
    );
    const obstacles = new ObstacleSet([parkedCar]);
    const car = new Vehicle(URUS_2077, FLAT, obstacles);
    car.reset(0, 0, 0);
    car.nitro = 0.2;
    car.driftIntensity = 0;
    car.airborneTime = 0;

    const score = new ScoreSystem(false);

    // 1. NEAR MISS: pass within ~0.8 m of parkedCar at 26 m/s (clearance = (2.8 - 0.95) - 1.05 = 0.8 m < 2.6 m)
    car.position.set(0, 0.5, 0);
    car.velocity.set(0, 0, 26);
    const nearSnap = score.update(car, 1 / 60, 0);
    expect(nearSnap.comboPoints).toBeGreaterThanOrEqual(250);
    expect(nearSnap.activeKind).toBe('nearmiss');
    expect(car.nitro).toBeCloseTo(0.32, 3);

    // 2. HYPER SPEED (> 150 km/h) / OVERDRIVE (> 220 km/h = 61.1 m/s)
    car.position.set(0, 0.5, 30);
    car.velocity.set(0, 0, 65);
    const beforeSpeed = nearSnap.comboPoints;
    const speedSnap = score.update(car, 0.5, 0);
    expect(speedSnap.activeLabel).toBe('OVERDRIVE');
    expect(speedSnap.comboPoints).toBeGreaterThan(beforeSpeed + 80);

    // 3. MEGA JUMP: simulate 1.1 s airtime then clean touchdown
    car.position.set(0, 4, 80);
    car.velocity.set(0, 0, 32);
    car.airborneTime = 1.1;
    score.update(car, 1 / 60, 0);
    car.airborneTime = 0;
    car.position.set(0, 0.5, 85);
    const landSnap = score.update(car, 1 / 60, 0);
    expect(landSnap.activeLabel).toBe('MEGA JUMP');
    expect(landSnap.justMilestone).toBe(true);
    expect(landSnap.comboPoints).toBeGreaterThan(1500);

    // 4. CYBER SMASH: glancing low-G prop impact with minimal speed loss
    car.velocity.set(0, 0, 30);
    const ptsBeforeSmash = landSnap.comboPoints;
    const smashSnap = score.update(car, 1 / 60, 4.5);
    expect(smashSnap.comboPoints).toBeGreaterThanOrEqual(ptsBeforeSmash + 150);
    expect(smashSnap.activeKind).toBe('smash');

    // 5. HARD CRASH (> 14 G): breaks active unbanked combo!
    const crashSnap = score.update(car, 1 / 60, 22);
    expect(crashSnap.justBroken).toBe(true);
    expect(crashSnap.comboPoints).toBe(0);
    expect(crashSnap.multiplier).toBe(1);
    expect(crashSnap.totalEdds).toBe(0);
  });
});

describe('RaceManager (Holographic Street Races)', () => {
  it('tracks gates, timer, preview markers, finish, and localStorage best times in 2 draw calls', () => {
    Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true });

    const testRoute = {
      id: 'unit-sprint',
      mapId: 'test',
      name: 'UNIT SPRINT',
      subtitle: '3 Gates',
      start: { x: 0, z: 0, heading: 0 },
      gates: [
        { x: 0, z: 50, heading: 0, radius: 10 },
        { x: 0, z: 100, heading: 0, radius: 10 },
        { x: 0, z: 150, heading: 0, radius: 10 },
      ],
      distanceM: 150,
    };

    const manager = new RaceManager('test', FLAT, [testRoute]);
    expect(manager.group.children.length).toBe(2);
    expect(manager.group.visible).toBe(false);
    for (const child of manager.group.children) {
      expect(child.castShadow).toBe(false);
    }

    const car = new Vehicle(ALPINE_A110, FLAT);
    car.reset(25, 25, 1.5);

    const s0 = manager.start('unit-sprint', car, true);
    expect(s0.active).toBe(true);
    expect(s0.routeName).toBe('UNIT SPRINT');
    expect(s0.gateIndex).toBe(0);
    expect(s0.gateCount).toBe(3);
    expect(s0.hasPreviewGate).toBe(true);
    expect(s0.previewGateZ).toBe(100);
    expect(manager.group.visible).toBe(true);
    // Car was teleported cleanly to start line
    expect(car.position.x).toBeCloseTo(0, 3);
    expect(car.position.z).toBeCloseTo(0, 3);
    expect(manager.gateMarkers().length).toBe(3);
    expect(manager.gateMarkers()[0].active).toBe(true);

    // Floating 3D guidance arrow sits sleekly forward (+2m) and low above roof without clipping top edge
    const arrow = manager.group.getObjectByName('RaceGuidanceArrow') as THREE.Mesh;
    expect(arrow).toBeDefined();
    expect(arrow.position.z).toBeCloseTo(car.position.z + 2.0, 2);
    expect(arrow.position.y).toBeCloseTo(car.position.y + 1.5, 2);
    arrow.geometry.computeBoundingBox();
    expect(arrow.geometry.boundingBox!.max.z - arrow.geometry.boundingBox!.min.z).toBeLessThan(1.2);

    // Advance toward gate 1 without crossing yet
    car.position.set(0, 0.5, 30);
    const sMid = manager.update(car, 1.5);
    expect(sMid.justPassedGate).toBe(false);
    expect(sMid.elapsed).toBeCloseTo(1.5, 4);
    expect(sMid.distanceToGate).toBeCloseTo(20, 2);

    // Cross gate 1 at high speed (segment crossing from z=30 to z=70 skips straight across z=50!)
    car.position.set(0, 0.5, 70);
    const sG1 = manager.update(car, 1.0);
    expect(sG1.justPassedGate).toBe(true);
    expect(sG1.gateIndex).toBe(1);
    expect(sG1.nextGateZ).toBe(100);
    expect(manager.gateMarkers().length).toBe(2);

    // Pass gate 2
    car.position.set(0, 0.5, 102);
    const sG2 = manager.update(car, 1.25);
    expect(sG2.justPassedGate).toBe(true);
    expect(sG2.gateIndex).toBe(2);
    expect(sG2.hasPreviewGate).toBe(false);

    // Pass final gate 3 -> finish & record best time
    car.position.set(0, 0.5, 151);
    const sFin = manager.update(car, 1.25);
    expect(sFin.justPassedGate).toBe(true);
    expect(sFin.justFinished).toBe(true);
    expect(sFin.finished).toBe(true);
    expect(sFin.active).toBe(false);
    expect(sFin.elapsed).toBeCloseTo(5.0, 4);
    expect(sFin.bestTime).toBeCloseTo(5.0, 3);
    expect(sFin.isNewRecord).toBe(true);
    expect(manager.group.visible).toBe(false);
    expect(manager.getBestTime('unit-sprint')).toBeCloseTo(5.0, 3);

    // Second run that is slower should NOT overwrite bestTime
    manager.start('unit-sprint', car, true);
    car.position.set(0, 0.5, 50);
    manager.update(car, 3.0);
    car.position.set(0, 0.5, 100);
    manager.update(car, 3.0);
    car.position.set(0, 0.5, 150);
    const sSlow = manager.update(car, 3.0);
    expect(sSlow.finished).toBe(true);
    expect(sSlow.isNewRecord).toBe(false);
    expect(sSlow.bestTime).toBeCloseTo(5.0, 3);

    manager.dispose();
  });
});
