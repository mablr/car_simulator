import * as THREE from 'three';
import { AWAKE } from '../render/awake';
import { CLIMATE } from '../render/climate';
import { isHandheld } from '../render/quality';
import { chainOnBeforeCompile } from '../render/shaders';
import { drawn } from '../render/texture';
import { IRON, roll } from './painter';

/**
 * One picture for everything thin or flat that dresses up a house: railings, names of shops, signs, awnings, bills,
 * scribbles, aerials and roof windows. So all of it together costs one mesh for each block of houses.
 */
const SIZE = 1024;
/** Cells of the picture: x, y from the top, width, height, how many beside each other, and rows */
const CELLS = {
  name: [0, 260, 256, 54, 4, 4],
  awning: [0, 480, 1024, 60, 1, 2],
  sign: [0, 606, 128, 126, 5, 1],
  aerial: [640, 606, 128, 126, 2, 1],
  skylight: [896, 606, 128, 126, 1, 1],
  bill: [0, 738, 128, 184, 8, 1],
  scribble: [0, 926, 170, 98, 6, 1],
} as const;
export type Trimming = keyof typeof CELLS;
export const kindsOf = (what: Trimming) => CELLS[what][4] * CELLS[what][5];
/** Width of a drawn thing against its height */
export const shapeOf = (what: Trimming) => CELLS[what][2] / CELLS[what][3];

/** Corners of a cell, in the order Mesher.quad wants them: bottom left, bottom right, top right, top left */
export function trimming(what: Trimming, which: number): number[] {
  const [x, y, w, h, across, down] = CELLS[what];
  const k = Math.floor(which) % (across * down);
  // Half a dot in from the edge, so that a neighbour never shows
  const [u, v] = [(x + (k % across) * w + 1) / SIZE, 1 - (y + Math.floor(k / across) * h + 1) / SIZE];
  const [u1, v0] = [u + (w - 2) / SIZE, v - (h - 2) / SIZE];
  return [u, v0, u1, v0, u1, v, u, v];
}
/** A stretch of railing, a metre high. Four metres of it fit across the picture, which repeats */
export const railingUv = (length: number) => [0, 0.752, length / 4, 0.752, length / 4, 0.998, 0, 0.998];
/** A stretch of striped cloth */
export function awningUv(which: number, length: number) {
  const uv = trimming('awning', which);
  return [0, uv[1], length / 4, uv[1], length / 4, uv[5], 0, uv[5]];
}

/** What is written over shops. Trades, not names of anybody */
const NAMES = {
  fr: ['BOULANGERIE', 'CAFÉ', 'LIBRAIRIE', 'FLEURS', 'PHARMACIE', 'TABAC', 'FROMAGERIE', 'COIFFEUR', 'BRASSERIE', 'ANTIQUITÉS', 'ÉPICERIE', 'OPTIQUE', 'PRESSING', 'CHAUSSURES', 'VINS', 'BIJOUX'],
  pt: ['PADARIA', 'CAFÉ', 'LIVRARIA', 'FLORES', 'FARMÁCIA', 'TABACARIA', 'LANCHONETE', 'CABELEIREIRO', 'RESTAURANTE', 'ANTIGUIDADES', 'MERCADO', 'ÓTICA', 'LAVANDERIA', 'CALÇADOS', 'SUCOS', 'JOIAS'],
};
export type Tongue = keyof typeof NAMES;
const FACES = ['600 34px Georgia, "Times New Roman", serif', '700 32px "Helvetica Neue", Helvetica, Arial, sans-serif', 'italic 600 36px Georgia, "Times New Roman", serif', '400 33px "Gill Sans", Optima, Candara, sans-serif'];

