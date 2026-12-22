-- Fictional data for local screenshots. Run in the separate showcase database.
INSERT OR IGNORE INTO users (id,email) VALUES
(17,'jordan@example.org'),(18,'river@example.org'),(19,'quinn@example.org'),(20,'taylor@example.org');
INSERT INTO events (id,name,location,start_date,end_date,active,tickets_locked,deleted_at) VALUES
(17,'Lantern Lake','Blue Ridge, Georgia','2027-09-17','2027-09-20',1,0,NULL) ON CONFLICT(id) DO UPDATE SET name=excluded.name;
INSERT OR IGNORE INTO sessions VALUES
('c386d8e8d07342f2e39e189c8e6c57bb205bb373fe4e3a6f69404a8bb767b417',17,17,'2027-09-21 00:00:00');
INSERT OR REPLACE INTO page_contents VALUES
(17,'app-dashboard','Welcome to Lantern Lake','<p>Bring a lantern, join a crew, and help build our lakeside burn.</p><h2>Join us <em>September 17–20, 2027</em> in <em>Blue Ridge, Georgia</em></h2><p><strong>Check-in:</strong> Gates open Friday at noon. Follow the lantern signs to the north meadow.</p><p>Bring your photo ID, a refillable water bottle and a light for the trail back to camp.</p><p>Meet at the <strong>boathouse at 6:30 pm</strong> on Friday for the opening lantern walk. Bring a lantern to carry or help light the path.</p><h3><a href="/volunteer">Meet the volunteer teams</a></h3>'),
(17,'ticket-purchase',NULL,'<p>Weekend passes include tent camping from Friday through Monday.</p>');
INSERT INTO ticket_types (id,event_id,name,description,price,quantity,active,addon,sale_start_date,sale_end_date,deleted_at) VALUES
(51,17,'Weekend pass','Friday through Monday, including tent camping',145,450,1,0,'2026-10-01 12:00:00','2027-09-17 16:00:00',NULL),
(52,17,'Saturday pass','Saturday entry until midnight, no overnight camping',65,120,1,0,'2026-11-01 12:00:00','2027-09-18 18:00:00',NULL),
(53,17,'Car camping','One vehicle and a 20 × 20 ft campsite',35,45,1,1,'2026-10-01 12:00:00','2027-09-16 12:00:00',NULL),
(54,17,'Crew weekend pass','For the lantern workshop team',45,0,0,0,NULL,NULL,NULL),
(55,17,'Early bird weekend pass','First release',99,3,1,0,'2026-08-01 12:00:00','2027-09-16 12:00:00',NULL) ON CONFLICT(id) DO UPDATE SET description=excluded.description;
INSERT OR IGNORE INTO reserved_tickets (id,ticket_type_id,user_id,expiration_date) VALUES (21,54,17,'2027-08-15 18:00:00'),(22,54,18,'2027-08-15 18:00:00');
INSERT OR IGNORE INTO purchased_tickets (id,ticket_type_id,user_id,reserved_ticket_id,deleted_at) VALUES (31,55,18,NULL,NULL),(32,55,19,NULL,NULL),(33,55,20,NULL,NULL),(34,52,18,NULL,NULL);
INSERT OR IGNORE INTO ticket_transfers (id,recipient_email,recipient_user_id,completed) VALUES (41,'jordan@example.org',17,0);
INSERT OR IGNORE INTO ticket_transfer_items VALUES (41,'purchasedTicket',34);
INSERT OR IGNORE INTO carts (id,expiration_date) VALUES (61,datetime('now','+15 minutes'));
INSERT OR IGNORE INTO cart_items (id,cart_id,ticket_type_id,quantity) VALUES (62,61,51,2);
INSERT OR IGNORE INTO purchased_tickets (id,ticket_type_id,user_id,reserved_ticket_id,deleted_at) VALUES (108,51,17,NULL,NULL);
INSERT OR IGNORE INTO orders (id,user_id,event_id,created_at,total) VALUES (71,17,17,'2026-10-01 23:05:00',145);
INSERT OR IGNORE INTO order_tickets VALUES (108,71,145);
INSERT OR IGNORE INTO volunteer_shifts (id,event_id,team,role,starts_at,ends_at) VALUES
 (81,17,'Welcome crew','Check-in','2027-09-17 16:00:00','2027-09-17 19:00:00'),
 (82,17,'Lantern workshop','Setup','2027-09-17 19:00:00','2027-09-17 21:00:00');
INSERT OR IGNORE INTO shift_signups VALUES (82,17);
INSERT INTO signed_waivers (id,event_id,user_id,title,signed_at) VALUES (91,17,17,'Lantern Lake participation waiver','2026-10-01 23:04:00') ON CONFLICT(id) DO UPDATE SET title=excluded.title;
-- Staff accounts for the local demo. Never load these sessions into a hosted database.
INSERT OR IGNORE INTO users (id,email,name,admin,email_verified_at,created_at) VALUES (1,'admin@example.org','Avery Admin',1,'2026-10-01 12:00:00','2026-10-01 12:00:00');
INSERT OR IGNORE INTO users (id,email,name,gate,email_verified_at,created_at) VALUES (2,'gate@example.org','Gale Gate',1,'2026-10-01 12:00:00','2026-10-01 12:00:00');
UPDATE users SET name=CASE id WHEN 17 THEN 'Jordan Lake' WHEN 18 THEN 'River Stone' WHEN 19 THEN 'Quinn Ash' ELSE 'Taylor Reed' END,birthday='1990-04-12',email_verified_at='2026-10-01 12:00:00',created_at='2026-10-01 12:00:00' WHERE id BETWEEN 17 AND 20 AND name IS NULL;
INSERT OR IGNORE INTO sessions VALUES ('68e4d75d23e31bd23f43266f769567b2588d9f3d3010fa7cacae7efd6f5ce0ad',1,17,'2027-09-21 00:00:00');
UPDATE events SET volunteer_open=1,voting_enabled=1,voting_end_date='2027-06-01 03:59:00',volunteer_base_date=coalesce(volunteer_base_date,'2027-09-18') WHERE id=17;
UPDATE teams SET description='<p>Help your fellow burners settle in.</p>',email='volunteer@example.org' WHERE event_id=17 AND description='';
INSERT OR IGNORE INTO art_projects(id,event_id,user_id,name,artist_name,description,short_description,min_funding,max_funding,project_status,created_at,updated_at) VALUES
(1,17,18,'Floating Lantern Garden','River Stone','A drifting garden of recycled glass lanterns moored along the shoreline.','Recycled glass lanterns on the water.',400,900,'approved','2026-10-05 12:00:00','2026-10-05 12:00:00'),
(2,17,19,'The Listening Tree','Quinn Ash','A willow frame with chimes that respond to footsteps on the path.','Chimes that answer your footsteps.',250,600,'approved','2026-10-06 12:00:00','2026-10-06 12:00:00');
