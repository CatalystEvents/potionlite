ALTER TABLE events ADD COLUMN tickets_per_sale INTEGER NOT NULL DEFAULT 4;
ALTER TABLE carts ADD COLUMN user_id INTEGER REFERENCES users;
ALTER TABLE carts ADD COLUMN event_id INTEGER REFERENCES events;
ALTER TABLE carts ADD COLUMN created_at TEXT;
ALTER TABLE carts ADD COLUMN status TEXT NOT NULL DEFAULT 'open'
 CHECK(status IN ('open','checkout','expired','paid'));
ALTER TABLE carts ADD COLUMN stripe_checkout_id TEXT;
ALTER TABLE carts ADD COLUMN checkout_url TEXT;
ALTER TABLE carts ADD COLUMN checkout_started_at TEXT;
ALTER TABLE carts ADD COLUMN selection TEXT;
ALTER TABLE carts ADD COLUMN total NUMERIC;
ALTER TABLE carts ADD COLUMN tax NUMERIC DEFAULT 0;
ALTER TABLE carts ADD COLUMN fees NUMERIC DEFAULT 0;
CREATE UNIQUE INDEX carts_checkout ON carts(stripe_checkout_id);
CREATE INDEX carts_by_user ON carts(user_id,status);
ALTER TABLE cart_items ADD COLUMN reserved_ticket_id INTEGER REFERENCES reserved_tickets;
ALTER TABLE cart_items ADD COLUMN price NUMERIC;
ALTER TABLE cart_items ADD COLUMN name TEXT;
CREATE INDEX items_cart ON cart_items(cart_id);
CREATE INDEX items_reserved ON cart_items(reserved_ticket_id);
ALTER TABLE orders ADD COLUMN cart_id INTEGER REFERENCES carts;
ALTER TABLE orders ADD COLUMN stripe_checkout_id TEXT;
ALTER TABLE orders ADD COLUMN stripe_payment_intent_id TEXT;
ALTER TABLE orders ADD COLUMN tax NUMERIC DEFAULT 0;
ALTER TABLE orders ADD COLUMN fees NUMERIC DEFAULT 0;
CREATE UNIQUE INDEX orders_cart ON orders(cart_id);
CREATE UNIQUE INDEX orders_checkout ON orders(stripe_checkout_id);
CREATE UNIQUE INDEX orders_payment ON orders(stripe_payment_intent_id);
ALTER TABLE purchased_tickets ADD COLUMN cart_item_id INTEGER REFERENCES cart_items;
CREATE INDEX purchased_item ON purchased_tickets(cart_item_id);

-- Keep each write atomic on adapters which only execute a single statement.
CREATE TRIGGER hold_inventory AFTER INSERT ON carts WHEN NEW.selection IS NOT NULL
BEGIN
 INSERT INTO cart_items(cart_id,ticket_type_id,reserved_ticket_id,quantity,price,name)
 SELECT NEW.id,value->>'$.id',value->>'$.reservation',value->>'$.quantity',
        value->>'$.price',value->>'$.name' FROM json_each(NEW.selection);
END;

CREATE TRIGGER fulfill_order AFTER INSERT ON orders WHEN NEW.cart_id IS NOT NULL
BEGIN
 UPDATE carts SET status='paid',expiration_date=NEW.created_at,checkout_url=NULL
 WHERE id=NEW.cart_id;
 INSERT INTO purchased_tickets(ticket_type_id,user_id,reserved_ticket_id,cart_item_id,code)
 WITH RECURSIVE units(item_id,n) AS (
   SELECT id,quantity FROM cart_items WHERE cart_id=NEW.cart_id
   UNION ALL SELECT item_id,n-1 FROM units WHERE n>1
 )
 SELECT i.ticket_type_id,NEW.user_id,i.reserved_ticket_id,i.id,lower(hex(randomblob(16)))
 FROM units JOIN cart_items i ON i.id=units.item_id;
 INSERT INTO order_tickets(ticket_id,order_id,price)
 SELECT p.id,NEW.id,i.price FROM cart_items i JOIN purchased_tickets p ON p.cart_item_id=i.id
 WHERE i.cart_id=NEW.cart_id;
 INSERT INTO notifications(user_id,title,body,created_at)
 VALUES(NEW.user_id,'Order completed','Your tickets for order #' || NEW.id || ' are ready in My Tickets.',NEW.created_at);
END;
