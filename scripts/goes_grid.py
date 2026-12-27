"""GOES-18 fire product (ABI-L2-FDCC): listing NOAA's files and the satellite's grid math. AREA is west, south, east, north."""
import math
from datetime import datetime, timezone

import numpy as np
import obstore
from obstore.store import S3Store

BUCKET, PRODUCT = "noaa-goes18", "ABI-L2-FDCC"
AREA = (-117.0, 42.0, -114.0, 45.0)

s3 = S3Store(BUCKET, region="us-east-1", skip_signature=True, client_options={"timeout": "60s", "connect_timeout": "10s"})


def scan_start(key):
    return datetime.strptime(key.split("_s")[1][:13], "%Y%j%H%M%S").replace(tzinfo=timezone.utc)


def list_day(year, doy):
    keys = []
    for b in obstore.list(s3, prefix=f"{PRODUCT}/{year}/{doy:03d}/"):
        keys += [o["path"] for o in b]
    # a scan written twice at a site handover carries start == end in its name; skip those
    return sorted((k for k in keys if k.endswith(".nc") and k.split("_s")[1][:13] != k.split("_e")[1][:13]), key=scan_start)


def pick(keys, every):
    """One scan per `every` minutes: the first in each slot."""
    out, seen = [], set()
    for k in keys:
        t = scan_start(k)
        slot = (t.hour * 60 + t.minute) // every
        if slot not in seen:
            seen.add(slot)
            out.append(k)
    return out


def proj_of(f):
    p = f["goes_imager_projection"].attrs
    return {k: float(np.asarray(p[k]).ravel()[0]) for k in ("semi_major_axis", "semi_minor_axis", "perspective_point_height",
                                                             "longitude_of_projection_origin")}


def lonlat_to_xy(lon, lat, p):
    """GOES fixed grid scan angles (radians) of lon / lat arrays (GOES-R PUG)."""
    req, rpol, H = p["semi_major_axis"], p["semi_minor_axis"], p["perspective_point_height"] + p["semi_major_axis"]
    lon0 = math.radians(p["longitude_of_projection_origin"])
    e2 = 1 - rpol**2 / req**2
    lat, lon = np.radians(lat), np.radians(lon)
    latc = np.arctan((rpol**2 / req**2) * np.tan(lat))
    rc = rpol / np.sqrt(1 - e2 * np.cos(latc) ** 2)
    sx = H - rc * np.cos(latc) * np.cos(lon - lon0)
    sy = -rc * np.cos(latc) * np.sin(lon - lon0)
    sz = rc * np.sin(latc)
    return np.arcsin(-sy / np.sqrt(sx * sx + sy * sy + sz * sz)), np.arctan(sz / sx)


def xy_to_lonlat(x, y, p):
    """Lon / lat of scan angle arrays (GOES-R PUG navigation); NaN off the earth."""
    req, rpol, H = p["semi_major_axis"], p["semi_minor_axis"], p["perspective_point_height"] + p["semi_major_axis"]
    lon0 = math.radians(p["longitude_of_projection_origin"])
    a = np.sin(x) ** 2 + np.cos(x) ** 2 * (np.cos(y) ** 2 + (req**2 / rpol**2) * np.sin(y) ** 2)
    b = -2 * H * np.cos(x) * np.cos(y)
    c = H**2 - req**2
    with np.errstate(invalid="ignore"):
        rs = (-b - np.sqrt(b * b - 4 * a * c)) / (2 * a)
    sx, sy, sz = rs * np.cos(x) * np.cos(y), -rs * np.sin(x), rs * np.cos(x) * np.sin(y)
    lat = np.degrees(np.arctan((req**2 / rpol**2) * sz / np.sqrt((H - sx) ** 2 + sy**2)))
    lon = np.degrees(lon0 - np.arctan(sy / (H - sx)))
    return lon, lat


def grid_of(f):
    xa, ya = f["x"].attrs, f["y"].attrs
    g = lambda a, k: float(np.asarray(a[k]).ravel()[0])  # noqa: E731
    return dict(x0=g(xa, "add_offset"), dx=g(xa, "scale_factor"), y0=g(ya, "add_offset"), dy=g(ya, "scale_factor"),
                nx=f["x"].shape[0], ny=f["y"].shape[0])


def window(p, g):
    """Rows and columns of the GOES grid that cover the box AREA."""
    lon, lat = np.meshgrid(np.linspace(AREA[0], AREA[2], 60), np.linspace(AREA[1], AREA[3], 60))
    x, y = lonlat_to_xy(lon, lat, p)
    cols, rows = (x - g["x0"]) / g["dx"], (y - g["y0"]) / g["dy"]
    return (max(0, int(np.floor(rows.min())) - 2), min(g["ny"], int(np.ceil(rows.max())) + 3),
            max(0, int(np.floor(cols.min())) - 2), min(g["nx"], int(np.ceil(cols.max())) + 3))
