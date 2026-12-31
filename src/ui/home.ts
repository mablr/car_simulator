import { asset } from '../assets';
import { CARS, type CarId } from '../physics/carSpec';
import { chosenQuality, isHandheld, QUALITIES, type Quality, saveQuality } from '../render/quality';
import { defaultCarForMap, localId, MAPS } from '../world/catalog';
import { LandscapeGuard, tryLockLandscape } from './landscapeGuard';
import { said, t } from './i18n';

const STORE = 'car-simulator-start';
const picture = (id: string) => asset(`home/${id}.avif`);

/** The main menu: where to drive, and in what. Then the game starts, without loading the page again. */
export function showHome() {
  const handheld = isHandheld();
  const landscape = new LandscapeGuard(undefined, handheld);
  let last: { map?: string; car?: CarId } = {};
  try {
    last = JSON.parse(localStorage.getItem(STORE) ?? '{}') ?? {};
  } catch { /* nothing saved, or not allowed to */ }
  let map = MAPS.some((m) => m.id === last.map) ? last.map! : MAPS[0].id;
  let car = CARS.some((c) => c.id === last.car) ? last.car! : defaultCarForMap(map);
  /** Until a car is picked, each map suggests its own */
  let picked = !!last.car;

  const card = (kind: 'map' | 'car', id: string, name: string, note = '') =>
    `<button type="button" class="card" data-${kind}="${id}"><img src="${picture(id)}" alt="" width="560" height="315" /><b>${name}</b>${note && `<small>${note}</small>`}</button>`;
  const home = document.createElement('main');
  home.id = 'home';
  home.innerHTML = `
    <h1>Car Simulator</h1>
    <section><h2>${t('Map')}</h2><div class="cards" id="home-maps">${MAPS.map((m) => card('map', m.id, said(m.name.replace('Circuit de ', '').split(/,| — /)[0]), said(m.place))).join('')}<button type="button" class="card" id="home-add"><i aria-hidden="true">+</i><b>${t('Add a map')}</b><small>${t('.carmap file')}</small></button></div><div id="home-own"></div><p id="home-problem" role="alert" hidden></p></section>
    <section class="last">
      <div><h2>${t('Car')}</h2><div class="cards">${CARS.map((c) => card('car', c.id, c.name)).join('')}</div></div>
      <div>
        <h2>${t('Graphics')}</h2>
        <div class="choice" id="home-graphics">${Object.entries(QUALITIES).map(([q, label]) => `<button type="button" data-quality="${q}">${said(label)}</button>`).join('')}</div>
        <p class="home-quality-note" id="home-quality-note"></p>
        <div id="home-playbar">
          <button type="button" id="home-mp-btn"><span class="home-mp-title">${t('Multiplayer')} · Spa F1 GP</span><span id="home-mp-count" hidden></span></button>
          <button type="button" id="play" class="solid">${t('Drive')}</button>
        </div>
      </div>
    </section>`;

  const problem = home.querySelector<HTMLElement>('#home-problem')!;
  const qualityNote = home.querySelector<HTMLElement>('#home-quality-note')!;
  const mpCountBadge = home.querySelector<HTMLElement>('#home-mp-count')!;
  const mpRoomsController = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const qualityNotes: Record<Quality, string> = {
    low: t('Recommended on phones for smooth 60 FPS.'),
    high: t('Sharper textures and shadows; best on newer devices.'),
  };

  const mark = () => {
    const quality = chosenQuality();
    for (const b of home.querySelectorAll<HTMLElement>('[data-map], [data-car], [data-quality]')) {
      const { map: m, car: c, quality: q } = b.dataset;
      b.setAttribute('aria-pressed', String(m ? m === map : c ? c === car : q === quality));
    }
    qualityNote.textContent = qualityNotes[quality];
  };
  home.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('button');
    if (!b) return;
    if (b.id === 'play') return play();
    if (b.id === 'home-mp-btn') return openMultiplayer();
    if (b.id === 'home-add') return void add();
    if (b.dataset.map) {
      map = b.dataset.map;
      if (!picked) car = defaultCarForMap(map);
    }
    if (b.dataset.car) {
      car = b.dataset.car as CarId;
      picked = true;
    }
    if (b.dataset.quality) saveQuality(b.dataset.quality as Quality);
    mark();
  });
  // The other maps of this browser. Names come from files, so they are only ever set as text.
  const listOwn = async (wanted = last.map) => {
    const { localMaps } = await import('../world/localMaps');
    const own = await localMaps();
    home.querySelector('#home-own')!.replaceChildren(...own.map((m) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: m.name });
      b.dataset.map = localId(m.key);
      return b;
    }));
    if (own.some((m) => localId(m.key) === wanted)) map = wanted!;
    mark();
  };
  async function add() {
    const { addMap, pickFile } = await import('../world/localMaps');
    const file = await pickFile();
    if (!file) return;
    problem.hidden = false;
    problem.textContent = t('Checking the map…');
    try {
      await listOwn(localId(await addMap(file)));
      problem.hidden = true;
    } catch (e) {
      problem.textContent = e instanceof Error ? said(e.message) : t('This file could not be read.');
    }
  }

  function openMultiplayer() {
    if (landscape.blocked) return;
    if (handheld) void tryLockLandscape(true);
    mpRoomsController?.abort();
    const current = new URLSearchParams(location.search);
    const next = new URLSearchParams();
    next.set('mode', 'multiplayer');
    const room = current.get('room');
    if (room) next.set('room', room);
    const mp = current.get('mp');
    if (mp) next.set('mp', mp);
    const url = new URL(location.href);
    url.search = next.toString();
    location.assign(url.toString());
  }

  function play() {
    if (landscape.blocked) return;
    if (handheld) void tryLockLandscape(true);
    mpRoomsController?.abort();
    try {
      localStorage.setItem(STORE, JSON.stringify({ map, ...(picked && { car }) }));
    } catch { /* private window */ }
    history.pushState(null, '', `?map=${encodeURIComponent(map)}&car=${encodeURIComponent(car)}`);
    // Going back leads here again, with a clean page
    addEventListener('popstate', () => location.reload());
    document.documentElement.classList.remove('at-home');
    landscape.dispose();
    home.remove();
    void import('../start').then(({ start }) => start());
  }

  mark();
  document.body.append(home);
  home.querySelector<HTMLElement>('#play')!.focus({ preventScroll: true });
  // Everything else is fetched while the player makes up their mind
  setTimeout(() => {
    void listOwn().catch(() => { /* private windows may refuse */ });
    void import('../start').then(({ fetchGame }) => fetchGame(car));
    if (typeof fetch === 'function') {
      fetch('/api/rooms', mpRoomsController ? { signal: mpRoomsController.signal } : undefined)
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { players?: unknown } | null) => {
          if (!data || typeof data.players !== 'number' || !Number.isFinite(data.players)) return;
          mpCountBadge.textContent = data.players > 0 ? t('{n} online', { n: data.players }) : t('Online');
          mpCountBadge.hidden = false;
        })
        .catch(() => { /* offline or static hosting */ });
    }
  }, 300);
}
