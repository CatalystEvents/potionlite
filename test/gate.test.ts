import { test, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { gate, gateAssets } from "../src/gate";
import type { Context } from "../src/context";

let db: Database;
const migrations = await Promise.all(
  Array.from(new Bun.Glob("migrations/*.sql").scanSync())
    .sort()
    .map((path) => Bun.file(path).text()),
);
beforeEach(() => {
  db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const sql of migrations) db.exec(sql);
  db.exec(`
 INSERT INTO users(id,email,name,gate) VALUES(1,'staff@example.com','Staff',1),(2,'a@example.com','Alex Test',0),(3,'b@example.com','Bea <Test>',0);
 INSERT INTO events(id,name,start_date,end_date,active) VALUES(1,'First','2027-01-01','2027-01-03',1),(2,'Second','2027-01-01','2027-01-03',1);
 INSERT INTO ticket_types(id,event_id,name,price,transferable,addon) VALUES(1,1,'Admission',20,1,0),(2,1,'Guest',0,0,0),(3,2,'Other',0,0,0),(4,1,'Shirt',0,1,1);
 INSERT INTO purchased_tickets(id,ticket_type_id,user_id,code) VALUES(1,1,2,'abc'),(2,4,3,'addon'),(3,3,3,'other');`);
});
afterEach(() => db.close());

const check = "/gate/checkin?userId=2&eventId=1",
  admin = "/gate/gate-admin";
const band = { action: "checkin", wristband_number: "002" };
function page(path: string, body?: Record<string, string>, isAdmin = 0) {
  const url = new URL(path, "https://example.com");
  const c: Context = {
    req: new Request(url, { method: body ? "POST" : "GET" }),
    path: url.pathname,
    user: {
      id: 1,
      admin: isAdmin,
      email: "staff@example.com",
      event_id: 1,
      gate: 1,
    },
    now: "2027-01-02 12:00:00",
    form: new URLSearchParams({ eventId: "1", ...body }),
    config: {
      ORG_NAME: "Test",
      DEFAULT_EVENT_ID: "1",
      APP_URL: url.origin,
      MAIL_FROM: "staff@example.com",
    },
    q: async <T>(sql: string, ...args: (number | string)[]) =>
      db.query(sql).all(...args) as T[],
    render: (title, body, status = 200) =>
      new Response(title + body, { status }),
    redirect: (location) =>
      new Response(null, { status: 302, headers: { location } }),
  };
  return gate(c);
}
test("scanner resolves admission codes only within the current event", async () => {
  expect(gateAssets.get("/gate.js")?.[0]).toContain("BarcodeDetector");
  expect(await (await page("/gate")).text()).toContain("Scan QR Code");
  expect((await page("/gate", { code: "abc" })).headers.get("location")).toBe(
    check,
  );
  for (const code of ["other", "addon", "bad", ""])
    expect((await page("/gate", { code })).status).toBe(404);
  expect(
    (await page(check.replace("eventId=1", "eventId=2"), band)).status,
  ).toBe(409);
  expect((await page(check, { ...band, eventId: "2" })).status).toBe(409);
  expect((await page(check.replace("userId=2", "userId=3"), band)).status).toBe(
    409,
  );
});
test("check-in, replacement, lookup, history, stats and stale requests", async () => {
  expect((await page(check)).status).toBe(200);
  expect(await (await page("/gate/search")).text()).toContain("Alex Test");
  expect(await (await page("/gate/search?q=Bea")).text()).toContain(
    "Bea &lt;Test&gt;",
  );
  const results = await Promise.all([
    page(check, band),
    page(check, { ...band, wristband_number: "003" }),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([302, 409]);
  expect((await page(check, band)).status).toBe(409);
  expect(
    (await page("/gate/search?wristband_number=002")).headers.get("location"),
  ).toBe(check);
  const update = { action: "update", scan_id: "1", wristband_number: "004" };
  expect((await page(check, update)).status).toBe(302);
  expect(
    (await page(check, { ...update, wristband_number: "005" })).status,
  ).toBe(409);
  expect(await (await page(check)).text()).toContain("Wristband #004");
  expect(await (await page("/gate/history?q=002")).text()).not.toContain("004");
  expect(await (await page("/gate/stats")).text()).toContain(">2</strong>");
  expect(db.query("SELECT operator_id FROM gate_scans").all()).toEqual([
    { operator_id: 1 },
    { operator_id: 1 },
  ]);
});
test("bans, pending transfers and refunded orders block admission", async () => {
  db.exec(
    "INSERT INTO bans(user_id,reason,created_at) VALUES(2,'test','2027-01-01')",
  );
  expect((await page(check, band)).status).toBe(409);
  db.exec(
    "UPDATE bans SET lifted_at='2027-01-01'; INSERT INTO ticket_transfers(id,recipient_user_id) VALUES(1,3); INSERT INTO ticket_transfer_items VALUES(1,'purchasedTicket',1)",
  );
  expect((await page(check, band)).status).toBe(409);
  db.exec(
    "DELETE FROM ticket_transfers; INSERT INTO orders(id,user_id,event_id,created_at,total,refunded) VALUES(1,2,1,'2027-01-01',20,1); INSERT INTO order_tickets VALUES(1,1,20)",
  );
  expect((await page(check, band)).status).toBe(409);
});
test("electronic signatures match the legal name and current waiver", async () => {
  db.exec("UPDATE events SET waiver='First waiver'");
  expect((await page(check, band)).status).toBe(409);
  expect(
    (await page(check, { action: "sign", signature: "Alex" })).status,
  ).toBe(422);
  expect(
    (await page(check, { action: "sign", signature: "alex  test" })).status,
  ).toBe(302);
  db.exec("UPDATE events SET waiver='Replacement'");
  expect((await page(check, band)).status).toBe(409);
  const paper = { action: "paper", email: "a@example.com" };
  expect((await page(admin, paper)).status).toBe(302);
  expect((await page(admin, paper)).status).toBe(409);
  expect((await page(check, band)).status).toBe(302);
});
test("gate transfers rotate codes, record ownership and retain one admission after check-in", async () => {
  const move = { action: "transfer", ticket_id: "1", email: "b@example.com" };
  await page(check, band);
  expect((await page(check, move)).status).toBe(409);
  db.exec("INSERT INTO purchased_tickets(ticket_type_id,user_id) VALUES(2,2)");
  expect((await page(check, move)).headers.get("location")).toBe(
    check.replace("userId=2", "userId=3"),
  );
  expect((await page("/gate", { code: "abc" })).status).toBe(404);
  expect(
    db.query("SELECT user_id FROM purchased_tickets WHERE id=1").get(),
  ).toEqual({ user_id: 3 });
  expect(
    db
      .query(
        "SELECT sender_user_id,recipient_user_id,completed,ticket_id FROM ticket_transfers t JOIN ticket_transfer_items i ON i.ticket_transfer_id=t.id",
      )
      .get(),
  ).toEqual({
    sender_user_id: 2,
    recipient_user_id: 3,
    completed: 1,
    ticket_id: 1,
  });
});
test("only administrators issue free non-transferable admissions", async () => {
  const email = "new@example.com";
  expect(
    (
      await page(admin, {
        action: "create",
        email,
        name: "New User",
        birthday: "2000-01-01",
      })
    ).status,
  ).toBe(302);
  const create = { action: "ticket", email, ticket_type: "2" };
  expect((await page(admin, create)).status).toBe(403);
  for (const ticket_type of ["1", "3", "4"])
    expect((await page(admin, { ...create, ticket_type }, 1)).status).toBe(422);
  expect((await page(admin, create, 1)).status).toBe(302);
});
