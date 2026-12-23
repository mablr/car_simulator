# Make a map for Car Simulator

PLACE: ask me which place I want

You are an AI agent. Build a map of the place above for the browser game Car Simulator (https://mablr.github.io/car_simulator/). The result is one file, `<place>.carmap`: plain JSON in the format below. The person then opens **Maps → Add a map** in the game and picks that file.

You describe what is there: street lines, building outlines, heights. The game does the rest: it cuts the streets, lays kerbs and pavements, shapes the roofs, paints the fronts, smooths the slopes and makes everything solid. So spend your effort on complete and correct data, not on drawing.

You need internet access and a way to run code. If you have neither, say so instead of inventing a town.

## How to go about it

1. **Choose the area.** 1.5 to 4 km² is a good size; the most is 9 km², but above 4 km² the ground is modelled more coarsely. Put the middle where driving is interesting and varied: avenues, a waterfront, hills. Find the coordinates with a geocoder.
2. **Download the data.** OpenStreetMap has streets, buildings, water, woods and trees nearly everywhere, through the Overpass API (`https://overpass-api.de/api/interpreter`). One query for the whole area is enough:

   ```
   [out:json][timeout:120][bbox:SOUTH,WEST,NORTH,EAST];
   (way["highway"];nwr["building"];nwr["natural"];nwr["landuse"];nwr["leisure"];nwr["waterway"];
    nwr["amenity"];way["barrier"];node["highway"];node["shop"];node["place"];nwr["tourism"];nwr["historic"];);
   out body;>;out skel qt;
   ```

   Then ask once more for the land around, 4 km beyond the area on each side, with only what is seen from afar: `natural` (coastline, water, wood, beach, bare_rock), `landuse=forest` and large `waterway=riverbank`.

   Save the answers to files and work from those. Send a plain User-Agent such as `map-import/1.0`. An answer must start with `{`; if it does not, the server is busy: wait a minute and try again.
3. **Get the relief**, unless the place is truly flat. Hills make the map. Use the finest free elevation data for the country (national surveys often have 1 to 5 m, such as IGN's in France, USGS 3DEP in the United States or the Environment Agency's in England), or worldwide the Terrarium tiles at `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png` (zoom 13 or 14, height = R × 256 + G + B / 256 − 32768). Use bare ground heights (a DTM), never a surface model (DSM) with houses and trees in it: streets would run over the roofs. The worldwide tiles can have pits along coasts: set the sea to 0.
4. **Look for better building data.** Many countries and cities publish building heights, such as BD TOPO in France, or 3D and lidar data on a city's own map server. If a source gives the height of the eaves, add the roof. Otherwise use `height` and `building:levels` from OpenStreetMap, and leave the height out where nothing is known: the game picks a likely one.
5. **Look at the place.** Read about it or look at photos to learn the usual wall colours, roof material and street surfaces, and set them. Do not copy images into the file.
6. **Write a script** that turns the data into the file, so that you can fix something and run it again.
7. **Check it** as described at the end, then hand over the file.

## The file

```json
{
  "format": "carmap",
  "version": 1,
  "name": "Little Example",
  "units": "metres",
  "look": "village",
  "area": [-150, -120, 150, 120],
  "start": { "at": [-100, 0], "heading": 90 },
  "roads": [
    { "line": [[-150, 0], [0, 4], [150, 0]], "kind": "tertiary", "name": "High Street" },
    { "line": [[0, 4], [0, 120]], "kind": "residential", "name": "Church Lane", "surface": "cobbles" },
    { "line": [[60, 2.4], [60, -60]], "kind": "footway" }
  ],
  "areas": [
    { "kind": "wood", "outline": [[-140, 60], [-60, 60], [-60, 115], [-140, 115]] },
    { "kind": "water", "outline": [[90, -110], [140, -110], [140, -70], [90, -70]] },
    { "kind": "parking", "outline": [[-60, -40], [-20, -40], [-20, -8], [-60, -8]] }
  ],
  "buildings": [
    { "outline": [[10, 14], [24, 14], [24, 24], [10, 24]], "height": 8, "color": "#e6d3ae" },
    { "outline": [[24, 14], [36, 14], [36, 24], [24, 24]], "levels": 2, "style": "shop" },
    { "outline": [[12, 50], [24, 50], [24, 80], [12, 80]], "kind": "church", "height": 16, "roof": { "material": "slate" } }
  ],
  "trees": [[-30, 20, 9], [-40, 22]],
  "labels": [{ "at": [18, 65], "text": "Church" }]
}
```

- A point is `[longitude, latitude]` in degrees, in that order. For an invented place, set `"units": "metres"` and use `[east, north]`.
- Everything else is in metres, colours are `"#rrggbb"`, headings are compass degrees (0 north, 90 east).
- Outlines need not repeat the first point. Things may overlap: streets win over areas, and buildings win over streets.
- Only `format`, `version`, `name`, `area` and `roads` are required. Leave out what you do not know, do not write `null`.

| Field | Content |
|---|---|
| `name` | Name in the menu |
| `credit` | Optional line shown on screen, for example the source of the data |
| `look` | `village` (default: rendered houses, tiled roofs, gardens) or `city` (tall stone fronts, paved blocks). Used wherever no `style` is given |
| `area` | `[west, south, east, north]`. Things outside are left out, and barriers close the streets that leave it |
| `start` | `at`, and `heading` if it matters. The game moves it to the closest street |
| `extras` | `false` stops the game from adding likely lamps, parked cars, garden walls, hedges and trees where the file has none. Woods are always filled, unless this is `false` |
| `trees` | `[longitude, latitude, height]`, height optional. Up to 14,000. Give single trees and rows only: the game fills `wood` areas itself. From 50 trees on it stops inventing any in gardens and parks |
| `lamps`, `benches`, `bollards`, `crossings` | Lists of points |
| `labels` | `{ "at", "text" }` for landmarks on the minimap. 5 to 20 is plenty |

### `roads`

| Field | Content |
|---|---|
| `line` | Points along the middle. Streets that meet must share a point |
| `kind` | OpenStreetMap's `highway` value. For cars: `motorway`, `trunk`, `primary`, `secondary`, `tertiary`, `unclassified`, `residential` (default), `living_street`, `service`, `track`. On foot: `pedestrian`, `footway`, `path`, `steps`, `cycleway`. Turn links such as `primary_link` into the road they belong to, and leave out other values |
| `name` | Shown while driving |
| `width` | Of the carriageway. If you leave it out, `kind` and `lanes` decide |
| `lanes` | In total. Lane lines are painted from 2 |
| `sidewalk` | Width of the pavement on each side, 0 for none |
| `surface` | `asphalt` (also for concrete), `cobbles` (OpenStreetMap's `sett`, `unhewn_cobblestone`, `paving_stones`), `fan` (cobbles laid in fans) or `dirt` (`gravel`, `compacted`, `ground`) |
| `bridge` | `true` for a bridge: it runs straight from end to end, with parapets |

There is only one level: leave out roads below others, and tunnels. The one exception is `tunnel=building_passage`: keep that street, and give the building above it a `base`.

Leave out `footway=sidewalk` and `footway=crossing`, as the game adds pavements itself; crossings go into `crossings`. A `pedestrian` way with `area=yes` is a `plaza` in `areas`, not a road.

### `buildings`

| Field | Content |
|---|---|
| `outline`, `holes` | Walls seen from above. `holes` is a list of outlines, for courtyards |
| `height` | From the ground to the top of the roof. On a slope, from the average ground along the walls |
| `levels` | Number of floors, if the height is not known |
| `kind` | OpenStreetMap's `building` value; helps to choose a style |
| `style` | Village: `house` (detached), `townhouse` (in a row), `shop`, `stone` (bare rubble), `church`, `hall` (town hall). City: `haussmann`, `old`, `civic`, `gothic`. Anywhere: `industrial` |
| `color` | Of the walls. Real towns vary: give neighbours slightly different colours |
| `roof` | `shape`: `flat`, `gabled`, `hipped`, `half-hipped`, `mansard`, `skillion`, `pyramidal`, `dome`, `round`. `height` of the roof alone. `material`: `tiles`, `slate`, `metal`, `gravel`. `color` |
| `base` | Height of the underside above the ground, for a part that is raised: over a passage, or the roof of a petrol station (`building=roof`) |

Churches get arched windows but no steeple. Give a tower as a building of its own, with its height and a `pyramidal` roof.

### `areas`

`{ "kind", "outline", "holes" }`, or `{ "kind", "line", "width" }` for a stream. Later ones lie on top.

`grass`, `park`, `meadow`, `wood`, `farmland`, `sand`, `rock`, `water`, `plaza` (paved square), `parking` (bays and parked cars are added), `asphalt`, `cobbles`.

From OpenStreetMap: `forest` is `wood`; `orchard`, `vineyard` and `scrub` are `meadow`; `cemetery`, `pitch` and `garden` are `grass`. Leave out `residential`, `commercial` and the like.

Water, woods, rock, sand and fields also colour the land around, up to 4 km beyond the area: give them there too, roughly drawn. On a coast, make the sea a closed `water` outline from the `natural=coastline` ways: in OpenStreetMap the land lies on their left and the sea on their right.

### `barriers`

`{ "kind", "line", "height" }` with `wall`, `hedge` or `fence`. Height is optional. Town walls and retaining walls are a `wall`; for a retaining wall give only what stands above the upper side, about 1 m. The game goes on inventing garden walls and hedges elsewhere, unless `extras` is `false`.

### `relief` and `horizon`

```json
"relief": { "area": [4.05, 45.01, 4.08, 45.03], "columns": 301, "rows": 281, "heights": [512.3, 512.4] }
```

- A grid of heights in metres above sea level: row by row from north to south, each row from west to east. The first height is the north-west corner of `area`, the last one the south-east corner. `heights` holds exactly `columns` × `rows` numbers.
- `relief` must cover the map's whole `area`, better 80 to 100 m more on each side. Aim for a point every 3 to 10 m, up to about 500,000 points, rounded to 0.1 m.
- `horizon` is a second grid of the same form for the land around, seen from afar: 4 km beyond the map on each side, a point every 40 to 80 m.
- The outer points lie exactly on the edges of `area`. Map servers usually return the middle of pixels instead: ask for a box half a pixel wider on each side.
- Fill gaps in the data. If it comes in steps or whole metres, smooth it.

### `backdrop`

Buildings in the distance, outside `area`, up to 4 km away: plain boxes that cannot be driven to, so that the town does not end at the edge of the map. Up to about 5,000 are drawn cheaply.

```json
"backdrop": [{ "at": [4.09, 45.02], "w": 18, "d": 12, "h": 15, "yaw": 35, "color": "#d8cdb8", "roof": "#8f4d32" }]
```

`at` is the middle, `w`, `d` and `h` are width, depth and height, `yaw` is the heading. Only `at`, `w`, `d` and `h` are required. The box is placed on the ground by the game. Take them from the outlines of the real buildings there.

## Mistakes that spoil a map

- **Lost water, woods and buildings with courtyards.** In OpenStreetMap these are often relations of type `multipolygon`. Join the `outer` ways end to end into closed outlines, and use the `inner` ones as holes. A river is usually a relation with `natural=water` that reaches far beyond the area.
- **Swapped coordinates.** Longitude comes first.
- **Relief upside down.** The first row is the northern one. Compare the height at a hill and at a river with what you know.
- **Streets that do not meet.** Do not simplify or cut lines apart from each other.
- **Modern blocks with old roofs.** With `"look": "city"` a building without a roof shape gets a mansard, as in Paris. Set `"roof": { "shape": "flat" }` on modern ones.
- **Floating roofs.** `base` adds no columns underneath: use it for real passages over streets, not for a kiosk.
- **Streams across a beach or a street.** Leave out drains, culverts and streams that run dry.
- **Houses standing on streets.** A street under a building ends up blocked. Leave that part of the building out or give it a `base` of 3.5 or more.
- **An empty map.** Compare the number of buildings and streets with what you expect of the place.
- **All houses alike.** Set colours and roof materials that fit the region.

## Check it

If you can run Node.js 22.18 or newer, let the game's own code check the file:

```
git clone --depth 1 https://github.com/mablr/car_simulator && cd car_simulator && npm ci
npm run check-map -- /path/to/place.carmap
```

It lists everything that is wrong, with its place in the file, what was left out, and where the lowest and highest points are. It draws the finished map into `place.svg`. Turn that into an image and look at it: compare the streets, the water, the woods and the hills with a real map, then fix your script and repeat until it is right.

Without Node.js, at least check that the JSON can be read, that all numbers are finite, that `heights` has the right length, and draw the streets and buildings yourself to look at them.

If the game refuses the file, the person will paste its message to you: fix the script and make the file again.

## Hand it over

Give the person the `.carmap` file and tell them: open https://mablr.github.io/car_simulator/, press **Maps**, then **Add a map**, and choose the file. It stays in their browser. Say in a few lines what is accurate, what is approximate and where the data comes from.
