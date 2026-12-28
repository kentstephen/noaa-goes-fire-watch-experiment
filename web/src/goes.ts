import type { ScanAnswer, ScanAsk } from "./goes.worker";
import GoesWorker from "./goes.worker.ts?worker";

/**
 * Fires as GOES sees them, over a stretch of time. Scans are kept as lists of fire pixels, and everything drawn (circles,
 * outlines, growth) is worked out from them for the time on the clock. West of 105 W from GOES-West, east from GOES-East.
 */
const MIN = 60_000, HOUR = 60 * MIN, SPLIT = -105;

/** The satellites' fixed grid (radians, meters), the same in every file checked from 2024 to 2026. */
const DA = 5.6000000768e-5, YA = 0.1282120049, REQ = 6378137, RPOL = 6356752.31414, HS = 35786023 + REQ, Q = (REQ * REQ) / (RPOL * RPOL);
const GRID = [{ x0: -0.069972001, lon: -137 }, { x0: -0.1013320014, lon: -75 }];
/** Longitude and latitude of a row and column; halves are pixel corners. */
export function lonlat(sat: number, row: number, col: number): [number, number] {
  const g = GRID[sat]!, x = g.x0 + col * DA, y = YA - row * DA, cx = Math.cos(x), cy = Math.cos(y), sx = Math.sin(x), sy = Math.sin(y);
  const a = sx * sx + cx * cx * (cy * cy + Q * sy * sy), b = -2 * HS * cx * cy, rs = (-b - Math.sqrt(b * b - 4 * a * (HS * HS - REQ * REQ))) / (2 * a);
  const px = rs * cx * cy, py = -rs * sx;
  return [g.lon - (Math.atan(py / (HS - px)) * 180) / Math.PI, (Math.atan((Q * rs * cx * sy) / Math.hypot(HS - px, py)) * 180) / Math.PI];
}

/** A pixel is one number: satellite, row, column. */
const code = (s: number, r: number, c: number) => (s * 2000 + r) * 4000 + c;
const parts = (k: number): [number, number, number] => [Math.floor(k / 8e6), Math.floor((k % 8e6) / 4000), k % 4000];
export type Scan = { t: number; px: Map<number, number> };
/** One fire over the whole stretch: its middle, all its pixels, and what each scan that saw it saw, oldest first. */
export type Fire = { lon: number; lat: number; px: Set<number>; seen: { t: number; heat: number; px: number[] }[] };
/** A fire at one time. `u` is when it was last seen by then (or first seen, if it has not started). */
export type State = { burning: boolean; started: boolean; u: number; heat: number; px: Set<number> };

let calls = 0;
const waiting = new Map<number, (a: ScanAnswer) => void>();
const workers = Array.from({ length: 3 }, () => {
  const w = new GoesWorker();
  w.onmessage = (ev: MessageEvent<ScanAnswer>) => (waiting.get(ev.data.id)?.(ev.data), waiting.delete(ev.data.id));
  return w;
});
const read = (url: string) => new Promise<ScanAnswer>((ok) => {
  waiting.set(++calls, ok);
  workers[calls % workers.length]!.postMessage({ id: calls, url } satisfies ScanAsk);
});

const began = (k: string) => {
  const s = k.split("_s")[1]!;
  return Date.UTC(+s.slice(0, 4), 0, +s.slice(4, 7), +s.slice(7, 9), +s.slice(9, 11), +s.slice(11, 13));
};
async function list(sat: number, from: number, to: number) {
  const out: { t: number; url: string }[] = [], bucket = (t: number) => (sat === 0 ? "noaa-goes18" : t < Date.UTC(2025, 3, 7, 15) ? "noaa-goes16" : "noaa-goes19");
  for (let d = Math.floor(from / (24 * HOUR)); d <= Math.floor(to / (24 * HOUR)); d++) {
    const day = new Date(d * 24 * HOUR), y = day.getUTCFullYear(), host = `https://${bucket(d * 24 * HOUR)}.s3.amazonaws.com`;
    const r = await fetch(`${host}/?list-type=2&prefix=ABI-L2-FDCC/${y}/${String((day.getTime() - Date.UTC(y, 0, 1)) / (24 * HOUR) + 1).padStart(3, "0")}/`);
    if (!r.ok) throw new Error(`GOES list answered ${r.status}`);
    for (const m of (await r.text()).matchAll(/<Key>([^<]+\.nc)</g)) out.push({ t: began(m[1]!), url: `${host}/${m[1]}` });
  }
  return out.filter((k) => k.t >= from && k.t <= to).sort((a, b) => a.t - b.t);
}

