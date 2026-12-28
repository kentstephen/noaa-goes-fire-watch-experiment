# Fire watch experiment

Can public satellite data, read live in a web page with no server, show where fire weather, fuel and active fires line up?

**The map: https://kentstephen.github.io/noaa-goes-fire-watch-experiment/**

This repository holds the map and the tests behind it. The map uses fire weather, active fires, gridMET dryness and a satellite
picture of the ground. Fuel from embeddings, HLS and Sentinel-1 are in the tests only: they added little there.

The layers tested:

- **Fosberg fire weather** from NOAA's HRRR forecast, 3 km (dynamical.org Icechunk)
- **Active fires** from GOES-18 (NOAA's fire product, a scan every 5 minutes)
- **Fuel** from the 10 m AlphaEarth embeddings of the year before a fire
- **HLS and Sentinel-1** for the state of the ground just before it (Microsoft Planetary Computer)

Each test fixes its rule in the script's docstring before any result is seen, and trains nothing.

## Results so far

Southwest Idaho, 42 to 45 N and 117 to 114 W. 0.50 is chance; brackets are 95 % intervals.

**Where a fire starts** (`scripts/backtest.py`): 50 fires, each against 5 other places on the same day, with only what was
known the day before.

| Score | Fire's place ranks higher |
|---|---|
| Fosberg | 0.60 [0.52, 0.68] |
| Fosberg x fuel | 0.62 [0.54, 0.71] |
| Fosberg x fuel x HLS and Sentinel-1 | 0.62 [0.54, 0.70] |

**Which fires get big** (`scripts/goes_find.py`, `scripts/goes_layers.py`): 79 wildfires of 2024 and 2026 at the moment GOES
first saw them, 32 of which passed 1,000 acres.

| At first sight | Big fire ranks higher |
|---|---|
| GOES fire power | 0.67 [0.52, 0.80] |
| Vegetation volume, from the embeddings | 0.65 [0.52, 0.77] |
| Fosberg | 0.58 [0.45, 0.70] |
| Fosberg x fuel type x HLS (the rule fixed beforehand) | 0.56 [0.43, 0.70] |

**A second rule, checked once on fires it had not seen.** The mean of GOES fire power, Fosberg and vegetation volume was fixed in
a commit before any 2023 or 2025 fire was read. On those 37 fires a big one ranked higher 0.76 of the time [0.55, 0.94]. Only 6 of
the 37 passed 1,000 acres, so the interval is wide. (On the 2024 and 2026 fires it was chosen from: 0.79 [0.67, 0.89].)

GOES and the amount of vegetation carry some signal. HLS and Sentinel-1 have not added any to fire size so far. The samples are small and
cover one region.

**Drier than its own past?** (`scripts/predry*.py`): 90 fires drawn, 76 scored on leaf water. The ground before a fire was
not reliably drier than on the same dates in earlier years, and the placebo year failed its check for leaf water.

## Reading GOES by the byte

`scripts/goes_cube.py` indexes NOAA's netCDF files with VirtualiZarr into an Icechunk store of byte references. No pixels are
copied. For two days of scans it read 2.8 MB where the files hold 25 MB, and gave the same fire pixels. The store also
opens in a browser from a static host, with icechunk-js and zarrita. Building it is the slow part: about 6 minutes for a season of
5,180 scans, two seasons at once. For a single pass over a whole season, fetching the small files whole is faster (under a minute).

## Running

Each script carries its own dependencies: `uv run scripts/<name>.py`, usage in the docstring. `backtest.py` and
`goes_layers.py` also read the fuel formula `models/fuel_volume_conus.json` from a clone of
[fire-noaa-aef-moisture-dash](https://github.com/kentstephen/fire-noaa-aef-moisture-dash) in `~/dev/projects`.

Fire records are from NIFC's WFIGS services.

## The map page

`web/` is a static page with no server of its own. It reads public files in the browser: NOAA's HRRR and GOES, gridMET,
and Earth Genome's Sentinel-2 mosaics. Every push to `main` publishes it.

- **Color** is fire weather (the Fosberg index), worked out from HRRR temperature, humidity and wind on its 3 km grid. It
  plays hour by hour as one layer, with low values drawn faintly. The wind is part of the index, so it is not drawn again.
- **Yellow** is fire seen by GOES. Far out, a circle is bigger when the fire is hotter. Up close it is an outline of
  every GOES pixel seen on fire in the hours shown, and a card says what the fire is doing as of the latest scan, how far it has spread and where the
  wind is pushing it.
- **How dry is it there?** The card compares the fire's place with its own past: gridMET's moisture of large dead logs on the
  day before the 24 hours, against 1991 to 2020 within a week of the same date. It is worked out from weather, not seen by
  satellite. In the Idaho tests fires came at somewhat drier than normal times (0.63 on 50 fires, 0.55 on 116; 0.5 = chance).
- **Up close the day is replayed once**, fire weather and the outline together, while the picture of the ground loads and the
  card fills in. Then the picture lands and stays still. Replay on the card runs it again; Space pauses it.
- **The ground** shows up close after the replay: Earth Genome's cloud-free Sentinel-2 mosaic (CC BY 4.0) of the year
  before, so a burn on the map is not already in the picture. The open years are 2022 to 2025.
- The clock plays 24 hours: from 12 hours ago to 12 hours ahead for today, or any past day since 2023. It
  runs only far out. A button adds the next 24 hours: more forecast for today, the day after for a past one.
- Keys: Space plays and pauses, H goes back to the whole country and plays, F is full screen.

GOES pixels are 2 km wide or more, so an outline is rough, and the wind is a forecast that does not know about canyons or
the fire's own wind. Not for emergency decisions. A day of the country loads about
190 MB of weather (half that on a phone, and about a third if the map opens on a fire) and 10 to 30 MB of GOES scans.

    cd web && npm install && npm run dev
