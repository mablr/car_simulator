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
  | { state: 'waiting' }
  | { state: 'connected'; mode: 'relay' | 'direct'; rttMs: number }
  | { state: 'disconnected'; reason?: string };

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
  | { t: 'offer'; sid: string; sdp: string }
  | { t: 'answer'; sid: string; sdp: string }
  | { t: 'ice'; sid: string; cand: RTCIceCandidateInit }
  | { t: 'bye'; sid: string }
  | { t: 'e'; p: number }
  | ControlMsg
  | TelemetryMsg;

const TOPIC_PREFIX = 'csim-wheel-v1';
const DEADMAN_MS = 450;
const TELEMETRY_INTERVAL_MS = 1000 / 15;
const DIRECT_STEADY_MS = 2000;
const ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
];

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
export class WheelHost {
  readonly input: WheelInput = { steer: 0, gas: 0, brake: 0, handbrake: 0, active: false };
  room = '';
  brokerIdx = 0;
  url = '';

  private mqtt: MqttClient | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private remoteDescSet = false;
  private sessionId = '';
  private mode: 'none' | 'relay' | 'direct' = 'none';
  private directSince = 0;
  private lastPacketAt = 0;
  private lastPollAt = 0;
  private stallGraced = false;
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

  async start(baseHref?: string): Promise<{ url: string; room: string; brokerIdx: number }> {
    this.closed = false;
    this.room = randomRoomCode(8);
    this.emitStatus({ state: 'connecting' });

    try {
      const { client, brokerIdx } = await connectAnyBroker();
      if (this.closed) {
        client.close();
        throw new Error('Closed');
      }
      this.mqtt = client;
      this.brokerIdx = brokerIdx;
      this.url = buildWheelUrl(this.room, brokerIdx, baseHref);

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
      this.lastSeq = msg.q;
      this.input.steer = clamp(Number.isFinite(msg.s) ? msg.s : 0, -1, 1);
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

    if (via === 'direct') {
      if (this.mode !== 'direct') {
        this.mode = 'direct';
        this.directSince = now;
        this.emitStatus({ state: 'connected', mode: 'direct', rttMs: this.rttMs });
        if (!this.connectedFired) {
          this.connectedFired = true;
          this.cb.onConnect?.('direct');
        }
      } else if (this.mqtt && this.directSince > 0 && now - this.directSince >= DIRECT_STEADY_MS) {
        // Direct UDP P2P is steady: close signaling WebSocket cleanly
        const m = this.mqtt;
        this.mqtt = null;
        m.close();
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

  /** Call once per frame on desktop to enforce dead-man's switch when packets stop. */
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
      try {
        this.dc.send(raw);
        return;
      } catch {
        /* fall through to relay */
      }
    }
    this.mqtt?.publish(phoneTopic(this.room), raw);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.zeroInput();
    if (this.sessionId) {
      const bye = JSON.stringify({ t: 'bye', sid: this.sessionId });
      if (this.dc && this.dc.readyState === 'open') {
        try {
          this.dc.send(bye);
        } catch {
          /* ignore */
        }
      }
      if (this.mqtt && this.room) {
        this.mqtt.publish(phoneTopic(this.room), bye);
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
          if (this.remoteDescSet) {
            void this.pc.addIceCandidate(msg.cand).catch(() => {});
          } else {
            this.pendingIce.push(msg.cand);
          }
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
      this.directSince = 0;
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

  private async startOffer(sid: string): Promise<void> {
    try {
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      this.pc = pc;
      this.remoteDescSet = false;
      this.pendingIce = [];

      const dc = pc.createDataChannel('wheel', { ordered: false, maxRetransmits: 0 });
      this.dc = dc;

      dc.onopen = () => {
        if (this.closed || this.sessionId !== sid) return;
        this.mode = 'direct';
        this.directSince = performance.now();
        this.emitStatus({ state: 'connected', mode: 'direct', rttMs: this.rttMs });
        if (!this.connectedFired) {
          this.connectedFired = true;
          this.cb.onConnect?.('direct');
        }
      };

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

      pc.onicecandidate = (ev) => {
        if (ev.candidate && !this.closed && this.sessionId === sid) {
          this.mqtt?.publish(
            phoneTopic(this.room),
            JSON.stringify({ t: 'ice', sid, cand: ev.candidate.toJSON() }),
          );
        }
      };

      const offer = await pc.createOffer();
      if (this.closed || this.sessionId !== sid) return;
      await pc.setLocalDescription(offer);
      this.mqtt?.publish(
        phoneTopic(this.room),
        JSON.stringify({ t: 'offer', sid, sdp: offer.sdp ?? '' }),
      );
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
    } catch {
      /* Stay on relay */
    }
  }

  private closeRtc(): void {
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
  }

  private zeroInput(): void {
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

/**
 * Phone side (runs on the iPhone/mobile steering wheel cockpit).
 * Connects to the matching WSS broker, sends hello, accepts relay control immediately,
 * and upgrades to 60 Hz WebRTC UDP DataChannel when P2P opens.
 */
export class WheelController {
  private readonly sid = randomRoomCode(6);
  private mqtt: MqttClient | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private remoteDescSet = false;
  private helloTimer: ReturnType<typeof setInterval> | null = null;
  private sendTimer: ReturnType<typeof setInterval> | null = null;
  private mode: 'waiting' | 'relay' | 'direct' = 'waiting';
  private directSince = 0;
  private seq = 0;
  private u = 0;
  private d = 0;
  private c = 0;
  private r = 0;
  private steer = 0;
  private gas = 0;
  private brake = 0;
  private handbrake: 0 | 1 = 0;
  private lastSentAt = 0;
  private rttMs = 0;
  private lastStatusEmit = 0;
  private closed = false;

  constructor(
    private readonly room: string,
    private readonly brokerIdx: number | undefined,
    private readonly cb: WheelControllerCallbacks = {},
  ) {}

  async start(): Promise<void> {
    this.closed = false;
    this.emitStatus({ state: 'connecting' });
    try {
      const { client } = await connectAnyBroker(this.brokerIdx);
      if (this.closed) {
        client.close();
        return;
      }
      this.mqtt = client;
      client.onMessage = (_topic, payload) => {
        const msg = safeParse(payload);
        if (msg) this.handleMessage(msg, 'relay');
      };
      client.onClose = () => {
        if (!this.closed && this.mode !== 'direct') {
          this.emitStatus({ state: 'disconnected', reason: 'Connection lost' });
        }
      };

      await client.subscribe(phoneTopic(this.room));
      this.mode = 'waiting';
      this.emitStatus({ state: 'waiting' });

      const sendHello = () => {
        if (this.closed || this.mode !== 'waiting') return;
        this.mqtt?.publish(hostTopic(this.room), JSON.stringify({ t: 'hello', sid: this.sid }));
      };
      sendHello();
      this.helloTimer = setInterval(sendHello, 1200);

      // Single 60 Hz tick: sends every tick over direct UDP, or throttled to 25 Hz over MQTT relay
      this.sendTimer = setInterval(() => this.sendTick(), 16);
    } catch (e) {
      if (!this.closed) {
        this.emitStatus({ state: 'disconnected', reason: e instanceof Error ? e.message : 'Unable to connect' });
      }
    }
  }

  setControls(steer: number, gas: number, brake: number, handbrake: boolean): void {
    this.steer = Math.round(clamp(steer, -1, 1) * 1000) / 1000;
    this.gas = Math.round(clamp(gas, 0, 1) * 1000) / 1000;
    this.brake = Math.round(clamp(brake, 0, 1) * 1000) / 1000;
    this.handbrake = handbrake ? 1 : 0;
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
    this.helloTimer = null;
    this.sendTimer = null;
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
    this.mqtt?.close();
    this.mqtt = null;
    this.emitStatus({ state: 'disconnected' });
  }

  private sendTick(): void {
    if (this.closed || this.mode === 'waiting') return;
    const now = performance.now();
    const minInterval = this.mode === 'direct' ? 14 : 40; // 60 Hz direct UDP, 25 Hz WSS relay
    if (now - this.lastSentAt < minInterval) return;
    this.sendPacket(now);

    if (this.mode === 'direct' && this.mqtt && this.directSince > 0 && now - this.directSince >= DIRECT_STEADY_MS) {
      const m = this.mqtt;
      this.mqtt = null;
      m.close();
    }
  }

  private sendNow(): void {
    if (this.closed || this.mode === 'waiting') return;
    this.sendPacket(performance.now());
  }

  private sendPacket(now: number): void {
    this.lastSentAt = now;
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
    if (this.seq % 30 === 1) msg.p = Math.round(now);
    const raw = JSON.stringify(msg);

    if (this.dc && this.dc.readyState === 'open') {
      try {
        this.dc.send(raw);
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
          if (this.remoteDescSet) {
            void this.pc.addIceCandidate(msg.cand).catch(() => {});
          } else {
            this.pendingIce.push(msg.cand);
          }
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
      case 'bye':
        if (msg.sid === this.sid) {
          this.emitStatus({ state: 'disconnected', reason: 'Desktop closed the session' });
          this.close();
        }
        break;
    }
  }

  private async acceptOffer(sdp: string): Promise<void> {
    try {
      if (this.pc) {
        try { this.pc.close(); } catch { /* ignore */ }
      }
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      this.pc = pc;
      this.remoteDescSet = false;
      this.pendingIce = [];

      pc.ondatachannel = (ev) => {
        const dc = ev.channel;
        this.dc = dc;
        dc.onopen = () => {
          if (this.closed) return;
          this.mode = 'direct';
          this.directSince = performance.now();
          if (this.helloTimer !== null) {
            clearInterval(this.helloTimer);
            this.helloTimer = null;
          }
          this.emitStatus({ state: 'connected', mode: 'direct', rttMs: this.rttMs });
          this.sendNow();
        };
        dc.onmessage = (mev) => {
          if (typeof mev.data !== 'string') return;
          const m = safeParse(mev.data);
          if (m) this.handleMessage(m, 'direct');
        };
        dc.onclose = () => {
          if (this.closed) return;
          if (this.mode === 'direct') {
            if (this.mqtt?.connected) {
              this.mode = 'relay';
              this.emitStatus({ state: 'connected', mode: 'relay', rttMs: this.rttMs });
            } else {
              this.emitStatus({ state: 'disconnected', reason: 'Direct link closed' });
            }
          }
        };
      };

      pc.onicecandidate = (ev) => {
        if (ev.candidate && !this.closed) {
          this.mqtt?.publish(
            hostTopic(this.room),
            JSON.stringify({ t: 'ice', sid: this.sid, cand: ev.candidate.toJSON() }),
          );
        }
      };

      await pc.setRemoteDescription({ type: 'offer', sdp });
      this.remoteDescSet = true;
      const queued = this.pendingIce.splice(0);
      for (const cand of queued) {
        await pc.addIceCandidate(cand).catch(() => {});
      }
      const answer = await pc.createAnswer();
      if (this.closed) return;
      await pc.setLocalDescription(answer);
      this.mqtt?.publish(
        hostTopic(this.room),
        JSON.stringify({ t: 'answer', sid: this.sid, sdp: answer.sdp ?? '' }),
      );
    } catch {
      /* Stay seamlessly on MQTT relay */
    }
  }

  private emitStatus(status: WheelPhoneStatus): void {
    this.cb.onStatus?.(status);
  }
}