export class Watch {
  scans: [Scan[], Scan[]] = [[], []];
  /** Raised whenever a scan comes in, so drawings made from older sets are redone. */
  version = 0;
  failed = 0;
  private lists: (Promise<{ t: number; url: string }[]> | undefined)[] = [];
  private asked = new Set<string>();
  private stopped = false;
  /** Loads under way, by satellite. */
  private busy = [0, 0];
  /** Times of the hourly scans not in yet, by satellite, once they are listed. */
  private open: [Set<number>?, Set<number>?] = [];
  constructor(readonly from: number, private to: number, private readonly changed: () => void) {}
  stop() {
    this.stopped = true;
  }
  /** Whether scans are still coming in from the satellite in charge of a place. */
  waiting(lon: number) {
    return this.busy[+(lon > SPLIT)]! > 0;
  }
  /** Whether hourly scans up to a time are still coming in for a place. */
  waitingTo(lon: number, t: number) {
    const open = this.open[+(lon > SPLIT)];
    return !open || [...open].some((x) => x <= t);
  }
  /** Moves the end later; what is loaded stays. */
  extend(to: number) {
    this.to = to;
    this.lists = [];
  }
  /** Scans every so many minutes, the ones nearest `first` before the others. */
  async load(sat: number, every: number, first: number) {
    this.busy[sat]!++;
    try {
      await this.pull(sat, every, first);
    } finally {
      this.busy[sat]!--;
      if (!this.stopped) this.changed();
    }
  }
  private async pull(sat: number, every: number, first: number) {
    const all = await (this.lists[sat] ??= list(sat, this.from, this.to)), slots = new Map<number, { t: number; url: string }>();
    for (const k of all) {
      const s = Math.floor((this.to - k.t) / (every * MIN));
      if (!slots.has(s) || k.t > slots.get(s)!.t) slots.set(s, k);
    }
    const late = (t: number) => (t > first ? 24 * HOUR + t - first : first - t), todo = [...slots.values()].filter((k) => !this.asked.has(k.url)).sort((a, b) => late(a.t) - late(b.t));
    if (every === 60) this.open[sat] = new Set(todo.map((k) => k.t));
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let k = todo.shift(); k && !this.stopped; k = todo.shift()) {
        if (this.asked.has(k.url)) continue;
        this.asked.add(k.url);
        const a = await read(k.url);
        this.open[sat]?.delete(k.t);
        if (this.stopped) return;
        if (a.error) {
          this.failed++;
          continue;
        }
        const px = new Map<number, number>();
        for (let i = 0; i < a.px.length; i += 3) if (lonlat(sat, a.px[i]!, a.px[i + 1]!)[0] > SPLIT === (sat === 1)) px.set(code(sat, a.px[i]!, a.px[i + 1]!), a.px[i + 2]!);
        this.scans[sat]!.push({ t: k.t, px });
        this.scans[sat]!.sort((p, q) => p.t - q.t);
        this.version++;
        this.changed();
      }
    }));
  }
  /** Every fire of the stretch. Pixels that touch, or have one pixel between them, are one fire. */
  fires(): Fire[] {
    const owner = new Map<number, Fire>(), left = new Set(this.scans.flat().flatMap((x) => [...x.px.keys()])), out: Fire[] = [];
    for (const k of left) {
      const f: Fire = { lon: 0, lat: 0, px: new Set(), seen: [] }, todo = [k];
      left.delete(k);
      while (todo.length) {
        const q = todo.pop()!;
        f.px.add(q);
        owner.set(q, f);
        for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) if (left.delete(q + i * 4000 + j)) todo.push(q + i * 4000 + j);
      }
      out.push(f);
    }
    const weight = new Map<Fire, number>();
    for (const scan of this.scans.flat()) for (const [k, heat] of scan.px) {
      const f = owner.get(k)!, last = f.seen.at(-1), [x, y] = lonlat(...parts(k)), w = heat + 1;
      if (last?.t === scan.t) (last.heat += heat), last.px.push(k);
      else f.seen.push({ t: scan.t, heat, px: [k] });
      (f.lon += w * x), (f.lat += w * y), weight.set(f, (weight.get(f) ?? 0) + w);
    }
    for (const f of out) (f.lon /= weight.get(f)!), (f.lat /= weight.get(f)!);
    return out;
  }
}
/** A fire as of a time: its pixels over the two hours up to when it was last seen, and its hottest scan in them. */
export function stateAt(f: Fire, t: number): State {
  const by = f.seen.filter((s) => s.t <= t), u = (by.at(-1) ?? f.seen[0]!).t, near = f.seen.filter((s) => s.t <= u && s.t > u - 2 * HOUR);
  return { started: by.length > 0, burning: by.length > 0 && t - u <= 2 * HOUR, u, heat: Math.max(...near.map((s) => s.heat)), px: new Set(near.flatMap((s) => s.px)) };
}
/**
 * How big and how bright a fire's circle is, every half hour from one time to another, evened out so it swells and slims
 * instead of jumping: r from 3 up by heat, and back to 3 when it is not burning; on is 1 while burning, else 0.
 */
