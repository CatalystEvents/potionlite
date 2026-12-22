CREATE TABLE gate_scans (
 id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events,
 user_id INTEGER NOT NULL REFERENCES users, wristband_number TEXT NOT NULL,
 created_at TEXT NOT NULL, operator_id INTEGER NOT NULL REFERENCES users,
 UNIQUE(event_id,wristband_number)
);
CREATE INDEX gate_latest ON gate_scans(event_id,user_id,id);
CREATE INDEX gate_history ON gate_scans(event_id,created_at,id);

CREATE TABLE gate_searches (
 id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events,
 operator_id INTEGER NOT NULL REFERENCES users, user_id INTEGER NOT NULL REFERENCES users,
 created_at TEXT NOT NULL, UNIQUE(event_id,operator_id,user_id)
);

CREATE VIEW gate_admissions AS
 SELECT p.id,p.user_id,t.event_id,t.name,t.transferable,p.code
 FROM purchased_tickets p JOIN ticket_types t ON t.id=p.ticket_type_id
 JOIN events e ON e.id=t.event_id
 WHERE p.deleted_at IS NULL AND t.deleted_at IS NULL AND e.deleted_at IS NULL
 AND e.active=1 AND t.addon=0
 AND NOT EXISTS (SELECT 1 FROM order_tickets ot JOIN orders o ON o.id=ot.order_id
                 WHERE ot.ticket_id=p.id AND o.refunded=1)
 AND NOT EXISTS (SELECT 1 FROM ticket_transfer_items i JOIN ticket_transfers x ON x.id=i.ticket_transfer_id
                 WHERE i.ticket_type='purchasedTicket' AND i.ticket_id=p.id AND x.completed=0);

-- Keep the ownership change, code rotation and transfer history in one statement.
CREATE TABLE gate_transfers (
 id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES purchased_tickets,
 sender_user_id INTEGER NOT NULL REFERENCES users, recipient_user_id INTEGER NOT NULL REFERENCES users,
 operator_id INTEGER NOT NULL REFERENCES users, created_at TEXT NOT NULL
);
CREATE TRIGGER gate_transfer AFTER INSERT ON gate_transfers BEGIN
 UPDATE purchased_tickets SET user_id=NEW.recipient_user_id,code=lower(hex(randomblob(16)))
 WHERE id=NEW.ticket_id;
 INSERT INTO ticket_transfers(sender_user_id,recipient_user_id,recipient_email,completed,created_at)
 SELECT NEW.sender_user_id,id,email,1,NEW.created_at FROM users WHERE id=NEW.recipient_user_id;
 INSERT INTO ticket_transfer_items(ticket_transfer_id,ticket_type,ticket_id)
 VALUES(last_insert_rowid(),'purchasedTicket',NEW.ticket_id);
END;
