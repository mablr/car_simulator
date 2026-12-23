import { Quaternion, Vector3 } from 'three';
import type { Driver } from '../input';
import { type CameraRig, type View, VIEWS } from '../render/cameras';
import type { World } from '../world/kit';
import { addMap, forget, localMaps, pickFile } from '../world/localMaps';
import { localId, MAPS } from '../world/maps';
import { landing, type Pose } from '../world/landing';
import { Minimap } from './minimap';
import { HINTS, STEERING, type Steering, type Touch } from './touch';
import type { Vehicle } from '../physics/vehicle';
import { clamp, G, RPM } from '../physics/util';

export const NAMES = ['Front left', 'Front right', 'Rear left', 'Rear right'];

const PLOT_FONT = '"JetBrains Mono", "SF Mono", ui-monospace, monospace';
const WIRE_COLORS = ['#00f0ff', '#fcee0a', '#ff2a6d'] as const;

/** Fixed decimals with an explicit sign, and no sign on zero */
function signed(v: number, digits: number) {
  const text = Math.abs(v).toFixed(digits);
  return Number(text) === 0 ? text : (v > 0 ? '+' : '−') + text;
}

function context(canvas: HTMLCanvasElement, w: number, h: number) {
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  return ctx;
}

/** A setting: a switch in the menu, and a key */
export interface Option {
  label: string;
  key?: string;
  get(): boolean;
  set(on: boolean): void;
}

export interface HudSetup {
  car: Vehicle;
  driver: Driver;
  touch: Touch;
  rig: CameraRig;
  world: World;
  /** Id of the map being driven on */
  map: string;
  options: Option[];
  onRepair(): void;
  onRestart(): void;
  onGo(to: Pose): void;
}

const PANES = ['telemetry', 'damage', 'maps', 'menu'] as const;
type Pane = (typeof PANES)[number];
/** Panes to stop and read, rather than to glance at while driving */
const covers = (pane: Pane | null) => pane === 'menu' || pane === 'maps';

