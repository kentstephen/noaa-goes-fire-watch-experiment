# /// script
# requires-python = ">=3.12"
# dependencies = ["virtualizarr[hdf]>=2.9", "icechunk>=2.6", "obstore", "obspec-utils", "xarray", "zarr>=3.5", "h5netcdf", "numpy", "pandas", "pyarrow", "psutil"]
# ///
"""GOES-18 fire scans as one virtual Zarr cube: byte references into NOAA's own files, no pixels copied.

VirtualiZarr reads each file's header and Icechunk stores where its Mask and Power chunks sit in s3://noaa-goes18. Only the
header blocks of a file are read to index it, and later only the chunks that cover the place asked for.

    uv run scripts/goes_cube.py build <first day> <last day> <store> [--every 30]
    uv run scripts/goes_cube.py fires <store> <year>   the cube's fire pixels in the area, to data/goes_det_<year>.parquet
    uv run scripts/goes_cube.py check <store>      the cube's Idaho fire pixels against data/goes_det_2024.parquet
"""
import argparse, time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
B = "s3://noaa-goes18"
KEEP = ("Mask", "Power")


def index(keys):
    """Virtual datasets of a batch of files. Reads 16 KB header blocks, never whole files."""
    import warnings; warnings.filterwarnings("ignore")
    from functools import partial
    import h5py, psutil, xarray as xr
    from obspec_utils.readers import BlockStoreReader
    from obspec_utils.registry import ObjectStoreRegistry
    from obstore.store import S3Store
    from virtualizarr import open_virtual_dataset
    from virtualizarr.parsers import HDFParser
    s3 = S3Store("noaa-goes18", region="us-east-1", skip_signature=True, client_options={"timeout": "60s"})
    reg = ObjectStoreRegistry({B: s3}); reader = partial(BlockStoreReader, block_size=16384)
    with h5py.File(reader(s3, keys[0])) as f:
        drop = [v for v in f if v not in KEEP]

    def one(k):
        v = open_virtual_dataset(f"{B}/{k}", registry=reg, parser=HDFParser(drop_variables=drop, reader_factory=reader), loadable_variables=[])
        t = pd.to_datetime(k.split("_s")[1][:13], format="%Y%j%H%M%S")
        return v[list(KEEP)].drop_attrs(deep=False).expand_dims(time=[t.to_datetime64().astype("datetime64[s]")])
    with ThreadPoolExecutor(12) as ex:
        out = list(ex.map(one, keys))
    return xr.concat(out, "time", coords="minimal", compat="override", combine_attrs="override")


def repo(path, create=False):
    import icechunk as ic
    cfg = ic.RepositoryConfig.default()
    cfg.set_virtual_chunk_container(ic.VirtualChunkContainer(B + "/", ic.s3_store(region="us-east-1", anonymous=True)))
    auth = ic.containers_credentials({B + "/": ic.s3_anonymous_credentials()})
    return (ic.Repository.create if create else ic.Repository.open)(ic.local_filesystem_storage(str(path)), config=cfg, authorize_virtual_chunk_access=auth)


def build(a, b, path, every):
    import psutil, xarray as xr
    import goes_grid as g
    t = time.time()
    with ThreadPoolExecutor(16) as ex:
        keys = [k for ks in ex.map(lambda d: g.pick(g.list_day(d.year, d.day_of_year), every), pd.date_range(a, b)) for k in ks]
    print(f"{len(keys)} scans listed, {time.time() - t:.0f} s", flush=True)
    n = 48; parts = []; n0 = psutil.net_io_counters().bytes_recv
    with ProcessPoolExecutor(6) as ex:
        for v in ex.map(index, [keys[i:i + n] for i in range(0, len(keys), n)]):
            parts.append(v)
    print(f"indexed, {time.time() - t:.0f} s, {(psutil.net_io_counters().bytes_recv - n0) / 1e6:.1f} MB read", flush=True)
    s = repo(path, True).writable_session("main")
    xr.concat(parts, "time", coords="minimal", compat="override", combine_attrs="override").vz.to_icechunk(s.store)
    s.commit(f"{a} to {b}, every {every} minutes")
    mb = sum(f.stat().st_size for f in Path(path).rglob("*") if f.is_file()) / 1e6
    print(f"built in {time.time() - t:.0f} s, {mb:.2f} MB on disk for {len(keys) * .256:.0f} MB of files, RSS {psutil.Process().memory_info().rss / 1e9:.2f} GB")


