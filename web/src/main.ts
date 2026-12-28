import "maplibre-gl/dist/maplibre-gl.css";
import "./page.css";

import * as maplibregl from "maplibre-gl";
import mlWorker from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

import { against, dryness, early, forgetDry } from "./dry";
import { Crew } from "./crew";
import { dryChart } from "./drychart";
import { CORNERS, fosbergCanvas, KEY } from "./fosberg";
import { curve, area, cells, centers, type Fire, middle, outline, stateAt, Watch } from "./goes";
import type { Place } from "./place";
import { windAt } from "./wind";
import { cell, type WxAnswer, type WxAsk } from "./wx.worker";
import WxWorker from "./wx.worker.ts?worker";
import type { LandAnswer, LandAsk } from "./land.worker";
import LandWorker from "./land.worker.ts?worker";

maplibregl.setWorkerUrl(mlWorker);
const HOUR = 3_600_000, CLOSE = 7.5;
/** Hours on the clock, both ends counted: two days. */
const N = 49;
/** Milliseconds an hour: quicker over the country, slower beside a fire. */
const PACE = [300, 600] as const;
const $ = <T extends HTMLElement = HTMLElement>(q: string) => document.querySelector<T>(q)!;
const icon = (d: string) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const PLAY = icon('<path d="M7 5l12 7-12 7z" fill="currentColor"/>'), PAUSE = icon('<path d="M8 5v14M16 5v14"/>');

/** A day to show: 48 hours from t0. Today runs from 12 hours ago to 36 hours ahead. Hour `at` is now, or where a past day rests when nothing plays. */
type Day = { t0: number; at: number };
/** Days to look back at; the box holds all the fires each one is about, and `card` is about where the one the card opens on is, so its record can be read at once. */
const PAST: (Day & { name: string; card: [number, number]; box: [number, number, number, number] })[] = [
  { name: "Park Fire", t0: Date.UTC(2024, 6, 24, 18), at: 3, card: [-121.725, 40.02], box: [-122.08, 39.74, -121.5, 40.4] },
  { name: "Los Angeles", t0: Date.UTC(2025, 0, 7, 15), at: 3, card: [-118.35, 34.11], box: [-118.72, 33.98, -117.98, 34.36] },
];

document.body.insertAdjacentHTML("beforeend", `
  <div class="load"><i></i></div>
  <section id="main" class="card glass">
    <div class="name"><h1>Fire watch</h1><a href="https://github.com/kentstephen/noaa-goes-fire-watch-experiment" target="_blank" rel="noopener" title="Code on GitHub" aria-label="Code on GitHub"><svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg></a></div>
    <div class="seg" role="group" aria-label="Day"><button data-now>Today</button>${PAST.map((p, i) => `<button data-past="${i}">${p.name}</button>`).join("")}</div>
    <label class="line"><span class="lab">Any day</span><input type="date" min="2023-01-01"></label>
    <div class="key"><span>Fire weather on dry, burnable land</span><i></i><div class="ends nums"><span>0</span><span>20</span><span>40</span><span>60</span><span>80+</span></div><div class="ends"><span>calm or damp</span><span>dry and windy</span></div></div>
    <p class="fires" role="status"></p>
    <p class="err" role="status"></p>
  </section>
  <div id="right">
    <div class="tools"><button id="home" class="btn glass" title="Whole country (H)" aria-label="Whole country">${icon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>')}<kbd>H</kbd></button><button id="full" class="btn glass" title="Full screen (F)" aria-label="Full screen">${icon('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>')}<kbd>F</kbd></button></div>
    <section id="one" class="card glass" hidden>
      <div class="top"><div><h2></h2><p class="asof"></p></div><button id="replay" class="btn glass" title="Replay the day (Space)">Replay</button></div>
      <div class="ask"><span>Where is it?</span><b class="place"></b><small class="by"></small></div>
      <div class="ask"><span>What is it doing?</span><b class="grow"></b><small class="how"></small><small class="moved"></small></div>
      <div class="ask"><span>Where is the wind pushing it?</span><b class="push"></b><small class="blow"></small></div>
      <div class="ask aside"><span>Is it drier than usual there?</span><b class="dry" title="Water in large dead logs against the average for the date over every other year since 1991, estimated from weather records (gridMET)"></b><div id="logs"></div></div>
      <div class="sign"><svg width="30" height="20" fill="none" stroke="#ffe95c" aria-hidden="true"><path d="M3 4h12v5h9v8H3z" stroke-width="2"/></svg><span>Everywhere GOES has seen it burn in these ${N - 1} hours</span></div>
      <p class="note"><span>GOES pixels are 2 km wide or more, so this edge is rough.</span><span class="short">Rough edge: GOES pixels are 2 km or more.</span> Not for emergency decisions.</p>
    </section>
  </div>
  <section id="time" class="card glass">
    <button id="play" class="btn glass" title="Play (Space)" aria-label="Play">${PLAY}</button>
    <div class="clock"><b></b><span></span></div>
    <div class="rail"><input class="slide" type="range" min="0" max="${N - 1}" step="0.05" aria-label="Time"><em>now</em></div>
  </section>
  <div id="credit"><button id="about" aria-expanded="true" aria-controls="sources" aria-label="Data sources" title="Data sources">i</button><span id="sources"><span id="photo"></span>NOAA HRRR and GOES &middot; gridMET &middot; USGS NLCD &middot; Overture Maps &middot; &copy; CARTO &copy; OpenStreetMap contributors</span></div>`);
$("#about").onclick = () => $("#about").setAttribute("aria-expanded", String(!($("#sources").hidden = !$("#sources").hidden)));
if (innerWidth <= 660) $("#about").click();
$("#main .key i").style.background = KEY;

