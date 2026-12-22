# Car simulator

Browser driving simulation of an Alpine A110: TypeScript, Three.js for rendering, and a custom vehicle physics engine.

Play it at <https://mablr.github.io/car_simulator/>.

```bash
npm install
npm run dev     # play
npm test        # physics checks, no browser needed
npm run build
npm run map     # rebuild the city from data/cite.osm.json.gz (about 5 s)
```

The game opens on the Île de la Cité, Paris. The proving ground is at `?map=test`, or pick it in the menu.

Press H for the menu, with all shortcuts and options. Drag to look around: the camera swings back behind the car once you drive on. Click the minimap, or press V, for the whole map.

Every push to `master` is tested, built and published to GitHub Pages by `.github/workflows/ci.yml`. Pull requests are tested and built only. The build uses relative paths, so it works from any folder.

## Layout

| Path | Role |
|---|---|
| `src/physics/carSpec.ts` | Every number that defines the car. Tune here, or add another car |
| `src/physics/vehicle.ts` | Body, suspension, weight transfer, aerodynamics (1000 steps per second) |
| `src/physics/tire.ts` | Tyre grip: Magic Formula with combined slip, load sensitivity, relaxation |
| `src/physics/engine.ts`, `drivetrain.ts` | Torque curve, clutch, gearbox, limited-slip differential, brakes |
| `src/physics/assists.ts`, `automatic.ts` | ABS, traction and stability control, automatic gearbox |
| `src/physics/bodywork.ts` | Crushable body shell: nodes that yield permanently under load |
| `src/physics/damage.ts` | What the crush does to engine, cooling, suspension and tyres |
| `src/physics/obstacles.ts` | Solid, movable and breakable obstacles |
| `src/physics/ground.ts` | `Ground` interface. With `ObstacleSet`, the only link between car and map |
| `scripts/import-cite.mjs` | Turns raw OpenStreetMap data into `public/maps/cite.bin`: streets, kerbs, buildings, roofs, bridges, collision walls |
| `src/world/cityFile.ts` | How the map is stored: compact and gzipped. Used by the importer to write it and by the game to read it |
| `src/world/cityGround.ts` | City map contents, road surface and heights, walls. No graphics, so tests can use it |
| `src/world/city.ts`, `cityMaterials.ts` | City visuals; all textures are drawn in code at start-up |
| `src/world/provingGround.ts` | Test track |
| `src/world/kit.ts` | `World` interface every map implements, shared helpers |
| `src/render/carModel.ts`, `surface.ts` | The A110's body, lamps and wheels, built in code; tools for smooth skins and details laid onto them |
| `src/render/texture.ts` | Helpers for textures and lettering drawn in code |
| `src/render/cameras.ts` | Chase camera with mouse look, bonnet and wheel views |
| `src/ui/hud.ts`, `minimap.ts` | Low bar, panes and menu; minimap, drawn from each map's `chart` |
| `src/main.ts` | Start-up, main loop, and the list of options with their keys |
| `src/audio/voice.ts` | All sound, computed sample by sample: cylinder pulses through exhaust and intake, turbo, tyres, wind, crashes. No recordings |
| `src/audio/worklet.ts`, `carAudio.ts` | Run that in the browser's audio thread and feed it the car's state |
| `src/render/`, `src/input.ts` | Other visuals, controls |

Car axes: +X left, +Y up, +Z forward. SI units throughout. On the city map +X is west and +Z is north.

## Map data

© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), Open Database License. Keep the credit on screen, and share `data/cite.osm.json.gz` and `public/maps/cite.bin` under the same licence if you publish the game.

## The car

Alpine A110 (2017, 252 hp). Size, wheelbase, tracks, weight, tyres, drag, torque, power and top speed are published figures. Weight split, centre of gravity, springs, gear ratios, redline and inertias are estimates, tuned so that 0-100 km/h, the quarter mile and top speed come out right (`tests/physics.test.ts` checks this). The body is modelled by hand from photos and those dimensions; no third-party 3D model is used. Alpine and A110 are trademarks of their owner, so ask before publishing the game with them.

## Simplifications

- Each wheel moves straight up and down relative to the body; roll centre and anti-dive are modelled as link angles, not full wishbone geometry.
- No tyre temperature or wear, brake fade or fuel load. The engine cannot stall.
- Movable obstacles collide as boxes, barrels included.
- Wheels bend, puncture and jam but never come off; body panels do not detach.
- A tyre touches the ground at one point, so kerbs are softened into ramps half a metre wide.
- The city is flat apart from humped bridges. Building heights are estimated where OpenStreetMap has none, and façades are generic except the front of Notre-Dame.
- The lower quays are scenery. Falling in the river puts the car back at the start.
