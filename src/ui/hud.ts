import { Quaternion, Vector3 } from 'three';
import type { Driver } from '../input';
import { type CameraRig, type View, VIEWS } from '../render/cameras';
import { chosenQuality, QUALITIES, type Quality } from '../render/quality';
import { type Climate, type Moment, MOMENTS, type Weather, WEATHERS } from '../render/climate';
import type { World } from '../world/kit';
import { addMap, forget, localMaps, pickFile } from '../world/localMaps';
import { localId, MAPS } from '../world/catalog';
import { landing, type Pose } from '../world/landing';
import { Minimap, type RaceTrackMapConfig } from './minimap';
import { HINTS, STEERING, type Steering, type Touch } from './touch';
import { CARS, type CarId } from '../physics/carSpec';
import type { Vehicle } from '../physics/vehicle';
import { clamp, G, RPM } from '../physics/util';
import type { WheelHostStatus } from '../wheel/link';
import { said, t, type Text } from './i18n';

export const NAMES: readonly Text[] = ['Front left', 'Front right', 'Rear left', 'Rear right'];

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

/** Settings that belong together in the menu */
const GROUPS = { aids: 'Driving aids', extras: 'Sound and display' } as const;

/** A setting: a switch in the menu, and a key */
export interface Option {
  group: keyof typeof GROUPS;
  label: string;
  key?: string;
  get(): boolean;
  set(on: boolean): void;
}

export interface HudSetup {
  car: Vehicle;
  carId: CarId;
  driver: Driver;
  touch: Touch;
  rig: CameraRig;
  world: World;
  /** Id of the map being driven on */
  map: string;
  options: Option[];
  climate: Climate;
  onCar(car: CarId): void;
  onQuality(quality: Quality): void;
  onRepair(): void;
  onRestart(): void;
  onGo(to: Pose): void;
  onPhoneWheel?: () => void;
  onPhoneWheelStop?: () => void;
}

const PANES = ['telemetry', 'damage', 'menu'] as const;
type Pane = (typeof PANES)[number];
/** Pages of the menu, by their titles */
const PAGES = ['Driving', 'Maps', 'Settings', 'Controls'] as const;
type Page = (typeof PAGES)[number];

