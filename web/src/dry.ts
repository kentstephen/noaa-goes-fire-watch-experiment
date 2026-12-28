/**
 * How dry a place is against its own normal, from gridMET (University of California Merced): the moisture of large dead
 * logs, worked out daily from weather on a 4 km grid since 1979. It takes weeks to change, so one shower does not swing it.
 * One request reads one place's days since 1991, with the cells around it, about 1.2 MB.
 */
/** One day on the way there, in percent water: what it was, and the average for the date over every other year read. */
export type Past = { day: number; is: number; mean: number };
/** How far back the chart goes, and how many days between its points. */
const BACK = 120, HOP = 3;
const URL_ = "https://thredds.northwestknowledge.net/thredds/dodsC/agg_met_fm1000_1979_CurrentYear_CONUS.nc", VAR = "dead_fuel_moisture_1000hr";
const DAY = 86_400_000, T0 = Date.UTC(1979, 0, 1), FROM = (Date.UTC(1991, 0, 1) - T0) / DAY;
const ROWS = 585, COLS = 1386;

async function ask(q: string, left?: AbortSignal) {
  const late = AbortSignal.timeout(45_000), r = await fetch(URL_ + q, { signal: left ? AbortSignal.any([left, late]) : late });
  if (!r.ok) throw new Error(`gridMET ${r.status}`);
  return r;
}
let size: Promise<number> | null = null;
/** How many days the record holds now; it grows by one a day and runs about two days behind. */
const days = () => (size ??= ask(".dds").then(async (r) => +/\[day = (\d+)\]/.exec(await r.text())![1]!).catch((e) => ((size = null), Promise.reject(e))));

/** Cells on each side read along with the one asked for: a fire's middle shifts a little while its scans come in. */
const SIDE = 2;
type Block = { r0: number; r1: number; c0: number; c1: number; n: number; v: Promise<Float32Array> };
/** The last few places read; older ones are let go. */
const blocks: Block[] = [], KEEP = 4;
let left = new AbortController();
/** Lets go of every place, and stops the ones being read. */
export function forgetDry() {
  left.abort();
  left = new AbortController();
  blocks.length = 0;
}
function block(row: number, col: number): Block {
  const had = blocks.find((b) => row >= b.r0 && row <= b.r1 && col >= b.c0 && col <= b.c1);
  if (had) return had;
  const b = { r0: Math.max(0, row - SIDE), r1: Math.min(ROWS - 1, row + SIDE), c0: Math.max(0, col - SIDE), c1: Math.min(COLS - 1, col + SIDE), n: 0 } as Block;
  b.n = (b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1);
  b.v = pull(b, left.signal);
  blocks.push(b);
  if (blocks.length > KEEP) blocks.shift();
  b.v.catch(() => blocks.includes(b) && blocks.splice(blocks.indexOf(b), 1));
  return b;
}
/** The server takes as long as the days it reads, so the years are asked for in parts, side by side: about 2 seconds instead of 9. */
const PARTS = 4;
async function pull(b: Block, gone: AbortSignal): Promise<Float32Array> {
  const n = (await days()) - FROM, out = new Float32Array(n * b.n), size = Math.ceil(n / PARTS);
  await Promise.all(Array.from({ length: PARTS }, async (_, k) => {
    const a = k * size, z = Math.min(n, a + size);
    const buf = await (await ask(`.dods?${VAR}.${VAR}%5B${FROM + a}:1:${FROM + z - 1}%5D%5B${b.r0}:1:${b.r1}%5D%5B${b.c0}:1:${b.c1}%5D`, gone)).arrayBuffer();
    const head = new TextDecoder("latin1").decode(buf.slice(0, 2000)), mark = head.indexOf("Data:\n");
    if (mark < 0) throw new Error("gridMET sent something else");
    // two counts, then the values day by day, four bytes each: whole numbers or floats, as the header says
    const v = new DataView(buf, mark + 14), whole = /U?Int(16|32) dead_fuel/.test(head.slice(0, mark));
    for (let i = 0; i < (z - a) * b.n; i++) {
      const x = whole ? v.getUint32(4 * i) : v.getFloat32(4 * i);
      out[a * b.n + i] = x > 3000 || x < 0 ? NaN : x;
    }
  }));
  return out;
}
const spot = (lon: number, lat: number) => {
  const row = Math.round((49.4 - lat) * 24), col = Math.round((lon + 124.76666667) * 24);
  return row < 0 || col < 0 || row >= ROWS || col >= COLS ? null : { row, col };
};
/** One place's days since 1991. */
async function series(row: number, col: number): Promise<Float32Array> {
  const b = block(row, col), v = await b.v, at = (row - b.r0) * (b.c1 - b.c0 + 1) + col - b.c0;
  return Float32Array.from({ length: v.length / b.n }, (_, i) => v[i * b.n + at]!);
}
/** Asks for a place ahead of time; done when it is in, or has failed. */
export function early(lon: number, lat: number): Promise<unknown> {
  const p = spot(lon, lat);
  return p ? block(p.row, p.col).v.catch(() => {}) : Promise.resolve();
}

const ofYear = (d: Date) => Math.floor((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY);
/** How far a day was from its average, in words: the card's sentence and the chart both use this, so they always agree. */
export function against(p: Past) {
  const less = Math.round((1 - p.is / p.mean) * 100);
  return { less, words: Math.abs(less) < 5 ? "about average" : `${Math.abs(less)}% ${less > 0 ? "drier" : "wetter"} than average` };
}
/**
 * The four months up to the last day before `t` (or the last one on record), each day with the average for its date.
 * Null off the grid, which is the lower 48's land.
 */
export async function dryness(lon: number, lat: number, t: number): Promise<Past[] | null> {
  const p = spot(lon, lat);
  if (!p) return null;
  const s = await series(p.row, p.col), at0 = T0 + FROM * DAY;
  let i = Math.min(s.length - 1, Math.floor((t - at0) / DAY) - 1);
  for (let back = 0; back < 5 && Number.isNaN(s[i]!); back++) i--;
  if (Number.isNaN(s[i]!)) return null;
  const dates = Int16Array.from({ length: s.length }, (_, j) => ofYear(new Date(at0 + j * DAY)));
  /** The average within a week of a date over all years read, leaving out the half year on each side of the last day, so the line is not compared with itself. */
  const average = (z: number) => {
    let sum = 0, n = 0;
    for (let j = 0; j < s.length; j++) {
      const g = Math.abs(dates[j]! - z);
      if (Math.min(g, 365 - g) <= 7 && Math.abs(j - i) > 182 && !Number.isNaN(s[j]!)) (sum += s[j]!), n++;
    }
    return sum / n;
  };
  const past: Past[] = [];
  for (let j = i - BACK; j <= i; j += HOP) {
    if (j < 0 || Number.isNaN(s[j]!)) continue;
    past.push({ day: at0 + j * DAY, is: s[j]! / 10, mean: average(dates[j]!) / 10 });
  }
  return past;
}
