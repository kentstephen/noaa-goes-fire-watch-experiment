# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy", "pandas", "scipy"]
# ///
"""Does rain make the Fosberg index better as ONE number? Fosberg knows the hour's heat, humidity and wind, not whether it rained.

Fixed before any result was seen. Rain and heat are gridMET's (4 km, daily), up to the day before the fire:
  since     Fosberg x (days since 2.5 mm of rain) / 5, held to 0.25 to 1: grass and brush are damp after rain and dry in days
  drought   the published "modified Fosberg" (Goodrick 2002): Fosberg x (0.72 + 0.000002 K^2), K = Keetch-Byram drought index
Scored like erc.py: where = the fire's place against 5 others the same day; size = 1,000 acres and up over smaller. 0.5 = chance.
The number that matters is the gain over Fosberg alone, with its 95% range.

    uv run scripts/rain.py
"""
import time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import rankdata

R = Path(__file__).resolve().parents[1] / "results"
URL = "https://thredds.northwestknowledge.net/thredds/dodsC/agg_met_{}_1979_CurrentYear_CONUS.nc.dods?{}.{}"
VAR = dict(pr=("precipitation_amount", 0.0), tmmx=("daily_maximum_temperature", 220.0))
T0 = pd.Timestamp("1979-01-01"); START = "2015-01-01"
num = lambda d: (pd.Timestamp(d) - T0).days


def block(v, i0, i1, r0, r1, c0, c1, k=1):
    """Days i0..i1, rows and columns inclusive, every k-th row and column."""
    n, add = VAR[v]; s = (i1 - i0 + 1, len(range(r0, r1 + 1, k)), len(range(c0, c1 + 1, k)))
    q = URL.format(v, n, n) + f"[{i0}:1:{i1}][{r0}:{k}:{r1}][{c0}:{k}:{c1}]".replace("[", "%5B").replace("]", "%5D")
    for tries in range(4):
        try:
            b = urllib.request.urlopen(q, timeout=60).read(); break
        except Exception:
            if tries == 3:
                raise
            time.sleep(2 * (tries + 1))
    at = b.index(b"Data:\n") + 14; N = int(np.prod(s))
    a = np.frombuffer(b, ">u4" if len(b) - at >= 4 * N else ">u2", N, at).reshape(s)  # small whole numbers may be sent in four bytes
    return np.where(a >= 32767, np.nan, a * 0.1 + add).astype("f4")


def keetch(rain_mm, tmax_k, year_mm):
    """Keetch-Byram drought index by day, 0 (soaked) to 800, from soaked at the start. Inches and Fahrenheit, as published."""
    q = np.zeros(rain_mm.shape[1:], "f4"); wet = np.zeros_like(q); out = np.empty(rain_mm.shape, "f4")
    a = 1 + 10.88 * np.exp(-0.0441 * year_mm / 25.4)
    for i, (p, t) in enumerate(zip(np.nan_to_num(rain_mm) / 25.4, (tmax_k - 273.15) * 1.8 + 32)):
        before = wet; wet = np.where(p > 0, wet + p, 0)  # the first 0.2 inch of a wet spell stays on the leaves
        q = np.maximum(0, q - 100 * (np.maximum(0, wet - 0.2) - np.maximum(0, before - 0.2)) * (p > 0))
        q = np.clip(q + (800 - q) * np.maximum(0, 0.968 * np.exp(0.0486 * np.nan_to_num(t, nan=0)) - 8.30) / a * 1e-3, 0, 800)
        out[i] = q
    return out


def auc(s, y):
    n = y.sum()
    return (rankdata(s)[y].sum() - n * (n + 1) / 2) / (n * (len(y) - n)) if 0 < n < len(y) else np.nan


def main():
    p = pd.read_csv(R / "backtest_places.csv").assign(set="place")
    g = pd.concat([pd.read_csv(R / f"goes_scored{t}.csv") for t in ("", "_check")]).assign(set="goes")
    q = pd.concat([p, g], ignore_index=True)
    q["r"] = ((49.4 - q.lat) * 24).round().astype(int); q["c"] = ((q.lon + 124.76666667) * 24).round().astype(int)
    q["d"] = [num(d) - 1 for d in q.day]
    r0, r1, c0, c1, a, b = q.r.min(), q.r.max(), q.c.min(), q.c.max(), num(START), q.d.max()
    parts = [(i, min(b, i + 304)) for i in range(a, b + 1, 305)]
    print(f"{len(q)} places, {r1-r0+1} x {c1-c0+1} cells, {b-a+1} days", flush=True)
    with ThreadPoolExecutor(8) as ex:
        jobs = {v: [ex.submit(block, v, i, j, r0, r1, c0, c1) for i, j in parts] for v in VAR}
        pr, tx = (np.concatenate([f.result() for f in jobs[v]]) for v in VAR)
    year = np.nansum(pr[:num("2023-01-01") - a], axis=0) / 8
    K = keetch(pr, tx, year)
    for x in q.itertuples():
        t, r, c = x.d - a, x.r - r0, x.c - c0; w = np.where(pr[:t + 1, r, c] >= 2.5)[0]
        q.loc[x.Index, ["days_since", "kbdi"]] = (t - w[-1], K[t, r, c]) if np.isfinite(pr[t, r, c]) else (np.nan, np.nan)
    q["since"] = q.fosberg * (q.days_since / 5).clip(0.25, 1); q["drought"] = q.fosberg * (0.72 + 2e-6 * q.kbdi ** 2)
    q[["set", "id", "days_since", "kbdi", "since", "drought"]].round(3).to_csv(R / "rain_fires.csv", index=False)
    f = q[(q.set == "place") & (q.is_fire == 1)]; o = q[(q.set == "place") & (q.is_fire == 0)]
    print(f"missing {q.kbdi.isna().sum()}; days since rain, middle value: fires {f.days_since.median():.0f}, other places {o.days_since.median():.0f}; within 5 days: {np.mean(f.days_since < 5):.0%} and {np.mean(o.days_since < 5):.0%}; KBDI {f.kbdi.median():.0f} and {o.kbdi.median():.0f}")
    q = q.dropna(subset=["kbdi", "fosberg"]); rng = np.random.default_rng(0); W = {}
    P = [x for _, x in q[q.set == "place"].groupby("fire") if x.is_fire.sum() == 1 and len(x) > 1]
    E = q[(q.set == "goes") & (q.label == "wildfire") & (q.acres > 0)]; y = (E.acres >= 1000).to_numpy()
    I = rng.integers(0, len(P), (3000, len(P))); J = rng.integers(0, len(E), (3000, len(E)))
    for c in ("fosberg", "days_since", "kbdi", "since", "drought"):
        w = W[c] = np.array([((h := x[x.is_fire == 1][c].iloc[0]) > (z := x[x.is_fire == 0][c])).mean() + 0.5 * (h == z).mean() for x in P]); s, s0 = E[c].to_numpy(), E.fosberg.to_numpy()
        dw = np.quantile((w - W["fosberg"])[I].mean(1), [.025, .975]); ds = np.nanquantile([auc(s[j], y[j]) - auc(s0[j], y[j]) for j in J], [.025, .975])
        print(f"{c:11} WHERE {w.mean():.3f} gain [{dw[0]:+.3f}, {dw[1]:+.3f}] n {len(P)} | SIZE {auc(s, y):.3f} gain [{ds[0]:+.3f}, {ds[1]:+.3f}] n {len(E)}, {y.sum()} big")


if __name__ == "__main__":
    main()
