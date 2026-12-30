// Choosing who sells tickets, and the two backends which charge through Stripe from here.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { handle } from "../src/app";
import type { Query } from "../src/db";

const files = [...new Bun.Glob("migrations/*.sql").scanSync(".")].sort();
const schema = (
  await Promise.all(
    [...files, "test/showcase.sql"].map((f) => Bun.file(f).text()),
  )
).join("\n");
const base = {
  ORG_NAME: "Example",
  MAIL_FROM: "info@example.org",
  APP_URL: "https://example.org",
  DEFAULT_EVENT_ID: "17",
  APP_KEY: "a-long-random-test-value",
};
const now = new Date("2027-04-20T12:00:00Z");
const buyer = "1".padStart(64, "0"),
  admin = "2".padStart(64, "0");
const key = "rk_test_abcdefghijkl",
  signing = "whsec_fromStripe123";
let db: Database;
let config: Record<string, string>;
let calls: {
  method: string;
  path: string;
  body: URLSearchParams;
  key: string;
}[];
let checkouts: Map<string, any>;
let remote: ReturnType<typeof spyOn>;

beforeEach(() => {
  config = { ...base };
  db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON;" + schema);
  db.exec(`DELETE FROM mail_queue;
UPDATE events SET tickets_locked=0,waiver=NULL,tickets_per_sale=4 WHERE id=17;
UPDATE ticket_types SET active=0 WHERE event_id=17;
UPDATE users SET admin=1 WHERE id=(SELECT user_id FROM sessions WHERE token_hash='${hash(admin)}');
INSERT INTO ticket_types(id,event_id,name,price,quantity,active,addon,transferable,sale_start_date,sale_end_date) VALUES
 (900,17,'Test pass',50,3,1,0,1,'2027-01-01 00:00:00','2027-09-01 00:00:00'),
 (901,17,'Free pass',0,5,1,0,1,'2027-01-01 00:00:00','2027-09-01 00:00:00'),
 (902,17,'Parking add-on',10,9,1,1,1,'2027-01-01 00:00:00','2027-09-01 00:00:00');`);
  calls = [];
  checkouts = new Map();
  remote = spyOn(globalThis, "fetch").mockImplementation((async (
    url: string,
    init: RequestInit,
  ) => {
    const path = url.replace("https://api.stripe.com/v1", ""),
      body = new URLSearchParams(String(init.body ?? "")),
      used = (init.headers as any).Authorization.slice(7);
    calls.push({ method: init.method!, path, body, key: used });
    if (used.includes("revoked")) return new Response("{}", { status: 401 });
    if (path === "/webhook_endpoints")
      return Response.json({ id: "we_1", secret: signing });
    if (path === "/refunds") return Response.json({ status: "succeeded" });
    if (path === "/checkout/sessions" && init.method === "POST") {
      let total = 0;
      for (let i = 0; body.has(`line_items[${i}][quantity]`); i++)
        total +=
          Number(body.get(`line_items[${i}][price_data][unit_amount]`)) *
          Number(body.get(`line_items[${i}][quantity]`));
      const id = "cs_" + (checkouts.size + 1);
      const session = {
        id,
        url: "https://checkout.stripe.com/pay/" + id,
        status: "open",
        payment_status: "unpaid",
        amount_total: total,
        currency: "usd",
        payment_intent: "pi_" + id,
      };
      checkouts.set(id, session);
      return Response.json(session);
    }
    const match = /^\/checkout\/sessions\/(cs_\d+)(\/expire)?$/.exec(path);
    if (match) {
      const session = checkouts.get(match[1]);
      if (match[2]) session.status = "expired";
      return Response.json(session);
    }
    return Response.json({ data: [] });
  }) as typeof fetch);
});
afterEach(() => {
  remote.mockRestore();
  db.close();
});

function hash(token: string) {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}
const q: Query = async <T>(sql: string, ...args: (number | string)[]) =>
  db.query(sql).all(...args) as T[];
const all = (sql: string, ...args: (number | string)[]) =>
  db.query(sql).all(...args) as Record<string, any>[];
const one = (sql: string, ...args: (number | string)[]) => all(sql, ...args)[0];
function visit(path: string, body?: Record<string, string>, token = buyer) {
  return handle(
    new Request(config.APP_URL + path, {
      method: body ? "POST" : "GET",
      headers: {
        cookie: "potion_session=" + token,
        origin: config.APP_URL,
      },
      ...(body ? { body: new URLSearchParams(body) } : {}),
    }),
    config as any,
    q,
    now,
  );
}
const manage = (body: Record<string, string>) =>
  visit("/admin/ticketing", body, admin);
