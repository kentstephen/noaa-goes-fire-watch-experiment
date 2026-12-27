# /// script
# requires-python = ">=3.12"
# dependencies = ["icechunk", "xarray", "zarr>=3", "obstore", "pystac-client", "planetary-computer", "rasterio",
#                 "numpy", "pandas", "pyproj", "shapely", "requests", "psutil"]
# ///
"""Backtest of the map's method in southwest Idaho (42 to 45 N, 117 to 114 W): the day before a fire, does the 3 km cell
where it started score higher than other cells of the area on the same day? Nothing is trained here.

THE RULE, fixed before any result was seen:
  fosberg  highest hourly Fosberg index of the fire's local day, from the HRRR forecast issued 12 UTC the day before
  fuel     share of the cell's 10 m pixels whose kind is burnable (grass, grass-shrub, shrub, timber, other burnable), from
           the AlphaEarth embedding of the year before the fire and the existing formula models/fuel_volume_conus.json
  hls      dryness 0 to 1 = (0.3 - NDMI) / 0.5, latest pass of the 30 days before with half the cell clear
  s1       dryness 0 to 1 = 0.5 + (VV about 48 days earlier - VV latest) / 6 dB, Sentinel-1A, same orbit
  dry      mean of hls and s1; a missing one is left out, both missing = 0.5
  score    step 1 fosberg; step 2 fosberg x fuel; step 3 fosberg x fuel x (0.5 + dry)
Fires: WFIGS, 300 acres and up, 2023 on. --fires of them by a fixed random draw; the rest stay unseen, for checking any
later change to the rule. Against each: 5 cells drawn at random 15 to 100 km away whose center is not within 3 km of
ground that burned from a year before to 30 days after. They are not matched on fuel, so that fuel can show its worth.

    uv run scripts/backtest.py places [--fires 50]      then fuel, hls and s1 side by side, then score
"""
import argparse, json, os, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

R = Path(__file__).resolve().parent.parent / "results"
HEAD = Path.home() / "dev/projects/fire-noaa-aef-moisture-dash/models/fuel_volume_conus.json"
W, S, E_, N_ = -117.0, 42.0, -114.0, 45.0
HALF = 1500  # m, half a cell
TZ = "America/Boise"


def ffwi(t_c, rh, ms):
    t = t_c * 1.8 + 32; h = np.clip(rh, 0, 100)
    m = np.where(h < 10, 0.03229 + 0.281073 * h - 0.000578 * h * t, np.where(h < 50, 2.22749 + 0.160107 * h - 0.014784 * t,
                 21.0606 + 0.005565 * h * h - 0.00035 * h * t - 0.483199 * h))
    r = np.clip(m, 0, 30) / 30
    return (1 - 2 * r + 1.5 * r**2 - 0.5 * r**3) * np.sqrt(1 + (ms * 2.2369363) ** 2) / 0.3002


