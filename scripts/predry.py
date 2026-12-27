# /// script
# requires-python = ">=3.12"
# dependencies = ["pystac-client", "planetary-computer", "rasterio", "numpy", "pandas", "pyproj", "shapely", "requests", "psutil"]
# ///
"""Did the ground read drier than its own normal before a fire?

For each fire: an 8 km box on the edge of the burn nearest the reported start, the 120 days before discovery, and the same days in every earlier
year from 2020. HLS gives NDMI (leaf water) and NDVI (greenness); Sentinel-1 gives VV and VH from one orbit track, so
the viewing angle never changes. All reads come from Planetary Computer and stay in memory. Pixels burned earlier by
another recorded fire (WFIGS, from 2020) are left out, as are water, cloud, shadow and snow.

"in" is ground inside the final perimeter, "out" is ground in the same box outside it. Saved per scene: medians only.

    uv run scripts/predry.py [--fires madre,green] [--threads 4] [--px 120]
"""
import argparse, os, time, warnings
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
import planetary_computer as pc
import psutil
import pystac_client
import rasterio
import requests
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import from_origin
from rasterio.vrt import WarpedVRT
from shapely.geometry import Point, box as shapely_box, shape
from shapely.ops import nearest_points, transform

warnings.filterwarnings("ignore", category=DeprecationWarning)
os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MULTIRANGE="YES", GDAL_CACHEMAX="128",
                  GDAL_HTTP_MERGE_CONSECUTIVE_RANGES="YES", GDAL_HTTP_MAX_RETRY="4", GDAL_HTTP_RETRY_DELAY="2",
                  GDAL_HTTP_TIMEOUT="60", VSI_CACHE="FALSE")
ROOT = Path(__file__).resolve().parent.parent
WFIGS = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters/FeatureServer/0/query"
# slug: name in WFIGS, fuel, start lon, lat (WFIGS initial point; Palisades has none on record, so an approximate one)
FIRES = {
    "smokehouse": ("Smokehouse Creek", "grass", -101.4330, 35.8484),
    "madre": ("Madre", "grass", -120.0898, 35.1107),
    "palisades": ("PALISADES", "brush", -118.543, 34.070),
    "gifford": ("Gifford", "brush", -120.0602, 35.0961),
    "dragonbravo": ("Dragon Bravo", "forest", -112.1038, 36.2392),
    "green": ("Green", "forest", -122.1038, 40.8335),
}
DAYS, PX = 120, 30
N = 8040 // PX
HLS = {"hls2-s30": ("B04", "B8A", "B11"), "hls2-l30": ("B04", "B05", "B06")}
RAM_CAP = 3e9


def perims(where, box=None):
    q = dict(where=where, outFields="poly_IncidentName,poly_GISAcres,attr_FireDiscoveryDateTime", outSR=4326, f="geojson")
    if box:
        q |= dict(geometry=",".join(map(str, box)), geometryType="esriGeometryEnvelope", inSR=4326)
    r = requests.get(WFIGS, params=q, timeout=120).json()
    if "features" not in r:
        raise RuntimeError(r)
    return r["features"]


def read(href, crs, tf, resampling, **opts):
    for attempt in range(3):
        try:
            with rasterio.open(pc.sign(href), **opts) as r, WarpedVRT(r, crs=crs, transform=tf, width=N, height=N, resampling=resampling) as v:
                a = v.read(1).astype("float32")
                if r.nodata is not None:
                    a[a == r.nodata] = np.nan
                return a
        except rasterio.errors.RasterioError:
            if attempt == 2:
                raise
            time.sleep(3)


