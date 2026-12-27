import { grib } from "./grib";

/**
 * Fosberg fire weather over the lower 48 for one hour, from NOAA's own HRRR files: four byte ranges (2 m temperature, 2 m
 * humidity, both parts of the 10 m wind), about 7.5 MB, turned into the index and the wind on HRRR's 3 km grid and laid on a web mercator grid.
 */
export type WxAsk = { id: number; valid: number };
export type WxAnswer = { id: number; error: string } | { id: number; valid: number; run: number; grid: Uint8Array; wind: Int8Array };

const HOST = "https://noaa-hrrr-bdp-pds.s3.amazonaws.com", HOUR = 3_600_000;
const NX = 1799, NY = 1059;
const R = 6371229, D2R = Math.PI / 180, N = Math.sin(38.5 * D2R);
const F = (Math.cos(38.5 * D2R) * Math.tan(Math.PI / 4 + (38.5 * D2R) / 2) ** N) / N;
const lcc = (lon: number, lat: number): [number, number] => {
  const r = (R * F) / Math.tan(Math.PI / 4 + (lat * D2R) / 2) ** N, t = N * (lon + 97.5) * D2R;
  return [r * Math.sin(t), -r * Math.cos(t)];
};
const [OX, OY] = lcc(237.280472 - 360, 21.138123);
/** HRRR column and row (row 0 in the south) of a place. */
export const cell = (lon: number, lat: number): [number, number] => {
  const [x, y] = lcc(lon, lat);
  return [(x - OX) / 3000, (y - OY) / 3000];
};
export const BOX = { w: -134.2, s: 21, e: -60.8, n: 52.7 };

const two = (x: number) => String(x).padStart(2, "0");
async function source(run: number, lead: number) {
  const d = new Date(run), u = `${HOST}/hrrr.${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}/conus/hrrr.t${two(d.getUTCHours())}z.wrfsfcf${two(lead)}.grib2`;
  const r = await fetch(`${u}.idx`, { signal: AbortSignal.timeout(30_000) });
  return r.ok ? { u, idx: (await r.text()).trim().split("\n").map((l) => l.split(":")) } : null;
}

/** Where HRRR has land; it does not change, so one read serves every hour. */
let ground: Promise<Float32Array> | null = null;
const land = (get: (name: string, level: string) => Promise<Float32Array[]>) => (ground ??= get("LAND", "surface").then((a) => a[0]!));

async function hour(valid: number) {
  // the newest run that has this hour: an hour ahead of it for a past time, further ahead for one still to come
  let src = null, run = 0;
  const top = Math.min(valid - HOUR, Math.floor(Date.now() / HOUR) * HOUR - HOUR);
  for (let k = 0; k < 13 && !src; k++) {
    run = top - k * HOUR;
    const lead = (valid - run) / HOUR;
    if (lead > 48 || (lead > 18 && new Date(run).getUTCHours() % 6)) continue;
    src = await source(run, lead);
  }
  if (!src) throw new Error("no HRRR forecast holds this hour");
  const { u, idx } = src;
  const get = async (name: string, level: string) => {
    const i = idx.findIndex((l) => l[3] === name && l[4] === level);
    if (i < 0) throw new Error(`HRRR file has no ${name}`);
    const from = Number(idx[i]![1]), next = idx.slice(i + 1).find((l) => Number(l[1]) > from);
    const r = await fetch(u, { headers: { Range: `bytes=${from}-${next ? Number(next[1]) - 1 : ""}` }, signal: AbortSignal.timeout(60_000) });
    if (r.status !== 206) throw new Error(`HRRR answered ${r.status}`);
    return grib(new Uint8Array(await r.arrayBuffer()));
  };
  const [[t], [rh], wind] = await Promise.all([get("TMP", "2 m above ground"), get("RH", "2 m above ground"), get("UGRD", "10 m above ground")]);
  const [a, b] = wind.length > 1 ? wind : [wind[0], (await get("VGRD", "10 m above ground"))[0]];
  const out = new Float32Array(NX * NY);
  for (let i = 0; i < out.length; i++) {
    const f = (t![i]! - 273.15) * 1.8 + 32, h = Math.min(100, Math.max(0, rh![i]!)), mph = Math.hypot(a![i]!, b![i]!) * 2.2369363;
    const m = h < 10 ? 0.03229 + 0.281073 * h - 0.000578 * h * f : h < 50 ? 2.22749 + 0.160107 * h - 0.014784 * f : 21.0606 + 0.005565 * h * h - 0.00035 * h * f - 0.483199 * h;
    const q = Math.min(30, Math.max(0, m)) / 30;
    out[i] = ((1 - 2 * q + 1.5 * q * q - 0.5 * q * q * q) * Math.sqrt(1 + mph * mph)) / 0.3002;
  }
  return { run, index: out, u: a!, v: b!, land: await land(get) };
}

