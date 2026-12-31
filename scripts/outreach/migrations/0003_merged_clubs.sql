-- Rows that "merge" folded into another one. Without them a merge would forget
-- what the club was also called: the next map search or list would add it again
-- as a new club, and a stop recorded on it would not hold for that new row.

CREATE TABLE merged_clubs (
  id INTEGER PRIMARY KEY,
  -- The id the row had. No other club gets it: an open page or a note may still
  -- mean this one by it. NULL only for a merge from before this table whose id
  -- had gone to another club already ("record-merge").
  old_id INTEGER UNIQUE,
  -- The club it is part of now. No ON DELETE: that club can't go while rows
  -- point here, so what they say is never lost by accident.
  club_id INTEGER NOT NULL REFERENCES clubs (id),
  -- What a list or a listing is matched on, as the row had it. With no place of
  -- its own it was where the club is.
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  club_number TEXT,
  city TEXT,
  region TEXT,
  country TEXT,
  lat REAL,
  lon REAL,
  district TEXT,
  website TEXT,
  merged_at TEXT NOT NULL
);
CREATE INDEX merged_clubs_club ON merged_clubs (club_id);
CREATE INDEX merged_clubs_name_key ON merged_clubs (name_key);

-- "at" is the day something happened, which on the page can be an earlier one.
-- The pause of cold outreach counts what a person has not looked at yet, so it
-- needs the moment it was written down.
ALTER TABLE outcomes ADD COLUMN recorded_at TEXT;

-- The rows already here never said. They were written in the order of their ids
-- and never for a day to come, so each was written down no earlier than the
-- latest day in it or before it.
UPDATE outcomes SET recorded_at = (SELECT MAX(o.at) FROM outcomes o WHERE o.id <= outcomes.id);
