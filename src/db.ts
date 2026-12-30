import { storedColumns, type Mode } from "./tickets/backend";
export type Query = <T>(
  sql: string,
  ...args: (string | number)[]
) => Promise<T[]>;
export type Attendee = {
  /** Who sells tickets right now. */
  ticketing: Mode;
  stripe_saved: number;
  email: string;
  user_id: number;
  id: number;
  admin: number;
  gate: number;
  role: string;
  unread: number;
  global_lock: number;
  banner: string;
  event_id: number;
  pending: number;
};
export async function attendee(
  query: Query,
  hash: string,
  defaultId: string,
  now: string,
) {
  return (
    await query<Attendee>(
      `SELECT u.email,u.id,u.admin,u.gate,u.role,s.user_id,
 (SELECT count(*) FROM notifications WHERE user_id=u.id AND read_at IS NULL) unread,
 settings.lockdown global_lock,settings.banner,${storedColumns},coalesce(s.active_event_id,cast(? as integer)) event_id,
 EXISTS(SELECT 1 FROM ticket_transfers WHERE completed=0 AND (recipient_user_id=u.id OR recipient_email=u.email)) pending
 FROM settings CROSS JOIN sessions s JOIN users u ON u.id=s.user_id WHERE u.deleted_at IS NULL AND token_hash=? AND expires_at>?
 AND NOT EXISTS(SELECT 1 FROM bans WHERE user_id=u.id AND lifted_at IS NULL AND (expired_at IS NULL OR expired_at>?))`,
      defaultId,
      hash,
      now,
      now,
    )
  )[0];
}

export type EventInfo = {
  name: string;
  location: string | null;
  start_date: string;
  end_date: string;
  active: number;
  tickets_locked: number;
  lockdown: number;
  timezone?: string;
  voting_enabled: number;
  title: string | null;
  content: string | null;
};
export type Ticket = {
  name: string;
  description: string | null;
  price: number;
  addon: number;
  expiration_date?: string | null;
};
export async function eventPage(
  query: Query,
  user: Attendee,
  home: boolean,
  now: string,
) {
  const [event] = await query<EventInfo>(
    `SELECT e.*,p.title,p.content FROM events e LEFT JOIN page_contents p
 ON p.event_id=e.id AND p.page=? WHERE e.id=? AND e.deleted_at IS NULL`,
    "app-dashboard",
    user.event_id,
  );
  if (!event) return null;
  const ended = event.end_date <= now.slice(0, 10);
  const reserved =
    home && event.active && !ended
      ? await query<Ticket>(
          `SELECT t.name,t.description,t.price,t.addon,r.expiration_date
 FROM reserved_tickets r JOIN ticket_types t ON t.id=r.ticket_type_id
 WHERE r.user_id=? AND t.event_id=? AND t.deleted_at IS NULL
 AND (r.expiration_date>? OR (r.expiration_date IS NULL AND ? BETWEEN t.sale_start_date AND t.sale_end_date))
 AND NOT EXISTS(SELECT 1 FROM purchased_tickets WHERE reserved_ticket_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM ticket_transfer_items i JOIN ticket_transfers x ON x.id=i.ticket_transfer_id
 WHERE i.ticket_type=? AND i.ticket_id=r.id AND x.completed=0) ORDER BY r.id`,
          user.user_id,
          user.event_id,
          now,
          now,
          "reservedTicket",
        )
      : [];
  return { event, reserved };
}
