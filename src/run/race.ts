import type * as THREE from 'three';
import type { CarAudio } from '../audio/carAudio';
import type { Driver } from '../input';
import type { CarNetState, RaceResults, RaceStanding } from '../multiplayer/protocol';
import type { RaceOverlay } from '../multiplayer/raceOverlay';
import type { WinnerCinematic } from '../multiplayer/raceCinematic';
import type { CarPose, RemoteCarsManager, RemoteCarsUpdateOptions } from '../multiplayer/remoteCars';
import type { SpaRaceSession } from '../multiplayer/spaMultiplayer';
import { F1_2023_CARS } from '../physics/carSpec';
import type { Controls, Vehicle } from '../physics/vehicle';
import type { CameraRig } from '../render/cameras';
import type { CarModel } from '../render/carModel';
import type { Lens } from '../render/lens';
import type { LightingRig } from '../render/lighting';
import type { Hud } from '../ui/hud';
import type { Touch } from '../ui/touch';
import type { World } from '../world/kit';
import type { Effects } from './impacts';

/** What a race with others needs of the game around it */
export interface Around {
  scene: THREE.Scene;
  world: World;
  car: Vehicle;
  model: CarModel;
  driver: Driver;
  rig: CameraRig;
  hud: Hud;
  audio: CarAudio;
  touch: Touch;
  lighting: LightingRig;
  lens?: Lens;
  fx: Effects;
  heightAt(x: number, z: number): number;
  /** Where the car stands on the grid */
  grid: { position: THREE.Vector3; orientation: THREE.Quaternion };
  /** The car is somewhere else, and nothing of what happened before is to be seen */
  clean(): void;
  /** Stop drawing and let go of everything */
  leave(): void;
  phoneWheel(): void;
}

/** What only a race needs is fetched while the map loads */
export const fetchRace = () => Promise.all([
  import('../multiplayer/remoteCars'),
  import('../multiplayer/raceOverlay'),
  import('../multiplayer/raceCinematic'),
  import('../multiplayer/protocol'),
  import('../multiplayer/spaRecovery'),
]);
type Parts = Awaited<ReturnType<typeof fetchRace>>;

/** Which box of the grid is ours */
export const ownBox = (session: SpaRaceSession) => session.grid.find((g) => g.id === session.selfId) ?? session.grid[0];

/** A race against others over the net: from the grid to the results */
export class Race {
  phase: 'loading' | 'countdown' | 'racing' | 'results';
  private collisions: boolean;
  /** When it began, by the clock of performance.now() */
  private began: number;
  private cutoffAt: number | null;
  private standings: RaceStanding[];
  private readonly remoteCars: RemoteCarsManager;
  private readonly overlay: RaceOverlay;
  private cinematic: WinnerCinematic | null = null;
  private winnerId: number;
  private readonly winnerPose: CarPose;
  private readonly net: CarNetState;
  private now = performance.now();
  private readonly gridControls: Controls = { throttle: 0, brake: 1, steer: 0, handbrake: 1 };
  private readonly resultsControls: Controls = { throttle: 0, brake: 0.35, steer: 0, handbrake: 0 };
  private readonly updating: RemoteCarsUpdateOptions;

