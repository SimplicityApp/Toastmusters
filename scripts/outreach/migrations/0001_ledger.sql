-- The outreach ledger (docs/OUTREACH.md): which clubs we know, how we may reach
-- them, and what was sent. Private data: this file is only its shape.
--
-- Plain SQLite that Cloudflare D1 also accepts, so the ledger can move there
-- under #244 by running the same file. Dates are ISO text, UTC.

CREATE TABLE clubs (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  -- The name folded for matching: "Novel O.R.A.T.E. Toastmasters Club" and
  -- "Novel ORATE Toastmasters" are the same club.
  name_key TEXT NOT NULL,
  club_number TEXT UNIQUE,
  city TEXT,
  region TEXT,
  -- ISO 3166-1 alpha-2: 'CA'. The rules on who may be emailed read it.
  country TEXT,
  lat REAL CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
  lon REAL CHECK (lon IS NULL OR lon BETWEEN -180 AND 180),
  district TEXT,
  division TEXT,
  area TEXT,
  meeting TEXT,
  format TEXT NOT NULL DEFAULT 'unknown' CHECK (format IN ('online', 'hybrid', 'in_person', 'unknown')),
  -- ISO 639-1 codes, comma separated: 'en,fr'.
  languages TEXT NOT NULL DEFAULT '',
  club_type TEXT NOT NULL DEFAULT 'unknown' CHECK (club_type IN ('community', 'corporate', 'advanced', 'university', 'unknown')),
  website TEXT,
  -- When a person last checked that the club exists and meets as recorded.
  verified_on TEXT,
  -- What we know of their use of the timer. Whether we have written to them is
  -- not here: the club_status view works that out from what was sent.
  -- signed_up: someone from the club added the app, and no use is recorded.
  usage TEXT NOT NULL DEFAULT 'unknown' CHECK (usage IN ('active', 'known', 'lapsed', 'signed_up', 'unknown')),
  first_used_on TEXT,
  last_active_on TEXT,
  -- May we name this club to other clubs? Not the same question as showing it
  -- on the public globe (#295), so two columns.
  reference_status TEXT NOT NULL DEFAULT 'unknown' CHECK (reference_status IN ('approved', 'not_asked', 'declined', 'unknown')),
  reference_note TEXT,
  reference_on TEXT,
  display_status TEXT NOT NULL DEFAULT 'unknown' CHECK (display_status IN ('approved', 'not_asked', 'declined', 'unknown')),
  closed_on TEXT,
  do_not_contact_on TEXT,
  do_not_contact_reason TEXT,
  follow_up_on TEXT,
  owner TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Permission to name a club needs a record of who gave it and when.
  CHECK (reference_status <> 'approved' OR (reference_note IS NOT NULL AND reference_on IS NOT NULL))
);
CREATE INDEX clubs_name_key ON clubs (name_key);
CREATE INDEX clubs_district ON clubs (district, division, area);

-- Why we believe what a club's row says.
CREATE TABLE evidence (
  id INTEGER PRIMARY KEY,
  club_id INTEGER NOT NULL REFERENCES clubs (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('survey', 'email', 'demo', 'product_record', 'usage', 'public_listing', 'warm_path', 'other')),
  note TEXT NOT NULL DEFAULT '',
  source_url TEXT,
  -- A warm path links two clubs: a shared officer, a visit, a joint event.
  related_club_id INTEGER REFERENCES clubs (id) ON DELETE CASCADE,
  observed_on TEXT NOT NULL,
  UNIQUE (club_id, kind, observed_on, note)
);

-- How a club may be reached. Zoom app contacts are never copied in here: they
-- stay in the Worker's KV, where removing the app deletes them.
CREATE TABLE contacts (
  id INTEGER PRIMARY KEY,
  club_id INTEGER NOT NULL REFERENCES clubs (id) ON DELETE CASCADE,
  -- 'form' is a form on the club's own site; its address is the page's URL.
  kind TEXT NOT NULL CHECK (kind IN ('club_inbox', 'officer_role', 'personal', 'event', 'form')),
  address TEXT NOT NULL,
  name TEXT,
  role TEXT,
  -- Where the address came from, and when a person last looked at it there.
  source TEXT NOT NULL,
  verified_on TEXT,
  -- Why we may send this address a commercial message: they said yes, they
  -- bought something, they asked us about it, or they publish the address with
  -- no word against it. How long each holds is in scripts/lib/outreach/rules.mjs.
  basis TEXT NOT NULL DEFAULT 'unknown' CHECK (basis IN ('express', 'customer', 'inquiry', 'published', 'unknown')),
  basis_note TEXT,
  basis_on TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (club_id, address),
  -- A basis without its evidence proves nothing, and the burden is on us.
  CHECK (basis = 'unknown' OR (basis_note IS NOT NULL AND basis_on IS NOT NULL))
);
CREATE INDEX contacts_address ON contacts (address);

-- Addresses never to be written to. Keyed by address, not by contact, so it
-- outlives the contact row and covers the same address on another club.
CREATE TABLE suppressions (
  address TEXT PRIMARY KEY,
  reason TEXT NOT NULL CHECK (reason IN ('opted_out', 'complained', 'bounced', 'asked')),
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  -- cold: to clubs we have no relationship with. warm: clubs that already use
  -- the timer, know us, or are being introduced.
  kind TEXT NOT NULL CHECK (kind IN ('cold', 'warm')),
  reference_club_id INTEGER REFERENCES clubs (id),
  -- The steps' subjects and bodies, as JSON: [{"subject": "", "body": ""}].
  template TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  notes TEXT,
  created_at TEXT NOT NULL
);

-- One message to one club, or a visit or call logged by hand.
CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  campaign_id TEXT REFERENCES campaigns (id),
  club_id INTEGER NOT NULL REFERENCES clubs (id) ON DELETE CASCADE,
  contact_id INTEGER REFERENCES contacts (id) ON DELETE SET NULL,
  step INTEGER NOT NULL DEFAULT 1,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'form', 'visit', 'introduction', 'other')),
  subject TEXT,
  body TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'sent', 'dropped')),
  -- The hash of the address, subject and body that was approved. A message that
  -- no longer matches it is not approved.
  approved_hash TEXT,
  approved_by TEXT,
  approved_at TEXT,
  sent_at TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  CHECK (status <> 'sent' OR sent_at IS NOT NULL),
  UNIQUE (campaign_id, club_id, step)
);
CREATE INDEX messages_club ON messages (club_id, sent_at);

