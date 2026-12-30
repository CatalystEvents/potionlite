import type { Context } from "./context";
import { escape as e, richText } from "./views";
import scanner from "../views/gate.js.txt?raw";

export const gateAssets = new Map<string, string[]>([
  ["/gate.js", [scanner, "text/javascript"]],
]);
type Person = {
  id: number;
  name: string | null;
  email: string;
  birthday: string | null;
};
type Scan = { id: number; wristband_number: string; created_at: string };
type Event = {
  id: number;
  name: string;
  waiver: string | null;
  active: number;
};
const checkUrl = (id: number, event: number) =>
  `/gate/checkin?userId=${id}&eventId=${event}`;
const error = (c: Context, message: string, status = 422) =>
  c.render(
    "Gate",
    `<p role="alert" class="alert">${e(message)}</p><a href="/gate/search">Search for Attendee</a>`,
    status,
  );
const emailField = `<label>Email Address<input type="email" name="email" maxlength="254" required></label>`;
const newUserFields = `<label>Legal Name<input name="name" required maxlength="150"></label><label>Birthday<input type="date" name="birthday" required></label>`;
const submit = (action: string, label: string) =>
  `<button class="primary" name="action" value="${action}">${label}</button>`;
const postForm = (event: number, body: string) =>
  `<form method="post" class="grid gap-4"><input type="hidden" name="eventId" value="${event}">${body}</form>`;
const normalize = (name: string) =>
  name.trim().replace(/\s+/g, " ").toLowerCase();

// Longest common subsequence as a percentage of both names combined.
function similarity(a: string, b: string) {
  if (!a || Math.min(a.length, b.length) * 200 < 90 * (a.length + b.length))
    return 0;
  const row = Array(b.length + 1).fill(0);
  for (let i = 0; i < a.length; i++) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const prev = row[j];
      row[j] = a[i] === b[j - 1] ? diagonal + 1 : Math.max(prev, row[j - 1]);
      diagonal = prev;
    }
  }
  return (row[b.length] * 200) / (a.length + b.length);
}

// The gate day starts at 2 AM Eastern. Compute US daylight time without
// requiring the optional Intl timezone database in the WASM runtime.
function eastern(timestamp: string) {
  const date = new Date(timestamp.replace(" ", "T") + "Z");
  const year = date.getUTCFullYear();
  const sunday = (month: number, first: number, hour: number) => {
    const start = Date.UTC(year, month, first, hour);
    return start + ((7 - new Date(start).getUTCDay()) % 7) * 86400000;
  };
  const dst = +date >= sunday(2, 8, 7) && +date < sunday(10, 1, 6);
  const local = new Date(+date - (dst ? 4 : 5) * 3600000);
  return {
    time:
      local.toISOString().slice(0, 16).replace("T", " ") +
      (dst ? " EDT" : " EST"),
    day: new Date(+local - 7200000).toISOString().slice(0, 10),
  };
}

async function stats(c: Context) {
  const id = c.user.event_id;
  const [counts] = await c.q<{ total: number; remaining: number }>(
    `SELECT (SELECT count(*) FROM gate_scans WHERE event_id=?) total,
 count(DISTINCT a.user_id) remaining FROM gate_admissions a JOIN users u ON u.id=a.user_id
 WHERE a.event_id=? AND u.deleted_at IS NULL AND NOT EXISTS
 (SELECT 1 FROM gate_scans s WHERE s.event_id=a.event_id AND s.user_id=a.user_id)`,
    id,
    id,
  );
  const data = await c.q<{ hour: string; n: number }>(
    `SELECT substr(created_at,1,13) hour,count(*) n FROM gate_scans
 WHERE event_id=? AND created_at BETWEEN datetime(?,'-26 hours') AND ? GROUP BY hour`,
    id,
    c.now,
    c.now,
  );
  const day = eastern(c.now).day;
  const today = data.reduce(
    (sum, d) => sum + (eastern(d.hour + ":00:00").day === day ? d.n : 0),
    0,
  );
  const peak = Math.max(1, ...data.map((d) => d.n));
  const hours = Array.from({ length: 24 }, (_, i) => {
    const hour = new Date(
      Date.parse(c.now.replace(" ", "T") + "Z") - (23 - i) * 3600000,
    )
      .toISOString()
      .slice(0, 13)
      .replace("T", " ");
    const n = data.find((d) => d.hour === hour)?.n ?? 0;
    return `<div class="flex items-center gap-3"><span>${eastern(hour + ":00:00").time.slice(11)}</span><meter class="grow" min="0" max="${peak}" value="${n}"></meter>${n}</div>`;
  });
  return c.render(
    "Stats",
    `<div class="grid gap-4 sm:grid-cols-3">${[
      ["Total Scans", counts.total],
      ["Today's Scans", today],
      ["Remaining Users with Tickets", counts.remaining],
    ]
      .map(
        ([label, n]) =>
          `<div class="card"><h3>${label}</h3><strong class="text-3xl">${n}</strong></div>`,
      )
      .join(
        "",
      )}</div><p>The gate day starts at 2 AM Eastern.</p><section class="card"><h3>Gate Scans · Last 24 hours</h3>${hours.join("")}</section>`,
  );
}

