-- Changes made on the outreach page to the two facts that help decide who may
-- get a cold message: how a club uses the timer (usage) and when it was last
-- looked at (verified_on). Each keeps its old and new value for the club's
-- history. Kept apart from messages, outcomes and evidence on purpose: an entry
-- here is not a contact, a reply or evidence, and nothing that counts those
-- reads it. The new value of verified_on counts as a check as it always did;
-- this table only records that it changed.

CREATE TABLE club_edits (
  id INTEGER PRIMARY KEY,
  club_id INTEGER NOT NULL REFERENCES clubs (id) ON DELETE CASCADE,
  field TEXT NOT NULL CHECK (field IN ('usage', 'verified_on')),
  -- As the club row stored them; NULL is an empty date.
  old_value TEXT,
  new_value TEXT,
  source TEXT NOT NULL DEFAULT 'outreach page',
  at TEXT NOT NULL
);
CREATE INDEX club_edits_club ON club_edits (club_id, at);
