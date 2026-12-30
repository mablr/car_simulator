import * as THREE from 'three';
import { CAR_SPECS } from '../physics/carSpec';
import { FLAT } from '../physics/ground';
import { clamp, smoothstep } from '../physics/util';
import { Vehicle } from '../physics/vehicle';
import { type RemoteCar, RemoteCarStore } from '../render/car/remoteCar';
import type { Sparks } from '../render/debris';
import { GRAVEL_DUST, type Smoke } from '../render/smoke';
import { CarInterpolator } from './interpolator';
import {
  createEmptyNetState,
  isF1CarId,
  type CarNetState,
  type F1CarId,
  type HitEvent,
  type PlayerInfo,
} from './protocol';

const NAMETAG_Y_OFFSET = 2.05;
const NAMETAG_MIN_DIST = 1.6;
const NAMETAG_MAX_DIST = 220;
const NAMETAG_ASPECT = 4;

const CAPSULE_RADIUS = 0.92;
const CAPSULE_OFFSET = 1.35;
const CAPSULE_MIN_DIST = CAPSULE_RADIUS * 2;
const CAPSULE_MIN_DIST_SQ = CAPSULE_MIN_DIST * CAPSULE_MIN_DIST;
const BROADPHASE_DIST_SQ = 5.0 * 5.0;
const MAX_VERTICAL_DIFF = 1.6;
const COLLISION_RESTITUTION = 0.35;
const MAX_IMPULSE = 14;
/** Nothing heard of a car for so long, ms: its driver has lost the line, and nobody must run into what stays behind */
const SILENT_AFTER_MS = 2000;
/** How visible its name still is */
const SILENT_NAMETAG = 0.35;

const TIRE_SMOKE_TINT = [0.58, 0.61, 0.67] as const;
const SMOKE_EMIT_INTERVAL_S = 0.12;
const PLANK_SPARK_INTERVAL_S = 0.07;
const TWO_PI = Math.PI * 2;
const ERROR_SNAP_MIN_SQ = 0.12 * 0.12;
const ERROR_SNAP_MAX_SQ = 14.0 * 14.0;
const MAX_ERROR_OFFSET = 4.0;
const ERROR_DECAY_RATE = 12;
const QUAT_SMOOTH_RATE = 14;
const SUSP_MIN_TRAVEL = -0.055;
const SUSP_MAX_TRAVEL = 0.065;

export interface MinimapPeer {
  id: number;
  x: number;
  z: number;
  heading: number;
  color: string;
  name: string;
}

export interface CarPose {
  position: THREE.Vector3;
  heading: number;
}

export interface RemoteCarsUpdateOptions {
  collisions: boolean;
  smoke?: Smoke;
  sparks?: Sparks;
  onBump?: (peerId: number, ix: number, iy: number, iz: number, impactSpeed: number) => void;
}

interface RemotePeerEntry {
  info: PlayerInfo;
  vehicle: Vehicle;
  model: RemoteCar;
  interp: CarInterpolator;
  nametag: THREE.Sprite;
  nametagMat: THREE.SpriteMaterial;
  hasState: boolean;
  heardAt: number;
  smokeTimer: number;
  plankSparkTimer: number;
  lastSlip: number;
  lastOnDirt: boolean;
  lastSpeed: number;
  errPos: THREE.Vector3;
  visQuat: THREE.Quaternion;
  lastTargetPos: THREE.Vector3;
  lastTargetVel: THREE.Vector3;
  lastSampleT: number;
  wheelSpin: number;
  smoothSteer: number;
  smoothBrake: number;
  prevFwdSpeed: number;
  smoothAccelZ: number;
}

function wrapAngle(a: number): number {
  let diff = a % TWO_PI;
  if (diff > Math.PI) diff -= TWO_PI;
  else if (diff < -Math.PI) diff += TWO_PI;
  return diff;
}

function headingFromQuat(q: THREE.Quaternion): number {
  return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
}

function setHeadingQuat(q: THREE.Quaternion, heading: number): void {
  const h2 = heading * 0.5;
  q.set(0, Math.sin(h2), 0, Math.cos(h2));
}

