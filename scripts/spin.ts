import { _setPreopens } from "@bytecodealliance/preview2-shim/filesystem";
import { bundle } from "./bundle";
await Bun.write("dist/spin.js", await bundle("src/spin.ts"));
// The WASI shim no longer grants the WIT parser implicit filesystem access.
const wit = import.meta.dir + "/../node_modules/@fermyon/spin-sdk/bin/wit";
const path = Bun.fileURLToPath(new URL(wit, import.meta.url));
_setPreopens({ [path]: path });
process.argv = [
  "bun",
  "j2w",
  "-i",
  "dist/spin.js",
  "-o",
  "dist/potion.wasm",
  "--trigger-type",
  "spin3-http",
];
await import("@fermyon/spin-sdk/bin/j2w.mjs");
