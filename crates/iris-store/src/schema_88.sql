-- Migration 88: the sync tries the mails that it could not get again
-- (specification 1, section 4.7).
-- The time (ms) of the last such try of each mail.
CREATE TABLE IF NOT EXISTS missing_try (
  message_id INTEGER PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
  tried_at INTEGER NOT NULL
);
-- A mail that comes needs no new try. If it goes missing later, its hour is new.
CREATE TRIGGER IF NOT EXISTS missing_try_end AFTER UPDATE OF fetched_at ON message
  WHEN NEW.fetched_at IS NOT NULL
BEGIN
  DELETE FROM missing_try WHERE message_id = NEW.id;
END;
-- The live mails that Iris does not have. This index is empty in most stores,
-- so the question "is a mail missing?" reads no message row.
CREATE INDEX IF NOT EXISTS message_missing ON message(account_id) WHERE fetched_at IS NULL AND gone_at IS NULL;
