// Query libSQL (Turso Cloud or a self-hosted server) through its HTTP API.
// https://docs.turso.tech/sdk/http/reference
import type { Query } from "./db";

type Value = { type: string; value?: string | number };
type Result = {
  type: string;
  error?: { message: string };
  response?: { result?: { cols: { name: string }[]; rows: Value[][] } };
};
const encode = (v: string | number): Value =>
  typeof v === "string"
    ? { type: "text", value: v }
    : Number.isSafeInteger(v)
      ? { type: "integer", value: String(v) }
      : { type: "float", value: v };
const decode = ({ type, value }: Value) =>
  type === "null" ? null : type === "integer" ? Number(value) : value;

export function libsql(url: string, token = "") {
  const endpoint =
    url.replace(/^libsql:/, "https:").replace(/\/+$/, "") + "/v2/pipeline";
  async function send(request: object, timeout: number) {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      // Closing the stream also rolls back a transaction left open by an error.
      body: JSON.stringify({ requests: [request, { type: "close" }] }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) throw Error("libSQL request failed: " + res.status);
    const [result] = ((await res.json()) as { results: Result[] }).results;
    if (result?.type !== "ok")
      throw Error("libSQL query failed: " + result?.error?.message);
    return result.response?.result;
  }
  const query: Query = async <T>(sql: string, ...args: (string | number)[]) => {
    const result = await send(
      { type: "execute", stmt: { sql, args: args.map(encode) } },
      5000,
    );
    return (result?.rows ?? []).map((row) =>
      Object.fromEntries(
        row.map((v, i) => [result!.cols[i].name, decode(v)] as const),
      ),
    ) as T[];
  };
  /** Run several statements, such as a migration. */
  const script = async (sql: string) => {
    await send({ type: "sequence", sql }, 60000);
  };
  return { query, script };
}
