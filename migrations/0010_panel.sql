ALTER TABLE events ADD COLUMN waiver_title TEXT;
ALTER TABLE events ADD COLUMN signups_start TEXT;
ALTER TABLE events ADD COLUMN signups_end TEXT;
ALTER TABLE events ADD COLUMN volunteer_base_date TEXT;
ALTER TABLE audit_log ADD COLUMN changes TEXT;
CREATE INDEX audit_record ON audit_log(record_id);
CREATE INDEX audit_actor ON audit_log(actor);
CREATE INDEX orders_event ON orders(event_id,created_at);
CREATE INDEX orders_user ON orders(user_id);
CREATE INDEX order_items ON order_tickets(order_id);

-- Outbound mail follows the same transaction as the change it describes.
CREATE TABLE mail_queue(
 id INTEGER PRIMARY KEY,email TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER mail_notice AFTER INSERT ON notifications BEGIN
 INSERT INTO mail_queue(email,subject,body,created_at)
 SELECT email,NEW.title,NEW.body,NEW.created_at FROM users WHERE id=NEW.user_id AND deleted_at IS NULL;
END;
CREATE TRIGGER mail_transfer AFTER INSERT ON ticket_transfers
WHEN NEW.items_json IS NOT NULL AND NEW.completed=0 AND NEW.recipient_user_id IS NULL BEGIN
 INSERT INTO mail_queue(email,subject,body,created_at) VALUES(NEW.recipient_email,'Ticket transfer received',
 'Create an account with this email address, then open Ticket Transfers to review your tickets.',NEW.created_at);
END;

-- Moving the volunteering base date moves the whole schedule with it.
CREATE TRIGGER move_schedule AFTER UPDATE OF volunteer_base_date ON events
WHEN OLD.volunteer_base_date<>NEW.volunteer_base_date BEGIN
 UPDATE volunteer_shifts SET
 starts_at=datetime(starts_at,(julianday(NEW.volunteer_base_date)-julianday(OLD.volunteer_base_date))||' days'),
 ends_at=datetime(ends_at,(julianday(NEW.volunteer_base_date)-julianday(OLD.volunteer_base_date))||' days')
 WHERE event_id=NEW.id;
END;

-- Free reservations need no checkout, so issue their tickets immediately.
CREATE TRIGGER free_reservation AFTER INSERT ON reserved_tickets WHEN NEW.user_id IS NOT NULL BEGIN
 INSERT INTO purchased_tickets(ticket_type_id,user_id,reserved_ticket_id)
 SELECT t.id,NEW.user_id,NEW.id FROM ticket_types t WHERE t.id=NEW.ticket_type_id AND t.price=0 AND t.deleted_at IS NULL
 AND (NEW.expiration_date>datetime('now') OR NEW.expiration_date IS NULL AND datetime('now') BETWEEN t.sale_start_date AND t.sale_end_date)
 AND NOT EXISTS(SELECT 1 FROM purchased_tickets WHERE reserved_ticket_id=NEW.id);
END;
CREATE TRIGGER free_reservation_claimed AFTER UPDATE OF user_id ON reserved_tickets
WHEN NEW.user_id IS NOT NULL AND OLD.user_id IS NULL BEGIN
 INSERT INTO purchased_tickets(ticket_type_id,user_id,reserved_ticket_id)
 SELECT t.id,NEW.user_id,NEW.id FROM ticket_types t WHERE t.id=NEW.ticket_type_id AND t.price=0 AND t.deleted_at IS NULL
 AND (NEW.expiration_date>datetime('now') OR NEW.expiration_date IS NULL AND datetime('now') BETWEEN t.sale_start_date AND t.sale_end_date)
 AND NOT EXISTS(SELECT 1 FROM purchased_tickets WHERE reserved_ticket_id=NEW.id);
END;
-- Expired carts keep their line items after a reservation is withdrawn.
CREATE TRIGGER withdraw_reservation BEFORE DELETE ON reserved_tickets BEGIN
 UPDATE cart_items SET reserved_ticket_id=NULL WHERE reserved_ticket_id=OLD.id;
END;

CREATE TRIGGER refund_order AFTER UPDATE OF refunded ON orders WHEN NEW.refunded=1 AND OLD.refunded=0 BEGIN
 UPDATE purchased_tickets SET deleted_at=datetime('now')
 WHERE id IN (SELECT ticket_id FROM order_tickets WHERE order_id=NEW.id) AND deleted_at IS NULL;
 INSERT INTO notifications(user_id,title,body,created_at)
 SELECT NEW.user_id,'Your order has been refunded',printf('Your order for %s has been refunded. Total refunded: $%.2f. It may take a few days for the funds to appear in your account. Any tickets associated with this order have been voided.',name,NEW.total),datetime('now')
 FROM events WHERE id=NEW.event_id;
END;
