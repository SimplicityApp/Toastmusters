-- Hand edits of the two facts that help decide who may get a cold message:
-- how a club uses the timer (usage) and when it was last checked (verified_on).
-- Kept apart from messages, outcomes and evidence on purpose: a hand edit is
-- not a contact, a reply or a check, and nothing that counts those reads it.
-- It shows only in the club's history.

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
