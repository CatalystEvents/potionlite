/** Parse CSV or tab-separated text with quoted fields. Rows are keyed by normalized header. */
export function parseCsv(source: string) {
  const text = source.replace(/^\uFEFF/, "");
  const delimiter = text.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  const end = () => {
    row.push(cell.trim());
    cell = "";
  };
  const line = () => {
    end();
    if (row.some(Boolean)) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === delimiter) end();
    else if (ch === "\n") line();
    else if (ch !== "\r") cell += ch;
  }
  if (quoted) throw Error("Unclosed quote");
  line();
  const headers = (rows.shift() ?? []).map((h) =>
    h.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
  );
  return rows.map((r) =>
    Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""])),
  ) as Record<string, string>[];
}
/** Leading formula characters are neutralized for spreadsheet programs. */
export function toCsv(rows: (string | number)[][]) {
  return rows
    .map((row) =>
      row
        .map((v) => {
          const s =
            typeof v === "string" && /^[=+\-@\t\r]/.test(v)
              ? "'" + v
              : String(v);
          return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
        })
        .join(","),
    )
    .join("\r\n");
}
