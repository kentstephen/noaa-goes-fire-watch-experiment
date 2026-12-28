import { GeoTIFF } from "@developmentseed/geotiff";
import { BOX, H, W } from "./wx.worker";

/**
 * What the ground adds to the hour's fire weather, as one number to multiply it by, on the same web mercator grid:
 * drought (Goodrick's modified Fosberg, 0.72 to 2) times the share of the land that can burn (0 to 1). Neither record reaches
 * Canada or Mexico, so there it is 1, the plain fire weather, and drought fades to that past the border.
 */
/** `wait` holds the drought reads back until a second message says go (or 6 seconds pass), so the fire card's record, from the same server, comes first. */
export type LandAsk = { id: number; t: number; small: boolean; wait: boolean } | { go: true };
export type LandAnswer = { id: number; grid: Uint8Array; errors: string[]; done: boolean };
/** A byte of the grid is this much. */
export const UNIT = 2 / 255;

const DAY = 86_400_000, D2R = Math.PI / 180, SPAN = 365;
const lonAt = (i: number) => BOX.w + ((i + 0.5) / W) * (BOX.e - BOX.w);
const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * D2R) / 2)), YN = merc(BOX.n), YS = merc(BOX.s);
const latAt = (j: number) => (2 * Math.atan(Math.exp(YN - ((j + 0.5) / H) * (YN - YS))) - Math.PI / 2) / D2R;

/** gridMET's daily rain and top temperature, every eighth cell (33 km) of the lower 48: the year before a day, about 38 MB. */
const STEP = 8, ROWS = 74, COLS = 174;
const VARS = { pr: ["precipitation_amount", 0], tmmx: ["daily_maximum_temperature", 220] } as const;
/** Ends the reading for a day that is no longer shown. */
let left = new AbortController();
async function ask(v: keyof typeof VARS, q: string) {
  const r = await fetch(`https://thredds.northwestknowledge.net/thredds/dodsC/agg_met_${v}_1979_CurrentYear_CONUS.nc${q}`, { signal: AbortSignal.any([left.signal, AbortSignal.timeout(45_000)]) });
  if (!r.ok) throw new Error(`gridMET ${r.status}`);
  return r;
}
async function days(v: keyof typeof VARS, from: number): Promise<Float32Array> {
  const [name, add] = VARS[v], PART = 73, out = new Float32Array(SPAN * ROWS * COLS);
  await Promise.all(Array.from({ length: SPAN / PART }, async (_, k) => {
    const a = from + k * PART, n = PART * ROWS * COLS;
    const buf = await (await ask(v, `.dods?${name}.${name}%5B${a}:1:${a + PART - 1}%5D%5B0:${STEP}:584%5D%5B0:${STEP}:1385%5D`)).arrayBuffer();
    const mark = new TextDecoder("latin1").decode(buf.slice(0, 2000)).indexOf("Data:\n");
    if (mark < 0) throw new Error("gridMET sent something else");
    // two counts, then whole tenths; small numbers are sent in four bytes
    const d = new DataView(buf, mark + 14), four = d.byteLength >= 4 * n;
    for (let i = 0; i < n; i++) {
      const x = four ? d.getUint32(4 * i) : d.getUint16(2 * i);
      out[k * n + i] = x >= 32767 ? NaN : x * 0.1 + add;
    }
  }));
  return out;
}
/**
 * What drought does to the index, from the Keetch-Byram drought index, 0 (soaked) to 800, on the last day before t that is on record. The year is run twice, so it
 * starts from where a year like it ends and not from soaked ground.
 */