const BOUNDS: [number, number, number, number] = [-125, 24, -66.5, 50], padding = () => (innerWidth > 900 ? { left: 270, right: 20, top: 20, bottom: 70 } : 10);
const map = new maplibregl.Map({ container: "map", style: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json", bounds: BOUNDS, fitBoundsOptions: { padding: padding() }, attributionControl: false, hash: true, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0, renderWorldCopies: false });
map.touchZoomRotate.disableRotation();
map.keyboard.disableRotation();
new ResizeObserver(() => map.resize()).observe($("#map"));
const art = fosbergCanvas(), EMPTY = { type: "FeatureCollection" as const, features: [] };
const ready = new Promise<void>((ok) => map.once("load", () => {
  const label = map.getStyle().layers.find((l) => l.type === "symbol")?.id, YELLOW = "#ffe95c";
  map.addSource("fos", { type: "canvas", canvas: art.canvas, coordinates: CORNERS, animate: false });
  // under the water, so only land is painted
  map.addLayer({ id: "fos", type: "raster", source: "fos", paint: { "raster-fade-duration": 0, "raster-opacity": ["interpolate", ["linear"], ["zoom"], 6, 1, CLOSE, 0.6, CLOSE + 0.8, 0] } }, map.getLayer("water") ? "water" : label);
  for (const s of ["circles", "sofar", "front", "edge"]) map.addSource(s, { type: "geojson", data: EMPTY });
  // up close: the satellite's own pixels, dissolved
  const inn = (v: number) => ["interpolate", ["linear"], ["zoom"], CLOSE - 0.5, 0, CLOSE, v] as unknown as number;
  map.addLayer({ id: "sofar", type: "fill", source: "sofar", minzoom: CLOSE - 0.5, paint: { "fill-color": YELLOW, "fill-opacity": inn(0.16), "fill-antialias": false } }, label);
  // while the day is replayed: how far it had come, inside the whole outline
  map.addLayer({ id: "front", type: "line", source: "front", minzoom: CLOSE - 0.5, layout: { "line-join": "round" }, paint: { "line-color": YELLOW, "line-width": 1.2, "line-opacity": inn(0.75) } }, label);
  map.addLayer({ id: "edge", type: "line", source: "edge", minzoom: CLOSE - 0.5, layout: { "line-join": "round" }, paint: { "line-color": YELLOW, "line-width": ["case", ["get", "main"], 3, 1.4], "line-opacity": inn(1) } }, label);
  // far out: a circle by heat
  map.addLayer({ id: "circles", type: "circle", source: "circles", maxzoom: CLOSE, paint: { "circle-color": "#ffffff", "circle-opacity": ["interpolate", ["linear"], ["zoom"], CLOSE - 0.5, 0.16, CLOSE, 0], "circle-radius": ["get", "r"], "circle-stroke-color": YELLOW, "circle-stroke-width": 1.7, "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], CLOSE - 0.5, ["+", 0.4, ["*", 0.6, ["get", "on"]]], CLOSE, 0] } });
  ok();
}));

const crew = new Crew<WxAsk, WxAnswer>(() => new WxWorker(), 3);

/** What the ground adds on the day shown: drought and what can burn. Land cover comes first and the clock starts on it; drought
 * takes longer and is blended in when it lands. */
let lands: Worker | null = null;
let under: { day: number; tex: WebGLTexture; was: WebGLTexture | null; from: number } | null = null;
const landed = ({ data: a }: MessageEvent<LandAnswer>) => {
  if (a.id !== turn) return;
  if (a.done) lands?.terminate(), (lands = null);
  if (under?.was) art.drop(under.was);
  under = { day: a.done && !a.errors.length ? dayOf() : -1, tex: art.texture(a.grid), was: under?.tex ?? null, from: performance.now() };
  if (under.was) requestAnimationFrame(blend);
  if (a.errors.length) say("land", a.errors.join(" "));
  void show();
};
const mixed = () => (under?.was ? Math.min(1, (performance.now() - under.from) / 900) : 1);
function blend() {
  if (!under?.was) return;
  if (mixed() < 1) requestAnimationFrame(blend);
  else art.drop(under.was), (under.was = null);
  void show();
}
const dayOf = () => Math.floor(day.t0 / (24 * HOUR));
function ground(first?: Promise<unknown>) {
  if (under?.day === dayOf()) return;
  lands?.terminate();
  lands = new LandWorker();
  lands.onmessage = landed;
  if (under) for (const t of [under.tex, under.was]) t && art.drop(t);
  under = null;
  lands.postMessage({ id: turn, t: day.t0, small: innerWidth <= 660, wait: !!first } satisfies LandAsk);
  const w = lands;
  void first?.then(() => w.postMessage({ go: true } satisfies LandAsk));
}

type Frame = { tex: WebGLTexture; wind: Int8Array };
let day: Day = { t0: 0, at: 0 }, live = true, turn = 0, pos = 0, playing = false, end = 0;
let frames: (Frame | null)[] = [], watch = new Watch(0, 0, () => {});
const errors = new Map<string, string>(), missing = new Set<number>();
const say = (k: string, m = "") => {
  m ? errors.set(k, m) : errors.delete(k);
  $(".err").textContent = [...errors.values()].join(" ");
};
const time = (p = pos) => day.t0 + p * HOUR;
/** The hour the close-up replay is at, or null when the picture is showing. */
let reel: number | null = null;
/** The time fires are shown for. Far out it is the clock's, never past what GOES has seen; up close the replay's, else the latest. */
const seen = () => (near() ? (reel === null ? end : Math.min(end, time(reel))) : live && time() > end - HOUR ? end : Math.min(time(), end));
const upTo = () => (live && seen() === end ? clockText(end, { hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : clockText(Math.round(seen() / HOUR) * HOUR));
const near = () => map.getZoom() >= CLOSE - 0.25;

/** Hours that are enough to replay a day up close; the ones between are blended. */
const EVERY = () => (phone() ? 4 : 3), key = (k: number) => k === latest() || (k < latest() && k % EVERY() === 0);
/** What is read up close: those, and the next few on the clock, so it starts at once on the way out. */
const soonest = (k: number) => key(k) || (k >= pos - 1 && k <= pos + 4);
/** Where the next hour to read up close is in the list: the latest, for the card, then the replay's in order, then the others. */
function next(todo: number[]) {
  const at = todo.indexOf(latest()), first = Math.min(...todo.filter(key));
  return at >= 0 ? at : Number.isFinite(first) ? todo.indexOf(first) : todo.findIndex(soonest);
}
/** Where the next hour to read far out is in the list: every third or fourth hour first, so the clock can play the whole day by blending, then the ones between; always the soonest to come up. */
function ahead(todo: number[]) {
  const rank = (k: number) => (k === N - 1 || k % EVERY() === 0 ? 0 : N) + ((k - Math.floor(pos) + N) % N);
  return todo.reduce((b, k, i) => (rank(k) < rank(todo[b]!) ? i : b), 0);
}
/** How far ahead the weather is in, counting gaps short enough to blend over. */
function edge() {
  const has = (k: number) => k >= N || frames[k] || missing.has(k);
  let e = Math.floor(pos + 1e-6);
  for (let k = e + 1; k <= e + EVERY() && k < N; k++) if (has(k)) e = k;
  return e >= N - 1 ? Infinity : e;
}
/** Loads waiting for the map to go back out. */
let waits: (() => void)[] = [];
/** The hours to read, in order. On a phone every second one; the clock glides across the gaps. */
function wanted(hours: number[]) {
  const all = [...new Set(hours)].filter((k) => !frames[k]), keep = (k: number) => !phone() || k % 2 === 0 || k === day.at || k === latest();
  for (const k of all) if (!keep(k)) missing.add(k);
  return all.filter(keep);
}
async function fill(n: number, todo: number[]) {
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (todo.length && n === turn) {
      await fires;
      if (n !== turn || !todo.length) return;
      const i = near() ? next(todo) : ahead(todo);
      if (i < 0) {
        await new Promise<void>((ok) => waits.push(ok));
        continue;
      }
      const k = todo.splice(i, 1)[0]!;
      const a = await crew.ask({ valid: time(k) });
      if (n !== turn) return;
      if ("error" in a) missing.add(k), say("wx", `Some fire weather did not load: ${a.error}.`);
      else frames[k] = { tex: art.texture(a.grid), wind: a.wind };
      progress();
      void show();
    }
  }));
}
function progress() {
  const done = frames.filter(Boolean).length + missing.size;
  $(".load").classList.toggle("on", done < N && !near());
  $(".load i").style.width = `${(100 * (done + 0.4)) / N}%`;
}
/** What the weather and the ground wait for: the fires come first. */
let fires: Promise<unknown> = Promise.resolve();
/** Reads the scans: every hour for the country; for a place, the satellite in charge of it before anything else, then its half hours. */
function scans(lon?: number) {
  const w = watch, bad = () => w === watch && say("goes", "Some GOES scans did not load.");
  const get = (sat: number, every: number) => w.load(sat, every, seen()).then(() => w.failed && bad(), bad);
  if (lon !== undefined) {
    const sat = +(lon > -105);
    fires = w.ahead(lon, bad).then(() => w.failed && bad());
    return void fires.then(() => w === watch && (near() && void get(sat, 30), void get(1 - sat, 60)));
  }
  // far out, a scan from each satellite puts fires on the map; not forever, if one does not answer
  fires = Promise.race([w.some, new Promise((ok) => setTimeout(ok, 4000))]);
  void get(0, 60);
  void get(1, 60);
}

/** The last hour that is not still to come. */
const latest = () => Math.min(N - 1, Math.max(0, Math.floor((end - day.t0) / HOUR)));
/** Loaded steps on both sides of an hour. */
function sides(pos: number): [Frame, Frame, number] | null {
  let a = Math.min(N - 1, Math.floor(pos + 1e-6)), b = Math.min(N - 1, a + 1);
  while (a > 0 && !frames[a]) a--;
  while (b < N - 1 && !frames[b]) b++;
  const f = frames[a], g = frames[b];
  return f && g ? [f, g, b > a ? (pos - a) / (b - a) : 0] : f || g ? [(f ?? g)!, (f ?? g)!, 0] : null;
}
const line = (rings: [number, number][][], main: boolean) => ({ type: "Feature" as const, properties: { main }, geometry: { type: "MultiLineString" as const, coordinates: rings } });
let drawn = "", circles: Fire[] = [];
async function show() {
  clock();
  const s = sides(near() && reel !== null ? reel : pos);
  await ready;
  if (s && under) art.draw(s[0].tex, s[1].tex, s[2], under.was ?? under.tex, under.tex, mixed());
  else art.clear();
  const src = map.getSource("fos") as maplibregl.CanvasSource;
  src.play();
  src.pause();
  map.triggerRepaint();
  drawFires();
}
/**
 * Fires for the clock, redone when it passes a half hour, when scans come in, or on crossing between far and close. Every
 * fire of the two days is on the map the whole time. Far out it swells with its heat, small and faint before and
 * after; up close it is one still outline of everywhere it has burned, which the replay fills in, and the card says the rest.
 */
/** Whether hourly scans of the place looked at are still coming in. */
const partly = () => watch.waitingTo(map.getCenter().lng, end);
/** Whether outlines are on the map. */
let outlined = false, edged = "";
/** The fires as the hourly scans had them, kept while more come in or the replay runs. */
let kept: { version: number; fires: Fire[] } | null = null;
function drawFires() {
  // settled first, so what is drawn is for the right side of the crossing
  rest();
  const t = Math.floor(seen() / (HOUR / 2)) * (HOUR / 2) + (seen() === end ? HOUR / 2 : 0), f = pick(), key = `${turn} ${t} ${watch.version} ${near()} ${f?.lon} ${N} ${reel === null} ${flying}`;
  if (key !== drawn) {
    drawn = key;
    const set = (id: string, features: object[]) => (map.getSource(id) as maplibregl.GeoJSONSource).setData({ type: "FeatureCollection", features } as never);
    circles = together();
    const now = circles.map((x) => stateAt(x, t));
    if (near()) {
      outlined = true;
      // the whole outline stays put; only what is inside it moves with the replay
      // and it comes in one piece, once every hour's scan is in, never bit by bit
      const all = !partly();
      // the half-hour scans that come after are added in one step, once they are all in and the replay is over
      if (reel === null && !watch.waiting(map.getCenter().lng)) kept = null;
      else if (all) kept ??= { version: watch.version, fires: circles };
      const whose = kept?.fires ?? (all ? circles : []), whole = `${turn} ${kept?.version ?? watch.version} ${flying} ${f?.lon} ${all}`;
      if (whole !== edged) {
        edged = whole;
        // one fire is drawn heavier only once the map has landed, or it would jump from fire to fire on the way
        const lead = flying || !f ? undefined : whose.find((x) => x === f || [...f.px].some((k) => x.px.has(k)));
        set("edge", whose.map((x) => line(outline(x.px), x === lead)));
      }
      const px = whose.map((x) => (reel === null ? x.px : new Set(x.seen.filter((q) => q.t <= t).flatMap((q) => q.px))));
      set("front", reel === null ? [] : px.filter((p) => p.size).map((p) => line(outline(p), false)));
      set("sofar", [{ type: "Feature", properties: {}, geometry: { type: "MultiPolygon", coordinates: cells(new Set(px.flatMap((q) => [...q]))) } }]);
    }
    const n = now.filter((s) => s.burning).length, read = watch.scans[0].length + watch.scans[1].length;
    $(".fires").innerHTML = !read ? "Reading GOES" : circles.length ? `<b>${n}</b> burning at ${upTo()}, of <b>${circles.length}</b> GOES flagged as fire ${live ? "since " + clockText(watch.from) : `in these ${N - 1} hours`}` : "GOES sees no fires in these hours";
  }
  drawCircles();
  // the card always tells the latest, also while the day is replayed
  tell(near() ? end + HOUR / 2 : t, flying ? undefined : f);
  showGround();
}

/** The circles far out, sized anew for every frame of the clock. */
let sizes: { key: string; at: ReturnType<typeof curve>[] } = { key: "", at: [] }, sized = "";
function drawCircles() {
  if (near()) return;
  const key = `${turn} ${watch.version} ${N}`, t = seen(), now = `${key} ${t}`;
  if (now === sized) return;
  sized = now;
  if (sizes.key !== key) sizes = { key, at: circles.map((x) => curve(x, watch.from, end)) };
  (map.getSource("circles") as maplibregl.GeoJSONSource).setData({ type: "FeatureCollection", features: circles.map((x, i) => ({ type: "Feature", properties: { i, ...sizes.at[i]!(t) }, geometry: { type: "Point", coordinates: [x.lon, x.lat] } })) });
}

const clockText = (t: number, o: Intl.DateTimeFormatOptions = { hour: "numeric", timeZoneName: "short" }) => new Date(t).toLocaleString("en-US", { timeZone: "America/New_York", ...o });
function clock() {
  const t = Math.round(time() / HOUR) * HOUR, ahead = pos - day.at;
  $(".clock b").textContent = clockText(t);
  $(".clock span").textContent = live ? (Math.abs(pos - day.at) < 0.5 ? "Now" : `${clockText(t, { weekday: "short", month: "short", day: "numeric" })}${ahead > 0 ? ", forecast" : ""}`) : clockText(t, { month: "short", day: "numeric", year: "numeric" });
  $<HTMLInputElement>(".slide").value = String(pos);
  $(".rail").style.setProperty("--at", `calc(7px + (100% - 14px) * ${pos / (N - 1)})`);
}

const WAYS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
const way = (x: number, y: number) => WAYS[Math.round((Math.atan2(x, y) * 4) / Math.PI + 8) % 8]!;
/** The fire clicked, by one of its pixels, since fires are regrouped as scans come in. */
let chosen: number | null = null;
/** On a phone the card lies along the bottom. */
const phone = () => innerWidth <= 660;
/** What the cards cover on each side of the map up close; a fire is shown in what is left. */
const covered = () => (phone() ? { left: 14, right: 14, top: 62, bottom: 284 } : { left: innerWidth > 900 ? 274 : 20, right: 290, top: 24, bottom: 44 });
/** How far the middle of the open part is from the middle of the window. */
const shift = (): [number, number] => (({ left, right, top, bottom }) => [(left - right) / 2, (top - bottom) / 2])(covered());
/** On the way to a fire or back out. The card waits for the landing, or it would tell of each fire passed on the way. */
let flying = false, trip = 0;
/** Leaving one day's fire for another: no picture is read for the place being left. */
let leaving = false;
function fly(go: () => void) {
  trip++;
  // a flight still under way ends first, so its end is not taken for this one's
  map.stop();
  flying = true;
  $("#one").hidden = true;
  go();
}
/** Flies to a fire so that its whole outline is there on landing: on a slow line the map stays far out, with its fires, until the scans
 * are nearly in. Dragging, zooming or going elsewhere calls it off. */
async function flyTo(lon: number, ms: number, go: () => void) {
  const mine = ++trip;
  if (!near()) await watch.within(lon, ms - 700);
  if (mine === trip) fly(go);
}
/** The fire the card is about: the one clicked while it is in view, else the one nearest the middle. */
function pick() {
  if (!near()) return undefined;
  const c = map.unproject([innerWidth / 2 + shift()[0], innerHeight / 2 + shift()[1]]), b = map.getBounds(), far = (f: Fire) => Math.hypot((f.lon - c.lng) * Math.cos((c.lat * Math.PI) / 180), f.lat - c.lat);
  const all = together().filter((f) => b.contains([f.lon, f.lat]));
  return all.find((f) => chosen !== null && f.px.has(chosen)) ?? all.sort((p, q) => far(p) - far(q))[0];
}
/** Up close, the ground as it looked the whole year before, so a burn shown here is not already in the picture. The newest open mosaic is 2025's. */
let photo: Promise<ReturnType<typeof import("./ground").ground>> | null = null;
/**
 * Up close the whole outline is there from the start, and the day is replayed once inside it: the burned part fills in, with fire
 * weather, on the dark map, while the picture loads out of sight and the card fills in. Then the picture lands and stays. The
 * clock plays only far out.
 */
let close = false, started = 0, reelBeat = 0, held = false;
/** Pauses the replay where it is, or lets it go on. */
function hush(on: boolean) {
  held = on;
  if (on) $("#replay").textContent = "Paused";
}
const STILL = ["interpolate", ["linear"], ["zoom"], 6, 1, CLOSE, 0.6, CLOSE + 0.8, 0], MOVING = ["interpolate", ["linear"], ["zoom"], 6, 1, 9.5, 0.75];
/** The fill of the burned part, fading in on the way close. */
const filled = (v: number) => ["interpolate", ["linear"], ["zoom"], CLOSE - 0.5, 0, CLOSE, v];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
function rest() {
  if (near() === close) return;
  close = !close;
  if (close) play(false), replay();
  else land(), start();
}
/** Starts the clock by itself, and notes when, so a Space pressed at that same moment does not stop it. */
function start() {
  if (!playing) started = performance.now();
  play(true);
}
/** Ends the replay: the picture, and the outline filled in. */
function land() {
  cancelAnimationFrame(reelBeat);
  reel = null;
  held = false;
  $("#replay").textContent = "Replay";
  map.setPaintProperty("fos", "raster-opacity", STILL as never);
  map.setPaintProperty("sofar", "fill-opacity", filled(0.16) as never);
  void show();
}
function replay() {
  if (calm.matches) return land();
  cancelAnimationFrame(reelBeat);
  reel = 0;
  held = false;
  kept = null;
  map.setPaintProperty("fos", "raster-opacity", MOVING as never);
  map.setPaintProperty("sofar", "fill-opacity", filled(0.34) as never);
  const pace = Math.min(300, 4500 / Math.max(1, latest())), n = turn;
  let was = 0, stuck = 0;
  /** Whether the weather and the scans the replay needs next are in; it runs while the rest of the day loads. */
  const has = (p: number) => {
    const to = Math.min(latest(), (Math.floor(p / EVERY()) + 1) * EVERY());
    return frames.every((f, k) => k > to || !key(k) || f || missing.has(k)) && !partly();
  };
  const step = (now: number) => {
    if (n !== turn || reel === null) return;
    reelBeat = requestAnimationFrame(step);
    if (held) return void (was = 0);
    const dt = was ? Math.max(0, Math.min(100, now - was)) : 0;
    was = now;
    if (map.isMoving() && reel === 0) return void ($("#replay").textContent = "Replaying");
    if (!has(reel)) {
      $("#replay").textContent = "Loading";
      // not forever: after 20 seconds without the next hour the picture lands anyway
      if ((stuck += dt) > 20_000) land();
      return;
    }
    stuck = 0;
    reel += dt / pace;
    if (reel >= latest()) return land();
    $("#replay").textContent = clockText(Math.round(time(reel) / HOUR) * HOUR);
    void show();
  };
  reelBeat = requestAnimationFrame(step);
  void show();
}
let shownYear: number | null = null, shownPhoto = false;
const names = new Map<string, unknown>();
function showGround() {
  rest();
  const y = near() ? Math.min(2025, Math.max(2022, new Date(day.t0).getUTCFullYear() - 1)) : null, on = !!y && reel === null;
  const want = leaving ? null : y;
  if (want || photo) (photo ??= import("./ground").then((g) => g.ground(map, "sofar"))).then((g) => g.show(want, on)).catch(() => ((photo = null), say("ground", "The satellite picture did not load.")));
  if (y === shownYear && on === shownPhoto) return;
  [shownYear, shownPhoto] = [y, on];
  document.body.classList.toggle("close", !!y);
  document.body.classList.toggle("photo", on);
  // place names are dim gray for the dark map; over the picture they need to be light
  for (const l of map.getStyle().layers) if (l.type === "symbol") {
    if (!names.has(l.id)) names.set(l.id, map.getPaintProperty(l.id, "text-color"));
    map.setPaintProperty(l.id, "text-color", on ? "#e6e9ec" : (names.get(l.id) as string));
  }
  $("#photo").textContent = on ? `Ground: how it looked in ${y}. Sentinel-2 mosaic by Earth Genome, CC BY 4.0. ` : "";
}
/** How dry the fire's place was on the day before the first hour, so nothing from the fire is in it. Asked once a fire has stayed on the card a moment. */
let dryFor = "", dryWait = 0, dryPx = new Set<number>();
/** Whether the record of the fire flown to was asked for at the click, so its shifting middle need not be asked for again. */
let asked = false;
function tellDry(f: Fire) {
  const key = `${turn} ${f.lon.toFixed(2)} ${f.lat.toFixed(2)}`, put = (a: string) => (($(".dry").textContent = a), dryChart($("#logs"), []));
  // one answer a fire: its middle still shifts a little as half-hour scans come in, and the number must not
  if (key === dryFor || (dryFor.startsWith(`${turn} `) && [...f.px].some((k) => dryPx.has(k)))) return;
  clearTimeout(dryWait);
  put("Reading the record");
  // until every hour's scan is in the middle is still moving too much
  if (watch.waitingTo(f.lon, end)) return void ((dryFor = ""), asked || early(f.lon, f.lat));
  [dryFor, dryPx] = [key, new Set(f.px)];
  dryWait = window.setTimeout(() => dryness(f.lon, f.lat, day.t0).then((d) => {
    if (key !== dryFor) return;
    if (!d) return put("No record outside the lower 48");
    const { less, words } = against(d.at(-1)!);
    put(`${less >= 10 ? "Yes" : less >= 5 ? "A little" : "No"}, ${words} for this time of year`);
    dryChart($("#logs"), d, live ? "now" : "then");
  }).catch(() => key === dryFor && put("The weather record did not load")), 250);
}
/** "A", "A and B", "A, B and C". */
const list = (a: string[]) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`);
function placeWords({ counties, states, towns, nearest }: Place): [string, string] {
  const some = counties.slice(0, 3), more = counties.length - some.length, same = some.length > 1 && some.every((c) => c.endsWith(" County"));
  const names = more ? [...some, `${more} more`] : same ? some.map((c) => c.slice(0, -7)) : some, title = list(names) + (same && !more ? " Counties" : "");
  const miles = nearest && Math.round(nearest.miles);
  const by = towns.length ? `In or near ${list(towns.slice(0, 3))}.` : !nearest ? "No town within 20 miles." : miles! < 2 ? `Next to ${nearest.name}.` : `About ${miles} miles ${way(nearest.east, nearest.north)} of ${nearest.name}.`;
  return title ? [title, `${states.length ? `${list(states)}. ` : ""}${by}`] : [states.length ? list(states) : "Outside any county", by];
}
/** The names of where it is, worked out again as scans add pixels, so a fire that crosses a county line says so. */
let placeFor = "", placeFire = new Set<number>(), placeWait = 0;
function tellPlace(f: Fire) {
  const key = `${turn} ${Math.min(...f.px)} ${f.px.size}`, put = (a: string, b = "") => (($(".place").textContent = a), ($(".by").textContent = b));
  if (key === placeFor) return;
  // the same fire with more pixels keeps its name until the new one is in
  const same = placeFor.startsWith(`${turn} `) && [...placeFire].some((k) => f.px.has(k));
  [placeFor, placeFire] = [key, new Set(f.px)];
  if (!same) put("Finding the place");
  clearTimeout(placeWait);
  placeWait = window.setTimeout(() => import("./place").then((m) => m.place(centers(f.px))).then((p) => key === placeFor && put(...placeWords(p)))
    .catch(() => key === placeFor && put("Could not look it up", "The place names did not load.")), same ? 100 : 300);
}
/** What became of it over the two days, and how it stands at the latest look, in words. */
let told = "";
function tell(t: number, f: Fire | undefined) {
  $("#one").hidden = !f;
  if (!f) return;
  tellPlace(f);
  tellDry(f);
  const sd = sides(latest()), v = sd && windAt(sd[sd[2] < 0.5 ? 0 : 1].wind, f.lon, f.lat), mph = v ? Math.hypot(...v) * 2.237 : 0, partial = watch.waiting(f.lon) && watch.waitingTo(f.lon, end), key = `${drawn} ${f.lon} ${chosen} ${partial} ${v?.map((x) => x.toFixed(1))}`;
  if (key === told) return;
  told = key;
  $("#one h2").textContent = chosen !== null && f.px.has(chosen) ? "This fire" : "The fire nearest the center";
  $(".asof").textContent = `As of ${live ? clockText(end, { hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : clockText(end)}, ${clockText(end, { month: "long", day: "numeric", ...(live ? {} : { year: "numeric" }) })}`;
  const date = (x: number) => clockText(x, { month: "long", day: "numeric" }), hm = (x: number) => clockText(x, { hour: "numeric", minute: "2-digit", timeZoneName: "short" }) + (date(x) === date(end) ? "" : ` on ${date(x)}`), first = f.seen[0]!.t, s = stateAt(f, t);
  const back = Math.min(6, Math.floor((t - first) / HOUR)), was = stateAt(f, t - back * HOUR), x = area(s.px) / area(was.px), ago = back === 1 ? "an hour ago" : `${back} hours ago`;
  // with scans still missing, any answer could be wrong
  const [word, how] = partial ? ["Reading the scans", ""]
    : !s.burning ? ["Not seen right now", `GOES last saw it at ${hm(s.u)}. It may have stopped, or cloud or smoke may be hiding it.`]
    : back < 1 ? ["Just started", ""]
    : s.px.size - was.px.size >= 2 && x >= 1.3 ? ["Growing", `More of it is burning than ${ago}.`]
    : was.px.size - s.px.size >= 2 && x <= 0.75 ? ["Quieter", `Less of it is burning than ${ago}.`]
    : ["Holding", `About as much is burning as ${ago}.`];
  $(".grow").textContent = word;
  $(".how").textContent = how;
  // from what the first hour of scans saw to everywhere seen by now; less than two pixels is not a move GOES can tell
  const start = new Set(f.seen.filter((q) => q.t <= first + HOUR).flatMap((q) => q.px)), [A, B] = [start, f.px].map((k) => Math.max(1, Math.round(area(k) * 0.386))) as [number, number], n = (k: number) => k.toLocaleString("en-US");
  const [p, q] = [middle(start), middle(f.px)], east = (q[0] - p[0]) * 111.2 * Math.cos((q[1] * Math.PI) / 180), north = (q[1] - p[1]) * 111.2;
  const since = first < watch.from + HOUR ? `Already burning at ${hm(first)}, when this view begins.` : `First seen at ${hm(first)}.`;
  $(".moved").textContent = partial ? "" : `${since} ${f.px.size - start.size >= 2 ? `It has spread from ${n(A)} to ${n(B)} square miles${Math.hypot(east, north) >= 4 ? `, mostly to the ${way(east, north)}` : ""}.` : `It covers about ${n(B)} square miles and has hardly spread.`}`;
  $(".push").innerHTML = !v ? "Reading the wind" : mph < 4 ? "Nowhere much" : `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="transform: rotate(${Math.round((Math.atan2(v[0], v[1]) * 180) / Math.PI)}deg)"><path d="M12 21V4M5 11l7-7 7 7"/></svg>To the ${way(v[0], v[1])}`;
  $(".blow").textContent = !v ? "" : `${mph < 4 ? "Light wind" : `Wind from the ${way(-v[0], -v[1])}`}, ${Math.round(mph)} mph`;
}
let whole: { key: string; fires: Fire[] } = { key: "", fires: [] };
/** All fires of the stretch, only where the weather map reaches: the lower 48 and the edges of Canada and Mexico. */
const together = () => {
  const key = `${turn} ${watch.version}`, inside = (f: Fire) => (([c, r]) => c >= 0 && r >= 0 && c < 1799 && r < 1059)(cell(f.lon, f.lat));
  return (whole.key === key ? whole : (whole = { key, fires: watch.fires().filter(inside) })).fires;
};

let last = 0, beat = 0;
function tick(now: number) {
  if (!playing) return;
  // a frame's time can be a little before the moment play was pressed, and the clock must never go below the first hour
  beat = requestAnimationFrame(tick);
  const dt = Math.max(0, Math.min(100, now - last));
  last = now;
  if (under && frames.some(Boolean)) {
    // near the end of what is loaded it slows down, but it never stops for an hour that is not in
    pos += (dt / PACE[near() ? 1 : 0]) * Math.max(0.2, Math.min(1, (edge() - pos) / 2));
    // round and round, with no rest at the end
    if (pos >= N - 1) pos %= N - 1;
  } else return void ($(".clock span").textContent = "Loading");
  void show();
}
function play(on: boolean) {
  if (on && near()) return;
  if (on && !playing) {
    if (pos >= N - 1) pos = 0;
    last = performance.now();
    cancelAnimationFrame(beat);
    beat = requestAnimationFrame(tick);
  }
  playing = on;
  $("#play").innerHTML = on ? PAUSE : PLAY;
  $("#play").setAttribute("aria-label", on ? "Pause" : "Play");
}

function go(d: Day, now = false, card?: [number, number]) {
  turn++;
  // a new day up close is replayed too
  close = held = false;
  reel = null;
  kept = null;
  // everything read for the last day goes before anything is read for this one
  watch.stop();
  crew.end();
  frames.forEach((f) => f && art.drop(f.tex));
  clearTimeout(dryWait);
  dryFor = "";
  forgetDry();
  if (placeFor) void import("./place").then((m) => m.forgetPlaces());
  leaving = flying && near();
  void photo?.then((g) => g.drop());
  missing.clear();
  chosen = null;
  errors.clear();
  say("");
  [day, live, pos, frames] = [d, now, calm.matches ? d.at : 0, Array(N).fill(null)];
  end = now ? Date.now() : Math.min(Date.now(), d.t0 + (N - 1) * HOUR);
  watch = new Watch(d.t0 - 3 * HOUR, end, () => drawFiresSoon());
  $<HTMLInputElement>("input[type=date]").value = new Date(time()).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  document.querySelectorAll<HTMLElement>("[data-past]").forEach((b) => b.setAttribute("aria-pressed", String(!now && PAST[+b.dataset.past!]!.t0 === d.t0)));
  $("[data-now]").setAttribute("aria-pressed", String(now));
  span();
  const hours = wanted([d.at, latest(), ...Array.from({ length: N }, (_, i) => (d.at + i) % N)]);
  waits.splice(0).forEach((ok) => ok());
  progress();
  // the card's record and the drought come from one server; the card goes first
  asked = !!card;
  scans(card?.[0]);
  const n = turn, record = card && early(...card);
  void fires.then(() => n === turn && ground(record));
  void fill(turn, hours);
  void show();
  play(!calm.matches);
}
/** Fits the bar and the words to the hours shown. */
function span() {
  $<HTMLInputElement>(".slide").max = String(N - 1);
  $(".rail em").hidden = !live;
  $(".rail em").style.left = `calc(7px + (100% - 14px) * ${day.at / (N - 1)})`;
}
let soon = 0;
const drawFiresSoon = () => {
  if (!soon) soon = window.setTimeout(() => ((soon = 0), void ready.then(drawFires)), 150);
};
const today = () => go({ t0: Math.floor(Date.now() / HOUR) * HOUR - 12 * HOUR, at: 12 }, true);

/** Whether the pointer is on a fire. */
let over = false;
/** The corners of a fire's pixels, worked out once. */
const shapes = new WeakMap<Fire, ReturnType<typeof cells>>();
const shape = (f: Fire) => shapes.get(f) ?? (shapes.set(f, cells(f.px)), shapes.get(f)!);
/** The fire at a place on the screen, from where the fires are and not from what is drawn. `room` is how many pixels beside a circle still count. */
function hit(p: maplibregl.Point, room = 5): Fire | undefined {
  if (near()) return (({ lng, lat }) => circles.find((f) => shape(f).some(([q]) => inside(q!, lng, lat))))(map.unproject(p));
  let best: Fire | undefined, least = Infinity;
  circles.forEach((f, i) => {
    const q = map.project([f.lon, f.lat]), d = Math.hypot(q.x - p.x, q.y - p.y) - (sizes.at[i]?.(seen()).r ?? 3);
    if (d <= room && d < least) [best, least] = [f, d];
  });
  return best;
}
map.on("click", (e) => {
  const f = hit(e.point, over ? 9 : 5);
  if (!f) return;
  chosen = f.px.values().next().value!;
  if (near()) drawFires();
  else (asked = true), scans(f.lon), void early(f.lon, f.lat), void flyTo(f.lon, 2200, () => map.flyTo({ center: [f.lon, f.lat], zoom: 9.6, offset: shift(), duration: 2200 }));
});
/** Whether a place is in a four-sided pixel. */
const inside = (q: [number, number][], x: number, y: number) => {
  const side = [0, 1, 2, 3].map((i) => Math.sign((q[i + 1]![0] - q[i]![0]) * (y - q[i]![1]) - (q[i + 1]![1] - q[i]![1]) * (x - q[i]![0])));
  return side.every((v) => v >= 0) || side.every((v) => v <= 0);
};
/** The cursor is set by class: the picture's layers write one of their own on the map, and the two would take turns. Leaving a
 * fire takes a little more than entering it, so it holds still at the edge. */
const cursor = (name: string, on: boolean) => $("#map").classList.toggle(name, on);
map.on("mousemove", (e) => {
  if (!map.isMoving()) cursor("over", (over = !!hit(e.point, over ? 9 : 5)));
});
map.on("movestart", () => cursor("over", (over = false)));
map.on("dragstart", () => (cursor("drag", true), (asked = false), trip++));
map.on("wheel", () => trip++);
map.on("touchstart", () => trip++);
map.on("dragend", () => cursor("drag", false));
map.on("moveend", () => {
  flying = leaving = false;
  if (near()) scans(map.getCenter().lng);
  drawFiresSoon();
});
const full = () => (document.fullscreenElement ? void document.exitFullscreen() : void document.documentElement.requestFullscreen());
const home = () => {
  fly(() => map.fitBounds(BOUNDS, { padding: padding(), duration: 1600 }));
  if (!near()) start();
};
// crossing between far and close shows at once, not when the flight ends
map.on("zoom", () => {
  // out of sight by now; cleared so it is not there for a moment on the way back in
  if (outlined && map.getZoom() < CLOSE - 0.5) {
    outlined = false;
    drawn = edged = "";
    for (const id of ["edge", "front", "sofar"]) (map.getSource(id) as maplibregl.GeoJSONSource).setData(EMPTY);
  }
  if (near() !== close) drawFiresSoon(), progress();
  if (!near()) waits.splice(0).forEach((ok) => ok());
});
$("#full").onclick = full;
$("#home").onclick = home;
$("#play").onclick = () => play(!playing);
$("#replay").onclick = () => (reel === null ? replay() : hush(!held));
$("[data-now]").onclick = () => (home(), today());
for (const b of document.querySelectorAll<HTMLElement>("[data-past]")) b.onclick = () => {
  const p = PAST[+b.dataset.past!]!;
  // from one fire to another there is nothing to wait over
  if (near()) fly(() => map.fitBounds(p.box, { padding: covered(), duration: 2400 })), go(p, false, p.card);
  else go(p, false, p.card), void flyTo(p.card[0], 2400, () => map.fitBounds(p.box, { padding: covered(), duration: 2400 }));
};
$<HTMLInputElement>(".slide").oninput = (e) => {
  play(false);
  pos = +(e.target as HTMLInputElement).value;
  void show();
};
// a picked day runs from 13:00 UTC (8 AM EST, 9 AM EDT)
$<HTMLInputElement>("input[type=date]").onchange = (e) => {
  const v = (e.target as HTMLInputElement).value, t0 = Date.parse(`${v}T13:00:00Z`);
  (e.target as HTMLInputElement).blur();
  if (v) t0 + 24 * HOUR > Date.now() ? today() : go({ t0, at: 6 });
};
addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).matches("input[type=date]") || e.metaKey || e.ctrlKey) return;
  if (e.key === "f") full();
  if (e.key === "h") home();
});
// Space always plays and pauses, wherever the last click was; Enter still presses a button reached by Tab
for (const type of ["keydown", "keyup"] as const) addEventListener(type, (e) => {
  if (e.key !== " " || (e.target as HTMLElement).matches("input[type=date]")) return;
  e.preventDefault();
  e.stopPropagation();
  if (type === "keydown" && !e.repeat && !(playing && performance.now() - started < 1200)) near() ? (reel === null ? replay() : hush(!held)) : play(!playing);
}, { capture: true });
today();