function paint(ctx: CanvasRenderingContext2D, tongue: Tongue) {
  const cell = (what: Trimming, k: number, draw: (w: number, h: number) => void) => {
    const [x, y, w, h, across] = CELLS[what];
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + (k % across) * w, y + Math.floor(k / across) * h, w, h);
    ctx.clip();
    ctx.translate(x + (k % across) * w, y + Math.floor(k / across) * h);
    draw(w, h);
    ctx.restore();
  };
  const disc = (x: number, y: number, r: number) => { ctx.beginPath(); ctx.arc(x, y, r, 0, 7); };

  // Railing
  ctx.fillStyle = ctx.strokeStyle = IRON;
  ctx.fillRect(0, 10, SIZE, 14);
  ctx.fillRect(0, 226, SIZE, 12);
  ctx.lineWidth = 6;
  for (let i = 0; i < 32; i++) ctx.fillRect(i * 32 + 12, 10, 8, 224);
  for (let i = 0; i < 16; i++) { disc(i * 64 + 32, 120, 24); ctx.stroke(); }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  NAMES[tongue].forEach((name, k) => cell('name', k, (w, h) => {
    ctx.font = FACES[k % FACES.length];
    // A shade below the letters, as if they stood off the board
    ctx.fillStyle = 'rgb(0 0 0 / 0.45)';
    ctx.fillText(name, w / 2 + 2, h / 2 + 3, w - 12);
    ctx.fillStyle = '#fff';
    ctx.fillText(name, w / 2, h / 2, w - 12);
  }));

  // Cloth, to be dyed by the corners. Its lower edge is cut in scallops
  for (const k of [0, 1]) cell('awning', k, (w, h) => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h - 8);
    for (let x = 0; x < w; x += 32) { disc(x + 16, h - 9, 15); ctx.fill(); }
    if (k) { ctx.globalCompositeOperation = 'source-atop'; ctx.fillStyle = '#4a4640'; for (let x = 0; x < w; x += 64) ctx.fillRect(x, 0, 32, h); }
    ctx.globalCompositeOperation = 'source-atop';
    const shade = ctx.createLinearGradient(0, 0, 0, h);
    shade.addColorStop(0, 'rgb(0 0 0 / 0.16)');
    shade.addColorStop(0.3, 'rgb(0 0 0 / 0)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, w, h);
  });

  const signs: ((c: number) => void)[] = [
    // A chemist's cross, a tobacconist's lozenge, a cup, a loaf, a key
    (c) => { ctx.fillStyle = '#17a35a'; ctx.fillRect(c - 18, 10, 36, 106); ctx.fillRect(10, c - 18, 108, 36); ctx.strokeStyle = '#d9ffe8'; ctx.lineWidth = 4; ctx.strokeRect(c - 9, 20, 18, 86); ctx.strokeRect(20, c - 9, 88, 18); },
    (c) => { ctx.fillStyle = '#c22420'; ctx.beginPath(); ctx.moveTo(c, 4); ctx.lineTo(c + 34, c); ctx.lineTo(c, 122); ctx.lineTo(c - 34, c); ctx.fill(); ctx.fillStyle = '#fff'; ctx.font = '700 15px Arial, sans-serif'; ctx.fillText(tongue === 'fr' ? 'TABAC' : 'TABACO', c, c, 60); },
    (c) => { ctx.fillStyle = '#2b1a12'; disc(c, c, 56); ctx.fill(); ctx.fillStyle = '#f0e3c8'; ctx.fillRect(c - 26, c - 14, 44, 32); disc(c + 20, c + 1, 11); ctx.strokeStyle = '#f0e3c8'; ctx.lineWidth = 6; ctx.stroke(); ctx.fillRect(c - 34, c + 24, 62, 5); },
    (c) => { ctx.fillStyle = '#e8dcc0'; disc(c, c, 56); ctx.fill(); ctx.fillStyle = '#a8662a'; ctx.beginPath(); ctx.ellipse(c, c, 42, 19, -0.5, 0, 7); ctx.fill(); ctx.strokeStyle = '#6d3d14'; ctx.lineWidth = 4; for (let k = -2; k < 3; k++) { ctx.beginPath(); ctx.moveTo(c + k * 14 - 6, c - k * 7 - 10); ctx.lineTo(c + k * 14 + 6, c - k * 7 + 8); ctx.stroke(); } },
    (c) => { ctx.fillStyle = '#1f3a4d'; ctx.fillRect(10, 26, 108, 74); ctx.strokeStyle = ctx.fillStyle = '#e9c46a'; ctx.lineWidth = 7; disc(c - 26, c - 1, 13); ctx.stroke(); ctx.fillRect(c - 12, c - 4, 48, 7); ctx.fillRect(c + 20, c, 6, 15); ctx.fillRect(c + 30, c, 6, 12); },
  ];
  signs.forEach((draw, k) => cell('sign', k, (_, h) => draw(h / 2 + 1)));

  cell('aerial', 0, (w, h) => {
    ctx.fillStyle = '#4b4e50';
    ctx.fillRect(w / 2 - 2, 8, 4, h);
    ctx.fillRect(14, 22, w - 28, 3);
    for (let x = 18, k = 0; x < w - 16; x += 11, k++) ctx.fillRect(x, 22 - 13 + k * 0.7, 2.4, 29 - k * 1.4);
    ctx.fillRect(w / 2 - 22, 52, 44, 3);
    for (const x of [-20, -8, 8, 18]) ctx.fillRect(w / 2 + x, 44, 2.4, 19);
  });
  cell('aerial', 1, (w, h) => {
    ctx.fillStyle = '#6b6e70';
    ctx.fillRect(w / 2 - 3, h / 2, 6, h / 2);
    ctx.fillStyle = '#c9cac6';
    ctx.beginPath(); ctx.ellipse(w / 2, h * 0.42, 44, 48, -0.35, 0, 7); ctx.fill();
    ctx.fillStyle = '#aeb0ac';
    ctx.beginPath(); ctx.ellipse(w / 2 + 4, h * 0.44, 36, 40, -0.35, 0, 7); ctx.fill();
    ctx.strokeStyle = '#55585a'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(w / 2 - 6, h * 0.8); ctx.lineTo(w / 2 + 14, h * 0.4); ctx.stroke();
  });
  cell('skylight', 0, (w, h) => {
    ctx.fillStyle = '#51565a'; ctx.fillRect(6, 4, w - 12, h - 8);
    const sky = ctx.createLinearGradient(0, 0, w, h);
    sky.addColorStop(0, '#8ea3b4'); sky.addColorStop(0.5, '#4f5f6c'); sky.addColorStop(1, '#2b343b');
    ctx.fillStyle = sky; ctx.fillRect(16, 13, w - 32, h - 30);
  });

  // Bills: big type, a picture, an edge that has come off
  const inks = [['#f2e9d0', '#b3261e', '#1b1b1b'], ['#1d3a6b', '#f5d13b', '#ffffff'], ['#e8562a', '#1c1c1c', '#fbeed3'], ['#efece4', '#0f6b52', '#222'], ['#141414', '#e8e4da', '#d1442f'], ['#f4c430', '#23246b', '#7c1424'], ['#dfe6e2', '#444', '#c4622d'], ['#7a1f4b', '#f6d5d0', '#ffd23f']];
  inks.forEach(([paper, ink, extra], k) => cell('bill', k, (w, h) => {
    ctx.fillStyle = paper; ctx.fillRect(4, 4, w - 8, h - 8);
    ctx.fillStyle = extra;
    if (k % 3 === 0) { disc(w * 0.5, h * 0.42, 38); ctx.fill(); ctx.fillStyle = ink; disc(w * 0.62, h * 0.36, 22); ctx.fill(); }
    else if (k % 3 === 1) for (let q = 0; q < 6; q++) { ctx.fillStyle = q % 2 ? ink : extra; ctx.fillRect(14 + q * 17, h * (0.2 + 0.09 * roll()), 13, h * (0.3 + 0.2 * roll())); }
    else { ctx.beginPath(); ctx.moveTo(12, h * 0.66); ctx.lineTo(w * 0.45, h * 0.22); ctx.lineTo(w * 0.62, h * 0.48); ctx.lineTo(w * 0.78, h * 0.34); ctx.lineTo(w - 12, h * 0.66); ctx.fill(); }
    ctx.fillStyle = ink;
    ctx.font = '800 25px "Arial Narrow", Arial, sans-serif';
    ctx.fillText(tongue === 'fr' ? ['CONCERT', 'EXPO', 'CIRQUE', 'BAL', 'JAZZ', 'SOLDES', 'THÉÂTRE', 'CINÉMA'][k] : ['SHOW', 'EXPO', 'CIRCO', 'BAILE', 'JAZZ', 'SALDOS', 'TEATRO', 'CINEMA'][k], w / 2, h * (k % 2 ? 0.76 : 0.13), w - 18);
    for (let q = 0; q < 4; q++) ctx.fillRect(16, h * 0.84 + q * 5.5, (w - 32) * (0.5 + 0.5 * roll()), 2.2);
    // Rain has bleached it, somebody has pulled at it
    ctx.fillStyle = 'rgb(214 205 186 / 0.22)'; ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'destination-out';
    for (let q = 0; q < 5; q++) {
      const [x, y] = [roll() < 0.5 ? 0 : w, roll() * h];
      ctx.beginPath(); ctx.moveTo(x, y - 8 - roll() * 22);
      for (let c = 0; c < 5; c++) ctx.lineTo(Math.abs(x - 6 - roll() * 24), y - 12 + c * 7 + roll() * 5);
      ctx.lineTo(x, y + 10 + roll() * 20); ctx.fill();
    }
  }));

  // Scribbles: a few loops of one hand, sprayed, without a word in them
  for (let k = 0; k < 6; k++) cell('scribble', k, (w, h) => {
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = ['#17181b', '#8f2323', '#1f3f7d', '#e9e6dc', '#1c5b3a', '#2a2230'][k];
    ctx.lineWidth = 5 + 3 * roll();
    ctx.globalAlpha = 0.86;
    ctx.beginPath();
    let x = 18, y = h * 0.6;
    ctx.moveTo(x, y);
    while (x < w - 34) {
      const step = 13 + roll() * 16, tall = h * (0.18 + 0.3 * roll());
      ctx.bezierCurveTo(x + step * 0.1, y - tall * 1.4, x + step * 1.5, y - tall, x + step * 0.7, y + tall * (roll() < 0.3 ? 0.9 : 0.25));
      x += step;
      y = h * (0.5 + 0.18 * roll());
      ctx.quadraticCurveTo(x - 4, y + 10, x, y);
    }
    ctx.stroke();
    ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.moveTo(20, h * 0.86); ctx.quadraticCurveTo(w * 0.5, h * (0.7 + 0.1 * roll()), w - 16, h * 0.8); ctx.stroke();
    // Paint that ran
    ctx.lineWidth = 2;
    for (let q = 0; q < 3; q++) { const at = 24 + roll() * (w - 60); ctx.beginPath(); ctx.moveTo(at, h * 0.62); ctx.lineTo(at, h * (0.78 + 0.18 * roll())); ctx.stroke(); }
  });
}