async function search(c: Context, params: URLSearchParams, history: boolean) {
  const id = c.user.event_id;
  const term = params.get("q")?.trim().slice(0, 254) ?? "";
  const band = params.get("wristband_number")?.trim();
  if (!history && band) {
    const [match] = await c.q<{ user_id: number }>(
      "SELECT user_id FROM gate_scans WHERE event_id=? AND wristband_number=?",
      id,
      band,
    );
    return match
      ? c.redirect(checkUrl(match.user_id, id))
      : error(c, "Wristband number not found.", 404);
  }
  const page = Math.max(
    1,
    Math.min(100000, parseInt(params.get("page") ?? "") || 1),
  );
  const sort = params.get("sort") === "asc" ? "asc" : "desc";
  const link = (p: number, order = sort) =>
    `?q=${encodeURIComponent(term)}&amp;sort=${order}&amp;page=${p}`;
  const people = history
    ? await c.q<Person & Scan>(
        `SELECT u.id,u.name,u.email,s.created_at,s.wristband_number FROM gate_scans s JOIN users u ON u.id=s.user_id WHERE s.event_id=? AND u.deleted_at IS NULL AND (instr(lower(u.name),lower(?)) OR instr(s.wristband_number,?) OR ?='') ORDER BY s.created_at ${sort},s.id ${sort} LIMIT 51 OFFSET ?`,
        id,
        term,
        term,
        term,
        50 * (page - 1),
      )
    : term
      ? await c.q<Person & Partial<Scan>>(
          `SELECT id,name,email FROM users WHERE deleted_at IS NULL AND (instr(lower(name),lower(?)) OR instr(lower(email),lower(?))) ORDER BY name,id LIMIT 51 OFFSET ?`,
          term,
          term,
          50 * (page - 1),
        )
      : await c.q<Person & Partial<Scan>>(
          `SELECT u.id,u.name,u.email,s.created_at FROM gate_searches s JOIN users u ON u.id=s.user_id WHERE s.operator_id=? AND s.event_id=? AND u.deleted_at IS NULL ORDER BY s.id DESC LIMIT 10`,
          c.user.id,
          id,
        );
  return c.render(
    history ? "History" : "Search",
    `<form class="grid gap-3"><label>${history ? "Name or wristband number" : "Name or email address"}<input autofocus name="q" value="${e(term)}"></label><button class="primary">Search</button></form>
 ${history ? "" : `<form class="card grid gap-3"><label>Wristband Number<input name="wristband_number" inputmode="numeric" required></label><button>Search by Wristband</button></form><a href="/gate">Scan QR Code</a>`}
 <h2>${history ? "Scan History" : term ? "Select Attendee" : "Recent Searches"}</h2>
 <div class="table-wrap"><table><thead><tr><th>Name</th>${history ? `<th>Wristband Number</th><th><a href="${link(1, sort === "asc" ? "desc" : "asc")}">Scanned ${sort === "asc" ? "↑" : "↓"}</a></th>` : "<th>Email</th><th>Last viewed</th>"}</tr></thead><tbody>
 ${
   people
     .slice(0, 50)
     .map(
       (u) =>
         `<tr><td><a href="${e(checkUrl(u.id, id))}">${e(u.name || u.email)}</a></td><td>${e(history ? u.wristband_number : u.email)}</td><td>${u.created_at ? eastern(u.created_at).time : ""}</td></tr>`,
     )
     .join("") || '<tr><td colspan="3">No results</td></tr>'
 }</tbody></table></div>
 ${page > 1 ? `<a href="${link(page - 1)}">Previous</a>` : ""} ${people.length > 50 ? `<a href="${link(page + 1)}">Next</a>` : ""}`,
  );
}

