// Apply pending migrations to a libSQL database, then any SQL files given as arguments.
import { basename } from "node:path";
import { libsql } from "../src/libsql";

const url = Bun.env.LIBSQL_URL;
if (!url) throw Error("Set LIBSQL_URL, and LIBSQL_TOKEN if required");
const { query, script } = libsql(url, Bun.env.LIBSQL_TOKEN);
await script(
  "CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL)",
);
const applied = new Set(
  (await query<{ name: string }>("SELECT name FROM migrations")).map(
    (r) => r.name,
  ),
);
const directory = import.meta.dir + "/../migrations/";
for (const name of [...new Bun.Glob("*.sql").scanSync(directory)].sort()) {
  if (applied.has(name)) continue;
  // The ledger row commits with the migration, so a failure can be retried.
  await script(
    `BEGIN IMMEDIATE;\n${await Bun.file(directory + name).text()}
;INSERT INTO migrations VALUES('${name}',datetime('now'));\nCOMMIT;`,
  );
  console.log("Applied", name);
}
for (const file of Bun.argv.slice(2)) {
  await script(`BEGIN IMMEDIATE;\n${await Bun.file(file).text()}\n;COMMIT;`);
  console.log("Loaded", basename(file));
}
