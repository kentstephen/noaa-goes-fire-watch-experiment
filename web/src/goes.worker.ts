import { firePixels } from "./scan";

/** Reads one GOES fire scan (NOAA's ABI-L2-FDCC, 0.2 to 0.5 MB, whole file) and gives back its fire pixels. */
export type ScanAsk = { id: number; url: string };
export type ScanAnswer = { id: number; error?: string; px: Float32Array };

self.onmessage = async (ev: MessageEvent<ScanAsk>) => {
  const { id, url } = ev.data, post = (a: ScanAnswer) => (self as unknown as Worker).postMessage(a);
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`GOES file answered ${r.status}`);
    post({ id, px: await firePixels(await r.arrayBuffer()) });
  } catch (e) {
    post({ id, error: String((e as Error)?.message ?? e), px: new Float32Array() });
  }
};