async function findPerson(c: Context, create: boolean) {
  const email = c.form.get("email")?.trim() ?? "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
    return error(c, "Enter a valid email address.");
  if (create) {
    const name = c.form.get("name")?.trim() ?? "";
    const birthday = c.form.get("birthday") ?? "";
    if (
      !name ||
      name.length > 150 ||
      !/^\d{4}-\d\d-\d\d$/.test(birthday) ||
      !Number.isFinite(Date.parse(birthday)) ||
      new Date(birthday).toISOString().slice(0, 10) !== birthday ||
      birthday >= c.now.slice(0, 10)
    )
      return error(c, "Enter a legal name and valid birthday.");
    await c.q(
      "INSERT INTO users(email,name,birthday,created_at) VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING",
      email,
      name,
      birthday,
      c.now,
    );
  }
  const [person] = await c.q<Person>(
    "SELECT id,email,name,birthday FROM users WHERE email=? AND deleted_at IS NULL",
    email,
  );
  return (
    person ?? error(c, "No attendee with that email address was found.", 404)
  );
}

async function waiver(c: Context, event: Event, u: Person, paper: boolean) {
  if (!event.waiver) return error(c, "This event does not require a waiver.");
  const signature = paper ? "" : (c.form.get("signature")?.trim() ?? "");
  if (
    !paper &&
    (!signature || normalize(signature) !== normalize(u.name ?? ""))
  )
    return error(c, "Signature must match the participant’s legal name.");
  const rows = await c.q(
    `INSERT INTO signed_waivers(event_id,user_id,title,signed_at,signature,content)
 SELECT id,?,?,?,nullif(?,''),waiver FROM events WHERE id=? AND waiver=? AND NOT EXISTS
 (SELECT 1 FROM signed_waivers WHERE event_id=? AND user_id=? AND content=?)
 RETURNING id`,
    u.id,
    paper ? "Paper waiver" : "Event waiver",
    c.now,
    signature,
    event.id,
    event.waiver,
    event.id,
    u.id,
    event.waiver,
  );
  return rows.length
    ? c.redirect(checkUrl(u.id, event.id))
    : error(c, "Waiver already signed or changed.", 409);
}

