# /// script
# requires-python = ">=3.12"
# dependencies = ["obstore", "h5py", "numpy", "pandas", "pyarrow", "psutil", "requests", "shapely", "pyproj", "scipy"]
# ///
"""Fires as GOES-West first saw them in southwest Idaho, and how big each one got.

detect <year>  every fire pixel (low probability left out) of one GOES-18 CONUS scan per 30 minutes, June 15 to September 30,
               to data/goes_det_<year>.parquet. About 1.3 GB streamed a season, nothing kept but the pixels.
events         pixels that touch on the same or the next day are one event; its first scan is what the map would show
               first. Each is matched to the nearest WFIGS wildfire start within 5 km, discovered from 3 days before to
               1 day after; only a fire's first event is kept. An unmatched event within 3 km of a perimeter discovered in
               the 60 days before is part of that fire and is dropped. Writes results/goes_events.csv.

    uv run scripts/goes_find.py detect 2024      then detect 2026, then events 2024 2026
2023 and 2025 came through the virtual cube instead (goes_cube.py build, then fires), same scans and same fire classes:
    uv run scripts/goes_find.py events 2023 2025 check      writes results/goes_events_check.csv
"""
import io, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
import goes_grid as g

W, S, E_, N_ = g.AREA


def detect(year):
    import h5py, obstore, psutil
    t = time.time()
    days = [d.dayofyear for d in pd.date_range(f"{year}-06-15", f"{year}-09-30")]
    with ThreadPoolExecutor(16) as ex:
        keys = [k for ks in ex.map(lambda d: g.pick(g.list_day(year, d), 30), days) for k in ks]
    print(f"{year}: {len(keys)} scans listed in {time.time() - t:.0f} s", flush=True)
    bad = []

    def one(k):
        for a in range(3):
            try:
                with h5py.File(io.BytesIO(bytes(obstore.get(g.s3, k).bytes()))) as f:
                    p, gr = g.proj_of(f), g.grid_of(f)
                    r0, r1, c0, c1 = g.window(p, gr)
                    m = f["Mask"][r0:r1, c0:c1]
                    r, c = np.where(np.isin(m, [10, 11, 12, 13, 14, 30, 31, 32, 33, 34]))
                    if not len(r):
                        return None
                    w = f["Power"][r0:r1, c0:c1][r, c].astype(float); w[w < 0] = np.nan
                    lon, lat = g.xy_to_lonlat(gr["x0"] + (c + c0) * gr["dx"], gr["y0"] + (r + r0) * gr["dy"], p)
                    return pd.DataFrame(dict(t=g.scan_start(k), row=r + r0, col=c + c0, mask=m[r, c], power=w, lon=lon, lat=lat))
            except Exception as e:
                err = e; time.sleep(1 + a)
        bad.append(f"{k[-40:]} {err}")
    out = []
    with ThreadPoolExecutor(32) as ex:
        for i, d in enumerate(ex.map(one, keys), 1):
            if d is not None:
                out.append(d)
            if i % 1000 == 0:
                print(f"{year} {i}/{len(keys)} {time.time() - t:.0f} s, RSS {psutil.Process().memory_info().rss / 1e9:.2f} GB, {len(bad)} failed", flush=True)
    d = pd.concat(out); d = d[d.lon.between(W, E_) & d.lat.between(S, N_)]
    (ROOT / "data").mkdir(exist_ok=True); d.to_parquet(ROOT / f"data/goes_det_{year}.parquet", index=False)
    print(f"{year} done {time.time() - t:.0f} s: {len(d)} fire pixels in {d.t.nunique()} scans, {len(bad)} of {len(keys)} failed", bad[:2], flush=True)


def wf(url, where, geom):
    import requests
    out = []
    while True:
        r = requests.get(url, timeout=120, params=dict(where=where, outFields="*", geometry=f"{W - .1},{S - .1},{E_ + .1},{N_ + .1}", geometryType="esriGeometryEnvelope", inSR=4326,
                         outSR=4326, returnGeometry=geom, maxAllowableOffset=0.0005, orderByFields="OBJECTID", resultOffset=len(out), resultRecordCount=1000, f="geojson")).json()["features"]
        out += r
        if len(r) < 1000:
            return out


