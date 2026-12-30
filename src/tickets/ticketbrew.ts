// The TicketBrew backend. TicketBrew takes payments and shows the cart, transfer and
// refund screens; every record stays here. See TICKETING.md.
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { allowed } from "../access";
import type { Context } from "../context";
import type { Query } from "../db";
import { sendTransfer, transferable, transferInput } from "../profile";
import { richText, ticketing, type Config } from "../views";
import {
  Refused,
  cents,
  type Cart,
  type Line,
  completeCart,
  currentCart,
  insertCart,
  int,
  nextSale,
  offers,
  pickLines,
  refuse,
  releaseCart,
  sale,
  stamp,
  subtotal,
  text,
} from "./core";
import { storedMode } from "./backend";

type Purpose = "purchase" | "transfer" | "refund" | "stripe";

export function sign(
  secret: string,
  method: string,
  path: string,
  body: string,
  seconds: number,
) {
  const mac = hmac(
    sha256,
    utf8ToBytes(secret),
    utf8ToBytes(`${seconds}.${method}.${path}.${body}`),
  );
  return `t=${seconds},v1=${bytesToHex(mac)}`;
}
function verified(secret: string, req: Request, body: string) {
  const header = req.headers.get("x-ticketing-signature") ?? "";
  const seconds = Number(/^t=(\d{1,12}),/.exec(header)?.[1]);
  if (!seconds || Math.abs(Date.now() / 1000 - seconds) > 300) return false;
  const expected = sign(
    secret,
    req.method,
    new URL(req.url).pathname,
    body,
    seconds,
  );
  if (header.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < header.length; i++)
    difference |= header.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}

// ------------------------------------------------------------ Leaving for the service

/** Create a session with the ticket service and send the browser to it. */
export async function handOff(
  c: Context,
  purpose: Purpose,
  subject: number | null,
  returnTo: string,
  cancelTo: string,
) {
  const { config, q, user, now } = c;
  const unavailable = () =>
    c.render(
      "Tickets",
      '<p class="alert" role="alert">The ticket service is unavailable. Please try again in a few minutes.</p>',
      503,
    );
  const service = ticketing(config);
  if (!service) return unavailable();
  const id = bytesToHex(randomBytes(32));
  await q("DELETE FROM handoffs WHERE expires_at<?", stamp(now, -86400));
  const [row] = await q<{ name: string; email: string; event: string }>(
    `INSERT INTO handoffs(id,purpose,user_id,event_id,subject,created_at,expires_at)
 VALUES(?,?,?,?,nullif(?,0),?,?)
 RETURNING (SELECT coalesce(nullif(preferred_name,''),name,email) FROM users WHERE id=user_id) name,
 (SELECT email FROM users WHERE id=user_id) email,(SELECT name FROM events WHERE id=event_id) event`,
    id,
    purpose,
    user.id,
    user.event_id,
    subject ?? 0,
    now,
    stamp(now, 7200),
  );
  const origin = new URL(config.APP_URL).origin;
  const path = "/api/sessions";
  const body = JSON.stringify({
    handoff: id,
    purpose,
    subject,
    org: config.ORG_NAME,
    user: { name: row.name, email: row.email },
    event: { name: row.event },
    return_url: origin + returnTo,
    cancel_url: origin + cancelTo,
  });
  try {
    const response = await fetch(service.url + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Ticketing-Signature": sign(
          service.secret,
          "POST",
          new URL(service.url + path).pathname,
          body,
          Math.floor(Date.now() / 1000),
        ),
      },
      body,
      // Workers has no "error" mode. A redirect is left unfollowed and fails the ok check.
      redirect: "manual",
      // Spin has no AbortSignal; its host applies its own request timeout.
      signal:
        typeof AbortSignal === "undefined"
          ? undefined
          : AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error("status " + response.status);
    const { url } = (await response.json()) as { url?: string };
    if (!url || new URL(url).origin !== new URL(service.url).origin)
      throw Error("unexpected address");
    return c.redirect(url);
  } catch (error) {
    console.error(
      "Ticket service unavailable",
      error instanceof Error ? error.message : "",
    );
    return unavailable();
  }
}

