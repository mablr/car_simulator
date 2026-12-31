<div align="center">

# Car Simulator

**Real streets. Real damage. Nothing to install.**

[![A rally car in mid-air, right in front of the setting sun](public/share.jpg)](https://mablr.github.io/car_simulator/)

### [▶&nbsp; Play now, on your phone or computer](https://mablr.github.io/car_simulator/)

| | |
|:---:|:---:|
| ![The rally car kicking up dust in Portugal](docs/screenshot.jpg) | ![The A110 on the beach of Copacabana at sunset](docs/copacabana.jpg) |
| **Slide** a rally legend over Portuguese gravel | **Race** the sunset on Copacabana |
| ![Behind the wheel of the A110 in Paris](docs/cockpit.jpg) | ![The A110 crumpled against a parked car, glass in the air](docs/crash.jpg) |
| **Thread** an Alpine through Paris | **Crash** and watch the metal fold |

</div>

## Why it's fun

- **It drives like a car.** Suspension, turbo, differentials and tyres that heat up and wear out, 1000 steps per second
- **Everything breaks.** Bodywork, glass, walls, trees, straw bales. Knock down a street lamp and it goes dark; tear a power cable and it arcs
- **The world reacts.** Puddles splash, mud ruts, waves roll in, pigeons take off. Golden hour or thunderstorm, you choose
- **It runs on a phone.** Cars, buildings and sounds are made in code, so you are driving within seconds

Three cars: the Alpine A110, the Audi Sport Quattro S1 and the Red Bull RB19 Formula 1 car. Five maps: Paris, Copacabana, the Fafe rally stage, Spa-Francorchamps and a test track.

## Controls

| | |
|---|---|
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> | Drive |
| <kbd>Space</kbd> | Handbrake |
| <kbd>C</kbd> | Change camera |
| <kbd>J</kbd> <kbd>K</kbd> | Time of day, weather |
| <kbd>P</kbd> <kbd>R</kbd> | Repair, restart |
| <kbd>H</kbd> | Menu, with everything else |

On a phone, use the buttons, slide a thumb or tilt. Gamepads work too, and your phone can be the steering wheel of the game on your computer.

## Drive in your own town

In the game, open **Menu**, then **Maps**, choose **Create a map with AI** and give the copied [instructions](public/make-a-map.md) to an AI agent. Drop the `.carmap` file it makes on the game. It stays in your browser and is never uploaded.

## Development

```bash
npm install
npm run dev     # play locally
npm test        # check physics, map and sound
npm run build
npm run smoke -- dist   # open every map of that build in a real browser (needs Playwright)
npm run map     # rebuild Île de la Cité from the OpenStreetMap data
npm run check-map -- town.carmap   # check a map file and draw it
```

The code is in `src/`: `physics`, `world` (maps), `render`, `audio` and `ui`. To tune the cars, edit [`carSpec.ts`](src/physics/carSpec.ts). Pushes to `master` deploy automatically.

## Credits

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the [ODbL](https://opendatacommons.org/licenses/odbl/). This also covers `data/cite.osm.json.gz` and the files in `public/maps`. The Portuguese stage also uses Overture Maps, DGT Portugal COS2023 (CC BY 4.0) and FABDEM V1-2 elevation. Photographed surfaces are from [ambientCG](https://ambientcg.com) (CC0).

Unofficial project, not affiliated with Alpine, Audi or Red Bull. Their names are trademarks of their owners.