const icon = (path: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
const ICONS = {
  map: icon('<path d="m9 4-6 2.5v13L9 17l6 3 6-2.5v-13L15 7z"/><path d="M9 4v13M15 7v13"/>'),
  telemetry: icon('<path d="M3 12h4l3-8 4 16 3-8h4"/>'),
  damage: icon('<path d="M4 16v-4l2.2-5.2A2 2 0 0 1 8 5.5h8a2 2 0 0 1 1.8 1.3L20 12v4zM4 12h16"/><path d="M6 16v2.5M18 16v2.5"/>'),
  camera: icon('<path d="M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/>'),
  menu: icon('<path d="M4 7h16M4 12h16M4 17h16"/>'),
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
  private readonly elPhoneBtn: HTMLButtonElement;
  private readonly elPhoneBox: HTMLElement;
  private readonly elPhoneQr: HTMLElement;
  private readonly elPhoneStatus: HTMLElement;
  private readonly elPhoneCopy: HTMLButtonElement;
  private phoneWheelUrl = '';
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

  /** Turn to another hour or another weather, from the menu or by key */
  readonly setMoment: (moment: Moment) => void;
  readonly setWeather: (weather: Weather) => void;
  readonly nextMoment: () => void;
  readonly nextWeather: () => void;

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

  private pane: Pane | null = null;
  private page: Page = 'Driving';
  private mapShown = true;
  private adding = false;
  /** Where the car would go: the point picked on the large map, moved to where it fits */
  private target: Pose | null = null;
  private driven = false;
  private toastTimer = 0;
  private slowTimer = 0;
  private readonly power: number[][];
  private readonly revMaxRpm: number;
  private readonly dynoMaxRpm: number;
  private readonly dynoMaxTorque: number;
  private readonly dynoMaxPower: number;
  private readonly world: World;
  private readonly map: string;

  constructor(setup: HudSetup) {
    const { car, carId, driver, touch, rig, world, map, options } = setup;
    this.car = car;
    this.driver = driver;
    this.touch = touch;
    this.rig = rig;
    this.options = options;
    this.world = world;
    this.map = map;
    const { redlineRpm, limiterRpm } = car.drivetrain.engine.spec;
    this.revMaxRpm = Math.max(9000, Math.ceil((limiterRpm + 1000) / 1000) * 1000);
    this.dynoMaxRpm = Math.max(8200, Math.ceil((limiterRpm + 200) / 200) * 200);
    const tab = (id: Pane, label: string) => `<button type="button" data-pane="${id}" aria-expanded="false" aria-controls="${id}">${ICONS[id]}<span>${label}</span></button>`;

    this.root.innerHTML = `
      <div id="toast" class="glass" role="status"></div>
      <button type="button" id="recentre" class="glass" hidden>${t('Back behind the car')}</button>

      <figure id="map" class="glass">
        <canvas id="map-canvas" aria-label="${t('Map')}"></canvas>
        <button type="button" id="map-size" aria-label="${t('Enlarge the map')}"></button>
        <button type="button" id="go" class="solid" hidden>${t('Go here')}</button>
      </figure>

      <div class="pane glass" id="telemetry" hidden>
        <section><h2>${t('Tyres and suspension')}</h2><div class="wheels">
          ${NAMES.map((n) => `<div class="wheel"><b>${t(n)}</b><span class="state"></span>
            <div class="track"><i></i></div>
            <div class="row"><span>${t('Load')}</span><span></span></div>
            <div class="track travel"><i></i></div>
            <div class="row"><span>${t('Travel')}</span><span></span></div>
            <div class="row"><span>${t('Slip')}</span><span></span></div>
            <div class="row"><span>${t('Tread, core')}</span><span></span></div>
            <div class="row"><span>${t('Worn')}</span><span></span></div></div>`).join('')}
        </div></section>
        <section class="pair"><dl>
          <dt>${t('Forward')}</dt><dd id="gx"></dd><dt>${t('Lateral')}</dt><dd id="gy"></dd>
          <dt>${t('Body roll')}</dt><dd id="roll"></dd><dt>${t('Pitch')}</dt><dd id="pitch"></dd>
          <dt>${t('Drift angle')}</dt><dd id="drift"></dd></dl>
          <canvas id="gforce" class="plot" style="height:96px" aria-label="${t('G-force')}"></canvas></section>
        <section><canvas id="dyno" class="plot" style="height:168px" aria-label="${t('Engine torque and power curves with the current operating point')}"></canvas></section>
      </div>

      <div class="pane glass" id="damage" hidden>
        <h2>${t('Damage')}</h2>
        <ul>${(['Bodywork', 'Engine', 'Cooling', 'Suspension', 'Tyres'] as const).map((n) => `<li><span>${t(n)}</span><span class="state"></span></li>`).join('')}</ul>
        <p id="impact"></p>
        <button id="repair" type="button" class="solid">${t('Repair car')}</button>
      </div>

      <div class="pane glass" id="menu" role="dialog" aria-label="${t('Menu')}" hidden>
        <div class="pages" role="tablist">
          ${PAGES.map((p) => `<button type="button" role="tab" data-open="${p}">${t(p)}</button>`).join('')}
          <button type="button" id="menu-close" aria-label="${t('Close the menu')}">×</button>
        </div>
        <section data-page="Driving" role="tabpanel" aria-label="${t('Driving')}">
          <h2>${t('Car')}</h2>
          <div class="choice" id="cars">${CARS.map(({ id, name }) => `<button type="button" data-car="${id}" aria-pressed="${id === carId}">${name}</button>`).join('')}</div>
          <h2>${t('Time')} ${key('KeyJ')}</h2>
          <div class="choice" id="moments">${Object.entries(MOMENTS).map(([m, label]) => `<button type="button" data-moment="${m}">${t(label)}</button>`).join('')}</div>
          <h2>${t('Weather')} ${key('KeyK')}</h2>
          <div class="choice" id="weathers">${Object.entries(WEATHERS).map(([w, label]) => `<button type="button" data-weather="${w}">${t(label)}</button>`).join('')}</div>
          <h2>${t('Camera')} ${key('KeyC')}</h2>
          <div class="choice" id="views">${Object.entries(VIEWS).map(([v, label]) => `<button type="button" data-view="${v}">${t(label)}</button>`).join('')}</div>
          <div class="actions">
            <button type="button" id="restart" class="solid">${t('Back to start')} ${key('KeyR')}</button>
            <button type="button" id="menu-repair" class="solid">${t('Repair car')} ${key('KeyP')}</button>
            <a class="soft" id="home-link" href="./">${t('Main menu')}</a>
          </div>
        </section>
        <section id="maps" data-page="Maps" role="tabpanel" aria-label="${t('Maps')}">
          <nav id="map-list" aria-label="${t('Maps')}"></nav>
          <button type="button" id="maps-add" class="solid">${t('Add a map')}</button>
          <p>${t('A <b>.carmap</b> file from your device. It stays in this browser.')}</p>
          <div id="maps-problem" role="alert" hidden><p></p><button type="button" id="problem-copy" class="soft">${t('Copy for your AI agent')}</button></div>
          <details id="maps-ai">
            <summary>${t('Create a map with AI')}</summary>
            <p>${t('Name a place. Paste the instructions into an AI agent that can browse and run code, then add the file it makes.')}</p>
            <label>${t('Place')} <input id="ai-place" type="text" maxlength="120" placeholder="${t('Town, area or address')}" autocomplete="off" /></label>
            <button type="button" id="ai-copy" class="solid">${t('Copy instructions')}</button>
            <a href="./make-a-map.md" target="_blank" rel="noopener">${t('Read them first')}</a>
          </details>
        </section>
        <section data-page="Settings" role="tabpanel" aria-label="${t('Settings')}">
          <div class="for-touch">
            <h2>${t('Steering')}</h2>
            <div class="choice">${Object.entries(STEERING).map(([s, label]) => `<button type="button" data-steering="${s}">${t(label)}</button>`).join('')}</div>
            <p id="steering-hint"></p>
          </div>
          <h2>${t('Graphics')}</h2>
          <div class="choice" id="graphics">${Object.entries(QUALITIES).map(([q, label]) => `<button type="button" data-quality="${q}" aria-pressed="${q === chosenQuality()}">${said(label)}</button>`).join('')}</div>
          ${Object.entries(GROUPS).filter(([group]) => options.some((o) => o.group === group)).map(([group, title]) => `<h2>${t(title)}</h2>${options.map((o, i) => (o.group === group ? `<button type="button" role="switch" class="option" data-option="${i}"><span>${said(o.label)}</span>${o.key ? key(o.key) : ''}<i></i></button>` : '')).join('')}`).join('')}
        </section>
        <section data-page="Controls" role="tabpanel" aria-label="${t('Controls')}">
          <dl class="keys for-touch">
            <dt>${t('Reverse')}</dt><dd>${t('Hold brake when stopped')}</dd>
            <dt>${t('Look around')}</dt><dd>${t('Drag the view')}</dd>
            <dt>${t('Zoom')}</dt><dd>${t('Pinch the view')}</dd>
            <dt>${t('Go somewhere')}</dt><dd>${t('Open the map, tap a place')}</dd>
          </dl>
          <div class="for-keys columns">
            <div><h2>${t('Driving')}</h2><dl class="keys">
            <dt>${t('Accelerate, brake')}</dt><dd><kbd>↑</kbd> <kbd>↓</kbd></dd>
            <dt>${t('Steer')}</dt><dd><kbd>←</kbd> <kbd>→</kbd></dd>
            <dt>${t('Handbrake')}</dt><dd><kbd>${t('Space')}</kbd></dd>
            <dt>${t('Shift down, up')}</dt><dd>${key('KeyQ', 'KeyE')}</dd>
            <dt>${t('Reverse')}</dt><dd>${t('Hold brake when stopped')}</dd>
            </dl></div>
            <div><h2>${t('View')}</h2><dl class="keys">
            <dt>${t('Look around, zoom')}</dt><dd>${t('Drag, scroll')}</dd>
            <dt>${t('Large map, click to go there')}</dt><dd>${key('KeyV')}</dd>
            <dt>${t('Camera')}</dt><dd>${key('KeyC')}</dd>
            <dt>${t('Telemetry')}</dt><dd>${key('KeyG')}</dd>
            <dt>${t('Maps')}</dt><dd>${key('KeyL')}</dd>
            <dt>${t('Menu')}</dt><dd>${t('{a} or {b}', { a: key('KeyH'), b: '<kbd>Esc</kbd>' })}</dd>
            </dl></div>
          </div>
          <h2 class="for-keys">${t('Phone wheel')}</h2>
          <div class="for-keys" id="phone-wheel">
            <button type="button" id="phone-wheel-btn" class="soft">${t('Use iPhone as wheel')}</button>
            <div id="phone-wheel-box" hidden>
              <div id="phone-wheel-qr" hidden></div>
              <p id="phone-wheel-status"></p>
              <div class="phone-wheel-actions">
                <button type="button" id="phone-wheel-copy" class="soft" hidden>${t('Copy link')}</button>
                <button type="button" id="phone-wheel-stop" class="soft">${t('Disconnect')}</button>
              </div>
            </div>
          </div>
        </section>
      </div>

      <footer>
        <div id="bar" class="glass">
          <div id="revs" style="--red:${(redlineRpm / this.revMaxRpm) * 100}%" aria-hidden="true"><i></i></div>
          <div class="gear"><b id="gear"></b><small id="mode"></small></div>
          <div class="speed"><b id="speed">0</b><small>km/h</small></div>
          <div id="where"><b id="street"></b><div class="lamps"><span id="l-tc">${t('Traction')}</span><span id="l-esc">${t('Stability')}</span><span id="l-abs">ABS</span><span id="l-hb">${t('Handbrake')}</span></div></div>
          <div class="tabs">
            <button type="button" id="map-toggle" aria-pressed="true">${ICONS.map}<span>${t('Minimap')}</span></button>
            ${tab('telemetry', t('Telemetry'))}
            ${tab('damage', t('Damage'))}
            <button type="button" id="camera">${ICONS.camera}<span>${t('Camera')}</span></button>
            ${tab('menu', t('Menu'))}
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
    this.elPhoneBtn = this.el<HTMLButtonElement>('phone-wheel-btn');
    this.elPhoneBox = this.el<HTMLElement>('phone-wheel-box');
    this.elPhoneQr = this.el<HTMLElement>('phone-wheel-qr');
    this.elPhoneStatus = this.el<HTMLElement>('phone-wheel-status');
    this.elPhoneCopy = this.el<HTMLButtonElement>('phone-wheel-copy');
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
      menu: this.el<HTMLElement>('menu'),
    };
    this.paneTabs = {
      telemetry: this.root.querySelector<HTMLElement>('[data-pane="telemetry"]')!,
      damage: this.elDamageTab,
      menu: this.root.querySelector<HTMLElement>('[data-pane="menu"]')!,
    };
    this.menuSteerBtns = [...this.root.querySelectorAll<HTMLElement>('[data-steering]')];
    this.menuOptBtns = [...this.root.querySelectorAll<HTMLElement>('[data-option]')];
    this.menuViewBtns = [...this.root.querySelectorAll<HTMLElement>('[data-view]')];

    this.minimap = new Minimap(this.el('map-canvas'), world.chart, car);
    this.gforce = context(this.el('gforce'), 96, 96);
    this.dyno = context(this.el('dyno'), 288, 168);
    this.gforceBg = document.createElement('canvas');
    this.dynoBg = document.createElement('canvas');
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
    click('phone-wheel-btn', () => setup.onPhoneWheel?.());
    click('phone-wheel-stop', () => setup.onPhoneWheelStop?.());
    click('phone-wheel-copy', async () => {
      if (!this.phoneWheelUrl) return;
      try {
        await navigator.clipboard.writeText(this.phoneWheelUrl);
        this.toast(t('Wheel link copied'), 2.2);
      } catch {
        this.toast(t('Could not copy link'), 3);
      }
    });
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
      if (this.pane !== 'menu' || this.page !== 'Maps') this.toggle('menu', 'Maps');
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
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-open]')) b.addEventListener('click', () => this.turnTo(b.dataset.open as Page));
    click('menu-close', () => this.closeMenu());
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-view]')) b.addEventListener('click', () => rig.show(b.dataset.view as View));
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-option]')) {
      const o = options[Number(b.dataset.option)];
      b.addEventListener('click', () => o.set(!o.get()));
    }
    const { climate } = setup;
    const mark = () => {
      for (const b of this.root.querySelectorAll<HTMLElement>('[data-moment]')) b.setAttribute('aria-pressed', `${b.dataset.moment === climate.moment}`);
      for (const b of this.root.querySelectorAll<HTMLElement>('[data-weather]')) b.setAttribute('aria-pressed', `${b.dataset.weather === climate.weather}`);
    };
    this.setMoment = (m) => { climate.setMoment(m); mark(); };
    this.setWeather = (w) => { climate.setWeather(w); mark(); };
    this.nextMoment = () => {
      const all = Object.keys(MOMENTS) as Moment[];
      this.setMoment(all[(all.indexOf(climate.moment) + 1) % all.length]);
      this.toast(t(MOMENTS[climate.moment]));
    };
    this.nextWeather = () => {
      const all = Object.keys(WEATHERS) as Weather[];
      this.setWeather(all[(all.indexOf(climate.weather) + 1) % all.length]);
      this.toast(t(WEATHERS[climate.weather]));
    };
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-moment]')) b.addEventListener('click', () => this.setMoment(b.dataset.moment as Moment));
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-weather]')) b.addEventListener('click', () => this.setWeather(b.dataset.weather as Weather));
    mark();
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-car]')) b.addEventListener('click', () => setup.onCar(b.dataset.car as CarId));
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-quality]')) b.addEventListener('click', () => setup.onQuality(b.dataset.quality as Quality));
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
    window.visualViewport?.addEventListener('resize', () => this.sizeMap());
    this.nameKeys();

    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}');
      this.mapShown = saved.map ?? true;
      if (saved.pane === 'telemetry' || saved.pane === 'damage') this.pane = saved.pane;
    } catch { /* nothing saved, or not allowed to */ }
    this.show();

    const e = car.drivetrain.engine;
    this.power = [];
    let peakTorque = 0;
    let peakPower = 0;
    for (let r = 800; r <= e.spec.limiterRpm; r += 50) {
      const t = e.fullThrottleTorque(r);
      const kw = (t * r) / RPM / 1000;
      if (t > peakTorque) peakTorque = t;
      if (kw > peakPower) peakPower = kw;
      this.power.push([r, t, kw]);
    }
    this.dynoMaxTorque = Math.max(400, Math.ceil((peakTorque * 1.15) / 50) * 50);
    this.dynoMaxPower = Math.max(280, Math.ceil((peakPower * 1.25) / 50) * 50);
    this.renderStaticPlots();
    this.hint();
  }

  /** Pre-render static axes, grid rings, and full-throttle curves once into offscreen canvases. */
  private renderStaticPlots() {
    const gCtx = context(this.gforceBg, 96, 96);
    const s = 36;
    gCtx.strokeStyle = 'rgba(255,255,255,0.18)';
    gCtx.lineWidth = 1;
    for (const g of [0.5, 1]) {
      gCtx.beginPath();
      gCtx.arc(48, 48, g * s, 0, Math.PI * 2);
      gCtx.stroke();
    }
    gCtx.fillStyle = '#b4b9c0';
    gCtx.font = '10px "Helvetica Neue", Arial, sans-serif';
    gCtx.fillText('1 g', 78, 14);

    const dCtx = context(this.dynoBg, 288, 168);
    dCtx.font = '11px "Helvetica Neue", Arial, sans-serif';
    dCtx.textBaseline = 'alphabetic';
    const maxRpm = this.dynoMaxRpm;
    const x = (rpm: number) => 4 + (clamp(rpm, 0, maxRpm) / maxRpm) * 280;
    const specs: [string, number][] = [['Nm', this.dynoMaxTorque], ['kW', this.dynoMaxPower]];
    for (let k = 0; k < 2; k++) {
      const [unit, max] = specs[k];
      const top = k * 80 + 18;
      const h = 50;
      const y = (v: number) => top + h - (v / max) * h;
      let peak = this.power[0];
      for (let i = 1; i < this.power.length; i++) if (this.power[i][k + 1] > peak[k + 1]) peak = this.power[i];
      dCtx.fillStyle = '#b4b9c0';
      dCtx.textAlign = 'right';
      dCtx.fillText(`peak ${peak[k + 1].toFixed(0)} ${unit} at ${peak[0]} rpm`, 284, top - 6);
      dCtx.strokeStyle = 'rgba(255,255,255,0.18)';
      dCtx.lineWidth = 1;
      dCtx.beginPath();
      dCtx.moveTo(4, top + h + 0.5);
      dCtx.lineTo(284, top + h + 0.5);
      dCtx.stroke();
      dCtx.strokeStyle = '#3987e5';
      dCtx.lineWidth = 2;
      dCtx.beginPath();
      for (let i = 0; i < this.power.length; i++) {
        const p = this.power[i];
        if (i) dCtx.lineTo(x(p[0]), y(p[k + 1]));
        else dCtx.moveTo(x(p[0]), y(p[k + 1]));
      }
      dCtx.stroke();
    }
    dCtx.fillStyle = '#b4b9c0';
    const topTick = Math.floor(maxRpm / 2000) * 2000;
    for (let r = 2000; r <= topTick; r += 2000) {
      dCtx.textAlign = r === topTick ? 'right' : 'center';
      dCtx.fillText(r === topTick ? t('{n} rpm', { n: r }) : String(r), r === topTick ? 284 : x(r), 162);
    }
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
    n.textContent = this.touch.shown ? this.touch.hint : t('Drive with the arrow keys. Drag to look around. {key} for the menu.', { key: name('KeyH') });
    n.classList.add('show', 'tip');
    this.toastTimer = Infinity;
  }

  private el<T extends HTMLElement = HTMLCanvasElement>(id: string) {
    return document.getElementById(id) as unknown as T;
  }

  /** The game's maps, then the player's own. Names come from files, so they are only ever set as text. */
  private async listMaps() {
    const own = await localMaps().catch(() => []); // private windows may refuse
    const rows = [...MAPS.map((m) => ({ id: m.id, name: said(m.name), key: 0 })), ...own.map((m) => ({ id: localId(m.key), name: m.name, key: m.key }))];
    this.el<HTMLElement>('map-list').replaceChildren(...rows.map(({ id, name, key }) => {
      const row = document.createElement('div');
      const link = Object.assign(document.createElement('a'), { href: `?map=${id}`, textContent: name });
      if (id === this.map) link.setAttribute('aria-current', 'page');
      row.append(link);
      if (key) {
        const remove = Object.assign(document.createElement('button'), { type: 'button', textContent: '×', title: t('Remove from this browser') });
        remove.setAttribute('aria-label', t('Remove {name} from this browser', { name }));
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
    add.textContent = t('Building the map…');
    try {
      location.search = `?map=${localId(await addMap(file))}`;
    } catch (e) {
      problem.querySelector('p')!.textContent = said(e instanceof Error ? e.message : String(e));
      problem.hidden = this.adding = add.disabled = false;
      add.textContent = t('Add a map');
    }
  }

  private async copy(text: string | Promise<string>) {
    try {
      const blob = Promise.resolve(text).then((t) => new Blob([t], { type: 'text/plain' }));
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      this.toast(t('Copied. Paste it into your AI agent'), 3);
    } catch {
      this.toast(t('Could not copy. Open the instructions and copy them by hand'), 4);
    }
  }

  /** One pane at a time keeps the road in view. The menu can be opened at one of its pages. */
  toggle(pane: Pane, page = this.page) {
    this.pane = this.pane === pane && page === this.page ? null : pane;
    if (this.pane === 'menu') this.turnTo(page);
    if (this.pane) {
      this.minimap.large = false;
      this.paneEls[this.pane].scrollTop = 0;
    }
    this.show();
  }

  private turnTo(page: Page) {
    this.page = page;
    if (page === 'Maps') void this.listMaps();
    for (const n of this.root.querySelectorAll<HTMLElement>('[data-page]')) n.hidden = n.dataset.page !== page;
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-open]')) b.setAttribute('aria-selected', String(b.dataset.open === page));
    this.paneEls.menu.scrollTop = 0;
  }

  /** Close the menu pane if it is currently open (e.g. when a phone wheel connects). */
  closeMenu() {
    if (this.pane === 'menu') {
      this.pane = null;
      this.show();
    }
  }

  /** Open the Menu pane scrolled directly to the iPhone steering wheel pairing section. */
  openPhoneWheel() {
    if (this.pane !== 'menu' || this.page !== 'Controls') this.toggle('menu', 'Controls');
    this.el<HTMLElement>('phone-wheel').scrollIntoView?.({ block: 'nearest' });
  }

  /** Update the iPhone steering wheel pairing panel inside the Menu pane. */
  setPhoneWheelStatus(status: WheelHostStatus, qrSvgHtml?: string, reconnecting = false) {
    if (status.state === 'closed') {
      this.phoneWheelUrl = '';
      this.elPhoneBox.hidden = true;
      this.elPhoneQr.hidden = true;
      this.elPhoneQr.innerHTML = '';
      this.elPhoneCopy.hidden = true;
      this.elPhoneBtn.hidden = false;
      this.elPhoneBtn.textContent = t('Use iPhone as wheel');
      return;
    }

    this.elPhoneBtn.hidden = status.state !== 'error';
    if (status.state === 'error') {
      this.elPhoneBtn.textContent = t('Retry iPhone wheel');
    }
    this.elPhoneBox.hidden = false;

    if (status.state === 'connecting') {
      this.elPhoneQr.hidden = true;
      this.elPhoneCopy.hidden = true;
      this.elPhoneStatus.textContent = t(reconnecting ? 'Reconnecting iPhone…' : 'Connecting…');
      this.elPhoneStatus.dataset.state = 'waiting';
    } else if (status.state === 'waiting') {
      this.phoneWheelUrl = status.url;
      if (qrSvgHtml) this.elPhoneQr.innerHTML = qrSvgHtml;
      this.elPhoneQr.hidden = false;
      this.elPhoneCopy.hidden = false;
      this.elPhoneStatus.textContent = t(reconnecting ? 'Reconnecting to iPhone… (or scan QR)' : 'Scan with iPhone Camera to steer');
      this.elPhoneStatus.dataset.state = 'waiting';
    } else if (status.state === 'connected') {
      this.elPhoneQr.hidden = true;
      this.elPhoneCopy.hidden = true;
      const mode = t(status.mode === 'direct' ? 'Direct P2P' : 'Relay');
      this.elPhoneStatus.textContent = t('Connected ({mode})', { mode });
      this.elPhoneStatus.dataset.state = status.mode;
    } else if (status.state === 'error') {
      this.elPhoneQr.hidden = true;
      this.elPhoneCopy.hidden = true;
      this.elPhoneStatus.textContent = said(status.message);
      this.elPhoneStatus.dataset.state = 'error';
    }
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
    this.toast(t('Camera: {view}', { view: t(VIEWS[this.rig.view]).toLowerCase() }));
  }

  /** Mark a point on the large map, and offer to go there */
  private pick(px: number, py: number) {
    if (!this.minimap.large) return;
    const { x, z } = this.minimap.worldAt(px, py);
    this.target = this.minimap.pin = landing(this.world, x, z);
    this.minimap.invalidate();
    if (!this.target) this.toast(t('No room for the car there'));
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
    document.body.classList.toggle('covered', this.pane === 'menu' || large);
    if (this.pane === 'menu' || large) this.touch.release();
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
    let w = 0;
    let h = 0;
    if (large) {
      if (this.touch.shown) {
        const barRect = this.el<HTMLElement>('bar').getBoundingClientRect();
        const viewW = window.visualViewport?.width ?? innerWidth;
        const viewH = window.visualViewport?.height ?? innerHeight;
        const side = Math.max(12, viewW - barRect.right);
        const barBottom = barRect.bottom || 60;
        const availW = Math.max(180, viewW - side * 2 - 16);
        const availH = Math.max(160, viewH - barBottom - 40);
        [w, h] = this.minimap.fit(availW, availH);
      } else {
        [w, h] = this.minimap.fit(innerWidth - 48, innerHeight - 220);
      }
    }
    n.style.width = large ? `${w}px` : '';
    n.style.height = large ? `${h}px` : '';
    this.elMapSize.setAttribute('aria-label', t(large ? 'Close the map' : 'Enlarge the map'));
    this.minimap.resize();
    this.placeGo();
  }

  toast(text: string, seconds = 1.4) {
    this.elToast.textContent = said(text);
    this.elToast.classList.remove('tip');
    this.elToast.classList.add('show');
    this.toastTimer = seconds;
  }

  setRemotePlayers(peers: readonly { x: number; z: number; heading: number; color: string; name: string }[]): void {
    this.minimap.setRemotePlayers(peers);
  }

  /** Switch the minimap into full-circuit multiplayer track overview showing every player's dot. */
  setRaceTrackMap(config: RaceTrackMapConfig | null): void {
    this.minimap.setRaceTrackMap(config);
    if (config && !this.mapShown) {
      this.mapShown = true;
      this.show();
    }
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
    const revsVal = Math.round(clamp(engine.rpm / this.revMaxRpm, 0, 1) * 1000) / 1000;
    if (revsVal !== this.lastRevs) {
      this.lastRevs = revsVal;
      this.elRevsBar.style.transform = `scaleX(${revsVal})`;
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
      this.elMode.textContent = t(manual ? 'Manual' : 'Auto');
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
        this.elSteeringHint.textContent = t(hint);
      }
      for (let i = 0; i < this.menuSteerBtns.length; i++) {
        const b = this.menuSteerBtns[i];
        const v = b.dataset.steering === this.touch.steering ? 'true' : 'false';
        if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v);
      }
      for (let i = 0; i < this.menuOptBtns.length; i++) {
        const b = this.menuOptBtns[i];
        const v = this.options[Number(b.dataset.option)].get() ? 'true' : 'false';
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
      let text: Text;
      let color: string;
      if (dw.lost) { text = 'Torn off'; color = 'var(--bad)'; }
      else if (dw.punctured) { text = 'Burst'; color = 'var(--bad)'; }
      else if (!w.onGround) { text = 'In the air'; color = 'var(--bad)'; }
      else if (w.tire.rho > 1.25 && w.tire.slideSpeed > 0.5) { text = 'Sliding'; color = 'var(--bad)'; }
      else if (w.tire.rho > 0.7 && w.tire.slideSpeed > 0.2) { text = 'At limit'; color = 'var(--warn)'; }
      else { text = 'Grip'; color = 'var(--good)'; }
      if (text !== n.lastState) { n.lastState = text; n.state.textContent = t(text); }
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

    const panels = this.car.parts.loose.length - lost;
    this.setDamageRow(0, crush < 0.005 ? t('Intact') : t(panels ? 'Crushed {n} cm, {off} off' : 'Crushed {n} cm', { n: Math.round(crush * 100) || '<1', off: panels }), l0);
    this.setDamageRow(1, power === 0 ? t('Dead') : power > 99 ? t('Full power') : t('{n}% power', { n: power }), l1);
    const temperature = `${Math.round(damage.temperature)} °C`;
    this.setDamageRow(2, damage.leak > 0.02 ? t('Leaking, {heat}', { heat: temperature }) : temperature, l2);
    this.setDamageRow(3, lost ? t(lost > 1 ? '{n} wheels off' : '{n} wheel off', { n: lost }) : t(bent < 0.004 ? 'Straight' : bent < 0.06 ? 'Bent' : 'Badly bent'), l3);
    this.setDamageRow(4, flat ? t('{n} burst', { n: flat }) : wear < 0.05 ? t('Good') : t('{n}% worn', { n: Math.round(wear * 100) }), l4);
    const impactStr = crash.peakG
      ? t('Last impact: {speed} km/h, {g} g', { speed: Math.round(crash.speed * 3.6), g: crash.peakG.toFixed(crash.peakG < 10 ? 1 : 0) })
      : t('No impact yet');
    if (impactStr !== this.lastImpact) {
      this.lastImpact = impactStr;
      this.elImpact.textContent = impactStr;
    }
  }

  private drawG(ax: number, ay: number) {
    const ctx = this.gforce;
    const s = 36; // px per g
    ctx.clearRect(0, 0, 96, 96);
    ctx.drawImage(this.gforceBg, 0, 0, 96, 96);
    // The dot moves the way your body is thrown.
    this.trailX[this.trailHead] = 48 + clamp(ay, -1.3, 1.3) * s;
    this.trailY[this.trailHead] = 48 + clamp(ax, -1.3, 1.3) * s;
    const newest = this.trailHead;
    this.trailHead = (this.trailHead + 1) % TRAIL_MAX;
    if (this.trailCount < TRAIL_MAX) this.trailCount++;

    ctx.fillStyle = 'rgba(57,135,229,0.45)';
    const start = this.trailCount < TRAIL_MAX ? 0 : this.trailHead;
    for (let i = 0; i < this.trailCount - 1; i++) {
      const idx = (start + i) % TRAIL_MAX;
      ctx.beginPath();
      ctx.arc(this.trailX[idx], this.trailY[idx], 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#3987e5';
    ctx.beginPath();
    ctx.arc(this.trailX[newest], this.trailY[newest], 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  /** Torque and power have different units, so they get a plot each on a shared rpm axis. */
  private drawDyno() {
    const ctx = this.dyno;
    const e = this.car.drivetrain.engine;
    ctx.clearRect(0, 0, 288, 168);
    ctx.drawImage(this.dynoBg, 0, 0, 288, 168);
    ctx.font = '11px "Helvetica Neue", Arial, sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f4f5f6';
    const xPos = 4 + (clamp(e.rpm, 0, this.dynoMaxRpm) / this.dynoMaxRpm) * 280;
    const torque = Math.max(e.torque, 0);
    const powerKw = (torque * e.omega) / 1000;

    // Torque
    ctx.fillText(`${t('Torque')}  ${torque.toFixed(0)} Nm`, 4, 12);
    ctx.beginPath();
    ctx.arc(xPos, 68 - clamp(torque / this.dynoMaxTorque, 0, 1) * 50, 4, 0, Math.PI * 2);
    ctx.fill();

    // Power
    ctx.fillText(`${t('Power')}  ${powerKw.toFixed(0)} kW`, 4, 92);
    ctx.beginPath();
    ctx.arc(xPos, 148 - clamp(powerKw / this.dynoMaxPower, 0, 1) * 50, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}
