import { F1_2023_CARS, type F1TeamMeta } from '../physics/carSpec';
import type { CutoffInfo, F1CarId, RaceResults, RaceStanding } from './protocol';
import { t } from '../ui/i18n';

export interface RaceOverlayOptions {
  onLeave?: () => void;
  onRecover?: () => boolean | void;
  onPhoneWheel?: () => void;
}

const F1_BY_ID = new Map<F1CarId, F1TeamMeta>(F1_2023_CARS.map((c) => [c.id, c]));

export function formatLapMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '--:--.---';
  const totalMs = Math.round(ms);
  const mins = Math.floor(totalMs / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const millis = totalMs % 1000;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

function formatCountdownClock(ms: number): string {
  const clamped = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatShortGap(ms: number): string {
  const sec = Math.max(0, ms) / 1000;
  return sec >= 10 ? `+${sec.toFixed(1)}s` : `+${sec.toFixed(2)}s`;
}

function formatLongGap(ms: number): string {
  return `+${(Math.max(0, ms) / 1000).toFixed(3)}s`;
}

function sectorFor(standing: RaceStanding | undefined): 1 | 2 | 3 {
  if (!standing) return 1;
  if (standing.finished || standing.progress >= 0.67 || standing.checkpoint >= 6) return 3;
  if (standing.progress >= 0.33 || standing.checkpoint >= 3) return 2;
  return 1;
}

export class RaceOverlay {
  private readonly root: HTMLDivElement;
  private readonly lightsEl: HTMLDivElement;
  private readonly lightPods: HTMLElement[] = [];
  private readonly lightsWaitEl: HTMLElement;
  private readonly phoneWheelBtn: HTMLButtonElement;
  private readonly lightsGoEl: HTMLElement;
  private readonly towerEl: HTMLElement;
  private readonly posEl: HTMLElement;
  private readonly clockEl: HTMLElement;
  private readonly sectorEls: HTMLElement[] = [];
  private readonly towerListEl: HTMLOListElement;
  private readonly leaveBtn: HTMLButtonElement;
  private readonly recoverBtn: HTMLButtonElement;
  private readonly recoverLabelEl: HTMLElement;
  private readonly cutoffEl: HTMLDivElement;
  private readonly cutoffTextEl: HTMLElement;
  private readonly cutoffTimerEl: HTMLElement;
  private readonly selfFinishedEl: HTMLDivElement;
  private readonly resultsEl: HTMLDivElement;

  private onLeave?: () => void;
  private onRecover?: () => boolean | void;
  private onPhoneWheel?: () => void;
  private audioCtx: AudioContext | null = null;
  private lastLights = 0;
  private lightsFadeTimer: ReturnType<typeof setTimeout> | null = null;
  private lightsHideTimer: ReturnType<typeof setTimeout> | null = null;
  private preStartEndsAt = 0;
  private preStartTimer: ReturnType<typeof setInterval> | null = null;
  private leaveConfirmArmed = false;
  private leaveConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  private recoverCooldownUntil = 0;
  private recoverCooldownTimer: ReturnType<typeof setInterval> | null = null;
  private cutoffInfo: CutoffInfo | null = null;
  private cutoffFallbackTimer: ReturnType<typeof setInterval> | null = null;
  private lastStandingsSig = '';
  private lastClockText = '';
  private lastPosText = '';
  private lastSector = 0;
  private lastCutoffSec = -1;
  private resultsShown = false;
  private disposed = false;

  constructor(options?: RaceOverlayOptions | (() => void)) {
    if (typeof options === 'function') {
      this.onLeave = options;
    } else if (options) {
      if (options.onLeave) this.onLeave = options.onLeave;
      if (options.onRecover) this.onRecover = options.onRecover;
      if (options.onPhoneWheel) this.onPhoneWheel = options.onPhoneWheel;
    }

    document.getElementById('f1-race-overlay')?.remove();
    const root = document.createElement('div');
    root.id = 'f1-race-overlay';

    root.innerHTML = `
      <div id="f1-lights" class="f1-lights" role="status" aria-live="polite" hidden>
        <div class="f1-gantry">
          <div class="f1-pod" data-light="1"><i></i><i></i></div>
          <div class="f1-pod" data-light="2"><i></i><i></i></div>
          <div class="f1-pod" data-light="3"><i></i><i></i></div>
          <div class="f1-pod" data-light="4"><i></i><i></i></div>
          <div class="f1-pod" data-light="5"><i></i><i></i></div>
        </div>
        <div class="f1-lights-wait" hidden></div>
        <button type="button" id="f1-phone-wheel-btn" class="f1-phone-wheel-btn" hidden>
          📱 ${t('Connect an iPhone wheel')}
        </button>
        <div class="f1-lights-go" hidden>${t('LIGHTS OUT! GO!')}</div>
      </div>

      <aside id="f1-tower" class="f1-tower glass" aria-label="${t('Live F1 standings')}" hidden>
        <div class="f1-tower-head">
          <span class="f1-tower-pos" id="f1-pos">P1 / 1</span>
          <span class="f1-tower-clock" id="f1-clock">00:00.000</span>
          <button type="button" id="f1-leave-btn" class="f1-leave-btn">${t('Leave')}</button>
        </div>
        <div class="f1-sectors" aria-label="${t('Sectors')}">
          <span data-sector="1">S1</span>
          <span data-sector="2">S2</span>
          <span data-sector="3">S3</span>
        </div>
        <ol class="f1-tower-list" id="f1-tower-list"></ol>
        <button type="button" id="f1-recover-btn" class="f1-recover-btn" title="${t('Repair the car and put it back on the track (R)')}">
          <span class="f1-recover-icon" aria-hidden="true">↻</span>
          <span class="f1-recover-label">${t('Repair & reset').replace('&', '&amp;')}</span>
          <kbd class="f1-recover-key">R</kbd>
        </button>
      </aside>

      <div id="f1-cutoff" class="f1-cutoff" role="status" aria-live="polite" hidden>
        <span class="f1-cutoff-text"></span>
        <strong class="f1-cutoff-timer">01:00</strong>
      </div>

      <div id="f1-self-finished" class="f1-self-finished glass" role="status" aria-live="polite" hidden></div>

      <div id="f1-results" class="f1-results" hidden></div>
    `;

    this.root = root;
    this.lightsEl = root.querySelector<HTMLDivElement>('#f1-lights')!;
    this.lightPods = Array.from(root.querySelectorAll<HTMLElement>('.f1-pod'));
    this.lightsWaitEl = root.querySelector<HTMLElement>('.f1-lights-wait')!;
    this.phoneWheelBtn = root.querySelector<HTMLButtonElement>('#f1-phone-wheel-btn')!;
    this.lightsGoEl = root.querySelector<HTMLElement>('.f1-lights-go')!;
    this.towerEl = root.querySelector<HTMLElement>('#f1-tower')!;
    this.posEl = root.querySelector<HTMLElement>('#f1-pos')!;
    this.clockEl = root.querySelector<HTMLElement>('#f1-clock')!;
    this.sectorEls = Array.from(root.querySelectorAll<HTMLElement>('.f1-sectors span'));
    this.towerListEl = root.querySelector<HTMLOListElement>('#f1-tower-list')!;
    this.leaveBtn = root.querySelector<HTMLButtonElement>('#f1-leave-btn')!;
    this.recoverBtn = root.querySelector<HTMLButtonElement>('#f1-recover-btn')!;
    this.recoverLabelEl = this.recoverBtn.querySelector<HTMLElement>('.f1-recover-label')!;
    this.cutoffEl = root.querySelector<HTMLDivElement>('#f1-cutoff')!;
    this.cutoffTextEl = root.querySelector<HTMLElement>('.f1-cutoff-text')!;
    this.cutoffTimerEl = root.querySelector<HTMLElement>('.f1-cutoff-timer')!;
    this.selfFinishedEl = root.querySelector<HTMLDivElement>('#f1-self-finished')!;
    this.resultsEl = root.querySelector<HTMLDivElement>('#f1-results')!;

    this.leaveBtn.addEventListener('click', () => this.handleLeaveClick());
    this.recoverBtn.addEventListener('click', () => {
      this.recoverBtn.blur();
      this.triggerRecover();
    });
    this.phoneWheelBtn.addEventListener('click', () => {
      this.phoneWheelBtn.blur();
      this.onPhoneWheel?.();
    });

    document.body.append(root);
  }

  setOnLeave(cb: (() => void) | undefined): void {
    this.onLeave = cb;
  }

  setOnRecover(cb: (() => boolean | void) | undefined): void {
    this.onRecover = cb;
  }

  triggerRecover(): boolean {
    if (this.disposed || this.resultsShown || !this.onRecover) return false;
    const now = Date.now();
    if (now < this.recoverCooldownUntil) return false;

    const result = this.onRecover();
    if (result === false) return false;

    this.recoverCooldownUntil = now + 2500;
    this.updateRecoverCooldownUi();
    if (this.recoverCooldownTimer !== null) {
      clearInterval(this.recoverCooldownTimer);
    }
    this.recoverCooldownTimer = setInterval(() => this.updateRecoverCooldownUi(), 250);
    return true;
  }

  private updateRecoverCooldownUi(): void {
    if (this.disposed) return;
    const remaining = this.recoverCooldownUntil - Date.now();
    if (remaining <= 0) {
      this.clearRecoverCooldown();
      return;
    }
    const secs = Math.max(1, Math.ceil(remaining / 1000));
    this.recoverBtn.disabled = true;
    this.recoverLabelEl.textContent = t('Reset ({n} s)', { n: secs });
  }

  private clearRecoverCooldown(): void {
    this.recoverCooldownUntil = 0;
    if (this.recoverCooldownTimer !== null) {
      clearInterval(this.recoverCooldownTimer);
      this.recoverCooldownTimer = null;
    }
    if (!this.disposed) {
      this.recoverBtn.disabled = false;
      this.recoverLabelEl.textContent = t('Repair & reset');
    }
  }

  private handleLeaveClick(): void {
    if (this.disposed) return;
    if (!this.leaveConfirmArmed) {
      this.leaveConfirmArmed = true;
      this.leaveBtn.textContent = t('Really leave?');
      this.leaveBtn.classList.add('armed');
      if (this.leaveConfirmTimer !== null) clearTimeout(this.leaveConfirmTimer);
      this.leaveConfirmTimer = setTimeout(() => {
        this.leaveConfirmTimer = null;
        this.resetLeaveConfirm();
      }, 3500);
      return;
    }

    this.resetLeaveConfirm();
    if (this.onLeave) {
      this.onLeave();
    } else if (typeof location !== 'undefined') {
      const url = new URL(location.href);
      url.search = '?mode=multiplayer';
      location.assign(url.toString());
    }
  }

  private resetLeaveConfirm(): void {
    this.leaveConfirmArmed = false;
    if (this.leaveConfirmTimer !== null) {
      clearTimeout(this.leaveConfirmTimer);
      this.leaveConfirmTimer = null;
    }
    if (!this.disposed) {
      this.leaveBtn.textContent = t('Leave');
      this.leaveBtn.classList.remove('armed');
    }
  }

  private playTone(freqHz: number, durationSec: number, gainPeak: number): void {
    if (typeof window === 'undefined') return;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    try {
      if (!this.audioCtx) {
        this.audioCtx = new Ctor();
      }
      const ctx = this.audioCtx;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = freqHz >= 700 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freqHz, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + durationSec + 0.02);
    } catch {
      // Ignore autoplay / headless audio errors
    }
  }

  private clearLightsTimers(): void {
    if (this.lightsFadeTimer !== null) {
      clearTimeout(this.lightsFadeTimer);
      this.lightsFadeTimer = null;
    }
    if (this.lightsHideTimer !== null) {
      clearTimeout(this.lightsHideTimer);
      this.lightsHideTimer = null;
    }
  }

  private stopCutoffFallback(): void {
    if (this.cutoffFallbackTimer !== null) {
      clearInterval(this.cutoffFallbackTimer);
      this.cutoffFallbackTimer = null;
    }
  }

  private clearPreStartTimer(): void {
    this.preStartEndsAt = 0;
    if (this.preStartTimer !== null) {
      clearInterval(this.preStartTimer);
      this.preStartTimer = null;
    }
  }

  private updatePreStartUi(): void {
    if (this.disposed) return;
    const remaining = this.preStartEndsAt - Date.now();
    if (remaining <= 0) {
      this.clearPreStartTimer();
      this.lightsWaitEl.textContent = t('Starting lights…');
      return;
    }
    const secs = Math.max(1, Math.ceil(remaining / 1000));
    const isTouch = typeof document !== 'undefined' && document.body.classList.contains('touch');
    this.lightsWaitEl.textContent = isTouch
      ? t('Start in {n} s — get ready', { n: secs })
      : t('Start in {n} s — connect your iPhone wheel', { n: secs });
    this.lightsWaitEl.hidden = false;
  }

  setWaitingForGrid(readyCount: number, totalCount: number): void {
    if (this.disposed) return;
    this.clearLightsTimers();
    this.clearPreStartTimer();
    this.resultsShown = false;
    this.resultsEl.hidden = true;

    this.lightsEl.hidden = false;
    this.lightsEl.classList.remove('go', 'fading');
    for (let i = 0; i < this.lightPods.length; i++) {
      this.lightPods[i].classList.remove('lit');
    }
    this.lastLights = 0;
    this.lightsGoEl.hidden = true;
    const total = Math.max(1, Math.floor(totalCount));
    const ready = Math.max(0, Math.min(total, Math.floor(readyCount)));
    this.lightsWaitEl.textContent = t('Starting grid — {n}/{all} drivers ready…', { n: ready, all: total });
    this.lightsWaitEl.hidden = false;
    this.phoneWheelBtn.hidden = !this.onPhoneWheel;
  }

  setLights(n: number, preStartMs = 0): void {
    if (this.disposed) return;
    this.clearLightsTimers();
    this.resultsShown = false;
    this.resultsEl.hidden = true;

    const count = Math.max(0, Math.min(5, Math.floor(n)));
    this.lightsEl.hidden = false;
    this.lightsEl.classList.remove('go', 'fading');
    this.lightsGoEl.hidden = true;

    for (let i = 0; i < this.lightPods.length; i++) {
      this.lightPods[i].classList.toggle('lit', i < count);
    }

    if (count === 0 && preStartMs > 0) {
      this.clearPreStartTimer();
      this.preStartEndsAt = Date.now() + preStartMs;
      this.updatePreStartUi();
      this.phoneWheelBtn.hidden = !this.onPhoneWheel;
      this.preStartTimer = setInterval(() => this.updatePreStartUi(), 200);
    } else {
      this.clearPreStartTimer();
      this.lightsWaitEl.hidden = true;
      this.phoneWheelBtn.hidden = true;
    }

    if (count >= 1 && count <= 5 && count !== this.lastLights) {
      this.playTone(440, 0.13, 0.14);
    }
    this.lastLights = count;
  }

  showLightsOut(): void {
    if (this.disposed) return;
    this.clearLightsTimers();
    this.clearPreStartTimer();

    this.lightsEl.hidden = false;
    this.lightsEl.classList.remove('fading');
    this.lightsEl.classList.add('go');
    this.lightsWaitEl.hidden = true;
    this.phoneWheelBtn.hidden = true;
    this.lightsGoEl.hidden = false;
    for (let i = 0; i < this.lightPods.length; i++) {
      this.lightPods[i].classList.remove('lit');
    }
    this.lastLights = 0;

    this.playTone(880, 0.28, 0.18);

    this.lightsFadeTimer = setTimeout(() => {
      this.lightsFadeTimer = null;
      if (this.disposed) return;
      this.lightsEl.classList.add('fading');
      this.lightsHideTimer = setTimeout(() => {
        this.lightsHideTimer = null;
        if (!this.disposed) {
          this.lightsEl.hidden = true;
          this.lightsEl.classList.remove('go', 'fading');
          this.lightsGoEl.hidden = true;
        }
      }, 360);
    }, 1350);
  }

  updateRace(
    raceMs: number,
    standings: RaceStanding[],
    selfId: number | null,
    cutoffAt: number | null,
    nowMs: number,
  ): void {
    if (this.disposed || this.resultsShown) return;

    this.towerEl.hidden = false;

    const clockText = formatLapMs(Math.max(0, raceMs));
    if (clockText !== this.lastClockText) {
      this.clockEl.textContent = clockText;
      this.lastClockText = clockText;
    }

    const total = Math.max(1, standings.length);
    const selfRow = selfId !== null ? standings.find((s) => s.id === selfId) : standings[0];
    const selfPos = selfRow ? selfRow.pos : 1;
    const posText = `P${selfPos} / ${total}`;
    if (posText !== this.lastPosText) {
      this.posEl.textContent = posText;
      this.lastPosText = posText;
    }

    const sec = sectorFor(selfRow);
    if (sec !== this.lastSector) {
      this.lastSector = sec;
      for (let i = 0; i < this.sectorEls.length; i++) {
        const sIdx = i + 1;
        this.sectorEls[i].classList.toggle('active', sIdx === sec);
        this.sectorEls[i].classList.toggle('done', sIdx < sec);
      }
    }

    // Build compact signature so we avoid unnecessary DOM rebuilds at 60 FPS
    let sig = `${selfId ?? ''}|`;
    for (let i = 0; i < standings.length; i++) {
      const r = standings[i];
      const gapBucket = r.gapMs !== null ? Math.round(r.gapMs / 100) : -1;
      sig += `${r.id}:${r.pos}:${r.car}:${r.finished ? 1 : 0}:${r.dnf ? 1 : 0}:${gapBucket};`;
    }
    if (sig !== this.lastStandingsSig) {
      this.lastStandingsSig = sig;
      this.renderTowerRows(standings, selfId);
    }

    // Live 60 s cutoff tick
    const activeCutoff = cutoffAt ?? this.cutoffInfo?.cutoffAt ?? null;
    if (activeCutoff !== null) {
      this.renderCutoffTick(activeCutoff, nowMs);
    }
  }

  private renderTowerRows(standings: RaceStanding[], selfId: number | null): void {
    this.towerListEl.replaceChildren();
    for (let i = 0; i < standings.length; i++) {
      const r = standings[i];
      const meta = F1_BY_ID.get(r.car) ?? F1_2023_CARS[0];
      const li = document.createElement('li');
      li.className = 'f1-tower-row';
      if (selfId !== null && r.id === selfId) li.classList.add('is-self');
      if (r.finished) li.classList.add('is-finished');
      if (r.dnf) li.classList.add('is-dnf');

      const pos = document.createElement('span');
      pos.className = 'f1-t-pos';
      pos.textContent = String(r.pos);

      const stripe = document.createElement('i');
      stripe.className = 'f1-t-stripe';
      stripe.style.background = meta.accentHex;

      const name = document.createElement('span');
      name.className = 'f1-t-name';
      name.textContent = r.name;

      const gap = document.createElement('span');
      gap.className = 'f1-t-gap';
      if (r.dnf) {
        gap.textContent = t('DNF');
      } else if (r.finished) {
        gap.textContent = r.pos === 1 ? t('DONE') : r.gapMs ? formatShortGap(r.gapMs) : t('DONE');
      } else if (r.pos === 1) {
        gap.textContent = t('LEADER');
      } else if (r.gapMs !== null && r.gapMs > 0) {
        gap.textContent = formatShortGap(r.gapMs);
      } else {
        gap.textContent = `${Math.round(r.progress * 100)}%`;
      }

      li.append(pos, stripe, name, gap);
      this.towerListEl.append(li);
    }
  }

  private renderCutoffTick(cutoffAt: number, nowMs: number): void {
    const remMs = Math.max(0, cutoffAt - nowMs);
    const sec = Math.ceil(remMs / 1000);
    if (this.cutoffEl.hidden) {
      if (!this.cutoffTextEl.textContent) {
        this.cutoffTextEl.textContent = `🏁 ${t('The winner has crossed the line! The race ends in')}`;
      }
      this.cutoffEl.hidden = false;
    }
    if (sec !== this.lastCutoffSec) {
      this.lastCutoffSec = sec;
      this.cutoffTimerEl.textContent = formatCountdownClock(remMs);
      this.cutoffEl.classList.toggle('urgent', sec <= 10);
    }
  }

  showSelfFinished(position: number, finishMs: number): void {
    if (this.disposed || this.resultsShown) return;
    this.selfFinishedEl.textContent = t('Finished P{pos} — {time} · Waiting for the others…', { pos: position, time: formatLapMs(finishMs) });
    this.selfFinishedEl.hidden = false;
  }

  setCutoff(info: CutoffInfo): void {
    if (this.disposed || this.resultsShown) return;
    this.cutoffInfo = info;
    this.cutoffTextEl.textContent = `🏁 ${t('{name} has crossed the line! The race ends in', { name: info.winnerName })}`;
    this.lastCutoffSec = -1;
    this.renderCutoffTick(info.cutoffAt, Date.now());

    this.stopCutoffFallback();
    this.cutoffFallbackTimer = setInterval(() => {
      if (this.disposed || this.resultsShown || !this.cutoffInfo) {
        this.stopCutoffFallback();
        return;
      }
      this.renderCutoffTick(this.cutoffInfo.cutoffAt, Date.now());
    }, 250);
  }

  showResults(
    results: RaceResults,
    selfId: number | null,
    onBackToLobby: () => void,
  ): void {
    if (this.disposed) return;
    this.resultsShown = true;
    this.clearLightsTimers();
    this.clearPreStartTimer();
    this.stopCutoffFallback();
    this.resetLeaveConfirm();
    this.clearRecoverCooldown();

    this.lightsEl.hidden = true;
    this.lightsWaitEl.hidden = true;
    this.phoneWheelBtn.hidden = true;
    this.towerEl.hidden = true;
    this.cutoffEl.hidden = true;
    this.selfFinishedEl.hidden = true;

    const winner =
      (results.winnerId !== null
        ? results.standings.find((s) => s.id === results.winnerId)
        : undefined) ?? results.standings[0];
    const winnerMeta = winner ? F1_BY_ID.get(winner.car) ?? F1_2023_CARS[0] : F1_2023_CARS[0];

    this.resultsEl.replaceChildren();

    // 1. Top floating Winner Hero Banner (keeps center viewport completely open for 3D winner cinematic + confetti)
    const banner = document.createElement('div');
    banner.className = 'f1-winner-banner glass';
    banner.style.setProperty('--team-primary', winnerMeta.primaryHex);
    banner.style.setProperty('--team-accent', winnerMeta.accentHex);

    const trophy = document.createElement('span');
    trophy.className = 'f1-winner-trophy';
    trophy.textContent = `🏆 ${t('WINNER')}`;

    const winnerLine = document.createElement('strong');
    winnerLine.className = 'f1-winner-name';
    if (winner) {
      winnerLine.textContent = `${winner.name} · ${winnerMeta.team} · ${formatLapMs(winner.finishMs)}`;
    } else {
      winnerLine.textContent = t('Race over');
    }
    banner.append(trophy, winnerLine);

    // 2. Scoreboard card (bottom on desktop, right side on short landscape phones)
    const card = document.createElement('section');
    card.className = 'f1-results-card glass';
    card.setAttribute('aria-label', t('Results'));

    const head = document.createElement('div');
    head.className = 'f1-results-head';
    const title = document.createElement('h2');
    title.textContent = `${t('Results')} · Spa-Francorchamps`;
    head.append(title);

    const tableWrap = document.createElement('div');
    tableWrap.className = 'f1-results-table-wrap';
    const table = document.createElement('table');
    table.className = 'f1-results-table';
    table.innerHTML = `
      <thead>
        <tr>
          <th>${t('Pos')}</th>
          <th>${t('Driver')}</th>
          <th>${t('Formula 1 car')}</th>
          <th>${t('Time / gap')}</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;
    const tbody = table.querySelector('tbody')!;

    for (let i = 0; i < results.standings.length; i++) {
      const r = results.standings[i];
      const meta = F1_BY_ID.get(r.car) ?? F1_2023_CARS[0];
      const tr = document.createElement('tr');
      const isSelf = selfId !== null && r.id === selfId;
      if (isSelf) tr.classList.add('is-self');
      if (r.pos === 1 && !r.dnf) tr.classList.add('is-winner');
      if (r.dnf) tr.classList.add('is-dnf');

      const tdPos = document.createElement('td');
      tdPos.className = 'f1-res-pos';
      tdPos.textContent = r.dnf ? t('DNF') : `P${r.pos}`;

      const tdName = document.createElement('td');
      tdName.className = 'f1-res-name';
      tdName.textContent = isSelf ? t('{name} (you)', { name: r.name }) : r.name;

      const tdCar = document.createElement('td');
      tdCar.className = 'f1-res-car';
      const chip = document.createElement('i');
      chip.className = 'f1-res-chip';
      chip.style.background = meta.accentHex;
      const carText = document.createElement('span');
      carText.textContent = meta.name;
      tdCar.append(chip, carText);

      const tdTime = document.createElement('td');
      tdTime.className = 'f1-res-time';
      if (r.dnf) {
        const dnfBadge = document.createElement('span');
        dnfBadge.className = 'f1-dnf-badge';
        dnfBadge.textContent = t('DNF');
        tdTime.append(dnfBadge);
      } else if (r.pos === 1 || !r.gapMs) {
        tdTime.textContent = formatLapMs(r.finishMs);
      } else {
        tdTime.textContent = `${formatLongGap(r.gapMs)} (${formatLapMs(r.finishMs)})`;
      }

      tr.append(tdPos, tdName, tdCar, tdTime);
      tbody.append(tr);
    }
    tableWrap.append(table);

    card.append(head, tableWrap);

    // 3. Mini Top-3 Spa Redis Records strip
    const top3 = results.leaderboard.slice(0, 3);
    if (top3.length > 0) {
      const strip = document.createElement('div');
      strip.className = 'f1-results-records';

      const stripLabel = document.createElement('span');
      stripLabel.className = 'f1-records-label';
      stripLabel.textContent = t('Spa records (top 3)');
      strip.append(stripLabel);

      const items = document.createElement('div');
      items.className = 'f1-records-items';
      for (let i = 0; i < top3.length; i++) {
        const entry = top3[i];
        const meta = F1_BY_ID.get(entry.car) ?? F1_2023_CARS[0];
        const pill = document.createElement('span');
        pill.className = 'f1-record-pill';
        const dot = document.createElement('i');
        dot.style.background = meta.accentHex;
        const text = document.createElement('span');
        text.textContent = `#${i + 1} ${entry.name} · ${formatLapMs(entry.lapMs)}`;
        pill.append(dot, text);
        items.append(pill);
      }
      strip.append(items);
      card.append(strip);
    }

    // 4. Prominent "Retour au lobby" button
    const footer = document.createElement('div');
    footer.className = 'f1-results-actions';
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.id = 'f1-back-lobby-btn';
    backBtn.className = 'mp-ready-btn';
    backBtn.textContent = t('Back to the lobby');
    backBtn.addEventListener('click', () => {
      if (!this.disposed) onBackToLobby();
    });
    footer.append(backBtn);
    card.append(footer);

    this.resultsEl.append(banner, card);
    this.resultsEl.hidden = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearLightsTimers();
    this.clearPreStartTimer();
    this.stopCutoffFallback();
    this.clearRecoverCooldown();
    if (this.leaveConfirmTimer !== null) {
      clearTimeout(this.leaveConfirmTimer);
      this.leaveConfirmTimer = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.root.remove();
  }
}
