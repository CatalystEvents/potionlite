import { Database } from "bun:sqlite";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

// Validate a complete snapshot locally before emitting any INSERTs. Read only
// columns declared in the port's schema and never copy credentials or sessions.
export function convert(snapshot: Record<string, unknown>, schema: string) {
  const db = new Database(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON;" + schema);
    const tables = db
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name!='sessions' ORDER BY rowid",
      )
      .all() as { name: string }[];
    const lines: string[] = [];
    for (const { name } of tables) {
      const rows = snapshot[name];
      if (!Array.isArray(rows)) throw Error("Missing array: " + name);
      const columns = (
        db.query("SELECT name FROM pragma_table_info(?)").all(name) as {
          name: string;
        }[]
      ).map((c) => c.name);
      const insert = `INSERT INTO ${name} (${columns.join(",")}) VALUES`;
      for (const row of rows) {
        if (
          name === "page_contents" &&
          !["app-dashboard", "ticket-purchase"].includes(row.page)
        )
          continue;
        const values = columns.map((key) => {
          if (key === "tickets_locked") return "1";
          const v = row[key];
          if (v === null) return "NULL";
          if (typeof v === "boolean") return v ? "1" : "0";
          if (typeof v === "number" && Number.isSafeInteger(v))
            return String(v);
          if (typeof v === "string") {
            if (v.includes("\0"))
              throw Error("NUL byte in " + name + "." + key);
            if (
              ["start_date", "end_date"].includes(key) &&
              !/^\d{4}-\d\d-\d\d$/.test(v)
            )
              throw Error("Invalid date in " + name + "." + key);
            if (
              ["expiration_date", "sale_start_date", "sale_end_date"].includes(
                key,
              ) &&
              !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(v)
            )
              throw Error("Expected UTC timestamp in " + name + "." + key);
            // Hex prevents SQL delimiters and multiline HTML from confusing import tools.
            return `CAST(X'${bytesToHex(utf8ToBytes(v))}' AS TEXT)`;
          }
          throw Error("Missing or unsupported value in " + name + "." + key);
        });
        const sql = insert + " (" + values.join(",") + ");";
        if (sql.length > 100000)
          throw Error("Statement exceeds D1 size limit in " + name);
        db.exec(sql);
        lines.push(sql);
      }
    }
    return lines.join("\n") + "\n";
  } finally {
    db.close();
  }
}
if (import.meta.main) {
  if (!Bun.argv[2]) throw Error("Expected a path to a Potion JSON export");
  const snapshot = await Bun.file(Bun.argv[2]).json();
  const schema = await Bun.file("migrations/0001_attendee.sql").text();
  await Bun.write(Bun.stdout, convert(snapshot, schema));
}
