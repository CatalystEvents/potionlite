// Potion Lite's side of the ticket service. The service (TicketBrew today) takes payments and
// shows the cart, transfer and refund screens. Every record stays here. See TICKETING.md.
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { allowed } from "./access";
import type { Context } from "./context";
import type { Query } from "./db";
import { sendTransfer, transferable, transferInput } from "./profile";
import { escape as e, richText, ticketing, type Config } from "./views";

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

const stamp = (now: string, seconds: number) =>
  new Date(Date.parse(now.replace(" ", "T") + "Z") + seconds * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");

// ------------------------------------------------------------ Leaving for the service

/** Create a session with the ticket service and send the browser to it. */
async function handOff(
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

type Sale = {
  name: string;
  open: number;
  waiver: string | null;
  signed: number;
};
export async function sale(q: Query, event: number, user: number, now: string) {
  const [row] = await q<Sale>(
    `SELECT e.name,e.waiver,
 (e.active=1 AND e.tickets_locked=0 AND e.lockdown=0 AND e.end_date>date(?)
  AND NOT EXISTS(SELECT 1 FROM settings WHERE lockdown=1)) open,
 (coalesce(e.waiver,'')='' OR EXISTS(SELECT 1 FROM signed_waivers w WHERE w.event_id=e.id AND w.user_id=? AND w.content=e.waiver)) signed
 FROM events e WHERE e.id=? AND e.deleted_at IS NULL`,
    now,
    user,
    event,
  );
  return row;
}

/** /tickets/buy and /tickets/transfer, where a signed-in participant leaves for the service. */
export async function ticketPages(c: Context): Promise<Response> {
  const { path, req, q, user, now, config, render } = c;
  if (!ticketing(config) || !["GET", "HEAD"].includes(req.method))
    return render("Not found", "", 404);
  const params = new URL(req.url).searchParams;
  if (path === "/tickets/transfer") {
    const query = ["purchased", "reserved"]
      .map((k) =>
        /^\d+$/.test(params.get(k) ?? "") ? k + "=" + params.get(k) : "",
      )
      .find(Boolean);
    const chosen = query ? Number(query.split("=")[1]) : null;
    // A reserved ticket is marked with a negative number.
    return handOff(
      c,
      "transfer",
      chosen && query!.startsWith("reserved") ? -chosen : chosen,
      "/profile/transfers?saved=1",
      "/profile/transfers",
    );
  }
  if (path !== "/tickets/buy") return render("Not found", "", 404);
  const state = await sale(q, user.event_id, user.id, now);
  if (!state?.open)
    return render("Purchase Tickets", "<p>Ticket sales are closed.</p>");
  if (!state.signed) {
    const [profile] = await q<{ name: string | null }>(
      "SELECT name FROM users WHERE id=?",
      user.id,
    );
    const version = bytesToHex(sha256(utf8ToBytes(state.waiver ?? "")));
    return render(
      "Purchase Tickets",
      `<section class="card"><h2>${e(state.name)} waiver</h2><p>Sign the waiver to continue to ticket selection.</p><div class="prose">${richText(state.waiver)}</div>
 ${
   profile.name
     ? `<form method="post" action="/profile/waivers"><input type="hidden" name="version" value="${version}"><input type="hidden" name="next" value="buy">
 <p>I agree to the terms of this waiver and understand I am signing it electronically.</p>
 <label>Full legal name as listed in your profile <input required name="signature" maxlength="255"></label><button class="primary">Sign and continue</button></form>`
     : '<p><a href="/profile/account">Add your legal name to sign</a></p>'
 }</section>`,
    );
  }
  const reserved = Number(params.get("reserved"));
  return handOff(
    c,
    "purchase",
    Number.isSafeInteger(reserved) && reserved > 0 ? reserved : null,
    "/profile",
    "/profile",
  );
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

type Offer = {
  id: number;
  reservation: number | null;
  name: string;
  description: string | null;
  price: number;
  addon: number;
  expiration_date: string | null;
  available: number;
};
type Line = {
  id: number;
  reservation: number | null;
  price: number;
  name: string;
  quantity: number;
};
type Cart = {
  id: number;
  event_id: number;
  user_id: number;
  status: string;
  stripe_checkout_id: string | null;
  expiration_date: string;
  total: number;
  tax: number;
  fees: number;
  selection: string;
};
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
const cents = (amount: number) => Math.round(amount * 100);

// A cart holds its tickets until it expires, or, once payment has started, until the
// service says it was paid or abandoned.
const active = `(c.expiration_date>a.stamp AND c.status IN ('open','checkout')
  OR c.status='checkout' AND c.stripe_checkout_id IS NOT NULL)`;
// The same calculation runs inside the INSERT, so competing sales cannot both succeed.
const catalog = `WITH args(uid,eid,stamp) AS (VALUES(?,?,?)),
 sale AS (
 SELECT ev.*,a.uid,a.stamp FROM events ev JOIN args a ON ev.id=a.eid
 WHERE ev.active=1 AND ev.tickets_locked=0 AND ev.lockdown=0
 AND ev.deleted_at IS NULL AND ev.end_date>date(a.stamp)
 AND NOT EXISTS(SELECT 1 FROM settings WHERE lockdown=1)
 ), stock AS (
 SELECT t.*,
 (SELECT count(*) FROM purchased_tickets p WHERE p.ticket_type_id=t.id AND p.deleted_at IS NULL) sold,
 (SELECT count(*) FROM purchased_tickets p WHERE p.ticket_type_id=t.id AND p.deleted_at IS NULL AND p.user_id=a.uid) owned,
 coalesce((SELECT sum(i.quantity) FROM cart_items i JOIN carts c ON c.id=i.cart_id
 WHERE i.ticket_type_id=t.id AND ${active}),0) held,
 a.uid,a.stamp,a.tickets_per_sale
 FROM ticket_types t JOIN sale a ON a.id=t.event_id
 WHERE t.deleted_at IS NULL AND t.price>=0
 ), offers AS (
 SELECT id,NULL reservation,name,price,description,addon,NULL expiration_date,
 min(CASE WHEN quantity>0 THEN quantity-sold-held ELSE 0 END,tickets_per_sale,
  CASE WHEN max_per_user>0 THEN max_per_user-owned ELSE tickets_per_sale END) available
 FROM stock WHERE active=1 AND stamp BETWEEN sale_start_date AND sale_end_date
 UNION ALL
 SELECT a.id,r.id,a.name,a.price,a.description,a.addon,r.expiration_date,1
 FROM stock a JOIN reserved_tickets r ON r.ticket_type_id=a.id AND r.user_id=a.uid
 WHERE (r.expiration_date>a.stamp OR (r.expiration_date IS NULL AND a.stamp BETWEEN a.sale_start_date AND a.sale_end_date))
 AND (a.max_per_user=0 OR a.owned<a.max_per_user)
 AND NOT EXISTS(SELECT 1 FROM purchased_tickets WHERE reserved_ticket_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM ticket_transfer_items i JOIN ticket_transfers x ON x.id=i.ticket_transfer_id
 WHERE i.ticket_type='reservedTicket' AND i.ticket_id=r.id AND x.completed=0)
 AND NOT EXISTS(SELECT 1 FROM cart_items i JOIN carts c ON c.id=i.cart_id WHERE i.reserved_ticket_id=r.id AND ${active})
 )`;
const waiverSigned = `(coalesce(s.waiver,'')='' OR EXISTS(
 SELECT 1 FROM signed_waivers w WHERE w.event_id=s.id AND w.user_id=s.uid AND w.content=s.waiver))`;

class Refused extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const refuse = (status: number, message: string): never => {
  throw new Refused(status, message);
};
const int = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : refuse(422, "A whole number is required.");
const text = (value: unknown, max = 255) =>
  typeof value === "string" && value && value.length <= max
    ? value
    : refuse(422, "A text value is missing or too long.");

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

async function currentCart(q: Query, h: Handoff, now: string) {
  const [cart] = await q<Cart>(
    `SELECT c.* FROM carts c,(SELECT ? stamp) a WHERE c.user_id=? AND ${active} ORDER BY c.id DESC LIMIT 1`,
    now,
    h.user_id,
  );
  return cart;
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
  const offers = await q<Offer>(
    catalog +
      " SELECT * FROM offers WHERE available>0 ORDER BY addon,id,reservation",
    h.user_id,
    h.event_id,
    now,
  );
  const [next] = await q<{ sale_start_date: string }>(
    `SELECT sale_start_date FROM ticket_types WHERE event_id=? AND active=1 AND deleted_at IS NULL
 AND quantity>0 AND sale_start_date>? ORDER BY sale_start_date LIMIT 1`,
    h.event_id,
    now,
  );
  const cart = await currentCart(q, h, now);
  return {
    open: !!state.open,
    signed: !!state.signed,
    tickets_per_sale: event.tickets_per_sale,
    next_sale: next?.sale_start_date ?? null,
    content: {
      purchase: content("ticket-purchase"),
      checkout: content("checkout"),
    },
    offers: offers.map((o) => ({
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
  if (
    !Array.isArray(input.items) ||
    !input.items.length ||
    input.items.length > 98
  )
    return refuse(422, "Choose at least one ticket.");
  const offers = await q<Offer>(
    catalog + " SELECT * FROM offers WHERE available>0",
    h.user_id,
    h.event_id,
    now,
  );
  const seen = new Set<string>();
  const lines: Line[] = input.items.map((item: any) => {
    const id = int(item?.id),
      reservation = item?.reservation == null ? null : int(item.reservation),
      quantity = int(item?.quantity);
    const key = id + ":" + reservation;
    const offer = offers.find(
      (o) => o.id === id && o.reservation === reservation,
    );
    if (seen.has(key) || !offer || quantity < 1 || quantity > offer.available)
      return refuse(
        409,
        "Those tickets are no longer available in that quantity.",
      );
    seen.add(key);
    return { id, reservation, quantity, name: offer.name, price: offer.price };
  });
  const tax = int(input.tax_cents),
    fees = int(input.fees_cents);
  const subtotal = lines.reduce((n, l) => n + cents(l.price) * l.quantity, 0);
  if (subtotal !== int(input.subtotal_cents))
    return refuse(409, "Prices have changed. Review your tickets again.");
  if (subtotal === 0 && tax + fees !== 0)
    return refuse(422, "Free tickets carry no tax or fees.");
  const [held] = await q<{ id: number }>(
    catalog +
      `, basket(selection) AS (VALUES(?)),
 requested AS (SELECT value->>'$.id' id,value->>'$.reservation' reservation,value->>'$.quantity' amount,
 value->>'$.price' price,value->>'$.name' name FROM basket,json_each(selection))
 INSERT INTO carts(user_id,event_id,created_at,expiration_date,selection,total,tax,fees)
 SELECT uid,id,stamp,datetime(stamp,'+10 minutes'),selection,?,?,? FROM sale s,basket
 WHERE ${waiverSigned} AND NOT EXISTS(SELECT 1 FROM carts c,args a WHERE c.user_id=a.uid AND ${active})
 AND coalesce((SELECT sum(amount) FROM requested WHERE reservation IS NULL),0)<=s.tickets_per_sale
 AND NOT EXISTS(SELECT 1 FROM requested r LEFT JOIN offers o ON o.id=r.id AND o.reservation IS r.reservation
 WHERE o.id IS NULL OR r.amount>o.available OR r.price<>o.price)
 AND NOT EXISTS(SELECT 1 FROM requested r JOIN stock t ON t.id=r.id
 GROUP BY r.id HAVING t.max_per_user>0 AND sum(r.amount)+t.owned>t.max_per_user
 OR sum(CASE WHEN r.reservation IS NULL THEN r.amount ELSE 0 END)>0
 AND sum(CASE WHEN r.reservation IS NULL THEN r.amount ELSE 0 END)+t.sold+t.held>t.quantity)
 RETURNING id`,
    h.user_id,
    h.event_id,
    now,
    JSON.stringify(lines),
    (subtotal + tax + fees) / 100,
    tax / 100,
    fees / 100,
  );
  if (!held)
    return refuse(
      409,
      "Those tickets could not be held. Check the limits, or finish your other checkout.",
    );
  const [cart] = await q<Cart>("SELECT * FROM carts WHERE id=?", held.id);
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

/** Give up a hold. A cart with a payment session needs that session's ID, proving it was closed. */
async function release(q: Query, now: string, input: any) {
  await q(
    `UPDATE carts SET status='expired',expiration_date=?,checkout_url=NULL
 WHERE id=? AND status IN ('open','checkout') AND coalesce(stripe_checkout_id,'')=?`,
    now,
    int(input.cart_id),
    input.stripe_checkout_id ? text(input.stripe_checkout_id) : "",
  );
  return { ok: true };
}

/** Issue the tickets for a paid or free cart. Safe to repeat. */
async function complete(q: Query, now: string, input: any) {
  const cart = int(input.cart_id),
    paid = int(input.paid_cents),
    session = input.stripe_checkout_id ? text(input.stripe_checkout_id) : "";
  const existing = () =>
    q<{ id: number; stripe_checkout_id: string | null }>(
      "SELECT id,stripe_checkout_id FROM orders WHERE cart_id=?",
      cart,
    );
  let [order] = await existing();
  if (!order) {
    const [row] = await q<Cart>("SELECT * FROM carts WHERE id=?", cart);
    if (!row) return refuse(404, "Cart not found.");
    if (paid !== cents(row.total) || session !== (row.stripe_checkout_id ?? ""))
      return refuse(409, "The payment does not match this cart.");
    // A free cart never starts a payment, so only its owner's visit may complete it.
    if (!session) {
      const h = await visit(q, now, input.handoff, ["purchase"]);
      if (paid !== 0 || h.user_id !== row.user_id || row.expiration_date <= now)
        return refuse(409, "These tickets are no longer held.");
    }
    await q(
      `INSERT OR IGNORE INTO orders(user_id,event_id,created_at,total,cart_id,stripe_checkout_id,stripe_payment_intent_id,tax,fees)
 SELECT user_id,event_id,?,total,id,stripe_checkout_id,nullif(?,''),tax,fees FROM carts
 WHERE id=? AND (status IN ('open','checkout') OR status='expired' AND stripe_checkout_id IS NOT NULL)`,
      now,
      input.payment_intent ? text(input.payment_intent) : "",
      cart,
    );
    [order] = await existing();
    if (!order) return refuse(409, "These tickets are no longer held.");
  } else if ((order.stripe_checkout_id ?? "") !== session)
    return refuse(409, "This cart was completed by a different payment.");
  return { order_id: order.id };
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
    switch (new URL(req.url).pathname.slice("/api/ticketing/".length)) {
      case "catalog":
        return reply(await catalogData(q, await as("purchase"), now));
      case "hold":
        return reply(await hold(q, await as("purchase"), now, input));
      case "checkout":
        return reply(await checkout(q, await as("purchase"), now, input));
      case "release":
        return reply(await release(q, now, input));
      case "complete":
        return reply(await complete(q, now, input));
      case "tickets":
        return reply(await transferData(q, await as("transfer"), now));
      case "transfer":
        return reply(await transfer(q, await as("transfer"), now, input));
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
