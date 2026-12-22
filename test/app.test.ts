import { beforeEach, afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { handle } from "../src/app";
import type { Query } from "../src/db";
const schema = await Bun.file("migrations/0001_attendee.sql").text();
const demo = await Bun.file("test/demo.sql").text();
const config = {
  ORG_NAME: "A & <B>",
  APP_URL: "https://example.org",
  MAIL_FROM: "info@example.org",
  DEFAULT_EVENT_ID: "1",
};
const token = "1".padStart(64, "0");
const now = new Date("2027-04-20T12:00:00Z");
let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(schema);
  for (const file of [...new Bun.Glob("migrations/*.sql").scanSync(".")]
    .sort()
    .slice(1))
    db.exec(readFileSync(file, "utf8"));
  db.exec(demo);
});
afterEach(() => db.close());
const query: Query = async <T>(sql: string, ...args: (number | string)[]) =>
  db.query(sql).all(...args) as T[];
function get(path: string, signed = true) {
  return handle(
    new Request(config.APP_URL + path, {
      headers: signed ? { cookie: "potion_session=" + token } : {},
    }),
    config,
    query,
    now,
  );
}
function post(path: string, origin = config.APP_URL, extra = "") {
  const body = "token=" + token + extra;
  return handle(
    new Request(config.APP_URL + path, {
      method: "POST",
      headers: {
        origin,
        "content-length": String(body.length),
        cookie: "potion_session=" + token,
      },
      body,
    }),
    config,
    query,
    now,
  );
}
const tickets = async () => (await get("/purchase")).text();
test("Blade configuration values are escaped, public and fully substituted", async () => {
  for (const path of ["/terms-of-service", "/privacy-policy"]) {
    const html = await (await get(path, false)).text();
    expect(html).toContain("A &amp; &lt;B&gt;");
    expect(html).toContain("info@example.org");
    expect(html).not.toContain("{{");
  }
  expect((await get("/login-redirect")).headers.get("location")).toBe("/login");
  expect((await get("/api/v1/events")).status).toBe(404);
});
test("private pages require a valid session, logout revokes it", async () => {
  expect((await get("/login", false)).headers.get("Referrer-Policy")).toBe(
    "same-origin",
  );
  expect((await get("/purchase", false)).headers.get("location")).toBe(
    "/login",
  );
  expect((await post("/login", "https://other.example")).status).toBe(403);
  expect((await post("/login")).headers.get("set-cookie")).toContain(
    "HttpOnly; SameSite=Lax; Secure",
  );
  expect((await get("/")).headers.get("cache-control")).toContain("no-store");
  expect((await post("/logout")).status).toBe(302);
  expect((await get("/")).status).toBe(302);
  expect((await post("/login")).status).toBe(401);
});
test("session expiry is exclusive", async () => {
  db.exec("UPDATE sessions SET expires_at='2027-04-20 12:00:00'");
  expect((await get("/")).status).toBe(302);
});
test("explicit event selection and soft deletion", async () => {
  db.exec(
    "INSERT INTO events (id,name,location,start_date,end_date,active,tickets_locked,deleted_at) VALUES (2,'Other event',NULL,'2029-01-01','2029-01-02',1,0,NULL); UPDATE sessions SET active_event_id=2",
  );
  expect(await tickets()).not.toContain("Weekend pass");
  expect(await tickets()).not.toContain("Volunteer pass");
  db.exec("UPDATE events SET deleted_at='2026-01-01' WHERE id=2");
  expect((await get("/")).status).toBe(404);
});
test("dashboard preserves formatting and strips unsafe markup", async () => {
  db.exec(
    `UPDATE page_contents SET title='<script>',content='<p onclick="oops"><a href="javascript:alert(1)">Bad</a><strong>Hi</strong><a href="/purchase">Tickets</a></p>'`,
  );
  const html = await (await get("/")).text();
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain('<strong>Hi</strong><a href="/purchase">');
  expect(html).not.toMatch(/onclick|javascript:/);
});
test("inclusive sale boundaries, admission first, active cart holds and purchased count", async () => {
  db.exec(`UPDATE ticket_types SET quantity=2,sale_start_date='2027-04-20 12:00:00',sale_end_date='2027-04-20 12:00:00' WHERE id=2;
 INSERT INTO purchased_tickets (id,ticket_type_id,user_id,reserved_ticket_id,deleted_at) VALUES (1,2,1,NULL,NULL);
 INSERT INTO carts (id,expiration_date) VALUES (1,'2027-04-20 12:00:01');
 INSERT INTO cart_items (id,cart_id,ticket_type_id,quantity) VALUES (1,1,2,1)`);
  expect(await tickets()).not.toContain("Weekend pass");
  db.exec("UPDATE carts SET expiration_date='2027-04-20 12:00:00'");
  expect(await tickets()).toMatch(/Weekend pass.*Parking/);
  db.exec(
    "UPDATE ticket_types SET sale_start_date='2028-01-01 00:00:00',sale_end_date='2029-01-01 00:00:00'",
  );
  expect(await tickets()).toContain("on 2028-01-01 00:00:00 UTC");
});
test("reservation eligibility, transfer notices and past purchases", async () => {
  expect(await tickets()).toContain("Volunteer pass");
  db.exec(
    "INSERT INTO ticket_transfers (id,recipient_email,recipient_user_id,completed) VALUES(1,'demo@example.org',NULL,0); INSERT INTO ticket_transfer_items VALUES(1,'reservedTicket',1)",
  );
  expect(await tickets()).not.toContain("Volunteer pass");
  expect(await (await get("/")).text()).toContain("pending ticket transfers");
  db.exec("UPDATE ticket_transfers SET completed=1");
  expect(await tickets()).toContain("Volunteer pass");
  db.exec(
    "INSERT INTO purchased_tickets (id,ticket_type_id,user_id,reserved_ticket_id,deleted_at) VALUES(1,3,1,1,'2026-01-01')",
  );
  expect(await tickets()).not.toContain("Volunteer pass");
});
test("reservations without a deadline follow sale dates and ownership", async () => {
  db.exec("UPDATE reserved_tickets SET expiration_date=NULL");
  expect(await tickets()).not.toContain("Volunteer pass");
  db.exec("UPDATE reserved_tickets SET ticket_type_id=2");
  expect(await tickets()).toContain("Your Reserved Tickets");
  db.exec("UPDATE reserved_tickets SET user_id=NULL");
  expect(await tickets()).not.toContain("Your Reserved Tickets");
});
test("lockdown and event end hide all inventory", async () => {
  for (const update of [
    "tickets_locked=1",
    "tickets_locked=0,end_date='2027-04-20'",
  ]) {
    db.exec("UPDATE events SET " + update);
    const html = await tickets();
    expect(html).toContain("Ticket sales are closed.");
    expect(html).not.toContain("Volunteer pass");
  }
});

