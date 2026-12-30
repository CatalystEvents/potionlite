import type { Context } from "./context";
import type { Query } from "./db";
import { escape as e, links, richText, type Item } from "./views";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import qrcode from "qrcode-generator";
export const profilePages: Item[] = [
  ["/profile", "My Tickets", "ticket"],
  ["/profile/shifts", "Volunteer Shifts", "calendar"],
  ["/profile/account", "Account Details", "account"],
  ["/profile/transfers", "Ticket Transfers", "transfer"],
  ["/profile/waivers", "Waivers", "document"],
  ["/profile/orders", "Orders", "bag"],
];
function when(value?: string | null) {
  return value
    ? `<time datetime="${e(value.replace(" ", "T"))}Z">${e(value)} UTC</time>`
    : "—";
}
function money(v: number) {
  return "$" + Number(v).toFixed(2);
}
function table(heading: string, columns: string[], rows: string[][]) {
  return `<h2>${heading}</h2><div class="table-wrap"><table aria-label="${heading}"><thead><tr>${columns.map((c) => `<th scope="col">${c}</th>`).join("")}</tr></thead>
 <tbody>${rows.length ? rows.map((row) => `<tr>${row.map((cell, i) => `<td data-label="${columns[i]}">${cell}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${columns.length}">No records found</td></tr>`}</tbody></table></div>`;
}
export async function shifts(query: Query, event: number, user?: number) {
  const rows = await query<{
    team: string;
    role: string;
    starts_at: string;
    ends_at: string;
  }>(
    `SELECT team,role,starts_at,ends_at FROM volunteer_shifts WHERE event_id=?
 ${user === undefined ? "" : "AND id IN (SELECT shift_id FROM shift_signups WHERE user_id=?)"} ORDER BY starts_at`,
    event,
    ...(user === undefined ? [] : [user]),
  );
  return table(
    user === undefined ? "Volunteer Shifts" : "Your Volunteer Shifts",
    ["Team", "Role", "Starts", "Ends"],
    rows.map((s) => [e(s.team), e(s.role), when(s.starts_at), when(s.ends_at)]),
  );
}

type Event = {
  name: string;
  active: number;
  lockdown: number;
  end_date: string;
  waiver: string | null;
  signed: number;
};
type Ticket = {
  kind: "purchasedTicket" | "reservedTicket";
  id: number;
  name: string;
  addon: number;
  code: string | null;
  created_at: string | null;
  expiration_date: string | null;
  price: number;
  can_send: number;
};
const root = "/profile",
  transfers = root + "/transfers",
  waivers = root + "/waivers",
  account = root + "/account",
  orders = root + "/orders";
function page(c: Context, body: string) {
  const [url, title] =
    profilePages.find(([url]) => url === c.path) ?? profilePages[0];
  return c.render(
    title,
    `<div class="profile"><nav aria-label="My Profile">${links(profilePages, url)}</nav><section>${body}</section></div>`,
  );
}
function error(c: Context, message: string, status = 422) {
  return c.render(
    "My Profile",
    `<p role="alert">${e(message)}</p><a href="/profile">My Tickets</a>`,
    status,
  );
}
function download(c: Context, file: string, data: string, type = "text/plain") {
  return new Response(c.req.method === "HEAD" ? null : data, {
    headers: {
      "Content-Type": type + "; charset=utf-8",
      "Content-Disposition": `attachment; filename="${file}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
function qr(code: string) {
  const symbol = qrcode(0, "M");
  symbol.addData(code);
  symbol.make();
  return symbol.createSvgTag(7, 28);
}
const inventory = `WITH inventory AS (
 SELECT p.*,ev.waiver,ev.end_date,
 (p.transferable=1 AND ev.active=1 AND ev.lockdown=0 AND ev.end_date>date(clock.ts)
 AND NOT EXISTS(SELECT 1 FROM gate_scans WHERE event_id=p.event_id AND user_id=p.user_id)
 AND (p.kind='purchasedTicket' OR NOT EXISTS(
 SELECT 1 FROM cart_items ci JOIN carts c ON c.id=ci.cart_id WHERE ci.reserved_ticket_id=p.id
 AND (c.status='checkout' OR c.expiration_date>clock.ts)))) can_send,
 (SELECT count(*) FROM ticket_transfer_items i JOIN ticket_transfers x ON x.id=i.ticket_transfer_id
 WHERE i.ticket_type=p.kind AND i.ticket_id=p.id AND x.completed=0) pending
 FROM profile_tickets p JOIN events ev ON ev.id=p.event_id CROSS JOIN (SELECT ? ts) clock
 WHERE p.event_id=? AND p.valid=1 AND ev.deleted_at IS NULL
 AND (p.kind='purchasedTicket' OR (ev.active=1 AND ev.end_date>date(clock.ts) AND
 (p.expiration_date>clock.ts OR (p.expiration_date IS NULL AND clock.ts BETWEEN p.sale_start_date AND p.sale_end_date))))
)`;
async function tickets(c: Context, event: Event) {
  const { q, user, now, path } = c;
  const rows = await q<Ticket>(
    inventory +
      " SELECT * FROM inventory WHERE user_id=? AND pending=0 ORDER BY id",
    now,
    user.event_id,
    user.id,
  );
  const purchased = rows.filter((t) => t.kind === "purchasedTicket"),
    reserved = rows.filter((t) => t.kind === "reservedTicket");
  const needsWaiver = event.waiver && !event.signed;
  const showCode = event.end_date > now.slice(0, 10) && !needsWaiver;
  if (path !== root) {
    const ticket = purchased.find(
      (t) => path === `/profile/tickets/${t.id}.svg`,
    );
    if (!showCode || !ticket?.code) return error(c, "Ticket unavailable.", 404);
    return download(
      c,
      `ticket-${ticket.id}.svg`,
      qr(ticket.code),
      "image/svg+xml",
    );
  }
  const mode = user.ticketing;
  function link(t: Ticket) {
    // Simple Stripe sales do not include transfers.
    if (mode === "simple") return "";
    const kind = t.kind === "purchasedTicket" ? "purchased" : "reserved";
    return t.can_send
      ? `<a href="${mode === "ticketbrew" ? "/tickets/transfer" : transfers}?${kind}=${t.id}">Transfer</a>`
      : "";
  }
  const [{ open: onSale }] = await q<{ open: number }>(
    `SELECT EXISTS(SELECT 1 FROM events WHERE id=? AND active=1 AND tickets_locked=0 AND lockdown=0 AND end_date>date(?))
 AND NOT EXISTS(SELECT 1 FROM settings WHERE lockdown=1) open`,
    user.event_id,
    now,
  );
  let body =
    purchased.length && event.end_date > now.slice(0, 10)
      ? needsWaiver
        ? `<p><a href="${waivers}">Sign the waiver</a> to view your QR code.</p>`
        : "<p>Save your QR code before you travel in case you lose cell service. Bring your photo ID.</p>"
      : "";
  const bought = Number(new URL(c.req.url).searchParams.get("order"));
  if (bought) {
    const [order] = await q<{ content: string | null }>(
      `SELECT p.content FROM orders o LEFT JOIN page_contents p ON p.event_id=o.event_id AND p.page='checkout-complete'
 WHERE o.id=? AND o.user_id=?`,
      bought,
      user.id,
    );
    if (order)
      body = `<p class="alert" role="status">Thank you! Order #${bought} is complete and your tickets are below.</p><div class="prose prose-invert">${richText(order.content)}</div>${body}`;
  }
  if (mode !== "off" && onSale)
    body += '<p><a class="button" href="/tickets/buy">Purchase Tickets</a></p>';
  body += table(
    "Your Purchased Tickets",
    ["Ticket", "Purchase Date", "Price", "Actions"],
    purchased.map((t) => [
      label(t),
      when(t.created_at),
      money(t.price),
      link(t) +
        (showCode && t.code
          ? `<details><summary>Your QR Code</summary>${qr(t.code)}<p><a download href="/profile/tickets/${t.id}.svg">Download QR code</a></p></details>`
          : ""),
    ]),
  );
  if (reserved.length)
    body += table(
      "Your Reserved Tickets",
      ["Ticket", "Expires", "Price", "Actions"],
      reserved.map((t) => [
        label(t),
        when(t.expiration_date),
        money(t.price),
        (mode !== "off" && mode !== "simple" && onSale
          ? `<a href="/tickets/buy?reserved=${t.id}">Purchase</a> `
          : "") + link(t),
      ]),
    );
  return page(c, body + (await ticketingHelp(c)));
}
/** The original's "How does ticketing work?" summary. */
async function ticketingHelp(c: Context) {
  const [event] = await c.q<{ name: string; tickets_per_sale: number }>(
    "SELECT name,tickets_per_sale FROM events WHERE id=?",
    c.user.event_id,
  );
  return `<details class="card prose prose-invert"><summary>How does ticketing work?</summary>
<p>Everyone who attends ${e(event.name)} needs their own account and their own ticket. Sign up with your legal name and birthday as shown on your government ID; only gate staff and event leadership see them.</p>
<ul><li>You can buy up to ${event.tickets_per_sale} tickets at a time and transfer extras to other people by email address. They create an account and accept the transfer.</li>
<li>A printed QR code from your account will not work for someone else. Transfer the ticket instead.</li>
<li>Tickets are non-refundable, and may not be resold above face value.</li>
<li>Reserved tickets are set aside for you and expire on a set date. A transferable one still has to be bought by whoever receives it.</li>
<li>Each child aged 12 or under needs a child ticket and an accompanying parent or guardian. Ages 13 to 17 need an adult ticket in the account of the adult bringing them.</li></ul>
<p>Missing a reserved ticket? <a href="mailto:${e(c.config.MAIL_FROM)}">Contact us</a>.</p></details>`;
}
function label(t: Ticket) {
  return `${e(t.name)} (#${t.id})${t.addon ? " · Add-on" : ""}`;
}
export const transferInput =
  "Choose tickets and enter another attendee’s email address.";
/** Tickets this person may send to someone else right now. */
export function transferable(
  q: Query,
  now: string,
  event: number,
  user: number,
) {
  return q<Ticket>(
    inventory +
      " SELECT * FROM inventory WHERE user_id=? AND can_send AND pending=0 ORDER BY kind,id",
    now,
    event,
    user,
  );
}
/**
 * Offer tickets to an email address. Returns null when the input is invalid, and no rows
 * when a ticket is no longer eligible.
 */
export async function sendTransfer(
  q: Query,
  now: string,
  user: { id: number; email: string; event_id: number },
  recipient: string,
  items: { kind: string; id: number }[],
) {
  const email = recipient.trim().toLowerCase();
  if (
    !items.length ||
    items.length > 100 ||
    items.some(
      (i) =>
        !["purchasedTicket", "reservedTicket"].includes(i.kind) ||
        !Number.isSafeInteger(i.id) ||
        i.id < 1,
    ) ||
    email === user.email.toLowerCase() ||
    email.length > 255 ||
    !/^\S+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.split("@").length !== 2
  )
    return null;
  return q<{ id: number }>(
    inventory +
      `, selected AS (SELECT DISTINCT value->>'$.kind' kind,value->>'$.id' id FROM json_each(?))
 INSERT INTO ticket_transfers(sender_user_id,recipient_email,recipient_user_id,created_at,items_json)
 SELECT ?,?,(SELECT id FROM users WHERE email=? AND deleted_at IS NULL),?,?
 WHERE (SELECT count(*) FROM inventory JOIN selected USING(kind,id) WHERE user_id=? AND can_send AND pending=0)=?
 RETURNING id`,
    now,
    user.event_id,
    JSON.stringify(items),
    user.id,
    email,
    email,
    now,
    JSON.stringify(items),
    user.id,
    items.length,
  );
}

async function changeTransfer(c: Context) {
  const { user, q, now, form } = c;
  const action = form.get("action");
  const id = Number(form.get("id"));
  if (action !== "send" && (!Number.isSafeInteger(id) || id < 1))
    return error(c, "Invalid transfer.");
  let changed;
  if (action === "send") {
    if (user.ticketing === "simple")
      return error(c, "Ticket transfers are not offered for this site.", 403);
    const items = ["purchased", "reserved"].flatMap((key) =>
      form.getAll(key).map((id) => ({ kind: key + "Ticket", id: Number(id) })),
    );
    changed = await sendTransfer(
      q,
      now,
      user,
      form.get("recipient_email") ?? "",
      items,
    );
    if (!changed) return error(c, transferInput);
  } else if (action === "accept") {
    // Require every item to still qualify. A stale item invalidates the entire transfer.
    changed = await q(
      inventory +
        `
 UPDATE ticket_transfers AS x SET completed=1,recipient_user_id=?,recipient_email=?,accepted_at=?
 WHERE x.id=? AND completed=0 AND sender_user_id<>?
 AND (recipient_user_id=? OR (recipient_user_id IS NULL AND recipient_email=?))
 AND EXISTS(SELECT 1 FROM ticket_transfer_items WHERE ticket_transfer_id=x.id)
 AND NOT EXISTS(SELECT 1 FROM ticket_transfer_items i LEFT JOIN inventory p
 ON p.kind=i.ticket_type AND p.id=i.ticket_id AND p.user_id=x.sender_user_id AND p.can_send AND p.pending=1
 WHERE i.ticket_transfer_id=x.id AND (p.id IS NULL OR (coalesce(p.waiver,'')<>'' AND NOT EXISTS(
 SELECT 1 FROM signed_waivers w WHERE w.event_id=p.event_id AND w.user_id=? AND w.content=p.waiver))))
 RETURNING id`,
      now,
      user.event_id,
      user.id,
      user.email,
      now,
      id,
      user.id,
      user.id,
      user.email,
      user.id,
    );
  } else if (action === "cancel") {
    changed = await q(
      `DELETE FROM ticket_transfers WHERE id=? AND sender_user_id=? AND completed=0
 AND EXISTS(SELECT 1 FROM ticket_transfer_items i JOIN profile_tickets p ON p.id=i.ticket_id AND p.kind=i.ticket_type
 WHERE i.ticket_transfer_id=ticket_transfers.id AND p.event_id=?) RETURNING id`,
      id,
      user.id,
      user.event_id,
    );
  } else return error(c, "Unknown transfer action.");
  return changed.length
    ? c.redirect(transfers)
    : error(
        c,
        "Transfer unavailable. Check ticket eligibility and sign any required waiver.",
        409,
      );
}

async function transferList(c: Context, event: Event) {
  const { user, q, now } = c;
  const rows = await q<{
    id: number;
    sender_user_id: number;
    recipient_email: string;
    completed: number;
    created_at: string;
    items: string;
  }>(
    `
 SELECT x.id,x.sender_user_id,x.recipient_email,x.completed,x.created_at,
 group_concat(p.name||' (#'||p.id||')'||CASE WHEN p.kind='reservedTicket' THEN ' reserved' ELSE '' END,', ') items
 FROM ticket_transfers x JOIN ticket_transfer_items i ON i.ticket_transfer_id=x.id
 JOIN profile_tickets p ON p.kind=i.ticket_type AND p.id=i.ticket_id
 WHERE p.event_id=? AND (x.sender_user_id=? OR x.recipient_user_id=? OR (x.recipient_user_id IS NULL AND x.recipient_email=?))
 GROUP BY x.id ORDER BY x.completed,x.id DESC`,
    user.event_id,
    user.id,
    user.id,
    user.email,
  );
  const open =
    event.active && !event.lockdown && event.end_date > now.slice(0, 10);
  let body = "";
  if (open) {
    const options = await transferable(q, now, user.event_id, user.id);
    const params = new URL(c.req.url).searchParams;
    if (user.ticketing === "simple")
      body += "<p>Ticket transfers are not offered for this site.</p>";
    else if (options.length && user.ticketing === "ticketbrew")
      body +=
        '<p><a class="button" href="/tickets/transfer">Start a new Ticket Transfer</a></p>';
    else if (options.length)
      body += `<form class="card" method="post"><h2>Start a new Ticket Transfer</h2>
 <label>Recipient email <input type="email" required maxlength="255" name="recipient_email"></label>
 <fieldset><legend>Choose tickets</legend>${options
   .map((t) => {
     const key = t.kind === "purchasedTicket" ? "purchased" : "reserved";
     return `<label><input type="checkbox" name="${key}" value="${t.id}" ${params.get(key) === String(t.id) ? "checked" : ""}> ${label(t)} · ${key}</label>`;
   })
   .join(
     "",
   )}</fieldset><p><strong>Ticket transfers cannot be undone once accepted.</strong> Check the email carefully. If you are selling a ticket to a stranger, receive payment before sending it. You can cancel until they accept.</p>
 <button name="action" value="send">Send transfer</button></form>`;
  } else body += "<p>Transfers are closed for this event.</p>";
  return page(
    c,
    body +
      table(
        "Ticket Transfers",
        ["Tickets", "Sent To", "Date", "Status", "Actions"],
        rows.map((x) => {
          const sent = x.sender_user_id === user.id;
          const action = sent ? "cancel" : "accept";
          const button = `<form method="post"><input type="hidden" name="id" value="${x.id}"><button name="action" value="${action}">${sent ? "Cancel" : "Accept"}</button></form>`;
          return [
            e(x.items),
            sent ? e(x.recipient_email) : "You",
            when(x.created_at),
            x.completed
              ? "Completed"
              : event.end_date <= now.slice(0, 10)
                ? "Expired"
                : "Pending",
            x.completed || !open
              ? ""
              : !sent && event.waiver && !event.signed
                ? `<a href="${waivers}">Sign waiver to accept</a>`
                : button,
          ];
        }),
      ),
  );
}

type Account = {
  name: string | null;
  preferred_name: string | null;
  birthday: string | null;
  email: string;
  created_at: string | null;
};
async function details(c: Context) {
  return (
    await c.q<Account>(
      "SELECT name,preferred_name,birthday,email,created_at FROM users WHERE id=?",
      c.user.id,
    )
  )[0];
}
async function accountPage(c: Context, event: Event) {
  const { user, q, form } = c;
  const info = await details(c);
  if (c.req.method === "POST") {
    if (event.lockdown) return error(c, "Account changes are locked.", 403);
    if (form.get("action") === "delete") {
      if (form.get("confirm") !== user.email)
        return error(c, "Enter your email address to confirm deletion.");
      await q("UPDATE users SET deleted_at=? WHERE id=?", c.now, user.id);

      return c.redirect("/login");
    }
    if (form.get("action") !== "save")
      return error(c, "Unknown account action.");
    const preferred = form.get("preferred_name")?.trim() ?? "";
    const name = info.name || form.get("name")?.trim();
    if (!name || name.length > 255 || preferred.length > 255)
      return error(
        c,
        "Enter a legal name and keep each name within 255 characters.",
      );
    await q(
      "UPDATE users SET preferred_name=nullif(?,''),name=coalesce(nullif(name,''),?) WHERE id=?",
      preferred,
      name,
      user.id,
    );
    return c.redirect(account);
  }
  return page(
    c,
    `<section class="card"><details><summary>Click to view legal name and birthday</summary><p>${e(info.name)} · ${e(info.birthday)}</p></details>
 <p>Preferred name · ${e(info.preferred_name || "None")}</p><p>Email · ${e(info.email)}</p><p>Account created · ${when(info.created_at)}</p>
 <p>Contact ${e(c.config.MAIL_FROM)} for legal name or birthday corrections.</p></section>
 ${
   event.lockdown
     ? "<p>Account changes are locked for this event.</p>"
     : `<form method="post" class="card"><h2>Edit Account Details</h2>
 ${info.name ? "" : '<label>Legal name (cannot be changed later) <input required name="name" maxlength="255"></label>'}
 <label>Preferred name <input name="preferred_name" maxlength="255" value="${e(info.preferred_name)}"></label>
 <button name="action" value="save">Save changes</button>
 <p><a href="/password">Change password</a> · <a href="/email">Change email</a></p></form>`
 }
 <section class="card"><h2>Privacy</h2><a href="/privacy-policy">Privacy policy</a> · <a href="/profile/account.json" download>Download my data</a>
 ${event.lockdown ? "" : `<details><summary>Delete Account</summary><form method="post"><p>This cannot be undone. You will lose access to all your tickets.</p><label>Confirm your email <input type="email" required name="confirm"></label><button name="action" value="delete">Delete Account</button></form></details>`}</section>`,
  );
}

type Signed = {
  id: number;
  event: string;
  title: string;
  signature: string;
  content: string;
  signed_at: string;
};
async function signed(c: Context) {
  return c.q<Signed>(
    `SELECT w.id,e.name event,w.title,w.signature,w.content,w.signed_at FROM signed_waivers w JOIN events e ON w.event_id=e.id WHERE w.user_id=? ORDER BY w.signed_at DESC`,
    c.user.id,
  );
}
async function waiverPage(c: Context, event: Event) {
  const { user, q, form } = c;
  const info = await details(c);
  const version = bytesToHex(sha256(utf8ToBytes(event.waiver ?? "")));
  const normalize = (s: string) => s.trim().replace(/\s+/g, " ");
  if (c.req.method === "POST") {
    const signature = normalize(form.get("signature") ?? "");
    if (
      !signature ||
      signature.toLowerCase() !== normalize(info.name ?? "").toLowerCase()
    )
      return error(
        c,
        "Sign with your full legal name as listed in Account Details.",
      );
    if (
      !event.waiver ||
      event.signed ||
      !event.active ||
      event.end_date <= c.now.slice(0, 10) ||
      event.lockdown ||
      form.get("version") !== version
    )
      return error(
        c,
        "Waiver unavailable or changed. Review the current waiver before signing.",
        409,
      );
    const rows = await q(
      `INSERT INTO signed_waivers(event_id,user_id,title,signature,content,signed_at)
 SELECT id,?,coalesce(nullif(waiver_title,''),name||' waiver'),?,waiver,? FROM events WHERE id=? AND waiver=?
 AND NOT EXISTS(SELECT 1 FROM signed_waivers WHERE event_id=events.id AND user_id=? AND content=events.waiver) RETURNING id`,
      user.id,
      signature,
      c.now,
      user.event_id,
      event.waiver,
      user.id,
    );
    return rows.length
      ? c.redirect(form.get("next") === "buy" ? "/tickets/buy" : waivers)
      : error(c, "Waiver changed or already signed.", 409);
  }
  const records = await signed(c);
  if (c.path !== waivers) {
    const w = records.find((w) => c.path === `${waivers}/${w.id}.txt`);
    return w
      ? download(
          c,
          `waiver-${w.id}.txt`,
          `${w.event} — ${w.title}\n\n${w.content ?? ""}\n\nSigned by ${w.signature ?? ""} on ${w.signed_at} UTC`,
        )
      : error(c, "Waiver not found.", 404);
  }
  let body = "";
  if (
    event.waiver &&
    !event.signed &&
    event.active &&
    !event.lockdown &&
    event.end_date > c.now.slice(0, 10)
  ) {
    body = `<section class="card"><h2>${e(event.name)} waiver</h2><div class="prose">${richText(event.waiver)}</div>
 ${
   info.name
     ? `<form method="post"><input type="hidden" name="version" value="${version}">
 <p>I agree to the terms of this waiver and understand I am signing it electronically.</p>
 <label>Full legal name as listed in your profile <input required name="signature" maxlength="255"></label><button>Sign Waiver</button></form>`
     : `<a href="${account}">Add your legal name to sign</a>`
 }</section>`;
  }
  return page(
    c,
    body +
      table(
        "Signed Waivers",
        ["Event", "Waiver", "Signed", "Details"],
        records.map((w) => [
          e(w.event),
          e(w.title),
          when(w.signed_at),
          `<details><summary>View</summary>${richText(w.content)}<p>${e(w.signature)}</p><a href="${waivers}/${w.id}.txt" download>Download waiver</a></details>`,
        ]),
      ),
  );
}

type Order = {
  id: number;
  event: string;
  created_at: string;
  total: number;
  tax: number;
  fees: number;
  refunded: number;
  items: string | null;
};
async function orderHistory(c: Context) {
  return c.q<Order>(
    `SELECT o.id,e.name event,o.created_at,o.total,o.tax,o.fees,o.refunded,
 group_concat(coalesce(ci.name,t.name)||' (#'||p.id||')  $'||printf('%.2f',ot.price),char(10)) items
 FROM orders o JOIN events e ON e.id=o.event_id LEFT JOIN order_tickets ot ON ot.order_id=o.id
 LEFT JOIN purchased_tickets p ON p.id=ot.ticket_id LEFT JOIN ticket_types t ON t.id=p.ticket_type_id
 LEFT JOIN cart_items ci ON ci.id=p.cart_item_id WHERE o.user_id=? GROUP BY o.id ORDER BY o.created_at DESC`,
    c.user.id,
  );
}
function receipt(o: Order) {
  return [
    o.event,
    "Order #" + o.id,
    o.created_at + " UTC",
    o.refunded ? "Refunded" : "Complete",
    o.items,
    "Tax " + money(o.tax),
    "Fees " + money(o.fees),
    "Total " + money(o.total),
  ].join("\n");
}
async function orderPage(c: Context) {
  const rows = await orderHistory(c);
  if (c.path !== orders) {
    const order = rows.find((o) => c.path === `${orders}/${o.id}.txt`);
    return order
      ? download(c, `order-${order.id}.txt`, receipt(order))
      : error(c, "Order not found.", 404);
  }
  return page(
    c,
    table(
      "Your Orders",
      ["Order", "Event", "Date", "Status", "Total", "Receipt"],
      rows.map((o) => [
        "#" + o.id,
        e(o.event),
        when(o.created_at),
        o.refunded ? "Refunded" : "Complete",
        money(o.total),
        `<details><summary>Details</summary><p>${e(receipt(o)).replaceAll("\n", "<br>")}</p><a href="${orders}/${o.id}.txt" download>Download receipt</a></details>`,
      ]),
    ),
  );
}
async function exportData(c: Context) {
  const id = c.user.id;
  const data = {
    account: await details(c),
    orders: await orderHistory(c),
    waivers: await signed(c),
    tickets: await c.q(
      "SELECT kind,id,event_id,name,price,expiration_date FROM profile_tickets WHERE user_id=? AND valid",
      id,
    ),
    shifts: await c.q(
      "SELECT event_id,team,role,starts_at,ends_at FROM volunteer_shifts JOIN shift_signups ON shift_id=id WHERE user_id=?",
      id,
    ),
    transfers: await c.q(
      "SELECT id,recipient_email,completed,created_at,accepted_at FROM ticket_transfers WHERE sender_user_id=? OR recipient_user_id=? OR (recipient_user_id IS NULL AND recipient_email=?)",
      id,
      id,
      c.user.email,
    ),
  };
  return download(
    c,
    "profile.json",
    JSON.stringify(data, null, 2),
    "application/json",
  );
}
export async function profileAction(c: Context): Promise<Response> {
  const { path, req, q, user } = c;
  const post = req.method === "POST";
  if (
    !["GET", "HEAD", "POST"].includes(req.method) ||
    (post && ![account, transfers, waivers].includes(path))
  )
    return error(c, "Method not allowed.", 405);
  const [event] = await q<Event>(
    `SELECT name,active,end_date,waiver,(lockdown OR (SELECT lockdown FROM settings WHERE id=1)) lockdown,
 EXISTS(SELECT 1 FROM signed_waivers WHERE event_id=events.id AND user_id=? AND content=events.waiver) signed
 FROM events WHERE id=? AND deleted_at IS NULL`,
    user.id,
    user.event_id,
  );
  if (!event) return error(c, "Event not found.", 404);
  if (path === root || path.startsWith(root + "/tickets/"))
    return tickets(c, event);
  if (path === account) return accountPage(c, event);
  if (path === account + ".json") return exportData(c);
  if (path === transfers) {
    if (!post) return transferList(c, event);
    if (!event.active || event.lockdown || event.end_date <= c.now.slice(0, 10))
      return error(c, "Transfers are closed.", 403);
    return changeTransfer(c);
  }
  if (path === waivers || path.startsWith(waivers + "/"))
    return waiverPage(c, event);
  if (path === orders || path.startsWith(orders + "/")) return orderPage(c);
  if (path === root + "/shifts")
    return page(
      c,
      (await shifts(q, user.event_id, user.id)) +
        '<p><a href="/volunteer">Manage volunteer shifts</a></p>',
    );
  return error(c, "Page not found.", 404);
}