async function admin(c: Context, event: Event) {
  const id = event.id;
  const action = c.form.get("action");
  if (c.req.method === "POST") {
    // As in the original, gate staff may create a free ticket with the gate admin password.
    const password = c.config.GATE_ADMIN_PASSWORD;
    if (
      action === "ticket" &&
      !c.user.admin &&
      !(password && c.form.get("password") === password)
    )
      return error(c, "Admin access required.", 403);
    if (action !== "ticket" && action !== "create" && action !== "paper")
      return error(c, "Unknown action.");
    const person = await findPerson(c, action === "create");
    if (person instanceof Response) return person;
    if (action === "paper") return waiver(c, event, person, true);
    if (action === "ticket") {
      const issued = await c.q(
        `INSERT INTO purchased_tickets(ticket_type_id,user_id)
 SELECT id,? FROM ticket_types WHERE id=? AND event_id=? AND deleted_at IS NULL
 AND price=0 AND transferable=0 AND addon=0 RETURNING id`,
        person.id,
        c.form.get("ticket_type") ?? "",
        id,
      );
      if (!issued.length)
        return error(c, "Choose a free, non-transferable admission ticket.");
    }
    return c.redirect(checkUrl(person.id, id));
  }
  const mayCreate = c.user.admin || !!c.config.GATE_ADMIN_PASSWORD;
  const types = mayCreate
    ? await c.q<{ id: number; name: string }>(
        "SELECT id,name FROM ticket_types WHERE event_id=? AND deleted_at IS NULL AND price=0 AND transferable=0 AND addon=0 ORDER BY name",
        id,
      )
    : [];
  return c.render(
    "Gate Admin",
    `<section class="card"><h2>Create New User</h2>${postForm(id, emailField + newUserFields + submit("create", "Create New User"))}</section>
 ${event.waiver ? `<section class="card"><h2>Sign Paper Waiver</h2><p>Confirm you have collected the signed paper waiver.</p>${postForm(id, emailField + submit("paper", "Record signed paper waiver"))}</section>` : ""}
 ${mayCreate ? `<section class="card"><h2>Create Ticket</h2>${types.length ? postForm(id, (c.user.admin ? "" : '<label>Admin Password<input type="password" name="password" required></label>') + emailField + `<label>Ticket Type<select class="block bg-zinc-800 p-2" required name="ticket_type">${types.map((t) => `<option value="${t.id}">${e(t.name)}</option>`).join("")}</select></label>` + submit("ticket", "Create Ticket")) : "No free, non-transferable admission tickets available."}</section>` : ""}`,
  );
}

async function transfer(c: Context, event: Event, u: Person, ticket: number) {
  if (c.form.get("ticket_id") !== String(ticket))
    return error(c, "Ticket ownership changed. Reload and try again.", 409);
  const recipient = await findPerson(
    c,
    c.form.get("action") === "new-transfer",
  );
  if (recipient instanceof Response) return recipient;
  if (recipient.id === u.id) return error(c, "Select a different recipient.");
  const rows = await c.q(
    `INSERT INTO gate_transfers(ticket_id,sender_user_id,recipient_user_id,operator_id,created_at)
 SELECT id,user_id,?,?,? FROM gate_admissions WHERE id=? AND user_id=? AND event_id=? AND transferable=1
 AND (NOT EXISTS(SELECT 1 FROM gate_scans WHERE event_id=? AND user_id=?)
 OR EXISTS(SELECT 1 FROM gate_admissions WHERE event_id=? AND user_id=? AND id<>?))
 RETURNING id`,
    recipient.id,
    c.user.id,
    c.now,
    ticket,
    u.id,
    event.id,
    event.id,
    u.id,
    event.id,
    u.id,
    ticket,
  );
  return rows.length
    ? c.redirect(checkUrl(recipient.id, event.id))
    : error(c, "Ticket is no longer transferable.", 409);
}

const activeBan = "lifted_at IS NULL AND (expired_at IS NULL OR expired_at>?)";
async function scan(c: Context, event: Event, u: Person, latest?: Scan) {
  const band = c.form.get("wristband_number")?.trim() ?? "";
  if (!/^\d{1,16}$/.test(band))
    return error(c, "Enter a numeric wristband number.");
  if (latest && c.form.get("scan_id") !== String(latest.id))
    return error(c, "Wristband changed. Reload and try again.", 409);
  // Compare the last scan while writing, so two stations cannot both admit the same person.
  const result = await c.q(
    `INSERT INTO gate_scans(event_id,user_id,wristband_number,created_at,operator_id)
 SELECT ev.id,u.id,?,?,? FROM events ev JOIN users u ON u.id=? WHERE ev.id=? AND u.deleted_at IS NULL
 AND EXISTS(SELECT 1 FROM gate_admissions a WHERE a.user_id=u.id AND a.event_id=ev.id)
 AND NOT EXISTS(SELECT 1 FROM bans b WHERE b.user_id=u.id AND ${activeBan})
 AND (coalesce(ev.waiver,'')='' OR EXISTS(SELECT 1 FROM signed_waivers w WHERE w.event_id=ev.id AND w.user_id=u.id AND w.content=ev.waiver))
 AND coalesce((SELECT max(id) FROM gate_scans WHERE event_id=ev.id AND user_id=u.id),0)=?
 ON CONFLICT(event_id,wristband_number) DO NOTHING RETURNING id`,
    band,
    c.now,
    c.user.id,
    u.id,
    event.id,
    c.now,
    latest?.id ?? 0,
  );
  return result.length
    ? c.redirect(checkUrl(u.id, event.id))
    : error(
        c,
        "Wristband already issued or check-in eligibility changed.",
        409,
      );
}

