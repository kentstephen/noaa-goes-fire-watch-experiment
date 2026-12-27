/**
 * How dry a place is against its own normal, from gridMET (University of California Merced): the moisture of large dead
 * logs, worked out daily from weather on a 4 km grid since 1979. It takes weeks to change, so one shower does not swing it.
 * One request reads one place's days since 1991, about 50 KB in 5 to 9 seconds.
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

async function series(row: number, col: number): Promise<Float32Array> {
  const n = (await days()) - FROM;
  const b = await (await ask(`.dods?${VAR}.${VAR}%5B${FROM}:1:${FROM + n - 1}%5D%5B${row}:1:${row}%5D%5B${col}:1:${col}%5D`)).arrayBuffer();
  const head = new TextDecoder("latin1").decode(b.slice(0, 2000)), mark = head.indexOf("Data:\n");
  if (mark < 0) throw new Error("gridMET sent something else");
  // two counts, then the days, four bytes each: whole numbers or floats, as the header says
  const v = new DataView(b, mark + 14), whole = /U?Int(16|32) dead_fuel/.test(head.slice(0, mark));
  return Float32Array.from({ length: n }, (_, i) => ((x) => (x > 3000 || x < 0 ? NaN : x))(whole ? v.getUint32(4 * i) : v.getFloat32(4 * i)));
}
const read = new Map<string, Promise<Float32Array>>();

const ofYear = (d: Date) => Math.floor((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY);
/**
 * The share of days, 1991 to 2020 and within a week of the same date, that were wetter than the last day before `t`
 * (or the last one on record). Null off the grid, which is the lower 48's land.
 */
export async function dryness(lon: number, lat: number, t: number): Promise<Dry | null> {
  const row = Math.round((49.4 - lat) * 24), col = Math.round((lon + 124.76666667) * 24);
  if (row < 0 || col < 0 || row >= ROWS || col >= COLS) return null;
  const k = `${row},${col}`;
  if (!read.has(k)) read.set(k, series(row, col).catch((e) => (read.delete(k), Promise.reject(e))));
  const s = await read.get(k)!, at0 = T0 + FROM * DAY;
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
