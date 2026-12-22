// Resolve Vite's ?raw imports as plain text in Bun's non-Vite bundles.
import { resolve } from "node:path";
const http = import.meta.main;
export async function bundle(entry: string) {
  const result = await Bun.build({
    entrypoints: [entry],
    target: http ? "bun" : "browser",
    format: "esm",
    external: ["fermyon:*", "spin:*"],
    plugins: [
      {
        name: "raw-text",
        setup(build) {
          build.onResolve({ filter: /\?raw$/ }, ({ path, resolveDir }) => ({
            path: resolve(resolveDir, path.slice(0, -4)),
            namespace: "raw",
          }));
          build.onLoad(
            { filter: /.*/, namespace: "raw" },
            async ({ path }) => ({
              contents: await Bun.file(path).text(),
              loader: "text",
            }),
          );
        },
      },
    ],
  });
  if (!result.success) throw new AggregateError(result.logs);
  return result.outputs[0];
}
if (http) await Bun.write("dist/http.js", await bundle("src/http.ts"));
