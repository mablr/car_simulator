import * as THREE from 'three';
import type { Blocks, Holds, Level, Packed, Packing } from './blockEncoder';
import { isHeavyShadowFrame, markPhotoUpload } from './quality';
import type { Answer, Job } from './texture.worker';

/**
 * Textures on their way to the graphics card: fetched, decoded and packed in a worker, then handed to the card a few at a
 * time between two pictures. Packed ones take a quarter of the memory, and as much less has to be read for every pixel.
 * Where the card or the browser cannot do this, everything stays as it was.
 */

export const nextFrame = () => new Promise<void>((resolve) => {
  let done = false;
  let raf = 0;
  let timer = 0;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(raf);
    resolve();
  };
  if (typeof requestAnimationFrame !== 'undefined') raf = requestAnimationFrame(finish);
  timer = setTimeout(finish, 100) as unknown as number; // fallback while the page is hidden
});

/** Hands work to the graphics card between pictures, so much per picture and no more */
export class Doorman {
  private readonly waiting: { bytes: number; work: () => void; done: () => void; failed: (e: unknown) => void }[] = [];
  private running = false;
  /** Milliseconds for a megabyte, learnt on the way */
  private pace = 1;

  /** @param budget most time spent per picture, ms */
  constructor(private readonly budget: number, private readonly frame = nextFrame, private readonly clock = () => performance.now()) {}

  admit(bytes: number, work: () => void) {
    return new Promise<void>((done, failed) => {
      this.waiting.push({ bytes, work, done, failed });
      if (!this.running) void this.run();
    });
  }

  private async run() {
    this.running = true;
    while (this.waiting.length) {
      await this.frame();
      // Never on top of a rebuilt wide shadow map
      if (isHeavyShadowFrame()) await this.frame();
      const began = this.clock();
      let spent = 0;
      // One at least gets through, whatever it takes. More only if there seems to be time
      do {
        const next = this.waiting.shift()!;
        const megabytes = next.bytes / 1048576;
        // One that goes wrong must not keep the others waiting for ever
        try {
          next.work();
          next.done();
        } catch (e) {
          next.failed(e);
        }
        const now = this.clock() - began;
        this.pace += (Math.min(20, (now - spent) / Math.max(megabytes, 0.05)) - this.pace) * 0.3;
        spent = now;
      } while (this.waiting.length && spent + (this.waiting[0].bytes / 1048576) * this.pace <= this.budget);
      markPhotoUpload();
      // After a slow one the next picture is left alone
      if (spent > this.budget * 1.5 && this.waiting.length) await this.frame();
    }
    this.running = false;
  }
}

const FORMAT: Record<Blocks, THREE.CompressedPixelFormat> = { bc7: THREE.RGBA_BPTC_Format, astc: THREE.RGBA_ASTC_4x4_Format };

/** Which blocks this card reads, best first */
export function blocksFor(has: (extension: string) => boolean): Blocks | undefined {
  return has('EXT_texture_compression_bptc') ? 'bc7' : has('WEBGL_compressed_texture_astc') ? 'astc' : undefined;
}

const STOPPED = 'Packing textures has stopped';
/** Longest silence of the worker, ms. Whatever holds it up for longer, a driver say, must not cost the game its photos */
const PATIENCE = 60000;

export class TextureStream {
  private readonly jobs = new Map<number, { done: (p: Packed) => void; failed: (e: Error) => void }>();
  private count = 0;
  private closed = false;
  private silence?: ReturnType<typeof setTimeout>;