export function curve(f: Fire, from: number, to: number) {
  const n = Math.ceil((to - from) / (HOUR / 2)) + 2, r = new Float32Array(n), on = new Float32Array(n);
  for (let k = 0, i = 0, j = 0; k < n; k++) {
    const t = from + (k * HOUR) / 2;
    while (j < f.seen.length && f.seen[j]!.t <= t) j++;
    while (i < j && f.seen[i]!.t < t - 2 * HOUR) i++;
    let heat = 0;
    for (let q = i; q < j; q++) heat = Math.max(heat, f.seen[q]!.heat);
    r[k] = 3 + (j > i ? Math.min(13, Math.sqrt(heat) / 5) : 0);
    on[k] = +(j > i);
  }
  const even = (a: Float32Array) => a.map((v, k) => (a[Math.max(0, k - 1)]! + 2 * v + a[Math.min(n - 1, k + 1)]!) / 4);
  const R = even(even(r)), O = even(even(on));
  return (t: number) => {
    const x = Math.max(0, Math.min(n - 1.001, (t - from) / (HOUR / 2))), k = Math.floor(x), m = x - k;
    return { r: R[k]! * (1 - m) + R[k + 1]! * m, on: O[k]! * (1 - m) + O[k + 1]! * m };
  };
}
/** The middle of each pixel. */
export const centers = (px: Iterable<number>) => [...px].map((k) => lonlat(...parts(k)));
/** The middle of a set of pixels. */
export const middle = (px: Set<number>) => [...px].reduce(([x, y], k) => (([a, b]) => [x + a / px.size, y + b / px.size] as [number, number])(lonlat(...parts(k))), [0, 0] as [number, number]);

const corners = (k: number) => (([s, r, c]) => ([[-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, -0.5]] as const).map(([i, j]) => lonlat(s, r + i, c + j)))(parts(k));
export const cells = (px: Iterable<number>) => [...px].map((k) => ((q) => [[...q, q[0]!]])(corners(k)));
/** Square kilometers inside a set of pixels. */
export function area(px: Iterable<number>) {
  let sum = 0;
  for (const k of px) {
    const q = corners(k), c = Math.cos((q[0]![1] * Math.PI) / 180);
    let a = 0;
    for (let i = 0; i < 4; i++) a += q[i]![0] * q[(i + 1) % 4]![1] - q[(i + 1) % 4]![0] * q[i]![1];
    sum += Math.abs(a / 2) * c * 111.2 ** 2;
  }
  return sum;
}
/** The dissolved edge of a set of pixels: only the sides that have no neighbor, joined into rings. */
export function outline(px: Set<number>): [number, number][][] {
  const next = new Map<number, number[]>(), at = (s: number, r: number, c: number) => code(s, r, c);
  for (const k of px) {
    const [s, r, c] = parts(k);
    for (const [n, a, b] of [[k - 4000, at(s, r, c), at(s, r, c + 1)], [k + 1, at(s, r, c + 1), at(s, r + 1, c + 1)], [k + 4000, at(s, r + 1, c + 1), at(s, r + 1, c)], [k - 1, at(s, r + 1, c), at(s, r, c)]] as const)
      if (!px.has(n)) next.set(a, [...(next.get(a) ?? []), b]);
  }
  const rings: [number, number][][] = [];
  for (const a of next.keys()) {
    while (next.get(a)?.length) {
      const ring = [a];
      for (let q = next.get(a)!.pop(); q !== undefined; q = next.get(q)?.pop()) ring.push(q);
      rings.push(ring.map((k) => (([s, r, c]) => lonlat(s, r - 0.5, c - 0.5))(parts(k))));
    }
  }
  return rings;
}
