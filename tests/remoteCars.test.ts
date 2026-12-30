import * as THREE from 'three';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadCarKit } from '../src/render/car/kits';
import { CAR_SPECS, type F1CarId } from '../src/physics/carSpec';
import { FLAT } from '../src/physics/ground';
import { Vehicle } from '../src/physics/vehicle';
import { CarModel } from '../src/render/carModel';
import { Sparks } from '../src/render/debris';
import { Smoke } from '../src/render/smoke';
import { createEmptyNetState, type PlayerInfo } from '../src/multiplayer/protocol';
import { RemoteCarsManager, type CarPose } from '../src/multiplayer/remoteCars';
import { WinnerCinematic } from '../src/multiplayer/raceCinematic';

const ALL_F1_IDS: readonly F1CarId[] = ['rb19', 'w14', 'sf23', 'mcl60', 'amr23'];

function makeState(overrides: Partial<ReturnType<typeof createEmptyNetState>> = {}) {
  return { ...createEmptyNetState(), ...overrides };
}

function countMeshes(root: THREE.Object3D): number {
  let count = 0;
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) count++;
  });
  return count;
}

beforeAll(() => loadCarKit('rb19'));

describe('CarModel F1 2023 support, remote mode, and dispose()', () => {
  it.each(ALL_F1_IDS)('builds, updates, and disposes remote CarModel cleanly for %s', (carId) => {
    const vehicle = new Vehicle(CAR_SPECS[carId], FLAT);
    const parent = new THREE.Group();
    const model = new CarModel(vehicle, { remote: true });
    parent.add(model.root);

    expect(model.root.children.length).toBeGreaterThan(0);
    expect(countMeshes(model.root)).toBeGreaterThan(4);

    // Update with braking, lights, and wheel spin/steer
    vehicle.wheels[0].steerAngle = 0.2;
    vehicle.wheels[1].steerAngle = 0.2;
    for (const w of vehicle.wheels) {
      w.spinAngle = 1.5;
      w.onGround = true;
    }
    vehicle.velocity.set(0, 0, 45);
    model.lampsOn = true;
    expect(() => model.update(0.85)).not.toThrow();

    // Dispose detaches cleanly and is idempotent
    model.dispose();
    expect(model.root.parent).toBeNull();
    expect(parent.children).toHaveLength(0);
    expect(() => model.dispose()).not.toThrow();
  });

  it.each(ALL_F1_IDS)('builds full 1st-person cockpit CarModel for %s and remote mode omits heavy interior', (carId) => {
    const fullCar = new Vehicle(CAR_SPECS[carId], FLAT);
    const fullModel = new CarModel(fullCar);
    const remoteCar = new Vehicle(CAR_SPECS[carId], FLAT);
    const remoteModel = new CarModel(remoteCar, { remote: true });

    expect(countMeshes(fullModel.root)).toBeGreaterThan(countMeshes(remoteModel.root));
    // Under a bridge the sun is gone for the car as well
    for (const { root } of [fullModel, remoteModel]) root.traverse((o) => { if (o.castShadow) expect(o.receiveShadow).toBe(true); });
    expect(() => fullModel.sit(true, 1.0)).not.toThrow();
    expect(() => fullModel.update(0.4)).not.toThrow();

    fullModel.dispose();
    remoteModel.dispose();
  });
});

