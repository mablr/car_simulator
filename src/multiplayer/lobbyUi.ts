import { F1_2023_CARS, type F1TeamMeta } from '../physics/carSpec';
import { isHandheld } from '../render/quality';
import { LandscapeGuard } from '../ui/landscapeGuard';
import {
  isF1CarId,
  normalizeRoomCode,
  sanitizePlayerName,
  type F1CarId,
  type LeaderboardEntry,
  type LobbyState,
  type RacePhase,
} from './protocol';
import { t } from '../ui/i18n';

export interface LobbyUiCallbacks {
  onName(name: string): void;
  onCar(car: F1CarId): void;
  onReady(ready: boolean): void;
  onRoom(room: string): void;
  onNewPrivateRoom(): void;
  onCopyInvite(): void;
  onCollisions(on: boolean): void;
  onBackHome(): void;
}

const F1_BY_ID = new Map<F1CarId, F1TeamMeta>(F1_2023_CARS.map((c) => [c.id, c]));

export function formatSpaLapMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '--:--.---';
  const totalMs = Math.round(ms);
  const mins = Math.floor(totalMs / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const millis = totalMs % 1000;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export class LobbyUi {
  private readonly root: HTMLDivElement;
  private readonly landscape: LandscapeGuard;
  private readonly callbacks: LobbyUiCallbacks;

  private readonly roomBadgeEl: HTMLElement;
  private readonly connEl: HTMLElement;
  private readonly connDotEl: HTMLElement;
  private readonly connTextEl: HTMLElement;
  private readonly noticeEl: HTMLElement;
  private readonly noticeTextEl: HTMLElement;
  private readonly carButtons = new Map<F1CarId, HTMLButtonElement>();
  private readonly nickInput: HTMLInputElement;
  private readonly publicBtn: HTMLButtonElement;
  private readonly privateBtn: HTMLButtonElement;
  private readonly roomInput: HTMLInputElement;
  private readonly joinBtn: HTMLButtonElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly collisionsBtn: HTMLButtonElement;
  private readonly rosterEl: HTMLUListElement;
  private readonly rosterCountEl: HTMLElement;
  private readonly progressTextEl: HTMLElement;
  private readonly progressFillEl: HTMLElement;
  private readonly launchBannerEl: HTMLElement;
  private readonly readyBtn: HTMLButtonElement;
  private readonly leaderboardEl: HTMLOListElement;

  private currentCar: F1CarId = 'rb19';
  private currentReady = false;
  private currentCollisions = true;
  private currentPhase: RacePhase = 'connecting';
  private launchingAt: number | null = null;
  private launchTimer: ReturnType<typeof setInterval> | null = null;
  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private leaderboardLoadedExternally = false;
  private fetchController: AbortController | null = null;
  private disposed = false;

  constructor(callbacks: LobbyUiCallbacks) {
    this.callbacks = callbacks;
    this.landscape = new LandscapeGuard(undefined, isHandheld());

    document.getElementById('mp-lobby')?.remove();
    const root = document.createElement('div');
    root.id = 'mp-lobby';
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', t('Spa-Francorchamps F1 Grand Prix lobby'));

    root.innerHTML = `
      <header class="mp-header">
        <button type="button" id="mp-back-btn" class="mp-pill-btn">${t('← Home')}</button>
        <div class="mp-title-wrap">
          <h1>Spa-Francorchamps · ${t('F1 Grand Prix')} <span class="mp-lap-tag">${t('1 Lap')}</span></h1>
        </div>
        <div class="mp-header-meta">
          <span id="mp-room-badge" class="mp-room-badge">${t('Public lobby')}</span>
          <span id="mp-conn-status" class="mp-conn" data-state="connecting">
            <i class="mp-conn-dot" aria-hidden="true"></i>
            <span class="mp-conn-text">${t('Connecting…')}</span>
          </span>
        </div>
      </header>

      <div id="mp-notice" class="mp-notice" role="status" aria-live="polite" hidden>
        <span class="mp-notice-text"></span>
        <button type="button" class="mp-notice-close" aria-label="${t('Close')}">×</button>
      </div>

      <div class="mp-grid">
        <section class="mp-col mp-col-left" aria-label="${t('Choice of Formula 1 car')}">
          <div class="mp-section-head">
            <h2>${t('Choose your Formula 1 car')}</h2>
            <span class="mp-section-sub">${t('2023 season · top 5 constructors')}</span>
          </div>
          <div class="f1-cards" id="mp-f1-cards"></div>
        </section>

        <section class="mp-col mp-col-right" aria-label="${t('Lobby and start')}">
          <div class="mp-right-scroll">
            <div class="mp-panel mp-controls-panel">
              <div class="mp-field-row">
                <label class="mp-field" for="mp-nick">
                  <span>${t('Nickname')}</span>
                  <input id="mp-nick" type="text" maxlength="18" autocomplete="nickname" spellcheck="false" placeholder="${t('Driver')}" />
                </label>
                <button type="button" id="mp-collisions" class="option mp-switch" role="switch" aria-checked="true">
                  <span>${t('Collisions between cars')}</span>
                  <i aria-hidden="true"></i>
                </button>
              </div>

              <div class="mp-room-bar">
                <button type="button" id="mp-room-public" class="mp-seg-btn" aria-pressed="true">${t('Public')}</button>
                <button type="button" id="mp-room-private" class="mp-seg-btn">${t('Private lobby')}</button>
                <div class="mp-room-join-wrap">
                  <input id="mp-room-code" type="text" maxlength="8" autocomplete="off" spellcheck="false" placeholder="CODE" aria-label="${t('Code of the private lobby')}" />
                  <button type="button" id="mp-room-join" class="mp-seg-btn">${t('Join')}</button>
                </div>
                <button type="button" id="mp-copy-invite" class="mp-seg-btn mp-copy-btn">${t('Copy link')}</button>
              </div>
            </div>

            <div class="mp-panel mp-roster-panel">
              <div class="mp-section-head">
                <h2>${t('Drivers here')}</h2>
                <span id="mp-roster-count" class="mp-section-sub">${t('{n} drivers', { n: 0 })}</span>
              </div>
              <ul class="mp-roster" id="mp-roster"></ul>
            </div>

            <div class="mp-panel mp-records-panel">
              <div class="mp-section-head">
                <h2>${t('Top 5 lap records')}</h2>
                <span class="mp-section-sub">${t('Best lap')}</span>
              </div>
              <ol class="mp-leaderboard" id="mp-leaderboard"></ol>
            </div>
          </div>

          <div class="mp-launch-box">
            <div id="mp-launch-banner" class="mp-launch-banner" hidden></div>
            <div class="mp-progress">
              <div class="mp-progress-head">
                <span id="mp-progress-text">${t('{n} / {all} ready (50% needed)', { n: 0, all: 1 })}</span>
              </div>
              <div class="mp-progress-track">
                <i id="mp-progress-fill"></i>
              </div>
            </div>
            <button type="button" id="mp-ready-btn" class="mp-ready-btn" aria-pressed="false">${t('Ready')}</button>
          </div>
        </section>
      </div>
    `;

    this.root = root;
    this.roomBadgeEl = root.querySelector<HTMLElement>('#mp-room-badge')!;
    this.connEl = root.querySelector<HTMLElement>('#mp-conn-status')!;
    this.connDotEl = root.querySelector<HTMLElement>('.mp-conn-dot')!;
    this.connTextEl = root.querySelector<HTMLElement>('.mp-conn-text')!;
    this.noticeEl = root.querySelector<HTMLElement>('#mp-notice')!;
    this.noticeTextEl = root.querySelector<HTMLElement>('.mp-notice-text')!;
    this.nickInput = root.querySelector<HTMLInputElement>('#mp-nick')!;
    this.publicBtn = root.querySelector<HTMLButtonElement>('#mp-room-public')!;
    this.privateBtn = root.querySelector<HTMLButtonElement>('#mp-room-private')!;
    this.roomInput = root.querySelector<HTMLInputElement>('#mp-room-code')!;
    this.joinBtn = root.querySelector<HTMLButtonElement>('#mp-room-join')!;
    this.copyBtn = root.querySelector<HTMLButtonElement>('#mp-copy-invite')!;
    this.collisionsBtn = root.querySelector<HTMLButtonElement>('#mp-collisions')!;
    this.rosterEl = root.querySelector<HTMLUListElement>('#mp-roster')!;
    this.rosterCountEl = root.querySelector<HTMLElement>('#mp-roster-count')!;
    this.progressTextEl = root.querySelector<HTMLElement>('#mp-progress-text')!;
    this.progressFillEl = root.querySelector<HTMLElement>('#mp-progress-fill')!;
    this.launchBannerEl = root.querySelector<HTMLElement>('#mp-launch-banner')!;
    this.readyBtn = root.querySelector<HTMLButtonElement>('#mp-ready-btn')!;
    this.leaderboardEl = root.querySelector<HTMLOListElement>('#mp-leaderboard')!;

    this.buildCarCards(root.querySelector<HTMLElement>('#mp-f1-cards')!);
    this.bindEvents();
    this.renderLeaderboard([]);

    document.body.append(root);
    this.fetchInitialLeaderboard();
  }

  private buildCarCards(container: HTMLElement): void {
    const statRow = (label: string, value: number, accent: string) => {
      const clamped = Math.max(0, Math.min(100, Math.round(value)));
      return `
        <div class="f1-stat">
          <span>${label}</span>
          <div class="f1-stat-bar"><i style="width:${clamped}%;background:${accent}"></i></div>
          <b>${clamped}</b>
        </div>`;
    };

    for (const car of F1_2023_CARS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'f1-card';
      btn.dataset.car = car.id;
      btn.setAttribute('aria-pressed', String(car.id === this.currentCar));
      btn.style.setProperty('--team-primary', car.primaryHex);
      btn.style.setProperty('--team-accent', car.accentHex);

      btn.innerHTML = `
        <span class="f1-card-stripe" aria-hidden="true"></span>
        <div class="f1-card-main">
          <div class="f1-card-top">
            <span class="f1-rank">P${car.rank} 2023</span>
            <span class="f1-number">#${car.number}</span>
            <span class="f1-driver">${car.driver}</span>
          </div>
          <div class="f1-card-title">
            <strong>${car.name}</strong>
            <small>${car.team}</small>
          </div>
          <div class="f1-stats">
            ${statRow(t('Speed'), car.stats.speed, car.accentHex)}
            ${statRow(t('Downforce'), car.stats.aero, car.accentHex)}
            ${statRow(t('Traction'), car.stats.traction, car.accentHex)}
          </div>
        </div>
      `;

      btn.addEventListener('click', () => {
        if (this.disposed) return;
        this.selectCarVisual(car.id);
        this.callbacks.onCar(car.id);
      });

      this.carButtons.set(car.id, btn);
      container.append(btn);
    }
  }

  private bindEvents(): void {
    const backBtn = this.root.querySelector<HTMLButtonElement>('#mp-back-btn')!;
    backBtn.addEventListener('click', () => {
      if (this.disposed) return;
      this.callbacks.onBackHome();
    });

    const closeNotice = this.root.querySelector<HTMLButtonElement>('.mp-notice-close')!;
    closeNotice.addEventListener('click', () => {
      this.noticeEl.hidden = true;
    });

    const commitName = () => {
      const cleaned = sanitizePlayerName(this.nickInput.value);
      this.nickInput.value = cleaned;
      this.callbacks.onName(cleaned);
    };
    this.nickInput.addEventListener('blur', commitName);
    this.nickInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitName();
        this.nickInput.blur();
      }
    });

    this.publicBtn.addEventListener('click', () => {
      if (this.disposed) return;
      this.roomInput.value = '';
      this.callbacks.onRoom('public');
    });

    this.privateBtn.addEventListener('click', () => {
      if (this.disposed) return;
      this.callbacks.onNewPrivateRoom();
    });

    const submitRoom = () => {
      const raw = this.roomInput.value.trim();
      if (!raw) return;
      const code = normalizeRoomCode(raw);
      this.roomInput.value = code === 'public' ? '' : code;
      this.callbacks.onRoom(code);
    };
    this.joinBtn.addEventListener('click', submitRoom);
    this.roomInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitRoom();
        this.roomInput.blur();
      }
    });

    this.copyBtn.addEventListener('click', () => {
      if (this.disposed) return;
      this.callbacks.onCopyInvite();
      this.copyBtn.textContent = t('Link copied!');
      this.copyBtn.classList.add('copied');
      if (this.copyResetTimer !== null) clearTimeout(this.copyResetTimer);
      this.copyResetTimer = setTimeout(() => {
        this.copyResetTimer = null;
        if (!this.disposed) {
          this.copyBtn.textContent = t('Copy link');
          this.copyBtn.classList.remove('copied');
        }
      }, 2200);
    });

    this.collisionsBtn.addEventListener('click', () => {
      if (this.disposed) return;
      const next = !this.currentCollisions;
      this.currentCollisions = next;
      this.collisionsBtn.setAttribute('aria-checked', String(next));
      this.callbacks.onCollisions(next);
    });

    this.readyBtn.addEventListener('click', () => {
      if (this.disposed || this.readyBtn.disabled) return;
      const next = !this.currentReady;
      this.currentReady = next;
      this.syncReadyButton();
      this.callbacks.onReady(next);
    });
  }

  private selectCarVisual(carId: F1CarId): void {
    this.currentCar = carId;
    for (const [id, btn] of this.carButtons) {
      btn.setAttribute('aria-pressed', String(id === carId));
    }
  }

  private syncReadyButton(): void {
    const canToggle = this.currentPhase === 'lobby';
    this.readyBtn.disabled = !canToggle;
    this.readyBtn.setAttribute('aria-pressed', String(this.currentReady));
    this.readyBtn.classList.toggle('is-ready', this.currentReady);
    if (!canToggle && this.currentPhase === 'connecting') {
      this.readyBtn.textContent = t('Connecting to the server…');
    } else if (!canToggle && this.currentPhase === 'offline') {
      this.readyBtn.textContent = t('Server offline');
    } else if (this.currentReady) {
      this.readyBtn.textContent = t('Not ready after all (Ready ✓)');
    } else {
      this.readyBtn.textContent = t('Ready');
    }
  }

  private updateLaunchCountdown(): void {
    if (this.launchingAt === null || this.currentPhase !== 'lobby') {
      this.launchBannerEl.hidden = true;
      this.stopLaunchTimer();
      return;
    }

    const remMs = Math.max(0, this.launchingAt - Date.now());
    const remSec = Math.ceil(remMs / 1000);
    this.launchBannerEl.hidden = false;
    this.launchBannerEl.textContent =
      remSec > 0
        ? t('To the grid in {n} s…', { n: remSec })
        : t('To the grid…');
  }

  private startLaunchTimer(): void {
    if (this.launchTimer !== null) return;
    this.launchTimer = setInterval(() => {
      if (this.disposed) {
        this.stopLaunchTimer();
        return;
      }
      this.updateLaunchCountdown();
    }, 100);
  }

  private stopLaunchTimer(): void {
    if (this.launchTimer !== null) {
      clearInterval(this.launchTimer);
      this.launchTimer = null;
    }
  }

  private fetchInitialLeaderboard(): void {
    if (typeof fetch !== 'function') return;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.fetchController = controller;
    fetch('/api/leaderboard?limit=5', controller ? { signal: controller.signal } : undefined)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { leaderboard?: unknown } | null) => {
        if (this.disposed || this.leaderboardLoadedExternally || !data || !Array.isArray(data.leaderboard)) {
          return;
        }
        const entries: LeaderboardEntry[] = [];
        for (const raw of data.leaderboard) {
          if (!raw || typeof raw !== 'object') continue;
          const item = raw as Record<string, unknown>;
          if (typeof item.lapMs !== 'number' || !Number.isFinite(item.lapMs)) continue;
          entries.push({
            name: typeof item.name === 'string' ? sanitizePlayerName(item.name) : 'Driver',
            car: isF1CarId(item.car) ? item.car : 'rb19',
            lapMs: item.lapMs,
            finishedAt: typeof item.finishedAt === 'number' && Number.isFinite(item.finishedAt) ? item.finishedAt : 0,
          });
        }
        this.renderLeaderboard(entries);
      })
      .catch(() => {
        // Offline or static hosting without backend: fail silently
      });
  }

  private renderLeaderboard(entries: readonly LeaderboardEntry[]): void {
    this.leaderboardEl.replaceChildren();
    const top5 = entries.slice(0, 5);
    if (top5.length === 0) {
      const li = document.createElement('li');
      li.className = 'mp-lb-empty';
      li.textContent = t('No record yet. Be the first!');
      this.leaderboardEl.append(li);
      return;
    }

    for (let i = 0; i < top5.length; i++) {
      const entry = top5[i];
      const meta = F1_BY_ID.get(entry.car) ?? F1_2023_CARS[0];
      const li = document.createElement('li');
      li.className = 'mp-lb-row';

      const rank = document.createElement('span');
      rank.className = 'mp-lb-rank';
      rank.textContent = `#${i + 1}`;

      const dot = document.createElement('i');
      dot.className = 'mp-lb-dot';
      dot.style.background = meta.accentHex;

      const name = document.createElement('span');
      name.className = 'mp-lb-name';
      name.textContent = entry.name;

      const carLabel = document.createElement('span');
      carLabel.className = 'mp-lb-car';
      carLabel.textContent = meta.name;

      const time = document.createElement('span');
      time.className = 'mp-lb-time';
      time.textContent = formatSpaLapMs(entry.lapMs);

      li.append(rank, dot, name, carLabel, time);
      this.leaderboardEl.append(li);
    }
  }

  updateLobby(state: LobbyState, phase: RacePhase): void {
    if (this.disposed) return;

    this.currentPhase = phase;
    this.currentReady = state.selfReady;
    this.currentCollisions = state.collisions;
    this.selectCarVisual(state.selfCar);

    // Header room badge
    const isPublic = state.room === 'public';
    this.roomBadgeEl.textContent = isPublic ? t('Public lobby') : t('Lobby {room}', { room: state.room });
    this.publicBtn.setAttribute('aria-pressed', String(isPublic));
    this.privateBtn.setAttribute('aria-pressed', String(!isPublic));

    // Connection status & ping
    this.connEl.dataset.state = phase;
    if (phase === 'offline') {
      this.connTextEl.textContent = t('Offline');
    } else if (phase === 'connecting') {
      this.connTextEl.textContent = t('Connecting…');
    } else {
      this.connTextEl.textContent =
        state.pingMs > 0 ? t('Online · {n} ms', { n: Math.round(state.pingMs) }) : t('Online');
    }
    this.connDotEl.setAttribute('aria-hidden', 'true');

    // Nickname (never clobber active typing)
    if (document.activeElement !== this.nickInput && this.nickInput.value !== state.selfName) {
      this.nickInput.value = state.selfName;
    }

    // Collisions switch
    this.collisionsBtn.setAttribute('aria-checked', String(state.collisions));

    // Roster
    this.rosterEl.replaceChildren();
    const players = state.players;
    const count = players.length;
    this.rosterCountEl.textContent = t(count === 1 ? '{n} driver' : '{n} drivers', { n: count });

    if (count === 0) {
      const li = document.createElement('li');
      li.className = 'mp-roster-empty';
      li.textContent =
        phase === 'offline'
          ? t('The multiplayer server cannot be reached.')
          : t('Waiting for drivers…');
      this.rosterEl.append(li);
    } else {
      for (const p of players) {
        const li = document.createElement('li');
        li.className = 'mp-roster-item';
        const isSelf = state.selfId !== null && p.id === state.selfId;
        if (isSelf) li.classList.add('is-self');

        const dot = document.createElement('i');
        dot.className = 'mp-roster-dot';
        dot.style.background = p.color;

        const nameWrap = document.createElement('span');
        nameWrap.className = 'mp-roster-name';
        nameWrap.textContent = isSelf ? t('{name} (you)', { name: p.name }) : p.name;

        const carMeta = F1_BY_ID.get(p.car) ?? F1_2023_CARS[0];
        const carEl = document.createElement('span');
        carEl.className = 'mp-roster-car';
        carEl.textContent = carMeta.name;

        const pill = document.createElement('span');
        pill.className = p.ready ? 'mp-ready-pill is-ready' : 'mp-ready-pill';
        pill.textContent = t(p.ready ? 'Ready ✓' : 'Waiting');

        li.append(dot, nameWrap, carEl, pill);
        this.rosterEl.append(li);
      }
    }

    // 50% Launch Progress Bar
    const needed = Math.max(1, state.neededCount);
    const pct = Math.max(0, Math.min(100, (state.readyCount / needed) * 100));
    this.progressTextEl.textContent = t('{n} / {all} ready (50% needed)', { n: state.readyCount, all: needed });
    this.progressFillEl.style.width = `${pct}%`;
    this.progressFillEl.classList.toggle('is-full', state.readyCount >= needed && count > 0);

    // Launching countdown banner
    this.launchingAt = state.launchingAt;
    if (this.launchingAt !== null && phase === 'lobby') {
      this.updateLaunchCountdown();
      this.startLaunchTimer();
    } else {
      this.launchBannerEl.hidden = true;
      this.stopLaunchTimer();
    }

    this.syncReadyButton();
  }

  showNotice(text: string): void {
    if (this.disposed) return;
    this.noticeTextEl.textContent = text;
    this.noticeEl.hidden = false;
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      if (!this.disposed) this.noticeEl.hidden = true;
    }, 8000);
  }

  setLeaderboard(entries: LeaderboardEntry[]): void {
    if (this.disposed) return;
    this.leaderboardLoadedExternally = true;
    this.renderLeaderboard(entries);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopLaunchTimer();
    if (this.copyResetTimer !== null) {
      clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    if (this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    if (this.fetchController) {
      this.fetchController.abort();
      this.fetchController = null;
    }
    this.landscape.dispose();
    this.root.remove();
  }
}
