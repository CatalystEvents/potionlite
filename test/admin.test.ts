import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { references } from "../src/admin";
import { roles } from "../src/access";
import { handle } from "../src/app";
import { parseCsv, toCsv } from "../src/csv";
import type { Query } from "../src/db";
import { flushMail, queueTaxReport } from "../src/mail";
import { show, toLocal, toUtc, validZone } from "../src/time";

const files = [...new Bun.Glob("migrations/*.sql").scanSync(".")].sort();
const schema = (
  await Promise.all(
    [...files, "test/showcase.sql"].map((f) => Bun.file(f).text()),
  )
).join("\n");
const config = {
  ORG_NAME: "Example",
  MAIL_FROM: "info@example.org",
  APP_URL: "https://example.org",
  DEFAULT_EVENT_ID: "17",
};
const now = new Date("2027-04-20T12:00:00Z");
let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON;" + schema);
  db.exec("DELETE FROM mail_queue");
});
afterEach(() => db.close());
const q: Query = async <T>(sql: string, ...args: (number | string)[]) =>
  db.query(sql).all(...args) as T[];
const one = (sql: string, ...args: (number | string)[]) =>
  db.query(sql).get(...args) as Record<string, any>;
const admin = "2".padStart(64, "0"),
  participant = "1".padStart(64, "0");
function visit(
  path: string,
  body?: Record<string, string> | [string, string][],
  token = admin,
  extra = {},
) {
  return handle(
    new Request(config.APP_URL + path, {
      method: body ? "POST" : "GET",
      headers: { cookie: "potion_session=" + token, origin: config.APP_URL },
      ...(body ? { body: new URLSearchParams(body) } : {}),
    }),
    { ...config, ...extra },
    q,
    now,
  );
}
const text = async (path: string, token = admin) =>
  (await visit(path, undefined, token)).text();
const eventForm = {
  name: "Lantern Lake",
  location: "Georgia",
  start_date: "2027-09-17",
  end_date: "2027-09-20",
  timezone: "America/New_York",
  tickets_per_sale: "4",
  dollars_per_vote: "2",
  votes_per_user: "10",
  volunteer_base_date: "2027-09-18",
  active: "on",
  volunteer_open: "on",
};
const typeForm = {
  name: "Child",
  price: "10",
  quantity: "5",
  max_per_user: "0",
  sale_start_date: "2027-04-01T09:00",
  sale_end_date: "2027-09-01T09:00",
};