function createNametagTexture(name: string, color: string): THREE.Texture {
  if (typeof document === 'undefined') {
    const data = new Uint8Array([
      16, 20, 28, 220, 16, 20, 28, 220,
      16, 20, 28, 220, 16, 20, 28, 220,
    ]);
    const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  const width = 512;
  const height = 128;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const data = new Uint8Array([
      16, 20, 28, 220, 16, 20, 28, 220,
      16, 20, 28, 220, 16, 20, 28, 220,
    ]);
    const tex = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  ctx.clearRect(0, 0, width, height);

  const label = name.trim().slice(0, 18) || 'Driver';
  const dotColor = color && color.trim().length > 0 ? color : '#39c5ff';

  ctx.font = '700 44px "Helvetica Neue", Helvetica, Arial, sans-serif';
  const textWidth = Math.min(340, ctx.measureText(label).width);
  const dotRadius = 15;
  const padX = 28;
  const gap = 20;
  const pillW = Math.min(width - 16, padX * 2 + dotRadius * 2 + gap + textWidth);
  const pillH = 84;
  const pillX = (width - pillW) * 0.5;
  const pillY = (height - pillH) * 0.5;
  const radius = pillH * 0.5;

  // Dark rounded pill background
  ctx.beginPath();
  ctx.moveTo(pillX + radius, pillY);
  ctx.lineTo(pillX + pillW - radius, pillY);
  ctx.arcTo(pillX + pillW, pillY, pillX + pillW, pillY + radius, radius);
  ctx.arcTo(pillX + pillW, pillY + pillH, pillX + pillW - radius, pillY + pillH, radius);
  ctx.lineTo(pillX + radius, pillY + pillH);
  ctx.arcTo(pillX, pillY + pillH, pillX, pillY + pillH - radius, radius);
  ctx.arcTo(pillX, pillY, pillX + radius, pillY, radius);
  ctx.closePath();

  ctx.fillStyle = 'rgba(10, 14, 22, 0.84)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.stroke();

  // Colored team dot
  const dotCx = pillX + padX + dotRadius;
  const dotCy = height * 0.5;
  ctx.beginPath();
  ctx.arc(dotCx, dotCy, dotRadius, 0, Math.PI * 2);
  ctx.fillStyle = dotColor;
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.stroke();

  // Crisp white driver name
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, dotCx + dotRadius + gap, dotCy + 1, 340);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function createNametagSprite(name: string, color: string): {
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
} {
  const map = createNametagTexture(name, color);
  const material = new THREE.SpriteMaterial({
    map,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    fog: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(2.2, 2.2 / NAMETAG_ASPECT, 1);
  sprite.renderOrder = 8;
  sprite.frustumCulled = false;
  return { sprite, material };
}

function resolveF1Spec(car: F1CarId) {
  return CAR_SPECS[isF1CarId(car) ? car : 'rb19'];
}

export class RemoteCarsManager {
  readonly group = new THREE.Group();

  private readonly peers = new Map<number, RemotePeerEntry>();
  private readonly store = new RemoteCarStore();
  private readonly sampleState: CarNetState = createEmptyNetState();
  private readonly smokePos = new THREE.Vector3();
  private readonly contactPos = new THREE.Vector3();
  private readonly sparkVel = new THREE.Vector3();
  private readonly targetQuat = new THREE.Quaternion();
  private readonly wheelLocal = new THREE.Vector3();
  private readonly wheelWorld = new THREE.Vector3();
  private readonly minimapPool: MinimapPeer[] = [];
  private readonly minimapView: MinimapPeer[] = [];
  private readonly heightAt?: (x: number, z: number) => number;

  constructor(heightAt?: (x: number, z: number) => number) {
    this.heightAt = heightAt;
  }

  addOrUpdatePeer(
    info: PlayerInfo,
    initialPos?: { x: number; y?: number; z: number; heading?: number },
  ): void {
    const carId: F1CarId = isF1CarId(info.car) ? info.car : 'rb19';
    const existing = this.peers.get(info.id);

    if (existing) {
      const carChanged = existing.info.car !== carId;
      const tagChanged = existing.info.name !== info.name || existing.info.color !== info.color;

      existing.info = { id: info.id, name: info.name, car: carId, color: info.color };

      if (carChanged) {
        const prevPos = existing.vehicle.position.clone();
        const prevQuat = existing.vehicle.orientation.clone();
        const prevVel = existing.vehicle.velocity.clone();
        const prevLamps = existing.model.lampsOn;

        this.group.remove(existing.model.root);
        existing.model.dispose();

        const nextVehicle = new Vehicle(resolveF1Spec(carId), FLAT);
        nextVehicle.position.copy(prevPos);
        nextVehicle.orientation.copy(prevQuat);
        nextVehicle.velocity.copy(prevVel);
        for (let i = 0; i < 4; i++) nextVehicle.wheels[i].onGround = true;

        const nextModel = this.store.make(nextVehicle, carId);
        nextModel.lampsOn = prevLamps;
        this.group.add(nextModel.root);

        existing.vehicle = nextVehicle;
        existing.model = nextModel;
      }

      if (tagChanged) {
        const oldMap = existing.nametagMat.map;
        existing.nametagMat.map = createNametagTexture(info.name, info.color);
        existing.nametagMat.needsUpdate = true;
        oldMap?.dispose();
      }

      if (initialPos) {
        this.snapPeerToInitial(existing, initialPos);
      } else if (carChanged) {
        existing.model.update(0);
      }
      return;
    }

    const vehicle = new Vehicle(resolveF1Spec(carId), FLAT);
    for (let i = 0; i < 4; i++) vehicle.wheels[i].onGround = true;
    const model = this.store.make(vehicle, carId);
    this.group.add(model.root);

    const { sprite: nametag, material: nametagMat } = createNametagSprite(info.name, info.color);
    this.group.add(nametag);

    const entry: RemotePeerEntry = {
      info: { id: info.id, name: info.name, car: carId, color: info.color },
      vehicle,
      model,
      interp: new CarInterpolator(),
      nametag,
      nametagMat,
      hasState: false,
      heardAt: 0,
      smokeTimer: SMOKE_EMIT_INTERVAL_S,
      plankSparkTimer: PLANK_SPARK_INTERVAL_S,
      lastSlip: 0,
      lastOnDirt: false,
      lastSpeed: 0,
      errPos: new THREE.Vector3(),
      visQuat: vehicle.orientation.clone(),
      lastTargetPos: vehicle.position.clone(),
      lastTargetVel: new THREE.Vector3(),
      lastSampleT: -Infinity,
      wheelSpin: 0,
      smoothSteer: 0,
      smoothBrake: 0,
      prevFwdSpeed: 0,
      smoothAccelZ: 0,
    };

    if (initialPos) {
      this.snapPeerToInitial(entry, initialPos);
    } else {
      nametag.position.set(
        vehicle.position.x,
        vehicle.position.y + NAMETAG_Y_OFFSET,
        vehicle.position.z,
      );
      model.update(0);
    }

    this.peers.set(info.id, entry);
  }

  private snapPeerToInitial(
    peer: RemotePeerEntry,
    pos: { x: number; y?: number; z: number; heading?: number },
  ): void {
    const { vehicle, model, nametag, interp } = peer;
    const x = Number.isFinite(pos.x) ? pos.x : 0;
    const z = Number.isFinite(pos.z) ? pos.z : 0;
    const y =
      pos.y !== undefined && Number.isFinite(pos.y)
        ? pos.y
        : (this.heightAt ? this.heightAt(x, z) : 0) + vehicle.spec.cgHeight;
    const heading = pos.heading !== undefined && Number.isFinite(pos.heading) ? pos.heading : 0;

    interp.reset();
    peer.hasState = false;
    peer.lastSlip = 0;
    peer.lastOnDirt = false;
    peer.lastSpeed = 0;
    peer.errPos.set(0, 0, 0);
    peer.wheelSpin = 0;
    peer.smoothSteer = 0;
    peer.smoothBrake = 0;
    peer.prevFwdSpeed = 0;
    peer.smoothAccelZ = 0;
    peer.plankSparkTimer = PLANK_SPARK_INTERVAL_S;

    vehicle.position.set(x, y, z);
    setHeadingQuat(vehicle.orientation, heading);
    peer.visQuat.copy(vehicle.orientation);
    peer.lastTargetPos.set(x, y, z);
    peer.lastTargetVel.set(0, 0, 0);
    peer.lastSampleT = -Infinity;
    vehicle.velocity.set(0, 0, 0);
    vehicle.angularVelocity.set(0, 0, 0);
    vehicle.acceleration.set(0, 0, 0);
    vehicle.drivetrain.gear = 1;
    for (let i = 0; i < 4; i++) {
      const w = vehicle.wheels[i];
      w.steerAngle = 0;
      w.spinAngle = 0;
      w.travel = 0;
      w.onGround = true;
    }

    model.update(0);
    nametag.position.set(x, y + NAMETAG_Y_OFFSET, z);
  }

  pushState(id: number, state: CarNetState, arrivalMs: number, sourceTimeMs?: number): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    peer.heardAt = arrivalMs;
    peer.interp.push(state, arrivalMs, sourceTimeMs);
  }

  removePeer(id: number): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.group.remove(peer.model.root);
    peer.model.dispose();
    this.group.remove(peer.nametag);
    peer.nametagMat.map?.dispose();
    peer.nametagMat.dispose();
    peer.nametag.geometry.dispose();
    this.peers.delete(id);
  }

  clear(): void {
    for (const id of [...this.peers.keys()]) {
      this.removePeer(id);
    }
    this.minimapView.length = 0;
  }

  update(
    nowMs: number,
    dt: number,
    localCar: Vehicle,
    cameraPos: THREE.Vector3,
    opts: RemoteCarsUpdateOptions,
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    const s = this.sampleState;

    // Precompute local horizontal forward basis for capsule collision checks
    const lq = localCar.orientation;
    let lfx = 2 * (lq.x * lq.z + lq.w * lq.y);
    let lfz = 1 - 2 * (lq.x * lq.x + lq.y * lq.y);
    const lLen = Math.hypot(lfx, lfz);
    if (lLen > 1e-5) {
      lfx /= lLen;
      lfz /= lLen;
    } else {
      lfx = 0;
      lfz = 1;
    }

    for (const peer of this.peers.values()) {
      const { vehicle, model, nametag, nametagMat } = peer;
      const silent = peer.hasState && nowMs - peer.heardAt > SILENT_AFTER_MS;

      if (peer.interp.sample(nowMs, s)) {
        const firstFrame = !peer.hasState;
        peer.hasState = true;

        this.targetQuat.set(s.qx, s.qy, s.qz, s.qw);
        if (this.targetQuat.lengthSq() > 1e-12) this.targetQuat.normalize();
        else this.targetQuat.identity();

        // Signed forward velocity along car nose for physical wheel rotation & ERS harvesting
        const tq = this.targetQuat;
        let pfx = 2 * (tq.x * tq.z + tq.w * tq.y);
        let pfz = 1 - 2 * (tq.x * tq.x + tq.y * tq.y);
        const pfLen = Math.hypot(pfx, pfz);
        if (pfLen > 1e-5) {
          pfx /= pfLen;
          pfz /= pfLen;
        } else {
          pfx = 0;
          pfz = 1;
        }
        const fwdSpeed = s.vx * pfx + s.vz * pfz;

        const jumpDx = s.x - peer.lastTargetPos.x;
        const jumpDy = s.y - peer.lastTargetPos.y;
        const jumpDz = s.z - peer.lastTargetPos.z;
        const jumpSq = jumpDx * jumpDx + jumpDy * jumpDy + jumpDz * jumpDz;

        if (firstFrame || safeDt <= 0 || jumpSq >= ERROR_SNAP_MAX_SQ) {
          peer.errPos.set(0, 0, 0);
          peer.visQuat.copy(this.targetQuat);
          peer.wheelSpin = s.spin;
          peer.smoothSteer = s.steer;
          peer.smoothBrake = s.brake;
          peer.prevFwdSpeed = fwdSpeed;
          peer.smoothAccelZ = 0;
        } else {
          // Fold any sudden network/extrapolation snap into a smooth exponentially decaying offset
          const sampleDt =
            peer.lastSampleT > -Infinity ? clamp((s.t - peer.lastSampleT) * 0.001, 0, 0.1) : 0;
          const predX = peer.lastTargetPos.x + peer.lastTargetVel.x * sampleDt;
          const predY = peer.lastTargetPos.y + peer.lastTargetVel.y * sampleDt;
          const predZ = peer.lastTargetPos.z + peer.lastTargetVel.z * sampleDt;
          const resX = s.x - predX;
          const resY = s.y - predY;
          const resZ = s.z - predZ;
          const resSq = resX * resX + resY * resY + resZ * resZ;
          if (resSq > ERROR_SNAP_MIN_SQ && resSq < ERROR_SNAP_MAX_SQ) {
            peer.errPos.x -= resX;
            peer.errPos.y -= resY;
            peer.errPos.z -= resZ;
            const errLen = peer.errPos.length();
            if (errLen > MAX_ERROR_OFFSET) {
              peer.errPos.multiplyScalar(MAX_ERROR_OFFSET / errLen);
            }
          }

          const decay = Math.exp(-ERROR_DECAY_RATE * safeDt);
          peer.errPos.multiplyScalar(decay);
          if (peer.errPos.lengthSq() < 1e-8) peer.errPos.set(0, 0, 0);

          // Smoothly slerp orientation across sudden angle corrections
          const qDot = Math.abs(peer.visQuat.dot(this.targetQuat));
          if (qDot < 0.9992 && qDot > 0.5) {
            peer.visQuat.slerp(this.targetQuat, 1 - Math.exp(-QUAT_SMOOTH_RATE * safeDt));
          } else {
            peer.visQuat.copy(this.targetQuat);
          }

          // Continuous physical wheel spin (eliminates high-speed > 42 km/h backwards aliasing)
          const wheelRadius = vehicle.wheels[2].tire.radius;
          peer.wheelSpin = (peer.wheelSpin + (fwdSpeed / wheelRadius) * safeDt) % TWO_PI;
          if (peer.wheelSpin < 0) peer.wheelSpin += TWO_PI;
          if (Math.abs(fwdSpeed) < 3) {
            peer.wheelSpin += wrapAngle(s.spin - peer.wheelSpin) * (1 - Math.exp(-10 * safeDt));
          }

          // Smooth front steering & braking so wheels and brake glow never step-twitch
          const ctrlAlpha = 1 - Math.exp(-20 * safeDt);
          peer.smoothSteer += (s.steer - peer.smoothSteer) * ctrlAlpha;
          peer.smoothBrake += (s.brake - peer.smoothBrake) * ctrlAlpha;

          // Longitudinal acceleration feeds CarModel's FIA ERS rear harvest blinking LED
          const instAccel = clamp((fwdSpeed - peer.prevFwdSpeed) / safeDt, -55, 25);
          peer.smoothAccelZ += (instAccel - peer.smoothAccelZ) * (1 - Math.exp(-8 * safeDt));
          peer.prevFwdSpeed = fwdSpeed;
        }

        peer.lastTargetPos.set(s.x, s.y, s.z);
        peer.lastTargetVel.set(s.vx, s.vy, s.vz);
        peer.lastSampleT = s.t;

        vehicle.position.set(
          s.x + peer.errPos.x,
          s.y + peer.errPos.y,
          s.z + peer.errPos.z,
        );
        vehicle.orientation.copy(peer.visQuat);
        vehicle.velocity.set(s.vx, s.vy, s.vz);
        vehicle.acceleration.set(0, 0, peer.smoothAccelZ);

        // Ground conformity & dynamic 4-wheel F1 suspension travel
        if (this.heightAt) {
          const centerGround = this.heightAt(vehicle.position.x, vehicle.position.z);
          const minY = centerGround + vehicle.spec.cgHeight - 0.04;
          if (vehicle.position.y < minY && vehicle.position.y > centerGround - 1.5) {
            vehicle.position.y = minY;
          }

          const suspAlpha = firstFrame || safeDt <= 0 ? 1 : 1 - Math.exp(-24 * safeDt);
          for (let i = 0; i < 4; i++) {
            const w = vehicle.wheels[i];
            this.wheelLocal.set(w.side * w.axle.halfTrack, w.hubY, w.axle.z);
            this.wheelWorld
              .copy(this.wheelLocal)
              .applyQuaternion(vehicle.orientation)
              .add(vehicle.position);
            const gy = this.heightAt(this.wheelWorld.x, this.wheelWorld.z);
            const rawTravel = gy - (this.wheelWorld.y - w.tire.radius);
            const targetTravel = clamp(rawTravel, SUSP_MIN_TRAVEL, SUSP_MAX_TRAVEL);
            w.travel += (targetTravel - w.travel) * suspAlpha;
            w.onGround = rawTravel > -0.06;
          }
        } else {
          for (let i = 0; i < 4; i++) {
            vehicle.wheels[i].onGround = true;
          }
        }

        vehicle.wheels[0].steerAngle = peer.smoothSteer;
        vehicle.wheels[1].steerAngle = peer.smoothSteer;
        for (let i = 0; i < 4; i++) {
          vehicle.wheels[i].spinAngle = peer.wheelSpin;
        }

        vehicle.drivetrain.gear = s.rev ? -1 : 1;
        model.lampsOn = s.lamps;
        peer.lastSlip = s.slip;
        peer.lastOnDirt = s.onDirt;
        peer.lastSpeed = s.speed;

        model.update(peer.smoothBrake);
      } else {
        model.update(0);
      }

      // Floating 3D nametag position, distance scale, and smooth alpha fade
      const px = vehicle.position.x;
      const py = vehicle.position.y;
      const pz = vehicle.position.z;
      nametag.position.set(px, py + NAMETAG_Y_OFFSET, pz);

      const cdx = px - cameraPos.x;
      const cdy = py + NAMETAG_Y_OFFSET - cameraPos.y;
      const cdz = pz - cameraPos.z;
      const camDist = Math.hypot(cdx, cdy, cdz);
      model.seenFrom(camDist);

      if (camDist > NAMETAG_MAX_DIST || camDist < NAMETAG_MIN_DIST) {
        nametag.visible = false;
      } else {
        nametag.visible = true;
        const height = clamp(0.4 + camDist * 0.017, 0.42, 2.5);
        nametag.scale.set(height * NAMETAG_ASPECT, height, 1);
        const nearFade = smoothstep(NAMETAG_MIN_DIST, 4.2, camDist);
        const farFade = 1 - smoothstep(160, NAMETAG_MAX_DIST, camDist);
        nametagMat.opacity = nearFade * farFade * (silent ? SILENT_NAMETAG : 0.94);
      }

      if (opts.smoke && peer.hasState) opts.smoke.behind(vehicle, safeDt, cameraPos);

      // Dual rear-wheel tire smoke / gravel dust trail for slipping or off-track remote F1 cars
      if (opts.smoke && peer.hasState && (peer.lastSlip > 0.5 || (peer.lastOnDirt && peer.lastSpeed > 8))) {
        peer.smokeTimer += safeDt;
        if (peer.smokeTimer >= SMOKE_EMIT_INTERVAL_S) {
          peer.smokeTimer = 0;
          const tint = peer.lastOnDirt ? GRAVEL_DUST : TIRE_SMOKE_TINT;
          const strength = peer.lastOnDirt
            ? clamp(0.18 + peer.lastSpeed * 0.008, 0.2, 0.42)
            : clamp(0.2 + peer.lastSlip * 0.16, 0.2, 0.4);
          const halfTrack = vehicle.spec.rear.halfTrack;
          for (const side of [-1, 1]) {
            this.smokePos
              .set(side * halfTrack, -vehicle.spec.cgHeight + 0.14, vehicle.spec.rear.z)
              .applyQuaternion(vehicle.orientation)
              .add(vehicle.position);
            opts.smoke.burst(this.smokePos, vehicle.velocity, tint, strength * 0.85);
          }
        }
      } else {
        peer.smokeTimer = SMOKE_EMIT_INTERVAL_S;
      }

      // Subtle high-speed F1 titanium skid-block sparks under heavy Spa compressions
      const avgRearTravel = (vehicle.wheels[2].travel + vehicle.wheels[3].travel) * 0.5;
      if (opts.sparks && this.heightAt && peer.hasState && peer.lastSpeed > 55 && avgRearTravel > 0.025) {
        peer.plankSparkTimer += safeDt;
        if (peer.plankSparkTimer >= PLANK_SPARK_INTERVAL_S) {
          peer.plankSparkTimer = 0;
          this.contactPos
            .set(0, -vehicle.spec.cgHeight + 0.05, vehicle.spec.rear.z * 0.65)
            .applyQuaternion(vehicle.orientation)
            .add(vehicle.position);
          this.sparkVel.set(
            vehicle.velocity.x * 0.22,
            0.55 + Math.random() * 0.45,
            vehicle.velocity.z * 0.22,
          );
          for (let k = 0; k < 3; k++) {
            opts.sparks.emit(this.contactPos, this.sparkVel, 3.2);
          }
        }
      } else {
        peer.plankSparkTimer = PLANK_SPARK_INTERVAL_S;
      }

      // Horizontal 2-circle capsule car-to-car collision resolution
      if (opts.collisions && !silent) {
        this.resolveCollision(localCar, lfx, lfz, peer, opts);
      }
    }
  }

  private resolveCollision(
    localCar: Vehicle,
    lfx: number,
    lfz: number,
    peer: RemotePeerEntry,
    opts: RemoteCarsUpdateOptions,
  ): void {
    const pv = peer.vehicle;
    if (Math.abs(localCar.position.y - pv.position.y) >= MAX_VERTICAL_DIFF) return;

    const cdx = localCar.position.x - pv.position.x;
    const cdz = localCar.position.z - pv.position.z;
    if (cdx * cdx + cdz * cdz > BROADPHASE_DIST_SQ) return;

    const pq = pv.orientation;
    let pfx = 2 * (pq.x * pq.z + pq.w * pq.y);
    let pfz = 1 - 2 * (pq.x * pq.x + pq.y * pq.y);
    const pLen = Math.hypot(pfx, pfz);
    if (pLen > 1e-5) {
      pfx /= pLen;
      pfz /= pLen;
    } else {
      pfx = 0;
      pfz = 1;
    }

    let bestPen = 0;
    let bestNx = 1;
    let bestNz = 0;
    let bestContactX = localCar.position.x;
    let bestContactZ = localCar.position.z;
    let bestArmX = 0;
    let bestArmZ = 0;

    for (let ai = 0; ai < 2; ai++) {
      const aSign = ai === 0 ? 1 : -1;
      const armX = aSign * CAPSULE_OFFSET * lfx;
      const armZ = aSign * CAPSULE_OFFSET * lfz;
      const ax = localCar.position.x + armX;
      const az = localCar.position.z + armZ;

      for (let bi = 0; bi < 2; bi++) {
        const bSign = bi === 0 ? 1 : -1;
        const bx = pv.position.x + bSign * CAPSULE_OFFSET * pfx;
        const bz = pv.position.z + bSign * CAPSULE_OFFSET * pfz;

        const dx = ax - bx;
        const dz = az - bz;
        const distSq = dx * dx + dz * dz;
        if (distSq >= CAPSULE_MIN_DIST_SQ) continue;

        const dist = Math.sqrt(distSq);
        const tunneled = dx * cdx + dz * cdz < 0;
        const pen = tunneled ? CAPSULE_MIN_DIST + dist : CAPSULE_MIN_DIST - dist;
        if (pen <= bestPen) continue;

        bestPen = pen;
        if (!tunneled && dist > 1e-5) {
          bestNx = dx / dist;
          bestNz = dz / dist;
        } else {
          const cLen = Math.hypot(cdx, cdz);
          if (cLen > 1e-5) {
            bestNx = cdx / cLen;
            bestNz = cdz / cLen;
          } else {
            bestNx = lfz;
            bestNz = -lfx;
          }
        }
        bestContactX = (ax + bx) * 0.5;
        bestContactZ = (az + bz) * 0.5;
        bestArmX = armX;
        bestArmZ = armZ;
      }
    }

    if (bestPen <= 0) return;

    // 1. Push local car cleanly out of overlap
    localCar.position.x += bestNx * bestPen;
    localCar.position.z += bestNz * bestPen;

    // 2. Relative velocity along collision normal (peer -> local)
    const relVx = localCar.velocity.x - pv.velocity.x;
    const relVz = localCar.velocity.z - pv.velocity.z;
    const vn = relVx * bestNx + relVz * bestNz;

    if (vn < 0) {
      const impactSpeed = -vn;
      const impMag = Math.min(MAX_IMPULSE, 0.5 * (1 + COLLISION_RESTITUTION) * impactSpeed);
      const impX = bestNx * impMag;
      const impZ = bestNz * impMag;

      localCar.velocity.x += impX;
      localCar.velocity.z += impZ;

      // Gentle yaw torque from off-center contact lever arm (r_circle x imp)
      const yawImpulse = clamp((bestArmZ * impX - bestArmX * impZ) * 0.25, -2.5, 2.5);
      localCar.angularVelocity.y += yawImpulse;

      // Emit metallic impact sparks
      if (opts.sparks && impactSpeed > 1.2) {
        this.contactPos.set(
          bestContactX,
          Math.min(localCar.position.y, pv.position.y) + 0.14,
          bestContactZ,
        );
        this.sparkVel.set(
          (localCar.velocity.x + pv.velocity.x) * 0.35,
          1.1,
          (localCar.velocity.z + pv.velocity.z) * 0.35,
        );
        const count = Math.min(18, Math.max(4, Math.round(impactSpeed * 0.85)));
        const spread = 5 + Math.min(6, impactSpeed * 0.3);
        for (let k = 0; k < count; k++) {
          opts.sparks.emit(this.contactPos, this.sparkVel, spread);
        }
      }

      opts.onBump?.(peer.info.id, -impX, 0, -impZ, impactSpeed);
    }
  }

  applyIncomingHit(localCar: Vehicle, hit: HitEvent): void {
    const { ix, iy, iz } = hit;
    if (!Number.isFinite(ix) || !Number.isFinite(iy) || !Number.isFinite(iz)) return;

    const mag = Math.hypot(ix, iy, iz);
    if (mag <= 1e-6) return;

    const scale = mag > MAX_IMPULSE ? MAX_IMPULSE / mag : 1;
    localCar.velocity.x += ix * scale;
    localCar.velocity.y += iy * scale;
    localCar.velocity.z += iz * scale;
  }

  getCarWorldPose(id: number, out?: CarPose): CarPose | null {
    const peer = this.peers.get(id);
    if (!peer) return null;
    const heading = headingFromQuat(peer.vehicle.orientation);
    if (out) {
      out.position.copy(peer.vehicle.position);
      out.heading = heading;
      return out;
    }
    return {
      position: peer.vehicle.position.clone(),
      heading,
    };
  }

  getMinimapPeers(): readonly MinimapPeer[] {
    let idx = 0;
    for (const peer of this.peers.values()) {
      let slot = this.minimapPool[idx];
      if (!slot) {
        slot = { id: 0, x: 0, z: 0, heading: 0, color: '', name: '' };
        this.minimapPool[idx] = slot;
      }
      slot.id = peer.info.id;
      slot.x = peer.vehicle.position.x;
      slot.z = peer.vehicle.position.z;
      slot.heading = headingFromQuat(peer.vehicle.orientation);
      slot.color = peer.info.color;
      slot.name = peer.info.name;
      this.minimapView[idx] = slot;
      idx++;
    }
    this.minimapView.length = idx;
    return this.minimapView;
  }

  dispose(): void {
    this.clear();
    this.store.dispose();
    this.group.removeFromParent();
  }
}
