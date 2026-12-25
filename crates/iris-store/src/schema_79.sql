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
-- `watch::skip_known` writes the rows for the watches of an older store. SQL
-- cannot say which texts are the same search.
