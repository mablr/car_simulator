/**
 * Packs the photographed surfaces the way the game does and compares what the card then shows with the original.
 *
 *   node scripts/pack.mjs [size=1024] [names=asphalt,setts] [blocks=bc7,astc] [pairs=0,16,64] [crops=folder]
 */
import { createRequire } from 'node:module';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const arg = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const size = arg.size ?? '1024';
const names = arg.names?.split(',') ?? readdirSync(`public/textures/${size}`).filter((f) => !f.includes('.nr.')).map((f) => f.replace('.avif', ''));
const { chromium } = createRequire(import.meta.url)('playwright');
const server = await createServer({ server: { port: 0, hmr: false, watch: null }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

async function compare({ url, packing, crop }) {
  const { BlockEncoder } = await import('/src/render/blockEncoder.ts');
  window.__gl ??= new OffscreenCanvas(1, 1).getContext('webgl2');
  const gl = window.__gl;
  window.__encoder ??= new BlockEncoder(gl);
  const image = await createImageBitmap(await (await fetch(url)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  await window.__encoder.pack(image, packing); // compile first
  const t = performance.now();
  const { levels, mean } = await window.__encoder.pack(image, packing);
  const ms = performance.now() - t;
  // Shown by the card itself, on eight bits
  const bc = gl.getExtension('EXT_texture_compression_bptc'), astc = gl.getExtension('WEBGL_compressed_texture_astc');
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  const format = packing.blocks === 'bc7' ? bc.COMPRESSED_RGBA_BPTC_UNORM_EXT : astc.COMPRESSED_RGBA_ASTC_4x4_KHR;
  gl.texStorage2D(gl.TEXTURE_2D, levels.length, format, image.width, image.height);
  levels.forEach((l, i) => gl.compressedTexSubImage2D(gl.TEXTURE_2D, i, 0, 0, l.width, l.height, format, l.data));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const p = gl.createProgram();
  for (const [k, s] of [[gl.VERTEX_SHADER, '#version 300 es\nvoid main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0,1);}'], [gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;uniform sampler2D t;uniform int l;out vec4 o;void main(){o=texelFetch(t,ivec2(gl_FragCoord.xy),l);}']]) { const x = gl.createShader(k); gl.shaderSource(x, s); gl.compileShader(x); gl.attachShader(p, x); }
  gl.linkProgram(p); gl.useProgram(p);
  const out = gl.createTexture(), fb = gl.createFramebuffer();
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, out);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, image.width, image.height);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
  const show = (l) => {
    const w = levels[l].width, h = levels[l].height;
    gl.viewport(0, 0, w, h);
    gl.uniform1i(gl.getUniformLocation(p, 'l'), l);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px;
  };
  const got = show(0);
  const canvas = new OffscreenCanvas(image.width, image.height), ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const want = ctx.getImageData(0, 0, image.width, image.height).data;
  const err = [0, 0, 0];
  let worst = 0;
  for (let i = 0; i < want.length; i++) if ((i & 3) < 3) { const d = got[i] - want[i]; err[i & 3] += d * d; worst = Math.max(worst, Math.abs(d)); }
  const db = (e) => 10 * Math.log10(65025 / Math.max(e, 1e-9));
  const n = want.length / 4;
  const kinds = {};
  for (let i = 0; i < levels[0].data.length; i += 16) { const b = levels[0].data[i]; const m = Math.log2(b & -b); kinds[m] = (kinds[m] ?? 0) + 1; }
  // Average roughness and slope per smaller copy
  const chain = levels.map((_, l) => { const px = show(l); const s = [0, 0, 0]; for (let i = 0; i < px.length; i++) if ((i & 3) < 3) s[i & 3] += px[i]; return s.map((v) => Math.round((v / px.length) * 4)); });
  let picture;
  if (crop) {
    const c = document.createElement('canvas'); c.width = 1032; c.height = 512; const x = c.getContext('2d'); x.imageSmoothingEnabled = false;
    x.drawImage(image, 300, 300, 128, 128, 0, 0, 512, 512);
    const d = new ImageData(new Uint8ClampedArray(got), image.width, image.height); for (let i = 3; i < d.data.length; i += 4) d.data[i] = 255;
    const back = new OffscreenCanvas(image.width, image.height); back.getContext('2d').putImageData(d, 0, 0);
    x.drawImage(back, 300, 300, 128, 128, 520, 0, 512, 512);
    picture = c.toDataURL('image/png');
  }
  const bytes = levels.reduce((s, l) => s + l.data.length, 0);
  gl.deleteTexture(tex); gl.deleteTexture(out); gl.deleteFramebuffer(fb); gl.deleteProgram(p);
  return { ms, psnr: db((err[0] + err[1] + err[2]) / 3 / n), each: err.map((e) => db(e / n)), worst, mean, kinds, chain, picture, bytes, error: gl.getError() };
}

try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('!', String(e)));
  await page.route('**/blank', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`http://localhost:${server.httpServer.address().port}/blank`);
  if (arg.crops) mkdirSync(arg.crops, { recursive: true });
  const totals = {};
  for (const blocks of (arg.blocks ?? 'bc7').split(',')) for (const pairs of (arg.pairs ?? '16').split(',').map(Number)) for (const name of names) for (const nr of [false, true]) {
    const leaves = name === 'leaves' || name === 'needles';
    const holds = nr ? (leaves ? 'cover' : 'relief') : 'colour';
    const r = await page.evaluate(compare, { url: `/textures/${size}/${name}${nr ? '.nr' : ''}.avif`, packing: { blocks, holds, pairs }, crop: !!arg.crops });
    (totals[`${blocks} ${pairs} ${holds}`] ??= []).push(r.psnr);
    console.log(`${blocks} ${pairs} ${(name + (nr ? '.nr' : '')).padEnd(14)} ${r.psnr.toFixed(1)} dB (${r.each.map((e) => e.toFixed(1)).join(' ')}) worst ${r.worst} ${r.ms.toFixed(0)} ms, ${(r.bytes / 1024).toFixed(0)} KB, modes ${JSON.stringify(r.kinds)} mean ${r.mean.map((m) => m.toFixed(3)).join(' ')}${arg.chain ? ` ${r.chain.map((c) => c.join('/')).join(' ')}` : ''}${r.error ? ` GL ${r.error}` : ''}`);
    if (r.picture) writeFileSync(`${arg.crops}/${name}${nr ? '.nr' : ''}-${blocks}.png`, Buffer.from(r.picture.split(',')[1], 'base64'));
  }
  for (const [k, l] of Object.entries(totals)) console.log(`${k}: ${(l.reduce((a, b) => a + b) / l.length).toFixed(1)} dB on average, least ${Math.min(...l).toFixed(1)}`);
} finally {
  await browser.close();
  await server.close();
}