async function checkin(c: Context, event: Event, params: URLSearchParams) {
  const id = event.id;
  if (params.get("eventId") !== String(id))
    return error(c, "Ticket is not valid for this event.", 409);
  const [u] = await c.q<Person>(
    "SELECT id,name,email,birthday FROM users WHERE id=? AND deleted_at IS NULL",
    params.get("userId") ?? "",
  );
  if (!u) return error(c, "Attendee not found.", 404);
  const tickets = await c.q<{ id: number; name: string; transferable: number }>(
    "SELECT id,name,transferable FROM gate_admissions WHERE event_id=? AND user_id=? ORDER BY id",
    id,
    u.id,
  );
  const [latest] = await c.q<Scan>(
    "SELECT id,wristband_number,created_at FROM gate_scans WHERE event_id=? AND user_id=? ORDER BY id DESC LIMIT 1",
    id,
    u.id,
  );
  const bans = await c.q<Person>(
    `SELECT DISTINCT u.id,u.name FROM users u JOIN bans b ON b.user_id=u.id WHERE ${activeBan}`,
    c.now,
  );
  const banned = bans.some((b) => b.id === u.id);
  const needsWaiver =
    event.waiver &&
    !(
      await c.q(
        "SELECT 1 FROM signed_waivers WHERE event_id=? AND user_id=? AND content=? LIMIT 1",
        id,
        u.id,
        event.waiver,
      )
    ).length;
  const transferable = tickets.filter((t) => t.transferable);
  const next = (!latest || tickets.length > 1) && transferable[0];
  const eligible = !banned && tickets.length > 0 && !needsWaiver;
  if (c.req.method === "POST") {
    const action = c.form.get("action");
    if (action === "sign" && needsWaiver) return waiver(c, event, u, false);
    if ((action === "transfer" || action === "new-transfer") && next)
      return transfer(c, event, u, next.id);
    if (eligible && action === (latest ? "update" : "checkin"))
      return scan(c, event, u, latest);
    return error(
      c,
      "Action unavailable. Review the current check-in status.",
      409,
    );
  }
  if (c.req.method === "GET") {
    await c.q(
      "INSERT OR REPLACE INTO gate_searches(event_id,operator_id,user_id,created_at) VALUES(?,?,?,?)",
      id,
      c.user.id,
      u.id,
      c.now,
    );
  }
  const score = Math.max(
    0,
    ...bans.map((b) =>
      similarity(normalize(u.name ?? ""), normalize(b.name ?? "")),
    ),
  );
  const ticketField = next
    ? `<input type="hidden" name="ticket_id" value="${next.id}">`
    : "";
  return c.render(
    "Check In",
    `<section class="card grid gap-4 sm:grid-cols-3"><div><h3>Legal Name</h3>${e(u.name || "Unknown")}</div><div><h3>Birthday</h3>${e(u.birthday || "Unknown")}</div><div><h3>Email Address</h3>${e(u.email)}</div></section>
 ${banned ? '<p role="alert" class="alert text-red-300">Participant is banned. Contact an event lead.</p>' : score >= 90 ? `<p class="alert text-amber-300">Participant name is similar to a banned user (${score.toFixed(2)}% match). Verify identity with an event lead.</p>` : ""}
 ${latest ? `<p class="alert">Participant has already checked in. Wristband #${e(latest.wristband_number)} issued at ${eastern(latest.created_at).time}.</p>` : ""}
 <p class="alert">${tickets.length ? `Participant has ${tickets.length === 1 ? "a valid ticket" : tickets.length + " valid tickets"}. ${transferable.length} transferable. ${tickets.map((t) => e(t.name)).join(", ")}` : "Participant does not have a valid ticket."}</p>
 <p class="alert">${!event.waiver ? "This event does not require a waiver." : needsWaiver ? "Participant has not signed the waiver." : "Participant has signed the waiver."}</p>
 ${needsWaiver ? `<details class="card"><summary>Have User Sign Waiver</summary><div class="prose">${richText(event.waiver)}</div>${postForm(id, `<label>I agree to the terms of the waiver and understand that I am signing this waiver electronically.<input name="signature" placeholder="Full legal name" required></label>` + submit("sign", "Sign Waiver"))}</details>` : ""}
 ${eligible ? `<div class="card">${postForm(id, `<input type="hidden" name="scan_id" value="${latest?.id ?? 0}"><label>Wristband Number<input name="wristband_number" inputmode="numeric" pattern="[0-9]{1,16}" required></label>` + (latest ? submit("update", "Update Wristband Number") : submit("checkin", "Check In")))}</div>` : ""}
 ${
   next
     ? `<details class="card"><summary>Transfer Tickets</summary><p>Transfer one ${e(next.name)} ticket. ${tickets.length === 1 ? "This leaves the participant without a ticket." : ""}</p>
 ${postForm(id, ticketField + emailField + submit("transfer", "Transfer to existing attendee"))}
 <details><summary>Create New User</summary>${postForm(id, ticketField + emailField + newUserFields + submit("new-transfer", "Create or find attendee and transfer"))}</details></details>`
     : ""
 }
 <a href="/gate">Scan next ticket</a>`,
  );
}

import { hmac } from "@noble/hashes/hmac.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

// Original Potion issued a signed attendee/event QR before per-ticket codes.
function legacyAttendee(code: string, key: string, event: number) {
  try {
    const { u, e, s } = JSON.parse(atob(code));
    if (!Number.isSafeInteger(u) || u < 1 || e !== event) return;
    const signature = bytesToHex(
      hmac(sha1, utf8ToBytes(key), utf8ToBytes(JSON.stringify({ u, e }))),
    ).slice(0, 8);
    if (s === signature) return u as number;
  } catch {
    return;
  }
}

export async function gate(c: Context): Promise<Response> {
  const [event] = await c.q<Event>(
    "SELECT id,name,waiver,active FROM events WHERE id=? AND deleted_at IS NULL",
    c.user.event_id,
  );
  if (!event) return error(c, "No current event.", 404);
  const params = new URL(c.req.url).searchParams;
  const post = c.req.method === "POST";
  if (post && c.form.get("eventId") !== String(event.id))
    return error(c, "Current event changed. Reload and try again.", 409);
  if (c.path === "/gate/checkin") return checkin(c, event, params);
  if (c.path === "/gate/gate-admin") return admin(c, event);
  if (c.path === "/gate" || c.path === "/gate/") {
    if (post) {
      const code = c.form.get("code")?.trim() ?? "";
      const [match] = await c.q<{ user_id: number }>(
        "SELECT user_id FROM gate_admissions WHERE event_id=? AND code=? AND code<>''",
        event.id,
        code,
      );
      const id =
        match?.user_id ??
        (c.config.APP_KEY
          ? legacyAttendee(code, c.config.APP_KEY, event.id)
          : undefined);
      return id
        ? c.redirect(checkUrl(id, event.id))
        : error(c, "Invalid ticket code for this event.", 404);
    }
    return c.render(
      "Scan",
      `<div class="card mx-auto max-w-xl text-center"><h2>Scan QR Code</h2>
 <video id="reader" class="mx-auto w-full rounded-lg" playsinline muted hidden></video>
 <button type="button" class="primary my-4" id="camera">Start camera</button>
 <p role="status" id="camera-status"></p>
 ${postForm(event.id, `<label>Ticket code<input id="ticket-code" name="code" autocomplete="off" required autofocus></label><button class="primary">Look up ticket</button>`)}
 <p class="mt-5"><a href="/gate/search">Search for Attendee</a></p></div><script defer src="/gate.js"></script>`,
    );
  }
  if (post) return error(c, "Method not allowed.", 405);
  if (c.path === "/gate/history" || c.path === "/gate/search")
    return search(c, params, c.path === "/gate/history");
  if (c.path === "/gate/stats") return stats(c);
  return error(c, "Page not found.", 404);
}
