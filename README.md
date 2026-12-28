# Fire watch experiment

A live map of fire weather and active fires over the lower 48 states, read straight from public data in the browser.

**The map: https://kentstephen.github.io/noaa-goes-fire-watch-experiment/**

`web/` is a static page with no server of its own. It reads public files in the browser: NOAA's HRRR and GOES, gridMET, USGS NLCD, Overture Maps,
and Earth Genome's Sentinel-2 mosaics. Every push to `main` publishes it.

- **Color** is fire weather on dry, burnable land, as one number. It starts from the Fosberg index, worked out from HRRR
  temperature, humidity and wind on its 3 km grid. That is raised or lowered for drought (Goodrick's modified Fosberg, with
  the Keetch-Byram index from a year of gridMET rain and heat), then multiplied by the share of the land that can burn
  (USGS Annual NLCD: nothing for water, towns and bare ground, about a third for crops). It plays hour by hour, with low
  values drawn faintly. Thin desert scrub counts as burnable, so deserts look brighter than they should.
  Those two records stop at the border: southern Canada and northern Mexico show the plain Fosberg index.
- **Yellow** is fire seen by GOES. Far out, a circle is bigger when the fire is hotter. Up close it is an outline of
  every GOES pixel seen on fire in the hours shown, and a card says what the fire is doing as of the latest scan, how far it has spread and where the
  wind is pushing it.
- **Where is it?** The counties and state under the fire's pixels, and the towns it is in or near, or else how far it is from
  the nearest one. It is worked out again as scans come in, so a fire that crosses a county line says so. The names are from
  Overture Maps' divisions, read a few map tiles at a time from the newest release.
- **Is it drier than usual there?** One line on the card compares the fire's place with its own past: gridMET's moisture of large dead logs on the
  day before the first hour, against the average within a week of the same date over every other year since 1991. It is worked out from weather, not seen by
  satellite. A small chart shows how far from that average the last four months were, on the same scale for every fire.
- **Up close the whole outline is there from the start, and the day is replayed once inside it**: the burned part fills in, with
  fire weather, while the picture of the ground loads and the card fills in. Then the picture lands and stays still. Replay on
  the card runs it again; Space pauses it.
- **Fires load first.** Going to a fire reads the scans of the satellite that covers it before the weather, drought and land cover,
  so the outline is there when the map lands.
- **The ground** shows up close after the replay: Earth Genome's cloud-free Sentinel-2 mosaic (CC BY 4.0) of the year
  before, so a burn on the map is not already in the picture. The open years are 2022 to 2025.
- The clock plays 48 hours: from 12 hours ago to 36 hours ahead for today, or two days from any past day since 2023. It
  starts as soon as the first hours are in, and runs only far out.
- Keys: Space plays and pauses, H goes back to the whole country and plays, F is full screen.

GOES pixels are 2 km wide or more, so an outline is rough, and the wind is a forecast that does not know about canyons or
the fire's own wind. Not for emergency decisions. Two days of the
country load about 380 MB of weather (half that on a phone, and about a third if the map opens on a fire), 20 to 60 MB of
GOES scans, 38 MB of rain and heat, and 9 MB of land cover.

## Built with

[deck.gl-raster](https://github.com/developmentseed/deck.gl-raster), [MapLibre](https://github.com/maplibre/maplibre-gl-js) and
[jsfive](https://github.com/usnistgov/jsfive). Place names are from [Overture Maps](https://overturemaps.org).
How dry a place is comes from [gridMET](https://www.climatologylab.org/gridmet.html), daily weather on a 4 km grid since 1979.
Land cover is USGS Annual NLCD, from the [copy on Source Cooperative](https://source.coop/kylebarron/usgs-landcover).

## Running

    cd web && npm install && npm run dev
