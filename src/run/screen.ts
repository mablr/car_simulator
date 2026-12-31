import * as THREE from 'three';
import { GpuClock } from '../render/gpuQueries';
import { sortDraws } from '../render/order';
import { chosenQuality, effectiveCost, isHandheld, Sharpness, Thrift } from '../render/quality';
import { sendLess } from '../render/send';
import { shareWeather } from '../render/shared';

/** The renderer, with as many dots as this device can fill */
export function openScreen(canvas: HTMLCanvasElement) {
  // Phones and tablets have dense screens but less power to fill them
  const handheld = isHandheld();
  const cost = effectiveCost(chosenQuality(), handheld);
  const renderer = new THREE.WebGLRenderer({
    canvas,
    // The lens smooths edges on a sheet of its own. On high-DPI mobile screens, skip WebGL MSAA to cut GPU fill cost.
    antialias: !handheld && !cost.air,
    // and has a depth of its own
    depth: !cost.air,
    powerPreference: 'high-performance',
    stencil: false,
  });
  sendLess(renderer);
  // Then three.js starts over with a new list of programs, also while the map is still loading
  canvas.addEventListener('webglcontextrestored', () => sendLess(renderer));
  shareWeather();
  const maxDpr = Math.min(devicePixelRatio || 1, handheld ? 1.5 : 2);
  // The lens draws a smaller picture larger, along its edges. Without it the browser does, and that is not pretty.
  const minDpr = handheld ? 0.7 : cost.air ? maxDpr * (cost.steady ? 0.5 : 0.55) : 1;
  const thrift = new Thrift(handheld);
  // A phone begins a little below its best, and gets there once it has shown that it can
  // and a huge screen starts with about as many dots as a common one. A picture that adds up over time starts with half the dots.
  const startDpr = handheld ? Math.min(maxDpr, 1.15) : cost.air ? Math.max(minDpr, maxDpr * Math.min(cost.steady ? 0.7 : 1, Math.sqrt((cost.steady ? 2.6e6 : 4.2e6) / (innerWidth * innerHeight * maxDpr ** 2 || 1)))) : maxDpr;
  const sharpness = new Sharpness(startDpr, minDpr, maxDpr, handheld);
  const clock = new GpuClock(renderer);
  renderer.setPixelRatio(cost.air ? maxDpr : sharpness.ratio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  sortDraws(renderer);
  return { renderer, handheld, cost, maxDpr, sharpness, thrift, clock };
}

/** How fast the screen is, ms: that can only be seen while there is nothing to draw */
export const screenBeat = () => new Promise<number>((done) => {
  const gaps: number[] = [];
  let before = 0;
  const look = (now: number) => {
    if (before) gaps.push(now - before);
    before = now;
    if (gaps.length < 12) requestAnimationFrame(look);
    else done(gaps.sort((a, b) => a - b)[4]);
  };
  requestAnimationFrame(look);
  // No frames come while the page is hidden
  setTimeout(() => done(1000 / 60), 900);
});