  constructor(private readonly session: SpaRaceSession, private readonly parts: Parts, private readonly around: Around) {
    const { car, scene, lighting, lens, fx, hud, rig, audio, heightAt } = around;
    const [{ RemoteCarsManager }, { RaceOverlay }, , { createEmptyNetState }, { SPA_TRACK_MAP }] = parts;
    const remoteCars = (this.remoteCars = new RemoteCarsManager(heightAt));
    scene.add(remoteCars.group);
    lighting.shadows.company = remoteCars.group;
    lens?.movers.others.push(remoteCars.group);
    for (const peer of session.grid) {
      if (peer.id === session.selfId) continue;
      remoteCars.addOrUpdatePeer(peer, { x: peer.x, z: peer.z, heading: peer.heading });
    }
    this.overlay = new RaceOverlay({
      onLeave: () => {
        around.leave();
        session.onReturnToLobby();
      },
      onRecover: () => this.recover(),
      onPhoneWheel: () => {
        hud.openPhoneWheel();
        around.phoneWheel();
      },
    });

    const { startedAt } = session;
    this.phase = startedAt !== null ? 'racing' : session.initialPhase;
    this.collisions = session.collisions;
    this.began = startedAt !== null ? performance.now() - Math.max(0, Date.now() - startedAt) : performance.now();
    this.cutoffAt = session.bufferedCutoff?.cutoffAt ?? null;
    this.standings = session.bufferedStandings?.list ?? [...session.grid]
      .sort((a, b) => a.slot - b.slot)
      .map((g, idx) => ({
        id: g.id,
        name: g.name,
        car: g.car,
        color: g.color,
        pos: idx + 1,
        checkpoint: 0,
        progress: 0,
        finished: false,
        finishMs: null,
        gapMs: null,
        dnf: false,
      }));
    this.winnerId = session.selfId;
    this.winnerPose = { position: car.position.clone(), heading: 0 };
    this.net = createEmptyNetState();
    this.updating = {
      collisions: session.collisions,
      smoke: fx.smoke,
      sparks: fx.sparks,
      onBump: (peerId, ix, iy, iz, impactSpeed) => {
        session.client.sendHit(peerId, ix, iy, iz, this.now);
        if (impactSpeed > 1.5) {
          audio.impact(Math.min(1, impactSpeed / 22), 'metal');
          rig.crash(impactSpeed * 1.4);
        }
      },
    };

    // Attach live listeners immediately so zero events are missed
    this.listen();
    this.catchUp();
    hud.setRaceTrackMap({
      loop: SPA_TRACK_MAP.loop,
      startFinish: SPA_TRACK_MAP.startFinish,
      selfColor: ownBox(session)?.color ?? '#ff5a2f',
    });
    hud.setRemotePlayers(remoteCars.getMinimapPeers());
  }

  /** The cars stand on the grid and wait for the lights */
  get waiting() { return this.phase === 'loading' || this.phase === 'countdown'; }

  /** How hard the car brakes, as others see it */
  get brake() { return this.phase === 'results' ? this.resultsControls.brake : this.around.driver.controls.brake; }

  /** The map is open here: the others may stop waiting for us */
  ready() { if (this.phase === 'loading') this.session.client.sendGridReady(); }

  /** Move the car, unless it is up to its driver. @returns whether that is done */
  hold(dt: number) {
    const { car, driver, grid } = this.around;
    if (this.phase === 'results') {
      car.update(this.resultsControls, dt);
      return true;
    }
    if (!this.waiting) return false;
    driver.update(dt);
    // Hold F1 car locked in its grid box while letting the V6 hybrid rev audibly in neutral
    this.gear(0);
    this.gridControls.throttle = driver.controls.throttle;
    this.gridControls.steer = driver.controls.steer;
    car.update(this.gridControls, dt);
    car.position.copy(grid.position);
    car.orientation.copy(grid.orientation);
    car.velocity.set(0, 0, 0);
    car.angularVelocity.set(0, 0, 0);
    car.wheelSpeeds[0] = car.wheelSpeeds[1] = car.wheelSpeeds[2] = car.wheelSpeeds[3] = 0;
    return true;
  }

  /** Somebody wants to start again. @param back puts the car into its box; on the track it is only helped out. @returns whether it stands there now */
  restart(back: () => void) {
    if (this.phase === 'racing') this.overlay.triggerRecover();
    if (!this.waiting) return false;
    back();
    this.gear(0);
    return true;
  }

  /** Tell the others where we are, and move them. The camera has moved already. */
  update(now: number, dt: number) {
    const { car, hud, rig } = this.around;
    this.now = now;
    if (this.phase !== 'results') this.tell(now);
    this.updating.collisions = this.collisions && this.phase === 'racing';
    this.remoteCars.update(now, dt, car, rig.camera.position, this.updating);
    hud.setRemotePlayers(this.remoteCars.getMinimapPeers());
    if (this.phase === 'racing') {
      this.overlay.updateRace(Math.max(0, now - this.began), this.standings, this.session.selfId, this.cutoffAt, Date.now());
    } else if (this.phase === 'results' && this.cinematic) {
      const pose = this.winner();
      this.cinematic.update(dt, pose.position, pose.heading, rig.camera);
    }
  }

