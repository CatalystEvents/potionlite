import { allowed, roles } from "./access";
import {
  actions,
  button,
  details,
  field,
  fields,
  form,
  link,
  listing,
  money,
  person,
  section,
  table,
  tabs,
  when,
  yes,
  zoneLabel,
  type Filter,
  type Listing,
  type Row,
} from "./admin-ui";
import { passwordHash } from "./auth";
import type { Context } from "./context";
import { refundHandOff, stripeHandOff } from "./tickets/ticketbrew";
import { ticketingSettings } from "./tickets/settings";
import { stripeApi, stripeKeys } from "./tickets/stripe";
import { parseCsv } from "./csv";
import { show, toLocal, toUtc, validDate, validZone } from "./time";
import { escape as e, richText, ticketing } from "./views";

type Value = string | number | null;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const roleNames: Record<string, string> = {
  "event-manager": "Event Manager",
  "box-office": "Box Office",
  "art-grant-reviewer": "Art Grant Reviewer",
  accountant: "Accountant",
  "volunteer-coordinator": "Volunteer Coordinator",
  "team-lead": "Team Lead",
};
const pages = [
  ["app-dashboard", "Home Page"],
  ["ticket-purchase", "Ticket Purchase Page"],
  ["checkout", "Checkout"],
  ["checkout-complete", "Checkout Complete"],
  ["art-grant-voting", "Art Grant Voting"],
] as const;

const userName = (alias: string) =>
  `coalesce(nullif(${alias}.preferred_name,''),nullif(${alias}.name,''),${alias}.email)`;
const spent = `(r.expiration_date IS NOT NULL AND r.expiration_date<=datetime('now'))`;
const cartStatus = `CASE WHEN c.status='paid' THEN 'Completed'
 WHEN c.status='expired' OR c.status='open' AND c.expiration_date<=datetime('now') THEN 'Expired' ELSE 'Active' END`;

const lists: Record<string, Listing> = {
  events: {
    path: "/admin/events",
    id: "v.id",
    select: "v.*",
    from: "events v",
    deleted: "v.deleted_at",
    search: ["v.name", "v.location"],
    order: "v.start_date DESC,v.id DESC",
    columns: [
      ["Active", (r) => yes(r.active), "v.active"],
      ["Name", (r) => link("/admin/events/" + r.id, r.name), "v.name"],
      ["Location", (r) => e(r.location), "v.location"],
      ["Start date", (r) => e(r.start_date), "v.start_date"],
      ["End date", (r) => e(r.end_date), "v.end_date"],
      [
        "",
        (r) =>
          r.deleted_at
            ? ""
            : `<button form="select-${r.id}" name="event" value="${r.id}">Select</button>`,
      ],
    ],
    bulk: [
      ["activate", "Mark as active"],
      ["deactivate", "Mark as inactive"],
      ["delete", "Delete", "Delete the selected events?"],
      ["restore", "Restore"],
    ],
  },
  "ticket-types": {
    path: "/admin/ticket-types",
    id: "t.id",
    select:
      "t.*,(SELECT count(*) FROM purchased_tickets WHERE ticket_type_id=t.id AND deleted_at IS NULL) sold",
    from: "ticket_types t",
    event: "t.event_id",
    deleted: "t.deleted_at",
    search: ["t.name"],
    order: "t.addon,t.id",
    columns: [
      ["Name", (r) => link("/admin/ticket-types/" + r.id, r.name), "t.name"],
      [
        "Sale starts",
        (r, c) => when(c, r.sale_start_date),
        "t.sale_start_date",
      ],
      ["Sale ends", (r, c) => when(c, r.sale_end_date), "t.sale_end_date"],
      ["Price", (r) => money(r.price), "t.price"],
      ["Quantity", (r) => String(r.quantity || "∞"), "t.quantity"],
      ["Sold", (r) => String(r.sold), "sold"],
      [
        "Remaining",
        (r) => (r.quantity ? String(Math.max(0, r.quantity - r.sold)) : "∞"),
      ],
      ["Public", (r) => yes(r.active)],
      ["Transferable", (r) => yes(r.transferable)],
      ["Add-on", (r) => yes(r.addon)],
    ],
    bulk: [
      ["activate", "Mark as public"],
      ["deactivate", "Mark as private"],
      ["delete", "Delete", "Delete the selected ticket types?"],
      ["restore", "Restore"],
    ],
  },
  users: {
    path: "/admin/users",
    id: "u.id",
    select: `u.*,${userName("u")} display,EXISTS(SELECT 1 FROM bans b WHERE b.user_id=u.id AND b.lifted_at IS NULL AND (b.expired_at IS NULL OR b.expired_at>datetime('now'))) banned`,
    from: "users u",
    deleted: "u.deleted_at",
    search: ["u.name", "u.preferred_name", "u.email"],
    order: "u.id",
    columns: [
      [
        "Display name",
        (r) => link("/admin/users/" + r.id, r.display),
        "display",
      ],
      ["Legal name", (r) => e(r.name), "u.name"],
      ["Email", (r) => e(r.email), "u.email"],
      ["Birthday", (r) => e(r.birthday), "u.birthday"],
      ["Verified", (r) => yes(r.email_verified_at)],
      [
        "Roles",
        (r) =>
          [
            r.admin && "Admin",
            r.gate && "Gate Staff",
            ...(r.role
              ? r.role.split(",").map((x: string) => roleNames[x])
              : []),
            r.banned && "Banned",
          ]
            .filter(Boolean)
            .map((x) => `<span class="badge">${e(x)}</span>`)
            .join(" "),
      ],
    ],
    bulk: [
      ["email", "Send message"],
      ["delete", "Delete", "Delete the selected users?"],
      ["restore", "Restore"],
      [
        "purge",
        "Delete permanently",
        "Permanently delete these users? This cannot be undone.",
      ],
    ],
    bulkFields:
      '<details><summary>Message</summary><label>Subject<input name="subject" maxlength="200"></label><label>Content<textarea name="content" rows="4"></textarea></label></details>',
  },
  "purchased-tickets": {
    path: "/admin/purchased-tickets",
    id: "p.id",
    select: `p.*,t.name ticket,${userName("u")} display,o.id order_id,o.created_at purchased,v.name event`,
    from: `purchased_tickets p JOIN ticket_types t ON t.id=p.ticket_type_id JOIN events v ON v.id=t.event_id JOIN users u ON u.id=p.user_id
 LEFT JOIN order_tickets ot ON ot.ticket_id=p.id LEFT JOIN orders o ON o.id=ot.order_id`,
    event: "t.event_id",
    user: "p.user_id=?",
    deleted: "p.deleted_at",
    search: ["u.email", "u.name", "u.preferred_name", "t.name"],
    order: "p.id DESC",
    bulk: [
      ["delete", "Void", "Void the selected tickets? No money is returned."],
      ["restore", "Restore"],
      ["purge", "Delete permanently", "Permanently delete these tickets?"],
    ],
    columns: [
      [
        "ID",
        (r) => link("/admin/purchased-tickets/" + r.id, "#" + r.id),
        "p.id",
      ],
      ["Ticket type", (r) => e(r.ticket), "t.name"],
      ["Event", (r) => e(r.event)],
      ["User", (r) => person(r.user_id, r.display, "tickets"), "display"],
      [
        "Order",
        (r) =>
          r.order_id
            ? link("/admin/orders/" + r.order_id, "#" + r.order_id)
            : "",
        "o.id",
      ],
      [
        "Reserved ticket",
        (r) =>
          r.reserved_ticket_id
            ? link(
                "/admin/reserved-tickets/" + r.reserved_ticket_id,
                "#" + r.reserved_ticket_id,
              )
            : "",
        "p.reserved_ticket_id",
      ],
    ],
  },
  "reserved-tickets": {
    path: "/admin/reserved-tickets",
    id: "r.id",
    select: `r.*,t.name ticket,t.event_id,t.sale_end_date,coalesce(u.email,r.email) address,${userName("u")} display,p.id purchased,${spent} expired`,
    from: `reserved_tickets r JOIN ticket_types t ON t.id=r.ticket_type_id LEFT JOIN users u ON u.id=r.user_id
 LEFT JOIN purchased_tickets p ON p.reserved_ticket_id=r.id`,
    event: "t.event_id",
    user: "r.user_id=?",
    search: ["r.email", "u.email", "u.name", "r.note"],
    order: "r.id DESC",
    columns: [
      [
        "ID",
        (r) => link("/admin/reserved-tickets/" + r.id, "#" + r.id),
        "r.id",
      ],
      ["Ticket type", (r) => e(r.ticket), "t.name"],
      ["Email", (r) => e(r.address), "address"],
      ["User", (r) => person(r.user_id, r.display, "reserved")],
      [
        "Expires",
        (r, c) => when(c, r.expiration_date ?? r.sale_end_date),
        "coalesce(r.expiration_date,t.sale_end_date)",
      ],
      ["Note", (r) => e(r.note)],
      [
        "Purchased",
        (r) =>
          r.purchased
            ? link("/admin/purchased-tickets/" + r.purchased, "#" + r.purchased)
            : r.expired
              ? "Expired"
              : yes(0),
      ],
    ],
    selectable: (r) => !r.purchased,
    bulk: [
      ["expire", "Change expiration"],
      ["delete", "Delete", "Delete the selected reservations?"],
    ],
    bulkFields:
      '<label>New expiration<input type="datetime-local" name="expiration_date"></label>',
  },
  "ticket-transfers": {
    path: "/admin/ticket-transfers",
    id: "x.id",
    select: `x.*,${userName("s")} sender,${userName("u")} recipient,
 (SELECT group_concat(k.name||' (#'||k.id||')',', ') FROM ticket_transfer_items i JOIN profile_tickets k ON k.kind=i.ticket_type AND k.id=i.ticket_id WHERE i.ticket_transfer_id=x.id) items`,
    from: "ticket_transfers x LEFT JOIN users s ON s.id=x.sender_user_id LEFT JOIN users u ON u.id=x.recipient_user_id",
    event:
      "(SELECT min(k.event_id) FROM ticket_transfer_items i JOIN profile_tickets k ON k.kind=i.ticket_type AND k.id=i.ticket_id WHERE i.ticket_transfer_id=x.id)",
    user: "(x.sender_user_id=? OR x.recipient_user_id=?)",
    search: ["x.recipient_email", "s.email", "s.name", "u.name"],
    order: "x.id DESC",
    columns: [
      [
        "ID",
        (r) => link("/admin/ticket-transfers/" + r.id, "#" + r.id),
        "x.id",
      ],
      ["Sender", (r) => person(r.sender_user_id, r.sender, "transfers")],
      ["Recipient email", (r) => e(r.recipient_email), "x.recipient_email"],
      [
        "Recipient",
        (r) => person(r.recipient_user_id, r.recipient, "transfers"),
      ],
      ["Tickets", (r) => e(r.items)],
      ["Created", (r, c) => when(c, r.created_at), "x.created_at"],
      ["Completed", (r) => yes(r.completed), "x.completed"],
    ],
  },
  orders: {
    path: "/admin/orders",
    id: "o.id",
    select: `o.*,v.name event,u.email,${userName("u")} display,(SELECT count(*) FROM order_tickets WHERE order_id=o.id) quantity`,
    from: "orders o JOIN events v ON v.id=o.event_id JOIN users u ON u.id=o.user_id",
    event: "o.event_id",
    user: "o.user_id=?",
    search: ["cast(o.id as text)", "u.email", "u.name", "u.preferred_name"],
    order: "o.id DESC",
    bulk: [["delete", "Delete", "Delete the selected orders?"]],
    columns: [
      ["ID", (r) => link("/admin/orders/" + r.id, "#" + r.id), "o.id"],
      ["User", (r) => person(r.user_id, r.display, "orders"), "display"],
      ["Email", (r) => e(r.email), "u.email"],
      ["Event", (r) => e(r.event), "v.name"],
      ["Tickets", (r) => String(r.quantity), "quantity"],
      ["Created", (r, c) => when(c, r.created_at), "o.created_at"],
      ["Total", (r) => money(r.total), "o.total"],
      [
        "Status",
        (r) =>
          r.refunded
            ? '<span class="no">Refunded</span>'
            : '<span class="yes">Paid</span>',
        "o.refunded",
      ],
    ],
  },
  carts: {
    path: "/admin/carts",
    bulk: [["delete", "Delete", "Delete the selected carts?"]],
    selectable: (r) => r.state === "Expired" && !r.order_id,
    id: "c.id",
    select: `c.*,v.name event,${userName("u")} display,${cartStatus} state,
 (SELECT sum(quantity) FROM cart_items WHERE cart_id=c.id) quantity,o.id order_id`,
    from: "carts c LEFT JOIN users u ON u.id=c.user_id LEFT JOIN events v ON v.id=c.event_id LEFT JOIN orders o ON o.cart_id=c.id",
    event: "c.event_id",
    user: "c.user_id=?",
    search: ["u.email", "u.name", "u.preferred_name"],
    order: "c.id DESC",
    columns: [
      ["ID", (r) => link("/admin/carts/" + r.id, "#" + r.id), "c.id"],
      ["User", (r) => person(r.user_id, r.display, "carts")],
      ["Event", (r) => e(r.event)],
      ["Created", (r, c) => when(c, r.created_at), "c.created_at"],
      [
        "Status",
        (r, c) =>
          r.state === "Active"
            ? "Active until " + when(c, r.expiration_date)
            : r.state,
        "state",
      ],
      ["Tickets", (r) => String(r.quantity ?? 0), "quantity"],
      ["Total", (r) => (r.total === null ? "" : money(r.total)), "c.total"],
    ],
  },
  bans: {
    path: "/admin/bans",
    id: "b.id",
    select: `b.*,u.email,${userName("u")} display`,
    from: "bans b JOIN users u ON u.id=b.user_id",
    user: "b.user_id=?",
    search: ["u.email", "u.name", "b.reason"],
    order: "b.lifted_at IS NOT NULL,b.id DESC",
    columns: [
      ["User", (r) => person(r.user_id, r.display)],
      ["Email", (r) => e(r.email)],
      ["Comment", (r) => e(r.reason)],
      ["Banned", (r, c) => when(c, r.created_at), "b.created_at"],
      [
        "Expires",
        (r, c) => (r.expired_at ? when(c, r.expired_at) : "Never"),
        "b.expired_at",
      ],
      ["Lifted", (r, c) => when(c, r.lifted_at), "b.lifted_at"],
    ],
    selectable: (r) => !r.lifted_at,
    bulk: [["lift", "Lift ban"]],
  },
  audits: {
    path: "/admin/audits",
    id: "a.id",
    select: `a.*,${userName("u")} display`,
    from: "audit_log a JOIN users u ON u.id=a.actor",
    user: "a.actor=?",
    search: ["a.action", "u.email", "u.name"],
    order: "a.id DESC",
    columns: [
      ["ID", (r) => String(r.id), "a.id"],
      ["Staff member", (r) => person(r.actor, r.display, "audits")],
      ["Action", (r) => auditAction(r)],
      ["Changes", (r) => auditChanges(r.changes)],
      ["Created", (r, c) => when(c, r.created_at), "a.created_at"],
      [
        "",
        (r) =>
          restorable(r)
            ? `<button form="undo" name="action" value="${r.id}" data-confirm="Restore the previous values?">Restore old values</button>`
            : "",
      ],
    ],
  },
};
const shifts: Listing = {
  path: "/admin/shifts",
  id: "s.id",
  select: "s.*,v.name event",
  from: "volunteer_shifts s JOIN shift_signups g ON g.shift_id=s.id JOIN events v ON v.id=s.event_id",
  user: "g.user_id=?",
  search: [],
  order: "s.starts_at",
  columns: [
    ["Event", (r) => e(r.event)],
    ["Team", (r) => e(r.team), "s.team"],
    ["Position", (r) => link("/admin/shifts/" + r.id, r.role), "s.role"],
    ["Starts", (r, c) => when(c, r.starts_at), "s.starts_at"],
    ["Ends", (r, c) => when(c, r.ends_at), "s.ends_at"],
    ["Credit", (r) => r.multiplier + "×"],
  ],
};
const scans: Listing = {
  path: "/gate/history",
  id: "g.id",
  select: `g.*,v.name event,${userName("o")} operator`,
  from: "gate_scans g JOIN events v ON v.id=g.event_id JOIN users o ON o.id=g.operator_id",
  user: "g.user_id=?",
  search: [],
  order: "g.id DESC",
  columns: [
    ["Event", (r) => e(r.event)],
    ["Wristband", (r) => e(r.wristband_number)],
    ["Scanned", (r, c) => when(c, r.created_at)],
    ["Scanned by", (r) => e(r.operator)],
  ],
};
const waivers: Listing = {
  path: "/admin/waivers",
  bulk: [["delete", "Delete", "Delete the selected signed waivers?"]],
  id: "w.id",
  select: `w.*,v.name event,u.email,${userName("u")} display`,
  from: "signed_waivers w JOIN events v ON v.id=w.event_id JOIN users u ON u.id=w.user_id",
  event: "w.event_id",
  user: "w.user_id=?",
  search: ["u.email", "u.name"],
  order: "w.id DESC",
  columns: [
    ["Waiver", (r) => e(r.title)],
    ["Event", (r) => e(r.event)],
    ["User", (r) => person(r.user_id, r.display, "waivers")],
    ["Email", (r) => e(r.email), "u.email"],
    ["Signature", (r) => e(r.signature || "On paper")],
    ["Signed", (r, c) => when(c, r.signed_at), "w.signed_at"],
  ],
};

