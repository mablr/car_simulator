import { clamp } from '../physics/util';
import { connectAnyBroker, type MqttClient } from './mqtt';

export interface WheelInput {
  steer: number;
  gas: number;
  brake: number;
  handbrake: number;
  active: boolean;
}

export interface WheelTelemetry {
  speed: number;
  rpm: number;
  redline: number;
  limiter: number;
  gear: string;
  auto: boolean;
  car: string;
  ping?: number;
}

export type WheelHostStatus =
  | { state: 'connecting' }
  | { state: 'waiting'; url: string; room: string; brokerIdx: number }
  | { state: 'connected'; mode: 'relay' | 'direct'; rttMs: number }
  | { state: 'error'; message: string }
  | { state: 'closed' };

export type WheelPhoneStatus =
  | { state: 'connecting' }
  | { state: 'waiting'; reason?: string }
  | { state: 'connected'; mode: 'relay' | 'direct'; rttMs: number }
  | { state: 'disconnected'; reason?: string };

export const WHEEL_SESSION_KEY = 'car-simulator-wheel-session';

export interface SavedWheelSession {
  room: string;
  brokerIdx: number;
  paired: boolean;
}

export function saveWheelSession(session: SavedWheelSession): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(WHEEL_SESSION_KEY, JSON.stringify(session));
    }
  } catch {
    /* private window or storage disabled */
  }
}

export function loadWheelSession(): SavedWheelSession | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(WHEEL_SESSION_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw) as Partial<SavedWheelSession> | null;
    if (
      !obj ||
      typeof obj !== 'object' ||
      typeof obj.room !== 'string' ||
      !/^[a-z0-9]{4,16}$/i.test(obj.room) ||
      typeof obj.brokerIdx !== 'number' ||
      !Number.isInteger(obj.brokerIdx) ||
      obj.brokerIdx < 0 ||
      typeof obj.paired !== 'boolean'
    ) {
      return null;
    }
    return { room: obj.room, brokerIdx: obj.brokerIdx, paired: obj.paired };
  } catch {
    return null;
  }
}

export function clearWheelSession(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(WHEEL_SESSION_KEY);
    }
  } catch {
    /* ignore */
  }
}

export type BrokerConnector = (
  preferredIdx?: number,
) => Promise<{ client: Pick<MqttClient, 'onMessage' | 'onClose' | 'connected' | 'bufferedAmount' | 'subscribe' | 'publish' | 'close'>; brokerIdx: number }>;

type SignalingClient = Pick<MqttClient, 'onMessage' | 'onClose' | 'connected' | 'bufferedAmount' | 'subscribe' | 'publish' | 'close'>;

export interface ControlMsg {
  t: 'c';
  /** Steer -1 (right) .. +1 (left) */
  s: number;
  /** Gas 0..1 */
  g: number;
  /** Brake 0..1 */
  b: number;
  /** Handbrake 0|1 */
  h: 0 | 1;
  /** Monotonic shift-up counter */
  u: number;
  /** Monotonic shift-down counter */
  d: number;
  /** Monotonic camera-cycle counter */
  c: number;
  /** Monotonic restart counter */
  r: number;
  /** Packet sequence number */
  q: number;
  /** Optional phone timestamp (ms) for RTT echo */
  p?: number;
}

export interface TelemetryMsg {
  t: 't';
  v: number;
  rpm: number;
  red: number;
  lim: number;
  gr: string;
  au: 0 | 1;
  car: string;
}

type SignalMsg =
  | { t: 'hello'; sid: string }
  | { t: 'ack'; sid: string }
  | { t: 'host_ready' }
  | { t: 'pause'; sid: string }
  | { t: 'offer'; sid: string; sdp: string }
  | { t: 'answer'; sid: string; sdp: string }
  | { t: 'ice'; sid: string; cand: RTCIceCandidateInit }
  | { t: 'ices'; sid: string; cands: RTCIceCandidateInit[] }
  | { t: 'ice_end'; sid: string }
  | { t: 'bye'; sid: string }
  | { t: 'e'; p: number }
  | ControlMsg
  | TelemetryMsg;

export const DIRECT_WS_BROKER_IDX = 99;

const TOPIC_PREFIX = 'csim-wheel-v1';
const DEADMAN_MS = 450;
const TELEMETRY_INTERVAL_MS = 1000 / 15;
const ICE_BATCH_MS = 12;
const RTC_RETRY_MS = 4500;
const RTC_MAX_ATTEMPTS = 3;
const ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
];

/**
 * Brief hybrid ICE gather window: lets local LAN host/mDNS candidates populate the SDP
 * before sending offer/answer (critical for Safari iOS <-> Mac direct UDP), while keeping
 * trickle ICE active for any slower STUN candidates.
 */
function waitForInitialCandidates(pc: RTCPeerConnection, maxMs = 260, quietMs = 80): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let quietTimer: ReturnType<typeof setTimeout> | null = null;

    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(maxTimer);
      if (quietTimer !== null) clearTimeout(quietTimer);
      pc.removeEventListener('icecandidate', onCand);
      pc.removeEventListener('icegatheringstatechange', onState);
      resolve();
    };

    const onCand = (ev: RTCPeerConnectionIceEvent) => {
      if (!ev.candidate) {
        done();
        return;
      }
      if (quietTimer !== null) clearTimeout(quietTimer);
      quietTimer = setTimeout(done, quietMs);
    };

    const onState = () => {
      if (pc.iceGatheringState === 'complete') done();
    };

    const maxTimer = setTimeout(done, maxMs);
    pc.addEventListener('icecandidate', onCand);
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

