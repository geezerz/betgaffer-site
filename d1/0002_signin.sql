-- Email-code sign-in (operator D681; 6c Security). Apply once: D1 console, or
-- wrangler d1 execute betgaffer-waitlist --remote --file d1/0002_signin.sql
-- One row per requested code. An address not on the list yet joins only when its code is verified: until then
-- pending_email (and the ref it arrived with) wait here, and the row is deleted within a day either way.
CREATE TABLE IF NOT EXISTS signin_codes (
  id            INTEGER PRIMARY KEY,
  email_hash    TEXT    NOT NULL,           -- = joins.email_hash: sha256 of the lower-cased address
  pending_email TEXT,                       -- only for an address not on the list yet
  pending_ref   TEXT,                       -- the referral code it arrived with, credited on verify
  code_hash     TEXT,                       -- HMAC(WAITLIST_SECRET, 'code:' || email_hash || ':' || code); NULL once used
  created_at    INTEGER NOT NULL,           -- unix seconds
  expires_at    INTEGER NOT NULL,           -- created_at + 600
  attempts      INTEGER NOT NULL DEFAULT 0, -- the code is dead at 5
  used_at       INTEGER
);
CREATE INDEX IF NOT EXISTS ix_signin_codes_email ON signin_codes (email_hash, created_at);
CREATE INDEX IF NOT EXISTS ix_signin_codes_created ON signin_codes (created_at);
-- One row per signed-in device. The token is only in the visitor's cookie; this keeps its sha256.
CREATE TABLE IF NOT EXISTS sessions (
  id_hash      TEXT    PRIMARY KEY,
  join_id      INTEGER NOT NULL REFERENCES joins (id),
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,            -- last_seen_at + 30 days (sliding)
  revoked_at   INTEGER
);
CREATE INDEX IF NOT EXISTS ix_sessions_join ON sessions (join_id);
