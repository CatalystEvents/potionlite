// The screens for selling tickets from Potion Lite itself. "Potion Lite Tickets" has a cart,
// reservations, add-ons, tax and fees. "Simple Stripe" goes from one form to payment.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Context } from "../context";
import { escape as e, richText, type Config } from "../views";
import {
  Refused,
  active,
  cents,
  completeCart,
  insertCart,
  nextSale,
  offers,
  pickLines,
  releaseCart,
  sale,
  stamp,
  subtotal,
  type Cart,
  type Line,
  type Offer,
} from "./core";
import {
  apiBase,
  fulfill,
  stripeApi,
  stripeKeys,
  type Session,
} from "./stripe";

const money = (value: number) => "$" + value.toFixed(2);
const title = "Purchase Tickets";

/** Sales tax, then the card fee grossed up so the organizer receives the ticket price. */
export function charges(amount: number, config: Config) {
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
    const nextTax = Math.round((amount + fees) * rate);
    const nextFees = amount
      ? Math.round((amount + nextTax + flat) / (1 - percentage)) -
        amount -
        nextTax
      : 0;
    if (tax === nextTax && fees === nextFees) return { tax, fees };
    tax = nextTax;
    fees = nextFees;
  }
  throw Error("Invalid total");
}

const field = (o: Offer) =>
  o.reservation === null ? "ticket_" + o.id : "reserved_" + o.reservation;
function offer(o: Offer, selected: string | null) {
  const input =
    o.reservation === null
      ? `<input type="number" min="0" max="${o.available}" value="0"`
      : `<input type="checkbox" value="1" ${selected === String(o.reservation) ? "checked" : ""}`;
  return `<article><div><h3>${e(o.name)}${o.addon ? " <span class='badge'>Add-on</span>" : ""}</h3><p>${e(o.description)}</p>${o.expiration_date ? `<small>Expires ${e(o.expiration_date)} UTC</small>` : ""}</div><strong>${money(o.price)}</strong><label>${o.reservation ? "Select" : "Quantity"} ${input} aria-label="${e(o.name)}" name="${field(o)}"></label></article>`;
}

/** The waiver, signed in place, before tickets can be chosen. */
export async function waiverPage(c: Context, name: string, waiver: string) {
  const [profile] = await c.q<{ name: string | null }>(
    "SELECT name FROM users WHERE id=?",
    c.user.id,
  );
  const version = bytesToHex(sha256(utf8ToBytes(waiver)));
  return c.render(
    title,
    `<section class="card"><h2>${e(name)} waiver</h2><p>Sign the waiver to continue to ticket selection.</p><div class="prose">${richText(waiver)}</div>
 ${
   profile.name
     ? `<form method="post" action="/profile/waivers"><input type="hidden" name="version" value="${version}"><input type="hidden" name="next" value="buy">
 <p>I agree to the terms of this waiver and understand I am signing it electronically.</p>
 <label>Full legal name as listed in your profile <input required name="signature" maxlength="255"></label><button class="primary">Sign and continue</button></form>`
     : '<p><a href="/profile/account">Add your legal name to sign</a></p>'
 }</section>`,
  );
}

async function pageContent(c: Context, name: string) {
  const [row] = await c.q<{ content: string | null }>(
    "SELECT content FROM page_contents WHERE event_id=? AND page=?",
    c.user.event_id,
    name,
  );
  return row?.content
    ? `<div class="prose prose-invert">${richText(row.content)}</div>`
    : "";
}

/** The person's unfinished cart from either of the backends run here. */
async function ownCart(c: Context) {
  const [cart] = await c.q<Cart>(
    `SELECT c.* FROM carts c,(SELECT ? stamp) a WHERE c.user_id=? AND c.backend IN ('native','simple') AND ${active} ORDER BY c.id DESC LIMIT 1`,
    c.now,
    c.user.id,
  );
  return cart;
}

