import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ANCHORS, levelsOf, PAIRS, weightOf } from '../src/render/blockEncoder';
import { blocksFor, candidates, condense, Doorman, nearFirst, prominence, sendAhead, sendRest, sendShapes, slimShadow, swap, TextureStream } from '../src/render/textureStream';

const data = (size: number, height = size) => {
  const t = new THREE.DataTexture(new Uint8Array(size * height * 4), size, height);
  t.needsUpdate = true;
  return t;
};
const levels = (size: number) => Array.from({ length: levelsOf(size, size) }, (_, i) => {
  const s = Math.max(1, size >> i);
  return { data: new Uint8Array(Math.ceil(s / 4) ** 2 * 16), width: s, height: s };
});
const mesh = (options: THREE.MeshStandardMaterialParameters) => new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial(options));

describe('blocks', () => {
  it('stores the short index of a second region on a texel that belongs to it', () => {
    expect(PAIRS).toHaveLength(64);
    expect(new Set(PAIRS).size).toBe(64);
    PAIRS.forEach((p, i) => {
      expect(p & 1).toBe(0); // the first texel is always in the first region
      expect((p >> ANCHORS[i]) & 1).toBe(1);
    });
  });

  it('takes a quarter of the memory, all smaller copies included', () => {
    expect(levelsOf(1024, 1024)).toBe(11);
    expect(levelsOf(2560, 1024)).toBe(12);
    expect(weightOf(1024, 1024, false) / weightOf(1024, 1024, true)).toBeCloseTo(4, 1);
  });

  it('prefers the finer kind, and does without on a card that has neither', () => {
    expect(blocksFor(() => true)).toBe('bc7');
    expect(blocksFor((e) => e.includes('astc'))).toBe('astc');
    expect(blocksFor(() => false)).toBeUndefined();
  });
});

describe('uploads', () => {
  /** A clock that only runs while something is uploaded */
  const run = async (budget: number, cost: number[]) => {
    let now = 0, frame = 0;
    const frames: number[] = [];
    const doorman = new Doorman(budget, async () => void frame++, () => now);
    await Promise.all(cost.map((ms) => doorman.admit(1048576, () => { now += ms; frames.push(frame); })));
    return frames;
  };

  it('spreads slow ones over pictures and rests after one that took too long', async () => {
    const frames = await run(2.5, [6, 6, 6]);
    expect(new Set(frames).size).toBe(3);
    expect(frames[1] - frames[0]).toBe(2);
  });

  it('lets several quick ones through at once, but not beyond the budget', async () => {
    const frames = await run(2.5, Array(24).fill(0.5));
    const most = Math.max(...frames.map((f) => frames.filter((g) => g === f).length));
    expect(most).toBeGreaterThan(2);
    expect(most * 0.5).toBeLessThanOrEqual(2.5);
  });

  it('goes on after one that fails', async () => {
    const doorman = new Doorman(2.5, async () => {}, () => 0);
    const bad = doorman.admit(1, () => { throw new Error('no'); });
    const good = doorman.admit(1, () => {});
    await expect(bad).rejects.toThrow('no');
    await good;
    await doorman.admit(1, () => {});
  });

  it('is told at once when the worker is gone, before and after asking', async () => {
    const worker = { postMessage() {}, terminate() {} } as unknown as Worker;
    const stream = new TextureStream(worker, 'bc7', 16);
    const asked = stream.pack(data(8), 'data');
    worker.onerror!(new Event('error') as ErrorEvent);
    await expect(asked).rejects.toThrow('stopped');
    await expect(stream.pack(data(8), 'data')).rejects.toThrow('stopped');
  });

  it('gives up on a worker that has gone silent, not on one that is merely slow', async () => {
    const worker = { postMessage() {}, terminate() {} } as unknown as Worker;
    const stream = new TextureStream(worker, 'bc7', 16, 60);
    const asked = [0, 1, 2].map(() => stream.pack(data(8), 'data'));
    for (const id of [0, 1]) {
      await new Promise((r) => setTimeout(r, 35));
      worker.onmessage!({ data: { id, levels: [], mean: [0, 0, 0, 0] } } as MessageEvent);
    }
    await Promise.all(asked.slice(0, 2));
    await expect(asked[2]).rejects.toThrow('stopped');
  });
});

