# Make a map for Car Simulator

PLACE: ask me which place I want

You are an AI agent. Build a map of the place above for the browser game **Car Simulator** (https://mablr.github.io/car_simulator/). The result is one file, `<place>.carmap`: plain JSON in the format below. The person then opens **Maps → Add a map** (or drops the file onto the window) and drives it immediately.

You need internet access and a way to run code. If you have neither, say so instead of inventing a town.

## How the Cyberpunk Night City Engine Renders Your Map

The game renders cities in **Deep Night / Neon Dusk Cyberpunk 2077 style** (default `"atmosphere": "night"`, with live in-game toggle to `"dusk"`):

- **Rain-slicked wet streets** mirror neon signage, street lamps, sky glow, and tail lights automatically.
- **Buildings come alive at night**: every façade style gets crisp procedural glowing windows, ground-floor storefronts, and architectural uplighting. Solid urban buildings **`> 16 m`** automatically receive **neon rooftop edge strips** (plus vertical neon corner accents above `44 m`), and prominent avenues receive **cantilevered holographic blade billboards & rooftop holograms**.
- **Glowing street lamps & wet-asphalt light pools** are placed automatically along sidewalks whenever you leave `lamps` omitted, casting pools of cyan/amber light onto wet tarmac.
- **Dynamic car laser headlights, flying AV sky traffic, sweeping sky searchlights, neon stunt ramps, and street races** layer cleanly over your geometry.
- **360° 4 km background landscapes** stay visible and sparkling at night — distant hills, ocean coastlines, hillside neighbourhoods/favelas, and skyline towers in `horizon`, distant `areas`, and `backdrop` glow against the midnight sky rather than disappearing into grey fog.

You describe what is really there: accurate street lines, clean building footprints, real heights, bare-earth elevation, and 4 km surroundings. The game cuts streets, lays kerbs and pavements, builds roofs, lights the facades, adds neon infrastructure, smooths road slopes, and makes everything solid. Spend your effort on **complete, clean, real-world data**, not on drawing.

## How to go about it

1. **Choose the driveable `area`.** Sweet spot is **1.5 to 4.0 km²** (absolute max is **9.0 km²**). Staying **`<= 4.0 km²`** keeps the sharper **2.5 m** internal terrain mesh (`<= 2.5 km²` gets **2.0 m**; above 4 km² drops to 4.0 m). Centre the box where driving is most scenic and varied (boulevards, waterfronts, hills, intersections). Find exact coordinates with a geocoder.
2. **Download street, building & land-cover data.** OpenStreetMap has streets, buildings, water, woods, beaches, and cliffs nearly everywhere via the Overpass API (`https://overpass-api.de/api/interpreter`).
   - Run one detailed query for the driveable `area` (padded slightly by ~50–100 m):
     ```
     [out:json][timeout:120][bbox:SOUTH,WEST,NORTH,EAST];
     (way["highway"];nwr["building"];nwr["building:part"];nwr["natural"];nwr["landuse"];nwr["leisure"];
      nwr["waterway"];nwr["amenity"];way["barrier"];node["highway"];node["shop"];node["place"];
      nwr["tourism"];nwr["historic"];);
     out body;>;out skel qt;
     ```
   - Run a second **outer-ring query (`+4 km` beyond `area` on all four sides)** for coarse land cover (`natural=coastline`, `natural=water`, `natural=wood`, `landuse=forest`, `natural=bare_rock`, `natural=cliff`, `natural=beach`, `natural=sand`, `waterway=riverbank`) plus surrounding building footprints/peaks to populate `areas` out to `+4 km` and `backdrop`!
   - Save answers to files and work from them. Send a plain `User-Agent` such as `map-import/1.0`. Every valid response starts with `{`; if not, the Overpass server is busy—wait a minute or try a mirror.
3. **Get bare-earth elevation (`relief` + `horizon`)**, unless the place is truly flat. Hills, valleys, and coastal peaks make a map unforgettable.
   - **Prefer bare-earth national or municipal LiDAR MDT/DTM** (1–5 m): e.g. IGN RGE ALTI (France), USGS 3DEP (USA), Environment Agency LiDAR (England), or municipal GIS/ArcGIS MDT ImageServers/FeatureServers.
   - **Beware DSM building-height contamination and coastal sinkholes**: never use a raw Surface Model (DSM) that bakes rooftops and trees into the ground—streets will turn into rollercoasters. Worldwide fallback tiles at `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png` (zoom 13–14, `height = R * 256 + G + B / 256 - 32768`) are useful when no national MDT exists, but watch for coastal sinkholes/negative noise along shorelines and **clamp/verify sea level = `0.0 m`** on ocean water!
   - **Pad `relief.area` by ~80–100 m** beyond map `area`, and **pad `horizon.area` by `>= 4.0–4.2 km` on all four sides** (matching the engine's `4,000 m` horizon edge!).
4. **Look for municipal 3D / LiDAR building heights first.** Before falling back to OSM tags, check municipal GIS portals / ArcGIS FeatureServers (e.g. BD TOPO in France, city cadastral 3D/LiDAR layers, Overture Buildings). If a source gives eaves height, add roof rise. Otherwise use OSM `height` and `building:levels`, and omit height where nothing is known so the game picks a sensible default.
5. **Research the real place.** Check street views/photos and local architecture so wall colours, roof shapes/materials, `look`, `atmosphere`, and `style` mappings match the city's real identity. Do not embed images.
6. **Build a reproducible script** that compiles the cached raw data into `<place>.carmap` so you can iterate cleanly when refining heights, coastlines, or `backdrop`.
7. **Validate and visually inspect** using `check-map` (SVG→PNG) and a real 3D check in the game before handing over the file.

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
- Everything else is in metres, colours are `"#rrggbb"`, headings are compass degrees (`0` north, `90` east).
- Outlines need not repeat the first point. Things may overlap: streets win over areas, and buildings win over streets.
- Only `format`, `version`, `name`, `area`, and `roads` are required. Leave out what you do not know—never write `null`.

| Field | Content |
|---|---|
| `name` | Name in the menu |
| `credit` | Optional attribution shown on screen (e.g. `© OpenStreetMap · IGN / Municipal LiDAR`) |
| `look` | `village` (default: rendered houses, tiled roofs, gardens) or `city` (tall stone/urban fronts, wide sidewalks, paved blocks). Used wherever no building `style` is given |
| `atmosphere` | Optional default lighting preset: `"night"` (default — **Deep Night Cyberpunk**, starry sky, cyber rain, high-beam headlights, vivid neon) or `"dusk"` (**Neon Dusk** twilight). Players can still toggle live with `N` |
| `area` | `[west, south, east, north]`. Driveable region (sweet spot **1.5–4.0 km²**, max **9.0 km²**). Barriers close streets leaving `area` |
| `start` | `at`, and `heading` in compass degrees. Snapped automatically to the closest driveable street |
| `extras` | `false` disables auto-generated lamps, parked cars, garden walls, hedges, and trees. Leave omitted (`true`) for rich Night City streets |
| `trees` | `[longitude, latitude, height]`, height optional. Up to 14,000. Provide single trees/avenue rows; the game fills `wood` areas itself. From 50 trees on it stops inventing garden/park trees |
| `lamps` | **Omit `lamps` unless OSM has comprehensive citywide coverage!** Even an empty `[]` or sparse list disables ALL engine auto-lamps & glowing wet-asphalt street light pools |
| `benches`, `bollards`, `crossings` | Lists of points |
| `labels` | `{ "at", "text" }` for districts & landmarks on the radar minimap (5–20 is ideal) |
| `relief`, `horizon` | Elevation grids covering `area` (`+80–100 m` pad) and surroundings (`+4.0–4.2 km` pad) |
| `backdrop` | Up to ~3,500–5,500 distant non-solid 3D skyline/hillside/monument boxes out to `+4 km` beyond `area` |

### `roads`

| Field | Content |
|---|---|
| `line` | Points along the centre line. Streets that meet **must share an exact vertex** for clean junctions and 100% road connectivity |
| `kind` | OSM `highway` value. Driven: `motorway`, `trunk`, `primary`, `secondary`, `tertiary`, `unclassified`, `residential` (default), `living_street`, `service`, `track`. Foot/bike: `pedestrian`, `footway`, `path`, `steps`, `cycleway`. Map `*_link` (e.g. `primary_link`) to its parent kind and omit unsupported values |
| `name` | Shown live on the HUD GPS bar while driving |
| `width` | Carriageway width in m. If omitted, `kind` and `lanes` decide |
| `lanes` | Total lanes. Dashed lane lines are painted from `2` up |
| `sidewalk` | Pavement width per side in m, `0` for none |
| `surface` | `asphalt` (also for concrete), `cobbles` (`sett`, `unhewn_cobblestone`, `paving_stones`), `fan` (fan-laid cobbles), or `dirt` (`gravel`, `compacted`, `ground`) |
| `bridge` | `true` for a bridge: runs straight end-to-end with parapets |

There is only one ground level: drop tunnels, underground garages, and lower stacked roads. The sole exception is `tunnel=building_passage`: keep that street and give the overhanging building section `base >= 3.5`.

Drop `footway=sidewalk` and `footway=crossing` (the game generates pavements itself; put crossings in `crossings`). A `pedestrian` polygon (`area=yes`) belongs in `areas` as `plaza`, not in `roads`.

### `buildings`

| Field | Content |
|---|---|
| `outline`, `holes` | Footprint seen from above. `holes` is a list of courtyard rings |
| `height` | Ground-to-roof-top height in m (on a slope, measured from average ground around the perimeter) |
| `levels` | Floor count when exact height is unknown |
| `kind` | OSM `building` value; guides fallback style when `style` is omitted |
| `style` | City: `haussmann`, `old`, `civic`, `gothic`. Village: `house`, `townhouse`, `shop`, `stone`, `church`, `hall`. Anywhere: `industrial` |
| `color` | Wall colour (`#rrggbb`). Real blocks vary—give neighbouring buildings distinct subtle hues |
| `roof` | `shape`: `flat`, `gabled`, `hipped`, `half-hipped`, `mansard`, `skillion`, `pyramidal`, `dome`, `round`. `height` (roof alone). `material`: `tiles`, `slate`, `metal`, `gravel`. `color` |
| `base` | Underside clearance above ground in m. **Reserve `base >= 3.5` strictly for real overhead road passages** (`tunnel=building_passage` / skybridges)—never on standalone kiosks/pavilions |

**Intentional `style` mapping for AAA Night City visuals:**

- **`haussmann` / `old`**: multi-storey avenues, apartment towers, and dense urban blocks (automatically receive glowing emissive apartment grids, rooftop neon edge trim above `16 m`, vertical neon corner spines above `44 m`, and cantilevered holographic avenue billboards).
- **`civic` / `gothic`**: hero landmarks (palaces, grand hotels, museums, civic halls, cathedrals) — rendered with dramatic lower-colonnade architectural night uplighting and bright upper contrast.
- **`shop`**: beachfront *quiosques*, cafés, night-market stalls, and low commercial storefronts — rendered with warm neon fascia strips and glowing street-level shop windows.
- **`house`** (or `townhouse`): hillside neighbourhoods, favelas, and detached residential clusters — dense, varied warm/terracotta walls with lively nighttime window lights.

**Important roof rule for modern cities:** When `"look": "city"`, any urban building without an explicit `roof.shape` defaults to a Parisian **`mansard`** roof! Always set `"roof": { "shape": "flat" }` (with `"material": "gravel"` or `"metal"`) on modern high-rises, concrete slabs, and flat-roofed blocks.

Churches get arched windows but no automatic spire—model bell towers/spires as separate tall footprints with `"roof": { "shape": "pyramidal" }` (or `"dome"`).

### `areas` (Extend Coarse Land Cover `+4 km` Beyond `area`!)

`{ "kind", "outline", "holes" }`, or `{ "kind", "line", "width" }` for a stream/canal. Later items paint on top.

Kinds: `grass`, `park`, `meadow`, `wood`, `farmland`, `sand`, `rock`, `water`, `plaza` (paved square), `parking` (adds painted bays & parked cars), `asphalt`, `cobbles`.

From OpenStreetMap: `forest` → `wood`; `orchard`, `vineyard`, `scrub` → `meadow`; `cemetery`, `pitch`, `garden` → `grass`; `beach` → `sand`; `bare_rock`, `cliff`, `scree` → `rock`. Omit zoning areas (`residential`, `commercial`, `industrial`).

**4 km Horizon Painting Rule:** The engine rasterizes `water`, `wood`, `rock`, `sand`, `grass`, `park`, `meadow`, and `farmland` across the **entire 4 km horizon mesh** (at zero Clipper cost!). Extend your coarse `areas` out to **`+4 km` beyond `area`**:
- **Coastal cities**: build closed `water` polygons directly from OSM's directed `natural=coastline` ways (in OSM, land is always on the **left** and ocean on the **right** of coastline ways—stitch coastline segments across the `+4.2 km` bbox and close around the ocean side!), plus bays, harbours, lagoons, and wide rivers.
- **Surrounding terrain**: include coarse `wood` (forested hills), `rock` (granite peaks/cliffs), and `sand` (neighbouring beaches) out to `+4 km` so the entire 360° horizon renders sparkling nocturnal ocean/rivers, beaches, forested ridges, and bare-rock peaks instead of plain default grass!

### `barriers`

`{ "kind", "line", "height" }` with `wall`, `hedge`, or `fence`. Height is optional (`0.3` to `8` m). Retaining walls should use only the height protruding above the upper ground (~`1` m).

### `relief`, `horizon`, and 4 km `backdrop` Landscapes

#### `relief` and `horizon`

```json
"relief": { "area": [4.05, 45.01, 4.08, 45.03], "columns": 301, "rows": 281, "heights": [512.3, 512.4] }
```

- Row-major grid of heights in metres above sea level: **north to south**, each row **west to east** (`heights[0]` is north-west, last value is south-east; exact length `columns * rows`).
- **`relief`**: must cover all of `area`—**pad `relief.area` by `~80–100 m` outside `area`** on all four sides so border slopes and blending stay seamless. Aim for `3` to `10 m` spacing (up to ~500,000 points), rounded to `0.1 m`.
- **`horizon`**: coarse outer grid for surrounding hills, bays, and mountain silhouettes—**pad `horizon.area` by `>= 4.0–4.2 km` beyond `area` on all four sides** (matching the engine's `4,000 m` horizon reach!), with `40` to `80 m` grid spacing.
- Outer samples sit directly on the edges of `area`. Because raster/DEM servers return pixel centres, request a box half a pixel wider on every side.
- Fill all `NaN`/nodata voids, smooth staircase/integer artefacts, verify `0.0 m` sea level on coastal water, and never feed raw DSM rooftop spikes into terrain.

#### `backdrop` — 360° Distant Skylines, Hillside Neighbourhoods & Peak Monuments

```json
"backdrop": [
  { "at": [-43.1682, -22.9615], "w": 10, "d": 8, "h": 11, "yaw": 35, "color": "#c96a42", "roof": "#8f4d32" },
  { "at": [-43.1955, -22.9840], "w": 26, "d": 18, "h": 54, "yaw": 12, "color": "#d8dce6", "roof": "#6a7488" }
]
```

Populate `backdrop` with distant 3D boxes outside the driveable `area` (and on surrounding hills up to **4 km** out!) so the player never stares at bare horizon hills:

| Field | Content |
|---|---|
| `at` | Centre `[longitude, latitude]` (or `[east, north]` in `metres`). Grounded automatically on `relief`/`horizon` with its base sunk into slopes so hillside boxes never float |
| `w`, `d` | Box width and depth in metres (`1` to `300`) |
| `h` | Box height above ground in metres (`1` to `450`) |
| `yaw` | Optional compass heading in degrees (`-360` to `360`) |
| `color`, `roof` | Optional wall and roof `#rrggbb` colours |
| `glow` | Optional `true` to highlight hero skyline landmarks / illuminated hilltop monuments |

- **Zero collision & near-zero GPU cost**: `backdrop` boxes are non-solid and merged into coarse frustum-culled batches. Use **~1,500–5,500 boxes** freely to build neighbouring district skylines (e.g., Ipanema/Leme/Botafogo towers, distant Manhattan/Shinjuku clusters), hillside neighbourhoods/favelas climbing dark slopes, bridges/piers, and iconic high-peak silhouettes (lighthouses, mountain stations, hilltop monuments).
- **Automatic Night City sparkle**: distant `backdrop` boxes automatically receive warm/cyan/magenta night-window constellations & dramatic uplighting against the dark sky—giving breathtaking 360° depth!

## Mistakes that spoil a map

- **Including an empty or sparse `lamps` array.** Leaving `"lamps": []` or importing only a handful of OSM `highway=street_lamp` nodes disables ALL engine auto-lamps and glowing wet-asphalt street light pools! **Omit `lamps`** unless OSM has dense, citywide lamp coverage.
- **Forgetting `"roof": { "shape": "flat" }` in `look: "city"`.** Without an explicit flat roof, every modern high-rise and concrete block gets a Parisian mansard roof!
- **Floating UFO kiosks (`base: 3.5` on `building=roof`).** The engine does not generate support columns under raised roofs—giving a standalone beach kiosk, gas canopy, or pavilion `base: 3.5` leaves a floating slab in mid-air! Reserve `base >= 3.5` strictly for real overhead road passages (`tunnel=building_passage`), and render pavilions/kiosques as solid `"style": "shop"` structures.
- **Broken landmark footprints & bloated podiums.** Iconic landmarks in OSM are often mapped purely as `building:part` ways without a parent `building=*` outline—keep standalone `building:part` footprints! Conversely, drop full-block cadastral monoliths that swallow courtyards, and never extrude a wide low podium to the height of the single skyscraper sitting on top of it.
- **Lost water, woods, and courtyards.** In OSM these are frequently `type=multipolygon` relations. Stitch `outer` ways end-to-end into closed rings and attach `inner` ways as `holes`. For coastal cities, build the ocean polygon from directed `natural=coastline` ways extending `+4.2 km` out.
- **Storm-drain streams cutting across beaches.** Drop intermittent `waterway=stream` / `waterway=drain` / `tunnel=culvert` lines crossing sandy beaches or roads—they carve ugly dark trenches across the shoreline.
- **DSM rooftop spikes & Terrarium coastal sinkholes.** Always use bare-earth MDT when available, clamp coastal ocean to `0.0 m`, and verify the north row is first (upside-down relief triggers a perched-water warning).
- **Tunnels, disconnected junctions, and buildings blocking roads.** Drop underground/tunnel roads (except `tunnel=building_passage`), never simplify away shared intersection nodes (keep 100% road connectivity), and verify no solid building sits on a carriageway.
- **Swapped coordinates or uniform clones.** Longitude always comes first `[lon, lat]`. Vary building colours across neighbours and assign intentional `style` values (`haussmann`/`old`, `civic`/`gothic`, `shop`, `house`).

## Check it

If you can run Node.js 22.18 or newer, validate the file with the game's own compiler before handing it over:

```
git clone --depth 1 https://github.com/mablr/car_simulator && cd car_simulator && npm ci
npm run check-map -- /path/to/place.carmap
```

It reports every schema error with its exact path, lists anything omitted or odd (`Odd:` warnings—aim for **0 errors and 0 warnings**), prints lowest/highest elevations, and writes `place.svg`.

1. **SVG → PNG visual check**: render `place.svg` to PNG (e.g. `rsvg-convert` / `sharp` / Chromium) and inspect it against a real satellite/street map—verify coastline & ocean orientation, road connectivity, landmark footprints, beaches/woods/parks, and zero buildings sitting on streets.
2. **Real 3D check** (recommended if you have a browser/headless Chromium): open the game, load `<place>.carmap` via **Maps → Add a map**, and verify the driveable streets, elevations, rooftop shapes, glowing night skyline, 4 km horizon, and `backdrop` hills look crisp from street level and elevated vantage points.

Without Node.js, verify valid JSON, finite numbers everywhere, exact `columns * rows` height counts, and plot the streets, coastlines, and buildings yourself to inspect them.

If the game refuses the file, the user will paste its diagnostic message—fix your generator script and rebuild cleanly.

## Hand it over

Give the user the `<place>.carmap` file and tell them: open https://mablr.github.io/car_simulator/, click **Maps → Add a map** (or drag and drop the file onto the game), and pick the file—it stays locally in their browser. Briefly summarize the data sources used (OSM, LiDAR MDT, 3D heights), area size, `backdrop` coverage, and anything approximate.
