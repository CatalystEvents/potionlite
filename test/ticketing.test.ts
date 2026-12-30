// The contract with the ticket service, and the staff actions which surround it.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { handle } from "../src/app";
import type { Query } from "../src/db";
import { sign } from "../src/tickets/ticketbrew";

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
  TICKETBREW_URL: "https://tickets.example.org",
  TICKETBREW_SECRET: "test-secret-shared-with-the-service",
};
const now = new Date("2027-04-20T12:00:00Z");
const buyer = "1".padStart(64, "0"),
  staff = "2".padStart(64, "0"),
  other = "3".padStart(64, "0");
let db: Database;
let sessions: any[];
let remote: ReturnType<typeof spyOn>;

beforeEach(() => {
  db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON;" + schema);
  db.exec(`DELETE FROM mail_queue;
UPDATE events SET tickets_locked=0,waiver=NULL,tickets_per_sale=4 WHERE id=17;
UPDATE ticket_types SET active=0 WHERE event_id=17;
UPDATE settings SET ticketing='ticketbrew';
INSERT INTO ticket_types(id,event_id,name,price,quantity,active,transferable,sale_start_date,sale_end_date) VALUES
 (900,17,'Test pass',50,3,1,1,'2027-01-01 00:00:00','2027-09-01 00:00:00'),
 (901,17,'Free pass',0,5,1,0,'2027-01-01 00:00:00','2027-09-01 00:00:00');
INSERT INTO users(id,email,name) VALUES(950,'other@example.org','Oli Other');`);
  db.query("INSERT INTO sessions VALUES(?,950,17,'2028-01-01 00:00:00')").run(
    new Bun.CryptoHasher("sha256").update(other).digest("hex"),
  );
  sessions = [];
  remote = spyOn(globalThis, "fetch").mockImplementation((async (
    url: string,
    init: RequestInit,
  ) => {
    sessions.push({
      url,
      body: JSON.parse(init.body as string),
      headers: init.headers,
      raw: init.body,
    });
    return Response.json({ url: "https://tickets.example.org/s/abc" });
  }) as typeof fetch);
});
afterEach(() => {
  remote.mockRestore();
  db.close();
});

const q: Query = async <T>(sql: string, ...args: (number | string)[]) =>
  db.query(sql).all(...args) as T[];
const all = (sql: string, ...args: (number | string)[]) =>
  db.query(sql).all(...args) as Record<string, any>[];