describe('packing what the game drew itself', () => {
  it('takes large still pictures and leaves small, odd, live and floating ones alone', () => {
    const group = new THREE.Group();
    const big = data(1024), live = data(1024);
    live.userData.live = true;
    group.add(mesh({ map: big }), mesh({ map: data(128) }), mesh({ map: data(1024, 400) }), mesh({ map: live }));
    group.add(mesh({ map: new THREE.DataTexture(new Float32Array(1024 * 1024 * 4), 1024, 1024, THREE.RGBAFormat, THREE.FloatType) }));
    const found = candidates([group]);
    expect(found).toHaveLength(1);
    expect([...found[0].textures]).toEqual([big]);
  });

  it('packs a picture once for all textures that show it, and as what it holds', () => {
    const map = data(512);
    map.colorSpace = THREE.SRGBColorSpace;
    const again = map.clone();
    again.repeat.set(4, 4);
    const cover = data(512);
    cover.userData.holds = 'cover';
    const group = new THREE.Group().add(mesh({ map }), mesh({ map: again, alphaMap: cover }));
    const found = candidates([group]);
    expect(found.map((f) => [f.textures.size, f.holds])).toEqual(expect.arrayContaining([[2, 'colour'], [1, 'cover']]));
  });

  it('leaves see-through pictures alone, but not the colours of leaves cut out by a picture of their own', () => {
    expect(candidates([mesh({ map: data(512), transparent: true })])).toHaveLength(0);
    expect(candidates([mesh({ map: data(512), alphaTest: 0.5 })])).toHaveLength(0);
    expect(candidates([mesh({ map: data(512), alphaTest: 0.5, alphaMap: data(512) })])).toHaveLength(2);
  });

  it('keeps the texture object, its tiling and its copies', () => {
    const t = data(512);
    t.wrapS = THREE.RepeatWrapping;
    let freed = 0;
    t.addEventListener('dispose', () => freed++);
    const { version } = t;
    swap([t], levels(512), THREE.RGBA_BPTC_Format);
    expect(freed).toBe(1);
    expect(t.version).toBeGreaterThan(version);
    expect(t.wrapS).toBe(THREE.RepeatWrapping);
    expect(t.isDataTexture).toBe(false);
    const copy = t.clone() as THREE.Texture & { isCompressedTexture?: boolean };
    expect(copy.isCompressedTexture).toBe(true);
    expect(copy.mipmaps).toHaveLength(10);
    // Not a second time
    expect(candidates([new THREE.Group().add(mesh({ map: t }))])).toHaveLength(0);
  });

  it('sends large drawn pictures ahead where they cannot be packed, never two at once', async () => {
    let pictures = 0;
    const sent: [THREE.Texture, number][] = [], maps = [data(1024), data(512), data(64)];
    const renderer = { properties: { has: () => false }, initTexture: (t: THREE.Texture) => { sent.push([t, pictures]); if (t === maps[0]) throw new Error('full'); } } as unknown as THREE.WebGLRenderer;
    await sendRest(renderer, maps.map((map) => mesh({ map })), new Doorman(2, async () => { pictures++; }));
    expect(sent.map(([t]) => t)).toEqual(maps);
    expect(sent[1][1]).toBeGreaterThan(sent[0][1]);
  });

  /** Stands in for the card: what is on it, and which rows were sent when */
  const card = (during = (_: number) => {}) => {
    const held = new Map<THREE.Texture, { __webglTexture?: object }>(), strips: [number, number, boolean][] = [];
    const of = (t: THREE.Texture) => held.get(t) ?? (held.set(t, {}), held.get(t)!);
    const renderer = {
      properties: { get: of },
      initTexture: (t: THREE.Texture) => { of(t).__webglTexture = t.source; },
      copyTextureToTexture: (_: THREE.Texture, twin: THREE.Texture, part: THREE.Box2, to: THREE.Vector2) => { strips.push([to.y, part.max.y - part.min.y, twin.generateMipmaps]); during(strips.length); },
    } as unknown as THREE.WebGLRenderer;
    return { renderer, strips, of };
  };

  it('sends a very large picture in strips, and hands it over once it is complete', async () => {
    const t = data(2048), before = t.source, { renderer, strips, of } = card(() => expect(of(t).__webglTexture).toBeUndefined());
    t.generateMipmaps = true;
    await sendAhead(renderer, candidates([mesh({ map: t })]), new Doorman(2, async () => {}), 1 << 20);
    expect(strips).toEqual([[0, 512, false], [512, 512, false], [1024, 512, false], [1536, 512, true]]);
    expect(t.source).not.toBe(before);
    expect(t.source.dataReady).toBe(true);
    expect(of(t).__webglTexture).toBe(t.source);
  });

  it('leaves the rest to three.js if a picture is seen or drawn on while it is on its way', async () => {
    for (const seen of [true, false]) {
      const t = data(2048), before = t.source, { renderer, strips, of } = card((n) => { if (n === 2) { if (seen) of(t).__webglTexture = {}; else t.needsUpdate = true; } });
      await sendAhead(renderer, candidates([mesh({ map: t })]), new Doorman(2, async () => {}), 1 << 20);
      expect(strips).toHaveLength(2);
      expect(t.source).toBe(before);
    }
  });

  it('puts first what is seen most of from where the car stands', () => {
    const scene = new THREE.Scene(), [far, near] = [data(1024), data(512)];
    for (const [map, x] of [[far, 400], [near, 10]] as const) {
      const m = mesh({ map });
      m.position.x = x;
      m.updateMatrixWorld();
      scene.add(m);
    }
    expect(nearFirst(candidates([scene]), scene, new THREE.Vector3()).map((f) => [...f.textures][0])).toEqual([near, far]);
  });

  it('does not freeze a picture that changed while it was being packed', async () => {
    const t = data(512);
    const stream = { blocks: 'bc7', pack: async () => { t.needsUpdate = true; return { levels: levels(512), mean: [0, 0, 0, 0] }; } } as unknown as TextureStream;
    await condense({ initTexture() {} } as unknown as THREE.WebGLRenderer, candidates([mesh({ map: t })]), stream, new Doorman(2, async () => {}));
    expect((t as THREE.Texture & { isCompressedTexture?: boolean }).isCompressedTexture).toBeFalsy();
  });
});

