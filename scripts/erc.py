# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy", "pandas", "scipy", "matplotlib"]
# ///
"""Does gridMET's daily dryness index (ERC, 4 km, 1979 to now) say where and when fires come, and is "against normal" better?

Fixed before any result was seen:
  erc      the index at the place on the day before the fire (nothing from the fire's own day)
  rank     where that value falls, 0 to 1, among 1991 to 2020 at the same cell within 7 days of the same date
  both     mean of rank and fosberg / 70 held to 0 to 1
Three questions, on the fires already used in backtest.py and goes_layers.py:
  where    the fire's place against 5 other places the same day (backtest_places.csv); 0.5 = chance
  when     rank at the fires themselves; an ordinary day averages 0.5. Whole seasons run dry together, so it is shown by year
  size     fires of 1,000 acres and up against smaller ones (goes_events*.csv); 0.5 = chance

Added after seeing that result, so a second look and not a check: one day of light rain drops the index by 20 and it is
back a day later, so two steadier measures are ranked the same way. erc7 is the mean of the 7 days before; logs is the
moisture of large dead logs (fm1000, which takes weeks to change), turned over so that dry ranks high.

    uv run scripts/erc.py fires | map 2024-07-24
"""
import sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]; R = ROOT / "results"
URL = "https://thredds.northwestknowledge.net/thredds/dodsC/agg_met_{}_1979_CurrentYear_CONUS.nc.dods?"
VAR = dict(erc="daily_mean_energy_release_component-g", fm1000="dead_fuel_moisture_1000hr")
T0 = pd.Timestamp("1979-01-01"); STEP = 1 / 24


def raw(q, v="erc"):
    for k in range(4):
        try:
            b = urllib.request.urlopen(URL.format(v) + q.replace("[", "%5B").replace("]", "%5D"), timeout=50).read()
            return b[b.index(b"Data:\n") + 6:]
        except Exception:
            if k == 3:
                raise
            time.sleep(2 * (k + 1))


def coords():
    b = raw("lat,lon"); n = 585
    lat = np.frombuffer(b, ">f8", n, 8); lon = np.frombuffer(b, ">f8", 1386, 8 + n * 8 + 8)
    return lat, lon


def block(i0, i1, step, r0, r1, c0, c1, v="erc"):
    """Days i0..i1 (every step), rows and columns inclusive."""
    s = (len(range(i0, i1 + 1, step)), r1 - r0 + 1, c1 - c0 + 1)
    a = np.frombuffer(raw(f"{VAR[v]}[{i0}:{step}:{i1}][{r0}:{r1}][{c0}:{c1}]", v), ">f4" if v == "fm1000" else ">u4", int(np.prod(s)), 8).reshape(s).astype("f4")
    return np.where((a > 3000) | (a < 0), np.nan, a / (10 if v == "fm1000" else 1))  # log moisture is stored in tenths of a percent


day = lambda d: (pd.Timestamp(d) - T0).days


def fires():
    p = pd.read_csv(R / "backtest_places.csv")
    ev = pd.concat([pd.read_csv(R / f"goes_scored{t}.csv") for t in ("", "_check")])
    q = pd.concat([p.assign(set="place")[["set", "id", "lon", "lat", "day"]], ev.assign(set="goes")[["set", "id", "lon", "lat", "day"]]], ignore_index=True)
    lat, lon = coords()
    q["r"] = [int(np.abs(lat - v).argmin()) for v in q.lat]; q["c"] = [int(np.abs(lon - v).argmin()) for v in q.lon]
    q["d"] = pd.to_datetime(q.day) - pd.Timedelta(days=1)
    r0, r1, c0, c1 = q.r.min(), q.r.max(), q.c.min(), q.c.max(); lo, hi = q.d.dt.day_of_year.min() - 9, q.d.dt.day_of_year.max() + 9
    years = sorted(set(range(1991, 2021)) | set(q.d.dt.year))
    print(f"{len(q)} places, days {lo} to {hi} of {len(years)} years, {(r1-r0+1)*(c1-c0+1)*(hi-lo+1)*len(years)*4/1e6:.0f} MB", flush=True)

    def one(y):
        a = day(f"{y}-01-01") + lo - 1
        e, f = (block(a - 6, a + hi - lo, 1, r0, r1, c0, c1, v) for v in ("erc", "fm1000"))
        return y, dict(erc=e[6:], erc7=np.mean([e[k:len(e) - 6 + k] for k in range(7)], axis=0), logs=-f[6:])
    with ThreadPoolExecutor(6) as ex:
        cube = dict(ex.map(one, years))
    out = []
    for x in q.itertuples():
        k = x.d.day_of_year - lo; o = {}
        for m, name in (("erc", "rank"), ("erc7", "erc7_rank"), ("logs", "logs_rank")):
            v = cube[x.d.year][m][k, x.r - r0, x.c - c0]
            n = np.concatenate([cube[y][m][k - 7:k + 8, x.r - r0, x.c - c0] for y in range(1991, 2021)])
            o[m] = v; o[name] = np.nan if np.isnan(v) else (n < v).mean() + 0.5 * (n == v).mean()
        out.append(o)
    q = pd.concat([q, pd.DataFrame(out)], axis=1)
    q[["set", "id", "erc", "rank", "erc7", "erc7_rank", "logs", "logs_rank"]].round(4).to_csv(R / "erc_fires.csv", index=False)
    score()


