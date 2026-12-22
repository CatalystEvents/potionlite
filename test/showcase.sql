-- Fictional data for local screenshots. Run in the separate showcase database.
INSERT OR IGNORE INTO users (id,email) VALUES
(17,'jordan@example.org'),(18,'river@example.org'),(19,'quinn@example.org'),(20,'taylor@example.org');
INSERT OR IGNORE INTO events VALUES
(17,'Lantern Lake Festival','Blue Ridge, Georgia','2027-09-17','2027-09-20',1,0,NULL);
INSERT OR IGNORE INTO sessions VALUES
('c386d8e8d07342f2e39e189c8e6c57bb205bb373fe4e3a6f69404a8bb767b417',17,17,'2027-09-21 00:00:00');
INSERT OR IGNORE INTO page_contents VALUES
(17,'app-dashboard','Welcome to Lantern Lake','<h2>Arrival &amp; camping</h2><p>Gates open Friday at noon. Follow the lantern signs to the north meadow for check-in. Bring your photo ID and a refillable water bottle.</p><h2>Friday evening</h2><p>Meet at the boathouse at 6:30 pm for the opening lantern walk. The first set starts on the lakeside stage at 8 pm.</p>'),
(17,'ticket-purchase',NULL,'<p>Weekend passes include tent camping and all three nights of music.</p>');
INSERT OR IGNORE INTO ticket_types VALUES
(51,17,'Weekend pass','Friday through Monday, including tent camping',145,450,1,0,'2026-10-01 12:00:00','2027-09-17 16:00:00',NULL),
(52,17,'Saturday pass','All stages and workshops until midnight',65,120,1,0,'2026-11-01 12:00:00','2027-09-18 18:00:00',NULL),
(53,17,'Car camping','One vehicle and a 20 × 20 ft campsite',35,45,1,1,'2026-10-01 12:00:00','2027-09-16 12:00:00',NULL),
(54,17,'Crew weekend pass','For the lantern workshop team',45,0,0,0,NULL,NULL,NULL),
(55,17,'Early bird weekend pass','First release',99,3,1,0,'2026-08-01 12:00:00','2027-09-16 12:00:00',NULL);
INSERT OR IGNORE INTO reserved_tickets VALUES (21,54,17,'2027-08-15 18:00:00'),(22,54,18,'2027-08-15 18:00:00');
INSERT OR IGNORE INTO purchased_tickets VALUES (31,55,18,NULL,NULL),(32,55,19,NULL,NULL),(33,55,20,NULL,NULL),(34,52,18,NULL,NULL);
INSERT OR IGNORE INTO ticket_transfers VALUES (41,'jordan@example.org',17,0);
INSERT OR IGNORE INTO ticket_transfer_items VALUES (41,'purchasedTicket',34);
INSERT OR IGNORE INTO carts VALUES (61,datetime('now','+15 minutes'));
INSERT OR IGNORE INTO cart_items VALUES (62,61,51,2);