  /** Use open() */
  constructor(private readonly worker: Worker, readonly blocks: Blocks, private readonly pairs: number, private readonly patience = PATIENCE) {
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      if ('ready' in data) return;
      const job = this.jobs.get(data.id);
      this.jobs.delete(data.id);
      this.listen();
      if ('error' in data) job?.failed(new Error(data.error));
      else job?.done(data);
    };
    worker.onerror = () => this.close();
  }

  /** @returns undefined where textures have to stay as they are */
  static async open(renderer: THREE.WebGLRenderer, handheld: boolean): Promise<TextureStream | undefined> {
    const blocks = blocksFor((e) => renderer.extensions.has(e));
    if (!blocks || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return;
    let software = false;
    try { software = localStorage.getItem('car-simulator-pack') === 'always'; } catch { /* private window */ }
    try {
      const worker = new Worker(new URL('./texture.worker.ts', import.meta.url), { type: 'module' });
      const ready = await new Promise<boolean>((done) => {
        worker.onmessage = ({ data }: MessageEvent<Answer>) => done('ready' in data && data.ready);
        worker.onerror = () => done(false);
        setTimeout(() => done(false), 30000);
        worker.postMessage({ software });
      });
      if (ready) return new TextureStream(worker, blocks, handheld ? 0 : 16, software ? Infinity : undefined);
      worker.terminate();
    } catch { /* no workers here */ }
  }

  private ask(job: Omit<Job, 'id' | 'packing'>, packing: Omit<Packing, 'blocks'>, transfer: Transferable[] = []) {
    const id = this.count++;
    return new Promise<Packed>((done, failed) => {
      // Nobody would ever answer
      if (this.closed) return failed(new Error(STOPPED));
      this.jobs.set(id, { done, failed });
      if (this.jobs.size === 1) this.listen();
      this.worker.postMessage({ id, ...job, packing: { pairs: this.pairs, ...packing, blocks: this.blocks } } satisfies Job, transfer);
    });
  }

  /** A picture from the server, as a texture that has yet to be uploaded */
  async fetch(url: string, holds: Holds) {
    const { levels, mean } = await this.ask({ url: new URL(url, location.href).href }, { holds, flip: true });
    const texture = new THREE.CompressedTexture(levels, levels[0].width, levels[0].height, FORMAT[this.blocks]);
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    if (holds === 'colour') texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return { texture, mean };
  }

  /** Pack what a texture that is already in use shows */
  async pack(texture: THREE.Texture, holds: Holds) {
    const image = texture.image as HTMLCanvasElement | HTMLImageElement | { data: Uint8Array; width: number; height: number };
    const flip = texture.flipY;
    if ('data' in image) {
      // Copied bit by bit: sixteen megabytes in one go would be felt
      const { data, width, height } = image;
      const copy = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i += 2097152) {
        if (i) await nextFrame();
        copy.set(data.subarray(i, i + 2097152), i);
      }
      return this.ask({ data: { data: copy, width, height } }, { holds, flip }, [copy.buffer]);
    }
    if ('src' in image) return this.ask({ url: image.src }, { holds, flip });
    // Turning it over or undoing its alpha would be done here and now, dot by dot: milliseconds out of a picture.
    // Left as it is the canvas is hardly touched. The worker refuses one that is not opaque
    const bitmap = await createImageBitmap(image, { colorSpaceConversion: 'none', premultiplyAlpha: 'default' });
    return this.ask({ bitmap }, { holds, flip }, [bitmap]);
  }

  /** Start counting the silence anew, as long as there is something to wait for */
  private listen() {
    clearTimeout(this.silence);
    if (this.jobs.size && this.patience < Infinity) this.silence = setTimeout(() => this.close(), this.patience);
  }

  close() {
    this.closed = true;
    clearTimeout(this.silence);
    this.worker.terminate();
    for (const { failed } of this.jobs.values()) failed(new Error(STOPPED));
    this.jobs.clear();
  }
}

/** Bytes of a finished texture */
export const heft = (levels: readonly Level[]) => levels.reduce((sum, l) => sum + l.data.length, 0);

/**
 * Put packed blocks in the place of what a texture showed. The object stays the same, as materials and shaders hold on to it.
 * Should somebody draw on its canvas again after all, the texture goes back to that canvas.
 */
export function swap(textures: Iterable<THREE.Texture>, levels: Level[], format: THREE.CompressedPixelFormat) {
  let source: THREE.Texture['source'] | undefined;
  for (const t of textures) {
    const was = { source: t.source, format: t.format, flipY: t.flipY, generateMipmaps: t.generateMipmaps, data: 'isDataTexture' in t };
    // Whoever may draw on it again has hold of the canvas. If nobody has, its memory can go
    const image = t.image as object;
    const drawing = typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement ? new WeakRef(image) : undefined;
    t.dispose();
    source ??= new THREE.TextureSource({ width: levels[0].width, height: levels[0].height } as unknown as HTMLCanvasElement);
    t.source = source;
    const it = t as unknown as { mipmaps: Level[]; format: number; isCompressedTexture?: boolean; isDataTexture?: boolean };
    it.mipmaps = levels;
    it.format = format;
    it.isCompressedTexture = true;
    if (was.data) it.isDataTexture = false;
    t.flipY = false;
    t.generateMipmaps = false;
    (t as { version: number }).version++;
    // A copy has to know as well
    t.clone = () => {
      const copy = new THREE.Texture().copy(t);
      (copy as unknown as { isCompressedTexture: boolean }).isCompressedTexture = true;
      return copy as typeof t;
    };
    if (!drawing) continue;
    Object.defineProperty(t, 'needsUpdate', {
      configurable: true,
      set(value: boolean) {
        const canvas = drawing.deref();
        if (!value || !canvas) return;
        delete (t as { needsUpdate?: boolean }).needsUpdate;
        delete (t as { clone?: unknown }).clone;
        t.dispose();
        t.source = new THREE.TextureSource(canvas);
        it.mipmaps = [];
        it.isCompressedTexture = false;
        Object.assign(t, { format: was.format, flipY: was.flipY, generateMipmaps: was.generateMipmaps });
        t.userData.live = true;
        t.needsUpdate = true;
      },
    });
  }
}

const SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'bumpMap', 'alphaMap', 'aoMap', 'emissiveMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap'] as const;
const powerOfTwo = (n: number) => (n & (n - 1)) === 0;

export interface Find { textures: Set<THREE.Texture>; holds: Holds; bytes: number }

/** The drawn textures worth packing, by picture: large, opaque, and drawn once. Set userData.live on one that will be drawn again */
export function candidates(roots: readonly THREE.Object3D[]): Find[] {
  const found = new Map<THREE.Texture['source'], Find | null>();
  const seen = new Set<THREE.Material>();
  const look = (m: THREE.Material) => {
    if (seen.has(m)) return;
    seen.add(m);
    for (const slot of SLOTS) {
      const t = (m as unknown as Record<string, THREE.Texture | null | undefined>)[slot];
      if (!t?.isTexture || found.get(t.source) === null) continue;
      const image = t.image as { width?: number; height?: number; data?: unknown; getContext?: unknown; src?: unknown } | null;
      const [w, h] = [image?.width ?? 0, image?.height ?? 0];
      const drawn = image && (image.getContext || image.src || image.data instanceof Uint8Array || image.data instanceof Uint8ClampedArray);
      if (!drawn || (t as THREE.CompressedTexture).isCompressedTexture || t.format !== THREE.RGBAFormat || t.type !== THREE.UnsignedByteType || t.userData.live
        // Instruments and signs of odd sizes are redrawn, or too small to matter
        || w * h < 262144 || h < 256 || !powerOfTwo(h) || w % 4 || (image.getContext && !powerOfTwo(w))) {
        found.set(t.source, null);
        continue;
      }
      let f = found.get(t.source);
      const holds: Holds = t.userData.holds ?? (t.colorSpace === THREE.SRGBColorSpace ? 'colour' : 'data');
      if (!f) found.set(t.source, (f = { textures: new Set(), holds, bytes: w * h * 4 }));
      f.textures.add(t);
      const seeThrough = slot === 'map' && (m.transparent || m.alphaTest > 0 || m.alphaToCoverage) && !(m as THREE.MeshStandardMaterial).alphaMap;
      const [first] = f.textures;
      // Used in two ways, or see-through: blocks would leave steps in the soft edge of a shadow, to save a megabyte
      if (f.holds !== holds || first.flipY !== t.flipY || first.colorSpace !== t.colorSpace || seeThrough) found.set(t.source, null);
    }
  };
  for (const root of roots) root.traverse((o) => { const m = (o as THREE.Mesh).material; if (Array.isArray(m)) m.forEach(look); else if (m) look(m); });
  return [...found.values()].filter((f) => f !== null).sort((a, b) => b.bytes - a.bytes);
}

/** Pack the textures the game drew itself, one after the other while it runs */
export async function condense(renderer: THREE.WebGLRenderer, finds: readonly Find[], stream: TextureStream, doorman: Doorman) {
  for (const { textures, holds } of finds) {
    const [first] = textures;
    const version = first.source.version;
    await nextFrame();
    try {
      const { levels } = await stream.pack(first, holds);
      await doorman.admit(heft(levels), () => {
        // Drawn on while it was being packed: then it is one that moves
        if (first.source.version !== version) return;
        swap(textures, levels, FORMAT[stream.blocks]);
        for (const t of textures) renderer.initTexture(t);
      });
    } catch { /* stays as it is */ }
  }
}

