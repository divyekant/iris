-- Migration 75: the things that the person set aside until a day (card
-- R6-41, docs/specs/2026-12-25-later-and-decisions.md).
--
-- A row is one decision of the person, and stays as its record. The person
-- set the thing aside from `since` until the start of the day `until`. A
-- read decides if the thing is away now: the day, and `mark`. `mark` is the
-- newest event of the thing at `since` (iris_api, module `later`). A larger
-- value brings the thing back. A commitment has no row: its status is
-- `deferred`.
--
-- No foreign key: an ID is never used again (specification 1, section
-- 5.7), and a row whose thing is gone shows nowhere.
CREATE TABLE later (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The ID prefix of the thing: a conversation, a change, a job, a sender,
  -- a matter, a rule proposal or a watch.
  kind TEXT NOT NULL CHECK (kind IN ('v', 'cs', 'j', 'p', 'g', 'rp', 'w')),
  row_id INTEGER NOT NULL CHECK (typeof(row_id) = 'integer' AND row_id > 0),
  -- A day in the time zone of the owner.
  until TEXT NOT NULL
    CHECK (until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(until) IS until),
  mark INTEGER NOT NULL CHECK (typeof(mark) = 'integer' AND mark >= 0),
  -- Milliseconds since 1970-01-01 UTC.
  since INTEGER NOT NULL CHECK (typeof(since) = 'integer'),
  -- When the person brought the thing back, set it aside again, or decided
  -- it, or when the engine saw an event after `mark`.
  ended_at INTEGER CHECK (ended_at IS NULL OR typeof(ended_at) = 'integer'),
  -- 1: the person brought it back.
  back INTEGER NOT NULL DEFAULT 0 CHECK (back = 0 OR (back = 1 AND ended_at IS NOT NULL))
);

-- One row for each thing is not ended.
CREATE UNIQUE INDEX later_now ON later(kind, row_id) WHERE ended_at IS NULL;

-- A decision does not change. Its end is written one time.
CREATE TRIGGER later_update BEFORE UPDATE ON later
WHEN new.id IS NOT old.id OR new.kind IS NOT old.kind OR new.row_id IS NOT old.row_id
  OR new.until IS NOT old.until OR new.mark IS NOT old.mark OR new.since IS NOT old.since
  OR old.ended_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'iris: a decision of Later does not change');
END;

-- A decision of the person on the thing ends its row. So when the person
-- takes the decision back (an undo of `mute`, or a reopen of a sender), the
-- thing waits again and shows: no new event came, so `mark` cannot say it.
-- A decided action of a change can go back to review with no new revision,
-- when the rule that approved it changed. The other kinds never wait again
-- after a decision, and each move of a job is an event. A trigger covers
-- each writer of these columns.
CREATE TRIGGER later_item AFTER UPDATE OF status ON item
WHEN old.form = 'conversation' AND old.status = 'active' AND new.status IS NOT 'active'
BEGIN
  UPDATE later SET ended_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
   WHERE kind = 'v' AND row_id = new.id AND ended_at IS NULL;
END;
CREATE TRIGGER later_sender AFTER UPDATE OF kind, declined_at ON sender
WHEN old.kind IS NOT new.kind OR old.declined_at IS NOT new.declined_at
BEGIN
  UPDATE later SET ended_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
   WHERE kind = 'p' AND row_id = new.id AND ended_at IS NULL;
END;
CREATE TRIGGER later_action AFTER UPDATE OF state ON changeset_action
WHEN (old.state IN ('proposed', 'in_review')) IS NOT (new.state IN ('proposed', 'in_review'))
BEGIN
  UPDATE later SET ended_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
   WHERE kind = 'cs' AND row_id = new.changeset_id AND ended_at IS NULL;
END;
-- The person removes a watch.
CREATE TRIGGER later_watch_gone AFTER DELETE ON watch
BEGIN
  UPDATE later SET ended_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
   WHERE kind = 'w' AND row_id = old.id AND ended_at IS NULL;
END;