async function connect(mode?: string) {
  expect((await manage({ action: "connect", stripe_token: key })).status).toBe(
    302,
  );
  if (mode) expect((await manage({ action: "mode", mode })).status).toBe(302);
}
function notify(type: string, object: object, secret = signing) {
  const body = JSON.stringify({ type, data: { object } });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", secret)
    .update(t + "." + body)
    .digest("hex");
  return handle(
    new Request(config.APP_URL + "/stripe/webhook", {
      method: "POST",
      body,
      headers: { "Stripe-Signature": `t=${t},v1=${sig}` },
    }),
    config as any,
    q,
    now,
  );
}
const paid = (id: string) => {
  Object.assign(checkouts.get(id), {
    status: "complete",
    payment_status: "paid",
  });
  return checkouts.get(id);
};
const issued = () =>
  one(
    "SELECT count(*) n FROM purchased_tickets p JOIN ticket_types t ON t.id=p.ticket_type_id WHERE t.id>=900 AND p.deleted_at IS NULL",
  ).n;

test("only an administrator chooses, and only a ready backend", async () => {
  expect((await visit("/admin/ticketing")).status).toBe(403);
  expect((await visit("/tickets/buy")).status).toBe(404);
  const page = await (await visit("/admin/ticketing", undefined, admin)).text();
  expect(page).toContain("Stripe is not connected.");
  expect(page).toContain('value="off" checked');
  for (const mode of ["simple", "native", "ticketbrew"])
    expect((await manage({ action: "mode", mode })).status).toBe(409);
  expect((await manage({ action: "mode", mode: "other" })).status).toBe(422);
});

test("pasting a key sets up the webhook and stores both encrypted and unlogged", async () => {
  expect(
    (await manage({ action: "connect", stripe_token: "pk_test_nope1234" }))
      .status,
  ).toBe(422);
  expect(
    (await manage({ action: "connect", stripe_token: "rk_test_revoked1234" }))
      .status,
  ).toBe(422);
  await connect();
  const made = calls.find((c) => c.path === "/webhook_endpoints")!;
  expect(made.body.get("url")).toBe("https://example.org/stripe/webhook");
  expect(made.body.get("enabled_events[4]")).toBe("charge.refunded");
  const dump = JSON.stringify([
    all("SELECT * FROM settings"),
    all("SELECT * FROM audit_log"),
  ]);
  expect(dump).not.toContain(key);
  expect(dump).not.toContain(signing);
  const page = await (await visit("/admin/ticketing", undefined, admin)).text();
  expect(page).toContain("connected in test mode");
  expect(page).not.toContain(key);
  // Disconnecting removes the webhook and stops sales.
  await manage({ action: "mode", mode: "simple" });
  await manage({ action: "disconnect" });
  expect(calls.at(-1)).toMatchObject({
    method: "DELETE",
    path: "/webhook_endpoints/we_1",
  });
  expect(one("SELECT * FROM settings")).toMatchObject({
    ticketing: "off",
    stripe_key: null,
    stripe_webhook_secret: null,
  });
});

test("a key cannot be saved without APP_KEY", async () => {
  delete config.APP_KEY;
  expect((await manage({ action: "connect", stripe_token: key })).status).toBe(
    409,
  );
});

test("Simple Stripe goes straight to payment, then issues the ticket once", async () => {
  await connect("simple");
  const page = await (await visit("/tickets/buy")).text();
  expect(page).toContain("Test pass");
  expect(page).not.toContain("Parking add-on");
  expect(page).not.toContain("Your Reserved Tickets");
  // A hidden offer cannot be bought by naming it.
  expect((await visit("/tickets/buy", { ticket_902: "1" })).status).toBe(409);
  const gone = await visit("/tickets/buy", { ticket_900: "2" });
  expect(gone.headers.get("location")).toBe(
    "https://checkout.stripe.com/pay/cs_1",
  );
  const created = calls.find(
    (c) => c.path === "/checkout/sessions" && c.method === "POST",
  )!;
  expect(created.key).toBe(key);
  expect(created.body.get("line_items[1][quantity]")).toBeNull();
  expect(issued()).toBe(0);
  // Starting again returns to the same payment rather than holding more tickets.
  expect((await visit("/tickets/buy")).headers.get("location")).toBe(
    "/tickets/cart",
  );
  const session = paid("cs_1");
  expect(
    (await notify("checkout.session.completed", session, "bad")).status,
  ).toBe(400);
  expect((await notify("checkout.session.completed", session)).status).toBe(
    200,
  );
  expect((await notify("checkout.session.completed", session)).status).toBe(
    200,
  );
  expect(issued()).toBe(2);
  expect(one("SELECT total,tax,fees FROM orders ORDER BY id DESC")).toEqual({
    total: 100,
    tax: 0,
    fees: 0,
  });
  expect(
    (await visit("/tickets/complete?session_id=cs_1")).headers.get("location"),
  ).toStartWith("/profile?order=");
  expect(await (await visit("/profile")).text()).not.toContain(">Transfer</a>");
  expect(
    (
      await visit("/profile/transfers", {
        action: "send",
        recipient_email: "friend@example.org",
      })
    ).status,
  ).toBe(403);
});

