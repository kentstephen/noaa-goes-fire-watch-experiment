# /// script
# requires-python = ">=3.12"
# dependencies = ["icechunk", "xarray", "zarr>=3", "obstore", "pystac-client", "planetary-computer", "rasterio",
#                 "numpy", "pandas", "pyproj", "shapely", "requests", "psutil", "scipy"]
# ///
"""When GOES first sees a fire, do the layers tell the ones that get big? Events: results/goes_events.csv. Nothing trained.

THE RULE, fixed before any result was seen. All of it is for the 3 km around the first detection:
  fosberg  highest hourly Fosberg index of the 24 hours after the detection, from the HRRR forecast issued 3 to 9 hours before
  carry    how readily the fuel type carries fire, averaged over the 10 m pixels (embedding of the year before):
           grass 1.0, grass-shrub 1.0, shrub 0.8, timber-understory 0.6, timber-litter 0.4, other burnable 0.6, else 0
  dry      HLS only, (0.3 - NDMI) / 0.5 held to 0 to 1, latest clear pass before that day
  slow     share of the burnable ground that is shrub or timber, plus half the grass-shrub: fuel that weather alone does
           not describe, so HLS counts there and grass is left to Fosberg
  score    step 1 fosberg; step 2 fosberg x carry; step 3 fosberg x carry x (1 + slow x (dry - 0.5))
Sentinel-1 is read and reported beside the score, not in it: it added nothing in backtest.py.
Outcome: final acres. Shown as rank correlation (0 none, 1 perfect) and as how often a fire of 1,000 acres and up scores
above a smaller one (0.5 = chance).

THE SECOND RULE, fixed after seeing 2024 and 2026 and before reading any fire of 2023 or 2025, which it is checked on once:
  heat     log10 of GOES fire power in MW on the first scan / 3.5, held to 0 to 1; 0.6 where GOES gives no power
  weather  fosberg / 70, held to 0 to 1
  volume   mean vegetation volume on a log scale from 0.02 to 50 m, 0 to 1
  second   mean of the three. The claim: a fire of 1,000 acres and up scores above a smaller one more often than chance,
           with an interval that clears 0.5
  pair     150 MW and up with Fosberg 40 and up: 13 of 19 such fires got big in 2024 and 2026, against 32 of 79 overall
Add "check" after any step for the 2023 and 2025 fires.

    uv run scripts/goes_layers.py wx | fuel | hls | s1 (side by side), then score
"""
import sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

import backtest as b

R = b.R
TAG = "_check" if "check" in sys.argv else ""
KINDS = ["urban", "snow", "farmland", "water", "bare", "grass", "grass_shrub", "shrub", "timber_understory", "timber_litter", "other"]
CARRY = dict(grass=1.0, grass_shrub=1.0, shrub=0.8, timber_understory=0.6, timber_litter=0.4, other=0.6)


def load():
    d = pd.read_csv(R / f"goes_events{TAG}.csv"); d = d[d.label != "part of a known fire"].copy()
    d["t0"] = pd.to_datetime(d.t0, utc=True); d["day"] = d.t0.dt.tz_convert(b.TZ).dt.strftime("%Y-%m-%d")
    return d


def fuel(p):
    b.fuel_open()
    k, vol = b.fuel_kinds(p)
    return {} if k is None else {f"k_{n}": round(float((k == i).mean()), 4) for i, n in enumerate(KINDS)} | dict(vol=round(vol, 3))


def wx(d):
    import icechunk, xarray as xr
    from pyproj import Transformer
    st = icechunk.s3_storage(bucket="dynamical-noaa-hrrr", prefix="noaa-hrrr-forecast-48-hour/v0.1.0.icechunk", region="us-west-2", anonymous=True)
    ds = xr.open_dataset(icechunk.Repository.open(st).readonly_session("main").store, engine="zarr", consolidated=False)
    la, lo = ds.latitude.values, ds.longitude.values

    def one(p):
        y, x = np.unravel_index(np.argmin((la - p.lat) ** 2 + ((lo - p.lon) * np.cos(np.radians(p.lat))) ** 2), la.shape)
        t = p.t0.tz_localize(None); i = (t - pd.Timedelta(hours=3)).floor("6h"); l0 = int((t - i) / pd.Timedelta(hours=1))
        q = ds.sel(init_time=i).isel(y=y, x=x, lead_time=slice(l0, l0 + 25))
        v = [q[k].values for k in ("temperature_2m", "relative_humidity_2m", "wind_u_10m", "wind_v_10m")]
        return dict(id=p.id, fosberg=round(float(np.max(b.ffwi(v[0], v[1], np.hypot(v[2], v[3])))), 2))
    with ThreadPoolExecutor(24) as ex:
        return pd.DataFrame(ex.map(one, d.itertuples()))


