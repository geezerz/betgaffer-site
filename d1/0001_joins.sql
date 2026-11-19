-- Waitlist store (F136). Apply once: wrangler d1 execute betgaffer-waitlist --remote --file d1/0001_joins.sql
-- id is the sign-up order. Rank = MIN(referrals, cap) DESC, id ASC (functions/api/waitlist.js).
CREATE TABLE IF NOT EXISTS joins (
  id          INTEGER PRIMARY KEY,
  email_hash  TEXT NOT NULL UNIQUE,
  email       TEXT NOT NULL,
  ts          TEXT NOT NULL,
  ref_code    TEXT NOT NULL UNIQUE,
  referred_by TEXT,
  referrals   INTEGER NOT NULL DEFAULT 0
);
