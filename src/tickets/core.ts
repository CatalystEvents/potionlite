// The ticket engine shared by every backend: what is on sale, holding inventory, and
// issuing tickets. The database is the only source of truth.
import type { Query } from "../db";

export type Backend = "simple" | "native" | "ticketbrew";
export type Buyer = { user_id: number; event_id: number };
export const stamp = (now: string, seconds: number) =>
  new Date(Date.parse(now.replace(" ", "T") + "Z") + seconds * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");

export type Offer = {
  id: number;
  reservation: number | null;
  name: string;
  description: string | null;
  price: number;
  addon: number;
  expiration_date: string | null;
  available: number;
};
export type Line = {
  id: number;
  reservation: number | null;
  price: number;
  name: string;
  quantity: number;
};
export type Cart = {
  id: number;
  event_id: number;
  user_id: number;
  status: string;
  stripe_checkout_id: string | null;
  checkout_url: string | null;
  checkout_started_at: string | null;
  backend: Backend | null;
  expiration_date: string;
  total: number;
  tax: number;
  fees: number;
  selection: string;
};
export const cents = (amount: number) => Math.round(amount * 100);

// A cart holds its tickets until it expires, or, once payment has started, until the
// service says it was paid or abandoned.
export const active = `(c.expiration_date>a.stamp AND c.status IN ('open','checkout')
  OR c.status='checkout' AND c.stripe_checkout_id IS NOT NULL)`;
// The same calculation runs inside the INSERT, so competing sales cannot both succeed.
export const catalog = `WITH args(uid,eid,stamp) AS (VALUES(?,?,?)),
 sale AS (
 SELECT ev.*,a.uid,a.stamp FROM events ev JOIN args a ON ev.id=a.eid
 WHERE ev.active=1 AND ev.tickets_locked=0 AND ev.lockdown=0
 AND ev.deleted_at IS NULL AND ev.end_date>date(a.stamp)
 AND NOT EXISTS(SELECT 1 FROM settings WHERE lockdown=1)
 ), stock AS (
 SELECT t.*,
 (SELECT count(*) FROM purchased_tickets p WHERE p.ticket_type_id=t.id AND p.deleted_at IS NULL) sold,
 (SELECT count(*) FROM purchased_tickets p WHERE p.ticket_type_id=t.id AND p.deleted_at IS NULL AND p.user_id=a.uid) owned,
 coalesce((SELECT sum(i.quantity) FROM cart_items i JOIN carts c ON c.id=i.cart_id
 WHERE i.ticket_type_id=t.id AND ${active}),0) held,
 a.uid,a.stamp,a.tickets_per_sale
 FROM ticket_types t JOIN sale a ON a.id=t.event_id
 WHERE t.deleted_at IS NULL AND t.price>=0
 ), offers AS (
 SELECT id,NULL reservation,name,price,description,addon,NULL expiration_date,
 min(CASE WHEN quantity>0 THEN quantity-sold-held ELSE 0 END,tickets_per_sale,
  CASE WHEN max_per_user>0 THEN max_per_user-owned ELSE tickets_per_sale END) available
 FROM stock WHERE active=1 AND stamp BETWEEN sale_start_date AND sale_end_date
 UNION ALL
 SELECT a.id,r.id,a.name,a.price,a.description,a.addon,r.expiration_date,1
 FROM stock a JOIN reserved_tickets r ON r.ticket_type_id=a.id AND r.user_id=a.uid
 WHERE (r.expiration_date>a.stamp OR (r.expiration_date IS NULL AND a.stamp BETWEEN a.sale_start_date AND a.sale_end_date))
 AND (a.max_per_user=0 OR a.owned<a.max_per_user)
 AND NOT EXISTS(SELECT 1 FROM purchased_tickets WHERE reserved_ticket_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM ticket_transfer_items i JOIN ticket_transfers x ON x.id=i.ticket_transfer_id
 WHERE i.ticket_type='reservedTicket' AND i.ticket_id=r.id AND x.completed=0)
 AND NOT EXISTS(SELECT 1 FROM cart_items i JOIN carts c ON c.id=i.cart_id WHERE i.reserved_ticket_id=r.id AND ${active})
 )`;
export const waiverSigned = `(coalesce(s.waiver,'')='' OR EXISTS(
 SELECT 1 FROM signed_waivers w WHERE w.event_id=s.id AND w.user_id=s.uid AND w.content=s.waiver))`;

export class Refused extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export const refuse = (status: number, message: string): never => {
  throw new Refused(status, message);
};
export const int = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : refuse(422, "A whole number is required.");
export const text = (value: unknown, max = 255) =>
  typeof value === "string" && value && value.length <= max
    ? value
    : refuse(422, "A text value is missing or too long.");

export type Sale = {
  name: string;
  open: number;
  waiver: string | null;
  signed: number;
};
export async function sale(q: Query, event: number, user: number, now: string) {
  const [row] = await q<Sale>(
    `SELECT e.name,e.waiver,
 (e.active=1 AND e.tickets_locked=0 AND e.lockdown=0 AND e.end_date>date(?)
  AND NOT EXISTS(SELECT 1 FROM settings WHERE lockdown=1)) open,
 (coalesce(e.waiver,'')='' OR EXISTS(SELECT 1 FROM signed_waivers w WHERE w.event_id=e.id AND w.user_id=? AND w.content=e.waiver)) signed
 FROM events e WHERE e.id=? AND e.deleted_at IS NULL`,
    now,
    user,
    event,
  );
  return row;
}

/** The person's open or unfinished cart, from any backend. */
export async function currentCart(q: Query, user: number, now: string) {
  const [cart] = await q<Cart>(
    `SELECT c.* FROM carts c,(SELECT ? stamp) a WHERE c.user_id=? AND ${active} ORDER BY c.id DESC LIMIT 1`,
    now,
    user,
  );
  return cart;
}

export function offers(q: Query, who: Buyer, now: string) {
  return q<Offer>(
    catalog +
      " SELECT * FROM offers WHERE available>0 ORDER BY addon,id,reservation",
    who.user_id,
    who.event_id,
    now,
  );
}

/** When general sale next opens, if it has not yet. */
export async function nextSale(q: Query, event: number, now: string) {
  const [next] = await q<{ sale_start_date: string }>(
    `SELECT sale_start_date FROM ticket_types WHERE event_id=? AND active=1 AND deleted_at IS NULL
 AND quantity>0 AND sale_start_date>? ORDER BY sale_start_date LIMIT 1`,
    event,
    now,
  );
  return next?.sale_start_date ?? null;
}

/** Turn requested quantities into priced lines, refusing anything not on offer. */
export function pickLines(available: Offer[], items: unknown): Line[] {
  if (!Array.isArray(items) || !items.length || items.length > 98)
    return refuse(422, "Choose at least one ticket.");
  const seen = new Set<string>();
  return items.map((item: any) => {
    const id = int(item?.id),
      reservation = item?.reservation == null ? null : int(item.reservation),
      quantity = int(item?.quantity);
    const key = id + ":" + reservation;
    const offer = available.find(
      (o) => o.id === id && o.reservation === reservation,
    );
    if (seen.has(key) || !offer || quantity < 1 || quantity > offer.available)
      return refuse(
        409,
        "Those tickets are no longer available in that quantity.",
      );
    seen.add(key);
    return { id, reservation, quantity, name: offer.name, price: offer.price };
  });
}
export const subtotal = (lines: Line[]) =>
  lines.reduce((n, l) => n + cents(l.price) * l.quantity, 0);

/** Hold the lines in a new cart. Limits and inventory are rechecked inside the insert. */
export async function insertCart(
  q: Query,
  who: Buyer,
  now: string,
  lines: Line[],
  tax: number,
  fees: number,
  backend: Backend,
): Promise<Cart> {
  const [held] = await q<{ id: number }>(
    catalog +
      `, basket(selection) AS (VALUES(?)),
 requested AS (SELECT value->>'$.id' id,value->>'$.reservation' reservation,value->>'$.quantity' amount,
 value->>'$.price' price,value->>'$.name' name FROM basket,json_each(selection))
 INSERT INTO carts(user_id,event_id,created_at,expiration_date,selection,total,tax,fees,backend)
 SELECT uid,id,stamp,datetime(stamp,'+10 minutes'),selection,?,?,?,? FROM sale s,basket
 WHERE ${waiverSigned} AND NOT EXISTS(SELECT 1 FROM carts c,args a WHERE c.user_id=a.uid AND ${active})
 AND coalesce((SELECT sum(amount) FROM requested WHERE reservation IS NULL),0)<=s.tickets_per_sale
 AND NOT EXISTS(SELECT 1 FROM requested r LEFT JOIN offers o ON o.id=r.id AND o.reservation IS r.reservation
 WHERE o.id IS NULL OR r.amount>o.available OR r.price<>o.price)
 AND NOT EXISTS(SELECT 1 FROM requested r JOIN stock t ON t.id=r.id
 GROUP BY r.id HAVING t.max_per_user>0 AND sum(r.amount)+t.owned>t.max_per_user
 OR sum(CASE WHEN r.reservation IS NULL THEN r.amount ELSE 0 END)>0
 AND sum(CASE WHEN r.reservation IS NULL THEN r.amount ELSE 0 END)+t.sold+t.held>t.quantity)
 RETURNING id`,
    who.user_id,
    who.event_id,
    now,
    JSON.stringify(lines),
    (subtotal(lines) + tax + fees) / 100,
    tax / 100,
    fees / 100,
    backend,
  );
  if (!held)
    return refuse(
      409,
      "Those tickets could not be held. Check the limits, or finish your other checkout.",
    );
  const [cart] = await q<Cart>("SELECT * FROM carts WHERE id=?", held.id);
  return cart;
}

/** Give up a hold. A cart with a payment session needs that session's ID, proving it was closed. */
export async function releaseCart(
  q: Query,
  now: string,
  cart: number,
  session = "",
) {
  await q(
    `UPDATE carts SET status='expired',expiration_date=?,checkout_url=NULL
 WHERE id=? AND status IN ('open','checkout') AND coalesce(stripe_checkout_id,'')=?`,
    now,
    cart,
    session,
  );
}

/** Issue the tickets for a paid or free cart. Safe to repeat. */
export async function completeCart(
  q: Query,
  now: string,
  paidBy: { cart: number; paid: number; session: string; intent: string },
  /** A free cart starts no payment, so the caller must show it belongs to the buyer. */
  freeFor?: () => Promise<number>,
) {
  const { cart, paid, session, intent } = paidBy;
  const existing = () =>
    q<{ id: number; stripe_checkout_id: string | null }>(
      "SELECT id,stripe_checkout_id FROM orders WHERE cart_id=?",
      cart,
    );
  let [order] = await existing();
  if (!order) {
    const [row] = await q<Cart>("SELECT * FROM carts WHERE id=?", cart);
    if (!row) return refuse(404, "Cart not found.");
    if (paid !== cents(row.total) || session !== (row.stripe_checkout_id ?? ""))
      return refuse(409, "The payment does not match this cart.");
    if (!session) {
      const user = await freeFor?.();
      if (paid !== 0 || user !== row.user_id || row.expiration_date <= now)
        return refuse(409, "These tickets are no longer held.");
    }
    await q(
      `INSERT OR IGNORE INTO orders(user_id,event_id,created_at,total,cart_id,stripe_checkout_id,stripe_payment_intent_id,tax,fees)
 SELECT user_id,event_id,?,total,id,stripe_checkout_id,nullif(?,''),tax,fees FROM carts
 WHERE id=? AND (status IN ('open','checkout') OR status='expired' AND stripe_checkout_id IS NOT NULL)`,
      now,
      intent,
      cart,
    );
    [order] = await existing();
    if (!order) return refuse(409, "These tickets are no longer held.");
  } else if ((order.stripe_checkout_id ?? "") !== session)
    return refuse(409, "This cart was completed by a different payment.");
  return order.id;
}