/** The index on a web mercator grid, one byte a cell (0 to 100), row 0 in the north; 0 outside HRRR. */
export const W = 2000, TOP = 100;
const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * D2R) / 2)), YN = merc(BOX.n), YS = merc(BOX.s);
export const H = Math.round((W * (YN - YS)) / ((BOX.e - BOX.w) * D2R));
/** Wind for the words beside a fire: every fourth cell, in thirds of a meter a second, east and north; NONE over water. */
export const PER = 3, NONE = -128, EACH = 4, WW = W / EACH, WH = Math.floor(H / EACH);
function flat({ index, u: U, v: V, land }: { index: Float32Array; u: Float32Array; v: Float32Array; land: Float32Array }) {
  const grid = new Uint8Array(W * H), wind = new Int8Array(WW * WH * 2).fill(NONE), byte = (x: number) => Math.max(-127, Math.min(127, Math.round(x * PER)));
  for (let j = 0; j < H; j++) {
    const lat = (2 * Math.atan(Math.exp(YN - ((j + 0.5) / H) * (YN - YS))) - Math.PI / 2) / D2R;
    for (let i = 0; i < W; i++) {
      const lon = BOX.w + ((i + 0.5) / W) * (BOX.e - BOX.w), [c, r] = cell(lon, lat), c0 = Math.floor(c), r0 = Math.floor(r);
      if (c0 < 0 || r0 < 0 || c0 >= NX - 1 || r0 >= NY - 1) continue;
      const k = r0 * NX + c0, u = c - c0, w = r - r0, o = j * W + i;
      const at = (f: Float32Array) => (f[k]! * (1 - u) + f[k + 1]! * u) * (1 - w) + (f[k + NX]! * (1 - u) + f[k + NX + 1]! * u) * w;
      grid[o] = Math.min(255, (at(index) / TOP) * 255);
      const q = j / EACH, p = i / EACH;
      if (q % 1 || p % 1 || q >= WH || at(land) < 0.5) continue;
      // HRRR gives wind along its own grid; turned here to true east and north
      const t = N * (lon + 97.5) * D2R, x = at(U), y = at(V);
      wind[2 * (q * WW + p)] = byte(Math.cos(t) * x + Math.sin(t) * y);
      wind[2 * (q * WW + p) + 1] = byte(Math.cos(t) * y - Math.sin(t) * x);
    }
  }
  return { grid, wind };
}

if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  self.onmessage = async (ev: MessageEvent<WxAsk>) => {
    const { id, valid } = ev.data, post = (a: WxAnswer, t: Transferable[] = []) => (self as unknown as Worker).postMessage(a, t);
    try {
      const h = await hour(valid), { grid, wind } = flat(h);
      post({ id, valid, run: h.run, grid, wind }, [grid.buffer, wind.buffer]);
    } catch (e) {
      post({ id, error: String((e as Error)?.message ?? e) });
    }
  };
}
declare const WorkerGlobalScope: { new (): object };
