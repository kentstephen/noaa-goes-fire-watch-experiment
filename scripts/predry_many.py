# /// script
# requires-python = ">=3.12"
# dependencies = ["pystac-client", "planetary-computer", "rasterio", "numpy", "pandas", "pyproj", "shapely", "requests", "psutil"]
# ///
"""The question of predry.py over many fires: was the ground drier than its own normal before it burned?

Fires: WFIGS perimeters of 1,000 to 300,000 acres, lower 48, 2023 on, fuel group on record. A random draw (fixed seed)
of --per each for Grass, Brush and Timber, at most one per 1-degree square within a fuel. The window is the 30 days
before discovery (HLS, the 5 least cloudy passes a year) and 45 days (Sentinel-1A, one track, grass and brush only),
against the same days of every earlier year from 2020. Box, masks and zones are those of predry.py, at 120 m.
Saves medians per scene to results/predry_many_<fuel>.csv, no imagery.

    uv run scripts/predry_many.py --fuel Grass [--per 30] [--fires 8]
"""
import argparse, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
import psutil
import pystac_client
import requests
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import from_origin
from shapely.geometry import Point, box as shapely_box, shape
from shapely.ops import nearest_points, transform

import predry
from predry import HLS, RAM_CAP, WFIGS, perims, read

PX, N = 120, 67
predry.PX, predry.N = PX, N  # read() warps to this grid
OUT = Path(__file__).resolve().parent.parent / "results" / "predry_many.csv"


def pick(per):
    r = requests.get(WFIGS, timeout=120, params=dict(
        where="poly_GISAcres>=1000 AND poly_GISAcres<=300000 AND attr_FireDiscoveryDateTime>=DATE '2023-01-01' "
              "AND attr_IncidentTypeCategory='WF' AND attr_PredominantFuelGroup IN ('Grass','Brush','Timber')",
        outFields="OBJECTID,poly_IncidentName,poly_GISAcres,poly_IRWINID,attr_FireDiscoveryDateTime,attr_POOState,"
                  "attr_PredominantFuelGroup,attr_InitialLatitude,attr_InitialLongitude",
        returnGeometry="false", resultRecordCount=4000, f="json")).json()
    d = pd.DataFrame([f["attributes"] for f in r["features"]])
    d.columns = [c.split("_", 1)[-1] for c in d]
    d = d.dropna(subset=["IRWINID", "InitialLatitude", "InitialLongitude"]).sort_values("GISAcres", ascending=False).drop_duplicates("IRWINID")
    d = d[d.InitialLatitude.between(24, 49.5) & d.InitialLongitude.between(-125, -66)]
    d["cell"] = np.floor(d.InitialLatitude).astype(int).astype(str) + "_" + np.floor(d.InitialLongitude).astype(int).astype(str)
    d = d.sample(frac=1, random_state=7).drop_duplicates(["PredominantFuelGroup", "cell"])
    return d.groupby("PredominantFuelGroup").head(per)


