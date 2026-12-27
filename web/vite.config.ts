import { defineConfig } from "vite";

export default defineConfig(({ command, isPreview }) => ({
  base: command === "build" || isPreview ? "/noaa-goes-embeddings--hls-sentinel1-fire-watch-experiment/" : "/",
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
  server: { port: 5391, strictPort: true },
}));
