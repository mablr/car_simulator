import {
  createEmptyNetState,
  isF1CarId,
  normalizeRoomCode,
  packState,
  readSavedPlayerName,
  resolveMultiplayerUrl,
  sanitizePlayerName,
  unpackState,
  type CarNetState,
  type CutoffInfo,
  type F1CarId,
  type GridAssignment,
  type HitEvent,
  type LeaderboardEntry,
  type LobbyPlayer,
  type LobbyState,
  type PlayerInfo,
  type RacePhase,
  type RaceResults,
  type RaceStanding,
} from './protocol';

const WS_CONNECTING = 0;
const WS_OPEN = 1;

const SEND_INTERVAL_MS = 33; // 30 Hz state sync
const HIT_COOLDOWN_MS = 150;
const MAX_HIT_IMPULSE = 14;
const PING_INTERVAL_MS = 3000;
const RECONNECT_DELAYS_MS = [1500, 3000, 6000] as const;
const RESTART_RECONNECT_DELAYS_MS = [300, 600, 1200, 2000, 3500, 5000] as const;
/** Tries to get back into a race: all within the 30 s the server keeps the seat */
const RACE_RECONNECT_DELAYS_MS = [300, 600, 1200, 2000, 3500, 5000, 5000, 5000, 5000] as const;
/** So many pings without a word from the server, and the line is dead although nobody has closed it */
const PINGS_UNANSWERED = 4;
/** A try to reconnect that has got nowhere by then makes room for the next */
const CONNECT_TIMEOUT_MS = 6000;
const GRACEFUL_RESTART_CLOSE_CODE = 4012;
const LINE_DEAD_CLOSE_CODE = 4000;
const DEFAULT_SELF_COLOR = '#39c5ff';

export interface GridLoadingInfo {
  raceId: string;
  grid: GridAssignment[];
  collisions: boolean;
  selfId: number;
  readyCount: number;
  totalCount: number;
}

export interface GridReadyStatus {
  readyCount: number;
  totalCount: number;
}

export interface CountdownInfo {
  raceId: string;
  grid: GridAssignment[];
  lights: number;
  preStartMs: number;
  collisions: boolean;
  selfId: number;
}

export interface StandingsInfo {
  raceMs: number;
  cutoffAt: number | null;
  list: RaceStanding[];
}

export interface RacerFinishedInfo {
  id: number;
  name: string;
  car: F1CarId;
  position: number;
  finishMs: number;
}

export interface ResumedSessionInfo {
  phase: RacePhase;
  id: number;
  room: string;
  raceId: string | null;
  collisions: boolean;
  grid: GridAssignment[];
  lights: number;
  preStartMs: number;
  readyCount: number;
  totalCount: number;
  raceStartAt: number | null;
  raceMs: number;
  cutoffAt: number | null;
  cutoff: CutoffInfo | null;
  standings: RaceStanding[];
  selfFinished: RacerFinishedInfo | null;
  results: RaceResults | null;
}

/** The line to the server during a race: gone and being mended, back again, or given up */
export type LinkState = 'lost' | 'restored' | 'failed';

export interface MultiplayerCallbacks {
  onPhase?: (phase: RacePhase) => void;
  onLobby?: (lobby: LobbyState) => void;
  onLoading?: (info: GridLoadingInfo) => void;
  onGridReadyStatus?: (status: GridReadyStatus) => void;
  onCountdown?: (info: CountdownInfo) => void;
  onLights?: (lights: number) => void;
  onRaceGo?: (raceStartAt: number) => void;
  onStandings?: (info: StandingsInfo) => void;
  onRacerFinished?: (info: RacerFinishedInfo) => void;
  onCutoff?: (info: CutoffInfo) => void;
  onResults?: (results: RaceResults) => void;
  onLocked?: (reason: string) => void;
  onResumed?: (info: ResumedSessionInfo) => void;
  onResumeFailed?: (reason: string) => void;
  onLinkState?: (state: LinkState) => void;
  onPeerJoin?: (peer: PlayerInfo) => void;
  onPeerLeave?: (id: number) => void;
  onPeerMeta?: (peer: PlayerInfo) => void;
  onPeerState?: (id: number, state: CarNetState, arrivalMs: number, sourceTimeMs?: number) => void;
  onHit?: (hit: HitEvent) => void;
  onCollisionsChange?: (collisions: boolean) => void;
}

export interface MultiplayerOptions {
  room?: string;
  car?: F1CarId;
  name?: string;
  url?: string | null;
  raceId?: string;
  callbacks?: MultiplayerCallbacks;
  WebSocketCtor?: typeof WebSocket;
}

export interface InviteLocationLike {
  origin?: string;
  pathname?: string;
  search?: string;
  href?: string;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

function sanitizeF1Car(value: unknown): F1CarId {
  return isF1CarId(value) ? value : 'rb19';
}

function sanitizeColor(value: unknown): string {
  return typeof value === 'string' && value.length > 0 ? value : DEFAULT_SELF_COLOR;
}

function sanitizePeerInfo(raw: unknown): PlayerInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'number' || !Number.isFinite(obj.id)) return null;
  return {
    id: obj.id,
    name: typeof obj.name === 'string' ? sanitizePlayerName(obj.name) : `Driver-${obj.id}`,
    car: sanitizeF1Car(obj.car),
    color: sanitizeColor(obj.color),
  };
}

function sanitizeLobbyPlayer(raw: unknown): LobbyPlayer | null {
  const base = sanitizePeerInfo(raw);
  if (!base) return null;
  const obj = raw as Record<string, unknown>;
  return {
    ...base,
    ready: Boolean(obj.ready),
  };
}

function sanitizeGridAssignment(raw: unknown): GridAssignment | null {
  const base = sanitizePeerInfo(raw);
  if (!base) return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.slot !== 'number' || !Number.isFinite(obj.slot) ||
    typeof obj.x !== 'number' || !Number.isFinite(obj.x) ||
    typeof obj.z !== 'number' || !Number.isFinite(obj.z) ||
    typeof obj.heading !== 'number' || !Number.isFinite(obj.heading)
  ) {
    return null;
  }
  return {
    ...base,
    slot: obj.slot,
    x: obj.x,
    z: obj.z,
    heading: obj.heading,
  };
}

