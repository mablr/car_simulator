/**
 * A graphics chip that draws nothing, and a page that shows nothing: enough of both for the whole game to run in Node.
 * It knows of each program which uniforms are in use, as a driver would, for three.js sends only those.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { Worker as Thread } from 'node:worker_threads';

/** Every constant of WebGL2, out of what TypeScript knows of browsers */
function constants() {
  const load = createRequire(import.meta.url), folder = join(dirname(load.resolve('typescript/package.json')), '..', '@typescript');
  const file = readdirSync(folder).map((f) => join(folder, f, 'lib', 'lib.dom.d.ts')).find((f) => { try { return readFileSync(f); } catch { return false; } });
  return Object.fromEntries([...readFileSync(file, 'utf8').matchAll(/readonly ([A-Z][A-Z0-9_]*): (0x[0-9A-Fa-f]+|\d+);/g)].map(([, k, v]) => [k, Number(v)]));
}
export const GL = constants();

const TYPES = {
  float: 'FLOAT', vec2: 'FLOAT_VEC2', vec3: 'FLOAT_VEC3', vec4: 'FLOAT_VEC4', int: 'INT', ivec2: 'INT_VEC2', ivec3: 'INT_VEC3', ivec4: 'INT_VEC4',
  uint: 'UNSIGNED_INT', uvec2: 'UNSIGNED_INT_VEC2', uvec3: 'UNSIGNED_INT_VEC3', uvec4: 'UNSIGNED_INT_VEC4', bool: 'BOOL', bvec2: 'BOOL_VEC2', bvec3: 'BOOL_VEC3', bvec4: 'BOOL_VEC4',
  mat2: 'FLOAT_MAT2', mat3: 'FLOAT_MAT3', mat4: 'FLOAT_MAT4', sampler2D: 'SAMPLER_2D', sampler3D: 'SAMPLER_3D', samplerCube: 'SAMPLER_CUBE', sampler2DShadow: 'SAMPLER_2D_SHADOW',
  sampler2DArray: 'SAMPLER_2D_ARRAY', samplerCubeShadow: 'SAMPLER_CUBE_SHADOW', usampler2D: 'UNSIGNED_INT_SAMPLER_2D', isampler2D: 'INT_SAMPLER_2D', usampler2DArray: 'UNSIGNED_INT_SAMPLER_2D_ARRAY',
};

const WORD = /\b[A-Za-z_]\w*\b/g;

/** The text of a shader as the compiler sees it: conditions decided, macros put in */
export function preprocess(source) {
  const lines = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, '').replace(/\\\r?\n/g, ' ').split('\n');
  const macros = new Map([['GL_ES', { body: '1' }], ['__VERSION__', { body: '300' }], ['GL_FRAGMENT_PRECISION_HIGH', { body: '1' }]]);
  const out = [], stack = [];
  const expand = (text, depth = 0) => {
    if (depth > 24) return text;
    let changed = false, result = '', last = 0;
    WORD.lastIndex = 0;
    for (let m; (m = WORD.exec(text));) {
      const macro = macros.get(m[0]);
      if (!macro) continue;
      let end = m.index + m[0].length, body = macro.body;
      if (macro.args) {
        const open = /^\s*\(/.exec(text.slice(end));
        if (!open) continue;
        let i = end + open[0].length, level = 1, from = i;
        const given = [];
        for (; i < text.length && level; i++) {
          const c = text[i];
          if (c === '(' || c === '[') level++;
          else if (c === ')' || c === ']') { if (!--level) given.push(text.slice(from, i)); }
          else if (c === ',' && level === 1) { given.push(text.slice(from, i)); from = i + 1; }
        }
        end = i;
        body = body.replace(WORD, (w) => (macro.args.includes(w) ? given[macro.args.indexOf(w)] ?? '' : w));
      }
      result += text.slice(last, m.index) + body;
      last = WORD.lastIndex = end;
      changed = true;
    }
    return changed ? expand(result + text.slice(last), depth + 1) : text;
  };
  const decide = (text) => {
    const plain = expand(text.replace(/defined\s*\(?\s*(\w+)\s*\)?/g, (_, n) => (macros.has(n) ? '1' : '0'))).replace(WORD, '0');
    return !!Function(`return (${plain || 0})`)();
  };
  const live = () => stack.every((s) => s.on);
  for (const line of lines) {
    const [, what, rest = ''] = /^\s*#\s*(\w+)\s*(.*)$/.exec(line) ?? [];
    if (!what) { if (live()) out.push(expand(line)); continue; }
    if (what === 'ifdef' || what === 'ifndef' || what === 'if') {
      const on = live() && (what === 'if' ? decide(rest) : macros.has(rest.trim()) === (what === 'ifdef'));
      stack.push({ on, done: on, outer: live() });
    } else if (what === 'elif' || what === 'else') {
      const s = stack.at(-1);
      s.on = s.outer && !s.done && (what === 'else' || decide(rest));
      s.done ||= s.on;
    } else if (what === 'endif') stack.pop();
    else if (live() && what === 'define') {
      const [, name, , args, body] = /^(\w+)(\(([^)]*)\))?\s*(.*)$/.exec(rest);
      macros.set(name, { args: args === undefined ? undefined : args.split(',').map((a) => a.trim()), body });
    } else if (live() && what === 'undef') macros.delete(rest.trim());
  }
  return out.join('\n');
}