/** /tickets/buy */
export async function buy(c: Context): Promise<Response> {
  const simple = c.user.ticketing === "simple";
  const { user, q, now, form, render, redirect } = c;
  const who = { user_id: user.id, event_id: user.event_id };
  const post = c.req.method === "POST";
  const state = await sale(q, user.event_id, user.id, now);
  if (!state?.open)
    return render(title, "<p>Ticket sales are closed.</p>", post ? 409 : 200);
  if (!state.signed) return waiverPage(c, state.name, state.waiver ?? "");
  const existing = await ownCart(c);
  // Simple Stripe has no cart of its own: finish or cancel the unfinished payment first.
  if (simple && existing) return redirect("/tickets/cart");
  const available = (await offers(q, who, now)).filter(
    (o) => !simple || (!o.addon && o.reservation === null),
  );
  if (!post) {
    const general = available.filter((o) => o.reservation === null),
      reserved = available.filter((o) => o.reservation !== null);
    const selected = new URL(c.req.url).searchParams.get("reserved");
    const [{ tickets_per_sale }] = await q<{ tickets_per_sale: number }>(
      "SELECT tickets_per_sale FROM events WHERE id=?",
      user.event_id,
    );
    const next = general.length ? null : await nextSale(q, user.event_id, now);
    const none = next
      ? `Tickets will be available for purchase on ${e(next)} UTC`
      : "There are no tickets available for this event.";
    return render(
      title,
      `${await pageContent(c, "ticket-purchase")}
 ${existing ? '<p class="alert">You have tickets on hold. <a href="/tickets/cart">View cart</a></p>' : ""}
 <form method="post" action="/tickets/buy"><section class="card"><h3>General Sale Tickets</h3>
 ${general.length ? `<p>Up to ${tickets_per_sale} per sale.</p>` + general.map((o) => offer(o, null)).join("") : `<p>${none}</p>`}</section>
 ${reserved.length ? `<section class="card"><h3>Your Reserved Tickets</h3>${reserved.map((o) => offer(o, selected)).join("")}</section>` : ""}
 ${available.length ? `<button class="primary">${simple ? "Continue to payment" : "Review cart"}</button>` : ""}</form>`,
    );
  }
  const retry = (message: string) =>
    render(
      title,
      `<p class="alert" role="alert">${e(message)} <a href="/tickets/buy">Choose tickets again</a></p>`,
      409,
    );
  const byField = new Map(available.map((o) => [field(o), o]));
  const items: unknown[] = [];
  const seen = new Set<string>();
  for (const [key, value] of form) {
    if (!/^(ticket|reserved)_/.test(key)) continue;
    if (seen.has(key) || !/^\d+$/.test(value))
      return retry("Check the quantities.");
    seen.add(key);
    if (!Number(value)) continue;
    const o = byField.get(key);
    if (!o) return retry("A ticket is no longer available.");
    items.push({
      id: o.id,
      reservation: o.reservation,
      quantity: Number(value),
    });
  }
  let cart: Cart;
  try {
    const lines = pickLines(available, items);
    const { tax, fees } = simple
      ? { tax: 0, fees: 0 }
      : charges(subtotal(lines), c.config);
    cart = await insertCart(
      q,
      who,
      now,
      lines,
      tax,
      fees,
      simple ? "simple" : "native",
    );
  } catch (error) {
    if (error instanceof Refused) return retry(error.message);
    throw error;
  }
  return simple ? pay(c, cart) : redirect("/tickets/cart");
}