def run(slug, cat, threads):
    name, fuel, lon, lat = FIRES[slug]
    f = max(perims(f"poly_IncidentName='{name}' AND poly_GISAcres>10000"), key=lambda x: x["properties"]["poly_GISAcres"])
    t0 = pd.Timestamp(f["properties"]["attr_FireDiscoveryDateTime"], unit="ms")
    crs = f"EPSG:{32600 + int((lon + 180) // 6) + 1}"
    fwd = Transformer.from_crs(4326, crs, always_xy=True).transform
    # reported starts can sit kilometers outside the burn: center on the outline's nearest point instead
    x0, y0 = fwd(lon, lat)
    near = nearest_points(transform(fwd, shape(f["geometry"]).buffer(0)).boundary, Point(x0, y0))[0]
    x, y = near.x, near.y
    moved = np.hypot(x - x0, y - y0) / 1000
    half = N * PX / 2
    tf = from_origin(round((x - half) / PX) * PX, round((y + half) / PX) * PX, PX, PX)
    inv = Transformer.from_crs(crs, 4326, always_xy=True).transform
    w, s = inv(x - half, y - half); e, n = inv(x + half, y + half)
    box = [w, s, e, n]

    def burn(feats):
        g = [transform(fwd, shape(k["geometry"]).buffer(0)) for k in feats if k["geometry"]]
        return rasterize(g, (N, N), transform=tf, fill=0, default_value=1).astype(bool) if g else np.zeros((N, N), bool)

    inside = burn([f])
    old = [k for k in perims("1=1", box) if k["properties"]["attr_FireDiscoveryDateTime"]
           and k["properties"]["attr_FireDiscoveryDateTime"] < t0.value / 1e6 - 3600e3]
    prior = burn(old)
    zones = {"in": inside & ~prior, "out": ~inside & ~prior}
    print(f"{slug}: {t0} UTC, box {moved:.1f} km from the reported start, in {zones['in'].mean():.0%} out {zones['out'].mean():.0%} earlier burns {prior.mean():.0%} "
          f"{sorted({k['properties']['poly_IncidentName'] or 'unnamed' for k in old})[:8]}", flush=True)

    jobs, s1 = [], []
    for yr in range(2020, t0.year + 1):
        end = t0 - pd.DateOffset(years=t0.year - yr) - pd.Timedelta(days=1)
        rng = f"{end - pd.Timedelta(days=DAYS):%Y-%m-%d}/{end:%Y-%m-%d}"
        for c in HLS:
            for it in cat.search(collections=[c], bbox=box, datetime=rng).items():
                if it.properties.get("eo:cloud_cover", 0) <= 80:
                    jobs.append((yr, end, c, it))
        s1 += [(yr, end, "s1", it) for it in cat.search(collections=["sentinel-1-rtc"], bbox=box, datetime=rng).items()]
    # neighboring tiles repeat the same pass over the box: keep the tile that covers most of it
    area = shapely_box(*box)
    keep = {}
    for j in jobs:
        k, cov = (j[2], j[3].datetime.date()), shape(j[3].geometry).intersection(area).area
        if k not in keep or cov > keep[k][0]:
            keep[k] = (cov, j)
    jobs = [j for _, j in keep.values()]
    tracks = pd.Series([j[3].properties["sat:relative_orbit"] for j in s1])
    # the track that covers the most years, then the most scenes
    best = max(tracks.unique(), key=lambda t: (len({j[0] for j, k in zip(s1, tracks) if k == t}), (tracks == t).sum()))
    jobs += [j for j, k in zip(s1, tracks) if k == best]

    def one(j):
        yr, end, c, it = j
        if psutil.Process().memory_info().rss > RAM_CAP:
            raise MemoryError("over the RAM cap")
        day = pd.Timestamp(it.datetime).tz_convert(None)
        rec = dict(fire=slug, fuel=fuel, year=yr, days_before=(end - day).total_seconds() / 86400 + 1, sensor=c, scene=it.id)
        if c == "s1":
            # the 80 m overview by name: left to itself GDAL averages from the 10 m pixels, 8 times the download
            opts = dict(overview_level=2) if PX >= 80 else {}
            v = {b: read(it.assets[b].href, crs, tf, Resampling.average, **opts) for b in ("vv", "vh")}
            ok = (v["vv"] > 0) & (v["vh"] > 0)
            v = {b: np.where(ok, a, np.nan) for b, a in v.items()}
        else:
            fm = read(it.assets["Fmask"].href, crs, tf, Resampling.nearest)
            ok = np.isfinite(fm) & (fm != 255)
            ok &= (np.nan_to_num(fm, nan=255).astype("uint8") & 0b111110) == 0
            if ok.mean() < 0.3:
                return None
            r, nir, sw = (read(it.assets[b].href, crs, tf, Resampling.nearest) for b in HLS[c])
            ok &= (r > 0) & (nir > 0) & (sw > 0)
            with np.errstate(all="ignore"):
                v = {"ndmi": (nir - sw) / (nir + sw), "ndvi": (nir - r) / (nir + r)}
        for z, m in zones.items():
            k = m & ok
            rec[f"cover_{z}"] = k.sum() / max(m.sum(), 1)
            for b, a in v.items():
                # medians of linear power, then dB, for the radar
                q = float(np.median(a[k])) if k.sum() > 0.02 * N * N else np.nan
                rec[f"{b}_{z}"] = 10 * np.log10(q) if c == "s1" and q > 0 else q
        return rec

    net0, t = psutil.net_io_counters().bytes_recv, time.time()
    out, bad = [], 0
    with ThreadPoolExecutor(threads) as ex:
        for fut in [ex.submit(one, j) for j in jobs]:
            try:
                r = fut.result()
                if r:
                    out.append(r)
            except MemoryError:
                raise
            except Exception as err:
                bad += 1
                print("  failed:", str(err)[:150], flush=True)
    print(f"  {len(jobs)} scenes, {len(out)} kept, {bad} failed, S1 track {best}, {time.time() - t:.0f} s, "
          f"{(psutil.net_io_counters().bytes_recv - net0) / 1e6:.0f} MB on the whole machine, "
          f"RSS {psutil.Process().memory_info().rss / 1e9:.2f} GB", flush=True)
    return pd.DataFrame(out)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--fires", default=",".join(FIRES))
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--px", type=int, default=120, help="meters; above 30 the files' overviews are read")
    a = ap.parse_args()
    PX, N = a.px, 8040 // a.px
    cat = pystac_client.Client.open("https://planetarycomputer.microsoft.com/api/stac/v1")
    for slug in a.fires.split(","):
        run(slug, cat, a.threads).to_csv(ROOT / "results" / f"predry_{slug}_{PX}m.csv", index=False)