  dispose() {
    this.session.attachListeners?.(null);
    this.remoteCars.dispose();
    this.overlay.dispose();
    this.cinematic?.dispose();
    this.session.client.disconnect();
  }

  private gear(gear: number) {
    const { drivetrain } = this.around.car;
    drivetrain.gear = drivetrain.targetGear = gear;
  }

  private tell(now: number) {
    const { net: ns, session, around: { car, driver, model } } = this;
    ns.t = now;
    ns.x = car.position.x;
    ns.y = car.position.y;
    ns.z = car.position.z;
    ns.qx = car.orientation.x;
    ns.qy = car.orientation.y;
    ns.qz = car.orientation.z;
    ns.qw = car.orientation.w;
    ns.vx = car.velocity.x;
    ns.vy = car.velocity.y;
    ns.vz = car.velocity.z;
    ns.steer = (car.wheels[0].steerAngle + car.wheels[1].steerAngle) * 0.5;
    ns.spin = car.wheels[2].spinAngle;
    ns.speed = car.speed;
    ns.brake = driver.controls.brake;
    ns.rev = car.drivetrain.gear < 0;
    ns.lamps = model.lampsOn;
    ns.onDirt = car.surfaceKind === 'dirt' || car.surfaceKind === 'grass';
    const r2 = car.wheels[2].tire;
    const r3 = car.wheels[3].tire;
    ns.slip = (r2.slideSpeed > 1.2 && r2.rho > 1.05) || (r3.slideSpeed > 1.2 && r3.rho > 1.05) ? 1 : 0;
    session.client.sendState(ns, now);
  }

  /** Back onto the track where the car left it */
  private recover(): boolean {
    if (this.phase !== 'racing') return false;
    const { car, world, rig, hud, clean } = this.around, { session } = this, box = ownBox(session);
    const [, , , , { findNearestSpaTrackPose }] = this.parts;
    const cp = this.standings.find((s) => s.id === session.selfId)?.checkpoint;
    const pose =
      world.lost(car.position) && (cp ?? 0) === 0 && box
        ? { x: box.x, z: box.z, heading: box.heading }
        : findNearestSpaTrackPose(car.position.x, car.position.z, cp);

    car.repair();
    car.reset(pose.x, pose.z, pose.heading);
    this.gear(1);
    rig.snap(car);
    clean();
    hud.toast('Véhicule réparé et remis en piste');
    return true;
  }

  private go(raceStartAt?: number) {
    if (!this.waiting) return;
    this.phase = 'racing';
    this.gear(1);
    const elapsed = typeof raceStartAt === 'number' ? Math.max(0, Date.now() - raceStartAt) : 0;
    this.began = performance.now() - elapsed;
    this.overlay.showLightsOut();
  }

  private winner(): CarPose {
    const { winnerPose, winnerId, session, around: { car } } = this;
    if (winnerId !== session.selfId) {
      const remotePose = this.remoteCars.getCarWorldPose(winnerId, winnerPose);
      if (remotePose) return remotePose;
    }
    const q = car.orientation;
    winnerPose.position.copy(car.position);
    winnerPose.heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    return winnerPose;
  }

  private finish(results: RaceResults) {
    if (this.phase === 'results') return;
    const { session, around: { touch, scene, rig, leave } } = this;
    this.phase = 'results';
    touch.release();
    const winnerRow =
      (results.winnerId !== null
        ? results.standings.find((s) => s.id === results.winnerId)
        : undefined) ?? results.standings[0];
    this.winnerId = winnerRow?.id ?? results.winnerId ?? session.selfId;
    const winnerMeta = F1_2023_CARS.find((c) => c.id === (winnerRow?.car ?? session.car));
    const accentHex = winnerMeta?.accentHex ?? '#ffd13b';

    const pose = this.winner();
    if (!this.cinematic) {
      const [, , { WinnerCinematic }] = this.parts;
      this.cinematic = new WinnerCinematic();
      scene.add(this.cinematic.group);
    }
    this.cinematic.start(pose.position, pose.heading, accentHex);
    rig.take++;
    this.overlay.showResults(results, session.selfId, () => {
      leave();
      session.onReturnToLobby();
    });
  }

