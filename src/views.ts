import { allowed, sections, gateMenu } from "./access";
import type { Attendee, EventInfo } from "./db";
import theme from "../dist/theme.css?raw";
import { Parser } from "htmlparser2";
import privacy from "../views/privacy-policy.html?raw";
import terms from "../views/terms-of-service.html?raw";
export type Config = {
  APP_KEY?: string;
  /** Stripe for ticket sales. The admin panel can save a key instead. */
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** A local stand-in for Stripe, honored only on localhost. */
  STRIPE_API_BASE?: string;
  SALES_TAX_RATE?: string;
  STRIPE_FEE_PERCENTAGE?: string;
  STRIPE_FEE_FLAT?: string;
  /** The ticket service which takes payments, and the secret shared with it. */
  TICKETBREW_URL?: string;
  TICKETBREW_SECRET?: string;
  /** Lets gate staff create a free ticket, as in the original. */
  GATE_ADMIN_PASSWORD?: string;
  RESEND_API_KEY?: string;
  ORG_NAME: string;
  MAIL_FROM: string;
  APP_URL: string;
  DEFAULT_EVENT_ID: string;
};
export function ticketing(config: Config) {
  const url = config.TICKETBREW_URL?.replace(/\/+$/, ""),
    secret = config.TICKETBREW_SECRET;
  return url && secret ? { url, secret } : null;
}
export function escape(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
export function legal(path: string, config: Config) {
  const values: Record<string, string> = {
    "app.copyrightOrg": config.ORG_NAME,
    "app.url": config.APP_URL,
    "mail.from.address": config.MAIL_FROM,
  };
  const source = path === "/privacy-policy" ? privacy : terms;
  return source.replace(/\{\{ config\('([^']+)'\) \}\}/g, (_, key) =>
    escape(values[key]),
  );
}

// Reconstruct a small formatting subset without carrying over arbitrary HTML attributes.
export function richText(source: string | null) {
  const allowed = new Set([
    "p",
    "h2",
    "h3",
    "strong",
    "em",
    "b",
    "i",
    "ol",
    "ul",
    "li",
    "blockquote",
    "a",
    "br",
  ]);
  let out = "";
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (!allowed.has(tag)) return;
      const href = attrs.href ?? "";
      const link =
        tag === "a" && /^(https?:\/\/|mailto:|\/(?![\/\\])|#)/i.test(href);
      out += link ? `<a href="${escape(href)}">` : `<${tag}>`;
    },
    ontext(text) {
      out += escape(text);
    },
    onclosetag(tag) {
      if (allowed.has(tag) && tag !== "br") out += `</${tag}>`;
    },
  });
  parser.end(source ?? "");
  return out;
}
const paths = {
  ban: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M6 6l12 12",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  chart: "M4 19v-6h3v6zM11 19V9h3v10zM18 19V4h3v15z",
  bell: "M5 10a7 7 0 1 1 14 0q0 5 2 7H3q2-2 2-7M10 20q2 3 4 0",
  home: "M2 11 12 1.8 22 11M4 9v11q0 1 1 1h5v-7h4v7h5q1 0 1-1V9",
  profile:
    "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5.5 18q6.5-7 13 0",
  ticket:
    "M3 5h18a1 1 0 0 1 1 1v3a3 3 0 0 0 0 6v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-3a3 3 0 0 0 0-6V6a1 1 0 0 1 1-1ZM16 5v2m0 3v1m0 3v1m0 3v1M7 12h6m-6 3h3",
  calendar:
    "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 2v3m10-3v3M3 9h18m-10 3h.1m3 0h.1m3 0h.1M7.9 15H8m3 0h.1m3 0h.1m3 0h.1M8 18h.1m3 0h.1m3 0h.1",
  account:
    "M16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 20C4 10 20 10 20 20Q12 24 4 20Z",
  transfer: "M4 8h16l-4-4m4 12H4l4 4m-4-4 4-4m12-4-4 4",
  document: "M5 2h9l5 5v15H5ZM13 2v6h6m-10 5h7m-7 4h5",
  bag: "M4 7h16l1 14H3ZM9 10V5a3 3 0 0 1 6 0v5",
  menu: "M3 5h18M3 12h18M3 19h18",
  eye: "M2 12Q12-4 22 12Q12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
};
type Icon = keyof typeof paths;
function icon(name: Icon) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
}
export type Item = readonly [string, string, Icon];
export function links(items: readonly Item[], current: string) {
  return items
    .map(
      ([url, label, symbol]) =>
        `<a href="${url}" ${current === url ? 'aria-current="page"' : ""}>${icon(symbol)}${label}</a>`,
    )
    .join("");
}
const brand =
  '<a class="brand" href="/"><img height="40" width="97" src="/logo-text.svg" alt="POTION"></a>';
const avatar =
  '<svg class="avatar" aria-hidden="true" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="#03638a"/><circle cx="17.5" cy="18" r="14" fill="#f4f4d8"/><path d="m14 16 2 1-2 1m10-3-2 1 2 1" stroke="#18181b" stroke-width="1.2"/><path d="M15 22q5 8 10-1Z" fill="#18181b"/></svg>';
