import { File } from "jsfive";

/** Reads one GOES fire scan (NOAA's ABI-L2-FDCC, about 0.3 MB, whole file) and gives back its fire pixels. */
export type ScanAsk = { id: number; url: string };
export type ScanAnswer = { id: number; error?: string; px: Float32Array };

// the fire classes, without "low probability"
const isFire = (m: number) => (m >= 10 && m <= 14) || (m >= 30 && m <= 34);

self.onmessage = async (ev: MessageEvent<ScanAsk>) => {
  const { id, url } = ev.data, post = (a: ScanAnswer) => (self as unknown as Worker).postMessage(a);
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`GOES file answered ${r.status}`);
    const f = new File(await r.arrayBuffer(), "scan"), m = f.get("Mask"), mask = m.value, nx = m.shape[1]!, hit: number[] = [];
    if (nx !== 2500 || m.shape[0] !== 1500) throw new Error("GOES changed its grid");
    for (let i = 0; i < mask.length; i++) if (isFire(mask[i]!)) hit.push(i);
    const power = hit.length ? f.get("Power").value : [];
    // row, column, megawatts
    post({ id, px: new Float32Array(hit.flatMap((i) => [Math.floor(i / nx), i % nx, Math.max(0, power[i] || 0)])) });
  } catch (e) {
    post({ id, error: String((e as Error)?.message ?? e), px: new Float32Array() });
  }
};