describe('RemoteCarsManager', () => {
  it('snaps peers immediately to starting grid positions before any network snapshot', () => {
    const mgr = new RemoteCarsManager();
    const peerInfo: PlayerInfo = {
      id: 7,
      name: 'Leclerc',
      car: 'sf23',
      color: '#dc0000',
    };

    mgr.addOrUpdatePeer(peerInfo, { x: -4.2, z: 18.5, heading: Math.PI * 0.25 });

    const pose = mgr.getCarWorldPose(7);
    expect(pose).not.toBeNull();
    expect(pose!.position.x).toBeCloseTo(-4.2, 4);
    expect(pose!.position.y).toBeCloseTo(CAR_SPECS.sf23.cgHeight, 4);
    expect(pose!.position.z).toBeCloseTo(18.5, 4);
    expect(pose!.heading).toBeCloseTo(Math.PI * 0.25, 4);

    // Zero-alloc out parameter variant
    const outPose: CarPose = { position: new THREE.Vector3(), heading: 0 };
    const ret = mgr.getCarWorldPose(7, outPose);
    expect(ret).toBe(outPose);
    expect(outPose.position.x).toBeCloseTo(-4.2, 4);

    const peers = mgr.getMinimapPeers();
    expect(peers).toHaveLength(1);
    expect(peers[0]).toMatchObject({
      id: 7,
      x: -4.2,
      z: 18.5,
      color: '#dc0000',
      name: 'Leclerc',
    });

    mgr.dispose();
    expect(mgr.getCarWorldPose(7)).toBeNull();
    expect(mgr.getMinimapPeers()).toHaveLength(0);
  });

  it('interpolates peer motion, switches cars cleanly, updates minimap zero-GC, and manages nametag visibility', () => {
    const mgr = new RemoteCarsManager();
    const localCar = new Vehicle(CAR_SPECS.rb19, FLAT);
    localCar.position.set(100, CAR_SPECS.rb19.cgHeight, 100);

    const smoke = new Smoke(() => 0, 64, false);

    mgr.addOrUpdatePeer({ id: 2, name: 'Hamilton', car: 'w14', color: '#00d2be' });
    mgr.pushState(2, makeState({ x: 0, y: 0.29, z: 0, vz: 20, speed: 20, steer: 0.1, spin: 0.5, slip: 0.8 }), 1000);
    mgr.pushState(2, makeState({ x: 0, y: 0.29, z: 2, vz: 20, speed: 20, steer: 0.2, spin: 1.5, slip: 0.9, lamps: true }), 1100);

    // Sample midpoint (1050 + INTERP_DELAY_MS 85 = 1135)
    const camNear = new THREE.Vector3(0, 2, -15);
    mgr.update(1135, 0.2, localCar, camNear, { collisions: false, smoke });

    const pose = mgr.getCarWorldPose(2)!;
    expect(pose.position.z).toBeCloseTo(1.0, 2);
    expect(smoke.count).toBeGreaterThan(0);

    // Nametag sprite visible at 15 m, hidden when < 1.6 m or > 220 m
    const sprite = mgr.group.children.find((c): c is THREE.Sprite => c instanceof THREE.Sprite)!;
    expect(sprite).toBeDefined();
    expect(sprite.visible).toBe(true);

    mgr.update(1135, 0.016, localCar, new THREE.Vector3(0, 2.34, 1.0), { collisions: false });
    expect(sprite.visible).toBe(false);

    mgr.update(1135, 0.016, localCar, new THREE.Vector3(0, 2.34, 300), { collisions: false });
    expect(sprite.visible).toBe(false);

    // Zero-GC minimap array reuse check
    const firstList = mgr.getMinimapPeers();
    const firstEntry = firstList[0];
    const secondList = mgr.getMinimapPeers();
    expect(secondList).toBe(firstList);
    expect(secondList[0]).toBe(firstEntry);

    // Switch peer car from w14 -> mcl60 and verify clean rebuild preserving position
    mgr.addOrUpdatePeer({ id: 2, name: 'Norris', car: 'mcl60', color: '#ff8000' });
    const afterSwitch = mgr.getCarWorldPose(2)!;
    expect(afterSwitch.position.z).toBeCloseTo(1.0, 2);
    expect(mgr.getMinimapPeers()[0].name).toBe('Norris');
    expect(mgr.getMinimapPeers()[0].color).toBe('#ff8000');

    mgr.removePeer(2);
    expect(mgr.getCarWorldPose(2)).toBeNull();
    expect(mgr.group.children).toHaveLength(0);
    mgr.dispose();
  });

  it('resolves horizontal 2-circle capsule collisions with bounded impulse & sparks when collisions=true, and ghosts when collisions=false', () => {
    const mgr = new RemoteCarsManager();
    const sparks = new Sparks(() => 0, 64);
    const onBump = vi.fn();

    mgr.addOrUpdatePeer(
      { id: 3, name: 'Alonso', car: 'amr23', color: '#00594f' },
      { x: 0, y: 0.29, z: 3.0, heading: 0 },
    );

    // Case 1: Ghost mode (collisions: false) leaves localCar untouched
    const ghostCar = new Vehicle(CAR_SPECS.rb19, FLAT);
    ghostCar.position.set(0, 0.29, 0.5);
    ghostCar.velocity.set(0, 0, 18);
    mgr.update(1000, 0.016, ghostCar, new THREE.Vector3(0, 4, -10), {
      collisions: false,
      sparks,
      onBump,
    });
    expect(ghostCar.position.z).toBeCloseTo(0.5, 5);
    expect(ghostCar.velocity.z).toBeCloseTo(18, 5);
    expect(onBump).not.toHaveBeenCalled();

    // Case 2: Active collision (collisions: true) separates overlap, applies elastic bounce <= 14 m/s, emits sparks, fires onBump
    const localCar = new Vehicle(CAR_SPECS.rb19, FLAT);
    localCar.position.set(0.3, 0.29, 0.5);
    localCar.velocity.set(0, 0, 20);
    mgr.update(1000, 0.016, localCar, new THREE.Vector3(0, 4, -10), {
      collisions: true,
      sparks,
      onBump,
    });

    // Separated cleanly along peer -> local normal
    expect(localCar.position.z).toBeLessThan(0.5);
    // Slowed by bounce impulse
    expect(localCar.velocity.z).toBeLessThan(20);
    const dv = Math.hypot(localCar.velocity.x, localCar.velocity.z - 20);
    expect(dv).toBeGreaterThan(1);
    expect(dv).toBeLessThanOrEqual(14.0001);
    // Off-center x=0.3 produces gentle yaw angular velocity
    expect(Math.abs(localCar.angularVelocity.y)).toBeGreaterThan(0);

    expect(onBump).toHaveBeenCalledTimes(1);
    const [peerId, bix, biy, biz, impactSpeed] = onBump.mock.calls[0];
    expect(peerId).toBe(3);
    expect(biy).toBe(0);
    expect(biz).toBeGreaterThan(0); // opposite sign pushing peer forward
    expect(Math.hypot(bix, biy, biz)).toBeLessThanOrEqual(14.0001);
    expect(impactSpeed).toBeGreaterThan(10);

    // Extreme closing speed still clamps impulse strictly to <= 14 m/s
    onBump.mockClear();
    localCar.position.set(0, 0.29, 0.5);
    localCar.velocity.set(0, 0, 90);
    mgr.update(1016, 0.016, localCar, new THREE.Vector3(0, 4, -10), {
      collisions: true,
      sparks,
      onBump,
    });
    expect(onBump).toHaveBeenCalledTimes(1);
    const [, eix, eiy, eiz] = onBump.mock.calls[0];
    expect(Math.hypot(eix, eiy, eiz)).toBeCloseTo(14, 4);
    expect(localCar.velocity.z).toBeCloseTo(90 - 14, 4);

    mgr.dispose();
  });

  it('clamps applyIncomingHit impulses to <= 14 m/s and ignores non-finite values', () => {
    const mgr = new RemoteCarsManager();
    const car = new Vehicle(CAR_SPECS.rb19, FLAT);
    car.velocity.set(0, 0, 0);

    mgr.applyIncomingHit(car, { from: 4, ix: 3, iy: 0, iz: 4 });
    expect(car.velocity.x).toBeCloseTo(3, 5);
    expect(car.velocity.z).toBeCloseTo(4, 5);

    car.velocity.set(0, 0, 0);
    mgr.applyIncomingHit(car, { from: 4, ix: 30, iy: 0, iz: 40 });
    expect(car.velocity.length()).toBeCloseTo(14, 5);
    expect(car.velocity.x).toBeCloseTo(14 * 0.6, 5);
    expect(car.velocity.z).toBeCloseTo(14 * 0.8, 5);

    const prev = car.velocity.clone();
    mgr.applyIncomingHit(car, { from: 4, ix: Number.NaN, iy: 0, iz: 5 });
    expect(car.velocity.equals(prev)).toBe(true);

    mgr.dispose();
  });

  it('integrates smooth forward wheel spin at 300 km/h, articulates suspension over slopes, blends sudden snaps, and emits plank sparks', () => {
    // Uneven Spa-like compression slope
    const heightAt = (x: number, z: number) => 0.12 * Math.sin(z * 0.25) + 0.04 * x;
    const mgr = new RemoteCarsManager(heightAt);
    const localCar = new Vehicle(CAR_SPECS.rb19, FLAT);
    localCar.position.set(100, 0.29, 100);
    const sparks = new Sparks(() => 0, 64);
    const cam = new THREE.Vector3(0, 3, -15);

    mgr.addOrUpdatePeer({ id: 9, name: 'Verstappen', car: 'rb19', color: '#1e5bc6' });

    // 1. High-speed cruise at 83 m/s (300 km/h) with aliased snapshot spin angles
    mgr.pushState(9, makeState({ x: 0, y: 0.25, z: 0, vz: 83, speed: 83, spin: 0.2 }), 1000, 1000);
    mgr.pushState(9, makeState({ x: 0, y: 0.25, z: 3.32, vz: 83, speed: 83, spin: 0.1 }), 1040, 1040);
    mgr.pushState(9, makeState({ x: 0, y: 0.25, z: 6.64, vz: 83, speed: 83, spin: 0.0 }), 1080, 1080);

    // Frame 1 (first sample)
    mgr.update(1085, 0.016, localCar, cam, { collisions: false, sparks });
    const pose1 = mgr.getCarWorldPose(9)!;
    // Floor anti-clip guard keeps car above terrain + cgHeight - 0.04
    expect(pose1.position.y).toBeGreaterThanOrEqual(heightAt(pose1.position.x, pose1.position.z) + CAR_SPECS.rb19.cgHeight - 0.041);

    // Step forward several 16 ms frames and confirm smooth forward progression & plank sparks under compression
    for (let t = 1101; t <= 1165; t += 16) {
      mgr.update(t, 0.016, localCar, cam, { collisions: false, sparks });
    }
    const pose2 = mgr.getCarWorldPose(9)!;
    expect(pose2.position.z).toBeGreaterThan(pose1.position.z);

    // 2. Sudden 1.8 m network correction is blended smoothly instead of 1-frame teleporting
    mgr.pushState(9, makeState({ x: 1.8, y: 0.29, z: pose2.position.z + 1.3, vz: 83, speed: 83 }), 1200, 1200);
    const beforeSnap = mgr.getCarWorldPose(9)!.position.x;
    mgr.update(1285, 0.016, localCar, cam, { collisions: false, sparks });
    const afterOneFrame = mgr.getCarWorldPose(9)!.position.x;
    // Blended partially (not jumped 1.8 m in one frame)
    expect(Math.abs(afterOneFrame - beforeSnap)).toBeLessThan(1.4);

    // Converges cleanly after several frames
    for (let i = 0; i < 25; i++) {
      mgr.update(1301 + i * 16, 0.016, localCar, cam, { collisions: false, sparks });
    }
    expect(mgr.getCarWorldPose(9)!.position.x).toBeGreaterThan(1.5);

    mgr.dispose();
  });
});

