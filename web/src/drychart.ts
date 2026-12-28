import { against, type Past } from "./dry";

/**
 * A small chart for the fire card: how far the water in large dead logs was from the average for the date, over the last
 * four months (red), with the average as a level line (blue). Below the line is drier. Every fire has the same scale, half
 * above and half below, so the same percentage is the same distance on each; only a place further off than that widens it.
 */
const W = 236, H = 74, TOP = 6, BOTTOM = 60, RIGHT = 160;
const short = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function dryChart(box: HTMLElement, past: Past[], when = "now") {
  box.replaceChildren();
  if (past.length < 2) return;
  const a = past[0]!, z = past.at(-1)!, off = (p: Past) => (p.is / p.mean - 1) * 100, span = Math.max(50, ...past.map((p) => Math.abs(off(p))));
  const x = (t: number) => ((t - a.day) / (z.day - a.day)) * RIGHT, y = (v: number) => (TOP + BOTTOM) / 2 - (v / span) * ((BOTTOM - TOP) / 2);
  const path = (get: (p: Past) => number) => past.map((p) => `${x(p.day).toFixed(1)} ${y(get(p)).toFixed(1)}`).join("L");
  // the two end labels stay a line apart, whichever is drier
  const now = y(off(z)), mid = y(0), gap = Math.max(0, 14 - Math.abs(now - mid)) / 2, up = now <= mid ? -1 : 1;
  const inside = (v: number) => Math.max(TOP + 3, Math.min(BOTTOM, v));
  let yn = inside(now + up * gap), ym = inside(mid - up * gap);
  if (Math.abs(yn - ym) < 14) yn < ym ? (ym = Math.min(BOTTOM, yn + 14), yn = ym - 14) : (yn = Math.min(BOTTOM, ym + 14), ym = yn - 14);
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Water in large dead logs, ${short(a.day)} to ${short(z.day)}. The last day was ${against(z).words}.">
    <path class="mean" d="M${path(() => 0)}"/><path class="is" d="M${path(off)}"/>
    <circle class="mean" cx="${x(z.day)}" cy="${mid}" r="4"/><circle class="is" cx="${x(z.day)}" cy="${now}" r="4"/><line class="at" y1="${TOP}" y2="${BOTTOM}" hidden/>
    <text class="now" x="${RIGHT + 9}" y="${yn + 4}">${when}</text><text x="${RIGHT + 9}" y="${ym + 4}">average</text>
    <text x="0" y="${H - 1}">${short(a.day)}</text><text x="${RIGHT}" y="${H - 1}" text-anchor="end">${short(z.day)}</text></svg><p>Water in large dead logs: lower is drier</p>`;
  const svg = box.querySelector("svg")!, at = box.querySelector<SVGLineElement>(".at")!, note = box.querySelector("p")!, rest = note.textContent;
  svg.onpointermove = (e) => {
    const r = svg.getBoundingClientRect(), t = a.day + (((e.clientX - r.left) * W) / r.width / RIGHT) * (z.day - a.day);
    const p = past.reduce((b, q) => (Math.abs(q.day - t) < Math.abs(b.day - t) ? q : b));
    at.removeAttribute("hidden");
    at.setAttribute("x1", String(x(p.day)));
    at.setAttribute("x2", String(x(p.day)));
    note.textContent = `${short(p.day)}: ${against(p).words}`;
  };
  svg.onpointerleave = () => (at.setAttribute("hidden", ""), (note.textContent = rest));
}
