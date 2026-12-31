import type { CarAudio } from '../audio/carAudio';
import type { Driver } from '../input';
import type { Vehicle } from '../physics/vehicle';
import type { Hud } from '../ui/hud';
import type { WheelHost } from '../wheel/link';

const SAVED = 'car-simulator-wheel-session';
interface Pairing { room: string; brokerIdx: number; paired: boolean }

/** What was paired with this page before it was opened anew */
function saved(): Pairing | null {
  try {
    const raw = sessionStorage.getItem(SAVED);
    if (!raw) return null;
    const { room, brokerIdx, paired } = (JSON.parse(raw) ?? {}) as { room?: unknown; brokerIdx?: unknown; paired?: unknown };
    if (typeof room !== 'string' || !/^[a-z0-9]{4,16}$/i.test(room) || typeof brokerIdx !== 'number' || !Number.isInteger(brokerIdx) || brokerIdx < 0 || typeof paired !== 'boolean') return null;
    return { room, brokerIdx, paired };
  } catch {
    return null;
  }
}

/** A phone held in the hands as the steering wheel of the game on this screen */
export class PhoneWheel {
  private host: WheelHost | null = null;
  private starting = false;

  constructor(private readonly driver: Driver, private readonly hud: Hud, private readonly audio: CarAudio, private readonly restart: () => void) {
    // Suspend gracefully on map/car/quality reload (keeps pairing alive for instant auto-reconnect)
    const suspend = () => this.host?.suspend();
    addEventListener('pagehide', suspend);
    addEventListener('beforeunload', suspend);
  }

  get idle() { return !this.host && !this.starting; }

  /** Again with the phone of before, if there was one, or with a new one unless `only` that will do */
  open(only = false) {
    const before = saved();
    if (before?.paired) void this.start(before);
    else if (!only) void this.start();
  }

  private async start(resume?: Pairing) {
    if (this.starting) return;
    this.stop(!resume);
    this.starting = true;
    const { hud, driver, audio } = this;
    const isResume = !!resume;
    let connected = false;
    hud.setPhoneWheelStatus({ state: 'connecting' }, undefined, isResume);
    try {
      const [{ WheelHost, saveWheelSession }, { qrSvg }] = await Promise.all([
        import('../wheel/link'),
        import('../wheel/qr'),
      ]);
      const host = new WheelHost({
        onStatus: (st) => {
          const svg = st.state === 'waiting' ? qrSvg(st.url) : undefined;
          hud.setPhoneWheelStatus(st, svg, isResume);
        },
        onShift: (step) => driver.shift(step),
        onCamera: () => hud.nextCamera(),
        onRestart: () => this.restart(),
        onConnect: (mode) => {
          connected = true;
          saveWheelSession({ room: host.room, brokerIdx: host.brokerIdx, paired: true });
          audio.start();
          if (!isResume) hud.closeMenu();
          const label = isResume
            ? mode === 'direct'
              ? 'Phone wheel reconnected (Direct)'
              : 'Phone wheel reconnected'
            : mode === 'direct'
              ? 'Phone wheel connected (Direct)'
              : 'Phone wheel connected';
          hud.toast(label, 2.4);
        },
      });
      this.host = host;
      driver.remote = host.input;
      const started = await host.start(resume ? { room: resume.room, brokerIdx: resume.brokerIdx } : undefined);
      saveWheelSession({ room: started.room, brokerIdx: started.brokerIdx, paired: isResume || connected });
    } catch {
      /* Error status already emitted by WheelHost */
    } finally {
      this.starting = false;
    }
  }

  stop(forget = true) {
    if (forget) {
      try {
        sessionStorage.removeItem(SAVED);
      } catch { /* ignore */ }
    }
    this.host?.close();
    this.host = null;
    this.driver.remote = undefined;
    this.hud.setPhoneWheelStatus({ state: 'closed' });
  }

  poll(now: number) { this.host?.poll(now); }

  /** What the phone shows between the hands */
  tell(car: Vehicle, name: string, now: number) {
    if (!this.host) return;
    const { drivetrain } = car, { engine } = drivetrain;
    const g = drivetrain.shifting ? drivetrain.targetGear : drivetrain.gear;
    this.host.sendTelemetry({
      speed: Math.abs(car.forwardSpeed) * 3.6,
      rpm: engine.rpm,
      redline: engine.spec.redlineRpm,
      limiter: engine.spec.limiterRpm,
      gear: g < 0 ? 'R' : g === 0 ? 'N' : String(g),
      auto: this.driver.automatic,
      car: name,
    }, now);
  }
}
