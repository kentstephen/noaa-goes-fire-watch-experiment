/**
 * How dry a place is against its own normal, from gridMET (University of California Merced): the moisture of large dead
 * logs, worked out daily from weather on a 4 km grid since 1979. It takes weeks to change, so one shower does not swing it.
 * One request reads one place's days since 1991, with the cells around it, about 1.2 MB in 5 to 9 seconds.
 */
export type Dry = { day: number; rank: number };
const URL_ = "https://thredds.northwestknowledge.net/thredds/dodsC/agg_met_fm1000_1979_CurrentYear_CONUS.nc", VAR = "dead_fuel_moisture_1000hr";
const DAY = 86_400_000, T0 = Date.UTC(1979, 0, 1), FROM = (Date.UTC(1991, 0, 1) - T0) / DAY;
const ROWS = 585, COLS = 1386;

async function ask(q: string) {
  const r = await fetch(URL_ + q, { signal: AbortSignal.timeout(45_000) });
  if (!r.ok) throw new Error(`gridMET ${r.status}`);
  return r;
}
let size: Promise<number> | null = null;
/** How many days the record holds now; it grows by one a day and runs about two days behind. */
const days = () => (size ??= ask(".dds").then(async (r) => +/\[day = (\d+)\]/.exec(await r.text())![1]!).catch((e) => ((size = null), Promise.reject(e))));

/** Cells on each side read along with the one asked for: a fire's middle shifts a little while its scans come in. */
const SIDE = 2;
type Block = { r0: number; r1: number; c0: number; c1: number; n: number; v: Promise<Float32Array> };
const blocks: Block[] = [];
function block(row: number, col: number): Block {
  const had = blocks.find((b) => row >= b.r0 && row <= b.r1 && col >= b.c0 && col <= b.c1);
  if (had) return had;
  const b = { r0: Math.max(0, row - SIDE), r1: Math.min(ROWS - 1, row + SIDE), c0: Math.max(0, col - SIDE), c1: Math.min(COLS - 1, col + SIDE), n: 0 } as Block;
  b.n = (b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1);
  b.v = pull(b);
  blocks.push(b);
  b.v.catch(() => blocks.splice(blocks.indexOf(b), 1));
  return b;
}
async function pull(b: Block): Promise<Float32Array> {
  const n = (await days()) - FROM;
  const buf = await (await ask(`.dods?${VAR}.${VAR}%5B${FROM}:1:${FROM + n - 1}%5D%5B${b.r0}:1:${b.r1}%5D%5B${b.c0}:1:${b.c1}%5D`)).arrayBuffer();
  const head = new TextDecoder("latin1").decode(buf.slice(0, 2000)), mark = head.indexOf("Data:\n");
  if (mark < 0) throw new Error("gridMET sent something else");
  // two counts, then the values day by day, four bytes each: whole numbers or floats, as the header says
  const v = new DataView(buf, mark + 14), whole = /U?Int(16|32) dead_fuel/.test(head.slice(0, mark));
  return Float32Array.from({ length: n * b.n }, (_, i) => ((x) => (x > 3000 || x < 0 ? NaN : x))(whole ? v.getUint32(4 * i) : v.getFloat32(4 * i)));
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
/** Asks for a place ahead of time. */
export function early(lon: number, lat: number) {
  const p = spot(lon, lat);
  if (p) block(p.row, p.col).v.catch(() => {});
}

const ofYear = (d: Date) => Math.floor((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY);
/**
 * The share of days, 1991 to 2020 and within a week of the same date, that were wetter than the last day before `t`
 * (or the last one on record). Null off the grid, which is the lower 48's land.
 */
export async function dryness(lon: number, lat: number, t: number): Promise<Dry | null> {
  const p = spot(lon, lat);
  if (!p) return null;
  const s = await series(p.row, p.col), at0 = T0 + FROM * DAY;
  let i = Math.min(s.length - 1, Math.floor((t - at0) / DAY) - 1);
  for (let back = 0; back < 5 && Number.isNaN(s[i]!); back++) i--;
  if (Number.isNaN(s[i]!)) return null;
  const now = s[i]!, z = ofYear(new Date(at0 + i * DAY)), last = (Date.UTC(2021, 0, 1) - at0) / DAY;
  let wetter = 0, all = 0;
  for (let j = 0; j < last; j++) {
    const g = Math.abs(ofYear(new Date(at0 + j * DAY)) - z);
    if (Math.min(g, 365 - g) > 7 || Number.isNaN(s[j]!)) continue;
    all++;
    wetter += s[j]! > now ? 1 : s[j]! === now ? 0.5 : 0;
  }
  return all ? { day: at0 + i * DAY, rank: wetter / all } : null;
}
