import { beforeEach, afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { profileAction } from "../src/profile";
import type { Query } from "../src/db";

const schema = (
  await Promise.all(
    Array.from(new Bun.Glob("migrations/*.sql").scanSync())
      .sort()
      .map((f) => Bun.file(f).text()),
  )
).join("\n");
let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(
    "PRAGMA foreign_keys=ON;" +
      schema +
      `
 INSERT INTO events(id,name,start_date,end_date,active) VALUES(1,'Camp','2030-04-01','2030-04-05',1),(2,'Other','2030-04-01','2030-04-05',1);
 INSERT INTO users(id,email,name) VALUES(1,'1@test.org','First Person'),(2,'2@test.org','Second Person'),(3,'3@test.org',NULL);
 INSERT INTO ticket_types(id,event_id,name,price) VALUES(1,1,'Weekend',65),(2,2,'Other',90);
 INSERT INTO purchased_tickets(id,user_id,ticket_type_id) VALUES(1,1,1),(2,2,1),(3,1,2);
 INSERT INTO reserved_tickets(id,user_id,ticket_type_id,expiration_date) VALUES(1,1,1,'2030-03-01');
 INSERT INTO orders(id,user_id,event_id,total,created_at) VALUES(1,1,1,65,'2029-04-01');
 INSERT INTO order_tickets(ticket_id,order_id,price) VALUES(1,1,65);`,
  );
});
afterEach(() => db.close());
const q: Query = async <T>(sql: string, ...args: (string | number)[]) =>
  db.query(sql).all(...args) as T[];
function request(id: number, path: string, data?: string) {
  const url = "https://test.org/profile" + path;
  return profileAction({
    req: new Request(url, { method: data === undefined ? "GET" : "POST" }),
    q,
    config: {
      ORG_NAME: "Camp",
      MAIL_FROM: "mail@test.org",
      APP_URL: "https://test.org",
      DEFAULT_EVENT_ID: "1",
    },
    user: { id, email: id + "@test.org", event_id: 1, admin: 0, gate: 0 },
    path: new URL(url).pathname,
    now: "2030-01-01 00:00:00",
    form: new URLSearchParams(data),
    render: (_, body, status) => new Response(body, { status }),
    redirect: (location) =>
      new Response(null, { status: 302, headers: { location } }),
  });
}
const send = "action=send&recipient_email=2@test.org&purchased=1&reserved=1";
const accept = "action=accept&id=1",
  cancel = "action=cancel&id=1";
test("mixed transfers are atomic and rotate the QR credential", async () => {
  const qr = await (await request(1, "/tickets/1.svg")).text();
  expect(qr).toContain("<svg");
  expect((await request(1, "/transfers", send)).status).toBe(302);
  expect((await request(1, "/tickets/1.svg")).status).toBe(404);
  expect((await request(1, "/transfers", send)).status).toBe(409);
  expect((await request(3, "/transfers", accept)).status).toBe(409);
  expect((await request(2, "/transfers", cancel)).status).toBe(409);
  expect(await (await request(2, "/transfers")).text()).toContain("Accept");
  expect((await request(2, "/transfers", accept)).status).toBe(302);
  expect((await request(2, "/transfers", accept)).status).toBe(409);
  expect((await request(1, "/transfers", cancel)).status).toBe(409);
  expect(await q("SELECT user_id,email FROM reserved_tickets")).toEqual([
    { user_id: 2, email: "2@test.org" },
  ]);
  const updated = await (await request(2, "/tickets/1.svg")).text();
  expect(updated).toContain("<svg");
  expect(updated).not.toBe(qr);
  expect((await request(1, "/tickets/1.svg")).status).toBe(404);
  expect(await q("SELECT user_id FROM notifications ORDER BY id")).toEqual([
    { user_id: 2 },
    { user_id: 1 },
  ]);
});
test("all selected items must be eligible on send and acceptance", async () => {
  for (const extra of ["&purchased=2", "&purchased=1", "&purchased=3"])
    expect((await request(1, "/transfers", send + extra)).status).toBe(409);
  db.exec(
    "INSERT INTO carts(id,expiration_date,status) VALUES(1,'2029-01-01','checkout'); INSERT INTO cart_items(cart_id,ticket_type_id,quantity,reserved_ticket_id) VALUES(1,1,1,1)",
  );
  expect((await request(1, "/transfers", send)).status).toBe(409);
  db.exec("UPDATE carts SET status='expired'");
  expect((await request(1, "/transfers", send)).status).toBe(302);
  db.exec("UPDATE reserved_tickets SET expiration_date='2029-10-01'");
  expect((await request(2, "/transfers", accept)).status).toBe(409);
  expect((await request(1, "/transfers", cancel)).status).toBe(302);
  expect(await q("SELECT * FROM ticket_transfer_items")).toHaveLength(0);
  expect((await request(1, "/tickets/1.svg")).status).toBe(200);
});
test("a current waiver and matching legal signature unlock QR and acceptance", async () => {
  db.exec("UPDATE events SET waiver='<p>Read this</p>'");
  expect((await request(2, "/tickets/2.svg")).status).toBe(404);
  await request(1, "/transfers", send);
  expect((await request(2, "/transfers", accept)).status).toBe(409);
  const html = await (await request(2, "/waivers")).text();
  const version = html.match(/name="version" value="(\w+)"/)?.[1];
  expect(
    (await request(2, "/waivers", "signature=wrong&version=" + version)).status,
  ).toBe(422);
  expect(
    (
      await request(
        2,
        "/waivers",
        "signature=second++person&version=" + version,
      )
    ).status,
  ).toBe(302);
  expect((await request(2, "/tickets/2.svg")).status).toBe(200);
  expect((await request(2, "/transfers", accept)).status).toBe(302);
  db.exec("UPDATE events SET waiver='new terms'");
  expect((await request(2, "/tickets/2.svg")).status).toBe(404);
  expect(
    (await request(2, "/waivers", "signature=Second+Person&version=" + version))
      .status,
  ).toBe(409);
  expect(await (await request(2, "/waivers/1.txt")).text()).toContain(
    "Read this",
  );
  expect((await request(1, "/waivers/1.txt")).status).toBe(404);
});
test("profile edits preserve legal identity and downloads are scoped to the purchaser", async () => {
  expect(
    (
      await request(
        1,
        "/account",
        "action=save&name=fake&preferred_name=%3Cx%3E",
      )
    ).status,
  ).toBe(302);
  expect(await (await request(1, "/account")).text()).toContain("&lt;x&gt;");
  const data = await (await request(1, "/account.json")).text();
  expect(data).toContain("First Person");
  expect(data).not.toContain("password_hash");
  expect(data).not.toContain("Second Person");
  expect(await (await request(1, "/orders/1.txt")).text()).toContain(
    "Weekend (#1)",
  );
  expect((await request(2, "/orders/1.txt")).status).toBe(404);
  expect(
    (await request(1, "/account", "action=delete&confirm=no")).status,
  ).toBe(422);
  db.exec("UPDATE events SET lockdown=1");
  expect(
    (await request(1, "/account", "action=save&preferred_name=x")).status,
  ).toBe(403);
  expect((await request(1, "/transfers", send)).status).toBe(403);
});
