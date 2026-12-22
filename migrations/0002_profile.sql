-- Optional data for the read-only profile. A transferred ticket may belong to
-- someone other than the original purchaser.
CREATE TABLE orders (
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users,
 event_id INTEGER NOT NULL REFERENCES events, created_at TEXT NOT NULL,
 total INTEGER NOT NULL
);
CREATE TABLE order_tickets (
 ticket_id INTEGER PRIMARY KEY REFERENCES purchased_tickets,
 order_id INTEGER NOT NULL REFERENCES orders, price INTEGER NOT NULL
);
CREATE TABLE volunteer_shifts (
 id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events,
 team TEXT NOT NULL, role TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL
);
CREATE TABLE shift_signups (
 shift_id INTEGER NOT NULL REFERENCES volunteer_shifts, user_id INTEGER NOT NULL REFERENCES users,
 PRIMARY KEY (shift_id,user_id)
);
CREATE TABLE signed_waivers (
 id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events,
 user_id INTEGER NOT NULL REFERENCES users, title TEXT NOT NULL, signed_at TEXT NOT NULL
);
