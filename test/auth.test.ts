import { pbkdf2Sync } from "node:crypto";
import { beforeEach, afterEach, test, expect, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { auth, passwordHash } from "../src/auth";
import type { Query, Attendee } from "../src/db";

const config = {
  APP_URL: "https://example.org",
  ORG_NAME: "Potion",
  MAIL_FROM: "admin@example.org",
  RESEND_API_KEY: "fake",
  DEFAULT_EVENT_ID: "1",
};
const email = "person@example.org",
  password = "a long test password",
  next = "another long password";
const now = "2027-04-20 12:00:00";
const user = { user_id: 1, email } as Attendee;
let db: Database;
const q: Query = async <T>(sql: string, ...args: (string | number)[]) =>
  db.query(sql).all(...args) as T[];
const schema = await Promise.all(
  Array.from(new Bun.Glob("migrations/000[1-39]_*.sql").scanSync("."))
    .sort()
    .map((path) => Bun.file(path).text()),
);
let messages: string[] = [];
let restore: () => void;
beforeEach(() => {
  db = new Database(":memory:");
  for (const sql of schema) db.exec(sql);
  messages = [];
  const mock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (url: RequestInfo | URL, options?: RequestInit) => {
        expect(String(url)).toBe("https://api.resend.com/emails");
        expect(new Headers(options?.headers).get("authorization")).toBe(
          "Bearer fake",
        );
        messages.push(JSON.parse(String(options?.body)).text);
        return new Response("{}");
      },
      { preconnect: fetch.preconnect },
    ),
  );
  restore = () => mock.mockRestore();
});
afterEach(() => {
  restore();
  db.close();
});
function request(
  path: string,
  params?: Record<string, string>,
  who?: Attendee,
  time = now,
  settings = config,
) {
  return auth(
    new Request(config.APP_URL + path, { method: params ? "POST" : "GET" }),
    settings,
    q,
    time,
    new URLSearchParams(params),
    who,
  );
}
const lastToken = () =>
  messages
    .at(-1)!
    .match(
      /https:\/\/example.org\/(?:verify|reset-password)\?token=([a-f0-9]{64})/,
    )![1];
