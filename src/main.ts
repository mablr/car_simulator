const params = new URLSearchParams(location.search);
const wheelRoom = params.get('wheel');
const isMultiplayer =
  params.get('mode') === 'multiplayer' ||
  params.get('mp') === '1' ||
  params.has('room');

if (wheelRoom) {
  const bParam = params.get('b');
  const brokerIdx = bParam !== null && /^\d+$/.test(bParam) ? Number(bParam) : undefined;
  void import('./wheel/phone').then(({ runPhoneWheel }) => runPhoneWheel(wheelRoom, brokerIdx));
} else if (isMultiplayer) {
  void import('./multiplayer/spaMultiplayer').then(({ runSpaMultiplayer }) => runSpaMultiplayer());
} else if (params.has('map')) {
  void import('./game').then(({ startGame }) => startGame());
} else {
  void import('./ui/home').then(({ showHome }) => showHome());
}