/** Staff leave for the service to move money or look it up. Callers check permission. */
export const refundHandOff = (c: Context, order: number) =>
  handOff(
    c,
    "refund",
    order,
    `/admin/orders/${order}?saved=1`,
    `/admin/orders/${order}`,
  );
export const stripeHandOff = (c: Context, person: number) =>
  handOff(
    c,
    "stripe",
    person,
    `/admin/users/${person}`,
    `/admin/users/${person}`,
  );

// ------------------------------------------------------------ Calls from the service

type Handoff = {
  id: string;
  purpose: Purpose;
  subject: number | null;
  user_id: number;
  event_id: number;
  email: string;
  admin: number;
  role: string;
};
/** The visit named in the request. Its owner must still be allowed to sign in. */
async function visit(q: Query, now: string, id: unknown, purpose: Purpose[]) {
  const [row] = await q<Handoff>(
    `SELECT h.*,u.email,u.admin,u.role FROM handoffs h JOIN users u ON u.id=h.user_id
 WHERE h.id=? AND h.expires_at>? AND u.deleted_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM bans b WHERE b.user_id=u.id AND b.lifted_at IS NULL AND (b.expired_at IS NULL OR b.expired_at>?))`,
    text(id, 64),
    now,
    now,
  );
  if (!row || !purpose.includes(row.purpose))
    return refuse(410, "This visit has expired. Start again from Potion Lite.");
  return row;
}

function cartData(cart: Cart) {
  const lines: Line[] = JSON.parse(cart.selection);
  return {
    id: cart.id,
    status: cart.status,
    stripe_checkout_id: cart.stripe_checkout_id,
    expires_at: cart.expiration_date,
    lines: lines.map((l) => ({
      name: l.name,
      reserved: l.reservation !== null,
      quantity: l.quantity,
      price_cents: cents(l.price),
    })),
    tax_cents: cents(cart.tax),
    fees_cents: cents(cart.fees),
    total_cents: cents(cart.total),
  };
}

async function catalogData(q: Query, h: Handoff, now: string) {
  const state = await sale(q, h.event_id, h.user_id, now);
  if (!state) return refuse(404, "Event not found.");
  const [event] = await q<{ tickets_per_sale: number }>(
    "SELECT tickets_per_sale FROM events WHERE id=?",
    h.event_id,
  );
  const pages = await q<{ page: string; content: string | null }>(
    "SELECT page,content FROM page_contents WHERE event_id=?",
    h.event_id,
  );
  const content = (name: string) =>
    richText(pages.find((p) => p.page === name)?.content ?? "");
  const available = await offers(q, h, now);
  const cart = await currentCart(q, h.user_id, now);
  return {
    open: !!state.open,
    signed: !!state.signed,
    tickets_per_sale: event.tickets_per_sale,
    next_sale: await nextSale(q, h.event_id, now),
    content: {
      purchase: content("ticket-purchase"),
      checkout: content("checkout"),
    },
    offers: available.map((o) => ({
      id: o.id,
      reservation: o.reservation,
      name: o.name,
      description: o.description ?? "",
      price_cents: cents(o.price),
      addon: !!o.addon,
      expires_at: o.expiration_date,
      available: o.available,
    })),
    cart: cart ? cartData(cart) : null,
  };
}

/** Hold the chosen tickets at the prices and charges the buyer was shown. */
async function hold(q: Query, h: Handoff, now: string, input: any) {
  const lines = pickLines(await offers(q, h, now), input.items);
  const tax = int(input.tax_cents),
    fees = int(input.fees_cents);
  if (subtotal(lines) !== int(input.subtotal_cents))
    return refuse(409, "Prices have changed. Review your tickets again.");
  if (subtotal(lines) === 0 && tax + fees !== 0)
    return refuse(422, "Free tickets carry no tax or fees.");
  const cart = await insertCart(q, h, now, lines, tax, fees, "ticketbrew");
  return { cart: cartData(cart) };
}