const auditAction = (r: Row) => {
  const [path, action] = String(r.action).split(" ");
  const [, , area = "", id] = path.split("/");
  const label = `${action ?? ""} ${area.replaceAll("-", " ")} ${r.record_id ? "#" + r.record_id : ""}`;
  return r.record_id &&
    !["teams", "shift-types"].includes(area) &&
    (id || lists[area])
    ? link(`/admin/${area}/${r.record_id}`, label)
    : e(label);
};
function auditChanges(source: string | null) {
  if (!source) return "";
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(source);
  } catch {
    return "";
  }
  const text = (v: unknown) => e(String(v ?? "empty").slice(0, 120));
  return `<ul class="changes">${Object.entries(data)
    .map(
      ([k, v]) =>
        `<li><strong>${e(k)}</strong> ${Array.isArray(v) ? `${text(v[0])} → ${text(v[1])}` : text(typeof v === "object" ? JSON.stringify(v) : v)}</li>`,
    )
    .join("")}</ul>`;
}

// Columns an audit entry may restore, by section.
const editable: Record<string, { table: string; columns: string[] }> = {
  events: {
    table: "events",
    columns:
      "name,location,start_date,end_date,timezone,tickets_per_sale,voting_enabled,voting_end_date,dollars_per_vote,votes_per_user,signups_start,signups_end,volunteer_base_date,active,lockdown,tickets_locked,volunteer_open".split(
        ",",
      ),
  },
  "ticket-types": {
    table: "ticket_types",
    columns:
      "name,description,sale_start_date,sale_end_date,quantity,price,max_per_user,active,transferable,addon".split(
        ",",
      ),
  },
  "reserved-tickets": {
    table: "reserved_tickets",
    columns: ["email", "user_id", "expiration_date", "note"],
  },
  users: {
    table: "users",
    columns: ["name", "preferred_name", "birthday", "email"],
  },
};
function restorable(r: Row) {
  const section = String(r.action).split("/")[2]?.split(" ")[0];
  if (!editable[section] || !r.record_id || !r.changes) return false;
  return Object.entries(JSON.parse(r.changes)).some(
    ([k, v]) => Array.isArray(v) && editable[section].columns.includes(k),
  );
}

const missing = (c: Context) =>
  c.render("Not found", "<p>No matching record in this event.</p>", 404);
function invalid(c: Context, message: string, status = 422) {
  return c.render(
    "Check your changes",
    `<p class="alert" role="alert">${e(message)}</p><p>Use your browser’s Back button to return to the form with your changes.</p>`,
    status,
  );
}
const saved = (c: Context, path: string) => c.redirect(path + "?saved=1");

async function insert(
  c: Context,
  table: string,
  values: Record<string, Value>,
) {
  const present = Object.entries(values).filter(([, v]) => v !== null) as [
    string,
    string | number,
  ][];
  const [row] = await c.q<{ id: number }>(
    `INSERT OR IGNORE INTO ${table}(${present.map(([k]) => k)}) VALUES(${present.map(() => "?")}) RETURNING id`,
    ...present.map(([, v]) => v),
  );
  if (row) {
    c.record = row.id;
    c.changes = Object.fromEntries(
      present.filter(([k]) => k !== "password_hash"),
    );
  }
  return row?.id;
}
/** Update one record, recording the values that actually changed. */
async function update(
  c: Context,
  table: string,
  id: number,
  values: Record<string, Value>,
  condition = "1",
  args: (string | number)[] = [],
) {
  const keys = Object.keys(values);
  const [old] = await c.q<Row>(`SELECT ${keys} FROM ${table} WHERE id=?`, id);
  if (!old) return false;
  const rows = await c.q(
    `UPDATE OR IGNORE ${table} SET ${keys.map((k) => `${k}=${values[k] === null ? "NULL" : "?"}`)} WHERE id=? AND ${condition} RETURNING id`,
    ...(keys.map((k) => values[k]).filter((v) => v !== null) as (
      string | number
    )[]),
    id,
    ...args,
  );
  if (!rows.length) return false;
  c.record = id;
  c.changes = Object.fromEntries(
    keys
      .filter((k) => String(old[k] ?? "") !== String(values[k] ?? ""))
      .map((k) => [k, [old[k], values[k]]]),
  );
  return true;
}
const picked = (c: Context) => {
  const ids = c.form.getAll("id").map(Number);
  return ids.length &&
    ids.length <= 50 &&
    ids.every((n) => Number.isSafeInteger(n) && n > 0)
    ? JSON.stringify(ids)
    : null;
};
const inIds = "id IN (SELECT value FROM json_each(?))";

async function history(c: Context, section: string, id: number) {
  if (!c.user.admin) return "";
  const rows = await c.q<Row>(
    `SELECT a.*,${userName("u")} display FROM audit_log a JOIN users u ON u.id=a.actor
 WHERE a.record_id=? AND a.action GLOB ? ORDER BY a.id DESC LIMIT 20`,
    id,
    `/admin/${section}[/ ]*`,
  );
  if (!rows.length) return "";
  return `<h2>History</h2>${table(
    "History",
    ["Staff member", "Action", "Changes", "Created", ""],
    rows.map((r) => [
      person(r.actor, r.display),
      e(r.action.split(" ")[1]),
      auditChanges(r.changes),
      when(c, r.created_at),
      restorable(r)
        ? `<button form="undo" name="action" value="${r.id}" data-confirm="Restore the previous values?">Restore old values</button>`
        : "",
    ]),
  )}${undo}`;
}
const undo = '<form id="undo" method="post" action="/admin/audits"></form>';