it('sends what nothing in view has shown yet, and only that', async () => {
  const [seen, front, changed, own] = [data(8), data(16), data(8), data(4)], target = new THREE.WebGLRenderTarget(8, 8).texture;
  const known = new Map<object, object>([[seen, { __version: seen.version }], [changed, { __version: 0 }]]);
  const facade = mesh({ map: front, normalMap: target }), hidden = mesh({ map: changed });
  hidden.visible = false;
  known.set(facade.material, { uniforms: { crest: { value: own }, map: { value: null } } });
  const sent: THREE.Texture[] = [];
  const renderer = { properties: { has: (o: object) => known.has(o), get: (o: object) => known.get(o) }, initTexture: (t: THREE.Texture) => void sent.push(t) };
  await sendRest(renderer as unknown as THREE.WebGLRenderer, [new THREE.Group().add(mesh({ map: seen }), facade, hidden, mesh({ map: front }))], new Doorman(2, async () => {}));
  expect(new Set(sent)).toEqual(new Set([front, own, changed]));
  expect(sent).toHaveLength(3);
});

it('sends the shapes nothing in view has shown yet, the nearest first, and leaves them as they were', async () => {
  const dispose = () => {}, sent: THREE.BufferGeometry[] = [], crowds: unknown[] = [];
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget() {},
    render: (s: THREE.Scene) => s.traverse((o) => {
      const m = o as THREE.InstancedMesh;
      if (!m.isMesh) return;
      if (m.isInstancedMesh) crowds.push(m.instanceMatrix);
      else {
        expect(m.geometry.drawRange.count).toBe(0);
        sent.push(m.geometry);
      }
      if (!m.geometry.hasEventListener('dispose', dispose)) m.geometry.addEventListener('dispose', dispose);
    }),
  } as unknown as THREE.WebGLRenderer;
  const root = new THREE.Scene(), at = (x: number, size = 1, m: THREE.Mesh = new THREE.Mesh(new THREE.BoxGeometry(size, size, size, size, size, size))) => { m.position.x = x; root.add(m); m.updateMatrixWorld(); return m; };
  const far = at(300), near = at(20), seen = at(5), gone = at(200), huge = at(400, 60);
  const crowd = at(40, 1, new THREE.InstancedMesh(new THREE.BoxGeometry(), undefined, 3)) as THREE.InstancedMesh;
  seen.geometry.addEventListener('dispose', dispose);
  far.geometry.setDrawRange(3, 6);
  let pictures = 0;
  // One that has left the world before its turn must not be sent again
  await sendShapes(renderer, root, new THREE.Vector3(), new Doorman(0, async () => { if (++pictures === 2) root.remove(gone); }), 300000);
  expect(sent.slice(1)).toEqual([near.geometry, crowd.geometry, far.geometry]);
  expect(crowds).toEqual([crowd.instanceMatrix]);
  expect(far.geometry.drawRange).toEqual({ start: 3, count: 6 });
  expect(sent).not.toContain(huge.geometry);
});

it('ranks surfaces by how much of the view they fill', () => {
  const scene = new THREE.Scene();
  const [near, far, small] = [10, 200, 10].map((x, i) => {
    const m = mesh({});
    m.scale.setScalar(i === 2 ? 0.2 : 8);
    m.position.x = x;
    m.updateMatrixWorld();
    scene.add(m);
    return m.material;
  });
  const seen = prominence(scene, new THREE.Vector3());
  expect(seen.get(near)!).toBeGreaterThan(seen.get(far)! * 50);
  expect(seen.get(near)!).toBeGreaterThan(seen.get(small)! * 50);
});

it('gives shadow maps the smallest colour sheet there is, and no other kind', () => {
  const { shadow } = new THREE.DirectionalLight();
  slimShadow(shadow);
  expect(shadow.map).toBeNull();
  shadow.map = new THREE.WebGLRenderTarget(8, 8);
  expect(shadow.map.texture.format).toBe(THREE.RedFormat);
  shadow.map = new THREE.WebGLRenderTarget(8, 8, { type: THREE.HalfFloatType, format: THREE.RGFormat });
  expect(shadow.map.texture.format).toBe(THREE.RGFormat);
  shadow.map = null;
  expect(shadow.map).toBeNull();
});