-- What came of it.
CREATE TABLE outcomes (
  id INTEGER PRIMARY KEY,
  club_id INTEGER NOT NULL REFERENCES clubs (id) ON DELETE CASCADE,
  message_id INTEGER REFERENCES messages (id) ON DELETE SET NULL,
  campaign_id TEXT REFERENCES campaigns (id),
  kind TEXT NOT NULL CHECK (kind IN (
    'replied', 'declined', 'bounced', 'complained', 'opted_out',
    'referred', 'demo_booked', 'installed', 'first_timer_start', 'activated', 'pro_started'
  )),
  note TEXT,
  at TEXT NOT NULL
);
CREATE INDEX outcomes_club ON outcomes (club_id, at);

CREATE TABLE settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One status per club, always current because nothing stores it. The strongest
-- fact wins: a club that asked to be left alone is that and nothing else.
CREATE VIEW club_status AS
SELECT
  c.id AS club_id,
  CASE
    WHEN c.do_not_contact_on IS NOT NULL THEN 'do_not_contact'
    WHEN c.usage = 'active' THEN 'active_user'
    WHEN c.usage = 'known' THEN 'known_user'
    WHEN c.usage = 'lapsed' THEN 'lapsed'
    WHEN c.usage = 'signed_up' THEN 'signed_up'
    WHEN EXISTS (SELECT 1 FROM evidence e WHERE e.club_id = c.id AND e.kind = 'demo') THEN 'demoed'
    WHEN EXISTS (SELECT 1 FROM outcomes o WHERE o.club_id = c.id AND o.kind = 'replied') THEN 'replied'
    WHEN EXISTS (SELECT 1 FROM messages m WHERE m.club_id = c.id AND m.status = 'sent') THEN 'contacted'
    WHEN c.verified_on IS NOT NULL THEN 'not_contacted'
    ELSE 'unknown'
  END AS status,
  (SELECT MAX(m.sent_at) FROM messages m WHERE m.club_id = c.id AND m.status = 'sent') AS last_outreach_at,
  (SELECT MAX(o.at) FROM outcomes o WHERE o.club_id = c.id AND o.kind = 'replied') AS last_reply_at
FROM clubs c;
