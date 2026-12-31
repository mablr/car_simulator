import type { CarAudio } from '../audio/carAudio';
import type { Driver } from '../input';
import type { Vehicle } from '../physics/vehicle';
import type { ForceArrows } from '../render/forceArrows';
import type { Head } from '../render/head';
import type { Lens } from '../render/lens';
import type { Option } from '../ui/hud';
import type { Kept } from './kept';

async function fillScreen() {
  try {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    // Keeps the picture still while tilting; not every device can
    await (screen.orientation as ScreenOrientation & { lock(way: string): Promise<void> }).lock('landscape');
  } catch { /* still playable without */ }
}

/** What can be switched on and off in the menu, some of it with a key. @param bloom only where the graphics are good enough for it */
export function gameOptions({ driver, car, audio, arrows, head, sway, lens, blur, bloom }: {
  driver: Driver; car: Vehicle; audio: CarAudio; arrows: ForceArrows; head: Head; sway: Kept; lens?: Lens; blur: Kept; bloom?: Kept;
}): Option[] {
  const options: Option[] = [
    { group: 'aids', label: 'Automatic gearbox', key: 'KeyX', get: () => driver.automatic, set: (on) => { driver.automatic = on; } },
    { group: 'aids', label: 'Traction and stability', key: 'KeyT', get: () => car.tcEnabled, set: (on) => { car.tcEnabled = on; } },
    { group: 'aids', label: 'ABS', key: 'KeyB', get: () => car.absEnabled, set: (on) => { car.absEnabled = on; } },
    { group: 'extras', label: 'Sound', key: 'KeyN', get: () => !audio.muted, set: (on) => { if (on === audio.muted) audio.toggle(); } },
    { group: 'extras', label: 'Tyre force arrows', key: 'KeyF', get: () => arrows.group.visible, set: (on) => { arrows.group.visible = on; } },
    { group: 'extras', label: 'Head movement', get: () => head.moves, set: (on) => { sway.set(on); head.moves = on; } },
  ];

  if (lens) {
    options.push({
      group: 'extras',
      label: 'Motion blur',
      get: () => blur.on,
      set: (on) => {
        blur.set(on);
        lens.blur = on;
      },
    });
    if (bloom) {
      options.push({
        group: 'extras',
        label: 'Bloom',
        get: () => bloom.on,
        set: (on) => {
          bloom.set(on);
          lens.bloom = on;
        },
      });
    }
  }
  if (document.fullscreenEnabled && matchMedia('(any-pointer: coarse)').matches) {
    options.push({
      group: 'extras',
      label: 'Full screen',
      get: () => !!document.fullscreenElement,
      set: (on) => void (on ? fillScreen() : document.exitFullscreen()),
    });
  }
  return options;
}