// ---------------------------------------------------------------- Dashboard
async function dashboard(c: Context) {
  const params = new URL(c.req.url).searchParams;
  const get = (key: string, fallback: string) => {
    const v = params.get(key) ?? "";
    return validDate(v) ? v : fallback;
  };
  const day = (delta: number) =>
    new Date(Date.parse(c.now.replace(" ", "T") + "Z") + delta * 86400000)
      .toISOString()
      .slice(0, 10);
  const tz = c.tz ?? "UTC";
  const today = toLocal(c.now, tz).slice(0, 10);
  const start = get("start", day(-30)),
    end = get("end", today);
  const all = params.get("event") === "all",
    noRefunds = params.get("refunds") === "no",
    hourly = params.get("by") === "hour";
  const from = hourly
      ? new Date(Date.parse(c.now.replace(" ", "T") + "Z") - 86400000)
          .toISOString()
          .slice(0, 19)
          .replace("T", " ")
      : toUtc(start + "T00:00", tz)!,
    to = hourly ? c.now : toUtc(end + "T23:59", tz)!.slice(0, 17) + "59";
  const where = `o.created_at BETWEEN ? AND ? ${all ? "" : "AND o.event_id=?"} ${noRefunds ? "AND o.refunded=0" : ""}`;
  const args = [from, to, ...(all ? [] : [c.user.event_id])];
  const finance = c.user.admin || allowed(c.user, "orders");
  let html = "";
  if (finance) {
    const orders = await c.q<Row>(
      `SELECT o.created_at,o.total,o.tax,o.fees,(SELECT count(*) FROM order_tickets WHERE order_id=o.id) quantity FROM orders o WHERE ${where} ORDER BY o.created_at`,
      ...args,
    );
    const sum = (f: (o: Row) => number) => orders.reduce((n, o) => n + f(o), 0);
    html += stats([
      ["Total Revenue", money(sum((o) => o.total))],
      [
        "Total Profit",
        money(sum((o) => o.total - (o.tax ?? 0) - (o.fees ?? 0))),
      ],
      ["Tickets Sold", String(sum((o) => o.quantity))],
      [
        "Active Carts",
        String(
          (
            await c.q<{ carts: number }>(
              `SELECT count(*) carts FROM carts c WHERE ${cartStatus}='Active'`,
            )
          )[0].carts,
        ),
      ],
    ]);
    const buckets = new Map<string, number>();
    if (hourly)
      for (let i = 23; i >= 0; i--)
        buckets.set(
          toLocal(
            new Date(Date.parse(c.now.replace(" ", "T") + "Z") - i * 3600000)
              .toISOString()
              .slice(0, 19)
              .replace("T", " "),
            tz,
          ).slice(0, 13),
          0,
        );
    else
      for (
        let t = Date.parse(start), i = 0;
        t <= Date.parse(end) && i < 400;
        t += 86400000, i++
      )
        buckets.set(new Date(t).toISOString().slice(0, 10), 0);
    for (const o of orders) {
      const key = toLocal(o.created_at, tz).slice(0, hourly ? 13 : 10);
      if (buckets.has(key)) buckets.set(key, buckets.get(key)! + o.quantity);
    }
    html += section("Tickets Sold", chart([...buckets], hourly));
  }
  if (c.user.admin || allowed(c.user, "shifts")) {
    const [v] = await c.q<Row>(
      `WITH s AS (SELECT s.num_spots,(unixepoch(ends_at)-unixepoch(starts_at))/3600.0 hours,
 (SELECT count(*) FROM shift_signups WHERE shift_id=s.id) filled FROM volunteer_shifts s WHERE event_id=? AND multiplier>0)
 SELECT (SELECT count(DISTINCT user_id) FROM shift_signups g JOIN volunteer_shifts s ON s.id=g.shift_id WHERE s.event_id=?) people,
 coalesce(sum(filled),0) filled,coalesce(sum(num_spots),0) spots,
 coalesce(sum(filled*hours),0) worked,coalesce(sum(num_spots*hours),0) hours FROM s`,
      c.user.event_id,
      c.user.event_id,
    );
    const share = (a: number, b: number) =>
      `${+a.toFixed(1)} / ${+b.toFixed(1)} <small>(${(b ? (100 * a) / b : 0).toFixed(1)}%)</small>`;
    html +=
      "<h2>Volunteering</h2>" +
      stats([
        ["Total Volunteers", String(v.people)],
        ["Shifts Filled", share(v.filled, v.spots)],
        ["Hours Filled", share(v.worked, v.hours)],
      ]);
  }
  const filters = finance
    ? `<form class="filters">${[
        { name: "start", label: "Start date", type: "date", value: start },
        { name: "end", label: "End date", type: "date", value: end },
        {
          name: "event",
          label: "Event",
          value: all ? "all" : "current",
          options: [
            ["current", "Current event"],
            ["all", "All events"],
          ] as [string, string][],
        },
        {
          name: "refunds",
          label: "Include refunds",
          value: noRefunds ? "no" : "yes",
          options: [
            ["yes", "Yes"],
            ["no", "No"],
          ] as [string, string][],
        },
        {
          name: "by",
          label: "Chart",
          value: hourly ? "hour" : "day",
          options: [
            ["day", "By day"],
            ["hour", "Last 24 hours"],
          ] as [string, string][],
        },
      ]
        .map(field)
        .join("")}<button>Apply</button></form>`
    : "";
  return c.render(
    "Dashboard",
    filters + (html || "<p>Choose a section from the menu.</p>"),
  );
}
const stats = (items: [string, string][]) =>
  `<div class="stats">${items.map(([k, v]) => `<div class="card"><h3>${k}</h3><strong>${v}</strong></div>`).join("")}</div>`;
function chart(data: [string, number][], hourly: boolean) {
  if (!data.length) return "<p>Choose a start date before the end date.</p>";
  const peak = Math.max(1, ...data.map(([, n]) => n)),
    top = peak <= 4 ? 4 : Math.ceil(peak / 4) * 4;
  const W = 1000,
    H = 240,
    left = 44,
    bottom = 28,
    step = (W - left) / data.length;
  const y = (n: number) => 10 + (H - bottom - 10) * (1 - n / top);
  const label = (key: string) =>
    hourly
      ? `${+key.slice(11) % 12 || 12}${+key.slice(11) < 12 ? "am" : "pm"}`
      : `${+key.slice(5, 7)}/${+key.slice(8)}`;
  const every = Math.ceil(data.length / 10);
  const total = data.reduce((n, d) => n + d[1], 0);
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${total} tickets sold, at most ${peak === 1 && !total ? 0 : peak} per ${hourly ? "hour" : "day"}">
 ${[0, 1, 2, 3, 4].map((i) => `<path class="grid-line" d="M${left} ${y((top * i) / 4)}H${W}"/><text x="${left - 8}" y="${y((top * i) / 4) + 4}" text-anchor="end">${(top * i) / 4}</text>`).join("")}
 ${data
   .map(
     ([key, n], i) =>
       `${n ? `<rect x="${left + i * step + step * 0.15}" y="${y(n)}" width="${step * 0.7}" height="${y(0) - y(n)}" rx="2"><title>${label(key)}: ${n}</title></rect>` : ""}${i % every ? "" : `<text x="${left + (i + 0.5) * step}" y="${H - 6}" text-anchor="middle">${label(key)}</text>`}`,
   )
   .join("")}</svg></div>`;
}

// ------------------------------------------------------------------- Events
function eventForm(v: Row | undefined, c: Context) {
  const tz = v?.timezone ?? "America/New_York";
  const dt = (name: string) => toLocal(v?.[name], tz);
  const note = `In ${tz.replaceAll("_", " ")} time.`;
  return form(
    v ? `/admin/events/${v.id}/edit` : "/admin/events/create",
    section(
      "Event",
      fields([
        {
          name: "name",
          label: "Name",
          value: v?.name,
          attrs: 'required maxlength="255"',
        },
        {
          name: "location",
          label: "Location",
          value: v?.location,
          attrs: 'maxlength="255"',
        },
        {
          name: "start_date",
          label: "Start date",
          type: "date",
          value: v?.start_date,
          attrs: "required",
          help: "When the gate opens.",
        },
        {
          name: "end_date",
          label: "End date",
          type: "date",
          value: v?.end_date,
          attrs: "required",
          help: "The last public day of the event.",
        },
        {
          name: "timezone",
          label: "Timezone",
          value: tz,
          attrs: 'required list="zones"',
          help: "An IANA name such as America/New_York.",
        },
        {
          name: "active",
          label: "Visible to users",
          type: "checkbox",
          value: v?.active,
        },
      ]) +
        `<datalist id="zones">${["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "UTC"].map((z) => `<option value="${z}">`).join("")}</datalist>`,
    ) +
      section(
        "Ticketing",
        fields([
          {
            name: "tickets_per_sale",
            label: "Max tickets per sale",
            type: "number",
            value: v?.tickets_per_sale ?? 4,
            attrs: 'required min="1" max="98"',
            help: "Does not include reserved tickets.",
          },
          {
            name: "tickets_locked",
            label: "Close ticket sales",
            type: "checkbox",
            value: v ? v.tickets_locked : 1,
          },
        ]),
      ) +
      section(
        "Art grants",
        fields([
          {
            name: "voting_enabled",
            label: "Voting enabled",
            type: "checkbox",
            value: v?.voting_enabled,
            help: "Enables public voting for art grants.",
          },
          {
            name: "voting_end_date",
            label: "Voting ends",
            type: "datetime-local",
            value: dt("voting_end_date"),
            help: note,
          },
          {
            name: "dollars_per_vote",
            label: "Dollars per vote",
            type: "number",
            value: v?.dollars_per_vote ?? 1,
            attrs: 'required min="1"',
          },
          {
            name: "votes_per_user",
            label: "Votes per user",
            type: "number",
            value: v?.votes_per_user ?? 10,
            attrs: 'required min="1"',
          },
        ]),
      ) +
      section(
        "Volunteering",
        fields([
          {
            name: "volunteer_open",
            label: "Signups enabled",
            type: "checkbox",
            value: v?.volunteer_open,
          },
          {
            name: "signups_start",
            label: "Signups open",
            type: "datetime-local",
            value: dt("signups_start"),
            help: note,
          },
          {
            name: "signups_end",
            label: "Signups close",
            type: "datetime-local",
            value: dt("signups_end"),
            help: note,
          },
          {
            name: "volunteer_base_date",
            label: "Volunteering base date",
            type: "date",
            value: v?.volunteer_base_date,
            help: "Changing this date moves every existing shift by the same number of days. Set it to burn night.",
          },
        ]),
      ) +
      section(
        "Lockdown",
        fields([
          {
            name: "lockdown",
            label: "Make this event read-only",
            type: "checkbox",
            value: v?.lockdown,
            help: "Participants cannot change anything for this event.",
          },
        ]),
      ),
    v ? "Save event" : "Create event",
  );
}
function eventValues(c: Context): Record<string, Value> | string {
  const get = (k: string) => (c.form.get(k) ?? "").trim();
  const name = get("name"),
    tz = get("timezone"),
    start = get("start_date"),
    end = get("end_date");
  if (!name || name.length > 255 || get("location").length > 255)
    return "Enter an event name.";
  if (!validZone(tz)) return "Choose a valid timezone.";
  if (!validDate(start) || !validDate(end) || start > end)
    return "The start date must be on or before the end date.";
  const values: Record<string, Value> = {
    name,
    location: get("location") || null,
    start_date: start,
    end_date: end,
    timezone: tz,
  };
  for (const k of ["tickets_per_sale", "dollars_per_vote", "votes_per_user"]) {
    const n = Number(get(k));
    if (!Number.isSafeInteger(n) || n < 1)
      return "Use whole numbers of at least 1.";
    values[k] = n;
  }
  for (const k of ["voting_end_date", "signups_start", "signups_end"]) {
    const raw = get(k),
      utc = raw ? toUtc(raw, tz) : null;
    if (raw && !utc) return "Enter valid dates and times.";
    values[k] = utc;
  }
  if (
    values.signups_start &&
    values.signups_end &&
    values.signups_start > values.signups_end
  )
    return "Signups must open before they close.";
  const base = get("volunteer_base_date");
  if (base && !validDate(base)) return "Enter a valid base date.";
  values.volunteer_base_date = base || null;
  for (const k of [
    "active",
    "tickets_locked",
    "voting_enabled",
    "volunteer_open",
    "lockdown",
  ])
    values[k] = +c.form.has(k);
  return values;
}
const selectForm = (id: number) =>
  `<form id="select-${id}" method="post" action="/admin/select"></form>`;

