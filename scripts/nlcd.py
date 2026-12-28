# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy", "rasterio", "pandas"]
# ///
"""How much of each cell can burn, 0 to 1, from USGS Annual NLCD (30 m, public domain; the COG mirror on Source Cooperative).

Not burnable: water, ice, developed, barren and cultivated crops. Burnable: forest, shrub, grass, pasture and wetlands.
Read from the COG's overviews, whose pixels are single 30 m classes thinned out, so a share is a count over a sample.

    uv run scripts/nlcd.py        the share at the test fires and the places beside them
"""
from pathlib import Path

import numpy as np
import rasterio
from rasterio.warp import transform

URL = "/vsicurl/https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop/kylebarron/usgs-landcover/annual-nlcd/c1/v1/cu/mosaic/Annual_NLCD_LndCov_{}_CU_C1V1.tif"
NOT = [11, 12, 21, 22, 23, 24, 31, 82]
ENV = dict(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif", GDAL_HTTP_MULTIPLEX="YES", GDAL_NUM_THREADS="8", GDAL_HTTP_MAX_RETRY="3")


def share(year, lon, lat, factor=32):
    """On a regular grid of cell centers, lat falling. Factor 32 is one sample a kilometer."""
    with rasterio.Env(**ENV), rasterio.open(URL.format(year)) as s:
        k = s.overviews(1).index(factor)
        with rasterio.open(URL.format(year), overview_level=k) as o:
            a, t, crs = o.read(1), o.transform, o.crs
    r, c = np.nonzero((a > 0) & (a < 250)); v = a[r, c]
    x, y = t.c + (c + 0.5) * t.a, t.f + (r + 0.5) * t.e
    lo, la = (np.asarray(z) for z in transform(crs, "EPSG:4326", x, y))
    i = np.rint((lo - lon[0]) / (lon[1] - lon[0])).astype(int); j = np.rint((lat[0] - la) / (lat[0] - lat[1])).astype(int)
    ok = (i >= 0) & (j >= 0) & (i < len(lon)) & (j < len(lat)); n = len(lon) * len(lat); at = j[ok] * len(lon) + i[ok]
    all_ = np.bincount(at, minlength=n); b = np.bincount(at, ~np.isin(v[ok], NOT), n)
    with np.errstate(invalid="ignore"):
        return (b / all_).reshape(len(lat), len(lon))


if __name__ == "__main__":
    import pandas as pd
    p = pd.read_csv(Path(__file__).resolve().parents[1] / "results/backtest_places.csv")
    lon, lat = np.arange(-125, -66, 1 / 30), np.arange(50, 24, -1 / 30)  # about 3 km
    s = share(2023, lon, lat, 8)
    p["share"] = [s[int(round((50 - a) * 30)), int(round((o + 125) * 30))] for o, a in zip(p.lon, p.lat)]
    for n, g in p.groupby("is_fire"):
        print("fires " if n else "beside", len(g), f"middle share {g.share.median():.2f}; under half burnable {np.mean(g.share < .5):.0%}")
    print(p[(p.is_fire == 1) & (p.share < .5)][["name", "acres", "group", "share"]].to_string())
