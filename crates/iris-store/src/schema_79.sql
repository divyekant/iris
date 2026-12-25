-- Migration 79: an answer to a thing to do also ends the conversation of its
-- mail (card R6-26, docs/specs/2026-12-25-later-and-decisions.md, "Done with a
-- conversation").
--
-- `entry` is the ledger entry of that answer. NULL: the person set the thing
-- aside itself. No foreign key, as for the other columns.
ALTER TABLE later ADD COLUMN entry INTEGER
  CHECK (entry IS NULL OR (typeof(entry) = 'integer' AND entry > 0));
CREATE INDEX later_entry ON later(entry) WHERE entry IS NOT NULL;

DROP TRIGGER later_update;
CREATE TRIGGER later_update BEFORE UPDATE ON later
WHEN new.id IS NOT old.id OR new.kind IS NOT old.kind OR new.row_id IS NOT old.row_id
  OR new.until IS NOT old.until OR new.mark IS NOT old.mark OR new.since IS NOT old.since
  OR new.entry IS NOT old.entry OR old.ended_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'iris: a decision of Later does not change');
END;

-- What ended with the answer comes back with it. The trigger covers each way
-- to undo an entry: the page of the thing, Activity, and an agent.
CREATE TRIGGER later_entry_undone AFTER UPDATE OF state ON ledger
WHEN new.state = 'undone' AND old.state IS NOT 'undone'
BEGIN
  UPDATE later SET ended_at = CAST(unixepoch('subsec') * 1000 AS INTEGER), back = 1
   WHERE entry = new.id AND ended_at IS NULL;
END;
