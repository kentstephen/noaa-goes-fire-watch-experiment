import { BOX, NONE, PER, WH, WW } from "./wx.worker";

/** The wind over the land nearest a place, meters a second to the east and north. It is only told in words: the map shows the fire weather index, which has the wind in it. */
const my = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)), Y0 = my(BOX.n), Y1 = my(BOX.s);
export function windAt(wind: Int8Array, lon: number, lat: number): [number, number] | null {
  const i = Math.round(((lon - BOX.w) / (BOX.e - BOX.w)) * WW), j = Math.round(((Y0 - my(lat)) / (Y0 - Y1)) * WH);
  for (const r of [0, 1, 2]) for (const [a, b] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const x = i + a * r, y = j + b * r, k = 2 * (y * WW + x);
    if (x >= 0 && y >= 0 && x < WW && y < WH && wind[k] !== NONE) return [wind[k]! / PER, wind[k + 1]! / PER];
  }
  return null;
}