def places(n):
    import icechunk, requests, xarray as xr
    from pyproj import Transformer
    from shapely import STRtree, points
    from shapely.geometry import Point, shape
    from shapely.ops import nearest_points, transform
    from predry import WFIGS
    feats, o = [], 0
    while True:
        r = requests.get(WFIGS, timeout=120, params=dict(
            where="attr_FireDiscoveryDateTime>=DATE '2022-01-01' AND attr_IncidentTypeCategory='WF'", geometry=f"{W},{S},{E_},{N_}",
            geometryType="esriGeometryEnvelope", inSR=4326, outSR=4326, maxAllowableOffset=0.0005, orderByFields="OBJECTID", resultOffset=o, resultRecordCount=1000,
            outFields="poly_IRWINID,poly_IncidentName,poly_GISAcres,attr_FireDiscoveryDateTime,attr_PredominantFuelGroup,attr_InitialLatitude,attr_InitialLongitude",
            f="geojson")).json()["features"]
        feats += r; o += len(r)
        if len(r) < 1000:
            break
    feats = [f for f in feats if f["geometry"]]
    fwd = Transformer.from_crs(4326, 32611, always_xy=True).transform
    P = pd.DataFrame([f["properties"] for f in feats]); P.columns = [c.split("_", 1)[1] for c in P]
    P["geom"] = [transform(fwd, shape(f["geometry"])).buffer(0) for f in feats]
    P["t"] = pd.to_datetime(P.FireDiscoveryDateTime, unit="ms", utc=True)
    st = icechunk.s3_storage(bucket="dynamical-noaa-hrrr", prefix="noaa-hrrr-forecast-48-hour/v0.1.0.icechunk", region="us-west-2", anonymous=True)
    ds = xr.open_dataset(icechunk.Repository.open(st).readonly_session("main").store, engine="zarr", consolidated=False)
    la, lo = ds.latitude.values, ds.longitude.values
    iy, ix = np.where((la > S) & (la < N_) & (lo > W) & (lo < E_))
    cx, cy = fwd(lo[iy, ix], la[iy, ix]); cx, cy = np.array(cx), np.array(cy); cells = points(cx, cy)
    f = P[(P.GISAcres >= 300) & (P.t >= "2023-01-01")].dropna(subset=["InitialLatitude", "IRWINID"]).sort_values("GISAcres", ascending=False).drop_duplicates("IRWINID")
    f = f[f.InitialLatitude.between(S, N_) & f.InitialLongitude.between(W, E_)].sort_values("IRWINID")
    total = len(f); f = f.sample(frac=1, random_state=11).head(n)
    rng = np.random.default_rng(11); rows = []
    for r in f.itertuples():
        p = Point(*fwd(r.InitialLongitude, r.InitialLatitude)); q = nearest_points(r.geom, p)[0]
        if q.distance(p) > 25000:
            continue
        k = int(np.argmin(np.hypot(cx - q.x, cy - q.y))); d = np.hypot(cx - cx[k], cy - cy[k])
        near = P[(P.t > r.t - pd.Timedelta(days=365)) & (P.t < r.t + pd.Timedelta(days=30))]
        ok = (d > 15000) & (d < 100000); ok[STRtree(cells).query(near.geom.values, predicate="dwithin", distance=3000)[1]] = False
        day = r.t.tz_convert(TZ).normalize()
        for j, c in enumerate([k, *rng.choice(np.where(ok)[0], 5, replace=False)]):
            rows.append(dict(id=f"{r.IRWINID[1:9]}_{j}", fire=r.IRWINID[1:9], name=r.IncidentName, acres=round(r.GISAcres), group=r.PredominantFuelGroup,
                             day=str(day.date()), is_fire=int(j == 0), cell=int(c), lon=round(float(lo[iy[c], ix[c]]), 5), lat=round(float(la[iy[c], ix[c]]), 5)))
    d = pd.DataFrame(rows)
    y, x = slice(iy.min(), iy.max() + 1), slice(ix.min(), ix.max() + 1)

    def wx(day):
        a = pd.Timestamp(day, tz=TZ).tz_convert("UTC").tz_localize(None)
        init = pd.Timestamp(day) - pd.Timedelta(hours=12)
        l0 = int((a - init) / pd.Timedelta(hours=1))
        q = ds.sel(init_time=init).isel(lead_time=slice(l0, l0 + 24), y=y, x=x)
        v = [q[k].values for k in ("temperature_2m", "relative_humidity_2m", "wind_u_10m", "wind_v_10m")]
        return day, ffwi(v[0], v[1], np.hypot(v[2], v[3])).max(0)[iy - iy.min(), ix - ix.min()]
    with ThreadPoolExecutor(6) as ex:
        F = dict(ex.map(wx, d.day.unique()))
    d["fosberg"] = [round(float(F[a][c]), 2) for a, c in zip(d.day, d.cell)]
    d["fosberg_rank_area"] = [round(float((F[a] < F[a][c]).mean()), 4) for a, c in zip(d.day, d.cell)]
    d.to_csv(R / "backtest_places.csv", index=False)
    print(f"{total} fires in the area, {d.fire.nunique()} used, {len(d)} places, weather missing at {d.fosberg.isna().sum()}")


def fuel_open():
    import zarr
    from obstore.store import S3Store
    from zarr.storage import ObjectStore
    global ARR, H
    if "ARR" not in globals():
        h = json.loads(HEAD.read_text()); a = lambda k, *s: np.array(h[k], np.float32).reshape(*s)
        H = dict(mu=a("mean", 64), sd=a("scale", 64), w1=a("w1", h["hidden"], 64), b1=a("b1", -1), w2=a("w2", h["n_out"], h["hidden"]), b2=a("b2", -1), burn=np.array(h["kinds"].index("grass")),
                 lo=h["vol_lo"], span=h["vol_hi"] - h["vol_lo"])
        ARR = zarr.open_array(ObjectStore(S3Store("us-west-2.opendata.source.coop", prefix="tge-labs/aef-mosaic", region="us-west-2", skip_signature=True,
                              client_options={"timeout": "60s"}), read_only=True), path="embeddings", mode="r")


