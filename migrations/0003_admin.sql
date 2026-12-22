ALTER TABLE users ADD COLUMN name TEXT;
ALTER TABLE users ADD COLUMN birthday TEXT;
ALTER TABLE users ADD COLUMN created_at TEXT;
ALTER TABLE users ADD COLUMN admin INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN gate INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN waiver TEXT;
ALTER TABLE events ADD COLUMN lockdown INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN volunteer_open INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN timezone TEXT NOT NULL DEFAULT 'America/New_York';
ALTER TABLE ticket_types ADD COLUMN transferable INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ticket_types ADD COLUMN max_per_user INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reserved_tickets ADD COLUMN email TEXT COLLATE NOCASE;
ALTER TABLE reserved_tickets ADD COLUMN note TEXT;
ALTER TABLE purchased_tickets ADD COLUMN code TEXT;
UPDATE purchased_tickets SET code=lower(hex(randomblob(16)));
CREATE UNIQUE INDEX ticket_codes ON purchased_tickets(code);
CREATE TRIGGER ticket_code AFTER INSERT ON purchased_tickets WHEN NEW.code IS NULL BEGIN
 UPDATE purchased_tickets SET code=lower(hex(randomblob(16))) WHERE id=NEW.id;
END;
ALTER TABLE signed_waivers ADD COLUMN signature TEXT;
ALTER TABLE orders ADD COLUMN refunded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ticket_transfers ADD COLUMN sender_user_id INTEGER REFERENCES users;
CREATE TABLE bans(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users,reason TEXT NOT NULL,created_at TEXT NOT NULL,lifted_at TEXT,expired_at TEXT);
CREATE INDEX bans_by_user ON bans(user_id,lifted_at);
CREATE TRIGGER ban_sessions AFTER INSERT ON bans BEGIN
 DELETE FROM sessions WHERE user_id=NEW.user_id;
END;
CREATE TABLE notifications(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users,title TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,read_at TEXT);
CREATE INDEX notices ON notifications(user_id,read_at);
CREATE TABLE audit_log(id INTEGER PRIMARY KEY,actor INTEGER NOT NULL REFERENCES users,event_id INTEGER,action TEXT NOT NULL,record_id INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1),lockdown INTEGER NOT NULL DEFAULT 0,banner TEXT);
INSERT INTO settings(id) VALUES(1);
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT '';
CREATE TRIGGER revoke_sessions AFTER UPDATE OF admin,gate,role,email,deleted_at ON users
WHEN NEW.admin<>OLD.admin OR NEW.gate<>OLD.gate OR NEW.role<>OLD.role OR NEW.email<>OLD.email OR NEW.deleted_at IS NOT OLD.deleted_at BEGIN
 DELETE FROM sessions WHERE user_id=NEW.id;
END;
