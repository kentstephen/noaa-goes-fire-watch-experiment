import type { Map as Mlmap } from "maplibre-gl";
import { BOX, H, NONE, PER, W } from "./wx.worker";

/**
 * Wind as movement: pale lines carried along by the 10 m wind, on a canvas over the map. One color, no scale to read; a
 * faster line is a stronger wind. Speed is on the screen, so it looks the same at every zoom.
 */
type Field = { a: Int8Array; b: Int8Array; f: number } | null;
const my = (lat: number) => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI), mx = (lon: number) => (lon + 180) / 360;
const X0 = mx(BOX.w), X1 = mx(BOX.e), Y0 = my(BOX.n), Y1 = my(BOX.s);
/** Meters a second to the east and north at a place on the unit mercator square, or null. */
function at({ a, b, f }: NonNullable<Field>, x: number, y: number): [number, number] | null {
  const i = Math.floor(((x - X0) / (X1 - X0)) * W), j = Math.floor(((y - Y0) / (Y1 - Y0)) * H);
  if (i < 0 || j < 0 || i >= W || j >= H) return null;
  const k = 2 * (j * W + i);
  return a[k] === NONE || b[k] === NONE ? null : [(a[k]! * (1 - f) + b[k]! * f) / PER, (a[k + 1]! * (1 - f) + b[k + 1]! * f) / PER];
}

const TAIL = 16, EVERY = 3, PX = 5.5, SHADES = [0.1, 0.22, 0.38, 0.6];
type Dot = { x: number; y: number; life: number; tail: number[] };

export function windLines(map: Mlmap) {
  const cv = document.createElement("canvas"), g = cv.getContext("2d")!;
  cv.className = "wind";
  map.getCanvasContainer().appendChild(cv);
  let field: Field = null, dots: Dot[] = [], last = 0, n = 0, w = 0, h = 0;
  const size = () => {
    const r = Math.min(2, devicePixelRatio);
    [w, h] = [map.getContainer().clientWidth, map.getContainer().clientHeight];
    [cv.width, cv.height] = [w * r, h * r];
    g.setTransform(r, 0, 0, r, 0, 0);
    dots = Array.from({ length: Math.round((w * h) / 800) }, () => ({ x: 0, y: 0, life: 0, tail: [] }));
  };
  size();
  map.on("resize", size);
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const dt = Math.min(50, now - last) / 1000;
    last = now;
    g.clearRect(0, 0, w, h);
    if (!field) return;
    n++;
    const world = 512 * 2 ** map.getZoom(), c = map.getCenter(), cx = mx(c.lng) - w / 2 / world, cy = my(c.lat) - h / 2 / world;
    const paths = SHADES.map(() => new Path2D());
    for (const d of dots) {
      const v = d.life > 0 ? at(field, d.x, d.y) : null, sx = (d.x - cx) * world, sy = (d.y - cy) * world;
      if (!v || sx < -40 || sy < -40 || sx > w + 40 || sy > h + 40) {
        // a dot that ends starts again somewhere else in view
        Object.assign(d, { x: cx + (Math.random() * w) / world, y: cy + (Math.random() * h) / world, life: 60 + Math.random() * 140, tail: [] });
        continue;
      }
      if (!d.tail.length || n % EVERY === 0) {
        d.tail.push(d.x, d.y);
        if (d.tail.length > TAIL * 2) d.tail.splice(0, 2);
      }
      const s = still && d.tail.length >= TAIL * 2 ? 0 : (PX * dt) / world;
      d.x += v[0] * s;
      d.y -= v[1] * s;
      if (!still) d.life--;
      const m = d.tail.length / 2, end = d.life < 20 ? 1 : 0;
      for (let q = 0; q < m; q++) {
        const p = paths[Math.max(0, Math.floor(((q + 1) / m) * SHADES.length - 0.001) - end)]!;
        p.moveTo((d.tail[2 * q]! - cx) * world, (d.tail[2 * q + 1]! - cy) * world);
        q + 1 < m ? p.lineTo((d.tail[2 * q + 2]! - cx) * world, (d.tail[2 * q + 3]! - cy) * world) : p.lineTo((d.x - cx) * world, (d.y - cy) * world);
      }
    }
    g.lineWidth = 1.15;
    paths.forEach((p, i) => {
      g.strokeStyle = `rgba(236, 241, 246, ${SHADES[i]})`;
      g.stroke(p);
    });
  };
  requestAnimationFrame(frame);
  return {
    set: (f: Field) => void (field = f),
    /** The nearest wind over land to a place. */
    near(lon: number, lat: number) {
      const x = mx(lon), y = my(lat), s = (X1 - X0) / W;
      for (const r of [0, 1, 2, 4]) for (const [i, j] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const v = field && at(field, x + i * r * s, y + j * r * s);
        if (v) return v;
      }
      return null;
    },
  };
}
