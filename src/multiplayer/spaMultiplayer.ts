import {
  MultiplayerClient,
  type CountdownInfo,
  type GridLoadingInfo,
  type GridReadyStatus,
  type RacerFinishedInfo,
  type ResumedSessionInfo,
  type StandingsInfo,
} from './client';
import { LinkNotice } from './linkNotice';
import { LobbyUi } from './lobbyUi';
import {
  isF1CarId,
  normalizeRoomCode,
  randomRoomCode,
  readSavedPlayerName,
  savePlayerName,
  type CarNetState,
  type CutoffInfo,
  type F1CarId,
  type GridAssignment,
  type HitEvent,
  type PlayerInfo,
  type RacePhase,
  type RaceResults,
} from './protocol';
import { t } from '../ui/i18n';

const F1_CAR_STORAGE_KEY = 'car-simulator-f1-car';

export interface SpaRaceListeners {
  onPhase?: (phase: RacePhase) => void;
  onGridReadyStatus?: (status: GridReadyStatus) => void;
  onCountdown?: (info: CountdownInfo) => void;
  onLights?: (lights: number) => void;
  onRaceGo?: (raceStartAt: number) => void;
  onStandings?: (info: StandingsInfo) => void;
  onRacerFinished?: (info: RacerFinishedInfo) => void;
  onCutoff?: (info: CutoffInfo) => void;
  onResults?: (results: RaceResults) => void;
  onResumed?: (info: ResumedSessionInfo) => void;
  onResumeFailed?: (reason: string) => void;
  onPeerJoin?: (peer: PlayerInfo) => void;
  onPeerLeave?: (id: number) => void;
  onPeerMeta?: (peer: PlayerInfo) => void;
  onPeerState?: (id: number, state: CarNetState, arrivalMs: number, sourceTimeMs?: number) => void;
  onHit?: (hit: HitEvent) => void;
  onCollisionsChange?: (collisions: boolean) => void;
}

export interface SpaRaceSession {
  client: MultiplayerClient;
  raceId: string;
  selfId: number;
  car: F1CarId;
  grid: GridAssignment[];
  collisions: boolean;
  initialPhase: 'loading' | 'countdown';
  gridReadyCount: number;
  gridTotalCount: number;
  initialLights: number;
  initialPreStartEndsAt: number | null;
  startedAt: number | null;
  onReturnToLobby: () => void;
  bufferedStandings?: StandingsInfo | null;
  bufferedCutoff?: CutoffInfo | null;
  bufferedResults?: RaceResults | null;
  bufferedSelfFinished?: RacerFinishedInfo | null;
  attachListeners?: (listeners: SpaRaceListeners | null) => void;
}

function readSavedF1Car(): F1CarId {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(F1_CAR_STORAGE_KEY);
      if (isF1CarId(saved)) return saved;
    }
  } catch {
    // Private browsing or unavailable storage
  }
  return 'rb19';
}

function saveF1Car(car: F1CarId): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(F1_CAR_STORAGE_KEY, car);
    }
  } catch {
    // Private browsing or unavailable storage
  }
}

function buildLobbyUrlSearch(room: string, currentSearch: string): string {
  const current = new URLSearchParams(currentSearch);
  const next = new URLSearchParams();
  next.set('mode', 'multiplayer');
  const normalized = normalizeRoomCode(room);
  if (normalized !== 'public') {
    next.set('room', normalized);
  }
  const mpOverride = current.get('mp');
  if (mpOverride && mpOverride !== '1') {
    next.set('mp', mpOverride);
  }
  return `?${next.toString()}`;
}