def fuel_kinds(p):
    """The fuel kind of each 10 m pixel in the cell, and the mean vegetation volume in m, or None where the embedding is missing."""
    res = 8.983111749910169e-5
    dy = HALF / 111132; dx = HALF / (111320 * np.cos(np.radians(p.lat)))
    y0, y1 = (int((83.68570533713473 - v) / res) for v in (p.lat + dy, p.lat - dy)); x0, x1 = (int((v + 180) / res) for v in (p.lon - dx, p.lon + dx))
    q = ARR[int(p.day[:4]) - 1 - 2017, :, y0:y1, x0:x1].reshape(64, -1)
    q = q[:, ~(q == -128).all(0)]
    if q.shape[1] < 1000:
        return None, np.nan
    z = q.T.astype(np.float32) / 127.5
    z = (np.sign(z) * z * z - H["mu"]) / H["sd"]
    o = np.maximum(z @ H["w1"].T + H["b1"], 0) @ H["w2"].T + H["b2"]
    return o[:, 5:16].argmax(1), float(np.maximum(np.exp(o[:, 0] * H["span"] + H["lo"]) - 0.02, 0).mean())


def fuel(p):
    fuel_open()
    k, _ = fuel_kinds(p)
    return dict(fuel=np.nan) if k is None else dict(fuel=round(float((k >= H["burn"]).mean()), 4), kind=int(np.bincount(k).argmax()))


def _cat():
    global CAT
    if "CAT" not in globals():
        import pystac_client
        from pystac_client.stac_api_io import StacApiIO
        from urllib3 import Retry
        CAT = pystac_client.Client.open("https://planetarycomputer.microsoft.com/api/stac/v1",
                                        stac_io=StacApiIO(max_retries=Retry(total=6, backoff_factor=1, status_forcelist=[403, 429, 500, 502, 503, 504], allowed_methods=None)))
    return CAT


def _grid(p):
    from pyproj import Transformer
    from rasterio.transform import from_origin
    x, y = Transformer.from_crs(4326, 32611, always_xy=True).transform(p.lon, p.lat)
    return "EPSG:32611", from_origin(x - HALF, y + HALF, 120, 120)


def _search(p, cols, days):
    end = pd.Timestamp(p.day) - pd.Timedelta(days=1)
    return sorted(_cat().search(collections=cols, intersects=dict(type="Point", coordinates=[p.lon, p.lat]),
                                datetime=f"{end - pd.Timedelta(days=days):%Y-%m-%d}/{end:%Y-%m-%d}").items(), key=lambda i: i.datetime, reverse=True)


def hls(p):
    import predry
    from rasterio.enums import Resampling as Rs
    crs, tf = _grid(p)
    for it in _search(p, list(predry.HLS), 30):
        if it.properties.get("eo:cloud_cover", 0) > 90:
            continue
        fm = predry.read(it.assets["Fmask"].href, crs, tf, Rs.nearest)
        ok = np.isfinite(fm) & (fm != 255) & ((np.nan_to_num(fm, nan=255).astype("uint8") & 0b011110) == 0)
        if ok.mean() < 0.5:
            continue
        nir, sw = (predry.read(it.assets[b].href, crs, tf, Rs.nearest) for b in predry.HLS[it.collection_id][1:])
        ok &= (nir > 0) & (sw > 0)
        if ok.mean() >= 0.5:
            return dict(ndmi=round(float(np.median((nir[ok] - sw[ok]) / (nir[ok] + sw[ok]))), 4), hls_day=str(it.datetime.date()))
    return dict(ndmi=np.nan)


def s1(p):
    import predry
    from rasterio.enums import Resampling as Rs
    crs, tf = _grid(p)
    its = [i for i in _search(p, ["sentinel-1-rtc"], 100) if i.id.startswith("S1A")]
    if not its:
        return dict(vv=np.nan)
    a = its[0]; orb = a.properties["sat:relative_orbit"]
    age = lambda i: (a.datetime - i.datetime).days
    old = [i for i in its if i.properties["sat:relative_orbit"] == orb and 30 <= age(i) <= 66]
    if (pd.Timestamp(p.day, tz="UTC") - a.datetime).days > 30 or not old:
        return dict(vv=np.nan)
    b = min(old, key=lambda i: abs(age(i) - 48))
    v = []
    for i in (a, b):
        x = predry.read(i.assets["vv"].href, crs, tf, Rs.average, overview_level=2); x = x[x > 0]
        v.append(10 * np.log10(float(np.median(x))) if x.size > 200 else np.nan)
    return dict(vv=round(v[0], 3), vv_before=round(v[1], 3), s1_day=str(a.datetime.date()), s1_gap=age(b))


