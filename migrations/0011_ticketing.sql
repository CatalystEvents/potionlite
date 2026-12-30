-- One visit to the ticket service: who it is for, what it is for, and until when.
-- The service can only act on behalf of the person named here.
CREATE TABLE handoffs (
 id TEXT PRIMARY KEY NOT NULL, purpose TEXT NOT NULL CHECK(purpose IN ('purchase','transfer','refund','stripe')),
 user_id INTEGER NOT NULL REFERENCES users, event_id INTEGER NOT NULL REFERENCES events,
 subject INTEGER, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE INDEX handoffs_user ON handoffs(user_id);
CREATE INDEX handoffs_expiry ON handoffs(expires_at);
