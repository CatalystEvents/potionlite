import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { attendee, eventPage, type Query, type EventInfo } from "./db";
import logo from "../views/logo-text.svg?raw";
import favicon from "../views/logo.svg?raw";
import client from "../views/portal.js.txt?raw";
import { profileAction } from "./profile";
import { auth } from "./auth";
import { volunteer } from "./volunteer";
import { art } from "./art";
import { gate, gateAssets } from "./gate";
import { ticketPages } from "./tickets";
import { effective } from "./tickets/backend";
import { apiBase, webhook } from "./tickets/stripe";
import { ticketingApi } from "./tickets/ticketbrew";
import { admin } from "./admin";
import { allowed } from "./access";
import type { Context } from "./context";
import { flushMail } from "./mail";
import { show } from "./time";
import adminLogo from "../views/admin-logo-text.svg?raw";
import {
  escape as e,
  layout,
  login,
  panel,
  legal,
  richText,
  ticketing,
  type Config,
} from "./views";

const headers = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; script-src 'self'; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'",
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
const assets = new Map<string, string[]>([
  ...gateAssets,
  ["/admin-logo-text.svg", [adminLogo, "image/svg+xml"]],
  ["/logo.svg", [favicon, "image/svg+xml"]],
  ["/logo-text.svg", [logo, "image/svg+xml"]],
  ["/portal.js", [client, "text/javascript"]],
]);
/** Handle a request, then deliver any mail its writes queued. */
export async function handle(
  req: Request,
  config: Config,
  query: Query,
  date = new Date(),
) {
  const response = await route(req, config, query, date);
  // Forms may redirect to the ticket service, or to a local stand-in for Stripe.
  const service = ticketing(config);
  const origins = [service?.url, apiBase(config)]
    .filter((url) => url && url !== "https://api.stripe.com")
    .map((url) => new URL(url!).origin);
  const policy = response.headers.get("Content-Security-Policy");
  if (origins.length && policy)
    response.headers.set(
      "Content-Security-Policy",
      policy.replace(
        "form-action 'self'",
        "form-action 'self' " + origins.join(" "),
      ),
    );
  if (req.method === "POST" && response.status < 400) {
    try {
      await flushMail(config, query);
    } catch {
      console.error("Potion could not process queued mail");
    }
  }
  return response;
}
async function route(req: Request, config: Config, query: Query, date: Date) {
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
  const post = req.method === "POST";
  if (path === "/stripe/webhook")
    return webhook(
      req,
      config,
      query,
      date.toISOString().slice(0, 19).replace("T", " "),
    );
  // Signed server-to-server calls carry no cookie or Origin header.
  if (path.startsWith("/api/ticketing/"))
    return ticketingApi(
      req,
      config,
      query,
      date.toISOString().slice(0, 19).replace("T", " "),
    );
  const [, area, section] = path.split("/");
  const management = area === "admin",
    atGate = area === "gate";
  const account = [
    "/register",
    "/forgot-password",
    "/reset-password",
    "/verify",
    "/email",
    "/password",
    "/login",
  ].includes(path);
  const interactive =
    account ||
    management ||
    atGate ||
    ["profile", "volunteer", "art-grants", "tickets"].includes(area) ||
    path === "/notifications" ||
    path === "/select";
  if (
    !interactive &&
    ![
      "/",
      "/login-redirect",
      "/logout",
      "/privacy-policy",
      "/terms-of-service",
    ].includes(path)
  )
    return page("Not Found", 404);
  const allow =
    path === "/logout" ? "POST" : interactive ? "GET, HEAD, POST" : "GET, HEAD";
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
  try {
    const max = account ? 4096 : 512000;
    if (post && Number(req.headers.get("content-length")) > max)
      return page("Form too large", 413);
    const raw = post ? await req.text() : "";
    if (raw.length > max) return page("Form too large", 413);
    const form = new URLSearchParams(raw);
    if (path === "/login") token = form.get("token") ?? "";
    const hash =
      token && /^[0-9a-f]{64}$/.test(token)
        ? bytesToHex(sha256(utf8ToBytes(token)))
        : null;
    if (path === "/logout") {
      if (hash) await query("DELETE FROM sessions WHERE token_hash=?", hash);
      return redirect("/login", cookie + flags + "; Max-Age=0");
    }
    if (account && path !== "/email" && path !== "/password") {
      const result = await auth(req, config, query, now, form);
      if (result) return result;
    }
    const user = hash
      ? await attendee(query, hash, config.DEFAULT_EVENT_ID, now)
      : undefined;
    if (path === "/login") {
      if (
        !user ||
        (form.has("email") &&
          form.get("email")!.trim().toLowerCase() !== user.email.toLowerCase())
      )
        return page(login(config, true), 401);
      return redirect(
        "/",
        cookie +
          token +
          flags +
          (form.has("remember") ? "; Max-Age=604800" : ""),
      );
    }
    if (!user || !hash) return redirect("/login");
    user.ticketing = effective(config, user);
    if (
      (management && !allowed(user, section, post)) ||
      (atGate && !user.gate && !user.admin)
    )
      return page("Forbidden", 403);
    if ((management || atGate) && section === "select" && post) {
      const result = await query(
        "UPDATE sessions SET active_event_id=? WHERE token_hash=? AND EXISTS(SELECT 1 FROM events WHERE id=? AND deleted_at IS NULL) RETURNING user_id",
        form.get("event") || "",
        hash,
        form.get("event") || "",
      );
      return result.length ? redirect("/" + area) : page("Unknown event", 404);
    }
    if (path === "/select") {
      if (!post) return redirect("/");
      // Participants can switch between events that are visible to them.
      await query(
        "UPDATE sessions SET active_event_id=? WHERE token_hash=? AND EXISTS(SELECT 1 FROM events WHERE id=? AND active=1 AND deleted_at IS NULL)",
        form.get("event") || "",
        hash,
        form.get("event") || "",
      );
      return redirect("/");
    }
    const data = await eventPage(query, user, path === "/", now);
    if (!data && !management)
      return page(
        layout(
          config,
          "Dashboard",
          '<main class="legal"><h1>No event available</h1>' +
            (allowed(user) ? '<a href="/admin">Admin Site</a>' : "") +
            '<form action="/logout" method="post"><button>Sign out</button></form></main>',
        ),
        404,
      );
    const event: EventInfo = data?.event ?? {
      name: "No event selected",
      active: 0,
      lockdown: 0,
      tickets_locked: 1,
      voting_enabled: 0,
      location: null,
      title: null,
      content: null,
      start_date: "",
      end_date: "",
    };
    if (post && (event.lockdown || user.global_lock) && !management && !atGate)
      return page("Read-only mode", 423);
    if (account)
      return (
        (await auth(req, config, query, now, form, user)) ??
        page("Not Found", 404)
      );
    const events = await query<{ id: number; name: string }>(
      `SELECT id,name FROM events WHERE deleted_at IS NULL ${management || atGate ? "" : "AND active=1"} ORDER BY start_date DESC`,
    );
    if (form.has("_event") && Number(form.get("_event")) !== user.event_id)
      return page("Selected event changed. Reload before saving.", 409);
    form.delete("_event");
    const ctx: Context = {
      req,
      config,
      q: query,
      user,
      path,
      form,
      now,
      tz: event.timezone,
      redirect,
      render: (title, body, status = 200) =>
        page(
          panel(
            config,
            title,
            (status === 200 && new URL(req.url).searchParams.has("saved")
              ? '<p class="alert" role="status">Saved.</p>'
              : "") +
              body.replace(
                /<form\b[^>]*method=["']?post[^>]*>/gi,
                (tag) =>
                  tag +
                  '<input type="hidden" name="_event" value="' +
                  user.event_id +
                  '">',
              ),
            path,
            event,
            user,
            events,
          ),
          status,
        ),
    };
    if (management) {
      if (
        !data &&
        !["events", "users", "lockdown", "ticketing", undefined].includes(
          section,
        )
      )
        return ctx.render(
          "Select an event",
          "Choose an event in the sidebar.",
          409,
        );
      if (
        post &&
        (event.lockdown || user.global_lock) &&
        !["events", "bans", "lockdown"].includes(section)
      )
        return ctx.render(
          "Read-only mode",
          "<p>Turn off lockdown before making changes.</p>",
          423,
        );
      const response = await ([
        "teams",
        "shifts",
        "shift-types",
        "calendar",
      ].includes(section)
        ? volunteer(ctx)
        : section === "art-projects"
          ? art(ctx)
          : admin(ctx));
      if (post && response.status < 400)
        await query(
          "INSERT INTO audit_log(actor,event_id,action,record_id,created_at,changes) VALUES(?,?,?,?,?,?)",
          user.id,
          user.event_id,
          ctx.path + " " + (form.get("action") || "save").slice(0, 50),
          ctx.record ?? (Number(ctx.path.split("/")[3]) || 0),
          now,
          JSON.stringify(
            ctx.changes ??
              Object.fromEntries(
                [...form]
                  .filter(([key]) => !/password|token|secret/.test(key))
                  .slice(0, 40)
                  .map(([key, value]) => [key, value.slice(0, 500)]),
              ),
          ),
        );
      return response;
    }
    if (atGate) return await gate(ctx);
    if (area === "profile") return await profileAction(ctx);
    if (area === "tickets") return await ticketPages(ctx);
    if (area === "volunteer") return await volunteer(ctx);
    if (area === "art-grants") return await art(ctx);
    if (path === "/notifications") {
      if (post) {
        await query(
          "UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL",
          now,
          user.id,
        );
        return redirect(path);
      }
      const notices = await query<{
        title: string;
        body: string;
        created_at: string;
        read_at: string;
      }>(
        "SELECT title,body,created_at,read_at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100",
        user.id,
      );
      return ctx.render(
        "Notifications",
        (user.unread
          ? '<form method="post"><button>Mark all as read</button></form>'
          : "") +
          (notices
            .map(
              (n) =>
                `<section class="card"><h3>${e(n.title)} ${n.read_at ? "" : '<span class="badge">New</span>'}</h3><p class="lines">${e(n.body)}</p><small>${e(show(n.created_at, event.timezone ?? "UTC"))}</small></section>`,
            )
            .join("") || "<p>No notifications.</p>"),
      );
    }
    const reserved = data!.reserved;
    let body = "";
    body = '<section class="homepage prose prose-invert">';
    if (event.content) body += richText(event.content);
    else
      body += `<h2>${e(event.name)}</h2><p>${e(event.location)}</p><p>${e(event.start_date)} – ${e(event.end_date)}</p>`;
    body += "</section>";
    if (reserved.length)
      body +=
        '<p class="alert">You have reserved tickets for this event! <a href="/profile">View tickets</a></p>';
    if (allowed(user, "events"))
      body =
        `<p><a href="/admin/events/${user.event_id}/content">Edit Content</a></p>` +
        body;
    if (user.pending)
      body +=
        '<p class="alert">You have pending ticket transfers. <a href="/profile/transfers">View transfers</a></p>';
    return ctx.render(event.title ?? "Dashboard", body);
  } catch (error) {
    console.error(
      "Request failed",
      error instanceof Error ? error.name : "unknown",
    );
    return page("Service unavailable", 503);
  }
}
