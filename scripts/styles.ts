import { $ } from "bun";
const css = await $`bunx --bun tailwindcss -i views/theme.css --minify`.text();
const font = await Bun.file(
  "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
).bytes();
await Bun.write(
  "dist/theme.css",
  css +
    "\n@font-face{font-family:Inter;font-style:normal;font-weight:100 900;font-display:swap;src:url(data:font/woff2;base64," +
    Buffer.from(font).toString("base64") +
    ') format("woff2")}',
);