/** What is declared, and which names main() gets to */
function look(source, vertex) {
  const text = preprocess(source), structs = new Map(), uniforms = [], inputs = [], functions = new Map(), start = [];
  let bare = text.replace(/\bstruct\s+(\w+)\s*\{([^}]*)\}\s*;/g, (_, name, body) => {
    structs.set(name, [...body.matchAll(/(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+([^;]+);/g)].flatMap(([, type, names]) => names.split(',').map((n) => ({ type, name: n.trim() }))));
    return '';
  });
  bare = bare.replace(/(?:layout\s*\([^)]*\)\s*)?\buniform\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+([^;{]+);/g, (_, type, names) => {
    for (const n of names.split(',')) {
      const [, name, size] = /(\w+)\s*(?:\[([^\]]+)\])?/.exec(n);
      uniforms.push({ type, name, size: size === undefined ? undefined : Number(Function(`return (${size})`)()) });
    }
    return '';
  });
  if (vertex) bare = bare.replace(/(?:layout\s*\([^)]*\)\s*)?\b(?:in|attribute)\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+([^;(){}]+);/g, (_, type, names) => {
    for (const n of names.split(',')) inputs.push({ type, name: n.trim() });
    return '';
  });
  // Functions, by their braces; what lies between them counts as used
  let at = 0;
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] !== '{') continue;
    let level = 1, j = i + 1;
    while (level && j < bare.length) { if (bare[j] === '{') level++; else if (bare[j] === '}') level--; j++; }
    const head = bare.slice(at, i), name = /(\w+)\s*\([^()]*\)\s*$/.exec(head)?.[1];
    if (name) functions.set(name, `${functions.get(name) ?? ''} ${bare.slice(i, j)}`);
    start.push(name ? head.slice(0, head.lastIndexOf(name)) : bare.slice(at, j));
    at = i = j;
    i--;
  }
  const used = new Set(), todo = [start.join(' '), functions.get('main') ?? ''];
  while (todo.length) for (const w of todo.pop().match(WORD) ?? []) if (!used.has(w)) { used.add(w); if (functions.has(w)) todo.push(functions.get(w)); }
  return { uniforms, inputs, structs, used };
}

function reflect(vertexSource, fragmentSource) {
  const sides = [look(vertexSource, true), look(fragmentSource, false)], uniforms = new Map();
  const add = ({ structs }, type, name, size) => {
    const parts = structs.get(type);
    if (!parts) { uniforms.set(name, { name: size === undefined ? name : `${name}[0]`, size: size ?? 1, type: GL[TYPES[type]] }); if (!TYPES[type]) throw new Error(`What is ${type} ${name}?`); return; }
    for (let i = 0; i < (size ?? 1); i++) for (const p of parts) {
      const [, own, many] = /(\w+)\s*(?:\[\s*(\d+)\s*\])?/.exec(p.name);
      add({ structs }, p.type, `${name}${size === undefined ? '' : `[${i}]`}.${own}`, many && Number(many));
    }
  };
  for (const s of sides) for (const u of s.uniforms) if (s.used.has(u.name)) add(s, u.type, u.name, u.size);
  return { uniforms: [...uniforms.values()], inputs: sides[0].inputs.filter((i) => sides[0].used.has(i.name)).map((i) => ({ name: i.name, size: 1, type: GL[TYPES[i.type]] })) };
}

