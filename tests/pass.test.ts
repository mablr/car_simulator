import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { before, begun, drawFresh, finished, forget, inARow, Pass } from '../src/render/pass';

describe('a pass over a texture', () => {
  it('has nothing worked out anew that never moves', () => {
    const drawn: [THREE.Scene, THREE.Camera][] = [];
    const renderer = {
      autoClear: true, shadowMap: { autoUpdate: false, needsUpdate: false }, getRenderTarget: () => null, setRenderTarget() {},
      render: (scene: THREE.Scene, camera: THREE.Camera) => drawn.push([scene, camera]),
    };
    const pass = new Pass(new THREE.ShaderMaterial());
    pass.run(renderer as unknown as THREE.WebGLRenderer, null);
    const [[scene, camera]] = drawn, all: THREE.Object3D[] = [camera];
    scene.traverse((o) => all.push(o));
    expect(all).toHaveLength(3);
    for (const o of all) {
      expect([o.matrixAutoUpdate, o.matrixWorldAutoUpdate]).toEqual([false, false]);
      // And it is where it should be all the same
      expect(o.matrixWorld.equals(new THREE.Matrix4())).toBe(true);
    }
    pass.dispose();
  });

  it('is no whole scene when it comes in a row, but for the first time and where smaller copies are made of it', () => {
    let target: THREE.WebGLRenderTarget | null = null, kept = new WeakMap<object, object>();
    const log: string[] = [], shadowMap = { autoUpdate: true, needsUpdate: false };
    const always = { setTest() {}, setMask() {} };
    const renderer = {
      autoClear: true, shadowMap, getRenderTarget: () => target, setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { target = t; },
      properties: { get: (o: object) => kept.get(o) ?? (kept.set(o, {}), kept.get(o)) },
      state: { buffers: { depth: always, color: always } },
      clear: () => log.push('clear'),
      render: (scene: THREE.Scene, camera: THREE.Camera) => {
        log.push(`${scene.children.length ? 'whole' : 'empty'}${renderer.autoClear ? ' cleared' : ''}${shadowMap.autoUpdate ? ' shaded' : ''} on ${target ? target.width : 'screen'}`);
        (scene.onAfterRender as (...a: unknown[]) => void)(renderer, scene, camera);
      },
      renderBufferDirect: (_c: unknown, _s: unknown, _g: unknown, m: THREE.ShaderMaterial) => { log.push(`short on ${target ? target.width : 'screen'}${m.uniformsNeedUpdate ? '' : ' with old numbers'}`); m.uniformsNeedUpdate = false; },
    };
    const gl = renderer as unknown as THREE.WebGLRenderer, small = new THREE.WebGLRenderTarget(8, 8), copied = new THREE.WebGLRenderTarget(16, 16, { generateMipmaps: true });
    const over = new Pass(new THREE.ShaderMaterial()), laid = new Pass(new THREE.ShaderMaterial({ transparent: true }));
    const row = () => { log.length = 0; inARow(gl, () => { over.run(gl, small); over.run(gl, null); laid.run(gl, small); over.run(gl, copied); }); return [...log]; };
    expect(row()).toEqual(['empty on screen', 'whole cleared on 8', 'clear', 'short on screen', 'whole on 8', 'whole cleared on 16']);
    expect(row()).toEqual(['empty on screen', 'clear', 'short on 8', 'clear', 'short on screen', 'short on 8', 'whole cleared on 16']);
    // Alone it goes as ever
    log.length = 0;
    over.run(gl, small);
    expect(log).toEqual(['whole cleared on 8']);
    // The graphics chip has forgotten everything: the rectangle as well
    kept = new WeakMap();
    expect(row()[1]).toBe('whole cleared on 8');
    expect([renderer.autoClear, shadowMap.autoUpdate, shadowMap.needsUpdate, target]).toEqual([true, true, false, null]);
  });

  it('lets a fault through and is ready for the next picture', () => {
    const renderer = {
      autoClear: true, shadowMap: { autoUpdate: true, needsUpdate: false }, getRenderTarget: () => null, setRenderTarget() {},
      render: (scene: THREE.Scene, camera: THREE.Camera) => (scene.onAfterRender as (...a: unknown[]) => void)(renderer, scene, camera),
    };
    const gl = renderer as unknown as THREE.WebGLRenderer;
    let calls = 0;
    expect(() => inARow(gl, () => { calls++; throw new Error('no'); })).toThrow('no');
    inARow(gl, () => { calls++; });
    expect([calls, renderer.autoClear, renderer.shadowMap.autoUpdate]).toEqual([2, true, true]);
  });

  it('is drawn once before anything asks for it, a single dot of it, and leaves no trace of that', () => {
    let target: THREE.WebGLRenderTarget | null = null, asked = 0, test = false;
    const area = new THREE.Vector4(0, 0, 640, 360), drawn: [THREE.WebGLRenderTarget | null, number[]][] = [];
    const renderer = {
      autoClear: true, shadowMap: { autoUpdate: false, needsUpdate: false }, getRenderTarget: () => target, setRenderTarget: (t: typeof target) => { target = t; }, compile: () => { asked++; },
      getScissor: (v: THREE.Vector4) => v.copy(area), getScissorTest: () => test, setScissorTest: (on: boolean) => { test = on; },
      setScissor: (x: number | THREE.Vector4, y = 0, w = 0, h = 0) => { if (typeof x === 'number') area.set(x, y, w, h); else area.copy(x); },
      render: () => drawn.push([target, (target ? target.scissorTest && target.scissor : test && area as THREE.Vector4 | false) ? (target?.scissor ?? area).toArray() : []]),
    } as unknown as THREE.WebGLRenderer;
    const rain = new THREE.WebGLRenderTarget(320, 180), pass = new Pass(new THREE.ShaderMaterial()), gone = new Pass(new THREE.ShaderMaterial());
    pass.warm(renderer, rain);
    pass.warm(renderer, null);
    gone.warm(renderer, rain);
    gone.dispose();
    expect([asked, drawn.length]).toEqual([3, 0]);
    drawFresh(renderer);
    expect(drawn).toEqual([[rain, [0, 0, 1, 1]], [null, [0, 0, 1, 1]]]);
    expect([rain.scissor.toArray(), rain.scissorTest, area.toArray(), test, target]).toEqual([[0, 0, 320, 180], false, [0, 0, 640, 360], false, null]);
    drawFresh(renderer);
    expect(drawn).toHaveLength(2);
    pass.dispose();
  });

  it('waits for the next picture if nobody needs it sooner, is drawn once, and leaves all as it was', () => {
    let target = 'cube', at = [3, 1];
    const log: string[] = [];
    const renderer = {
      autoClear: true, shadowMap: { autoUpdate: true, needsUpdate: false }, getRenderTarget: () => target, getActiveCubeFace: () => at[0], getActiveMipmapLevel: () => at[1],
      setRenderTarget: (t: string, face = 0, level = 0) => { target = t; at = [face, level]; },
      render: (scene: THREE.Scene, camera: THREE.Camera) => { log.push('row'); (scene.onAfterRender as (...a: unknown[]) => void)(renderer, scene, camera); },
    };
    const gl = renderer as unknown as THREE.WebGLRenderer, clouds = {}, tracks = {};
    const work = (name: string) => () => { log.push(name); renderer.setRenderTarget(name); };
    before(gl, clouds, work('clouds'));
    before(gl, tracks, work('tracks'));
    expect(log).toEqual([]);
    begun(gl);
    begun(gl);
    // Without a row of their own, and the side of the cube that is being drawn is still the one
    expect(log).toEqual(['clouds', 'tracks']);
    expect([target, ...at]).toEqual(['cube', 3, 1]);
    finished(gl, clouds);
    expect(log).toHaveLength(2);
    // Two steps between two pictures: the first before its numbers change, and all that waits with it, in this order
    before(gl, clouds, work('clouds'));
    before(gl, tracks, work('tracks 1'));
    before(gl, tracks, work('tracks 2'));
    expect(log.slice(2)).toEqual(['row', 'clouds', 'tracks 1']);
    forget(tracks);
    begun(gl);
    expect(log).toHaveLength(5);
  });
});
