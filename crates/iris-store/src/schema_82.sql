-- Migration 82: the sync tries the mails that it could not get again
-- (specification 1, section 4.7).
-- The time (ms) of the last such try of each account.
CREATE TABLE IF NOT EXISTS missing_try (
  account_id INTEGER PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
  tried_at INTEGER NOT NULL
);
-- The live mails that Iris does not have. This index is empty in most stores,
-- so the question "is a mail missing?" reads no message row.
CREATE INDEX IF NOT EXISTS message_missing ON message(account_id) WHERE fetched_at IS NULL AND gone_at IS NULL;
