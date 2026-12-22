import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { attendee, eventPage, type Query, type Ticket } from "./db";
import logo from "../views/logo-text.svg?raw";
import favicon from "../views/logo.svg?raw";
import client from "../views/portal.js.txt?raw";
import { profile, profilePages, shifts } from "./profile";
import {
  escape as e,
  layout,
  login,
  panel,
  legal,
  richText,
  type Config,
} from "./views";

const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; script-src 'self'; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};
const redirect = (location: string, cookie?: string) =>
  new Response(null, {
    status: 302,
    headers: {
      ...headers,
      Location: location,
      ...(cookie ? { "Set-Cookie": cookie } : {}),
    },
  });
const assets = new Map([
  ["/logo.svg", [favicon, "image/svg+xml"]],
  ["/logo-text.svg", [logo, "image/svg+xml"]],
  ["/portal.js", [client, "text/javascript"]],
]);
function ticket(t: Ticket) {
  return `<article><div><h3>${e(t.name)}${t.addon ? "<span class='badge'>Add-on</span>" : ""}</h3><p>${e(t.description)}</p>${t.expiration_date ? `<small>Expires ${e(t.expiration_date)} UTC</small>` : ""}</div><strong>$${e(t.price)}</strong></article>`;
}
export async function handle(
  req: Request,
  config: Config,
  query: Query,
  date = new Date(),
) {
  const path = new URL(req.url).pathname;
  const page = (text: string, status = 200) =>
    new Response(req.method === "HEAD" ? null : text, { status, headers });
  const asset = assets.get(path);
  if (asset && ["GET", "HEAD"].includes(req.method))
    return new Response(req.method === "HEAD" ? null : asset[0], {
      headers: {
        "Content-Type": asset[1],
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  const profilePage = profilePages.find(([url]) => url === path);
  const post = req.method === "POST";
  if (
    !profilePage &&
    ![
      "/",
      "/volunteer",
      "/purchase",
      "/privacy-policy",
      "/terms-of-service",
      "/login-redirect",
      "/login",
      "/logout",
    ].includes(path)
  )
    return page("Not Found", 404);
  const allow =
    path === "/logout"
      ? "POST"
      : path === "/login"
        ? "GET, HEAD, POST"
        : "GET, HEAD";
  if (!allow.split(", ").includes(req.method))
    return new Response(null, {
      status: 405,
      headers: { ...headers, Allow: allow },
    });
  if (path === "/login-redirect") return redirect("/login");
  if (path === "/privacy-policy" || path === "/terms-of-service")
    return page(
      layout(
        config,
        path === "/privacy-policy" ? "Privacy policy" : "Terms of service",
        `<main class="legal"><a href="/">POTION</a>${legal(path, config)}</main>`,
      ),
    );
  if (path === "/login" && !post) return page(login(config));
  if (post && req.headers.get("origin") !== new URL(config.APP_URL).origin)
    return page("Forbidden", 403);
  const now = date.toISOString().slice(0, 19).replace("T", " ");
  const cookie = "potion_session=";
  const flags =
    "; Path=/; HttpOnly; SameSite=Lax" +
    (config.APP_URL.startsWith("https:") ? "; Secure" : "");
  let token = req.headers
    .get("cookie")
    ?.match(/(?:^|;\s*)potion_session=([0-9a-f]{64})(?:;|$)/)?.[1];
  let email: string | null = null;
  let remember = false;
  if (path === "/login") {
    if (
      !/^\d+$/.test(req.headers.get("content-length") ?? "") ||
      Number(req.headers.get("content-length")) > 1024
    )
      return page("Invalid form size", 400);
    const form = new URLSearchParams(await req.text());
    token = form.get("token") ?? "";
    email = form.get("email")?.trim().toLowerCase() ?? null;
    remember = form.has("remember");
  }
  const hash =
    token && /^[0-9a-f]{64}$/.test(token)
      ? bytesToHex(sha256(utf8ToBytes(token)))
      : null;
  try {
    if (path === "/logout") {
      if (hash) await query("DELETE FROM sessions WHERE token_hash=?", hash);
      return redirect("/login", cookie + flags + "; Max-Age=0");
    }
    const user =
      hash && (await attendee(query, hash, config.DEFAULT_EVENT_ID, now));
    if (!user || (email !== null && email !== user.email.toLowerCase()))
      return post ? page(login(config, true), 401) : redirect("/login");
    if (post)
      return redirect(
        "/",
        cookie + token + flags + (remember ? "; Max-Age=604800" : ""),
      );
    const data = await eventPage(query, user, path === "/purchase", now);
    if (!data)
      return page(
        layout(
          config,
          "Dashboard",
          '<main class="legal"><h1>No event available</h1><form action="/logout" method="post"><button>Sign out</button></form></main>',
        ),
        404,
      );
    const { event, reserved, general, closed, next } = data;
    let title = event.title ?? "Dashboard",
      body = "";
    if (profilePage) {
      title = path === "/profile" ? "Tickets" : profilePage[1];
      body = await profile(query, user, path, reserved);
    } else if (path === "/volunteer") {
      title = "Volunteer Signups";
      body =
        '<p class="alert">Volunteer signups are closed.</p>' +
        (await shifts(query, user.event_id));
    } else if (path === "/") {
      body = '<section class="homepage prose prose-invert">';
      if (event.content) body += richText(event.content);
      else
        body += `<h2>${e(event.name)}</h2><p>${e(event.location)}</p><p>${e(event.start_date)} – ${e(event.end_date)}</p>`;
      body += "</section>";
      if (reserved.length)
        body +=
          '<p class="alert">You have reserved tickets for this event! <a href="/purchase">View tickets</a></p>';
      if (user.pending)
        body +=
          '<p class="alert">You have pending ticket transfers. <a href="/profile/transfers">View transfers</a></p>';
    } else {
      title = "Purchase Tickets";
      if (closed) body = "<p>Ticket sales are closed.</p>";
      else {
        body = `<div class="prose prose-invert">${richText(event.content)}</div><p class="alert">Availability only. Checkout is unavailable here.</p><section class="card"><h3>General Sale Tickets</h3>`;
        body += general.length
          ? general.map(ticket).join("")
          : next
            ? `<p>Tickets will be available for purchase on ${e(next)} UTC</p>`
            : "<p>There are no tickets available for this event.</p>";
        body += "</section>";
        if (reserved.length)
          body +=
            '<section class="card"><h3>Your Reserved Tickets</h3>' +
            reserved.map(ticket).join("") +
            "</section>";
      }
    }
    return page(panel(config, title, body, path, event));
  } catch (error) {
    console.error(
      "Attendee request failed",
      error instanceof Error ? error.name : "unknown",
    );
    return page("Service unavailable", 503);
  }
}
