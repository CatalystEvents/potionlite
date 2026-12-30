import { expect, test } from "bun:test";

// Bun and Spin accept APIs that the Workers runtime rejects only when the request is made.
test("no fetch uses the redirect mode that Workers refuses", async () => {
  const found: string[] = [];
  for await (const file of new Bun.Glob("src/**/*.ts").scan())
    if (/redirect:\s*"error"/.test(await Bun.file(file).text()))
      found.push(file);
  expect(found).toEqual([]);
});