const one = (sql: string, ...args: (number | string)[]) => all(sql, ...args)[0];
function visit(
  path: string,
  token = buyer,
  body?: Record<string, string> | [string, string][],
  extra: object = {},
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
async function call(
  op: string,
  input: object,
  { secret = config.TICKETBREW_SECRET, age = 0 } = {},
) {
  const path = "/api/ticketing/" + op,
    body = JSON.stringify(input);
  const response = await handle(
    new Request(config.APP_URL + path, {
      method: "POST",
      headers: {
        "x-ticketing-signature": sign(
          secret,
          "POST",
          path,
          body,
          Math.floor(Date.now() / 1000) - age,
        ),
      },
      body,
    }),
    config,
    q,
    now,
  );
  return { status: response.status, data: (await response.json()) as any };
}
async function leave(path: string, token = buyer) {
  const response = await visit(path, token);
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(
    "https://tickets.example.org/s/abc",
  );
  return sessions.at(-1).body.handoff as string;
}
const items = (quantity: number, id = 900) => [
  { id, reservation: null, quantity },
];
const priced = (quantity: number) => ({
  items: items(quantity),
  subtotal_cents: 5000 * quantity,
  tax_cents: 350,
  fees_cents: 200,
});
async function buy(quantity = 1, token = buyer, session = "cs_1") {
  const handoff = await leave("/tickets/buy", token);
  const { cart } = (await call("hold", { handoff, ...priced(quantity) })).data;
  await call("checkout", {
    handoff,
    cart_id: cart.id,
    stripe_checkout_id: session,
  });
  const paid = {
    cart_id: cart.id,
    stripe_checkout_id: session,
    payment_intent: "pi_" + session,
    paid_cents: cart.total_cents,
  };
  return { handoff, cart, paid, result: await call("complete", paid) };
}
const owned = (user = 17, type = 900) =>
  one(
    "SELECT count(*) n FROM purchased_tickets WHERE user_id=? AND ticket_type_id=? AND deleted_at IS NULL",
    user,
    type,
  ).n;

test("without a configured service nothing is offered or accepted", async () => {
  const off = { TICKETBREW_URL: undefined };
  expect((await visit("/tickets/buy", buyer, undefined, off)).status).toBe(404);
  const home = await visit("/", buyer, undefined, off);
  expect(await home.text()).not.toContain("Purchase Tickets");
  expect(home.headers.get("content-security-policy")).toContain(
    "form-action 'self' https://checkout.stripe.com;",
  );
  const api = await handle(
    new Request(config.APP_URL + "/api/ticketing/catalog", {
      method: "POST",
      body: "{}",
    }),
    { ...config, ...off },
    q,
    now,
  );
  expect(api.status).toBe(404);
});

test("leaving for the service creates a signed session for the signed-in person", async () => {
  const home = await visit("/");
  expect(await home.text()).toContain("Purchase Tickets");
  expect(home.headers.get("content-security-policy")).toContain(
    "form-action 'self' https://tickets.example.org https://checkout.stripe.com;",
  );
  const handoff = await leave("/tickets/buy");
  const sent = sessions[0];
  expect(sent.url).toBe("https://tickets.example.org/api/sessions");
  const seconds = Number(
    /t=(\d+)/.exec(sent.headers["X-Ticketing-Signature"])![1],
  );
  expect(sent.headers["X-Ticketing-Signature"]).toBe(
    sign(config.TICKETBREW_SECRET, "POST", "/api/sessions", sent.raw, seconds),
  );
  expect(sent.body).toMatchObject({
    purpose: "purchase",
    return_url: "https://example.org/profile",
  });
  expect(handoff).toMatch(/^[0-9a-f]{64}$/);
  expect(one("SELECT user_id FROM handoffs WHERE id=?", handoff).user_id).toBe(
    17,
  );
});

test("an unreachable service is reported, and sales respect lockdown and the waiver", async () => {
  remote.mockImplementation((async () => {
    throw Error("down");
  }) as unknown as typeof fetch);
  expect((await visit("/tickets/buy")).status).toBe(503);
  db.exec("UPDATE events SET waiver='<p>Agree</p>' WHERE id=17");
  const gate = await (await visit("/tickets/buy")).text();
  expect(gate).toContain("Sign and continue");
  db.exec("UPDATE events SET tickets_locked=1 WHERE id=17");
  expect(await (await visit("/tickets/buy")).text()).toContain(
    "Ticket sales are closed",
  );
});

test("signing the waiver continues to ticket selection", async () => {
  db.exec(
    "UPDATE events SET waiver='<p>Agree</p>' WHERE id=17; UPDATE users SET name='Jordan Lake' WHERE id=17",
  );
  const page = await (await visit("/tickets/buy")).text();
  const version = /name="version" value="([0-9a-f]+)"/.exec(page)![1];
  const signed = await visit("/profile/waivers", buyer, {
    version,
    next: "buy",
    signature: "Jordan Lake",
  });
  expect(signed.headers.get("location")).toBe("/tickets/buy");
  await leave("/tickets/buy");
});

test("the API needs a fresh, correct signature and a matching visit", async () => {
  const handoff = await leave("/tickets/buy");
  expect((await call("catalog", { handoff })).status).toBe(200);
  expect((await call("catalog", { handoff }, { secret: "x" })).status).toBe(
    401,
  );
  expect((await call("catalog", { handoff }, { age: 600 })).status).toBe(401);
  expect((await call("catalog", { handoff: "0".repeat(64) })).status).toBe(410);
  expect((await call("tickets", { handoff })).status).toBe(410);
  expect((await call("refund-quote", { handoff })).status).toBe(410);
  db.query(
    "INSERT INTO bans(user_id,reason,created_at) VALUES(17,'x','2027-04-01 00:00:00')",
  ).run();
  expect((await call("catalog", { handoff })).status).toBe(410);
});

test("a purchase holds, charges and issues tickets exactly once", async () => {
  const before = owned();
  const { cart, paid, result } = await buy(2);
  expect(cart.total_cents).toBe(10550);
  expect(result.status).toBe(200);
  expect(owned()).toBe(before + 2);
  const order = one("SELECT * FROM orders WHERE id=?", result.data.order_id);
  expect([order.total, order.tax, order.fees]).toEqual([105.5, 3.5, 2]);
  expect(order.stripe_payment_intent_id).toBe("pi_cs_1");
  const again = await call("complete", paid);
  expect(again.data.order_id).toBe(result.data.order_id);
  expect(owned()).toBe(before + 2);
  expect(
    all("SELECT * FROM notifications WHERE title='Order completed'").length,
  ).toBe(1);
  const profile = await (
    await visit("/profile?order=" + result.data.order_id)
  ).text();
  expect(profile).toContain("Thank you! Order #" + result.data.order_id);
});

test("payments must match the cart", async () => {
  const handoff = await leave("/tickets/buy");
  const { cart } = (await call("hold", { handoff, ...priced(1) })).data;
  // A paid cart cannot be completed for free.
  expect(
    (await call("complete", { handoff, cart_id: cart.id, paid_cents: 0 }))
      .status,
  ).toBe(409);
  await call("checkout", {
    handoff,
    cart_id: cart.id,
    stripe_checkout_id: "cs_2",
  });
  for (const change of [{ paid_cents: 1 }, { stripe_checkout_id: "cs_other" }])
    expect(
      (
        await call("complete", {
          cart_id: cart.id,
          stripe_checkout_id: "cs_2",
          paid_cents: cart.total_cents,
          ...change,
        })
      ).status,
    ).toBe(409);
});

test("competing buyers cannot oversell, and limits and prices are enforced", async () => {
  const mine = await leave("/tickets/buy"),
    theirs = await leave("/tickets/buy", other);
  expect((await call("hold", { handoff: mine, ...priced(2) })).status).toBe(
    200,
  );
  expect((await call("hold", { handoff: theirs, ...priced(2) })).status).toBe(
    409,
  );
  expect((await call("hold", { handoff: theirs, ...priced(1) })).status).toBe(
    200,
  );
  // One cart at a time per person.
  expect((await call("hold", { handoff: theirs, ...priced(1) })).status).toBe(
    409,
  );
  db.exec("DELETE FROM cart_items; DELETE FROM carts");
  expect(
    (
      await call("hold", {
        handoff: mine,
        ...priced(1),
        subtotal_cents: 100,
      })
    ).status,
  ).toBe(409);
  db.exec("UPDATE events SET tickets_per_sale=1 WHERE id=17");
  expect((await call("hold", { handoff: mine, ...priced(2) })).status).toBe(
    409,
  );
  db.exec("UPDATE events SET lockdown=1 WHERE id=17");
  expect((await call("hold", { handoff: mine, ...priced(1) })).status).toBe(
    409,
  );
});

test("a hold with a payment session is only released with that session", async () => {
  const handoff = await leave("/tickets/buy");
  const { cart } = (await call("hold", { handoff, ...priced(1) })).data;
  await call("checkout", {
    handoff,
    cart_id: cart.id,
    stripe_checkout_id: "cs_3",
  });
  const status = () =>
    one("SELECT status FROM carts WHERE id=?", cart.id).status;
  await call("release", { cart_id: cart.id });
  expect(status()).toBe("checkout");
  expect((await call("catalog", { handoff })).data.cart.id).toBe(cart.id);
  await call("release", { cart_id: cart.id, stripe_checkout_id: "cs_3" });
  expect(status()).toBe("expired");
});

test("free tickets need no payment, only their owner's visit", async () => {
  const handoff = await leave("/tickets/buy");
  const { cart } = (
    await call("hold", {
      handoff,
      items: items(2, 901),
      subtotal_cents: 0,
      tax_cents: 0,
      fees_cents: 0,
    })
  ).data;
  expect(
    (await call("complete", { cart_id: cart.id, paid_cents: 0 })).status,
  ).toBe(422);
  const theirs = await leave("/tickets/buy", other);
  expect(
    (
      await call("complete", {
        handoff: theirs,
        cart_id: cart.id,
        paid_cents: 0,
      })
    ).status,
  ).toBe(409);
  expect(
    (await call("complete", { handoff, cart_id: cart.id, paid_cents: 0 }))
      .status,
  ).toBe(200);
  expect(owned(17, 901)).toBe(2);
});

test("a reserved ticket is bought through the service", async () => {
  db.exec(
    "INSERT INTO reserved_tickets(id,ticket_type_id,user_id,expiration_date) VALUES(960,900,17,'2027-08-01 00:00:00')",
  );
  const handoff = await leave("/tickets/buy?reserved=960");
  expect(sessions.at(-1).body.subject).toBe(960);
  const catalog = (await call("catalog", { handoff })).data;
  expect(
    catalog.offers.find((o: any) => o.reservation === 960).price_cents,
  ).toBe(5000);
  const { cart } = (
    await call("hold", {
      handoff,
      items: [{ id: 900, reservation: 960, quantity: 1 }],
      subtotal_cents: 5000,
      tax_cents: 0,
      fees_cents: 0,
    })
  ).data;
  await call("checkout", {
    handoff,
    cart_id: cart.id,
    stripe_checkout_id: "cs_r",
  });
  await call("complete", {
    cart_id: cart.id,
    stripe_checkout_id: "cs_r",
    payment_intent: "pi_r",
    paid_cents: 5000,
  });
  expect(
    one("SELECT user_id FROM purchased_tickets WHERE reserved_ticket_id=960")
      .user_id,
  ).toBe(17);
});

test("a transfer started on the service is accepted in Potion Lite", async () => {
  await buy(1);
  const ticket = one(
    "SELECT max(id) id FROM purchased_tickets WHERE user_id=17 AND ticket_type_id=900",
  ).id;
  const handoff = await leave("/tickets/transfer?purchased=" + ticket);
  const list = (await call("tickets", { handoff })).data;
  expect(list.selected).toBe(ticket);
  expect(list.tickets.map((t: any) => t.id)).toContain(ticket);
  const send = {
    handoff,
    recipient_email: "other@example.org",
    tickets: [{ kind: "purchasedTicket", id: ticket }],
  };
  expect((await call("transfer", send)).status).toBe(200);
  expect((await call("transfer", send)).status).toBe(409);
  const id = one("SELECT max(id) id FROM ticket_transfers").id;
  await visit("/profile/transfers", other, {
    action: "accept",
    id: String(id),
  });
  expect(
    one("SELECT user_id FROM purchased_tickets WHERE id=?", ticket).user_id,
  ).toBe(950);
});

test("an administrator refunds through the service", async () => {
  const { result } = await buy(1);
  const order = result.data.order_id;
  const before = owned();
  expect(
    (
      await visit("/admin/orders/" + order, buyer, {
        action: "start-refund",
        _event: "17",
      })
    ).status,
  ).toBe(403);
  const left = await visit("/admin/orders/" + order, staff, {
    action: "start-refund",
    _event: "17",
  });
  expect(left.headers.get("location")).toBe(
    "https://tickets.example.org/s/abc",
  );
  const handoff = sessions.at(-1).body.handoff;
  const quote = (await call("refund-quote", { handoff })).data;
  expect(quote.blocked).toBeNull();
  expect(quote.order.total_cents).toBe(5550);
  const done = { handoff, order_id: order, payment_intent: "pi_cs_1" };
  expect(
    (await call("refunded", { ...done, payment_intent: "pi_no" })).status,
  ).toBe(404);
  expect((await call("refunded", done)).status).toBe(200);
  expect((await call("refunded", done)).status).toBe(200);
  expect(owned()).toBe(before - 1);
  expect((await call("refund-quote", { handoff })).data.blocked).toContain(
    "already been refunded",
  );
});

test("a moved ticket blocks a refund", async () => {
  const { result } = await buy(1);
  db.query(
    "UPDATE purchased_tickets SET user_id=950 WHERE id=(SELECT ticket_id FROM order_tickets WHERE order_id=?)",
  ).run(result.data.order_id);
  await visit("/admin/orders/" + result.data.order_id, staff, {
    action: "start-refund",
    _event: "17",
  });
  expect(sessions.filter((s) => s.body.purpose === "refund").length).toBe(0);
});

test("payment records are listed for the Stripe Data tab", async () => {
  await buy(1);
  const left = await visit("/admin/users/17/stripe", staff);
  expect(left.status).toBe(302);
  const handoff = sessions.at(-1).body.handoff;
  const data = (await call("payments", { handoff })).data;
  expect(data.carts[0].stripe_checkout_id).toBe("cs_1");
});

const act = (path: string, body: Record<string, string> | [string, string][]) =>
  visit(path, staff, [
    ...(Array.isArray(body) ? body : Object.entries(body)),
    ["_event", "17"],
  ] as [string, string][]);

test("staff void, restore and delete tickets", async () => {
  const path = "/admin/purchased-tickets/31";
  const deleted = () =>
    one("SELECT deleted_at FROM purchased_tickets WHERE id=31")?.deleted_at;
  expect((await act(path, { action: "delete" })).status).toBe(302);
  expect(deleted()).toBeTruthy();
  expect((await act(path, { action: "restore" })).status).toBe(302);
  expect(deleted()).toBeNull();
  expect((await act(path, { action: "purge" })).status).toBe(409);
  await act("/admin/purchased-tickets/bulk", { action: "delete", id: "31" });
  await act(path, { action: "purge" });
  expect(one("SELECT 1 FROM purchased_tickets WHERE id=31")).toBeUndefined();
});

test("staff delete signed waivers and paid orders are protected", async () => {
  await act("/admin/waivers/bulk", { action: "delete", id: "91" });
  expect(one("SELECT 1 FROM signed_waivers WHERE id=91")).toBeUndefined();
  const { result } = await buy(1);
  const id = String(result.data.order_id);
  expect(
    (await act("/admin/orders/bulk", { action: "delete", id })).status,
  ).toBe(409);
  db.query("UPDATE orders SET refunded=1 WHERE id=?").run(Number(id));
  expect(
    (await act("/admin/orders/bulk", { action: "delete", id })).status,
  ).toBe(302);
  expect(one("SELECT 1 FROM orders WHERE id=?", Number(id))).toBeUndefined();
});

test("staff complete and delete expired carts, never live ones", async () => {
  const handoff = await leave("/tickets/buy");
  const { cart } = (await call("hold", { handoff, ...priced(1) })).data;
  await call("checkout", {
    handoff,
    cart_id: cart.id,
    stripe_checkout_id: "cs_4",
  });
  const id = String(cart.id);
  expect(
    (await act("/admin/carts/bulk", { action: "delete", id })).status,
  ).toBe(409);
  await call("release", { cart_id: cart.id, stripe_checkout_id: "cs_4" });
  const before = owned();
  expect((await act("/admin/carts/" + id, { action: "complete" })).status).toBe(
    302,
  );
  expect(owned()).toBe(before + 1);
  db.exec(
    "INSERT INTO carts(id,expiration_date,status) VALUES(970,'2027-01-01 00:00:00','expired')",
  );
  expect(
    (await act("/admin/carts/bulk", { action: "delete", id: "970" })).status,
  ).toBe(302);
  expect(one("SELECT 1 FROM carts WHERE id=970")).toBeUndefined();
});

test("staff move a shift to another day without changing its time", async () => {
  const shift = () =>
    one(
      "SELECT id,starts_at,ends_at,shift_type_id FROM volunteer_shifts WHERE event_id=17 AND shift_type_id IS NOT NULL ORDER BY id LIMIT 1",
    );
  const before = shift();
  const response = await act(`/admin/shifts/${before.id}/move`, {
    date: "2027-09-25",
    quiet: "on",
  });
  expect(response.headers.get("location")).toBe(
    "/admin/calendar?date=2027-09-25",
  );
  const after = shift();
  expect(after.starts_at.slice(11)).toBe(before.starts_at.slice(11));
  expect(after.starts_at).not.toBe(before.starts_at);
  const length = (s: any) => Date.parse(s.ends_at) - Date.parse(s.starts_at);
  expect(length(after)).toBe(length(before));
});

test("art projects and deleted users can be removed in bulk", async () => {
  const project = one(
    "SELECT id FROM art_projects WHERE event_id=17 AND deleted_at IS NULL",
  ).id;
  await act("/admin/art-projects/bulk-adjustments", {
    action: "delete",
    delete: String(project),
  });
  expect(
    one("SELECT deleted_at FROM art_projects WHERE id=?", project).deleted_at,
  ).toBeTruthy();
  db.exec(
    "DELETE FROM sessions WHERE user_id=950; UPDATE users SET deleted_at='2027-01-01 00:00:00' WHERE id=950",
  );
  await act("/admin/users/bulk", { action: "purge", id: "950" });
  expect(one("SELECT 1 FROM users WHERE id=950")).toBeUndefined();
});

test("gate staff create a free ticket only with the admin password", async () => {
  db.exec("UPDATE users SET gate=1 WHERE id=950");
  db.query(
    "INSERT OR REPLACE INTO sessions VALUES(?,950,17,'2028-01-01 00:00:00')",
  ).run(new Bun.CryptoHasher("sha256").update(other).digest("hex"));
  const body = (password: string) => ({
    action: "ticket",
    eventId: "17",
    _event: "17",
    email: "other@example.org",
    ticket_type: "901",
    password,
  });
  const extra = { GATE_ADMIN_PASSWORD: "open sesame" };
  expect(
    (await visit("/gate/gate-admin", other, body("wrong"), extra)).status,
  ).toBe(403);
  expect((await visit("/gate/gate-admin", other, body(""))).status).toBe(403);
  expect(
    (await visit("/gate/gate-admin", other, body("open sesame"), extra)).status,
  ).toBe(302);
  expect(owned(950, 901)).toBe(1);
});
