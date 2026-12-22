import type { Query, Attendee, Ticket } from "./db";
import { escape as e, links, type Item } from "./views";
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
export async function profile(
  query: Query,
  user: Attendee,
  path: string,
  reserved: Ticket[],
) {
  const { event_id: event, user_id: id } = user;
  let content = "";
  switch (path) {
    case "/profile": {
      const tickets = await query<{
        name: string;
        id: number;
        created_at: string | null;
        price: number;
      }>(
        `SELECT t.name,p.id,o.created_at,coalesce(ot.price,t.price) price FROM purchased_tickets p
 JOIN ticket_types t ON t.id=p.ticket_type_id LEFT JOIN order_tickets ot ON ot.ticket_id=p.id LEFT JOIN orders o ON o.id=ot.order_id AND o.event_id=t.event_id
 WHERE p.user_id=? AND t.event_id=? AND p.deleted_at IS NULL AND t.deleted_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM ticket_transfer_items i JOIN ticket_transfers x ON x.id=i.ticket_transfer_id
 WHERE i.ticket_type='purchasedTicket' AND i.ticket_id=p.id AND x.completed=0) ORDER BY p.id`,
        id,
        event,
      );
      content = table(
        "Your Purchased Tickets",
        ["Ticket", "Purchase Date", "Price"],
        tickets.map((t) => [
          e(t.name) + " (#" + e(t.id) + ")",
          when(t.created_at),
          money(t.price),
        ]),
      );
      if (reserved.length)
        content += table(
          "Your Reserved Tickets",
          ["Ticket", "Expires", "Price"],
          reserved.map((t) => [
            e(t.name),
            when(t.expiration_date),
            money(t.price),
          ]),
        );
      break;
    }
    case "/profile/account":
      content = `<section class="card"><h3>Email address</h3><p>${e(user.email)}</p></section>`;
      break;
    case "/profile/shifts":
      content = await shifts(query, event, id);
      break;
    case "/profile/transfers": {
      const rows = await query<{ id: number; completed: number }>(
        "SELECT id,completed FROM ticket_transfers WHERE recipient_user_id=? OR recipient_email=? ORDER BY id DESC",
        id,
        user.email,
      );
      content = table(
        "Received Ticket Transfers",
        ["Transfer", "Status"],
        rows.map((t) => ["#" + e(t.id), t.completed ? "Completed" : "Pending"]),
      );
      break;
    }
    case "/profile/orders": {
      const rows = await query<{
        id: number;
        created_at: string;
        total: number;
      }>(
        "SELECT id,created_at,total FROM orders WHERE user_id=? AND event_id=? ORDER BY created_at DESC",
        id,
        event,
      );
      content = table(
        "Your Orders",
        ["Order", "Date", "Total"],
        rows.map((o) => ["#" + e(o.id), when(o.created_at), money(o.total)]),
      );
      break;
    }
    case "/profile/waivers": {
      const rows = await query<{ title: string; signed_at: string }>(
        "SELECT title,signed_at FROM signed_waivers WHERE user_id=? AND event_id=?",
        id,
        event,
      );
      content = table(
        "Signed Waivers",
        ["Waiver", "Signed"],
        rows.map((w) => [e(w.title), when(w.signed_at)]),
      );
      break;
    }
  }
  return `<div class="profile"><nav aria-label="My Profile">${links(profilePages, path)}</nav><section>${content}</section></div>`;
}
