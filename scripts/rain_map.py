# /// script
# requires-python = ">=3.12"
# dependencies = ["icechunk", "xarray", "zarr>=3", "numpy", "pandas", "scipy", "matplotlib", "rasterio"]
# ///
"""One hour of fire weather over the lower 48: Fosberg as it is, the two one-layer versions from rain.py, and drought on burnable land only, in the map's colors.

    uv run scripts/rain_map.py 2024-07-24T21     (UTC)
"""
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import icechunk, matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import xarray as xr
from matplotlib.colors import LinearSegmentedColormap
from scipy.ndimage import map_coordinates

from nlcd import share
from rain import block, keetch, num

K = 3
RAMP = ["#8f4c1e", "#a6581d", "#c0671d", "#d97a20", "#ec8d2e", "#f89f42", "#ffb05c", "#ffc282"]


def fosberg(c, h, ms):
    f, h, v = c * 1.8 + 32, np.clip(h, 0, 100), ms * 2.2369363
    m = np.where(h < 10, 0.03229 + 0.281073 * h - 0.000578 * h * f, np.where(h < 50, 2.22749 + 0.160107 * h - 0.014784 * f, 21.0606 + 0.005565 * h * h - 0.00035 * h * f - 0.483199 * h))
    q = np.clip(m, 0, 30) / 30
    return (1 - 2 * q + 1.5 * q * q - 0.5 * q ** 3) * np.sqrt(1 + v * v) / 0.3002


def weather(t):
    st = icechunk.s3_storage(bucket="dynamical-noaa-hrrr", prefix="noaa-hrrr-forecast-48-hour/v0.1.0.icechunk", region="us-west-2", anonymous=True)
    ds = xr.open_dataset(icechunk.Repository.open(st).readonly_session("main").store, engine="zarr", consolidated=False)
    i = (t - pd.Timedelta(hours=1)).floor("6h"); q = ds.sel(init_time=i, lead_time=t - i)
    with ThreadPoolExecutor(4) as ex:
        T, h, u, v = ex.map(lambda k: q[k].values, ("temperature_2m", "relative_humidity_2m", "wind_u_10m", "wind_v_10m"))
    print(f"HRRR run {i}, temperature {np.nanmin(T):.0f} to {np.nanmax(T):.0f}, humidity {np.nanmin(h):.0f} to {np.nanmax(h):.0f}", flush=True)
    return fosberg(T, h, np.hypot(u, v))


def onto(F, lon, lat):
    """HRRR's Lambert grid, read at gridMET's points."""
    R, D = 6371229, np.pi / 180; n = np.sin(38.5 * D); C = np.cos(38.5 * D) * np.tan(np.pi / 4 + 38.5 * D / 2) ** n / n
    def xy(lo, la):
        r = R * C / np.tan(np.pi / 4 + la * D / 2) ** n; return r * np.sin(n * (lo + 97.5) * D), -r * np.cos(n * (lo + 97.5) * D)
    x0, y0 = xy(-122.719528, 21.138123); x, y = xy(*np.meshgrid(lon, lat)); r = (y - y0) / 3000
    return map_coordinates(np.nan_to_num(F), [F.shape[0] - 1 - r, (x - x0) / 3000], order=1)


def main(when):
    t = pd.Timestamp(when); b = num(t.normalize()) - 1; a = num(f"{t.year - 1}-01-01"); parts = [(i, min(b, i + 60)) for i in range(a, b + 1, 61)]
    lat, lon = 49.4 - np.arange(0, 585, K) / 24, -124.76666667 + np.arange(0, 1386, K) / 24
    with ThreadPoolExecutor(8) as ex:
        w = ex.submit(weather, t); land_ = ex.submit(share, t.year - 1, lon, lat); jobs = {v: [ex.submit(block, v, i, j, 0, 584, 0, 1385, K) for i, j in parts] for v in ("pr", "tmmx")}
        pr, tx = (np.concatenate([f.result() for f in jobs[v]]) for v in jobs); F = onto(w.result(), lon, lat)
    land = np.isfinite(pr[-1]); year = np.nansum(pr[:365], axis=0); q = keetch(pr, tx, year)[-1]
    wet = pr >= 2.5; since = np.where(wet.any(0), wet[::-1].argmax(0), 99)
    looks = {"Fosberg, as it is now": F, "Damp after rain (days since rain)": F * np.clip(since / 5, 0.25, 1), "Drought (Goodrick's modified Fosberg)": F * (0.72 + 2e-6 * q ** 2)}
    S = np.nan_to_num(land_.result(), nan=0); looks["Drought, times the share of land that can burn (NLCD)"] = looks["Drought (Goodrick's modified Fosberg)"] * S
    for k, z in looks.items():
        print(f"{k}: over 40 on {np.mean(z[land] >= 40):.1%} of the land, over 60 on {np.mean(z[land] >= 60):.1%}")
    print(f"rained within 5 days on {np.mean(since[land] < 5):.0%} of the land; KBDI middle {np.median(q[land]):.0f}")
    cm = LinearSegmentedColormap.from_list("heat", RAMP)
    fig, ax = plt.subplots(2, 2, figsize=(22, 13), facecolor="#0e0e0e")
    for x, (k, z) in zip(ax.flat, looks.items()):
        rgb = cm(np.clip(z / 80, 0, 1)); al = np.where(z < 20, 0.42 * z / 20, np.minimum(1, 0.42 + 0.58 * (z - 20) / 25)); rgb[..., 3] = np.where(land, 0.88 * al, 0)
        x.imshow(np.where(land[..., None], 0.055, 0.17) * np.ones(3), extent=(lon[0], lon[-1], lat[-1], lat[0]), aspect=1.28)
        x.imshow(rgb, extent=(lon[0], lon[-1], lat[-1], lat[0]), aspect=1.28); x.axis("off"); x.set_title(k, color="#e6e9ec", fontsize=16, loc="left")
    et = t.tz_localize("UTC").tz_convert("America/New_York"); fig.suptitle(f"{et:%B} {et.day}, {et.year}, {et.hour % 12 or 12} {et:%p %Z}", color="#9ba5af", fontsize=14, y=0.995)
    out = Path(__file__).resolve().parents[1] / f"data/rain_{t:%Y-%m-%dT%H}.png"; fig.tight_layout(); fig.savefig(out, dpi=80, facecolor=fig.get_facecolor()); print(out)


main(sys.argv[1])