def events(years, tag):
    from pyproj import Transformer
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    from scipy.spatial import cKDTree
    from shapely import STRtree, points
    from shapely.geometry import shape
    from shapely.ops import transform
    fwd = Transformer.from_crs(4326, 32611, always_xy=True).transform
    base = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/"
    q = f"FireDiscoveryDateTime>=DATE '{years[0]}-04-01' AND {{0}}IncidentTypeCategory='WF'"
    st = pd.DataFrame([f["properties"] for f in wf(base + "WFIGS_Incident_Locations/FeatureServer/0/query", q.format(""), "false")])
    st["t"] = pd.to_datetime(st.FireDiscoveryDateTime, unit="ms", utc=True)
    st["acres"] = st[["FinalAcres", "IncidentSize", "DiscoveryAcres"]].apply(pd.to_numeric, errors="coerce").max(axis=1)
    st = st.dropna(subset=["InitialLongitude", "InitialLatitude"]).reset_index(drop=True)
    sx, sy = fwd(st.InitialLongitude.to_numpy(float), st.InitialLatitude.to_numpy(float))
    pf = [f for f in wf(base + "WFIGS_Interagency_Perimeters/FeatureServer/0/query", "attr_" + q.format("attr_"), "true") if f["geometry"]]
    pg = [transform(fwd, shape(f["geometry"])).buffer(0) for f in pf]; tree = STRtree(pg)
    pt = pd.to_datetime([f["properties"]["attr_FireDiscoveryDateTime"] for f in pf], unit="ms", utc=True)
    rows = []
    for year in years:
        d = pd.read_parquet(ROOT / f"data/goes_det_{year}.parquet"); d["t"] = pd.to_datetime(d.t, utc=True)
        b = d.assign(day=(d.t.dt.dayofyear)).groupby(["row", "col", "day"], as_index=False).size()
        pr = cKDTree(b[["row", "col", "day"]].to_numpy(float)).query_pairs(1.01, p=np.inf, output_type="ndarray")
        b["ev"] = connected_components(coo_matrix((np.ones(len(pr)), (pr[:, 0], pr[:, 1])), shape=(len(b), len(b))), directed=False)[1]
        d = d.assign(day=d.t.dt.dayofyear).merge(b[["row", "col", "day", "ev"]], on=["row", "col", "day"])
        busy = d.groupby(["row", "col"]).ev.nunique()
        for e, k in d.groupby("ev"):
            t0 = k.t.min(); f = k[k.t == t0]; lon, lat = f.lon.mean(), f.lat.mean(); x, y = fwd(lon, lat)
            r = dict(id=f"{year}_{e}", year=year, t0=t0, lon=round(lon, 5), lat=round(lat, 5), first_px=len(f), first_power=f.power.sum(min_count=1), scans=k.t.nunique(),
                     px=len(k[["row", "col"]].drop_duplicates()), recur=int(busy.loc[list(zip(f.row, f.col))].max()), fire="", acres=np.nan, label="unmatched")
            dt = (t0 - st.t).dt.total_seconds().to_numpy() / 86400; dist = np.hypot(sx - x, sy - y)
            ok = np.where((dist < 5000) & (dt > -1) & (dt < 3))[0]
            if len(ok):
                j = ok[np.argmin(dist[ok])]
                r |= dict(fire=st.IrwinID[j], name=st.IncidentName[j], acres=st.acres[j], label="wildfire", delay_h=round(dt[j] * 24, 1))
            else:
                h = tree.query(points(x, y), predicate="dwithin", distance=3000); a = (t0 - pt[h]).total_seconds() / 86400
                if ((a > -1) & (a < 60)).any():
                    r["label"] = "part of a known fire"
            rows.append(r)
    v = pd.DataFrame(rows).sort_values("t0")
    v = v[(v.label != "wildfire") | ~v.duplicated(["fire", "label"])]
    v.to_csv(ROOT / f"results/goes_events{tag}.csv", index=False)
    print(v.groupby(["year", "label"]).size().unstack()); w = v[v.label == "wildfire"]
    print("sizes", pd.cut(w.acres, [-1, 10, 100, 300, 1000, 5000, 1e7]).value_counts(sort=False, dropna=False).to_dict()); print(w.delay_h.describe().round(1).to_dict())
    u = v[v.label == "unmatched"]; print("unmatched seen in one scan only", round((u.scans == 1).mean(), 2), "at pixels with 3 or more events", round((u.recur >= 3).mean(), 2))


if __name__ == "__main__":
    detect(int(sys.argv[2])) if sys.argv[1] == "detect" else events([int(a) for a in sys.argv[2:] if a.isdigit()], "_check" if "check" in sys.argv else "")
