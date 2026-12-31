import type * as THREE from 'three';

/** What of the timer extension is used here; TypeScript does not know it */
interface TimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }

/**
 * How long the graphics chip works on a frame, ms. The time between two frames cannot tell: on a screen that waits for
 * its next refresh it is the same for a chip that is nearly idle and for one that only just makes it.
 * Not every browser says. The answer comes some frames later, and nobody waits for it.
 */
export class GpuClock {
  private readonly gl: WebGL2RenderingContext;
  private readonly ext: TimerExt | null;
  private readonly free: WebGLQuery[] = [];
  private readonly asked: WebGLQuery[] = [];
  private running = false;

  constructor(renderer: THREE.WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    if (this.ext) for (let i = 0; i < 4; i++) this.free.push(this.gl.createQuery()!);
  }

  begin() {
    if (!this.ext || !this.free.length || this.gl.isContextLost()) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.free[this.free.length - 1]);
    this.running = true;
  }

  end() {
    if (!this.running) return;
    this.running = false;
    this.gl.endQuery(this.ext!.TIME_ELAPSED_EXT);
    this.asked.push(this.free.pop()!);
  }

  /** @returns ms of the oldest frame that is known by now; 0 if there is none */
  read() {
    const { gl, asked } = this;
    if (!asked.length || !gl.getQueryParameter(asked[0], gl.QUERY_RESULT_AVAILABLE)) return 0;
    const query = asked.shift()!;
    this.free.unshift(query);
    // Another program had the chip in between
    if (gl.getParameter(this.ext!.GPU_DISJOINT_EXT)) return 0;
    return (gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6;
  }

  /** After the context was lost nothing asked before will be answered */
  reset() {
    this.asked.length = this.free.length = 0;
    this.running = false;
    if (this.ext) for (let i = 0; i < 4; i++) this.free.push(this.gl.createQuery()!);
  }
}

/** Whether anything of a mesh was to be seen when it was last drawn, behind hills and houses or not: the chip counts its dots. */
export class Seen {
  /** Until something else is known */
  value = true;
  private query: WebGLQuery | null = null;
  private waiting = false;
  private drawing = false;

  constructor(private readonly renderer: THREE.WebGLRenderer, mesh: THREE.Object3D) {
    const gl = renderer.getContext?.() as WebGL2RenderingContext | undefined;
    if (!gl?.createQuery) return;
    mesh.onBeforeRender = () => {
      if (this.waiting || this.drawing) return;
      this.query ??= gl.createQuery();
      if (!this.query) return;
      gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, this.query);
      this.drawing = true;
    };
    mesh.onAfterRender = () => {
      if (!this.drawing) return;
      gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE);
      this.drawing = false;
      this.waiting = true;
    };
  }

  /** After the context was lost what was asked before will never be answered, and the question itself is gone */
  reset() {
    this.query = null;
    this.waiting = this.drawing = false;
    this.value = true;
  }

  update() {
    if (!this.waiting) return this.value;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const ready = gl.getQueryParameter(this.query!, gl.QUERY_RESULT_AVAILABLE) as boolean | null;
    // Lost, or lost and back again since it was asked: this one will never be answered
    if (ready === null) this.reset();
    else if (ready) {
      this.value = !!gl.getQueryParameter(this.query!, gl.QUERY_RESULT);
      this.waiting = false;
    }
    return this.value;
  }
}