  private listen() {
    const { session, overlay, remoteCars, around: { car, audio, rig } } = this;
    session.attachListeners?.({
      onGridReadyStatus: (status) => {
        if (this.phase === 'loading') overlay.setWaitingForGrid(status.readyCount, status.totalCount);
      },
      onCountdown: (info) => {
        if (this.phase === 'loading') {
          this.phase = 'countdown';
          overlay.setLights(info.lights, info.preStartMs);
        }
      },
      onLights: (lights) => {
        if (this.phase === 'countdown') overlay.setLights(lights);
      },
      onRaceGo: (raceStartAt) => {
        this.go(raceStartAt);
      },
      onStandings: (info) => {
        this.standings = info.list;
        if (info.cutoffAt !== null) this.cutoffAt = info.cutoffAt;
        if (this.phase === 'racing') this.began = performance.now() - Math.max(0, info.raceMs);
      },
      onRacerFinished: (info) => {
        if (info.id === session.selfId) overlay.showSelfFinished(info.position, info.finishMs);
      },
      onCutoff: (info) => {
        this.cutoffAt = info.cutoffAt;
        overlay.setCutoff(info);
      },
      onResults: (results) => {
        this.finish(results);
      },
      onResumed: (info) => {
        this.collisions = info.collisions;
        if (info.standings.length > 0) this.standings = info.standings;
        if (info.cutoffAt !== null) this.cutoffAt = info.cutoffAt;
        if (info.phase === 'results' && info.results) {
          this.finish(info.results);
          return;
        }
        if (info.phase === 'racing') {
          if (this.waiting) {
            this.go(info.raceStartAt ?? Date.now() - info.raceMs);
          } else {
            this.phase = 'racing';
            this.began = performance.now() - Math.max(0, info.raceMs);
          }
          if (info.cutoff) overlay.setCutoff(info.cutoff);
          if (info.selfFinished) overlay.showSelfFinished(info.selfFinished.position, info.selfFinished.finishMs);
        } else if (info.phase === 'countdown') {
          this.phase = 'countdown';
          overlay.setLights(info.lights, info.preStartMs);
        } else if (info.phase === 'loading') {
          this.phase = 'loading';
          overlay.setWaitingForGrid(info.readyCount, info.totalCount);
          session.client.sendGridReady();
        }
      },
      onPeerJoin: (peer) => {
        if (peer.id !== session.selfId) remoteCars.addOrUpdatePeer(peer);
      },
      onPeerMeta: (peer) => {
        if (peer.id !== session.selfId) remoteCars.addOrUpdatePeer(peer);
      },
      onPeerLeave: (id) => {
        remoteCars.removePeer(id);
      },
      onPeerState: (id, state, arrivalMs, sourceTimeMs) => {
        remoteCars.pushState(id, state, arrivalMs, sourceTimeMs);
      },
      onHit: (hit) => {
        if (!this.collisions || this.phase !== 'racing') return;
        remoteCars.applyIncomingHit(car, hit);
        const mag = Math.hypot(hit.ix, hit.iy, hit.iz);
        if (mag > 1.2) {
          audio.impact(Math.min(1, mag / 14), 'metal');
          rig.crash(mag * 1.2);
        }
      },
      onCollisionsChange: (on) => {
        this.collisions = on;
      },
    });
  }

  /** Whatever arrived while the map was loading */
  private catchUp() {
    const { session, overlay } = this;
    if (session.bufferedResults) {
      this.finish(session.bufferedResults);
    } else if (this.phase === 'racing') {
      overlay.showLightsOut();
      if (session.bufferedStandings) {
        this.standings = session.bufferedStandings.list;
        this.began = performance.now() - Math.max(0, session.bufferedStandings.raceMs);
      }
      if (session.bufferedCutoff) {
        this.cutoffAt = session.bufferedCutoff.cutoffAt;
        overlay.setCutoff(session.bufferedCutoff);
      }
      if (session.bufferedSelfFinished) overlay.showSelfFinished(session.bufferedSelfFinished.position, session.bufferedSelfFinished.finishMs);
    } else {
      this.gear(0);
      if (this.phase === 'loading') overlay.setWaitingForGrid(session.gridReadyCount, session.gridTotalCount);
      else overlay.setLights(session.initialLights, session.initialPreStartEndsAt !== null ? Math.max(0, session.initialPreStartEndsAt - Date.now()) : 0);
    }
  }
}
