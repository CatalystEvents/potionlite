ALTER TABLE users ADD COLUMN preferred_name TEXT;
ALTER TABLE signed_waivers ADD COLUMN content TEXT;
ALTER TABLE ticket_transfers ADD COLUMN created_at TEXT;
ALTER TABLE ticket_transfers ADD COLUMN accepted_at TEXT;
ALTER TABLE ticket_transfers ADD COLUMN items_json TEXT;
CREATE INDEX transfer_items_by_transfer ON ticket_transfer_items(ticket_transfer_id);
CREATE INDEX transfer_sender ON ticket_transfers(sender_user_id);

-- Normalize both kinds of ticket for ownership and transfer checks.
CREATE VIEW profile_tickets AS
 SELECT 'purchasedTicket' kind,p.id,p.user_id,t.event_id,t.name,t.addon,t.transferable,
 p.code,o.created_at,coalesce(ot.price,t.price) price,NULL expiration_date,
 NULL sale_start_date,NULL sale_end_date,
 (p.deleted_at IS NULL AND t.deleted_at IS NULL AND coalesce(o.refunded,0)=0) valid
 FROM purchased_tickets p JOIN ticket_types t ON t.id=p.ticket_type_id
 LEFT JOIN order_tickets ot ON ot.ticket_id=p.id LEFT JOIN orders o ON o.id=ot.order_id
 UNION ALL
 SELECT 'reservedTicket',r.id,r.user_id,t.event_id,t.name,t.addon,t.transferable,
 NULL,NULL,t.price,r.expiration_date,t.sale_start_date,t.sale_end_date,
 (t.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM purchased_tickets WHERE reserved_ticket_id=r.id))
 FROM reserved_tickets r JOIN ticket_types t ON t.id=r.ticket_type_id;

-- Older imports have no sender. Infer one only for pending transfers with a single owner.
UPDATE ticket_transfers SET sender_user_id=(
 SELECT CASE WHEN count(DISTINCT p.user_id)=1 THEN min(p.user_id) END FROM ticket_transfer_items i JOIN profile_tickets p
 ON p.kind=i.ticket_type AND p.id=i.ticket_id WHERE i.ticket_transfer_id=ticket_transfers.id
) WHERE completed=0 AND sender_user_id IS NULL;

-- Keep each operation a single SQLite statement, including the associated item writes.
CREATE TRIGGER profile_send AFTER INSERT ON ticket_transfers
WHEN NEW.items_json IS NOT NULL AND NEW.completed=0
BEGIN
 INSERT INTO ticket_transfer_items(ticket_transfer_id,ticket_type,ticket_id)
 SELECT NEW.id,json_extract(value,'$.kind'),json_extract(value,'$.id') FROM json_each(NEW.items_json);
 INSERT INTO notifications(user_id,title,body,created_at)
 SELECT NEW.recipient_user_id,'Ticket transfer received','Open Ticket Transfers to review your tickets.',NEW.created_at
 WHERE NEW.recipient_user_id IS NOT NULL;
END;

CREATE TRIGGER profile_accept AFTER UPDATE OF completed ON ticket_transfers
WHEN OLD.completed=0 AND NEW.completed=1 AND NEW.accepted_at IS NOT NULL
BEGIN
 UPDATE purchased_tickets SET user_id=NEW.recipient_user_id,code=lower(hex(randomblob(16)))
 WHERE id IN (SELECT ticket_id FROM ticket_transfer_items WHERE ticket_transfer_id=NEW.id AND ticket_type='purchasedTicket');
 UPDATE reserved_tickets SET user_id=NEW.recipient_user_id,email=NEW.recipient_email
 WHERE id IN (SELECT ticket_id FROM ticket_transfer_items WHERE ticket_transfer_id=NEW.id AND ticket_type='reservedTicket');
 INSERT INTO notifications(user_id,title,body,created_at)
 VALUES(NEW.sender_user_id,'Ticket transfer accepted','The recipient accepted your ticket transfer.',NEW.accepted_at);
END;

CREATE TRIGGER profile_cancel BEFORE DELETE ON ticket_transfers WHEN OLD.completed=0
BEGIN
 DELETE FROM ticket_transfer_items WHERE ticket_transfer_id=OLD.id;
END;
