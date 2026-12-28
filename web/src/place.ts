import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { PMTiles } from "pmtiles";

/**
 * Where a fire is, in names: the counties and state under its pixels, and the towns it is in, or else the nearest one.
 * From Overture Maps' divisions, read a few map tiles at a time (10 to 70 KB each) out of one public file.
 */
export type Place = { counties: string[]; states: string[]; towns: string[]; nearest: { name: string; miles: number; east: number; north: number } | null };
type Spot = [number, number];
/** Areas as rings in tile units, by even and odd crossings; towns as points in degrees. */
type Area = { kind: string; name: string; id: string; box: [number, number, number, number]; rings: { x: number; y: number }[][] };
type Town = { name: string; id: string; rank: number; lon: number; lat: number };
type Tile = { extent: number; areas: Area[]; towns: Town[] };

/** The coarsest zoom with town limits and small towns in it. */
const Z = 10, N = 2 ** Z;
/** How far around a fire towns are looked for. */
const REACH = 20, MILE = 1.609344;
/** Kinds of town, the ones people know first. Those without a kind are council districts and the like. */
const RANK: Record<string, number> = { megacity: 0, city: 0, town: 0, village: 1, hamlet: 2 };

const text = async (url: string) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.text();
};
/** Releases to try, newest first. Overture deletes old ones after about 60 days, so none is written down here. */
async function* releases() {
  const own = await text("https://stac.overturemaps.org/catalog.json").then((t) => (JSON.parse(t).links as { rel: string; href: string }[]).filter((l) => l.rel === "child").map((l) => /\d{4}-\d\d-\d\d\.\d+/.exec(l.href)?.[0]).filter((r) => r !== undefined), (): string[] => []);
  yield* [...own].sort().reverse();
  // a mirror of that catalog, for when it does not answer
  const other = /tiles\/(\d{4}-\d\d-\d\d\.\d+)\/divisions/.exec(await text("https://nlebovits.github.io/overture-portolan/divisions/division_area/collection.json"))?.[1];
  if (other && !own.includes(other)) yield other;
}
let file: Promise<PMTiles> | null = null;
const open = () => (file ??= (async () => {
  for await (const r of releases()) {
    const p = new PMTiles(`https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/${r}/divisions.pmtiles`);
    // a release can be listed before its tiles are up
    if (await p.getHeader().then(() => true, () => false)) return p;
  }
  throw new Error("No Overture release answered");
})().catch((e) => ((file = null), Promise.reject(e))));

const tiles = new Map<string, Promise<Tile>>();
/** Lets go of the map tiles read so far. */
export const forgetPlaces = () => tiles.clear();
function tile(x: number, y: number) {
  const key = `${x}/${y}`, had = tiles.get(key);
  if (had) return had;
  const t = pull(x, y);
  tiles.set(key, t);
  t.catch(() => tiles.delete(key));
  return t;
}
async function pull(x: number, y: number): Promise<Tile> {
  const got = await (await open()).getZxy(Z, x, y), out: Tile = { extent: 4096, areas: [], towns: [] };
  if (!got) return out;
  const { division_area: areas, division: points } = new VectorTile(new PbfReader(new Uint8Array(got.data))).layers;
  if (areas) out.extent = areas.extent;
  for (let i = 0; i < (areas?.length ?? 0); i++) {
    const f = areas!.feature(i), p = f.properties, kind = String(p.subtype);
    // "Unincorporated ..." is a county's leftover land, not a town
    if (!["region", "county", "locality"].includes(kind) || !p["@name"] || String(p["@name"]).startsWith("Unincorporated")) continue;
    out.areas.push({ kind, name: String(p["@name"]), id: String(p.division_id), box: f.bbox!() as Area["box"], rings: f.loadGeometry() });
  }
  for (let i = 0; i < (points?.length ?? 0); i++) {
    const f = points!.feature(i), p = f.properties, rank = RANK[String(p.class)], at = f.loadGeometry()[0]?.[0];
    if (p.subtype !== "locality" || rank === undefined || !at || !p["@name"]) continue;
    const [lon, lat] = back(x + at.x / points!.extent, y + at.y / points!.extent);
    out.towns.push({ name: String(p["@name"]), id: String(p.id), rank, lon, lat });
  }
  return out;
}

