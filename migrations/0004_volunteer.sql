CREATE TABLE teams (
 id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events,
 name TEXT NOT NULL COLLATE NOCASE, description TEXT NOT NULL DEFAULT '',
 email TEXT NOT NULL DEFAULT '', signup_note TEXT NOT NULL DEFAULT '',
 active INTEGER NOT NULL DEFAULT 0, UNIQUE(event_id,name)
);
CREATE TABLE shift_types (
 id INTEGER PRIMARY KEY, team_id INTEGER NOT NULL REFERENCES teams,
 title TEXT NOT NULL COLLATE NOCASE, description TEXT NOT NULL DEFAULT '',
 location TEXT NOT NULL DEFAULT '', length INTEGER NOT NULL DEFAULT 60 CHECK(length>0),
 num_spots INTEGER NOT NULL DEFAULT 1 CHECK(num_spots>0),
 shade_provided TEXT NOT NULL DEFAULT '', long_standing TEXT NOT NULL DEFAULT '',
 physical_requirements TEXT NOT NULL DEFAULT '', UNIQUE(team_id,title)
);

-- Keep the profile's text labels in sync with the editable catalog.
ALTER TABLE volunteer_shifts ADD COLUMN shift_type_id INTEGER REFERENCES shift_types;
ALTER TABLE volunteer_shifts ADD COLUMN num_spots INTEGER NOT NULL DEFAULT 1 CHECK(num_spots>0);
ALTER TABLE volunteer_shifts ADD COLUMN multiplier REAL NOT NULL DEFAULT 1 CHECK(multiplier>=0);
ALTER TABLE volunteer_shifts ADD COLUMN change_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE volunteer_shifts ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0;
CREATE INDEX shifts_type ON volunteer_shifts(shift_type_id);
CREATE INDEX shifts_event ON volunteer_shifts(event_id,starts_at);
CREATE INDEX volunteer_schedule ON shift_signups(user_id,shift_id);

CREATE TRIGGER import_shift AFTER INSERT ON volunteer_shifts WHEN NEW.shift_type_id IS NULL
BEGIN
 INSERT OR IGNORE INTO teams(event_id,name,active) VALUES(NEW.event_id,NEW.team,1);
 INSERT OR IGNORE INTO shift_types(team_id,title,length,num_spots)
 SELECT id,NEW.role,max(1,(unixepoch(NEW.ends_at)-unixepoch(NEW.starts_at))/60),NEW.num_spots
 FROM teams WHERE event_id=NEW.event_id AND name=NEW.team;
 UPDATE volunteer_shifts SET shift_type_id=(
   SELECT p.id FROM shift_types p JOIN teams t ON t.id=p.team_id
   WHERE t.event_id=NEW.event_id AND t.name=NEW.team AND p.title=NEW.role
 ) WHERE id=NEW.id;
END;
INSERT OR IGNORE INTO teams(event_id,name,active) SELECT event_id,team,1 FROM volunteer_shifts;
UPDATE volunteer_shifts SET num_spots=max(1,(SELECT count(*) FROM shift_signups WHERE shift_id=volunteer_shifts.id));
INSERT OR IGNORE INTO shift_types(team_id,title,length,num_spots)
 SELECT t.id,s.role,max(1,(unixepoch(s.ends_at)-unixepoch(s.starts_at))/60),s.num_spots
 FROM volunteer_shifts s JOIN teams t ON t.event_id=s.event_id AND t.name=s.team ORDER BY s.id;
UPDATE volunteer_shifts SET shift_type_id=(
 SELECT p.id FROM shift_types p JOIN teams t ON t.id=p.team_id
 WHERE t.event_id=volunteer_shifts.event_id AND t.name=volunteer_shifts.team AND p.title=volunteer_shifts.role
);
CREATE TRIGGER rename_team AFTER UPDATE OF name ON teams BEGIN
 UPDATE volunteer_shifts SET team=NEW.name WHERE shift_type_id IN (SELECT id FROM shift_types WHERE team_id=NEW.id);
END;
CREATE TRIGGER rename_position AFTER UPDATE OF title,team_id ON shift_types BEGIN
 UPDATE volunteer_shifts SET role=NEW.title,team=(SELECT name FROM teams WHERE id=NEW.team_id)
 WHERE shift_type_id=NEW.id;
END;

-- Deliver changes atomically with the schedule update.
CREATE TRIGGER shift_change AFTER UPDATE ON volunteer_shifts
WHEN NEW.quiet=0 AND (OLD.starts_at<>NEW.starts_at OR OLD.ends_at<>NEW.ends_at OR OLD.multiplier<>NEW.multiplier
 OR OLD.role<>NEW.role OR OLD.team<>NEW.team)
BEGIN
 INSERT INTO notifications(user_id,title,body,created_at)
 SELECT user_id,'Shift updated',OLD.team||' / '||OLD.role||' '||OLD.starts_at||' – '||OLD.ends_at||' ('||OLD.multiplier||'x) → '||
 NEW.team||' / '||NEW.role||' '||NEW.starts_at||' – '||NEW.ends_at||' UTC ('||NEW.multiplier||'x) '||NEW.change_reason,datetime('now')
 FROM shift_signups WHERE shift_id=NEW.id;
 UPDATE volunteer_shifts SET change_reason='' WHERE id=NEW.id AND NEW.change_reason<>'';
END;
CREATE TRIGGER shift_cancel BEFORE DELETE ON volunteer_shifts BEGIN
 INSERT INTO notifications(user_id,title,body,created_at)
 SELECT user_id,'Shift cancelled',OLD.team||' / '||OLD.role||' '||OLD.starts_at||' UTC',datetime('now')
 FROM shift_signups WHERE shift_id=OLD.id AND OLD.quiet=0;
 DELETE FROM shift_signups WHERE shift_id=OLD.id;
END;