/** What is seen most of from a point comes first, by how much of the view the materials take up that wear it */
export function nearFirst(finds: Find[], scene: THREE.Object3D, eye: THREE.Vector3) {
  const weight = new Map<THREE.Texture['source'], number>();
  for (const [m, w] of prominence(scene, eye)) for (const slot of SLOTS) {
    const source = (m as unknown as Record<string, THREE.Texture | null | undefined>)[slot]?.source;
    if (source) weight.set(source, (weight.get(source) ?? 0) + w);
  }
  const of = ({ textures: [t] }: Find) => weight.get(t.source) ?? 0;
  return finds.sort((a, b) => of(b) - of(a));
}

/** Bytes of a texture that may go to the card in one piece: more is felt */
const PIECE = 4 << 20;

/**
 * Send what would hold up the picture in which it is first seen, before anything else goes: some seconds pass until the
 * photos are there and all is packed, and by then a cathedral may have come round the corner.
 * @param from leave out what is smaller, bytes
 */
export async function sendAhead(renderer: THREE.WebGLRenderer, finds: readonly Find[], doorman: Doorman, from: number) {
  for (const { textures, bytes } of finds) {
    if (bytes < from) continue;
    const { source } = [...textures][0];
    try {
      if (bytes > PIECE) await inPieces(renderer, textures, bytes, doorman);
      // Those with a tiling of their own, and all if they had been drawn on meanwhile
      for (const t of textures) await doorman.admit(t.source === source ? bytes : 0, () => renderer.initTexture(t));
    } catch { /* when it is seen, then */ }
  }
}

/** One that is seen while it is on its way would be black. So a twin is filled out of sight, and what the card holds of it is then handed over. */
async function inPieces(renderer: THREE.WebGLRenderer, textures: ReadonlySet<THREE.Texture>, bytes: number, doorman: Doorman) {
  const [first] = textures, { source } = first;
  const onCard = () => [...textures].some((t) => (renderer.properties.get(t) as { __webglTexture?: unknown }).__webglTexture);
  const image = first.image as (HTMLCanvasElement | HTMLImageElement) & { data?: Uint8Array<ArrayBuffer> }, { width, height } = image;
  if (onCard() || (image.data && first.flipY)) return;
  // Making the twin counts as a change of the source: what it stands at afterwards is what matters
  const twin = first.clone(), { generateMipmaps } = twin, { version } = source;
  twin.source = new THREE.TextureSource(image);
  twin.source.dataReady = false;
  twin.needsUpdate = true;
  const rows = Math.ceil(height / Math.ceil(bytes / PIECE)), part = new THREE.Box2(), to = new THREE.Vector2();
  try {
    await doorman.admit(0, () => renderer.initTexture(twin));
    for (let y = 0; y < height; y += rows) {
      const high = Math.min(rows, height - y);
      // A strip of a canvas is cut out first: the browser would read back the whole of it for each
      const piece = image.data ? new THREE.DataTexture(image.data, width, height) : new THREE.Texture(await createImageBitmap(image, 0, first.flipY ? height - y - high : y, width, high,
        { imageOrientation: first.flipY ? 'flipY' : 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }));
      await doorman.admit(width * high * 4, () => {
        to.set(0, y);
        part.min.set(0, image.data ? y : 0);
        part.max.set(width, part.min.y + high);
        // The smaller copies are made once it is complete
        twin.generateMipmaps = generateMipmaps && y + high === height;
        renderer.copyTextureToTexture(piece, twin, part, to);
        twin.generateMipmaps = generateMipmaps;
      });
      if (!image.data) (piece.image as ImageBitmap).close();
      if (onCard() || source.version !== version) return;
    }
    twin.source.dataReady = true;
    for (const t of textures) {
      t.source = twin.source;
      (t as { version: number }).version++;
    }
    // From now on it holds what the twin held
    renderer.initTexture(first);
  } finally {
    twin.dispose();
  }
}

