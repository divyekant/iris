-- Migration 88: the end of the first copy of each mailbox (`docs/specs/2026-11-17-write.md`,
-- section 5). The first copy brings old mails after new ones, so none of its mails came late.
-- `fetched_at` cannot say this: it changes when Iris gets the content of a mail again, and a
-- mail whose content did not come has none. So for a mailbox that is here already, the first copy
-- ends with this migration.
CREATE TABLE IF NOT EXISTS first_copy (
  account_id INTEGER PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
  -- The largest `message.id` at the end of the first copy, or 0 for an empty mailbox.
  last_row INTEGER NOT NULL
);
INSERT OR IGNORE INTO first_copy(account_id, last_row)
  SELECT a.id, coalesce((SELECT max(m.id) FROM message m WHERE m.account_id = a.id), 0)
    FROM account a WHERE a.mirror_ready_at IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS first_copy_end AFTER UPDATE OF mirror_ready_at ON account
  WHEN OLD.mirror_ready_at IS NULL AND NEW.mirror_ready_at IS NOT NULL
BEGIN
  INSERT OR REPLACE INTO first_copy(account_id, last_row)
    SELECT NEW.id, coalesce((SELECT max(id) FROM message WHERE account_id = NEW.id), 0);
END;
-- The order of the row IDs is the order in which the mails came the first time. The cleanup deletes
-- the row of a mail that is gone for a long time (`clean_gone`), and this table keeps its place: a
-- mail that comes back gets its old ID, and an old mail with a newer date still shows that another
-- mail came late. The row stays when the mail comes back, because the new row has no date before
-- its fetch, and the fetch can fail. A list that stopped has rows that are not gone, and they
-- have no place. A draft has no place, because each edit makes a new one. An account that goes
-- away keeps none.
CREATE TABLE IF NOT EXISTS message_past (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  -- No foreign key, as the row stays when its thread goes.
  thread_id INTEGER NOT NULL,
  provider_id TEXT NOT NULL,
  internal_date INTEGER,
  UNIQUE (account_id, provider_id)
);
CREATE INDEX IF NOT EXISTS message_past_thread ON message_past(thread_id, internal_date);
CREATE TRIGGER IF NOT EXISTS message_past_add BEFORE DELETE ON message
  WHEN OLD.gone_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM account a
      WHERE a.id = OLD.account_id AND a.state IN ('removing', 'removed'))
    AND NOT EXISTS (SELECT 1 FROM message_label ml JOIN label l ON l.id = ml.label_id
      WHERE ml.message_id = OLD.id AND l.provider_id IN ('DRAFT', 'UNSENT', 'SENT_COPY'))
BEGIN
  DELETE FROM message_past
    WHERE account_id = OLD.account_id AND provider_id = OLD.provider_id AND id != OLD.id;
  INSERT INTO message_past(id, account_id, thread_id, provider_id, internal_date)
    VALUES (OLD.id, OLD.account_id, OLD.thread_id, OLD.provider_id, OLD.internal_date)
    ON CONFLICT(id) DO UPDATE SET thread_id = excluded.thread_id,
      provider_id = excluded.provider_id,
      internal_date = coalesce(excluded.internal_date, internal_date);
END;
