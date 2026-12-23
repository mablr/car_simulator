import { Quaternion, Vector3 } from 'three';
import type { Driver } from '../input';
import { type CameraRig, type View, VIEWS } from '../render/cameras';
import type { World } from '../world/kit';
import { addMap, forget, localMaps, pickFile } from '../world/localMaps';
import { localId, MAPS } from '../world/maps';
import { landing, type Pose } from '../world/landing';
import { Minimap, type MinimapGateMarker, type MinimapRampMarker } from './minimap';
import { HINTS, STEERING, type Steering, type Touch } from './touch';
import type { GroundKind } from '../physics/ground';
import type { Vehicle } from '../physics/vehicle';
import { clamp, G, RPM } from '../physics/util';

export const NAMES = ['Front left', 'Front right', 'Rear left', 'Rear right'];

const PLOT_FONT = '"JetBrains Mono", "SF Mono", ui-monospace, monospace';
const WIRE_COLORS = ['#00f0ff', '#fcee0a', '#ff2a6d'] as const;
const EMPTY_GATES: readonly MinimapGateMarker[] = [];

export type HudDriveMode = 'sport' | 'drift' | 'pro';
export type HudAtmosphere = 'night' | 'dusk';

export interface HudCarOption {
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly drivetrain: string;
  readonly power: string;
  readonly weight: string;
}

export interface HudLiveryOption {
  readonly id: number;
  readonly name: string;
  readonly bodyColor: string;
  readonly accentColor: string;
}

export interface HudRaceRouteInfo {
  readonly id: string;
  readonly name: string;
  readonly gateCount: number;
  readonly description?: string;
  readonly bestTime?: number | null;
}

export interface HudRaceSnapshot {
  readonly active: boolean;
  readonly routeId?: string | null;
  readonly routeName: string;
  readonly gateIndex: number;
  readonly gateCount: number;
  readonly elapsed: number;
  readonly bestTime: number | null;
  readonly finished: boolean;
  readonly isNewRecord?: boolean;
  readonly finishTime?: number;
}

export interface HudScorePopup {
  readonly id: number;
  readonly text: string;
  readonly tone?: 'stunt' | 'bank' | 'fail';
}

export interface HudScoreSnapshot {
  readonly totalEdds: number;
  readonly bestCombo: number;
  readonly comboPoints: number;
  readonly multiplier: number;
  readonly comboTimerRatio: number;
  readonly activeLabel: string;
  readonly liveTotal: number;
}

const DRIVE_MODE_INFO: Record<HudDriveMode, { label: string; desc: string }> = {
  sport: { label: 'SPORT', desc: 'Planted Night City grip with progressive, controllable tail-out slides.' },
  drift: { label: 'DRIFT', desc: 'Relaxed stability assists and smooth countersteer for wide smoky drifts.' },
  pro: { label: 'PRO', desc: 'Pure raw simulation — traction control and stability assists disabled.' },
};

const CAMERA_TOASTS: Record<View, string> = {
  cockpit: '// CAM: COCKPIT [1ST PERSON]',
  chase: '// CAM: CHASE [3RD PERSON]',
  hood: '// CAM: BONNET',
  wheel: '// CAM: FRONT WHEEL',
};

const CAMERA_TAB_LABELS: Record<View, string> = {
  chase: 'Cam',
  cockpit: 'Cockpit',
  hood: 'Bonnet',
  wheel: 'Wheel',
};

/** Fixed decimals with an explicit sign, and no sign on zero */
function signed(v: number, digits: number) {
  const text = Math.abs(v).toFixed(digits);
  return Number(text) === 0 ? text : (v > 0 ? '+' : '−') + text;
}

