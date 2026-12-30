// The only code which talks to Stripe. Card details never reach Potion Lite: buyers pay
// on Stripe's hosted page, and Stripe confirms payment through the signed webhook.
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  bytesToHex,
  concatBytes,
  hexToBytes,
  randomBytes,
  utf8ToBytes,
} from "@noble/hashes/utils.js";
import type { Query } from "../db";
import type { Config } from "../views";
import { cents, completeCart, releaseCart, Refused, type Cart } from "./core";

export type Session = {
  id: string;
  url?: string;
  status: string;
  payment_status: string;
  amount_total: number;
  currency: string;
  payment_intent?: string | null;
};
type Keys = { key: string; webhookSecret: string };

const events = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.expired",
  "checkout.session.async_payment_failed",
  "charge.refunded",
];

// A local stand-in may replace Stripe, but only for a site served from this computer.
export function apiBase(config: Config) {
  return config.STRIPE_API_BASE &&
    new URL(config.APP_URL).hostname === "localhost"
    ? config.STRIPE_API_BASE
    : "https://api.stripe.com";
}

// Keys pasted into the admin panel are encrypted with APP_KEY, so a copy of the
// database alone does not expose them.
const cipher = (config: Config, nonce: Uint8Array) =>
  xchacha20poly1305(
    sha256(utf8ToBytes("potion-stripe:" + config.APP_KEY)),
    nonce,
  );
export function seal(config: Config, value: string) {
  const nonce = randomBytes(24);
  return bytesToHex(
    concatBytes(nonce, cipher(config, nonce).encrypt(utf8ToBytes(value))),
  );
}
function open(config: Config, sealed: string) {
  const data = hexToBytes(sealed);
  return new TextDecoder().decode(
    cipher(config, data.slice(0, 24)).decrypt(data.slice(24)),
  );
}

/** Server settings win over a connection saved from the admin panel. */
export async function stripeKeys(
  config: Config,
  q: Query,
): Promise<Keys | null> {
  if (config.STRIPE_SECRET_KEY)
    return config.STRIPE_WEBHOOK_SECRET
      ? {
          key: config.STRIPE_SECRET_KEY,
          webhookSecret: config.STRIPE_WEBHOOK_SECRET,
        }
      : null;
  if (!config.APP_KEY) return null;
  const [row] = await q<{
    stripe_key: string | null;
    stripe_webhook_secret: string | null;
  }>("SELECT stripe_key,stripe_webhook_secret FROM settings WHERE id=1");
  if (!row?.stripe_key || !row.stripe_webhook_secret) return null;
  try {
    return {
      key: open(config, row.stripe_key),
      webhookSecret: open(config, row.stripe_webhook_secret),
    };
  } catch {
    // APP_KEY changed. The key must be pasted again.
    return null;
  }
}

export async function stripeApi<T>(
  config: Config,
  key: string,
  path: string,
  {
    method,
    body,
    idempotency,
  }: { method?: string; body?: URLSearchParams; idempotency?: string } = {},
): Promise<T> {
  const response = await fetch(apiBase(config) + "/v1" + path, {
    method: method ?? (body ? "POST" : "GET"),
    headers: {
      Authorization: "Bearer " + key,
      ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotency ? { "Idempotency-Key": idempotency } : {}),
    },
    body: body?.toString(),
    // Workers has no "error" mode. A redirect is left unfollowed and fails the ok check.
    redirect: "manual",
  });
  if (!response.ok) throw Error("Stripe request failed: " + response.status);
  return (await response.json()) as T;
}

/** Register the webhook on the organizer's account, so nobody has to do it by hand. */
export async function createWebhook(config: Config, key: string) {
  const body = new URLSearchParams({
    url: new URL(config.APP_URL).origin + "/stripe/webhook",
    description: "Potion Lite ticket sales",
  });
  events.forEach((event, i) => body.set(`enabled_events[${i}]`, event));
  const endpoint = await stripeApi<{ id: string; secret?: string }>(
    config,
    key,
    "/webhook_endpoints",
    { body },
  );
  if (!endpoint.id || !endpoint.secret) throw Error("No webhook secret");
  return { id: endpoint.id, secret: endpoint.secret };
}
export const deleteWebhook = (config: Config, key: string, id: string) =>
  stripeApi(config, key, "/webhook_endpoints/" + encodeURIComponent(id), {
    method: "DELETE",
  });

/** Issue the tickets for a paid Checkout Session. False if it does not match its cart. */
export async function fulfill(q: Query, now: string, session: Session) {
  const [cart] = await q<Cart>(
    "SELECT * FROM carts WHERE stripe_checkout_id=?",
    session.id,
  );
  if (!cart) return false;
  if (cart.status === "paid") return true;
  if (
    session.currency !== "usd" ||
    session.payment_status !==
      (cart.total === 0 ? "no_payment_required" : "paid") ||
    session.amount_total !== cents(cart.total)
  )
    return false;
  try {
    await completeCart(q, now, {
      cart: cart.id,
      paid: session.amount_total,
      session: session.id,
      intent: session.payment_intent ?? "",
    });
  } catch (error) {
    if (error instanceof Refused) return false;
    throw error;
  }
  return true;
}

function equal(a: string, b: string) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++)
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export async function webhook(
  req: Request,
  config: Config,
  q: Query,
  now: string,
): Promise<Response> {
  const answer = (status: number) => new Response(null, { status });
  if (req.method !== "POST") return answer(405);
  const keys = await stripeKeys(config, q);
  if (!keys) return answer(503);
  const parts = (req.headers.get("stripe-signature") || "")
    .split(",")
    .map((s) => s.trim());
  const timestamp = parts.find((p) => p.startsWith("t="))?.slice(2) || "";
  if (
    !/^\d+$/.test(timestamp) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
  )
    return answer(400);
  if (Number(req.headers.get("content-length")) > 1000000) return answer(413);
  const raw = await req.text();
  if (raw.length > 1000000) return answer(413);
  const digest = bytesToHex(
    hmac(
      sha256,
      utf8ToBytes(keys.webhookSecret),
      utf8ToBytes(timestamp + "." + raw),
    ),
  );
  if (!parts.some((p) => p.startsWith("v1=") && equal(p.slice(3), digest)))
    return answer(400);
  let event: { type: string; data: { object: any } };
  try {
    event = JSON.parse(raw);
  } catch {
    return answer(400);
  }
  if (!events.includes(event?.type)) return answer(204);
  const object = event.data?.object;
  if (!object || typeof object.id !== "string") return answer(400);

  if (event.type === "charge.refunded") {
    // Only a full refund voids tickets. It may have been made in the Stripe dashboard.
    if (object.refunded === true && typeof object.payment_intent === "string")
      await q(
        "UPDATE orders SET refunded=1 WHERE stripe_payment_intent_id=? AND refunded=0",
        object.payment_intent,
      );
    return answer(200);
  }
  // Sessions from TicketBrew or anything else on the same Stripe account are not ours.
  const [cart] = await q<Cart>(
    "SELECT * FROM carts WHERE stripe_checkout_id=? AND coalesce(backend,'native') IN ('native','simple')",
    object.id,
  );
  if (!cart) return answer(200);
  if (
    event.type === "checkout.session.expired" ||
    event.type === "checkout.session.async_payment_failed"
  )
    await releaseCart(q, now, cart.id, object.id);
  else if (
    object.payment_status !== "unpaid" &&
    !(await fulfill(q, now, object))
  )
    return answer(409);
  return answer(200);
}