def layer(what):
    import predry
    predry.PX, predry.N = 120, 25
    d, t = load(), time.time()
    if what == "wx":
        o, bad = wx(d), 0
    else:
        fn, n = dict(fuel=(fuel, 14), hls=(b.hls, 5), s1=(b.s1, 4))[what]
        fuel(d.iloc[0]) if what == "fuel" else b._cat()

        def go(p):
            try:
                return dict(id=p.id) | fn(p)
            except Exception as e:
                print("  failed", p.id, type(e).__name__, str(e)[:100], flush=True)
        with ThreadPoolExecutor(n) as ex:
            r = list(ex.map(go, d.itertuples()))
        bad = sum(x is None for x in r); o = pd.DataFrame([x for x in r if x])
    o.to_csv(R / f"goes_{what}{TAG}.csv", index=False)
    print(f"{what}: {len(o)} places, {bad} failed, {time.time() - t:.0f} s")


def score():
    from scipy.stats import rankdata, spearmanr
    d = load()
    for k in ("wx", "fuel", "hls", "s1"):
        d = d.merge(pd.read_csv(R / f"goes_{k}{TAG}.csv"), on="id", how="left")
    d["carry"] = sum(d[f"k_{k}"] * w for k, w in CARRY.items())
    burn = d[[f"k_{k}" for k in CARRY]].sum(axis=1)
    d["burnable"] = burn
    d["slow"] = (d.k_shrub + d.k_timber_understory + d.k_timber_litter + 0.5 * d.k_grass_shrub) / burn.clip(lower=0.01)
    d["dry"] = ((0.3 - d.ndmi) / 0.5).clip(0, 1)
    d["s1_drying"] = d.vv_before - d.vv
    d["step1"] = d.fosberg; d["step2"] = d.fosberg * d.carry; d["step3"] = d.step2 * (1 + d.slow * (d.dry.fillna(0.5) - 0.5))
    heat = (np.log10(d.first_power.clip(lower=1)) / 3.5).clip(0, 1).fillna(0.6)
    d["second"] = (heat + (d.fosberg / 70).clip(0, 1) + (np.log(d.vol.clip(0.02, 50) / 0.02) / np.log(2500))) / 3
    d["timber"] = d.k_timber_understory + d.k_timber_litter
    ks = [f"k_{k}" for k in CARRY]
    d["main"] = d[ks].idxmax(axis=1).str[2:].where(burn >= 0.5, "not burnable")
    d.to_csv(R / f"goes_scored{TAG}.csv", index=False, float_format="%.4f")
    rng = np.random.default_rng(0); w = d[(d.label == "wildfire") & (d.acres > 0)]

    def auc(s, y):
        r = rankdata(s); n = y.sum()
        return (r[y].sum() - n * (n + 1) / 2) / (n * (len(y) - n)) if 0 < n < len(y) else np.nan

    def ci(fn, n, m=2000):
        o = [fn(rng.integers(0, n, n)) for _ in range(m)]
        return f"{fn(np.arange(n)):.2f} [{np.nanquantile(o, .025):.2f}, {np.nanquantile(o, .975):.2f}]"

    def table(w, title):
        print(f"\n{title}: {len(w)} fires, {int((w.acres >= 1000).sum())} of 1,000 acres and up")
        for c in ("second", "step1", "step2", "step3", "carry", "burnable", "vol", "timber", "k_grass", "dry", "s1_drying", "first_power"):
            q = w.dropna(subset=[c]); s, a = q[c].to_numpy(), q.acres.to_numpy()
            print(f"  {c:12} with size {ci(lambda i: spearmanr(s[i], a[i]).statistic, len(q)):22} big over small {ci(lambda i: auc(s[i], a[i] >= 1000), len(q))}  n {len(q)}")
    table(w, "All recorded wildfires")
    s, a = w[["step1", "step2", "step3"]].to_numpy(), np.log(w.acres.to_numpy())
    for i, n in ((1, "fuel type adds"), (2, "HLS adds")):
        print(f"  {n} {ci(lambda k: spearmanr(s[k, i], a[k]).statistic - spearmanr(s[k, i - 1], a[k]).statistic, len(w))}")
    pair = (w.first_power >= 150) & (w.fosberg >= 40); big = w.acres >= 1000
    print(f"  pair: {int(big[pair].sum())} of {int(pair.sum())} got big, against {int(big[~pair].sum())} of {int((~pair).sum())} of the rest")
    print("\nby main fuel"); print(w.groupby("main").acres.agg(fires="size", median="median", past_1000=lambda x: (x >= 1000).mean()).round(2).to_string())
    for m in ("grass", "grass_shrub"):
        table(w[w.main == m], m)
    table(w[w.main.isin(["shrub", "timber_understory", "timber_litter"])], "shrub and timber")
    print("\nrecorded wildfire against other hot spots, medians"); print(d.groupby("label")[["fosberg", "burnable", "carry", "dry", "first_power"]].median().round(2).to_string())
    y = (d.label == "wildfire").to_numpy()
    for c in ("burnable", "carry", "step2", "first_power"):
        s = d[c].fillna(0).to_numpy(); print(f"  {c:12} wildfire over other {ci(lambda i: auc(s[i], y[i]), len(d))}")


if __name__ == "__main__":
    score() if sys.argv[1] == "score" else layer(sys.argv[1])