/** Format elapsed seconds as MM:SS.cc for the Night City street race chrono. */
export function formatRaceTime(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '--:--.--';
  const totalCs = Math.round(seconds * 100);
  const mins = Math.floor(totalCs / 6000);
  const secs = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${mins < 10 ? '0' : ''}${mins}:${secs < 10 ? '0' : ''}${secs}.${cs < 10 ? '0' : ''}${cs}`;
}

function formatInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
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
  carId?: string;
  cars?: readonly HudCarOption[];
  liveries?: readonly HudLiveryOption[];
  liveryId?: number;
  driveMode?: HudDriveMode;
  atmosphere?: HudAtmosphere;
  rainEnabled?: boolean;
  races?: readonly HudRaceRouteInfo[];
  radioEnabled?: boolean;
  onSwitchCar?(carId: string): void;
  onSetLivery?(liveryId: number): void;
  onSetDriveMode?(mode: HudDriveMode): void;
  onSetAtmosphere?(mode: HudAtmosphere): void;
  onSetRain?(on: boolean): void;
  onStartRace?(routeId: string): void;
  onStopRace?(): void;
  onToggleRadio?(): boolean;
  onCameraChange?(view: View): void;
  onToggleFlight?(): void;
  onSideflip?(): void;
  onSetAscend?(held: boolean): void;
  onSetDescend?(held: boolean): void;
}

const PANES = ['garage', 'races', 'telemetry', 'damage', 'maps', 'menu'] as const;
type Pane = (typeof PANES)[number];
/** Panes to stop and read, rather than to glance at while driving */
const covers = (pane: Pane | null) => pane === 'menu' || pane === 'maps' || pane === 'garage' || pane === 'races';

const icon = (path: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
const ICONS = {
  map: icon('<path d="m9 4-6 2.5v13L9 17l6 3 6-2.5v-13L15 7z"/><path d="M9 4v13M15 7v13"/>'),
  garage: icon('<path d="M3 15v-3l2.2-5h13.6L21 12v3z"/><path d="M3 12h18M7 15v2.5M17 15v2.5M7 9.5h2M15 9.5h2"/>'),
  races: icon('<path d="M5 4v16"/><path d="M5 5h13l-2.5 4.5L18 14H5"/>'),
  radio: icon('<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>'),
  telemetry: icon('<path d="M2.5 12h4l3-8 4 16 3-8h5"/>'),
  damage: icon('<path d="M12 3 4 7v5c0 4.8 3.4 8.2 8 9 4.6-.8 8-4.2 8-9V7z"/><path d="M12 8v5M12 16h.01"/>'),
  camera: icon('<path d="M3.5 8h3.5l1.5-2.5h7L17 8h3.5v11h-17z"/><circle cx="12" cy="13.5" r="3.4"/>'),
  maps: icon('<path d="M12 21 5.5 12.2a6.5 6.5 0 1 1 13 0z"/><circle cx="12" cy="10" r="2.3"/>'),
  menu: icon('<path d="M3.5 7h17M3.5 12h13M3.5 17h17"/>'),
  flight: icon('<path d="M12 4 3 13l4.5 1 4.5-3.5L16.5 14 21 13z"/><path d="M7.5 18.5 12 14.5l4.5 4"/>'),
  flip: icon('<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4.5V10h-5.5"/>'),
};

/** Keys by position, named as printed on a US keyboard until the real layout is known */
const key = (...codes: string[]) => codes.map((c) => `<kbd data-code="${c}">${c.replace(/^Key/, '')}</kbd>`).join(' ');

const STORE = 'car-simulator-ui';
const LEVEL_COLORS = ['var(--good)', 'var(--warn)', 'var(--bad)'] as const;
const TRAIL_MAX = 14;
const POPUP_SLOTS = 3;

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

interface PopupSlot {
  el: HTMLElement;
  ttl: number;
  active: boolean;
}

const DEFAULT_CARS: readonly HudCarOption[] = [
  { id: 'alpine', name: 'Alpine A110-2077', subtitle: 'RWD · Drift Coupe', drivetrain: 'RWD', power: '252 PS', weight: '1,103 kg' },
  { id: 'urus', name: 'Lamborghini Urus-2077', subtitle: 'AWD · Twin-Turbo V8 Cyber-SUV', drivetrain: 'AWD', power: '666 PS', weight: '2,150 kg' },
  { id: 'cybercab', name: 'Tesla Cybercab-2077', subtitle: 'ELECTRIC VTOL · Folding Hover', drivetrain: 'AWD', power: '750 Nm', weight: '1,580 kg' },
];

const DEFAULT_LIVERIES: readonly HudLiveryOption[] = [
  { id: 0, name: 'Night Obsidian', bodyColor: '#111828', accentColor: '#00f0ff' },
  { id: 1, name: 'Cyber Mantis', bodyColor: '#fcee0a', accentColor: '#00f0ff' },
  { id: 2, name: 'Arasaka Crimson', bodyColor: '#8c0f28', accentColor: '#ff2a6d' },
  { id: 3, name: 'Kiroshi Chrome', bodyColor: '#7aa8c7', accentColor: '#00f0ff' },
  { id: 4, name: 'Synth Violet', bodyColor: '#2c124d', accentColor: '#ff2a6d' },
  { id: 5, name: 'Cybercab Gold', bodyColor: '#c9ad6a', accentColor: '#00f0ff' },
];

const SURFACE_LABELS: Record<Exclude<GroundKind, 'asphalt'>, string> = {
  dirt: 'GRAVEL',
  cobbles: 'COBBLES',
  grass: 'OFF-ROAD',
};

type FlightHudVehicle = Vehicle & {
  flying?: boolean;
  flightEnergy?: number;
  altitude?: number;
  sideflipActive?: boolean;
  sideflipCooldown?: number;
};

export class Hud {
  private readonly root = document.getElementById('hud')!;
  private car: Vehicle;
  private carId: string;
  private liveryId: number;
  private driveMode: HudDriveMode;
  private atmosphere: HudAtmosphere;
  private rainEnabled: boolean;
  private radioEnabled: boolean;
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
  private readonly elRadioToggle: HTMLElement;
  private readonly elCameraBtn: HTMLButtonElement;
  private readonly elCameraLabel: HTMLElement;
  private readonly elGo: HTMLElement;
  private readonly elRevs: HTMLElement;
  private readonly elRevsBar: HTMLElement;
  private readonly elNitroWrap: HTMLElement;
  private readonly elNitroFill: HTMLElement;
  private readonly elNitroVignette: HTMLElement;
  private readonly elFlightWrap: HTMLElement;
  private readonly elFlightFill: HTMLElement;
  private readonly elFlightAlt: HTMLElement;
  private readonly elFlightCluster: HTMLElement;
  private readonly elFlightAltControls: HTMLElement;
  private readonly elBtnFly: HTMLButtonElement;
  private readonly elBtnFlip: HTMLButtonElement;
  private readonly elFlipCdFill: HTMLElement;
  private readonly elBtnFlyUp: HTMLButtonElement;
  private readonly elBtnFlyDn: HTMLButtonElement;
  private readonly elStreet: HTMLElement;
  private readonly elSurfaceBadge: HTMLElement;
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
  private readonly elEddsVal: HTMLElement;
  private readonly elComboCard: HTMLElement;
  private readonly elComboPts: HTMLElement;
  private readonly elComboMult: HTMLElement;
  private readonly elComboTag: HTMLElement;
  private readonly elComboBar: HTMLElement;
  private readonly popupSlots: PopupSlot[];
  private popupCursor = 0;
  private readonly elRaceBar: HTMLElement;
  private readonly elRaceTitle: HTMLElement;
  private readonly elRaceGate: HTMLElement;
  private readonly elRaceTime: HTMLElement;
  private readonly elRaceBest: HTMLElement;
  private readonly elRaceFinish: HTMLElement;
  private readonly elFinishRoute: HTMLElement;
  private readonly elFinishTime: HTMLElement;
  private readonly elFinishRecord: HTMLElement;
  private readonly elFinishMeta: HTMLElement;
  private readonly elRaceList: HTMLElement;
  private readonly elRaceEdds: HTMLElement;
  private readonly elRaceBestCombo: HTMLElement;
  private readonly elDriveModeDesc: HTMLElement;
  private readonly carBtns: HTMLElement[];
  private readonly liveryBtns: HTMLElement[];
  private readonly driveModeBtns: HTMLElement[];
  private readonly atmosphereBtns: HTMLElement[];
  private readonly elRainToggle: HTMLButtonElement;
  private readonly elRainState: HTMLElement;
  private readonly lamps: { tc: LampNode; esc: LampNode; abs: LampNode; hb: LampNode };
  private readonly paneEls: Record<Pane, HTMLElement>;
  private readonly paneTabs: Record<Pane, HTMLElement>;
  private readonly menuSteerBtns: HTMLElement[];
  private readonly menuOptBtns: HTMLElement[];
  private readonly menuViewBtns: HTMLElement[];
  private readonly localVel = new Vector3();
  private readonly invQuat = new Quaternion();
  private readonly onStartRace?: (routeId: string) => void;
  private readonly onStopRace?: () => void;
  private readonly onToggleRadio?: () => boolean;
  private readonly onCameraChange?: (view: View) => void;
  private readonly onSetAscend?: (held: boolean) => void;
  private readonly onSetDescend?: (held: boolean) => void;
  private maxRpm = 7500;
  private dynoMaxTorque = 400;
  private dynoMaxPower = 280;

  private lastRevs = -1;
  private lastRed = false;
  private lastNitro = -1;
  private lastBoosting = false;
  private lastNitroLow = false;
  private lastFlightEnergy = -1;
  private lastFlying = false;
  private lastFlightRecharging = false;
  private lastFlightLow = false;
  private lastAirborne = false;
  private lastAltM = -1;
  private lastFlipBar = -1;
  private lastFlipCooling = false;
  private holdingAscend = false;
  private holdingDescend = false;
  private lastStreet = '';
  private lastSurfaceKind: GroundKind = 'asphalt';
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

  // Score diff cache
  private lastEdds = -1;
  private lastBestCombo = -1;
  private lastComboActive = false;
  private lastComboPts = -1;
  private lastComboMult = -1;
  private lastComboTag = '';
  private lastComboBar = -1;

  // Race diff cache
  private raceRoutes: readonly HudRaceRouteInfo[];
  private raceActive = false;
  private activeRaceRouteId: string | null = null;
  private lastFinishRouteId: string | null = null;
  private lastRaceActive = false;
  private lastRaceTitle = '';
  private lastRaceGateIndex = -1;
  private lastRaceGateCount = -1;
  private lastRaceElapsedCs = -1;
  private lastRaceBestSec: number | null | undefined = undefined;
  private lastRaceFinished = false;
  private lastCameraView: View | null = null;
  private finishBannerTimer = 0;

  private pane: Pane | null = null;
  private mapShown = true;
  private adding = false;
  /** Where the car would go: the point picked on the large map, moved to where it fits */
  private target: Pose | null = null;
  private driven = false;
  private toastTimer = 0;
  private slowTimer = 0;
  private power: number[][] = [];
  private readonly world: World;
  private readonly map: string;

  constructor(setup: HudSetup) {
    const { car, driver, touch, rig, world, map, options } = setup;
    this.car = car;
    this.carId = setup.carId ?? 'alpine';
    this.liveryId = setup.liveryId ?? 0;
    this.driveMode = setup.driveMode ?? 'sport';
    this.atmosphere = setup.atmosphere ?? 'night';
    this.rainEnabled = setup.rainEnabled ?? this.atmosphere === 'night';
    this.radioEnabled = setup.radioEnabled ?? false;
    this.raceRoutes = setup.races ?? [];
    this.onStartRace = setup.onStartRace;
    this.onStopRace = setup.onStopRace;
    this.onToggleRadio = setup.onToggleRadio;
    this.onCameraChange = setup.onCameraChange;
    this.onSetAscend = setup.onSetAscend;
    this.onSetDescend = setup.onSetDescend;
    this.driver = driver;
    this.touch = touch;
    this.rig = rig;
    this.options = options;
    this.world = world;
    this.map = map;

    const cars = setup.cars ?? DEFAULT_CARS;
    const liveries = setup.liveries ?? DEFAULT_LIVERIES;
    this.computeEngineCurves();
    const { redlineRpm } = car.drivetrain.engine.spec;
    const tab = (id: Pane, label: string) => `<button type="button" data-pane="${id}" aria-expanded="false" aria-controls="${id}">${ICONS[id]}<span>${label}</span></button>`;

    this.root.innerHTML = `
      <div id="nitro-vignette" aria-hidden="true"></div>
      <div id="toast" class="glass" role="status"></div>
      <button type="button" id="recentre" class="glass" hidden>Back behind the car</button>

      <div id="race-bar" class="glass" hidden>
        <span id="race-title">STREET RACE</span>
        <i class="race-sep" aria-hidden="true"></i>
        <span id="race-gate">GATE 01 / 12</span>
        <i class="race-sep" aria-hidden="true"></i>
        <b id="race-time">00:00.00</b>
        <span id="race-best">BEST --:--.--</span>
        <button type="button" id="race-stop">Stop [ESC]</button>
      </div>

      <div id="race-finish" class="glass" hidden>
        <div class="finish-kicker">NIGHT CITY STREET RUN // COMPLETE</div>
        <div id="finish-route">COPACABANA NEON RUN</div>
        <div id="finish-time">00:41.12</div>
        <div id="finish-record" hidden>NEW RECORD!</div>
        <div id="finish-meta"></div>
        <div class="finish-actions">
          <button type="button" id="finish-again" class="solid">Race again</button>
          <button type="button" id="finish-close" class="soft">Close</button>
        </div>
      </div>

      <div id="score-hud" aria-live="off">
        <div id="edds-pill" class="glass"><small>€$ EDDS</small><b id="edds-val">0</b></div>
        <div id="combo-card" class="glass">
          <div class="combo-top"><b id="combo-pts">+0</b><span id="combo-mult">x1</span></div>
          <div id="combo-tag">DRIFT</div>
          <div id="combo-timer"><i></i></div>
        </div>
        <div id="score-popups">
          <div class="score-pop"></div>
          <div class="score-pop"></div>
          <div class="score-pop"></div>
        </div>
      </div>

      <figure id="map" class="glass">
        <canvas id="map-canvas" aria-label="Map"></canvas>
        <button type="button" id="map-size" aria-label="Enlarge the map"></button>
        <button type="button" id="go" class="solid" hidden>Go here</button>
      </figure>

      <div class="pane glass" id="garage" hidden>
        <section>
          <h2>Cyber Garage ${key('KeyG')}</h2>
          <div class="car-grid">
            ${cars.map((c) => `
              <button type="button" class="car-card" data-car="${c.id}" aria-pressed="${c.id === this.carId}">
                <div class="car-card-head"><b>${c.name}</b><span class="car-badge">${c.drivetrain}</span></div>
                <div class="car-meta"><span class="car-sub">${c.subtitle}</span><span class="car-specs">${c.power} · ${c.weight}</span></div>
              </button>`).join('')}
          </div>
        </section>
        <section>
          <h2>Drive Mode</h2>
          <div class="choice">
            ${(['sport', 'drift', 'pro'] as const).map((m) => `<button type="button" data-drive-mode="${m}" aria-pressed="${m === this.driveMode}">${DRIVE_MODE_INFO[m].label}</button>`).join('')}
          </div>
          <p id="drive-mode-desc">${DRIVE_MODE_INFO[this.driveMode].desc}</p>
        </section>
        <section>
          <h2>Cyber Livery</h2>
          <div class="livery-grid">
            ${liveries.map((l) => `
              <button type="button" class="livery-btn" data-livery="${l.id}" aria-pressed="${l.id === this.liveryId}">
                <span class="livery-swatch" style="--body:${l.bodyColor};--trim:${l.accentColor}"></span>
                <span>${l.name}</span>
              </button>`).join('')}
          </div>
        </section>
        <section>
          <h2>Atmosphere ${key('KeyN')}</h2>
          <div class="atmo-stack">
            <div class="choice">
              <button type="button" data-atmosphere="night" aria-pressed="${this.atmosphere === 'night'}">Midnight</button>
              <button type="button" data-atmosphere="dusk" aria-pressed="${this.atmosphere === 'dusk'}">Neon Dusk</button>
            </div>
            <button type="button" id="rain-toggle" class="rain-pill" aria-pressed="${this.rainEnabled}">
              <span class="rain-label"><i class="rain-dot" aria-hidden="true"></i>Cyber Rain</span>
              <b id="rain-state">${this.rainEnabled ? 'ON' : 'OFF'}</b>
            </button>
          </div>
        </section>
      </div>

      <div class="pane glass" id="races" hidden>
        <h2>Night City Races ${key('KeyR')}</h2>
        <div id="race-list" class="race-list"></div>
        <div class="race-stats-foot">
          <span>BANKED: <b id="race-edds">€$ 0</b></span>
          <span>BEST COMBO: <b id="race-best-combo">0</b></span>
        </div>
      </div>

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
          <p class="ai-lead">Build any real city as a <b>Night City .carmap</b> with 4 km neon skylines, coastal horizons &amp; <code>backdrop</code> hills. Name a place, paste the prompt into a coding AI agent, then add the file it builds.</p>
          <label>Target sector <input id="ai-place" type="text" maxlength="120" placeholder="e.g. Tokyo Shibuya, Monaco, Rio" autocomplete="off" /></label>
          <button type="button" id="ai-copy" class="solid">Copy AI prompt</button>
          <a href="./make-a-map.md" target="_blank" rel="noopener">Preview prompt spec</a>
        </details>
      </div>

      <div class="pane glass" id="menu" hidden>
        <section>
          <div class="for-touch">
            <h2>Steering</h2>
            <div class="choice">${Object.entries(STEERING).map(([s, label]) => `<button type="button" data-steering="${s}">${label}</button>`).join('')}</div>
            <p id="steering-hint"></p>
          </div>
          <h2>Camera ${key('KeyC')} / ${key('KeyV')}</h2>
          <div class="choice" id="views">${Object.entries(VIEWS).map(([v, label]) => `<button type="button" data-view="${v}">${label}</button>`).join('')}</div>
          <h2>Options</h2>
          ${options.map((o, i) => `<button type="button" role="switch" class="option" data-option="${i}"><span>${o.label}</span>${o.key ? key(o.key) : ''}<i></i></button>`).join('')}
        </section>
        <section>
          <h2>Driving</h2>
          <dl class="keys for-touch">
            <dt>Nitro boost</dt><dd>Hold BOOST</dd>
            <dt>VTOL Flight</dt><dd>Tap FLY · Hold ▲ UP / ▼ DN</dd>
            <dt>360° Sideflip</dt><dd>Tap FLIP</dd>
            <dt>Reverse</dt><dd>Hold brake when stopped</dd>
            <dt>Look around</dt><dd>Drag the view</dd>
            <dt>Zoom</dt><dd>Pinch the view</dd>
            <dt>Go somewhere</dt><dd>Open the map, tap a place</dd>
          </dl>
          <dl class="keys for-keys">
            <dt>Accelerate, brake</dt><dd>${key('KeyW', 'KeyS')} / <kbd>↑</kbd> <kbd>↓</kbd></dd>
            <dt>Steer</dt><dd>${key('KeyA', 'KeyD')} / <kbd>←</kbd> <kbd>→</kbd></dd>
            <dt>Nitro boost</dt><dd><kbd>Shift</kbd></dd>
            <dt>VTOL Flight</dt><dd>${key('KeyF')}</dd>
            <dt>360° Sideflip</dt><dd>${key('KeyX')}</dd>
            <dt>Up / Down (flight)</dt><dd><kbd>Space</kbd> / <kbd>Ctrl</kbd></dd>
            <dt>Handbrake (ground)</dt><dd><kbd>Space</kbd></dd>
            <dt>Manual shift</dt><dd>${key('KeyQ', 'KeyE')} / <kbd>[</kbd> <kbd>]</kbd></dd>
          </dl>
          <h2 class="for-keys">Cyberdeck</h2>
          <dl class="keys for-keys">
            <dt>Camera loop / 1st-3rd</dt><dd>${key('KeyC')} / ${key('KeyV')}</dd>
            <dt>Garage &amp; liveries</dt><dd>${key('KeyG')}</dd>
            <dt>Night / Dusk mode</dt><dd>${key('KeyN')}</dd>
            <dt>Street races</dt><dd>${key('KeyR')}</dd>
            <dt>Night FM radio</dt><dd>${key('KeyM')}</dd>
            <dt>Large map, teleport</dt><dd>Click radar</dd>
            <dt>Telemetry / Maps</dt><dd>${key('KeyI')} / ${key('KeyL')}</dd>
            <dt>Menu</dt><dd>${key('KeyH')} or <kbd>Esc</kbd></dd>
          </dl>
          <div class="actions">
            <button type="button" id="restart" class="solid">Back to start <kbd>⌫</kbd></button>
            <button type="button" id="menu-repair" class="solid">Repair car ${key('KeyP')}</button>
          </div>
        </section>
      </div>

      <div id="flight-cluster" aria-label="Flight and trick controls">
        <div id="flight-alt-controls" aria-hidden="true">
          <button type="button" id="btn-fly-up" class="flight-btn flight-vert glass" title="Hold to climb [Space]"><b>▲ UP</b><kbd>SPC</kbd></button>
          <button type="button" id="btn-fly-dn" class="flight-btn flight-vert glass" title="Hold to descend [Ctrl]"><b>▼ DN</b><kbd>CTRL</kbd></button>
        </div>
        <div class="flight-main-row">
          <button type="button" id="btn-fly" class="flight-btn glass" aria-pressed="false" title="Toggle VTOL Flight [F]">
            ${ICONS.flight}<b>FLY</b><kbd data-code="KeyF">F</kbd>
          </button>
          <button type="button" id="btn-flip" class="flight-btn glass" title="360° Barrel-Roll Sideflip [X]">
            ${ICONS.flip}<b>SIDEFLIP</b><kbd data-code="KeyX">X</kbd>
            <span class="flip-cd" aria-hidden="true"><i id="flip-cd-fill"></i></span>
          </button>
        </div>
      </div>

      <footer>
        <div id="bar" class="glass">
          <div id="revs" style="--red:${((redlineRpm / this.maxRpm) * 100).toFixed(2)}%" aria-hidden="true"><i></i></div>
          <div class="gear"><b id="gear"></b><small id="mode"></small></div>
          <div class="speed"><b id="speed">0</b><small>km/h</small></div>
          <div id="nitro-wrap">
            <div class="nitro-head"><span>NITRO</span><small>[SHIFT]</small></div>
            <div id="nitro-track"><i id="nitro-fill"></i></div>
          </div>
          <div id="flight-wrap">
            <div class="flight-head">
              <span>FLIGHT</span>
              <span class="flight-meta"><small class="flight-key">[F]</small><b id="flight-alt">ALT 000m</b></span>
            </div>
            <div id="flight-track"><i id="flight-fill"></i></div>
          </div>
          <div id="where"><div class="where-row"><b id="street"></b><span id="surface-badge" data-surface="asphalt" hidden>GRAVEL</span></div><div class="lamps"><span id="l-tc">Traction</span><span id="l-esc">Stability</span><span id="l-abs">ABS</span><span id="l-hb">Handbrake</span></div></div>
          <div class="tabs">
            <button type="button" id="map-toggle" aria-pressed="true">${ICONS.map}<span>Radar</span></button>
            ${tab('garage', 'Garage')}
            ${tab('races', 'Races')}
            <button type="button" id="radio-toggle" aria-pressed="${this.radioEnabled}">${ICONS.radio}<span>Radio</span></button>
            ${tab('telemetry', 'Telem')}
            ${tab('damage', 'Damage')}
            <button type="button" id="camera" aria-pressed="false" title="Camera loop [C] · Quick 1st/3rd [V]">${ICONS.camera}<span>Cam</span></button>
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
    this.elRadioToggle = this.el<HTMLElement>('radio-toggle');
    this.elCameraBtn = this.el<HTMLButtonElement>('camera');
    this.elCameraLabel = this.elCameraBtn.querySelector<HTMLElement>('span')!;
    this.elGo = this.el<HTMLElement>('go');
    this.elRevs = this.el<HTMLElement>('revs');
    this.elRevsBar = this.elRevs.querySelector<HTMLElement>('i')!;
    this.elNitroWrap = this.el<HTMLElement>('nitro-wrap');
    this.elNitroFill = this.el<HTMLElement>('nitro-fill');
    this.elNitroVignette = this.el<HTMLElement>('nitro-vignette');
    this.elFlightWrap = this.el<HTMLElement>('flight-wrap');
    this.elFlightFill = this.el<HTMLElement>('flight-fill');
    this.elFlightAlt = this.el<HTMLElement>('flight-alt');
    this.elFlightCluster = this.el<HTMLElement>('flight-cluster');
    this.elFlightAltControls = this.el<HTMLElement>('flight-alt-controls');
    this.elBtnFly = this.el<HTMLButtonElement>('btn-fly');
    this.elBtnFlip = this.el<HTMLButtonElement>('btn-flip');
    this.elFlipCdFill = this.el<HTMLElement>('flip-cd-fill');
    this.elBtnFlyUp = this.el<HTMLButtonElement>('btn-fly-up');
    this.elBtnFlyDn = this.el<HTMLButtonElement>('btn-fly-dn');
    this.elStreet = this.el<HTMLElement>('street');
    this.elSurfaceBadge = this.el<HTMLElement>('surface-badge');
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
    this.elEddsVal = this.el<HTMLElement>('edds-val');
    this.elComboCard = this.el<HTMLElement>('combo-card');
    this.elComboPts = this.el<HTMLElement>('combo-pts');
    this.elComboMult = this.el<HTMLElement>('combo-mult');
    this.elComboTag = this.el<HTMLElement>('combo-tag');
    this.elComboBar = this.el<HTMLElement>('combo-timer').querySelector<HTMLElement>('i')!;
    this.popupSlots = [...this.root.querySelectorAll<HTMLElement>('#score-popups .score-pop')].map((el) => ({ el, ttl: 0, active: false }));
    this.elRaceBar = this.el<HTMLElement>('race-bar');
    this.elRaceTitle = this.el<HTMLElement>('race-title');
    this.elRaceGate = this.el<HTMLElement>('race-gate');
    this.elRaceTime = this.el<HTMLElement>('race-time');
    this.elRaceBest = this.el<HTMLElement>('race-best');
    this.elRaceFinish = this.el<HTMLElement>('race-finish');
    this.elFinishRoute = this.el<HTMLElement>('finish-route');
    this.elFinishTime = this.el<HTMLElement>('finish-time');
    this.elFinishRecord = this.el<HTMLElement>('finish-record');
    this.elFinishMeta = this.el<HTMLElement>('finish-meta');
    this.elRaceList = this.el<HTMLElement>('race-list');
    this.elRaceEdds = this.el<HTMLElement>('race-edds');
    this.elRaceBestCombo = this.el<HTMLElement>('race-best-combo');
    this.elDriveModeDesc = this.el<HTMLElement>('drive-mode-desc');
    this.carBtns = [...this.root.querySelectorAll<HTMLElement>('[data-car]')];
    this.liveryBtns = [...this.root.querySelectorAll<HTMLElement>('[data-livery]')];
    this.driveModeBtns = [...this.root.querySelectorAll<HTMLElement>('[data-drive-mode]')];
    this.atmosphereBtns = [...this.root.querySelectorAll<HTMLElement>('[data-atmosphere]')];
    this.elRainToggle = this.el<HTMLButtonElement>('rain-toggle');
    this.elRainState = this.el<HTMLElement>('rain-state');

    const makeLamp = (id: string): LampNode => ({ el: this.el<HTMLElement>(id), lastClass: '\0', lastText: '' });
    this.lamps = { tc: makeLamp('l-tc'), esc: makeLamp('l-esc'), abs: makeLamp('l-abs'), hb: makeLamp('l-hb') };
    this.paneEls = {
      garage: this.el<HTMLElement>('garage'),
      races: this.el<HTMLElement>('races'),
      telemetry: this.el<HTMLElement>('telemetry'),
      damage: this.el<HTMLElement>('damage'),
      maps: this.el<HTMLElement>('maps'),
      menu: this.el<HTMLElement>('menu'),
    };
    this.paneTabs = {
      garage: this.root.querySelector<HTMLElement>('[data-pane="garage"]')!,
      races: this.root.querySelector<HTMLElement>('[data-pane="races"]')!,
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
    click('radio-toggle', () => this.toggleRadio());
    click('btn-fly', () => setup.onToggleFlight?.());
    click('btn-flip', () => setup.onSideflip?.());

    const bindHold = (btn: HTMLButtonElement, kind: 'ascend' | 'descend') => {
      const setHeld = (on: boolean) => {
        if (kind === 'ascend') {
          if (on === this.holdingAscend) return;
          this.holdingAscend = on;
          btn.classList.toggle('held', on);
          this.onSetAscend?.(on);
        } else {
          if (on === this.holdingDescend) return;
          this.holdingDescend = on;
          btn.classList.toggle('held', on);
          this.onSetDescend?.(on);
        }
      };
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try { btn.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
        setHeld(true);
      });
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        setHeld(true);
      });
      const release = () => {
        setHeld(false);
        btn.blur();
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
      btn.addEventListener('mouseup', release);
      btn.addEventListener('mouseleave', () => {
        if (!btn.matches(':active')) setHeld(false);
      });
    };
    bindHold(this.elBtnFlyUp, 'ascend');
    bindHold(this.elBtnFlyDn, 'descend');
    addEventListener('blur', () => this.releaseFlightHolds());
    click('race-stop', () => {
      this.onStopRace?.();
      this.toast('Street race aborted');
    });
    click('finish-again', () => {
      this.elRaceFinish.hidden = true;
      this.finishBannerTimer = 0;
      if (this.lastFinishRouteId) this.onStartRace?.(this.lastFinishRouteId);
    });
    click('finish-close', () => {
      this.elRaceFinish.hidden = true;
      this.finishBannerTimer = 0;
    });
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
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-view]')) b.addEventListener('click', () => this.setCamera(b.dataset.view as View));
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-option]')) {
      const o = options[Number(b.dataset.option)];
      b.addEventListener('click', () => o.set(!o.get()));
    }
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-steering]')) b.addEventListener('click', () => touch.choose(b.dataset.steering as Steering));
    for (const b of this.carBtns) {
      b.addEventListener('click', () => {
        const id = b.dataset.car!;
        if (id !== this.carId) setup.onSwitchCar?.(id);
      });
    }
    for (const b of this.liveryBtns) {
      b.addEventListener('click', () => {
        const id = Number(b.dataset.livery);
        setup.onSetLivery?.(id);
      });
    }
    for (const b of this.driveModeBtns) {
      b.addEventListener('click', () => {
        const mode = b.dataset.driveMode as HudDriveMode;
        setup.onSetDriveMode?.(mode);
      });
    }
    for (const b of this.atmosphereBtns) {
      b.addEventListener('click', () => {
        const mode = b.dataset.atmosphere as HudAtmosphere;
        setup.onSetAtmosphere?.(mode);
      });
    }
    this.elRainToggle.addEventListener('click', () => {
      setup.onSetRain?.(!this.rainEnabled);
    });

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
    // Always blur HUD buttons on activation (mouse, touch, or synthetic click) so Space immediately handbrakes
    this.root.addEventListener('click', (e) => {
      const btn = (e.target as Element | null)?.closest?.('button');
      if (btn instanceof HTMLElement) btn.blur();
      const active = document.activeElement;
      if (active instanceof HTMLButtonElement && this.root.contains(active)) active.blur();
    });
    // Clicking the 3D viewport also releases focus from any HUD form input (e.g. #ai-place)
    document.getElementById('view')?.addEventListener('pointerdown', () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && this.root.contains(active)) active.blur();
    });
    addEventListener('resize', () => this.sizeMap());
    this.nameKeys();

    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}');
      this.mapShown = saved.map ?? true;
      if (saved.pane === 'telemetry' || saved.pane === 'damage') this.pane = saved.pane;
    } catch { /* nothing saved, or not allowed to */ }
    this.renderRaceList();
    this.syncCameraView(rig.view);
    this.updateSurface();
    this.show();
    this.renderStaticPlots();
    this.hint();
  }

  /** Recompute engine dyno curves & axis ceilings for the active car. */
  private computeEngineCurves() {
    const e = this.car.drivetrain.engine;
    this.maxRpm = Math.max(7500, Math.ceil(e.spec.limiterRpm / 500) * 500 + 500);
    this.power = [];
    let maxT = 0;
    let maxP = 0;
    const minRpm = Math.min(800, e.spec.idleRpm);
    const step = e.spec.limiterRpm > 8500 ? 100 : 50;
    for (let r = minRpm; r <= e.spec.limiterRpm; r += step) {
      const t = e.fullThrottleTorque(r);
      const p = (t * r) / RPM / 1000;
      if (t > maxT) maxT = t;
      if (p > maxP) maxP = p;
      this.power.push([r, t, p]);
    }
    this.dynoMaxTorque = Math.max(400, Math.ceil((maxT * 1.15) / 100) * 100);
    this.dynoMaxPower = Math.max(280, Math.ceil((maxP * 1.15) / 50) * 50);
  }

  /** Live zero-reload rebind when switching between Alpine A110-2077 and Lamborghini Urus-2077. */
  setCar(car: Vehicle, carId: string) {
    this.car = car;
    this.carId = carId;
    this.minimap.setCar(car);
    this.computeEngineCurves();
    const { redlineRpm } = car.drivetrain.engine.spec;
    this.elRevs.style.setProperty('--red', `${((redlineRpm / this.maxRpm) * 100).toFixed(2)}%`);
    this.lastRevs = -1;
    this.lastRed = false;
    this.lastBodyVersion = -1;
    this.lastWireSig = -1;
    this.lastWorstDamage = -1;
    this.lastIntact = null;
    this.trailCount = 0;
    this.trailHead = 0;
    this.updateSurface();
    this.renderStaticPlots();
    for (let i = 0; i < this.carBtns.length; i++) {
      const b = this.carBtns[i];
      b.setAttribute('aria-pressed', String(b.dataset.car === carId));
    }
  }

  setLivery(liveryId: number) {
    this.liveryId = liveryId;
    for (let i = 0; i < this.liveryBtns.length; i++) {
      const b = this.liveryBtns[i];
      b.setAttribute('aria-pressed', String(Number(b.dataset.livery) === liveryId));
    }
  }

  setDriveMode(mode: HudDriveMode) {
    this.driveMode = mode;
    this.elDriveModeDesc.textContent = DRIVE_MODE_INFO[mode].desc;
    for (let i = 0; i < this.driveModeBtns.length; i++) {
      const b = this.driveModeBtns[i];
      b.setAttribute('aria-pressed', String(b.dataset.driveMode === mode));
    }
  }

  setAtmosphere(mode: HudAtmosphere) {
    this.atmosphere = mode;
    for (let i = 0; i < this.atmosphereBtns.length; i++) {
      const b = this.atmosphereBtns[i];
      b.setAttribute('aria-pressed', String(b.dataset.atmosphere === mode));
    }
  }

  setRain(on: boolean) {
    if (on === this.rainEnabled) return;
    this.rainEnabled = on;
    this.elRainToggle.setAttribute('aria-pressed', String(on));
    this.elRainState.textContent = on ? 'ON' : 'OFF';
  }

  toggleRadio() {
    if (!this.onToggleRadio) return;
    const on = this.onToggleRadio();
    this.setRadioEnabled(on);
    this.toast(on ? 'NIGHT FM // Online' : 'NIGHT FM // Muted');
  }

  setRadioEnabled(on: boolean) {
    if (on === this.radioEnabled) return;
    this.radioEnabled = on;
    this.elRadioToggle.setAttribute('aria-pressed', String(on));
  }

  setStuntRamps(ramps: readonly MinimapRampMarker[]) {
    this.minimap.setRamps(ramps);
  }

  /** Update race catalogue + personal best times shown in the RACES overlay. */
  setRaces(routes: readonly HudRaceRouteInfo[], activeRouteId: string | null = this.activeRaceRouteId) {
    this.raceRoutes = routes;
    this.activeRaceRouteId = activeRouteId;
    this.renderRaceList();
  }

  private renderRaceList() {
    if (!this.raceRoutes.length) {
      this.elRaceList.innerHTML = '<p style="margin:0;color:var(--ink-2);font:600 11px/1.4 var(--font-mono)">No curated races on this custom map yet — free roam &amp; build style combos!</p>';
      return;
    }
    this.elRaceList.replaceChildren(...this.raceRoutes.map((route) => {
      const running = this.raceActive && this.activeRaceRouteId === route.id;
      const card = document.createElement('div');
      card.className = running ? 'race-card running' : 'race-card';

      const top = document.createElement('div');
      top.className = 'race-card-top';
      const title = document.createElement('b');
      title.textContent = route.name;
      const gatesTag = document.createElement('span');
      gatesTag.className = 'race-gates-tag';
      gatesTag.textContent = `${route.gateCount} GATES`;
      top.append(title, gatesTag);

      const meta = document.createElement('div');
      meta.className = 'race-card-meta';
      const desc = document.createElement('span');
      desc.textContent = route.description ?? 'Night City Checkpoint Sprint';
      const best = document.createElement('strong');
      best.textContent = route.bestTime != null ? `BEST ${formatRaceTime(route.bestTime)}` : 'NO RECORD';
      meta.append(desc, best);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = running ? 'soft' : 'solid';
      btn.textContent = running ? 'Abort active race' : 'Launch race';
      btn.addEventListener('click', () => {
        if (running) {
          this.onStopRace?.();
          this.toast('Street race aborted');
        } else {
          this.pane = null;
          this.elRaceFinish.hidden = true;
          this.finishBannerTimer = 0;
          this.show();
          this.onStartRace?.(route.id);
        }
      });

      card.append(top, meta, btn);
      return card;
    }));
  }

  /** Value-diffed zero-reflow Nitro energy & boost vignette update (call each frame). */
  updateNitro(nitro: number, boosting: boolean) {
    const val = Math.round(clamp(nitro, 0, 1) * 1000) / 1000;
    if (val !== this.lastNitro) {
      this.lastNitro = val;
      this.elNitroFill.style.transform = `scaleX(${val.toFixed(3)})`;
    }
    if (boosting !== this.lastBoosting) {
      this.lastBoosting = boosting;
      this.elNitroWrap.classList.toggle('boosting', boosting);
      this.elNitroVignette.classList.toggle('active', boosting);
    }
    const low = !boosting && val < 0.18;
    if (low !== this.lastNitroLow) {
      this.lastNitroLow = low;
      this.elNitroWrap.classList.toggle('low', low);
    }
  }

  /** Value-diffed zero-reflow VTOL Flight gauge, ALT badge & Sideflip cooldown update (GPU scaleX/opacity only). */
  updateFlight(
    energy?: number,
    flying?: boolean,
    altitude?: number,
    sideflipCooldown?: number,
    sideflipActive?: boolean,
  ) {
    const fc = this.car as FlightHudVehicle;
    const rawEnergy = energy ?? fc.flightEnergy ?? 1;
    const isFlying = flying ?? Boolean(fc.flying);
    const alt = altitude ?? fc.altitude ?? 0;
    const cd = sideflipCooldown ?? fc.sideflipCooldown ?? 0;
    const flipping = sideflipActive ?? Boolean(fc.sideflipActive);

    const val = Math.round(clamp(rawEnergy, 0, 1) * 1000) / 1000;
    if (val !== this.lastFlightEnergy) {
      this.lastFlightEnergy = val;
      this.elFlightFill.style.transform = `scaleX(${val.toFixed(3)})`;
    }
    if (isFlying !== this.lastFlying) {
      this.lastFlying = isFlying;
      this.elFlightWrap.classList.toggle('flying', isFlying);
      this.elFlightAltControls.classList.toggle('flying', isFlying);
      this.elFlightAltControls.setAttribute('aria-hidden', String(!isFlying));
      this.elBtnFly.setAttribute('aria-pressed', String(isFlying));
      document.body.classList.toggle('flying', isFlying);
      this.touch.setFlying(isFlying);
      if (!isFlying) this.releaseFlightHolds();
    }
    const recharging = !isFlying && val < 0.995;
    if (recharging !== this.lastFlightRecharging) {
      this.lastFlightRecharging = recharging;
      this.elFlightWrap.classList.toggle('recharging', recharging);
    }
    const low = !isFlying && val < 0.18;
    if (low !== this.lastFlightLow) {
      this.lastFlightLow = low;
      this.elFlightWrap.classList.toggle('low', low);
    }
    const airborne = alt > 1.5;
    if (airborne !== this.lastAirborne) {
      this.lastAirborne = airborne;
      this.elFlightWrap.classList.toggle('airborne', airborne);
    }
    if (airborne) {
      const altM = Math.max(0, Math.round(alt));
      if (altM !== this.lastAltM) {
        this.lastAltM = altM;
        this.elFlightAlt.textContent =
          altM < 10 ? `ALT 00${altM}m` : altM < 100 ? `ALT 0${altM}m` : `ALT ${altM}m`;
      }
    }

    const readyRatio = flipping ? 0 : clamp(1 - cd / 1.15, 0, 1);
    const bar = Math.round(readyRatio * 200) / 200;
    if (bar !== this.lastFlipBar) {
      this.lastFlipBar = bar;
      this.elFlipCdFill.style.transform = `scaleX(${bar.toFixed(3)})`;
    }
    const cooling = flipping || cd > 0.02;
    if (cooling !== this.lastFlipCooling) {
      this.lastFlipCooling = cooling;
      this.elBtnFlip.classList.toggle('cooling', cooling);
    }
  }

  /** Value-diffed zero-reflow surface badge update (`GRAVEL` / `COBBLES` / `OFF-ROAD`; hidden on normal asphalt & in flight). */
  updateSurface(kind?: GroundKind) {
    const resolved: GroundKind = this.car.flying ? 'asphalt' : (kind ?? this.car.surfaceKind);
    if (resolved === this.lastSurfaceKind) return;
    this.lastSurfaceKind = resolved;
    if (resolved === 'asphalt') {
      this.elSurfaceBadge.hidden = true;
      this.elSurfaceBadge.dataset.surface = 'asphalt';
    } else {
      this.elSurfaceBadge.textContent = SURFACE_LABELS[resolved];
      this.elSurfaceBadge.dataset.surface = resolved;
      this.elSurfaceBadge.hidden = false;
    }
  }

  private releaseFlightHolds() {
    if (this.holdingAscend) {
      this.holdingAscend = false;
      this.elBtnFlyUp.classList.remove('held');
      this.onSetAscend?.(false);
    }
    if (this.holdingDescend) {
      this.holdingDescend = false;
      this.elBtnFlyDn.classList.remove('held');
      this.onSetDescend?.(false);
    }
  }

  /** Push a crisp auto-fading Cyberpunk stunt/score popup into the fixed 3-slot DOM pool. */
  pushScorePopup(text: string, tone: 'stunt' | 'bank' | 'fail' = 'stunt', seconds = 1.65) {
    let slot = this.popupSlots[this.popupCursor];
    // Prefer an inactive slot if available so simultaneous popups stack cleanly
    for (let i = 0; i < POPUP_SLOTS; i++) {
      const candidate = this.popupSlots[(this.popupCursor + i) % POPUP_SLOTS];
      if (!candidate.active) {
        slot = candidate;
        this.popupCursor = (this.popupCursor + i + 1) % POPUP_SLOTS;
        break;
      }
    }
    if (slot.active) this.popupCursor = (this.popupCursor + 1) % POPUP_SLOTS;
    slot.active = true;
    slot.ttl = seconds;
    slot.el.textContent = text;
    slot.el.className = tone === 'bank' ? 'score-pop show bank' : tone === 'fail' ? 'score-pop show fail' : 'score-pop show';
  }

  /** Value-diffed Style Score & Combo HUD update (zero per-frame allocations). */
  updateScore(snap: HudScoreSnapshot) {
    const edds = Math.round(snap.totalEdds);
    if (edds !== this.lastEdds) {
      this.lastEdds = edds;
      const formatted = formatInt(edds);
      this.elEddsVal.textContent = formatted;
      this.elRaceEdds.textContent = `€$ ${formatted}`;
    }
    const bestCombo = Math.round(snap.bestCombo);
    if (bestCombo !== this.lastBestCombo) {
      this.lastBestCombo = bestCombo;
      this.elRaceBestCombo.textContent = formatInt(bestCombo);
    }

    const active = snap.comboPoints > 0 && snap.comboTimerRatio > 0;
    if (active !== this.lastComboActive) {
      this.lastComboActive = active;
      this.elComboCard.classList.toggle('active', active);
    }
    if (!active) return;

    const pts = Math.round(snap.comboPoints);
    if (pts !== this.lastComboPts) {
      this.lastComboPts = pts;
      this.elComboPts.textContent = `+${formatInt(pts)}`;
    }
    const mult = Math.max(1, Math.round(snap.multiplier));
    if (mult !== this.lastComboMult) {
      this.lastComboMult = mult;
      this.elComboMult.textContent = `x${mult}`;
      this.elComboMult.classList.toggle('hot', mult >= 4);
    }
    if (snap.activeLabel !== this.lastComboTag) {
      this.lastComboTag = snap.activeLabel;
      this.elComboTag.textContent = snap.activeLabel || 'STYLE COMBO';
    }
    const bar = Math.round(clamp(snap.comboTimerRatio, 0, 1) * 200) / 200;
    if (bar !== this.lastComboBar) {
      this.lastComboBar = bar;
      this.elComboBar.style.transform = `scaleX(${bar.toFixed(3)})`;
    }
  }

  /** Value-diffed Race Chrono Bar, Minimap Checkpoint overlay & Celebratory Finish Banner update. */
  updateRace(state: HudRaceSnapshot, gates: readonly MinimapGateMarker[], routes?: readonly HudRaceRouteInfo[]) {
    this.raceActive = state.active;
    if (state.active) this.activeRaceRouteId = state.routeId ?? this.activeRaceRouteId;

    let activeIdx = -1;
    if (state.active && gates.length > 0) {
      for (let i = 0; i < gates.length; i++) {
        if (gates[i].active) { activeIdx = i; break; }
      }
      if (activeIdx < 0) activeIdx = state.gateIndex < gates.length ? state.gateIndex : 0;
    }
    this.minimap.setRaceGates(state.active ? gates : EMPTY_GATES, activeIdx);

    if (state.active !== this.lastRaceActive) {
      this.lastRaceActive = state.active;
      this.elRaceBar.hidden = !state.active;
      document.body.classList.toggle('racing', state.active);
      if (routes) this.setRaces(routes, state.active ? (state.routeId ?? null) : null);
    }

    if (state.active) {
      if (state.routeName !== this.lastRaceTitle) {
        this.lastRaceTitle = state.routeName;
        this.elRaceTitle.textContent = state.routeName;
      }
      if (state.gateIndex !== this.lastRaceGateIndex || state.gateCount !== this.lastRaceGateCount) {
        this.lastRaceGateIndex = state.gateIndex;
        this.lastRaceGateCount = state.gateCount;
        const curGate = Math.min(state.gateIndex + 1, state.gateCount);
        this.elRaceGate.textContent = `GATE ${curGate < 10 ? '0' : ''}${curGate} / ${state.gateCount < 10 ? '0' : ''}${state.gateCount}`;
      }
      const elapsedCs = Math.round(state.elapsed * 100);
      if (elapsedCs !== this.lastRaceElapsedCs) {
        this.lastRaceElapsedCs = elapsedCs;
        this.elRaceTime.textContent = formatRaceTime(state.elapsed);
      }
      if (state.bestTime !== this.lastRaceBestSec) {
        this.lastRaceBestSec = state.bestTime;
        this.elRaceBest.textContent = state.bestTime != null ? `BEST ${formatRaceTime(state.bestTime)}` : 'BEST --:--.--';
      }
    }

    if (state.finished && !this.lastRaceFinished) {
      const finishTime = state.finishTime ?? state.elapsed;
      this.lastFinishRouteId = state.routeId ?? this.activeRaceRouteId;
      this.elFinishRoute.textContent = state.routeName;
      this.elFinishTime.textContent = formatRaceTime(finishTime);
      this.elFinishRecord.hidden = !state.isNewRecord;
      this.elFinishMeta.textContent = state.bestTime != null
        ? `PERSONAL BEST: ${formatRaceTime(state.bestTime)}`
        : 'FIRST RECORDED RUN';
      this.elRaceFinish.hidden = false;
      this.finishBannerTimer = 7.5;
      if (routes) this.setRaces(routes, null);
    }
    this.lastRaceFinished = state.finished;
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
    const rpmAxisMax = this.maxRpm > 8500 ? Math.ceil(this.maxRpm / 1000) * 1000 : 8200;
    const x = (rpm: number) => 4 + (clamp(rpm, 0, rpmAxisMax) / rpmAxisMax) * 306;
    const redX = x(this.car.drivetrain.engine.spec.redlineRpm);
    const gridRpms = rpmAxisMax > 9000 ? [4000, 8000, 12000] : [2000, 4000, 6000];
    const axisRpms = rpmAxisMax > 9000 ? [4000, 8000, 12000, rpmAxisMax] : [2000, 4000, 6000, 8000];
    const specs: [string, number, string, string][] = [
      ['Nm', this.dynoMaxTorque, '#00f0ff', 'rgba(0, 240, 255, 0.13)'],
      ['kW', this.dynoMaxPower, '#fcee0a', 'rgba(252, 238, 10, 0.11)'],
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
      for (const r of gridRpms) {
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
    const lastTick = axisRpms[axisRpms.length - 1];
    for (const r of axisRpms) {
      dCtx.textAlign = r === lastTick ? 'right' : 'center';
      dCtx.fillText(r === lastTick ? `${r} RPM` : String(r), r === lastTick ? 310 : x(r), 152);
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
    wCtx.fillText(
      this.carId === 'cybercab' ? 'CYBERCAB-77' : this.carId === 'urus' ? 'URUS-2077' : 'A110-2077',
      219,
      12,
    );
  }

  /** Draw the top-down Kiroshi car wireframe only when diagnostic levels change. */
  private drawDamageWire(
    l0: 0 | 1 | 2,
    l1: 0 | 1 | 2,
    l2: 0 | 1 | 2,
    l3: 0 | 1 | 2,
    w0: number,
    w1: number,
    w2: number,
    w3: number,
  ) {
    const isUrus = this.carId === 'urus';
    const isCybercab = this.carId === 'cybercab';
    const shapeCode = isCybercab ? 2 : isUrus ? 1 : 0;
    const sig = l0 | (l1 << 2) | (l2 << 4) | (l3 << 6) |
      (w0 << 8) | (w1 << 10) | (w2 << 12) | (w3 << 14) |
      (shapeCode << 16);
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

    // Suspension wishbone linkages
    const fx = isUrus ? 160 : isCybercab ? 158 : 156;
    const rx = isUrus ? 58 : isCybercab ? 60 : 62;
    const trackY = isUrus ? 29 : isCybercab ? 27 : 26;
    ctx.strokeStyle = suspCol;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(fx, cy - trackY); ctx.lineTo(fx - 8, cy - 11);
    ctx.moveTo(fx, cy + trackY); ctx.lineTo(fx - 8, cy + 11);
    ctx.moveTo(fx, cy - trackY); ctx.lineTo(fx + 8, cy - 11);
    ctx.moveTo(fx, cy + trackY); ctx.lineTo(fx + 8, cy + 11);
    ctx.moveTo(rx, cy - trackY); ctx.lineTo(rx - 8, cy - 11);
    ctx.moveTo(rx, cy + trackY); ctx.lineTo(rx - 8, cy + 11);
    ctx.moveTo(rx, cy - trackY); ctx.lineTo(rx + 8, cy - 11);
    ctx.moveTo(rx, cy + trackY); ctx.lineTo(rx + 8, cy + 11);
    ctx.stroke();

    // Top-down silhouette (Cybercab-2077 teardrop fastback, Urus-2077 angular SUV, or A110-2077 coupe)
    ctx.beginPath();
    if (isCybercab) {
      ctx.moveTo(189, cy);
      ctx.lineTo(184, cy - 14);
      ctx.lineTo(164, cy - 24);
      ctx.lineTo(116, cy - 26);
      ctx.lineTo(64, cy - 24);
      ctx.lineTo(34, cy - 18);
      ctx.lineTo(30, cy - 11);
      ctx.lineTo(30, cy + 11);
      ctx.lineTo(34, cy + 18);
      ctx.lineTo(64, cy + 24);
      ctx.lineTo(116, cy + 26);
      ctx.lineTo(164, cy + 24);
      ctx.lineTo(184, cy + 14);
    } else if (isUrus) {
      ctx.moveTo(190, cy - 12);
      ctx.lineTo(176, cy - 27);
      ctx.lineTo(42, cy - 27);
      ctx.lineTo(28, cy - 20);
      ctx.lineTo(28, cy + 20);
      ctx.lineTo(42, cy + 27);
      ctx.lineTo(176, cy + 27);
      ctx.lineTo(190, cy + 12);
    } else {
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
    }
    ctx.closePath();
    ctx.fillStyle = l0 === 2 ? 'rgba(255, 42, 109, 0.14)' : l0 === 1 ? 'rgba(252, 238, 10, 0.10)' : 'rgba(0, 240, 255, 0.08)';
    ctx.fill();
    ctx.strokeStyle = bodyCol;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Cabin / cockpit glass outline
    ctx.beginPath();
    if (isCybercab) {
      // Sweeping panoramic teardrop canopy + slatted fastback rear hatch
      ctx.moveTo(152, cy - 14);
      ctx.lineTo(110, cy - 17);
      ctx.lineTo(80, cy - 14);
      ctx.lineTo(72, cy - 10);
      ctx.lineTo(72, cy + 10);
      ctx.lineTo(80, cy + 14);
      ctx.lineTo(110, cy + 17);
      ctx.lineTo(152, cy + 14);
      ctx.quadraticCurveTo(162, cy, 152, cy - 14);
    } else if (isUrus) {
      ctx.moveTo(134, cy - 18);
      ctx.lineTo(54, cy - 18);
      ctx.lineTo(44, cy - 13);
      ctx.lineTo(44, cy + 13);
      ctx.lineTo(54, cy + 18);
      ctx.lineTo(134, cy + 18);
      ctx.lineTo(142, cy + 12);
      ctx.lineTo(142, cy - 12);
    } else {
      ctx.moveTo(138, cy - 14);
      ctx.lineTo(94, cy - 15);
      ctx.lineTo(74, cy - 11);
      ctx.lineTo(74, cy + 11);
      ctx.lineTo(94, cy + 15);
      ctx.lineTo(138, cy + 14);
      ctx.quadraticCurveTo(146, cy, 138, cy - 14);
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.48)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    if (isCybercab) {
      // Fastback rear deck slats + iconic full-width front/rear LED lightbars
      ctx.strokeStyle = 'rgba(201, 173, 106, 0.48)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const sx of [62, 54, 46, 38]) {
        const hw = sx > 50 ? 12 : 10;
        ctx.moveTo(sx, cy - hw);
        ctx.lineTo(sx, cy + hw);
      }
      ctx.stroke();
      ctx.strokeStyle = '#00f0ff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(184, cy - 12);
      ctx.lineTo(184, cy + 12);
      ctx.stroke();
      ctx.strokeStyle = '#ff2a6d';
      ctx.beginPath();
      ctx.moveTo(31, cy - 10);
      ctx.lineTo(31, cy + 10);
      ctx.stroke();
    }

    // Front cooling radiator / thermal pack (nose)
    ctx.fillStyle = radCol;
    ctx.fillRect(isUrus ? 178 : isCybercab ? 174 : 172, cy - 11, 5, 22);

    // Drive core (central-rear EV drive for Cybercab, front V8 for Urus, mid-rear for Alpine)
    const engX = isUrus ? 148 : isCybercab ? 96 : 52;
    ctx.fillStyle = l1 === 2 ? 'rgba(255, 42, 109, 0.35)' : l1 === 1 ? 'rgba(252, 238, 10, 0.28)' : 'rgba(0, 240, 255, 0.24)';
    ctx.strokeStyle = engCol;
    ctx.lineWidth = 1.5;
    ctx.fillRect(engX, cy - 9, 24, 18);
    ctx.strokeRect(engX, cy - 9, 24, 18);

    // Four wheels: [0: FL, 1: FR, 2: RL, 3: RR]
    const wOff = isUrus ? 35 : isCybercab ? 33 : 32;
    const wPos = isUrus ? 24 : isCybercab ? 23 : 22;
    const wheelPos: [number, number][] = [
      [fx - 10, cy - wOff],
      [fx - 10, cy + wPos],
      [rx - 10, cy - wOff],
      [rx - 10, cy + wPos],
    ];
    for (let i = 0; i < 4; i++) {
      const [wx, wy] = wheelPos[i];
      const st = i === 0 ? w0 : i === 1 ? w1 : i === 2 ? w2 : w3;
      if (st === 3) {
        ctx.save();
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = '#ff2a6d';
        ctx.lineWidth = 1.3;
        ctx.strokeRect(wx, wy, 22, 11);
        ctx.restore();
        ctx.strokeStyle = '#ff2a6d';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(wx + 3, wy + 2); ctx.lineTo(wx + 19, wy + 9);
        ctx.moveTo(wx + 19, wy + 2); ctx.lineTo(wx + 3, wy + 9);
        ctx.stroke();
      } else {
        const col = WIRE_COLORS[st as 0 | 1 | 2];
        ctx.fillStyle = st === 2 ? 'rgba(255, 42, 109, 0.42)' : st === 1 ? 'rgba(252, 238, 10, 0.32)' : 'rgba(0, 240, 255, 0.25)';
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.6;
        ctx.fillRect(wx, wy, 21, 10);
        ctx.strokeRect(wx, wy, 21, 10);
      }
    }

    // Compact callouts
    ctx.font = `600 8px ${PLOT_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = engCol;
    ctx.fillText(isCybercab ? 'EV' : isUrus ? 'V8' : 'ENG', engX + 12, cy + 3);
    ctx.fillStyle = radCol;
    ctx.fillText('RAD', isUrus ? 202 : isCybercab ? 200 : 196, cy + 3);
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
    const n = this.el<HTMLElement>('toast');
    n.textContent = this.touch.shown
      ? this.touch.hint
      : 'WASD / Arrows · Shift: Nitro · F: Fly VTOL · X: Sideflip · Space/Ctrl: Up/Down in Flight · C/V: Cam · G: Garage';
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
    if (this.pane === 'races') this.renderRaceList();
    if (this.pane) this.minimap.large = false;
    this.show();
  }

  /** Esc: close open overlay/map, abort active race, or toggle menu */
  escape() {
    if (this.minimap.large) this.enlargeMap();
    else if (this.pane) this.toggle(this.pane);
    else if (!this.elRaceFinish.hidden) {
      this.elRaceFinish.hidden = true;
      this.finishBannerTimer = 0;
    } else if (this.raceActive) {
      this.onStopRace?.();
      this.toast('Street race aborted');
    } else this.toggle('menu');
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

  /** Sync HUD CAM button label/active glow & recentre copy with the active camera view. */
  syncCameraView(view: View = this.rig.view) {
    if (view === this.lastCameraView) return;
    this.lastCameraView = view;
    const isCockpit = view === 'cockpit';
    this.elCameraBtn.setAttribute('aria-pressed', String(isCockpit));
    this.elCameraBtn.dataset.view = view;
    this.elCameraLabel.textContent = CAMERA_TAB_LABELS[view];
    this.elRecentre.textContent = view === 'chase' ? 'Back behind the car' : 'Look straight ahead';
    for (let i = 0; i < this.menuViewBtns.length; i++) {
      const b = this.menuViewBtns[i];
      const v = b.dataset.view === view ? 'true' : 'false';
      if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v);
    }
  }

  setCamera(view: View, announce = true) {
    this.rig.show(view);
    this.syncCameraView(view);
    this.onCameraChange?.(view);
    if (announce) this.toast(CAMERA_TOASTS[view]);
  }

  nextCamera() {
    const view = this.rig.next();
    this.syncCameraView(view);
    this.onCameraChange?.(view);
    this.toast(CAMERA_TOASTS[view]);
  }

  toggleFirstPerson() {
    const view = this.rig.toggleFirstPerson();
    this.syncCameraView(view);
    this.onCameraChange?.(view);
    this.toast(CAMERA_TOASTS[view]);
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
    // Nothing to press by accident behind modal panes
    document.body.classList.toggle('covered', covers(this.pane) || large);
    if (covers(this.pane) || large) this.touch.release();
    for (const id of PANES) {
      const hidden = this.pane !== id;
      this.paneEls[id].hidden = hidden;
      this.paneTabs[id].setAttribute('aria-expanded', String(!hidden));
      if (hidden && document.activeElement instanceof HTMLElement && this.paneEls[id].contains(document.activeElement)) {
        document.activeElement.blur();
      }
    }
    this.elMap.hidden = !this.mapShown && !large;
    this.elMapToggle.setAttribute('aria-pressed', String(this.mapShown || large));
    const tucked = this.pane !== null || large;
    this.elFlightCluster.classList.toggle('tucked', tucked);
    if (tucked) this.releaseFlightHolds();
    this.sizeMap();
    if (this.pane === 'damage' || this.pane === 'menu') this.slowTimer = 0;
    try {
      const persistPane = this.pane === 'telemetry' || this.pane === 'damage' ? this.pane : null;
      localStorage.setItem(STORE, JSON.stringify({ map: this.mapShown, pane: persistPane }));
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
    if (this.finishBannerTimer > 0 && (this.finishBannerTimer -= dt) <= 0) this.elRaceFinish.hidden = true;

    for (let i = 0; i < POPUP_SLOTS; i++) {
      const slot = this.popupSlots[i];
      if (!slot.active) continue;
      slot.ttl -= dt;
      if (slot.ttl <= 0) {
        slot.active = false;
        slot.el.classList.remove('show');
      }
    }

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
    this.updateFlight();
    this.updateSurface();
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

    const speedVal = (car as FlightHudVehicle).flying ? car.speed : Math.abs(car.forwardSpeed);
    const speedStr = String(Math.round(speedVal * 3.6));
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
    this.drawDamageWire(l0, l1, l2, l3, wState(0), wState(1), wState(2), wState(3));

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
    const rpmAxisMax = this.maxRpm > 8500 ? Math.ceil(this.maxRpm / 1000) * 1000 : 8200;
    const xPos = 4 + (clamp(e.rpm, 0, rpmAxisMax) / rpmAxisMax) * 306;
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
    const ty = 62 - clamp(torque / this.dynoMaxTorque, 0, 1) * 46;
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
    const py = 136 - clamp(powerKw / this.dynoMaxPower, 0, 1) * 46;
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
