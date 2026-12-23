-- "Stop these emails" (S533 #1405, Legal). Apply once, BEFORE deploying the code: D1 console, or
-- wrangler d1 execute betgaffer-waitlist --remote --file d1/0003_unsubscribe.sql
-- Set by /unsubscribe (functions/unsubscribe.js). Every marketing send skips a row where it is set; the place on the
-- list stays, and the one launch invite (a service message, needed to claim) still goes.
ALTER TABLE joins ADD COLUMN unsubscribed_at INTEGER; -- unix seconds