test("every admin page renders for an administrator, and none for participants", async () => {
  for (const path of [
    "",
    "/events",
    "/events/create",
    "/events/17",
    "/events/17/edit",
    "/events/17/waiver",
    "/events/17/content",
    "/ticket-types",
    "/ticket-types/create",
    "/ticket-types/51",
    "/users",
    "/users/create",
    "/users/17",
    ...[
      "edit",
      "waivers",
      "orders",
      "carts",
      "transfers",
      "tickets",
      "reserved",
      "shifts",
      "scans",
      "stripe",
      "audits",
    ].map((t) => "/users/17/" + t),
    "/orders",
    "/orders/71",
    "/carts",
    "/carts/61",
    "/purchased-tickets",
    "/purchased-tickets/108",
    "/reserved-tickets",
    "/reserved-tickets/21",
    "/reserved-tickets/create",
    "/reserved-tickets/import",
    "/ticket-transfers",
    "/ticket-transfers/41",
    "/bans",
    "/bans/create",
    "/lockdown",
    "/audits",
    "/teams",
    "/teams/1/volunteers",
    "/teams/1/import",
    "/shifts",
    "/shift-types",
    "/calendar",
    "/art-projects",
  ]) {
    const response = await visit("/admin" + path);
    expect([path, response.status]).toEqual([path, 200]);
    expect(await response.text()).not.toMatch(/\bundefined\b|\[object|NaN/);
    expect((await visit("/admin" + path, undefined, participant)).status).toBe(
      403,
    );
  }
  for (const path of [
    "/nope",
    "/events/999",
    "/orders/9",
    "/users/17/nope",
    "/constructor",
  ])
    expect((await visit("/admin" + path)).status).toBe(404);
});
test("each role reaches only its own sections", async () => {
  const sections = [
    "events",
    "ticket-types",
    "users",
    "orders",
    "carts",
    "purchased-tickets",
    "reserved-tickets",
    "ticket-transfers",
    "teams",
    "shifts",
    "shift-types",
    "calendar",
    "art-projects",
    "bans",
    "lockdown",
    "audits",
  ];
  for (const [role, own] of Object.entries(roles)) {
    db.query("UPDATE users SET role=? WHERE id=17").run(role);
    db.exec(
      "INSERT OR IGNORE INTO sessions SELECT 'c386d8e8d07342f2e39e189c8e6c57bb205bb373fe4e3a6f69404a8bb767b417',17,17,'2027-09-21'",
    );
    for (const s of sections)
      expect([
        role,
        s,
        (await visit("/admin/" + s, undefined, participant)).status,
      ]).toEqual([role, s, own.includes(s) ? 200 : 403]);
    expect((await visit("/gate", undefined, participant)).status).toBe(403);
  }
  db.exec(
    "UPDATE users SET role='box-office,event-manager' WHERE id=17; INSERT INTO sessions SELECT 'c386d8e8d07342f2e39e189c8e6c57bb205bb373fe4e3a6f69404a8bb767b417',17,17,'2027-09-21'",
  );
  expect((await visit("/admin/events", undefined, participant)).status).toBe(
    200,
  );
  expect(
    (await visit("/admin/users/18/edit", undefined, participant)).status,
  ).toBe(404);
  expect(
    (await visit("/admin/users/18", { action: "delete" }, participant)).status,
  ).toBe(403);
  expect(
    (await visit("/admin/orders/71", { action: "refund" }, participant)).status,
  ).toBe(403);
  expect(
    (await visit("/admin/events/17", { action: "purge" }, participant)).status,
  ).toBe(403);
});
test("events are validated, audited and restorable, and the base date moves shifts", async () => {
  expect(
    (
      await visit("/admin/events/17/edit", {
        ...eventForm,
        end_date: "2027-01-01",
      })
    ).status,
  ).toBe(422);
  expect(
    (
      await visit("/admin/events/17/edit", {
        ...eventForm,
        timezone: "Mars/Base",
      })
    ).status,
  ).toBe(422);
  const before = one(
    "SELECT starts_at FROM volunteer_shifts WHERE id=82",
  ).starts_at;
  expect(before).toBe("2027-09-17 19:00:00");
  expect(
    (
      await visit("/admin/events/17/edit", {
        ...eventForm,
        name: "Renamed",
        signups_start: "2027-05-01T09:00",
        volunteer_base_date: "2027-09-19",
      })
    ).headers.get("location"),
  ).toBe("/admin/events/17?saved=1");
  expect(one("SELECT name,signups_start FROM events WHERE id=17")).toEqual({
    name: "Renamed",
    signups_start: "2027-05-01 13:00:00",
  });
  expect(
    one("SELECT starts_at FROM volunteer_shifts WHERE id=82").starts_at,
  ).toBe("2027-09-18 19:00:00");
  const audit = one("SELECT * FROM audit_log ORDER BY id DESC");
  expect(JSON.parse(audit.changes).name).toEqual(["Lantern Lake", "Renamed"]);
  expect(await text("/admin/events/17")).toContain("Restore old values");
  expect(
    (await visit("/admin/audits", { action: String(audit.id) })).status,
  ).toBe(302);
  expect(one("SELECT name FROM events WHERE id=17").name).toBe("Lantern Lake");
  const created = await visit("/admin/events/create", {
    ...eventForm,
    name: "Next year",
  });
  const id = Number(created.headers.get("location")!.match(/\d+/)![0]);
  expect((await visit("/admin/select", { event: String(id) })).status).toBe(
    302,
  );
  expect((await visit("/admin/ticket-types/51")).status).toBe(404);
  await visit("/admin/events/bulk", [
    ["id", String(id)],
    ["action", "deactivate"],
  ]);
  expect(one("SELECT active FROM events WHERE id=?", id).active).toBe(0);
});
test("signup window is enforced", async () => {
  db.exec(
    "UPDATE ticket_types SET transferable=1; UPDATE events SET signups_start='2027-04-21 00:00:00' WHERE id=17",
  );
  expect((await visit("/volunteer/81/signup", {}, participant)).status).toBe(
    409,
  );
  db.exec(
    "UPDATE events SET signups_start='2027-04-20 12:00:00',signups_end='2027-04-20 12:00:01' WHERE id=17",
  );
  expect((await visit("/volunteer/81/signup", {}, participant)).status).toBe(
    302,
  );
});
test("waivers and page content are sanitized, and signed waivers are frozen", async () => {
  expect(
    (
      await visit("/admin/events/17/waiver", {
        title: "New",
        content: "<p>Hi</p>",
      })
    ).status,
  ).toBe(409);
  db.exec("DELETE FROM signed_waivers");
  await visit("/admin/events/17/waiver", {
    title: "Release",
    content: '<p onclick="x">Agree</p><script>alert(1)</script>',
  });
  const { waiver, waiver_title } = one(
    "SELECT waiver,waiver_title FROM events WHERE id=17",
  );
  expect(waiver_title).toBe("Release");
  expect(waiver).toStartWith("<p>Agree</p>");
  expect(waiver).not.toMatch(/script>|onclick/);
  await visit("/admin/events/17/content", {
    page: "ticket-purchase",
    content: "<h2>Bring ID</h2>",
  });
  db.exec("UPDATE events SET lockdown=0 WHERE id=17");
  expect(await text("/purchase", participant)).toContain("<h2>Bring ID</h2>");
});
test("ticket types keep their price after a sale", async () => {
  expect(
    (await visit("/admin/ticket-types/create", { ...typeForm, price: "1.5" }))
      .status,
  ).toBe(422);
  expect(
    (
      await visit("/admin/ticket-types/create", {
        ...typeForm,
        sale_end_date: "2027-03-01T00:00",
      })
    ).status,
  ).toBe(422);
  await visit("/admin/ticket-types/create", typeForm);
  const t = one("SELECT * FROM ticket_types ORDER BY id DESC");
  expect([t.event_id, t.price, t.sale_start_date, t.active]).toEqual([
    17,
    10,
    "2027-04-01 13:00:00",
    0,
  ]);
  await visit(`/admin/ticket-types/51`, {
    ...typeForm,
    name: "Weekend",
    price: "1",
  });
  expect(one("SELECT name,price FROM ticket_types WHERE id=51")).toEqual({
    name: "Weekend",
    price: 145,
  });
});
test("reservations notify once, honor free tickets, and can be imported", async () => {
  await visit("/admin/reserved-tickets/create", {
    ticket_type_id: "54",
    email: "River@example.org",
    count: "3",
    note: "Crew",
  });
  expect(
    one(
      "SELECT count(*) n FROM reserved_tickets WHERE note='Crew' AND user_id=18 AND expiration_date='2027-04-27 12:00:00'",
    ).n,
  ).toBe(3);
  expect(one("SELECT count(*) n FROM notifications WHERE user_id=18").n).toBe(
    1,
  );
  expect(
    (
      await visit("/admin/reserved-tickets/create", {
        ticket_type_id: "9",
        email: "a@example.org",
      })
    ).status,
  ).toBe(422);
  const bad = await visit("/admin/reserved-tickets/import", {
    rows: "email,ticket_type\nnew@example.org,Crew weekend pass\nx,Other",
  });
  expect(bad.status).toBe(422);
  expect(await bad.text()).toContain("Row 3: invalid email");
  const good = await visit("/admin/reserved-tickets/import", {
    rows: 'email,ticket_type,count,note,expiration_date\nnew@example.org,crew weekend pass,2,"Art, north",2027-08-01',
  });
  expect(good.status).toBe(302);
  expect(
    one(
      "SELECT count(*) n,min(expiration_date) d FROM reserved_tickets WHERE email='new@example.org' AND note='Art, north'",
    ),
  ).toEqual({ n: 2, d: "2027-08-02 03:59:00" });
  db.exec("UPDATE ticket_types SET price=0 WHERE id=54");
  db.exec(
    "INSERT INTO reserved_tickets(ticket_type_id,user_id,expiration_date) VALUES(54,18,'2999-01-01 00:00:00')",
  );
  const free = one("SELECT max(id) id FROM reserved_tickets").id;
  expect(
    one(
      "SELECT user_id FROM purchased_tickets WHERE reserved_ticket_id=?",
      free,
    ),
  ).toEqual({ user_id: 18 });
  expect(
    (await visit(`/admin/reserved-tickets/${free}`, { action: "delete" }))
      .status,
  ).toBe(409);
  expect(
    (await visit("/admin/reserved-tickets/21", { action: "delete" })).status,
  ).toBe(302);
  await visit("/admin/reserved-tickets/bulk", [
    ["id", "22"],
    ["action", "expire"],
    ["expiration_date", "2027-08-30T12:00"],
  ]);
  expect(
    one("SELECT expiration_date FROM reserved_tickets WHERE id=22")
      .expiration_date,
  ).toBe("2027-08-30 16:00:00");
});
test("users can be created with roles, protected from self lockout, banned and purged", async () => {
  const form = {
    name: "Sam Staff",
    email: "Sam@example.org",
    verified: "on",
    role_accountant: "on",
    "role_box-office": "on",
  };
  expect(
    (await visit("/admin/users/create", { ...form, password: "short" })).status,
  ).toBe(422);
  await visit("/admin/users/create", {
    ...form,
    password: "correct horse battery",
  });
  const sam = one("SELECT * FROM users WHERE email='sam@example.org'");
  expect(sam.role).toBe("box-office,accountant");
  const signedIn = await handle(
    new Request(config.APP_URL + "/login", {
      method: "POST",
      headers: { origin: config.APP_URL },
      body: new URLSearchParams({
        email: "sam@example.org",
        token: "correct horse battery",
      }),
    }),
    config,
    q,
    now,
  );
  expect(signedIn.headers.get("location")).toBe("/");
  expect(
    one("SELECT changes FROM audit_log ORDER BY id DESC").changes,
  ).not.toMatch(/pbkdf2|horse/);
  expect((await visit("/admin/users/create", form)).status).toBe(409);
  expect(
    (
      await visit("/admin/users/18/edit", {
        name: "River",
        email: "sam@example.org",
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await visit("/admin/users/1/edit", {
        name: "Avery",
        email: "admin@example.org",
      })
    ).status,
  ).toBe(422);
  expect((await visit("/admin/users/1", { action: "delete" })).status).toBe(
    422,
  );
  expect(
    (
      await visit("/admin/bans/create", {
        email: "admin@example.org",
        reason: "x",
      })
    ).status,
  ).toBe(404);
  await visit("/admin/users/17", { action: "ban", reason: "Unsafe" });
  expect(
    (await visit("/", undefined, participant)).headers.get("location"),
  ).toBe("/login");
  await visit("/admin/users/17", { action: "unban" });
  expect(one("SELECT count(*) n FROM bans WHERE lifted_at IS NULL").n).toBe(0);
  await visit(`/admin/users/${sam.id}`, { action: "delete" });
  expect(
    (await visit(`/admin/users/${sam.id}`, { action: "purge" })).status,
  ).toBe(302);
  expect(one("SELECT count(*) n FROM users WHERE id=?", sam.id).n).toBe(0);
  await visit("/admin/users/18", { action: "delete" });
  expect((await visit("/admin/users/18", { action: "purge" })).status).toBe(
    409,
  );
});
test("permanent deletion checks every foreign key in the schema", () => {
  const found: Record<string, string[]> = {
    users: [],
    events: [],
    ticket_types: [],
  };
  for (const { name } of db
    .query("SELECT name FROM sqlite_master WHERE type='table'")
    .all() as { name: string }[])
    for (const k of db
      .query(`SELECT * FROM pragma_foreign_key_list('${name}')`)
      .all() as Record<string, string>[])
      if (found[k.table] && k.on_delete !== "CASCADE")
        found[k.table].push(name + "." + k.from);
  for (const [table, list] of Object.entries(found))
    expect(references[table].map((r) => r.join(".")).sort()).toEqual(
      list.sort(),
    );
});
test("refunds go through Stripe once, void tickets and notify the buyer", async () => {
  const keys = { STRIPE_SECRET_KEY: "test" };
  expect(
    (await visit("/admin/orders/71", { action: "refund" }, admin, keys)).status,
  ).toBe(409);
  db.exec("UPDATE orders SET stripe_payment_intent_id='pi_1' WHERE id=71");
  const mock = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("{}", { status: 402 }),
  );
  try {
    expect(
      (await visit("/admin/orders/71", { action: "refund" }, admin, keys))
        .status,
    ).toBe(502);
    expect(one("SELECT refunded FROM orders WHERE id=71").refunded).toBe(0);
    mock.mockResolvedValue(Response.json({ status: "succeeded" }));
    expect(
      (await visit("/admin/orders/71", { action: "refund" }, admin, keys))
        .status,
    ).toBe(302);
    const init = mock.mock.calls.at(-1)![1]!;
    expect((init.body as URLSearchParams).get("amount")).toBe("14500");
    expect(init.headers).toMatchObject({
      "Idempotency-Key": "potion-refund-71",
    });
    expect(
      (await visit("/admin/orders/71", { action: "refund" }, admin, keys))
        .status,
    ).toBe(409);
  } finally {
    mock.mockRestore();
  }
  expect(
    one(
      "SELECT deleted_at IS NOT NULL gone FROM purchased_tickets WHERE id=108",
    ).gone,
  ).toBe(1);
  expect(
    one("SELECT title FROM notifications WHERE user_id=17").title,
  ).toContain("refunded");
  expect(await text("/admin/orders/71")).toContain("(Refunded)");
});
test("an order with a transferred ticket cannot be refunded", async () => {
  db.exec(
    "UPDATE orders SET stripe_payment_intent_id='pi_1' WHERE id=71; UPDATE purchased_tickets SET user_id=18 WHERE id=108",
  );
  const response = await visit(
    "/admin/orders/71",
    { action: "refund" },
    admin,
    { STRIPE_SECRET_KEY: "test" },
  );
  expect([response.status, (await response.text()).includes("#108")]).toEqual([
    409,
    true,
  ]);
});
test("expired checkouts can be completed and pending transfers deleted", async () => {
  expect((await visit("/admin/carts/61", { action: "complete" })).status).toBe(
    409,
  );
  db.exec(`INSERT INTO carts(id,user_id,event_id,created_at,expiration_date,selection,total,status) VALUES(70,18,17,'2026-01-01 00:00:00','2026-01-01 00:10:00','[{"id":51,"reservation":null,"quantity":2,"price":145,"name":"Weekend pass"}]',290,'expired');
 UPDATE carts SET stripe_checkout_id='cs_1' WHERE id=70`);
  expect(
    (await visit("/admin/carts/70", { action: "complete" })).headers.get(
      "location",
    ),
  ).toMatch(/^\/admin\/orders\/\d+/);
  expect(
    one(
      "SELECT count(*) n FROM purchased_tickets WHERE user_id=18 AND ticket_type_id=51",
    ).n,
  ).toBe(2);
  expect((await visit("/admin/carts/70", { action: "complete" })).status).toBe(
    409,
  );
  expect(
    (await visit("/admin/ticket-transfers/41", { action: "delete" })).status,
  ).toBe(302);
  expect((await visit("/admin/ticket-transfers/41")).status).toBe(404);
});
test("lockdown freezes participants and staff until it is lifted", async () => {
  await visit("/admin/lockdown", { lockdown: "on", banner: "Gone <offline>" });
  expect(await text("/", participant)).toContain("Gone &lt;offline&gt;");
  expect(
    (await visit("/profile/account", { name: "x" }, participant)).status,
  ).toBe(423);
  expect((await visit("/admin/ticket-types/create", typeForm)).status).toBe(
    423,
  );
  expect((await visit("/admin/teams", { name: "New" })).status).toBe(423);
  await visit("/admin/lockdown", { banner: "" });
  expect((await visit("/admin/ticket-types/create", typeForm)).status).toBe(
    302,
  );
});
test("dashboard totals follow the filters", async () => {
  const range = "/admin?start=2026-09-25&end=2026-10-05";
  expect(await text(range)).toContain("$145.00");
  db.exec("UPDATE orders SET refunded=1");
  expect(await text(range + "&refunds=no")).toContain("$0.00");
  expect(await text(range)).toContain("1 tickets sold");
  expect(await text("/admin?by=hour")).toContain("per hour");
});
test("shifts import and export by team", async () => {
  const team = one("SELECT id FROM teams WHERE name='Lantern workshop'").id;
  const base = `/admin/teams/${team}`;
  const rows =
    "Shift Type,Date,Start Time,End Time,Num Spots,Location\nTeardown,2027-09-20,10:00 PM,1:00 AM,4,Boathouse";
  expect(
    (await visit(base + "/import", { rows: rows.replace("10:00 PM", "25:00") }))
      .status,
  ).toBe(422);
  expect((await visit(base + "/import", { rows })).status).toBe(302);
  expect(
    one(
      "SELECT starts_at,ends_at,num_spots FROM volunteer_shifts WHERE role='Teardown'",
    ),
  ).toEqual({
    starts_at: "2027-09-21 02:00:00",
    ends_at: "2027-09-21 05:00:00",
    num_spots: 4,
  });
  const csv = await visit(base + "/volunteers.csv");
  expect(csv.headers.get("content-type")).toContain("text/csv");
  expect(await csv.text()).toContain("Jordan Lake <jordan@example.org>");
});
test("quiet shift changes skip the notification", async () => {
  const s = one("SELECT shift_type_id FROM volunteer_shifts WHERE id=82");
  const form = {
    shift_type_id: String(s.shift_type_id),
    starts_at: "2027-09-17T16:00",
    num_spots: "2",
    length: "60",
  };
  const count = () =>
    one("SELECT count(*) n FROM notifications WHERE user_id=17").n;
  await visit("/admin/shifts/82", { ...form, quiet: "on" });
  expect(count()).toBe(0);
  await visit("/admin/shifts/82", { ...form, starts_at: "2027-09-17T17:00" });
  expect(count()).toBe(1);
  await visit("/admin/shifts/82/delete", { action: "quiet" });
  expect([
    count(),
    one("SELECT count(*) n FROM volunteer_shifts WHERE id=82").n,
  ]).toEqual([1, 0]);
});
test("participants switch only between visible events", async () => {
  db.exec(
    "INSERT INTO events(id,name,start_date,end_date,active) VALUES(18,'Second','2028-01-01','2028-01-02',1),(19,'Hidden','2028-01-01','2028-01-02',0)",
  );
  expect(await text("/", participant)).toContain('action="/select"');
  await visit("/select", { event: "19" }, participant);
  expect(await text("/", participant)).toContain("Welcome to Lantern Lake");
  await visit("/select", { event: "18" }, participant);
  expect(await text("/", participant)).not.toContain("Welcome to Lantern Lake");
});
test("queued mail is delivered in one batch and retried after a failure", async () => {
  await visit("/admin/users/bulk", [
    ["id", "17"],
    ["id", "18"],
    ["action", "email"],
    ["subject", "Gate hours"],
    ["content", "Open at noon"],
  ]);
  expect(one("SELECT count(*) n FROM mail_queue").n).toBe(2);
  db.exec("UPDATE mail_queue SET created_at=datetime('now')");
  const mail = { ...config, RESEND_API_KEY: "test" };
  const error = spyOn(console, "error").mockImplementation(() => {});
  const mock = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("", { status: 500 }),
  );
  try {
    await flushMail(mail, q);
    expect(one("SELECT count(*) n,max(attempts) a FROM mail_queue")).toEqual({
      n: 2,
      a: 1,
    });
    mock.mockResolvedValue(Response.json({}));
    await flushMail(mail, q);
    const sent = JSON.parse(mock.mock.calls[1][1]!.body as string);
    expect(sent.map((m: { to: string[] }) => m.to[0])).toEqual([
      "jordan@example.org",
      "river@example.org",
    ]);
    expect(one("SELECT count(*) n FROM mail_queue").n).toBe(0);
  } finally {
    mock.mockRestore();
    error.mockRestore();
  }
  db.exec(
    "UPDATE users SET role='accountant' WHERE id=19; UPDATE orders SET tax=5 WHERE id=71",
  );
  await queueTaxReport(q, "2026-11-01 12:00:00");
  expect(one("SELECT email,subject,body FROM mail_queue")).toEqual({
    email: "quinn@example.org",
    subject: "Sales tax report for 10/2026",
    body: "Revenue: $140.00\nSales tax collected: $5.00",
  });
});
test("time zones and CSV round trip", () => {
  for (const [local, tz, utc] of [
    ["2027-07-01T12:00", "America/New_York", "2027-07-01 16:00:00"],
    ["2027-01-01T12:00", "America/New_York", "2027-01-01 17:00:00"],
    ["2027-07-01T12:00", "America/Los_Angeles", "2027-07-01 19:00:00"],
    ["2027-07-01T12:00", "Asia/Kolkata", "2027-07-01 06:30:00"],
    ["2027-07-01T12:00", "UTC", "2027-07-01 12:00:00"],
  ]) {
    expect(toUtc(local, tz)).toBe(utc);
    expect(toLocal(utc, tz)).toBe(local);
  }
  expect(toUtc("2027-02-30T12:00", "UTC")).toBeNull();
  expect(show("2027-07-01 16:05:00", "America/New_York")).toBe(
    "Jul 1, 2027 12:05 PM EDT",
  );
  expect(validZone("Nope/Zone")).toBe(false);
  expect(parseCsv('A b,c\r\n"x, ""y""\nz",2\n\n')).toEqual([
    { a_b: 'x, "y"\nz', c: "2" },
  ]);
  expect(toCsv([["=1+1", 'a"b', 3]])).toBe('\'=1+1,"a""b",3');
});
