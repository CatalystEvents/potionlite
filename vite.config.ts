import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  cacheDir: ".cloudflare/vite-" + (process.env.POTION_PORT ?? "build"),
  plugins: [
    cloudflare({
      persistState: { path: process.env.POTION_STATE ?? ".cloudflare/state" },
      remoteBindings: false,
      inspectorPort: false,
    }),
  ],
  build: { outDir: "dist/cloudflare" },
  server: { port: Number(process.env.POTION_PORT ?? 8787), strictPort: true },
});
