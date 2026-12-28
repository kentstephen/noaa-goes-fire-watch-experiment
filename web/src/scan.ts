import { File } from "jsfive";

/**
 * The fire pixels of one GOES scan. The grid is stored in tiles, and opening all of them the ordinary way takes about 0.4 s a
 * scan, most of it spent copying empty land. Here each mask tile is searched as it is opened, and fire power is read only
 * where there is fire.
 */

// the fire classes, without "low probability"
const isFire = (m: number) => (m >= 10 && m <= 14) || (m >= 30 && m <= 34);

type Tile = { at: number; size: number; skip: number; row: number; col: number };
/** Every tile of a layer, from the file's own index (an HDF5 version 1 B-tree of two-dimensional chunks). */
function tiles(v: DataView, at: number): Tile[] {
  if (v.getUint32(at) !== 0x54524545) throw new Error("GOES changed its file layout");
  const level = v.getUint8(at + 5), out: Tile[] = [];
  for (let i = 0, q = at + 24; i < v.getUint16(at + 6, true); i++, q += 40) {
    const next = Number(v.getBigUint64(q + 32, true));
    if (level) out.push(...tiles(v, next));
    else out.push({ at: next, size: v.getUint32(q, true), skip: v.getUint32(q + 4, true), row: Number(v.getBigUint64(q + 8, true)), col: Number(v.getBigUint64(q + 16, true)) });
  }
  return out;
}
/** A tile's bytes, unpacked but still grouped by byte: all the first bytes, then all the second, and so on. */
async function open(buf: ArrayBuffer, t: Tile): Promise<Uint8Array> {
  if (t.skip) throw new Error("GOES changed its packing");
  return new Uint8Array(await new Response(new Blob([new Uint8Array(buf, t.at, t.size)]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
}
/** Row, column and megawatts of each fire pixel, row by row. */
export async function firePixels(buf: ArrayBuffer): Promise<Float32Array> {
  const f = new File(buf, "scan"), v = new DataView(buf);
  const layer = (name: string, type: string) => {
    const d = f.get(name), o = d._dataobjects, packed = (o.filter_pipeline ?? []).map((x) => x.get("filter_id")).join();
    if (d.shape[0] !== 1500 || d.shape[1] !== 2500) throw new Error("GOES changed its grid");
    if (d.dtype !== type || packed !== "2,1") throw new Error("GOES changed its packing");
    o._get_chunk_params();
    return { list: tiles(v, o._chunk_address), h: o.chunks[0]!, w: o.chunks[1]! };
  };
  const mask = layer("Mask", "<i2"), n = mask.h * mask.w, hit: { r: number; c: number; mw: number }[] = [];
  await Promise.all(mask.list.map(async (t) => {
    const b = await open(buf, t);
    // every fire class is under 256, so the second byte is 0
    for (let i = 0; i < n; i++) if (isFire(b[i]!) && !b[n + i]) {
      const r = t.row + Math.floor(i / mask.w), c = t.col + (i % mask.w);
      if (r < 1500 && c < 2500) hit.push({ r, c, mw: 0 });
    }
  }));
  if (hit.length) {
    const power = layer("Power", "<f4"), m = power.h * power.w, one = new DataView(new ArrayBuffer(4));
    await Promise.all(power.list.map(async (t) => {
      const mine = hit.filter((p) => p.r >= t.row && p.r < t.row + power.h && p.c >= t.col && p.c < t.col + power.w);
      if (!mine.length) return;
      const b = await open(buf, t);
      for (const p of mine) {
        const i = (p.r - t.row) * power.w + p.c - t.col;
        for (let k = 0; k < 4; k++) one.setUint8(k, b[k * m + i]!);
        p.mw = Math.max(0, one.getFloat32(0, true) || 0);
      }
    }));
  }
  return new Float32Array(hit.sort((a, b) => a.r - b.r || a.c - b.c).flatMap((p) => [p.r, p.c, p.mw]));
}
