-- Which system sells tickets, the Stripe connection saved from the admin panel, and
-- which system took each cart so a later refund goes back the same way.
ALTER TABLE settings ADD COLUMN ticketing TEXT NOT NULL DEFAULT 'off'
 CHECK(ticketing IN ('off','simple','native','ticketbrew'));
ALTER TABLE settings ADD COLUMN stripe_key TEXT;
ALTER TABLE settings ADD COLUMN stripe_webhook_secret TEXT;
ALTER TABLE settings ADD COLUMN stripe_webhook_id TEXT;
ALTER TABLE carts ADD COLUMN backend TEXT CHECK(backend IN ('simple','native','ticketbrew'));