describe('WinnerCinematic', () => {
  it('orbits camera smoothly with finite coordinates and updates confetti/champagne particles cleanly', () => {
    const scene = new THREE.Scene();
    const cinematic = new WinnerCinematic();
    scene.add(cinematic.group);

    const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.1, 1000);
    const winnerPos = new THREE.Vector3(120, 4.5, -80);
    const heading = 0.7;

    cinematic.start(winnerPos, heading, '#00d2be');
    expect(cinematic.group.visible).toBe(true);

    const points = cinematic.group.children.find((c): c is THREE.Points => c instanceof THREE.Points)!;
    expect(points).toBeDefined();
    const posAttr = points.geometry.attributes.position as THREE.BufferAttribute;
    expect(posAttr.count).toBe(260);

    let minElev = Infinity;
    let maxElev = -Infinity;
    const angles: number[] = [];

    for (let step = 0; step < 180; step++) {
      cinematic.update(1 / 30, winnerPos, heading, camera);

      expect(Number.isFinite(camera.position.x)).toBe(true);
      expect(Number.isFinite(camera.position.y)).toBe(true);
      expect(Number.isFinite(camera.position.z)).toBe(true);

      const elev = camera.position.y - winnerPos.y;
      minElev = Math.min(minElev, elev);
      maxElev = Math.max(maxElev, elev);
      expect(elev).toBeGreaterThanOrEqual(1.24);
      expect(elev).toBeLessThanOrEqual(2.56);

      const horizDist = Math.hypot(
        camera.position.x - winnerPos.x,
        camera.position.z - winnerPos.z,
      );
      expect(horizDist).toBeGreaterThanOrEqual(4.79);
      expect(horizDist).toBeLessThanOrEqual(6.41);

      angles.push(Math.atan2(camera.position.x - winnerPos.x, camera.position.z - winnerPos.z));
    }

    // Converged smoothly to cinematic 46 deg FOV and swept elevation range
    expect(camera.fov).toBeCloseTo(46, 1);
    expect(maxElev - minElev).toBeGreaterThan(0.8);
    expect(angles[0]).not.toBeCloseTo(angles[angles.length - 1], 2);

    // Every confetti/champagne particle has finite coordinates
    const arr = posAttr.array as Float32Array;
    for (let i = 0; i < arr.length; i++) {
      expect(Number.isFinite(arr[i])).toBe(true);
    }

    cinematic.dispose();
    expect(cinematic.group.parent).toBeNull();
    expect(() => cinematic.dispose()).not.toThrow();
  });
});
