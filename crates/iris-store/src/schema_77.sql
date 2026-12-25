-- Migration 77: the record of three decisions of the person (card R6-41,
-- docs/specs/2026-12-25-later-and-decisions.md, "What you decided").
--
-- 1. Each answer to a new sender. Before, `sender` held only the last one,
--    and a reopen left no time. The writers are the functions
--    of `iris_senders::gate`, in the transaction of the answer.
CREATE TABLE sender_decision (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id INTEGER NOT NULL REFERENCES sender(id) ON DELETE CASCADE,
  decision TEXT NOT NULL CHECK (decision IN ('accept', 'decline', 'trust', 'reopen')),
  -- Milliseconds since 1970-01-01 UTC.
  at INTEGER NOT NULL CHECK (typeof(at) = 'integer')
);
CREATE INDEX sender_decision_sender ON sender_decision(sender_id);

-- The answers that `sender` holds now, with their times.
INSERT INTO sender_decision(sender_id, decision, at)
SELECT id, decision, at FROM (
  SELECT id, CASE basis WHEN 'accepted at the gate' THEN 'accept' ELSE 'trust' END AS decision,
         decided_at AS at
    FROM sender
   WHERE kind = 'person' AND decided_by = 'person' AND decided_at IS NOT NULL
     AND basis IN ('accepted at the gate', 'trusted after a near-copy mark')
  UNION ALL
  SELECT id, 'decline', declined_at FROM sender WHERE declined_at IS NOT NULL)
ORDER BY at, id;

-- 2. Each answer to a topic that Iris or an agent proposed. `matter` holds
--    only its last decision: the delete of a confirmed topic replaces the
--    accept, or deletes the row. So there is no foreign key.
CREATE TABLE matter_decision (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  matter_id INTEGER NOT NULL UNIQUE,
  decision TEXT NOT NULL CHECK (decision IN ('accept', 'decline')),
  -- Milliseconds since 1970-01-01 UTC.
  at INTEGER NOT NULL CHECK (typeof(at) = 'integer')
);

-- The decisions that `matter` holds now, with their times. A confirmed topic
-- that the person deleted before this migration is `declined`, with the time
-- of the delete: the store cannot tell it from a decline.
INSERT INTO matter_decision(matter_id, decision, at)
SELECT id, iif(status = 'confirmed', 'accept', 'decline'), decided_at FROM matter
 WHERE author IS NOT 'person' AND decided_at IS NOT NULL ORDER BY decided_at, id;

CREATE TRIGGER matter_decision_add AFTER UPDATE OF status ON matter
WHEN old.status = 'proposed' AND new.status IS NOT 'proposed' AND new.author IS NOT 'person'
BEGIN
  INSERT INTO matter_decision(matter_id, decision, at)
  VALUES (new.id, iif(new.status = 'confirmed', 'accept', 'decline'), new.decided_at);
END;

-- 3. A watch that the person removed stays, with its time, so the person can
--    bring it back. Each read of a watch leaves it out.
ALTER TABLE watch ADD COLUMN removed_at INTEGER;
DROP INDEX watch_waits;
CREATE INDEX watch_waits ON watch(id) WHERE message_id IS NULL AND removed_at IS NULL;

-- As the triggers of migration 76: a removed watch that the person brings
-- back shows again.
CREATE TRIGGER later_watch AFTER UPDATE OF removed_at ON watch
WHEN old.removed_at IS NULL AND new.removed_at IS NOT NULL
BEGIN
  UPDATE later SET ended_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
   WHERE kind = 'w' AND row_id = new.id AND ended_at IS NULL;
END;
