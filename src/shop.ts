import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Context } from "./context";
import type { Query } from "./db";
import { escape as e, richText, type Config } from "./views";

type Line = {
  id: number;
  reservation: number | null;
  price: number;
  name: string;
  quantity: number;
};
type Offer = Omit<Line, "quantity"> & {
  available: number;
  description: string | null;
  addon: number;
  expiration_date: string | null;
};
type Cart = {
  id: number;
  event_id: number;
  user_id: number;
  status: string;
  stripe_checkout_id: string | null;
  checkout_url: string | null;
  expiration_date: string;
  total: number;
  tax: number;
  fees: number;
  selection: string;
};
const cents = (amount: number) => Math.round(amount * 100);
const money = (value: number) => "$" + value.toFixed(2);
const active = `(c.expiration_date>a.stamp AND c.status IN ('open','checkout')
  OR c.status='checkout' AND c.stripe_checkout_id IS NOT NULL)`;
// A Stripe session keeps its hold until confirmation of payment or expiry.
// The same inventory calculation runs inside INSERT to serialize competing sales.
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
 min(quantity-sold-held,tickets_per_sale,CASE WHEN max_per_user>0 THEN max_per_user-owned ELSE tickets_per_sale END) available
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
const waiver = `(coalesce(s.waiver,'')='' OR EXISTS(
 SELECT 1 FROM signed_waivers w WHERE w.event_id=s.id AND w.user_id=s.uid AND w.content=s.waiver))`;