def score():
    from scipy.stats import rankdata
    e = pd.read_csv(R / "erc_fires.csv"); rng = np.random.default_rng(0)
    both = lambda d: (d["rank"] + (d.fosberg / 70).clip(0, 1)) / 2

    def ci(fn, n):
        o = [fn(rng.integers(0, n, n)) for _ in range(3000)]
        return f"{fn(np.arange(n)):.2f} [{np.nanquantile(o, .025):.2f}, {np.nanquantile(o, .975):.2f}]"
    p = pd.read_csv(R / "backtest_places.csv").merge(e[e.set == "place"].drop(columns="set"), on="id"); p["both"] = both(p)
    print(f"\nWHERE: {p.fire.nunique()} fires against 5 places the same day; missing {p.erc.isna().sum()} of {len(p)}")
    for c in ("fosberg", "erc", "rank", "both", "erc7", "erc7_rank", "logs", "logs_rank"):
        w = []
        for _, g in p.groupby("fire"):
            a = g[g.is_fire == 1][c].iloc[0]; b = g[g.is_fire == 0][c].dropna()
            if len(b) and np.isfinite(a):
                w.append((a > b).mean() + 0.5 * (a == b).mean())
        w = np.array(w); print(f"  {c:8} {ci(lambda i: w[i].mean(), len(w))}  n {len(w)}")
    ev = pd.concat([pd.read_csv(R / f"goes_scored{t}.csv") for t in ("", "_check")]).merge(e[e.set == "goes"].drop(columns="set"), on="id"); ev["both"] = both(ev)
    f = p[p.is_fire == 1]
    print("\nWHEN: rank of the day before at the fires (ordinary = 0.5)")
    for t, x in (("backtest fires", f), ("GOES wildfires", ev[ev.label == "wildfire"])):
      for c in ("rank", "erc7_rank", "logs_rank"):
        v = x[c].dropna().to_numpy(); print(f"  {t} {c}: mean {ci(lambda i: v[i].mean(), len(v))}, in the driest tenth {np.mean(v >= .9):.0%}, below the middle {np.mean(v < .5):.0%}, n {len(v)}")
        print("   ", x.groupby(x.day.str[:4])[c].agg(["size", "mean"]).round(2).T.to_dict())
    print("\nSIZE: 1,000 acres and up over smaller")

    def auc(s, y):
        n = y.sum()
        return (rankdata(s)[y].sum() - n * (n + 1) / 2) / (n * (len(y) - n)) if 0 < n < len(y) else np.nan
    ev = ev[(ev.label == "wildfire") & (ev.acres > 0)]
    for t, x in (("2024 + 2026", ev[ev.year.isin([2024, 2026])]), ("2023 + 2025", ev[ev.year.isin([2023, 2025])]), ("all", ev)):
        y = (x.acres >= 1000).to_numpy(); print(f"  {t}: {len(x)} fires, {y.sum()} big")
        for c in ("fosberg", "erc", "rank", "both", "erc7", "erc7_rank", "logs", "logs_rank", "first_power"):
            m = x[c].notna().to_numpy(); s = x[c].to_numpy()[m]; z = y[m]; print(f"    {c:12} {ci(lambda i: auc(s[i], z[i]), len(z))}  n {len(z)}")


def country(d):
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
    lat, lon = coords(); now = -block(day(d), day(d), 1, 0, 584, 0, 1385, "fm1000")[0]; t = pd.Timestamp(d)
    def one(y):
        i = day(f"{y}-{t.month:02d}-{t.day:02d}"); return -block(i - 7, i + 7, 7, 0, 584, 0, 1385, "fm1000")
    with ThreadPoolExecutor(5) as ex:
        n = np.concatenate(list(ex.map(one, range(1991, 2021))))
    rank = np.where(np.isnan(now), np.nan, ((n < now).mean(0) + 0.5 * (n == now).mean(0)))
    ok = np.isfinite(rank); print(f"{d}: driest tenth {np.mean(rank[ok] >= .9):.0%} of the lower 48, below the middle {np.mean(rank[ok] < .5):.0%}")
    np.savez_compressed(ROOT / f"data/logs_{d}.npz", now=now, rank=rank, lat=lat, lon=lon)
    fig, ax = plt.subplots(1, 2, figsize=(17, 5.6), facecolor="#111114")
    for a, z, title, v in ((ax[0], now, "How dry: water in large dead logs, %", (-25, -5)), (ax[1], rank * 100, "Drier than normal for the date? (percentile, 1991 to 2020)", (0, 100))):
        im = a.imshow(z, extent=(lon[0], lon[-1], lat[-1], lat[0]), cmap="cividis", vmin=v[0], vmax=v[1], aspect=1.28); a.axis("off"); a.set_title(title, color="white", fontsize=14)
        cb = fig.colorbar(im, ax=a, orientation="horizontal", fraction=0.04, pad=0.02); cb.ax.tick_params(colors="white"); cb.outline.set_visible(False); cb.ax.xaxis.set_major_formatter(lambda x, _: f"{abs(x):.0f}")
    fig.suptitle(f"{t:%B} {t.day}, {t.year}", color="white", fontsize=16); fig.savefig(ROOT / f"data/logs_{d}.png", dpi=90, bbox_inches="tight", facecolor=fig.get_facecolor())


if __name__ == "__main__":
    dict(fires=fires, score=score).get(sys.argv[1], lambda: country(sys.argv[2]))()