function sanitizeStanding(raw: unknown): RaceStanding | null {
  const base = sanitizePeerInfo(raw);
  if (!base) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.pos !== 'number' || !Number.isFinite(obj.pos)) return null;
  return {
    ...base,
    pos: obj.pos,
    checkpoint: typeof obj.checkpoint === 'number' && Number.isFinite(obj.checkpoint) ? obj.checkpoint : 0,
    progress: typeof obj.progress === 'number' && Number.isFinite(obj.progress) ? obj.progress : 0,
    finished: Boolean(obj.finished),
    finishMs: typeof obj.finishMs === 'number' && Number.isFinite(obj.finishMs) ? obj.finishMs : null,
    gapMs: typeof obj.gapMs === 'number' && Number.isFinite(obj.gapMs) ? obj.gapMs : null,
    dnf: Boolean(obj.dnf),
  };
}

function sanitizeLeaderboardEntry(raw: unknown): LeaderboardEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.lapMs !== 'number' || !Number.isFinite(obj.lapMs) ||
    typeof obj.finishedAt !== 'number' || !Number.isFinite(obj.finishedAt)
  ) {
    return null;
  }
  return {
    name: typeof obj.name === 'string' ? sanitizePlayerName(obj.name) : 'Driver',
    car: sanitizeF1Car(obj.car),
    lapMs: obj.lapMs,
    finishedAt: obj.finishedAt,
  };
}

export class MultiplayerClient {
  private room: string;
  private car: F1CarId;
  private name: string;
  private readonly configuredUrl: string | null | undefined;
  private pendingRaceId: string | undefined;
  private readonly callbacks: MultiplayerCallbacks;
  private readonly WebSocketCtor?: typeof WebSocket;

  private ws: WebSocket | null = null;
  private phase: RacePhase = 'offline';
  private selfId: number | null = null;
  private selfColor = DEFAULT_SELF_COLOR;
  private selfReady = false;
  private collisions = true;
  private smoothedPing = 0;

  private lobbyPlayers: LobbyPlayer[] = [];
  private readyCount = 0;
  private neededCount = 1;
  private launchingAt: number | null = null;

  private readonly peers = new Map<number, PlayerInfo>();
  private readonly hitCooldowns = new Map<number, number>();
  private lastStateSendMs = -Infinity;

  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private manualDisconnect = false;
  private resumeToken: string | null = null;
  private activeRaceId: string | null = null;
  private serverRestarting = false;
  private restartDelayHintMs: number | null = null;
  private resumingPhase: RacePhase | null = null;
  private linkLost = false;
  private unanswered = 0;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;

  // Preallocated scratch buffers for zero-GC snapshot decoding
  private readonly scratchState: CarNetState = createEmptyNetState();
  private readonly scratchTuple: number[] = new Array<number>(15).fill(0);

  constructor(options: MultiplayerOptions = {}) {
    this.room = normalizeRoomCode(options.room);
    this.car = sanitizeF1Car(options.car);
    this.name =
      options.name !== undefined ? sanitizePlayerName(options.name) : readSavedPlayerName();
    this.configuredUrl = options.url;
    this.pendingRaceId = options.raceId;
    this.callbacks = options.callbacks ?? {};
    this.WebSocketCtor = options.WebSocketCtor;
  }

