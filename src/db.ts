export type Query = <T>(
  sql: string,
  ...args: (string | number)[]
) => Promise<T[]>;
export type Attendee = {
  email: string;
  user_id: number;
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
      `SELECT u.email,s.user_id,coalesce(s.active_event_id,cast(? as integer)) event_id,
 EXISTS(SELECT 1 FROM ticket_transfers WHERE completed=0 AND (recipient_user_id=u.id OR recipient_email=u.email)) pending
 FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.deleted_at IS NULL AND token_hash=? AND expires_at>?`,
      defaultId,
      hash,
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
  purchase: boolean,
  now: string,
) {
  const [event] = await query<EventInfo>(
    `SELECT e.*,p.title,p.content FROM events e LEFT JOIN page_contents p
 ON p.event_id=e.id AND p.page=? WHERE e.id=? AND e.deleted_at IS NULL`,
    purchase ? "ticket-purchase" : "app-dashboard",
    user.event_id,
  );
  if (!event) return null;
  const ended = event.end_date <= now.slice(0, 10);
  const reserved =
    event.active && !ended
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
  const closed = ended || !event.active || !!event.tickets_locked;
  let general: Ticket[] = [];
  let next: string | undefined;
  if (purchase && !closed) {
    general = await query<Ticket>(
      `SELECT name,description,price,addon FROM ticket_types t
 WHERE event_id=? AND active=1 AND deleted_at IS NULL AND quantity>0
 AND ? BETWEEN sale_start_date AND sale_end_date
 AND quantity > (SELECT count(*) FROM purchased_tickets WHERE ticket_type_id=t.id AND deleted_at IS NULL)
 + coalesce((SELECT sum(quantity) FROM cart_items i JOIN carts c ON c.id=i.cart_id
 WHERE i.ticket_type_id=t.id AND c.expiration_date>?),0)
 ORDER BY addon,id`,
      user.event_id,
      now,
      now,
    );
    if (!general.length)
      next = (
        await query<{ sale_start_date: string }>(
          `SELECT sale_start_date FROM ticket_types
 WHERE event_id=? AND active=1 AND deleted_at IS NULL AND quantity>0 AND sale_start_date>=?
 ORDER BY sale_start_date LIMIT 1`,
          user.event_id,
          now,
        )
      )[0]?.sale_start_date;
  }
  return { event, reserved, general, closed, next };
}