const EXTENSIONS = new Set(['EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'OES_texture_float_linear', 'EXT_float_blend', 'WEBGL_multi_draw']);

/** @param tally what is counted: `calls`, `triangles`, `uniforms`, `programs`, `binds`, `bytes`. Its `drawn` is called for each draw, if there is one. */
export function makeChip(tally, canvas) {
  const known = new Map(), nothing = () => {}, bound = {};
  const multi = {
    multiDrawElementsWEBGL(mode, counts, from, type, offsets, at, many) {
      if (!tally.on) return;
      let all = 0;
      for (let i = 0; i < many; i++) all += counts[from + i];
      drawn(mode, all, 1);
    },
  };
  const gl = {
    ...GL, canvas, drawingBufferWidth: 960, drawingBufferHeight: 540, drawingBufferColorSpace: 'srgb', unpackColorSpace: 'srgb',
    getContextAttributes: () => ({ alpha: false, antialias: false, depth: true, stencil: false, premultipliedAlpha: true }),
    isContextLost: () => false, getError: () => 0,
    getExtension: (n) => (n === 'WEBGL_multi_draw' ? multi : EXTENSIONS.has(n) ? {} : null), getSupportedExtensions: () => [...EXTENSIONS],
    getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
    getParameter(p) {
      if (p === GL.VERSION) return 'WebGL 2.0';
      if (p === GL.SHADING_LANGUAGE_VERSION) return 'WebGL GLSL ES 3.00';
      if (p === GL.VIEWPORT || p === GL.SCISSOR_BOX) return new Int32Array([0, 0, 960, 540]);
      if (p === GL.MAX_TEXTURE_IMAGE_UNITS || p === GL.MAX_VERTEX_TEXTURE_IMAGE_UNITS) return 16;
      if (p === GL.MAX_COMBINED_TEXTURE_IMAGE_UNITS) return 32;
      if (p === GL.MAX_SAMPLES) return 4;
      if (p === GL.MAX_VERTEX_UNIFORM_VECTORS || p === GL.MAX_FRAGMENT_UNIFORM_VECTORS) return 1024;
      if (p === GL.MAX_VERTEX_ATTRIBS) return 16;
      return p === GL.VENDOR || p === GL.RENDERER ? 'none' : 8192;
    },
    checkFramebufferStatus: () => GL.FRAMEBUFFER_COMPLETE, getInternalformatParameter: () => new Int32Array([4]),
    fenceSync: () => ({}), clientWaitSync: () => GL.ALREADY_SIGNALED, getSyncParameter: () => GL.SIGNALED,
    getQueryParameter: () => 1, isProgram: () => true,
    createShader: (type) => ({ type, source: '' }), shaderSource: (s, text) => { s.source = text; }, getShaderSource: (s) => s.source,
    getShaderParameter: () => true, getShaderInfoLog: () => '', getProgramInfoLog: () => '',
    createProgram: () => ({ shaders: [], names: new Map() }), attachShader: (p, s) => { p.shaders.push(s); }, getAttachedShaders: (p) => p.shaders,
    linkProgram(p) {
      const [v, f] = [GL.VERTEX_SHADER, GL.FRAGMENT_SHADER].map((t) => p.shaders.find((s) => s.type === t).source), key = `${v}\0${f}`;
      p.label = /#define SHADER_NAME (.+)/.exec(f)?.[1] ?? 'unnamed';
      if (!known.has(key)) known.set(key, reflect(v, f));
      Object.assign(p, known.get(key));
      p.at = new Map(p.uniforms.map((u) => [u.name, { program: p, name: u.name }]));
      p.told = new Map();
    },
    getProgramParameter: (p, what) => (what === GL.ACTIVE_UNIFORMS ? p.uniforms.length : what === GL.ACTIVE_ATTRIBUTES ? p.inputs.length : true),
    getActiveUniform: (p, i) => p.uniforms[i], getActiveAttrib: (p, i) => p.inputs[i],
    getUniformLocation: (p, name) => p.at.get(name) ?? p.at.get(`${name}[0]`) ?? null,
    getAttribLocation: (p, name) => p.inputs.findIndex((i) => i.name === name), getUniformBlockIndex: () => 0,
    useProgram(p) { if (tally.on) tally.programs++; bound.program = p; },
    bindTexture(target, t) { if (tally.on) tally.binds++; (bound.textures ??= [])[bound.place ?? 0] = t; },
    activeTexture(place) { bound.place = place - GL.TEXTURE0; },
    bindFramebuffer(target, f) { if (target !== GL.READ_FRAMEBUFFER) bound.frame = f; },
    bindVertexArray(v) { bound.array = v; },
  };
  for (const kind of ['Texture', 'Buffer', 'Framebuffer', 'Renderbuffer', 'VertexArray', 'Query', 'Sampler']) { let n = 0; gl[`create${kind}`] = () => ({ kind, number: n++ }); }
  // Written out: gathering what they are given would be garbage, and be blamed on the game
  const drawn = (mode, corners, many) => {
    tally.calls++;
    if (mode === GL.TRIANGLES) tally.triangles += (corners / 3) * many;
    tally.drawn?.(bound, mode, corners, many);
  };
  gl.drawArrays = (mode, from, count) => { if (tally.on) drawn(mode, count, 1); };
  gl.drawElements = (mode, count, type, from) => { if (tally.on) drawn(mode, count, 1); };
  gl.drawArraysInstanced = (mode, from, count, many) => { if (tally.on) drawn(mode, count, many); };
  gl.drawElementsInstanced = (mode, count, type, from, many) => { if (tally.on) drawn(mode, count, many); };
  gl.bufferData = (_, data, __, ___, n) => { if (tally.on && data.byteLength) tally.bytes += n ? n * data.BYTES_PER_ELEMENT : data.byteLength; };
  gl.bufferSubData = (_, __, data, ___, n) => { if (tally.on) tally.bytes += n ? n * data.BYTES_PER_ELEMENT : data.byteLength; };
  const uniform = (at, a, b, c, d) => {
    if (!tally.on && !tally.listens) return;
    tally.uniforms++;
    if (tally.listens && at) at.program.told.set(at.name, [a, b, c, d].filter((x) => x !== undefined && x !== false).flatMap((x) => (typeof x === 'object' ? Array.from(x) : x)));
  };
  for (const n of ['1f', '2f', '3f', '4f', '1i', '2i', '3i', '4i', '1ui', '2ui', '3ui', '4ui', '1fv', '2fv', '3fv', '4fv', '1iv', '2iv', '3iv', '4iv', '1uiv', '2uiv', '3uiv', '4uiv', 'Matrix2fv', 'Matrix3fv', 'Matrix4fv']) gl[`uniform${n}`] = uniform;
  for (const n of ['pixelStorei', 'texParameteri', 'texParameterf', 'texImage2D', 'texImage3D', 'texSubImage2D', 'texSubImage3D', 'texStorage2D', 'texStorage3D', 'copyTexSubImage2D', 'copyTexSubImage3D', 'compressedTexImage2D',
    'compressedTexSubImage2D', 'generateMipmap', 'bindBuffer', 'bindRenderbuffer', 'bindBufferBase', 'bindSampler', 'renderbufferStorage', 'renderbufferStorageMultisample', 'framebufferTexture2D', 'framebufferTextureLayer',
    'framebufferRenderbuffer', 'drawBuffers', 'readBuffer', 'blitFramebuffer', 'invalidateFramebuffer', 'readPixels', 'getBufferSubData', 'viewport', 'scissor', 'enable', 'disable', 'blendFunc', 'blendFuncSeparate',
    'blendEquation', 'blendEquationSeparate', 'blendColor', 'colorMask', 'depthMask', 'depthFunc', 'depthRange', 'clearColor', 'clearDepth', 'clearStencil', 'clear', 'clearBufferfv', 'clearBufferfi', 'clearBufferiv', 'clearBufferuiv',
    'stencilMask', 'stencilFunc', 'stencilOp', 'cullFace', 'frontFace', 'polygonOffset', 'lineWidth', 'enableVertexAttribArray', 'disableVertexAttribArray', 'vertexAttribPointer', 'vertexAttribIPointer', 'vertexAttribDivisor',
    'vertexAttrib1fv', 'vertexAttrib2fv', 'vertexAttrib3fv', 'vertexAttrib4fv', 'compileShader', 'deleteShader', 'deleteProgram', 'deleteTexture', 'deleteBuffer', 'deleteFramebuffer', 'deleteRenderbuffer', 'deleteVertexArray',
    'deleteQuery', 'deleteSync', 'deleteSampler', 'beginQuery', 'endQuery', 'bindAttribLocation', 'uniformBlockBinding', 'samplerParameteri', 'flush', 'finish', 'hint', 'copyTexImage2D', 'copyBufferSubData']) gl[n] = nothing;
  /** Counts every call by its name from now on */
  gl.countAll = (into) => {
    for (const [n, f] of Object.entries(gl)) if (typeof f === 'function' && n !== 'countAll') gl[n] = (...a) => { into[n] = (into[n] ?? 0) + 1; return f(...a); };
  };
  return gl;
}

/** Puts a page around the game that has everything it asks for and shows nothing of it. @returns the way to let pictures pass */
export function makePage({ root, address, stored = {}, tally, workers = '' }) {
  const always = (value) => () => value, g = globalThis;
  /** Whatever is asked of it is there, can be called, and gives the same again */
  const paint = new Proxy(function () {}, {
    get: (t, k) => (k === Symbol.toPrimitive ? () => 1 : k === 'then' ? undefined : k === 'width' ? 10 : k in t && typeof k === 'string' && k !== 'name' && k !== 'length' ? t[k] : paint),
    apply: always(undefined), set: (t, k, v) => { t[k] = v; return true; },
  });
  const surface = (canvas) => new Proxy({}, {
    get: (t, k) => {
      if (k === 'canvas') return canvas;
      if (k === 'getImageData') return (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
      if (k === 'createImageData') return (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
      if (k === 'measureText') return () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
      return k in t ? t[k] : /^create/.test(String(k)) ? () => ({ addColorStop() {}, setTransform() {} }) : () => {};
    },
    set: (t, k, v) => { t[k] = v; return true; },
  });
  let chip;
  class Element extends EventTarget {
    constructor(tag = 'div') {
      super();
      Object.assign(this, { tagName: tag.toUpperCase(), nodeName: tag.toUpperCase(), children: [], childNodes: [], dataset: {}, attributes: {}, textContent: '', className: '', id: '', value: '', width: 300, height: 150, clientWidth: 960, clientHeight: 540, offsetWidth: 100, offsetHeight: 100, hidden: false });
      const set = new Set();
      this.classList = { add: (...n) => n.forEach((x) => set.add(x)), remove: (...n) => n.forEach((x) => set.delete(x)), toggle: (n, on = !set.has(n)) => { if (on) set.add(n); else set.delete(n); return on; }, contains: (n) => set.has(n), replace() {} };
      this.style = { setProperty() {}, removeProperty() {}, getPropertyValue: always('') };
    }
    /** As much of a page as is written down in one piece, for others to look up parts of it */
    set innerHTML(html) {
      this.children.length = 0;
      const open = [this];
      for (const [, close, tag, rest] of String(html).matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g)) {
        if (close) { while (open.length > 1 && open.pop().tagName !== tag.toUpperCase()); continue; }
        const e = document.createElement(tag);
        for (const [, k, , v = ''] of rest.matchAll(/([\w-]+)(="([^"]*)")?/g)) {
          e.attributes[k] = v;
          if (k === 'id') { e.id = v; elements[v] = e; }
          if (k === 'class') e.classList.add(...v.split(' ').filter(Boolean));
          if (k.startsWith('data-')) e.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
        }
        open.at(-1).append(e);
        if (!rest.endsWith('/') && !/^(br|img|input|hr|meta|link)$/.test(tag)) open.push(e);
      }
    }
    get innerHTML() { return ''; }
    get firstChild() { return this.children[0] ?? null; }
    get firstElementChild() { return this.children[0] ?? null; }
    get lastElementChild() { return this.children.at(-1) ?? null; }
    get parentElement() { return this.parentNode ?? null; }
    append(...c) { for (const x of c) if (typeof x === 'object') { x.parentNode = this; this.children.push(x); } }
    prepend(...c) { this.append(...c); }
    appendChild(c) { this.append(c); return c; }
    insertBefore(c) { this.append(c); return c; }
    replaceChildren(...c) { this.children.length = 0; this.append(...c); }
    removeChild(c) { return c; }
    insertAdjacentHTML() {}
    insertAdjacentElement(_, c) { return c; }
    before() {} after() {} remove() {} focus() {} blur() {} click() {} scrollIntoView() {} setPointerCapture() {} releasePointerCapture() {} showModal() {} close() {} animate() { return { cancel() {}, finished: Promise.resolve() }; }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k] ?? null; }
    setAttributeNS(_, k, v) { this.setAttribute(k, v); }
    removeAttribute(k) { delete this.attributes[k]; }
    toggleAttribute() {}
    hasAttribute(k) { return k in this.attributes; }
    getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 960, bottom: 540, width: 960, height: 540 }; }
    querySelector(q) { return this.querySelectorAll(q)[0] ?? ((this.found ??= {})[q] ??= new Element(/^[a-z]+/.exec(q)?.[0])); }
    querySelectorAll(q) {
      const found = [];
      const go = (e) => { for (const c of e.children) { if (c.matches?.(q)) found.push(c); if (c.children) go(c); } };
      go(this);
      return found;
    }
    closest(q) { return this.matches(q) ? this : this.parentNode?.closest?.(q) ?? null; }
    matches(q) {
      return q.split(',').some((one) => {
        const steps = one.trim().split(/[\s>]+/), fits = (e, s) => (/^[a-z][\w-]*/i.exec(s)?.[0].toUpperCase() ?? e.tagName) === e.tagName
          && [...s.matchAll(/#([\w-]+)/g)].every(([, x]) => e.id === x) && [...s.matchAll(/\.([\w-]+)/g)].every(([, x]) => e.classList.contains(x))
          && [...s.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, k, v]) => k in e.attributes && (v === undefined || e.attributes[k] === v))
          && (!s.includes(':last-child') || e.parentNode.children.at(-1) === e);
        if (!fits(this, steps.at(-1))) return false;
        let e = this.parentNode;
        for (const s of steps.slice(0, -1).reverse()) { while (e && !fits(e, s)) e = e.parentNode; if (!e) return false; e = e.parentNode; }
        return true;
      });
    }
    contains() { return false; }
    getContext(kind) { return kind.startsWith('webgl') ? (chip ??= makeChip(tally, this)) : (this.surface ??= surface(this)); }
    toDataURL() { return ''; }
    transferControlToOffscreen() { return this; }
    async decode() { this.width = this.height = 256; }
    toString() { return `<${this.tagName}>`; }
  }
  const elements = {}, document = new Element('document');
  Object.assign(document, {
    hidden: false, visibilityState: 'visible', readyState: 'complete', fullscreenElement: null, fullscreenEnabled: false, activeElement: null, title: '', cookie: '', fonts: { ready: Promise.resolve(), load: async () => [], add() {}, check: always(true) },
    createElement: (t) => new Element(t), createElementNS: (_, t) => new Element(t), createTextNode: () => new Element('text'), createDocumentFragment: () => new Element('fragment'),
    getElementById: (id) => (elements[id] ??= new Element(id === 'view' ? 'canvas' : 'div')), body: new Element('body'), documentElement: new Element('html'), head: new Element('head'),
  });
  const box = (kept) => { const m = new Map(Object.entries(kept)); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), clear: () => m.clear() }; };
  const events = new EventTarget(), url = new URL(address);
  // The page's own clock: a picture is always 1/60 s
  let clock = 1000, held = false, next = [], number = 0;
  const put = (name, value) => Object.defineProperty(g, name, { value, writable: true, configurable: true });
  for (const [k, v] of Object.entries({
    window: g, self: g, document, HTMLElement: Element, Element, HTMLCanvasElement: Element, HTMLImageElement: Element, HTMLVideoElement: class {}, ImageData: class { constructor(d, w, h) { Object.assign(this, { data: d, width: w, height: h }); } },
    VideoFrame: class {}, Image: class extends Element { constructor() { super('img'); } }, OffscreenCanvas: class extends Element { constructor(w, h) { super('canvas'); this.width = w; this.height = h; } },
    localStorage: box(stored), sessionStorage: box({}), location: { href: url.href, search: url.search, hash: '', origin: url.origin, pathname: url.pathname, protocol: url.protocol, host: url.host, reload() {} },
    navigator: { userAgent: 'node', language: 'en', languages: ['en'], maxTouchPoints: 0, platform: 'Linux', hardwareConcurrency: 4, getGamepads: () => [], vibrate() {}, clipboard: {} },
    screen: { width: 960, height: 540, orientation: Object.assign(new EventTarget(), { type: 'landscape-primary', lock: async () => {}, unlock() {} }) },
    innerWidth: 960, innerHeight: 540, devicePixelRatio: 1, isSecureContext: false, crossOriginIsolated: false, history: { replaceState() {}, pushState() {} },
    matchMedia: (q) => Object.assign(new EventTarget(), { matches: /pointer: fine|hover: hover|landscape/.test(q), media: q, addListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: always('') }), WebGL2RenderingContext: Object.assign(function () {}, GL), WebGLRenderingContext: function () {},
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
    // Of what is worked out beside the game only that comes back for which there is a file in `workers`
    Worker: class extends EventTarget {
      constructor(address) {
        super();
        const file = join(workers, String(address).split('/').at(-1).split('?')[0].replace(/\.ts$/, '.mjs'));
        if (!workers || !existsSync(file)) return;
        this.thread = new Thread(`const { parentPort } = require('node:worker_threads'); globalThis.self = globalThis; globalThis.postMessage = (m, t) => parentPort.postMessage(m, t);
          const early = []; let take = (data) => early.push(data); parentPort.on('message', (data) => take(data)); import(${JSON.stringify(file)}).then(() => { take = (data) => self.onmessage({ data }); early.forEach(take); });`, { eval: true });
        this.thread.on('message', (data) => this.onmessage?.({ data }));
        this.thread.on('error', (e) => { console.error(e); this.onerror?.(e); });
        this.thread.unref();
      }
      postMessage(m, t) { this.thread?.postMessage(m, t); }
      terminate() { void this.thread?.terminate(); }
    }, AudioContext: undefined, ResizeObserver: class { observe() {} disconnect() {} unobserve() {} }, IntersectionObserver: class { observe() {} disconnect() {} }, MutationObserver: class { observe() {} disconnect() {} },
    createImageBitmap: async () => { throw new Error('no pictures here'); },
    fetch: async (a) => { const path = new URL(String(a), 'http://dry/').pathname; if (/avif|webp|png|jpe?g|ktx/.test(path)) return { ok: false, status: 404 }; const data = readFileSync(resolve(root, 'public', `.${path}`)); return { ok: true, status: 200, blob: async () => new Blob([data]), arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), json: async () => JSON.parse(data), text: async () => String(data) }; },
    requestAnimationFrame: (f) => { next.push(f); if (!held && next.length === 1) setImmediate(() => g.__step()); return ++number; }, cancelAnimationFrame() {},
    __step: () => { const now = next; next = []; clock += 1000 / 60; for (const f of now) f(clock); return now.length; },
    __hold: () => { held = true; },
  })) put(k, v);
  return { chip: () => chip, hold: g.__hold, step: g.__step };
}