async function drought(t: number): Promise<Float32Array> {
  const held = +/\[day = (\d+)\]/.exec(await (await ask("pr", ".dds")).text())![1]!;
  const from = Math.min(held - 2, Math.floor((t - Date.UTC(1979, 0, 1)) / DAY) - 1) - SPAN + 1;
  const [rain, heat] = await Promise.all([days("pr", from), days("tmmx", from)]), n = ROWS * COLS, K = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    let year = 0, q = 0, spell = 0;
    for (let i = c; i < rain.length; i += n) year += rain[i]! / 25.4 || 0;
    if (Number.isNaN(rain[c]!)) { K[c] = NaN; continue; }
    const slow = 1 + 10.88 * Math.exp(-0.0441 * year);
    for (let i = 0; i < 2 * SPAN; i++) {
      const at = (i % SPAN) * n + c, p = rain[at]! / 25.4 || 0, f = (heat[at]! - 273.15) * 1.8 + 32, had = spell;
      spell = p > 0 ? spell + p : 0;
      // the first fifth of an inch of a wet spell stays on the leaves
      if (p > 0) q = Math.max(0, q - 100 * (Math.max(0, spell - 0.2) - Math.max(0, had - 0.2)));
      if (f > 50) q = Math.min(800, q + ((800 - q) * Math.max(0, 0.968 * Math.exp(0.0486 * f) - 8.3) * 1e-3) / slow);
    }
    K[c] = 0.72 + 2e-6 * q * q;
  }
  // past the coast and the borders, what is nearest carries on, fading to 1 over about 400 km
  for (let pass = 0; pass < 14; pass++) {
    const was = K.slice();
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      if (!Number.isNaN(was[r * COLS + c]!)) continue;
      let s = 0, m = 0;
      for (let y = Math.max(0, r - 1); y <= Math.min(ROWS - 1, r + 1); y++) for (let x = Math.max(0, c - 1); x <= Math.min(COLS - 1, c + 1); x++) {
        const v = was[y * COLS + x]!;
        if (!Number.isNaN(v)) (s += v), m++;
      }
      if (m) K[r * COLS + c] = 1 + (s / m - 1) * (pass ? 0.8 : 1);
    }
  }
  return K.map((v) => (Number.isNaN(v) ? 1 : v));
}

/** What can burn of each NLCD class: nothing in water, ice, towns and bare ground, some in crops (stubble does burn), the rest all of it. */
const BURNS = new Float32Array(256).fill(1);
for (const k of [0, 11, 12, 21, 22, 23, 24, 31, 250]) BURNS[k] = 0;
BURNS[82] = 0.35;
const LAST = 2024;
const NLCD = (y: number) => `https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop/kylebarron/usgs-landcover/annual-nlcd/c1/v1/cu/mosaic/Annual_NLCD_LndCov_${y}_CU_C1V1.tif`;
// Albers on WGS 84, the way NLCD is laid out
const E2 = 0.0066943799901413165, E1 = Math.sqrt(E2);
const qOf = (la: number) => { const s = Math.sin(la * D2R); return (1 - E2) * (s / (1 - E2 * s * s) - Math.log((1 - E1 * s) / (1 + E1 * s)) / (2 * E1)); };
const mOf = (la: number) => { const s = Math.sin(la * D2R); return Math.cos(la * D2R) / Math.sqrt(1 - E2 * s * s); };
const AN = (mOf(29.5) ** 2 - mOf(45.5) ** 2) / (qOf(45.5) - qOf(29.5)), AC = mOf(29.5) ** 2 + AN * qOf(29.5);
const rho = (la: number) => (6378137 * Math.sqrt(AC - AN * qOf(la))) / AN, R0 = rho(23);
const WEST = -2415585, NORTH = 3314805;

