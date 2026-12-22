# Making a map

A map is one file, either `.json` as described here or the packed `.bin` that `npm run map` writes. Load it from **Maps** in the bottom bar. Start from [`example-map.json`](example-map.json).

The project's `maps/` folder is ignored by git, so private maps can live there without being published.

## The basics

- Lengths are in metres, headings in radians.
- `+X` is west, `+Z` is north. Street level is 0. Heading 0 faces north, π/2 faces west.
- An outline is a flat list `[x, z, x, z, ...]`. A shape is a list of outlines: the outside first, then any holes.
- Surfaces must not overlap: cut a hole for whatever lies inside.
- The map may cover up to 9 km².

Only `start` and `surfaces` are required.

| Field | Content |
|---|---|
| `name` | Name in the menu; the file name if left out |
| `credit` | Source of the data, shown on screen. Needed for OpenStreetMap: `© OpenStreetMap contributors` |
| `start` | `{ "x", "z", "heading" }`, on a surface |
| `surfaces` | `{ "k": kind, "p": shape }`. Level with the street: `asphalt`, `sett`, `fan` (setts in fans), `stream`. Raised: `kerb`, `walk`, `plaza`, `park`, `grass` |
| `buildings` | `{ "p": shape, "y1": height, "s": style }`. City styles: `haussmann`, `old`, `civic`, `gothic`. Village styles: `village`, `shop`, `rubble`, `villa`, `shed`, `church`, `hall`, `wall` |
| `streets` | `{ "n": name, "p": outline }`, the name shown while driving |
| `labels` | `{ "x", "z", "text" }` on the minimap |
| `trees` | `[x, 0, z, height]` |
| `cars` | `[x, z, heading]`, parked |
| `lamps`, `benches`, `bollards` | `[x, z]` |
| `crossings` | `[x, z, heading, street width]` |
| `dashes` | `[x, z, heading]`, lane markings |
| `hoardings` | `[x, z, heading]`, barriers that close a street |
| `fence`, `hedge` | Outlines, left open |

Anything not covered by a surface is water: driving in puts the car back at the start.

## Hills

Add `relief` and the town follows the land; what no surface covers is then open country instead of water.

| Field of `relief` | Content |
|---|---|
| `x0`, `z0` | First corner of the grid |
| `step`, `columns` | Distance between points, and points per row along X |
| `heights` | Metres, row by row. Best between -300 and 300 |
| `tints`, `palette` | Optional ground colours: for each point, a position in the list of colours |

- `horizon` is a second, coarser grid of the same form for the land around the map. Its points must fall on the border of `relief`.
- Slopes steeper than about 50° are drawn as stone walls.
- `y0` and `y1` of buildings are heights in the same scale as `heights`, not above the street.
- Village styles also take `c` (colour of the walls), `rm` (roof: `canal`, `slate`, `metal`, `gravel`) and `rc` (its colour).
