import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Obstacle } from '../src/physics/obstacles';
import { type Effects, Impacts } from '../src/run/impacts';
import { Kept } from '../src/run/kept';
import { Loop } from '../src/run/loop';
import { type Around, Race } from '../src/run/race';

/** A page without a browser: what listens, and the pictures that are asked for */
class Page extends EventTarget {
  hidden = false;
  documentElement = { classList: { remove() {} } };
  waiting = new Map<number, (now: number) => void>();
  now = 0;
  private ids = 1;
  ask = (f: (now: number) => void) => { this.waiting.set(this.ids, f); return this.ids++; };
  drop = (id: number) => { this.waiting.delete(id); };
  picture(ms = 16) {
    this.now += ms;
    const all = [...this.waiting.values()];
    this.waiting.clear();
    for (const f of all) f(this.now);
    return all.length;
  }
}
let page: Page;
beforeEach(() => {
  page = new Page();
  vi.stubGlobal('document', page);
  vi.stubGlobal('addEventListener', page.addEventListener.bind(page));
  vi.stubGlobal('removeEventListener', page.removeEventListener.bind(page));
  vi.stubGlobal('requestAnimationFrame', page.ask);
  vi.stubGlobal('cancelAnimationFrame', page.drop);
  vi.stubGlobal('performance', { now: () => page.now });
});
afterEach(() => vi.unstubAllGlobals());

describe('what has been chosen before', () => {
  it('is kept, and without a choice it is as it is meant to be', () => {
    const box = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => box.set(k, v) });
    const blur = new Kept('blur', () => true);
    expect(blur.on).toBe(true);
    blur.set(false);
    expect(new Kept('blur', () => true).on).toBe(false);
  });

  it('does without a store in a private window', () => {
    vi.stubGlobal('localStorage', { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } });
    const blur = new Kept('blur', () => false);
    blur.set(true);
    expect(blur.on).toBe(true);
  });
});

describe('the loop', () => {
  function make() {
    const canvas = new EventTarget(), said: string[] = [], loop = new Loop(canvas as HTMLCanvasElement, false), spans: number[] = [];
    const say = (what: string) => () => { said.push(what); };
    const turns = { frame: (_: number, ms: number) => { spans.push(ms); }, resize: say('resize'), release: say('release'), silence: say('silence'), sound: say('sound'), lost: say('lost'), restored: say('restored') };
    return { canvas, loop, spans, turns, said };
  }

  it('calls for one picture after the other once it has begun, and says how long each took', () => {
    const { loop, turns, spans } = make();
    loop.meet(turns);
    expect(page.picture()).toBe(0);
    page.ask((now) => loop.start(now));
    for (const ms of [16, 16, 20]) expect(page.picture(ms)).toBe(1);
    expect(spans).toEqual([0, 16, 20]);
    loop.dispose();
    expect(page.picture()).toBe(0);
  });

  it('rests while nobody looks, and does not take that for one long picture', () => {
    const { loop, turns, spans, said } = make();
    loop.meet(turns);
    page.ask((now) => loop.start(now));
    page.picture();
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(said).toEqual(['release', 'silence']);
    expect(page.picture(5000)).toBe(0);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    expect(said).toEqual(['release', 'silence', 'sound']);
    page.picture(16);
    page.picture(16);
    expect(spans).toEqual([0, 0, 16]);
  });

  it('stops while the graphics are lost, also when that happens before there is a game', () => {
    const { loop, turns, spans, said, canvas } = make(), lost = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(lost);
    // Or the browser never gives them back
    expect(lost.defaultPrevented).toBe(true);
    expect(loop.contextLost).toBe(true);
    loop.meet(turns);
    page.ask((now) => loop.start(now));
    page.picture();
    expect(spans).toEqual([]);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    page.picture();
    page.picture();
    expect(spans).toEqual([0, 16]);
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    expect(page.picture()).toBe(0);
    expect(said).toEqual(['restored', 'release', 'lost']);
  });
});

