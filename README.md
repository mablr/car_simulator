<div align="center">

# Car Simulator

Drive an Alpine A110 around the Île de la Cité, Paris, in your browser.

**[▶ Play](https://mablr.github.io/car_simulator/)** · [Test track](https://mablr.github.io/car_simulator/?map=test)

[![Build and deploy](https://github.com/mablr/car_simulator/actions/workflows/ci.yml/badge.svg)](https://github.com/mablr/car_simulator/actions/workflows/ci.yml)

![The A110 crossing a bridge onto the island, with live tyre and engine telemetry](docs/screenshot.jpg)

</div>

- **Physics:** suspension, tyre grip, turbo engine, gearbox and driving aids, 1000 steps per second
- **Crashes:** bodywork that crumples, damage that changes how the car drives, and one-key repair
- **City:** real streets and buildings from OpenStreetMap
- **Light:** the car, buildings and sound are made in code. Ten photographed surfaces from [ambientCG](https://ambientcg.com) (CC0) add under 2 MB, after the start

## Controls

| Key | Action |
|---|---|
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> | Drive |
| Mouse drag | Look around |
| <kbd>C</kbd> | Change camera |
| <kbd>P</kbd> | Repair the car |
| <kbd>R</kbd> | Back to start |
| <kbd>V</kbd> | Large map: click a place to go there |
| <kbd>L</kbd> | Maps |
| <kbd>H</kbd> | Menu, with all shortcuts and options |

On a phone or tablet, use the on-screen **buttons**, or steer by **sliding** a thumb or **tilting** the device: pick one in the menu. Gamepads work too.

## Your own maps

Open **Maps** in the bottom bar and press **Add a map**, or drop a `.carmap` file on the game. It stays in your browser and is never uploaded.

To make one of any place, choose **Create a map with AI** there and give the copied [instructions](public/make-a-map.md) to an AI agent.

## Development

```bash
npm install
npm run dev     # play locally
npm test        # check physics, map and sound
npm run build
npm run map     # rebuild the city from the OpenStreetMap data
npm run check-map -- town.carmap   # check a map file and draw it
```

The code is in `src/`: `physics`, `world` (maps), `render`, `audio` and `ui`. To tune the car, edit [`carSpec.ts`](src/physics/carSpec.ts). Pushes to `master` deploy automatically.

## Credits

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the [ODbL](https://opendatacommons.org/licenses/odbl/). This also covers `data/cite.osm.json.gz` and `public/maps/cite.bin`.

Unofficial project, not affiliated with Alpine. Alpine and A110 are trademarks of their owner.