function totals(lines: Line[], config: Config) {
  const subtotal = lines.reduce((n, i) => n + cents(i.price) * i.quantity, 0);
  const rate = Number(config.SALES_TAX_RATE || 0) / 100;
  const percentage = Number(config.STRIPE_FEE_PERCENTAGE || 0) / 100;
  const flat = Number(config.STRIPE_FEE_FLAT || 0);
  if (!(
    rate >= 0 &&
    rate <= 1 &&
    percentage >= 0 &&
    percentage < 1 &&
    Number.isSafeInteger(flat) &&
    flat >= 0
  ))
    throw Error("Invalid fees");
  let tax = 0,
    fees = 0;
  for (let n = 0; n < 50; n++) {
    const nextTax = Math.round((subtotal + fees) * rate);
    const nextFees = subtotal
      ? Math.round((subtotal + nextTax + flat) / (1 - percentage)) -
        subtotal -
        nextTax
      : 0;
    if (
      tax === nextTax &&
      fees === nextFees &&
      Number.isSafeInteger(subtotal + tax + fees)
    )
      return {
        total: (subtotal + tax + fees) / 100,
        tax: tax / 100,
        fees: fees / 100,
      };
    tax = nextTax;
    fees = nextFees;
  }
  throw Error("Invalid total");
}
function field(o: Offer) {
  return o.reservation === null
    ? "ticket_" + o.id
    : "reserved_" + o.reservation;
}
function offer(o: Offer, selected: string | null) {
  const input =
    o.reservation === null
      ? `<input type="number" min="0" max="${o.available}" value="0"`
      : `<input type="checkbox" value="1" ${selected === String(o.reservation) ? "checked" : ""}`;
  return `<article><div><h3>${e(o.name)}${o.addon ? " <span class='badge'>Add-on</span>" : ""}</h3><p>${e(o.description)}</p>${o.expiration_date ? `<small>Expires ${e(o.expiration_date)} UTC</small>` : ""}</div><strong>${money(o.price)}</strong><label>${o.reservation ? "Select" : "Quantity"} ${input} aria-label="${e(o.name)}" name="${field(o)}"></label></article>`;
}
async function purchase(ctx: Context) {
  const { user, q, form, now, render, redirect } = ctx;
  const args = [user.id, user.event_id, now];
  const [event] = await q<{
    content: string | null;
    tickets_per_sale: number;
    signed: number;
  }>(
    catalog +
      `
 SELECT p.content,s.tickets_per_sale,${waiver} signed FROM sale s LEFT JOIN page_contents p ON p.event_id=s.id AND p.page='ticket-purchase'`,
    ...args,
  );
  const title = "Purchase Tickets";
  if (!event)
    return render(
      title,
      "<p>Ticket sales are closed.</p>",
      ctx.req.method === "POST" ? 409 : 200,
    );
  const offers = await q<Offer>(
    catalog +
      " SELECT * FROM offers WHERE available>0 ORDER BY addon,id,reservation",
    ...args,
  );
  const sign =
    '<p><a href="/profile/waivers">Sign the event waiver</a> before purchasing tickets.</p>';
  if (ctx.req.method !== "POST") {
    const general = offers.filter((o) => o.reservation === null),
      reserved = offers.filter((o) => o.reservation !== null);
    const selected = new URL(ctx.req.url).searchParams.get("reserved");
    const [next] = general.length
      ? []
      : await q<{ sale_start_date: string }>(
          `SELECT sale_start_date FROM ticket_types WHERE event_id=? AND active=1 AND deleted_at IS NULL AND quantity>0 AND sale_start_date>? ORDER BY sale_start_date LIMIT 1`,
          user.event_id,
          now,
        );
    const future = next
      ? `Tickets will be available for purchase on ${e(next.sale_start_date)} UTC`
      : "There are no tickets available for this event.";
    return render(
      title,
      `<div class="prose prose-invert">${richText(event.content)}</div>
 <p><a href="/cart">View cart</a></p>
 <form method="post" action="/purchase"><section class="card"><h3>General Sale Tickets</h3>
 ${general.length ? `<p>Up to ${event.tickets_per_sale} per sale.</p>` + general.map((o) => offer(o, null)).join("") : `<p>${future}</p>`}</section>
 ${reserved.length ? `<section class="card"><h3>Your Reserved Tickets</h3>${reserved.map((o) => offer(o, selected)).join("")}</section>` : ""}
 ${offers.length ? (event.signed ? '<button class="primary">Review cart</button>' : sign) : ""}</form>`,
    );
  }
  if (!event.signed) return render(title, sign, 403);
  const lines: Line[] = [];
  const invalid = () =>
    render(
      title,
      '<p>Check the quantities and availability. <a href="/purchase">Choose tickets again</a> or <a href="/cart">review your existing cart</a>.</p>',
      409,
    );
  const seen = new Set<string>();
  const byField = new Map(offers.map((o) => [field(o), o]));
  for (const [key, value] of form) {
    if (!/^(ticket|reserved)_/.test(key)) continue;
    if (seen.has(key) || !/^\d+$/.test(value)) return invalid();
    seen.add(key);
    const quantity = Number(value);
    if (!quantity) continue;
    const o = byField.get(key);
    if (!o || quantity > o.available || !Number.isSafeInteger(quantity))
      return invalid();
    lines.push({
      id: o.id,
      name: o.name,
      reservation: o.reservation,
      price: o.price,
      quantity,
    });
  }
  if (!lines.length || lines.length > 98) return invalid();
  const { total, tax, fees } = totals(lines, ctx.config);
  const [held] = await q(
    catalog +
      `, basket(selection) AS (VALUES(?)),
 requested AS (SELECT value->>'$.id' id,value->>'$.reservation' reservation,value->>'$.quantity' amount,
 value->>'$.price' price,value->>'$.name' name FROM basket,json_each(selection))
 INSERT INTO carts(user_id,event_id,created_at,expiration_date,selection,total,tax,fees)
 SELECT uid,id,stamp,datetime(stamp,'+10 minutes'),selection,?,?,? FROM sale s,basket
 WHERE ${waiver} AND NOT EXISTS(SELECT 1 FROM carts c,args a WHERE c.user_id=a.uid AND ${active})
 AND coalesce((SELECT sum(amount) FROM requested WHERE reservation IS NULL),0)<=s.tickets_per_sale
 AND NOT EXISTS(SELECT 1 FROM requested r LEFT JOIN offers o ON o.id=r.id AND o.reservation IS r.reservation
 WHERE o.id IS NULL OR r.amount>o.available OR r.price<>o.price OR r.name<>o.name)
 AND NOT EXISTS(SELECT 1 FROM requested r JOIN stock t ON t.id=r.id
 GROUP BY r.id HAVING t.max_per_user>0 AND sum(r.amount)+t.owned>t.max_per_user
 OR sum(r.reservation IS NULL)>0 AND sum(r.amount)+t.sold+t.held>t.quantity)
 RETURNING id`,
    ...args,
    JSON.stringify(lines),
    total,
    tax,
    fees,
  );
  return held ? redirect("/cart") : invalid();
}