async function events(c: Context, id: number, tab: string) {
  const post = c.req.method === "POST",
    base = "/admin/events";
  if (!id) {
    if (tab === "create") {
      if (!post) return c.render("Create Event", eventForm(undefined, c));
      const values = eventValues(c);
      if (typeof values === "string") return invalid(c, values);
      return saved(c, `${base}/${await insert(c, "events", values)}`);
    }
    if (post) {
      const ids = picked(c),
        action = c.form.get("action") ?? "";
      const sql: Record<string, string> = {
        activate: "active=1",
        deactivate: "active=0",
        delete: "deleted_at=datetime('now')",
        restore: "deleted_at=NULL",
      };
      if (tab !== "bulk" || !Object.hasOwn(sql, action)) return missing(c);
      if (!ids) return invalid(c, "Select at least one event.");
      await c.q(`UPDATE events SET ${sql[action]} WHERE ${inIds}`, ids);
      c.changes = { ids };
      return saved(c, base);
    }
    const rows = await c.q<{ id: number }>(
      "SELECT id FROM events WHERE deleted_at IS NULL",
    );
    return c.render(
      "Events",
      actions(link(base + "/create", "New event")) +
        (await listing(c, lists.events, {})) +
        rows.map((r) => selectForm(r.id)).join(""),
    );
  }
  const [v] = await c.q<Row>("SELECT * FROM events WHERE id=?", id);
  if (!v) return missing(c);
  const url = `${base}/${id}`;
  const nav = tabs(
    [
      [url, "View"],
      [url + "/edit", "Edit"],
      [url + "/waiver", "Waiver"],
      [url + "/content", "Page Content"],
    ],
    c.path,
  );
  if (tab === "edit") {
    if (!post) return c.render("Edit " + v.name, nav + eventForm(v, c));
    const values = eventValues(c);
    if (typeof values === "string") return invalid(c, values);
    await update(c, "events", id, values);
    return saved(c, url);
  }
  if (tab === "waiver") {
    const [{ n }] = await c.q<{ n: number }>(
      "SELECT count(*) n FROM signed_waivers WHERE event_id=?",
      id,
    );
    if (post) {
      const remove = c.form.get("action") === "delete";
      const title = (c.form.get("title") ?? "").trim(),
        content = richText(c.form.get("content"));
      if (
        !remove &&
        (!title ||
          title.length > 255 ||
          !content.replace(/<[^>]*>/g, "").trim())
      )
        return invalid(c, "Enter a title and the waiver text.");
      const done = await update(
        c,
        "events",
        id,
        {
          waiver_title: remove ? null : title,
          waiver: remove ? null : content,
        },
        "NOT EXISTS(SELECT 1 FROM signed_waivers WHERE event_id=?)",
        [id],
      );
      return done
        ? saved(c, url + "/waiver")
        : invalid(
            c,
            "A waiver cannot be modified once it has been signed.",
            409,
          );
    }
    const edit = form(
      url + "/waiver",
      fields([
        {
          name: "title",
          label: "Title",
          value: v.waiver_title,
          attrs: 'required maxlength="255"',
        },
        {
          name: "content",
          label: "Content",
          type: "rich",
          value: richText(v.waiver),
        },
      ]),
      v.waiver ? "Save waiver" : "Create waiver",
    );
    return c.render(
      v.name + " waiver",
      nav +
        (n
          ? `<p class="alert">A waiver cannot be modified once it has been signed.</p><section class="card"><h3>${e(v.waiver_title)}</h3><div class="prose">${richText(v.waiver)}</div></section>`
          : edit +
            (v.waiver
              ? actions(
                  button(
                    url + "/waiver",
                    "delete",
                    "Delete waiver",
                    "Delete this waiver?",
                  ),
                )
              : "")) +
        "<h2>Signed waivers</h2>" +
        (await listing(c, waivers, { event: id }, undefined, !!c.user.admin)),
    );
  }
  if (tab === "content") {
    const page =
      pages.find(
        ([key]) =>
          key ===
          (post
            ? c.form.get("page")
            : new URL(c.req.url).searchParams.get("page")),
      ) ?? pages[0];
    if (post) {
      const title = (c.form.get("title") ?? "").trim();
      if (title.length > 255) return invalid(c, "Use a shorter title.");
      const content = richText(c.form.get("content"));
      await c.q(
        `INSERT INTO page_contents(event_id,page,title,content) VALUES(?,?,nullif(?,''),?)
 ON CONFLICT(event_id,page) DO UPDATE SET title=excluded.title,content=excluded.content`,
        id,
        page[0],
        page[0] === "app-dashboard" ? title : "",
        content,
      );
      c.changes = { page: page[0], title };
      return c.redirect(`${url}/content?page=${page[0]}&saved=1`);
    }
    const [row] = await c.q<Row>(
      "SELECT title,content FROM page_contents WHERE event_id=? AND page=?",
      id,
      page[0],
    );
    return c.render(
      v.name + " page content",
      nav +
        "<p>This content appears at the top of each page for this event.</p>" +
        tabs(
          pages.map(([key, label]) => [`${url}/content?page=${key}`, label]),
          `${url}/content?page=${page[0]}`,
        ) +
        form(
          url + "/content",
          `<input type="hidden" name="page" value="${page[0]}">` +
            fields([
              ...(page[0] === "app-dashboard"
                ? [
                    {
                      name: "title",
                      label: "Title",
                      value: row?.title,
                      attrs: 'maxlength="255"',
                    },
                  ]
                : []),
              {
                name: "content",
                label: page[1],
                type: "rich",
                value: richText(row?.content),
              },
            ]),
        ),
    );
  }
  if (tab) return missing(c);
  if (post) {
    const action = c.form.get("action");
    if (action === "purge") return purge(c, "events", id, base);
    if (action !== "delete" && action !== "restore") return missing(c);
    await update(c, "events", id, {
      deleted_at: action === "delete" ? c.now : null,
    });
    return saved(c, base);
  }
  const at = (value: string) => e(show(value, v.timezone));
  return c.render(
    v.name,
    nav +
      details([
        [
          "Status",
          v.deleted_at ? "Deleted" : v.active ? "Visible to users" : "Hidden",
        ],
        ["Location", e(v.location)],
        ["Dates", `${e(v.start_date)} – ${e(v.end_date)}`],
        ["Timezone", e(v.timezone)],
        [
          "Ticket sales",
          v.tickets_locked
            ? "Closed"
            : `Open, up to ${v.tickets_per_sale} per sale`,
        ],
        [
          "Art grant voting",
          v.voting_enabled
            ? `Open${v.voting_end_date ? " until " + at(v.voting_end_date) : ""}`
            : "Closed",
        ],
        [
          "Volunteer signups",
          v.volunteer_open
            ? `Enabled${v.signups_start ? " from " + at(v.signups_start) : ""}${v.signups_end ? " until " + at(v.signups_end) : ""}`
            : "Closed",
        ],
        ["Read-only", yes(v.lockdown)],
      ]) +
      actions(
        v.deleted_at
          ? button(url, "restore", "Restore", "", "") +
              (c.user.admin
                ? button(
                    url,
                    "purge",
                    "Delete permanently",
                    "Permanently delete this event? This cannot be undone.",
                  )
                : "")
          : selectForm(id) +
              `<button form="select-${id}" name="event" value="${id}">Select this event</button>` +
              button(url, "delete", "Delete", "Delete this event?"),
      ) +
      (await history(c, "events", id)),
  );
}

// Tables whose rows block permanent deletion. Tests compare this with the schema.
export const references: Record<string, [table: string, column: string][]> = {
  events: [
    ["sessions", "active_event_id"],
    ["page_contents", "event_id"],
    ["ticket_types", "event_id"],
    ["orders", "event_id"],
    ["volunteer_shifts", "event_id"],
    ["signed_waivers", "event_id"],
    ["teams", "event_id"],
    ["carts", "event_id"],
    ["gate_scans", "event_id"],
    ["gate_searches", "event_id"],
    ["art_projects", "event_id"],
    ["art_ballots", "event_id"],
    ["handoffs", "event_id"],
  ],
  ticket_types: [
    ["reserved_tickets", "ticket_type_id"],
    ["purchased_tickets", "ticket_type_id"],
    ["cart_items", "ticket_type_id"],
  ],
  users: [
    ["sessions", "user_id"],
    ["reserved_tickets", "user_id"],
    ["purchased_tickets", "user_id"],
    ["ticket_transfers", "recipient_user_id"],
    ["ticket_transfers", "sender_user_id"],
    ["orders", "user_id"],
    ["shift_signups", "user_id"],
    ["signed_waivers", "user_id"],
    ["bans", "user_id"],
    ["notifications", "user_id"],
    ["audit_log", "actor"],
    ["carts", "user_id"],
    ["gate_scans", "user_id"],
    ["gate_scans", "operator_id"],
    ["gate_searches", "operator_id"],
    ["gate_searches", "user_id"],
    ["gate_transfers", "sender_user_id"],
    ["gate_transfers", "recipient_user_id"],
    ["gate_transfers", "operator_id"],
    ["art_projects", "user_id"],
    ["art_ballots", "user_id"],
    ["project_user_votes", "user_id"],
    ["handoffs", "user_id"],
  ],
};
async function purge(
  c: Context,
  table: keyof typeof references & string,
  id: number,
  back: string,
) {
  if (!c.user.admin) return c.render("Forbidden", "", 403);
  // Clear disposable records first, but only once nothing important refers to the row.
  const disposable = [
    "notifications",
    "gate_searches",
    "page_contents",
    "handoffs",
  ];
  const free = (skip: string[]) =>
    references[table]
      .filter(([t]) => !skip.includes(t))
      .map(([t, k]) => `NOT EXISTS(SELECT 1 FROM ${t} WHERE ${k}=${table}.id)`)
      .join(" AND ");
  const [ready] = await c.q(
    `SELECT id FROM ${table} WHERE id=? AND deleted_at IS NOT NULL AND ${free(disposable)}`,
    id,
  );
  if (ready) {
    for (const [t, k] of references[table])
      if (disposable.includes(t))
        await c.q(`DELETE FROM ${t} WHERE ${k}=?`, id);
    const gone = await c.q(
      `DELETE FROM ${table} WHERE id=? AND deleted_at IS NOT NULL AND ${free([])} RETURNING id`,
      id,
    );
    if (gone.length) {
      c.record = id;
      return saved(c, back);
    }
  }
  return invalid(
    c,
    "Other records still refer to this one, so it can only be hidden. Its history must be kept.",
    409,
  );
}

