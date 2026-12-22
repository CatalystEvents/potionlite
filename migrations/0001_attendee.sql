-- Subset of Potion. Calendar dates are YYYY-MM-DD, timestamps UTC YYYY-MM-DD HH:MM:SS.
CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL COLLATE NOCASE, deleted_at TEXT);
CREATE TABLE events (
 id INTEGER PRIMARY KEY, name TEXT NOT NULL, location TEXT,
 start_date TEXT NOT NULL, end_date TEXT NOT NULL,
 active INTEGER NOT NULL DEFAULT 0, tickets_locked INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE TABLE sessions (
 token_hash TEXT PRIMARY KEY NOT NULL, user_id INTEGER NOT NULL REFERENCES users,
 active_event_id INTEGER REFERENCES events, expires_at TEXT NOT NULL
);
CREATE TABLE page_contents (
 event_id INTEGER NOT NULL REFERENCES events, page TEXT NOT NULL, title TEXT, content TEXT,
 PRIMARY KEY(event_id,page)
);
CREATE TABLE ticket_types (
 id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events, name TEXT NOT NULL,
 description TEXT, price INTEGER NOT NULL, quantity INTEGER NOT NULL DEFAULT 0,
 active INTEGER NOT NULL DEFAULT 0, addon INTEGER NOT NULL DEFAULT 0,
 sale_start_date TEXT, sale_end_date TEXT, deleted_at TEXT
);
CREATE INDEX types_event ON ticket_types(event_id);
CREATE TABLE reserved_tickets (
 id INTEGER PRIMARY KEY, ticket_type_id INTEGER NOT NULL REFERENCES ticket_types,
 user_id INTEGER REFERENCES users, expiration_date TEXT
);
CREATE INDEX reservations_user ON reserved_tickets(user_id);
CREATE TABLE purchased_tickets (
 id INTEGER PRIMARY KEY, ticket_type_id INTEGER NOT NULL REFERENCES ticket_types,
 user_id INTEGER NOT NULL REFERENCES users, reserved_ticket_id INTEGER REFERENCES reserved_tickets, deleted_at TEXT
);
CREATE INDEX purchased_type ON purchased_tickets(ticket_type_id);
CREATE INDEX purchased_reserved ON purchased_tickets(reserved_ticket_id);
CREATE TABLE carts (id INTEGER PRIMARY KEY, expiration_date TEXT NOT NULL);
CREATE TABLE cart_items (
 id INTEGER PRIMARY KEY, cart_id INTEGER NOT NULL REFERENCES carts,
 ticket_type_id INTEGER NOT NULL REFERENCES ticket_types, quantity INTEGER NOT NULL
);
CREATE INDEX items_type ON cart_items(ticket_type_id);
CREATE TABLE ticket_transfers (
 id INTEGER PRIMARY KEY, recipient_email TEXT COLLATE NOCASE, recipient_user_id INTEGER REFERENCES users,
 completed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX recipient ON ticket_transfers(recipient_user_id);
CREATE INDEX recipient_email ON ticket_transfers(recipient_email);
CREATE TABLE ticket_transfer_items (
 ticket_transfer_id INTEGER NOT NULL REFERENCES ticket_transfers, ticket_type TEXT NOT NULL,
 ticket_id INTEGER NOT NULL, PRIMARY KEY(ticket_type,ticket_id,ticket_transfer_id)
);
