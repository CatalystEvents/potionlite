// Exactly one backend sells tickets at a time. An administrator picks it under Ticketing.
import type { Query } from "../db";
import { ticketing as service, type Config } from "../views";
import type { Backend } from "./core";

export type Mode = "off" | Backend;
export const modes: [Mode, string, string][] = [
  ["off", "Off", "No ticket sales. Tickets already issued keep working."],
  [
    "simple",
    "Simple Stripe",
    "Sell ticket types with a price and quantity on Stripe's payment page. No reservations, add-ons, transfers, tax or fee calculation. Refunds are made in the Stripe dashboard.",
  ],
  [
    "native",
    "Potion Lite Tickets",
    "Every ticketing feature, run here: carts, reservations, add-ons, transfers, tax and fees, and refunds.",
  ],
  [
    "ticketbrew",
    "TicketBrew",
    "Every ticketing feature, with payment, transfer and refund screens on a separate TicketBrew service.",
  ],
];

/** What the settings row says, plus whether a Stripe connection is saved there. */
export type Stored = { ticketing?: string; stripe_saved?: number };

export const stripeReady = (config: Config, stored: Stored) =>
  config.STRIPE_SECRET_KEY
    ? !!config.STRIPE_WEBHOOK_SECRET
    : !!stored.stripe_saved && !!config.APP_KEY;

/** Why a backend cannot be used yet, or nothing if it can. */
export function missing(mode: Mode, config: Config, stored: Stored) {
  if (mode === "ticketbrew" && !service(config))
    return "Set TICKETBREW_URL and TICKETBREW_SECRET on the server first.";
  if ((mode === "simple" || mode === "native") && !stripeReady(config, stored))
    return "Connect Stripe below first.";
  return "";
}

/** The selected backend, or off when it is not fully set up. */
export function effective(config: Config, stored: Stored): Mode {
  const mode = modes.find(([m]) => m === stored.ticketing)?.[0] ?? "off";
  return missing(mode, config, stored) ? "off" : mode;
}

export const storedColumns = `ticketing,(stripe_key IS NOT NULL AND stripe_webhook_secret IS NOT NULL) stripe_saved`;
export async function stored(q: Query) {
  const [row] = await q<Stored>(
    `SELECT ${storedColumns} FROM settings WHERE id=1`,
  );
  return row ?? {};
}
export const storedMode = async (q: Query) => (await stored(q)).ticketing;
