const params = new URLSearchParams(location.search);
const wheelRoom = params.get('wheel');

if (wheelRoom) {
  const bParam = params.get('b');
  const brokerIdx = bParam !== null && /^\d+$/.test(bParam) ? Number(bParam) : undefined;
  void import('./wheel/phone').then(({ runPhoneWheel }) => runPhoneWheel(wheelRoom, brokerIdx));
} else {
  void import('./game').then(({ startGame }) => startGame());
}
