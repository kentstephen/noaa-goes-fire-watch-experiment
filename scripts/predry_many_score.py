# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy", "pandas"]
# ///
"""Scores results/predry_many_<fuel>.csv: where does the fire year sit among all years at the same place?

place   share of earlier years that were wetter than the fire year (ties count half). 0.5 is chance, 1.0 means the fire
        year was always the driest. The interval resamples fires.
driest  share of fires whose year was the driest, next to the share chance would give.
beside  the same score for unburned ground in the same box: regional drying shows here too.
placebo the year before each fire, scored against its own earlier years: it should sit at 0.5. If it does not, years
        differ for reasons that have nothing to do with fire.
A year needs 2 clear passes (HLS) or 2 passes (Sentinel-1A) in the window; a fire needs 3 earlier years.

    uv run scripts/predry_many_score.py
"""
from pathlib import Path

import numpy as np
import pandas as pd

R = Path(__file__).resolve().parent.parent / "results"
rng = np.random.default_rng(0)
d = pd.concat(pd.read_csv(R / f"predry_many_{f}.csv") for f in ("grass", "brush", "timber"))
d = d[d.cover_in > 0.5]


def place(s, year, least):
    old = s[s.index < year]
    if year not in s.index or len(old) < least:
        return np.nan, np.nan, np.nan
    return ((old > s[year]).mean() + 0.5 * (old == s[year]).mean(), float((old > s[year]).all()), 1 / (len(old) + 1))


rows = []
for (fire, fuel, fy), q in d.groupby(["fire", "fuel", "fire_year"]):
    for m in ("ndmi", "ndvi", "vv", "vh"):
        k = q[(q.sensor == "s1") == (m in ("vv", "vh"))]
        rec = dict(fire=fire, fuel=fuel, fire_year=fy, measure=m)
        for z in ("in", "out"):
            g = k.dropna(subset=[f"{m}_{z}"]).groupby("year")[f"{m}_{z}"].agg(["median", "count"])
            s = g[g["count"] >= 2]["median"]
            rec[f"p_{z}"], rec[f"first_{z}"], rec[f"chance_{z}"] = place(s, fy, 3)
            if z == "in":
                rec["placebo"] = place(s, fy - 1, 2)[0]
        rows.append(rec)
t = pd.DataFrame(rows)
t.to_csv(R / "predry_many_score.csv", index=False)


def ci(x):
    x = x.dropna().to_numpy()
    if len(x) < 5:
        return "too few"
    b = rng.choice(x, (4000, len(x))).mean(1)
    return f"{x.mean():.2f} [{np.quantile(b, .025):.2f}, {np.quantile(b, .975):.2f}]"


out = []
for m in ("ndmi", "ndvi", "vv", "vh"):
    for fuel in ("Grass", "Brush", "Timber", "all"):
        q = t[(t.measure == m) & ((t.fuel == fuel) | (fuel == "all"))]
        if q.p_in.notna().sum() < 5:
            continue
        out.append(dict(measure=m, fuel=fuel, fires=int(q.p_in.notna().sum()), place=ci(q.p_in),
                        driest=f"{q.first_in.mean():.0%} (chance {q.chance_in.mean():.0%})", beside=ci(q.p_out), placebo=ci(q.placebo)))
print(pd.DataFrame(out).to_string(index=False))
print("\nleaf water by fire year"); q = t[t.measure == "ndmi"]
print(q.groupby(["fire_year", "fuel"]).p_in.agg(["mean", "count"]).round(2).unstack().to_string())