function sessionBody(c: Context, cart: Cart) {
  const base = new URL(c.config.APP_URL).origin;
  const body = new URLSearchParams({
    mode: "payment",
    customer_email: c.user.email,
    client_reference_id: String(cart.id),
    "payment_method_types[0]": "card",
    success_url: base + "/tickets/complete?session_id={CHECKOUT_SESSION_ID}",
    cancel_url: base + "/tickets/cart",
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

const unavailable = (c: Context) =>
  c.render(
    "Checkout",
    '<p class="alert" role="alert">Payment is unavailable right now. <a href="/tickets/cart">Try again</a> or contact the organizer.</p>',
    503,
  );

/** Send the buyer to Stripe, or issue free tickets at once. */
async function pay(c: Context, cart: Cart): Promise<Response> {
  const { config, q, now, user, redirect } = c;
  if (!cart.total) {
    const order = await completeCart(
      q,
      now,
      { cart: cart.id, paid: 0, session: "", intent: "" },
      async () => user.id,
    );
    return redirect("/profile?order=" + order);
  }
  if (cart.checkout_url) return redirect(cart.checkout_url);
  const keys = await stripeKeys(config, q);
  if (!keys) return unavailable(c);
  // Stripe needs at least 30 minutes, so the hold is extended once, when payment starts.
  const [locked] = await q<Cart>(
    `UPDATE carts SET checkout_started_at=coalesce(checkout_started_at,?),
 expiration_date=datetime(coalesce(checkout_started_at,?),'+31 minutes')
 WHERE id=? AND status='open' AND expiration_date>? RETURNING *`,
    now,
    now,
    cart.id,
    now,
  );
  if (!locked) return redirect("/tickets/cart");
  let session: Session;
  try {
    session = await stripeApi<Session>(config, keys.key, "/checkout/sessions", {
      body: sessionBody(c, locked),
      idempotency: `potion-cart-${locked.id}-${locked.checkout_started_at}`,
    });
    const hosted =
      apiBase(config) === "https://api.stripe.com"
        ? "https://checkout.stripe.com"
        : new URL(apiBase(config)).origin;
    if (
      !session.id ||
      !session.url ||
      session.currency !== "usd" ||
      session.amount_total !== cents(locked.total) ||
      new URL(session.url).origin !== hosted
    )
      throw Error("Unexpected checkout session");
  } catch (error) {
    console.error(
      "Checkout could not start",
      error instanceof Error ? error.message : "",
    );
    return unavailable(c);
  }
  const [saved] = await q(
    `UPDATE carts SET stripe_checkout_id=?,checkout_url=?,status='checkout' WHERE id=? AND status='open' AND stripe_checkout_id IS NULL RETURNING id`,
    session.id,
    session.url,
    locked.id,
  );
  return saved ? redirect(session.url!) : redirect("/tickets/cart");
}

async function complete(c: Context) {
  const id = new URL(c.req.url).searchParams.get("session_id") || "";
  const find = () =>
    c.q<Cart & { order_id: number | null }>(
      "SELECT *,(SELECT id FROM orders WHERE cart_id=carts.id) order_id FROM carts WHERE stripe_checkout_id=? AND user_id=? AND backend IN ('native','simple')",
      id,
      c.user.id,
    );
  let [cart] = await find();
  if (!cart) return c.render("Checkout", "<p>Checkout not found.</p>", 404);
  const keys = cart.order_id ? null : await stripeKeys(c.config, c.q);
  if (keys) {
    try {
      const session = await stripeApi<Session>(
        c.config,
        keys.key,
        "/checkout/sessions/" + encodeURIComponent(id),
      );
      if (session.payment_status !== "unpaid")
        await fulfill(c.q, c.now, session);
      [cart] = await find();
    } catch {
      // The webhook will still finish the order.
    }
  }
  return cart.order_id
    ? c.redirect("/profile?order=" + cart.order_id)
    : c.render(
        "Checkout",
        '<p>Payment has not been confirmed yet. Check <a href="/profile/orders">your orders</a> in a few minutes.</p>',
        202,
      );
}

/** /tickets/cart, /tickets/checkout, /tickets/cancel and /tickets/complete */
export async function cartPages(c: Context): Promise<Response> {
  const { q, path, user, req, form, render, redirect, now, config } = c;
  const post = req.method === "POST";
  if (path === "/tickets/complete" && !post) return complete(c);
  if (
    path !== "/tickets/cart" &&
    !(post && ["/tickets/checkout", "/tickets/cancel"].includes(path))
  )
    return render("Not found", "", 404);
  const cart = await ownCart(c);
  if (!cart)
    return render(
      "Cart",
      `<p>Your cart is empty.${user.ticketing !== "off" ? ' <a href="/tickets/buy">Choose tickets</a>.' : ""}</p>`,
    );
  if (post && form.get("cart_id") !== String(cart.id))
    return redirect("/tickets/cart");
  const cancel = post && path === "/tickets/cancel";
  if (cart.stripe_checkout_id && (cancel || cart.expiration_date <= now)) {
    const keys = await stripeKeys(config, q);
    if (!keys) return unavailable(c);
    const endpoint =
      "/checkout/sessions/" + encodeURIComponent(cart.stripe_checkout_id);
    let session = await stripeApi<Session>(config, keys.key, endpoint);
    if (session.status === "complete")
      return redirect(
        "/tickets/complete?session_id=" + encodeURIComponent(session.id),
      );
    if (session.status !== "expired" && cancel)
      session = await stripeApi<Session>(
        config,
        keys.key,
        endpoint + "/expire",
        {
          method: "POST",
        },
      );
    if (session.status !== "expired")
      return render(
        "Cart",
        "<p>Checkout is being updated. Please try again shortly.</p>",
        409,
      );
    await releaseCart(q, now, cart.id, cart.stripe_checkout_id);
    return redirect("/tickets/buy");
  }
  if (cancel) {
    await releaseCart(q, now, cart.id);
    return redirect("/tickets/buy");
  }
  if (post) {
    if (cart.event_id !== user.event_id) return redirect("/tickets/cart");
    // Switching sales off stops new payments, but one already started can be finished.
    if (!cart.checkout_url) {
      const state = await sale(q, user.event_id, user.id, now);
      if (
        !state?.open ||
        !state.signed ||
        (user.ticketing !== "native" && user.ticketing !== "simple")
      )
        return render("Cart", "<p>Ticket sales are closed.</p>", 409);
    }
    return pay(c, cart);
  }
  const lines: Line[] = JSON.parse(cart.selection);
  const id = `<input type="hidden" name="cart_id" value="${cart.id}">`;
  const until = stamp(cart.expiration_date, 0);
  return render(
    "Cart",
    `${await pageContent(c, "checkout")}<section class="card">${lines.map((i) => `<article><h3>${e(i.name)}${i.reservation ? " (reserved)" : ""}</h3><span>${i.quantity} × ${money(i.price)}</span><strong>${money(i.price * i.quantity)}</strong></article>`).join("")}
 ${cart.tax ? `<p>Sales tax ${money(cart.tax)}</p>` : ""}${cart.fees ? `<p>Processing fee ${money(cart.fees)}</p>` : ""}
 <h3>Total ${money(cart.total)} USD</h3><p>Held until ${e(until)} UTC</p>
 ${cart.event_id === user.event_id ? `<form method="post" action="/tickets/checkout">${id}<button class="primary">${cart.checkout_url ? "Resume checkout" : cart.total ? "Checkout with Stripe" : "Get tickets"}</button></form>` : "<p>Switch back to the event for this cart to check out.</p>"}
 <form method="post" action="/tickets/cancel">${id}<button>Empty cart</button></form></section>`,
  );
}
