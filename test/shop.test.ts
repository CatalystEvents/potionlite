import { test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { shop, webhook } from "../src/shop";
import type { Query } from "../src/db";
import type { Context } from "../src/context";

const config = {
  ORG_NAME: "Example",
  MAIL_FROM: "test@example.com",
  APP_URL: "https://example.com",
  DEFAULT_EVENT_ID: "1",
  STRIPE_SECRET_KEY: "test",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
};
const migrations = Array.from(
  new Bun.Glob("migrations/*.sql").scanSync("."),
).sort();
const schema = (
  await Promise.all(
    [...migrations, "test/demo.sql"].map((p) => Bun.file(p).text()),
  )
).join("\n");
let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys=ON;" + schema);
  db.exec("INSERT INTO users(id,email) VALUES(2,'second@example.org')");
});
afterEach(() => db.close());
const q: Query = async <T>(sql: string, ...args: (number | string)[]) =>
  db.query(sql).all(...args) as T[];
function request(
  path: string,
  body?: string,
  id = 1,
  overrides: Partial<Context> = {},
) {
  return shop({
    config,
    path,
    q,
    req: new Request(config.APP_URL + path, {
      method: body === undefined ? "GET" : "POST",
    }),
    user: { id, event_id: 1, email: "demo@example.org", admin: 0, gate: 0 },
    now: "2027-04-20 12:00:00",
    form: new URLSearchParams(body),
    render: (_, html, status) => new Response(html, { status }),
    redirect: (location) =>
      new Response(null, { status: 303, headers: { location } }),
    ...overrides,
  });
}
const paid = {
  id: "cs_test",
  amount_total: 21500,
  payment_intent: "pi_test",
  currency: "usd",
  payment_status: "paid",
  status: "complete",
};
function notify(
  object: object = paid,
  type = "checkout.session.completed",
  key = config.STRIPE_WEBHOOK_SECRET,
  age = 0,
) {
  const body = JSON.stringify({ type, data: { object } });
  const t = Math.floor(Date.now() / 1000) - age;
  const sig = createHmac("sha256", key)
    .update(t + "." + body)
    .digest("hex");
  return webhook(
    new Request(config.APP_URL + "/stripe/webhook", {
      method: "POST",
      body,
      headers: { "Stripe-Signature": "t=" + t + ",v1=old,v1=" + sig },
    }),
    config,
    q,
  );
}
test("inventory holds are atomic and expire at the deadline", async () => {
  db.exec("UPDATE ticket_types SET quantity=1 WHERE id=2");
  const responses = await Promise.all(
    [1, 2].map((id) => request("/purchase", "ticket_2=1", id)),
  );
  expect(responses.map((r) => r.status).sort()).toEqual([303, 409]);
  expect(await q("SELECT * FROM carts")).toHaveLength(1);
  expect(
    (
      await request("/purchase", "ticket_2=1", 2, {
        now: "2027-04-20 12:10:00",
      })
    ).status,
  ).toBe(303);
});
test("invalid selection, event, reservation, waiver and ownership limits", async () => {
  for (const body of [
    "ticket_2=1.5",
    "ticket_2=-1",
    "ticket_2=1&ticket_2=1",
    "ticket_2=4&ticket_1=1",
    "reserved_1=2",
    "reserved_1=1",
    "ticket_2=0",
    "ticket_3=1",
  ])
    expect((await request("/purchase", body, 2)).status).toBe(409);
  db.exec(
    "UPDATE events SET waiver='New text';UPDATE ticket_types SET max_per_user=1 WHERE id=2",
  );
  expect((await request("/purchase", "ticket_2=1")).status).toBe(403);
  db.exec(
    "INSERT INTO signed_waivers(event_id,user_id,title,signed_at,content) VALUES(1,1,'Agreement',CURRENT_TIMESTAMP,'New text')",
  );
  expect((await request("/purchase", "ticket_2=2")).status).toBe(409);
  db.exec("UPDATE events SET lockdown=1");
  expect((await request("/purchase", "ticket_2=1")).status).toBe(409);
  expect(await q("SELECT * FROM carts")).toHaveLength(0);
});
test("fees and tax are shown before checkout, cancellation releases inventory", async () => {
  const response = await request("/purchase", "ticket_2=1&total=0", 1, {
    config: { ...config, SALES_TAX_RATE: "10", STRIPE_FEE_FLAT: "30" },
  });
  expect(response.status).toBe(303);
  expect(await (await request("/cart")).text()).toContain("Total $93.83 USD");
  await request("/purchase/cancel", "cart_id=1", 2);
  expect(await (await request("/cart")).text()).toContain("Weekend pass");
  await request("/purchase/cancel", "cart_id=1");
  expect(await (await request("/cart")).text()).toContain("empty");
});
async function held() {
  expect((await request("/purchase", "ticket_2=2&reserved_1=1")).status).toBe(
    303,
  );
  db.exec("UPDATE carts SET status='checkout',stripe_checkout_id='cs_test'");
}
test("Stripe receives frozen prices, reuses checkout and fulfills exactly once", async () => {
  expect((await request("/purchase", "ticket_2=2&reserved_1=1")).status).toBe(
    303,
  );
  db.exec("UPDATE ticket_types SET price=2");
  const url = "https://checkout.stripe.com/c/pay/cs_test";
  const mock = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ ...paid, url, status: "open", payment_status: "unpaid" }),
  );
  try {
    for (let i = 0; i < 2; i++)
      expect(
        (await request("/purchase/checkout", "cart_id=1")).headers.get(
          "location",
        ),
      ).toBe(url);
    expect(mock).toHaveBeenCalledTimes(1);
    const params = mock.mock.calls[0][1]?.body as URLSearchParams;
    expect(params.get("line_items[0][price_data][unit_amount]")).toBe("8500");
    expect(params.get("line_items[0][quantity]")).toBe("2");
  } finally {
    mock.mockRestore();
  }
  expect((await notify(paid, undefined, "bad")).status).toBe(400);
  expect((await notify(paid, undefined, undefined, 310)).status).toBe(400);
  expect((await notify({ ...paid, amount_total: 1 })).status).toBe(409);
  await notify({ ...paid, payment_status: "unpaid" });
  expect(await q("SELECT * FROM orders")).toHaveLength(0);
  await Promise.all([notify(), notify()]);
  expect(await q("SELECT total FROM orders")).toEqual([{ total: 215 }]);
  expect(await q("SELECT price FROM order_tickets ORDER BY price")).toEqual([
    { price: 45 },
    { price: 85 },
    { price: 85 },
  ]);
  expect(
    await q(
      "SELECT DISTINCT code FROM purchased_tickets WHERE length(code)=32",
    ),
  ).toHaveLength(3);
  expect(await q("SELECT * FROM notifications")).toHaveLength(1);
  expect(await (await request("/purchase")).text()).not.toContain(
    "Volunteer pass",
  );
});
test("failure during fulfillment rolls back all writes and a retry succeeds", async () => {
  await held();
  db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON order_tickets BEGIN SELECT RAISE(ABORT,'fail'); END;",
  );
  await expect(notify()).rejects.toThrow();
  expect(await q("SELECT * FROM purchased_tickets")).toHaveLength(0);
  expect(await q("SELECT * FROM orders")).toHaveLength(0);
  db.exec("DROP TRIGGER fail");
  expect((await notify()).status).toBe(200);
});
test("expired checkout releases the reservation", async () => {
  await held();
  expect((await notify(paid, "checkout.session.expired")).status).toBe(200);
  expect((await request("/purchase", "reserved_1=1")).status).toBe(303);
});