async function seed() {
  await q(
    "INSERT INTO users(email,password_hash) VALUES (?,?)",
    email,
    await passwordHash(password),
  );
}
test("registration waits for proof of ownership and a password, and cannot be replayed", async () => {
  await q(
    "INSERT INTO events(id,name,start_date,end_date) VALUES (1,'Test','2030','2031')",
  );
  await q(
    "INSERT INTO ticket_types(id,event_id,name,price) VALUES(1,1,'Pass',10)",
  );
  await q(
    "INSERT INTO reserved_tickets(ticket_type_id,email) VALUES(1,?)",
    email,
  );
  expect(
    (await request("/register", { email: email.toUpperCase() }))?.status,
  ).toBe(200);
  const token = lastToken();
  expect(await q("SELECT * FROM users")).toHaveLength(0);
  expect(JSON.stringify(await q("SELECT * FROM auth_links"))).not.toContain(
    token,
  );
  expect((await request("/verify?token=" + token))?.status).toBe(200);
  expect((await request("/reset-password", { token, password }))?.status).toBe(
    400,
  );
  expect((await request("/verify", { token, password: "short" }))?.status).toBe(
    400,
  );
  expect((await request("/verify", { token, password }))?.status).toBe(302);
  expect((await request("/verify", { token, password: next }))?.status).toBe(
    400,
  );
  expect(await q("SELECT email,email_verified_at FROM users")).toEqual([
    { email, email_verified_at: now },
  ]);
  expect(await q("SELECT user_id FROM reserved_tickets")).toEqual([
    { user_id: 1 },
  ]);
  await request("/register", { email });
  expect(messages).toHaveLength(1);
});
test("sign in rotates secrets and password changes revoke sessions and pending reset links", async () => {
  await seed();
  expect((await request("/login", { email, token: next }))?.status).toBe(401);
  const login = await request("/login", {
    email,
    token: password,
    remember: "on",
  });
  const cookie = login!.headers.get("set-cookie")!;
  expect(cookie).toContain("HttpOnly; SameSite=Lax; Secure; Max-Age=604800");
  const token = cookie.slice("potion_session=".length).split(";")[0];
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(await q("SELECT * FROM sessions"))).not.toContain(
    token,
  );
  expect((await request("/login", { token }))?.status).toBe(401);
  await request("/forgot-password", { email });
  expect(
    (
      await request(
        "/password",
        { current_password: next, password: next },
        user,
      )
    )?.status,
  ).toBe(403);
  expect(
    (
      await request(
        "/password",
        { current_password: password, password: next },
        user,
      )
    )?.status,
  ).toBe(302);
  expect(await q("SELECT * FROM sessions")).toHaveLength(0);
  expect(await q("SELECT * FROM auth_links")).toHaveLength(0);
  expect((await request("/login", { email, token: next }))?.status).toBe(302);
});
test("reset is time limited, single use, and revokes sessions", async () => {
  await seed();
  await request("/login", { email, token: password });
  const missing = await request("/forgot-password", {
    email: "none@example.org",
  });
  const sent = await request("/forgot-password", { email });
  expect(await missing!.text()).toBe(await sent!.text());
  const token = lastToken();
  expect(
    (
      await request(
        "/reset-password",
        { token, password: next },
        undefined,
        "2027-04-20 12:30:00",
      )
    )?.status,
  ).toBe(400);
  await request("/forgot-password", { email });
  const fresh = lastToken();
  expect(
    (await request("/reset-password", { token: fresh, password: next }))
      ?.status,
  ).toBe(302);
  expect(
    (await request("/reset-password", { token: fresh, password }))?.status,
  ).toBe(400);
  expect(await q("SELECT * FROM sessions")).toHaveLength(0);
  expect((await request("/login", { email, token: password }))?.status).toBe(
    401,
  );
});
test("email changes require current credentials and confirmation of the new address", async () => {
  await seed();
  const target = "new@example.org";
  expect(
    (await request("/email", { email: target, current_password: next }, user))
      ?.status,
  ).toBe(403);
  await request("/email", { email: target, current_password: password }, user);
  expect(await q("SELECT email FROM users")).toEqual([{ email }]);
  expect((await request("/verify", { token: lastToken() }))?.status).toBe(302);
  expect(await q("SELECT email FROM users")).toEqual([{ email: target }]);
  expect((await request("/verify", { token: lastToken() }))?.status).toBe(400);
});
test("demo fallback, mail availability, throttling and bans", async () => {
  await q("INSERT INTO users(email) VALUES(?)", email);
  expect(await request("/login", { email, token: "1".repeat(64) })).toBeNull();
  for (const path of ["/register", "/forgot-password"])
    expect(
      (
        await request(path, { email }, undefined, now, {
          ...config,
          RESEND_API_KEY: "",
        })
      )?.status,
    ).toBe(503);
  await q("UPDATE users SET password_hash=?", await passwordHash(password));
  await q(
    "INSERT INTO bans(user_id,reason,created_at) VALUES(1,'test',?)",
    now,
  );
  expect((await request("/login", { email, token: password }))?.status).toBe(
    401,
  );
  await request("/forgot-password", { email });
  expect(messages).toHaveLength(0);
  await q("UPDATE bans SET lifted_at=?", now);
  for (let i = 0; i < 5; i++)
    await request("/register", { email: "new@example.org" });
  expect(messages).toHaveLength(3);
  expect((await request("/login", { email, token: password }))?.status).toBe(
    302,
  );
});
test("password hashes use independent salts and standard PBKDF2-SHA512", async () => {
  const first = await passwordHash(password);
  expect(first).not.toEqual(await passwordHash(password));
  const [algorithm, rounds, salt, hash] = first.split("$");
  expect(algorithm).toBe("pbkdf2-sha512");
  expect(rounds).toBe("100000");
  expect(salt).toMatch(/^[0-9a-f]{32}$/);
  expect(hash).toBe(
    pbkdf2Sync(
      password,
      Buffer.from(salt, "hex"),
      Number(rounds),
      32,
      "sha512",
    ).toString("hex"),
  );
});