  connect(): void {
    if (
      this.ws &&
      (this.ws.readyState === WS_CONNECTING || this.ws.readyState === WS_OPEN)
    ) {
      return;
    }

    this.manualDisconnect = false;
    this.reconnectAttempts = 0;
    this.clearReconnectTimer();
    this.openSocket();
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.clearConnectTimer();
    this.clearPingTimer();

    const socket = this.ws;
    this.ws = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // Ignore close errors on already-closed sockets
      }
    }

    this.resetSessionState();
    this.clearResumeState();
    this.linkLost = false;
    this.reconnectAttempts = 0;
    this.setPhase('offline');
    this.emitLobby();
  }

  setReady(ready: boolean): void {
    const next = Boolean(ready);
    this.selfReady = next;
    if (this.selfId !== null) {
      const selfEntry = this.lobbyPlayers.find((p) => p.id === this.selfId);
      if (selfEntry) {
        selfEntry.ready = next;
        this.readyCount = this.lobbyPlayers.reduce((acc, p) => acc + (p.ready ? 1 : 0), 0);
      }
    }
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.sendJson({ t: 'ready', ready: next });
    }
    this.emitLobby();
  }

  setCar(car: F1CarId): void {
    if (!isF1CarId(car) || car === this.car) return;
    this.car = car;
    if (this.selfId !== null) {
      const selfEntry = this.lobbyPlayers.find((p) => p.id === this.selfId);
      if (selfEntry) selfEntry.car = car;
    }
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.sendJson({ t: 'meta', car: this.car });
    }
    this.emitLobby();
  }

  setName(name: string): void {
    const clean = sanitizePlayerName(name);
    if (clean === this.name) return;
    this.name = clean;
    if (this.selfId !== null) {
      const selfEntry = this.lobbyPlayers.find((p) => p.id === this.selfId);
      if (selfEntry) selfEntry.name = clean;
    }
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.sendJson({ t: 'meta', name: this.name });
    }
    this.emitLobby();
  }

  setRoom(roomCode: string): void {
    const normalized = normalizeRoomCode(roomCode);
    if (normalized === this.room && this.phase === 'lobby' && this.ws?.readyState === WS_OPEN) {
      return;
    }

    this.room = normalized;
    this.pendingRaceId = undefined;
    this.clearResumeState();
    this.clearPeers();
    this.hitCooldowns.clear();
    this.lobbyPlayers = [];
    this.selfReady = false;
    this.readyCount = 0;
    this.neededCount = 1;
    this.launchingAt = null;
    this.lastStateSendMs = -Infinity;

    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.sendJoin();
    }
    this.emitLobby();
  }

  setCollisions(on: boolean): void {
    const next = Boolean(on);
    this.collisions = next;
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.sendJson({ t: 'cfg', collisions: next });
    }
    this.emitLobby();
  }

  /**
   * Leave an active countdown/race/results session and join a fresh open lobby.
   * Never attempts to rejoin a locked in-progress race.
   */
  leaveRaceToLobby(): void {
    this.pendingRaceId = undefined;
    this.clearResumeState();
    this.clearPeers();
    this.hitCooldowns.clear();
    this.lobbyPlayers = [];
    this.selfReady = false;
    this.readyCount = 0;
    this.neededCount = 1;
    this.launchingAt = null;
    this.lastStateSendMs = -Infinity;

    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.setPhase('connecting');
      this.sendJoin();
      return;
    }

    this.connect();
  }

  sendGridReady(): void {
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.sendJson({ t: 'grid_ready' });
    }
  }

  sendState(state: CarNetState, currentMs: number): void {
    if (!this.isConnected() || !this.ws || this.ws.readyState !== WS_OPEN) {
      return;
    }
    if (
      this.lastStateSendMs > -Infinity &&
      currentMs >= this.lastStateSendMs &&
      currentMs - this.lastStateSendMs < SEND_INTERVAL_MS
    ) {
      return;
    }
    this.lastStateSendMs = currentMs;
    this.sendJson({ t: 's', d: packState(state), ct: Math.round(currentMs) });
  }

  sendHit(
    targetId: number,
    ix: number,
    iy: number,
    iz: number,
    currentMs: number = nowMs(),
  ): void {
    if (
      !this.isConnected() ||
      !this.collisions ||
      !this.ws ||
      this.ws.readyState !== WS_OPEN
    ) {
      return;
    }
    if (
      typeof targetId !== 'number' ||
      !Number.isFinite(targetId) ||
      targetId === this.selfId
    ) {
      return;
    }
    if (!Number.isFinite(ix) || !Number.isFinite(iy) || !Number.isFinite(iz)) {
      return;
    }

    const lastHit = this.hitCooldowns.get(targetId);
    if (lastHit !== undefined && currentMs >= lastHit && currentMs - lastHit < HIT_COOLDOWN_MS) {
      return;
    }
    this.hitCooldowns.set(targetId, currentMs);

    const mag = Math.hypot(ix, iy, iz);
    if (mag > MAX_HIT_IMPULSE) {
      const scale = MAX_HIT_IMPULSE / mag;
      ix *= scale;
      iy *= scale;
      iz *= scale;
    }

    this.sendJson({
      t: 'hit',
      to: targetId,
      ix: round3(ix),
      iy: round3(iy),
      iz: round3(iz),
    });
  }

  getPhase(): RacePhase {
    return this.phase;
  }

  getLobbyState(): LobbyState {
    return {
      room: this.room,
      players: this.lobbyPlayers.map((p) => ({ ...p })),
      readyCount: this.readyCount,
      neededCount: this.neededCount,
      launchingAt: this.launchingAt,
      collisions: this.collisions,
      selfId: this.selfId,
      selfColor: this.selfColor,
      selfName: this.name,
      selfCar: this.car,
      selfReady: this.selfReady,
      pingMs: Math.round(this.smoothedPing),
    };
  }

  getInviteUrl(loc?: InviteLocationLike): string {
    const source: InviteLocationLike | undefined =
      loc ??
      (typeof window !== 'undefined' && window.location ? window.location : undefined);

    let origin = 'https://localhost';
    let pathname = '/';
    let search = '';

    if (source?.origin) {
      origin = source.origin;
      pathname = source.pathname ?? '/';
      search = source.search ?? '';
    } else if (source?.href) {
      try {
        const parsed = new URL(source.href);
        origin = parsed.origin;
        pathname = parsed.pathname;
        search = parsed.search;
      } catch {
        // Fallback to default origin/pathname
      }
    }

    const params = new URLSearchParams(search);
    params.delete('solo');
    params.set('map', 'spa');
    if (this.room !== 'public') {
      params.set('room', this.room);
    } else {
      params.delete('room');
    }

    const qs = params.toString();
    return qs ? `${origin}${pathname}?${qs}` : `${origin}${pathname}`;
  }

  private isConnected(): boolean {
    return (
      this.phase === 'lobby' ||
      this.phase === 'loading' ||
      this.phase === 'countdown' ||
      this.phase === 'racing' ||
      this.phase === 'results'
    );
  }

  private setPhase(next: RacePhase): void {
    if (this.phase === next) return;
    this.phase = next;
    this.callbacks.onPhase?.(next);
  }

  private resolveTargetUrl(): string | null {
    if (this.configuredUrl === null) return null;
    if (typeof this.configuredUrl === 'string') {
      return this.configuredUrl.length > 0 ? this.configuredUrl : null;
    }
    return resolveMultiplayerUrl();
  }

  private resolveWebSocketCtor(): typeof WebSocket | undefined {
    if (this.WebSocketCtor) return this.WebSocketCtor;
    return typeof WebSocket !== 'undefined' ? WebSocket : undefined;
  }

  private openSocket(preserveSession = false): void {
    const targetUrl = this.resolveTargetUrl();
    const Ctor = this.resolveWebSocketCtor();
    if (!targetUrl || !Ctor) {
      this.clearResumeState();
      this.setPhase('offline');
      this.emitLobby();
      return;
    }

    if (!preserveSession) {
      this.setPhase('connecting');
    }

    let ws: WebSocket;
    try {
      ws = new Ctor(targetUrl);
    } catch {
      this.handleDisconnect();
      return;
    }

    this.ws = ws;
    this.unanswered = 0;
    if (preserveSession) {
      this.clearConnectTimer();
      this.connectTimer = setTimeout(() => {
        if (this.ws === ws && ws.readyState === WS_CONNECTING) this.abandon(ws);
      }, CONNECT_TIMEOUT_MS);
    }

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.clearConnectTimer();
      // Getting back into a race has only worked once the server says so
      if (!this.resumingPhase) this.reconnectAttempts = 0;
      this.lastStateSendMs = -Infinity;
      if (this.resumeToken && this.resumingPhase) {
        this.sendResume();
      } else {
        this.sendJoin();
      }
      this.startPingTimer();
    };

    ws.onmessage = (event: MessageEvent) => {
      if (this.ws !== ws) return;
      this.unanswered = 0;
      if (typeof event.data !== 'string') return;
      let msg: unknown;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      this.handleMessage(msg as Record<string, unknown>);
    };

    ws.onerror = () => {
      // Silent: onclose drives bounded reconnect backoff cleanly without console spam
    };

    ws.onclose = (ev: CloseEvent) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (ev && typeof ev.code === 'number' && ev.code === GRACEFUL_RESTART_CLOSE_CODE) {
        this.serverRestarting = true;
        if (!this.resumingPhase && this.isConnected()) {
          this.resumingPhase = this.phase;
        }
      }
      this.handleDisconnect();
    };
  }

  private handleDisconnect(): void {
    this.clearPingTimer();

    if (this.manualDisconnect) {
      this.resetSessionState();
      this.clearResumeState();
      this.setPhase('offline');
      this.emitLobby();
      return;
    }

    // In a race the server keeps the seat for a while: rivals and race stay as they are while the line is mended.
    // The same goes for a server that restarts, there also in the lobby.
    if (this.resumeToken && !this.resumingPhase && this.isRacing()) this.resumingPhase = this.phase;
    if (this.resumeToken && this.resumingPhase) {
      if (this.isRacing() && !this.linkLost) {
        this.linkLost = true;
        this.callbacks.onLinkState?.('lost');
      }
      const delays = this.serverRestarting ? RESTART_RECONNECT_DELAYS_MS : RACE_RECONNECT_DELAYS_MS;
      if (this.reconnectAttempts < delays.length) {
        const delay =
          this.reconnectAttempts === 0 && this.restartDelayHintMs !== null
            ? this.restartDelayHintMs
            : delays[this.reconnectAttempts];
        this.reconnectAttempts++;
        this.clearReconnectTimer();
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          if (!this.manualDisconnect) {
            this.openSocket(true);
          }
        }, delay);
        return;
      }
      this.clearResumeState();
      this.resetSessionState();
      this.setPhase('offline');
      this.emitLobby();
      this.giveUpLink();
      return;
    }

    this.resetSessionState();
    this.clearResumeState();

    if (this.reconnectAttempts < RECONNECT_DELAYS_MS.length) {
      const delay = RECONNECT_DELAYS_MS[this.reconnectAttempts++];
      this.setPhase('connecting');
      this.clearReconnectTimer();
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.manualDisconnect) {
          this.openSocket();
        }
      }, delay);
    } else {
      this.setPhase('offline');
      this.emitLobby();
    }
  }

  private isRacing(): boolean {
    return this.isConnected() && this.phase !== 'lobby';
  }

  /** Drop a line that nobody has closed but that no longer carries anything */
  private abandon(ws: WebSocket): void {
    this.ws = null;
    try {
      // Any code but a goodbye: should it still get there, the server keeps the seat
      ws.close(LINE_DEAD_CLOSE_CODE);
    } catch {
      // Already closed
    }
    this.handleDisconnect();
  }

  private giveUpLink(): void {
    if (!this.linkLost) return;
    this.linkLost = false;
    this.callbacks.onLinkState?.('failed');
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private clearResumeState(): void {
    this.resumeToken = null;
    this.activeRaceId = null;
    this.serverRestarting = false;
    this.restartDelayHintMs = null;
    this.resumingPhase = null;
  }

  private resetSessionState(): void {
    this.clearPeers();
    this.hitCooldowns.clear();
    this.lobbyPlayers = [];
    this.selfId = null;
    this.selfReady = false;
    this.readyCount = 0;
    this.neededCount = 1;
    this.launchingAt = null;
    this.smoothedPing = 0;
    this.lastStateSendMs = -Infinity;
  }

  private handleMessage(msg: Record<string, unknown>): void {
    switch (msg.t) {
      case 'welcome':
        this.handleWelcome(msg);
        break;
      case 'server_restarting':
        this.handleServerRestarting(msg);
        break;
      case 'resumed':
        this.handleResumed(msg);
        break;
      case 'resume_failed':
        this.handleResumeFailed(msg);
        break;
      case 'lobby':
        this.handleLobby(msg);
        break;
      case 'locked':
        this.handleLocked(msg);
        break;
      case 'race_loading':
        this.handleRaceLoading(msg);
        break;
      case 'grid_ready_status':
        this.handleGridReadyStatus(msg);
        break;
      case 'race_countdown':
        this.handleRaceCountdown(msg);
        break;
      case 'lights':
        this.handleLights(msg);
        break;
      case 'race_go':
        this.handleRaceGo(msg);
        break;
      case 'standings':
        this.handleStandings(msg);
        break;
      case 'racer_finished':
        this.handleRacerFinished(msg);
        break;
      case 'cutoff':
        this.handleCutoff(msg);
        break;
      case 'race_results':
        this.handleRaceResults(msg);
        break;
      case 'join':
        this.handlePeerJoin(msg);
        break;
      case 'leave':
        this.handlePeerLeave(msg);
        break;
      case 'meta':
        this.handlePeerMeta(msg);
        break;
      case 'cfg':
        this.handleCfg(msg);
        break;
      case 'snap':
        this.handleSnap(msg);
        break;
      case 'hit':
        this.handleHit(msg);
        break;
      case 'pong':
        this.handlePong(msg);
        break;
      case 'error':
        this.handleError(msg);
        break;
      default:
        break;
    }
  }

  private handleWelcome(msg: Record<string, unknown>): void {
    if (typeof msg.id !== 'number' || !Number.isFinite(msg.id)) return;

    this.clearPeers();
    this.hitCooldowns.clear();
    this.lastStateSendMs = -Infinity;

    const prevCollisions = this.collisions;
    this.selfId = msg.id;
    this.selfColor = sanitizeColor(msg.color);
    this.selfReady = false;
    this.activeRaceId = null;
    if (typeof msg.resumeToken === 'string' && msg.resumeToken.length > 0) {
      this.resumeToken = msg.resumeToken;
    }
    if (typeof msg.room === 'string') {
      this.room = normalizeRoomCode(msg.room);
    }
    if (msg.collisions !== undefined) {
      this.collisions = Boolean(msg.collisions);
    }

    const arrival = nowMs();
    if (Array.isArray(msg.players)) {
      const nextLobbyPlayers: LobbyPlayer[] = [];
      for (const rawPeer of msg.players) {
        const lobbyPeer = sanitizeLobbyPlayer(rawPeer);
        if (!lobbyPeer) continue;
        nextLobbyPlayers.push(lobbyPeer);
        if (lobbyPeer.id === this.selfId) {
          this.selfReady = lobbyPeer.ready;
          this.selfColor = lobbyPeer.color;
          continue;
        }
        const info: PlayerInfo = {
          id: lobbyPeer.id,
          name: lobbyPeer.name,
          car: lobbyPeer.car,
          color: lobbyPeer.color,
        };
        this.peers.set(info.id, info);
        this.callbacks.onPeerJoin?.(info);

        const initialTuple = (rawPeer as Record<string, unknown>).d;
        if (Array.isArray(initialTuple) && initialTuple.length === 15) {
          const decoded = unpackState(arrival, initialTuple, this.scratchState);
          if (decoded) {
            this.callbacks.onPeerState?.(info.id, decoded, arrival);
          }
        }
      }
      if (!nextLobbyPlayers.some((p) => p.id === this.selfId)) {
        nextLobbyPlayers.unshift({
          id: this.selfId,
          name: this.name,
          car: this.car,
          color: this.selfColor,
          ready: this.selfReady,
        });
      }
      this.lobbyPlayers = nextLobbyPlayers;
      this.readyCount = nextLobbyPlayers.reduce((acc, p) => acc + (p.ready ? 1 : 0), 0);
      this.neededCount = Math.max(1, Math.ceil(nextLobbyPlayers.length * 0.5));
    }

    this.setPhase('lobby');
    if (this.collisions !== prevCollisions) {
      this.callbacks.onCollisionsChange?.(this.collisions);
    }
    this.emitLobby();
  }

  private handleLobby(msg: Record<string, unknown>): void {
    if (typeof msg.selfId === 'number' && Number.isFinite(msg.selfId)) {
      this.selfId = msg.selfId;
    }
    if (typeof msg.room === 'string') {
      this.room = normalizeRoomCode(msg.room);
    }

    const prevCollisions = this.collisions;
    if (msg.collisions !== undefined) {
      this.collisions = Boolean(msg.collisions);
    }

    this.launchingAt =
      typeof msg.launchingAt === 'number' && Number.isFinite(msg.launchingAt)
        ? msg.launchingAt
        : null;

    const parsedPlayers: LobbyPlayer[] = [];
    if (Array.isArray(msg.players)) {
      for (const raw of msg.players) {
        const player = sanitizeLobbyPlayer(raw);
        if (!player) continue;
        parsedPlayers.push(player);
        if (player.id === this.selfId) {
          this.selfReady = player.ready;
          this.selfColor = player.color;
          this.name = player.name;
          this.car = player.car;
        }
      }
    }

    this.lobbyPlayers = parsedPlayers;
    this.readyCount =
      typeof msg.readyCount === 'number' && Number.isFinite(msg.readyCount)
        ? msg.readyCount
        : parsedPlayers.reduce((acc, p) => acc + (p.ready ? 1 : 0), 0);
    this.neededCount =
      typeof msg.neededCount === 'number' && Number.isFinite(msg.neededCount)
        ? msg.neededCount
        : Math.max(1, Math.ceil(parsedPlayers.length * 0.5));

    this.syncPeers(parsedPlayers);
    this.setPhase('lobby');

    if (this.collisions !== prevCollisions) {
      this.callbacks.onCollisionsChange?.(this.collisions);
    }
    this.emitLobby();
  }

  private handleLocked(msg: Record<string, unknown>): void {
    const reason = typeof msg.reason === 'string' && msg.reason.length > 0
      ? msg.reason
      : 'race_in_progress';
    this.callbacks.onLocked?.(reason);
  }

  private handleRaceLoading(msg: Record<string, unknown>): void {
    const raceId = typeof msg.raceId === 'string' ? msg.raceId : '';
    if (raceId) this.activeRaceId = raceId;

    const prevCollisions = this.collisions;
    if (msg.collisions !== undefined) {
      this.collisions = Boolean(msg.collisions);
    }

    const grid: GridAssignment[] = [];
    if (Array.isArray(msg.grid)) {
      for (const raw of msg.grid) {
        const slot = sanitizeGridAssignment(raw);
        if (slot) grid.push(slot);
      }
    }

    const readyCount =
      typeof msg.readyCount === 'number' && Number.isFinite(msg.readyCount)
        ? msg.readyCount
        : 0;
    const totalCount =
      typeof msg.totalCount === 'number' && Number.isFinite(msg.totalCount)
        ? msg.totalCount
        : grid.length;

    this.syncPeers(grid);
    this.launchingAt = null;
    this.lastStateSendMs = -Infinity;
    this.setPhase('loading');

    if (this.collisions !== prevCollisions) {
      this.callbacks.onCollisionsChange?.(this.collisions);
    }

    this.callbacks.onLoading?.({
      raceId,
      grid,
      collisions: this.collisions,
      selfId: this.selfId ?? 0,
      readyCount,
      totalCount,
    });
  }

  private handleGridReadyStatus(msg: Record<string, unknown>): void {
    if (
      typeof msg.readyCount !== 'number' || !Number.isFinite(msg.readyCount) ||
      typeof msg.totalCount !== 'number' || !Number.isFinite(msg.totalCount)
    ) {
      return;
    }

    this.callbacks.onGridReadyStatus?.({
      readyCount: msg.readyCount,
      totalCount: msg.totalCount,
    });
  }

  private handleRaceCountdown(msg: Record<string, unknown>): void {
    const raceId = typeof msg.raceId === 'string' ? msg.raceId : '';
    if (raceId) this.activeRaceId = raceId;
    const lights = typeof msg.lights === 'number' && Number.isFinite(msg.lights) ? msg.lights : 0;
    const preStartMs =
      typeof msg.preStartMs === 'number' && Number.isFinite(msg.preStartMs)
        ? Math.max(0, msg.preStartMs)
        : 0;

    const prevCollisions = this.collisions;
    if (msg.collisions !== undefined) {
      this.collisions = Boolean(msg.collisions);
    }

    const grid: GridAssignment[] = [];
    if (Array.isArray(msg.grid)) {
      for (const raw of msg.grid) {
        const slot = sanitizeGridAssignment(raw);
        if (slot) grid.push(slot);
      }
    }

    this.syncPeers(grid);
    this.launchingAt = null;
    this.lastStateSendMs = -Infinity;
    this.setPhase('countdown');

    if (this.collisions !== prevCollisions) {
      this.callbacks.onCollisionsChange?.(this.collisions);
    }

    this.callbacks.onCountdown?.({
      raceId,
      grid,
      lights,
      preStartMs,
      collisions: this.collisions,
      selfId: this.selfId ?? 0,
    });
  }

  private handleLights(msg: Record<string, unknown>): void {
    if (typeof msg.lights !== 'number' || !Number.isFinite(msg.lights)) return;
    this.callbacks.onLights?.(msg.lights);
  }

  private handleRaceGo(msg: Record<string, unknown>): void {
    const raceStartAt =
      typeof msg.raceStartAt === 'number' && Number.isFinite(msg.raceStartAt)
        ? msg.raceStartAt
        : Date.now();
    this.lastStateSendMs = -Infinity;
    this.setPhase('racing');
    this.callbacks.onRaceGo?.(raceStartAt);
  }

  private handleStandings(msg: Record<string, unknown>): void {
    const raceMs = typeof msg.raceMs === 'number' && Number.isFinite(msg.raceMs) ? msg.raceMs : 0;
    const cutoffAt =
      typeof msg.cutoffAt === 'number' && Number.isFinite(msg.cutoffAt) ? msg.cutoffAt : null;

    const list: RaceStanding[] = [];
    if (Array.isArray(msg.list)) {
      for (const raw of msg.list) {
        const row = sanitizeStanding(raw);
        if (row) list.push(row);
      }
    }

    this.callbacks.onStandings?.({ raceMs, cutoffAt, list });
  }

  private handleRacerFinished(msg: Record<string, unknown>): void {
    if (
      typeof msg.id !== 'number' || !Number.isFinite(msg.id) ||
      typeof msg.position !== 'number' || !Number.isFinite(msg.position) ||
      typeof msg.finishMs !== 'number' || !Number.isFinite(msg.finishMs)
    ) {
      return;
    }

    this.callbacks.onRacerFinished?.({
      id: msg.id,
      name: typeof msg.name === 'string' ? sanitizePlayerName(msg.name) : `Driver-${msg.id}`,
      car: sanitizeF1Car(msg.car),
      position: msg.position,
      finishMs: msg.finishMs,
    });
  }

  private handleCutoff(msg: Record<string, unknown>): void {
    if (
      typeof msg.winnerId !== 'number' || !Number.isFinite(msg.winnerId) ||
      typeof msg.winnerMs !== 'number' || !Number.isFinite(msg.winnerMs) ||
      typeof msg.cutoffAt !== 'number' || !Number.isFinite(msg.cutoffAt)
    ) {
      return;
    }

    this.callbacks.onCutoff?.({
      winnerId: msg.winnerId,
      winnerName:
        typeof msg.winnerName === 'string'
          ? sanitizePlayerName(msg.winnerName)
          : `Driver-${msg.winnerId}`,
      winnerCar: sanitizeF1Car(msg.winnerCar),
      winnerMs: msg.winnerMs,
      cutoffAt: msg.cutoffAt,
    });
  }

  private handleRaceResults(msg: Record<string, unknown>): void {
    const winnerId =
      typeof msg.winnerId === 'number' && Number.isFinite(msg.winnerId) ? msg.winnerId : null;

    const standings: RaceStanding[] = [];
    if (Array.isArray(msg.standings)) {
      for (const raw of msg.standings) {
        const row = sanitizeStanding(raw);
        if (row) standings.push(row);
      }
    }

    const leaderboard: LeaderboardEntry[] = [];
    if (Array.isArray(msg.leaderboard)) {
      for (const raw of msg.leaderboard) {
        const entry = sanitizeLeaderboardEntry(raw);
        if (entry) leaderboard.push(entry);
      }
    }

    this.setPhase('results');
    this.callbacks.onResults?.({ winnerId, standings, leaderboard });
  }

  private handlePeerJoin(msg: Record<string, unknown>): void {
    const peer = sanitizePeerInfo(msg.player);
    if (!peer || peer.id === this.selfId) return;
    const existed = this.peers.has(peer.id);
    this.peers.set(peer.id, peer);
    if (!existed) {
      this.callbacks.onPeerJoin?.(peer);
    }
  }

  private handlePeerLeave(msg: Record<string, unknown>): void {
    if (typeof msg.id !== 'number' || !Number.isFinite(msg.id)) return;
    const removedPeer = this.peers.delete(msg.id);
    this.hitCooldowns.delete(msg.id);

    const idx = this.lobbyPlayers.findIndex((p) => p.id === msg.id);
    if (idx !== -1) {
      this.lobbyPlayers.splice(idx, 1);
      this.readyCount = this.lobbyPlayers.reduce((acc, p) => acc + (p.ready ? 1 : 0), 0);
      this.neededCount = Math.max(1, Math.ceil(this.lobbyPlayers.length * 0.5));
    }

    if (removedPeer) {
      this.callbacks.onPeerLeave?.(msg.id);
    }
    if (this.phase === 'lobby' && (removedPeer || idx !== -1)) {
      this.emitLobby();
    }
  }

  private handlePeerMeta(msg: Record<string, unknown>): void {
    if (typeof msg.id !== 'number' || !Number.isFinite(msg.id)) return;
    const existing = this.peers.get(msg.id);
    if (!existing) return;

    const updated: PlayerInfo = {
      id: existing.id,
      name: typeof msg.name === 'string' ? sanitizePlayerName(msg.name) : existing.name,
      car: isF1CarId(msg.car) ? msg.car : existing.car,
      color: existing.color,
    };
    this.peers.set(existing.id, updated);

    const lobbyEntry = this.lobbyPlayers.find((p) => p.id === existing.id);
    if (lobbyEntry) {
      lobbyEntry.name = updated.name;
      lobbyEntry.car = updated.car;
    }

    this.callbacks.onPeerMeta?.(updated);
    if (this.phase === 'lobby') {
      this.emitLobby();
    }
  }

  private handleCfg(msg: Record<string, unknown>): void {
    this.collisions = Boolean(msg.collisions);
    this.callbacks.onCollisionsChange?.(this.collisions);
    if (this.phase === 'lobby') {
      this.emitLobby();
    }
  }

  private handleServerRestarting(msg: Record<string, unknown>): void {
    this.serverRestarting = true;
    const hint =
      typeof msg.reconnectMs === 'number' && Number.isFinite(msg.reconnectMs)
        ? Math.max(100, Math.min(3000, msg.reconnectMs))
        : 300;
    this.restartDelayHintMs = hint;
    if (!this.resumingPhase && this.isConnected()) {
      this.resumingPhase = this.phase;
    }
  }

  private handleResumed(msg: Record<string, unknown>): void {
    if (typeof msg.id !== 'number' || !Number.isFinite(msg.id)) return;

    this.serverRestarting = false;
    this.restartDelayHintMs = null;
    this.resumingPhase = null;
    this.reconnectAttempts = 0;
    this.lastStateSendMs = -Infinity;

    const prevCollisions = this.collisions;
    this.selfId = msg.id;
    this.selfColor = sanitizeColor(msg.color);
    if (typeof msg.resumeToken === 'string' && msg.resumeToken.length > 0) {
      this.resumeToken = msg.resumeToken;
    }
    if (typeof msg.room === 'string') {
      this.room = normalizeRoomCode(msg.room);
    }
    this.activeRaceId =
      typeof msg.raceId === 'string' && msg.raceId.length > 0 ? msg.raceId : null;
    if (msg.collisions !== undefined) {
      this.collisions = Boolean(msg.collisions);
    }

    const rawPhase = typeof msg.phase === 'string' ? msg.phase : 'lobby';
    const nextPhase: RacePhase =
      rawPhase === 'lobby' ||
      rawPhase === 'loading' ||
      rawPhase === 'countdown' ||
      rawPhase === 'racing' ||
      rawPhase === 'results'
        ? rawPhase
        : 'lobby';

    const arrival = nowMs();
    const parsedPlayers: LobbyPlayer[] = [];
    const peerTuples: { id: number; d: number[] }[] = [];
    if (Array.isArray(msg.players)) {
      for (const raw of msg.players) {
        const player = sanitizeLobbyPlayer(raw);
        if (!player) continue;
        parsedPlayers.push(player);
        if (player.id === this.selfId) {
          this.selfReady = player.ready;
          this.selfColor = player.color;
          this.name = player.name;
          this.car = player.car;
        } else {
          const tup = (raw as Record<string, unknown>).d;
          if (Array.isArray(tup) && tup.length === 15) {
            peerTuples.push({ id: player.id, d: tup as number[] });
          }
        }
      }
    }

    this.syncPeers(parsedPlayers);
    for (const entry of peerTuples) {
      const decoded = unpackState(arrival, entry.d, this.scratchState);
      if (decoded) {
        this.callbacks.onPeerState?.(entry.id, decoded, arrival);
      }
    }

    if (nextPhase === 'lobby') {
      this.lobbyPlayers = parsedPlayers;
      this.readyCount =
        typeof msg.readyCount === 'number' && Number.isFinite(msg.readyCount)
          ? msg.readyCount
          : parsedPlayers.reduce((acc, p) => acc + (p.ready ? 1 : 0), 0);
      this.neededCount =
        typeof msg.neededCount === 'number' && Number.isFinite(msg.neededCount)
          ? msg.neededCount
          : Math.max(1, Math.ceil(parsedPlayers.length * 0.5));
      this.launchingAt =
        typeof msg.launchingAt === 'number' && Number.isFinite(msg.launchingAt)
          ? msg.launchingAt
          : null;
    }

    const grid: GridAssignment[] = [];
    if (Array.isArray(msg.grid)) {
      for (const raw of msg.grid) {
        const slot = sanitizeGridAssignment(raw);
        if (slot) grid.push(slot);
      }
    }

    const standings: RaceStanding[] = [];
    if (Array.isArray(msg.standings)) {
      for (const raw of msg.standings) {
        const row = sanitizeStanding(raw);
        if (row) standings.push(row);
      }
    }

    let cutoff: CutoffInfo | null = null;
    const cutoffAt =
      typeof msg.cutoffAt === 'number' && Number.isFinite(msg.cutoffAt)
        ? msg.cutoffAt
        : null;
    if (
      cutoffAt !== null &&
      typeof msg.winnerId === 'number' &&
      Number.isFinite(msg.winnerId) &&
      typeof msg.winnerMs === 'number' &&
      Number.isFinite(msg.winnerMs)
    ) {
      cutoff = {
        winnerId: msg.winnerId,
        winnerName:
          typeof msg.winnerName === 'string'
            ? sanitizePlayerName(msg.winnerName)
            : `Driver-${msg.winnerId}`,
        winnerCar: sanitizeF1Car(msg.winnerCar),
        winnerMs: msg.winnerMs,
        cutoffAt,
      };
    }

    let selfFinished: RacerFinishedInfo | null = null;
    if (msg.selfFinished && typeof msg.selfFinished === 'object') {
      const sf = msg.selfFinished as Record<string, unknown>;
      if (
        typeof sf.id === 'number' &&
        typeof sf.position === 'number' &&
        typeof sf.finishMs === 'number'
      ) {
        selfFinished = {
          id: sf.id,
          name: typeof sf.name === 'string' ? sanitizePlayerName(sf.name) : `Driver-${sf.id}`,
          car: sanitizeF1Car(sf.car),
          position: sf.position,
          finishMs: sf.finishMs,
        };
      }
    }

    let results: RaceResults | null = null;
    if (msg.results && typeof msg.results === 'object') {
      const resObj = msg.results as Record<string, unknown>;
      const resStandings: RaceStanding[] = [];
      if (Array.isArray(resObj.standings)) {
        for (const raw of resObj.standings) {
          const row = sanitizeStanding(raw);
          if (row) resStandings.push(row);
        }
      }
      const leaderboard: LeaderboardEntry[] = [];
      if (Array.isArray(resObj.leaderboard)) {
        for (const raw of resObj.leaderboard) {
          const entry = sanitizeLeaderboardEntry(raw);
          if (entry) leaderboard.push(entry);
        }
      }
      results = {
        winnerId:
          typeof resObj.winnerId === 'number' && Number.isFinite(resObj.winnerId)
            ? resObj.winnerId
            : null,
        standings: resStandings,
        leaderboard,
      };
    }

    this.setPhase(nextPhase);
    if (this.collisions !== prevCollisions) {
      this.callbacks.onCollisionsChange?.(this.collisions);
    }

    if (nextPhase === 'lobby') {
      this.emitLobby();
    }

    this.callbacks.onResumed?.({
      phase: nextPhase,
      id: this.selfId,
      room: this.room,
      raceId: this.activeRaceId,
      collisions: this.collisions,
      grid,
      lights: typeof msg.lights === 'number' && Number.isFinite(msg.lights) ? msg.lights : 0,
      preStartMs:
        typeof msg.preStartMs === 'number' && Number.isFinite(msg.preStartMs)
          ? Math.max(0, msg.preStartMs)
          : 0,
      readyCount:
        typeof msg.readyCount === 'number' && Number.isFinite(msg.readyCount)
          ? msg.readyCount
          : this.readyCount,
      totalCount:
        typeof msg.totalCount === 'number' && Number.isFinite(msg.totalCount)
          ? msg.totalCount
          : parsedPlayers.length,
      raceStartAt:
        typeof msg.raceStartAt === 'number' && Number.isFinite(msg.raceStartAt)
          ? msg.raceStartAt
          : null,
      raceMs:
        typeof msg.raceMs === 'number' && Number.isFinite(msg.raceMs) ? msg.raceMs : 0,
      cutoffAt,
      cutoff,
      standings,
      selfFinished,
      results,
    });
    if (this.linkLost) {
      this.linkLost = false;
      this.callbacks.onLinkState?.('restored');
    }
  }

  private handleResumeFailed(msg: Record<string, unknown>): void {
    const reason =
      typeof msg.reason === 'string' && msg.reason.length > 0
        ? msg.reason
        : 'session_expired';
    const prevPhase = this.resumingPhase;
    this.clearResumeState();
    if (!prevPhase || prevPhase === 'lobby') {
      this.sendJoin();
      return;
    }
    // The seat is gone. The race can only be left, not joined again.
    this.disconnect();
    this.callbacks.onResumeFailed?.(reason);
    this.linkLost = true;
    this.giveUpLink();
  }

  private handleSnap(msg: Record<string, unknown>): void {
    if (!Array.isArray(msg.p)) return;
    const arrival = nowMs();
    const ctArr = Array.isArray(msg.ct) ? msg.ct : null;
    const serverTime =
      typeof msg.st === 'number' && Number.isFinite(msg.st) ? msg.st : undefined;

    for (let i = 0; i < msg.p.length; i++) {
      const row = msg.p[i];
      if (!Array.isArray(row) || row.length !== 16) continue;
      const peerId = row[0];
      if (typeof peerId !== 'number' || !Number.isFinite(peerId) || peerId === this.selfId) {
        continue;
      }
      for (let j = 0; j < 15; j++) {
        this.scratchTuple[j] = row[j + 1] as number;
      }
      const rawCt = ctArr ? ctArr[i] : undefined;
      const sourceTimeMs =
        typeof rawCt === 'number' && Number.isFinite(rawCt) ? rawCt : serverTime;
      const decoded = unpackState(arrival, this.scratchTuple, this.scratchState);
      if (decoded) {
        this.callbacks.onPeerState?.(peerId, decoded, arrival, sourceTimeMs);
      }
    }
  }

  private handleHit(msg: Record<string, unknown>): void {
    if (!this.collisions) return;
    const from = msg.from;
    let ix = msg.ix;
    let iy = msg.iy;
    let iz = msg.iz;
    if (
      typeof from !== 'number' || !Number.isFinite(from) ||
      typeof ix !== 'number' || !Number.isFinite(ix) ||
      typeof iy !== 'number' || !Number.isFinite(iy) ||
      typeof iz !== 'number' || !Number.isFinite(iz)
    ) {
      return;
    }

    const mag = Math.hypot(ix, iy, iz);
    if (mag > MAX_HIT_IMPULSE) {
      const scale = MAX_HIT_IMPULSE / mag;
      ix *= scale;
      iy *= scale;
      iz *= scale;
    }

    this.callbacks.onHit?.({ from, ix, iy, iz });
  }

  private handlePong(msg: Record<string, unknown>): void {
    if (typeof msg.ts !== 'number' || !Number.isFinite(msg.ts)) return;
    const rtt = Math.max(0, nowMs() - msg.ts);
    if (this.smoothedPing <= 0) {
      this.smoothedPing = rtt;
    } else {
      this.smoothedPing = this.smoothedPing * 0.7 + rtt * 0.3;
    }
    if (this.phase === 'lobby') {
      this.emitLobby();
    }
  }

  private handleError(_msg: Record<string, unknown>): void {
    // Handled gracefully without console spam
  }

  private syncPeers(entries: readonly PlayerInfo[]): void {
    const incomingIds = new Set<number>();

    for (const entry of entries) {
      if (entry.id === this.selfId) continue;
      incomingIds.add(entry.id);
      const info: PlayerInfo = {
        id: entry.id,
        name: entry.name,
        car: entry.car,
        color: entry.color,
      };
      const existing = this.peers.get(info.id);
      if (!existing) {
        this.peers.set(info.id, info);
        this.callbacks.onPeerJoin?.(info);
      } else if (
        existing.name !== info.name ||
        existing.car !== info.car ||
        existing.color !== info.color
      ) {
        this.peers.set(info.id, info);
        this.callbacks.onPeerMeta?.(info);
      }
    }

    for (const id of Array.from(this.peers.keys())) {
      if (!incomingIds.has(id)) {
        this.peers.delete(id);
        this.hitCooldowns.delete(id);
        this.callbacks.onPeerLeave?.(id);
      }
    }
  }

  private sendResume(): void {
    if (!this.resumeToken) {
      this.sendJoin();
      return;
    }
    const payload: Record<string, unknown> = {
      t: 'resume',
      token: this.resumeToken,
      room: this.room,
      car: this.car,
      name: this.name,
    };
    if (this.activeRaceId) {
      payload.raceId = this.activeRaceId;
    }
    this.sendJson(payload);
  }

  private sendJoin(): void {
    const payload: Record<string, unknown> = {
      t: 'join',
      room: this.room,
      car: this.car,
      name: this.name,
    };
    if (this.pendingRaceId) {
      payload.raceId = this.pendingRaceId;
      this.pendingRaceId = undefined;
    }
    this.sendJson(payload);
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WS_OPEN) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      // Socket closed mid-send; onclose will handle transition
    }
  }

  private startPingTimer(): void {
    this.clearPingTimer();
    this.pingTimer = setInterval(() => {
      const { ws } = this;
      if (!ws || ws.readyState !== WS_OPEN) return;
      if (this.unanswered >= PINGS_UNANSWERED) {
        this.abandon(ws);
        return;
      }
      this.unanswered++;
      this.sendJson({ t: 'ping', ts: nowMs() });
    }, PING_INTERVAL_MS);
  }

  private clearPingTimer(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearPeers(): void {
    if (this.peers.size === 0) return;
    const ids = Array.from(this.peers.keys());
    this.peers.clear();
    for (const id of ids) {
      this.callbacks.onPeerLeave?.(id);
    }
  }

  private emitLobby(): void {
    this.callbacks.onLobby?.(this.getLobbyState());
  }
}