test("a Simple Stripe refund is made in Stripe and voids the tickets", async () => {
  await connect("simple");
  await visit("/tickets/buy", { ticket_900: "1" });
  await notify("checkout.session.completed", paid("cs_1"));
  const order = one("SELECT id FROM orders ORDER BY id DESC").id;
  const page = await (
    await visit("/admin/orders/" + order, undefined, admin)
  ).text();
  expect(page).toContain("Refund this order in the Stripe dashboard");
  expect(
    (await visit("/admin/orders/" + order, { action: "refund" }, admin)).status,
  ).toBe(409);
  const charge = { id: "ch_1", payment_intent: "pi_cs_1" };
  await notify("charge.refunded", { ...charge, refunded: false });
  expect(issued()).toBe(1);
  await notify("charge.refunded", { ...charge, refunded: true });
  expect(issued()).toBe(0);
  expect(one("SELECT refunded FROM orders WHERE id=?", order).refunded).toBe(1);
});

test("Potion Lite Tickets has a cart with add-ons, tax and fees, and refunds in the app", async () => {
  Object.assign(config, { SALES_TAX_RATE: "10", STRIPE_FEE_FLAT: "30" });
  await connect("native");
  expect(await (await visit("/tickets/buy")).text()).toContain(
    "Parking add-on",
  );
  const held = await visit("/tickets/buy", {
    ticket_900: "1",
    ticket_902: "1",
  });
  expect(held.headers.get("location")).toBe("/tickets/cart");
  expect(await (await visit("/tickets/cart")).text()).toContain(
    "Total $66.33 USD",
  );
  const id = String(one("SELECT max(id) id FROM carts").id);
  const gone = await visit("/tickets/checkout", { cart_id: id });
  expect(gone.headers.get("location")).toBe(
    "https://checkout.stripe.com/pay/cs_1",
  );
  // The return page confirms with Stripe even if the webhook is late.
  paid("cs_1");
  expect(
    (await visit("/tickets/complete?session_id=cs_1")).headers.get("location"),
  ).toStartWith("/profile?order=");
  expect(issued()).toBe(2);
  const order = one("SELECT id FROM orders ORDER BY id DESC").id;
  const done = await visit(
    "/admin/orders/" + order,
    { action: "refund" },
    admin,
  );
  expect(done.status).toBe(302);
  expect(calls.find((c) => c.path === "/refunds")!.body.get("amount")).toBe(
    "6633",
  );
  expect(issued()).toBe(0);
});

test("emptying a cart closes its payment and releases the tickets", async () => {
  await connect("native");
  await visit("/tickets/buy", { ticket_900: "3" });
  const id = String(one("SELECT max(id) id FROM carts").id);
  await visit("/tickets/checkout", { cart_id: id });
  await visit("/tickets/cancel", { cart_id: id });
  expect(checkouts.get("cs_1").status).toBe("expired");
  expect(one("SELECT status FROM carts WHERE id=?", id).status).toBe("expired");
  expect((await visit("/tickets/buy", { ticket_900: "3" })).status).toBe(302);
});

test("free tickets need no payment", async () => {
  await connect("simple");
  const response = await visit("/tickets/buy", { ticket_901: "1" });
  expect(response.headers.get("location")).toStartWith("/profile?order=");
  expect(issued()).toBe(1);
  expect(checkouts.size).toBe(0);
});

test("switching off stops new sales but finishes a payment already started", async () => {
  await connect("native");
  await visit("/tickets/buy", { ticket_900: "1" });
  const id = String(one("SELECT max(id) id FROM carts").id);
  await visit("/tickets/checkout", { cart_id: id });
  // The connection cannot be changed under an open payment.
  expect((await manage({ action: "disconnect" })).status).toBe(409);
  await manage({ action: "mode", mode: "off" });
  expect((await visit("/tickets/buy")).status).toBe(404);
  const again = await visit("/tickets/checkout", { cart_id: id });
  expect(again.headers.get("location")).toContain("checkout.stripe.com");
  await notify("checkout.session.completed", paid("cs_1"));
  expect(issued()).toBe(1);
});

test("a cart without a payment cannot start one after sales are switched off", async () => {
  await connect("native");
  await visit("/tickets/buy", { ticket_900: "1" });
  await manage({ action: "mode", mode: "off" });
  const id = String(one("SELECT max(id) id FROM carts").id);
  expect((await visit("/tickets/checkout", { cart_id: id })).status).toBe(409);
  expect(checkouts.size).toBe(0);
});

test("an abandoned payment does not lock the connection forever", async () => {
  await connect("native");
  await visit("/tickets/buy", { ticket_900: "1" });
  const id = String(one("SELECT max(id) id FROM carts").id);
  await visit("/tickets/checkout", { cart_id: id });
  db.exec("UPDATE carts SET expiration_date='2027-04-20 11:00:00'");
  expect((await manage({ action: "disconnect" })).status).toBe(302);
  expect(one("SELECT status FROM carts WHERE id=?", id).status).toBe("expired");
});

test("another system's Stripe events are acknowledged and ignored", async () => {
  await connect("native");
  const response = await notify("checkout.session.completed", {
    id: "cs_elsewhere",
    payment_status: "paid",
  });
  expect(response.status).toBe(200);
  expect(issued()).toBe(0);
});
