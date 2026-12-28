<div align="center">

# Car Simulator

**Two cars, real streets, nothing to install.**<br>
Slide a rally legend over Portuguese gravel, thread an Alpine through Paris, or find out what a lamp post does to a bonnet.

### [▶&nbsp; Play in your browser](https://mablr.github.io/car_simulator/)

[![Build and deploy](https://github.com/mablr/car_simulator/actions/workflows/ci.yml/badge.svg)](https://github.com/mablr/car_simulator/actions/workflows/ci.yml)

![The Audi Sport Quattro S1 kicking up dust on the Fafe rally stage](docs/screenshot.jpg)

| | |
|:---:|:---:|
| ![The A110 crumpled against the back of a parked car, glass in the air](docs/crash.jpg) | ![Behind the wheel of the A110 in Paris](docs/cockpit.jpg) |
| **Crash** and watch the metal fold | **Drive** from the cockpit |
| ![The A110 on the seafront of Copacabana](docs/copacabana.jpg) | ![The main menu, with four maps and two cars](docs/menu.jpg) |
| **Explore** real places | **Pick** a map, a car, and go |

</div>

## What's in it

- **Two cars:** the mid-engined Alpine A110 and the four-wheel-drive Audi Sport Quattro S1, each with its own engine, gearbox, cockpit and sound
- **Four maps:** Île de la Cité in Paris, Copacabana in Rio, the Fafe stage of the Rally de Portugal, and a test track with room to crash. Or bring your own
- **Real physics:** suspension, turbo, differentials and tyres that heat up and wear out, 1000 steps per second. ABS and stability control can be switched off
- **Real damage:** bodywork crumples and glass shatters. Trees, lamp posts, walls, railings and parked cars give way too. One key repairs the car
- **Things that break as they should:** trackside stakes are mown down and their tape tears, straw bales burst and scatter, tents fold up, and power cables snap in a shower of electric arcs. A street lamp that has been knocked down stays dark
- **Any hour, any weather:** day, golden hour, dusk or night, under a clear sky, in mist, rain or a storm. Streets get wet and mirror the lights, tyres lose grip, wipers run. Drive through a puddle and the water flies, ripples and closes again behind the wheels. With High graphics, tyres dig ruts into grass and the earth below, slides plough it up into ridges, and water gathers in the ruts. Gravel tracks are firm and only marked lightly
- **Seen through a lens:** with High graphics, low sun falls through the trees in shafts, street lamps and headlights glow in the mist, and what rushes past blurs while the car stays sharp. The blur can be switched off in the menu
- **Living water:** waves break and run up the beach, the car pushes water aside, throws spray, floats for a while and then sinks
- **Living places:** pigeons that take off, grass that bends under the wheels, boats, and the sound of surf, birds and thunder
- **Any phone:** what the device cannot draw in time is left out step by step, sharpness first
- **Light:** cars, buildings and sounds are made in code, so you are driving within seconds

## Controls

| Key | Action |
|---|---|
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> | Drive |
| <kbd>Space</kbd> | Handbrake |
| Mouse drag | Look around |
| <kbd>C</kbd> | Change camera |
| <kbd>P</kbd> | Repair the car |
| <kbd>R</kbd> | Back to start |
| <kbd>J</kbd> | Next time of day |
| <kbd>K</kbd> | Next weather |
| <kbd>V</kbd> | Large map: click a place to go there |
| <kbd>L</kbd> | Maps |
| <kbd>H</kbd> | Menu, with all shortcuts and options |

On a phone or tablet, use the on-screen **buttons**, or steer by **sliding** a thumb or **tilting** the device: pick one in the menu. Gamepads work too, and a phone can be the steering wheel of the game on your computer: scan the code in the menu.

## Your own maps

Press **Add a map** in the main menu, or drop a `.carmap` file on the game. It stays in your browser and is never uploaded.

To make one of any place, open **Maps** in the bottom bar, choose **Create a map with AI** and give the copied [instructions](public/make-a-map.md) to an AI agent.

## Development

```bash
npm install
npm run dev     # play locally
npm test        # check physics, map and sound
npm run build
npm run map     # rebuild Île de la Cité from the OpenStreetMap data
npm run check-map -- town.carmap   # check a map file and draw it
```

The code is in `src/`: `physics`, `world` (maps), `render`, `audio` and `ui`. To tune the cars, edit [`carSpec.ts`](src/physics/carSpec.ts). Pushes to `master` deploy automatically.

## Credits

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the [ODbL](https://opendatacommons.org/licenses/odbl/). This also covers `data/cite.osm.json.gz` and the files in `public/maps`. The Portuguese stage also uses Overture Maps, DGT Portugal COS2023 (CC BY 4.0) and FABDEM V1-2 elevation. Photographed surfaces are from [ambientCG](https://ambientcg.com) (CC0).

Unofficial project, not affiliated with Alpine or Audi. Their names are trademarks of their owners.
