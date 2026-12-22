import { $ } from "bun";
import { databaseId } from "../cloudflare.config";
import { parseArgs } from "node:util";

const [action, ...args] = Bun.argv.slice(2);
const {
  values: { port = "8787" },
} = parseArgs({ args, options: { port: { type: "string", short: "p" } } });
if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
  throw Error("Expected --port 1–65535");
const showcase = action === "demo";
const state = showcase ? ".cloudflare/showcase" : ".cloudflare/state";
if (showcase || action === "seed") {
  const sql = await Bun.file(
    showcase ? "test/showcase.sql" : "test/demo.sql",
  ).text();
  await $`bunx cf d1 migrations apply ${databaseId} --local --persist-to ${state}`;
  await $`bunx cf d1 raw ${databaseId} --local --persist-to ${state} --sql=${sql}`.quiet();
}
if (action !== "seed") {
  await $`bun styles`;
  // Use independent Vite caches so the two fixtures can run on different ports.
  await $`bunx cf dev -- --bypass-lock`.env({
    ...process.env,
    POTION_STATE: state,
    POTION_PORT: port,
    POTION_SHOWCASE: showcase ? "1" : "0",
  });
}
