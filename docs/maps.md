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
| `surfaces` | `{ "k": kind, "p": shape }`. Level with the street: `asphalt`, `sett`. Raised: `kerb`, `walk`, `plaza`, `park`, `grass` |
| `buildings` | `{ "p": shape, "y1": height, "s": style }`. Styles: `haussmann`, `old`, `civic`, `gothic` |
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