/** Something that takes whatever is called on it, and remembers it */
function anything(into: string[], name: string, own: object = {}): never {
  return new Proxy(own, { get: (o, k) => (k in o ? o[k as keyof typeof o] : (...a: unknown[]) => { into.push([name, k, ...a.filter((x) => typeof x !== 'object')].map(String).join(' ')); }) }) as never;
}

describe('what is heard of a blow', () => {
  function make() {
    const said: string[] = [], events: object[] = [], car = { position: new THREE.Vector3(), velocity: new THREE.Vector3(), speed: 9, blows: [] as object[], parts: { loose: [] }, crash: { frameG: 0, point: new THREE.Vector3(), on: undefined as object | undefined } };
    const moving: Obstacle[] = [];
    const world = { breakage: anything(said, 'breakage', { events }), obstacles: { moving } };
    const fx = Object.fromEntries(['debris', 'sparks', 'arcs', 'smoke', 'straw'].map((n) => [n, anything(said, n)])) as unknown as Effects;
    return { said, events, car, moving, impacts: new Impacts(car as never, world as never, anything(said, 'audio'), fx) };
  }

  it('is as loud as it is hard, and raises dust from stone but not twice in a moment', () => {
    const { impacts, car, said } = make();
    expect(impacts.crash(0.02)).toBe(0);
    expect(said).toEqual([]);
    car.crash.frameG = 70;
    expect(impacts.crash(0.02)).toBe(1);
    expect(said).toEqual(['audio impact 1 undefined', 'debris crash 1', 'smoke burst 1', 'sparks crash 1'].map((s, i) => (i === 2 ? expect.stringMatching(/^smoke burst /) : s)));
    said.length = 0;
    expect(impacts.crash(0.02)).toBe(1);
    expect(said.some((s) => s.startsWith('smoke'))).toBe(false);
  });

  it('tells of everything that broke once, and of what fell to the ground', () => {
    const { impacts, events, moving, said } = make(), at = new THREE.Vector3(3, 0, 4);
    events.push({ kind: 'glass', at, v: at, size: 0.5 }, { kind: 'arc', at, v: at, size: 0.2 });
    moving.push({ knock: 8, matter: 'metal', mass: 40, position: at } as never, { knock: 1, matter: 'metal', mass: 40, position: at } as never);
    impacts.settle();
    expect(said).toEqual(['audio play metal 0.48', 'audio play glass 0.5', 'debris glass 0.5', 'audio play arc 0.2', 'arcs strike 0.2', 'sparks emit 6', 'sparks emit 6']);
    said.length = 0;
    impacts.settle();
    expect(said).toEqual([]);
  });
});