// ------------------------------------------------------------- Ticket types
async function ticketTypes(c: Context, id: number, tab: string) {
  const post = c.req.method === "POST",
    base = "/admin/ticket-types",
    tz = c.tz ?? "UTC";
  if (!id && post && tab === "bulk") {
    const ids = picked(c),
      action = c.form.get("action") ?? "";
    const sql: Record<string, string> = {
      activate: "active=1",
      deactivate: "active=0",
      delete: "deleted_at=datetime('now')",
      restore: "deleted_at=NULL",
    };
    if (!Object.hasOwn(sql, action)) return missing(c);
    if (!ids) return invalid(c, "Select at least one ticket type.");
    await c.q(
      `UPDATE ticket_types SET ${sql[action]} WHERE ${inIds} AND event_id=?`,
      ids,
      c.user.event_id,
    );
    c.changes = { ids };
    return saved(c, base);
  }
  if (!id && !tab && !post)
    return c.render(
      "Ticket Types",
      actions(link(base + "/create", "New ticket type")) +
        (await listing(c, lists["ticket-types"], { event: c.user.event_id })),
    );
  const [t] = id
    ? await c.q<Row>(
        "SELECT *,(SELECT count(*) FROM purchased_tickets WHERE ticket_type_id=ticket_types.id) sold FROM ticket_types WHERE id=? AND event_id=?",
        id,
        c.user.event_id,
      )
    : [];
  if (id ? !t : tab !== "create") return missing(c);
  if (post && (c.form.get("action") ?? "") !== "") {
    const action = c.form.get("action");
    if (!t) return missing(c);
    if (action === "purge") return purge(c, "ticket_types", id, base);
    if (action !== "delete" && action !== "restore") return missing(c);
    await update(c, "ticket_types", id, {
      deleted_at: action === "delete" ? c.now : null,
    });
    return saved(c, base);
  }
  if (post) {
    const get = (k: string) => (c.form.get(k) ?? "").trim();
    const name = get("name"),
      price = t?.sold ? t.price : Number(get("price") || NaN);
    const quantity = Number(get("quantity") || 0),
      limit = Number(get("max_per_user") || 0);
    const start = toUtc(get("sale_start_date"), tz),
      end = toUtc(get("sale_end_date"), tz);
    if (!name || name.length > 255) return invalid(c, "Enter a ticket name.");
    if (!start || !end || start >= end)
      return invalid(c, "The sale must start before it ends.");
    if (
      ![price, quantity, limit].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      return invalid(
        c,
        "Price, quantity and limit must be whole numbers of 0 or more.",
      );
    const values: Record<string, Value> = {
      name,
      description: get("description") || null,
      sale_start_date: start,
      sale_end_date: end,
      quantity,
      price,
      max_per_user: limit,
      active: +c.form.has("active"),
      transferable: +c.form.has("transferable"),
      addon: +c.form.has("addon"),
    };
    if (!t)
      id = (await insert(c, "ticket_types", {
        ...values,
        event_id: c.user.event_id,
      }))!;
    // A sale may complete while the form is open, so compare the price in the write.
    else if (
      !(await update(
        c,
        "ticket_types",
        id,
        values,
        "(price=? OR NOT EXISTS(SELECT 1 FROM purchased_tickets WHERE ticket_type_id=ticket_types.id))",
        [price],
      ))
    )
      return invalid(
        c,
        "Price cannot be changed once tickets have been sold.",
        409,
      );
    return saved(c, base);
  }
  const url = id ? `${base}/${id}` : base + "/create";
  return c.render(
    t ? t.name : "Create Ticket Type",
    form(
      url,
      `<section class="card">${fields([
        {
          name: "name",
          label: "Name",
          value: t?.name,
          attrs: 'required maxlength="255"',
        },
        {
          name: "price",
          label: "Price ($)",
          type: "number",
          value: t?.price,
          attrs: `min="0" step="1" ${t?.sold ? "disabled" : "required"}`,
          help: "Cannot be changed once tickets have been sold.",
        },
        {
          name: "sale_start_date",
          label: "Sale starts",
          type: "datetime-local",
          value: toLocal(t?.sale_start_date, tz),
          attrs: "required",
          help: zoneLabel(c),
        },
        {
          name: "sale_end_date",
          label: "Sale ends",
          type: "datetime-local",
          value: toLocal(t?.sale_end_date, tz),
          attrs: "required",
          help:
            zoneLabel(c) +
            ". Reserved tickets expire after this date by default.",
        },
        {
          name: "quantity",
          label: "Quantity",
          type: "number",
          value: t?.quantity ?? 0,
          attrs: 'required min="0"',
          help: "0 is unlimited, for reservations only. Unlimited tickets are not sold to the public.",
        },
        {
          name: "max_per_user",
          label: "Limit per person",
          type: "number",
          value: t?.max_per_user ?? 0,
          attrs: 'min="0"',
          help: "0 is no limit.",
        },
        {
          name: "description",
          label: "Description",
          type: "textarea",
          value: t?.description,
        },
        {
          name: "active",
          label: "Public",
          type: "checkbox",
          value: t?.active,
          help: "Private tickets are for reservations only.",
        },
        {
          name: "transferable",
          label: "Transferable",
          type: "checkbox",
          value: t ? t.transferable : 1,
          help: "Can be transferred to another person.",
        },
        {
          name: "addon",
          label: "Add-on",
          type: "checkbox",
          value: t?.addon,
          help: "Does not count as admission. Use for parking, ice, and similar items.",
        },
      ])}</section>`,
      t ? "Save ticket type" : "Create ticket type",
    ) +
      (t
        ? actions(
            t.deleted_at
              ? button(url, "restore", "Restore", "", "") +
                  (c.user.admin
                    ? button(
                        url,
                        "purge",
                        "Delete permanently",
                        "Permanently delete this ticket type?",
                      )
                    : "")
              : button(url, "delete", "Delete", "Delete this ticket type?"),
          ) + (await history(c, "ticket-types", id))
        : ""),
  );
}

// --------------------------------------------------------- Reserved tickets
type Reservation = {
  email: string;
  type: number;
  expiration: string | null;
  note: string | null;
  count: number;
};
async function reserve(c: Context, rows: Reservation[]) {
  const copies = rows.flatMap((r) =>
    Array.from({ length: r.count }, () => ({ ...r, count: 1 })),
  );
  // The default expiration for a closed sale is one week, as in the original.
  const created = await c.q<{ id: number }>(
    `INSERT INTO reserved_tickets(ticket_type_id,user_id,email,expiration_date,note)
 SELECT t.id,u.id,lower(j.value->>'$.email'),
 coalesce(j.value->>'$.expiration',CASE WHEN t.sale_end_date IS NULL OR t.sale_end_date<? THEN datetime(?,'+7 days') END),
 nullif(j.value->>'$.note','')
 FROM json_each(?) j JOIN ticket_types t ON t.id=j.value->>'$.type' AND t.event_id=? AND t.deleted_at IS NULL
 LEFT JOIN users u ON u.email=j.value->>'$.email' AND u.deleted_at IS NULL RETURNING id`,
    c.now,
    c.now,
    JSON.stringify(copies),
    c.user.event_id,
  );
  const ids = JSON.stringify(created.map((r) => r.id));
  const body =
    "count(*)||' × '||t.name||' for '||v.name||coalesce(char(10)||'Note: '||r.note,'')||char(10)";
  const from =
    "FROM reserved_tickets r JOIN ticket_types t ON t.id=r.ticket_type_id JOIN events v ON v.id=t.event_id WHERE r.id IN (SELECT value FROM json_each(?))";
  await c.q(
    `INSERT INTO notifications(user_id,title,body,created_at)
 SELECT r.user_id,'You have reserved tickets',${body}||'Open Purchase Tickets or My Tickets to claim them before they expire.',? ${from} AND r.user_id IS NOT NULL GROUP BY r.user_id,t.id,r.note`,
    c.now,
    ids,
  );
  await c.q(
    `INSERT INTO mail_queue(email,subject,body,created_at)
 SELECT r.email,'You have reserved tickets',${body}||'Create an account with this email address to claim them before they expire.',? ${from} AND r.user_id IS NULL GROUP BY r.email,t.id,r.note`,
    c.now,
    ids,
  );
  c.changes = { created: created.length };
  return created.length;
}
async function reservedTickets(c: Context, id: number, tab: string) {
  const post = c.req.method === "POST",
    base = "/admin/reserved-tickets",
    tz = c.tz ?? "UTC",
    event = c.user.event_id;
  const get = (k: string) => (c.form.get(k) ?? "").trim();
  const open =
    "NOT EXISTS(SELECT 1 FROM purchased_tickets WHERE reserved_ticket_id=reserved_tickets.id)";
  const idle = `${open} AND NOT EXISTS(SELECT 1 FROM ticket_transfer_items i JOIN ticket_transfers x ON x.id=i.ticket_transfer_id
 WHERE i.ticket_type='reservedTicket' AND i.ticket_id=reserved_tickets.id AND x.completed=0)
 AND NOT EXISTS(SELECT 1 FROM cart_items i JOIN carts c ON c.id=i.cart_id WHERE i.reserved_ticket_id=reserved_tickets.id AND ${cartStatus}='Active')`;
  const types = await c.q<{ id: number; name: string }>(
    "SELECT id,name FROM ticket_types WHERE event_id=? AND deleted_at IS NULL ORDER BY name",
    event,
  );
  if (!id && tab === "bulk" && post) {
    const ids = picked(c);
    if (!ids) return invalid(c, "Select at least one reservation.");
    const own = `${inIds} AND ticket_type_id IN (SELECT id FROM ticket_types WHERE event_id=?)`;
    // A user's page may include reservations from other events for full administrators.
    const scope = c.user.admin && c.form.has("all") ? inIds : own;
    const args = c.user.admin && c.form.has("all") ? [ids] : [ids, event];
    let rows;
    if (c.form.get("action") === "delete")
      rows = await c.q(
        `DELETE FROM reserved_tickets WHERE ${scope} AND ${idle} RETURNING id`,
        ...args,
      );
    else {
      const date = toUtc(get("expiration_date"), tz);
      if (!date) return invalid(c, "Enter a new expiration date.");
      rows = await c.q(
        `UPDATE reserved_tickets SET expiration_date=? WHERE ${scope} AND ${open} RETURNING id`,
        date,
        ...args,
      );
      c.changes = { ids, expiration_date: date };
    }
    if (!rows.length)
      return invalid(
        c,
        "The selected reservations are purchased, in a cart, or in a pending transfer.",
        409,
      );
    c.changes ??= { ids };
    return saved(c, base);
  }
  if (!id && tab === "import") {
    if (!post)
      return c.render(
        "Import Reserved Tickets",
        form(
          base + "/import",
          `<section class="card"><p>Choose a CSV file or paste rows from a spreadsheet. The first row must name the columns <code>email</code>, <code>ticket_type</code>, and optionally <code>expiration_date</code>, <code>note</code> and <code>count</code>. Dates use YYYY-MM-DD or YYYY-MM-DD HH:MM in the event’s timezone.</p>
 <label>CSV file<input type="file" accept=".csv,text/csv,.tsv,text/plain" data-fill="rows"></label>${field({ name: "rows", label: "Rows", type: "textarea", attrs: "required" })}</section>`,
          "Import",
        ),
      );
    let rows;
    try {
      rows = parseCsv(c.form.get("rows") ?? "");
    } catch {
      return invalid(c, "The file has an unclosed quote.");
    }
    const problems: string[] = [];
    const parsed = rows.map((r, i) => {
      const type = types.find(
        (t) => t.name.toLowerCase() === (r.ticket_type ?? "").toLowerCase(),
      );
      const date = r.expiration_date ?? "",
        expiration = date
          ? toUtc(
              /^\d{4}-\d\d-\d\d$/.test(date)
                ? date + "T23:59"
                : date.slice(0, 16).replace(" ", "T"),
              tz,
            )
          : null;
      const count = Number(r.count || 1);
      if (!emailPattern.test(r.email ?? ""))
        problems.push(`Row ${i + 2}: invalid email`);
      if (!type)
        problems.push(
          `Row ${i + 2}: unknown ticket type “${r.ticket_type ?? ""}”`,
        );
      if (date && !expiration)
        problems.push(`Row ${i + 2}: invalid expiration date`);
      if (!Number.isSafeInteger(count) || count < 1 || count > 500)
        problems.push(`Row ${i + 2}: invalid count`);
      return {
        email: r.email,
        type: type?.id ?? 0,
        expiration,
        note: (r.note ?? "").slice(0, 255),
        count,
      };
    });
    if (!parsed.length) problems.push("No rows found.");
    if (parsed.reduce((n, r) => n + (r.count || 0), 0) > 2000)
      problems.push("Import at most 2,000 tickets at a time.");
    if (problems.length)
      return c.render(
        "Import Reserved Tickets",
        `<p class="alert" role="alert">Nothing was imported.</p><ul>${problems
          .slice(0, 30)
          .map((p) => `<li>${e(p)}</li>`)
          .join("")}</ul>`,
        422,
      );
    await reserve(c, parsed);
    return saved(c, base);
  }
  if (!id && tab === "create") {
    if (post) {
      const count = Number(get("count") || 1),
        raw = get("expiration_date"),
        expiration = raw ? toUtc(raw, tz) : null;
      const type = Number(get("ticket_type_id"));
      if (!emailPattern.test(get("email")) || get("email").length > 254)
        return invalid(c, "Enter a valid email address.");
      if (!types.some((t) => t.id === type))
        return invalid(c, "Choose a ticket type for this event.");
      if (raw && !expiration)
        return invalid(c, "Enter a valid expiration date.");
      if (
        !Number.isSafeInteger(count) ||
        count < 1 ||
        count > 500 ||
        get("note").length > 255
      )
        return invalid(
          c,
          "Create between 1 and 500 tickets, with a note of up to 255 characters.",
        );
      await reserve(c, [
        { email: get("email"), type, expiration, note: get("note"), count },
      ]);
      const back = Number(get("user"));
      return saved(
        c,
        back > 0 && Number.isSafeInteger(back)
          ? `/admin/users/${back}/reserved`
          : base,
      );
    }
    return c.render("Create Reserved Tickets", reservationForm(types, c));
  }
  if (!id) {
    if (tab || post) return missing(c);
    const params = new URL(c.req.url).searchParams;
    const type = Number(params.get("type")),
      state = params.get("purchased") ?? "";
    const filter: Filter = {
      html:
        field({
          name: "type",
          label: "Ticket type",
          value: type || "",
          options: [
            ["", "All ticket types"],
            ...types.map((t) => [t.id, t.name] as [number, string]),
          ],
        }) +
        field({
          name: "purchased",
          label: "Purchased status",
          value: state,
          options: [
            ["", "Any"],
            ["1", "Purchased"],
            ["0", "Not purchased"],
          ],
        }),
      sql: [
        ...(type ? ["t.id=?"] : []),
        ...(state === "1"
          ? ["p.id IS NOT NULL"]
          : state === "0"
            ? ["p.id IS NULL"]
            : []),
      ],
      args: type ? [type] : [],
    };
    const write = allowed(c.user, "reserved-tickets", true);
    return c.render(
      "Reserved Tickets",
      (write
        ? actions(
            link(base + "/create", "New reserved tickets"),
            link(base + "/import", "Import"),
          )
        : "") +
        (await listing(c, lists["reserved-tickets"], { event }, filter, write)),
    );
  }
  const [r] = await c.q<Row>(
    `SELECT ${lists["reserved-tickets"].select} FROM ${lists["reserved-tickets"].from} WHERE r.id=? ${c.user.admin && !post ? "" : "AND t.event_id=?"}`,
    id,
    ...(c.user.admin && !post ? [] : [event]),
  );
  if (!r || tab) return missing(c);
  const url = `${base}/${id}`;
  if (post) {
    if (c.form.get("action") === "delete") {
      const rows = await c.q(
        `DELETE FROM reserved_tickets WHERE id=? AND ${idle} RETURNING id`,
        id,
      );
      if (!rows.length)
        return invalid(
          c,
          "This reservation is purchased, in a cart, or in a pending transfer.",
          409,
        );
      c.changes = { email: r.address, ticket: r.ticket };
      return saved(c, base);
    }
    const raw = get("expiration_date"),
      expiration = raw ? toUtc(raw, tz) : null;
    if (raw && !expiration) return invalid(c, "Enter a valid expiration date.");
    if (get("note").length > 255)
      return invalid(c, "Use a note of up to 255 characters.");
    const values: Record<string, Value> = {
      expiration_date: expiration,
      note: get("note") || null,
    };
    if (!r.user_id) {
      const email = get("email").toLowerCase();
      if (!emailPattern.test(email))
        return invalid(c, "Enter a valid email address.");
      const [owner] = await c.q<{ id: number }>(
        "SELECT id FROM users WHERE email=? AND deleted_at IS NULL",
        email,
      );
      values.email = email;
      if (owner) values.user_id = owner.id;
    }
    return (await update(c, "reserved_tickets", id, values, open))
      ? saved(c, url)
      : invalid(c, "This ticket has already been purchased.", 409);
  }
  const write =
    !r.purchased &&
    r.event_id === event &&
    allowed(c.user, "reserved-tickets", true);
  return c.render(
    "Reserved Ticket #" + id,
    details([
      ["Ticket type", e(r.ticket)],
      ["User", person(r.user_id, r.display, "reserved")],
      ["Email", e(r.address)],
      ["Expires", when(c, r.expiration_date ?? r.sale_end_date)],
      ["Note", e(r.note)],
      [
        "Purchased ticket",
        r.purchased
          ? link("/admin/purchased-tickets/" + r.purchased, "#" + r.purchased)
          : "Not purchased",
      ],
    ]) +
      (write
        ? form(
            url,
            `<section class="card">${fields([
              ...(r.user_id
                ? []
                : [
                    {
                      name: "email",
                      label: "Email",
                      type: "email",
                      value: r.email,
                      attrs: "required",
                    },
                  ]),
              {
                name: "expiration_date",
                label: "Expiration",
                type: "datetime-local",
                value: toLocal(r.expiration_date, tz),
                help: `${zoneLabel(c)}. Defaults to the end of the ticket sale.`,
              },
              {
                name: "note",
                label: "Note",
                value: r.note,
                attrs: 'maxlength="255"',
                help: "The user will see this.",
              },
            ])}</section>`,
          ) +
          actions(button(url, "delete", "Delete", "Delete this reservation?"))
        : "") +
      (await history(c, "reserved-tickets", id)),
  );
}
const reservationForm = (
  types: { id: number; name: string }[],
  c: Context,
  user?: Row,
) =>
  !types.length
    ? "<p>Create a ticket type for this event first.</p>"
    : form(
        "/admin/reserved-tickets/create",
        `<section class="card">${user ? `<input type="hidden" name="user" value="${user.id}"><input type="hidden" name="email" value="${e(user.email)}">` : ""}${fields(
          [
            {
              name: "ticket_type_id",
              label: "Ticket type",
              options: types.map((t) => [t.id, t.name]),
            },
            ...(user
              ? []
              : [
                  {
                    name: "email",
                    label: "Email",
                    type: "email",
                    attrs: "required",
                  },
                ]),
            {
              name: "expiration_date",
              label: "Expiration",
              type: "datetime-local",
              help: `${zoneLabel(c)}. Defaults to the end of the ticket sale, or one week if it has ended.`,
            },
            {
              name: "count",
              label: "Number of tickets",
              type: "number",
              value: 1,
              attrs: 'required min="1" max="500"',
            },
            {
              name: "note",
              label: "Note",
              attrs: 'maxlength="255"',
              help: "The art project, theme camp, or other reason. The user will see this.",
            },
          ],
        )}</section>`,
        user ? "Give reserved tickets" : "Create",
      );

// ------------------------------------------------- Tickets, transfers, sales
async function purchasedTickets(c: Context, id: number, tab: string) {
  const l = lists["purchased-tickets"];
  if (c.req.method === "POST") {
    const action = c.form.get("action") ?? "",
      ids = tab === "bulk" && !id ? picked(c) : id && !tab ? `[${id}]` : null;
    if (!c.user.admin) return c.render("Forbidden", "", 403);
    if (!["delete", "restore", "purge"].includes(action)) return missing(c);
    if (!ids) return invalid(c, "Select at least one ticket.");
    // Tickets which appear on an order or a transfer stay on record.
    const rows = await c.q(
      action === "purge"
        ? `DELETE FROM purchased_tickets WHERE ${inIds} AND deleted_at IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM order_tickets WHERE ticket_id=purchased_tickets.id)
 AND NOT EXISTS(SELECT 1 FROM ticket_transfer_items WHERE ticket_type='purchasedTicket' AND ticket_id=purchased_tickets.id)
 AND NOT EXISTS(SELECT 1 FROM gate_transfers WHERE ticket_id=purchased_tickets.id) RETURNING id`
        : `UPDATE purchased_tickets SET deleted_at=${action === "delete" ? "datetime('now')" : "NULL"} WHERE ${inIds} AND deleted_at IS ${action === "delete" ? "" : "NOT "}NULL RETURNING id`,
      ids,
    );
    if (!rows.length)
      return invalid(
        c,
        action === "purge"
          ? "Only a voided ticket with no order or transfer history can be deleted permanently."
          : "Nothing to change. The ticket may already be in that state.",
        409,
      );
    c.changes = { ids, action };
    return saved(c, id ? `${l.path}/${id}` : l.path);
  }
  if (tab) return missing(c);
  if (!id)
    return c.render(
      "Purchased Tickets",
      await listing(c, l, { event: c.user.event_id }, undefined, false),
    );
  const [p] = await c.q<Row>(
    `SELECT ${l.select},p.id FROM ${l.from} WHERE p.id=?`,
    id,
  );
  if (!p) return missing(c);
  return c.render(
    "Purchased Ticket #" + id,
    details([
      ["Ticket type", e(p.ticket)],
      ["Event", e(p.event)],
      ["Purchased", when(c, p.purchased)],
      ["User", person(p.user_id, p.display, "tickets")],
      [
        "Order",
        p.order_id ? link("/admin/orders/" + p.order_id, "#" + p.order_id) : "",
      ],
      [
        "Reserved ticket",
        p.reserved_ticket_id
          ? link(
              "/admin/reserved-tickets/" + p.reserved_ticket_id,
              "#" + p.reserved_ticket_id,
            )
          : "",
      ],
      ["Status", p.deleted_at ? "Voided" : "Valid"],
    ]) +
      (c.user.admin
        ? actions(
            p.deleted_at
              ? button(`${l.path}/${id}`, "restore", "Restore", "", "") +
                  button(
                    `${l.path}/${id}`,
                    "purge",
                    "Delete permanently",
                    "Permanently delete this ticket?",
                  )
              : button(
                  `${l.path}/${id}`,
                  "delete",
                  "Void ticket",
                  "Void this ticket? Its holder will no longer be admitted with it. No money is returned.",
                ),
          )
        : "") +
      (await history(c, "purchased-tickets", id)),
  );
}
async function transfers(c: Context, id: number, tab: string) {
  const l = lists["ticket-transfers"],
    post = c.req.method === "POST",
    write = allowed(c.user, "ticket-transfers", true);
  if (tab || (!id && post)) return missing(c);
  if (!id)
    return c.render(
      "Ticket Transfers",
      await listing(c, l, { event: c.user.event_id }),
    );
  const [x] = await c.q<Row>(
    `SELECT ${l.select} FROM ${l.from} WHERE x.id=?`,
    id,
  );
  if (!x) return missing(c);
  const url = l.path + "/" + id;
  if (post) {
    if (c.form.get("action") !== "delete") return missing(c);
    const rows = await c.q(
      `DELETE FROM ticket_transfers WHERE id=? AND completed=0 AND ${l.event!.replaceAll("x.id", "ticket_transfers.id")}=? RETURNING id`,
      id,
      c.user.event_id,
    );
    if (!rows.length)
      return invalid(
        c,
        "Only a pending transfer for the selected event can be deleted.",
        409,
      );
    c.changes = { recipient_email: x.recipient_email, items: x.items };
    return saved(c, l.path);
  }
  const items = await c.q<Row>(
    "SELECT k.* FROM ticket_transfer_items i JOIN profile_tickets k ON k.kind=i.ticket_type AND k.id=i.ticket_id WHERE i.ticket_transfer_id=?",
    id,
  );
  return c.render(
    "Ticket Transfer #" + id,
    details([
      ["Sender", person(x.sender_user_id, x.sender, "transfers")],
      ["Recipient email", e(x.recipient_email)],
      ["Recipient", person(x.recipient_user_id, x.recipient, "transfers")],
      ["Created", when(c, x.created_at)],
      ["Completed", yes(x.completed)],
    ]) +
      "<h2>Tickets</h2>" +
      table(
        "Tickets",
        ["Ticket", "Kind", "Add-on"],
        items.map((i) => {
          const reserved = i.kind === "reservedTicket";
          return [
            link(
              `/admin/${reserved ? "reserved" : "purchased"}-tickets/${i.id}`,
              `${i.name} (#${i.id})`,
            ),
            reserved ? "Reserved" : "Purchased",
            yes(i.addon),
          ];
        }),
      ) +
      (!x.completed && write
        ? actions(
            button(
              url,
              "delete",
              "Delete transfer",
              "Delete this transfer? The sender keeps the tickets.",
            ),
          )
        : ""),
  );
}
async function orders(c: Context, id: number, tab: string) {
  const l = lists.orders,
    post = c.req.method === "POST";
  if (!id && post && tab === "bulk") {
    const ids = picked(c);
    if (c.form.get("action") !== "delete" || !c.user.admin) return missing(c);
    if (!ids) return invalid(c, "Select at least one order.");
    // Deleting an order which still holds money would lose the record needed to refund it.
    const gone = `SELECT id FROM orders WHERE ${inIds} AND (refunded=1 OR total=0)`;
    await c.q(`DELETE FROM order_tickets WHERE order_id IN (${gone})`, ids);
    const rows = await c.q(
      `DELETE FROM orders WHERE id IN (${gone}) RETURNING id`,
      ids,
    );
    if (!rows.length)
      return invalid(c, "Refund a paid order before deleting it.", 409);
    c.changes = { ids };
    return saved(c, l.path);
  }
  if (tab || (!id && post)) return missing(c);
  if (!id) {
    const params = new URL(c.req.url).searchParams,
      all = params.get("event") === "all";
    const date = (k: string) =>
      validDate(params.get(k) ?? "") ? params.get(k)! : "";
    const after = date("after"),
      before = date("before"),
      tz = c.tz ?? "UTC";
    const filter: Filter = {
      html:
        field({
          name: "event",
          label: "Event",
          value: all ? "all" : "",
          options: [
            ["", "Current event"],
            ["all", "All events"],
          ],
        }) +
        field({
          name: "after",
          label: "Created after",
          type: "date",
          value: after,
        }) +
        field({
          name: "before",
          label: "Created before",
          type: "date",
          value: before,
        }),
      sql: [
        ...(after ? ["o.created_at>=?"] : []),
        ...(before ? ["o.created_at<=?"] : []),
      ],
      args: [
        ...(after ? [toUtc(after + "T00:00", tz)!] : []),
        ...(before ? [toUtc(before + "T23:59", tz)!.slice(0, 17) + "59"] : []),
      ],
    };
    return c.render(
      "Orders",
      await listing(c, l, all ? {} : { event: c.user.event_id }, filter, false),
    );
  }
  const [o] = await c.q<Row>(
    `SELECT ${l.select},o.id FROM ${l.from} WHERE o.id=?`,
    id,
  );
  if (!o) return missing(c);
  const tickets = await c.q<Row>(
    `SELECT p.id,p.user_id,p.deleted_at,ot.price,t.name,${userName("u")} display FROM order_tickets ot JOIN purchased_tickets p ON p.id=ot.ticket_id
 JOIN ticket_types t ON t.id=p.ticket_type_id JOIN users u ON u.id=p.user_id WHERE ot.order_id=? ORDER BY p.id`,
    id,
  );
  const moved = tickets.filter((t) => t.user_id !== o.user_id);
  const paid = Math.round(o.total * 100);
  // Money goes back the way it came in.
  const [{ backend }] = await c.q<{ backend: string | null }>(
    "SELECT (SELECT backend FROM carts WHERE id=orders.cart_id) backend FROM orders WHERE id=?",
    id,
  );
  const keys = paid ? await stripeKeys(c.config, c.q) : null;
  const via = !paid
    ? "free"
    : backend === "simple"
      ? "dashboard"
      : backend === "ticketbrew" || (!backend && ticketing(c.config))
        ? "ticketbrew"
        : "stripe";
  const blocked = o.refunded
    ? "This order has already been refunded."
    : via === "dashboard"
      ? "Refund this order in the Stripe dashboard. Its tickets are then voided automatically."
      : moved.length
        ? `Every ticket must belong to the original buyer. ${moved.map((t) => "#" + t.id).join(", ")} now belong${moved.length === 1 ? "s" : ""} to someone else.`
        : paid && !o.stripe_payment_intent_id
          ? "This order has no payment on record to refund."
          : via === "ticketbrew" && !ticketing(c.config)
            ? "The ticket service is not connected, so this portal cannot return money."
            : via === "stripe" && !keys
              ? "Stripe is not connected, so this portal cannot return money."
              : "";
  const url = l.path + "/" + id;
  if (post) {
    const action = c.form.get("action");
    if (blocked && (action === "refund" || action === "start-refund"))
      return invalid(c, blocked, 409);
    // TicketBrew returns its own payments and reports back when it has.
    if (via === "ticketbrew" && action === "start-refund") {
      c.changes = { refund_started: true, total: o.total };
      return refundHandOff(c, id);
    }
    if (via === "ticketbrew" || action !== "refund") return missing(c);
    if (via === "stripe") {
      try {
        const refund = await stripeApi<{ status: string }>(
          c.config,
          keys!.key,
          "/refunds",
          {
            body: new URLSearchParams({
              payment_intent: o.stripe_payment_intent_id,
              amount: String(paid),
              reason: "requested_by_customer",
              "metadata[order_id]": String(id),
              "metadata[user_id]": String(o.user_id),
            }),
            idempotency: `potion-refund-${id}-${o.stripe_payment_intent_id}`,
          },
        );
        if (["failed", "canceled"].includes(refund.status))
          throw Error("Refund failed");
      } catch {
        return invalid(
          c,
          "Stripe did not accept the refund. Nothing was changed.",
          502,
        );
      }
    }
    await c.q("UPDATE orders SET refunded=1 WHERE id=? AND refunded=0", id);
    c.changes = { refunded: [0, 1], total: o.total };
    return saved(c, url);
  }
  const tax = o.tax ?? 0,
    fees = o.fees ?? 0;
  return c.render(
    `Order #${id}${o.refunded ? " (Refunded)" : ""}`,
    details([
      ["Purchased", when(c, o.created_at)],
      ["User", person(o.user_id, o.display, "orders")],
      ["Email", e(o.email)],
      ["Event", e(o.event)],
      ["Subtotal", money(o.total - tax - fees)],
      ["Sales tax", money(tax)],
      ["Fees", money(fees)],
      ["Total", money(o.total)],
      ...(o.stripe_payment_intent_id
        ? ([
            [
              "Payment",
              link(
                "https://dashboard.stripe.com/payments/" +
                  o.stripe_payment_intent_id,
                o.stripe_payment_intent_id,
              ),
            ],
          ] as [string, string][])
        : []),
    ]) +
      "<h2>Tickets</h2>" +
      table(
        "Tickets",
        ["Ticket", "Holder", "Price", "Status"],
        tickets.map((t) => [
          link("/admin/purchased-tickets/" + t.id, `${t.name} (#${t.id})`),
          person(t.user_id, t.display, "tickets"),
          money(t.price),
          t.deleted_at ? "Voided" : "Valid",
        ]),
      ) +
      (c.user.admin
        ? blocked
          ? `<p class="muted">${e(blocked)}</p>`
          : actions(
              button(
                url,
                via === "ticketbrew" ? "start-refund" : "refund",
                "Refund order",
                "Refund this order and return its tickets to the pool?",
              ),
            )
        : "") +
      (await history(c, "orders", id)),
  );
}
async function carts(c: Context, id: number, tab: string) {
  const l = lists.carts,
    post = c.req.method === "POST";
  if (!id && post && tab === "bulk") {
    const ids = picked(c);
    if (c.form.get("action") !== "delete" || !c.user.admin) return missing(c);
    if (!ids) return invalid(c, "Select at least one cart.");
    // A cart with an order, or with a payment still in progress, is a financial record.
    const gone = `SELECT c.id FROM carts c WHERE c.id IN (SELECT value FROM json_each(?)) AND ${cartStatus}='Expired'
 AND NOT EXISTS(SELECT 1 FROM orders WHERE cart_id=c.id) AND NOT EXISTS(SELECT 1 FROM purchased_tickets p JOIN cart_items i ON i.id=p.cart_item_id WHERE i.cart_id=c.id)`;
    await c.q(`DELETE FROM cart_items WHERE cart_id IN (${gone})`, ids);
    const rows = await c.q(
      `DELETE FROM carts WHERE id IN (${gone}) RETURNING id`,
      ids,
    );
    if (!rows.length)
      return invalid(
        c,
        "Only expired carts without an order can be deleted.",
        409,
      );
    c.changes = { ids };
    return saved(c, l.path);
  }
  if (tab || (!id && post)) return missing(c);
  if (!id)
    return c.render(
      "Carts",
      await listing(c, l, { event: c.user.event_id }, undefined, false),
    );
  const [cart] = await c.q<Row>(
    `SELECT ${l.select},c.id FROM ${l.from} WHERE c.id=?`,
    id,
  );
  if (!cart) return missing(c);
  const url = l.path + "/" + id;
  if (post) {
    if (c.form.get("action") !== "complete" || !c.user.admin) return missing(c);
    const [order] = await c.q<{ id: number }>(
      `INSERT INTO orders(user_id,event_id,created_at,total,cart_id,stripe_checkout_id,tax,fees)
 SELECT c.user_id,c.event_id,?,c.total,c.id,c.stripe_checkout_id,c.tax,c.fees FROM carts c
 WHERE c.id=? AND ${cartStatus}='Expired' AND c.stripe_checkout_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM orders WHERE cart_id=c.id)
 AND NOT EXISTS(SELECT 1 FROM cart_items i JOIN purchased_tickets p ON p.reserved_ticket_id=i.reserved_ticket_id WHERE i.cart_id=c.id) RETURNING id`,
      c.now,
      id,
    );
    if (!order) return invalid(c, "This cart cannot be completed.", 409);
    c.changes = { order: order.id };
    return saved(c, "/admin/orders/" + order.id);
  }
  const items = await c.q<Row>(
    "SELECT i.*,t.name ticket,t.price current FROM cart_items i JOIN ticket_types t ON t.id=i.ticket_type_id WHERE i.cart_id=?",
    id,
  );
  return c.render(
    "Cart #" + id,
    details([
      ["User", person(cart.user_id, cart.display, "carts")],
      ["Created", when(c, cart.created_at)],
      [
        "Status",
        cart.state === "Active"
          ? "Active until " + when(c, cart.expiration_date)
          : cart.state,
      ],
      [
        "Order",
        cart.order_id
          ? link("/admin/orders/" + cart.order_id, "#" + cart.order_id)
          : "",
      ],
      ["Total", cart.total === null ? "" : money(cart.total)],
    ]) +
      "<h2>Items</h2>" +
      table(
        "Items",
        ["Ticket type", "Quantity", "Price"],
        items.map((i) => [
          e(i.name ?? i.ticket),
          String(i.quantity),
          money(i.price ?? i.current),
        ]),
      ) +
      (c.user.admin &&
      cart.state === "Expired" &&
      cart.stripe_checkout_id &&
      !cart.order_id
        ? actions(
            button(
              url,
              "complete",
              "Complete cart",
              "Issue these tickets and create an order WITHOUT requiring payment?",
            ),
          )
        : ""),
  );
}

// -------------------------------------------------------------------- Users
const userTabs = [
  ["", "View"],
  ["edit", "Edit"],
  ["waivers", "Waivers"],
  ["orders", "Orders"],
  ["carts", "Carts"],
  ["transfers", "Transfers"],
  ["tickets", "Tickets"],
  ["reserved", "Reserved Tickets"],
  ["shifts", "Shifts"],
  ["scans", "Gate Scans"],
  ["audits", "Audit Log"],
  ["stripe", "Stripe Data"],
] as const;
const userLists: Record<string, Listing> = {
  waivers,
  orders: lists.orders,
  carts: lists.carts,
  transfers: lists["ticket-transfers"],
  tickets: lists["purchased-tickets"],
  reserved: lists["reserved-tickets"],
  shifts,
  scans,
  audits: lists.audits,
};
function userForm(u?: Row) {
  const mine: string[] = u?.role ? u.role.split(",") : [];
  return form(
    u ? `/admin/users/${u.id}/edit` : "/admin/users/create",
    section(
      "Account",
      fields([
        {
          name: "name",
          label: "Legal name",
          value: u?.name,
          attrs: 'required maxlength="255"',
        },
        {
          name: "preferred_name",
          label: "Preferred name",
          value: u?.preferred_name,
          attrs: 'maxlength="255"',
        },
        {
          name: "email",
          label: "Email",
          type: "email",
          value: u?.email,
          attrs: 'required maxlength="254"',
        },
        {
          name: "birthday",
          label: "Birthday",
          type: "date",
          value: u?.birthday,
        },
        ...(u
          ? []
          : [
              {
                name: "password",
                label: "Password",
                type: "password",
                attrs:
                  'minlength="12" maxlength="256" autocomplete="new-password"',
                help: "12 to 256 characters. Leave blank to have the user set one with Forgot password.",
              },
            ]),
        {
          name: "verified",
          label: "Email verified",
          type: "checkbox",
          value: u?.email_verified_at,
        },
      ]),
    ) +
      section(
        "Roles",
        fields([
          {
            name: "admin",
            label: "Admin",
            type: "checkbox",
            value: u?.admin,
            help: "Full access to every section.",
          },
          {
            name: "gate",
            label: "Gate Staff",
            type: "checkbox",
            value: u?.gate,
            help: "Access to the gate site.",
          },
          ...Object.keys(roles).map((r) => ({
            name: "role_" + r,
            label: roleNames[r],
            type: "checkbox",
            value: mine.includes(r),
          })),
        ]) +
          (u
            ? "<p class='muted'>Changing roles or the email address signs this user out.</p>"
            : ""),
      ),
    u ? "Save user" : "Create user",
  );
}
async function users(c: Context, id: number, tab: string) {
  const post = c.req.method === "POST",
    base = "/admin/users",
    write = allowed(c.user, "users", true);
  const get = (k: string) => (c.form.get(k) ?? "").trim();
  const parse = (u?: Row): Record<string, Value> | string => {
    const email = get("email").toLowerCase(),
      birthday = get("birthday");
    if (
      !get("name") ||
      get("name").length > 255 ||
      get("preferred_name").length > 255
    )
      return "Enter a legal name.";
    if (!emailPattern.test(email) || email.length > 254)
      return "Enter a valid email address.";
    if (birthday && (!validDate(birthday) || birthday >= c.now.slice(0, 10)))
      return "Enter a valid birthday.";
    return {
      name: get("name"),
      preferred_name: get("preferred_name") || null,
      email,
      birthday: birthday || null,
      email_verified_at: c.form.has("verified")
        ? (u?.email_verified_at ?? c.now)
        : null,
      admin: +c.form.has("admin"),
      gate: +c.form.has("gate"),
      role: Object.keys(roles)
        .filter((r) => c.form.has("role_" + r))
        .join(","),
    };
  };
  if (!id) {
    if (tab === "create" && write) {
      if (!post) return c.render("Create User", userForm());
      const values = parse();
      if (typeof values === "string") return invalid(c, values);
      const password = c.form.get("password") ?? "";
      if (password) {
        try {
          values.password_hash = await passwordHash(password);
        } catch {
          return invalid(c, "Use a password of 12 to 256 characters.");
        }
      }
      const created = await insert(c, "users", {
        ...values,
        created_at: c.now,
      });
      return created
        ? saved(c, `${base}/${created}`)
        : invalid(c, "An account with this email address already exists.", 409);
    }
    if (tab === "bulk" && post) {
      const ids = picked(c),
        action = c.form.get("action");
      if (!ids) return invalid(c, "Select at least one user.");
      if (action === "email") {
        if (!get("subject") || !get("content"))
          return invalid(c, "Enter a subject and content.");
        await c.q(
          `INSERT INTO notifications(user_id,title,body,created_at) SELECT id,?,?,? FROM users WHERE ${inIds} AND deleted_at IS NULL`,
          get("subject").slice(0, 200),
          get("content").slice(0, 20000),
          c.now,
          ids,
        );
        c.changes = { ids, subject: get("subject") };
      } else if (action === "purge") {
        for (const person of JSON.parse(ids) as number[])
          if (person !== c.user.id) await purge(c, "users", person, base);
        c.changes = { ids };
        const [left] = await c.q(
          `SELECT 1 FROM users WHERE ${inIds} AND id<>?`,
          ids,
          c.user.id,
        );
        if (left)
          return invalid(
            c,
            "Some users were kept. Delete them first; users with history can only be hidden.",
            409,
          );
      } else if (action === "delete" || action === "restore") {
        await c.q(
          `UPDATE users SET deleted_at=${action === "delete" ? "datetime('now')" : "NULL"} WHERE ${inIds} AND id<>?`,
          ids,
          c.user.id,
        );
        c.changes = { ids };
      } else return missing(c);
      return saved(c, base);
    }
    if (tab || post) return missing(c);
    const params = new URL(c.req.url).searchParams;
    const types = await c.q<{ id: number; name: string }>(
      "SELECT id,name FROM ticket_types WHERE event_id=? AND deleted_at IS NULL ORDER BY name",
      c.user.event_id,
    );
    const has = Number(params.get("has")),
      lacks = Number(params.get("lacks")),
      role = params.get("role") ?? "",
      many = params.has("many");
    const owns =
      "EXISTS(SELECT 1 FROM purchased_tickets p WHERE p.user_id=u.id AND p.deleted_at IS NULL AND p.ticket_type_id=?)";
    const options: [string | number, string][] = types.map((t) => [
      t.id,
      t.name,
    ]);
    const filter: Filter = {
      html:
        field({
          name: "role",
          label: "Role",
          value: role,
          options: [
            ["", "Any role"],
            ["admin", "Admin"],
            ["gate", "Gate Staff"],
            ...Object.entries(roleNames),
          ],
        }) +
        field({
          name: "has",
          label: "Has ticket type",
          value: has || "",
          options: [["", "Any"], ...options],
        }) +
        field({
          name: "lacks",
          label: "Does not have",
          value: lacks || "",
          options: [["", "Any"], ...options],
        }) +
        field({
          name: "many",
          label: "Multiple transferable tickets",
          type: "checkbox",
          value: many,
        }),
      sql: [],
      args: [],
    };
    if (role === "admin" || role === "gate") filter.sql.push(`u.${role}=1`);
    else if (Object.hasOwn(roles, role)) {
      filter.sql.push("instr(','||u.role||',',?)");
      filter.args.push(`,${role},`);
    }
    if (has) {
      filter.sql.push(owns);
      filter.args.push(has);
    }
    if (lacks) {
      filter.sql.push("NOT " + owns);
      filter.args.push(lacks);
    }
    if (many) {
      filter.sql.push(
        "(SELECT count(*) FROM purchased_tickets p JOIN ticket_types t ON t.id=p.ticket_type_id WHERE p.user_id=u.id AND p.deleted_at IS NULL AND t.transferable=1 AND t.addon=0 AND t.event_id=?)>1",
      );
      filter.args.push(c.user.event_id);
    }
    return c.render(
      "Users",
      (write ? actions(link(base + "/create", "New user")) : "") +
        (await listing(c, lists.users, {}, filter, write)),
    );
  }
  const [u] = await c.q<Row>(
    `SELECT ${lists.users.select} FROM users u WHERE u.id=?`,
    id,
  );
  if (!u) return missing(c);
  const url = `${base}/${id}`;
  // Lite looks payments up itself unless TicketBrew holds the Stripe connection.
  const keys = await stripeKeys(c.config, c.q);
  const viaBrew =
    !!ticketing(c.config) && (c.user.ticketing === "ticketbrew" || !keys);
  const showStripe = viaBrew || !!keys;
  const available = userTabs.filter(
    ([key]) =>
      (c.user.admin ||
        !["edit", "carts", "shifts", "scans", "audits", "stripe"].includes(
          key,
        )) &&
      (key !== "stripe" || showStripe),
  );
  if (!available.some(([key]) => key === tab)) return missing(c);
  const nav = tabs(
    available.map(([key, label]) => [url + (key && "/" + key), label]),
    c.path,
  );
  const self = id === c.user.id;
  if (tab === "edit") {
    if (!post) return c.render("Edit " + u.display, nav + userForm(u));
    const values = parse(u);
    if (typeof values === "string") return invalid(c, values);
    if (self && !values.admin)
      return invalid(c, "You cannot remove your own Admin role.");
    return (await update(c, "users", id, values))
      ? saved(c, url)
      : invalid(c, "Another account uses this email address.", 409);
  }
  if (tab === "stripe") {
    if (post) return missing(c);
    if (viaBrew) return stripeHandOff(c, id);
    let body = `<p>${link(url + "/stripe?fetch=1", "Fetch payment intents")}</p>`;
    if (new URL(c.req.url).searchParams.has("fetch")) {
      const { data } = await stripeApi<{ data: Row[] }>(
        c.config,
        keys!.key,
        "/payment_intents/search?" +
          new URLSearchParams({
            query: `metadata['user_id']:'${id}'`,
            limit: "100",
            "expand[]": "data.latest_charge",
          }),
      );
      body = table(
        "Payment intents",
        ["Payment", "Date", "Amount", "Status", "Cart", "Tickets"],
        data.map((p) => [
          link("https://dashboard.stripe.com/payments/" + p.id, p.id),
          when(
            c,
            new Date(p.created * 1000)
              .toISOString()
              .slice(0, 19)
              .replace("T", " "),
          ),
          money(p.amount / 100),
          e(
            p.latest_charge?.refunded
              ? "refunded"
              : p.latest_charge?.disputed
                ? "disputed"
                : String(p.status).replaceAll("_", " "),
          ),
          /^\d+$/.test(p.metadata?.cart_id ?? "")
            ? link(
                "/admin/carts/" + p.metadata.cart_id,
                "#" + p.metadata.cart_id,
              )
            : "",
          e(p.metadata?.ticket_quantity),
        ]),
      );
    }
    return c.render(u.display, nav + body);
  }
  if (tab) {
    if (post) return missing(c);
    let give = "";
    if (
      tab === "reserved" &&
      allowed(c.user, "reserved-tickets", true) &&
      !u.deleted_at
    ) {
      const types = await c.q<{ id: number; name: string }>(
        "SELECT id,name FROM ticket_types WHERE event_id=? AND deleted_at IS NULL ORDER BY name",
        c.user.event_id,
      );
      give = `<details class="panel-details"><summary>Give reserved tickets</summary>${reservationForm(types, c, u)}</details>`;
    }
    const l = userLists[tab];
    const extra = '<input type="hidden" name="all" value="1">';
    return c.render(
      u.display,
      nav +
        give +
        (await listing(
          c,
          tab === "reserved" ? { ...l, bulkFields: l.bulkFields + extra } : l,
          { user: id },
          undefined,
          tab === "reserved"
            ? allowed(c.user, "reserved-tickets", true)
            : !!c.user.admin,
        )) +
        (tab === "audits" ? undo : ""),
    );
  }
  if (post) {
    const action = c.form.get("action");
    if (self)
      return invalid(c, "You cannot change the status of your own account.");
    if (action === "ban") return ban(c, u.email);
    if (action === "unban") {
      await c.q(
        "UPDATE bans SET lifted_at=? WHERE user_id=? AND lifted_at IS NULL",
        c.now,
        id,
      );
      c.changes = { banned: [1, 0] };
      return saved(c, url);
    }
    if (action === "purge") return purge(c, "users", id, base);
    if (action !== "delete" && action !== "restore") return missing(c);
    await update(c, "users", id, {
      deleted_at: action === "delete" ? c.now : null,
    });
    return saved(c, url);
  }
  const bans = c.user.admin
    ? await listing(
        c,
        { ...lists.bans, search: [] },
        { user: id },
        undefined,
        false,
      )
    : "";
  return c.render(
    u.display,
    nav +
      details([
        ["Legal name", e(u.name)],
        ["Display name", e(u.display)],
        [
          "Email",
          `${e(u.email)}${u.email_verified_at ? ' <span class="badge">Verified</span>' : ""}`,
        ],
        ["Birthday", e(u.birthday)],
        ["Created", when(c, u.created_at)],
        [
          "Status",
          u.deleted_at
            ? "Deleted"
            : u.banned
              ? '<span class="no">Banned</span>'
              : "Active",
        ],
      ]) +
      (write && !self
        ? actions(
            u.deleted_at
              ? button(url, "restore", "Restore", "", "") +
                  button(
                    url,
                    "purge",
                    "Delete permanently",
                    "Permanently delete this user? This cannot be undone.",
                  )
              : button(url, "delete", "Delete", "Delete this user?"),
            u.banned ? button(url, "unban", "Lift ban", "", "") : "",
          ) +
          (u.banned || u.deleted_at
            ? ""
            : `<details class="panel-details"><summary>Ban this user</summary>${banForm(url)}</details>`)
        : "") +
      (u.banned ? "<h2>Bans</h2>" + bans : "") +
      (await history(c, "users", id)),
  );
}

// --------------------------------------------------- Bans, lockdown, audits
const banForm = (url: string, email = false) =>
  form(
    url,
    `<section class="card"><input type="hidden" name="action" value="ban">${fields(
      [
        ...(email
          ? [
              {
                name: "email",
                label: "Email",
                type: "email",
                attrs: "required",
              },
            ]
          : []),
        {
          name: "expired_at",
          label: "Expiration date",
          type: "date",
          help: "Leave blank for a permanent ban.",
        },
        {
          name: "reason",
          label: "Comment",
          attrs: 'required maxlength="255"',
          help: "Not visible to the user.",
        },
      ],
    )}</section>`,
    "Ban user",
  );
async function ban(c: Context, email: string) {
  const reason = (c.form.get("reason") ?? "").trim(),
    date = c.form.get("expired_at") ?? "";
  if (!reason || reason.length > 255)
    return invalid(c, "Enter a reason for the ban.");
  if (date && (!validDate(date) || date <= c.now.slice(0, 10)))
    return invalid(c, "Choose a future expiration date.");
  const [row] = await c.q<{ id: number; user_id: number }>(
    "INSERT INTO bans(user_id,reason,created_at,expired_at) SELECT id,?,?,nullif(?,'') FROM users WHERE email=? AND id<>? AND deleted_at IS NULL RETURNING id,user_id",
    reason,
    c.now,
    date && toUtc(date + "T00:00", c.tz ?? "UTC")!,
    email,
    c.user.id,
  );
  if (!row) return invalid(c, "No other user has that email address.", 404);
  c.record = c.path.startsWith("/admin/users") ? row.user_id : row.id;
  c.changes = { banned: [0, 1], email, reason };
  return saved(c, "/admin/users/" + row.user_id);
}
async function bans(c: Context, id: number, tab: string) {
  const base = "/admin/bans",
    post = c.req.method === "POST";
  if (id) return missing(c);
  if (tab === "create")
    return post
      ? ban(c, (c.form.get("email") ?? "").trim())
      : c.render("Ban User", banForm(base + "/create", true));
  if (post) {
    const ids = picked(c);
    if (tab !== "bulk" || c.form.get("action") !== "lift") return missing(c);
    if (!ids) return invalid(c, "Select at least one ban.");
    await c.q(
      `UPDATE bans SET lifted_at=? WHERE ${inIds} AND lifted_at IS NULL`,
      c.now,
      ids,
    );
    c.changes = { ids };
    return saved(c, base);
  }
  return tab
    ? missing(c)
    : c.render(
        "Bans",
        actions(link(base + "/create", "Ban a user")) +
          (await listing(c, lists.bans, {})),
      );
}
async function lockdown(c: Context) {
  if (c.req.method === "POST") {
    const text = (c.form.get("banner") ?? "").trim();
    if (text.length > 255)
      return invalid(c, "Use a banner of up to 255 characters.");
    await update(c, "settings", 1, {
      lockdown: +c.form.has("lockdown"),
      banner: text || null,
    });
    return saved(c, "/admin/lockdown");
  }
  const [s] = await c.q<Row>("SELECT * FROM settings WHERE id=1");
  return c.render(
    "Lockdown",
    `<p>Lockdown makes the whole site read-only. While it is on, nobody can change their account, buy or transfer tickets, or sign up for shifts. Use it just before copying an event’s data for offline use.</p>` +
      form(
        "/admin/lockdown",
        `<section class="card">${fields([
          {
            name: "lockdown",
            label: "Global lockdown",
            type: "checkbox",
            value: s.lockdown,
          },
          {
            name: "banner",
            label: "Banner text",
            value: s.banner,
            attrs:
              'maxlength="255" placeholder="POTION is in read-only mode in order to move the data offline for the event."',
          },
        ])}</section>`,
      ),
  );
}
async function audits(c: Context, id: number, tab: string) {
  if (id || tab) return missing(c);
  if (c.req.method === "POST") {
    const [a] = await c.q<Row>(
      "SELECT * FROM audit_log WHERE id=?",
      Number(c.form.get("action")) || 0,
    );
    if (!a || !restorable(a)) return missing(c);
    const area = a.action.split("/")[2].split(" ")[0],
      target = editable[area];
    const values = Object.fromEntries(
      Object.entries(JSON.parse(a.changes))
        .filter(([k, v]) => Array.isArray(v) && target.columns.includes(k))
        .map(([k, v]) => [k, (v as Value[])[0]]),
    );
    const guard =
      area === "reserved-tickets"
        ? "NOT EXISTS(SELECT 1 FROM purchased_tickets WHERE reserved_ticket_id=reserved_tickets.id)"
        : area === "ticket-types" && "price" in values
          ? "NOT EXISTS(SELECT 1 FROM purchased_tickets WHERE ticket_type_id=ticket_types.id)"
          : "1";
    if (!(await update(c, target.table, a.record_id, values, guard)))
      return invalid(c, "These values can no longer be restored.", 409);
    // File the entry under the record that changed, so it appears in its history.
    c.path = `/admin/${area}/${a.record_id}`;
    c.form.set("action", "restore-audit");
    return saved(c, `/admin/${area}/${a.record_id}`);
  }
  return c.render("Audit Log", (await listing(c, lists.audits, {})) + undo);
}

async function signedWaivers(c: Context, id: number, tab: string) {
  if (c.req.method !== "POST" || id || tab !== "bulk" || !c.user.admin)
    return missing(c);
  const ids = picked(c);
  if (c.form.get("action") !== "delete") return missing(c);
  if (!ids) return invalid(c, "Select at least one signed waiver.");
  await c.q(`DELETE FROM signed_waivers WHERE ${inIds}`, ids);
  c.changes = { ids };
  return saved(c, "/admin/events");
}

const sections: Record<
  string,
  (c: Context, id: number, tab: string) => Promise<Response>
> = {
  waivers: signedWaivers,
  events,
  users,
  orders,
  carts,
  bans,
  lockdown,
  audits,
  ticketing: ticketingSettings,
  "ticket-types": ticketTypes,
  "reserved-tickets": reservedTickets,
  "purchased-tickets": purchasedTickets,
  "ticket-transfers": transfers,
};
export async function admin(c: Context): Promise<Response> {
  if (c.path === "/admin" || c.path === "/admin/")
    return c.req.method === "POST" ? missing(c) : dashboard(c);
  const match =
    /^\/admin\/([a-z-]+)(?:\/([1-9]\d{0,14}))?(?:\/([a-z]+))?$/.exec(c.path);
  if (!match || !Object.hasOwn(sections, match[1])) return missing(c);
  if (!allowed(c.user, match[1], c.req.method === "POST"))
    return c.render("Forbidden", "", 403);
  return sections[match[1]](c, Number(match[2] ?? 0), match[3] ?? "");
}