export function runSpaMultiplayer(): void {
  const params = new URLSearchParams(location.search);
  const initialRoom = normalizeRoomCode(params.get('room'));
  const initialName = readSavedPlayerName();
  let selectedCar: F1CarId = readSavedF1Car();

  // Keep #loading cleanly hidden behind #mp-lobby while in the lobby
  document.documentElement.classList.add('at-home');

  let raceLaunched = false;
  let activeSession: SpaRaceSession | null = null;
  let activeListeners: SpaRaceListeners | null = null;
  const bufferedPeerJoins = new Map<number, PlayerInfo>();
  const bufferedPeerLeaves = new Set<number>();
  const bufferedPeerStates = new Map<
    number,
    { state: CarNetState; arrivalMs: number; sourceTimeMs?: number }
  >();

  const updateRoomUrl = (room: string) => {
    const search = buildLobbyUrlSearch(room, location.search);
    try {
      history.replaceState(null, '', search);
    } catch {
      // Ignore history errors in restricted frames
    }
  };

  const navigateToFreshLobby = () => {
    activeListeners = null;
    client.disconnect();
    const current = new URLSearchParams(location.search);
    const next = new URLSearchParams();
    next.set('mode', 'multiplayer');
    const mpOverride = current.get('mp');
    if (mpOverride && mpOverride !== '1') {
      next.set('mp', mpOverride);
    }
    const url = new URL(location.href);
    url.search = next.toString();
    location.assign(url.toString());
  };

  let lobbyUi: LobbyUi | null = null;
  const linkNotice = new LinkNotice(navigateToFreshLobby);

  const launchRaceSession = (params: {
    raceId: string;
    selfId: number;
    grid: GridAssignment[];
    collisions: boolean;
    initialPhase: 'loading' | 'countdown';
    gridReadyCount: number;
    gridTotalCount: number;
    initialLights: number;
    initialPreStartMs?: number;
  }) => {
    raceLaunched = true;

    const selfSlot = params.grid.find((g) => g.id === params.selfId);
    const raceCar = selfSlot ? selfSlot.car : selectedCar;

    bufferedPeerJoins.clear();
    bufferedPeerLeaves.clear();
    bufferedPeerStates.clear();

    const session: SpaRaceSession = {
      client,
      raceId: params.raceId,
      selfId: params.selfId,
      car: raceCar,
      grid: params.grid,
      collisions: params.collisions,
      initialPhase: params.initialPhase,
      gridReadyCount: params.gridReadyCount,
      gridTotalCount: params.gridTotalCount,
      initialLights: params.initialLights,
      initialPreStartEndsAt:
        params.initialPreStartMs && params.initialPreStartMs > 0
          ? Date.now() + params.initialPreStartMs
          : null,
      startedAt: null,
      bufferedStandings: null,
      bufferedCutoff: null,
      bufferedResults: null,
      bufferedSelfFinished: null,
      onReturnToLobby: navigateToFreshLobby,
      attachListeners: (listeners) => {
        activeListeners = listeners;
        if (!listeners) return;
        for (const peer of bufferedPeerJoins.values()) {
          listeners.onPeerJoin?.(peer);
        }
        bufferedPeerJoins.clear();
        for (const id of bufferedPeerLeaves) {
          listeners.onPeerLeave?.(id);
        }
        bufferedPeerLeaves.clear();
        for (const [id, entry] of bufferedPeerStates) {
          listeners.onPeerState?.(id, entry.state, entry.arrivalMs, entry.sourceTimeMs);
        }
        bufferedPeerStates.clear();
      },
    };
    activeSession = session;

    lobbyUi?.dispose();
    lobbyUi = null;

    // Reveal #loading cleanly while Spa loads
    document.documentElement.classList.remove('at-home');

    void import('../start').then(({ start }) => start(session));
  };

  const client = new MultiplayerClient({
    room: initialRoom,
    car: selectedCar,
    name: initialName,
    callbacks: {
      onLobby: (lobby) => {
        if (!raceLaunched) {
          selectedCar = lobby.selfCar;
          lobbyUi?.updateLobby(lobby, client.getPhase());
        }
      },
      onPhase: (phase) => {
        if (!raceLaunched) {
          lobbyUi?.updateLobby(client.getLobbyState(), phase);
        } else {
          activeListeners?.onPhase?.(phase);
        }
      },
      onLocked: () => {
        if (!raceLaunched) {
          lobbyUi?.showNotice(t('Race already under way: it cannot be joined any more. You are in a new lobby instead.'));
        }
      },
      onLoading: (info: GridLoadingInfo) => {
        if (raceLaunched) return;
        launchRaceSession({
          raceId: info.raceId,
          selfId: info.selfId,
          grid: info.grid,
          collisions: info.collisions,
          initialPhase: 'loading',
          gridReadyCount: info.readyCount,
          gridTotalCount: info.totalCount,
          initialLights: 0,
        });
      },
      onGridReadyStatus: (status: GridReadyStatus) => {
        if (activeListeners) {
          activeListeners.onGridReadyStatus?.(status);
        } else if (activeSession) {
          activeSession.gridReadyCount = status.readyCount;
          activeSession.gridTotalCount = status.totalCount;
        }
      },
      onCountdown: (info: CountdownInfo) => {
        if (!raceLaunched) {
          launchRaceSession({
            raceId: info.raceId,
            selfId: info.selfId,
            grid: info.grid,
            collisions: info.collisions,
            initialPhase: 'countdown',
            gridReadyCount: info.grid.length,
            gridTotalCount: info.grid.length,
            initialLights: info.lights,
            initialPreStartMs: info.preStartMs,
          });
          return;
        }
        if (activeListeners) {
          activeListeners.onCountdown?.(info);
        } else if (activeSession) {
          activeSession.initialPhase = 'countdown';
          activeSession.initialLights = info.lights;
          activeSession.initialPreStartEndsAt =
            info.preStartMs > 0 ? Date.now() + info.preStartMs : null;
          activeSession.grid = info.grid;
        }
      },
      onLights: (lights) => {
        if (activeListeners) {
          activeListeners.onLights?.(lights);
        } else if (activeSession) {
          activeSession.initialLights = lights;
        }
      },
      onRaceGo: (raceStartAt) => {
        if (activeListeners) {
          activeListeners.onRaceGo?.(raceStartAt);
        } else if (activeSession) {
          activeSession.startedAt = raceStartAt;
        }
      },
      onStandings: (info) => {
        if (activeListeners) {
          activeListeners.onStandings?.(info);
        } else if (activeSession) {
          activeSession.bufferedStandings = info;
        }
      },
      onRacerFinished: (info) => {
        if (activeListeners) {
          activeListeners.onRacerFinished?.(info);
        } else if (activeSession && info.id === activeSession.selfId) {
          activeSession.bufferedSelfFinished = info;
        }
      },
      onCutoff: (info) => {
        if (activeListeners) {
          activeListeners.onCutoff?.(info);
        } else if (activeSession) {
          activeSession.bufferedCutoff = info;
        }
      },
      onResults: (results) => {
        if (activeListeners) {
          activeListeners.onResults?.(results);
        } else if (activeSession) {
          activeSession.bufferedResults = results;
        }
      },
      onResumed: (info) => {
        if (activeListeners) {
          activeListeners.onResumed?.(info);
        } else if (activeSession) {
          activeSession.collisions = info.collisions;
          if (info.grid.length > 0) activeSession.grid = info.grid;
          if (info.phase === 'countdown') {
            activeSession.initialPhase = 'countdown';
            activeSession.initialLights = info.lights;
            activeSession.initialPreStartEndsAt =
              info.preStartMs > 0 ? Date.now() + info.preStartMs : null;
          } else if (info.phase === 'loading') {
            activeSession.gridReadyCount = info.readyCount;
            activeSession.gridTotalCount = info.totalCount;
          } else if (info.phase === 'racing') {
            activeSession.startedAt = info.raceStartAt ?? Date.now() - info.raceMs;
            activeSession.bufferedStandings = {
              raceMs: info.raceMs,
              cutoffAt: info.cutoffAt,
              list: info.standings,
            };
            if (info.cutoff) activeSession.bufferedCutoff = info.cutoff;
            if (info.selfFinished) activeSession.bufferedSelfFinished = info.selfFinished;
          } else if (info.phase === 'results' && info.results) {
            activeSession.bufferedResults = info.results;
          }
        }
      },
      onResumeFailed: (reason) => {
        activeListeners?.onResumeFailed?.(reason);
      },
      onLinkState: (state) => linkNotice.show(state),
      onPeerJoin: (peer) => {
        if (activeListeners) {
          activeListeners.onPeerJoin?.(peer);
        } else if (activeSession) {
          bufferedPeerLeaves.delete(peer.id);
          bufferedPeerJoins.set(peer.id, peer);
        }
      },
      onPeerLeave: (id) => {
        if (activeListeners) {
          activeListeners.onPeerLeave?.(id);
        } else if (activeSession) {
          bufferedPeerJoins.delete(id);
          bufferedPeerStates.delete(id);
          bufferedPeerLeaves.add(id);
        }
      },
      onPeerMeta: (peer) => {
        if (activeListeners) {
          activeListeners.onPeerMeta?.(peer);
        } else if (activeSession) {
          const slot = activeSession.grid.find((g) => g.id === peer.id);
          if (slot) {
            slot.name = peer.name;
            slot.car = peer.car;
            slot.color = peer.color;
          }
          if (bufferedPeerJoins.has(peer.id)) {
            bufferedPeerJoins.set(peer.id, peer);
          }
        }
      },
      onPeerState: (id, state, arrivalMs, sourceTimeMs) => {
        if (activeListeners) {
          activeListeners.onPeerState?.(id, state, arrivalMs, sourceTimeMs);
        } else if (activeSession && !bufferedPeerLeaves.has(id)) {
          // Copy fields because MultiplayerClient reuses its scratchState across frames
          bufferedPeerStates.set(id, { state: { ...state }, arrivalMs, sourceTimeMs });
        }
      },
      onHit: (hit) => {
        activeListeners?.onHit?.(hit);
      },
      onCollisionsChange: (collisions) => {
        if (activeListeners) {
          activeListeners.onCollisionsChange?.(collisions);
        } else if (activeSession) {
          activeSession.collisions = collisions;
        }
      },
    },
  });

  lobbyUi = new LobbyUi({
    onName: (name) => {
      savePlayerName(name);
      client.setName(name);
    },
    onCar: (car) => {
      selectedCar = car;
      saveF1Car(car);
      client.setCar(car);
    },
    onReady: (ready) => {
      client.setReady(ready);
    },
    onRoom: (room) => {
      const code = normalizeRoomCode(room);
      updateRoomUrl(code);
      client.setRoom(code);
    },
    onNewPrivateRoom: () => {
      const code = randomRoomCode();
      updateRoomUrl(code);
      client.setRoom(code);
    },
    onCopyInvite: () => {
      const base = new URL(client.getInviteUrl(), location.href);
      const room = base.searchParams.get('room');
      base.search = buildLobbyUrlSearch(room ?? 'public', location.search);
      const inviteUrl = base.toString();
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(inviteUrl).catch(() => {});
      }
    },
    onCollisions: (on) => {
      client.setCollisions(on);
    },
    onBackHome: () => {
      client.disconnect();
      lobbyUi?.dispose();
      lobbyUi = null;
      location.assign('./');
    },
  });

  lobbyUi.updateLobby(client.getLobbyState(), client.getPhase());
  client.connect();
}
