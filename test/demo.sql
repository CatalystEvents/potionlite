INSERT OR IGNORE INTO users (id,email) VALUES (1,'demo@example.org');
INSERT OR IGNORE INTO events (id,name,location,start_date,end_date,active,tickets_locked,deleted_at) VALUES (1,'Lantern Weekend','Pine Lake','2032-05-14','2032-05-17',1,0,NULL);
INSERT OR IGNORE INTO sessions VALUES ('c386d8e8d07342f2e39e189c8e6c57bb205bb373fe4e3a6f69404a8bb767b417',1,NULL,'2032-05-18 00:00:00');
INSERT OR IGNORE INTO page_contents VALUES (1,'app-dashboard','Lantern Weekend','<p>Check your reservations before choosing a weekend pass.</p>');
INSERT OR IGNORE INTO ticket_types (id,event_id,name,description,price,quantity,active,addon,sale_start_date,sale_end_date,deleted_at) VALUES
(1,1,'Parking','One vehicle per pass',15,30,1,1,'2025-01-01 00:00:00','2032-05-14 00:00:00',NULL),
(2,1,'Weekend pass','Friday through Sunday',85,120,1,0,'2025-01-01 00:00:00','2032-05-14 00:00:00',NULL),
(3,1,'Volunteer pass',NULL,45,0,0,0,NULL,NULL,NULL);
INSERT OR IGNORE INTO reserved_tickets (id,ticket_type_id,user_id,expiration_date) VALUES (1,3,1,'2032-05-01 00:00:00');
