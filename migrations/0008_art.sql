ALTER TABLE events ADD COLUMN voting_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN voting_end_date TEXT;
ALTER TABLE events ADD COLUMN dollars_per_vote INTEGER NOT NULL DEFAULT 1 CHECK(dollars_per_vote>0);
ALTER TABLE events ADD COLUMN votes_per_user INTEGER NOT NULL DEFAULT 10 CHECK(votes_per_user>0);

CREATE TABLE art_projects (
 id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events,
 user_id INTEGER REFERENCES users, name TEXT NOT NULL, artist_name TEXT NOT NULL,
 description TEXT NOT NULL, short_description TEXT, budget_link TEXT, image_link TEXT,
 min_funding INTEGER NOT NULL CHECK(min_funding>=0),
 max_funding INTEGER NOT NULL CHECK(max_funding>=min_funding),
 committee_funding INTEGER NOT NULL DEFAULT 0 CHECK(committee_funding>=0),
 project_status TEXT NOT NULL DEFAULT 'pending-review'
 CHECK(project_status IN ('pending-review','pending-artist','approved','denied')),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE UNIQUE INDEX art_project_name ON art_projects(event_id,name) WHERE deleted_at IS NULL;

CREATE TABLE art_ballots (
 event_id INTEGER NOT NULL REFERENCES events, user_id INTEGER NOT NULL REFERENCES users,
 allocations TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(event_id,user_id)
);
CREATE TABLE project_user_votes (
 art_project_id INTEGER NOT NULL REFERENCES art_projects, user_id INTEGER NOT NULL REFERENCES users,
 votes INTEGER NOT NULL CHECK(votes>0), PRIMARY KEY(art_project_id,user_id)
);

CREATE VIEW art_funding AS
 SELECT p.*,coalesce(sum(v.votes),0) AS total_votes,
 coalesce(sum(v.votes),0)*e.dollars_per_vote+p.committee_funding AS total_funding
 FROM art_projects p JOIN events e ON e.id=p.event_id
 LEFT JOIN project_user_votes v ON v.art_project_id=p.id GROUP BY p.id;

-- One ballot per event even if projects are later removed. Apply every allocation
-- before notifying owners so votes and notifications commit together.
CREATE TRIGGER apply_art_ballot AFTER INSERT ON art_ballots BEGIN
 INSERT INTO project_user_votes(art_project_id,user_id,votes)
 SELECT key,NEW.user_id,value FROM json_each(NEW.allocations);
 INSERT INTO notifications(user_id,title,body,created_at)
 SELECT u.id,'Art Project Funding Status Changed',
 f.name || ' reached ' || CASE WHEN f.total_funding>=f.max_funding THEN 'maximum' ELSE 'minimum' END ||
 ' funding with $' || f.total_funding || ' pledged.',NEW.created_at
 FROM json_each(NEW.allocations) j JOIN art_funding f ON f.id=CAST(j.key AS INTEGER)
 JOIN users u ON (u.id=f.user_id OR u.admin=1 OR instr(','||u.role||',',',art-grant-reviewer,')) AND u.deleted_at IS NULL
 WHERE f.total_funding>=f.min_funding;
END;