describe('a race', () => {
  function make(session: object = {}) {
    const said: string[] = [], drivetrain = { gear: 3, targetGear: 3 };
    const car = {
      position: new THREE.Vector3(1, 2, 3), orientation: new THREE.Quaternion(), velocity: new THREE.Vector3(), angularVelocity: new THREE.Vector3(), wheelSpeeds: [0, 0, 0, 0], drivetrain, speed: 0,
      wheels: Array.from({ length: 4 }, () => ({ steerAngle: 0, spinAngle: 0, tire: { slideSpeed: 0, rho: 0 } })), surfaceKind: 'asphalt',
      update: (c: { throttle: number; brake: number }) => { said.push(`car ${c.throttle} ${c.brake}`); car.position.x += 1; }, repair: () => said.push('repair'), reset: (x: number) => { said.push(`reset ${x}`); car.position.x = x; },
    };
    let listeners: Record<string, (...a: never[]) => void> = {};
    const all = {
      client: anything(said, 'client'), selfId: 7, car: 'rb19', grid: [{ id: 7, name: 'A', car: 'rb19', color: '#fff', slot: 0, x: 1, z: 3, heading: 0 }], collisions: true, initialPhase: 'loading', gridReadyCount: 0, gridTotalCount: 1,
      initialLights: 0, initialPreStartEndsAt: null, startedAt: null, onReturnToLobby: () => said.push('lobby'), attachListeners: (l: typeof listeners) => { listeners = l; }, ...session,
    };
    let recover: () => boolean = () => false;
    const parts = [
      { RemoteCarsManager: class { group = new THREE.Group(); getMinimapPeers() { return []; } getCarWorldPose() { return null; } update() {} dispose() { said.push('remote gone'); } } },
      { RaceOverlay: function (o: { onRecover: () => boolean }) { recover = o.onRecover; return anything(said, 'overlay', { triggerRecover: () => recover() }); } },
      { WinnerCinematic: class { group = new THREE.Group(); start() { said.push('cinematic'); } update() {} dispose() {} } },
      { createEmptyNetState: () => ({}) }, { findNearestSpaTrackPose: () => ({ x: 50, z: 0, heading: 0 }), SPA_TRACK_MAP: { loop: [], startFinish: [] } },
    ];
    const race = new Race(all as never, parts as never, {
      scene: new THREE.Scene(), world: { lost: () => false }, car, model: { lampsOn: false }, driver: { update() {}, controls: { throttle: 0.7, brake: 0.2, steer: 0, handbrake: 0 } }, rig: anything(said, 'rig', { take: 0, camera: new THREE.PerspectiveCamera() }),
      hud: anything(said, 'hud'), audio: anything(said, 'audio'), touch: anything(said, 'touch'), lighting: { shadows: {} }, fx: {}, heightAt: () => 0,
      grid: { position: car.position.clone(), orientation: car.orientation.clone() }, clean: () => said.push('clean'), leave: () => said.push('leave'), phoneWheel() {},
    } as unknown as Around);
    said.length = 0;
    return { race, said, car, on: () => listeners };
  }

  it('holds the car in its box until the lights go out, with the engine running', () => {
    const { race, said, car, on } = make();
    race.ready();
    expect(said).toEqual(['client sendGridReady']);
    said.length = 0;
    expect(race.hold(0.02)).toBe(true);
    expect(said).toEqual(['car 0.7 1']);
    expect(car.position.x).toBe(1);
    expect(car.drivetrain.gear).toBe(0);
    on().onCountdown({ lights: 1, preStartMs: 0 } as never);
    expect(race.phase).toBe('countdown');
    on().onRaceGo(Date.now() as never);
    expect(race.phase).toBe('racing');
    expect(car.drivetrain.gear).toBe(1);
    expect(race.hold(0.02)).toBe(false);
    expect(race.brake).toBe(0.2);
  });

  it('puts the car back into its box before the start, helps it out on the track, and lets it be after the finish', () => {
    const { race, said, car, on } = make(), back = () => { said.push('back'); car.drivetrain.gear = 1; };
    expect(race.restart(back)).toBe(true);
    expect(said).toEqual(['back']);
    expect(car.drivetrain.gear).toBe(0);
    on().onRaceGo(undefined as never);
    said.length = 0;
    expect(race.restart(back)).toBe(false);
    expect(said).toEqual(['repair', 'reset 50', 'rig snap', 'clean', expect.stringMatching(/^hud toast/)]);
    on().onResults({ winnerId: 7, standings: [{ id: 7, car: 'rb19' }] } as never);
    said.length = 0;
    expect(race.restart(back)).toBe(false);
    expect(said).toEqual([]);
    expect(race.hold(0.02)).toBe(true);
    expect(said).toEqual(['car 0 0.35']);
    expect(race.brake).toBe(0.35);
  });

  it('takes up a race that is under way, and tells the others where we are', () => {
    const { race, said, on } = make({ startedAt: Date.now() - 4000 });
    expect(race.phase).toBe('racing');
    page.now = 100;
    race.update(100, 0.02);
    expect(said.map((s) => s.split(' ').slice(0, 2).join(' '))).toEqual(['client sendState', 'hud setRemotePlayers', 'overlay updateRace']);
    expect(Number(said[2].split(' ')[2])).toBeGreaterThan(3900);
    race.dispose();
    expect(on()).toBe(null);
    expect(said.slice(-3)).toEqual(['remote gone', 'overlay dispose', 'client disconnect']);
  });
});