/** Awnings and signs are solid, and one mesh holds a whole block of them in no order: only by its depth does a near one hide what is behind it */
export function trimmings(tongue: Tongue) {
  const scale = isHandheld() ? 0.5 : 1;
  const map = drawn(SIZE * scale, SIZE * scale, (ctx) => { ctx.scale(scale, scale); paint(ctx, tongue); }, isHandheld() ? 2 : 8);
  map.wrapS = THREE.RepeatWrapping;
  const mat = new THREE.MeshStandardMaterial({ map, transparent: true, alphaTest: 0.03, roughness: 0.62, side: THREE.DoubleSide, forceSinglePass: true, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
  const [signs, end] = [1 - CELLS.sign[1] / SIZE, 1 - (CELLS.sign[1] + CELLS.sign[3]) / SIZE];
  const [names, below] = [1 - CELLS.name[1] / SIZE, 1 - (CELLS.name[1] + CELLS.name[3] * CELLS.name[5]) / SIZE];
  // Signs and some of the names are lit from behind for as long as shops are open
  return chainOnBeforeCompile(mat, 'trimmings', (shader) => {
    Object.assign(shader.uniforms, { uDusk: CLIMATE.uNight, uAwake: AWAKE });
    shader.fragmentShader = `uniform float uDusk;\nuniform vec2 uAwake;\n${shader.fragmentShader}`.replace('#include <emissivemap_fragment>', /* glsl */ `#include <emissivemap_fragment>
	if ( uDusk > 0.0 ) {
		bool sign = vMapUv.y < ${signs.toFixed(4)} && vMapUv.y > ${end.toFixed(4)} && fract( vMapUv.x ) < ${((CELLS.sign[2] * CELLS.sign[4]) / SIZE).toFixed(4)};
		bool name = vMapUv.y < ${names.toFixed(4)} && vMapUv.y > ${below.toFixed(4)};
		if ( sign || ( name && vColor.b > 0.5 ) ) totalEmissiveRadiance += diffuseColor.rgb * uDusk * min( uAwake.y * 2.4, 1.0 ) * ( sign ? 1.5 : 0.8 );
	}`);
  });
}
