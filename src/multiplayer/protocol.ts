export type F1CarId = 'rb19' | 'w14' | 'sf23' | 'mcl60' | 'amr23';
export const F1_CAR_IDS: readonly F1CarId[] = ['rb19', 'w14', 'sf23', 'mcl60', 'amr23'];

export type RacePhase =
  | 'offline'
  | 'connecting'
  | 'lobby'
  | 'loading'
  | 'countdown'
  | 'racing'
  | 'results';

export const FLAG_REV = 1;
export const FLAG_LAMPS = 2;
export const FLAG_DIRT = 4;
export const FLAG_SLIP = 8;

const STORAGE_NAME_KEY = 'car-simulator-name';
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_RE = /^[A-Z0-9]{4,8}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F]/g;

/**
 * Compact 15-number wire tuple:
 * `[x, y, z, qx, qy, qz, qw, vx, vy, vz, steer, spin, speed, brake, flags]`
 */
export type NetStateTuple = [
  number, number, number,
  number, number, number, number,
  number, number, number,
  number, number, number, number, number,
];

export interface PlayerInfo {
  id: number;
  name: string;
  car: F1CarId;
  color: string;
}

export interface LobbyPlayer extends PlayerInfo {
  ready: boolean;
}

export interface LobbyState {
  room: string;
  players: LobbyPlayer[];
  readyCount: number;
  neededCount: number;
  launchingAt: number | null;
  collisions: boolean;
  selfId: number | null;
  selfColor: string;
  selfName: string;
  selfCar: F1CarId;
  selfReady: boolean;
  pingMs: number;
}

export interface GridAssignment extends PlayerInfo {
  slot: number;
  x: number;
  z: number;
  heading: number;
}

export interface RaceStanding extends PlayerInfo {
  pos: number;
  checkpoint: number;
  progress: number;
  finished: boolean;
  finishMs: number | null;
  gapMs: number | null;
  dnf: boolean;
}

export interface LeaderboardEntry {
  name: string;
  car: F1CarId;
  lapMs: number;
  finishedAt: number;
}

export interface RaceResults {
  winnerId: number | null;
  standings: RaceStanding[];
  leaderboard: LeaderboardEntry[];
}

export interface CutoffInfo {
  winnerId: number;
  winnerName: string;
  winnerCar: F1CarId;
  winnerMs: number;
  cutoffAt: number;
}

export interface CarNetState {
  t: number;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  vx: number;
  vy: number;
  vz: number;
  steer: number;
  spin: number;
  speed: number;
  brake: number;
  rev: boolean;
  lamps: boolean;
  onDirt: boolean;
  slip: number;
}

export interface HitEvent {
  from: number;
  ix: number;
  iy: number;
  iz: number;
}

export interface LocationLike {
  protocol: string;
  host: string;
  hostname: string;
  search: string;
}

function round(value: number, scale: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback;
  const r = Math.round(value * scale) / scale;
  return r === 0 ? 0 : r;
}

export function isF1CarId(value: unknown): value is F1CarId {
  return (
    value === 'rb19' ||
    value === 'w14' ||
    value === 'sf23' ||
    value === 'mcl60' ||
    value === 'amr23'
  );
}

export function createEmptyNetState(): CarNetState {
  return {
    t: 0,
    x: 0,
    y: 0,
    z: 0,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
    vx: 0,
    vy: 0,
    vz: 0,
    steer: 0,
    spin: 0,
    speed: 0,
    brake: 0,
    rev: false,
    lamps: false,
    onDirt: false,
    slip: 0,
  };
}

export function packState(s: CarNetState): NetStateTuple {
  const flags =
    (s.rev ? FLAG_REV : 0) |
    (s.lamps ? FLAG_LAMPS : 0) |
    (s.onDirt ? FLAG_DIRT : 0) |
    (s.slip > 0.45 ? FLAG_SLIP : 0);

  return [
    round(s.x, 1000),
    round(s.y, 1000),
    round(s.z, 1000),
    round(s.qx, 10000),
    round(s.qy, 10000),
    round(s.qz, 10000),
    round(s.qw, 10000, 1),
    round(s.vx, 100),
    round(s.vy, 100),
    round(s.vz, 100),
    round(s.steer, 1000),
    round(s.spin, 1000),
    round(s.speed, 100),
    round(s.brake, 1000),
    flags,
  ];
}

