# Fire watch experiment: GOES, HLS, Sentinel-1 and embeddings

Can public satellite data, read live in a web page with no server, show where fire weather, fuel and active fires line up?
This repository holds the tests behind that idea. The map itself is not built yet.

The layers:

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

GOES and the amount of vegetation carry some signal. HLS and Sentinel-1 have not added any so far. The samples are small and
cover one region.

**Drier than its own past?** (`scripts/predry*.py`): 90 fires drawn, 76 scored on leaf water. The ground before a fire was
not reliably drier than on the same dates in earlier years, and the placebo year failed its check for leaf water.

## Reading GOES by the byte

`scripts/goes_cube.py` indexes NOAA's netCDF files with VirtualiZarr into an Icechunk store of byte references. No pixels are
copied. For two days of scans it read 2.8 MB where the files hold 25 MB, and gave the same fire pixels. The store also
opens in a browser from a static host, with icechunk-js and zarrita.

## Running

Each script carries its own dependencies: `uv run scripts/<name>.py`, usage in the docstring. `backtest.py` and
`goes_layers.py` also read the fuel formula `models/fuel_volume_conus.json` from a clone of
[fire-noaa-aef-moisture-dash](https://github.com/kentstephen/fire-noaa-aef-moisture-dash) in `~/dev/projects`.

Fire records are from NIFC's WFIGS services.