/** Degrees to tile columns and rows, and back. */
const ahead = ([lon, lat]: Spot): Spot => [((lon + 180) / 360) * N, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * N];
const back = (x: number, y: number): Spot => [(x / N) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / N))) * 180) / Math.PI];
function inside(a: Area, x: number, y: number) {
  if (x < a.box[0] || y < a.box[1] || x > a.box[2] || y > a.box[3]) return false;
  let is = false;
  for (const r of a.rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const p = r[i]!, q = r[j]!;
    if (p.y > y !== q.y > y && x < ((q.x - p.x) * (y - p.y)) / (q.y - p.y) + p.x) is = !is;
  }
  return is;
}
/** Miles east and north from one spot to another. */
const off = (a: Spot, b: Spot): Spot => [((b[0] - a[0]) * 111.2 * Math.cos((a[1] * Math.PI) / 180)) / MILE, ((b[1] - a[1]) * 111.2) / MILE];

/** The names for a fire, from the middles of its pixels. */
export async function place(spots: Spot[]): Promise<Place> {
  const lons = spots.map((s) => s[0]), lats = spots.map((s) => s[1]), up = (REACH * MILE) / 111.2, side = up / Math.cos((Math.max(...lats) * Math.PI) / 180);
  const [x0, y0] = ahead([Math.min(...lons) - side, Math.max(...lats) + up]).map(Math.floor) as Spot, [x1, y1] = ahead([Math.max(...lons) + side, Math.min(...lats) - up]).map(Math.floor) as Spot;
  const asks: Promise<Tile>[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) asks.push(tile(x, y));
  const towns = (await Promise.all(asks)).flatMap((t) => t.towns);

  /** How many of the fire's pixels are in each area, by kind. */
  const count = { region: new Map<string, number>(), county: new Map<string, number>(), locality: new Map<string, number>() } as Record<string, Map<string, number>>;
  for (const s of spots) {
    const [x, y] = ahead(s), t = await tile(Math.floor(x), Math.floor(y)), u = (x % 1) * t.extent, v = (y % 1) * t.extent;
    // one place can have several areas, its land and its waters
    const here = new Set(t.areas.filter((a) => inside(a, u, v)).map((a) => `${a.kind}|${a.name}`));
    for (const h of here) ((kind, name) => count[kind]!.set(name, (count[kind]!.get(name) ?? 0) + 1))(...(h.split("|") as [string, string]));
  }
  // a pixel is 2 km or wider, so a single one of several over a line does not say the fire crossed it
  const most = (kind: string) => [...count[kind]!].sort((a, b) => b[1] - a[1]).filter(([, n], i) => n > 1 || (i === 0 && (kind !== "locality" || spots.length < 4))).map(([name]) => name);

  const away = towns.map((t) => ({ ...t, ...spots.map((s) => off([t.lon, t.lat], s)).map(([east, north]) => ({ east, north, miles: Math.hypot(east, north) })).reduce((a, b) => (b.miles < a.miles ? b : a)) }));
  // within a mile of a pixel's middle is within the pixel
  const within = away.filter((t) => t.miles <= 1 && t.rank < 2).sort((a, b) => a.rank - b.rank || a.miles - b.miles).map((t) => t.name);
  // a well-known town a little farther off says more than a hamlet, but not one much farther off
  const cost = (t: (typeof away)[number]) => (t.miles + 2) * (1 + t.rank);
  const nearest = away.filter((t) => t.miles <= REACH).sort((a, b) => cost(a) - cost(b))[0];
  return { counties: most("county"), states: most("region"), towns: [...new Set([...most("locality"), ...within])], nearest: nearest ?? null };
}