const icon = (path: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
const ICONS = {
  map: icon('<path d="m9 4-6 2.5v13L9 17l6 3 6-2.5v-13L15 7z"/><path d="M9 4v13M15 7v13"/>'),
  telemetry: icon('<path d="M2.5 12h4l3-8 4 16 3-8h5"/>'),
  damage: icon('<path d="M4 16v-4l2.4-5.5h11.2L20 12v4zM4 12h16"/><path d="M6.5 16v2.5M17.5 16v2.5"/>'),
  camera: icon('<path d="M3.5 8h3.5l1.5-2.5h7L17 8h3.5v11h-17z"/><circle cx="12" cy="13.5" r="3.4"/>'),
  maps: icon('<path d="M12 21 5.5 12.2a6.5 6.5 0 1 1 13 0z"/><circle cx="12" cy="10" r="2.3"/>'),
  menu: icon('<path d="M3.5 7h17M3.5 12h13M3.5 17h17"/>'),
};

/** Keys by position, named as printed on a US keyboard until the real layout is known */
const key = (...codes: string[]) => codes.map((c) => `<kbd data-code="${c}">${c.replace(/^Key/, '')}</kbd>`).join(' ');

const STORE = 'car-simulator-ui';
const LEVEL_COLORS = ['var(--good)', 'var(--warn)', 'var(--bad)'] as const;
const TRAIL_MAX = 14;

interface WheelCache {
  state: HTMLElement;
  load: HTMLElement;
  loadBar: HTMLElement;
  travel: HTMLElement;
  travelBar: HTMLElement;
  slip: HTMLElement;
  heat: HTMLElement;
  wear: HTMLElement;
  lastState: string;
  lastColor: string;
  lastLoad: string;
  lastLoadBar: number;
  lastTravel: string;
  lastTravelBar: number;
  lastSlip: string;
  lastHeat: string;
  lastHeatColor: string;
  lastWear: string;
}

interface LampNode {
  el: HTMLElement;
  lastClass: string;
  lastText: string;
}

export class Hud {
  private readonly root = document.getElementById('hud')!;
  private readonly car: Vehicle;
  private readonly driver: Driver;
  private readonly touch: Touch;
  private readonly rig: CameraRig;
  private readonly options: Option[];
  private readonly minimap: Minimap;
  private readonly gforce: CanvasRenderingContext2D;
  private readonly gforceBg: HTMLCanvasElement;
  private readonly dyno: CanvasRenderingContext2D;
  private readonly dynoBg: HTMLCanvasElement;
  private readonly damageWire: CanvasRenderingContext2D;
  private readonly damageBg: HTMLCanvasElement;
  private readonly trailX = new Float32Array(TRAIL_MAX);
  private readonly trailY = new Float32Array(TRAIL_MAX);
  private trailHead = 0;
  private trailCount = 0;
  private readonly wheelNodes: WheelCache[];
  private readonly damageNodes: HTMLElement[];
  private readonly damageLastText = ['', '', '', '', ''];
  private readonly damageLastLevel = [-1, -1, -1, -1, -1];
  private readonly elToast: HTMLElement;
  private readonly elRecentre: HTMLElement;
  private readonly elMap: HTMLElement;
  private readonly elMapSize: HTMLElement;
  private readonly elMapToggle: HTMLElement;
  private readonly elGo: HTMLElement;
  private readonly elRevs: HTMLElement;
  private readonly elRevsBar: HTMLElement;
  private readonly elStreet: HTMLElement;
  private readonly elSpeed: HTMLElement;
  private readonly elGear: HTMLElement;
  private readonly elMode: HTMLElement;
  private readonly elImpact: HTMLElement;
  private readonly elRepair: HTMLButtonElement;
  private readonly elMenuRepair: HTMLButtonElement;
  private readonly elDamageTab: HTMLElement;
  private readonly elSteeringHint: HTMLElement;
  private readonly elGx: HTMLElement;
  private readonly elGy: HTMLElement;
  private readonly elRoll: HTMLElement;
  private readonly elPitch: HTMLElement;
  private readonly elDrift: HTMLElement;
  private readonly lamps: { tc: LampNode; esc: LampNode; abs: LampNode; hb: LampNode };
  private readonly paneEls: Record<Pane, HTMLElement>;
  private readonly paneTabs: Record<Pane, HTMLElement>;
  private readonly menuSteerBtns: HTMLElement[];
  private readonly menuOptBtns: HTMLElement[];
  private readonly menuViewBtns: HTMLElement[];
  private readonly localVel = new Vector3();
  private readonly invQuat = new Quaternion();
  private readonly maxRpm: number;

  private lastRevs = -1;
  private lastRed = false;
  private lastStreet = '';
  private lastStreetX = NaN;
  private lastStreetZ = NaN;
  private lastSpeed = '';
  private lastGear = '';
  private lastManual: boolean | null = null;
  private lastRecentreHidden: boolean | null = null;
  private lastSteeringHint = '';
  private lastGx = '';
  private lastGy = '';
  private lastRoll = '';
  private lastPitch = '';
  private lastDrift = '';
  private lastImpact = '';
  private lastIntact: boolean | null = null;
  private lastWorstDamage = -1;
  private lastBodyVersion = -1;
  private cachedCrush = 0;
  private lastWireSig = -1;

  private pane: Pane | null = null;
  private mapShown = true;
  private adding = false;
  /** Where the car would go: the point picked on the large map, moved to where it fits */
  private target: Pose | null = null;
  private driven = false;
  private toastTimer = 0;
  private slowTimer = 0;
  private readonly power: number[][];
  private readonly world: World;
  private readonly map: string;

  constructor(setup: HudSetup) {
    const { car, driver, touch, rig, world, map, options } = setup;
    this.car = car;
    this.driver = driver;
    this.touch = touch;
    this.rig = rig;
    this.options = options;
    this.world = world;
    this.map = map;
    const { redlineRpm, limiterRpm } = car.drivetrain.engine.spec;
    this.maxRpm = Math.max(7500, Math.ceil(limiterRpm / 500) * 500 + 500);
    const tab = (id: Pane, label: string) => `<button type="button" data-pane="${id}" aria-expanded="false" aria-controls="${id}">${ICONS[id]}<span>${label}</span></button>`;

    this.root.innerHTML = `
      <div id="toast" class="glass" role="status"></div>
      <button type="button" id="recentre" class="glass" hidden>Back behind the car</button>

      <figure id="map" class="glass">
        <canvas id="map-canvas" aria-label="Map"></canvas>
        <button type="button" id="map-size" aria-label="Enlarge the map"></button>
        <button type="button" id="go" class="solid" hidden>Go here</button>
      </figure>

      <div class="pane glass" id="telemetry" hidden>
        <section><h2>Tyres and suspension</h2><div class="wheels">
          ${NAMES.map((n) => `<div class="wheel"><b>${n}</b><span class="state"></span>
            <div class="track"><i></i></div>
            <div class="row"><span>Load</span><span></span></div>
            <div class="track travel"><i></i></div>
            <div class="row"><span>Travel</span><span></span></div>
            <div class="row"><span>Slip</span><span></span></div>
            <div class="row"><span>Tread, core</span><span></span></div>
            <div class="row"><span>Worn</span><span></span></div></div>`).join('')}
        </div></section>
        <section class="pair"><dl>
          <dt>Forward</dt><dd id="gx"></dd><dt>Lateral</dt><dd id="gy"></dd>
          <dt>Body roll</dt><dd id="roll"></dd><dt>Pitch</dt><dd id="pitch"></dd>
          <dt>Drift angle</dt><dd id="drift"></dd></dl>
          <canvas id="gforce" class="plot" style="height:90px" aria-label="G-force"></canvas></section>
        <section><canvas id="dyno" class="plot" style="height:158px" aria-label="Engine torque and power curves with the current operating point"></canvas></section>
      </div>

      <div class="pane glass" id="damage" hidden>
        <h2>Damage</h2>
        <canvas id="damage-wire" class="plot" style="height:122px" aria-hidden="true"></canvas>
        <ul>${['Bodywork', 'Engine', 'Cooling', 'Suspension', 'Tyres'].map((n) => `<li><span>${n}</span><span class="state"></span></li>`).join('')}</ul>
        <p id="impact"></p>
        <button id="repair" type="button" class="solid">Repair car</button>
      </div>

      <div class="pane glass" id="maps" hidden>
        <h2>Maps</h2>
        <nav id="map-list" aria-label="Maps"></nav>
        <button type="button" id="maps-add" class="solid">Add a map</button>
        <p>A <b>.carmap</b> file from your device. It stays in this browser.</p>
        <div id="maps-problem" role="alert" hidden><p></p><button type="button" id="problem-copy" class="soft">Copy for your AI agent</button></div>
        <details id="maps-ai">
          <summary>Create a map with AI</summary>
          <p>Name a place. Paste the instructions into an AI agent that can browse and run code, then add the file it makes.</p>
          <label>Place <input id="ai-place" type="text" maxlength="120" placeholder="Town, area or address" autocomplete="off" /></label>
          <button type="button" id="ai-copy" class="solid">Copy instructions</button>
          <a href="./make-a-map.md" target="_blank" rel="noopener">Read them first</a>
        </details>
      </div>

      <div class="pane glass" id="menu" hidden>
        <section>
          <div class="for-touch">
            <h2>Steering</h2>
            <div class="choice">${Object.entries(STEERING).map(([s, label]) => `<button type="button" data-steering="${s}">${label}</button>`).join('')}</div>
            <p id="steering-hint"></p>
          </div>
          <h2>Camera ${key('KeyC')}</h2>
          <div class="choice" id="views">${Object.entries(VIEWS).map(([v, label]) => `<button type="button" data-view="${v}">${label}</button>`).join('')}</div>
          <h2>Options</h2>
          ${options.map((o, i) => `<button type="button" role="switch" class="option" data-option="${i}"><span>${o.label}</span>${o.key ? key(o.key) : ''}<i></i></button>`).join('')}
        </section>
        <section>
          <h2>Driving</h2>
          <dl class="keys for-touch">
            <dt>Reverse</dt><dd>Hold brake when stopped</dd>
            <dt>Look around</dt><dd>Drag the view</dd>
            <dt>Zoom</dt><dd>Pinch the view</dd>
            <dt>Go somewhere</dt><dd>Open the map, tap a place</dd>
          </dl>
          <dl class="keys for-keys">
            <dt>Accelerate, brake</dt><dd><kbd>↑</kbd> <kbd>↓</kbd></dd>
            <dt>Steer</dt><dd><kbd>←</kbd> <kbd>→</kbd></dd>
            <dt>Handbrake</dt><dd><kbd>Space</kbd></dd>
            <dt>Shift down, up</dt><dd>${key('KeyQ', 'KeyE')}</dd>
            <dt>Reverse</dt><dd>Hold brake when stopped</dd>
          </dl>
          <h2 class="for-keys">View</h2>
          <dl class="keys for-keys">
            <dt>Look around, zoom</dt><dd>Drag, scroll</dd>
            <dt>Large map, click to go there</dt><dd>${key('KeyV')}</dd>
            <dt>Telemetry</dt><dd>${key('KeyG')}</dd>
            <dt>Maps</dt><dd>${key('KeyL')}</dd>
            <dt>Menu</dt><dd>${key('KeyH')} or <kbd>Esc</kbd></dd>
          </dl>
          <div class="actions">
            <button type="button" id="restart" class="solid">Back to start ${key('KeyR')}</button>
            <button type="button" id="menu-repair" class="solid">Repair car ${key('KeyP')}</button>
          </div>
        </section>
      </div>

      <footer>
        <div id="bar" class="glass">
          <div id="revs" style="--red:${((redlineRpm / this.maxRpm) * 100).toFixed(2)}%" aria-hidden="true"><i></i></div>
          <div class="gear"><b id="gear"></b><small id="mode"></small></div>
          <div class="speed"><b id="speed">0</b><small>km/h</small></div>
          <div id="where"><b id="street"></b><div class="lamps"><span id="l-tc">Traction</span><span id="l-esc">Stability</span><span id="l-abs">ABS</span><span id="l-hb">Handbrake</span></div></div>
          <div class="tabs">
            <button type="button" id="map-toggle" aria-pressed="true">${ICONS.map}<span>Minimap</span></button>
            ${tab('telemetry', 'Telemetry')}
            ${tab('damage', 'Damage')}
            <button type="button" id="camera">${ICONS.camera}<span>Camera</span></button>
            ${tab('maps', 'Maps')}
            ${tab('menu', 'Menu')}
          </div>
        </div>
        <a id="credit" target="_blank" rel="noopener" hidden></a>
      </footer>`;

    if (world.credit) {
      const credit = this.el<HTMLAnchorElement>('credit');
      credit.textContent = world.credit;
      if (world.credit.includes('OpenStreetMap')) credit.href = 'https://www.openstreetmap.org/copyright';
      credit.hidden = false;
    }
    this.elToast = this.el<HTMLElement>('toast');
    this.elRecentre = this.el<HTMLElement>('recentre');
    this.elMap = this.el<HTMLElement>('map');
    this.elMapSize = this.el<HTMLElement>('map-size');
    this.elMapToggle = this.el<HTMLElement>('map-toggle');
    this.elGo = this.el<HTMLElement>('go');
    this.elRevs = this.el<HTMLElement>('revs');
    this.elRevsBar = this.elRevs.querySelector<HTMLElement>('i')!;
    this.elStreet = this.el<HTMLElement>('street');
    this.elSpeed = this.el<HTMLElement>('speed');
    this.elGear = this.el<HTMLElement>('gear');
    this.elMode = this.el<HTMLElement>('mode');
    this.elImpact = this.el<HTMLElement>('impact');
    this.elRepair = this.el<HTMLButtonElement>('repair');
    this.elMenuRepair = this.el<HTMLButtonElement>('menu-repair');
    this.elDamageTab = this.root.querySelector<HTMLElement>('[data-pane="damage"]')!;
    this.elSteeringHint = this.el<HTMLElement>('steering-hint');
    this.elGx = this.el<HTMLElement>('gx');
    this.elGy = this.el<HTMLElement>('gy');
    this.elRoll = this.el<HTMLElement>('roll');
    this.elPitch = this.el<HTMLElement>('pitch');
    this.elDrift = this.el<HTMLElement>('drift');
    const makeLamp = (id: string): LampNode => ({ el: this.el<HTMLElement>(id), lastClass: '\0', lastText: '' });
    this.lamps = { tc: makeLamp('l-tc'), esc: makeLamp('l-esc'), abs: makeLamp('l-abs'), hb: makeLamp('l-hb') };
    this.paneEls = {
      telemetry: this.el<HTMLElement>('telemetry'),
      damage: this.el<HTMLElement>('damage'),
      maps: this.el<HTMLElement>('maps'),
      menu: this.el<HTMLElement>('menu'),
    };
    this.paneTabs = {
      telemetry: this.root.querySelector<HTMLElement>('[data-pane="telemetry"]')!,
      damage: this.elDamageTab,
      maps: this.root.querySelector<HTMLElement>('[data-pane="maps"]')!,
      menu: this.root.querySelector<HTMLElement>('[data-pane="menu"]')!,
    };
    this.menuSteerBtns = [...this.root.querySelectorAll<HTMLElement>('[data-steering]')];
    this.menuOptBtns = [...this.root.querySelectorAll<HTMLElement>('[data-option]')];
    this.menuViewBtns = [...this.root.querySelectorAll<HTMLElement>('[data-view]')];

    this.minimap = new Minimap(this.el('map-canvas'), world.chart, car);
    this.gforce = context(this.el('gforce'), 90, 90);
    this.dyno = context(this.el('dyno'), 314, 158);
    this.damageWire = context(this.el('damage-wire'), 226, 122);
    this.gforceBg = document.createElement('canvas');
    this.dynoBg = document.createElement('canvas');
    this.damageBg = document.createElement('canvas');
    this.wheelNodes = [...this.root.querySelectorAll('.wheel')].map((n) => {
      const bars = n.querySelectorAll<HTMLElement>('.track i');
      const values = n.querySelectorAll<HTMLElement>('.row span:last-child');
      return {
        state: n.querySelector<HTMLElement>('.state')!, loadBar: bars[0], travelBar: bars[1],
        load: values[0], travel: values[1], slip: values[2], heat: values[3], wear: values[4],
        lastState: '', lastColor: '', lastLoad: '', lastLoadBar: -1, lastTravel: '', lastTravelBar: -2,
        lastSlip: '', lastHeat: '', lastHeatColor: '\0', lastWear: '',
      };
    });
    this.damageNodes = [...this.root.querySelectorAll<HTMLElement>('#damage .state')];

    const click = (id: string, action: () => void) => this.el<HTMLElement>(id).addEventListener('click', action);
    click('repair', setup.onRepair);
    click('menu-repair', setup.onRepair);
    click('restart', setup.onRestart);
    click('recentre', () => rig.recentre());
    click('camera', () => this.nextCamera());
    click('maps-add', async () => this.load(await pickFile()));
    click('problem-copy', () => this.copy(`The game could not load the map you made. Please fix the file and give it to me again.\n\n${this.el('maps-problem').querySelector('p')!.textContent}`));
    click('ai-copy', async () => {
      // Handed over as a promise: Safari only allows copying at the moment of the click
      this.copy(fetch('./make-a-map.md').then(async (r) => {
        if (!r.ok) throw new Error();
        const place = this.el<HTMLInputElement>('ai-place').value.trim();
        return (await r.text()).replace('PLACE: ask me which place I want', () => `PLACE: ${place || 'ask me which place I want'}`);
      }));
    });
    // A map dropped anywhere on the window
    addEventListener('dragover', (e) => e.preventDefault());
    addEventListener('drop', (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files[0];
      if (!file) return;
      if (this.pane !== 'maps') this.toggle('maps');
      void this.load(file);
    });
    click('map-toggle', () => this.toggleMap());
    click('map-size', () => this.enlargeMap());
    click('go', () => {
      const to = this.target;
      this.enlargeMap();
      if (to) setup.onGo(to);
    });
    this.el('map-canvas').addEventListener('click', (e) => this.pick(e.offsetX, e.offsetY));
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-pane]')) b.addEventListener('click', () => this.toggle(b.dataset.pane as Pane));
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-view]')) b.addEventListener('click', () => rig.show(b.dataset.view as View));
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-option]')) {
      const o = options[Number(b.dataset.option)];
      b.addEventListener('click', () => o.set(!o.get()));
    }
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-steering]')) b.addEventListener('click', () => touch.choose(b.dataset.steering as Steering));
    touch.onProblem = (text) => this.toast(text, 4);
    touch.onChange = () => this.driven || this.hint();
    // Browsers make a click only of the first finger down, but one is usually on the gas
    let tapped = 0;
    this.root.addEventListener('pointerup', (e) => {
      const button = (e.target as Element).closest('button');
      if (e.pointerType !== 'touch' || e.isPrimary || !button) return;
      button.click();
      tapped = e.timeStamp;
    });
    this.root.addEventListener('click', (e) => {
      if (e.isTrusted && tapped && e.timeStamp - tapped < 400) e.stopImmediatePropagation();
    }, { capture: true });
    // After a mouse click, Space must be the handbrake again, not press the button once more
    this.root.addEventListener('click', (e) => {
      if (e.detail) (document.activeElement as HTMLElement | null)?.blur();
    });
    addEventListener('resize', () => this.sizeMap());
    this.nameKeys();

    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}');
      this.mapShown = saved.map ?? true;
      if (saved.pane === 'telemetry' || saved.pane === 'damage') this.pane = saved.pane;
    } catch { /* nothing saved, or not allowed to */ }
    this.show();

    const e = car.drivetrain.engine;
    this.power = [];
    for (let r = 800; r <= e.spec.limiterRpm; r += 50) {
      const t = e.fullThrottleTorque(r);
      this.power.push([r, t, (t * r) / RPM / 1000]);
    }
    this.renderStaticPlots();
    this.hint();
  }

  /** Pre-render static Kiroshi Optics axes, radar rings, dyno curves & chassis grid once into offscreen canvases. */
  private renderStaticPlots() {
    // --- G-Force Kiroshi Radar backdrop
    const gCtx = context(this.gforceBg, 90, 90);
    const s = 32;
    gCtx.fillStyle = 'rgba(4, 8, 16, 0.78)';
    gCtx.fillRect(0, 0, 90, 90);
    gCtx.strokeStyle = 'rgba(0, 240, 255, 0.24)';
    gCtx.lineWidth = 1;
    gCtx.strokeRect(0.5, 0.5, 89, 89);

    // Crosshairs & 45° tactical ticks
    gCtx.strokeStyle = 'rgba(0, 240, 255, 0.16)';
    gCtx.beginPath();
    gCtx.moveTo(45, 5);
    gCtx.lineTo(45, 85);
    gCtx.moveTo(5, 45);
    gCtx.lineTo(85, 45);
    gCtx.stroke();

    // 0.5g dashed ring
    gCtx.save();
    gCtx.setLineDash([3, 3]);
    gCtx.strokeStyle = 'rgba(0, 240, 255, 0.30)';
    gCtx.beginPath();
    gCtx.arc(45, 45, 0.5 * s, 0, Math.PI * 2);
    gCtx.stroke();
    gCtx.restore();

    // 1.0g crisp cyan ring + 1.25g crimson limit ring
    gCtx.strokeStyle = 'rgba(0, 240, 255, 0.62)';
    gCtx.beginPath();
    gCtx.arc(45, 45, s, 0, Math.PI * 2);
    gCtx.stroke();
    gCtx.strokeStyle = 'rgba(255, 42, 109, 0.30)';
    gCtx.beginPath();
    gCtx.arc(45, 45, 1.25 * s, 0, Math.PI * 2);
    gCtx.stroke();

    gCtx.fillStyle = '#00f0ff';
    gCtx.font = `600 8.5px ${PLOT_FONT}`;
    gCtx.textAlign = 'right';
    gCtx.fillText('1.0G', 86, 11);

    // --- Engine Dyno Kiroshi Telemetry backdrop
    const dCtx = context(this.dynoBg, 314, 158);
    dCtx.font = `600 9.5px ${PLOT_FONT}`;
    dCtx.textBaseline = 'alphabetic';
    const x = (rpm: number) => 4 + (clamp(rpm, 0, 8200) / 8200) * 306;
    const redX = x(this.car.drivetrain.engine.spec.redlineRpm);
    const specs: [string, number, string, string][] = [
      ['Nm', 400, '#00f0ff', 'rgba(0, 240, 255, 0.13)'],
      ['kW', 280, '#fcee0a', 'rgba(252, 238, 10, 0.11)'],
    ];
    for (let k = 0; k < 2; k++) {
      const [unit, max, stroke, fill] = specs[k];
      const top = k * 74 + 16;
      const h = 46;
      const y = (v: number) => top + h - (v / max) * h;

      // Recessed dark frame + redline crimson danger band
      dCtx.fillStyle = 'rgba(4, 8, 16, 0.72)';
      dCtx.fillRect(4, top, 306, h);
      dCtx.fillStyle = 'rgba(255, 42, 109, 0.14)';
      dCtx.fillRect(redX, top, 310 - redX, h);

      // Vertical RPM gridlines
      dCtx.strokeStyle = 'rgba(0, 240, 255, 0.11)';
      dCtx.lineWidth = 1;
      dCtx.beginPath();
      for (const r of [2000, 4000, 6000]) {
        const gx = Math.round(x(r)) + 0.5;
        dCtx.moveTo(gx, top);
        dCtx.lineTo(gx, top + h);
      }
      dCtx.stroke();

      // Redline threshold tick
      dCtx.strokeStyle = 'rgba(255, 42, 109, 0.55)';
      dCtx.beginPath();
      dCtx.moveTo(redX, top);
      dCtx.lineTo(redX, top + h);
      dCtx.stroke();

      let peak = this.power[0];
      for (let i = 1; i < this.power.length; i++) if (this.power[i][k + 1] > peak[k + 1]) peak = this.power[i];
      dCtx.fillStyle = '#8aa2be';
      dCtx.textAlign = 'right';
      dCtx.fillText(`PK ${peak[k + 1].toFixed(0)} ${unit} @ ${peak[0]}`, 310, top - 4);

      // Area fill under curve
      dCtx.fillStyle = fill;
      dCtx.beginPath();
      for (let i = 0; i < this.power.length; i++) {
        const p = this.power[i];
        if (i) dCtx.lineTo(x(p[0]), y(p[k + 1]));
        else dCtx.moveTo(x(p[0]), y(p[k + 1]));
      }
      const lastP = this.power[this.power.length - 1];
      dCtx.lineTo(x(lastP[0]), top + h);
      dCtx.lineTo(x(this.power[0][0]), top + h);
      dCtx.closePath();
      dCtx.fill();

      // Neon curve line
      dCtx.strokeStyle = stroke;
      dCtx.lineWidth = 2;
      dCtx.beginPath();
      for (let i = 0; i < this.power.length; i++) {
        const p = this.power[i];
        if (i) dCtx.lineTo(x(p[0]), y(p[k + 1]));
        else dCtx.moveTo(x(p[0]), y(p[k + 1]));
      }
      dCtx.stroke();

      // Crisp cyan baseline
      dCtx.strokeStyle = 'rgba(0, 240, 255, 0.34)';
      dCtx.lineWidth = 1;
      dCtx.beginPath();
      dCtx.moveTo(4, top + h + 0.5);
      dCtx.lineTo(310, top + h + 0.5);
      dCtx.stroke();
    }
    dCtx.fillStyle = '#8aa2be';
    for (const r of [2000, 4000, 6000, 8000]) {
      dCtx.textAlign = r === 8000 ? 'right' : 'center';
      dCtx.fillText(r === 8000 ? '8000 RPM' : String(r), r === 8000 ? 310 : x(r), 152);
    }

    // --- Damage Wireframe Kiroshi Diagnostics backdrop
    const wCtx = context(this.damageBg, 226, 122);
    wCtx.fillStyle = 'rgba(4, 8, 16, 0.78)';
    wCtx.fillRect(0, 0, 226, 122);
    wCtx.strokeStyle = 'rgba(0, 240, 255, 0.08)';
    wCtx.lineWidth = 1;
    wCtx.beginPath();
    for (let gx = 18; gx < 226; gx += 20) {
      wCtx.moveTo(gx + 0.5, 0);
      wCtx.lineTo(gx + 0.5, 122);
    }
    for (let gy = 20; gy < 122; gy += 20) {
      wCtx.moveTo(0, gy + 0.5);
      wCtx.lineTo(226, gy + 0.5);
    }
    wCtx.stroke();

    // Subtle centerline & corner registration brackets
    wCtx.strokeStyle = 'rgba(0, 240, 255, 0.22)';
    wCtx.strokeRect(0.5, 0.5, 225, 121);
    wCtx.strokeStyle = '#ff2a6d';
    wCtx.lineWidth = 1.5;
    wCtx.beginPath();
    wCtx.moveTo(1, 10); wCtx.lineTo(1, 1); wCtx.lineTo(10, 1);
    wCtx.moveTo(216, 121); wCtx.lineTo(225, 121); wCtx.lineTo(225, 112);
    wCtx.stroke();

    wCtx.fillStyle = 'rgba(0, 240, 255, 0.58)';
    wCtx.font = `600 8.5px ${PLOT_FONT}`;
    wCtx.textAlign = 'left';
    wCtx.fillText('SYS // CHASSIS SCAN', 7, 12);
    wCtx.textAlign = 'right';
    wCtx.fillStyle = 'rgba(252, 238, 10, 0.62)';
    wCtx.fillText('A110-2077', 219, 12);
  }

  /** Draw the top-down Kiroshi car wireframe only when diagnostic levels change. */
  private drawDamageWire(
    l0: 0 | 1 | 2,
    l1: 0 | 1 | 2,
    l2: 0 | 1 | 2,
    l3: 0 | 1 | 2,
    wheelStates: [number, number, number, number],
  ) {
    const sig = l0 | (l1 << 2) | (l2 << 4) | (l3 << 6) |
      (wheelStates[0] << 8) | (wheelStates[1] << 10) | (wheelStates[2] << 12) | (wheelStates[3] << 14);
    if (sig === this.lastWireSig) return;
    this.lastWireSig = sig;

    const ctx = this.damageWire;
    ctx.clearRect(0, 0, 226, 122);
    ctx.drawImage(this.damageBg, 0, 0, 226, 122);

    const cy = 65;
    const bodyCol = WIRE_COLORS[l0];
    const engCol = WIRE_COLORS[l1];
    const radCol = WIRE_COLORS[l2];
    const suspCol = WIRE_COLORS[l3];

    // Suspension wishbone linkages (front x=156, rear x=62)
    ctx.strokeStyle = suspCol;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    // Front axle links
    ctx.moveTo(156, cy - 26); ctx.lineTo(148, cy - 11);
    ctx.moveTo(156, cy + 26); ctx.lineTo(148, cy + 11);
    ctx.moveTo(156, cy - 26); ctx.lineTo(164, cy - 11);
    ctx.moveTo(156, cy + 26); ctx.lineTo(164, cy + 11);
    // Rear axle links
    ctx.moveTo(62, cy - 26); ctx.lineTo(54, cy - 11);
    ctx.moveTo(62, cy + 26); ctx.lineTo(54, cy + 11);
    ctx.moveTo(62, cy - 26); ctx.lineTo(70, cy - 11);
    ctx.moveTo(62, cy + 26); ctx.lineTo(70, cy + 11);
    ctx.stroke();

    // Sleek A110-2077 top-down coupe silhouette (nose right at x=186, tail left at x=32)
    ctx.beginPath();
    ctx.moveTo(186, cy);
    ctx.quadraticCurveTo(185, cy - 17, 168, cy - 22);
    ctx.lineTo(132, cy - 24);
    ctx.lineTo(84, cy - 24);
    ctx.lineTo(44, cy - 22);
    ctx.quadraticCurveTo(32, cy - 19, 32, cy);
    ctx.quadraticCurveTo(32, cy + 19, 44, cy + 22);
    ctx.lineTo(84, cy + 24);
    ctx.lineTo(132, cy + 24);
    ctx.lineTo(168, cy + 22);
    ctx.quadraticCurveTo(185, cy + 17, 186, cy);
    ctx.closePath();
    ctx.fillStyle = l0 === 2 ? 'rgba(255, 42, 109, 0.14)' : l0 === 1 ? 'rgba(252, 238, 10, 0.10)' : 'rgba(0, 240, 255, 0.08)';
    ctx.fill();
    ctx.strokeStyle = bodyCol;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Cabin / cockpit glass outline
    ctx.beginPath();
    ctx.moveTo(138, cy - 14);
    ctx.lineTo(94, cy - 15);
    ctx.lineTo(74, cy - 11);
    ctx.lineTo(74, cy + 11);
    ctx.lineTo(94, cy + 15);
    ctx.lineTo(138, cy + 14);
    ctx.quadraticCurveTo(146, cy, 138, cy - 14);
    ctx.closePath();
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.48)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // Front cooling radiator (nose)
    ctx.fillStyle = radCol;
    ctx.fillRect(172, cy - 10, 5, 20);

    // Mid-rear engine core
    ctx.fillStyle = l1 === 2 ? 'rgba(255, 42, 109, 0.35)' : l1 === 1 ? 'rgba(252, 238, 10, 0.28)' : 'rgba(0, 240, 255, 0.24)';
    ctx.strokeStyle = engCol;
    ctx.lineWidth = 1.5;
    ctx.fillRect(52, cy - 9, 24, 18);
    ctx.strokeRect(52, cy - 9, 24, 18);

    // Four wheels: [0: FL, 1: FR, 2: RL, 3: RR] -> nose right, so Left is UP (cy-31), Right is DOWN (cy+21)
    const wheelPos: [number, number][] = [
      [146, cy - 32], // FL
      [146, cy + 22], // FR
      [52, cy - 32],  // RL
      [52, cy + 22],  // RR
    ];
    for (let i = 0; i < 4; i++) {
      const [wx, wy] = wheelPos[i];
      const st = wheelStates[i]; // 0 ok, 1 worn, 2 burst, 3 lost
      if (st === 3) {
        ctx.save();
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = '#ff2a6d';
        ctx.lineWidth = 1.3;
        ctx.strokeRect(wx, wy, 20, 10);
        ctx.restore();
        ctx.strokeStyle = '#ff2a6d';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(wx + 3, wy + 2); ctx.lineTo(wx + 17, wy + 8);
        ctx.moveTo(wx + 17, wy + 2); ctx.lineTo(wx + 3, wy + 8);
        ctx.stroke();
      } else {
        const col = WIRE_COLORS[st as 0 | 1 | 2];
        ctx.fillStyle = st === 2 ? 'rgba(255, 42, 109, 0.42)' : st === 1 ? 'rgba(252, 238, 10, 0.32)' : 'rgba(0, 240, 255, 0.25)';
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.6;
        ctx.fillRect(wx, wy, 20, 10);
        ctx.strokeRect(wx, wy, 20, 10);
      }
    }

    // Compact callouts
    ctx.font = `600 8px ${PLOT_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = engCol;
    ctx.fillText('ENG', 64, cy + 3);
    ctx.fillStyle = radCol;
    ctx.fillText('RAD', 196, cy + 3);
  }

  /** Show the letters of the player's own keyboard, e.g. A instead of Q on a French one */
  private async nameKeys() {
    try {
      const layout = await (navigator as { keyboard?: { getLayoutMap(): Promise<Map<string, string>> } }).keyboard?.getLayoutMap();
      if (!layout) return;
      for (const k of this.root.querySelectorAll<HTMLElement>('kbd[data-code]')) k.textContent = layout.get(k.dataset.code!)?.toUpperCase() ?? k.textContent;
    } catch { /* not available everywhere */ }
    if (!this.driven) this.hint();
  }

  private hint() {
    const name = (code: string) => this.root.querySelector(`kbd[data-code="${code}"]`)?.textContent ?? '';
    const n = this.el<HTMLElement>('toast');
    n.textContent = this.touch.shown ? this.touch.hint : `Drive with the arrow keys. Drag to look around. ${name('KeyH')} for the menu.`;
    n.classList.add('show');
    this.toastTimer = Infinity;
  }

  private el<T extends HTMLElement = HTMLCanvasElement>(id: string) {
    return document.getElementById(id) as unknown as T;
  }

  /** The game's maps, then the player's own. Names come from files, so they are only ever set as text. */
  private async listMaps() {
    const own = await localMaps().catch(() => []); // private windows may refuse
    const rows = [...MAPS.map((m) => ({ id: m.id, name: m.name, key: 0 })), ...own.map((m) => ({ id: localId(m.key), name: m.name, key: m.key }))];
    this.el<HTMLElement>('map-list').replaceChildren(...rows.map(({ id, name, key }) => {
      const row = document.createElement('div');
      const link = Object.assign(document.createElement('a'), { href: `?map=${id}`, textContent: name });
      if (id === this.map) link.setAttribute('aria-current', 'page');
      row.append(link);
      if (key) {
        const remove = Object.assign(document.createElement('button'), { type: 'button', textContent: '×', title: 'Remove from this browser' });
        remove.setAttribute('aria-label', `Remove ${name} from this browser`);
        remove.addEventListener('click', async () => {
          await forget(key);
          await this.listMaps();
        });
        row.append(remove);
      }
      return row;
    }));
  }

  /** Add a map and drive off on it */
  private async load(file: File | null) {
    if (!file || this.adding) return;
    const problem = this.el<HTMLElement>('maps-problem');
    const add = this.el<HTMLButtonElement>('maps-add');
    problem.hidden = this.adding = add.disabled = true;
    add.textContent = 'Building the map…';
    try {
      location.search = `?map=${localId(await addMap(file))}`;
    } catch (e) {
      problem.querySelector('p')!.textContent = e instanceof Error ? e.message : String(e);
      problem.hidden = this.adding = add.disabled = false;
      add.textContent = 'Add a map';
    }
  }

  private async copy(text: string | Promise<string>) {
    try {
      const blob = Promise.resolve(text).then((t) => new Blob([t], { type: 'text/plain' }));
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      this.toast('Copied. Paste it into your AI agent', 3);
    } catch {
      this.toast('Could not copy. Open the instructions and copy them by hand', 4);
    }
  }

  /** One pane at a time keeps the road in view */
  toggle(pane: Pane) {
    this.pane = this.pane === pane ? null : pane;
    if (this.pane === 'maps') void this.listMaps();
    if (this.pane) this.minimap.large = false;
    this.show();
  }

  /** Esc: close whatever is open, or open the menu */
  escape() {
    if (this.minimap.large) this.enlargeMap();
    else this.toggle(this.pane ?? 'menu');
  }

  toggleMap() {
    if (this.minimap.large) this.enlargeMap();
    else {
      this.mapShown = !this.mapShown;
      this.show();
    }
  }

  enlargeMap() {
    this.minimap.large = !this.minimap.large;
    if (this.minimap.large) this.pane = null;
    this.show();
  }

  nextCamera() {
    this.rig.next();
    this.toast(`Camera: ${VIEWS[this.rig.view].toLowerCase()}`);
  }

  /** Mark a point on the large map, and offer to go there */
  private pick(px: number, py: number) {
    if (!this.minimap.large) return;
    const { x, z } = this.minimap.worldAt(px, py);
    this.target = this.minimap.pin = landing(this.world, x, z);
    this.minimap.invalidate();
    if (!this.target) this.toast('No room for the car there');
    this.placeGo();
  }

  /** Beside the marker, inside the map */
  private placeGo() {
    const n = this.elGo;
    n.hidden = !this.target;
    if (!this.target) return;
    const { x, y, w, h } = this.minimap.screenAt(this.target.x, this.target.z);
    const [bw, bh] = [n.offsetWidth, n.offsetHeight];
    n.style.left = `${clamp(x - bw / 2, 8, w - bw - 8)}px`;
    n.style.top = `${y + 16 + bh + 8 < h ? y + 16 : y - 16 - bh}px`;
  }

  private show() {
    const { large } = this.minimap;
    if (!large) this.target = this.minimap.pin = null;
    // Nothing to press by accident behind the menu
    document.body.classList.toggle('covered', covers(this.pane) || large);
    if (covers(this.pane) || large) this.touch.release();
    for (const id of PANES) {
      this.paneEls[id].hidden = this.pane !== id;
      this.paneTabs[id].setAttribute('aria-expanded', String(this.pane === id));
    }
    this.elMap.hidden = !this.mapShown && !large;
    this.elMapToggle.setAttribute('aria-pressed', String(this.mapShown || large));
    this.sizeMap();
    if (this.pane === 'damage' || this.pane === 'menu') this.slowTimer = 0;
    try {
      localStorage.setItem(STORE, JSON.stringify({ map: this.mapShown, pane: this.pane }));
    } catch { /* private window */ }
  }

  private sizeMap() {
    const n = this.elMap;
    const { large } = this.minimap;
    n.classList.toggle('large', large);
    const [w, h] = large ? this.minimap.fit(innerWidth - 48, innerHeight - (this.touch.shown ? 110 : 236)) : [0, 0];
    n.style.width = large ? `${w}px` : '';
    n.style.height = large ? `${h}px` : '';
    this.elMapSize.setAttribute('aria-label', large ? 'Close the map' : 'Enlarge the map');
    this.minimap.resize();
    this.placeGo();
  }

  toast(text: string, seconds = 1.4) {
    this.elToast.textContent = text;
    this.elToast.classList.add('show');
    this.toastTimer = seconds;
  }

  private updateLamp(node: LampNode, text: string, enabled: boolean, active: boolean) {
    const cls = active ? 'active' : enabled ? '' : 'off';
    if (cls !== node.lastClass) {
      node.lastClass = cls;
      node.el.className = cls;
    }
    const label = enabled ? text : `${text} off`;
    if (label !== node.lastText) {
      node.lastText = label;
      node.el.textContent = label;
    }
  }

  update(dt: number) {
    const { car, driver } = this;
    const c = driver.controls;
    if (!this.driven && car.speed > 3) {
      this.driven = true;
      if (this.toastTimer === Infinity) this.toastTimer = 0.5;
    }
    if (this.toastTimer > 0 && (this.toastTimer -= dt) <= 0) this.elToast.classList.remove('show');

    const { engine } = car.drivetrain;
    const revsVal = Math.round(clamp(engine.rpm / this.maxRpm, 0, 1) * 1000) / 1000;
    if (revsVal !== this.lastRevs) {
      this.lastRevs = revsVal;
      // Right-anchored cover scales inversely so fixed cyan->yellow->crimson segments never compress
      this.elRevsBar.style.transform = `scaleX(${(1 - revsVal).toFixed(3)})`;
    }
    const isRed = engine.rpm > engine.spec.redlineRpm;
    if (isRed !== this.lastRed) {
      this.lastRed = isRed;
      this.elRevs.classList.toggle('red', isRed);
    }
    if (this.mapShown || this.minimap.large) this.minimap.draw(dt);

    // Digits at 15 Hz are readable; at 60 Hz they are noise.
    this.slowTimer -= dt;
    if (this.slowTimer > 0) return;
    this.slowTimer = 1 / 15;

    const px = car.position.x;
    const pz = car.position.z;
    const sdx = px - this.lastStreetX;
    const sdz = pz - this.lastStreetZ;
    if (!(sdx * sdx + sdz * sdz < 2.25)) {
      this.lastStreetX = px;
      this.lastStreetZ = pz;
      const street = this.world.streetAt?.(px, pz) || this.world.name;
      if (street !== this.lastStreet) {
        this.lastStreet = street;
        this.elStreet.textContent = street;
      }
    }

    const speedStr = String(Math.round(Math.abs(car.forwardSpeed) * 3.6));
    if (speedStr !== this.lastSpeed) {
      this.lastSpeed = speedStr;
      this.elSpeed.textContent = speedStr;
    }
    const gear = car.drivetrain.shifting ? car.drivetrain.targetGear : car.drivetrain.gear;
    const gearStr = gear < 0 ? 'R' : gear === 0 ? 'N' : String(gear);
    if (gearStr !== this.lastGear) {
      this.lastGear = gearStr;
      this.elGear.textContent = gearStr;
    }
    const manual = !driver.automatic;
    if (manual !== this.lastManual) {
      this.lastManual = manual;
      document.body.classList.toggle('manual', manual);
      this.elMode.textContent = manual ? 'Manual' : 'Auto';
    }
    // Lamps only appear when there is something to say
    this.updateLamp(this.lamps.tc, 'Traction', car.tcEnabled, car.tc.active);
    this.updateLamp(this.lamps.esc, 'Stability', car.tcEnabled, car.esc.active);
    this.updateLamp(this.lamps.abs, 'ABS', car.absEnabled, car.abs.active);
    this.updateLamp(this.lamps.hb, 'Handbrake', true, c.handbrake > 0.1);

    const recentreHidden = !this.rig.away || this.minimap.large;
    if (recentreHidden !== this.lastRecentreHidden) {
      this.lastRecentreHidden = recentreHidden;
      this.elRecentre.hidden = recentreHidden;
    }

    if (this.pane === 'menu') {
      const hint = HINTS[this.touch.steering];
      if (hint !== this.lastSteeringHint) {
        this.lastSteeringHint = hint;
        this.elSteeringHint.textContent = hint;
      }
      for (let i = 0; i < this.menuSteerBtns.length; i++) {
        const b = this.menuSteerBtns[i];
        const v = b.dataset.steering === this.touch.steering ? 'true' : 'false';
        if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v);
      }
      for (let i = 0; i < this.menuOptBtns.length; i++) {
        const b = this.menuOptBtns[i];
        const v = this.options[i].get() ? 'true' : 'false';
        if (b.getAttribute('aria-checked') !== v) b.setAttribute('aria-checked', v);
      }
      for (let i = 0; i < this.menuViewBtns.length; i++) {
        const b = this.menuViewBtns[i];
        const v = b.dataset.view === this.rig.view ? 'true' : 'false';
        if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v);
      }
    }

    this.showDamage();

    if (this.pane !== 'telemetry') return;
    const wheels = car.wheels;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      const n = this.wheelNodes[i];
      const dw = car.damage.wheels[i];
      let text: string;
      let color: string;
      if (dw.lost) { text = 'Torn off'; color = 'var(--bad)'; }
      else if (dw.punctured) { text = 'Burst'; color = 'var(--bad)'; }
      else if (!w.onGround) { text = 'In the air'; color = 'var(--bad)'; }
      else if (w.tire.rho > 1.25 && w.tire.slideSpeed > 0.5) { text = 'Sliding'; color = 'var(--bad)'; }
      else if (w.tire.rho > 0.7 && w.tire.slideSpeed > 0.2) { text = 'At limit'; color = 'var(--warn)'; }
      else { text = 'Grip'; color = 'var(--good)'; }
      if (text !== n.lastState) { n.lastState = text; n.state.textContent = text; }
      if (color !== n.lastColor) { n.lastColor = color; n.state.style.setProperty('--c', color); }

      const loadStr = `${(w.load / 1000).toFixed(1)} kN`;
      if (loadStr !== n.lastLoad) { n.lastLoad = loadStr; n.load.textContent = loadStr; }
      const loadBar = Math.round(clamp(w.load / 9000, 0, 1) * 1000) / 1000;
      if (loadBar !== n.lastLoadBar) { n.lastLoadBar = loadBar; n.loadBar.style.transform = `scaleX(${loadBar})`; }

      const travel = w.travel / (w.travel > 0 ? w.axle.suspension.bumpTravel : w.axle.suspension.droopTravel);
      const travelStr = `${signed(w.travel * 1000, 0)} mm`;
      if (travelStr !== n.lastTravel) { n.lastTravel = travelStr; n.travel.textContent = travelStr; }
      const travelBar = Math.round(clamp(travel, -1, 1) * 1000) / 1000;
      if (travelBar !== n.lastTravelBar) { n.lastTravelBar = travelBar; n.travelBar.style.transform = `scaleX(${travelBar})`; }

      const angle = (Math.asin(clamp(w.tire.slipY, -1, 1)) * 180) / Math.PI;
      const heatStr = `${Math.round(w.tire.surface)} / ${Math.round(w.tire.core)} °C`;
      if (heatStr !== n.lastHeat) { n.lastHeat = heatStr; n.heat.textContent = heatStr; }
      const heatColor = w.tire.surface > 130 ? 'var(--bad)' : w.tire.surface > 60 ? 'var(--good)' : '';
      if (heatColor !== n.lastHeatColor) { n.lastHeatColor = heatColor; n.heat.style.color = heatColor; }

      const wearStr = `${Math.round(w.tire.wear * 100)}%`;
      if (wearStr !== n.lastWear) { n.lastWear = wearStr; n.wear.textContent = wearStr; }
      const slipStr = `${Math.abs(w.tire.slipX * 100).toFixed(0)}% / ${Math.abs(angle).toFixed(1)}°`;
      if (slipStr !== n.lastSlip) { n.lastSlip = slipStr; n.slip.textContent = slipStr; }
    }

    const deg = 180 / Math.PI;
    const q = car.orientation;
    const roll = Math.asin(clamp(2 * (q.x * q.y + q.z * q.w), -1, 1)) * deg;
    const pitch = -Math.asin(clamp(2 * (q.x * q.w - q.y * q.z), -1, 1)) * deg;
    const ax = car.acceleration.z / G;
    const ay = car.acceleration.x / G;
    const local = this.localVel.copy(car.velocity).applyQuaternion(this.invQuat.copy(q).invert());
    const drift = car.speed > 2 ? Math.abs(Math.atan2(local.x, Math.abs(local.z))) * deg : 0;

    const gxStr = `${signed(ax, 2)} g`;
    if (gxStr !== this.lastGx) { this.lastGx = gxStr; this.elGx.textContent = gxStr; }
    const gyStr = `${Math.abs(ay).toFixed(2)} g`;
    if (gyStr !== this.lastGy) { this.lastGy = gyStr; this.elGy.textContent = gyStr; }
    const rollStr = `${Math.abs(roll).toFixed(1)}°`;
    if (rollStr !== this.lastRoll) { this.lastRoll = rollStr; this.elRoll.textContent = rollStr; }
    const pitchStr = `${signed(pitch, 1)}°`;
    if (pitchStr !== this.lastPitch) { this.lastPitch = pitchStr; this.elPitch.textContent = pitchStr; }
    const driftStr = `${drift.toFixed(1)}°`;
    if (driftStr !== this.lastDrift) { this.lastDrift = driftStr; this.elDrift.textContent = driftStr; }
    this.drawG(ax, ay);
    this.drawDyno();
  }

  private setDamageRow(i: number, text: string, level: 0 | 1 | 2) {
    if (text !== this.damageLastText[i]) {
      this.damageLastText[i] = text;
      this.damageNodes[i].textContent = text;
    }
    if (level !== this.damageLastLevel[i]) {
      this.damageLastLevel[i] = level;
      const n = this.damageNodes[i];
      n.dataset.level = String(level);
      n.style.setProperty('--c', LEVEL_COLORS[level]);
    }
  }

  private showDamage() {
    const { damage, bodywork, crash, wheels } = this.car;
    if (bodywork.version !== this.lastBodyVersion) {
      this.lastBodyVersion = bodywork.version;
      this.cachedCrush = bodywork.maxCrush();
    }
    const crush = this.cachedCrush;
    let bent = 0;
    let flat = 0;
    let lost = 0;
    let wear = 0;
    const dw = damage.wheels;
    for (let i = 0; i < dw.length; i++) {
      const d = dw[i];
      const b = Math.abs(d.toe) + Math.abs(d.camber) + d.rub / 4000;
      if (b > bent) bent = b;
      if (d.lost) lost++;
      else {
        if (d.punctured) flat++;
        const tw = wheels[i].tire.wear;
        if (tw > wear) wear = tw;
      }
    }
    const power = Math.round(damage.power * 100);
    const l0: 0 | 1 | 2 = crush < 0.005 ? 0 : crush < 0.2 ? 1 : 2;
    const l1: 0 | 1 | 2 = power > 99 ? 0 : power > 50 ? 1 : 2;
    const l2: 0 | 1 | 2 = damage.temperature > 112 ? 2 : damage.leak > 0.02 ? 1 : 0;
    const l3: 0 | 1 | 2 = lost ? 2 : bent < 0.004 ? 0 : bent < 0.06 ? 1 : 2;
    const l4: 0 | 1 | 2 = flat ? 2 : wear < 0.3 ? 0 : wear < 0.75 ? 1 : 2;

    // The worst of the five shows as a dot on the bar
    let worst = l0;
    if (l1 > worst) worst = l1;
    if (l2 > worst) worst = l2;
    if (l3 > worst) worst = l3;
    if (l4 > worst) worst = l4;
    if (worst !== this.lastWorstDamage) {
      this.lastWorstDamage = worst;
      this.elDamageTab.dataset.level = String(worst);
    }

    const showPane = this.pane === 'damage';
    const showMenu = this.pane === 'menu';
    if (!showPane && !showMenu) return;

    const intact = crush === 0 && !crash.peakG && !flat && wear < 0.01;
    if (intact !== this.lastIntact) {
      this.lastIntact = intact;
      this.elRepair.disabled = intact;
      this.elMenuRepair.disabled = intact;
    }
    if (!showPane) return;

    const wState = (i: number) => (dw[i].lost ? 3 : dw[i].punctured ? 2 : wheels[i].tire.wear > 0.75 ? 2 : wheels[i].tire.wear > 0.3 ? 1 : 0);
    this.drawDamageWire(l0, l1, l2, l3, [wState(0), wState(1), wState(2), wState(3)]);

    const panels = this.car.parts.loose.length - lost;
    this.setDamageRow(0, crush < 0.005 ? 'Intact' : `Crushed ${Math.round(crush * 100) || '<1'} cm${panels ? `, ${panels} off` : ''}`, l0);
    this.setDamageRow(1, power === 0 ? 'Dead' : power > 99 ? 'Full power' : `${power}% power`, l1);
    const temperature = `${Math.round(damage.temperature)} °C`;
    this.setDamageRow(2, damage.leak > 0.02 ? `Leaking, ${temperature}` : temperature, l2);
    this.setDamageRow(3, lost ? `${lost} wheel${lost > 1 ? 's' : ''} off` : bent < 0.004 ? 'Straight' : bent < 0.06 ? 'Bent' : 'Badly bent', l3);
    this.setDamageRow(4, flat ? `${flat} burst` : wear < 0.05 ? 'Good' : `${Math.round(wear * 100)}% worn`, l4);
    const impactStr = crash.peakG
      ? `Last impact: ${Math.round(crash.speed * 3.6)} km/h, ${crash.peakG.toFixed(crash.peakG < 10 ? 1 : 0)} g`
      : 'No impact yet';
    if (impactStr !== this.lastImpact) {
      this.lastImpact = impactStr;
      this.elImpact.textContent = impactStr;
    }
  }

  private drawG(ax: number, ay: number) {
    const ctx = this.gforce;
    const s = 32; // px per g
    ctx.clearRect(0, 0, 90, 90);
    ctx.drawImage(this.gforceBg, 0, 0, 90, 90);
    // The dot moves the way your body is thrown.
    const nx = 45 + clamp(ay, -1.3, 1.3) * s;
    const ny = 45 + clamp(ax, -1.3, 1.3) * s;
    this.trailX[this.trailHead] = nx;
    this.trailY[this.trailHead] = ny;
    this.trailHead = (this.trailHead + 1) % TRAIL_MAX;
    if (this.trailCount < TRAIL_MAX) this.trailCount++;

    // Live vector tether from origin
    const mag = Math.hypot(ax, ay);
    ctx.strokeStyle = mag > 0.95 ? 'rgba(255, 42, 109, 0.55)' : 'rgba(252, 238, 10, 0.48)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(45, 45);
    ctx.lineTo(nx, ny);
    ctx.stroke();

    ctx.fillStyle = 'rgba(0, 240, 255, 0.45)';
    const start = this.trailCount < TRAIL_MAX ? 0 : this.trailHead;
    for (let i = 0; i < this.trailCount - 1; i++) {
      const idx = (start + i) % TRAIL_MAX;
      ctx.beginPath();
      ctx.arc(this.trailX[idx], this.trailY[idx], 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = mag > 0.95 ? '#ff2a6d' : '#fcee0a';
    ctx.beginPath();
    ctx.arc(nx, ny, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#060912';
    ctx.beginPath();
    ctx.arc(nx, ny, 1.4, 0, Math.PI * 2);
    ctx.fill();
  }

  /** Torque and power have different units, so they get a plot each on a shared rpm axis. */
  private drawDyno() {
    const ctx = this.dyno;
    const e = this.car.drivetrain.engine;
    ctx.clearRect(0, 0, 314, 158);
    ctx.drawImage(this.dynoBg, 0, 0, 314, 158);
    ctx.font = `700 10px ${PLOT_FONT}`;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    const xPos = 4 + (clamp(e.rpm, 0, 8200) / 8200) * 306;
    const torque = Math.max(e.torque, 0);
    const powerKw = (torque * e.omega) / 1000;
    const isRed = e.rpm > e.spec.redlineRpm;

    // Shared live RPM cursor line
    ctx.strokeStyle = isRed ? 'rgba(255, 42, 109, 0.55)' : 'rgba(0, 240, 255, 0.38)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(xPos, 16); ctx.lineTo(xPos, 62);
    ctx.moveTo(xPos, 90); ctx.lineTo(xPos, 136);
    ctx.stroke();

    // Torque
    const ty = 62 - (torque / 400) * 46;
    ctx.fillStyle = '#00f0ff';
    ctx.fillText(`TORQUE  ${torque.toFixed(0)} Nm`, 4, 12);
    ctx.fillStyle = isRed ? '#ff2a6d' : '#fcee0a';
    ctx.beginPath();
    ctx.arc(xPos, ty, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#060912';
    ctx.beginPath();
    ctx.arc(xPos, ty, 1.4, 0, Math.PI * 2);
    ctx.fill();

    // Power
    const py = 136 - (powerKw / 280) * 46;
    ctx.fillStyle = '#fcee0a';
    ctx.fillText(`POWER   ${powerKw.toFixed(0)} kW`, 4, 86);
    ctx.fillStyle = isRed ? '#ff2a6d' : '#00f0ff';
    ctx.beginPath();
    ctx.arc(xPos, py, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#060912';
    ctx.beginPath();
    ctx.arc(xPos, py, 1.4, 0, Math.PI * 2);
    ctx.fill();
  }
}