def layer(what, workers):
    import psutil
    import predry
    predry.PX, predry.N = 120, 25
    d = pd.read_csv(R / "backtest_places.csv"); out = R / f"backtest_{what}.csv"
    have = pd.read_csv(out) if out.exists() else pd.DataFrame(columns=["id"])
    have = have[have.id.isin(d.id)]
    todo = d[~d.id.isin(have.id)]; t = time.time(); rows, bad = [], 0
    fn = dict(fuel=fuel, hls=hls, s1=s1)[what]
    if what == "fuel" and len(todo):
        fn(todo.iloc[0])  # opens the store once, before the threads
    elif len(todo):
        _cat()

    def go(p):
        try:
            return dict(id=p.id) | fn(p)
        except Exception as e:
            return f"{p.id} {type(e).__name__} {str(e)[:110]}"
    with ThreadPoolExecutor(workers) as ex:
        for i, r in enumerate(ex.map(go, todo.itertuples()), 1):
            if isinstance(r, str):
                bad += 1; print("  failed", r, flush=True)
            else:
                rows.append(r)
            if psutil.Process().memory_info().rss > 4e9:
                sys.exit("over the 4 GB cap")
            if i % 25 == 0 or i == len(todo):
                pd.concat([have, pd.DataFrame(rows)]).to_csv(out, index=False)
                print(f"{what} {i}/{len(todo)} {time.time() - t:.0f} s, RSS {psutil.Process().memory_info().rss / 1e9:.2f} GB, {bad} failed", flush=True)


def score():
    d = pd.read_csv(R / "backtest_places.csv")
    for k in ("fuel", "hls", "s1"):
        d = d.merge(pd.read_csv(R / f"backtest_{k}.csv"), on="id", how="left")
    d["hls"] = ((0.3 - d.ndmi) / 0.5).clip(0, 1); d["s1"] = (0.5 + (d.vv_before - d.vv) / 6).clip(0, 1)
    d["dry"] = d[["hls", "s1"]].mean(axis=1).fillna(0.5)
    d["step1"] = d.fosberg; d["step2"] = d.step1 * d.fuel; d["step3"] = d.step2 * (0.5 + d.dry)
    d.round(4).to_csv(R / "backtest_scored.csv", index=False)
    rng = np.random.default_rng(0)

    def wins(c, sub=None):
        o = {}
        for f, g in d.groupby("fire"):
            a = g[g.is_fire == 1].iloc[0]; b = g[g.is_fire == 0]
            if sub == "kind":
                b = b[b.kind == a.kind]
            b = b[c].dropna()
            if len(b) and np.isfinite(a[c]):
                o[f] = ((a[c] > b).mean() + 0.5 * (a[c] == b).mean(), float((a[c] > b).all()), 1 / (len(b) + 1))
        return pd.DataFrame(o, index=["beats", "top", "chance"]).T

    def ci(x):
        b = rng.choice(x, (4000, len(x))).mean(1)
        return f"{x.mean():.2f} [{np.quantile(b, .025):.2f}, {np.quantile(b, .975):.2f}]"
    print(f"{d.fire.nunique()} fires. Missing: " + ", ".join(f"{k} {d[k].isna().sum()}" for k in ("fuel", "ndmi", "vv")) + f" of {len(d)} places")
    for title, sub in (("against all 5 places", None), ("only places of the same main fuel kind", "kind")):
        print("\n" + title)
        for c in ("step1", "step2", "step3", "fuel", "hls", "s1", "dry"):
            w = wins(c, sub)
            print(f"  {c:6} beats {ci(w.beats.to_numpy())}  highest {w.top.mean():.0%} (chance {w.chance.mean():.0%})  {len(w)} fires")
        a, b, c = (wins(s, sub).beats for s in ("step1", "step2", "step3"))
        print(f"  fuel adds {ci((b - a).dropna().to_numpy())}, HLS + S1 add {ci((c - b).dropna().to_numpy())}")
    f = d[d.is_fire == 1]
    print(f"\nFosberg at the fire against every cell of the area that day: {ci(f.fosberg_rank_area.dropna().to_numpy())}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("what", choices=["places", "fuel", "hls", "s1", "score"])
    ap.add_argument("--fires", type=int, default=50); ap.add_argument("--workers", type=int, default=0)
    a = ap.parse_args()
    if a.what == "places":
        places(a.fires)
    elif a.what == "score":
        score()
    else:
        layer(a.what, a.workers or dict(fuel=8, hls=5, s1=4)[a.what])