def fires(path, rows, cols):
    """Fire pixels of a window of the cube, low probability left out: time, row, col, mask, power."""
    import zarr
    zarr.config.set({"async.concurrency": 32})
    z = zarr.open_group(repo(path).readonly_session("main").store, mode="r")
    import xarray as xr
    tt = xr.open_zarr(repo(path).readonly_session("main").store, consolidated=False, mask_and_scale=False).time.values
    m = z["Mask"][:, slice(*rows), slice(*cols)]
    i, r, c = np.where(np.isin(m, [10, 11, 12, 13, 14, 30, 31, 32, 33, 34]))
    # Power only for the scans that hold a fire
    u, inv = np.unique(i, return_inverse=True)
    with ThreadPoolExecutor(8) as ex:
        w = list(ex.map(lambda k: z["Power"][int(k), slice(*rows), slice(*cols)], u))
    p = np.array([w[a][b, d] for a, b, d in zip(inv, r, c)], float); p[p < 0] = np.nan
    return pd.DataFrame(dict(t=tt[i], row=r + rows[0], col=c + cols[0], mask=m[i, r, c], power=p))


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("what"); ap.add_argument("args", nargs="+"); ap.add_argument("--every", type=int, default=30)
    a = ap.parse_args()
    if a.what == "build":
        build(a.args[0], a.args[1], a.args[2], a.every)
    elif a.what == "fires":
        import h5py, io, obstore
        import goes_grid as g
        year = int(a.args[1]); t = time.time()
        with h5py.File(io.BytesIO(bytes(obstore.get(g.s3, g.list_day(year, 200)[0]).bytes()))) as f:
            q, gr = g.proj_of(f), g.grid_of(f)  # one file whole, for the projection and the grid
        r0, r1, c0, c1 = g.window(q, gr); d = fires(a.args[0], (r0, r1), (c0, c1))
        d["lon"], d["lat"] = g.xy_to_lonlat(gr["x0"] + d.col.to_numpy() * gr["dx"], gr["y0"] + d.row.to_numpy() * gr["dy"], q)
        d = d[d.lon.between(g.AREA[0], g.AREA[2]) & d.lat.between(g.AREA[1], g.AREA[3])]; d["t"] = pd.to_datetime(d.t, utc=True)
        d.to_parquet(ROOT / f"data/goes_det_{year}.parquet", index=False)
        print(f"{year}: {len(d)} fire pixels in {d.t.nunique()} scans, {time.time() - t:.0f} s")
    else:
        d = pd.read_parquet(ROOT / "data/goes_det_2024.parquet"); d["t"] = pd.to_datetime(d.t, utc=True).dt.tz_localize(None)
        rows, cols = (int(d.row.min()), int(d.row.max()) + 1), (int(d.col.min()), int(d.col.max()) + 1)
        import psutil; n0 = psutil.net_io_counters().bytes_recv; t = time.time(); f = fires(a.args[0], rows, cols); s = time.time() - t
        import xarray as xr
        tt = pd.DatetimeIndex(xr.open_zarr(repo(a.args[0]).readonly_session("main").store, consolidated=False).time.values)
        d = d[d.t.between(tt[0], tt[-1])]; k = ["t", "row", "col"]
        f["t"] = f.t.astype("datetime64[ns]"); d["t"] = d.t.astype("datetime64[ns]")
        j = d.merge(f, on=k, how="left", suffixes=("", "_cube"))
        same = (j["mask"] == j.mask_cube) & ((j.power.fillna(-1) - j.power_cube.fillna(-1)).abs() < 0.01)
        print(f"read {len(tt)} scans in {s:.1f} s, {(psutil.net_io_counters().bytes_recv - n0) / 1e6:.1f} MB; {len(d)} fire pixels found before, {int(same.sum())} the same in the cube, {len(f) - len(j)} more in the cube (the read window is a little wider than the area)")