type Session = {
  id: string;
  url?: string;
  status: string;
  payment_status: string;
  amount_total: number;
  currency: string;
  payment_intent?: string | null;
};
const stripe = (
  config: Config,
  path: string,
  body?: URLSearchParams,
  key?: string,
) => stripeApi<Session>(config, "/checkout/sessions" + path, body, key);
export async function stripeApi<T>(
  config: Config,
  path: string,
  body?: URLSearchParams,
  key?: string,
): Promise<T> {
  if (!config.STRIPE_SECRET_KEY) throw Error("Missing Stripe key");
  const response = await fetch("https://api.stripe.com/v1" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + config.STRIPE_SECRET_KEY,
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    body,
    redirect: "error",
  });
  if (!response.ok) throw Error("Stripe request failed");
  return (await response.json()) as T;
}
function stripeBody(ctx: Context, cart: Cart) {
  const base = new URL(ctx.config.APP_URL).origin;
  const body = new URLSearchParams({
    mode: "payment",
    customer_email: ctx.user.email,
    client_reference_id: String(cart.id),
    "payment_method_types[0]": "card",
    success_url: base + "/purchase/complete?session_id={CHECKOUT_SESSION_ID}",
    cancel_url: base + "/cart",
    expires_at: String(
      Date.parse(cart.expiration_date.replace(" ", "T") + "Z") / 1000,
    ),
  });
  const lines: Line[] = JSON.parse(cart.selection);
  for (const [key, value] of Object.entries({
    cart_id: cart.id,
    event_id: cart.event_id,
    user_id: cart.user_id,
    ticket_quantity: lines.reduce((n, i) => n + i.quantity, 0),
  })) {
    body.set("metadata[" + key + "]", String(value));
    if (cart.total)
      body.set("payment_intent_data[metadata][" + key + "]", String(value));
  }
  const items: { name: string; price: number; quantity: number }[] = [...lines];
  if (cart.tax) items.push({ name: "Sales tax", price: cart.tax, quantity: 1 });
  if (cart.fees)
    items.push({ name: "Processing fee", price: cart.fees, quantity: 1 });
  items.forEach((item, i) => {
    const prefix = "line_items[" + i + "]";
    body.set(prefix + "[price_data][currency]", "usd");
    body.set(prefix + "[price_data][product_data][name]", item.name);
    body.set(prefix + "[price_data][unit_amount]", String(cents(item.price)));
    body.set(prefix + "[quantity]", String(item.quantity));
  });
  return body;
}
async function checkout(ctx: Context, cart: Cart) {
  const { config, q, render, redirect } = ctx;
  if (!config.STRIPE_SECRET_KEY || !config.STRIPE_WEBHOOK_SECRET)
    return render(
      "Checkout",
      "<p>Checkout is unavailable. Please contact the organizer.</p>",
      503,
    );
  if (cart.status === "open") {
    const [locked] = await q<Cart>(
      catalog +
        `
 UPDATE carts SET checkout_started_at=coalesce(checkout_started_at,?),
 expiration_date=datetime(coalesce(checkout_started_at,?),'+31 minutes')
 WHERE id=? AND status='open' AND expiration_date>? AND EXISTS(SELECT 1 FROM sale s WHERE ${waiver})
 RETURNING *`,
      ctx.user.id,
      ctx.user.event_id,
      ctx.now,
      ctx.now,
      ctx.now,
      cart.id,
      ctx.now,
    );
    if (!locked) return redirect("/cart");
    cart = locked;
  }
  if (!cart.checkout_url) {
    const session = await stripe(
      config,
      "",
      stripeBody(ctx, cart),
      "potion-cart-" + cart.id,
    );
    if (
      !session.url ||
      !session.id ||
      session.currency !== "usd" ||
      session.amount_total !== cents(cart.total) ||
      new URL(session.url).origin !== "https://checkout.stripe.com"
    )
      throw Error("Invalid checkout");
    const [saved] = await q(
      `UPDATE carts SET stripe_checkout_id=?,checkout_url=?,status='checkout' WHERE id=? AND status='open' AND expiration_date>? AND stripe_checkout_id IS NULL RETURNING id`,
      session.id,
      session.url,
      cart.id,
      ctx.now,
    );
    if (!saved) return redirect("/cart");
    return redirect(session.url);
  }
  return redirect(cart.checkout_url);
}
async function expire(q: Query, id: string) {
  await q(
    "UPDATE carts SET status='expired',expiration_date=CURRENT_TIMESTAMP,checkout_url=NULL WHERE stripe_checkout_id=? AND status='checkout'",
    id,
  );
}
async function fulfill(q: Query, session: Session) {
  const [cart] = await q<Cart>(
    "SELECT * FROM carts WHERE stripe_checkout_id=?",
    session.id,
  );
  if (!cart) return false;
  if (cart.status === "paid") return true;
  if (
    cart.status !== "checkout" ||
    session.currency !== "usd" ||
    session.amount_total !== cents(cart.total) ||
    session.payment_status !==
      (cart.total === 0 ? "no_payment_required" : "paid")
  )
    return false;
  await q(
    `INSERT INTO orders(user_id,event_id,created_at,total,cart_id,stripe_checkout_id,stripe_payment_intent_id,tax,fees)
 SELECT user_id,event_id,CURRENT_TIMESTAMP,total,id,stripe_checkout_id,nullif(?,''),tax,fees FROM carts
 WHERE id=? AND status='checkout' AND stripe_checkout_id=?`,
    session.payment_intent ?? "",
    cart.id,
    session.id,
  );
  return true;
}
async function pageContent(ctx: Context, name: string) {
  const [row] = await ctx.q<{ content: string | null }>(
    "SELECT content FROM page_contents WHERE event_id=? AND page=?",
    ctx.user.event_id,
    name,
  );
  return row?.content
    ? `<div class="prose prose-invert">${richText(row.content)}</div>`
    : "";
}
async function complete(ctx: Context) {
  const id = new URL(ctx.req.url).searchParams.get("session_id") || "";
  const [cart] = await ctx.q<Cart>(
    "SELECT * FROM carts WHERE stripe_checkout_id=? AND user_id=? AND event_id=?",
    id,
    ctx.user.id,
    ctx.user.event_id,
  );
  if (!cart) return ctx.render("Checkout", "<p>Checkout not found.</p>", 404);
  if (
    cart.status === "paid" ||
    (await fulfill(
      ctx.q,
      await stripe(ctx.config, "/" + encodeURIComponent(id)),
    ))
  )
    return ctx.render(
      "Order completed",
      (await pageContent(ctx, "checkout-complete")) +
        '<p>Thank you for your order. <a href="/profile">View your tickets</a>.</p>',
    );
  return ctx.render(
    "Checkout",
    "<p>Payment has not been confirmed yet. Check your orders in a few minutes.</p>",
    202,
  );
}
export async function shop(ctx: Context): Promise<Response> {
  const { q, path, user, req, form, render, redirect, now } = ctx;
  const post = req.method === "POST";
  if (path === "/purchase") return purchase(ctx);
  if (path === "/purchase/complete" && !post) return complete(ctx);
  if (
    path !== "/cart" &&
    !(post && ["/purchase/checkout", "/purchase/cancel"].includes(path))
  )
    return render("Not found", "", 404);
  const [cart] = await q<Cart>(
    `SELECT c.* FROM carts c,(SELECT ? stamp) a WHERE c.user_id=? AND ${active} ORDER BY c.id DESC LIMIT 1`,
    now,
    user.id,
  );
  if (!cart)
    return render(
      "Cart",
      '<p>Your cart is empty. <a href="/purchase">Choose tickets</a>.</p>',
    );
  if (post && form.get("cart_id") !== String(cart.id)) return redirect("/cart");
  const cancel =
    post && (path === "/purchase/cancel" || form.get("action") === "cancel");
  if (cart.stripe_checkout_id && (cancel || cart.expiration_date <= now)) {
    const endpoint = "/" + encodeURIComponent(cart.stripe_checkout_id);
    const session = await stripe(ctx.config, endpoint);
    if (session.status === "complete")
      return redirect(
        "/purchase/complete?session_id=" + encodeURIComponent(session.id),
      );
    if (
      session.status === "expired" ||
      (cancel &&
        (await stripe(ctx.config, endpoint + "/expire", new URLSearchParams()))
          .status === "expired")
    ) {
      await expire(q, cart.stripe_checkout_id);
      return redirect("/purchase");
    }
    return render(
      "Cart",
      "<p>Checkout is being updated. Please try again shortly.</p>",
      409,
    );
  }
  if (cancel) {
    await q(
      "UPDATE carts SET status='expired',expiration_date=? WHERE id=? AND stripe_checkout_id IS NULL AND status IN ('open','checkout')",
      now,
      cart.id,
    );
    return redirect("/purchase");
  }
  if (post) {
    if (cart.event_id !== user.event_id) return redirect("/cart");
    return checkout(ctx, cart);
  }
  const lines: Line[] = JSON.parse(cart.selection);
  const id = `<input type="hidden" name="cart_id" value="${cart.id}">`;
  return render(
    "Cart",
    `${await pageContent(ctx, "checkout")}<section class="card">${lines.map((i) => `<article><h3>${e(i.name)}${i.reservation ? " (reserved)" : ""}</h3><span>${i.quantity} × ${money(i.price)}</span><strong>${money(i.price * i.quantity)}</strong></article>`).join("")}
 ${cart.tax ? `<p>Sales tax ${money(cart.tax)}</p>` : ""}${cart.fees ? `<p>Processing fee ${money(cart.fees)}</p>` : ""}
 <h3>Total ${money(cart.total)} USD</h3><p>Held until ${e(cart.expiration_date)} UTC</p>
 ${cart.event_id === user.event_id ? `<form method="post" action="/purchase/checkout">${id}<button class="primary">${cart.checkout_url ? "Resume checkout" : "Checkout with Stripe"}</button></form>` : "<p>Switch back to the event for this cart to check out.</p>"}
 <form method="post" action="/purchase/cancel">${id}<button>Empty cart</button></form></section>`,
  );
}

