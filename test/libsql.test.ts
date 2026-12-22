import { afterEach, expect, spyOn, test } from "bun:test";
import { libsql } from "../src/libsql";

let mock: ReturnType<typeof spyOn> | undefined;
afterEach(() => mock?.mockRestore());
function reply(result: object, status = 200) {
  const sent: { url: string; init: RequestInit }[] = [];
  mock = spyOn(globalThis, "fetch").mockImplementation((async (
    url: string,
    init: RequestInit,
  ) => {
    sent.push({ url, init });
    return Response.json({ results: [result] }, { status });
  }) as unknown as typeof fetch);
  return sent;
}
test("libSQL values keep their types in both directions", async () => {
  const sent = reply({
    type: "ok",
    response: {
      result: {
        cols: [{ name: "i" }, { name: "f" }, { name: "t" }, { name: "n" }],
        rows: [
          [
            { type: "integer", value: "7" },
            { type: "float", value: 1.5 },
            { type: "text", value: "7" },
            { type: "null" },
          ],
        ],
      },
    },
  });
  const { query } = libsql("libsql://db.example.org/", "secret");
  expect(await query<object>("SELECT ?,?,?", 7, 1.5, "7")).toEqual([
    { i: 7, f: 1.5, t: "7", n: null },
  ]);
  expect(sent[0].url).toBe("https://db.example.org/v2/pipeline");
  expect(new Headers(sent[0].init.headers).get("authorization")).toBe(
    "Bearer secret",
  );
  expect(JSON.parse(String(sent[0].init.body)).requests[0].stmt.args).toEqual([
    { type: "integer", value: "7" },
    { type: "float", value: 1.5 },
    { type: "text", value: "7" },
  ]);
});
test("libSQL failures are reported", async () => {
  reply({ type: "error", error: { message: "no such table: x" } });
  expect(libsql("http://localhost").query("SELECT 1")).rejects.toThrow(
    "no such table: x",
  );
  mock!.mockRestore();
  reply({}, 401);
  expect(libsql("http://localhost").script("SELECT 1")).rejects.toThrow("401");
});