export function unpackState(
  t: number,
  d: readonly number[],
  out?: CarNetState,
): CarNetState | null {
  if (!Number.isFinite(t) || !d || d.length !== 15) return null;
  for (let i = 0; i < 15; i++) {
    const v = d[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  }

  let qx = d[3];
  let qy = d[4];
  let qz = d[5];
  let qw = d[6];
  const qLen = Math.hypot(qx, qy, qz, qw);
  if (qLen < 1e-6) {
    qx = 0;
    qy = 0;
    qz = 0;
    qw = 1;
  } else {
    const inv = 1 / qLen;
    qx *= inv;
    qy *= inv;
    qz *= inv;
    qw *= inv;
  }

  const target = out ?? createEmptyNetState();
  const flags = d[14] | 0;

  target.t = t;
  target.x = d[0];
  target.y = d[1];
  target.z = d[2];
  target.qx = qx;
  target.qy = qy;
  target.qz = qz;
  target.qw = qw;
  target.vx = d[7];
  target.vy = d[8];
  target.vz = d[9];
  target.steer = d[10];
  target.spin = d[11];
  target.speed = d[12];
  target.brake = d[13];
  target.rev = (flags & FLAG_REV) !== 0;
  target.lamps = (flags & FLAG_LAMPS) !== 0;
  target.onDirt = (flags & FLAG_DIRT) !== 0;
  target.slip = (flags & FLAG_SLIP) !== 0 ? 1 : 0;

  return target;
}

export function sanitizePlayerName(raw: string): string {
  if (typeof raw !== 'string') return 'Driver';
  const cleaned = raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, 18).trim();
  return cleaned.length > 0 ? cleaned : 'Driver';
}

export function normalizeRoomCode(raw?: string | null): string {
  if (typeof raw !== 'string') return 'public';
  const upper = raw.trim().toUpperCase();
  if (!upper || upper === 'PUBLIC') return 'public';
  return ROOM_CODE_RE.test(upper) ? upper : 'public';
}

export function randomRoomCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

export function readSavedPlayerName(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(STORAGE_NAME_KEY);
      if (saved && saved.replace(CONTROL_CHARS_RE, '').trim().length > 0) {
        return sanitizePlayerName(saved);
      }
    }
  } catch {
    // Private browsing or unavailable storage
  }

  const generated = `Driver-${100 + Math.floor(Math.random() * 900)}`;
  savePlayerName(generated);
  return generated;
}

export function savePlayerName(name: string): void {
  const clean = sanitizePlayerName(name);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_NAME_KEY, clean);
    }
  } catch {
    // Private browsing or unavailable storage
  }
}

function isWsUrl(url: string | undefined): url is string {
  return typeof url === 'string' && (url.startsWith('ws://') || url.startsWith('wss://'));
}

export function resolveMultiplayerUrl(
  loc?: LocationLike,
  envUrl?: string,
): string | null {
  const locationObj =
    loc ??
    (typeof window !== 'undefined' && window.location ? window.location : undefined);

  if (locationObj?.search) {
    const params = new URLSearchParams(locationObj.search);
    if (params.get('solo') === '1') return null;
    const mpParam = params.get('mp')?.trim();
    if (isWsUrl(mpParam)) return mpParam;
  }

  const resolvedEnv =
    envUrl !== undefined
      ? envUrl.trim()
      : (import.meta as { env?: Record<string, string> }).env?.VITE_MULTIPLAYER_URL?.trim();
  if (isWsUrl(resolvedEnv)) return resolvedEnv;

  if (!locationObj) return null;
  if (locationObj.hostname.toLowerCase().endsWith('.github.io')) return null;
  if (!locationObj.host) return null;

  const wsProto = locationObj.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${locationObj.host}/ws`;
}
