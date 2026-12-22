ALTER TABLE users ADD COLUMN password_hash TEXT;
ALTER TABLE users ADD COLUMN email_verified_at TEXT;

CREATE TABLE auth_links (
 token_hash TEXT PRIMARY KEY NOT NULL,
 purpose TEXT NOT NULL CHECK(purpose IN ('register','reset','email')),
 email TEXT NOT NULL COLLATE NOCASE,
 user_id INTEGER REFERENCES users ON DELETE CASCADE,
 expires_at TEXT NOT NULL,
 CHECK((purpose='register') = (user_id IS NULL))
);
CREATE INDEX auth_links_user ON auth_links(user_id);
CREATE INDEX auth_links_email ON auth_links(email);
CREATE INDEX auth_links_expiry ON auth_links(expires_at);

CREATE TABLE auth_attempts (
 bucket TEXT PRIMARY KEY NOT NULL,
 attempts INTEGER NOT NULL,
 expires_at TEXT NOT NULL
);
CREATE INDEX auth_attempts_expiry ON auth_attempts(expires_at);

-- Consume links in the same statement that applies the change, including
-- changes made by an administrator outside the self-service routes.
CREATE TRIGGER auth_created AFTER INSERT ON users BEGIN
 DELETE FROM auth_links WHERE email=NEW.email;
END;
CREATE TRIGGER auth_changed AFTER UPDATE OF email,password_hash,deleted_at ON users BEGIN
 DELETE FROM sessions WHERE user_id=OLD.id;
 DELETE FROM auth_links WHERE user_id=OLD.id OR email=NEW.email;
END;

CREATE TRIGGER auth_claim_created AFTER INSERT ON users
WHEN NEW.email_verified_at IS NOT NULL BEGIN
 UPDATE reserved_tickets SET user_id=NEW.id WHERE user_id IS NULL AND email=NEW.email;
END;
CREATE TRIGGER auth_claim_verified AFTER UPDATE OF email_verified_at ON users
WHEN NEW.email_verified_at IS NOT NULL BEGIN
 UPDATE reserved_tickets SET user_id=NEW.id WHERE user_id IS NULL AND email=NEW.email;
END;
