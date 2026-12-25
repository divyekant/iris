-- Migration 79: the mails that a watch passes over (`docs/specs/2026-11-16-watch.md`).
-- One mail gives one notice for one search. When a watch gets a mail, each other
-- watch for the same search gets a row here, so the rule holds also when the first
-- watch goes, or gets another mail. The row goes with its watch.
CREATE TABLE IF NOT EXISTS watch_skip (
  watch_id INTEGER NOT NULL REFERENCES watch(id) ON DELETE CASCADE,
  -- No foreign key: the row ID of a deleted message never comes back.
  message_id INTEGER NOT NULL,
  PRIMARY KEY (watch_id, message_id)
) WITHOUT ROWID;
-- The watches of an older store: the same text is the same search.
INSERT OR IGNORE INTO watch_skip(watch_id, message_id)
  SELECT other.id, one.message_id FROM watch one
    JOIN watch other ON other.text = one.text AND other.id <> one.id
   WHERE one.message_id IS NOT NULL;