/** Textures that materials wait to show and the graphics card has not got yet: those of things that have never been in view */
export function unsent(renderer: THREE.WebGLRenderer, roots: readonly THREE.Object3D[]) {
  const found = new Set<THREE.Texture>(), seen = new Set<THREE.Material>();
  const properties = renderer.properties as { has(o: object): boolean; get(o: object): { __version?: number; uniforms?: Record<string, { value: unknown }> } };
  const take = (v: unknown) => {
    const t = v as THREE.Texture | null | undefined;
    if (!t?.isTexture || t.isRenderTargetTexture || (t as THREE.VideoTexture).isVideoTexture || !t.version || !t.image) return;
    if (!properties.has(t) || properties.get(t).__version !== t.version) found.add(t);
  };
  const look = (m: THREE.Material) => {
    if (seen.has(m)) return;
    seen.add(m);
    for (const slot of SLOTS) take((m as unknown as Record<string, unknown>)[slot]);
    if (properties.has(m)) for (const u of Object.values(properties.get(m).uniforms ?? {})) take(u?.value);
  };
  for (const root of roots) root.traverse((o) => { const m = (o as THREE.Mesh).material; if (Array.isArray(m)) m.forEach(look); else if (m) look(m); });
  return [...found];
}

/**
 * Send them while the game runs, before a crash turns the camera round to them, or all of a cathedral goes in the picture in
 * which it comes round the corner. The large ones first and never two in one picture: a driver may take them quickly and work later.
 */
export async function sendRest(renderer: THREE.WebGLRenderer, roots: readonly THREE.Object3D[], doorman: Doorman) {
  const list = unsent(renderer, roots).map((t) => {
    const { width = 0, height = 0 } = t.image as { width?: number; height?: number };
    return { t, bytes: width * height * 4 };
  }).sort((a, b) => b.bytes - a.bytes);
  // One that fails goes when it is seen
  const send = ({ t, bytes }: { t: THREE.Texture; bytes: number }) => doorman.admit(bytes, () => renderer.initTexture(t)).catch(() => {});
  const small = list.findIndex(({ bytes }) => bytes < 1048576), large = small < 0 ? list.length : small;
  for (let i = 0; i < large; i++) await send(list[i]);
  await Promise.all(list.slice(large).map(send));
}

/** Most of what may be sent ahead, bytes: shapes nobody may ever come near are not worth more of the graphics card */
const SHAPES = 48 * 1048576;

/**
 * The shapes of things that have never been in view, sent while the game runs: in a crash the camera turns round, and a
 * thousand buffers of ground, houses and trees would go in those very pictures. The nearest first.
 * three.js sends a shape when it is first drawn, so each is drawn by a stand-in that covers nothing.
 */