/** Record that payment has started, keeping the hold open while the buyer pays. */
async function checkout(q: Query, h: Handoff, now: string, input: any) {
  const [saved] = await q(
    `UPDATE OR IGNORE carts SET status='checkout',stripe_checkout_id=?,checkout_started_at=?,expiration_date=?
 WHERE id=? AND user_id=? AND status='open' AND expiration_date>? AND stripe_checkout_id IS NULL RETURNING id`,
    text(input.stripe_checkout_id),
    now,
    stamp(now, 31 * 60),
    int(input.cart_id),
    h.user_id,
    now,
  );
  return saved ? { ok: true } : refuse(409, "Your tickets are no longer held.");
}

async function release(q: Query, now: string, input: any) {
  await releaseCart(
    q,
    now,
    int(input.cart_id),
    input.stripe_checkout_id ? text(input.stripe_checkout_id) : "",
  );
  return { ok: true };
}

async function complete(q: Query, now: string, input: any) {
  const order = await completeCart(
    q,
    now,
    {
      cart: int(input.cart_id),
      paid: int(input.paid_cents),
      session: input.stripe_checkout_id ? text(input.stripe_checkout_id) : "",
      intent: input.payment_intent ? text(input.payment_intent) : "",
    },
    async () => (await visit(q, now, input.handoff, ["purchase"])).user_id,
  );
  return { order_id: order };
}

async function transferData(q: Query, h: Handoff, now: string) {
  const [event] = await q<{ open: number }>(
    `SELECT (active=1 AND lockdown=0 AND end_date>date(?) AND NOT EXISTS(SELECT 1 FROM settings WHERE lockdown=1)) open
 FROM events WHERE id=? AND deleted_at IS NULL`,
    now,
    h.event_id,
  );
  const tickets = event?.open
    ? await transferable(q, now, h.event_id, h.user_id)
    : [];
  return {
    open: !!event?.open,
    selected: h.subject,
    tickets: tickets.map((t) => ({
      kind: t.kind,
      id: t.id,
      name: t.name,
      addon: !!t.addon,
    })),
  };
}
async function transfer(q: Query, h: Handoff, now: string, input: any) {
  if (!(await transferData(q, h, now)).open)
    return refuse(423, "Transfers are closed for this event.");
  const items = Array.isArray(input.tickets)
    ? input.tickets.map((t: any) => ({
        kind: String(t?.kind),
        id: Number(t?.id),
      }))
    : [];
  const sent = await sendTransfer(
    q,
    now,
    { id: h.user_id, email: h.email, event_id: h.event_id },
    text(input.recipient_email),
    items,
  );
  if (!sent) return refuse(422, transferInput);
  if (!sent.length)
    return refuse(409, "A ticket is no longer eligible. Review your tickets.");
  return { ok: true };
}

async function refundQuote(q: Query, h: Handoff) {
  if (!allowed({ admin: h.admin, gate: 0, role: h.role }, "orders", true))
    return refuse(403, "You may not refund orders.");
  const [order] = await q<{
    id: number;
    user_id: number;
    total: number;
    refunded: number;
    stripe_payment_intent_id: string | null;
    email: string;
    event: string;
  }>(
    `SELECT o.*,u.email,v.name event FROM orders o JOIN users u ON u.id=o.user_id JOIN events v ON v.id=o.event_id WHERE o.id=?`,
    h.subject ?? 0,
  );
  if (!order) return refuse(404, "Order not found.");
  const tickets = await q<{ id: number; name: string; user_id: number }>(
    `SELECT p.id,t.name,p.user_id FROM order_tickets ot JOIN purchased_tickets p ON p.id=ot.ticket_id
 JOIN ticket_types t ON t.id=p.ticket_type_id WHERE ot.order_id=? ORDER BY p.id`,
    order.id,
  );
  return {
    order: {
      id: order.id,
      email: order.email,
      event: order.event,
      total_cents: cents(order.total),
      payment_intent: order.stripe_payment_intent_id,
      tickets: tickets.map((t) => ({ id: t.id, name: t.name })),
    },
    blocked: order.refunded
      ? "This order has already been refunded."
      : tickets.some((t) => t.user_id !== order.user_id)
        ? "Every ticket must still belong to the original buyer."
        : !order.stripe_payment_intent_id
          ? "This order has no payment on record."
          : null,
  };
}
/** The service returned the money. Record it even if the visit has since expired. */
async function refunded(q: Query, now: string, input: any) {
  const id = int(input.order_id),
    intent = text(input.payment_intent);
  const rows = await q(
    "UPDATE orders SET refunded=1 WHERE id=? AND stripe_payment_intent_id=? AND refunded=0 RETURNING id",
    id,
    intent,
  );
  if (rows.length) {
    await q(
      "INSERT INTO audit_log(actor,event_id,action,record_id,created_at,changes) SELECT user_id,event_id,?,?,?,? FROM handoffs WHERE id=?",
      `/admin/orders/${id} refund`,
      id,
      now,
      JSON.stringify({ refunded: [0, 1] }),
      typeof input.handoff === "string" ? input.handoff : "",
    );
    return { ok: true };
  }
  const [done] = await q(
    "SELECT 1 FROM orders WHERE id=? AND stripe_payment_intent_id=? AND refunded=1",
    id,
    intent,
  );
  return done ? { ok: true } : refuse(404, "No such paid order.");
}

