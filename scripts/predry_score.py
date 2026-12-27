# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy", "pandas"]
# ///
"""Was the ground drier than its own normal before the fire? Reads results/predry_<fire>_120m.csv.

Per fire, measure and time window: the median of the fire year against the same window in each earlier year.
  rank   1 = lowest (driest) of all years; with n years, chance alone gives rank 1 one time in n
  gap    fire year minus the median of the earlier years
  extra  gap inside the burn minus gap on unburned ground beside it (negative = the burn dried more)
Radar is compared on one track and one satellite, Sentinel-1A: over the same ground in 2025, Sentinel-1C reads about
0.2 to 1.2 dB lower, which would pass for drying. In all measures, years with fewer than 2 passes in a window are left out.

    uv run scripts/predry_score.py
"""
from pathlib import Path

import pandas as pd

R = Path(__file__).resolve().parent.parent / "results"
WINDOWS = {"last 30 d": (0, 30), "30-60 d": (30, 60), "60-120 d": (60, 121)}
rows = []
for p in sorted(R.glob("predry_*_120m.csv")):
    d = pd.read_csv(p)
    d = d[(d.sensor != "s1") | d.scene.str.startswith("S1A")]
    for m in ("ndmi", "ndvi", "vv", "vh"):
        for w, (a, b) in WINDOWS.items():
            q = d[(d.sensor == "s1") == (m in ("vv", "vh"))]
            q = q[(q.days_before > a) & (q.days_before <= b) & (q.cover_in > 0.5)]
            g = q.groupby("year")[[f"{m}_in", f"{m}_out"]].agg(["median", "count"])
            g = g[g[(f"{m}_in", "count")] >= 2]
            fire = d.year.max()
            if fire not in g.index or len(g) < 3:
                continue
            i, o = g[(f"{m}_in", "median")], g[(f"{m}_out", "median")]
            gap = lambda s: s[fire] - s.drop(fire).median()
            rows.append(dict(fuel=d.fuel[0], fire=d.fire[0], measure=m, window=w, now=i[fire], normal=i.drop(fire).median(),
                             gap=gap(i), rank=i.rank()[fire], years=len(i), rank_out=o.rank()[fire],
                             extra=gap(i) - gap(o), passes=int(g.loc[fire, (f"{m}_in", "count")])))
t = pd.DataFrame(rows).round(3)
t.to_csv(R / "predry_score.csv", index=False)
for m, k in t.groupby("measure", sort=False):
    print(f"\n{m}")
    print(k.drop(columns="measure").sort_values(["window", "fuel"]).to_string(index=False))