export async function webhook(
  req: Request,
  config: Config,
  q: Query,
): Promise<Response> {
  if (req.method !== "POST") return new Response(null, { status: 405 });
  if (!config.STRIPE_WEBHOOK_SECRET) return new Response(null, { status: 503 });
  const parts = (req.headers.get("stripe-signature") || "")
    .split(",")
    .map((s) => s.trim());
  const timestamp = parts.find((p) => p.startsWith("t="))?.slice(2) || "";
  const invalid = () => new Response(null, { status: 400 });
  if (
    !/^\d+$/.test(timestamp) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
  )
    return invalid();
  if (Number(req.headers.get("content-length")) > 1000000)
    return new Response(null, { status: 413 });
  const raw = await req.text();
  if (raw.length > 1000000) return new Response(null, { status: 413 });
  const digest = bytesToHex(
    hmac(
      sha256,
      utf8ToBytes(config.STRIPE_WEBHOOK_SECRET),
      utf8ToBytes(timestamp + "." + raw),
    ),
  );
  if (
    !parts.some(
      (p) =>
        p.startsWith("v1=") &&
        equalBytes(utf8ToBytes(p.slice(3)), utf8ToBytes(digest)),
    )
  )
    return invalid();
  let event: { type: string; data: { object: Session } };
  try {
    event = JSON.parse(raw);
  } catch {
    return invalid();
  }
  if (
    ![
      "checkout.session.completed",
      "checkout.session.async_payment_succeeded",
      "checkout.session.expired",
      "checkout.session.async_payment_failed",
    ].includes(event?.type)
  )
    return new Response(null, { status: 204 });
  const session = event.data?.object;
  if (!session || typeof session.id !== "string" || !session.id)
    return invalid();
  if (
    event.type === "checkout.session.expired" ||
    event.type === "checkout.session.async_payment_failed"
  )
    await expire(q, session.id);
  else if (session.payment_status !== "unpaid" && !(await fulfill(q, session)))
    return new Response(null, { status: 409 });
  return new Response(null, { status: 200 });
}

function equalBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}