/** Build the same-origin `/wheel-ws` URL when hosted on our Node/Railway server, or `null` on static hosts (GitHub Pages). */
export function directWheelWsUrl(room: string, role: 'host' | 'phone', baseHref?: string): string | null {
  const href = baseHref ?? (typeof location !== 'undefined' ? location.href : '');
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.hostname.toLowerCase().endsWith('.github.io')) return null;
  const wsProto = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${url.host}/wheel-ws?room=${encodeURIComponent(room)}&role=${role}`;
}

/** Zero-framing direct WebSocket client for the same-origin `/wheel-ws` relay. */
export class DirectWsClient implements SignalingClient {
  onMessage: (topic: string, payload: string) => void = () => {};
  onClose: () => void = () => {};

  private ws: WebSocket | null = null;
  private closed = false;
  private _connected = false;

  get connected(): boolean {
    return this._connected && !this.closed && this.ws?.readyState === WebSocket.OPEN;
  }

  get bufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  connect(url: string, timeoutMs = 1500): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) {
          this.close();
          reject(err);
        } else {
          resolve();
        }
      };

      const timer = setTimeout(() => done(new Error(`Wheel WS connect timeout (${url})`)), timeoutMs);
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch (e) {
        done(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      this.ws = ws;

      ws.onopen = () => {
        this._connected = true;
        done();
      };

      ws.onerror = () => {
        if (!settled) done(new Error(`Wheel WS error (${url})`));
      };

      ws.onclose = () => {
        const wasConnected = this._connected;
        this._connected = false;
        if (!settled) done(new Error(`Wheel WS closed before open (${url})`));
        if (wasConnected && !this.closed) this.onClose();
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          this.onMessage('', ev.data);
        } else if (ev.data instanceof ArrayBuffer) {
          this.onMessage('', new TextDecoder().decode(ev.data));
        } else if (typeof Blob !== 'undefined' && ev.data instanceof Blob) {
          void ev.data.text().then((txt) => {
            if (!this.closed) this.onMessage('', txt);
          });
        }
      };
    });
  }

  subscribe(_topic: string): Promise<void> {
    return Promise.resolve();
  }

  publish(_topic: string, payload: string): void {
    if (!this.connected || !this.ws) return;
    try {
      this.ws.send(payload);
    } catch {
      /* ignore transient send error */
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this._connected = false;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
  }
}

/**
 * Connects using the ultra-low-latency same-origin `/wheel-ws` relay when available,
 * falling back seamlessly to public WSS MQTT brokers on static hosts (GitHub Pages).
 */
export async function connectWheelTransport(
  room: string,
  role: 'host' | 'phone',
  preferredIdx?: number,
  baseHref?: string,
): Promise<{ client: SignalingClient; brokerIdx: number }> {
  if (preferredIdx === DIRECT_WS_BROKER_IDX) {
    const wsUrl = directWheelWsUrl(room, role, baseHref);
    if (!wsUrl) throw new Error('Same-origin wheel relay unavailable');
    let lastErr: Error = new Error(`Unable to reach wheel relay (${wsUrl})`);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 350 * attempt));
      const client = new DirectWsClient();
      try {
        await client.connect(wsUrl, 3500);
        return { client, brokerIdx: DIRECT_WS_BROKER_IDX };
      } catch (e) {
        client.close();
        lastErr = e instanceof Error ? e : new Error(String(e));
      }
    }
    throw lastErr;
  }

  if (preferredIdx !== undefined) {
    return connectAnyBroker(preferredIdx);
  }

  const wsUrl = directWheelWsUrl(room, role, baseHref);
  if (wsUrl) {
    const client = new DirectWsClient();
    try {
      await client.connect(wsUrl, 1500);
      return { client, brokerIdx: DIRECT_WS_BROKER_IDX };
    } catch {
      client.close();
    }
  }

  return connectAnyBroker();
}

export function randomRoomCode(length = 8): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export function buildWheelUrl(room: string, brokerIdx: number, baseHref?: string): string {
  const href = baseHref ?? (typeof location !== 'undefined' ? location.href : 'https://mablr.github.io/car_simulator/');
  const url = new URL(href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('wheel', room);
  url.searchParams.set('b', String(brokerIdx));
  return url.toString();
}

export function hostTopic(room: string): string {
  return `${TOPIC_PREFIX}/${room}/h`;
}

export function phoneTopic(room: string): string {
  return `${TOPIC_PREFIX}/${room}/p`;
}

function safeParse(raw: string): SignalMsg | null {
  try {
    const obj = JSON.parse(raw) as SignalMsg | null;
    if (!obj || typeof obj !== 'object' || typeof obj.t !== 'string') return null;
    return obj;
  } catch {
    return null;
  }
}

export interface WheelHostCallbacks {
  onStatus?: (status: WheelHostStatus) => void;
  onShift?: (step: number) => void;
  onCamera?: () => void;
  onRestart?: () => void;
  onConnect?: (mode: 'relay' | 'direct') => void;
}

/**
 * Host side (runs in the desktop browser).
 * Opens signaling on a public WSS MQTT broker, creates a room URL for the QR code,
 * immediately accepts relay control frames on phone hello, and upgrades seamlessly to
 * low-latency unreliable WebRTC UDP DataChannel when P2P succeeds.
 */
export interface WheelHostStartOptions {
  baseHref?: string;
  room?: string;
  brokerIdx?: number;
  connect?: BrokerConnector;
}

export class WheelHost {
  readonly input: WheelInput = { steer: 0, gas: 0, brake: 0, handbrake: 0, active: false };
  room = '';
  brokerIdx = 0;
  url = '';

  private mqtt: SignalingClient | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private pendingIceEnd = false;
  private outIce: RTCIceCandidateInit[] = [];
  private outIceTimer: ReturnType<typeof setTimeout> | null = null;
  private rtcRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private rtcAttempts = 0;
  private remoteDescSet = false;
  private sessionId = '';
  private mode: 'none' | 'relay' | 'direct' = 'none';
  private lastPacketAt = 0;
  private lastPollAt = 0;
  private lastReadyAnnounceAt = 0;
  private stallGraced = false;
  private targetSteer = 0;
  private pktIntervalMs = 20;
  private lastSeq = -1;
  private lastU = -1;
  private lastD = -1;
  private lastC = -1;
  private lastR = -1;
  private lastTelemetryAt = 0;
  private rttMs = 0;
  private connectedFired = false;
  private closed = false;

  constructor(private readonly cb: WheelHostCallbacks = {}) {}

  /** Latest in-order unfiltered steering value received from the phone (-1..+1). */
  get rawSteer(): number {
    return this.targetSteer;
  }

  async start(opts?: string | WheelHostStartOptions): Promise<{ url: string; room: string; brokerIdx: number }> {
    const resolved: WheelHostStartOptions = typeof opts === 'string' ? { baseHref: opts } : (opts ?? {});
    this.closed = false;
    this.room = resolved.room && /^[a-z0-9]{4,16}$/i.test(resolved.room) ? resolved.room : randomRoomCode(8);
    this.emitStatus({ state: 'connecting' });

    try {
      const connector: BrokerConnector =
        resolved.connect ?? ((idx) => connectWheelTransport(this.room, 'host', idx, resolved.baseHref));
      const { client, brokerIdx } = await connector(resolved.brokerIdx);
      if (this.closed) {
        client.close();
        throw new Error('Closed');
      }
      this.mqtt = client;
      this.brokerIdx = brokerIdx;
      this.url = buildWheelUrl(this.room, brokerIdx, resolved.baseHref);

      client.onMessage = (_topic, payload) => {
        const msg = safeParse(payload);
        if (msg) this.handleMessage(msg, 'relay', performance.now());
      };
      client.onClose = () => {
        if (!this.closed && this.mode !== 'direct') {
          this.emitStatus({ state: 'error', message: 'Signaling connection lost' });
        }
      };

      await client.subscribe(hostTopic(this.room));
      if (this.closed) {
        client.close();
        throw new Error('Closed');
      }
      // Announce readiness immediately so an already-paired phone reconnects in <100 ms
      this.lastReadyAnnounceAt = performance.now();
      client.publish(phoneTopic(this.room), JSON.stringify({ t: 'host_ready' }));
      this.emitStatus({ state: 'waiting', url: this.url, room: this.room, brokerIdx });
      return { url: this.url, room: this.room, brokerIdx };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!this.closed) this.emitStatus({ state: 'error', message });
      throw e;
    }
  }

  /** Pure-callable handler (also used directly in unit tests). */
  handleControl(msg: ControlMsg, via: 'relay' | 'direct', now = performance.now()): void {
    if (this.closed) return;

    // Monotonic action counters are always processed even if packet arrived out of order
    if (this.lastU < 0) {
      this.lastU = msg.u;
      this.lastD = msg.d;
      this.lastC = msg.c;
      this.lastR = msg.r;
    } else {
      const du = Math.min(4, Math.max(0, msg.u - this.lastU));
      const dd = Math.min(4, Math.max(0, msg.d - this.lastD));
      const dc = Math.min(2, Math.max(0, msg.c - this.lastC));
      const dr = Math.min(1, Math.max(0, msg.r - this.lastR));
      if (msg.u > this.lastU) this.lastU = msg.u;
      if (msg.d > this.lastD) this.lastD = msg.d;
      if (msg.c > this.lastC) this.lastC = msg.c;
      if (msg.r > this.lastR) this.lastR = msg.r;
      for (let i = 0; i < du; i++) this.cb.onShift?.(1);
      for (let i = 0; i < dd; i++) this.cb.onShift?.(-1);
      for (let i = 0; i < dc; i++) this.cb.onCamera?.();
      for (let i = 0; i < dr; i++) this.cb.onRestart?.();
    }

    // Ignore stale out-of-order analog values (UDP can reorder)
    if (msg.q > this.lastSeq || this.lastSeq - msg.q > 1000) {
      if (this.input.active && this.lastPacketAt > 0) {
        const pktGap = now - this.lastPacketAt;
        if (pktGap >= 6 && pktGap <= 120) {
          this.pktIntervalMs += (pktGap - this.pktIntervalMs) * 0.25;
        }
      }
      this.lastSeq = msg.q;
      const nextSteer = clamp(Number.isFinite(msg.s) ? msg.s : 0, -1, 1);
      this.targetSteer = nextSteer;
      if (via === 'direct' || !this.input.active) {
        this.input.steer = nextSteer;
      }
      this.input.gas = clamp(Number.isFinite(msg.g) ? msg.g : 0, 0, 1);
      this.input.brake = clamp(Number.isFinite(msg.b) ? msg.b : 0, 0, 1);
      this.input.handbrake = msg.h ? 1 : 0;
    }

    if (typeof msg.p === 'number' && Number.isFinite(msg.p)) {
      const echo = JSON.stringify({ t: 'e', p: msg.p });
      if (via === 'direct' && this.dc && this.dc.readyState === 'open') {
        try {
          this.dc.send(echo);
        } catch {
          /* ignore */
        }
      } else {
        this.mqtt?.publish(phoneTopic(this.room), echo);
      }
    }

    this.input.active = true;
    this.lastPacketAt = now;
    this.stallGraced = false;

    // If a phone kept streaming relay packets across a fast page reload before hearing host_ready,
    // accept its steering immediately and ask it to re-handshake for WebRTC Direct P2P upgrade.
    if (via === 'relay' && !this.sessionId && this.mqtt && this.room && now - this.lastReadyAnnounceAt >= 1200) {
      this.lastReadyAnnounceAt = now;
      this.mqtt.publish(phoneTopic(this.room), JSON.stringify({ t: 'host_ready' }));
    }

    if (via === 'direct') {
      if (this.mode !== 'direct') {
        this.mode = 'direct';
        this.emitStatus({ state: 'connected', mode: 'direct', rttMs: this.rttMs });
        if (!this.connectedFired) {
          this.connectedFired = true;
          this.cb.onConnect?.('direct');
        }
      }
    } else if (this.mode === 'none') {
      this.mode = 'relay';
      this.emitStatus({ state: 'connected', mode: 'relay', rttMs: this.rttMs });
      if (!this.connectedFired) {
        this.connectedFired = true;
        this.cb.onConnect?.('relay');
      }
    }
  }

  /** Call once per frame on desktop to smooth inter-packet steering and enforce dead-man's switch. */
  poll(now = performance.now()): void {
    const gap = this.lastPollAt > 0 ? now - this.lastPollAt : 0;
    this.lastPollAt = now;
    if (this.input.active && now - this.lastPacketAt > DEADMAN_MS) {
      if (gap > 250 && !this.stallGraced) {
        // Desktop main thread stalled on a heavy frame; give queued packets one turn to drain
        this.stallGraced = true;
        return;
      }
      this.zeroInput();
      return;
    }
    if (this.input.active && gap > 0) {
      if (this.mode === 'direct') {
        this.input.steer = this.targetSteer;
      } else {
        const dt = Math.min(gap, 50) * 0.001;
        const tau =
          this.pktIntervalMs <= 20
            ? 0.005
            : clamp(this.pktIntervalMs * 0.001 * 0.62, 0.012, 0.022);
        const alpha = 1 - Math.exp(-dt / tau);
        this.input.steer += (this.targetSteer - this.input.steer) * alpha;
        if (Math.abs(this.targetSteer - this.input.steer) < 1e-4) {
          this.input.steer = this.targetSteer;
        }
      }
    }
  }

  /** Throttled 15 Hz telemetry sender from Mac to iPhone. */
  sendTelemetry(t: WheelTelemetry, now = performance.now()): void {
    if (this.closed || this.mode === 'none') return;
    if (now - this.lastTelemetryAt < TELEMETRY_INTERVAL_MS) return;
    this.lastTelemetryAt = now;

    const msg: TelemetryMsg = {
      t: 't',
      v: Math.round(t.speed),
      rpm: Math.round(t.rpm),
      red: Math.round(t.redline),
      lim: Math.round(t.limiter),
      gr: t.gear,
      au: t.auto ? 1 : 0,
      car: t.car,
    };
    const raw = JSON.stringify(msg);

    if (this.dc && this.dc.readyState === 'open') {
      if (this.dc.bufferedAmount > 1024) return;
      try {
        this.dc.send(raw);
        return;
      } catch {
        /* fall through to relay */
      }
    }
    if (this.mqtt && this.mqtt.bufferedAmount <= 1024) {
      this.mqtt.publish(phoneTopic(this.room), raw);
    }
  }

  /** Explicit disconnect by the user: tells the phone to end the session. */
  close(): void {
    this.teardown('bye');
  }

  /**
   * Graceful suspend during a desktop page reload (map/car/quality switch or main menu).
   * Tells the phone to stay open and wait for the reloaded desktop to rejoin the same room.
   */
  suspend(): void {
    this.teardown('pause');
  }

  private teardown(signal: 'bye' | 'pause'): void {
    if (this.closed) return;
    this.closed = true;
    this.zeroInput();
    if (this.sessionId) {
      const msg = JSON.stringify({ t: signal, sid: this.sessionId });
      if (this.dc && this.dc.readyState === 'open') {
        try {
          this.dc.send(msg);
        } catch {
          /* ignore */
        }
      }
      if (this.mqtt && this.room) {
        this.mqtt.publish(phoneTopic(this.room), msg);
      }
    }
    this.closeRtc();
    this.mqtt?.close();
    this.mqtt = null;
    this.mode = 'none';
    this.emitStatus({ state: 'closed' });
  }

  private handleMessage(msg: SignalMsg, via: 'relay' | 'direct', now: number): void {
    if (this.closed) return;
    switch (msg.t) {
      case 'c':
        this.handleControl(msg, via, now);
        break;
      case 'hello':
        this.onPhoneHello(msg.sid);
        break;
      case 'answer':
        if (msg.sid === this.sessionId && this.pc) {
          void this.applyAnswer(msg.sdp);
        }
        break;
      case 'ice':
        if (msg.sid === this.sessionId && this.pc) {
          this.addRemoteIce([msg.cand]);
        }
        break;
      case 'ices':
        if (msg.sid === this.sessionId && this.pc && Array.isArray(msg.cands)) {
          this.addRemoteIce(msg.cands);
        }
        break;
      case 'ice_end':
        if (msg.sid === this.sessionId && this.pc) {
          this.addRemoteIceEnd();
        }
        break;
      case 'bye':
        if (msg.sid === this.sessionId) {
          this.zeroInput();
          this.closeRtc();
          this.mode = 'none';
          this.connectedFired = false;
          if (this.url) {
            this.emitStatus({ state: 'waiting', url: this.url, room: this.room, brokerIdx: this.brokerIdx });
          }
        }
        break;
    }
  }

  private onPhoneHello(sid: string): void {
    const isNewSession = sid !== this.sessionId;
    if (isNewSession) {
      this.sessionId = sid;
      this.lastSeq = -1;
      this.lastU = -1;
      this.lastD = -1;
      this.lastC = -1;
      this.lastR = -1;
      this.targetSteer = 0;
      this.pktIntervalMs = 20;
      this.lastPacketAt = 0;
      this.rtcAttempts = 0;
      this.closeRtc();
    }

    this.mqtt?.publish(phoneTopic(this.room), JSON.stringify({ t: 'ack', sid }));

    if (this.mode === 'none') {
      this.mode = 'relay';
      this.emitStatus({ state: 'connected', mode: 'relay', rttMs: 0 });
      if (!this.connectedFired) {
        this.connectedFired = true;
        this.cb.onConnect?.('relay');
      }
    }

    if (isNewSession && typeof RTCPeerConnection !== 'undefined') {
      void this.startOffer(sid);
    }
  }

  private addRemoteIce(cands: RTCIceCandidateInit[]): void {
    if (!this.pc) return;
    if (this.remoteDescSet) {
      for (const cand of cands) void this.pc.addIceCandidate(cand).catch(() => {});
    } else {
      this.pendingIce.push(...cands);
    }
  }

  private addRemoteIceEnd(): void {
    if (!this.pc) return;
    if (this.remoteDescSet) {
      void this.pc.addIceCandidate(null).catch(() => {});
    } else {
      this.pendingIceEnd = true;
    }
  }

  private flushOutIce(sid: string): void {
    if (this.outIceTimer !== null) {
      clearTimeout(this.outIceTimer);
      this.outIceTimer = null;
    }
    if (this.closed || this.sessionId !== sid || this.outIce.length === 0) {
      this.outIce.length = 0;
      return;
    }
    const cands = this.outIce.splice(0);
    this.mqtt?.publish(phoneTopic(this.room), JSON.stringify({ t: 'ices', sid, cands }));
  }

  private sendIceEnd(sid: string): void {
    this.flushOutIce(sid);
    if (this.closed || this.sessionId !== sid) return;
    this.mqtt?.publish(phoneTopic(this.room), JSON.stringify({ t: 'ice_end', sid }));
  }

  private queueOutIce(sid: string, cand: RTCIceCandidateInit): void {
    this.outIce.push(cand);
    if (this.outIceTimer !== null) return;
    this.outIceTimer = setTimeout(() => {
      this.outIceTimer = null;
      this.flushOutIce(sid);
    }, ICE_BATCH_MS);
  }

  private async startOffer(sid: string): Promise<void> {
    this.closeRtc();
    this.rtcAttempts++;
    try {
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS, bundlePolicy: 'max-bundle' });
      this.pc = pc;
      this.remoteDescSet = false;
      this.pendingIce = [];
      this.pendingIceEnd = false;
      let offerSent = false;
      let iceComplete = false;

      const dc = pc.createDataChannel('wheel', { ordered: false, maxRetransmits: 0 });
      this.dc = dc;

      const onOpen = () => {
        if (this.closed || this.sessionId !== sid) return;
        if (this.rtcRetryTimer !== null) {
          clearTimeout(this.rtcRetryTimer);
          this.rtcRetryTimer = null;
        }
        this.mode = 'direct';
        this.emitStatus({ state: 'connected', mode: 'direct', rttMs: this.rttMs });
        if (!this.connectedFired) {
          this.connectedFired = true;
          this.cb.onConnect?.('direct');
        }
      };
      if (dc.readyState === 'open') onOpen();
      else dc.onopen = onOpen;

      dc.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        const msg = safeParse(ev.data);
        if (msg) this.handleMessage(msg, 'direct', performance.now());
      };

      dc.onclose = () => {
        if (this.closed || this.sessionId !== sid) return;
        if (this.mode === 'direct') {
          this.zeroInput();
          this.mode = this.mqtt?.connected ? 'relay' : 'none';
          if (this.mode === 'relay') {
            this.emitStatus({ state: 'connected', mode: 'relay', rttMs: this.rttMs });
          } else {
            this.emitStatus({ state: 'error', message: 'Phone disconnected' });
          }
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (this.closed || this.sessionId !== sid || this.pc !== pc) return;
        if (pc.iceConnectionState === 'failed' && this.dc?.readyState !== 'open' && this.rtcAttempts < RTC_MAX_ATTEMPTS) {
          if (this.rtcRetryTimer !== null) clearTimeout(this.rtcRetryTimer);
          this.rtcRetryTimer = setTimeout(() => {
            this.rtcRetryTimer = null;
            if (!this.closed && this.sessionId === sid && this.dc?.readyState !== 'open') {
              void this.startOffer(sid);
            }
          }, 600);
        }
      };

      const earlyIce: RTCIceCandidateInit[] = [];
      pc.onicecandidate = (ev) => {
        if (this.closed || this.sessionId !== sid || this.pc !== pc) return;
        if (!ev.candidate) {
          iceComplete = true;
          if (offerSent) this.sendIceEnd(sid);
          return;
        }
        const cand = ev.candidate.toJSON();
        if (offerSent) this.queueOutIce(sid, cand);
        else earlyIce.push(cand);
      };

      const offer = await pc.createOffer();
      if (this.closed || this.sessionId !== sid || this.pc !== pc) return;
      await pc.setLocalDescription(offer);
      if (this.closed || this.sessionId !== sid || this.pc !== pc) return;
      await waitForInitialCandidates(pc, 260, 80);
      if (this.closed || this.sessionId !== sid || this.pc !== pc) return;
      offerSent = true;
      const sdp = pc.localDescription?.sdp ?? offer.sdp ?? '';
      this.mqtt?.publish(phoneTopic(this.room), JSON.stringify({ t: 'offer', sid, sdp }));
      const missingEarly = earlyIce.splice(0).filter((c) => c.candidate && !sdp.includes(c.candidate));
      if (missingEarly.length > 0) {
        this.mqtt?.publish(phoneTopic(this.room), JSON.stringify({ t: 'ices', sid, cands: missingEarly }));
      }
      if (iceComplete || pc.iceGatheringState === 'complete') {
        this.sendIceEnd(sid);
      }

      if (this.rtcAttempts < RTC_MAX_ATTEMPTS) {
        let extendedOnce = false;
        const scheduleRetry = (delayMs: number) => {
          this.rtcRetryTimer = setTimeout(() => {
            this.rtcRetryTimer = null;
            if (this.closed || this.sessionId !== sid || this.dc?.readyState === 'open') return;
            if (this.pc === pc && pc.iceConnectionState === 'checking' && !extendedOnce) {
              extendedOnce = true;
              scheduleRetry(2500);
              return;
            }
            void this.startOffer(sid);
          }, delayMs);
        };
        scheduleRetry(RTC_RETRY_MS);
      }
    } catch {
      /* Stay seamlessly on MQTT relay */
    }
  }

  private async applyAnswer(sdp: string): Promise<void> {
    if (!this.pc || this.remoteDescSet) return;
    try {
      await this.pc.setRemoteDescription({ type: 'answer', sdp });
      this.remoteDescSet = true;
      const queued = this.pendingIce.splice(0);
      for (const cand of queued) {
        await this.pc.addIceCandidate(cand).catch(() => {});
      }
      if (this.pendingIceEnd) {
        this.pendingIceEnd = false;
        await this.pc.addIceCandidate(null).catch(() => {});
      }
    } catch {
      /* Stay on relay */
    }
  }

  private closeRtc(): void {
    if (this.rtcRetryTimer !== null) {
      clearTimeout(this.rtcRetryTimer);
      this.rtcRetryTimer = null;
    }
    if (this.outIceTimer !== null) {
      clearTimeout(this.outIceTimer);
      this.outIceTimer = null;
    }
    this.outIce = [];
    try {
      this.dc?.close();
    } catch {
      /* ignore */
    }
    try {
      this.pc?.close();
    } catch {
      /* ignore */
    }
    this.dc = null;
    this.pc = null;
    this.remoteDescSet = false;
    this.pendingIce = [];
    this.pendingIceEnd = false;
  }

  private zeroInput(): void {
    this.targetSteer = 0;
    this.pktIntervalMs = 20;
    this.input.steer = 0;
    this.input.gas = 0;
    this.input.brake = 0;
    this.input.handbrake = 0;
    this.input.active = false;
  }

  private emitStatus(status: WheelHostStatus): void {
    this.cb.onStatus?.(status);
  }
}

export interface WheelControllerCallbacks {
  onStatus?: (status: WheelPhoneStatus) => void;
  onTelemetry?: (t: WheelTelemetry) => void;
}

const CONTROLLER_RECONNECT_MAX = 5;
const CONTROLLER_RECONNECT_MS = 1500;

export interface WheelControllerOptions {
  connect?: BrokerConnector;
  baseHref?: string;
}

/**
 * Phone side (runs on the iPhone/mobile steering wheel cockpit).
 * Connects to the matching WSS broker, sends hello, accepts relay control immediately,
 * upgrades to 60 Hz WebRTC UDP DataChannel when P2P opens, and automatically survives
 * desktop page reloads (map/car/quality changes) without requiring re-pairing.
 */
export class WheelController {
  private sid = randomRoomCode(6);
  private mqtt: SignalingClient | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private pendingIceEnd = false;
  private outIce: RTCIceCandidateInit[] = [];
  private outIceTimer: ReturnType<typeof setTimeout> | null = null;
  private remoteDescSet = false;
  private helloTimer: ReturnType<typeof setInterval> | null = null;
  private sendTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private mode: 'waiting' | 'relay' | 'direct' = 'waiting';
  private seq = 0;
  private u = 0;
  private d = 0;
  private c = 0;
  private r = 0;
  private steer = 0;
  private gas = 0;
  private brake = 0;
  private handbrake: 0 | 1 = 0;
  private lastSentSteer = NaN;
  private lastSentGas = NaN;
  private lastSentBrake = NaN;
  private lastSentHb = -1;
  private lastSentAt = 0;
  private lastPingAt = 0;
  private rttMs = 0;
  private lastStatusEmit = 0;
  private closed = false;
  private readonly connectBroker: BrokerConnector;

  constructor(
    private readonly room: string,
    private readonly brokerIdx: number | undefined,
    private readonly cb: WheelControllerCallbacks = {},
    opts: WheelControllerOptions = {},
  ) {
    this.connectBroker = opts.connect ?? ((idx) => connectWheelTransport(this.room, 'phone', idx, opts.baseHref));
  }

  async start(): Promise<void> {
    this.closed = false;
    this.reconnectAttempts = 0;
    this.emitStatus({ state: 'connecting' });
    await this.openMqtt(false);
  }

  private async openMqtt(isReconnect: boolean): Promise<void> {
    try {
      const { client } = await this.connectBroker(this.brokerIdx);
      if (this.closed) {
        client.close();
        return;
      }
      this.mqtt = client;
      this.reconnectAttempts = 0;
      client.onMessage = (_topic, payload) => {
        const msg = safeParse(payload);
        if (msg) this.handleMessage(msg, 'relay');
      };
      client.onClose = () => {
        if (this.closed || this.mqtt !== client) return;
        this.mqtt = null;
        if (this.mode !== 'direct') {
          this.scheduleMqttReconnect();
        }
      };

      await client.subscribe(phoneTopic(this.room));
      if (this.closed || this.mqtt !== client) {
        client.close();
        return;
      }

      if (this.sendTimer === null) {
        // Fast 10 ms scheduler: pushes changes immediately (100+ Hz Direct / ~70-80 Hz same-origin WS / 50 Hz MQTT),
        // while idling at 120 ms keepalive when unchanged to eliminate TCP bufferbloat.
        this.sendTimer = setInterval(() => this.sendTick(), 10);
      }
      this.beginHandshake(isReconnect ? 'Reconnecting…' : undefined);
    } catch (e) {
      if (this.closed) return;
      if (isReconnect) {
        this.scheduleMqttReconnect();
      } else {
        this.emitStatus({ state: 'disconnected', reason: e instanceof Error ? e.message : 'Unable to connect' });
      }
    }
  }

  private scheduleMqttReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    if (this.reconnectAttempts >= CONTROLLER_RECONNECT_MAX) {
      this.emitStatus({ state: 'disconnected', reason: 'Connection lost' });
      return;
    }
    this.reconnectAttempts++;
    this.closeRtc();
    this.mode = 'waiting';
    if (this.helloTimer !== null) {
      clearInterval(this.helloTimer);
      this.helloTimer = null;
    }
    this.emitStatus({ state: 'waiting', reason: 'Reconnecting…' });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed) void this.openMqtt(true);
    }, CONTROLLER_RECONNECT_MS);
  }

  private beginHandshake(reason?: string): void {
    if (this.closed) return;
    this.closeRtc();
    this.rttMs = 0;
    this.lastPingAt = 0;
    this.mode = 'waiting';
    this.sid = randomRoomCode(6);
    this.emitStatus(reason ? { state: 'waiting', reason } : { state: 'waiting' });

    const sendHello = () => {
      if (this.closed || this.mode !== 'waiting') return;
      this.mqtt?.publish(hostTopic(this.room), JSON.stringify({ t: 'hello', sid: this.sid }));
    };
    if (this.helloTimer !== null) clearInterval(this.helloTimer);
    sendHello();
    this.helloTimer = setInterval(sendHello, 1000);
  }

  private closeRtc(): void {
    if (this.outIceTimer !== null) {
      clearTimeout(this.outIceTimer);
      this.outIceTimer = null;
    }
    this.outIce = [];
    try {
      this.dc?.close();
    } catch {
      /* ignore */
    }
    try {
      this.pc?.close();
    } catch {
      /* ignore */
    }
    this.dc = null;
    this.pc = null;
    this.remoteDescSet = false;
    this.pendingIce = [];
    this.pendingIceEnd = false;
  }

  setControls(steer: number, gas: number, brake: number, handbrake: boolean): void {
    const s = Math.round(clamp(steer, -1, 1) * 1000) / 1000;
    const g = Math.round(clamp(gas, 0, 1) * 1000) / 1000;
    const b = Math.round(clamp(brake, 0, 1) * 1000) / 1000;
    const h: 0 | 1 = handbrake ? 1 : 0;
    this.steer = s;
    this.gas = g;
    this.brake = b;
    this.handbrake = h;

    if (this.closed || this.mode === 'waiting') return;
    const edge =
      (g > 0) !== (this.lastSentGas > 0) ||
      (b > 0) !== (this.lastSentBrake > 0) ||
      h !== this.lastSentHb;
    if (edge) {
      this.sendPacket(performance.now(), true);
      return;
    }
    const significant =
      Math.abs(s - this.lastSentSteer) >= 0.002 ||
      Math.abs(g - this.lastSentGas) >= 0.015 ||
      Math.abs(b - this.lastSentBrake) >= 0.015;
    if (!significant) return;
    const now = performance.now();
    const useDirect = this.dc?.readyState === 'open';
    const fastRelay = this.brokerIdx === DIRECT_WS_BROKER_IDX;
    const minImmediate = useDirect ? 0 : fastRelay ? 6 : 14;
    if (now - this.lastSentAt >= minImmediate) {
      this.sendPacket(now, false);
    }
  }

  shiftUp(): void {
    this.u++;
    this.sendNow();
  }

  shiftDown(): void {
    this.d++;
    this.sendNow();
  }

  cycleCamera(): void {
    this.c++;
    this.sendNow();
  }

  restart(): void {
    this.r++;
    this.sendNow();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.helloTimer !== null) clearInterval(this.helloTimer);
    if (this.sendTimer !== null) clearInterval(this.sendTimer);
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.helloTimer = null;
    this.sendTimer = null;
    this.reconnectTimer = null;
    const bye = JSON.stringify({ t: 'bye', sid: this.sid });
    if (this.dc && this.dc.readyState === 'open') {
      try {
        this.dc.send(bye);
      } catch {
        /* ignore */
      }
    }
    if (this.mqtt && this.room) {
      this.mqtt.publish(hostTopic(this.room), bye);
    }
    this.closeRtc();
    this.mqtt?.close();
    this.mqtt = null;
    this.emitStatus({ state: 'disconnected' });
  }

  private sendTick(): void {
    if (this.closed) return;
    if (this.mode === 'waiting' && this.dc && this.dc.readyState === 'open') {
      this.mode = 'direct';
      this.rttMs = 0;
      this.lastPingAt = 0;
      if (this.helloTimer !== null) {
        clearInterval(this.helloTimer);
        this.helloTimer = null;
      }
      this.emitStatus({ state: 'connected', mode: 'direct', rttMs: 0 });
    }
    if (this.mode === 'waiting') return;
    const now = performance.now();
    const useDirect = this.dc?.readyState === 'open';
    const fastRelay = this.brokerIdx === DIRECT_WS_BROKER_IDX;
    const dirty =
      this.steer !== this.lastSentSteer ||
      this.gas !== this.lastSentGas ||
      this.brake !== this.lastSentBrake ||
      this.handbrake !== this.lastSentHb;
    const minInterval = dirty ? (useDirect ? 8 : fastRelay ? 12 : 18) : 120;
    if (now - this.lastSentAt < minInterval) return;
    this.sendPacket(now, false);
  }

  private sendNow(): void {
    if (this.closed || this.mode === 'waiting') return;
    this.sendPacket(performance.now(), true);
  }

  private sendPacket(now: number, force: boolean): void {
    const useDirect = !!(this.dc && this.dc.readyState === 'open');
    // Backpressure guard: drop non-action frames if socket buffer is backed up (prevents TCP bufferbloat)
    if (!force) {
      if (useDirect && this.dc!.bufferedAmount > 2048) return;
      if (!useDirect && this.mqtt && this.mqtt.bufferedAmount > 2048) return;
    }

    this.lastSentAt = now;
    this.lastSentSteer = this.steer;
    this.lastSentGas = this.gas;
    this.lastSentBrake = this.brake;
    this.lastSentHb = this.handbrake;
    this.seq++;
    const msg: ControlMsg = {
      t: 'c',
      s: this.steer,
      g: this.gas,
      b: this.brake,
      h: this.handbrake,
      u: this.u,
      d: this.d,
      c: this.c,
      r: this.r,
      q: this.seq,
    };
    if (now - this.lastPingAt >= 500) {
      msg.p = Math.round(now);
      this.lastPingAt = now;
    }
    const raw = JSON.stringify(msg);

    if (useDirect) {
      try {
        this.dc!.send(raw);
        return;
      } catch {
        /* fallback */
      }
    }
    this.mqtt?.publish(hostTopic(this.room), raw);
  }

  private handleMessage(msg: SignalMsg, _via: 'relay' | 'direct'): void {
    if (this.closed) return;
    switch (msg.t) {
      case 'ack':
        if (msg.sid === this.sid && this.mode === 'waiting') {
          this.mode = 'relay';
          if (this.helloTimer !== null) {
            clearInterval(this.helloTimer);
            this.helloTimer = null;
          }
          this.emitStatus({ state: 'connected', mode: 'relay', rttMs: this.rttMs });
          this.sendNow();
        }
        break;
      case 'offer':
        if (msg.sid === this.sid && typeof RTCPeerConnection !== 'undefined') {
          void this.acceptOffer(msg.sdp);
        }
        break;
      case 'ice':
        if (msg.sid === this.sid && this.pc) {
          this.addRemoteIce([msg.cand]);
        }
        break;
      case 'ices':
        if (msg.sid === this.sid && this.pc && Array.isArray(msg.cands)) {
          this.addRemoteIce(msg.cands);
        }
        break;
      case 'ice_end':
        if (msg.sid === this.sid && this.pc) {
          this.addRemoteIceEnd();
        }
        break;
      case 'e': {
        const now = performance.now();
        const sample = Math.max(1, Math.round(now - msg.p));
        if (sample < 2000) {
          const first = this.rttMs === 0;
          this.rttMs = first ? sample : Math.round(this.rttMs * 0.7 + sample * 0.3);
          if ((first || now - this.lastStatusEmit > 1000) && (this.mode === 'direct' || this.mode === 'relay')) {
            this.lastStatusEmit = now;
            this.emitStatus({ state: 'connected', mode: this.mode, rttMs: this.rttMs });
          }
        }
        break;
      }
      case 't': {
        this.cb.onTelemetry?.({
          speed: msg.v,
          rpm: msg.rpm,
          redline: msg.red,
          limiter: msg.lim,
          gear: msg.gr,
          auto: msg.au === 1,
          car: msg.car,
          ping: this.rttMs,
        });
        break;
      }
      case 'pause':
        if (msg.sid === this.sid) {
          this.beginHandshake('Desktop reloading…');
        }
        break;
      case 'host_ready':
        this.beginHandshake('Reconnecting…');
        break;
      case 'bye':
        if (msg.sid === this.sid) {
          this.emitStatus({ state: 'disconnected', reason: 'Desktop closed the session' });
          this.close();
        }
        break;
    }
  }

  private addRemoteIce(cands: RTCIceCandidateInit[]): void {
    if (!this.pc) return;
    if (this.remoteDescSet) {
      for (const cand of cands) void this.pc.addIceCandidate(cand).catch(() => {});
    } else {
      this.pendingIce.push(...cands);
    }
  }

  private addRemoteIceEnd(): void {
    if (!this.pc) return;
    if (this.remoteDescSet) {
      void this.pc.addIceCandidate(null).catch(() => {});
    } else {
      this.pendingIceEnd = true;
    }
  }

  private flushOutIce(): void {
    if (this.outIceTimer !== null) {
      clearTimeout(this.outIceTimer);
      this.outIceTimer = null;
    }
    if (this.closed || this.outIce.length === 0) {
      this.outIce.length = 0;
      return;
    }
    const cands = this.outIce.splice(0);
    this.mqtt?.publish(hostTopic(this.room), JSON.stringify({ t: 'ices', sid: this.sid, cands }));
  }

  private sendIceEnd(): void {
    this.flushOutIce();
    if (this.closed) return;
    this.mqtt?.publish(hostTopic(this.room), JSON.stringify({ t: 'ice_end', sid: this.sid }));
  }

  private queueOutIce(cand: RTCIceCandidateInit): void {
    this.outIce.push(cand);
    if (this.outIceTimer !== null) return;
    this.outIceTimer = setTimeout(() => {
      this.outIceTimer = null;
      this.flushOutIce();
    }, ICE_BATCH_MS);
  }

  private async acceptOffer(sdp: string): Promise<void> {
    try {
      if (this.outIceTimer !== null) {
        clearTimeout(this.outIceTimer);
        this.outIceTimer = null;
      }
      this.outIce = [];
      if (this.pc) {
        try { this.pc.close(); } catch { /* ignore */ }
      }
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS, bundlePolicy: 'max-bundle' });
      this.pc = pc;
      this.remoteDescSet = false;
      this.pendingIce = [];
      this.pendingIceEnd = false;
      let answerSent = false;
      let iceComplete = false;

      pc.ondatachannel = (ev) => {
        const dc = ev.channel;
        this.dc = dc;
        const onOpen = () => {
          if (this.closed) return;
          this.mode = 'direct';
          this.rttMs = 0;
          this.lastPingAt = 0;
          if (this.helloTimer !== null) {
            clearInterval(this.helloTimer);
            this.helloTimer = null;
          }
          this.emitStatus({ state: 'connected', mode: 'direct', rttMs: 0 });
          this.sendNow();
        };
        if (dc.readyState === 'open') onOpen();
        else dc.onopen = onOpen;
        dc.onmessage = (mev) => {
          if (typeof mev.data !== 'string') return;
          const m = safeParse(mev.data);
          if (m) this.handleMessage(m, 'direct');
        };
        dc.onclose = () => {
          if (this.closed || this.dc !== dc) return;
          if (this.mode === 'direct') {
            this.rttMs = 0;
            this.lastPingAt = 0;
            if (this.mqtt?.connected) {
              this.mode = 'relay';
              this.emitStatus({ state: 'connected', mode: 'relay', rttMs: 0 });
            } else {
              this.scheduleMqttReconnect();
            }
          }
        };
      };

      const earlyIce: RTCIceCandidateInit[] = [];
      pc.onicecandidate = (ev) => {
        if (this.closed || this.pc !== pc) return;
        if (!ev.candidate) {
          iceComplete = true;
          if (answerSent) this.sendIceEnd();
          return;
        }
        const cand = ev.candidate.toJSON();
        if (answerSent) this.queueOutIce(cand);
        else earlyIce.push(cand);
      };

      await pc.setRemoteDescription({ type: 'offer', sdp });
      if (this.closed || this.pc !== pc) return;
      this.remoteDescSet = true;
      const queued = this.pendingIce.splice(0);
      for (const cand of queued) {
        await pc.addIceCandidate(cand).catch(() => {});
      }
      if (this.pendingIceEnd) {
        this.pendingIceEnd = false;
        await pc.addIceCandidate(null).catch(() => {});
      }
      const answer = await pc.createAnswer();
      if (this.closed || this.pc !== pc) return;
      await pc.setLocalDescription(answer);
      if (this.closed || this.pc !== pc) return;
      await waitForInitialCandidates(pc, 260, 80);
      if (this.closed || this.pc !== pc) return;
      answerSent = true;
      const answerSdp = pc.localDescription?.sdp ?? answer.sdp ?? '';
      this.mqtt?.publish(hostTopic(this.room), JSON.stringify({ t: 'answer', sid: this.sid, sdp: answerSdp }));
      const missingEarly = earlyIce.splice(0).filter((c) => c.candidate && !answerSdp.includes(c.candidate));
      if (missingEarly.length > 0) {
        this.mqtt?.publish(hostTopic(this.room), JSON.stringify({ t: 'ices', sid: this.sid, cands: missingEarly }));
      }
      if (iceComplete || pc.iceGatheringState === 'complete') {
        this.sendIceEnd();
      }
    } catch {
      /* Stay seamlessly on MQTT relay */
    }
  }

  private emitStatus(status: WheelPhoneStatus): void {
    this.cb.onStatus?.(status);
  }
}
