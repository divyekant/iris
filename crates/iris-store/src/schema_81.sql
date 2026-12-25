-- Migration 81: one mail gives one notice for one search (`docs/specs/2026-11-16-watch.md`).
-- `search` is the number of the search of a watch: the same for each watch whose
-- text means the same search. It is the row ID of the first such watch.
ALTER TABLE watch ADD COLUMN search INTEGER;
-- The mails that gave a notice for a search. A row stays when its watch goes or
-- gets another mail, and goes with the last watch of the search.
CREATE TABLE IF NOT EXISTS watch_mail (
  search INTEGER NOT NULL,
  -- No foreign key: the row ID of a deleted message never comes back.
  message_id INTEGER NOT NULL,
  PRIMARY KEY (search, message_id)
) WITHOUT ROWID;
-- `watch::number_all` fills both for the watches of an older store.