export async function sendShapes(renderer: THREE.WebGLRenderer, root: THREE.Object3D, eye: THREE.Vector3, doorman: Doorman, most = SHAPES) {
  const scene = new THREE.Scene(), camera = new THREE.Camera(), target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const plain = new THREE.RawShaderMaterial({
    vertexShader: 'void main() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }',
    fragmentShader: 'precision lowp float; void main() { gl_FragColor = vec4(0.0); }',
    depthTest: false,
    depthWrite: false,
  });
  // Where things stand goes with the thing, not with the shape, and three.js sends that even for a material nobody sees
  const nothing = new THREE.MeshBasicMaterial({ visible: false }), probe = new THREE.BufferGeometry();
  probe.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  const draw = (shape: THREE.BufferGeometry, crowd?: THREE.InstancedMesh) => {
    const stand = new THREE.Mesh(shape, plain), { start, count } = shape.drawRange;
    stand.frustumCulled = false;
    scene.add(stand);
    if (crowd) {
      const places = new THREE.InstancedMesh(probe, nothing, 0);
      places.instanceMatrix = crowd.instanceMatrix;
      places.instanceColor = crowd.instanceColor;
      places.frustumCulled = false;
      scene.add(places);
    }
    const was = renderer.getRenderTarget();
    shape.setDrawRange(0, 0);
    try {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
    } finally {
      shape.setDrawRange(start, count);
      renderer.setRenderTarget(was);
      scene.clear();
    }
  };
  // Whoever has been sent is listened to by the renderer, with one and the same function for all
  let listener: ((e: never) => void) | undefined;
  const { addEventListener } = probe;
  probe.addEventListener = function (this: THREE.BufferGeometry, type: string, f: (e: never) => void) {
    if (type === 'dispose') listener ??= f;
    addEventListener.call(this, type as 'dispose', f as never);
  } as typeof addEventListener;
  try {
    await doorman.admit(0, () => draw(probe));
    const sent = (g: THREE.BufferGeometry) => !!listener && g.hasEventListener('dispose', listener as never);
    const list: { o: THREE.Mesh; far: number; bytes: number }[] = [], seen = new Set<THREE.BufferGeometry>(), at = new THREE.Vector3();
    root.traverse((x) => {
      // Blocks drawn in one go have one shape for many: see strands.ts
      const o = (x.userData.page ?? x) as THREE.Mesh, g = o.geometry;
      if (!g?.attributes?.position || seen.has(g) || sent(g)) return;
      seen.add(g);
      let bytes = g.index?.array.byteLength ?? 0;
      const arrays = new Set<ArrayLike<number>>();
      for (const a of Object.values(g.attributes)) arrays.add((a as THREE.BufferAttribute).array);
      const crowd = o as THREE.InstancedMesh;
      if (crowd.isInstancedMesh) for (const a of [crowd.instanceMatrix, crowd.instanceColor]) if (a) arrays.add(a.array);
      for (const a of arrays) bytes += (a as Float32Array).byteLength;
      if (!g.boundingSphere) g.computeBoundingSphere();
      if (crowd.isInstancedMesh && !crowd.boundingSphere && crowd.count) crowd.computeBoundingSphere();
      const ball = crowd.isInstancedMesh && crowd.count ? crowd.boundingSphere! : g.boundingSphere!;
      const far = at.copy(ball.center).applyMatrix4(o.matrixWorld).distanceTo(eye) - ball.radius;
      list.push({ o, bytes, far: Number.isFinite(far) ? far : 0 });
    });
    list.sort((a, b) => a.far - b.far);
    const send = ({ o, bytes }: { o: THREE.Mesh; bytes: number }) => doorman.admit(bytes, () => {
      // Taken away or come into view in the meantime
      let top: THREE.Object3D = o;
      while (top.parent) top = top.parent;
      if (top !== root || sent(o.geometry)) return;
      draw(o.geometry, (o as THREE.InstancedMesh).isInstancedMesh ? (o as THREE.InstancedMesh) : undefined);
    }).catch(() => {});
    // As with the textures: no more than so much in one picture, however quickly the driver takes it, and a large one alone
    let going: Promise<void>[] = [], load = 0;
    for (const one of list) {
      if (one.bytes > most) continue;
      most -= one.bytes;
      if (load && load + one.bytes > 2 * 1048576) {
        await Promise.all(going);
        going = [];
        load = 0;
      }
      load += one.bytes;
      going.push(send(one));
    }
    await Promise.all(going);
  } finally {
    plain.dispose();
    nothing.dispose();
    probe.dispose();
    target.dispose();
  }
}

/**
 * How much of the view each material takes up around a point, roughly: its area over the squared distance.
 * Looked up from a dozen or so triangles of each object.
 */
export function prominence(scene: THREE.Object3D, eye: THREE.Vector3, matters: (m: THREE.Material) => boolean = () => true) {
  const seen = new Map<THREE.Material, number>();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material) || !matters(mesh.material)) return;
    const { index, attributes: { position } } = mesh.geometry;
    const triangles = position ? Math.floor((index ?? position).count / 3) : 0;
    if (!triangles) return;
    const step = Math.max(1, Math.floor(triangles / 12));
    let sum = 0;
    for (let i = 0; i < triangles; i += step) {
      [a, b, c].forEach((v, k) => v.fromBufferAttribute(position as THREE.BufferAttribute, index ? index.getX(i * 3 + k) : i * 3 + k).applyMatrix4(mesh.matrixWorld));
      const near = 9 + Math.min(a.distanceToSquared(eye), b.distanceToSquared(eye), c.distanceToSquared(eye));
      sum += Math.min(b.sub(a).cross(c.sub(a)).length() / near, 4);
    }
    seen.set(mesh.material, (seen.get(mesh.material) ?? 0) + sum * step);
  });
  return seen;
}

/**
 * A shadow map is all depth, yet three.js gives it a colour sheet of four bytes a dot that nobody looks at: make that one byte.
 * On a map of 2048 dots across this saves 12 MB, and as much writing each time it is drawn.
 */
export function slimShadow(shadow: THREE.LightShadow) {
  let { map } = shadow;
  Object.defineProperty(shadow, 'map', {
    configurable: true,
    enumerable: true,
    get: () => map,
    set(made: THREE.WebGLRenderTarget | null) {
      // Its depth is only added after this. Kinds of shadow that do look at their colours use fractions
      if (made?.texture.type === THREE.UnsignedByteType) made.texture.format = THREE.RedFormat;
      map = made;
    },
  });
}
