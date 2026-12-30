-- The relational Pro core (#244): accounts, their contact, Stripe customers and
-- subscriptions, grants, clubs and members. Its shape only; the rows come from
-- KV, which stays the source of truth until slice 4.
--
-- Plain SQLite that Cloudflare D1 also accepts. Slice 1 loads a KV snapshot into
-- it in memory for `npm run data -- find` and `reconcile`
-- (scripts/lib/core-db.mjs); slice 2 applies this same file to D1. Times are
-- milliseconds since the epoch, as KV holds them. The Zoom user ID is the key:
-- every KV key already uses it.

CREATE TABLE users (
  zoom_uid TEXT PRIMARY KEY,
  -- From seen:zoom:<uid>; null for an account seen only through a club or Stripe.
  first_seen INTEGER
);

-- Its own table so that deleting it, as an uninstall does, is one row.
CREATE TABLE contacts (
  zoom_uid TEXT PRIMARY KEY REFERENCES users (zoom_uid),
  email TEXT,
  first_name TEXT,
  last_name TEXT,
  updated_at INTEGER
);
CREATE INDEX contacts_email ON contacts (lower(email));

-- Nothing stops one customer having two subscriptions, so the customer is
-- its own row and only the subscription ID is unique.
CREATE TABLE stripe_customers (
  stripe_customer_id TEXT PRIMARY KEY,
  zoom_uid TEXT NOT NULL REFERENCES users (zoom_uid)
);
CREATE INDEX stripe_customers_uid ON stripe_customers (zoom_uid);

CREATE TABLE subscriptions (
  stripe_subscription_id TEXT PRIMARY KEY,
  stripe_customer_id TEXT REFERENCES stripe_customers (stripe_customer_id),
  zoom_uid TEXT NOT NULL REFERENCES users (zoom_uid),
  status TEXT NOT NULL,
  price_lookup_key TEXT,
  current_period_end INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0, 1)),
  updated_at INTEGER
);
CREATE INDEX subscriptions_uid ON subscriptions (zoom_uid);
CREATE INDEX subscriptions_customer ON subscriptions (stripe_customer_id);

-- Pro given by hand. No expiry means until removed.
CREATE TABLE grants (
  zoom_uid TEXT PRIMARY KEY REFERENCES users (zoom_uid),
  reason TEXT,
  expires_at INTEGER
);

-- Older clubs may have no owner. The join code stays readable: the console
-- shows it anyway (Q5).
CREATE TABLE clubs (
  id TEXT PRIMARY KEY,
  name TEXT,
  code TEXT NOT NULL UNIQUE,
  owner_uid TEXT,
  stripe_customer_id TEXT,
  billing_email TEXT,
  plan TEXT,
  status TEXT,
  current_period_end INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0, 1)),
  timezone TEXT,
  version INTEGER,
  kit_json TEXT,
  created_at INTEGER
);
CREATE INDEX clubs_customer ON clubs (stripe_customer_id);
CREATE INDEX clubs_owner ON clubs (owner_uid);

-- A blocked row has no role. Leaving or being removed deletes the row, so
-- there is no "removed" state.
CREATE TABLE club_members (
  club_id TEXT NOT NULL REFERENCES clubs (id),
  zoom_uid TEXT NOT NULL REFERENCES users (zoom_uid),
  role TEXT CHECK (role IN ('admin', 'editor', 'member')),
  display_name TEXT,
  added_at INTEGER,
  blocked_at INTEGER,
  blocked_by_json TEXT,
  PRIMARY KEY (club_id, zoom_uid),
  CHECK ((blocked_at IS NULL) = (role IS NOT NULL))
);
-- An account is live in one club at a time.
CREATE UNIQUE INDEX club_members_one_live_club ON club_members (zoom_uid) WHERE blocked_at IS NULL;
