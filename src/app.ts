import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { attendee, eventPage, type Query, type Ticket } from "./db";
import { escape as e, layout, legal, richText, type Config } from "./views";

const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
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
const login = `<h1>Sign in</h1><form method="post" action="/login"><label>Access token<input type="password" name="token" required maxlength="64" autocomplete="off"></label><button>Sign in</button></form>`;
function ticket(t: Ticket) {
  return `<article><div><h3>${e(t.name)}${t.addon ? " · Add-on" : ""}</h3><p>${e(t.description)}</p>${t.expiration_date ? `<small>Expires ${e(t.expiration_date)} UTC</small>` : ""}</div><strong>$${e(t.price)}</strong></article>`;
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
  const post = req.method === "POST";
  if (
    ![
      "/",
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
        path === "/privacy-policy" ? "Privacy policy" : "Terms of service",
        legal(path, config),
      ),
    );
  if (path === "/login" && !post) return page(layout("Sign in", login));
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
  if (path === "/login") {
    if (
      !/^\d+$/.test(req.headers.get("content-length") ?? "") ||
      Number(req.headers.get("content-length")) > 256
    )
      return page("Invalid form size", 400);
    token = new URLSearchParams(await req.text()).get("token") ?? "";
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
    if (!user)
      return post
        ? page(
            layout(
              "Sign in",
              login + "<p>Invalid or expired access token.</p>",
            ),
            401,
          )
        : redirect("/login");
    if (post) return redirect("/", cookie + token + flags);
    const purchase = path === "/purchase";
    const data = await eventPage(query, user, purchase, now);
    if (!data)
      return page(
        layout("Dashboard", "<h1>No event available</h1>", true),
        404,
      );
    const { event, reserved, general, closed, next } = data;
    const title = purchase ? "Purchase Tickets" : (event.title ?? "Dashboard");
    let body = `<h1>${e(title)}</h1>`;
    if (!purchase) {
      body += `<p>${e(event.name)}${event.location ? " · " + e(event.location) : ""}<br>${e(event.start_date)} – ${e(event.end_date)}</p>`;
      if (reserved.length)
        body += "<aside>You have reserved tickets for this event!</aside>";
      if (user.pending)
        body += "<aside>You have pending ticket transfers.</aside>";
      body += `<div class="prose">${richText(event.content)}</div>`;
      if (event.active)
        body += '<a class="action" href="/purchase">View tickets</a>';
    } else if (closed) body += "<p>Ticket sales are closed.</p>";
    else {
      body +=
        `<div class="prose">${richText(event.content)}</div>` +
        "<p>Availability only. Checkout is unavailable here.</p><h2>General Sale Tickets</h2>";
      body += general.length
        ? general.map(ticket).join("")
        : next
          ? `<p>Tickets will be available for purchase on ${e(next)} UTC</p>`
          : "<p>There are no tickets available for this event.</p>";
      if (reserved.length)
        body +=
          "<h2>Your Reserved Tickets</h2>" + reserved.map(ticket).join("");
    }
    return page(layout(title, body, true));
  } catch (error) {
    console.error(
      "Attendee request failed",
      error instanceof Error ? error.name : "unknown",
    );
    return page("Service unavailable", 503);
  }
}