def run(f, cat):
    t0 = pd.Timestamp(f.FireDiscoveryDateTime, unit="ms")
    lon, lat = f.InitialLongitude, f.InitialLatitude
    crs = f"EPSG:{32600 + int((lon + 180) // 6) + 1}"
    fwd = Transformer.from_crs(4326, crs, always_xy=True).transform
    inv = Transformer.from_crs(crs, 4326, always_xy=True).transform
    geom = perims(f"OBJECTID={f.OBJECTID}")[0]
    g = transform(fwd, shape(geom["geometry"]).buffer(0))
    c = nearest_points(g.boundary, Point(*fwd(lon, lat)))[0]
    if c.distance(Point(*fwd(lon, lat))) > 25000:
        return []  # the reported start belongs to some other place
    half = N * PX / 2
    tf = from_origin(c.x - half, c.y + half, PX, PX)
    w, s = inv(c.x - half, c.y - half); e, n = inv(c.x + half, c.y + half)
    box = [w, s, e, n]
    ras = lambda gs: rasterize(gs, (N, N), transform=tf, fill=0, default_value=1).astype(bool) if gs else np.zeros((N, N), bool)
    old = [k for k in perims("1=1", box) if k["geometry"] and k["properties"]["attr_FireDiscoveryDateTime"]
           and k["properties"]["attr_FireDiscoveryDateTime"] < f.FireDiscoveryDateTime - 86400e3]
    prior = ras([transform(fwd, shape(k["geometry"]).buffer(0)) for k in old])
    inside = ras([g])
    zones = {"in": inside & ~prior, "out": ~inside & ~prior}
    if zones["in"].mean() < 0.05:
        return []

    jobs, s1 = [], []
    for yr in range(2020, t0.year + 1):
        end = t0 - pd.DateOffset(years=t0.year - yr) - pd.Timedelta(days=1)
        rng = lambda k: f"{end - pd.Timedelta(days=k):%Y-%m-%d}/{end:%Y-%m-%d}"
        best = {}
        for it in cat.search(collections=list(HLS), bbox=box, datetime=rng(30)).items():
            k = (it.collection_id, it.datetime.date())
            cov = shape(it.geometry).intersection(shapely_box(*box)).area
            if k not in best or cov > best[k][0]:
                best[k] = (cov, it)
        its = sorted((i for _, i in best.values()), key=lambda i: i.properties.get("eo:cloud_cover", 100))
        jobs += [(yr, end, i.collection_id, i) for i in its[:5]]
        if f.PredominantFuelGroup != "Timber":
            s1 += [(yr, end, "s1", i) for i in cat.search(collections=["sentinel-1-rtc"], bbox=box, datetime=rng(45)).items()
                   if i.id.startswith("S1A")]
    if s1:
        tr = [j[3].properties["sat:relative_orbit"] for j in s1]
        k = max(set(tr), key=lambda t: (len({j[0] for j, q in zip(s1, tr) if q == t}), tr.count(t)))
        jobs += [j for j, q in zip(s1, tr) if q == k]

    rows = []
    for yr, end, c_, it in jobs:
        if psutil.Process().memory_info().rss > RAM_CAP:
            raise MemoryError("over the RAM cap")
        try:
            if c_ == "s1":
                v = {b: read(it.assets[b].href, crs, tf, Resampling.average, overview_level=2) for b in ("vv", "vh")}
                ok = (v["vv"] > 0) & (v["vh"] > 0)
            else:
                fm = read(it.assets["Fmask"].href, crs, tf, Resampling.nearest)
                ok = np.isfinite(fm) & (fm != 255) & ((np.nan_to_num(fm, nan=255).astype("uint8") & 0b111110) == 0)
                if ok.mean() < 0.3:
                    continue
                r, nir, sw = (read(it.assets[b].href, crs, tf, Resampling.nearest) for b in HLS[c_])
                ok &= (r > 0) & (nir > 0) & (sw > 0)
                with np.errstate(all="ignore"):
                    v = {"ndmi": (nir - sw) / (nir + sw), "ndvi": (nir - r) / (nir + r)}
        except Exception as err:
            print("  failed:", str(err)[:120], flush=True)
            continue
        rec = dict(fire=f.IRWINID, name=f.IncidentName, state=f.POOState, fuel=f.PredominantFuelGroup, acres=round(f.GISAcres),
                   start=t0, lon=lon, lat=lat, fire_year=t0.year, year=yr, sensor=c_, scene=it.id)
        for z, m in zones.items():
            k = m & ok
            rec[f"cover_{z}"] = round(k.sum() / max(m.sum(), 1), 3)
            for b, a in v.items():
                q = float(np.median(a[k])) if k.sum() >= 50 else np.nan
                rec[f"{b}_{z}"] = round(10 * np.log10(q) if c_ == "s1" and q > 0 else q, 4)
        rows.append(rec)
    return rows


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--per", type=int, default=30)
    ap.add_argument("--fuel", choices=["Grass", "Brush", "Timber"], help="one fuel only, so the three can run side by side")
    ap.add_argument("--fires", type=int, default=10, help="fires read at once, one file at a time each")
    ap.add_argument("--resume", action="store_true", help="only the fires with no rows yet (after a rate limit)")
    a = ap.parse_args()
    fires = pick(a.per)
    if a.fuel:
        fires = fires[fires.PredominantFuelGroup == a.fuel]
        OUT = OUT.with_name(f"predry_many_{a.fuel.lower()}.csv")
    print(fires.groupby("PredominantFuelGroup").size().to_dict(), flush=True)
    kept = []
    if a.resume and OUT.exists():
        kept = pd.read_csv(OUT).to_dict("records")
        fires = fires[~fires.IRWINID.isin({k["fire"] for k in kept})]
        print(f"resume: {len(fires)} fires without rows", flush=True)
    cat = pystac_client.Client.open("https://planetarycomputer.microsoft.com/api/stac/v1")
    n0, t, rows, bad, empty = psutil.net_io_counters().bytes_recv, time.time(), kept, 0, 0
    with ThreadPoolExecutor(a.fires) as ex:
        futs = [(f, ex.submit(run, f, cat)) for f in fires.itertuples()]
        for i, (f, fu) in enumerate(futs, 1):
            try:
                r = fu.result()
                rows += r
                empty += not r
            except MemoryError:
                raise
            except Exception as err:
                bad += 1
                print(f"  {f.IncidentName}: {type(err).__name__} {str(err)[:150]}", flush=True)
            if i % 5 == 0:
                pd.DataFrame(rows).to_csv(OUT, index=False)
                print(f"{i}/{len(futs)} {time.time() - t:.0f} s, {(psutil.net_io_counters().bytes_recv - n0) / 1e9:.2f} GB, "
                      f"RSS {psutil.Process().memory_info().rss / 1e9:.2f} GB", flush=True)
    pd.DataFrame(rows).to_csv(OUT, index=False)
    print(f"done: {len(rows)} scenes, {bad} fires failed, {empty} fires unusable", flush=True)