const shares = new Map<string, Promise<Float32Array>>();
/** Share of the land that can burn in each cell of the map, NaN off the lower 48. From the file's own small copies: one 30 m class every 480 m (9 MB), or every 960 m (2.5 MB). */
function burnable(year: number, small: boolean): Promise<Float32Array> {
  const key = `${year} ${small}`, had = shares.get(key);
  if (had) return had;
  const p = (async () => {
    const tif = await GeoTIFF.fromUrl(NLCD(year)), o = tif.overviews[small ? 4 : 3]!, size = 30 * (small ? 32 : 16), T = o.tileWidth;
    const px = new Uint8Array(o.width * o.height).fill(250), todo: [number, number][] = [];
    for (let y = 0; y * T < o.height; y++) for (let x = 0; x * T < o.width; x++) todo.push([x, y]);
    // a few rows at a time: tiles side by side in the file come in one request
    const part = Math.ceil(todo.length / 6);
    await Promise.all(Array.from({ length: 6 }, async (_, k) => {
      for (const { x, y, array } of await o.fetchTiles(todo.slice(k * part, (k + 1) * part), { boundless: false })) {
        const d = ("data" in array ? array.data : array.bands[0]) as Uint8Array;
        for (let r = 0; r < array.height; r++) px.set(d.subarray(r * array.width, (r + 1) * array.width), (y * T + r) * o.width + x * T);
      }
    }));
    const out = new Float32Array(W * H).fill(NaN), side = small ? 1 : 3;
    for (let j = 0; j < H; j++) {
      const r = rho(latAt(j));
      for (let i = 0; i < W; i++) {
        const a = AN * (lonAt(i) + 96) * D2R, c0 = Math.floor((r * Math.sin(a) - WEST) / size), r0 = Math.floor((NORTH - (R0 - r * Math.cos(a))) / size);
        if (c0 < side || r0 < side || c0 >= o.width - side || r0 >= o.height - side || px[r0 * o.width + c0] === 250) continue;
        let s = 0, m = 0;
        for (let y = r0 - side; y <= r0 + side; y++) for (let x = c0 - side; x <= c0 + side; x++) {
          const v = px[y * o.width + x]!;
          if (v !== 250) (s += BURNS[v]!), m++;
        }
        out[j * W + i] = s / m;
      }
    }
    return out;
  })();
  shares.set(key, p);
  p.catch(() => shares.delete(key));
  return p;
}

let start = () => {};
self.onmessage = async (ev: MessageEvent<LandAsk>) => {
  if ("go" in ev.data) return start();
  const { id, t, small, wait } = ev.data, held = wait ? new Promise<void>((ok) => ((start = ok), setTimeout(ok, 6000))) : Promise.resolve(), errors: string[] = [];
  left.abort();
  const mine = (left = new AbortController());
  const miss = (what: string) => () => (errors.push(what), null);
  // the year before, so a fire on the map has not already changed it
  const cover = burnable(Math.min(LAST, new Date(t).getUTCFullYear() - 1), small).catch(miss("Land cover did not load.")), dry = held.then(() => drought(t)).catch(miss("Drought did not load."));
  const post = (grid: Uint8Array, done: boolean) => mine.signal.aborted || (self as unknown as Worker).postMessage({ id, grid, errors, done } satisfies LandAnswer, [grid.buffer]);
  const share = await cover;
  post(together(share, null), false);
  post(together(share, await dry), true);
};
/** Drought times what can burn, laid on the map's grid; whichever is missing counts as 1. */
function together(share: Float32Array | null, K: Float32Array | null) {
  const grid = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) {
    const y = Math.min(ROWS - 1.001, Math.max(0, ((49.4 - latAt(j)) * 24) / STEP)), r = Math.floor(y), v = y - r;
    for (let i = 0; i < W; i++) {
      const have = share ? share[j * W + i]! : 1, s = Number.isNaN(have) ? 1 : have;
      if (!s) continue;
      const x = Math.min(COLS - 1.001, Math.max(0, ((lonAt(i) + 124.76666667) * 24) / STEP)), c = Math.floor(x), u = x - c, k = r * COLS + c;
      const q = K ? (K[k]! * (1 - u) + K[k + 1]! * u) * (1 - v) + (K[k + COLS]! * (1 - u) + K[k + COLS + 1]! * u) * v : 1;
      grid[j * W + i] = Math.min(255, Math.round((s * q) / UNIT));
    }
  }
  return grid;
}