function footer(config: Config) {
  return `<footer><a href="mailto:${escape(config.MAIL_FROM)}">Contact Us</a><div><a href="/privacy-policy">Privacy Policy</a> ‒ <a href="/terms-of-service">Terms of Service</a></div></footer>`;
}
export function layout(
  config: Config,
  title: string,
  body: string,
  kind = "simple",
) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="/logo.svg">
 <title>${escape(title)} · POTION</title><style>${theme}</style><script defer src="/portal.js"></script></head><body class="${kind}">${body}${footer(config)}</body></html>`;
}
export function login(config: Config, error = false) {
  return layout(
    config,
    "Sign in",
    `<main class="auth"><section class="card">${brand}
 <h1>Sign in</h1>
 <p>or <a href="/register">sign up for an account</a></p>
 <form method="post" action="/login">
 ${error ? '<p role="alert">Check your email address and password.</p>' : ""}
 <div><label for="email">Email address<sup>*</sup></label><input id="email" type="email" name="email" required autocomplete="username" maxlength="254"></div>
 <div><div class="field-label"><label for="token">Password<sup>*</sup></label><a href="/forgot-password">Forgot password?</a></div>
 <div class="password"><input id="token" name="token" type="password" required maxlength="256" autocomplete="current-password"><button id="reveal" type="button" aria-label="Show password" aria-pressed="false">${icon("eye")}</button></div></div>
 <label class="remember"><input type="checkbox" name="remember">Remember me</label>
 <button class="primary">Sign in</button></form></section></main>`,
  );
}

export function panel(
  config: Config,
  title: string,
  body: string,
  path: string,
  event: EventInfo,
  user: Attendee,
  events: { id: number; name: string }[],
) {
  const admin = path.startsWith("/admin"),
    gate = path.startsWith("/gate"),
    staff = admin || gate;
  const logo = admin
    ? brand
        .replace('href="/"', 'href="/admin"')
        .replace("/logo-text", "/admin-logo-text")
    : brand;
  const items: Item[] = [
    ["/", "Dashboard", "home"],
    ["/profile", "My Profile", "profile"],
  ];
  if (user.ticketing !== "off" && event.active)
    items.push(["/tickets/buy", "Purchase Tickets", "ticket"]);
  items.push(["/volunteer", "Volunteer", "calendar"]);
  if (event.voting_enabled)
    items.push(["/art-grants", "Art Grants", "document"]);
  const others: Item[] = [];
  if (staff) others.push(["/", "Return to Main Site", "home"]);
  if (!admin && allowed(user)) others.push(["/admin", "Admin Site", "lock"]);
  if (!gate && (user.gate || user.admin))
    others.push(["/gate", "Gate Site", "ticket"]);
  const current = path
    .split("/")
    .slice(0, staff ? 3 : 2)
    .join("/");
  const menu = admin
    ? sections
        .map(([label, list]) => {
          const entries = list.filter(([url]) =>
            allowed(user, url.split("/")[2]),
          );
          return entries.length
            ? (label ? "<h3>" + label + "</h3>" : "") + links(entries, current)
            : "";
        })
        .join("")
    : links(gate ? gateMenu : items, current);
  const selection =
    staff || events.length > 1
      ? `<form class="switch" method="post" action="${admin ? "/admin" : gate ? "/gate" : ""}/select"><select aria-label="Event" name="event">${events.some((row) => row.id === user.event_id) ? "" : `<option value="">${escape(event.name)}</option>`}${events.map((row) => `<option value="${row.id}" ${user.event_id === row.id ? "selected" : ""}>${escape(row.name)}</option>`).join("")}</select><button>Select</button></form>`
      : `<div class="event">${escape(event.name)}</div>`;
  const navigation = `${selection}<nav aria-label="Main">${menu}${others.length ? "<hr>" + links(others, path) : ""}</nav>`;
  const notice =
    user.global_lock || event.lockdown
      ? escape(user.banner || "POTION is in read-only mode.")
      : event.tickets_locked && !staff
        ? "Ticket sales are closed for this event."
        : "";
  return layout(
    config,
    title,
    `<header><button class="hamburger" popovertarget="drawer" aria-label="Open navigation">${icon("menu")}</button>${logo}
 <a class="bell" href="/notifications" aria-label="Notifications">${icon("bell")}${user.unread || ""}</a>
 <button class="account" popovertarget="user-menu" aria-label="Account menu">${avatar}</button>
 <div popover id="user-menu"><a href="/profile/account">My Profile</a><form method="post" action="/logout"><button>Sign out</button></form></div></header>
 <aside class="sidebar">${navigation}</aside><aside id="drawer" popover>${logo}${navigation}</aside>
 <main>${notice ? `<div class="notice">${notice}</div>` : ""}${path.startsWith("/profile") ? '<a class="breadcrumb" href="/profile">My Profile</a>' : ""}<h1>${escape(title)}</h1>${body}</main>`,
    "panel" + (admin ? " management" : gate ? " gate" : ""),
  );
}
