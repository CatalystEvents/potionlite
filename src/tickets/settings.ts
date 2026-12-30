// Admin: choose the backend that sells tickets, and connect Stripe.
import type { Context } from "../context";
import { escape as e, type Config } from "../views";
import {
  effective,
  missing,
  modes,
  stored,
  stripeReady,
  type Mode,
} from "./backend";
import {
  createWebhook,
  deleteWebhook,
  seal,
  stripeApi,
  stripeKeys,
} from "./stripe";

const url = "/admin/ticketing";

/** Carts whose payment is still open on the connected Stripe account. */
async function paying(c: Context) {
  const [row] = await c.q<{ n: number }>(
    "SELECT count(*) n FROM carts WHERE backend IN ('native','simple') AND status='checkout' AND expiration_date>?",
    c.now,
  );
  return row.n;
}

/** Past its deadline a payment page is closed, and another account cannot look it up. */
const releaseStale = (c: Context) =>
  c.q(
    "UPDATE carts SET status='expired',checkout_url=NULL WHERE backend IN ('native','simple') AND status='checkout' AND expiration_date<=?",
    c.now,
  );

const webhookUrl = (config: Config) =>
  new URL(config.APP_URL).origin + "/stripe/webhook";

export async function ticketingSettings(c: Context): Promise<Response> {
  if (!c.user.admin) return c.render("Forbidden", "", 403);
  const { config, q, form, redirect } = c;
  const state = await stored(q);
  const page = async (problem = "", status = 200) => {
    const current = effective(config, state);
    const choices = modes
      .map(([mode, name, about]) => {
        const why = missing(mode, config, state);
        return `<label class="choice"><input type="radio" name="mode" value="${mode}" ${current === mode ? "checked" : ""} ${why ? "disabled" : ""} required> <strong>${name}</strong><span class="muted">${e(about)}${why ? " " + e(why) : ""}</span></label>`;
      })
      .join("");
    const keys = await stripeKeys(config, q);
    const connected = !stripeReady(config, state)
      ? "Stripe is not connected."
      : !keys
        ? "The saved Stripe key can no longer be read. Paste it again."
        : `Stripe is connected in ${keys.key.includes("_live_") ? "live" : "test"} mode${config.STRIPE_SECRET_KEY ? " through server settings" : ""}.`;
    const connect = config.STRIPE_SECRET_KEY
      ? "<p>The key is set on the server, so it cannot be changed here.</p>"
      : !config.APP_KEY
        ? "<p>To save a key here, the person who installed the site must first set <code>APP_KEY</code> to a long random value.</p>"
        : `<form method="post" action="${url}">
 <ol><li>In the Stripe dashboard, open <strong>Developers → API keys</strong>.</li>
 <li>Create a restricted key with write access to Checkout Sessions, Webhook Endpoints and Refunds, and read access to PaymentIntents and Charges. A secret key also works.</li>
 <li>Paste it below. Potion Lite sets up the rest.</li></ol>
 <label>Stripe key <input type="password" name="stripe_token" required autocomplete="off" maxlength="255" placeholder="rk_live_…"></label>
 <details><summary>Set up the webhook by hand instead</summary><p>Only needed if the automatic setup fails. Add a webhook for <code>${e(webhookUrl(config))}</code> and paste its signing secret.</p>
 <label>Signing secret <input type="password" name="webhook_token" autocomplete="off" maxlength="255" placeholder="whsec_…"></label></details>
 <button name="action" value="connect">${keys ? "Replace the key" : "Connect Stripe"}</button></form>
 ${state.stripe_saved ? `<form method="post" action="${url}"><button name="action" value="disconnect" data-confirm="Disconnect Stripe? Sales through Stripe will stop.">Disconnect Stripe</button></form>` : ""}`;
    return c.render(
      "Ticketing",
      `${problem ? `<p class="alert" role="alert">${e(problem)}</p>` : ""}
 <form class="card" method="post" action="${url}"><h2>Who sells tickets</h2>${choices}
 <p class="muted">Switching does not move or cancel existing tickets. Refunds go back the way each order was paid.</p>
 <button class="primary" name="action" value="mode">Save</button></form>
 <section class="card"><h2>Stripe</h2><p>${e(connected)}</p>${connect}</section>`,
      status,
    );
  };
  if (c.req.method !== "POST") return page();
  const action = form.get("action");
  if (action === "mode") {
    const mode = modes.find(([m]) => m === form.get("mode"))?.[0] as
      Mode | undefined;
    if (!mode) return page("Choose who sells tickets.", 422);
    const why = missing(mode, config, state);
    if (why) return page(why, 409);
    await q("UPDATE settings SET ticketing=? WHERE id=1", mode);
    c.changes = { ticketing: [state.ticketing, mode] };
    return redirect(url + "?saved=1");
  }
  if (config.STRIPE_SECRET_KEY || !config.APP_KEY)
    return page("The Stripe key cannot be changed here.", 409);
  if (action !== "connect" && action !== "disconnect")
    return page("Unknown action.", 422);
  if (await paying(c))
    return page(
      "A payment is still in progress. Try again in half an hour, when it has finished or expired.",
      409,
    );
  const old = await stripeKeys(config, q);
  const [{ stripe_webhook_id: oldWebhook }] = await q<{
    stripe_webhook_id: string | null;
  }>("SELECT stripe_webhook_id FROM settings WHERE id=1");
  // Best effort: a revoked key cannot remove its own webhook.
  const removeOld = async () => {
    if (old && oldWebhook)
      await deleteWebhook(config, old.key, oldWebhook).catch(() => {});
  };
  if (action === "disconnect") {
    await removeOld();
    await releaseStale(c);
    await q(
      "UPDATE settings SET stripe_key=NULL,stripe_webhook_secret=NULL,stripe_webhook_id=NULL,ticketing=CASE WHEN ticketing IN ('simple','native') THEN 'off' ELSE ticketing END WHERE id=1",
    );
    c.changes = { stripe: "disconnected" };
    return redirect(url + "?saved=1");
  }
  const key = (form.get("stripe_token") ?? "").trim();
  let secret = (form.get("webhook_token") ?? "").trim(),
    id = "";
  if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]{8,250}$/.test(key))
    return page(
      "That is not a Stripe secret or restricted key. It starts with sk_ or rk_.",
      422,
    );
  if (secret && !/^whsec_[A-Za-z0-9]{8,250}$/.test(secret))
    return page("A signing secret starts with whsec_.", 422);
  try {
    await stripeApi(config, key, "/checkout/sessions?limit=1");
    if (!secret) ({ id, secret } = await createWebhook(config, key));
  } catch {
    return page(
      secret
        ? "Stripe did not accept that key."
        : "Stripe did not accept that key, or could not create the webhook. Check the key's permissions and that the site's address is public.",
      422,
    );
  }
  await removeOld();
  await releaseStale(c);
  await q(
    "UPDATE settings SET stripe_key=?,stripe_webhook_secret=?,stripe_webhook_id=nullif(?,'') WHERE id=1",
    seal(config, key),
    seal(config, secret),
    id,
  );
  c.changes = { stripe: "connected" };
  return redirect(url + "?saved=1");
}