/** A person's checkout sessions, for staff to look up in Stripe. */
async function paymentRecords(q: Query, h: Handoff) {
  if (!h.admin) return refuse(403, "Administrator access required.");
  const [person] = await q<{ email: string }>(
    "SELECT email FROM users WHERE id=?",
    h.subject ?? 0,
  );
  if (!person) return refuse(404, "User not found.");
  const carts = await q<{
    id: number;
    stripe_checkout_id: string;
    status: string;
    total: number;
  }>(
    "SELECT id,stripe_checkout_id,status,total FROM carts WHERE user_id=? AND stripe_checkout_id IS NOT NULL ORDER BY id DESC LIMIT 50",
    h.subject!,
  );
  return {
    email: person.email,
    carts: carts.map((c) => ({
      id: c.id,
      stripe_checkout_id: c.stripe_checkout_id,
      status: c.status,
      total_cents: cents(c.total),
    })),
  };
}

export async function ticketingApi(
  req: Request,
  config: Config,
  q: Query,
  now: string,
): Promise<Response> {
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  const service = ticketing(config);
  if (!service) return reply({ message: "Not found" }, 404);
  if (req.method !== "POST") return reply({ message: "Use POST" }, 405);
  if (Number(req.headers.get("content-length")) > 65536)
    return reply({ message: "Too large" }, 413);
  const raw = await req.text();
  if (raw.length > 65536) return reply({ message: "Too large" }, 413);
  if (!verified(service.secret, req, raw))
    return reply({ message: "Invalid signature" }, 401);
  try {
    const input = JSON.parse(raw);
    const as = (...purpose: Purpose[]) => visit(q, now, input.handoff, purpose);
    // New sales and transfers stop when another backend is selected. Calls that finish
    // or record money already in flight keep working.
    const selected = async (...purpose: Purpose[]) => {
      if ((await storedMode(q)) !== "ticketbrew")
        return refuse(423, "Ticketing has moved. Return to Potion Lite.");
      return as(...purpose);
    };
    switch (new URL(req.url).pathname.slice("/api/ticketing/".length)) {
      case "catalog":
        return reply(await catalogData(q, await selected("purchase"), now));
      case "hold":
        return reply(await hold(q, await selected("purchase"), now, input));
      case "checkout":
        return reply(await checkout(q, await selected("purchase"), now, input));
      case "release":
        return reply(await release(q, now, input));
      case "complete":
        return reply(await complete(q, now, input));
      case "tickets":
        return reply(await transferData(q, await selected("transfer"), now));
      case "transfer":
        return reply(await transfer(q, await selected("transfer"), now, input));
      case "refund-quote":
        return reply(await refundQuote(q, await as("refund")));
      case "refunded":
        return reply(await refunded(q, now, input));
      case "payments":
        return reply(await paymentRecords(q, await as("stripe")));
      default:
        return reply({ message: "Not found" }, 404);
    }
  } catch (error) {
    if (error instanceof Refused)
      return reply({ message: error.message }, error.status);
    if (error instanceof SyntaxError)
      return reply({ message: "Invalid JSON" }, 400);
    console.error(
      "Ticket service request failed",
      error instanceof Error ? error.name : "unknown",
    );
    return reply({ message: "Service unavailable" }, 503);
  }
}