import { convert } from "../scripts/import";
test("snapshot conversion rejects missing tables, drops credentials and locks sales", () => {
  const snapshot: Record<string, any[]> = {};
  for (const { name } of db
    .query("select name from sqlite_master where type='table'")
    .all() as { name: string }[]) {
    snapshot[name] = db.query("SELECT * FROM " + name).all();
  }
  snapshot.users[0].password = "private";
  snapshot.events[0].name = "L'été'); DROP TABLE users; --";
  const sql = convert(snapshot, schema);
  db.close();
  db = new Database(":memory:");
  db.exec(schema + sql);
  expect(db.query("SELECT name,tickets_locked FROM events").get()).toEqual({
    name: snapshot.events[0].name,
    tickets_locked: 1,
  });
  expect(db.query("SELECT * FROM sessions").all()).toHaveLength(0);
  expect(db.query("SELECT * FROM users").all()).toHaveLength(1);
  expect(() => convert({}, schema)).toThrow("Missing array");
});
test("a deleted user cannot reuse an otherwise valid token", async () => {
  db.exec("UPDATE users SET deleted_at='2027-01-01'");
  expect((await get("/")).headers.get("location")).toBe("/login");
});

test("sign-in form checks the supplied account and honors Remember me", async () => {
  expect(
    (await post("/login", config.APP_URL, "&email=other@example.org")).status,
  ).toBe(401);
  const signed = await post(
    "/login",
    config.APP_URL,
    "&email=Demo@example.org&remember=on",
  );
  expect(signed.headers.get("set-cookie")).toContain("Max-Age=604800");
  expect((await post("/login")).headers.get("set-cookie")).not.toContain(
    "Max-Age",
  );
});
import { readFileSync } from "node:fs";
const showcase = await Bun.file("test/showcase.sql").text();
test("the showcase profile reads only the current attendee's data", async () => {
  db.exec("DELETE FROM sessions;" + showcase);
  for (const [path, expected] of [
    ["/profile", "Weekend pass (#108)"],
    ["/profile/account", "jordan@example.org"],
    ["/profile/waivers", "Lantern Lake participation waiver"],
    ["/profile/orders", "$145.00"],
    ["/profile/shifts", "Lantern workshop"],
    ["/profile/transfers", "Pending"],
    ["/volunteer", "Welcome crew"],
  ]) {
    expect((await get(path, false)).status).toBe(302);
    const result = await get(path);
    expect(result.status).toBe(200);
    expect(await result.text()).toContain(expected);
  }
  expect(await (await get("/profile/shifts")).text()).not.toContain(
    "Welcome crew",
  );
  expect(await (await get("/profile")).text()).not.toContain("(#34)");
  db.exec("INSERT INTO ticket_transfer_items VALUES(41,'purchasedTicket',108)");
  expect(await (await get("/profile")).text()).not.toContain("(#108)");
});
